#!/usr/bin/env bash
# RayuCode Desktop macOS installer script
# Installs RayuCode.app directly from GitHub Releases with SHA-256 verification
# and without browser-download quarantine attributes.

set -euo pipefail

REPO="${RAYU_DESKTOP_REPO:-Choeng-Rayu/rayucode-app}"
VERSION=""
CHANNEL="stable"
INSTALL_DIR=""

usage() {
  cat <<'EOF'
Usage: install-desktop.sh [OPTIONS]

Install RayuCode Desktop on macOS from verified GitHub Releases.

Options:
  --version <tag>   Install a specific release tag (e.g. v0.1.0 or v0.1.0-preview.1)
  --preview         Install the latest prerelease / preview build
  --dir <path>      Target directory for RayuCode.app (default: /Applications, or ~/Applications)
  -h, --help        Show this help message
EOF
}

while [ $# -gt 0 ]; do
  case "$1" in
    --version)
      VERSION="${2:-}"
      shift 2
      ;;
    --preview)
      CHANNEL="preview"
      shift
      ;;
    --dir)
      INSTALL_DIR="${2:-}"
      shift 2
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "Unknown option: $1" >&2
      usage >&2
      exit 1
      ;;
  esac
done

if [ "$(uname -s)" != "Darwin" ]; then
  echo "Error: install-desktop.sh is intended for macOS (Darwin)." >&2
  exit 1
fi

ARCH_RAW="$(uname -m)"
case "$ARCH_RAW" in
  arm64|aarch64)
    TARGET_ARCH="arm64"
    ;;
  x86_64)
    TARGET_ARCH="x64"
    ;;
  *)
    echo "Unsupported macOS architecture: $ARCH_RAW" >&2
    exit 1
    ;;
esac

if [ -z "$INSTALL_DIR" ]; then
  if [ -w "/Applications" ]; then
    INSTALL_DIR="/Applications"
  else
    INSTALL_DIR="${HOME}/Applications"
  fi
fi

API_BASE="https://api.github.com/repos/${REPO}/releases"
if [ -z "$VERSION" ]; then
  if [ "$CHANNEL" = "preview" ]; then
    VERSION=$(curl -fsSL "${API_BASE}?per_page=20" | python3 -c '
import json, sys
releases = json.load(sys.stdin)
for rel in releases:
    if not rel.get("draft") and rel.get("tag_name"):
        print(rel["tag_name"])
        break
')
  else
    VERSION=$(curl -fsSL "${API_BASE}/latest" | python3 -c '
import json, sys
rel = json.load(sys.stdin)
print(rel.get("tag_name", ""))
')
  fi
fi

if [ -z "$VERSION" ]; then
  echo "Error: Could not resolve a release version from https://github.com/${REPO}/releases." >&2
  exit 1
fi

RELEASE_JSON=$(curl -fsSL "${API_BASE}/tags/${VERSION}")
ASSET_INFO=$(printf '%s' "$RELEASE_JSON" | ARCH="$TARGET_ARCH" python3 -c '
import json, os, re, sys
arch = os.environ["ARCH"]
data = json.load(sys.stdin)
assets = {a["name"]: a["browser_download_url"] for a in data.get("assets", [])}
pat = re.compile(rf"^RayuCode-.*-mac-{re.escape(arch)}\.zip$")
matches = [name for name in assets if pat.match(name)]
if not matches:
    sys.exit(f"No mac-{arch}.zip asset found in release {data.get(\"tag_name\")}")
zip_name = matches[0]
sums_name = "SHA256SUMS" if "SHA256SUMS" in assets else ""
print(zip_name)
print(assets[zip_name])
print(assets.get(sums_name, ""))
')

ZIP_NAME=$(printf '%s\n' "$ASSET_INFO" | sed -n '1p')
ZIP_URL=$(printf '%s\n' "$ASSET_INFO" | sed -n '2p')
SUMS_URL=$(printf '%s\n' "$ASSET_INFO" | sed -n '3p')

if [ -z "$ZIP_URL" ] || [ -z "$SUMS_URL" ]; then
  echo "Error: Release ${VERSION} is missing ${ZIP_NAME} or SHA256SUMS." >&2
  exit 1
fi

TMP_DIR=$(mktemp -d)
trap 'rm -rf "$TMP_DIR"' EXIT

echo "Downloading ${ZIP_NAME} (${VERSION})..."
curl -fL --retry 3 --retry-delay 2 "$ZIP_URL" -o "${TMP_DIR}/${ZIP_NAME}"
curl -fsSL --retry 3 --retry-delay 2 "$SUMS_URL" -o "${TMP_DIR}/SHA256SUMS"

EXPECTED_SHA=$(awk -v target="$ZIP_NAME" '{
  name = $2
  sub(/^\*/, "", name)
  if (name == target) { print tolower($1); exit }
}' "${TMP_DIR}/SHA256SUMS")

if [ -z "$EXPECTED_SHA" ]; then
  echo "Error: SHA256SUMS does not contain checksum for ${ZIP_NAME}." >&2
  exit 1
fi

ACTUAL_SHA=$(shasum -a 256 "${TMP_DIR}/${ZIP_NAME}" | awk '{print tolower($1)}')
if [ "$ACTUAL_SHA" != "$EXPECTED_SHA" ]; then
  echo "Error: SHA-256 verification failed for ${ZIP_NAME}." >&2
  echo "  Expected: ${EXPECTED_SHA}" >&2
  echo "  Actual:   ${ACTUAL_SHA}" >&2
  exit 1
fi
echo "SHA-256 verified (${ACTUAL_SHA})."

EXTRACT_DIR="${TMP_DIR}/extract"
mkdir -p "$EXTRACT_DIR" "$INSTALL_DIR"
ditto -xk "${TMP_DIR}/${ZIP_NAME}" "$EXTRACT_DIR"

SOURCE_APP=$(find "$EXTRACT_DIR" -maxdepth 2 -name "RayuCode.app" -type d | head -n 1)
if [ -z "$SOURCE_APP" ]; then
  echo "Error: Extracted archive did not contain RayuCode.app." >&2
  exit 1
fi

TARGET_APP="${INSTALL_DIR}/RayuCode.app"
rm -rf "$TARGET_APP"
ditto "$SOURCE_APP" "$TARGET_APP"
xattr -dr com.apple.quarantine "$TARGET_APP" >/dev/null 2>&1 || true

echo ""
echo "Installed RayuCode ${VERSION} (${TARGET_ARCH}) -> ${TARGET_APP}"
echo "Launch with: open -a '${TARGET_APP}'"
