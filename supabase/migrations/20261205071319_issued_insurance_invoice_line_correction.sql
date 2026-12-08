-- Replacing an unshared insurance invoice keeps its original issuance evidence.
-- Neither this workflow nor its audit records operate on cash sales.
create table app_private.insurance_invoice_replacements (
  original_invoice_id uuid primary key references public.insurance_invoices(id),
  replacement_invoice_id uuid not null unique references public.insurance_invoices(id),
  tenant_id uuid not null,
  reason text not null check (char_length(reason) between 4 and 1000),
  corrected_by uuid not null,
  created_at timestamptz not null default now()
);
alter table app_private.insurance_invoice_replacements enable row level security;
revoke all on app_private.insurance_invoice_replacements from public, anon, authenticated;

create function app_private.guard_replaced_insurance_invoice_accounting_link()
returns trigger
language plpgsql security definer
set search_path = ''
as $function$
begin
  if new.source_type is distinct from 'insurance_invoice' then
    return new;
  end if;
  if tg_op = 'UPDATE' then
    if (new.tenant_id, new.source_type, new.source_id) is not distinct from
       (old.tenant_id, old.source_type, old.source_id) then
      return new;
    end if;
  end if;
  -- If correction wins the race, the link sees the committed replacement.
  -- If the link wins, the correction's blocker sees the committed link.
  perform 1 from public.insurance_invoices i
  where i.tenant_id = new.tenant_id and i.id = new.source_id
  for key share;
  if exists (
    select 1 from app_private.insurance_invoice_replacements r
    where r.tenant_id = new.tenant_id and r.original_invoice_id = new.source_id
  ) then
    raise exception 'ACCOUNTING_ENTRY_HAS_INELIGIBLE_SOURCE';
  end if;
  return new;
end;
$function$;
revoke all on function app_private.guard_replaced_insurance_invoice_accounting_link()
  from public, anon, authenticated;
create trigger trg_guard_replaced_insurance_invoice_accounting_link
before insert or update of tenant_id, source_type, source_id on public.accounting_source_links
for each row execute function app_private.guard_replaced_insurance_invoice_accounting_link();

create function app_private.insurance_invoice_correction_blocker(p_invoice public.insurance_invoices)
returns text
language plpgsql stable
set search_path = ''
as $function$
begin
  if exists (
    select 1 from app_private.insurance_invoice_replacements r
    where r.original_invoice_id = p_invoice.id
  ) then
    return 'INSURANCE_INVOICE_CORRECTION_ALREADY_REPLACED';
  end if;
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
  if p_invoice.status not in ('issued', 'overdue') or p_invoice.status is null then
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

create function app_private.get_insurance_invoice_correction_context(p_invoice_id uuid)
returns jsonb
language plpgsql stable security definer
set search_path = ''
as $function$
declare
  v_tenant uuid := public.get_user_tenant_id();
  v_role text;
  v_invoice public.insurance_invoices%rowtype;
  v_locked boolean;
  v_blocker text;
  v_subtotal numeric;
begin
  select p.role::text into v_role from public.profiles p
  where p.user_id = auth.uid() and p.tenant_id = v_tenant
    and p.account_status = 'active' and p.disabled_at is null;
  if v_role is null or v_role not in ('admin', 'manager', 'accountant', 'insurance') then
    raise exception 'INSURANCE_INVOICE_CORRECTION_FORBIDDEN' using errcode = '42501';
  end if;
  select * into v_invoice from public.insurance_invoices i
  where i.id = p_invoice_id and i.tenant_id = v_tenant;
  if not found then
    raise exception 'INSURANCE_INVOICE_CORRECTION_NOT_FOUND';
  end if;
  v_locked := exists (
    select 1 from app_private.insurance_invoice_claim_evidence e
    where e.invoice_id = v_invoice.id and e.tenant_id = v_tenant
  );
  if not v_locked then
    return jsonb_build_object('is_locked', false, 'can_replace', false, 'subtotal', null, 'reason', null);
  end if;
  if v_role = 'insurance' then
    v_blocker := 'INSURANCE_INVOICE_CORRECTION_FORBIDDEN';
  else
    v_blocker := app_private.insurance_invoice_correction_blocker(v_invoice);
    if v_blocker is null then
      begin
        select e.approved_total into strict v_subtotal
        from app_private.insurance_claim_billing_evidence(v_tenant, v_invoice.claim_id) e;
      exception when raise_exception then
        v_blocker := sqlerrm;
      end;
    end if;
  end if;
  return jsonb_build_object('is_locked', true, 'can_replace', v_blocker is null,
    'subtotal', v_subtotal, 'reason', v_blocker);
