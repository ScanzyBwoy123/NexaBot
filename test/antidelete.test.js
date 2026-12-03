'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { readAntideleteSettings, updateAntideleteSettings } = require('../src/antidelete');
const { createNexaBot } = require('../src');

test('antidelete is disabled by default and persists activation', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'nexabot-antidelete-'));
  const settingsFile = path.join(directory, 'settings.json');
  try {
    assert.deepEqual(readAntideleteSettings(settingsFile), { enabled: false });
    updateAntideleteSettings(settingsFile, { enabled: true });
    assert.deepEqual(readAntideleteSettings(settingsFile), { enabled: true });
    updateAntideleteSettings(settingsFile, { enabled: false });
    assert.deepEqual(readAntideleteSettings(settingsFile), { enabled: false });
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('antidelete activation is restricted to the configured owner', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'nexabot-antidelete-command-'));
  const settingsFile = path.join(directory, 'settings.json');
  const ownerId = '233554279349';
  const deployerId = '233241234567';
  const engine = createNexaBot({ ownerId, deployerId, settingsFile });
  const replies = [];
  try {
    const denied = await engine.handle({
      text: '.antidelete on', senderId: deployerId,
      reply: async message => replies.push(message)
    });
    assert.equal(denied.code, 'OWNER_ONLY');
    assert.deepEqual(readAntideleteSettings(settingsFile), { enabled: false });

    const enabled = await engine.handle({
      text: '.antidelete on', senderId: ownerId,
      reply: async message => replies.push(message)
    });
    assert.equal(enabled.ok, true);
    assert.deepEqual(readAntideleteSettings(settingsFile), { enabled: true });

    await engine.handle({
      text: '.antidelete off', senderId: ownerId,
      reply: async message => replies.push(message)
    });
    assert.deepEqual(readAntideleteSettings(settingsFile), { enabled: false });
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
