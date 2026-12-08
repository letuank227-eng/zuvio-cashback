import { Router } from 'express';
import { z } from 'zod';
import { AuditLogRepository } from '../db/repositories/auditLogRepository.js';
import { REFERRAL_REWARD_VND, UserRepository } from '../db/repositories/userRepository.js';
import { normalizeVietnameseName } from '../services/nameNormalizer.js';
import { hashPin, verifyPin } from '../services/pinCrypto.js';
import { asyncHandler, parsePositiveIntParam } from './middleware.js';

const bankInfoSchema = z.object({
  bankName: z.string().trim().min(2).max(120),
  accountNumber: z.string().trim().min(4).max(40),
  accountHolder: z.string().trim().min(2).max(120),
  branch: z.string().trim().max(120).optional(),
});

const updateBankWithPinSchema = bankInfoSchema.extend({
  pin: z.string().trim().regex(/^\d{6}$/, 'Mã PIN phải gồm đúng 6 chữ số'),
});

const createUserSchema = z.object({
  email: z.string().trim().email().max(255),
  subIdCode: z
    .string()
    .trim()
    .regex(/^[a-zA-Z0-9_-]{3,64}$/, 'subIdCode must be 3-64 alphanumeric/underscore/hyphen characters')
    .optional(),
  bankInfo: bankInfoSchema.nullable().optional(),
});

export function createUserRoutes(deps: {
  userRepo?: UserRepository;
  auditLogRepo?: AuditLogRepository;
} = {}): Router {
  const router = Router();
  const userRepo = deps.userRepo ?? new UserRepository();
  const auditLogRepo = deps.auditLogRepo ?? (deps.userRepo ? null : new AuditLogRepository());

  router.post(
    '/api/users',
    asyncHandler(async (req, res) => {
      const payload = createUserSchema.parse(req.body);
      const user = await userRepo.create({
        email: payload.email,
        subIdCode: payload.subIdCode,
        bankInfo: payload.bankInfo ?? null,
      });
      res.status(201).json(user);
    })
  );

  router.get(
    '/api/users/:id',
    asyncHandler(async (req, res) => {
      const id = parsePositiveIntParam(req.params.id, 'user id');
      const user = await userRepo.findById(id);
      if (!user) {
        res.status(404).json({ error: 'Không tìm thấy tài khoản người dùng.' });
        return;
      }
      res.json(user);
    })
  );

  router.patch(
    '/api/users/:id/bank-info',
    asyncHandler(async (req, res) => {
      const id = parsePositiveIntParam(req.params.id, 'user id');
      const payload = updateBankWithPinSchema.parse(req.body);
      const user = await userRepo.findById(id);
      if (!user) {
        res.status(404).json({ error: 'Không tìm thấy tài khoản người dùng.' });
        return;
      }

      const normalizedHolder = normalizeVietnameseName(payload.accountHolder);
      if (user.fullName) {
        const expectedName = normalizeVietnameseName(user.fullName);
        if (normalizedHolder !== expectedName) {
          res.status(400).json({
            error: `Tên chủ tài khoản ngân hàng phải trùng khớp với họ tên đã đăng ký (${expectedName}).`,
          });
          return;
        }
      }

      const bankInfo = {
        bankName: payload.bankName,
        accountNumber: payload.accountNumber,
        accountHolder: normalizedHolder,
        ...(payload.branch ? { branch: payload.branch } : {}),
      };

      const existingPinHash = await userRepo.findPinHashById(id);
      if (existingPinHash) {
        if (!verifyPin(payload.pin, existingPinHash)) {
          res.status(403).json({ error: 'Mã PIN không chính xác. Vui lòng nhập lại!' });
          return;
        }
        const updated = await userRepo.updateBankInfo(id, bankInfo);
        await auditLogRepo
          ?.log({
            userId: id,
            action: 'BANK_INFO_UPDATED',
            actor: 'user',
            details: {
              previousBankInfo: user.bankInfo ?? null,
              newBankInfo: bankInfo,
            },
          })
          .catch(() => {});
        res.json(updated);
        return;
      }

      const updated = await userRepo.setPinAndBankInfo(id, bankInfo, hashPin(payload.pin));
      await auditLogRepo
        ?.log({
          userId: id,
          action: 'BANK_INFO_UPDATED',
          actor: 'user',
          details: {
            previousBankInfo: user.bankInfo ?? null,
            newBankInfo: bankInfo,
            pinInitialized: true,
          },
        })
        .catch(() => {});
      res.json(updated);
    })
  );

  router.get(
    '/api/users/:id/referrals',
    asyncHandler(async (req, res) => {
      const id = parsePositiveIntParam(req.params.id, 'user id');
      const user = await userRepo.findById(id);
      if (!user) {
        res.status(404).json({ error: 'Không tìm thấy tài khoản người dùng.' });
        return;
      }
      const items = await userRepo.listReferralsByUserId(id);
      const referralCode = user.referralCode ?? `ZV${user.subIdCode.toUpperCase()}`;
      const pendingRewardTotal = items
        .filter((i) => i.rewardStatus === 'pending')
        .reduce((sum, i) => sum + i.rewardAmount, 0);
      const approvedRewardTotal = items
        .filter((i) => i.rewardStatus === 'approved')
        .reduce((sum, i) => sum + i.rewardAmount, 0);

      res.json({
        referralCode,
        rewardPerReferral: REFERRAL_REWARD_VND,
        totalReferred: items.length,
        pendingRewardTotal,
        approvedRewardTotal,
        items,
      });
    })
  );

  return router;
}
