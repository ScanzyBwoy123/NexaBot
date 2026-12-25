'use strict';

const DEFAULT_TRANSCRIPTION_ENDPOINT = 'https://api.groq.com/openai/v1/audio/transcriptions';
const DEFAULT_TRANSCRIPTION_MODEL = 'whisper-large-v3-turbo';
const MAX_AUDIO_BYTES = 25 * 1024 * 1024;

function audioExtension(mimetype = '') {
  const type = String(mimetype).toLowerCase().split(';')[0].trim();
  const extensions = {
    'audio/ogg': 'ogg',
    'audio/opus': 'opus',
    'audio/mpeg': 'mp3',
    'audio/mp3': 'mp3',
    'audio/mp4': 'm4a',
    'audio/m4a': 'm4a',
    'audio/wav': 'wav',
    'audio/x-wav': 'wav',
    'audio/webm': 'webm',
    'video/mp4': 'mp4'
  };
  return extensions[type] || 'ogg';
}

function createAudioTranscriber(options = {}) {
  const apiKey = options.apiKey || process.env.GROQ_API_KEY || '';
  const endpoint = options.endpoint || process.env.NEXABOT_TRANSCRIPTION_ENDPOINT || DEFAULT_TRANSCRIPTION_ENDPOINT;
  const model = options.model || process.env.NEXABOT_TRANSCRIPTION_MODEL || DEFAULT_TRANSCRIPTION_MODEL;
  const fetchImpl = options.fetch || globalThis.fetch;

  return async function transcribeAudio({ buffer, mimetype = 'audio/ogg', filename } = {}) {
    if (!apiKey) {
      const error = new Error('Voice transcription is not configured. Add GROQ_API_KEY to the NexaBot service environment.');
      error.code = 'TRANSCRIPTION_NOT_CONFIGURED';
      throw error;
    }
    if (typeof fetchImpl !== 'function') throw new Error('Audio transcription requires Node.js fetch support.');
    if (!Buffer.isBuffer(buffer) || buffer.length === 0) throw new Error('The WhatsApp voice note is empty.');
    if (buffer.length > MAX_AUDIO_BYTES) throw new Error('The voice note exceeds the 25 MB transcription limit.');

    const safeMimeType = String(mimetype).split(';')[0].trim() || 'audio/ogg';
    const form = new FormData();
    form.append('file', new Blob([buffer], { type: safeMimeType }), filename || `voice-note.${audioExtension(safeMimeType)}`);
    form.append('model', model);
    form.append('response_format', 'json');

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), options.timeoutMs || 90000);
    timeout.unref?.();
    let response;
    try {
      response = await fetchImpl(endpoint, {
        method: 'POST',
        headers: { Authorization: `Bearer ${apiKey}` },
        body: form,
        signal: controller.signal
      });
    } catch (error) {
      if (error?.name === 'AbortError') throw new Error('Voice transcription timed out. Please try a shorter voice note.');
      throw new Error('Could not reach the voice transcription service. Please try again.');
    } finally {
      clearTimeout(timeout);
    }

    let payload = {};
    try { payload = await response.json(); } catch {}
    if (!response.ok) {
      const message = payload?.error?.message;
      throw new Error(typeof message === 'string' && message.length < 240
        ? `Transcription service rejected the audio: ${message}`
        : `Transcription service returned HTTP ${response.status}.`);
    }

    const transcript = typeof payload?.text === 'string' ? payload.text.trim() : '';
    if (!transcript) throw new Error('No speech could be recognized in that voice note.');
    return transcript;
  };
}

module.exports = {
  createAudioTranscriber,
  audioExtension,
  MAX_AUDIO_BYTES,
  DEFAULT_TRANSCRIPTION_MODEL
};
