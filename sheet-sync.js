// Opsional: isi permanen di sini agar otomatis aktif di semua browser/perangkat
const DEFAULT_WEBAPP_URL = ""; // Contoh: "https://script.google.com/macros/s/AKfycb.../exec"
const DEFAULT_SHEET_URL = "";  // Contoh: "https://docs.google.com/spreadsheets/d/1ABC.../edit"

const LS_KEY_API = "kels_gsheet_webapp_url";
const LS_KEY_VIEW = "kels_gsheet_view_url";
const LS_KEY_AUTO = "kels_gsheet_autosync";
const LS_KEY_LAST = "kels_gsheet_last_sync";

let hasBaseline = false;
let lastFingerprint = "";
let autoSyncTimer = null;

export function getSheetConfig() {
  return {
    webAppUrl: localStorage.getItem(LS_KEY_API) || DEFAULT_WEBAPP_URL,
    sheetViewUrl: localStorage.getItem(LS_KEY_VIEW) || DEFAULT_SHEET_URL,
    autoSync: localStorage.getItem(LS_KEY_AUTO) !== "false",
    lastSyncAt: localStorage.getItem(LS_KEY_LAST) || "",
  };
}

function buildRowsForSheet(products, getSectionLabel) {
  const headers = [
    "ID Dokumen", "StockCode (SKU)", "Nama Produk", "Kategori", "Brand",
    "Status", "Harga Normal", "Harga Promo", "Diskon (%)", "Varian Warna",
    "URL Gambar", "Tags Fitur", "Deskripsi", "Spesifikasi",
    "Keunggulan (FAB)", "Skrip Sales Pitch", "Upselling & Skrip", "Cross-Selling IDs", "Waktu Sync"
  ];
  const nowStr = new Date().toLocaleString("id-ID");
  const rows = products.map((p) => {
    const specsStr = Object.entries(p.specs || {}).map(([k, v]) => `${k}: ${v}`).join(" | ");
    const colorsStr = (p.colors || []).map((c) => `${c.name} (${c.sku})`).join("; ");
    const upsellStr = (p.upsell || []).map((u) => `[${u.targetId}] ${u.reason}${u.script ? ` -> "${u.script}"` : ""}`).join(" || ");
    return [
      p.id || "",
      String(p.sku || ""),
      p.name || "",
      p.category || getSectionLabel(p.section || ""),
      p.brand || "KELS",
      p.isActive !== false ? "Aktif" : "Nonaktif",
      Number(p.priceOrig) || 0,
      Number(p.priceNow) || 0,
      Number(p.discount) || 0,
      colorsStr,
      p.img || "",
      (p.tags || []).join(", "),
      p.desc || "",
      specsStr,
      (p.advantages || []).join(" | "),
      p.salesPitch || "",
      upsellStr,
      (p.crossIds || []).join(", "),
      nowStr
    ];
  });
  return { headers, rows };
}

export async function pushCatalogToSheet(products, getSectionLabel) {
  const cfg = getSheetConfig();
  if (!cfg.webAppUrl || !cfg.webAppUrl.startsWith("https://script.google.com/")) {
    throw new Error("Web App URL Google Apps Script belum diisi.");
  }
  const { headers, rows } = buildRowsForSheet(products, getSectionLabel);
  const res = await fetch(cfg.webAppUrl, {
    method: "POST",
    body: JSON.stringify({ action: "sync_monitor", sheetName: "Monitor_Katalog", headers, rows }),
  });
  const data = await res.json();
  if (!data.ok) throw new Error(data.error || "Gagal sinkronisasi ke Google Sheets.");
  const ts = new Date().toLocaleString("id-ID");
  localStorage.setItem(LS_KEY_LAST, ts);
  return { syncedCount: data.syncedCount, updatedAt: ts };
}

export function triggerAutoSheetSync(products, getSectionLabel) {
  const fp = products
    .map((p) => `${p.id}:${p.sku}:${p.name}:${p.priceNow}:${p.isActive}:${p.img}:${(p.upsell || []).length}:${(p.crossIds || []).length}`)
    .join("|");

  if (!hasBaseline) {
    lastFingerprint = fp;
    hasBaseline = true;
    return;
  }
  if (fp === lastFingerprint) return;
  lastFingerprint = fp;

  const cfg = getSheetConfig();
  if (!cfg.autoSync || !cfg.webAppUrl.startsWith("https://script.google.com/")) return;

  clearTimeout(autoSyncTimer);
  autoSyncTimer = setTimeout(() => {
    pushCatalogToSheet(products, getSectionLabel).catch((err) => console.warn("Auto-sync sheet:", err));
  }, 1500);
}

