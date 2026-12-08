let adminKey = localStorage.getItem('zuvio_admin_key') || '';
let allUsersCache = [];

function formatVnd(value) {
  return `${Math.round(Number(value) || 0).toLocaleString('vi-VN')} ₫`;
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

async function adminFetch(url, options = {}) {
  const res = await fetch(url, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      'x-admin-key': adminKey,
      ...(options.headers || {}),
    },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || `Lỗi ${res.status}`);
  }
  return data;
}

function showAdminPortal() {
  document.getElementById('admin-auth-gate').classList.add('hidden');
  document.getElementById('admin-main').classList.remove('hidden');
}

function showAdminGate() {
  document.getElementById('admin-main').classList.add('hidden');
  document.getElementById('admin-auth-gate').classList.remove('hidden');
}

async function loadOverview() {
  const data = await adminFetch('/api/admin/overview');
  const { users, orders, withdrawals, referrals } = data;

  document.getElementById('kpi-users').textContent = String(users.totalUsers);
  document.getElementById('kpi-users-sub').textContent = `${users.usersWithBank} có STK · ${users.usersWithPin} có PIN`;

  const totalUserBalances = (users.totalAvailableBalance || 0) + (users.totalPendingBalance || 0);
  document.getElementById('kpi-balances').textContent = formatVnd(totalUserBalances);
  document.getElementById('kpi-balances-sub').textContent =
    `Khả dụng: ${formatVnd(users.totalAvailableBalance)} · Chờ: ${formatVnd(users.totalPendingBalance)}`;

  document.getElementById('kpi-orders').textContent = formatVnd(orders.ownerProfit || 0);
  document.getElementById('kpi-orders-sub').textContent =
    `${orders.approvedCount} duyệt · ${orders.pendingCount} chờ · GT: ${formatVnd(referrals.approvedAmount)}`;

  document.getElementById('kpi-withdrawals').textContent = formatVnd(withdrawals.paidAmount || 0);
  document.getElementById('kpi-withdrawals-sub').textContent =
    `${withdrawals.requestedCount} chờ chuyển (${formatVnd(withdrawals.requestedAmount)})`;

  const alertTotal = (users.duplicateStkGroups || 0) + (users.nameMismatchCount || 0);
  document.getElementById('kpi-alerts').textContent = String(alertTotal);
  document.getElementById('kpi-alerts-sub').textContent =
    `${users.duplicateStkGroups} nhóm trùng STK · ${users.nameMismatchCount} lệch tên`;

  const banner = document.getElementById('admin-security-banner');
  if (alertTotal > 0) {
    banner.textContent = `Cảnh báo giám sát STK: Phát hiện ${users.duplicateStkGroups} nhóm tài khoản dùng trùng Số tài khoản ngân hàng và ${users.nameMismatchCount} tài khoản có tên chủ TK khác với họ tên đăng ký.`;
    banner.classList.remove('hidden');
  } else {
    banner.classList.add('hidden');
  }
}

