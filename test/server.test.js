'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  validateConfiguration,
  createRequestHandler
} = require('../src/server');

test('server requires at least one developer ID', () => {
  const previousDeveloperIds = process.env.DEVELOPER_IDS;
  const previousDeployerId = process.env.DEPLOYER_ID;

  try {
    process.env.DEVELOPER_IDS = '';
    process.env.DEPLOYER_ID = '233240000888';

    assert.throws(
      () => validateConfiguration(),
      /DEVELOPER_IDS must be configured/
    );
  } finally {
    if (previousDeveloperIds === undefined) {
      delete process.env.DEVELOPER_IDS;
    } else {
      process.env.DEVELOPER_IDS = previousDeveloperIds;
    }

    if (previousDeployerId === undefined) {
      delete process.env.DEPLOYER_ID;
    } else {
      process.env.DEPLOYER_ID = previousDeployerId;
    }
  }
});

test('server allows developer configuration without a deployer ID', () => {
  const previousDeveloperIds = process.env.DEVELOPER_IDS;
  const previousDeployerId = process.env.DEPLOYER_ID;

  try {
    process.env.DEVELOPER_IDS = '233241234567';
    process.env.DEPLOYER_ID = '';

    const config = validateConfiguration();

    assert.deepEqual(config.developerIds, ['233241234567']);
    assert.equal(config.deployerId, '');
  } finally {
    if (previousDeveloperIds === undefined) {
      delete process.env.DEVELOPER_IDS;
    } else {
      process.env.DEVELOPER_IDS = previousDeveloperIds;
    }

    if (previousDeployerId === undefined) {
      delete process.env.DEPLOYER_ID;
    } else {
      process.env.DEPLOYER_ID = previousDeployerId;
    }
  }
});

test('server accepts valid developer and deployer IDs', () => {
  const previousDeveloperIds = process.env.DEVELOPER_IDS;
  const previousDeployerId = process.env.DEPLOYER_ID;

  try {
    process.env.DEVELOPER_IDS = '233241234567,233241234568';
    process.env.DEPLOYER_ID = '233240000888';

    const config = validateConfiguration();

    assert.deepEqual(config.developerIds, [
      '233241234567',
      '233241234568'
    ]);

    assert.equal(config.deployerId, '233240000888');
  } finally {
    if (previousDeveloperIds === undefined) {
      delete process.env.DEVELOPER_IDS;
    } else {
      process.env.DEVELOPER_IDS = previousDeveloperIds;
    }

    if (previousDeployerId === undefined) {
      delete process.env.DEPLOYER_ID;
    } else {
      process.env.DEPLOYER_ID = previousDeployerId;
    }
  }
});
const { once } = require('node:events');
const { startServer } = require('../src/server');

