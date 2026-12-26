import { createHash } from 'node:crypto';
import {
  CallHandler,
  ExecutionContext,
  HttpException,
  Injectable,
  NestInterceptor,
  UseInterceptors,
  applyDecorators,
} from '@nestjs/common';
import { HTTP_CODE_METADATA } from '@nestjs/common/constants';
import type { Request, Response } from 'express';
import { Observable, catchError, from, mergeMap, throwError } from 'rxjs';
import type { AuthedRequest } from '../../auth/session.guard';
import { ClockService } from '../clock/clock.service';
import { PrismaService } from '../../prisma/prisma.service';

export const IDEMPOTENCY_HEADER = 'Idempotency-Key';
export const IDEMPOTENT_REPLAYED = 'Idempotent-Replayed';
const TTL_SECONDS = 86_400; // config safety360.idempotency.ttl_seconds
/**
 * lock_seconds. Laravel used 15; here it must outlast the longest handler: stock moves wait up to 15 s for the advisory
 * lock plus a 30 s transaction timeout, and starting a PPE inspection has a 60 s transaction. 120 s leaves a margin, so a
 * live request never loses its claim to a second request with the same key. A crashed process frees the key after this.
 */
export const LOCK_SECONDS = 120;
const WAIT_MS = 10_000; // Idempotent::WAIT_SECONDS
const POLL_MS = 100;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface KeyRow {
  fingerprint: string;
  state: string;
  status: number | null;
  body: string | null;
  content_type: string | null;
}

/** Sorted keys at every level, so the same body always has the same fingerprint (Idempotent::canonical). */
const canonical = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(canonical);
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((k) => [k, canonical((value as Record<string, unknown>)[k])]),
    );
  }
  return value;
};

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

const fail = (status: number, message: string, errors?: Record<string, string[]>): HttpException =>
  new HttpException(errors ? { message, errors } : { message }, status);

/**
 * Port of `App\Http\Middleware\Idempotent`: an optional `Idempotency-Key: <uuid>` header on a retried POST.
 *  - scope = signed-in user + method + route + key; the answer is kept 24 h;
 *  - a replay with the same key and body returns the ORIGINAL status and body (header `Idempotent-Replayed: true`) and
 *    runs nothing; the same key with another body is 422;
 *  - parallel duplicates are serialised by a row claimed with one atomic `INSERT ... ON CONFLICT DO NOTHING`: the second
 *    request waits up to 10 s for the first, then gets the stored answer, or 429 + Retry-After when it is still running;
 *  - only 2xx answers are stored; a failed request releases its claim so it can be corrected and sent again;
 *  - no header (or no user): nothing changes;
 *  - the fingerprint covers body, route params and query string, so one key cannot be replayed against another resource;
 *  - known limit: when the handler committed but the answer could not be stored (crash between commit and store), the claim
 *    expires after LOCK_SECONDS and a retry runs the handler again. Handlers that must be exactly-once need their own unique key.
 * Apply with `@Idempotent()` on a POST handler.
 */
@Injectable()
export class IdempotentInterceptor implements NestInterceptor {
  constructor(
    private readonly prisma: PrismaService,
    private readonly clock: ClockService,
  ) {}

  async intercept(context: ExecutionContext, next: CallHandler): Promise<Observable<unknown>> {
    const http = context.switchToHttp();
    const req = http.getRequest<AuthedRequest & Request>();
    const res = http.getResponse<Response>();
    const key = req.header(IDEMPOTENCY_HEADER);
    const user = req.authUser;
    if (key === undefined || key === '' || !user) return next.handle();
    if (!UUID.test(key)) {
      const message = 'The Idempotency-Key header must be a UUID.';
      throw fail(422, message, { [IDEMPOTENCY_HEADER]: [message] });
    }

    const route = `${req.baseUrl}${(req.route as { path?: string } | undefined)?.path ?? req.path}`;
    const id = `${user.id}:${createHash('sha1').update(`${req.method}|${route}`).digest('hex')}:${key.toLowerCase()}`;
    const fingerprint = createHash('sha1')
      .update(JSON.stringify(canonical({ body: (req.body ?? {}) as unknown, params: req.params as unknown, query: req.query as unknown })))
      .digest('hex');

    const stored = await this.claim(id, fingerprint);
    if (stored) {
      if (stored.fingerprint !== fingerprint) throw fail(422, 'This Idempotency-Key was already used with a different request body.');
      res.setHeader(IDEMPOTENT_REPLAYED, 'true');
      res.setHeader('Content-Type', stored.content_type ?? 'application/json');
      res.status(stored.status ?? 200);
      return from([JSON.parse(stored.body ?? 'null') as unknown]);
    }

    // We own the claim. Nest sets the final status after the interceptors, so read it from the handler metadata.
    const declared = Reflect.getMetadata(HTTP_CODE_METADATA, context.getHandler()) as number | undefined;
    const status = declared ?? (req.method === 'POST' ? 201 : 200);
    return next.handle().pipe(
      mergeMap((result) =>
        from(
          this.store(id, status, result, res.getHeader('Content-Type')?.toString() ?? 'application/json; charset=utf-8').then(
            (): unknown => result,
          ),
        ),
      ),
      catchError((error: unknown) => from(this.release(id)).pipe(mergeMap(() => throwError(() => error)))),
    );
  }

  /** Returns the finished answer of an earlier request, or null after claiming the key for this request. Waits for a running one. */
  private async claim(id: string, fingerprint: string): Promise<KeyRow | null> {
    const deadline = Date.now() + WAIT_MS;
    for (;;) {
      await this.prisma.$executeRaw`DELETE FROM nest_idempotency_keys
        WHERE id = ${id} AND (expires_at < now() OR (state = 'processing' AND locked_until < now()))`;
      const claimed = await this.prisma.$executeRaw`INSERT INTO nest_idempotency_keys (id, fingerprint, state, locked_until, expires_at)
        VALUES (${id}, ${fingerprint}, 'processing', now() + make_interval(secs => ${LOCK_SECONDS}), now() + make_interval(secs => ${TTL_SECONDS}))
        ON CONFLICT (id) DO NOTHING`;
      if (claimed === 1) return null;
      const rows = await this.prisma.$queryRaw<
        KeyRow[]
      >`SELECT fingerprint, state, status, body, content_type FROM nest_idempotency_keys WHERE id = ${id}`;
      const row = rows[0];
      if (row?.state === 'done') return row;
      if (Date.now() >= deadline) {
        throw new HttpException(
          { message: 'A request with this Idempotency-Key is still being processed. Try again in a moment.' },
          429,
          // Retry-After is added by the exception filter from `retry_after`
        );
      }
      await sleep(POLL_MS);
    }
  }

  private async store(id: string, status: number, result: unknown, contentType: string): Promise<void> {
    await this.prisma.$executeRaw`UPDATE nest_idempotency_keys
      SET state = 'done', status = ${status}, body = ${JSON.stringify(result ?? null)}, content_type = ${contentType}
      WHERE id = ${id} AND state = 'processing'`;
  }

  private async release(id: string): Promise<void> {
    await this.prisma.$executeRaw`DELETE FROM nest_idempotency_keys WHERE id = ${id} AND state = 'processing'`;
  }
}

/** `->middleware('idempotent')` */
export const Idempotent = (): MethodDecorator & ClassDecorator => applyDecorators(UseInterceptors(IdempotentInterceptor));
