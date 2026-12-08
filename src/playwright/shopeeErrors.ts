export class SessionExpiredError extends Error {
  public readonly code = 'SESSION_EXPIRED' as const;
  public readonly unrecoverable = true;

  constructor(
    message = 'Shopee Affiliate session has expired or is not logged in',
    public readonly alertSent = false
  ) {
    super(message);
    this.name = 'SessionExpiredError';
  }
}

export class CaptchaDetectedError extends Error {
  public readonly code = 'CAPTCHA_DETECTED' as const;
  public readonly unrecoverable = true;

  constructor(
    message = 'Captcha or anti-bot verification detected on Shopee Affiliate',
    public readonly alertSent = false
  ) {
    super(message);
    this.name = 'CaptchaDetectedError';
  }
}

export class ShopeeAutomationError extends Error {
  public readonly code = 'AUTOMATION_ERROR' as const;
  public readonly unrecoverable = false;

  constructor(message: string) {
    super(message);
    this.name = 'ShopeeAutomationError';
  }
}

export function isUnrecoverableShopeeError(err: unknown): boolean {
  return err instanceof SessionExpiredError || err instanceof CaptchaDetectedError;
}
