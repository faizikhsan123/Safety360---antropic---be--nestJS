export interface ObservationRates {
  total: number;
  compliant: number;
  unsafe: number;
  compliance_pct: number | null;
  unsafe_pct: number | null;
}

/** PHP `round($value, 1)`: half away from zero after PHP's 15-digit pre-rounding (so 83.25 -> 83.3 like PHP). */
export function round1(value: number): number {
  const scaled = Number((Math.abs(value) * 10).toPrecision(15));
  return (Math.sign(value) * Math.round(scaled)) / 10;
}

/**
 * `PpeObservationService::rates` (BR-07): every observation weighs the same (the denominator is the number of observations),
 * one decimal, null without observations (zero cases of some observations is 0, not null).
 */
export function rates(total: number, compliant: number, unsafe: number): ObservationRates {
  return {
    total,
    compliant,
    unsafe,
    compliance_pct: total > 0 ? round1((100 * compliant) / total) : null,
    unsafe_pct: total > 0 ? round1((100 * unsafe) / total) : null,
  };
}
