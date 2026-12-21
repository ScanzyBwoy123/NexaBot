'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const Module = require('node:module');
function createMockCommandEngine(handle) {
  function normalizeId(id) {
    const value = String(id ?? '').trim().toLowerCase();

    if (!value) return '';

    const match = value.match(/^([^@]+)@([a-z0-9.-]+)$/);

    if (match) {
      const identifier = match[1].replace(/\D/g, '');
      const server = match[2];

      if (server === 'c.us') return identifier;

      return identifier ? `${identifier}@${match[2]}` : '';
    }

    return value.replace(/\D/g, '');
  }

  const developerIds = new Set([
    '233241234567',
    '123456789012345@lid',
    '987654321098765@lid'
  ]);

  const deployerId = '';

  return {
    normalizeId,
    developerIds,
    deployerId,

    authorizer: {
      authorize(senderId) {
        const sender = normalizeId(senderId);
        const isDeveloper = Boolean(
          sender && developerIds.has(sender)
        );
        const isDeployer = Boolean(
          sender && deployerId && sender === deployerId
        );

        return {
          allowed: isDeveloper || isDeployer,
          isDeveloper,
          isDeployer,
          role: isDeveloper
            ? 'developer'
            : isDeployer
              ? 'deployer'
              : 'unauthorized',
          sender
        };
      }
    },

    handle
  };
}
test('Baileys client uses a separate NexaBot authentication directory', async () => {
  const originalLoad = Module._load;
  let capturedOptions;
  let authDirectory;
  const testAuthRoot = path.join(require('node:os').tmpdir(), 'nexabot-baileys-test-' + process.pid);
  const { EventEmitter } = require('node:events');
  const socket = { ev: new EventEmitter() };

  try {
    Module._load = function (request, parent, isMain) {
      if (request === '@whiskeysockets/baileys') {
        return {
          default: options => {
            capturedOptions = options;
            return socket;
          },
          fetchLatestBaileysVersion: async () => ({ version: [2, 3000, 1043857760], isLatest: true }),
          useMultiFileAuthState: async directory => {
            authDirectory = directory;
            return {
              state: { creds: { registered: false }, keys: {} },
              saveCreds: async () => {}
            };
          },
          DisconnectReason: { loggedOut: 401 },
          Browsers: { macOS: name => ['Mac OS', name, ''] }
        };
      }
      if (request === 'pino') return options => ({ level: options.level });
      return originalLoad.call(this, request, parent, isMain);
    };

    const modulePath = require.resolve('../src/whatsapp');
    delete require.cache[modulePath];
    const { createWhatsAppClient } = require('../src/whatsapp');
    const client = await createWhatsAppClient({
      authDir: testAuthRoot,
      clientId: 'nexabot-test'
    });

    assert.equal(client, socket);
    assert.equal(
      authDirectory,
      path.join(testAuthRoot, 'baileys')
    );
    assert.equal(capturedOptions.logger.level, 'warn');
    assert.deepEqual(capturedOptions.version, [2, 3000, 1043857760]);
    assert.deepEqual(capturedOptions.browser, ['Ubuntu', 'Chrome', '20.0.04']);
    assert.equal(capturedOptions.printQRInTerminal, false);
    assert.equal(capturedOptions.markOnlineOnConnect, false);
    assert.equal(capturedOptions.syncFullHistory, false);
    assert.ok(capturedOptions.auth.creds);
  } finally {
    Module._load = originalLoad;
    await require('node:fs').promises.rm(testAuthRoot, { recursive: true, force: true });
    delete require.cache[require.resolve('../src/whatsapp')];
  }
});

test('Baileys uses the dynamically resolved WhatsApp Web version', async () => {
  const mock = loadWhatsAppWithBaileysMock({
    fetchLatestBaileysVersion: async () => ({ version: [2, 3000, 123456789], isLatest: true })
  });
  const authRoot = path.join(require('node:os').tmpdir(), 'nexabot-version-test-' + process.pid);
  try {
    await mock.whatsapp.createWhatsAppClient({ authDir: authRoot });
    assert.deepEqual(mock.sockets[0].options.version, [2, 3000, 123456789]);
  } finally {
    mock.cleanup();
    await require('node:fs').promises.rm(authRoot, { recursive: true, force: true });
  }
});

test('Baileys falls back to its bundled version when WhatsApp Web lookup fails', async () => {
  const mock = loadWhatsAppWithBaileysMock({
    fetchLatestBaileysVersion: async () => { throw new Error('Version endpoint unavailable'); }
  });
  const authRoot = path.join(require('node:os').tmpdir(), 'nexabot-version-fallback-test-' + process.pid);
  try {
    await mock.whatsapp.createWhatsAppClient({ authDir: authRoot });
    assert.equal(Object.hasOwn(mock.sockets[0].options, 'version'), false);
  } finally {
    mock.cleanup();
    await require('node:fs').promises.rm(authRoot, { recursive: true, force: true });
  }
});

test('Baileys version lookup times out and falls back without blocking socket creation', async () => {
  const mock = loadWhatsAppWithBaileysMock({
    fetchLatestBaileysVersion: () => new Promise(() => {})
  });
  const authRoot = path.join(require('node:os').tmpdir(), 'nexabot-version-timeout-test-' + process.pid);
  try {
    await mock.whatsapp.createWhatsAppClient({
      authDir: authRoot,
      versionLookupTimeoutMs: 10
    });
    assert.equal(Object.hasOwn(mock.sockets[0].options, 'version'), false);
  } finally {
    mock.cleanup();
    await require('node:fs').promises.rm(authRoot, { recursive: true, force: true });
  }
});