test('health endpoint returns a healthy response', async () => {
  const previousDeveloperIds = process.env.DEVELOPER_IDS;
  const previousDeployerId = process.env.DEPLOYER_ID;

  process.env.DEVELOPER_IDS = '233241234567';
  process.env.DEPLOYER_ID = '233240000888';

  let server;

  try {
    ({ server } = startServer({ port: 0 }));

    await once(server, 'listening');

    const address = server.address();
    const response = await fetch(
      `http://127.0.0.1:${address.port}/health`
    );

    const data = await response.json();

assert.equal(response.headers.get('cache-control'), 'no-store');
assert.match(
  response.headers.get('content-type'),
  /application\/json/
);
assert.equal(response.status, 200);
assert.equal(data.success, true);
assert.equal(data.status, 'healthy');
assert.equal(data.service, 'NexaBot');
  } finally {
    if (server?.listening) {
      const closed = once(server, 'close');
      server.close();
      await closed;
    }

    if (previousDeveloperIds === undefined) {
      delete process.env.DEVELOPER_IDS;
    } else {
      process.env.DEVELOPER_IDS = previousDeveloperIds;
    }

    if (previousDeployerId === undefined) {
      delete process.env.DEPLOYER_ID;
    } else {
      process.env.DEPLOYER_ID = previousDeployerId;
    }
  }
});
test('unknown routes return a 404 response', async () => {
  const previousDeveloperIds = process.env.DEVELOPER_IDS;
  const previousDeployerId = process.env.DEPLOYER_ID;

  process.env.DEVELOPER_IDS = '233241234567';
  process.env.DEPLOYER_ID = '233240000888';

  let server;

  try {
    ({ server } = startServer({ port: 0 }));

    await once(server, 'listening');

    const address = server.address();

    const response = await fetch(
      `http://127.0.0.1:${address.port}/unknown`
    );

    const data = await response.json();
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.match(
  response.headers.get('content-type'),
  /application\/json/
);  
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.equal(response.status, 404);
    assert.equal(data.success, false);
    assert.equal(data.error, 'Not found');
  } finally {
    if (server?.listening) {
      const closed = once(server, 'close');
      server.close();
      await closed;
    }

    if (previousDeveloperIds === undefined) {
      delete process.env.DEVELOPER_IDS;
    } else {
      process.env.DEVELOPER_IDS = previousDeveloperIds;
    }

    if (previousDeployerId === undefined) {
      delete process.env.DEPLOYER_ID;
    } else {
      process.env.DEPLOYER_ID = previousDeployerId;
    }
  }
});
test('health endpoint rejects unsupported HTTP methods', async () => {
  const previousDeveloperIds = process.env.DEVELOPER_IDS;
  const previousDeployerId = process.env.DEPLOYER_ID;

  process.env.DEVELOPER_IDS = '233241234567';
  process.env.DEPLOYER_ID = '233240000888';

  let server;

  try {
    ({ server } = startServer({ port: 0 }));

    await once(server, 'listening');

    const address = server.address();

    const response = await fetch(
      `http://127.0.0.1:${address.port}/health`,
      { method: 'POST' }
    );

    const data = await response.json();

    assert.equal(response.status, 404);
    assert.match(
  response.headers.get('content-type'),
  /application\/json/
);
    assert.equal(data.success, false);
    assert.equal(data.error, 'Not found');
  } finally {
    if (server?.listening) {
      const closed = once(server, 'close');
      server.close();
      await closed;
    }

    if (previousDeveloperIds === undefined) {
      delete process.env.DEVELOPER_IDS;
    } else {
      process.env.DEVELOPER_IDS = previousDeveloperIds;
    }

    if (previousDeployerId === undefined) {
      delete process.env.DEPLOYER_ID;
    } else {
      process.env.DEPLOYER_ID = previousDeployerId;
    }
  }
});
test('unexpected request errors return a safe 500 response', () => {
  const handler = createRequestHandler();

  const req = {
    headers: {},
    get method() {
      throw new Error('Simulated internal failure');
    }
  };

  let statusCode;
  let responseBody;
  let loggedError;

  const res = {
    headersSent: false,

    writeHead(status, headers) {
  statusCode = status;
  this.headers = headers;
  this.headersSent = true;
},
    end(body) {
      responseBody = body;
    },

    destroy() {
      throw new Error('Response should not be destroyed');
    }
  };

  const originalConsoleError = console.error;

  try {
    console.error = (...args) => {
      loggedError = args.map(arg =>
  typeof arg === 'string' ? arg : JSON.stringify(arg)
).join(' ');
    };

    handler(req, res);
  } finally {
    console.error = originalConsoleError;
  }

  const data = JSON.parse(responseBody);

  assert.equal(statusCode, 500);
 assert.equal(res.headers['Content-Type'], 'application/json');
  assert.equal(res.headers['Cache-Control'], 'no-store');
  assert.equal(data.success, false);
  assert.equal(data.error, 'Internal server error');
  assert.ok(loggedError.includes('NexaBot request error:'));
  assert.ok(loggedError.includes('Simulated internal failure'));
  assert.ok(!responseBody.includes('Simulated internal failure'));
});
test('server rejects invalid port configurations', () => {
  const previousDeveloperIds = process.env.DEVELOPER_IDS;
  const previousDeployerId = process.env.DEPLOYER_ID;

  process.env.DEVELOPER_IDS = '233241234567';
  process.env.DEPLOYER_ID = '233240000888';

  try {
    for (const port of [-1, 65536, 3.5, 'invalid']) {
      assert.throws(
        () => validateConfiguration({ port }),
        /Invalid server port/
      );
    }
  } finally {
    if (previousDeveloperIds === undefined) {
      delete process.env.DEVELOPER_IDS;
    } else {
      process.env.DEVELOPER_IDS = previousDeveloperIds;
    }

    if (previousDeployerId === undefined) {
      delete process.env.DEPLOYER_ID;
    } else {
      process.env.DEPLOYER_ID = previousDeployerId;
    }
  }
});
test('server uses configured port and supports port overrides', () => {
  const previousDeveloperIds = process.env.DEVELOPER_IDS;
  const previousDeployerId = process.env.DEPLOYER_ID;
  const previousPort = process.env.PORT;

  try {
    process.env.DEVELOPER_IDS = '233241234567';
    process.env.DEPLOYER_ID = '233240000888';
    process.env.PORT = '4100';

    assert.equal(validateConfiguration().port, 4100);

    assert.equal(
      validateConfiguration({ port: 4200 }).port,
      4200
    );
  } finally {
    if (previousDeveloperIds === undefined) {
      delete process.env.DEVELOPER_IDS;
    } else {
      process.env.DEVELOPER_IDS = previousDeveloperIds;
    }

    if (previousDeployerId === undefined) {
      delete process.env.DEPLOYER_ID;
    } else {
      process.env.DEPLOYER_ID = previousDeployerId;
    }

    if (previousPort === undefined) {
      delete process.env.PORT;
    } else {
      process.env.PORT = previousPort;
    }
  }
});
test('server starts without a separate deployer identity', async () => {
  const previousDeveloperIds = process.env.DEVELOPER_IDS;
  const previousDeployerId = process.env.DEPLOYER_ID;

  process.env.DEVELOPER_IDS = '233241234567';
  process.env.DEPLOYER_ID = '';

  let server;

  try {
    ({ server } = startServer({ port: 0 }));

    await once(server, 'listening');

    assert.equal(server.listening, true);
    assert.ok(server.address().port > 0);
  } finally {
    if (server?.listening) {
      const closed = once(server, 'close');
      server.close();
      await closed;
    }

    if (previousDeveloperIds === undefined) {
      delete process.env.DEVELOPER_IDS;
    } else {
      process.env.DEVELOPER_IDS = previousDeveloperIds;
    }

    if (previousDeployerId === undefined) {
      delete process.env.DEPLOYER_ID;
    } else {
      process.env.DEPLOYER_ID = previousDeployerId;
    }
  }
});
test('server refuses to start without a developer identity', () => {
  const previousDeveloperIds = process.env.DEVELOPER_IDS;
  const previousDeployerId = process.env.DEPLOYER_ID;

  try {
    process.env.DEVELOPER_IDS = '';
    process.env.DEPLOYER_ID = '233240000888';

    assert.throws(
      () => startServer({ port: 0 }),
      /DEVELOPER_IDS must be configured/
    );
  } finally {
    if (previousDeveloperIds === undefined) {
      delete process.env.DEVELOPER_IDS;
    } else {
      process.env.DEVELOPER_IDS = previousDeveloperIds;
    }

    if (previousDeployerId === undefined) {
      delete process.env.DEPLOYER_ID;
    } else {
      process.env.DEPLOYER_ID = previousDeployerId;
    }
  }
});
test('server starts successfully with valid configuration', async () => {
  const previousDeveloperIds = process.env.DEVELOPER_IDS;
  const previousDeployerId = process.env.DEPLOYER_ID;

  process.env.DEVELOPER_IDS = '233241234567';
  process.env.DEPLOYER_ID = '233240000888';

  let server;

  try {
    const result = startServer({ port: 0 });

    server = result.server;

    await once(server, 'listening');

    assert.equal(server.listening, true);
    assert.ok(server.address().port > 0);
    assert.ok(result.sessionManager);
    assert.equal(typeof result.sessionManager.startSession, 'function');
    assert.equal(typeof result.sessionManager.getSession, 'function');
    assert.equal(typeof result.sessionManager.stopSession, 'function');
    assert.equal(server.address().address, '::');
    assert.equal(server.address().family, 'IPv6');
    assert.ok(result.bot.list().length > 0);
  } finally {
    if (server?.listening) {
      const closed = once(server, 'close');
      server.close();
      await closed;
    }

    if (previousDeveloperIds === undefined) {
      delete process.env.DEVELOPER_IDS;
    } else {
      process.env.DEVELOPER_IDS = previousDeveloperIds;
    }

    if (previousDeployerId === undefined) {
      delete process.env.DEPLOYER_ID;
    } else {
      process.env.DEPLOYER_ID = previousDeployerId;
    }
  }
});
test('server shuts down gracefully', async () => {
  const previousDeveloperIds = process.env.DEVELOPER_IDS;
  const previousDeployerId = process.env.DEPLOYER_ID;

  process.env.DEVELOPER_IDS = '233241234567';
  process.env.DEPLOYER_ID = '233240000888';

  let server;

  try {
    ({ server } = startServer({ port: 0 }));

    await once(server, 'listening');

    assert.equal(server.listening, true);

    const closed = once(server, 'close');
    let closeEventCount = 0;

server.on('close', () => {
  closeEventCount += 1;
});
    server.close();
    await closed;

    assert.equal(server.listening, false);
    assert.equal(closeEventCount, 1);
    ({ server } = startServer({ port: 0 }));

await once(server, 'listening');
const address = server.address();
const response = await fetch(
  `http://127.0.0.1:${address.port}/health`
);

const data = await response.json();
assert.equal(response.headers.get('cache-control'), 'no-store');
assert.match(
  response.headers.get('content-type'),
  /application\/json/
);
assert.equal(response.status, 200);
assert.equal(data.success, true);
assert.equal(data.status, 'healthy');
assert.equal(data.service, 'NexaBot');
assert.equal(server.listening, true);
  } finally {
    if (server?.listening) {
      const closed = once(server, 'close');
      server.close();
      await closed;
    }

    if (previousDeveloperIds === undefined) {
      delete process.env.DEVELOPER_IDS;
    } else {
      process.env.DEVELOPER_IDS = previousDeveloperIds;
    }

    if (previousDeployerId === undefined) {
      delete process.env.DEPLOYER_ID;
    } else {
      process.env.DEPLOYER_ID = previousDeployerId;
    }
  }
});
test('server reports a port conflict safely', async () => {
  const previousDeveloperIds = process.env.DEVELOPER_IDS;
  const previousDeployerId = process.env.DEPLOYER_ID;

  process.env.DEVELOPER_IDS = '233241234567';
  process.env.DEPLOYER_ID = '233240000888';

  let firstServer;
  let secondServer;

  try {
    ({ server: firstServer } = startServer({ port: 0 }));

    await once(firstServer, 'listening');

    const occupiedPort = firstServer.address().port;

    let reportError;

    const errorPromise = new Promise(resolve => {
      reportError = resolve;
    });

    ({ server: secondServer } = startServer({
      port: occupiedPort,
      onError: reportError
    }));

    const error = await errorPromise;

    assert.equal(error.code, 'EADDRINUSE');
    assert.equal(firstServer.listening, true);
    assert.equal(secondServer.listening, false);
    assert.equal(secondServer.address(), null);
    const address = firstServer.address();

const response = await fetch(
  `http://127.0.0.1:${address.port}/health`
);

const data = await response.json();

assert.equal(response.headers.get('cache-control'), 'no-store'); 
assert.match(
  response.headers.get('content-type'),
  /application\/json/
);
assert.equal(response.status, 200);
assert.equal(data.success, true);
assert.equal(data.status, 'healthy');
assert.equal(data.service, 'NexaBot');
  } finally {
    for (const server of [secondServer, firstServer]) {
      if (server?.listening) {
        const closed = once(server, 'close');
        server.close();
        await closed;
      }
    }

    if (previousDeveloperIds === undefined) {
      delete process.env.DEVELOPER_IDS;
    } else {
      process.env.DEVELOPER_IDS = previousDeveloperIds;
    }

    if (previousDeployerId === undefined) {
      delete process.env.DEPLOYER_ID;
    } else {
      process.env.DEPLOYER_ID = previousDeployerId;
    }
  }
});
test('server reports unexpected errors through its error callback', async () => {
  const previousDeveloperIds = process.env.DEVELOPER_IDS;
  const previousDeployerId = process.env.DEPLOYER_ID;

  process.env.DEVELOPER_IDS = '233241234567';
  process.env.DEPLOYER_ID = '233240000888';

  let reportError;

  const errorPromise = new Promise(resolve => {
    reportError = resolve;
  });

  let server;

  try {
    ({ server } = startServer({
      port: 0,
      onError: reportError
    }));

    await once(server, 'listening');

    const expectedError = new Error('Unexpected server error');
    server.emit('error', expectedError);

    const receivedError = await errorPromise;

    assert.equal(receivedError, expectedError);
  } finally {
    if (server?.listening) {
      const closed = once(server, 'close');
      server.close();
      await closed;
    }

    if (previousDeveloperIds === undefined) {
      delete process.env.DEVELOPER_IDS;
    } else {
      process.env.DEVELOPER_IDS = previousDeveloperIds;
    }

    if (previousDeployerId === undefined) {
      delete process.env.DEPLOYER_ID;
    } else {
      process.env.DEPLOYER_ID = previousDeployerId;
    }
  }
});
test('server handles unexpected errors without an error callback', async () => {
  const previousDeveloperIds = process.env.DEVELOPER_IDS;
  const previousDeployerId = process.env.DEPLOYER_ID;

  process.env.DEVELOPER_IDS = '233241234567';
  process.env.DEPLOYER_ID = '233240000888';

  let server;

  try {
    ({ server } = startServer({ port: 0 }));

    await once(server, 'listening');

    assert.doesNotThrow(() => {
      server.emit('error', new Error('Unexpected server error'));
    });

    assert.equal(server.listening, true);
    assert.equal(process.exitCode, undefined);
  } finally {
    if (server?.listening) {
      const closed = once(server, 'close');
      server.close();
      await closed;
    }

    if (previousDeveloperIds === undefined) {
      delete process.env.DEVELOPER_IDS;
    } else {
      process.env.DEVELOPER_IDS = previousDeveloperIds;
    }

    if (previousDeployerId === undefined) {
      delete process.env.DEPLOYER_ID;
    } else {
      process.env.DEPLOYER_ID = previousDeployerId;
    }
  }
});
test('server does not start WhatsApp when it is disabled', async () => {
  const previousDeveloperIds = process.env.DEVELOPER_IDS;
  const previousDeployerId = process.env.DEPLOYER_ID;
  const previousEnableWhatsApp = process.env.ENABLE_WHATSAPP;

  process.env.DEVELOPER_IDS = '233241234567';
  process.env.DEPLOYER_ID = '233240000888';
  process.env.ENABLE_WHATSAPP = 'false';

  let whatsappStartCount = 0;
  let server;

  try {
    ({ server } = startServer({
      port: 0,
      startWhatsApp: () => {
        whatsappStartCount++;
        return Promise.resolve();
      }
    }));

    await once(server, 'listening');

    assert.equal(whatsappStartCount, 0);
  } finally {
    if (server?.listening) {
      const closed = once(server, 'close');
      server.close();
      await closed;
    }

    if (previousDeveloperIds === undefined) {
      delete process.env.DEVELOPER_IDS;
    } else {
      process.env.DEVELOPER_IDS = previousDeveloperIds;
    }

    if (previousDeployerId === undefined) {
      delete process.env.DEPLOYER_ID;
    } else {
      process.env.DEPLOYER_ID = previousDeployerId;
    }

    if (previousEnableWhatsApp === undefined) {
      delete process.env.ENABLE_WHATSAPP;
    } else {
      process.env.ENABLE_WHATSAPP = previousEnableWhatsApp;
    }
  }
});
test('server does not start a global WhatsApp session', async () => {
  const previousDeveloperIds = process.env.DEVELOPER_IDS;
  const previousEnableWhatsApp = process.env.ENABLE_WHATSAPP;

  process.env.DEVELOPER_IDS = '233241234567';
  process.env.ENABLE_WHATSAPP = 'true';

  let whatsappStartCount = 0;
  let server;

  try {
    const result = startServer({
      port: 0,
      startWhatsApp: () => {
        whatsappStartCount++;
        return Promise.resolve();
      }
    });

    server = result.server;

    await once(server, 'listening');

    assert.equal(whatsappStartCount, 0);
    assert.ok(result.sessionManager);
  } finally {
    if (server?.listening) {
      const closed = once(server, 'close');
      server.close();
      await closed;
    }

    if (previousDeveloperIds === undefined) {
      delete process.env.DEVELOPER_IDS;
    } else {
      process.env.DEVELOPER_IDS = previousDeveloperIds;
    }

    if (previousEnableWhatsApp === undefined) {
      delete process.env.ENABLE_WHATSAPP;
    } else {
      process.env.ENABLE_WHATSAPP = previousEnableWhatsApp;
    }
  }
});
test('health endpoint never exposes pairing codes', async () => {
  const previousDeveloperIds = process.env.DEVELOPER_IDS;
  const previousEnableWhatsApp = process.env.ENABLE_WHATSAPP;

  process.env.DEVELOPER_IDS = '233241234567';
  process.env.ENABLE_WHATSAPP = 'true';

  let server;

  try {
    ({ server } = startServer({ port: 0 }));

    await once(server, 'listening');

    const response = await fetch(
      `http://127.0.0.1:${server.address().port}/health`
    );

    const healthBody = await response.text();

    assert.equal(response.status, 200);
    assert.equal(healthBody.includes('12345678'), false);
    assert.equal(healthBody.includes('pairing'), false);
  } finally {
    if (server?.listening) {
      const closed = once(server, 'close');
      server.close();
      await closed;
    }

    if (previousDeveloperIds === undefined) {
      delete process.env.DEVELOPER_IDS;
    } else {
      process.env.DEVELOPER_IDS = previousDeveloperIds;
    }

    if (previousEnableWhatsApp === undefined) {
      delete process.env.ENABLE_WHATSAPP;
    } else {
      process.env.ENABLE_WHATSAPP = previousEnableWhatsApp;
    }
  }
});
test('pairing endpoint rejects requests without the secret token', async () => {
  const previousDeveloperIds = process.env.DEVELOPER_IDS;
  const previousDeployerId = process.env.DEPLOYER_ID;
  const previousEnableWhatsApp = process.env.ENABLE_WHATSAPP;
  const previousPairingToken = process.env.PAIRING_API_TOKEN;

  process.env.DEVELOPER_IDS = '233241234567';
  process.env.DEPLOYER_ID = '233240000888';
  process.env.ENABLE_WHATSAPP = 'false';
  process.env.PAIRING_API_TOKEN = 'test-secret-token';

  let server;

  try {
    ({ server } = startServer({ port: 0 }));

    await once(server, 'listening');

    const response = await fetch(
      `http://127.0.0.1:${server.address().port}/pairing/request`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          phoneNumber: '233241234567'
        })
      }
    );

    const result = await response.json();

    assert.equal(response.status, 401);
    assert.equal(result.success, false);
    assert.equal(result.error, 'Unauthorized');
  } finally {
    if (server?.listening) {
      const closed = once(server, 'close');
      server.close();
      await closed;
    }

    if (previousDeveloperIds === undefined) {
      delete process.env.DEVELOPER_IDS;
    } else {
      process.env.DEVELOPER_IDS = previousDeveloperIds;
    }

    if (previousDeployerId === undefined) {
      delete process.env.DEPLOYER_ID;
    } else {
      process.env.DEPLOYER_ID = previousDeployerId;
    }

    if (previousEnableWhatsApp === undefined) {
      delete process.env.ENABLE_WHATSAPP;
    } else {
      process.env.ENABLE_WHATSAPP = previousEnableWhatsApp;
    }

    if (previousPairingToken === undefined) {
      delete process.env.PAIRING_API_TOKEN;
    } else {
      process.env.PAIRING_API_TOKEN = previousPairingToken;
    }
  }
});

