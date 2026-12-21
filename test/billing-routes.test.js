'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { Readable } = require('node:stream');
const { createRequestHandler } = require('../src/server');

const accountId = '36af0ab3-8015-447d-9025-afd2876292e8';
const user = { id: 'auth-user-1', email: 'customer@example.com' };
const transaction = {
  id: 'transaction-1',
  account_id: accountId,
  auth_user_id: user.id,
  reference: 'nexabot_test_reference_123',
  amount_pesewas: 3000,
  currency: 'GHS',
  status: 'pending',
  checkout_url: 'https://checkout.paystack.com/test'
};

async function invoke(handler, method, url, body = {}, authorization = 'Bearer valid-token', headers = {}) {
  const req = Readable.from([Buffer.from(typeof body === 'string' ? body : JSON.stringify(body))]);
  req.method = method;
  req.url = url;
  req.headers = { ...(authorization ? { authorization } : {}), ...headers };
  let status;
  let responseBody;
  const res = {
    headersSent: false,
    setHeader() {},
    writeHead(code) { status = code; this.headersSent = true; },
    end(value) { responseBody = value; }
  };
  await handler(req, res);
  return { status, body: responseBody ? JSON.parse(responseBody) : null };
}

function withPaymentEnv(t) {
  const previous = process.env.PAYSTACK_SECRET_KEY;
  process.env.PAYSTACK_SECRET_KEY = 'sk_test_route_mock_only';
  t.after(() => {
    if (previous === undefined) delete process.env.PAYSTACK_SECRET_KEY;
    else process.env.PAYSTACK_SECRET_KEY = previous;
  });
}

function verifiedPayment(reference = transaction.reference) {
  return {
    id: 98765,
    status: 'success',
    reference,
    amount: 3000,
    currency: 'GHS',
    channel: 'card'
  };
}

test('billing initialize authenticates ownership and confirms checkout URL persistence', async t => {
  withPaymentEnv(t);
  const calls = [];
  const supabaseService = {
    async verifyAccessToken(token) { return token === 'valid-token' ? user : null; },
    async getAccountForUser(id, authId) {
      assert.equal(id, accountId);
      assert.equal(authId, user.id);
      return { id, account_status: 'active', is_lifetime_free: false };
    },
    async reserveBillingTransaction() {
      return { email: user.email, amountPesewas: 3000, amountGhs: 30, currency: 'GHS' };
    },
    async setBillingCheckoutUrl(reference, url) { calls.push(['save', reference, url]); },
    async getBillingTransaction(reference) {
      return { ...transaction, reference, checkout_url: transaction.checkout_url };
    },
    async failBillingTransaction() { calls.push(['failed']); }
  };
  const previousFetch = globalThis.fetch;
  globalThis.fetch = async (url, options) => {
    assert.match(url, /transaction\/initialize$/);
    assert.equal(options.headers.Authorization, 'Bearer sk_test_route_mock_only');
    return { ok: true, json: async () => ({ status: true, data: { authorization_url: transaction.checkout_url } }) };
  };
  t.after(() => { globalThis.fetch = previousFetch; });

  const handler = createRequestHandler({ supabaseService });
  const result = await invoke(handler, 'POST', '/billing/initialize', { accountId });
  assert.equal(result.status, 200);
  assert.equal(result.body.authorizationUrl, transaction.checkout_url);
  assert.equal(calls[0][0], 'save');
});

test('billing initialize refuses to return checkout when Supabase did not persist its URL', async t => {
  withPaymentEnv(t);
  const supabaseService = {
    async verifyAccessToken() { return user; },
    async getAccountForUser() { return { id: accountId, account_status: 'active', is_lifetime_free: false }; },
    async reserveBillingTransaction() { return { email: user.email, amountPesewas: 3000, amountGhs: 30, currency: 'GHS' }; },
    async setBillingCheckoutUrl() {},
    async getBillingTransaction() { return { ...transaction, checkout_url: null }; },
    async failBillingTransaction() {}
  };
  const previousFetch = globalThis.fetch;
  globalThis.fetch = async () => ({ ok: true, json: async () => ({ status: true, data: { authorization_url: transaction.checkout_url } }) });
  t.after(() => { globalThis.fetch = previousFetch; });

  const result = await invoke(createRequestHandler({ supabaseService }), 'POST', '/billing/initialize', { accountId });
  assert.equal(result.status, 500);
  assert.equal(result.body.success, false);
});

