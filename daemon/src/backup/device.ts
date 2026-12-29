/**
 * Per-install device identity.
 *
 * Several devices can share one synced backup folder (iCloud, Dropbox). Each
 * snapshot records the device that made it, so retention and the schedule
 * due-check only act on this device's own snapshots.
 *
 * The ID lives in DATA_DIR/device.json. Backups copy only explicit files
 * (snapshot.db, portable settings, media), so the file never travels in a
 * snapshot, package or S3 upload, and a restore never overwrites it.
 *
 * device.json also holds:
 * - name: a user-editable label recorded in manifests. The default names the
 *   platform and the start of the ID, never the host name.
 * - host_fingerprint: SHA-256 of a machine identifier. A data directory copied
 *   to another machine gets a new ID there, so the two machines do not share
 *   one. Skipped inside containers, where the machine ID and host name change
 *   per image or container while the data volume (and the ID) persists.
 * - previous_ids: IDs this data directory had before such a change.
 */

import { createHash } from "crypto";
import { spawnSync } from "child_process";
import {
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  writeSync,
} from "fs";
import { hostname } from "os";
import { join, resolve } from "path";
import { log } from "../logger.js";

export const DEVICE_FILE = "device.json";
export const DEVICE_NAME_MAX_LENGTH = 64;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// C0, DEL and C1 control characters.
// eslint-disable-next-line no-control-regex
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f-\u009f]/;

export interface DeviceIdentity {
  id: string;
  name: string;
  /**
   * False when device.json could not be read or written and `id` exists only
   * in memory. Retention must not prune with such an ID.
   */
  persisted: boolean;
  /** When the name was last changed through the API, if ever. */
  renamed_at: string | null;
}

/** What the identity depends on about the machine; injectable for tests. */
export interface HostInfo {
  /** SHA-256 hex of a machine identifier, or null to skip the check (containers). */
  fingerprint: string | null;
  /** Platform word used in the default name: "macOS", "Linux", "Docker", ... */
  platform: string;
}

interface DeviceFile {
  id: string;
  name?: string;
  created_at?: string;
  renamed_at?: string;
  host_fingerprint?: string;
  previous_ids?: string[];
}

const cache = new Map<string, DeviceIdentity>();
let hostInfoCache: HostInfo | null = null;
let hostInfoOverride: HostInfo | null = null;

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function readTrimmed(path: string): string | null {
  try {
    const value = readFileSync(path, "utf8").trim();
    return value || null;
  } catch {
    return null;
  }
}

/** Docker, Podman, Kubernetes and LXC containers. */
function isContainer(): boolean {
  if (existsSync("/.dockerenv") || existsSync("/run/.containerenv")) return true;
  const cgroup = readTrimmed("/proc/1/cgroup") ?? "";
  return /docker|kubepods|containerd|libpod|lxc/.test(cgroup);
}

function macPlatformUuid(): string | null {
  try {
    const out = spawnSync("/usr/sbin/ioreg", ["-rd1", "-c", "IOPlatformExpertDevice"], {
      encoding: "utf8",
      timeout: 5_000,
    });
    const match = /"IOPlatformUUID"\s*=\s*"([^"]+)"/.exec(out.stdout ?? "");
    return match ? match[1] : null;
  } catch {
    return null;
  }
}

function detectHostInfo(): HostInfo {
  if (process.platform === "linux" && isContainer()) return { fingerprint: null, platform: "Docker" };
  let raw: string | null = null;
  let platform: string;
  switch (process.platform) {
    case "darwin":
      platform = "macOS";
      raw = macPlatformUuid();
      break;
    case "linux":
      platform = "Linux";
      raw = readTrimmed("/etc/machine-id") ?? readTrimmed("/var/lib/dbus/machine-id");
      break;
    case "win32":
      platform = "Windows";
      break;
    default:
      platform = "This";
  }
  raw ??= hostname().trim() || null;
  return { fingerprint: raw ? sha256(raw) : null, platform };
}

function hostInfo(): HostInfo {
  if (hostInfoOverride) return hostInfoOverride;
  hostInfoCache ??= detectHostInfo();
  return hostInfoCache;
}

/** Test hook: replace host detection (null restores it) and forget cached identities. */
export function setHostInfoForTests(info: HostInfo | null): void {
  hostInfoOverride = info;
  cache.clear();
}

/** Test hook: forget cached identities so the next load reads device.json again. */
export function clearDeviceIdentityCache(): void {
  cache.clear();
}

export function defaultDeviceName(id: string, platform: string = hostInfo().platform): string {
  return `${platform} device ${id.slice(0, 6)}`;
}

