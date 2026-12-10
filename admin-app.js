import QRCode from './vendor/qrcode.esm.js';
import { renderSheetSyncSection, triggerAutoSheetSync } from './sheet-sync.js';
import { SECTIONS, LEGACY_RAW_PRODUCTS } from './legacy-products-data.js';
import {
  BOOTSTRAPPED_ADMIN_EMAIL,
  subscribeAuth,
  signInAdminWithGoogle,
  signOutAdmin,
  checkIsAdmin,
  subscribeCatalogProducts,
  saveProduct,
  toggleProductActive,
  deleteProduct,
  updateProductImage,
  bulkImportProducts,
  migrateAllLegacyProducts,
  verifyMigrationStatus,
  getMigrationMeta,
  listAdmins,
  addAdminUser,
  removeAdminUser,
  defaultImgUrl,
  getSectionLabel,
} from './firebase-service.js';

const formatRp = (n) => 'Rp' + Number(n || 0).toLocaleString('id-ID');

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function slugifyId(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);
}

// Application State
let currentUser = null;
let isAdminUser = false;
let authReady = false;
let unsubscribeProducts = null;

let products = [];
let productsLoaded = false;
let productsError = null;
let migrationMeta = null;
let migrationReport = null;
let adminUsersList = [];

let activeSection = 'overview'; // overview | products | add | import | images | migration | admins
let sidebarOpen = false;

// Product Management Filters
let pmSearch = '';
let pmSection = 'all';
let pmStatus = 'all';
let pmImgFilter = 'all';

// Image Health Map: productId -> { url, status: 'missing' | 'checking' | 'ok' | 'error' }
const imageHealth = new Map();
let imageProbeTimer = null;
let imgMgrFilter = 'broken'; // all | broken | missing | error | ok
let imgMgrSearch = '';

// Add / Edit Product State
let editingId = null; // null = new product, string = existing doc ID
let formDraft = createEmptyDraft();
let formCrossSearch = '';
let formImgPreviewStatus = 'idle'; // idle | ok | error | missing

// Bulk Import State
let importFileName = '';
let importRows = [];
let importOverwrite = false;
let importBusy = false;

// Confirm Modal Callback
let confirmCallback = null;

function createEmptyDraft(seedOrder = 0) {
  return {
    id: '',
    idEditedManually: false,
    sku: '',
    name: '',
    section: 'pijat',
    category: getSectionLabel('pijat'),
    badge: getSectionLabel('pijat'),
    brand: 'KELS',
    priceOrig: '',
    priceNow: '',
    img: '',
    colorLabel: 'Hitam',
    colors: [{ name: 'Hitam', hex: '#1E293B', sku: '' }],
    tagsText: '',
    desc: '',
    specsList: [{ key: '', value: '' }],
    advantagesList: [''],
    salesPitch: '',
    upsellList: [],
    crossIds: [],
    isActive: true,
    sortOrder: seedOrder,
  };
}

function draftFromProduct(p) {
  const specsList = Object.entries(p.specs || {}).map(([key, value]) => ({
    key: String(key),
    value: String(value),
  }));
  if (specsList.length === 0) specsList.push({ key: '', value: '' });

  const advantagesList = Array.isArray(p.advantages) && p.advantages.length
    ? p.advantages.map((a) => String(a))
    : [''];

  const colors = Array.isArray(p.colors) && p.colors.length
    ? p.colors.map((c) => ({
        name: String(c.name || ''),
        hex: String(c.hex || '#112233'),
        sku: String(c.sku || p.sku || ''),
      }))
    : [{ name: p.colorLabel || 'Standar', hex: '#112233', sku: p.sku || '' }];

  const upsellList = Array.isArray(p.upsell)
    ? p.upsell.map((u) => ({
        targetId: String(u.targetId || ''),
        reason: String(u.reason || ''),
        script: String(u.script || ''),
      }))
    : [];

  return {
    id: p.id,
    idEditedManually: true,
    sku: p.sku || '',
    name: p.name || '',
    section: p.section || 'pijat',
    category: p.category || getSectionLabel(p.section || 'pijat'),
    badge: p.badge || p.category || '',
    brand: p.brand || 'KELS',
    priceOrig: p.priceOrig || '',
    priceNow: p.priceNow || '',
    img: p.img ?? '',
    colorLabel: p.colorLabel || colors[0]?.name || 'Standar',
    colors,
    tagsText: (p.tags || []).join(', '),
    desc: p.desc || '',
    specsList,
    advantagesList,
    salesPitch: p.salesPitch || '',
    upsellList,
    crossIds: Array.isArray(p.crossIds) ? [...p.crossIds] : [],
    isActive: p.isActive !== false,
    sortOrder: p.sortOrder ?? 0,
  };
}

// Toast & Modal Helpers
function showToast(message, type = 'info') {
  const el = document.getElementById('adminToast');
  if (!el) return;
  el.textContent = message;
  el.className = `toast show ${type}`;
  clearTimeout(el._t);
  el._t = setTimeout(() => el.classList.remove('show'), 3800);
}

function openConfirmModal({ title, desc, confirmText = 'Ya, Lanjutkan', danger = true, onConfirm }) {
  const overlay = document.getElementById('confirmModal');
  const titleEl = document.getElementById('confirmModalTitle');
  const descEl = document.getElementById('confirmModalDesc');
  const proceedBtn = document.getElementById('confirmProceedBtn');
  if (!overlay || !titleEl || !descEl || !proceedBtn) return;

  titleEl.textContent = title;
  descEl.textContent = desc;
  proceedBtn.textContent = confirmText;
  proceedBtn.className = danger ? 'btn btn-danger-solid' : 'btn btn-primary';
  confirmCallback = onConfirm;
  overlay.classList.add('open');
  overlay.setAttribute('aria-hidden', 'false');
}

function closeConfirmModal() {
  const overlay = document.getElementById('confirmModal');
  if (!overlay) return;
  overlay.classList.remove('open');
  overlay.setAttribute('aria-hidden', 'true');
  confirmCallback = null;
}

document.getElementById('confirmCancelBtn')?.addEventListener('click', closeConfirmModal);
document.getElementById('confirmProceedBtn')?.addEventListener('click', async () => {
  const cb = confirmCallback;
  closeConfirmModal();
  if (cb) await cb();
});
document.getElementById('confirmModal')?.addEventListener('click', (e) => {
  if (e.target.id === 'confirmModal') closeConfirmModal();
});

// Image Health Probing
function getImageStatus(p) {
  const url = String(p.img ?? '').trim();
  if (!url) return 'missing';
  const entry = imageHealth.get(p.id);
  if (entry && entry.url === url) return entry.status;
  return 'checking';
}

function scheduleProbeRefresh() {
  clearTimeout(imageProbeTimer);
  imageProbeTimer = setTimeout(() => {
    updateSidebarBadges();
    if (activeSection === 'overview') renderWorkspaceContent();
    else if (activeSection === 'products') renderProductsTableBody();
    else if (activeSection === 'images') renderImageManagerList();
  }, 220);
}

function probeSingleProductImage(p, force = false) {
  const url = String(p.img ?? '').trim();
  if (!url) {
    imageHealth.set(p.id, { url: '', status: 'missing' });
    return;
  }
  const existing = imageHealth.get(p.id);
  if (!force && existing && existing.url === url && (existing.status === 'ok' || existing.status === 'error' || existing.status === 'checking')) {
    return;
  }

  imageHealth.set(p.id, { url, status: 'checking' });
  const tester = new Image();
  let settled = false;

  const finish = (status) => {
    if (settled) return;
    settled = true;
    const latest = products.find((item) => item.id === p.id);
    if (!latest || String(latest.img ?? '').trim() !== url) return;
    imageHealth.set(p.id, { url, status });
    scheduleProbeRefresh();
  };

  tester.onload = () => finish('ok');
  tester.onerror = () => finish('error');
  setTimeout(() => finish('error'), 12000);
  tester.src = url;
}

function probeAllImages(force = false) {
  if (force) imageHealth.clear();
  products.forEach((p, idx) => {
    setTimeout(() => probeSingleProductImage(p, force), Math.floor(idx / 12) * 80);
  });
}

// Compute Overview Metrics
function computeStats() {
  const activeProducts = products.filter((p) => p.isActive !== false);
  const inactiveCount = products.length - activeProducts.length;
  const activeCategories = new Set(activeProducts.map((p) => p.section).filter(Boolean));
  const uniqueSkus = new Set();
  products.forEach((p) => {
    if (p.sku) uniqueSkus.add(String(p.sku).trim());
    (p.colors || []).forEach((c) => {
      if (c?.sku) uniqueSkus.add(String(c.sku).trim());
    });
  });

  let missingUrlCount = 0;
  let brokenUrlCount = 0;
  let checkingImgCount = 0;
  products.forEach((p) => {
    const st = getImageStatus(p);
    if (st === 'missing') missingUrlCount++;
    else if (st === 'error') brokenUrlCount++;
    else if (st === 'checking') checkingImgCount++;
  });

  return {
    totalProducts: products.length,
    activeCount: activeProducts.length,
    inactiveCount,
    totalCategories: activeCategories.size,
    totalUniqueSkus: uniqueSkus.size,
    missingUrlCount,
    brokenUrlCount,
    problemImageCount: missingUrlCount + brokenUrlCount,
    checkingImgCount,
  };
}

// Sidebar & Shell Rendering
const NAV_META = {
  overview: { title: 'Dashboard Overview', crumb: 'Ringkasan Katalog & Status Data' },
  products: { title: 'Kelola Produk', crumb: 'Daftar Produk, Pencarian & Status Aktif' },
  add: { title: 'Tambah / Edit Produk', crumb: 'Formulir Lengkap Produk & Rekomendasi' },
  import: { title: 'Bulk Import Excel / CSV', crumb: 'Impor Massal dengan Validasi Duplikat SKU' },
  images: { title: 'Manajemen Gambar', crumb: 'Pemantauan Foto Produk & Perbaikan URL' },
  qr: { title: 'QR Code Floor', crumb: 'Generate & Cetak QR Code untuk Tim Sales' },
  migration: { title: 'Migrasi & Sinkronisasi', crumb: 'Sinkronisasi 120 Produk Awal ke Firestore' },
  admins: { title: 'Administrator', crumb: 'Hak Akses Google Admin & Keamanan' },
};

function renderAuthGate() {
  const root = document.getElementById('adminRoot');
  if (!root) return;

  if (!authReady) {
    root.innerHTML = `
      <div class="gate-shell">
        <div class="gate-card">
          <span class="gate-brand">KELS PRODUCT KNOWLEDGE</span>
          <h1 class="gate-title">Memeriksa Sesi Autentikasi...</h1>
          <p class="gate-desc">Mohon tunggu sebentar, sedang memverifikasi akses administrator.</p>
        </div>
      </div>`;
    return;
  }

  if (!currentUser) {
    root.innerHTML = `
      <div class="gate-shell">
        <div class="gate-card">
          <span class="gate-brand">INFORMA ELECTRONICS ALAM SUTERA</span>
          <h1 class="gate-title">Login Administrator KELS</h1>
          <p class="gate-desc">Halaman <strong>admin.html</strong> hanya dapat diakses oleh administrator terotorisasi. Pengunjung katalog publik hanya memiliki akses baca di halaman utama.</p>
          <div class="gate-actions">
            <button type="button" class="btn btn-primary" id="gateLoginBtn">Masuk dengan Akun Google</button>
            <a href="./index.html" class="btn btn-outline">Kembali ke Katalog Publik</a>
          </div>
        </div>
      </div>`;
    document.getElementById('gateLoginBtn')?.addEventListener('click', handleGoogleLogin);
    return;
  }

  if (!isAdminUser) {
    root.innerHTML = `
      <div class="gate-shell">
        <div class="gate-card">
          <span class="gate-brand" style="background:var(--red-soft); color:var(--red-dark);">AKSES DITOLAK</span>
          <h1 class="gate-title">Akun Tidak Terotorisasi</h1>
          <p class="gate-desc">
            Anda login sebagai <strong>${escapeHtml(currentUser.email || '-')}</strong>.<br />
            Akun ini belum terdaftar sebagai Administrator sehingga tidak diperbolehkan mengelola data Firestore.<br />
            <span class="mono" style="font-size:11.5px; display:inline-block; margin-top:8px; color:var(--navy);">UID: ${escapeHtml(currentUser.uid)}</span>
          </p>
          <div class="gate-actions">
            <button type="button" class="btn btn-danger" id="gateLogoutBtn">Keluar &amp; Ganti Akun</button>
            <a href="./index.html" class="btn btn-outline">Kembali ke Katalog Publik</a>
          </div>
        </div>
      </div>`;
    document.getElementById('gateLogoutBtn')?.addEventListener('click', handleLogout);
    return;
  }
}

function updateSidebarBadges() {
  const stats = computeStats();
  const cProducts = document.getElementById('navCountProducts');
  const cImages = document.getElementById('navCountImages');
  if (cProducts) cProducts.textContent = String(stats.totalProducts);
  if (cImages) {
    cImages.textContent = String(stats.problemImageCount);
    cImages.className = stats.problemImageCount > 0 ? 'nav-count warn' : 'nav-count';
  }
}

