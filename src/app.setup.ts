import { INestApplication, ValidationPipe } from '@nestjs/common';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import cookieParser from 'cookie-parser';
import { json as jsonParser } from 'express';
import type { NextFunction, Request, Response } from 'express';
import helmet from 'helmet';
import { APP_ENV } from './config/tokens';
import type { AppEnv } from './config/env';
import { validationExceptionFactory } from './common/validation/validation-factory';

/** Routes that live at the root, like Laravel (everything else is under /api/v1). */
export const ROOT_ROUTES = ['sanctum/csrf-cookie', 'login', 'logout', 'forgot-password', 'reset-password', 'health'];

/** Shared by main.ts and the e2e tests so both run the exact same pipeline. */
export function configureApp(app: INestApplication): void {
  const env = app.get<AppEnv>(APP_ENV);
  const express = app.getHttpAdapter().getInstance() as import('express').Express;
  if (env.trustProxy !== false) express.set('trust proxy', env.trustProxy); // hop count or CIDR list, never a bare `true`
  express.disable('x-powered-by');
  // Laravel / PHP query strings: filter[search]=x and sort=-name need the nested (qs) parser; Express 5 defaults to the flat one.
  express.set('query parser', 'extended');

  // Strict headers for the API; Swagger UI needs inline scripts/styles, so /docs/api gets a looser policy.
  const apiHelmet = helmet({
    contentSecurityPolicy: { directives: { defaultSrc: ["'none'"], frameAncestors: ["'none'"] } },
    crossOriginResourcePolicy: { policy: 'same-site' },
    hsts: env.nodeEnv === 'production',
  });
  const docsHelmet = helmet({ contentSecurityPolicy: false, hsts: false });
  app.use((req: Request, res: Response, next: NextFunction) =>
    req.path.startsWith('/docs/api') ? docsHelmet(req, res, next) : apiHelmet(req, res, next),
  );

  app.enableCors({
    origin: [env.frontendOrigin], // closed except the SPA origin
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Accept', 'X-Requested-With', 'X-XSRF-TOKEN', 'Idempotency-Key'],
    exposedHeaders: ['Retry-After'],
    maxAge: 600,
  });
  // Every JSON answer of the API is per-user and must not sit in a browser or proxy cache. A handler that streams a file sets its
  // own Cache-Control later (attachments, tech-docs, exports: `private, no-store`), which replaces this default.
  app.use((req: Request, res: Response, next: NextFunction) => {
    if (req.path.startsWith('/api/v1/') || (ROOT_ROUTES.includes(req.path.slice(1)) && req.path !== '/health')) {
      res.setHeader('Cache-Control', 'no-store');
    }
    next();
  });
  app.use(cookieParser());
  // Laravel reads a malformed JSON body as "no input" (the FormRequest then answers 422 for the required fields) instead of
  // failing with a parser error, so a parse failure here leaves an empty body. Other body errors (too large, ...) still surface.
  const parseJson = jsonParser();
  app.use((req: Request, res: Response, next: NextFunction) =>
    parseJson(req, res, (error?: unknown) => {
      if (error && typeof error === 'object' && 'type' in error && error.type === 'entity.parse.failed') {
        req.body = {};
        (req as Request & { _body?: boolean })._body = true;
        next();
        return;
      }
      next(error);
    }),
  );
  app.setGlobalPrefix('api/v1', { exclude: ROOT_ROUTES });
  app.useGlobalPipes(
    new ValidationPipe({
      transform: true,
      whitelist: true, // unknown input keys are dropped, like Laravel's validated()
      exceptionFactory: validationExceptionFactory,
    }),
  );

  if (env.nodeEnv !== 'production') {
    const config = new DocumentBuilder()
      .setTitle('SAFETY360 API')
      .setDescription('NestJS migration of the Laravel API')
      .setVersion('0.0.1')
      .addCookieAuth('s360.session_token')
      .build();
    SwaggerModule.setup('docs/api', app, SwaggerModule.createDocument(app, config), { jsonDocumentUrl: 'docs/api.json' });
  }
}
