import type { Queue, QueueEvents } from 'bullmq';
import { AccesstradeClient } from '../accesstrade/accesstradeClient.js';
import { AccesstradeConversionFetcher } from '../accesstrade/accesstradeConversionFetcher.js';
import { AccesstradeLinkService } from '../accesstrade/accesstradeLinkService.js';
import { createApp } from '../app.js';
import { env } from '../config/env.js';
import { logger } from '../config/logger.js';
import type { AffiliateLinkRepository } from '../db/repositories/affiliateLinkRepository.js';
import type { OrderRepository } from '../db/repositories/orderRepository.js';
import type { UserRepository } from '../db/repositories/userRepository.js';
import type { WithdrawalRepository } from '../db/repositories/withdrawalRepository.js';
import type { AffiliateLinkRecord, OrderRecord, UserRecord, WithdrawalRecord } from '../db/types.js';
import type { ShopeeHealthChecker } from '../playwright/shopeeHealthChecker.js';
import type { ConversionSyncJobData, ConversionSyncJobResult } from '../queues/conversionSyncQueue.js';
import type { LinkGenerateJobData, LinkGenerateJobResult } from '../queues/linkGeneratorQueue.js';
import type { WithdrawalService } from '../services/withdrawalService.js';

const demoUser: UserRecord = {
  id: 1,
  email: 'demo.cashback@hoantien.vn',
  subIdCode: 'u1001',
  pendingBalance: 42000,
  availableBalance: 185000,
  bankInfo: {
    bankName: 'Vietcombank',
    accountNumber: '0123456789',
    accountHolder: 'NGUYEN VAN A',
  },
  createdAt: new Date(),
  updatedAt: new Date(),
};

const hasRealToken = Boolean(env.ACCESSTRADE_API_TOKEN);
const realClient = hasRealToken ? new AccesstradeClient() : null;
const realLinkService = realClient ? new AccesstradeLinkService(realClient) : null;
const realConversionFetcher = realClient ? new AccesstradeConversionFetcher(realClient) : null;

const demoLinks: AffiliateLinkRecord[] = hasRealToken
  ? []
  : [
      {
        id: 1,
        userId: 1,
        originalUrl: 'https://shopee.vn/Tai-nghe-Bluetooth-i.12345.67890',
        shortAffUrl: 'https://go.isclix.com/deep_link/demo?sub1=u1001',
        subIdUsed: 'u1001',
        createdAt: new Date(Date.now() - 3600_000),
      },
      {
        id: 2,
        userId: 1,
        originalUrl: 'https://www.lazada.vn/products/ban-phim-co-i998877.html',
        shortAffUrl: 'https://go.isclix.com/deep_link/lzd?sub1=u1001',
        subIdUsed: 'u1001',
        createdAt: new Date(Date.now() - 7200_000),
      },
    ];

const demoOrders: OrderRecord[] = [
  {
    id: 1,
    shopeeOrderId: '241207AT99881',
    userId: 1,
    subId: 'u1001',
    orderAmount: 850000,
    totalCommission: 60000,
    userCashback: 42000,
    status: 'PENDING',
    rawStatus: 'pending:1',
    createdAt: new Date(Date.now() - 3000_000),
    updatedAt: new Date(Date.now() - 1800_000),
  },
  {
    id: 2,
    shopeeOrderId: '241201AT77662',
    userId: 1,
    subId: 'u1001',
    orderAmount: 2650000,
    totalCommission: 264285,
    userCashback: 185000,
    status: 'APPROVED',
    rawStatus: 'approved:1',
    createdAt: new Date(Date.now() - 5 * 86400_000),
    updatedAt: new Date(Date.now() - 86400_000),
  },
  {
    id: 3,
    shopeeOrderId: '241128AT55443',
    userId: 1,
    subId: 'u1001',
    orderAmount: 320000,
    totalCommission: 19200,
    userCashback: 13440,
    status: 'REJECTED',
    rawStatus: 'rejected:1',
    createdAt: new Date(Date.now() - 8 * 86400_000),
    updatedAt: new Date(Date.now() - 6 * 86400_000),
  },
];

const demoWithdrawals: WithdrawalRecord[] = [];

const userRepo = {
  findById: async (id: number) => (id === 1 ? demoUser : null),
  updateBankInfo: async (id: number, bankInfo: UserRecord['bankInfo']) => {
    if (id !== 1) return null;
    demoUser.bankInfo = bankInfo;
    return demoUser;
  },
} as unknown as UserRepository;

const linkRepo = {
  findLatestByUserAndOriginalUrl: async (userId: number, url: string) =>
    demoLinks.find((l) => l.userId === userId && l.originalUrl === url) ?? null,
  listByUserId: async (userId: number) => demoLinks.filter((l) => l.userId === userId),
} as unknown as AffiliateLinkRepository;

