import { AreaAccessService, type AreaUser } from '../areas/area-access.service';
import { ROLE_OWNER } from '../auth/permissions';

/**
 * `TrainingRecord::scopeVisibleTo`: a training record has no area of its own, it follows its worker. The owner sees everything;
 * a viewer sees the records of workers (deleted workers included, for history) in their areas. Spread / AND this into the
 * `where` of every training-records query; it never widens when a client filter is added (use `AND`).
 */
export async function recordVisibility(areas: AreaAccessService, user: AreaUser): Promise<Record<string, unknown>> {
  if (user.role === ROLE_OWNER) return {};
  return { workers: await areas.visibleTo(user) };
}
