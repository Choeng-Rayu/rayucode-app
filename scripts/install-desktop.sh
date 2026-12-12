#!/usr/bin/env bash
# RayuCode Desktop universal installer for macOS and Linux.
#
#   curl -fsSL https://rayucode.com/desktop | bash
#   curl -fsSL https://rayucode.com/install-desktop.sh | bash
#
# Downloads the matching verified desktop release from Choeng-Rayu/rayucode-app
# on GitHub Releases, verifies SHA256SUMS before touching any existing install,
# and installs without requiring Python or browser quarantine.

set -euo pipefail

REPO="${RAYU_DESKTOP_REPO:-Choeng-Rayu/rayucode-app}"
VERSION="${RAYU_DESKTOP_VERSION:-}"
CHANNEL="stable"
INSTALL_DIR="${RAYU_DESKTOP_INSTALL_DIR:-}"
BIN_DIR="${RAYU_DESKTOP_BIN_DIR:-${HOME}/.local/bin}"
LINUX_FORMAT="appimage"
CREATE_DESKTOP_ENTRY=1
DO_UNINSTALL=0
TMP_DIR=""

cleanup() {
  if [ -n "${TMP_DIR:-}" ] && [ -d "${TMP_DIR:-}" ]; then
    rm -rf "$TMP_DIR"
  fi
}
trap cleanup EXIT

info() { printf '\033[1;34m%s\033[0m\n' "$*"; }
ok()   { printf '\033[1;32m%s\033[0m\n' "$*"; }
warn() { printf '\033[1;33mwarning: %s\033[0m\n' "$*" >&2; }
err()  { printf '\033[1;31merror: %s\033[0m\n' "$*" >&2; exit 1; }

usage() {
  cat <<'EOF'
RayuCode Desktop installer (macOS & Linux)

  curl -fsSL https://rayucode.com/desktop | bash

Options:
  --version <tag>          Install a specific release tag (e.g. v0.1.0 or v0.1.0-preview.4)
  --preview                Prefer the newest prerelease / preview build
  --dir <path>             Target install directory:
                             macOS default: /Applications (or ~/Applications)
                             Linux AppImage default: ~/.local/share/rayucode
  --bin-dir <path>         Linux launcher directory (default: ~/.local/bin)
  --format <type>          Linux package format: appimage (default), tar.gz, deb, or rpm
  --no-desktop-entry       Linux AppImage/tar.gz: skip creating applications menu entry
  --uninstall              Remove installed RayuCode Desktop files (keeps ~/.rayu)
  -h, --help               Show this help message

Environment:
  RAYU_DESKTOP_REPO, RAYU_DESKTOP_VERSION, RAYU_DESKTOP_INSTALL_DIR,
  RAYU_DESKTOP_BIN_DIR
EOF
}

while [ "$#" -gt 0 ]; do
  case "$1" in
    --version)
      [ "$#" -ge 2 ] || err "--version requires a value"
      VERSION="$2"
      shift 2
      ;;
    --version=*)
      VERSION="${1#--version=}"
      shift
      ;;
    --preview)
      CHANNEL="preview"
      shift
      ;;
    --dir)
      [ "$#" -ge 2 ] || err "--dir requires a value"
      INSTALL_DIR="$2"
      shift 2
      ;;
    --dir=*)
      INSTALL_DIR="${1#--dir=}"
      shift
      ;;
    --bin-dir)
      [ "$#" -ge 2 ] || err "--bin-dir requires a value"
      BIN_DIR="$2"
      shift 2
      ;;
    --bin-dir=*)
      BIN_DIR="${1#--bin-dir=}"
      shift
      ;;
    --format)
      [ "$#" -ge 2 ] || err "--format requires a value"
      LINUX_FORMAT="$2"
      shift 2
      ;;
    --format=*)
      LINUX_FORMAT="${1#--format=}"
      shift
      ;;
    --no-desktop-entry)
      CREATE_DESKTOP_ENTRY=0
      shift
      ;;
    --uninstall|--remove)
      DO_UNINSTALL=1
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      err "Unknown option: $1 (try --help)"
      ;;
  esac
done

case "$LINUX_FORMAT" in
  targz) LINUX_FORMAT="tar.gz" ;;
  appimage|tar.gz|deb|rpm) ;;
  *) err "Unsupported --format '$LINUX_FORMAT' (expected: appimage, tar.gz, deb, or rpm)" ;;
esac

OS_RAW="$(uname -s)"
case "$OS_RAW" in
  Darwin) TARGET_OS="mac" ;;
  Linux)  TARGET_OS="linux" ;;
  *)      err "Unsupported operating system: ${OS_RAW}. On Windows, run: irm https://rayucode.com/install-desktop.ps1 | iex" ;;
esac

ARCH_RAW="$(uname -m)"
if [ "$TARGET_OS" = "mac" ]; then
  case "$ARCH_RAW" in
    arm64|aarch64) TARGET_ARCH="arm64" ;;
    x86_64|amd64)  TARGET_ARCH="x64" ;;
    *) err "Unsupported macOS architecture: ${ARCH_RAW}" ;;
  esac
  if [ -z "$INSTALL_DIR" ]; then
    if [ -w "/Applications" ]; then
      INSTALL_DIR="/Applications"
    else
      INSTALL_DIR="${HOME}/Applications"
    fi
  fi
