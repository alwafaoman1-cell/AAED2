-- The primary claim column remains for existing accounting integrations.
-- Covered claims are explicit and immutable for new grouped invoices.
alter table public.insurance_invoices add column covered_claim_ids uuid[] not null default '{}';
create index idx_insurance_invoices_covered_claim_ids on public.insurance_invoices using gin (covered_claim_ids);

create table app_private.insurance_invoice_claim_evidence (
  invoice_id uuid not null references public.insurance_invoices(id),
  claim_id uuid not null references public.insurance_claims(id),
  tenant_id uuid not null,
  approved_total numeric not null,
  delivery_at timestamptz not null,
  lpo_number text,
  lpo_evidence text not null,
  recorded_at timestamptz not null default clock_timestamp(),
  primary key (invoice_id, claim_id)
);
alter table app_private.insurance_invoice_claim_evidence enable row level security;
revoke all on app_private.insurance_invoice_claim_evidence from public, anon, authenticated;

create function app_private.insurance_claim_billing_evidence(p_tenant_id uuid, p_claim_id uuid)
returns table(approved_total numeric, delivery_at timestamptz, lpo_number text, lpo_evidence text)
language plpgsql set search_path = ''
as $function$
declare
  v_claim public.insurance_claims;
  v_lpo_amount text;
begin
  select * into v_claim from public.insurance_claims c
  where c.tenant_id = p_tenant_id and c.id = p_claim_id and c.deleted_at is null;
  if not found or v_claim.customer_id is null or v_claim.vehicle_id is null then
    raise exception 'INSURANCE_INVOICE_CLAIM_IDENTITY_REQUIRED';
  end if;
  if v_claim.status not in ('approved', 'paid') or
    coalesce(v_claim.approved_at, v_claim.insurance_approved_at) is null then
    raise exception 'INSURANCE_INVOICE_APPROVAL_REQUIRED';
  end if;
  delivery_at := coalesce(v_claim.delivered_at, v_claim.vehicle_delivered_at);
  if delivery_at is null then raise exception 'INSURANCE_INVOICE_DELIVERY_REQUIRED'; end if;

  lpo_number := coalesce(nullif(btrim(v_claim.lpo_number), ''),
    nullif(btrim(substring(v_claim.notes from '\[LPO:([^\]]+)\]')), ''));
  if lpo_number is not null then
    lpo_evidence := 'number';
  else
    select m.storage_path into lpo_evidence from public.vehicle_media m
    where m.tenant_id = p_tenant_id and m.claim_id = p_claim_id
      and m.deleted_at is null
      and m.media_type = 'document' and m.category = 'lpo' and nullif(btrim(m.storage_path), '') is not null
    order by m.uploaded_at desc limit 1;
    if lpo_evidence is null and exists (
      select 1 from jsonb_array_elements(
        case when jsonb_typeof(v_claim.documents) = 'array' then v_claim.documents else '[]'::jsonb end
      ) d
      where d->>'type' = 'lpo' and nullif(btrim(d->>'url'), '') is not null
    ) then
      lpo_evidence := 'legacy_claim_attachment';
    end if;
  end if;
  if lpo_evidence is null then raise exception 'INSURANCE_INVOICE_LPO_REQUIRED'; end if;

  v_lpo_amount := btrim(substring(v_claim.notes from '\[LPO_AMOUNT:([^\]]+)\]'));
  approved_total := coalesce(
    case when v_claim.lpo_amount > 0 then v_claim.lpo_amount end,
    case when v_lpo_amount ~ '^[0-9]{1,12}(\.[0-9]{1,3})?$'
      then nullif(v_lpo_amount::numeric, 0) end,
    v_claim.approved_amount
  );
  if approved_total is null or approved_total <= 0 or approved_total::text = 'NaN' then
    raise exception 'INSURANCE_INVOICE_APPROVED_AMOUNT_REQUIRED';
  end if;
  approved_total := round(approved_total, 3);
  return next;
