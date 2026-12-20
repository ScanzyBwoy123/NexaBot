'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { Readable } = require('node:stream');
const { validateConfiguration, createRequestHandler } = require('../src/server');
const { createAccountService } = require('../src/accounts');

test('server requires at least one developer ID', () => {
  const previous = process.env.DEVELOPER_IDS;
  try {
    process.env.DEVELOPER_IDS = '';
    assert.throws(() => validateConfiguration(), /DEVELOPER_IDS must be configured/);
  } finally {
    if (previous === undefined) delete process.env.DEVELOPER_IDS;
    else process.env.DEVELOPER_IDS = previous;
  }
});

test('server accepts a local account registration without Supabase', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'nexabot-server-'));
  try {
    process.env.ENABLE_PUBLIC_REGISTRATION = 'true';
    const handler = createRequestHandler({ accountService: createAccountService({ dataDir: dir }) });
    const req = Readable.from([JSON.stringify({ phoneNumber: '0597650556' })]);
    req.method = 'POST';
    req.url = '/accounts/register';
    req.headers = {};
    let status;
    let body;
    const res = {
      headersSent: false,
      setHeader() {},
      writeHead(code) { status = code; this.headersSent = true; },
      end(value) { body = value; }
    };
    await handler(req, res);
    const result = JSON.parse(body);
    assert.equal(status, 201);
    assert.equal(result.account.phoneNumber, '233597650556');
  } finally {
    delete process.env.ENABLE_PUBLIC_REGISTRATION;
    await fs.rm(dir, { recursive: true, force: true });
  }
});
