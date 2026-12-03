'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { installLibsignalLogSafety } = require('../src/libsignal-log-safety');

test('redacts libsignal session objects while preserving unrelated console output', () => {
  const calls = [];
  const targetConsole = {
    info(...args) { calls.push(['info', ...args]); },
    warn(...args) { calls.push(['warn', ...args]); }
  };
  const restore = installLibsignalLogSafety(targetConsole);
  try {
    targetConsole.info('Closing session:', { privKey: 'sensitive-private-key' });
    targetConsole.info('Removing old closed session:', { rootKey: 'sensitive-root-key' });
    targetConsole.warn('Session already closed', { ratchet: 'sensitive-ratchet-state' });
    targetConsole.info('ordinary safe event', { count: 2 });

    assert.equal(calls.length, 4);
    assert.deepEqual(calls[0], ['info', '[WhatsApp] libsignal session lifecycle event (session details redacted)']);
    assert.deepEqual(calls[1], ['info', '[WhatsApp] libsignal session lifecycle event (session details redacted)']);
    assert.deepEqual(calls[2], ['warn', '[WhatsApp] libsignal session lifecycle event (session details redacted)']);
    assert.deepEqual(calls[3], ['info', 'ordinary safe event', { count: 2 }]);
    assert.doesNotMatch(JSON.stringify(calls), /sensitive-private-key|sensitive-root-key|sensitive-ratchet-state/);
  } finally {
    restore();
  }
});
