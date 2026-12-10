#!/usr/bin/env bash
# install.sh — Grimoire installer
# Usage: ./install.sh [--upgrade] [--force] [--uninstall [--purge]]
set -euo pipefail

DAEMON_NAME="littleimpd"
SERVICE_LABEL="com.littleimp.daemon"
INSTALL_DIR="${HOME}/.local/share/littleimp/daemon"
DATA_DIR="${HOME}/.local/share/littleimp"
LOG_DIR="${DATA_DIR}/logs"
FRONTEND_INSTALL_DIR="${DATA_DIR}/dist"
CLI_BIN_DIR="${HOME}/.local/bin"
CLI_BIN="${CLI_BIN_DIR}/grimoire"
LEGACY_CLI_BIN="${CLI_BIN_DIR}/littleimp"
SETTINGS_DIR="${XDG_CONFIG_HOME:-${HOME}/.config}/littleimp"
# Staging and rollback copies live next to the install so `mv` is atomic.
DAEMON_STAGE_DIR="${DATA_DIR}/.daemon.staging"
DAEMON_BACKUP_DIR="${DATA_DIR}/.daemon.previous"
FRONTEND_STAGE_DIR="${DATA_DIR}/.dist.staging"
FRONTEND_BACKUP_DIR="${DATA_DIR}/.dist.previous"
HEALTH_URL="http://127.0.0.1:3210/health"
HEALTH_TIMEOUT=15
BUN_MIN_MAJOR=1

# Resolve script directory (where daemon source lives)
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"
FRONTEND_BUILD_DIR="${PROJECT_ROOT}/dist"

# ---------- helpers ----------
info()    { printf '\033[32m[INFO]\033[0m  %s\n' "$*"; }
warn()    { printf '\033[33m[WARN]\033[0m  %s\n' "$*"; }
error()   { printf '\033[31m[ERROR]\033[0m %s\n' "$*" >&2; }
die()     { error "$*"; exit 1; }

detect_os() {
  case "$(uname -s)" in
    Darwin) echo "macos" ;;
    Linux)  echo "linux" ;;
    *)      die "Unsupported OS: $(uname -s). Only macOS and Linux are supported." ;;
  esac
}

BUN_PATH=""

check_bun() {
  if ! command -v bun &>/dev/null; then
    die "Bun is not installed. Install it with: curl -fsSL https://bun.sh/install | bash"
  fi
  BUN_PATH="$(command -v bun)"
  local bun_version
  bun_version="$(bun --version)"
  local bun_major
  bun_major="$(printf '%s' "${bun_version}" | cut -d. -f1)"
  if (( bun_major < BUN_MIN_MAJOR )); then
    die "Bun ${BUN_MIN_MAJOR}.x or later is required (found ${bun_version}). Upgrade: bun upgrade"
  fi
  info "Found bun ${bun_version} at ${BUN_PATH}"
}

check_curl() {
  if ! command -v curl &>/dev/null; then
    die "curl is required but not found. Install curl via your system package manager."
  fi
}

stop_daemon() {
  local os
  os="$(detect_os)"
  info "Stopping existing daemon (if running)…"
  if [[ "${os}" == "macos" ]]; then
    # The LaunchAgent uses KeepAlive, so `launchctl stop` would be followed by
    # an immediate relaunch. Unload the job instead; install_autostart_macos
    # (or the rollback path) loads it again.
    local plist="${HOME}/Library/LaunchAgents/${SERVICE_LABEL}.plist"
    if [[ -f "${plist}" ]]; then
      launchctl unload -- "${plist}" 2>/dev/null || true
    fi
    launchctl stop "${SERVICE_LABEL}" 2>/dev/null || true
    # Poll until the job is no longer listed (max 10s)
    local i=0
    while launchctl list 2>/dev/null | grep -q "${SERVICE_LABEL}" && (( i < 10 )); do
      sleep 1
      (( i++ )) || true
    done
  else
    if systemctl --user is-active --quiet "${DAEMON_NAME}" 2>/dev/null; then
      systemctl --user stop "${DAEMON_NAME}" 2>/dev/null || true
      # Wait for the unit to fully stop (max 10s)
      local i=0
      while systemctl --user is-active --quiet "${DAEMON_NAME}" 2>/dev/null && (( i < 10 )); do
        sleep 1
        (( i++ )) || true
      done
    fi
  fi
}

