/** PHP `round($value, $places)` for the positive numbers the reports use (half away from zero). */
export function round(value: number, places: number): number {
  const factor = 10 ** places;
  return Math.round((value + Number.EPSILON) * factor) / factor;
}

/** `SafetyStatisticsService::rate`: events per 1,000,000 man-hours, null when the hours are missing or zero. */
export function rate(events: number, hours: number | null): number | null {
  return hours !== null && hours > 0 ? round((events / hours) * 1_000_000, 2) : null;
}