test('WhatsApp pairing requests a code using the supplied phone number', async () => {
  let receivedArguments;

  const client = {
    async requestPairingCode(...args) {
      receivedArguments = args;
      return '12345678';
    }
  };

  const { requestPairingCode } = require('../src/whatsapp');

  const code = await requestPairingCode(client, '+233 24 123 4567');

  assert.equal(code, '12345678');
  assert.deepEqual(receivedArguments, ['233241234567']);
});
test('WhatsApp event handlers respond to all connection events including pairing code', () => {
  const { EventEmitter } = require('node:events');
  const { registerWhatsAppEvents } = require('../src/whatsapp');

  const client = new EventEmitter();
  const received = {};

  registerWhatsAppEvents(client, {
    onQR: qr => received.qr = qr,
    onCode: code => received.code = code,
    onAuthenticated: () => received.authenticated = true,
    onReady: () => received.ready = true,
    onAuthFailure: message => received.authFailure = message,
    onDisconnected: reason => received.disconnected = reason
  });

  client.emit('qr', 'test-qr-code');
  client.emit('code', '12345678');
  client.emit('authenticated');
  client.emit('ready');
  client.emit('auth_failure', 'test authentication error');
  client.emit('disconnected', 'test disconnection');

  assert.deepEqual(received, {
    qr: 'test-qr-code',
    code: '12345678',
    authenticated: true,
    ready: true,
    authFailure: 'test authentication error',
    disconnected: 'test disconnection'
  });
});
test('WhatsApp message handler forwards valid messages and ignores invalid ones', async () => {
  const { EventEmitter } = require('node:events');
  const { registerMessageHandler } = require('../src/whatsapp');

  const client = new EventEmitter();
  const received = [];

  const commandEngine = createMockCommandEngine(async data => {
  received.push(data);
});

  registerMessageHandler(client, commandEngine);

  const handler = client.listeners('message')[0];

  const message = {
    fromMe: false,
    author: '233241234567@c.us',
    from: '120363000000000000@g.us',
    body: '.ping',
    reply: async response => response
  };

  await handler(message);

  assert.equal(received.length, 1);
  assert.equal(received[0].text, '.ping');
  assert.equal(received[0].senderId, '233241234567@c.us');
  assert.equal(received[0].chatId, '120363000000000000@g.us');
  assert.equal(typeof received[0].reply, 'function');

  await handler({ ...message, fromMe: true });
  await handler({ ...message, author: '', from: '' });
  await handler({ ...message, body: 123 });

  assert.equal(received.length, 1);
});
test('WhatsApp message handler uses message.from when message.author is missing', async () => {
  const { EventEmitter } = require('node:events');
  const { registerMessageHandler } = require('../src/whatsapp');

  const client = new EventEmitter();
  let received;

  const commandEngine = createMockCommandEngine(async data => {
  received = data;
});

  registerMessageHandler(client, commandEngine);

  const handler = client.listeners('message')[0];

  await handler({
    fromMe: false,
    from: '233241234567@c.us',
    body: '.ping',
    reply: async response => response
  });

  assert.ok(received);
  assert.equal(received.senderId, '233241234567@c.us');
  assert.equal(received.text, '.ping');
});
test('WhatsApp message handler sends replies through the original message', async () => {
  const { EventEmitter } = require('node:events');
  const { registerMessageHandler } = require('../src/whatsapp');

  const client = new EventEmitter();
  let received;

  const commandEngine = createMockCommandEngine(async data => {
  received = data;
});

  registerMessageHandler(client, commandEngine);

  let replyText;

  const message = {
    fromMe: false,
    from: '233241234567@c.us',
    body: '.ping',
    reply: async response => {
      replyText = response;
      return 'reply-sent';
    }
  };

  const handler = client.listeners('message')[0];

  await handler(message);

  const result = await received.reply('Pong!');

  assert.equal(replyText, 'Pong!');
  assert.equal(result, 'reply-sent');
});
test('Baileys command replies are sent without quoted original messages', async () => {
  const { EventEmitter } = require('node:events');
  const { registerMessageHandler } = require('../src/whatsapp');
  const ev = new EventEmitter();
  let sentArguments;
  const client = {
    ev,
    sendMessage: async (...args) => {
      sentArguments = args;
      return { key: { id: 'unquoted-command-reply' } };
    }
  };
  const response = {
    text: 'Command response',
    mentions: ['233241234567@s.whatsapp.net']
  };
  const commandEngine = createMockCommandEngine(async data => {
    await data.reply(response);
  });

  registerMessageHandler(client, commandEngine);
  ev.emit('messages.upsert', {
    type: 'notify',
    messages: [{
      key: {
        remoteJid: '233241234567@s.whatsapp.net',
        fromMe: false,
        id: 'incoming-command'
      },
      message: { conversation: '.menu' }
    }]
  });

  await new Promise(resolve => setImmediate(resolve));
  await new Promise(resolve => setImmediate(resolve));

  assert.ok(sentArguments);
  assert.equal(sentArguments.length, 2, 'sendMessage must not receive quoted-message options');
  assert.equal(sentArguments[0], '233241234567@s.whatsapp.net');
  assert.deepEqual(sentArguments[1], response);
});

test('WhatsApp message handler propagates reply failures', async () => {
  const { EventEmitter } = require('node:events');
  const { registerMessageHandler } = require('../src/whatsapp');

  const client = new EventEmitter();
  let received;

  const commandEngine = createMockCommandEngine(async data => {
  received = data;
});
  registerMessageHandler(client, commandEngine);

  const message = {
    fromMe: false,
    from: '233241234567@c.us',
    body: '.ping',
    reply: async () => {
      throw new Error('WhatsApp reply failed');
    }
  };

  const handler = client.listeners('message')[0];

  await handler(message);

  await assert.rejects(
    received.reply('Pong!'),
    {
      message: 'WhatsApp reply failed'
    }
  );
});
test('WhatsApp message handler reports command-processing errors', async () => {
  const { EventEmitter } = require('node:events');
  const { registerMessageHandler } = require('../src/whatsapp');

  const client = new EventEmitter();
  const expectedError = new Error('Command processing failed');

  let receivedError;
  let receivedMessage;

  const commandEngine = createMockCommandEngine(async () => {
  throw expectedError;
});

  registerMessageHandler(client, commandEngine, {
    onError: (error, message) => {
      receivedError = error;
      receivedMessage = message;
    }
  });

  const message = {
    fromMe: false,
    from: '233241234567@c.us',
    body: '.ping',
    reply: async response => response
  };

  const handler = client.listeners('message')[0];

  await handler(message);

  assert.equal(receivedError, expectedError);
  assert.equal(receivedMessage, message);
});
test('WhatsApp message handler contains errors thrown by the error callback', async () => {
  const { EventEmitter } = require('node:events');
  const { registerMessageHandler } = require('../src/whatsapp');

  const client = new EventEmitter();

  const commandEngine = createMockCommandEngine(async () => {
  throw new Error('Command processing failed');
});

  let callbackCalled = false;

  registerMessageHandler(client, commandEngine, {
    onError: () => {
      callbackCalled = true;
      throw new Error('Error callback failed');
    }
  });

  const message = {
    fromMe: false,
    from: '233241234567@c.us',
    body: '.ping',
    reply: async response => response
  };

  const handler = client.listeners('message')[0];

  await assert.doesNotReject(handler(message));

  assert.equal(callbackCalled, true);
});
test('WhatsApp message handler preserves LID sender identities', async () => {
  const { EventEmitter } = require('node:events');
  const { registerMessageHandler } = require('../src/whatsapp');

  const client = new EventEmitter();
  const received = [];

  const commandEngine = createMockCommandEngine(async data => {
  received.push(data);
});

  registerMessageHandler(client, commandEngine);

  const handler = client.listeners('message')[0];

  await handler({
    fromMe: false,
    author: '123456789012345@lid',
    from: '120363000000000000@g.us',
    body: '.ping'
  });

  await handler({
    fromMe: false,
    from: '987654321098765@lid',
    body: '.ping'
  });

  assert.equal(received.length, 2);
  assert.equal(received[0].senderId, '123456789012345@lid');
  assert.equal(received[1].senderId, '987654321098765@lid');
});
test('WhatsApp message handler resolves a valid LID to its phone identity', async () => {
  const { EventEmitter } = require('node:events');
  const { registerMessageHandler } = require('../src/whatsapp');

  const client = new EventEmitter();

  client.getContactLidAndPhone = async ids => {
    assert.deepEqual(ids, ['123456789012345@lid']);

    return [{
      lid: '123456789012345@lid',
      pn: '233241234567@c.us'
    }];
  };

  let received;
registerMessageHandler(client, createMockCommandEngine(async data => {
  received = data;
}));

  await client.listeners('message')[0]({
    fromMe: false,
    author: '123456789012345@lid',
    from: '120363000000000000@g.us',
    body: '.ping'
  });

  assert.equal(received.senderId, '233241234567@c.us');
  assert.equal(received.originalSenderId, '123456789012345@lid');
});