# Prepare the new daemon tree in a staging directory. Nothing under
# INSTALL_DIR is touched here, so a failure (for example an unreachable
# registry during `bun install`) leaves the running install intact.
stage_daemon_files() {
  info "Staging daemon files…"
  mkdir -p "${DATA_DIR}"
  rm -rf "${DAEMON_STAGE_DIR}"
  mkdir -p "${DAEMON_STAGE_DIR}"
  # Copy daemon source (rsync preferred; fall back to cp -r)
  if command -v rsync &>/dev/null; then
    rsync -a --delete --exclude=node_modules --exclude=.env "${SCRIPT_DIR}/" "${DAEMON_STAGE_DIR}/"
  else
    cp -r "${SCRIPT_DIR}/." "${DAEMON_STAGE_DIR}/"
    # Remove sensitive/unnecessary files that rsync would have excluded
    rm -rf "${DAEMON_STAGE_DIR}/node_modules" "${DAEMON_STAGE_DIR}/.git" 2>/dev/null || true
    rm -f  "${DAEMON_STAGE_DIR}/.env" 2>/dev/null || true
  fi
  info "Installing dependencies…"
  # Never execute dependency lifecycle scripts from an installed archive.
  (cd "${DAEMON_STAGE_DIR}" && bun install --production --frozen-lockfile --ignore-scripts)
  info "Daemon files staged"
}

# Swap a staged directory into place, keeping the previous one as a backup
# until the new install is confirmed healthy.
swap_into_place() {
  local stage="$1" target="$2" backup="$3"
  # check_stale_backups ran before anything was stopped; a backup here would be
  # someone else's rollback copy, so never overwrite it.
  if [[ -e "${backup}" ]]; then
    die "Refusing to overwrite existing rollback copy ${backup}"
  fi
  if [[ -e "${target}" ]]; then
    mv "${target}" "${backup}"
  fi
  mv "${stage}" "${target}"
}

INSTALL_SWAPPED=0
DAEMON_STOPPED=0
DAEMON_STARTED=0
FRONTEND_STAGED=0
FORCE=0

