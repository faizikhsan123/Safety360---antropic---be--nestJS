import { HttpException } from '@nestjs/common';
import { SafetyStatisticsService, CHART_TYPES } from '../../incidents/safety-statistics.service';
import { WorkInspectionsService } from '../../inspections/work-inspections.service';
import { regex, validate } from '../../common/validation/rules';
import { keyedArray } from '../../ppe/ppe.rules';
import { validationException } from '../../common/validation/validation-factory';
import { SHARED_EQUIPMENT_RESULTS } from '../../master/master-options';
import { PpeCardService } from '../../ppe/ppe-card.service';
import { PpeInspectionRequests } from '../../ppe/ppe-inspection.request';
import { PpeInspectionService } from '../../ppe/ppe-inspection.service';
import { inventoryQuery } from '../../ppe/ppe-inventory.request';
import { PpeStockService } from '../../ppe/ppe-stock.service';
import { RESULT_LABELS } from '../../ppe/ppe.constants';
import { PrismaService } from '../../prisma/prisma.service';
import { SharedEquipmentSubmissionsService } from '../../shared-equipment/shared-equipment-submissions.service';
import { SharedEquipmentService } from '../../shared-equipment/shared-equipment.service';
import { SocialHrService } from '../../social-hr/social-hr.service';
import { TbmService } from '../../tbm/tbm.service';
import { TechAnalyticsService } from '../../tech-activities/tech-analytics.service';
import { TechReportsService } from '../../tech-activities/tech-reports.service';
import { ToolCardService } from '../../tools/tool-card.service';
import { ToolInspectionService } from '../../tools/tool-inspection.service';
import { ToolStockService } from '../../tools/tool-stock.service';
import { toolQuery } from '../../tools/tool-stock.request';
import { TrainingReportsService } from '../../training/training-reports.service';
import { TrainingRequirementsService } from '../../training/training-requirements.service';
import { LEGEND } from '../../training/training-requirement.logic';
import { normalizeQuery } from '../../training/normalize-query';
import { dayMonth, dmy, dmyHm, numberFormat, str, ucfirst, type Cell } from '../export-cells';
import type { ExportBuilder, ExportContext, ExportSource, Json } from '../export-types';
import { at, listSource, service } from './list-support';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const monthYear = (period: string): string => `${MONTHS[Number(period.slice(5, 7)) - 1]} ${period.slice(0, 4)}`;

/** A table that is already in memory (a report page): the count is the number of rows. */
function table(headings: string[], rows: Cell[][], extra: Partial<ExportSource> = {}): ExportSource {
  return { headings, count: rows.length, rows, ...extra };
}

const unprocessable = (message: string): HttpException => new HttpException({ message }, 422);
const filterOf = (query: Record<string, unknown>): Record<string, unknown> =>
  query.filter !== null && typeof query.filter === 'object' && !Array.isArray(query.filter)
    ? (query.filter as Record<string, unknown>)
    : {};
const two = (n: number | null | undefined): Cell => (n === null || n === undefined ? null : n.toFixed(2));
const rows = (value: unknown): Json[] => (Array.isArray(value) ? (value as Json[]) : []);
const text = (value: unknown): string => str(value);

// ------------------------------------------------------------------------------------------------ training

/** The group title row above the training columns (K135): the title sits in the first column of its group. */
function groupRow(trainings: Json[], leading: number): Cell[] {
  const row: Cell[] = Array<Cell>(leading).fill(null);
  row[0] = 'Group';
  let previous: unknown = null;
  for (const t of trainings) {
    row.push(t.group === previous ? null : (t.group as string));
    previous = t.group;
  }
  return row;
}
const columnTitle = (t: Json): string => `${text(t.code)} ${text(t.name)}`.trim();
const trainingsOf = (groups: unknown): Json[] => rows(groups).flatMap((g) => rows(g.trainings));

