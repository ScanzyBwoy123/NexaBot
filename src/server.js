'use strict';

const path = require('node:path');
const http = require('node:http');
const fs = require('node:fs');
const crypto = require('node:crypto');
const { createNexaBot } = require('./index');
const {
  createSupabaseClient,
  verifySupabaseConnection
} = require('./supabase');
const { createAccountService } = require('./accounts');
const { createSupabaseAuth } = require('./supabase-auth');
function safeTokenMatch(provided, expected) {
  if (typeof provided !== 'string' || typeof expected !== 'string') {
    return false;
  }

  const providedBuffer = Buffer.from(provided);
  const expectedBuffer = Buffer.from(expected);

  return providedBuffer.length === expectedBuffer.length &&
    crypto.timingSafeEqual(providedBuffer, expectedBuffer);
}
const { startWhatsApp, requestPairingCode } = require('./whatsapp');
const { createSessionManager } = require('./session-manager');
async function verifyPersistentStorage() {
  const storageDir = process.env.NEXABOT_AUTH_DIR || '.nexabot-auth';
  const markerPath = `${storageDir}/.nexabot-volume-check`;
  const markerContent = 'NexaBot persistent storage verified';

  await fs.promises.mkdir(storageDir, { recursive: true });

  try {
    const existing = await fs.promises.readFile(markerPath, 'utf8');

    if (existing !== markerContent) {
      throw new Error('Storage marker content does not match.');
    }

    return 'verified';
  } catch (error) {
    if (error.code !== 'ENOENT') {
      throw error;
    }

    await fs.promises.writeFile(markerPath, markerContent, {
      flag: 'wx'
    });

    return 'created';
  }
}
function validateConfiguration(options = {}) {
  const developerIds = (process.env.DEVELOPER_IDS || '')
    .split(',')
    .map(id => id.trim())
    .filter(Boolean);

  const deployerId = (process.env.DEPLOYER_ID || '').trim();
  const port = options.port ?? Number(process.env.PORT || 3000);

  if (developerIds.length === 0) {
    throw new Error('DEVELOPER_IDS must be configured.');
  }

  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error('Invalid server port.');
  }

  return { developerIds, deployerId, port };
}
function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let body = '';

    req.on('data', chunk => {
      body += chunk;

      if (body.length > 1024) {
        reject(new Error('Request body too large.'));
        req.destroy();
      }
    });

    req.on('end', () => {
      try {
        resolve(JSON.parse(body || '{}'));
      } catch {
        reject(new Error('Invalid JSON body.'));
      }
    });

    req.on('error', reject);
  });
}

