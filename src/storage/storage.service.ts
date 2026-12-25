import { Inject, Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { createReadStream, type ReadStream } from 'node:fs';
import { chmod, mkdir, readdir, rename, rm, stat, unlink } from 'node:fs/promises';
import { dirname, isAbsolute, join, resolve, sep } from 'node:path';
import type { AppEnv } from '../config/env';
import { APP_ENV } from '../config/tokens';

/** Directory (below the root) where Multer writes uploads before they are validated and moved. Dot-prefixed: never a valid stored path. */
export const TEMP_DIR = '.tmp';
const DIR_MODE = 0o750;
const FILE_MODE = 0o640;
const STALE_TEMP_MS = 60 * 60 * 1000;

export class StoragePathError extends Error {}

/**
 * The one door to the private files (Laravel `Storage::disk('local')`, root = storage/app/private). Everything else stores and
 * reads RELATIVE paths such as `GAS/2026/08/equipment/<uuid>.jpg`; moving to an S3-compatible store later means replacing this
 * class. Only the `local` disk exists; rows of another disk are refused.
 *
 * Path rules (a stored path is data from the database, so it is checked like user input): relative, no `..`, no `.`, no empty
 * or dot-leading segment (blocks `.tmp/`), no NUL / backslash / drive colon, and the resolved path must stay inside the root.
 */
@Injectable()
export class StorageService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger('Storage');
  readonly root: string;
  private timer: NodeJS.Timeout | null = null;

  constructor(@Inject(APP_ENV) env: AppEnv) {
    this.root = resolve(env.storageRoot);
  }

  async onModuleInit(): Promise<void> {
    await mkdir(this.tempDir(), { recursive: true, mode: DIR_MODE });
    await this.sweepTemp();
    this.timer = setInterval(() => void this.sweepTemp(), STALE_TEMP_MS);
    this.timer.unref();
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }

  tempDir(): string {
    return join(this.root, TEMP_DIR);
  }

  /** Absolute path of a relative stored path; throws StoragePathError on anything that could leave the root. */
  resolvePath(relative: string): string {
    if (
      typeof relative !== 'string' ||
      relative === '' ||
      relative.length > 500 ||
      relative.includes('\0') ||
      relative.includes('\\') ||
      relative.includes(':') ||
      relative.startsWith('/') ||
      isAbsolute(relative)
    ) {
      throw new StoragePathError('Invalid storage path');
    }
    const segments = relative.split('/');
    if (segments.some((s) => s === '' || s.startsWith('.'))) throw new StoragePathError('Invalid storage path');
    const absolute = resolve(this.root, ...segments);
    if (!absolute.startsWith(this.root + sep)) throw new StoragePathError('Invalid storage path');
    return absolute;
  }

  /** Moves an already written local file (Multer temp file) to `relative`. Creates folders; never overwrites. */
  async put(relative: string, sourceFile: string): Promise<string> {
    const target = this.resolvePath(relative);
    await mkdir(dirname(target), { recursive: true, mode: DIR_MODE });
    if (await this.exists(relative)) throw new StoragePathError('Target already exists');
    await rename(sourceFile, target);
    await chmod(target, FILE_MODE).catch(() => undefined); // owner rw, group r (no effect on Windows)
    return relative;
  }

  async exists(relative: string): Promise<boolean> {
    try {
      return (await stat(this.resolvePath(relative))).isFile();
    } catch {
      return false;
    }
  }

  /** Size and a read stream; null when the file is missing (or the path is invalid). */
  async stream(relative: string): Promise<{ stream: ReadStream; size: number } | null> {
    try {
      const absolute = this.resolvePath(relative);
      const info = await stat(absolute);
      if (!info.isFile()) return null;
      return { stream: createReadStream(absolute), size: info.size };
    } catch {
      return null;
    }
  }

  /** Idempotent: a missing file is fine (Laravel `Storage::delete`). Invalid paths are ignored, never followed. */
  async delete(relative: string): Promise<void> {
    try {
      await unlink(this.resolvePath(relative));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT' && !(error instanceof StoragePathError)) {
        this.logger.warn(`Could not delete a stored file (${(error as NodeJS.ErrnoException).code ?? 'error'})`);
      }
    }
  }

  /** Removes a temp file; never throws. */
  async discard(absoluteTemp: string | undefined): Promise<void> {
    if (!absoluteTemp) return;
    const inside = resolve(absoluteTemp).startsWith(this.tempDir() + sep);
    if (inside) await rm(absoluteTemp, { force: true }).catch(() => undefined);
  }

  /** Deletes temp files that an aborted upload left behind. */
  async sweepTemp(maxAgeMs = STALE_TEMP_MS): Promise<void> {
    try {
      const dir = this.tempDir();
      for (const name of await readdir(dir)) {
        const file = join(dir, name);
        const info = await stat(file).catch(() => null);
        if (info?.isFile() && Date.now() - info.mtimeMs > maxAgeMs) await rm(file, { force: true });
      }
    } catch {
      // temp dir not created yet
    }
  }
}