test('WhatsApp message handler preserves LID when identity lookup fails', async () => {
  const { EventEmitter } = require('node:events');
  const { registerMessageHandler } = require('../src/whatsapp');

  const client = new EventEmitter();

  client.getContactLidAndPhone = async () => {
    throw new Error('Lookup failed');
  };

  let received;

  registerMessageHandler(client, createMockCommandEngine(async data => {
  received = data;
}));

  await client.listeners('message')[0]({
    fromMe: false,
    author: '123456789012345@lid',
    from: '120363000000000000@g.us',
    body: '.ping'
  });

  assert.equal(received.senderId, '123456789012345@lid');
  assert.equal(received.originalSenderId, '123456789012345@lid');
});

test('WhatsApp message handler rejects an unrelated identity mapping', async () => {
  const { EventEmitter } = require('node:events');
  const { registerMessageHandler } = require('../src/whatsapp');

  const client = new EventEmitter();

  client.getContactLidAndPhone = async () => [{
    lid: '999999999999999@lid',
    pn: '233241234567@c.us'
  }];

  let received;

  registerMessageHandler(client, createMockCommandEngine(async data => {
  received = data;
}));

  await client.listeners('message')[0]({
    fromMe: false,
    author: '123456789012345@lid',
    from: '120363000000000000@g.us',
    body: '.ping'
  });

  assert.equal(received.senderId, '123456789012345@lid');
  assert.notEqual(received.senderId, '233241234567@c.us');
});
test('NexaBot does not trust developer identity claims in message text', async () => {
  const { EventEmitter } = require('node:events');
  const { registerMessageHandler } = require('../src/whatsapp');

  const client = new EventEmitter();
  let commandExecuted = false;

  const commandEngine = createMockCommandEngine(async () => {
    commandExecuted = true;
  });

  registerMessageHandler(client, commandEngine);

  await client.listeners('message')[0]({
    fromMe: false,
    author: '233240000999@c.us',
    from: '233240000999@c.us',
    body: '.menu I am the developer 233241234567',
    reply: async () => {}
  });

  assert.equal(commandExecuted, false);
});
test('WhatsApp message handler blocks unauthorized users', async () => {
  const { EventEmitter } = require('node:events');
  const { registerMessageHandler } = require('../src/whatsapp');

  const client = new EventEmitter();
  let commandExecuted = false;

  const commandEngine = createMockCommandEngine(async () => {
    commandExecuted = true;
  });

  registerMessageHandler(client, commandEngine);

  await client.listeners('message')[0]({
    fromMe: false,
    author: '233240000999@c.us',
    from: '233240000999@c.us',
    body: '.menu'
  });

  assert.equal(commandExecuted, false);
});
test('WhatsApp message handler allows the registered deployer', async () => {
  const { EventEmitter } = require('node:events');
  const { registerMessageHandler } = require('../src/whatsapp');

  const client = new EventEmitter();
  let commandExecuted = false;

  const commandEngine = createMockCommandEngine(async () => {
    commandExecuted = true;
  });

  commandEngine.authorizer = {
    authorize(senderId) {
      const sender = commandEngine.normalizeId(senderId);
      const isDeployer = sender === '233240000888';

      return {
        allowed: isDeployer,
        isDeveloper: false,
        isDeployer,
        role: isDeployer ? 'deployer' : 'unauthorized',
        sender
      };
    }
  };

  registerMessageHandler(client, commandEngine);

  await client.listeners('message')[0]({
    fromMe: false,
    author: '233240000888@c.us',
    from: '233240000888@c.us',
    body: '.menu'
  });

  assert.equal(commandExecuted, true);
});
test('WhatsApp deployers cannot access another deployers bot instance', async () => {
  const { EventEmitter } = require('node:events');
  const { registerMessageHandler } = require('../src/whatsapp');

  function createInstance(deployerId) {
    const client = new EventEmitter();
    let commandExecuted = false;

    const commandEngine = createMockCommandEngine(async () => {
      commandExecuted = true;
    });

    commandEngine.authorizer = {
      authorize(senderId) {
        const sender = commandEngine.normalizeId(senderId);
        const isDeployer = sender === deployerId;

        return {
          allowed: isDeployer,
          isDeveloper: false,
          isDeployer,
          role: isDeployer ? 'deployer' : 'unauthorized',
          sender
        };
      }
    };

    registerMessageHandler(client, commandEngine);

    return { client, wasExecuted: () => commandExecuted };
  }

  const botA = createInstance('233240000888');
  const botB = createInstance('233240000777');

  await botA.client.listeners('message')[0]({
    fromMe: false,
    author: '233240000777@c.us',
    from: '233240000777@c.us',
    body: '.menu'
  });

  await botB.client.listeners('message')[0]({
    fromMe: false,
    author: '233240000777@c.us',
    from: '233240000777@c.us',
    body: '.menu'
  });

  assert.equal(botA.wasExecuted(), false);
  assert.equal(botB.wasExecuted(), true);
});
test('real NexaBot instances enforce separate deployer identities', async () => {
  const { EventEmitter } = require('node:events');
  const { registerMessageHandler } = require('../src/whatsapp');
  const { createNexaBot } = require('../src');

  function createInstance(deployerId) {
    const client = new EventEmitter();
    const replies = [];

    const commandEngine = createNexaBot({
      developerIds: [],
      deployerId
    });

    registerMessageHandler(client, commandEngine);

    return {
      client,
      replies
    };
  }

  const botA = createInstance('233240000888');
  const botB = createInstance('233240000777');

  const message = {
    fromMe: false,
    author: '233240000777@c.us',
    from: '233240000777@c.us',
    body: '.menu',
    reply: async response => {
      botB.replies.push(response);
    }
  };

  await botA.client.listeners('message')[0]({
    ...message,
    reply: async response => {
      botA.replies.push(response);
    }
  });

  await botB.client.listeners('message')[0](message);

  assert.equal(botA.replies.length, 0);
  assert.equal(botB.replies.length, 1);
  assert.match(botB.replies[0], /NexaBot Command Menu/);
});
test('NexaBot prevents one deployer from using another bot own inbox', async () => {
  const { EventEmitter } = require('node:events');
  const { registerMessageHandler } = require('../src/whatsapp');
  const { createNexaBot } = require('../src');

  const client = new EventEmitter();

  client.info = {
    wid: {
      _serialized: '233240000777@c.us'
    }
  };

  let commandExecuted = false;

  const commandEngine = createNexaBot({
    developerIds: [],
    deployerId: '233240000888'
  });

  const originalHandle = commandEngine.handle.bind(commandEngine);

  commandEngine.handle = async context => {
    commandExecuted = true;
    return originalHandle(context);
  };

  registerMessageHandler(client, commandEngine);

  client.emit('message_create', {
    fromMe: true,
    from: '233240000777@c.us',
    body: '.menu',
    reply: async () => {}
  });

  await new Promise(resolve => setImmediate(resolve));

  assert.equal(commandExecuted, false);
});
test('NexaBot developer has access to every bot instance', async () => {
  const { EventEmitter } = require('node:events');
  const { registerMessageHandler } = require('../src/whatsapp');
  const { createNexaBot } = require('../src');

  function createInstance(deployerId) {
    const client = new EventEmitter();
    const replies = [];

    const commandEngine = createNexaBot({
      developerIds: ['233241234567'],
      deployerId
    });

    registerMessageHandler(client, commandEngine);

    return { client, replies };
  }

  const botA = createInstance('233240000888');
  const botB = createInstance('233240000777');

  const developerMessage = {
    fromMe: false,
    author: '233241234567@c.us',
    from: '233241234567@c.us',
    body: '.menu'
  };

  await botA.client.listeners('message')[0]({
    ...developerMessage,
    reply: async response => botA.replies.push(response)
  });

  await botB.client.listeners('message')[0]({
    ...developerMessage,
    reply: async response => botB.replies.push(response)
  });

  assert.equal(botA.replies.length, 1);
  assert.equal(botB.replies.length, 1);
  assert.match(botA.replies[0], /NexaBot Command Menu/);
  assert.match(botB.replies[0], /NexaBot Command Menu/);
});
test('NexaBot deployer inbox commands stay isolated to their own bot instance', async () => {
  const { EventEmitter } = require('node:events');
  const { registerMessageHandler } = require('../src/whatsapp');
  const { createNexaBot } = require('../src');

  function createInstance(deployerId) {
    const client = new EventEmitter();
    client.info = {
      wid: {
        _serialized: `${deployerId}@c.us`
      }
    };

    const replies = [];
    const commandEngine = createNexaBot({
      developerIds: [],
      deployerId
    });

    registerMessageHandler(client, commandEngine);

    return { client, replies };
  }

  const botA = createInstance('233240000888');
  const botB = createInstance('233240000777');

  botA.client.emit('message_create', {
    fromMe: true,
    from: '233240000888@c.us',
    body: '.menu',
    reply: async response => botA.replies.push(response)
  });

  await new Promise(resolve => setImmediate(resolve));

  assert.equal(botA.replies.length, 1);
  assert.equal(botB.replies.length, 0);
  assert.match(botA.replies[0], /NexaBot Command Menu/);
});
test('NexaBot processes a WhatsApp message through to its final reply', async () => {
  const { EventEmitter } = require('node:events');
  const { registerMessageHandler } = require('../src/whatsapp');
  const { createNexaBot } = require('../src');

  const client = new EventEmitter();
  const replies = [];

  const commandEngine = createNexaBot({
    developerIds: ['233241234567'],
    deployerId: '233240000888'
  });

  registerMessageHandler(client, commandEngine);

  client.emit('message', {
    fromMe: false,
    author: '233241234567@c.us',
    from: '233241234567@c.us',
    body: '.menu',
    reply: async response => replies.push(response)
  });

  await new Promise(resolve => setImmediate(resolve));

  assert.equal(replies.length, 1);
  assert.match(replies[0], /NexaBot Command Menu/);
});
test('NexaBot developer can use commands from their own WhatsApp inbox', async () => {
  const { EventEmitter } = require('node:events');
  const { registerMessageHandler } = require('../src/whatsapp');
  const { createNexaBot } = require('../src');

  const client = new EventEmitter();

  client.info = {
    wid: {
      user: '233241234567',
      _serialized: '233241234567@c.us'
    }
  };

  const replies = [];

  const commandEngine = createNexaBot({
    developerIds: ['233241234567'],
    deployerId: '233240000888'
  });

  registerMessageHandler(client, commandEngine);

  client.emit('message_create', {
    id: { _serialized: 'developer-test-message' },
    fromMe: true,
    from: '233241234567@c.us',
    to: '233241234567@c.us',
    body: '.menu',
    reply: async response => replies.push(response)
  });

  await new Promise(resolve => setImmediate(resolve));

  assert.equal(replies.length, 1);
  assert.match(replies[0], /NexaBot Command Menu/);
});
test('NexaBot deployer can use commands from their own WhatsApp inbox', async () => {
  const { EventEmitter } = require('node:events');
  const { registerMessageHandler } = require('../src/whatsapp');
  const { createNexaBot } = require('../src');

  const client = new EventEmitter();

  client.info = {
    wid: {
      user: '233240000888',
      _serialized: '233240000888@c.us'
    }
  };

  const replies = [];

  const commandEngine = createNexaBot({
    developerIds: [],
    deployerId: '233240000888'
  });

  registerMessageHandler(client, commandEngine);

  client.emit('message_create', {
    id: { _serialized: 'deployer-test-message' },
    fromMe: true,
    from: '233240000888@c.us',
    to: '233240000888@c.us',
    body: '.menu',
    reply: async response => replies.push(response)
  });

  await new Promise(resolve => setImmediate(resolve));

  assert.equal(replies.length, 1);
  assert.match(replies[0], /NexaBot Command Menu/);
});
test('NexaBot rejects spoofed deployer identity in an unauthorized inbox', async () => {
  const { EventEmitter } = require('node:events');
  const { registerMessageHandler } = require('../src/whatsapp');
  const { createNexaBot } = require('../src');

  const client = new EventEmitter();

  client.info = {
    wid: {
      _serialized: '233240000999@c.us'
    }
  };

  let commandExecuted = false;

  const commandEngine = createNexaBot({
    developerIds: [],
    deployerId: '233240000888'
  });

  const originalHandle = commandEngine.handle.bind(commandEngine);

  commandEngine.handle = async context => {
    commandExecuted = true;
    return originalHandle(context);
  };

  registerMessageHandler(client, commandEngine);

  client.emit('message_create', {
    fromMe: true,
    from: '233240000999@c.us',
    author: '233240000888@c.us',
    body: '.menu',
    reply: async () => {}
  });

  await new Promise(resolve => setImmediate(resolve));

  assert.equal(commandExecuted, false);
});
test('NexaBot ignores spoofed developer metadata in an unauthorized inbox', async () => {
  const { EventEmitter } = require('node:events');
  const { registerMessageHandler } = require('../src/whatsapp');

  const client = new EventEmitter();

  client.info = {
    wid: {
      _serialized: '233240000999@c.us'
    }
  };

  let commandExecuted = false;

  const commandEngine = createMockCommandEngine(async () => {
    commandExecuted = true;
  });

  registerMessageHandler(client, commandEngine);

  client.emit('message_create', {
    fromMe: true,
    from: '233240000999@c.us',
    author: '233241234567@c.us',
    body: '.menu',
    reply: async () => {}
  });

  await new Promise(resolve => setImmediate(resolve));

  assert.equal(commandExecuted, false);
});
test('NexaBot blocks unauthorized users from executing commands in their own inbox', async () => {
  const { EventEmitter } = require('node:events');
  const { registerMessageHandler } = require('../src/whatsapp');

  const client = new EventEmitter();

  client.info = {
    wid: {
      _serialized: '233240000999@c.us'
    }
  };

  let commandExecuted = false;

  const commandEngine = createMockCommandEngine(async () => {
    commandExecuted = true;
  });

  registerMessageHandler(client, commandEngine);

  client.emit('message_create', {
    id: { _serialized: 'unauthorized-inbox-test' },
    fromMe: true,
    from: '233240000999@c.us',
    body: '.menu',
    reply: async () => {}
  });

  await new Promise(resolve => setImmediate(resolve));

  assert.equal(commandExecuted, false);
});
test('NexaBot ignores its own generated replies to prevent infinite loops', async () => {
  const { EventEmitter } = require('node:events');
  const { registerMessageHandler } = require('../src/whatsapp');

  const client = new EventEmitter();

  client.info = {
    wid: {
      _serialized: '233240000888@c.us'
    }
  };

  let commandCalls = 0;

  const commandEngine = {
    authorizer: {
      authorize: () => ({ allowed: true })
    },
    handle: async context => {
      commandCalls++;
      await context.reply('Bot response');
    }
  };

  registerMessageHandler(client, commandEngine);

  client.emit('message_create', {
    id: { _serialized: 'loop-test-message' },
    fromMe: true,
    from: '233240000888@c.us',
    body: '.test',
    reply: async response => {
      const sentMessage = {
        id: { _serialized: 'bot-generated-reply' },
        fromMe: true,
        from: '233240000888@c.us',
        body: response,
        reply: async () => {}
      };

      client.emit('message_create', sentMessage);

      return sentMessage;
    }
  });

  await new Promise(resolve => setImmediate(resolve));

  assert.equal(commandCalls, 1);
});

