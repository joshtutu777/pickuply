-- Market and membership filters for admin driver SMS campaigns.
--
-- The filters live in sms_campaigns.audience, so every function keeps its
-- signature and the bulk limits that look at "kind" still apply:
--   {"kind": "drivers", "market_ids": ["<uuid>", ...], "driver_status": "approved"}
-- driver_status is "approved", "pending", or "both". "online_drivers" accepts
-- only "approved".
--
-- An audience with neither key comes from the earlier app or was scheduled
-- before this migration. It reaches approved drivers in the legacy Georgia
-- market only. An audience with either key must name at least one real market
-- and a status, and always needs confirmation.
--
-- Who matches in one market:
--   approved: membership approved or follows_account, account active or
--             approved_new, profile role driver. Same account rule as before.
--   pending:  account applied or pending_review with a membership that is
--             pending, follows_account, or approved; or an approved account
--             whose request to join this market is pending. New applicants
--             still have the customer role, so that role is accepted here.
-- Never included, as before: suspended, blocked, deleted, and retired test
-- accounts, paused or removed driver accounts, and drivers who stopped
-- driving. Newly excluded for that market: paused and removed memberships.
--
-- Consent, opt-out, test lanes, quiet hours, and limits are unchanged.
-- Customer, selected-person, and phone audiences are unchanged.
-- sms_campaign_recipients reads the audience again at send time.

create function pg_temp.patch(fn regprocedure, find text, replacement text)
returns void language plpgsql as $$
declare
  src text := replace(pg_get_functiondef(fn), chr(13), '');
  needle text := replace(find, chr(13), '');
begin
  if position(needle in src) = 0 then
    raise exception 'patch target not found in %: %', fn, needle;
  end if;
  execute replace(src, needle, replacement);
end;
$$;

-- ---------------------------------------------------------------- filters

create function public.sms_audience_filtered(audience jsonb)
returns boolean language sql immutable set search_path = public as $$
  select coalesce(jsonb_typeof(audience) = 'object' and (audience ? 'market_ids' or audience ? 'driver_status'), false);
$$;

-- The markets a driver audience covers, each once and in a fixed order.
create function public.sms_audience_markets(audience jsonb)
returns uuid[] language plpgsql stable security definer set search_path = public as $$
declare
  chosen uuid[];
begin
  if not public.sms_audience_filtered(audience) then
    return array[public.legacy_market_id()];
  end if;
  if coalesce(audience ->> 'kind', '') not in ('drivers', 'online_drivers') then
    raise exception 'Markets can be chosen only for driver audiences.';
  end if;
  if jsonb_typeof(audience -> 'market_ids') is distinct from 'array'
    or jsonb_array_length(audience -> 'market_ids') = 0 then
    raise exception 'Choose at least one market.';
  end if;
  if exists (
    select 1 from jsonb_array_elements(audience -> 'market_ids') item
    where jsonb_typeof(item) <> 'string'
      or (item #>> '{}') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
  ) then
    raise exception 'A chosen market was not found.';
  end if;
  chosen := array(select distinct item::uuid from jsonb_array_elements_text(audience -> 'market_ids') item order by 1);
  if (select count(*) from public.markets where id = any (chosen)) <> cardinality(chosen) then
    raise exception 'A chosen market was not found.';
  end if;
  return chosen;
end;
$$;

create function public.sms_audience_driver_status(audience jsonb)
returns text language plpgsql immutable set search_path = public as $$
declare
  chosen text := coalesce(audience ->> 'driver_status', '');
begin
  if not public.sms_audience_filtered(audience) then
    return 'approved';
  end if;
  if chosen not in ('approved', 'pending', 'both') then
    raise exception 'Choose approved drivers or pending applicants.';
  end if;
  if audience ->> 'kind' = 'online_drivers' and chosen <> 'approved' then
    raise exception 'Only approved drivers can be chosen for an online driver text.';
  end if;
  return chosen;
end;
$$;

-- True when the driver matches in at least one of the markets. EXISTS keeps
-- one answer per driver, however many markets match.
create function public.sms_driver_matches(driver uuid, chosen_markets uuid[], chosen_status text)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1
    from public.driver_markets dm
    join public.drivers d on d.profile_id = dm.driver_id
    join public.profiles p on p.id = d.profile_id
    where dm.driver_id = driver
      and dm.market_id = any (chosen_markets)
      and d.driving_stopped_at is null
      and (
        (
          chosen_status in ('approved', 'both')
          and dm.status in ('approved', 'follows_account')
          and d.status in ('active', 'approved_new')
          and p.role = 'driver'
        )
        or (
          chosen_status in ('pending', 'both')
          and p.role in ('customer', 'driver')
          and (
            (d.status in ('applied', 'pending_review') and dm.status in ('pending', 'follows_account', 'approved'))
            or (d.status in ('active', 'approved_new') and dm.status = 'pending')
          )
        )
      )
  );