test('pairing endpoint rejects an incorrect secret token', async () => {
  const previousDeveloperIds = process.env.DEVELOPER_IDS;
  const previousDeployerId = process.env.DEPLOYER_ID;
  const previousEnableWhatsApp = process.env.ENABLE_WHATSAPP;
  const previousPairingToken = process.env.PAIRING_API_TOKEN;

  process.env.DEVELOPER_IDS = '233241234567';
  process.env.DEPLOYER_ID = '233240000888';
  process.env.ENABLE_WHATSAPP = 'false';
  process.env.PAIRING_API_TOKEN = 'correct-secret-token';

  let server;

  try {
    ({ server } = startServer({ port: 0 }));

    await once(server, 'listening');

    const response = await fetch(
      `http://127.0.0.1:${server.address().port}/pairing/request`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': 'Bearer wrong-secret-token'
        },
        body: JSON.stringify({
          phoneNumber: '233241234567'
        })
      }
    );

    const result = await response.json();

    assert.equal(response.status, 401);
    assert.equal(result.success, false);
    assert.equal(result.error, 'Unauthorized');
  } finally {
    if (server?.listening) {
      const closed = once(server, 'close');
      server.close();
      await closed;
    }

    if (previousDeveloperIds === undefined) {
      delete process.env.DEVELOPER_IDS;
    } else {
      process.env.DEVELOPER_IDS = previousDeveloperIds;
    }

    if (previousDeployerId === undefined) {
      delete process.env.DEPLOYER_ID;
    } else {
      process.env.DEPLOYER_ID = previousDeployerId;
    }

    if (previousEnableWhatsApp === undefined) {
      delete process.env.ENABLE_WHATSAPP;
    } else {
      process.env.ENABLE_WHATSAPP = previousEnableWhatsApp;
    }

    if (previousPairingToken === undefined) {
      delete process.env.PAIRING_API_TOKEN;
    } else {
      process.env.PAIRING_API_TOKEN = previousPairingToken;
    }
  }
});