function createRequestHandler(options = {}) {
      const supabaseAuth =
    options.supabase?.auth &&
    typeof options.supabase.auth.getUser === 'function'
      ? createSupabaseAuth(options.supabase)
      : null;
  const pairingAttempts = new Map();
  const failedPairingCooldowns = new Map();
  const pairingResetLocks = new Set();
  const failedPairingCooldownMs = 60 * 1000;
  const pairingWindowMs = 10 * 60 * 1000;
  const maxPairingAttempts = 3;
    const allowedOrigin = 'https://scanzybwoy123.github.io';

  function applyCors(req, res) {
    const origin = req.headers.origin;

    if (origin === allowedOrigin) {
      res.setHeader('Access-Control-Allow-Origin', allowedOrigin);
      res.setHeader('Vary', 'Origin');
      res.setHeader(
        'Access-Control-Allow-Headers',
        'Authorization, Content-Type'
      );
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    }

    if (req.method === 'OPTIONS') {
      res.writeHead(origin === allowedOrigin ? 204 : 403);
      res.end();
      return true;
    }

    return false;
  }
  return async (req, res) => {
   try {
     if (applyCors(req, res)) return;
     const requestUrl = new URL(req.url, 'http://localhost');
     const requestPath = requestUrl.pathname.replace(/\/+$/, '') || '/';
     const accountIdFromQuery = requestUrl.searchParams.get('accountId');

      if (req.method === 'GET' && requestPath === '/health') {
        res.writeHead(200, {
          'Content-Type': 'application/json',
          'Cache-Control': 'no-store'
        });

        res.end(JSON.stringify({
          success: true,
          status: 'healthy',
          service: 'NexaBot'
        }));

        return;
      }
      if (req.method === 'GET' && requestPath === '/accounts') {
        const sendJson = (status, data) => {
          res.writeHead(status, {
            'Content-Type': 'application/json',
            'Cache-Control': 'no-store'
          });
          res.end(JSON.stringify(data));
        };
        const authorization = req.headers.authorization || '';
        const accessToken = authorization.startsWith('Bearer ')
          ? authorization.slice(7).trim()
          : '';
        const user = supabaseAuth
          ? await supabaseAuth.verifyAccessToken(accessToken)
          : null;
        if (!user) {
          sendJson(401, { success: false, error: 'Unauthorized' });
          return;
        }
        const accountService = createAccountService(options.supabase);
        const accounts = await accountService.getAccountsForUser(user.id);
        sendJson(200, { success: true, accounts });
        return;
      }
      if (req.method === 'POST' && requestPath === '/session/start') {
  const sendJson = (status, data) => {
    res.writeHead(status, {
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store'
    });
    res.end(JSON.stringify(data));
  };

  if (!supabaseAuth || !options.supabase) {
    sendJson(503, {
      success: false,
      error: 'Authentication service is unavailable.'
    });
    return;
  }

  if (
    !options.sessionManager ||
    (
      typeof options.createCommandEngine !== 'function' &&
      !options.commandEngine
    )
  ) {
    sendJson(503, {
      success: false,
      error: 'Session service is unavailable.'
    });
    return;
  }

  const authorization = req.headers.authorization || '';
  const accessToken = authorization.startsWith('Bearer ')
    ? authorization.slice(7).trim()
    : '';

  const user = await supabaseAuth.verifyAccessToken(accessToken);

  if (!user) {
    sendJson(401, {
      success: false,
      error: 'Unauthorized'
    });
    return;
  }

  const body = await readJsonBody(req);
  if (typeof body.accountId !== 'string' || !body.accountId.trim()) {
    sendJson(400, { success: false, error: 'A NexaBot account ID is required.' });
    return;
  }
  const accountService = createAccountService(options.supabase);
  const account = await accountService.getAccountForUser(user.id, body.accountId);

  if (!account) {
    sendJson(404, {
      success: false,
      error: 'NexaBot account not found.'
    });
    return;
  }

  const existingSession = options.sessionManager.getSession(account.id);

  if (existingSession) {
    sendJson(200, {
      success: true,
      session: existingSession
    });
    return;
  }

  // Each account gets an isolated command engine. Its stored WhatsApp
  // number is the deployer for this session; global developers are supplied
  // by the factory configured at server startup.
  const commandEngine = typeof options.createCommandEngine === 'function'
    ? options.createCommandEngine({ account })
    : options.commandEngine;

  const startPromise = options.sessionManager.startSession({
    accountId: account.id,
    phoneNumber: account.phoneNumber,
    commandEngine
  });

  // WhatsApp socket startup can take a moment. Keep the HTTP request
  // responsive while the session manager tracks startup in the background.
  startPromise.catch(error => {
    console.error('[Session] Background startup failed:', {
      accountId: account.id,
      message: error?.message
    });
  });

  const session = options.sessionManager.getSession(account.id) || {
    accountId: account.id,
    status: 'starting'
  };

  sendJson(202, {
    success: true,
    session
  });
  return;
}
      if (req.method === 'GET' && requestPath === '/session/status') {
        const sendJson = (status, data) => {
          res.writeHead(status, {
            'Content-Type': 'application/json',
            'Cache-Control': 'no-store'
          });
          res.end(JSON.stringify(data));
        };

        const authorization = req.headers.authorization || '';
        const accessToken = authorization.startsWith('Bearer ')
          ? authorization.slice(7).trim()
          : '';
        const user = supabaseAuth
          ? await supabaseAuth.verifyAccessToken(accessToken)
          : null;

        if (!user) {
          sendJson(401, { success: false, error: 'Unauthorized' });
          return;
        }

        if (typeof accountIdFromQuery !== 'string' || !accountIdFromQuery.trim()) {
          sendJson(400, { success: false, error: 'A NexaBot account ID is required.' });
          return;
        }
        const accountService = options.supabase
          ? createAccountService(options.supabase)
          : null;
        const account = accountService
          ? await accountService.getAccountForUser(user.id, accountIdFromQuery)
          : null;

        if (!account) {
          sendJson(404, {
            success: false,
            error: 'NexaBot account not found.'
          });
          return;
        }

        const session = typeof options.sessionManager?.getSession === 'function'
          ? options.sessionManager.getSession(account.id)
          : null;
        const pairingReady = Boolean(session?.pairingReady);

        sendJson(200, {
          success: true,
          session: session
            ? { ...session, pairingReady }
            : { accountId: account.id, status: 'not_started', pairingReady: false },
          phoneNumber: account.phoneNumber
        });
        return;
      }
            if (req.method === 'POST' && requestPath === '/pairing/reset') {
        const sendJson = (status, data) => {
          res.writeHead(status, {
            'Content-Type': 'application/json',
            'Cache-Control': 'no-store'
          });
          res.end(JSON.stringify(data));
        };

        if (!supabaseAuth || !options.supabase || !options.sessionManager?.restartSession) {
          sendJson(503, {
            success: false,
            error: 'Pairing recovery service is unavailable.'
          });
          return;
        }

        const authorization = req.headers.authorization || '';
        const accessToken = authorization.startsWith('Bearer ')
          ? authorization.slice(7).trim()
          : '';
        const user = await supabaseAuth.verifyAccessToken(accessToken);
        if (!user) {
          sendJson(401, { success: false, error: 'Unauthorized' });
          return;
        }

        const body = await readJsonBody(req);
        if (body.confirmReset !== true) {
          sendJson(400, {
            success: false,
            error: 'Explicit confirmation is required before backing up and resetting WhatsApp credentials.'
          });
          return;
        }

        if (typeof body.accountId !== 'string' || !body.accountId.trim()) {
          sendJson(400, { success: false, error: 'A NexaBot account ID is required.' });
          return;
        }
        const accountService = createAccountService(options.supabase);
        const account = await accountService.getAccountForUser(user.id, body.accountId);
        if (!account) {
          sendJson(404, { success: false, error: 'NexaBot account not found.' });
          return;
        }

        // Prevent overlapping resets from racing while the old session is stopped
        // and its credential directory is backed up and replaced.
        if (pairingResetLocks.has(account.id)) {
          sendJson(409, {
            success: false,
            error: 'A WhatsApp pairing reset is already in progress.'
          });
          return;
        }

        pairingResetLocks.add(account.id);
        try {
          const commandEngine = typeof options.createCommandEngine === 'function'
            ? options.createCommandEngine({ account })
            : options.commandEngine;
          if (!commandEngine) {
            sendJson(503, { success: false, error: 'Command service is unavailable.' });
            return;
          }

          const result = await options.sessionManager.restartSession({
            accountId: account.id,
            phoneNumber: account.phoneNumber,
            commandEngine,
            resetAuth: true
          });

          pairingAttempts.delete(account.phoneNumber);
          failedPairingCooldowns.delete(account.phoneNumber);
          sendJson(202, {
            success: true,
            message: 'Previous credentials were backed up and a fresh pairing session was started.',
            session: options.sessionManager.getSession(account.id) || result
          });
          return;
        } finally {
          pairingResetLocks.delete(account.id);
        }
      }

      if (req.method === 'POST' && requestPath === '/accounts/register') {
        const sendJson = (status, data) => {
          res.writeHead(status, {
            'Content-Type': 'application/json',
            'Cache-Control': 'no-store'
          });
          res.end(JSON.stringify(data));
        };

        if (process.env.ENABLE_PUBLIC_REGISTRATION !== 'true') {
          sendJson(503, {
            success: false,
            error: 'Registration is temporarily unavailable.'
          });
          return;
        }

        if (!options.supabase) {
          sendJson(503, {
            success: false,
            error: 'Account service is unavailable.'
          });
          return;
        }
                if (!supabaseAuth) {
          sendJson(503, {
            success: false,
            error: 'Authentication service is unavailable.'
          });
          return;
        }

        const authorization = req.headers.authorization || '';
        const accessToken = authorization.startsWith('Bearer ')
          ? authorization.slice(7).trim()
          : '';

        const user = await supabaseAuth.verifyAccessToken(accessToken);

        if (!user) {
          sendJson(401, {
            success: false,
            error: 'Unauthorized'
          });
          return;
        }
        const body = await readJsonBody(req);
        const accountService = createAccountService(options.supabase);

           const result = await accountService.registerPendingAccount(
          body.phoneNumber,
          user.id
        );

        if (!result.success) {
          sendJson(409, {
            success: false,
            error: result.error
          });
          return;
        }

        sendJson(result.existing ? 200 : 201, {
          success: true,
          existing: Boolean(result.existing),
          account: result.account
        });
        return;
      }
          if (req.method === 'POST' && requestPath === '/pairing/request') {
                const authorization = req.headers.authorization || '';
        const accessToken = authorization.startsWith('Bearer ')
          ? authorization.slice(7)
          : '';

        const user = supabaseAuth
          ? await supabaseAuth.verifyAccessToken(accessToken)
          : null;

        if (!user) {
          res.writeHead(401, {
            'Content-Type': 'application/json',
            'Cache-Control': 'no-store'
          });

          res.end(JSON.stringify({
            success: false,
            error: 'Unauthorized'
          }));

          return;
        }

                const body = await readJsonBody(req);
        if (typeof body.accountId !== 'string' || !body.accountId.trim()) {
          res.writeHead(400, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
          res.end(JSON.stringify({ success: false, error: 'A NexaBot account ID is required.' }));
          return;
        }
        const accountService = options.supabase
          ? createAccountService(options.supabase)
          : null;

        const account = accountService
          ? await accountService.getAccountForUser(user.id, body.accountId)
          : null;

        if (!account) {
          res.writeHead(404, {
            'Content-Type': 'application/json',
            'Cache-Control': 'no-store'
          });

          res.end(JSON.stringify({
            success: false,
            error: 'NexaBot account not found.'
          }));

          return;
        }

        const session = typeof options.sessionManager?.getSession === 'function'
          ? options.sessionManager.getSession(account.id)
          : null;
        const client = options.sessionManager?.getClient(account.id);

        if (!client || session?.pairingReady === false) {
          res.writeHead(503, {
            'Content-Type': 'application/json',
            'Cache-Control': 'no-store'
          });

          res.end(JSON.stringify({
            success: false,
            error: 'Your WhatsApp session is not ready.'
          }));

          return;
        }
        const normalizedPhoneNumber = account.phoneNumber;
        const now = Date.now();
        const previousAttempt = pairingAttempts.get(normalizedPhoneNumber);

        if (previousAttempt && now - previousAttempt.startedAt >= pairingWindowMs) {
          pairingAttempts.delete(normalizedPhoneNumber);
        }

        const attempt = pairingAttempts.get(normalizedPhoneNumber);

        if (attempt && attempt.count >= maxPairingAttempts) {
          res.writeHead(429, {
            'Content-Type': 'application/json',
            'Cache-Control': 'no-store',
            'Retry-After': String(
              Math.ceil((pairingWindowMs - (now - attempt.startedAt)) / 1000)
            )
          });

          res.end(JSON.stringify({
            success: false,
            error: 'Too many pairing requests. Try again later.'
          }));

          return;
        }

        if (attempt) {
          attempt.count += 1;
        } else {
          pairingAttempts.set(normalizedPhoneNumber, {
            count: 1,
            startedAt: now
          });
        }

        
        const cooldownUntil = failedPairingCooldowns.get(normalizedPhoneNumber);

        if (cooldownUntil && Date.now() < cooldownUntil) {
          const retryAfter = Math.ceil(
            (cooldownUntil - Date.now()) / 1000
          );

          res.writeHead(429, {
            'Content-Type': 'application/json',
            'Cache-Control': 'no-store',
            'Retry-After': String(retryAfter)
          });

          res.end(JSON.stringify({
            success: false,
            error: 'Pairing failed recently. Wait before trying again.'
          }));

          return;
        }

        if (cooldownUntil) {
          failedPairingCooldowns.delete(normalizedPhoneNumber);
        }

        let code;

        try {
          code = await requestPairingCode(client, account.phoneNumber);
          failedPairingCooldowns.delete(normalizedPhoneNumber);
        } catch (error) {
          failedPairingCooldowns.set(
            normalizedPhoneNumber,
            Date.now() + failedPairingCooldownMs
          );

          throw error;
        }



        res.writeHead(200, {
          'Content-Type': 'application/json',
          'Cache-Control': 'no-store'
        });

        res.end(JSON.stringify({
          success: true,
          code
        }));

        return;
      }
      res.writeHead(404, {
  'Content-Type': 'application/json',
  'Cache-Control': 'no-store'
});

      res.end(JSON.stringify({
        success: false,
        error: 'Not found'
      }));
    } catch (error) {
    console.error('NexaBot request error:', {
  requestUrl: req.url,
  errorType: typeof error,
  errorValue: String(error),
  message: error?.message,
  stack: error?.stack
});  
      
      if (!res.headersSent) {
        const isBadRequest =
  error.message === 'Invalid international phone number.' ||
  error.message === 'Invalid JSON body.';

res.writeHead(isBadRequest ? 400 : 500, {
  'Content-Type': 'application/json',
  'Cache-Control': 'no-store'
});

res.end(JSON.stringify({
  success: false,
  error: isBadRequest
    ? error.message
    : 'Internal server error'
}));

      } else {
        res.destroy();
      }
    }
  };
}

function startServer(options = {}) {
  const supabase = options.supabase || (
  process.env.SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY
    ? createSupabaseClient()
    : null
);
  const config = validateConfiguration(options);

  // Keep a registry instance for startup diagnostics. Live sessions receive
  // their own command engine through createCommandEngine below.
  const bot = createNexaBot({
    developerIds: config.developerIds,
    deployerId: config.deployerId
  });

  const createCommandEngine = ({ account } = {}) => {
    if (!account || typeof account.phoneNumber !== 'string' || !account.phoneNumber) {
      throw new Error('A registered account phone number is required.');
    }

    const authRootDir = path.resolve(
      process.env.NEXABOT_AUTH_DIR || '.nexabot-auth'
    );
    return createNexaBot({
      developerIds: config.developerIds,
      deployerId: account.phoneNumber,
      settingsFile: path.join(authRootDir, account.id, 'nexabot-settings.json')
    });
  };

const sessionManager = createSessionManager({
  startWhatsApp: options.startWhatsApp || startWhatsApp,
  authRootDir: process.env.NEXABOT_AUTH_DIR
});

const server = http.createServer(createRequestHandler({
  sessionManager,
  supabase,
  createCommandEngine
}));

    server.on('error', error => {
    console.error('NexaBot server error:', error.message);

    if (require.main === module) {
      process.exitCode = 1;
    }

    if (typeof options.onError === 'function') {
      options.onError(error);
    }
  });

  verifyPersistentStorage()
.then(async storageStatus => {
    console.log(`NexaBot persistent storage marker: ${storageStatus}`);
    if (supabase && require.main === module) {
      await verifySupabaseConnection(supabase);
      console.log('NexaBot Supabase connectivity check passed.');
    } else if (require.main === module) {
      throw new Error('Supabase client is not configured.');
    }
    server.listen(config.port, () => {
      console.log(
        `NexaBot server listening on port ${server.address().port}`
      );
      console.log(`Registered commands: ${bot.list().length}`);
      console.log('NexaBot persistent storage check passed.');
    });
  })
  .catch(error => {
    console.error('NexaBot persistent storage check failed:', error.message);
    process.exitCode = 1;

    if (typeof options.onError === 'function') {
      options.onError(error);
    }
  });
    return { server, bot, sessionManager };
}

if (require.main === module) {
  try {
    startServer();
  } catch (error) {
    console.error('NexaBot startup failed:', error.message);
    process.exitCode = 1;
  }
}

module.exports = {
  startServer,
  validateConfiguration,
  createRequestHandler
};