test('NexaBot does not suppress a genuine message matching a pending bot reply', async () => {
  const { EventEmitter } = require('node:events');
  const { registerMessageHandler } = require('../src/whatsapp');

  const client = new EventEmitter();

  client.info = {
    wid: {
      _serialized: '233240000888@c.us'
    }
  };

  const handledMessages = [];
  let resolveReply;

  const commandEngine = {
    authorizer: {
      authorize: () => ({ allowed: true })
    },
    handle: async context => {
      handledMessages.push(context.message.id._serialized);

      if (context.text === '.test') {
        await context.reply('Bot response');
      }
    }
  };

  registerMessageHandler(client, commandEngine);

  client.emit('message_create', {
    id: { _serialized: 'original-command' },
    fromMe: true,
    from: '233240000888@c.us',
    body: '.test',
    reply: () => new Promise(resolve => {
      resolveReply = resolve;
    })
  });

  await new Promise(resolve => setImmediate(resolve));

  client.emit('message_create', {
    id: { _serialized: 'genuine-message' },
    fromMe: true,
    from: '233240000888@c.us',
    body: 'Bot response',
    reply: async () => {}
  });

  client.emit('message_create', {
    id: { _serialized: 'bot-generated-reply' },
    fromMe: true,
    from: '233240000888@c.us',
    body: 'Bot response',
    reply: async () => {}
  });

  resolveReply({
    id: { _serialized: 'bot-generated-reply' }
  });

  await new Promise(resolve => setImmediate(resolve));
  await new Promise(resolve => setImmediate(resolve));

  assert.deepEqual(handledMessages, [
    'original-command',
    'genuine-message'
  ]);
});

