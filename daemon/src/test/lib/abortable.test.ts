import { describe, it, expect } from "bun:test";
import { abortable } from "../../lib/abortable.js";

describe("abortable", () => {
  it("rejects a pending read once the signal aborts", async () => {
    const controller = new AbortController();
    const never = new Promise<string>(() => {});
    const pending = abortable(controller.signal, never);
    controller.abort();
    await expect(pending).rejects.toThrow(/abort/i);
  });

  it("passes through a read that settles first", async () => {
    const controller = new AbortController();
    await expect(abortable(controller.signal, Promise.resolve("body"))).resolves.toBe("body");
    await expect(
      abortable(controller.signal, Promise.reject(new Error("bad json")))
    ).rejects.toThrow("bad json");
  });

  it("rejects immediately when already aborted", async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(abortable(controller.signal, Promise.resolve(1))).rejects.toThrow(/abort/i);
  });
});
