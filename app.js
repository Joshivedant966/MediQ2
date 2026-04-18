/**
 * mediQ — app.js
 *
 * ARCHITECTURE:
 *   Browser (index.html + app.js)
 *       ↕  HTTP fetch
 *   Express server (api.js)  ← run with: node api.js
 *       ↕  @neondatabase/serverless
 *   Neon PostgreSQL
 *
 * ── QUICK START ──────────────────────────────────────────────────────────────
 * 1. In your project folder:
 *      npm install express @neondatabase/serverless dotenv cors
 * 2. Create .env:
 *      DATABASE_URL=postgres://user:pass@ep-xxx.neon.tech/neondb?sslmode=require
 *      PORT=3000
 * 3. Start backend:
 *      node api.js
 * 4. Open index.html via the SAME server (not file://) :
 *      e.g. http://127.0.0.1:3000   ← api.js already serves static files (see below)
 * ─────────────────────────────────────────────────────────────────────────────
 *
 * ★ CONFIGURE THIS — set your Express server URL
 *   If you open index.html directly from the same server that runs api.js,
 *   leave this as '/api'  (relative URL — no CORS issues at all).
 *   Only change it if your frontend and backend are on different domains.
 */
const API_BASE = 'http://localhost:3000/api';  // ← relative URL, works when served by api.js

// ─────────────────────────────────────────────────────────────────────────────
// USERS  (local auth — roles stay in the browser)
// ─────────────────────────────────────────────────────────────────────────────
const USERS = [
  { username: 'admin',      password: 'admin123',  role: 'Administrator', name: 'Dr. Rajesh Kumar'  },
  { username: 'pharmacist', password: 'pharma123', role: 'Pharmacist',    name: 'Ms. Priya Sharma'  },
];

// ─────────────────────────────────────────────────────────────────────────────
// DB API LAYER  — all fetch calls to api.js live here
// ─────────────────────────────────────────────────────────────────────────────
const DB = {

  async _fetch(path, options = {}) {
    let res;
    try {
      res = await fetch(API_BASE + path, {
        ...options,
        headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
      });
    } catch (networkErr) {
      // Server not running / network down
      throw new Error(
        'Cannot reach the API server.\n\n' +
        'Make sure api.js is running:\n  node api.js\n\n' +
        'Then open the app at http://127.0.0.1:3000 (not file://)'
      );
    }
    if (!res.ok) {
      let msg = `Server error ${res.status}`;
      try { const j = await res.json(); msg = j.error || msg; } catch {}
      throw new Error(msg);
    }
    return res.json();
  },

  async ping() {
    // Returns true if server responds, false otherwise
    try {
      await fetch(API_BASE + '/health', { signal: AbortSignal.timeout(4000) });
      return true;
    } catch {
      return false;
    }
  },

  async getAll()       { return this._fetch('/medicines'); },
  async create(med)    { return this._fetch('/medicines',         { method: 'POST', body: JSON.stringify(med) }); },
  async update(id,med) { return this._fetch(`/medicines/${encodeURIComponent(id)}`, { method: 'PUT',  body: JSON.stringify(med) }); },
  async remove(id)     { return this._fetch(`/medicines/${encodeURIComponent(id)}`, { method: 'DELETE' }); },
};

// ─────────────────────────────────────────────────────────────────────────────
// APP STATE
// ─────────────────────────────────────────────────────────────────────────────
let medicines     = [];
let currentUser   = null;
let sortCol       = 'id';
let sortDir       = 'asc';
let editingId     = null;
let deletingId    = null;
let viewingId     = null;
let _pendingNewId = '';
let _dbConnected  = false;

// ─────────────────────────────────────────────────────────────────────────────
// HELPERS
// ─────────────────────────────────────────────────────────────────────────────
const today      = () => new Date().toISOString().split('T')[0];
const isExpired  = d  => new Date(d) < new Date();
const isExpSoon  = d  => { const diff = (new Date(d) - new Date()) / 86400000; return diff <= 90 && diff > 0; };
const isLowStock = m  => Number(m.quantity) <= Number(m.reorderLevel);
const fmtINR     = n  => '₹' + Number(n).toLocaleString('en-IN', { maximumFractionDigits: 0 });
const esc        = s  => String(s ?? '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');

function genId() {
  if (!medicines.length) return 'MQ-0001';
  const nums = medicines.map(m => parseInt(m.id.split('-')[1]) || 0);
  return 'MQ-' + String(Math.max(...nums) + 1).padStart(4, '0');
}

// ─────────────────────────────────────────────────────────────────────────────
// LOADER
// ─────────────────────────────────────────────────────────────────────────────
function showLoader(text = 'Loading...') {
  const el = document.getElementById('loader-text');
  if (el) el.textContent = text;
  document.getElementById('global-loader')?.classList.add('show');
}
function hideLoader() {
  document.getElementById('global-loader')?.classList.remove('show');
}

