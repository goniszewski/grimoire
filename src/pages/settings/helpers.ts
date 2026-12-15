import type { ApiBackupEntry, ApiDiagnostics, ApiEncryptedBackupPackageResult, ApiReprocessBatch, ApiRestoreResult, ApiUpdateCheckResult } from "@/lib/api";
import type { fetchAiModels } from "@/lib/api";

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function restoreSuccessDescription(result: ApiRestoreResult): string {
  return `Restart before using Grimoire again: ${result.restart_command}`;
}

export function updateCheckMessage(result: ApiUpdateCheckResult): string {
  if (result.update_available) {
    return `${result.latest?.tag ?? result.latest?.version ?? "A newer release"} is available`;
  }
  return `Grimoire ${result.current_version} is up to date`;
}

export function encryptedPackageDescription(result: ApiEncryptedBackupPackageResult): string {
  return `${formatBytes(result.size_bytes)} · ${result.path}`;
}

export function reprocessQueuedDescription(result: ApiReprocessBatch): string {
  const skipped = result.skipped > 0 ? ` · ${result.skipped} skipped` : "";
  return `${result.enqueued} jobs queued${skipped}`;
}

export function diagnosticsProviderLabel(provider: ApiDiagnostics["providers"]["llm"]): string {
  const state = provider.configured ? "configured" : "not configured";
  return provider.model ? `${provider.provider} · ${provider.model} · ${state}` : `${provider.provider} · ${state}`;
}

export function diagnosticsJson(diagnostics: ApiDiagnostics): string {
  return JSON.stringify(diagnostics, null, 2);
}

export const RESTORE_RECOVERY_STORAGE_KEY = "littleimp.restoreRecovery";

export function readStoredRestoreRecovery(): ApiRestoreResult | null {
  if (typeof window === "undefined") return null;
  const raw = window.localStorage.getItem(RESTORE_RECOVERY_STORAGE_KEY);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as ApiRestoreResult;
    if (
      typeof parsed.restored_at === "string" &&
      typeof parsed.bookmark_count === "number" &&
      typeof parsed.checksum_verified === "boolean" &&
      typeof parsed.rollback_path === "string" &&
      parsed.restart_required === true &&
      typeof parsed.restart_command === "string" &&
      typeof parsed.health_url === "string" &&
      Array.isArray(parsed.rollback_instructions)
    ) {
      return parsed;
    }
    window.localStorage.removeItem(RESTORE_RECOVERY_STORAGE_KEY);
  } catch {
    window.localStorage.removeItem(RESTORE_RECOVERY_STORAGE_KEY);
  }
  return null;
}

/** Which device made a snapshot; older snapshots did not record one. */
export function backupDeviceLabel(entry: ApiBackupEntry): string {
  if (entry.is_this_device) return "This device";
  return entry.device_name ?? "Unknown device";
}

type CatalogModel = Awaited<ReturnType<typeof fetchAiModels>>[number];

/** Model catalog entries as Combobox items, with the context window as a hint. */
export function catalogModelItems(models: CatalogModel[] | undefined) {
  return (models ?? []).map((model) => ({
    value: model.id,
    label: model.name,
    hint: model.context_length ? `${(model.context_length / 1000).toFixed(0)}k context` : undefined,
  }));
}

/** The error message to show for a failed catalog fetch, or null. */
export function catalogError(query: { isError: boolean; error: unknown }): string | null {
  if (!query.isError) return null;
  return query.error instanceof Error ? query.error.message : "Failed to load models";
}
