import {
  drawBearScene, drawSceneChair, releaseInteractionLayers,
  type Character, type HeadHitArea, type PawMotion, type Workstation,
} from '../../bearScene';
import { aiAnimations, registerAiAnimations, type AiAction, type AiAnimation } from '../../aiMotion';
import { startBuiltinCollaboration, type BuiltinCollaborationPose } from './collaboration';
import { smoothStep } from '../../drawUtils';
import { BEIHAI_BEAR_MODEL_ID, EARPODS_MODEL_ID, resolveAirPodsMaxColor, resolveBeihaiBearColor, type WornHeadphones } from '../../accessories';
import { drawEntrance } from '../../entrance';
import { drawOverEarTransitionFrame, drawEarPodsTransitionFrame } from '../../headphones';
import { drawFishingFrame, fishingEntryFrame, fishingFrameMs } from '../../fishing';
import { fishingChairMotion, fishingEnterMs, fishingHandoff } from '../../fishingChairMotion';
import { isHat, type HatId } from '../../hat';
import type { DeskIdlePose } from '../../idleActions';
import { stretchChairMotion } from '../../stretchMotion';
import { COOL_DEVICE_THEME, WARM_DEVICE_THEME } from '../deviceTheme';
import { allocateRuntimeInstanceId } from '../runtime';
import type {
  DeviceTheme, HitRegion, MemberFrame, MemberInfo, MemberTransitionFrame, PackRuntime,
} from '../types';
import { BUILTIN_BUBU_ACTIONS, BUILTIN_HANDOFFS, BUILTIN_TIMINGS, BUILTIN_YIER_ACTIONS } from './actions';
import { BUILTIN_MEMBER_BUBU, BUILTIN_MEMBER_YIER, BUILTIN_PACK_ID } from './catalog';

// Keep the entrance and normal typing scene synchronous. Idle prefetch and
// the first interaction share one import, including on engines without rIC.
type Artwork = typeof import('./artwork');
let artwork: Artwork | undefined;
let loading: Promise<void> | undefined;

export function preloadBuiltinArtwork(): Promise<void> {
  return loading ??= import('./artwork').then(module => {
    artwork = module;
    registerAiAnimations(module.builtinAiAnimations);
  }).catch(error => {
    loading = undefined;
    throw error;
  });
}

function deferredAiAnimation(id: AiAction, durationMs: number, description: string): AiAnimation {
  return {
    durationMs,
    description,
    draw(ctx, pose, character, workstation, worn, frame) {
      const loaded = artwork?.builtinAiAnimations[id];
      if (loaded) return loaded.draw(ctx, pose, character, workstation, worn, frame);
      if (!loading) void preloadBuiltinArtwork().catch(console.error);
      return drawBearScene(ctx, null, null, workstation, character, frame.facing, frame.headRub, null,
        undefined, 1, null, false, undefined, undefined, frame.cleanFrame ?? true, worn);
    },
  };
}

registerAiAnimations({
  aiThink: deferredAiAnimation('aiThink', BUILTIN_TIMINGS.aiThinkDurationMs, '正在托腮思考'),
  aiType: deferredAiAnimation('aiType', BUILTIN_TIMINGS.aiTypeDurationMs, '正在专注敲键'),
  aiRaise: deferredAiAnimation('aiRaise', BUILTIN_TIMINGS.aiRaiseDurationMs, '正在举爪提醒'),
  aiCelebrate: deferredAiAnimation('aiCelebrate', BUILTIN_TIMINGS.aiCelebrateDurationMs, '正在开心庆祝'),
  aiCrazy: deferredAiAnimation('aiCrazy', BUILTIN_TIMINGS.aiCrazyDurationMs, '正在懊恼抓狂'),
});

const fishingCycleStartMs = fishingEnterMs * fishingHandoff;
const fishingEntryOffsetMs = 62;

function builtinMemberToLegacyCharacter(memberId: string): Character {
  if (memberId === BUILTIN_MEMBER_BUBU) return '布布';
  if (memberId === BUILTIN_MEMBER_YIER) return '一二';
  throw new Error(`Unknown builtin memberId: ${memberId}`);
}

function headHitAreaToRegions(area: HeadHitArea | null | undefined): readonly HitRegion[] {
  if (!area) return [];
  const regions: HitRegion[] = [];
  // Keep cheek before head so top-most hit search matches existing priority.
  if (area.cheek) {
    regions.push({ id: 'cheek', path: area.cheek, transform: area.transform });
  }
  regions.push({ id: 'head', path: area.path, transform: area.transform, hatSpace: area.hatSpace });
  return regions;
}