function renderUsersTable() {
  const tbody = document.getElementById('admin-users-tbody');
  const q = document.getElementById('admin-user-search').value.trim().toLowerCase();
  const filter = document.getElementById('admin-user-filter').value;

  let filtered = allUsersCache;
  if (filter === 'with-bank') {
    filtered = filtered.filter((u) => u.bankInfo?.accountNumber);
  } else if (filter === 'alerts') {
    filtered = filtered.filter((u) => u.isDuplicateStk || u.nameMismatch);
  }

  if (q) {
    filtered = filtered.filter((u) => {
      const hay = [
        String(u.id),
        u.fullName || '',
        u.email || '',
        u.phone || '',
        u.subIdCode || '',
        u.referralCode || '',
        u.bankInfo?.bankName || '',
        u.bankInfo?.accountNumber || '',
        u.bankInfo?.accountHolder || '',
      ]
        .join(' ')
        .toLowerCase();
      return hay.includes(q);
    });
  }

  if (filtered.length === 0) {
    tbody.innerHTML = '<tr><td colspan="8" class="muted">Không có người dùng phù hợp.</td></tr>';
    return;
  }

  tbody.innerHTML = filtered
    .map((u) => {
      const bankHtml = u.bankInfo?.accountNumber
        ? `<strong>${escapeHtml(u.bankInfo.bankName)}</strong><br/><span class="mono">${escapeHtml(u.bankInfo.accountNumber)}</span>`
        : '<span class="muted">Chưa liên kết</span>';
      const holderHtml = u.bankInfo?.accountHolder
        ? `${escapeHtml(u.bankInfo.accountHolder)}<br/><span class="muted" style="font-size:11px">${u.hasPin ? 'Đã cài PIN' : 'Chưa cài PIN'}</span>`
        : `<span class="muted" style="font-size:11px">${u.hasPin ? 'Đã cài PIN' : 'Chưa cài PIN'}</span>`;

      const alerts = [];
      if (u.isDuplicateStk) {
        alerts.push(`<span class="badge badge-danger">Trùng STK (${u.stkDuplicateCount} TK)</span>`);
      }
      if (u.nameMismatch) {
        alerts.push('<span class="badge badge-warning">Lệch tên chủ TK</span>');
      }
      if (alerts.length === 0) {
        alerts.push('<span class="badge badge-success">Bình thường</span>');
      }

      return `
      <tr>
        <td>
          <strong>#${u.id}</strong><br/>
          <span class="mono muted" style="font-size:11px">${escapeHtml(u.subIdCode)}</span><br/>
          <span class="muted" style="font-size:11px">GT: ${escapeHtml(u.referralCode || '---')}</span>
        </td>
        <td>
          <button type="button" class="btn-link btn-view-user" data-user-id="${u.id}" style="background:none;border:none;padding:0;text-align:left;cursor:pointer;color:#0f172a;font-weight:700;text-decoration:underline">
            ${escapeHtml(u.fullName || 'Chưa đặt tên')}
          </button><br/>
          <span class="muted" style="font-size:12px">${escapeHtml(u.phone || 'Chưa có SĐT')}</span><br/>
          <span class="muted" style="font-size:12px">${escapeHtml(u.email)}</span>
        </td>
        <td>${bankHtml}</td>
        <td>${holderHtml}</td>
        <td class="text-warning"><strong>${formatVnd(u.pendingBalance)}</strong></td>
        <td class="text-success"><strong>${formatVnd(u.availableBalance)}</strong></td>
        <td><div style="display:flex;flex-direction:column;gap:4px">${alerts.join('')}</div></td>
        <td>
          <div style="display:flex;flex-direction:column;gap:6px">
            <button type="button" class="btn btn-primary btn-view-user" data-user-id="${u.id}" style="padding:6px 10px;font-size:12px">
              Xem đơn &amp; SP
            </button>
            <button type="button" class="btn btn-ghost btn-adjust-balance" data-user-id="${u.id}" style="padding:6px 10px;font-size:12px">
              Điều chỉnh số dư
            </button>
            <button type="button" class="btn btn-ghost btn-reset-password" data-user-id="${u.id}" style="padding:6px 10px;font-size:12px">
              Đổi mật khẩu
            </button>
            ${
              u.hasPin
                ? `<button type="button" class="btn btn-ghost btn-reset-pin" data-user-id="${u.id}" style="padding:6px 10px;font-size:12px;color:#b91c1c">Xóa mã PIN</button>`
                : ''
            }
          </div>
        </td>
      </tr>`;
    })
    .join('');

  tbody.querySelectorAll('.btn-view-user').forEach((btn) => {
    btn.addEventListener('click', () => {
      const uid = Number(btn.dataset.userId);
      openUserDetailModal(uid);
    });
  });

  tbody.querySelectorAll('.btn-adjust-balance').forEach((btn) => {
    btn.addEventListener('click', () => {
      const uid = Number(btn.dataset.userId);
      const user = allUsersCache.find((item) => item.id === uid);
      if (!user) return;
      activeAdjustUser = user;
      document.getElementById('adjust-user-id').value = String(user.id);
      document.getElementById('adjust-user-info').textContent =
        `#${user.id} ${user.fullName || user.email} · Chờ duyệt: ${formatVnd(user.pendingBalance)} · Khả dụng: ${formatVnd(user.availableBalance)}`;
      document.getElementById('adjust-pending-delta').value = '';
      document.getElementById('adjust-available-delta').value = '';
      document.getElementById('adjust-reason').value = '';
      document.getElementById('adjust-feedback').classList.add('hidden');
      updateAdjustPreview();
      document.getElementById('adjust-balance-modal').classList.remove('hidden');
    });
  });

  tbody.querySelectorAll('.btn-reset-password').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const uid = Number(btn.dataset.userId);
      const user = allUsersCache.find((item) => item.id === uid);
      if (!user) return;
      const newPassword = window.prompt(
        `Nhập mật khẩu mới cho #${user.id} ${user.fullName || user.email} (tối thiểu 6 ký tự):`
      );
      if (newPassword === null) return;
      if (newPassword.length < 6) {
        alert('Mật khẩu mới phải có ít nhất 6 ký tự.');
        return;
      }
      btn.disabled = true;
      try {
        await adminFetch(`/api/admin/users/${uid}/reset-password`, {
          method: 'POST',
          body: JSON.stringify({ newPassword }),
        });
        alert(`Đã đổi mật khẩu mới cho #${user.id} (${user.email}).`);
        await refreshAllAdminData();
      } catch (err) {
        alert(err.message);
        btn.disabled = false;
      }
    });
  });

  tbody.querySelectorAll('.btn-reset-pin').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const uid = Number(btn.dataset.userId);
      const user = allUsersCache.find((item) => item.id === uid);
      if (!user) return;
      if (!window.confirm(`Xóa mã PIN hiện tại của #${user.id} ${user.fullName || user.email}? Sau khi xóa, khách sẽ tự đặt mã PIN 6 số mới.`)) {
        return;
      }
      btn.disabled = true;
      try {
        await adminFetch(`/api/admin/users/${uid}/reset-pin`, { method: 'POST' });
        alert(`Đã xóa mã PIN của #${user.id}. Khách có thể tự tạo PIN mới.`);
        await refreshAllAdminData();
      } catch (err) {
        alert(err.message);
        btn.disabled = false;
      }
    });
  });
}

