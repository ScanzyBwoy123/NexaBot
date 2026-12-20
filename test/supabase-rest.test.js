'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createSupabaseService } = require('../src/supabase-rest');

test('Supabase service verifies tokens through Auth and rejects unverified email', async () => {
  const calls = [];
  const service = createSupabaseService({
    url: 'https://project.supabase.co',
    serviceRoleKey: 'server-secret',
    fetchImpl: async (url, init) => {
      calls.push({ url, init });
      return {
        ok: true,
        async text() {
          return JSON.stringify({
            id: 'auth-user',
            email: 'user@example.com',
            email_confirmed_at: null
          });
        }
      };
    }
  });

  assert.equal(await service.verifyAccessToken('user-token'), null);
  assert.equal(calls[0].url, 'https://project.supabase.co/auth/v1/user');
  assert.equal(calls[0].init.headers.Authorization, 'Bearer user-token');
  assert.equal(calls[0].init.headers.apikey, 'server-secret');
});

test('Supabase service returns verified users and scopes database requests to nexabot schema', async () => {
  const calls = [];
  const service = createSupabaseService({
    url: 'https://project.supabase.co/',
    serviceRoleKey: 'server-secret',
    fetchImpl: async (url, init) => {
      calls.push({ url, init });
      const payload = url.includes('/auth/v1/user')
        ? { id: 'auth-user', email: 'user@example.com', email_confirmed_at: '2026-12-20T00:00:00Z' }
        : [{ id: 'account-1', phone_e164: '233241234567' }];
      return { ok: true, async text() { return JSON.stringify(payload); } };
    }
  });

  const user = await service.verifyAccessToken('valid-token');
  assert.equal(user.id, 'auth-user');

  const account = await service.getAccountByPhone('233241234567');
  assert.equal(account.id, 'account-1');
  assert.equal(calls[1].init.headers['Accept-Profile'], 'nexabot');
  assert.match(calls[1].url, /phone_e164=eq\.233241234567/);

  await service.createAccount({ id: 'account-2', phone_e164: '233551234567' });
  assert.equal(calls[2].init.headers['Content-Profile'], 'nexabot');
  assert.equal(calls[2].init.headers.Prefer, 'return=representation');
});
