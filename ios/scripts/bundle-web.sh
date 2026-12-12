#!/usr/bin/env bash
# Copies the web app (public/) into ios/Web for the app bundle. The page's live shared
# stylesheet link becomes /shared/mini.css, which the app serves live with an offline copy
# (a copy is bundled here for the very first start without a connection).
set -euo pipefail
cd "$(dirname "$0")/../.."
rm -rf ios/Web
mkdir -p ios/Web
cp -R public/. ios/Web/
rm -f ios/Web/_headers ios/Web/robots.txt ios/Web/sw.js
for f in $(find ios/Web -name '*.html'); do
  sed -i.bak 's#https://adrianlam.com/shared/1/mini.css#/shared/mini.css#g; /name="mini-sw"/d' "$f"
  rm -f "$f.bak"
done
curl -fsSL --retry 3 https://adrianlam.com/shared/1/mini.css -o ios/Web/shared/mini.css
echo "Bundled $(find ios/Web -type f | wc -l | tr -d ' ') files into ios/Web"
