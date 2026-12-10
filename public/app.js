const DOTS_SPINNER_SVG = `<span class="btn-dots-spinner" aria-hidden="true"><svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor"><circle cx="12" cy="3" r="2.2" opacity="1"/><circle cx="18.36" cy="5.64" r="2" opacity="0.88"/><circle cx="21" cy="12" r="1.9" opacity="0.75"/><circle cx="18.36" cy="18.36" r="1.8" opacity="0.62"/><circle cx="12" cy="21" r="1.7" opacity="0.5"/><circle cx="5.64" cy="18.36" r="1.6" opacity="0.38"/><circle cx="3" cy="12" r="1.5" opacity="0.26"/><circle cx="5.64" cy="5.64" r="1.4" opacity="0.16"/></svg></span>`;

function setButtonLoading(btn, isLoading, loadingText) {
  if (!btn) return;
  if (isLoading) {
    if (!btn.dataset.origHtml) {
      btn.dataset.origHtml = btn.innerHTML;
    }
    btn.disabled = true;
    btn.classList.add('is-loading');
    const label = loadingText || btn.textContent.trim();
    btn.innerHTML = `${DOTS_SPINNER_SVG}<span>${escapeHtml(label)}</span>`;
  } else {
    btn.disabled = false;
    btn.classList.remove('is-loading');
    if (btn.dataset.origHtml) {
      btn.innerHTML = btn.dataset.origHtml;
      delete btn.dataset.origHtml;
    }
  }
}

