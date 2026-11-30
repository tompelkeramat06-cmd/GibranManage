// GIBRAN-MANAGER — Supabase Realtime Cloud Database + PIN Vault + Multi-Device I/O
// Isi SUPABASE_URL dan SUPABASE_ANON_KEY dari Project Settings -> API di Supabase kamu.
const SUPABASE_URL = 'https://vlqwuqctkjybybrdwlgb.supabase.co';
const SUPABASE_ANON_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InZscXd1cWN0a2p5YnlicmR3bGdiIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTYwNDY5NzcsImV4cCI6MjExMTYyMjk3N30.st_risM7s_cXiEuBRkpHvKo3wXJbXjcDDzgLH2hil_g';
const SUPABASE_TABLE = 'gibran_rooms';

const SESSION_KEY = 'gibran_manager_sb_session_v1';
const ROOM_CACHE_PREFIX = 'gibran_manager_sb_cache_v1_';

let authMode = 'join'; // 'join' or 'create'
let currentFilter = 'all';
let isSyncing = false;
let supabaseClient = null;
let realtimeChannel = null;

let session = {
  roomId: '',
  pinHash: '',
  memberName: 'Member'
};

let vaultData = {
  currency: 'EGP',
  updatedAt: 0,
  lastEditedBy: '',
  members: [],
  transactions: [],
  bills: []
};

const currencySymbols = {
  EGP: 'E£ ',
  IDR: 'Rp ',
  USD: '$ '
};

function isSupabaseConfigured() {
  return (
    typeof SUPABASE_URL === 'string' &&
    typeof SUPABASE_ANON_KEY === 'string' &&
    SUPABASE_URL.startsWith('https://') &&
    !SUPABASE_URL.includes('YOUR_PROJECT_REF') &&
    SUPABASE_ANON_KEY.length > 20 &&
    !SUPABASE_ANON_KEY.includes('YOUR_SUPABASE_ANON_KEY')
  );
}

function getSupabaseClient() {
  if (!isSupabaseConfigured()) return null;
  if (!supabaseClient && window.supabase && typeof window.supabase.createClient === 'function') {
    supabaseClient = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY);
  }
  return supabaseClient;
}

function setRealtimeStatus(statusText, isConnected = true) {
  const badge = document.getElementById('liveSyncBadge');
  const label = document.getElementById('liveSyncLabel');
  if (label) label.textContent = statusText;
  if (badge) {
    badge.classList.toggle('offline-state', !isConnected);
  }
}

function formatMoney(amount) {
  const symbol = currencySymbols[vaultData.currency] || 'E£ ';
  return symbol + Number(amount).toLocaleString('id-ID', {
    minimumFractionDigits: vaultData.currency === 'IDR' ? 0 : 2,
    maximumFractionDigits: 2
  });
}

async function hashPin(roomId, pin) {
  const cleanRoom = roomId.trim().toLowerCase();
  if (window.crypto && window.crypto.subtle) {
    const msgUint8 = new TextEncoder().encode(`${cleanRoom}::${pin}`);
    const hashBuffer = await crypto.subtle.digest('SHA-256', msgUint8);
    const hashArray = Array.from(new Uint8Array(hashBuffer));
    return hashArray.map(b => b.toString(16).padStart(2, '0')).join('');
  }
  const raw = `${cleanRoom}::${pin}`;
  let h = 0;
  for (let i = 0; i < raw.length; i++) {
    h = ((h << 5) - h) + raw.charCodeAt(i);
    h |= 0;
  }
  return 'fnv_' + Math.abs(h).toString(16);
}

function getRoomCacheKey(roomId) {
  return ROOM_CACHE_PREFIX + roomId.trim().toLowerCase();
}

function saveLocalCache() {
  if (!session.roomId) return;
  localStorage.setItem(getRoomCacheKey(session.roomId), JSON.stringify({
    pinHash: session.pinHash,
    vault: normalizeVault(vaultData)
  }));
}

function loadLocalCache(roomId) {
  const raw = localStorage.getItem(getRoomCacheKey(roomId));
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch (e) {
    return null;
  }
}

