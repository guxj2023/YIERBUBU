#import <AppKit/AppKit.h>
#import <objc/runtime.h>
#include <stdbool.h>

extern void pet_screens_changed(void);
extern void pet_exposure_changed(bool exposed);
extern void pet_power_changed(bool enabled);
extern void pet_session_active(bool active);
extern bool pet_resume_input(bool afterWake);
extern void pet_dock_settings(void);
extern void pet_dock_show(void);
extern void pet_dock_disable_pass_through(void);
extern void pet_dock_reset(void);

@interface PetDockActions : NSObject
+ (void)openSettings:(id)sender;
+ (void)showPet:(id)sender;
+ (void)disablePassThrough:(id)sender;
+ (void)resetPosition:(id)sender;
@end

@implementation PetDockActions
+ (void)openSettings:(id)sender { (void)sender; pet_dock_settings(); }
+ (void)showPet:(id)sender { (void)sender; pet_dock_show(); }
+ (void)disablePassThrough:(id)sender { (void)sender; pet_dock_disable_pass_through(); }
+ (void)resetPosition:(id)sender { (void)sender; pet_dock_reset(); }
@end

// AppKit asks its existing application delegate for this menu on the main thread.
static NSMenu *petDockMenu(id delegate, SEL command, NSApplication *app) {
    (void)delegate;
    (void)command;
    (void)app;
    NSMenu *menu = [[NSMenu alloc] initWithTitle:@""];
    [menu addItemWithTitle:@"设置…" action:@selector(openSettings:) keyEquivalent:@""].target = PetDockActions.class;
    [menu addItem:[NSMenuItem separatorItem]];
    [menu addItemWithTitle:@"显示桌宠" action:@selector(showPet:) keyEquivalent:@""].target = PetDockActions.class;
    [menu addItemWithTitle:@"关闭鼠标穿透" action:@selector(disablePassThrough:) keyEquivalent:@""].target = PetDockActions.class;
    [menu addItemWithTitle:@"重置位置" action:@selector(resetPosition:) keyEquivalent:@""].target = PetDockActions.class;
    return menu;
}

// Wake and session activation can arrive together. Allow just one deferred
// check on the main run loop, outside any active event-tap callback.
void schedule_pet_input_retry(void) {
    static bool pending = false;
    if (pending) return;
    pending = true;
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 500 * NSEC_PER_MSEC), dispatch_get_main_queue(), ^{
        pending = false;
        pet_resume_input(false);
    });
}

static void checkPetInput(bool reset) {
    if (pet_resume_input(reset)) schedule_pet_input_retry();
}

// Locking the screen need not switch users or put the display to sleep.
// Treat the distributed signal only as a hint. Never trust its payload or
// change the session, permission or manual-pause state based on it.
static void observePetUnlock(NSNotificationCenter *center) {
    [center addObserverForName:@"com.apple.screenIsUnlocked" object:nil queue:NSOperationQueue.mainQueue
                  usingBlock:^(NSNotification *note) {
        (void)note;
        checkPetInput(true);
    }];
}

/** 将桌宠窗口内的右键位置交给现有菜单布局逻辑。 */
extern void pet_context_menu(double x, double y);

/** 仅在主线程保存当前左键手势，等待画布区分拖动和角色互动。 */
static BOOL petPressed, petDragging;
/** 屏幕点坐标下的按下位置和初始窗口原点。 */
static NSPoint petPressPoint, petOrigin;

/** WebView 异步确认可拖动时，原始 mouseDown 可能已不是当前事件。 */
void begin_pet_drag(void) {
    petDragging = petPressed;
}

