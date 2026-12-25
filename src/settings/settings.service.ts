import { Injectable } from '@nestjs/common';
import { validate } from '../common/validation/rules';
import { PrismaService } from '../prisma/prisma.service';

/** App-wide settings stored as key/value rows in app_settings; a key without a row falls back to its default. */
export const SETTING_DEFAULTS = { max_hours_per_day: 12, tbm_repeat_days: 60 } as const;
export type Settings = { [K in keyof typeof SETTING_DEFAULTS]: number };
const KEYS = Object.keys(SETTING_DEFAULTS) as (keyof typeof SETTING_DEFAULTS)[];

@Injectable()
export class SettingsService {
  constructor(private readonly prisma: PrismaService) {}

  async all(): Promise<Settings> {
    const rows = await this.prisma.db.app_settings.findMany({ where: { key: { in: KEYS } } });
    const stored = new Map(rows.map((r) => [r.key, r.value]));
    return Object.fromEntries(KEYS.map((key) => [key, Number(stored.get(key) ?? SETTING_DEFAULTS[key])])) as Settings;
  }

  /** SettingsRequest, then `updateOrCreate` per key inside one transaction (created_by / updated_by and the audit log follow). */
  async update(body: unknown): Promise<Settings> {
    const input = body !== null && typeof body === 'object' && !Array.isArray(body) ? (body as Record<string, unknown>) : {};
    await validate(input, {
      max_hours_per_day: ['required', 'integer', 'min:1', 'max:24'],
      tbm_repeat_days: ['required', 'integer', 'min:1', 'max:365'],
    });
    await this.prisma.db.$transaction(async (tx) => {
      for (const key of KEYS) {
        const value = Number(input[key]);
        const row = await tx.app_settings.findFirst({ where: { key } });
        if (row) await tx.app_settings.modify(row.id, { value });
        else await tx.app_settings.store({ key, value });
      }
    });
    return this.all();
  }
}
