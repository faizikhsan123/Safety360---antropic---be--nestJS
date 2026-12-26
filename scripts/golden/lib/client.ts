/** Minimal cookie-aware HTTP client that signs in the way the React SPA does (Sanctum cookie mode / Better Auth facade). */
export interface Reply {
  status: number;
  contentType: string;
  disposition: string;
  allow: string;
  body: Buffer;
  text: string;
}

export class SpaClient {
  private readonly jar = new Map<string, string>();

  constructor(
    readonly base: string,
    readonly origin = 'http://localhost:5173',
  ) {}

  private store(response: Response): void {
    for (const line of response.headers.getSetCookie()) {
      const [pair, ...attributes] = line.split(';');
      const eq = pair.indexOf('=');
      const name = pair.slice(0, eq).trim();
      const value = pair.slice(eq + 1).trim();
      const expired = attributes.some((a) => /^\s*(max-age=0|expires=.*1970)/i.test(a)) || value === '';
      if (expired) this.jar.delete(name);
      else this.jar.set(name, value);
    }
  }

  private cookieHeader(): string {
    return [...this.jar.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
  }

  async request(
    method: string,
    path: string,
    options: { body?: unknown; xsrf?: boolean; headers?: Record<string, string> } = {},
  ): Promise<Reply> {
    const headers: Record<string, string> = {
      Accept: 'application/json',
      Origin: this.origin,
      Referer: `${this.origin}/`,
      ...options.headers,
    };
    const cookie = this.cookieHeader();
    if (cookie) headers.Cookie = cookie;
    const xsrf = this.jar.get('XSRF-TOKEN');
    if (options.xsrf !== false && xsrf && method !== 'GET') headers['X-XSRF-TOKEN'] = decodeURIComponent(xsrf);
    let body: string | undefined;
    if (options.body !== undefined) {
      body = typeof options.body === 'string' ? options.body : JSON.stringify(options.body);
      headers['Content-Type'] = 'application/json';
    }
    const response = await fetch(this.base + path, { method, headers, body, redirect: 'manual' });
    this.store(response);
    const buffer = Buffer.from(await response.arrayBuffer());
    return {
      status: response.status,
      contentType: (response.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase(),
      disposition: response.headers.get('content-disposition') ?? '',
      allow: response.headers.get('allow') ?? '',
      body: buffer,
      text: buffer.toString('utf8'),
    };
  }

  async csrf(): Promise<void> {
    const reply = await this.request('GET', '/sanctum/csrf-cookie');
    if (reply.status !== 204) throw new Error(`csrf-cookie answered ${reply.status} on ${this.base}`);
  }

  async login(email: string, password: string): Promise<void> {
    await this.csrf();
    const reply = await this.request('POST', '/login', { body: { email, password } });
    if (reply.status !== 200 && reply.status !== 204)
      throw new Error(`login answered ${reply.status} on ${this.base}: ${reply.text.slice(0, 200)}`);
  }
}
