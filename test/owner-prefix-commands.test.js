'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createNexaBot } = require('../src');

const DEPLOYER_ID = '233241234567';

async function invoke(engine, text, senderId = DEPLOYER_ID) {
  const replies = [];
  const result = await engine.handle({
    text,
    senderId,
    reply: async message => replies.push(message)
  });
  return { result, replies };
}

test('owner commands show configured details without inventing missing details', async () => {
  const configured = createNexaBot({
    deployerId: DEPLOYER_ID,
    ownerName: 'Junior Dangote',
    ownerContact: 'owner@example.test'
  });
  const owner = await invoke(configured, '.owner');
  const contact = await invoke(configured, '.ownerinfo');
  assert.equal(typeof owner.replies[0], 'object');
  assert.ok(Buffer.isBuffer(owner.replies[0].image));
  assert.match(owner.replies[0].caption, /Junior Dangote/);
  assert.match(contact.replies[0], /owner@example\.test/);

  const defaultProfile = createNexaBot({ deployerId: DEPLOYER_ID });
  const defaultOwner = await invoke(defaultProfile, '.owner');
  const defaultContact = await invoke(defaultProfile, '.ownerinfo');
  assert.equal(typeof defaultOwner.replies[0], 'object');
  assert.ok(Buffer.isBuffer(defaultOwner.replies[0].image));
  assert.match(defaultOwner.replies[0].caption, /Junior Dangote/);
  assert.match(defaultContact.replies[0], /herokujunior1@gmail\.com/);
  assert.match(defaultContact.replies[0], /\+233 55 427 9349/);
});

test('setprefix changes the live engine and persists across engine recreation', async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'nexabot-settings-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const settingsFile = path.join(directory, 'account-a', 'nexabot-settings.json');

  const first = createNexaBot({ deployerId: DEPLOYER_ID, settingsFile });
  const changed = await invoke(first, '.setprefix !');
  assert.equal(changed.result.ok, true);
  assert.match(changed.replies[0], /changed to: !/);
  assert.equal(first.prefix, '!');

  const livePing = await invoke(first, '!ping');
  assert.equal(livePing.result.ok, true);
  assert.match(livePing.replies[0], /Pong/);

  const restarted = createNexaBot({ deployerId: DEPLOYER_ID, settingsFile });
  assert.equal(restarted.prefix, '!');
  const restoredPing = await invoke(restarted, '!ping');
  assert.equal(restoredPing.result.ok, true);
});

test('setprefix rejects invalid values and does not change the active prefix', async () => {
  const engine = createNexaBot({ deployerId: DEPLOYER_ID });
  const invalid = await invoke(engine, '.setprefix letters');
  assert.equal(invalid.result.ok, true);
  assert.match(invalid.replies[0], /Usage:/);
  assert.equal(engine.prefix, '.');
});

test('setprefix remains restricted to the account deployer', async () => {
  const engine = createNexaBot({ deployerId: DEPLOYER_ID });
  const denied = await invoke(engine, '.setprefix !', '233249999999');
  assert.equal(denied.result.ok, false);
  assert.equal(denied.result.code, 'DEPLOYER_ONLY');
  assert.equal(engine.prefix, '.');
});

test('separate account settings files keep prefixes isolated', async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'nexabot-isolation-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const accountA = createNexaBot({
    deployerId: DEPLOYER_ID,
    settingsFile: path.join(directory, 'account-a', 'settings.json')
  });
  const accountB = createNexaBot({
    deployerId: '233249876543',
    settingsFile: path.join(directory, 'account-b', 'settings.json')
  });

  await invoke(accountA, '.setprefix #');
  assert.equal(accountA.prefix, '#');
  assert.equal(accountB.prefix, '.');
});
