import { defaultKeyedGateways } from "../../daemon/src/api/gateway-defaults";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import React from "react";
import Settings from "./Settings";

vi.mock("sonner", () => ({
  toast: { error: vi.fn(), success: vi.fn(), info: vi.fn(), warning: vi.fn() },
}));

vi.mock("@/lib/api", () => ({
  DAEMON_URL: "http://127.0.0.1:3210",
  ApiError: class ApiError extends Error {},
  checkForUpdates: vi.fn(),
  fetchAiModels: vi.fn(),
  getReprocessStatus: vi.fn(),
  getDiagnostics: vi.fn(),
  getSettings: vi.fn(),
  testAiConnection: vi.fn(),
  testEmbeddingsConnection: vi.fn(),
  reprocessBookmarks: vi.fn(),
  updateSettings: vi.fn(),
  checkHealthAfterRestore: vi.fn(),
  listIntegrationTokens: vi.fn(),
  createIntegrationToken: vi.fn(),
  revokeIntegrationToken: vi.fn(),
  rotateIntegrationToken: vi.fn(),
}));

vi.mock("@/lib/bookmarklet", () => ({
  generateBookmarkletUrl: vi.fn(() => "javascript:void(0)"),
}));

vi.mock("@/hooks/use-backup", () => ({
  useBackupList: vi.fn(),
  useCreateBackup: vi.fn(),
  useRestoreBackup: vi.fn(),
  useRestoreRemoteBackup: vi.fn(),
  useBackupListWithRemote: vi.fn(),
  useTestS3Connection: vi.fn(),
  useBackupSchedule: vi.fn(),
  useUpdateBackupSchedule: vi.fn(),
  useBackupDestination: vi.fn(),
  useUpdateBackupDestination: vi.fn(),
  useBackupDevice: vi.fn(),
  useUpdateBackupDevice: vi.fn(),
  useVerifyBackup: vi.fn(),
  useCreateEncryptedBackupPackage: vi.fn(),
  useVerifyEncryptedBackupPackage: vi.fn(),
  useRestoreEncryptedBackupPackage: vi.fn(),
}));

import * as api from "@/lib/api";
import * as backupHooks from "@/hooks/use-backup";

const mockedGetSettings = api.getSettings as unknown as ReturnType<typeof vi.fn>;
const mockedTestAiConnection = api.testAiConnection as unknown as ReturnType<typeof vi.fn>;
const mockedFetchAiModels = (api as unknown as { fetchAiModels: ReturnType<typeof vi.fn> }).fetchAiModels;
const mockedCheckForUpdates = (api as unknown as { checkForUpdates: ReturnType<typeof vi.fn> }).checkForUpdates;
const mockedCheckHealthAfterRestore = (api as unknown as { checkHealthAfterRestore: ReturnType<typeof vi.fn> }).checkHealthAfterRestore;
const mockedGetDiagnostics = (api as unknown as { getDiagnostics: ReturnType<typeof vi.fn> }).getDiagnostics;
const mockedReprocessBookmarks = (api as unknown as { reprocessBookmarks: ReturnType<typeof vi.fn> }).reprocessBookmarks;
const mockedGetReprocessStatus = (api as unknown as { getReprocessStatus: ReturnType<typeof vi.fn> }).getReprocessStatus;
const mockedListIntegrationTokens = (api as unknown as { listIntegrationTokens: ReturnType<typeof vi.fn> }).listIntegrationTokens;
const mockedUseBackupList = backupHooks.useBackupList as unknown as ReturnType<typeof vi.fn>;
const mockedUseCreateBackup = backupHooks.useCreateBackup as unknown as ReturnType<typeof vi.fn>;
const mockedUseRestoreBackup = backupHooks.useRestoreBackup as unknown as ReturnType<typeof vi.fn>;
const mockedUseRestoreRemoteBackup = backupHooks.useRestoreRemoteBackup as unknown as ReturnType<typeof vi.fn>;
const mockedUseBackupListWithRemote = backupHooks.useBackupListWithRemote as unknown as ReturnType<typeof vi.fn>;
const mockedUseTestS3Connection = backupHooks.useTestS3Connection as unknown as ReturnType<typeof vi.fn>;
const mockedUseBackupSchedule = backupHooks.useBackupSchedule as unknown as ReturnType<typeof vi.fn>;
const mockedUseUpdateBackupSchedule = backupHooks.useUpdateBackupSchedule as unknown as ReturnType<typeof vi.fn>;
const mockedUseBackupDestination = backupHooks.useBackupDestination as unknown as ReturnType<typeof vi.fn>;
const mockedUseUpdateBackupDestination = backupHooks.useUpdateBackupDestination as unknown as ReturnType<typeof vi.fn>;
const mockedUseBackupDevice = backupHooks.useBackupDevice as unknown as ReturnType<typeof vi.fn>;
const mockedUseUpdateBackupDevice = backupHooks.useUpdateBackupDevice as unknown as ReturnType<typeof vi.fn>;
const mockedUseVerifyBackup = backupHooks.useVerifyBackup as unknown as ReturnType<typeof vi.fn>;
const mockedUseCreateEncryptedBackupPackage = backupHooks.useCreateEncryptedBackupPackage as unknown as ReturnType<typeof vi.fn>;
const mockedUseVerifyEncryptedBackupPackage = backupHooks.useVerifyEncryptedBackupPackage as unknown as ReturnType<typeof vi.fn>;
const mockedUseRestoreEncryptedBackupPackage = backupHooks.useRestoreEncryptedBackupPackage as unknown as ReturnType<typeof vi.fn>;

function settingsResponse(aiPatch: Record<string, unknown> = {}) {
  const ai = {
    provider: "none" as const,
    fallbacks: [] as string[],
    openai: { api_key: "", model: "gpt-4o-mini" },
    ollama: { base_url: "http://localhost:11434", model: "llama3" },
    anthropic: {
      api_key: "",
      base_url: "https://api.anthropic.com",
      model: "claude-sonnet-4-6",
    },
    openrouter: {
      api_key: "",
      base_url: "https://openrouter.ai/api/v1",
      model: "openai/gpt-latest",
    },
    openai_compatible: {
      api_key: "",
      base_url: "http://localhost:8000/v1",
      model: "custom-chat-model",
    },
    ...defaultKeyedGateways(),
    litellm: { api_key: "", base_url: "http://localhost:4000", model: "gpt-4o-mini" },
    embeddings: {
      provider: "openai" as const,
      model: "text-embedding-3-small",
      openai: { api_key: "" },
      ollama: { base_url: "" },
      openai_compatible: {
        api_key: "",
        base_url: "http://localhost:8000/v1",
        model: "custom-embedding-model",
      },
    },
    ...aiPatch,
  };

  return {
    data: {
      ai,
      app: {
        autostart: false,
        theme: "system" as const,
        lock: { enabled: false, pin_hash: "" },
      },
      backup: {
        local: { destination_path: "" },
        schedule: { enabled: false, cron: "0 3 * * *", retention_count: 7 },
        s3: {
          endpoint: "",
          bucket: "",
          access_key: "",
          secret_key: "",
          region: "us-east-1",
          prefix: "little-imp-backups/",
        },
      },
      runtime: {
        llm: {
          enabled: false,
          provider: "none" as const,
          model: null,
          base_url: null,
        },
        llm_fallbacks: [] as unknown[],
        embeddings: {
          enabled: false,
          provider: "openai" as const,
          model: "text-embedding-3-small",
          base_url: "https://api.openai.com/v1",
        },
        capabilities: {
          enrichment: false,
          semantic_search: false,
          related_bookmarks: false,
          organization_agent: false,
        },
      },
    },
  };
}

