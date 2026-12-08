import type { InsuranceInvoiceAmendment } from "@/hooks/useInsuranceInvoices";

export function InsuranceInvoiceAmendmentHistory({ amendments, isAr }: {
  amendments: InsuranceInvoiceAmendment[];
  isAr: boolean;
}) {
  if (!amendments.length) return null;

  const text = (ar: string, en: string) => isAr ? ar : en;
  const date = new Intl.DateTimeFormat(isAr ? "ar-OM" : "en-GB", {
    timeZone: "Asia/Muscat", dateStyle: "medium", timeStyle: "short",
  });
  const money = (value: number | null) => value == null ? "—" : `${Number(value).toFixed(3)} ${text("ر.ع.", "OMR")}`;

  return (
    <details className="rounded-lg border">
      <summary className="cursor-pointer rounded-lg bg-secondary/40 p-3 text-sm font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
        {text("سجل تعديلات الفاتورة", "Invoice amendment history")}
      </summary>
      <div className="divide-y">
        {amendments.map((amendment) => (
          <article key={amendment.amendment_number} className="space-y-2 p-3 text-sm">
            <div className="flex flex-wrap items-baseline justify-between gap-1">
              <p className="font-semibold">
                {text("مرجع التصحيح", "Amendment reference")} <bdi>{amendment.amendment_number}</bdi>
              </p>
              <time className="text-xs text-muted-foreground" dateTime={amendment.created_at}>
                {date.format(new Date(amendment.created_at))}
              </time>
            </div>
            <p className="[overflow-wrap:anywhere]">{text("سبب التصحيح", "Correction reason")}: {amendment.reason}</p>
            <div className="grid gap-2 sm:grid-cols-2">
              {([
                { heading: text("النسخة السابقة", "Previous version"), snapshot: amendment.before },
                { heading: text("النسخة المصححة", "Corrected version"), snapshot: amendment.after },
              ]).map(({ heading, snapshot }) => {
                const items = Array.isArray(snapshot.items) ? snapshot.items.filter(Boolean) : [];
                return (
                  <div key={heading} className="min-w-0 space-y-2 rounded-md border p-2">
                    <p className="font-medium">{heading}</p>
                    <ul className="divide-y">
                      {items.map((item, index) => (
                        <li key={index} className="flex flex-wrap justify-between gap-x-2 py-1">
                          <span className="[overflow-wrap:anywhere]">{item.description}</span>
                          <bdi>{item.quantity} × {money(item.unit_price)}</bdi>
                        </li>
                      ))}
                    </ul>
                    {items.length === 0 && (
                      <p className="text-muted-foreground">{text("لا توجد بنود محفوظة.", "No recorded line items.")}</p>
                    )}
                    <dl className="space-y-1 border-t pt-2">
                      <div className="flex flex-wrap justify-between gap-x-2">
                        <dt>{text("المجموع قبل الضريبة", "Subtotal")}</dt>
                        <dd><bdi>{money(snapshot.subtotal)}</bdi></dd>
                      </div>
                      <div className="flex flex-wrap justify-between gap-x-2">
                        <dt>{text("ضريبة القيمة المضافة", "VAT")}</dt>
                        <dd><bdi>{money(snapshot.vat)}</bdi></dd>
                      </div>
                      <div className="flex flex-wrap justify-between gap-x-2 font-medium">
                        <dt>{text("الإجمالي", "Total")}</dt>
                        <dd><bdi>{money(snapshot.total)}</bdi></dd>
                      </div>
                    </dl>
                  </div>
                );
              })}
            </div>
          </article>
        ))}
      </div>
    </details>
  );
}
