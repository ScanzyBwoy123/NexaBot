'use strict';

const path = require('node:path');
const http = require('node:http');
const fs = require('node:fs');
const crypto = require('node:crypto');
const { verifyPaystackWebhookSignature, verifyPaystackTransaction } = require('./paystack');
const { createNexaBot } = require('./index');
const { createAccountService, normalizePhoneNumber } = require('./accounts');
const { createSupabaseService } = require('./supabase-rest');
const { startWhatsApp, requestPairingCode } = require('./whatsapp');
const { createSessionManager } = require('./session-manager');

async function verifyPersistentStorage() {
  const storageDir = process.env.NEXABOT_DATA_DIR || process.env.NEXABOT_AUTH_DIR || '.nexabot-auth';
  const markerPath = path.join(storageDir, '.nexabot-volume-check');
  const markerContent = 'NexaBot persistent storage verified';
  await fs.promises.mkdir(storageDir, { recursive: true });
  try {
    const existing = await fs.promises.readFile(markerPath, 'utf8');
    if (existing !== markerContent) throw new Error('Storage marker content does not match.');
    return 'verified';
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    await fs.promises.writeFile(markerPath, markerContent, { flag: 'wx' });
    return 'created';
  }
}


async function inspectStorageReadOnly() {
  const storageDir = path.resolve(process.env.NEXABOT_DATA_DIR || process.env.NEXABOT_AUTH_DIR || '.nexabot-auth');
  let dataExists = false;
  let dataWritable = false;

  try {
    const rootStats = await fs.promises.lstat(storageDir);
    dataExists = rootStats.isDirectory() && !rootStats.isSymbolicLink();
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }

  if (dataExists) {
    const probePath = path.join(storageDir, '.byteharbor-write-test-' + crypto.randomUUID());
    let handle;
    try {
      handle = await fs.promises.open(probePath, 'wx', 0o600);
      await handle.close();
      handle = null;
      dataWritable = true;
    } catch {
      dataWritable = false;
    } finally {
      if (handle) {
        try { await handle.close(); } catch {}
      }
      try { await fs.promises.unlink(probePath); } catch {}
    }
  }

  async function countRegularFiles(directory) {
    let count = 0;
    const entries = await fs.promises.readdir(directory, { withFileTypes: true });
    for (const entry of entries) {
      const target = path.join(directory, entry.name);
      if (entry.isFile()) count += 1;
      else if (entry.isDirectory()) count += await countRegularFiles(target);
    }
    return count;
  }

  const accountIds = [
    ['old', 'f7d2c2cb-ea19-42de-a2ed-1de467a65624'],
    ['new', '36af0ab3-8015-447d-9025-afd2876292e8']
  ];
  const accounts = await Promise.all(accountIds.map(async ([label, accountId]) => {
    const accountDir = path.join(storageDir, accountId);
    const authDir = path.join(accountDir, 'baileys');
    let accountDirectoryExists = false;
    let baileysDirectoryExists = false;
    let hasCredentialFile = false;
    let authFileCount = 0;

    try {
      const stats = await fs.promises.lstat(accountDir);
      accountDirectoryExists = stats.isDirectory() && !stats.isSymbolicLink();
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }

    if (accountDirectoryExists) {
      try {
        const stats = await fs.promises.lstat(authDir);
        baileysDirectoryExists = stats.isDirectory() && !stats.isSymbolicLink();
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
      }
    }

    if (baileysDirectoryExists) {
      authFileCount = await countRegularFiles(authDir);
      try {
        const stats = await fs.promises.lstat(path.join(authDir, 'creds.json'));
        hasCredentialFile = stats.isFile() && !stats.isSymbolicLink();
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
      }
    }

    return {
      label,
      accountDirectoryExists,
      baileysDirectoryExists,
      hasCredentialFile,
      authFileCount
    };
  }));

  let registryFileExists = false;
  let registryReadable = false;
  let registryAccounts = [];

  if (dataExists) {
    const registryPath = path.join(storageDir, 'accounts.json');
    try {
      const registryStats = await fs.promises.lstat(registryPath);
      registryFileExists = registryStats.isFile() && !registryStats.isSymbolicLink();
      if (registryFileExists) {
        const parsed = JSON.parse(await fs.promises.readFile(registryPath, 'utf8'));
        const storedAccounts = Array.isArray(parsed.accounts) ? parsed.accounts : [];
        registryReadable = true;
        const knownAccounts = [
          ['old', '233554279349'],
          ['new', '233597650556']
        ];
        registryAccounts = knownAccounts.map(([label, phoneNumber]) => {
          const account = storedAccounts.find(item => item && item.phoneNumber === phoneNumber);
          return {
            label,
            registered: Boolean(account),
            status: account && typeof account.status === 'string' ? account.status : null,
            tokenHashExists: Boolean(account && typeof account.tokenHash === 'string' && /^[a-f0-9]{64}$/i.test(account.tokenHash))
          };
        });
      }
    } catch (error) {
      if (error.code !== 'ENOENT') registryReadable = false;
    }
  }

  return {
    dataExists,
    dataWritable,
    accounts,
    accountRegistry: { fileExists: registryFileExists, readable: registryReadable, accounts: registryAccounts }
  };
}


async function inspectTargetAccountStorageReadOnly() {
  const accountId = '0b9d9153-ec15-44c7-b800-3a90988fc1de';
  const storageDir = path.resolve(
    process.env.NEXABOT_AUTH_DIR ||
    process.env.NEXABOT_DATA_DIR ||
    '.nexabot-auth'
  );
  const result = {
    accountId,
    storageRootExists: false,
    accountDirectoryExists: false,
    baileysDirectoryExists: false,
    credsFileExists: false,
    authFileCount: 0
  };

  async function isRealDirectory(target) {
    try {
      const stats = await fs.promises.lstat(target);
      return stats.isDirectory() && !stats.isSymbolicLink();
    } catch (error) {
      if (error.code === 'ENOENT') return false;
      throw error;
    }
  }

  async function countRegularFiles(directory) {
    let count = 0;
    const entries = await fs.promises.readdir(directory, { withFileTypes: true });
    for (const entry of entries) {
      const target = path.join(directory, entry.name);
      if (entry.isFile()) count += 1;
      else if (entry.isDirectory()) count += await countRegularFiles(target);
    }
    return count;
  }

  result.storageRootExists = await isRealDirectory(storageDir);
  if (!result.storageRootExists) return result;

  const accountDir = path.join(storageDir, accountId);
  result.accountDirectoryExists = await isRealDirectory(accountDir);
  if (!result.accountDirectoryExists) return result;

  const authDir = path.join(accountDir, 'baileys');
  result.baileysDirectoryExists = await isRealDirectory(authDir);
  if (!result.baileysDirectoryExists) return result;

  result.authFileCount = await countRegularFiles(authDir);
  try {
    const credsStats = await fs.promises.lstat(path.join(authDir, 'creds.json'));
    result.credsFileExists = credsStats.isFile() && !credsStats.isSymbolicLink();
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }

  return result;
}

