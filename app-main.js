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
  migrateAllLegacyProducts,
  verifyMigrationStatus,
  getMigrationMeta,
  listAdmins,
  addAdminUser,
  removeAdminUser,
  defaultImgUrl,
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

function makeFallbackSvg(label) {
  const safe = String(label || 'KELS').slice(0, 34).replace(/[<>&'"]/g, '');
  const svg = `<svg xmlns='http://www.w3.org/2000/svg' width='320' height='240' viewBox='0 0 320 240'><rect width='320' height='240' fill='#F7F4ED' rx='16'/><circle cx='160' cy='102' r='44' fill='#E8E0D0'/><text x='160' y='108' font-family='Georgia, serif' font-size='18' font-weight='bold' fill='#112233' text-anchor='middle'>KELS</text><text x='160' y='175' font-family='sans-serif' font-size='12' font-weight='bold' fill='#5C6873' text-anchor='middle'>${safe}</text></svg>`;
  return 'data:image/svg+xml;charset=UTF-8,' + encodeURIComponent(svg);
}

function getCardImageSrc(p, activeVar) {
  if (activeVar && activeVar.sku && activeVar.sku !== p.sku) {
    return defaultImgUrl(activeVar.sku);
  }
  if (p.img === '') {
    return makeFallbackSvg(p.name);
  }
  return p.img || defaultImgUrl(activeVar?.sku || p.sku);
}

// Application State (Single Source of Truth: Cloud Firestore)
let ALL_FIRESTORE_PRODUCTS = [];
let PRODUCTS = []; // Active products displayed in public catalog
let activeCategory = 'all';
let searchQuery = '';
let sortBy = 'default';
let selectedColors = {};
let bundleIds = [];

let currentUser = null;
let isAdminUser = false;
let authReady = false;
let catalogLoading = true;
let catalogError = null;
let unsubscribeProducts = null;

// Admin Dashboard UI State
let adminTab = 'products'; // 'products' | 'migration' | 'admins'
let adminSearch = '';
let adminFilterSection = 'all';
let adminFilterStatus = 'all';
let editingProductId = null; // null = closed, '__new__' = new, or doc ID
let migrationReport = null;
let migrationMeta = null;
let adminUsersList = [];
let pendingDeleteId = null;

const getProductById = (id) => PRODUCTS.find((p) => p.id === id);
const getAnyProductById = (id) => ALL_FIRESTORE_PRODUCTS.find((p) => p.id === id);

function hydrateCrossSell(list) {
  const map = new Map(list.map((p) => [p.id, p]));
  list.forEach((p) => {
    p.crossSell = (p.crossIds || [])
      .map((cid) => {
        const t = map.get(cid);
        if (!t) return null;
        return {
          targetId: cid,
          reason: `Melengkapi kebutuhan ${p.name} dengan ${t.name} (${(t.tags && t.tags[0]) || t.badge}).`,
          script: `Sekalian pasangkan dengan ${t.name} (${formatRp(t.priceNow)}) agar fungsi dan gaya hidup di rumah makin lengkap, Kak!`,
        };
      })
      .filter(Boolean);
  });
}

function showToast(message, type = 'info') {
  const toastEl = document.getElementById('appToast');
  if (!toastEl) return;
  toastEl.textContent = message;
  toastEl.className = `app-toast show ${type}`;
  clearTimeout(toastEl._timer);
  toastEl._timer = setTimeout(() => {
    toastEl.classList.remove('show');
  }, 3600);
}

function updateHeaderCounts() {
  const count = PRODUCTS.length;
  const totalModelLabel = document.getElementById('totalModelLabel');
  if (totalModelLabel) totalModelLabel.textContent = `${count} Produk KELS`;
  const navCatalogLink = document.getElementById('navCatalogLink');
  if (navCatalogLink) navCatalogLink.textContent = `Semua Katalog (${count})`;
  const heroCatalogBtn = document.getElementById('heroCatalogBtn');
  if (heroCatalogBtn) heroCatalogBtn.innerHTML = `Jelajahi ${count} Produk &#8595;`;
}

function renderCategoryTabs() {
  const tabsEl = document.getElementById('categoryTabs');
  if (!tabsEl) return;
  const allBtn = `<button class="pill-tab ${activeCategory === 'all' ? 'active' : ''}" data-cat="all">Semua (${PRODUCTS.length})</button>`;
  const secBtns = SECTIONS.map((s) => {
    const count = PRODUCTS.filter((p) => p.section === s.id).length;
    return `<button class="pill-tab ${activeCategory === s.id ? 'active' : ''}" data-cat="${s.id}">${escapeHtml(s.label)} (${count})</button>`;
  }).join('');
  tabsEl.innerHTML = allBtn + secBtns;
}

function renderCatalog() {
  const container = document.getElementById('sectionsContainer');
  if (!container) return;

  if (catalogLoading) {
    container.innerHTML = `
      <div class="empty-state">
        <h3 style="color:var(--navy); margin-bottom:6px;">Memuat Katalog KELS dari Cloud Firestore...</h3>
        <p>Mengambil data produk terbaru secara terpusat.</p>
      </div>`;
    return;
  }

  if (catalogError) {
    container.innerHTML = `
      <div class="empty-state">
        <h3 style="color:var(--red); margin-bottom:6px;">Gagal Memuat Data Firestore</h3>
        <p>${escapeHtml(catalogError)}</p>
      </div>`;
    return;
  }

  if (PRODUCTS.length === 0) {
    container.innerHTML = `
      <div class="empty-state">
        <h3 style="color:var(--navy); margin-bottom:8px;">Belum Ada Produk Aktif di Cloud Firestore</h3>
        <p style="margin-bottom:14px;">Database Cloud Firestore masih kosong atau belum dimigrasikan. Buka halaman Administrator untuk memigrasikan 120 produk KELS ke Firestore.</p>
        <a class="btn-navy" href="./admin.html">Buka Halaman Admin (admin.html)</a>
      </div>`;
    return;
  }

  const q = searchQuery.trim().toLowerCase();

  let filtered = PRODUCTS.filter((p) => {
    const matchCat = activeCategory === 'all' || p.section === activeCategory;
    if (!matchCat) return false;
    if (!q) return true;
    const colorsHay = (p.colors || []).map((c) => `${c.sku} ${c.name}`).join(' ');
    const tagsHay = (p.tags || []).join(' ');
    const hay = `${p.name} ${p.sku} ${p.brand || ''} ${p.category || ''} ${p.badge} ${p.desc} ${tagsHay} ${colorsHay}`.toLowerCase();
    return hay.includes(q);
  });

  if (sortBy === 'price-asc') filtered.sort((a, b) => a.priceNow - b.priceNow);
  else if (sortBy === 'price-desc') filtered.sort((a, b) => b.priceNow - a.priceNow);
  else if (sortBy === 'promo-desc') filtered.sort((a, b) => b.discount - a.discount);
  else filtered.sort((a, b) => (a.sortOrder ?? 9999) - (b.sortOrder ?? 9999));

  if (filtered.length === 0) {
    container.innerHTML = `
      <div class="empty-state">
        <h3 style="color:var(--navy); margin-bottom:6px;">Produk tidak ditemukan</h3>
        <p>Coba kata kunci lain (misal: <em>Low Sugar, 3D, Vacuum, Espresso, 35L, Setrika, Blender</em>) atau pilih "Semua".</p>
      </div>`;
    return;
  }

  let html = '';
  SECTIONS.forEach((sec) => {
    if (activeCategory !== 'all' && activeCategory !== sec.id) return;
    const items = filtered.filter((p) => p.section === sec.id);
    if (items.length === 0) return;

    html += `
      <section class="category-section" id="sec-${sec.id}">
        <div class="section-header">
          <div>
            <span class="section-badge">${escapeHtml(sec.badge)} (${items.length} Produk)</span>
            <h3 class="section-title">${escapeHtml(sec.title)}</h3>
          </div>
          <div style="display:flex; flex-direction:column; align-items:flex-end; gap:8px;">
            <a class="section-link" href="${escapeHtml(sec.url)}" target="_blank" rel="noopener">Lihat Kategori di Ruparupa &#8599;</a>
            <div class="section-tip">${escapeHtml(sec.tip)}</div>
          </div>
        </div>
        <div class="product-grid">
          ${items.map((p) => renderCard(p)).join('')}
        </div>
      </section>`;
  });

  container.innerHTML = html;
}

function renderCard(p) {
  const colors = p.colors && p.colors.length ? p.colors : [{ name: p.colorLabel || 'Standar', hex: '#112233', sku: p.sku }];
  const colorIdx = selectedColors[p.id] || 0;
  const activeVar = colors[colorIdx] || colors[0];
  const upsellCount = p.upsell ? p.upsell.length : 0;
  const crossCount = p.crossSell ? p.crossSell.length : 0;
  const fallback = makeFallbackSvg(p.name);

  return `
    <article class="product-card" data-id="${escapeHtml(p.id)}">
      <div class="card-img-wrap">
        <span class="badge-cat">${escapeHtml(p.badge)}</span>
        ${p.discount > 0 ? `<span class="badge-promo">Hemat ${p.discount}%</span>` : ''}
        <img src="${escapeHtml(getCardImageSrc(p, activeVar))}" alt="${escapeHtml(p.name)}" loading="lazy" onerror="this.onerror=null;this.src='${fallback}';" />
      </div>
      <div class="card-body">
        <div class="card-meta">SKU: ${escapeHtml(activeVar.sku)} &bull; ${escapeHtml(p.brand || 'KELS')} &bull; Warna: ${escapeHtml(activeVar.name)}</div>
        <h4 class="card-title">${escapeHtml(p.name)}</h4>
        <div class="swatch-row">
          <span>Warna:</span>
          ${colors
            .map(
              (c, idx) =>
                `<button class="swatch-dot ${idx === colorIdx ? 'active' : ''}" style="background:${escapeHtml(c.hex)}" title="${escapeHtml(c.name)}" onclick="selectColor('${escapeHtml(p.id)}', ${idx})"></button>`
            )
            .join('')}
        </div>
        <div class="feature-pills">
          ${(p.tags || []).map((t) => `<span class="feature-pill">${escapeHtml(t)}</span>`).join('')}
        </div>
        <p class="card-desc">${escapeHtml(p.desc)}</p>
        <div class="sales-hint-strip">
          ${upsellCount ? `<span class="hint-chip hint-upsell">&#8599; ${upsellCount} Upsell</span>` : ''}
          ${crossCount ? `<span class="hint-chip hint-cross">&#8853; ${crossCount} Cross-Sell</span>` : ''}
        </div>
        <div class="card-footer">
          <div>
            ${p.discount > 0 ? `<div class="price-orig">${formatRp(p.priceOrig)}</div>` : ''}
            <div class="price-now">${formatRp(p.priceNow)}</div>
          </div>
          <button class="btn-detail" onclick="openProductModal('${escapeHtml(p.id)}')">Detail &amp; Upsell</button>
        </div>
      </div>
    </article>`;
}

function selectColor(productId, idx) {
  selectedColors[productId] = idx;
  renderCatalog();
}

function openProductModal(productId) {
  const p = getProductById(productId);
  if (!p) return;

  bundleIds = [p.id];
  const sec = SECTIONS.find((s) => s.id === p.section);
  const colors = p.colors && p.colors.length ? p.colors : [{ name: p.colorLabel || 'Standar', hex: '#112233', sku: p.sku }];
  const colorIdx = selectedColors[p.id] || 0;
  const activeVar = colors[colorIdx] || colors[0];
  const fallback = makeFallbackSvg(p.name);

  document.getElementById('modalTopCat').textContent = `${sec ? sec.title : p.category || 'KELS'} • PRODUCT KNOWLEDGE & UPSELL ENGINE`;

  const specsHtml = Object.entries(p.specs || {})
    .map(
      ([k, v]) => `
    <div class="spec-item"><span>${escapeHtml(k)}</span><strong>${escapeHtml(v)}</strong></div>`
    )
    .join('');

  const upsellCards = (p.upsell || [])
    .map((u) => {
      const target = getProductById(u.targetId);
      if (!target) return '';
      const diff = target.priceNow - p.priceNow;
      const diffLabel =
        diff > 0
          ? `Selisih Naik: +${formatRp(diff)}`
          : diff < 0
            ? `Lebih Hemat: ${formatRp(Math.abs(diff))}`
            : 'Harga Setara (Beda Fokus Fitur)';
      return `
        <div class="rec-card">
          <div class="rec-top">
            <img class="rec-thumb" src="${escapeHtml(target.img || defaultImgUrl(target.sku))}" alt="${escapeHtml(target.name)}" onerror="this.onerror=null;this.src='${makeFallbackSvg(target.name)}';" />
            <div class="rec-info">
              <div class="rec-name">${escapeHtml(target.name)}</div>
              <div class="rec-price">${formatRp(target.priceNow)} ${target.discount > 0 ? `<span style="font-size:11px;color:#94A3B8;text-decoration:line-through;font-weight:500;">${formatRp(target.priceOrig)}</span>` : ''}</div>
              <div class="rec-diff">${diffLabel}</div>
            </div>
          </div>
          <div class="rec-reason"><strong>Kenapa Upsell:</strong> ${escapeHtml(u.reason)}</div>
          <div class="rec-script"><strong>Skrip Sales:</strong> "${escapeHtml(u.script)}"</div>
          <div class="rec-actions">
            <button class="btn-mini" onclick="openProductModal('${escapeHtml(target.id)}')">Lihat Detail Produk &#8594;</button>
            <button class="btn-mini" data-bundle-btn="${escapeHtml(target.id)}" onclick="toggleBundle('${escapeHtml(target.id)}')">+ Tambah ke Paket</button>
          </div>
        </div>`;
    })
    .join('');

  const crossCards = (p.crossSell || [])
    .map((c) => {
      const target = getProductById(c.targetId);
      if (!target) return '';
      return `
        <div class="rec-card">
          <div class="rec-top">
            <img class="rec-thumb" src="${escapeHtml(target.img || defaultImgUrl(target.sku))}" alt="${escapeHtml(target.name)}" onerror="this.onerror=null;this.src='${makeFallbackSvg(target.name)}';" />
            <div class="rec-info">
              <div class="rec-name">${escapeHtml(target.name)}</div>
              <div class="rec-price">${formatRp(target.priceNow)} ${target.discount > 0 ? `<span style="font-size:11px;color:#94A3B8;text-decoration:line-through;font-weight:500;">${formatRp(target.priceOrig)}</span>` : ''}</div>
              <div class="rec-diff" style="color:var(--green);">SKU: ${escapeHtml(target.sku)}${target.discount > 0 ? ` • Hemat ${target.discount}%` : ''}</div>
            </div>
          </div>
          <div class="rec-reason"><strong>Alasan Bundling:</strong> ${escapeHtml(c.reason)}</div>
          <div class="rec-script"><strong>Skrip Penawaran:</strong> "${escapeHtml(c.script)}"</div>
          <div class="rec-actions">
            <button class="btn-mini" onclick="openProductModal('${escapeHtml(target.id)}')">Buka Produk Ini &#8594;</button>
            <button class="btn-mini" data-bundle-btn="${escapeHtml(target.id)}" onclick="toggleBundle('${escapeHtml(target.id)}')">+ Tambah ke Paket</button>
          </div>
        </div>`;
    })
    .join('');

  document.getElementById('modalBody').innerHTML = `
    <div class="modal-main-grid">
      <div class="modal-img-box">
        <span class="badge-cat">${escapeHtml(p.badge)}</span>
        ${p.discount > 0 ? `<span class="badge-promo">Hemat ${p.discount}%</span>` : ''}
        <img src="${escapeHtml(getCardImageSrc(p, activeVar))}" alt="${escapeHtml(p.name)}" onerror="this.onerror=null;this.src='${fallback}';" />
      </div>
      <div>
        <div class="modal-sku">SKU: ${escapeHtml(activeVar.sku)} &bull; Brand: ${escapeHtml(p.brand || 'KELS')} &bull; Varian: ${escapeHtml(activeVar.name)}</div>
        <h2 class="modal-title">${escapeHtml(p.name)}</h2>
        <div class="modal-price-row">
          <span class="modal-price-now">${formatRp(p.priceNow)}</span>
          ${p.discount > 0 ? `<span class="modal-price-orig">${formatRp(p.priceOrig)}</span><span class="modal-promo-tag">Hemat ${p.discount}%</span>` : ''}
        </div>
        <div class="fab-box">
          <h4>Keunggulan Utama Produk (Selling Points)</h4>
          <ul class="fab-list">${(p.advantages || []).map((a) => `<li>${escapeHtml(a)}</li>`).join('')}</ul>
        </div>
        <div class="specs-grid">${specsHtml}</div>
        <div class="pitch-quote"><strong>Contoh Kalimat Pembuka Sales:</strong><br/>"${escapeHtml(p.salesPitch)}"</div>
      </div>
    </div>

    <div class="engine-grid">
      <div class="engine-panel upsell-panel">
        <div class="engine-head"><h3 class="engine-title">Peluang UPSELLING</h3><span class="engine-badge up">Naik Kelas / Upgrade</span></div>
        ${upsellCards || `<p style="font-size:13px;color:var(--text-muted);">Produk ini merupakan tier unggulan di kelasnya. Fokuskan pada Cross-Selling produk pelengkap.</p>`}
      </div>
      <div class="engine-panel cross-panel">
        <div class="engine-head"><h3 class="engine-title">Rekomendasi CROSS-SELLING</h3><span class="engine-badge cross">Bundling Pelengkap</span></div>
        ${crossCards || `<p style="font-size:13px;color:var(--text-muted);">Belum ada produk cross-selling terpasang.</p>`}
      </div>
    </div>

    <div class="bundle-bar">
      <div class="bundle-summary">
        <small>Simulasi Paket Penawaran Customer (Main + Cross/Upsell)</small>
        <div class="bundle-total" id="bundleTotalVal">${formatRp(p.priceNow)}</div>
        <div class="bundle-items-txt" id="bundleItemsText">1 Produk: ${escapeHtml(p.name)}</div>
      </div>
      <button class="btn-green" id="copyWaBtn" onclick="copyBundleWa()">Salin Penawaran WA ke Customer</button>
    </div>`;

  const modal = document.getElementById('productModal');
  modal.classList.add('open');
  modal.setAttribute('aria-hidden', 'false');
  document.body.style.overflow = 'hidden';
}

function toggleBundle(id) {
  const idx = bundleIds.indexOf(id);
  const btns = document.querySelectorAll(`[data-bundle-btn="${id}"]`);
  if (idx === -1) {
    bundleIds.push(id);
    btns.forEach((b) => {
      b.classList.add('selected');
      b.textContent = '✓ Masuk Paket';
    });
  } else {
    bundleIds.splice(idx, 1);
    btns.forEach((b) => {
      b.classList.remove('selected');
      b.textContent = '+ Tambah ke Paket';
    });
  }
  updateBundleBar();
}

function updateBundleBar() {
  const items = bundleIds.map(getProductById).filter(Boolean);
  const total = items.reduce((s, i) => s + i.priceNow, 0);
  const orig = items.reduce((s, i) => s + i.priceOrig, 0);
  const saved = orig - total;
  const totalEl = document.getElementById('bundleTotalVal');
  const itemsEl = document.getElementById('bundleItemsText');
  if (totalEl) {
    totalEl.innerHTML = `${formatRp(total)} ${saved > 0 ? `<span style="font-size:13px;font-weight:600;color:#86EFAC;">(Total Hemat ${formatRp(saved)})</span>` : ''}`;
  }
  if (itemsEl) {
    itemsEl.textContent = `${items.length} Produk: ${items.map((i) => i.name).join(' + ')}`;
  }
}

function copyBundleWa() {
  const items = bundleIds.map(getProductById).filter(Boolean);
  const total = items.reduce((s, i) => s + i.priceNow, 0);
  const orig = items.reduce((s, i) => s + i.priceOrig, 0);
  const lines = [
    'Halo Kak, berikut rekomendasi paket produk KELS pilihan dari Informa Electronics Alam Sutera:',
    '',
    ...items.map(
      (it, i) =>
        `${i + 1}. *${it.name}* (SKU: ${it.sku}) — ${formatRp(it.priceNow)}${it.discount > 0 ? ` (normal ${formatRp(it.priceOrig)})` : ''}`
    ),
    '',
    `*Total Estimasi Paket: ${formatRp(total)}*${orig > total ? ` (Hemat ${formatRp(orig - total)}!)` : ''}`,
    'Sudah bergaransi resmi & bisa dicoba/dikonsultasikan langsung di toko kami. Kabari jika ingin saya siapkan unitnya ya Kak!',
  ].join('\n');

  const btn = document.getElementById('copyWaBtn');
  const showCopied = () => {
    if (btn) {
      btn.textContent = '✓ Skrip WA Tersalin!';
      setTimeout(() => {
        btn.textContent = 'Salin Penawaran WA ke Customer';
      }, 2200);
    }
    showToast('Skrip penawaran WhatsApp berhasil disalin!', 'success');
  };
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(lines).then(showCopied).catch(() => fallbackCopy(lines, showCopied));
  } else {
    fallbackCopy(lines, showCopied);
  }
}

function fallbackCopy(text, onDone) {
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.style.position = 'fixed';
  ta.style.opacity = '0';
  document.body.appendChild(ta);
  ta.select();
  try {
    document.execCommand('copy');
    onDone();
  } catch {
    showToast('Salin manual dari kotak detail.', 'error');
  }
  document.body.removeChild(ta);
}

function closeProductModal() {
  const modal = document.getElementById('productModal');
  modal.classList.remove('open');
  modal.setAttribute('aria-hidden', 'true');
  document.body.style.overflow = '';
}

// ================= ADMIN AUTH & DASHBOARD =================

function updateAdminButton() {
  const btn = document.getElementById('openAdminBtn');
  if (!btn) return;
  if (currentUser && isAdminUser) {
    btn.textContent = 'Admin Dashboard';
    btn.className = 'btn-admin-active';
  } else {
    btn.textContent = 'Admin Dashboard';
    btn.className = 'btn-admin-btn';
  }
}

function openAdminModal() {
  const modal = document.getElementById('adminModal');
  modal.classList.add('open');
  modal.setAttribute('aria-hidden', 'false');
  document.body.style.overflow = 'hidden';
  if (isAdminUser) {
    refreshAdminMetaAndList();
  }
  renderAdminModal();
}

function closeAdminModal() {
  const modal = document.getElementById('adminModal');
  modal.classList.remove('open');
  modal.setAttribute('aria-hidden', 'true');
  document.body.style.overflow = '';
}

async function refreshAdminMetaAndList() {
  if (!isAdminUser) return;
  try {
    const [meta, admins] = await Promise.all([getMigrationMeta(), listAdmins()]);
    migrationMeta = meta;
    adminUsersList = admins || [];
    renderAdminModal();
  } catch (err) {
    console.error(err);
  }
}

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
    editingProductId = null;
    pendingDeleteId = null;
    showToast('Berhasil keluar dari sesi admin.', 'info');
  } catch (err) {
    showToast(`Gagal keluar: ${err.message || err}`, 'error');
  }
}

function renderAdminModal() {
  const body = document.getElementById('adminModalBody');
  if (!body) return;

  if (!authReady) {
    body.innerHTML = `<div class="empty-state"><p>Memeriksa sesi autentikasi...</p></div>`;
    return;
  }

  if (!currentUser) {
    body.innerHTML = `
      <div class="admin-auth-card">
        <div class="admin-auth-badge">OTENTIKASI ADMINISTRATOR TERPUSAT</div>
        <h2 style="font-size:26px;color:var(--navy);margin-bottom:10px;">Masuk dengan Akun Google Administrator</h2>
        <p style="color:var(--text-muted);font-size:14px;max-width:520px;margin:0 auto 22px;">
          Halaman katalog publik hanya mengizinkan akses baca. Untuk menambah, mengedit, menghapus produk, atau memigrasikan 120 produk KELS ke Cloud Firestore, silakan masuk dengan akun Google administrator yang terotorisasi.
        </p>
        <button type="button" class="btn-navy" onclick="handleGoogleLogin()" style="padding:13px 26px;font-size:14.5px;">
          Masuk dengan Google (Administrator)
        </button>
        <p style="font-size:12px;color:var(--text-muted);margin-top:16px;">
          Admin utama terdaftar: <strong>${escapeHtml(BOOTSTRAPPED_ADMIN_EMAIL)}</strong>
        </p>
      </div>`;
    return;
  }

  if (!isAdminUser) {
    body.innerHTML = `
      <div class="admin-auth-card">
        <div class="admin-auth-badge" style="background:#FEE2E2;color:var(--red);">AKSES DITOLAK • READ-ONLY</div>
        <h2 style="font-size:24px;color:var(--navy);margin-bottom:10px;">Akun Anda Tidak Memiliki Izin Administrator</h2>
        <p style="color:var(--text-muted);font-size:14px;max-width:540px;margin:0 auto 18px;">
          Anda login sebagai <strong>${escapeHtml(currentUser.email || currentUser.uid)}</strong>. Sesuai Firestore Security Rules, hanya administrator terverifikasi yang dapat mengubah atau memigrasikan data katalog produk.
        </p>
        <div style="display:flex;gap:10px;justify-content:center;flex-wrap:wrap;">
          <button type="button" class="btn-navy" onclick="handleLogout()">Keluar &amp; Ganti Akun</button>
          <button type="button" class="btn-green" onclick="closeAdminModal()">Kembali ke Katalog</button>
        </div>
      </div>`;
    return;
  }

  const totalDb = ALL_FIRESTORE_PRODUCTS.length;
  const activeCount = ALL_FIRESTORE_PRODUCTS.filter((p) => p.isActive !== false).length;
  const inactiveCount = totalDb - activeCount;

  const headerHtml = `
    <div class="admin-header-bar">
      <div>
        <div style="font-size:12px;font-weight:700;color:var(--gold);text-transform:uppercase;">Administrator Terverifikasi</div>
        <div style="font-size:16px;font-weight:800;color:var(--navy);">${escapeHtml(currentUser.displayName || 'Admin')} (${escapeHtml(currentUser.email)})</div>
      </div>
      <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
        <button type="button" class="btn-green" onclick="openProductEditor('__new__')">+ Tambah Produk</button>
        <button type="button" class="btn-mini" onclick="handleLogout()">Keluar</button>
      </div>
    </div>

    <div class="admin-stats-grid">
      <div class="admin-stat-card"><span>Total di Firestore</span><strong>${totalDb} Produk</strong></div>
      <div class="admin-stat-card"><span>Status Aktif (Publik)</span><strong style="color:var(--green);">${activeCount} Produk</strong></div>
      <div class="admin-stat-card"><span>Status Nonaktif</span><strong style="color:var(--red);">${inactiveCount} Produk</strong></div>
      <div class="admin-stat-card"><span>Dataset Sumber Migrasi</span><strong>${LEGACY_RAW_PRODUCTS.length} Produk</strong></div>
    </div>

    ${
      totalDb < LEGACY_RAW_PRODUCTS.length
        ? `<div class="migration-alert">
            <div>
              <strong>Migrasi Belum Lengkap (${totalDb}/${LEGACY_RAW_PRODUCTS.length} Produk di Firestore)</strong>
              <p style="font-size:13px;margin-top:2px;">Klik tombol di samping untuk memigrasikan seluruh 120 produk KELS ke Cloud Firestore dan memverifikasi kelengkapannya.</p>
            </div>
            <button type="button" class="btn-navy" onclick="runFullMigration()">Migrasi 120 Produk Sekarang</button>
          </div>`
        : ''
    }

    <div class="admin-tabs">
      <button type="button" class="pill-tab ${adminTab === 'products' ? 'active' : ''}" onclick="switchAdminTab('products')">Kelola Produk (${totalDb})</button>
      <button type="button" class="pill-tab ${adminTab === 'migration' ? 'active' : ''}" onclick="switchAdminTab('migration')">Migrasi &amp; Verifikasi 120 Produk</button>
      <button type="button" class="pill-tab ${adminTab === 'admins' ? 'active' : ''}" onclick="switchAdminTab('admins')">Kelola Administrator</button>
    </div>`;

  let contentHtml = '';
  if (editingProductId !== null) {
    contentHtml = renderProductEditorForm();
  } else if (adminTab === 'products') {
    contentHtml = renderAdminProductsTab();
  } else if (adminTab === 'migration') {
    contentHtml = renderAdminMigrationTab();
  } else if (adminTab === 'admins') {
    contentHtml = renderAdminUsersTab();
  }

  const deleteConfirmHtml = pendingDeleteId
    ? `<div class="confirm-overlay">
        <div class="confirm-box">
          <h3 style="color:var(--navy);margin-bottom:8px;">Konfirmasi Hapus Produk</h3>
          <p style="font-size:13.5px;color:var(--text-muted);margin-bottom:16px;">
            Apakah Anda yakin ingin menghapus produk <strong>${escapeHtml(getAnyProductById(pendingDeleteId)?.name || pendingDeleteId)}</strong> secara permanen dari Firestore? Tindakan ini tidak dapat dibatalkan.
          </p>
          <div style="display:flex;gap:10px;justify-content:flex-end;">
            <button type="button" class="btn-mini" onclick="cancelDeleteProduct()">Batal</button>
            <button type="button" class="btn-danger" onclick="confirmDeleteProduct()">Ya, Hapus Produk</button>
          </div>
        </div>
      </div>`
    : '';

  body.innerHTML = headerHtml + contentHtml + deleteConfirmHtml;
}

function switchAdminTab(tab) {
  editingProductId = null;
  adminTab = tab;
  renderAdminModal();
}

function getFilteredAdminRows() {
  const q = adminSearch.trim().toLowerCase();
  return ALL_FIRESTORE_PRODUCTS.filter((p) => {
    if (adminFilterSection !== 'all' && p.section !== adminFilterSection) return false;
    if (adminFilterStatus === 'active' && !p.isActive) return false;
    if (adminFilterStatus === 'inactive' && p.isActive) return false;
    if (!q) return true;
    return `${p.id} ${p.sku} ${p.name} ${p.brand || ''} ${p.badge}`.toLowerCase().includes(q);
  });
}

function buildAdminProductsRowsHtml(rows) {
  if (rows.length === 0) {
    return `<tr><td colspan="5" style="text-align:center;padding:28px;color:var(--text-muted);">Tidak ada produk yang cocok atau Firestore belum dimigrasikan.</td></tr>`;
  }
  return rows
    .map(
      (p) => `
    <tr>
      <td>
        <div style="display:flex;align-items:center;gap:10px;">
          <img src="${escapeHtml(p.img || defaultImgUrl(p.sku))}" alt="" style="width:42px;height:42px;object-fit:contain;border-radius:8px;border:1px solid var(--border);background:#fff;" onerror="this.onerror=null;this.src='${makeFallbackSvg(p.name)}';" />
          <div>
            <div style="font-weight:700;color:var(--navy);font-size:13.5px;">${escapeHtml(p.name)}</div>
            <div style="font-size:11.5px;color:var(--text-muted);">ID: ${escapeHtml(p.id)} &bull; ${escapeHtml(p.brand || 'KELS')}</div>
          </div>
        </div>
      </td>
      <td>
        <div style="font-weight:700;font-size:12.5px;">${escapeHtml(p.sku)}</div>
        <div style="font-size:11.5px;color:var(--text-muted);">${escapeHtml(getSectionLabel(p.section))}</div>
      </td>
      <td>
        <div style="font-weight:800;color:var(--navy);font-size:13px;">${formatRp(p.priceNow)}</div>
        ${p.priceOrig > p.priceNow ? `<div style="font-size:11px;color:#94A3B8;text-decoration:line-through;">${formatRp(p.priceOrig)}</div>` : ''}
      </td>
      <td>
        <button type="button" class="status-pill ${p.isActive ? 'active' : 'inactive'}" onclick="handleToggleActive('${escapeHtml(p.id)}', ${!p.isActive})">
          ${p.isActive ? 'Aktif' : 'Nonaktif'}
        </button>
      </td>
      <td style="text-align:right;white-space:nowrap;">
        <button type="button" class="btn-mini" onclick="openProductEditor('${escapeHtml(p.id)}')">Edit</button>
        <button type="button" class="btn-mini btn-mini-danger" onclick="askDeleteProduct('${escapeHtml(p.id)}')">Hapus</button>
      </td>
    </tr>`
    )
    .join('');
}

function renderAdminProductsTab() {
  const rows = getFilteredAdminRows();

  return `
    <div class="admin-toolbar">
      <input type="text" class="search-input" style="flex:1;min-width:220px;" placeholder="Cari SKU, nama, atau ID produk..." value="${escapeHtml(adminSearch)}" oninput="setAdminSearch(this.value)" />
      <select class="sort-select" onchange="setAdminFilterSection(this.value)">
        <option value="all" ${adminFilterSection === 'all' ? 'selected' : ''}>Semua Kategori</option>
        ${SECTIONS.map((s) => `<option value="${s.id}" ${adminFilterSection === s.id ? 'selected' : ''}>${escapeHtml(s.label)}</option>`).join('')}
      </select>
      <select class="sort-select" onchange="setAdminFilterStatus(this.value)">
        <option value="all" ${adminFilterStatus === 'all' ? 'selected' : ''}>Semua Status</option>
        <option value="active" ${adminFilterStatus === 'active' ? 'selected' : ''}>Aktif</option>
        <option value="inactive" ${adminFilterStatus === 'inactive' ? 'selected' : ''}>Nonaktif</option>
      </select>
    </div>

    <div class="admin-table-wrap">
      <table class="admin-table">
        <thead>
          <tr>
            <th>Produk</th>
            <th>SKU &amp; Kategori</th>
            <th>Harga</th>
            <th>Status</th>
            <th style="text-align:right;">Aksi</th>
          </tr>
        </thead>
        <tbody id="adminProductsTbody">
          ${buildAdminProductsRowsHtml(rows)}
        </tbody>
      </table>
    </div>`;
}

function getSectionLabel(sectionId) {
  const s = SECTIONS.find((sec) => sec.id === sectionId);
  return s ? s.label : sectionId;
}

function renderProductEditorForm() {
  const isNew = editingProductId === '__new__';
  const existing = isNew ? null : getAnyProductById(editingProductId);

  const p = existing || {
    id: '',
    sku: '',
    name: '',
    section: 'pijat',
    badge: '',
    brand: 'KELS',
    priceOrig: '',
    priceNow: '',
    img: '',
    colorLabel: 'Putih',
    colors: [{ name: 'Putih', hex: '#F8FAFC', sku: '' }],
    tags: [],
    desc: '',
    specs: { Garansi: '12 Bulan' },
    advantages: [''],
    salesPitch: '',
    upsell: [],
    crossIds: [],
    isActive: true,
    sortOrder: ALL_FIRESTORE_PRODUCTS.length + 1,
  };

  const colorsText = (p.colors || []).map((c) => `${c.name} | ${c.hex} | ${c.sku}`).join('\n');
  const specsText = Object.entries(p.specs || {})
    .map(([k, v]) => `${k}: ${v}`)
    .join('\n');
  const advText = (p.advantages || []).join('\n');
  const tagsText = (p.tags || []).join(', ');
  const upsellText = (p.upsell || []).map((u) => `${u.targetId} | ${u.reason} | ${u.script}`).join('\n');
  const crossText = (p.crossIds || []).join(', ');

  return `
    <div class="editor-panel">
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:16px;flex-wrap:wrap;gap:10px;">
        <h3 style="font-size:22px;color:var(--navy);">${isNew ? 'Tambah Produk KELS Baru' : `Edit Produk: ${escapeHtml(p.name)}`}</h3>
        <button type="button" class="btn-mini" onclick="cancelProductEditor()">&#8592; Kembali ke Daftar</button>
      </div>

      <form id="productEditorForm" onsubmit="submitProductEditor(event)">
        <div class="admin-form-grid">
          <div class="form-field">
            <label>ID Dokumen Produk *</label>
            <input type="text" id="fId" value="${escapeHtml(p.id)}" ${isNew ? '' : 'readonly'} placeholder="cth: alice-2" required />
            <small>Huruf, angka, atau tanda hubung (-). Otomatis dipakai untuk relasi upsell/cross-sell.</small>
          </div>
          <div class="form-field">
            <label>SKU Utama *</label>
            <input type="text" id="fSku" value="${escapeHtml(p.sku)}" placeholder="cth: 10547981" required />
          </div>
          <div class="form-field">
            <label>Nama Produk *</label>
            <input type="text" id="fName" value="${escapeHtml(p.name)}" placeholder="cth: Kels Alice 2.0 Kursi Pijat" required />
          </div>
          <div class="form-field">
            <label>Kategori (Section) *</label>
            <select id="fSection">
              ${SECTIONS.map((s) => `<option value="${s.id}" ${p.section === s.id ? 'selected' : ''}>${escapeHtml(s.label)}</option>`).join('')}
            </select>
          </div>
          <div class="form-field">
            <label>Badge / Sub-Kategori *</label>
            <input type="text" id="fBadge" value="${escapeHtml(p.badge)}" placeholder="cth: Flagship & AI" required />
          </div>
          <div class="form-field">
            <label>Brand *</label>
            <input type="text" id="fBrand" value="${escapeHtml(p.brand || 'KELS')}" required />
          </div>
          <div class="form-field">
            <label>Harga Normal (Rp) *</label>
            <input type="number" id="fPriceOrig" min="1" value="${escapeHtml(p.priceOrig)}" required />
          </div>
          <div class="form-field">
            <label>Harga Promo (Rp) *</label>
            <input type="number" id="fPriceNow" min="1" value="${escapeHtml(p.priceNow)}" required />
          </div>
          <div class="form-field">
            <label>URL Gambar Produk</label>
            <input type="url" id="fImg" value="${escapeHtml(p.img)}" placeholder="Kosongkan untuk otomatis pakai CDN Ruparupa dari SKU" />
          </div>
          <div class="form-field">
            <label>Warna Utama *</label>
            <input type="text" id="fColorLabel" value="${escapeHtml(p.colorLabel)}" placeholder="cth: Biru Navy" required />
          </div>
          <div class="form-field">
            <label>Urutan Tampil (Sort Order)</label>
            <input type="number" id="fSortOrder" min="0" value="${escapeHtml(p.sortOrder ?? 0)}" />
          </div>
          <div class="form-field">
            <label>Status Publikasi</label>
            <select id="fIsActive">
              <option value="true" ${p.isActive !== false ? 'selected' : ''}>Aktif (Tampil di Katalog Publik)</option>
              <option value="false" ${p.isActive === false ? 'selected' : ''}>Nonaktif (Disembunyikan dari Publik)</option>
            </select>
          </div>
        </div>

        <div class="form-field" style="margin-top:12px;">
          <label>Deskripsi Produk *</label>
          <textarea id="fDesc" rows="2" required>${escapeHtml(p.desc)}</textarea>
        </div>

        <div class="admin-form-grid" style="margin-top:12px;">
          <div class="form-field">
            <label>Selling Points / FAB (1 poin per baris)</label>
            <textarea id="fAdvantages" rows="4">${escapeHtml(advText)}</textarea>
          </div>
          <div class="form-field">
            <label>Varian Warna (Format per baris: Nama | Hex | SKU)</label>
            <textarea id="fColors" rows="4" placeholder="Biru Navy | #1B2E4B | 10547981">${escapeHtml(colorsText)}</textarea>
          </div>
          <div class="form-field">
            <label>Spesifikasi Teknis (Format per baris: Kunci: Nilai)</label>
            <textarea id="fSpecs" rows="4" placeholder="Daya: 120 Watt&#10;Garansi: 24 Bulan">${escapeHtml(specsText)}</textarea>
          </div>
          <div class="form-field">
            <label>Rekomendasi Upselling (Format per baris: targetId | alasan | skrip)</label>
            <textarea id="fUpsell" rows="4" placeholder="kenzo-2 | Alasan upgrade... | Kalimat penawaran...">${escapeHtml(upsellText)}</textarea>
          </div>
        </div>

        <div class="admin-form-grid" style="margin-top:12px;">
          <div class="form-field">
            <label>Tags Fitur Kartu (pisahkan dengan koma, maks 10)</label>
            <input type="text" id="fTags" value="${escapeHtml(tagsText)}" placeholder="AI Health Detection, Zero Gravity 166°" />
          </div>
          <div class="form-field">
            <label>ID Produk Cross-Selling (pisahkan dengan koma)</label>
            <input type="text" id="fCrossIds" value="${escapeHtml(crossText)}" placeholder="denora-purifier, cosvo-disp" />
          </div>
        </div>

        <div class="form-field" style="margin-top:12px;">
          <label>Kalimat Pembuka Sales (Sales Pitch)</label>
          <textarea id="fSalesPitch" rows="2">${escapeHtml(p.salesPitch)}</textarea>
        </div>

        <div style="display:flex;justify-content:flex-end;gap:10px;margin-top:18px;">
          <button type="button" class="btn-mini" onclick="cancelProductEditor()">Batal</button>
          <button type="submit" class="btn-green" id="saveProductBtn">${isNew ? 'Simpan Produk Baru' : 'Simpan Perubahan'}</button>
        </div>
      </form>
    </div>`;
}

function renderAdminMigrationTab() {
  const metaText = migrationMeta
    ? `Terakhir diverifikasi: ${migrationMeta.totalProducts} produk (Status: ${migrationMeta.status})`
    : 'Belum ada catatan verifikasi migrasi di Firestore.';

  const reportHtml = migrationReport
    ? `<div class="migration-report ${migrationReport.verified ? 'ok' : 'warn'}">
        <strong>Hasil Verifikasi Langsung Server Firestore:</strong>
        <ul style="margin-top:8px;padding-left:18px;font-size:13px;">
          <li>Total Dataset Sumber (Statis): <strong>${migrationReport.totalLegacy} produk</strong></li>
          <li>Total Dokumen di Cloud Firestore: <strong>${migrationReport.totalInFirestore} produk</strong></li>
          <li>ID Produk Hilang: <strong>${migrationReport.missingIds.length}</strong> ${migrationReport.missingIds.length ? `(${escapeHtml(migrationReport.missingIds.slice(0, 10).join(', '))})` : ''}</li>
          <li>Ketidakcocokan SKU: <strong>${migrationReport.mismatchedSkus.length}</strong></li>
          <li>Status Verifikasi: <strong>${migrationReport.verified ? 'TERVERIFIKASI LENGKAP (120/120)' : 'BELUM LENGKAP'}</strong></li>
        </ul>
      </div>`
    : '';

  return `
    <div class="editor-panel">
      <h3 style="font-size:21px;color:var(--navy);margin-bottom:8px;">Migrasi &amp; Verifikasi 120 Produk KELS ke Cloud Firestore</h3>
      <p style="font-size:13.5px;color:var(--text-muted);margin-bottom:14px;">
        Proses ini memigrasikan seluruh 120 produk KELS dari dataset sumber (<code>legacy-products-data.js</code>) ke koleksi <code>/products</code> di Cloud Firestore tanpa menghilangkan data apa pun, lalu memverifikasi seluruh ID dan SKU secara langsung dari server Firestore.
      </p>
      <p style="font-size:12.5px;color:var(--navy);font-weight:700;margin-bottom:16px;">${escapeHtml(metaText)}</p>

      <div id="migrationProgressMsg" style="font-size:13px;font-weight:700;color:var(--gold);margin-bottom:12px;"></div>

      <div style="display:flex;gap:12px;flex-wrap:wrap;margin-bottom:18px;">
        <button type="button" class="btn-navy" id="btnRunMigration" onclick="runFullMigration()">Migrasi &amp; Verifikasi 120 Produk ke Firestore</button>
        <button type="button" class="btn-green" id="btnVerifyOnly" onclick="runVerifyOnly()">Verifikasi Kelengkapan Data Firestore</button>
      </div>

      ${reportHtml}
    </div>`;
}

function renderAdminUsersTab() {
  return `
    <div class="editor-panel">
      <h3 style="font-size:21px;color:var(--navy);margin-bottom:8px;">Daftar Administrator Terotorisasi</h3>
      <p style="font-size:13px;color:var(--text-muted);margin-bottom:16px;">
        Hanya akun Google terverifikasi yang terdaftar di bawah ini yang dapat melakukan tambah, edit, hapus, atau migrasi produk di Cloud Firestore.
      </p>

      <div class="admin-table-wrap" style="margin-bottom:18px;">
        <table class="admin-table">
          <thead>
            <tr>
              <th>Nama</th>
              <th>Email</th>
              <th>UID</th>
              <th style="text-align:right;">Aksi</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td><strong>Admin Utama (Bootstrapped)</strong></td>
              <td>${escapeHtml(BOOTSTRAPPED_ADMIN_EMAIL)}</td>
              <td><code>Rule-level verified email</code></td>
              <td style="text-align:right;"><span class="status-pill active">Permanen</span></td>
            </tr>
            ${adminUsersList
              .map(
                (a) => `
              <tr>
                <td><strong>${escapeHtml(a.displayName)}</strong></td>
                <td>${escapeHtml(a.email)}</td>
                <td><code>${escapeHtml(a.uid)}</code></td>
                <td style="text-align:right;">
                  ${
                    a.uid === currentUser?.uid
                      ? `<span class="status-pill active">Anda</span>`
                      : `<button type="button" class="btn-mini btn-mini-danger" onclick="handleRemoveAdmin('${escapeHtml(a.uid)}')">Hapus</button>`
                  }
                </td>
              </tr>`
              )
              .join('')}
          </tbody>
        </table>
      </div>

      <form onsubmit="handleAddAdminSubmit(event)" style="border-top:1px solid var(--border);padding-top:16px;">
        <h4 style="font-size:15px;color:var(--navy);margin-bottom:10px;">Tambah Administrator Baru</h4>
        <div class="admin-form-grid">
          <div class="form-field">
            <label>Firebase Auth UID *</label>
            <input type="text" id="newAdminUid" placeholder="UID pengguna Google" required />
          </div>
          <div class="form-field">
            <label>Email Google *</label>
            <input type="email" id="newAdminEmail" placeholder="nama@gmail.com" required />
          </div>
          <div class="form-field">
            <label>Nama Tampilan *</label>
            <input type="text" id="newAdminName" placeholder="Nama lengkap admin" required />
          </div>
        </div>
        <div style="margin-top:12px;">
          <button type="submit" class="btn-navy">+ Tambah Admin</button>
        </div>
      </form>
    </div>`;
}

// Admin Action Handlers
function refreshAdminTableBody() {
  const tbody = document.getElementById('adminProductsTbody');
  if (tbody) {
    tbody.innerHTML = buildAdminProductsRowsHtml(getFilteredAdminRows());
  } else {
    renderAdminModal();
  }
}
function setAdminSearch(val) {
  adminSearch = val;
  refreshAdminTableBody();
}
function setAdminFilterSection(val) {
  adminFilterSection = val;
  refreshAdminTableBody();
}
function setAdminFilterStatus(val) {
  adminFilterStatus = val;
  refreshAdminTableBody();
}
function openProductEditor(id) {
  editingProductId = id;
  renderAdminModal();
}
function cancelProductEditor() {
  editingProductId = null;
  renderAdminModal();
}

async function submitProductEditor(e) {
  e.preventDefault();
  const isNew = editingProductId === '__new__';
  const idVal = document.getElementById('fId').value.trim();
  const skuVal = document.getElementById('fSku').value.trim();
  const nameVal = document.getElementById('fName').value.trim();
  const sectionVal = document.getElementById('fSection').value;
  const badgeVal = document.getElementById('fBadge').value.trim();
  const brandVal = document.getElementById('fBrand').value.trim();
  const priceOrigVal = Number(document.getElementById('fPriceOrig').value);
  const priceNowVal = Number(document.getElementById('fPriceNow').value);
  const imgVal = document.getElementById('fImg').value.trim();
  const colorLabelVal = document.getElementById('fColorLabel').value.trim();
  const sortOrderVal = Number(document.getElementById('fSortOrder').value) || 0;
  const isActiveVal = document.getElementById('fIsActive').value === 'true';
  const descVal = document.getElementById('fDesc').value.trim();
  const salesPitchVal = document.getElementById('fSalesPitch').value.trim();

  const advantages = document
    .getElementById('fAdvantages')
    .value.split('\n')
    .map((s) => s.trim())
    .filter(Boolean);

  const colors = document
    .getElementById('fColors')
    .value.split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const [cName, hex, cSku] = line.split('|').map((s) => s.trim());
      return {
        name: cName || colorLabelVal || 'Standar',
        hex: hex || '#112233',
        sku: cSku || skuVal,
      };
    });

  const specs = {};
  document
    .getElementById('fSpecs')
    .value.split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .forEach((line) => {
      const idx = line.indexOf(':');
      if (idx > 0) {
        const k = line.slice(0, idx).trim();
        const v = line.slice(idx + 1).trim();
        if (k && v) specs[k] = v;
      }
    });

  const upsell = document
    .getElementById('fUpsell')
    .value.split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const [targetId, reason, script] = line.split('|').map((s) => s.trim());
      return { targetId, reason, script };
    })
    .filter((u) => u.targetId);

  const tags = document
    .getElementById('fTags')
    .value.split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  const crossIds = document
    .getElementById('fCrossIds')
    .value.split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  const btn = document.getElementById('saveProductBtn');
  if (btn) {
    btn.disabled = true;
    btn.textContent = 'Menyimpan...';
  }

  try {
    await saveProduct(
      idVal,
      {
        sku: skuVal,
        name: nameVal,
        section: sectionVal,
        category: getSectionLabel(sectionVal),
        badge: badgeVal,
        brand: brandVal,
        priceOrig: priceOrigVal,
        priceNow: priceNowVal,
        img: imgVal,
        colorLabel: colorLabelVal,
        colors,
        tags,
        desc: descVal,
        specs,
        advantages,
        salesPitch: salesPitchVal,
        upsell,
        crossIds,
        isActive: isActiveVal,
        sortOrder: sortOrderVal,
      },
      isNew
    );
    editingProductId = null;
    showToast(isNew ? 'Produk baru berhasil ditambahkan ke Firestore!' : 'Perubahan produk berhasil disimpan!', 'success');
    renderAdminModal();
  } catch (err) {
    showToast(`Gagal menyimpan produk: ${err.message || err}`, 'error');
    if (btn) {
      btn.disabled = false;
      btn.textContent = isNew ? 'Simpan Produk Baru' : 'Simpan Perubahan';
    }
  }
}

async function handleToggleActive(productId, nextState) {
  try {
    await toggleProductActive(productId, nextState);
    showToast(`Status produk diubah menjadi ${nextState ? 'Aktif' : 'Nonaktif'}.`, 'success');
  } catch (err) {
    showToast(`Gagal mengubah status: ${err.message || err}`, 'error');
  }
}

function askDeleteProduct(productId) {
  pendingDeleteId = productId;
  renderAdminModal();
}

function cancelDeleteProduct() {
  pendingDeleteId = null;
  renderAdminModal();
}

async function confirmDeleteProduct() {
  if (!pendingDeleteId) return;
  const targetId = pendingDeleteId;
  pendingDeleteId = null;
  try {
    await deleteProduct(targetId);
    showToast('Produk berhasil dihapus dari Firestore.', 'success');
    renderAdminModal();
  } catch (err) {
    showToast(`Gagal menghapus produk: ${err.message || err}`, 'error');
    renderAdminModal();
  }
}

async function runFullMigration() {
  const btn = document.getElementById('btnRunMigration');
  const msgEl = document.getElementById('migrationProgressMsg');
  if (btn) btn.disabled = true;
  if (msgEl) msgEl.textContent = 'Memulai migrasi 120 produk ke Cloud Firestore...';

  try {
    const report = await migrateAllLegacyProducts((done, total) => {
      if (msgEl) msgEl.textContent = `Mengirim batch produk ke Firestore: ${done} / ${total}...`;
    });
    migrationReport = report;
    migrationMeta = await getMigrationMeta();
    adminTab = 'migration';
    renderAdminModal();
    if (report.verified) {
      showToast(`Migrasi sukses & terverifikasi: ${report.totalInFirestore}/${report.totalLegacy} produk di Firestore!`, 'success');
    } else {
      showToast('Migrasi selesai namun ada selisih data. Periksa hasil verifikasi.', 'error');
    }
  } catch (err) {
    showToast(`Migrasi gagal: ${err.message || err}`, 'error');
    if (msgEl) msgEl.textContent = `Gagal: ${err.message || err}`;
    if (btn) btn.disabled = false;
  }
}

async function runVerifyOnly() {
  try {
    migrationReport = await verifyMigrationStatus();
    renderAdminModal();
    showToast(
      migrationReport.verified
        ? `Terverifikasi: seluruh ${migrationReport.totalLegacy} produk ada di Firestore!`
        : `Ditemukan ${migrationReport.missingIds.length} produk belum termigrasi.`,
      migrationReport.verified ? 'success' : 'info'
    );
  } catch (err) {
    showToast(`Verifikasi gagal: ${err.message || err}`, 'error');
  }
}

async function handleAddAdminSubmit(e) {
  e.preventDefault();
  const uid = document.getElementById('newAdminUid').value.trim();
  const email = document.getElementById('newAdminEmail').value.trim();
  const displayName = document.getElementById('newAdminName').value.trim();
  try {
    await addAdminUser({ uid, email, displayName });
    showToast('Administrator baru berhasil ditambahkan.', 'success');
    await refreshAdminMetaAndList();
  } catch (err) {
    showToast(`Gagal menambah admin: ${err.message || err}`, 'error');
  }
}

async function handleRemoveAdmin(uid) {
  try {
    await removeAdminUser(uid);
    showToast('Administrator dihapus.', 'info');
    await refreshAdminMetaAndList();
  } catch (err) {
    showToast(`Gagal menghapus admin: ${err.message || err}`, 'error');
  }
}

// Deep-link handling from QR Floor scans (?cat=..., ?sku=..., ?product=...)
let qrDeepLinkHandled = false;
function applyQrDeepLink() {
  if (qrDeepLinkHandled || PRODUCTS.length === 0) return;
  const params = new URLSearchParams(window.location.search);
  const catParam = params.get('cat');
  const productParam = params.get('product');
  const skuParam = params.get('sku');

  if (!catParam && !productParam && !skuParam) {
    qrDeepLinkHandled = true;
    return;
  }

  if (catParam && SECTIONS.some((s) => s.id === catParam)) {
    activeCategory = catParam;
    renderCategoryTabs();
    renderCatalog();
  }

  let matchedProduct = null;
  if (productParam) {
    matchedProduct = PRODUCTS.find((p) => p.id === productParam) || null;
  } else if (skuParam) {
    const targetSku = skuParam.trim().toLowerCase();
    matchedProduct =
      PRODUCTS.find(
        (p) =>
          String(p.sku || '').trim().toLowerCase() === targetSku ||
          (p.colors || []).some((c) => String(c.sku || '').trim().toLowerCase() === targetSku)
      ) || null;
    if (matchedProduct && Array.isArray(matchedProduct.colors)) {
      const colorIdx = matchedProduct.colors.findIndex(
        (c) => String(c.sku || '').trim().toLowerCase() === targetSku
      );
      if (colorIdx >= 0) selectedColors[matchedProduct.id] = colorIdx;
    }
  }

  qrDeepLinkHandled = true;
  if (matchedProduct) {
    openProductModal(matchedProduct.id);
  }
}

// Subscribe to Firestore catalog according to current auth role
function attachProductsSubscription() {
  if (unsubscribeProducts) {
    unsubscribeProducts();
    unsubscribeProducts = null;
  }
  catalogLoading = true;
  catalogError = null;
  renderCatalog();

  unsubscribeProducts = subscribeCatalogProducts({
    isAdminUser,
    onData: (items) => {
      catalogLoading = false;
      catalogError = null;
      ALL_FIRESTORE_PRODUCTS = items;
      PRODUCTS = items.filter((p) => p.isActive !== false);
      hydrateCrossSell(PRODUCTS);
      updateHeaderCounts();
      renderCategoryTabs();
      renderCatalog();
      applyQrDeepLink();
      if (document.getElementById('adminModal')?.classList.contains('open')) {
        renderAdminModal();
      }
    },
    onError: (err) => {
      catalogLoading = false;
      catalogError = err.message || 'Gagal membaca data Firestore.';
      renderCatalog();
    },
  });
}

// Auth Lifecycle Gate
subscribeAuth(async (user) => {
  currentUser = user;
  isAdminUser = user ? await checkIsAdmin(user) : false;
  authReady = true;
  updateAdminButton();
  attachProductsSubscription();
  if (isAdminUser && document.getElementById('adminModal')?.classList.contains('open')) {
    refreshAdminMetaAndList();
  } else if (document.getElementById('adminModal')?.classList.contains('open')) {
    renderAdminModal();
  }
});

// Event Listeners
document.getElementById('categoryTabs')?.addEventListener('click', (e) => {
  const btn = e.target.closest('.pill-tab');
  if (!btn) return;
  activeCategory = btn.dataset.cat;
  renderCategoryTabs();
  renderCatalog();
});

document.getElementById('searchInput')?.addEventListener('input', (e) => {
  searchQuery = e.target.value;
  renderCatalog();
});

document.getElementById('sortSelect')?.addEventListener('change', (e) => {
  sortBy = e.target.value;
  renderCatalog();
});

document.getElementById('modalCloseBtn')?.addEventListener('click', closeProductModal);
document.getElementById('productModal')?.addEventListener('click', (e) => {
  if (e.target.id === 'productModal') closeProductModal();
});

document.getElementById('adminModalCloseBtn')?.addEventListener('click', closeAdminModal);
document.getElementById('adminModal')?.addEventListener('click', (e) => {
  if (e.target.id === 'adminModal') closeAdminModal();
});

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    closeProductModal();
    closeAdminModal();
  }
});

// Expose handlers used by inline template onclick attributes
Object.assign(window, {
  selectColor,
  openProductModal,
  toggleBundle,
  copyBundleWa,
  openAdminModal,
  closeAdminModal,
  handleGoogleLogin,
  handleLogout,
  switchAdminTab,
  setAdminSearch,
  setAdminFilterSection,
  setAdminFilterStatus,
  openProductEditor,
  cancelProductEditor,
  submitProductEditor,
  handleToggleActive,
  askDeleteProduct,
  cancelDeleteProduct,
  confirmDeleteProduct,
  runFullMigration,
  runVerifyOnly,
  handleAddAdminSubmit,
  handleRemoveAdmin,
});
