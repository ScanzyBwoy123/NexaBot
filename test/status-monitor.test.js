'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  isStatusMonitorEnabled,
  updateStatusMonitorEnabled,
  createStatusMonitor,
  STATUS_LIFETIME_MS
} = require('../src/status-monitor');

function temporarySettingsFile() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'nexabot-status-monitor-'));
  return {
    file: path.join(directory, 'settings.json'),
    cleanup: () => fs.rmSync(directory, { recursive: true, force: true })
  };
}

test('Status Monitor is enabled by default and can be switched off and on', () => {
  const temp = temporarySettingsFile();
  try {
    assert.equal(isStatusMonitorEnabled(temp.file), true);
    assert.equal(updateStatusMonitorEnabled(temp.file, false), false);
    assert.equal(isStatusMonitorEnabled(temp.file), false);
    assert.equal(updateStatusMonitorEnabled(temp.file, true), true);
    assert.equal(isStatusMonitorEnabled(temp.file), true);
  } finally {
    temp.cleanup();
  }
});

test('Status Monitor counts distinct read receipts and privately reports names and numbers', async () => {
  const temp = temporarySettingsFile();
  const sent = [];
  const scheduled = [];
  const now = 1_800_000_000_000;
  const monitor = createStatusMonitor({
    settingsFile: temp.file,
    ownerId: '233240000888',
    client: { sendMessage: async (...args) => sent.push(args) },
    now: () => now,
    setTimeout: callback => {
      const timer = { callback, unref() {} };
      scheduled.push(timer);
      return timer;
    },
    clearTimeout: () => {},
    resolveViewer: async jid => ({
      name: jid.startsWith('233241') ? 'Ama' : 'Kofi',
      number: jid.slice(0, jid.indexOf('@'))
    })
  });

  try {
    assert.equal(monitor.recordStatus({
      key: { remoteJid: 'status@broadcast', fromMe: true, id: 'own-status-1' },
      messageTimestamp: now / 1000,
      message: { imageMessage: { caption: 'Christmas photo' } }
    }), true);

    await monitor.recordReceipt({
      key: { remoteJid: 'status@broadcast', id: 'own-status-1' },
      receipt: { userJid: '233241111111@s.whatsapp.net', readTimestamp: now / 1000 }
    });
    await monitor.recordReceipt({
      key: { remoteJid: 'status@broadcast', id: 'own-status-1' },
      receipt: { userJid: '233241111111@s.whatsapp.net', readTimestamp: now / 1000 }
    });
    await monitor.recordReceipt({
      key: { remoteJid: 'status@broadcast', id: 'own-status-1' },
      receipt: { userJid: '233242222222@s.whatsapp.net', readTimestamp: now / 1000 }
    });

    assert.equal(scheduled.length >= 1, true);
    await monitor.sendReport('own-status-1');
    assert.equal(sent.length, 1);
    assert.equal(sent[0][0], '233240000888@s.whatsapp.net');
    assert.match(sent[0][1].text, /Recorded views: 2/);
    assert.match(sent[0][1].text, /Ama — \+233241111111/);
    assert.match(sent[0][1].text, /Kofi — \+233242222222/);
    assert.equal(JSON.parse(fs.readFileSync(temp.file, 'utf8')).statusMonitorRecords[0].reportSent, true);
  } finally {
    monitor.stop();
    temp.cleanup();
  }
});

test('Status Monitor ignores non-status receipts and delivery-only receipts', async () => {
  const temp = temporarySettingsFile();
  const monitor = createStatusMonitor({
    settingsFile: temp.file,
    ownerId: '233240000888',
    client: { sendMessage: async () => {} }
  });
  try {
    assert.equal(await monitor.recordReceipt({
      key: { remoteJid: '233241111111@s.whatsapp.net', id: 'chat-message' },
      receipt: { userJid: '233242222222@s.whatsapp.net', readTimestamp: 1 }
    }), false);
    assert.equal(await monitor.recordReceipt({
      key: { remoteJid: 'status@broadcast', id: 'status-1' },
      receipt: { userJid: '233242222222@s.whatsapp.net', receiptTimestamp: 1 }
    }), false);
  } finally {
    monitor.stop();
    temp.cleanup();
  }
});