function matchesStorageDiagnosticSecret(provided, expected) {
  if (typeof provided !== 'string' || typeof expected !== 'string' || !expected) return false;
  const actualBytes = Buffer.from(provided, 'utf8');
  const expectedBytes = Buffer.from(expected, 'utf8');
  return actualBytes.length === expectedBytes.length && crypto.timingSafeEqual(actualBytes, expectedBytes);
}

function validateConfiguration(options = {}) {
  const developerIds = (process.env.DEVELOPER_IDS || '').split(',').map(id => id.trim()).filter(Boolean);
  const deployerId = (process.env.DEPLOYER_ID || '').trim();
  const port = options.port ?? Number(process.env.PORT || 3000);
  if (developerIds.length === 0) throw new Error('DEVELOPER_IDS must be configured.');
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('Invalid server port.');
  return { developerIds, deployerId, port };
}

function readJsonBody(req, limit = 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let oversized = false;
    let settled = false;
    req.on('data', chunk => {
      if (oversized) return;
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      size += buffer.length;
      if (size > limit) {
        oversized = true;
        chunks.length = 0;
        settled = true;
        reject(new Error('Request body too large.'));
        // Continue draining the request so the server can return HTTP 413.
        return;
      }
      chunks.push(buffer);
    });
    req.on('end', () => {
      if (settled) return;
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')); }
      catch { reject(new Error('Invalid JSON body.')); }
    });
    req.on('error', error => {
      if (!settled) reject(error);
    });
  });
}

function readRawBody(req, limit = 65536) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let oversized = false;
    let settled = false;
    req.on('data', chunk => {
      if (oversized) return;
      size += chunk.length;
      if (size > limit) {
        oversized = true;
        chunks.length = 0;
        settled = true;
        reject(new Error('Request body too large.'));
        // Drain the remaining request instead of destroying the socket, so
        // the handler can return a clean 413 response.
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (!settled) resolve(Buffer.concat(chunks));
    });
    req.on('error', error => {
      if (!settled) reject(error);
    });
  });
}

async function getAccountStorageBytes(storageRoot, accountId) {
  if (typeof accountId !== 'string' || !/^[0-9a-f-]{36}$/i.test(accountId)) return 0;
  const accountRoot = path.resolve(storageRoot, accountId);
  if (!accountRoot.startsWith(path.resolve(storageRoot) + path.sep)) return 0;
  async function measure(directory) {
    let total = 0;
    let entries;
    try { entries = await fs.promises.readdir(directory, { withFileTypes: true }); }
    catch (error) { if (error.code === 'ENOENT') return 0; throw error; }
    for (const entry of entries) {
      const target = path.join(directory, entry.name);
      if (entry.isDirectory()) total += await measure(target);
      else if (entry.isFile()) {
        try { total += (await fs.promises.stat(target)).size; } catch (error) {
          if (error.code !== 'ENOENT') throw error;
        }
      }
    }
    return total;
  }
  return measure(accountRoot);
}

function createUsageRecorder(supabaseService) {
  const pending = new Map();
  let flushing = false;
  function record(accountId, metric, increment = 1) {
    if (!supabaseService || typeof supabaseService.incrementUsageMetric !== 'function') return;
    if (typeof accountId !== 'string' || !accountId || !['messages_received','commands_processed','media_received','automation_events'].includes(metric)) return;
    const key = accountId + ':' + metric;
    pending.set(key, (pending.get(key) || 0) + Math.max(1, Math.min(Number(increment) || 1, 100000)));
  }
  async function flush() {
    if (flushing || !pending.size || !supabaseService) return;
    flushing = true;
    try {
      for (const [key, count] of Array.from(pending.entries())) {
        const separator = key.lastIndexOf(':');
        const accountId = key.slice(0, separator);
        const metric = key.slice(separator + 1);
        try {
          await supabaseService.incrementUsageMetric(accountId, metric, count);
          const remaining = (pending.get(key) || 0) - count;
          if (remaining > 0) pending.set(key, remaining);
          else pending.delete(key);
        } catch (error) {
          console.warn('[Usage] Could not persist customer metrics:', { accountId, metric, message: error?.message });
        }
      }
    } finally { flushing = false; }
  }
  const timer = setInterval(() => { void flush(); }, 30000);
  timer.unref?.();
  return { record, flush, close: async () => { clearInterval(timer); await flush(); } };
}