function renderShell() {
  const root = document.getElementById('adminRoot');
  if (!root) return;

  if (!authReady || !currentUser || !isAdminUser) {
    renderAuthGate();
    return;
  }

  const stats = computeStats();
  const meta = NAV_META[activeSection] || NAV_META.overview;
  const displayName = currentUser.displayName || currentUser.email || 'Admin';
  const initials = displayName.slice(0, 2).toUpperCase();
  const editLabel = editingId ? 'Edit Produk' : 'Tambah Produk';

  root.innerHTML = `
    <div class="app-shell">
      <div class="sidebar-backdrop ${sidebarOpen ? 'open' : ''}" id="sidebarBackdrop"></div>
      <aside class="sidebar ${sidebarOpen ? 'open' : ''}" id="adminSidebar">
        <div class="sidebar-head">
          <div>
            <div class="sidebar-brand">KELS Admin</div>
            <div class="sidebar-sub">Informa Alam Sutera</div>
          </div>
          <button type="button" class="sidebar-close-btn" id="closeSidebarBtn" aria-label="Tutup menu">&times;</button>
        </div>

        <nav class="sidebar-nav">
          <div class="nav-group-label">Utama</div>
          <button type="button" class="nav-item ${activeSection === 'overview' ? 'active' : ''}" data-nav="overview">
            <span class="nav-item-left"><span>Dashboard Overview</span></span>
          </button>
          <button type="button" class="nav-item ${activeSection === 'products' ? 'active' : ''}" data-nav="products">
            <span class="nav-item-left"><span>Kelola Produk</span></span>
            <span class="nav-count" id="navCountProducts">${stats.totalProducts}</span>
          </button>
          <button type="button" class="nav-item ${activeSection === 'add' ? 'active' : ''}" data-nav="add">
            <span class="nav-item-left"><span>${editLabel}</span></span>
          </button>

          <div class="nav-group-label">Operasional &amp; Data</div>
          <button type="button" class="nav-item ${activeSection === 'import' ? 'active' : ''}" data-nav="import">
            <span class="nav-item-left"><span>Bulk Import Excel/CSV</span></span>
          </button>
          <button type="button" class="nav-item ${activeSection === 'images' ? 'active' : ''}" data-nav="images">
            <span class="nav-item-left"><span>Manajemen Gambar</span></span>
            <span class="nav-count ${stats.problemImageCount > 0 ? 'warn' : ''}" id="navCountImages">${stats.problemImageCount}</span>
          </button>
          <button type="button" class="nav-item ${activeSection === 'qr' ? 'active' : ''}" data-nav="qr">
            <span class="nav-item-left"><span>QR Code Floor</span></span>
          </button>

          <div class="nav-group-label">Sistem &amp; Keamanan</div>
          <button type="button" class="nav-item ${activeSection === 'migration' ? 'active' : ''}" data-nav="migration">
            <span class="nav-item-left"><span>Migrasi 120 Produk</span></span>
          </button>
          <button type="button" class="nav-item ${activeSection === 'admins' ? 'active' : ''}" data-nav="admins">
            <span class="nav-item-left"><span>Administrator</span></span>
          </button>
        </nav>

        <div class="sidebar-foot">
          <a href="./index.html" class="sidebar-catalog-link">Buka Katalog Publik &#8599;</a>
        </div>
      </aside>

      <div class="main-area">
        <header class="topbar">
          <div class="topbar-left">
            <button type="button" class="mobile-menu-btn" id="openSidebarBtn" aria-label="Buka menu">&#9776;</button>
            <div>
              <div class="breadcrumb">Admin / ${escapeHtml(meta.crumb)}</div>
              <h1 class="topbar-title">${activeSection === 'add' && editingId ? 'Edit Data Produk' : escapeHtml(meta.title)}</h1>
            </div>
          </div>
          <div class="topbar-right">
            <a href="./index.html" class="btn btn-outline btn-sm">Lihat Katalog &#8599;</a>
            <div class="admin-user-chip">
              <div class="admin-avatar">
                ${currentUser.photoURL ? `<img src="${escapeHtml(currentUser.photoURL)}" alt="${escapeHtml(displayName)}" />` : escapeHtml(initials)}
              </div>
              <div class="admin-user-meta">
                <span class="admin-user-name">${escapeHtml(displayName)}</span>
                <span class="admin-user-email">${escapeHtml(currentUser.email || '')}</span>
              </div>
            </div>
            <button type="button" class="btn btn-outline btn-sm" id="topbarLogoutBtn">Keluar</button>
          </div>
        </header>

        <main class="workspace" id="workspaceContent"></main>
      </div>
    </div>`;

  // Sidebar & topbar bindings
  document.querySelectorAll('[data-nav]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const target = btn.getAttribute('data-nav');
      if (target === 'add' && activeSection !== 'add') {
        startNewProductForm();
      } else {
        navigateTo(target);
      }
    });
  });

  document.getElementById('openSidebarBtn')?.addEventListener('click', () => {
    sidebarOpen = true;
    document.getElementById('adminSidebar')?.classList.add('open');
    document.getElementById('sidebarBackdrop')?.classList.add('open');
  });
  const closeMenu = () => {
    sidebarOpen = false;
    document.getElementById('adminSidebar')?.classList.remove('open');
    document.getElementById('sidebarBackdrop')?.classList.remove('open');
  };
  document.getElementById('closeSidebarBtn')?.addEventListener('click', closeMenu);
  document.getElementById('sidebarBackdrop')?.addEventListener('click', closeMenu);
  document.getElementById('topbarLogoutBtn')?.addEventListener('click', handleLogout);

  renderWorkspaceContent();
}

function navigateTo(section) {
  activeSection = section;
  sidebarOpen = false;
  renderShell();
}

function startNewProductForm() {
  editingId = null;
  formDraft = createEmptyDraft(products.length);
  formCrossSearch = '';
  formImgPreviewStatus = 'missing';
  activeSection = 'add';
  sidebarOpen = false;
  renderShell();
}

function startEditProductForm(productId) {
  const prod = products.find((p) => p.id === productId);
  if (!prod) {
    showToast('Produk tidak ditemukan di Firestore.', 'error');
    return;
  }
  editingId = prod.id;
  formDraft = draftFromProduct(prod);
  formCrossSearch = '';
  formImgPreviewStatus = formDraft.img.trim() ? 'idle' : 'missing';
  activeSection = 'add';
  sidebarOpen = false;
  renderShell();
}

function renderWorkspaceContent() {
  const container = document.getElementById('workspaceContent');
  if (!container) return;

  if (!productsLoaded) {
    container.innerHTML = `<div class="card empty-box">Memuat seluruh data produk dari Cloud Firestore...</div>`;
    return;
  }

  if (productsError) {
    container.innerHTML = `
      <div class="alert-banner err">
        <div><strong>Gagal Membaca Data Firestore:</strong> ${escapeHtml(productsError)}</div>
      </div>`;
    return;
  }

  if (activeSection === 'overview') renderOverview(container);
  else if (activeSection === 'products') renderProductsSection(container);
  else if (activeSection === 'add') renderAddEditSection(container);
  else if (activeSection === 'import') renderBulkImportSection(container);
  else if (activeSection === 'images') renderImageManagementSection(container);
  else if (activeSection === 'qr') renderQrFloorSection(container);
  else if (activeSection === 'migration') renderMigrationSection(container);
  else if (activeSection === 'admins') renderAdminsSection(container);
}

// ================= 1. OVERVIEW =================
function renderOverview(container) {
  const stats = computeStats();

  const migrationAlert =
    stats.totalProducts < LEGACY_RAW_PRODUCTS.length
      ? `
      <div class="alert-banner warn">
        <div>
          <strong>Database belum lengkap (${stats.totalProducts}/${LEGACY_RAW_PRODUCTS.length} produk):</strong>
          Jalankan migrasi agar seluruh 120 produk KELS tersinkronisasi di Cloud Firestore.
        </div>
        <button type="button" class="btn btn-amber btn-sm" id="ovGoMigrationBtn">Buka Migrasi 120 Produk</button>
      </div>`
      : `
      <div class="alert-banner ok">
        <div>
          <strong>Sinkronisasi Aktif:</strong> Firestore menyimpan <strong>${stats.totalProducts} produk</strong> (${stats.activeCount} aktif &amp; tampil di katalog publik).
        </div>
        <a href="./index.html" class="btn btn-outline btn-sm">Lihat Katalog Publik &#8599;</a>
      </div>`;

  const catRows = SECTIONS.map((sec) => {
    const secItems = products.filter((p) => p.section === sec.id);
    const active = secItems.filter((p) => p.isActive !== false).length;
    const inactive = secItems.length - active;
    const skuSet = new Set();
    let imgIssues = 0;
    secItems.forEach((p) => {
      if (p.sku) skuSet.add(p.sku);
      (p.colors || []).forEach((c) => c?.sku && skuSet.add(c.sku));
      const st = getImageStatus(p);
      if (st === 'missing' || st === 'error') imgIssues++;
    });

    return `
      <tr>
        <td><strong>${escapeHtml(sec.label)}</strong><br /><span class="mono" style="font-size:11px; color:var(--text-muted);">${escapeHtml(sec.id)}</span></td>
        <td class="mono">${active}</td>
        <td class="mono">${inactive}</td>
        <td class="mono">${skuSet.size}</td>
        <td>
          ${
            imgIssues > 0
              ? `<span class="badge badge-amber">${imgIssues} Perlu Cek</span>`
              : `<span class="badge badge-green">Lengkap</span>`
          }
        </td>
        <td>
          <button type="button" class="btn btn-outline btn-sm ov-filter-cat" data-sec="${escapeHtml(sec.id)}">Kelola Kategori</button>
        </td>
      </tr>`;
  }).join('');

  container.innerHTML = `
    ${migrationAlert}

    <div class="kpi-grid">
      <div class="kpi-card">
        <div class="kpi-label">Total Produk Aktif</div>
        <div class="kpi-value">${stats.activeCount}</div>
        <div class="kpi-meta">
          <span>${stats.inactiveCount} produk nonaktif</span>
          <button type="button" class="btn btn-outline btn-sm" id="ovViewProductsBtn">Lihat Semua</button>
        </div>
      </div>

      <div class="kpi-card">
        <div class="kpi-label">Total Kategori</div>
        <div class="kpi-value">${stats.totalCategories}</div>
        <div class="kpi-meta">
          <span>Dari ${SECTIONS.length} section Ruparupa</span>
          <span class="badge badge-navy">Terpusat</span>
        </div>
      </div>

      <div class="kpi-card">
        <div class="kpi-label">Total SKU Unik</div>
        <div class="kpi-value">${stats.totalUniqueSkus}</div>
        <div class="kpi-meta">
          <span>Termasuk seluruh varian warna</span>
          <button type="button" class="btn btn-outline btn-sm" id="ovAddProductBtn">+ Tambah</button>
        </div>
      </div>

      <div class="kpi-card">
        <div class="kpi-label">Belum Memiliki Gambar</div>
        <div class="kpi-value" style="color:${stats.problemImageCount > 0 ? 'var(--amber)' : 'var(--green)'};">${stats.problemImageCount}</div>
        <div class="kpi-meta">
          <span>${stats.missingUrlCount} kosong &bull; ${stats.brokenUrlCount} gagal muat</span>
          <button type="button" class="btn btn-outline btn-sm" id="ovFixImagesBtn">Kelola Foto</button>
        </div>
      </div>
    </div>

    <div class="card">
      <div class="card-header">
        <div>
          <h2 class="card-title">Ringkasan Per Kategori KELS</h2>
          <p class="card-sub">Data dihitung langsung secara real-time dari koleksi Firestore <span class="mono">/products</span>.</p>
        </div>
        <div style="display:flex; gap:8px; flex-wrap:wrap;">
          <button type="button" class="btn btn-primary btn-sm" id="ovNewBtn">+ Tambah Produk</button>
          <button type="button" class="btn btn-outline btn-sm" id="ovImportBtn">Bulk Import Excel/CSV</button>
        </div>
      </div>
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Kategori</th>
              <th>Produk Aktif</th>
              <th>Nonaktif</th>
              <th>SKU Varian</th>
              <th>Status Gambar</th>
              <th>Aksi</th>
            </tr>
          </thead>
          <tbody>
            ${catRows}
          </tbody>
        </table>
      </div>
    </div>`;

  document.getElementById('ovGoMigrationBtn')?.addEventListener('click', () => navigateTo('migration'));
  document.getElementById('ovViewProductsBtn')?.addEventListener('click', () => {
    pmSection = 'all';
    pmStatus = 'all';
    pmImgFilter = 'all';
    navigateTo('products');
  });
  document.getElementById('ovAddProductBtn')?.addEventListener('click', startNewProductForm);
  document.getElementById('ovNewBtn')?.addEventListener('click', startNewProductForm);
  document.getElementById('ovImportBtn')?.addEventListener('click', () => navigateTo('import'));
  document.getElementById('ovFixImagesBtn')?.addEventListener('click', () => {
    imgMgrFilter = 'broken';
    navigateTo('images');
  });
  document.querySelectorAll('.ov-filter-cat').forEach((btn) => {
    btn.addEventListener('click', () => {
      pmSection = btn.getAttribute('data-sec') || 'all';
      pmStatus = 'all';
      pmImgFilter = 'all';
      navigateTo('products');
    });
  });
}

// ================= 2. PRODUCT MANAGEMENT =================
function getFilteredProducts() {
  const q = pmSearch.trim().toLowerCase();
  return products.filter((p) => {
    if (pmSection !== 'all' && p.section !== pmSection) return false;
    const active = p.isActive !== false;
    if (pmStatus === 'active' && !active) return false;
    if (pmStatus === 'inactive' && active) return false;

    const imgSt = getImageStatus(p);
    if (pmImgFilter === 'broken' && imgSt !== 'missing' && imgSt !== 'error') return false;
    if (pmImgFilter === 'ok' && imgSt !== 'ok') return false;

    if (!q) return true;
    const variantSkus = (p.colors || []).map((c) => `${c.sku} ${c.name}`).join(' ');
    const hay = `${p.id} ${p.sku} ${p.name} ${p.brand || ''} ${p.category || ''} ${variantSkus}`.toLowerCase();
    return hay.includes(q);
  });
}

