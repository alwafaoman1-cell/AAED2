/** Prefer recorded data over empty live projections without changing saved sources. */
export function mergeRecordedSnapshot(snapshot: Record<string, any> = {}, current: Record<string, any> = {}) {
  const result = { ...snapshot };
  for (const [key, value] of Object.entries(current || {})) {
    if (value != null && !(typeof value === "string" && value.trim() === "")) result[key] = value;
  }
  return result;
}

/** Display controlled values only. Free text remains the recorded value. */
export function visitRecordedValue(value: unknown, english: boolean): string | undefined {
  if (value == null || value === "") return undefined;
  const known: Record<string, string> = { "نصف": "Half", "ربع": "Quarter", "ثلاثة أرباع": "Three quarters", "ممتلئ": "Full", "فارغ": "Empty", "وصلت بواسطة رافعة": "Arrived by tow truck", "العميل أحضر المركبة": "Customer brought the vehicle", "سائق أحضر المركبة": "Driver brought the vehicle", "وصلت بالقيادة": "Driven in", "أبيض": "White", "أسود": "Black", "فضي": "Silver", "أزرق": "Blue", "أحمر": "Red", "رمادي": "Gray" };
  if (typeof value === "boolean") return english ? value ? "Yes" : "No" : value ? "نعم" : "لا";
  return english && typeof value === "string" ? known[value] ?? value : String(value);
}
