import type { Request } from 'express';

interface RouteLayer {
  route?: { methods?: Record<string, boolean> };
  match?: (path: string) => boolean;
}

/** Laravel lists the methods in this order (`GET, HEAD, POST, PUT, PATCH, DELETE`). */
const ORDER = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'];

/**
 * Methods that some registered route accepts for the request path (HEAD follows GET, like Laravel's `Allow`). Empty when
 * the path is unknown. Used to answer Laravel's 405 instead of Nest's 404 for a wrong method.
 */
export function allowedMethods(req: Request): string[] {
  const router = (req.app as unknown as { router?: { stack?: RouteLayer[] } }).router;
  const found = new Set<string>();
  for (const layer of router?.stack ?? []) {
    if (!layer.route?.methods || !layer.match) continue;
    let matches: boolean;
    try {
      matches = layer.match(req.path);
    } catch {
      continue;
    }
    if (!matches) continue;
    for (const [method, on] of Object.entries(layer.route.methods)) {
      if (on && method !== '_all') found.add(method.toUpperCase());
    }
  }
  if (found.has('GET')) found.add('HEAD');
  found.delete('OPTIONS');
  return ORDER.filter((method) => found.has(method));
}