function escapeHtml(str) {
  return String(str ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

const state = {
  userId: null,
  token: localStorage.getItem('hoantien_token') || '',
  user: null,
  lastShortUrl: '',
  vouchersCache: [],
};

function showAuthScreen(mode = 'login', noticeText = '') {
  document.getElementById('auth-screen').classList.remove('hidden');
  document.getElementById('main-app').classList.add('hidden');
  const noticeEl = document.getElementById('auth-gate-notice');
  if (noticeText) {
    noticeEl.textContent = noticeText;
    noticeEl.classList.remove('hidden');
  } else {
    noticeEl.classList.add('hidden');
  }
  switchAuthTab(mode);
}

function applyGuestUi() {
  state.user = null;
  state.userId = null;
  document.getElementById('header-user-name').textContent = 'Đăng nhập / Đăng ký';
  document.getElementById('btn-user-profile').title = 'Đăng nhập / Đăng ký';
  document.getElementById('menu-user-title').textContent = 'Khách vãng lai';
  document.getElementById('menu-user-sub').textContent = 'Chưa đăng nhập';
  document.getElementById('menu-btn-auth').classList.remove('hidden');
  document.getElementById('menu-btn-logout').classList.add('hidden');
  document.getElementById('available-balance').textContent = '0 ₫';
  document.getElementById('pending-balance').textContent = '0 ₫';
  document.getElementById('modal-available-balance').textContent = '0 ₫';
  document.getElementById('bank-mini-info').textContent = 'Đăng nhập để liên kết ngân hàng';
  document.getElementById('my-referral-code').textContent = '---';
  document.getElementById('my-referral-link').value = '---';
  document.getElementById('referral-total-count').textContent = '0';
  document.getElementById('referral-pending-total').textContent = '0 ₫';
  document.getElementById('referral-approved-total').textContent = '0 ₫';
  document.getElementById('referral-friends-list').textContent = 'Chưa có lượt giới thiệu nào.';
}

function requireLoggedIn(actionReason) {
  if (state.token && state.userId) return true;
  showAuthScreen(
    'login',
    actionReason ||
      'Vui lòng đăng nhập hoặc đăng ký tài khoản trước để hệ thống ghi nhận đơn hàng và cộng tiền hoàn vào ví của bạn.'
  );
  return false;
}

function showMainApp() {
  document.getElementById('auth-screen').classList.add('hidden');
  document.getElementById('main-app').classList.remove('hidden');
  if (state.token && state.userId) {
    document.getElementById('link-error').classList.add('hidden');
  }
}

function switchAuthTab(mode) {
  const isLogin = mode === 'login';
  document.getElementById('auth-tab-login').classList.toggle('active', isLogin);
  document.getElementById('auth-tab-register').classList.toggle('active', !isLogin);
  document.getElementById('login-form').classList.toggle('hidden', !isLogin);
  document.getElementById('register-form').classList.toggle('hidden', isLogin);
  document.getElementById('login-feedback').classList.add('hidden');
  document.getElementById('register-feedback').classList.add('hidden');
}

function formatVietnameseNameLive(raw) {
  return String(raw || '')
    .replace(/[đĐ]/g, 'D')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase();
}

function normalizeVietnameseNameStrict(raw) {
  return formatVietnameseNameLive(raw)
    .replace(/[^A-Z0-9\s]/g, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}

function formatVnd(amount) {
  return new Intl.NumberFormat('vi-VN').format(Number(amount || 0)) + ' ₫';
}

function friendlyStatusBadge(status) {
  if (status === 'APPROVED') return '<span class="badge badge-success">Được phê duyệt</span>';
  if (status === 'REJECTED') return '<span class="badge badge-danger">Bị hủy</span>';
  return '<span class="badge badge-warning">Tạm duyệt</span>';
}

let ordersAutoPollTimer = null;

function stopOrdersAutoPoll() {
  if (ordersAutoPollTimer) {
    clearInterval(ordersAutoPollTimer);
    ordersAutoPollTimer = null;
  }
}

function startOrdersAutoPoll() {
  stopOrdersAutoPoll();
  ordersAutoPollTimer = setInterval(() => {
    const ordersTab = document.getElementById('tab-orders');
    if (
      state.userId &&
      ordersTab &&
      ordersTab.classList.contains('active') &&
      document.visibilityState === 'visible'
    ) {
      loadOrders({ sync: true, silent: true });
    }
  }, 30_000);
}

function switchTab(tabName) {
  if ((tabName === 'orders' || tabName === 'wallet-history' || tabName === 'account' || tabName === 'referral') && !state.userId) {
    requireLoggedIn('Vui lòng đăng nhập hoặc đăng ký tài khoản để xem thông tin tài khoản, theo dõi đơn hàng, lịch sử nạp rút và mã giới thiệu của bạn.');
    return;
  }
  document.body.classList.toggle('tab-not-home', tabName !== 'home');
  document.querySelectorAll('.nav-pill').forEach((b) => {
    b.classList.toggle('active', b.dataset.tab === tabName);
  });
  document.querySelectorAll('.tab-panel').forEach((p) => {
    p.classList.toggle('active', p.id === `tab-${tabName}`);
  });
  window.scrollTo({ top: 0, behavior: 'smooth' });
  if (tabName === 'deals') {
    loadVouchers();
  }
  if (tabName === 'orders') {
    loadOrders({ sync: true });
    loadRecentLinks();
    startOrdersAutoPoll();
  } else {
    stopOrdersAutoPoll();
  }
  if (tabName === 'wallet-history') {
    loadWithdrawals();
  }
  if (tabName === 'referral' && state.userId) {
    loadUserReferrals(state.userId);
  }
}

async function apiFetch(url, options = {}) {
  const res = await fetch(url, {
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
    ...options,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const rawErr = data.error || '';
    const isVietnamese = /[^\x00-\x7F]/.test(rawErr);
    throw new Error(isVietnamese ? rawErr : 'Có lỗi xảy ra, vui lòng kiểm tra lại thông tin hoặc thử lại sau.');
  }
  return data;
}

function applyUserToUi(user) {
  state.user = user;
  state.userId = user.id;
  const displayName = user.fullName || user.email.split('@')[0];
  document.getElementById('header-user-name').textContent = displayName;
  document.getElementById('btn-user-profile').title = displayName;
  document.getElementById('menu-user-title').textContent = displayName;
  document.getElementById('menu-user-sub').textContent = user.email;
  document.getElementById('menu-btn-auth').classList.add('hidden');
  document.getElementById('menu-btn-logout').classList.remove('hidden');
  document.getElementById('available-balance').textContent = formatVnd(user.availableBalance);
  document.getElementById('pending-balance').textContent = formatVnd(user.pendingBalance);
  document.getElementById('modal-available-balance').textContent = formatVnd(user.availableBalance);
  document.getElementById('profile-fullname').textContent = displayName;
  document.getElementById('profile-email').textContent = user.email;
  document.getElementById('profile-phone').textContent = user.phone || 'Chưa cập nhật';
  document.getElementById('profile-available').textContent = formatVnd(user.availableBalance);
  document.getElementById('profile-pending').textContent = formatVnd(user.pendingBalance);

  const bankSelect = document.getElementById('bank-name');
  if (user.bankInfo) {
    const last4 = String(user.bankInfo.accountNumber || '').slice(-4);
    document.getElementById('bank-mini-info').textContent =
      `${user.bankInfo.bankName} •••• ${last4}`;
    const savedBank = user.bankInfo.bankName || '';
    if (savedBank && !Array.from(bankSelect.options).some((o) => o.value === savedBank)) {
      const opt = document.createElement('option');
      opt.value = savedBank;
      opt.textContent = savedBank;
      bankSelect.appendChild(opt);
    }
    bankSelect.value = savedBank;
    document.getElementById('bank-account').value = user.bankInfo.accountNumber || '';
    document.getElementById('bank-holder').value = user.bankInfo.accountHolder || '';
  } else {
    document.getElementById('bank-mini-info').textContent = 'Chưa liên kết ngân hàng';
    bankSelect.value = '';
    document.getElementById('bank-account').value = '';
    document.getElementById('bank-holder').value = '';
  }

  const refCode = user.referralCode || `ZV${String(user.subIdCode || '').toUpperCase()}`;
  document.getElementById('my-referral-code').textContent = refCode;
  document.getElementById('my-referral-link').value = `${window.location.origin}/?ref=${encodeURIComponent(refCode)}`;
  loadUserReferrals(user.id);
}

async function loadUserReferrals(userId) {
  if (!userId) return;
  try {
    const data = await apiFetch(`/api/users/${userId}/referrals`);
    if (data.referralCode) {
      document.getElementById('my-referral-code').textContent = data.referralCode;
      document.getElementById('my-referral-link').value = `${window.location.origin}/?ref=${encodeURIComponent(data.referralCode)}`;
    }
    document.getElementById('referral-total-count').textContent = String(data.totalReferred ?? 0);
    document.getElementById('referral-pending-total').textContent = formatVnd(data.pendingRewardTotal ?? 0);
    document.getElementById('referral-approved-total').textContent = formatVnd(data.approvedRewardTotal ?? 0);
    const listEl = document.getElementById('referral-friends-list');
    const items = Array.isArray(data.items) ? data.items : [];
    if (items.length === 0) {
      listEl.innerHTML = '<span class="muted">Chưa có lượt giới thiệu nào.</span>';
      return;
    }
    listEl.innerHTML = items
      .map((item) => {
        const name = item.fullName || 'Thành viên ZUVIO';
        const dateStr = item.createdAt ? new Date(item.createdAt).toLocaleDateString('vi-VN') : '';
        const amountStr = formatVnd(item.rewardAmount ?? 5000);
        const statusBadge =
          item.rewardStatus === 'approved'
            ? `<span class="badge badge-success">Đã nhận +${amountStr}</span>`
            : `<span class="badge" style="background:#fff4e5;color:#b45309">Đang treo +${amountStr} (chờ đơn thành công)</span>`;
        return `<div class="profile-row" style="padding:10px 0;border-bottom:1px solid #f3ebe6;gap:8px;flex-wrap:wrap">
          <span><strong>${name}</strong> <span class="muted">(${item.maskedEmail})</span> <span class="muted" style="font-size:12px">• ${dateStr}</span></span>
          ${statusBadge}
        </div>`;
      })
      .join('');
  } catch {
    // Keep default fallback UI
  }
}

async function loadUser() {
  if (!state.userId) return;
  try {
    const user = await apiFetch(`/api/users/${state.userId}`);
    applyUserToUi(user);
  } catch {
    document.getElementById('header-user-name').textContent = 'Khách';
  }
}

async function loadStores() {
  const grid = document.getElementById('stores-grid');
  try {
    const res = await apiFetch('/api/cashback/stores');
    const rawItems = res.data || [];
    const ecomMerchants = ['shopee', 'lazada', 'tiki', 'tiktok_cps', 'tiktok shop', 'sendo'];
    const items = rawItems.filter((c) => {
      const m = `${c.merchant || ''} ${c.name || ''} ${c.category_name || ''}`.toLowerCase();
      if (m.includes('referral') || m.includes('tiktok_business') || m.includes('for business')) {
        return false;
      }
      return ecomMerchants.some((kw) => m.includes(kw));
    });
    if (items.length === 0) {
      grid.innerHTML = '<div class="muted">Chưa có sàn đối tác nào.</div>';
      return;
    }
    grid.innerHTML = items
      .map((c) => {
        const brand = getPlatformBrand(`${c.merchant || ''} ${c.name || ''} ${c.category_name || ''}`);
        const title = brand.name !== 'Sàn TMĐT' ? brand.name : (c.category_name || c.name || c.campaign_id);
        const cashbackShare = 0.8;
        let rateText = 'Hoàn theo ngành hàng';
        const rawMaxCom = String(c.max_com || '').trim();
        if (rawMaxCom) {
          if (rawMaxCom.includes('%')) {
            const pct = parseFloat(rawMaxCom.replace('%', '').trim());
            if (Number.isFinite(pct) && pct > 0) {
              const userPct = Math.round(pct * cashbackShare * 10) / 10;
              rateText = `Hoàn đến ${userPct}%`;
            }
          } else {
            const vnd = parseFloat(rawMaxCom.replace(/[^\d.]/g, ''));
            if (Number.isFinite(vnd) && vnd > 0) {
              const userVnd = Math.round(vnd * cashbackShare);
              rateText = `Hoàn đến ${formatVnd(userVnd)}`;
            }
          }
        } else if (c.max_commission !== undefined || c.min_commission !== undefined) {
          const pct = Number(c.max_commission ?? c.min_commission ?? 0);
          if (pct > 0) {
            rateText = `Hoàn đến ${Math.round(pct * cashbackShare * 10) / 10}%`;
          }
        }
        return `
      <div class="store-card">
        <div style="display:flex;align-items:center;gap:10px;margin-bottom:8px">
          <div style="width:40px;height:40px;border-radius:11px;background:${brand.bg};border:1px solid ${brand.border};display:flex;align-items:center;justify-content:center;flex-shrink:0" title="${brand.name}">
            ${brand.svg}
          </div>
          <div class="store-name" style="margin:0">${title}</div>
        </div>
        <div class="store-rate">${rateText}</div>
        <div class="muted" style="font-size:12px">Áp dụng cho mọi đơn hàng hợp lệ</div>
      </div>`;
      })
      .join('');
  } catch {
    grid.innerHTML = '<div class="muted">Không tải được danh sách sàn.</div>';
  }
}

async function loadOrders(options = {}) {
  const list = document.getElementById('orders-list');
  const statusEl = document.getElementById('order-status-filter');
  const status = statusEl ? statusEl.value : '';
  const syncStatusEl = document.getElementById('at-sync-status');
  const syncBtn = document.getElementById('btn-sync-at-now');

  const params = new URLSearchParams();
  if (status) params.set('status', status);
  if (options.sync && !options.forceSync) params.set('sync', '1');
  const query = params.toString() ? `?${params.toString()}` : '';

  if (options.forceSync && syncBtn) {
    syncBtn.disabled = true;
    syncBtn.textContent = 'Đang lấy dữ liệu AT...';
  }
  if ((options.sync || options.forceSync) && syncStatusEl && !options.silent) {
    syncStatusEl.textContent = 'Đang đồng bộ dữ liệu từ AT...';
  }

  try {
    const data = options.forceSync
      ? await apiFetch(`/api/users/${state.userId}/orders/sync${query}`, { method: 'POST' })
      : await apiFetch(`/api/users/${state.userId}/orders${query}`);

    if (typeof data.clickCount === 'number') {
      const clickEl = document.getElementById('stat-click-count');
      if (clickEl) clickEl.textContent = new Intl.NumberFormat('vi-VN').format(data.clickCount);
    }

    if (data.summary) {
      const totalOrdersEl = document.getElementById('stat-total-orders');
      const totalOrderAmtEl = document.getElementById('stat-total-order-amount');
      const totalCashbackEl = document.getElementById('stat-total-cashback');
      if (totalOrdersEl) {
        totalOrdersEl.textContent = `${data.summary.totalOrders ?? ((data.summary.pendingCount || 0) + (data.summary.approvedCount || 0) + (data.summary.rejectedCount || 0))} đơn`;
      }
      if (totalOrderAmtEl) {
        totalOrderAmtEl.textContent = formatVnd(data.summary.totalOrderAmount || 0);
      }
      if (totalCashbackEl) {
        totalCashbackEl.textContent = formatVnd(data.summary.totalCashback || 0);
      }
      document.getElementById('stat-pending-amount').textContent = formatVnd(data.summary.pendingCashback || 0);
      document.getElementById('stat-pending-count').textContent = `${data.summary.pendingCount || 0} đơn tạm duyệt`;
      document.getElementById('stat-approved-amount').textContent = formatVnd(data.summary.approvedCashback || 0);
      document.getElementById('stat-approved-count').textContent = `${data.summary.approvedCount || 0} đơn phê duyệt`;
      document.getElementById('stat-rejected-amount').textContent = formatVnd(data.summary.rejectedCashback || 0);
      document.getElementById('stat-rejected-count').textContent = `${data.summary.rejectedCount || 0} đơn bị hủy`;
    }

    if (syncStatusEl && data.sync) {
      const timeStr = new Date(data.sync.syncedAt || Date.now()).toLocaleTimeString('vi-VN');
      if (data.sync.synced) {
        syncStatusEl.textContent = `Đã đồng bộ AT lúc ${timeStr}`;
      } else if (data.sync.reason === 'cooldown') {
        syncStatusEl.textContent = `Dữ liệu AT cập nhật lúc ${timeStr}`;
      } else if (data.sync.error) {
        syncStatusEl.textContent = `Cập nhật gần nhất: ${timeStr}`;
      }
      if ((data.sync.summary?.inserted || 0) > 0 || (data.sync.summary?.updated || 0) > 0) {
        loadUser();
        loadWithdrawals();
      }
    }

    const items = data.items || [];
    if (items.length === 0) {
      list.innerHTML = '<p class="muted">Chưa có đơn hàng nào được ghi nhận từ AT.</p>';
      return;
    }
    list.innerHTML = items
      .map(
        (o) => `
      <div class="order-row">
        <div>
          <strong>Đơn #${o.shopeeOrderId}</strong>
          <div class="muted" style="font-size:13px">
            Giá trị đơn hàng: ${formatVnd(o.orderAmount)} · ${new Date(o.updatedAt).toLocaleString('vi-VN')}
          </div>
        </div>
        <div class="order-right">
          <div class="cashback-plus" title="Hoa hồng hoàn cho bạn">+${formatVnd(o.userCashback)}</div>
          ${friendlyStatusBadge(o.status)}
        </div>
      </div>`
      )
      .join('');
  } catch {
    if (!options.silent) {
      list.innerHTML = '<p class="muted">Không tải được dữ liệu theo dõi đơn hàng.</p>';
    }
    if (syncStatusEl) {
      syncStatusEl.textContent = 'Không thể đồng bộ AT lúc này';
    }
  } finally {
    if (options.forceSync && syncBtn) {
      syncBtn.disabled = false;
      syncBtn.textContent = 'Cập nhật AT ngay';
    }
  }
}

function withdrawalStatusBadge(status) {
  if (status === 'CREDITED') return '<span class="badge badge-success">Đã cộng vào ví</span>';
  if (status === 'PAID') return '<span class="badge badge-success">Đã rút thành công</span>';
  if (status === 'CANCELLED') return '<span class="badge badge-danger">Đã hủy</span>';
  return '<span class="badge badge-warning">Đang chờ chuyển</span>';
}

async function loadWithdrawals() {
  const box = document.getElementById('withdrawals-list');
  const filterEl = document.getElementById('wallet-history-filter');
  const filterType = filterEl ? filterEl.value : 'all';
  const available = Number(state.user?.availableBalance || 0);
  const readyEl = document.getElementById('stat-ready-amount');
  if (readyEl) readyEl.textContent = formatVnd(available);

  try {
    const data = await apiFetch(
      `/api/users/${state.userId}/wallet-history?type=${encodeURIComponent(filterType)}`
    );
    if (data.summary) {
      const depositedEl = document.getElementById('wallet-stat-deposited');
      const depositedCountEl = document.getElementById('wallet-stat-deposited-count');
      if (depositedEl) depositedEl.textContent = formatVnd(data.summary.totalDeposited || 0);
      if (depositedCountEl) depositedCountEl.textContent = `${data.summary.depositCount || 0} lần cộng tiền`;

      const withdrawnEl = document.getElementById('stat-withdrawn-amount');
      const withdrawnCountEl = document.getElementById('stat-withdrawn-count');
      if (withdrawnEl) withdrawnEl.textContent = formatVnd(data.summary.totalWithdrawn || 0);
      if (withdrawnCountEl) withdrawnCountEl.textContent = `${data.summary.withdrawnCount || 0} lần rút thành công`;

      const pendingWdEl = document.getElementById('wallet-stat-pending-withdraw');
      const pendingWdCountEl = document.getElementById('wallet-stat-pending-count');
      if (pendingWdEl) pendingWdEl.textContent = formatVnd(data.summary.pendingWithdrawAmount || 0);
      if (pendingWdCountEl) pendingWdCountEl.textContent = `${data.summary.pendingWithdrawCount || 0} lệnh chờ xử lý`;

      const readySubEl = document.getElementById('stat-ready-sub');
      if (readySubEl) {
        readySubEl.textContent = `Khả dụng: ${formatVnd(available)}`;
      }
    }
    const items = data.items || [];
    if (items.length === 0) {
      box.innerHTML = '<p class="muted">Bạn chưa có giao dịch nạp rút nào.</p>';
      return;
    }
    box.innerHTML = items
      .map((tx) => {
        const isDeposit = tx.type === 'deposit';
        const amountText = isDeposit ? `+${formatVnd(tx.amount)}` : `-${formatVnd(tx.amount)}`;
        const amountStyle = isDeposit ? 'color:#15803d' : 'color:#1d4ed8';
        return `
      <div class="order-row">
        <div>
          <strong>${tx.title}</strong>
          <div class="muted" style="font-size:13px">
            ${tx.subtitle} · ${new Date(tx.createdAt).toLocaleString('vi-VN')}
          </div>
        </div>
        <div class="order-right">
          <div class="cashback-plus" style="${amountStyle}">${amountText}</div>
          ${withdrawalStatusBadge(tx.status)}
        </div>
      </div>`;
      })
      .join('');
  } catch {
    box.innerHTML = '<p class="muted">Không tải được lịch sử nạp rút.</p>';
  }
}

document.getElementById('btn-sync-at-now')?.addEventListener('click', () => {
  if (!state.userId) return;
  loadOrders({ forceSync: true });
});

document.getElementById('wallet-history-filter')?.addEventListener('change', () => {
  if (!state.userId) return;
  loadWithdrawals();
});

document.querySelectorAll('.order-stat-card[data-filter-status]').forEach((card) => {
  card.addEventListener('click', () => {
    const select = document.getElementById('order-status-filter');
    if (select) {
      select.value = card.dataset.filterStatus || '';
      loadOrders();
    }
  });
});

let recentLinksCache = [];
let recentLinksExpanded = false;

function getPlatformBrand(rawUrl) {
  const url = String(rawUrl || '').toLowerCase();
  if (url.includes('shopee') || url.includes('shp.ee')) {
    return {
      name: 'Shopee',
      svg: `<svg width="24" height="24" viewBox="0 0 24 24" fill="none"><path d="M5 7h14l-1.1 13.2a1.5 1.5 0 0 1-1.5 1.3H7.6a1.5 1.5 0 0 1-1.5-1.3L5 7Z" fill="#EE4D2D"/><path d="M8.5 7V5.8a3.5 3.5 0 0 1 7 0V7" stroke="#EE4D2D" stroke-width="1.8" stroke-linecap="round"/><text x="12" y="17.5" text-anchor="middle" fill="#fff" font-size="10.5" font-weight="800" font-family="Arial,sans-serif">S</text></svg>`,
      bg: '#fff1ed',
      border: '#ffd5c9',
    };
  }
  if (url.includes('tiktok')) {
    return {
      name: 'TikTok',
      svg: `<svg width="24" height="24" viewBox="0 0 24 24" fill="none"><rect width="24" height="24" rx="6" fill="#111827"/><path d="M15.8 6.5c.7.9 1.6 1.5 2.7 1.6v2.2c-1 0-1.9-.3-2.7-.8v4.2a4.3 4.3 0 1 1-4.3-4.3c.3 0 .6 0 .9.1v2.3a2 2 0 1 0 1.2 1.9V5.5h2.2v1Z" fill="#fff"/><path d="M16.4 6.2c.6.8 1.4 1.3 2.3 1.4v1.7c-.9 0-1.7-.3-2.3-.7v4.1a4 4 0 0 1-4 4c-.7 0-1.4-.2-1.9-.5a4 4 0 0 0 5.9-3.5V6.2Z" fill="#25F4EE" opacity="0.65"/></svg>`,
      bg: '#f3f4f6',
      border: '#d1d5db',
    };
  }
  if (url.includes('lazada')) {
    return {
      name: 'Lazada',
      svg: `<svg width="24" height="24" viewBox="0 0 24 24" fill="none"><defs><linearGradient id="lazGrad" x1="0" y1="0" x2="24" y2="24" gradientUnits="userSpaceOnUse"><stop stop-color="#0F146D"/><stop offset="1" stop-color="#F57224"/></linearGradient></defs><rect width="24" height="24" rx="6" fill="url(#lazGrad)"/><path d="M12 18.2s-5.4-3.3-5.4-7.1c0-1.7 1.3-3.1 3-3.1 1 0 1.9.5 2.4 1.3.5-.8 1.4-1.3 2.4-1.3 1.7 0 3 1.4 3 3.1 0 3.8-5.4 7.1-5.4 7.1Z" fill="#fff"/></svg>`,
      bg: '#eef2ff',
      border: '#c7d2fe',
    };
  }
  if (url.includes('tiki') || url.includes('ti.ki')) {
    return {
      name: 'Tiki',
      svg: `<svg width="24" height="24" viewBox="0 0 24 24" fill="none"><rect width="24" height="24" rx="6" fill="#1A94FF"/><text x="12" y="16" text-anchor="middle" fill="#fff" font-size="9.5" font-weight="800" font-family="Arial,sans-serif">TIKI</text></svg>`,
      bg: '#eff6ff',
      border: '#bfdbfe',
    };
  }
  if (url.includes('sendo')) {
    return {
      name: 'Sendo',
      svg: `<svg width="24" height="24" viewBox="0 0 24 24" fill="none"><rect width="24" height="24" rx="6" fill="#E53935"/><text x="12" y="16.5" text-anchor="middle" fill="#fff" font-size="11" font-weight="800" font-family="Arial,sans-serif">S</text></svg>`,
      bg: '#fef2f2',
      border: '#fecaca',
    };
  }
  return {
    name: 'Sàn TMĐT',
    svg: `<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="#ff5722" stroke-width="2"><circle cx="9" cy="21" r="1"/><circle cx="20" cy="21" r="1"/><path d="M1 1h4l2.7 13.4a2 2 0 0 0 2 1.6h9.7a2 2 0 0 0 2-1.6L23 6H6"/></svg>`,
    bg: '#fff7ed',
    border: '#fed7aa',
  };
}

function renderRecentLinks() {
  const box = document.getElementById('recent-links-list');
  const toggleBtn = document.getElementById('btn-toggle-recent-links');
  if (recentLinksCache.length === 0) {
    box.innerHTML = '<p class="muted">Bạn chưa tạo link mua sắm nào.</p>';
    toggleBtn.classList.add('hidden');
    return;
  }

  const visibleItems = recentLinksExpanded ? recentLinksCache : recentLinksCache.slice(0, 3);
  box.innerHTML = visibleItems
    .map((l) => {
      const fullUrl = String(l.originalUrl || '');
      const displayUrl = fullUrl.length > 80 ? `${fullUrl.slice(0, 80)}...` : fullUrl;
      const brand = getPlatformBrand(fullUrl);
      return `
      <div class="order-row">
        <div style="display:flex;align-items:center;gap:12px;max-width:74%;min-width:0">
          <div style="width:42px;height:42px;border-radius:12px;background:${brand.bg};border:1px solid ${brand.border};display:flex;align-items:center;justify-content:center;flex-shrink:0" title="${brand.name}">
            ${brand.svg}
          </div>
          <div style="min-width:0">
            <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
              <strong style="font-size:14px">${brand.name}</strong>
              <span class="muted" style="font-size:12px">${new Date(l.createdAt).toLocaleString('vi-VN')}</span>
            </div>
            <div class="muted" style="font-size:12px;word-break:break-all;margin-top:2px" title="${fullUrl.replace(/"/g, '&quot;')}">${displayUrl}</div>
          </div>
        </div>
        <a class="btn btn-ghost recent-link-open" data-link-id="${l.id}" href="${l.shortAffUrl}" target="_blank" rel="noreferrer" style="flex-shrink:0">Mua lại →</a>
      </div>`;
    })
    .join('');

  box.querySelectorAll('.recent-link-open').forEach((anchor) => {
    anchor.addEventListener('click', () => {
      const linkId = anchor.dataset.linkId;
      if (linkId) {
        fetch(`/api/links/${encodeURIComponent(linkId)}/click`, { method: 'POST' }).catch(() => {});
      }
    });
  });

  if (recentLinksCache.length > 3) {
    toggleBtn.classList.remove('hidden');
    toggleBtn.textContent = recentLinksExpanded
      ? 'Thu gọn'
      : `Xem thêm (${recentLinksCache.length - 3} link khác)`;
  } else {
    toggleBtn.classList.add('hidden');
  }
}

document.getElementById('btn-toggle-recent-links').addEventListener('click', () => {
  recentLinksExpanded = !recentLinksExpanded;
  renderRecentLinks();
});

async function loadRecentLinks() {
  const box = document.getElementById('recent-links-list');
  recentLinksExpanded = false;
  try {
    const data = await apiFetch(`/api/users/${state.userId}/links?limit=20`);
    recentLinksCache = data.items || [];
    renderRecentLinks();
  } catch {
    recentLinksCache = [];
    document.getElementById('btn-toggle-recent-links').classList.add('hidden');
    box.innerHTML = '<p class="muted">Không tải được link gần đây.</p>';
  }
}

function parseVoucherMetrics(v) {
  const pct = Number(v.discount_percentage || 0);
  const val = Number(v.discount_value || 0);
  const maxVal = Number(v.max_value || 0);
  const minSpend = Number(v.min_spend || 0);
  const text = `${v.name || ''} ${v.content || ''}`;
  const isPercent = pct > 0 || (val > 0 && val <= 100 && /%/.test(text));
  const discountNumber = isPercent ? (pct || val) : val;
  return { isPercent, discountNumber, maxVal, minSpend };
}

function renderFilteredVouchers() {
  const box = document.getElementById('vouchers-list');
  const countInfo = document.getElementById('voucher-count-info');
  const keyword = document.getElementById('voucher-search').value.trim().toLowerCase();
  const merchantFilter = document.getElementById('voucher-merchant').value;
  const typeFilter = document.getElementById('voucher-type').value;
  const minDiscount = Number(document.getElementById('voucher-min-discount').value || 0);
  const sortMode = document.getElementById('voucher-sort').value;

  let filtered = state.vouchersCache.filter((v) => {
    if (merchantFilter !== 'all') {
      const m = `${v.merchant || ''} ${v.domain || ''} ${v.campaign_name || ''}`.toLowerCase();
      if (merchantFilter === 'tikivn' && !m.includes('tiki')) return false;
      if (merchantFilter === 'shopee' && !m.includes('shopee')) return false;
    }
    const firstCoupon = Array.isArray(v.coupons) && v.coupons.length > 0 ? v.coupons[0] : null;
    const code = String(firstCoupon?.coupon_code || '').toLowerCase();
    const haystack = `${v.name || ''} ${v.content || ''} ${v.campaign_name || ''} ${v.domain || ''} ${code}`.toLowerCase();
    if (keyword && !haystack.includes(keyword)) return false;

    const m = parseVoucherMetrics(v);
    if (typeFilter === 'percent' && !m.isPercent) return false;
    if (typeFilter === 'amount' && m.isPercent) return false;

    if (minDiscount > 0) {
      if (m.isPercent) {
        const pctThreshold = minDiscount === 10 ? 10 : minDiscount === 30 ? 15 : minDiscount === 50 ? 20 : 30;
        if (m.discountNumber < pctThreshold) return false;
      } else {
        const effectiveVnd = m.discountNumber >= 1000 ? m.discountNumber : m.discountNumber * 1000;
        if (effectiveVnd < minDiscount * 1000) return false;
      }
    }
    return true;
  });

  if (sortMode === 'discount_desc') {
    filtered = [...filtered].sort(
      (a, b) => parseVoucherMetrics(b).discountNumber - parseVoucherMetrics(a).discountNumber
    );
  } else if (sortMode === 'min_spend_asc') {
    filtered = [...filtered].sort(
      (a, b) => parseVoucherMetrics(a).minSpend - parseVoucherMetrics(b).minSpend
    );
  }

  countInfo.textContent = `Hiển thị ${filtered.length} / ${state.vouchersCache.length} mã giảm giá`;

  if (filtered.length === 0) {
    box.innerHTML = '<p class="muted">Không tìm thấy mã giảm giá phù hợp với bộ lọc.</p>';
    return;
  }

  box.innerHTML = filtered
    .slice(0, 30)
    .map((v) => {
      const firstCoupon = Array.isArray(v.coupons) && v.coupons.length > 0 ? v.coupons[0] : null;
      const code = firstCoupon?.coupon_code || '';
      const m = parseVoucherMetrics(v);
      const minSpendText = m.minSpend > 0 ? `Đơn từ ${formatVnd(m.minSpend)}` : 'Không giới hạn đơn tối thiểu';
      const subText = v.time_left || 'Đang có hiệu lực';
      const link = v.aff_link || v.prod_link || v.link || '#';
      const directLink = v.link && v.link !== link ? v.link : '';
      const storeLabel = v.campaign_name || v.domain || v.merchant || 'Sàn TMĐT';

      return `
      <div class="voucher-card">
        <div>
          <div class="muted" style="font-size:12px;margin-bottom:4px">${storeLabel} · ${subText}</div>
          <strong>${v.name || v.icon_text || 'Ưu đãi'}</strong>
          <div class="muted" style="font-size:12px;margin-top:4px">${minSpendText}</div>
        </div>
        <div class="voucher-actions">
          ${
            code
              ? `<button type="button" class="chip copy-coupon-btn" data-code="${code}">Mã: ${code} (Chép)</button>`
              : `<span class="badge badge-info">Ưu đãi tự động</span>`
          }
          <div style="display:flex;gap:6px">
            ${directLink ? `<a class="btn btn-ghost" style="padding:8px 10px;font-size:12px" href="${directLink}" target="_blank" rel="noreferrer">Trang gốc</a>` : ''}
            <a class="btn btn-primary" style="padding:8px 12px;font-size:12px" href="${link}" target="_blank" rel="noreferrer">Dùng ngay →</a>
          </div>
        </div>
      </div>`;
    })
    .join('');

  box.querySelectorAll('.copy-coupon-btn').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const code = btn.dataset.code;
      if (code && navigator.clipboard) {
        await navigator.clipboard.writeText(code);
        btn.textContent = `Đã chép: ${code}`;
        setTimeout(() => {
          btn.textContent = `Mã: ${code} (Chép)`;
        }, 1500);
      }
    });
  });
}

