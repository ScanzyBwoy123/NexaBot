'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { Readable } = require('node:stream');
const { createAccountService } = require('../src/accounts');
const { createRequestHandler } = require('../src/server');

async function request(handler, method, url, body = {}, headers = {}) {
  const req = Readable.from([JSON.stringify(body)]);
  req.method = method;
  req.url = url;
  req.headers = headers;
  let statusCode;
  let responseBody;
  const res = {
    headersSent: false,
    setHeader() {},
    writeHead(status) { statusCode = status; this.headersSent = true; },
    end(value) { responseBody = value; }
  };
  await handler(req, res);
  return { statusCode, body: JSON.parse(responseBody) };
}

test('local registration is idempotent and session status is account-scoped', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'nexabot-api-'));
  try {
    process.env.ENABLE_PUBLIC_REGISTRATION = 'true';
    const accountService = createAccountService({ dataDir: dir });
    const handler = createRequestHandler({ accountService, sessionManager: { getSession: () => null } });
    const created = await request(handler, 'POST', '/accounts/register', { phoneNumber: '0554279349' });
    const duplicate = await request(handler, 'POST', '/accounts/register', { phoneNumber: '+233554279349' });
    assert.equal(created.statusCode, 201);
    assert.equal(duplicate.statusCode, 200);
    assert.equal(created.body.account.id, duplicate.body.account.id);
    const accountId = created.body.account.id;
    const denied = await request(handler, 'GET', '/session/status?accountId=' + accountId);
    assert.equal(denied.statusCode, 401);
    const status = await request(handler, 'GET', '/session/status?accountId=' + accountId, {}, { authorization: 'Bearer ' + created.body.accessToken });
    assert.equal(status.statusCode, 200);
    assert.equal(status.body.phoneNumber, '233554279349');
    const listing = await request(handler, 'GET', '/accounts');
    assert.equal(listing.statusCode, 403);
  } finally {
    delete process.env.ENABLE_PUBLIC_REGISTRATION;
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('pairing reset remains disabled on the public API', async () => {
  const handler = createRequestHandler({ accountService: createAccountService({ dataDir: '/tmp/nexabot-reset-test' }) });
  const result = await request(handler, 'POST', '/pairing/reset', { accountId: 'anything', confirmReset: true });
  assert.equal(result.statusCode, 403);
});
