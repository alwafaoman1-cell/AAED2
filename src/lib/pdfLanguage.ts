export type PdfDocumentLanguage = "ar" | "en";
/** Localize generated labels only; never translate stored names, notes or items. */
export const pdfLanguageLabel = (legacy: string, english: string, language?: PdfDocumentLanguage) =>
  language === "en" ? english : legacy;
export const pdfLanguageStyles = (language?: PdfDocumentLanguage) => language === "en" ? `
  html[lang="en"] body{direction:ltr;text-align:left}
  html[lang="en"] .section-title{border-right:0;border-left:3px solid currentColor;padding-right:0;padding-left:9px}
  html[lang="en"] thead th{text-align:left}
  html[lang="en"] .signature-area .sig,html[lang="en"] .brand-center,html[lang="en"] .claim-right,
  html[lang="en"] .bill-cell.bill-to,html[lang="en"] .items .desc{direction:ltr}
` : "";
