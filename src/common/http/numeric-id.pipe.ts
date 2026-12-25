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
