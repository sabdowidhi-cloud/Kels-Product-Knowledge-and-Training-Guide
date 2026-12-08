import { initializeApp } from 'https://www.gstatic.com/firebasejs/11.4.0/firebase-app.js';
import {
  getAuth,
  GoogleAuthProvider,
  onAuthStateChanged,
  signInWithPopup,
  signOut,
} from 'https://www.gstatic.com/firebasejs/11.4.0/firebase-auth.js';
import {
  getFirestore,
  collection,
  doc,
  getDoc,
  getDocFromServer,
  getDocs,
  getDocsFromServer,
  setDoc,
  updateDoc,
  deleteDoc,
  query,
  where,
  limit,
  onSnapshot,
  writeBatch,
  serverTimestamp,
} from 'https://www.gstatic.com/firebasejs/11.4.0/firebase-firestore.js';
import { SECTIONS, LEGACY_RAW_PRODUCTS } from './legacy-products-data.js';

export const BOOTSTRAPPED_ADMIN_EMAIL = 'sabdowidhi@gmail.com';

export const OperationType = Object.freeze({
  CREATE: 'create',
  UPDATE: 'update',
  DELETE: 'delete',
  LIST: 'list',
  GET: 'get',
  WRITE: 'write',
});

const cfg = await fetch(new URL('./firebase-applet-config.json', import.meta.url)).then((r) => {
  if (!r.ok) throw new Error('Gagal memuat konfigurasi Firebase');
  return r.json();
});

const app = initializeApp(cfg);
export const auth = getAuth(app);
export const db = getFirestore(app, cfg.firestoreDatabaseId);
export const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({ prompt: 'select_account' });

export function handleFirestoreError(error, operationType, path) {
  const user = auth.currentUser;
  const errInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: user?.uid || null,
      email: user?.email || null,
      emailVerified: user?.emailVerified ?? null,
      isAnonymous: user?.isAnonymous ?? null,
      tenantId: user?.tenantId || null,
      providerInfo: (user?.providerData || []).map((p) => ({
        providerId: p.providerId,
        email: p.email,
      })),
    },
    operationType,
    path,
  };
  console.error('Firestore Error:', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

async function testConnection() {
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Please check your Firebase configuration.');
    }
  }
}

testConnection();

export const defaultImgUrl = (sku) =>
  `https://cdn.ruparupa.io/fit-in/400x400/filters:format(webp)/filters:quality(90)/ruparupa-com/image/upload/Products/${String(sku).trim()}_1.jpg`;

export function getSectionLabel(sectionId) {
  const found = SECTIONS.find((s) => s.id === sectionId);
  return found ? found.label : sectionId;
}

export function buildLegacyProductObject(rawTuple, sortOrder) {
  const [
    id,
    section,
    badge,
    sku,
    name,
    colorLabel,
    colorsArr,
    priceOrig,
    priceNow,
    tags,
    desc,
    specs,
    advantages,
    salesPitch,
    upsellRaw,
    crossIds,
  ] = rawTuple;

  const pOrig = Number(priceOrig) || 0;
  const pNow = Number(priceNow) || 0;
  const discount = pOrig > pNow ? Math.round(((pOrig - pNow) / pOrig) * 100) : 0;
  const colors = (colorsArr || []).map(([cName, hex, cSku]) => ({
    name: String(cName || colorLabel || 'Standar').slice(0, 60),
    hex: String(hex || '#112233').slice(0, 20),
    sku: String(cSku || sku).slice(0, 40),
  }));

  return {
    id: String(id),
    sku: String(sku).slice(0, 40),
    name: String(name).slice(0, 150),
    section: String(section).slice(0, 30),
    category: getSectionLabel(section).slice(0, 80),
    badge: String(badge || getSectionLabel(section)).slice(0, 60),
    brand: 'KELS',
    priceOrig: pOrig,
    priceNow: pNow,
    discount,
    img: defaultImgUrl(sku).slice(0, 500),
    colorLabel: String(colorLabel || colors[0]?.name || 'Standar').slice(0, 60),
    colors: colors.length > 0 ? colors.slice(0, 15) : [{ name: 'Standar', hex: '#112233', sku: String(sku) }],
    tags: (tags || []).map((t) => String(t).slice(0, 60)).slice(0, 10),
    desc: String(desc || '-').slice(0, 1000),
    specs: specs && typeof specs === 'object' ? specs : {},
    advantages: (advantages || []).map((a) => String(a).slice(0, 300)).slice(0, 15),
    salesPitch: String(salesPitch || '').slice(0, 600),
    upsell: (upsellRaw || [])
      .map((u) => ({
        targetId: String(u.id || u.targetId || '').slice(0, 128),
        reason: String(u.why || u.reason || '-').slice(0, 400),
        script: String(u.say || u.script || '-').slice(0, 400),
      }))
      .filter((u) => u.targetId)
      .slice(0, 10),
    crossIds: (crossIds || []).map((cid) => String(cid).slice(0, 128)).filter(Boolean).slice(0, 10),
    isActive: true,
    sortOrder: Number.isFinite(sortOrder) ? sortOrder : 999,
  };
}

