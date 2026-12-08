-- A reversal retires the replacement, preserves both issuance records, and
-- appends financial revisions to the original invoice without allocating a number.
create table app_private.insurance_invoice_same_number_amendments (
  original_invoice_id uuid not null references app_private.insurance_invoice_replacements(original_invoice_id),
  tenant_id uuid not null,
  revision integer not null check (revision > 0),
  amendment_number text not null,
  reason text not null check (char_length(reason) between 4 and 1000),
  before_snapshot jsonb not null,
  after_snapshot jsonb not null,
  corrected_by uuid not null,
  created_at timestamptz not null default clock_timestamp(),
  primary key (original_invoice_id, revision),
  unique (tenant_id, amendment_number)
);

create table app_private.insurance_invoice_replacement_reversals (
  original_invoice_id uuid primary key,
  revision integer not null default 1 check (revision = 1),
  confirmed_unshared_unposted_unreported boolean not null check (confirmed_unshared_unposted_unreported),
  foreign key (original_invoice_id, revision)
    references app_private.insurance_invoice_same_number_amendments(original_invoice_id, revision)
);

-- This private, single-use permit matches both financial snapshots, the actor
-- and the exact row in the correcting transaction. No client can grant it.
create table app_private.insurance_invoice_same_number_write_permits (
  invoice_id uuid primary key,
  transaction_id xid8 not null,
  actor_id uuid not null,
  old_status text not null,
  before_snapshot jsonb not null,
  after_snapshot jsonb not null
);

alter table app_private.insurance_invoice_same_number_amendments enable row level security;
alter table app_private.insurance_invoice_replacement_reversals enable row level security;
alter table app_private.insurance_invoice_same_number_write_permits enable row level security;
revoke all on app_private.insurance_invoice_same_number_amendments,
  app_private.insurance_invoice_replacement_reversals,
  app_private.insurance_invoice_same_number_write_permits from public, anon, authenticated;

create function app_private.insurance_invoice_financial_snapshot(p_invoice public.insurance_invoices)
returns jsonb
language sql immutable set search_path = ''
as $function$
  select jsonb_build_object('items', p_invoice.items, 'subtotal', p_invoice.subtotal,
    'vat', p_invoice.vat, 'total', p_invoice.total);
$function$;

-- Keep the existing issuance validation as the INSERT trigger. The separate
-- UPDATE trigger retains its protections and handles the audited write permit.
drop trigger trg_guard_insurance_invoice_claims on public.insurance_invoices;
create trigger trg_guard_insurance_invoice_claims
before insert on public.insurance_invoices
for each row execute function app_private.guard_insurance_invoice_claims();

create function app_private.guard_insurance_invoice_claim_updates()
returns trigger
language plpgsql security definer set search_path = ''
as $function$
begin
  if (old.tenant_id, old.claim_id, old.covered_claim_ids, old.idempotency_key)
    is distinct from (new.tenant_id, new.claim_id, new.covered_claim_ids, new.idempotency_key) then
    raise exception 'INSURANCE_INVOICE_CLAIMS_IMMUTABLE';
  end if;

  if new.status = 'issued' and old.status in ('issued', 'cancelled')
    and (old.status = 'cancelled' or (old.total, old.subtotal, old.vat, old.items)
      is distinct from (new.total, new.subtotal, new.vat, new.items))
    and (to_jsonb(new) - array['status', 'items', 'subtotal', 'vat', 'total', 'updated_at'])
      = (to_jsonb(old) - array['status', 'items', 'subtotal', 'vat', 'total', 'updated_at']) then
    delete from app_private.insurance_invoice_same_number_write_permits p
    where p.invoice_id = old.id and p.transaction_id = pg_current_xact_id_if_assigned()
      and p.actor_id = auth.uid() and p.old_status = old.status
      and p.before_snapshot = app_private.insurance_invoice_financial_snapshot(old)
      and p.after_snapshot = app_private.insurance_invoice_financial_snapshot(new);
    if found then return new; end if;
  end if;

  if (old.total, old.subtotal, old.vat, old.items, old.insurance_company_id, old.insurance_company_name, old.lpo_number)
    is distinct from (new.total, new.subtotal, new.vat, new.items, new.insurance_company_id,
      new.insurance_company_name, new.lpo_number)
    and exists (
      select 1 from app_private.insurance_invoice_claim_evidence e
      where e.invoice_id = old.id and e.tenant_id = old.tenant_id
    ) then
    raise exception 'INSURANCE_INVOICE_BILLING_EVIDENCE_IMMUTABLE' using errcode = '23514';
  end if;
  if lower(old.status) in ('cancelled', 'canceled', 'void', 'deleted')
    and lower(new.status) not in ('cancelled', 'canceled', 'void', 'deleted') then
    raise exception 'INSURANCE_INVOICE_REACTIVATION_REQUIRES_REVIEW';
  end if;
  return new;
