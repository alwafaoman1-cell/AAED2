-- Runs after the existing visit binder and before receipt consumption. Freeze
-- new finalizations and protect original deliveries that attest a review visit.
-- Historical documents are never backfilled.
create function app_private.guard_and_snapshot_vehicle_handover()
returns trigger
language plpgsql security definer
set search_path = ''
as $handover$
declare
  work_order public.job_orders%rowtype;
  workflow public.vehicle_visit_workflows%rowtype;
  customer public.customers%rowtype;
  vehicle public.vehicles%rowtype;
  parts text;
begin
  if new.status = 'cancelled' then
    if exists(select 1 from public.vehicle_review_returns
      where tenant_id = old.tenant_id and source_handover_id = old.id) then
      raise exception 'VEHICLE_HANDOVER_HAS_REVIEW' using errcode = '23514';
    end if;
    return new;
  end if;

  select * into work_order
    from public.job_orders
    where id = new.work_order_id and tenant_id = new.tenant_id and deleted_at is null;
  if not found or work_order.vehicle_id is distinct from new.vehicle_id
    or work_order.claim_id is distinct from new.claim_id
    -- For a review, the existing binder validates the customer of that visit.
    or (new.review_return_id is null and work_order.customer_id is distinct from new.customer_id) then
    raise exception 'VEHICLE_HANDOVER_VISIT_CONFLICT' using errcode = '23514';
  end if;

  if new.review_return_id is null and app_private.workflow_requirements_enforced(new.tenant_id) then
    select * into workflow
      from public.vehicle_visit_workflows
      where entry_id = new.vehicle_entry_id and tenant_id = new.tenant_id;
    if found then
      if workflow.stage is distinct from 'ready' or workflow.review_reason is not null then
        raise exception 'VEHICLE_HANDOVER_NOT_READY' using errcode = '23514';
      end if;
    elsif work_order.status::text is distinct from 'completed' then
      -- Standalone and older visits without workflow rows use their completed order.
      raise exception 'VEHICLE_HANDOVER_NOT_READY' using errcode = '23514';
    end if;
  end if;

  select * into customer from public.customers
    where id = new.customer_id and tenant_id = new.tenant_id;
  select * into vehicle from public.vehicles
    where id = new.vehicle_id and tenant_id = new.tenant_id;

  if new.parts_replaced is null and jsonb_typeof(work_order.parts_needed) = 'array' then
    select string_agg(
      '• ' || (item->>'name') ||
        case when item->>'quantity' ~ '^[0-9]+([.][0-9]+)?$'
          then case when (item->>'quantity')::numeric > 1 then ' ×' || (item->>'quantity') else '' end
          else '' end,
      E'\n' order by position
    )
    into parts
    from jsonb_array_elements(work_order.parts_needed) with ordinality as part(item, position)
    where nullif(btrim(item->>'name'), '') is not null and item->'fulfilled' is distinct from 'false'::jsonb;
  end if;

  new.snapshot_json := coalesce(new.snapshot_json, '{}'::jsonb) || jsonb_build_object(
    'documentSnapshot', jsonb_build_object(
      'version', 1,
      'workOrderNumber', work_order.order_number,
      'customerName', customer.name,
      'customerPhone', customer.phone,
      'customerIdNumber', nullif(btrim(new.snapshot_json->>'customerIdNumber'), ''),
      'vehicleType', coalesce(nullif(vehicle.brand, ''), vehicle.vehicle_type),
      'model', vehicle.model,
      'year', vehicle.year,
      'plateNumber', nullif(concat_ws(' / ', nullif(btrim(vehicle.plate_number), ''), nullif(btrim(vehicle.plate_letters), '')), ''),
      'vin', coalesce(nullif(vehicle.vin, ''), vehicle.vin_number),
      'color', vehicle.color,
      'mileageOut', new.mileage_out,
      'workSummary', coalesce(new.work_summary, work_order.diagnosis, work_order.description),
      'partsReplaced', coalesce(new.parts_replaced, parts),
      'warrantyNotes', new.warranty_notes));
  return new;
end;
$handover$;

revoke all on function app_private.guard_and_snapshot_vehicle_handover() from public, anon, authenticated, service_role;

create trigger trg_02_guard_and_snapshot_vehicle_handover
before update of status on public.vehicle_handover_records
for each row
when ((old.status = 'draft' and new.status = 'finalized')
  or (old.status = 'finalized' and new.status = 'cancelled'))
execute function app_private.guard_and_snapshot_vehicle_handover();
