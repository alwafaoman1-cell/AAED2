import i18n from "@/i18n";

const resources = {
  ar: {
    action: "فحص المركبة", actionFor: "فحص المركبة · {{number}}", title: "فحص المركبة المرتبط بالدخول",
    linkHint: "يحفظ الفحص ويرتبط مباشرة بكرت الدخول والمطالبة نفسها. عند العودة يُفتح الفحص المحفوظ دون إنشاء نسخة جديدة.",
    linkedTo: "كرت الدخول {{entry}} · المطالبة {{claim}}", loading: "جارٍ التحقق من الدخول والفحص المرتبط…",
    unavailable: "الفحص متاح للزيارات النشطة المسجّلة لمركبة داخل الورشة أو مع العميل. راجع حالة الزيارة وموقع المركبة.",
    linkConflict: "توجد روابط متعارضة بين الزيارة والمطالبة أو أمر العمل أو الفحص المحفوظ. راجع السجلات المرتبطة.",
    permissionDenied: "تعذر الوصول إلى الفحص بهذه الصلاحيات. تحقق من حسابك والورشة الحالية.",
    alreadySaved: "يوجد فحص محفوظ لهذه الزيارة. أعد فتحه لمراجعة آخر نسخة.",
    loadConnection: "تعذّر الاتصال بالخادم أو انتهت مهلة تحميل بيانات الفحص. أعد المحاولة بعد استقرار الاتصال.",
    loadFailed: "تعذّرت قراءة بيانات الفحص من الخادم. أعد المحاولة.",
    back: "العودة إلى المركز", backSupervisor: "العودة إلى مساحة المشرف", retry: "إعادة المحاولة", claim: "فتح المطالبة", saved: "حُفظ الفحص {{number}} وربط بالمطالبة وكرت الدخول",
    saveFailed: "لم يتأكد حفظ الفحص وربطه بالمطالبة. تحقّق من الفحص المرتبط قبل إعادة الحفظ.",
    saveConnection: "تعذّر تأكيد حفظ الفحص بسبب الاتصال أو انتهاء المهلة. تحقّق من الفحص المرتبط قبل إعادة الحفظ.",
    printAfterSaveFailed: "حُفظ الفحص {{number}}، وتعذّرت طباعته. أعد المحاولة من التقرير المحفوظ.",
    pdfAfterSaveFailed: "حُفظ الفحص {{number}}، وتعذّر تنزيل ملف PDF. نزّله من التقرير المحفوظ.",
    linkedLoadFailed: "تعذر تحميل الفحص المرتبط بالمطالبة. أعد المحاولة.",
  },
  en: {
    action: "Vehicle inspection", actionFor: "Vehicle inspection · {{number}}", title: "Entry-linked vehicle inspection",
    linkHint: "Saves the inspection against this entry and its claim. Reopening retrieves the saved inspection without creating a duplicate.",
    linkedTo: "Entry {{entry}} · Claim {{claim}}", loading: "Verifying entry and linked inspection…",
    unavailable: "An inspection requires an active recorded visit for a vehicle in the workshop or with the customer. Review the visit and vehicle location.",
    linkConflict: "The visit, claim, work order or saved inspection has conflicting links. Review the linked records.",
    permissionDenied: "Your permissions do not allow access to this inspection. Check your account and current workshop.",
    alreadySaved: "This visit already has an inspection. Reopen it to review the saved report.",
    loadConnection: "The connection failed or the inspection request timed out. Try again when the connection is stable.",
    loadFailed: "The inspection could not be read from the server. Try again.",
    back: "Back to center", backSupervisor: "Back to supervisor workspace", retry: "Try again", claim: "Open claim", saved: "Inspection {{number}} saved and linked to the entry and claim",
    saveFailed: "Inspection save and claim linking were not confirmed. Check the linked inspection before saving again.",
    saveConnection: "The connection failed or timed out before the save could be confirmed. Check the linked inspection before saving again.",
    printAfterSaveFailed: "Inspection {{number}} was saved, but printing failed. Try again from the saved report.",
    pdfAfterSaveFailed: "Inspection {{number}} was saved, but the PDF download failed. Download it from the saved report.",
    linkedLoadFailed: "Unable to load the claim's linked inspection. Try again.",
  },
};
for (const [language, resource] of Object.entries(resources)) {
  i18n.addResourceBundle(language, "vehicleEntryInspection", resource, true, true);
}
