import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const auth = fs.readFileSync(path.join(root, 'src/routes/auth.ts'), 'utf8');
const account = fs.readFileSync(path.join(root, 'src/routes/account.ts'), 'utf8');
const cal = fs.readFileSync(path.join(root, 'src/routes/cal-webhook.ts'), 'utf8');

assert.match(auth, /email_verification:/);
assert.match(auth, /password_reset:/);
assert.match(auth, /google_oauth:/);
assert.match(auth, /google_exchange:/);
assert.match(auth, /!verificationRow\.identifier\.startsWith\("password_reset:"\)/);
assert.match(auth, /await drizzleDB\.delete\(verification\)\.where\(eq\(verification\.id, resetTokenRowId\)\)/);
assert.match(account, /weightEntries:/);
assert.match(account, /pushTokenRegistrations:/);
assert.match(account, /emailVerification:/);
assert.match(account, /Verification values are credentials and are never exported/);
assert.match(account, /Device push tokens are credentials and are intentionally excluded/);
assert.match(cal, /CAL_WEBHOOK_SECRET/);
assert.match(cal, /x-cal-signature-256/);

console.log('Phase 2K-O source security checks passed');
