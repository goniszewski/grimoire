import {
  closeSync,
  existsSync,
  linkSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeSync,
} from "fs";
import { dirname, isAbsolute, join, relative, resolve } from "path";
import { Buffer } from "buffer";
import { verifyBackupDirectory, type BackupVerificationResult } from "./verification.js";
import {
  checksumsWithoutMedia,
  exceedsPortableMediaCap,
  isBackupMediaPath,
  manifestWithoutMedia,
  MEDIA_OMITTED_WARNING,
  PORTABLE_BACKUP_MEDIA_CAP_BYTES,
} from "./media.js";

const MAGIC = "LITTLEIMP-ENC-V1\n";
const PACKAGE_VERSION = 1;
const ARCHIVE_VERSION = 1;
const KDF_ITERATIONS = 310_000;
const SALT_BYTES = 16;
const IV_BYTES = 12;
const SNAPSHOT_FILE = "snapshot.db";
const MANIFEST_FILE = "manifest.json";
const CHECKSUM_FILE = "checksums.sha256";

type PackageMetadata = {
  version: number;
  archive: "littleimp-portable-snapshot-json-v1";
  cipher: "aes-256-gcm";
  kdf: "pbkdf2-sha256";
  iterations: number;
  salt: string;
  iv: string;
  created_at: string;
};

type ArchivePayload = {
  version: number;
  files: Array<{
    path: string;
    contents_base64: string;
  }>;
};

export type EncryptedBackupPackageResult = {
  path: string;
  source_path: string;
  encrypted: true;
  size_bytes: number;
  created_at: string;
  /** True when cached media was left out to stay within the portable size cap. */
  media_omitted?: boolean;
  warnings?: string[];
};

export class BackupPackageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BackupPackageError";
  }
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const magicBytes = encoder.encode(MAGIC);

function assertPassword(password: string): void {
  if (password.length === 0) {
    throw new BackupPackageError("Password is required for encrypted backups");
  }
}

function randomBytes(length: number): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(length);
  crypto.getRandomValues(bytes);
  return bytes;
}

function toBase64(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("base64");
}

function fromBase64(value: string): Uint8Array<ArrayBuffer> {
  return new Uint8Array(Buffer.from(value, "base64"));
}

function assertSafeBackupRelativePath(relativePath: string): void {
  if (
    !relativePath ||
    relativePath.includes("\\") ||
    relativePath.includes("..") ||
    isAbsolute(relativePath)
  ) {
    throw new BackupPackageError(`Invalid package path: ${relativePath}`);
  }
}

function isInsideDirectory(parentDir: string, childPath: string): boolean {
  const relativePath = relative(parentDir, childPath);
  return relativePath === "" || (!relativePath.startsWith("..") && !isAbsolute(relativePath));
}

function assertOutputOutsideSource(sourceDir: string, outputPath: string): void {
  if (isInsideDirectory(sourceDir, outputPath)) {
    throw new BackupPackageError("Encrypted package output must be outside the source backup directory");
  }
}

function assertPackageOutputAvailable(outputPath: string): void {
  if (existsSync(outputPath)) {
    throw new BackupPackageError(`Encrypted package output already exists: ${outputPath}`);
  }
}

function assertExtractionTargetAvailable(outputDir: string): void {
  if (!existsSync(outputDir)) return;

  const stats = statSync(outputDir);
  if (!stats.isDirectory()) {
    throw new BackupPackageError("Output path must be a directory");
  }
  if (readdirSync(outputDir).length > 0) {
    throw new BackupPackageError("Output directory must be empty before extracting an encrypted backup package");
  }
}

async function deriveKey(
  password: string,
  salt: Uint8Array<ArrayBuffer>,
  usages: KeyUsage[]
): Promise<CryptoKey> {
  const keyMaterial = await crypto.subtle.importKey(
    "raw",
    encoder.encode(password),
    "PBKDF2",
    false,
    ["deriveKey"]
  );

  return crypto.subtle.deriveKey(
    {
      name: "PBKDF2",
      salt,
      iterations: KDF_ITERATIONS,
      hash: "SHA-256",
    },
    keyMaterial,
    { name: "AES-GCM", length: 256 },
    false,
    usages
  );
}