function normalizeVault(raw) {
  return {
    currency: raw.currency || 'EGP',
    updatedAt: Number(raw.updatedAt) || 0,
    lastEditedBy: raw.lastEditedBy || '',
    members: Array.isArray(raw.members) ? raw.members : [],
    transactions: Array.isArray(raw.transactions) ? raw.transactions : [],
    bills: Array.isArray(raw.bills) ? raw.bills : []
  };
}

// Supabase Database Operations
async function sbFetchRoomRow(roomId) {
  const cleanId = roomId.trim().toLowerCase();
  const sb = getSupabaseClient();
  if (sb) {
    const { data, error } = await sb
      .from(SUPABASE_TABLE)
      .select('room_id, pin_hash, vault, updated_at')
      .eq('room_id', cleanId)
      .maybeSingle();
    if (error) throw error;
    return data || null;
  }

  const url = `${SUPABASE_URL}/rest/v1/${SUPABASE_TABLE}?room_id=eq.${encodeURIComponent(cleanId)}&select=room_id,pin_hash,vault,updated_at`;
  const res = await fetch(url, {
    method: 'GET',
    headers: {
      'Content-Type': 'application/json',
      'apikey': SUPABASE_ANON_KEY,
      'Authorization': `Bearer ${SUPABASE_ANON_KEY}`
    },
    cache: 'no-store'
  });
  if (!res.ok) throw new Error(`Supabase GET error (${res.status})`);
  const rows = await res.json();
  return Array.isArray(rows) && rows.length > 0 ? rows[0] : null;
}

