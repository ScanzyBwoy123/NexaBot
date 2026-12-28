'use strict';

const fs = require('node:fs');
const path = require('node:path');

const STATUS_LIFETIME_MS = 24 * 60 * 60 * 1000;
const REPORT_EARLY_MS = 5 * 60 * 1000;
const MAX_TRACKED_STATUSES = 50;

function readSettings(settingsFile) {
  if (!settingsFile) return {};
  try {
    const value = JSON.parse(fs.readFileSync(settingsFile, 'utf8'));
    return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  } catch (error) {
    if (error.code === 'ENOENT' || error instanceof SyntaxError) return {};
    throw error;
  }
}

function writeSettings(settingsFile, settings) {
  if (!settingsFile) throw new Error('Persistent account settings are unavailable.');
  const file = path.resolve(settingsFile);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temporary = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(temporary, JSON.stringify(settings, null, 2), { mode: 0o600 });
  fs.renameSync(temporary, file);
}

function isStatusMonitorEnabled() {
  // Status Monitor is intentionally disabled to prevent unwanted inbox reports.
  return false;
}

function updateStatusMonitorEnabled(settingsFile) {
  const settings = readSettings(settingsFile);
  settings.statusMonitorEnabled = false;
  writeSettings(settingsFile, settings);
  return false;
}

