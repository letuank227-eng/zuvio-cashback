import readline from 'node:readline';
import { env } from '../config/env.js';
import { logger } from '../config/logger.js';
import { ShopeeSessionManager } from '../playwright/shopeeSessionManager.js';

async function waitForEnterOrClose(
  promptText: string,
  onWindowClosed: Promise<void>
): Promise<'enter' | 'closed'> {
  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
  });

  const enterPromise = new Promise<'enter'>((resolve) => {
    rl.question(promptText, () => {
      resolve('enter');
    });
  });

  const closedPromise = onWindowClosed.then(() => 'closed' as const);
  const outcome = await Promise.race([enterPromise, closedPromise]);
  rl.close();
  return outcome;
}

async function main() {
  const sessionManager = new ShopeeSessionManager({ headless: false });
  logger.info(
    {
      userDataDir: env.RESOLVED_USER_DATA_DIR,
      storageStatePath: env.RESOLVED_STORAGE_STATE_PATH,
    },
    'Opening headful Chromium browser for manual Shopee Affiliate login...'
  );

  const context = await sessionManager.launchContext(false);
  let contextClosed = false;
  let resolveClosed!: () => void;
  const closedPromise = new Promise<void>((resolve) => {
    resolveClosed = resolve;
  });

  context.on('close', () => {
    contextClosed = true;
    resolveClosed();
  });

  const pollTimer = setInterval(async () => {
    if (contextClosed) return;
    try {
      const pages = context.pages();
      const activeUrl = pages[0]?.url() ?? '';
      const cookies = await context.cookies();
      const hasAuthCookie = cookies.some(
        (c) => c.domain.includes('shopee') && ['SPC_EC', 'SPC_U', 'SPC_ST'].includes(c.name)
      );
      if (
        hasAuthCookie &&
        activeUrl.includes('affiliate.shopee.') &&
        !activeUrl.includes('login') &&
        !activeUrl.includes('signin')
      ) {
        await sessionManager.saveStorageState(context);
      }
    } catch {
      // Ignore transient errors while user navigates/logs in
    }
  }, 3000);

  try {
    const page = context.pages()[0] ?? (await context.newPage());
    await page.goto(`${env.SHOPEE_AFFILIATE_BASE_URL}/offer/custom_link`, {
      waitUntil: 'domcontentloaded',
    });

    const outcome = await waitForEnterOrClose(
      '\n>>> Complete Shopee Affiliate login (and any OTP/QR/Captcha) in the Chromium window, then press ENTER here (or tell the assistant) to save storageState.json... ',
      closedPromise
    );

    if (outcome === 'enter' && !contextClosed) {
      await sessionManager.saveStorageState(context);
    }

    const inspection = await sessionManager.inspectStorageState();
    logger.info({ inspection, outcome }, 'Shopee Affiliate login session check complete');
  } finally {
    clearInterval(pollTimer);
    if (!contextClosed) {
      await context.close();
    }
  }
}

main().catch((err) => {
  logger.error({ err }, 'Manual Shopee login helper failed');
  process.exit(1);
});
