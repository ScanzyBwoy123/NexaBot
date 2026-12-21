'use strict';

function createSupabaseService(options = {}) {
  const baseUrl = String(options.url || process.env.SUPABASE_URL || '').replace(/\/$/, '');
  const serviceKey = options.serviceRoleKey || process.env.SUPABASE_SERVICE_ROLE_KEY;
  const fetchImpl = options.fetchImpl || globalThis.fetch;

  if (!baseUrl || !serviceKey || typeof fetchImpl !== 'function') {
    throw new Error('Supabase server configuration is missing.');
  }

  async function request(path, init = {}) {
    const response = await fetchImpl(baseUrl + path, {
      ...init,
      headers: {
        apikey: serviceKey,
        Authorization: 'Bearer ' + serviceKey,
        'Content-Type': 'application/json',
        ...(path.startsWith('/rest/v1/') ? {
          [init.method === 'POST' || init.method === 'PATCH' || init.method === 'PUT' ? 'Content-Profile' : 'Accept-Profile']: 'nexabot'
        } : {}),
        ...(init.headers || {})
      }
    });
    const text = await response.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch {}
    if (!response.ok) {
      const error = new Error(data?.message || data?.msg || 'Supabase request failed.');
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

  async function getAccountByPhone(phoneNumber) {
    const query = new URLSearchParams({
      select: 'id,phone_e164,auth_user_id,customer_email,account_status,trial_started_at,trial_expires_at,is_lifetime_free,subscription_status,subscription_expires_at',
      phone_e164: 'eq.' + phoneNumber,
      limit: '1'
    });
    const rows = await request('/rest/v1/accounts?' + query.toString());
    return Array.isArray(rows) ? rows[0] || null : null;
  }

  async function getAccountsForUser(authUserId) {
    const query = new URLSearchParams({
      select: 'id,phone_e164,account_status,is_lifetime_free,subscription_status,trial_expires_at,subscription_expires_at',
      auth_user_id: 'eq.' + authUserId,
      order: 'created_at.desc',
      limit: '20'
    });
    const rows = await request('/rest/v1/accounts?' + query.toString());
    return Array.isArray(rows) ? rows : [];
  }

  async function getAccountForUser(accountId, authUserId) {
    const query = new URLSearchParams({
      select: 'id,phone_e164,auth_user_id,customer_email,billing_monthly_amount_pesewas,account_status,trial_started_at,trial_expires_at,is_lifetime_free,subscription_status,subscription_expires_at',
      id: 'eq.' + accountId,
      auth_user_id: 'eq.' + authUserId,
      limit: '1'
    });
    const rows = await request('/rest/v1/accounts?' + query.toString());
    return Array.isArray(rows) ? rows[0] || null : null;
  }

  async function createAccount(account) {
    const rows = await request('/rest/v1/accounts', {
      method: 'POST',
      headers: { Prefer: 'return=representation' },
      body: JSON.stringify(account)
    });
    return Array.isArray(rows) ? rows[0] || null : null;
  }

  async function listExpiredAccounts(now = new Date()) {
    const cutoff = now.toISOString();
    const expiredTrials = 'and(subscription_status.eq.trialing,trial_expires_at.lte.' + cutoff + ')';
    const expiredSubscriptions = 'and(subscription_status.eq.active,subscription_expires_at.lte.' + cutoff + ')';
    const query = new URLSearchParams({
      select: 'id,subscription_status',
      is_lifetime_free: 'eq.false',
      or: '(' + expiredTrials + ',' + expiredSubscriptions + ')'
    });
    const rows = await request('/rest/v1/accounts?' + query.toString());
    return Array.isArray(rows) ? rows : [];
  }

  async function listAccounts() {
    const query = new URLSearchParams({
      select: 'id,phone_e164,auth_user_id,customer_email,account_status,trial_started_at,trial_expires_at,is_lifetime_free,subscription_status,subscription_expires_at',
      order: 'trial_expires_at.asc.nullslast',
      limit: '500'
    });
    const rows = await request('/rest/v1/accounts?' + query.toString());
    return Array.isArray(rows) ? rows : [];
  }

  async function recordAdminEvent(event) {
    await request('/rest/v1/admin_events', {
      method: 'POST',
      headers: { Prefer: 'return=minimal' },
      body: JSON.stringify({
        account_id: event.accountId || null,
        event_type: event.type,
        details: event.details || {}
      })
    });
  }

  async function listAdminEvents(limit = 100) {
    const query = new URLSearchParams({
      select: 'id,account_id,event_type,details,created_at',
      order: 'created_at.desc',
      limit: String(Math.min(Math.max(Number(limit) || 100, 1), 200))
    });
    const rows = await request('/rest/v1/admin_events?' + query.toString());
    return Array.isArray(rows) ? rows : [];
  }

  async function updateSubscriptionStatus(accountId, status) {
    await request('/rest/v1/accounts?id=eq.' + encodeURIComponent(accountId), {
      method: 'PATCH',
      headers: { Prefer: 'return=minimal' },
      body: JSON.stringify({ subscription_status: status })
    });
  }

  async function billingRpc(name, body) {
    const response = await fetchImpl(baseUrl + '/rest/v1/rpc/' + name, {
      method: 'POST',
      headers: {
        apikey: serviceKey,
        Authorization: 'Bearer ' + serviceKey,
        'Content-Type': 'application/json',
        'Content-Profile': 'nexabot',
        'Accept-Profile': 'nexabot'
      },
      body: JSON.stringify(body)
    });
    const text = await response.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch {}
    if (!response.ok) {
      const error = new Error(data?.message || data?.hint || 'Billing database operation failed.');
      error.status = response.status;
      error.code = data?.code || null;
      throw error;
    }
    return data;
  }

  async function reserveBillingTransaction(accountId, authUserId, reference) {
    return billingRpc('reserve_billing_transaction', {
      p_account_id: accountId, p_auth_user_id: authUserId, p_reference: reference
    });
  }

  async function setBillingCheckoutUrl(reference, checkoutUrl) {
    return billingRpc('set_billing_checkout_url', {
      p_reference: reference, p_checkout_url: checkoutUrl
    });
  }

  async function getBillingTransaction(reference, authUserId = null) {
    const filters = {
      select: 'id,account_id,auth_user_id,reference,amount_pesewas,currency,status,checkout_url,expires_at',
      reference: 'eq.' + reference,
      limit: '1'
    };
    if (authUserId) filters.auth_user_id = 'eq.' + authUserId;
    const rows = await request('/rest/v1/billing_transactions?' + new URLSearchParams(filters).toString());
    return Array.isArray(rows) ? rows[0] || null : null;
  }

  async function completeBillingTransaction(reference, transactionId, providerPayload) {
    return billingRpc('complete_billing_transaction', {
      p_reference: reference,
      p_provider_transaction_id: transactionId,
      p_provider_payload: providerPayload || {}
    });
  }

  async function failBillingTransaction(reference, providerPayload = {}) {
    return billingRpc('fail_billing_transaction', {
      p_reference: reference, p_provider_payload: providerPayload
    });
  }

  async function incrementUsageMetric(accountId, metric, increment = 1) {
    const response = await fetchImpl(baseUrl + '/rest/v1/rpc/increment_usage_metric', {
      method: 'POST',
      headers: {
        apikey: serviceKey,
        Authorization: 'Bearer ' + serviceKey,
        'Content-Type': 'application/json',
        'Content-Profile': 'nexabot',
        'Accept-Profile': 'nexabot'
      },
      body: JSON.stringify({
        p_account_id: accountId,
        p_metric: metric,
        p_increment: increment
      })
    });
    if (!response.ok) {
      const body = await response.text();
      const error = new Error('Usage metric update failed.');
      error.status = response.status;
      error.details = body.slice(0, 300);
      throw error;
    }
  }

  async function listUsageMetrics(days = 30) {
    const safeDays = Math.min(Math.max(Number(days) || 30, 1), 90);
    const from = new Date(Date.now() - safeDays * 86400000).toISOString().slice(0, 10);
    const query = new URLSearchParams({
      select: 'account_id,usage_date,messages_received,commands_processed,media_received,automation_events',
      usage_date: 'gte.' + from,
      order: 'usage_date.desc',
      limit: '5000'
    });
    const rows = await request('/rest/v1/usage_daily?' + query.toString());
    return Array.isArray(rows) ? rows : [];
  }

  return {
    verifyAccessToken,
    getAccountByPhone,
    getAccountForUser,
    getAccountsForUser,
    createAccount,
    listExpiredAccounts,
    listAccounts,
    recordAdminEvent,
    listAdminEvents,
    updateSubscriptionStatus,
    reserveBillingTransaction,
    setBillingCheckoutUrl,
    getBillingTransaction,
    completeBillingTransaction,
    failBillingTransaction,
    incrementUsageMetric,
    listUsageMetrics
  };
}

module.exports = { createSupabaseService };
