begin;

-- The short inspection is recorded before custody. Complete it against the
-- original entry only after the existing actual-arrival procedure has run.
create or replace function app_private.guard_new_intake_running_status()
returns trigger language plpgsql security definer set search_path='' as $$
declare
 missing_fields jsonb := '[]'::jsonb;
 enforce_requirements boolean;
 preliminary boolean := coalesce(NEW.vehicle_condition->'preliminary_inspection' = 'true'::jsonb,false);
 completed boolean := coalesce(NEW.vehicle_condition->'physical_intake_completed' = 'true'::jsonb,false);
 was_preliminary boolean := false;
 was_completed boolean := false;
 completing boolean;
 with_customer boolean;
begin
 if TG_OP='UPDATE' then
  was_preliminary := coalesce(OLD.vehicle_condition->'preliminary_inspection' = 'true'::jsonb,false);
  was_completed := coalesce(OLD.vehicle_condition->'physical_intake_completed' = 'true'::jsonb,false);
 end if;
 completing := preliminary and completed and not was_completed;
 with_customer := preliminary and not completed and NEW.vehicle_location='مع العميل'
  and NEW.vehicle_condition->>'arrival_confirmation'='pending';

 if preliminary or was_preliminary then
  if (TG_OP='UPDATE' and preliminary<>was_preliminary)
   or NEW.vehicle_condition->>'visit_purpose' is distinct from 'inspection'
   or (TG_OP='INSERT' and not coalesce(with_customer,false))
   or (was_completed and not completed) then
   raise exception 'VEHICLE_INTAKE_PRELIMINARY_STATE_INVALID';
  end if;
  if completing and (TG_OP<>'UPDATE'
   or OLD.vehicle_condition->>'arrival_confirmation' is distinct from 'confirmed'
   or nullif(OLD.vehicle_condition->>'arrival_confirmation_at','') is null
   or OLD.vehicle_location is distinct from 'داخل الورشة'
   or NEW.vehicle_location is distinct from 'داخل الورشة'
   or NEW.status not in ('Received','Issued','Converted to Claim','Converted to Work Order')) then
   raise exception 'VEHICLE_INTAKE_ARRIVAL_REQUIRED';
  end if;
  if coalesce(with_customer,false) then
   NEW.delivered_by := '{}'::jsonb;
   NEW.vehicle_contents := '{}'::jsonb;
   NEW.arrival_method := null;
   NEW.vehicle_location_bay := null;
   NEW.received_by_name := '';
  end if;
  NEW.vehicle_condition := NEW.vehicle_condition - 'preliminary_inspection_snapshot';
  if TG_OP='UPDATE' and OLD.vehicle_condition ? 'preliminary_inspection_snapshot' then
   NEW.vehicle_condition := NEW.vehicle_condition || jsonb_build_object(
    'preliminary_inspection_snapshot',OLD.vehicle_condition->'preliminary_inspection_snapshot');
  elsif coalesce(with_customer,false) and NEW.status in ('Received','Issued','Converted to Claim','Converted to Work Order') then
   NEW.vehicle_condition := NEW.vehicle_condition || jsonb_build_object('preliminary_inspection_snapshot',jsonb_build_object(
    'inspection_date',NEW.arrival_date,'inspection_time',NEW.arrival_time,
    'time_precision',NEW.vehicle_condition->>'arrival_time_precision',
    'running_status',NEW.vehicle_condition->>'running_status',
    'visible_damage',NEW.vehicle_condition->>'visible_damage',
    'notes',NEW.vehicle_condition->>'additional_notes','odometer',NEW.vehicle_snapshot->'mileage'));
  end if;
  if TG_OP='UPDATE' and OLD.vehicle_condition->>'arrival_confirmation'='confirmed' then
   NEW.arrival_date := OLD.arrival_date;
   NEW.arrival_time := OLD.arrival_time;
  end if;
 end if;

 if NEW.status in ('Received','Issued','Converted to Claim','Converted to Work Order')
  and (TG_OP='INSERT' or OLD.status='Draft' or completing)
  and coalesce(NEW.vehicle_condition->>'running_status','unknown') not in ('running','not_running') then
  missing_fields := missing_fields || jsonb_build_array('running_status');
 end if;
 if not coalesce(with_customer,false) and nullif(btrim(coalesce(NEW.delivered_by->>'full_name','')),'') is null
  and (TG_OP='INSERT' or NEW.delivered_by is distinct from OLD.delivered_by or completing
   or (OLD.status='Draft' and NEW.status in ('Received','Issued','Converted to Claim','Converted to Work Order'))) then
  missing_fields := missing_fields || jsonb_build_array('delivered_by');
 end if;
 if jsonb_array_length(missing_fields)>0 then
  enforce_requirements := app_private.workflow_requirements_enforced(NEW.tenant_id);
  if enforce_requirements then
   if missing_fields ? 'running_status' then raise exception 'VEHICLE_INTAKE_RUNNING_STATUS_REQUIRED'; end if;
   raise exception 'VEHICLE_INTAKE_INVALID_FORM';
  end if;
  if app_private.record_workflow_requirement_override(NEW.tenant_id,'vehicle_entry',NEW.id,
   'save_vehicle_entry',jsonb_build_object('missing_fields',missing_fields,'target_status',NEW.status,
    'intake_revision',NEW.intake_revision)) is null then raise exception 'WORKFLOW_OVERRIDE_NOT_CONFIRMED'; end if;
 end if;
 return NEW;
