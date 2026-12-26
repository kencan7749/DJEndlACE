#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
APP_DIR="${1:-$HOME/Applications/DJEndlACE.app}"
UV_BIN="$(command -v uv || echo "$HOME/.local/bin/uv")"

if [[ ! -x "$UV_BIN" ]]; then
  echo "Error: uv not found on PATH or at $UV_BIN" >&2
  exit 1
fi

mkdir -p "$APP_DIR/Contents/MacOS" "$APP_DIR/Contents/Resources"

cat > "$APP_DIR/Contents/Info.plist" << 'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleName</key>
  <string>DJEndlACE</string>
  <key>CFBundleDisplayName</key>
  <string>DJEndlACE</string>
  <key>CFBundleIdentifier</key>
  <string>dev.djendlace.app</string>
  <key>CFBundleVersion</key>
  <string>1.0.0</string>
  <key>CFBundleShortVersionString</key>
  <string>1.0.0</string>
  <key>CFBundleExecutable</key>
  <string>DJEndlACE</string>
  <key>CFBundlePackageType</key>
  <string>APPL</string>
  <key>CFBundleIconFile</key>
  <string>AppIcon</string>
  <key>LSMinimumSystemVersion</key>
  <string>13.0</string>
  <key>NSHighResolutionCapable</key>
  <true/>
</dict>
</plist>
PLIST

cat > "$APP_DIR/Contents/MacOS/DJEndlACE" << LAUNCHER
#!/usr/bin/env bash
set -euo pipefail

export PATH="$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin:\${PATH:-}"
PROJECT_DIR="$PROJECT_DIR"
UV_BIN="$UV_BIN"
HOST="127.0.0.1"
PORT="\${DJENDLACE_PORT:-8765}"
URL="http://\$HOST:\$PORT"
CACHE_DIR="\$HOME/.cache/djendlace"
LOG_FILE="\$CACHE_DIR/app.log"
PROFILE_DIR="\$CACHE_DIR/browser-profile"

mkdir -p "\$CACHE_DIR" "\$PROFILE_DIR"

SERVER_PID=""
STARTED_SERVER=0

cleanup() {
  if [[ "\$STARTED_SERVER" -eq 1 && -n "\$SERVER_PID" ]]; then
    if kill -0 "\$SERVER_PID" 2>/dev/null; then
      kill -TERM "\$SERVER_PID" 2>/dev/null || true
      for _ in \$(seq 1 30); do
        kill -0 "\$SERVER_PID" 2>/dev/null || break
        sleep 0.2
      done
      kill -KILL "\$SERVER_PID" 2>/dev/null || true
    fi
  fi
}
trap cleanup EXIT INT TERM

if ! curl -fsS --max-time 1 "\$URL/" >/dev/null 2>&1; then
  cd "\$PROJECT_DIR"
  "\$UV_BIN" run djendlace --no-browser --host "\$HOST" --port "\$PORT" >> "\$LOG_FILE" 2>&1 &
  SERVER_PID="\$!"
  STARTED_SERVER=1

  for _ in \$(seq 1 60); do
    if curl -fsS --max-time 1 "\$URL/" >/dev/null 2>&1; then
      break
    fi
    if ! kill -0 "\$SERVER_PID" 2>/dev/null; then
      osascript -e 'display alert "DJEndlACE failed to start" message "Check ~/.cache/djendlace/app.log for details."' || true
      exit 1
    fi
    sleep 0.25
  done
fi

BROWSER_BIN=""
for candidate in \
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" \
  "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser" \
  "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge" \
  "/Applications/Chromium.app/Contents/MacOS/Chromium"
do
  if [[ -x "\$candidate" ]]; then
    BROWSER_BIN="\$candidate"
    break
  fi
done

if [[ -n "\$BROWSER_BIN" ]]; then
  "\$BROWSER_BIN" \
    --app="\$URL" \
    --user-data-dir="\$PROFILE_DIR" \
    --no-first-run \
    --no-default-browser-check \
    --window-size=1440,920 \
    >> "\$LOG_FILE" 2>&1
else
  open "\$URL"
  if [[ "\$STARTED_SERVER" -eq 1 && -n "\$SERVER_PID" ]]; then
    wait "\$SERVER_PID"
  fi
fi
LAUNCHER

chmod +x "$APP_DIR/Contents/MacOS/DJEndlACE"

# Generate a custom studio-vinyl AppIcon.icns using stdlib Python + sips + iconutil
TMP_ICON_DIR="$(mktemp -d)"
trap 'rm -rf "$TMP_ICON_DIR"' EXIT
ICONSET="$TMP_ICON_DIR/AppIcon.iconset"
mkdir -p "$ICONSET"

python3 - "$TMP_ICON_DIR/icon_1024.png" << 'PYICON'
import math, struct, sys, zlib

size = 1024
cx = cy = size / 2.0
raw = bytearray()

for y in range(size):
    raw.append(0)
    dy = y - cy
    for x in range(size):
        dx = x - cx
        dist = math.hypot(dx, dy)
        # Rounded square squircle mask
        nx = abs(dx) / (size * 0.46)
        ny = abs(dy) / (size * 0.46)
        squircle = (nx ** 5 + ny ** 5) ** 0.2
        if squircle > 1.0:
            raw.extend((0, 0, 0, 0))
            continue

        # Dark studio chassis background
        r, g, b, a = 24, 27, 25, 255
        if squircle > 0.96:
            r, g, b = 52, 58, 54

        # Vinyl platter
        if dist <= 385:
            if dist > 368:
                r, g, b = 62, 68, 64
            elif dist > 142:
                groove = int(8 * math.sin(dist * 0.45))
                sheen = int(18 * max(0.0, math.cos(math.atan2(dy, dx) + 0.85)) ** 3)
                v = max(14, min(68, 24 + groove + sheen))
                r, g, b = v, v + 2, v + 1
            elif dist > 26:
                # Warm coral DJEndlACE center label
                r, g, b = 255, 129, 75
                if 118 < dist < 130:
                    r, g, b = 225, 216, 151
            else:
                # Center spindle hole
                r, g, b = 22, 24, 22

        # Subtle tonearm accent on top-right
        if 730 <= x <= 840 and 190 <= y <= 540:
            arm_dist = abs((x - 795) + (y - 240) * 0.14)
            if arm_dist < 14 and y > 220:
                r, g, b = 182, 215, 196
        if math.hypot(x - 795, y - 220) < 42:
            r, g, b = 110, 118, 112

        raw.extend((r, g, b, a))

def chunk(tag: bytes, data: bytes) -> bytes:
    return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)

ihdr = struct.pack(">IIBBBBB", size, size, 8, 6, 0, 0, 0)
png = b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", ihdr) + chunk(b"IDAT", zlib.compress(bytes(raw), 6)) + chunk(b"IEND", b"")
with open(sys.argv[1], "wb") as f:
    f.write(png)
PYICON

for px in 16 32 64 128 256 512; do
  sips -z "$px" "$px" "$TMP_ICON_DIR/icon_1024.png" --out "$ICONSET/icon_${px}x${px}.png" >/dev/null
  px2=$((px * 2))
  sips -z "$px2" "$px2" "$TMP_ICON_DIR/icon_1024.png" --out "$ICONSET/icon_${px}x${px}@2x.png" >/dev/null
done

iconutil -c icns "$ICONSET" -o "$APP_DIR/Contents/Resources/AppIcon.icns"
touch "$APP_DIR"

echo "Installed: $APP_DIR"
echo "You can now launch DJEndlACE from Spotlight, Finder (~/Applications), or drag it to your Dock."
