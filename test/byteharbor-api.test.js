'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { createRequestHandler } = require('../src/server');

const BOT_ID = '11111111-1111-4111-8111-111111111111';

function makeRequest({ authorization, method = 'GET', url = '/integrations/byteharbor/v1/bots/' + BOT_ID } = {}) {
  return {
    method,
    url,
    headers: { ...(authorization ? { authorization } : {}) },
    on() {}
  };
}

function makeResponse() {
  return {
    statusCode: null,
    headers: {},
    body: '',
    writeHead(status, headers = {}) {
      this.statusCode = status;
      this.headers = headers;
    },
    setHeader(name, value) {
      this.headers[name] = value;
    },
    end(body = '') {
      this.body = body;
    }
  };
}

function makeService(overrides = {}) {
  return {
    verifyAccessToken: async token => token === 'valid-token'
      ? { id: 'customer-1', email: 'customer@example.com' } : null,
    getCustomerBotForOwner: async () => ({
      id: BOT_ID,
      owner_id: 'customer-1',
      bot_name: 'My WhatsApp Bot',
      whatsapp_number: '233201234567',
      status: 'not_connected'
    }),
    getSubscriptionForOwner: async () => ({
      plan_name: 'WhatsApp Basic',
      status: 'active',
      renewal_at: '2027-01-21T00:00:00Z'
    }),
    ...overrides
  };
}

async function invoke(handler, request) {
  const response = makeResponse();
  await handler(request, response);
  return { response, data: JSON.parse(response.body || '{}') };
}

test('ByteHarbor bot endpoint rejects missing or invalid authentication', async () => {
  const handler = createRequestHandler({ byteHarborService: makeService() });
  const { response, data } = await invoke(handler, makeRequest({ authorization: 'Bearer invalid-token' }));
  assert.equal(response.statusCode, 401);
  assert.equal(data.success, false);
});

test('ByteHarbor bot endpoint returns 503 when integration is not configured', async () => {
  const handler = createRequestHandler();
  const { response } = await invoke(handler, makeRequest({ authorization: 'Bearer valid-token' }));
  assert.equal(response.statusCode, 503);
});

test('ByteHarbor bot endpoint scopes lookup to the authenticated owner', async () => {
  let lookup;
  const service = makeService({
    getCustomerBotForOwner: async (...args) => {
      lookup = args;
      return null;
    }
  });
  const handler = createRequestHandler({ byteHarborService: service });
  const { response, data } = await invoke(handler, makeRequest({ authorization: 'Bearer valid-token' }));
  assert.equal(response.statusCode, 404);
  assert.deepEqual(lookup, [BOT_ID, 'customer-1']);
  assert.equal(data.success, false);
});

test('ByteHarbor bot endpoint returns only the owned bot and active subscription summary', async () => {
  let subscriptionOwner;
  const service = makeService({
    getSubscriptionForOwner: async ownerId => {
      subscriptionOwner = ownerId;
      return {
        plan_name: 'WhatsApp Basic',
        status: 'active',
        renewal_at: '2027-01-21T00:00:00Z',
        provider: 'paystack'
      };
    }
  });
  const handler = createRequestHandler({ byteHarborService: service });
  const { response, data } = await invoke(handler, makeRequest({ authorization: 'Bearer valid-token' }));
  assert.equal(response.statusCode, 200);
  assert.equal(subscriptionOwner, 'customer-1');
  assert.deepEqual(data.bot, {
    id: BOT_ID,
    name: 'My WhatsApp Bot',
    status: 'not_connected',
    whatsappNumber: '233201234567'
  });
  assert.deepEqual(data.subscription, {
    planName: 'WhatsApp Basic',
    status: 'active',
    renewalAt: '2027-01-21T00:00:00Z'
  });
});


test('ByteHarbor pairing start is owner-scoped and creates a tokenless integration session', async () => {
  const previousSecret = process.env.BYTEHARBOR_TRIAL_PHONE_HMAC_SECRET;
  process.env.BYTEHARBOR_TRIAL_PHONE_HMAC_SECRET = 'test-secret-with-at-least-32-characters';
  let registered;
  let started;
  let authenticated;
  const accountService = {
    registerIntegrationAccount: async (phone, id) => {
      registered = { phone, id };
      return { created: true, account: { id, phoneNumber: phone, status: 'pairing_pending' } };
    }
  };
  const sessionManager = {
    getSession: () => null,
    startSession: async options => {
      started = options;
      return { accountId: options.accountId, status: 'waiting_for_pairing' };
    }
  };
  const service = makeService({
    getCustomerBotForOwner: async (id, ownerId) => ({
      id, owner_id: ownerId, bot_name: 'My Bot', whatsapp_number: '0201234567'
    })
  });
  const handler = createRequestHandler({
    byteHarborService: service,
    accountService,
    sessionManager,
    createCommandEngine: () => ({ handle() {} })
  });
  try {
    const { response, data } = await invoke(handler, makeRequest({
      method: 'POST',
      url: '/integrations/byteharbor/v1/bots/' + BOT_ID + '/pairing/start',
      authorization: 'Bearer valid-token'
    }));
    assert.equal(response.statusCode, 202);
    assert.equal(data.success, true);
    assert.deepEqual(registered, { phone: '233201234567', id: BOT_ID });
    assert.equal(started.accountId, BOT_ID);
    assert.equal(typeof started.onAuthenticated, 'function');
    let confirmation;
    service.confirmPairingAndClaimTrial = async value => {
      confirmation = value;
      return [{ trial_activated: true, trial_expires_at: '2027-01-01T00:00:00Z', reason: 'trial_activated' }];
    };
    service.getSubscriptionForOwner = async () => null;
    await started.onAuthenticated();
    assert.equal(confirmation.botId, BOT_ID);
    assert.equal(confirmation.nexabotAccountId, BOT_ID);
    assert.equal(confirmation.verifiedPhone, '233201234567');
    assert.equal(confirmation.phoneHash, crypto.createHmac('sha256', process.env.BYTEHARBOR_TRIAL_PHONE_HMAC_SECRET).update('233201234567', 'utf8').digest('hex'));
  } finally {
    if (previousSecret === undefined) delete process.env.BYTEHARBOR_TRIAL_PHONE_HMAC_SECRET;
    else process.env.BYTEHARBOR_TRIAL_PHONE_HMAC_SECRET = previousSecret;
  }
});