const trainingStatus: ExportBuilder = async (ctx) => {
  const reports = service(ctx, TrainingReportsService);
  const data = await reports.statusMatrix(ctx.user, await reports.options(ctx.query));
  const trainings = trainingsOf(data.groups);
  const headings = ['No', 'Name', 'UID', 'Area', 'Induction date', 'Position', ...trainings.map(columnTitle)];
  const out: Cell[][] = [groupRow(trainings, 6)];
  rows(data.rows).forEach((row, i) => {
    const w = row.worker as Json;
    const cells = (row.cells ?? {}) as Record<string, Json | undefined>;
    out.push([
      i + 1,
      text(w.name),
      text(w.uid),
      (at(w, 'area.code') as string | null) ?? null,
      dmy(w.induction_date),
      (at(w, 'position.name') as string | null) ?? null,
      ...trainings.map((t) => {
        const cell = cells[String(t.id)];
        return cell ? `${dmy(cell.date) ?? ''} ${ucfirst(text(cell.validity))}` : null;
      }),
    ]);
  });
  return table(headings, out);
};

const trainingCompliance: ExportBuilder = async (ctx) => {
  const reports = service(ctx, TrainingReportsService);
  const data = await reports.compliance(ctx.user, await reports.options(ctx.query));
  const trainings = trainingsOf(data.groups);
  const pct = (p: unknown): Cell => (typeof p === 'number' ? `${numberFormat(p, 1)}%` : null);
  const headings = ['No', 'Name', 'UID', 'Area', 'Position', 'Required', 'Fulfilled', '%', ...trainings.map(columnTitle)];
  const out: Cell[][] = [groupRow(trainings, 8)];
  rows(data.rows).forEach((row, i) => {
    const w = row.worker as Json;
    const cells = (row.cells ?? {}) as Record<string, number | undefined>;
    out.push([
      i + 1,
      text(w.name),
      text(w.uid),
      (at(w, 'area.code') as string | null) ?? null,
      (at(w, 'position.name') as string | null) ?? null,
      row.required as number,
      row.fulfilled as number,
      pct(row.percent),
      ...trainings.map((t) => cells[String(t.id)] ?? null),
    ]);
  });
  const blank = Array<Cell>(trainings.length).fill(null);
  for (const total of rows(data.totals)) {
    out.push([
      null,
      `Total ${text(at(total, 'area.name'))}`,
      null,
      (at(total, 'area.code') as string | null) ?? null,
      null,
      total.required as number,
      total.fulfilled as number,
      pct(total.percent),
      ...blank,
    ]);
  }
  const overall = data.overall as Json;
  out.push([null, 'Overall', null, null, null, overall.required as number, overall.fulfilled as number, pct(overall.percent), ...blank]);
  return table(headings, out);
};

const trainingByTraining: ExportBuilder = async (ctx) => {
  const reports = service(ctx, TrainingReportsService);
  const options = await reports.options(ctx.query);
  const trainingId = filterOf(normalizeQuery(ctx.query) as Record<string, unknown>).training_id;
  if (trainingId === null || trainingId === undefined) throw validationException({ 'filter.training_id': ['Choose a training.'] });
  const exists = await service(ctx, PrismaService).db.trainings.count({ where: { id: BigInt(Number(options.training_id)) } });
  if (exists === 0) throw validationException({ 'filter.training_id': ['The selected filter.training_id is invalid.'] });
  const data = await reports.byTraining(ctx.user, Number(options.training_id), options);
  const headings = ['No', 'Name', 'UID', 'Area', 'Position', 'Required', 'Code', 'Last date', 'Expiry date', 'Validity', 'Scheduled date'];
  const out = rows(data.rows).map((row, i): Cell[] => {
    const w = row.worker as Json;
    return [
      i + 1,
      text(w.name),
      text(w.uid),
      (at(w, 'area.code') as string | null) ?? null,
      (at(w, 'position.name') as string | null) ?? null,
      row.required ? 'Yes' : 'No',
      row.code as number | null,
      dmy(row.last_date),
      dmy(row.expiry_date),
      row.validity ? ucfirst(text(row.validity)) : null,
      dmy(row.scheduled_date),
    ];
  });
  return table(headings, out);
};

const trainingRequirements: ExportBuilder = async (ctx) => {
  const matrix = await service(ctx, TrainingRequirementsService).matrix();
  const required = new Set(rows(matrix.cells).map((c) => `${str(c.training_id)}:${str(c.position_id)}`));
  const positions = rows(matrix.positions);
  const headings = ['Group', 'Code', 'Training', ...positions.map((p) => text(p.name))];
  const out: Cell[][] = rows(matrix.trainings).map((t) => [
    text(t.group),
    (t.code as string | null) ?? null,
    text(t.name),
    ...positions.map((p) => (required.has(`${str(t.id)}:${str(p.id)}`) ? 'M' : '-')),
  ]);
  out.push([null, null, `M = ${LEGEND.M}, - = ${LEGEND['-']}`]);
  return table(headings, out);
};