function encodePackageHeader(metadata: PackageMetadata): Uint8Array {
  const metadataBytes = encoder.encode(JSON.stringify(metadata));
  const output = new Uint8Array(magicBytes.length + 4 + metadataBytes.length);
  output.set(magicBytes, 0);
  new DataView(output.buffer).setUint32(magicBytes.length, metadataBytes.length, false);
  output.set(metadataBytes, magicBytes.length + 4);
  return output;
}

function decodePackage(bytes: Uint8Array<ArrayBuffer>): { metadata: PackageMetadata; ciphertext: Uint8Array<ArrayBuffer> } {
  if (bytes.length < magicBytes.length + 4) {
    throw new BackupPackageError("Encrypted backup package is malformed");
  }

  for (let i = 0; i < magicBytes.length; i++) {
    if (bytes[i] !== magicBytes[i]) {
      throw new BackupPackageError("Encrypted backup package has an unsupported format");
    }
  }

  const metadataLength = new DataView(bytes.buffer, bytes.byteOffset + magicBytes.length, 4)
    .getUint32(0, false);
  const metadataStart = magicBytes.length + 4;
  const metadataEnd = metadataStart + metadataLength;
  if (metadataLength === 0 || metadataEnd > bytes.length) {
    throw new BackupPackageError("Encrypted backup package metadata is malformed");
  }

  let metadata: PackageMetadata;
  try {
    metadata = JSON.parse(decoder.decode(bytes.slice(metadataStart, metadataEnd))) as PackageMetadata;
  } catch {
    throw new BackupPackageError("Encrypted backup package metadata is malformed");
  }

  if (
    metadata.version !== PACKAGE_VERSION ||
    metadata.archive !== "littleimp-portable-snapshot-json-v1" ||
    metadata.cipher !== "aes-256-gcm" ||
    metadata.kdf !== "pbkdf2-sha256" ||
    metadata.iterations !== KDF_ITERATIONS
  ) {
    throw new BackupPackageError("Encrypted backup package uses an unsupported format");
  }

  return {
    metadata,
    ciphertext: bytes.slice(metadataEnd),
  };
}

function packageFileList(verifiedFiles: string[]): string[] {
  const files = new Set([SNAPSHOT_FILE, MANIFEST_FILE, CHECKSUM_FILE]);
  for (const file of verifiedFiles) files.add(file);
  return [...files];
}

/** Raw bytes encoded per base64 chunk; a multiple of 3 so chunks need no padding. */
const BASE64_CHUNK_BYTES = 3 * 1024 * 1024;

/**
 * Serialises the archive JSON ({"version":1,"files":[{"path","contents_base64"}]})
 * straight into one preallocated byte buffer, base64-encoding each file in
 * chunks. No string larger than one chunk is built. `replacements` supplies
 * contents for files that differ from the source directory.
 */
