'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createCommands, phoneNumberToJid, activeCommands } = require('../src/commands');

function command(name) {
  return createCommands().find(item => item.name === name);
}

test('phoneNumberToJid accepts international numbers and normalizes formatting', () => {
  assert.equal(phoneNumberToJid('+233 24-123-4567'), '233241234567@s.whatsapp.net');
  assert.equal(phoneNumberToJid('12025550123'), '12025550123@s.whatsapp.net');
});

test('phoneNumberToJid rejects local, malformed, and overlong numbers', () => {
  assert.equal(phoneNumberToJid('0241234567'), null);
  assert.equal(phoneNumberToJid('233ABC123456'), null);
  assert.equal(phoneNumberToJid('1234567'), null);
  assert.equal(phoneNumberToJid('1234567890123456'), null);
});

test('block command calls the account WhatsApp client block action', async () => {
  let blocked;
  const result = await command('block').execute({
    args: ['+233241234567'],
    blockContact: async jid => { blocked = jid; }
  });
  assert.equal(blocked, '233241234567@s.whatsapp.net');
  assert.match(result.message, /has been blocked/);
});

test('unblock command calls the account WhatsApp client unblock action', async () => {
  let unblocked;
  const result = await command('unblock').execute({
    args: ['233241234567'],
    unblockContact: async jid => { unblocked = jid; }
  });
  assert.equal(unblocked, '233241234567@s.whatsapp.net');
  assert.match(result.message, /has been unblocked/);
});

test('block and unblock require a valid international phone number', async () => {
  for (const name of ['block', 'unblock']) {
    const result = await command(name).execute({ args: ['0241234567'] });
    assert.match(result.message, /Usage:/);
  }
});

test('block and unblock fail closed when the WhatsApp action is unavailable', async () => {
  const blocked = await command('block').execute({ args: ['233241234567'] });
  const unblocked = await command('unblock').execute({ args: ['233241234567'] });
  assert.match(blocked.message, /unavailable/i);
  assert.match(unblocked.message, /unavailable/i);
});

test('block and unblock are advertised as available commands', () => {
  assert.equal(activeCommands.has('block'), true);
  assert.equal(activeCommands.has('unblock'), true);
});
