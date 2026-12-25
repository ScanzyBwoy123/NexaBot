'use strict';

const fs = require('node:fs');
const path = require('node:path');

const DEFAULT_STATUS_AUTOMATION = Object.freeze({
  autoView: true,
  autoLike: true,
  autoSave: false,
  autoLikeEmoji: '❤️',
  autoReact: true,
  autoReactEmoji: '🔥'
});

const AUTO_LIKE_EMOJIS = Object.freeze(['💕', '❤️', '💘', '😘', '😍', '🥰', '😂', '😍', '😇', '😅', '🫶', '👏', '🙏', '💋', '🐢', '🐍', '🕸️', '🦂', '🐎', '🌹', '🔥', '⭐️', '🌎', '🍏', '🍇', '🤸‍♀️', '✈️', '🧨']);

function chooseAutoLikeEmoji(random = Math.random) {
  const index = Math.floor(random() * AUTO_LIKE_EMOJIS.length);
  return AUTO_LIKE_EMOJIS[Math.min(AUTO_LIKE_EMOJIS.length - 1, Math.max(0, index))];
}

function readStatusAutomationSettings(settingsFile) {
  if (!settingsFile) return { ...DEFAULT_STATUS_AUTOMATION };
  try {
    const settings = JSON.parse(fs.readFileSync(settingsFile, 'utf8'));
    const saved = settings?.statusAutomation;
    if (!saved || typeof saved !== 'object' || Array.isArray(saved)) {
      return { ...DEFAULT_STATUS_AUTOMATION };
    }
    return {
      autoView: typeof saved?.autoView === 'boolean' ? saved.autoView : DEFAULT_STATUS_AUTOMATION.autoView,
      autoLike: typeof saved?.autoLike === 'boolean' ? saved.autoLike : DEFAULT_STATUS_AUTOMATION.autoLike,
      autoSave: typeof saved?.autoSave === 'boolean' ? saved.autoSave : DEFAULT_STATUS_AUTOMATION.autoSave,
      autoLikeEmoji: validReactionEmoji(saved?.autoLikeEmoji) ? saved.autoLikeEmoji : DEFAULT_STATUS_AUTOMATION.autoLikeEmoji,
      autoReact: typeof saved?.autoReact === 'boolean' ? saved.autoReact : DEFAULT_STATUS_AUTOMATION.autoReact,
      autoReactEmoji: validReactionEmoji(saved?.autoReactEmoji) ? saved.autoReactEmoji : DEFAULT_STATUS_AUTOMATION.autoReactEmoji
    };
  } catch (error) {
    if (error.code === 'ENOENT' || error instanceof SyntaxError) return { ...DEFAULT_STATUS_AUTOMATION };
    throw error;
  }
}

function validReactionEmoji(value) {
  return typeof value === 'string' &&
    value.length > 0 &&
    value.length <= 16 &&
    !/\s/u.test(value) &&
    /[\p{Extended_Pictographic}\p{Emoji_Presentation}]/u.test(value);
}

function updateStatusAutomationSettings(settingsFile, patch) {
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
  const current = readStatusAutomationSettings(file);
  settings.statusAutomation = { ...current, ...patch };
  const temporary = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(temporary, JSON.stringify(settings, null, 2), { mode: 0o600 });
  fs.renameSync(temporary, file);
  return settings.statusAutomation;
}

module.exports = {
  DEFAULT_STATUS_AUTOMATION,
  readStatusAutomationSettings,
  updateStatusAutomationSettings,
  validReactionEmoji,
  AUTO_LIKE_EMOJIS,
  chooseAutoLikeEmoji
};
