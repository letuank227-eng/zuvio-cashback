import { Router } from 'express';
import { z } from 'zod';
import { createTransactionRunner, type TransactionRunner } from '../db/pool.js';
import { UserRepository } from '../db/repositories/userRepository.js';
import { signAuthToken, verifyAuthToken } from '../services/authToken.js';
import { normalizeVietnameseName } from '../services/nameNormalizer.js';
import { OtpService } from '../services/otpService.js';
import { hashPin, verifyPin } from '../services/pinCrypto.js';
import { asyncHandler } from './middleware.js';

function normalizeVietnamPhone(raw: string): string {
  const digits = raw.replace(/[\s.-]/g, '').replace(/^\+84/, '0').replace(/^84/, '0');
  return digits;
}

const registerSchema = z.object({
  fullName: z
    .string()
    .trim()
    .min(2, 'Vui lòng nhập họ và tên (tối thiểu 2 ký tự).')
    .max(120, 'Họ và tên quá dài.'),
  phone: z
    .string()
    .trim()
    .transform(normalizeVietnamPhone)
    .refine(
      (val) => /^0(3|5|7|8|9)\d{8}$/.test(val),
      'Số điện thoại không hợp lệ (gồm 10 số Việt Nam, ví dụ: 0912345678).'
    ),
  email: z.string().trim().email('Email không hợp lệ. Vui lòng kiểm tra lại.').max(255),
  password: z
    .string()
    .min(6, 'Mật khẩu phải có ít nhất 6 ký tự.')
    .max(128, 'Mật khẩu tối đa 128 ký tự.'),
  referralCode: z
    .string()
    .trim()
    .max(32, 'Mã giới thiệu quá dài.')
    .optional()
    .transform((v) => (v ? v.toUpperCase() : undefined)),
});

const loginSchema = z.object({
  email: z.string().trim().email('Email không hợp lệ. Vui lòng kiểm tra lại.'),
  password: z.string().min(1, 'Vui lòng nhập mật khẩu.'),
});

const verifyOtpSchema = z.object({
  otpSessionId: z.string().trim().min(1, 'Thiếu phiên xác thực OTP.'),
  otp: z.string().trim().regex(/^\d{6}$/, 'Mã OTP phải gồm đúng 6 chữ số.'),
});