function loadWhatsAppWithBaileysMock(options = {}) {
  const originalLoad = Module._load;
  const modulePath = require.resolve('../src/whatsapp');
  const { EventEmitter } = require('node:events');
  const sockets = [];
  const authDirectories = [];
  let saveCredsCount = 0;
  const authState = options.authState || { creds: { registered: false }, keys: {} };
  const baileys = {
    default: socketOptions => {
      const socket = {
        ev: new EventEmitter(),
        user: { id: '233241234567:2@s.whatsapp.net' },
        requestPairingCode: async number => {
          socket.requestedPhone = number;
          return '12345678';
        },
        sendMessage: async () => ({ key: { id: 'sent-message' }, message: { conversation: 'saved payload' } }),
        end: error => { socket.ended = true; socket.endError = error; }
      };
      socket.options = socketOptions;
      sockets.push(socket);
      return socket;
    },
    fetchLatestBaileysVersion: options.fetchLatestBaileysVersion || (async () => ({
      version: [2, 3000, 1043857760],
      isLatest: true
    })),
    useMultiFileAuthState: async directory => {
      authDirectories.push(directory);
      if (typeof options.loadAuthState === 'function') {
        return options.loadAuthState(directory);
      }
      return {
        state: authState,
        saveCreds: async () => { saveCredsCount++; }
      };
    },
    DisconnectReason: { loggedOut: 401 },
    Browsers: { macOS: name => ['Mac OS', name, ''] }
  };

  delete require.cache[modulePath];
  Module._load = function (request, parent, isMain) {
    if (request === '@whiskeysockets/baileys') return baileys;
    if (request === 'pino') return () => ({ level: 'silent' });
    return originalLoad.call(this, request, parent, isMain);
  };

  let whatsapp;
  try {
    whatsapp = require('../src/whatsapp');
  } finally {
    Module._load = originalLoad;
  }

  return {
    whatsapp,
    sockets,
    authDirectories,
    get saveCredsCount() { return saveCredsCount; },
    cleanup() { delete require.cache[modulePath]; }
  };
}