async function loadUsers() {
  const data = await adminFetch('/api/admin/users');
  allUsersCache = data.items || [];
  renderUsersTable();
}

async function loadWithdrawals() {
  const tbody = document.getElementById('admin-withdrawals-tbody');
  const status = document.getElementById('admin-withdrawal-filter').value;
  const query = status ? `?status=${encodeURIComponent(status)}` : '';
  const data = await adminFetch(`/api/admin/withdrawals${query}`);
  const items = data.items || [];

  if (items.length === 0) {
    tbody.innerHTML = '<tr><td colspan="7" class="muted">Chưa có lệnh rút tiền nào.</td></tr>';
    return;
  }

  tbody.innerHTML = items
    .map((w) => {
      const bank = w.bankInfoSnapshot
        ? `<strong>${escapeHtml(w.bankInfoSnapshot.bankName)}</strong><br/><span class="mono">${escapeHtml(w.bankInfoSnapshot.accountNumber)}</span><br/><span class="muted" style="font-size:11px">${escapeHtml(w.bankInfoSnapshot.accountHolder)}</span>`
        : '<span class="muted">Không có</span>';
      const badge =
        w.status === 'PAID'
          ? '<span class="badge badge-success">Đã chuyển</span>'
          : w.status === 'CANCELLED'
            ? '<span class="badge badge-danger">Đã hủy</span>'
            : '<span class="badge badge-warning">Chờ chuyển</span>';
      const actions =
        w.status === 'REQUESTED'
          ? `<div style="display:flex;gap:6px;flex-wrap:wrap">
               <button type="button" class="btn btn-primary btn-wd-action" data-id="${w.id}" data-status="PAID" style="padding:5px 10px;font-size:12px">Đã chuyển</button>
               <button type="button" class="btn btn-ghost btn-wd-action" data-id="${w.id}" data-status="CANCELLED" style="padding:5px 10px;font-size:12px;color:#dc2626">Hủy</button>
             </div>`
          : '<span class="muted" style="font-size:12px">Đã xử lý</span>';

      return `
      <tr>
        <td><strong>#${w.id}</strong></td>
        <td>
          <strong>${escapeHtml(w.userFullName || 'Thành viên')}</strong><br/>
          <span class="muted" style="font-size:12px">${escapeHtml(w.userPhone || w.userEmail)}</span>
        </td>
        <td>${bank}</td>
        <td><strong style="color:#1d4ed8">${formatVnd(w.amount)}</strong></td>
        <td>${badge}</td>
        <td class="muted" style="font-size:12px">${new Date(w.createdAt).toLocaleString('vi-VN')}</td>
        <td>${actions}</td>
      </tr>`;
    })
    .join('');

  tbody.querySelectorAll('.btn-wd-action').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = btn.dataset.id;
      const status = btn.dataset.status;
      btn.disabled = true;
      try {
        await adminFetch(`/api/withdrawals/${id}/status`, {
          method: 'PATCH',
          body: JSON.stringify({ status }),
        });
        await refreshAllAdminData();
      } catch (err) {
        alert(err.message);
        btn.disabled = false;
      }
    });
  });
}

async function loadOrders() {
  const tbody = document.getElementById('admin-orders-tbody');
  const status = document.getElementById('admin-order-filter').value;
  const query = status ? `?status=${encodeURIComponent(status)}` : '';
  const data = await adminFetch(`/api/admin/orders${query}`);
  const items = data.items || [];

  if (items.length === 0) {
    tbody.innerHTML = '<tr><td colspan="8" class="muted">Chưa có đơn hàng nào.</td></tr>';
    return;
  }

  tbody.innerHTML = items
    .map((o) => {
      const profit = Math.max(0, o.totalCommission - o.userCashback);
      const badge =
        o.status === 'APPROVED'
          ? '<span class="badge badge-success">Đã duyệt</span>'
          : o.status === 'REJECTED'
            ? '<span class="badge badge-danger">Đã hủy</span>'
            : '<span class="badge badge-warning">Chờ duyệt</span>';
      return `
      <tr>
        <td class="mono"><strong>#${escapeHtml(o.shopeeOrderId)}</strong></td>
        <td>
          <strong>${escapeHtml(o.userFullName || o.userEmail)}</strong><br/>
          <span class="mono muted" style="font-size:11px">${escapeHtml(o.subId)}</span>
        </td>
        <td>${formatVnd(o.orderAmount)}</td>
        <td>${formatVnd(o.totalCommission)}</td>
        <td class="text-success"><strong>${formatVnd(o.userCashback)}</strong></td>
        <td style="color:#1d4ed8"><strong>${formatVnd(profit)}</strong></td>
        <td>${badge}</td>
        <td class="muted" style="font-size:12px">${new Date(o.updatedAt).toLocaleString('vi-VN')}</td>
      </tr>`;
    })
    .join('');
}