/**
 * Validates a device label: trimmed, 1-64 characters, no control characters.
 * Returns the trimmed name or an error message.
 */
export function validateDeviceName(value: unknown): { name: string } | { error: string } {
  if (typeof value !== "string") return { error: "`name` must be a string" };
  const name = value.trim();
  const length = [...name].length;
  if (length < 1 || length > DEVICE_NAME_MAX_LENGTH) {
    return { error: `\`name\` must be 1-${DEVICE_NAME_MAX_LENGTH} characters` };
  }
  if (CONTROL_CHAR_RE.test(name)) return { error: "`name` must not contain control characters" };
  return { name };
}

function fsyncDir(dir: string): void {
  // Not every platform or file system can fsync a directory; the rename
  // itself is still atomic there.
  let fd: number | null = null;
  try {
    fd = openSync(dir, "r");
    fsyncSync(fd);
  } catch {
    /* best-effort */
  } finally {
    if (fd !== null) closeSync(fd);
  }
}

/** Atomic, durable write: temp file + fsync, fsync dir, rename, fsync dir. */
function writeDeviceFile(dataDir: string, path: string, contents: DeviceFile): void {
  mkdirSync(dataDir, { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  try {
    const fd = openSync(tmp, "w", 0o600);
    try {
      writeSync(fd, JSON.stringify(contents, null, 2));
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    fsyncDir(dataDir);
    renameSync(tmp, path);
    fsyncDir(dataDir);
  } catch (err) {
    try { rmSync(tmp, { force: true }); } catch { /* best-effort */ }
    throw err;
  }
}

type ReadResult =
  | { kind: "ok"; file: DeviceFile }
  | { kind: "missing" }
  /** The file reads fine but is not valid JSON or has no valid ID. */
  | { kind: "corrupt" }
  /** The file could not be read (permissions, I/O, evicted cloud placeholder). */
  | { kind: "unreadable"; error: string };

function readDeviceFile(dataDir: string, path: string): ReadResult {
  // iCloud Drive keeps an evicted file as ".<name>.icloud" until downloaded.
  if (!existsSync(path) && existsSync(join(dataDir, `.${DEVICE_FILE}.icloud`))) {
    return { kind: "unreadable", error: "device.json is an iCloud placeholder that is not downloaded" };
  }
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return { kind: "missing" };
    return { kind: "unreadable", error: String(err) };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { kind: "corrupt" };
  }
  if (typeof parsed !== "object" || parsed === null) return { kind: "corrupt" };
  const raw = parsed as Record<string, unknown>;
  if (typeof raw.id !== "string" || !UUID_RE.test(raw.id)) return { kind: "corrupt" };
  const file: DeviceFile = { id: raw.id.toLowerCase() };
  if (typeof raw.name === "string") file.name = raw.name;
  if (typeof raw.created_at === "string") file.created_at = raw.created_at;
  if (typeof raw.renamed_at === "string") file.renamed_at = raw.renamed_at;
  if (typeof raw.host_fingerprint === "string") file.host_fingerprint = raw.host_fingerprint;
  if (Array.isArray(raw.previous_ids)) {
    file.previous_ids = raw.previous_ids.filter((id): id is string => typeof id === "string");
  }
  return { kind: "ok", file };
}

function identityFrom(file: DeviceFile, persisted: boolean, platform: string): DeviceIdentity {
  const valid = file.name !== undefined ? validateDeviceName(file.name) : null;
  return {
    id: file.id,
    name: valid && "name" in valid ? valid.name : defaultDeviceName(file.id, platform),
    persisted,
    renamed_at: file.renamed_at ?? null,
  };
}

function newDeviceFile(host: HostInfo, previousIds?: string[]): DeviceFile {
  const id = crypto.randomUUID();
  return {
    id,
    name: defaultDeviceName(id, host.platform),
    created_at: new Date().toISOString(),
    ...(host.fingerprint ? { host_fingerprint: host.fingerprint } : {}),
    ...(previousIds && previousIds.length > 0 ? { previous_ids: previousIds } : {}),
  };
}

/** Saves a new device file; on failure the ID lives only in memory. */
function saveNew(dataDir: string, path: string, file: DeviceFile, host: HostInfo): DeviceIdentity {
  try {
    writeDeviceFile(dataDir, path, file);
    return identityFrom(file, true, host.platform);
  } catch (err) {
    log.error("Device identity: could not save device.json; using a temporary device ID", {
      path,
      error: String(err),
    });
    return identityFrom(file, false, host.platform);
  }
}

function resolveIdentity(dataDir: string): DeviceIdentity {
  const path = join(dataDir, DEVICE_FILE);
  const host = hostInfo();
  const read = readDeviceFile(dataDir, path);

  if (read.kind === "unreadable") {
    // Never overwrite a file we could not read: it may hold the real ID.
    log.error("Device identity: device.json could not be read; using a temporary device ID", {
      path,
      error: read.error,
    });
    const id = crypto.randomUUID();
    return { id, name: defaultDeviceName(id, host.platform), persisted: false, renamed_at: null };
  }

  if (read.kind === "missing") return saveNew(dataDir, path, newDeviceFile(host), host);

  if (read.kind === "corrupt") {
    const aside = `${path}.corrupt-${Date.now()}`;
    try {
      renameSync(path, aside);
    } catch (err) {
      log.error("Device identity: device.json is invalid and could not be moved aside; using a temporary device ID", {
        path,
        error: String(err),
      });
      const id = crypto.randomUUID();
      return { id, name: defaultDeviceName(id, host.platform), persisted: false, renamed_at: null };
    }
    log.warn("Device identity: device.json is invalid; moved it aside and created a new device ID", {
      path,
      moved_to: aside,
    });
    return saveNew(dataDir, path, newDeviceFile(host), host);
  }

  const file = read.file;
  if (host.fingerprint && file.host_fingerprint && file.host_fingerprint !== host.fingerprint) {
    const previousIds = [...(file.previous_ids ?? []), file.id];
    const replacement = newDeviceFile(host, previousIds);
    log.warn("Device identity: data directory was copied from another machine; created a new device ID", {
      path,
      previous_id: file.id,
      id: replacement.id,
    });
    return saveNew(dataDir, path, replacement, host);
  }

  if (host.fingerprint && !file.host_fingerprint) {
    // Files from before fingerprints adopt this machine's; the ID is kept.
    const adopted: DeviceFile = { ...file, name: identityFrom(file, true, host.platform).name, host_fingerprint: host.fingerprint };
    try {
      writeDeviceFile(dataDir, path, adopted);
    } catch (err) {
      log.warn("Device identity: could not record the host fingerprint", { path, error: String(err) });
    }
    return identityFrom(adopted, true, host.platform);
  }

  return identityFrom(file, true, host.platform);
}

/**
 * Returns this install's device identity, creating DATA_DIR/device.json on
 * first use.
 *
 * - A missing file is created.
 * - A file that reads fine but holds invalid JSON or no valid ID is moved
 *   aside as device.json.corrupt-<ms> and replaced.
 * - A file that cannot be read is left alone; the process uses a temporary
 *   in-memory ID (persisted: false) and tries the file again on the next call.
 *
 * Cached per data directory, so the ID stays stable for the process.
 */
export function loadDeviceIdentity(dataDir: string): DeviceIdentity {
  const key = resolve(dataDir);
  const cached = cache.get(key);
  if (cached?.persisted) return cached;

  let identity: DeviceIdentity;
  if (cached) {
    // Temporary ID: retry, but keep the same temporary ID while the file stays unreadable.
    const read = readDeviceFile(key, join(key, DEVICE_FILE));
    if (read.kind !== "ok") return cached;
    identity = resolveIdentity(key);
  } else {
    identity = resolveIdentity(key);
  }
  cache.set(key, identity);
  return identity;
}

/**
 * Renames this device. Throws when the name is invalid or device.json is not
 * available (a temporary ID cannot be renamed).
 */
export function setDeviceName(dataDir: string, value: unknown): DeviceIdentity {
  const valid = validateDeviceName(value);
  if ("error" in valid) throw Object.assign(new Error(valid.error), { status: 422 });
  const key = resolve(dataDir);
  const current = loadDeviceIdentity(key);
  const path = join(key, DEVICE_FILE);
  const read = current.persisted ? readDeviceFile(key, path) : null;
  if (!read || read.kind !== "ok" || read.file.id !== current.id) {
    throw Object.assign(new Error("Device identity file is not available; the name cannot be saved"), {
      status: 503,
    });
  }
  const renamedAt = new Date().toISOString();
  writeDeviceFile(key, path, { ...read.file, name: valid.name, renamed_at: renamedAt });
  const identity: DeviceIdentity = { ...current, name: valid.name, renamed_at: renamedAt };
  cache.set(key, identity);
  return identity;
}

/** Short device tag appended to snapshot folder names. */
export function deviceFolderSuffix(deviceId: string): string {
  return deviceId.slice(0, 8);
}