export function createAuthRoutes(deps: {
  userRepo?: UserRepository;
  otpService?: OtpService;
  txRunner?: TransactionRunner;
} = {}): Router {
  const router = Router();
  const userRepo = deps.userRepo ?? new UserRepository();
  const otpService = deps.otpService ?? new OtpService();
  const txRunner = deps.txRunner ?? (deps.userRepo ? null : createTransactionRunner());

  async function createUserWithReferral(input: {
    email: string;
    phone: string;
    fullName: string;
    passwordHash: string;
    referredByUserId?: number | null;
  }) {
    const run = async (client?: Parameters<UserRepository['create']>[1]) => {
      const created = await userRepo.create(input, client);
      if (input.referredByUserId) {
        await userRepo.createPendingReferralReward?.(input.referredByUserId, created.id, client);
      }
      return created;
    };

    if (txRunner) {
      return txRunner.withTransaction((client) => run(client));
    }
    return run();
  }

  router.post(
    '/api/auth/register/request-otp',
    asyncHandler(async (req, res) => {
      const payload = registerSchema.parse(req.body);
      const existingEmail = await userRepo.findByEmail(payload.email);
      if (existingEmail) {
        res.status(409).json({
          error: 'Email này đã được đăng ký. Vui lòng chuyển sang tab Đăng nhập!',
        });
        return;
      }

      const existingPhone = await userRepo.findByPhone(payload.phone);
      if (existingPhone) {
        res.status(409).json({
          error: 'Số điện thoại này đã được dùng để đăng ký tài khoản khác.',
        });
        return;
      }

      const normalizedName = normalizeVietnameseName(payload.fullName);
      if (normalizedName.length < 2) {
        res.status(400).json({ error: 'Vui lòng nhập họ và tên hợp lệ (tối thiểu 2 ký tự).' });
        return;
      }

      let referredByUserId: number | null = null;
      if (payload.referralCode) {
        const referrer = await userRepo.findByReferralCode(payload.referralCode);
        if (!referrer) {
          res.status(400).json({
            error: 'Mã giới thiệu không tồn tại. Vui lòng kiểm tra lại hoặc để trống.',
          });
          return;
        }
        referredByUserId = referrer.id;
      }

      const { otpSessionId, otpCode, expiresInSeconds } = otpService.createRegistrationSession({
        fullName: normalizedName,
        phone: payload.phone,
        email: payload.email,
        password: payload.password,
        referredByUserId,
      });

      const maskedPhone = `${payload.phone.slice(0, 4)}***${payload.phone.slice(-3)}`;
      res.status(200).json({
        otpSessionId,
        maskedPhone,
        expiresInSeconds,
        // Note: When a live SMS gateway (eSMS/ZNS) is configured, omit demoOtp and dispatch SMS here
        demoOtp: otpCode,
      });
    })
  );

  router.post(
    '/api/auth/register/verify-otp',
    asyncHandler(async (req, res) => {
      const payload = verifyOtpSchema.parse(req.body);
      const result = otpService.verifyRegistrationOtp(payload.otpSessionId, payload.otp);
      if (!result.ok) {
        res.status(400).json({ error: result.error });
        return;
      }

      const reg = result.registration;
      const existingEmail = await userRepo.findByEmail(reg.email);
      if (existingEmail) {
        res.status(409).json({
          error: 'Email này đã được đăng ký. Vui lòng chuyển sang tab Đăng nhập!',
        });
        return;
      }
      const existingPhone = await userRepo.findByPhone(reg.phone);
      if (existingPhone) {
        res.status(409).json({
          error: 'Số điện thoại này đã được dùng để đăng ký tài khoản khác.',
        });
        return;
      }

      const user = await createUserWithReferral({
        email: reg.email,
        phone: reg.phone,
        fullName: reg.fullName,
        passwordHash: reg.passwordHash,
        referredByUserId: reg.referredByUserId ?? null,
      });

      const token = signAuthToken(user.id, user.email);
      res.status(201).json({ token, user });
    })
  );

  router.post(
    '/api/auth/register',
    asyncHandler(async (req, res) => {
      const payload = registerSchema.parse(req.body);
      const existing = await userRepo.findByEmail(payload.email);
      if (existing) {
        res.status(409).json({
          error: 'Email này đã được đăng ký. Vui lòng chuyển sang tab Đăng nhập!',
        });
        return;
      }

      const existingPhone = await userRepo.findByPhone(payload.phone);
      if (existingPhone) {
        res.status(409).json({
          error: 'Số điện thoại này đã được dùng để đăng ký tài khoản khác.',
        });
        return;
      }

      const normalizedName = normalizeVietnameseName(payload.fullName);
      if (normalizedName.length < 2) {
        res.status(400).json({ error: 'Vui lòng nhập họ và tên hợp lệ (tối thiểu 2 ký tự).' });
        return;
      }

      let referredByUserId: number | null = null;
      if (payload.referralCode) {
        const referrer = await userRepo.findByReferralCode(payload.referralCode);
        if (!referrer) {
          res.status(400).json({
            error: 'Mã giới thiệu không tồn tại. Vui lòng kiểm tra lại hoặc để trống.',
          });
          return;
        }
        referredByUserId = referrer.id;
      }

      const user = await createUserWithReferral({
        email: payload.email,
        phone: payload.phone,
        fullName: normalizedName,
        passwordHash: hashPin(payload.password),
        referredByUserId,
      });

      const token = signAuthToken(user.id, user.email);
      res.status(201).json({ token, user });
    })
  );

  router.post(
    '/api/auth/login',
    asyncHandler(async (req, res) => {
      const payload = loginSchema.parse(req.body);
      const authRecord = await userRepo.findAuthByEmail(payload.email);
      if (!authRecord || !authRecord.passwordHash) {
        res.status(401).json({ error: 'Email hoặc mật khẩu không chính xác.' });
        return;
      }

      if (!verifyPin(payload.password, authRecord.passwordHash)) {
        res.status(401).json({ error: 'Email hoặc mật khẩu không chính xác.' });
        return;
      }

      const token = signAuthToken(authRecord.user.id, authRecord.user.email);
      res.json({ token, user: authRecord.user });
    })
  );

  router.get(
    '/api/auth/me',
    asyncHandler(async (req, res) => {
      const authHeader = req.header('authorization') ?? '';
      const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
      if (!token) {
        res.status(401).json({ error: 'Vui lòng đăng nhập để tiếp tục.' });
        return;
      }

      const decoded = verifyAuthToken(token);
      if (!decoded) {
        res.status(401).json({ error: 'Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.' });
        return;
      }

      const user = await userRepo.findById(decoded.userId);
      if (!user) {
        res.status(401).json({ error: 'Tài khoản không tồn tại. Vui lòng đăng nhập lại.' });
        return;
      }

      res.json(user);
    })
  );

  return router;
}