else
  case "$ARCH_RAW" in
    x86_64|amd64)
      APPIMAGE_ARCH="x86_64"
      TAR_ARCH="x64"
      DEB_ARCH="amd64"
      RPM_ARCH="x86_64"
      ;;
    arm64|aarch64)
      APPIMAGE_ARCH="arm64"
      TAR_ARCH="arm64"
      DEB_ARCH="arm64"
      RPM_ARCH="aarch64"
      ;;
    *)
      err "Unsupported Linux architecture: ${ARCH_RAW}"
      ;;
  esac
  if [ -z "$INSTALL_DIR" ]; then
    INSTALL_DIR="${XDG_DATA_HOME:-${HOME}/.local/share}/rayucode"
  fi
fi

XDG_DATA_DIR="${XDG_DATA_HOME:-${HOME}/.local/share}"
DESKTOP_ENTRY_FILE="${XDG_DATA_DIR}/applications/rayucode.desktop"
HICOLOR_DIR="${XDG_DATA_DIR}/icons/hicolor"
DESKTOP_ICON_FILE="${HICOLOR_DIR}/512x512/apps/rayucode.png"

refresh_linux_desktop_caches() {
  if [ -d "$HICOLOR_DIR" ] && command -v gtk-update-icon-cache >/dev/null 2>&1; then
    gtk-update-icon-cache -f -t "$HICOLOR_DIR" >/dev/null 2>&1 || true
  fi
  if [ -d "$(dirname "$DESKTOP_ENTRY_FILE")" ] && command -v update-desktop-database >/dev/null 2>&1; then
    update-desktop-database "$(dirname "$DESKTOP_ENTRY_FILE")" >/dev/null 2>&1 || true
  fi
}