test('pairing endpoint accepts an authenticated account', async () => {
  const { Readable } = require('node:stream');

  let requestedAccountId;
  let requestedPhoneNumber;

  const supabase = {
    auth: {
      getUser: async token => ({
        data: {
          user: token === 'valid-access-token'
            ? { id: 'authenticated-user-1' }
            : null
        },
        error: null
      })
    },
    schema: () => ({
      from: () => ({
        select: () => ({
          eq: () => ({
            maybeSingle: async () => ({
              data: {
                id: 'account-uuid-1',
                phone_e164: '233241234567',
                account_status: 'pairing_pending'
              },
              error: null
            })
          })
        })
      })
    })
  };

  const sessionManager = {
    getClient(accountId) {
      requestedAccountId = accountId;

      return {
        requestPairingCode: async phoneNumber => {
          requestedPhoneNumber = phoneNumber;
          return '87654321';
        }
      };
    }
  };

  const handler = createRequestHandler({
    supabase,
    sessionManager
  });

  const req = Readable.from([
    JSON.stringify({ phoneNumber: '999999999999' })
  ]);
  req.method = 'POST';
  req.url = '/pairing/request?source=test';
  req.headers = {
    authorization: 'Bearer valid-access-token'
  };

  let statusCode;
  let responseBody;

  const res = {
    headersSent: false,
    writeHead(status, headers) {
      statusCode = status;
      this.headers = headers;
      this.headersSent = true;
    },
    end(body) {
      responseBody = body;
    }
  };

  await handler(req, res);

  const result = JSON.parse(responseBody);

  assert.equal(statusCode, 200);
  assert.equal(requestedAccountId, 'account-uuid-1');
  assert.equal(requestedPhoneNumber, '233241234567');
  assert.equal(result.success, true);
  assert.equal(result.code, '87654321');
});
test('pairing endpoint returns 503 when the account has no active WhatsApp session', async () => {
  const { Readable } = require('node:stream');

  const handler = createRequestHandler({
    supabase: {
      auth: {
        getUser: async () => ({
          data: { user: { id: 'authenticated-user-1' } },
          error: null
        })
      },
      schema: () => ({
        from: () => ({
          select: () => ({
            eq: () => ({
              maybeSingle: async () => ({
                data: {
                  id: 'account-uuid-1',
                  phone_e164: '233241234567',
                  account_status: 'pairing_pending'
                },
                error: null
              })
            })
          })
        })
      })
    },
    sessionManager: {
      getClient: () => null
    }
  });

  const req = Readable.from(['{}']);
  req.method = 'POST';
  req.url = '/pairing/request';
  req.headers = {
    authorization: 'Bearer valid-access-token'
  };

  let statusCode;
  let responseBody;

  const res = {
    headersSent: false,
    writeHead(status, headers) {
      statusCode = status;
      this.headers = headers;
      this.headersSent = true;
    },
    end(body) {
      responseBody = body;
    }
  };

  await handler(req, res);

  const result = JSON.parse(responseBody);

  assert.equal(statusCode, 503);
  assert.equal(result.success, false);
  assert.equal(result.error, 'Your WhatsApp session is not ready.');
});
test('pairing endpoint rejects invalid phone numbers without requesting a code', async () => {
  const { Readable } = require('node:stream');
  let pairingCodeRequested = false;

  const handler = createRequestHandler({
    supabase: {
      auth: {
        getUser: async () => ({
          data: { user: { id: 'authenticated-user-1' } },
          error: null
        })
      },
      schema: () => ({
        from: () => ({
          select: () => ({
            eq: () => ({
              maybeSingle: async () => ({
                data: {
                  id: 'account-uuid-1',
                  phone_e164: '123',
                  account_status: 'pairing_pending'
                },
                error: null
              })
            })
          })
        })
      })
    },
    sessionManager: {
      getClient: () => ({
        async requestPairingCode() {
          pairingCodeRequested = true;
          return '87654321';
        }
      })
    }
  });

  const req = Readable.from(['{}']);
  req.method = 'POST';
  req.url = '/pairing/request';
  req.headers = {
    authorization: 'Bearer valid-access-token'
  };

  let statusCode;
  let responseBody;

  const res = {
    headersSent: false,
    writeHead(status, headers) {
      statusCode = status;
      this.headers = headers;
      this.headersSent = true;
    },
    end(body) {
      responseBody = body;
    }
  };

  await handler(req, res);

  const result = JSON.parse(responseBody);

  assert.equal(statusCode, 400);
  assert.equal(result.success, false);
  assert.equal(result.error, 'Invalid international phone number.');
  assert.equal(pairingCodeRequested, false);
});
test('pairing endpoint blocks the fourth request within ten minutes', async () => {
  const { Readable } = require('node:stream');
  let pairingCodeRequests = 0;

  const handler = createRequestHandler({
    supabase: {
      auth: {
        getUser: async () => ({
          data: { user: { id: 'authenticated-user-1' } },
          error: null
        })
      },
      schema: () => ({
        from: () => ({
          select: () => ({
            eq: () => ({
              maybeSingle: async () => ({
                data: {
                  id: 'account-uuid-1',
                  phone_e164: '233241234567',
                  account_status: 'pairing_pending'
                },
                error: null
              })
            })
          })
        })
      })
    },
    sessionManager: {
      getClient: () => ({
        async requestPairingCode() {
          pairingCodeRequests += 1;
          return '87654321';
        }
      })
    }
  });

  const makeRequest = async () => {
    const req = Readable.from(['{}']);
    req.method = 'POST';
    req.url = '/pairing/request';
    req.headers = {
      authorization: 'Bearer valid-access-token'
    };

    let statusCode;
    let responseBody;
    let responseHeaders;

    const res = {
      headersSent: false,
      writeHead(status, headers) {
        statusCode = status;
        responseHeaders = headers;
        this.headersSent = true;
      },
      end(body) {
        responseBody = body;
      }
    };

    await handler(req, res);

    return {
      statusCode,
      headers: responseHeaders,
      result: JSON.parse(responseBody)
    };
  };

  for (let i = 0; i < 3; i += 1) {
    const response = await makeRequest();

    assert.equal(response.statusCode, 200);
    assert.equal(response.result.success, true);
    assert.equal(response.result.code, '87654321');
  }

  const fourthResponse = await makeRequest();

  assert.equal(fourthResponse.statusCode, 429);
  assert.equal(fourthResponse.result.success, false);
  assert.equal(
    fourthResponse.result.error,
    'Too many pairing requests. Try again later.'
  );
  assert.equal(pairingCodeRequests, 3);
  assert.ok(Number(fourthResponse.headers['Retry-After']) > 0);
});
test('pairing endpoint blocks retries for 60 seconds after a failed request', async () => {
  const { Readable } = require('node:stream');
  let pairingCodeRequests = 0;

  const handler = createRequestHandler({
    supabase: {
      auth: {
        getUser: async () => ({
          data: { user: { id: 'authenticated-user-1' } },
          error: null
        })
      },
      schema: () => ({
        from: () => ({
          select: () => ({
            eq: () => ({
              maybeSingle: async () => ({
                data: {
                  id: 'account-uuid-2',
                  phone_e164: '233241234568',
                  account_status: 'pairing_pending'
                },
                error: null
              })
            })
          })
        })
      })
    },
    sessionManager: {
      getClient: () => ({
        async requestPairingCode() {
          pairingCodeRequests += 1;
          throw new Error('WhatsApp pairing request failed.');
        }
      })
    }
  });

  const makeRequest = async () => {
    const req = Readable.from(['{}']);
    req.method = 'POST';
    req.url = '/pairing/request';
    req.headers = {
      authorization: 'Bearer valid-access-token'
    };

    let statusCode;
    let responseBody;
    let responseHeaders;

    const res = {
      headersSent: false,
      writeHead(status, headers) {
        statusCode = status;
        responseHeaders = headers;
        this.headersSent = true;
      },
      end(body) {
        responseBody = body;
      }
    };

    await handler(req, res);

    return {
      statusCode,
      headers: responseHeaders,
      result: JSON.parse(responseBody)
    };
  };

  const firstResponse = await makeRequest();

  assert.equal(firstResponse.statusCode, 500);

  const secondResponse = await makeRequest();

  assert.equal(secondResponse.statusCode, 429);
  assert.equal(secondResponse.result.success, false);
  assert.equal(
    secondResponse.result.error,
    'Pairing failed recently. Wait before trying again.'
  );
  assert.equal(pairingCodeRequests, 1);
  assert.ok(Number(secondResponse.headers['Retry-After']) > 0);
});
test('pairing endpoint allows a successful retry after cooldown expires', async () => {
  const { Readable } = require('node:stream');
  const originalDateNow = Date.now;
  let fakeNow = originalDateNow();
  let pairingCodeRequests = 0;

  try {
    Date.now = () => fakeNow;

    const handler = createRequestHandler({
      supabase: {
        auth: {
          getUser: async () => ({
            data: { user: { id: 'authenticated-user-1' } },
            error: null
          })
        },
        schema: () => ({
          from: () => ({
            select: () => ({
              eq: () => ({
                maybeSingle: async () => ({
                  data: {
                    id: 'account-uuid-3',
                    phone_e164: '233241234569',
                    account_status: 'pairing_pending'
                  },
                  error: null
                })
              })
            })
          })
        })
      },
      sessionManager: {
        getClient: () => ({
          async requestPairingCode() {
            pairingCodeRequests += 1;

            if (pairingCodeRequests === 1) {
              throw new Error('WhatsApp pairing request failed.');
            }

            return 'ABCD-1234';
          }
        })
      }
    });

    const makeRequest = async () => {
      const req = Readable.from(['{}']);
      req.method = 'POST';
      req.url = '/pairing/request';
      req.headers = {
        authorization: 'Bearer valid-access-token'
      };

      let statusCode;
      let responseBody;

      const res = {
        headersSent: false,
        writeHead(status) {
          statusCode = status;
          this.headersSent = true;
        },
        end(body) {
          responseBody = body;
        }
      };

      await handler(req, res);

      return {
        statusCode,
        result: JSON.parse(responseBody)
      };
    };

    const firstResponse = await makeRequest();
    assert.equal(firstResponse.statusCode, 500);

    fakeNow += 60 * 1000 + 1000;

    const secondResponse = await makeRequest();

    assert.equal(secondResponse.statusCode, 200);
    assert.equal(secondResponse.result.success, true);
    assert.equal(secondResponse.result.code, 'ABCD-1234');
    assert.equal(pairingCodeRequests, 2);
  } finally {
    Date.now = originalDateNow;
  }
});
test('pairing endpoint rejects GET requests', async () => {
  const previousDeveloperIds = process.env.DEVELOPER_IDS;
  const previousEnableWhatsApp = process.env.ENABLE_WHATSAPP;

  process.env.DEVELOPER_IDS = '233241234567';
  process.env.ENABLE_WHATSAPP = 'false';

  let server;

  try {
    ({ server } = startServer({ port: 0 }));
    await once(server, 'listening');

    const response = await fetch(
      `http://127.0.0.1:${server.address().port}/pairing/request`,
      { method: 'GET' }
    );

    const result = await response.json();

    assert.equal(response.status, 404);
    assert.equal(result.success, false);
    assert.equal(result.error, 'Not found');
  } finally {
    if (server?.listening) {
      const closed = once(server, 'close');
      server.close();
      await closed;
    }

    if (previousDeveloperIds === undefined) {
      delete process.env.DEVELOPER_IDS;
    } else {
      process.env.DEVELOPER_IDS = previousDeveloperIds;
    }

    if (previousEnableWhatsApp === undefined) {
      delete process.env.ENABLE_WHATSAPP;
    } else {
      process.env.ENABLE_WHATSAPP = previousEnableWhatsApp;
    }
  }
});
test('pairing endpoint rejects requests when no API token is configured', async () => {
  const previousDeveloperIds = process.env.DEVELOPER_IDS;
  const previousEnableWhatsApp = process.env.ENABLE_WHATSAPP;
  const previousPairingToken = process.env.PAIRING_API_TOKEN;

  process.env.DEVELOPER_IDS = '233241234567';
  process.env.ENABLE_WHATSAPP = 'false';
  delete process.env.PAIRING_API_TOKEN;

  let server;

  try {
    ({ server } = startServer({ port: 0 }));
    await once(server, 'listening');

    const response = await fetch(
      `http://127.0.0.1:${server.address().port}/pairing/request`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': 'Bearer some-token'
        },
        body: JSON.stringify({
          phoneNumber: '233241234567'
        })
      }
    );

    const result = await response.json();

    assert.equal(response.status, 401);
    assert.equal(result.success, false);
    assert.equal(result.error, 'Unauthorized');
  } finally {
    if (server?.listening) {
      const closed = once(server, 'close');
      server.close();
      await closed;
    }

    if (previousDeveloperIds === undefined) {
      delete process.env.DEVELOPER_IDS;
    } else {
      process.env.DEVELOPER_IDS = previousDeveloperIds;
    }

    if (previousEnableWhatsApp === undefined) {
      delete process.env.ENABLE_WHATSAPP;
    } else {
      process.env.ENABLE_WHATSAPP = previousEnableWhatsApp;
    }

    if (previousPairingToken === undefined) {
      delete process.env.PAIRING_API_TOKEN;
    } else {
      process.env.PAIRING_API_TOKEN = previousPairingToken;
    }
  }
});
test('pairing endpoint rejects unauthenticated requests with malformed JSON', async () => {
  const previousDeveloperIds = process.env.DEVELOPER_IDS;
  process.env.DEVELOPER_IDS = '233241234567';

  let server;

  try {
    ({ server } = startServer({ port: 0 }));
    await once(server, 'listening');

    const baseUrl = `http://127.0.0.1:${server.address().port}`;

    const response = await fetch(`${baseUrl}/pairing/request`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json'
      },
      body: '{"phoneNumber":'
    });

    const result = await response.json();

    assert.equal(response.status, 401);
    assert.equal(result.success, false);
    assert.equal(result.error, 'Unauthorized');

    const healthResponse = await fetch(`${baseUrl}/health`);
    const healthResult = await healthResponse.json();

    assert.equal(healthResponse.status, 200);
    assert.equal(healthResult.status, 'healthy');
  } finally {
    if (server?.listening) {
      const closed = once(server, 'close');
      server.close();
      await closed;
    }

    if (previousDeveloperIds === undefined) {
      delete process.env.DEVELOPER_IDS;
    } else {
      process.env.DEVELOPER_IDS = previousDeveloperIds;
    }
  }
});
test('registration endpoint rejects oversized JSON without crashing the server', async () => {
  const previousDeveloperIds = process.env.DEVELOPER_IDS;
  const previousRegistration = process.env.ENABLE_PUBLIC_REGISTRATION;

  process.env.DEVELOPER_IDS = '233241234567';
  process.env.ENABLE_PUBLIC_REGISTRATION = 'true';

  let server;

  try {
    const supabase = {
      auth: {
        getUser: async () => ({
          data: { user: { id: 'authenticated-user-1' } },
          error: null
        })
      }
    };

    ({ server } = startServer({
      port: 0,
      supabase
    }));

    await once(server, 'listening');

    const baseUrl = `http://127.0.0.1:${server.address().port}`;

    await assert.rejects(
      fetch(`${baseUrl}/accounts/register`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': 'Bearer valid-access-token'
        },
        body: JSON.stringify({
          phoneNumber: '233241234567',
          extra: 'A'.repeat(2000)
        })
      })
    );

    const healthResponse = await fetch(`${baseUrl}/health`);
    const healthResult = await healthResponse.json();

    assert.equal(healthResponse.status, 200);
    assert.equal(healthResult.status, 'healthy');
  } finally {
    if (server?.listening) {
      const closed = once(server, 'close');
      server.close();
      await closed;
    }

    if (previousDeveloperIds === undefined) {
      delete process.env.DEVELOPER_IDS;
    } else {
      process.env.DEVELOPER_IDS = previousDeveloperIds;
    }

    if (previousRegistration === undefined) {
      delete process.env.ENABLE_PUBLIC_REGISTRATION;
    } else {
      process.env.ENABLE_PUBLIC_REGISTRATION = previousRegistration;
    }
  }
});
test('pairing code is never exposed in request error logs', async () => {
  const { Readable } = require('node:stream');
  const secretCode = '87654321';
  const logs = [];
  const originalConsoleError = console.error;

  const handler = createRequestHandler({
    supabase: {
      auth: {
        getUser: async () => ({
          data: { user: { id: 'authenticated-user-1' } },
          error: null
        })
      },
      schema: () => ({
        from: () => ({
          select: () => ({
            eq: () => ({
              maybeSingle: async () => ({
                data: {
                  id: 'account-uuid-privacy',
                  phone_e164: '233241234567',
                  account_status: 'pairing_pending'
                },
                error: null
              })
            })
          })
        })
      })
    },
    sessionManager: {
      getClient: () => ({
        async requestPairingCode() {
          throw new Error(`Pairing failed with code ${secretCode}`);
        }
      })
    }
  });

  const req = Readable.from(['{}']);
  req.method = 'POST';
  req.url = '/pairing/request';
  req.headers = {
    authorization: 'Bearer valid-access-token'
  };

  let statusCode;
  let responseBody;

  const res = {
    headersSent: false,
    writeHead(status) {
      statusCode = status;
      this.headersSent = true;
    },
    end(body) {
      responseBody = body;
    }
  };

  try {
    console.error = (...args) => logs.push(args.join(' '));

    await handler(req, res);

    const result = JSON.parse(responseBody);

    assert.equal(statusCode, 500);
    assert.equal(result.error, 'Internal server error');
    assert.equal(responseBody.includes(secretCode), false);
    assert.equal(logs.some(line => line.includes(secretCode)), false);
  } finally {
    console.error = originalConsoleError;
  }
});
test('public registration is disabled by default', async () => {
  const previousSetting = process.env.ENABLE_PUBLIC_REGISTRATION;
  delete process.env.ENABLE_PUBLIC_REGISTRATION;

  const handler = createRequestHandler();
  let statusCode;
  let responseBody;

  const req = {
    method: 'POST',
    url: '/accounts/register',
    headers: {}
  };

  const res = {
    headersSent: false,
    writeHead(status, headers) {
      statusCode = status;
      this.headers = headers;
      this.headersSent = true;
    },
    end(body) {
      responseBody = body;
    }
  };

  try {
    await handler(req, res);

    const data = JSON.parse(responseBody);

    assert.equal(statusCode, 503);
    assert.equal(data.success, false);
    assert.equal(
      data.error,
      'Registration is temporarily unavailable.'
    );
    assert.equal(res.headers['Cache-Control'], 'no-store');
  } finally {
    if (previousSetting === undefined) {
      delete process.env.ENABLE_PUBLIC_REGISTRATION;
    } else {
      process.env.ENABLE_PUBLIC_REGISTRATION = previousSetting;
    }
  }
});
test('registration returns 503 when Supabase is unavailable', async () => {
  const previousSetting = process.env.ENABLE_PUBLIC_REGISTRATION;
  process.env.ENABLE_PUBLIC_REGISTRATION = 'true';

  const handler = createRequestHandler();
  let statusCode;
  let responseBody;

  const req = {
    method: 'POST',
    url: '/accounts/register',
    headers: {}
  };

  const res = {
    writeHead(status) {
      statusCode = status;
    },
    end(body) {
      responseBody = body;
    }
  };

  try {
    await handler(req, res);

    const data = JSON.parse(responseBody);

    assert.equal(statusCode, 503);
    assert.equal(data.success, false);
    assert.equal(data.error, 'Account service is unavailable.');
  } finally {
    if (previousSetting === undefined) {
      delete process.env.ENABLE_PUBLIC_REGISTRATION;
    } else {
      process.env.ENABLE_PUBLIC_REGISTRATION = previousSetting;
    }
  }
});
test('registration creates a pending account successfully', async () => {
  const previousSetting = process.env.ENABLE_PUBLIC_REGISTRATION;
  process.env.ENABLE_PUBLIC_REGISTRATION = 'true';

  const expectedAccount = {
    id: 'test-account-123',
    phoneNumber: '233241234567',
    status: 'pairing_pending',
    createdAt: '2026-11-22T00:00:00.000Z'
  };

  let insertedAccount;

  const supabase = {
        auth: {
      getUser: async () => ({
        data: { user: { id: 'test-user-123' } },
        error: null
      })
    },
    schema(schemaName) {
      assert.equal(schemaName, 'nexabot');
      return this;
    },
    from(tableName) {
      assert.equal(tableName, 'accounts');
      return this;
    },
    insert(record) {
      insertedAccount = record;
      return this;
    },
    select() {
      return this;
    },
    single: async () => ({
      data: {
        id: expectedAccount.id,
        phone_e164: expectedAccount.phoneNumber,
        account_status: expectedAccount.status,
        created_at: expectedAccount.createdAt
      },
      error: null
    })
  };

  const handler = createRequestHandler({ supabase });
  let statusCode;
  let responseBody;

  const { Readable } = require('node:stream');
  const req = Readable.from([
    JSON.stringify({ phoneNumber: '+233 24 123 4567' })
  ]);
  req.method = 'POST';
  req.url = '/accounts/register';
    req.headers = {
    authorization: 'Bearer test-access-token'
  };

  const res = {
    headersSent: false,
    writeHead(status, headers) {
      statusCode = status;
      this.headers = headers;
      this.headersSent = true;
    },
    end(body) {
      responseBody = body;
    }
  };

  try {
    await handler(req, res);

    const data = JSON.parse(responseBody);

    assert.equal(statusCode, 201);
    assert.equal(data.success, true);
    assert.deepEqual(data.account, expectedAccount);
    assert.deepEqual(insertedAccount, {
      auth_user_id: 'test-user-123',
      phone_e164: '233241234567',
      account_status: 'pairing_pending'
    });
    assert.equal(res.headers['Cache-Control'], 'no-store');
  } finally {
    if (previousSetting === undefined) {
      delete process.env.ENABLE_PUBLIC_REGISTRATION;
    } else {
      process.env.ENABLE_PUBLIC_REGISTRATION = previousSetting;
    }
  }
});
test('registration rejects duplicate phone numbers', async () => {
  const previousSetting = process.env.ENABLE_PUBLIC_REGISTRATION;
  process.env.ENABLE_PUBLIC_REGISTRATION = 'true';
  const supabase = {
      auth: {
      getUser: async () => ({
        data: { user: { id: 'test-user-123' } },
        error: null
      })
    },
    schema() {
      return this;
    },
    from() {
      return this;
    },
    insert(record) {
      this.insertedRecord = record;
      return this;
    },
    select() {
      return this;
    },
    eq() {
      return {
        maybeSingle: async () => ({
          data: null,
          error: null
        })
      };
    },
    single: async () => ({
      data: null,
      error: {
        code: '23505',
        message: 'Duplicate key'
      }
    })
  };

  const handler = createRequestHandler({ supabase });
  let statusCode;
  let responseBody;

  const { Readable } = require('node:stream');
  const req = Readable.from([
    JSON.stringify({ phoneNumber: '+233 24 123 4567' })
  ]);

  req.method = 'POST';
  req.url = '/accounts/register';
  req.headers = {
  authorization: 'Bearer test-access-token'
};

  const res = {
    headersSent: false,
    writeHead(status, headers) {
      statusCode = status;
      this.headers = headers;
      this.headersSent = true;
    },
    end(body) {
      responseBody = body;
    }
  };

  try {
    await handler(req, res);

    const data = JSON.parse(responseBody);

    assert.equal(statusCode, 409);
    assert.equal(data.success, false);
    assert.equal(data.error, 'ACCOUNT_ALREADY_EXISTS');
    assert.equal(res.headers['Cache-Control'], 'no-store');
       assert.deepEqual(supabase.insertedRecord, {
      auth_user_id: 'test-user-123',
      phone_e164: '233241234567',
      account_status: 'pairing_pending'
    });
  } finally {
    if (previousSetting === undefined) {
      delete process.env.ENABLE_PUBLIC_REGISTRATION;
    } else {
      process.env.ENABLE_PUBLIC_REGISTRATION = previousSetting;
    }
  }
});
test('registration safely resumes an existing account owned by the authenticated user', async () => {
  const previousSetting = process.env.ENABLE_PUBLIC_REGISTRATION;
  process.env.ENABLE_PUBLIC_REGISTRATION = 'true';

  const existingAccount = {
    id: 'existing-account-123',
    phoneNumber: '233241234567',
    status: 'pairing_pending'
  };
  let lookupUserId;
  let insertCount = 0;

  const supabase = {
    auth: {
      getUser: async () => ({
        data: { user: { id: 'test-user-123' } },
        error: null
      })
    },
    schema(schemaName) {
      assert.equal(schemaName, 'nexabot');
      return this;
    },
    from(tableName) {
      assert.equal(tableName, 'accounts');
      return {
        insert() {
          insertCount += 1;
          return this;
        },
        select() {
          return this;
        },
        single: async () => ({
          data: null,
          error: { code: '23505', message: 'Duplicate key' }
        }),
        eq(column, value) {
          assert.equal(column, 'phone_e164');
          assert.equal(value, existingAccount.phoneNumber);
          return {
            maybeSingle: async () => ({
              data: {
                id: existingAccount.id,
                auth_user_id: 'test-user-123',
                phone_e164: existingAccount.phoneNumber,
                account_status: existingAccount.status
              },
              error: null
            })
          };
        }
      };
    }
  };

  const handler = createRequestHandler({ supabase });
  let statusCode;
  let responseBody;

  const { Readable } = require('node:stream');
  const req = Readable.from([
    JSON.stringify({ phoneNumber: '+233 24 123 4567' })
  ]);
  req.method = 'POST';
  req.url = '/accounts/register';
  req.headers = {
    authorization: 'Bearer test-access-token'
  };

  const res = {
    headersSent: false,
    writeHead(status, headers) {
      statusCode = status;
      this.headers = headers;
      this.headersSent = true;
    },
    end(body) {
      responseBody = body;
    }
  };

  try {
    await handler(req, res);
    const data = JSON.parse(responseBody);

    assert.equal(statusCode, 200);
    assert.equal(data.success, true);
    assert.equal(data.existing, true);
    assert.deepEqual(data.account, existingAccount);
    assert.equal(insertCount, 1);
    assert.equal(res.headers['Cache-Control'], 'no-store');
  } finally {
    if (previousSetting === undefined) {
      delete process.env.ENABLE_PUBLIC_REGISTRATION;
    } else {
      process.env.ENABLE_PUBLIC_REGISTRATION = previousSetting;
    }
  }
});