function renderProductsSection(container) {
  const secOptions = SECTIONS.map(
    (s) => `<option value="${escapeHtml(s.id)}" ${pmSection === s.id ? 'selected' : ''}>${escapeHtml(s.label)}</option>`
  ).join('');

  container.innerHTML = `
    <div class="card">
      <div class="card-header">
        <div>
          <h2 class="card-title">Manajemen Seluruh Produk</h2>
          <p class="card-sub" id="pmResultCount">Memuat daftar produk...</p>
        </div>
        <div style="display:flex; gap:8px; flex-wrap:wrap;">
          <button type="button" class="btn btn-outline btn-sm" id="pmToImportBtn">Bulk Import</button>
          <button type="button" class="btn btn-primary btn-sm" id="pmToAddBtn">+ Tambah Produk</button>
        </div>
      </div>

      <div class="toolbar">
        <div class="toolbar-filters">
          <input type="search" class="input search-box" id="pmSearchInput" placeholder="Cari SKU, SKU varian, atau nama produk..." value="${escapeHtml(pmSearch)}" />
          <select class="select" id="pmSectionSelect">
            <option value="all" ${pmSection === 'all' ? 'selected' : ''}>Semua Kategori</option>
            ${secOptions}
          </select>
          <select class="select" id="pmStatusSelect">
            <option value="all" ${pmStatus === 'all' ? 'selected' : ''}>Semua Status</option>
            <option value="active" ${pmStatus === 'active' ? 'selected' : ''}>Aktif Saja</option>
            <option value="inactive" ${pmStatus === 'inactive' ? 'selected' : ''}>Nonaktif Saja</option>
          </select>
          <select class="select" id="pmImgSelect">
            <option value="all" ${pmImgFilter === 'all' ? 'selected' : ''}>Semua Foto</option>
            <option value="broken" ${pmImgFilter === 'broken' ? 'selected' : ''}>Foto Kosong / Gagal</option>
            <option value="ok" ${pmImgFilter === 'ok' ? 'selected' : ''}>Foto Valid</option>
          </select>
        </div>
      </div>

      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Foto</th>
              <th>SKU</th>
              <th>Nama Produk &amp; Brand</th>
              <th>Kategori</th>
              <th>Harga Normal / Promo</th>
              <th>Status</th>
              <th>Aksi</th>
            </tr>
          </thead>
          <tbody id="pmTableBody"></tbody>
        </table>
      </div>
    </div>`;

  // Bind toolbar OUTSIDE table body so typing never loses focus
  document.getElementById('pmSearchInput')?.addEventListener('input', (e) => {
    pmSearch = e.target.value;
    renderProductsTableBody();
  });
  document.getElementById('pmSectionSelect')?.addEventListener('change', (e) => {
    pmSection = e.target.value;
    renderProductsTableBody();
  });
  document.getElementById('pmStatusSelect')?.addEventListener('change', (e) => {
    pmStatus = e.target.value;
    renderProductsTableBody();
  });
  document.getElementById('pmImgSelect')?.addEventListener('change', (e) => {
    pmImgFilter = e.target.value;
    renderProductsTableBody();
  });
  document.getElementById('pmToAddBtn')?.addEventListener('click', startNewProductForm);
  document.getElementById('pmToImportBtn')?.addEventListener('click', () => navigateTo('import'));

  renderProductsTableBody();
}

function renderProductsTableBody() {
  const tbody = document.getElementById('pmTableBody');
  const countEl = document.getElementById('pmResultCount');
  if (!tbody) return;

  const list = getFilteredProducts();
  if (countEl) {
    countEl.textContent = `Menampilkan ${list.length} dari ${products.length} produk di Cloud Firestore.`;
  }

  if (list.length === 0) {
    tbody.innerHTML = `<tr><td colspan="7" class="empty-box">Tidak ada produk yang cocok dengan filter saat ini.</td></tr>`;
    return;
  }

  tbody.innerHTML = list
    .map((p) => {
      const isActive = p.isActive !== false;
      const imgUrl = String(p.img ?? '').trim();
      const imgSt = getImageStatus(p);
      const isBroken = imgSt === 'missing' || imgSt === 'error';
      const variantCount = Array.isArray(p.colors) ? p.colors.length : 1;

      return `
        <tr>
          <td>
            <div class="thumb-box ${isBroken ? 'broken' : ''}" data-thumb-id="${escapeHtml(p.id)}">
              ${
                imgUrl && imgSt !== 'error'
                  ? `<img src="${escapeHtml(imgUrl)}" alt="${escapeHtml(p.name)}" loading="lazy" data-prod-thumb="${escapeHtml(p.id)}" data-prod-url="${escapeHtml(imgUrl)}" />`
                  : `<span class="thumb-missing-txt">${imgSt === 'missing' ? 'Tanpa URL' : 'Gagal Muat'}</span>`
              }
            </div>
          </td>
          <td>
            <div class="mono" style="font-weight:700; color:var(--navy);">${escapeHtml(p.sku)}</div>
            <div style="font-size:11.5px; color:var(--text-muted);">${variantCount} varian warna</div>
          </td>
          <td style="min-width:220px;">
            <div style="font-weight:700; color:var(--navy);">${escapeHtml(p.name)}</div>
            <div style="font-size:11.5px; color:var(--text-muted); display:flex; gap:6px; align-items:center; flex-wrap:wrap; margin-top:2px;">
              <span>Brand: <strong>${escapeHtml(p.brand || 'KELS')}</strong></span>
              <span>&bull; ID: <span class="mono">${escapeHtml(p.id)}</span></span>
              ${p.discount > 0 ? `<span class="badge badge-red">Hemat ${p.discount}%</span>` : ''}
            </div>
          </td>
          <td>
            <span class="badge badge-navy">${escapeHtml(p.category || getSectionLabel(p.section))}</span>
          </td>
          <td class="mono">
            ${p.discount > 0 ? `<div style="font-size:11px; color:var(--text-muted); text-decoration:line-through;">${formatRp(p.priceOrig)}</div>` : ''}
            <div style="font-weight:700; color:var(--navy);">${formatRp(p.priceNow)}</div>
          </td>
          <td>
            ${
              isActive
                ? `<span class="badge badge-green">Aktif</span>`
                : `<span class="badge badge-amber">Nonaktif</span>`
            }
          </td>
          <td>
            <div style="display:flex; gap:6px; flex-wrap:wrap;">
              <button type="button" class="btn btn-outline btn-sm pm-edit-btn" data-id="${escapeHtml(p.id)}">Edit</button>
              <button type="button" class="btn ${isActive ? 'btn-amber' : 'btn-green'} btn-sm pm-toggle-btn" data-id="${escapeHtml(p.id)}" data-next="${isActive ? 'false' : 'true'}">${isActive ? 'Nonaktifkan' : 'Aktifkan'}</button>
              <button type="button" class="btn btn-danger btn-sm pm-del-btn" data-id="${escapeHtml(p.id)}">Hapus</button>
            </div>
          </td>
        </tr>`;
    })
    .join('');

  tbody.querySelectorAll('img[data-prod-thumb]').forEach((imgEl) => {
    const pid = imgEl.getAttribute('data-prod-thumb');
    const url = imgEl.getAttribute('data-prod-url');
    imgEl.addEventListener('load', () => {
      imageHealth.set(pid, { url, status: 'ok' });
      updateSidebarBadges();
    });
    imgEl.addEventListener('error', () => {
      imageHealth.set(pid, { url, status: 'error' });
      const box = imgEl.closest('.thumb-box');
      if (box) {
        box.classList.add('broken');
        box.innerHTML = `<span class="thumb-missing-txt">Gagal Muat</span>`;
      }
      updateSidebarBadges();
    });
  });

  tbody.querySelectorAll('.pm-edit-btn').forEach((btn) => {
    btn.addEventListener('click', () => startEditProductForm(btn.getAttribute('data-id')));
  });
  tbody.querySelectorAll('.pm-toggle-btn').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = btn.getAttribute('data-id');
      const nextActive = btn.getAttribute('data-next') === 'true';
      btn.disabled = true;
      try {
        await toggleProductActive(id, nextActive);
        showToast(nextActive ? 'Produk diaktifkan & tampil di katalog.' : 'Produk dinonaktifkan dari katalog publik.', 'success');
      } catch (err) {
        showToast(`Gagal memperbarui status: ${err.message || err}`, 'error');
        btn.disabled = false;
      }
    });
  });
  tbody.querySelectorAll('.pm-del-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.getAttribute('data-id');
      const prod = products.find((item) => item.id === id);
      openConfirmModal({
        title: 'Hapus Produk Permanen?',
        desc: `Produk "${prod?.name || id}" (SKU: ${prod?.sku || '-'}) akan dihapus dari Cloud Firestore dan katalog publik. Tindakan ini tidak dapat dibatalkan.`,
        confirmText: 'Hapus Produk',
        danger: true,
        onConfirm: async () => {
          try {
            await deleteProduct(id);
            showToast('Produk berhasil dihapus dari Firestore.', 'info');
          } catch (err) {
            showToast(`Gagal menghapus produk: ${err.message || err}`, 'error');
          }
        },
      });
    });
  });
}

// ================= 3. ADD / EDIT PRODUCT =================
function findDuplicateSkuOwner(sku, ignoreId) {
  const clean = String(sku || '').trim().toLowerCase();
  if (!clean) return null;
  return products.find((p) => {
    if (ignoreId && p.id === ignoreId) return false;
    if (String(p.sku || '').trim().toLowerCase() === clean) return true;
    return (p.colors || []).some((c) => String(c.sku || '').trim().toLowerCase() === clean);
  }) || null;
}

