'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { Readable } = require('node:stream');
const { createRequestHandler } = require('../src/server');
const { createAccountService } = require('../src/accounts');

async function request(handler, url, token = 'admin-token') {
  const req = Readable.from([]);
  req.method = 'GET';
  req.url = url;
  req.headers = token ? { authorization: 'Bearer ' + token } : {};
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

test('developer monitoring is restricted to the configured verified admin email', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'nexabot-admin-'));
  const previous = process.env.NEXABOT_ADMIN_EMAILS;
  process.env.NEXABOT_ADMIN_EMAILS = 'owner@example.com';
  try {
    const supabaseService = {
      async verifyAccessToken(token) {
        return token === 'admin-token'
          ? { id: 'owner-id', email: 'owner@example.com', email_confirmed_at: new Date().toISOString() }
          : { id: 'customer-id', email: 'customer@example.com', email_confirmed_at: new Date().toISOString() };
      },
      async listAccounts() {
        return [{
          id: '0b6cbd3a-3b18-4ac6-a5c5-2f96a7b0bb8f',
          phone_e164: '233241234567',
          customer_email: 'customer@example.com',
          account_status: 'pairing_pending',
          is_lifetime_free: false,
          subscription_status: 'trialing',
          trial_started_at: '2026-12-20T00:00:00.000Z',
          trial_expires_at: '2026-12-23T00:00:00.000Z',
          subscription_expires_at: null
        }];
      },
      async listAdminEvents() {
        return [{ id: 'event-1', event_type: 'customer_registered', details: { email: 'customer@example.com' } }];
      }
    };
    const handler = createRequestHandler({
      accountService: createAccountService({ dataDir: dir }),
      supabaseService,
      sessionManager: {
        getAllSessions: () => [{ accountId: '0b6cbd3a-3b18-4ac6-a5c5-2f96a7b0bb8f', status: 'connected', createdAt: new Date(Date.now() - 60000).toISOString(), pairingQr: 'must-not-leak' }]
      }
    });
    const allowed = await request(handler, '/admin/overview');
    assert.equal(allowed.statusCode, 200);
    assert.equal(allowed.body.summary.customers, 1);
    assert.equal(allowed.body.customers[0].bot.status, 'connected');
    assert.equal(JSON.stringify(allowed.body).includes('must-not-leak'), false);

    const denied = await request(handler, '/admin/overview', 'customer-token');
    assert.equal(denied.statusCode, 403);
  } finally {
    if (previous === undefined) delete process.env.NEXABOT_ADMIN_EMAILS;
    else process.env.NEXABOT_ADMIN_EMAILS = previous;
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('temporary subscription lookup failure does not expire or stop a customer session', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'nexabot-billing-outage-'));
  const accountId = '0b6cbd3a-3b18-4ac6-a5c5-2f96a7b0bb8f';
  let stopped = false;
  try {
    const accountService = createAccountService({ dataDir: dir });
    await accountService.seedLegacyAccount('0241234567', accountId);
    const supabaseService = {
      async verifyAccessToken() {
        return { id: 'customer-id', email: 'customer@example.com', email_confirmed_at: new Date().toISOString() };
      },
      async getAccountForUser() {
        throw new Error('temporary database outage');
      }
    };
    const handler = createRequestHandler({
      accountService,
      supabaseService,
      sessionManager: { async stopSession() { stopped = true; } }
    });
    const result = await request(handler, '/session/status?accountId=' + accountId);
    assert.equal(result.statusCode, 503);
    assert.equal(result.body.code, 'BILLING_VERIFICATION_PENDING');
    assert.equal(stopped, false);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});
