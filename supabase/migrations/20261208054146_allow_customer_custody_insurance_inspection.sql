-- Re-use the vehicle center's custody decision for active customer-held
-- visits. The inspection writer still validates the exact canonical links
-- and locks the entry/claim before verifying eligibility or writing a report.
do $migration$
declare
  definition text;
  patch record;
begin
  select pg_get_functiondef('public.save_vehicle_entry_damage_inspection(uuid,text,uuid,jsonb)'::regprocedure)
    into definition;

  for patch in select * from (values
    (
      $old$  v_profile_id uuid;
begin$old$,
      $new$  v_profile_id uuid;
  v_workflow jsonb;
begin$new$
    ),
    (
      $old$    or v_entry.vehicle_location is distinct from 'داخل الورشة' then$old$,
      $new$    or v_entry.vehicle_location is null
    or v_entry.vehicle_location not in ('داخل الورشة', 'مع العميل') then$new$
    ),
    (
      $old$  select * into v_inspection from public.inspections where tenant_id = v_tenant$old$,
      $new$  select to_jsonb(w) into v_workflow from public.vehicle_visit_workflows w
    where w.tenant_id = v_tenant and w.entry_id = v_entry.id;
  if v_workflow->>'stage' in ('delivered', 'cancelled')
    or exists (select 1 from public.vehicle_handover_records h
      where h.tenant_id = v_tenant and h.vehicle_entry_id = v_entry.id and h.status = 'finalized') then
    raise exception 'INSPECTION_ENTRY_UNAVAILABLE' using errcode = '22023';
  end if;

  if v_entry.vehicle_location = 'مع العميل' then
    if (v_entry.vehicle_condition->>'arrival_confirmation' = 'pending'
      and v_entry.vehicle_condition->>'visit_purpose' = 'inspection')
      or public.vehicle_visit_center_resolve_v1(
        jsonb_build_object(
          'id', v_entry.id, 'tenant_id', v_tenant, 'status', v_entry.status,
          'vehicle_id', v_entry.vehicle_id, 'vehicle_location', v_entry.vehicle_location,
          'arrival_date', v_entry.arrival_date, 'arrival_time', v_entry.arrival_time,
          'vehicle_condition', v_entry.vehicle_condition,
          'insurance_claim_id', v_claim_id, 'work_order_id', v_order_id,
          'claim', jsonb_build_object(
            'id', v_claim.id, 'vehicle_id', v_claim.vehicle_id, 'status', v_claim.status,
            'vehicle_presence_status', v_claim.vehicle_presence_status,
            'vehicle_delivered_at', v_claim.vehicle_delivered_at, 'delivered_at', v_claim.delivered_at,
            'cancelled_handover_signed_at', v_claim.cancelled_handover_signed_at
          ),
          'work_order', case when v_order_id is not null then jsonb_build_object(
            'id', v_order.id, 'vehicle_id', v_order.vehicle_id,
            'claim_id', v_order.claim_id, 'work_order_type', v_order.work_order_type,
            'status', v_order.status, 'vehicle_presence_status', v_order.vehicle_presence_status,
            'vehicle_delivered_at', v_order.vehicle_delivered_at
          ) end
        ),
        v_workflow, false,
        exists (select 1 from public.vehicle_inspection_releases r
          where r.tenant_id = v_tenant and r.vehicle_entry_id = v_entry.id
            and r.status = 'signed' and r.returned_at is null),
        'arrived'
      )->>'centerTab' is distinct from 'with_customer' then
      raise exception 'INSPECTION_ENTRY_UNAVAILABLE' using errcode = '22023';
    end if;
  end if;

  select * into v_inspection from public.inspections where tenant_id = v_tenant$new$
    )
  ) as changes(old_sql, new_sql) loop
    if (length(definition) - length(replace(definition, patch.old_sql, ''))) / length(patch.old_sql)
      is distinct from 1 then
      raise exception 'INSPECTION_CUSTOMER_CUSTODY_SOURCE_DRIFT';
    end if;
    definition := replace(definition, patch.old_sql, patch.new_sql);
  end loop;

  execute definition;
end;
$migration$;
