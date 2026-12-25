import { randomUUID } from 'node:crypto';
import { CallHandler, ExecutionContext, HttpException, Injectable, NestInterceptor } from '@nestjs/common';
import type { Request, Response } from 'express';
import multer, { MulterError } from 'multer';
import { Observable, finalize, from, mergeMap } from 'rxjs';
import { StorageService } from '../storage/storage.service';
import type { UploadedTemp } from '../attachments/upload.interceptor';
import { TECH_DOCS } from './tech-docs.constants';

const MB = 1024 * 1024;
const MAX_FILE_BYTES = TECH_DOCS.maxFileMb * MB;
/** Hard ceiling of the request: the biggest allowed PDF plus room for the text fields and multipart framing. */
const MAX_BODY_BYTES = MAX_FILE_BYTES + 256 * 1024;

export type TechDocUploadRequest = Request & { file?: UploadedTemp };

const fail = (status: number, message: string): HttpException => new HttpException({ message, errors: { file: [message] } }, status);
const COULD_NOT = `The file could not be uploaded. PDF files up to ${TECH_DOCS.maxFileMb} MB are allowed.`;

/**
 * Multipart intake for POST /tech-docs/files (Laravel: PHP's own upload handling + `TechDocUploadRequest`). Runs after the guards
 * (an unauthenticated / forbidden / throttled request never writes a byte) and before validation.
 *
 *  - Multer DISK storage into `STORAGE_ROOT/.tmp` under a random name (the client name never touches the file system);
 *  - limits: ONE file field named `file`, 10 MB, a few small text parts;
 *  - a Content-Length above the ceiling is refused before anything is read (413, same JSON as Laravel's post_max_size answer);
 *  - the temp file is always removed when the request ends (the service moves it away on success).
 * A non-multipart request (JSON) passes through untouched; validation then reports the missing file.
 */
@Injectable()
export class TechDocUploadInterceptor implements NestInterceptor {
  private readonly upload: ReturnType<typeof multer>;

  constructor(private readonly storage: StorageService) {
    this.upload = multer({
      storage: multer.diskStorage({
        destination: (_req, _file, cb) => cb(null, this.storage.tempDir()),
        filename: (_req, _file, cb) => cb(null, randomUUID()),
      }),
      defParamCharset: 'utf8',
      limits: { fileSize: MAX_FILE_BYTES, files: 1, fields: 8, fieldSize: 16 * 1024, parts: 10, headerPairs: 40 },
    });
  }

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const http = context.switchToHttp();
    const req = http.getRequest<TechDocUploadRequest>();
    const res = http.getResponse<Response>();

    const declaredLength = Number(req.headers['content-length']);
    if (Number.isFinite(declaredLength) && declaredLength > MAX_BODY_BYTES) {
      throw fail(413, `The upload is too large. PDF files up to ${TECH_DOCS.maxFileMb} MB are allowed.`);
    }

    return from(this.parse(req, res)).pipe(
      mergeMap(() => next.handle()),
      finalize(() => void this.storage.discard(req.file?.path)),
    );
  }

  private parse(req: TechDocUploadRequest, res: Response): Promise<void> {
    return new Promise((resolve, reject) => {
      this.upload.single('file')(req, res, (error: unknown) => {
        if (!error) return resolve();
        void this.storage.discard(req.file?.path);
        reject(this.translate(error));
      });
    });
  }

  private translate(error: unknown): Error {
    if (error instanceof HttpException) return error;
    // busboy parse errors (malformed part header, NUL in a name, bad boundary) are a client problem, not a server error
    if (!(error instanceof MulterError)) return new HttpException({ message: 'Malformed request body.' }, 400);
    switch (error.code) {
      case 'LIMIT_FILE_SIZE':
        return fail(422, `The file is too large. The maximum is ${TECH_DOCS.maxFileMb} MB.`);
      case 'LIMIT_UNEXPECTED_FILE':
      case 'LIMIT_FILE_COUNT':
        return fail(422, COULD_NOT);
      default:
        return new HttpException({ message: 'Malformed request body.' }, 400);
    }
  }
}