// ─────────────────────────────────────────────────────────────────────────────
// DB STATUS PILL  (in sidebar)
// ─────────────────────────────────────────────────────────────────────────────
function setDbStatus(status, customText) {
  const ind  = document.getElementById('db-status-indicator');
  const text = document.getElementById('db-status-text');
  if (!ind || !text) return;
  ind.className = 'db-status ' + status;
  const labels = {
    connected:    '🟢 Neon DB Connected',
    disconnected: '🔴 Server Offline',
    connecting:   '🟡 Connecting...',
    error:        '🔴 Connection Error',
  };
  text.textContent = customText || labels[status] || status;
}

// ─────────────────────────────────────────────────────────────────────────────
// TOAST
// ─────────────────────────────────────────────────────────────────────────────
function showToast(msg, type = 'success') {
  const icons = { success: '✓', error: '✕', info: 'ℹ' };
  const el = document.createElement('div');
  el.className = `toast toast-${type}`;
  el.innerHTML = `<span>${icons[type] || ''}</span> ${esc(msg)}
    <button class="toast-close" onclick="this.parentElement.remove()">✕</button>`;
  document.getElementById('toast-container').appendChild(el);
  setTimeout(() => el.remove(), 4500);
}

// ─────────────────────────────────────────────────────────────────────────────
// ERROR BANNER  — shown inside main when server is down
// ─────────────────────────────────────────────────────────────────────────────
function showServerDownBanner(msg) {
  // Remove any existing banner
  document.getElementById('server-down-banner')?.remove();

  const div = document.createElement('div');
  div.id = 'server-down-banner';
  div.style.cssText = `
    background:#fef2f2; border:1.5px solid #fecaca; border-radius:12px;
    padding:20px 24px; margin-bottom:20px; display:flex; gap:16px; align-items:flex-start;
  `;
  div.innerHTML = `
    <span style="font-size:28px;line-height:1;">⚠️</span>
    <div>
      <div style="font-weight:700;color:#dc2626;font-size:15px;margin-bottom:6px;">API Server Not Running</div>
      <div style="font-size:13px;color:#7f1d1d;line-height:1.7;white-space:pre-wrap;">${esc(msg)}</div>
      <div style="margin-top:12px;padding:10px 14px;background:#fff;border-radius:8px;border:1px solid #fecaca;">
        <div style="font-size:11px;font-weight:700;color:#dc2626;margin-bottom:6px;">HOW TO FIX:</div>
        <div style="font-family:monospace;font-size:13px;color:#374151;line-height:2;">
          1. Open a terminal in your project folder<br>
          2. Run: <strong>node api.js</strong><br>
          3. Open: <strong>http://127.0.0.1:3000</strong> in your browser<br>
          4. <strong>Do NOT open index.html directly</strong> (file:// won't work)
        </div>
      </div>
      <button onclick="retryConnection()" style="margin-top:12px;padding:9px 18px;border-radius:8px;border:none;background:#dc2626;color:#fff;font-size:13px;font-weight:600;cursor:pointer;font-family:inherit;">
        🔄 Retry Connection
      </button>
    </div>
  `;

  // Insert at top of whichever page is active
  const activePage = document.querySelector('.page.active');
  if (activePage) activePage.prepend(div);
}

function hideServerDownBanner() {
  document.getElementById('server-down-banner')?.remove();
}

