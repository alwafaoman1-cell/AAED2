import { Copy } from "lucide-react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { buildClaimCopyReference } from "@/lib/claimCopyReference";
import "@/lib/i18n/vehicleCenterRefresh";

function recorded(value: unknown) {
  const text = String(value ?? "").trim();
  return /^[-–—]+$/.test(text) ? "" : text;
}

function CopyButton({ kind, value }: { kind: "plate" | "phone"; value: string }) {
  const { t } = useTranslation();
  const label = t(kind === "plate" ? "vehicleCenterRefresh.copyPlate" : "vehicleCenterRefresh.copyPhone");

  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      toast.success(t(kind === "plate" ? "vehicleCenterRefresh.plateCopied" : "vehicleCenterRefresh.phoneCopied"));
    } catch {
      toast.error(t("vehicleCenterRefresh.copyFailed"));
    }
  }

  return (
    <Button type="button" variant="ghost" size="icon" title={label} aria-label={label}
      className="h-11 w-11 shrink-0 text-primary hover:bg-primary/10 hover:text-primary md:h-8 md:w-8 [@media(pointer:coarse)]:h-11 [@media(pointer:coarse)]:w-11 print:hidden"
      onClick={() => void copy()}>
      <Copy aria-hidden="true" />
    </Button>
  );
}

export function PlateCopyButton({ vehicle }: { vehicle: { plate_number?: string | null; plate_letters?: string | null } }) {
  const plateNumber = recorded(vehicle.plate_number);
  if (!plateNumber) return null;
  const plate = buildClaimCopyReference({ plateNumber, plateLetters: recorded(vehicle.plate_letters) });
  return <CopyButton kind="plate" value={plate} />;
}

export function PhoneWithCopy({ phone }: { phone?: string | null }) {
  const value = recorded(phone);
  if (!value) return null;
  return (
    <span className="flex min-w-0 items-center gap-1">
      <bdi dir="ltr" className="min-w-0 [overflow-wrap:anywhere]">{value}</bdi>
      <CopyButton kind="phone" value={value} />
    </span>
  );
}