end;
$function$;
revoke all on function app_private.insurance_claim_billing_evidence(uuid, uuid) from public, anon, authenticated;

create function app_private.read_claim_insurance_billing_evidence(p_claim_id uuid)
returns jsonb
language plpgsql security definer set search_path = ''
as $function$
declare
  v_tenant uuid := public.get_user_tenant_id();
  v_evidence record;
begin
  if auth.uid() is null or not exists (
    select 1 from public.profiles p where p.user_id = auth.uid()
      and p.tenant_id = v_tenant and p.account_status = 'active' and p.disabled_at is null
      and p.role::text in ('admin', 'manager', 'insurance', 'accountant')
  ) then
    raise exception 'INSURANCE_INVOICE_CLAIM_IDENTITY_REQUIRED';
  end if;
  select * into v_evidence from app_private.insurance_claim_billing_evidence(v_tenant, p_claim_id);
  return jsonb_build_object('amount', v_evidence.approved_total, 'delivery_at', v_evidence.delivery_at,
    'lpo_number', v_evidence.lpo_number);
end;
$function$;
revoke all on function app_private.read_claim_insurance_billing_evidence(uuid) from public, anon, authenticated;
grant execute on function app_private.read_claim_insurance_billing_evidence(uuid) to authenticated;

create function public.get_claim_insurance_billing_evidence(p_claim_id uuid)
returns jsonb language sql security invoker set search_path = ''
as $$ select app_private.read_claim_insurance_billing_evidence(p_claim_id); $$;
revoke all on function public.get_claim_insurance_billing_evidence(uuid) from public, anon;
grant execute on function public.get_claim_insurance_billing_evidence(uuid) to authenticated;

create function public.get_active_claim_insurance_invoice(p_claim_id uuid)
returns setof public.insurance_invoices
language sql stable security invoker set search_path = ''
as $function$
  select i.* from public.insurance_invoices i
  where i.tenant_id = public.get_user_tenant_id()
    and lower(coalesce(i.status, 'issued')) not in ('cancelled', 'canceled', 'void', 'deleted')
    and (i.claim_id = p_claim_id or i.covered_claim_ids @> array[p_claim_id]
      or (i.idempotency_key like 'group:%' and p_claim_id::text = any(string_to_array(split_part(i.idempotency_key, ':', 3), ','))))
  order by i.issued_at desc nulls last, i.id
  limit 1;
$function$;
revoke all on function public.get_active_claim_insurance_invoice(uuid) from public, anon;
grant execute on function public.get_active_claim_insurance_invoice(uuid) to authenticated;

create function app_private.guard_insurance_invoice_claims()
returns trigger language plpgsql security definer set search_path = ''
as $function$
declare
  v_claim_id uuid;
  v_claim public.insurance_claims;
  v_evidence record;
  v_expected numeric := 0;
  v_all_claims uuid[];
