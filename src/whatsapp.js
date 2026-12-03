'use strict';

const path = require('node:path');
const fs = require('node:fs');
const crypto = require('node:crypto');
const makeWASocket = require('@whiskeysockets/baileys').default;
const { downloadMediaMessage } = require('@whiskeysockets/baileys');
const {
  useMultiFileAuthState,
  fetchLatestBaileysVersion,
  DisconnectReason,
  Browsers
} = require('@whiskeysockets/baileys');
const pino = require('pino');
const { createIdentityResolver } = require('./core/identityResolver');
const { readStatusAutomationSettings } = require('./status-automation');

async function resolveBaileysVersion(options = {}) {
  const fetchVersion = options.fetchLatestVersion || fetchLatestBaileysVersion;
  if (typeof fetchVersion !== 'function') return null;

  const timeoutMs = Number.isFinite(options.versionLookupTimeoutMs) &&
    options.versionLookupTimeoutMs > 0
    ? options.versionLookupTimeoutMs
    : 8000;
  let timeout;

  try {
    const result = await Promise.race([
      Promise.resolve().then(() => fetchVersion()),
      new Promise((_, reject) => {
        timeout = setTimeout(
          () => reject(new Error('WhatsApp Web version lookup timed out.')),
          timeoutMs
        );
      })
    ]);

    if (
      !Array.isArray(result?.version) ||
      result.version.length !== 3 ||
      !result.version.every(value => Number.isInteger(value) && value >= 0)
    ) {
      throw new Error('WhatsApp Web version lookup returned an invalid version.');
    }

    console.log('[WhatsApp] Resolved current WhatsApp Web version:', result.version);
    return result.version;
  } catch (error) {
    console.warn('[WhatsApp] Could not resolve current WhatsApp Web version; using Baileys bundled default:', {
      message: error?.message || 'Unknown version lookup error'
    });
    return null;
  } finally {
    if (timeout) clearTimeout(timeout);
  }
}

function normalizeBaileysIdentity(value) {
  if (typeof value !== 'string') return value;
  const match = value.match(/^([0-9]+)(?::[0-9]+)?@s\.whatsapp\.net$/i);
  return match ? match[1] + '@c.us' : value;
}

function unwrapMessageContent(content) {
  let current = content;
  for (let depth = 0; depth < 6 && current; depth++) {
    const wrapped =
      current.ephemeralMessage?.message ||
      current.viewOnceMessage?.message ||
      current.viewOnceMessageV2?.message ||
      current.viewOnceMessageV2Extension?.message ||
      current.documentWithCaptionMessage?.message;
    if (!wrapped) break;
    current = wrapped;
  }
  return current || {};
}

function extractMessageText(rawMessage) {
  const content = unwrapMessageContent(rawMessage?.message);
  return (
    content.conversation ||
    content.extendedTextMessage?.text ||
    content.imageMessage?.caption ||
    content.videoMessage?.caption ||
    content.documentMessage?.caption ||
    content.buttonsResponseMessage?.selectedButtonId ||
    content.templateButtonReplyMessage?.selectedId ||
    content.listResponseMessage?.singleSelectReply?.selectedRowId ||
    content.interactiveResponseMessage?.body?.text ||
    ''
  );
}

async function buildAuthDirectoryManifest(rootDir) {
  const manifest = [];

  async function visit(directory, relativeDirectory = '') {
    const entries = await fs.promises.readdir(directory, { withFileTypes: true });
    entries.sort((left, right) => left.name.localeCompare(right.name));

    for (const entry of entries) {
      const relativePath = relativeDirectory
        ? path.join(relativeDirectory, entry.name)
        : entry.name;
      const absolutePath = path.join(directory, entry.name);
      const stats = await fs.promises.lstat(absolutePath);

      if (stats.isDirectory()) {
        manifest.push({ path: relativePath, type: 'directory' });
        await visit(absolutePath, relativePath);
      } else if (stats.isFile()) {
        const bytes = await fs.promises.readFile(absolutePath);
        manifest.push({
          path: relativePath,
          type: 'file',
          size: stats.size,
          sha256: crypto.createHash('sha256').update(bytes).digest('hex')
        });
      } else if (stats.isSymbolicLink()) {
        manifest.push({
          path: relativePath,
          type: 'symlink',
          target: await fs.promises.readlink(absolutePath)
        });
      } else {
        throw new Error(`Unsupported file type in WhatsApp credentials: ${relativePath}`);
      }
    }
  }

  await visit(rootDir);
  return manifest;
}

