import { toEnglishDigits } from "@/lib/formatters/numberFormat";
import { OMR_DECIMALS, roundMoney } from "@/lib/money";

type SettlementCalculation =
  | { status: "calculated"; discount: number; payment: number }
  | { status: "invalid_percentage" | "zero_discount" | "exceeds_balance" };

const BAISA_PER_RIAL = 10 ** OMR_DECIMALS;
const MILLI_PERCENT_PER_WHOLE = 100_000n;

export function calculateInsuranceSettlementPercentage(
  invoiceTotal: number,
  remaining: number,
  input: string,
): SettlementCalculation {
  const normalized = toEnglishDigits(input).trim().replace(/\s*[%٪]$/, "");
  if (!/^(?:\d{1,3}(?:\.\d{0,3})?|\.\d{1,3})$/.test(normalized)) return { status: "invalid_percentage" };
  const milliPercent = Math.round(Number(normalized) * 1000);
  if (milliPercent <= 0 || milliPercent >= Number(MILLI_PERCENT_PER_WHOLE)) return { status: "invalid_percentage" };

  const invoicedBaisa = Math.round(roundMoney(invoiceTotal) * BAISA_PER_RIAL);
  const remainingBaisa = Math.round(roundMoney(remaining) * BAISA_PER_RIAL);
  // Round a half baisa up, as PostgreSQL does for positive numeric amounts.
  const discountBaisa = Number((BigInt(invoicedBaisa) * BigInt(milliPercent) + MILLI_PERCENT_PER_WHOLE / 2n) / MILLI_PERCENT_PER_WHOLE);
  if (discountBaisa <= 0) return { status: "zero_discount" };
  if (discountBaisa >= remainingBaisa) return { status: "exceeds_balance" };

  return {
    status: "calculated",
    discount: discountBaisa / BAISA_PER_RIAL,
    payment: (remainingBaisa - discountBaisa) / BAISA_PER_RIAL,
  };
}
