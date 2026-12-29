import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { useBackupDestination, useBackupList, useBackupListWithRemote, useBackupSchedule, useCreateBackup, useCreateEncryptedBackupPackage, useRestoreBackup, useRestoreEncryptedBackupPackage, useRestoreRemoteBackup, useTestS3Connection, useUpdateBackupDestination, useUpdateBackupSchedule, useVerifyBackup, useVerifyEncryptedBackupPackage } from "@/hooks/use-backup";
import { checkHealthAfterRestore, updateSettings } from "@/lib/api";
import type { ApiBackupEntry, ApiRestoreResult, ApiS3Config, ApiSettingsPatch } from "@/lib/api";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, Cloud, Download, FolderOpen, Key, Loader2, RotateCcw, ShieldCheck, Upload, XCircle } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { EncryptedPackageAction } from "./EncryptedPackageAction";
import { RestoreRecoveryDialog } from "./RestoreRecoveryDialog";
import { ThisDeviceName } from "./ThisDeviceName";
import type { ApiSettings } from "@/lib/api";
import { settingsKeys } from "./form-state";
import { RESTORE_RECOVERY_STORAGE_KEY, backupDeviceLabel, encryptedPackageDescription, formatBytes, readStoredRestoreRecovery, restoreSuccessDescription } from "./helpers";

