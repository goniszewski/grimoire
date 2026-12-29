import { useState, useEffect, useRef } from "react";
import { checkForUpdates, getDaemonVersion } from "@/lib/api";
import { isDemoMode } from "@/demo/enabled";

const STORAGE_KEY_LAST_CHECK = "littleimp_update_last_check_ms";
// Last successful result, so remounts within the debounce window keep the banner.
const STORAGE_KEY_LAST_RESULT = "littleimp_update_last_result";
const STORAGE_KEY_DISMISSED_VERSION = "littleimp_update_dismissed_version";
const DEBOUNCE_MS = 6 * 60 * 60 * 1000; // 6 hours

/** The shape of an update check result — mirrors the daemon contract without deep generics. */
export interface UpdateCheckResult {
  current_version: string;
  update_available: boolean;
  source: string;
  channel: string;
  latest: {
    version: string;
    tag: string;
    name: string;
    prerelease: boolean;
    published_at: string;
    url: string;
  } | null;
}

interface UseUpdateCheckResult {
  /** The update check result, or null if not yet fetched / errored. */
  result: UpdateCheckResult | null;
  /** True while the initial check is in flight. */
  loading: boolean;
  /** True if the check completed and an update is available AND not dismissed. */
  showBanner: boolean;
  /** Dismiss the current available update (persists the version). */
  dismiss: () => void;
}

function readStoredResult(): UpdateCheckResult | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY_LAST_RESULT);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as UpdateCheckResult | null;
    return parsed && typeof parsed === "object" && typeof parsed.update_available === "boolean" ? parsed : null;
  } catch {
    return null;
  }
}

export function useUpdateCheck(): UseUpdateCheckResult {
  const [result, setResult] = useState<UpdateCheckResult | null>(null);
  const [loading, setLoading] = useState(!isDemoMode);
  const [dismissedVersion, setDismissedVersion] = useState<string | null>(() => {
    try {
      return localStorage.getItem(STORAGE_KEY_DISMISSED_VERSION);
    } catch {
      return null;
    }
  });
  const fetchedRef = useRef(false);

  useEffect(() => {
    if (fetchedRef.current) return;

    if (isDemoMode) {
      setLoading(false);
      fetchedRef.current = true;
      return;
    }

    const runCheck = () => {
      setLoading(true);
      void checkForUpdates()
        .then((json) => {
          setResult(json.data ?? null);
          try {
            localStorage.setItem(STORAGE_KEY_LAST_RESULT, JSON.stringify(json.data ?? null));
            localStorage.setItem(STORAGE_KEY_LAST_CHECK, String(Date.now()));
          } catch {
            // non-critical
          }
        })
        .catch(() => {
          // Daemon unreachable or error — silently ignore, never show banner
          setResult(null);
        })
        .finally(() => {
          setLoading(false);
          fetchedRef.current = true;
        });
    };

    // Check debounce: skip if we checked within the last 6 hours
    let withinDebounce = false;
    try {
      const lastCheck = localStorage.getItem(STORAGE_KEY_LAST_CHECK);
      withinDebounce = !!lastCheck && Date.now() - Number(lastCheck) < DEBOUNCE_MS;
    } catch {
      // localStorage unavailable — proceed with the check
    }
    if (!withinDebounce) {
      runCheck();
      return;
    }

    const stored = readStoredResult();
    if (!stored) {
      setLoading(false);
      fetchedRef.current = true;
      return;
    }
    // The stored result is only valid for the version that produced it: after an
    // upgrade it would still offer the release that is now installed.
    void getDaemonVersion().then((runningVersion) => {
      if (runningVersion !== null && runningVersion === stored.current_version) {
        setResult(stored);
        setLoading(false);
        fetchedRef.current = true;
        return;
      }
      try {
        localStorage.removeItem(STORAGE_KEY_LAST_RESULT);
      } catch {
        // non-critical
      }
      runCheck();
    });
  }, []);

  const updateAvailable = result?.update_available === true;
  const latestTag = result?.latest?.tag ?? null;
  const dismissedForThisVersion =
    dismissedVersion !== null && latestTag !== null && dismissedVersion === latestTag;

  const showBanner = updateAvailable && !dismissedForThisVersion;

  const dismiss = () => {
    if (latestTag) {
      try {
        localStorage.setItem(STORAGE_KEY_DISMISSED_VERSION, latestTag);
      } catch {
        // non-critical
      }
      setDismissedVersion(latestTag);
    }
  };

  return { result, loading, showBanner, dismiss };
}
