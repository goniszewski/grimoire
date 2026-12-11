import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import type { ApiBackupEntry } from "@/lib/api";
import { Loader2, LockKeyhole } from "lucide-react";
import { useState } from "react";

interface EncryptedPackageActionProps {
  entry: ApiBackupEntry;
  disabled: boolean;
  active: boolean;
  onCreate: (name: string, password: string) => void;
}

export function EncryptedPackageAction({
  entry,
  disabled,
  active,
  onCreate,
}: EncryptedPackageActionProps) {
  const [password, setPassword] = useState("");
  const passwordInputId = `encrypted-package-password-${entry.name}`;

  return (
    <AlertDialog onOpenChange={(open) => {
      if (!open) setPassword("");
    }}>
      <AlertDialogTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          className="h-6 w-6 ml-2"
          title="Create encrypted package"
          disabled={disabled}
        >
          {active ? (
            <Loader2 className="h-3 w-3 animate-spin" />
          ) : (
            <LockKeyhole className="h-3 w-3" />
          )}
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Create encrypted package?</AlertDialogTitle>
          <AlertDialogDescription>
            This creates an encrypted package file beside{" "}
            <strong className="font-mono break-all">{entry.name}</strong>. Keep the password safe:
            it is required to verify or restore the package.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <div className="space-y-1.5">
          <Label htmlFor={passwordInputId} className="text-xs">Package password</Label>
          <Input
            id={passwordInputId}
            type="password"
            autoComplete="new-password"
            className="h-8 text-sm"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
        </div>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction
            disabled={!password || disabled}
            onClick={() => onCreate(entry.name, password)}
          >
            Create package
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