async function retryConnection() {
  hideServerDownBanner();
  await initData();
  if (_dbConnected) {
    const activePage = document.querySelector('.nav-btn.active')?.id?.replace('nav-', '');
    if (activePage) showPage(activePage);
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// INIT — connect & load
// ─────────────────────────────────────────────────────────────────────────────
async function initData() {
  setDbStatus('connecting');
  showLoader('Connecting to Neon via api.js...');
  hideServerDownBanner();

  try {
    showLoader('Checking server health...');
    const alive = await DB.ping();
    if (!alive) {
      throw new Error(
        'Cannot reach the API server.\n\n' +
        'Make sure api.js is running:\n  node api.js\n\n' +
        'Then open the app at:\n  http://127.0.0.1:3000\n\n' +
        '(Do NOT open index.html directly via file://)'
      );
    }

    showLoader('Loading medicines from Neon DB...');
    medicines = await DB.getAll();
    _dbConnected = true;
    setDbStatus('connected', `🟢 Neon DB · ${medicines.length} records`);

  } catch (err) {
    _dbConnected = false;
    medicines = [];
    console.error('[mediQ] DB init error:', err.message);
    setDbStatus('error', '🔴 Server Offline');
    showServerDownBanner(err.message);
  } finally {
    hideLoader();
    updateAlertBadge();
    renderTable();
    renderDashboard();
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// AUTH
// ─────────────────────────────────────────────────────────────────────────────
async function doLogin() {
  const u    = document.getElementById('login-user').value.trim();
  const p    = document.getElementById('login-pass').value;
  const user = USERS.find(x => x.username === u && x.password === p);

  if (!user) {
    document.getElementById('login-err').classList.add('show');
    return;
  }
  document.getElementById('login-err').classList.remove('show');

  const btn = document.getElementById('login-btn');
  btn.disabled    = true;
  btn.textContent = 'Signing in...';

  currentUser = user;
  document.getElementById('login-screen').style.display = 'none';
  document.getElementById('app').style.display          = 'flex';
  document.getElementById('user-name-display').textContent = user.name;
  document.getElementById('user-role-display').textContent = user.role;
  document.getElementById('user-avatar').textContent       = user.name.charAt(0);

  await initData();
  showPage('dashboard');

  btn.disabled    = false;
  btn.textContent = 'Sign In';
}

function doLogout() {
  document.getElementById('app').style.display          = 'none';
  document.getElementById('login-screen').style.display = 'flex';
  document.getElementById('login-user').value = '';
  document.getElementById('login-pass').value = '';
  medicines    = [];
  currentUser  = null;
  _dbConnected = false;
  hideServerDownBanner();
}

document.getElementById('login-pass').addEventListener('keydown', e => { if (e.key === 'Enter') doLogin(); });
document.getElementById('login-user').addEventListener('keydown', e => { if (e.key === 'Enter') doLogin(); });

// ─────────────────────────────────────────────────────────────────────────────
// NAVIGATION
// ─────────────────────────────────────────────────────────────────────────────
function showPage(name) {
  document.querySelectorAll('.page').forEach(p => p.classList.remove('active'));
  document.querySelectorAll('.nav-btn').forEach(b => b.classList.remove('active'));
  document.getElementById('page-' + name)?.classList.add('active');
  document.getElementById('nav-'  + name)?.classList.add('active');
  if (name === 'dashboard') renderDashboard();
  if (name === 'medicines') renderTable();
  if (name === 'reports')   renderReports();
  updateAlertBadge();
  // Re-show error banner if still offline
  if (!_dbConnected) {
    showServerDownBanner(
      'Cannot reach the API server.\n\nRun: node api.js\nThen open: http://127.0.0.1:3000'
    );
  }
}

function updateAlertBadge() {
  const count = medicines.filter(m => isExpired(m.expiryDate) || isExpSoon(m.expiryDate) || isLowStock(m)).length;
  const b = document.getElementById('alert-badge');
  if (!b) return;
  b.textContent    = count;
  b.style.display  = count > 0 ? 'inline-block' : 'none';
}

// ─────────────────────────────────────────────────────────────────────────────
// DASHBOARD
// ─────────────────────────────────────────────────────────────────────────────
function renderDashboard() {
  const total   = medicines.length;
  const expired = medicines.filter(m => isExpired(m.expiryDate)).length;
  const expSoon = medicines.filter(m => !isExpired(m.expiryDate) && isExpSoon(m.expiryDate)).length;
  const low     = medicines.filter(m => isLowStock(m)).length;
  const sellVal = medicines.reduce((s, m) => s + (m.sellingPrice * m.quantity), 0);

  document.getElementById('dash-stats').innerHTML = [
    { label:'Total Medicines', value:total,           sub:'in database',         color:'#2563EA' },
    { label:'Expired',         value:expired,         sub:'need removal',        color:'#dc2626' },
    { label:'Expiring Soon',   value:expSoon,         sub:'within 90 days',      color:'#d97706' },
    { label:'Low Stock',       value:low,             sub:'below reorder level', color:'#dc2626' },
    { label:'Inventory Value', value:fmtINR(sellVal), sub:'at selling price',    color:'#059669' },
  ].map(s => `
    <div class="stat-card">
      <div class="stat-label">${s.label}</div>
      <div class="stat-value" style="color:${s.color};">${s.value}</div>
      <div class="stat-sub">${s.sub}</div>
    </div>`).join('');

  const cats = {};
  medicines.forEach(m => { cats[m.category] = (cats[m.category] || 0) + 1; });
  const top  = Object.entries(cats).sort((a,b) => b[1]-a[1]).slice(0,6);
  const maxC = top[0]?.[1] || 1;
  document.getElementById('dash-categories').innerHTML = top.length
    ? top.map(([c,n]) => `
        <div class="cat-row">
          <div class="cat-row-top"><span class="cat-name">${esc(c)}</span><span class="cat-count">${n}</span></div>
          <div class="cat-bar-bg"><div class="cat-bar-fill" style="width:${(n/maxC)*100}%;"></div></div>
        </div>`).join('')
    : '<p style="color:#94a3b8;font-size:14px;">No data.</p>';

  const alerts = medicines.filter(m => isExpired(m.expiryDate)||isExpSoon(m.expiryDate)||isLowStock(m)).slice(0,6);
  document.getElementById('dash-alerts').innerHTML = alerts.length
    ? alerts.map(m => {
        let b = '';
        if (isExpired(m.expiryDate))      b += '<span class="badge badge-solid-red">EXPIRED</span> ';
        else if (isExpSoon(m.expiryDate)) b += '<span class="badge badge-solid-yellow">EXPIRING SOON</span> ';
        if (isLowStock(m))                b += '<span class="badge badge-solid-red">LOW STOCK</span>';
        return `<div class="alert-row">
          <div style="flex:1;min-width:0;"><div class="alert-name">${esc(m.name)}</div><div class="alert-id">${m.id}</div></div>
          <div style="display:flex;gap:4px;flex-wrap:wrap;">${b}</div>
        </div>`;
      }).join('')
    : '<p style="color:#64748b;font-size:14px;">No alerts. All good! ✅</p>';

  const recent = [...medicines].sort((a,b) => new Date(b.registeredDate)-new Date(a.registeredDate)).slice(0,5);
  document.getElementById('dash-recent').innerHTML = recent.map(m => `
    <tr>
      <td class="td-id">${m.id}</td>
      <td class="td-name">${esc(m.name)}</td>
      <td><span class="badge badge-blue">${esc(m.category)}</span></td>
      <td>${m.quantity} ${esc(m.unit)}</td>
      <td style="color:#64748b;">${m.registeredDate}</td>
    </tr>`).join('');
}

// ─────────────────────────────────────────────────────────────────────────────
// MEDICINE TABLE
// ─────────────────────────────────────────────────────────────────────────────
function getFiltered() {
  const q   = document.getElementById('med-search').value.toLowerCase();
  const cat = document.getElementById('med-filter-cat').value;
  const sts = document.getElementById('med-filter-status').value;
  return medicines.filter(m => {
    const mQ = !q || m.name.toLowerCase().includes(q) || m.id.toLowerCase().includes(q)
                  || m.manufacturer.toLowerCase().includes(q) || m.batchNumber.toLowerCase().includes(q);
    const mC = !cat || m.category === cat;
    const mS = !sts
      || (sts==='expired'  &&  isExpired(m.expiryDate))
      || (sts==='expiring' && !isExpired(m.expiryDate) && isExpSoon(m.expiryDate))
      || (sts==='low'      &&  isLowStock(m))
      || (sts==='ok'       && !isExpired(m.expiryDate) && !isExpSoon(m.expiryDate) && !isLowStock(m));
    return mQ && mC && mS;
  }).sort((a, b) => {
    let va = a[sortCol], vb = b[sortCol];
    if (typeof va==='string') { va=va.toLowerCase(); vb=vb.toLowerCase(); }
    return sortDir==='asc' ? (va>vb?1:-1) : (va<vb?1:-1);
  });
}

function sortTable(col) {
  if (sortCol===col) sortDir = sortDir==='asc'?'desc':'asc'; else { sortCol=col; sortDir='asc'; }
  ['id','name','category','manufacturer','quantity','expiryDate'].forEach(c => {
    const el = document.getElementById('sort-'+c);
    if (el) el.textContent = c===col ? (sortDir==='asc'?'↑':'↓') : '';
  });
  renderTable();
}

function clearFilters() {
  document.getElementById('med-search').value       = '';
  document.getElementById('med-filter-cat').value   = '';
  document.getElementById('med-filter-status').value= '';
  renderTable();
}

function renderTable() {
  const filtered = getFiltered();
  const countEl  = document.getElementById('med-count');
  if (countEl) countEl.textContent = `${filtered.length} of ${medicines.length} records`;

  const tbody = document.getElementById('med-tbody');
  if (!tbody) return;

  if (!_dbConnected) {
    tbody.innerHTML = '<tr><td colspan="8" style="padding:40px;text-align:center;color:#dc2626;">⚠️ Not connected to database. Start api.js and reload.</td></tr>';
    return;
  }

  tbody.innerHTML = filtered.length
    ? filtered.map(m => {
        const exp  = isExpired(m.expiryDate);
        const soon = !exp && isExpSoon(m.expiryDate);
        const low  = isLowStock(m);
        let sb = '';
        if (exp)        sb += '<span class="badge badge-red">EXPIRED</span> ';
        else if (soon)  sb += '<span class="badge badge-yellow">EXPIRING SOON</span> ';
        else            sb += '<span class="badge badge-green">OK</span> ';
        if (low)        sb += '<span class="badge badge-red">LOW STOCK</span>';
        return `<tr>
          <td class="td-id">${m.id}</td>
          <td><div class="td-name">${esc(m.name)}</div><div class="td-batch">${esc(m.batchNumber)}</div></td>
          <td><span class="badge badge-blue">${esc(m.category)}</span></td>
          <td style="color:#374151;">${esc(m.manufacturer)}</td>
          <td style="font-weight:600;color:${low?'#dc2626':'#0f172a'};">
            ${m.quantity} <span style="color:#94a3b8;font-weight:400;font-size:12px;">${esc(m.unit)}</span>
          </td>
          <td style="color:${exp?'#dc2626':soon?'#d97706':'#374151'};font-weight:${exp||soon?600:400};">
            ${m.expiryDate}
          </td>
          <td>${sb}</td>
          <td><div class="actions-row">
            <button class="act-btn act-view" title="View" onclick="openView('${m.id}')">
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>
            </button>
            <button class="act-btn act-edit" title="Edit" onclick="openEditForm('${m.id}')">
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/></svg>
            </button>
            <button class="act-btn" style="background:#f0fdf4;color:#16a34a;" title="QR Code" onclick="openQRModal('${m.id}')">
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="5" height="5" rx="1"/><rect x="16" y="3" width="5" height="5" rx="1"/><rect x="3" y="16" width="5" height="5" rx="1"/><rect x="4.5" y="4.5" width="2" height="2" fill="currentColor" stroke="none"/><rect x="17.5" y="4.5" width="2" height="2" fill="currentColor" stroke="none"/><rect x="4.5" y="17.5" width="2" height="2" fill="currentColor" stroke="none"/><path d="M16 16h.01M20 16h.01M16 20h.01M20 20h.01M16 18h2M18 16v2"/></svg>
            </button>
            <button class="act-btn act-del" title="Delete" onclick="openConfirmDelete('${m.id}')">
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6M14 11v6"/></svg>
            </button>
          </div></td>
        </tr>`;
      }).join('')
    : '<tr><td colspan="8" style="padding:40px;text-align:center;color:#94a3b8;">No medicines found.</td></tr>';
}

// ─────────────────────────────────────────────────────────────────────────────
// FORM MODAL
// ─────────────────────────────────────────────────────────────────────────────
const FORM_FIELDS = ['name','category','manufacturer','batchNumber','supplier','location',
                     'quantity','unit','purchasePrice','sellingPrice','reorderLevel',
                     'registeredDate','manufactureDate','expiryDate','description'];
const REQUIRED    = ['name','category','manufacturer','batchNumber','quantity',
                     'registeredDate','manufactureDate','expiryDate'];

function clearFormErrors() {
  REQUIRED.forEach(k => {
    document.getElementById('e-'+k)?.['textContent' in document ? 'textContent' : 'innerHTML'] === undefined
      ? null
      : (document.getElementById('e-'+k).textContent = '');
    document.getElementById('f-'+k)?.classList.remove('err');
  });
}

function setFormValues(m) {
  FORM_FIELDS.forEach(k => {
    const el = document.getElementById('f-'+k);
    if (el) el.value = m[k] !== undefined ? m[k] : '';
  });
}

function gv(id) { return (document.getElementById('f-'+id)||{}).value||''; }

function openAddForm() {
  if (!_dbConnected) {
    showToast('❌ Not connected to database. Start api.js first.', 'error');
    return;
  }
  editingId = null;
  clearFormErrors();
  // Clear all fields
  FORM_FIELDS.forEach(k => { const el = document.getElementById('f-'+k); if (el) el.value = ''; });
  setFormValues({ unit:'Tablets', registeredDate:today() });
  _pendingNewId = genId();
  document.getElementById('form-modal-title').textContent    = 'Add New Medicine';
  document.getElementById('form-modal-id-label').textContent = 'ID: ' + _pendingNewId;
  document.getElementById('form-save-btn').textContent       = 'Add Medicine';
  document.getElementById('form-modal').classList.add('open');
}

function openEditForm(id) {
  const m = medicines.find(x => x.id===id); if (!m) return;
  editingId = id;
  clearFormErrors();
  setFormValues(m);
  document.getElementById('form-modal-title').textContent    = 'Edit Medicine';
  document.getElementById('form-modal-id-label').textContent = 'ID: ' + id;
  document.getElementById('form-save-btn').textContent       = 'Update Medicine';
  document.getElementById('form-modal').classList.add('open');
}

function closeFormModal() {
  document.getElementById('form-modal').classList.remove('open');
  editingId = null;
}

async function saveForm() {
  // ── Validate ──
  clearFormErrors();
  const name  = gv('name').trim();
  const cat   = gv('category');
  const mfr   = gv('manufacturer').trim();
  const batch = gv('batchNumber').trim();
  const qty   = gv('quantity');
  const mfgD  = gv('manufactureDate');
  const expD  = gv('expiryDate');
  const regD  = gv('registeredDate');

  let valid = true;
  const setErr = (k, msg) => {
    const e = document.getElementById('e-'+k);
    const i = document.getElementById('f-'+k);
    if (e) e.textContent = msg;
    if (i) i.classList.add('err');
    valid = false;
  };
  if (!name)                                 setErr('name',            'Medicine name is required');
  if (!cat)                                  setErr('category',        'Category is required');
  if (!mfr)                                  setErr('manufacturer',    'Manufacturer is required');
  if (!batch)                                setErr('batchNumber',     'Batch number is required');
  if (!qty||isNaN(qty)||Number(qty)<0)       setErr('quantity',        'Valid quantity required');
  if (!regD)                                 setErr('registeredDate',  'Registered date required');
  if (!mfgD)                                 setErr('manufactureDate', 'Manufacture date required');
  if (!expD)                                 setErr('expiryDate',      'Expiry date required');
  if (mfgD&&expD&&expD<=mfgD)               setErr('expiryDate',      'Expiry must be after manufacture date');
  if (!valid) return;

  const med = {
    id:              editingId || _pendingNewId,
    name,
    category:        cat,
    manufacturer:    mfr,
    batchNumber:     batch,
    quantity:        Number(qty),
    unit:            gv('unit'),
    purchasePrice:   Number(gv('purchasePrice'))  || 0,
    sellingPrice:    Number(gv('sellingPrice'))    || 0,
    reorderLevel:    Number(gv('reorderLevel'))    || 0,
    registeredDate:  regD,
    manufactureDate: mfgD,
    expiryDate:      expD,
    location:        gv('location'),
    supplier:        gv('supplier'),
    description:     gv('description'),
  };

  const btn = document.getElementById('form-save-btn');
  btn.disabled    = true;
  btn.textContent = editingId ? 'Saving to Neon...' : 'Adding to Neon...';

  try {
    if (editingId) {
      const updated = await DB.update(editingId, med);
      medicines = medicines.map(m => m.id===editingId ? updated : m);
      showToast(`✓ "${med.name}" updated in Neon DB`);
      closeFormModal();
      renderTable();
      if (viewingId===editingId) openView(editingId);
    } else {
      const created = await DB.create(med);
      medicines.push(created);
      showToast(`✓ "${created.name}" saved to Neon DB`);
      closeFormModal();
      showPage('medicines');
      setTimeout(() => openQRModal(created.id), 350);
    }
    updateAlertBadge();

  } catch (err) {
    console.error('saveForm error:', err);
    showToast('❌ ' + err.message, 'error');
  } finally {
    btn.disabled    = false;
    btn.textContent = editingId ? 'Update Medicine' : 'Add Medicine';
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// VIEW MODAL
// ─────────────────────────────────────────────────────────────────────────────
function openView(id) {
  const m = medicines.find(x => x.id===id); if (!m) return;
  viewingId = id;
  const exp  = isExpired(m.expiryDate);
  const soon = !exp && isExpSoon(m.expiryDate);
  const low  = isLowStock(m);
  let badges = '';
  if (exp)       badges += '<span class="badge badge-solid-red" style="margin-left:6px;">EXPIRED</span>';
  else if (soon) badges += '<span class="badge badge-solid-yellow" style="margin-left:6px;">EXPIRING SOON</span>';
  if (low)       badges += '<span class="badge badge-solid-red" style="margin-left:4px;">LOW STOCK</span>';

  document.getElementById('view-name').textContent   = m.name;
  document.getElementById('view-badges').innerHTML   = badges;
  document.getElementById('view-id-cat').textContent = `${m.id} · ${m.category}`;

  const row = (lbl, val, color) =>
    `<div class="detail-row">
       <span class="detail-key">${lbl}</span>
       <span class="detail-val" style="color:${color||'#0f172a'};">${esc(String(val??'—'))}</span>
     </div>`;

  document.getElementById('view-body').innerHTML = `
    <div class="detail-section-title" style="margin-top:0;">Basic Info</div>
    ${row('Medicine ID',m.id,'#2563EA')}${row('Manufacturer',m.manufacturer)}
    ${row('Batch / Lot Number',m.batchNumber)}${row('Supplier',m.supplier)}${row('Storage Location',m.location)}
    <div class="detail-section-title">Stock &amp; Pricing</div>
    ${row('Current Quantity',`${m.quantity} ${m.unit}`,low?'#dc2626':'#0f172a')}
    ${row('Reorder Level',`${m.reorderLevel} ${m.unit}`)}
    ${row('Purchase Price',`₹ ${m.purchasePrice}`)}${row('Selling Price',`₹ ${m.sellingPrice}`)}
    <div class="detail-section-title">Dates</div>
    ${row('Registered On',m.registeredDate)}${row('Manufacture Date',m.manufactureDate)}
    ${row('Expiry Date',m.expiryDate,exp?'#dc2626':soon?'#d97706':'#0f172a')}
    ${m.description?`<div class="detail-section-title">Description</div><p style="font-size:14px;color:#374151;line-height:1.6;">${esc(m.description)}</p>`:''}`;

  // Inject QR button
  setTimeout(() => {
    const header = document.querySelector('#view-modal .modal-header-blue > div:last-child');
    if (header && !header.querySelector('.view-qr-btn')) {
      const btn = document.createElement('button');
      btn.className = 'view-qr-btn';
      btn.style.cssText = 'background:rgba(255,255,255,.15);border:none;border-radius:8px;padding:7px 14px;color:#fff;cursor:pointer;font-size:13px;font-weight:600;font-family:inherit;display:flex;align-items:center;gap:6px;';
      btn.innerHTML = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><rect x="3" y="3" width="5" height="5" rx="1"/><rect x="16" y="3" width="5" height="5" rx="1"/><rect x="3" y="16" width="5" height="5" rx="1"/><rect x="4.5" y="4.5" width="2" height="2" fill="currentColor" stroke="none"/><rect x="17.5" y="4.5" width="2" height="2" fill="currentColor" stroke="none"/><rect x="4.5" y="17.5" width="2" height="2" fill="currentColor" stroke="none"/></svg> QR`;
      btn.onclick = () => { closeViewModal(); openQRModal(id); };
      const editBtn = header.querySelector('button[onclick*="editFromView"]');
      if (editBtn) header.insertBefore(btn, editBtn);
    }
  }, 10);

  document.getElementById('view-modal').classList.add('open');
}

function closeViewModal() {
  document.getElementById('view-modal').classList.remove('open');
  document.querySelector('#view-modal .view-qr-btn')?.remove();
  viewingId = null;
}

function editFromView() {
  const id = viewingId;
  closeViewModal();
  openEditForm(id);
}

// ─────────────────────────────────────────────────────────────────────────────
// DELETE
// ─────────────────────────────────────────────────────────────────────────────
function openConfirmDelete(id) {
  const m = medicines.find(x => x.id===id); if (!m) return;
  deletingId = id;
  document.getElementById('confirm-msg').textContent =
    `Are you sure you want to delete "${m.name}" (${m.id})? This action cannot be undone.`;
  document.getElementById('confirm-modal').classList.add('open');
}
function closeConfirm() {
  document.getElementById('confirm-modal').classList.remove('open');
  deletingId = null;
}
async function confirmDeleteExec() {
  const m   = medicines.find(x => x.id===deletingId);
  const btn = document.querySelector('#confirm-modal .btn-danger');
  if (btn) { btn.disabled=true; btn.textContent='Deleting...'; }
  try {
    await DB.remove(deletingId);
    medicines = medicines.filter(x => x.id!==deletingId);
    showToast(`"${m?.name||''}" deleted from Neon DB`, 'error');
    closeConfirm();
    if (viewingId===deletingId) closeViewModal();
    renderTable();
    updateAlertBadge();
  } catch (err) {
    showToast('❌ Delete failed: ' + err.message, 'error');
  } finally {
    if (btn) { btn.disabled=false; btn.textContent='Delete'; }
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// REPORTS
// ─────────────────────────────────────────────────────────────────────────────
function renderReports() {
  const expired = medicines.filter(m =>  isExpired(m.expiryDate));
  const expSoon = medicines.filter(m => !isExpired(m.expiryDate) && isExpSoon(m.expiryDate));
  const low     = medicines.filter(m =>  isLowStock(m));
  const buyVal  = medicines.reduce((s,m) => s+(m.purchasePrice*m.quantity), 0);
  const sellVal = medicines.reduce((s,m) => s+(m.sellingPrice*m.quantity),  0);

  document.getElementById('report-stats').innerHTML = [
    { label:'Total Medicines',     value:medicines.length, color:'#2563EA' },
    { label:'Expired Medicines',   value:expired.length,  color:'#dc2626' },
    { label:'Expiring in 90 Days', value:expSoon.length,  color:'#d97706' },
    { label:'Low Stock Items',     value:low.length,      color:'#dc2626' },
    { label:'Purchase Value',      value:fmtINR(buyVal),  color:'#374151' },
    { label:'Selling Value',       value:fmtINR(sellVal), color:'#059669' },
  ].map(s => `<div class="report-stat"><div class="report-stat-label">${s.label}</div><div class="report-stat-val" style="color:${s.color};">${s.value}</div></div>`).join('');

  const rows = (list, lastFn) => list.length
    ? list.map(m => `<tr>
        <td class="td-id">${m.id}</td><td class="td-name">${esc(m.name)}</td>
        <td><span class="badge badge-blue">${esc(m.category)}</span></td>
        <td>${m.quantity} ${esc(m.unit)}</td>
        <td style="font-weight:600;">${lastFn(m)}</td></tr>`).join('')
    : '<tr><td colspan="5" style="padding:20px;text-align:center;color:#94a3b8;">None found ✅</td></tr>';

  document.getElementById('rep-expired').innerHTML  = rows(expired, m=>`<span style="color:#dc2626;">${m.expiryDate}</span>`);
  document.getElementById('rep-expiring').innerHTML = rows(expSoon, m=>`<span style="color:#d97706;">${m.expiryDate}</span>`);
  document.getElementById('rep-low').innerHTML      = rows(low,     m=>`${m.reorderLevel} ${esc(m.unit)}`);
}

// ─────────────────────────────────────────────────────────────────────────────
// QR CODE
// ─────────────────────────────────────────────────────────────────────────────
let _qrMedId = null;

function buildQRUrl(med) {
  const payload = {
    id:med.id, name:med.name, category:med.category, manufacturer:med.manufacturer,
    batchNumber:med.batchNumber, quantity:med.quantity, unit:med.unit,
    reorderLevel:med.reorderLevel, purchasePrice:med.purchasePrice, sellingPrice:med.sellingPrice,
    registeredDate:med.registeredDate, manufactureDate:med.manufactureDate, expiryDate:med.expiryDate,
    supplier:med.supplier, location:med.location, description:med.description,
  };
  const base = window.location.href.replace(/[^/]*(\?.*)?$/, '');
  return `${base}medicine-card.html?data=${encodeURIComponent(JSON.stringify(payload))}`;
}

function openQRModal(id) {
  const m = medicines.find(x => x.id===id); if (!m) return;
  _qrMedId = id;
  document.getElementById('qr-modal-title').textContent = 'QR Code — ' + m.id;
  document.getElementById('qr-med-name').textContent    = m.name;
  document.getElementById('qr-med-id').textContent      = m.id + ' · ' + m.category;
  const wrap = document.getElementById('qr-canvas-wrap');
  wrap.innerHTML = '';
  document.getElementById('qr-modal').classList.add('open');
  setTimeout(() => {
    try {
      new QRCode(wrap, {
        text:         buildQRUrl(m),
        width:        200, height:200,
        colorDark:    '#0f172a', colorLight:'#ffffff',
        correctLevel: QRCode.CorrectLevel.M,
      });
    } catch(e) {
      wrap.innerHTML = '<p style="color:#dc2626;font-size:13px;">QR generation failed.</p>';
      console.error('QR error:', e);
    }
  }, 60);
}

function closeQRModal() {
  document.getElementById('qr-modal').classList.remove('open');
  _qrMedId = null;
}

function openQRPage() {
  const m = medicines.find(x => x.id===_qrMedId); if (!m) return;
  window.open(buildQRUrl(m), '_blank');
}

function downloadQR() {
  const wrap   = document.getElementById('qr-canvas-wrap');
  const canvas = wrap.querySelector('canvas');
  const img    = wrap.querySelector('img');
  const src    = canvas ? canvas.toDataURL('image/png') : img?.src;
  if (!src) { showToast('Nothing to download yet', 'error'); return; }
  const a = document.createElement('a');
  a.download = `mediQ-QR-${_qrMedId||'medicine'}.png`;
  a.href = src; a.click();
}

// ─────────────────────────────────────────────────────────────────────────────
// MODAL OVERLAY CLOSE — only bind modals that actually exist in the DOM
// ─────────────────────────────────────────────────────────────────────────────
[
  { id:'form-modal',    fn: () => closeFormModal() },
  { id:'view-modal',    fn: () => closeViewModal() },
  { id:'confirm-modal', fn: () => closeConfirm()   },
  { id:'qr-modal',      fn: () => closeQRModal()   },
].forEach(({ id, fn }) => {
  const el = document.getElementById(id);
  if (el) el.addEventListener('click', e => { if (e.target === el) fn(); });
});

// ─────────────────────────────────────────────────────────────────────────────
// BOOT
// ─────────────────────────────────────────────────────────────────────────────
updateAlertBadge();