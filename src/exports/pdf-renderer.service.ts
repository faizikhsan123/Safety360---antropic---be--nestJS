import { HttpException, Inject, Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import puppeteer, { type Browser } from 'puppeteer';
import type { AppEnv } from '../config/env';
import { APP_ENV } from '../config/tokens';
import { buildFooterTemplate, buildHeaderTemplate, buildPdfHtml, type PdfModel } from './pdf-html';

/** The renderer cannot produce a PDF now (Chromium missing, crashed or too slow): 503, the caller may retry. */
export const PDF_UNAVAILABLE = 'The PDF could not be created right now. Please try again, or export to Excel.';

/**
 * HTML -> PDF with one shared headless Chromium (Puppeteer), started on the first PDF and kept for later ones.
 *
 * Safety rules (this process renders text that users typed):
 *  - the page is built with `setContent` from our own template; the app never loads a URL, and nothing in a request chooses one;
 *  - JavaScript is off, every network request is aborted (only `about:` / `data:` pass), and the template carries a strict
 *    Content-Security-Policy: even an escaping bug could not run script or fetch anything;
 *  - Chromium runs WITH its sandbox unless CHROMIUM_NO_SANDBOX=true (containers that cannot provide one; see README);
 *  - at most `pdfConcurrency` renders at a time (the rest wait their turn), each with a hard time limit that also covers the wait.
 */
@Injectable()
export class PdfRendererService implements OnModuleDestroy {
  private readonly logger = new Logger('PdfRenderer');
  private browser: Promise<Browser> | null = null;
  private active = 0;
  private readonly waiting: (() => void)[] = [];

  constructor(@Inject(APP_ENV) private readonly env: AppEnv) {}

  async onModuleDestroy(): Promise<void> {
    const pending = this.browser;
    this.browser = null;
    if (pending) await pending.then((b) => b.close()).catch(() => undefined);
  }

  /** The finished PDF. Throws 503 on any renderer problem (the details go to the log, never to the client). */
  async render(model: PdfModel): Promise<Buffer> {
    const { pdfTimeoutMs } = this.env.exports;
    const deadline = Date.now() + pdfTimeoutMs;
    await this.acquire(deadline);
    try {
      return await this.withTimeout(this.draw(model), Math.max(deadline - Date.now(), 1));
    } catch (error) {
      this.logger.error(`PDF render failed: ${error instanceof Error ? error.message : String(error)}`);
      if (error instanceof TimeoutError) await this.recycle(); // a stuck Chromium must not poison the next export
      throw new HttpException({ message: PDF_UNAVAILABLE }, 503);
    } finally {
      this.release();
    }
  }

  private async draw(model: PdfModel): Promise<Buffer> {
    const browser = await this.launched();
    const page = await browser.newPage();
    try {
      await page.setJavaScriptEnabled(false);
      await page.setRequestInterception(true);
      page.on('request', (request) => {
        const url = request.url();
        if (url.startsWith('data:') || url === 'about:blank') void request.continue();
        else void request.abort('blockedbyclient');
      });
      await page.setContent(buildPdfHtml(model), { waitUntil: 'load', timeout: this.env.exports.pdfTimeoutMs });
      const bytes = await page.pdf({
        format: 'A4',
        landscape: true,
        printBackground: true,
        displayHeaderFooter: true,
        headerTemplate: buildHeaderTemplate(model),
        footerTemplate: buildFooterTemplate(model),
        margin: { top: '24mm', right: '10mm', bottom: '14mm', left: '10mm' },
        timeout: this.env.exports.pdfTimeoutMs,
      });
      return Buffer.from(bytes);
    } finally {
      await page.close().catch(() => undefined);
    }
  }

  private launched(): Promise<Browser> {
    if (!this.browser) {
      const { chromiumPath, chromiumNoSandbox } = this.env.exports;
      const args = ['--disable-gpu', '--disable-dev-shm-usage', '--no-first-run', '--disable-extensions'];
      if (chromiumNoSandbox) args.push('--no-sandbox');
      const started = puppeteer.launch({
        headless: true,
        executablePath: chromiumPath,
        args,
        timeout: this.env.exports.pdfTimeoutMs,
      });
      this.browser = started;
      started.then(
        (browser) => browser.once('disconnected', () => (this.browser === started ? (this.browser = null) : undefined)),
        () => (this.browser === started ? (this.browser = null) : undefined),
      );
    }
    return this.browser;
  }

  private async recycle(): Promise<void> {
    const pending = this.browser;
    this.browser = null;
    if (pending) await pending.then((b) => b.close()).catch(() => undefined);
  }

  private acquire(deadline: number): Promise<void> {
    if (this.active < this.env.exports.pdfConcurrency) {
      this.active++;
      return Promise.resolve();
    }
    return new Promise<void>((resolve, reject) => {
      const grant = (): void => {
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(
        () => {
          const at = this.waiting.indexOf(grant);
          if (at >= 0) this.waiting.splice(at, 1);
          reject(new HttpException({ message: PDF_UNAVAILABLE }, 503));
        },
        Math.max(deadline - Date.now(), 1),
      );
      this.waiting.push(grant); // `release` hands the slot over without freeing it (active stays the same)
    });
  }

  private release(): void {
    const next = this.waiting.shift();
    if (next) next();
    else this.active--;
  }

  private withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
    let timer: NodeJS.Timeout | undefined;
    const limit = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(new TimeoutError(`PDF render exceeded ${this.env.exports.pdfTimeoutMs} ms`)), ms);
    });
    return Promise.race([work, limit]).finally(() => clearTimeout(timer));
  }
}

class TimeoutError extends Error {}
