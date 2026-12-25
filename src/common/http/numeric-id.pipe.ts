import { Injectable, NotFoundException, PipeTransform } from '@nestjs/common';

/**
 * Laravel `->where(['id' => '[0-9]+'])`: a non-numeric id never matches the route, so the answer is the generic
 * `The route ... could not be found.` 404 (the filter turns a "Cannot ..." message into it). Ids beyond int4 (auth_user.id)
 * cannot exist either.
 */
@Injectable()
export class NumericIdPipe implements PipeTransform<string, number> {
  transform(value: string): number {
    if (!/^[0-9]+$/.test(value) || Number(value) > 2_147_483_647) throw new NotFoundException('Cannot GET');
    return Number(value);
  }
}

/** Largest value of a Postgres bigint column. */
export const MAX_BIGINT_ID = 9_223_372_036_854_775_807n;

/**
 * A client-supplied id as a bigint, or null when it is malformed or cannot exist (not an integer, < 1, beyond bigint).
 * Use it instead of `BigInt(x)`, which throws (-> 500) on "abc" / 1.5 and lets an out-of-range id reach Postgres (-> 500):
 * callers answer 404 / "no match" for null, like Laravel's `[0-9]+` route constraint.
 */
export function toBigIntId(value: unknown): bigint | null {
  let id: bigint;
  if (typeof value === 'bigint') id = value;
  else if (typeof value === 'number') {
    if (!Number.isSafeInteger(value)) return null;
    id = BigInt(value);
  } else if (typeof value === 'string' && /^\d{1,19}$/.test(value)) id = BigInt(value);
  else return null;
  return id >= 1n && id <= MAX_BIGINT_ID ? id : null;
}
