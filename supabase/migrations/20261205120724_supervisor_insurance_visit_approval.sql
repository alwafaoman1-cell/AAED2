-- Supervisors may confirm the approval stage for an approved insurance claim.
-- Retain the existing claim update policy and cash, review and delivery guards.
do $supervisor_approval$
declare
  definition text;
  previous_gate constant text := $previous_gate$if v_role not in ('admin','manager','insurance') then
        raise exception 'VEHICLE_VISIT_APPROVAL_PERMISSION_DENIED';
      end if;
      if v_claim.id is not null then
        if app_private.workflow_requirements_enforced(v_tenant) and v_claim.status::text not in ('approved','paid') then$previous_gate$;
begin
  definition := replace(pg_get_functiondef(
    'public.advance_vehicle_visit(uuid,integer,text,timestamptz,text,text,uuid,jsonb)'::regprocedure
  ), chr(13), '');
  if cardinality(string_to_array(definition, previous_gate)) <> 2 then
    raise exception 'SUPERVISOR_INSURANCE_APPROVAL_SOURCE_DRIFT';
  end if;

  execute replace(definition, previous_gate, $supervisor_gate$if v_role not in ('admin','manager','insurance','supervisor')
        or (v_role = 'supervisor' and v_claim.id is null) then
        raise exception 'VEHICLE_VISIT_APPROVAL_PERMISSION_DENIED';
      end if;
      if v_claim.id is not null then
        if (v_role = 'supervisor' or app_private.workflow_requirements_enforced(v_tenant))
          and v_claim.status::text not in ('approved','paid') then$supervisor_gate$);
end $supervisor_approval$;