test('registration rejects invalid phone numbers with 400', async () => {
  const previousSetting = process.env.ENABLE_PUBLIC_REGISTRATION;
  process.env.ENABLE_PUBLIC_REGISTRATION = 'true';

  const handler = createRequestHandler({
  supabase: {
    auth: {
      getUser: async () => ({
        data: { user: { id: 'test-user-123' } },
        error: null
      })
    }
  }
});

  let statusCode;
  let responseBody;

  const { Readable } = require('node:stream');
  const req = Readable.from([
    JSON.stringify({ phoneNumber: 'invalid-number' })
  ]);

  req.method = 'POST';
  req.url = '/accounts/register';
  req.headers = {
  authorization: 'Bearer test-access-token'
};

  const res = {
    headersSent: false,
    writeHead(status, headers) {
      statusCode = status;
      this.headers = headers;
      this.headersSent = true;
    },
    end(body) {
      responseBody = body;
    }
  };

  try {
    await handler(req, res);

    const data = JSON.parse(responseBody);

    assert.equal(statusCode, 400);
    assert.equal(data.success, false);
    assert.equal(
      data.error,
      'Invalid international phone number.'
    );
    assert.equal(res.headers['Cache-Control'], 'no-store');
  } finally {
    if (previousSetting === undefined) {
      delete process.env.ENABLE_PUBLIC_REGISTRATION;
    } else {
      process.env.ENABLE_PUBLIC_REGISTRATION = previousSetting;
    }
  }
});
test('registration rejects a missing phone number with 400', async () => {
  const previousSetting = process.env.ENABLE_PUBLIC_REGISTRATION;
  process.env.ENABLE_PUBLIC_REGISTRATION = 'true';

  const handler = createRequestHandler({
    supabase: {
  auth: {
    getUser: async () => ({
      data: { user: { id: 'test-user-123' } },
      error: null
    })
  }
}
  });

  let statusCode;
  let responseBody;

  const { Readable } = require('node:stream');
  const req = Readable.from([
    JSON.stringify({})
  ]);

  req.method = 'POST';
  req.url = '/accounts/register';
  req.headers = {
  authorization: 'Bearer test-access-token'
};

  const res = {
    headersSent: false,
    writeHead(status, headers) {
      statusCode = status;
      this.headers = headers;
      this.headersSent = true;
    },
    end(body) {
      responseBody = body;
    }
  };

  try {
    await handler(req, res);

    const data = JSON.parse(responseBody);

    assert.equal(statusCode, 400);
    assert.equal(data.success, false);
    assert.equal(
      data.error,
      'Invalid international phone number.'
    );
    assert.equal(res.headers['Cache-Control'], 'no-store');
  } finally {
    if (previousSetting === undefined) {
      delete process.env.ENABLE_PUBLIC_REGISTRATION;
    } else {
      process.env.ENABLE_PUBLIC_REGISTRATION = previousSetting;
    }
  }
});
test('registration rejects malformed JSON with 400', async () => {
  const previousSetting = process.env.ENABLE_PUBLIC_REGISTRATION;
  process.env.ENABLE_PUBLIC_REGISTRATION = 'true';

  const handler = createRequestHandler({
    supabase: {
  auth: {
    getUser: async () => ({
      data: { user: { id: 'test-user-123' } },
      error: null
    })
  }
}
  });

  let statusCode;
  let responseBody;

  const { Readable } = require('node:stream');
  const req = Readable.from(['{invalid json']);

  req.method = 'POST';
  req.url = '/accounts/register';
  req.headers = {
  authorization: 'Bearer test-access-token'
};

  const res = {
    headersSent: false,
    writeHead(status, headers) {
      statusCode = status;
      this.headers = headers;
      this.headersSent = true;
    },
    end(body) {
      responseBody = body;
    }
  };

  try {
    await handler(req, res);

    const data = JSON.parse(responseBody);

    assert.equal(statusCode, 400);
    assert.equal(data.success, false);
    assert.equal(data.error, 'Invalid JSON body.');
    assert.equal(res.headers['Cache-Control'], 'no-store');
  } finally {
    if (previousSetting === undefined) {
      delete process.env.ENABLE_PUBLIC_REGISTRATION;
    } else {
      process.env.ENABLE_PUBLIC_REGISTRATION = previousSetting;
    }
  }
});

