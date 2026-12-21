'use strict';

const crypto = require('node:crypto');

function safeEqualHex(actual, expected) {
  if (typeof actual !== 'string' || typeof expected !== 'string' ||
      !/^[a-f0-9]{128}$/i.test(actual) || !/^[a-f0-9]{128}$/i.test(expected)) return false;
  const a = Buffer.from(actual, 'hex');
  const b = Buffer.from(expected, 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function verifyPaystackWebhook(rawBody, headers, secrets = {}) {
  const body = Buffer.isBuffer(rawBody) ? rawBody : Buffer.from(rawBody || '');
  const modern = headers['paystack-signature'];
  const modernSecret = secrets.webhookSecret;
  if (modern && modernSecret) {
    const parts = String(modern).split(',');
    const timestamp = parts.find(part => part.trim().startsWith('t='))?.trim().slice(2);
    const signatures = parts.filter(part => part.trim().startsWith('v1=')).map(part => part.trim().slice(3).split(':').pop());
    const seconds = Number(timestamp);
    if (!Number.isFinite(seconds) || Math.abs(Date.now() / 1000 - seconds) > 300) return false;
    const expected = crypto.createHmac('sha512', modernSecret).update(timestamp + '.').update(body).digest('hex');
    return signatures.some(signature => safeEqualHex(signature, expected));
  }

  const legacy = headers['x-paystack-signature'];
  if (legacy && secrets.secretKey) {
    const expected = crypto.createHmac('sha512', secrets.secretKey).update(body).digest('hex');
    return safeEqualHex(String(legacy), expected);
  }
  return false;
}

async function paystackRequest(path, { secretKey, method = 'GET', body, fetchImpl = globalThis.fetch } = {}) {
  if (!secretKey) throw new Error('Paystack is not configured yet. Add PAYSTACK_SECRET_KEY when ready.');
  const response = await fetchImpl('https://api.paystack.co' + path, {
    method,
    headers: {
      Authorization: 'Bearer ' + secretKey,
      'Content-Type': 'application/json'
    },
    ...(body ? { body: JSON.stringify(body) } : {})
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok || payload.status !== true) {
    const error = new Error(payload.message || 'Paystack request failed.');
    error.status = response.status;
    throw error;
  }
  return payload.data;
}

async function initializePaystackCheckout({ secretKey, email, amountPesewas, reference, callbackUrl, fetchImpl }) {
  return paystackRequest('/transaction/initialize', {
    secretKey, fetchImpl, method: 'POST',
    body: { email, amount: amountPesewas, currency: 'GHS', reference, callback_url: callbackUrl }
  });
}

async function verifyPaystackTransaction({ secretKey, reference, fetchImpl }) {
  return paystackRequest('/transaction/verify/' + encodeURIComponent(reference), { secretKey, fetchImpl });
}

module.exports = { verifyPaystackWebhook, initializePaystackCheckout, verifyPaystackTransaction };