async function loadAuditLogs() {
  const tbody = document.getElementById('admin-logs-tbody');
  const data = await adminFetch('/api/admin/audit-logs');
  const items = data.items || [];

  if (items.length === 0) {
    tbody.innerHTML = '<tr><td colspan="5" class="muted">Chưa có nhật ký thay đổi STK hoặc can thiệp số dư.</td></tr>';
    return;
  }

  tbody.innerHTML = items
    .map((log) => {
      let actionBadge = `<span class="badge">${escapeHtml(log.action)}</span>`;
      let detailText = '';
      const d = log.details || {};

      if (log.action === 'BANK_INFO_UPDATED') {
        actionBadge = '<span class="badge badge-warning">Đổi / Nhập STK</span>';
        const prevStk = d.previousBankInfo?.accountNumber
          ? `${d.previousBankInfo.bankName} ${d.previousBankInfo.accountNumber}`
          : 'Chưa có';
        const nextStk = d.newBankInfo?.accountNumber
          ? `${d.newBankInfo.bankName} ${d.newBankInfo.accountNumber} (${d.newBankInfo.accountHolder})`
          : '---';
        detailText = `Cũ: ${escapeHtml(prevStk)} → Mới: <strong>${escapeHtml(nextStk)}</strong>`;
      } else if (log.action === 'BALANCE_ADJUSTED') {
        actionBadge = '<span class="badge badge-danger">Can thiệp số dư</span>';
        detailText = `Lý do: <strong>${escapeHtml(d.reason || '')}</strong> · Chờ: ${d.pendingDelta >= 0 ? '+' : ''}${formatVnd(d.pendingDelta)} · Khả dụng: ${d.availableDelta >= 0 ? '+' : ''}${formatVnd(d.availableDelta)}`;
      } else if (log.action === 'WITHDRAWAL_STATUS_CHANGED') {
        actionBadge = '<span class="badge badge-success">Xử lý rút tiền</span>';
        detailText = `Lệnh #${d.withdrawalId}: ${formatVnd(d.amount)} → <strong>${escapeHtml(d.newStatus)}</strong>`;
      }

      return `
      <tr>
        <td class="muted" style="font-size:12px;white-space:nowrap">${new Date(log.createdAt).toLocaleString('vi-VN')}</td>
        <td>
          <strong>${escapeHtml(log.userFullName || 'Hệ thống')}</strong><br/>
          <span class="muted" style="font-size:11px">${escapeHtml(log.userEmail || '')}</span>
        </td>
        <td>${actionBadge}</td>
        <td><span class="mono" style="font-size:12px">${escapeHtml(log.actor)}</span></td>
        <td style="font-size:12px">${detailText}</td>
      </tr>`;
    })
    .join('');
}

let activeSupportSessionId = null;
let allSupportSessionsCache = [];
const supportDraftsBySession = {};
let supportPollTimer = null;

