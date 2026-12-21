'use strict';

const crypto = require('node:crypto');

function safeHexEqual(expected, received) {
  if (typeof received !== 'string' || !/^[a-f0-9]{128}$/i.test(received)) return false;
  const actual = Buffer.from(received, 'hex');
  return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
}

function verifyPaystackWebhookSignature(rawBody, headers, secret) {
  const signature = headers?.['x-paystack-signature'];
  if (!secret || !signature) return false;
  const expected = crypto.createHmac('sha512', secret).update(rawBody).digest();
  return safeHexEqual(expected, String(signature));
}

async function verifyPaystackTransaction(reference, expectedTransaction, secret, fetchImpl = globalThis.fetch) {
  if (typeof fetchImpl !== 'function') throw new Error('Payment verification is unavailable.');
  const response = await fetchImpl('https://api.paystack.co/transaction/verify/' + encodeURIComponent(reference), {
    method: 'GET',
    headers: { Authorization: 'Bearer ' + secret, Accept: 'application/json' },
    signal: AbortSignal.timeout(10000)
  });
  const result = await response.json().catch(() => null);
  const payment = result?.data;
  if (!response.ok || result?.status !== true || !payment) {
    throw new Error('Paystack could not verify this payment.');
  }
  if (payment.status !== 'success' || payment.reference !== reference ||
      Number(payment.amount) !== Number(expectedTransaction.amount_pesewas) ||
      String(payment.currency).toUpperCase() !== 'GHS') {
    throw new Error('Payment details do not match the NexaBot invoice.');
  }
  return payment;
}

module.exports = { verifyPaystackWebhookSignature, verifyPaystackTransaction };
