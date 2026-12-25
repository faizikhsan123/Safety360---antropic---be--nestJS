/** ConvertEmptyStringsToNull + TrimStrings for a query string (the global interceptor handles the body only). */
export function normalizeQuery(value: unknown): unknown {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed === '' ? null : trimmed;
  }
  if (Array.isArray(value)) return value.map(normalizeQuery);
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, normalizeQuery(v)]));
  }
  return value;
}

/** Positive bigint ids out of the string list of a validated `filter[x]=1,2` (PHP `array_map('intval')`; malformed ones are dropped). */
export const bigIds = (values: readonly string[] | undefined): bigint[] =>
  (values ?? [])
    .filter((v) => /^\d{1,18}$/.test(v))
    .map(BigInt)
    .filter((v) => v > 0n);

/** PHP `filter_var($v, FILTER_VALIDATE_BOOLEAN)` of a list of filter values (spatie hands a callback the raw string or an array). */
export const truthy = (values: readonly string[] | undefined): boolean => {
  if (!values || values.length === 0) return false;
  if (values.length > 1) return false; // an array is not a valid boolean
  return ['1', 'true', 'on', 'yes'].includes(values[0].toLowerCase());
};
