'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

function hashToken(token) { return crypto.createHash('sha256').update(token).digest(); }
function safeTokenMatch(token, storedHash) {
  if (typeof token !== 'string' || !/^[a-f0-9]{64}$/i.test(token) || typeof storedHash !== 'string') return false;
  const actual = hashToken(token);
  let expected;
  try { expected = Buffer.from(storedHash, 'hex'); } catch { return false; }
  return expected.length === actual.length && crypto.timingSafeEqual(actual, expected);
}

function normalizePhoneNumber(value) {
  if (typeof value !== 'string') throw new Error('Invalid international phone number.');
  let digits = value.trim().replace(/[^0-9]/g, '');
  if (digits.length === 10 && digits.startsWith('0')) digits = '233' + digits.slice(1);
  if (digits.length < 8 || digits.length > 15 || digits.startsWith('0')) throw new Error('Invalid international phone number.');
  return digits;
}

function createAccountService(options = {}) {
  const dataDir = path.resolve(options.dataDir || process.env.NEXABOT_DATA_DIR || process.env.NEXABOT_AUTH_DIR || '.nexabot-auth');
  const filePath = path.join(dataDir, 'accounts.json');
  let queue = Promise.resolve();

  async function readAccounts() {
    await fs.promises.mkdir(dataDir, { recursive: true });
    try {
      const parsed = JSON.parse(await fs.promises.readFile(filePath, 'utf8'));
      return Array.isArray(parsed.accounts) ? parsed.accounts : [];
    } catch (error) {
      if (error.code === 'ENOENT') return [];
      throw new Error('Local account store could not be read.');
    }
  }

  async function writeAccounts(accounts) {
    const temporaryPath = filePath + '.tmp';
    await fs.promises.writeFile(temporaryPath, JSON.stringify({ version: 1, accounts }, null, 2), { mode: 0o600 });
    await fs.promises.rename(temporaryPath, filePath);
  }

  async function withLock(work) {
    const next = queue.then(work, work);
    queue = next.catch(() => {});
    return next;
  }

  async function registerPendingAccount(phoneInput) {
    const phoneNumber = normalizePhoneNumber(phoneInput);
    return withLock(async () => {
      const accounts = await readAccounts();
      let account = accounts.find(item => item.phoneNumber === phoneNumber);
      let existing = Boolean(account);
      let accessToken = null;
      if (!account) {
        account = { id: crypto.randomUUID(), phoneNumber, status: 'pairing_pending', createdAt: new Date().toISOString() };
        accounts.push(account);
      }
      if (!account.tokenHash) {
        accessToken = crypto.randomBytes(32).toString('hex');
        account.tokenHash = hashToken(accessToken).toString('hex');
        account.tokenIssuedAt = new Date().toISOString();
        await writeAccounts(accounts);
      }
      const publicAccount = { id: account.id, phoneNumber: account.phoneNumber, status: account.status };
      return { success: true, existing, account: publicAccount, accessToken, requiresRecovery: existing && !accessToken };
    });
  }

  // Creates or retrieves a local session identity for a trusted server-side
  // integration. This method deliberately does not issue an access token.
  async function registerIntegrationAccount(phoneInput, accountId) {
    const phoneNumber = normalizePhoneNumber(phoneInput);
    if (typeof accountId !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(accountId)) {
      throw new Error('A valid integration account ID is required.');
    }
    return withLock(async () => {
      const accounts = await readAccounts();
      const byPhone = accounts.find(item => item.phoneNumber === phoneNumber);
      const byId = accounts.find(item => item.id === accountId);

      if (byPhone || byId) {
        // Never adopt a legacy or unrelated account merely because its phone
        // number or UUID matches. Idempotency is allowed only for the exact
        // account previously created by this integration.
        if (!byPhone || !byId || byPhone !== byId || byId.integration !== 'byteharbor') {
          throw new Error('Phone number or account ID is already assigned to a different NexaBot account.');
        }
        return { created: false, account: { id: byId.id, phoneNumber: byId.phoneNumber, status: byId.status } };
      }

      const account = {
        id: accountId,
        phoneNumber,
        status: 'pairing_pending',
        integration: 'byteharbor',
        createdAt: new Date().toISOString()
      };
      accounts.push(account);
      await writeAccounts(accounts);
      return { created: true, account: { id: account.id, phoneNumber: account.phoneNumber, status: account.status } };
    });
  }

  async function rotateAccountToken(accountId) {
    return withLock(async () => {
      const accounts = await readAccounts();
      const account = accounts.find(item => item.id === accountId);
      if (!account) throw new Error('Account not found.');
      const accessToken = crypto.randomBytes(32).toString('hex');
      account.tokenHash = hashToken(accessToken).toString('hex');
      account.tokenIssuedAt = new Date().toISOString();
      await writeAccounts(accounts);
      return { accessToken, account: { id: account.id, phoneNumber: account.phoneNumber, status: account.status } };
    });
  }

  async function getAccount(accountId) {
    if (typeof accountId !== 'string' || !accountId.trim()) return null;
    return (await readAccounts()).find(item => item.id === accountId) || null;
  }

  async function verifyAccountToken(accountId, token) {
    const account = await getAccount(accountId);
    return Boolean(account && safeTokenMatch(token, account.tokenHash));
  }

  async function getAccountForPhone(phoneInput) {
    const phoneNumber = normalizePhoneNumber(phoneInput);
    return (await readAccounts()).find(item => item.phoneNumber === phoneNumber) || null;
  }

  async function getAccountForUser(authUserId, accountId) {
    return getAccount(accountId);
  }

  async function getAccountsForUser() {
    return getAccounts();
  }

  async function getAccounts() {
    return readAccounts();
  }

  async function seedLegacyAccount(phoneInput, accountId) {
    const phoneNumber = normalizePhoneNumber(phoneInput);
    return withLock(async () => {
      const accounts = await readAccounts();
      const byPhone = accounts.find(item => item.phoneNumber === phoneNumber);
      const byId = accounts.find(item => item.id === accountId);
      if (byPhone && byPhone.id !== accountId) {
        throw new Error('Local account ID does not match the verified NexaBot account.');
      }
      if (byId && byId.phoneNumber !== phoneNumber) {
        throw new Error('Local account ID is already assigned to another phone number.');
      }
      if (byPhone) return byPhone;
      if (byId) return byId;
      const account = { id: accountId, phoneNumber, status: 'pairing_pending', createdAt: new Date().toISOString() };
      accounts.push(account);
      await writeAccounts(accounts);
      return account;
    });
  }

  return { registerPendingAccount, registerIntegrationAccount, rotateAccountToken, getAccount, verifyAccountToken, getAccountForPhone, getAccountForUser, getAccountsForUser, getAccounts, seedLegacyAccount };
}

module.exports = { normalizePhoneNumber, createAccountService };