install_linux_icons_from_dir() {
  local icons_dir="${1:-}"
  local fallback_png="${2:-}"
  if [ -n "$icons_dir" ] && [ -d "$icons_dir" ]; then
    for src_icon in "$icons_dir"/*.png; do
      [ -f "$src_icon" ] || continue
      local base size_dir
      base=$(basename "$src_icon")
      size_dir="${base%.png}"
      case "$size_dir" in
        *x*)
          mkdir -p "${HICOLOR_DIR}/${size_dir}/apps"
          cp -f "$src_icon" "${HICOLOR_DIR}/${size_dir}/apps/rayucode.png"
          chmod 644 "${HICOLOR_DIR}/${size_dir}/apps/rayucode.png"
          ;;
      esac
    done
  fi
  if [ -n "$fallback_png" ] && [ -f "$fallback_png" ]; then
    if [ ! -f "$DESKTOP_ICON_FILE" ]; then
      mkdir -p "$(dirname "$DESKTOP_ICON_FILE")"
      cp -f "$fallback_png" "$DESKTOP_ICON_FILE"
      chmod 644 "$DESKTOP_ICON_FILE"
    fi
    if [ -d "$INSTALL_DIR" ] && [ "$fallback_png" != "${INSTALL_DIR}/rayucode.png" ]; then
      cp -f "$fallback_png" "${INSTALL_DIR}/rayucode.png"
      chmod 644 "${INSTALL_DIR}/rayucode.png"
    fi
  elif [ -f "$DESKTOP_ICON_FILE" ] && [ -d "$INSTALL_DIR" ]; then
    cp -f "$DESKTOP_ICON_FILE" "${INSTALL_DIR}/rayucode.png"
    chmod 644 "${INSTALL_DIR}/rayucode.png"
  fi
}

install_linux_icons_from_appimage() {
  local appimage_path="$1"
  local extract_dir="${TMP_DIR}/appimage-icons"
  rm -rf "$extract_dir"
  mkdir -p "$extract_dir"
  (
    cd "$extract_dir"
    "$appimage_path" --appimage-extract 'usr/share/icons/hicolor/*/apps/rayucode.png' >/dev/null 2>&1 || true
    "$appimage_path" --appimage-extract 'rayucode.png' >/dev/null 2>&1 || true
    "$appimage_path" --appimage-extract 'resources/icons/*.png' >/dev/null 2>&1 || true
    "$appimage_path" --appimage-extract 'resources/icon.png' >/dev/null 2>&1 || true
  )
  local root="${extract_dir}/squashfs-root"
  if [ -d "${root}/usr/share/icons/hicolor" ]; then
    for src_icon in "${root}"/usr/share/icons/hicolor/*/apps/rayucode.png; do
      [ -f "$src_icon" ] || continue
      local size_dir
      size_dir=$(basename "$(dirname "$(dirname "$src_icon")")")
      mkdir -p "${HICOLOR_DIR}/${size_dir}/apps"
      cp -f "$src_icon" "${HICOLOR_DIR}/${size_dir}/apps/rayucode.png"
      chmod 644 "${HICOLOR_DIR}/${size_dir}/apps/rayucode.png"
    done
  fi
  local fallback_png=""
  for candidate in \
    "${HICOLOR_DIR}/512x512/apps/rayucode.png" \
    "${root}/resources/icon.png" \
    "${root}/rayucode.png"
  do
    if [ -f "$candidate" ]; then
      fallback_png="$candidate"
      break
    fi
  done
  install_linux_icons_from_dir "${root}/resources/icons" "$fallback_png"
}

write_linux_desktop_entry() {
  local launcher_path="$1"
  local icon_value="rayucode"
  if [ -f "$DESKTOP_ICON_FILE" ]; then
    icon_value="$DESKTOP_ICON_FILE"
  elif [ -f "${INSTALL_DIR}/rayucode.png" ]; then
    icon_value="${INSTALL_DIR}/rayucode.png"
  fi
  mkdir -p "$(dirname "$DESKTOP_ENTRY_FILE")"
  cat > "${DESKTOP_ENTRY_FILE}.tmp" <<EOF
[Desktop Entry]
Version=1.0
Name=RayuCode
Comment=RayuCode Desktop — cross-platform AI coding workspace
Exec=${launcher_path} %U
Icon=${icon_value}
Terminal=false
Type=Application
Categories=Development;IDE;
StartupNotify=true
StartupWMClass=rayucode
EOF
  mv -f "${DESKTOP_ENTRY_FILE}.tmp" "$DESKTOP_ENTRY_FILE"
  refresh_linux_desktop_caches
}

if [ "$DO_UNINSTALL" -eq 1 ]; then
  if [ "$TARGET_OS" = "mac" ]; then
    TARGET_APP="${INSTALL_DIR}/RayuCode.app"
    if [ -d "$TARGET_APP" ]; then
      rm -rf "$TARGET_APP"
      ok "Removed ${TARGET_APP}"
    else
      info "No RayuCode.app found at ${TARGET_APP}"
    fi
    if [ -e "${BIN_DIR}/rayucode-desktop" ] || [ -L "${BIN_DIR}/rayucode-desktop" ]; then
      rm -f "${BIN_DIR}/rayucode-desktop"
      ok "Removed ${BIN_DIR}/rayucode-desktop"
    fi
  else
    removed=0
    if [ -d "${INSTALL_DIR}/app" ]; then
      rm -rf "${INSTALL_DIR}/app"
      ok "Removed ${INSTALL_DIR}/app"
      removed=1
    fi
    for target in \
      "${INSTALL_DIR}/RayuCode.AppImage" \
      "${INSTALL_DIR}/rayucode.png" \
      "${BIN_DIR}/rayucode-desktop" \
      "${DESKTOP_ENTRY_FILE}"
    do
      if [ -e "$target" ] || [ -L "$target" ]; then
        rm -f "$target"
        ok "Removed ${target}"
        removed=1
      fi
    done
    for icon_file in "${HICOLOR_DIR}"/*/apps/rayucode.png; do
      if [ -e "$icon_file" ] || [ -L "$icon_file" ]; then
        rm -f "$icon_file"
        ok "Removed ${icon_file}"
        removed=1
      fi
    done
    if [ -d "$INSTALL_DIR" ] && [ -z "$(ls -A "$INSTALL_DIR" 2>/dev/null)" ]; then
      rmdir "$INSTALL_DIR" 2>/dev/null || true
    fi
    refresh_linux_desktop_caches
    if [ "$removed" -eq 0 ]; then
      info "No user-level AppImage or tar.gz installation found under ${INSTALL_DIR} or ${BIN_DIR}."
      info "If installed via .deb or .rpm, run: sudo apt remove rayucode (or sudo dnf remove rayucode)."
    fi
  fi
  info "User configuration and sessions in ~/.rayu were preserved."
  exit 0
fi

command -v curl >/dev/null 2>&1 || err "curl is required to download RayuCode Desktop."
command -v awk >/dev/null 2>&1 || err "awk is required by this installer."

github_get() {
  curl -fsSL --retry 3 --retry-delay 2 \
    -H "Accept: application/vnd.github+json" \
    -H "User-Agent: rayucode-desktop-installer" \
    "$1"
}

# Portable POSIX awk JSON parsers (no Python / jq dependency; works in bwk/mawk/gawk).
json_extract_tag() {
  awk '
  function handle_pair(depth, k, v, is_str) {
    if (depth == 1 && k == "tag_name" && is_str) {
      print v
      exit 0
    }
  }
  BEGIN {
    obj_depth = 0; in_str = 0; esc = 0; str_buf = ""
    expect_val = 0; cur_key = ""; lit_buf = ""
    pending_key = ""
  }
  {
    line = $0
    n = length(line)
    for (i = 1; i <= n; i++) {
      c = substr(line, i, 1)
      if (in_str) {
        if (esc) {
          str_buf = str_buf c
          esc = 0
        } else if (c == "\\") {
          esc = 1
        } else if (c == "\"") {
          in_str = 0
          if (expect_val) {
            handle_pair(obj_depth, cur_key, str_buf, 1)
            expect_val = 0
            cur_key = ""
          } else {
            pending_key = str_buf
          }
          str_buf = ""
        } else {
          str_buf = str_buf c
        }
        continue
      }

      if (c == "\"") {
        if (expect_val && lit_buf != "") { lit_buf = "" }
        in_str = 1
        esc = 0
        str_buf = ""
        continue
      }

      if (expect_val && c ~ /[A-Za-z0-9_.+-]/) {
        lit_buf = lit_buf c
        continue
      }

      if (expect_val && lit_buf != "") {
        handle_pair(obj_depth, cur_key, lit_buf, 0)
        lit_buf = ""
        expect_val = 0
        cur_key = ""
      }

      if (c == "{") {
        expect_val = 0; cur_key = ""; pending_key = ""
        obj_depth++
      } else if (c == "}") {
        expect_val = 0; cur_key = ""; pending_key = ""
        if (obj_depth > 0) obj_depth--
      } else if (c == ":") {
        if (pending_key != "") {
          cur_key = pending_key
          pending_key = ""
          expect_val = 1
          lit_buf = ""
        }
      } else if (c == "," || c == "]") {
        expect_val = 0; cur_key = ""; pending_key = ""
      }
    }
    if (expect_val && lit_buf != "") {
      handle_pair(obj_depth, cur_key, lit_buf, 0)
      lit_buf = ""
      expect_val = 0
      cur_key = ""
    }
  }'
}

