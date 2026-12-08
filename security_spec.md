# Security Specification — KELS Product Knowledge Firestore Rules

## 1. Data Invariants
1. **Default Deny**: Every unspecified Firestore path is denied for both read and write.
2. **Public Read Isolation**: Unauthenticated visitors and non-admin signed-in users may only read (`get` / `list`) documents in `/products/{productId}` where `isActive == true`. Inactive products (`isActive == false`) are strictly restricted to verified admins.
3. **Admin-Only Write**: No regular authenticated user (`isSignedIn()` without admin status) can create, update, or delete any document in `/products`, `/admins`, or `/catalog_meta`.
4. **Email Verification Mandatory**: All admin checks require `request.auth.token.email_verified == true` to prevent email-spoofing attacks.
5. **Schema & Bounds Integrity**: Every product write enforces strict allowlisted keys (`hasAll` + `hasOnly`), type checks, string `.size()` limits, bounded arrays, valid section enums, immutable `createdAt`, and server-enforced `request.time` timestamps.
6. **PII Isolation**: `/admins/{adminUid}` contains email addresses and is readable only by the matching `adminUid` or another verified admin.

## 2. The "Dirty Dozen" Payloads (Expected: PERMISSION_DENIED)

1. **Unauthenticated Product Create**: Anonymous visitor tries `setDoc('/products/test-1', validProduct)` -> `PERMISSION_DENIED`.
2. **Non-Admin Signed-In User Write**: Signed-in Google user (`other@gmail.com`, `email_verified: true`) tries to create/update/delete `/products/alice-2` -> `PERMISSION_DENIED`.
3. **Unverified Admin Email Spoof**: User with `email: 'sabdowidhi@gmail.com'` and `email_verified: false` tries to write `/products/alice-2` -> `PERMISSION_DENIED`.
4. **Public Listing of Inactive Products**: Visitor queries `collection('products')` without `where('isActive', '==', true)` while inactive products exist (or tries `getDoc` on an inactive product) -> `PERMISSION_DENIED`.
5. **Shadow / Ghost Field Injection**: Admin tries to create a product with an extra ghost field `{ isFeaturedHack: true }` -> `PERMISSION_DENIED`.
6. **Invalid Path ID Poisoning**: Admin tries to create `/products/bad$id/..` or a 200-char document ID -> `PERMISSION_DENIED`.
7. **Timestamp Forgery on Create**: Admin passes a client-forged `createdAt` instead of `serverTimestamp()` -> `PERMISSION_DENIED`.
8. **Immutable Field Mutation (`createdAt` Tampering)**: Admin updates a product while altering `createdAt` -> `PERMISSION_DENIED`.
9. **Identity Spoofing (`updatedBy` Mismatch)**: Admin sets `updatedBy` to another UID instead of `request.auth.uid` -> `PERMISSION_DENIED`.
10. **Invalid Enum / Value Poisoning**: Admin sets `section: "elektronik-lain"` or `priceNow: -500` or 2KB `sku` -> `PERMISSION_DENIED`.
11. **Self-Privilege Escalation on `/admins`**: Non-admin signed-in user tries to write `/admins/{theirUid}` with `role: "admin"` -> `PERMISSION_DENIED`.
12. **PII Scraping on `/admins`**: Non-admin signed-in user tries to `list` or `get` another user's `/admins/{otherUid}` document -> `PERMISSION_DENIED`.