async function loadVouchers() {
  const box = document.getElementById('vouchers-list');
  box.innerHTML = '<p class="muted">Đang tải mã giảm giá...</p>';
  try {
    const res = await apiFetch('/api/cashback/vouchers?limit=50');
    state.vouchersCache = res.data || [];
    renderFilteredVouchers();
  } catch {
    box.innerHTML = '<p class="muted">Không tải được mã giảm giá.</p>';
  }
}

async function searchTikTok() {
  const box = document.getElementById('tiktok-products-list');
  const q = document.getElementById('tiktok-keyword').value.trim();
  try {
    const res = await apiFetch(`/api/cashback/tiktok/products?q=${encodeURIComponent(q)}&limit=6`);
    const products = res.data?.products || res.data || [];
    if (!Array.isArray(products) || products.length === 0) {
      box.innerHTML = '<p class="muted">Không tìm thấy sản phẩm phù hợp.</p>';
      return;
    }
    box.innerHTML = products
      .map((p) => {
        const rawPrice =
          p.sales_price?.minimum_amount ??
          p.original_price?.minimum_amount ??
          p.price ??
          0;
        const rawRate = p.commission_rate ?? p.commission?.rate ?? p.rate;
        let publisherRateDecimal = 0;
        if (typeof rawRate === 'number' && Number.isFinite(rawRate)) {
          publisherRateDecimal = rawRate <= 1 ? rawRate : rawRate / 100;
        } else if (typeof rawRate === 'string' && rawRate.trim() !== '') {
          const num = Number(rawRate.replace('%', '').trim());
          if (Number.isFinite(num) && num > 0) {
            publisherRateDecimal = num <= 1 ? num : num / 100;
          }
        }
        const cashbackShare = 0.8;
        const userRateDecimal = publisherRateDecimal * cashbackShare;
        const userRatePct = userRateDecimal * 100;
        const rateLabel =
          userRatePct > 0
            ? userRatePct < 1
              ? `${userRatePct.toFixed(2)}%`
              : `${userRatePct.toFixed(1)}%`
            : 'Theo ngành hàng';

        const imgUrl = p.main_image_url || p.image || '';
        const detailUrl = p.detail_link || p.product_url || '';
        const shopName = p.shop?.name || 'TikTok Shop';
        const rawCommAmount = Number(p.commission?.amount || 0);
        const estCashback =
          rawCommAmount > 0
            ? Math.round(rawCommAmount * cashbackShare)
            : rawPrice > 1 && userRateDecimal > 0
              ? Math.round(Number(rawPrice) * userRateDecimal)
              : 0;

        return `
      <div class="product-card">
        <div class="product-top">
          ${imgUrl ? `<img class="product-thumb" src="${imgUrl}" alt="" loading="lazy" />` : ''}
          <div style="min-width:0;flex:1">
            <div class="product-title">${p.title || p.name || 'Sản phẩm TikTok Shop'}</div>
            <div class="muted" style="font-size:12px;margin-top:4px">${shopName} · Hoàn tiền ${rateLabel}</div>
            ${
              estCashback > 0
                ? `<div class="text-success" style="font-size:12px;font-weight:700;margin-top:2px">Hoàn dự kiến: ~${formatVnd(estCashback)}</div>`
                : `<div class="muted" style="font-size:12px;margin-top:2px">Hoàn ${rateLabel} theo giá mua thực tế</div>`
            }
          </div>
        </div>
        <div class="voucher-actions">
          <span class="badge badge-success" style="white-space:nowrap">${formatVnd(rawPrice)}</span>
          <div style="display:flex;gap:6px">
            ${detailUrl ? `<a class="btn btn-ghost" style="padding:7px 10px;font-size:12px" href="${detailUrl}" target="_blank" rel="noreferrer">Xem SP</a>` : ''}
            ${detailUrl ? `<button type="button" class="btn btn-primary buy-tiktok-btn" style="padding:7px 12px;font-size:12px" data-url="${detailUrl}">Mua & Hoàn tiền →</button>` : ''}
          </div>
        </div>
      </div>`;
      })
      .join('');

    box.querySelectorAll('.buy-tiktok-btn').forEach((btn) => {
      btn.addEventListener('click', async () => {
        if (!requireLoggedIn('Vui lòng đăng nhập hoặc đăng ký tài khoản trước khi tạo link mua hàng để nhận tiền hoàn vào ví!')) {
          return;
        }
        const productUrl = btn.dataset.url;
        if (!productUrl) return;
        setButtonLoading(btn, true, 'Đang tạo link...');
        try {
          const data = await apiFetch('/api/links/generate', {
            method: 'POST',
            body: JSON.stringify({ userId: state.userId, originalUrl: productUrl, wait: true }),
          });
          const targetUrl = data.shortAffUrl || productUrl;
          window.open(targetUrl, '_blank', 'noopener,noreferrer');
          setButtonLoading(btn, false);
          const origHtml = btn.innerHTML;
          btn.textContent = 'Đã mở link ✓';
          setTimeout(() => {
            btn.innerHTML = origHtml;
          }, 2000);
        } catch {
          alert('Hệ thống đang bận, vui lòng chờ 5-10 giây rồi bấm lại.');
          setButtonLoading(btn, false);
        }
      });
    });
  } catch {
    box.innerHTML = '<p class="muted">Không tải được sản phẩm TikTok Shop.</p>';
  }
}

