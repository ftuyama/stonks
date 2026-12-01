#!/usr/bin/env bash
# Gera Stonks.app em ~/Applications a partir de tools/macos/main.swift.
# O app aponta para este repositório: `git pull` já atualiza o painel sem rebuildar.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
APP="${STONKS_APP_DIR:-$HOME/Applications}/Stonks.app"
BUILD="$ROOT/.tmp/macos-app"
ICONSET="$BUILD/Stonks.iconset"

if ! command -v swiftc >/dev/null; then
  echo "swiftc não encontrado — instale as Command Line Tools com: xcode-select --install" >&2
  exit 1
fi

rm -rf "$APP" "$BUILD/Stonks.iconset"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources" "$ICONSET"

echo "· compilando"
swiftc -O -swift-version 5 -o "$APP/Contents/MacOS/Stonks" "$ROOT/tools/macos/main.swift"

echo "· Info.plist"
cat > "$APP/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleName</key><string>Stonks</string>
  <key>CFBundleDisplayName</key><string>Stonks</string>
  <key>CFBundleIdentifier</key><string>local.ftuyama.stonks</string>
  <key>CFBundleExecutable</key><string>Stonks</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>1.0</string>
  <key>CFBundleVersion</key><string>1</string>
  <key>CFBundleIconFile</key><string>Stonks</string>
  <key>LSMinimumSystemVersion</key><string>13.0</string>
  <key>LSApplicationCategoryType</key><string>public.app-category.finance</string>
  <key>NSHighResolutionCapable</key><true/>
  <key>STONKS_ROOT</key><string>$ROOT</string>
</dict>
</plist>
PLIST

echo "· ícone"
mkdir -p "$BUILD/icon"
if qlmanage -t -s 1024 -o "$BUILD/icon" "$ROOT/web/favicon.svg" >/dev/null 2>&1; then
  source_png="$BUILD/icon/favicon.svg.png"
  # Cada tamanho lógico precisa do PNG normal e do @2x (o dobro de pixels).
  for size in 16 32 128 256 512; do
    double=$((size * 2))
    sips -z "$size" "$size" "$source_png" --out "$ICONSET/icon_${size}x${size}.png" >/dev/null
    sips -z "$double" "$double" "$source_png" --out "$ICONSET/icon_${size}x${size}@2x.png" >/dev/null
  done
  iconutil -c icns "$ICONSET" -o "$APP/Contents/Resources/Stonks.icns"
else
  echo "  (aviso: não foi possível rasterizar web/favicon.svg, seguindo sem ícone)" >&2
fi

echo "· assinando (ad-hoc)"
codesign --force --deep --sign - "$APP" >/dev/null 2>&1

echo "✓ $APP"
echo "  arraste para o Dock, ou abra com: open \"$APP\""
echo "  logs do servidor: ~/Library/Logs/stonks.log"