json_extract_first_non_draft_tag() {
  awk '
  function handle_pair(depth, k, v, is_str) {
    if (depth == 1) {
      if (k == "tag_name" && is_str) rel_tag = v
      else if (k == "draft" && !is_str) rel_draft = v
    }
  }
  function flush_release() {
    if (rel_tag != "" && rel_draft != "true") {
      print rel_tag
      exit 0
    }
    rel_tag = ""; rel_draft = ""
  }
  BEGIN {
    obj_depth = 0; in_str = 0; esc = 0; str_buf = ""
    expect_val = 0; cur_key = ""; lit_buf = ""; pending_key = ""
    rel_tag = ""; rel_draft = ""
  }
  {
    line = $0
    n = length(line)
    for (i = 1; i <= n; i++) {
      c = substr(line, i, 1)
      if (in_str) {
        if (esc) {
          str_buf = str_buf c
          esc = 0
        } else if (c == "\\") {
          esc = 1
        } else if (c == "\"") {
          in_str = 0
          if (expect_val) {
            handle_pair(obj_depth, cur_key, str_buf, 1)
            expect_val = 0
            cur_key = ""
          } else {
            pending_key = str_buf
          }
          str_buf = ""
        } else {
          str_buf = str_buf c
        }
        continue
      }

      if (c == "\"") {
        if (expect_val && lit_buf != "") { lit_buf = "" }
        in_str = 1
        esc = 0
        str_buf = ""
        continue
      }

      if (expect_val && c ~ /[A-Za-z0-9_.+-]/) {
        lit_buf = lit_buf c
        continue
      }

      if (expect_val && lit_buf != "") {
        handle_pair(obj_depth, cur_key, lit_buf, 0)
        lit_buf = ""
        expect_val = 0
        cur_key = ""
      }

      if (c == "{") {
        if (obj_depth == 0) {
          rel_tag = ""; rel_draft = ""
        }
        expect_val = 0; cur_key = ""; pending_key = ""
        obj_depth++
      } else if (c == "}") {
        expect_val = 0; cur_key = ""; pending_key = ""
        if (obj_depth == 1) {
          flush_release()
        }
        if (obj_depth > 0) obj_depth--
      } else if (c == ":") {
        if (pending_key != "") {
          cur_key = pending_key
          pending_key = ""
          expect_val = 1
          lit_buf = ""
        }
      } else if (c == "," || c == "]") {
        expect_val = 0; cur_key = ""; pending_key = ""
      }
    }
    if (expect_val && lit_buf != "") {
      handle_pair(obj_depth, cur_key, lit_buf, 0)
      lit_buf = ""
      expect_val = 0
      cur_key = ""
    }
  }'
}