// Events
function closeUserMenu() {
  document.getElementById('user-menu-dropdown').classList.add('hidden');
  document.getElementById('btn-user-profile').setAttribute('aria-expanded', 'false');
}

document.querySelectorAll('.nav-pill').forEach((btn) => {
  btn.addEventListener('click', () => {
    closeUserMenu();
    switchTab(btn.dataset.tab);
  });
});

document.getElementById('btn-user-profile').addEventListener('click', (e) => {
  e.stopPropagation();
  const dropdown = document.getElementById('user-menu-dropdown');
  const isHidden = dropdown.classList.toggle('hidden');
  document.getElementById('btn-user-profile').setAttribute('aria-expanded', String(!isHidden));
});

document.addEventListener('click', (e) => {
  const wrap = document.getElementById('user-menu-wrap');
  if (wrap && !wrap.contains(e.target)) {
    closeUserMenu();
  }
});

document.getElementById('menu-btn-auth').addEventListener('click', () => {
  closeUserMenu();
  showAuthScreen('login');
});

document.getElementById('menu-btn-logout').addEventListener('click', () => {
  closeUserMenu();
  document.getElementById('btn-logout').click();
});

document.getElementById('btn-back-to-app').addEventListener('click', () => {
  showMainApp();
});

document.querySelectorAll('.chip').forEach((chip) => {
  chip.addEventListener('click', () => {
    document.getElementById('original-url-input').value = chip.dataset.sample || '';
  });
});