begin
  if tg_op = 'UPDATE' then
    if old.tenant_id is distinct from new.tenant_id or old.claim_id is distinct from new.claim_id
      or old.covered_claim_ids is distinct from new.covered_claim_ids
      or old.idempotency_key is distinct from new.idempotency_key then
      raise exception 'INSURANCE_INVOICE_CLAIMS_IMMUTABLE';
    end if;
    if (old.total is distinct from new.total or old.subtotal is distinct from new.subtotal
      or old.vat is distinct from new.vat or old.items is distinct from new.items
      or old.insurance_company_id is distinct from new.insurance_company_id
      or old.insurance_company_name is distinct from new.insurance_company_name
      or old.lpo_number is distinct from new.lpo_number)
      and exists (
        select 1 from app_private.insurance_invoice_claim_evidence e
        where e.invoice_id = old.id and e.tenant_id = old.tenant_id
      ) then
      raise exception 'INSURANCE_INVOICE_BILLING_EVIDENCE_IMMUTABLE' using errcode = '23514';
    end if;
    -- An old cancelled invoice cannot be reactivated alongside a replacement.
    if lower(old.status) in ('cancelled', 'canceled', 'void', 'deleted')
      and lower(new.status) not in ('cancelled', 'canceled', 'void', 'deleted') then
      raise exception 'INSURANCE_INVOICE_REACTIVATION_REQUIRES_REVIEW';
    end if;
    return new;
  end if;

  if new.claim_id is null or array_position(new.covered_claim_ids, null) is not null
    or cardinality(new.covered_claim_ids) > 100
    or (cardinality(new.covered_claim_ids) > 0 and new.claim_id <> all(new.covered_claim_ids)) then
    raise exception 'INSURANCE_INVOICE_CLAIM_IDENTITY_REQUIRED';
  end if;
  select array_agg(distinct id order by id) into v_all_claims
  from unnest(array[new.claim_id] || new.covered_claim_ids) u(id);
  -- Legacy group keys are still read for historical invoices, but a new key
  -- cannot claim membership beyond the exact identities validated below.
  if new.idempotency_key like 'group:%'
    and (cardinality(v_all_claims) < 2
      or new.idempotency_key !~ '^group:[^:]+:[^:]+$'
      or split_part(new.idempotency_key, ':', 3) <> array_to_string(v_all_claims, ',')) then
    raise exception 'INSURANCE_INVOICE_GROUP_KEY_MISMATCH' using errcode = '23514';
  end if;
  if cardinality(v_all_claims) > 1 then
    new.covered_claim_ids := v_all_claims;
  else
    new.covered_claim_ids := '{}';
  end if;

  -- Lock in a consistent order so overlapping single and grouped requests
  -- cannot reserve the same claim twice or deadlock by crossing group order.
  foreach v_claim_id in array v_all_claims loop
    perform pg_advisory_xact_lock(hashtextextended('insurance-invoice-claim:' || new.tenant_id || ':' || v_claim_id, 0));
  end loop;
  foreach v_claim_id in array v_all_claims loop
    -- Keep evidence stable until both the invoice and membership rows commit.
    perform 1 from public.insurance_claims c
    where c.tenant_id = new.tenant_id and c.id = v_claim_id for share;
    select * into v_evidence from app_private.insurance_claim_billing_evidence(new.tenant_id, v_claim_id);
    select * into strict v_claim from public.insurance_claims c
    where c.tenant_id = new.tenant_id and c.id = v_claim_id;
    if v_claim.insurance_company_id is distinct from new.insurance_company_id
      or (new.insurance_company_id is null
        and lower(btrim(coalesce(v_claim.insurance_company, ''))) is distinct from lower(btrim(new.insurance_company_name))) then
      raise exception 'INSURANCE_INVOICE_COMPANY_MISMATCH';
    end if;
    if exists (
      select 1 from public.insurance_invoices i
      where i.tenant_id = new.tenant_id and lower(coalesce(i.status, 'issued')) not in ('cancelled', 'canceled', 'void', 'deleted')
        and (i.claim_id = v_claim_id or i.covered_claim_ids @> array[v_claim_id]
          or (i.idempotency_key like 'group:%' and v_claim_id::text = any(string_to_array(split_part(i.idempotency_key, ':', 3), ','))))
    ) then
      raise exception 'INSURANCE_INVOICE_ALREADY_EXISTS' using errcode = '23505';
    end if;
    v_expected := v_expected + v_evidence.approved_total;
    if v_claim_id = new.claim_id then new.lpo_number := v_evidence.lpo_number; end if;
  end loop;
  if new.total is null or round(new.total, 3) <> v_expected then
    raise exception 'INSURANCE_INVOICE_AMOUNT_MISMATCH';
  end if;
  return new;
end;
$function$;

