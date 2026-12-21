'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const {
  verifyPaystackWebhook,
  initializePaystackCheckout,
  verifyPaystackTransaction
} = require('../src/paystack');

test('accepts a valid timestamped Paystack webhook signature', () => {
  const raw = Buffer.from('{"event":"charge.success","data":{"reference":"NEXABOT_1"}}');
  const timestamp = String(Math.floor(Date.now() / 1000));
  const secret = 'whsec_test_signing_secret';
  const signature = crypto.createHmac('sha512', secret).update(timestamp + '.').update(raw).digest('hex');
  assert.equal(verifyPaystackWebhook(raw, {
    'paystack-signature': 't=' + timestamp + ',v1=whk_test:' + signature
  }, { webhookSecret: secret }), true);
});

test('rejects stale Paystack webhook signatures', () => {
  const raw = Buffer.from('{"event":"charge.success"}');
  const timestamp = String(Math.floor(Date.now() / 1000) - 600);
  const secret = 'whsec_test_signing_secret';
  const signature = crypto.createHmac('sha512', secret).update(timestamp + '.').update(raw).digest('hex');
  assert.equal(verifyPaystackWebhook(raw, {
    'paystack-signature': 't=' + timestamp + ',v1=whk_test:' + signature
  }, { webhookSecret: secret }), false);
});

test('accepts the legacy X-Paystack-Signature format', () => {
  const raw = Buffer.from('{"event":"charge.success"}');
  const secret = 'sk_test_example';
  const signature = crypto.createHmac('sha512', secret).update(raw).digest('hex');
  assert.equal(verifyPaystackWebhook(raw, { 'x-paystack-signature': signature }, { secretKey: secret }), true);
});

test('initializes checkout with server-calculated GHS pesewas', async () => {
  let captured;
  const fetchImpl = async (url, options) => {
    captured = { url, options, body: JSON.parse(options.body) };
    return { ok: true, json: async () => ({
      status: true,
      data: { authorization_url: 'https://checkout.paystack.com/example', reference: 'NEXABOT_TEST_123' }
    }) };
  };
  const result = await initializePaystackCheckout({
    secretKey: 'sk_test_never_exposed',
    email: 'customer@example.com',
    amountPesewas: 3000,
    reference: 'NEXABOT_TEST_123',
    callbackUrl: 'https://scanzybwoy123.github.io/NexaBot/?payment=return',
    fetchImpl
  });
  assert.equal(captured.url, 'https://api.paystack.co/transaction/initialize');
  assert.equal(captured.options.headers.Authorization, 'Bearer sk_test_never_exposed');
  assert.equal(captured.body.amount, 3000);
  assert.equal(captured.body.currency, 'GHS');
  assert.equal(captured.body.email, 'customer@example.com');
  assert.equal(result.authorization_url, 'https://checkout.paystack.com/example');
});

test('verifies a transaction using its encoded reference', async () => {
  let requestedUrl = '';
  const fetchImpl = async url => {
    requestedUrl = url;
    return { ok: true, json: async () => ({ status: true, data: { status: 'success', reference: 'A/B' } }) };
  };
  const result = await verifyPaystackTransaction({
    secretKey: 'sk_test_example',
    reference: 'A/B',
    fetchImpl
  });
  assert.equal(requestedUrl, 'https://api.paystack.co/transaction/verify/A%2FB');
  assert.equal(result.status, 'success');
});
