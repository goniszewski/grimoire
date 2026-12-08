import { describe, expect, it } from "vitest";
import {
  collectBunFindings,
  collectNpmFindings,
  findUnregistered,
  validateExceptions,
  type ExceptionsFile,
  type Finding,
} from "./audit-production";

describe("collectBunFindings", () => {
  it("flattens module -> advisories into findings with GHSA ids", () => {
    const json = {
      "brace-expansion": [
        { url: "https://github.com/advisories/GHSA-mh99-v99m-4gvg", severity: "high" },
        { url: "https://github.com/advisories/GHSA-qhr7-859c-m2p7", severity: "high" },
      ],
      postcss: [{ url: "https://github.com/advisories/GHSA-6g55-p6wh-862q", severity: "high" }],
    };
    const findings = collectBunFindings(json, "bun");
    expect(findings).toHaveLength(3);
    expect(findings[0]).toEqual({ package: "brace-expansion", ghsa: "GHSA-MH99-V99M-4GVG", severity: "high", source: "bun" });
  });

  it("tolerates empty and malformed reports", () => {
    expect(collectBunFindings({}, "bun")).toEqual([]);
    expect(collectBunFindings(null, "bun")).toEqual([]);
    expect(collectBunFindings({ weird: "not-an-array" }, "bun")).toEqual([]);
  });
});

describe("collectNpmFindings", () => {
  it("collects via entries from npm's vulnerabilities map", () => {
    const json = {
      vulnerabilities: {
        lodash: { via: [{ url: "https://github.com/advisories/GHSA-r5fr-rjxr-66jc", severity: "high" }] },
      },
    };
    const findings = collectNpmFindings(json, "npm");
    expect(findings).toEqual([{ package: "lodash", ghsa: "GHSA-R5FR-RJXR-66JC", severity: "high", source: "npm" }]);
  });

  it("returns nothing when clean", () => {
    expect(collectNpmFindings({ vulnerabilities: {} }, "npm")).toEqual([]);
  });
});

describe("validateExceptions", () => {
  const base: ExceptionsFile = {
    owner: "goniszewski",
    reviewDate: "2999-01-01",
    exceptions: [{ package: "postcss", ghsa: "GHSA-6G55-P6WH-862Q", severity: "high", applicability: "build-time only" }],
  };

  it("accepts a well-formed registry", () => {
    expect(validateExceptions(base, new Date("2026-11-29"))).toEqual([]);
  });

  it("rejects an expired review date", () => {
    const errors = validateExceptions({ ...base, reviewDate: "2020-01-01" }, new Date("2026-11-29"));
    expect(errors.some((e) => e.includes("in the past"))).toBe(true);
  });

  it("requires owner and applicability", () => {
    const errors = validateExceptions(
      { owner: "", reviewDate: "2999-01-01", exceptions: [{ package: "p", ghsa: "GHSA-XXXX", severity: "high", applicability: "" }] },
      new Date("2026-11-29")
    );
    expect(errors.length).toBeGreaterThanOrEqual(2);
  });
});

describe("findUnregistered", () => {
  it("flags findings without a matching package+ghsa exception", () => {
    const findings: Finding[] = [
      { package: "postcss", ghsa: "GHSA-6G55-P6WH-862Q", severity: "high", source: "bun" },
      { package: "lodash", ghsa: "GHSA-R5FR-RJXR-66JC", severity: "high", source: "npm" },
    ];
    const exceptions = [{ package: "postcss", ghsa: "GHSA-6g55-p6wh-862q", severity: "high", applicability: "x" }];
    const unregistered = findUnregistered(findings, exceptions);
    expect(unregistered).toHaveLength(1);
    expect(unregistered[0].package).toBe("lodash");
  });
});
