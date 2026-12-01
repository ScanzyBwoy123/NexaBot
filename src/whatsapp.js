
'use strict';

const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const { Client, LocalAuth } = require('whatsapp-web.js');
const puppeteer = require('puppeteer');
const { execFileSync, execSync } = require('node:child_process');

const { createIdentityResolver } = require('./core/identityResolver');

// Report the exact Puppeteer packages resolved in the deployed container.
function readInstalledPackageVersion(packageName) {
  try {
    let currentPath = require.resolve(packageName, { paths: [__dirname] });
    currentPath = path.dirname(currentPath);

    while (true) {
      const manifestPath = path.join(currentPath, 'package.json');
      try {
        const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
        if (manifest.name === packageName) return manifest.version;
      } catch {
        // Continue walking up until the package root is found.
      }

      const parentPath = path.dirname(currentPath);
      if (parentPath === currentPath) return 'not-found';
      currentPath = parentPath;
    }
  } catch (error) {
    return `unavailable: ${error.code || error.message}`;
  }
}

console.log('[Diagnostics] Puppeteer runtime configuration:', {
  puppeteerVersion: readInstalledPackageVersion('puppeteer'),
  puppeteerCoreVersion: readInstalledPackageVersion('puppeteer-core'),
  protocolTimeoutMs: 180000,
  protocolTimeoutSource: 'Puppeteer default; no override configured in NexaBot'
});

// Check the installed Chromium version.
try {
  console.log(
    '[Diagnostics] Chromium version:',
    execFileSync(
      process.env.PUPPETEER_EXECUTABLE_PATH || '/usr/lib/chromium/chromium',
      ['--version'],
      { encoding: 'utf8' }
    ).trim()
  );
} catch (error) {
  console.error(
    '[Diagnostics] Chromium version check failed:',
    error.message
  );
}

// Chromium SingletonLock symlink targets use the form hostname-pid.
function parseChromiumLockOwnerPid(target) {
  if (typeof target !== 'string') {
    return null;
  }

  const match = target.match(/-(\d+)$/);
  return match ? match[1] : null;
}

// Find browser processes that are actually using this exact profile.
function findChromiumProcessesUsingProfile(profileDir) {
  const expectedProfile = path.resolve(profileDir);
  let entries;

  try {
    entries = fs.readdirSync('/proc');
  } catch (error) {
    console.error('[Diagnostics] Unable to inspect /proc safely:', error.message);
    return null;
  }

  const matches = [];

  for (const pid of entries.filter(name => /^\d+$/.test(name))) {
    try {
      const command = fs.readFileSync(
        path.join('/proc', pid, 'cmdline'),
        'utf8'
      ).replace(/\0/g, ' ').trim();

      const isChromium = /chromium|chrome/i.test(command);
      const usesProfile =
        command.includes(`--user-data-dir=${expectedProfile}`) ||
        command.includes(`--user-data-dir ${expectedProfile}`);

      if (isChromium && usesProfile) {
        matches.push({ pid, command: command.slice(0, 300) });
      }
    } catch {
      // A process may exit while /proc is being inspected.
    }
  }

  return matches;
}

