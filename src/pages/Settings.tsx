import { useCallback, useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { AlertCircle, ArrowLeft, Settings as SettingsIcon } from "lucide-react";
import { getSettings } from "@/lib/api";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { isDemoMode } from "@/demo/enabled";
import DemoSettings from "@/pages/DemoSettings";
import { settingsKeys } from "@/lib/settings-keys";
import { PhoneShareSetup } from "@/components/PhoneShareSetup";
import { SettingsNav } from "./settings/SettingsNav";
import { AiSettingsSection } from "./settings/AiSettingsSection";
import { LibraryMaintenanceSection } from "./settings/LibraryMaintenanceSection";
import { BrowserIntegration } from "./settings/BrowserIntegration";
import { UpdatesSection } from "./settings/UpdatesSection";
import { DiagnosticsSection } from "./settings/DiagnosticsSection";
import { BackupSection } from "./settings/BackupSection";

const Divider = () => <div className="border-t" />;

const LocalSettings = () => {
  const navigate = useNavigate();
  const { data, isLoading, isError, error } = useQuery({
    queryKey: settingsKeys.all,
    queryFn: getSettings,
  });

  const [aiDirty, setAiDirty] = useState(false);
  const [backupDirty, setBackupDirty] = useState(false);
  const [confirmLeave, setConfirmLeave] = useState(false);
  const handleAiDirty = useCallback((dirty: boolean) => setAiDirty(dirty), []);
  const handleBackupDirty = useCallback((dirty: boolean) => setBackupDirty(dirty), []);
  const embeddingsActive = data?.data?.runtime?.embeddings?.enabled === true;
  const anyDirty = aiDirty || backupDirty;

  // Warn on tab close / reload while any settings edits are unsaved.
  useEffect(() => {
    if (!anyDirty) return;
    const handler = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", handler);
    return () => window.removeEventListener("beforeunload", handler);
  }, [anyDirty]);

  function handleBack() {
    if (anyDirty) setConfirmLeave(true);
    else navigate("/");
  }

  return (
    <div className="min-h-screen bg-background">
      <AlertDialog open={confirmLeave} onOpenChange={setConfirmLeave}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Discard unsaved settings?</AlertDialogTitle>
            <AlertDialogDescription>
              You changed settings but haven&apos;t saved them. Leaving now discards those changes.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep editing</AlertDialogCancel>
            <AlertDialogAction onClick={() => navigate("/")}>Discard and leave</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <header className="sticky top-0 z-10 border-b bg-background/80 backdrop-blur-sm px-6 py-4">
        <div className="max-w-5xl mx-auto flex items-center gap-4">
          <Button variant="ghost" size="icon" onClick={handleBack} aria-label="Back">
            <ArrowLeft className="h-4 w-4" />
          </Button>
          <div className="flex-1">
            <h1 className="text-lg font-semibold flex items-center gap-2">
              <SettingsIcon className="h-4 w-4" />
              Settings
            </h1>
            {anyDirty && <p className="text-xs text-warning font-mono">Unsaved changes</p>}
          </div>
        </div>
      </header>

      <main className="max-w-5xl mx-auto grid gap-8 px-4 py-8 sm:px-6 lg:grid-cols-[11rem_minmax(0,1fr)]">
        <SettingsNav ready={!isLoading && !isError} />
        <div className="min-w-0 space-y-10">
          {isLoading ? (
            <div className="text-sm text-muted-foreground">Loading…</div>
          ) : isError ? (
            <Alert variant="destructive">
              <AlertCircle className="h-4 w-4" />
              <AlertDescription>
                Failed to load settings: {error instanceof Error ? error.message : "Unknown error"}
              </AlertDescription>
            </Alert>
          ) : (
            <>
              <AiSettingsSection
                data={data}
                isLoading={isLoading}
                isError={isError}
                onDirtyChange={handleAiDirty}
              />
              <Divider />
              <LibraryMaintenanceSection embeddingsActive={embeddingsActive} />
              <Divider />
              <div id="settings-integrations" className="scroll-mt-24 space-y-10">
                <BrowserIntegration />
                <Divider />
                <PhoneShareSetup />
              </div>
              <Divider />
              <div id="settings-system" className="scroll-mt-24 space-y-10">
                <UpdatesSection />
                <Divider />
                <DiagnosticsSection />
              </div>
              <Divider />
              <BackupSection data={data} onDirtyChange={handleBackupDirty} />
            </>
          )}
        </div>
      </main>
    </div>
  );
};

const Settings = () => (isDemoMode ? <DemoSettings /> : <LocalSettings />);

export default Settings;