end;
$function$;

create function app_private.replace_issued_insurance_invoice(
  p_invoice_id uuid,
  p_expected_updated_at timestamptz,
  p_reason text,
  p_items jsonb,
  p_confirm_unshared boolean
)
returns jsonb
language plpgsql security definer
set search_path = ''
as $function$
declare
  v_tenant uuid := public.get_user_tenant_id();
  v_actor uuid := auth.uid();
  v_claim_id uuid;
  v_invoice public.insurance_invoices%rowtype;
  v_new public.insurance_invoices%rowtype;
  v_evidence record;
  v_blocker text;
  v_reason text := regexp_replace(coalesce(p_reason, ''), '^[[:space:]]+|[[:space:]]+$', '', 'g');
  v_item jsonb;
  v_items jsonb := '[]';
  v_description text;
  v_quantity numeric;
  v_price numeric;
  v_subtotal numeric := 0;
  v_vat numeric;
  v_now timestamptz := statement_timestamp();
  v_issue_date date := timezone('Asia/Muscat', v_now)::date;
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

  -- The same advisory key is acquired by normal insurance issuance. The
  -- original row lock also serializes posting payments against this invoice.
  select i.claim_id into v_claim_id from public.insurance_invoices i
  where i.id = p_invoice_id and i.tenant_id = v_tenant;
  if not found then
    raise exception 'INSURANCE_INVOICE_CORRECTION_NOT_FOUND';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('insurance-invoice-claim:' || v_tenant || ':' || v_claim_id, 0));
  select * into v_invoice from public.insurance_invoices i
  where i.id = p_invoice_id and i.tenant_id = v_tenant
  for update;
  if not found then
    raise exception 'INSURANCE_INVOICE_CORRECTION_NOT_FOUND';
  end if;
  if v_invoice.claim_id is distinct from v_claim_id then
    raise exception 'INSURANCE_INVOICE_CORRECTION_STALE';
  end if;
  v_blocker := app_private.insurance_invoice_correction_blocker(v_invoice);
  if v_blocker is not null then
    raise exception '%', v_blocker;
  end if;
  if v_invoice.updated_at is distinct from p_expected_updated_at or p_expected_updated_at is null then
    raise exception 'INSURANCE_INVOICE_CORRECTION_STALE';
  end if;
  if not exists (
    select 1 from app_private.insurance_invoice_claim_evidence e
    where e.invoice_id = v_invoice.id and e.tenant_id = v_tenant and e.claim_id = v_claim_id
  ) then
    raise exception 'INSURANCE_INVOICE_CORRECTION_STATUS';
  end if;
  perform 1 from public.insurance_claims c
  where c.id = v_claim_id and c.tenant_id = v_tenant
  for share;
  select * into strict v_evidence
  from app_private.insurance_claim_billing_evidence(v_tenant, v_claim_id);
  if v_subtotal <> v_evidence.approved_total then
    raise exception 'INSURANCE_INVOICE_AMOUNT_MISMATCH';
  end if;
  v_vat := app_private.insurance_invoice_vat(v_subtotal);

  -- The existing invoice guards, numbering and evidence triggers run on
  -- both statements. Any failure rolls back the cancellation and its audit.
  update public.insurance_invoices
  set status = 'cancelled', updated_at = v_now
  where id = v_invoice.id and tenant_id = v_tenant;

  insert into public.insurance_invoices (
    tenant_id, claim_id, invoice_number, insurance_company_id, insurance_company_name,
    vehicle_make, vehicle_model, vehicle_plate, vehicle_vin,
    subtotal, vat, total, items, lpo_number, notes,
    due_date, invoice_date, issued_at, status, idempotency_key
  ) values (
    v_tenant, v_claim_id, '', v_invoice.insurance_company_id, v_invoice.insurance_company_name,
    v_invoice.vehicle_make, v_invoice.vehicle_model, v_invoice.vehicle_plate, v_invoice.vehicle_vin,
    v_subtotal, v_vat, v_subtotal + v_vat, v_items, v_evidence.lpo_number, v_invoice.notes,
    v_invoice.due_date, v_issue_date, v_now, 'issued',
    'insurance-replacement:' || v_invoice.id::text
  ) returning * into v_new;

  if nullif(btrim(v_new.invoice_number), '') is null
    or v_new.invoice_number = v_invoice.invoice_number
    or v_new.status <> 'issued' then
    raise exception 'INSURANCE_INVOICE_CORRECTION_NOT_CONFIRMED';
  end if;

  insert into app_private.insurance_invoice_replacements (
    original_invoice_id, replacement_invoice_id, tenant_id, reason, corrected_by
  ) values (v_invoice.id, v_new.id, v_tenant, v_reason, v_actor);

  insert into public.claim_audit_logs (tenant_id, claim_id, action, details, user_id)
  values (v_tenant, v_claim_id, 'insurance_invoice_replaced', jsonb_build_object(
    'original_invoice_id', v_invoice.id, 'original_invoice_number', v_invoice.invoice_number,
    'replacement_invoice_id', v_new.id, 'replacement_invoice_number', v_new.invoice_number,
    'original_subtotal', v_invoice.subtotal, 'replacement_subtotal', v_new.subtotal,
    'original_total', v_invoice.total, 'replacement_total', v_new.total,
    'reason', v_reason, 'confirmed_unshared_unposted_unreported', true
  ), v_actor);

  return jsonb_build_object('id', v_new.id, 'invoice_number', v_new.invoice_number,
    'original_invoice_id', v_invoice.id, 'original_invoice_number', v_invoice.invoice_number);