document.getElementById('link-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const originalUrl = document.getElementById('original-url-input').value.trim();
  const errBox = document.getElementById('link-error');
  const resBox = document.getElementById('generated-result');
  errBox.classList.add('hidden');
  resBox.classList.add('hidden');

  if (!state.token || !state.userId) {
    errBox.innerHTML =
      'Bạn cần <strong>đăng nhập hoặc đăng ký tài khoản</strong> trước khi tạo link để hệ thống ghi nhận đơn hàng và cộng tiền hoàn vào ví của bạn. <button id="btn-inline-auth" type="button" class="chip" style="margin-left:6px;border-color:#ee4d2d;color:#ee4d2d">Đăng nhập / Đăng ký ngay →</button>';
    errBox.classList.remove('hidden');
    const inlineBtn = document.getElementById('btn-inline-auth');
    if (inlineBtn) {
      inlineBtn.addEventListener('click', () => {
        showAuthScreen(
          'register',
          'Vui lòng đăng ký hoặc đăng nhập để tạo link hoàn tiền và nhận tiền về ví của bạn.'
        );
      });
    }
    return;
  }

  const submitBtn = e.currentTarget.querySelector('button[type="submit"]');
  setButtonLoading(submitBtn, true, 'Đang tạo link...');
  try {
    const data = await apiFetch('/api/links/generate', {
      method: 'POST',
      body: JSON.stringify({ userId: state.userId, originalUrl, wait: true }),
    });
    state.lastShortUrl = data.shortAffUrl || data.statusUrl;
    document.getElementById('btn-go-buy').href = state.lastShortUrl;
    const previewEl = document.getElementById('generated-preview');
    if (data.preview?.productTitle && data.preview?.estimatedCashback) {
      const ratePct = data.preview.commissionRate
        ? ` (${(data.preview.commissionRate * 100).toFixed(1)}%)`
        : '';
      previewEl.innerHTML = `<strong>${data.preview.productTitle}</strong> · Giá ${formatVnd(data.preview.productPrice)} · <span class="text-success">Hoàn dự kiến ~${formatVnd(Math.round(data.preview.estimatedCashback))}${ratePct}</span>`;
    } else if (data.preview?.note) {
      previewEl.textContent = data.preview.note;
    } else {
      previewEl.textContent = 'Hoàn tiền theo tỷ lệ ngành hàng của sàn (tự động cập nhật khi có đơn).';
    }
    resBox.classList.remove('hidden');
  } catch (err) {
    errBox.textContent = err.message;
    errBox.classList.remove('hidden');
  } finally {
    setButtonLoading(submitBtn, false);
  }
});