test('billing verify checks authenticated ownership and credits only verified Paystack payment', async t => {
  withPaymentEnv(t);
  let completed = false;
  const supabaseService = {
    async verifyAccessToken() { return user; },
    async getBillingTransaction(reference, authId) {
      assert.equal(reference, transaction.reference);
      assert.equal(authId, user.id);
      return transaction;
    },
    async completeBillingTransaction(reference, id, payload) {
      completed = true;
      assert.equal(reference, transaction.reference);
      assert.equal(id, 98765);
      assert.equal(payload.currency, 'GHS');
      return { alreadyProcessed: false, subscriptionExpiresAt: '2027-01-21T00:00:00Z' };
    }
  };
  const previousFetch = globalThis.fetch;
  globalThis.fetch = async () => ({ ok: true, json: async () => ({ status: true, data: verifiedPayment() }) });
  t.after(() => { globalThis.fetch = previousFetch; });

  const result = await invoke(createRequestHandler({ supabaseService }), 'POST', '/billing/verify', { reference: transaction.reference });
  assert.equal(result.status, 200);
  assert.equal(result.body.success, true);
  assert.equal(completed, true);
});

test('Paystack webhook verifies signature and provider transaction before completion', async t => {
  withPaymentEnv(t);
  const event = { event: 'charge.success', data: { reference: transaction.reference } };
  const raw = Buffer.from(JSON.stringify(event));
  const signature = crypto.createHmac('sha512', process.env.PAYSTACK_SECRET_KEY).update(raw).digest('hex');
  let completed = false;
  const supabaseService = {
    async getBillingTransaction(reference) { assert.equal(reference, transaction.reference); return transaction; },
    async completeBillingTransaction() { completed = true; return { alreadyProcessed: false }; }
  };
  const previousFetch = globalThis.fetch;
  globalThis.fetch = async () => ({ ok: true, json: async () => ({ status: true, data: verifiedPayment() }) });
  t.after(() => { globalThis.fetch = previousFetch; });

  const result = await invoke(
    createRequestHandler({ supabaseService }),
    'POST',
    '/webhooks/paystack',
    raw.toString('utf8'),
    null,
    { 'x-paystack-signature': signature }
  );
  assert.equal(result.status, 200);
  assert.equal(result.body.success, true);
  assert.equal(completed, true);
});

test('oversized JSON requests return HTTP 413 without destroying the request', async () => {
  const result = await invoke(
    createRequestHandler({}),
    'POST',
    '/pairing/request',
    'x'.repeat(1025),
    null
  );
  assert.equal(result.status, 413);
  assert.equal(result.body.error, 'Request body too large.');
});

test('oversized Paystack webhook bodies return HTTP 413', async t => {
  withPaymentEnv(t);
  const result = await invoke(
    createRequestHandler({ supabaseService: {} }),
    'POST',
    '/webhooks/paystack',
    'x'.repeat(65537),
    null
  );
  assert.equal(result.status, 413);
  assert.equal(result.body.error, 'Request body too large.');
});

test('Paystack checkout timeout leaves invoice pending for safe reconciliation', async t => {
  withPaymentEnv(t);
  let failed = false;
  const supabaseService = {
    async verifyAccessToken() { return user; },
    async getAccountForUser() { return { id: accountId, account_status: 'active', is_lifetime_free: false }; },
    async reserveBillingTransaction() { return { email: user.email, amountPesewas: 3000, amountGhs: 30, currency: 'GHS' }; },
    async failBillingTransaction() { failed = true; }
  };
  const previousFetch = globalThis.fetch;
  globalThis.fetch = async (_url, options) => {
    assert.ok(options.signal instanceof AbortSignal);
    assert.equal(options.signal.aborted, false);
    const error = new Error('The operation was aborted');
    error.name = 'TimeoutError';
    throw error;
  };
  t.after(() => { globalThis.fetch = previousFetch; });

  const result = await invoke(createRequestHandler({ supabaseService }), 'POST', '/billing/initialize', { accountId });
  assert.equal(result.status, 500);
  assert.equal(failed, false);
});
