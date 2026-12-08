import type { Page } from 'playwright';
import { env } from '../config/env.js';
import { logger } from '../config/logger.js';
import { normalizeShopeeUrl } from '../services/urlNormalizer.js';
import { ShopeeAutomationError } from './shopeeErrors.js';
import { humanDelay, ShopeeSessionManager } from './shopeeSessionManager.js';

export interface GenerateAffiliateLinkInput {
  originalUrl: string;
  subIdCode: string;
}

export interface GenerateAffiliateLinkResult {
  normalizedUrl: string;
  shortAffUrl: string;
  subIdUsed: string;
}

const SHORT_LINK_REGEX = /https:\/\/(?:s\.shopee\.vn|shope\.ee|shp\.ee)\/[A-Za-z0-9_-]+/i;

function extractShortUrlFromJson(data: unknown): string | null {
  if (!data) return null;
  if (typeof data === 'string') {
    const match = data.match(SHORT_LINK_REGEX);
    return match ? match[0] : null;
  }
  if (Array.isArray(data)) {
    for (const item of data) {
      const found = extractShortUrlFromJson(item);
      if (found) return found;
    }
    return null;
  }
  if (typeof data === 'object') {
    for (const val of Object.values(data as Record<string, unknown>)) {
      const found = extractShortUrlFromJson(val);
      if (found) return found;
    }
  }
  return null;
}

async function fillFirstVisible(page: Page, selectors: string[], value: string, fieldName: string): Promise<void> {
  for (const selector of selectors) {
    const locator = page.locator(selector).first();
    const isVisible = await locator.isVisible({ timeout: 1500 }).catch(() => false);
    if (isVisible) {
      await locator.click();
      await locator.fill('');
      await locator.fill(value);
      return;
    }
  }
  throw new ShopeeAutomationError(`Could not locate visible input for "${fieldName}" on custom_link page`);
}

export class ShopeeLinkGenerator {
  constructor(
    private readonly sessionManager: ShopeeSessionManager,
    private readonly baseUrl: string = env.SHOPEE_AFFILIATE_BASE_URL
  ) {}