end;
$function$;

create trigger trg_guard_insurance_invoice_claim_updates
before update of tenant_id, claim_id, covered_claim_ids, idempotency_key, status,
  total, subtotal, vat, items, insurance_company_id, insurance_company_name, lpo_number on public.insurance_invoices
for each row execute function app_private.guard_insurance_invoice_claim_updates();

create function app_private.insurance_invoice_unshared_blocker(
  p_invoice public.insurance_invoices,
  p_allow_cancelled boolean
)
returns text
language plpgsql stable set search_path = ''
as $function$
begin
  if coalesce(cardinality(p_invoice.covered_claim_ids), 0) > 0 or p_invoice.idempotency_key like 'group:%' then
    return 'INSURANCE_INVOICE_CORRECTION_GROUPED';
  end if;
  if coalesce(p_invoice.paid_amount, 0) <> 0
    or coalesce(p_invoice.settlement_discount_amount, 0) <> 0
    or p_invoice.last_payment_date is not null
    or exists (
      select 1 from public.claim_payments p
      where p.tenant_id = p_invoice.tenant_id
        and (p.offset_against_invoice_id = p_invoice.id or p.claim_id = p_invoice.claim_id)
        and p.status::text in ('pending', 'cleared')
    ) then
    return 'INSURANCE_INVOICE_CORRECTION_SETTLEMENT';
  end if;
  if p_invoice.status is null or (
    p_invoice.status not in ('issued', 'overdue')
    and not (p_allow_cancelled and p_invoice.status = 'cancelled')
  ) then
    return 'INSURANCE_INVOICE_CORRECTION_STATUS';
  end if;
  if exists (
    select 1 from public.accounting_source_links l
    where l.tenant_id = p_invoice.tenant_id and l.source_type = 'insurance_invoice'
      and l.source_id = p_invoice.id
  ) or exists (
    select 1 from public.accounting_journal_entries j
    where j.tenant_id = p_invoice.tenant_id and j.source_type = 'insurance_invoice'
      and j.source_identifier in (p_invoice.id::text, p_invoice.invoice_number)
  ) or exists (
    select 1 from public.accounting_periods p
    where p.tenant_id = p_invoice.tenant_id and p.status in ('closed', 'locked')
      and (
        coalesce(p_invoice.invoice_date, timezone('Asia/Muscat', p_invoice.issued_at)::date)
          between p.start_date and p.end_date
        or timezone('Asia/Muscat', statement_timestamp())::date between p.start_date and p.end_date
      )
  ) then
    return 'INSURANCE_INVOICE_CORRECTION_POSTED';
  end if;
  if exists (
    select 1 from public.message_logs m
    where m.tenant_id = p_invoice.tenant_id
      and m.invoice_id in (p_invoice.id::text, p_invoice.invoice_number)
      and m.status in ('queued', 'pending', 'sent', 'delivered', 'read', 'accepted')
  ) or exists (
    select 1 from public.payment_links p
    where p.tenant_id = p_invoice.tenant_id and p.source_type = 'insurance_invoice'
      and p.source_id = p_invoice.id
  ) then
    return 'INSURANCE_INVOICE_CORRECTION_SHARED';
  end if;
  return null;
end;
$function$;

-- Preserve the ordinary replacement path and its existing error precedence.
create or replace function app_private.insurance_invoice_correction_blocker(p_invoice public.insurance_invoices)
returns text
language plpgsql stable set search_path = ''
as $function$
begin
  if exists (
    select 1 from app_private.insurance_invoice_replacements r
    where r.original_invoice_id = p_invoice.id
  ) then
    return 'INSURANCE_INVOICE_CORRECTION_ALREADY_REPLACED';
  end if;
  return app_private.insurance_invoice_unshared_blocker(p_invoice, false);
