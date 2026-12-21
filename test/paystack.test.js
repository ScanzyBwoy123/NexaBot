'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { verifyPaystackWebhookSignature, verifyPaystackTransaction } = require('../src/paystack');

test('Paystack webhook accepts a valid SHA512 signature', () => {
  const secret = 'unit-test-secret-never-used-for-live-payments';
  const body = Buffer.from(JSON.stringify({ event: 'charge.success', data: { reference: 'nexabot_test_reference_123' } }));
  const signature = crypto.createHmac('sha512', secret).update(body).digest('hex');
  assert.equal(verifyPaystackWebhookSignature(body, { 'x-paystack-signature': signature }, secret), true);
});

test('Paystack webhook rejects a missing, malformed, or tampered signature', () => {
  const secret = 'unit-test-secret';
  const body = Buffer.from('{"event":"charge.success"}');
  const signature = crypto.createHmac('sha512', secret).update(body).digest('hex');
  assert.equal(verifyPaystackWebhookSignature(body, {}, secret), false);
  assert.equal(verifyPaystackWebhookSignature(body, { 'x-paystack-signature': 'not-a-signature' }, secret), false);
  assert.equal(verifyPaystackWebhookSignature(Buffer.from(body.toString() + ' '), { 'x-paystack-signature': signature }, secret), false);
  assert.equal(verifyPaystackWebhookSignature(body, { 'x-paystack-signature': signature }, ''), false);
});

test('Paystack transaction verification accepts only exact successful GHS invoices', async () => {
  const reference = 'nexabot_test_reference_123';
  const invoice = { amount_pesewas: 3000 };
  let requestedUrl = '';
  let requestedAuthorization = '';
  const fetchMock = async (url, options) => {
    requestedUrl = url;
    requestedAuthorization = options.headers.Authorization;
    assert.ok(options.signal instanceof AbortSignal);
    assert.equal(options.signal.aborted, false);
    return { ok: true, json: async () => ({ status: true, data: {
      id: 12345, status: 'success', reference, amount: 3000, currency: 'GHS'
    } }) };
  };
  const payment = await verifyPaystackTransaction(reference, invoice, 'sk_test_mock_only', fetchMock);
  assert.equal(payment.id, 12345);
  assert.equal(requestedUrl.endsWith(encodeURIComponent(reference)), true);
  assert.equal(requestedAuthorization, 'Bearer sk_test_mock_only');
});

test('Paystack transaction verification rejects mismatched amount, currency, reference, and status', async t => {
  const reference = 'nexabot_test_reference_123';
  const invoice = { amount_pesewas: 3000 };
  const cases = [
    ['amount', { status: 'success', reference, amount: 6000, currency: 'GHS' }],
    ['currency', { status: 'success', reference, amount: 3000, currency: 'NGN' }],
    ['reference', { status: 'success', reference: 'another_reference_123', amount: 3000, currency: 'GHS' }],
    ['status', { status: 'pending', reference, amount: 3000, currency: 'GHS' }]
  ];
  for (const [name, data] of cases) {
    await t.test(name, async () => {
      const fetchMock = async () => ({ ok: true, json: async () => ({ status: true, data }) });
      await assert.rejects(() => verifyPaystackTransaction(reference, invoice, 'sk_test_mock_only', fetchMock), /Payment details do not match/);
    });
  }
});

test('Paystack transaction verification rejects provider errors', async () => {
  const fetchMock = async () => ({ ok: false, json: async () => ({ status: false }) });
  await assert.rejects(() => verifyPaystackTransaction('nexabot_test_reference_123', { amount_pesewas: 3000 }, 'sk_test_mock_only', fetchMock), /could not verify/);
});

test('Paystack transaction verification propagates provider request timeouts', async () => {
  const fetchMock = async (_url, options) => {
    assert.ok(options.signal instanceof AbortSignal);
    const error = new Error('The operation was aborted');
    error.name = 'TimeoutError';
    throw error;
  };
  await assert.rejects(
    () => verifyPaystackTransaction('nexabot_test_reference_123', { amount_pesewas: 3000 }, 'sk_test_mock_only', fetchMock),
    error => error.name === 'TimeoutError'
  );
});
