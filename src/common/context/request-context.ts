import { AsyncLocalStorage } from 'node:async_hooks';

/** What the current unit of work runs as. `userId` null = seeder / console / guest (Laravel `Auth::id()` null). */
export interface RequestContextData {
  userId: number | null;
}

const storage = new AsyncLocalStorage<RequestContextData>();

/**
 * Per-request state without globals: AsyncLocalStorage is scoped to one async chain, so concurrent requests on the
 * same Node process never see each other's user (safe for Blameable / the audit causer).
 */
export const RequestContext = {
  run: <T>(data: RequestContextData, work: () => T): T => storage.run(data, work),
  userId: (): number | null => storage.getStore()?.userId ?? null,
};
