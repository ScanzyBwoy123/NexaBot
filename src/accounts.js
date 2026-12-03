'use strict';

function normalizePhoneNumber(value) {
  if (typeof value !== 'string') {
    throw new Error('Invalid international phone number.');
  }

  const input = value.trim();
  if (!/^\+?[0-9\s().-]+$/.test(input)) {
    throw new Error('Invalid international phone number.');
  }

  const phoneNumber = input.replace(/\D/g, '');
  if (phoneNumber.length < 8 || phoneNumber.length > 15 || phoneNumber.startsWith('0')) {
    throw new Error('Invalid international phone number.');
  }

  return phoneNumber;
}

function createAccountService(supabase) {
  if (!supabase) {
    throw new Error('Supabase client is required.');
  }

  function validateAuthUserId(authUserId) {
    if (typeof authUserId !== 'string' || authUserId.trim() === '') {
      throw new Error('Authenticated user is required.');
    }
  }

  async function getAccountsForUser(authUserId) {
    validateAuthUserId(authUserId);
    const { data, error } = await supabase
      .schema('nexabot')
      .from('accounts')
      .select('id, phone_e164, account_status, created_at')
      .eq('auth_user_id', authUserId)
      .order('created_at', { ascending: true });

    if (error) throw new Error('Account lookup failed.');
    return (data || []).map(row => ({
      id: row.id,
      phoneNumber: row.phone_e164,
      status: row.account_status,
      createdAt: row.created_at
    }));
  }

  async function getAccountForUser(authUserId, accountId) {
    validateAuthUserId(authUserId);
    let query = supabase
      .schema('nexabot')
      .from('accounts')
      .select('id, phone_e164, account_status, created_at')
      .eq('auth_user_id', authUserId);

    if (typeof accountId === 'string' && accountId.trim()) {
      query = query.eq('id', accountId);
    }

    const { data, error } = await query.maybeSingle();
    // Older dashboard clients do not send accountId. Keep them working only
    // when the user owns exactly one account; PostgREST returns PGRST116 when
    // multiple rows match, in which case selection is required.
    if (error?.code === 'PGRST116' && !accountId) return null;
    if (error) throw new Error('Account lookup failed.');
    if (!data) return null;

    return {
      id: data.id,
      phoneNumber: data.phone_e164,
      status: data.account_status,
      createdAt: data.created_at
    };
  }

  async function findAccountForUserAndPhone(authUserId, phoneNumber) {
    const { data, error } = await supabase
      .schema('nexabot')
      .from('accounts')
      .select('id, phone_e164, account_status, created_at')
      .eq('auth_user_id', authUserId)
      .eq('phone_e164', phoneNumber)
      .maybeSingle();

    if (error) throw new Error('Account lookup failed.');
    if (!data) return null;
    return {
      id: data.id,
      phoneNumber: data.phone_e164,
      status: data.account_status,
      createdAt: data.created_at
    };
  }

  async function registerPendingAccount(phoneInput, authUserId) {
    validateAuthUserId(authUserId);
    const phoneNumber = normalizePhoneNumber(phoneInput);

    // Repeated submissions by this user and number are idempotent.
    const existingAccount = await findAccountForUserAndPhone(authUserId, phoneNumber);
    if (existingAccount) {
      return { success: true, existing: true, account: existingAccount };
    }

    const { data, error } = await supabase
      .schema('nexabot')
      .from('accounts')
      .insert({
        auth_user_id: authUserId,
        phone_e164: phoneNumber,
        account_status: 'pairing_pending'
      })
      .select('id, phone_e164, account_status, created_at')
      .single();

    if (error) {
      if (error.code === '23505') {
        // Handles a concurrent retry for this user without exposing another
        // user's account when the phone number is already claimed.
        const racedAccount = await findAccountForUserAndPhone(authUserId, phoneNumber);
        if (racedAccount) {
          return { success: true, existing: true, account: racedAccount };
        }
        return { success: false, error: 'ACCOUNT_ALREADY_EXISTS' };
      }
      throw new Error('Account registration failed.');
    }

    return {
      success: true,
      existing: false,
      account: {
        id: data.id,
        phoneNumber: data.phone_e164,
        status: data.account_status,
        createdAt: data.created_at
      }
    };
  }

  return {
    registerPendingAccount,
    getAccountForUser,
    getAccountsForUser
  };
}

module.exports = {
  normalizePhoneNumber,
  createAccountService
};