// ------------------------------------------------------------------------------------------------ tech

const pmiCoverage: ExportBuilder = async (ctx) => {
  const data = await service(ctx, TechReportsService).pmiCoverage(ctx.user, ctx.query);
  const months = Array.from({ length: 12 }, (_v, i) => `${String(data.year).padStart(4, '0')}-${String(i + 1).padStart(2, '0')}`);
  return table(
    ['Tag', ...months],
    data.equipment.map((e) => [e.tag, ...e.counts]),
  );
};

const technicalAnalytics: ExportBuilder = async (ctx) => {
  const options = await service(ctx, TechReportsService).options(ctx.query);
  const data = await service(ctx, TechAnalyticsService).exportTable(ctx.user, options);
  // the PDF header names the canonical filters even when the caller used the period / area aliases
  return table(data.header, data.rows, { filter: { period: options.period, area_id: options.area_id } });
};

// ------------------------------------------------------------------------------------------------ PPE

const ppeStock: ExportBuilder = async (ctx) => {
  const { filters } = await inventoryQuery(ctx.query);
  const db = service(ctx, PrismaService).db;
  const stock = service(ctx, PpeStockService);
  if (ctx.entity === 'ppe-stock') {
    const data = await stock.rows(db, ctx.user, filters, { limit: ctx.max + 1, offset: 0 });
    return table(
      ['Category', 'PPE type', 'Size', 'Unit', 'In', 'Out', 'Qty', 'Minimum', 'Status'],
      data.map((r) => [r.category, r.name, r.size, r.unit, r.received, r.issued, r.balance, r.minimum, r.status]),
    );
  }
  const data = await stock.ledgerRows(db, ctx.user, filters, { limit: ctx.max + 1, offset: 0 });
  return table(
    ['Date', 'Type', 'Area', 'PPE type', 'Size', 'Qty', 'Name / PIC', 'Reason', 'Notes'],
    data.map((r) => [dmy(r.date), r.type, r.area, r.name, r.size, r.qty, r.who, r.reference, r.note]),
  );
};

/** The worker of a card export: 422 without `filter[worker_id]`, 404 outside the user's areas, 422 when it is not of the chosen area. */
async function cardWorker(
  ctx: ExportContext,
  what: 'PPE' | 'tool',
  card: (userId: ExportContext['user'], id: number) => Promise<Json>,
): Promise<{ card: Json; filter: Record<string, unknown> }> {
  const query = normalizeQuery(ctx.query) as Record<string, unknown>;
  await validate(query, {
    filter: ['sometimes', keyedArray],
    'filter.area_id': ['nullable', 'integer', 'min:1'],
    'filter.worker_id': ['nullable', 'integer', 'min:1'],
  });
  const filter = { ...filterOf(query) };
  if (filter.worker_id === undefined || filter.worker_id === null) throw unprocessable(`Choose a worker for the ${what} card.`);
  const found = await card(ctx.user, Number(filter.worker_id)); // 404 for a worker of another area
  const areaId = Number(at(found, 'worker.area_id'));
  if (filter.area_id !== undefined && filter.area_id !== null && Number(filter.area_id) !== areaId) {
    throw unprocessable('The worker does not belong to the selected area.');
  }
  filter.area_id = areaId;
  return { card: found, filter };
}

const distribution =
  (kind: 'ppe' | 'tool'): ExportBuilder =>
  (ctx) => {
    const ppe = kind === 'ppe';
    const cards = ppe ? service(ctx, PpeCardService) : service(ctx, ToolCardService);
    const received = ppe ? 'items_received' : 'tools_received';
    return listSource(
      ctx,
      (query) => cards.distribution(ctx.user, query, ctx.path),
      ppe
        ? [
            'UID',
            'Worker',
            'Area',
            'Position',
            'Status',
            'Items received',
            'Distributions',
            'Quantity received',
            'Last received',
            'Not applicable',
          ]
        : ['UID', 'Worker', 'Area', 'Position', 'Status', 'Tools received', 'Distributions', 'Quantity received', 'Last received'],
      (w) => [
        text(w.uid),
        text(w.name),
        (at(w, 'area.name') as string | null) ?? null,
        (at(w, 'position.name') as string | null) ?? null,
        w.deleted_at ? 'Archived' : text(w.status),
        w[received] as number,
        w.distributions as number,
        w.quantity_received as number,
        dmy(w.last_received) ?? '',
        ...(ppe ? [w.not_applicable as number] : []),
      ],
    );
  };

