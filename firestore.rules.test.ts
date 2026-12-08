import assert from 'node:assert/strict';

/**
 * Security Rules Test Suite for KELS Product Knowledge (Dirty Dozen Verification)
 * Intended for execution with @firebase/rules-unit-testing against Firestore Emulator.
 */
export const DIRTY_DOZEN_CASES = [
  {
    id: 'DD-01',
    name: 'Unauthenticated visitor cannot create product',
    auth: null,
    op: 'create',
    path: 'products/test-prod-1',
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 'DD-02',
    name: 'Non-admin signed-in user cannot write product',
    auth: { uid: 'user-123', email: 'visitor@example.com', email_verified: true },
    op: 'update',
    path: 'products/alice-2',
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 'DD-03',
    name: 'Unverified admin email spoof is rejected',
    auth: { uid: 'spoof-1', email: 'sabdowidhi@gmail.com', email_verified: false },
    op: 'create',
    path: 'products/spoof-prod',
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 'DD-04',
    name: 'Visitor cannot get or list inactive product',
    auth: null,
    op: 'get',
    path: 'products/inactive-prod',
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 'DD-05',
    name: 'Admin cannot inject shadow/ghost field on product create',
    auth: { uid: 'admin-1', email: 'sabdowidhi@gmail.com', email_verified: true },
    op: 'create',
    path: 'products/shadow-prod',
    payloadOverride: { ghostField: 'hack' },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 'DD-06',
    name: 'Invalid product document ID fails path hardening',
    auth: { uid: 'admin-1', email: 'sabdowidhi@gmail.com', email_verified: true },
    op: 'create',
    path: 'products/invalid$id!',
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 'DD-07',
    name: 'Client-forged createdAt timestamp fails temporal integrity',
    auth: { uid: 'admin-1', email: 'sabdowidhi@gmail.com', email_verified: true },
    op: 'create',
    path: 'products/forged-time',
    payloadOverride: { createdAt: new Date('2020-01-01T00:00:00Z') },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 'DD-08',
    name: 'Mutating createdAt on update fails immortal field check',
    auth: { uid: 'admin-1', email: 'sabdowidhi@gmail.com', email_verified: true },
    op: 'update',
    path: 'products/alice-2',
    payloadOverride: { createdAt: new Date('2021-01-01T00:00:00Z') },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 'DD-09',
    name: 'Spoofing updatedBy UID fails identity integrity',
    auth: { uid: 'admin-1', email: 'sabdowidhi@gmail.com', email_verified: true },
    op: 'create',
    path: 'products/spoof-uid',
    payloadOverride: { updatedBy: 'someone-else' },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 'DD-10',
    name: 'Invalid section enum or negative price fails value validation',
    auth: { uid: 'admin-1', email: 'sabdowidhi@gmail.com', email_verified: true },
    op: 'create',
    path: 'products/bad-enum',
    payloadOverride: { section: 'unknown-cat', priceNow: -100 },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 'DD-11',
    name: 'Non-admin user cannot self-assign admin role',
    auth: { uid: 'attacker-1', email: 'attacker@example.com', email_verified: true },
    op: 'create',
    path: 'admins/attacker-1',
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 'DD-12',
    name: 'Non-admin user cannot read another admin PII document',
    auth: { uid: 'user-123', email: 'visitor@example.com', email_verified: true },
    op: 'get',
    path: 'admins/admin-1',
    expected: 'PERMISSION_DENIED',
  },
];

assert.equal(DIRTY_DOZEN_CASES.length, 12);
