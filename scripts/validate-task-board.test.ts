import { describe, expect, it } from "vitest";
import { findStateDrift, findViolations, type BoardFile } from "./validate-task-board";

function file(name: string, content: string): BoardFile {
  return { name, content };
}

describe("findViolations", () => {
  it("passes a done task with all criteria checked", () => {
    const files = [file("TASK-001.md", "# TASK-001\n\n## Acceptance Criteria\n\n- [x] Works\n")];
    expect(findViolations(files)).toEqual([]);
  });

  it("passes a done task with no acceptance criteria section", () => {
    const files = [file("TASK-002.md", "# TASK-002\n\n## Notes\n\nNothing to check.\n")];
    expect(findViolations(files)).toEqual([]);
  });

  it("flags unchecked criteria without an accepted limitation", () => {
    const files = [
      file("TASK-003.md", "# TASK-003\n\n## Acceptance Criteria\n\n- [x] Works\n- [ ] Also works\n"),
    ];
    expect(findViolations(files)).toEqual([{ name: "TASK-003.md", lines: [6] }]);
  });

  it("passes unchecked criteria when the file records an accepted limitation", () => {
    const files = [
      file(
        "TASK-004.md",
        "# TASK-004\n\n## Acceptance Criteria\n\n- [ ] Intel hardware validation\n\n## Accepted limitation (2026-11-29)\n\nNo x64 Mac available in this workspace; revisit next release cycle.\n"
      ),
    ];
    expect(findViolations(files)).toEqual([]);
  });

  it("does not treat checked boxes in other files as violations", () => {
    const files = [
      file("TASK-005.md", "- [x] a\n"),
      file("TASK-006.md", "- [ ] b\n"),
    ];
    expect(findViolations(files).map((v) => v.name)).toEqual(["TASK-006.md"]);
  });
});

describe("findStateDrift", () => {
  const task = (state: string, name: string, status = state) => ({
    state,
    name,
    content: `# ${name}\n\n**Status:** ${status}\n`,
  });
  const row = (id: string, path: string, status: string) =>
    `| ${id} | [Title](${path}) | Phase | high | ${status} |`;

  it("passes when headers, directories, and the index agree", () => {
    const files = [task("done", "TASK-001-a.md"), task("in-progress", "TASK-002-b.md")];
    const readme = [row("TASK-001", "done/TASK-001-a.md", "done"), row("TASK-002", "in-progress/TASK-002-b.md", "in-progress")].join("\n");
    expect(findStateDrift(files, readme)).toEqual([]);
  });

  it("flags a status header that disagrees with the directory", () => {
    const files = [task("done", "TASK-001-a.md", "todo")];
    const readme = row("TASK-001", "done/TASK-001-a.md", "done");
    expect(findStateDrift(files, readme)).toEqual([
      'done/TASK-001-a.md: **Status:** says "todo" but the file is in done/',
    ]);
  });

  it("flags stale index links and statuses after a file moves", () => {
    const files = [task("done", "TASK-001-a.md")];
    const readme = row("TASK-001", "in-progress/TASK-001-a.md", "in-progress");
    expect(findStateDrift(files, readme)).toEqual([
      "README: TASK-001 links in-progress/TASK-001-a.md but the file is done/TASK-001-a.md",
      'README: TASK-001 status "in-progress" but the file is in done/',
    ]);
  });

  it("flags missing, orphaned, and duplicate index rows", () => {
    const files = [task("todo", "TASK-001-a.md")];
    const readme = [row("TASK-009", "todo/TASK-009-x.md", "todo"), row("TASK-009", "todo/TASK-009-x.md", "todo")].join("\n");
    expect(findStateDrift(files, readme)).toEqual([
      "README: TASK-009 links todo/TASK-009-x.md but no such task file exists",
      "README: TASK-009 is indexed more than once",
      "README: TASK-009 links todo/TASK-009-x.md but no such task file exists",
      "README: TASK-001 has a task file but no index row",
    ]);
  });
});