function renderAddEditSection(container) {
  const isNew = editingId === null;
  const pOrigNum = Number(formDraft.priceOrig) || 0;
  const pNowNum = Number(formDraft.priceNow) || 0;
  const discountPct = pOrigNum > pNowNum && pOrigNum > 0 ? Math.round(((pOrigNum - pNowNum) / pOrigNum) * 100) : 0;
  const dupOwner = findDuplicateSkuOwner(formDraft.sku, editingId);
  const dupIdExists = isNew && formDraft.id && products.some((p) => p.id === formDraft.id.trim());

  const secOptions = SECTIONS.map(
    (s) => `<option value="${escapeHtml(s.id)}" ${formDraft.section === s.id ? 'selected' : ''}>${escapeHtml(s.label)}</option>`
  ).join('');

  const otherProducts = products.filter((p) => p.id !== editingId);
  const upsellTargetOptions = (selectedId) =>
    `<option value="">-- Pilih Produk Target Upgrade --</option>` +
    otherProducts
      .map(
        (op) =>
          `<option value="${escapeHtml(op.id)}" ${selectedId === op.id ? 'selected' : ''}>[${escapeHtml(op.sku)}] ${escapeHtml(op.name)} (${formatRp(op.priceNow)})</option>`
      )
      .join('');

  container.innerHTML = `
    <form id="productForm">
      <div class="alert-banner ${isNew ? 'info' : 'warn'}" style="margin-bottom:16px;">
        <div>
          <strong>${isNew ? 'Mode Tambah Produk Baru' : `Mode Edit Produk: ${escapeHtml(editingId)}`}</strong><br />
          <span style="font-size:12.5px;">Perubahan yang disimpan akan langsung masuk ke Cloud Firestore dan diperbarui otomatis di katalog publik.</span>
        </div>
        <div style="display:flex; gap:8px;">
          <button type="button" class="btn btn-outline btn-sm" id="formCancelBtn">Batal &amp; Kembali</button>
          <button type="submit" class="btn btn-green btn-sm" id="formTopSaveBtn">${isNew ? 'Simpan Produk Baru' : 'Simpan Perubahan'}</button>
        </div>
      </div>

      <div class="form-section">
        <div class="form-section-title">1. Identitas &amp; Kategori Produk</div>
        <div class="form-grid-3">
          <div class="field">
            <label class="field-label" for="fSku">SKU Utama * <span id="skuDupIndicator">${dupOwner ? `<span class="badge badge-red">Duplikat SKU!</span>` : ''}</span></label>
            <input type="text" class="input mono" id="fSku" value="${escapeHtml(formDraft.sku)}" placeholder="Contoh: 10581234" required />
            <span class="field-hint">${dupOwner ? `SKU sudah dipakai oleh "${escapeHtml(dupOwner.name)}"` : 'Kode SKU 8 digit / kode unik produk.'}</span>
          </div>

          <div class="field">
            <label class="field-label" for="fId">ID Dokumen Firestore * <span id="idDupIndicator">${dupIdExists ? `<span class="badge badge-red">ID Sudah Ada</span>` : ''}</span></label>
            <input type="text" class="input mono" id="fId" value="${escapeHtml(formDraft.id)}" ${isNew ? '' : 'readonly style="background:#F1ECE2;"'} placeholder="otomatis-dari-nama-sku" required />
            <span class="field-hint">${isNew ? 'Hanya huruf, angka, (-) atau (_).' : 'ID dokumen tidak dapat diubah saat edit.'}</span>
          </div>

          <div class="field">
            <label class="field-label" for="fBrand">Brand</label>
            <input type="text" class="input" id="fBrand" value="${escapeHtml(formDraft.brand)}" placeholder="KELS" />
          </div>
        </div>

        <div class="form-grid-2" style="margin-top:14px;">
          <div class="field">
            <label class="field-label" for="fName">Nama Produk *</label>
            <input type="text" class="input" id="fName" value="${escapeHtml(formDraft.name)}" placeholder="Contoh: KELS Veloce Coffee Maker" required />
          </div>
          <div class="field">
            <label class="field-label" for="fSection">Kategori (Section) *</label>
            <select class="select" id="fSection">${secOptions}</select>
          </div>
        </div>

        <div class="form-grid-3" style="margin-top:14px;">
          <div class="field">
            <label class="field-label" for="fBadge">Badge Kartu</label>
            <input type="text" class="input" id="fBadge" value="${escapeHtml(formDraft.badge)}" placeholder="Contoh: Pijat &amp; Relaksasi" />
          </div>
          <div class="field">
            <label class="field-label" for="fSortOrder">Urutan Tampil (Sort Order)</label>
            <input type="number" class="input mono" id="fSortOrder" min="0" value="${escapeHtml(formDraft.sortOrder)}" />
          </div>
          <div class="field">
            <label class="field-label" for="fIsActive">Status Tampil</label>
            <select class="select" id="fIsActive">
              <option value="true" ${formDraft.isActive ? 'selected' : ''}>Aktif (Tampil di Katalog Publik)</option>
              <option value="false" ${!formDraft.isActive ? 'selected' : ''}>Nonaktif (Sembunyikan)</option>
            </select>
          </div>
        </div>
      </div>

      <div class="form-section">
        <div class="form-section-title">
          <span>2. Harga &amp; Foto Produk</span>
          <span class="badge ${discountPct > 0 ? 'badge-red' : 'badge-navy'}" id="fDiscountBadge">${discountPct > 0 ? `Diskon ${discountPct}%` : 'Harga Normal (0%)'}</span>
        </div>

        <div class="form-grid-2">
          <div class="field">
            <label class="field-label" for="fPriceOrig">Harga Normal (Rp) *</label>
            <input type="number" class="input mono" id="fPriceOrig" min="1" value="${escapeHtml(formDraft.priceOrig)}" placeholder="1999000" required />
          </div>
          <div class="field">
            <label class="field-label" for="fPriceNow">Harga Promo (Rp) *</label>
            <input type="number" class="input mono" id="fPriceNow" min="1" value="${escapeHtml(formDraft.priceNow)}" placeholder="1499000" required />
          </div>
        </div>

        <div style="display:flex; gap:18px; align-items:flex-start; margin-top:16px; flex-wrap:wrap;">
          <div class="img-preview-box" id="fImgPreviewBox"></div>
          <div style="flex:1; min-width:240px; display:flex; flex-direction:column; gap:10px;">
            <div class="field">
              <label class="field-label" for="fImg">URL Gambar Produk <span id="fImgStatusTag"></span></label>
              <input type="url" class="input mono" id="fImg" value="${escapeHtml(formDraft.img)}" placeholder="https://cdn.ruparupa.io/..." />
              <span class="field-hint">Kosongkan bila foto belum tersedia (akan terhitung di metrik "Belum Memiliki Gambar").</span>
            </div>
            <div style="display:flex; gap:8px; flex-wrap:wrap;">
              <button type="button" class="btn btn-outline btn-sm" id="fImgFromSkuBtn">Gunakan CDN Ruparupa dari SKU</button>
              <button type="button" class="btn btn-outline btn-sm" id="fImgClearBtn">Kosongkan URL</button>
            </div>
          </div>
        </div>
      </div>

      <div class="form-section">
        <div class="form-section-title">
          <span>3. Warna &amp; Varian SKU</span>
          <button type="button" class="btn btn-outline btn-sm" id="addVariantBtn">+ Tambah Varian</button>
        </div>
        <div class="field" style="max-width:340px; margin-bottom:12px;">
          <label class="field-label" for="fColorLabel">Label Warna Utama</label>
          <input type="text" class="input" id="fColorLabel" value="${escapeHtml(formDraft.colorLabel)}" placeholder="Contoh: Hitam / Cokelat" />
        </div>
        <div class="dynamic-list" id="variantsList">
          ${formDraft.colors
            .map(
              (c, idx) => `
              <div class="dynamic-row variant-row" data-vidx="${idx}">
                <input type="text" class="input v-name" placeholder="Nama Warna (mis. Hitam)" value="${escapeHtml(c.name)}" />
                <div class="color-pick-wrap">
                  <input type="color" class="v-picker" value="${escapeHtml(/^#[0-9a-fA-F]{6}$/.test(c.hex) ? c.hex : '#112233')}" />
                  <input type="text" class="input mono v-hex" style="width:92px;" value="${escapeHtml(c.hex)}" placeholder="#112233" />
                </div>
                <input type="text" class="input mono v-sku" placeholder="SKU Varian" value="${escapeHtml(c.sku)}" />
                <button type="button" class="btn btn-danger btn-sm remove-variant-btn" ${formDraft.colors.length <= 1 ? 'disabled' : ''}>Hapus</button>
              </div>`
            )
            .join('')}
        </div>
      </div>

      <div class="form-section">
        <div class="form-section-title">4. Deskripsi, Tags &amp; Selling Points (FAB)</div>
        <div class="form-grid-2">
          <div class="field">
            <label class="field-label" for="fDesc">Deskripsi Singkat Produk</label>
            <textarea class="textarea" id="fDesc" rows="3" placeholder="Jelaskan kegunaan utama dan nilai jual produk...">${escapeHtml(formDraft.desc)}</textarea>
          </div>
          <div class="field">
            <label class="field-label" for="fSalesPitch">Skrip Sales Pitch (Untuk Staf Retail)</label>
            <textarea class="textarea" id="fSalesPitch" rows="3" placeholder="Contoh: Kak, seri ini paling hemat listrik dan sudah punya preset otomatis...">${escapeHtml(formDraft.salesPitch)}</textarea>
          </div>
        </div>

        <div class="field" style="margin-top:14px;">
          <label class="field-label" for="fTags">Tags Fitur (Pisahkan dengan koma)</label>
          <input type="text" class="input" id="fTags" value="${escapeHtml(formDraft.tagsText)}" placeholder="Contoh: Low Watt, Digital Touch, Garansi 12 Bln" />
        </div>

        <div style="margin-top:16px;">
          <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:8px;">
            <span class="field-label">Selling Points / FAB (Keunggulan Produk)</span>
            <button type="button" class="btn btn-outline btn-sm" id="addFabBtn">+ Tambah Poin FAB</button>
          </div>
          <div class="dynamic-list" id="fabList">
            ${formDraft.advantagesList
              .map(
                (adv, idx) => `
                <div class="dynamic-row fab-row" data-fidx="${idx}">
                  <input type="text" class="input fab-input" placeholder="Feature - Advantage - Benefit produk..." value="${escapeHtml(adv)}" />
                  <button type="button" class="btn btn-danger btn-sm remove-fab-btn" ${formDraft.advantagesList.length <= 1 ? 'disabled' : ''}>Hapus</button>
                </div>`
              )
              .join('')}
          </div>
        </div>

        <div style="margin-top:16px;">
          <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:8px;">
            <span class="field-label">Spesifikasi Teknis (Key - Value)</span>
            <button type="button" class="btn btn-outline btn-sm" id="addSpecBtn">+ Tambah Spesifikasi</button>
          </div>
          <div class="dynamic-list" id="specsList">
            ${formDraft.specsList
              .map(
                (sp, idx) => `
                <div class="dynamic-row spec-row" data-sidx="${idx}">
                  <input type="text" class="input spec-key" placeholder="Label (mis. Daya)" value="${escapeHtml(sp.key)}" />
                  <input type="text" class="input spec-val" placeholder="Nilai (mis. 800 Watt)" value="${escapeHtml(sp.value)}" />
                  <button type="button" class="btn btn-danger btn-sm remove-spec-btn" ${formDraft.specsList.length <= 1 ? 'disabled' : ''}>Hapus</button>
                </div>`
              )
              .join('')}
          </div>
        </div>
      </div>

      <div class="form-section">
        <div class="form-section-title">
          <span>5. Rekomendasi Upsell &amp; Cross-Sell</span>
          <button type="button" class="btn btn-outline btn-sm" id="addUpsellBtn">+ Tambah Upsell</button>
        </div>

        <div style="margin-bottom:18px;">
          <div class="field-label" style="margin-bottom:8px;">Rekomendasi Upselling (Upgrade ke Seri Lebih Tinggi)</div>
          <div class="dynamic-list" id="upsellList">
            ${
              formDraft.upsellList.length === 0
                ? `<div class="field-hint">Belum ada rekomendasi upsell. Klik "+ Tambah Upsell" bila ingin menambahkan.</div>`
                : formDraft.upsellList
                    .map(
                      (u, idx) => `
                      <div class="dynamic-row upsell-row" data-uidx="${idx}">
                        <select class="select u-target">${upsellTargetOptions(u.targetId)}</select>
                        <input type="text" class="input u-reason" placeholder="Alasan upgrade..." value="${escapeHtml(u.reason)}" />
                        <input type="text" class="input u-script" placeholder="Skrip penawaran sales..." value="${escapeHtml(u.script)}" />
                        <button type="button" class="btn btn-danger btn-sm remove-upsell-btn">Hapus</button>
                      </div>`
                    )
                    .join('')
            }
          </div>
        </div>

        <div>
          <div style="display:flex; justify-content:space-between; align-items:center; gap:10px; flex-wrap:wrap; margin-bottom:8px;">
            <span class="field-label">Rekomendasi Cross-Selling (${formDraft.crossIds.length}/10 dipilih)</span>
            <input type="search" class="input" id="fCrossSearch" style="width:260px; padding:6px 10px; font-size:12.5px;" placeholder="Cari produk untuk cross-sell..." value="${escapeHtml(formCrossSearch)}" />
          </div>
          <div class="cross-grid" id="crossGrid"></div>
        </div>
      </div>

      <div style="display:flex; justify-content:flex-end; gap:10px; margin-top:16px;">
        <button type="button" class="btn btn-outline" id="formBottomCancelBtn">Batal</button>
        <button type="submit" class="btn btn-green" id="formBottomSaveBtn">${isNew ? 'Simpan Produk ke Firestore' : 'Simpan Perubahan Produk'}</button>
      </div>
    </form>`;

  // Sync scalar inputs -> formDraft cleanly
  const syncScalar = () => {
    formDraft.sku = document.getElementById('fSku')?.value ?? '';
    formDraft.id = document.getElementById('fId')?.value ?? '';
    formDraft.brand = document.getElementById('fBrand')?.value ?? '';
    formDraft.name = document.getElementById('fName')?.value ?? '';
    formDraft.section = document.getElementById('fSection')?.value ?? 'pijat';
    formDraft.category = getSectionLabel(formDraft.section);
    formDraft.badge = document.getElementById('fBadge')?.value ?? '';
    formDraft.sortOrder = document.getElementById('fSortOrder')?.value ?? 0;
    formDraft.isActive = document.getElementById('fIsActive')?.value === 'true';
    formDraft.priceOrig = document.getElementById('fPriceOrig')?.value ?? '';
    formDraft.priceNow = document.getElementById('fPriceNow')?.value ?? '';
    formDraft.img = document.getElementById('fImg')?.value ?? '';
    formDraft.colorLabel = document.getElementById('fColorLabel')?.value ?? '';
    formDraft.tagsText = document.getElementById('fTags')?.value ?? '';
    formDraft.desc = document.getElementById('fDesc')?.value ?? '';
    formDraft.salesPitch = document.getElementById('fSalesPitch')?.value ?? '';

    // Sync dynamic rows
    formDraft.colors = Array.from(document.querySelectorAll('#variantsList .variant-row')).map((row) => ({
      name: row.querySelector('.v-name')?.value ?? '',
      hex: row.querySelector('.v-hex')?.value ?? '#112233',
      sku: row.querySelector('.v-sku')?.value ?? '',
    }));
    formDraft.advantagesList = Array.from(document.querySelectorAll('#fabList .fab-input')).map((inp) => inp.value);
    formDraft.specsList = Array.from(document.querySelectorAll('#specsList .spec-row')).map((row) => ({
      key: row.querySelector('.spec-key')?.value ?? '',
      value: row.querySelector('.spec-val')?.value ?? '',
    }));
    formDraft.upsellList = Array.from(document.querySelectorAll('#upsellList .upsell-row')).map((row) => ({
      targetId: row.querySelector('.u-target')?.value ?? '',
      reason: row.querySelector('.u-reason')?.value ?? '',
      script: row.querySelector('.u-script')?.value ?? '',
    }));
  };

  // Auto-slug ID when creating new product
  const updateAutoId = () => {
    if (!isNew || formDraft.idEditedManually) return;
    const base = slugifyId(`${formDraft.name}-${formDraft.sku}`) || slugifyId(formDraft.sku);
    formDraft.id = base;
    const fId = document.getElementById('fId');
    if (fId) fId.value = base;
    const ind = document.getElementById('idDupIndicator');
    if (ind) {
      const exists = base && products.some((p) => p.id === base);
      ind.innerHTML = exists ? `<span class="badge badge-red">ID Sudah Ada</span>` : '';
    }
  };

  const refreshImgPreview = () => {
    const box = document.getElementById('fImgPreviewBox');
    const tag = document.getElementById('fImgStatusTag');
    if (!box || !tag) return;
    const url = String(formDraft.img || '').trim();
    if (!url) {
      box.className = 'img-preview-box broken';
      box.innerHTML = `<span class="thumb-missing-txt" style="font-size:12px;">Belum Ada URL Gambar</span>`;
      tag.innerHTML = `<span class="badge badge-amber">Kosong</span>`;
      return;
    }
    box.className = 'img-preview-box';
    box.innerHTML = `<img src="${escapeHtml(url)}" alt="Preview" id="fImgPreviewTag" />`;
    tag.innerHTML = `<span class="badge badge-navy">Memuat...</span>`;
    const imgEl = document.getElementById('fImgPreviewTag');
    imgEl?.addEventListener('load', () => {
      box.className = 'img-preview-box';
      tag.innerHTML = `<span class="badge badge-green">Gambar Valid</span>`;
    });
    imgEl?.addEventListener('error', () => {
      box.className = 'img-preview-box broken';
      box.innerHTML = `<span class="thumb-missing-txt" style="font-size:12px;">Foto Gagal Dimuat (Broken URL)</span>`;
      tag.innerHTML = `<span class="badge badge-red">Gagal Dimuat</span>`;
    });
  };

  const updateLiveDiscount = () => {
    const o = Number(document.getElementById('fPriceOrig')?.value) || 0;
    const n = Number(document.getElementById('fPriceNow')?.value) || 0;
    const d = o > n && o > 0 ? Math.round(((o - n) / o) * 100) : 0;
    const b = document.getElementById('fDiscountBadge');
    if (b) {
      b.textContent = d > 0 ? `Diskon ${d}%` : 'Harga Normal (0%)';
      b.className = `badge ${d > 0 ? 'badge-red' : 'badge-navy'}`;
    }
  };

  const renderCrossGrid = () => {
    const grid = document.getElementById('crossGrid');
    if (!grid) return;
    const q = formCrossSearch.trim().toLowerCase();
    const list = otherProducts.filter((op) => {
      if (!q) return true;
      return `${op.name} ${op.sku} ${op.category}`.toLowerCase().includes(q);
    });
    grid.innerHTML = list
      .slice(0, 60)
      .map((op) => {
        const checked = formDraft.crossIds.includes(op.id);
        return `
          <label class="cross-item ${checked ? 'selected' : ''}">
            <input type="checkbox" class="cross-cb" value="${escapeHtml(op.id)}" ${checked ? 'checked' : ''} />
            <div>
              <div style="font-weight:700; color:var(--navy); line-height:1.25;">${escapeHtml(op.name)}</div>
              <div class="mono" style="font-size:11px; color:var(--text-muted);">${escapeHtml(op.sku)} &bull; ${formatRp(op.priceNow)}</div>
            </div>
          </label>`;
      })
      .join('') || `<div class="field-hint">Tidak ada produk cocok.</div>`;

    grid.querySelectorAll('.cross-cb').forEach((cb) => {
      cb.addEventListener('change', () => {
        const cid = cb.value;
        if (cb.checked) {
          if (formDraft.crossIds.length >= 10) {
            cb.checked = false;
            showToast('Maksimal 10 rekomendasi Cross-Sell per produk.', 'warn');
            return;
          }
          if (!formDraft.crossIds.includes(cid)) formDraft.crossIds.push(cid);
        } else {
          formDraft.crossIds = formDraft.crossIds.filter((id) => id !== cid);
        }
        cb.closest('.cross-item')?.classList.toggle('selected', cb.checked);
      });
    });
  };

  // Initial preview & cross-sell render
  refreshImgPreview();
  renderCrossGrid();

  // Event bindings
  document.getElementById('fSku')?.addEventListener('input', (e) => {
    formDraft.sku = e.target.value;
    if (formDraft.colors[0] && !formDraft.colors[0].sku) {
      formDraft.colors[0].sku = formDraft.sku;
      const firstVSku = document.querySelector('#variantsList .v-sku');
      if (firstVSku && !firstVSku.value) firstVSku.value = formDraft.sku;
    }
    updateAutoId();
    const dup = findDuplicateSkuOwner(formDraft.sku, editingId);
    const ind = document.getElementById('skuDupIndicator');
    if (ind) ind.innerHTML = dup ? `<span class="badge badge-red">Duplikat SKU!</span>` : '';
  });

  document.getElementById('fName')?.addEventListener('input', (e) => {
    formDraft.name = e.target.value;
    updateAutoId();
  });

  document.getElementById('fId')?.addEventListener('input', (e) => {
    formDraft.idEditedManually = true;
    formDraft.id = e.target.value;
    const ind = document.getElementById('idDupIndicator');
    if (ind) {
      const exists = isNew && products.some((p) => p.id === formDraft.id.trim());
      ind.innerHTML = exists ? `<span class="badge badge-red">ID Sudah Ada</span>` : '';
    }
  });

  document.getElementById('fSection')?.addEventListener('change', (e) => {
    const prevLabel = getSectionLabel(formDraft.section);
    formDraft.section = e.target.value;
    formDraft.category = getSectionLabel(formDraft.section);
    const badgeEl = document.getElementById('fBadge');
    if (badgeEl && (!badgeEl.value.trim() || badgeEl.value.trim() === prevLabel)) {
      badgeEl.value = formDraft.category;
      formDraft.badge = formDraft.category;
    }
  });

  document.getElementById('fPriceOrig')?.addEventListener('input', updateLiveDiscount);
  document.getElementById('fPriceNow')?.addEventListener('input', updateLiveDiscount);

  document.getElementById('fImg')?.addEventListener('input', (e) => {
    formDraft.img = e.target.value;
    refreshImgPreview();
  });
  document.getElementById('fImgFromSkuBtn')?.addEventListener('click', () => {
    const skuVal = (document.getElementById('fSku')?.value || '').trim();
    if (!skuVal) {
      showToast('Isi SKU Utama terlebih dahulu untuk generate URL CDN.', 'warn');
      return;
    }
    const url = defaultImgUrl(skuVal);
    formDraft.img = url;
    const inp = document.getElementById('fImg');
    if (inp) inp.value = url;
    refreshImgPreview();
  });
  document.getElementById('fImgClearBtn')?.addEventListener('click', () => {
    formDraft.img = '';
    const inp = document.getElementById('fImg');
    if (inp) inp.value = '';
    refreshImgPreview();
  });

  document.getElementById('fCrossSearch')?.addEventListener('input', (e) => {
    formCrossSearch = e.target.value;
    renderCrossGrid();
  });

  // Dynamic list buttons (sync before mutating & re-rendering section)
  document.querySelectorAll('#variantsList .variant-row').forEach((row) => {
    const picker = row.querySelector('.v-picker');
    const hexInp = row.querySelector('.v-hex');
    picker?.addEventListener('input', () => {
      if (hexInp) hexInp.value = picker.value;
    });
    hexInp?.addEventListener('input', () => {
      if (/^#[0-9a-fA-F]{6}$/.test(hexInp.value) && picker) picker.value = hexInp.value;
    });
  });

  document.getElementById('addVariantBtn')?.addEventListener('click', () => {
    syncScalar();
    formDraft.colors.push({ name: '', hex: '#112233', sku: formDraft.sku || '' });
    renderAddEditSection(container);
  });
  document.querySelectorAll('.remove-variant-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      syncScalar();
      const idx = Number(btn.closest('.variant-row')?.getAttribute('data-vidx'));
      if (formDraft.colors.length > 1) {
        formDraft.colors.splice(idx, 1);
        renderAddEditSection(container);
      }
    });
  });

  document.getElementById('addFabBtn')?.addEventListener('click', () => {
    syncScalar();
    formDraft.advantagesList.push('');
    renderAddEditSection(container);
  });
  document.querySelectorAll('.remove-fab-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      syncScalar();
      const idx = Number(btn.closest('.fab-row')?.getAttribute('data-fidx'));
      if (formDraft.advantagesList.length > 1) {
        formDraft.advantagesList.splice(idx, 1);
        renderAddEditSection(container);
      }
    });
  });

  document.getElementById('addSpecBtn')?.addEventListener('click', () => {
    syncScalar();
    formDraft.specsList.push({ key: '', value: '' });
    renderAddEditSection(container);
  });
  document.querySelectorAll('.remove-spec-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      syncScalar();
      const idx = Number(btn.closest('.spec-row')?.getAttribute('data-sidx'));
      if (formDraft.specsList.length > 1) {
        formDraft.specsList.splice(idx, 1);
        renderAddEditSection(container);
      }
    });
  });

  document.getElementById('addUpsellBtn')?.addEventListener('click', () => {
    syncScalar();
    formDraft.upsellList.push({ targetId: '', reason: '', script: '' });
    renderAddEditSection(container);
  });
  document.querySelectorAll('.remove-upsell-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      syncScalar();
      const idx = Number(btn.closest('.upsell-row')?.getAttribute('data-uidx'));
      formDraft.upsellList.splice(idx, 1);
      renderAddEditSection(container);
    });
  });

  const cancelAction = () => navigateTo('products');
  document.getElementById('formCancelBtn')?.addEventListener('click', cancelAction);
  document.getElementById('formBottomCancelBtn')?.addEventListener('click', cancelAction);

  document.getElementById('productForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    syncScalar();

    const cleanId = formDraft.id.trim();
    const cleanSku = formDraft.sku.trim();
    const cleanName = formDraft.name.trim();
    const pOrig = Number(formDraft.priceOrig);
    const pNow = Number(formDraft.priceNow);

    if (!/^[a-zA-Z0-9_-]{1,128}$/.test(cleanId)) {
      showToast('ID Dokumen hanya boleh berisi huruf, angka, (-) atau (_).', 'error');
      return;
    }
    if (!cleanSku || !cleanName) {
      showToast('SKU dan Nama Produk wajib diisi.', 'error');
      return;
    }
    if (!(pOrig > 0) || !(pNow > 0)) {
      showToast('Harga Normal dan Harga Promo harus lebih dari Rp0.', 'error');
      return;
    }
    if (isNew && products.some((p) => p.id === cleanId)) {
      showToast(`ID Dokumen "${cleanId}" sudah ada di Firestore. Gunakan ID lain atau edit produk tersebut.`, 'error');
      return;
    }

    const dup = findDuplicateSkuOwner(cleanSku, editingId);
    if (dup) {
      showToast(`SKU "${cleanSku}" sudah terdaftar pada produk "${dup.name}". Gunakan SKU unik.`, 'error');
      return;
    }

    const specs = {};
    formDraft.specsList.forEach((sp) => {
      if (sp.key.trim() && sp.value.trim()) {
        specs[sp.key.trim()] = sp.value.trim();
      }
    });

    const payload = {
      sku: cleanSku,
      name: cleanName,
      section: formDraft.section,
      category: getSectionLabel(formDraft.section),
      badge: formDraft.badge.trim() || getSectionLabel(formDraft.section),
      brand: formDraft.brand.trim() || 'KELS',
      priceOrig: pOrig,
      priceNow: pNow,
      img: formDraft.img.trim(),
      colorLabel: formDraft.colorLabel.trim() || formDraft.colors[0]?.name || 'Standar',
      colors: formDraft.colors.filter((c) => c.name.trim() && c.sku.trim()),
      tags: formDraft.tagsText
        .split(',')
        .map((t) => t.trim())
        .filter(Boolean),
      desc: formDraft.desc.trim() || cleanName,
      specs,
      advantages: formDraft.advantagesList.map((a) => a.trim()).filter(Boolean),
      salesPitch: formDraft.salesPitch.trim(),
      upsell: formDraft.upsellList.filter((u) => u.targetId),
      crossIds: formDraft.crossIds,
      isActive: formDraft.isActive,
      sortOrder: Number(formDraft.sortOrder) || 0,
    };

    const btn1 = document.getElementById('formTopSaveBtn');
    const btn2 = document.getElementById('formBottomSaveBtn');
    if (btn1) btn1.disabled = true;
    if (btn2) btn2.disabled = true;

    try {
      await saveProduct(cleanId, payload, isNew);
      imageHealth.delete(cleanId);
      showToast(isNew ? 'Produk baru berhasil disimpan ke Firestore!' : 'Perubahan produk berhasil disinkronkan!', 'success');
      navigateTo('products');
    } catch (err) {
      showToast(`Gagal menyimpan produk: ${err.message || err}`, 'error');
      if (btn1) btn1.disabled = false;
      if (btn2) btn2.disabled = false;
    }
  });
}

