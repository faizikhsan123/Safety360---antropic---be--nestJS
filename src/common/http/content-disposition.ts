/**
 * `Content-Disposition` for a download / inline preview, like Symfony's `makeDisposition` (what Laravel's `Storage::response` sends):
 * an ASCII fallback `filename="..."` plus the RFC 5987 `filename*=utf-8''...` when the name has other characters.
 * The name is data: control characters, quotes, backslashes and `%` / `/` never reach the header unescaped.
 */
export function contentDisposition(type: 'attachment' | 'inline', name: string): string {
  // eslint-disable-next-line no-control-regex
  const safe = name.replace(/[\x00-\x1F\x7F]+/g, '');
  const fallback = safe.replace(/[^\x20-\x7e]|["\\%/]/g, '_');
  const encoded = encodeURIComponent(safe).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  const star = fallback !== safe ? `; filename*=utf-8''${encoded}` : '';
  return `${type}; filename="${fallback}"${star}`;
}
