"""构建本机架构的 Dev，验证后原位替换并启动，不修改用户数据。"""
import ctypes
import hashlib
import json
import os
from pathlib import Path
import platform
import plistlib
import shutil
import subprocess
import sys
import tempfile
import time

ROOT = Path(__file__).resolve().parents[1]
APP = Path("/Applications/YIERBUBU.app")
EXE = Path("Contents/MacOS/yierbubu")
BUNDLE_ID = "local.yierbubu.desktop"


def output(*args):
    return subprocess.check_output(args, stderr=subprocess.STDOUT, text=True).strip()


def verify(app, version=None):
    if app.is_symlink() or not app.is_dir():
        raise RuntimeError(f"应用路径异常：{app}")
    info = plistlib.loads((app / "Contents/Info.plist").read_bytes())
    if info["CFBundleIdentifier"] != BUNDLE_ID or info["CFBundleExecutable"] != EXE.name:
        raise RuntimeError(f"应用标识不符：{app}")
    if version is not None:
        if info["CFBundleShortVersionString"] != version:
            raise RuntimeError(f"构建版本与 {version} 不一致")
        if output("lipo", "-archs", app / EXE) != platform.machine():
            raise RuntimeError("构建产物与本机架构不一致")
    subprocess.run(["codesign", "--verify", "--deep", "--strict", app], check=True)
    signature = output("codesign", "-dvvv", "-r-", app).splitlines()
    rule = next((s for s in signature if s.startswith("designated => ")), None)
    if not rule or "Authority=YIERBUBU Dev" not in signature:
        raise RuntimeError(f"未使用 YIERBUBU Dev 证书签名：{app}")
    return rule, hashlib.sha256((app / EXE).read_bytes()).digest()


def pid():
    processes = output("ps", "-ww", "-axo", "pid=,comm=").splitlines()
    ids = [int(p[0]) for p in (row.split(None, 1) for row in processes)
           if len(p) == 2 and p[1] == str(APP / EXE)]
    if len(ids) > 1:
        raise RuntimeError("发现多个已安装的桌宠进程，请先退出多余实例")
    return ids[0] if ids else None


def request(process, action):
    return output("osascript", "-l", "JavaScript", "-e", f"""
        ObjC.import('AppKit');
        const app = $.NSRunningApplication.runningApplicationWithProcessIdentifier({process});
        if (!app || ObjC.unwrap(app.bundleURL.path) !== '{APP}' ||
            ObjC.unwrap(app.bundleIdentifier) !== '{BUNDLE_ID}') throw Error('进程不匹配');
        app.{action}
    """) == "true"


def wait_for(check):
    for _ in range(80):
        if check():
            return
        time.sleep(0.25)
    raise RuntimeError("等待桌宠进程超时")


def stop():
    process = pid()
    if process:
        if not request(process, "terminate"):
            raise RuntimeError("桌宠拒绝退出")
        wait_for(lambda: not pid())
    return bool(process)


def launch():
    subprocess.run(["open", APP], check=True)
    wait_for(pid)
    process = pid()
    time.sleep(3)
    if not process or pid() != process or not request(process, "finishedLaunching"):
        raise RuntimeError("新版本未能正常启动")
    return process


def swap(stage):
    # macOS renamex_np(RENAME_SWAP) 在同一卷原子交换，旧包留在暂存目录直到启动成功。
    if ctypes.CDLL(None, use_errno=True).renamex_np(os.fsencode(stage), os.fsencode(APP), 2):
        raise OSError(ctypes.get_errno(), os.strerror(ctypes.get_errno()))


def install(source, version):
    new = verify(source, version)
    existing = APP.exists() or APP.is_symlink()
    if existing and verify(APP)[0] != new[0]:
        raise RuntimeError("新旧应用签名要求不同，已停止以保护现有权限")
    temp = Path(tempfile.mkdtemp(prefix=".YIERBUBU-", dir=APP.parent))
    stage = temp / APP.name
    installed = False
    try:
        subprocess.run(["ditto", source, stage], check=True)
        if verify(stage, version) != new:
            raise RuntimeError("暂存副本校验失败")
        running = stop()
        try:
            if existing:
                swap(stage)
            else:
                stage.rename(APP)
            installed = True
            if verify(APP, version) != new:
                raise RuntimeError("安装文件与构建产物不一致")
            process = launch()
        except BaseException:
            if installed:
                stop()
                if existing:
                    swap(stage)
                else:
                    APP.rename(stage)
                installed = False
            if running:
                launch()
            raise
        installed = False
        return process
    finally:
        if installed and existing:
            print(f"回滚未完成，原应用保留在 {stage}", file=sys.stderr)
        else:
            shutil.rmtree(temp)


def main():
    if sys.platform != "darwin":
        sys.exit("此命令仅适用于 macOS")
    os.chdir(ROOT)
    version = json.loads(Path("package.json").read_text())["version"]
    target = ROOT / "src-tauri/target"
    subprocess.run(["npm", "run", "tauri:build:local", "--", "--bundles", "app", "--", "--locked"],
                   env={**os.environ, "CARGO_TARGET_DIR": str(target)}, check=True)
    process = install(target / "release/bundle/macos" / APP.name, version)
    print(f"已验证并启动 {APP} · {version} · {platform.machine()} · PID {process}")


if __name__ == "__main__":
    try:
        main()
    except (OSError, RuntimeError, subprocess.CalledProcessError) as error:
        sys.exit(f"安装失败：{error}")
