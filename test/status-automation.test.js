'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { createNexaBot } = require('../src');
const { registerMessageHandler } = require('../src/whatsapp');
const { readStatusAutomationSettings, AUTO_LIKE_EMOJIS, chooseAutoLikeEmoji } = require('../src/status-automation');

function temporarySettingsFile() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'nexabot-status-'));
  return {
    file: path.join(directory, 'settings.json'),
    cleanup: () => fs.rmSync(directory, { recursive: true, force: true })
  };
}

async function runCommand(engine, text, senderId = '233240000888') {
  let response;
  await engine.handle({ text, senderId, reply: async value => { response = value; } });
  return response;
}

test('status automation defaults start automatically and keep separate emoji defaults', () => {
  const settings = readStatusAutomationSettings(null);
  assert.deepEqual(settings, {
    autoView: true,
    autoLike: true,
    autoLikeEmoji: '❤️',
    autoReact: true,
    autoReactEmoji: '🔥'
  });
});

test('status automation commands persist independent toggles and emoji values', async () => {
  const temp = temporarySettingsFile();
  try {
    const engine = createNexaBot({
      developerIds: [],
      deployerId: '233240000888',
      settingsFile: temp.file
    });

    await runCommand(engine, '.autolike on 💚');
    await runCommand(engine, '.autoreact on 🔥');
    await runCommand(engine, '.autoview on');

    assert.deepEqual(readStatusAutomationSettings(temp.file), {
      autoView: true,
      autoLike: true,
      autoLikeEmoji: '💚',
      autoReact: true,
      autoReactEmoji: '🔥'
    });

    await runCommand(engine, '.autolike off');
    const saved = readStatusAutomationSettings(temp.file);
    assert.equal(saved.autoLike, false);
    assert.equal(saved.autoReact, true);
    assert.equal(saved.autoView, true);
    assert.equal(saved.autoReactEmoji, '🔥');
  } finally {
    temp.cleanup();
  }
});

test('status automations send a real view receipt and one dynamic like reaction', async () => {
  const temp = temporarySettingsFile();
  const event = new EventEmitter();
  const read = [];
  const sent = [];
  try {
    const engine = createNexaBot({
      developerIds: [],
      deployerId: '233240000888',
      settingsFile: temp.file
    });
    await runCommand(engine, '.autolike on ❤️');
    await runCommand(engine, '.autoreact on 🔥');
    await runCommand(engine, '.autoview on');

    const client = {
      ev: event,
      user: { id: '233240000888@s.whatsapp.net' },
      readMessages: async keys => read.push(...keys),
      sendMessage: async (...args) => sent.push(args)
    };
    registerMessageHandler(client, engine);

    const status = {
      key: {
        remoteJid: 'status@broadcast',
        participant: '233241234567@s.whatsapp.net',
        participantPn: '233241234567:7@s.whatsapp.net',
        fromMe: false,
        id: 'status-001'
      },
      message: { conversation: 'status content' }
    };

    event.emit('messages.upsert', { type: 'notify', messages: [status] });
    event.emit('messages.upsert', { type: 'notify', messages: [status] });
    await new Promise(resolve => setImmediate(resolve));

    assert.equal(read.length, 1, 'auto-view must send one read receipt');
    assert.equal(read[0], status.key);
    assert.equal(sent.length, 1);
    assert.ok(AUTO_LIKE_EMOJIS.includes(sent[0][1].react.text));
    assert.equal(sent[0][0], 'status@broadcast');
    assert.deepEqual(sent[0][1], {
      react: { text: sent[0][1].react.text, key: status.key }
    });
    assert.deepEqual(sent[0][2], {
      statusJidList: [
        '233241234567@s.whatsapp.net',
        '233241234567:7@s.whatsapp.net',
        '233240000888@s.whatsapp.net'
      ]
    });
  } finally {
    temp.cleanup();
  }
});

test('status autoreact is used when autolike is disabled', async () => {
  const temp = temporarySettingsFile();
  const event = new EventEmitter();
  const sent = [];
  try {
    const engine = createNexaBot({
      developerIds: [],
      deployerId: '233240000888',
      settingsFile: temp.file
    });
    await runCommand(engine, '.autolike off');
    await runCommand(engine, '.autoreact on 🔥');
    const client = {
      ev: event,
      sendMessage: async (...args) => sent.push(args)
    };
    registerMessageHandler(client, engine);
    const key = {
      remoteJid: 'status@broadcast',
      participant: '233241234567@s.whatsapp.net',
      fromMe: false,
      id: 'status-002'
    };
    event.emit('messages.upsert', {
      type: 'notify',
      messages: [{ key, message: { conversation: 'status content' } }]
    });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(sent.length, 1);
    assert.equal(sent[0][1].react.text, '🔥');
  } finally {
    temp.cleanup();
  }
});

