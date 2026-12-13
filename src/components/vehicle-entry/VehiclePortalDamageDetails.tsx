import { useId } from "react";
import type { VehiclePortalEntry } from "@/lib/unifiedVehiclePortal";

export default function VehiclePortalDamageDetails({ entry, language }: {
  entry: VehiclePortalEntry;
  language: "ar" | "en";
}) {
  const titleId = useId();
  const text = (ar: string, en: string) => language === "en" ? en : ar;
  const marks = entry.damage_marks ?? [];
  const emptyMarks = entry.damage_marks == null
    ? text("بيانات علامات الأضرار غير متاحة لهذا النموذج.", "Damage mark details are unavailable for this form.")
    : text("لا توجد علامات أضرار مسجلة على الخريطة.", "No damage marks are recorded on the map.");

  return <section aria-labelledby={titleId} className="min-w-0 space-y-3 rounded-xl border p-3 sm:p-4">
    <h4 id={titleId} className="font-semibold">{text("خريطة الأضرار والتفاصيل", "Damage map and details")}</h4>
    {entry.visible_damage && <p className="whitespace-pre-wrap break-words text-sm"><bdi>{entry.visible_damage}</bdi></p>}
    <div className="grid items-start gap-4 sm:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
      <figure className="min-w-0 rounded-lg border bg-white" dir="ltr">
        <div className="relative aspect-[1676/944] overflow-hidden rounded-lg">
          <img src="/assets/vehicle-damage-map.png" alt={text("مخطط المركبة الأفقي، المقدمة على اليسار", "Horizontal vehicle diagram, front on the left")} loading="lazy" className="absolute left-1/2 top-1/2 h-[177.54%] w-[56.32%] max-w-none -translate-x-1/2 -translate-y-1/2 -rotate-90 object-contain" />
          {marks.map(({ mark_number: number, x, y }, index) => x == null || y == null || !Number.isFinite(x) || !Number.isFinite(y) ? null : (
            <span key={`${number}:${index}`} aria-hidden="true" className="absolute flex h-5 min-w-5 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full border border-white bg-destructive px-0.5 text-[10px] font-bold text-destructive-foreground shadow-sm sm:h-6 sm:min-w-6 sm:text-xs" style={{ left: `${y}%`, top: `${100 - x}%` }}>{number}</span>
          ))}
        </div>
      </figure>
      {marks.length > 0 ? <ol aria-label={text("تفاصيل الأضرار المسجلة", "Recorded damage details")} className="min-w-0 divide-y rounded-lg border bg-muted/20">
        {marks.map((mark, index) => <li key={`${mark.mark_number}:${index}`} className="flex items-start gap-2 p-3 text-sm">
          <span className="flex h-6 min-w-6 items-center justify-center rounded-full bg-destructive px-1 text-xs font-bold text-destructive-foreground">{mark.mark_number}</span>
          <div className="min-w-0 space-y-1 break-words">
            <p className="font-medium"><bdi>{[mark.vehicle_part, mark.damage_type].filter(Boolean).join(" · ") || text("علامة ضرر", "Damage mark")}</bdi></p>
            {mark.description && <p className="whitespace-pre-wrap"><bdi>{mark.description}</bdi></p>}
            {mark.expected_action && <p className="whitespace-pre-wrap text-muted-foreground"><span className="font-medium">{text("الإجراء المتوقع", "Expected action")}</span> · <bdi>{mark.expected_action}</bdi></p>}
          </div>
        </li>)}
      </ol> : <p className="text-sm text-muted-foreground">{emptyMarks}</p>}
    </div>
  </section>;
}