// ================= 4. BULK IMPORT EXCEL / CSV =================
function mapSectionValue(raw) {
  const val = String(raw || '').trim().toLowerCase();
  if (!val) return 'pijat';
  const exact = SECTIONS.find((s) => s.id === val || s.label.toLowerCase() === val);
  if (exact) return exact.id;
  if (val.includes('pijat') || val.includes('relaks') || val.includes('massage')) return 'pijat';
  if (val.includes('rumah') || val.includes('vacuum') || val.includes('setrika') || val.includes('fan') || val.includes('kipas')) return 'rumah';
  if (val.includes('oven') || val.includes('fryer') || val.includes('toaster') || val.includes('grill')) return 'oven';
  if (val.includes('rice') || val.includes('cooker') || val.includes('nasi')) return 'rice';
  if (val.includes('minum') || val.includes('kopi') || val.includes('coffee') || val.includes('kettle') || val.includes('teh')) return 'minuman';
  if (val.includes('blender') || val.includes('juicer') || val.includes('chopper') || val.includes('mixer')) return 'blender';
  return null;
}

function parseNumberField(raw) {
  if (typeof raw === 'number') return raw;
  const cleaned = String(raw ?? '').replace(/[^0-9.-]/g, '');
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : 0;
}

function parseColorsField(raw, fallbackLabel, fallbackSku) {
  const str = String(raw || '').trim();
  if (!str) {
    return [{ name: fallbackLabel || 'Standar', hex: '#112233', sku: fallbackSku }];
  }
  if (str.startsWith('[')) {
    try {
      const parsed = JSON.parse(str);
      if (Array.isArray(parsed) && parsed.length) return parsed;
    } catch {
      // fall through to delimited parser
    }
  }
  const list = str
    .split(';')
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => {
      const [name, hex, sku] = part.split(':').map((x) => (x || '').trim());
      return {
        name: name || fallbackLabel || 'Standar',
        hex: hex || '#112233',
        sku: sku || fallbackSku,
      };
    });
  return list.length ? list : [{ name: fallbackLabel || 'Standar', hex: '#112233', sku: fallbackSku }];
}

function parseSpecsField(raw) {
  const str = String(raw || '').trim();
  if (!str) return {};
  if (str.startsWith('{')) {
    try {
      const parsed = JSON.parse(str);
      if (parsed && typeof parsed === 'object') return parsed;
    } catch {
      // fall through
    }
  }
  const obj = {};
  str.split(';').forEach((pair) => {
    const idx = pair.indexOf(':');
    if (idx > 0) {
      const k = pair.slice(0, idx).trim();
      const v = pair.slice(idx + 1).trim();
      if (k && v) obj[k] = v;
    }
  });
  return obj;
}

function parseRowKeys(row) {
  const map = {};
  Object.entries(row || {}).forEach(([k, v]) => {
    const norm = String(k).trim().toLowerCase().replace(/[\s_-]+/g, '');
    map[norm] = v;
  });
  const pick = (...keys) => {
    for (const k of keys) {
      if (map[k] !== undefined && String(map[k]).trim() !== '') return map[k];
    }
    return '';
  };

  const sku = String(pick('sku', 'skukode', 'kodeproduk')).trim();
  const name = String(pick('name', 'namaproduk', 'nama', 'productname')).trim();
  const rawSection = pick('section', 'kategori', 'category');
  const section = rawSection === '' ? 'pijat' : mapSectionValue(rawSection);
  const badge = String(pick('badge', 'labelbadge')).trim() || (section ? getSectionLabel(section) : '');
  const brand = String(pick('brand', 'merek')).trim() || 'KELS';
  const priceOrig = parseNumberField(pick('priceorig', 'harganormal', 'hargaawal', 'normalprice'));
  const priceNow = parseNumberField(pick('pricenow', 'hargapromo', 'hargajual', 'promoprice')) || priceOrig;
  const rawImg = pick('img', 'urlgambar', 'imageurl', 'foto', 'gambar');
  const img = String(rawImg || '').trim();
  const colorLabel = String(pick('colorlabel', 'warna', 'warnautama')).trim() || 'Standar';
  const colors = parseColorsField(pick('colors', 'colorsjson', 'varian', 'varianwarna'), colorLabel, sku);
  const tags = String(pick('tags', 'tag', 'fitur'))
    .split(/[,;]/)
    .map((t) => t.trim())
    .filter(Boolean);
  const desc = String(pick('desc', 'deskripsi', 'keterangan')).trim() || name;
  const specs = parseSpecsField(pick('specs', 'specsjson', 'spesifikasi'));
  const advantages = String(pick('advantages', 'fab', 'sellingpoints', 'keunggulan'))
    .split(/[;|\n]/)
    .map((a) => a.trim())
    .filter(Boolean);
  const salesPitch = String(pick('salespitch', 'skrip', 'pitch')).trim();
  const crossIds = String(pick('crossids', 'crosssell', 'rekomendasicrosssell'))
    .split(/[,;]/)
    .map((c) => c.trim())
    .filter(Boolean);
  const rawActive = String(pick('isactive', 'aktif', 'status')).trim().toLowerCase();
  const isActive = rawActive === '' ? true : !['false', '0', 'nonaktif', 'tidak', 'no'].includes(rawActive);
  const sortOrder = parseNumberField(pick('sortorder', 'urutan')) || 0;
  const rawId = String(pick('id', 'docid', 'iddokumen')).trim();
  const generatedId = slugifyId(rawId || `${name}-${sku}` || sku);

  return {
    id: generatedId,
    sku,
    name,
    section,
    category: section ? getSectionLabel(section) : '',
    badge,
    brand,
    priceOrig,
    priceNow,
    img,
    colorLabel,
    colors,
    tags,
    desc,
    specs,
    advantages,
    salesPitch,
    upsell: [],
    crossIds,
    isActive,
    sortOrder,
    rawSection,
  };
}

