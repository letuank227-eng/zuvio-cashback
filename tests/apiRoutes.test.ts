import type { AddressInfo } from 'node:net';
import type { Queue } from 'bullmq';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import type { AffiliateLinkRepository } from '../src/db/repositories/affiliateLinkRepository.js';
import type { UserRepository } from '../src/db/repositories/userRepository.js';
import type { ShopeeHealthChecker } from '../src/playwright/shopeeHealthChecker.js';
import type {
  ConversionSyncJobData,
  ConversionSyncJobResult,
} from '../src/queues/conversionSyncQueue.js';
import type { LinkGenerateJobData, LinkGenerateJobResult } from '../src/queues/linkGeneratorQueue.js';

describe('HTTP API routes', () => {
  let baseUrl = '';
  let closeServer: () => Promise<void>;

  const fakeUserRepo = {
    async findById(id: number) {
      if (id !== 1) return null;
      return {
        id: 1,
        email: 'buyer@example.com',
        subIdCode: 'u1001',
        pendingBalance: 7000,
        availableBalance: 14000,
        bankInfo: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      };
    },
  } as unknown as UserRepository;

  const fakeLinkRepo = {
    async findLatestByUserAndOriginalUrl() {
      return null;
    },
  } as unknown as AffiliateLinkRepository;

  const linkQueueAdd = vi.fn(async () => ({ id: 'job-123' }));
  const fakeLinkQueue = {
    add: linkQueueAdd,
    getJob: vi.fn(async (id: string) =>
      id === 'job-123'
        ? {
            id: 'job-123',
            getState: async () => 'completed',
            returnvalue: {
              linkId: 10,
              originalUrl: 'https://shopee.vn/Item-i.1.2',
              shortAffUrl: 'https://s.shopee.vn/abc',
              subIdUsed: 'u1001',
              cached: false,
            },
            failedReason: null,
          }
        : null
    ),
  } as unknown as Queue<LinkGenerateJobData, LinkGenerateJobResult>;

  const fakeSyncQueue = {
    add: vi.fn(async () => ({ id: 'sync-1' })),
    getJob: vi.fn(async () => null),
  } as unknown as Queue<ConversionSyncJobData, ConversionSyncJobResult>;

  const fakeHealthChecker = {
    getLastSnapshot: vi.fn(async () => ({
      status: 'ALIVE' as const,
      checkedAt: new Date().toISOString(),
      reason: 'ok',
      targetUrl: 'https://affiliate.shopee.vn/offer/custom_link',
      storageState: {
        exists: true,
        cookieCount: 4,
        shopeeCookieCount: 4,
        hasAuthCookie: true,
        earliestAuthExpiryMs: null,
        expiredAuthCookieNames: [],
      },
      alertSent: false,
    })),
    checkSession: vi.fn(async () => ({
      status: 'ALIVE' as const,
      checkedAt: new Date().toISOString(),
      reason: 'verified',
      targetUrl: 'https://affiliate.shopee.vn/offer/custom_link',
      storageState: {
        exists: true,
        cookieCount: 4,
        shopeeCookieCount: 4,
        hasAuthCookie: true,
        earliestAuthExpiryMs: null,
        expiredAuthCookieNames: [],
      },
      alertSent: false,
    })),
  } as unknown as ShopeeHealthChecker;

  beforeAll(async () => {
    const app = createApp({
      healthChecker: fakeHealthChecker,
      linkQueue: fakeLinkQueue,
      conversionSyncQueue: fakeSyncQueue,
      userRepo: fakeUserRepo,
      linkRepo: fakeLinkRepo,
      checkDatabase: async () => true,
      checkRedis: async () => true,
    });

    const server = await new Promise<import('node:http').Server>((resolve) => {
      const s = app.listen(0, () => resolve(s));
    });
    const addr = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${addr.port}`;
    closeServer = () => new Promise((resolve) => server.close(() => resolve()));
  });

  afterAll(async () => {
    await closeServer();
  });

  it('GET /health returns 200 with DB/Redis/Session status', async () => {
    const res = await fetch(`${baseUrl}/health`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { status: string; postgres: string; redis: string };
    expect(body.status).toBe('ok');
    expect(body.postgres).toBe('up');
    expect(body.redis).toBe('up');
  });

  it('POST /api/links/generate normalizes URL and enqueues BullMQ job', async () => {
    const res = await fetch(`${baseUrl}/api/links/generate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        userId: 1,
        originalUrl: 'https://shopee.vn/Item-i.1.2?sp_atk=junk&utm_source=ads',
      }),
    });
    expect(res.status).toBe(202);
    const body = (await res.json()) as {
      jobId: string;
      normalizedUrl: string;
      subIdUsed: string;
    };
    expect(body.jobId).toBe('job-123');
    expect(body.normalizedUrl).toBe('https://shopee.vn/Item-i.1.2');
    expect(body.subIdUsed).toBe('u1001');
  });

  it('POST /api/links/generate rejects non-Shopee URLs with 400', async () => {
    const res = await fetch(`${baseUrl}/api/links/generate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        userId: 1,
        originalUrl: 'https://google.com/search?q=shopee',
      }),
    });
    expect(res.status).toBe(400);
  });

  it('GET /api/links/jobs/:jobId returns job status and generated link', async () => {
    const res = await fetch(`${baseUrl}/api/links/jobs/job-123`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      state: string;
      result: { shortAffUrl: string };
    };
    expect(body.state).toBe('completed');
    expect(body.result.shortAffUrl).toBe('https://s.shopee.vn/abc');
  });
});
