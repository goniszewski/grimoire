import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Production dependency audit gate (TASK-137).
 *
 * Runs three audits and requires every finding to be covered by a reviewed
 * exception in docs/security-audit-exceptions.json:
 *
 *   1. `npm audit --omit=dev`        — root frontend production tree
 *   2. `bun audit --production`      — root bun.lock tree (includes build tooling)
 *   3. `bun audit` in daemon/        — daemon production tree
 *
 * Exception entries must carry package, ghsa, severity, applicability, plus a
 * top-level owner and reviewDate; an expired reviewDate fails the check.
 */

function repoRoot(): string {
  return resolve(fileURLToPath(new URL(".", import.meta.url)), "..");
}

export interface Finding {
  package: string;
  ghsa: string;
  severity: string;
  source: string;
}

export interface ExceptionEntry {
  package: string;
  ghsa: string;
  severity: string;
  applicability: string;
}

export interface ExceptionsFile {
  owner: string;
  reviewDate: string;
  exceptions: ExceptionEntry[];
}

const GHSA_PATTERN = /GHSA-[a-z0-9-]+/i;

function ghsaFromUrl(url: string | undefined): string {
  if (!url) return "UNKNOWN";
  const match = GHSA_PATTERN.exec(url);
  return match ? match[0].toUpperCase() : "UNKNOWN";
}

/** bun audit --json: { [module]: [{ url, severity, ... }] } */
export function collectBunFindings(json: unknown, source: string): Finding[] {
  const findings: Finding[] = [];
  if (!json || typeof json !== "object") return findings;
  for (const [module, advisories] of Object.entries(json as Record<string, unknown>)) {
    if (!Array.isArray(advisories)) continue;
    for (const advisory of advisories) {
      if (!advisory || typeof advisory !== "object") continue;
      const a = advisory as { url?: string; severity?: string };
      findings.push({ package: module, ghsa: ghsaFromUrl(a.url), severity: a.severity ?? "unknown", source });
    }
  }
  return findings;
}

/** npm audit --json: { vulnerabilities: { [pkg]: { via: [{ url, severity }] } } } */
export function collectNpmFindings(json: unknown, source: string): Finding[] {
  const findings: Finding[] = [];
  if (!json || typeof json !== "object") return findings;
  const vulns = (json as { vulnerabilities?: Record<string, { via?: unknown[] }> }).vulnerabilities ?? {};
  for (const [pkg, vuln] of Object.entries(vulns)) {
    for (const via of vuln.via ?? []) {
      if (!via || typeof via !== "object") continue;
      const v = via as { url?: string; severity?: string };
      findings.push({ package: pkg, ghsa: ghsaFromUrl(v.url), severity: v.severity ?? "unknown", source });
    }
  }
  return findings;
}

export function validateExceptions(file: ExceptionsFile, today = new Date()): string[] {
  const errors: string[] = [];
  if (!file.owner) errors.push("registry is missing a top-level owner");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(file.reviewDate ?? "")) {
    errors.push("registry reviewDate must be an ISO date (YYYY-MM-DD)");
  } else if (new Date(file.reviewDate) < today) {
    errors.push(`registry reviewDate ${file.reviewDate} is in the past — re-review the exceptions`);
  }
  for (const entry of file.exceptions ?? []) {
    if (!entry.package || !entry.ghsa || !entry.severity) {
      errors.push(`incomplete exception entry: ${JSON.stringify(entry)}`);
    }
    if (!entry.applicability) {
      errors.push(`exception ${entry.ghsa} (${entry.package}) is missing an applicability note`);
    }
  }
  return errors;
}

export function findUnregistered(findings: Finding[], exceptions: ExceptionEntry[]): Finding[] {
  const registered = new Set(exceptions.map((e) => `${e.package}:${e.ghsa}`.toLowerCase()));
  return findings.filter((f) => !registered.has(`${f.package}:${f.ghsa}`.toLowerCase()));
}

// Commands are fixed literals (npm/bun audit) with argument arrays — no shell involved.
function runCapture(command: string, args: string[], cwd: string): string {
  const proc = Bun.spawnSync([command, ...args], { cwd, stdout: "pipe", stderr: "pipe" });
  const stdout = proc.stdout.toString();
  // npm/bun audit exit non-zero when findings exist; stdout still holds the JSON report
  if (proc.exitCode !== 0 && !stdout) {
    throw new Error(`${command} ${args.join(" ")} failed in ${cwd}: ${proc.stderr.toString()}`);
  }
  return stdout;
}

function main(): number {
  const root = repoRoot();
  const registryPath = join(root, "docs/security-audit-exceptions.json");
  if (!existsSync(registryPath)) {
    console.error(`audit: missing exceptions registry at ${registryPath}`);
    return 1;
  }
  const registry = JSON.parse(readFileSync(registryPath, "utf8")) as ExceptionsFile;

  const errors = validateExceptions(registry);
  if (errors.length > 0) {
    console.error("audit: invalid exceptions registry:");
    for (const error of errors) console.error(`  ${error}`);
    return 1;
  }

  const findings = [
    ...collectNpmFindings(JSON.parse(runCapture("npm", ["audit", "--omit=dev", "--json"], root)), "npm (root, production)"),
    ...collectBunFindings(JSON.parse(runCapture("bun", ["audit", "--production", "--json"], root)), "bun (root, bun.lock)"),
    ...collectBunFindings(JSON.parse(runCapture("bun", ["audit", "--json"], join(root, "daemon"))), "bun (daemon)"),
  ];

  const unregistered = findUnregistered(findings, registry.exceptions);
  console.log(`audit: ${findings.length} finding(s) across 3 audits; ${registry.exceptions.length} reviewed exception(s), owner ${registry.owner}, reviewDate ${registry.reviewDate}`);
  if (unregistered.length > 0) {
    console.error("audit: unregistered findings (fix the dependency or add a reviewed exception with owner, applicability, and reviewDate):");
    for (const finding of unregistered) {
      console.error(`  ${finding.ghsa} ${finding.package} (${finding.severity}) via ${finding.source}`);
    }
    return 1;
  }
  console.log("audit: all findings covered by reviewed exceptions");
  return 0;
}

if (import.meta.main) {
  process.exit(main());
}