test('status automation ignores own statuses but processes status broadcasts in append events', async () => {
  const temp = temporarySettingsFile();
  const event = new EventEmitter();
  const sent = [];
  try {
    const engine = createNexaBot({
      developerIds: [],
      deployerId: '233240000888',
      settingsFile: temp.file
    });
    await runCommand(engine, '.autolike on');
    const client = {
      ev: event,
      sendMessage: async (...args) => sent.push(args)
    };
    registerMessageHandler(client, engine);
    const own = {
      key: { remoteJid: 'status@broadcast', fromMe: true, id: 'own-status' },
      message: { conversation: 'own status' }
    };
    const old = {
      key: {
        remoteJid: 'status@broadcast',
        participant: '233241234567@s.whatsapp.net',
        fromMe: false,
        id: 'old-status'
      },
      message: { conversation: 'status content' }
    };
    event.emit('messages.upsert', { type: 'notify', messages: [own] });
    event.emit('messages.upsert', { type: 'append', messages: [old] });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(sent.length, 1, 'append status broadcast should be processed');
  } finally {
    temp.cleanup();
  }
});


test('auto-view retries failed read receipts and reaction failures remain retryable', async () => {
  const temp = temporarySettingsFile();
  const event = new EventEmitter();
  let readAttempts = 0;
  let sendAttempts = 0;
  try {
    const engine = createNexaBot({
      developerIds: [],
      deployerId: '233240000888',
      settingsFile: temp.file
    });
    await runCommand(engine, '.autolike on ❤️');
    await runCommand(engine, '.autoview on');

    const client = {
      ev: event,
      user: { id: '233240000888@s.whatsapp.net' },
      readMessages: async () => {
        readAttempts++;
        if (readAttempts === 1) throw new Error('temporary read failure');
      },
      sendMessage: async () => {
        sendAttempts++;
      }
    };
    registerMessageHandler(client, engine);
    const status = {
      key: {
        remoteJid: 'status@broadcast',
        participant: '233241234567@s.whatsapp.net',
        fromMe: false,
        id: 'status-retry-001'
      },
      message: { conversation: 'status content' }
    };

    event.emit('messages.upsert', { type: 'notify', messages: [status] });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(readAttempts, 1);
    assert.equal(sendAttempts, 1);

    event.emit('messages.upsert', { type: 'notify', messages: [status] });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(readAttempts, 2);
    assert.equal(sendAttempts, 1);
  } finally {
    temp.cleanup();
  }
});

test('status automation diagnostics contain action metadata but no status content or identifiers', async () => {
  const temp = temporarySettingsFile();
  const event = new EventEmitter();
  const diagnostics = [];
  try {
    const engine = createNexaBot({
      developerIds: [],
      deployerId: '233240000888',
      settingsFile: temp.file
    });
    await runCommand(engine, '.autolike on ❤️');
    const client = {
      ev: event,
      user: { id: '233240000888@s.whatsapp.net' },
      sendMessage: async () => {}
    };
    registerMessageHandler(client, engine, {
      onAutomationEvent: value => diagnostics.push(value)
    });
    event.emit('messages.upsert', {
      type: 'notify',
      messages: [{
        key: {
          remoteJid: 'status@broadcast',
          participant: '233241234567@s.whatsapp.net',
          fromMe: false,
          id: 'private-status-id'
        },
        message: { conversation: 'private status text' }
      }]
    });
    await new Promise(resolve => setImmediate(resolve));
    const serialized = JSON.stringify(diagnostics);
    assert.match(serialized, /status_received/);
    assert.match(serialized, /action_succeeded/);
    assert.doesNotMatch(serialized, /private-status-id|private status text|233241234567/);
  } finally {
    temp.cleanup();
  }
});

test('dynamic auto-like chooser always returns an allowed emoji', () => {
  assert.ok(AUTO_LIKE_EMOJIS.includes(chooseAutoLikeEmoji()));
  assert.equal(chooseAutoLikeEmoji(() => 0), AUTO_LIKE_EMOJIS[0]);
  assert.equal(chooseAutoLikeEmoji(() => 0.999), AUTO_LIKE_EMOJIS.at(-1));
});
