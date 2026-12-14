-- Reduce repeated work in vehicle-center reads. No data changes, no new grants,
-- no timeout increase. Keep the public signature, caller RLS and full-page token.
-- One DO block so schema/policy drift cannot leave a partial change.
do $upgrade$
declare
  source text;
  patch record;
  columns_sql text;
  prev_path text := current_setting('search_path');
  item record;
  before_expr text;
  after_expr text;
begin
  perform set_config('lock_timeout','3s',true);
  select pg_get_functiondef(oid) into source from pg_proc
  where oid='public.vehicle_visit_center_page_v3(uuid,text,jsonb,integer,integer)'::regprocedure
    and not prosecdef and provolatile='s';
  if source is null or position('reverse_claim_groups as materialized' in source)=0 then
    raise exception 'VEHICLE_CENTER_READ_SOURCE_DRIFT';
  end if;
  -- Omit the same four heavy columns BEFORE conversion to JSON. Freeze
  -- the current visible column set so new fields aren't exposed implicitly.
  select string_agg(format('e.%I',attname),', ' order by attnum) into columns_sql
    from pg_attribute where attrelid='public.vehicle_entries'::regclass
      and attnum>0 and not attisdropped
      and attname not in ('declaration_ar','declaration_en','damage_map','vehicle_contents');
  for patch in select * from (values
    (1, $old$  supervisor_vin text;$old$,
      $new$  supervisor_vin text;
  idle_summary boolean := p_filters ? 'summaryOnly';$new$),
    (2, $old$  with center_rows as materialized ($old$,
      $new$  if idle_summary and (p_tab<>'approval_idle' or p_page<>1 or p_page_size<>1
      or p_filters<>'{"summaryOnly":true}'::jsonb) then
    raise exception 'VEHICLE_CENTER_INVALID_REQUEST' using errcode='22023';
  end if;
  with center_rows as materialized ($new$),
    (3, $old$with center_vehicles as materialized (select * from public.vehicles where tenant_id=p_tenant_id), center_customers as materialized (select * from public.customers where tenant_id=p_tenant_id), center_insurance_companies as materialized (select * from public.insurance_companies where tenant_id=p_tenant_id), center_vehicle_visit_workflows as materialized (select * from public.vehicle_visit_workflows where tenant_id=p_tenant_id), center_vehicle_handover_records as materialized (select * from public.vehicle_handover_records where tenant_id=p_tenant_id), center_vehicle_inspection_releases as materialized (select * from public.vehicle_inspection_releases where tenant_id=p_tenant_id), entries as materialized (
  select e.* from public.vehicle_entries e$old$,
      $new$with center_vehicles as materialized (
  select id, tenant_id, brand, model, year, plate_number, vehicles.plate_letters, plate_country, vin_number, vin
  from public.vehicles where tenant_id=p_tenant_id and not idle_summary
), center_customers as materialized (
  select id, tenant_id, name, phone from public.customers where tenant_id=p_tenant_id and not idle_summary
), center_insurance_companies as materialized (
  select id, tenant_id, name from public.insurance_companies where tenant_id=p_tenant_id and not idle_summary
), center_vehicle_visit_workflows as materialized (
  select * from public.vehicle_visit_workflows where tenant_id=p_tenant_id
), finalized_exits as materialized (
  select vehicle_entry_id, work_order_id, review_return_id, vehicle_id
  from public.vehicle_handover_records where tenant_id=p_tenant_id and status='finalized'
), released_entries as materialized (
  select distinct vehicle_entry_id from public.vehicle_inspection_releases
  where tenant_id=p_tenant_id and status='signed' and returned_at is null
), entries as materialized (
  select __entry_columns__ from public.vehicle_entries e$new$),
    (4, $old$  select c.* from public.insurance_claims c$old$,
      $new$  select c.id,c.tenant_id,c.vehicle_id,c.customer_id,c.vehicle_entry_id,c.claim_number,c.status,c.repair_stage,
    c.vehicle_presence_status,c.workshop_arrival_date,c.created_at,c.approved_at,c.insurance_approved_at,
    c.work_started_at,c.work_completed_at,c.delivered_at,c.vehicle_delivered_at,c.cancelled_handover_signed_at,
    c.insurance_company,c.vehicle_owner_name,c.vehicle_owner_phone,c.vehicle_make,c.vehicle_model,c.vehicle_plate,c.vehicle_vin
  from public.insurance_claims c$new$),
    (5, $old$  select o.* from public.job_orders o$old$,
      $new$  select o.id,o.tenant_id,o.vehicle_id,o.claim_id,o.vehicle_entry_id,o.order_number,o.status,
    o.technician_name,o.work_order_type,o.work_started_at,o.work_completed_at,o.vehicle_presence_status,o.vehicle_delivered_at
  from public.job_orders o$new$),
    (6, $old$), entry_data as ($old$,
      $new$), finalized_entries as materialized (
  select distinct e.id from entries e join finalized_exits h on h.vehicle_entry_id=e.id
    and (h.work_order_id in (e.work_order_id,e.converted_work_order_id)
      or (h.review_return_id is not null and h.vehicle_id=e.vehicle_id))
), possible_idle_vehicles as materialized (
  -- A confirmed idle visit must have an approved stage, or no workflow
  -- (legacy evidence). Keep ALL its siblings in the duplicate window.
  select distinct e.vehicle_id from entries e
  left join center_vehicle_visit_workflows w on w.entry_id=e.id
  where p_tab='approval_idle' and e.vehicle_id is not null
    and (w.stage is null or w.stage='approved') and e.status not in ('Draft','Cancelled')
), entry_data as ($new$),
    (7, $old$    (to_jsonb(e) - array['declaration_ar','declaration_en','damage_map','vehicle_contents']) || jsonb_build_object($old$,
      $new$    (case when idle_summary then jsonb_build_object(
      'id',e.id,'tenant_id',e.tenant_id,'vehicle_id',e.vehicle_id,'status',e.status,
      'arrival_date',e.arrival_date,'arrival_time',e.arrival_time,'vehicle_location',e.vehicle_location,
      'insurance_claim_id',e.insurance_claim_id,'converted_claim_id',e.converted_claim_id,
      'work_order_id',e.work_order_id,'converted_work_order_id',e.converted_work_order_id,
      'vehicle_condition',e.vehicle_condition,'insurance_company_id',e.insurance_company_id,
      'insurance_snapshot',e.insurance_snapshot)
    else to_jsonb(e) end) || jsonb_build_object($new$),
    (8, $old$    exists(select 1 from center_vehicle_handover_records h where h.tenant_id=p_tenant_id and h.vehicle_entry_id=e.id
      and h.status='finalized'
      and (h.work_order_id in (e.work_order_id,e.converted_work_order_id)
        or (h.review_return_id is not null and h.vehicle_id=e.vehicle_id))) final_handover,
    exists(select 1 from center_vehicle_inspection_releases r where r.tenant_id=p_tenant_id and r.vehicle_entry_id=e.id
      and r.status='signed' and r.returned_at is null) temporary_release,$old$,
      $new$    exit_record.id is not null final_handover,
    released.vehicle_entry_id is not null temporary_release,$new$),
    (9, $old$  from entries e
  left join claim_data cd on cd.id=e.insurance_claim_id$old$,
      $new$  from entries e
  left join finalized_entries exit_record on exit_record.id=e.id
  left join released_entries released on released.vehicle_entry_id=e.id
  left join claim_data cd on cd.id=e.insurance_claim_id$new$),
    (10, $old$  where plate_digits is null
    or e.id in (select id from plate_entry_candidates)
    or e.vehicle_id in (select vehicle_id from plate_entry_candidates)$old$,
      $new$  where (p_tab<>'approval_idle' or e.vehicle_id in (select vehicle_id from possible_idle_vehicles))
    and (plate_digits is null
      or e.id in (select id from plate_entry_candidates)
      or e.vehicle_id in (select vehicle_id from plate_entry_candidates))$new$),
    (11, $old$      'entry',entry,'workflow',workflow,'final_handover',final_handover,'temporary_release',temporary_release))from raw_rows),'[]'::jsonb))$old$,
      $new$      -- The resolver needs operational evidence, not customer/contact or attachment
      -- payloads. Keep the original rows for filters, exports and scopeToken.
      'entry',jsonb_build_object(
        'id',entry->'id','tenant_id',entry->'tenant_id','vehicle_id',entry->'vehicle_id',
        'status',entry->'status','arrival_date',entry->'arrival_date','arrival_time',entry->'arrival_time',
        'vehicle_location',entry->'vehicle_location','insurance_claim_id',entry->'insurance_claim_id',
        'converted_claim_id',entry->'converted_claim_id','work_order_id',entry->'work_order_id',
        'converted_work_order_id',entry->'converted_work_order_id','_claimOnly',entry->'_claimOnly',
        '__inferredClaimLink',entry->'__inferredClaimLink','__inferredOrderLink',entry->'__inferredOrderLink',
        'vehicle_condition',jsonb_build_object('arrival_confirmation',entry#>'{vehicle_condition,arrival_confirmation}',
          'visit_purpose',entry#>'{vehicle_condition,visit_purpose}'),
        'claim',nullif(entry->'claim','null'::jsonb) - array['customer','vehicle','vehicle_owner_name','vehicle_owner_phone'],
        'converted_claim',nullif(entry->'converted_claim','null'::jsonb) - array['customer','vehicle','vehicle_owner_name','vehicle_owner_phone'],
        'work_order',entry->'work_order','converted_work_order',entry->'converted_work_order'),
      'workflow',workflow,'final_handover',final_handover,'temporary_release',temporary_release))from raw_rows),'[]'::jsonb))$new$),
    (12, $old$  select jsonb_build_object(
    'items',coalesce((select jsonb_agg(r order by intake_recorded_at desc nulls last,arrival_date_for_sort desc nulls last,arrival_time_for_sort desc nulls last,r->>'itemKey') from page_rows),'[]'::jsonb),$old$,
      $new$  select case when idle_summary then
    jsonb_build_object('summaryOnly',true,'total',(select count(*) from selected))
  else jsonb_build_object(
    'items',coalesce((select jsonb_agg(r order by intake_recorded_at desc nulls last,arrival_date_for_sort desc nulls last,arrival_time_for_sort desc nulls last,r->>'itemKey') from page_rows),'[]'::jsonb),$new$),
    (13, $old$    'tabs',(select jsonb_object_agg(tab,(select count(*) from stage_filtered where r->>'centerTab'=tab))
      from unnest(array['in_workshop','awaiting_arrival','with_customer','delivered','cancelled','needs_review']) tab),
    'stages',(select jsonb_object_agg(stage,(select count(*) from filtered where r->>'centerTab'=any(read_tabs)
      and (r->>'operationalStage'=stage or (stage='needs_review' and r->>'reviewReason' is not null))))
      from unnest(array['arrived','approved','in_progress','ready','delivered','cancelled','needs_review']) stage),$old$,
      $new$    'tabs',(select jsonb_build_object(
      'in_workshop',count(*) filter (where r->>'centerTab'='in_workshop'),
      'awaiting_arrival',count(*) filter (where r->>'centerTab'='awaiting_arrival'),
      'with_customer',count(*) filter (where r->>'centerTab'='with_customer'),
      'delivered',count(*) filter (where r->>'centerTab'='delivered'),
      'cancelled',count(*) filter (where r->>'centerTab'='cancelled'),
      'needs_review',count(*) filter (where r->>'centerTab'='needs_review')) from stage_filtered),
    'stages',(select jsonb_build_object(
      'arrived',count(*) filter (where r->>'operationalStage'='arrived'),
      'approved',count(*) filter (where r->>'operationalStage'='approved'),
      'in_progress',count(*) filter (where r->>'operationalStage'='in_progress'),
      'ready',count(*) filter (where r->>'operationalStage'='ready'),
      'delivered',count(*) filter (where r->>'operationalStage'='delivered'),
      'cancelled',count(*) filter (where r->>'operationalStage'='cancelled'),
      'needs_review',count(*) filter (where r->>'operationalStage'='needs_review' or r->>'reviewReason' is not null))
      from filtered where r->>'centerTab'=any(read_tabs)),$new$),
    (14, $old$  ) into result;$old$,
      $new$  ) end into result;$new$)
  ) as changes(seq, old_sql, new_sql) order by seq loop
    if (length(source)-length(replace(source,patch.old_sql,'')))/length(patch.old_sql) is distinct from 1 then
      raise exception 'VEHICLE_CENTER_READ_SOURCE_DRIFT: %',patch.seq;
    end if;
    source := replace(source, patch.old_sql, replace(patch.new_sql,'__entry_columns__',columns_sql));
  end loop;
  execute source;