end;
$function$;

create function app_private.get_insurance_invoice_same_number_context(p_invoice_id uuid)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $function$
declare
  v_tenant uuid := public.get_user_tenant_id();
  v_role text;
  v_original public.insurance_invoices%rowtype;
  v_replacement public.insurance_invoices%rowtype;
  v_claim public.insurance_claims%rowtype;
  v_evidence record;
  v_lineage app_private.insurance_invoice_replacements%rowtype;
  v_reversed boolean;
  v_active_id uuid;
  v_mode text;
  v_reason text;
  v_subtotal numeric;
  v_replacement_context jsonb;
  v_history jsonb;
begin
  select p.role::text into v_role from public.profiles p
  where p.user_id = auth.uid() and p.tenant_id = v_tenant
    and p.account_status = 'active' and p.disabled_at is null;
  if v_role is null or v_role not in ('admin', 'manager', 'accountant', 'insurance') then
    raise exception 'INSURANCE_INVOICE_CORRECTION_FORBIDDEN' using errcode = '42501';
  end if;

  select * into v_original from public.insurance_invoices i
  where i.id = p_invoice_id and i.tenant_id = v_tenant;
  if not found then raise exception 'INSURANCE_INVOICE_CORRECTION_NOT_FOUND'; end if;

  select * into v_lineage from app_private.insurance_invoice_replacements r
  where r.original_invoice_id = p_invoice_id and r.tenant_id = v_tenant;
  if not found then
    return jsonb_build_object('mode', null, 'reason', null, 'subtotal', null, 'replacement', null, 'amendments', '[]'::jsonb);
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
    'amendment_number', a.amendment_number, 'created_at', a.created_at,
    'reason', a.reason, 'before', a.before_snapshot, 'after', a.after_snapshot
  ) order by a.revision desc), '[]'::jsonb) into v_history
  from app_private.insurance_invoice_same_number_amendments a
  where a.original_invoice_id = p_invoice_id and a.tenant_id = v_tenant;

  select * into v_replacement from public.insurance_invoices i
  where i.id = v_lineage.replacement_invoice_id and i.tenant_id = v_tenant
    and i.claim_id = v_original.claim_id;
  select exists (
    select 1 from app_private.insurance_invoice_replacement_reversals r where r.original_invoice_id = p_invoice_id
  ) into v_reversed;

  if v_role = 'insurance' then
    v_reason := 'INSURANCE_INVOICE_CORRECTION_FORBIDDEN';
  elsif v_replacement.id is null or v_replacement.id = v_original.id
    or v_original.invoice_number = v_replacement.invoice_number
    or nullif(btrim(v_original.invoice_number), '') is null
    or nullif(btrim(v_replacement.invoice_number), '') is null
    or not exists (
      select 1 from app_private.insurance_invoice_claim_evidence e
      where e.invoice_id = v_original.id and e.claim_id = v_original.claim_id and e.tenant_id = v_tenant
    ) or not exists (
      select 1 from app_private.insurance_invoice_claim_evidence e
      where e.invoice_id = v_replacement.id and e.claim_id = v_original.claim_id and e.tenant_id = v_tenant
    ) then
    v_reason := 'INSURANCE_INVOICE_CORRECTION_NOT_ELIGIBLE';
  elsif (not v_reversed and v_original.status = 'cancelled' and v_replacement.status in ('issued', 'overdue'))
    or (v_reversed and v_original.status = 'issued' and v_replacement.status = 'cancelled') then
    v_mode := case when v_reversed then 'amend' else 'reverse' end;
    v_active_id := case when v_reversed then v_original.id else v_replacement.id end;
  else
    v_reason := 'INSURANCE_INVOICE_CORRECTION_STATUS';
  end if;

  if v_mode is not null then
    v_reason := coalesce(
      app_private.insurance_invoice_unshared_blocker(v_original, not v_reversed),
      app_private.insurance_invoice_unshared_blocker(v_replacement, v_reversed)
    );
    if v_reason is null and (nullif(btrim(v_original.pdf_url), '') is not null
      or nullif(btrim(v_replacement.pdf_url), '') is not null) then
      v_reason := 'INSURANCE_INVOICE_CORRECTION_ARCHIVED';
    end if;
    if v_reason is null and exists (
      select 1 from public.insurance_invoices i
      where i.tenant_id = v_tenant and i.id <> v_active_id
        and lower(coalesce(i.status, 'issued')) not in ('cancelled', 'canceled', 'void', 'deleted')
        and (i.claim_id = v_original.claim_id or i.covered_claim_ids @> array[v_original.claim_id]
          or (i.idempotency_key like 'group:%'
            and v_original.claim_id::text = any(string_to_array(split_part(i.idempotency_key, ':', 3), ','))))
    ) then
      v_reason := 'INSURANCE_INVOICE_CORRECTION_ACTIVE_CONFLICT';
    end if;
    if v_reason is null then
      begin
        select * into strict v_evidence
        from app_private.insurance_claim_billing_evidence(v_tenant, v_original.claim_id);
        select * into strict v_claim from public.insurance_claims c
        where c.tenant_id = v_tenant and c.id = v_original.claim_id;
        if v_claim.status = 'paid' or v_claim.paid_at is not null then
          v_reason := 'INSURANCE_INVOICE_CORRECTION_SETTLEMENT';
        elsif v_original.lpo_number is distinct from v_evidence.lpo_number
          or v_replacement.lpo_number is distinct from v_evidence.lpo_number then
          v_reason := 'INSURANCE_INVOICE_CORRECTION_LPO_CHANGED';
        elsif v_claim.insurance_company_id is distinct from v_original.insurance_company_id
          or v_claim.insurance_company_id is distinct from v_replacement.insurance_company_id
          or (v_claim.insurance_company_id is null and (
            lower(btrim(coalesce(v_claim.insurance_company, ''))) is distinct from lower(btrim(v_original.insurance_company_name))
            or lower(btrim(coalesce(v_claim.insurance_company, ''))) is distinct from lower(btrim(v_replacement.insurance_company_name))
          )) then
          v_reason := 'INSURANCE_INVOICE_COMPANY_MISMATCH';
        else
          v_subtotal := v_evidence.approved_total;
        end if;
      exception when raise_exception then
        v_reason := sqlerrm;
      end;
    end if;
  end if;

  if v_reason is not null then v_mode := null; end if;
  if v_mode = 'reverse' then
    v_replacement_context := jsonb_build_object('id', v_replacement.id,
      'invoice_number', v_replacement.invoice_number, 'updated_at', v_replacement.updated_at,
      'items', v_replacement.items);
  end if;
  return jsonb_build_object('mode', v_mode, 'reason', v_reason, 'subtotal', v_subtotal,
    'replacement', v_replacement_context, 'amendments', v_history);