function buildArchiveBytes(
  sourceDir: string,
  files: string[],
  replacements: Map<string, string>
): Uint8Array<ArrayBuffer> {
  const root = resolve(sourceDir);
  const inputs = files.map((relativePath) => {
    assertSafeBackupRelativePath(relativePath);
    const replacement = replacements.get(relativePath);
    if (replacement !== undefined) {
      const data = Buffer.from(replacement, "utf8");
      return { relativePath, filePath: null, data, size: data.length };
    }
    const filePath = join(root, relativePath);
    if (!existsSync(filePath)) {
      throw new BackupPackageError(`Backup package input is missing ${relativePath}`);
    }
    return { relativePath, filePath, data: null, size: statSync(filePath).size };
  });

  const head = Buffer.from(`{"version":${ARCHIVE_VERSION},"files":[`, "utf8");
  const tail = Buffer.from("]}", "utf8");
  const entryHeads = inputs.map((input, i) =>
    Buffer.from(`${i > 0 ? "," : ""}{"path":${JSON.stringify(input.relativePath)},"contents_base64":"`, "utf8")
  );
  const entryTail = Buffer.from('"}', "utf8");
  const total = inputs.reduce(
    (sum, input, i) => sum + entryHeads[i].length + 4 * Math.ceil(input.size / 3) + entryTail.length,
    head.length + tail.length
  );

  const output = Buffer.alloc(total);
  let offset = head.copy(output, 0);
  inputs.forEach((input, i) => {
    offset += entryHeads[i].copy(output, offset);
    const data = input.data ?? readFileSync(input.filePath!);
    if (data.length !== input.size) {
      throw new BackupPackageError(`Backup package input changed while packaging: ${input.relativePath}`);
    }
    for (let start = 0; start < data.length; start += BASE64_CHUNK_BYTES) {
      offset += output.write(data.subarray(start, start + BASE64_CHUNK_BYTES).toString("base64"), offset, "ascii");
    }
    offset += entryTail.copy(output, offset);
  });
  offset += tail.copy(output, offset);
  if (offset !== total) {
    throw new BackupPackageError("Backup package archive size mismatch");
  }
  return output;
}

function parseArchive(bytes: ArrayBuffer): ArchivePayload {
  let parsed: ArchivePayload;
  try {
    parsed = JSON.parse(decoder.decode(bytes)) as ArchivePayload;
  } catch {
    throw new BackupPackageError("Decrypted backup package archive is malformed");
  }

  if (parsed.version !== ARCHIVE_VERSION || !Array.isArray(parsed.files)) {
    throw new BackupPackageError("Decrypted backup package archive is unsupported");
  }

  for (const file of parsed.files) {
    if (!file || typeof file.path !== "string" || typeof file.contents_base64 !== "string") {
      throw new BackupPackageError("Decrypted backup package archive is malformed");
    }
    assertSafeBackupRelativePath(file.path);
  }

  const uniquePaths = new Set(parsed.files.map((file) => file.path));
  if (uniquePaths.size !== parsed.files.length) {
    throw new BackupPackageError("Decrypted backup package archive contains duplicate file paths");
  }

  return parsed;
}

/**
 * Writes the package to a temporary sibling file and only then publishes it
 * under its final name, so an interrupted or failed write never leaves a
 * truncated `.littleimp-backup.enc` that looks finished and blocks retries.
 * The final name is claimed without overwriting an existing file.
 */
function writePackageAtomically(outputPath: string, chunks: Uint8Array[]): void {
  const tmpPath = `${outputPath}.partial-${process.pid}-${toBase64(randomBytes(6)).replace(/[^A-Za-z0-9]/g, "")}`;
  try {
    const fd = openSync(tmpPath, "wx", 0o600);
    try {
      for (const chunk of chunks) {
        let written = 0;
        while (written < chunk.length) {
          written += writeSync(fd, chunk, written, chunk.length - written);
        }
      }
    } finally {
      closeSync(fd);
    }
    try {
      // link() fails with EEXIST instead of replacing an existing package.
      linkSync(tmpPath, outputPath);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === "EEXIST") throw err;
      // Some filesystems (e.g. exFAT, some sync folders) lack hard links.
      if (existsSync(outputPath)) {
        throw new BackupPackageError(`Encrypted package output already exists: ${outputPath}`);
      }
      renameSync(tmpPath, outputPath);
    }
  } finally {
    try { rmSync(tmpPath, { force: true }); } catch { /* best-effort */ }
  }
}