test('pairing endpoint rejects requests without Supabase authentication', async () => {
  const { Readable } = require('node:stream');
  const handler = createRequestHandler();

  const req = Readable.from([
    JSON.stringify({ phoneNumber: '233241234567' })
  ]);
  req.method = 'POST';
  req.url = '/pairing/request';
  req.headers = {};

  let statusCode;
  let responseBody;

  const res = {
    headersSent: false,
    writeHead(status, headers) {
      statusCode = status;
      this.headers = headers;
      this.headersSent = true;
    },
    end(body) {
      responseBody = body;
    }
  };

  await handler(req, res);

  const result = JSON.parse(responseBody);

  assert.equal(statusCode, 401);
  assert.equal(result.success, false);
  assert.equal(result.error, 'Unauthorized');
});
test('pairing endpoint verifies supplied Supabase access tokens', async () => {
  const previousToken = process.env.PAIRING_API_TOKEN;
  delete process.env.PAIRING_API_TOKEN;

  let authCalls = 0;

  const handler = createRequestHandler({
    supabase: {
      auth: {
        getUser: async (token) => {
          authCalls++;
          assert.equal(token, 'invalid-access-token');

          return {
            data: { user: null },
            error: { message: 'Invalid token' }
          };
        }
      }
    }
  });

  const { Readable } = require('node:stream');
  const req = Readable.from([
    JSON.stringify({ phoneNumber: '233241234567' })
  ]);

  req.method = 'POST';
  req.url = '/pairing/request';
  req.headers = {
    authorization: 'Bearer invalid-access-token'
  };

  let statusCode;
  let responseBody;

  const res = {
    headersSent: false,
    writeHead(status, headers) {
      statusCode = status;
      this.headers = headers;
      this.headersSent = true;
    },
    end(body) {
      responseBody = body;
    }
  };

  try {
    await handler(req, res);

    const result = JSON.parse(responseBody);

    assert.equal(authCalls, 1);
    assert.equal(statusCode, 401);
    assert.equal(result.success, false);
    assert.equal(result.error, 'Unauthorized');
  } finally {
    if (previousToken === undefined) {
      delete process.env.PAIRING_API_TOKEN;
    } else {
      process.env.PAIRING_API_TOKEN = previousToken;
    }
  }
});test('pairing endpoint uses only the authenticated account and its stored phone number', async () => {
  const { Readable } = require('node:stream');

  let requestedAccountId;
  let requestedPhoneNumber;

  const supabase = {
    auth: {
      getUser: async (token) => {
        assert.equal(token, 'valid-access-token');
        return {
          data: { user: { id: 'authenticated-user-1' } },
          error: null
        };
      }
    },
    schema(schemaName) {
      assert.equal(schemaName, 'nexabot');

      return {
        from(tableName) {
          assert.equal(tableName, 'accounts');

          return {
            select(columns) {
              assert.equal(
                columns,
                'id, phone_e164, account_status'
              );

              return {
                eq(column, value) {
                  assert.equal(column, 'auth_user_id');
                  assert.equal(value, 'authenticated-user-1');

                  return {
                    maybeSingle: async () => ({
                      data: {
                        id: 'account-uuid-1',
                        phone_e164: '233241234567',
                        account_status: 'pairing_pending'
                      },
                      error: null
                    })
                  };
                }
              };
            }
          };
        }
      };
    }
  };

  const sessionManager = {
    getClient(accountId) {
      requestedAccountId = accountId;

      return {
        requestPairingCode: async phoneNumber => {
          requestedPhoneNumber = phoneNumber;
          return '87654321';
        }
      };
    }
  };

  const handler = createRequestHandler({
    supabase,
    sessionManager
  });

  const req = Readable.from([
    JSON.stringify({ phoneNumber: '999999999999' })
  ]);

  req.method = 'POST';
  req.url = '/pairing/request';
  req.headers = {
    authorization: 'Bearer valid-access-token'
  };

  let statusCode;
  let responseBody;

  const res = {
    headersSent: false,
    writeHead(status, headers) {
      statusCode = status;
      this.headers = headers;
      this.headersSent = true;
    },
    end(body) {
      responseBody = body;
    }
  };

  await handler(req, res);

  const result = JSON.parse(responseBody);

  assert.equal(statusCode, 200);
  assert.equal(result.success, true);
  assert.equal(result.code, '87654321');
  assert.equal(requestedAccountId, 'account-uuid-1');
  assert.equal(requestedPhoneNumber, '233241234567');
});
test('authenticated session start flows through readiness to a Baileys pairing code', async () => {
  const { Readable } = require('node:stream');
  const { createSessionManager } = require('../src/session-manager');

  const account = {
    id: '11111111-1111-4111-8111-111111111111',
    phoneNumber: '233241234567',
    status: 'pairing_pending'
  };
  let pairingPhoneNumber;
  let pairingRequests = 0;

  const supabase = {
    auth: {
      getUser: async token => ({
        data: token === 'valid-access-token'
          ? { user: { id: 'authenticated-user-1' } }
          : { user: null },
        error: null
      })
    },
    schema: () => ({
      from: () => ({
        select: () => ({
          eq: () => ({
            maybeSingle: async () => ({
              data: {
                id: account.id,
                phone_e164: account.phoneNumber,
                account_status: account.status
              },
              error: null
            })
          })
        })
      })
    })
  };

  const sessionManager = createSessionManager({
    authRootDir: '/tmp/nexabot-pairing-flow-test',
    startWhatsApp: async options => ({
      async requestPairingCode(phoneNumber) {
        pairingRequests += 1;
        pairingPhoneNumber = phoneNumber;
        options.onCode?.('87654321');
        return '87654321';
      },
      async destroy() {}
    })
  });

  const handler = createRequestHandler({
    supabase,
    sessionManager,
    createCommandEngine: () => ({
      handle: async () => {},
      authorizer: { authorize: () => ({ allowed: true }) }
    })
  });

  const sendRequest = async (url, method = 'POST') => {
    const req = Readable.from(['{}']);
    req.method = method;
    req.url = url;
    req.headers = { authorization: 'Bearer valid-access-token' };

    let statusCode;
    let responseBody;
    const res = {
      headersSent: false,
      writeHead(status, headers) {
        statusCode = status;
        this.headers = headers;
        this.headersSent = true;
      },
      end(body) {
        responseBody = body;
      }
    };

    await handler(req, res);
    return { statusCode, body: JSON.parse(responseBody), headers: res.headers };
  };

  const startResponse = await sendRequest('/session/start');
  assert.equal(startResponse.statusCode, 202);
  assert.equal(startResponse.body.success, true);

  // The endpoint deliberately responds while the WhatsApp socket starts.
  await new Promise(resolve => setImmediate(resolve));

  const session = sessionManager.getSession(account.id);
  assert.equal(session.pairingReady, true);

  const pairingResponse = await sendRequest('/pairing/request');
  assert.equal(pairingResponse.statusCode, 200);
  assert.equal(pairingResponse.body.success, true);
  assert.equal(pairingResponse.body.code, '87654321');
  assert.equal(pairingPhoneNumber, account.phoneNumber);
  assert.equal(pairingRequests, 1);

  await sessionManager.stopSession(account.id);
});

