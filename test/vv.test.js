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


const { createQuotedMediaDownloader } = require('../src/whatsapp');

function quotedCommand(mediaContent, extraContext = {}) {
  return {
    message: {
      extendedTextMessage: {
        contextInfo: {
          stanzaId: 'quoted-message-id',
          participant: '233200000000@s.whatsapp.net',
          quotedMessage: mediaContent,
          ...extraContext
        }
      }
    }
  };
}

test('media helper downloads and re-shares a quoted image with its caption', async () => {
  const bytes = Buffer.from('image-bytes');
  let downloadArgs;
  let sent;
  const download = async (...args) => { downloadArgs = args; return bytes; };
  const client = { sendMessage: async (...args) => { sent = args; } };
  const run = createQuotedMediaDownloader({ client, chatId: 'chat-id', downloadMedia: download });
  const result = await run(quotedCommand({ imageMessage: { mimetype: 'image/png', caption: 'hello' } }));
  assert.deepEqual(result, { sent: true });
  assert.equal(downloadArgs[0].key.id, 'quoted-message-id');
  assert.equal(downloadArgs[1], 'buffer');
  assert.deepEqual(sent, ['chat-id', { image: bytes, mimetype: 'image/png', caption: 'hello' }]);
});

test('media helper downloads and re-shares a quoted video', async () => {
  const bytes = Buffer.from('video-bytes');
  let sent;
  const run = createQuotedMediaDownloader({
    client: { sendMessage: async (...args) => { sent = args; } },
    chatId: 'chat-id',
    downloadMedia: async () => bytes
  });
  const result = await run(quotedCommand({ videoMessage: { mimetype: 'video/mp4' } }));
  assert.deepEqual(result, { sent: true });
  assert.deepEqual(sent, ['chat-id', { video: bytes, mimetype: 'video/mp4' }]);
});

test('media helper refuses View Once media, including ephemeral wrappers, before downloading', async () => {
  let downloads = 0;
  const run = createQuotedMediaDownloader({
    client: { sendMessage: async () => {} },
    chatId: 'chat-id',
    downloadMedia: async () => { downloads++; return Buffer.from('x'); }
  });
  const result = await run(quotedCommand({
    ephemeralMessage: {
      message: {
        viewOnceMessageV2: {
          message: { imageMessage: { mimetype: 'image/jpeg' } }
        }
      }
    }
  }));
  assert.deepEqual(result, { protected: true });
  assert.equal(downloads, 0);
});

test('media helper rejects unsupported, missing, empty and oversized media safely', async () => {
  let downloads = 0;
  const run = createQuotedMediaDownloader({
    client: { sendMessage: async () => {} },
    chatId: 'chat-id',
    downloadMedia: async () => { downloads++; return Buffer.alloc(0); }
  });
  assert.deepEqual(await run(quotedCommand({ audioMessage: {} })), { unsupported: true });
  assert.deepEqual(await run({ message: {} }), { unsupported: true });
  assert.match((await run(quotedCommand({ imageMessage: {} }))).message, /empty media/i);
  const largeRun = createQuotedMediaDownloader({
    client: { sendMessage: async () => { throw new Error('must not send'); } },
    chatId: 'chat-id',
    downloadMedia: async () => Buffer.alloc(32 * 1024 * 1024 + 1)
  });
  assert.deepEqual(await largeRun(quotedCommand({ imageMessage: {} })), { tooLarge: true });
  assert.equal(downloads, 1);
});

test('media helper reports download and send failures without throwing', async () => {
  const errors = [];
  const downloadFailure = new Error('download failed');
  const failedDownload = createQuotedMediaDownloader({
    client: { sendMessage: async () => {} },
    chatId: 'chat-id',
    downloadMedia: async () => { throw downloadFailure; },
    onError: error => errors.push(error)
  });
  assert.match((await failedDownload(quotedCommand({ imageMessage: {} }))).message, /could not download/i);

  const sendFailure = new Error('send failed');
  const failedSend = createQuotedMediaDownloader({
    client: { sendMessage: async () => { throw sendFailure; } },
    chatId: 'chat-id',
    downloadMedia: async () => Buffer.from('ok'),
    onError: error => errors.push(error)
  });
  assert.match((await failedSend(quotedCommand({ videoMessage: {} }))).message, /could not send/i);
  assert.deepEqual(errors, [downloadFailure, sendFailure]);
});