  async generateLink(input: GenerateAffiliateLinkInput): Promise<GenerateAffiliateLinkResult> {
    const normalizedUrl = normalizeShopeeUrl(input.originalUrl);
    const customLinkUrl = `${this.baseUrl.replace(/\/$/, '')}/offer/custom_link`;

    logger.info(
      { normalizedUrl, subIdCode: input.subIdCode },
      'Starting Playwright Shopee custom link generation'
    );

    const shortAffUrl = await this.sessionManager.withAuthenticatedPage(
      `generate-link-${input.subIdCode}`,
      async (page) => {
        let capturedApiShortUrl: string | null = null;

        const onResponse = async (response: import('playwright').Response) => {
          try {
            const url = response.url();
            if (!url.includes('affiliate.shopee') || !response.ok()) return;
            const contentType = response.headers()['content-type'] ?? '';
            if (!contentType.includes('application/json')) return;
            const json = (await response.json()) as unknown;
            const found = extractShortUrlFromJson(json);
            if (found) {
              capturedApiShortUrl = found;
            }
          } catch {
            // Ignore non-JSON or closed body responses
          }
        };

        page.on('response', onResponse);

        try {
          await page.goto(customLinkUrl, { waitUntil: 'domcontentloaded' });
          await page.waitForLoadState('networkidle', { timeout: 10000 }).catch(() => undefined);

          await this.sessionManager.assertAuthenticatedAndNoCaptcha(page, 'link-generator');
          await humanDelay();

          // 1. Fill Shopee product/shop URL
          await fillFirstVisible(
            page,
            [
              'textarea[placeholder*="https://shopee.vn"]',
              'textarea[placeholder*="link"]',
              'textarea[placeholder*="liên kết"]',
              'input[placeholder*="https://shopee.vn"]',
              'input[placeholder*="link"]',
              'textarea',
            ],
            normalizedUrl,
            'Original Shopee URL'
          );

          await humanDelay();

          // 2. Ensure Sub_id1 input is visible (expand custom parameters section if collapsed)
          const subIdSelectors = [
            'input[placeholder*="Sub_id1" i]',
            'input[name*="sub_id1" i]',
            'input[id*="sub_id1" i]',
            'input[placeholder*="Sub ID 1" i]',
            'input[placeholder*="sub_id" i]',
            'label:has-text("Sub_id1") >> xpath=following::input[1]',
            'div:has(> span:text-is("Sub_id1")) >> input',
          ];

          let subIdVisible = false;
          for (const sel of subIdSelectors) {
            if (await page.locator(sel).first().isVisible({ timeout: 800 }).catch(() => false)) {
              subIdVisible = true;
              break;
            }
          }

          if (!subIdVisible) {
            const expandTriggers = [
              'button:has-text("Sub_id")',
              'span:has-text("Sub_id")',
              'button:has-text("Thêm tham số")',
              'button:has-text("Custom")',
              'a:has-text("Sub_id")',
            ];
            for (const trigger of expandTriggers) {
              const btn = page.locator(trigger).first();
              if (await btn.isVisible({ timeout: 800 }).catch(() => false)) {
                await btn.click();
                await humanDelay();
                break;
              }
            }
          }

          await fillFirstVisible(page, subIdSelectors, input.subIdCode, 'Sub_id1');
          await humanDelay();

          // 3. Click "Lấy link" / "Get Link" button
          const submitSelectors = [
            'button:has-text("Lấy link")',
            'button:has-text("Get Link")',
            'button:has-text("Tạo link")',
            'button[type="submit"]',
          ];

          let clicked = false;
          for (const sel of submitSelectors) {
            const btn = page.locator(sel).first();
            if (await btn.isVisible({ timeout: 1500 }).catch(() => false)) {
              await btn.click();
              clicked = true;
              break;
            }
          }

          if (!clicked) {
            throw new ShopeeAutomationError('Could not locate "Lấy link" / "Get Link" button');
          }

          // 4. Wait for short link from API response or DOM
          const resultUrl = await this.waitForGeneratedShortUrl(
            page,
            () => capturedApiShortUrl
          );

          await this.sessionManager.assertAuthenticatedAndNoCaptcha(page, 'link-generator-result');
          await humanDelay();
          return resultUrl;
        } finally {
          page.off('response', onResponse);
        }
      }
    );

    logger.info(
      { normalizedUrl, shortAffUrl, subIdCode: input.subIdCode },
      'Generated Shopee affiliate short link'
    );

    return {
      normalizedUrl,
      shortAffUrl,
      subIdUsed: input.subIdCode,
    };
  }

  private async waitForGeneratedShortUrl(
    page: Page,
    getApiCapturedUrl: () => string | null
  ): Promise<string> {
    const deadline = Date.now() + 20_000;

    while (Date.now() < deadline) {
      const apiUrl = getApiCapturedUrl();
      if (apiUrl) {
        return apiUrl;
      }

      // Check DOM textareas, inputs, links, and modal content for https://s.shopee.vn/...
      const domUrl = await page
        .evaluate(() => {
          const regex = /https:\/\/(?:s\.shopee\.vn|shope\.ee|shp\.ee)\/[A-Za-z0-9_-]+/i;
          const inputs = Array.from(document.querySelectorAll('input, textarea'));
          for (const el of inputs) {
            const val = (el as HTMLInputElement | HTMLTextAreaElement).value ?? '';
            const match = val.match(regex);
            if (match) return match[0];
          }
          const bodyMatch = document.body.innerText.match(regex);
          return bodyMatch ? bodyMatch[0] : null;
        })
        .catch(() => null);

      if (domUrl) {
        return domUrl;
      }

      await new Promise((resolve) => setTimeout(resolve, 400));
    }

    throw new ShopeeAutomationError(
      'Timed out waiting for shortened Shopee affiliate URL (https://s.shopee.vn/...)'
    );
  }
}