test('session start rejects unauthenticated requests', async () => {
  const { Readable } = require('node:stream');
  let sessionStarted = false;

  const handler = createRequestHandler({
    supabase: {
      auth: {
        getUser: async () => ({
          data: { user: null },
          error: new Error('Invalid token')
        })
      }
    },
    sessionManager: {
      getSession: () => null,
      startSession: async () => {
        sessionStarted = true;
      }
    },
    commandEngine: {}
  });

  const req = Readable.from(['{}']);
  req.method = 'POST';
  req.url = '/session/start';
  req.headers = {};

  let statusCode;
  let responseBody;

  const res = {
    headersSent: false,
    writeHead(status, headers) {
      statusCode = status;
      this.headers = headers;
      this.headersSent = true;
    },
    end(body) {
      responseBody = body;
    }
  };

  await handler(req, res);

  const result = JSON.parse(responseBody);

  assert.equal(statusCode, 401);
  assert.equal(result.success, false);
  assert.equal(result.error, 'Unauthorized');
  assert.equal(sessionStarted, false);
});
test('session start creates a session for the authenticated account', async () => {
  const { Readable } = require('node:stream');

  const { createNexaBot } = require('../src/index');
  let startedOptions;
  let factoryAccount;
  let commandEngine;

  const supabase = {
    auth: {
      getUser: async token => ({
        data: {
          user: token === 'valid-access-token'
            ? { id: 'authenticated-user-1' }
            : null
        },
        error: null
      })
    },
    schema: () => ({
      from: () => ({
        select: () => ({
          eq: () => ({
            maybeSingle: async () => ({
              data: {
                id: 'account-uuid-1',
                phone_e164: '233241234567',
                account_status: 'pairing_pending'
              },
              error: null
            })
          })
        })
      })
    })
  };

  const sessionManager = {
    getSession: () => null,
    startSession: async options => {
      startedOptions = options;
      return {
        accountId: options.accountId,
        status: 'waiting_for_pairing'
      };
    }
  };

  const handler = createRequestHandler({
    supabase,
    sessionManager,
    createCommandEngine: ({ account }) => {
      factoryAccount = account;
      commandEngine = createNexaBot({
        developerIds: ['233200000001'],
        deployerId: account.phoneNumber
      });
      commandEngine.register({
        name: 'devtest',
        permission: 'developer',
        execute: async () => 'Developer access granted'
      });
      return commandEngine;
    }
  });

  const req = Readable.from(['{}']);
  req.method = 'POST';
  req.url = '/session/start';
  req.headers = {
    authorization: 'Bearer valid-access-token'
  };

  let statusCode;
  let responseBody;

  const res = {
    headersSent: false,
    writeHead(status, headers) {
      statusCode = status;
      this.headers = headers;
      this.headersSent = true;
    },
    end(body) {
      responseBody = body;
    }
  };

  await handler(req, res);

  const result = JSON.parse(responseBody);

  assert.equal(statusCode, 202);
  assert.equal(result.success, true);
  assert.equal(result.session.accountId, 'account-uuid-1');
  assert.equal(result.session.status, 'starting');
  assert.equal(startedOptions.accountId, 'account-uuid-1');
  assert.equal(startedOptions.phoneNumber, '233241234567');
  assert.equal(factoryAccount.id, 'account-uuid-1');
  assert.equal(factoryAccount.phoneNumber, '233241234567');
  assert.equal(startedOptions.commandEngine, commandEngine);
  const accountDeployerAccess =
    startedOptions.commandEngine.authorizer.authorize('233241234567');
  const otherAccountAccess =
    startedOptions.commandEngine.authorizer.authorize('233240000999');
  const developerAccess =
    startedOptions.commandEngine.authorizer.authorize('233200000001');

  assert.equal(accountDeployerAccess.role, 'deployer');
  assert.equal(accountDeployerAccess.allowed, true);
  assert.equal(otherAccountAccess.role, 'unauthorized');
  assert.equal(otherAccountAccess.allowed, false);
  assert.equal(developerAccess.role, 'developer');
  assert.equal(developerAccess.allowed, true);

  const developerOnlyResult = await startedOptions.commandEngine.handle({
    text: '.devtest',
    senderId: '233241234567'
  });
  assert.equal(developerOnlyResult.code, 'DEVELOPER_ONLY');
});
test('session start cannot create a session for another user account', async () => {
  const { Readable } = require('node:stream');
  let sessionStarted = false;
  let accountLookupUserId;

  const supabase = {
    auth: {
      getUser: async () => ({
        data: { user: { id: 'different-user-1' } },
        error: null
      })
    },
    schema: () => ({
      from: () => ({
        select: () => ({
          eq: (column, value) => {
            assert.equal(column, 'auth_user_id');
            accountLookupUserId = value;

            return {
              maybeSingle: async () => ({
                data: null,
                error: null
              })
            };
          }
        })
      })
    })
  };

  const sessionManager = {
    getSession: () => null,
    startSession: async () => {
      sessionStarted = true;
    }
  };

  const handler = createRequestHandler({
    supabase,
    sessionManager,
    commandEngine: {}
  });

  const req = Readable.from(['{}']);
  req.method = 'POST';
  req.url = '/session/start';
  req.headers = {
    authorization: 'Bearer valid-access-token'
  };

  let statusCode;
  let responseBody;

  const res = {
    headersSent: false,
    writeHead(status, headers) {
      statusCode = status;
      this.headers = headers;
      this.headersSent = true;
    },
    end(body) {
      responseBody = body;
    }
  };

  await handler(req, res);

  const result = JSON.parse(responseBody);

  assert.equal(statusCode, 404);
  assert.equal(result.success, false);
  assert.equal(result.error, 'NexaBot account not found.');
  assert.equal(accountLookupUserId, 'different-user-1');
  assert.equal(sessionStarted, false);
});
test('session start does not create duplicate sessions', async () => {
  const { Readable } = require('node:stream');
  let existingSession = null;
  let startCalls = 0;

  const supabase = {
    auth: {
      getUser: async () => ({
        data: { user: { id: 'authenticated-user-1' } },
        error: null
      })
    },
    schema: () => ({
      from: () => ({
        select: () => ({
          eq: () => ({
            maybeSingle: async () => ({
              data: {
                id: 'account-uuid-1',
                phone_e164: '233241234567',
                account_status: 'pairing_pending'
              },
              error: null
            })
          })
        })
      })
    })
  };

  const sessionManager = {
    getSession: () => existingSession,
    startSession: async options => {
      startCalls++;
      existingSession = {
        accountId: options.accountId,
        status: 'waiting_for_pairing'
      };
      return existingSession;
    }
  };

  const handler = createRequestHandler({
    supabase,
    sessionManager,
    commandEngine: {}
  });

  const sendRequest = async () => {
    const req = Readable.from(['{}']);
    req.method = 'POST';
    req.url = '/session/start';
    req.headers = {
      authorization: 'Bearer valid-access-token'
    };

    let statusCode;
    let responseBody;

    const res = {
      headersSent: false,
      writeHead(status, headers) {
        statusCode = status;
        this.headers = headers;
        this.headersSent = true;
      },
      end(body) {
        responseBody = body;
      }
    };

    await handler(req, res);

    return {
      statusCode,
      result: JSON.parse(responseBody)
    };
  };

  const firstResponse = await sendRequest();
  const secondResponse = await sendRequest();

  assert.equal(firstResponse.statusCode, 202);
  assert.equal(secondResponse.statusCode, 200);
  assert.equal(firstResponse.result.session.accountId, 'account-uuid-1');
  assert.equal(secondResponse.result.session.accountId, 'account-uuid-1');
  assert.equal(startCalls, 1);
});
test('session start handles WhatsApp startup failures', async () => {
  const { Readable } = require('node:stream');

  const supabase = {
    auth: {
      getUser: async () => ({
        data: { user: { id: 'authenticated-user-1' } },
        error: null
      })
    },
    schema: () => ({
      from: () => ({
        select: () => ({
          eq: () => ({
            maybeSingle: async () => ({
              data: {
                id: 'account-uuid-1',
                phone_e164: '233241234567',
                account_status: 'pairing_pending'
              },
              error: null
            })
          })
        })
      })
    })
  };

  let loggedStartupError;
  const originalConsoleError = console.error;
  console.error = (...args) => {
    loggedStartupError = args;
  };

  const handler = createRequestHandler({
    supabase,
    sessionManager: {
      getSession: () => null,
      startSession: async () => {
        throw new Error('WhatsApp connection failed');
      }
    },
    commandEngine: {}
  });

  const req = Readable.from(['{}']);
  req.method = 'POST';
  req.url = '/session/start';
  req.headers = {
    authorization: 'Bearer valid-access-token'
  };

  let statusCode;
  let responseBody;

  const res = {
    headersSent: false,
    writeHead(status, headers) {
      statusCode = status;
      this.headers = headers;
      this.headersSent = true;
    },
    end(body) {
      responseBody = body;
    }
  };

  try {
    await handler(req, res);
    await Promise.resolve();

    const result = JSON.parse(responseBody);

    assert.equal(statusCode, 202);
    assert.equal(result.success, true);
    assert.equal(result.session.status, 'starting');
    assert.equal(loggedStartupError[0], '[Session] Background startup failed:');
    assert.equal(loggedStartupError[1].message, 'WhatsApp connection failed');
    assert.equal(responseBody.includes('WhatsApp connection failed'), false);
  } finally {
    console.error = originalConsoleError;
  }
});