function createRequestHandler(options = {}) {
  const accountService = options.accountService || createAccountService({ dataDir: options.dataDir });
  const supabaseService = options.supabaseService || null;
  const pairingAttempts = new Map();
  const failedPairingCooldowns = new Map();
  const pairingWindowMs = 10 * 60 * 1000;
  const failedPairingCooldownMs = 60 * 1000;
  const maxPairingAttempts = 3;
  const allowedOrigin = 'https://scanzybwoy123.github.io';

  function sendJson(res, status, data, extraHeaders = {}) {
    res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...extraHeaders });
    res.end(JSON.stringify(data));
  }

  return async (req, res) => {
    async function getAuthenticatedUser() {
      if (!supabaseService) {
        sendJson(res, 503, { success: false, error: 'Authentication service is not configured.' });
        return null;
      }
      const authorization = req.headers.authorization || '';
      const match = /^Bearer (.+)$/.exec(authorization);
      const user = match ? await supabaseService.verifyAccessToken(match[1]) : null;
      if (!user) {
        sendJson(res, 401, { success: false, error: 'Sign in with a verified email address to continue.' });
        return null;
      }
      return user;
    }

    try {
      const origin = req.headers.origin;
      if (origin === allowedOrigin) {
        res.setHeader('Access-Control-Allow-Origin', allowedOrigin);
        res.setHeader('Vary', 'Origin');
        res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
        res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
      }
      if (req.method === 'OPTIONS') {
        res.writeHead(origin === allowedOrigin ? 204 : 403);
        res.end();
        return;
      }

      const url = new URL(req.url, 'http://localhost');
      const route = url.pathname.replace(/\/+$/, '') || '/';

      if (req.method === 'GET' && route === '/health') {
        sendJson(res, 200, { success: true, status: 'online', service: 'NexaBot', authConfigured: Boolean(supabaseService) });
        return;
      }
      if (req.method === 'POST' && route === '/webhooks/paystack') {
        const secret = process.env.PAYSTACK_SECRET_KEY;
        if (!secret || !supabaseService) {
          sendJson(res, 503, { success: false, error: 'Payment verification is not configured.' });
          return;
        }
        const rawBody = await readRawBody(req);
        if (!verifyPaystackWebhookSignature(rawBody, req.headers, secret)) {
          sendJson(res, 401, { success: false, error: 'Invalid payment webhook signature.' });
          return;
        }
        let event;
        try { event = JSON.parse(rawBody.toString('utf8')); }
        catch {
          sendJson(res, 400, { success: false, error: 'Invalid webhook payload.' });
          return;
        }
        if (event?.event !== 'charge.success' || !event?.data?.reference) {
          sendJson(res, 200, { success: true, ignored: true });
          return;
        }
        const reference = String(event.data.reference);
        const transaction = await supabaseService?.getBillingTransaction(reference);
        if (!transaction || transaction.status === 'failed') {
          sendJson(res, 200, { success: true, ignored: true });
          return;
        }
        const payment = await verifyPaystackTransaction(reference, transaction, secret);
        await supabaseService.completeBillingTransaction(reference, payment.id, {
          channel: payment.channel || null,
          currency: payment.currency,
          amount: payment.amount,
          status: payment.status
        });
        sendJson(res, 200, { success: true });
        return;
      }

      if (req.method === 'POST' && route === '/billing/initialize') {
        const user = await getAuthenticatedUser();
        if (!user) return;
        if (!supabaseService || typeof supabaseService.reserveBillingTransaction !== 'function') {
          sendJson(res, 503, { success: false, error: 'Billing is temporarily unavailable.' });
          return;
        }
        const secret = process.env.PAYSTACK_SECRET_KEY;
        if (!secret) {
          sendJson(res, 503, { success: false, error: 'Payment checkout is not configured yet.' });
          return;
        }
        const body = await readJsonBody(req);
        if (typeof body.accountId !== 'string' || !/^[0-9a-f-]{36}$/i.test(body.accountId)) {
          sendJson(res, 400, { success: false, error: 'A valid NexaBot account is required.' });
          return;
        }
        const account = await supabaseService.getAccountForUser(body.accountId, user.id);
        if (!account) {
          sendJson(res, 403, { success: false, error: 'You do not have access to this NexaBot account.' });
          return;
        }
        if (account.account_status === 'disabled') {
          sendJson(res, 403, { success: false, error: 'This NexaBot account is suspended. Contact support.' });
          return;
        }
        if (account.is_lifetime_free) {
          sendJson(res, 409, { success: false, error: 'This account already has lifetime access.' });
          return;
        }
        const reference = 'nexabot_' + crypto.randomUUID().replace(/-/g, '');
        const invoice = await supabaseService.reserveBillingTransaction(account.id, user.id, reference);
        let checkout;
        try {
          const payload = {
            email: invoice.email,
            amount: String(invoice.amountPesewas),
            currency: 'GHS',
            reference,
            channels: ['card', 'mobile_money', 'bank', 'ussd'],
            callback_url: process.env.NEXABOT_PAYMENT_CALLBACK_URL || 'https://scanzybwoy123.github.io/NexaBot/'
          };
          const response = await fetch('https://api.paystack.co/transaction/initialize', {
            method: 'POST',
            headers: {
              Authorization: 'Bearer ' + secret,
              'Content-Type': 'application/json',
              Accept: 'application/json'
            },
            body: JSON.stringify(payload),
            signal: AbortSignal.timeout(10000)
          });
          checkout = await response.json().catch(() => null);
          if (!response.ok || checkout?.status !== true || !checkout?.data?.authorization_url) {
            throw new Error('Paystack did not create a checkout session.');
          }
          await supabaseService.setBillingCheckoutUrl(reference, checkout.data.authorization_url);
          const savedTransaction = await supabaseService.getBillingTransaction(reference);
          if (!savedTransaction || savedTransaction.checkout_url !== checkout.data.authorization_url) {
            throw new Error('Paystack checkout URL could not be saved. Please retry checkout.');
          }
        } catch (error) {
          // A timeout or network abort has an unknown provider outcome. Keep
          // the invoice pending for reconciliation; Paystack may have created
          // the checkout even though this process did not receive its response.
          if (!['TimeoutError', 'AbortError'].includes(error?.name)) {
            try { await supabaseService.failBillingTransaction(reference, { reason: 'checkout_initialization_failed' }); }
            catch (dbError) { console.warn('[Billing] Could not close failed checkout:', dbError.message); }
          }
          throw error;
        }
        sendJson(res, 200, {
          success: true,
          reference,
          authorizationUrl: checkout.data.authorization_url,
          amountGhs: invoice.amountGhs,
          currency: invoice.currency
        });
        return;
      }

      if (req.method === 'POST' && route === '/billing/verify') {
        const user = await getAuthenticatedUser();
        if (!user) return;
        const secret = process.env.PAYSTACK_SECRET_KEY;
        if (!secret) {
          sendJson(res, 503, { success: false, error: 'Payment verification is not configured.' });
          return;
        }
        const body = await readJsonBody(req);
        const reference = typeof body.reference === 'string' ? body.reference.trim() : '';
        if (!/^[A-Za-z0-9_.=:-]{12,100}$/.test(reference)) {
          sendJson(res, 400, { success: false, error: 'Invalid payment reference.' });
          return;
        }
        const transaction = await supabaseService?.getBillingTransaction(reference, user.id);
        if (!transaction) {
          sendJson(res, 404, { success: false, error: 'This payment reference does not belong to your account.' });
          return;
        }
        if (transaction.status === 'failed') {
          sendJson(res, 409, { success: false, error: 'This payment attempt has expired or failed. Start a new checkout.' });
          return;
        }
        const payment = await verifyPaystackTransaction(reference, transaction, secret);
        const completion = await supabaseService.completeBillingTransaction(reference, payment.id, {
          channel: payment.channel || null,
          currency: payment.currency,
          amount: payment.amount,
          status: payment.status
        });
        sendJson(res, 200, {
          success: true,
          alreadyProcessed: Boolean(completion?.alreadyProcessed),
          subscriptionExpiresAt: completion?.subscriptionExpiresAt || null,
          message: 'Payment verified. Your NexaBot subscription is active.'
        });
        return;
      }


      if (req.method === 'GET' && (route === '/admin/overview' || route === '/admin/events')) {
        const user = await getAuthenticatedUser();
        if (!user) return;
        const allowedEmails = (process.env.NEXABOT_ADMIN_EMAILS || '')
          .split(',').map(email => email.trim().toLowerCase()).filter(Boolean);
        if (!allowedEmails.length || !allowedEmails.includes(String(user.email || '').toLowerCase())) {
          sendJson(res, 403, { success: false, error: 'Developer access is restricted.' });
          return;
        }
        if (!supabaseService || typeof supabaseService.listAccounts !== 'function') {
          sendJson(res, 503, { success: false, error: 'Developer monitoring is not configured.' });
          return;
        }
        if (route === '/admin/events') {
          const events = await supabaseService.listAdminEvents(100);
          sendJson(res, 200, { success: true, events });
          return;
        }
        const [accounts, events, usageRows] = await Promise.all([
          supabaseService.listAccounts(),
          typeof supabaseService.listAdminEvents === 'function' ? supabaseService.listAdminEvents(100) : [],
          typeof supabaseService.listUsageMetrics === 'function' ? supabaseService.listUsageMetrics(30) : []
        ]);
        const sessions = options.sessionManager?.getAllSessions?.() || [];
        const sessionsByAccount = new Map(sessions.map(session => [session.accountId, session]));
        const storageRoot = path.resolve(process.env.NEXABOT_AUTH_DIR || options.dataDir || process.env.NEXABOT_DATA_DIR || '.nexabot-auth');
        const storageByAccount = new Map(await Promise.all(accounts.map(async account => [
          account.id, await getAccountStorageBytes(storageRoot, account.id)
        ])));
        const usageByAccount = new Map();
        for (const row of usageRows) {
          const total = usageByAccount.get(row.account_id) || { messagesReceived: 0, commandsProcessed: 0, mediaReceived: 0, automationEvents: 0 };
          total.messagesReceived += Number(row.messages_received || 0);
          total.commandsProcessed += Number(row.commands_processed || 0);
          total.mediaReceived += Number(row.media_received || 0);
          total.automationEvents += Number(row.automation_events || 0);
          usageByAccount.set(row.account_id, total);
        }
        const now = Date.now();
        const customers = accounts.map(account => {
          const session = sessionsByAccount.get(account.id) || null;
          const trialExpiry = Date.parse(account.trial_expires_at || '');
          const paidExpiry = Date.parse(account.subscription_expires_at || '');
          const subscriptionExpired = !account.is_lifetime_free && (
            (account.subscription_status === 'trialing' && Number.isFinite(trialExpiry) && trialExpiry <= now) ||
            (account.subscription_status === 'active' && Number.isFinite(paidExpiry) && paidExpiry <= now)
          );
          return {
            id: account.id,
            phoneNumber: account.phone_e164,
            email: account.customer_email || null,
            accountStatus: account.account_status,
            subscriptionStatus: subscriptionExpired ? 'expired_pending_monitor' : account.subscription_status,
            isLifetimeFree: Boolean(account.is_lifetime_free),
            trialStartedAt: account.trial_started_at,
            trialExpiresAt: account.trial_expires_at,
            subscriptionExpiresAt: account.subscription_expires_at,
            bot: {
              status: session?.status || 'stopped',
              uptimeSeconds: session?.createdAt ? Math.max(0, Math.floor((now - Date.parse(session.createdAt)) / 1000)) : 0
            },
            usageLast30Days: usageByAccount.get(account.id) || { messagesReceived: 0, commandsProcessed: 0, mediaReceived: 0, automationEvents: 0 },
            storageBytes: storageByAccount.get(account.id) || 0
          };
        });
        const memory = process.memoryUsage();
        const cpu = process.cpuUsage();
        sendJson(res, 200, {
          success: true,
          generatedAt: new Date().toISOString(),
          summary: {
            customers: customers.length,
            lifetimeFree: customers.filter(item => item.isLifetimeFree).length,
            trials: customers.filter(item => item.subscriptionStatus === 'trialing').length,
            activeSubscriptions: customers.filter(item => item.subscriptionStatus === 'active').length,
            expired: customers.filter(item => item.subscriptionStatus === 'expired' || item.subscriptionStatus === 'expired_pending_monitor').length,
            runningBots: customers.filter(item => ['connected','authenticated','waiting_for_pairing','starting'].includes(item.bot.status)).length
          },
          host: {
            uptimeSeconds: Math.floor(process.uptime()),
            memoryRssBytes: memory.rss,
            heapUsedBytes: memory.heapUsed,
            cpuUserMicros: cpu.user,
            cpuSystemMicros: cpu.system,
            scope: 'Shared NexaBot process metrics; not per-customer container attribution.'
          },
          customers,
          events
        });
        return;
      }

      if (req.method === 'POST' && route === '/admin/storage-diagnostic') {
        const expectedSecret = process.env.NEXABOT_STORAGE_DIAGNOSTIC_SECRET;
        const authorization = req.headers.authorization || '';
        const match = /^Bearer (.+)$/.exec(authorization);
        if (!expectedSecret) {
          sendJson(res, 503, { success: false, error: 'Storage diagnostic is not configured.' });
          return;
        }
        if (!match || !matchesStorageDiagnosticSecret(match[1], expectedSecret)) {
          sendJson(res, 401, { success: false, error: 'Unauthorized.' });
          return;
        }
        const result = await inspectStorageReadOnly();
        sendJson(res, 200, { success: true, diagnostic: result });
        return;
      }


      if (req.method === 'POST' && route === '/admin/account-storage-diagnostic') {
        const expectedSecret = process.env.NEXABOT_STORAGE_DIAGNOSTIC_SECRET;
        const authorization = req.headers.authorization || '';
        const match = /^Bearer (.+)$/.exec(authorization);
        if (!expectedSecret) {
          sendJson(res, 503, { success: false, error: 'Storage diagnostic is not configured.' });
          return;
        }
        if (!match || !matchesStorageDiagnosticSecret(match[1], expectedSecret)) {
          sendJson(res, 401, { success: false, error: 'Unauthorized.' });
          return;
        }
        const diagnostic = await inspectTargetAccountStorageReadOnly();
        sendJson(res, 200, { success: true, diagnostic });
        return;
      }

      if (req.method === 'POST' && route === '/admin/accounts/new-test-token') {
        const expectedSecret = process.env.NEXABOT_STORAGE_DIAGNOSTIC_SECRET;
        const authorization = req.headers.authorization || '';
        const match = /^Bearer (.+)$/.exec(authorization);
        if (!expectedSecret) {
          sendJson(res, 503, { success: false, error: 'Account administration is not configured.' });
          return;
        }
        if (!match || !matchesStorageDiagnosticSecret(match[1], expectedSecret)) {
          sendJson(res, 401, { success: false, error: 'Unauthorized.' });
          return;
        }
        const account = await accountService.getAccount('36af0ab3-8015-447d-9025-afd2876292e8');
        if (!account || account.phoneNumber !== '233597650556') {
          sendJson(res, 404, { success: false, error: 'The designated new test account was not found.' });
          return;
        }
        const rotated = await accountService.rotateAccountToken(account.id);
        sendJson(res, 200, { success: true, account: rotated.account, accessToken: rotated.accessToken });
        return;
      }

      if (req.method === 'POST' && route === '/admin/accounts/main-token') {
        const expectedSecret = process.env.NEXABOT_STORAGE_DIAGNOSTIC_SECRET;
        const authorization = req.headers.authorization || '';
        const match = /^Bearer (.+)$/.exec(authorization);
        if (!expectedSecret) {
          sendJson(res, 503, { success: false, error: 'Account administration is not configured.' });
          return;
        }
        if (!match || !matchesStorageDiagnosticSecret(match[1], expectedSecret)) {
          sendJson(res, 401, { success: false, error: 'Unauthorized.' });
          return;
        }
        const account = await accountService.getAccount('f7d2c2cb-ea19-42de-a2ed-1de467a65624');
        if (!account || account.phoneNumber !== '233554279349') {
          sendJson(res, 404, { success: false, error: 'The designated main account was not found.' });
          return;
        }
        const rotated = await accountService.rotateAccountToken(account.id);
        sendJson(res, 200, { success: true, account: rotated.account, accessToken: rotated.accessToken });
        return;
      }

      if (req.method === 'GET' && route === '/accounts/me') {
        const user = await getAuthenticatedUser();
        if (!user) return;
        if (!supabaseService || typeof supabaseService.getAccountsForUser !== 'function') {
          sendJson(res, 503, { success: false, error: 'Account lookup is temporarily unavailable.' });
          return;
        }
        const accounts = await supabaseService.getAccountsForUser(user.id);
        sendJson(res, 200, { success: true, accounts });
        return;
      }

      if (req.method === 'GET' && route === '/accounts') {
        sendJson(res, 403, { success: false, error: 'Account listing is private.' });
        return;
      }

      if (req.method === 'POST' && route === '/accounts/register') {
        if (process.env.ENABLE_PUBLIC_REGISTRATION !== 'true') {
          sendJson(res, 503, { success: false, error: 'Registration is temporarily unavailable.' });
          return;
        }
        const user = await getAuthenticatedUser();
        if (!user) return;
        if (!user.email) {
          sendJson(res, 403, { success: false, error: 'A verified email address is required.' });
          return;
        }

        const body = await readJsonBody(req);
        const phoneNumber = normalizePhoneNumber(body.phoneNumber);
        const existing = await supabaseService.getAccountByPhone(phoneNumber);

        if (!existing) {
          const legacyLocalAccount = await accountService.getAccountForPhone(phoneNumber);
          if (legacyLocalAccount) {
            const allowedEmails = (process.env.NEXABOT_ADMIN_EMAILS || '')
              .split(',').map(email => email.trim().toLowerCase()).filter(Boolean);
            if (!allowedEmails.includes(String(user.email).toLowerCase())) {
              sendJson(res, 409, {
                success: false,
                error: 'This existing NexaBot account can only be linked by a verified developer account.'
              });
              return;
            }

            const legacyRecord = {
              id: legacyLocalAccount.id,
              phone_e164: phoneNumber,
              auth_user_id: user.id,
              customer_email: user.email.toLowerCase(),
              account_status: 'pairing_pending',
              trial_started_at: null,
              trial_expires_at: null,
              is_lifetime_free: true,
              subscription_status: 'free'
            };

            let linked;
            try {
              linked = await supabaseService.createAccount(legacyRecord);
            } catch (error) {
              if (error.status === 409 || error.code === '23505') {
                linked = await supabaseService.getAccountByPhone(phoneNumber);
              } else {
                throw error;
              }
            }
            if (!linked || linked.id !== legacyLocalAccount.id || linked.auth_user_id !== user.id) {
              sendJson(res, 409, {
                success: false,
                error: 'The legacy account could not be safely linked. No WhatsApp credentials were changed.'
              });
              return;
            }

            if (typeof supabaseService.recordAdminEvent === 'function') {
              try {
                await supabaseService.recordAdminEvent({
                  accountId: linked.id,
                  type: 'legacy_account_linked',
                  details: { email: user.email.toLowerCase(), phoneNumber }
                });
              } catch (error) {
                console.warn('[Admin] Could not record legacy account link event:', error.message);
              }
            }

            sendJson(res, 200, {
              success: true,
              existing: true,
              account: {
                id: legacyLocalAccount.id,
                phoneNumber: legacyLocalAccount.phoneNumber,
                status: legacyLocalAccount.status
              },
              isLifetimeFree: true,
              subscriptionStatus: 'free',
              trialExpiresAt: null
            });
            return;
          }
        }

        if (existing) {
          if (existing.auth_user_id !== user.id) {
            sendJson(res, 409, { success: false, error: 'This WhatsApp number is already registered to another NexaBot account.' });
            return;
          }
          const localAccount = await accountService.seedLegacyAccount(phoneNumber, existing.id);
          sendJson(res, 200, {
            success: true,
            existing: true,
            account: { id: localAccount.id, phoneNumber: localAccount.phoneNumber, status: localAccount.status },
            isLifetimeFree: Boolean(existing.is_lifetime_free),
            subscriptionStatus: existing.subscription_status,
            trialExpiresAt: existing.trial_expires_at
          });
          return;
        }

        const isLifetimeFree = ['233554279349', '233597650556'].includes(phoneNumber);
        const trialStartedAt = new Date();
        const trialExpiresAt = new Date(trialStartedAt.getTime() + 72 * 60 * 60 * 1000);
        const accountId = crypto.randomUUID();
        const accountRecord = {
          id: accountId,
          phone_e164: phoneNumber,
          auth_user_id: user.id,
          customer_email: user.email.toLowerCase(),
          account_status: 'pairing_pending',
          trial_started_at: isLifetimeFree ? null : trialStartedAt.toISOString(),
          trial_expires_at: isLifetimeFree ? null : trialExpiresAt.toISOString(),
          is_lifetime_free: isLifetimeFree,
          subscription_status: isLifetimeFree ? 'free' : 'trialing'
        };

        let created;
        try {
          created = await supabaseService.createAccount(accountRecord);
        } catch (error) {
          if (error.status === 409 || error.code === '23505') {
            const raced = await supabaseService.getAccountByPhone(phoneNumber);
            if (raced && raced.auth_user_id === user.id) {
              const localAccount = await accountService.seedLegacyAccount(phoneNumber, raced.id);
              sendJson(res, 200, {
                success: true,
                existing: true,
                account: { id: localAccount.id, phoneNumber: localAccount.phoneNumber, status: localAccount.status },
                isLifetimeFree: Boolean(raced.is_lifetime_free),
                subscriptionStatus: raced.subscription_status,
                trialExpiresAt: raced.trial_expires_at
              });
              return;
            }
            sendJson(res, 409, { success: false, error: 'This WhatsApp number is already registered.' });
            return;
          }
          throw error;
        }

        if (!created?.id) throw new Error('Supabase did not return the created NexaBot account.');
        if (typeof supabaseService.recordAdminEvent === 'function') {
          try {
            await supabaseService.recordAdminEvent({
              accountId: created.id,
              type: 'customer_registered',
              details: { email: user.email.toLowerCase(), phoneNumber, trialExpiresAt: accountRecord.trial_expires_at, lifetimeFree: isLifetimeFree }
            });
          } catch (error) {
            console.warn('[Admin] Could not record registration event:', error.message);
          }
        }
        const localAccount = await accountService.seedLegacyAccount(phoneNumber, created.id);
        sendJson(res, 201, {
          success: true,
          existing: false,
          account: { id: localAccount.id, phoneNumber: localAccount.phoneNumber, status: localAccount.status },
          isLifetimeFree,
          subscriptionStatus: accountRecord.subscription_status,
          trialExpiresAt: accountRecord.trial_expires_at
        });
        return;
      }

      async function requireAccountAccess(accountId) {
        const user = await getAuthenticatedUser();
        if (!user) return null;
        if (typeof accountId !== 'string' || !accountId) {
          sendJson(res, 400, { success: false, error: 'Account ID is required.' });
          return null;
        }
        let ownedAccount;
        try {
          ownedAccount = await supabaseService.getAccountForUser(accountId, user.id);
        } catch (error) {
          console.warn('[Billing] Account verification unavailable; preserving the current WhatsApp session:', error.message);
          sendJson(res, 503, {
            success: false,
            code: 'BILLING_VERIFICATION_PENDING',
            error: 'We cannot verify your subscription right now. Your existing WhatsApp session has not been stopped. Please retry shortly.'
          });
          return null;
        }
        if (!ownedAccount) {
          sendJson(res, 403, { success: false, error: 'You do not have access to this NexaBot account.' });
          return null;
        }

        const now = Date.now();
        const trialActive = ownedAccount.subscription_status === 'trialing' &&
          Date.parse(ownedAccount.trial_expires_at || '') > now;
        const subscriptionActive = ownedAccount.subscription_status === 'active' &&
          Date.parse(ownedAccount.subscription_expires_at || '') > now;
        if (!ownedAccount.is_lifetime_free && !trialActive && !subscriptionActive) {
          try {
            if (ownedAccount.subscription_status === 'trialing' || ownedAccount.subscription_status === 'active') {
              await supabaseService.updateSubscriptionStatus(accountId, 'expired');
            }
          } catch (error) {
            console.warn('[Billing] Could not update expired account status:', error.message);
          }
          if (options.sessionManager?.stopSession) {
            try { await options.sessionManager.stopSession(accountId); }
            catch (error) {
              console.warn('[Billing] Could not stop expired account session:', error.message);
            }
          }
          sendJson(res, 402, {
            success: false,
            code: 'TRIAL_OR_SUBSCRIPTION_EXPIRED',
            error: 'Your free trial or subscription has expired. Renew your NexaBot plan to reconnect.'
          });
          return null;
        }

        const localAccount = await accountService.getAccount(accountId);
        if (!localAccount) {
          sendJson(res, 404, { success: false, error: 'Local NexaBot account is not initialized.' });
          return null;
        }
        return localAccount;
      }

      if (req.method === 'POST' && route === '/session/start') {
        if (!options.sessionManager || (typeof options.createCommandEngine !== 'function' && !options.commandEngine)) {
          sendJson(res, 503, { success: false, error: 'Session service is unavailable.' });
          return;
        }
        const body = await readJsonBody(req);
        const account = await requireAccountAccess(body.accountId);
        if (!account) return;
        if (!account) {
          sendJson(res, 404, { success: false, error: 'NexaBot account not found.' });
          return;
        }
        const existing = options.sessionManager.getSession(account.id);
        const commandEngine = typeof options.createCommandEngine === 'function'
          ? options.createCommandEngine({ account }) : options.commandEngine;
        const sessionOptions = {
          accountId: account.id, phoneNumber: account.phoneNumber, commandEngine,
          onUsageEvent: event => options.usageRecorder?.record(account.id, event?.metric, event?.increment)
        };

        // The main account uses the same fresh re-pair flow as the working test account.
        // startWhatsApp backs up existing auth files before preparing a new pairing session.
        const isMainAccount = account.id === 'f7d2c2cb-ea19-42de-a2ed-1de467a65624' &&
          account.phoneNumber === '233554279349';
        if (isMainAccount) {
          const session = await options.sessionManager.restartSession({
            ...sessionOptions,
            resetAuth: true
          });
          sendJson(res, 202, { success: true, rePairing: true, session });
          return;
        }
        if (existing) {
          sendJson(res, 200, { success: true, session: existing });
          return;
        }
        const startPromise = options.sessionManager.startSession(sessionOptions);
        startPromise.catch(error => console.error('[Session] Background startup failed:', {
          accountId: account.id, message: error?.message
        }));
        sendJson(res, 202, { success: true, session: options.sessionManager.getSession(account.id) || {
          accountId: account.id, status: 'starting'
        } });
        return;
      }

      if (req.method === 'POST' && route === '/session/re-pair') {
        if (!options.sessionManager || (typeof options.createCommandEngine !== 'function' && !options.commandEngine)) {
          sendJson(res, 503, { success: false, error: 'Session service is unavailable.' });
          return;
        }
        const body = await readJsonBody(req);
        const account = await requireAccountAccess(body.accountId);
        if (!account) return;
        if (account.id !== '36af0ab3-8015-447d-9025-afd2876292e8' || account.phoneNumber !== '233597650556') {
          sendJson(res, 403, { success: false, error: 'One-time re-pairing is restricted to the designated new test account.' });
          return;
        }
        const commandEngine = typeof options.createCommandEngine === 'function'
          ? options.createCommandEngine({ account }) : options.commandEngine;
        const session = await options.sessionManager.restartSession({
          accountId: account.id,
          phoneNumber: account.phoneNumber,
          commandEngine,
          resetAuth: true
        });
        sendJson(res, 202, { success: true, session });
        return;
      }

      if (req.method === 'GET' && route === '/session/status') {
        const account = await requireAccountAccess(url.searchParams.get('accountId'));
        if (!account) return;
        if (!account) {
          sendJson(res, 404, { success: false, error: 'NexaBot account not found.' });
          return;
        }
        const session = options.sessionManager?.getSession(account.id) || null;
        sendJson(res, 200, {
          success: true,
          session: session ? { ...session, pairingReady: Boolean(session.pairingReady) } :
            { accountId: account.id, status: 'not_started', pairingReady: false },
          phoneNumber: account.phoneNumber
        });
        return;
      }

      if (req.method === 'POST' && route === '/pairing/reset') {
        sendJson(res, 403, { success: false, error: 'Pairing reset is disabled on the public API. Contact the service administrator.' });
        return;
      }

      if (req.method === 'POST' && route === '/pairing/request') {
        const body = await readJsonBody(req);
        const account = await requireAccountAccess(body.accountId);
        if (!account) return;
        if (!account) {
          sendJson(res, 404, { success: false, error: 'NexaBot account not found.' });
          return;
        }
        const session = options.sessionManager?.getSession(account.id);
        const client = options.sessionManager?.getClient(account.id);
        if (!client || session?.pairingReady === false) {
          sendJson(res, 503, { success: false, error: 'Your WhatsApp session is not ready.' });
          return;
        }

        const phone = account.phoneNumber;
        const now = Date.now();
        let attempt = pairingAttempts.get(phone);
        if (attempt && now - attempt.startedAt >= pairingWindowMs) {
          pairingAttempts.delete(phone);
          attempt = null;
        }
        if (attempt && attempt.count >= maxPairingAttempts) {
          const retry = Math.ceil((pairingWindowMs - (now - attempt.startedAt)) / 1000);
          sendJson(res, 429, { success: false, error: 'Too many pairing requests. Try again later.' }, { 'Retry-After': String(retry) });
          return;
        }
        if (attempt) attempt.count += 1;
        else pairingAttempts.set(phone, { count: 1, startedAt: now });

        const cooldownUntil = failedPairingCooldowns.get(phone);
        if (cooldownUntil && now < cooldownUntil) {
          sendJson(res, 429, { success: false, error: 'Pairing failed recently. Wait before trying again.' }, {
            'Retry-After': String(Math.ceil((cooldownUntil - now) / 1000))
          });
          return;
        }
        if (cooldownUntil) failedPairingCooldowns.delete(phone);

        try {
          const code = await requestPairingCode(client, phone);
          failedPairingCooldowns.delete(phone);
          sendJson(res, 200, { success: true, code });
        } catch (error) {
          failedPairingCooldowns.set(phone, Date.now() + failedPairingCooldownMs);
          throw error;
        }
        return;
      }

      sendJson(res, 404, { success: false, error: 'Not found' });
    } catch (error) {
      console.error('NexaBot request error:', { requestUrl: req.url, message: error?.message });
      if (!res.headersSent) {
        const tooLarge = error.message === 'Request body too large.';
        const badRequest = error.message === 'Invalid international phone number.' ||
          error.message === 'Invalid JSON body.';
        sendJson(res, tooLarge ? 413 : badRequest ? 400 : 500, {
          success: false, error: tooLarge || badRequest ? error.message : 'Internal server error'
        });
      } else res.destroy();
    }
  };
}

