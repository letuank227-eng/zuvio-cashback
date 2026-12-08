import fs from 'node:fs/promises';
import path from 'node:path';
import type { Download, Page, Response } from 'playwright';
import { env } from '../config/env.js';
import { logger } from '../config/logger.js';
import {
  parseConversionCsv,
  parseConversionJson,
  type ParsedConversionRow,
} from '../services/conversionParser.js';
import { ShopeeAutomationError } from './shopeeErrors.js';
import { humanDelay, ShopeeSessionManager } from './shopeeSessionManager.js';

export interface ScrapeConversionResult {
  source: 'csv' | 'json';
  rows: ParsedConversionRow[];
  downloadedFilePath?: string;
}

export class ShopeeConversionScraper {
  constructor(
    private readonly sessionManager: ShopeeSessionManager,
    private readonly baseUrl: string = env.SHOPEE_AFFILIATE_BASE_URL,
    private readonly downloadsDir: string = env.RESOLVED_DOWNLOADS_DIR
  ) {}

  async fetchConversions(): Promise<ScrapeConversionResult> {
    const reportUrl = `${this.baseUrl.replace(/\/$/, '')}/report/conversion`;
    logger.info({ reportUrl }, 'Starting Playwright Shopee conversion report sync');

    return this.sessionManager.withAuthenticatedPage('conversion-sync', async (page) => {
      const capturedJsonPayloads: unknown[] = [];

      const onResponse = async (response: Response) => {
        try {
          const url = response.url().toLowerCase();
          if (!url.includes('affiliate.shopee') || !response.ok()) return;
          const contentType = response.headers()['content-type'] ?? '';
          if (!contentType.includes('application/json')) return;
          if (!url.includes('conversion') && !url.includes('gql') && !url.includes('report')) {
            return;
          }
          const json = (await response.json()) as unknown;
          capturedJsonPayloads.push(json);
        } catch {
          // Ignore non-JSON or transient response read errors
        }
      };

      page.on('response', onResponse);

      try {
        await page.goto(reportUrl, { waitUntil: 'domcontentloaded' });
        await page.waitForLoadState('networkidle', { timeout: 15000 }).catch(() => undefined);

        await this.sessionManager.assertAuthenticatedAndNoCaptcha(page, 'conversion-sync');
        await humanDelay();

        // Attempt CSV export & download via UI
        const csvAttempt = await this.tryExportAndDownloadCsv(page);
        if (csvAttempt) {
          return csvAttempt;
        }

        // Fallback: parse intercepted JSON conversion responses
        const jsonRows: ParsedConversionRow[] = [];
        for (const payload of capturedJsonPayloads) {
          jsonRows.push(...parseConversionJson(payload));
        }

        if (jsonRows.length > 0) {
          logger.info(
            { rowCount: jsonRows.length },
            'Parsed conversion report from intercepted JSON responses'
          );
          return {
            source: 'json',
            rows: jsonRows,
          };
        }

        throw new ShopeeAutomationError(
          'Unable to export conversion CSV or intercept conversion JSON rows from affiliate.shopee.vn'
        );
      } finally {
        page.off('response', onResponse);
      }
    });
  }

  private async tryExportAndDownloadCsv(page: Page): Promise<ScrapeConversionResult | null> {
    const exportSelectors = [
      'button:has-text("Xuất dữ liệu")',
      'button:has-text("Xuất báo cáo")',
      'button:has-text("Xuất CSV")',
      'button:has-text("Export")',
      '[data-testid*="export"]',
    ];

    let exportButton = null;
    for (const sel of exportSelectors) {
      const candidate = page.locator(sel).first();
      if (await candidate.isVisible({ timeout: 1500 }).catch(() => false)) {
        exportButton = candidate;
        break;
      }
    }

    if (!exportButton) {
      logger.warn('Export button not found on conversion report page; falling back to JSON capture');
      return null;
    }

    const downloadPromise: Promise<Download | null> = page
      .waitForEvent('download', { timeout: 25_000 })
      .catch(() => null);

    await exportButton.click();
    await humanDelay();

    // Some Shopee report screens open an Export History modal where a "Tải xuống" / "Download" button appears
    let download = await Promise.race([
      downloadPromise,
      new Promise<null>((resolve) => setTimeout(() => resolve(null), 5000)),
    ]);

    if (!download) {
      const modalDownloadSelectors = [
        'button:has-text("Tải xuống")',
        'a:has-text("Tải xuống")',
        'button:has-text("Download")',
        'a:has-text("Download")',
      ];
      for (const sel of modalDownloadSelectors) {
        const dlBtn = page.locator(sel).first();
        if (await dlBtn.isVisible({ timeout: 3000 }).catch(() => false)) {
          const secondDownloadPromise = page
            .waitForEvent('download', { timeout: 20_000 })
            .catch(() => null);
          await dlBtn.click();
          download = await secondDownloadPromise;
          break;
        }
      }
    }

    if (!download) {
      download = await downloadPromise;
    }

    if (!download) {
      logger.warn('CSV export did not trigger browser download; checking intercepted JSON fallback');
      return null;
    }

    await fs.mkdir(this.downloadsDir, { recursive: true });
    const filename = download.suggestedFilename() || `conversion-${Date.now()}.csv`;
    const targetPath = path.join(this.downloadsDir, `${Date.now()}-${filename}`);
    await download.saveAs(targetPath);

    const csvContent = await fs.readFile(targetPath, 'utf-8');
    const rows = parseConversionCsv(csvContent);

    logger.info(
      { targetPath, rowCount: rows.length },
      'Downloaded and parsed Shopee conversion CSV'
    );

    return {
      source: 'csv',
      rows,
      downloadedFilePath: targetPath,
    };
  }
}