-- Same predicates and grants. Correlate row columns as before but evaluate
-- STABLE session lookups once per statement, not once per candidate row.
-- Never overwrite an unrecognised policy, restrictive flag, role or WITH CHECK.
  perform set_config('search_path', 'pg_catalog, public, pg_temp', true);
  if exists (select 1 from pg_proc where oid in (
      'public.get_user_tenant_id()'::regprocedure, 'public.get_user_role()'::regprocedure,
      'public.get_user_email()'::regprocedure, 'public.has_role(uuid,public.app_role)'::regprocedure
    ) and provolatile <> 's') then
    raise exception 'VEHICLE_CENTER_AUTH_HELPER_DRIFT';
  end if;

  for item in select * from (values
    ('customers', 'rls_customers_select', 'SELECT', 'PERMISSIVE', '{authenticated}',
      $using$((tenant_id = get_user_tenant_id()) AND ((get_user_role() <> 'customer'::app_role) OR (email = get_user_email())))$using$),
    ('insurance_claims', 'rls_insurance_claims_select', 'SELECT', 'PERMISSIVE', '{authenticated}',
      $using$((tenant_id = get_user_tenant_id()) AND ((get_user_role() <> 'customer'::app_role) OR (customer_id IN ( SELECT c.id FROM customers c WHERE ((c.tenant_id = get_user_tenant_id()) AND (c.email = get_user_email()))))))$using$),
    ('insurance_companies', 'Financial roles read insurance_companies', 'SELECT', 'PERMISSIVE', '{authenticated}',
      $using$((tenant_id = get_user_tenant_id()) AND (get_user_role() = ANY (ARRAY['admin'::app_role, 'manager'::app_role, 'insurance'::app_role])))$using$),
    ('job_order_parts', 'Block customer role select', 'SELECT', 'RESTRICTIVE', '{authenticated}',
      $using$(get_user_role() <> 'customer'::app_role)$using$),
    ('job_order_parts', 'rls_job_order_parts_select', 'SELECT', 'PERMISSIVE', '{authenticated}',
      $using$(tenant_id = get_user_tenant_id())$using$),
    ('job_orders', 'Block customer role select', 'SELECT', 'RESTRICTIVE', '{authenticated}',
      $using$(get_user_role() <> 'customer'::app_role)$using$),
    ('job_orders', 'rls_job_orders_select', 'SELECT', 'PERMISSIVE', '{authenticated}',
      $using$((tenant_id = get_user_tenant_id()) AND (NOT has_role(( SELECT auth.uid() AS uid), 'customer'::app_role)))$using$),
    ('vehicle_entries', 'Staff manage vehicle entries', 'ALL', 'PERMISSIVE', '{public}',
      $using$((tenant_id = get_user_tenant_id()) AND (get_user_role() = ANY (ARRAY['admin'::app_role, 'manager'::app_role, 'insurance'::app_role, 'supervisor'::app_role, 'technician'::app_role])))$using$),
    ('vehicle_handover_records', 'vehicle_handover_records_read', 'SELECT', 'PERMISSIVE', '{authenticated}',
      $using$(tenant_id = get_user_tenant_id())$using$),
    ('vehicle_inspection_releases', 'vehicle_inspection_releases_staff_read', 'SELECT', 'PERMISSIVE', '{authenticated}',
      $using$((tenant_id = get_user_tenant_id()) AND (get_user_role() = ANY (ARRAY['admin'::app_role, 'manager'::app_role, 'insurance'::app_role, 'supervisor'::app_role])))$using$),
    ('vehicle_visit_transitions', 'vehicle_visit_transitions_staff_read', 'SELECT', 'PERMISSIVE', '{authenticated}',
      $using$((tenant_id = get_user_tenant_id()) AND (get_user_role() = ANY (ARRAY['admin'::app_role, 'manager'::app_role, 'supervisor'::app_role, 'technician'::app_role, 'insurance'::app_role])))$using$),
    ('vehicle_visit_workflows', 'vehicle_visit_workflows_staff_read', 'SELECT', 'PERMISSIVE', '{authenticated}',
      $using$((tenant_id = get_user_tenant_id()) AND (get_user_role() = ANY (ARRAY['admin'::app_role, 'manager'::app_role, 'supervisor'::app_role, 'technician'::app_role, 'insurance'::app_role])))$using$),
    ('vehicles', 'Customer sees only own vehicles', 'SELECT', 'RESTRICTIVE', '{authenticated}',
      $using$((get_user_role() <> 'customer'::app_role) OR (customer_id IN ( SELECT c.id FROM customers c WHERE ((c.tenant_id = get_user_tenant_id()) AND (c.email = get_user_email())))))$using$),
    ('vehicles', 'Tenant access vehicles', 'SELECT', 'PERMISSIVE', '{authenticated}',
      $using$(tenant_id = get_user_tenant_id())$using$)
  ) as policies(tbl, name, command, kind, audience, expected) loop
    select regexp_replace(qual, '[[:space:]]+', ' ', 'g') into before_expr
      from pg_policies where schemaname='public' and tablename=item.tbl and policyname=item.name
        and cmd=item.command and permissive=item.kind and roles::text=item.audience
        and (cmd='SELECT' or with_check is not null);
    if before_expr is distinct from item.expected then
      raise exception 'VEHICLE_CENTER_POLICY_DRIFT: %.%', item.tbl, item.name;
    end if;
    after_expr := replace(item.expected, 'get_user_tenant_id()', '(select public.get_user_tenant_id())');
    after_expr := replace(after_expr, 'get_user_role()', '(select public.get_user_role())');
    after_expr := replace(after_expr, 'get_user_email()', '(select public.get_user_email())');
    after_expr := replace(after_expr, $old$has_role(( SELECT auth.uid() AS uid), 'customer'::app_role)$old$,
      $new$(select public.has_role(auth.uid(), 'customer'::public.app_role))$new$);
    execute format('alter policy %I on public.%I using (%s)', item.name, item.tbl, after_expr);
  end loop;
  perform set_config('search_path', prev_path, true);
end
$upgrade$;
