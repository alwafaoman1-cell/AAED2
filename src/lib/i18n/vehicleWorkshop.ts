import i18n from "@/i18n";

export function formatWorkshopMonth(locale: string, month: number, style: "short" | "long" = "long") {
  const language = locale.startsWith("ar") ? "ar-OM" : "en";
  return new Intl.DateTimeFormat(language, { month: style, timeZone: "UTC" })
    .format(new Date(Date.UTC(2000, month - 1, 1)));
}

const en = {
  monthlyActivity: "Monthly vehicle activity",
  year: "Year",
  metric: "Monthly activity measure",
  arrivals: "Arrivals",
  deliveries: "Deliveries",
  arrivalCount: "Arrivals {{count}}",
  deliveryCount: "Deliveries {{count}}",
  months: "Monthly visit counts",
  monthCount: "{{month}}, {{count}}",
  arrivalDefinition: "Recorded arrivals in Oman time. Inspections that required confirmation use the confirmed arrival.",
  deliveryDefinition: "Finalized handovers by delivery date in Oman time. Older deliveries without a dated final handover are excluded.",
  filterHint: "Selecting a month filters the active workshop list by recorded intake date.",
  loading: "Loading monthly activity…",
  unavailable: "Monthly activity could not be loaded.",
  retry: "Retry",
  yearsUnavailable: "Available years could not be loaded.",
  retryYears: "Reload years",
  monthFilter: "{{month}} {{year}}",
  removeFilter: "Remove filter for {{filter}}",
  exportSheet: "Vehicle Entries",
  exportFile: "Vehicle Entry Receipts",
};

const ar: typeof en = {
  monthlyActivity: "حركة المركبات الشهرية",
  year: "السنة",
  metric: "مؤشر الحركة الشهرية",
  arrivals: "الوصول",
  deliveries: "التسليم",
  arrivalCount: "إجمالي الوصول {{count}}",
  deliveryCount: "إجمالي التسليم {{count}}",
  months: "عدد الزيارات حسب الشهر",
  monthCount: "{{month}}، {{count}}",
  arrivalDefinition: "الوصول المسجّل بتوقيت عُمان. تُحسب زيارات الفحص التي تطلّبت تأكيدًا بوقت الوصول المؤكّد.",
  deliveryDefinition: "محاضر التسليم النهائية، بحسب تاريخ التسليم بتوقيت عُمان. التسليمات القديمة التي لا يوجد لها محضر نهائي مؤرّخ خارج الإحصائية.",
  filterHint: "اختيار الشهر يصفّي قائمة الورشة النشطة بحسب تاريخ الدخول المسجّل.",
  loading: "جارٍ تحميل الحركة الشهرية…",
  unavailable: "تعذّر تحميل الحركة الشهرية.",
  retry: "إعادة المحاولة",
  yearsUnavailable: "تعذّر تحميل السنوات المتاحة.",
  retryYears: "إعادة تحميل السنوات",
  monthFilter: "{{month}} {{year}}",
  removeFilter: "إزالة فلتر {{filter}}",
  exportSheet: "دخول المركبات",
  exportFile: "وصولات دخول المركبات",
};

for (const [language, messages] of [["ar", ar], ["en", en]] as const) {
  i18n.addResourceBundle(language, "translation", { vehicleWorkshop: messages }, true, false);
}
