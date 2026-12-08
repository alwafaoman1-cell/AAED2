-- Approved amounts and LPO amounts represent the amount before VAT.
-- Calculate VAT for each covered claim at OMR precision before summing a group.
create function app_private.insurance_invoice_vat(p_subtotal numeric)
returns numeric language sql immutable strict set search_path = ''
as $$ select round(p_subtotal * 0.05, 3); $$;
revoke all on function app_private.insurance_invoice_vat(numeric) from public, anon, authenticated;

create or replace function app_private.read_claim_insurance_billing_evidence(p_claim_id uuid)
returns jsonb
language plpgsql security definer set search_path = ''
as $function$
declare
  v_tenant uuid := public.get_user_tenant_id();
  v_evidence record;
  v_vat numeric;
begin
  if auth.uid() is null or not exists (
    select 1 from public.profiles p where p.user_id = auth.uid()
      and p.tenant_id = v_tenant and p.account_status = 'active' and p.disabled_at is null
      and p.role::text in ('admin', 'manager', 'insurance', 'accountant')
  ) then
    raise exception 'INSURANCE_INVOICE_CLAIM_IDENTITY_REQUIRED';
  end if;
  select * into v_evidence from app_private.insurance_claim_billing_evidence(v_tenant, p_claim_id);
  v_vat := app_private.insurance_invoice_vat(v_evidence.approved_total);
  return jsonb_build_object('amount', v_evidence.approved_total,
    'subtotal', v_evidence.approved_total, 'vat', v_vat, 'total', v_evidence.approved_total + v_vat,
    'delivery_at', v_evidence.delivery_at,
    'lpo_number', v_evidence.lpo_number);
end;
$function$;

create or replace function app_private.guard_insurance_invoice_claims()
returns trigger language plpgsql security definer set search_path = ''
as $function$
declare
  v_claim_id uuid;
  v_claim public.insurance_claims;
  v_evidence record;
  v_expected_subtotal numeric := 0;
  v_expected_vat numeric := 0;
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
    v_expected_subtotal := v_expected_subtotal + v_evidence.approved_total;
    v_expected_vat := v_expected_vat + app_private.insurance_invoice_vat(v_evidence.approved_total);
    if v_claim_id = new.claim_id then new.lpo_number := v_evidence.lpo_number; end if;
  end loop;
  if round(new.subtotal, 3) is distinct from v_expected_subtotal
    or round(new.vat, 3) is distinct from v_expected_vat
    or round(new.total, 3) is distinct from v_expected_subtotal + v_expected_vat then
    raise exception 'INSURANCE_INVOICE_AMOUNT_MISMATCH';
  end if;
  return new;
end;
$function$;
