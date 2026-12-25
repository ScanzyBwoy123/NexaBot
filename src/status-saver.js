'use strict';

const fs = require('node:fs');
const path = require('node:path');

const MAX_STATUS_BYTES = 32 * 1024 * 1024;
const MAX_SAVED_STATUSES = 500;
const MEDIA_TYPES = ['imageMessage', 'videoMessage'];

function statusDirectory(settingsFile) {
  if (!settingsFile) throw new Error('Persistent account storage is unavailable.');
  return path.join(path.dirname(path.resolve(settingsFile)), 'status-saver');
}

function unwrap(content) {
  let current = content;
  for (let depth = 0; depth < 6 && current; depth++) {
    const next = current.ephemeralMessage?.message ||
      current.viewOnceMessage?.message ||
      current.viewOnceMessageV2?.message ||
      current.documentWithCaptionMessage?.message;
    if (!next) break;
    current = next;
  }
  return current || {};
}

function safePart(value) {
  return String(value || 'unknown').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 48) || 'unknown';
}

async function saveStatus(raw, options = {}) {
  const content = unwrap(raw?.message);
  const type = MEDIA_TYPES.find(name => content[name]);
  if (!type) return { skipped: true, reason: 'unsupported' };
  if (content[type]?.viewOnce === true) return { skipped: true, reason: 'view_once' };
  if (typeof options.downloadMedia !== 'function') return { skipped: true, reason: 'downloader_unavailable' };

  const directory = statusDirectory(options.settingsFile);
  await fs.promises.mkdir(directory, { recursive: true, mode: 0o700 });
  const key = raw.key || {};
  const id = safePart(key.id);
  const senderId = key.participant || key.participantPn || key.participantAlt || 'unknown';
  const sender = safePart(String(senderId).split('@')[0].split(':')[0]);
  const timestamp = Number(raw.messageTimestamp) > 0
    ? Number(raw.messageTimestamp) * 1000
    : Date.now();
  const extension = type === 'imageMessage' ? 'jpg' : 'mp4';
  const fileName = `${new Date(timestamp).toISOString().replace(/[:.]/g, '-')}_${sender}_${id}.${extension}`;
  const filePath = path.join(directory, fileName);
  try {
    await fs.promises.access(filePath);
    return { skipped: true, reason: 'duplicate', fileName };
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }

  const existing = (await fs.promises.readdir(directory, { withFileTypes: true }))
    .filter(entry => entry.isFile() && /\.(?:jpg|mp4)$/i.test(entry.name));
  if (existing.length >= MAX_SAVED_STATUSES) {
    const ordered = await Promise.all(existing.map(async entry => {
      const target = path.join(directory, entry.name);
      const stats = await fs.promises.stat(target);
      return { target, modified: stats.mtimeMs };
    }));
    ordered.sort((left, right) => left.modified - right.modified);
    for (const entry of ordered.slice(0, existing.length - MAX_SAVED_STATUSES + 1)) {
      await fs.promises.unlink(entry.target);
    }
  }

  const buffer = await options.downloadMedia(raw, 'buffer', {});
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) throw new Error('WhatsApp returned empty status media.');
  if (buffer.length > MAX_STATUS_BYTES) return { skipped: true, reason: 'too_large' };
  await fs.promises.writeFile(filePath, buffer, { flag: 'wx', mode: 0o600 });
  return { saved: true, fileName, type: type === 'imageMessage' ? 'photo' : 'video', bytes: buffer.length };
}

async function listSavedStatuses(settingsFile, limit = 15) {
  const directory = statusDirectory(settingsFile);
  let entries;
  try { entries = await fs.promises.readdir(directory, { withFileTypes: true }); }
  catch (error) { if (error.code === 'ENOENT') return []; throw error; }
  const files = [];
  for (const entry of entries) {
    if (!entry.isFile() || !/\.(?:jpg|mp4)$/i.test(entry.name)) continue;
    const filePath = path.join(directory, entry.name);
    const stats = await fs.promises.stat(filePath);
    files.push({ name: entry.name, size: stats.size, savedAt: stats.mtimeMs });
  }
  return files.sort((a, b) => b.savedAt - a.savedAt).slice(0, limit);
}

async function clearSavedStatuses(settingsFile) {
  const directory = statusDirectory(settingsFile);
  let entries;
  try { entries = await fs.promises.readdir(directory, { withFileTypes: true }); }
  catch (error) { if (error.code === 'ENOENT') return 0; throw error; }
  let removed = 0;
  for (const entry of entries) {
    if (!entry.isFile() || !/\.(?:jpg|mp4)$/i.test(entry.name)) continue;
    await fs.promises.unlink(path.join(directory, entry.name));
    removed++;
  }
  return removed;
}

module.exports = { statusDirectory, saveStatus, listSavedStatuses, clearSavedStatuses, MAX_SAVED_STATUSES };