function isSubscriptionEligibleForAutoReconnect(account, now = Date.now()) {
  if (!account || account.account_status === 'suspended') return false;
  if (account.is_lifetime_free === true) return true;
  if (account.subscription_status === 'trialing') {
    const expiry = Date.parse(account.trial_expires_at || '');
    return Number.isFinite(expiry) && expiry > now;
  }
  if (account.subscription_status === 'active') {
    const expiry = Date.parse(account.subscription_expires_at || '');
    return Number.isFinite(expiry) && expiry > now;
  }
  return false;
}

async function hasSavedWhatsAppCredentials(authRootDir, accountId) {
  const credentialPath = path.join(authRootDir, accountId, 'baileys', 'creds.json');
  try {
    const stats = await fs.promises.lstat(credentialPath);
    if (!stats.isFile() || stats.isSymbolicLink()) return false;
    const credentials = JSON.parse(await fs.promises.readFile(credentialPath, 'utf8'));
    // A saved file alone is not proof of a paired account. Baileys sets "me"
    // after successful pairing; do not start an unpaired account automatically.
    return Boolean(credentials && credentials.me && typeof credentials.me.id === 'string');
  } catch (error) {
    if (error.code !== 'ENOENT') {
      console.warn('[Session recovery] Saved credentials could not be inspected:', {
        accountId, message: error.message
      });
    }
    return false;
  }
}