test('retry message store survives a process restart', async () => {
  const root = path.join(require('node:os').tmpdir(), 'nexabot-retry-restart-' + process.pid);
  const { createRetryMessageStore } = require('../src/whatsapp');
  try {
    const first = createRetryMessageStore(root);
    await first.load();
    await first.save('persisted-id', { conversation: 'persisted payload' });
    const restarted = createRetryMessageStore(root);
    await restarted.load();
    assert.equal((await restarted.get('persisted-id'))?.conversation, 'persisted payload');
  } finally {
    await require('node:fs').promises.rm(root, { recursive: true, force: true });
  }
});

test('retry message stores remain isolated between accounts', async () => {
  const root = path.join(require('node:os').tmpdir(), 'nexabot-retry-isolation-' + process.pid);
  const { createRetryMessageStore } = require('../src/whatsapp');
  const accountA = createRetryMessageStore(path.join(root, 'account-a'));
  const accountB = createRetryMessageStore(path.join(root, 'account-b'));
  try {
    await Promise.all([accountA.load(), accountB.load()]);
    await accountA.save('shared-message-id', { conversation: 'account A' });
    await accountB.save('shared-message-id', { conversation: 'account B' });
    assert.equal((await accountA.get('shared-message-id'))?.conversation, 'account A');
    assert.equal((await accountB.get('shared-message-id'))?.conversation, 'account B');
  } finally {
    await require('node:fs').promises.rm(root, { recursive: true, force: true });
  }
});

test('retry message store rejects expired entries', async () => {
  const root = path.join(require('node:os').tmpdir(), 'nexabot-retry-expiry-' + process.pid);
  const { createRetryMessageStore } = require('../src/whatsapp');
  try {
    const store = createRetryMessageStore(root, { ttlMs: 1 });
    await store.load();
    await store.save('expired-id', { conversation: 'old payload' });
    await new Promise(resolve => setTimeout(resolve, 10));
    assert.equal(await store.get('expired-id'), undefined);
  } finally {
    await require('node:fs').promises.rm(root, { recursive: true, force: true });
  }
});

test('retry message store continues saving after a previous disk write fails', async () => {
  const root = path.join(require('node:os').tmpdir(), 'nexabot-retry-write-recovery-' + process.pid);
  const { createRetryMessageStore } = require('../src/whatsapp');
  const fs = require('node:fs');
  try {
    await fs.promises.mkdir(root, { recursive: true });
    await fs.promises.writeFile(path.join(root, 'retry-messages.json'), 'not a directory');
    const blockedDirectory = path.join(root, 'blocked');
    await fs.promises.writeFile(blockedDirectory, 'file blocks directory creation');
    const store = createRetryMessageStore(blockedDirectory);
    await store.load();
    await store.save('first-id', { conversation: 'first' });
    await fs.promises.rm(blockedDirectory, { force: true });
    await store.save('second-id', { conversation: 'second' });
    const reloaded = createRetryMessageStore(blockedDirectory);
    await reloaded.load();
    assert.equal((await reloaded.get('second-id'))?.conversation, 'second');
  } finally {
    await fs.promises.rm(root, { recursive: true, force: true });
  }
});

test('Baileys retry callback retrieves account-local sent messages', async () => {
  const mock = loadWhatsAppWithBaileysMock();
  const authRoot = path.join(require('node:os').tmpdir(), 'nexabot-retry-store-test-' + process.pid);
  try {
    await mock.whatsapp.createWhatsAppClient({
      authDir: authRoot,
      clientId: 'retry-account'
    });
    const socket = mock.sockets[0];
    assert.equal(typeof socket.options.getMessage, 'function');
    await socket.sendMessage('233241234567@s.whatsapp.net', { text: 'hello' });
    const recovered = await socket.options.getMessage({ id: 'sent-message' });
    assert.deepEqual(recovered, { conversation: 'saved payload' });
    assert.equal(await socket.options.getMessage({ id: 'unknown-message' }), undefined);
  } finally {
    mock.cleanup();
    await require('node:fs').promises.rm(authRoot, { recursive: true, force: true });
  }
});

test('startWhatsApp creates a Baileys socket and exposes pairing code requests', async () => {
  const mock = loadWhatsAppWithBaileysMock();
  const authRoot = path.join(require('node:os').tmpdir(), 'nexabot-start-test-' + process.pid);
  const received = {};
  try {
    const client = await mock.whatsapp.startWhatsApp({
      authDir: authRoot,
      clientId: 'account-a',
      commandEngine: createMockCommandEngine(async () => {}),
      onCode: code => { received.code = code; },
      onReady: () => { received.ready = true; }
    });

    assert.equal(mock.sockets.length, 1);
    assert.equal(
      mock.authDirectories[0],
      path.join(authRoot, 'baileys')
    );
    const code = await mock.whatsapp.requestPairingCode(client, '+233 24 123 4567');
    assert.equal(code, '12345678');
    assert.equal(mock.sockets[0].requestedPhone, '233241234567');
    assert.equal(received.code, '12345678');

    mock.sockets[0].ev.emit('connection.update', { connection: 'open' });
    assert.equal(received.ready, true);

    await client.destroy();
    assert.equal(mock.sockets[0].ended, true);
  } finally {
    mock.cleanup();
    await require('node:fs').promises.rm(authRoot, { recursive: true, force: true });
  }
});

