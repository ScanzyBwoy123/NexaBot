create or replace function nexabot.complete_billing_transaction(
  p_reference text,
  p_provider_transaction_id numeric(20,0),
  p_provider_payload jsonb
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_payment nexabot.billing_transactions%rowtype;
  v_expiry timestamptz;
begin
  select * into v_payment
    from nexabot.billing_transactions
    where reference = p_reference
    for update;
  if not found then raise exception 'Billing transaction not found'; end if;
  if v_payment.status = 'paid' then
    return jsonb_build_object('alreadyProcessed', true, 'accountId', v_payment.account_id);
  end if;

  update nexabot.billing_transactions
    set status = 'paid',
        provider_transaction_id = p_provider_transaction_id,
        provider_payload = coalesce(p_provider_payload, '{}'::jsonb),
        paid_at = now()
    where id = v_payment.id;

  update nexabot.accounts
    set billing_monthly_amount_pesewas = coalesce(billing_monthly_amount_pesewas, v_payment.amount_pesewas),
        subscription_status = 'active',
        subscription_expires_at = greatest(
          coalesce(subscription_expires_at, trial_expires_at, now()),
          now()
        ) + interval '1 month',
        updated_at = now()
    where id = v_payment.account_id;

  select subscription_expires_at into v_expiry
    from nexabot.accounts where id = v_payment.account_id;
  return jsonb_build_object('alreadyProcessed', false, 'accountId', v_payment.account_id, 'subscriptionExpiresAt', v_expiry);
end;
$$;

revoke all on function nexabot.complete_billing_transaction(text, numeric, jsonb) from public, anon, authenticated;
grant execute on function nexabot.complete_billing_transaction(text, numeric, jsonb) to service_role;
