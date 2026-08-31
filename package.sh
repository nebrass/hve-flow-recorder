#!/usr/bin/env bash
# Build a store-uploadable zip of exactly what the browser needs.
set -euo pipefail
cd "$(dirname "$0")"
VERSION=$(python3 -c "import json;print(json.load(open('manifest.json'))['version'])")
OUT="web-ext-artifacts/hve-flow-recorder-${VERSION}.zip"
mkdir -p web-ext-artifacts
python3 - "$OUT" <<'EOF'
import sys, zipfile
FILES = [
    "manifest.json", "background.js", "content.js", "selectors.js", "shim.js",
    "popup.html", "popup.css", "popup.js", "onboarding.html",
    "vendor/hve-vendor.js",
    "icons/icon16.png", "icons/icon48.png", "icons/icon128.png",
    "LICENSE", "PRIVACY.md",
]
with zipfile.ZipFile(sys.argv[1], "w", zipfile.ZIP_DEFLATED) as zf:
    for name in FILES:
        zf.write(name)
print(f"wrote {sys.argv[1]}")
EOF
