import { Injectable, NotFoundException, PipeTransform } from '@nestjs/common';

/** Laravel `->where('period', '[0-9]{4}-[0-9]{2}')`: another shape never matches the route, so the answer is the generic route 404. */
@Injectable()
export class PeriodPipe implements PipeTransform<string, string> {
  transform(value: string): string {
    if (!/^[0-9]{4}-[0-9]{2}$/.test(value)) throw new NotFoundException('Cannot PUT');
    return value;
  }
}
