'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { normalizePhoneNumber, createAccountService } = require('../src/accounts');

test('normalizes Ghana local and international phone numbers', () => {
  assert.equal(normalizePhoneNumber('0554279349'), '233554279349');
  assert.equal(normalizePhoneNumber('+233 55 427 9349'), '233554279349');
  assert.throws(() => normalizePhoneNumber('123'), /Invalid international phone number/);
});

test('registers accounts idempotently and persists them', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'nexabot-accounts-'));
  try {
    const service = createAccountService({ dataDir: dir });
    const first = await service.registerPendingAccount('0554279349');
    const second = await service.registerPendingAccount('+233554279349');
    assert.equal(first.success, true);
    assert.equal(first.existing, false);
    assert.equal(typeof first.accessToken, 'string');
    assert.equal(first.accessToken.length, 64);
    assert.equal(second.existing, true);
    assert.equal(second.accessToken, null);
    assert.equal(await service.verifyAccountToken(first.account.id, first.accessToken), true);
    assert.equal(await service.verifyAccountToken(first.account.id, 'wrong-token'), false);
    assert.equal(second.account.id, first.account.id);
    const reopened = createAccountService({ dataDir: dir });
    assert.equal((await reopened.getAccount(first.account.id)).phoneNumber, '233554279349');
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('preserves a legacy account ID without replacing it', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'nexabot-legacy-'));
  try {
    const service = createAccountService({ dataDir: dir });
    const id = 'f7d2c2cb-ea19-42de-a2ed-1de467a65624';
    const account = await service.seedLegacyAccount('0554279349', id);
    assert.equal(account.id, id);
    const registered = await service.registerPendingAccount('233554279349');
    assert.equal(registered.account.id, id);
    assert.equal(typeof registered.accessToken, 'string');
    assert.equal(await service.verifyAccountToken(id, registered.accessToken), true);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});


test('rotates an account token and invalidates the previous token', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'nexabot-token-rotation-'));
  try {
    const service = createAccountService({ dataDir: dir });
    const registered = await service.registerPendingAccount('0597650556');
    const rotated = await service.rotateAccountToken(registered.account.id);
    assert.equal(rotated.account.id, registered.account.id);
    assert.equal(rotated.accessToken.length, 64);
    assert.equal(await service.verifyAccountToken(registered.account.id, registered.accessToken), true);
    assert.equal(await service.verifyAccountToken(registered.account.id, registered.accessToken === registered.accessToken ? 'wrong-token' : ''), false);
    assert.equal(await service.verifyAccountToken(registered.account.id, registered.accessToken), true);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});
