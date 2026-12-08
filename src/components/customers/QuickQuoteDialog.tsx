import { useRef, useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import PdfPreviewDialog from "@/components/PdfPreviewDialog";
import { getQuoteHtml, getTemplateSettings } from "@/lib/pdfGenerator";
import { calculateTotals, cryptoRandom, makeEmptyDoc, salesStore, type SalesDoc } from "@/lib/salesStore";
import { toast } from "sonner";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";

interface Props {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  customerId?: string;
  customerName: string;
  customerPhone?: string;
  defaultPlate?: string;
  defaultVehicleInfo?: string;
}

interface Line { description: string; quantity: number; unitPrice: number }

export default function QuickQuoteDialog({ open, onOpenChange, customerId, customerName, customerPhone, defaultPlate, defaultVehicleInfo }: Props) {
  const { i18n } = useTranslation();
  const isAr = i18n.language.startsWith("ar");
  const label = (ar: string, en: string) => isAr ? ar : en;
  const navigate = useNavigate();
  const [vehicleInfo, setVehicleInfo] = useState(defaultVehicleInfo || "");
  const [plate, setPlate] = useState(defaultPlate || "");
  const [lines, setLines] = useState<Line[]>([{ description: "", quantity: 1, unitPrice: 0 }]);
  const [saving, setSaving] = useState(false);
  const [preview, setPreview] = useState<{ number: string; html: string } | null>(null);
  const savingRef = useRef(false);
  const pendingId = useRef<string | null>(null);

  const pricedLines = lines.filter((line) => line.description.trim());
  const subtotal = pricedLines.reduce((s, l) => s + (l.quantity * l.unitPrice), 0);
  const vatRate = getTemplateSettings().vatRate;
  const vat = Math.round(subtotal * (vatRate / 100) * 1000) / 1000;
  const total = subtotal + vat;

  function add() { setLines([...lines, { description: "", quantity: 1, unitPrice: 0 }]); }
  function update(i: number, patch: Partial<Line>) {
    setLines(lines.map((l, idx) => idx === i ? { ...l, ...patch } : l));
  }
  function remove(i: number) { setLines(lines.filter((_, idx) => idx !== i)); }

  async function handleGenerate() {
    if (savingRef.current) return;
    if (!pricedLines.length || pricedLines.some(({ quantity, unitPrice }) =>
      !Number.isFinite(quantity) || quantity <= 0 || !Number.isFinite(unitPrice) || unitPrice < 0
    )) {
      toast.error(label("أضف بندًا بكمية وسعر صحيحين.", "Enter at least one item with a valid quantity and price."));
      return;
    }
    const draft = makeEmptyDoc("quote");
    pendingId.current ??= draft.id;
    const items = pricedLines.map((line) => ({ ...line, id: cryptoRandom(), discount: 0, tax: vatRate }));
    const totals = calculateTotals(items);
    let saved: SalesDoc | undefined;
    savingRef.current = true;
    setSaving(true);
    try {
      saved = await salesStore.saveDraft({
        ...draft, id: pendingId.current, customerId, customerName, customerPhone,
        vehicle: { make: vehicleInfo, plate },
        items, ...totals, balanceDue: totals.total,
      }, { allocateQuoteNumber: true });
      pendingId.current = null;
      setLines([{ description: "", quantity: 1, unitPrice: 0 }]);
      onOpenChange(false);
      setPreview({ number: saved.number, html: getQuoteHtml({
        quoteNumber: saved.number,
        invoiceNumber: saved.number,
        date: saved.date,
        customerName: saved.customerName,
        customerPhone: saved.customerPhone,
        vehicleInfo: saved.vehicle?.make || "-",
        plateNumber: saved.vehicle?.plate || "-",
        items: saved.items.map((line) => ({ ...line, total: line.quantity * line.unitPrice })),
        subtotal: saved.subtotal,
        vat: saved.taxTotal,
        total: saved.total,
      }, isAr ? "ar" : "en") });
      toast.success(label(`تم حفظ عرض السعر ${saved.number}`, `Quote ${saved.number} saved`));
    } catch {
      if (saved) navigate(`/sales/quotes/${saved.id}`);
      else toast.error(label("تعذّر تأكيد حفظ العرض. أعد المحاولة.", "Could not confirm the quote was saved. Try again."));
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }

  return (
    <>
    <Dialog open={open} onOpenChange={(next) => { if (!savingRef.current) onOpenChange(next); }}>
      <DialogContent className="max-w-2xl max-h-[85vh] overflow-y-auto bg-card border-border" dir={isAr ? "rtl" : "ltr"}>
        <DialogHeader>
          <DialogTitle className="text-foreground">{label("عرض سعر سريع", "Quick quote")} · {customerName}</DialogTitle>
        </DialogHeader>
        <div className="space-y-3 py-2">
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-muted-foreground">{label("السيارة", "Vehicle")}</label>
              <Input value={vehicleInfo} onChange={e => setVehicleInfo(e.target.value)} placeholder={label("تويوتا كامري 2023", "Toyota Camry 2023")} className="bg-secondary border-border" />
            </div>
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-muted-foreground">{label("رقم اللوحة", "Plate number")}</label>
              <Input value={plate} onChange={e => setPlate(e.target.value)} className="bg-secondary border-border" />
            </div>
          </div>
          <div className="border border-border rounded-lg bg-secondary/20 p-3">
            <div className="flex items-center justify-between mb-2">
              <h4 className="text-sm font-semibold text-foreground">{label("بنود العرض", "Quote items")}</h4>
              <Button type="button" size="sm" variant="outline" onClick={add} className="gap-1 h-7 text-xs"><Plus size={12} /> {label("إضافة بند", "Add item")}</Button>
            </div>
            <div className="space-y-2">
              {lines.map((l, i) => (
                <div key={i} className="grid grid-cols-12 gap-2">
                  <Input value={l.description} onChange={e => update(i, { description: e.target.value })} placeholder={label("وصف البند", "Description")} className="col-span-6 h-9 bg-card text-sm" />
                  <Input type="number" value={l.quantity} onChange={e => update(i, { quantity: Number(e.target.value) })} placeholder={label("الكمية", "Quantity")} className="col-span-2 h-9 bg-card text-sm" />
                  <Input type="number" value={l.unitPrice} onChange={e => update(i, { unitPrice: Number(e.target.value) })} placeholder={label("السعر", "Price")} className="col-span-3 h-9 bg-card text-sm" />
                  <Button type="button" size="icon" variant="ghost" onClick={() => remove(i)} aria-label={label("حذف البند", "Remove item")} className="col-span-1 h-9 w-9 text-destructive"><Trash2 size={14} /></Button>
                </div>
              ))}
            </div>
          </div>
          <div className="border-2 border-primary/30 rounded-lg bg-primary/5 p-3 space-y-1 text-sm">
            <div className="flex justify-between text-muted-foreground"><span>{label("المجموع الفرعي", "Subtotal")}</span><span>{subtotal.toLocaleString()} OMR</span></div>
            <div className="flex justify-between text-muted-foreground"><span>{label("ضريبة", "VAT")} ({vatRate}%)</span><span>{vat.toLocaleString()} OMR</span></div>
            <div className="flex justify-between text-foreground font-bold border-t border-border pt-1"><span>{label("الإجمالي", "Total")}</span><span className="text-primary">{total.toLocaleString()} OMR</span></div>
          </div>
          <div className="flex gap-2 pt-2">
            <Button onClick={handleGenerate} disabled={saving} className="gradient-gold text-primary-foreground flex-1">
              {saving ? label("جارٍ الحفظ…", "Saving…") : label("حفظ العرض ومعاينة PDF", "Save quote and preview PDF")}
            </Button>
            <Button onClick={() => onOpenChange(false)} disabled={saving} variant="ghost">{label("إلغاء", "Cancel")}</Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
    <PdfPreviewDialog
      open={preview !== null}
      onOpenChange={(next) => { if (!next) setPreview(null); }}
      title={`${label("عرض سعر", "Quote")} ${preview?.number || ""}`}
      fileName={preview?.number || "quotation"}
      htmlContent={preview?.html || ""}
    />
    </>
  );
}
