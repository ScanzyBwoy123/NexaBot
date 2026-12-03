'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createNexaBot } = require('../src');

test('report sends a bounded report through the private owner callback', async () => {
  const engine = createNexaBot({
    ownerId: '233554279349',
    deployerId: '233241234567'
  });
  let delivered;
  const replies = [];
  const result = await engine.handle({
    text: '.report WhatsApp pairing is stuck',
    senderId: '233241234567',
    chatId: '233241234567@s.whatsapp.net',
    isGroup: false,
    sendOwnerReport: async report => { delivered = report; },
    reply: async message => replies.push(message)
  });

  assert.equal(result.ok, true);
  assert.equal(delivered.senderId, '233241234567');
  assert.equal(delivered.report, 'WhatsApp pairing is stuck');
  assert.equal(delivered.isGroup, false);
  assert.ok(Number.isFinite(Date.parse(delivered.submittedAt)));
  assert.match(replies[0], /sent privately to the NexaBot owner/);
});

test('report rejects empty and oversized submissions', async () => {
  const engine = createNexaBot({ deployerId: '233241234567' });
  const replies = [];
  await engine.handle({
    text: '.report',
    senderId: '233241234567',
    reply: async message => replies.push(message)
  });
  await engine.handle({
    text: '.report ' + 'x'.repeat(1001),
    senderId: '233241234567',
    reply: async message => replies.push(message)
  });
  assert.match(replies[0], /Usage:/);
  assert.match(replies[1], /1000 characters/);
});

test('clear removes only the requesting account cooldown entries', async () => {
  let now = 1000;
  const engine = createNexaBot({
    ownerId: '233554279349',
    developerIds: ['233200000002'],
    now: () => now
  });
  engine.register({
    name: 'slowcheck',
    permission: 'deployer',
    cooldownMs: 60000,
    execute: async () => 'done'
  });

  await engine.handle({ text: '.slowcheck', senderId: '233554279349' });
  await engine.handle({ text: '.slowcheck', senderId: '233200000002' });
  assert.equal(engine.cooldowns.size, 2);

  const replies = [];
  const result = await engine.handle({
    text: '.clear',
    senderId: '233554279349',
    clearCooldownsFor: id => engine.clearCooldownsFor(id),
    reply: async message => replies.push(message)
  });

  assert.equal(result.ok, true);
  assert.equal(engine.cooldowns.size, 1);
  assert.ok([...engine.cooldowns.keys()].every(key => key.startsWith('233200000002:')));
  assert.match(replies[0], /Cleared 1 temporary command cooldown entry/);
});

test('non-owner cannot run clear', async () => {
  const engine = createNexaBot({ ownerId: '233554279349' });
  const result = await engine.handle({
    text: '.clear',
    senderId: '233200000002'
  });
  assert.equal(result.ok, false);
  assert.equal(result.code, 'OWNER_ONLY');
});