const ppeCard: ExportBuilder = async (ctx) => {
  const cards = service(ctx, PpeCardService);
  const { card, filter } = await cardWorker(ctx, 'PPE', (user, id) => cards.card(user, id));
  const worker = card.worker as Json;
  const out: Cell[][] = [];
  for (const row of rows(card.items)) {
    const history: (Json | null)[] = rows(row.history).length > 0 ? rows(row.history) : [null];
    for (const h of history) {
      out.push([
        text(worker.uid),
        text(worker.name),
        text(at(worker, 'area.name')),
        text(at(row, 'category.name')),
        text(at(row, 'item.name')),
        h ? (dmy(h.date) ?? '') : '',
        h ? text(h.size) : '',
        h ? (h.qty as number) : '',
        h ? text(h.reason) : '',
        h ? text(h.note) : '',
        text(at(row, 'not_applicable.reason')),
      ]);
    }
  }
  return table(
    ['UID', 'Worker', 'Area', 'Category', 'PPE type', 'Received date', 'Size', 'Quantity', 'Reason', 'Notes', 'Not applicable reason'],
    out,
    { filter },
  );
};

const ppeInspections: ExportBuilder = async (ctx) => {
  const requests = service(ctx, PpeInspectionRequests);
  const inspections = service(ctx, PpeInspectionService);
  const { filters } = await requests.filters(ctx.query);
  const limit = ctx.max + 1;
  if (ctx.entity === 'ppe-inspections') {
    const page = await inspections.list(ctx.user, filters, 1, limit);
    return table(
      ['Month', 'Area', 'Date', 'Inspector', 'Workers', 'Unfit', 'Needs follow-up', 'Empty cells', 'Status'],
      page.data.map((i) => [
        text(i.period),
        text(at(i, 'area.name')),
        dmy(i.date),
        (at(i, 'inspector.name') as string | null) ?? null,
        i.workers_count as number,
        i.unfit_count as number,
        i.follow_up_count as number,
        i.empty_count as number,
        text(i.status),
      ]),
    );
  }
  const page = await inspections.search(ctx.user, filters, 1, limit);
  const labels = RESULT_LABELS as Record<string, string>;
  return table(
    ['Month', 'Worker', 'UID', 'PPE type', 'Result', 'Good', 'Filled', 'Total criteria', 'Notes', 'Status'],
    page.data.map((r) => [
      text(r.period),
      text(r.worker),
      text(r.uid),
      text(r.type_name),
      labels[text(r.worst)] ?? 'Not filled',
      r.good as number,
      r.filled as number,
      r.total as number,
      (r.notes as string | null) ?? null,
      text(r.status),
    ]),
  );
};

// ------------------------------------------------------------------------------------------------ tools

const toolStock: ExportBuilder = async (ctx) => {
  const { filters } = await toolQuery(ctx.query);
  const db = service(ctx, PrismaService).db;
  const stock = service(ctx, ToolStockService);
  if (ctx.entity === 'tool-stock') {
    const data = await stock.rows(db, ctx.user, filters, { limit: ctx.max + 1, offset: 0 });
    return table(
      ['Category', 'Tool', 'Code', 'Unit', 'In', 'Out', 'Qty', 'Minimum', 'Status'],
      data.map((r) => [
        text(r.category),
        text(r.name),
        (r.code as string | null) ?? null,
        text(r.unit),
        r.received as number,
        r.issued as number,
        r.balance as number,
        r.minimum as number,
        text(r.status),
      ]),
    );
  }
  const data = await stock.ledgerRows(db, ctx.user, filters, { limit: ctx.max + 1, offset: 0 });
  return table(
    ['Date', 'Type', 'Area', 'Tool', 'Qty', 'Name / PIC', 'Reason', 'Notes'],
    data.map((r) => [
      dmy(r.date),
      text(r.type),
      text(r.area),
      text(r.name),
      r.qty as number,
      (r.who as string | null) ?? null,
      (r.reference as string | null) ?? null,
      (r.note as string | null) ?? null,
    ]),
  );
};

