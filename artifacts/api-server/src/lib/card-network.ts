/**
 * Infer a payment-card network only when the voucher value is shaped like a
 * card number. Seller identifiers and opaque voucher tokens otherwise fall
 * back to Other instead of being classified from an incidental digit.
 */
export function cardNetworkFromToken(token: unknown): string {
  const normalized = String(token ?? "").trim().replace(/[\s-]/g, "");
  if (!/^\d{12,19}$/.test(normalized)) return "Other";

  const firstTwo = Number(normalized.slice(0, 2));
  const firstFour = Number(normalized.slice(0, 4));

  if (/^4/.test(normalized)) return "Visa";
  if (/^(34|37)/.test(normalized)) return "Amex";
  if (/^35(2[89]|[3-8]\d)/.test(normalized)) return "JCB";
  if (/^(30[0-5]|3[689])/.test(normalized)) return "Diners Club";
  if ((firstTwo >= 51 && firstTwo <= 55) || (firstFour >= 2221 && firstFour <= 2720)) return "Mastercard";
  if (/^62/.test(normalized)) return "UnionPay";
  if (/^(6011|65|64[4-9])/.test(normalized)) return "Discover";
  if (/^(508|60|652[12])/.test(normalized)) return "RuPay";
  if (/^(50|5[6-9]|63|67)/.test(normalized)) return "Maestro";
  return "Other";
}