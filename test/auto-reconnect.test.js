'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {
  isSubscriptionEligibleForAutoReconnect,
  hasSavedWhatsAppCredentials
} = require('../src/server');

test('auto reconnect eligibility respects lifetime-free and unexpired paid access', () => {
  const now = Date.parse('2026-12-20T12:00:00.000Z');
  assert.equal(isSubscriptionEligibleForAutoReconnect({ is_lifetime_free: true }, now), true);
  assert.equal(isSubscriptionEligibleForAutoReconnect({
    subscription_status: 'trialing', trial_expires_at: '2026-12-20T13:00:00.000Z'
  }, now), true);
  assert.equal(isSubscriptionEligibleForAutoReconnect({
    subscription_status: 'active', subscription_expires_at: '2026-12-20T13:00:00.000Z'
  }, now), true);
  assert.equal(isSubscriptionEligibleForAutoReconnect({
    subscription_status: 'trialing', trial_expires_at: '2026-12-20T11:00:00.000Z'
  }, now), false);
  assert.equal(isSubscriptionEligibleForAutoReconnect({
    subscription_status: 'expired', trial_expires_at: '2026-12-21T11:00:00.000Z'
  }, now), false);
  assert.equal(isSubscriptionEligibleForAutoReconnect({
    is_lifetime_free: true, account_status: 'suspended'
  }, now), false);
});

test('saved WhatsApp credentials require a regular creds file with paired identity', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'nexabot-auto-reconnect-'));
  const accountId = 'f7d2c2cb-ea19-42de-a2ed-1de467a65624';
  const authDir = path.join(root, accountId, 'baileys');
  try {
    assert.equal(await hasSavedWhatsAppCredentials(root, accountId), false);
    await fs.mkdir(authDir, { recursive: true });
    await fs.writeFile(path.join(authDir, 'creds.json'), JSON.stringify({ registered: true }));
    assert.equal(await hasSavedWhatsAppCredentials(root, accountId), false);
    await fs.writeFile(path.join(authDir, 'creds.json'), JSON.stringify({
      registered: true, me: { id: '233554279349:1@s.whatsapp.net' }
    }));
    assert.equal(await hasSavedWhatsAppCredentials(root, accountId), true);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});
