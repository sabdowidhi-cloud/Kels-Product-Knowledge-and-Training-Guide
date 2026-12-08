import express from 'express';
import path from 'path';
import { fileURLToPath } from 'url';
import QRCode from 'qrcode';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = Number(process.env.PORT) || 3000;

// Catatan: server.js hanya untuk pengembangan lokal opsional.
// Deployment GitHub Pages berjalan 100% statis tanpa Node.js/Express.
const PUBLIC_FILES = new Set([
  '/index.html',
  '/admin.html',
  '/qr.html',
  '/app-main.js',
  '/admin-app.js',
  '/firebase-service.js',
  '/legacy-products-data.js',
  '/firebase-applet-config.json',
  '/vendor/xlsx.full.min.js',
  '/vendor/qrcode.esm.js',
]);

app.get(['/admin', '/admin/'], (_req, res) => {
  res.sendFile(path.join(__dirname, 'admin.html'));
});

app.get(['/qr', '/qr/'], (_req, res) => {
  res.sendFile(path.join(__dirname, 'qr.html'));
});

app.get(Array.from(PUBLIC_FILES), (req, res) => {
  res.sendFile(path.join(__dirname, req.path.slice(1)));
});

app.get('/api/qr.svg', async (req, res) => {
  const target = String(req.query.url || '').trim();
  if (!target || target.length > 600) {
    return res.status(400).send('Invalid QR url parameter');
  }
  try {
    const svg = await QRCode.toString(target, {
      type: 'svg',
      errorCorrectionLevel: 'M',
      margin: 2,
      color: { dark: '#112233', light: '#FFFFFF' },
    });
    res.setHeader('Content-Type', 'image/svg+xml; charset=utf-8');
    res.setHeader('Cache-Control', 'public, max-age=300');
    if (req.query.download === '1') {
      res.setHeader('Content-Disposition', 'attachment; filename="qr-kels-floor.svg"');
    }
    return res.send(svg);
  } catch (err) {
    console.error('QR SVG generation error:', err);
    return res.status(500).send('Failed to generate QR SVG');
  }
});

app.get('/api/qr.png', async (req, res) => {
  const target = String(req.query.url || '').trim();
  if (!target || target.length > 600) {
    return res.status(400).send('Invalid QR url parameter');
  }
  const widthParam = Number(req.query.w);
  const width = Number.isFinite(widthParam) ? Math.min(2048, Math.max(200, Math.round(widthParam))) : 1024;
  try {
    const buf = await QRCode.toBuffer(target, {
      type: 'png',
      width,
      errorCorrectionLevel: 'M',
      margin: 2,
      color: { dark: '#112233', light: '#FFFFFF' },
    });
    res.setHeader('Content-Type', 'image/png');
    res.setHeader('Cache-Control', 'public, max-age=300');
    if (req.query.download === '1') {
      res.setHeader('Content-Disposition', 'attachment; filename="qr-kels-floor.png"');
    }
    return res.send(buf);
  } catch (err) {
    console.error('QR PNG generation error:', err);
    return res.status(500).send('Failed to generate QR PNG');
  }
});

app.use((_req, res) => {
  res.sendFile(path.join(__dirname, 'index.html'));
});

app.listen(PORT, '0.0.0.0', () => {
  console.log(`Server running at http://0.0.0.0:${PORT}`);
});