function createStatusMonitor(options = {}) {
  const { settingsFile, client } = options;
  const timers = new Map();
  const records = new Map();
  const now = options.now || Date.now;
  const schedule = options.setTimeout || setTimeout;
  const cancel = options.clearTimeout || clearTimeout;
  let closed = false;

  function persist() {
    if (!settingsFile) return;
    const settings = readSettings(settingsFile);
    settings.statusMonitorRecords = [...records.values()].slice(-MAX_TRACKED_STATUSES);
    writeSettings(settingsFile, settings);
  }

  function ownerJid() {
    const configured = String(options.ownerId || '').replace(/\D/g, '');
    if (/^[1-9]\d{7,14}$/.test(configured)) return `${configured}@s.whatsapp.net`;
    const connected = String(client?.user?.id || client?.user?.jid || '');
    const phone = connected.match(/([1-9]\d{7,14})(?::\d+)?@s\.whatsapp\.net/i)?.[1];
    return phone ? `${phone}@s.whatsapp.net` : '';
  }

  function retryReport(id, reason) {
    // Do not reschedule failed reports indefinitely; one failed delivery must not
    // create a permanent 60-second background retry loop.
    console.warn('[WhatsApp] Status report stopped after delivery failure:', {
      statusId: id,
      reason
    });
    clearTimer(id);
  }
  function clearTimer(id) {
    const timer = timers.get(id);
    if (timer) cancel(timer);
    timers.delete(id);
  }

  function scheduleReport(record) {
    clearTimer(record.id);
    if (record.reportSent || closed) return;
    const delay = Math.max(0, record.createdAt + STATUS_LIFETIME_MS - REPORT_EARLY_MS - now());
    const timer = schedule(() => { void sendReport(record.id); }, delay);
    timer?.unref?.();
    timers.set(record.id, timer);
  }

  async function sendReport(id) {
    const record = records.get(id);
    if (!record || record.reportSent || closed) return;
    const destination = ownerJid();
    if (!destination) {
      retryReport(id, 'No valid owner WhatsApp number is configured or available on the connected socket.');
      return;
    }
    if (typeof client?.sendMessage !== 'function') {
      retryReport(id, 'WhatsApp sendMessage is unavailable.');
      return;
    }
    const viewers = Object.values(record.viewers);
    const lines = viewers.length
      ? await Promise.all(viewers.map(async (viewer, index) => {
          let details = {};
          try { details = await options.resolveViewer?.(viewer.jid) || {}; } catch {}
          const number = String(details.number || viewer.jid).match(/([1-9]\d{7,14})/)?.[1] || '';
          const name = details.name || viewer.name || 'Unknown viewer';
          return `${index + 1}. ${name}${number ? ` — +${number}` : ''}`;
        }))
      : ['No viewer receipts were recorded.'];
    const postedAt = new Date(record.createdAt).toISOString().replace('T', ' ').slice(0, 16) + ' UTC';
    const text = [
      '📊 *NexaBot Status Monitor*',
      '━━━━━━━━━━━━━━━━━━',
      `📝 Status: ${record.caption || 'Photo/video status'}`,
      `🕒 Posted: ${postedAt}`,
      `👁️ Recorded views: ${viewers.length}`,
      '',
      ...lines,
      '',
      'Note: WhatsApp read-receipt privacy settings can hide some viewers.'
    ].join('\n');
    try {
      await client.sendMessage(destination, { text });
      record.reportSent = true;
      record.reportSentAt = now();
      persist();
      clearTimer(id);
      console.info('[WhatsApp] Status viewer report sent:', { statusId: id, viewerCount: viewers.length });
    } catch (error) {
      console.warn('[WhatsApp] Status viewer report could not be sent:', {
        statusId: id,
        message: error?.message || 'Unknown delivery error'
      });
      retryReport(id, error?.message || 'Unknown delivery error');
    }
  }

  function recordStatus(message) {
    if (!isStatusMonitorEnabled(settingsFile)) return false;
    const key = message?.key;
    if (key?.remoteJid !== 'status@broadcast' || !key.fromMe || !key.id) return false;
    const content = message.message || {};
    const media = content.imageMessage || content.videoMessage || content.extendedTextMessage;
    const caption = content.conversation || media?.caption || media?.text || '';
    const createdAt = Number(message.messageTimestamp) > 0
      ? Number(message.messageTimestamp) * 1000
      : now();
    const existing = records.get(key.id);
    const record = existing || {
      id: key.id,
      createdAt,
      caption: '',
      viewers: {},
      reportSent: false
    };
    record.createdAt = createdAt;
    record.caption = String(caption).replace(/\s+/g, ' ').slice(0, 120) || record.caption;
    records.set(key.id, record);
    persist();
    scheduleReport(record);
    console.info('[WhatsApp] Own status registered for viewer monitoring:', {
      statusId: record.id,
      postedAt: record.createdAt,
      viewerCount: Object.keys(record.viewers).length
    });
    return true;
  }

  async function recordReceipt(update) {
    if (!isStatusMonitorEnabled(settingsFile)) return false;
    const key = update?.key;
    const receipt = update?.receipt;
    const viewerJid = receipt?.userJid;
    if (key?.remoteJid !== 'status@broadcast' || !key.id ||
        typeof viewerJid !== 'string' || !receipt?.readTimestamp) return false;
    let record = records.get(key.id);
    if (!record) {
      record = { id: key.id, createdAt: now(), caption: '', viewers: {}, reportSent: false };
      records.set(key.id, record);
    }
    if (record.reportSent || record.viewers[viewerJid]) return false;
    record.viewers[viewerJid] = { jid: viewerJid, readAt: Number(receipt.readTimestamp) * 1000 };
    persist();
    scheduleReport(record);
    console.info('[WhatsApp] Status viewer receipt recorded:', {
      statusId: record.id,
      viewerCount: Object.keys(record.viewers).length
    });
    return true;
  }

  function start() {
    if (!isStatusMonitorEnabled(settingsFile)) return;
    const settings = readSettings(settingsFile);
    for (const item of Array.isArray(settings.statusMonitorRecords) ? settings.statusMonitorRecords : []) {
      if (!item || typeof item.id !== 'string' || !Number.isFinite(item.createdAt)) continue;
      item.viewers = item.viewers && typeof item.viewers === 'object' ? item.viewers : {};
      records.set(item.id, item);
      if (!item.reportSent) scheduleReport(item);
    }
  }

  function stop() {
    closed = true;
    for (const id of timers.keys()) clearTimer(id);
  }

  start();
  return { recordStatus, recordReceipt, sendReport, stop };
}

module.exports = {
  STATUS_LIFETIME_MS,
  isStatusMonitorEnabled,
  updateStatusMonitorEnabled,
  createStatusMonitor
};