json_extract_asset_url() {
  ASSET_PATTERN="$1" awk '
  BEGIN {
    pat = ENVIRON["ASSET_PATTERN"]
    obj_depth = 0; arr_depth = 0; in_str = 0; esc = 0; str_buf = ""
    expect_val = 0; cur_key = ""; lit_buf = ""; pending_key = ""
    in_assets = 0; assets_arr_depth = 0
    asset_name = ""; asset_url = ""
  }
  {
    line = $0
    n = length(line)
    for (i = 1; i <= n; i++) {
      c = substr(line, i, 1)
      if (in_str) {
        if (esc) {
          str_buf = str_buf c
          esc = 0
        } else if (c == "\\") {
          esc = 1
        } else if (c == "\"") {
          in_str = 0
          if (expect_val) {
            if (in_assets && obj_depth == 2) {
              if (cur_key == "name") asset_name = str_buf
              else if (cur_key == "browser_download_url") asset_url = str_buf
            }
            expect_val = 0
            cur_key = ""
          } else {
            pending_key = str_buf
          }
          str_buf = ""
        } else {
          str_buf = str_buf c
        }
        continue
      }

      if (c == "\"") {
        if (expect_val && lit_buf != "") { lit_buf = "" }
        in_str = 1
        esc = 0
        str_buf = ""
        continue
      }

      if (expect_val && c ~ /[A-Za-z0-9_.+-]/) {
        lit_buf = lit_buf c
        continue
      }

      if (expect_val && lit_buf != "") {
        lit_buf = ""
        expect_val = 0
        cur_key = ""
      }

      if (c == "[") {
        arr_depth++
        if (expect_val && obj_depth == 1 && cur_key == "assets") {
          in_assets = 1
          assets_arr_depth = arr_depth
        }
        expect_val = 0; cur_key = ""; pending_key = ""
      } else if (c == "]") {
        if (in_assets && arr_depth == assets_arr_depth) {
          in_assets = 0
          assets_arr_depth = 0
        }
        if (arr_depth > 0) arr_depth--
        expect_val = 0; cur_key = ""; pending_key = ""
      } else if (c == "{") {
        if (in_assets && obj_depth == 1) {
          asset_name = ""; asset_url = ""
        }
        expect_val = 0; cur_key = ""; pending_key = ""
        obj_depth++
      } else if (c == "}") {
        if (in_assets && obj_depth == 2) {
          if (asset_name != "" && asset_url != "" && asset_name ~ pat) {
            printf "%s\t%s\n", asset_name, asset_url
            exit 0
          }
          asset_name = ""; asset_url = ""
        }
        expect_val = 0; cur_key = ""; pending_key = ""
        if (obj_depth > 0) obj_depth--
      } else if (c == ":") {
        if (pending_key != "") {
          cur_key = pending_key
          pending_key = ""
          expect_val = 1
          lit_buf = ""
        }
      } else if (c == ",") {
        expect_val = 0; cur_key = ""; pending_key = ""
      }
    }
    if (expect_val && lit_buf != "") {
      lit_buf = ""
      expect_val = 0
      cur_key = ""
    }
  }'
}

compute_sha256() {
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$1" | awk '{print tolower($1)}'
  elif command -v shasum >/dev/null 2>&1; then
    shasum -a 256 "$1" | awk '{print tolower($1)}'
  elif command -v openssl >/dev/null 2>&1; then
    openssl dgst -sha256 "$1" | awk '{print tolower($NF)}'
  else
    err "No SHA-256 tool found (expected sha256sum, shasum, or openssl)."
  fi
}

resolve_latest_stable_tag() {
  # Zero GitHub API quota path: follow https://github.com/<repo>/releases/latest redirect.
  local effective_url tag
  effective_url=$(curl -fsSL -o /dev/null -w '%{url_effective}' \
    --retry 2 --retry-delay 1 \
    -H "User-Agent: rayucode-desktop-installer" \
    "https://github.com/${REPO}/releases/latest" 2>/dev/null || true)
  if [ -n "$effective_url" ]; then
    case "$effective_url" in
      */releases/tag/*)
        tag="${effective_url##*/releases/tag/}"
        tag="${tag%%\?*}"
        tag="${tag%%#*}"
        if [ -n "$tag" ]; then
          printf '%s\n' "$tag"
          return 0
        fi
        ;;
    esac
  fi

  local latest_json
  latest_json=$(github_get "${API_BASE}/latest" 2>/dev/null || true)
  if [ -n "$latest_json" ]; then
    printf '%s' "$latest_json" | json_extract_tag || true
  fi
}

resolve_newest_release_tag() {
  # Zero GitHub API quota path: releases.atom lists all published tags (including previews).
  local atom_xml tag
  atom_xml=$(curl -fsSL --retry 2 --retry-delay 1 \
    -H "User-Agent: rayucode-desktop-installer" \
    "https://github.com/${REPO}/releases.atom" 2>/dev/null || true)
  if [ -n "$atom_xml" ]; then
    tag=$(printf '%s' "$atom_xml" | awk '
      /<entry>/ { in_entry = 1 }
      in_entry && match($0, /\/releases\/tag\/[^"'\''?#<> ]+/) {
        s = substr($0, RSTART + 14, RLENGTH - 14)
        print s
        exit 0
      }
    ' || true)
    if [ -n "$tag" ]; then
      printf '%s\n' "$tag"
      return 0
    fi
  fi

  github_get "${API_BASE}?per_page=20" 2>/dev/null | json_extract_first_non_draft_tag || true
}

detect_installed_version() {
  if [ "$TARGET_OS" = "mac" ]; then
    local plist="${INSTALL_DIR}/RayuCode.app/Contents/Info.plist"
    if [ -f "$plist" ]; then
      if command -v /usr/libexec/PlistBuddy >/dev/null 2>&1; then
        /usr/libexec/PlistBuddy -c "Print :CFBundleShortVersionString" "$plist" 2>/dev/null || true
      else
        awk '/CFBundleShortVersionString/{getline; gsub(/.*<string>|<\/string>.*/, ""); print; exit}' "$plist" 2>/dev/null || true
      fi
    fi
  else
    local ver_file="${INSTALL_DIR}/.installed-version"
    if [ -f "$ver_file" ]; then
      cat "$ver_file" 2>/dev/null || true
    fi
  fi
}

API_BASE="https://api.github.com/repos/${REPO}/releases"
if [ -z "$VERSION" ]; then
  if [ "$CHANNEL" = "preview" ]; then
    VERSION=$(resolve_newest_release_tag || true)
  else
    VERSION=$(resolve_latest_stable_tag || true)
    if [ -z "$VERSION" ]; then
      VERSION=$(resolve_newest_release_tag || true)
      if [ -n "$VERSION" ]; then
        info "No stable release found yet; installing latest preview build ${VERSION}..."
      fi
    fi
  fi
fi

if [ -z "$VERSION" ]; then
  err "Could not resolve a published RayuCode Desktop release from https://github.com/${REPO}/releases."
fi

INSTALLED_VER=$(detect_installed_version | tr -d '\r\n' || true)
if [ -n "$INSTALLED_VER" ]; then
  if [ "$INSTALLED_VER" = "$VERSION" ] || [ "v${INSTALLED_VER}" = "$VERSION" ]; then
    info "RayuCode Desktop ${VERSION} is already installed — reinstalling latest verified build..."
  else
    info "Upgrading RayuCode Desktop (${INSTALLED_VER} -> ${VERSION})..."
  fi
fi

if [ "$TARGET_OS" = "mac" ]; then
  ASSET_REGEX="^RayuCode-.*-mac-${TARGET_ARCH}\\.zip$"
else
  case "$LINUX_FORMAT" in
    appimage) ASSET_REGEX="^RayuCode-.*-linux-${APPIMAGE_ARCH}\\.AppImage$" ;;
    tar.gz)   ASSET_REGEX="^RayuCode-.*-linux-${TAR_ARCH}\\.tar\\.gz$" ;;
    deb)      ASSET_REGEX="^RayuCode-.*-linux-${DEB_ARCH}\\.deb$" ;;
    rpm)      ASSET_REGEX="^RayuCode-.*-linux-${RPM_ARCH}\\.rpm$" ;;
  esac
