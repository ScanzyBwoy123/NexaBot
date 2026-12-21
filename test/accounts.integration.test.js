'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createAccountService, normalizePhoneNumber } = require('../src/accounts');

async function withService(run) {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'nexabot-accounts-'));
  try {
    await run(createAccountService({ dataDir }));
  } finally {
    await fs.rm(dataDir, { recursive: true, force: true });
  }
}

test('normalizes Ghana local numbers to country-code form', () => {
  assert.equal(normalizePhoneNumber('024 123 4567'), '233241234567');
});

test('creates a tokenless ByteHarbor integration account with supplied UUID', async () => {
  await withService(async service => {
    const id = '9a1f2b3c-4d5e-4f60-8a70-123456789abc';
    const result = await service.registerIntegrationAccount('0241234567', id);
    assert.equal(result.created, true);
    assert.equal(result.account.id, id);
    assert.equal(result.account.phoneNumber, '233241234567');
    const stored = await service.getAccount(id);
    assert.equal(stored.integration, 'byteharbor');
    assert.equal(Object.hasOwn(stored, 'tokenHash'), false);
  });
});

test('allows idempotent reuse only for the exact ByteHarbor integration account', async () => {
  await withService(async service => {
    const id = '9a1f2b3c-4d5e-4f60-8a70-123456789abc';
    await service.registerIntegrationAccount('0241234567', id);
    const result = await service.registerIntegrationAccount('+233 24 123 4567', id);
    assert.equal(result.created, false);
    assert.equal(result.account.id, id);
  });
});

test('does not adopt an existing legacy account with the same phone number', async () => {
  await withService(async service => {
    const legacyId = '8a1f2b3c-4d5e-4f60-8a70-123456789abc';
    const integrationId = '9a1f2b3c-4d5e-4f60-8a70-123456789abc';
    await service.seedLegacyAccount('0241234567', legacyId);
    await assert.rejects(
      service.registerIntegrationAccount('0241234567', integrationId),
      /already assigned to a different NexaBot account/
    );
  });
});

test('rejects an integration UUID already assigned to another phone number', async () => {
  await withService(async service => {
    const id = '9a1f2b3c-4d5e-4f60-8a70-123456789abc';
    await service.registerIntegrationAccount('0241234567', id);
    await assert.rejects(
      service.registerIntegrationAccount('0201112233', id),
      /already assigned to a different NexaBot account/
    );
  });
});
