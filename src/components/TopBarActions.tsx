import { useEffect, useState } from "react";
import { RefreshCw, Eye, EyeOff } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "@/hooks/use-toast";
import { useTranslation } from "react-i18next";

const STORAGE_KEY = "hide_amounts_v1";

export function HideAmountsToggle() {
  const { t } = useTranslation();
  const [hidden, setHidden] = useState<boolean>(() => {
    try { return localStorage.getItem(STORAGE_KEY) === "1"; } catch { return false; }
  });

  useEffect(() => {
    document.documentElement.classList.toggle("hide-amounts", hidden);
    try { localStorage.setItem(STORAGE_KEY, hidden ? "1" : "0"); } catch {
      // Privacy mode may block storage; the in-memory setting still applies.
    }
  }, [hidden]);

  return (
    <Button
      variant="ghost"
      size="icon"
      className="h-9 w-9"
      onClick={() => setHidden((v) => !v)}
      title={t(hidden ? "common.showAmounts" : "common.hideAmounts")}
      aria-label={t(hidden ? "common.showAmounts" : "common.hideAmounts")}
    >
      {hidden ? <EyeOff size={18} /> : <Eye size={18} />}
    </Button>
  );
}

export function RefreshDataButton() {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [spinning, setSpinning] = useState(false);

  const handle = async () => {
    setSpinning(true);
    try {
      await qc.refetchQueries({ type: "active" });
      toast({ title: t("common.dataRefreshed") });
    } catch {
      // fallback hard reload
      window.location.reload();
    } finally {
      setTimeout(() => setSpinning(false), 600);
    }
  };

  return (
    <Button
      variant="ghost"
      size="icon"
      className="h-9 w-9"
      onClick={handle}
      title={t("common.refreshData")}
      aria-label={t("common.refreshData")}
    >
      <RefreshCw size={18} className={spinning ? "animate-spin" : ""} />
    </Button>
  );
}
