'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { Readable } = require('node:stream');
const { createRequestHandler } = require('../src/server');

const OWNER_ID = '11111111-1111-4111-8111-111111111111';
const OTHER_ID = '22222222-2222-4222-8222-222222222222';
const ACCOUNT_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const ACCOUNT_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

function createSupabase() {
  const rows = [
    { id: ACCOUNT_A, auth_user_id: OWNER_ID, phone_e164: '233241234567', account_status: 'pairing_pending', created_at: '2026-12-01T00:00:00Z' },
    { id: ACCOUNT_B, auth_user_id: OTHER_ID, phone_e164: '233241234568', account_status: 'pairing_pending', created_at: '2026-12-02T00:00:00Z' }
  ];
  const client = {
    auth: {
      async getUser(token) {
        const id = token === 'owner-token' ? OWNER_ID : token === 'other-token' ? OTHER_ID : null;
        return id
          ? { data: { user: { id } }, error: null }
          : { data: { user: null }, error: new Error('invalid token') };
      }
    },
    schema(name) {
      assert.equal(name, 'nexabot');
      return this;
    },
    from(name) {
      assert.equal(name, 'accounts');
      return this;
    },
    select() {
      this.filters = [];
      return this;
    },
    eq(column, value) {
      (this.filters ||= []).push([column, value]);
      return this;
    },
    order() {
      return Promise.resolve({ data: rows.filter(row => this.filters.every(([key, value]) => row[key] === value)), error: null });
    },
    async maybeSingle() {
      const matches = rows.filter(row => this.filters.every(([key, value]) => row[key] === value));
      return { data: matches[0] || null, error: null };
    }
  };
  return client;
}

async function request(handler, method, url, token, body = {}) {
  const req = Readable.from([JSON.stringify(body)]);
  req.method = method;
  req.url = url;
  req.headers = { authorization: 'Bearer ' + token };
  let statusCode;
  let responseBody;
  const res = {
    headersSent: false,
    writeHead(status) { statusCode = status; this.headersSent = true; },
    end(value) { responseBody = value; }
  };
  await handler(req, res);
  return { statusCode, body: JSON.parse(responseBody) };
}

test('account list only returns WhatsApp accounts owned by the authenticated user', async () => {
  const handler = createRequestHandler({ supabase: createSupabase() });
  const result = await request(handler, 'GET', '/accounts', 'owner-token');

  assert.equal(result.statusCode, 200);
  assert.deepEqual(result.body.accounts.map(account => account.id), [ACCOUNT_A]);
});

test('session status cannot expose an account owned by another user', async () => {
  const handler = createRequestHandler({ supabase: createSupabase() });
  const result = await request(handler, 'GET', '/session/status?accountId=' + ACCOUNT_B, 'owner-token');

  assert.equal(result.statusCode, 404);
  assert.equal(result.body.error, 'NexaBot account not found.');
});

test('session start cannot start an account owned by another user', async () => {
  let startCalls = 0;
  const handler = createRequestHandler({
    supabase: createSupabase(),
    sessionManager: {
      getSession() { return null; },
      async startSession() { startCalls++; return { accountId: ACCOUNT_B }; }
    },
    createCommandEngine() { return { handle: async () => {} }; }
  });
  const result = await request(handler, 'POST', '/session/start', 'owner-token', { accountId: ACCOUNT_B });

  assert.equal(result.statusCode, 404);
  assert.equal(result.body.error, 'NexaBot account not found.');
  assert.equal(startCalls, 0);
});