document.getElementById('btn-copy-link').addEventListener('click', async () => {
  if (state.lastShortUrl && navigator.clipboard) {
    await navigator.clipboard.writeText(state.lastShortUrl);
    document.getElementById('btn-copy-link').textContent = 'Đã chép!';
    setTimeout(() => {
      document.getElementById('btn-copy-link').textContent = 'Sao chép';
    }, 1500);
  }
});

document.getElementById('order-status-filter').addEventListener('change', loadOrders);
document.getElementById('btn-load-vouchers').addEventListener('click', loadVouchers);
document.getElementById('voucher-merchant').addEventListener('change', renderFilteredVouchers);
document.getElementById('voucher-search').addEventListener('input', renderFilteredVouchers);
document.getElementById('voucher-type').addEventListener('change', renderFilteredVouchers);
document.getElementById('voucher-min-discount').addEventListener('change', renderFilteredVouchers);
document.getElementById('voucher-sort').addEventListener('change', renderFilteredVouchers);
document.getElementById('btn-search-tiktok').addEventListener('click', searchTikTok);

document.getElementById('btn-open-withdraw').addEventListener('click', () => {
  if (!requireLoggedIn('Vui lòng đăng nhập tài khoản để thực hiện rút tiền hoàn về ngân hàng.')) {
    return;
  }
  document.getElementById('withdraw-modal').classList.remove('hidden');
});
document.getElementById('btn-close-withdraw').addEventListener('click', () => {
  document.getElementById('withdraw-modal').classList.add('hidden');
});

document.getElementById('withdraw-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const amount = Number(document.getElementById('withdraw-amount').value);
  const fb = document.getElementById('withdraw-feedback');
  fb.classList.add('hidden');
  if (!Number.isFinite(amount) || amount < 50000) {
    fb.className = 'alert alert-error';
    fb.textContent = 'Số tiền rút tối thiểu là 50.000 ₫.';
    fb.classList.remove('hidden');
    return;
  }
  const submitBtn = e.currentTarget.querySelector('button[type="submit"]');
  setButtonLoading(submitBtn, true, 'Đang gửi yêu cầu...');
  try {
    await apiFetch('/api/withdrawals', {
      method: 'POST',
      body: JSON.stringify({ userId: state.userId, amount }),
    });
    fb.className = 'alert alert-success';
    fb.textContent = `Yêu cầu rút ${formatVnd(amount)} đã được ghi nhận!`;
    fb.classList.remove('hidden');
    await loadUser();
  } catch (err) {
    fb.className = 'alert alert-error';
    fb.textContent = err.message;
    fb.classList.remove('hidden');
  } finally {
    setButtonLoading(submitBtn, false);
  }
});

let pendingBankPayload = null;

function renderPinDots(pinValue) {
  const dots = document.querySelectorAll('#pin-dots-box .pin-dot');
  dots.forEach((dot, idx) => {
    dot.classList.toggle('filled', idx < pinValue.length);
  });
  document.getElementById('btn-confirm-pin').disabled = pinValue.length !== 6;
}

function openPinModal(bankPayload) {
  pendingBankPayload = bankPayload;
  const titleEl = document.getElementById('pin-modal-title');
  const descEl = document.getElementById('pin-modal-desc');
  const pinInput = document.getElementById('pin-hidden-input');
  const fb = document.getElementById('pin-feedback');

  if (state.user?.hasPin) {
    titleEl.textContent = 'Nhập mã PIN 6 số để xác nhận';
    descEl.textContent = 'Nhập mã PIN bảo mật của bạn để lưu thay đổi ngân hàng.';
  } else {
    titleEl.textContent = 'Thiết lập mã PIN 6 số bảo mật';
    descEl.textContent = 'Tạo mã PIN gồm 6 chữ số để bảo vệ khi đổi thông tin ngân hàng về sau.';
  }

  pinInput.value = '';
  renderPinDots('');
  fb.classList.add('hidden');
  document.getElementById('pin-modal').classList.remove('hidden');
  setTimeout(() => pinInput.focus(), 50);
}

document.getElementById('pin-dots-box').addEventListener('click', () => {
  document.getElementById('pin-hidden-input').focus();
});

document.getElementById('pin-hidden-input').addEventListener('input', (e) => {
  const digitsOnly = e.target.value.replace(/\D/g, '').slice(0, 6);
  e.target.value = digitsOnly;
  renderPinDots(digitsOnly);
  document.getElementById('pin-feedback').classList.add('hidden');
});

document.getElementById('btn-close-pin').addEventListener('click', () => {
  document.getElementById('pin-modal').classList.add('hidden');
  pendingBankPayload = null;
});

document.getElementById('btn-confirm-pin').addEventListener('click', async () => {
  const pin = document.getElementById('pin-hidden-input').value.trim();
  const pinFb = document.getElementById('pin-feedback');
  const bankFb = document.getElementById('bank-feedback');
  if (!pendingBankPayload || !/^\d{6}$/.test(pin)) return;

  const confirmBtn = document.getElementById('btn-confirm-pin');
  setButtonLoading(confirmBtn, true, 'Đang lưu...');
  pinFb.classList.add('hidden');

  try {
    await apiFetch(`/api/users/${state.userId}/bank-info`, {
      method: 'PATCH',
      body: JSON.stringify({ ...pendingBankPayload, pin }),
    });
    document.getElementById('pin-modal').classList.add('hidden');
    pendingBankPayload = null;
    bankFb.className = 'alert alert-success';
    bankFb.textContent = 'Đã xác nhận mã PIN và lưu thông tin ngân hàng!';
    bankFb.classList.remove('hidden');
    await loadUser();
  } catch (err) {
    pinFb.className = 'alert alert-error';
    pinFb.textContent = err.message;
    pinFb.classList.remove('hidden');
    document.getElementById('pin-hidden-input').value = '';
    renderPinDots('');
    document.getElementById('pin-hidden-input').focus();
  } finally {
    setButtonLoading(confirmBtn, false);
    confirmBtn.disabled = document.getElementById('pin-hidden-input').value.length !== 6;
  }
});