// Remove only stale Chromium singleton symlinks. WhatsApp auth data is untouched.
function isChromiumProcessCommand(command) {
  if (typeof command !== 'string' || !command.trim()) return false;
  // Match the executable itself, not incidental text in a Node script path
  // such as "chromium-lock-recovery.test.js".
  const executable = command.trim().split(/\s+/)[0].replace(/^['"]|['"]$/g, '');
  return /^(?:chrome|chromium|chrome-headless-shell)(?:\.exe)?$/i.test(path.basename(executable));
}

function recoverStaleChromiumLocks(profileDir) {
  // Chromium records the hostname-PID owner in SingletonLock.
  // SingletonSocket points to a temporary Unix socket path, not a process.
  const lockPath = path.join(profileDir, 'SingletonLock');
  let lockTarget;

  try {
    const lockStat = fs.lstatSync(lockPath);
    if (!lockStat.isSymbolicLink()) {
      return { recovered: false, reason: 'lock-not-symlink' };
    }
    lockTarget = fs.readlinkSync(lockPath);
  } catch (error) {
    return {
      recovered: false,
      reason: error.code === 'ENOENT' ? 'lock-not-found' : 'lock-inspection-failed'
    };
  }

  const ownerMatch = lockTarget.match(/^(.+)-(\d+)$/);
  if (!ownerMatch) {
    return { recovered: false, reason: 'unrecognized-lock-owner' };
  }

  const [, ownerHost, ownerPid] = ownerMatch;

  let ownerCommand = null;
  try {
    ownerCommand = fs.readFileSync(
      path.join('/proc', ownerPid, 'cmdline'),
      'utf8'
    ).replace(/\0/g, ' ').trim();
  } catch {
    // The original PID may no longer exist.
  }

  const activeProcesses = findChromiumProcessesUsingProfile(profileDir);
  if (activeProcesses === null) {
    return { recovered: false, reason: 'process-inspection-unavailable' };
  }

  if (activeProcesses.length > 0) {
    console.log('[Diagnostics] Preserving Chromium locks; profile is active:', activeProcesses);
    return { recovered: false, reason: 'chromium-still-uses-profile' };
  }

  // Persistent volumes survive container replacement, so SingletonLock may
  // contain the previous container hostname. Recover it only after /proc
  // confirms no local Chromium process uses this exact profile and the PID
  // currently visible in this container is not a Chromium process.
  if (ownerHost !== os.hostname() && isChromiumProcessCommand(ownerCommand)) {
    return { recovered: false, reason: 'foreign-owner-pid-matches-chromium' };
  }

  console.log('[Diagnostics] Stale Chromium lock owner:', {
    ownerHost,
    ownerPid,
    ownerCommand: ownerCommand || 'process-not-found'
  });

  const removed = [];
  for (const name of ['SingletonLock', 'SingletonSocket', 'SingletonCookie']) {
    const lockPath = path.join(profileDir, name);
    try {
      const details = fs.lstatSync(lockPath);
      if (!details.isSymbolicLink()) continue;
      fs.unlinkSync(lockPath);
      removed.push(name);
    } catch (error) {
      if (error.code !== 'ENOENT') {
        console.error(`[Diagnostics] Could not remove stale ${name} symlink:`, error.message);
      }
    }
  }

  console.log('[Diagnostics] Removed stale Chromium singleton symlinks:', removed);
  return { recovered: removed.length > 0, removed, ownerPid, ownerCommand };
}

// Inspect Chromium processes. Called after initialization fails.
function inspectChromiumProcesses() {
  try {
    const processes = fs.readdirSync('/proc')
      .filter(name => /^\d+$/.test(name))
      .map(pid => {
        try {
          const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
          const rest = stat.slice(stat.lastIndexOf(')') + 2).split(' ');

          const command = fs.readFileSync(
            `/proc/${pid}/cmdline`,
            'utf8'
          )
            .replace(/\0/g, ' ')
            .trim();

          if (!/chromium|chrome/i.test(command)) {
            return null;
          }

          return {
            pid,
            ppid: rest[1],
            state: rest[0],
            command: command.slice(0, 500)
          };
        } catch {
          return null;
        }
      })
      .filter(Boolean);

    console.log(
      '[Diagnostics] Chromium process information:',
      JSON.stringify(processes)
    );
  } catch (error) {
    console.log(
      '[Diagnostics] Process inspection failed:',
      error.message
    );
  }
}

function createWhatsAppClient(options = {}) {
  const authDir = path.resolve(
    options.authDir ||
    process.env.NEXABOT_AUTH_DIR ||
    '.nexabot-auth'
  );

  const clientId = options.clientId || 'nexabot';

  const profileDir = path.join(
    authDir,
    `session-${clientId}`
  );

  const lockFiles = [
    'SingletonLock',
    'SingletonSocket',
    'SingletonCookie'
  ];

  console.log('[Diagnostics] Auth directory:', authDir);
  console.log('[Diagnostics] Client ID:', clientId);
  console.log('[Diagnostics] Expected Chromium profile:', profileDir);

  const recovery = recoverStaleChromiumLocks(profileDir);
  console.log('[Diagnostics] Chromium stale-lock recovery:', recovery);

  for (const file of lockFiles) {
    const lockPath = path.join(profileDir, file);

    try {
      const details = fs.lstatSync(lockPath);
      let target = null;
      let ownerPid = null;
      let ownerAlive = null;
      let ownerCommand = null;

      if (details.isSymbolicLink()) {
        target = fs.readlinkSync(lockPath);
        const ownerPidValue = parseChromiumLockOwnerPid(target);

        if (ownerPidValue) {
          ownerPid = ownerPidValue;
          const procPath = path.join('/proc', ownerPid);

          ownerAlive = fs.existsSync(procPath);

          if (ownerAlive) {
            try {
              ownerCommand = fs.readFileSync(
                path.join(procPath, 'cmdline'),
                'utf8'
              ).replace(/\0/g, ' ').trim().slice(0, 300);
            } catch {
              ownerCommand = 'unavailable';
            }
          }
        }
      }

      console.log(`[Diagnostics] ${file}:`, {
        exists: true,
        isSymbolicLink: details.isSymbolicLink(),
        target,
        ownerPid,
        ownerAlive,
        ownerCommand
      });
    } catch (error) {
      if (error.code === 'ENOENT') {
        console.log(`[Diagnostics] ${file}: NOT FOUND`);
      } else {
        console.log(`[Diagnostics] ${file} inspection failed:`, error.message);
      }
    }
  }

  // Only verified stale symlinks are eligible for recovery; active and foreign-host locks remain untouched.

  const client = new Client({
    authTimeoutMs: 120000,

    authStrategy: new LocalAuth({
      clientId,
      dataPath: authDir
    }),

    puppeteer: {
      executablePath:
        process.env.PUPPETEER_EXECUTABLE_PATH || undefined,

      headless: true,
      dumpio: true,

      args: [
        '--headless=new',
        '--no-sandbox',
        '--disable-setuid-sandbox',
        '--disable-dev-shm-usage',
        '--disable-gpu'
      ]
    }
  });

  return client;
}

function registerWhatsAppEvents(client, handlers = {}) {
  client.on('loading_screen', (percent, message) => {
    console.log('[WhatsApp] Loading screen:', {
      percent,
      message
    });
  });

  client.on('change_state', state => {
    console.log('[WhatsApp] Connection state changed:', state);
  });

  client.on('qr', qr => {
    handlers.onQR?.(qr);
  });

  client.on('code', code => {
    handlers.onCode?.(code);
  });

  client.on('authenticated', () => {
    handlers.onAuthenticated?.();
  });

  client.on('ready', () => {
    handlers.onReady?.();
  });

  client.on('auth_failure', message => {
    handlers.onAuthFailure?.(message);
  });

  client.on('disconnected', reason => {
    handlers.onDisconnected?.(reason);
  });

  return client;
}

function registerMessageHandler(client, commandEngine, handlers = {}) {
  if (!client || typeof client.on !== 'function') {
    throw new Error('Invalid WhatsApp client.');
  }

  if (!commandEngine || typeof commandEngine.handle !== 'function') {
    throw new Error('Invalid command engine.');
  }

  const identityResolver =
    typeof client.getContactLidAndPhone === 'function'
      ? createIdentityResolver(client)
      : null;

  const suppressedMessageIds = new Set();
  const suppressedTimers = new Map();

  let pendingReplyCount = 0;
  const bufferedOutgoingMessages = [];

  function rememberSuppressedMessage(messageId) {
    if (!messageId) {
      return;
    }

    suppressedMessageIds.add(messageId);

    const timer = setTimeout(() => {
      suppressedMessageIds.delete(messageId);
      suppressedTimers.delete(messageId);
    }, 60000);

    suppressedTimers.set(messageId, timer);
  }

  function isSuppressedMessage(message) {
    const messageId = message?.id?._serialized;

    if (!messageId || !suppressedMessageIds.has(messageId)) {
      return false;
    }

    suppressedMessageIds.delete(messageId);

    const timer = suppressedTimers.get(messageId);

    if (timer) {
      clearTimeout(timer);
      suppressedTimers.delete(messageId);
    }

    return true;
  }

  async function processMessage(message, isOutgoing = false) {
    if (!message || typeof message.body !== 'string') {
      return;
    }

    if (isOutgoing && !message.fromMe) {
      return;
    }

    if (!isOutgoing && message.fromMe) {
      return;
    }

    const chatId = message.from;

    const senderId = isOutgoing
      ? client.info?.wid?._serialized
      : message.author || message.from;

    if (!senderId) {
      return;
    }

    try {
      let commandSenderId = senderId;

      if (
        typeof senderId === 'string' &&
        senderId.toLowerCase().endsWith('@lid') &&
        identityResolver
      ) {
        const resolved = await identityResolver.resolve(senderId);

        if (resolved) {
          commandSenderId = resolved.pn;
        }
      }

      const access =
        commandEngine.authorizer?.authorize(commandSenderId);

      if (!access || !access.allowed) {
        return;
      }

      await commandEngine.handle({
        text: message.body,
        senderId: commandSenderId,
        originalSenderId: senderId,
        chatId,
        message,

        reply: async response => {
          pendingReplyCount++;

          try {
            const sentMessage = await message.reply(response);

            const sentMessageId =
              sentMessage?.id?._serialized;

            if (sentMessageId) {
              rememberSuppressedMessage(sentMessageId);
            }

            return sentMessage;
          } finally {
            pendingReplyCount--;

            if (pendingReplyCount === 0) {
              const buffered =
                bufferedOutgoingMessages.splice(0);

              for (const outgoingMessage of buffered) {
                if (!isSuppressedMessage(outgoingMessage)) {
                  void processMessage(outgoingMessage, true);
                }
              }
            }
          }
        }
      });
    } catch (error) {
      if (typeof handlers.onError === 'function') {
        try {
          handlers.onError(error, message);
        } catch {
          // Prevent error-handler failures from escaping.
        }
      }
    }
  }

  client.on('message', message => {
    return processMessage(message, false);
  });

  client.on('message_create', message => {
    if (!message || !message.fromMe) {
      return;
    }

    if (pendingReplyCount > 0) {
      bufferedOutgoingMessages.push(message);
      return;
    }

    if (isSuppressedMessage(message)) {
      return;
    }

    return processMessage(message, true);
  });

  return client;
}

// Observe the Puppeteer page while whatsapp-web.js performs its own injection/auth wait.
// This is diagnostic-only: it never navigates, reloads, changes auth state, or edits the profile.
function monitorWhatsAppStartupPage(client) {
  let page = null;
  let attached = false;
  let stopped = false;
  const safeRequestPath = requestUrl => {
    try { const parsed = new URL(requestUrl); return `${parsed.origin}${parsed.pathname}`; }
    catch { return '[unparseable URL]'; }
  };
  const attach = candidate => {
    if (!candidate || attached || stopped) return;
    page = candidate;
    attached = true;
    console.log('[Diagnostics] WhatsApp page created:', { url: page.url() });
    page.on('pageerror', error => console.error('[Diagnostics] WhatsApp page JavaScript error:', error?.message || String(error)));
    page.on('requestfailed', request => console.warn('[Diagnostics] WhatsApp request failed:', {
      url: safeRequestPath(request.url()), error: request.failure()?.errorText || 'unknown'
    }));
    page.on('response', response => {
      if (response.status() >= 400) console.warn('[Diagnostics] WhatsApp HTTP response error:', {
        status: response.status(), url: safeRequestPath(response.url())
      });
    });
  };
  const poll = setInterval(() => {
    try { attach(client.pupPage); }
    catch (error) { console.warn('[Diagnostics] Could not inspect WhatsApp page handle:', error.message); }
  }, 500);
  poll.unref?.();
  return {
    async snapshot(reason) {
      try {
        attach(client.pupPage);
        if (!page || page.isClosed()) {
          console.warn('[Diagnostics] WhatsApp startup page snapshot:', { reason, pageAvailable: Boolean(page), pageClosed: page ? page.isClosed() : null });
          return;
        }
        const details = await page.evaluate(() => ({
          url: location.href, title: document.title, userAgent: navigator.userAgent,
          whatsappDebugVersion: window.Debug?.VERSION ?? null, documentReadyState: document.readyState
        }));
        console.warn('[Diagnostics] WhatsApp startup page snapshot:', { reason, ...details });
      } catch (error) {
        console.warn('[Diagnostics] WhatsApp startup page snapshot failed:', { reason, error: error.message });
      }
    },
    stop() { stopped = true; clearInterval(poll); }
  };
}

async function startWhatsApp(options = {}) {
  const commandEngine = options.commandEngine;

  if (!commandEngine || typeof commandEngine.handle !== 'function') {
    throw new Error('Invalid command engine.');
  }

  const client = createWhatsAppClient(options);

  const authDir = path.resolve(
    options.authDir ||
    process.env.NEXABOT_AUTH_DIR ||
    '.nexabot-auth'
  );

  const clientId = options.clientId || 'nexabot';

  const profileDir = path.join(
    authDir,
    `session-${clientId}`
  );

  registerWhatsAppEvents(client, options);
  registerMessageHandler(client, commandEngine, options);

  client.on('remote_session_saved', () => {
    console.log('[WhatsApp] Remote session saved');
  });

  client.on('loading_screen', (percent, message) => {
    console.log('[WhatsApp] Page loading:', percent, message);
  });

  client.on('error', error => {
    console.error('[WhatsApp] Client error:', error);
  });

  console.log('[WhatsApp] Starting client.initialize()');
  const startupDiagnostics = monitorWhatsAppStartupPage(client);

  try {
    await client.initialize();
    startupDiagnostics.stop();

    console.log('[WhatsApp] client.initialize() completed');
  } catch (error) {
    await startupDiagnostics.snapshot('client.initialize() failed before cleanup');
    startupDiagnostics.stop();
    console.log(
      '[Diagnostics] Profile directory exists:',
      fs.existsSync(profileDir)
    );

    console.log(
      '[Diagnostics] Profile directory contents:',
      fs.existsSync(profileDir)
        ? fs.readdirSync(profileDir)
        : 'Directory missing'
    );

    // Inspect Chromium after initialization failure.
    inspectChromiumProcesses();

    console.error('[WhatsApp] client.initialize() failed:', {
      errorType: typeof error,
      errorValue: error,
      errorMessage: error?.message,
      errorStack: error?.stack
    });

    try {
      if (typeof client.destroy === 'function') {
        await Promise.race([
          client.destroy(),
          new Promise(resolve => setTimeout(resolve, 10000))
        ]);
      }
    } catch (cleanupError) {
      if (typeof options.onCleanupError === 'function') {
        try {
          options.onCleanupError(cleanupError);
        } catch {
          // Prevent cleanup-handler failures from escaping.
        }
      }
    }

    if (typeof options.onError === 'function') {
      try {
        options.onError(error);
      } catch {
        // Prevent error-handler failures from escaping.
      }
    }

    throw error;
  }

  return client;
}

async function requestPairingCode(client, phoneNumber) {
  if (!client || typeof client.requestPairingCode !== 'function') {
    throw new Error('WhatsApp client is not ready.');
  }

  const normalizedNumber = String(phoneNumber || '')
    .replace(/\D/g, '');

  if (!/^[1-9]\d{7,14}$/.test(normalizedNumber)) {
    throw new Error('Invalid international phone number.');
  }

  return client.requestPairingCode(normalizedNumber, true);
}

module.exports = {
  createWhatsAppClient,
  registerWhatsAppEvents,
  registerMessageHandler,
  startWhatsApp,
  requestPairingCode,
  parseChromiumLockOwnerPid,
  recoverStaleChromiumLocks
};