# A .daemon.previous/.dist.previous left by an earlier failed upgrade may be
# the only copy of the last working install. Never delete it silently.
check_stale_backups() {
  local stale=() dir
  for dir in "${DAEMON_BACKUP_DIR}" "${FRONTEND_BACKUP_DIR}"; do
    if [[ -e "${dir}" ]]; then stale+=("${dir}"); fi
  done
  (( ${#stale[@]} == 0 )) && return 0
  if (( FORCE == 0 )); then
    error "Found rollback copies left by an earlier install or upgrade that did not finish:"
    for dir in "${stale[@]}"; do error "  ${dir}"; done
    error "They may hold the last working version. Restore or remove them yourself,"
    die "or rerun with --force to delete them and continue."
  fi
  for dir in "${stale[@]}"; do
    warn "--force: deleting rollback copy from an earlier install: ${dir}"
    rm -rf "${dir}"
  done
}

cleanup_staging() {
  rm -rf "${DAEMON_STAGE_DIR}" "${FRONTEND_STAGE_DIR}" 2>/dev/null || true
}

discard_backups() {
  rm -rf "${DAEMON_BACKUP_DIR}" "${FRONTEND_BACKUP_DIR}" 2>/dev/null || true
}

restart_previous_service() {
  local os
  os="$(detect_os)"
  if [[ "${os}" == "macos" ]]; then
    local plist="${HOME}/Library/LaunchAgents/${SERVICE_LABEL}.plist"
    if [[ -f "${plist}" ]]; then
      launchctl unload -- "${plist}" 2>/dev/null || true
      launchctl load -w -- "${plist}" 2>/dev/null || true
    fi
  elif [[ -f "${HOME}/.config/systemd/user/${DAEMON_NAME}.service" ]]; then
    systemctl --user daemon-reload 2>/dev/null || true
    systemctl --user restart "${DAEMON_NAME}" 2>/dev/null || true
  fi
}

# Restore the previous daemon and frontend if the install fails after the
# swap but before the new daemon has been started (and could have migrated
# the database).
# Any backup present here was created by this run (check_stale_backups
# refused or removed older ones). The previous service is restarted whenever
# this run stopped it, even if the swap failed before anything was moved.
rollback_install() {
  if [[ -d "${DAEMON_BACKUP_DIR}" || -d "${FRONTEND_BACKUP_DIR}" ]]; then
    warn "Install failed; restoring the previous installation…"
    if [[ -d "${DAEMON_BACKUP_DIR}" ]]; then
      rm -rf "${INSTALL_DIR}"
      mv "${DAEMON_BACKUP_DIR}" "${INSTALL_DIR}" || true
    fi
    if [[ -d "${FRONTEND_BACKUP_DIR}" ]]; then
      rm -rf "${FRONTEND_INSTALL_DIR}"
      mv "${FRONTEND_BACKUP_DIR}" "${FRONTEND_INSTALL_DIR}" || true
    fi
  elif (( DAEMON_STOPPED == 1 )); then
    warn "Install failed before the previous installation was replaced."
  fi
  if (( DAEMON_STOPPED == 1 )) && [[ -d "${INSTALL_DIR}" ]]; then
    restart_previous_service
    warn "Previous installation restored."
  fi
}

on_exit() {
  local status=$?
  set +e
  cleanup_staging
  if (( status != 0 && DAEMON_STARTED == 0 && (INSTALL_SWAPPED == 1 || DAEMON_STOPPED == 1) )); then
    rollback_install
  fi
  return "${status}"
}

stage_frontend_files() {
  if [[ -f "${PROJECT_ROOT}/package.json" && -f "${PROJECT_ROOT}/index.html" && -d "${PROJECT_ROOT}/src" ]]; then
    info "Building frontend bundle…"
    (cd "${PROJECT_ROOT}" && bun install --frozen-lockfile && bun run build)
  elif [[ -f "${FRONTEND_BUILD_DIR}/index.html" ]]; then
    info "Using existing frontend bundle at ${FRONTEND_BUILD_DIR}…"
  else
    warn "Frontend source/bundle not found. The daemon API will run, but the UI will not be installed."
    if [[ -d "${FRONTEND_INSTALL_DIR}" ]]; then
      warn "Removing stale frontend files from ${FRONTEND_INSTALL_DIR}…"
      # Stage an empty directory so the stale bundle is swapped out (and kept
      # as a backup until the install succeeds).
      rm -rf "${FRONTEND_STAGE_DIR}"
      mkdir -p "${FRONTEND_STAGE_DIR}"
      FRONTEND_STAGED=1
    fi
    return 0
  fi

  if [[ ! -f "${FRONTEND_BUILD_DIR}/index.html" ]]; then
    die "Frontend build did not produce ${FRONTEND_BUILD_DIR}/index.html"
  fi

  if [[ -d "${FRONTEND_INSTALL_DIR}" ]]; then
    local source_dir install_dir
    source_dir="$(cd "${FRONTEND_BUILD_DIR}" && pwd)"
    install_dir="$(cd "${FRONTEND_INSTALL_DIR}" && pwd)"
    if [[ "${source_dir}" == "${install_dir}" ]]; then
      info "Frontend bundle already installed at ${FRONTEND_INSTALL_DIR}"
      return 0
    fi
  fi

  info "Staging frontend files for ${FRONTEND_INSTALL_DIR}…"
  mkdir -p "${DATA_DIR}"
  rm -rf "${FRONTEND_STAGE_DIR}"
  mkdir -p "${FRONTEND_STAGE_DIR}"
  if command -v rsync &>/dev/null; then
    rsync -a --delete "${FRONTEND_BUILD_DIR}/" "${FRONTEND_STAGE_DIR}/"
  else
    cp -R "${FRONTEND_BUILD_DIR}/." "${FRONTEND_STAGE_DIR}/"
  fi
  FRONTEND_STAGED=1
}

install_staged_files() {
  info "Installing daemon files to ${INSTALL_DIR}…"
  INSTALL_SWAPPED=1
  swap_into_place "${DAEMON_STAGE_DIR}" "${INSTALL_DIR}" "${DAEMON_BACKUP_DIR}"
  info "Daemon files installed"
  if (( FRONTEND_STAGED == 1 )); then
    info "Installing frontend files to ${FRONTEND_INSTALL_DIR}…"
    swap_into_place "${FRONTEND_STAGE_DIR}" "${FRONTEND_INSTALL_DIR}" "${FRONTEND_BACKUP_DIR}"
    info "Frontend files installed"
  fi
}

write_cli_wrapper() {
  local cli_path="$1"
  {
    printf '#!/usr/bin/env bash\n'
    printf 'exec %q %q "$@"\n' "${BUN_PATH}" "${INSTALL_DIR}/src/cli.ts"
  } > "${cli_path}"
  chmod +x "${cli_path}"
}

is_installer_cli_wrapper() {
  local cli_path="$1"
  local escaped_cli_target
  # write_cli_wrapper uses printf %q, so paths containing spaces are escaped.
  escaped_cli_target="$(printf '%q' "${INSTALL_DIR}/src/cli.ts")"
  grep -Fq -- "${escaped_cli_target}" "${cli_path}" 2>/dev/null
}

install_cli() {
  info "Installing CLI commands to ${CLI_BIN} and ${LEGACY_CLI_BIN}…"
  mkdir -p "${CLI_BIN_DIR}"
  write_cli_wrapper "${CLI_BIN}"
  write_cli_wrapper "${LEGACY_CLI_BIN}"

  case ":${PATH}:" in
    *":${CLI_BIN_DIR}:"*) ;;
    *) warn "${CLI_BIN_DIR} is not on PATH. Add it to your shell profile to run 'grimoire' directly." ;;
  esac
  info "CLI installed: ${CLI_BIN} (legacy alias: ${LEGACY_CLI_BIN})"
}

write_default_env_file() {
  cat > "$1" <<'EOF'
# Grimoire daemon environment (read by the daemon at startup).
# Uncomment and edit a line, then restart the daemon. Variables already set
# by the service definition (HOST, PORT, DATA_DIR, NODE_ENV, LOG_FORMAT) or
# the environment take precedence over values in this file.

# Extra trusted browser origins, e.g. a reverse proxy or Tailscale Serve URL.
#CORS_ORIGINS=https://grimoire.example.ts.net

# Extra hostnames accepted in the Host header.
#ALLOWED_HOSTS=grimoire.local

# Optional extractor tokens.
#GITHUB_TOKEN=
#STACKEXCHANGE_KEY=
EOF
}

# Earlier installers copied daemon/.env.example here verbatim. Its stock
# development values were never read; now that the daemon loads this file,
# comment them out so they cannot take effect (for example the dev-server
# CORS origins). Lines the user changed are left alone.
migrate_legacy_env_file() {
  local file="$1"
  if [[ "$(head -n 1 "${file}" 2>/dev/null)" != "# littleimpd daemon configuration" ]]; then
    return 0
  fi
  local tmp="${file}.tmp.$$"
  sed \
    -e 's|^HOST=127\.0\.0\.1$|#&|' \
    -e 's|^PORT=3210$|#&|' \
    -e 's|^DATA_DIR=~/\.local/share/littleimp$|#&|' \
    -e 's|^CORS_ORIGINS=http://localhost:5173,http://127\.0\.0\.1:5173$|#&|' \
    -e 's|^LOG_FORMAT=pretty$|#&|' \
    -e 's|^NODE_ENV=development$|#&|' \
    "${file}" > "${tmp}"
  chmod 600 "${tmp}"
  mv "${tmp}" "${file}"
  info "Commented out stock development defaults in ${file}"
}

create_config_dir() {
  info "Creating data/log directories…"
  mkdir -p "${DATA_DIR}" "${LOG_DIR}"
  if [[ ! -f "${DATA_DIR}/.env" ]]; then
    write_default_env_file "${DATA_DIR}/.env"
    chmod 600 "${DATA_DIR}/.env"
    info "Created default config at ${DATA_DIR}/.env"
  else
    migrate_legacy_env_file "${DATA_DIR}/.env"
    info "Existing config found at ${DATA_DIR}/.env — keeping it"
  fi
  # SQLite database is initialized automatically by the daemon on first start
  # via runMigrations() — no manual setup required.
}

# Escape a string for safe use as the replacement side of a sed s|...|REPLACEMENT|g expression.
# Escapes backslashes, the | delimiter, and & (which means "matched text" in sed replacement).
sed_escape() {
  printf '%s' "$1" | sed 's/[\\|&]/\\&/g'
}

# ---------- autostart: macOS ----------
install_autostart_macos() {
  local plist_src="${SCRIPT_DIR}/platform/com.littleimp.daemon.plist"
  local plist_dst="${HOME}/Library/LaunchAgents/${SERVICE_LABEL}.plist"
  info "Installing LaunchAgent…"
  mkdir -p "${HOME}/Library/LaunchAgents"
  local esc_install_dir esc_data_dir esc_bun_path
  esc_install_dir="$(sed_escape "${INSTALL_DIR}")"
  esc_data_dir="$(sed_escape "${DATA_DIR}")"
  esc_bun_path="$(sed_escape "${BUN_PATH}")"
  sed \
    -e "s|__INSTALL_DIR__|${esc_install_dir}|g" \
    -e "s|__DATA_DIR__|${esc_data_dir}|g" \
    -e "s|__BUN_PATH__|${esc_bun_path}|g" \
    "${plist_src}" > "${plist_dst}"
  launchctl unload -- "${plist_dst}" 2>/dev/null || true
  launchctl load -w -- "${plist_dst}"
  info "LaunchAgent installed: ${plist_dst}"
}

# ---------- autostart: Linux ----------
install_autostart_linux() {
  local service_src="${SCRIPT_DIR}/platform/littleimp.service"
  local service_dir="${HOME}/.config/systemd/user"
  local service_dst="${service_dir}/${DAEMON_NAME}.service"
  info "Installing systemd user unit…"
  mkdir -p "${service_dir}"
  local esc_install_dir esc_bun_path
  esc_install_dir="$(sed_escape "${INSTALL_DIR}")"
  esc_bun_path="$(sed_escape "${BUN_PATH}")"
  sed \
    -e "s|__INSTALL_DIR__|${esc_install_dir}|g" \
    -e "s|__BUN_PATH__|${esc_bun_path}|g" \
    "${service_src}" > "${service_dst}"
  systemctl --user daemon-reload
  systemctl --user enable "${DAEMON_NAME}"
  info "systemd unit installed: ${service_dst}"
}

start_daemon() {
  info "Starting daemon…"
  local os
  os="$(detect_os)"
  if [[ "${os}" == "macos" ]]; then
    launchctl start "${SERVICE_LABEL}" 2>/dev/null || true
  else
    # restart (not start) so a re-run install replaces an already-running
    # daemon instead of leaving the old process serving the new files.
    systemctl --user restart "${DAEMON_NAME}"
  fi
}

wait_for_health() {
  info "Waiting for daemon to become healthy (timeout ${HEALTH_TIMEOUT}s)…"
  local now
  now="$(date +%s)"
  local deadline=$(( now + HEALTH_TIMEOUT ))
  while (( $(date +%s) < deadline )); do
    local response
    response="$(curl -sf "${HEALTH_URL}" 2>/dev/null)" && {
      info "Daemon is healthy: ${response}"
      return 0
    }
    sleep 1
  done
  warn "Daemon did not respond within ${HEALTH_TIMEOUT}s. Check logs at ${LOG_DIR}."
  return 1
}

print_success() {
  local mode="${1:-install}"
  local status_word="installed"
  if [[ "${mode}" == "upgrade" ]]; then
    status_word="upgraded"
  fi
  printf '\n\033[32m✓ Grimoire %s and running!\033[0m\n' "${status_word}"
  printf '  Health: %s\n' "${HEALTH_URL}"
  printf '  Data:   %s\n' "${DATA_DIR}"
  printf '  Logs:   %s\n' "${LOG_DIR}"
  if [[ -f "${FRONTEND_INSTALL_DIR}/index.html" ]]; then
    printf '  UI:     http://127.0.0.1:3210\n\n'
  else
    printf '  UI:     not installed (frontend bundle missing)\n\n'
  fi
}

# ---------- uninstall ----------
uninstall() {
  local purge="${1:-}"
  info "Uninstalling Grimoire (littleimpd)…"
  local os
  os="$(detect_os)"
  if [[ "${os}" == "macos" ]]; then
    local plist="${HOME}/Library/LaunchAgents/${SERVICE_LABEL}.plist"
    launchctl unload -- "${plist}" 2>/dev/null || true
    rm -f "${plist}"
    info "LaunchAgent removed"
  else
    systemctl --user stop "${DAEMON_NAME}" 2>/dev/null || true
    systemctl --user disable "${DAEMON_NAME}" 2>/dev/null || true
    rm -f "${HOME}/.config/systemd/user/${DAEMON_NAME}.service"
    systemctl --user daemon-reload
    info "systemd unit removed"
  fi
  # Remove daemon installation files
  if [[ -d "${INSTALL_DIR}" ]]; then
    rm -rf "${INSTALL_DIR}"
    info "Daemon files removed from ${INSTALL_DIR}"
  fi
  rm -rf "${DAEMON_STAGE_DIR}" "${DAEMON_BACKUP_DIR}" "${FRONTEND_STAGE_DIR}" "${FRONTEND_BACKUP_DIR}" 2>/dev/null || true
  local cli_path
  for cli_path in "${CLI_BIN}" "${LEGACY_CLI_BIN}"; do
    if [[ -f "${cli_path}" ]] && is_installer_cli_wrapper "${cli_path}"; then
      rm -f "${cli_path}"
      info "CLI command removed: ${cli_path}"
    fi
  done
  if [[ "${purge}" == "--purge" ]]; then
    if [[ -d "${DATA_DIR}" ]]; then
      rm -rf "${DATA_DIR}"
      info "Data directory removed: ${DATA_DIR}"
    fi
    # Settings (provider API keys, S3 credentials, PIN hash) live outside
    # DATA_DIR. A Homebrew install for the same user shares this file.
    # Quarantined unreadable copies and interrupted atomic writes hold the same
    # secrets as config.json itself.
    local settings_file removed_settings=0
    for settings_file in "${SETTINGS_DIR}/config.json" "${SETTINGS_DIR}"/config.json.corrupt-* "${SETTINGS_DIR}"/config.json.tmp-*; do
      if [[ -f "${settings_file}" ]]; then
        rm -f "${settings_file}"
        removed_settings=1
      fi
    done
    if (( removed_settings == 1 )); then
      rmdir "${SETTINGS_DIR}" 2>/dev/null || true
      info "Settings removed: ${SETTINGS_DIR}/config.json and its backups (shared with any Homebrew install for this user)"
    fi
  else
    info "Data preserved at: ${DATA_DIR}"
    info "To also remove data later, rerun the original source or release installer with:"
    info "  ./install.sh --uninstall --purge"
  fi
}

# ---------- main ----------
main() {
  local mode="install"

  while (( $# > 0 )); do
    case "$1" in
      --uninstall)
        uninstall "${2:-}"
        exit 0
        ;;
      --upgrade)
        mode="upgrade"
        ;;
      --force)
        FORCE=1
        ;;
      --help|-h)
        printf 'Usage: %s [--upgrade] [--force] [--uninstall [--purge]]\n' "$(basename "$0")"
        printf '  (no flags)         Fresh install of Grimoire (daemon: littleimpd)\n'
        printf '  --upgrade          Stage new files, stop daemon, swap them in, restart\n'
        printf '  --force            Delete rollback copies (%s, %s)\n' "${DAEMON_BACKUP_DIR}" "${FRONTEND_BACKUP_DIR}"
        printf '                     left by an earlier unfinished install instead of stopping\n'
        printf '  --uninstall        Stop and remove daemon and files (data preserved)\n'
        printf '  --uninstall --purge  Also delete all data at %s\n' "${DATA_DIR}"
        printf '                       and settings/credentials at %s/config.json\n' "${SETTINGS_DIR}"
        printf '\nInstalls CLI commands at %s and %s\n' "${CLI_BIN}" "${LEGACY_CLI_BIN}"
        exit 0
        ;;
      *)
        die "Unknown argument: ${1}. Run with --help for usage."
        ;;
    esac
    shift
  done

  local os
  os="$(detect_os)"
  info "Detected OS: ${os}"

  check_curl
  check_bun
  check_stale_backups

  trap on_exit EXIT

  # Build everything in staging first; the running daemon is untouched until
  # this succeeds.
  stage_daemon_files
  stage_frontend_files

  # Stop any existing daemon before swapping (a re-run fresh install too), so
  # it is not running from files that are being replaced.
  if [[ "${mode}" == "upgrade" || -d "${INSTALL_DIR}" ]]; then
    info "Stopping daemon before replacing files…"
    DAEMON_STOPPED=1
    stop_daemon
  fi

  install_staged_files
  install_cli
  create_config_dir

  case "${os}" in
    macos) install_autostart_macos ;;
    linux) install_autostart_linux ;;
  esac

  DAEMON_STARTED=1
  start_daemon
  if wait_for_health; then
    discard_backups
    print_success "${mode}"
  else
    warn "Daemon may still be starting. Check logs at ${LOG_DIR}/daemon.log"
    if [[ -d "${DAEMON_BACKUP_DIR}" ]]; then
      warn "The previous daemon files are kept at ${DAEMON_BACKUP_DIR}."
      warn "The new daemon may already have migrated the database, so restore them only if it cannot start."
      warn "The next install or upgrade stops until they are removed, or is rerun with --force."
    fi
    exit 1
  fi
}

main "$@"
