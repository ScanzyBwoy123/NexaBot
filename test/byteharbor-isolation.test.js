'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { createSessionManager } = require('../src/session-manager');
const { createRequestHandler } = require('../src/server');

const OWNER = 'customer-1';
const TEST_BOT = '33333333-3333-4333-8333-333333333333';
const MAIN_BOT = '44444444-4444-4444-8444-444444444444';

function request(botId) {
  return {
    method: 'POST',
    url: '/integrations/byteharbor/v1/bots/' + botId + '/pairing/start',
    headers: { authorization: 'Bearer valid-token', origin: 'https://scanzybwoy123.github.io' },
    on() {}
  };
}

function response() {
  return {
    statusCode: null,
    body: '',
    writeHead(status) { this.statusCode = status; },
    setHeader() {},
    end(body = '') { this.body = body; }
  };
}

test('ByteHarbor test and main accounts start in isolated sessions without resetting auth', async () => {
  const previousSecret = process.env.BYTEHARBOR_TRIAL_PHONE_HMAC_SECRET;
  process.env.BYTEHARBOR_TRIAL_PHONE_HMAC_SECRET = 'test-secret-with-at-least-32-characters';

  const bots = new Map([
    [TEST_BOT, { id: TEST_BOT, owner_id: OWNER, whatsapp_number: '233597650556' }],
    [MAIN_BOT, { id: MAIN_BOT, owner_id: OWNER, whatsapp_number: '233554279349' }]
  ]);
  const started = [];
  const accountService = {
    async registerIntegrationAccount(phoneNumber, accountId) {
      return { created: true, account: { id: accountId, phoneNumber, status: 'pairing_pending' } };
    }
  };
  const sessionManager = createSessionManager({
    authRootDir: '/tmp/nexabot-byteharbor-isolation-test',
    startWhatsApp: async options => {
      started.push(options);
      return { pairingReady: true, async destroy() {} };
    }
  });
  const byteHarborService = {
    async verifyAccessToken(token) {
      return token === 'valid-token' ? { id: OWNER, email: 'customer@example.com' } : null;
    },
    async getCustomerBotForOwner(botId, ownerId) {
      return ownerId === OWNER ? bots.get(botId) || null : null;
    },
    async confirmPairingAndClaimTrial() {
      return [{ trial_activated: true, trial_expires_at: '2099-01-01T00:00:00Z' }];
    }
  };
  const handler = createRequestHandler({
    accountService,
    sessionManager,
    byteHarborService,
    createCommandEngine: () => ({ handle() {} })
  });

  try {
    for (const botId of [TEST_BOT, MAIN_BOT]) {
      const res = response();
      await handler(request(botId), res);
      assert.equal(res.statusCode, 202);
      assert.equal(JSON.parse(res.body).success, true);
    }

    assert.equal(started.length, 2);
    assert.notEqual(started[0].accountId, started[1].accountId);
    assert.notEqual(started[0].authDir, started[1].authDir);
    assert.equal(started[0].authDir, path.join('/tmp/nexabot-byteharbor-isolation-test', TEST_BOT));
    assert.equal(started[1].authDir, path.join('/tmp/nexabot-byteharbor-isolation-test', MAIN_BOT));
    assert.equal(started[0].resetAuth, false);
    assert.equal(started[1].resetAuth, false);
    assert.equal(sessionManager.getSession(TEST_BOT).status, 'starting');
    assert.equal(sessionManager.getSession(MAIN_BOT).status, 'starting');
  } finally {
    if (previousSecret === undefined) delete process.env.BYTEHARBOR_TRIAL_PHONE_HMAC_SECRET;
    else process.env.BYTEHARBOR_TRIAL_PHONE_HMAC_SECRET = previousSecret;
    await sessionManager.stopSession(TEST_BOT);
    await sessionManager.stopSession(MAIN_BOT);
  }
});
