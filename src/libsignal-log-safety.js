'use strict';

const SESSION_OBJECT_LOG_MESSAGES = new Set([
  'Closing session:',
  'Removing old closed session:',
  'Session already closed'
]);

const WRAPPED = Symbol.for('nexabot.libsignalLogSafetyWrapped');

function installLibsignalLogSafety(targetConsole = console) {
  const restorers = [];
  for (const method of ['info', 'warn']) {
    const original = targetConsole?.[method];
    if (typeof original !== 'function' || original[WRAPPED]) continue;

    const wrapped = function (...args) {
      if (
        SESSION_OBJECT_LOG_MESSAGES.has(args[0]) &&
        args[1] &&
        typeof args[1] === 'object'
      ) {
        return original.call(
          this,
          '[WhatsApp] libsignal session lifecycle event (session details redacted)'
        );
      }
      return original.apply(this, args);
    };
    Object.defineProperty(wrapped, WRAPPED, { value: true });
    targetConsole[method] = wrapped;
    restorers.push(() => {
      if (targetConsole[method] === wrapped) targetConsole[method] = original;
    });
  }

  return () => {
    for (const restore of restorers.reverse()) restore();
  };
}

module.exports = { installLibsignalLogSafety };
