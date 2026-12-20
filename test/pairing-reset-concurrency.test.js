'use strict';
const assert = require('node:assert/strict');
const { Readable } = require('node:stream');
const test = require('node:test');
const { createRequestHandler } = require('../src/server');

test('public pairing reset is disabled and cannot alter saved WhatsApp credentials', async () => {
  let restartCalls = 0;
  const handler = createRequestHandler({
    sessionManager: { restartSession: async () => { restartCalls += 1; } }
  });
  const req = Readable.from(['{"confirmReset":true,"accountId":"11111111-1111-4111-8111-111111111111"}']);
  req.method = 'POST';
  req.url = '/pairing/reset';
  req.headers = {};
  let statusCode;
  let responseBody;
  const res = {
    headersSent: false,
    writeHead(status) { statusCode = status; this.headersSent = true; },
    end(body) { responseBody = body; }
  };
  await handler(req, res);
  const result = JSON.parse(responseBody);
  assert.equal(statusCode, 403);
  assert.equal(result.success, false);
  assert.equal(restartCalls, 0);
});
