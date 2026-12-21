'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createCommands, activeCommands } = require('../src/commands');
function vvCommand() { return createCommands().find(command => command.name === 'vv'); }
test('.vv is registered as an active deployer command', () => {
  const command = vvCommand();
  assert.ok(command);
  assert.equal(activeCommands.has('vv'), true);
  assert.equal(command.permission, 'deployer');
});
test('.vv requires a direct reply to an image or video', async () => {
  const result = await vvCommand().execute({ message: null, downloadQuotedMedia: async () => { throw new Error('must not be called'); } });
  assert.match(result.message, /Reply directly to an image or video/);
});
test('.vv refuses to bypass WhatsApp View Once privacy', async () => {
  const result = await vvCommand().execute({ message: { raw: { message: {} } }, downloadQuotedMedia: async () => ({ protected: true }) });
  assert.match(result.message, /will not bypass/i);
  assert.match(result.message, /resend it as a normal photo or video/i);
});
test('.vv confirms successful re-sharing of supported media', async () => {
  const result = await vvCommand().execute({ message: { raw: { message: {} } }, downloadQuotedMedia: async () => ({ sent: true }) });
  assert.match(result.message, /Media re-shared successfully/);
});
test('.vv gives a useful response for unsupported quoted media', async () => {
  const result = await vvCommand().execute({ message: { raw: { message: {} } }, downloadQuotedMedia: async () => ({ unsupported: true }) });
  assert.match(result.message, /normal photo or video/i);
});
test('.vv handles oversized media', async () => {
  const result = await vvCommand().execute({ message: { raw: { message: {} } }, downloadQuotedMedia: async () => ({ tooLarge: true }) });
  assert.match(result.message, /too large/i);
});