const toolCard: ExportBuilder = async (ctx) => {
  const cards = service(ctx, ToolCardService);
  const { card, filter } = await cardWorker(ctx, 'tool', (user, id) => cards.card(user, id));
  const worker = card.worker as Json;
  const out: Cell[][] = [];
  for (const row of rows(card.items)) {
    const history: (Json | null)[] = rows(row.history).length > 0 ? rows(row.history) : [null];
    for (const h of history) {
      out.push([
        text(worker.uid),
        text(worker.name),
        text(at(worker, 'area.name')),
        text(at(row, 'category.name')),
        text(at(row, 'tool.name')),
        h ? (dmy(h.date) ?? '') : '',
        h ? (h.qty as number) : '',
        h ? text(h.reason) : '',
        h ? text(h.note) : '',
      ]);
    }
  }
  return table(['UID', 'Worker', 'Area', 'Category', 'Tool', 'Received date', 'Quantity', 'Reason', 'Notes'], out, { filter });
};

const toolInspections: ExportBuilder = (ctx) => {
  const inspections = service(ctx, ToolInspectionService);
  return listSource(
    ctx,
    (query) => inspections.index(ctx.user, query, ctx.path),
    [
      'Area',
      'UID',
      'Worker',
      'Template',
      'Period',
      'Status',
      'Inspected on',
      'Inspected by',
      'Submitted at',
      'Submitted by',
      'Available',
      'Not available',
      'Broken',
      'Total',
      'Note',
    ],
    (i) => [
      (at(i, 'area.code') as string | null) ?? null,
      (at(i, 'worker.uid') as string | null) ?? null,
      (at(i, 'worker.name') as string | null) ?? null,
      (at(i, 'template.name') as string | null) ?? null,
      text(i.period),
      text(i.status_label),
      dmy(i.inspected_on),
      (at(i, 'inspected_by.name') as string | null) ?? null,
      dmyHm(i.submitted_at),
      (at(i, 'submitted_by.name') as string | null) ?? null,
      at(i, 'counts.available') as number,
      at(i, 'counts.not_available') as number,
      at(i, 'counts.broken') as number,
      at(i, 'counts.total') as number,
      (i.note as string | null) ?? null,
    ],
  );
};

/** `tool-inspection?filter[id]` / `?id=`: one inspection laid out like the Excel form (header block, table, summary). */
const toolInspectionForm: ExportBuilder = async (ctx) => {
  const query = normalizeQuery(ctx.query) as Record<string, unknown>;
  await validate(query, { id: ['required', 'integer', 'min:1'] }, { 'id.required': 'Choose an inspection.' });
  const id = Number(query.id);
  const detail = await service(ctx, ToolInspectionService).detail(ctx.user, id);
  const inspectedOn = dmy(detail.inspected_on);
  const inspector = (at(detail, 'inspected_by.name') as string | null) ?? null;
  const formRows: Cell[][] = rows(detail.rows).map((row, n) => [
    n + 1,
    text(row.item_name),
    row.quantity as number,
    text(row.result_label),
    inspectedOn,
    inspector,
    (row.remarks as string | null) ?? null,
    (row.follow_up as string | null) ?? null,
  ]);
  const counts = (detail.counts ?? {}) as Record<string, number>;
  const title = 'Monthly hand tools inspection';
  const header: [string, string][] = [
    ['Company', 'PT Vando Teknik Solusi'],
    ['Period', text(detail.period_label)],
    ['Location', text(at(detail, 'area.name'))],
    ['Worker', `${text(at(detail, 'worker.name'))} (${text(at(detail, 'worker.uid'))})`],
    ['Template', text(at(detail, 'template.name'))],
    ['Status', text(detail.status_label)],
  ];
  const headings = ['No', 'Tool', 'Quantity', 'Condition', 'Inspection date', 'Inspected by', 'Remarks', 'Follow-up'];
  const summary: [string, number][] = [
    ['Available', counts.available ?? 0],
    ['Not available', counts.not_available ?? 0],
    ['Broken', counts.broken ?? 0],
  ];
  const sheet: Cell[][] = [...header, [], headings, ...formRows, [], ...summary] as Cell[][];
  return {
    headings: ['Form', title],
    count: formRows.length,
    rows: sheet,
    stem: `tool-inspection-${id}`,
    pdfView: {
      title,
      area: header[2][1],
      filters: header.map(([label, value]) => `${label}: ${value.length > 120 ? `${value.slice(0, 120).trimEnd()}...` : value}`),
      headings,
      rows: [...formRows, ...summary.map(([label, n]): Cell[] => ['', label, n, '', '', '', '', ''])],
      count: formRows.length,
    },
  };
};

