import i18n from "@/i18n";

const labels = {
  title: ["ملف الزيارة", "Visit workspace"], back: ["مركز المركبات", "Vehicle center"],
  summary: ["الملخص", "Summary"], condition: ["الفحص والأضرار", "Inspection & damage"], media: ["الصور والمستندات", "Photos & documents"],
  operations: ["القطع والمصروفات", "Parts & expenses"], messages: ["المراسلات", "Communication"], history: ["السجل", "History"],
  whatsapp: ["مركز واتساب العميل", "Customer WhatsApp center"], documents: ["المستندات", "Documents"], preview: ["معاينة", "Preview"],
  print: ["طباعة نموذج الدخول", "Print intake form"], download: ["تنزيل نموذج الدخول PDF", "Download intake PDF"], edit: ["تعديل نموذج الدخول", "Edit intake form"],
  technical: ["الإقرار الفني", "Technical declaration"], engineer: ["نماذج إرسال المهندس", "Engineer email templates"], issue: ["إصدار نموذج الدخول", "Issue intake form"],
  loading: ["جارٍ تحميل ملف الزيارة…", "Loading visit workspace…"], loadError: ["تعذّر تحميل ملف الزيارة.", "The visit workspace could not be loaded."],
  retry: ["إعادة المحاولة", "Try again"], unknown: ["غير مسجل", "Not recorded"], arrival: ["الوصول", "Arrival"], prepared: ["بانتظار الوصول", "Awaiting arrival"],
  stage: ["مرحلة العمل", "Work stage"], location: ["الموقع الفعلي", "Physical location"], workshop: ["داخل الورشة", "In workshop"], customerLocation: ["مع العميل", "With customer"],
  reviewLocation: ["يحتاج تحققًا", "Needs verification"], customer: ["العميل", "Customer"], phone: ["الهاتف", "Phone"], signer: ["مُسلّم المركبة", "Vehicle intake signer"],
  signerId: ["رقم بطاقة مُسلّم المركبة", "Intake signer ID number"], vehicle: ["المركبة", "Vehicle"], plate: ["اللوحة", "Plate"], vin: ["رقم الشاصي", "VIN"], color: ["اللون", "Color"],
  visitNumber: ["رقم الزيارة", "Visit number"], purpose: ["الغرض من الزيارة", "Visit purpose"], arrivalMethod: ["طريقة الوصول", "Arrival method"], bay: ["موقف الورشة", "Workshop bay"],
  insurance: ["التأمين والروابط", "Insurance & links"], insurer: ["شركة التأمين", "Insurance company"], claim: ["المطالبة", "Claim"], order: ["أمر العمل", "Work order"], policy: ["رقم الوثيقة", "Policy number"],
  noOrder: ["لا يوجد أمر عمل مؤكّد لهذه الزيارة", "No confirmed work order for this visit"],
  noOrderHint: ["يمكن متابعة صور الزيارة وملاحظاتها. الإضافات التي تتطلب أمر عمل ستوضح المتطلب قبل الحفظ، ولن يُنشأ أمر تلقائيًا.", "Visit photos and notes remain available. Actions requiring a work order show that requirement before saving; no order is created automatically."],
  openClaim: ["فتح المطالبة", "Open claim"], openOrder: ["فتح أمر العمل", "Open work order"],
  signed: ["التوقيع محفوظ", "Signature saved"], unsigned: ["بانتظار التوقيع", "Awaiting signature"], revision: ["الإصدار {{revision}}", "Revision {{revision}}"],
  receipt: ["وصل الاستلام", "Intake receipt"], receiptNone: ["لم يصدر وصل للإصدار الحالي", "No receipt for the current revision"], receiptUnavailable: ["تعذّر التحقق من الوصل", "Receipt could not be verified"],
  receipt_draft: ["مسودة", "Draft"], receipt_issued: ["صادر", "Issued"], receipt_used: ["تم استخدامه", "Used"], receipt_cancelled: ["ملغى", "Cancelled"], receipt_replaced: ["مستبدل", "Replaced"],
  intakeFacts: ["بيانات الدخول المحفوظة", "Saved intake details"], running: ["حالة التشغيل", "Running condition"], odometer: ["قراءة العداد (كم)", "Odometer (km)"], fuel: ["الوقود", "Fuel"],
  conditionDescription: ["حالة المركبة", "Vehicle condition"], visibleDamage: ["الأضرار الظاهرة", "Visible damage"], incident: ["سبب الضرر / الحادث", "Damage / incident cause"], intakeNotes: ["ملاحظات نموذج الدخول", "Intake form notes"],
  part: ["الجزء", "Part"], damageType: ["نوع الضرر", "Damage type"], description: ["الوصف", "Description"], expectedAction: ["الإجراء المتوقع", "Expected action"],
  noDamageDetails: ["لم تُسجّل تفاصيل أضرار.", "No damage details were recorded."], damageMap: ["خريطة أضرار المركبة", "Vehicle damage map"],
  declarations: ["الإقرار والتوقيعات المحفوظة", "Saved declaration & signatures"], receiverSignature: ["توقيع الموظف المستلم", "Receiving employee signature"], signerSignature: ["توقيع مُسلّم المركبة", "Vehicle intake signer signature"],
  emptySignature: ["لم يُسجّل توقيع", "No signature recorded"], noHistory: ["لا توجد أحداث مسجلة بعد.", "No events recorded yet."],
  empty: ["لا توجد بيانات مسجلة.", "No records yet."], saved: ["تم الحفظ والتحقق", "Saved and verified"], issued: ["تم إصدار نموذج الدخول", "Intake form issued"],
  issueError: ["تعذّر إصدار نموذج الدخول", "The intake form could not be issued"], mediaDeleted: ["تم حذف الملف من نموذج الدخول", "The file was removed from the intake"], mediaDeleteError: ["تعذّر حذف الملف", "The file could not be removed"],
  newDamage: ["هل توجد أضرار جديدة؟", "Any new damage?"], yes: ["نعم", "Yes"], no: ["لا", "No"], returnReason: ["سبب العودة للمراجعة", "Reason for review return"],
  signatureHint: ["تُعرض التواقيع والإصدارات السابقة من سجل الوصل دون تعديل النسخ المحفوظة.", "Previous signatures and revisions remain available through receipt history without changing saved documents."],
  technicalSaved: ["إقرار فني محفوظ · الإصدار {{revision}}", "Technical declaration saved · Revision {{revision}}"], technicalMissing: ["لم يُسجّل إقرار فني", "No technical declaration recorded"], technicalAuthor: ["مُعدّ التقرير", "Report author"], technicalDate: ["تاريخ التقرير", "Report date"],
  linkUnverified: ["تعذّر التحقق من ربط الزيارة. أعد المحاولة قبل إضافة القطع أو المصروفات.", "Visit linkage could not be verified. Retry before adding parts or expenses."],
  noteAdded: ["إضافة ملاحظة للزيارة", "Visit note added"],
  previewFailed: ["تعذّر إنشاء معاينة PDF. أعد المحاولة واسمح بفتح نافذة المعاينة.", "The PDF preview could not be opened. Retry and allow the preview window."],
} as const;

for (const [index, language] of ["ar", "en"].entries()) {
  i18n.addResourceBundle(language, "vehicleVisitDetailWorkspace", Object.fromEntries(Object.entries(labels).map(([key, values]) => [key, values[index]])), true, true);
}