create function app_private.record_insurance_invoice_claim_evidence()
returns trigger language plpgsql security definer set search_path = ''
as $function$
begin
  insert into app_private.insurance_invoice_claim_evidence
    (invoice_id, claim_id, tenant_id, approved_total, delivery_at, lpo_number, lpo_evidence)
  select new.id, c.id, new.tenant_id, e.approved_total, e.delivery_at, e.lpo_number, e.lpo_evidence
  from unnest(case when cardinality(new.covered_claim_ids) > 0 then new.covered_claim_ids else array[new.claim_id] end) c(id)
  cross join lateral app_private.insurance_claim_billing_evidence(new.tenant_id, c.id) e;
  return new;
end;
$function$;

revoke all on function app_private.guard_insurance_invoice_claims(), app_private.record_insurance_invoice_claim_evidence() from public, anon, authenticated;
create trigger trg_guard_insurance_invoice_claims
before insert or update of tenant_id, claim_id, covered_claim_ids, idempotency_key, status,
  total, subtotal, vat, items, insurance_company_id, insurance_company_name, lpo_number on public.insurance_invoices
for each row execute function app_private.guard_insurance_invoice_claims();
create trigger trg_record_insurance_invoice_claim_evidence
after insert on public.insurance_invoices
for each row execute function app_private.record_insurance_invoice_claim_evidence();
-- Keep financial totals accurate across every covered claim. The existing
-- accounting payment action remains anchored on the primary claim.
create or replace function public.recalc_invoice_on_insert()
returns trigger language plpgsql security definer set search_path = ''
as $function$
declare
  v_paid numeric;
  v_discount numeric;
  v_last timestamptz;
begin
  if new.claim_id is null then return new; end if;
  select coalesce(sum(p.amount), 0), coalesce(sum(p.settlement_discount_amount), 0),
    max(p.payment_date::timestamptz)
  into v_paid, v_discount, v_last
  from public.claim_payments p
  where p.tenant_id = new.tenant_id and p.status = 'cleared'
    and (p.claim_id = new.claim_id or p.claim_id = any(new.covered_claim_ids));

  new.paid_amount := round(v_paid, 3);
  new.settlement_discount_amount := round(v_discount, 3);
  new.last_payment_date := v_last;
  if new.total > 0 and v_paid + v_discount >= new.total - 0.001 then
    new.status := 'paid';
  elsif v_paid > 0 or v_discount > 0 then
    new.status := 'partial';
  else
    new.status := coalesce(nullif(new.status, ''), 'issued');
  end if;
  return new;
end;
$function$;

create or replace function public.recalc_invoice_on_claim_payment()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_claim_id uuid;
  v_tenant_id uuid;
  v_paid numeric;
  v_discount numeric;
  v_last timestamptz;
  v_inv_id uuid;
  v_inv_total numeric;
  v_inv_status text;
  v_covered_claims uuid[];