test('session start responds while WhatsApp initialization remains pending', async () => {
  const { Readable } = require('node:stream');
  let resolveStartup;
  let statusCode;
  let responseBody;

  const startup = new Promise(resolve => {
    resolveStartup = resolve;
  });

  const handler = createRequestHandler({
    supabase: {
      auth: {
        getUser: async token => ({
          data: {
            user: token === 'valid-access-token'
              ? { id: 'authenticated-user-1' }
              : null
          },
          error: null
        })
      },
      schema: () => ({
        from: () => ({
          select: () => ({
            eq: () => ({
              maybeSingle: async () => ({
                data: {
                  id: 'account-uuid-1',
                  phone_e164: '233241234567',
                  account_status: 'pairing_pending'
                },
                error: null
              })
            })
          })
        })
      })
    },
    sessionManager: {
      getSession: () => null,
      startSession: () => startup
    },
    commandEngine: { handle: async () => {} }
  });

  const req = Readable.from(['{}']);
  req.method = 'POST';
  req.url = '/session/start';
  req.headers = {
    authorization: 'Bearer valid-access-token'
  };

  const res = {
    headersSent: false,
    writeHead(status) {
      statusCode = status;
      this.headersSent = true;
    },
    end(body) {
      responseBody = body;
    }
  };

  await handler(req, res);

  assert.equal(statusCode, 202);
  assert.equal(JSON.parse(responseBody).session.status, 'starting');

  resolveStartup({ accountId: 'account-uuid-1', status: 'starting' });
});