export function createBuiltinPackRuntime(): PackRuntime {
  const instanceId = allocateRuntimeInstanceId();
  const members: readonly [MemberInfo, MemberInfo] = [
    { id: BUILTIN_MEMBER_YIER, name: '一二', actions: BUILTIN_YIER_ACTIONS, collaboration: true },
    { id: BUILTIN_MEMBER_BUBU, name: '布布', actions: BUILTIN_BUBU_ACTIONS, collaboration: true },
  ];

  function deviceThemeFor(memberId: string): DeviceTheme {
    return memberId === BUILTIN_MEMBER_BUBU ? COOL_DEVICE_THEME : WARM_DEVICE_THEME;
  }

  function releaseLayers(keepKeyboard = false): void {
    artwork?.releaseGuestStrip();
    releaseInteractionLayers(keepKeyboard);
  }

  function transitionHoldUntil(transition: MemberTransitionFrame): number {
    const art = artwork;
    if (!art) return 0;
    if (transition.kind === 'handoff') return art.switchHoldUntil(transition.elapsedMs);
    if (transition.kind === 'exit') return art.exitHoldUntil(transition.elapsedMs);
    return 0;
  }

  function drawMember(ctx: CanvasRenderingContext2D, frame: MemberFrame): readonly HitRegion[] {
    const character = builtinMemberToLegacyCharacter(frame.memberId);
    const workstation = frame.workstation as Workstation;
    const leftPaw = frame.leftPaw as PawMotion | null;
    const rightPaw = frame.rightPaw as PawMotion | null;

    const art = artwork;
    function loadingFrame(headphones: WornHeadphones = null) {
      if (!loading) void preloadBuiltinArtwork().catch(console.error);
      return headHitAreaToRegions(drawBearScene(ctx, leftPaw, rightPaw, workstation, character,
        frame.facing, frame.headRub, frame.sweat, undefined, 1, null, false, undefined, undefined, false, headphones));
    }
    const hat: HatId = isHat(frame.hat) ? frame.hat : 'none';

    // 1. Exclusive transitions (exit / entrance / handoff)
    if (frame.transition?.kind === 'entrance') {
      drawEntrance(ctx, frame.transition.elapsedMs, character, workstation, hat);
      return [];
    }
    if (frame.transition) {
      if (!art) return loadingFrame();
      if (frame.transition.kind === 'exit') {
        art.drawExit(ctx, Math.min(frame.transition.elapsedMs, art.exitMs), character, workstation);
        return [];
      }
      const from = builtinMemberToLegacyCharacter(frame.transition.fromMemberId);
      const to = builtinMemberToLegacyCharacter(frame.transition.toMemberId);
      art.drawCharacterSwitch(ctx, frame.transition.elapsedMs, from, to, frame.facing, workstation);
      return [];
    }

    // 1.5 Headphone put-on / take-off transition (uses both bear arms cleanly)
    const hp = frame.headphones ?? null;
    const worn = !hp ? null : hp.model === EARPODS_MODEL_ID ? EARPODS_MODEL_ID
      : hp.model === BEIHAI_BEAR_MODEL_ID ? resolveBeihaiBearColor(character, hp.color)
      : resolveAirPodsMaxColor(character, hp.color);
    if (hp?.kind === 'transition' && worn) {
      return headHitAreaToRegions(worn === EARPODS_MODEL_ID
        ? drawEarPodsTransitionFrame(ctx, workstation, character, hp.progress)
        : drawOverEarTransitionFrame(ctx, workstation, character, hp.progress, hp.reverse, worn));
    }

    // 2. Exclusive cheek pinch gesture
    if (frame.cheekPinch && frame.cheekPinch.amount > 0) {
      if (!art) return loadingFrame();
      return headHitAreaToRegions(
        art.drawCheekPinchFrame(ctx, workstation, character, frame.cheekPinch, worn),
      );
    }

    // 2.5 Paired AI collaboration scene (teamCode / teamReview / teamHighFive / guestExit)
    if (frame.collaboration) {
      if (!art) return loadingFrame(worn);
      const { snapshot, liveActive, liveBlend } = frame.collaboration.pose as BuiltinCollaborationPose;
      art.drawTeamScene(ctx, snapshot, character, workstation, worn, {
        leftPaw,
        rightPaw,
        headRub: frame.headRub,
        gazeOffset: frame.gazeOffset,
        typingOffset: frame.typingOffset,
        active: liveActive,
        blend: liveBlend,
        cleanFrame: frame.cleanFrame,
      });
      return [];
    }

    // 3. Dedicated desk idle renderers
    let deskIdle = (frame.deskIdle ?? null) as DeskIdlePose | null;
    if (deskIdle && 'elapsedMs' in deskIdle) {
      if (deskIdle.kind === 'cheekKiss' || deskIdle.kind === 'nuzzle') {
        if (!art) return loadingFrame(worn);
        const draw = deskIdle.kind === 'cheekKiss' ? art.drawCheekKissFrame : art.drawNuzzleFrame;
        draw(ctx, workstation, deskIdle.elapsedMs, worn);
        return [];
      }
      const animation = aiAnimations[deskIdle.kind];
      if (animation) {
        return headHitAreaToRegions(animation.draw(ctx, deskIdle, character, workstation, worn, frame));
      }
      deskIdle = null;
    }
    if (deskIdle?.kind === 'headStack') {
      if (!art) return loadingFrame();
      art.drawHeadStackFrame(ctx, workstation, character, deskIdle.pose, worn, hat);
      return [];
    }
    if (deskIdle?.kind === 'makeup') {
      if (!art) return loadingFrame();
      return headHitAreaToRegions(art.drawMakeupFrame(ctx, workstation, deskIdle.pose));
    }
    if (deskIdle?.kind === 'cheekRub') {
      if (!art) return loadingFrame();
      const offsetY = frame.sceneOffsetY ?? 0;
      if (offsetY !== 0) {
        ctx.save();
        ctx.translate(0, offsetY);
        const area = art.drawCheekRubFrame(ctx, workstation, character, deskIdle.pose);
        ctx.restore();
        return headHitAreaToRegions(area);
      }
      return headHitAreaToRegions(art.drawCheekRubFrame(ctx, workstation, character, deskIdle.pose));
    }
    if (deskIdle?.kind === 'stretch') {
      if (!art) return loadingFrame();
      const { artwork, chairMs } = deskIdle.pose;
      const chair = stretchChairMotion(chairMs);
      const area = artwork
        ? art.drawStretchFrame(ctx, workstation, character, artwork, chair)
        : drawBearScene(ctx, leftPaw, rightPaw, workstation, character, frame.facing, frame.headRub, frame.sweat, chair);
      return headHitAreaToRegions(area);
    }

    // 4. Fishing (chair swivel + fishing frame + exit crossfade)
    const fishing = frame.fishing;
    if (fishing && fishing.amount > 0) {
      if (fishing.amount >= fishingHandoff) {
        const entryTime = fishingEntryFrame * fishingFrameMs;
        const elapsed = entryTime + fishingEntryOffsetMs + Math.max(0, fishing.elapsedMs - fishingCycleStartMs);
        const titleOpacity = smoothStep((fishing.amount - 0.82) / 0.18);
        drawSceneChair(ctx, character, { swivel: 1 });
        let area = drawFishingFrame(ctx, character, elapsed, titleOpacity);
        const exitFrom = Math.min(1, fishing.elapsedMs / fishingEnterMs);
        if (fishing.exiting && fishing.amount < exitFrom && exitFrom > fishingHandoff) {
          ctx.save();
          ctx.globalAlpha = smoothStep((exitFrom - fishing.amount) / (exitFrom - fishingHandoff));
          area = drawFishingFrame(ctx, character, entryTime, 0);
          ctx.restore();
        }
        return headHitAreaToRegions(area);
      }
      const area = drawBearScene(
        ctx, leftPaw, rightPaw, workstation, character, frame.facing,
        frame.headRub, frame.sweat,
        fishingChairMotion(fishing.amount),
        1, null, false, frame.gazeOffset, frame.typingOffset,
      );
      return headHitAreaToRegions(area);
    }

    // 5. Base sit / typing / mouse / headRub / inline desk idles (phone, tea, boba, noodle, drumstick, whistle, nosePick, sleep)
    const area = drawBearScene(
      ctx, leftPaw, rightPaw, workstation, character, frame.facing, frame.headRub, frame.sweat,
      undefined, 1, deskIdle, false, deskIdle ? undefined : frame.gazeOffset, frame.typingOffset,
      frame.cleanFrame ?? true, worn, worn ? frame.music : undefined,
    );
    return headHitAreaToRegions(area);
  }

  return {
    id: BUILTIN_PACK_ID,
    instanceId,
    members,
    handoffs: BUILTIN_HANDOFFS,
    startCollaboration(memberId, actionId, now) {
      return startBuiltinCollaboration(memberId, actionId, now,
        (pose, start) => artwork?.teamSceneHoldUntil(pose, start) ?? 0);
    },
    deviceThemeFor,
    drawMember,
    transitionHoldUntil,
    releaseLayers,
    dispose() {
      releaseLayers();
    },
  };
}
