import { AccesstradeConversionFetcher } from '../accesstrade/accesstradeConversionFetcher.js';
import { env } from '../config/env.js';
import { logger } from '../config/logger.js';
import { ConversionSyncService, type ConversionSyncSummary } from './conversionSyncService.js';

export interface ImmediateSyncResult {
  synced: boolean;
  reason?: string;
  syncedAt: string;
  summary?: ConversionSyncSummary;
  error?: string;
}

const AUTO_COOLDOWN_MS = 15_000;
const FORCE_COOLDOWN_MS = 5_000;
const SYNC_TIMEOUT_MS = 8_000;

let lastSyncedAtMs = 0;
let lastSummary: ConversionSyncSummary | undefined;
let inFlightPromise: Promise<ImmediateSyncResult> | null = null;

export function resetImmediateSyncStateForTest(): void {
  lastSyncedAtMs = 0;
  lastSummary = undefined;
  inFlightPromise = null;
}

export async function triggerImmediateAccesstradeSync(
  options: {
    force?: boolean;
    lookbackDays?: number;
    fetcher?: AccesstradeConversionFetcher;
    syncService?: ConversionSyncService;
  } = {}
): Promise<ImmediateSyncResult> {
  if (env.AFFILIATE_PROVIDER !== 'accesstrade' || !env.ACCESSTRADE_API_TOKEN) {
    return {
      synced: false,
      reason: 'accesstrade_not_configured',
      syncedAt: new Date(lastSyncedAtMs || Date.now()).toISOString(),
    };
  }

  const now = Date.now();
  const cooldownMs = options.force ? FORCE_COOLDOWN_MS : AUTO_COOLDOWN_MS;
  if (!inFlightPromise && lastSyncedAtMs > 0 && now - lastSyncedAtMs < cooldownMs) {
    return {
      synced: false,
      reason: 'cooldown',
      syncedAt: new Date(lastSyncedAtMs).toISOString(),
      summary: lastSummary,
    };
  }

  if (inFlightPromise) {
    return inFlightPromise;
  }

  const runSync = async (): Promise<ImmediateSyncResult> => {
    try {
      const lookbackDays = options.lookbackDays ?? (options.force ? 7 : 2);
      const fetcher =
        options.fetcher ??
        new AccesstradeConversionFetcher(undefined, env.ACCESSTRADE_SYNC_MODE, lookbackDays);
      const syncService = options.syncService ?? new ConversionSyncService();

      const fetched = await fetcher.fetchConversions();
      const summary = await syncService.syncConversions(fetched.rows);
      lastSyncedAtMs = Date.now();
      lastSummary = summary;

      return {
        synced: true,
        syncedAt: new Date(lastSyncedAtMs).toISOString(),
        summary,
      };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      logger.warn({ err }, 'Immediate ACCESSTRADE sync failed');
      return {
        synced: false,
        reason: 'error',
        syncedAt: new Date(lastSyncedAtMs || Date.now()).toISOString(),
        error: message,
      };
    } finally {
      inFlightPromise = null;
    }
  };

  inFlightPromise = runSync();

  return Promise.race([
    inFlightPromise,
    new Promise<ImmediateSyncResult>((resolve) => {
      setTimeout(() => {
        resolve({
          synced: false,
          reason: 'timeout',
          syncedAt: new Date(lastSyncedAtMs || Date.now()).toISOString(),
          summary: lastSummary,
        });
      }, SYNC_TIMEOUT_MS);
    }),
  ]);
}
