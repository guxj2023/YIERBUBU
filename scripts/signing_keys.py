"""Back up and restore only the YIERBUBU signing files, using age's own TTY."""
import io
import json
import os
from pathlib import Path
import subprocess
import sys
import tarfile
import tempfile

ROOT = Path(__file__).resolve().parents[1]
ARCHIVE = ROOT / "signing/keys.tar.age"
HOME = Path.home() / ".tauri"
FILES = ("yierbubu-fork.key", "yierbubu-fork.key.pub",
         "yierbubu-dev.p12", "yierbubu-dev.p12.pass")


def check(data):
    if set(data) != set(FILES) or not all(data.values()):
        sys.exit("签名文件缺失或为空。")
    config = json.loads((ROOT / "src-tauri/tauri.conf.json").read_text(encoding="utf8"))
    if data[FILES[1]].strip() != config["plugins"]["updater"]["pubkey"].strip().encode():
        sys.exit("更新公钥与当前分支不一致，请核对版本。")


def decrypt(path):
    raw = subprocess.check_output(["age", "-d", str(path)])
    data = {}
    with tarfile.open(fileobj=io.BytesIO(raw), mode="r:") as archive:
        for entry in archive:
            if not entry.isfile() or entry.name not in FILES or entry.name in data:
                sys.exit("签名包包含异常条目。")
            data[entry.name] = archive.extractfile(entry).read()
    check(data)
    return data


def backup():
    data = {name: (HOME / name).read_bytes() for name in FILES}
    check(data)
    raw = io.BytesIO()
    with tarfile.open(fileobj=raw, mode="w") as archive:
        for name, content in data.items():
            entry = tarfile.TarInfo(name)
            entry.size, entry.mode = len(content), 0o600
            archive.addfile(entry, io.BytesIO(content))
    print("请直接回车生成随机口令，并存入密码管理器。请勿把口令发到聊天中。", flush=True)
    with tempfile.TemporaryDirectory(dir=ARCHIVE.parent) as tmp:
        path = Path(tmp) / ARCHIVE.name
        subprocess.run(["age", "-p", "-o", str(path)], input=raw.getvalue(), check=True)
        print("请用保存的口令解密验证。", flush=True)
        if decrypt(path) != data:
            sys.exit("解密比对失败。")
        path.replace(ARCHIVE)
    print("签名包已通过逐字节比对。")


def restore():
    data = decrypt(ARCHIVE)
    HOME.mkdir(mode=0o700, exist_ok=True)
    missing = []
    for name, content in data.items():
        path = HOME / name
        if path.is_symlink() or (path.exists() and path.read_bytes() != content):
            sys.exit(f"已有文件冲突，未覆盖 {path}")
        if not path.exists():
            missing.append(path)
    for path in missing:
        with path.open("xb") as output:
            output.write(data[path.name])
    print(f"已核对 {len(data)} 个文件，新增 {len(missing)} 个。")


if __name__ == "__main__":
    os.umask(0o077)
    try:
        {"backup": backup, "restore": restore}[sys.argv[1]]()
    except (OSError, subprocess.CalledProcessError, tarfile.TarError) as error:
        sys.exit(f"操作失败，原有文件未覆盖。{error}")
