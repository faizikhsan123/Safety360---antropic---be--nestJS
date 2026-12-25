/**
 * Laravel (Carbon) serializes dates as "2026-12-25T10:00:00.000000Z" (microseconds, UTC).
 * JS only has milliseconds, so the last three digits are always 000.
 */
export const toLaravelIso = (date: Date | null | undefined): string | null => (date ? date.toISOString().replace(/Z$/, '000Z') : null);
