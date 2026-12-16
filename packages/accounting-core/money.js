/**
 * حساب من ۲۱ – هسته پول
 * Pure functions only; no DOM, storage, network, or UI dependencies.
 * All internal amounts are integer Toman.
 */
const DIGITS = Object.freeze({
  '۰':'0','۱':'1','۲':'2','۳':'3','۴':'4','۵':'5','۶':'6','۷':'7','۸':'8','۹':'9',
  '٠':'0','١':'1','٢':'2','٣':'3','٤':'4','٥':'5','٦':'6','٧':'7','٨':'8','٩':'9'
});
export function normalizeDigits(value) {
  return String(value ?? '').replace(/[۰-۹٠-٩]/g, ch => DIGITS[ch]);
}
export function parseToman(value) {
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value)) throw new TypeError('amount_must_be_safe_integer_toman');
    return value;
  }
  let text = normalizeDigits(value).trim();
  if (!text) throw new TypeError('amount_is_required');
  text = text.replace(/[٬,،\s]/g, '');
  if (!/^-?\d+$/.test(text)) throw new TypeError('invalid_toman_amount');
  const amount = Number(text);
  if (!Number.isSafeInteger(amount)) throw new RangeError('amount_out_of_safe_integer_range');
  return amount;
}
export function formatToman(value, options = {}) {
  const amount = parseToman(value);
  return new Intl.NumberFormat(options.locale || 'fa-IR', {
    maximumFractionDigits: 0, useGrouping: options.useGrouping !== false
  }).format(amount);
}
export function addToman(...values) {
  return values.reduce((sum, value) => {
    const next = sum + parseToman(value);
    if (!Number.isSafeInteger(next)) throw new RangeError('toman_sum_out_of_safe_integer_range');
    return next;
  }, 0);
}
export function subtractToman(left, right) {
  const result = parseToman(left) - parseToman(right);
  if (!Number.isSafeInteger(result)) throw new RangeError('toman_result_out_of_safe_integer_range');
  return result;
}
export function allocateProportionally(total, weights) {
  const amount = parseToman(total);
  if (!Array.isArray(weights) || weights.length === 0) throw new TypeError('weights_required');
  const normalized = weights.map(parseToman);
  if (normalized.some(weight => weight < 0)) throw new RangeError('negative_weight_not_allowed');
  const weightSum = normalized.reduce((sum, weight) => sum + BigInt(weight), 0n);
  if (weightSum <= 0n) throw new RangeError('positive_weight_sum_required');
  let allocated = 0n;
  const totalBig = BigInt(amount);
  return normalized.map((weight, index) => {
    if (index === normalized.length - 1) return Number(totalBig - allocated);
    const share = (totalBig * BigInt(weight)) / weightSum;
    allocated += share;
    const result = Number(share);
    if (!Number.isSafeInteger(result)) throw new RangeError('allocation_out_of_safe_integer_range');
    return result;
  });
}
