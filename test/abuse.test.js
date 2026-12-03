'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { createNexaBot } = require('../src');
const {
  readAbuseSettings,
  updateAbuseSettings,
  classifyAbusiveMessage,
  createAbuseTracker
} = require('../src/abuse');
const { registerMessageHandler } = require('../src/whatsapp');

function temporarySettings() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'nexabot-abuse-'));
  return {
    file: path.join(directory, 'settings.json'),
    cleanup: () => fs.rmSync(directory, { recursive: true, force: true })
  };
}

async function runCommand(engine, text, senderId) {
  const replies = [];
  const result = await engine.handle({
    text,
    senderId,
    reply: async message => replies.push(message)
  });
  return { result, replies };
}

test('abuse moderation is disabled by default and preserves unrelated settings', () => {
  const temp = temporarySettings();
  try {
    assert.deepEqual(readAbuseSettings(temp.file), { enabled: false });
    fs.writeFileSync(temp.file, JSON.stringify({ prefix: '!', statusAutomation: { autoLike: true } }));
    updateAbuseSettings(temp.file, { enabled: true });
    const saved = JSON.parse(fs.readFileSync(temp.file, 'utf8'));
    assert.equal(saved.abuse.enabled, true);
    assert.equal(saved.prefix, '!');
    assert.equal(saved.statusAutomation.autoLike, true);
    updateAbuseSettings(temp.file, { enabled: false });
    assert.deepEqual(readAbuseSettings(temp.file), { enabled: false });
  } finally {
    temp.cleanup();
  }
});

test('abuse command is owner-only and toggles persisted settings', async () => {
  const temp = temporarySettings();
  const ownerId = '233554279349';
  const developerId = '233998877665';
  const deployerId = '233241234567';
  const engine = createNexaBot({ ownerId, deployerId, developerIds: [developerId], settingsFile: temp.file });
  try {
    const developerDenied = await runCommand(engine, '.abuse on', developerId);
    assert.equal(developerDenied.result.code, 'OWNER_ONLY');
    assert.equal(readAbuseSettings(temp.file).enabled, false);

    const deployerDenied = await runCommand(engine, '.abuse on', deployerId);
    assert.equal(deployerDenied.result.code, 'OWNER_ONLY');
    assert.equal(readAbuseSettings(temp.file).enabled, false);

    const enabled = await runCommand(engine, '.abuse on', ownerId);
    assert.equal(enabled.result.ok, true);
    assert.match(enabled.replies[0], /now ON/);
    assert.equal(readAbuseSettings(temp.file).enabled, true);

    await runCommand(engine, '.abuse off', ownerId);
    assert.equal(readAbuseSettings(temp.file).enabled, false);
  } finally {
    temp.cleanup();
  }
});

test('abuse detector identifies explicit abusive terms and repeated link spam', () => {
  assert.equal(classifyAbusiveMessage('That was a thoughtful message.'), null);
  assert.equal(classifyAbusiveMessage('fuck you')?.type, 'abusive_language');
  assert.equal(classifyAbusiveMessage('visit https://a.test https://b.test www.c.test')?.type, 'spam_links');
});

test('abuse tracker escalates a third offence within the strike window', () => {
  let now = 1000;
  const tracker = createAbuseTracker({ now: () => now });
  assert.equal(tracker.record({ chatId: 'group@g.us', senderId: '111@c.us', text: 'fuck you' }).offenceCount, 1);
  now += 1000;
  assert.equal(tracker.record({ chatId: 'group@g.us', senderId: '111@c.us', text: 'shit' }).offenceCount, 2);
  now += 1000;
  const third = tracker.record({ chatId: 'group@g.us', senderId: '111@c.us', text: 'bitch' });
  assert.equal(third.offenceCount, 3);
  assert.equal(third.remove, true);
});