function renderSupportSessionsList() {
  const listEl = document.getElementById('admin-support-sessions');
  if (!listEl) return;

  const waitingCount = allSupportSessionsCache.filter((s) => s.lastRole === 'customer').length;
  const badgeEl = document.getElementById('support-unread-badge');
  if (badgeEl) {
    if (waitingCount > 0) {
      badgeEl.textContent = String(waitingCount);
      badgeEl.classList.remove('hidden');
    } else {
      badgeEl.classList.add('hidden');
    }
  }
  document.title = waitingCount > 0 ? `(${waitingCount}) ZUVIO Admin` : 'ZUVIO Admin — Quản trị & Giám sát';

  const search = String(document.getElementById('admin-support-search')?.value || '').trim().toLowerCase();
  const filter = document.getElementById('admin-support-filter')?.value || 'all';

  const filtered = allSupportSessionsCache
    .filter((s) => {
      if (filter === 'waiting' && s.lastRole !== 'customer') return false;
      if (filter === 'replied' && s.lastRole === 'customer') return false;
      if (!search) return true;
      return (
        String(s.senderName || '').toLowerCase().includes(search) ||
        String(s.senderContact || '').toLowerCase().includes(search) ||
        String(s.lastMessage || '').toLowerCase().includes(search)
      );
    })
    .sort((a, b) => {
      // Prioritize unanswered customer messages first, then newest timestamp
      const aWait = a.lastRole === 'customer' ? 1 : 0;
      const bWait = b.lastRole === 'customer' ? 1 : 0;
      if (aWait !== bWait) return bWait - aWait;
      return new Date(b.lastAt).getTime() - new Date(a.lastAt).getTime();
    });

  if (filtered.length === 0) {
    listEl.innerHTML = '<p class="muted" style="font-size:13px;padding:8px">Không có cuộc trò chuyện phù hợp.</p>';
    return;
  }

  listEl.innerHTML = filtered
    .map((s) => {
      const active = s.sessionId === activeSupportSessionId;
      const isWaiting = s.lastRole === 'customer';
      const contact = s.senderContact ? `<div class="muted" style="font-size:11px">${escapeHtml(s.senderContact)}</div>` : '';
      const time = new Date(s.lastAt).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' });
      const badge = isWaiting
        ? '<span class="badge badge-warning" style="font-size:10px">Chờ trả lời</span>'
        : '<span class="badge badge-success" style="font-size:10px">Đã trả lời</span>';
      const hasDraft = Boolean(supportDraftsBySession[s.sessionId]?.trim());
      const draftTag = hasDraft ? '<span style="font-size:10px;color:#b45309;font-weight:700">[Có nháp]</span> ' : '';
      return `
        <button type="button" class="support-session-item" data-session-id="${escapeHtml(s.sessionId)}" style="text-align:left;padding:9px 10px;border-radius:10px;border:1.5px solid ${active ? '#ee4d2d' : isWaiting ? '#fdba74' : '#e2e8f0'};background:${active ? '#fff7ed' : isWaiting ? '#fffbeb' : '#fff'};cursor:pointer">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:6px">
            <strong style="font-size:13px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${escapeHtml(s.senderName)}</strong>
            ${badge}
          </div>
          ${contact}
          <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;margin-top:4px">
            <div class="muted" style="font-size:12px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${draftTag}${escapeHtml(s.lastMessage)}</div>
            <span class="muted" style="font-size:10.5px;flex-shrink:0">${time}</span>
          </div>
        </button>`;
    })
    .join('');

  listEl.querySelectorAll('.support-session-item').forEach((btn) => {
    btn.addEventListener('click', () => {
      const nextId = btn.dataset.sessionId;
      const inputEl = document.getElementById('admin-support-reply-input');
      if (activeSupportSessionId && inputEl) {
        supportDraftsBySession[activeSupportSessionId] = inputEl.value;
      }
      activeSupportSessionId = nextId;
      if (inputEl) {
        inputEl.value = supportDraftsBySession[nextId] || '';
      }
      renderSupportSessionsList();
      loadSupportThread(activeSupportSessionId, true);
    });
  });
}

async function loadSupportSessions(forceScroll = false) {
  const listEl = document.getElementById('admin-support-sessions');
  if (!listEl) return;
  const data = await adminFetch('/api/admin/support/sessions');
  allSupportSessionsCache = data.items || [];
  renderSupportSessionsList();
  if (activeSupportSessionId) {
    await loadSupportThread(activeSupportSessionId, forceScroll);
  }
}

