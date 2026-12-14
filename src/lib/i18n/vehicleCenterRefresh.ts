import i18n from "@/i18n";

const ar = {
  advancedFilters: "فلاتر إضافية", activeFilters: "{{count}} فلاتر نشطة", outputActions: "الطباعة والتصدير",
  nextAction: "الإجراء التالي", arrivalAndStay: "الوصول ومدة الزيارة", stay: "مدة الزيارة",
  stayDays: "{{count}} يوم", stayDays_one: "يوم واحد", stayDays_other: "{{count}} يوم", arrivedToday: "وصلت اليوم", notRecorded: "غير مسجل", preparedDate: "تاريخ النموذج",
  vehicleAndPlate: "المركبة واللوحة",
  copyPlate: "نسخ رقم اللوحة مع الحروف", copyPhone: "نسخ رقم الهاتف",
  plateCopied: "تم نسخ اللوحة", phoneCopied: "تم نسخ رقم الهاتف",
  copyFailed: "تعذّر النسخ. حدّد الرقم وانسخه يدويًا.",
};
const en: typeof ar = {
  advancedFilters: "More filters", activeFilters: "{{count}} active filters", outputActions: "Print and export",
  nextAction: "Next action", arrivalAndStay: "Arrival and visit length", stay: "Visit length",
  stayDays: "{{count}} days", stayDays_one: "1 day", stayDays_other: "{{count}} days", arrivedToday: "Arrived today", notRecorded: "Not recorded", preparedDate: "Form date",
  vehicleAndPlate: "Vehicle and plate",
  copyPlate: "Copy plate number and letters", copyPhone: "Copy phone number",
  plateCopied: "Plate copied", phoneCopied: "Phone number copied",
  copyFailed: "Could not copy. Select the number and copy it manually.",
};
for (const [language, resources] of [["ar", ar], ["en", en]] as const) {
  i18n.addResourceBundle(language, "translation", { vehicleCenterRefresh: resources }, true, false);
}