$$;

-- ---------------------------------------------------------------- audience

select pg_temp.patch('public.sms_audience_rows(boolean, text, jsonb)',
  '  wanted uuid[];',
  '  wanted uuid[];
  chosen_markets uuid[];
  chosen_status text;');
select pg_temp.patch('public.sms_audience_rows(boolean, text, jsonb)',
  '    raise exception ''choose a customer or driver'';
  end if;

  return query',
  '    raise exception ''choose a customer or driver'';
  end if;
  if kind in (''drivers'', ''online_drivers'') or public.sms_audience_filtered(audience) then
    chosen_markets := public.sms_audience_markets(audience);
    chosen_status := public.sms_audience_driver_status(audience);
  end if;

  return query');
select pg_temp.patch('public.sms_audience_rows(boolean, text, jsonb)',
  '        and people.role = ''driver''
        and people.driver_status in (''active'', ''approved_new'')
        and people.driving_stopped_at is null',
  '        and people.driver_status is not null
        and people.driving_stopped_at is null
        and public.sms_driver_matches(people.id, chosen_markets, chosen_status)');

-- ---------------------------------------------------------------- preview and save

-- Tells the new app that this database applied the filters.
select pg_temp.patch('public.admin_sms_preview(text, jsonb)',
  '  return jsonb_build_object(''count'', total, ''names'', names);',
  '  if public.sms_audience_filtered(audience) then
    return jsonb_build_object(
      ''count'', total,
      ''names'', names,
      ''market_ids'', to_jsonb(public.sms_audience_markets(audience)),
      ''driver_status'', public.sms_audience_driver_status(audience)
    );
  end if;
  return jsonb_build_object(''count'', total, ''names'', names);');

select pg_temp.patch('public.admin_save_sms_campaign(text, text, jsonb, timestamptz, boolean)',
  '  if total > 1 and not coalesce(confirmed, false) then
    raise exception ''confirm send'';
  end if;',
  '  if total > 1 and not coalesce(confirmed, false) then
    raise exception ''confirm send'';
  end if;
  if public.sms_audience_filtered(audience) then
    if not coalesce(confirmed, false) then
      raise exception ''confirm send'';
    end if;
    -- One stored form, so the same choice in another order is a duplicate.
    audience := jsonb_build_object(
      ''kind'', kind,
      ''market_ids'', to_jsonb(public.sms_audience_markets(audience)),
      ''driver_status'', public.sms_audience_driver_status(audience)
    );
  end if;');
select pg_temp.patch('public.admin_save_sms_campaign(text, text, jsonb, timestamptz, boolean)',
  '    jsonb_build_object(''purpose'', purpose, ''kind'', kind, ''count'', total)',
  '    jsonb_build_object(''purpose'', purpose, ''kind'', kind, ''count'', total)
      || case when public.sms_audience_filtered(audience)
        then jsonb_build_object(''market_ids'', audience -> ''market_ids'', ''driver_status'', audience -> ''driver_status'')
        else ''{}''::jsonb end');

-- ---------------------------------------------------------------- send time

-- Every row here was just chosen by sms_audience_rows. For a filtered driver
-- campaign the dispatcher is told the person belongs to that driver audience,
-- including applicants whose profile role is still customer. The earlier
-- dispatcher then sends to the same people. Consent, opt-out, suspension, and
-- lane are still reported as they are.
select pg_temp.patch('public.sms_campaign_recipients(uuid)',
  '  item public.sms_campaigns%rowtype;',
  '  item public.sms_campaigns%rowtype;
  filtered boolean;');
select pg_temp.patch('public.sms_campaign_recipients(uuid)',
  '  if item.id is null then
    return;
  end if;',
  '  if item.id is null then
    return;
  end if;
  filtered := public.sms_audience_filtered(item.audience)
    and coalesce(item.audience ->> ''kind'', '''') in (''drivers'', ''online_drivers'');');
select pg_temp.patch('public.sms_campaign_recipients(uuid)',
  '    case when profiles.id is null then ''manual'' else profiles.role::text end,
    (
      profiles.role::text = ''driver''
      and drivers.status::text in (''active'', ''approved_new'')
      and drivers.driving_stopped_at is null
    ),',
  '    case when profiles.id is null then ''manual'' when filtered then ''driver'' else profiles.role::text end,
    case when filtered then true else (
      profiles.role::text = ''driver''
      and drivers.status::text in (''active'', ''approved_new'')
      and drivers.driving_stopped_at is null
    ) end,');

-- Only the security definer SMS functions call these.
revoke all on function
  public.sms_audience_filtered(jsonb), public.sms_audience_markets(jsonb),
  public.sms_audience_driver_status(jsonb), public.sms_driver_matches(uuid, uuid[], text)
from public, anon, authenticated, service_role;

drop function pg_temp.patch(regprocedure, text, text);