export function sanitizeProductPayload(input, uid) {
  const sku = String(input.sku || '').trim().slice(0, 40);
  const name = String(input.name || '').trim().slice(0, 150);
  const section = String(input.section || 'pijat').trim().slice(0, 30);
  const validSections = ['pijat', 'rumah', 'oven', 'rice', 'minuman', 'blender'];
  const safeSection = validSections.includes(section) ? section : 'pijat';
  const category = String(input.category || getSectionLabel(safeSection)).trim().slice(0, 80);
  const badge = String(input.badge || category).trim().slice(0, 60);
  const brand = String(input.brand || 'KELS').trim().slice(0, 60) || 'KELS';
  const priceOrig = Math.max(1, Math.min(1000000000, Math.round(Number(input.priceOrig) || 0)));
  const priceNow = Math.max(1, Math.min(1000000000, Math.round(Number(input.priceNow) || priceOrig)));
  const discount = priceOrig > priceNow ? Math.round(((priceOrig - priceNow) / priceOrig) * 100) : 0;
  const rawImg = input.img === undefined || input.img === null ? defaultImgUrl(sku) : String(input.img).trim();
  const img = rawImg.slice(0, 500);
  const colorLabel = String(input.colorLabel || 'Standar').trim().slice(0, 60) || 'Standar';

  let colors = Array.isArray(input.colors) ? input.colors : [];
  colors = colors
    .map((c) => ({
      name: String(c?.name || '').trim().slice(0, 60),
      hex: String(c?.hex || '#112233').trim().slice(0, 20),
      sku: String(c?.sku || sku).trim().slice(0, 40),
    }))
    .filter((c) => c.name && c.sku)
    .slice(0, 15);
  if (colors.length === 0) {
    colors = [{ name: colorLabel, hex: '#112233', sku: sku || '00000000' }];
  }

  const tags = (Array.isArray(input.tags) ? input.tags : [])
    .map((t) => String(t).trim().slice(0, 60))
    .filter(Boolean)
    .slice(0, 10);

  const desc = (String(input.desc || '').trim() || name).slice(0, 1000);

  const specsObj = {};
  if (input.specs && typeof input.specs === 'object') {
    Object.entries(input.specs)
      .slice(0, 20)
      .forEach(([k, v]) => {
        const cleanK = String(k).trim().slice(0, 50);
        const cleanV = String(v).trim().slice(0, 120);
        if (cleanK && cleanV) specsObj[cleanK] = cleanV;
      });
  }

  const advantages = (Array.isArray(input.advantages) ? input.advantages : [])
    .map((a) => String(a).trim().slice(0, 300))
    .filter(Boolean)
    .slice(0, 15);

  const salesPitch = String(input.salesPitch || '').trim().slice(0, 600);

  const upsell = (Array.isArray(input.upsell) ? input.upsell : [])
    .map((u) => ({
      targetId: String(u?.targetId || '').trim().slice(0, 128),
      reason: String(u?.reason || '').trim().slice(0, 400) || 'Rekomendasi upgrade fitur lebih lengkap.',
      script: String(u?.script || '').trim().slice(0, 400) || 'Boleh pertimbangkan seri upgrade ini untuk fitur yang lebih maksimal.',
    }))
    .filter((u) => u.targetId)
    .slice(0, 10);

  const crossIds = (Array.isArray(input.crossIds) ? input.crossIds : [])
    .map((c) => String(c).trim().slice(0, 128))
    .filter(Boolean)
    .slice(0, 10);

  const isActive = Boolean(input.isActive);
  const sortOrder = Math.max(0, Math.min(100000, Math.round(Number(input.sortOrder) || 0)));

  return {
    sku,
    name,
    section: safeSection,
    category,
    badge,
    brand,
    priceOrig,
    priceNow,
    discount,
    img,
    colorLabel,
    colors,
    tags,
    desc,
    specs: specsObj,
    advantages,
    salesPitch,
    upsell,
    crossIds,
    isActive,
    sortOrder,
    updatedBy: uid,
  };
}

export async function signInAdminWithGoogle() {
  return signInWithPopup(auth, googleProvider);
}

export async function signOutAdmin() {
  return signOut(auth);
}

