'use strict';

const fs = require('node:fs');
const path = require('node:path');

const DEFAULT_ANTIDELETE_SETTINGS = Object.freeze({ enabled: false });

function readAntideleteSettings(settingsFile) {
  if (!settingsFile) return { ...DEFAULT_ANTIDELETE_SETTINGS };
  try {
    const settings = JSON.parse(fs.readFileSync(settingsFile, 'utf8'));
    return { enabled: settings?.antidelete?.enabled === true };
  } catch (error) {
    if (error.code === 'ENOENT' || error instanceof SyntaxError) return { ...DEFAULT_ANTIDELETE_SETTINGS };
    throw error;
  }
}

function updateAntideleteSettings(settingsFile, patch) {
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
  const current = readAntideleteSettings(file);
  settings.antidelete = { ...current, ...patch, enabled: patch.enabled === true };
  const temporary = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(temporary, JSON.stringify(settings, null, 2), { mode: 0o600 });
  fs.renameSync(temporary, file);
  return settings.antidelete;
}

module.exports = {
  DEFAULT_ANTIDELETE_SETTINGS,
  readAntideleteSettings,
  updateAntideleteSettings
};
