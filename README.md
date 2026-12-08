# KELS Product Knowledge & Training Guide

Aplikasi katalog produk **KELS** (Informa Electronics Alam Sutera) yang terhubung ke **Firebase Cloud Firestore** dan siap dipublikasikan secara **100% statis & gratis melalui GitHub Pages** (tanpa server Node.js/Express, tanpa Google Cloud Run, dan tanpa Cloud Billing).

---

## Halaman Utama (Static URL)

- **`index.html`** — Katalog Publik (pencarian SKU/nama, filter kategori, harga normal/promo, FAB, Training Guide, Upselling & Cross-Selling).
- **`admin.html`** — Dashboard Administrator (Login Google, overview metrik, manajemen produk, tambah/edit produk, bulk import Excel/CSV, manajemen foto, migrasi, dan pengaturan admin).
- **`qr.html`** — Generator & Poster Cetak QR Code Floor untuk tim sales.

---

## Arsitektur Static Website (Tanpa Express Backend)

Seluruh fitur yang sebelumnya bergantung pada Express kini berjalan langsung di browser:
- **QR Code Generator** diproses 100% di browser menggunakan modul statis `./vendor/qrcode.esm.js` (mendukung preview SVG, unduh PNG 1024px, unduh SVG, serta unduh poster siap cetak).
- **Bulk Import Excel/CSV** berjalan langsung di browser menggunakan library statis `./vendor/xlsx.full.min.js` (SheetJS).
- **Konfigurasi Firebase** dimuat secara relatif (`./firebase-applet-config.json`) sehingga kompatibel dengan subpath repository GitHub Pages (`/Kels-Product-Knowledge-and-Training-Guide/`).
- **Catatan tentang `server.js`**: File `server.js` tetap dipertahankan hanya untuk kebutuhan pengujian lokal opsional dan **tidak lagi diperlukan** untuk deployment di GitHub Pages.

---

## Cara Publikasi ke GitHub Pages

1. Push seluruh file ke branch `main` repository GitHub **`Kels-Product-Knowledge-and-Training-Guide`**.
2. Buka **Settings → Pages** di repository GitHub:
   - Pada bagian **Build and deployment → Source**, pilih **GitHub Actions** (workflow `.github/workflows/deploy-pages.yml` akan menyalin file statis otomatis tanpa `server.js` maupun `node_modules`).
   - Alternatifnya, pilih **Deploy from a branch** → branch `main` / `/ (root)`.
3. **Penting untuk Login Admin (`admin.html`)**:
   - Buka **Firebase Console → Authentication → Settings → Authorized domains**.
   - Tambahkan domain GitHub Pages Anda (misalnya `sabdowidhi-cloud.github.io`) agar popup Login Google untuk Administrator dapat berjalan di GitHub Pages.
4. Setelah aktif, website dapat diakses di:
   `https://<username>.github.io/Kels-Product-Knowledge-and-Training-Guide/`