end;
$function$;

create function app_private.correct_insurance_invoice_same_number(
  p_invoice_id uuid,
  p_expected_updated_at timestamptz,
  p_expected_replacement_updated_at timestamptz,
  p_reason text,
  p_items jsonb,
  p_confirm_unshared boolean
)
returns jsonb
language plpgsql security definer set search_path = ''
as $function$
declare
  v_tenant uuid := public.get_user_tenant_id();
  v_actor uuid := auth.uid();
  v_claim_id uuid;
  v_replacement_id uuid;
  v_original public.insurance_invoices%rowtype;
  v_replacement public.insurance_invoices%rowtype;
  v_saved public.insurance_invoices%rowtype;
  v_context jsonb;
  v_mode text;
  v_reason text := regexp_replace(coalesce(p_reason, ''), '^[[:space:]]+|[[:space:]]+$', '', 'g');
  v_item jsonb;
  v_items jsonb := '[]';
  v_description text;
  v_quantity numeric;
  v_price numeric;
  v_subtotal numeric := 0;
  v_vat numeric;
  v_before jsonb;
  v_after jsonb;
  v_revision integer;
  v_amendment_number text;
  v_now timestamptz;
begin
  if v_actor is null or not exists (
    select 1 from public.profiles p
    where p.user_id = v_actor and p.tenant_id = v_tenant
      and p.account_status = 'active' and p.disabled_at is null
      and p.role::text in ('admin', 'manager', 'accountant')
  ) then
    raise exception 'INSURANCE_INVOICE_CORRECTION_FORBIDDEN' using errcode = '42501';
  end if;
  if p_confirm_unshared is distinct from true then
    raise exception 'INSURANCE_INVOICE_CORRECTION_ATTESTATION_REQUIRED';
  end if;
  if char_length(v_reason) not between 4 and 1000 then
    raise exception 'INSURANCE_INVOICE_CORRECTION_REASON_REQUIRED';
  end if;
  if jsonb_typeof(p_items) is distinct from 'array' then
    raise exception 'INSURANCE_INVOICE_CORRECTION_ITEMS_INVALID';
  end if;
  if jsonb_array_length(p_items) not between 1 and 100 then
    raise exception 'INSURANCE_INVOICE_CORRECTION_ITEMS_INVALID';
  end if;
  for v_item in select value from jsonb_array_elements(p_items) loop
    if jsonb_typeof(v_item) is distinct from 'object'
      or jsonb_typeof(v_item->'description') is distinct from 'string'
      or jsonb_typeof(v_item->'quantity') is distinct from 'number'
      or jsonb_typeof(v_item->'unit_price') is distinct from 'number' then
      raise exception 'INSURANCE_INVOICE_CORRECTION_ITEMS_INVALID';
    end if;
    v_description := regexp_replace(v_item->>'description', '^[[:space:]]+|[[:space:]]+$', '', 'g');
    v_quantity := (v_item->>'quantity')::numeric;
    v_price := (v_item->>'unit_price')::numeric;
    if char_length(v_description) not between 1 and 500
      or v_quantity <= 0 or v_quantity > 999999.999 or v_quantity <> round(v_quantity, 3)
      or v_price < 0 or v_price > 999999999.999 or v_price <> round(v_price, 3) then
      raise exception 'INSURANCE_INVOICE_CORRECTION_ITEMS_INVALID';
    end if;
    v_items := v_items || jsonb_build_array(jsonb_build_object(
      'description', v_description, 'quantity', v_quantity, 'unit_price', v_price
    ));
    v_subtotal := v_subtotal + round(v_quantity * v_price, 3);
  end loop;

  select i.claim_id into v_claim_id from public.insurance_invoices i
  where i.id = p_invoice_id and i.tenant_id = v_tenant;
  if not found then raise exception 'INSURANCE_INVOICE_CORRECTION_NOT_FOUND'; end if;
  perform pg_advisory_xact_lock(hashtextextended('insurance-invoice-claim:' || v_tenant || ':' || v_claim_id, 0));
  select r.replacement_invoice_id into v_replacement_id
  from app_private.insurance_invoice_replacements r
  where r.original_invoice_id = p_invoice_id and r.tenant_id = v_tenant;
  if not found then raise exception 'INSURANCE_INVOICE_CORRECTION_NOT_ELIGIBLE'; end if;

  perform 1 from public.insurance_invoices i
  where i.tenant_id = v_tenant and i.id in (p_invoice_id, v_replacement_id)
  order by i.id for update;
  select * into v_original from public.insurance_invoices i
  where i.id = p_invoice_id and i.tenant_id = v_tenant;
  select * into v_replacement from public.insurance_invoices i
  where i.id = v_replacement_id and i.tenant_id = v_tenant;
  if v_original.claim_id is distinct from v_claim_id
    or v_original.updated_at is distinct from p_expected_updated_at or p_expected_updated_at is null then
    raise exception 'INSURANCE_INVOICE_CORRECTION_STALE';
  end if;

  perform 1 from public.insurance_claims c where c.id = v_claim_id and c.tenant_id = v_tenant for share;
  -- Period status cannot change while the eligibility check and write run.
  perform 1 from public.accounting_periods p where p.tenant_id = v_tenant and (
    coalesce(v_original.invoice_date, timezone('Asia/Muscat', v_original.issued_at)::date) between p.start_date and p.end_date
    or coalesce(v_replacement.invoice_date, timezone('Asia/Muscat', v_replacement.issued_at)::date) between p.start_date and p.end_date
    or timezone('Asia/Muscat', statement_timestamp())::date between p.start_date and p.end_date
  ) order by p.start_date for share;
  v_context := app_private.get_insurance_invoice_same_number_context(p_invoice_id);
  v_mode := v_context->>'mode';
  if v_mode is null then
    raise exception '%', coalesce(v_context->>'reason', 'INSURANCE_INVOICE_CORRECTION_NOT_ELIGIBLE');
  end if;
  if (v_mode = 'reverse' and (
     p_expected_replacement_updated_at is null or v_replacement.updated_at is distinct from p_expected_replacement_updated_at
    )) or (v_mode = 'amend' and p_expected_replacement_updated_at is not null) then
    raise exception 'INSURANCE_INVOICE_CORRECTION_STALE';
  end if;
  if v_subtotal is distinct from (v_context->>'subtotal')::numeric then
    raise exception 'INSURANCE_INVOICE_AMOUNT_MISMATCH';
  end if;
  v_vat := app_private.insurance_invoice_vat(v_subtotal);
  v_before := app_private.insurance_invoice_financial_snapshot(v_original);
  v_after := jsonb_build_object('items', v_items, 'subtotal', v_subtotal, 'vat', v_vat, 'total', v_subtotal + v_vat);
  if v_mode = 'amend' and v_before = v_after then
    raise exception 'INSURANCE_INVOICE_CORRECTION_NO_CHANGE';
  end if;

  select coalesce(max(a.revision), 0) + 1 into v_revision
  from app_private.insurance_invoice_same_number_amendments a where a.original_invoice_id = p_invoice_id;
  v_amendment_number := v_original.invoice_number || '-A' || case when v_revision < 10 then '0' else '' end || v_revision::text;
  v_now := clock_timestamp();
  if v_mode = 'reverse' then
    update public.insurance_invoices
    set status = 'cancelled', updated_at = v_now
    where id = v_replacement.id and tenant_id = v_tenant
    returning * into v_saved;
    if not found or v_saved.status is distinct from 'cancelled'
      or v_saved.invoice_number is distinct from v_replacement.invoice_number
      or app_private.insurance_invoice_financial_snapshot(v_saved)
        is distinct from app_private.insurance_invoice_financial_snapshot(v_replacement) then
      raise exception 'INSURANCE_INVOICE_CORRECTION_NOT_CONFIRMED';
    end if;
  end if;

  insert into app_private.insurance_invoice_same_number_write_permits (
    invoice_id, transaction_id, actor_id, old_status, before_snapshot, after_snapshot
  ) values (p_invoice_id, pg_current_xact_id(), v_actor, v_original.status, v_before, v_after);

  update public.insurance_invoices
  set status = 'issued', items = v_items, subtotal = v_subtotal, vat = v_vat,
      total = v_subtotal + v_vat, updated_at = v_now
  where id = p_invoice_id and tenant_id = v_tenant returning * into v_saved;

  if not found or v_saved.status is distinct from 'issued'
    or (v_saved.id, v_saved.invoice_number, v_saved.invoice_date, v_saved.issued_at)
       is distinct from (v_original.id, v_original.invoice_number, v_original.invoice_date, v_original.issued_at)
    or app_private.insurance_invoice_financial_snapshot(v_saved) is distinct from v_after
    or exists (select 1 from app_private.insurance_invoice_same_number_write_permits p where p.invoice_id = p_invoice_id) then
    raise exception 'INSURANCE_INVOICE_CORRECTION_NOT_CONFIRMED';
  end if;

  insert into app_private.insurance_invoice_same_number_amendments (
    original_invoice_id, tenant_id, revision, amendment_number, reason, before_snapshot, after_snapshot, corrected_by, created_at
  ) values (p_invoice_id, v_tenant, v_revision, v_amendment_number, v_reason, v_before, v_after, v_actor, v_now);
  if v_mode = 'reverse' then
    insert into app_private.insurance_invoice_replacement_reversals (
      original_invoice_id, revision, confirmed_unshared_unposted_unreported
    ) values (p_invoice_id, v_revision, p_confirm_unshared);
  end if;

  insert into public.claim_audit_logs (tenant_id, claim_id, action, details, user_id)
  values (v_tenant, v_claim_id, case when v_mode = 'reverse' then 'insurance_invoice_replacement_reversed'
    else 'insurance_invoice_amended_same_number' end, jsonb_build_object(
    'invoice_id', p_invoice_id, 'invoice_number', v_original.invoice_number,
    'replacement_invoice_id', v_replacement.id, 'replacement_invoice_number', v_replacement.invoice_number,
    'amendment_number', v_amendment_number, 'reason', v_reason, 'before', v_before, 'after', v_after,
    'confirmed_unshared_unposted_unreported', true
  ), v_actor);

  return jsonb_build_object('id', p_invoice_id, 'invoice_number', v_saved.invoice_number,
    'status', v_saved.status, 'claim_id', v_claim_id, 'amendment_number', v_amendment_number,
    'cancelled_replacement_id', case when v_mode = 'reverse' then v_replacement.id end,
    'cancelled_replacement_number', case when v_mode = 'reverse' then v_replacement.invoice_number end);
