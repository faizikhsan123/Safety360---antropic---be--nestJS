import { randomUUID } from 'node:crypto';
import { CallHandler, ExecutionContext, HttpException, Injectable, NestInterceptor } from '@nestjs/common';
import type { Request, Response } from 'express';
import multer, { MulterError } from 'multer';
import { Observable, finalize, from, mergeMap } from 'rxjs';
import { ATTACHMENT_LIMITS } from '../meta/attachment-limits';
import { StorageService } from '../storage/storage.service';

const MB = 1024 * 1024;
/** Hard ceiling of the request: the biggest allowed file plus room for the text fields and multipart framing. */
const MAX_BODY_BYTES = ATTACHMENT_LIMITS.max_file_mb * MB + 256 * 1024;

const fail = (field: string, message: string): HttpException => new HttpException({ message, errors: { [field]: [message] } }, 422);

export interface UploadedTemp {
  /** Absolute path of the Multer temp file (random name, no extension, inside STORAGE_ROOT/.tmp). */
  path: string;
  size: number;
  /** The client's file name: untrusted, only used (cleaned) as the display name. */
  originalname: string;
}
export type UploadRequest = Request & { file?: UploadedTemp };

/**
 * Multipart intake for POST /attachments. Runs after the guards (so an unauthenticated / forbidden / throttled request never
 * writes a byte) and before validation.
 *
 *  - Multer DISK storage into `STORAGE_ROOT/.tmp` with a random file name (the client name never touches the file system);
 *  - limits: ONE file field named `file`, 20 MB (the larger of the two kinds; the exact per-kind cap is checked after sniffing),
 *    few small text parts, so a flood of fields or files cannot exhaust memory or disk;
 *  - Content-Length above the ceiling is refused before anything is read (413);
 *  - the temp file is always removed when the request ends (the service moves it away on success).
 * A non-multipart request (JSON) is passed through untouched; validation then reports the missing file.
 */
@Injectable()
export class AttachmentUploadInterceptor implements NestInterceptor {
  private readonly upload: ReturnType<typeof multer>;

  constructor(private readonly storage: StorageService) {
    this.upload = multer({
      storage: multer.diskStorage({
        destination: (_req, _file, cb) => cb(null, this.storage.tempDir()),
        filename: (_req, _file, cb) => cb(null, randomUUID()),
      }),
      defParamCharset: 'utf8',
      limits: { fileSize: ATTACHMENT_LIMITS.max_file_mb * MB, files: 1, fields: 8, fieldSize: 16 * 1024, parts: 10, headerPairs: 40 },
      fileFilter: (req, file, cb) => {
        (req as unknown as { declaredMime?: string }).declaredMime = file.mimetype; // untrusted: only picks the wording of a size error
        cb(null, true);
      },
    });
  }

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const http = context.switchToHttp();
    const req = http.getRequest<UploadRequest>();
    const res = http.getResponse<Response>();

    const declaredLength = Number(req.headers['content-length']);
    if (Number.isFinite(declaredLength) && declaredLength > MAX_BODY_BYTES) {
      throw new HttpException({ message: 'Payload Too Large' }, 413);
    }

    return from(this.parse(req, res)).pipe(
      mergeMap(() => next.handle()),
      finalize(() => void this.storage.discard(req.file?.path)),
    );
  }

  private parse(req: UploadRequest, res: Response): Promise<void> {
    return new Promise((resolve, reject) => {
      this.upload.single('file')(req, res, (error: unknown) => {
        if (!error) return resolve();
        void this.storage.discard(req.file?.path);
        reject(this.translate(error, req));
      });
    });
  }

  private translate(error: unknown, req: Request): Error {
    if (error instanceof HttpException) return error;
    // busboy parse errors (malformed part header, NUL in a name, bad boundary) are a client problem, not a server error
    if (!(error instanceof MulterError)) return new HttpException({ message: 'Malformed request body.' }, 400);
    const declared = (req as unknown as { declaredMime?: string }).declaredMime ?? '';
    switch (error.code) {
      case 'LIMIT_FILE_SIZE':
        return fail(
          'file',
          declared.startsWith('image/')
            ? `Image must be ${ATTACHMENT_LIMITS.max_image_mb} MB or smaller.`
            : `File must be ${ATTACHMENT_LIMITS.max_file_mb} MB or smaller.`,
        );
      case 'LIMIT_UNEXPECTED_FILE':
      case 'LIMIT_FILE_COUNT':
        return fail('file', 'The file failed to upload.');
      default:
        return new HttpException({ message: 'Malformed request body.' }, 400);
    }
  }
}
