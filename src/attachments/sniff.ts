/**
 * Content sniffing by magic bytes. The client-sent mime type and file name are never trusted: the stored type, extension
 * and served Content-Type all come from here (Laravel `finfo` + the CONTENT_TYPES map).
 */
export interface Detected {
  mime: 'image/jpeg' | 'image/png' | 'image/webp' | 'application/pdf';
  ext: 'jpg' | 'png' | 'webp' | 'pdf';
  kind: 'photo' | 'document';
}

export const CONTENT_TYPES: Readonly<Record<string, Detected['mime']>> = {
  jpg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  pdf: 'application/pdf',
};
export const IMAGE_MIMES: readonly string[] = ['image/jpeg', 'image/png', 'image/webp'];
export const SNIFF_BYTES = 16;

const startsWith = (b: Buffer, sig: number[], at = 0): boolean => b.length >= at + sig.length && sig.every((v, i) => b[at + i] === v);

export function sniff(head: Buffer): Detected | null {
  if (startsWith(head, [0xff, 0xd8, 0xff])) return { mime: 'image/jpeg', ext: 'jpg', kind: 'photo' };
  if (startsWith(head, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return { mime: 'image/png', ext: 'png', kind: 'photo' };
  // RIFF....WEBP
  if (startsWith(head, [0x52, 0x49, 0x46, 0x46]) && startsWith(head, [0x57, 0x45, 0x42, 0x50], 8)) {
    return { mime: 'image/webp', ext: 'webp', kind: 'photo' };
  }
  if (startsWith(head, [0x25, 0x50, 0x44, 0x46, 0x2d])) return { mime: 'application/pdf', ext: 'pdf', kind: 'document' }; // %PDF-
  return null;
}
