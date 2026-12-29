import { afterEach, describe, expect, it } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { AppLockProvider, useAppLock } from "./use-app-lock";

async function sha256(value: string): Promise<string> {
  const buffer = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(buffer)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

function Page({ name }: { name: string }) {
  const lock = useAppLock();
  return <p>{name} {lock.locked ? "locked" : "unlocked"}</p>;
}

function Routes() {
  const [route, setRoute] = useState<"home" | "archive">("archive");
  return (
    <>
      <button type="button" onClick={() => setRoute(route === "home" ? "archive" : "home")}>Navigate</button>
      {route === "home" ? <Page key="home" name="Home" /> : <Page key="archive" name="Archive" />}
    </>
  );
}

afterEach(() => localStorage.clear());

describe("AppLockProvider", () => {
  it("gates every route and keeps one unlocked state across navigation", async () => {
    localStorage.setItem("little-imp-lock-hash", await sha256("secret"));
    localStorage.setItem("little-imp-lock-enabled", "true");

    render(<AppLockProvider><Routes /></AppLockProvider>);

    // A route that never called useAppLock before (e.g. /archive) is still behind the lock.
    expect(screen.queryByText(/Archive/)).not.toBeInTheDocument();
    fireEvent.change(screen.getByPlaceholderText(/password/i), { target: { value: "secret" } });
    fireEvent.submit(screen.getByPlaceholderText(/password/i).closest("form")!);

    expect(await screen.findByText("Archive unlocked")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Navigate" }));
    // Returning to Home does not ask for the password again.
    await waitFor(() => expect(screen.getByText("Home unlocked")).toBeInTheDocument());
  });

  it("renders children directly when no password is set", () => {
    render(<AppLockProvider><Page name="Home" /></AppLockProvider>);
    expect(screen.getByText("Home unlocked")).toBeInTheDocument();
  });
});
