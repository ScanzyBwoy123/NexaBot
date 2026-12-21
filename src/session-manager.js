'use strict';

const path = require('node:path');

function createSessionManager(options = {}) {
  const startWhatsApp = options.startWhatsApp;

  if (typeof startWhatsApp !== 'function') {
    throw new Error('startWhatsApp function is required.');
  }

  const authRootDir = path.resolve(
    options.authRootDir ||
    process.env.NEXABOT_AUTH_DIR ||
    '.nexabot-auth'
  );

  const sessions = new Map();

  function validateAccountId(accountId) {
    if (
      typeof accountId !== 'string' ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(accountId)
    ) {
      throw new Error('Invalid account ID.');
    }
  }

  async function startSession(options = {}) {
    const { accountId, phoneNumber } = options;

    validateAccountId(accountId);

    if (sessions.has(accountId)) {
      throw new Error('Session already exists.');
    }

    const requiresAuthDecision = typeof options.onAuthenticated === 'function';
    const session = {
      accountId,
      client: null,
      startPromise: null,
      status: 'starting',
      createdAt: new Date().toISOString(),
      stopping: false,
      pairingQr: null,
      requiresAuthDecision,
      integrationAuthorized: !requiresAuthDecision,
      readyObserved: false,
      authDecisionPromise: null
    };

    sessions.set(accountId, session);

    try {
            session.startPromise = startWhatsApp({
        commandEngine: options.commandEngine,
        clientId: `nexabot-${accountId}`,
        authDir: path.join(authRootDir, accountId),
        resetAuth: options.resetAuth === true,
        isSessionAuthorized: () => !session.stopping && session.integrationAuthorized,

        onQR: qr => {
          if (!session.stopping) {
            session.pairingQr = qr;
            session.status = 'waiting_for_pairing';
          }
        },

        onCode: () => {
          if (!session.stopping) {
            session.status = 'waiting_for_pairing';
          }
        },

        onAuthenticated: () => {
          if (session.stopping) return;
          session.pairingQr = null;
          if (!session.requiresAuthDecision) {
            session.status = 'authenticated';
            return;
          }
          if (session.authDecisionPromise) return session.authDecisionPromise;

          session.status = 'checking_entitlement';
          session.authDecisionPromise = Promise.resolve()
            .then(() => options.onAuthenticated())
            .then(authorized => {
              if (session.stopping) return false;
              if (authorized === false) {
                session.status = 'entitlement_required';
                void stopSession(accountId).catch(error => {
                  console.error('[Session] Could not stop an unentitled session:', {
                    accountId, message: error?.message
                  });
                });
                return false;
              }
              session.integrationAuthorized = true;
              if (session.readyObserved) session.status = 'connected';
              return true;
            })
            .catch(error => {
              console.error('[Session] Authenticated callback failed:', { accountId, message: error?.message });
              session.status = 'integration_error';
              void stopSession(accountId).catch(stopError => {
                console.error('[Session] Could not stop a session after entitlement verification failed:', {
                  accountId, message: stopError?.message
                });
              });
              return false;
            });
          return session.authDecisionPromise;
        },

        onReady: () => {
          if (session.stopping) return;
          session.pairingQr = null;
          session.readyObserved = true;
          if (!session.requiresAuthDecision || session.integrationAuthorized) {
            session.status = 'connected';
          } else {
            session.status = 'checking_entitlement';
          }
        },

        onAuthFailure: () => {
          if (!session.stopping) {
            session.status = 'auth_failed';
          }
        },

        onDisconnected: () => {
          if (!session.stopping) {
            session.status = 'disconnected';
          }
        },

        ...(typeof options.onUsageEvent === 'function' ? { onUsageEvent: options.onUsageEvent } : {}),

        onAutomationEvent: event => {
          console.info('[WhatsApp] Status automation:', {
            accountId,
            ...event
          });
        },

        onAutomationError: (error, context = {}) => {
          console.warn('[WhatsApp] Status automation failed:', {
            accountId,
            action: context.action || 'unknown',
            errorName: error?.name || 'Error'
          });
        }
      });
      const client = await session.startPromise;
      session.client = client;

      return {
        accountId,
        status: session.status
      };
    } catch (error) {
      sessions.delete(accountId);
      throw error;
    }
  }

  function getSession(accountId) {
    validateAccountId(accountId);

    const session = sessions.get(accountId);

    if (!session) {
      return null;
    }

    return {
      accountId: session.accountId,
      status: session.status,
      pairingReady: !session.stopping && (
        typeof session.client?.pairingReady === 'boolean'
          ? session.client.pairingReady
          : Boolean(session.client)
      ),
      pairingQr: session.pairingQr,
      createdAt: session.createdAt
    };
  }

  function getClient(accountId) {
    validateAccountId(accountId);

    return sessions.get(accountId)?.client || null;
  }

  async function restartSession(options = {}) {
    validateAccountId(options.accountId);
    if (sessions.has(options.accountId)) {
      await stopSession(options.accountId);
    }
    return startSession(options);
  }

  
async function stopSession(accountId) {
  validateAccountId(accountId);

  const session = sessions.get(accountId);

  if (!session) {
    return false;
  }

  // Reuse an ongoing shutdown instead of destroying the client twice.
  if (session.stopPromise) {
    return session.stopPromise;
  }
  session.stopping = true;

  session.stopPromise = (async () => {
    if (session.startPromise) {
      try {
        session.client = await session.startPromise;
      } catch {
        sessions.delete(accountId);
        return true;
      }
    }

    try {
      if (session.client && typeof session.client.destroy === 'function') {
        await session.client.destroy();
      }
    } finally {
      sessions.delete(accountId);
    }

    return true;
  })();

  return session.stopPromise;
}
  function getAllSessions() {
    return Array.from(sessions.values(), session => ({
      accountId: session.accountId,
      status: session.status,
      createdAt: session.createdAt,
      pairingReady: !session.stopping && Boolean(session.client)
    }));
  }

  return {
    startSession,
    getSession,
    getAllSessions,
    getClient,
    stopSession,
    restartSession
  };
}

module.exports = { createSessionManager };
