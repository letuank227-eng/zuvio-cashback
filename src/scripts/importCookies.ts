import fs from 'node:fs/promises';
import path from 'node:path';
import { env } from '../config/env.js';
import { logger } from '../config/logger.js';

export interface PlaywrightCookie {
  name: string;
  value: string;
  domain: string;
  path: string;
  expires: number;
  httpOnly: boolean;
  secure: boolean;
  sameSite: 'Strict' | 'Lax' | 'None';
}

function normalizeSameSite(raw: unknown): 'Strict' | 'Lax' | 'None' {
  if (typeof raw !== 'string') return 'Lax';
  const lower = raw.toLowerCase();
  if (lower === 'strict') return 'Strict';
  if (lower === 'none' || lower === 'no_restriction') return 'None';
  return 'Lax';
}

export function parseCookieHeaderToPlaywrightCookies(
  cookieHeader: string,
  domain = '.shopee.vn'
): PlaywrightCookie[] {
  const byName = new Map<string, PlaywrightCookie>();
  const parts = cookieHeader.split(';');

  for (const part of parts) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const eqIndex = trimmed.indexOf('=');
    if (eqIndex <= 0) continue;

    const name = trimmed.slice(0, eqIndex).trim();
    const value = trimmed.slice(eqIndex + 1).trim();
    if (!name) continue;

    byName.set(name, {
      name,
      value,
      domain,
      path: '/',
      expires: -1,
      httpOnly: false,
      secure: true,
      sameSite: 'Lax',
    });
  }

  return Array.from(byName.values());
}

export function normalizeCookieEditorJson(rawJson: unknown): PlaywrightCookie[] {
  if (!Array.isArray(rawJson)) {
    throw new Error('Expected JSON array of cookies from Cookie-Editor');
  }

  return rawJson
    .filter((c): c is Record<string, unknown> => Boolean(c && typeof c === 'object'))
    .map((c) => ({
      name: String(c.name ?? ''),
      value: String(c.value ?? ''),
      domain: String(c.domain ?? '.shopee.vn'),
      path: String(c.path ?? '/'),
      expires:
        typeof c.expirationDate === 'number' && c.expirationDate > 0
          ? Math.floor(c.expirationDate)
          : typeof c.expires === 'number'
            ? Math.floor(c.expires)
            : -1,
      httpOnly: Boolean(c.httpOnly),
      secure: c.secure === undefined ? true : Boolean(c.secure),
      sameSite: normalizeSameSite(c.sameSite),
    }))
    .filter((c) => Boolean(c.name));
}

export async function writeStorageStateFromCookies(
  cookies: PlaywrightCookie[],
  outputPath: string = env.RESOLVED_STORAGE_STATE_PATH
): Promise<void> {
  await fs.mkdir(path.dirname(outputPath), { recursive: true });
  await fs.writeFile(
    outputPath,
    JSON.stringify({ cookies, origins: [] }, null, 2),
    'utf-8'
  );
  logger.info({ outputPath, cookieCount: cookies.length }, 'Wrote Playwright storageState.json');
}
