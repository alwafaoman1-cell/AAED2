import i18n from "@/i18n";

const resources = {
  ar: {
    deliveryTime: "وقت التسليم (توقيت عُمان)",
    timeRequired: "حدّد تاريخ ووقت التسليم الصحيحين قبل الحفظ.",
    conflict: "الزيارة وأمر العمل والمطالبة غير متطابقة. راجع الروابط قبل التسليم.",
    ambiguous: "توجد أكثر من زيارة مرتبطة بأمر العمل. راجع الرابط الصحيح قبل التسليم.",
    required: "تعذر العثور على الزيارة المرتبطة. راجع رابط الزيارة قبل التسليم.",
    notReady: "سجّل اكتمال العمل وانتقال الزيارة إلى جاهزة للتسليم أولًا.",
    hasReview: "يرتبط المحضر بزيارة مراجعة. يبقى التسليم الأصلي محفوظًا ضمن سجل تلك الزيارة.",
    saveUnconfirmed: "تعذر تأكيد حفظ المسودة. حدّث نموذج التسليم قبل إعادة المحاولة.",
    finalizationUnconfirmed: "تعذر تأكيد اعتماد التسليم. حدّث المحضر للتحقق من حالته.",
    cancellationUnconfirmed: "تعذر تأكيد إلغاء التسليم. حدّث المحضر للتحقق من حالته.",
  },
  en: {
    deliveryTime: "Delivery time (Oman time)",
    timeRequired: "Enter a valid delivery date and time before saving.",
    conflict: "The visit, work order and claim do not match. Review their links before delivery.",
    ambiguous: "More than one visit is linked to this work order. Review the correct link before delivery.",
    required: "The linked visit could not be found. Review its link before delivery.",
    notReady: "Record work completion and mark the visit ready for delivery first.",
    hasReview: "A review visit refers to this handover. The original delivery stays in that visit's history.",
    saveUnconfirmed: "The draft save could not be confirmed. Refresh the handover form before retrying.",
    finalizationUnconfirmed: "Final delivery could not be confirmed. Refresh the handover to check its status.",
    cancellationUnconfirmed: "The cancellation could not be confirmed. Refresh the handover to check its status.",
  },
};
for (const [language, labels] of Object.entries(resources)) {
  i18n.addResourceBundle(language, "translation", { vehicleHandoverLinks: labels }, true, false);
}

export function vehicleHandoverWriteError(error: unknown): unknown {
  const message = String((error as { message?: string })?.message || "");
  if (message.includes("VEHICLE_HANDOVER_NOT_READY")) return new Error(i18n.t("vehicleHandoverLinks.notReady"));
  if (message.includes("VEHICLE_HANDOVER_HAS_REVIEW")) return new Error(i18n.t("vehicleHandoverLinks.hasReview"));
  if (message.includes("VEHICLE_HANDOVER_SAVE_UNCONFIRMED")) return new Error(i18n.t("vehicleHandoverLinks.saveUnconfirmed"));
  if (message.includes("VEHICLE_HANDOVER_FINALIZATION_UNCONFIRMED")) return new Error(i18n.t("vehicleHandoverLinks.finalizationUnconfirmed"));
  if (message.includes("VEHICLE_HANDOVER_CANCELLATION_UNCONFIRMED")) return new Error(i18n.t("vehicleHandoverLinks.cancellationUnconfirmed"));
  const code = message.match(/VEHICLE_HANDOVER_VISIT_(CONFLICT|AMBIGUOUS|REQUIRED)/)?.[1];
  return code ? new Error(i18n.t(`vehicleHandoverLinks.${code.toLowerCase()}`)) : error;
}