async function restoreWhatsAppSessions({ supabaseService, accountService, sessionManager, createCommandEngine, authRootDir, usageRecorder }) {
  if (!supabaseService || typeof supabaseService.listAccounts !== 'function') {
    console.warn('[Session recovery] Supabase account list unavailable; automatic recovery skipped.');
    return { started: 0, skipped: 0 };
  }

  // If Supabase is unavailable, fail closed: never guess which accounts may run.
  const accounts = await supabaseService.listAccounts();
  let started = 0;
  let skipped = 0;

  for (const account of accounts) {
    if (!account?.id || !account.phone_e164 || !isSubscriptionEligibleForAutoReconnect(account)) {
      skipped++;
      continue;
    }
    if (sessionManager.getSession(account.id)) continue;

    const credentialsExist = await hasSavedWhatsAppCredentials(authRootDir, account.id);
    if (!credentialsExist) {
      skipped++;
      console.info('[Session recovery] No paired credentials found; manual pairing remains available:', account.id);
      continue;
    }

    try {
      const localAccount = await accountService.seedLegacyAccount(account.phone_e164, account.id);
      const commandEngine = createCommandEngine({ account: localAccount });
      // Deliberately omit resetAuth: existing WhatsApp credentials must be reused.
      await sessionManager.startSession({
        accountId: localAccount.id,
        phoneNumber: localAccount.phoneNumber,
        commandEngine,
        onUsageEvent: event => usageRecorder?.record(localAccount.id, event?.metric, event?.increment)
      });
      started++;
      console.info('[Session recovery] Existing WhatsApp session startup requested:', account.id);
    } catch (error) {
      skipped++;
      console.warn('[Session recovery] Could not restore account; saved credentials were left untouched:', {
        accountId: account.id, message: error.message
      });
    }
  }

  console.info('[Session recovery] Startup recovery finished:', { started, skipped });
  return { started, skipped };
}