// ------------------------------------------------------------------------------------------------ inspections, incidents, TBM, social

const inspectionDetail: ExportBuilder = async (ctx) => {
  const query = normalizeQuery(ctx.query) as Record<string, unknown>;
  await validate(query, { 'filter.inspection_id': ['nullable', 'integer', 'min:1'] });
  const id = filterOf(query).inspection_id;
  if (id === undefined || id === null) throw unprocessable('Choose an inspection.');
  const d = await service(ctx, WorkInspectionsService).detail(ctx.user, Number(id));
  const out = rows(d.answers).map((a): Cell[] => [
    d.number ? text(d.number) : 'Draft',
    dmy(d.date),
    text(d.area),
    (d.location as string | null) ?? null,
    (d.job_description as string | null) ?? null,
    d.worker_count as number,
    (d.inspector as string | null) ?? null,
    text(a.group),
    text(a.text),
    a.answer === 'NA' ? 'N/A' : ((a.answer as string | null) ?? null),
    (a.note as string | null) ?? null,
    Array.isArray(a.photos) ? a.photos.length : 0,
  ]);
  return table(
    ['No.', 'Date', 'Area', 'Location', 'Job', 'Workers', 'Inspector', 'Group', 'Checklist item', 'Answer', 'Note', 'Photos'],
    out,
  );
};

const safetyStatistics: ExportBuilder = async (ctx) => {
  const statistics = service(ctx, SafetyStatisticsService);
  const filters = await statistics.filters(ctx.query);
  const { report, typeCounts } = await statistics.reportWithTypeCounts(ctx.user, filters);
  const months = rows(report.months);
  const selected = report.selected as Json;
  const chartHeadings = Object.values(CHART_TYPES).map((t) => t[0]);
  const keys = Object.keys(CHART_TYPES);

  // PDF title names the range ("Monthly statistics: Aug 2026 to Oct 2026")
  let range: string | null = null;
  const start = filters.start_date ? filters.start_date.slice(0, 7) : (filters.period ?? null);
  if (start) {
    const end = filters.start_date ? (filters.end_date ?? filters.start_date).slice(0, 7) : start;
    range = monthYear(start) === monthYear(end) ? monthYear(start) : `${monthYear(start)} to ${monthYear(end)}`;
  }
  const title = range ? `Monthly statistics: ${range}` : 'Monthly statistics';

  if (filters.start_date) {
    const periods = months.length > 1 ? [selected, ...months] : [selected];
    const out = periods.map((row, index): Cell[] => [
      text(row.start_date),
      text(row.end_date),
      row.manpower as number,
      (row.plan as number | null) ?? null,
      (row.utilization_pct as number | null) ?? null,
      (row.man_hours as number | null) ?? null,
      row.partial_month ? 'Whole months required' : (row.missing_areas as number),
      row.incidents as number,
      row.accidents as number,
      row.lost_workdays as number,
      two(row.fr as number | null),
      two(row.sr as number | null),
      // Year to date belongs to the selected period (first row) only.
      ...(index === 0
        ? [
            (row.ytd_hours as number | null) ?? null,
            row.ytd_incident_count as number,
            two(row.ytd_fr as number | null),
            two(row.ytd_sr as number | null),
          ]
        : [null, null, null, null]),
      ...keys.map((key) => (index === 0 ? typeCounts.range[key] : (typeCounts.months[text(row.period)]?.[key] ?? 0))),
    ]);
    return table(
      [
        'Start date',
        'End date',
        'Manpower',
        'Plan',
        'Utilization (%)',
        'Total work man-hours',
        'Hours coverage / missing entries',
        'Incidents',
        'Accidents',
        'Lost workdays',
        'FR',
        'SR',
        'YTD man-hours',
        'YTD incidents',
        'YTD FR',
        'YTD SR',
        ...chartHeadings,
      ],
      out,
      { title },
    );
  }
  const out = months.map((row): Cell[] => [
    text(row.period),
    row.manpower as number,
    (row.plan as number | null) ?? null,
    (row.utilization_pct as number | null) ?? null,
    (row.man_hours as number | null) ?? null,
    row.cumulative as number,
    row.missing_areas as number,
    row.incidents as number,
    row.accidents as number,
    row.lost_workdays as number,
    two(row.fr as number | null),
    two(row.sr as number | null),
  ]);
  return table(
    [
      'Month',
      'Manpower',
      'Plan',
      'Utilization (%)',
      'Total work man-hours',
      'YTD man-hours',
      'Areas with missing hours',
      'Incidents',
      'Accidents',
      'Lost workdays',
      'FR',
      'SR',
    ],
    out,
    { title },
  );
};