end;
$function$;

create or replace function app_private.guard_replaced_insurance_invoice_accounting_link()
returns trigger
language plpgsql security definer set search_path = ''
as $function$
declare
  v_status text;
begin
  if new.source_type is distinct from 'insurance_invoice' then return new; end if;
  if tg_op = 'UPDATE' then
    if (new.tenant_id, new.source_type, new.source_id) is not distinct from
       (old.tenant_id, old.source_type, old.source_id) then return new; end if;
  end if;
  -- Serialize against reversal and amendments, and leave all recorded
  -- lineage and existing links untouched.
  select i.status into v_status from public.insurance_invoices i
  where i.tenant_id = new.tenant_id and i.id = new.source_id for key share;
  if exists (
    select 1
    from app_private.insurance_invoice_replacements r
    left join app_private.insurance_invoice_replacement_reversals x using (original_invoice_id)
    where r.tenant_id = new.tenant_id and (
      (r.original_invoice_id = new.source_id and (x.original_invoice_id is null
        or lower(coalesce(v_status, 'cancelled')) in ('cancelled', 'canceled', 'void', 'deleted')))
      or (r.replacement_invoice_id = new.source_id and x.original_invoice_id is not null)
    )
  ) then
    raise exception 'ACCOUNTING_ENTRY_HAS_INELIGIBLE_SOURCE';
  end if;
  return new;
