export type OrderStatus = 'PENDING' | 'APPROVED' | 'REJECTED';
export type WithdrawalStatus = 'REQUESTED' | 'PAID' | 'CANCELLED';

export interface BankInfo {
  bankName: string;
  accountNumber: string;
  accountHolder: string;
  branch?: string;
}

export interface UserRecord {
  id: number;
  email: string;
  phone?: string | null;
  fullName?: string | null;
  subIdCode: string;
  referralCode?: string | null;
  referredByUserId?: number | null;
  pendingBalance: number;
  availableBalance: number;
  bankInfo: BankInfo | null;
  hasPin?: boolean;
  createdAt: Date;
  updatedAt: Date;
}

export interface AffiliateLinkRecord {
  id: number;
  userId: number;
  originalUrl: string;
  shortAffUrl: string;
  subIdUsed: string;
  createdAt: Date;
}

export interface OrderRecord {
  id: number;
  shopeeOrderId: string;
  userId: number;
  subId: string;
  orderAmount: number;
  totalCommission: number;
  userCashback: number;
  status: OrderStatus;
  rawStatus: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface WithdrawalRecord {
  id: number;
  userId: number;
  amount: number;
  status: WithdrawalStatus;
  bankInfoSnapshot: BankInfo | null;
  createdAt: Date;
  updatedAt: Date;
}

export function roundMoney(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

export function parseDbMoney(value: string | number | null | undefined): number {
  if (value === null || value === undefined) return 0;
  const parsed = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(parsed) ? roundMoney(parsed) : 0;
}
