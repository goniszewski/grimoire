#!/usr/bin/env bash
#
# scripts/setup-local-tools.sh
#
# Download portable Node.js and Bun runtimes into local/ so coding agents can
# run tests, type-checks, linting, and builds on hosts without system installs.
#
# Usage:
#   bash scripts/setup-local-tools.sh          # provision (idempotent)
#   bash scripts/setup-local-tools.sh --force  # re-download everything
#
# After provisioning, add local/bin to PATH:
#   export PATH="$PWD/local/bin:$PATH"
#

set -euo pipefail

REPO_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
LOCAL_DIR="$REPO_ROOT/local"
BIN_DIR="$LOCAL_DIR/bin"
FORCE="${1:-}"

NODE_VERSION="22.14.0"
NODE_URL_BASE="https://nodejs.org/dist/v${NODE_VERSION}"
NODE_SHASUMS_URL="${NODE_URL_BASE}/SHASUMS256.txt"

# Pinned Bun release (not "latest"); integrity verified against the release's
# SHASUMS256.txt manifest below.
BUN_VERSION="1.4.5"
BUN_URL_BASE="https://github.com/oven-sh/bun/releases/download/bun-v${BUN_VERSION}"
BUN_SHASUMS_URL="${BUN_URL_BASE}/SHASUMS256.txt"

mkdir -p "$BIN_DIR"

# ─── Detect platform ──────────────────────────────────────────────────────────

OS="$(uname -s | tr '[:upper:]' '[:lower:]')"
ARCH="$(uname -m)"

case "$OS" in
  darwin) OS_LABEL="darwin" ;;
  linux)  OS_LABEL="linux"  ;;
  *)
    echo "Unsupported OS: $OS"
    exit 1
    ;;
esac

case "$ARCH" in
  x86_64|amd64) ARCH_LABEL="x64"   ; ARCH_BUN="x64"       ;;
  aarch64|arm64) ARCH_LABEL="arm64" ; ARCH_BUN="aarch64"   ;;
  *)
    echo "Unsupported architecture: $ARCH"
    exit 1
    ;;
esac

echo "Detected: ${OS_LABEL}-${ARCH_LABEL}"

# ─── Helpers ──────────────────────────────────────────────────────────────────

sha256_of() {
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$1" | awk '{print $1}'
  elif command -v shasum >/dev/null 2>&1; then
    shasum -a 256 "$1" | awk '{print $1}'
  else
    echo ""
  fi
}

# Download $1 to $2 and verify its sha256 against the manifest at $3.
# Fails closed: any download/checksum error aborts the script.
verify_download() {
  local url="$1" dest="$2" shasums_url="$3"
  if ! command -v curl >/dev/null 2>&1; then
    echo "  ✗ curl is required to download toolchains"
    return 1
  fi
  if ! curl -fsSL "$url" -o "$dest"; then
    echo "  ✗ Failed to download $url"
    rm -f "$dest"
    return 1
  fi
  local sums
  sums="$(mktemp /tmp/littleimp-shasums-XXXXXX)"
  if ! curl -fsSL "$shasums_url" -o "$sums"; then
    echo "  ✗ Failed to download checksum manifest $shasums_url"
    rm -f "$dest" "$sums"
    return 1
  fi
  local expected actual
  expected="$(awk -v f="$(basename "$url")" '$2 == f {print $1}' "$sums")"
  actual="$(sha256_of "$dest")"
  rm -f "$sums"
  if [ -z "$expected" ] || [ -z "$actual" ] || [ "$expected" != "$actual" ]; then
    echo "  ✗ SHA-256 mismatch for $url (expected ${expected:-<none>}, got ${actual:-<none>})"
    rm -f "$dest"
    return 1
  fi
  echo "  ✓ SHA-256 verified for $(basename "$url")"
}