export function subscribeAuth(callback) {
  return onAuthStateChanged(auth, callback);
}

export async function checkIsAdmin(user) {
  if (!user || !user.emailVerified) return false;
  if (user.email && user.email.toLowerCase() === BOOTSTRAPPED_ADMIN_EMAIL.toLowerCase()) {
    return true;
  }
  const path = `admins/${user.uid}`;
  try {
    const snap = await getDoc(doc(db, 'admins', user.uid));
    return snap.exists() && snap.data()?.role === 'admin';
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, path);
  }
}

export function subscribeCatalogProducts({ isAdminUser, onData, onError }) {
  const colRef = collection(db, 'products');
  const q = isAdminUser
    ? query(colRef, limit(500))
    : query(colRef, where('isActive', '==', true), limit(500));

  return onSnapshot(
    q,
    (snapshot) => {
      const items = snapshot.docs.map((d) => ({
        id: d.id,
        ...d.data(),
      }));
      items.sort((a, b) => (a.sortOrder ?? 9999) - (b.sortOrder ?? 9999));
      onData(items);
    },
    (error) => {
      try {
        handleFirestoreError(error, OperationType.LIST, 'products');
      } catch (wrapped) {
        if (onError) onError(wrapped);
      }
    }
  );
}

export async function saveProduct(productId, inputData, isNew) {
  const user = auth.currentUser;
  if (!user) throw new Error('Anda harus login sebagai administrator.');
  const cleanId = String(productId || '').trim();
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(cleanId)) {
    throw new Error('ID Produk hanya boleh berisi huruf, angka, tanda hubung (-), atau garis bawah (_).');
  }

  const sanitized = sanitizeProductPayload(inputData, user.uid);
  if (!sanitized.sku || !sanitized.name) {
    throw new Error('SKU dan Nama Produk wajib diisi.');
  }

  const docRef = doc(db, 'products', cleanId);
  const path = `products/${cleanId}`;

  try {
    if (isNew) {
      await setDoc(docRef, {
        ...sanitized,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else {
      await updateDoc(docRef, {
        ...sanitized,
        updatedAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(error, isNew ? OperationType.CREATE : OperationType.UPDATE, path);
  }
}

export async function toggleProductActive(productId, nextIsActive) {
  const user = auth.currentUser;
  if (!user) throw new Error('Anda harus login sebagai administrator.');
  const path = `products/${productId}`;
  try {
    await updateDoc(doc(db, 'products', productId), {
      isActive: Boolean(nextIsActive),
      updatedAt: serverTimestamp(),
      updatedBy: user.uid,
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function deleteProduct(productId) {
  const user = auth.currentUser;
  if (!user) throw new Error('Anda harus login sebagai administrator.');
  const path = `products/${productId}`;
  try {
    await deleteDoc(doc(db, 'products', productId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function updateProductImage(productId, nextImgUrl) {
  const user = auth.currentUser;
  if (!user) throw new Error('Anda harus login sebagai administrator.');
  const cleanId = String(productId || '').trim();
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(cleanId)) {
    throw new Error('ID produk tidak valid.');
  }
  const cleanImg = String(nextImgUrl || '').trim().slice(0, 500);
  const path = `products/${cleanId}`;
  try {
    await updateDoc(doc(db, 'products', cleanId), {
      img: cleanImg,
      updatedAt: serverTimestamp(),
      updatedBy: user.uid,
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function bulkImportProducts(items, { overwriteExisting = false, onProgress } = {}) {
  const user = auth.currentUser;
  if (!user) throw new Error('Anda harus login sebagai administrator.');

  let existingIds = new Set();
  try {
    const existingSnap = await getDocs(query(collection(db, 'products'), limit(500)));
    existingIds = new Set(existingSnap.docs.map((d) => d.id));
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, 'products');
  }

  const toWrite = items.filter((item) => overwriteExisting || !existingIds.has(item.id));
  const CHUNK_SIZE = 60;
  let createdCount = 0;
  let updatedCount = 0;
  let skippedCount = items.length - toWrite.length;

  for (let i = 0; i < toWrite.length; i += CHUNK_SIZE) {
    const chunk = toWrite.slice(i, i + CHUNK_SIZE);
    const batch = writeBatch(db);

    chunk.forEach((item) => {
      const { id, ...fields } = item;
      const sanitized = sanitizeProductPayload(fields, user.uid);
      const docRef = doc(db, 'products', id);

      if (existingIds.has(id)) {
        batch.update(docRef, {
          ...sanitized,
          updatedAt: serverTimestamp(),
        });
        updatedCount++;
      } else {
        batch.set(docRef, {
          ...sanitized,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        createdCount++;
      }
    });

    try {
      await batch.commit();
      if (onProgress) onProgress(Math.min(i + chunk.length, toWrite.length), toWrite.length);
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, 'products');
    }
  }

  return { createdCount, updatedCount, skippedCount };
}

export async function verifyMigrationStatus() {
  const path = 'products';
  try {
    const snap = await getDocsFromServer(query(collection(db, 'products'), limit(500)));
    const existingMap = new Map();
    snap.docs.forEach((d) => {
      existingMap.set(d.id, d.data());
    });

    const missingIds = [];
    const mismatchedSkus = [];

    LEGACY_RAW_PRODUCTS.forEach((raw) => {
      const id = String(raw[0]);
      const sku = String(raw[3]);
      const docData = existingMap.get(id);
      if (!docData) {
        missingIds.push(id);
      } else if (String(docData.sku) !== sku) {
        mismatchedSkus.push({ id, expected: sku, actual: docData.sku });
      }
    });

    return {
      totalLegacy: LEGACY_RAW_PRODUCTS.length,
      totalInFirestore: snap.size,
      missingIds,
      mismatchedSkus,
      verified: missingIds.length === 0 && mismatchedSkus.length === 0 && snap.size >= LEGACY_RAW_PRODUCTS.length,
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function migrateAllLegacyProducts(onProgress) {
  const user = auth.currentUser;
  if (!user) throw new Error('Anda harus login sebagai administrator.');

  let existingIds = new Set();
  try {
    const existingSnap = await getDocs(query(collection(db, 'products'), limit(500)));
    existingIds = new Set(existingSnap.docs.map((d) => d.id));
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, 'products');
  }

  const total = LEGACY_RAW_PRODUCTS.length;
  const CHUNK_SIZE = 60;
  let processed = 0;

  for (let i = 0; i < total; i += CHUNK_SIZE) {
    const chunk = LEGACY_RAW_PRODUCTS.slice(i, i + CHUNK_SIZE);
    const batch = writeBatch(db);

    chunk.forEach((rawTuple, offset) => {
      const sortOrder = i + offset;
      const item = buildLegacyProductObject(rawTuple, sortOrder);
      const { id, ...fields } = item;
      const sanitized = sanitizeProductPayload(fields, user.uid);
      const docRef = doc(db, 'products', id);

      if (existingIds.has(id)) {
        batch.update(docRef, {
          ...sanitized,
          updatedAt: serverTimestamp(),
        });
      } else {
        batch.set(docRef, {
          ...sanitized,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }
    });

    try {
      await batch.commit();
      processed += chunk.length;
      if (onProgress) onProgress(processed, total);
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, 'products');
    }
  }

  const verification = await verifyMigrationStatus();

  try {
    await setDoc(doc(db, 'catalog_meta', 'migration'), {
      status: verification.verified ? 'verified' : 'pending',
      totalProducts: verification.totalInFirestore,
      verifiedBy: user.uid,
      verifiedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, 'catalog_meta/migration');
  }

  return verification;
}

export async function getMigrationMeta() {
  const path = 'catalog_meta/migration';
  try {
    const snap = await getDoc(doc(db, 'catalog_meta', 'migration'));
    return snap.exists() ? snap.data() : null;
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, path);
  }
}

export async function listAdmins() {
  const path = 'admins';
  try {
    const snap = await getDocs(query(collection(db, 'admins'), limit(50)));
    return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function addAdminUser({ uid, email, displayName }) {
  const user = auth.currentUser;
  if (!user) throw new Error('Anda harus login sebagai administrator.');
  const cleanUid = String(uid || '').trim();
  const cleanEmail = String(email || '').trim().toLowerCase();
  const cleanName = String(displayName || '').trim();

  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(cleanUid)) {
    throw new Error('UID tidak valid.');
  }
  if (!cleanEmail || !cleanEmail.includes('@')) {
    throw new Error('Email Google tidak valid.');
  }
  if (!cleanName) {
    throw new Error('Nama administrator wajib diisi.');
  }

  const path = `admins/${cleanUid}`;
  try {
    await setDoc(doc(db, 'admins', cleanUid), {
      uid: cleanUid,
      email: cleanEmail.slice(0, 150),
      displayName: cleanName.slice(0, 120),
      role: 'admin',
      createdAt: serverTimestamp(),
      createdBy: user.uid,
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function removeAdminUser(uid) {
  const user = auth.currentUser;
  if (!user) throw new Error('Anda harus login sebagai administrator.');
  if (uid === user.uid) throw new Error('Tidak dapat menghapus akun Anda sendiri.');
  const path = `admins/${uid}`;
  try {
    await deleteDoc(doc(db, 'admins', uid));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}