function validateImportRows(rawRows) {
  const existingBySku = new Map();
  const existingById = new Map();
  products.forEach((p) => {
    if (p.sku) existingBySku.set(String(p.sku).trim().toLowerCase(), p);
    existingById.set(p.id, p);
  });

  const seenSkusInFile = new Map();
  return rawRows.map((raw, idx) => {
    const parsed = parseRowKeys(raw);
    const errors = [];
    if (!parsed.sku) errors.push('SKU kosong');
    if (!parsed.name) errors.push('Nama produk kosong');
    if (!parsed.section) errors.push(`Kategori "${parsed.rawSection}" tidak dikenal`);
    if (!(parsed.priceOrig > 0) || !(parsed.priceNow > 0)) errors.push('Harga harus > 0');
    if (!/^[a-zA-Z0-9_-]{1,128}$/.test(parsed.id || '')) errors.push('ID tidak valid');

    const skuLower = parsed.sku.toLowerCase();
    let dupInFile = false;
    if (skuLower) {
      if (seenSkusInFile.has(skuLower)) {
        dupInFile = true;
        errors.push(`Duplikat SKU di file (baris ${seenSkusInFile.get(skuLower)})`);
      } else {
        seenSkusInFile.set(skuLower, idx + 1);
      }
    }

    const matchedExisting = existingBySku.get(skuLower) || existingById.get(parsed.id) || null;
    if (matchedExisting) {
      // Reuse existing Firestore doc ID so an explicitly confirmed overwrite updates the right doc
      parsed.id = matchedExisting.id;
    }

    return {
      rowNum: idx + 1,
      payload: parsed,
      errors,
      dupInFile,
      existsInDb: Boolean(matchedExisting),
      existingName: matchedExisting?.name || '',
      valid: errors.length === 0,
    };
  });
}

function downloadTemplate(format) {
  if (typeof window.XLSX === 'undefined') {
    showToast('Library Excel/CSV belum termuat.', 'error');
    return;
  }
  const sampleRows = [
    {
      sku: '10589901',
      name: 'KELS Contoh Air Fryer Digital 5L',
      section: 'oven',
      brand: 'KELS',
      priceOrig: 1499000,
      priceNow: 999000,
      img: defaultImgUrl('10589901'),
      colorLabel: 'Hitam',
      colors: 'Hitam:#1E293B:10589901; Krem:#E5D3B3:10589902',
      tags: 'Digital Touch, Low Watt, 5 Liter',
      desc: 'Air fryer digital kapasitas 5L dengan 8 preset memasak otomatis.',
      specs: 'Kapasitas: 5 Liter; Daya: 1200 Watt; Garansi: 12 Bulan',
      advantages: 'Panel sentuh digital mudah dibaca; Keranjang anti lengket mudah dicuci; Hemat minyak hingga 85%',
      salesPitch: 'Kak, tipe 5L ini paling pas untuk keluarga karena muat satu ekor ayam utuh sekaligus.',
      isActive: 'true',
      sortOrder: 121,
    },
  ];
  const ws = window.XLSX.utils.json_to_sheet(sampleRows);
  const wb = window.XLSX.utils.book_new();
  window.XLSX.utils.book_append_sheet(wb, ws, 'Produk_KELS');
  if (format === 'csv') {
    window.XLSX.writeFile(wb, 'template-import-kels.csv', { bookType: 'csv' });
  } else {
    window.XLSX.writeFile(wb, 'template-import-kels.xlsx');
  }
}

function renderBulkImportSection(container) {
  const validNew = importRows.filter((r) => r.valid && !r.existsInDb);
  const validExisting = importRows.filter((r) => r.valid && r.existsInDb);
  const dupFileCount = importRows.filter((r) => r.dupInFile).length;
  const errorCount = importRows.filter((r) => !r.valid && !r.dupInFile).length;

  container.innerHTML = `
    <div class="card" style="margin-bottom:16px;">
      <div class="card-header">
        <div>
          <h2 class="card-title">Bulk Import Produk (Excel / CSV)</h2>
          <p class="card-sub">Unggah file <strong>.xlsx</strong>, <strong>.xls</strong>, atau <strong>.csv</strong> untuk menambah banyak produk sekaligus dengan validasi SKU dan pratinjau.</p>
        </div>
        <div style="display:flex; gap:8px; flex-wrap:wrap;">
          <button type="button" class="btn btn-outline btn-sm" id="dlCsvTplBtn">Unduh Template CSV</button>
          <button type="button" class="btn btn-outline btn-sm" id="dlXlsxTplBtn">Unduh Template Excel (.xlsx)</button>
        </div>
      </div>

      <div class="dropzone" id="importDropzone">
        <input type="file" id="importFileInput" accept=".xlsx,.xls,.csv" style="display:none;" />
        <div style="font-size:15px; font-weight:800; color:var(--navy); margin-bottom:6px;">
          ${importFileName ? `File Dipilih: ${escapeHtml(importFileName)}` : 'Klik untuk Memilih File Excel / CSV atau Seret ke Sini'}
        </div>
        <div style="font-size:13px; color:var(--text-muted); margin-bottom:12px;">
          Kolom wajib: <span class="mono">sku</span>, <span class="mono">name</span>, <span class="mono">section</span> (<span class="mono">pijat, rumah, oven, rice, minuman, blender</span>), <span class="mono">priceOrig</span>, <span class="mono">priceNow</span>.
        </div>
        <button type="button" class="btn btn-primary btn-sm" id="pickFileBtn">Pilih File Excel / CSV</button>
      </div>
    </div>

    ${
      importRows.length > 0
        ? `
      <div class="card">
        <div class="card-header">
          <div>
            <h3 class="card-title">Preview Data Import (${importRows.length} Baris)</h3>
            <p class="card-sub">Periksa status validasi sebelum menyimpan ke Cloud Firestore.</p>
          </div>
          <div style="display:flex; gap:8px; flex-wrap:wrap;">
            <span class="badge badge-green">${validNew.length} Baru Siap Simpan</span>
            <span class="badge badge-amber">${validExisting.length} SKU Sudah Ada di Firestore</span>
            ${dupFileCount > 0 ? `<span class="badge badge-red">${dupFileCount} Duplikat di File</span>` : ''}
            ${errorCount > 0 ? `<span class="badge badge-red">${errorCount} Error Validasi</span>` : ''}
          </div>
        </div>

        <div class="alert-banner ${importOverwrite ? 'warn' : 'info'}" style="margin-bottom:14px;">
          <label style="display:flex; align-items:center; gap:10px; cursor:pointer; font-weight:600;">
            <input type="checkbox" id="importOverwriteCb" ${importOverwrite ? 'checked' : ''} style="width:16px; height:16px;" />
            <span>Izinkan menimpa (${validExisting.length}) produk yang SKU-nya sudah ada di Firestore (Default mati agar data lama aman)</span>
          </label>
          <div style="display:flex; gap:8px;">
            <button type="button" class="btn btn-outline btn-sm" id="clearImportBtn">Bersihkan Preview</button>
            <button type="button" class="btn btn-green btn-sm" id="runImportBtn" ${importBusy ? 'disabled' : ''}>
              ${importOverwrite ? `Simpan (${validNew.length} Baru + ${validExisting.length} Timpa)` : `Simpan (${validNew.length} Produk Baru Saja)`}
            </button>
          </div>
        </div>

        <div id="importProgressWrap" style="display:none; margin-bottom:14px;">
          <div class="progress-track"><div class="progress-fill" id="importProgressFill"></div></div>
          <div style="font-size:12px; color:var(--text-muted); margin-top:4px;" id="importProgressText">Menyimpan data...</div>
        </div>

        <div class="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Baris</th>
                <th>Status Validasi</th>
                <th>SKU</th>
                <th>Nama Produk</th>
                <th>Kategori</th>
                <th>Harga Normal / Promo</th>
                <th>Gambar</th>
              </tr>
            </thead>
            <tbody>
              ${importRows
                .map((r) => {
                  let statusBadge = `<span class="badge badge-green">Baru</span>`;
                  if (!r.valid) {
                    statusBadge = `<span class="badge badge-red">${escapeHtml(r.errors.join('; '))}</span>`;
                  } else if (r.existsInDb) {
                    statusBadge = importOverwrite
                      ? `<span class="badge badge-amber">Akan Timpa: ${escapeHtml(r.existingName)}</span>`
                      : `<span class="badge badge-amber">Sudah Ada (Dilewati)</span>`;
                  }
                  return `
                    <tr>
                      <td class="mono">${r.rowNum}</td>
                      <td>${statusBadge}</td>
                      <td class="mono">${escapeHtml(r.payload.sku || '-')}</td>
                      <td><strong>${escapeHtml(r.payload.name || '-')}</strong></td>
                      <td>${escapeHtml(r.payload.category || r.payload.rawSection || '-')}</td>
                      <td class="mono">${formatRp(r.payload.priceOrig)} / <strong>${formatRp(r.payload.priceNow)}</strong></td>
                      <td>${r.payload.img ? `<span class="badge badge-navy">Ada URL</span>` : `<span class="badge badge-amber">Kosong</span>`}</td>
                    </tr>`;
                })
                .join('')}
            </tbody>
          </table>
        </div>
      </div>`
        : ''
    }`;

  document.getElementById('dlCsvTplBtn')?.addEventListener('click', () => downloadTemplate('csv'));
  document.getElementById('dlXlsxTplBtn')?.addEventListener('click', () => downloadTemplate('xlsx'));

  const fileInput = document.getElementById('importFileInput');
  const dropzone = document.getElementById('importDropzone');
  document.getElementById('pickFileBtn')?.addEventListener('click', (e) => {
    e.stopPropagation();
    fileInput?.click();
  });
  dropzone?.addEventListener('click', () => fileInput?.click());
  dropzone?.addEventListener('dragover', (e) => {
    e.preventDefault();
    dropzone.classList.add('dragover');
  });
  dropzone?.addEventListener('dragleave', () => dropzone.classList.remove('dragover'));
  dropzone?.addEventListener('drop', (e) => {
    e.preventDefault();
    dropzone.classList.remove('dragover');
    const file = e.dataTransfer?.files?.[0];
    if (file) handleImportFile(file);
  });
  fileInput?.addEventListener('change', (e) => {
    const file = e.target.files?.[0];
    if (file) handleImportFile(file);
  });

  document.getElementById('importOverwriteCb')?.addEventListener('change', (e) => {
    importOverwrite = e.target.checked;
    renderBulkImportSection(container);
  });
  document.getElementById('clearImportBtn')?.addEventListener('click', () => {
    importFileName = '';
    importRows = [];
    importOverwrite = false;
    renderBulkImportSection(container);
  });
  document.getElementById('runImportBtn')?.addEventListener('click', () => executeBulkImport(container));
}

async function handleImportFile(file) {
  if (typeof window.XLSX === 'undefined') {
    showToast('Library SheetJS tidak ditemukan.', 'error');
    return;
  }
  try {
    const buf = await file.arrayBuffer();
    const wb = window.XLSX.read(buf, { type: 'array' });
    const firstSheetName = wb.SheetNames[0];
    if (!firstSheetName) {
      showToast('File tidak memiliki sheet data.', 'error');
      return;
    }
    const rawRows = window.XLSX.utils.sheet_to_json(wb.Sheets[firstSheetName], { defval: '' });
    if (rawRows.length === 0) {
      showToast('File kosong (tidak ada baris data).', 'warn');
      return;
    }
    importFileName = file.name;
    importRows = validateImportRows(rawRows);
    importOverwrite = false;
    renderBulkImportSection(document.getElementById('workspaceContent'));
    showToast(`Berhasil membaca ${rawRows.length} baris dari "${file.name}".`, 'info');
  } catch (err) {
    showToast(`Gagal membaca file: ${err.message || err}`, 'error');
  }
}

async function executeBulkImport(container) {
  const validItems = importRows.filter((r) => r.valid);
  const newItems = validItems.filter((r) => !r.existsInDb);
  const existingItems = validItems.filter((r) => r.existsInDb);

  const itemsToSave = importOverwrite ? validItems.map((r) => r.payload) : newItems.map((r) => r.payload);
  if (itemsToSave.length === 0) {
    showToast('Tidak ada produk baru valid yang siap disimpan. Aktifkan opsi timpa jika ingin memperbarui produk lama.', 'warn');
    return;
  }

  const runSave = async () => {
    importBusy = true;
    const progWrap = document.getElementById('importProgressWrap');
    const progFill = document.getElementById('importProgressFill');
    const progText = document.getElementById('importProgressText');
    const btn = document.getElementById('runImportBtn');
    if (btn) btn.disabled = true;
    if (progWrap) progWrap.style.display = 'block';

    try {
      const result = await bulkImportProducts(itemsToSave, {
        overwriteExisting: importOverwrite,
        onProgress: (done, total) => {
          const pct = total > 0 ? Math.round((done / total) * 100) : 100;
          if (progFill) progFill.style.width = `${pct}%`;
          if (progText) progText.textContent = `Menyimpan ${done} dari ${total} produk ke Cloud Firestore...`;
        },
      });
      importBusy = false;
      importFileName = '';
      importRows = [];
      importOverwrite = false;
      showToast(
        `Import selesai: ${result.createdCount} baru, ${result.updatedCount} diperbarui, ${result.skippedCount} dilewati.`,
        'success'
      );
      renderBulkImportSection(container);
    } catch (err) {
      importBusy = false;
      if (btn) btn.disabled = false;
      showToast(`Bulk import gagal: ${err.message || err}`, 'error');
    }
  };

  if (importOverwrite && existingItems.length > 0) {
    openConfirmModal({
      title: 'Konfirmasi Menimpa Data Produk?',
      desc: `Anda mengaktifkan opsi timpa. Sebanyak ${existingItems.length} produk yang sudah ada di Firestore akan diperbarui dengan data dari file, ditambah ${newItems.length} produk baru. Lanjutkan?`,
      confirmText: 'Ya, Timpa & Simpan',
      danger: true,
      onConfirm: runSave,
    });
  } else {
    await runSave();
  }
}

