'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createByteHarborService } = require('../src/byteharbor-supabase-rest');

function response(data, ok = true, status = 200) {
  return { ok, status, text: async () => JSON.stringify(data) };
}

test('uses the public schema for ByteHarbor customer bot lookups', async () => {
  let captured;
  const service = createByteHarborService({
    url: 'https://example.supabase.co',
    serviceRoleKey: 'server-only-test-key',
    fetchImpl: async (url, init) => {
      captured = { url, init };
      return response([{ id: 'bot-1', owner_id: 'user-1', status: 'not_connected' }]);
    }
  });

  const bot = await service.getCustomerBotForOwner('bot-1', 'user-1');
  assert.equal(bot.id, 'bot-1');
  assert.match(captured.url, /byteharbor_customer_bots/);
  assert.equal(captured.init.headers['Accept-Profile'], 'public');
  assert.equal(captured.init.headers.apikey, 'server-only-test-key');
});

test('verifies a confirmed ByteHarbor user with their access token', async () => {
  let captured;
  const service = createByteHarborService({
    url: 'https://example.supabase.co',
    serviceRoleKey: 'server-only-test-key',
    fetchImpl: async (url, init) => {
      captured = { url, init };
      return response({ id: 'user-1', email_confirmed_at: '2026-01-01T00:00:00Z' });
    }
  });

  const user = await service.verifyAccessToken('customer-access-token');
  assert.equal(user.id, 'user-1');
  assert.equal(captured.url, 'https://example.supabase.co/auth/v1/user');
  assert.equal(captured.init.headers.Authorization, 'Bearer customer-access-token');
});

test('rejects unconfirmed users', async () => {
  const service = createByteHarborService({
    url: 'https://example.supabase.co',
    serviceRoleKey: 'server-only-test-key',
    fetchImpl: async () => response({ id: 'user-1', email: 'customer@example.com' })
  });
  assert.equal(await service.verifyAccessToken('customer-access-token'), null);
});


test('lists only ByteHarbor bots mapped to NexaBot accounts', async () => {
  let captured;
  const service = createByteHarborService({
    url: 'https://example.supabase.co',
    serviceRoleKey: 'server-only-test-key',
    fetchImpl: async (url, init) => {
      captured = { url, init };
      return response([{ id: 'bot-1', nexabot_account_id: '11111111-1111-4111-8111-111111111111' }]);
    }
  });
  const bots = await service.listMappedCustomerBots();
  assert.equal(bots.length, 1);
  assert.match(captured.url, /nexabot_account_id=not.is.null/);
  assert.equal(captured.init.headers['Accept-Profile'], 'public');
});

test('requires exactly one row to change when updating bot runtime status', async () => {
  const botId = '11111111-1111-4111-8111-111111111111';
  let captured;
  const service = createByteHarborService({
    url: 'https://example.supabase.co',
    serviceRoleKey: 'server-only-test-key',
    fetchImpl: async (url, init) => {
      captured = { url, init };
      return response([{ id: botId, status: 'connected' }]);
    }
  });
  const row = await service.updateCustomerBotStatus(botId, 'connected');
  assert.equal(row.status, 'connected');
  assert.equal(captured.init.method, 'PATCH');
  assert.equal(captured.init.headers.Prefer, 'return=representation');
  assert.match(captured.init.headers['Content-Profile'], /public/);
});

test('fails closed when a ByteHarbor status update matches no bot', async () => {
  const service = createByteHarborService({
    url: 'https://example.supabase.co',
    serviceRoleKey: 'server-only-test-key',
    fetchImpl: async () => response([])
  });
  await assert.rejects(
    service.updateCustomerBotStatus('11111111-1111-4111-8111-111111111111', 'connected'),
    { message: 'ByteHarbor bot status was not updated.' }
  );
});
