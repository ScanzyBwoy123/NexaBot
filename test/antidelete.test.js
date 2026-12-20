'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { readAntideleteSettings, updateAntideleteSettings } = require('../src/antidelete');
const { createNexaBot } = require('../src');
const { EventEmitter } = require('node:events');
const { registerMessageHandler } = require('../src/whatsapp');

test('antidelete is enabled by default and persists activation', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'nexabot-antidelete-'));
  const settingsFile = path.join(directory, 'settings.json');
  try {
    assert.deepEqual(readAntideleteSettings(settingsFile), { enabled: true });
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

test('enabled antidelete forwards a cached deleted text message privately to the owner', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'nexabot-antidelete-event-'));
  const settingsFile = path.join(directory, 'settings.json');
  updateAntideleteSettings(settingsFile, { enabled: true });
  const events = new EventEmitter();
  const sent = [];
  const client = {
    ev: events,
    user: { id: '233000000000@s.whatsapp.net' },
    sendMessage: async (jid, payload) => { sent.push({ jid, payload }); },
    groupMetadata: async () => ({ subject: 'Test Group' })
  };
  const commandEngine = {
    ownerId: '233554279349',
    settingsFile,
    handle: async () => ({ handled: false })
  };
  const originalKey = {
    remoteJid: '120363000000000000@g.us',
    participant: '233241234567@s.whatsapp.net',
    id: 'deleted-message-1',
    fromMe: false
  };
  try {
    registerMessageHandler(client, commandEngine);
    events.emit('messages.upsert', {
      type: 'notify',
      messages: [{ key: originalKey, message: { conversation: 'Original message text' } }]
    });
    events.emit('messages.update', [{
      key: originalKey,
      update: { message: { protocolMessage: { type: 0, key: originalKey } } }
    }]);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(sent.length, 1);
    assert.equal(sent[0].jid, '233554279349@s.whatsapp.net');
    assert.match(sent[0].payload.text, /Original message text/);
    assert.match(sent[0].payload.text, /Test Group/);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('disabled antidelete does not retain or forward deleted messages', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'nexabot-antidelete-off-'));
  const settingsFile = path.join(directory, 'settings.json');
  updateAntideleteSettings(settingsFile, { enabled: false });
  const events = new EventEmitter();
  const sent = [];
  const client = {
    ev: events,
    user: { id: '233000000000@s.whatsapp.net' },
    sendMessage: async (jid, payload) => { sent.push({ jid, payload }); }
  };
  const commandEngine = {
    ownerId: '233554279349',
    settingsFile,
    handle: async () => ({ handled: false })
  };
  const originalKey = {
    remoteJid: '233241234567@s.whatsapp.net',
    id: 'deleted-message-2',
    fromMe: false
  };
  try {
    registerMessageHandler(client, commandEngine);
    events.emit('messages.upsert', {
      type: 'notify',
      messages: [{ key: originalKey, message: { conversation: 'Should not be retained' } }]
    });
    events.emit('messages.update', [{
      key: originalKey,
      update: { message: { protocolMessage: { type: 0, key: originalKey } } }
    }]);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(sent.length, 0);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
