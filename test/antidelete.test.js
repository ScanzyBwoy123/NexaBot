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

test('antidelete activation is available to the registered deployer', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'nexabot-antidelete-command-'));
  const settingsFile = path.join(directory, 'settings.json');
  const ownerId = '233554279349';
  const deployerId = '233241234567';
  const engine = createNexaBot({ ownerId, deployerId, settingsFile });
  const replies = [];
  try {
    const enabled = await engine.handle({
      text: '.antidelete on', senderId: deployerId,
      reply: async message => replies.push(message)
    });
    assert.equal(enabled.ok, true);
    assert.deepEqual(readAntideleteSettings(settingsFile), { enabled: true });

    const disabled = await engine.handle({
      text: '.antidelete off', senderId: deployerId,
      reply: async message => replies.push(message)
    });
    assert.equal(disabled.ok, true);
    assert.deepEqual(readAntideleteSettings(settingsFile), { enabled: false });

    const unrelated = await engine.handle({
      text: '.antidelete on', senderId: '233501112222',
      reply: async message => replies.push(message)
    });
    assert.equal(unrelated.code, 'DEPLOYER_ONLY');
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
    deployerId: '233241234567',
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
      messages: [{ key: originalKey, pushName: 'Test Sender', message: { conversation: 'Original message text' } }]
    });
    events.emit('messages.update', [{
      key: originalKey,
      update: { message: { protocolMessage: { type: 0, key: originalKey } } }
    }]);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(sent.length, 1);
    assert.equal(sent[0].jid, '233241234567@s.whatsapp.net');
    assert.match(sent[0].payload.text, /Test Sender \(\+233241234567\)/);
    assert.match(sent[0].payload.text, /Test Sender \(\+233241234567\)/);
    assert.match(sent[0].payload.text, /Test Sender \(\+233241234567\)/);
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

test('antidelete forwards revoked messages when sender name is unavailable', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'nexabot-antidelete-no-name-'));
  const settingsFile = path.join(directory, 'settings.json');
  updateAntideleteSettings(settingsFile, { enabled: true });
  const events = new EventEmitter();
  const sent = [];
  const client = { ev: events, sendMessage: async (jid, payload) => { sent.push({ jid, payload }); } };
  const commandEngine = { deployerId: '233241234567', settingsFile, handle: async () => ({ handled: false }) };
  const originalKey = { remoteJid: '120363000000000000@g.us', participant: '233241234568@s.whatsapp.net', id: 'deleted-message-no-name', fromMe: false };
  try {
    registerMessageHandler(client, commandEngine);
    events.emit('messages.upsert', { type: 'notify', messages: [{ key: originalKey, message: { conversation: 'Do not forward without identity' } }] });
    events.emit('messages.update', [{ key: originalKey, update: { message: { protocolMessage: { type: 0, key: originalKey } } } }]);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(sent.length, 1);
    assert.equal(sent[0].jid, '233241234567@s.whatsapp.net');
    assert.match(sent[0].payload.text, /Unknown sender/);
    assert.match(sent[0].payload.text, /Do not forward without identity/);
  } finally { fs.rmSync(directory, { recursive: true, force: true }); }
});