end $$;

revoke all on function app_private.guard_new_intake_running_status() from public,anon,authenticated,service_role;
drop trigger new_intake_running_status on public.vehicle_entries;
create trigger new_intake_running_status
 before insert or update of status,delivered_by,vehicle_condition,vehicle_location,arrival_date,arrival_time
 on public.vehicle_entries for each row execute function app_private.guard_new_intake_running_status();

-- Keep the existing RLS definer checks and immutable revision logic. Add the
-- same cutoff to staff signatures, link signatures and custody-link creation.
do $migration$
declare
 definition text;
 anchor text;
 routine regprocedure;
 guard text := $guard$ if e.vehicle_condition->'preliminary_inspection' = 'true'::jsonb
  and e.vehicle_condition->'physical_intake_completed' is distinct from 'true'::jsonb then
  raise exception 'CUSTODY_INTAKE_COMPLETION_REQUIRED';
 end if;
$guard$;
begin
 foreach routine in array array['app_private.custody_signature_bind()'::regprocedure,
  'app_private.custody_link_revision()'::regprocedure] loop
  definition := pg_get_functiondef(routine);
  anchor := ' NEW.intake_revision:=e.intake_revision;';
  if length(definition)-length(replace(definition,anchor,'')) <> length(anchor) then
   raise exception 'PRELIMINARY_INTAKE_SIGNATURE_DEFINITION_DRIFT';
  end if;
  execute replace(definition,anchor,guard || anchor);
 end loop;

 -- The existing public portal offers custody signatures for every projected
 -- entry. The staff-only preliminary report is a separate document.
 definition := pg_get_functiondef('public.customer_vehicle_portal_read(text,text)'::regprocedure);
 -- Preserve the original inspection clock. Only expose the confirmed arrival
 -- for a completed short intake, never the internal condition or snapshot.
 anchor := $clock$'arrival_date',e.arrival_date,'arrival_time',e.arrival_time$clock$;
 if length(definition)-length(replace(definition,anchor,'')) <> length(anchor) then
  raise exception 'PRELIMINARY_INTAKE_PORTAL_CLOCK_DEFINITION_DRIFT';
 end if;
 definition := replace(definition,anchor,anchor || $clock$,
 'vehicle_condition',case when e.vehicle_condition->'preliminary_inspection'='true'::jsonb
  and e.vehicle_condition->'physical_intake_completed'='true'::jsonb
  and e.vehicle_condition->>'arrival_confirmation'='confirmed'
  then jsonb_build_object('preliminary_inspection',true,
   'arrival_confirmation_at',e.vehicle_condition->>'arrival_confirmation_at') end$clock$);
 anchor := 'where e.tenant_id=p.tenant_id and e.vehicle_id=p.vehicle_id and e.customer_id=p.customer_id and e.deleted_at is null';
 if length(definition)-length(replace(definition,anchor,'')) <> length(anchor) then
  raise exception 'PRELIMINARY_INTAKE_PORTAL_DEFINITION_DRIFT';
 end if;
 execute replace(definition,anchor,anchor || $clause$
  and (e.vehicle_condition->'preliminary_inspection' is distinct from 'true'::jsonb
   or e.vehicle_condition->'physical_intake_completed' = 'true'::jsonb)$clause$);
end
$migration$;

commit;
