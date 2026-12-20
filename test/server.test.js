'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { Readable } = require('node:stream');
const { validateConfiguration, createRequestHandler } = require('../src/server');
const { createAccountService } = require('../src/accounts');

test('server requires at least one developer ID', () => {
  const previous = process.env.DEVELOPER_IDS;
  try {
    process.env.DEVELOPER_IDS = '';
    assert.throws(() => validateConfiguration(), /DEVELOPER_IDS must be configured/);
  } finally {
    if (previous === undefined) delete process.env.DEVELOPER_IDS;
    else process.env.DEVELOPER_IDS = previous;
  }
});

test('server disables public registration when Supabase is not configured', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'nexabot-server-'));
  try {
    process.env.ENABLE_PUBLIC_REGISTRATION = 'true';
    const handler = createRequestHandler({ accountService: createAccountService({ dataDir: dir }) });
    const req = Readable.from([JSON.stringify({ phoneNumber: '0597650556' })]);
    req.method = 'POST';
    req.url = '/accounts/register';
    req.headers = {};
    let status;
    let body;
    const res = {
      headersSent: false,
      setHeader() {},
      writeHead(code) { status = code; this.headersSent = true; },
      end(value) { body = value; }
    };
    await handler(req, res);
    const result = JSON.parse(body);
    assert.equal(status, 503);
    assert.equal(result.error, 'Authentication service is not configured.');
  } finally {
    delete process.env.ENABLE_PUBLIC_REGISTRATION;
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('storage diagnostic requires its secret and reports only safe storage metadata', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'nexabot-storage-'));
  const oldAuth = path.join(dir, 'f7d2c2cb-ea19-42de-a2ed-1de467a65624', 'baileys');
  const newAuth = path.join(dir, '36af0ab3-8015-447d-9025-afd2876292e8', 'baileys');
  await fs.mkdir(oldAuth, { recursive: true });
  await fs.mkdir(newAuth, { recursive: true });
  await fs.writeFile(path.join(oldAuth, 'creds.json'), '{"private":"never-return-this"}');
  const previousDir = process.env.NEXABOT_AUTH_DIR;
  const previousSecret = process.env.NEXABOT_STORAGE_DIAGNOSTIC_SECRET;
  process.env.NEXABOT_AUTH_DIR = dir;
  process.env.NEXABOT_STORAGE_DIAGNOSTIC_SECRET = 'test-diagnostic-secret';
  try {
    const handler = createRequestHandler({ accountService: createAccountService({ dataDir: dir }) });
    async function invoke(authorization) {
      const req = Readable.from([]);
      req.method = 'POST';
      req.url = '/admin/storage-diagnostic';
      req.headers = authorization ? { authorization } : {};
      let status;
      let body;
      const res = {
        headersSent: false,
        setHeader() {},
        writeHead(code) { status = code; this.headersSent = true; },
        end(value) { body = value; }
      };
      await handler(req, res);
      return { status, body: JSON.parse(body) };
    }

    const denied = await invoke('');
    assert.equal(denied.status, 401);
    const allowed = await invoke('Bearer test-diagnostic-secret');
    assert.equal(allowed.status, 200);
    assert.equal(allowed.body.diagnostic.dataExists, true);
    assert.equal(allowed.body.diagnostic.dataWritable, true);
    assert.equal(allowed.body.diagnostic.accounts[0].hasCredentialFile, true);
    assert.equal(allowed.body.diagnostic.accounts[0].authFileCount, 1);
    assert.equal(allowed.body.diagnostic.accounts[1].hasCredentialFile, false);
    assert.equal(JSON.stringify(allowed.body).includes('never-return-this'), false);
    assert.deepEqual((await fs.readdir(dir)).sort(), [
      '36af0ab3-8015-447d-9025-afd2876292e8',
      'f7d2c2cb-ea19-42de-a2ed-1de467a65624'
    ]);
  } finally {
    if (previousDir === undefined) delete process.env.NEXABOT_AUTH_DIR;
    else process.env.NEXABOT_AUTH_DIR = previousDir;
    if (previousSecret === undefined) delete process.env.NEXABOT_STORAGE_DIAGNOSTIC_SECRET;
    else process.env.NEXABOT_STORAGE_DIAGNOSTIC_SECRET = previousSecret;
    await fs.rm(dir, { recursive: true, force: true });
  }
});


