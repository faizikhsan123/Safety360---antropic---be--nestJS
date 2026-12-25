import { createHash } from 'node:crypto';
import { ForbiddenException, Injectable } from '@nestjs/common';
import { AreaAccessService, type AreaUser } from '../areas/area-access.service';
import { ROLE_OWNER } from '../auth/permissions';
import { PermissionsService } from '../auth/permissions.service';
import { CacheService } from '../common/cache/cache.service';
import { ClockService } from '../common/clock/clock.service';
import { SafetyStatisticsService } from '../incidents/safety-statistics.service';
import { WITH_TRASHED } from '../prisma/extensions/model-extension';
import { PrismaService } from '../prisma/prisma.service';
import { TechAnalyticsService } from '../tech-activities/tech-analytics.service';
import { daysBetween } from './dashboard.dates';
import { CACHE_SECONDS, DASHBOARD_REVISION, DashboardService } from './dashboard.service';

type Json = Record<string, unknown>;

/**
 * Dashboard charts (Laravel Phase 18, `DashboardChartsService`): chart data for the inclusive range, exactly per day. A thin layer over
 * `TechAnalyticsService.rangeTrend()` and `SafetyStatisticsService.rangeIncidentTypes()`. A section the user may not view
 * (`activity.view` for technical, `incident.view` for safety) is left out of `data`, never a 403. Cached like the summary.
 */
@Injectable()
export class DashboardChartsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly areas: AreaAccessService,
    private readonly cache: CacheService,
    private readonly clock: ClockService,
    private readonly permissions: PermissionsService,
    private readonly tech: TechAnalyticsService,
    private readonly statistics: SafetyStatisticsService,
    private readonly dashboard: DashboardService,
  ) {}

  technical(user: AreaUser, start: string, end: string, areaId: number | null): Promise<Json> {
    return this.cached('technical', 'activity.view', user, start, end, areaId, async () => {
      const r = await this.tech.rangeTrend(user, areaId, start, end);
      const s = r.split;
      return {
        bucket: r.bucket,
        trend: r.trend,
        split: {
          pm: s.pm.count,
          cm: s.cm.count,
          total: s.total,
          pm_pct: s.pm_pct,
          cm_pct: s.cm_pct,
          done: s.done,
          achievement_pct: s.done_pct,
        },
      };
    });
  }

  safety(user: AreaUser, start: string, end: string, areaId: number | null): Promise<Json> {
    return this.cached('safety', 'incident.view', user, start, end, areaId, async () => ({
      basis: { type: 'daily' },
      incident_types: await this.statistics.rangeIncidentTypes(user, areaId, start, end),
    }));
  }

  private async cached(
    name: string,
    permission: string,
    user: AreaUser,
    start: string,
    end: string,
    areaId: number | null,
    build: () => Promise<Json>,
  ): Promise<Json> {
    if (areaId !== null && !(await this.areas.canAccess(user, areaId))) throw new ForbiddenException();
    const allowed = await this.permissions.can(user.role, permission);
    const key = await this.cacheKey(name, user, start, end, areaId, permission, allowed);
    return this.cache.remember(key, CACHE_SECONDS, async () => {
      const filtered =
        areaId === null
          ? null
          : await this.prisma.db.areas.findFirst({
              where: { id: BigInt(areaId), ...WITH_TRASHED },
              select: { id: true, code: true, name: true },
            });
      const meta = {
        start,
        end,
        days: daysBetween(start, end) + 1,
        area: filtered === null ? null : { id: Number(filtered.id), code: filtered.code, name: filtered.name },
        generated_at: this.dashboard.jakartaIso(this.clock.now()),
        timezone: 'Asia/Jakarta',
      };
      return { meta, ...(allowed ? await build() : {}) };
    });
  }

  /** sha256 of: revisions, user id, owner flag, sorted area ids, the permission flag, the filters and today. */
  async cacheKey(
    name: string,
    user: AreaUser,
    start: string,
    end: string,
    areaId: number | null,
    permission: string,
    allowed?: boolean,
  ): Promise<string> {
    const areaIds = (await this.areas.areaIds(user)).map(String).sort((a, b) => Number(a) - Number(b));
    const material = JSON.stringify([
      (await this.cache.get<string>(DASHBOARD_REVISION)) ?? 'initial',
      await this.tech.revision(),
      user.id,
      user.role === ROLE_OWNER,
      areaIds,
      [permission, allowed ?? (await this.permissions.can(user.role, permission))],
      { start, end, area_id: areaId },
      this.clock.today(),
    ]);
    return `dashboard:charts:${name}:${createHash('sha256').update(material).digest('hex')}`;
  }
}