end;
$function$;

-- These sources use polymorphic references without invoice foreign keys.
-- Serialize new reliance on an invoice in the existing replacement lineage.
create function app_private.lock_insurance_invoice_reliance(
  p_tenant_id uuid,
  p_invoice_id uuid,
  p_invoice_number text
)
returns void
language plpgsql set search_path = ''
as $function$
declare
  v_invoice_id uuid;
  v_before timestamptz;
  v_after timestamptz;
  v_status text;
begin
  select i.id, i.updated_at into v_invoice_id, v_before
  from public.insurance_invoices i
  where i.tenant_id = p_tenant_id and (i.id = p_invoice_id or i.invoice_number = p_invoice_number)
    and exists (
      select 1 from app_private.insurance_invoice_replacements r
      where r.tenant_id = i.tenant_id and i.id in (r.original_invoice_id, r.replacement_invoice_id)
    )
  order by (i.id = p_invoice_id) desc nulls last
  limit 1;
  if not found then return; end if;

  select i.updated_at, i.status into v_after, v_status
  from public.insurance_invoices i
  where i.id = v_invoice_id and i.tenant_id = p_tenant_id for key share;
  if not found or v_before is distinct from v_after then
    raise exception 'INSURANCE_INVOICE_CORRECTION_STALE';
  end if;
  if lower(coalesce(v_status, 'cancelled')) in ('cancelled', 'canceled', 'void', 'deleted')
    and exists (
      select 1 from app_private.insurance_invoice_replacements r
      join app_private.insurance_invoice_replacement_reversals x using (original_invoice_id)
      where r.tenant_id = p_tenant_id and v_invoice_id in (r.original_invoice_id, r.replacement_invoice_id)
    ) then
    raise exception 'INSURANCE_INVOICE_CORRECTION_STATUS';
  end if;
