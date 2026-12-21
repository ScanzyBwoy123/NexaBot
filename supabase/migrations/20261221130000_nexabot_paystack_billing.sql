-- NexaBot-only Paystack billing foundation. This migration is applied separately after review.
alter table nexabot.accounts
  add column if not exists billing_monthly_amount_pesewas integer
    check (billing_monthly_amount_pesewas in (3000, 6000));

create table if not exists nexabot.billing_transactions (
  id uuid primary key default gen_random_uuid(),
  account_id uuid not null references nexabot.accounts(id) on delete restrict,
  auth_user_id uuid not null references auth.users(id) on delete restrict,
  provider text not null default 'paystack' check (provider = 'paystack'),
  reference text not null unique,
  amount_pesewas integer not null check (amount_pesewas in (3000, 6000)),
  currency text not null default 'GHS' check (currency = 'GHS'),
  status text not null default 'pending' check (status in ('pending','paid','failed')),
  checkout_url text,
  provider_transaction_id numeric(20,0),
  provider_payload jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default (now() + interval '30 minutes'),
  paid_at timestamptz
);

create index if not exists billing_transactions_account_created_idx
  on nexabot.billing_transactions(account_id, created_at desc);
create index if not exists billing_transactions_pending_expiry_idx
  on nexabot.billing_transactions(expires_at)
  where status = 'pending';

alter table nexabot.billing_transactions enable row level security;
revoke all on nexabot.billing_transactions from anon, authenticated;
grant select on nexabot.billing_transactions to authenticated;

drop policy if exists "Customers can read their own NexaBot billing transactions"
  on nexabot.billing_transactions;
create policy "Customers can read their own NexaBot billing transactions"
  on nexabot.billing_transactions for select to authenticated
  using (auth.uid() = auth_user_id);

create or replace function nexabot.reserve_billing_transaction(
  p_account_id uuid,
  p_auth_user_id uuid,
  p_reference text
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_account nexabot.accounts%rowtype;
  v_amount integer;
  v_email text;
begin
  if p_reference !~ '^[A-Za-z0-9_.=:-]{12,100}$' then
    raise exception 'Invalid payment reference';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('nexabot-promo-pricing', 0));
  select * into v_account
    from nexabot.accounts
    where id = p_account_id and auth_user_id = p_auth_user_id
    for update;

  if not found then raise exception 'NexaBot account not found'; end if;
  if coalesce(v_account.is_lifetime_free, false) then
    raise exception 'Lifetime-free accounts do not require payment';
  end if;

  v_email := lower(coalesce(v_account.customer_email, ''));
  if v_email = '' then raise exception 'Verified customer email is missing'; end if;

  v_amount := v_account.billing_monthly_amount_pesewas;
  if v_amount is null then
    select case when count(distinct account_id) < 60 then 3000 else 6000 end
      into v_amount
      from nexabot.billing_transactions
      where amount_pesewas = 3000
        and (status = 'paid' or (status = 'pending' and expires_at > now()));
  end if;

  insert into nexabot.billing_transactions
    (account_id, auth_user_id, reference, amount_pesewas, currency, status)
  values
    (p_account_id, p_auth_user_id, p_reference, v_amount, 'GHS', 'pending');

  return jsonb_build_object(
    'reference', p_reference,
    'email', v_email,
    'amountPesewas', v_amount,
    'currency', 'GHS',
    'amountGhs', v_amount / 100.0
  );
end;
$$;

create or replace function nexabot.set_billing_checkout_url(
  p_reference text,
  p_checkout_url text
) returns void
language sql
security definer
set search_path = ''
as $$
  update nexabot.billing_transactions
  set checkout_url = p_checkout_url
  where reference = p_reference and status = 'pending';
$$;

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
        subscription_expires_at = greatest(coalesce(subscription_expires_at, now()), now()) + interval '1 month',
        updated_at = now()
    where id = v_payment.account_id;

  select subscription_expires_at into v_expiry
    from nexabot.accounts where id = v_payment.account_id;
  return jsonb_build_object('alreadyProcessed', false, 'accountId', v_payment.account_id, 'subscriptionExpiresAt', v_expiry);
end;
$$;

create or replace function nexabot.fail_billing_transaction(
  p_reference text,
  p_provider_payload jsonb default '{}'::jsonb
) returns void
language sql
security definer
set search_path = ''
as $$
  update nexabot.billing_transactions
  set status = 'failed', provider_payload = coalesce(p_provider_payload, '{}'::jsonb)
  where reference = p_reference and status = 'pending';
$$;

revoke all on function nexabot.reserve_billing_transaction(uuid, uuid, text) from public, anon, authenticated;
revoke all on function nexabot.set_billing_checkout_url(text, text) from public, anon, authenticated;
revoke all on function nexabot.complete_billing_transaction(text, numeric, jsonb) from public, anon, authenticated;
revoke all on function nexabot.fail_billing_transaction(text, jsonb) from public, anon, authenticated;
grant execute on function nexabot.reserve_billing_transaction(uuid, uuid, text) to service_role;
grant execute on function nexabot.set_billing_checkout_url(text, text) to service_role;
grant execute on function nexabot.complete_billing_transaction(text, numeric, jsonb) to service_role;
grant execute on function nexabot.fail_billing_transaction(text, jsonb) to service_role;
