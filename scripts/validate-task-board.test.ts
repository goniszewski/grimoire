import { describe, expect, it } from "vitest";
import { findViolations, type BoardFile } from "./validate-task-board";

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
