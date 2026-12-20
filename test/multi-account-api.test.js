'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { Readable } = require('node:stream');
const { createAccountService } = require('../src/accounts');
const { createRequestHandler } = require('../src/server');

async function request(handler, method, url, body = {}, headers = {}) {
  const req = Readable.from([JSON.stringify(body)]);
  req.method = method;
  req.url = url;
  req.headers = headers;
  let statusCode;
  let responseBody;
  const res = {
    headersSent: false,
    setHeader() {},
    writeHead(status) { statusCode = status; this.headersSent = true; },
    end(value) { responseBody = value; }
  };
  await handler(req, res);
  return { statusCode, body: JSON.parse(responseBody) };
}

function createFakeSupabaseService() {
  const accounts = [];
  return {
    accounts,
    async verifyAccessToken(token) {
      return token === 'valid-user-token'
        ? { id: 'auth-user-1', email: 'verified@example.com', email_confirmed_at: new Date().toISOString() }
        : null;
    },
    async getAccountByPhone(phoneNumber) {
      return accounts.find(account => account.phone_e164 === phoneNumber) || null;
    },
    async getAccountForUser(accountId, authUserId) {
      return accounts.find(account => account.id === accountId && account.auth_user_id === authUserId) || null;
    },
    async createAccount(account) {
      if (accounts.some(item => item.phone_e164 === account.phone_e164)) {
        const error = new Error('duplicate');
        error.status = 409;
        throw error;
      }
      accounts.push(account);
      return account;
    },
    async updateSubscriptionStatus(accountId, status) {
      const account = accounts.find(item => item.id === accountId);
      if (account) account.subscription_status = status;
    }
  };
}

test('registration requires a verified Supabase user', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'nexabot-auth-required-'));
  try {
    process.env.ENABLE_PUBLIC_REGISTRATION = 'true';
    const handler = createRequestHandler({
      accountService: createAccountService({ dataDir: dir }),
      supabaseService: createFakeSupabaseService()
    });
    const denied = await request(handler, 'POST', '/accounts/register', { phoneNumber: '0241234567' });
    assert.equal(denied.statusCode, 401);
  } finally {
    delete process.env.ENABLE_PUBLIC_REGISTRATION;
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('verified registration creates a 72-hour trial and does not restart it', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'nexabot-api-'));
  try {
    process.env.ENABLE_PUBLIC_REGISTRATION = 'true';
    const accountService = createAccountService({ dataDir: dir });
    const supabaseService = createFakeSupabaseService();
    const handler = createRequestHandler({ accountService, supabaseService, sessionManager: { getSession: () => null } });
    const headers = { authorization: 'Bearer valid-user-token' };
    const created = await request(handler, 'POST', '/accounts/register', { phoneNumber: '0241234567' }, headers);
    const duplicate = await request(handler, 'POST', '/accounts/register', { phoneNumber: '+233241234567' }, headers);
    assert.equal(created.statusCode, 201);
    assert.equal(duplicate.statusCode, 200);
    assert.equal(created.body.account.id, duplicate.body.account.id);
    assert.equal(created.body.subscriptionStatus, 'trialing');
    assert.equal(Date.parse(created.body.trialExpiresAt) - Date.parse(supabaseService.accounts[0].trial_started_at), 72 * 60 * 60 * 1000);
    assert.equal(duplicate.body.trialExpiresAt, created.body.trialExpiresAt);

    const accountId = created.body.account.id;
    const denied = await request(handler, 'GET', '/session/status?accountId=' + accountId);
    assert.equal(denied.statusCode, 401);
    const status = await request(handler, 'GET', '/session/status?accountId=' + accountId, {}, headers);
    assert.equal(status.statusCode, 200);
    assert.equal(status.body.phoneNumber, '233241234567');
    const listing = await request(handler, 'GET', '/accounts');
    assert.equal(listing.statusCode, 403);
  } finally {
    delete process.env.ENABLE_PUBLIC_REGISTRATION;
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('a verified user cannot claim a phone already linked to another auth user', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'nexabot-phone-claim-'));
  try {
    process.env.ENABLE_PUBLIC_REGISTRATION = 'true';
    const supabaseService = createFakeSupabaseService();
    supabaseService.accounts.push({
      id: 'account-owned-by-someone-else',
      phone_e164: '233241234567',
      auth_user_id: 'different-user',
      is_lifetime_free: false,
      subscription_status: 'trialing'
    });
    const handler = createRequestHandler({
      accountService: createAccountService({ dataDir: dir }),
      supabaseService
    });
    const result = await request(
      handler,
      'POST',
      '/accounts/register',
      { phoneNumber: '+233241234567' },
      { authorization: 'Bearer valid-user-token' }
    );
    assert.equal(result.statusCode, 409);
  } finally {
    delete process.env.ENABLE_PUBLIC_REGISTRATION;
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('registration does not let a new email claim an unlinked legacy phone account', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'nexabot-legacy-claim-'));
  try {
    process.env.ENABLE_PUBLIC_REGISTRATION = 'true';
    const accountService = createAccountService({ dataDir: dir });
    await accountService.seedLegacyAccount('0241234567', '0b6cbd3a-3b18-4ac6-a5c5-2f96a7b0bb8f');
    const supabaseService = createFakeSupabaseService();
    const handler = createRequestHandler({ accountService, supabaseService });
    const result = await request(
      handler,
      'POST',
      '/accounts/register',
      { phoneNumber: '0241234567' },
      { authorization: 'Bearer valid-user-token' }
    );
    assert.equal(result.statusCode, 409);
    assert.equal(supabaseService.accounts.length, 0);
  } finally {
    delete process.env.ENABLE_PUBLIC_REGISTRATION;
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('expired trial is blocked and its WhatsApp session is stopped without deleting auth data', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'nexabot-expired-trial-'));
  try {
    const accountId = '0b6cbd3a-3b18-4ac6-a5c5-2f96a7b0bb8f';
    const accountService = createAccountService({ dataDir: dir });
    await accountService.seedLegacyAccount('0241234567', accountId);
    const supabaseService = createFakeSupabaseService();
    supabaseService.accounts.push({
      id: accountId,
      phone_e164: '233241234567',
      auth_user_id: 'auth-user-1',
      is_lifetime_free: false,
      subscription_status: 'trialing',
      trial_expires_at: '2026-12-19T00:00:00.000Z'
    });
    let stoppedAccountId = null;
    const handler = createRequestHandler({
      accountService,
      supabaseService,
      sessionManager: {
        getSession: () => ({ status: 'connected' }),
        async stopSession(id) { stoppedAccountId = id; }
      }
    });
    const result = await request(
      handler,
      'GET',
      '/session/status?accountId=' + accountId,
      {},
      { authorization: 'Bearer valid-user-token' }
    );
    assert.equal(result.statusCode, 402);
    assert.equal(result.body.code, 'TRIAL_OR_SUBSCRIPTION_EXPIRED');
    assert.equal(stoppedAccountId, accountId);
    assert.equal(supabaseService.accounts[0].subscription_status, 'expired');
    assert.equal((await accountService.getAccount(accountId)).phoneNumber, '233241234567');
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('pairing reset remains disabled on the public API', async () => {
  const handler = createRequestHandler({ accountService: createAccountService({ dataDir: '/tmp/nexabot-reset-test' }) });
  const result = await request(handler, 'POST', '/pairing/reset', { accountId: 'anything', confirmReset: true });
  assert.equal(result.statusCode, 403);
});