export async function createEncryptedBackupPackage(options: {
  sourceDir: string;
  outputPath: string;
  password: string;
  /** Override of PORTABLE_BACKUP_MEDIA_CAP_BYTES (tests). */
  mediaCapBytes?: number;
}): Promise<EncryptedBackupPackageResult> {
  assertPassword(options.password);

  const sourceDir = resolve(options.sourceDir);
  const outputPath = resolve(options.outputPath);
  assertOutputOutsideSource(sourceDir, outputPath);
  assertPackageOutputAvailable(outputPath);
  const verification = await verifyBackupDirectory(sourceDir);
  const allFiles = packageFileList(verification.verified_files);
  const mediaOmitted =
    allFiles.some(isBackupMediaPath) &&
    exceedsPortableMediaCap(sourceDir, allFiles, options.mediaCapBytes ?? PORTABLE_BACKUP_MEDIA_CAP_BYTES);
  const files = mediaOmitted ? allFiles.filter((file) => !isBackupMediaPath(file)) : allFiles;
  const replacements = new Map<string, string>();
  if (mediaOmitted) {
    replacements.set(CHECKSUM_FILE, checksumsWithoutMedia(readFileSync(join(sourceDir, CHECKSUM_FILE), "utf8")));
    replacements.set(MANIFEST_FILE, manifestWithoutMedia(readFileSync(join(sourceDir, MANIFEST_FILE), "utf8")));
  }

  const salt = randomBytes(SALT_BYTES);
  const iv = randomBytes(IV_BYTES);
  const key = await deriveKey(options.password, salt, ["encrypt"]);
  const createdAt = new Date().toISOString();
  const ciphertext = new Uint8Array(
    await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, buildArchiveBytes(sourceDir, files, replacements))
  );

  const metadata: PackageMetadata = {
    version: PACKAGE_VERSION,
    archive: "littleimp-portable-snapshot-json-v1",
    cipher: "aes-256-gcm",
    kdf: "pbkdf2-sha256",
    iterations: KDF_ITERATIONS,
    salt: toBase64(salt),
    iv: toBase64(iv),
    created_at: createdAt,
  };

  mkdirSync(dirname(outputPath), { recursive: true });
  writePackageAtomically(outputPath, [encodePackageHeader(metadata), ciphertext]);

  return {
    path: outputPath,
    source_path: sourceDir,
    encrypted: true,
    size_bytes: statSync(outputPath).size,
    created_at: createdAt,
    ...(mediaOmitted ? { media_omitted: true, warnings: [MEDIA_OMITTED_WARNING] } : {}),
  };
}

export async function extractEncryptedBackupPackage(options: {
  packagePath: string;
  outputDir: string;
  password: string;
}): Promise<BackupVerificationResult> {
  assertPassword(options.password);

  const packagePath = resolve(options.packagePath);
  const outputDir = resolve(options.outputDir);
  assertExtractionTargetAvailable(outputDir);
  const bytes = new Uint8Array(await Bun.file(packagePath).arrayBuffer());
  const { metadata, ciphertext } = decodePackage(bytes);
  const key = await deriveKey(options.password, fromBase64(metadata.salt), ["decrypt"]);

  let archiveBytes: ArrayBuffer;
  try {
    archiveBytes = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: fromBase64(metadata.iv) },
      key,
      ciphertext
    );
  } catch {
    throw new BackupPackageError("Could not decrypt backup package; password is incorrect or package is corrupted");
  }

  const archive = parseArchive(archiveBytes);
  const writtenFiles: string[] = [];

  try {
    mkdirSync(outputDir, { recursive: true });
    for (const file of archive.files) {
      const filePath = join(outputDir, file.path);
      mkdirSync(dirname(filePath), { recursive: true });
      await Bun.write(filePath, fromBase64(file.contents_base64));
      writtenFiles.push(filePath);
    }

    return await verifyBackupDirectory(outputDir);
  } catch (err) {
    for (const filePath of writtenFiles.reverse()) {
      try {
        rmSync(filePath, { force: true });
      } catch {
        // Best effort cleanup after failed extraction.
      }
    }
    throw err;
  }
}
