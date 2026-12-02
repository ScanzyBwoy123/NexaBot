'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');
const test = require('node:test');

const ACCOUNT_ID = 'f7d2c2cb-ea19-42de-a2ed-1de467a65624';

test('session manager can restart an auth-failed account with explicit credential reset', async () => {
  const { createSessionManager } = require('../src/session-manager');
  const calls = [];
  const clients = [];
  const manager = createSessionManager({
    authRootDir: os.tmpdir(),
    startWhatsApp: async options => {
      calls.push(options);
      const client = {
        pairingReady: clients.length > 0,
        destroyed: false,
        async destroy() { this.destroyed = true; }
      };
      clients.push(client);
      return client;
    }
  });

  await manager.startSession({
    accountId: ACCOUNT_ID,
    commandEngine: { handle: async () => {} }
  });
  assert.equal(manager.getSession(ACCOUNT_ID).pairingReady, false);

  const result = await manager.restartSession({
    accountId: ACCOUNT_ID,
    commandEngine: { handle: async () => {} },
    resetAuth: true
  });

  assert.equal(clients[0].destroyed, true);
  assert.equal(calls.length, 2);
  assert.equal(calls[1].resetAuth, true);
  assert.equal(result.accountId, ACCOUNT_ID);
  assert.equal(manager.getSession(ACCOUNT_ID).pairingReady, true);
  await manager.stopSession(ACCOUNT_ID);
});

test('explicit credential reset backs up existing Baileys files before creating fresh auth state', async () => {
  const originalLoad = Module._load;
  const modulePath = require.resolve('../src/whatsapp');
  const { EventEmitter } = require('node:events');
  const authRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'nexabot-pairing-recovery-'));
  const authDir = path.join(authRoot, 'account');
  const baileysDir = path.join(authDir, 'baileys');
  await fs.mkdir(baileysDir, { recursive: true });
  await fs.writeFile(path.join(baileysDir, 'creds.json'), '{"registered":true}');
  await fs.mkdir(path.join(baileysDir, 'app-state-sync'), { recursive: true });
  await fs.writeFile(path.join(baileysDir, 'app-state-sync', 'key-1.json'), '{"key":"preserve-me"}');
  const sockets = [];

  const mockedBaileys = {
    default: socketOptions => {
      const socket = { ev: new EventEmitter(), end() {} };
      socket.options = socketOptions;
      sockets.push(socket);
      return socket;
    },
    useMultiFileAuthState: async () => ({
      state: { creds: { registered: false }, keys: {} },
      saveCreds: async () => {}
    }),
    fetchLatestBaileysVersion: async () => ({ version: [2, 3000, 1] }),
    DisconnectReason: { loggedOut: 401 },
    Browsers: { macOS: name => ['Mac OS', name, ''] }
  };

  delete require.cache[modulePath];
  Module._load = function (request, parent, isMain) {
    if (request === '@whiskeysockets/baileys') return mockedBaileys;
    if (request === 'pino') return () => ({ level: 'silent' });
    return originalLoad.call(this, request, parent, isMain);
  };

  try {
    const whatsapp = require('../src/whatsapp');
    await whatsapp.createWhatsAppClient({
      authDir,
      clientId: 'recovery-test',
      resetAuth: true
    });

    const backupRoot = path.join(authDir, 'baileys-backups');
    const backupDirectories = await fs.readdir(backupRoot);
    assert.equal(backupDirectories.length, 1);
    const backedUpCredentials = await fs.readFile(
      path.join(backupRoot, backupDirectories[0], 'creds.json'),
      'utf8'
    );
    assert.equal(backedUpCredentials, '{"registered":true}');
    const backedUpNestedKey = await fs.readFile(
      path.join(backupRoot, backupDirectories[0], 'app-state-sync', 'key-1.json'),
      'utf8'
    );
    assert.equal(backedUpNestedKey, '{"key":"preserve-me"}');
    assert.deepEqual(await fs.readdir(baileysDir), []);
    assert.equal(sockets.length, 1);
    assert.deepEqual(sockets[0].options.auth.creds, { registered: false });
  } finally {
    Module._load = originalLoad;
    delete require.cache[modulePath];
    await fs.rm(authRoot, { recursive: true, force: true });
  }
});