end;
$function$;

create function app_private.guard_insurance_invoice_corrected_reliance()
returns trigger
language plpgsql security definer set search_path = ''
as $function$
declare
  v_reference text;
  v_invoice_id uuid;
begin
  if tg_table_name = 'payment_links' then
    if new.source_type is distinct from 'insurance_invoice' or new.source_id is null then return new; end if;
    if tg_op = 'UPDATE' then
      if (new.tenant_id, new.source_type, new.source_id)
        is not distinct from (old.tenant_id, old.source_type, old.source_id) then return new; end if;
    end if;
    perform app_private.lock_insurance_invoice_reliance(new.tenant_id, new.source_id, null);
    return new;
  end if;

  if tg_table_name = 'message_logs' then
    if new.status is null or new.status not in ('queued', 'pending', 'sent', 'delivered', 'read', 'accepted') then return new; end if;
    if tg_op = 'UPDATE' then
      if (new.tenant_id, new.invoice_id) is not distinct from (old.tenant_id, old.invoice_id)
        and old.status in ('queued', 'pending', 'sent', 'delivered', 'read', 'accepted') then return new; end if;
    end if;
    v_reference := new.invoice_id;
  else
    if new.source_type is distinct from 'insurance_invoice' then return new; end if;
    if tg_op = 'UPDATE' then
      if (new.tenant_id, new.source_type, new.source_identifier)
        is not distinct from (old.tenant_id, old.source_type, old.source_identifier) then return new; end if;
    end if;
    v_reference := new.source_identifier;
  end if;
  if v_reference is null then return new; end if;
  if v_reference ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    v_invoice_id := v_reference::uuid;
  end if;
  perform app_private.lock_insurance_invoice_reliance(new.tenant_id, v_invoice_id, v_reference);
  return new;