fi

TMP_DIR=$(mktemp -d)
DOWNLOAD_BASE="https://github.com/${REPO}/releases/download/${VERSION}"
ASSET_NAME=""
ASSET_URL=""
SUMS_URL="${DOWNLOAD_BASE}/SHA256SUMS"

# Primary zero-API-quota path: fetch SHA256SUMS directly and match platform asset name.
if curl -fsSL --retry 2 --retry-delay 1 \
  -H "User-Agent: rayucode-desktop-installer" \
  "$SUMS_URL" -o "${TMP_DIR}/SHA256SUMS" 2>/dev/null; then
  ASSET_NAME=$(awk -v pat="$ASSET_REGEX" '{
    name = $2
    sub(/^\*/, "", name)
    sub(/\r$/, "", name)
    if (name ~ pat) { print name; exit 0 }
  }' "${TMP_DIR}/SHA256SUMS" || true)
  if [ -n "$ASSET_NAME" ]; then
    ASSET_URL="${DOWNLOAD_BASE}/${ASSET_NAME}"
  fi
fi

if [ -z "$ASSET_NAME" ] || [ -z "$ASSET_URL" ]; then
  RELEASE_JSON=$(github_get "${API_BASE}/tags/${VERSION}") || err "Release tag '${VERSION}' not found in ${REPO}."
  ASSET_LINE=$(printf '%s' "$RELEASE_JSON" | json_extract_asset_url "$ASSET_REGEX" || true)
  SUMS_LINE=$(printf '%s' "$RELEASE_JSON" | json_extract_asset_url '^SHA256SUMS$' || true)

  ASSET_NAME="${ASSET_LINE%%$'\t'*}"
  ASSET_URL="${ASSET_LINE#*$'\t'}"
  SUMS_URL="${SUMS_LINE#*$'\t'}"

  if [ -z "$ASSET_NAME" ] || [ "$ASSET_URL" = "$ASSET_LINE" ] || [ -z "$ASSET_URL" ]; then
    err "Release ${VERSION} does not contain an asset matching ${ASSET_REGEX}."
  fi
  if [ -z "$SUMS_URL" ] || [ "$SUMS_URL" = "$SUMS_LINE" ]; then
    err "Release ${VERSION} is missing SHA256SUMS."
  fi
  curl -fsSL --retry 3 --retry-delay 2 "$SUMS_URL" -o "${TMP_DIR}/SHA256SUMS"
fi

info "Downloading ${ASSET_NAME} (${VERSION})..."
curl -fL --retry 3 --retry-delay 2 "$ASSET_URL" -o "${TMP_DIR}/${ASSET_NAME}"

EXPECTED_SHA=$(awk -v target="$ASSET_NAME" '{
  name = $2
  sub(/^\*/, "", name)
  sub(/\r$/, "", name)
  if (name == target) { print tolower($1); exit }
}' "${TMP_DIR}/SHA256SUMS")

if [ -z "$EXPECTED_SHA" ]; then
  err "SHA256SUMS does not contain a checksum entry for ${ASSET_NAME}."
fi

ACTUAL_SHA=$(compute_sha256 "${TMP_DIR}/${ASSET_NAME}")
if [ "$ACTUAL_SHA" != "$EXPECTED_SHA" ]; then
  err "SHA-256 verification failed for ${ASSET_NAME} (expected ${EXPECTED_SHA}, got ${ACTUAL_SHA})."
fi
ok "SHA-256 verified (${ACTUAL_SHA})."

