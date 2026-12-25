import { CallHandler, ExecutionContext, Injectable, NestInterceptor } from '@nestjs/common';
import { Observable } from 'rxjs';
import type { AuthedRequest } from '../../auth/session.guard';
import { RequestContext } from './request-context';

/** Runs the handler inside the request's context (signed-in user id). Interceptors run after the guards, so authUser is set. */
@Injectable()
export class RequestContextInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const userId = context.switchToHttp().getRequest<AuthedRequest>().authUser?.id ?? null;
    return new Observable((subscriber) => {
      RequestContext.run({ userId }, () => {
        next.handle().subscribe(subscriber);
      });
    });
  }
}
