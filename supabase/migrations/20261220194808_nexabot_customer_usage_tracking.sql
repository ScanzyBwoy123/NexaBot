create table if not exists nexabot.usage_daily (
  account_id uuid not null references nexabot.accounts(id) on delete cascade,
  usage_date date not null default (timezone('utc', now())::date),
  messages_received bigint not null default 0 check (messages_received >= 0),
  commands_processed bigint not null default 0 check (commands_processed >= 0),
  media_received bigint not null default 0 check (media_received >= 0),
  automation_events bigint not null default 0 check (automation_events >= 0),
  updated_at timestamptz not null default now(),
  primary key (account_id, usage_date)
);

alter table nexabot.usage_daily enable row level security;
revoke all on nexabot.usage_daily from public, anon, authenticated;
grant select, insert, update on nexabot.usage_daily to service_role;

create or replace function nexabot.increment_usage_metric(
  p_account_id uuid,
  p_metric text,
  p_increment bigint default 1,
  p_usage_date date default (timezone('utc', now())::date)
) returns void
language plpgsql
security definer
set search_path = pg_catalog, nexabot
as $$
begin
  if p_metric not in ('messages_received', 'commands_processed', 'media_received', 'automation_events') then
    raise exception 'Unsupported usage metric';
  end if;
  if p_increment is null or p_increment < 1 or p_increment > 100000 then
    raise exception 'Invalid usage increment';
  end if;
  if not exists (select 1 from nexabot.accounts where id = p_account_id) then
    raise exception 'Unknown NexaBot account';
  end if;

  insert into nexabot.usage_daily (account_id, usage_date, messages_received, commands_processed, media_received, automation_events)
  values (
    p_account_id,
    coalesce(p_usage_date, timezone('utc', now())::date),
    case when p_metric = 'messages_received' then p_increment else 0 end,
    case when p_metric = 'commands_processed' then p_increment else 0 end,
    case when p_metric = 'media_received' then p_increment else 0 end,
    case when p_metric = 'automation_events' then p_increment else 0 end
  )
  on conflict (account_id, usage_date) do update set
    messages_received = nexabot.usage_daily.messages_received + excluded.messages_received,
    commands_processed = nexabot.usage_daily.commands_processed + excluded.commands_processed,
    media_received = nexabot.usage_daily.media_received + excluded.media_received,
    automation_events = nexabot.usage_daily.automation_events + excluded.automation_events,
    updated_at = now();
end;
$$;

revoke all on function nexabot.increment_usage_metric(uuid, text, bigint, date) from public, anon, authenticated;
grant execute on function nexabot.increment_usage_metric(uuid, text, bigint, date) to service_role;
