'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createSessionManager } = require('../src/session-manager');

const ACCOUNT_ID = '11111111-1111-4111-8111-111111111111';

test('session status exposes pairing readiness only after initialization', async () => {
  let finishStartup;
  const client = { async destroy() {} };
  const manager = createSessionManager({
    startWhatsApp: () => new Promise(resolve => {
      finishStartup = () => resolve(client);
    })
  });

  const startup = manager.startSession({
    accountId: ACCOUNT_ID,
    commandEngine: { handle: async () => {} }
  });

  assert.equal(manager.getSession(ACCOUNT_ID).pairingReady, false);
  assert.equal(manager.getClient(ACCOUNT_ID), null);

  finishStartup();
  await startup;

  assert.equal(manager.getSession(ACCOUNT_ID).pairingReady, true);
  assert.equal(manager.getClient(ACCOUNT_ID), client);
});
