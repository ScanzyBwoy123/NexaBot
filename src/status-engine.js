'use strict';

const { EventEmitter } = require('node:events');
const { readStatusAutomationSettings } = require('./status-automation');
const { saveStatus } = require('./status-saver');

const AUTO_REACTION_EMOJIS = Object.freeze([
  '💕', '❤️', '💘', '😘', '😍', '🥰', '😂', '😍', '😇', '😅', '🫶', '👏', '🙏', '💋',
  '🐢', '🐍', '🕸️', '🦂', '🐎', '🌹', '🔥', '⭐️', '🌎', '🍏', '🍇', '🤸‍♀️', '✈️', '🧨'
]);

function createStatusClientAdapter(socket) {
  const client = new EventEmitter();

  client.publish = raw => {
    if (!raw?.key || raw.key.remoteJid !== 'status@broadcast' || !raw.message) return false;
    const key = raw.key;
    const participant = key.participant || key.participantPn || key.participantAlt || '';
    const message = {
      raw,
      key,
      from: 'status@broadcast',
      to: socket?.user?.id || '',
      author: participant,
      chatId: 'status@broadcast',
      fromMe: key.fromMe === true,
      isStatus: true,
      id: { id: key.id || '', _serialized: [Boolean(key.fromMe), key.remoteJid, key.id, participant].join('_') },
      view: async () => {
        if (typeof socket?.readMessages !== 'function') {
          throw new Error('WhatsApp status view receipt is unavailable.');
        }
        return socket.readMessages([key]);
      },
      react: async emoji => {
        if (!key.id || !participant) {
          throw new Error('Status reaction requires status ID and owner participant.');
        }
        const statusKey = {
          ...key,
          remoteJid: 'status@broadcast',
          participant: key.participant || participant,
          fromMe: false
        };
        return socket.sendMessage(
          'status@broadcast',
          { react: { text: String(emoji || '❤️'), key: statusKey } },
          { statusJidList: [participant] }
        );
      }
    };
    client.emit('message', message);
    client.emit('message_create', message);
    return true;
  };

  return client;
}

class StatusEngine {
  constructor() {
    this.workers = new Map();
  }

  normalizeId(id) {
    return String(id || '');
  }

  start(accountId, client, options = {}) {
    const id = this.normalizeId(accountId);
    if (!id || !client) throw new Error('Status worker requires an account and client.');
    this.stop(id);

    const worker = {
      id,
      client,
      settingsFile: options.settingsFile,
      onEvent: options.onEvent,
      onError: options.onError,
      downloadMedia: options.downloadMedia,
      running: true,
      processed: new Set(),
      lastEmoji: null,
      handler: null,
      startedAt: Date.now()
    };

    worker.handler = message => {
      if (!worker.running || message?.isStatus !== true || message?.fromMe) return;
      void this.process(worker, message).catch(error => {
        this.report(worker, error, 'process');
      });
    };

    client.on('message', worker.handler);
    client.on('message_create', worker.handler);
    this.workers.set(id, worker);
    console.info('[StatusEngine] Baileys status worker started:', {
      accountId: id,
      autoView: true,
      autoLike: true
    });
    return true;
  }

  emit(worker, event, details = {}) {
    try { worker.onEvent?.({ event, ...details }); } catch {}
  }

  report(worker, error, action) {
    this.emit(worker, 'action_failed', {
      action,
      errorName: error?.name || 'Error'
    });
    try { worker.onError?.(error, { action }); } catch {}
  }

  nextEmoji(worker) {
    const choices = AUTO_REACTION_EMOJIS.filter(emoji => emoji !== worker.lastEmoji);
    const emoji = choices[Math.floor(Math.random() * choices.length)] || AUTO_REACTION_EMOJIS[0];
    worker.lastEmoji = emoji;
    return emoji;
  }

  async process(worker, message) {
    const statusId = message?.key?.id;
    if (!statusId || worker.processed.has(statusId)) return false;
    worker.processed.add(statusId);
    if (worker.processed.size > 1000) {
      worker.processed.delete(worker.processed.values().next().value);
    }

    let settings;
    try {
      settings = readStatusAutomationSettings(worker.settingsFile);
    } catch (error) {
      this.report(worker, error, 'settings');
      return false;
    }

    const reaction = settings.autoLike || settings.autoReact
      ? this.nextEmoji(worker)
      : null;

    this.emit(worker, 'status_received', {
      autoViewEnabled: settings.autoView,
      reactionEnabled: Boolean(reaction),
      autoSaveEnabled: settings.autoSave
    });

    if (settings.autoSave) {
      try {
        const saved = await saveStatus(message.raw, {
          settingsFile: worker.settingsFile,
          downloadMedia: worker.downloadMedia
        });
        if (saved.saved) this.emit(worker, 'status_saved', { fileName: saved.fileName, mediaType: saved.type, bytes: saved.bytes });
        else if (saved.reason !== 'duplicate' && saved.reason !== 'unsupported') this.emit(worker, 'status_save_skipped', { reason: saved.reason });
      } catch (error) {
        this.report(worker, error, 'auto_save');
      }
    }

    if (settings.autoView) {
      try {
        if (typeof message.view !== 'function') {
          throw new Error('Status view adapter is unavailable.');
        }
        await message.view();
        this.emit(worker, 'action_succeeded', { action: 'view' });
      } catch (error) {
        this.report(worker, error, 'view');
      }
    }

    if (reaction) {
      try {
        if (typeof message.react !== 'function') {
          throw new Error('Status reaction adapter is unavailable.');
        }
        await message.react(reaction);
        this.emit(worker, 'action_succeeded', { action: 'reaction' });
      } catch (error) {
        this.report(worker, error, 'reaction');
      }
    }

    this.emit(worker, 'status_completed');
    return true;
  }

  stop(accountId) {
    const id = this.normalizeId(accountId);
    const worker = this.workers.get(id);
    if (!worker) return true;
    worker.running = false;
    worker.client.removeListener('message', worker.handler);
    worker.client.removeListener('message_create', worker.handler);
    worker.processed.clear();
    this.workers.delete(id);
    console.info('[StatusEngine] Baileys status worker stopped:', { accountId: id });
    return true;
  }

  isRunning(accountId) {
    return this.workers.get(this.normalizeId(accountId))?.running === true;
  }

  stopAll() {
    for (const id of [...this.workers.keys()]) this.stop(id);
  }
}

function createStatusEngine() {
  return new StatusEngine();
}

module.exports = { createStatusEngine, createStatusClientAdapter, StatusEngine };
