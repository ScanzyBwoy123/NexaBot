'use strict';

function createByteHarborService(options = {}) {
  const baseUrl = String(options.url || process.env.BYTEHARBOR_SUPABASE_URL || '').replace(/\/$/, '');
  const serviceKey = options.serviceRoleKey || process.env.BYTEHARBOR_SUPABASE_SERVICE_ROLE_KEY;
  const fetchImpl = options.fetchImpl || globalThis.fetch;

  if (!baseUrl || !serviceKey || typeof fetchImpl !== 'function') {
    throw new Error('ByteHarbor Supabase server configuration is missing.');
  }

  async function request(path, init = {}) {
    const response = await fetchImpl(baseUrl + path, {
      ...init,
      headers: {
        apikey: serviceKey,
        Authorization: 'Bearer ' + serviceKey,
        'Content-Type': 'application/json',
        ...(path.startsWith('/rest/v1/') ? {
          [init.method === 'POST' || init.method === 'PATCH' || init.method === 'PUT'
            ? 'Content-Profile' : 'Accept-Profile']: 'public'
        } : {}),
        ...(init.headers || {})
      }
    });
    const body = await response.text();
    let data = null;
    try { data = body ? JSON.parse(body) : null; } catch {}
    if (!response.ok) {
      const error = new Error(data?.message || data?.msg || 'ByteHarbor Supabase request failed.');
      error.status = response.status;
      error.code = data?.code || data?.error || null;
      throw error;
    }
    return data;
  }

  async function verifyAccessToken(accessToken) {
    if (typeof accessToken !== 'string' || !accessToken.trim()) return null;
    try {
      const user = await request('/auth/v1/user', {
        headers: { Authorization: 'Bearer ' + accessToken }
      });
      if (!user?.id || !(user.email_confirmed_at || user.confirmed_at)) return null;
      return user;
    } catch {
      return null;
    }
  }

  async function getCustomerBotForOwner(botId, ownerId) {
    if (!botId || !ownerId) return null;
    const query = new URLSearchParams({
      select: 'id,owner_id,bot_name,whatsapp_number,status,nexabot_account_id,trial_started_at,trial_expires_at',
      id: 'eq.' + botId,
      owner_id: 'eq.' + ownerId,
      limit: '1'
    });
    const rows = await request('/rest/v1/byteharbor_customer_bots?' + query.toString());
    return Array.isArray(rows) ? rows[0] || null : null;
  }

  async function listMappedCustomerBots() {
    const query = new URLSearchParams({
      select: 'id,owner_id,bot_name,whatsapp_number,status,nexabot_account_id,trial_started_at,trial_expires_at,paired_at',
      nexabot_account_id: 'not.is.null'
    });
    const rows = await request('/rest/v1/byteharbor_customer_bots?' + query.toString());
    return Array.isArray(rows) ? rows : [];
  }

  async function getSubscriptionForOwner(ownerId) {
    if (!ownerId) return null;
    const query = new URLSearchParams({
      select: 'id,owner_id,plan_name,status,amount_minor,currency,provider,renewal_at',
      owner_id: 'eq.' + ownerId,
      status: 'eq.active',
      order: 'created_at.desc',
      limit: '1'
    });
    const rows = await request('/rest/v1/byteharbor_customer_subscriptions?' + query.toString());
    return Array.isArray(rows) ? rows[0] || null : null;
  }

  async function updateCustomerBotStatus(botId, status) {
    if (typeof botId !== 'string' || !/^[0-9a-f-]{36}$/i.test(botId) ||
        !['connecting', 'connected', 'stopped', 'error'].includes(status)) {
      throw new Error('Invalid ByteHarbor bot status update.');
    }
    const query = new URLSearchParams({ id: 'eq.' + botId });
    const rows = await request('/rest/v1/byteharbor_customer_bots?' + query.toString(), {
      method: 'PATCH',
      headers: { Prefer: 'return=representation' },
      body: JSON.stringify({ status, updated_at: new Date().toISOString() })
    });
    if (!Array.isArray(rows) || rows.length !== 1 || rows[0].id !== botId) {
      throw new Error('ByteHarbor bot status was not updated.');
    }
    return rows[0];
  }

  async function confirmPairingAndClaimTrial({ botId, nexabotAccountId, verifiedPhone, phoneHash }) {
    if (!botId || !nexabotAccountId || !/^[1-9][0-9]{7,14}$/.test(verifiedPhone || '') ||
        !/^[a-f0-9]{64}$/.test(phoneHash || '')) {
      throw new Error('Invalid trusted pairing confirmation.');
    }
    return request('/rest/v1/rpc/byteharbor_confirm_nexabot_pairing_and_claim_trial', {
      method: 'POST',
      body: JSON.stringify({
        p_bot_id: botId,
        p_nexabot_account_id: nexabotAccountId,
        p_verified_phone_e164: verifiedPhone,
        p_phone_hash: phoneHash
      })
    });
  }

  return { verifyAccessToken, getCustomerBotForOwner, listMappedCustomerBots, getSubscriptionForOwner, updateCustomerBotStatus, confirmPairingAndClaimTrial };
}

module.exports = { createByteHarborService };