async function createWhatsAppClient(options = {}) {
  const authDir = path.resolve(
    options.authDir ||
    process.env.NEXABOT_AUTH_DIR ||
    '.nexabot-auth'
  );
  const clientId = options.clientId || 'nexabot';
  // Baileys credentials are deliberately isolated from the old LocalAuth
  // Chromium profile. Existing whatsapp-web.js data is left untouched.
  const baileysAuthDir = path.join(authDir, 'baileys');

  // A reset is only requested by the authenticated, explicit re-pairing route.
  // Preserve the complete old credential directory before creating fresh state.
  if (options.resetAuth === true) {
    let existingAuth = false;
    try {
      existingAuth = (await fs.promises.stat(baileysAuthDir)).isDirectory();
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }

    if (existingAuth) {
      const backupRoot = path.join(authDir, 'baileys-backups');
      await fs.promises.mkdir(backupRoot, { recursive: true });
      const backupDir = path.join(
        backupRoot,
        `${new Date().toISOString().replace(/[:.]/g, '-')}-${crypto.randomUUID()}`
      );
      await fs.promises.cp(baileysAuthDir, backupDir, {
        recursive: true,
        errorOnExist: true,
        force: false
      });

      const [originalManifest, backupManifest] = await Promise.all([
        buildAuthDirectoryManifest(baileysAuthDir),
        buildAuthDirectoryManifest(backupDir)
      ]);
      if (JSON.stringify(originalManifest) !== JSON.stringify(backupManifest)) {
        throw new Error('Baileys credential backup verification failed; original credentials were preserved.');
      }

      console.warn('[WhatsApp] Existing Baileys credentials backed up before re-pairing:', {
        clientId,
        backupDirectory: backupDir
      });
      await fs.promises.rm(baileysAuthDir, { recursive: true, force: false });
    }
  }

  await fs.promises.mkdir(baileysAuthDir, { recursive: true });
  const auth = await useMultiFileAuthState(baileysAuthDir);
  const version = await resolveBaileysVersion(options);
  const socket = makeWASocket({
    ...(version ? { version } : {}),
    auth: auth.state,
    logger: pino({ level: process.env.NEXABOT_BAILEYS_LOG_LEVEL || 'debug' }),
    // Use a Linux Chrome identity for the headless Northflank container.
    // WhatsApp has rejected the macOS/Desktop identity during companion pairing.
    browser: ['Ubuntu', 'Chrome', '20.0.04'],
    printQRInTerminal: false,
    markOnlineOnConnect: false,
    syncFullHistory: false,
    connectTimeoutMs: 60000,
    defaultQueryTimeoutMs: 60000,
    keepAliveIntervalMs: 25000
  });

  socket.nexabotAuth = {
    state: auth.state,
    saveCreds: auth.saveCreds,
    directory: baileysAuthDir,
    clientId
  };
  return socket;
}

function registerWhatsAppEvents(client, handlers = {}) {
  if (client?.ev && typeof client.ev.on === 'function') {
    client.ev.on('connection.update', update => {
      if (update.qr) handlers.onQR?.(update.qr);
      if (update.connection === 'open') {
        handlers.onAuthenticated?.();
        handlers.onReady?.();
      }
      if (update.connection === 'close') {
        handlers.onDisconnected?.(
          update.lastDisconnect?.error?.message || 'connection closed'
        );
      }
    });

    // startWhatsApp owns credential persistence and the single authenticated callback.
    return client;
  }

  // EventEmitter compatibility keeps the message/event helpers independently
  // testable without requiring a live WhatsApp connection.
  if (client && typeof client.on === 'function') {
    client.on('qr', qr => handlers.onQR?.(qr));
    client.on('code', code => handlers.onCode?.(code));
    client.on('authenticated', () => handlers.onAuthenticated?.());
    client.on('ready', () => handlers.onReady?.());
    client.on('auth_failure', message => handlers.onAuthFailure?.(message));
    client.on('disconnected', reason => handlers.onDisconnected?.(reason));
  }
  return client;
}