/** 处理桌宠局部指针事件，返回 nil 表示右键已交给原生菜单入口。 */
static NSEvent *handlePetInput(NSWindow *pet, NSEvent *event) {
    if (event.type == NSEventTypeLeftMouseUp || event.type == NSEventTypeLeftMouseDown) {
        petPressed = petDragging = NO;
    }
    if (!pet || event.window != pet || pet.ignoresMouseEvents) return event;
    if (event.type == NSEventTypeRightMouseDown ||
        (event.type == NSEventTypeLeftMouseDown && (event.modifierFlags & NSEventModifierFlagControl))) {
        // 在全屏辅助窗口也能直接打开菜单，避免 WebKit 未派发 contextmenu 或重复派发。
        NSPoint p = event.locationInWindow;
        pet_context_menu(p.x, NSHeight(pet.frame) - p.y);
        return nil;
    }
    if (event.type == NSEventTypeLeftMouseDown) {
        petPressed = YES;
        petPressPoint = [pet convertPointToScreen:event.locationInWindow];
        petOrigin = pet.frame.origin;
    } else if (event.type == NSEventTypeLeftMouseDragged && petDragging) {
        // 以屏幕点计算绝对位移，避免窗口自身移动引起累计偏移。
        NSPoint p = [pet convertPointToScreen:event.locationInWindow];
        [pet setFrameOrigin:NSMakePoint(petOrigin.x + p.x - petPressPoint.x,
                                       petOrigin.y + p.y - petPressPoint.y)];
    }
    return event;
}

/** 只观察本应用的桌宠窗口，不拦截其他应用的鼠标操作。 */
static void installPetInput(NSWindow *window) {
    __weak NSWindow *target = window;
    [NSEvent addLocalMonitorForEventsMatchingMask:(NSEventMaskRightMouseDown | NSEventMaskLeftMouseDown |
        NSEventMaskLeftMouseDragged | NSEventMaskLeftMouseUp) handler:^NSEvent *(NSEvent *event) {
        return handlePetInput(target, event);
    }];
}

// Observe the pet window only. A settings or menu window may share the same Space.
void observe_pet_exposure(NSWindow *window) {
    installPetInput(window);
    [NSNotificationCenter.defaultCenter addObserverForName:NSWindowDidChangeOcclusionStateNotification
        object:window queue:NSOperationQueue.mainQueue usingBlock:^(NSNotification *note) {
        NSWindow *pet = note.object;
        pet_exposure_changed((pet.occlusionState & NSWindowOcclusionStateVisible) != 0);
    }];
}

bool pet_low_power_mode(void) {
    if ([NSProcessInfo.processInfo isOperatingSystemAtLeastVersion:(NSOperatingSystemVersion){12, 0, 0}]) {
#pragma clang diagnostic push
#pragma clang diagnostic ignored "-Wunguarded-availability-new"
        return NSProcessInfo.processInfo.lowPowerModeEnabled;
#pragma clang diagnostic pop
    }
    return false;
}

bool install_pet_dock_menu(void) {
    if ([NSProcessInfo.processInfo isOperatingSystemAtLeastVersion:(NSOperatingSystemVersion){12, 0, 0}]) {
#pragma clang diagnostic push
#pragma clang diagnostic ignored "-Wunguarded-availability-new"
        [NSNotificationCenter.defaultCenter addObserverForName:NSProcessInfoPowerStateDidChangeNotification
                                                       object:nil queue:NSOperationQueue.mainQueue
                                                   usingBlock:^(NSNotification *note) {
            (void)note;
            pet_power_changed(pet_low_power_mode());
        }];
#pragma clang diagnostic pop
    }
    [NSNotificationCenter.defaultCenter addObserverForName:NSApplicationDidChangeScreenParametersNotification
                                                   object:nil queue:NSOperationQueue.mainQueue
                                               usingBlock:^(NSNotification *note) {
        (void)note;
        // Run after AppKit has updated its screen list and repositioned windows.
        static bool pending = false;
        if (pending) return;
        pending = true;
        dispatch_async(dispatch_get_main_queue(), ^{
            pending = false;
            pet_screens_changed();
        });
    }];
    observePetUnlock(NSDistributedNotificationCenter.defaultCenter);
    NSNotificationCenter *center = NSWorkspace.sharedWorkspace.notificationCenter;
    [center addObserverForName:NSWorkspaceSessionDidResignActiveNotification object:nil
                        queue:NSOperationQueue.mainQueue usingBlock:^(NSNotification *note) {
        (void)note;
        pet_session_active(false);
    }];
    for (NSNotificationName name in @[NSWorkspaceDidWakeNotification, NSWorkspaceScreensDidWakeNotification,
                                      NSWorkspaceSessionDidBecomeActiveNotification]) {
        [center addObserverForName:name object:nil queue:NSOperationQueue.mainQueue
                       usingBlock:^(NSNotification *note) {
            if ([note.name isEqualToString:NSWorkspaceSessionDidBecomeActiveNotification]) {
                pet_session_active(true);
            }
            checkPetInput(true);
        }];
    }
    // Returning from Privacy & Security need not wake or activate the pet.
    // Recheck without losing a held key or requesting permission.
    [center addObserverForName:NSWorkspaceDidDeactivateApplicationNotification object:nil
                        queue:NSOperationQueue.mainQueue usingBlock:^(NSNotification *note) {
        NSRunningApplication *app = note.userInfo[NSWorkspaceApplicationKey];
        if ([app.bundleIdentifier isEqualToString:@"com.apple.systempreferences"]) checkPetInput(false);
    }];
    [NSNotificationCenter.defaultCenter addObserverForName:NSApplicationDidBecomeActiveNotification
                                                   object:nil queue:NSOperationQueue.mainQueue
                                               usingBlock:^(NSNotification *note) {
        (void)note;
        checkPetInput(false);
    }];
    id delegate = NSApp.delegate;
    if (!delegate || [delegate respondsToSelector:@selector(applicationDockMenu:)]) return false;
    return class_addMethod([delegate class], @selector(applicationDockMenu:), (IMP)petDockMenu, "@@:@");
}

