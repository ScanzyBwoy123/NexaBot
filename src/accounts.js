'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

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
      const existing = accounts.find(item => item.phoneNumber === phoneNumber);
      if (existing) return { success: true, existing: true, account: existing };
      const account = { id: crypto.randomUUID(), phoneNumber, status: 'pairing_pending', createdAt: new Date().toISOString() };
      accounts.push(account);
      await writeAccounts(accounts);
      return { success: true, existing: false, account };
    });
  }

  async function getAccount(accountId) {
    if (typeof accountId !== 'string' || !accountId.trim()) return null;
    return (await readAccounts()).find(item => item.id === accountId) || null;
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
      if (byPhone || byId) return byPhone || byId;
      const account = { id: accountId, phoneNumber, status: 'pairing_pending', createdAt: new Date().toISOString() };
      accounts.push(account);
      await writeAccounts(accounts);
      return account;
    });
  }

  return { registerPendingAccount, getAccount, getAccountForPhone, getAccountForUser, getAccountsForUser, getAccounts, seedLegacyAccount };
}

module.exports = { normalizePhoneNumber, createAccountService };
