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

test('menu lists active commands vertically without ordinary descriptions', async () => {
  const engine = createNexaBot({ deployerId: DEPLOYER_ID });
  const { result, replies } = await run(engine, '.menu');
  const menu = replies[0];

  assert.equal(result.ok, true);
  assert.match(menu, /NexaBot Command Menu/);
  assert.match(menu, /\.autolike\n\.autoreact/);
  assert.match(menu, /\.autoview/);
  assert.match(menu, /\.owner — Show configured owner information\./);
  assert.doesNotMatch(menu, /Available now|In development/);
  assert.doesNotMatch(menu, /\.ping —|\.report —|\.autolike —/);
  assert.match(menu, /Use \.help <command> for command details/);
  assert.match(menu, /\\.vv/);
});

test('help explains a working command and labels unfinished commands', async () => {
  const engine = createNexaBot({ deployerId: DEPLOYER_ID });
  const working = await run(engine, '.help ping');
  const available = await run(engine, '.help vv');
  const unfinished = await run(engine, '.help pair');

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


test('owner command sends the bundled owner photo with accurate owner and developer details', async () => {
  const { createCommands } = require('../src/commands');
  const { CommandEngine } = require('../src/core/commandEngine');
  const engine = new CommandEngine({
    deployerId: DEPLOYER_ID,
    commands: createCommands()
  });
  const { replies } = await run(engine, '.owner');
  const payload = replies[0];

  assert.equal(typeof payload, 'object');
  assert.ok(Buffer.isBuffer(payload.image));
  assert.ok(payload.image.length > 0);
  assert.match(payload.caption, /Junior Dangote/);
  assert.match(payload.caption, /Owner & Lead Developer/);
  assert.match(payload.caption, /ByteHarbor/);
  assert.match(payload.caption, /NexaBot/);
});