test('does not leave a reconnect socket running when shutdown occurs during auth loading', async () => {
  let authLoadCount = 0;
  let finishReconnectAuth;
  const mock = loadWhatsAppWithBaileysMock({
    loadAuthState: async () => {
      authLoadCount++;
      if (authLoadCount === 1) {
        return {
          state: { creds: { registered: true }, keys: {} },
          saveCreds: async () => {}
        };
      }
      return new Promise(resolve => {
        finishReconnectAuth = () => resolve({
          state: { creds: { registered: true }, keys: {} },
          saveCreds: async () => {}
        });
      });
    }
  });
  const authRoot = path.join(require('node:os').tmpdir(), 'nexabot-reconnect-stop-test-' + process.pid);

  try {
    const client = await mock.whatsapp.startWhatsApp({
      authDir: authRoot,
      commandEngine: createMockCommandEngine(async () => {})
    });

    mock.sockets[0].ev.emit('connection.update', {
      connection: 'close',
      lastDisconnect: { error: { output: { statusCode: 500 }, message: 'temporary failure' } }
    });

    const reconnectDeadline = Date.now() + 5000;
    while (authLoadCount < 2 && Date.now() < reconnectDeadline) {
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    assert.equal(authLoadCount, 2);
    assert.equal(mock.sockets.length, 1);

    await client.destroy();
    finishReconnectAuth();
    const socketDeadline = Date.now() + 5000;
    while (mock.sockets.length < 2 && Date.now() < socketDeadline) {
      await new Promise(resolve => setTimeout(resolve, 25));
    }

    assert.equal(mock.sockets.length, 2);
    assert.equal(mock.sockets[1].ended, true);
  } finally {
    mock.cleanup();
    await require('node:fs').promises.rm(authRoot, { recursive: true, force: true });
  }
});

test('startWhatsApp persists credentials and reports logged-out sessions', async () => {
  const mock = loadWhatsAppWithBaileysMock();
  const authRoot = path.join(require('node:os').tmpdir(), 'nexabot-creds-test-' + process.pid);
  const received = {};
  try {
    const client = await mock.whatsapp.startWhatsApp({
      authDir: authRoot,
      commandEngine: createMockCommandEngine(async () => {}),
      onAuthenticated: () => { received.authenticated = true; },
      onDisconnected: () => { received.disconnected = true; },
      onAuthFailure: reason => { received.authFailure = reason; }
    });

    const socket = mock.sockets[0];
    const originalConsoleError = console.error;
    const diagnosticLogs = [];
    console.error = (message, details) => diagnosticLogs.push({ message, details });
    socket.ev.emit('creds.update', { registered: true });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(mock.saveCredsCount, 1);
    assert.equal(received.authenticated, true);

    socket.ev.emit('connection.update', {
      connection: 'close',
      lastDisconnect: { error: { output: { statusCode: 401 }, message: 'logged out' } }
    });
    assert.equal(received.disconnected, true);
    assert.match(received.authFailure, /logged out/i);
    assert.equal(diagnosticLogs.length, 1);
    assert.equal(diagnosticLogs[0].message, '[WhatsApp] Baileys connection closed:');
    assert.equal(diagnosticLogs[0].details.statusCode, 401);
    assert.equal(diagnosticLogs[0].details.statusReason, 'loggedOut');
    assert.equal(diagnosticLogs[0].details.message, 'logged out');
    console.error = originalConsoleError;
    await client.destroy();
  } finally {
    mock.cleanup();
    await require('node:fs').promises.rm(authRoot, { recursive: true, force: true });
  }
});

test('startWhatsApp rejects an invalid command engine before opening a socket', async () => {
  const mock = loadWhatsAppWithBaileysMock();
  try {
    await assert.rejects(
      mock.whatsapp.startWhatsApp({ commandEngine: null }),
      { message: 'Invalid command engine.' }
    );
    assert.equal(mock.sockets.length, 0);
  } finally {
    mock.cleanup();
  }
});

test('startWhatsApp reports initial Baileys setup failures and rethrows them', async () => {
  const originalLoad = Module._load;
  const modulePath = require.resolve('../src/whatsapp');
  const authRoot = path.join(require('node:os').tmpdir(), 'nexabot-failure-test-' + process.pid);
  const failure = new Error('Baileys auth store unavailable');
  let reported;
  delete require.cache[modulePath];

  Module._load = function (request, parent, isMain) {
    if (request === '@whiskeysockets/baileys') {
      return {
        default: () => { throw failure; },
        useMultiFileAuthState: async () => ({ state: { creds: {}, keys: {} }, saveCreds: async () => {} }),
        DisconnectReason: { loggedOut: 401 },
        Browsers: { macOS: () => [] }
      };
    }
    if (request === 'pino') return () => ({ level: 'silent' });
    return originalLoad.call(this, request, parent, isMain);
  };

  let whatsapp;
  try {
    whatsapp = require('../src/whatsapp');
  } finally {
    Module._load = originalLoad;
  }

  try {
    await assert.rejects(
      whatsapp.startWhatsApp({
        authDir: authRoot,
        commandEngine: createMockCommandEngine(async () => {}),
        onError: error => { reported = error; }
      }),
      failure
    );
    assert.equal(reported, failure);
  } finally {
    delete require.cache[modulePath];
  }
});

test('Baileys messages.upsert forwards private and group messages to the command engine', async () => {
  const { EventEmitter } = require('node:events');
  const { registerMessageHandler } = require('../src/whatsapp');
  const ev = new EventEmitter();
  const received = [];
  const client = {
    ev,
    user: { id: '233241234567:2@s.whatsapp.net' },
    sendMessage: async () => ({ key: { id: 'sent-id' } })
  };
  registerMessageHandler(client, createMockCommandEngine(async data => {
    received.push(data);
  }));

  ev.emit('messages.upsert', {
    type: 'notify',
    messages: [{
      key: {
        remoteJid: '233241234567@s.whatsapp.net',
        participant: undefined,
        fromMe: false,
        id: 'incoming-1'
      },
      message: { conversation: '.ping' }
    }]
  });

  await new Promise(resolve => setImmediate(resolve));
  assert.equal(received.length, 1);
  assert.equal(received[0].senderId, '233241234567@c.us');
  assert.equal(received[0].text, '.ping');
});

test('Baileys group messages use the participant identity and unwrap ephemeral text', async () => {
  const { EventEmitter } = require('node:events');
  const { registerMessageHandler } = require('../src/whatsapp');
  const ev = new EventEmitter();
  let received;
  const client = {
    ev,
    user: { id: '233241234567:2@s.whatsapp.net' },
    sendMessage: async () => ({ key: { id: 'sent-id' } })
  };
  registerMessageHandler(client, createMockCommandEngine(async data => {
    received = data;
  }));

  ev.emit('messages.upsert', {
    type: 'notify',
    messages: [{
      key: {
        remoteJid: '120363000000000000@g.us',
        participant: '233241234567:4@s.whatsapp.net',
        fromMe: false,
        id: 'group-1'
      },
      message: {
        ephemeralMessage: {
          message: {
            extendedTextMessage: { text: '.menu' }
          }
        }
      }
    }]
  });

  await new Promise(resolve => setImmediate(resolve));
  assert.equal(received.senderId, '233241234567@c.us');
  assert.equal(received.chatId, '120363000000000000@g.us');
});

test('Baileys reply sends standalone text without quoted message context', async () => {
  const { EventEmitter } = require('node:events');
  const { registerMessageHandler } = require('../src/whatsapp');
  const ev = new EventEmitter();
  let received;
  let sent;
  const client = {
    ev,
    user: { id: '233241234567@s.whatsapp.net' },
    sendMessage: async (...args) => {
      sent = args;
      return { key: { id: 'reply-1' } };
    }
  };
  registerMessageHandler(client, createMockCommandEngine(async data => {
    received = data;
  }));

  const raw = {
    key: { remoteJid: '233241234567@s.whatsapp.net', fromMe: false, id: 'incoming-2' },
    message: { conversation: '.ping' }
  };
  ev.emit('messages.upsert', { type: 'notify', messages: [raw] });
  await new Promise(resolve => setImmediate(resolve));
  await received.reply('Pong!');

  assert.equal(sent[0], '233241234567@s.whatsapp.net');
  assert.deepEqual(sent[1], { text: 'Pong!' });
  assert.equal(sent.length, 2);
});


test('retry message store reports safe cache outcomes without exposing message identifiers or payloads', async () => {
  const root = path.join(require('node:os').tmpdir(), 'nexabot-retry-diagnostics-' + process.pid);
  const { createRetryMessageStore } = require('../src/whatsapp');
  const events = [];
  const store = createRetryMessageStore(root, {
    onEvent: event => events.push(event)
  });
  try {
    await store.load();
    await store.save('private-message-id', { conversation: 'private message text' });
    assert.equal((await store.get('private-message-id'))?.conversation, 'private message text');
    assert.equal(await store.get('missing-private-message-id'), undefined);
    assert.deepEqual(events.map(event => event.event), [
      'save_success',
      'get_hit',
      'get_miss'
    ]);
    assert.equal(JSON.stringify(events).includes('private-message-id'), false);
    assert.equal(JSON.stringify(events).includes('private message text'), false);
  } finally {
    await require('node:fs').promises.rm(root, { recursive: true, force: true });
  }
});


test('NexaBot anti-delete recovers revokes from all WA-AutoBot Baileys event paths', async () => {
  const { EventEmitter } = require('node:events');
  const { registerMessageHandler } = require('../src/whatsapp');
  const ev = new EventEmitter();
  const sent = [];
  const client = {
    ev,
    user: { id: '233241234567@s.whatsapp.net' },
    sendMessage: async (...args) => { sent.push(args); return { key: { id: 'alert-' + sent.length } }; }
  };
  const commandEngine = createMockCommandEngine(async () => {});
  commandEngine.deployerId = '233240000888';
  commandEngine.ownerId = '233554279349';
  commandEngine.authorizer = { authorize: () => ({ allowed: true }) };
  registerMessageHandler(client, commandEngine);

  const cache = (id, fromMe = false) => ev.emit('messages.upsert', {
    type: 'notify',
    messages: [{
      key: { remoteJid: '233240000777@s.whatsapp.net', fromMe, id },
      pushName: 'Test Sender',
      message: { conversation: 'original ' + id }
    }]
  });
  const flush = async () => {
    await new Promise(resolve => setImmediate(resolve));
    await new Promise(resolve => setImmediate(resolve));
  };

  cache('revoke-upsert');
  ev.emit('messages.upsert', {
    type: 'notify',
    messages: [{
      key: { remoteJid: '233240000777@s.whatsapp.net', fromMe: false, id: 'revoke-event-1' },
      message: { protocolMessage: {
        key: { remoteJid: '233240000777@s.whatsapp.net', fromMe: false, id: 'revoke-upsert' },
        type: 'REVOKE'
      } }
    }]
  });

  cache('revoke-delete');
  ev.emit('messages.delete', {
    keys: [{ remoteJid: '233240000777@s.whatsapp.net', fromMe: false, id: 'revoke-delete' }]
  });

  cache('revoke-stub');
  ev.emit('messages.update', [{
    key: { remoteJid: '233240000777@s.whatsapp.net', fromMe: false, id: 'revoke-stub' },
    update: { messageStubType: 'REVOKE' }
  }]);

  await flush();
  assert.equal(sent.length, 3);
  for (const [jid, payload] of sent) {
    assert.equal(jid, '233240000888@s.whatsapp.net');
    assert.match(payload.text, /original revoke-/);
  }
  assert.ok(sent.every(([, payload]) => !payload.text.includes('233554279349')));
});


test('NexaBot marks the Baileys companion unavailable after every open connection', async () => {
  const { EventEmitter } = require('node:events');
  const { registerWhatsAppEvents } = require('../src/whatsapp');
  const client = { ev: new EventEmitter(), presenceUpdates: [], async sendPresenceUpdate(value) {
    this.presenceUpdates.push(value);
  } };

  registerWhatsAppEvents(client);
  client.ev.emit('connection.update', { connection: 'open' });
  await new Promise(resolve => setImmediate(resolve));

  assert.deepEqual(client.presenceUpdates, ['unavailable']);

  client.ev.emit('connection.update', { connection: 'close' });
  client.ev.emit('connection.update', { connection: 'open' });
  await new Promise(resolve => setImmediate(resolve));

  assert.deepEqual(client.presenceUpdates, ['unavailable', 'unavailable']);
});
