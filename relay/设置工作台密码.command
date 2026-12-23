#!/bin/zsh -l
cd -- "${0:A:h}" || exit 1
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
if node scripts/password.js; then
  /usr/bin/open -R "$PWD/data/admin-password.json"
else
  if [[ -t 0 ]]; then
    read -r '?密码未保存，请查看上方提示。按回车键关闭。'
  fi
  exit 1
fi