function makeWrapper() {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return ({ children }: { children: React.ReactNode }) => (
    <MemoryRouter>
      <QueryClientProvider client={qc}>{children}</QueryClientProvider>
    </MemoryRouter>
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  window.localStorage.clear();
  mockedGetSettings.mockResolvedValue(settingsResponse());
  mockedTestAiConnection.mockResolvedValue({ ok: true });
  mockedFetchAiModels.mockResolvedValue([]);
  mockedGetDiagnostics.mockResolvedValue({
    data: {
      generated_at: "2026-05-27T08:00:00.000Z",
      version: "1.1.0",
      platform: { os: "darwin", arch: "arm64", node_env: "production", host: "127.0.0.1", port: 3210 },
      install: { mode: "native" },
      paths: {
        data_dir: "/Users/me/.local/share/littleimp",
        database_path: "/Users/me/.local/share/littleimp/littleimp.db",
        config_file: "/Users/me/.config/littleimp/config.json",
        backup_dir: "/Users/me/.local/share/littleimp/backups",
        log_files: [
          { label: "daemon stdout", path: "/Users/me/.local/share/littleimp/logs/daemon.log" },
          { label: "daemon stderr", path: "/Users/me/.local/share/littleimp/logs/daemon.error.log" },
        ],
      },
      daemon: { status: "ok", uptime_ms: 1000, queue_size: 0, queue: { pending: 0, running: 0, done: 0, failed: 0 } },
      providers: {
        llm: { provider: "none", configured: false, model: null, base_url: null },
        llm_fallbacks: [],
        embeddings: { provider: "openai", configured: false, model: "text-embedding-3-small", base_url: "https://api.openai.com/v1" },
      },
      backup: {
        local: { path: "/Users/me/.local/share/littleimp/backups", is_custom: false, writable: true },
        schedule: { enabled: false, cron: "0 3 * * *", retention_count: 7, next_run_at: null },
        s3: { configured: false, endpoint: "", bucket: "", region: "us-east-1", prefix: "little-imp-backups/" },
      },
      search: { keyword: true, semantic: false, hybrid: false },
      omitted_secrets: ["AI provider API keys", "app lock PIN hash"],
    },
  });
  mockedCheckForUpdates.mockResolvedValue({
    data: {
      current_version: "1.1.0",
      update_available: false,
      source: "https://api.github.com/repos/goniszewski/grimoire/releases",
      channel: "stable",
      latest: null,
    },
  });
  mockedCheckHealthAfterRestore.mockResolvedValue(false);
  mockedReprocessBookmarks.mockResolvedValue({
    data: {
      batch_id: "batch-1",
      mode: "failed_only",
      requested: 3,
      enqueued: 2,
      skipped: 1,
      job_ids: ["job-1", "job-2"],
      status_url: "/reprocess/batch-1",
    },
  });
  mockedGetReprocessStatus.mockResolvedValue({
    data: {
      batch_id: "batch-1",
      total: 2,
      pending: 1,
      running: 0,
      done: 1,
      failed: 0,
    },
  });
  mockedListIntegrationTokens.mockResolvedValue({ data: [] });
  mockedUseBackupList.mockReturnValue({
    data: [
      {
        name: "2026-05-18T10-00-00-000Z",
        path: "/tmp/backups/2026-05-18T10-00-00-000Z",
        size_bytes: 2048,
        bookmark_count: 3,
        created_at: "2026-05-18T10:00:00.000Z",
        source: "local",
        device_id: "11111111-1111-4111-8111-111111111111",
        device_name: "this-mac",
        is_this_device: true,
      },
    ],
  });
  mockedUseCreateBackup.mockReturnValue({ mutate: vi.fn(), isPending: false });
  mockedUseRestoreBackup.mockReturnValue({ mutate: vi.fn(), isPending: false });
  mockedUseRestoreRemoteBackup.mockReturnValue({ mutate: vi.fn(), isPending: false });
  mockedUseBackupListWithRemote.mockReturnValue({ data: [], isLoading: false });
  mockedUseTestS3Connection.mockReturnValue({ mutate: vi.fn(), isPending: false });
  mockedUseBackupSchedule.mockReturnValue({
    data: { enabled: false, cron: "0 3 * * *", retention_count: 7, next_run_at: null },
    isLoading: false,
  });
  mockedUseUpdateBackupSchedule.mockReturnValue({ mutate: vi.fn(), isPending: false });
  mockedUseBackupDestination.mockReturnValue({
    data: { path: "/tmp/backups", is_custom: false, writable: true },
    isLoading: false,
  });
  mockedUseUpdateBackupDestination.mockReturnValue({ mutate: vi.fn(), isPending: false });
  mockedUseBackupDevice.mockReturnValue({
    data: { id: "11111111-1111-4111-8111-111111111111", name: "macOS device 111111" },
    isLoading: false,
  });
  mockedUseUpdateBackupDevice.mockReturnValue({ mutate: vi.fn(), isPending: false });
  mockedUseVerifyBackup.mockReturnValue({ mutate: vi.fn(), isPending: false });
  mockedUseCreateEncryptedBackupPackage.mockReturnValue({ mutate: vi.fn(), isPending: false });
  mockedUseVerifyEncryptedBackupPackage.mockReturnValue({ mutate: vi.fn(), isPending: false });
  mockedUseRestoreEncryptedBackupPackage.mockReturnValue({ mutate: vi.fn(), isPending: false });
});

describe("Browser Integration guidance", () => {
  it("explains that integration tokens authenticate every supported local client", async () => {
    render(<Settings />, { wrapper: makeWrapper() });

    expect(await screen.findByText("Browser Integration")).toBeInTheDocument();
    expect(screen.getByText(/official browser extension, MCP clients/)).toBeInTheDocument();
    expect(await screen.findByText(/Create one for the official browser extension, an MCP client/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Setup guide" }));
    expect(screen.getByText("Using integration tokens")).toBeInTheDocument();
    expect(screen.getByText(/paste the token into its connection screen/)).toBeInTheDocument();
  });
});

describe("Settings update checks", () => {
  it("renders when the daemon returns an older settings shape", async () => {
    const legacySettings = settingsResponse();
    delete (legacySettings.data.ai as Partial<typeof legacySettings.data.ai>).anthropic;
    delete (legacySettings.data.ai as Partial<typeof legacySettings.data.ai>).openrouter;
    delete (legacySettings.data.ai as Partial<typeof legacySettings.data.ai>).openai_compatible;
    delete (legacySettings.data.ai as Partial<typeof legacySettings.data.ai>).deepseek;
    delete (legacySettings.data.ai.embeddings as Partial<typeof legacySettings.data.ai.embeddings>).openai_compatible;
    mockedGetSettings.mockResolvedValue(legacySettings);

    render(<Settings />, { wrapper: makeWrapper() });

    expect(await screen.findByText("Updates")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Check for updates" })).toBeInTheDocument();
  });

  it("checks for updates and shows the available release", async () => {
    mockedCheckForUpdates.mockResolvedValue({
      data: {
        current_version: "1.1.0",
        update_available: true,
        source: "https://api.github.com/repos/goniszewski/grimoire/releases",
        channel: "stable",
        latest: {
          version: "1.1.0",
          tag: "v1.1.0",
          name: "Grimoire 1.1.0",
          prerelease: false,
          published_at: "2026-05-19T10:00:00.000Z",
          url: "https://github.com/goniszewski/grimoire/releases/tag/v1.1.0",
        },
      },
    });

    render(<Settings />, { wrapper: makeWrapper() });

    fireEvent.click(await screen.findByRole("button", { name: "Check for updates" }));

    await waitFor(() => {
      expect(mockedCheckForUpdates).toHaveBeenCalledWith();
    });
    expect(await screen.findByText(/v1\.1\.0 is available/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "View release" })).toHaveAttribute(
      "href",
      "https://github.com/goniszewski/grimoire/releases/tag/v1.1.0"
    );
  });
});

describe("Settings navigation", () => {
  it("provides an anchored index for the major settings groups", async () => {
    render(<Settings />, { wrapper: makeWrapper() });

    const navigation = await screen.findByRole("navigation", { name: "Settings sections" });
    expect(navigation).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "AI" })).toHaveAttribute("href", "#settings-ai");
    expect(screen.getByRole("link", { name: "Library" })).toHaveAttribute("href", "#settings-library");
    expect(screen.getByRole("link", { name: "System" })).toHaveAttribute("href", "#settings-system");
    expect(screen.getByRole("link", { name: "Backup" })).toHaveAttribute("href", "#settings-backup");
  });
});