begin
  v_claim_id := coalesce(new.claim_id, old.claim_id);
  v_tenant_id := coalesce(new.tenant_id, old.tenant_id);
  if v_claim_id is null or v_tenant_id is null then return coalesce(new, old); end if;

  select i.id, i.total, case when cardinality(i.covered_claim_ids) > 0
    then i.covered_claim_ids else array[i.claim_id] end
  into v_inv_id, v_inv_total, v_covered_claims
  from public.insurance_invoices i
  where i.tenant_id = v_tenant_id
    and (i.claim_id = v_claim_id or i.covered_claim_ids @> array[v_claim_id])
    and lower(coalesce(i.status, 'issued')) not in ('cancelled','canceled','void','deleted')
  order by i.issued_at desc nulls last, i.created_at desc
  limit 1 for update;

  if v_inv_id is not null then
    select
      coalesce(sum(amount), 0),
      coalesce(sum(settlement_discount_amount), 0),
      max(payment_date::timestamptz)
    into v_paid, v_discount, v_last
    from public.claim_payments
    where tenant_id = v_tenant_id
      and claim_id = any(v_covered_claims)
      and status = 'cleared';

    v_inv_status := case
      when v_inv_total > 0 and v_paid + v_discount >= v_inv_total - 0.001 then 'paid'
      when v_paid > 0 or v_discount > 0 then 'partial'
      else 'issued'
    end;

    perform set_config('app.insurance_payment_sync', 'on', true);
    update public.insurance_invoices
       set paid_amount = round(v_paid, 3),
           settlement_discount_amount = round(v_discount, 3),
           status = v_inv_status,
           last_payment_date = v_last,
           updated_at = now()
     where tenant_id = v_tenant_id and id = v_inv_id;

    -- One group payment status does not establish which individual claims are settled.
    if cardinality(v_covered_claims) > 1 then return coalesce(new, old); end if;
    if v_inv_status = 'paid' then
      update public.insurance_claims
         set status = 'paid', paid_at = coalesce(paid_at, v_last, now()), updated_at = now()
       where tenant_id = v_tenant_id and id = v_claim_id and status <> 'paid';
    elsif exists (
      select 1 from public.insurance_claims
      where tenant_id = v_tenant_id and id = v_claim_id and status = 'paid'
    ) then
      update public.insurance_claims
         set status = 'approved', paid_at = null, updated_at = now()
       where tenant_id = v_tenant_id and id = v_claim_id;
    end if;
  end if;
  return coalesce(new, old);
end;
$$;

create or replace function public.protect_insurance_invoice_payment_ssot()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare v_paid numeric; v_discount numeric;
begin
  if current_setting('app.insurance_payment_sync', true) = 'on' then return new; end if;
  if new.paid_amount is distinct from old.paid_amount
     or new.settlement_discount_amount is distinct from old.settlement_discount_amount then
    raise exception 'INSURANCE_SETTLEMENT_REQUIRES_PAYMENT_RECORD' using errcode = '23514';
  end if;
  if new.status is distinct from old.status
     and lower(coalesce(new.status, '')) in ('paid','partial','partially_paid') then
    raise exception 'INSURANCE_PAYMENT_STATUS_REQUIRES_PAYMENT_RECORD' using errcode = '23514';
  end if;
  select coalesce(sum(p.amount),0), coalesce(sum(p.settlement_discount_amount),0)
    into v_paid, v_discount
  from public.claim_payments p
  where p.tenant_id = new.tenant_id and p.status = 'cleared'
    and (p.claim_id = new.claim_id or p.claim_id = any(new.covered_claim_ids));
  new.paid_amount := round(v_paid,3);
  new.settlement_discount_amount := round(v_discount,3);
  if lower(coalesce(new.status,'issued')) not in ('cancelled','canceled','void','deleted') then
    if new.total > 0 and v_paid + v_discount >= new.total - 0.001 then new.status := 'paid';
    elsif v_paid > 0 or v_discount > 0 then new.status := 'partial';
    elsif lower(coalesce(new.status,'')) <> 'overdue' then new.status := 'issued';
    end if;
  end if;
  return new;
end;
$$;

create or replace function public.create_insurance_payment_with_settlement(
  p_claim_id uuid,
  p_amount numeric,
  p_payment_method public.claim_payment_method,
  p_payment_date date,
  p_invoice_id uuid default null,
  p_insurance_company_id uuid default null,
  p_reference_number text default null,
  p_bank_name text default null,
  p_cheque_due_date date default null,
  p_status public.claim_payment_status default 'cleared',
  p_notes text default null,
  p_settlement_discount_amount numeric default 0,
  p_settlement_discount_reason text default null,
  p_payment_id uuid default gen_random_uuid()
)
returns public.claim_payments
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_tenant uuid := public.get_user_tenant_id();
  v_role text := public.get_user_role()::text;
  v_invoice public.insurance_invoices%rowtype;
  v_payment public.claim_payments%rowtype;
  v_paid numeric;
  v_discount numeric;
  v_remaining numeric;
  v_amount numeric := round(coalesce(p_amount,0),3);
  v_new_discount numeric := round(coalesce(p_settlement_discount_amount,0),3);