function registerMessageHandler(client, commandEngine, handlers = {}) {
  if (!client || (!client.ev && typeof client.on !== 'function')) {
    throw new Error('Invalid WhatsApp client.');
  }
  if (!commandEngine || typeof commandEngine.handle !== 'function') {
    throw new Error('Invalid command engine.');
  }

  const identityResolver = typeof client.getContactLidAndPhone === 'function'
    ? createIdentityResolver(client)
    : null;
  const suppressedMessageIds = new Set();
  const suppressedTimers = new Map();
  let pendingReplyCount = 0;
  const bufferedOutgoingMessages = [];
  const processedStatusIds = new Set();

  function messageIdOf(message) {
    return message?.key?.id || message?.id?._serialized || null;
  }

  function rememberSuppressedMessage(messageId) {
    if (!messageId) return;
    suppressedMessageIds.add(messageId);
    const timer = setTimeout(() => {
      suppressedMessageIds.delete(messageId);
      suppressedTimers.delete(messageId);
    }, 60000);
    timer.unref?.();
    suppressedTimers.set(messageId, timer);
  }

  function isSuppressedMessage(message) {
    const messageId = messageIdOf(message);
    if (!messageId || !suppressedMessageIds.has(messageId)) return false;
    suppressedMessageIds.delete(messageId);
    const timer = suppressedTimers.get(messageId);
    if (timer) clearTimeout(timer);
    suppressedTimers.delete(messageId);
    return true;
  }

  async function processMessage(message, isOutgoing = false) {
    if (!message || typeof message.body !== 'string' || !message.body.trim()) return;
    if (isOutgoing && !message.fromMe) return;
    if (!isOutgoing && message.fromMe) return;

    const chatId = message.from;
    const rawSenderId = isOutgoing
      ? (client.user?.id || client.info?.wid?._serialized)
      : (message.author || message.from);
    if (!rawSenderId) return;

    let senderId = normalizeBaileysIdentity(rawSenderId);
    try {
      if (typeof rawSenderId === 'string' && rawSenderId.toLowerCase().endsWith('@lid') && identityResolver) {
        const resolved = await identityResolver.resolve(rawSenderId);
        if (resolved) senderId = normalizeBaileysIdentity(resolved.pn);
      }
      const access = commandEngine.authorizer?.authorize(senderId);
      if (!access || !access.allowed) return;

      const parsedCommand = commandEngine.parse?.(message.body);
      const isGroup = typeof chatId === 'string' && chatId.endsWith('@g.us');
      let groupMetadata = null;
      if (isGroup && parsedCommand && typeof client.groupMetadata === 'function') {
        try {
          groupMetadata = await client.groupMetadata(chatId);
        } catch (error) {
          handlers.onGroupMetadataError?.(error, chatId);
        }
      }
      const normalizedSender = normalizeBaileysIdentity(senderId);
      const isGroupAdmin = Boolean(groupMetadata?.participants?.some(participant => {
        const participantId = normalizeBaileysIdentity(participant.id || participant.phoneNumber);
        return participantId === normalizedSender &&
          (participant.admin === 'admin' || participant.admin === 'superadmin');
      }));

      await commandEngine.handle({
        text: message.body,
        senderId,
        originalSenderId: rawSenderId,
        chatId,
        message,
        isGroup,
        groupMetadata,
        isGroupAdmin,
        blockContact: async jid => {
          if (typeof client.updateBlockStatus !== 'function') {
            throw new Error('WhatsApp contact blocking is unavailable.');
          }
          const ownId = normalizeBaileysIdentity(client.user?.id || '');
          if (ownId && ownId === normalizeBaileysIdentity(jid)) {
            throw new Error('The bot cannot block its own WhatsApp account.');
          }
          return client.updateBlockStatus(jid, 'block');
        },
        unblockContact: async jid => {
          if (typeof client.updateBlockStatus !== 'function') {
            throw new Error('WhatsApp contact unblocking is unavailable.');
          }
          return client.updateBlockStatus(jid, 'unblock');
        },
        clearCooldownsFor: id => {
          if (typeof commandEngine.clearCooldownsFor !== 'function') {
            throw new Error('Temporary cooldown clearing is unavailable.');
          }
          return commandEngine.clearCooldownsFor(id);
        },
        downloadQuotedMedia: async sourceMessage => {
          const commandContent = unwrapMessageContent(sourceMessage?.message);
          const contextInfo =
            commandContent.extendedTextMessage?.contextInfo ||
            commandContent.imageMessage?.contextInfo ||
            commandContent.videoMessage?.contextInfo;
          const quotedMessage = contextInfo?.quotedMessage;
          if (!quotedMessage || !contextInfo?.stanzaId) {
            return { unsupported: true };
          }

          function containsViewOnce(content, depth = 0) {
            if (!content || typeof content !== 'object' || depth > 6) return false;
            if (
              content.viewOnceMessage ||
              content.viewOnceMessageV2 ||
              content.viewOnceMessageV2Extension
            ) return true;
            return containsViewOnce(
              content.ephemeralMessage?.message ||
              content.documentWithCaptionMessage?.message,
              depth + 1
            );
          }

          if (containsViewOnce(quotedMessage)) {
            return { protected: true };
          }

          const mediaContent = unwrapMessageContent(quotedMessage);
          const image = mediaContent.imageMessage;
          const video = mediaContent.videoMessage;
          if (!image && !video) return { unsupported: true };
          if (typeof downloadMediaMessage !== 'function') {
            return { message: 'Baileys media download support is unavailable in this build.' };
          }

          const quotedRaw = {
            key: {
              remoteJid: chatId,
              id: contextInfo.stanzaId,
              participant: contextInfo.participant || undefined,
              fromMe: false
            },
            message: quotedMessage
          };

          let media;
          try {
            media = await downloadMediaMessage(
              quotedRaw,
              'buffer',
              {},
              {
                logger: pino({ level: 'silent' }),
                reuploadRequest: typeof client.updateMediaMessage === 'function'
                  ? client.updateMediaMessage.bind(client)
                  : undefined
              }
            );
          } catch (error) {
            handlers.onMediaDownloadError?.(error, quotedRaw);
            return { message: 'NexaBot could not download this media. It may have expired or become unavailable; ask the sender to resend it.' };
          }

          if (!Buffer.isBuffer(media) || media.length === 0) {
            return { message: 'WhatsApp returned an empty media file. Ask the sender to resend it.' };
          }
          const maxBytes = 32 * 1024 * 1024;
          if (media.length > maxBytes) return { tooLarge: true };

          const caption = image?.caption || video?.caption || '';
          const payload = image
            ? { image: media, mimetype: image.mimetype || 'image/jpeg', ...(caption ? { caption } : {}) }
            : { video: media, mimetype: video.mimetype || 'video/mp4', ...(caption ? { caption } : {}) };

          try {
            await client.sendMessage(chatId, payload, { quoted: sourceMessage });
            return { sent: true };
          } catch (error) {
            handlers.onMediaDownloadError?.(error, quotedRaw);
            return { message: 'The media was retrieved but WhatsApp could not send it back. Please try again.' };
          }
        },
        sendOwnerReport: async report => {
          const ownerId = commandEngine.ownerId;
          const ownerNumber = typeof ownerId === 'string'
            ? ownerId.replace(/@(?:c\.us|s\.whatsapp\.net)$/i, '').replace(/[^0-9]/g, '')
            : '';
          if (!/^[1-9]\d{7,14}$/.test(ownerNumber)) {
            throw new Error('The NexaBot owner WhatsApp number is not configured.');
          }
          if (typeof client.sendMessage !== 'function') {
            throw new Error('WhatsApp report delivery is unavailable.');
          }
          const ownerJid = `${ownerNumber}@s.whatsapp.net`;
          const messageText = [
            '📩 *NexaBot Report*',
            `From: +${String(report.senderId || '').replace(/[^0-9]/g, '') || 'Unavailable'}`,
            `Chat: ${report.isGroup ? 'Group' : 'Private'}`,
            `Chat ID: ${report.chatId || 'Unavailable'}`,
            `Submitted: ${report.submittedAt}`,
            '',
            report.report
          ].join('\n');
          await client.sendMessage(ownerJid, { text: messageText });
        },
        reply: async response => {
          pendingReplyCount++;
          try {
            let sentMessage;
            if (typeof message.reply === 'function') {
              sentMessage = await message.reply(response);
            } else if (typeof client.sendMessage === 'function') {
              const payload = typeof response === 'string' ? { text: response } : response;
              sentMessage = await client.sendMessage(
                chatId,
                payload,
                { quoted: message.raw }
              );
            } else {
              throw new Error('WhatsApp reply transport is unavailable.');
            }
            rememberSuppressedMessage(messageIdOf(sentMessage));
            return sentMessage;
          } finally {
            pendingReplyCount--;
            if (pendingReplyCount === 0) {
              const buffered = bufferedOutgoingMessages.splice(0);
              for (const outgoing of buffered) {
                if (!isSuppressedMessage(outgoing)) {
                  void processMessage(outgoing, true);
                }
              }
            }
          }
        }
      });
    } catch (error) {
      if (typeof handlers.onError === 'function') {
        try { handlers.onError(error, message); } catch {}
      }
    }
  }

  async function handleStatusMessage(raw) {
    const key = raw?.key;
    if (!key || key.remoteJid !== 'status@broadcast' || key.fromMe || !key.id) return;
    const statusId = key.id;
    if (processedStatusIds.has(statusId)) return;
    processedStatusIds.add(statusId);
    if (processedStatusIds.size > 500) processedStatusIds.delete(processedStatusIds.values().next().value);

    try {
      const settings = readStatusAutomationSettings(commandEngine.settingsFile);
      if (settings.autoView && typeof client.readMessages === 'function') {
        try {
          await client.readMessages([key]);
        } catch (error) {
          if (typeof handlers.onAutomationError === 'function') {
            try { handlers.onAutomationError(error, raw); } catch {}
          }
        }
      }
      // WhatsApp permits one reaction from this account per status. autoLike
      // therefore wins when both status-reaction automations are enabled.
      const reaction = settings.autoLike
        ? settings.autoLikeEmoji
        : settings.autoReact ? settings.autoReactEmoji : null;
      if (reaction && typeof client.sendMessage === 'function') {
        try {
          await client.sendMessage('status@broadcast', {
            react: { text: reaction, key }
          });
        } catch (error) {
          if (typeof handlers.onAutomationError === 'function') {
            try { handlers.onAutomationError(error, raw); } catch {}
          }
        }
      }
    } catch (error) {
      if (typeof handlers.onAutomationError === 'function') {
        try { handlers.onAutomationError(error, raw); } catch {}
      }
    }
  }

  function handleBaileysMessage(raw) {
    if (!raw?.key?.remoteJid || !raw.message) return;
    const fromMe = Boolean(raw.key.fromMe);
    const chatId = raw.key.remoteJid;
    const sender = fromMe
      ? (client.user?.id || raw.key.participant || chatId)
      : (raw.key.participantPn || raw.key.participant || chatId);
    const body = extractMessageText(raw);
    if (!body) return;

    const normalized = {
      fromMe,
      from: chatId,
      author: sender,
      body,
      raw,
      key: raw.key,
      id: { _serialized: raw.key.id },
      reply: async response => client.sendMessage(
        chatId,
        typeof response === 'string' ? { text: response } : response,
        { quoted: raw }
      )
    };

    if (fromMe && pendingReplyCount > 0) {
      bufferedOutgoingMessages.push(normalized);
      return;
    }
    if (fromMe && isSuppressedMessage(normalized)) return;
    void processMessage(normalized, fromMe);
  }

  if (client.ev && typeof client.ev.on === 'function') {
    client.ev.on('messages.upsert', event => {
      // Ignore history append events so old commands are never replayed.
      if (event?.type && event.type !== 'notify') return;
      for (const message of event?.messages || []) {
        if (message?.key?.remoteJid === 'status@broadcast') {
          void handleStatusMessage(message);
          continue;
        }
        handleBaileysMessage(message);
      }
    });
  } else {
    // Return the processing promise so callers and tests can await completion.
    client.on('message', message => processMessage(message, false));
    client.on('message_create', message => {
      if (!message || !message.fromMe) return Promise.resolve();
      if (pendingReplyCount > 0) {
        bufferedOutgoingMessages.push(message);
        return Promise.resolve();
      }
      if (!isSuppressedMessage(message)) return processMessage(message, true);
      return Promise.resolve();
    });
  }

  return client;
}

