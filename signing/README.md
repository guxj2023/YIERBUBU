# YIERBUBU 签名迁移

`keys.tar.age` 是公开可下载的密文。口令单独保存在密码管理器，不能从仓库恢复。只在可信设备、核对过的 feat/companion 版本上操作。需要 Python 3.9+ 和 age，macOS 可执行 `brew install age`。请在仓库根目录的交互式终端运行。

## 换机

执行 `bash scripts/restore-keys.sh`，输入备份口令。脚本核对项目更新公钥，仅向当前用户的 `~/.tauri/` 补齐下列文件。相同文件跳过，有冲突或符号链接则停止。

- `yierbubu-fork.key` 和 `yierbubu-fork.key.pub` 用于 Tauri 更新签名与验证。
- `yierbubu-dev.p12` 和 `yierbubu-dev.p12.pass` 用于 macOS 应用签名。需要本机签名时还需将证书导入钥匙串。

此操作不修改 GitHub Secrets。若更新私钥本身另设密码，也需单独保管。新机试签通过前保留原机文件。

## 重新备份

执行 `bash scripts/backup-keys.sh`。首次提示直接回车，让 age 生成随机口令。保存到独立密码管理器，再用保存的口令解密验证。四份文件逐字节一致后才替换密文。完成后关闭终端窗口，清理含口令的剪贴板记录。仅在签名材料变化时重新备份。

公开历史可能永久保留旧密文。更换备份口令无法撤销已泄露的旧副本。不要使用登录密码、短口令或复用的密码。