async function loadSupportThread(sessionId, forceScroll = false) {
  const headEl = document.getElementById('admin-support-chat-head');
  const boxEl = document.getElementById('admin-support-messages');
  const inputEl = document.getElementById('admin-support-reply-input');
  const btnEl = document.getElementById('admin-support-reply-btn');
  if (!sessionId || !boxEl) return;

  const sessionMeta = allSupportSessionsCache.find((s) => s.sessionId === sessionId);
  const data = await adminFetch(`/api/admin/support/sessions/${encodeURIComponent(sessionId)}/messages`);
  if (sessionId !== activeSupportSessionId) return;

  const items = data.items || [];
  const customerName = sessionMeta?.senderName || items.find((m) => m.senderRole === 'customer')?.senderName || sessionId;
  const contactPart = sessionMeta?.senderContact ? ` · ${escapeHtml(sessionMeta.senderContact)}` : '';
  const userBtn = sessionMeta?.userId
    ? `<button type="button" id="btn-support-view-user" class="btn btn-ghost" style="padding:5px 10px;font-size:12px">Xem đơn &amp; TK #${sessionMeta.userId}</button>`
    : '';

  headEl.innerHTML = `
    <div>
      <span>Đang trả lời: <strong style="color:#c2410c">${escapeHtml(customerName)}</strong></span>
      <span class="muted" style="font-size:12px;font-weight:500">${contactPart}</span>
    </div>
    ${userBtn}`;

  if (sessionMeta?.userId) {
    document.getElementById('btn-support-view-user')?.addEventListener('click', () => {
      openUserDetailModal(sessionMeta.userId);
    });
  }

  inputEl.disabled = false;
  inputEl.placeholder = `Nhắn trả lời cho ${customerName}...`;
  btnEl.disabled = false;

  const wasNearBottom = boxEl.scrollTop + boxEl.clientHeight >= boxEl.scrollHeight - 40;
  boxEl.innerHTML = items
    .map((m) => {
      const isStaff = m.senderRole === 'staff';
      const time = new Date(m.createdAt).toLocaleString('vi-VN');
      return `
        <div style="align-self:${isStaff ? 'flex-end' : 'flex-start'};max-width:78%;padding:8px 12px;border-radius:12px;background:${isStaff ? '#ee4d2d' : '#ffffff'};color:${isStaff ? '#ffffff' : '#111827'};border:${isStaff ? 'none' : '1px solid #e2e8f0'};font-size:13px;line-height:1.45">
          <div>${escapeHtml(m.message)}</div>
          <div style="font-size:10px;opacity:0.75;margin-top:3px">${time}</div>
        </div>`;
    })
    .join('');

  if (forceScroll || wasNearBottom) {
    boxEl.scrollTop = boxEl.scrollHeight;
  }
}

document.getElementById('admin-support-search')?.addEventListener('input', renderSupportSessionsList);
document.getElementById('admin-support-filter')?.addEventListener('change', renderSupportSessionsList);

document.getElementById('admin-support-reply-input')?.addEventListener('input', (e) => {
  if (activeSupportSessionId) {
    supportDraftsBySession[activeSupportSessionId] = e.target.value;
  }
});

document.querySelectorAll('.btn-quick-reply').forEach((btn) => {
  btn.addEventListener('click', () => {
    if (!activeSupportSessionId) return;
    const inputEl = document.getElementById('admin-support-reply-input');
    if (!inputEl) return;
    inputEl.value = btn.dataset.reply || '';
    supportDraftsBySession[activeSupportSessionId] = inputEl.value;
    inputEl.focus();
  });
});

document.getElementById('btn-refresh-support')?.addEventListener('click', () => {
  loadSupportSessions(true).catch((err) => alert(err.message));
});

document.getElementById('admin-support-reply-form')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!activeSupportSessionId) return;
  const targetSessionId = activeSupportSessionId;
  const inputEl = document.getElementById('admin-support-reply-input');
  const btnEl = document.getElementById('admin-support-reply-btn');
  const message = inputEl.value.trim();
  if (!message) return;
  inputEl.value = '';
  delete supportDraftsBySession[targetSessionId];
  btnEl.disabled = true;
  try {
    await adminFetch(`/api/admin/support/sessions/${encodeURIComponent(targetSessionId)}/reply`, {
      method: 'POST',
      body: JSON.stringify({ message }),
    });
    await loadSupportSessions(true);
  } catch (err) {
    alert(err.message);
    if (activeSupportSessionId === targetSessionId) {
      inputEl.value = message;
    }
    supportDraftsBySession[targetSessionId] = message;
  } finally {
    btnEl.disabled = false;
    inputEl.focus();
  }
});

function startSupportPolling() {
  if (supportPollTimer) clearInterval(supportPollTimer);
  supportPollTimer = setInterval(() => {
    if (!adminKey) return;
    loadSupportSessions(false).catch(() => {});
  }, 4000);
}

async function refreshAllAdminData() {
  await Promise.all([loadOverview(), loadUsers(), loadWithdrawals(), loadOrders(), loadAuditLogs(), loadSupportSessions()]);
  startSupportPolling();
}

// Event Listeners
document.getElementById('admin-login-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const errEl = document.getElementById('admin-login-error');
  errEl.classList.add('hidden');
  adminKey = document.getElementById('admin-key-input').value.trim();
  try {
    await refreshAllAdminData();
    localStorage.setItem('zuvio_admin_key', adminKey);
    showAdminPortal();
  } catch (err) {
    adminKey = '';
    localStorage.removeItem('zuvio_admin_key');
    errEl.textContent = err.message || 'Mã khóa Admin không chính xác.';
    errEl.classList.remove('hidden');
  }
});

document.getElementById('btn-admin-logout').addEventListener('click', () => {
  adminKey = '';
  localStorage.removeItem('zuvio_admin_key');
  showAdminGate();
});

document.getElementById('btn-admin-refresh').addEventListener('click', () => {
  refreshAllAdminData().catch((err) => alert(err.message));
});