export function renderSheetSyncSection(container, { products, getSectionLabel, escapeHtml, showToast, onPullToImport }) {
  const cfg = getSheetConfig();

  container.innerHTML = `
    <div class="card" style="margin-bottom:16px;">
      <div class="card-header">
        <div>
          <h2 class="card-title">Koneksi &amp; Pemantauan Google Sheets</h2>
          <p class="card-sub">Pantau seluruh katalog Firestore (termasuk harga, foto, &amp; skrip Upsell/Cross-Sell) di tab <strong>Monitor_Katalog</strong> Google Sheets, atau tarik SKU baru dari <strong>Sheet1</strong>.</p>
        </div>
        ${cfg.sheetViewUrl ? `<a href="${escapeHtml(cfg.sheetViewUrl)}" target="_blank" rel="noopener" class="btn btn-green btn-sm">Buka Google Sheets &#8599;</a>` : ""}
      </div>

      <div class="form-grid-2" style="margin-bottom:14px;">
        <div class="field">
          <label class="field-label" for="gsWebAppUrl">Web App URL Google Apps Script *</label>
          <input type="url" class="input mono" id="gsWebAppUrl" value="${escapeHtml(cfg.webAppUrl)}" placeholder="https://script.google.com/macros/s/.../exec" />
          <span class="field-hint">Didapat dari menu Deploy &rarr; Web app di Google Sheets Anda.</span>
        </div>
        <div class="field">
          <label class="field-label" for="gsSheetViewUrl">Link Google Sheets Anda (Opsional)</label>
          <input type="url" class="input mono" id="gsSheetViewUrl" value="${escapeHtml(cfg.sheetViewUrl)}" placeholder="https://docs.google.com/spreadsheets/d/..." />
          <span class="field-hint">Untuk memunculkan tombol shortcut "Buka Google Sheets" di dashboard.</span>
        </div>
      </div>

      <div class="alert-banner info" style="margin-bottom:16px;">
        <label style="display:flex; align-items:center; gap:10px; cursor:pointer; font-weight:600;">
          <input type="checkbox" id="gsAutoSyncCb" ${cfg.autoSync ? "checked" : ""} style="width:16px; height:16px;" />
          <span>Auto-Sync: Otomatis kirim update ke Google Sheets setiap kali ada Simpan / Edit / Hapus / Import di Dashboard</span>
        </label>
        <span style="font-size:12px;">Sync terakhir: <strong id="gsLastSyncTxt">${escapeHtml(cfg.lastSyncAt || "Belum pernah")}</strong></span>
      </div>

      <div style="display:flex; gap:10px; flex-wrap:wrap;">
        <button type="button" class="btn btn-primary" id="gsSaveCfgBtn">Simpan Pengaturan Link</button>
        <button type="button" class="btn btn-green" id="gsPushAllBtn">Kirim Semua (${products.length} Produk) ke Spreadsheet Sekarang</button>
        <button type="button" class="btn btn-outline" id="gsPullSheet1Btn">Tarik SKU dari Sheet1 ke Bulk Import</button>
      </div>
    </div>`;

  const saveCfg = () => {
    const api = document.getElementById("gsWebAppUrl")?.value.trim() || "";
    const view = document.getElementById("gsSheetViewUrl")?.value.trim() || "";
    const auto = Boolean(document.getElementById("gsAutoSyncCb")?.checked);
    localStorage.setItem(LS_KEY_API, api);
    localStorage.setItem(LS_KEY_VIEW, view);
    localStorage.setItem(LS_KEY_AUTO, auto ? "true" : "false");
    return { api, view, auto };
  };

  document.getElementById("gsSaveCfgBtn")?.addEventListener("click", () => {
    saveCfg();
    showToast("Pengaturan link Google Sheets disimpan.", "success");
    renderSheetSyncSection(container, { products, getSectionLabel, escapeHtml, showToast, onPullToImport });
  });

  document.getElementById("gsPushAllBtn")?.addEventListener("click", async () => {
    saveCfg();
    const btn = document.getElementById("gsPushAllBtn");
    if (btn) btn.disabled = true;
    try {
      const res = await pushCatalogToSheet(products, getSectionLabel);
      const txt = document.getElementById("gsLastSyncTxt");
      if (txt) txt.textContent = res.updatedAt;
      showToast(`Berhasil mengirim ${res.syncedCount} produk ke tab Monitor_Katalog Google Sheets!`, "success");
    } catch (err) {
      showToast(`Gagal sync: ${err.message}`, "error");
    } finally {
      if (btn) btn.disabled = false;
    }
  });

  document.getElementById("gsPullSheet1Btn")?.addEventListener("click", async () => {
    const { api } = saveCfg();
    if (!api.startsWith("https://script.google.com/")) {
      showToast("Isi Web App URL Apps Script terlebih dahulu.", "warn");
      return;
    }
    const btn = document.getElementById("gsPullSheet1Btn");
    if (btn) btn.disabled = true;
    try {
      const res = await fetch(api);
      const data = await res.json();
      if (!data.ok || !Array.isArray(data.products)) throw new Error(data.error || "Format data tidak sesuai.");
      const normalized = data.products.map((r) => ({
        ...r,
        sku: r.sku || r.StockCode || "",
        name: r.name || r["Product Name"] || "",
      }));
      showToast(`Berhasil menarik ${normalized.length} baris dari Sheet1 ke preview Bulk Import.`, "info");
      onPullToImport(normalized);
    } catch (err) {
      showToast(`Gagal menarik Sheet1: ${err.message}`, "error");
      if (btn) btn.disabled = false;
    }
  });
}
