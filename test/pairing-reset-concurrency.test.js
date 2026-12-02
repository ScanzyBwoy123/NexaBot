'use strict';

const assert = require('node:assert/strict');
const { Readable } = require('node:stream');
const test = require('node:test');
const { createRequestHandler } = require('../src/server');

test('pairing reset rejects a concurrent reset for the same authenticated account', async () => {
  const account = {
    id: '11111111-1111-4111-8111-111111111111',
    phoneNumber: '233241234567',
    status: 'pairing_pending'
  };
  let restartCalls = 0;
  let finishRestart;
  const restartPending = new Promise(resolve => {
    finishRestart = resolve;
  });

  const supabase = {
    auth: {
      getUser: async token => ({
        data: token === 'valid-access-token'
          ? { user: { id: 'authenticated-user-1' } }
          : { user: null },
        error: null
      })
    },
    schema: () => ({
      from: () => ({
        select: () => ({
          eq: () => ({
            maybeSingle: async () => ({
              data: {
                id: account.id,
                phone_e164: account.phoneNumber,
                account_status: account.status
              },
              error: null
            })
          })
        })
      })
    })
  };

  const sessionManager = {
    restartSession: async options => {
      restartCalls += 1;
      assert.equal(options.accountId, account.id);
      assert.equal(options.phoneNumber, account.phoneNumber);
      assert.equal(options.resetAuth, true);
      return restartPending;
    },
    getSession: () => null
  };

  const handler = createRequestHandler({
    supabase,
    sessionManager,
    createCommandEngine: () => ({ handle: async () => {} })
  });

  async function sendResetRequest() {
    const req = Readable.from(['{"confirmReset":true}']);
    req.method = 'POST';
    req.url = '/pairing/reset';
    req.headers = { authorization: 'Bearer valid-access-token' };

    let statusCode;
    let responseBody;
    const res = {
      headersSent: false,
      writeHead(status, headers) {
        statusCode = status;
        this.headers = headers;
        this.headersSent = true;
      },
      end(body) {
        responseBody = body;
      }
    };

    await handler(req, res);
    return { statusCode, body: JSON.parse(responseBody) };
  }

  const firstRequest = sendResetRequest();
  await new Promise(resolve => setImmediate(resolve));

  const secondResponse = await sendResetRequest();
  assert.equal(secondResponse.statusCode, 409);
  assert.equal(secondResponse.body.success, false);
  assert.equal(
    secondResponse.body.error,
    'A WhatsApp pairing reset is already in progress.'
  );
  assert.equal(restartCalls, 1);

  finishRestart({ accountId: account.id, status: 'starting' });
  const firstResponse = await firstRequest;
  assert.equal(firstResponse.statusCode, 202);
  assert.equal(firstResponse.body.success, true);
  assert.equal(restartCalls, 1);
});
