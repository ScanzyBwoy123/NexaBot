'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createAuthorizer } = require('../src/core/authorization');
const { CommandEngine } = require('../src/core/commandEngine');
const { createNexaBot } = require('../src');

test('configured owner receives an explicit owner role', () => {
  const auth = createAuthorizer({ ownerId: '233554279349' });
  const result = auth.authorize('233554279349@c.us');

  assert.equal(result.allowed, true);
  assert.equal(result.role, 'owner');
  assert.equal(result.isOwner, true);
});

test('owner inherits developer and deployer command access', async () => {
  const engine = new CommandEngine({
    ownerId: '233554279349',
    commands: [
      { name: 'ownercheck', permission: 'owner', execute: async () => 'owner ok' },
      { name: 'devcheck', permission: 'developer', execute: async () => 'developer ok' },
      { name: 'deploycheck', permission: 'deployer', execute: async () => 'deployer ok' }
    ]
  });

  for (const command of ['ownercheck', 'devcheck', 'deploycheck']) {
    const result = await engine.handle({
      text: `.${command}`,
      senderId: '233554279349@c.us'
    });
    assert.equal(result.ok, true, command);
  }
});

test('owner-only commands reject developers and deployers', async () => {
  const engine = new CommandEngine({
    ownerId: '233554279349',
    developerIds: ['233500000001'],
    deployerId: '233500000002',
    commands: [
      { name: 'ownercheck', permission: 'owner', execute: async () => 'owner ok' }
    ]
  });

  const developer = await engine.handle({ text: '.ownercheck', senderId: '233500000001' });
  const deployer = await engine.handle({ text: '.ownercheck', senderId: '233500000002' });

  assert.equal(developer.code, 'OWNER_ONLY');
  assert.equal(deployer.code, 'OWNER_ONLY');
});

test('owner phone identity does not grant access to a matching LID identity', () => {
  const auth = createAuthorizer({ ownerId: '233554279349' });
  const result = auth.authorize('233554279349@lid');

  assert.equal(result.allowed, false);
  assert.equal(result.isOwner, false);
});

test('createNexaBot reads OWNER_ID from the environment', () => {
  const previous = process.env.OWNER_ID;
  try {
    process.env.OWNER_ID = '233554279349';
    const bot = createNexaBot();
    assert.equal(bot.authorizer.authorize('233554279349@c.us').role, 'owner');
  } finally {
    if (previous === undefined) delete process.env.OWNER_ID;
    else process.env.OWNER_ID = previous;
  }
});
