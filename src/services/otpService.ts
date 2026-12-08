import { randomInt, randomUUID } from 'node:crypto';
import { hashPin, verifyPin } from './pinCrypto.js';

export interface PendingRegistrationSession {
  otpSessionId: string;
  fullName: string;
  phone: string;
  email: string;
  passwordHash: string;
  referredByUserId?: number | null;
  otpHash: string;
  expiresAt: number;
  attemptsLeft: number;
}

export class OtpService {
  private readonly sessions = new Map<string, PendingRegistrationSession>();

  createRegistrationSession(input: {
    fullName: string;
    phone: string;
    email: string;
    password: string;
    referredByUserId?: number | null;
    ttlSeconds?: number;
  }): { otpSessionId: string; otpCode: string; expiresInSeconds: number } {
    this.cleanupExpired();

    const otpCode = String(randomInt(100000, 1000000));
    const otpSessionId = randomUUID();
    const ttlSeconds = input.ttlSeconds ?? 180;

    this.sessions.set(otpSessionId, {
      otpSessionId,
      fullName: input.fullName,
      phone: input.phone,
      email: input.email,
      passwordHash: hashPin(input.password),
      referredByUserId: input.referredByUserId ?? null,
      otpHash: hashPin(otpCode),
      expiresAt: Date.now() + ttlSeconds * 1000,
      attemptsLeft: 5,
    });

    return { otpSessionId, otpCode, expiresInSeconds: ttlSeconds };
  }

  verifyRegistrationOtp(
    otpSessionId: string,
    otpCode: string
  ):
    | { ok: true; registration: PendingRegistrationSession }
    | { ok: false; error: string } {
    const session = this.sessions.get(otpSessionId);
    if (!session) {
      return { ok: false, error: 'Phiên xác thực OTP không tồn tại hoặc đã hết hạn. Vui lòng đăng ký lại.' };
    }

    if (Date.now() > session.expiresAt) {
      this.sessions.delete(otpSessionId);
      return { ok: false, error: 'Mã OTP đã hết hạn. Vui lòng bấm gửi lại mã mới!' };
    }

    if (session.attemptsLeft <= 0) {
      this.sessions.delete(otpSessionId);
      return { ok: false, error: 'Bạn đã nhập sai quá 5 lần. Vui lòng bấm gửi lại mã mới!' };
    }

    if (!verifyPin(otpCode, session.otpHash)) {
      session.attemptsLeft -= 1;
      if (session.attemptsLeft <= 0) {
        this.sessions.delete(otpSessionId);
        return { ok: false, error: 'Bạn đã nhập sai quá 5 lần. Vui lòng bấm gửi lại mã mới!' };
      }
      return {
        ok: false,
        error: `Mã OTP không chính xác (còn ${session.attemptsLeft} lần thử).`,
      };
    }

    this.sessions.delete(otpSessionId);
    return { ok: true, registration: session };
  }

  private cleanupExpired(): void {
    const now = Date.now();
    for (const [id, s] of this.sessions.entries()) {
      if (now > s.expiresAt) {
        this.sessions.delete(id);
      }
    }
  }
}
