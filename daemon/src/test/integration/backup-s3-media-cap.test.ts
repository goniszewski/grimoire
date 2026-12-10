import { afterAll, describe, expect, it, mock } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "fs";
import { join } from "path";
import { tmpdir } from "os";

const uploads = new Map<string, Uint8Array>();
mock.module("../../lib/s3.js", () => ({
  s3ConfigPresent: () => true,
  uploadToS3: async (_cfg: unknown, key: string, data: Uint8Array) => {
    uploads.set(key, data);
    return `s3://bucket/${key}`;
  },
  downloadFromS3: async () => new Uint8Array(),
  listS3Objects: async () => [],
  testS3Connection: async () => undefined,
}));

const { uploadBackupToS3 } = await import("../../routes/backup.js");

const S3 = {
  endpoint: "",
  bucket: "bucket",
  access_key: "a",
  secret_key: "s",
  region: "us-east-1",
  prefix: "p/",
};
const HASH = "0".repeat(64);
const MEDIA = "media-cache/bookmarks/b1/big.png";

const tmp = mkdtempSync(join(tmpdir(), "littleimp-s3-cap-"));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

function fakeBackup(name: string): string {
  const dir = join(tmp, name);
  mkdirSync(join(dir, "data"), { recursive: true });
  mkdirSync(join(dir, "media-cache", "bookmarks", "b1"), { recursive: true });
  writeFileSync(join(dir, "snapshot.db"), "db");
  writeFileSync(join(dir, "data", "settings.json"), "{}");
  writeFileSync(join(dir, MEDIA), "x".repeat(4096));
  writeFileSync(
    join(dir, "manifest.json"),
    JSON.stringify({ backup_format_version: 1, included_files: ["snapshot.db", "data/settings.json", MEDIA] })
  );
  writeFileSync(
    join(dir, "checksums.sha256"),
    `${HASH}  snapshot.db\n${HASH}  data/settings.json\n${HASH}  ${MEDIA}\n`
  );
  return dir;
}

describe("uploadBackupToS3 media cap", () => {
  it("leaves media out (and out of the uploaded checksums and manifest) above the cap", async () => {
    uploads.clear();
    const result = await uploadBackupToS3(S3, fakeBackup("big"), { mediaCapBytes: 1024 });
    expect(result.media_omitted).toBe(true);
    expect([...uploads.keys()].some((key) => key.includes("media-cache"))).toBe(false);
    const checksums = new TextDecoder().decode(uploads.get("p/big/checksums.sha256"));
    expect(checksums).not.toContain(MEDIA);
    expect(checksums).toContain("snapshot.db");
    const manifest = JSON.parse(new TextDecoder().decode(uploads.get("p/big/manifest.json")));
    expect(manifest.media_omitted).toBe(true);
    expect(manifest.included_files).not.toContain(MEDIA);
    expect(uploads.has("p/big/snapshot.db")).toBe(true);
  });

  it("uploads media when the backup is under the cap", async () => {
    uploads.clear();
    const result = await uploadBackupToS3(S3, fakeBackup("small"));
    expect(result.media_omitted).toBe(false);
    expect(uploads.has(`p/small/${MEDIA}`)).toBe(true);
    expect(new TextDecoder().decode(uploads.get("p/small/checksums.sha256"))).toContain(MEDIA);
  });
});