if [ "$TARGET_OS" = "mac" ]; then
  command -v ditto >/dev/null 2>&1 || err "ditto is required on macOS to extract ${ASSET_NAME}."
  EXTRACT_DIR="${TMP_DIR}/extract"
  mkdir -p "$EXTRACT_DIR" "$INSTALL_DIR"
  ditto -xk "${TMP_DIR}/${ASSET_NAME}" "$EXTRACT_DIR"

  SOURCE_APP=$(find "$EXTRACT_DIR" -maxdepth 2 -name "RayuCode.app" -type d | head -n 1)
  [ -n "$SOURCE_APP" ] || err "Extracted archive did not contain RayuCode.app."

  TARGET_APP="${INSTALL_DIR}/RayuCode.app"
  BACKUP_APP="${INSTALL_DIR}/RayuCode.app.bak.$$"
  rm -rf "$BACKUP_APP"
  if [ -d "$TARGET_APP" ]; then
    mv "$TARGET_APP" "$BACKUP_APP"
  fi
  if ! ditto "$SOURCE_APP" "$TARGET_APP"; then
    if [ -d "$BACKUP_APP" ]; then
      rm -rf "$TARGET_APP"
      mv "$BACKUP_APP" "$TARGET_APP"
    fi
    err "Failed to install ${TARGET_APP}; restored previous installation."
  fi
  rm -rf "$BACKUP_APP"
  xattr -dr com.apple.quarantine "$TARGET_APP" >/dev/null 2>&1 || true

  MAC_LAUNCHER_PATH=""
  if mkdir -p "$BIN_DIR" 2>/dev/null; then
    MAC_LAUNCHER_CANDIDATE="${BIN_DIR}/rayucode-desktop"
    if cat > "${MAC_LAUNCHER_CANDIDATE}.tmp" 2>/dev/null <<EOF
#!/usr/bin/env bash
set -euo pipefail
exec open -a "${TARGET_APP}" "\$@"
EOF
    then
      chmod 755 "${MAC_LAUNCHER_CANDIDATE}.tmp" 2>/dev/null || true
      if mv -f "${MAC_LAUNCHER_CANDIDATE}.tmp" "$MAC_LAUNCHER_CANDIDATE" 2>/dev/null; then
        MAC_LAUNCHER_PATH="$MAC_LAUNCHER_CANDIDATE"
      else
        rm -f "${MAC_LAUNCHER_CANDIDATE}.tmp" 2>/dev/null || true
      fi
    fi
  fi

  echo ""
  ok "RayuCode Desktop ${VERSION} (${TARGET_ARCH}) is installed and ready!"
  echo "  App bundle:      ${TARGET_APP}"
  if [ -n "$MAC_LAUNCHER_PATH" ]; then
    case ":${PATH}:" in
      *":${BIN_DIR}:"*)
        echo "  Launch Desktop:  rayucode-desktop   (or: open -a '${TARGET_APP}')"
        ;;
      *)
        echo "  Launch Desktop:  open -a '${TARGET_APP}'   (or open RayuCode from Applications / Spotlight)"
        echo "  CLI launcher:    ${MAC_LAUNCHER_PATH}"
        ;;
    esac
  else
    echo "  Launch Desktop:  open -a '${TARGET_APP}'   (or open RayuCode from Applications / Spotlight)"
  fi
  echo "  Need the CLI?:   curl -fsSL https://rayucode.com/install | bash"
  exit 0
fi

case "$LINUX_FORMAT" in
  appimage)
    mkdir -p "$INSTALL_DIR" "$BIN_DIR"
    TARGET_APPIMAGE="${INSTALL_DIR}/RayuCode.AppImage"
    STAGED_APPIMAGE="${TMP_DIR}/${ASSET_NAME}"
    chmod 755 "$STAGED_APPIMAGE"
    mv -f "$STAGED_APPIMAGE" "$TARGET_APPIMAGE"
    chmod 755 "$TARGET_APPIMAGE"
    printf '%s\n' "$VERSION" > "${INSTALL_DIR}/.installed-version"

    LAUNCHER_PATH="${BIN_DIR}/rayucode-desktop"
    cat > "${LAUNCHER_PATH}.tmp" <<EOF
#!/usr/bin/env bash
set -euo pipefail
APPIMAGE="${TARGET_APPIMAGE}"
if [ "\${APPIMAGE_EXTRACT_AND_RUN:-0}" = "1" ] || [ ! -e /dev/fuse ] || [ ! -r /dev/fuse ] || { command -v ldconfig >/dev/null 2>&1 && ! ldconfig -p 2>/dev/null | grep -q 'libfuse\\.so\\.2'; }; then
  exec "\$APPIMAGE" --appimage-extract-and-run "\$@"
