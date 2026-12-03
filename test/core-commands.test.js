'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createNexaBot } = require('../src');

const DEPLOYER_ID = '233241234567';

async function run(engine, text) {
  const replies = [];
  const result = await engine.handle({
    text,
    senderId: DEPLOYER_ID,
    reply: async message => replies.push(message)
  });
  return { result, replies };
}

test('menu lists working commands separately from commands in development', async () => {
  const engine = createNexaBot({ deployerId: DEPLOYER_ID });
  const { result, replies } = await run(engine, '.menu');

  assert.equal(result.ok, true);
  assert.match(replies[0], /NexaBot Command Menu/);
  assert.match(replies[0], /Available now/);
  assert.match(replies[0], /\.ping/);
  assert.match(replies[0], /In development/);
  assert.match(replies[0], /\.tagall/);
});

test('help explains a working command and labels unfinished commands', async () => {
  const engine = createNexaBot({ deployerId: DEPLOYER_ID });
  const working = await run(engine, '.help ping');
  const available = await run(engine, '.help vv');
  const unfinished = await run(engine, '.help antidelete');

  assert.match(working.replies[0], /Available now/);
  assert.match(available.replies[0], /Available now/);
  assert.match(unfinished.replies[0], /In development/);
});

test('ping and alive return real command-engine status', async () => {
  const engine = createNexaBot({ deployerId: DEPLOYER_ID });
  const ping = await run(engine, '.ping');
  const alive = await run(engine, '.alive');

  assert.match(ping.replies[0], /Pong/);
  assert.match(alive.replies[0], /online/i);
});

test('uptime uses the supplied uptime provider', async () => {
  const { createCommands } = require('../src/commands');
  const { CommandEngine } = require('../src/core/commandEngine');
  const engine = new CommandEngine({
    deployerId: DEPLOYER_ID,
    commands: createCommands({ getUptime: () => 93784 })
  });
  const { replies } = await run(engine, '.uptime');

  assert.match(replies[0], /1d 2h 3m 4s/);
});

test('configured command prefix is reflected in the menu', async () => {
  const engine = createNexaBot({
    prefix: '!',
    deployerId: DEPLOYER_ID
  });
  const { replies } = await run(engine, '!menu');

  assert.match(replies[0], /!ping/);
  assert.match(replies[0], /!help/);
});
