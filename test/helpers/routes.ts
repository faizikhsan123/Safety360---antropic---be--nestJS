import { RequestMethod, type INestApplication } from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { DiscoveryService, MetadataScanner, ModulesContainer, Reflector } from '@nestjs/core';
import { ROOT_ROUTES } from '../../src/app.setup';
import { IS_PUBLIC } from '../../src/common/http/public.decorator';
import { REQUIRE_GATE, REQUIRE_PERMISSION } from '../../src/auth/require-permission.decorator';

export interface RouteInfo {
  method: string;
  /** Path as the client sees it, with `:id` placeholders, e.g. `api/v1/users/:id/reset-password`. */
  path: string;
  isPublic: boolean;
  permissions: string[];
  gate?: string;
}

const join = (...parts: string[]) =>
  parts
    .flatMap((p) => p.split('/'))
    .filter((p) => p !== '')
    .join('/');

/** Every route the application registers (read from the decorators, so a new route is covered automatically). */
export function listRoutes(app: INestApplication): RouteInfo[] {
  const discovery = new DiscoveryService(app.get(ModulesContainer));
  const scanner = new MetadataScanner();
  const reflector = new Reflector();
  const routes: RouteInfo[] = [];
  for (const wrapper of discovery.getControllers()) {
    const instance = wrapper.instance as object | undefined;
    if (!instance) continue;
    const base = Reflect.getMetadata(PATH_METADATA, instance.constructor) as string | undefined;
    const proto = Object.getPrototypeOf(instance) as object;
    for (const name of scanner.getAllMethodNames(proto)) {
      const handler = (proto as Record<string, unknown>)[name] as (...args: unknown[]) => unknown;
      const method = Reflect.getMetadata(METHOD_METADATA, handler) as RequestMethod | undefined;
      if (method === undefined) continue;
      const sub = (Reflect.getMetadata(PATH_METADATA, handler) as string | undefined) ?? '';
      const path = join(base ?? '', sub);
      const targets = [handler, instance.constructor];
      routes.push({
        method: RequestMethod[method],
        path: ROOT_ROUTES.some((r) => path === r || path.startsWith(`${r}/`)) ? path : join('api/v1', path),
        isPublic: reflector.getAllAndOverride<boolean>(IS_PUBLIC, targets) === true,
        permissions: reflector.getAllAndOverride<string[] | undefined>(REQUIRE_PERMISSION, targets) ?? [],
        gate: reflector.getAllAndOverride<string | undefined>(REQUIRE_GATE, targets),
      });
    }
  }
  return routes;
}

/** `api/v1/users/:id` -> `/api/v1/users/1`. */
export const concrete = (path: string, id: number | string): string => `/${path.replace(/:\w+/g, String(id))}`;
