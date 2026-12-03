
'use strict';

const crypto = require('node:crypto');

function normalizePhoneNumber(value) {
  if (typeof value !== 'string') {
    throw new Error('Invalid international phone number.');
  }

  const input = value.trim();

  if (!/^\+?[0-9\s().-]+$/.test(input)) {
    throw new Error('Invalid international phone number.');
  }

  const phoneNumber = input.replace(/\D/g, '');

  if (
    phoneNumber.length < 8 ||
    phoneNumber.length > 15 ||
    phoneNumber.startsWith('0')
  ) {
    throw new Error('Invalid international phone number.');
  }

  return phoneNumber;
}

function createAccountService(supabase) {
  if (!supabase) {
    throw new Error('Supabase client is required.');
  }

    async function registerPendingAccount(phoneInput, authUserId) {
    if (
      typeof authUserId !== 'string' ||
      authUserId.trim() === ''
    ) {
      throw new Error('Authenticated user is required.');
    }

    const phoneNumber = normalizePhoneNumber(phoneInput);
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
        // A retry by the same authenticated user is safe only when the
        // existing account is theirs and uses the same phone number.
        // A phone number owned by another user remains a conflict.
        const existingAccount = await getAccountForUser(authUserId);

        if (
          existingAccount &&
          existingAccount.phoneNumber === phoneNumber
        ) {
          return {
            success: true,
            existing: true,
            account: existingAccount
          };
        }

        return {
          success: false,
          error: 'ACCOUNT_ALREADY_EXISTS'
        };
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
    async function getAccountForUser(authUserId) {
    if (
      typeof authUserId !== 'string' ||
      authUserId.trim() === ''
    ) {
      throw new Error('Authenticated user is required.');
    }

    const { data, error } = await supabase
      .schema('nexabot')
      .from('accounts')
      .select('id, phone_e164, account_status')
      .eq('auth_user_id', authUserId)
      .maybeSingle();

    if (error) {
      throw new Error('Account lookup failed.');
    }

    if (!data) {
      return null;
    }

    return {
      id: data.id,
      phoneNumber: data.phone_e164,
      status: data.account_status
    };
  }
    return {
    registerPendingAccount,
    getAccountForUser
  };
}

module.exports = {
  normalizePhoneNumber,
  createAccountService
};