# download_and_extract <label> <url> <dest_dir> <marker> [shasums_url]
download_if_missing() {
  local label="$1"      # human-readable name
  local url="$2"
  local dest_dir="$3"
  local marker="$4"     # path whose existence signals "already extracted"
  local shasums_url="${5:-}"

  if [ -e "$marker" ] && [ "$FORCE" != "--force" ]; then
    echo "  ✓ $label already present at $dest_dir (use --force to re-download)"
    return 0
  fi

  echo "  ↓ Downloading $label …"
  rm -rf "$dest_dir"
  mkdir -p "$dest_dir"

  local tmpfile
  tmpfile="$(mktemp /tmp/littleimp-tool-XXXXXX)"

  if [ -n "$shasums_url" ]; then
    if ! verify_download "$url" "$tmpfile" "$shasums_url"; then
      rm -f "$tmpfile"
      exit 1
    fi
  elif ! curl -fsSL "$url" -o "$tmpfile"; then
    echo "  ✗ Failed to download $label from $url"
    rm -f "$tmpfile"
    exit 1
  fi

  echo "  ↓ Extracting $label …"
  case "$url" in
    *.tar.gz|*.tgz)
      tar -xzf "$tmpfile" -C "$dest_dir"
      ;;
    *.zip)
      unzip -qo "$tmpfile" -d "$dest_dir"
      ;;
    *)
      echo "  ✗ Unknown archive type: $url"
      rm -f "$tmpfile"
      exit 1
      ;;
  esac

  rm -f "$tmpfile"
  echo "  ✓ $label ready"
}

# ─── Node.js ───────────────────────────────────────────────────────────────────

NODE_DIR="$LOCAL_DIR/node-v${NODE_VERSION}"
case "${OS_LABEL}-${ARCH_LABEL}" in
  darwin-arm64) NODE_ARCH="darwin-arm64" ;;
  darwin-x64)   NODE_ARCH="darwin-x64"   ;;
  linux-x64)    NODE_ARCH="linux-x64"    ;;
  linux-arm64)  NODE_ARCH="linux-arm64"  ;;
esac
NODE_ARCHIVE="node-v${NODE_VERSION}-${NODE_ARCH}.tar.gz"
NODE_URL="${NODE_URL_BASE}/${NODE_ARCHIVE}"

download_if_missing "Node.js v${NODE_VERSION} (${NODE_ARCH})" "$NODE_URL" "$NODE_DIR" "$NODE_DIR" "$NODE_SHASUMS_URL"

# Node.js tarball extracts into a subfolder; find the actual bin/ directory
NODE_BIN="$(find "$NODE_DIR" -name node -type f 2>/dev/null | head -1)"
if [ -z "$NODE_BIN" ]; then
  echo "  ✗ Could not find node binary inside $NODE_DIR"
  exit 1
fi
NODE_BIN_DIR="$(dirname "$NODE_BIN")"

# Create / update symlinks
ln -snf "$NODE_BIN_DIR/node" "$BIN_DIR/node"
ln -snf "$NODE_BIN_DIR/npm"  "$BIN_DIR/npm"
ln -snf "$NODE_BIN_DIR/npx"  "$BIN_DIR/npx"
chmod +x "$NODE_BIN_DIR/node" "$NODE_BIN_DIR/npm" "$NODE_BIN_DIR/npx"

# ─── Bun ───────────────────────────────────────────────────────────────────────

BUN_DIR="$LOCAL_DIR/bun-v${BUN_VERSION}"
BUN_ARCHIVE="bun-${OS_LABEL}-${ARCH_BUN}.zip"
BUN_URL="${BUN_URL_BASE}/${BUN_ARCHIVE}"

download_if_missing "Bun v${BUN_VERSION} (${OS_LABEL}-${ARCH_BUN})" "$BUN_URL" "$BUN_DIR" "$BUN_DIR" "$BUN_SHASUMS_URL"

# Bun's zip extracts into a folder named bun-<os>-<arch>/; find the binary
if [ -f "$BUN_DIR/bun" ]; then
  BUN_BINARY="$BUN_DIR/bun"
else
  BUN_BINARY="$(find "$BUN_DIR" -name bun -type f 2>/dev/null | head -1)"
fi

if [ -z "$BUN_BINARY" ]; then
  echo "  ✗ Could not find bun binary inside $BUN_DIR"
  exit 1
fi

ln -snf "$BUN_BINARY" "$BIN_DIR/bun"
chmod +x "$BUN_BINARY"

# ─── Verify ────────────────────────────────────────────────────────────────────

echo ""
echo "── Tool versions ──────────────────────────────"
export PATH="$BIN_DIR:$PATH"
echo "  node:  $(node --version)"
echo "  npm:   $(npm --version)"
echo "  npx:   $(npx --version)"
echo "  bun:   $(bun --version)"
echo "────────────────────────────────────────────────"
echo ""
echo "Add to your PATH:"
echo "  export PATH=\"\$PWD/local/bin:\$PATH\""