document.getElementById('reg-fullname').addEventListener('input', (e) => {
  e.target.value = formatVietnameseNameLive(e.target.value);
});

document.getElementById('bank-holder').addEventListener('input', (e) => {
  e.target.value = formatVietnameseNameLive(e.target.value);
});

document.getElementById('bank-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const fb = document.getElementById('bank-feedback');
  fb.classList.add('hidden');

  const bankName = document.getElementById('bank-name').value.trim();
  const accountNumber = document.getElementById('bank-account').value.trim();
  const accountHolder = normalizeVietnameseNameStrict(document.getElementById('bank-holder').value);
  document.getElementById('bank-holder').value = accountHolder;
  if (!bankName || !accountNumber || !accountHolder) return;

  if (state.user?.fullName) {
    const expectedName = normalizeVietnameseNameStrict(state.user.fullName);
    if (accountHolder !== expectedName) {
      fb.className = 'alert alert-error';
      fb.textContent = `Tên chủ tài khoản ngân hàng phải trùng khớp với họ tên đã đăng ký (${expectedName}).`;
      fb.classList.remove('hidden');
      return;
    }
  }

  openPinModal({ bankName, accountNumber, accountHolder });
});

// Auth Handlers
document.getElementById('auth-tab-login').addEventListener('click', () => switchAuthTab('login'));
document.getElementById('auth-tab-register').addEventListener('click', () => switchAuthTab('register'));

document.getElementById('login-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const fb = document.getElementById('login-feedback');
  const submitBtn = e.currentTarget.querySelector('button[type="submit"]');
  fb.classList.add('hidden');
  setButtonLoading(submitBtn, true, 'Đang đăng nhập...');
  try {
    const res = await apiFetch('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({
        email: document.getElementById('login-email').value.trim(),
        password: document.getElementById('login-password').value,
      }),
    });
    state.token = res.token;
    localStorage.setItem('hoantien_token', res.token);
    applyUserToUi(res.user);
    showMainApp();
    switchTab('home');
    loadStores();
    searchTikTok();
    openGuideModal();
  } catch (err) {
    fb.className = 'alert alert-error';
    fb.textContent = err.message;
    fb.classList.remove('hidden');
  } finally {
    setButtonLoading(submitBtn, false);
  }
});

let pendingRegForm = null;
let currentOtpSessionId = '';
let otpResendTimer = null;

function getOtpCodeValue() {
  return Array.from(document.querySelectorAll('#otp-inputs-row .otp-digit'))
    .map((el) => el.value.trim())
    .join('');
}

function clearOtpInputs() {
  document.querySelectorAll('#otp-inputs-row .otp-digit').forEach((el) => {
    el.value = '';
  });
  document.getElementById('btn-verify-otp').disabled = true;
}

function startOtpResendCountdown() {
  if (otpResendTimer) clearInterval(otpResendTimer);
  let seconds = 60;
  const timerText = document.getElementById('otp-timer-text');
  const resendBtn = document.getElementById('btn-resend-otp');
  timerText.classList.remove('hidden');
  resendBtn.classList.add('hidden');
  timerText.textContent = `Gửi lại mã sau ${seconds}s`;

  otpResendTimer = setInterval(() => {
    seconds -= 1;
    if (seconds <= 0) {
      clearInterval(otpResendTimer);
      timerText.classList.add('hidden');
      resendBtn.classList.remove('hidden');
    } else {
      timerText.textContent = `Gửi lại mã sau ${seconds}s`;
    }
  }, 1000);
}

async function requestRegistrationOtp(regPayload) {
  const res = await apiFetch('/api/auth/register/request-otp', {
    method: 'POST',
    body: JSON.stringify(regPayload),
  });
  pendingRegForm = regPayload;
  currentOtpSessionId = res.otpSessionId;
  document.getElementById('otp-phone-display').textContent = res.maskedPhone || regPayload.phone;
  const demoBanner = document.getElementById('otp-demo-banner');
  if (res.demoOtp) {
    demoBanner.innerHTML = `Chế độ thử nghiệm SMS: Mã OTP gửi về SĐT của bạn là <strong>${res.demoOtp}</strong>`;
    demoBanner.classList.remove('hidden');
  } else {
    demoBanner.classList.add('hidden');
  }

  clearOtpInputs();
  document.getElementById('otp-feedback').classList.add('hidden');
  document.getElementById('otp-modal').classList.remove('hidden');
  startOtpResendCountdown();
  setTimeout(() => {
    const firstBox = document.querySelector('#otp-inputs-row .otp-digit');
    if (firstBox) firstBox.focus();
  }, 50);
}

document.querySelectorAll('#otp-inputs-row .otp-digit').forEach((input, idx, all) => {
  input.addEventListener('input', (e) => {
    const val = e.target.value.replace(/\D/g, '');
    if (val.length > 1) {
      // Handle paste across boxes
      val.slice(0, 6).split('').forEach((ch, offset) => {
        if (all[idx + offset]) all[idx + offset].value = ch;
      });
      const nextIdx = Math.min(idx + val.length, 5);
      all[nextIdx].focus();
    } else {
      e.target.value = val;
      if (val && idx < all.length - 1) {
        all[idx + 1].focus();
      }
    }
    document.getElementById('btn-verify-otp').disabled = getOtpCodeValue().length !== 6;
    document.getElementById('otp-feedback').classList.add('hidden');
  });

  input.addEventListener('keydown', (e) => {
    if (e.key === 'Backspace' && !e.target.value && idx > 0) {
      all[idx - 1].focus();
      all[idx - 1].value = '';
      document.getElementById('btn-verify-otp').disabled = true;
    }
  });
});

document.getElementById('btn-close-otp').addEventListener('click', () => {
  document.getElementById('otp-modal').classList.add('hidden');
  if (otpResendTimer) clearInterval(otpResendTimer);
});

document.getElementById('btn-resend-otp').addEventListener('click', async () => {
  if (!pendingRegForm) return;
  try {
    await requestRegistrationOtp(pendingRegForm);
  } catch (err) {
    const otpFb = document.getElementById('otp-feedback');
    otpFb.className = 'alert alert-error';
    otpFb.textContent = err.message;
    otpFb.classList.remove('hidden');
  }
});

document.getElementById('btn-verify-otp').addEventListener('click', async () => {
  const otp = getOtpCodeValue();
  const otpFb = document.getElementById('otp-feedback');
  if (!currentOtpSessionId || otp.length !== 6) return;

  const verifyBtn = document.getElementById('btn-verify-otp');
  verifyBtn.disabled = true;
  verifyBtn.textContent = 'Đang xác thực...';
  otpFb.classList.add('hidden');

  try {
    const res = await apiFetch('/api/auth/register/verify-otp', {
      method: 'POST',
      body: JSON.stringify({ otpSessionId: currentOtpSessionId, otp }),
    });
    document.getElementById('otp-modal').classList.add('hidden');
    if (otpResendTimer) clearInterval(otpResendTimer);
    document.getElementById('register-form').reset();
    switchAuthTab('login');
    document.getElementById('login-email').value = res.user?.email || pendingRegForm?.email || '';
    document.getElementById('login-password').value = '';
    const loginFb = document.getElementById('login-feedback');
    loginFb.className = 'alert alert-success';
    loginFb.textContent = 'Đăng ký tài khoản thành công! Vui lòng đăng nhập để vào ZUVIO.';
    loginFb.classList.remove('hidden');
    pendingRegForm = null;
    currentOtpSessionId = '';
  } catch (err) {
    otpFb.className = 'alert alert-error';
    otpFb.textContent = err.message;
    otpFb.classList.remove('hidden');
    clearOtpInputs();
    const firstBox = document.querySelector('#otp-inputs-row .otp-digit');
    if (firstBox) firstBox.focus();
  } finally {
    verifyBtn.textContent = 'Xác nhận OTP & Đăng ký';
    verifyBtn.disabled = getOtpCodeValue().length !== 6;
  }
});

document.getElementById('register-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const fb = document.getElementById('register-feedback');
  fb.classList.add('hidden');
  const password = document.getElementById('reg-password').value;
  const confirm = document.getElementById('reg-password-confirm').value;
  if (password !== confirm) {
    fb.className = 'alert alert-error';
    fb.textContent = 'Mật khẩu nhập lại không khớp. Vui lòng kiểm tra lại!';
    fb.classList.remove('hidden');
    return;
  }

  const submitBtn = e.currentTarget.querySelector('button[type="submit"]');
  setButtonLoading(submitBtn, true, 'Đang xử lý...');
  try {
    const referralCode = document.getElementById('reg-referral').value.trim().toUpperCase();
    await requestRegistrationOtp({
      fullName: document.getElementById('reg-fullname').value.trim(),
      phone: document.getElementById('reg-phone').value.trim(),
      email: document.getElementById('reg-email').value.trim(),
      password,
      ...(referralCode ? { referralCode } : {}),
    });
  } catch (err) {
    fb.className = 'alert alert-error';
    fb.textContent = err.message;
    fb.classList.remove('hidden');
  } finally {
    setButtonLoading(submitBtn, false);
  }
});

