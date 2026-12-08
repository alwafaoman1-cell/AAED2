import { useRef, useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { Camera, CircleDollarSign, Loader2, MessageSquarePlus, PackagePlus, Plus, RotateCcw } from "lucide-react";
import { toast } from "sonner";
import { useAuth } from "@/contexts/AuthContext";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { ResponsiveDialog, ResponsiveDialogDescription, ResponsiveDialogHeader, ResponsiveDialogTitle } from "@/components/ui/responsive-dialog";
import { createUuid } from "@/lib/uuid";
import { workshopDateTime } from "@/lib/workshopDateTime";
import { loadVehicleVisitQuickAddRecords, saveVisitQuickAddExpense, saveVisitQuickAddPart, saveVisitQuickAddPhotos, saveVisitQuickAddNote,
  VehicleVisitQuickAddError, type VehicleVisitQuickAddKind, type VehicleVisitQuickAddRecords } from "@/lib/vehicleVisitQuickAdd";
import type { PaymentMethod } from "@/lib/financeSettingsStore";
import type { VehicleEntryUploadProgress } from "@/lib/vehicleEntryService";

const selectClass = "flex h-11 w-full rounded-md border border-input bg-background px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50";
const actions = [
  { kind: "photos", ar: "إضافة صور للمركبة", en: "Add vehicle photos", Icon: Camera },
  { kind: "part", ar: "إضافة قطع غيار", en: "Add required part", Icon: PackagePlus },
  { kind: "expense", ar: "إضافة مصروف", en: "Add expense", Icon: CircleDollarSign },
  { kind: "note", ar: "إضافة ملاحظة", en: "Add note", Icon: MessageSquarePlus },
] as const;
function useVisitRecords(entryId: string, kind: VehicleVisitQuickAddKind | "finance" | null) {
  const { profile, user } = useAuth();
  return useQuery({ queryKey: ["vehicle_visit", "quick-add", profile?.tenant_id, user?.id, entryId, kind],
    queryFn: () => loadVehicleVisitQuickAddRecords(entryId, kind!), enabled: Boolean(kind), staleTime: 0, retry: false });
}
function OrderRequirement({ ar, claimId }: { ar: boolean; claimId: string | null }) {
  return <div className="space-y-2 rounded-lg border border-amber-500/30 bg-amber-500/5 p-4 text-sm" role="status">
    <p>{ar ? "يلزم أمر عمل مرتبط ومؤكد لإضافة القطع والمصروفات. المطالبة وحدها لا تكفي، ولن يُنشأ أمر عمل تلقائيًا." : "Parts and expenses require a confirmed linked work order. A claim alone is insufficient; no work order will be created automatically."}</p>
    {claimId && <Link className="inline-flex min-h-11 items-center font-medium text-primary underline" to={`/insurance/claims/${claimId}`}>
      {ar ? "فتح المطالبة لمراجعة الربط" : "Open claim to review linkage"}</Link>}
  </div>;
}
function ExistingRecords({ data, kind, ar }: { data: VehicleVisitQuickAddRecords; kind: VehicleVisitQuickAddKind | "finance"; ar: boolean }) {
  const empty = ar ? "لا توجد سجلات محفوظة لهذا النوع." : "No saved records of this type.";
  const rows = kind === "part" || kind === "finance" ? data.parts.map(part => ({ id: part.id, text: `${part.name} × ${part.quantity}` }))
    : kind === "expense" ? data.expenses.map(expense => ({ id: expense.id, text: `${expense.voucherNumber} · ${Number(expense.amount).toFixed(3)} OMR · ${expense.description || ""}` }))
      : kind === "photos" ? data.photos.map(photo => ({ id: photo.id, text: photo.file_name || (ar ? "صورة المركبة" : "Vehicle photo") }))
        : data.notes.map(note => ({ id: note.id, text: note.body }));
  return <section className="rounded-lg border bg-muted/20 p-3" aria-label={ar ? "السجلات المرتبطة" : "Linked records"}>
    <p className="mb-2 text-sm font-medium">{ar ? "محفوظ في السحابة" : "Saved in the cloud"} <span className="text-muted-foreground">({rows.length}{kind === "photos" && rows.length === 30 ? "+" : ""})</span></p>
    {rows.length ? <ul className="max-h-44 space-y-2 overflow-y-auto text-sm">{rows.slice(0, 30).map(row => <li className="break-words border-b pb-2 last:border-0 last:pb-0" key={row.id}>{kind === "expense" ? <Link className="inline-flex min-h-11 items-center text-primary underline" to={`/accounting/expenses/${row.id}/edit`}>{row.text}</Link> : row.text}</li>)}</ul> : <p className="text-sm text-muted-foreground">{empty}</p>}
    {rows.length > 30 && <p className="mt-2 text-xs text-muted-foreground">{ar ? "تُعرض أحدث 30 إضافة؛ بقية السجلات متاحة في أمر العمل." : "Showing 30 records; the remaining records are available in the work order."}</p>}
  </section>;
}

/** Read-only projection of the same canonical order/expense sources used by the FAB. */
export function VehicleVisitPartsExpenses({ entryId }: { entryId: string }) {
  const { i18n } = useTranslation();
  const ar = i18n.language.startsWith("ar");
  const query = useVisitRecords(entryId, "finance");
  if (query.isPending) return <p role="status" className="flex items-center gap-2 p-4"><Loader2 className="h-4 w-4 animate-spin" />{ar ? "تحميل السجلات من السحابة…" : "Loading cloud records…"}</p>;
  if (query.isError || !query.data) return <div role="alert" className="space-y-2 p-4"><p>{ar ? "تعذر التحقق من السجلات والربط. أعد المحاولة." : "Records and linkage could not be verified. Retry."}</p><Button variant="outline" onClick={() => void query.refetch()}><RotateCcw className="me-2 h-4 w-4" />{ar ? "إعادة المحاولة" : "Retry"}</Button></div>;
  const { context } = query.data;
  if (!context.order) return <OrderRequirement ar={ar} claimId={context.claimId} />;
  return <div className="space-y-4" dir={ar ? "rtl" : "ltr"}>
    <p className="text-sm text-muted-foreground">{ar ? "أمر العمل المرتبط" : "Linked work order"}: <Link className="text-primary underline" to={`/work-orders/${context.order.id}`}>{context.order.displayNumber || context.order.id}</Link></p>
    <div className="grid gap-4 lg:grid-cols-2"><div><h3 className="mb-2 font-semibold">{ar ? "القطع المطلوبة" : "Required parts"}</h3><ExistingRecords data={query.data} kind="part" ar={ar} /></div>
      <div><h3 className="mb-2 font-semibold">{ar ? "المصروفات المرتبطة" : "Linked expenses"}</h3>{context.permissions.expense ? <ExistingRecords data={query.data} kind="expense" ar={ar} /> : <p className="rounded-lg border p-4 text-sm text-muted-foreground">{ar ? "عرض المصروفات يتطلب صلاحية المصروفات." : "Expense permission is required to view expenses."}</p>}</div></div>
  </div>;
}

export function VehicleVisitQuickAdd({ entryId, onSaved }: { entryId: string; onSaved?: () => void | Promise<void> }) {
  const { profile, user } = useAuth();
  return <VehicleVisitQuickAddForm key={`${profile?.tenant_id}:${user?.id}:${entryId}`} entryId={entryId} onSaved={onSaved} />;
}

function VehicleVisitQuickAddForm({ entryId, onSaved }: { entryId: string; onSaved?: () => void | Promise<void> }) {
  const { i18n } = useTranslation();
  const ar = i18n.language.startsWith("ar");
  const client = useQueryClient();
  const [open, setOpen] = useState(false);
  const [kind, setKind] = useState<VehicleVisitQuickAddKind | null>(null);
  const query = useVisitRecords(entryId, open ? kind : null);
  const [requestId, setRequestId] = useState(createUuid);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const [submitted, setSubmitted] = useState(false);
  const [error, setError] = useState("");
  const [name, setName] = useState("");
  const [quantity, setQuantity] = useState("1");
  const [notes, setNotes] = useState("");
  const [files, setFiles] = useState<File[]>([]);
  const [progress, setProgress] = useState<VehicleEntryUploadProgress | null>(null);
  const [date, setDate] = useState(() => workshopDateTime(new Date()).date);
  const [amount, setAmount] = useState("");
  const [departmentId, setDepartmentId] = useState("");
  const [categoryId, setCategoryId] = useState("");
  const [subcategoryId, setSubcategoryId] = useState("");
  const [cashboxId, setCashboxId] = useState("");
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>("cash");
  const [expensePhoto, setExpensePhoto] = useState<string | null>(null);
  const [readingPhoto, setReadingPhoto] = useState(false);
  const record = query.data;
  const forbidden = Boolean(record && kind && !record.context.permissions[kind]);
  const noOrder = Boolean(record && (kind === "part" || kind === "expense") && !record.context.order);
  const locked = busy || submitted;
  const label = (arabic: string, english: string) => ar ? arabic : english;
  const categoryLabel = (row: { name_ar: string; name_en: string; code: string }) => (ar ? row.name_ar : row.name_en) || row.code;
  const reset = () => { setRequestId(createUuid()); setSubmitted(false); setName(""); setQuantity("1"); setNotes(""); setFiles([]);
    setProgress(null); setAmount(""); setExpensePhoto(null); setError(""); };

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busyRef.current || !kind || !record || forbidden || noOrder) return;
    if (kind === "photos" && !files.length) { setError(label("اختر الصور أولًا.", "Choose photos first.")); return; }
    busyRef.current = true; setBusy(true); setSubmitted(true); setError("");
    try {
      if (kind === "photos") await saveVisitQuickAddPhotos({ entryId, requestId, files, notes, onProgress: setProgress });
      if (kind === "part") await saveVisitQuickAddPart({ entryId, requestId, name, quantity: Number(quantity), notes });
      if (kind === "expense") await saveVisitQuickAddExpense({ entryId, requestId, date, amount: Number(amount), departmentId, categoryId,
        subcategoryId, cashboxId, paymentMethod, description: notes, photo: expensePhoto });
      if (kind === "note") await saveVisitQuickAddNote({ entryId, requestId, body: notes });
      // Each adapter has already confirmed a separate cloud read. Refresh all projections from their original sources.
      await Promise.all([client.invalidateQueries({ queryKey: ["vehicle_visit", "quick-add"] }), client.invalidateQueries({ queryKey: ["vehicle_visit", "staff-notes"] })]);
      reset(); setKind(null); setOpen(false);
      toast.success(label("تم الحفظ والتحقق من السجل السحابي.", "Saved and verified in the cloud."));
      try { await onSaved?.(); } catch { toast.error(label("تم الحفظ؛ تعذر تحديث العرض. حدّث الصفحة.", "Saved; the view could not refresh. Reload the page.")); }
    } catch (failure) {
      const duplicate = failure instanceof Error && (/Expense(Exact|Potential)DuplicateError/.test(failure.name) || /EXPENSE_DUPLICATE/.test(failure.message));
      if (duplicate) {
        setSubmitted(false);
        setError(label("يوجد مصروف مشابه. راجع السندات المرتبطة قبل إضافة مصروف آخر.", "A similar expense exists. Review linked vouchers before adding another expense."));
        return;
      }
      if (failure instanceof Error && (failure.name === "DocumentFileError" || failure.message === "VISIT_NOTE_INVALID")) {
        setSubmitted(false);
        setError(label("راجع البيانات. الصور المدعومة JPG وPNG وWebP، ويجب ألا تكون الملاحظة فارغة أو أطول من 4000 حرف.", "Check the input. Supported photos are JPG, PNG and WebP; notes must contain 1–4000 characters."));
        return;
      }
      if (failure instanceof VehicleVisitQuickAddError && failure.code === "INVALID") {
        setSubmitted(false);
        setError(label("راجع الحقول المطلوبة والقيم المدخلة قبل الحفظ.", "Review required fields and entered values before saving."));
        return;
      }
      if (failure instanceof VehicleVisitQuickAddError && ["INVALID", "FORBIDDEN", "ORDER_REQUIRED", "CONFLICT"].includes(failure.code)) setSubmitted(false);
      setError(failure instanceof VehicleVisitQuickAddError && failure.code === "ORDER_REQUIRED"
        ? label("يلزم أمر عمل مرتبط ومؤكد.", "A confirmed linked work order is required.")
        : label("لم يُؤكّد الحفظ. احتفظ بهذه النافذة وأعد المحاولة بنفس البيانات لتجنب التكرار.", "Save was not confirmed. Keep this form and retry the same data to avoid duplicates."));
    } finally { busyRef.current = false; setBusy(false); }
  }

  return <>
    <Button type="button" className="fixed bottom-[max(1.5rem,env(safe-area-inset-bottom))] end-6 z-40 h-14 w-14 rounded-full bg-primary text-primary-foreground shadow-xl" size="icon"
      aria-label={label("إضافة إلى ملف الزيارة", "Add to visit")} onClick={() => setOpen(true)}><Plus className="h-7 w-7" /></Button>
    <ResponsiveDialog open={open} onOpenChange={next => { if (!busyRef.current) setOpen(next); }} className="max-h-[90dvh] overflow-y-auto">
      <div dir={ar ? "rtl" : "ltr"} className="space-y-5">
        <ResponsiveDialogHeader className={ar ? "text-right" : "text-left"}>
          <ResponsiveDialogTitle className={ar ? "text-right" : "text-left"}>{kind ? actions.find(action => action.kind === kind)?.[ar ? "ar" : "en"] : label("إضافة إلى ملف الزيارة", "Add to visit")}</ResponsiveDialogTitle>
          <ResponsiveDialogDescription className={ar ? "text-right" : "text-left"}>{label("تُحفظ الإضافة في سجلها الأصلي والروابط المؤكدة.", "Additions use their original cloud records and confirmed relationships.")}</ResponsiveDialogDescription>
        </ResponsiveDialogHeader>
        {!kind ? <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">{actions.map(({ kind: value, ar: arabic, en, Icon }) => <Button key={value} type="button" variant="outline" className="h-auto min-h-20 justify-start gap-3 whitespace-normal p-4 text-start" onClick={() => { setKind(value); setError(""); }}><Icon className="h-6 w-6 shrink-0 text-primary" />{ar ? arabic : en}</Button>)}</div> : <>
          {query.isPending ? <p role="status" className="flex items-center gap-2"><Loader2 className="h-4 w-4 animate-spin" />{label("التحقق من الصلاحيات والسجلات…", "Checking permissions and records…")}</p>
            : query.isError || !record ? <div role="alert" className="space-y-3"><p>{label("تعذر التحقق من السجلات. لا يمكن الحفظ قبل تحميلها.", "Records could not be verified. Load them before saving.")}</p><Button type="button" variant="outline" onClick={() => void query.refetch()}>{label("إعادة المحاولة", "Retry")}</Button></div>
              : noOrder ? <OrderRequirement ar={ar} claimId={record.context.claimId} />
                : forbidden ? <p role="alert" className="rounded-lg border p-4">{label("لا تملك صلاحية هذه الإضافة.", "You do not have permission for this action.")}</p>
                  : <form onSubmit={save} className="space-y-4">
                    <ExistingRecords data={record} kind={kind} ar={ar} />
                    <fieldset disabled={locked} className="space-y-4 disabled:opacity-70">
                      {kind === "photos" && <div className="space-y-2"><Label htmlFor="visit-photos">{label("صور المركبة", "Vehicle photos")}</Label><Input id="visit-photos" type="file" accept="image/jpeg,image/png,image/webp" multiple onChange={e => setFiles(Array.from(e.target.files || []))} /><p className="text-xs text-muted-foreground">JPG · PNG · WebP</p><ul className="space-y-1 text-xs text-muted-foreground">{files.map((file, index) => <li key={`${file.name}-${index}`}>{file.name}</li>)}</ul></div>}
                      {kind === "part" && <div className="grid gap-3 sm:grid-cols-[1fr_8rem]"><div className="space-y-2"><Label htmlFor="visit-part-name">{label("اسم القطعة", "Part name")}</Label><Input id="visit-part-name" required maxLength={200} value={name} onChange={e => setName(e.target.value)} /></div><div className="space-y-2"><Label htmlFor="visit-part-quantity">{label("الكمية", "Quantity")}</Label><Input id="visit-part-quantity" type="number" min="1" step="1" required value={quantity} onChange={e => setQuantity(e.target.value)} /></div></div>}
                      {kind === "expense" && <>
                        <div className="grid gap-3 sm:grid-cols-2"><div className="space-y-2"><Label htmlFor="visit-expense-date">{label("التاريخ", "Date")}</Label><Input id="visit-expense-date" type="date" required value={date} onChange={e => setDate(e.target.value)} /></div><div className="space-y-2"><Label htmlFor="visit-expense-amount">{label("المبلغ (ر.ع.)", "Amount (OMR)")}</Label><Input id="visit-expense-amount" type="number" min="0.001" step="0.001" required value={amount} onChange={e => setAmount(e.target.value)} /></div></div>
                        <div className="space-y-2"><Label htmlFor="visit-expense-department">{label("القسم", "Department")}</Label><select id="visit-expense-department" className={selectClass} required value={departmentId} onChange={e => { setDepartmentId(e.target.value); setCategoryId(""); setSubcategoryId(""); }}><option value="">{label("اختر القسم", "Choose department")}</option>{record.categories.filter(row => row.level === 1).map(row => <option key={row.id} value={row.id}>{categoryLabel(row)}</option>)}</select></div>
                        <div className="grid gap-3 sm:grid-cols-2"><div className="space-y-2"><Label htmlFor="visit-expense-category">{label("التصنيف", "Category")}</Label><select id="visit-expense-category" className={selectClass} required value={categoryId} onChange={e => { setCategoryId(e.target.value); setSubcategoryId(""); }}><option value="">{label("اختر التصنيف", "Choose category")}</option>{record.categories.filter(row => row.level === 2 && row.parent_id === departmentId).map(row => <option key={row.id} value={row.id}>{categoryLabel(row)}</option>)}</select></div><div className="space-y-2"><Label htmlFor="visit-expense-subcategory">{label("تصنيف فرعي (اختياري)", "Subcategory (optional)")}</Label><select id="visit-expense-subcategory" className={selectClass} value={subcategoryId} onChange={e => setSubcategoryId(e.target.value)}><option value="">{label("بدون تصنيف فرعي", "No subcategory")}</option>{record.categories.filter(row => row.level === 3 && row.parent_id === categoryId).map(row => <option key={row.id} value={row.id}>{categoryLabel(row)}</option>)}</select></div></div>
                        <div className="grid gap-3 sm:grid-cols-2"><div className="space-y-2"><Label htmlFor="visit-expense-cashbox">{label("الخزينة", "Cashbox")}</Label><select id="visit-expense-cashbox" className={selectClass} required value={cashboxId} onChange={e => setCashboxId(e.target.value)}><option value="">{label("اختر الخزينة", "Choose cashbox")}</option>{record.cashboxes.map(box => <option key={box.id} value={box.id}>{box.cashboxName}</option>)}</select></div><div className="space-y-2"><Label htmlFor="visit-expense-payment">{label("طريقة الدفع", "Payment method")}</Label><select id="visit-expense-payment" className={selectClass} value={paymentMethod} onChange={e => setPaymentMethod(e.target.value as PaymentMethod)}>{([ ["cash", "نقدي", "Cash"], ["bank_transfer", "تحويل بنكي", "Bank transfer"], ["cheque", "شيك", "Cheque"], ["card", "بطاقة", "Card"] ] as const).map(([value, arabic, english]) => <option key={value} value={value}>{ar ? arabic : english}</option>)}</select></div></div>
                        {record.requireExpensePhoto && <div className="space-y-2"><Label htmlFor="visit-expense-receipt">{label("صورة الإيصال (مطلوبة)", "Receipt photo (required)")}</Label><Input id="visit-expense-receipt" type="file" accept="image/*" required={!expensePhoto} onChange={async e => { const file = e.target.files?.[0]; if (!file) return; setReadingPhoto(true); try { const { fileToWebpDataUrl } = await import("@/lib/imageToWebp"); setExpensePhoto(await fileToWebpDataUrl(file)); } catch { setError(label("تعذرت قراءة صورة الإيصال.", "Receipt photo could not be read.")); } finally { setReadingPhoto(false); } }} /></div>}
                      </>}
                      <div className="space-y-2"><Label htmlFor="visit-quick-add-notes">{kind === "note" ? label("الملاحظة", "Note") : kind === "expense" ? label("وصف المصروف", "Expense description") : label("ملاحظات (اختياري)", "Notes (optional)")}</Label><Textarea id="visit-quick-add-notes" rows={3} maxLength={4000} required={kind === "note" || kind === "expense"} value={notes} onChange={e => setNotes(e.target.value)} /></div>
                    </fieldset>
                    {progress && <div role="status" className="space-y-1 text-sm"><p>{label("صور مؤكدة", "Confirmed photos")}: {progress.completedFiles}/{progress.totalFiles} · {progress.fileName}</p><progress className="h-2 w-full" max={progress.totalFiles} value={progress.completedFiles} /><p className="text-xs text-muted-foreground">{progress.phase === "error" ? label("توقف الرفع؛ أعد المحاولة لاستكمال الملفات المتبقية.", "Upload stopped; retry to complete the remaining files.") : busy ? label("رفع والتحقق من كل ملف…", "Uploading and verifying each file…") : ""}</p></div>}
                    {error && <p role="alert" className="rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive">{error}</p>}
                    <Button type="submit" className="min-h-11 w-full" disabled={busy || readingPhoto}>{busy && <Loader2 className="me-2 h-4 w-4 animate-spin" />}{busy ? label("حفظ والتحقق…", "Saving and verifying…") : submitted ? label("إعادة المحاولة بنفس البيانات", "Retry the same data") : label("حفظ", "Save")}</Button>
                  </form>}
          <Button type="button" variant="ghost" disabled={busy || submitted} onClick={() => { setKind(null); setError(""); }}>{label("العودة للخيارات", "Back to options")}</Button>
        </>}
      </div>
    </ResponsiveDialog>
  </>;
}
