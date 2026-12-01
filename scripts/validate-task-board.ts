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
 *
 * TASK-141 adds state-drift checks: each task file's `**Status:**` header must
 * match the directory it lives in, and `tasks/README.md` must index every task
 * file exactly once, linking its real location with a matching status.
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

const STATES = ["backlog", "todo", "in-progress", "in-review", "done"] as const;

export interface StateFile {
  /** Directory the file lives in (one of STATES). */
  state: string;
  name: string;
  content: string;
}

const TASK_ID = /^(TASK-\d+)/;
const STATUS_HEADER = /^\*\*Status:\*\*\s*(\S+)/im;
const INDEX_ROW = /^\|\s*(TASK-\d+)\s*\|\s*\[[^\]]*\]\(([^)]+)\)\s*\|.*\|\s*([\w-]+)\s*\|\s*$/;

/** Header-vs-directory drift; also builds the id → file map used by the index check. */
function findHeaderDrift(files: StateFile[], byId: Map<string, StateFile>): string[] {
  const problems: string[] = [];
  for (const file of files) {
    const id = TASK_ID.exec(file.name)?.[1];
    if (!id) continue;
    const previous = byId.get(id);
    if (previous) problems.push(`${id}: present in both ${previous.state}/ and ${file.state}/`);
    byId.set(id, file);
    const header = STATUS_HEADER.exec(file.content)?.[1];
    if (!header) problems.push(`${file.state}/${file.name}: missing **Status:** header`);
    else if (header !== file.state) {
      problems.push(`${file.state}/${file.name}: **Status:** says "${header}" but the file is in ${file.state}/`);
    }
  }
  return problems;
}

function findIndexRowDrift(
  row: { id: string; link: string; status: string },
  file: StateFile | undefined
): string[] {
  if (!file) return [`README: ${row.id} links ${row.link} but no such task file exists`];
  const problems: string[] = [];
  const expected = `${file.state}/${file.name}`;
  if (row.link !== expected) problems.push(`README: ${row.id} links ${row.link} but the file is ${expected}`);
  if (row.status !== file.state) {
    problems.push(`README: ${row.id} status "${row.status}" but the file is in ${file.state}/`);
  }
  return problems;
}

/** Task-state drift: header vs directory, and README index vs the filesystem. */
export function findStateDrift(files: StateFile[], readme: string | null): string[] {
  const byId = new Map<string, StateFile>();
  const problems = findHeaderDrift(files, byId);
  if (readme === null) return problems;

  const indexed = new Set<string>();
  for (const line of readme.split("\n")) {
    const match = INDEX_ROW.exec(line);
    if (!match) continue;
    const [, id, link, status] = match;
    if (indexed.has(id)) problems.push(`README: ${id} is indexed more than once`);
    indexed.add(id);
    problems.push(...findIndexRowDrift({ id, link, status }, byId.get(id)));
  }
  for (const id of byId.keys()) {
    if (!indexed.has(id)) problems.push(`README: ${id} has a task file but no index row`);
  }
  return problems;
}

function readStateFiles(board: string): StateFile[] {
  const files: StateFile[] = [];
  for (const state of STATES) {
    const dir = join(board, state);
    if (!existsSync(dir)) continue;
    for (const name of readdirSync(dir).filter((n) => n.endsWith(".md"))) {
      files.push({ state, name, content: readFileSync(join(dir, name), "utf8") });
    }
  }
  return files;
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
  const readmePath = join(board, "README.md");
  const drift = findStateDrift(
    readStateFiles(board),
    existsSync(readmePath) ? readFileSync(readmePath, "utf8") : null
  );
  if (drift.length > 0) {
    console.error(`task-board: ${drift.length} task-state drift problem(s):`);
    for (const problem of drift) console.error(`  ${problem}`);
    return 1;
  }
  if (violations.length === 0) {
    console.log(`task-board: ${files.length} done task(s) have no unverified acceptance criteria; task states match the index`);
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