function startServer(options = {}) {
  const config = validateConfiguration(options);
  const dataDir = path.resolve(process.env.NEXABOT_DATA_DIR || process.env.NEXABOT_AUTH_DIR || '.nexabot-auth');
  const accountService = options.accountService || createAccountService({ dataDir });
  const supabaseService = options.supabaseService || (
    process.env.SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY
      ? createSupabaseService() : null
  );
  const usageRecorder = createUsageRecorder(supabaseService);
  const bot = createNexaBot({ developerIds: config.developerIds, deployerId: config.deployerId });

  const createCommandEngine = ({ account } = {}) => {
    if (!account || typeof account.phoneNumber !== 'string' || !account.phoneNumber) {
      throw new Error('A registered account phone number is required.');
    }
    return createNexaBot({
      developerIds: config.developerIds,
      deployerId: account.phoneNumber,
      settingsFile: path.join(dataDir, account.id, 'nexabot-settings.json')
    });
  };

  const sessionManager = createSessionManager({
    startWhatsApp: options.startWhatsApp || startWhatsApp,
    authRootDir: process.env.NEXABOT_AUTH_DIR || dataDir
  });
  const server = http.createServer(createRequestHandler({ sessionManager, accountService, createCommandEngine, supabaseService, usageRecorder, dataDir }));
  server.on('close', () => { void usageRecorder.close(); });

  let expiryMonitor = null;
  if (supabaseService && typeof supabaseService.listExpiredAccounts === 'function') {
    const suspendExpiredAccounts = async () => {
      const expiredAccounts = await supabaseService.listExpiredAccounts();
      for (const account of expiredAccounts) {
        await supabaseService.updateSubscriptionStatus(account.id, 'expired');
        if (typeof supabaseService.recordAdminEvent === 'function') {
          try {
            await supabaseService.recordAdminEvent({ accountId: account.id, type: 'subscription_expired', details: { previousStatus: account.subscription_status } });
          } catch (error) {
            console.warn('[Admin] Could not record expiry event:', error.message);
          }
        }
        if (sessionManager.stopSession) await sessionManager.stopSession(account.id);
        console.log('[Billing] Expired NexaBot account suspended:', account.id);
      }
    };
    expiryMonitor = setInterval(() => {
      suspendExpiredAccounts().catch(error => {
        console.warn('[Billing] Expiry monitor failed:', error.message);
      });
    }, 60 * 1000);
    if (typeof expiryMonitor.unref === 'function') expiryMonitor.unref();
    suspendExpiredAccounts().catch(error => {
      console.warn('[Billing] Initial expiry check failed:', error.message);
    });
    server.on('close', () => clearInterval(expiryMonitor));
  }

  server.on('error', error => {
    console.error('NexaBot server error:', error.message);
    if (require.main === module) process.exitCode = 1;
    if (typeof options.onError === 'function') options.onError(error);
  });

  verifyPersistentStorage().then(async storageStatus => {
    console.log('NexaBot persistent storage marker: ' + storageStatus);
    await accountService.seedLegacyAccount('0554279349', 'f7d2c2cb-ea19-42de-a2ed-1de467a65624');
    console.log('NexaBot local account registry ready.');
    server.listen(config.port, () => {
      console.log('NexaBot server listening on port ' + server.address().port);
      console.log('Registered commands: ' + bot.list().length);
      console.log('NexaBot persistent storage check passed.');
      const authRootDir = path.resolve(process.env.NEXABOT_AUTH_DIR || dataDir);
      // Run recovery after the HTTP listener is available so one slow WhatsApp
      // connection cannot prevent the platform API from starting.
      restoreWhatsAppSessions({
        supabaseService,
        accountService,
        sessionManager,
        createCommandEngine,
        authRootDir,
        usageRecorder
      }).catch(error => {
        console.warn('[Session recovery] Startup recovery failed; existing credentials were preserved:', error.message);
      });
    });
  }).catch(error => {
    console.error('NexaBot persistent storage check failed:', error.message);
    process.exitCode = 1;
    if (typeof options.onError === 'function') options.onError(error);
  });

  return { server, bot, sessionManager };
}

if (require.main === module) {
  try { startServer(); }
  catch (error) {
    console.error('NexaBot startup failed:', error.message);
    process.exitCode = 1;
  }
}

module.exports = { startServer, validateConfiguration, createRequestHandler, isSubscriptionEligibleForAutoReconnect, hasSavedWhatsAppCredentials, restoreWhatsAppSessions };
