import { Prisma } from '../generated/prisma/client';
import { TRAINING_GROUP } from '../master/master-options';
import type { PrismaService } from '../prisma/prisma.service';

/** One training of the catalog, as the training pages show it (`TrainingReportService::trainingInfo`). */
export interface CatalogTraining {
  id: number;
  code: string | null;
  name: string;
  group: string;
  sort_order: number;
  validity_months: number | null;
}

/** `Training::groupRankSql()`: the group column ranked in the TNA order (unknown / old groups last). Titles come from a constant. */
const rank = Prisma.raw(
  `case "group"${TRAINING_GROUP.map((title, i) => ` when '${title.replace(/'/g, "''")}' then ${i + 1}`).join('')} else 99 end`,
);

interface Raw {
  id: bigint;
  code: string | null;
  name: string;
  group: string;
  sort_order: number;
  validity_months: number | null;
}

/**
 * `Training::query()->catalogOrder()` (K134): not deleted, ordered by group (TNA order), sort_order, lower(name), id.
 * Optional `group` and `ids` filters; an empty `ids` list is an empty result.
 */
export async function catalogTrainings(
  prisma: PrismaService,
  options: { group?: string | null; ids?: readonly number[] } = {},
): Promise<CatalogTraining[]> {
  if (options.ids && options.ids.length === 0) return [];
  const filters = [
    Prisma.sql`"deleted_at" IS NULL`,
    ...(options.group ? [Prisma.sql`"group" = ${options.group}`] : []),
    ...(options.ids ? [Prisma.sql`"id" IN (${Prisma.join(options.ids.map((id) => BigInt(id)))})`] : []),
  ];
  const rows = await prisma.$queryRaw<Raw[]>`SELECT id, code, name, "group", sort_order, validity_months FROM trainings
    WHERE ${Prisma.join(filters, ' AND ')} ORDER BY ${rank}, sort_order, lower(name), id`;
  return rows.map((r) => ({
    id: Number(r.id),
    code: r.code,
    name: r.name,
    group: r.group,
    sort_order: Number(r.sort_order),
    validity_months: r.validity_months === null ? null : Number(r.validity_months),
  }));
}

/** `trainingInfo()` of the report service: the keys every training page repeats. */
export const trainingInfo = (t: CatalogTraining) => ({
  id: t.id,
  code: t.code,
  name: t.name,
  group: t.group,
  group_label: t.group,
  sort_order: t.sort_order,
  validity_months: t.validity_months,
});
