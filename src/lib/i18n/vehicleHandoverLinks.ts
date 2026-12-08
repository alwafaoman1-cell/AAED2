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
    draftExists: "توجد مسودة تسليم لأمر العمل. أعد فتح المحضر وراجع المسودة المحفوظة قبل المحاولة مجددًا.",
    draftVisitLinkRequired: "اربط مسودة التسليم المحفوظة بالزيارة الحالية قبل متابعة التسليم.",
    draftVisitLinkUnconfirmed: "تعذر تأكيد ربط المسودة بالزيارة. أعد فتح المحضر للتحقق من حالة الربط.",
    deliveryDateOrder: "وقت التسليم يسبق آخر حركة مسجّلة للزيارة أو وقت الجاهزية. راجع التواريخ المسجّلة وأدخل وقت التسليم الفعلي.",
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
    draftExists: "A handover draft already exists for this work order. Reopen the handover and review the saved draft before retrying.",
    draftVisitLinkRequired: "Link the saved handover draft to the current visit before continuing.",
    draftVisitLinkUnconfirmed: "The draft link could not be confirmed. Reopen the handover to check whether it was linked.",
    deliveryDateOrder: "Delivery time precedes the last visit movement or ready-for-delivery time. Review the recorded dates and enter the actual delivery time.",
    saveUnconfirmed: "The draft save could not be confirmed. Refresh the handover form before retrying.",
    finalizationUnconfirmed: "Final delivery could not be confirmed. Refresh the handover to check its status.",
    cancellationUnconfirmed: "The cancellation could not be confirmed. Refresh the handover to check its status.",
  },
};
for (const [language, labels] of Object.entries(resources)) {
  i18n.addResourceBundle(language, "translation", { vehicleHandoverLinks: labels }, true, false);
}

export function vehicleHandoverWriteError(error: unknown): unknown {
  const dbError = error as { code?: string; message?: string };
  const message = String(dbError?.message || "");
  if (dbError?.code === "23505" && /\bvehicle_handover_one_draft_per_work_order\b/.test(message)) {
    return new Error(i18n.t("vehicleHandoverLinks.draftExists"));
  }
  if (message.includes("VEHICLE_HANDOVER_DRAFT_VISIT_LINK_REQUIRED")) return new Error(i18n.t("vehicleHandoverLinks.draftVisitLinkRequired"));
  if (message.includes("VEHICLE_HANDOVER_DRAFT_VISIT_LINK_UNCONFIRMED")) return new Error(i18n.t("vehicleHandoverLinks.draftVisitLinkUnconfirmed"));
  if (message.includes("VEHICLE_VISIT_MANAGER_DATE_ORDER")) return new Error(i18n.t("vehicleHandoverLinks.deliveryDateOrder"));
  if (message.includes("VEHICLE_HANDOVER_NOT_READY")) return new Error(i18n.t("vehicleHandoverLinks.notReady"));
  if (message.includes("VEHICLE_HANDOVER_HAS_REVIEW")) return new Error(i18n.t("vehicleHandoverLinks.hasReview"));
  if (message.includes("VEHICLE_HANDOVER_SAVE_UNCONFIRMED")) return new Error(i18n.t("vehicleHandoverLinks.saveUnconfirmed"));
  if (message.includes("VEHICLE_HANDOVER_FINALIZATION_UNCONFIRMED")) return new Error(i18n.t("vehicleHandoverLinks.finalizationUnconfirmed"));
  if (message.includes("VEHICLE_HANDOVER_CANCELLATION_UNCONFIRMED")) return new Error(i18n.t("vehicleHandoverLinks.cancellationUnconfirmed"));
  const code = message.match(/VEHICLE_HANDOVER_VISIT_(CONFLICT|AMBIGUOUS|REQUIRED)/)?.[1];
  return code ? new Error(i18n.t(`vehicleHandoverLinks.${code.toLowerCase()}`)) : error;
}