const tbmRecap: ExportBuilder = async (ctx) => {
  const query = normalizeQuery(ctx.query) as Record<string, unknown>;
  await validate(
    query,
    {
      filter: ['required', keyedArray],
      'filter.area_id': ['required', 'integer', 'min:1'],
      'filter.month': ['required', regex(/^20[0-9]{2}-(0[1-9]|1[0-2])$/)],
    },
    {
      'filter.area_id.required': 'Choose an area.',
      'filter.month.required': 'Choose a month.',
      'filter.required': 'Choose an area and a month.',
    },
  );
  const filter = filterOf(query);
  const recap = await service(ctx, TbmService).recap(ctx.user, { area_id: String(filter.area_id), month: String(filter.month) });
  const matrix = recap.matrix as Json;
  const headings = ['Worker', ...rows(matrix.sessions).map((s) => dayMonth(s.date)), 'Attended', 'Attendance %'];
  const out = rows(matrix.workers).map((w): Cell[] => [
    text(w.name),
    ...(w.marks as boolean[]).map((m) => (m ? 'X' : '')),
    w.attended as number,
    `${text(w.percent)}%`,
  ]);
  return table(headings, out, { filter: { area_id: filter.area_id, month: filter.month } });
};

const socialHr: ExportBuilder = async (ctx) => {
  const report = await service(ctx, SocialHrService).report(ctx.user, ctx.query, true);
  const contract = report.contract as Json;
  const period = text(report.period);
  const label = ctx.entity === 'local-hiring' ? 'Local hiring' : 'SAP data';
  // the PDF header names the contract, area and month (the title adds the contract and month)
  const title = `${label}: ${text(contract.number)} · ${monthYear(period)}`.replace(/^[ :·]+|[ :·]+$/g, '');
  const filter = { contract: contract.number, area_id: at(contract, 'area.id'), period };

  if (ctx.entity === 'local-hiring') {
    const hiring = report.local_hiring as Json;
    const line = (r: Json, name: string): Cell[] => [
      name,
      r.plan as number,
      r.ring_1 as number,
      r.ring_2 as number,
      r.ring_3 as number,
      r.ring_4 as number,
      r.expat as number,
      r.total as number,
      r.female as number,
      r.male as number,
    ];
    const pct = (v: unknown): Cell => (v === null || v === undefined ? '' : `${str(v)}%`);
    const p = hiring.percent_row as Json;
    const out: Cell[][] = rows(hiring.groups).map((g) => line(g, text(g.group)));
    out.push(line(hiring.total as Json, 'Total'));
    out.push([
      'Progress Percentage',
      pct(p.plan),
      pct(p.ring_1),
      pct(p.ring_2),
      pct(p.ring_3),
      pct(p.ring_4),
      pct(p.expat),
      pct(p.total),
      pct(p.female),
      pct(p.male),
    ]);
    return table(['Position', 'Plan', 'R1', 'R2', 'R3', 'R4', 'Expat', 'Total', 'Female', 'Male'], out, { title, filter });
  }
  const sap = report.sap as Json;
  const entries = rows(sap.entries);
  const out: Cell[][] = entries.map((e) => [
    text(at(e, 'worker.name')),
    text(e.sap_position),
    e.frm_verification as number,
    e.hse_meetings as number,
    e.hse_inspections as number,
    (e.hse_observations as number | null) ?? 'N/A',
  ]);
  const held = entries.map((e) => e.sap_position);
  for (const position of ['Superintendent', 'Vice President']) {
    if (!held.includes(position)) out.push(['-', position, 'N/A', 'N/A', 'N/A', 'N/A']);
  }
  const t = sap.totals as Json;
  out.push(['Total achieved', '', t.frm_verification as number, t.hse_meetings as number, t.hse_inspections as number, '']);
  return table(['Name', 'Position', 'FRM', 'Meetings', 'Inspections', 'Observations'], out, { title, filter });
};

