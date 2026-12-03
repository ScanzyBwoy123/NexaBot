'use strict';

const fs = require('node:fs');
const path = require('node:path');

const DEFAULT_ABUSE_SETTINGS = Object.freeze({ enabled: false });
const ABUSE_WINDOW_MS = 10 * 60 * 1000;
const REPEAT_WINDOW_MS = 60 * 1000;
const MAX_TRACKED_SENDERS = 2000;
const MAX_TRACKED_MESSAGES = 3000;
const ABUSIVE_TERMS = [
  'fuck', 'fucking', 'motherfucker', 'shit', 'bitch', 'asshole',
  'bastard', 'dickhead', 'cunt', 'whore', 'slut'
];

function readAbuseSettings(settingsFile) {
  if (!settingsFile) return { ...DEFAULT_ABUSE_SETTINGS };
  try {
    const settings = JSON.parse(fs.readFileSync(settingsFile, 'utf8'));
    return { enabled: settings?.abuse?.enabled === true };
  } catch (error) {
    if (error.code === 'ENOENT' || error instanceof SyntaxError) return { ...DEFAULT_ABUSE_SETTINGS };
    throw error;
  }
}

function updateAbuseSettings(settingsFile, patch) {
  if (!settingsFile) throw new Error('Persistent account settings are unavailable.');
  const file = path.resolve(settingsFile);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  let settings = {};
  try {
    settings = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!settings || typeof settings !== 'object' || Array.isArray(settings)) settings = {};
  } catch (error) {
    if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error;
  }
  const updated = { ...readAbuseSettings(file), ...patch };
  settings.abuse = { enabled: updated.enabled === true };
  const temporary = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(temporary, JSON.stringify(settings, null, 2), { mode: 0o600 });
  fs.renameSync(temporary, file);
  return settings.abuse;
}

function classifyAbusiveMessage(value) {
  if (typeof value !== 'string') return null;
  const text = value.trim();
  if (!text || text.length > 5000) return null;
  const normalized = text.toLowerCase();
  const abusiveTerm = ABUSIVE_TERMS.find(term =>
    new RegExp(`(^|[^a-z])${term.replace(/[.*+?^${}()|[\\]\\\\]/g, '\\\\$&')}([^a-z]|$)`, 'i').test(normalized)
  );
  if (abusiveTerm) return { type: 'abusive_language', matchedTerm: abusiveTerm };
  const links = normalized.match(/https?:\\/\\/|www\\./g) || [];
  if (links.length >= 3) return { type: 'spam_links', matchedTerm: null };
  return null;
}

function createAbuseTracker(options = {}) {
  const now = typeof options.now === 'function' ? options.now : Date.now;
  const strikes = new Map();
  const repeats = new Map();

  function trim(map, limit) {
    while (map.size > limit) map.delete(map.keys().next().value);
  }

  function record({ chatId, senderId, text, classification }) {
    const timestamp = now();
    const senderKey = `${chatId}:${senderId}`;
    let reason = classification || classifyAbusiveMessage(text);
    if (!reason) {
      const fingerprint = `${chatId}:${senderId}:${String(text).trim().toLowerCase()}`;
      const previous = repeats.get(fingerprint);
      if (previous && timestamp - previous.lastAt <= REPEAT_WINDOW_MS) {
        previous.count += 1;
        previous.lastAt = timestamp;
        if (previous.count >= 3) reason = { type: 'repeated_spam', matchedTerm: null };
      } else {
        repeats.set(fingerprint, { count: 1, lastAt: timestamp });
      }
      trim(repeats, MAX_TRACKED_MESSAGES);
    }
    if (!reason) return null;

    const previous = strikes.get(senderKey);
    const entry = previous && timestamp - previous.firstAt <= ABUSE_WINDOW_MS
      ? previous
      : { count: 0, firstAt: timestamp };
    entry.count += 1;
    entry.lastAt = timestamp;
    entry.type = reason.type;
    strikes.set(senderKey, entry);
    trim(strikes, MAX_TRACKED_SENDERS);
    return { ...reason, offenceCount: entry.count, remove: entry.count >= 3 };
  }

  return { record, clear: () => { strikes.clear(); repeats.clear(); } };
}

module.exports = {
  DEFAULT_ABUSE_SETTINGS,
  ABUSE_WINDOW_MS,
  readAbuseSettings,
  updateAbuseSettings,
  classifyAbusiveMessage,
  createAbuseTracker
};
