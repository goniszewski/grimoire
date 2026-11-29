import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Task-board integrity check (TASK-136).
 *
 * The task board lives in the private sibling workspace documented in
 * CONTEXT.md (`../_project-work/grimoire/tasks`). When that workspace is
 * present, every file under `tasks/done/` must have all acceptance criteria
 * checked (`- [x]`), unless the file records an explicit accepted limitation
 * (a line containing "Accepted limitation"). When the workspace is absent
 * (e.g. a public CI clone of this repository), the check skips with a notice.
 */

const UNCHECKED = /^- \[ \]/m;
const ACCEPTED_LIMITATION = /accepted limitation/i;

function boardDir(): string {
  const repoRoot = resolve(fileURLToPath(new URL(".", import.meta.url)), "..");
  return resolve(repoRoot, "../_project-work/grimoire/tasks");
}

export interface BoardFile {
  name: string;
  content: string;
}

export interface Violation {
  name: string;
  lines: number[];
}

/** Unchecked acceptance items per file, minus files with an accepted limitation. */
export function findViolations(files: BoardFile[]): Violation[] {
  const violations: Violation[] = [];
  for (const file of files) {
    if (!UNCHECKED.test(file.content)) continue;
    if (ACCEPTED_LIMITATION.test(file.content)) continue;
    const lines = file.content
      .split("\n")
      .map((line, index) => (UNCHECKED.test(line) ? index + 1 : 0))
      .filter((line) => line > 0);
    violations.push({ name: file.name, lines });
  }
  return violations;
}

function main(): number {
  const board = boardDir();
  if (!existsSync(board)) {
    console.log(`task-board: private workspace not found at ${board} — skipping (public checkout)`);
    return 0;
  }
  const doneDir = join(board, "done");
  if (!existsSync(doneDir)) {
    console.log(`task-board: no done/ directory at ${doneDir} — skipping`);
    return 0;
  }
  const files: BoardFile[] = readdirSync(doneDir)
    .filter((name) => name.endsWith(".md"))
    .map((name) => ({ name, content: readFileSync(join(doneDir, name), "utf8") }));
  const violations = findViolations(files);
  if (violations.length === 0) {
    console.log(`task-board: ${files.length} done task(s) have no unverified acceptance criteria`);
    return 0;
  }
  console.error(`task-board: ${violations.length} done task(s) contain unchecked acceptance criteria without an accepted limitation:`);
  for (const violation of violations) {
    console.error(`  ${violation.name} (unchecked at line(s) ${violation.lines.join(", ")})`);
  }
  console.error("Mark the criteria `- [x]` with evidence, or record an explicit `Accepted limitation` in the file.");
  return 1;
}

if (import.meta.main) {
  process.exit(main());
}
