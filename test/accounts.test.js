'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { normalizePhoneNumber, createAccountService } = require('../src/accounts');

function createSupabaseMock(initialRows = []) {
  const rows = initialRows.map(row => ({ ...row }));
  let pendingInsert = null;
  let nextId = 1;

  const client = {
    schema(name) {
      assert.equal(name, 'nexabot');
      return this;
    },
    from(name) {
      assert.equal(name, 'accounts');
      return this;
    },
    select() {
      this.filters = [];
      return this;
    },
    eq(column, value) {
      (this.filters ||= []).push([column, value]);
      return this;
    },
    order() {
      return Promise.resolve({
        data: this.filteredRows(),
        error: null
      });
    },
    filteredRows() {
      return rows.filter(row => (this.filters || []).every(([key, value]) => row[key] === value));
    },
    maybeSingle: async function () {
      const matches = this.filteredRows();
      if (matches.length > 1) return { data: null, error: { code: 'PGRST116' } };
      return { data: matches[0] || null, error: null };
    },
    insert(values) {
      pendingInsert = { ...values };
      return this;
    },
    single: async function () {
      if (rows.some(row => row.phone_e164 === pendingInsert.phone_e164)) {
        return { data: null, error: { code: '23505' } };
      }
      const row = {
        id: 'account-' + nextId++,
        ...pendingInsert,
        account_status: 'pairing_pending',
        created_at: '2026-12-03T00:00:00.000Z'
      };
      rows.push(row);
      return { data: row, error: null };
    }
  };
  return { client, rows };
}

test('normalizes an international phone number', () => {
  assert.equal(normalizePhoneNumber('+233 24 123 4567'), '233241234567');
});

test('accepts an international number without a plus sign', () => {
  assert.equal(normalizePhoneNumber('233241234567'), '233241234567');
});

test('rejects invalid international phone numbers', () => {
  for (const value of ['12345', '1234567890123456', '0241234567', '23324ABC4567']) {
    assert.throws(() => normalizePhoneNumber(value), /Invalid international phone number/);
  }
});

test('requires a Supabase client and authenticated user', async () => {
  assert.throws(() => createAccountService(null), /Supabase client is required/);
  const service = createAccountService(createSupabaseMock().client);
  await assert.rejects(() => service.getAccountsForUser(''), /Authenticated user is required/);
});

test('registers multiple distinct WhatsApp numbers for the same user', async () => {
  const mock = createSupabaseMock();
  const service = createAccountService(mock.client);
  const userId = '11111111-1111-4111-8111-111111111111';

  const first = await service.registerPendingAccount('+233 24 123 4567', userId);
  const second = await service.registerPendingAccount('+233 24 123 4568', userId);

  assert.equal(first.success, true);
  assert.equal(second.success, true);
  assert.notEqual(first.account.id, second.account.id);
  assert.deepEqual(
    (await service.getAccountsForUser(userId)).map(account => account.phoneNumber),
    ['233241234567', '233241234568']
  );
});

test('returns an existing account for a repeated registration by the same user', async () => {
  const mock = createSupabaseMock();
  const service = createAccountService(mock.client);
  const userId = '11111111-1111-4111-8111-111111111111';

  const first = await service.registerPendingAccount('233241234567', userId);
  const retry = await service.registerPendingAccount('+233 24 123 4567', userId);

  assert.equal(retry.success, true);
  assert.equal(retry.existing, true);
  assert.equal(retry.account.id, first.account.id);
  assert.equal(mock.rows.length, 1);
});

test('does not expose another user account when a phone number is already claimed', async () => {
  const mock = createSupabaseMock();
  const service = createAccountService(mock.client);

  await service.registerPendingAccount('233241234567', '11111111-1111-4111-8111-111111111111');
  const result = await service.registerPendingAccount('233241234567', '22222222-2222-4222-8222-222222222222');

  assert.deepEqual(result, { success: false, error: 'ACCOUNT_ALREADY_EXISTS' });
  assert.equal(mock.rows.length, 1);
});

test('account lookup is scoped to both the authenticated user and account ID', async () => {
  const mock = createSupabaseMock();
  const service = createAccountService(mock.client);
  const ownerId = '11111111-1111-4111-8111-111111111111';
  const otherId = '22222222-2222-4222-8222-222222222222';
  const created = await service.registerPendingAccount('233241234567', ownerId);
  await service.registerPendingAccount('233241234568', ownerId);

  assert.equal((await service.getAccountForUser(ownerId, created.account.id)).id, created.account.id);
  assert.equal(await service.getAccountForUser(otherId, created.account.id), null);
  assert.equal(await service.getAccountForUser(ownerId), null, 'legacy lookup must not choose among multiple accounts');
});
