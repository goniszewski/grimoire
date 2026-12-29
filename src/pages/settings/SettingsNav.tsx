import { useEffect, useState } from "react";

export const SETTINGS_SECTIONS = [
  { id: "settings-ai", label: "AI", hint: "LLM, fallbacks, embeddings" },
  { id: "settings-library", label: "Library", hint: "Reprocess & rebuild" },
  { id: "settings-integrations", label: "Integrations", hint: "Browser bookmarklet & tokens" },
  { id: "settings-system", label: "System", hint: "Updates & diagnostics" },
  { id: "settings-backup", label: "Backup", hint: "Folder, schedule, remote, restore" },
] as const;

/** Highlights the section currently nearest the top of the viewport. */
function useActiveSection(ids: readonly string[], ready: boolean): string {
  const [active, setActive] = useState<string>(ids[0]);

  useEffect(() => {
    // Sections only exist once settings have loaded.
    if (!ready || typeof IntersectionObserver === "undefined") return;
    const visible = new Map<string, number>();
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) visible.set(entry.target.id, entry.boundingClientRect.top);
          else visible.delete(entry.target.id);
        }
        if (visible.size === 0) return;
        const [first] = [...visible.entries()].sort((a, b) => a[1] - b[1])[0];
        setActive(first);
      },
      { rootMargin: "-96px 0px -60% 0px", threshold: 0 }
    );
    for (const id of ids) {
      const el = document.getElementById(id);
      if (el) observer.observe(el);
    }
    return () => observer.disconnect();
  }, [ids, ready]);

  return active;
}

const ids = SETTINGS_SECTIONS.map((s) => s.id);

export function SettingsNav({ ready = true }: { ready?: boolean }) {
  const active = useActiveSection(ids, ready);
  return (
    <nav
      aria-label="Settings sections"
      className="grid h-fit grid-cols-2 gap-1 rounded-lg border bg-card p-2 text-sm lg:sticky lg:top-24 lg:grid-cols-1"
    >
      <p className="col-span-2 px-2 pb-1 pt-0.5 text-[10px] font-medium uppercase tracking-[0.14em] text-muted-foreground lg:col-auto">
        Sections
      </p>
      {SETTINGS_SECTIONS.map((section) => (
        <a
          key={section.id}
          href={`#${section.id}`}
          title={section.hint}
          aria-current={active === section.id ? "location" : undefined}
          className={`flex min-h-11 items-center rounded px-2 transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring lg:min-h-0 lg:py-1.5 ${
            active === section.id ? "bg-muted font-medium text-foreground" : "text-muted-foreground"
          }`}
        >
          {section.label}
        </a>
      ))}
    </nav>
  );
}