async function startWhatsApp(options = {}) {
  const commandEngine = options.commandEngine;
  if (!commandEngine || typeof commandEngine.handle !== 'function') {
    throw new Error('Invalid command engine.');
  }

  const authDir = path.resolve(
    options.authDir ||
    process.env.NEXABOT_AUTH_DIR ||
    '.nexabot-auth'
  );
  const clientId = options.clientId || 'nexabot';
  let activeSocket = null;
  let activeAuthState = null;
  let stopped = false;
  let reconnectTimer = null;
  let reconnectAttempts = 0;
  let reconnecting = false;
  let authenticatedNotified = false;
  let resetAuthPending = options.resetAuth === true;

  function notifyAuthenticated() {
    if (authenticatedNotified) return;
    authenticatedNotified = true;
    options.onAuthenticated?.();
  }

  const client = {
    get user() { return activeSocket?.user || null; },
    get authState() { return activeAuthState?.state || null; },
    get pairingReady() {
      return Boolean(activeSocket && !stopped && !activeAuthState?.state?.creds?.registered);
    },
    async requestPairingCode(phoneNumber) {
      if (!activeSocket || typeof activeSocket.requestPairingCode !== 'function') {
        throw new Error('WhatsApp connection is not initialized yet.');
      }
      if (activeAuthState?.state?.creds?.registered) {
        throw new Error('This WhatsApp account is already registered.');
      }
      const code = await activeSocket.requestPairingCode(phoneNumber);
      options.onCode?.(code);
      return code;
    },
    async destroy() {
      stopped = true;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      reconnectTimer = null;
      if (activeSocket && typeof activeSocket.end === 'function') {
        activeSocket.end(undefined);
      }
    }
  };

  async function connect() {
    const socket = await createWhatsAppClient({
      authDir,
      clientId,
      resetAuth: resetAuthPending
    });
    resetAuthPending = false;

    // A reconnect can still be loading auth state when destroy() is called.
    // Do not attach or leave that late socket running after shutdown.
    if (stopped) {
      if (typeof socket.end === 'function') {
        socket.end(new Error('WhatsApp session stopped during connection setup.'));
      }
      return null;
    }

    activeSocket = socket;
    activeAuthState = socket.nexabotAuth;

    socket.ev.on('creds.update', credentials => {
      void socket.nexabotAuth.saveCreds().catch(error => {
        console.error('[WhatsApp] Could not persist Baileys credentials:', {
          clientId,
          message: error?.message
        });
      });
      if (credentials?.registered) notifyAuthenticated();
    });

    registerWhatsAppEvents(socket, { ...options, onAuthenticated: notifyAuthenticated });
    registerMessageHandler(socket, commandEngine, options);

    socket.ev.on('connection.update', update => {
      if (update.connection === 'open') reconnectAttempts = 0;
      if (update.connection !== 'close' || stopped) return;
      const disconnectError = update.lastDisconnect?.error;
      const statusCode = disconnectError?.output?.statusCode;
      const statusReason = Object.entries(DisconnectReason)
        .find(([, value]) => value === statusCode)?.[0] || 'unknown';
      console.error('[WhatsApp] Baileys connection closed:', {
        clientId,
        statusCode: statusCode ?? null,
        statusReason,
        errorName: disconnectError?.name || null,
        message: disconnectError?.message || 'No disconnect error message supplied'
      });
      if (activeSocket === socket) {
        activeSocket = null;
        activeAuthState = null;
      }
      if (statusCode === DisconnectReason.loggedOut) {
        options.onAuthFailure?.('WhatsApp session logged out.');
        return;
      }
      scheduleReconnect();
    });

    return socket;
  }

  function scheduleReconnect() {
    if (stopped || reconnectTimer || reconnecting) return;
    reconnectAttempts += 1;
    const delay = Math.min(30000, 1000 * (2 ** Math.min(reconnectAttempts - 1, 5)));
    console.warn('[WhatsApp] Reconnecting Baileys session:', {
      clientId,
      attempt: reconnectAttempts,
      delayMs: delay
    });
    reconnectTimer = setTimeout(async () => {
      reconnectTimer = null;
      if (stopped || reconnecting) return;
      reconnecting = true;
      let failed = false;
      try {
        await connect();
      } catch (error) {
        failed = true;
        console.error('[WhatsApp] Baileys reconnect failed:', {
          clientId,
          message: error?.message
        });
      } finally {
        reconnecting = false;
        if (failed) scheduleReconnect();
      }
    }, delay);
    reconnectTimer.unref?.();
  }

  try {
    await connect();
  } catch (error) {
    if (typeof options.onError === 'function') {
      try { options.onError(error); } catch {}
    }
    throw error;
  }
  console.log('[WhatsApp] Baileys socket initialized:', {
    clientId,
    authDirectory: path.join(authDir, 'baileys')
  });
  return client;
}

async function requestPairingCode(client, phoneNumber) {
  if (!client || typeof client.requestPairingCode !== 'function') {
    throw new Error('WhatsApp client is not ready.');
  }
  const normalizedNumber = String(phoneNumber || '').replace(/\D/g, '');
  if (!/^[1-9]\d{7,14}$/.test(normalizedNumber)) {
    throw new Error('Invalid international phone number.');
  }
  if (client.authState?.creds?.registered) {
    throw new Error('This WhatsApp account is already registered.');
  }
  return client.requestPairingCode(normalizedNumber);
}

module.exports = {
  createWhatsAppClient,
  registerWhatsAppEvents,
  registerMessageHandler,
  startWhatsApp,
  requestPairingCode,
  normalizeBaileysIdentity,
  extractMessageText
};
