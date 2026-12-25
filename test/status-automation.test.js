'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { createNexaBot } = require('../src');
const { readStatusAutomationSettings, AUTO_LIKE_EMOJIS, chooseAutoLikeEmoji } = require('../src/status-automation');
const { createStatusEngine, createStatusClientAdapter, AUTO_REACTION_EMOJIS } = require('../src/status-engine');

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

function statusMessage(id = 'status-001', overrides = {}) {
  return {
    key: {
      remoteJid: 'status@broadcast',
      participant: '233241234567@s.whatsapp.net',
      participantPn: '233241234567:7@s.whatsapp.net',
      fromMe: false,
      id,
      ...overrides
    },
    message: { conversation: 'status content' }
  };
}

test('status automation defaults start automatically and keep separate emoji defaults', () => {
  assert.deepEqual(readStatusAutomationSettings(null), {
    autoView: true,
    autoLike: true,
    autoSave: true,
    autoLikeEmoji: '❤️',
    autoReact: true,
    autoReactEmoji: '🔥'
  });
});

test('partial saved status settings retain WA-AutoBot-style enabled defaults', () => {
  const temp = temporarySettingsFile();
  try {
    fs.writeFileSync(temp.file, JSON.stringify({ statusAutomation: { autoLike: false } }));
    const settings = readStatusAutomationSettings(temp.file);
    assert.equal(settings.autoLike, false);
    assert.equal(settings.autoView, true);
    assert.equal(settings.autoReact, true);
    assert.equal(settings.autoSave, true);
  } finally {
    temp.cleanup();
  }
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
      autoSave: true,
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

test('Status worker records a view receipt and sends one rotating reaction', async () => {
  const temp = temporarySettingsFile();
  const sent = [];
  const diagnostics = [];
  try {
    const socket = {
      user: { id: '233240000888@s.whatsapp.net' },
      sendMessage: async (...args) => {
        sent.push(args);
        return { key: { id: 'reaction-ack' } };
      },
      readMessages: async keys => { socket.viewed = keys; }
    };
    const adapter = createStatusClientAdapter(socket);
    const engine = createStatusEngine();
    engine.start('test-account', adapter, {
      settingsFile: temp.file,
      onEvent: event => diagnostics.push(event)
    });

    const status = statusMessage();
    assert.equal(adapter.publish(status), true);
    assert.equal(adapter.publish(status), true);
    await new Promise(resolve => setImmediate(resolve));

    assert.equal(sent.length, 1, 'message and message_create must be deduplicated');
    assert.equal(sent[0][0], 'status@broadcast');
    assert.ok(AUTO_LIKE_EMOJIS.includes(sent[0][1].react.text));
    assert.equal(socket.viewed[0].id, 'status-001');
    assert.equal(sent[0][1].react.key.id, 'status-001');
    assert.deepEqual(sent[0][2], {
      statusJidList: ['233241234567@s.whatsapp.net']
    });
    assert.ok(diagnostics.some(item => item.event === 'action_succeeded' && item.action === 'view'));
    assert.ok(diagnostics.some(item => item.event === 'action_succeeded' && item.action === 'reaction'));
    engine.stop('test-account');
  } finally {
    temp.cleanup();
  }
});

test('status worker ignores own statuses and stops cleanly', async () => {
  const temp = temporarySettingsFile();
  const sent = [];
  try {
    const socket = {
      user: { id: '233240000888@s.whatsapp.net' },
      sendMessage: async (...args) => sent.push(args),
      readMessages: async keys => { socket.viewed = keys; }
    };
    const adapter = createStatusClientAdapter(socket);
    const engine = createStatusEngine();
    engine.start('test-account', adapter, { settingsFile: temp.file });
    adapter.publish(statusMessage('own-status', { fromMe: true }));
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(sent.length, 0);
    assert.equal(engine.isRunning('test-account'), true);
    engine.stop('test-account');
    assert.equal(engine.isRunning('test-account'), false);
  } finally {
    temp.cleanup();
  }
});

test('AutoReact uses the shared rotating emoji pool when AutoLike is disabled', async () => {
  const temp = temporarySettingsFile();
  const sent = [];
  try {
    fs.writeFileSync(temp.file, JSON.stringify({
      statusAutomation: {
        autoView: true,
        autoLike: false,
        autoReact: true,
        autoReactEmoji: '🔥'
      }
    }));
    const socket = {
      user: { id: '233240000888@s.whatsapp.net' },
      sendMessage: async (...args) => sent.push(args),
      readMessages: async keys => { socket.viewed = keys; }
    };
    const adapter = createStatusClientAdapter(socket);
    const engine = createStatusEngine();
    engine.start('test-account', adapter, { settingsFile: temp.file });
    adapter.publish(statusMessage('status-002'));
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(sent.length, 1);
    assert.ok(AUTO_REACTION_EMOJIS.includes(sent[0][1].react.text));
    assert.equal(socket.viewed[0].id, 'status-002');
    engine.stop('test-account');
  } finally {
    temp.cleanup();
  }
});

test('dynamic auto-like chooser always returns an allowed emoji', () => {
  assert.ok(AUTO_LIKE_EMOJIS.includes(chooseAutoLikeEmoji()));
  assert.equal(chooseAutoLikeEmoji(() => 0), AUTO_LIKE_EMOJIS[0]);
  assert.equal(chooseAutoLikeEmoji(() => 0.999), AUTO_LIKE_EMOJIS.at(-1));
});


test('Auto Status Saver command persists its toggle for the account', async () => {
  const temp = temporarySettingsFile();
  try {
    const engine = createNexaBot({
      developerIds: [],
      deployerId: '233240000888',
      settingsFile: temp.file
    });
    const enabled = await runCommand(engine, '.autosave on');
    assert.match(enabled.text || enabled, /Auto Status Saver is now ON/);
    assert.equal(readStatusAutomationSettings(temp.file).autoSave, true);
    const status = await runCommand(engine, '.autosave status');
    assert.match(status.text || status, /Scope: Everyone's WhatsApp statuses/);
  } finally {
    temp.cleanup();
  }
});

test('Auto Status Saver downloads and stores photo statuses from any participant', async () => {
  const temp = temporarySettingsFile();
  const savedEvents = [];
  try {
    const adapter = createStatusClientAdapter({ user: { id: '233240000888@s.whatsapp.net' } });
    const engine = createStatusEngine();
    fs.writeFileSync(temp.file, JSON.stringify({
      statusAutomation: { autoSave: true, autoView: false, autoLike: false, autoReact: false }
    }));
    engine.start('test-account', adapter, {
      settingsFile: temp.file,
      downloadMedia: async () => Buffer.from('fake-image-bytes'),
      onEvent: event => savedEvents.push(event)
    });
    const status = statusMessage('public-photo', { participant: '233259999111@s.whatsapp.net' });
    status.message = { imageMessage: { mimetype: 'image/jpeg' } };
    status.messageTimestamp = 1798180000;
    adapter.publish(status);
    await new Promise(resolve => setTimeout(resolve, 25));
    const { listSavedStatuses } = require('../src/status-saver');
    const files = await listSavedStatuses(temp.file);
    assert.equal(files.length, 1);
    assert.match(files[0].name, /233259999111_public-photo\.jpg$/);
    assert.ok(savedEvents.some(event => event.event === 'status_saved'));
    engine.stop('test-account');
  } finally {
    temp.cleanup();
  }
});