test('protected recovery rotates only the designated new test account token', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'nexabot-token-recovery-'));
  const previousSecret = process.env.NEXABOT_STORAGE_DIAGNOSTIC_SECRET;
  const service = createAccountService({ dataDir: dir });
  try {
    const accountId = '36af0ab3-8015-447d-9025-afd2876292e8';
    await service.seedLegacyAccount('0597650556', accountId);
    const registered = await service.registerPendingAccount('0597650556');
    assert.equal(registered.account.id, accountId);
    process.env.NEXABOT_STORAGE_DIAGNOSTIC_SECRET = 'test-admin-secret';
    const handler = createRequestHandler({ accountService: service });
    const req = Readable.from([]);
    req.method = 'POST';
    req.url = '/admin/accounts/new-test-token';
    req.headers = { authorization: 'Bearer test-admin-secret' };
    let status;
    let body;
    const res = {
      headersSent: false,
      setHeader() {},
      writeHead(code) { status = code; this.headersSent = true; },
      end(value) { body = value; }
    };
    await handler(req, res);
    const result = JSON.parse(body);
    assert.equal(status, 200);
    assert.equal(result.account.id, accountId);
    assert.equal(await service.verifyAccountToken(accountId, registered.accessToken), false);
    assert.equal(await service.verifyAccountToken(accountId, result.accessToken), true);
    assert.equal(await service.getAccount('f7d2c2cb-ea19-42de-a2ed-1de467a65624'), null);
  } finally {
    if (previousSecret === undefined) delete process.env.NEXABOT_STORAGE_DIAGNOSTIC_SECRET;
    else process.env.NEXABOT_STORAGE_DIAGNOSTIC_SECRET = previousSecret;
    await fs.rm(dir, { recursive: true, force: true });
  }
});


test('one-time re-pairing resets only the designated new test account', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'nexabot-repair-'));
  const service = createAccountService({ dataDir: dir });
  const newId = '36af0ab3-8015-447d-9025-afd2876292e8';
  const oldId = 'f7d2c2cb-ea19-42de-a2ed-1de467a65624';
  let restartOptions = null;
  try {
    await service.seedLegacyAccount('0597650556', newId);
    await service.seedLegacyAccount('0554279349', oldId);
    const newAccount = await service.registerPendingAccount('0597650556');
    const oldAccount = await service.registerPendingAccount('0554279349');
    const supabaseService = {
      async verifyAccessToken(token) {
        if (token === 'new-auth-token') return { id: 'new-user', email: 'new@example.com', email_confirmed_at: '2026-12-20T00:00:00Z' };
        if (token === 'old-auth-token') return { id: 'old-user', email: 'old@example.com', email_confirmed_at: '2026-12-20T00:00:00Z' };
        return null;
      },
      async getAccountForUser(accountId, authUserId) {
        const rows = [
          { id: newId, phone_e164: '233597650556', auth_user_id: 'new-user', is_lifetime_free: true, subscription_status: 'free' },
          { id: oldId, phone_e164: '233554279349', auth_user_id: 'old-user', is_lifetime_free: true, subscription_status: 'free' }
        ];
        return rows.find(row => row.id === accountId && row.auth_user_id === authUserId) || null;
      }
    };
    const handler = createRequestHandler({
      accountService: service,
      supabaseService,
      sessionManager: {
        async restartSession(options) {
          restartOptions = options;
          return { accountId: options.accountId, status: 'waiting_for_pairing' };
        }
      },
      createCommandEngine: () => ({ handle: async () => {} })
    });

    async function invoke(accountId, accessToken) {
      const req = Readable.from([JSON.stringify({ accountId })]);
      req.method = 'POST';
      req.url = '/session/re-pair';
      req.headers = { authorization: 'Bearer ' + accessToken };
      let status;
      let body;
      const res = {
        headersSent: false,
        setHeader() {},
        writeHead(code) { status = code; this.headersSent = true; },
        end(value) { body = value; }
      };
      await handler(req, res);
      return { status, body: JSON.parse(body) };
    }

    const allowed = await invoke(newId, 'new-auth-token');
    assert.equal(allowed.status, 202);
    assert.equal(restartOptions.accountId, newId);
    assert.equal(restartOptions.phoneNumber, '233597650556');
    assert.equal(restartOptions.resetAuth, true);

    restartOptions = null;
    const denied = await invoke(oldId, 'old-auth-token');
    assert.equal(denied.status, 403);
    assert.equal(restartOptions, null);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});
