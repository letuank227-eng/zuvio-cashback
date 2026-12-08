const ALLOWED_HOST_SUFFIXES = ['shopee.vn', 'shp.ee'];

const TRACKING_PARAM_EXACT = new Set([
  'sp_atk',
  'xptdk',
  'smtt',
  'fbclid',
  'gclid',
  'gclsrc',
  'dclid',
  'msclkid',
  'igshid',
  'mc_cid',
  'mc_eid',
  'aff_sid',
  'uls_trackid',
  'evcode',
  'entrypoint',
  'publish_id',
  'refer_source',
  'extraparams',
  '__hybrid_pc__',
  'deep_and_web',
  'is_from_login',
  'mmp_pid',
  'pid',
  'af_siteid',
  'af_click_lookback',
  'c',
  'gads_t_sig',
  'exp_group',
  'share_channel_code',
  'from',
  'trackid',
  '_t',
  'r',
]);

const PRODUCT_PATH_PATTERNS = [
  /^\/.*-i\.\d+\.\d+\/?$/i,
  /^\/product\/\d+\/\d+\/?$/i,
];

function isAllowedShopeeHost(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  return ALLOWED_HOST_SUFFIXES.some(
    (suffix) => lower === suffix || lower.endsWith(`.${suffix}`)
  );
}

function isTrackingParam(key: string): boolean {
  const lower = key.toLowerCase();
  return lower.startsWith('utm_') || lower.startsWith('af_') || TRACKING_PARAM_EXACT.has(lower);
}

export type MerchantPlatform =
  | 'shopee'
  | 'lazada'
  | 'tiki'
  | 'tiktokshop'
  | 'sendo'
  | 'other';

export function detectMerchantPlatform(rawUrl: string): MerchantPlatform {
  let hostname = '';
  try {
    hostname = new URL(rawUrl).hostname.toLowerCase();
  } catch {
    return 'other';
  }

  if (hostname === 'shopee.vn' || hostname.endsWith('.shopee.vn') || hostname === 'shp.ee' || hostname.endsWith('.shp.ee')) {
    return 'shopee';
  }
  if (hostname === 'lazada.vn' || hostname.endsWith('.lazada.vn') || hostname === 's.lazada.vn') {
    return 'lazada';
  }
  if (hostname === 'tiki.vn' || hostname.endsWith('.tiki.vn')) {
    return 'tiki';
  }
  if (
    hostname === 'tiktok.com' ||
    hostname.endsWith('.tiktok.com') ||
    hostname === 'vt.tiktok.com' ||
    hostname === 'vm.tiktok.com'
  ) {
    return 'tiktokshop';
  }
  if (hostname === 'sendo.vn' || hostname.endsWith('.sendo.vn')) {
    return 'sendo';
  }
  return 'other';
}

export function normalizeProductUrl(
  rawUrl: string,
  options: { allowOtherDomains?: boolean } = {}
): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    throw new Error('URL must not be empty');
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('Invalid URL format');
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Only HTTP/HTTPS URLs are supported');
  }

  if (isAllowedShopeeHost(parsed.hostname)) {
    return normalizeShopeeUrl(trimmed);
  }

  const platform = detectMerchantPlatform(trimmed);
  if (platform === 'other' && !options.allowOtherDomains) {
    throw new Error(
      `Unsupported domain "${parsed.hostname}". Supported platforms: Shopee, Lazada, Tiki, TikTok Shop, Sendo (or provide campaignId).`
    );
  }

  parsed.protocol = 'https:';
  parsed.hostname = parsed.hostname.toLowerCase();
  parsed.hash = '';

  if (parsed.pathname.length > 1 && parsed.pathname.endsWith('/')) {
    parsed.pathname = parsed.pathname.slice(0, -1);
  }

  const cleanParams = new URLSearchParams();
  const entries = Array.from(parsed.searchParams.entries())
    .filter(([key]) => !isTrackingParam(key))
    .sort(([a], [b]) => a.localeCompare(b));

  for (const [key, value] of entries) {
    cleanParams.append(key, value);
  }

  const searchStr = cleanParams.toString();
  parsed.search = searchStr ? `?${searchStr}` : '';
  return parsed.toString();
}

export function normalizeShopeeUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    throw new Error('URL must not be empty');
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('Invalid URL format');
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Only HTTP/HTTPS URLs are supported');
  }

  if (!isAllowedShopeeHost(parsed.hostname)) {
    throw new Error(`Unsupported domain "${parsed.hostname}". Only Shopee URLs are allowed.`);
  }

  parsed.protocol = 'https:';
  parsed.hostname = parsed.hostname.toLowerCase();
  parsed.hash = '';

  if (parsed.pathname.length > 1 && parsed.pathname.endsWith('/')) {
    parsed.pathname = parsed.pathname.slice(0, -1);
  }

  const isProductUrl = PRODUCT_PATH_PATTERNS.some((pattern) => pattern.test(parsed.pathname));
  if (isProductUrl) {
    parsed.search = '';
    return parsed.toString();
  }

  const cleanParams = new URLSearchParams();
  const entries = Array.from(parsed.searchParams.entries())
    .filter(([key]) => !isTrackingParam(key))
    .sort(([a], [b]) => a.localeCompare(b));

  for (const [key, value] of entries) {
    cleanParams.append(key, value);
  }

  const searchStr = cleanParams.toString();
  parsed.search = searchStr ? `?${searchStr}` : '';
  return parsed.toString();
}