document.querySelectorAll('.admin-tab-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    const tab = btn.dataset.adminTab;
    document.querySelectorAll('.admin-tab-btn').forEach((b) => b.classList.toggle('active', b === btn));
    document.querySelectorAll('.admin-panel').forEach((p) => p.classList.toggle('active', p.id === `admin-tab-${tab}`));
  });
});

document.getElementById('admin-user-search').addEventListener('input', renderUsersTable);
document.getElementById('admin-user-filter').addEventListener('change', renderUsersTable);
document.getElementById('admin-withdrawal-filter').addEventListener('change', () => loadWithdrawals());
document.getElementById('admin-order-filter').addEventListener('change', () => loadOrders());

document.getElementById('btn-close-adjust').addEventListener('click', () => {
  document.getElementById('adjust-balance-modal').classList.add('hidden');
});

let activeAdjustUser = null;

function parseSignedIntInput(raw) {
  const cleaned = String(raw || '').replace(/[^\d-]/g, '');
  if (!cleaned || cleaned === '-') return 0;
  const normalized = cleaned.startsWith('-')
    ? '-' + cleaned.slice(1).replace(/-/g, '')
    : cleaned.replace(/-/g, '');
  const n = Number.parseInt(normalized, 10);
  return Number.isFinite(n) ? n : 0;
}

function sanitizeSignedIntField(el) {
  const raw = String(el.value || '');
  const isNeg = raw.trimStart().startsWith('-');
  const digits = raw.replace(/\D/g, '');
  el.value = (isNeg ? '-' : '') + digits;
}

function updateAdjustPreview() {
  const previewEl = document.getElementById('adjust-preview');
  if (!previewEl || !activeAdjustUser) return;
  const pDelta = parseSignedIntInput(document.getElementById('adjust-pending-delta').value);
  const aDelta = parseSignedIntInput(document.getElementById('adjust-available-delta').value);
  const nextPending = Math.round((activeAdjustUser.pendingBalance + pDelta) * 100) / 100;
  const nextAvailable = Math.round((activeAdjustUser.availableBalance + aDelta) * 100) / 100;
  previewEl.innerHTML =
    `Sau điều chỉnh → Chờ duyệt: <strong>${formatVnd(nextPending)}</strong> · Khả dụng: <strong>${formatVnd(nextAvailable)}</strong>`;
}

['adjust-pending-delta', 'adjust-available-delta'].forEach((id) => {
  const el = document.getElementById(id);
  if (!el) return;
  el.addEventListener('input', () => {
    sanitizeSignedIntField(el);
    updateAdjustPreview();
  });
});

document.getElementById('adjust-balance-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const fb = document.getElementById('adjust-feedback');
  fb.classList.add('hidden');
  const userId = document.getElementById('adjust-user-id').value;
  const pendingDelta = parseSignedIntInput(document.getElementById('adjust-pending-delta').value);
  const availableDelta = parseSignedIntInput(document.getElementById('adjust-available-delta').value);
  const reason = document.getElementById('adjust-reason').value.trim();
  const submitBtn = e.currentTarget.querySelector('button[type="submit"]');
  if (submitBtn) submitBtn.disabled = true;

  try {
    await adminFetch(`/api/admin/users/${userId}/adjust-balance`, {
      method: 'POST',
      body: JSON.stringify({ pendingDelta, availableDelta, reason }),
    });
    document.getElementById('adjust-balance-modal').classList.add('hidden');
    await refreshAllAdminData();
  } catch (err) {
    fb.className = 'alert alert-error';
    fb.textContent = err.message;
    fb.classList.remove('hidden');
  } finally {
    if (submitBtn) submitBtn.disabled = false;
  }
});

let activeDetailUserId = null;

function detectPlatformName(urlOrOrder) {
  const s = String(urlOrOrder || '').toLowerCase();
  if (s.includes('tiktok')) return { name: 'TikTok Shop', cls: 'background:#111827;color:#fff' };
  if (s.includes('shopee') || s.includes('shp.ee')) return { name: 'Shopee', cls: 'background:#fff1ed;color:#ee4d2d' };
  if (s.includes('lazada')) return { name: 'Lazada', cls: 'background:#eef2ff;color:#1d4ed8' };
  if (s.includes('tiki') || s.includes('ti.ki')) return { name: 'Tiki', cls: 'background:#eff6ff;color:#1a94ff' };
  if (s.includes('sendo')) return { name: 'Sendo', cls: 'background:#fef2f2;color:#dc2626' };
  return { name: 'Sàn TMĐT', cls: '' };
}