describe("Settings backup verification", () => {
  it("refreshes diagnostics after creating a backup", async () => {
    const createMutate = vi.fn((
      _variables: undefined,
      options: {
        onSuccess: (result: {
          name: string;
          path: string;
          size_bytes: number;
          bookmark_count: number;
          created_at: string;
        }) => void;
      }
    ) => {
      options.onSuccess({
        name: "2026-05-31T11-30-20-798Z",
        path: "/tmp/backups/2026-05-31T11-30-20-798Z",
        size_bytes: 2048,
        bookmark_count: 1,
        created_at: "2026-05-31T11:30:20.798Z",
      });
    });
    mockedUseCreateBackup.mockReturnValue({ mutate: createMutate, isPending: false });

    render(<Settings />, { wrapper: makeWrapper() });

    await screen.findByText("Diagnostics");
    await waitFor(() => {
      expect(mockedGetDiagnostics).toHaveBeenCalledTimes(1);
    });

    fireEvent.click(screen.getByRole("button", { name: "Create backup now" }));

    await waitFor(() => {
      expect(mockedGetDiagnostics).toHaveBeenCalledTimes(2);
    });
  });

  it("warns when a backup was saved locally but the S3 upload failed", async () => {
    const { toast } = await import("sonner");
    const createMutate = vi.fn((
      _variables: undefined,
      options: { onSuccess: (result: Record<string, unknown>) => void }
    ) => {
      options.onSuccess({
        path: "/tmp/backups/2026-05-31T11-30-20-798Z",
        size_bytes: 2048,
        bookmark_count: 1,
        created_at: "2026-05-31T11:30:20.798Z",
        remote_error: "Remote upload failed: AccessDenied",
      });
    });
    mockedUseCreateBackup.mockReturnValue({ mutate: createMutate, isPending: false });
    vi.mocked(toast.success).mockClear();

    render(<Settings />, { wrapper: makeWrapper() });

    fireEvent.click(await screen.findByRole("button", { name: "Create backup now" }));

    await waitFor(() => {
      expect(toast.warning).toHaveBeenCalledWith(
        "Backup saved locally, but the S3 upload failed",
        { description: "Remote upload failed: AccessDenied" }
      );
    });
    expect(toast.success).not.toHaveBeenCalledWith("Backup created", expect.anything());
  });

  it("tells the user this device's backup setup is kept on restore", async () => {
    render(<Settings />, { wrapper: makeWrapper() });

    await screen.findByText("Recent backups");
    fireEvent.click(screen.getByTitle("Restore this backup"));

    expect(
      await screen.findByText(/Backup destination, schedule and S3 settings on this device are kept\./)
    ).toBeInTheDocument();
  });

  it("labels which device made each backup", async () => {
    const base = { size_bytes: 2048, bookmark_count: 3, source: "local" as const };
    mockedUseBackupList.mockReturnValue({
      data: [
        {
          ...base,
          name: "2026-05-18T10-00-00-000Z-11111111",
          path: "/tmp/backups/2026-05-18T10-00-00-000Z-11111111",
          created_at: "2026-05-18T10:00:00.000Z",
          device_id: "11111111-1111-4111-8111-111111111111",
          device_name: "this-mac",
          is_this_device: true,
        },
        {
          ...base,
          name: "2026-05-17T10-00-00-000Z-22222222",
          path: "/tmp/backups/2026-05-17T10-00-00-000Z-22222222",
          created_at: "2026-05-17T10:00:00.000Z",
          device_id: "22222222-2222-4222-8222-222222222222",
          device_name: "office-laptop",
          is_this_device: false,
        },
        {
          ...base,
          name: "2026-05-16T10-00-00-000Z",
          path: "/tmp/backups/2026-05-16T10-00-00-000Z",
          created_at: "2026-05-16T10:00:00.000Z",
          device_id: null,
          device_name: null,
          is_this_device: false,
        },
      ],
    });

    render(<Settings />, { wrapper: makeWrapper() });

    await screen.findByText("Recent backups");
    expect(screen.getByText("This device")).toBeInTheDocument();
    expect(screen.getByText("office-laptop")).toBeInTheDocument();
    expect(screen.getByText("Unknown device")).toBeInTheDocument();
    expect(screen.queryByText("this-mac")).not.toBeInTheDocument();
  });

  it("shows this device's name and renames it with a trimmed name", async () => {
    const mutate = vi.fn();
    mockedUseUpdateBackupDevice.mockReturnValue({ mutate, isPending: false });

    render(<Settings />, { wrapper: makeWrapper() });

    expect(await screen.findByText("macOS device 111111")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Rename this device" }));
    const input = screen.getByLabelText("This device");
    expect(input).toHaveValue("macOS device 111111");

    fireEvent.change(input, { target: { value: "   " } });
    expect(screen.getByRole("button", { name: "Save device name" })).toBeDisabled();

    fireEvent.change(input, { target: { value: "  Office laptop  " } });
    fireEvent.click(screen.getByRole("button", { name: "Save device name" }));
    expect(mutate).toHaveBeenCalledWith("Office laptop", expect.any(Object));
  });

  it("offers a verify action for local backup rows", async () => {
    const verifyMutate = vi.fn();
    mockedUseVerifyBackup.mockReturnValue({ mutate: verifyMutate, isPending: false });

    render(<Settings />, { wrapper: makeWrapper() });

    await screen.findByText("Recent backups");
    fireEvent.click(screen.getByTitle("Verify backup integrity"));

    await waitFor(() => {
      expect(verifyMutate).toHaveBeenCalledWith(
        "2026-05-18T10-00-00-000Z",
        expect.objectContaining({
          onSuccess: expect.any(Function),
          onError: expect.any(Function),
        })
      );
    });
  });

  it("blocks Settings with restart and rollback guidance after restore succeeds", async () => {
    const restartCommand = "launchctl stop com.littleimp.daemon && launchctl start com.littleimp.daemon";
    const restoreMutate = vi.fn((_name: string, options: {
      onSuccess: (result: {
        restored_at: string;
        bookmark_count: number;
        checksum_verified: boolean;
        rollback_path: string;
        restart_required: boolean;
        restart_command: string;
        health_url: string;
        rollback_instructions: string[];
      }) => void;
    }) => {
      options.onSuccess({
        restored_at: "2026-05-15T12:00:00.000Z",
        bookmark_count: 3,
        checksum_verified: true,
        rollback_path: "/tmp/rollback",
        restart_required: true,
        restart_command: restartCommand,
        health_url: "http://127.0.0.1:3210/health",
        rollback_instructions: [
          "If the restored library is not correct, stop littleimpd and copy /tmp/rollback/littleimp.db back to the data directory.",
        ],
      });
    });
    mockedUseRestoreBackup.mockReturnValue({ mutate: restoreMutate, isPending: false });

    render(<Settings />, { wrapper: makeWrapper() });

    await screen.findByText("Recent backups");
    fireEvent.click(screen.getByTitle("Restore this backup"));
    fireEvent.click(await screen.findByRole("button", { name: "Restore" }));

    expect(await screen.findByRole("dialog", { name: "Restart Grimoire" })).toBeInTheDocument();
    expect(screen.getByText(restartCommand)).toBeInTheDocument();
    expect(screen.getByText("http://127.0.0.1:3210/health")).toBeInTheDocument();
    expect(screen.getByText(/\/tmp\/rollback\/littleimp\.db/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Continue" })).toBeDisabled();
    await waitFor(() =>
      expect(mockedCheckHealthAfterRestore).toHaveBeenCalledWith(
        "2026-05-15T12:00:00.000Z",
        "http://127.0.0.1:3210/health"
      )
    );
  });

  it("offers an encrypted package action for local backup rows", async () => {
    const packageMutate = vi.fn();
    mockedUseCreateEncryptedBackupPackage.mockReturnValue({ mutate: packageMutate, isPending: false });

    render(<Settings />, { wrapper: makeWrapper() });

    await screen.findByText("Recent backups");
    fireEvent.click(screen.getByTitle("Create encrypted package"));
    fireEvent.change(screen.getByLabelText("Package password"), {
      target: { value: "correct horse battery staple" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Create package" }));

    await waitFor(() => {
      expect(packageMutate).toHaveBeenCalledWith(
        {
          name: "2026-05-18T10-00-00-000Z",
          password: "correct horse battery staple",
        },
        expect.objectContaining({
          onSuccess: expect.any(Function),
          onError: expect.any(Function),
        })
      );
    });
  });

  it("verifies an encrypted package path with a per-operation password", async () => {
    const verifyEncryptedMutate = vi.fn();
    mockedUseVerifyEncryptedBackupPackage.mockReturnValue({ mutate: verifyEncryptedMutate, isPending: false });

    render(<Settings />, { wrapper: makeWrapper() });

    await screen.findByText("Encrypted Packages");
    fireEvent.change(screen.getByLabelText("Encrypted package path"), {
      target: { value: "/tmp/backups/2026-05-18T10-00-00-000Z.littleimp-backup.enc" },
    });
    fireEvent.change(screen.getByLabelText("Encrypted package password"), {
      target: { value: "correct horse battery staple" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Verify package" }));

    await waitFor(() => {
      expect(verifyEncryptedMutate).toHaveBeenCalledWith(
        {
          path: "/tmp/backups/2026-05-18T10-00-00-000Z.littleimp-backup.enc",
          password: "correct horse battery staple",
        },
        expect.objectContaining({
          onSuccess: expect.any(Function),
          onError: expect.any(Function),
        })
      );
    });
  });

  it("restores an encrypted package path only after explicit confirmation", async () => {
    const restoreEncryptedMutate = vi.fn();
    mockedUseRestoreEncryptedBackupPackage.mockReturnValue({ mutate: restoreEncryptedMutate, isPending: false });

    render(<Settings />, { wrapper: makeWrapper() });

    await screen.findByText("Encrypted Packages");
    fireEvent.change(screen.getByLabelText("Encrypted package path"), {
      target: { value: "/tmp/backups/2026-05-18T10-00-00-000Z.littleimp-backup.enc" },
    });
    fireEvent.change(screen.getByLabelText("Encrypted package password"), {
      target: { value: "correct horse battery staple" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Restore package" }));
    fireEvent.click(await screen.findByRole("button", { name: "Restore encrypted package" }));

    await waitFor(() => {
      expect(restoreEncryptedMutate).toHaveBeenCalledWith(
        {
          path: "/tmp/backups/2026-05-18T10-00-00-000Z.littleimp-backup.enc",
          password: "correct horse battery staple",
        },
        expect.objectContaining({
          onSuccess: expect.any(Function),
          onError: expect.any(Function),
        })
      );
    });
  });
});

describe("Settings embedding provider", () => {
  it("edits the embedding Ollama URL independently of a remote LLM provider and saves it", async () => {
    const updateSettings = api.updateSettings as unknown as ReturnType<typeof vi.fn>;
    updateSettings.mockResolvedValue(settingsResponse());
    mockedGetSettings.mockResolvedValue(
      settingsResponse({
        provider: "anthropic" as const,
        embeddings: {
          provider: "ollama" as const,
          model: "nomic-embed-text",
          openai: { api_key: "" },
          ollama: { base_url: "" },
          openai_compatible: { api_key: "", base_url: "http://localhost:8000/v1", model: "x" },
        },
      })
    );

    render(<Settings />, { wrapper: makeWrapper() });

    const url = await screen.findByPlaceholderText("http://localhost:11434");
    fireEvent.change(url, { target: { value: "http://embed-host:11434" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() => expect(updateSettings).toHaveBeenCalled());
    const payload = updateSettings.mock.calls[0][0] as {
      ai: { embeddings: { ollama: { base_url: string } } };
    };
    expect(payload.ai.embeddings.ollama.base_url).toBe("http://embed-host:11434");
  });
});

describe("Settings fallback providers and embedding tools", () => {
  const mockedTestEmbeddings = (api as unknown as { testEmbeddingsConnection: ReturnType<typeof vi.fn> })
    .testEmbeddingsConnection;

  function anthropicPrimary() {
    return settingsResponse({
      provider: "anthropic" as const,
      anthropic: { api_key: "***", base_url: "https://api.anthropic.com", model: "claude-sonnet-4-6" },
    });
  }

  it("hides fallback providers when AI is off", async () => {
    render(<Settings />, { wrapper: makeWrapper() });
    await screen.findByText("Embedding Provider");
    expect(screen.queryByText("Fallback providers")).not.toBeInTheDocument();
  });

  it("adds, orders and removes fallbacks, and saves them in order", async () => {
    const updateSettings = api.updateSettings as unknown as ReturnType<typeof vi.fn>;
    updateSettings.mockResolvedValue(anthropicPrimary());
    mockedGetSettings.mockResolvedValue(anthropicPrimary());
    render(<Settings />, { wrapper: makeWrapper() });

    expect(await screen.findByText("Fallback providers")).toBeInTheDocument();
    expect(screen.getByText(/No fallbacks/)).toBeInTheDocument();

    const addFallback = async (label: string) => {
      fireEvent.click(screen.getByRole("combobox", { name: "Add fallback provider" }));
      fireEvent.click(await screen.findByRole("option", { name: label }));
    };
    await addFallback("OpenRouter");
    await addFallback("Ollama");

    const list = screen.getByRole("list", { name: "Fallback providers in order" });
    expect(within(list).getAllByRole("listitem").map((li) => li.textContent)).toEqual([
      expect.stringContaining("OpenRouter"),
      expect.stringContaining("Ollama"),
    ]);

    // The primary provider is never offered as a fallback.
    fireEvent.click(screen.getByRole("combobox", { name: "Add fallback provider" }));
    expect(screen.queryByRole("option", { name: "Anthropic" })).not.toBeInTheDocument();
    fireEvent.keyDown(screen.getByRole("listbox"), { key: "Escape" });

    fireEvent.click(screen.getByRole("button", { name: "Move Ollama up" }));
    expect(
      within(list).getAllByRole("listitem").map((li) => li.textContent)
    ).toEqual([expect.stringContaining("Ollama"), expect.stringContaining("OpenRouter")]);

    fireEvent.click(screen.getByRole("button", { name: "Remove OpenRouter fallback" }));
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() => expect(updateSettings).toHaveBeenCalled());
    const payload = updateSettings.mock.calls[0][0] as { ai: { fallbacks: string[] } };
    expect(payload.ai.fallbacks).toEqual(["ollama"]);
  });

  it("tests a specific fallback provider", async () => {
    mockedGetSettings.mockResolvedValue({
      data: {
        ...anthropicPrimary().data,
        ai: { ...anthropicPrimary().data.ai, fallbacks: ["ollama"] },
        runtime: {
          ...anthropicPrimary().data.runtime,
          llm_fallbacks: [{ enabled: true, provider: "ollama", model: "llama3", base_url: "http://localhost:11434/v1" }],
        },
      },
    });
    mockedTestAiConnection.mockResolvedValue({ ok: true });
    render(<Settings />, { wrapper: makeWrapper() });

    expect(await screen.findByText("configured")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Test Ollama fallback" }));

    await waitFor(() => expect(mockedTestAiConnection).toHaveBeenCalledWith("ollama"));
    expect(await screen.findByText("Connected")).toBeInTheDocument();
  });

  it("tests the embedding provider and shows the result", async () => {
    mockedTestEmbeddings.mockResolvedValue({ ok: true, message: "Received a 768-dimension vector" });
    render(<Settings />, { wrapper: makeWrapper() });

    fireEvent.click(await screen.findByRole("button", { name: "Test embeddings" }));

    expect(await screen.findByText("Received a 768-dimension vector")).toBeInTheDocument();
  });

  it("applies the local Ollama embedding preset", async () => {
    render(<Settings />, { wrapper: makeWrapper() });

    fireEvent.click(await screen.findByRole("button", { name: /Local \(Ollama\)/ }));

    expect(screen.getByRole("button", { name: /Local \(Ollama\)/ })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByDisplayValue("nomic-embed-text")).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Unsaved AI settings" })).toBeInTheDocument();
  });

  it("removes a provider from the fallback list when it becomes the primary", async () => {
    const base = anthropicPrimary();
    mockedGetSettings.mockResolvedValue({
      data: { ...base.data, ai: { ...base.data.ai, fallbacks: ["ollama", "deepseek"] } },
    });
    render(<Settings />, { wrapper: makeWrapper() });

    const list = await screen.findByRole("list", { name: "Fallback providers in order" });
    expect(within(list).getAllByRole("listitem")).toHaveLength(2);

    fireEvent.click(screen.getByRole("combobox", { name: "LLM provider" }));
    fireEvent.click(await screen.findByRole("option", { name: "Ollama" }));

    const after = screen.getByRole("list", { name: "Fallback providers in order" });
    const items = within(after).getAllByRole("listitem");
    expect(items).toHaveLength(1);
    expect(items[0]).toHaveTextContent("DeepSeek");
  });

  it("switches the shared embedding model to the new provider's default", async () => {
    render(<Settings />, { wrapper: makeWrapper() });
    await screen.findByDisplayValue("text-embedding-3-small");

    fireEvent.click(screen.getByRole("combobox", { name: "Embedding provider" }));
    fireEvent.click(await screen.findByRole("option", { name: "Ollama" }));

    expect(screen.getByDisplayValue("nomic-embed-text")).toBeInTheDocument();
    expect(screen.queryByDisplayValue("text-embedding-3-small")).not.toBeInTheDocument();
  });

  it("keeps a custom embedding model when switching providers", async () => {
    const base = settingsResponse();
    mockedGetSettings.mockResolvedValue({
      data: { ...base.data, ai: { ...base.data.ai, embeddings: { ...base.data.ai.embeddings, model: "my-embed" } } },
    });
    render(<Settings />, { wrapper: makeWrapper() });
    await screen.findByDisplayValue("my-embed");

    fireEvent.click(screen.getByRole("combobox", { name: "Embedding provider" }));
    fireEvent.click(await screen.findByRole("option", { name: "Ollama" }));

    expect(screen.getByDisplayValue("my-embed")).toBeInTheDocument();
  });

  it("asks before leaving with unsaved AI changes", async () => {
    render(<Settings />, { wrapper: makeWrapper() });

    fireEvent.click(await screen.findByRole("button", { name: /Local \(Ollama\)/ }));
    fireEvent.click(screen.getByRole("button", { name: "Back" }));

    const dialog = await screen.findByRole("alertdialog");
    expect(dialog).toHaveTextContent("Discard unsaved settings?");
    fireEvent.click(within(dialog).getByRole("button", { name: "Keep editing" }));
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
  });

  it("restores the saved values with Discard", async () => {
    render(<Settings />, { wrapper: makeWrapper() });

    fireEvent.click(await screen.findByRole("button", { name: /Local \(Ollama\)/ }));
    fireEvent.click(screen.getByRole("button", { name: "Discard" }));

    await waitFor(() => {
      expect(screen.queryByRole("region", { name: "Unsaved AI settings" })).not.toBeInTheDocument();
    });
    expect(screen.getByRole("button", { name: /Local \(Ollama\)/ })).toHaveAttribute("aria-pressed", "false");
  });
});

describe("Settings library maintenance", () => {
  it("queues failed-bookmark reprocessing and shows batch progress counts", async () => {
    render(<Settings />, { wrapper: makeWrapper() });

    fireEvent.click(await screen.findByRole("button", { name: "Retry failed" }));

    await waitFor(() => {
      expect(mockedReprocessBookmarks).toHaveBeenCalledWith({
        mode: "failed_only",
        replace_ai_fields: false,
      });
    });
    expect(await screen.findByText("2 jobs queued")).toBeInTheDocument();
    expect(await screen.findByText("1 pending")).toBeInTheDocument();
    expect(screen.getByText("1 done")).toBeInTheDocument();
  });

  it("queues all-bookmark reprocessing with AI field replacement when enabled", async () => {
    render(<Settings />, { wrapper: makeWrapper() });

    fireEvent.click(await screen.findByLabelText("Allow AI field updates"));
    fireEvent.click(screen.getByRole("button", { name: "Reprocess all" }));

    // Destructive when AI fields are replaced: nothing runs until confirmed.
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog).toHaveTextContent("existing summaries and categories will be overwritten");
    expect(mockedReprocessBookmarks).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole("button", { name: "Reprocess all" }));

    await waitFor(() => {
      expect(mockedReprocessBookmarks).toHaveBeenCalledWith({
        mode: "all",
        replace_ai_fields: true,
      });
    });
  });

  it("does not reprocess everything when the confirmation is cancelled", async () => {
    render(<Settings />, { wrapper: makeWrapper() });

    fireEvent.click(await screen.findByRole("button", { name: "Reprocess all" }));
    fireEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Cancel" }));

    expect(mockedReprocessBookmarks).not.toHaveBeenCalled();
  });

  it("disables embedding rebuild until an embedding provider is configured", async () => {
    render(<Settings />, { wrapper: makeWrapper() });

    expect(await screen.findByRole("button", { name: "Rebuild embeddings" })).toBeDisabled();
    expect(screen.getByTestId("embeddings-status")).toHaveTextContent("Not configured");
  });

  it("queues embedding-only refresh jobs", async () => {
    const base = settingsResponse();
    mockedGetSettings.mockResolvedValue({
      data: {
        ...base.data,
        runtime: {
          ...base.data.runtime,
          embeddings: { ...base.data.runtime.embeddings, enabled: true },
        },
      },
    });
    render(<Settings />, { wrapper: makeWrapper() });

    expect(await screen.findByTestId("embeddings-status")).toHaveTextContent("Active");
    fireEvent.click(await screen.findByRole("button", { name: "Rebuild embeddings" }));

    await waitFor(() => {
      expect(mockedReprocessBookmarks).toHaveBeenCalledWith({
        mode: "embeddings_only",
        replace_ai_fields: false,
      });
    });
  });

  it("does not poll batch status when every reprocess target was skipped", async () => {
    mockedReprocessBookmarks.mockResolvedValueOnce({
      data: {
        batch_id: "batch-empty",
        mode: "failed_only",
        requested: 1,
        enqueued: 0,
        skipped: 1,
        job_ids: [],
        status_url: null,
      },
    });

    render(<Settings />, { wrapper: makeWrapper() });

    fireEvent.click(await screen.findByRole("button", { name: "Retry failed" }));

    expect(await screen.findByText("0 jobs queued")).toBeInTheDocument();
    expect(screen.getByText("1 skipped")).toBeInTheDocument();
    expect(mockedGetReprocessStatus).not.toHaveBeenCalled();
  });
});

describe("Settings diagnostics", () => {
  it("shows diagnostics and copies the redacted support bundle", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });

    render(<Settings />, { wrapper: makeWrapper() });

    expect(await screen.findByText("Diagnostics")).toBeInTheDocument();
    expect(await screen.findByText("1.1.0")).toBeInTheDocument();
    expect(screen.getByText("native · darwin/arm64")).toBeInTheDocument();
    expect(screen.getByText("/Users/me/.local/share/littleimp")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Copy diagnostics" }));

    await waitFor(() => {
      expect(writeText).toHaveBeenCalledWith(expect.stringContaining('"version": "1.1.0"'));
    });
    expect(writeText.mock.calls[0][0]).not.toContain("openai-secret");
    expect(writeText.mock.calls[0][0]).not.toContain("s3-secret-key");
  });
});

describe("Settings diagnostics fallbacks", () => {
  it("lists fallback providers in order", async () => {
    const base = (await (mockedGetDiagnostics as unknown as () => Promise<{ data: { providers: Record<string, unknown> } }>)());
    mockedGetDiagnostics.mockResolvedValue({
      ...base,
      data: {
        ...base.data,
        providers: {
          ...base.data.providers,
          llm_fallbacks: [
            { provider: "ollama", configured: true, model: "llama3", base_url: "http://localhost:11434" },
            { provider: "anthropic", configured: false, model: null, base_url: null },
          ],
        },
      },
    });

    render(<Settings />, { wrapper: makeWrapper() });

    expect(await screen.findByText("1. ollama · llama3 · configured")).toBeInTheDocument();
    expect(screen.getByText("2. anthropic · not configured")).toBeInTheDocument();
  });
});

describe("Settings AI providers", () => {
  it("keeps a gateway's credentials and endpoint private to each settings instance", () => {
    const first = defaultKeyedGateways();
    first.requesty.api_key = "first-account";
    first.requesty.base_url = "https://proxy.example/v1";

    const next = defaultKeyedGateways();
    expect(next.requesty.api_key).toBe("");
    expect(next.requesty.base_url).toBe("https://router.requesty.ai/v1");
    expect(first.xindu.api_key).toBe("");
    expect(first.xindu.base_url).toBe("https://xindu.xyz/v1");
  });

  it("enables retry with a newly selected model after a failed connection test", async () => {
    const updateSettings = api.updateSettings as unknown as ReturnType<typeof vi.fn>;
    updateSettings.mockResolvedValue(settingsResponse());
    mockedGetSettings.mockResolvedValue(settingsResponse({
      provider: "openrouter" as const,
      openrouter: {
        api_key: "***",
        base_url: "https://openrouter.ai/api/v1",
        model: "openai/gpt-latest",
      },
    }));
    mockedFetchAiModels.mockResolvedValue([
      { id: "openai/gpt-latest", name: "OpenAI: GPT (latest)" },
      { id: "openai/gpt-5.2", name: "OpenAI: GPT-5.2" },
    ]);
    mockedTestAiConnection
      .mockResolvedValueOnce({ ok: false, error: "Connection failed" })
      .mockResolvedValueOnce({ ok: true });

    render(<Settings />, { wrapper: makeWrapper() });

    const modelCombobox = await screen.findByRole("combobox", { name: "OpenRouter model" });
    const initialTestButton = screen
      .getAllByRole("button", { name: "Test connection" })
      .find((button) => !button.hasAttribute("disabled"));
    expect(initialTestButton).toBeDefined();
    fireEvent.click(initialTestButton!);
    expect(await screen.findByText("Connection failed")).toBeInTheDocument();

    fireEvent.click(modelCombobox);
    fireEvent.click(await screen.findByRole("option", { name: /OpenAI: GPT-5\.2/ }));

    const testButton = screen.getByTitle("Save changes and test the current configuration");
    expect(testButton).toBeEnabled();
    expect(screen.queryByText("Connection failed")).not.toBeInTheDocument();
    fireEvent.click(testButton);

    await waitFor(() => {
      expect(updateSettings).toHaveBeenCalledWith(
        expect.objectContaining({
          ai: expect.objectContaining({
            openrouter: expect.objectContaining({ model: "openai/gpt-5.2" }),
          }),
        })
      );
      expect(mockedTestAiConnection).toHaveBeenCalledTimes(2);
    });
    expect(updateSettings.mock.invocationCallOrder[0]).toBeLessThan(
      mockedTestAiConnection.mock.invocationCallOrder[1]
    );
  });

  it("renders provider-specific Anthropic fields from settings", async () => {
    mockedGetSettings.mockResolvedValue(settingsResponse({
      provider: "anthropic" as const,
      anthropic: {
        api_key: "***",
        base_url: "https://api.anthropic.com",
        model: "claude-sonnet-4-6",
      },
    }));

    render(<Settings />, { wrapper: makeWrapper() });

    expect(await screen.findByDisplayValue("https://api.anthropic.com")).toBeInTheDocument();
    expect(screen.getByDisplayValue("claude-sonnet-4-6")).toBeInTheDocument();
    expect(screen.getByDisplayValue("***")).toBeInTheDocument();
  });

  it("omits an unchanged redacted OpenRouter key when saving provider fields", async () => {
    const updateSettings = api.updateSettings as unknown as ReturnType<typeof vi.fn>;
    updateSettings.mockResolvedValue(settingsResponse());
    mockedGetSettings.mockResolvedValue(settingsResponse({
      provider: "openrouter" as const,
      openrouter: {
        api_key: "***",
        base_url: "https://openrouter.ai/api/v1",
        model: "~openai/gpt-latest",
      },
    }));
    mockedFetchAiModels.mockResolvedValue([
      { id: "openai/gpt-latest", name: "OpenAI: GPT (latest)", context_length: 400000, prompt_price: "0.000001", completion_price: "0.000004" },
      { id: "openai/gpt-5.2", name: "OpenAI: GPT-5.2", context_length: 400000, prompt_price: "0.000001", completion_price: "0.000004" },
    ]);

    render(<Settings />, { wrapper: makeWrapper() });

    // The leading "~" fallback prefix is stripped from the stored model value.
    const trigger = await screen.findByRole("combobox", { name: "OpenRouter model" });
    fireEvent.click(trigger);
    fireEvent.change(screen.getByPlaceholderText("Search OpenRouter models…"), {
      target: { value: "gpt-5.2" },
    });
    fireEvent.click(await screen.findByRole("option", { name: /OpenAI: GPT-5\.2/ }));
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() => {
      expect(updateSettings).toHaveBeenCalledWith(
        expect.objectContaining({
          ai: expect.objectContaining({
            provider: "openrouter",
            openrouter: expect.objectContaining({
              base_url: "https://openrouter.ai/api/v1",
              model: "openai/gpt-5.2",
            }),
          }),
        })
      );
    });
  });

  it("fetches free OpenRouter models by default and re-fetches when the filter is toggled", async () => {
    mockedGetSettings.mockResolvedValue(settingsResponse({
      provider: "openrouter" as const,
      openrouter: {
        api_key: "***",
        base_url: "https://openrouter.ai/api/v1",
        model: "openai/gpt-latest",
      },
    }));

    render(<Settings />, { wrapper: makeWrapper() });

    await waitFor(() => {
      expect(mockedFetchAiModels).toHaveBeenCalledWith("openrouter", true);
    });

    fireEvent.click(screen.getByRole("checkbox", { name: "Free models only" }));

    await waitFor(() => {
      expect(mockedFetchAiModels).toHaveBeenCalledWith("openrouter", false);
    });
  });

  it("refetches the catalog after saving so a changed base URL is reflected", async () => {
    const updateSettings = api.updateSettings as unknown as ReturnType<typeof vi.fn>;
    updateSettings.mockResolvedValue(settingsResponse());
    mockedGetSettings.mockResolvedValue(settingsResponse({
      provider: "openrouter" as const,
      openrouter: {
        api_key: "***",
        base_url: "https://openrouter.ai/api/v1",
        model: "openai/gpt-latest",
      },
    }));

    render(<Settings />, { wrapper: makeWrapper() });

    await waitFor(() => {
      expect(mockedFetchAiModels).toHaveBeenCalledWith("openrouter", true);
    });

    fireEvent.change(screen.getByDisplayValue("https://openrouter.ai/api/v1"), {
      target: { value: "https://or.example.test/v1" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() => {
      expect(mockedFetchAiModels.mock.calls.length).toBeGreaterThanOrEqual(2);
    });
  });

  it("lets the user type a custom model not present in the catalog", async () => {
    const updateSettings = api.updateSettings as unknown as ReturnType<typeof vi.fn>;
    updateSettings.mockResolvedValue(settingsResponse());
    mockedGetSettings.mockResolvedValue(settingsResponse({
      provider: "openrouter" as const,
      openrouter: {
        api_key: "***",
        base_url: "https://openrouter.ai/api/v1",
        model: "openai/gpt-latest",
      },
    }));

    render(<Settings />, { wrapper: makeWrapper() });

    const trigger = await screen.findByRole("combobox", { name: "OpenRouter model" });
    fireEvent.click(trigger);
    fireEvent.change(screen.getByPlaceholderText("Search OpenRouter models…"), {
      target: { value: "my/custom-router-model" },
    });
    fireEvent.click(await screen.findByRole("option", { name: /my\/custom-router-model/ }));
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() => {
      expect(updateSettings).toHaveBeenCalledWith(
        expect.objectContaining({
          ai: expect.objectContaining({
            openrouter: expect.objectContaining({ model: "my/custom-router-model" }),
          }),
        })
      );
    });
  });

  it("surfaces catalog load errors with a retry action", async () => {
    mockedGetSettings.mockResolvedValue(settingsResponse({
      provider: "openrouter" as const,
      openrouter: {
        api_key: "***",
        base_url: "https://openrouter.ai/api/v1",
        model: "openai/gpt-latest",
      },
    }));
    mockedFetchAiModels.mockRejectedValue(new Error("HTTP 502"));

    render(<Settings />, { wrapper: makeWrapper() });

    const trigger = await screen.findByRole("combobox", { name: "OpenRouter model" });
    fireEvent.click(trigger);

    expect(await screen.findByText("HTTP 502")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));

    await waitFor(() => {
      expect(mockedFetchAiModels.mock.calls.length).toBeGreaterThanOrEqual(2);
    });
  });

  it("replaces a rotated key with the saved placeholder even when GET settings is unchanged", async () => {
    const saved = settingsResponse({
      provider: "requesty",
      requesty: { api_key: "***", base_url: "https://router.requesty.ai/v1", model: "openai/gpt-4o-mini" },
    });
    mockedGetSettings.mockResolvedValue(saved);
    const updateSettings = api.updateSettings as unknown as ReturnType<typeof vi.fn>;
    let finishSave!: (settings: typeof saved) => void;
    updateSettings.mockReturnValueOnce(new Promise<typeof saved>((resolve) => { finishSave = resolve; }));
    render(<Settings />, { wrapper: makeWrapper() });

    const key = await screen.findByDisplayValue("***");
    fireEvent.change(key, { target: { value: "replacement-key" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(key).toBeDisabled());
    await act(async () => finishSave(saved));
    await waitFor(() => expect(key).toHaveValue("***"));
    expect(key).toBeEnabled();
  });

  it("discards a pending catalog when a different API key is saved", async () => {
    const saved = settingsResponse({
      provider: "requesty",
      requesty: { api_key: "***", base_url: "https://router.requesty.ai/v1", model: "custom" },
    });
    mockedGetSettings.mockResolvedValue(saved);
    const updateSettings = api.updateSettings as unknown as ReturnType<typeof vi.fn>;
    updateSettings.mockResolvedValueOnce(saved);
    let finishFirst!: (models: { id: string; name: string }[]) => void;
    mockedFetchAiModels
      .mockReturnValueOnce(new Promise((resolve) => { finishFirst = resolve; }))
      .mockResolvedValue([{ id: "new-model", name: "New account" }]);
    render(<Settings />, { wrapper: makeWrapper() });

    const key = await screen.findByDisplayValue("***");
    await waitFor(() => expect(mockedFetchAiModels).toHaveBeenCalledTimes(1));
    fireEvent.change(key, { target: { value: "replacement-key" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    const picker = await screen.findByRole("combobox", { name: "Requesty model" });
    await act(async () => finishFirst([{ id: "old-model", name: "Previous account" }]));
    fireEvent.click(picker);
    expect(await screen.findByRole("option", { name: /New account/ })).toBeInTheDocument();
    expect(screen.queryByRole("option", { name: /Previous account/ })).not.toBeInTheDocument();
  });

  it("offers Xindu key setup without fetching models until the key is saved", async () => {
    const updateSettings = api.updateSettings as unknown as ReturnType<typeof vi.fn>;
    const saved = settingsResponse({
      provider: "xindu",
      xindu: { api_key: "***", base_url: "https://xindu.xyz/v1", model: "gpt-6.3-astra" },
    });
    mockedGetSettings.mockResolvedValueOnce(settingsResponse({ provider: "xindu" })).mockResolvedValue(saved);
    updateSettings.mockResolvedValue(saved);
    mockedFetchAiModels.mockResolvedValue([{ id: "gemini-4-argon", name: "gemini-4-argon" }]);
    render(<Settings />, { wrapper: makeWrapper() });

    expect(await screen.findByRole("link", { name: "Get API key" })).toHaveAttribute("href", "https://xindu.xyz");
    const key = screen.getByPlaceholderText("Xindu API key");
    fireEvent.change(key, { target: { value: "***" } });
    expect(mockedFetchAiModels).not.toHaveBeenCalled();
    fireEvent.change(key, { target: { value: "new-key" } });
    expect(mockedFetchAiModels).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    fireEvent.click(await screen.findByRole("combobox", { name: "Xindu model" }));
    expect(mockedFetchAiModels).toHaveBeenCalledWith("xindu", false, expect.any(AbortSignal));
    fireEvent.click(await screen.findByRole("option", { name: "gemini-4-argon" }));
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(updateSettings).toHaveBeenLastCalledWith({
      ai: expect.objectContaining({ xindu: { base_url: "https://xindu.xyz/v1", model: "gemini-4-argon" } }),
    }));
  });

  it("lists the LiteLLM proxy's models and saves the picked one without the redacted key", async () => {
    const updateSettings = api.updateSettings as unknown as ReturnType<typeof vi.fn>;
    updateSettings.mockResolvedValue(settingsResponse());
    mockedGetSettings.mockResolvedValue(settingsResponse({
      provider: "litellm" as const,
      litellm: { api_key: "***", base_url: "http://localhost:4000", model: "gpt-4o-mini" },
    }));
    mockedFetchAiModels.mockResolvedValue([
      { id: "gpt-4o-mini", name: "gpt-4o-mini", context_length: 128000, prompt_price: null, completion_price: null },
      { id: "claude-sonnet", name: "claude-sonnet", context_length: 200000, prompt_price: null, completion_price: null },
    ]);

    render(<Settings />, { wrapper: makeWrapper() });

    await waitFor(() => {
      expect(mockedFetchAiModels).toHaveBeenCalledWith("litellm", false);
    });
    // A proxy has no free tier, so the OpenRouter filter is not offered.
    expect(screen.queryByRole("checkbox", { name: "Free models only" })).not.toBeInTheDocument();
    expect(screen.getByDisplayValue("http://localhost:4000")).toBeInTheDocument();

    fireEvent.click(await screen.findByRole("combobox", { name: "LiteLLM proxy model" }));
    fireEvent.change(screen.getByPlaceholderText("Search proxy models…"), { target: { value: "claude" } });
    fireEvent.click(await screen.findByRole("option", { name: /claude-sonnet/ }));
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() => {
      expect(updateSettings).toHaveBeenCalledWith(
        expect.objectContaining({
          ai: expect.objectContaining({
            provider: "litellm",
            litellm: { base_url: "http://localhost:4000", model: "claude-sonnet" },
          }),
        })
      );
    });
  });

  it("saves a newly entered LiteLLM virtual key", async () => {
    const updateSettings = api.updateSettings as unknown as ReturnType<typeof vi.fn>;
    updateSettings.mockResolvedValue(settingsResponse());
    mockedGetSettings.mockResolvedValue(settingsResponse({
      provider: "litellm" as const,
      litellm: { api_key: "", base_url: "http://localhost:4000", model: "gpt-4o-mini" },
    }));
    mockedFetchAiModels.mockResolvedValue([]);

    render(<Settings />, { wrapper: makeWrapper() });

    fireEvent.change(await screen.findByPlaceholderText("optional virtual key (sk-...)"), {
      target: { value: "sk-litellm-virtual" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() => {
      expect(updateSettings).toHaveBeenCalledWith(
        expect.objectContaining({
          ai: expect.objectContaining({
            litellm: expect.objectContaining({ api_key: "sk-litellm-virtual" }),
          }),
        })
      );
    });
  });

  it("renders custom OpenAI-compatible embedding fields separately from the LLM provider", async () => {
    mockedGetSettings.mockResolvedValue(settingsResponse({
      embeddings: {
        provider: "openai_compatible" as const,
        model: "text-embedding-3-small",
        openai_compatible: {
          api_key: "***",
          base_url: "https://embeddings.example.test/v1",
          model: "custom-embed",
        },
      },
    }));

    render(<Settings />, { wrapper: makeWrapper() });

    expect(await screen.findByDisplayValue("https://embeddings.example.test/v1")).toBeInTheDocument();
    expect(screen.getByDisplayValue("custom-embed")).toBeInTheDocument();
  });
});

describe("Settings form sync", () => {
  it("keeps unsaved AI edits when settings are refetched with changed server data", async () => {
    mockedGetSettings.mockResolvedValue(settingsResponse({
      provider: "anthropic" as const,
      anthropic: { api_key: "***", base_url: "https://api.anthropic.com", model: "claude-sonnet-4-6" },
    }));
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <MemoryRouter>
        <QueryClientProvider client={qc}>
          <Settings />
        </QueryClientProvider>
      </MemoryRouter>
    );

    const baseUrl = await screen.findByDisplayValue("https://api.anthropic.com");
    fireEvent.change(baseUrl, { target: { value: "https://proxy.local" } });
    expect(screen.getByDisplayValue("https://proxy.local")).toBeInTheDocument();

    const refreshed = settingsResponse({
      provider: "anthropic" as const,
      anthropic: { api_key: "***", base_url: "https://api.anthropic.com", model: "claude-opus-4" },
    });
    refreshed.data.backup.s3.bucket = "refetched-bucket";
    mockedGetSettings.mockResolvedValue(refreshed);
    await act(async () => {
      await qc.refetchQueries();
    });
    // The clean S3 section proves the refetched data reached the form sync effect.
    expect(await screen.findByDisplayValue("refetched-bucket")).toBeInTheDocument();

    expect(screen.getByDisplayValue("https://proxy.local")).toBeInTheDocument();
    expect(screen.queryByDisplayValue("claude-opus-4")).not.toBeInTheDocument();
  });
  it("keeps unsaved S3 edits when settings are refetched after an AI save", async () => {
    mockedGetSettings.mockResolvedValue(settingsResponse({
      provider: "anthropic" as const,
      anthropic: { api_key: "***", base_url: "https://api.anthropic.com", model: "claude-sonnet-4-6" },
    }));
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <MemoryRouter>
        <QueryClientProvider client={qc}>
          <Settings />
        </QueryClientProvider>
      </MemoryRouter>
    );

    await screen.findByDisplayValue("https://api.anthropic.com");
    fireEvent.change(screen.getByPlaceholderText("my-backup-bucket"), { target: { value: "draft-bucket" } });

    const refreshed = settingsResponse({
      provider: "anthropic" as const,
      anthropic: { api_key: "***", base_url: "https://api.anthropic.com", model: "claude-opus-4" },
    });
    refreshed.data.backup.s3.bucket = "server-bucket";
    mockedGetSettings.mockResolvedValue(refreshed);
    await act(async () => {
      await qc.refetchQueries();
    });

    // The clean AI section proves the refetched data reached the form sync effect.
    expect(await screen.findByDisplayValue("claude-opus-4")).toBeInTheDocument();
    expect(screen.getByPlaceholderText("my-backup-bucket")).toHaveValue("draft-bucket");
  });
});
