import { useRef, useState, type ChangeEvent } from "react";
import { Camera, Image as ImageIcon, LoaderCircle } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import "@/lib/i18n/supervisorWorkspace";

type PhotoStatus = "idle" | "preparing" | "uploading" | "verifying" | "saved" | "failed" | "unsupported";

const statusLabels: Record<Exclude<PhotoStatus, "idle">, string> = {
  preparing: "cameraPreparing",
  uploading: "cameraUploading",
  verifying: "cameraVerifying",
  saved: "cameraSaved",
  failed: "cameraFailed",
  unsupported: "cameraUnsupported",
};

export function SupervisorVehicleCamera({ entryId, vehicleId, allowed, onSaved }: {
  entryId?: string;
  vehicleId?: string;
  allowed: boolean;
  onSaved?: () => void;
}) {
  const { t, i18n } = useTranslation("supervisorWorkspace");
  const cameraInput = useRef<HTMLInputElement>(null);
  const galleryInput = useRef<HTMLInputElement>(null);
  const uploading = useRef(false);
  const [status, setStatus] = useState<PhotoStatus>("idle");
  const [failedFile, setFailedFile] = useState<File | null>(null);
  const busy = status === "preparing" || status === "uploading" || status === "verifying";

  async function upload(file: File) {
    if (!allowed || !entryId || uploading.current) return;
    uploading.current = true;
    setFailedFile(null);
    setStatus("preparing");
    try {
      const { saveSupervisorVehiclePhoto } = await import("@/lib/supervisorVehiclePhotos");
      const saved = await saveSupervisorVehiclePhoto({
        entryId, file, expectedVehicleId: vehicleId,
        onProgress: ({ phase }) => {
          if (phase === "preparing" || phase === "uploading" || phase === "verifying") setStatus(phase);
        },
      });
      if (!saved?.id) throw new Error("SUPERVISOR_PHOTO_NOT_CONFIRMED");
    } catch (error) {
      const code = error instanceof Error ? error.message :
        error && typeof error === "object" && "code" in error ? String(error.code) : "";
      const unsupported = ["SUPERVISOR_PHOTO_INVALID", "DOCUMENT_UNSUPPORTED", "DOCUMENT_SIZE_INVALID",
        "DOCUMENT_MIME_MISMATCH", "DOCUMENT_EXTENSION_MISMATCH"].includes(code);
      if (!unsupported) setFailedFile(file);
      setStatus(unsupported ? "unsupported" : "failed");
      return;
    } finally {
      uploading.current = false;
    }
    setStatus("saved");
    onSaved?.();
  }

  function handlePhotoChange(event: ChangeEvent<HTMLInputElement>) {
    const file = event.currentTarget.files?.[0];
    // Let the same file be chosen again after a failed read or upload.
    event.currentTarget.value = "";
    if (file) void upload(file);
  }

  return <>
    <input ref={cameraInput} type="file" accept="image/*" capture="environment" hidden onChange={handlePhotoChange} />
    <input ref={galleryInput} type="file" accept="image/*" hidden onChange={handlePhotoChange} />
    <DropdownMenu dir={i18n.dir()}>
      <DropdownMenuTrigger asChild>
        <Button type="button" variant="outline" size="icon"
          className="size-11 shrink-0 rounded-md border-primary/40 bg-primary/10 text-primary hover:bg-primary/20"
          aria-label={t("cameraAddPhoto")} title={t(!allowed ? "noPermission" : !entryId ? "cameraNeedsVisit" : "cameraAddPhoto")}
          aria-busy={busy} disabled={!allowed || !entryId || busy}>
          {busy ? <LoaderCircle className="size-5 animate-spin" aria-hidden="true" /> : <Camera className="size-5" aria-hidden="true" />}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-48">
        <DropdownMenuItem className="min-h-11 gap-2" onSelect={() => cameraInput.current?.click()}>
          <Camera className="size-4 shrink-0" aria-hidden="true" />
          {t("cameraTakePhoto")}
        </DropdownMenuItem>
        <DropdownMenuItem className="min-h-11 gap-2" onSelect={() => galleryInput.current?.click()}>
          <ImageIcon className="size-4 shrink-0" aria-hidden="true" />
          {t("cameraChooseGallery")}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
    {status !== "idle" && <div className="col-span-full flex flex-wrap items-center justify-between gap-2">
      <p role={status === "failed" || status === "unsupported" ? "alert" : "status"}
        className={status === "failed" || status === "unsupported" ? "text-xs text-destructive" : "text-xs text-muted-foreground"}>
        {t(statusLabels[status])}
      </p>
      {failedFile && allowed && entryId && <Button type="button" size="sm" variant="outline" className="min-h-11"
        onClick={() => void upload(failedFile)}>{t("cameraRetry")}</Button>}
    </div>}
  </>;
}