fi
exec "\$APPIMAGE" "\$@"
EOF
    chmod 755 "${LAUNCHER_PATH}.tmp"
    mv -f "${LAUNCHER_PATH}.tmp" "$LAUNCHER_PATH"

    if [ "$CREATE_DESKTOP_ENTRY" -eq 1 ]; then
      install_linux_icons_from_appimage "$TARGET_APPIMAGE"
      write_linux_desktop_entry "$LAUNCHER_PATH"
    fi

    echo ""
    ok "RayuCode Desktop ${VERSION} (${APPIMAGE_ARCH}) is installed and ready!"
    echo "  AppImage:        ${TARGET_APPIMAGE}"
    echo "  Launcher:        ${LAUNCHER_PATH}"
    case ":${PATH}:" in
      *":${BIN_DIR}:"*)
        echo "  Launch Desktop:  rayucode-desktop   (or open RayuCode from your app menu)"
        ;;
      *)
        warn "${BIN_DIR} is not on your PATH. Add it with: export PATH=\"${BIN_DIR}:\$PATH\""
        echo "  Launch Desktop:  ${LAUNCHER_PATH}   (or open RayuCode from your app menu)"
        ;;
    esac
    echo "  Need the CLI?:   curl -fsSL https://rayucode.com/install | bash"
    ;;
  tar.gz)
    command -v tar >/dev/null 2>&1 || err "tar is required to extract ${ASSET_NAME}."
    EXTRACT_DIR="${TMP_DIR}/extract"
    mkdir -p "$EXTRACT_DIR" "$INSTALL_DIR" "$BIN_DIR"
    tar -xzf "${TMP_DIR}/${ASSET_NAME}" -C "$EXTRACT_DIR"

    FOUND_BIN=$(find "$EXTRACT_DIR" -maxdepth 3 -name "rayucode" -type f | head -n 1)
    [ -n "$FOUND_BIN" ] || err "Extracted archive did not contain the compiled rayucode executable."
    SOURCE_APP_DIR=$(dirname "$FOUND_BIN")

    TARGET_APP_DIR="${INSTALL_DIR}/app"
    STAGED_APP_DIR="${INSTALL_DIR}/app.new"
    rm -rf "$STAGED_APP_DIR"
    mv "$SOURCE_APP_DIR" "$STAGED_APP_DIR"
    rm -rf "$TARGET_APP_DIR"
    mv "$STAGED_APP_DIR" "$TARGET_APP_DIR"
    chmod 755 "${TARGET_APP_DIR}/rayucode"
    printf '%s\n' "$VERSION" > "${INSTALL_DIR}/.installed-version"

    LAUNCHER_PATH="${BIN_DIR}/rayucode-desktop"
    cat > "${LAUNCHER_PATH}.tmp" <<EOF
#!/usr/bin/env bash
set -euo pipefail
exec "${TARGET_APP_DIR}/rayucode" "\$@"
EOF
    chmod 755 "${LAUNCHER_PATH}.tmp"
    mv -f "${LAUNCHER_PATH}.tmp" "$LAUNCHER_PATH"

    if [ "$CREATE_DESKTOP_ENTRY" -eq 1 ]; then
      install_linux_icons_from_dir "${TARGET_APP_DIR}/resources/icons" "${TARGET_APP_DIR}/resources/icon.png"
      write_linux_desktop_entry "$LAUNCHER_PATH"
    fi

    echo ""
    ok "RayuCode Desktop ${VERSION} (${TAR_ARCH} tar.gz) is installed and ready!"
    echo "  Install dir:     ${TARGET_APP_DIR}"
    echo "  Launcher:        ${LAUNCHER_PATH}"
    case ":${PATH}:" in
      *":${BIN_DIR}:"*)
        echo "  Launch Desktop:  rayucode-desktop   (or open RayuCode from your app menu)"
        ;;
      *)
        warn "${BIN_DIR} is not on your PATH. Add it with: export PATH=\"${BIN_DIR}:\$PATH\""
        echo "  Launch Desktop:  ${LAUNCHER_PATH}   (or open RayuCode from your app menu)"
        ;;
    esac
    echo "  Need the CLI?:   curl -fsSL https://rayucode.com/install | bash"
    ;;
  deb)
    info "Installing ${ASSET_NAME} via apt/dpkg (requires sudo)..."
    if command -v apt-get >/dev/null 2>&1; then
      sudo apt-get install -y "${TMP_DIR}/${ASSET_NAME}"
    else
      sudo dpkg -i "${TMP_DIR}/${ASSET_NAME}"
    fi
    echo ""
    ok "RayuCode Desktop ${VERSION} (${DEB_ARCH} .deb) is installed and ready!"
    echo "  Launch Desktop:  rayucode   (or open RayuCode from your app menu)"
    echo "  Need the CLI?:   curl -fsSL https://rayucode.com/install | bash"
    ;;
  rpm)
    info "Installing ${ASSET_NAME} via dnf/rpm (requires sudo)..."
    if command -v dnf >/dev/null 2>&1; then
      sudo dnf install -y "${TMP_DIR}/${ASSET_NAME}"
    elif command -v zypper >/dev/null 2>&1; then
      sudo zypper --non-interactive install --allow-unsigned-rpm "${TMP_DIR}/${ASSET_NAME}"
    else
      sudo rpm -Uvh "${TMP_DIR}/${ASSET_NAME}"
    fi
    echo ""
    ok "RayuCode Desktop ${VERSION} (${RPM_ARCH} .rpm) is installed and ready!"
    echo "  Launch Desktop:  rayucode   (or open RayuCode from your app menu)"
    echo "  Need the CLI?:   curl -fsSL https://rayucode.com/install | bash"
    ;;
esac