// ------------------------------------------------------------------------------------------------ shared equipment

const sharedEquipmentChecks: ExportBuilder = async (ctx) => {
  const units = service(ctx, SharedEquipmentService);
  const filters = await units.viewFilters(ctx.query);
  const view = await units.checks(ctx.user, filters, ctx.max + 1);
  const submissions = new Map(rows(view.meta.submissions).map((s) => [Number(s.area_id), s]));
  const labels = SHARED_EQUIPMENT_RESULTS as Record<string, string>;
  const out = view.data.map((row): Cell[] => {
    const month = submissions.get(Number(at(row, 'area.id')));
    const submitted = month !== undefined && month.status === 'submitted';
    const check = row.check as Json | null;
    return [
      text(at(row, 'area.code')),
      text(at(row, 'category.name')),
      text(row.name),
      text(row.code),
      filters.period,
      check === null ? 'Not checked' : (labels[text(check.result)] ?? text(check.result)),
      (check?.note as string | null | undefined) ?? null,
      check === null ? null : dmy(check.checked_on),
      submitted ? 'Submitted' : 'Draft',
      submitted ? dmyHm(month.submitted_at) : null,
    ];
  });
  return table(['Area', 'Category', 'Name', 'Code', 'Period', 'Result', 'Note', 'Checked on', 'Month status', 'Submitted at'], out, {
    filter: { ...filterOf(ctx.query), area_id: filters.area_id, category_id: filters.category_id, period: filters.period },
  });
};

const sharedEquipmentSubmissions: ExportBuilder = (ctx) => {
  const submissions = service(ctx, SharedEquipmentSubmissionsService);
  return listSource(
    ctx,
    (query) => submissions.index(ctx.user, query, ctx.path),
    ['Area', 'Period', 'Status', 'Submitted at', 'Submitted by', 'Available', 'Not available', 'Broken', 'Total', 'Note'],
    (s) => [
      (at(s, 'area.code') as string | null) ?? null,
      text(s.period),
      text(s.status_label),
      dmyHm(s.submitted_at),
      (at(s, 'submitted_by.name') as string | null) ?? null,
      (at(s, 'counts.available') as number | null) ?? 0,
      (at(s, 'counts.not_available') as number | null) ?? 0,
      (at(s, 'counts.broken') as number | null) ?? 0,
      (at(s, 'counts.total') as number | null) ?? 0,
      (s.note as string | null) ?? null,
    ],
  );
};

export const REPORT_BUILDERS: Record<string, ExportBuilder> = {
  'training-status': trainingStatus,
  'training-compliance': trainingCompliance,
  'training-by-training': trainingByTraining,
  'training-requirements': trainingRequirements,
  'pmi-coverage': pmiCoverage,
  'technical-analytics': technicalAnalytics,
  'ppe-stock': ppeStock,
  'ppe-ledger': ppeStock,
  'ppe-distribution': distribution('ppe'),
  'ppe-card': ppeCard,
  'ppe-inspections': ppeInspections,
  'ppe-inspection-results': ppeInspections,
  'inspection-detail': inspectionDetail,
  'safety-statistics': safetyStatistics,
  'shared-equipment': sharedEquipmentChecks,
  'shared-equipment-submissions': sharedEquipmentSubmissions,
  'tool-stock': toolStock,
  'tool-ledger': toolStock,
  'tool-distribution': distribution('tool'),
  'tool-card': toolCard,
  'tool-inspections': toolInspections,
  'tool-inspection': toolInspectionForm,
  'tbm-recap': tbmRecap,
  'local-hiring': socialHr,
  'sap-entries': socialHr,
};
