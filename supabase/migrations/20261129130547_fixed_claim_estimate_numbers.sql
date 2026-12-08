-- Existing estimate numbers and issued documents are retained, including legacy conflicts.
create table app_private.claim_estimate_sequences (
  tenant_id uuid not null,
  estimate_year integer not null,
  last_value bigint not null,
  primary key (tenant_id, estimate_year)
);

create table app_private.claim_estimate_number_reservations (
  tenant_id uuid not null,
  estimate_number text not null,
  claim_id uuid not null,
  reserved_at timestamptz not null default clock_timestamp(),
  primary key (tenant_id, estimate_number),
  unique (tenant_id, claim_id)
);

alter table app_private.claim_estimate_sequences enable row level security;
alter table app_private.claim_estimate_number_reservations enable row level security;
revoke all on app_private.claim_estimate_sequences, app_private.claim_estimate_number_reservations from public, anon, authenticated;

create index idx_claim_estimate_number_lookup
on public.insurance_claims (tenant_id, upper(btrim(claim_estimate_number)))
where claim_estimate_number is not null;

create function app_private.claim_estimate_number_state(p_claim_id uuid, p_reserve boolean)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_claim public.insurance_claims;
  v_number text;
  v_normalized text;
  v_year integer;
  v_year_label text;
  v_prior bigint;
  v_next bigint;
  v_duplicate boolean;
begin
  if auth.uid() is null or not exists (
    select 1 from public.profiles p where p.user_id = auth.uid()
      and p.tenant_id = public.get_user_tenant_id()
      and p.account_status = 'active' and p.disabled_at is null
      and p.role::text in ('admin', 'manager', 'insurance', 'supervisor')
  ) then
    raise exception 'CLAIM_NOT_FOUND_OR_FORBIDDEN';
  end if;

  if p_reserve then
    select * into v_claim from public.insurance_claims c
      where c.id = p_claim_id and c.tenant_id = public.get_user_tenant_id() and c.deleted_at is null
      for update;
  else
    select * into v_claim from public.insurance_claims c
      where c.id = p_claim_id and c.tenant_id = public.get_user_tenant_id() and c.deleted_at is null;
  end if;
  if not found then raise exception 'CLAIM_NOT_FOUND_OR_FORBIDDEN'; end if;
  v_number := nullif(btrim(v_claim.claim_estimate_number), '');

  if v_number is null and p_reserve then
    v_year := extract(year from coalesce(v_claim.estimate_date, (v_claim.created_at at time zone 'Asia/Muscat')::date,
      (clock_timestamp() at time zone 'Asia/Muscat')::date))::integer;
    v_year_label := right(v_year::text, 2);
    -- Include numbers on old archived/soft-deleted claims and existing estimate audit rows.
    -- Both current and historic ALW numbers stay reserved.
    select coalesce(max(split_part(n.value, '-', 3)::bigint), 0) into v_prior
    from (
      select upper(btrim(c.claim_estimate_number)) as value
      from public.insurance_claims c where c.tenant_id = v_claim.tenant_id
        and c.claim_estimate_number is not null
      union all
      select upper(btrim(a.details->>'estimate_number')) as value
      from public.claim_audit_logs a where a.tenant_id = v_claim.tenant_id
        and a.category = 'claim_estimate'
    ) n
    where n.value ~ ('^ALW-' || v_year_label || '-[0-9]{1,15}$');

    insert into app_private.claim_estimate_sequences as s (tenant_id, estimate_year, last_value)
    values (v_claim.tenant_id, v_year, v_prior + 1)
    on conflict (tenant_id, estimate_year) do update
      set last_value = greatest(s.last_value + 1, excluded.last_value)
    returning last_value into v_next;
    v_number := 'ALW-' || v_year_label || '-' || lpad(v_next::text, greatest(5, length(v_next::text)), '0');

    insert into app_private.claim_estimate_number_reservations (tenant_id, estimate_number, claim_id)
    values (v_claim.tenant_id, v_number, v_claim.id);
    update public.insurance_claims set claim_estimate_number = v_number
    where id = v_claim.id and tenant_id = v_claim.tenant_id;
  end if;

  v_normalized := upper(v_number);
  v_duplicate := v_number is not null and exists (
    select 1 from public.insurance_claims c
    where c.tenant_id = v_claim.tenant_id
      and c.id <> v_claim.id and c.claim_estimate_number is not null
      and upper(btrim(c.claim_estimate_number)) = v_normalized
  );
  return jsonb_build_object('number', v_number, 'historical_conflict', v_duplicate);
end;
$function$;

revoke all on function app_private.claim_estimate_number_state(uuid, boolean) from public, anon, authenticated;
grant usage on schema app_private to authenticated;
grant execute on function app_private.claim_estimate_number_state(uuid, boolean) to authenticated;

create function public.get_claim_estimate_number_state(p_claim_id uuid)
returns jsonb language sql security invoker set search_path = ''
as $$ select app_private.claim_estimate_number_state(p_claim_id, false); $$;

create function public.reserve_claim_estimate_number(p_claim_id uuid)
returns jsonb language sql security invoker set search_path = ''
as $$ select app_private.claim_estimate_number_state(p_claim_id, true); $$;

revoke all on function public.get_claim_estimate_number_state(uuid), public.reserve_claim_estimate_number(uuid) from public, anon;
grant execute on function public.get_claim_estimate_number_state(uuid), public.reserve_claim_estimate_number(uuid) to authenticated;

create function app_private.guard_claim_estimate_number()
returns trigger language plpgsql security definer set search_path = ''
as $function$
begin
  if tg_op = 'INSERT' then
    if new.claim_estimate_number is not null then raise exception 'CLAIM_ESTIMATE_NUMBER_NOT_RESERVED'; end if;
    return new;
  end if;

  if old.claim_estimate_number is distinct from new.claim_estimate_number then
    if nullif(btrim(old.claim_estimate_number), '') is not null then
      raise exception 'CLAIM_ESTIMATE_NUMBER_IMMUTABLE';
    end if;
    if new.claim_estimate_number is null or not exists (
      select 1 from app_private.claim_estimate_number_reservations r
      where r.claim_id = new.id and r.tenant_id = new.tenant_id
        and r.estimate_number = new.claim_estimate_number
    ) then
      raise exception 'CLAIM_ESTIMATE_NUMBER_NOT_RESERVED';
    end if;
  end if;
  if old.claim_estimate_generated_at is distinct from new.claim_estimate_generated_at then
    if nullif(btrim(new.claim_estimate_number), '') is null then
      raise exception 'CLAIM_ESTIMATE_NUMBER_NOT_RESERVED';
    end if;
    if exists (
      select 1 from public.insurance_claims c
      where c.tenant_id = new.tenant_id and c.id <> new.id
        and c.claim_estimate_number is not null
        and upper(btrim(c.claim_estimate_number)) = upper(btrim(new.claim_estimate_number))
    ) then
      raise exception 'CLAIM_ESTIMATE_HISTORICAL_NUMBER_CONFLICT';
    end if;
  end if;
  return new;
end;
$function$;

revoke all on function app_private.guard_claim_estimate_number() from public, anon, authenticated;
create trigger guard_claim_estimate_number
before insert or update of claim_estimate_number, claim_estimate_generated_at on public.insurance_claims
for each row execute function app_private.guard_claim_estimate_number();
