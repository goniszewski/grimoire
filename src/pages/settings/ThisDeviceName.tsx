import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useBackupDevice, useUpdateBackupDevice } from "@/hooks/use-backup";
import { Pencil } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";

/** "This device: <name>" with an inline rename; the label is recorded in this device's snapshots. */
export function ThisDeviceName() {
  const deviceQuery = useBackupDevice();
  const updateDevice = useUpdateBackupDevice();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");

  if (!deviceQuery.data) return null;
  const trimmed = draft.trim();
  const valid = trimmed.length >= 1 && [...trimmed].length <= 64;

  if (!editing) {
    return (
      <div className="flex items-center gap-2 text-xs text-muted-foreground">
        <span className="min-w-0 truncate" title={deviceQuery.data.name}>
          This device: <span className="text-foreground">{deviceQuery.data.name}</span>
        </span>
        <Button
          variant="ghost"
          size="sm"
          className="h-6 px-2"
          aria-label="Rename this device"
          onClick={() => {
            setDraft(deviceQuery.data.name);
            setEditing(true);
          }}
        >
          <Pencil className="h-3 w-3" />
        </Button>
      </div>
    );
  }

  const save = () =>
    updateDevice.mutate(trimmed, {
      onSuccess: () => {
        setEditing(false);
        toast.success("Device renamed");
      },
      onError: (err: Error) => toast.error("Could not rename this device", { description: err.message }),
    });

  return (
    <form
      className="flex flex-wrap items-center gap-2 text-xs"
      onSubmit={(event) => {
        event.preventDefault();
        if (valid) save();
      }}
    >
      <Label htmlFor="backup-device-name" className="text-xs text-muted-foreground">
        This device
      </Label>
      <Input
        id="backup-device-name"
        className="h-7 w-56 max-w-full text-xs"
        value={draft}
        maxLength={64}
        onChange={(event) => setDraft(event.target.value)}
        autoFocus
      />
      <Button
        type="submit"
        size="sm"
        className="h-7"
        aria-label="Save device name"
        disabled={!valid || updateDevice.isPending}
      >
        Save
      </Button>
      <Button type="button" variant="ghost" size="sm" className="h-7" onClick={() => setEditing(false)}>
        Cancel
      </Button>
    </form>
  );
}
