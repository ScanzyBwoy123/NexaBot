'use strict';

require('./libsignal-log-safety').installLibsignalLogSafety();

const path = require('node:path');
const fs = require('node:fs');
const crypto = require('node:crypto');
const baileys = require('@whiskeysockets/baileys');
const proto = baileys.proto;
const makeWASocket = baileys.default;
const downloadMediaMessage = baileys.downloadMediaMessage;
const {
  useMultiFileAuthState,
  fetchLatestBaileysVersion,
  DisconnectReason,
  Browsers
} = require('@whiskeysockets/baileys');
const pino = require('pino');
const { createIdentityResolver } = require('./core/identityResolver');
const { createStatusEngine, createStatusClientAdapter } = require('./status-engine');
const { readAntideleteSettings } = require('./antidelete');
const { readAbuseSettings, createAbuseTracker } = require('./abuse');
const { createAudioTranscriber } = require('./audio-transcription');
const { createStatusMonitor } = require('./status-monitor');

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

function createQuotedMediaDownloader({ client, chatId, downloadMedia = downloadMediaMessage, onError } = {}) {
  return async sourceMessage => {
    const commandContent = unwrapMessageContent(sourceMessage?.message);
    const contextInfo = commandContent.extendedTextMessage?.contextInfo ||
      commandContent.imageMessage?.contextInfo || commandContent.videoMessage?.contextInfo;
    const quotedMessage = contextInfo?.quotedMessage;
    if (!quotedMessage || !contextInfo?.stanzaId) return { unsupported: true };

    function containsViewOnce(content, depth = 0) {
      if (!content || typeof content !== 'object' || depth > 6) return false;
      if (content.viewOnceMessage || content.viewOnceMessageV2 || content.viewOnceMessageV2Extension) return true;
      return containsViewOnce(content.ephemeralMessage?.message || content.documentWithCaptionMessage?.message, depth + 1);
    }
    if (containsViewOnce(quotedMessage)) return { protected: true };

    const mediaContent = unwrapMessageContent(quotedMessage);
    const image = mediaContent.imageMessage;
    const video = mediaContent.videoMessage;
    if (!image && !video) return { unsupported: true };
    if (typeof downloadMedia !== 'function') {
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
      media = await downloadMedia(quotedRaw, 'buffer', {}, {
        logger: pino({ level: 'silent' }),
        reuploadRequest: typeof client?.updateMediaMessage === 'function'
          ? client.updateMediaMessage.bind(client)
          : undefined
      });
    } catch (error) {
      onError?.(error, quotedRaw);
      return { message: 'NexaBot could not download this media. It may have expired or become unavailable; ask the sender to resend it.' };
    }

    if (!Buffer.isBuffer(media) || media.length === 0) {
      return { message: 'WhatsApp returned an empty media file. Ask the sender to resend it.' };
    }
    if (media.length > 32 * 1024 * 1024) return { tooLarge: true };

    const caption = image?.caption || video?.caption || '';
    const payload = image
      ? { image: media, mimetype: image.mimetype || 'image/jpeg', ...(caption ? { caption } : {}) }
      : { video: media, mimetype: video.mimetype || 'video/mp4', ...(caption ? { caption } : {}) };
    try {
      if (typeof client?.sendMessage !== 'function') throw new Error('WhatsApp send transport is unavailable.');
      await client.sendMessage(chatId, payload);
      return { sent: true };
    } catch (error) {
      onError?.(error, quotedRaw);
      return { message: 'The media was retrieved but WhatsApp could not send it back. Please try again.' };
    }
  };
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

function createRetryMessageStore(directory, options = {}) {
  const filePath = path.join(directory, 'retry-messages.json');
  const onEvent = typeof options.onEvent === 'function' ? options.onEvent : () => {};
  function emit(event, details = {}) {
    try { onEvent({ event, ...details }); } catch {}
  }
  const maxEntries = Number.isInteger(options.maxEntries) ? options.maxEntries : 500;
  const ttlMs = Number.isFinite(options.ttlMs) ? options.ttlMs : 7 * 24 * 60 * 60 * 1000;
  const entries = new Map();
  let writeQueue = Promise.resolve();

  async function load() {
    try {
      const saved = JSON.parse(await fs.promises.readFile(filePath, 'utf8'));
      const now = Date.now();
      for (const item of Array.isArray(saved) ? saved : []) {
        if (item && typeof item.id === 'string' && typeof item.payload === 'string' &&
            Number.isFinite(item.savedAt) && now - item.savedAt <= ttlMs) {
          entries.set(item.id, item);
        }
      }
    } catch (error) {
      if (error.code !== 'ENOENT') {
        emit('load_failed');
        console.warn('[WhatsApp] Retry message cache could not be loaded:', error.message);
      }
    }
  }

  async function persist() {
    const data = JSON.stringify([...entries.values()]);
    const temporaryPath = filePath + '.tmp';
    // A failed disk write must not permanently poison the queue.
    writeQueue = writeQueue.catch(() => {}).then(async () => {
      await fs.promises.mkdir(directory, { recursive: true, mode: 0o700 });
      await fs.promises.writeFile(temporaryPath, data, { mode: 0o600 });
      await fs.promises.rename(temporaryPath, filePath);
    });
    return writeQueue;
  }

  async function save(id, message) {
    if (typeof id !== 'string' || !id || !message) {
      emit('save_skipped', { hasMessageId: Boolean(id), hasPayload: Boolean(message) });
      return;
    }
    let payload;
    try {
      if (proto?.Message?.encode) {
        payload = Buffer.from(proto.Message.encode(message).finish()).toString('base64');
      } else {
        payload = Buffer.from(JSON.stringify(message)).toString('base64');
      }
    } catch (error) {
      emit('serialize_failed');
      console.warn('[WhatsApp] Retry message could not be serialized:', error.message);
      return;
    }
    entries.set(id, { id, payload, savedAt: Date.now() });
    while (entries.size > maxEntries) entries.delete(entries.keys().next().value);
    try {
      await persist();
      emit('save_success', { entryCount: entries.size });
    } catch (error) {
      emit('save_failed', { entryCount: entries.size });
      console.warn('[WhatsApp] Retry message cache could not be saved:', error.message);
    }
  }

  async function get(id) {
    const item = entries.get(id);
    if (!item || Date.now() - item.savedAt > ttlMs) {
      if (item) {
        entries.delete(id);
        emit('get_expired', { entryCount: entries.size });
      } else {
        emit('get_miss', { hasMessageId: Boolean(id), entryCount: entries.size });
      }
      return undefined;
    }
    try {
      const bytes = Buffer.from(item.payload, 'base64');
      const message = proto?.Message?.decode ? proto.Message.decode(bytes) : JSON.parse(bytes.toString('utf8'));
      emit('get_hit', { entryCount: entries.size });
      return message;
    } catch (error) {
      emit('get_decode_failed', { entryCount: entries.size });
      console.warn('[WhatsApp] Retry message cache entry could not be decoded:', error.message);
      return undefined;
    }
  }

  return { load, save, get };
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
  const retryStore = createRetryMessageStore(path.join(authDir, 'retry-message-store'), {
    onEvent: event => console.info('[WhatsApp] Retry message cache:', {
      clientId,
      ...event
    })
  });
  await retryStore.load();
  const version = await resolveBaileysVersion(options);
  const socket = makeWASocket({
    ...(version ? { version } : {}),
    auth: auth.state,
    getMessage: async key => {
      const message = await retryStore.get(key?.id);
      console.info('[WhatsApp] Baileys retry lookup completed:', {
        clientId,
        hasMessageId: Boolean(key?.id),
        found: Boolean(message)
      });
      return message;
    },
    logger: pino({ level: process.env.NEXABOT_BAILEYS_LOG_LEVEL || 'warn' }),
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

  if (typeof socket.sendMessage === 'function') {
    const originalSendMessage = socket.sendMessage.bind(socket);
    socket.sendMessage = async (...args) => {
      const sent = await originalSendMessage(...args);
      if (sent?.key?.id && sent.message) {
        await retryStore.save(sent.key.id, sent.message);
      } else {
        console.warn('[WhatsApp] Outgoing message was not eligible for retry caching:', {
          clientId,
          hasMessageId: Boolean(sent?.key?.id),
          hasMessagePayload: Boolean(sent?.message)
        });
      }
      return sent;
    };
  }

  socket.nexabotAuth = {
    state: auth.state,
    saveCreds: auth.saveCreds,
    directory: baileysAuthDir,
    clientId,
    retryStore
  };
  return socket;
}

function registerWhatsAppEvents(client, handlers = {}) {
  if (client?.ev && typeof client.ev.on === 'function') {
    client.ev.on('connection.update', update => {
      if (update.qr) handlers.onQR?.(update.qr);
      if (update.connection === 'open') {
        // WhatsApp only sends some delete-for-everyone notifications to
        // companion clients that explicitly remain unavailable/offline.
        // Reapply this after every reconnect, not only at initial startup.
        if (typeof client.sendPresenceUpdate === 'function') {
          Promise.resolve()
            .then(() => client.sendPresenceUpdate('unavailable'))
            .then(() => {
              console.info('[WhatsApp] Offline presence enabled for message notifications.');
            })
            .catch(error => {
              console.warn('[WhatsApp] Could not enable offline presence for message notifications:', {
                message: error?.message || 'Unknown presence update error'
              });
              handlers.onAntideleteError?.(error, { action: 'set_unavailable_presence' });
            });
        }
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

  async function getIdentityAliases(value) {
    const aliases = new Set();
    if (typeof value !== 'string' || !value.trim()) return aliases;

    aliases.add(normalizeBaileysIdentity(value.trim()).toLowerCase());
    if (identityResolver) {
      const resolved = await identityResolver.resolve(value);
      if (resolved) {
        aliases.add(normalizeBaileysIdentity(resolved.lid).toLowerCase());
        aliases.add(normalizeBaileysIdentity(resolved.pn).toLowerCase());
      }
    }
    return aliases;
  }

  async function identitiesMatch(leftValues, rightValues) {
    const leftAliases = new Set();
    for (const value of leftValues) {
      for (const alias of await getIdentityAliases(value)) leftAliases.add(alias);
    }
    if (!leftAliases.size) return false;

    for (const value of rightValues) {
      for (const alias of await getIdentityAliases(value)) {
        if (leftAliases.has(alias)) return true;
      }
    }
    return false;
  }

  const suppressedMessageIds = new Set();
  const suppressedTimers = new Map();
  let pendingReplyCount = 0;
  const bufferedOutgoingMessages = [];
  const antideleteMessageCache = new Map();
  const whatsappContactNames = new Map();
  const ANTIDELETE_CACHE_LIMIT = 1000;
  const ANTIDELETE_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
  const abuseTracker = createAbuseTracker();
  const processingAudioMessages = new Set();
  const transcribeAudio = handlers.transcribeAudio || createAudioTranscriber({
    apiKey: handlers.openAIApiKey,
    model: handlers.transcriptionModel,
    fetch: handlers.transcriptionFetch
  });

  const statusMonitor = createStatusMonitor({
    settingsFile: commandEngine.settingsFile,
    client,
    ownerId: commandEngine.ownerId,
    resolveViewer: async jid => {
      const resolved = identityResolver ? await identityResolver.resolve(jid) : null;
      const identities = [jid, resolved?.lid, resolved?.pn].filter(Boolean);
      const name = findCachedContactName(identities);
      const numberSource = resolved?.pn || jid;
      const number = String(numberSource).match(/([1-9]\d{7,14})(?::\d+)?@(?:s\.whatsapp\.net|c\.us)/i)?.[1] || '';
      return { name, number };
    }
  });
  client.nexabotStatusMonitor = statusMonitor;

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

  async function moderateIncomingMessage({ chatId, senderId, participantJid, text }) {
    if (!readAbuseSettings(commandEngine.settingsFile).enabled) return;
    if (!chatId || !senderId || !text || commandEngine.parse?.(text)) return;

    const access = commandEngine.authorizer?.authorize(senderId);
    if (access?.isOwner || access?.isDeveloper || access?.isDeployer) return;

    const isGroup = chatId.endsWith('@g.us');
    let metadata = null;
    if (isGroup && typeof client.groupMetadata === 'function') {
      try {
        metadata = await client.groupMetadata(chatId);
      } catch (error) {
        handlers.onAbuseError?.(error, { chatId, senderId });
      }
    }

    const normalizedSender = normalizeBaileysIdentity(senderId);
    const senderParticipant = metadata?.participants?.find(participant => {
      const participantId = normalizeBaileysIdentity(
        participant.id || participant.phoneNumber
      );
      return participantId === normalizedSender;
    });
    if (senderParticipant?.admin === 'admin' || senderParticipant?.admin === 'superadmin') return;

    const offence = abuseTracker.record({ chatId, senderId: normalizedSender, text });
    if (!offence) return;

    const number = String(senderId).split('@')[0].split(':')[0].replace(/[^0-9]/g, '');
    const preview = String(text).replace(/\s+/g, ' ').slice(0, 240);
    const ownerId = typeof commandEngine.ownerId === 'string'
      ? commandEngine.ownerId.replace(/[^0-9]/g, '')
      : '';
    const ownerJid = /^[1-9]\d{7,14}$/.test(ownerId)
      ? `${ownerId}@s.whatsapp.net`
      : null;
    const reason = offence.type.replace(/_/g, ' ');

    if (typeof client.sendMessage === 'function') {
      const warning = offence.remove
        ? '⚠️ Final warning: repeated abusive or spam behaviour has been detected.'
        : `⚠️ NexaBot moderation warning (${offence.offenceCount}/3): abusive or spam behaviour is not allowed.`;
      try {
        await client.sendMessage(chatId, {
          text: isGroup ? `@${number} ${warning}` : warning,
          ...(isGroup && number ? { mentions: [participantJid || senderId] } : {})
        });
      } catch (error) {
        handlers.onAbuseError?.(error, { chatId, senderId });
      }
    }

    let removed = false;
    let removalNote = 'No group removal was performed.';
    if (isGroup && offence.remove) {
      const botId = normalizeBaileysIdentity(client.user?.id || '');
      const botParticipant = metadata?.participants?.find(participant =>
        normalizeBaileysIdentity(participant.id || participant.phoneNumber) === botId
      );
      const botIsAdmin = botParticipant?.admin === 'admin' || botParticipant?.admin === 'superadmin';
      if (botIsAdmin && typeof client.groupParticipantsUpdate === 'function') {
        try {
          const removalJid = normalizedSender.endsWith('@c.us')
            ? normalizedSender.replace('@c.us', '@s.whatsapp.net')
            : (participantJid || normalizedSender);
          await client.groupParticipantsUpdate(chatId, [removalJid], 'remove');
          removed = true;
          removalNote = 'Repeat offender removed from the group. A group admin must re-add them; WhatsApp does not support timed removal.';
        } catch (error) {
          removalNote = `Removal failed: ${error?.message || 'WhatsApp action unavailable'}`;
          handlers.onAbuseError?.(error, { chatId, senderId });
        }
      } else {
        removalNote = 'Repeat offence reached the removal threshold, but NexaBot is not a group admin or removal is unavailable.';
      }
    }

    if (ownerJid && typeof client.sendMessage === 'function') {
      try {
        await client.sendMessage(ownerJid, {
          text: [
            '🚨 *NexaBot Abuse Alert*',
            `Sender: +${number || 'Unavailable'}`,
            `Chat: ${isGroup ? 'Group' : 'Private chat'}`,
            `Chat ID: ${chatId}`,
            `Detection: ${reason}`,
            `Offence: ${offence.offenceCount}/3 within 10 minutes`,
            `Action: ${removed ? 'Removed from group' : removalNote}`,
            `Message: ${preview || '[No text]'}`,
            `Detected: ${new Date().toISOString()}`
          ].join('\n')
        });
      } catch (error) {
        handlers.onAbuseError?.(error, { chatId, senderId });
      }
    }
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
      if (!isOutgoing) await moderateIncomingMessage({ chatId, senderId, participantJid: rawSenderId, text: message.body });
      const access = commandEngine.authorizer?.authorize(senderId);
      if (!access || !access.allowed) {
        console.info('[WhatsApp] Message ignored by command authorization:', {
          clientId: client.nexabotAuth?.clientId || null,
          isOutgoing,
          authorized: false
        });
        return;
      }

      const parsedCommand = commandEngine.parse?.(message.body);
      if (parsedCommand) {
        try { handlers.onUsageEvent?.({ metric: 'commands_processed', increment: 1 }); } catch {}
      }
      console.info('[WhatsApp] Authorized message reached command router:', {
        clientId: client.nexabotAuth?.clientId || null,
        isOutgoing,
        isCommand: Boolean(parsedCommand)
      });
      const isGroup = typeof chatId === 'string' && chatId.endsWith('@g.us');
      let groupMetadata = null;
      if (isGroup && parsedCommand && typeof client.groupMetadata === 'function') {
        try {
          groupMetadata = await client.groupMetadata(chatId);
        } catch (error) {
          handlers.onGroupMetadataError?.(error, chatId);
        }
      }
      const senderIdentityValues = [rawSenderId, senderId];
      let isGroupAdmin = false;
      for (const participant of groupMetadata?.participants || []) {
        if (participant.admin !== 'admin' && participant.admin !== 'superadmin') continue;
        const participantIdentityValues = [
          participant.id,
          participant.phoneNumber,
          participant.lid
        ].filter(value => typeof value === 'string' && value.trim());
        if (await identitiesMatch(senderIdentityValues, participantIdentityValues)) {
          isGroupAdmin = true;
          break;
        }
      }

      await commandEngine.handle({
        text: message.body,
        senderId,
        originalSenderId: rawSenderId,
        chatId,
        message,
        isGroup,
        groupMetadata,
        isGroupAdmin,
        getProfilePictureUrl: async jid => {
          if (typeof client.profilePictureUrl !== 'function') {
            throw new Error('WhatsApp profile-picture lookup is unavailable.');
          }
          return client.profilePictureUrl(jid, 'image');
        },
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
        downloadQuotedMedia: createQuotedMediaDownloader({ client, chatId, onError: handlers.onMediaDownloadError }),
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
          const deployerJid = `${deployerNumber}@s.whatsapp.net`;
          const messageText = [
            '📩 *NexaBot Report*',
            `From: +${String(report.senderId || '').replace(/[^0-9]/g, '') || 'Unavailable'}`,
            `Chat: ${report.isGroup ? 'Group' : 'Private'}`,
            `Chat ID: ${report.chatId || 'Unavailable'}`,
            `Submitted: ${report.submittedAt}`,
            '',
            report.report
          ].join('\n');
          await client.sendMessage(deployerJid, { text: messageText });
        },
        reply: async response => {
          pendingReplyCount++;
          try {
            let sentMessage;
            const payload = typeof response === 'string' ? { text: response } : response;
            if (typeof client.sendMessage === 'function') {
              // Send command responses as standalone messages. Quoted replies can
              // trigger a separate WhatsApp decryption dependency on the original
              // message, so keep command delivery independent of that context.
              sentMessage = await client.sendMessage(chatId, payload);
            } else if (typeof message.reply === 'function') {
              // Compatibility fallback for legacy clients without sendMessage.
              sentMessage = await message.reply(response);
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


  function antideleteCacheKey(key) {
    return key?.remoteJid && key?.id ? `${key.remoteJid}:${key.id}` : null;
  }

  function cacheWhatsAppContact(contact) {
    if (!contact || typeof contact !== 'object') return;
    const name = [contact.name, contact.notify, contact.verifiedName]
      .find(value => typeof value === 'string' && value.trim())?.trim();
    if (!name) return;
    const aliases = [contact.id, contact.phoneNumber, contact.lid]
      .filter(value => typeof value === 'string' && value.trim())
      .map(value => normalizeBaileysIdentity(value).toLowerCase());
    for (const alias of aliases) whatsappContactNames.set(alias, name);
  }

  function findCachedContactName(identities) {
    for (const identity of identities) {
      if (typeof identity !== 'string' || !identity.trim()) continue;
      const name = whatsappContactNames.get(normalizeBaileysIdentity(identity).toLowerCase());
      if (name) return name;
    }
    return '';
  }

  function cacheIncomingMessage(raw) {
    if (!raw?.key || raw.key.remoteJid === 'status@broadcast') return;
    if (!readAntideleteSettings(commandEngine.settingsFile).enabled) return;
    const cacheKey = antideleteCacheKey(raw.key);
    if (!cacheKey || !raw.message) return;
    const now = Date.now();
    for (const [key, entry] of antideleteMessageCache) {
      if (now - entry.cachedAt > ANTIDELETE_CACHE_TTL_MS) antideleteMessageCache.delete(key);
    }
    // Preserve the sender identity at receipt time, using the same
    // participant-first priority as WA-AutoBot's Baileys adapter.
    const senderJid = raw.key.participant ||
      raw.key.participantPn ||
      raw.key.participantAlt ||
      raw.key.remoteJid ||
      '';
    const entry = { raw, senderJid, cachedAt: now, media: null, mediaPromise: null };
    antideleteMessageCache.set(cacheKey, entry);
    const content = unwrapMessageContent(raw.message);
    const mediaType = ['imageMessage', 'videoMessage', 'audioMessage', 'documentMessage', 'stickerMessage']
      .find(type => content?.[type]);
    if (mediaType && typeof downloadMediaMessage === 'function') {
      entry.mediaPromise = downloadMediaMessage(raw, 'buffer', {})
        .then(buffer => { entry.media = buffer; })
        .catch(error => { handlers.onAntideleteError?.(error, { mediaCache: true }); });
    }
    while (antideleteMessageCache.size > ANTIDELETE_CACHE_LIMIT) {
      antideleteMessageCache.delete(antideleteMessageCache.keys().next().value);
    }
  }

  function revokeKeyFromProtocol(raw) {
    const normalized = typeof baileys.normalizeMessageContent === 'function'
      ? baileys.normalizeMessageContent(raw?.message)
      : raw?.message;
    const protocol = normalized?.protocolMessage || raw?.message?.protocolMessage;
    const revokeType = proto?.Message?.ProtocolMessage?.Type?.REVOKE;
    const isRevoke = protocol?.type === 'REVOKE' ||
      String(protocol?.type ?? '').toUpperCase() === 'REVOKE' ||
      (revokeType !== undefined && protocol?.type === revokeType);
    return isRevoke ? protocol.key : null;
  }

  function isRevokeStub(update) {
    const stubType = update?.update?.messageStubType;
    const revokeType = baileys.WAMessageStubType?.REVOKE;
    return stubType === 'REVOKE' ||
      String(stubType ?? '').toUpperCase() === 'REVOKE' ||
      (revokeType !== undefined && stubType === revokeType);
  }

  async function forwardRevokedMessage(targetKey, source = 'unknown') {
    if (!readAntideleteSettings(commandEngine.settingsFile).enabled) return;
    const cacheKey = antideleteCacheKey(targetKey);
    const cached = cacheKey ? antideleteMessageCache.get(cacheKey) : null;
    if (!cached || Date.now() - cached.cachedAt > ANTIDELETE_CACHE_TTL_MS) return;
    antideleteMessageCache.delete(cacheKey);

    // Each customer's bot reports deleted messages to its own deployer,
    // never to the platform developer or another customer's account.
    const deployerIdentity = commandEngine.deployerId;
    const deployerNumber = typeof deployerIdentity === 'string'
      ? deployerIdentity.replace(/[^0-9]/g, '')
      : '';
    if (!/^[1-9]\d{7,14}$/.test(deployerNumber) || typeof client.sendMessage !== 'function') return;

    const original = cached.raw;
    if (cached.mediaPromise) await cached.mediaPromise;
    const chatId = original.key.remoteJid;
    const senderCandidates = [
      cached.senderJid,
      original.key.participant,
      original.key.participantPn,
      original.key.participantAlt,
      ...(!chatId.endsWith('@g.us') ? [chatId] : [])
    ].filter(value => typeof value === 'string' && value.trim());
    const senderIdentityAliases = new Set();
    for (const candidate of senderCandidates) {
      senderIdentityAliases.add(candidate);
      senderIdentityAliases.add(normalizeBaileysIdentity(candidate));
      if (candidate.toLowerCase().endsWith('@lid') && identityResolver) {
        const resolved = await identityResolver.resolve(candidate);
        if (resolved?.pn) {
          senderIdentityAliases.add(resolved.pn);
          senderIdentityAliases.add(normalizeBaileysIdentity(resolved.pn));
        }
        if (resolved?.lid) senderIdentityAliases.add(resolved.lid);
      }
    }
    const senderIdentityList = [...senderIdentityAliases].filter(Boolean);
    let senderNumber = senderIdentityList.map(value => {
      if (typeof value !== 'string') return '';
      const jidNumber = value.match(/^([1-9]\d{7,14})(?::\d+)?@(?:s\.whatsapp\.net|c\.us)$/i)?.[1];
      if (jidNumber) return jidNumber;
      return /^([1-9]\d{7,14})$/.test(value) ? value : '';
    }).find(Boolean) || '';
    let groupName = 'Private chat';
    let groupParticipant = null;
    if (chatId.endsWith('@g.us') && typeof client.groupMetadata === 'function') {
      try {
        const metadata = await client.groupMetadata(chatId);
        groupName = metadata?.subject || 'WhatsApp group';
        for (const participant of metadata?.participants || []) {
          const participantIds = [participant.id, participant.phoneNumber, participant.lid]
            .filter(value => typeof value === 'string' && value.trim());
          if (await identitiesMatch(senderIdentityList, participantIds)) {
            groupParticipant = participant;
            cacheWhatsAppContact(participant);
            // Group metadata can expose a participant's phone number even
            // when the message key contains only a LID.
            const metadataPhone = participant.phoneNumber || participant.id || '';
            const metadataNumber = typeof metadataPhone === 'string'
              ? metadataPhone.match(/^([1-9]\d{7,14})(?::\d+)?@(?:s\.whatsapp\.net|c\.us)$/i)?.[1] ||
                (/^[1-9]\d{7,14}$/.test(metadataPhone) ? metadataPhone : '')
              : '';
            if (!senderNumber && metadataNumber) senderNumber = metadataNumber;
            break;
          }
        }
      } catch {
        groupName = 'WhatsApp group';
      }
    }
    const contactName = findCachedContactName(senderIdentityList);
    const senderName = [
      contactName,
      groupParticipant?.name,
      groupParticipant?.notify,
      groupParticipant?.verifiedName,
      original.pushName
    ].find(value => typeof value === 'string' && value.trim())?.trim() || '';
    // A real WhatsApp mention requires both an @number text token and its JID.
    const senderMentionJid = senderNumber ? `${senderNumber}@s.whatsapp.net` : '';
    // Keep the sender label readable in the owner's private recovery report.
    // Mention metadata remains attached separately when a phone identity is known.
    const senderLabel = senderName
      ? (senderNumber ? `${senderName} (+${senderNumber})` : senderName)
      : (senderNumber ? `Unknown sender (+${senderNumber})` : 'Unknown sender');
    const mentionOptions = senderMentionJid ? { mentions: [senderMentionJid] } : {};
    const deletedAt = new Date().toLocaleString('en-GB', {
      timeZone: 'UTC', day: '2-digit', month: 'short', year: 'numeric',
      hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false
    }) + ' UTC';
    const header = [
      '🗑️ *NexaBot | Deleted Message*',
      '━━━━━━━━━━━━━━━━━━',
      `👤 *Sender:* ${senderLabel}`,
      `💬 *Chat:* ${groupName}`,
      `🕒 *Deleted:* ${deletedAt}`
    ].join('\n');
    const deployerJid = `${deployerNumber}@s.whatsapp.net`;
    const content = unwrapMessageContent(original.message);
    const mediaType = ['imageMessage', 'videoMessage', 'audioMessage', 'documentMessage', 'stickerMessage']
      .find(type => content?.[type]);
    if (mediaType && typeof downloadMediaMessage === 'function') {
      try {
        const buffer = cached.media || await downloadMediaMessage(original, 'buffer', {});
        const source = content[mediaType];
        const field = mediaType.replace('Message', '');
        const originalCaption = source.caption || '';
        const payload = {
          [field]: buffer,
          caption: [header, '', originalCaption ? `📝 *Caption:* ${originalCaption}` : '📎 *Recovered attachment*'].join('\n')
        };
        if (source.mimetype) payload.mimetype = source.mimetype;
        if (source.fileName) payload.fileName = source.fileName;
        await client.sendMessage(deployerJid, payload, mentionOptions);
        return;
      } catch (error) {
        handlers.onAntideleteError?.(error, original);
      }
    }
    const body = extractMessageText(original) || '[Message content could not be recovered]';
    await client.sendMessage(deployerJid, {
      text: `${header}\n\n📝 *Deleted content: *\n${body}`,
      ...mentionOptions
    });
  }

  async function handleBaileysMessage(raw) {
    if (!raw?.key?.remoteJid || !raw.message) return;
    const fromMe = Boolean(raw.key.fromMe);
    const chatId = raw.key.remoteJid;
    const sender = fromMe
      ? (client.user?.id || raw.key.participant || chatId)
      : (raw.key.participantPn || raw.key.participant || chatId);
    const content = unwrapMessageContent(raw.message);
    const body = extractMessageText(raw);
    if (!body) {
      const audio = content.audioMessage;
      const messageId = raw.key.id;
      if (audio && !fromMe && messageId && !processingAudioMessages.has(messageId)) {
        let autoTranscriptEnabled = false;
        try {
          const settingsFile = commandEngine.settingsFile;
          if (settingsFile && fs.existsSync(settingsFile)) {
            const savedSettings = JSON.parse(fs.readFileSync(settingsFile, 'utf8'));
            autoTranscriptEnabled = savedSettings?.autoTranscript === true;
          }
        } catch (error) {
          console.warn('[WhatsApp] Could not read auto-transcript setting; leaving voice note untouched:', error.message);
        }
        if (!autoTranscriptEnabled) {
          console.info('[WhatsApp] Voice note received; auto-transcript is OFF.', {
            clientId: client.nexabotAuth?.clientId || null,
            messageId
          });
          return;
        }
        processingAudioMessages.add(messageId);
        try {
          const media = await downloadMediaMessage(raw, 'buffer', {}, {
            logger: pino({ level: 'silent' }),
            reuploadRequest: typeof client.updateMediaMessage === 'function'
              ? client.updateMediaMessage.bind(client)
              : undefined
          });
          if (!Buffer.isBuffer(media) || media.length === 0) {
            throw new Error('WhatsApp returned an empty voice note.');
          }
          if (media.length > 25 * 1024 * 1024) {
            await client.sendMessage(chatId, { text: '🎙️ That voice note is too large to transcribe. Please send one under 25 MB.' });
            return;
          }
          const transcript = await transcribeAudio({
            buffer: media,
            mimetype: audio.mimetype || 'audio/ogg',
            filename: audio.fileName
          });
          console.info('[WhatsApp] Voice note transcribed:', {
            clientId: client.nexabotAuth?.clientId || null,
            messageId,
            transcriptLength: transcript.length
          });
          // Show the transcription in WhatsApp without starting an AI conversation.
          await client.sendMessage(chatId, { text: `📝 *Voice note transcript:*\n\n${transcript}` });
          // Only explicit NexaBot commands in the spoken transcript reach the command router.
          const parsedVoiceCommand = commandEngine.parse?.(transcript);
          if (parsedVoiceCommand) {
            await handleBaileysMessage({
              ...raw,
              message: { conversation: transcript }
            });
          }
        } catch (error) {
          const notConfigured = error?.code === 'TRANSCRIPTION_NOT_CONFIGURED';
          console.warn('[WhatsApp] Voice-note transcription failed:', {
            clientId: client.nexabotAuth?.clientId || null,
            messageId,
            reason: notConfigured ? 'transcription_not_configured' : 'transcription_failed',
            message: error?.message || 'Unknown transcription error'
          });
          const reply = notConfigured
            ? '🎙️ I received your voice note, but voice transcription is not enabled yet. The NexaBot admin needs to add GROQ_API_KEY to the service environment.'
            : `🎙️ I couldn't transcribe that voice note. ${error?.message || 'Please try again or send it as text.'}`;
          try { await client.sendMessage(chatId, { text: reply }); } catch {}
        } finally {
          processingAudioMessages.delete(messageId);
        }
        return;
      }
      console.info('[WhatsApp] Message event received without readable text:', {
        clientId: client.nexabotAuth?.clientId || null,
        fromMe,
        messageType: Object.keys(content).slice(0, 4)
      });
      return;
    }
    console.info('[WhatsApp] Message decrypted and received:', {
      clientId: client.nexabotAuth?.clientId || null,
      fromMe,
      messageType: Object.keys(unwrapMessageContent(raw.message)).slice(0, 4),
      hasText: true
    });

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
        typeof response === 'string' ? { text: response } : response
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
    client.ev.on('contacts.upsert', contacts => {
      for (const contact of contacts || []) cacheWhatsAppContact(contact);
    });
    client.ev.on('contacts.update', contacts => {
      for (const contact of contacts || []) cacheWhatsAppContact(contact);
    });
    client.ev.on('messaging-history.set', history => {
      for (const contact of history?.contacts || []) cacheWhatsAppContact(contact);
    });
    client.ev.on('messages.upsert', event => {
      console.info('[WhatsApp] Message upsert received:', {
        clientId: client.nexabotAuth?.clientId || null,
        eventType: event?.type || 'unspecified',
        messageCount: Array.isArray(event?.messages) ? event.messages.length : 0,
        statusMessageCount: Array.isArray(event?.messages)
          ? event.messages.filter(message => message?.key?.remoteJid === 'status@broadcast').length
          : 0,
        ownStatusMessageCount: Array.isArray(event?.messages)
          ? event.messages.filter(message => message?.key?.remoteJid === 'status@broadcast' && message?.key?.fromMe === true).length
          : 0
      });
      for (const message of event?.messages || []) {
        if (message?.key?.remoteJid === 'status@broadcast') {
          try {
            if (message.key.fromMe) statusMonitor.recordStatus(message);
            handlers.onStatusMessage?.(message);
          } catch (error) {
            handlers.onAutomationError?.(error, { action: 'status_event' });
          }
          continue;
        }
        const revokedKey = revokeKeyFromProtocol(message);
        if (revokedKey) {
          void forwardRevokedMessage(revokedKey, 'messages.upsert protocolMessage').catch(error => {
            handlers.onAntideleteError?.(error, message);
          });
          continue;
        }
        if (event?.type && event.type !== 'notify' && event.type !== 'append') continue;
        cacheIncomingMessage(message);
        if (event?.type === 'notify') {
          if (!message.key?.fromMe) {
            try {
              handlers.onUsageEvent?.({ metric: 'messages_received', increment: 1 });
              const content = unwrapMessageContent(message.message);
              const hasMedia = ['imageMessage', 'videoMessage', 'audioMessage', 'documentMessage', 'stickerMessage']
                .some(type => Boolean(content?.[type]));
              if (hasMedia) handlers.onUsageEvent?.({ metric: 'media_received', increment: 1 });
            } catch {}
          }
          void handleBaileysMessage(message).catch(error => {
            handlers.onMessageError?.(error, message);
          });
        }
      }
    });
    client.ev.on('message-receipt.update', updates => {
      const statusReceipts = (updates || []).filter(update => update?.key?.remoteJid === 'status@broadcast');
      if (statusReceipts.length) {
        console.info('[WhatsApp] Status receipt event received:', {
          count: statusReceipts.length,
          readCount: statusReceipts.filter(update => Boolean(update?.receipt?.readTimestamp)).length
        });
      }
      for (const update of updates || []) {
        void statusMonitor.recordReceipt(update).catch(error => {
          handlers.onAutomationError?.(error, { action: 'status_view_receipt' });
        });
      }
    });
    client.ev.on('messages.delete', event => {
      for (const key of event?.keys || []) void forwardRevokedMessage(key, 'messages.delete').catch(error => {
        handlers.onAntideleteError?.(error, key);
      });
    });
    client.ev.on('messages.update', updates => {
      for (const update of updates || []) {
        const protocolKey = revokeKeyFromProtocol({ message: update?.update?.message });
        if (protocolKey) {
          void forwardRevokedMessage(protocolKey, 'messages.update protocolMessage').catch(error => {
            handlers.onAntideleteError?.(error, update);
          });
          continue;
        }
        if (!isRevokeStub(update)) continue;
        void forwardRevokedMessage(update.key, 'messages.update REVOKE').catch(error => {
          handlers.onAntideleteError?.(error, update);
        });
      }
    });
  } else {
    // Return the processing promise so callers and tests can await completion.
    client.on('message', message => {
      try {
        handlers.onUsageEvent?.({ metric: 'messages_received', increment: 1 });
        if (message?.hasMedia) handlers.onUsageEvent?.({ metric: 'media_received', increment: 1 });
      } catch {}
      return processMessage(message, false);
    });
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
  const statusEngine = createStatusEngine();
  let statusAdapter = null;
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
      statusEngine.stop(clientId);
      activeSocket?.nexabotStatusMonitor?.stop?.();
      statusAdapter = null;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      reconnectTimer = null;
      activeSocket?.nexabotStatusMonitor?.stop?.();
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
    statusAdapter = createStatusClientAdapter(socket);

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
    registerMessageHandler(socket, commandEngine, {
      ...options,
      onStatusMessage: raw => statusAdapter?.publish(raw)
    });

    socket.ev.on('connection.update', update => {
      if (update.connection === 'open') {
        reconnectAttempts = 0;
        statusEngine.start(clientId, statusAdapter, {
          settingsFile: commandEngine.settingsFile,
          downloadMedia: downloadMediaMessage,
          onEvent: event => {
            options.onAutomationEvent?.(event);
            try { options.onUsageEvent?.({ metric: 'automation_events', increment: 1 }); } catch {}
          },
          onError: (error, context) => options.onAutomationError?.(error, context)
        });
      }
      if (update.connection !== 'close' || stopped) return;
      // Stop this socket's status-monitor timers immediately. A replacement
      // socket will create a fresh monitor and re-arm persisted reports.
      socket.nexabotStatusMonitor?.stop?.();
      statusEngine.stop(clientId);
      statusAdapter = null;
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
  createQuotedMediaDownloader,
  createWhatsAppClient,
  registerWhatsAppEvents,
  registerMessageHandler,
  startWhatsApp,
  requestPairingCode,
  normalizeBaileysIdentity,
  extractMessageText,
  createRetryMessageStore
};