begin
  if auth.uid() is null or v_tenant is null then raise exception 'AUTH_REQUIRED'; end if;
  if v_role not in ('admin','manager','insurance') then raise exception 'INSURANCE_PAYMENT_PERMISSION_DENIED'; end if;
  if v_amount <= 0 then raise exception 'PAYMENT_AMOUNT_INVALID'; end if;
  if v_new_discount < 0 then raise exception 'SETTLEMENT_DISCOUNT_INVALID'; end if;
  if v_new_discount > 0 and v_role not in ('admin','manager') then
    raise exception 'SETTLEMENT_DISCOUNT_APPROVAL_REQUIRED';
  end if;
  if v_new_discount > 0 and (p_status <> 'cleared' or btrim(coalesce(p_settlement_discount_reason,'')) = '') then
    raise exception 'SETTLEMENT_DISCOUNT_REASON_REQUIRED';
  end if;

  select * into v_payment from public.claim_payments
  where tenant_id=v_tenant and id=p_payment_id;
  if found then return v_payment; end if;

  select * into v_invoice
  from public.insurance_invoices i
  where i.tenant_id=v_tenant and i.claim_id=p_claim_id
    and (p_invoice_id is null or i.id=p_invoice_id)
    and lower(coalesce(i.status,'issued')) not in ('cancelled','canceled','void','deleted')
  order by (i.id=p_invoice_id) desc nulls last, i.issued_at desc nulls last, i.created_at desc
  limit 1 for update;
  if not found then raise exception 'INSURANCE_INVOICE_NOT_FOUND'; end if;

  select coalesce(sum(amount),0), coalesce(sum(settlement_discount_amount),0)
    into v_paid, v_discount
  from public.claim_payments
  where tenant_id=v_tenant and status='cleared'
    and (claim_id=p_claim_id or claim_id = any(v_invoice.covered_claim_ids));
  v_remaining := round(greatest(v_invoice.total-v_paid-v_discount,0),3);
  if v_remaining <= 0.001 then raise exception 'INSURANCE_INVOICE_ALREADY_SETTLED'; end if;
  if v_amount + v_new_discount > v_remaining + 0.001 then raise exception 'PAYMENT_EXCEEDS_REMAINING'; end if;
  if v_new_discount > 0 and abs((v_amount+v_new_discount)-v_remaining) > 0.001 then
    raise exception 'SETTLEMENT_DISCOUNT_MUST_CLOSE_INVOICE';
  end if;

  insert into public.claim_payments(
    id,tenant_id,claim_id,insurance_company_id,payment_number,amount,payment_method,
    payment_date,reference_number,bank_name,cheque_due_date,offset_against_invoice_id,
    status,notes,settlement_discount_amount,settlement_discount_reason,settlement_approved_by
  ) values (
    p_payment_id,v_tenant,p_claim_id,coalesce(p_insurance_company_id,v_invoice.insurance_company_id),'',v_amount,p_payment_method,
    p_payment_date,nullif(btrim(p_reference_number),''),nullif(btrim(p_bank_name),''),p_cheque_due_date,v_invoice.id,
    p_status,nullif(btrim(p_notes),''),v_new_discount,nullif(btrim(p_settlement_discount_reason),''),
    case when v_new_discount>0 then auth.uid() else null end
  ) returning * into v_payment;

  if v_new_discount > 0 then
    insert into public.claim_audit_logs(tenant_id,claim_id,action,details,user_id)
    values(v_tenant,p_claim_id,'insurance_early_settlement_discount',jsonb_build_object(
      'invoice_id',v_invoice.id,'payment_id',v_payment.id,'invoice_total',v_invoice.total,
      'cash_received',v_amount,'settlement_discount',v_new_discount,'reason',p_settlement_discount_reason
    ),auth.uid());
  end if;
  return v_payment;
end;
$$;