export function BackupSection({
  data,
  onDirtyChange,
}: {
  data: { data: ApiSettings } | undefined;
  onDirtyChange?: (dirty: boolean) => void;
}) {
  const qc = useQueryClient();
  const backupList = useBackupList();
  const createBackupMutation = useCreateBackup();
  const restoreMutation = useRestoreBackup();
  const restoreRemoteMutation = useRestoreRemoteBackup();
  const verifyBackupMutation = useVerifyBackup();
  const createEncryptedPackageMutation = useCreateEncryptedBackupPackage();
  const verifyEncryptedPackageMutation = useVerifyEncryptedBackupPackage();
  const restoreEncryptedPackageMutation = useRestoreEncryptedBackupPackage();
  const [verifyingBackupName, setVerifyingBackupName] = useState<string | null>(null);
  const [encryptingBackupName, setEncryptingBackupName] = useState<string | null>(null);
  const [encryptedPackagePath, setEncryptedPackagePath] = useState("");
  const [encryptedPackagePassword, setEncryptedPackagePassword] = useState("");
  const backupOperationPending =
    createBackupMutation.isPending ||
    restoreMutation.isPending ||
    restoreRemoteMutation.isPending ||
    verifyBackupMutation.isPending ||
    createEncryptedPackageMutation.isPending ||
    verifyEncryptedPackageMutation.isPending ||
    restoreEncryptedPackageMutation.isPending;
  // Separate state for the manual-path input — keeps it independent from list-row actions.
  const [manualRestoreName, setManualRestoreName] = useState<string>("");
  const [restoreRecovery, setRestoreRecovery] = useState<ApiRestoreResult | null>(() =>
    readStoredRestoreRecovery()
  );
  const restoreHealthQuery = useQuery({
    queryKey: ["restore-recovery-health", restoreRecovery?.restored_at, restoreRecovery?.health_url],
    queryFn: () =>
      restoreRecovery
        ? checkHealthAfterRestore(restoreRecovery.restored_at, restoreRecovery.health_url)
        : Promise.resolve(false),
    enabled: !!restoreRecovery,
    staleTime: 0,
    retry: false,
    refetchInterval: (query) => {
      return query.state.data === true ? false : 2_000;
    },
  });

  useEffect(() => {
    if (!restoreRecovery) {
      window.localStorage.removeItem(RESTORE_RECOVERY_STORAGE_KEY);
      return;
    }
    window.localStorage.setItem(RESTORE_RECOVERY_STORAGE_KEY, JSON.stringify(restoreRecovery));
  }, [restoreRecovery]);

  // ─── S3 Remote Backup ────────────────────────────────────────────────────────
  const [showRemote, setShowRemote] = useState(false);
  const [s3Form, setS3Form] = useState<ApiS3Config>({
    endpoint: "",
    bucket: "",
    access_key: "",
    secret_key: "",
    region: "us-east-1",
    prefix: "little-imp-backups/",
  });
  const remoteBackupList = useBackupListWithRemote(showRemote && !!s3Form.bucket);
  const testS3Mutation = useTestS3Connection();
  const [s3Dirty, setS3Dirty] = useState(false);
  const [s3TestResult, setS3TestResult] = useState<{ ok: boolean; message?: string; error?: string } | null>(null);


  // ─── Backup destination ───────────────────────────────────────────────────────
  const destinationQuery = useBackupDestination();
  const updateDestinationMutation = useUpdateBackupDestination();
  const [destinationPath, setDestinationPath] = useState("");
  const [destinationDirty, setDestinationDirty] = useState(false);

  useEffect(() => {
    if (!destinationQuery.data || destinationDirty) return;
    setDestinationPath(destinationQuery.data.is_custom ? destinationQuery.data.path : "");
  }, [destinationQuery.data, destinationDirty]);

  // ─── Backup schedule ──────────────────────────────────────────────────────────
  const scheduleQuery = useBackupSchedule();
  const updateScheduleMutation = useUpdateBackupSchedule();
  const [scheduleEnabled, setScheduleEnabled] = useState(false);
  const [scheduleCron, setScheduleCron] = useState("0 3 * * *");
  const [scheduleRetention, setScheduleRetention] = useState(7);
  const [scheduleDirty, setScheduleDirty] = useState(false);

  // Read through a ref so a refetch never overwrites unsaved schedule edits.
  const scheduleDirtyRef = useRef(scheduleDirty);
  useEffect(() => {
    scheduleDirtyRef.current = scheduleDirty;
  }, [scheduleDirty]);

  // Report any unsaved backup-section edits so the page-level leave guard covers them.
  const backupDirty = s3Dirty || scheduleDirty || destinationDirty;
  useEffect(() => {
    onDirtyChange?.(backupDirty);
  }, [backupDirty, onDirtyChange]);

  useEffect(() => {
    if (!scheduleQuery.data || scheduleDirtyRef.current) return;
    setScheduleEnabled(scheduleQuery.data.enabled);
    setScheduleCron(scheduleQuery.data.cron);
    setScheduleRetention(scheduleQuery.data.retention_count);
    setScheduleDirty(false);
  }, [scheduleQuery.data]);


  // Populate S3 form from settings (credentials will be redacted "***").
  // Skipped while the user has unsaved S3 edits, so an unrelated settings
  // refetch (for example after saving the AI form) can't wipe typed secrets.
  const s3DirtyRef = useRef(s3Dirty);
  useEffect(() => {
    s3DirtyRef.current = s3Dirty;
  }, [s3Dirty]);
  useEffect(() => {
    const s3 = data?.data?.backup?.s3;
    if (!s3 || s3DirtyRef.current) return;
    setS3Form((prev) => ({
      ...prev,
      ...s3,
      // Keep local password inputs blank when redacted so users re-enter intentionally
      access_key: s3.access_key === "***" ? "" : (s3.access_key ?? ""),
      secret_key: s3.secret_key === "***" ? "" : (s3.secret_key ?? ""),
    }));
  }, [data]);

  const [s3Saving, setS3Saving] = useState(false);

  // Omit blank credential fields so we don't overwrite stored secrets when the
  // user edits non-credential fields (access_key/secret_key are cleared to ""
  // when the server returns them as redacted "***").
  function saveS3Form(): Promise<void> {
    const patch: NonNullable<NonNullable<ApiSettingsPatch["backup"]>["s3"]> = {
      endpoint: s3Form.endpoint,
      bucket: s3Form.bucket,
      region: s3Form.region,
      prefix: s3Form.prefix,
      ...(s3Form.access_key ? { access_key: s3Form.access_key } : {}),
      ...(s3Form.secret_key ? { secret_key: s3Form.secret_key } : {}),
    };
    setS3Saving(true);
    return updateSettings({ backup: { s3: patch } })
      .then(() => {
        setS3Dirty(false);
        qc.invalidateQueries({ queryKey: settingsKeys.all });
      })
      .finally(() => {
        setS3Saving(false);
      });
  }

  function handleVerifyBackup(name: string) {
    setVerifyingBackupName(name);
    verifyBackupMutation.mutate(name, {
      onSuccess: (result) => {
        toast.success("Backup verified", {
          description: `${result.verified_files.length} files checked · ${result.bookmark_count} bookmarks`,
        });
      },
      onError: (err: Error) => {
        toast.error("Backup verification failed", { description: err.message });
      },
      onSettled: () => {
        setVerifyingBackupName(null);
      },
    });
  }

  function handleCreateEncryptedPackage(name: string, password: string) {
    setEncryptingBackupName(name);
    createEncryptedPackageMutation.mutate({ name, password }, {
      onSuccess: (result) => {
        setEncryptedPackagePath(result.path);
        toast.success("Encrypted package created", {
          description: encryptedPackageDescription(result),
        });
      },
      onError: (err: Error) => {
        toast.error("Encrypted package failed", { description: err.message });
      },
      onSettled: () => {
        setEncryptingBackupName(null);
      },
    });
  }

  function handleVerifyEncryptedPackage() {
    const path = encryptedPackagePath.trim();
    const password = encryptedPackagePassword;
    verifyEncryptedPackageMutation.mutate({ path, password }, {
      onSuccess: (result) => {
        toast.success("Encrypted package verified", {
          description: `${result.verified_files.length} files checked · ${result.bookmark_count} bookmarks`,
        });
      },
      onError: (err: Error) => {
        toast.error("Encrypted package verification failed", { description: err.message });
      },
      onSettled: () => {
        setEncryptedPackagePassword("");
      },
    });
  }

  function handleRestoreEncryptedPackage() {
    const path = encryptedPackagePath.trim();
    const password = encryptedPackagePassword;
    restoreEncryptedPackageMutation.mutate({ path, password }, {
      onSuccess: (result) => {
        setRestoreRecovery(result);
        toast.success("Encrypted package restored", {
          description: restoreSuccessDescription(result),
        });
        setEncryptedPackagePath("");
      },
      onError: (err: Error) => {
        toast.error("Encrypted package restore failed", { description: err.message });
      },
      onSettled: () => {
        setEncryptedPackagePassword("");
      },
    });
  }

  function handleRestoreSuccess(result: ApiRestoreResult) {
    setRestoreRecovery(result);
    toast.success("Restore complete", {
      description: restoreSuccessDescription(result),
    });
  }


  return (
    <>
      {restoreRecovery && (
        <RestoreRecoveryDialog
          result={restoreRecovery}
          healthy={restoreHealthQuery.data === true}
          checking={restoreHealthQuery.isFetching}
          onCheckNow={() => void restoreHealthQuery.refetch()}
          onContinue={() => {
            setRestoreRecovery(null);
            qc.clear();
          }}
          onDismiss={() => setRestoreRecovery(null)}
        />
      )}
            <div id="settings-backup" className="scroll-mt-24 space-y-10">
            {/* Backup Destination */}
            <section className="space-y-4">
              <div>
                <h2 className="text-sm font-semibold">Backup Folder</h2>
                <p className="text-xs text-muted-foreground mt-0.5">
                  Choose where local backups are saved. Point to a cloud-synced folder (iCloud Drive,
                  Dropbox, Google Drive…) for automatic offsite copies — no API keys needed.
                </p>
              </div>

              <div className="space-y-3">
                <div className="space-y-1.5">
                  <Label className="text-xs">Backup path</Label>
                  <div className="flex items-center gap-2">
                    <Input
                      value={destinationPath}
                      onChange={(e) => {
                        setDestinationPath(e.target.value);
                        setDestinationDirty(true);
                      }}
                      placeholder={destinationQuery.data?.is_custom ? "" : destinationQuery.data?.path ?? "~/.local/share/littleimp/backups"}
                      className="h-8 text-sm font-mono"
                    />
                    {/* Directory picker — webkitdirectory lets users choose a folder */}
                    <Button
                      variant="outline"
                      size="icon"
                      className="h-8 w-8 shrink-0"
                      title="Browse for folder"
                      onClick={() => {
                        const input = document.createElement("input");
                        input.type = "file";
                        input.webkitdirectory = true;
                        input.addEventListener("change", () => {
                          const file = input.files?.[0];
                          if (file) {
                            // webkitRelativePath gives "folder/..." — extract base path from the first file
                            const parts = file.webkitRelativePath.split("/");
                            // We only have the relative path from the picker; use the name as a hint.
                            // Browsers don't expose the absolute path for security reasons.
                            // Show the folder name so the user can confirm then type the full path.
                            setDestinationPath(parts[0] ?? "");
                            setDestinationDirty(true);
                            toast.info("Folder selected", {
                              description: "Browsers can't provide the full path. Please verify or complete the absolute path in the field above.",
                            });
                          }
                        });
                        input.click();
                      }}
                    >
                      <FolderOpen className="h-3.5 w-3.5" />
                    </Button>
                  </div>
                  <p className="text-xs text-muted-foreground">
                    Leave empty to use the default location.{" "}
                    {destinationQuery.data && (
                      <>
                        Currently: <span className="font-mono">{destinationQuery.data.path}</span>
                        {destinationQuery.data.writable ? (
                          <CheckCircle2 className="inline h-3 w-3 ml-1 text-success" />
                        ) : (
                          <XCircle className="inline h-3 w-3 ml-1 text-destructive" />
                        )}
                      </>
                    )}
                  </p>
                </div>

                <div className="flex items-center gap-3">
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={!destinationDirty || updateDestinationMutation.isPending}
                    onClick={() => {
                      updateDestinationMutation.mutate(destinationPath, {
                        onSuccess: (result) => {
                          setDestinationDirty(false);
                          if (result.data.is_custom) {
                            toast.success("Backup folder saved", { description: result.data.path });
                          } else {
                            toast.success("Backup folder reset to default");
                          }
                        },
                        onError: (err: Error) => {
                          toast.error("Failed to set backup folder", { description: err.message });
                        },
                      });
                    }}
                  >
                    {updateDestinationMutation.isPending && (
                      <Loader2 className="h-3.5 w-3.5 animate-spin mr-1.5" />
                    )}
                    Save folder
                  </Button>
                  {destinationPath && destinationDirty && (
                    <Button
                      variant="ghost"
                      size="sm"
                      className="text-xs"
                      onClick={() => {
                        setDestinationPath("");
                        setDestinationDirty(true);
                      }}
                    >
                      Reset to default
                    </Button>
                  )}
                  {destinationDirty && (
                    <span className="text-xs text-warning font-mono">Unsaved</span>
                  )}
                </div>
              </div>
            </section>

            <div className="border-t" />

            {/* Backup Schedule */}
            <section className="space-y-4">
              <div>
                <h2 className="text-sm font-semibold">Automatic Snapshots</h2>
                <p className="text-xs text-muted-foreground mt-0.5">
                  Create backups on a schedule and automatically remove old snapshots.
                </p>
              </div>

              {scheduleQuery.isLoading ? (
                <div className="text-xs text-muted-foreground">Loading…</div>
              ) : (
                <div className="space-y-4">
                  <div className="flex items-center gap-3">
                    <Switch
                      id="schedule-enabled"
                      checked={scheduleEnabled}
                      onCheckedChange={(v) => {
                        setScheduleEnabled(v);
                        setScheduleDirty(true);
                      }}
                    />
                    <Label htmlFor="schedule-enabled" className="text-sm cursor-pointer">
                      Enable automatic daily snapshots
                    </Label>
                  </div>

                  {scheduleEnabled && (
                    <div className="space-y-3 pl-1">
                      <div className="space-y-1.5">
                        <Label className="text-xs">Schedule (cron expression)</Label>
                        <Input
                          value={scheduleCron}
                          onChange={(e) => {
                            setScheduleCron(e.target.value);
                            setScheduleDirty(true);
                          }}
                          placeholder="0 3 * * *"
                          className="h-8 text-sm font-mono max-w-xs"
                        />
                        <p className="text-xs text-muted-foreground">
                          5-part numeric cron: minute hour day-of-month month day-of-week
                          (0-7, Sunday is 0 or 7). Each field accepts *, n, a-b, */n, a-b/n
                          and comma lists; names and L, W, # are not supported. Default runs
                          daily at 3 AM. A missed run is caught up once the daemon is running again.
                        </p>
                      </div>

                      <div className="space-y-1.5">
                        <Label className="text-xs">Backups to keep</Label>
                        <Input
                          type="number"
                          min={1}
                          value={scheduleRetention}
                          onChange={(e) => {
                            const n = parseInt(e.target.value, 10);
                            if (n >= 1) {
                              setScheduleRetention(n);
                              setScheduleDirty(true);
                            }
                          }}
                          className="h-8 text-sm font-mono max-w-[120px]"
                        />
                        <p className="text-xs text-muted-foreground">
                          Older snapshots beyond this count are deleted automatically.
                        </p>
                      </div>

                      {scheduleQuery.data?.next_run_at && (
                        <p className="text-xs text-muted-foreground">
                          Next backup:{" "}
                          <span className="font-mono">
                            {new Date(scheduleQuery.data.next_run_at).toLocaleString()}
                          </span>
                        </p>
                      )}
                    </div>
                  )}

                  <div className="flex items-center gap-3">
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={!scheduleDirty || updateScheduleMutation.isPending}
                      onClick={() => {
                        const cronParts = scheduleCron.trim().split(/\s+/);
                        if (scheduleEnabled && cronParts.length !== 5) {
                          toast.error("Invalid cron expression", {
                            description: "Must be a 5-part cron (e.g. \"0 3 * * *\")",
                          });
                          return;
                        }
                        updateScheduleMutation.mutate(
                          { enabled: scheduleEnabled, cron: scheduleCron, retention_count: scheduleRetention },
                          {
                            onSuccess: () => {
                              setScheduleDirty(false);
                              toast.success("Schedule saved");
                            },
                            onError: (err: Error) => {
                              toast.error("Failed to save schedule", { description: err.message });
                            },
                          }
                        );
                      }}
                    >
                      {updateScheduleMutation.isPending && (
                        <Loader2 className="h-3.5 w-3.5 animate-spin mr-1.5" />
                      )}
                      Save schedule
                    </Button>
                    {scheduleDirty && (
                      <span className="text-xs text-warning font-mono">Unsaved</span>
                    )}
                  </div>
                </div>
              )}
            </section>

            <div className="border-t" />

            {/* Remote Backup (S3) */}
            <section className="space-y-4">
              <div>
                <h2 className="text-sm font-semibold">Remote Backup (S3)</h2>
                <p className="text-xs text-muted-foreground mt-0.5">
                  Upload backups to an S3-compatible storage target (AWS S3, Cloudflare R2, MinIO, etc.).
                </p>
              </div>

              <div className="space-y-3">
                {/* S3 config fields */}
                <div className="grid grid-cols-2 gap-3">
                  <div className="space-y-1">
                    <Label className="text-xs">Bucket</Label>
                    <Input
                      value={s3Form.bucket}
                      onChange={(e) => { setS3Form((f) => ({ ...f, bucket: e.target.value })); setS3Dirty(true); }}
                      placeholder="my-backup-bucket"
                      className="h-8 text-sm font-mono"
                    />
                  </div>
                  <div className="space-y-1">
                    <Label className="text-xs">Region</Label>
                    <Input
                      value={s3Form.region}
                      onChange={(e) => { setS3Form((f) => ({ ...f, region: e.target.value })); setS3Dirty(true); }}
                      placeholder="us-east-1"
                      className="h-8 text-sm font-mono"
                    />
                  </div>
                  <div className="space-y-1">
                    <Label className="text-xs">Access Key</Label>
                    <Input
                      type="password"
                      autoComplete="new-password"
                      value={s3Form.access_key}
                      onChange={(e) => { setS3Form((f) => ({ ...f, access_key: e.target.value })); setS3Dirty(true); }}
                      placeholder="AKIAIOSFODNN7EXAMPLE"
                      className="h-8 text-sm font-mono"
                    />
                  </div>
                  <div className="space-y-1">
                    <Label className="text-xs">Secret Key</Label>
                    <Input
                      type="password"
                      value={s3Form.secret_key}
                      onChange={(e) => { setS3Form((f) => ({ ...f, secret_key: e.target.value })); setS3Dirty(true); }}
                      placeholder="••••••••••••••••••••"
                      className="h-8 text-sm font-mono"
                    />
                  </div>
                  <div className="col-span-2 space-y-1">
                    <Label className="text-xs">Endpoint URL <span className="text-muted-foreground">(optional — for R2/MinIO)</span></Label>
                    <Input
                      value={s3Form.endpoint}
                      onChange={(e) => { setS3Form((f) => ({ ...f, endpoint: e.target.value })); setS3Dirty(true); }}
                      placeholder="https://your-account.r2.cloudflarestorage.com"
                      className="h-8 text-sm font-mono"
                    />
                  </div>
                  <div className="col-span-2 space-y-1">
                    <Label className="text-xs">Key Prefix</Label>
                    <Input
                      value={s3Form.prefix}
                      onChange={(e) => { setS3Form((f) => ({ ...f, prefix: e.target.value })); setS3Dirty(true); }}
                      placeholder="little-imp-backups/"
                      className="h-8 text-sm font-mono"
                    />
                  </div>
                </div>

                <div className="flex items-center gap-2 flex-wrap">
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={!s3Dirty || !s3Form.bucket || s3Saving}
                    onClick={() => {
                      saveS3Form()
                        .then(() => toast.success("S3 settings saved"))
                        .catch((err: Error) => {
                          toast.error("Failed to save S3 settings", { description: err.message });
                        });
                    }}
                  >
                    {s3Saving && <Loader2 className="h-3.5 w-3.5 animate-spin mr-1.5" />}
                    Save S3 settings
                  </Button>

                  <Button
                    variant="outline"
                    size="sm"
                    disabled={testS3Mutation.isPending || !s3Form.bucket || s3Saving}
                    onClick={() => {
                      setS3TestResult(null);
                      // Test the edited form, not the stale saved config: save first
                      // when there are unsaved changes (the daemon tests saved settings).
                      const runTest = () =>
                        testS3Mutation.mutate(undefined, {
                          onSuccess: (r) => {
                            setS3TestResult(r);
                            toast.success("S3 connection successful");
                          },
                          onError: (err: Error) => {
                            setS3TestResult({ ok: false, message: err.message });
                            toast.error("S3 connection failed", { description: err.message });
                          },
                        });
                      if (s3Dirty) {
                        saveS3Form()
                          .then(runTest)
                          .catch((err: Error) => {
                            toast.error("Failed to save S3 settings", { description: err.message });
                          });
                      } else {
                        runTest();
                      }
                    }}
                  >
                    {testS3Mutation.isPending ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin mr-1.5" />
                    ) : (
                      <Cloud className="h-3.5 w-3.5 mr-1.5" />
                    )}
                    Test connection
                  </Button>

                  {s3TestResult && (
                    <span className={`text-xs font-mono ${s3TestResult.ok ? "text-success" : "text-destructive"}`}>
                      {s3TestResult.ok ? "Connected" : s3TestResult.message ?? s3TestResult.error}
                    </span>
                  )}
                </div>

                {/* Remote backup list toggle */}
                {s3Form.bucket && (
                  <div className="space-y-2">
                    <Button
                      variant="ghost"
                      size="sm"
                      className="text-xs h-7 px-2"
                      onClick={() => setShowRemote((v) => !v)}
                    >
                      <Cloud className="h-3 w-3 mr-1.5" />
                      {showRemote ? "Hide remote backups" : "Show remote backups"}
                    </Button>

                    {showRemote && (
                      <div className="space-y-1">
                        {remoteBackupList.isLoading && (
                          <p className="text-xs text-muted-foreground">Loading…</p>
                        )}
                        {remoteBackupList.data && remoteBackupList.data.filter((e) => e.source === "remote").length === 0 && (
                          <p className="text-xs text-muted-foreground">No remote backups found.</p>
                        )}
                        {remoteBackupList.data && (
                          <ul className="space-y-1">
                            {remoteBackupList.data
                              .filter((e) => e.source === "remote")
                              .map((entry: ApiBackupEntry) => (
                                <li
                                  key={entry.name}
                                  className="flex items-center justify-between text-xs rounded border px-3 py-2 bg-muted/30"
                                >
                                  <Cloud className="h-3 w-3 text-muted-foreground mr-2 shrink-0" />
                                  <span className="font-mono truncate flex-1" title={entry.name}>
                                    {entry.name}
                                  </span>
                                  <AlertDialog>
                                    <AlertDialogTrigger asChild>
                                      <Button
                                        variant="ghost"
                                        size="icon"
                                        className="h-6 w-6 ml-2"
                                        title="Restore from remote"
                                        disabled={backupOperationPending}
                                      >
                                        <RotateCcw className="h-3 w-3" />
                                      </Button>
                                    </AlertDialogTrigger>
                                    <AlertDialogContent>
                                      <AlertDialogHeader>
                                        <AlertDialogTitle>Restore from remote?</AlertDialogTitle>
                                        <AlertDialogDescription>
                                          This downloads the backup, verifies checksums, creates a
                                          rollback copy, preserves local secrets, and restores{" "}
                                          <strong className="font-mono break-all">{entry.name}</strong>.
                                          The daemon must be restarted after restoring. Backup destination, schedule and S3 settings on this device are kept.
                                        </AlertDialogDescription>
                                      </AlertDialogHeader>
                                      <AlertDialogFooter>
                                        <AlertDialogCancel>Cancel</AlertDialogCancel>
                                        <AlertDialogAction
                                          onClick={() => {
                                            restoreRemoteMutation.mutate(entry.name, {
                                              onSuccess: (result) => {
                                                setRestoreRecovery(result);
                                                toast.success("Remote restore complete", {
                                                  description: restoreSuccessDescription(result),
                                                });
                                              },
                                              onError: (err: Error) => {
                                                toast.error("Restore failed", { description: err.message });
                                              },
                                            });
                                          }}
                                        >
                                          Restore
                                        </AlertDialogAction>
                                      </AlertDialogFooter>
                                    </AlertDialogContent>
                                  </AlertDialog>
                                </li>
                              ))}
                          </ul>
                        )}
                      </div>
                    )}
                  </div>
                )}
              </div>
            </section>

            <div className="border-t" />

            {/* Backup & Restore */}
            <section className="space-y-4">
              <div>
                <h2 className="text-sm font-semibold">Backup &amp; Restore</h2>
                <p className="text-xs text-muted-foreground mt-0.5">
                  Create a snapshot now, or restore from a previous one. Restoring replaces your current library and needs a restart.
                </p>
              </div>

              <div className="space-y-3">
                {/* Create backup */}
                <div className="flex items-center gap-3">
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() =>
                      createBackupMutation.mutate(undefined, {
                        onSuccess: (result) => {
                          if (result.remote_error) {
                            toast.warning("Backup saved locally, but the S3 upload failed", {
                              description: result.remote_error,
                            });
                          } else {
                            toast.success("Backup created", {
                              description: `${formatBytes(result.size_bytes)} · ${result.bookmark_count} bookmarks`,
                            });
                          }
                          void qc.invalidateQueries({ queryKey: settingsKeys.diagnostics });
                        },
                        onError: (err: Error) => {
                          toast.error("Backup failed", { description: err.message });
                        },
                      })
                    }
                    disabled={backupOperationPending}
                  >
                    {createBackupMutation.isPending ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin mr-1.5" />
                    ) : (
                      <Download className="h-3.5 w-3.5 mr-1.5" />
                    )}
                    Create backup now
                  </Button>
                </div>

                <ThisDeviceName />

                {/* Backup list — each row's dialog closes over entry.name to avoid shared-state race */}
                {backupList.data && backupList.data.length > 0 && (
                  <div className="space-y-1.5">
                    <p className="text-xs text-muted-foreground font-medium">Recent backups</p>
                    <ul className="space-y-1">
                      {backupList.data.map((entry: ApiBackupEntry) => (
                        <li
                          key={entry.name}
                          className="flex items-center justify-between text-xs rounded border px-3 py-2 bg-muted/30"
                        >
                          <span className="font-mono truncate max-w-xs" title={entry.name}>
                            {entry.name}
                          </span>
                          <span
                            className="text-muted-foreground ml-3 min-w-0 truncate max-w-[10rem]"
                            title={backupDeviceLabel(entry)}
                          >
                            {backupDeviceLabel(entry)}
                          </span>
                          <span className="text-muted-foreground ml-3 shrink-0">
                            {formatBytes(entry.size_bytes)} · {entry.bookmark_count} bookmarks
                          </span>
                          <Button
                            variant="ghost"
                            size="icon"
                            className="h-6 w-6 ml-2"
                            title="Verify backup integrity"
                            disabled={backupOperationPending}
                            onClick={() => handleVerifyBackup(entry.name)}
                          >
                            {verifyingBackupName === entry.name ? (
                              <Loader2 className="h-3 w-3 animate-spin" />
                            ) : (
                              <ShieldCheck className="h-3 w-3" />
                            )}
                          </Button>
                          <EncryptedPackageAction
                            entry={entry}
                            disabled={backupOperationPending}
                            active={encryptingBackupName === entry.name}
                            onCreate={handleCreateEncryptedPackage}
                          />
                          <AlertDialog>
                            <AlertDialogTrigger asChild>
                              <Button
                                variant="ghost"
                                size="icon"
                                className="h-6 w-6 ml-2"
                                title="Restore this backup"
                                disabled={backupOperationPending}
                              >
                                <RotateCcw className="h-3 w-3" />
                              </Button>
                            </AlertDialogTrigger>
                            <AlertDialogContent>
                              <AlertDialogHeader>
                                <AlertDialogTitle>Restore backup?</AlertDialogTitle>
                                <AlertDialogDescription>
                                  This verifies checksums, creates a rollback copy, preserves
                                  local secrets, and replaces your current library with{" "}
                                  <strong>{entry.name}</strong>. The daemon must be restarted
                                  after restoring. Backup destination, schedule and S3 settings on this device are kept.
                                </AlertDialogDescription>
                              </AlertDialogHeader>
                              <AlertDialogFooter>
                                <AlertDialogCancel>Cancel</AlertDialogCancel>
                                {/* onClick closes over entry.name — not shared state */}
                                <AlertDialogAction
                                  onClick={() => {
                                    restoreMutation.mutate(entry.name, {
                                      onSuccess: (result) => {
                                        handleRestoreSuccess(result);
                                      },
                                      onError: (err: Error) => {
                                        toast.error("Restore failed", { description: err.message });
                                      },
                                    });
                                  }}
                                >
                                  Restore
                                </AlertDialogAction>
                              </AlertDialogFooter>
                            </AlertDialogContent>
                          </AlertDialog>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}

                {/* Restore by name — separate state from the list above */}
                <div className="space-y-1.5">
                  <p className="text-xs text-muted-foreground font-medium">Restore by name</p>
                  <div className="flex items-center gap-2">
                    <Input
                      placeholder="2026-03-14T07-45-04-815Z"
                      className="h-8 text-sm font-mono"
                      value={manualRestoreName}
                      onChange={(e) => setManualRestoreName(e.target.value)}
                    />
                    <AlertDialog>
                      <AlertDialogTrigger asChild>
                        <Button
                          variant="outline"
                          size="sm"
                          disabled={!manualRestoreName || backupOperationPending}
                        >
                          {restoreMutation.isPending ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin mr-1.5" />
                          ) : (
                            <Upload className="h-3.5 w-3.5 mr-1.5" />
                          )}
                          Restore
                        </Button>
                      </AlertDialogTrigger>
                      <AlertDialogContent>
                        <AlertDialogHeader>
                          <AlertDialogTitle>Restore backup?</AlertDialogTitle>
                          <AlertDialogDescription>
                            This verifies checksums, creates a rollback copy, preserves local
                            secrets, and replaces your current library with the snapshot{" "}
                            <strong className="font-mono break-all">{manualRestoreName}</strong>.
                            The daemon must be restarted after restoring. Backup destination, schedule and S3 settings on this device are kept.
                          </AlertDialogDescription>
                        </AlertDialogHeader>
                        <AlertDialogFooter>
                          <AlertDialogCancel>Cancel</AlertDialogCancel>
                          <AlertDialogAction
                            onClick={() => {
                              restoreMutation.mutate(manualRestoreName, {
                                onSuccess: (result) => {
                                  handleRestoreSuccess(result);
                                  setManualRestoreName("");
                                },
                                onError: (err: Error) => {
                                  toast.error("Restore failed", { description: err.message });
                                },
                              });
                            }}
                          >
                            Restore
                          </AlertDialogAction>
                        </AlertDialogFooter>
                      </AlertDialogContent>
                    </AlertDialog>
                  </div>
                </div>

                <div className="space-y-2">
                  <div>
                    <h3 className="text-xs font-medium">Encrypted Packages</h3>
                    <p className="text-xs text-muted-foreground mt-0.5">
                      Verify or restore a package file from any path the daemon can read.
                    </p>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-[1fr_14rem] gap-2">
                    <div className="space-y-1.5">
                      <Label htmlFor="encrypted-package-path" className="text-xs">
                        Encrypted package path
                      </Label>
                      <Input
                        id="encrypted-package-path"
                        placeholder="/Users/me/.../backups/backup.littleimp-backup.enc"
                        className="h-8 text-sm font-mono"
                        value={encryptedPackagePath}
                        onChange={(e) => setEncryptedPackagePath(e.target.value)}
                      />
                    </div>
                    <div className="space-y-1.5">
                      <Label htmlFor="encrypted-package-password" className="text-xs">
                        Encrypted package password
                      </Label>
                      <Input
                        id="encrypted-package-password"
                        type="password"
                        autoComplete="new-password"
                        className="h-8 text-sm"
                        value={encryptedPackagePassword}
                        onChange={(e) => setEncryptedPackagePassword(e.target.value)}
                      />
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={!encryptedPackagePath.trim() || !encryptedPackagePassword || backupOperationPending}
                      onClick={handleVerifyEncryptedPackage}
                    >
                      {verifyEncryptedPackageMutation.isPending ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin mr-1.5" />
                      ) : (
                        <ShieldCheck className="h-3.5 w-3.5 mr-1.5" />
                      )}
                      Verify package
                    </Button>
                    <AlertDialog>
                      <AlertDialogTrigger asChild>
                        <Button
                          variant="outline"
                          size="sm"
                          disabled={!encryptedPackagePath.trim() || !encryptedPackagePassword || backupOperationPending}
                        >
                          {restoreEncryptedPackageMutation.isPending ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin mr-1.5" />
                          ) : (
                            <RotateCcw className="h-3.5 w-3.5 mr-1.5" />
                          )}
                          Restore package
                        </Button>
                      </AlertDialogTrigger>
                      <AlertDialogContent>
                        <AlertDialogHeader>
                          <AlertDialogTitle>Restore encrypted package?</AlertDialogTitle>
                          <AlertDialogDescription>
                            This decrypts and verifies the package, creates a rollback copy,
                            preserves local secrets, and replaces your current library with{" "}
                            <strong className="font-mono break-all">{encryptedPackagePath}</strong>.
                            The daemon must be restarted after restoring. Backup destination, schedule and S3 settings on this device are kept.
                          </AlertDialogDescription>
                        </AlertDialogHeader>
                        <AlertDialogFooter>
                          <AlertDialogCancel>Cancel</AlertDialogCancel>
                          <AlertDialogAction onClick={handleRestoreEncryptedPackage}>
                            Restore encrypted package
                          </AlertDialogAction>
                        </AlertDialogFooter>
                      </AlertDialogContent>
                    </AlertDialog>
                  </div>
                </div>
              </div>
            </section>
            </div>
    </>
  );
}