const orderRepo = {
  listByUserId: async (userId: number, opts: { status?: string } = {}) =>
    demoOrders.filter((o) => o.userId === userId && (!opts.status || o.status === opts.status)),
} as unknown as OrderRepository;

const withdrawalRepo = {
  listByUserId: async (userId: number) => demoWithdrawals.filter((w) => w.userId === userId),
} as unknown as WithdrawalRepository;

const withdrawalService = {
  requestWithdrawal: async (input: { userId: number; amount: number }) => {
    if (input.amount > demoUser.availableBalance) {
      const err = new Error('Insufficient available balance') as Error & { statusCode?: number };
      err.statusCode = 400;
      throw err;
    }
    demoUser.availableBalance -= input.amount;
    const w: WithdrawalRecord = {
      id: demoWithdrawals.length + 1,
      userId: input.userId,
      amount: input.amount,
      status: 'REQUESTED',
      bankInfoSnapshot: demoUser.bankInfo,
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    demoWithdrawals.unshift(w);
    return w;
  },
} as unknown as WithdrawalService;

const linkQueue = {
  add: async (_name: string, data: LinkGenerateJobData) => {
    const generated = realLinkService
      ? await realLinkService.generateLink({
          originalUrl: data.originalUrl,
          subIdCode: data.subIdCode,
          campaignId: data.campaignId,
        })
      : null;

    const newLink: AffiliateLinkRecord = {
      id: demoLinks.length + 1,
      userId: data.userId,
      originalUrl: generated?.normalizedUrl ?? data.originalUrl,
      shortAffUrl:
        generated?.shortAffUrl ??
        `https://go.isclix.com/deep_link/demo-${Date.now().toString(36)}?sub1=${data.subIdCode}`,
      subIdUsed: data.subIdCode,
      createdAt: new Date(),
    };
    demoLinks.unshift(newLink);
    return {
      id: `job-${newLink.id}`,
      waitUntilFinished: async (): Promise<LinkGenerateJobResult> => ({
        linkId: newLink.id,
        originalUrl: newLink.originalUrl,
        shortAffUrl: newLink.shortAffUrl,
        subIdUsed: newLink.subIdUsed,
        cached: false,
      }),
    };
  },
} as unknown as Queue<LinkGenerateJobData, LinkGenerateJobResult>;

const conversionSyncQueue = {
  add: async () => {
    if (realConversionFetcher) {
      const fetched = await realConversionFetcher.fetchConversions();
      logger.info({ count: fetched.rows.length, source: fetched.source }, 'Live ACCESSTRADE sync fetched');
    }
    return { id: `sync-${Date.now()}` };
  },
} as unknown as Queue<ConversionSyncJobData, ConversionSyncJobResult>;

const accesstradeClient = (realClient ?? {
  getCashbackCampaigns: async () => ({
    data: [
      { campaign_id: 'shopee_vn', category_name: 'Shopee Việt Nam', min_commission: 2.5, max_commission: 12.0 },
      { campaign_id: 'lazada_vn', category_name: 'Lazada Mall & Marketplace', min_commission: 3.0, max_commission: 10.5 },
      { campaign_id: 'tiki_vn', category_name: 'Tiki Trading', min_commission: 2.0, max_commission: 8.0 },
      { campaign_id: 'tiktokshop', category_name: 'TikTok Shop Affiliate', min_commission: 4.0, max_commission: 18.0 },
    ],
  }),
  getVoucherKeywords: async () => ({
    data: [
      { id: 'shopee-freeship', icon_text: 'Shopee Freeship Extra', total_offer: 14 },
      { id: 'lazada-flash', icon_text: 'Lazada Flash Sale', total_offer: 9 },
      { id: 'tiki-now', icon_text: 'Mã TikiNOW 50K', total_offer: 6 },
    ],
  }),
  searchTikTokProducts: async (params: { title_keywords?: string }) => ({
    data: {
      products: [
        { title: `${params.title_keywords || 'Tai nghe'} Bluetooth TWS Pro`, price: 249000, commission_rate: '12%' },
        { title: `${params.title_keywords || 'Tai nghe'} Gaming Chống Ồn`, price: 389000, commission_rate: '15%' },
      ],
    },
  }),
}) as unknown as AccesstradeClient;

const healthChecker = {
  getLastSnapshot: () => ({ status: 'ALIVE', checkedAt: new Date().toISOString() }),
} as unknown as ShopeeHealthChecker;

const app = createApp({
  healthChecker,
  linkQueue,
  linkQueueEvents: {} as QueueEvents,
  conversionSyncQueue,
  accesstradeClient,
  userRepo,
  linkRepo,
  orderRepo,
  withdrawalRepo,
  withdrawalService,
  checkDatabase: async () => true,
  checkRedis: async () => true,
});

const port = env.PORT;
app.listen(port, () => {
  logger.info({ port }, `HoanTien Preview UI running at http://localhost:${port}`);
});
