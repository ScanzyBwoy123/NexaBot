'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {
  createRequestHandler,
  isByteHarborEntitled,
  reconcileByteHarborEntitlements
} = require('../src/server');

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


test('ByteHarbor pairing start stops an existing connected session when entitlement has expired', async () => {
  const previousSecret = process.env.BYTEHARBOR_TRIAL_PHONE_HMAC_SECRET;
  process.env.BYTEHARBOR_TRIAL_PHONE_HMAC_SECRET = 'test-secret-with-at-least-32-characters';
  const stopped = [];
  const statusUpdates = [];
  let started = false;
  const handler = createRequestHandler({
    byteHarborService: makeService({
      getCustomerBotForOwner: async (id, ownerId) => ({
        id, owner_id: ownerId, whatsapp_number: '233201234567',
        trial_expires_at: '2026-12-20T00:00:00Z'
      }),
      getSubscriptionForOwner: async () => null,
      updateCustomerBotStatus: async (id, status) => statusUpdates.push([id, status])
    }),
    accountService: {
      registerIntegrationAccount: async (phone, id) => ({
        account: { id, phoneNumber: phone }
      })
    },
    sessionManager: {
      getSession: () => ({ status: 'connected' }),
      stopSession: async id => { stopped.push(id); },
      startSession: async () => { started = true; }
    },
    createCommandEngine: () => ({})
  });
  try {
    const { response, data } = await invoke(handler, makeRequest({
      method: 'POST',
      url: '/integrations/byteharbor/v1/bots/' + BOT_ID + '/pairing/start',
      authorization: 'Bearer valid-token'
    }));
    assert.equal(response.statusCode, 403);
    assert.equal(data.success, false);
    assert.deepEqual(stopped, [BOT_ID]);
    assert.deepEqual(statusUpdates, [[BOT_ID, 'stopped']]);
    assert.equal(started, false);
  } finally {
    if (previousSecret === undefined) delete process.env.BYTEHARBOR_TRIAL_PHONE_HMAC_SECRET;
    else process.env.BYTEHARBOR_TRIAL_PHONE_HMAC_SECRET = previousSecret;
  }
});

test('ByteHarbor entitlement accepts an unexpired trial or active paid subscription', () => {
  const now = Date.parse('2026-12-21T12:00:00Z');
  assert.equal(isByteHarborEntitled({ trial_expires_at: '2026-12-22T12:00:00Z' }, null, now), true);
  assert.equal(isByteHarborEntitled({ trial_expires_at: '2026-12-20T12:00:00Z' }, null, now), false);
  assert.equal(isByteHarborEntitled({}, { status: 'active', renewal_at: '2026-12-22T12:00:00Z' }, now), true);
  assert.equal(isByteHarborEntitled({}, { status: 'active', renewal_at: '2026-12-20T12:00:00Z' }, now), false);
  assert.equal(isByteHarborEntitled({}, { status: 'active', renewal_at: null }, now), true);
  assert.equal(isByteHarborEntitled({}, { status: 'cancelled', renewal_at: null }, now), false);
});

test('ByteHarbor entitlement reconciliation stops only mapped sessions without access', async () => {
  const stopped = [];
  const statusUpdates = [];
  const result = await reconcileByteHarborEntitlements({
    byteHarborService: {
      listMappedCustomerBots: async () => [{
        id: BOT_ID,
        owner_id: 'customer-1',
        nexabot_account_id: '22222222-2222-4222-8222-222222222222',
        paired_at: '2026-12-21T10:00:00Z',
        trial_expires_at: '2026-12-20T10:00:00Z'
      }],
      getSubscriptionForOwner: async () => ({ status: 'expired', renewal_at: null }),
      updateCustomerBotStatus: async (botId, status) => statusUpdates.push([botId, status])
    },
    sessionManager: {
      getSession: accountId => accountId === '22222222-2222-4222-8222-222222222222' ? {} : null,
      stopSession: async accountId => { stopped.push(accountId); return true; }
    }
  });
  assert.deepEqual(result, { checked: 1, stopped: 1 });
  assert.deepEqual(stopped, ['22222222-2222-4222-8222-222222222222']);
  assert.deepEqual(statusUpdates, [[BOT_ID, 'stopped']]);
});


test('restores a paired ByteHarbor session from its persistent auth directory', async () => {
  const accountId = '22222222-2222-4222-8222-222222222222';
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'nexabot-byteharbor-'));
  const authDir = path.join(root, accountId, 'baileys');
  await fs.mkdir(authDir, { recursive: true });
  await fs.writeFile(path.join(authDir, 'creds.json'), JSON.stringify({
    me: { id: '233201234567@s.whatsapp.net' }
  }));

  let startedOptions;
  const statuses = [];
  try {
    const result = await require('../src/server').restoreByteHarborSessions({
      authRootDir: root,
      byteHarborService: {
        listMappedCustomerBots: async () => [{
          id: BOT_ID,
          owner_id: 'customer-1',
          whatsapp_number: '233201234567',
          nexabot_account_id: accountId,
          paired_at: '2026-12-21T10:00:00Z',
          trial_expires_at: '2026-12-22T10:00:00Z'
        }],
        getSubscriptionForOwner: async () => null,
        getCustomerBotForOwner: async () => ({
          id: BOT_ID,
          owner_id: 'customer-1',
          trial_expires_at: '2026-12-22T10:00:00Z'
        }),
        updateCustomerBotStatus: async (id, status) => statuses.push([id, status])
      },
      accountService: {
        registerIntegrationAccount: async (phone, id) => ({
          created: false,
          account: { id, phoneNumber: phone }
        })
      },
      sessionManager: {
        getSession: () => null,
        startSession: async options => { startedOptions = options; return { status: 'starting' }; }
      },
      createCommandEngine: ({ account }) => {
        assert.equal(account.id, accountId);
        assert.equal(account.phoneNumber, '233201234567');
        return { handle: async () => {} };
      }
    });

    assert.deepEqual(result, { started: 1, skipped: 0 });
    assert.equal(typeof startedOptions.onAuthenticated, 'function');
    assert.equal(await startedOptions.onAuthenticated(), true);
    assert.deepEqual(statuses, [[BOT_ID, 'connected']]);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});