void set_pet_overlay(NSWindow *window, bool enabled, bool isSettings) {
    NSWindowCollectionBehavior behavior = window.collectionBehavior;
    // Bring the existing settings window to the requesting Space without
    // pinning it to every desktop like the pet and its popup.
    if (isSettings) {
        behavior &= ~NSWindowCollectionBehaviorCanJoinAllSpaces;
        behavior |= NSWindowCollectionBehaviorMoveToActiveSpace;
    }
    behavior &= ~(NSWindowCollectionBehaviorFullScreenPrimary | NSWindowCollectionBehaviorFullScreenNone | NSWindowCollectionBehaviorFullScreenAuxiliary);
    if (enabled) behavior |= NSWindowCollectionBehaviorFullScreenAuxiliary;
    if ([NSProcessInfo.processInfo isOperatingSystemAtLeastVersion:(NSOperatingSystemVersion){13, 0, 0}]) {
#pragma clang diagnostic push
#pragma clang diagnostic ignored "-Wunguarded-availability-new"
        behavior &= ~(NSWindowCollectionBehaviorPrimary | NSWindowCollectionBehaviorAuxiliary | NSWindowCollectionBehaviorCanJoinAllApplications);
        if (enabled) behavior |= NSWindowCollectionBehaviorCanJoinAllApplications;
#pragma clang diagnostic pop
    }
    window.collectionBehavior = behavior;
}

bool pet_cursor_in_window(NSWindow *window, double *out_x, double *out_y) {
    if (!window || !out_x || !out_y) return false;
    NSRect frame = [window contentRectForFrameRect:window.frame];
    if (frame.size.width <= 0.0 || frame.size.height <= 0.0) return false;
    NSPoint mouse = NSEvent.mouseLocation;
    double x = (mouse.x - frame.origin.x) / frame.size.width;
    // AppKit screen coordinates use bottom-left origin; normalize to top-left [0, 1).
    double y = (frame.origin.y + frame.size.height - mouse.y) / frame.size.height;
    if (x >= 0.0 && x < 1.0 && y >= 0.0 && y < 1.0) {
        *out_x = x;
        *out_y = y;
        return true;
    }
    return false;

}
// 把邀请文案写进系统剪贴板（主线程调用；WebView 的 Clipboard API 在自定义协议下不稳定）。
void pet_copy_text(const char *text) {
    if (text == NULL) return;
    NSString *value = [NSString stringWithUTF8String:text];
    if (value == nil) return;
    NSPasteboard *pasteboard = [NSPasteboard generalPasteboard];
    [pasteboard clearContents];
    [pasteboard setString:value forType:NSPasteboardTypeString];
}
