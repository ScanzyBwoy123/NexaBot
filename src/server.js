'use strict';

const path = require('node:path');
const http = require('node:http');
const fs = require('node:fs');
const crypto = require('node:crypto');
const { createNexaBot } = require('./index');
const { createAccountService, normalizePhoneNumber } = require('./accounts');
const { createSupabaseService } = require('./supabase-rest');
const { createByteHarborService } = require('./byteharbor-supabase-rest');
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
      try { resolve(JSON.parse(body || '{}')); }
      catch { reject(new Error('Invalid JSON body.')); }
    });
    req.on('error', reject);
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

      const byteHarborBotMatch = /^\/integrations\/byteharbor\/v1\/bots\/([0-9a-f-]{36})$/i.exec(route);

      const byteHarborPairingMatch = /^\/integrations\/byteharbor\/v1\/bots\/([0-9a-f-]{36})\/(pairing\/start|pairing\/code)$/i.exec(route);
      if (byteHarborPairingMatch && req.method === 'POST') {
        if (!options.byteHarborService || !options.sessionManager ||
            typeof options.createCommandEngine !== 'function') {
          sendJson(res, 503, { success: false, error: 'ByteHarbor pairing service is unavailable.' });
          return;
        }
        const user = await options.byteHarborService.verifyAccessToken(
          /^Bearer (.+)$/.exec(req.headers.authorization || '')?.[1]
        );
        if (!user) {
          sendJson(res, 401, { success: false, error: 'Sign in with a verified ByteHarbor email address.' });
          return;
        }
        const bot = await options.byteHarborService.getCustomerBotForOwner(byteHarborPairingMatch[1], user.id);
        if (!bot) {
          sendJson(res, 404, { success: false, error: 'ByteHarbor bot not found for this account.' });
          return;
        }
        if (!bot.whatsapp_number) {
          sendJson(res, 400, { success: false, error: 'Add the WhatsApp number to this bot before pairing.' });
          return;
        }
        const phoneNumber = normalizePhoneNumber(bot.whatsapp_number);
        const secret = process.env.BYTEHARBOR_TRIAL_PHONE_HMAC_SECRET;
        if (!secret || secret.length < 32) {
          sendJson(res, 503, { success: false, error: 'Secure trial verification is not configured.' });
          return;
        }

        if (byteHarborPairingMatch[2] === 'pairing/start') {
          if (bot.nexabot_account_id && bot.nexabot_account_id !== bot.id) {
            sendJson(res, 409, { success: false, error: 'This bot is already linked to another runtime account.' });
            return;
          }
          const account = await accountService.registerIntegrationAccount(phoneNumber, bot.id);
          const existingSession = options.sessionManager.getSession(account.account.id);
          if (existingSession && ['connected', 'authenticated'].includes(existingSession.status)) {
            const subscription = await options.byteHarborService.getSubscriptionForOwner(user.id);
            if (!isByteHarborEntitled(bot, subscription)) {
              await options.sessionManager.stopSession(account.account.id);
              await options.byteHarborService.updateCustomerBotStatus?.(bot.id, 'stopped');
              sendJson(res, 403, {
                success: false,
                error: 'This bot has no active trial or paid subscription. Renew access before reconnecting.'
              });
              return;
            }
          }
          if (!existingSession) {
            const commandEngine = options.createCommandEngine({ account: {
              id: account.account.id,
              phoneNumber: account.account.phoneNumber
            } });
            await options.sessionManager.startSession({
              accountId: account.account.id,
              phoneNumber: account.account.phoneNumber,
              commandEngine,
              onAuthenticated: async () => {
                const phoneHash = crypto.createHmac('sha256', secret)
                  .update(phoneNumber, 'utf8').digest('hex');
                const result = await options.byteHarborService.confirmPairingAndClaimTrial({
                  botId: bot.id,
                  nexabotAccountId: account.account.id,
                  verifiedPhone: phoneNumber,
                  phoneHash
                });
                const outcome = Array.isArray(result) ? result[0] : result;
                const trialActive = Boolean(
                  outcome?.trial_activated ||
                  (outcome?.trial_expires_at && Date.parse(outcome.trial_expires_at) > Date.now())
                );
                if (!trialActive) {
                  const subscription = await options.byteHarborService.getSubscriptionForOwner(user.id);
                  const paidUntil = Date.parse(subscription?.renewal_at || '');
                  const paidActive = subscription?.status === 'active' &&
                    (!subscription.renewal_at || (Number.isFinite(paidUntil) && paidUntil > Date.now()));
                  if (!paidActive) {
                    await options.byteHarborService.updateCustomerBotStatus?.(bot.id, 'stopped');
                    console.warn('[ByteHarbor] Pairing completed but no trial or paid entitlement is available; session paused:', {
                      botId: bot.id,
                      reason: outcome?.reason || 'trial_not_activated'
                    });
                    return false;
                  }
                }
                await options.byteHarborService.updateCustomerBotStatus?.(bot.id, 'connected');
                console.info('[ByteHarbor] WhatsApp pairing confirmed:', {
                  botId: bot.id,
                  trialActivated: trialActive,
                  reason: outcome?.reason || 'paid_subscription'
                });
                return true;
              }
            });
          }
          sendJson(res, 202, {
            success: true,
            accountId: account.account.id,
            session: options.sessionManager.getSession(account.account.id)
          });
          return;
        }

        const session = options.sessionManager.getSession(bot.nexabot_account_id || bot.id);
        const client = options.sessionManager.getClient(bot.nexabot_account_id || bot.id);
        if (!session || !client || session.pairingReady === false) {
          sendJson(res, 503, { success: false, error: 'Start pairing first; the WhatsApp session is not ready yet.' });
          return;
        }
        const now = Date.now();
        let attempt = pairingAttempts.get(phoneNumber);
        if (attempt && now - attempt.startedAt >= pairingWindowMs) {
          pairingAttempts.delete(phoneNumber);
          attempt = null;
        }
        if (attempt && attempt.count >= maxPairingAttempts) {
          const retry = Math.ceil((pairingWindowMs - (now - attempt.startedAt)) / 1000);
          sendJson(res, 429, { success: false, error: 'Too many pairing requests. Try again later.' },
            { 'Retry-After': String(retry) });
          return;
        }
        if (attempt) attempt.count += 1;
        else pairingAttempts.set(phoneNumber, { count: 1, startedAt: now });
        const cooldownUntil = failedPairingCooldowns.get(phoneNumber);
        if (cooldownUntil && now < cooldownUntil) {
          sendJson(res, 429, { success: false, error: 'Pairing failed recently. Wait before trying again.' },
            { 'Retry-After': String(Math.ceil((cooldownUntil - now) / 1000)) });
          return;
        }
        try {
          const code = await requestPairingCode(client, phoneNumber);
          failedPairingCooldowns.delete(phoneNumber);
          sendJson(res, 200, { success: true, code });
        } catch (error) {
          failedPairingCooldowns.set(phoneNumber, Date.now() + failedPairingCooldownMs);
          throw error;
        }
        return;
      }
      if (req.method === 'GET' && byteHarborBotMatch) {
        if (!options.byteHarborService) {
          sendJson(res, 503, { success: false, error: 'ByteHarbor integration is not configured.' });
          return;
        }
        const user = await options.byteHarborService.verifyAccessToken(
          /^Bearer (.+)$/.exec(req.headers.authorization || '')?.[1]
        );
        if (!user) {
          sendJson(res, 401, { success: false, error: 'Sign in with a verified ByteHarbor email address.' });
          return;
        }
        const bot = await options.byteHarborService.getCustomerBotForOwner(byteHarborBotMatch[1], user.id);
        if (!bot) {
          sendJson(res, 404, { success: false, error: 'ByteHarbor bot not found for this account.' });
          return;
        }
        const subscription = await options.byteHarborService.getSubscriptionForOwner(user.id);
        sendJson(res, 200, {
          success: true,
          bot: {
            id: bot.id,
            name: bot.bot_name,
            status: bot.status,
            whatsappNumber: bot.whatsapp_number || null
          },
          subscription: subscription ? {
            planName: subscription.plan_name,
            status: subscription.status,
            renewalAt: subscription.renewal_at || null
          } : null
        });
        return;
      }

      if (req.method === 'GET' && route === '/health') {
        sendJson(res, 200, { success: true, status: 'online', service: 'NexaBot', authConfigured: Boolean(supabaseService) });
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

      async function requireMainAccountToken() {
        const authorization = req.headers.authorization || '';
        const match = /^Bearer (.+)$/.exec(authorization);
        if (!match || typeof accountService.verifyAccountToken !== 'function' ||
            !(await accountService.verifyAccountToken('f7d2c2cb-ea19-42de-a2ed-1de467a65624', match[1]))) {
          sendJson(res, 401, { success: false, error: 'Main-account access token is invalid or expired.' });
          return null;
        }
        const account = await accountService.getAccount('f7d2c2cb-ea19-42de-a2ed-1de467a65624');
        if (!account || account.phoneNumber !== '233554279349') {
          sendJson(res, 404, { success: false, error: 'The designated main account was not found.' });
          return null;
        }
        return account;
      }

      if (req.method === 'GET' && route === '/session/main-status') {
        const account = await requireMainAccountToken();
        if (!account) return;
        const session = options.sessionManager?.getSession(account.id) || null;
        sendJson(res, 200, {
          success: true,
          session: session ? { ...session, pairingReady: Boolean(session.pairingReady) } :
            { accountId: account.id, status: 'not_started', pairingReady: false },
          phoneNumber: account.phoneNumber
        });
        return;
      }

      if (req.method === 'POST' && route === '/session/main-start') {
        if (!options.sessionManager || (typeof options.createCommandEngine !== 'function' && !options.commandEngine)) {
          sendJson(res, 503, { success: false, error: 'Session service is unavailable.' });
          return;
        }
        const account = await requireMainAccountToken();
        if (!account) return;
        const existing = options.sessionManager.getSession(account.id);
        if (existing) {
          sendJson(res, 200, { success: true, session: existing });
          return;
        }
        const commandEngine = typeof options.createCommandEngine === 'function'
          ? options.createCommandEngine({ account }) : options.commandEngine;
        const startPromise = options.sessionManager.startSession({
          accountId: account.id, phoneNumber: account.phoneNumber, commandEngine,
          onUsageEvent: event => options.usageRecorder?.record(account.id, event?.metric, event?.increment)
        });
        startPromise.catch(error => console.error('[Main account] Background startup failed:', {
          accountId: account.id, message: error?.message
        }));
        sendJson(res, 202, { success: true, session: options.sessionManager.getSession(account.id) || {
          accountId: account.id, status: 'starting'
        } });
        return;
      }

      if (req.method === 'POST' && route === '/session/main-re-pair') {
        if (!options.sessionManager || (typeof options.createCommandEngine !== 'function' && !options.commandEngine)) {
          sendJson(res, 503, { success: false, error: 'Session service is unavailable.' });
          return;
        }
        const account = await requireMainAccountToken();
        if (!account) return;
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
            sendJson(res, 409, {
              success: false,
              error: 'This number has an existing NexaBot record. Secure account linking is required before it can be attached to a new email login.'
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
        if (existing) {
          sendJson(res, 200, { success: true, session: existing });
          return;
        }
        const commandEngine = typeof options.createCommandEngine === 'function'
          ? options.createCommandEngine({ account }) : options.commandEngine;
        const startPromise = options.sessionManager.startSession({
          accountId: account.id, phoneNumber: account.phoneNumber, commandEngine,
          onUsageEvent: event => options.usageRecorder?.record(account.id, event?.metric, event?.increment)
        });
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
        const badRequest = error.message === 'Invalid international phone number.' ||
          error.message === 'Invalid JSON body.' || error.message === 'Request body too large.';
        sendJson(res, badRequest ? 400 : 500, {
          success: false, error: badRequest ? error.message : 'Internal server error'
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

function isByteHarborEntitled(bot, subscription, now = Date.now()) {
  const trialExpiry = Date.parse(bot?.trial_expires_at || '');
  if (Number.isFinite(trialExpiry) && trialExpiry > now) return true;
  if (subscription?.status !== 'active') return false;
  if (!subscription.renewal_at) return true;
  const paidExpiry = Date.parse(subscription.renewal_at);
  return Number.isFinite(paidExpiry) && paidExpiry > now;
}

async function restoreByteHarborSessions({
  byteHarborService, accountService, sessionManager, createCommandEngine, authRootDir
}) {
  if (!byteHarborService || typeof byteHarborService.listMappedCustomerBots !== 'function') {
    return { started: 0, skipped: 0 };
  }
  const bots = await byteHarborService.listMappedCustomerBots();
  let started = 0;
  let skipped = 0;

  for (const bot of bots) {
    const accountId = bot?.nexabot_account_id;
    if (!bot?.id || !bot.owner_id || !accountId || !bot.whatsapp_number || !bot.paired_at) {
      skipped++;
      continue;
    }
    if (sessionManager.getSession(accountId)) continue;

    const credentialsExist = await hasSavedWhatsAppCredentials(authRootDir, accountId);
    if (!credentialsExist) {
      skipped++;
      continue;
    }

    try {
      const subscription = await byteHarborService.getSubscriptionForOwner(bot.owner_id);
      if (!isByteHarborEntitled(bot, subscription)) {
        await byteHarborService.updateCustomerBotStatus?.(bot.id, 'stopped');
        skipped++;
        continue;
      }

      const registration = await accountService.registerIntegrationAccount(bot.whatsapp_number, accountId);
      const localAccount = registration.account;
      const commandEngine = createCommandEngine({ account: localAccount });
      await sessionManager.startSession({
        accountId,
        phoneNumber: localAccount.phoneNumber,
        commandEngine,
        onAuthenticated: async () => {
          // Re-read authoritative entitlement after Baileys has loaded and
          // persisted the existing credentials. Never trust startup-time state.
          const currentBot = await byteHarborService.getCustomerBotForOwner(bot.id, bot.owner_id);
          const currentSubscription = await byteHarborService.getSubscriptionForOwner(bot.owner_id);
          if (!isByteHarborEntitled(currentBot, currentSubscription)) {
            await byteHarborService.updateCustomerBotStatus?.(bot.id, 'stopped');
            return false;
          }
          await byteHarborService.updateCustomerBotStatus?.(bot.id, 'connected');
          return true;
        }
      });
      started++;
    } catch (error) {
      skipped++;
      console.warn('[ByteHarbor] Could not restore mapped WhatsApp session; credentials were preserved:', {
        botId: bot.id, accountId, message: error?.message
      });
    }
  }

  console.info('[ByteHarbor] Session recovery finished:', { started, skipped });
  return { started, skipped };
}

async function reconcileByteHarborEntitlements({ byteHarborService, sessionManager }) {
  if (!byteHarborService || typeof byteHarborService.listMappedCustomerBots !== 'function') {
    return { checked: 0, stopped: 0 };
  }
  const bots = await byteHarborService.listMappedCustomerBots();
  let checked = 0;
  let stopped = 0;

  for (const bot of bots) {
    const accountId = bot?.nexabot_account_id;
    if (!accountId || !bot.paired_at || !sessionManager.getSession(accountId)) continue;
    checked++;
    try {
      const subscription = await byteHarborService.getSubscriptionForOwner(bot.owner_id);
      if (isByteHarborEntitled(bot, subscription)) continue;
      await sessionManager.stopSession(accountId);
      await byteHarborService.updateCustomerBotStatus?.(bot.id, 'stopped');
      stopped++;
      console.info('[ByteHarbor] Session stopped because entitlement expired:', {
        botId: bot.id, accountId
      });
    } catch (error) {
      console.warn('[ByteHarbor] Entitlement reconciliation failed for one bot:', {
        botId: bot.id, accountId, message: error?.message
      });
    }
  }
  return { checked, stopped };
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
  const byteHarborService = process.env.BYTEHARBOR_SUPABASE_URL && process.env.BYTEHARBOR_SUPABASE_SERVICE_ROLE_KEY
    ? createByteHarborService() : null;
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
  const server = http.createServer(createRequestHandler({ sessionManager, accountService, createCommandEngine, supabaseService, byteHarborService, usageRecorder, dataDir }));
  server.on('close', () => { void usageRecorder.close(); });

  let expiryMonitor = null;
  let byteHarborMonitor = null;
  if (byteHarborService) {
    const reconcile = () => reconcileByteHarborEntitlements({
      byteHarborService, sessionManager
    }).catch(error => {
      console.warn('[ByteHarbor] Entitlement monitor failed:', error?.message);
    });
    byteHarborMonitor = setInterval(reconcile, 60 * 1000);
    if (typeof byteHarborMonitor.unref === 'function') byteHarborMonitor.unref();
    server.on('close', () => clearInterval(byteHarborMonitor));
  }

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
      if (byteHarborService) {
        restoreByteHarborSessions({
          byteHarborService,
          accountService,
          sessionManager,
          createCommandEngine,
          authRootDir
        }).catch(error => {
          console.warn('[ByteHarbor] Startup recovery failed; existing credentials were preserved:', error.message);
        });
      }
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

module.exports = { startServer, validateConfiguration, createRequestHandler, isSubscriptionEligibleForAutoReconnect, hasSavedWhatsAppCredentials, restoreWhatsAppSessions, isByteHarborEntitled, restoreByteHarborSessions, reconcileByteHarborEntitlements };