// ================= 5. IMAGE MANAGEMENT =================
function renderImageManagementSection(container) {
  const stats = computeStats();

  container.innerHTML = `
    <div class="card">
      <div class="card-header">
        <div>
          <h2 class="card-title">Manajemen &amp; Pemantauan Gambar Produk</h2>
          <p class="card-sub">
            Deteksi otomatis foto tanpa URL maupun foto yang gagal dimuat (<span class="mono">broken image</span>).
            Saat ini: <strong>${stats.missingUrlCount}</strong> tanpa URL, <strong>${stats.brokenUrlCount}</strong> gagal dimuat.
          </p>
        </div>
        <button type="button" class="btn btn-outline btn-sm" id="recheckAllImgsBtn">Periksa Ulang Semua Foto</button>
      </div>

      <div class="toolbar">
        <div class="filter-pills" id="imgFilterPills">
          <button type="button" class="pill-btn ${imgMgrFilter === 'broken' ? 'active' : ''}" data-imgf="broken">Bermasalah (${stats.problemImageCount})</button>
          <button type="button" class="pill-btn ${imgMgrFilter === 'missing' ? 'active' : ''}" data-imgf="missing">Belum Ada URL (${stats.missingUrlCount})</button>
          <button type="button" class="pill-btn ${imgMgrFilter === 'error' ? 'active' : ''}" data-imgf="error">Gagal Dimuat (${stats.brokenUrlCount})</button>
          <button type="button" class="pill-btn ${imgMgrFilter === 'ok' ? 'active' : ''}" data-imgf="ok">Foto Valid</button>
          <button type="button" class="pill-btn ${imgMgrFilter === 'all' ? 'active' : ''}" data-imgf="all">Semua (${products.length})</button>
        </div>
        <input type="search" class="input search-box" id="imgMgrSearchInput" placeholder="Cari SKU atau nama produk..." value="${escapeHtml(imgMgrSearch)}" />
      </div>

      <div id="imgMgrGridWrap"></div>
    </div>`;

  document.getElementById('recheckAllImgsBtn')?.addEventListener('click', () => {
    probeAllImages(true);
    showToast('Memeriksa ulang seluruh URL foto produk...', 'info');
    renderImageManagerList();
  });

  document.querySelectorAll('#imgFilterPills .pill-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      imgMgrFilter = btn.getAttribute('data-imgf') || 'broken';
      document.querySelectorAll('#imgFilterPills .pill-btn').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      renderImageManagerList();
    });
  });

  document.getElementById('imgMgrSearchInput')?.addEventListener('input', (e) => {
    imgMgrSearch = e.target.value;
    renderImageManagerList();
  });

  renderImageManagerList();
}

function renderImageManagerList() {
  const wrap = document.getElementById('imgMgrGridWrap');
  if (!wrap) return;

  const q = imgMgrSearch.trim().toLowerCase();
  const filtered = products.filter((p) => {
    const st = getImageStatus(p);
    if (imgMgrFilter === 'broken' && st !== 'missing' && st !== 'error') return false;
    if (imgMgrFilter === 'missing' && st !== 'missing') return false;
    if (imgMgrFilter === 'error' && st !== 'error') return false;
    if (imgMgrFilter === 'ok' && st !== 'ok') return false;
    if (!q) return true;
    return `${p.sku} ${p.name} ${p.category}`.toLowerCase().includes(q);
  });

  if (filtered.length === 0) {
    wrap.innerHTML = `<div class="empty-box">Tidak ada produk pada filter gambar ini.</div>`;
    return;
  }

  wrap.innerHTML = `
    <div class="img-mgr-grid">
      ${filtered
        .map((p) => {
          const url = String(p.img ?? '').trim();
          const st = getImageStatus(p);
          const isBroken = st === 'missing' || st === 'error';
          let badge = `<span class="badge badge-green">Foto Valid</span>`;
          if (st === 'missing') badge = `<span class="badge badge-amber">Belum Ada URL</span>`;
          else if (st === 'error') badge = `<span class="badge badge-red">Foto Gagal Dimuat</span>`;
          else if (st === 'checking') badge = `<span class="badge badge-navy">Memeriksa...</span>`;

          return `
            <div class="img-mgr-card ${isBroken ? 'is-broken' : ''}" data-card-pid="${escapeHtml(p.id)}">
              <div class="img-mgr-preview ${isBroken ? 'broken' : ''}">
                ${
                  url && st !== 'error'
                    ? `<img src="${escapeHtml(url)}" alt="${escapeHtml(p.name)}" loading="lazy" data-mgr-img="${escapeHtml(p.id)}" data-mgr-url="${escapeHtml(url)}" />`
                    : `<span class="thumb-missing-txt">${st === 'missing' ? 'Tanpa URL' : 'Gagal Muat'}</span>`
                }
              </div>
              <div class="img-mgr-body">
                <div style="display:flex; justify-content:space-between; align-items:flex-start; gap:8px;">
                  <div style="min-width:0;">
                    <div style="font-weight:700; font-size:13.5px; color:var(--navy);">${escapeHtml(p.name)}</div>
                    <div class="mono" style="font-size:11.5px; color:var(--text-muted);">SKU: ${escapeHtml(p.sku)}</div>
                  </div>
                  ${badge}
                </div>
                <input type="url" class="input mono img-url-inp" style="padding:7px 10px; font-size:12px;" value="${escapeHtml(url)}" placeholder="Masukkan URL foto produk..." />
                <div style="display:flex; gap:6px; flex-wrap:wrap;">
                  <button type="button" class="btn btn-primary btn-sm img-save-btn" data-id="${escapeHtml(p.id)}">Simpan URL</button>
                  <button type="button" class="btn btn-outline btn-sm img-cdn-btn" data-sku="${escapeHtml(p.sku)}">CDN SKU</button>
                  <button type="button" class="btn btn-outline btn-sm img-clear-btn">Kosongkan</button>
                </div>
              </div>
            </div>`;
        })
        .join('')}
    </div>`;

  wrap.querySelectorAll('img[data-mgr-img]').forEach((imgEl) => {
    const pid = imgEl.getAttribute('data-mgr-img');
    const url = imgEl.getAttribute('data-mgr-url');
    imgEl.addEventListener('load', () => {
      imageHealth.set(pid, { url, status: 'ok' });
      updateSidebarBadges();
    });
    imgEl.addEventListener('error', () => {
      imageHealth.set(pid, { url, status: 'error' });
      const card = imgEl.closest('.img-mgr-card');
      if (card) {
        card.classList.add('is-broken');
        const prev = card.querySelector('.img-mgr-preview');
        if (prev) {
          prev.classList.add('broken');
          prev.innerHTML = `<span class="thumb-missing-txt">Gagal Muat</span>`;
        }
      }
      updateSidebarBadges();
    });
  });

  wrap.querySelectorAll('.img-cdn-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const card = btn.closest('.img-mgr-card');
      const inp = card?.querySelector('.img-url-inp');
      if (inp) inp.value = defaultImgUrl(btn.getAttribute('data-sku'));
    });
  });

  wrap.querySelectorAll('.img-clear-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const card = btn.closest('.img-mgr-card');
      const inp = card?.querySelector('.img-url-inp');
      if (inp) inp.value = '';
    });
  });

  wrap.querySelectorAll('.img-save-btn').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = btn.getAttribute('data-id');
      const card = btn.closest('.img-mgr-card');
      const nextUrl = card?.querySelector('.img-url-inp')?.value.trim() || '';
      btn.disabled = true;
      try {
        await updateProductImage(id, nextUrl);
        imageHealth.delete(id);
        const target = products.find((p) => p.id === id);
        if (target) {
          target.img = nextUrl;
          probeSingleProductImage(target, true);
        }
        showToast(nextUrl ? 'URL foto berhasil diperbarui di Firestore.' : 'URL foto dikosongkan.', 'success');
      } catch (err) {
        showToast(`Gagal menyimpan URL foto: ${err.message || err}`, 'error');
        btn.disabled = false;
      }
    });
  });
}

// ================= 6. MIGRATION & SYNC =================
function renderMigrationSection(container) {
  const totalLegacy = LEGACY_RAW_PRODUCTS.length;
  const currentCount = products.length;
  const pct = Math.min(100, Math.round((currentCount / totalLegacy) * 100));

  container.innerHTML = `
    <div class="card">
      <div class="card-header">
        <div>
          <h2 class="card-title">Migrasi &amp; Verifikasi 120 Produk KELS</h2>
          <p class="card-sub">Pastikan seluruh data produk statis awal (${totalLegacy} item) tersimpan di Cloud Firestore tanpa ada yang tertinggal.</p>
        </div>
        <span class="badge ${currentCount >= totalLegacy ? 'badge-green' : 'badge-amber'}">${currentCount} / ${totalLegacy} di Firestore</span>
      </div>

      <div style="margin-bottom:16px;">
        <div class="progress-track"><div class="progress-fill" id="migProgressFill" style="width:${pct}%;"></div></div>
        <div style="font-size:12.5px; color:var(--text-muted); margin-top:6px;" id="migProgressText">
          Status metadata migrasi: <strong>${escapeHtml(migrationMeta?.status || 'Belum dicek')}</strong>
        </div>
      </div>

      <div style="display:flex; gap:10px; flex-wrap:wrap; margin-bottom:18px;">
        <button type="button" class="btn btn-primary" id="runMigrationBtn">Migrasikan / Sinkronkan 120 Produk ke Firestore</button>
        <button type="button" class="btn btn-outline" id="verifyMigrationBtn">Verifikasi Kelengkapan Data Server</button>
      </div>

      ${
        migrationReport
          ? `
        <div class="alert-banner ${migrationReport.verified ? 'ok' : 'warn'}">
          <div>
            <strong>${migrationReport.verified ? 'Verifikasi Berhasil!' : 'Ditemukan Selisih Data'}</strong><br />
            Data legacy: ${migrationReport.totalLegacy} produk &bull; Data server Firestore: ${migrationReport.totalInFirestore} produk &bull;
            Hilang: ${migrationReport.missingIds.length} &bull; SKU tidak cocok: ${migrationReport.mismatchedSkus.length}
          </div>
        </div>`
          : ''
      }
    </div>`;

  document.getElementById('verifyMigrationBtn')?.addEventListener('click', async () => {
    try {
      migrationReport = await verifyMigrationStatus();
      renderMigrationSection(container);
      showToast(
        migrationReport.verified
          ? `Terverifikasi: seluruh ${migrationReport.totalLegacy} produk tersedia di Firestore!`
          : `Ditemukan ${migrationReport.missingIds.length} produk belum termigrasi.`,
        migrationReport.verified ? 'success' : 'warn'
      );
    } catch (err) {
      showToast(`Verifikasi gagal: ${err.message || err}`, 'error');
    }
  });

  document.getElementById('runMigrationBtn')?.addEventListener('click', () => {
    openConfirmModal({
      title: 'Jalankan Migrasi 120 Produk?',
      desc: 'Proses ini akan menyinkronkan seluruh 120 data produk KELS awal ke koleksi /products di Cloud Firestore. Lanjutkan?',
      confirmText: 'Mulai Migrasi',
      danger: false,
      onConfirm: async () => {
        const btn = document.getElementById('runMigrationBtn');
        const fill = document.getElementById('migProgressFill');
        const text = document.getElementById('migProgressText');
        if (btn) btn.disabled = true;
        try {
          migrationReport = await migrateAllLegacyProducts((done, total) => {
            const p = Math.round((done / total) * 100);
            if (fill) fill.style.width = `${p}%`;
            if (text) text.textContent = `Memigrasikan ${done} dari ${total} produk...`;
          });
          migrationMeta = await getMigrationMeta();
          renderMigrationSection(container);
          showToast(`Migrasi selesai (${migrationReport.totalInFirestore}/${migrationReport.totalLegacy} produk)!`, 'success');
        } catch (err) {
          if (btn) btn.disabled = false;
          showToast(`Migrasi gagal: ${err.message || err}`, 'error');
        }
      },
    });
  });
}

// ================= 6B. QR CODE FLOOR =================
const CURRENT_SITE_URL = new URL('./', window.location.href).href.replace(/\/$/, '');
const GITHUB_PAGES_URL = 'https://sabdowidhi-cloud.github.io/Kels-Product-Knowledge-and-Training-Guide';
let qrMode = 'site';
let qrCatId = 'pijat';
let qrProdSearch = '';
let qrProdSku = '';

