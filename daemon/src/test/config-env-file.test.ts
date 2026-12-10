import { afterEach, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { loadDataDirEnvFile, parseEnvFile } from "../config.js";

const dirs: string[] = [];
function tempDataDir(contents?: string): string {
  const dir = mkdtempSync(join(tmpdir(), "grimoire-envfile-"));
  dirs.push(dir);
  if (contents !== undefined) writeFileSync(join(dir, ".env"), contents);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("parseEnvFile", () => {
  it("parses comments, export prefixes, quotes and inline comments", () => {
    expect(
      parseEnvFile(
        [
          "# comment",
          "",
          "CORS_ORIGINS=https://a.example,https://b.example",
          "export ALLOWED_HOSTS=grimoire.local",
          'LLM_API_KEY="sk-with # hash"',
          "LLM_MODEL='gpt'",
          "PORT=4000 # inline",
          "#LLM_BASE_URL=http://ignored",
          "not a pair",
        ].join("\n")
      )
    ).toEqual({
      CORS_ORIGINS: "https://a.example,https://b.example",
      ALLOWED_HOSTS: "grimoire.local",
      LLM_API_KEY: "sk-with # hash",
      LLM_MODEL: "gpt",
      PORT: "4000",
    });
  });
});

describe("loadDataDirEnvFile", () => {
  it("fills only variables missing from the environment", () => {
    const dataDir = tempDataDir("ALLOWED_HOSTS=grimoire.local\nNODE_ENV=development\nDATA_DIR=/elsewhere\n");
    const env: NodeJS.ProcessEnv = { DATA_DIR: dataDir, NODE_ENV: "production" };

    const applied = loadDataDirEnvFile(env);

    expect(applied).toEqual(["ALLOWED_HOSTS"]);
    expect(env.ALLOWED_HOSTS).toBe("grimoire.local");
    expect(env.NODE_ENV).toBe("production");
    expect(env.DATA_DIR).toBe(dataDir);
  });

  it("treats a missing file as empty", () => {
    const dataDir = tempDataDir();
    const env: NodeJS.ProcessEnv = { DATA_DIR: dataDir };
    expect(loadDataDirEnvFile(env)).toEqual([]);
    expect(env).toEqual({ DATA_DIR: dataDir });
  });
});

describe("Config defaults", () => {
  const daemonRoot = join(import.meta.dir, "..", "..");

  function configIn(env: Record<string, string>): { CORS_ORIGINS: string[]; ALLOWED_HOSTS: string[] } {
    const result = Bun.spawnSync({
      cmd: [process.execPath, "-e", 'import { Config } from "./src/config.ts"; console.log(JSON.stringify(Config));'],
      cwd: daemonRoot,
      env: { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "", ...env },
    });
    expect(result.exitCode).toBe(0);
    return JSON.parse(result.stdout.toString());
  }

  it("does not trust dev-server origins in production", () => {
    const dataDir = tempDataDir();
    expect(configIn({ NODE_ENV: "production", DATA_DIR: dataDir }).CORS_ORIGINS).toEqual([]);
    expect(configIn({ NODE_ENV: "development", DATA_DIR: dataDir }).CORS_ORIGINS).toContain("http://127.0.0.1:8080");
  });

  it("applies DATA_DIR/.env at startup without overriding the environment", () => {
    const dataDir = tempDataDir("ALLOWED_HOSTS=grimoire.local\nCORS_ORIGINS=https://from-file.example\n");
    const config = configIn({ NODE_ENV: "production", DATA_DIR: dataDir, CORS_ORIGINS: "https://from-env.example" });
    expect(config.ALLOWED_HOSTS).toEqual(["grimoire.local"]);
    expect(config.CORS_ORIGINS).toEqual(["https://from-env.example"]);
  });
});