document.getElementById('btn-logout').addEventListener('click', () => {
  state.token = '';
  localStorage.removeItem('hoantien_token');
  applyGuestUi();
  switchTab('home');
  showAuthScreen('login');
});

function openGuideModal() {
  document.getElementById('guide-modal').classList.remove('hidden');
}

function closeGuideModal() {
  document.getElementById('guide-modal').classList.add('hidden');
}

document.getElementById('btn-open-guide').addEventListener('click', openGuideModal);
document.getElementById('btn-close-guide').addEventListener('click', closeGuideModal);
document.getElementById('btn-ack-guide').addEventListener('click', closeGuideModal);
document.getElementById('guide-modal').addEventListener('click', (e) => {
  if (e.target.id === 'guide-modal') closeGuideModal();
});

async function copyReferralText(text, label) {
  const fb = document.getElementById('referral-copy-feedback');
  if (!text || text === '---') return;
  try {
    await navigator.clipboard.writeText(text);
    fb.className = 'alert alert-success';
    fb.textContent = `Đã sao chép ${label}: ${text}`;
    fb.classList.remove('hidden');
  } catch {
    fb.className = 'alert alert-error';
    fb.textContent = 'Không thể tự động sao chép, vui lòng bôi đen và copy thủ công.';
    fb.classList.remove('hidden');
  }
}

document.getElementById('btn-copy-ref-code').addEventListener('click', () => {
  copyReferralText(document.getElementById('my-referral-code').textContent.trim(), 'mã giới thiệu');
});

document.getElementById('btn-copy-ref-link').addEventListener('click', () => {
  copyReferralText(document.getElementById('my-referral-link').value.trim(), 'link giới thiệu');
});

async function bootstrapApp() {
  const refParam = new URLSearchParams(window.location.search).get('ref');
  if (refParam) {
    const refInput = document.getElementById('reg-referral');
    if (refInput) refInput.value = refParam.trim().toUpperCase();
  }
  if (!state.token) {
    applyGuestUi();
    showMainApp();
    loadStores();
    searchTikTok();
    openGuideModal();
    return;
  }
  try {
    const user = await apiFetch('/api/auth/me', {
      headers: { Authorization: `Bearer ${state.token}` },
    });
    applyUserToUi(user);
    showMainApp();
    loadStores();
    searchTikTok();
    openGuideModal();
  } catch {
    localStorage.removeItem('hoantien_token');
    state.token = '';
    applyGuestUi();
    showMainApp();
    loadStores();
    searchTikTok();
    openGuideModal();
  }
}

// CSKH 24/7 Live Chat Box
(function initCskhChat() {
  const openBtn = document.getElementById('btn-open-cskh-chat');
  const closeBtn = document.getElementById('btn-close-cskh-chat');
  const chatBox = document.getElementById('cskh-chat-box');
  const floatingWrap = document.querySelector('.floating-support');
  const msgBox = document.getElementById('cskh-chat-messages');
  const form = document.getElementById('cskh-chat-form');
  const input = document.getElementById('cskh-chat-input');
  const guestBar = document.getElementById('cskh-guest-bar');
  const guestContact = document.getElementById('cskh-guest-contact');

  if (!openBtn || !closeBtn || !chatBox || !msgBox || !form || !input) return;

  let pollTimer = null;

  function escapeHtmlChat(str) {
    return String(str ?? '')
      .replaceAll('&', '&amp;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;')
      .replaceAll('"', '&quot;')
      .replaceAll("'", '&#39;');
  }

  function getSessionId() {
    if (state.userId) return `user_${state.userId}`;
    let sid = localStorage.getItem('zuvio_chat_session');
    if (!sid) {
      sid = `guest_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
      localStorage.setItem('zuvio_chat_session', sid);
    }
    return sid;
  }

  function renderMessages(items) {
    const welcome = `
      <div class="cskh-msg cskh-msg-staff">
        Xin chào! Nhân viên trực ZUVIO đang sẵn sàng hỗ trợ bạn (đơn hoàn tiền, rút tiền, quên PIN/mật khẩu). Bạn cần hỗ trợ gì ạ?
      </div>`;
    const rows = (items || [])
      .map((m) => {
        const cls = m.senderRole === 'customer' ? 'cskh-msg cskh-msg-customer' : 'cskh-msg cskh-msg-staff';
        const time = new Date(m.createdAt).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' });
        return `<div class="${cls}">${escapeHtmlChat(m.message)}<span class="cskh-msg-time">${time}</span></div>`;
      })
      .join('');
    const shouldScroll = msgBox.scrollTop + msgBox.clientHeight >= msgBox.scrollHeight - 40;
    msgBox.innerHTML = welcome + rows;
    if (shouldScroll || items.length === 0) {
      msgBox.scrollTop = msgBox.scrollHeight;
    }
  }

  async function loadMessages() {
    try {
      const sid = encodeURIComponent(getSessionId());
      const data = await apiFetch(`/api/support/messages?sessionId=${sid}`);
      renderMessages(data.items || []);
    } catch {
      // Ignore transient network errors during polling
    }
  }

  function openChat() {
    if (state.userId) {
      guestBar.classList.add('hidden');
    } else {
      guestBar.classList.remove('hidden');
      guestContact.value = localStorage.getItem('zuvio_chat_guest_contact') || '';
    }
    renderMessages([]);
    chatBox.classList.remove('hidden');
    if (floatingWrap) floatingWrap.classList.add('hidden');
    loadMessages().then(() => {
      msgBox.scrollTop = msgBox.scrollHeight;
    });
    if (pollTimer) clearInterval(pollTimer);
    pollTimer = setInterval(loadMessages, 2500);
    setTimeout(() => input.focus(), 60);
  }

  function closeChat() {
    chatBox.classList.add('hidden');
    if (floatingWrap) floatingWrap.classList.remove('hidden');
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
  }

  openBtn.addEventListener('click', openChat);
  closeBtn.addEventListener('click', closeChat);

  if (guestContact) {
    guestContact.addEventListener('input', () => {
      localStorage.setItem('zuvio_chat_guest_contact', guestContact.value.trim());
    });
  }

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const text = input.value.trim();
    if (!text) return;
    const submitBtn = form.querySelector('button[type="submit"]');
    input.value = '';
    if (submitBtn) submitBtn.disabled = true;

    try {
      const senderName = state.user?.fullName || state.user?.email || guestContact?.value.trim() || 'Khách hàng';
      const senderContact = state.user?.phone || state.user?.email || guestContact?.value.trim() || '';
      await apiFetch('/api/support/messages', {
        method: 'POST',
        body: JSON.stringify({
          sessionId: getSessionId(),
          userId: state.userId || null,
          senderName,
          senderContact,
          message: text,
        }),
      });
      await loadMessages();
      msgBox.scrollTop = msgBox.scrollHeight;
    } catch (err) {
      alert(err.message || 'Không gửi được tin nhắn, vui lòng thử lại.');
      input.value = text;
    } finally {
      if (submitBtn) submitBtn.disabled = false;
      input.focus();
    }
  });
})();

// Lock zoom on PC (Ctrl/Cmd + wheel/keys, trackpad pinch) and Mobile (pinch, iOS gestures)
(function lockZoom() {
  const prevent = (e) => e.preventDefault();

  window.addEventListener(
    'wheel',
    (e) => {
      if (e.ctrlKey || e.metaKey) e.preventDefault();
    },
    { passive: false }
  );

  window.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && ['+', '=', '-', '_', '0', 'Add', 'Subtract'].includes(e.key)) {
      e.preventDefault();
    }
  });

  ['gesturestart', 'gesturechange', 'gestureend'].forEach((evt) => {
    document.addEventListener(evt, prevent, { passive: false });
  });

  document.addEventListener(
    'touchstart',
    (e) => {
      if (e.touches.length > 1) e.preventDefault();
    },
    { passive: false }
  );

  document.addEventListener(
    'touchmove',
    (e) => {
      if (e.touches.length > 1 || (typeof e.scale === 'number' && e.scale !== 1)) {
        e.preventDefault();
      }
    },
    { passive: false }
  );
})();

// Init
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => {});
  });
}
bootstrapApp();
