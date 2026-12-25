import 'dotenv/config';
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule } from './app.module';
import { configureApp } from './app.setup';
import { loadEnv } from './config/env';

async function bootstrap(): Promise<void> {
  const env = loadEnv();
  // Nest's default JSON/urlencoded body parsers (100 kb). @thallesp/nestjs-better-auth runs with disableControllers, so it
  // installs no parsers and does not need bodyParser:false.
  const app = await NestFactory.create<NestExpressApplication>(AppModule);
  configureApp(app);
  app.enableShutdownHooks();
  await app.listen(env.port);
  new Logger('Bootstrap').log(`SAFETY360 API (Nest) listening on :${env.port}`);
}

void bootstrap();
