import type { ClockService } from '../common/clock/clock.service';
import { RequestContext } from '../common/context/request-context';
import { Prisma } from '../generated/prisma/client';
import type { PrismaService } from '../prisma/prisma.service';

/**
 * Laravel `activity()->performedOn($record)->causedBy($user)->event('updated')->withChanges(['old' => ..., 'attributes' => ...])->log('updated')`:
 * a history row for a change the model events do not see (a pivot list such as equipment, workers or required PPE).
 */
export async function logUpdated(
  tx: Pick<PrismaService['db'], 'activity_log'>,
  clock: ClockService,
  subjectType: string,
  subjectId: bigint,
  old: Record<string, unknown>,
  attributes: Record<string, unknown>,
): Promise<void> {
  const userId = RequestContext.userId();
  const now = clock.nowSeconds();
  await tx.activity_log.create({
    data: {
      log_name: 'default',
      description: 'updated',
      subject_type: subjectType,
      subject_id: subjectId,
      event: 'updated',
      causer_type: userId === null ? null : 'App\\Models\\User',
      causer_id: userId === null ? null : BigInt(userId),
      attribute_changes: { old, attributes } as Prisma.InputJsonValue,
      properties: [],
      created_at: now,
      updated_at: now,
    },
  });
}
