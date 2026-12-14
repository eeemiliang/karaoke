#!/bin/sh
# 每次更新網站時執行，讓瀏覽器重新下載新的 CSS/JS（避免手機用到舊版快取）
# 用法：sh tools/bump-version.sh
cd "$(dirname "$0")/.." || exit 1
V=$(date +%Y%m%d%H%M)
sed -i.bak -E "s/\?v=[0-9a-z]+/?v=$V/g" index.html remote.html vocal.html js/*.js && rm -f index.html.bak remote.html.bak vocal.html.bak js/*.js.bak
echo "version -> $V"
