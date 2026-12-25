import { Injectable } from '@nestjs/common';
import { AUDIT_RELATIONS } from '../activity-log/audit-subjects';
import { AreaAccessService, type AreaUser } from '../areas/area-access.service';
import { toBigIntId } from '../common/http/numeric-id.pipe';
import { ROLE_OWNER } from '../auth/permissions';
import { PrismaService } from '../prisma/prisma.service';
import { columnsOf, WITH_TRASHED } from '../prisma/extensions/model-extension';
import { dmy, limitText, str } from './export-cells';

/** L3: at most this many ids of one relation filter are turned into names for the PDF header. */
export const MAX_FILTER_IDS = 20;

/**
 * The words of the PDF header (Laravel `ExportService::areaLabel / readableFilters / names`): the area the user sees, and the
 * request's `filter[...]` as readable text. Names go through the same visibility as the record's own GET (a viewer cannot read
 * the name of a worker outside their areas through the header); at most 20 ids per filter are looked up.
 */
@Injectable()
export class ExportLabelsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly areas: AreaAccessService,
  ) {}

  /** filter[area_id] names; otherwise a viewer's own areas; otherwise "All contracts". */
  async areaLabel(user: AreaUser, filters: Record<string, unknown>): Promise<string> {
    const ids = this.ids(filters.area_id);
    const owner = user.role === ROLE_OWNER;
    const allowed = await this.areas.areaIds(user);
    if (ids.length > 0) {
      const wanted = ids.flatMap((id) => toBigIntId(id) ?? []);
      const rows = await this.prisma.db.areas.findMany({
        where: { ...WITH_TRASHED, id: { in: owner ? wanted : wanted.filter((id) => allowed.includes(id)) } },
        select: { name: true },
        orderBy: { name: 'asc' },
      });
      if (rows.length > 0) return rows.map((r) => r.name).join(', ');
    }
    if (!owner && allowed.length < (await this.prisma.db.areas.count())) {
      const rows = await this.prisma.db.areas.findMany({
        where: { id: { in: allowed } },
        select: { name: true },
        orderBy: { name: 'asc' },
      });
      return rows.map((r) => r.name).join(', ');
    }
    return 'All contracts';
  }

  /** `filter[...]` as readable text, e.g. "Search: bayu", "Position: Technician", "Deleted data only". */
  async readableFilters(user: AreaUser, filters: Record<string, unknown>): Promise<string[]> {
    const out: string[] = [];
    for (const [key, value] of Object.entries(filters)) {
      if (value === null || value === undefined || value === '' || (Array.isArray(value) && value.length === 0)) continue;
      const text = Array.isArray(value)
        ? value
            .map((v) => str(v))
            .filter((v) => v !== '' && v !== '0')
            .join(',')
        : this.scalar(value)
          ? str(value)
          : '';
      if (text === '') continue;

      if (key === 'search') out.push(`Search: ${text}`);
      else if (key === 'trashed') out.push(text === 'only' ? 'Deleted data only' : 'Including deleted data');
      else if (key === 'status' && text === 'not_done') out.push('Status: Not done');
      else if (key.endsWith('_id')) out.push(`${this.label(key)}: ${await this.names(user, key, text)}`);
      else if (key.startsWith('is_')) out.push(`${this.label(key)}: ${this.truthy(text) ? 'Yes' : 'No'}`);
      else if (['period_from', 'period_to', 'date_from', 'date_to'].includes(key)) out.push(`${this.label(key)}: ${this.date(text)}`);
      else if (['include_inactive', 'required_only', 'overdue'].includes(key))
        out.push(`${this.label(key)}: ${this.truthy(text) ? 'Yes' : 'No'}`);
      else out.push(`${this.label(key)}: ${text}`);
    }
    return out.map((line) => limitText(line, 120));
  }

  private scalar = (v: unknown): boolean => typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean';

  /** PHP `filter_var($v, FILTER_VALIDATE_BOOLEAN)`. */
  private truthy = (v: string): boolean => ['1', 'true', 'on', 'yes'].includes(v.trim().toLowerCase());

  private label(key: string): string {
    const base = key.replace(/^is_|_id$/g, '');
    const text = base.replace(/_/g, ' ').replace(/ppe/gi, 'PPE');
    return text === '' ? text : text[0].toUpperCase() + text.slice(1);
  }

  private date(value: string): string {
    return dmy(value) ?? limitText(value, 30);
  }

  /** Ids of a relation filter -> names (one query); unknown / invisible ids stay as numbers. */
  private async names(user: AreaUser, key: string, text: string): Promise<string> {
    const ids = this.ids(text);
    const table =
      key === 'equipment_id' ? 'equipment' : Object.prototype.hasOwnProperty.call(AUDIT_RELATIONS, key) ? AUDIT_RELATIONS[key] : null;
    if (table === null || table === 'auth_user' || ids.length === 0) return text;
    const column = table === 'equipment' ? 'tag' : 'name';
    if (!columnsOf(table).includes(column)) return text;
    const scoped = columnsOf(table).includes('area_id') && table !== 'areas';
    const delegate = (this.prisma.db as unknown as Record<string, { findMany(a: unknown): Promise<Record<string, unknown>[]> }>)[table];
    const base = { ...WITH_TRASHED, id: { in: ids.flatMap((id) => toBigIntId(id) ?? []) } };
    const rows = await delegate.findMany({
      where: scoped ? await this.areas.scopedWhere(user, base) : base,
      select: { id: true, [column]: true },
    });
    const byId = new Map(rows.map((r) => [String(r.id), String(r[column])]));
    return ids.map((id) => byId.get(String(id)) ?? String(id)).join(', ');
  }

  /** Positive-integer ids from `1,2` or `[1, 2]`, unique, at most MAX_FILTER_IDS (PHP `ctype_digit` + `intval`). */
  ids(value: unknown): number[] {
    const parts = Array.isArray(value) ? value : str(value).split(',');
    const ids = parts
      .filter((v) => this.scalar(v) && /^\d+$/.test(str(v)))
      .map((v) => Number(v))
      .filter((n) => Number.isSafeInteger(n));
    return [...new Set(ids)].slice(0, MAX_FILTER_IDS);
  }
}
