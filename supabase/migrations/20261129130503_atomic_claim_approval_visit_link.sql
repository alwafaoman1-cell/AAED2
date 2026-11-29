-- Pass confirmed visit and custody to the new order before its INSERT triggers.
-- The existing AFTER INSERT trigger writes the entry's backlink. The deferred
-- approval guard sees the committed claim state before permitting the order.
create or replace function public.auto_create_job_order_on_approval()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  entry_row public.vehicle_entries%rowtype;
  order_row public.job_orders%rowtype;
  entry_ids uuid[];
  v_entry_id uuid;
  v_order_id uuid;
  custody text;
begin
  if new.status::text is distinct from 'approved' or old.status::text = 'approved' then
    return new;
  end if;
  if new.tenant_id is distinct from old.tenant_id or new.deleted_at is not null
    or old.delivered_at is not null or old.vehicle_delivered_at is not null
    or new.delivered_at is not null or new.vehicle_delivered_at is not null then
    raise exception 'VEHICLE_VISIT_LINK_REVIEW_REQUIRED';
  end if;

  -- Use the primary-order guard's claim lock before locking the visit so a
  -- concurrent standalone order insert cannot race the approval backlink.
  perform pg_advisory_xact_lock(hashtextextended(new.tenant_id::text || ':' || new.id::text, 0));

  -- Consider both explicit link directions. A deleted, ambiguous or
  -- contradictory reference needs review, without matching on names or plates.
  select array_agg(e.id) into entry_ids
  from public.vehicle_entries e
  where e.tenant_id = new.tenant_id and e.deleted_at is null
    and (e.id = new.vehicle_entry_id or new.id in (e.insurance_claim_id, e.converted_claim_id));

  if cardinality(entry_ids) > 1
    or (new.vehicle_entry_id is not null and entry_ids[1] is distinct from new.vehicle_entry_id) then
    raise exception 'VEHICLE_VISIT_LINK_REVIEW_REQUIRED';
  end if;

  v_entry_id := entry_ids[1];
  custody := coalesce(new.vehicle_presence_status, 'with_customer');
  if v_entry_id is not null then
    select * into entry_row from public.vehicle_entries e
    where e.id = v_entry_id and e.tenant_id = new.tenant_id and e.deleted_at is null for update;
    if not found or new.vehicle_id is null or entry_row.vehicle_id is distinct from new.vehicle_id
      or coalesce(entry_row.insurance_claim_id, entry_row.converted_claim_id) is distinct from new.id
      or (entry_row.converted_claim_id is not null and entry_row.converted_claim_id <> new.id)
      or entry_row.status = 'Cancelled'
      or (entry_row.status = 'Draft' and not coalesce(
        entry_row.vehicle_location = 'مع العميل'
          and entry_row.vehicle_condition->>'arrival_confirmation' = 'pending'
          and entry_row.vehicle_condition->>'visit_purpose' = 'inspection', false))
      or exists (select 1 from public.insurance_claims c
        where c.tenant_id = new.tenant_id and c.deleted_at is null and c.id <> new.id
          and c.vehicle_entry_id = v_entry_id)
      or exists (select 1 from public.vehicle_review_returns r
        where r.tenant_id = new.tenant_id and r.return_entry_id = v_entry_id)
      or exists (select 1 from public.vehicle_visit_workflows w
        where w.tenant_id = new.tenant_id and w.entry_id = v_entry_id
          and (w.stage in ('delivered', 'cancelled') or w.review_reason is not null))
      or exists (select 1 from public.vehicle_handover_records h
        where h.tenant_id = new.tenant_id and h.vehicle_entry_id = v_entry_id and h.status = 'finalized') then
      raise exception 'VEHICLE_VISIT_LINK_REVIEW_REQUIRED';
    end if;

    case entry_row.vehicle_location
      when 'داخل الورشة' then custody := 'in_workshop';
      when 'مع العميل' then custody := 'with_customer';
      else raise exception 'VEHICLE_VISIT_LINK_REVIEW_REQUIRED';
    end case;
    -- Approval can record an already confirmed arrival. It must not mark an
    -- on-site claim as released instead of using the authorized exit path.
    if custody = 'with_customer' and old.vehicle_presence_status is distinct from 'with_customer' then
      raise exception 'VEHICLE_VISIT_LINK_REVIEW_REQUIRED';
    end if;
    new.vehicle_entry_id := v_entry_id;
    new.vehicle_presence_status := custody;
  end if;

  v_order_id := coalesce(new.auto_job_order_id, new.job_order_id);
  if new.auto_job_order_id is not null and new.job_order_id is not null
    and new.auto_job_order_id <> new.job_order_id then
    raise exception 'VEHICLE_VISIT_LINK_REVIEW_REQUIRED';
  end if;
  if v_order_id is not null then
    select * into order_row from public.job_orders j
    where j.id = v_order_id and j.tenant_id = new.tenant_id and j.deleted_at is null for update;
    if not found or order_row.vehicle_id is distinct from new.vehicle_id
      or order_row.claim_id is distinct from new.id
      or order_row.work_order_type is distinct from 'insurance'
      or order_row.parent_work_order_id is not null
      or order_row.status::text in ('delivered', 'cancelled')
      or order_row.vehicle_delivered_at is not null
      or order_row.vehicle_entry_id is distinct from v_entry_id
      or exists (select 1 from public.job_orders j
        where j.tenant_id = new.tenant_id and j.claim_id = new.id and j.deleted_at is null
          and j.parent_work_order_id is null and j.id <> v_order_id)
      or (v_entry_id is not null and (
        coalesce(entry_row.work_order_id, entry_row.converted_work_order_id) is distinct from v_order_id
        or (entry_row.converted_work_order_id is not null and entry_row.converted_work_order_id <> v_order_id)
      )) then
      raise exception 'VEHICLE_VISIT_LINK_REVIEW_REQUIRED';
    end if;
    if v_entry_id is not null and order_row.vehicle_presence_status is distinct from custody then
      if custody = 'with_customer' then
        raise exception 'VEHICLE_VISIT_LINK_REVIEW_REQUIRED';
      end if;
      update public.job_orders set vehicle_presence_status = custody where id = v_order_id;
    end if;
    new.auto_job_order_id := v_order_id;
    new.job_order_id := v_order_id;
    return new;
  end if;

  if v_entry_id is not null and (
    coalesce(entry_row.work_order_id, entry_row.converted_work_order_id) is not null
      or exists (select 1 from public.job_orders j
        where j.tenant_id = new.tenant_id and j.vehicle_entry_id = v_entry_id and j.deleted_at is null)
  ) then
    raise exception 'VEHICLE_VISIT_LINK_REVIEW_REQUIRED';
  end if;

  insert into public.job_orders (
    tenant_id, customer_id, vehicle_id, claim_id, work_order_type, vehicle_entry_id,
    vehicle_presence_status, description, diagnosis, labor_cost, parts_cost,
    status, insurance_claim_number, insurance_company, insurance_approved
  ) values (
    new.tenant_id, new.customer_id, new.vehicle_id, new.id, 'insurance', v_entry_id,
    custody, coalesce(new.incident_description, 'Insurance claim approved #' || new.claim_number),
    'Created from insurance claim ' || new.claim_number || ' - ' || coalesce(new.insurance_company, '') ||
      case when new.vehicle_make is not null then
        ' | Vehicle: ' || coalesce(new.vehicle_make, '') || ' ' || coalesce(new.vehicle_model, '')
        || ' - ' || coalesce(new.vehicle_plate, '')
      else '' end,
    0, 0, 'received', new.claim_number, new.insurance_company, true
  ) returning id into v_order_id;

  new.auto_job_order_id := v_order_id;
  new.job_order_id := v_order_id;
  insert into public.claim_audit_logs (tenant_id, claim_id, user_id, action, details)
  values (
    new.tenant_id, new.id, auth.uid(), 'job_order_created',
    jsonb_build_object('job_order_id', v_order_id, 'auto', true, 'classification', 'approved_amount_not_itemized')
  );
  return new;
end;
$$;

revoke all on function public.auto_create_job_order_on_approval() from public, anon, authenticated, service_role;