end;
$function$;

create trigger trg_guard_insurance_invoice_message_reliance
before insert or update of tenant_id, invoice_id, status on public.message_logs
for each row execute function app_private.guard_insurance_invoice_corrected_reliance();

create trigger trg_guard_insurance_invoice_payment_link_reliance
before insert or update of tenant_id, source_type, source_id on public.payment_links
for each row execute function app_private.guard_insurance_invoice_corrected_reliance();

create trigger trg_guard_insurance_invoice_journal_reliance
before insert or update of tenant_id, source_type, source_identifier on public.accounting_journal_entries
for each row execute function app_private.guard_insurance_invoice_corrected_reliance();

create function public.get_insurance_invoice_same_number_context(p_invoice_id uuid)
returns jsonb
language sql stable security invoker set search_path = ''
as $function$
  select app_private.get_insurance_invoice_same_number_context(p_invoice_id);
$function$;

create function public.correct_insurance_invoice_same_number(
  p_invoice_id uuid,
  p_expected_updated_at timestamptz,
  p_expected_replacement_updated_at timestamptz,
  p_reason text,
  p_items jsonb,
  p_confirm_unshared boolean
)
returns jsonb
language sql security invoker set search_path = ''
as $function$
  select app_private.correct_insurance_invoice_same_number(
    p_invoice_id, p_expected_updated_at, p_expected_replacement_updated_at, p_reason, p_items, p_confirm_unshared
  );
$function$;

revoke all on function app_private.insurance_invoice_financial_snapshot(public.insurance_invoices),
  app_private.guard_insurance_invoice_claim_updates(),
  app_private.insurance_invoice_unshared_blocker(public.insurance_invoices, boolean),
  app_private.lock_insurance_invoice_reliance(uuid, uuid, text),
  app_private.guard_insurance_invoice_corrected_reliance(),
  app_private.get_insurance_invoice_same_number_context(uuid),
  app_private.correct_insurance_invoice_same_number(uuid, timestamptz, timestamptz, text, jsonb, boolean),
  public.get_insurance_invoice_same_number_context(uuid),
  public.correct_insurance_invoice_same_number(uuid, timestamptz, timestamptz, text, jsonb, boolean)
from public, anon, authenticated;

grant execute on function app_private.get_insurance_invoice_same_number_context(uuid),
  app_private.correct_insurance_invoice_same_number(uuid, timestamptz, timestamptz, text, jsonb, boolean),
  public.get_insurance_invoice_same_number_context(uuid),
  public.correct_insurance_invoice_same_number(uuid, timestamptz, timestamptz, text, jsonb, boolean)
to authenticated;
