import { Injectable } from '@nestjs/common';
import type { AreaUser } from '../areas/area-access.service';
import type { PrismaService } from '../prisma/prisma.service';

/** A transaction client of the extended Prisma client. */
export type AttachableTx = Omit<PrismaService['db'], '$connect' | '$disconnect' | '$on' | '$transaction' | '$extends'>;

/**
 * One record type that accepts attachments (Laravel config `safety360.attachables`). A later milestone registers its parent
 * with `AttachableRegistry.register()` from its own module (or adds it to BUILT_IN below); nothing else changes.
 */
export interface Attachable {
  /** Frontend slug, `filter[attachable_type]` / `attachable_type`. */
  alias: string;
  /** Eloquent morph class stored in attachments.attachable_type (the Laravel rows keep working). */
  morphClass: string;
  /** Prisma delegate / table of the parent. */
  table: string;
  /** Permission module: `<module>.view` to see, `<module>.update` to add / edit / delete. */
  module: string;
  /** Storage folder below `{area}/{yyyy}/{mm}/`. */
  folder: string;
  /** Only photos (JPEG / PNG / WebP) are accepted (Laravel AttachmentStoreRequest, e.g. inspection answers). */
  imagesOnly?: boolean;
  /** The 422 message on `file` when `imagesOnly` refuses a document. */
  imagesOnlyMessage?: string;
  /** M12: the parent is shared master data without an area: only the Super Admin may add / change / remove its attachments (403). */
  superAdminWriteOnly?: boolean;
  /** Parent has area_id (AreaScoped): visibility goes through AreaAccessService. */
  areaScoped: boolean;
  /**
   * Visibility of a parent that has no `area_id` of its own (Laravel `scopeVisibleTo`, e.g. a training record follows its worker):
   * a Prisma `where` fragment AND-ed into the parent lookup (`{}` for the owner). Wins over `areaScoped`.
   */
  visibleWhere?(user: AreaUser): Promise<Record<string, unknown>> | Record<string, unknown>;
  /** Area id used for the storage folder when it is not the parent's own `area_id` (Laravel `attachmentAreaId`). */
  areaIdOf?(row: Record<string, unknown>): Promise<bigint | null> | bigint | null;
  /**
   * Laravel `canEditAttachments`: false => 422 "This record is read-only." Asked once before the write and ASKED AGAIN inside the
   * write transaction (`db` is then the transaction client), so a state change that committed in between is not missed.
   */
  canEdit?(row: Record<string, unknown>, db?: AttachableTx): boolean | Promise<boolean>;
  /**
   * Laravel `AttachmentService::mutate`: a write that shares a lock with its owner module (a PPE cell photo shares the inspection lock
   * with Complete / Reopen). Runs INSIDE the write transaction, before anything else is locked; it throws to refuse.
   */
  lockForWrite?(tx: AttachableTx, user: AreaUser, row: Record<string, unknown>): Promise<void>;
}

const model = (name: string) => `App\\Models\\${name}`;

/** Parents whose module exists in Nest today (master data). PPE, tools, training, inspections, incidents and TBM register theirs from their own module. */
const BUILT_IN: readonly Attachable[] = [
  { alias: 'equipment', morphClass: model('Equipment'), table: 'equipment', module: 'master', folder: 'equipment', areaScoped: true },
  { alias: 'workers', morphClass: model('Worker'), table: 'workers', module: 'master', folder: 'workers', areaScoped: true },
  {
    alias: 'trainings',
    morphClass: model('Training'),
    table: 'trainings',
    module: 'master',
    folder: 'trainings',
    areaScoped: false,
    superAdminWriteOnly: true,
  },
  // M4: evidence photos of a technical activity (Laravel config: module `activity`, folder `tech-activities`, no canEdit lock)
  {
    alias: 'tech-activities',
    morphClass: model('TechActivity'),
    table: 'tech_activities',
    module: 'activity',
    folder: 'tech-activities',
    areaScoped: true,
  },
];

@Injectable()
export class AttachableRegistry {
  private readonly byAlias = new Map<string, Attachable>();
  private readonly byMorph = new Map<string, Attachable>();

  constructor() {
    BUILT_IN.forEach((a) => this.register(a));
  }

  register(attachable: Attachable): void {
    if (this.byAlias.has(attachable.alias)) throw new Error(`Attachable "${attachable.alias}" is already registered`);
    this.byAlias.set(attachable.alias, attachable);
    this.byMorph.set(attachable.morphClass, attachable);
  }

  aliases(): string[] {
    return [...this.byAlias.keys()];
  }

  all(): Attachable[] {
    return [...this.byAlias.values()];
  }

  /** Own-property lookup only: an alias such as `__proto__` or `constructor` is unknown. */
  find(alias: unknown): Attachable | undefined {
    return typeof alias === 'string' ? this.byAlias.get(alias) : undefined;
  }

  findByMorph(morphClass: string): Attachable | undefined {
    return this.byMorph.get(morphClass);
  }

  /** The modules whose `.update` permission opens the attachment write routes (Gate `manage-attachments`). */
  modules(): string[] {
    return [...new Set(this.all().map((a) => a.module))];
  }
}