async function fetchAndRenderUserDetail() {
  if (!activeDetailUserId) return;
  const from = document.getElementById('detail-date-from').value;
  const to = document.getElementById('detail-date-to').value;
  const params = new URLSearchParams();
  if (from) params.set('from', from);
  if (to) params.set('to', to);
  const qs = params.toString() ? `?${params.toString()}` : '';

  const data = await adminFetch(`/api/admin/users/${activeDetailUserId}/activity${qs}`);
  const { user, summary, orders, links } = data;

  const bankText = user.bankInfo?.accountNumber
    ? `${user.bankInfo.bankName} · STK ${user.bankInfo.accountNumber}`
    : 'Chưa liên kết STK';
  document.getElementById('detail-user-title').textContent =
    `#${user.id} ${user.fullName || user.email}`;
  document.getElementById('detail-user-sub').textContent =
    `${user.phone || 'Chưa có SĐT'} · ${user.email} · Sub_id: ${user.subIdCode} · ${bankText}`;

  document.getElementById('detail-sum-orders').textContent = String(summary.orderCount || 0);
  document.getElementById('detail-sum-amount').textContent = formatVnd(summary.totalOrderAmount || 0);
  document.getElementById('detail-sum-cashback').textContent = formatVnd(summary.totalUserCashback || 0);
  document.getElementById('detail-sum-profit').textContent = formatVnd(summary.totalOwnerProfit || 0);
  document.getElementById('detail-sum-links').textContent = String(summary.linkCount || 0);

  const ordersTbody = document.getElementById('detail-orders-tbody');
  if (!orders || orders.length === 0) {
    ordersTbody.innerHTML =
      '<tr><td colspan="6" class="muted">Không có đơn hàng nào trong khoảng thời gian đã chọn.</td></tr>';
  } else {
    ordersTbody.innerHTML = orders
      .map((o) => {
        const badge =
          o.status === 'APPROVED'
            ? '<span class="badge badge-success">Đã duyệt</span>'
            : o.status === 'REJECTED'
              ? '<span class="badge badge-danger">Đã hủy</span>'
              : '<span class="badge badge-warning">Chờ duyệt</span>';
        return `
        <tr>
          <td class="mono"><strong>#${escapeHtml(o.shopeeOrderId)}</strong></td>
          <td><span class="mono">${escapeHtml(o.subId)}</span></td>
          <td>${formatVnd(o.orderAmount)}</td>
          <td>Tổng: ${formatVnd(o.totalCommission)}<br/><strong class="text-success">Hoàn: ${formatVnd(o.userCashback)}</strong></td>
          <td>${badge}</td>
          <td class="muted" style="font-size:12px">${new Date(o.updatedAt).toLocaleString('vi-VN')}</td>
        </tr>`;
      })
      .join('');
  }

  const linksTbody = document.getElementById('detail-links-tbody');
  if (!links || links.length === 0) {
    linksTbody.innerHTML =
      '<tr><td colspan="4" class="muted">Khách chưa tạo link sản phẩm nào trong khoảng thời gian đã chọn.</td></tr>';
  } else {
    linksTbody.innerHTML = links
      .map((l) => {
        const plat = detectPlatformName(l.originalUrl);
        const fullUrl = String(l.originalUrl || '');
        const shortDisplay = fullUrl.length > 85 ? `${fullUrl.slice(0, 85)}...` : fullUrl;
        return `
        <tr>
          <td><span class="badge" style="${plat.cls}">${escapeHtml(plat.name)}</span></td>
          <td style="word-break:break-all;font-size:12px" title="${escapeHtml(fullUrl)}">${escapeHtml(shortDisplay)}</td>
          <td class="muted" style="font-size:12px;white-space:nowrap">${new Date(l.createdAt).toLocaleString('vi-VN')}</td>
          <td><a class="btn btn-ghost" style="padding:5px 10px;font-size:12px;white-space:nowrap" href="${escapeHtml(l.originalUrl)}" target="_blank" rel="noreferrer">Xem SP →</a></td>
        </tr>`;
      })
      .join('');
  }
}

async function openUserDetailModal(userId) {
  activeDetailUserId = userId;
  document.getElementById('detail-date-from').value = '';
  document.getElementById('detail-date-to').value = '';
  document.getElementById('user-detail-modal').classList.remove('hidden');
  try {
    await fetchAndRenderUserDetail();
  } catch (err) {
    alert(err.message);
  }
}

document.getElementById('btn-close-detail').addEventListener('click', () => {
  document.getElementById('user-detail-modal').classList.add('hidden');
});

document.getElementById('btn-detail-filter').addEventListener('click', () => {
  fetchAndRenderUserDetail().catch((err) => alert(err.message));
});

document.getElementById('btn-detail-reset').addEventListener('click', () => {
  document.getElementById('detail-date-from').value = '';
  document.getElementById('detail-date-to').value = '';
  fetchAndRenderUserDetail().catch((err) => alert(err.message));
});

// Bootstrap on load
if (adminKey) {
  refreshAllAdminData()
    .then(() => showAdminPortal())
    .catch(() => {
      adminKey = '';
      localStorage.removeItem('zuvio_admin_key');
      showAdminGate();
    });
}
