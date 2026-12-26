#!/usr/bin/env bash
# Opens a PDF with PageWise.app twice and looks at the screen, on a Mac (51.0):
#
#   scripts/look-macos.sh /path/to/PageWise.app     screenshots go to shots/
#
# The page must be drawn, a quit must end the app, the second run is a Chinese
# reader's, and the window's buttons must be level with the title. CI runs it on
# the app built from a change, `installed-app.yml` on the one readers download:
# 49.0.0 and 50.0.0 went out with the buttons 8 pt high, seen only afterwards.
set -euo pipefail
# `open -a` takes a relative path for an application's name.
app=$(cd "$1" && pwd)
mkdir -p shots
[ -f fixture.pdf ] || node scripts/installed-app.mjs fixture fixture.pdf
running() { pgrep -f "PageWise.app/Contents/MacOS" > /dev/null; }

look() {
  for _ in $(seq 1 45); do
    sleep 1
    # The web view's own page: from 54.0 the system's drawing of it is on the screen before.
    [ "$(grep -c '^page ' "$times")" -ge "$2" ] || continue
    screencapture -x "$1"
    node scripts/installed-app.mjs check "$1" > check.log 2>&1 && break
  done
  [ -f check.log ] && cat check.log
  running || { echo "::error::the app is no longer running"; return 1; }
  node scripts/installed-app.mjs check "$1"
  # As it stands once everything that opens with a document has run.
  sleep 2
  screencapture -x "$1"
}

times="$PWD/shots/times.txt"
node scripts/installed-app.mjs start "$times"
open -a "$app" --env "PAGEWISE_TIMES=$times" fixture.pdf
look shots/document.png 1
# From 51.0.0 a quit is held until the window has saved, which the script hears
# as "cancelled"; the app must still be gone soon after.
osascript -e 'quit app "PageWise"' || true
for _ in $(seq 1 15); do running || break; sleep 1; done
if running; then echo "::error::the app did not quit"; exit 1; fi
node scripts/installed-app.mjs start "$times"
open -a "$app" --env "PAGEWISE_TIMES=$times" fixture.pdf --args -AppleLanguages '(zh-Hans)' -AppleLocale zh_CN
look shots/document-zh.png 2
node scripts/installed-app.mjs times "$times"
for shot in shots/document.png shots/document-zh.png; do
  node scripts/installed-app.mjs lights "$shot"
done
