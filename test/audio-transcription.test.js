'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  createAudioTranscriber,
  audioExtension,
  MAX_AUDIO_BYTES
} = require('../src/audio-transcription');

test('maps WhatsApp audio MIME types to supported filename extensions', () => {
  assert.equal(audioExtension('audio/ogg; codecs=opus'), 'ogg');
  assert.equal(audioExtension('audio/mpeg'), 'mp3');
  assert.equal(audioExtension('audio/mp4'), 'm4a');
  assert.equal(audioExtension('audio/webm'), 'webm');
});

test('requires an explicit transcription API key', async () => {
  const transcribe = createAudioTranscriber({ apiKey: '' });
  await assert.rejects(
    transcribe({ buffer: Buffer.from('voice') }),
    error => error.code === 'TRANSCRIPTION_NOT_CONFIGURED'
  );
});

test('rejects empty and oversized audio before making a request', async () => {
  let requests = 0;
  const transcribe = createAudioTranscriber({
    apiKey: 'test-key',
    fetch: async () => { requests += 1; }
  });
  await assert.rejects(transcribe({ buffer: Buffer.alloc(0) }), /empty/);
  await assert.rejects(
    transcribe({ buffer: Buffer.alloc(MAX_AUDIO_BYTES + 1) }),
    /25 MB/
  );
  assert.equal(requests, 0);
});

test('uploads voice note and returns the recognized transcript', async () => {
  let request;
  const transcribe = createAudioTranscriber({
    apiKey: 'test-key',
    model: 'test-transcription-model',
    fetch: async (url, options) => {
      request = { url, options };
      return {
        ok: true,
        status: 200,
        json: async () => ({ text: '  .ping  ' })
      };
    }
  });

  const transcript = await transcribe({
    buffer: Buffer.from('fake audio'),
    mimetype: 'audio/ogg; codecs=opus'
  });

  assert.equal(transcript, '.ping');
  assert.equal(request.url, 'https://api.groq.com/openai/v1/audio/transcriptions');
  assert.equal(request.options.method, 'POST');
  assert.equal(request.options.headers.Authorization, 'Bearer test-key');
  assert.equal(request.options.body.get('model'), 'test-transcription-model');
  assert.equal(request.options.body.get('response_format'), 'json');
  assert.equal(request.options.body.get('file').name, 'voice-note.ogg');
});

test('reports provider errors without returning an empty transcript', async () => {
  const transcribe = createAudioTranscriber({
    apiKey: 'test-key',
    fetch: async () => ({
      ok: false,
      status: 401,
      json: async () => ({ error: { message: 'Invalid API key' } })
    })
  });
  await assert.rejects(
    transcribe({ buffer: Buffer.from('voice') }),
    /Invalid API key/
  );
});

test('rejects successful responses that contain no recognized speech', async () => {
  const transcribe = createAudioTranscriber({
    apiKey: 'test-key',
    fetch: async () => ({ ok: true, status: 200, json: async () => ({ text: '  ' }) })
  });
  await assert.rejects(
    transcribe({ buffer: Buffer.from('voice') }),
    /No speech could be recognized/
  );
});