async function sbCreateRoomRow(roomId, pinHash, vault) {
  const cleanId = roomId.trim().toLowerCase();
  const sb = getSupabaseClient();
  const payload = {
    room_id: cleanId,
    pin_hash: pinHash,
    vault: normalizeVault(vault),
    updated_at: new Date().toISOString()
  };

  if (sb) {
    const { data, error } = await sb
      .from(SUPABASE_TABLE)
      .insert([payload])
      .select()
      .single();
    if (error) throw error;
    return data;
  }

  const res = await fetch(`${SUPABASE_URL}/rest/v1/${SUPABASE_TABLE}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'apikey': SUPABASE_ANON_KEY,
      'Authorization': `Bearer ${SUPABASE_ANON_KEY}`,
      'Prefer': 'return=representation'
    },
    body: JSON.stringify([payload])
  });
  if (!res.ok) throw new Error(`Supabase POST error (${res.status})`);
  const rows = await res.json();
  return Array.isArray(rows) && rows.length > 0 ? rows[0] : null;
}

async function sbUpdateRoomVault(roomId, vault) {
  const cleanId = roomId.trim().toLowerCase();
  const sb = getSupabaseClient();
  const payload = {
    vault: normalizeVault(vault),
    updated_at: new Date().toISOString()
  };

  if (sb) {
    const { error } = await sb
      .from(SUPABASE_TABLE)
      .update(payload)
      .eq('room_id', cleanId);
    if (error) throw error;
    return;
  }

  const res = await fetch(`${SUPABASE_URL}/rest/v1/${SUPABASE_TABLE}?room_id=eq.${encodeURIComponent(cleanId)}`, {
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json',
      'apikey': SUPABASE_ANON_KEY,
      'Authorization': `Bearer ${SUPABASE_ANON_KEY}`
    },
    body: JSON.stringify(payload)
  });
  if (!res.ok) throw new Error(`Supabase PATCH error (${res.status})`);
}

// Supabase Realtime Subscription (Instant Cross-Device Updates without Polling)
function applyRemoteRowUpdate(row) {
  if (!row || !session.roomId) return;
  if (row.pin_hash && row.pin_hash !== session.pinHash) return;

  const remoteVault = normalizeVault(row.vault || {});
  const hasNewerData = remoteVault.updatedAt > (vaultData.updatedAt || 0);
  const membersChanged = JSON.stringify(remoteVault.members) !== JSON.stringify(vaultData.members);

  if (hasNewerData || membersChanged) {
    const previousEditor = remoteVault.lastEditedBy;
    vaultData = remoteVault;
    saveLocalCache();
    document.getElementById('currencySelector').value = vaultData.currency;
    renderAll();
    updateSyncTimestamp();

    if (hasNewerData) {
      animateBalanceBump();
      if (previousEditor && previousEditor.toLowerCase() !== session.memberName.toLowerCase()) {
        showToast(`Pembaruan Realtime dari ${previousEditor}!`);
      }
    }
  }
}

function subscribeToRoomRealtime() {
  unsubscribeFromRoomRealtime();
  const sb = getSupabaseClient();
  if (!sb || !session.roomId) {
    setRealtimeStatus('Local Cache Mode', false);
    return;
  }

  const cleanRoomId = session.roomId.trim().toLowerCase();
  setRealtimeStatus('Menghubungkan Realtime...', false);

  realtimeChannel = sb
    .channel(`gibran-room-${cleanRoomId}`)
    .on(
      'postgres_changes',
      {
        event: '*',
        schema: 'public',
        table: SUPABASE_TABLE,
        filter: `room_id=eq.${cleanRoomId}`
      },
      (payload) => {
        if (payload.eventType === 'DELETE') {
          showToast('Ruang database ini dihapus dari server.');
          return;
        }
        if (payload.new) {
          applyRemoteRowUpdate(payload.new);
        }
      }
    )
    .subscribe((status) => {
      if (status === 'SUBSCRIBED') {
        setRealtimeStatus('Realtime Live', true);
      } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
        setRealtimeStatus('Realtime Reconnecting...', false);
      } else if (status === 'CLOSED') {
        setRealtimeStatus('Realtime Offline', false);
      }
    });
}

function unsubscribeFromRoomRealtime() {
  const sb = getSupabaseClient();
  if (sb && realtimeChannel) {
    sb.removeChannel(realtimeChannel);
    realtimeChannel = null;
  }
}

// Re-sync once when browser tab becomes visible again
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && session.roomId) {
    pullVaultFromCloud(false);
  }
});

// Toast Notification
let toastTimeout;
function showToast(message) {
  const toast = document.getElementById('toast');
  toast.textContent = message;
  toast.classList.add('show');
  clearTimeout(toastTimeout);
  toastTimeout = setTimeout(() => {
    toast.classList.remove('show');
  }, 3400);
}

// Click Ripple Animation
document.addEventListener('click', function (e) {
  const target = e.target.closest('.ripple-btn');
  if (!target) return;

  const circle = document.createElement('span');
  const diameter = Math.max(target.clientWidth, target.clientHeight);
  const radius = diameter / 2;

  const rect = target.getBoundingClientRect();
  circle.style.width = circle.style.height = `${diameter}px`;
  circle.style.left = `${e.clientX - rect.left - radius}px`;
  circle.style.top = `${e.clientY - rect.top - radius}px`;
  circle.classList.add('ripple-circle');

  const existingRipple = target.querySelector('.ripple-circle');
  if (existingRipple) existingRipple.remove();

  target.appendChild(circle);
});

// Auth Tabs & Form
document.querySelectorAll('.auth-tab').forEach(tab => {
  tab.addEventListener('click', () => {
    document.querySelectorAll('.auth-tab').forEach(t => t.classList.remove('active'));
    tab.classList.add('active');
    authMode = tab.dataset.mode;
    document.getElementById('authSubmitBtn').textContent = authMode === 'create'
      ? 'Buat Ruang Baru & Kunci PIN'
      : 'Buka Database & Realtime';
  });
});

document.getElementById('authForm').addEventListener('submit', async function (e) {
  e.preventDefault();
  const roomId = document.getElementById('authRoomId').value.trim().toLowerCase();
  const pin = document.getElementById('authPin').value;
  const memberName = document.getElementById('authMemberName').value.trim();

  if (roomId.length < 2 || pin.length < 4 || !memberName) {
    showToast('Lengkapi ID Ruang (min 2), PIN (min 4), dan Nama kamu.');
    return;
  }

  if (!isSupabaseConfigured()) {
    showToast('Isi SUPABASE_URL & SUPABASE_ANON_KEY di app.js terlebih dahulu.');
    return;
  }

  const pinHash = await hashPin(roomId, pin);

  try {
    const existingRow = await sbFetchRoomRow(roomId);

    if (!existingRow) {
      session = { roomId, pinHash, memberName };
      vaultData = {
        currency: 'EGP',
        updatedAt: Date.now(),
        lastEditedBy: memberName,
        members: [{ name: memberName, lastSeen: Date.now() }],
        transactions: [],
        bills: []
      };

      await sbCreateRoomRow(roomId, pinHash, vaultData);
      localStorage.setItem(SESSION_KEY, JSON.stringify(session));
      saveLocalCache();
      enterApp();
      showToast(`Ruang "${roomId}" dibuat di Supabase Realtime & dikunci PIN!`);
      return;
    }

    if (authMode === 'create') {
      showToast('ID Ruang ini sudah ada di Supabase. Pilih "Masuk Database Ruang" & masukkan PIN-nya.');
      return;
    }

    if (existingRow.pin_hash !== pinHash) {
      showToast('PIN salah! Akses ditolak.');
      return;
    }

    session = { roomId, pinHash, memberName };
    vaultData = normalizeVault(existingRow.vault || {});
    registerMemberPresence();
    vaultData.updatedAt = Date.now();
    vaultData.lastEditedBy = memberName;

    localStorage.setItem(SESSION_KEY, JSON.stringify(session));
    saveLocalCache();
    enterApp();
    await sbUpdateRoomVault(roomId, vaultData);
    showToast(`Terhubung Realtime ke ruang "${roomId}" sebagai ${memberName}!`);
  } catch (err) {
    console.error(err);
    showToast('Gagal terhubung ke Supabase. Cek URL/API Key & tabel gibran_rooms.');
  }
});

function registerMemberPresence() {
  const now = Date.now();
  const idx = vaultData.members.findIndex(m => m.name.toLowerCase() === session.memberName.toLowerCase());
  if (idx >= 0) {
    vaultData.members[idx].name = session.memberName;
    vaultData.members[idx].lastSeen = now;
  } else {
    vaultData.members.push({ name: session.memberName, lastSeen: now });
  }
  vaultData.members = vaultData.members.filter(m => now - m.lastSeen < 86400000);
}

function enterApp() {
  document.getElementById('authGate').classList.add('hidden');
  document.getElementById('appShell').classList.remove('hidden');

  document.getElementById('currentRoomDisplay').textContent = session.roomId;
  document.getElementById('currentMemberDisplay').textContent = session.memberName;
  document.getElementById('currencySelector').value = vaultData.currency || 'EGP';

  updateSyncTimestamp();
  renderAll();
  subscribeToRoomRealtime();
}

function lockVault() {
  unsubscribeFromRoomRealtime();
  localStorage.removeItem(SESSION_KEY);
  session = { roomId: '', pinHash: '', memberName: 'Member' };
  document.getElementById('authPin').value = '';
  document.getElementById('appShell').classList.add('hidden');
  document.getElementById('authGate').classList.remove('hidden');
  showToast('Sesi dikunci. Masukkan PIN untuk membuka kembali.');
}

document.getElementById('lockVaultBtn').addEventListener('click', lockVault);

async function pullVaultFromCloud(showFeedback = false) {
  if (!session.roomId || isSyncing || !isSupabaseConfigured()) return;
  isSyncing = true;
  try {
    const row = await sbFetchRoomRow(session.roomId);
    if (!row || row.pin_hash !== session.pinHash) return;

    const remoteVault = normalizeVault(row.vault || {});
    const hasNewerData = remoteVault.updatedAt > (vaultData.updatedAt || 0);
    const membersChanged = JSON.stringify(remoteVault.members) !== JSON.stringify(vaultData.members);

    if (hasNewerData || membersChanged) {
      vaultData = remoteVault;
      saveLocalCache();
      document.getElementById('currencySelector').value = vaultData.currency;
      renderAll();
      if (hasNewerData) animateBalanceBump();
      if (showFeedback) showToast('Data terbaru ditarik dari Supabase!');
    } else if (showFeedback) {
      showToast('Data di Supabase sudah paling baru.');
    }

    updateSyncTimestamp();
  } catch (err) {
    console.warn(err);
    if (showFeedback) showToast('Gagal menarik data dari Supabase.');
  } finally {
    isSyncing = false;
  }
}

async function pushVaultToCloud(showFeedback = false) {
  if (!session.roomId) return;
  registerMemberPresence();
  vaultData.updatedAt = Date.now();
  vaultData.lastEditedBy = session.memberName;
  saveLocalCache();
  renderSessionBar();

  if (!isSupabaseConfigured()) {
    updateSyncTimestamp();
    if (showFeedback) showToast('Tersimpan di cache lokal (Supabase belum dikonfigurasi).');
    return;
  }

  isSyncing = true;
  try {
    await sbUpdateRoomVault(session.roomId, vaultData);
    updateSyncTimestamp();
    if (showFeedback) showToast('Tersimpan & terkirim Realtime ke semua perangkat!');
  } catch (err) {
    console.warn(err);
    if (showFeedback) showToast('Gagal kirim ke Supabase. Data aman di cache lokal.');
  } finally {
    isSyncing = false;
  }
}

function updateSyncTimestamp() {
  const nowStr = new Date().toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  const editor = vaultData.lastEditedBy ? ` • Input: ${vaultData.lastEditedBy}` : '';
  document.getElementById('lastSyncDisplay').textContent = `Realtime ${nowStr}${editor}`;
}

document.getElementById('manualPullBtn').addEventListener('click', () => pullVaultFromCloud(true));
document.getElementById('manualPushBtn').addEventListener('click', () => pushVaultToCloud(true));

// Balance & Summary Calculations
function calculateSummary() {
  let income = 0;
  let expense = 0;
  let savings = 0;

  vaultData.transactions.forEach(tx => {
    if (tx.type === 'income') income += tx.amount;
    if (tx.type === 'expense') expense += tx.amount;
    if (tx.type === 'savings') savings += tx.amount;
    if (tx.type === 'withdraw_savings') {
      savings -= tx.amount;
      income += tx.amount;
    }
  });

  const mainBalance = income - expense - savings;
  return { income, expense, savings, mainBalance };
}

function animateBalanceBump() {
  const el = document.getElementById('mainBalance');
  el.classList.remove('balance-bump');
  void el.offsetWidth;
  el.classList.add('balance-bump');
}

function renderSessionBar() {
  document.getElementById('currentRoomDisplay').textContent = session.roomId;
  document.getElementById('currentMemberDisplay').textContent = session.memberName;

  const pillsEl = document.getElementById('activeMembersList');
  const names = [...new Set(vaultData.members.map(m => m.name))];
  pillsEl.innerHTML = names.map(n => `<span class="member-tag">${escapeHtml(n)}</span>`).join('');
}

function renderDashboard() {
  const { income, expense, savings, mainBalance } = calculateSummary();

  const mainEl = document.getElementById('mainBalance');
  mainEl.textContent = formatMoney(mainBalance);
  mainEl.style.color = mainBalance < 0 ? '#f43f5e' : '#ffffff';

  document.getElementById('totalIncome').textContent = formatMoney(income);
  document.getElementById('totalExpense').textContent = formatMoney(expense);
  document.getElementById('totalSavings').textContent = formatMoney(savings);
}

function renderBills() {
  const list = document.getElementById('billsList');
  const badge = document.getElementById('billCountBadge');
  badge.textContent = `${vaultData.bills.length} Tagihan`;

  if (vaultData.bills.length === 0) {
    list.innerHTML = `<div class="empty-state">Tidak ada tagihan aktif. Semua aman!</div>`;
    return;
  }

  list.innerHTML = vaultData.bills.map(bill => `
    <div class="bill-item" id="bill-${bill.id}">
      <div class="bill-info">
        <h4>${escapeHtml(bill.name)}</h4>
        <div class="bill-meta">Jatuh tempo: ${bill.due} • Oleh: ${escapeHtml(bill.createdBy || session.memberName)}</div>
      </div>
      <div class="bill-actions">
        <span class="bill-amount">${formatMoney(bill.amount)}</span>
        <button class="btn-pay ripple-btn" onclick="payBill('${bill.id}')">Bayar</button>
      </div>
    </div>
  `).join('');
}

function renderHistory() {
  const list = document.getElementById('historyList');
  const filtered = vaultData.transactions.filter(tx => {
    if (currentFilter === 'all') return true;
    if (currentFilter === 'savings') return tx.type === 'savings' || tx.type === 'withdraw_savings';
    return tx.type === currentFilter;
  });

  if (filtered.length === 0) {
    list.innerHTML = `<div class="empty-state">Belum ada catatan transaksi untuk filter ini.</div>`;
    return;
  }

  list.innerHTML = filtered.slice().reverse().map(tx => {
    let badgeClass = 'income-bg';
    let sign = '+';
    let symbol = '↓';
    let amountClass = 'text-green';

    if (tx.type === 'expense') {
      badgeClass = 'expense-bg';
      sign = '-';
      symbol = '↑';
      amountClass = 'text-red';
    } else if (tx.type === 'savings') {
      badgeClass = 'savings-bg';
      sign = '-';
      symbol = '★';
      amountClass = 'text-blue';
    } else if (tx.type === 'withdraw_savings') {
      badgeClass = 'income-bg';
      sign = '+';
      symbol = '↩';
      amountClass = 'text-green';
    }

    const actor = tx.by ? ` • Oleh: <span class="tx-by">${escapeHtml(tx.by)}</span>` : '';

    return `
      <div class="history-item">
        <div class="tx-left">
          <div class="tx-badge ${badgeClass}">${symbol}</div>
          <div>
            <div class="tx-title">${escapeHtml(tx.title)}</div>
            <div class="tx-sub">${escapeHtml(tx.category)} • ${tx.date}${actor}</div>
          </div>
        </div>
        <div class="tx-right">
          <span class="tx-amount ${amountClass}">${sign}${formatMoney(tx.amount)}</span>
          <button class="btn-del" title="Hapus" onclick="deleteTransaction('${tx.id}')">✕</button>
        </div>
      </div>
    `;
  }).join('');
}

function renderAll() {
  renderSessionBar();
  renderDashboard();
  renderBills();
  renderHistory();
}

// Tabs
const tabBtns = document.querySelectorAll('.tab-btn');
const txTypeInput = document.getElementById('txType');
const txTitleLabel = document.getElementById('txTitleLabel');
const txTitleInput = document.getElementById('txTitle');
const submitTxBtn = document.getElementById('submitTxBtn');

tabBtns.forEach(btn => {
  btn.addEventListener('click', () => {
    tabBtns.forEach(b => b.classList.remove('active'));
    btn.classList.add('active');

    const type = btn.dataset.tab;
    txTypeInput.value = type;

    if (type === 'income') {
      txTitleLabel.textContent = 'Sumber Pemasukan';
      txTitleInput.placeholder = 'Contoh: Gaji Bulanan / Kiriman';
      submitTxBtn.textContent = 'Tambah Pemasukan';
      submitTxBtn.className = 'btn-primary btn-income ripple-btn';
    } else if (type === 'expense') {
      txTitleLabel.textContent = 'Keterangan Pengeluaran';
      txTitleInput.placeholder = 'Contoh: Makan Siang / Belanja Harian';
      submitTxBtn.textContent = 'Catat Pengeluaran (Saldo Berkurang)';
      submitTxBtn.className = 'btn-primary btn-expense ripple-btn';
    } else if (type === 'savings') {
      txTitleLabel.textContent = 'Tujuan Tabungan';
      txTitleInput.placeholder = 'Contoh: Tabungan Masa Depan / Dana Darurat';
      submitTxBtn.textContent = 'Simpan ke Tabungan (Saldo Utama Berkurang)';
      submitTxBtn.className = 'btn-primary btn-savings ripple-btn';
    }
  });
});

// Add Transaction
document.getElementById('transactionForm').addEventListener('submit', async function (e) {
  e.preventDefault();
  const type = txTypeInput.value;
  const title = txTitleInput.value.trim();
  const amount = parseFloat(document.getElementById('txAmount').value);
  const category = document.getElementById('txCategory').value;

  if (!title || isNaN(amount) || amount <= 0) return;

  vaultData.transactions.push({
    id: Date.now().toString(),
    type,
    title,
    amount,
    category,
    by: session.memberName,
    date: new Date().toLocaleDateString('id-ID', { day: '2-digit', month: 'short', year: 'numeric' })
  });

  renderAll();
  animateBalanceBump();
  this.reset();
  txTypeInput.value = type;

  await pushVaultToCloud(true);
});

// Withdraw Savings to Main Balance
document.getElementById('withdrawSavingsBtn').addEventListener('click', async () => {
  const { savings } = calculateSummary();
  if (savings <= 0) {
    showToast('Saldo tabungan masih kosong.');
    return;
  }
  const amountStr = prompt(`Total Tabungan: ${formatMoney(savings)}\nMasukkan nominal yang ingin ditarik ke Saldo Utama:`, savings);
  if (!amountStr) return;
  const amount = parseFloat(amountStr);
  if (isNaN(amount) || amount <= 0 || amount > savings) {
    showToast('Nominal penarikan tidak valid.');
    return;
  }

  vaultData.transactions.push({
    id: Date.now().toString(),
    type: 'withdraw_savings',
    title: 'Tarik Tabungan ke Saldo Utama',
    amount,
    category: 'Tabungan',
    by: session.memberName,
    date: new Date().toLocaleDateString('id-ID', { day: '2-digit', month: 'short', year: 'numeric' })
  });

  renderAll();
  animateBalanceBump();
  await pushVaultToCloud(true);
});

// Add Bill
document.getElementById('billForm').addEventListener('submit', async function (e) {
  e.preventDefault();
  const name = document.getElementById('billName').value.trim();
  const amount = parseFloat(document.getElementById('billAmount').value);
  const due = document.getElementById('billDue').value;

  if (!name || isNaN(amount) || amount <= 0 || !due) return;

  vaultData.bills.push({
    id: 'bill_' + Date.now(),
    name,
    amount,
    due,
    createdBy: session.memberName
  });

  renderBills();
  this.reset();
  await pushVaultToCloud(true);
});

// Pay Bill
window.payBill = function (billId) {
  const billIndex = vaultData.bills.findIndex(b => b.id === billId);
  if (billIndex === -1) return;

  const bill = vaultData.bills[billIndex];
  const billEl = document.getElementById(`bill-${billId}`);
  if (billEl) billEl.classList.add('removing');

  setTimeout(async () => {
    vaultData.bills.splice(billIndex, 1);
    vaultData.transactions.push({
      id: Date.now().toString(),
      type: 'expense',
      title: `Bayar Tagihan: ${bill.name}`,
      amount: bill.amount,
      category: 'Tagihan',
      by: session.memberName,
      date: new Date().toLocaleDateString('id-ID', { day: '2-digit', month: 'short', year: 'numeric' })
    });

    renderAll();
    animateBalanceBump();
    await pushVaultToCloud(true);
    showToast(`Tagihan "${bill.name}" lunas & tersimpan Realtime!`);
  }, 320);
};

// Delete Transaction
window.deleteTransaction = async function (txId) {
  vaultData.transactions = vaultData.transactions.filter(t => t.id !== txId);
  renderAll();
  animateBalanceBump();
  await pushVaultToCloud(true);
};

// Filter History
document.querySelectorAll('.filter-btn').forEach(btn => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.filter-btn').forEach(b => b.classList.remove('active'));
    btn.classList.add('active');
    currentFilter = btn.dataset.filter;
    renderHistory();
  });
});

// Currency Change
document.getElementById('currencySelector').addEventListener('change', async function () {
  vaultData.currency = this.value;
  renderAll();
  await pushVaultToCloud(true);
});

// I/O & Room Modal
const ioModal = document.getElementById('ioModal');
document.getElementById('ioModalBtn').addEventListener('click', () => {
  document.getElementById('modalRoomId').textContent = session.roomId;
  document.getElementById('modalMemberName').textContent = session.memberName;
  document.getElementById('modalBackendStatus').textContent = isSupabaseConfigured()
    ? `Supabase Realtime (${SUPABASE_TABLE})`
    : 'Cache Lokal Saja (Isi URL & Key di app.js)';
  document.getElementById('updateMemberInput').value = session.memberName;
  document.getElementById('dataTransferBox').value = '';
  ioModal.classList.remove('hidden');
});
document.getElementById('closeIoModalBtn').addEventListener('click', () => ioModal.classList.add('hidden'));
ioModal.addEventListener('click', (e) => {
  if (e.target === ioModal) ioModal.classList.add('hidden');
});

document.getElementById('saveMemberNameBtn').addEventListener('click', async () => {
  const newName = document.getElementById('updateMemberInput').value.trim();
  if (!newName) return;
  session.memberName = newName;
  localStorage.setItem(SESSION_KEY, JSON.stringify(session));
  renderSessionBar();
  await pushVaultToCloud(true);
});

// Output / Input via Text Code (Base64 JSON)
function buildExportPayload() {
  return {
    app: 'GIBRAN-MANAGER-SB',
    roomId: session.roomId,
    exportedAt: new Date().toISOString(),
    vault: vaultData
  };
}

document.getElementById('copyOutputCodeBtn').addEventListener('click', async () => {
  const payloadStr = JSON.stringify(buildExportPayload());
  const encoded = btoa(unescape(encodeURIComponent(payloadStr)));
  const box = document.getElementById('dataTransferBox');
  box.value = encoded;
  box.select();

  try {
    await navigator.clipboard.writeText(encoded);
    showToast('Kode output database disalin ke clipboard!');
  } catch (e) {
    document.execCommand('copy');
    showToast('Kode output ditampilkan & disalin!');
  }
});

document.getElementById('applyInputCodeBtn').addEventListener('click', async () => {
  const rawInput = document.getElementById('dataTransferBox').value.trim();
  if (!rawInput) {
    showToast('Tempelkan kode data terlebih dahulu.');
    return;
  }

  try {
    let parsed;
    if (rawInput.startsWith('{')) {
      parsed = JSON.parse(rawInput);
    } else {
      const decoded = decodeURIComponent(escape(atob(rawInput)));
      parsed = JSON.parse(decoded);
    }

    const importedVault = parsed.vault || parsed;
    if (!Array.isArray(importedVault.transactions) || !Array.isArray(importedVault.bills)) {
      throw new Error('Struktur data tidak sesuai');
    }

    vaultData = normalizeVault(importedVault);
    document.getElementById('currencySelector').value = vaultData.currency;
    renderAll();
    animateBalanceBump();
    ioModal.classList.add('hidden');
    await pushVaultToCloud(true);
    showToast('Input kode data berhasil diterapkan & dikirim Realtime!');
  } catch (err) {
    showToast('Kode data tidak valid. Periksa kembali input kamu.');
  }
});

// Output / Input via File (.json)
document.getElementById('exportJsonBtn').addEventListener('click', () => {
  const blob = new Blob([JSON.stringify(buildExportPayload(), null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `GIBRAN-MANAGER-SB-${session.roomId}-${new Date().toISOString().slice(0, 10)}.json`;
  a.click();
  URL.revokeObjectURL(url);
  showToast('File output database (.json) berhasil diunduh!');
});

document.getElementById('importJsonInput').addEventListener('change', function (e) {
  const file = e.target.files[0];
  if (!file) return;

  const reader = new FileReader();
  reader.onload = async function (event) {
    try {
      const parsed = JSON.parse(event.target.result);
      const importedVault = parsed.vault || parsed;
      if (!Array.isArray(importedVault.transactions) || !Array.isArray(importedVault.bills)) {
        throw new Error('Format tidak valid');
      }
      vaultData = normalizeVault(importedVault);
      document.getElementById('currencySelector').value = vaultData.currency;
      renderAll();
      animateBalanceBump();
      ioModal.classList.add('hidden');
      await pushVaultToCloud(true);
      showToast('File input (.json) berhasil dimuat & dikirim Realtime!');
    } catch (err) {
      showToast('Gagal memuat file .json.');
    }
  };
  reader.readAsText(file);
  this.value = '';
});

// Reset Vault Data
document.getElementById('resetDataBtn').addEventListener('click', async () => {
  if (confirm('Yakin ingin menghapus semua transaksi & tagihan di database ruang ini?')) {
    vaultData.transactions = [];
    vaultData.bills = [];
    renderAll();
    ioModal.classList.add('hidden');
    await pushVaultToCloud(true);
  }
});

function escapeHtml(str) {
  const div = document.createElement('div');
  div.textContent = str;
  return div.innerHTML;
}

// Restore saved session if authenticated
(async function init() {
  const banner = document.getElementById('configWarningBanner');
  if (banner && !isSupabaseConfigured()) {
    banner.classList.remove('hidden');
  }

  const savedSession = localStorage.getItem(SESSION_KEY);
  if (savedSession) {
    try {
      const parsed = JSON.parse(savedSession);
      if (parsed && parsed.roomId && parsed.pinHash) {
        session = parsed;
        const cached = loadLocalCache(parsed.roomId);
        if (cached && cached.pinHash === parsed.pinHash) {
          vaultData = normalizeVault(cached.vault || {});
        }
        enterApp();
        await pullVaultFromCloud(false);
        return;
      }
    } catch (e) {
      localStorage.removeItem(SESSION_KEY);
    }
  }
})();