function renderQrFloorSection(container) {
  const activeProds = products.filter((p) => p.isActive !== false);
  if (!qrProdSku && activeProds.length) {
    qrProdSku = activeProds[0].sku;
  }

  const getTargetInfo = () => {
    const base = CURRENT_SITE_URL;
    if (qrMode === 'ghpages') {
      return { url: `${GITHUB_PAGES_URL}/`, label: 'Katalog Lengkap (GitHub Pages)' };
    }
    if (qrMode === 'category') {
      return {
        url: `${base}/?cat=${encodeURIComponent(qrCatId)}#katalog`,
        label: `Kategori: ${getSectionLabel(qrCatId)}`,
      };
    }
    if (qrMode === 'product') {
      const found = activeProds.find((p) => p.sku === qrProdSku) || activeProds[0];
      if (found) {
        return {
          url: `${base}/?sku=${encodeURIComponent(found.sku)}`,
          label: `Produk SKU ${found.sku} — ${found.name}`,
        };
      }
    }
    return { url: `${CURRENT_SITE_URL}/`, label: 'Katalog Lengkap KELS (Website Aktif)' };
  };

  const targetInfo = getTargetInfo();
  const catOpts = SECTIONS.map(
    (s) => `<option value="${escapeHtml(s.id)}" ${qrCatId === s.id ? 'selected' : ''}>${escapeHtml(s.label)}</option>`
  ).join('');
  const prodFiltered = activeProds.filter((p) => {
    const q = qrProdSearch.trim().toLowerCase();
    if (!q) return true;
    return `${p.sku} ${p.name} ${p.category}`.toLowerCase().includes(q);
  });
  const prodOpts = prodFiltered.length
    ? prodFiltered
        .map(
          (p) =>
            `<option value="${escapeHtml(p.sku)}" ${qrProdSku === p.sku ? 'selected' : ''}>[${escapeHtml(p.sku)}] ${escapeHtml(p.name)}</option>`
        )
        .join('')
    : `<option value="">Tidak ada produk cocok</option>`;

  container.innerHTML = `
    <div class="card">
      <div class="card-header">
        <div>
          <h2 class="card-title">QR Code Floor untuk Sales</h2>
          <p class="card-sub">Generate QR Code langsung di browser (tanpa server backend) untuk ditempel di area floor atau unit display.</p>
        </div>
        <a href="./qr.html" target="_blank" rel="noopener" class="btn btn-green btn-sm">Buka Mode Cetak Poster (qr.html) &#8599;</a>
      </div>

      <div class="form-grid-2" style="align-items:start;">
        <div>
          <div class="field-label" style="margin-bottom:8px;">Pilih Tujuan Scan QR</div>
          <div class="filter-pills" id="admQrPills" style="margin-bottom:14px;">
            <button type="button" class="pill-btn ${qrMode === 'site' ? 'active' : ''}" data-qrm="site">Website Aktif (Otomatis)</button>
            <button type="button" class="pill-btn ${qrMode === 'ghpages' ? 'active' : ''}" data-qrm="ghpages">GitHub Pages Repo</button>
            <button type="button" class="pill-btn ${qrMode === 'category' ? 'active' : ''}" data-qrm="category">Per Kategori</button>
            <button type="button" class="pill-btn ${qrMode === 'product' ? 'active' : ''}" data-qrm="product">Per Produk (SKU)</button>
          </div>

          ${
            qrMode === 'category'
              ? `
            <div class="field" style="margin-bottom:12px;">
              <label class="field-label" for="admQrCat">Pilih Kategori</label>
              <select class="select" id="admQrCat">${catOpts}</select>
            </div>`
              : ''
          }

          ${
            qrMode === 'product'
              ? `
            <div class="field" style="margin-bottom:10px;">
              <label class="field-label" for="admQrProdSearch">Cari Produk / SKU Display</label>
              <input type="search" class="input" id="admQrProdSearch" value="${escapeHtml(qrProdSearch)}" placeholder="Ketik SKU atau nama produk..." />
            </div>
            <div class="field" style="margin-bottom:12px;">
              <label class="field-label" for="admQrProdSel">Pilih Produk</label>
              <select class="select" id="admQrProdSel">${prodOpts}</select>
            </div>`
              : ''
          }

          <div class="field" style="margin-bottom:14px;">
            <label class="field-label" for="admQrUrlInput">URL Tujuan QR</label>
            <input type="url" class="input mono" id="admQrUrlInput" value="${escapeHtml(targetInfo.url)}" />
          </div>

          <div style="display:flex; gap:8px; flex-wrap:wrap;">
            <button type="button" id="admQrDlPng" class="btn btn-primary btn-sm">Unduh QR PNG (HD)</button>
            <button type="button" id="admQrDlSvg" class="btn btn-outline btn-sm">Unduh QR SVG</button>
            <button type="button" class="btn btn-outline btn-sm" id="admQrCopyBtn">Salin URL</button>
          </div>
        </div>

        <div style="display:flex; flex-direction:column; align-items:center; padding:20px; border:1px solid var(--border); border-radius:14px; background:var(--bg-canvas); text-align:center;">
          <span class="badge badge-gold" id="admQrBadge" style="margin-bottom:12px;">${escapeHtml(targetInfo.label)}</span>
          <div style="width:240px; height:240px; padding:10px; background:#FFFFFF; border:1px solid var(--border); border-radius:14px; margin-bottom:12px;">
            <img id="admQrImg" alt="QR Code KELS Floor" style="width:100%; height:100%; display:block;" />
          </div>
          <div class="mono" id="admQrUrlText" style="font-size:11px; color:var(--text-muted); word-break:break-all; max-width:340px;">${escapeHtml(targetInfo.url)}</div>
        </div>
      </div>
    </div>`;

  const renderPreviewQr = async (urlVal) => {
    const img = document.getElementById('admQrImg');
    if (!img) return;
    try {
      const svg = await QRCode.toString(urlVal, {
        type: 'svg',
        errorCorrectionLevel: 'M',
        margin: 2,
        color: { dark: '#112233', light: '#FFFFFF' },
      });
      img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
    } catch (err) {
      console.error('QR render error:', err);
    }
  };

  const syncCustomUrl = (nextUrl, badgeText) => {
    const clean = (nextUrl || '').trim() || `${CURRENT_SITE_URL}/`;
    const txt = document.getElementById('admQrUrlText');
    const b = document.getElementById('admQrBadge');
    renderPreviewQr(clean);
    if (txt) txt.textContent = clean;
    if (b && badgeText) b.textContent = badgeText;
  };

  renderPreviewQr(targetInfo.url);

  document.querySelectorAll('#admQrPills .pill-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      qrMode = btn.getAttribute('data-qrm') || 'site';
      renderQrFloorSection(container);
    });
  });

  document.getElementById('admQrCat')?.addEventListener('change', (e) => {
    qrCatId = e.target.value;
    renderQrFloorSection(container);
  });

  document.getElementById('admQrProdSearch')?.addEventListener('input', (e) => {
    qrProdSearch = e.target.value;
    const sel = document.getElementById('admQrProdSel');
    if (!sel) return;
    const q = qrProdSearch.trim().toLowerCase();
    const list = activeProds.filter((p) => !q || `${p.sku} ${p.name} ${p.category}`.toLowerCase().includes(q));
    sel.innerHTML = list.length
      ? list.map((p) => `<option value="${escapeHtml(p.sku)}">[${escapeHtml(p.sku)}] ${escapeHtml(p.name)}</option>`).join('')
      : `<option value="">Tidak ada produk cocok</option>`;
    if (list.length) {
      qrProdSku = list[0].sku;
      const u = `${CURRENT_SITE_URL}/?sku=${encodeURIComponent(qrProdSku)}`;
      const inp = document.getElementById('admQrUrlInput');
      if (inp) inp.value = u;
      syncCustomUrl(u, `Produk SKU ${list[0].sku} — ${list[0].name}`);
    }
  });

  document.getElementById('admQrProdSel')?.addEventListener('change', (e) => {
    qrProdSku = e.target.value;
    renderQrFloorSection(container);
  });

  document.getElementById('admQrUrlInput')?.addEventListener('input', (e) => {
    syncCustomUrl(e.target.value, 'Link Kustom QR Floor');
  });

  document.getElementById('admQrDlPng')?.addEventListener('click', async () => {
    const clean = document.getElementById('admQrUrlInput')?.value.trim() || `${CURRENT_SITE_URL}/`;
    try {
      const dataUrl = await QRCode.toDataURL(clean, {
        width: 1024,
        errorCorrectionLevel: 'M',
        margin: 2,
        color: { dark: '#112233', light: '#FFFFFF' },
      });
      const a = document.createElement('a');
      a.href = dataUrl;
      a.download = 'qr-kels-floor.png';
      a.click();
      showToast('QR Code PNG (1024px) berhasil diunduh.', 'success');
    } catch (err) {
      showToast(`Gagal membuat PNG: ${err.message || err}`, 'error');
    }
  });

  document.getElementById('admQrDlSvg')?.addEventListener('click', async () => {
    const clean = document.getElementById('admQrUrlInput')?.value.trim() || `${CURRENT_SITE_URL}/`;
    try {
      const svg = await QRCode.toString(clean, {
        type: 'svg',
        errorCorrectionLevel: 'M',
        margin: 2,
        color: { dark: '#112233', light: '#FFFFFF' },
      });
      const blob = new Blob([svg], { type: 'image/svg+xml;charset=utf-8' });
      const objUrl = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = objUrl;
      a.download = 'qr-kels-floor.svg';
      a.click();
      setTimeout(() => URL.revokeObjectURL(objUrl), 2000);
      showToast('QR Code SVG berhasil diunduh.', 'success');
    } catch (err) {
      showToast(`Gagal membuat SVG: ${err.message || err}`, 'error');
    }
  });

  document.getElementById('admQrCopyBtn')?.addEventListener('click', async () => {
    const val = document.getElementById('admQrUrlInput')?.value.trim() || `${CURRENT_SITE_URL}/`;
    try {
      await navigator.clipboard.writeText(val);
      showToast('URL tujuan QR berhasil disalin.', 'success');
    } catch {
      showToast('Salin URL secara manual dari kolom input.', 'info');
    }
  });
}

// ================= 7. ADMINISTRATORS =================
function renderAdminsSection(container) {
  const rows = adminUsersList
    .map(
      (a) => `
      <tr>
        <td><strong>${escapeHtml(a.displayName)}</strong></td>
        <td>${escapeHtml(a.email)}</td>
        <td class="mono">${escapeHtml(a.uid)}</td>
        <td><span class="badge badge-green">Admin</span></td>
        <td>
          ${
            a.uid === currentUser?.uid
              ? `<span style="font-size:12px; color:var(--text-muted);">Sesi Aktif</span>`
              : `<button type="button" class="btn btn-danger btn-sm rm-admin-btn" data-uid="${escapeHtml(a.uid)}" data-email="${escapeHtml(a.email)}">Cabut Akses</button>`
          }
        </td>
      </tr>`
    )
    .join('');

  container.innerHTML = `
    <div class="card" style="margin-bottom:16px;">
      <div class="card-header">
        <div>
          <h2 class="card-title">Daftar Administrator Terotorisasi</h2>
          <p class="card-sub">Hanya akun Google di bawah ini yang dapat mengakses <span class="mono">admin.html</span> dan menulis ke Cloud Firestore.</p>
        </div>
      </div>

      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Nama</th>
              <th>Email Google</th>
              <th>Firebase UID</th>
              <th>Role</th>
              <th>Aksi</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td><strong>Administrator Utama (Bootstrap)</strong></td>
              <td>${escapeHtml(BOOTSTRAPPED_ADMIN_EMAIL)}</td>
              <td class="mono">Rule Email Terverifikasi</td>
              <td><span class="badge badge-gold">Super Admin</span></td>
              <td><span style="font-size:12px; color:var(--text-muted);">Terkunci di Security Rules</span></td>
            </tr>
            ${rows}
          </tbody>
        </table>
      </div>
    </div>

    <div class="card">
      <div class="card-header">
        <div>
          <h3 class="card-title">Tambah Administrator Baru</h3>
          <p class="card-sub">Minta staf login Google di <span class="mono">admin.html</span> lalu salin UID yang tampil pada layar akses ditolak.</p>
        </div>
      </div>
      <form id="addAdminForm" class="form-grid-3" style="align-items:end;">
        <div class="field">
          <label class="field-label" for="newAdmUid">Firebase UID *</label>
          <input type="text" class="input mono" id="newAdmUid" placeholder="UID pengguna Google" required />
        </div>
        <div class="field">
          <label class="field-label" for="newAdmEmail">Email Google *</label>
          <input type="email" class="input" id="newAdmEmail" placeholder="staf@gmail.com" required />
        </div>
        <div class="field">
          <label class="field-label" for="newAdmName">Nama Lengkap *</label>
          <div style="display:flex; gap:8px;">
            <input type="text" class="input" id="newAdmName" style="flex:1;" placeholder="Nama Staf / PIC" required />
            <button type="submit" class="btn btn-primary">Tambah</button>
          </div>
        </div>
      </form>
    </div>`;

  document.getElementById('addAdminForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const uid = document.getElementById('newAdmUid')?.value.trim();
    const email = document.getElementById('newAdmEmail')?.value.trim();
    const displayName = document.getElementById('newAdmName')?.value.trim();
    try {
      await addAdminUser({ uid, email, displayName });
      showToast('Administrator baru berhasil ditambahkan.', 'success');
      adminUsersList = (await listAdmins()) || [];
      renderAdminsSection(container);
    } catch (err) {
      showToast(`Gagal menambah administrator: ${err.message || err}`, 'error');
    }
  });

  document.querySelectorAll('.rm-admin-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const uid = btn.getAttribute('data-uid');
      const email = btn.getAttribute('data-email');
      openConfirmModal({
        title: 'Cabut Akses Administrator?',
        desc: `Akun ${email} tidak akan lagi memiliki akses dashboard admin atau hak tulis Firestore.`,
        confirmText: 'Cabut Akses',
        danger: true,
        onConfirm: async () => {
          try {
            await removeAdminUser(uid);
            showToast('Akses administrator dicabut.', 'info');
            adminUsersList = (await listAdmins()) || [];
            renderAdminsSection(container);
          } catch (err) {
            showToast(`Gagal mencabut akses: ${err.message || err}`, 'error');
          }
        },
      });
    });
  });
}

// Auth Actions & Firestore Subscription
async function handleGoogleLogin() {
  try {
    await signInAdminWithGoogle();
    showToast('Login Google berhasil.', 'success');
  } catch (err) {
    showToast(`Login gagal: ${err.message || err}`, 'error');
  }
}

async function handleLogout() {
  try {
    await signOutAdmin();
    showToast('Berhasil keluar dari akun administrator.', 'info');
  } catch (err) {
    showToast(`Gagal keluar: ${err.message || err}`, 'error');
  }
}

function attachAdminSubscription() {
  if (unsubscribeProducts) {
    unsubscribeProducts();
    unsubscribeProducts = null;
  }
  if (!isAdminUser) {
    products = [];
    productsLoaded = false;
    return;
  }

  productsLoaded = false;
  productsError = null;
  renderWorkspaceContent();

  unsubscribeProducts = subscribeCatalogProducts({
    isAdminUser: true,
    onData: (items) => {
      productsLoaded = true;
      productsError = null;
      products = items;
      probeAllImages(false);
      updateSidebarBadges();
      // Keep active form undisturbed when admin is typing in Add/Edit
      if (activeSection !== 'add') {
        renderWorkspaceContent();
      }
    },
    onError: (err) => {
      productsLoaded = true;
      productsError = err.message || 'Gagal membaca koleksi products.';
      renderWorkspaceContent();
    },
  });
}

async function loadAdminMetadata() {
  if (!isAdminUser) return;
  try {
    const [meta, admins] = await Promise.all([getMigrationMeta(), listAdmins()]);
    migrationMeta = meta;
    adminUsersList = admins || [];
    if (activeSection === 'migration' || activeSection === 'admins') {
      renderWorkspaceContent();
    }
  } catch (err) {
    console.error(err);
  }
}

subscribeAuth(async (user) => {
  currentUser = user;
  isAdminUser = user ? await checkIsAdmin(user) : false;
  authReady = true;
  renderShell();
  if (isAdminUser) {
    attachAdminSubscription();
    loadAdminMetadata();
  } else {
    attachAdminSubscription();
  }
});