test('enabled abuse moderation warns, reports, and removes repeat group offenders when bot is admin', async () => {
  const temp = temporarySettings();
  const ownerId = '233554279349';
  const engine = createNexaBot({ ownerId, deployerId: '233241234567', developerIds: [], settingsFile: temp.file });
  await runCommand(engine, '.abuse on', ownerId);
  const ev = new EventEmitter();
  const sent = [];
  const removals = [];
  const client = {
    ev,
    user: { id: '233000000000@s.whatsapp.net' },
    sendMessage: async (jid, payload) => { sent.push({ jid, payload }); },
    groupMetadata: async () => ({
      participants: [
        { id: '233111111111@s.whatsapp.net' },
        { id: '233000000000@s.whatsapp.net', admin: 'admin' }
      ]
    }),
    groupParticipantsUpdate: async (...args) => { removals.push(args); }
  };
  try {
    registerMessageHandler(client, engine);
    for (let i = 1; i <= 3; i++) {
      ev.emit('messages.upsert', {
        type: 'notify',
        messages: [{
          key: {
            remoteJid: '120363000000000000@g.us',
            participant: '233111111111@s.whatsapp.net',
            fromMe: false,
            id: `abuse-${i}`
          },
          message: { conversation: ['fuck you', 'shit', 'bitch'][i - 1] }
        }]
      });
      await new Promise(resolve => setImmediate(resolve));
    }

    assert.equal(removals.length, 1);
    assert.equal(removals[0][0], '120363000000000000@g.us');
    assert.deepEqual(removals[0][1], ['233111111111@s.whatsapp.net']);
    assert.equal(removals[0][2], 'remove');
    const ownerAlert = sent.find(item =>
      item.jid === '233554279349@s.whatsapp.net' &&
      /NexaBot Abuse Alert/.test(item.payload.text)
    );
    assert.ok(ownerAlert, 'Owner should receive an abuse alert');
    assert.match(ownerAlert.payload.text, /\\n/);
    assert.doesNotMatch(ownerAlert.payload.text, /\\\\n/);
    assert.ok(sent.some(item => item.jid === '120363000000000000@g.us' && /moderation warning/.test(item.payload.text)));
  } finally {
    temp.cleanup();
  }
});

test('abuse moderation does not warn group administrators', async () => {
  const temp = temporarySettings();
  updateAbuseSettings(temp.file, { enabled: true });
  const ev = new EventEmitter();
  const sent = [];
  const client = {
    ev,
    sendMessage: async (...args) => sent.push(args),
    groupMetadata: async () => ({
      participants: [{ id: '233111111111@s.whatsapp.net', admin: 'admin' }]
    })
  };
  const engine = createNexaBot({ ownerId: '233554279349', deployerId: '233241234567', developerIds: [], settingsFile: temp.file });
  try {
    registerMessageHandler(client, engine);
    ev.emit('messages.upsert', {
      type: 'notify',
      messages: [{
        key: { remoteJid: '120363000000000000@g.us', participant: '233111111111@s.whatsapp.net', fromMe: false, id: 'admin-abuse' },
        message: { conversation: 'fuck you' }
      }]
    });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(sent.length, 0);
  } finally {
    temp.cleanup();
  }
});

test('private-chat abuse is warned and reported but never triggers group removal', async () => {
  const temp = temporarySettings();
  updateAbuseSettings(temp.file, { enabled: true });
  const ev = new EventEmitter();
  const sent = [];
  const removals = [];
  const client = {
    ev,
    sendMessage: async (jid, payload) => sent.push({ jid, payload }),
    groupParticipantsUpdate: async (...args) => removals.push(args)
  };
  const engine = createNexaBot({ ownerId: '233554279349', deployerId: '233241234567', developerIds: [], settingsFile: temp.file });
  try {
    registerMessageHandler(client, engine);
    ev.emit('messages.upsert', {
      type: 'notify',
      messages: [{
        key: { remoteJid: '233111111111@s.whatsapp.net', fromMe: false, id: 'private-abuse' },
        message: { conversation: 'fuck you' }
      }]
    });
    await new Promise(resolve => setImmediate(resolve));
    assert.ok(sent.some(item => item.jid === '233111111111@s.whatsapp.net' && /moderation warning/.test(item.payload.text)));
    assert.ok(sent.some(item => item.jid === '233554279349@s.whatsapp.net' && /NexaBot Abuse Alert/.test(item.payload.text)));
    assert.equal(removals.length, 0);
  } finally {
    temp.cleanup();
  }
});