end;
$function$;

revoke all on function app_private.insurance_invoice_correction_blocker(public.insurance_invoices)
  from public, anon, authenticated;
revoke all on function app_private.get_insurance_invoice_correction_context(uuid),
  app_private.replace_issued_insurance_invoice(uuid, timestamptz, text, jsonb, boolean)
  from public, anon, authenticated;
grant execute on function app_private.get_insurance_invoice_correction_context(uuid),
  app_private.replace_issued_insurance_invoice(uuid, timestamptz, text, jsonb, boolean) to authenticated;

create function public.get_insurance_invoice_correction_context(p_invoice_id uuid)
returns jsonb
language sql stable security invoker
set search_path = ''
as $function$
  select app_private.get_insurance_invoice_correction_context(p_invoice_id);
$function$;

create function public.replace_issued_insurance_invoice(
  p_invoice_id uuid,
  p_expected_updated_at timestamptz,
  p_reason text,
  p_items jsonb,
  p_confirm_unshared boolean
)
returns jsonb
language sql security invoker
set search_path = ''
as $function$
  select app_private.replace_issued_insurance_invoice(
    p_invoice_id, p_expected_updated_at, p_reason, p_items, p_confirm_unshared
  );
$function$;

revoke all on function public.get_insurance_invoice_correction_context(uuid),
  public.replace_issued_insurance_invoice(uuid, timestamptz, text, jsonb, boolean)
  from public, anon, authenticated;
grant execute on function public.get_insurance_invoice_correction_context(uuid),
  public.replace_issued_insurance_invoice(uuid, timestamptz, text, jsonb, boolean) to authenticated;
