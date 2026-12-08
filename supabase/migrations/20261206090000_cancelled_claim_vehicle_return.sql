begin;

-- A legacy cancellation handover is signed on the claim. Keep its proof there
-- and record a separate arrival without fabricating a regular final handover.
create table app_private.cancelled_claim_vehicle_returns (
  tenant_id uuid not null references public.tenants(id),
  source_entry_id uuid primary key references public.vehicle_entries(id),
  claim_id uuid not null references public.insurance_claims(id),
  return_entry_id uuid unique references public.vehicle_entries(id),
  request_id uuid not null,
  recorded_by uuid not null,
  signed_at timestamptz not null,
  arrived_at timestamptz not null,
  recorded_at timestamptz not null default clock_timestamp(),
  transaction_id bigint not null default txid_current(),
  unique (tenant_id,request_id),
  check (arrived_at > signed_at and source_entry_id <> return_entry_id)
);

alter table app_private.cancelled_claim_vehicle_returns enable row level security;
revoke all on app_private.cancelled_claim_vehicle_returns from public, anon, authenticated, service_role;

-- The existing workflow projection is read-only to staff. Its reference lets
-- the cancelled visit show that this specific exit has verified evidence.
alter table public.vehicle_visit_workflows
  add column cancelled_claim_return_entry_id uuid references public.vehicle_entries(id);

do $patch$
declare
  definition text;
  anchor text := 'and c->>''cancelled_handover_signed_at'' is null';
begin
  definition := pg_get_functiondef('public.vehicle_visit_center_resolve_v1(jsonb,jsonb,boolean,boolean,text)'::regprocedure);
  if strpos(definition,anchor)=0 then raise exception 'CANCELLED_CLAIM_RETURN_CENTER_SOURCE_CHANGED'; end if;
  execute replace(definition,anchor,anchor || $body$
    and not coalesce(e->>'status'='Cancelled' and w->>'stage'='cancelled'
      and w->>'entry_id'=e->>'id' and w->>'tenant_id'=e->>'tenant_id' and w->>'vehicle_id'=e->>'vehicle_id'
      and (w->>'cancelled_claim_return_entry_id') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      and w->>'cancelled_claim_return_entry_id'<>e->>'id',false)
$body$);
end $patch$;

-- The old entry's location can reflect the signed exit once in the same
-- authenticated transaction that verifies the real return and closes the visit.
do $patch$
declare definition text; anchor text := ' -- A signed temporary inspection release changes custody, never final delivery.';
begin
  definition := pg_get_functiondef('app_private.custody_guard_exit_projection()'::regprocedure);
  if strpos(definition, anchor) = 0 then
    raise exception 'CANCELLED_CLAIM_RETURN_CUSTODY_SOURCE_CHANGED';
  end if;
  execute replace(definition,anchor,$body$
 if TG_TABLE_NAME='vehicle_entries' and n->>'status'='Cancelled'
  and o->>'status' is distinct from n->>'status'
  and exists (
    select 1 from app_private.cancelled_claim_vehicle_returns r
    join public.insurance_claims c on c.id=r.claim_id and c.tenant_id=r.tenant_id
    where r.source_entry_id=e_id and r.tenant_id=NEW.tenant_id
      and r.recorded_by=auth.uid() and r.transaction_id=txid_current()
      and r.return_entry_id is null
      and c.vehicle_entry_id=e_id and c.cancelled_handover_signed_at=r.signed_at
      and c.vehicle_id=(o->>'vehicle_id')::uuid
      and n-array['status','vehicle_location','vehicle_location_bay','insurance_claim_id','converted_claim_id','updated_at','updated_by']
        =o-array['status','vehicle_location','vehicle_location_bay','insurance_claim_id','converted_claim_id','updated_at','updated_by']
  ) then return NEW; end if;
$body$ || anchor);
end $patch$;

create function app_private.guard_cancelled_claim_return_context()
returns trigger language plpgsql security definer set search_path='' as $$
declare context jsonb:=new.vehicle_condition->'cancelled_claim_return';
begin
  if tg_op='UPDATE' then
    if context is distinct from old.vehicle_condition->'cancelled_claim_return' then
      raise exception 'CANCELLED_CLAIM_RETURN_CONTEXT_IMMUTABLE';
    end if;
  elsif context is not null and not exists (
    select 1 from app_private.cancelled_claim_vehicle_returns r
    where r.tenant_id=new.tenant_id and r.return_entry_id is null
      and r.transaction_id=txid_current() and r.recorded_by=auth.uid()
      and r.source_entry_id::text=context->>'source_entry_id'
      and r.claim_id=new.insurance_claim_id and r.claim_id::text=context->>'source_claim_id'
      and r.request_id::text=context->>'request_id'
  ) then
    raise exception 'CANCELLED_CLAIM_RETURN_CONTEXT_IMMUTABLE';
  end if;
  return new;
end $$;
revoke all on function app_private.guard_cancelled_claim_return_context() from public,anon,authenticated,service_role;
create trigger guard_cancelled_claim_return_context before insert or update on public.vehicle_entries
  for each row execute function app_private.guard_cancelled_claim_return_context();

create function public.create_cancelled_claim_vehicle_return(
  p_source_entry_id uuid, p_request_id uuid, p_reason text, p_condition text,
  p_notes text, p_delivered_by text, p_confirm_arrival boolean, p_mileage numeric,
  p_running_status text, p_new_damage boolean, p_new_damage_notes text, p_occurred_at timestamptz
) returns jsonb language plpgsql security definer set search_path='' as $$
declare
  tenant uuid:=public.get_user_tenant_id();
  actor uuid:=auth.uid();
  receiver text;
  source public.vehicle_entries%rowtype;
  workflow public.vehicle_visit_workflows%rowtype;
  claim public.insurance_claims%rowtype;
  prior app_private.cancelled_claim_vehicle_returns%rowtype;
  claim_id uuid;
  next_entry_id uuid;
  customer_data jsonb;
  vehicle_data jsonb;
  context jsonb;
  form jsonb;
  saved jsonb;
  missing_fields jsonb:='[]'::jsonb;
  exception_id uuid;
  running_status text:=coalesce(p_running_status,'unknown');
  local_arrival timestamp:=p_occurred_at at time zone 'Asia/Muscat';
begin
  if actor is null or tenant is null then raise exception 'CANCELLED_CLAIM_RETURN_FORBIDDEN'; end if;
  select p.full_name into receiver from public.profiles p
  where p.user_id=actor and p.tenant_id=tenant and p.account_status='active'
    and p.disabled_at is null and p.role::text in ('admin','manager');
  if not found then raise exception 'CANCELLED_CLAIM_RETURN_FORBIDDEN'; end if;

  if p_source_entry_id is null or p_request_id is null then
    raise exception 'CANCELLED_CLAIM_RETURN_DETAILS_REQUIRED';
  end if;
  -- Claim approval can lock the claim before inspecting its entry. Take the same
  -- order here, then verify the entry's links again under its own lock.
  select coalesce(e.insurance_claim_id,e.converted_claim_id) into claim_id
  from public.vehicle_entries e where e.id=p_source_entry_id and e.tenant_id=tenant and e.deleted_at is null;
  if claim_id is not null then
    select c.* into claim from public.insurance_claims c where c.id=claim_id and c.tenant_id=tenant for update;
  end if;
  select e.* into source from public.vehicle_entries e where e.id=p_source_entry_id and e.tenant_id=tenant
    and e.deleted_at is null for update;
  if not found then raise exception 'CANCELLED_CLAIM_RETURN_SOURCE_INVALID'; end if;

  select r.* into prior from app_private.cancelled_claim_vehicle_returns r
  where r.tenant_id=tenant and r.source_entry_id=source.id;
  if found then
    if not exists (select 1 from public.vehicle_entries e where e.id=prior.return_entry_id
      and e.tenant_id=tenant and e.deleted_at is null) then raise exception 'CANCELLED_CLAIM_RETURN_SOURCE_INVALID'; end if;
    return jsonb_build_object('entry_id',prior.return_entry_id,'existing',true);
  end if;

  if p_confirm_arrival is distinct from true or p_occurred_at is null or p_occurred_at > clock_timestamp()
    or p_mileage is not null and (p_mileage<0 or p_mileage>99999999)
    or running_status not in ('running','not_running','unknown')
    or length(coalesce(p_reason,''))>2000 or length(coalesce(p_condition,''))>2000
    or length(coalesce(p_notes,''))>4000 or length(coalesce(p_delivered_by,''))>200
    or length(coalesce(p_new_damage_notes,''))>2000 then
    raise exception 'CANCELLED_CLAIM_RETURN_DETAILS_REQUIRED';
  end if;

  select w.* into workflow from public.vehicle_visit_workflows w where w.entry_id=source.id
    and w.tenant_id=tenant for update;
  if not found or workflow.stage<>'cancelled' or workflow.review_reason is distinct from 'source_regressed'
    or workflow.vehicle_id is distinct from source.vehicle_id or source.status='Cancelled'
    or claim.id is null or claim.deleted_at is not null or claim.status::text<>'pending'
    or claim.vehicle_entry_id is distinct from source.id or claim.vehicle_id is distinct from source.vehicle_id
    or claim.customer_id is distinct from source.customer_id
    or coalesce(source.insurance_claim_id,source.converted_claim_id) is distinct from claim.id
    or (source.converted_claim_id is not null and source.converted_claim_id<>claim.id)
    or (source.insurance_claim_id is not null and source.insurance_claim_id<>claim.id)
    or claim.cancelled_handover_signed_at is null
    or coalesce(claim.cancelled_handover_signature_data_url,'') not like 'data:image/png;base64,_%'
    or nullif(btrim(claim.receiver_name),'') is null or nullif(btrim(claim.receiver_id_number),'') is null
    or source.work_order_id is not null or source.converted_work_order_id is not null
    or claim.job_order_id is not null or claim.auto_job_order_id is not null
    or public.vehicle_visit_evidence_stage(source.id) is distinct from 'arrived'
    or public.vehicle_visit_has_conflicting_entry(source.id)
    or claim.delivered_at is not null or claim.vehicle_delivered_at is not null
    or exists (select 1 from public.vehicle_entries e where e.tenant_id=tenant and e.id<>source.id
      and e.deleted_at is null and claim.id in (e.insurance_claim_id,e.converted_claim_id))
    or exists (select 1 from public.job_orders j where j.tenant_id=tenant
      and (j.claim_id=claim.id or j.vehicle_entry_id=source.id))
    or exists (select 1 from public.insurance_invoices i where i.tenant_id=tenant and i.claim_id=claim.id)
    or exists (select 1 from public.vehicle_handover_records h where h.tenant_id=tenant
      and h.vehicle_entry_id=source.id and h.status<>'cancelled')
    or exists (select 1 from public.vehicle_inspection_releases s where s.tenant_id=tenant
      and s.vehicle_entry_id=source.id and s.status='signed' and s.returned_at is null)
    or exists (select 1 from public.vehicle_entry_custody_receipts c where c.tenant_id=tenant
      and c.vehicle_entry_id=source.id and c.status in ('draft','issued','used'))
    or not exists (select 1 from public.vehicle_visit_transitions ev where ev.tenant_id=tenant and ev.entry_id=source.id
      and ev.revision=workflow.revision and ev.from_stage='arrived' and ev.to_stage='cancelled' and ev.source='claim') then
    raise exception 'CANCELLED_CLAIM_RETURN_SOURCE_INVALID';
  end if;
  if p_occurred_at <= claim.cancelled_handover_signed_at or p_occurred_at < workflow.changed_at
    or p_occurred_at < claim.vehicle_location_updated_at then
    raise exception 'CANCELLED_CLAIM_RETURN_TIME_INVALID';
  end if;
  perform 1 from public.claim_work_order_operations op where op.tenant_id=tenant and op.claim_id=claim.id for update;
  if exists (select 1 from public.claim_work_order_operations op where op.tenant_id=tenant and op.claim_id=claim.id
    and (op.work_order_id is not null or op.vehicle_delivered_at is not null or op.work_started_at is not null
      or op.work_completed_at is not null or op.vehicle_id is distinct from source.vehicle_id)) then
    raise exception 'CANCELLED_CLAIM_RETURN_SOURCE_INVALID';
  end if;

  if p_mileage is null then missing_fields:=missing_fields||jsonb_build_array('mileage'); end if;
  if running_status='unknown' then missing_fields:=missing_fields||jsonb_build_array('running_status'); end if;
  if p_new_damage is null then missing_fields:=missing_fields||jsonb_build_array('new_damage'); end if;
  if p_new_damage and length(btrim(coalesce(p_new_damage_notes,'')))<3 then missing_fields:=missing_fields||jsonb_build_array('new_damage_notes'); end if;
  if length(btrim(coalesce(p_reason,'')))<5 then missing_fields:=missing_fields||jsonb_build_array('reason'); end if;
  if length(btrim(coalesce(p_condition,'')))<3 then missing_fields:=missing_fields||jsonb_build_array('arrival_condition'); end if;
  if length(btrim(coalesce(p_delivered_by,'')))<2 then missing_fields:=missing_fields||jsonb_build_array('delivered_by'); end if;
  if jsonb_array_length(missing_fields)>0 then
    if app_private.workflow_requirements_enforced(tenant) then raise exception 'CANCELLED_CLAIM_RETURN_DETAILS_REQUIRED'; end if;
    exception_id:=app_private.record_workflow_requirement_override(tenant,'vehicle_review_return',p_request_id,
      'create_cancelled_claim_return',jsonb_build_object('missing_fields',missing_fields,'source_entry_id',source.id,'source_claim_id',claim.id));
    if exception_id is null then raise exception 'WORKFLOW_OVERRIDE_NOT_CONFIRMED'; end if;
  end if;

  select jsonb_build_object('name',c.name,'phone',c.phone,'customer_code',c.customer_code)
  into customer_data from public.customers c where c.id=source.customer_id and c.tenant_id=tenant and c.deleted_at is null;
  select jsonb_build_object('plate_number',v.plate_number,'plate_letters',v.plate_letters,'plate_country',v.plate_country,
    'make',v.brand,'model',v.model,'year',v.year,'color',v.color,'vin',coalesce(nullif(v.vin,''),v.vin_number),'mileage',p_mileage)
  into vehicle_data from public.vehicles v where v.id=source.vehicle_id and v.tenant_id=tenant and v.deleted_at is null;
  if customer_data is null or vehicle_data is null then raise exception 'CANCELLED_CLAIM_RETURN_SOURCE_INVALID'; end if;

  context:=jsonb_build_object('request_id',p_request_id,'source_entry_id',source.id,'source_entry_number',source.entry_number,
    'source_claim_id',claim.id,'source_handover_signed_at',claim.cancelled_handover_signed_at,'arrived_at',p_occurred_at,
    'mileage',p_mileage,'running_status',running_status,'new_damage',p_new_damage,
    'new_damage_notes',case when p_new_damage then btrim(coalesce(p_new_damage_notes,'')) else '' end,
    'reason',btrim(coalesce(p_reason,'')),'arrival_condition',btrim(coalesce(p_condition,'')),
    'notes',btrim(coalesce(p_notes,'')),'requirements_exception_id',exception_id);
  insert into app_private.cancelled_claim_vehicle_returns
    (tenant_id,source_entry_id,claim_id,request_id,recorded_by,signed_at,arrived_at)
  values (tenant,source.id,claim.id,p_request_id,actor,claim.cancelled_handover_signed_at,p_occurred_at);

  -- Keep the original intake snapshot and signatures. The operational claim link
  -- can have only one entry, and the historical association is kept above.
  update public.vehicle_entries e set status='Cancelled',vehicle_location='مع العميل',vehicle_location_bay=null,
    insurance_claim_id=null,converted_claim_id=null,updated_by=actor
  where e.id=source.id and e.tenant_id=tenant;
  if not exists (select 1 from public.vehicle_visit_workflows w where w.entry_id=source.id and w.tenant_id=tenant
    and w.stage='cancelled' and w.review_reason is null and w.revision=workflow.revision) then
    raise exception 'CANCELLED_CLAIM_RETURN_SAVE_NOT_CONFIRMED';
  end if;

  form:=jsonb_build_object('status','Issued','customer_id',source.customer_id,'vehicle_id',source.vehicle_id,
    'insurance_company_id',source.insurance_company_id,'insurance_claim_id',claim.id,
    'customer',customer_data,'vehicle',vehicle_data,'arrival_date',local_arrival::date,'arrival_time',local_arrival::time,
    'vehicle_location','داخل الورشة','received_by_name',receiver,
    'delivered_by',jsonb_build_object('full_name',btrim(coalesce(p_delivered_by,''))),
    'condition',jsonb_build_object('arrival_confirmation','confirmed','arrival_confirmation_at',p_occurred_at,
      'visit_purpose','workshop','running_status',running_status,'new_damage',p_new_damage,
      'new_damage_notes',context->>'new_damage_notes','condition_description',context->>'arrival_condition',
      'additional_notes',context->>'notes','cancelled_claim_return',context),
    'contents','{}'::jsonb,'damage_marks','[]'::jsonb,
    'insurance',jsonb_build_object('is_insurance_related',true,'claim_number',claim.claim_number,'company_name',claim.insurance_company),
    'declaration_ar',source.declaration_ar,'declaration_en',source.declaration_en);
  saved:=public.save_vehicle_entry_intake(null,null,form,null,null);
  next_entry_id:=(saved->'entry'->>'id')::uuid;
  if next_entry_id is null or not exists (
    select 1 from public.vehicle_entries e join public.vehicle_visit_workflows w on w.entry_id=e.id and w.tenant_id=e.tenant_id
    where e.id=next_entry_id and e.tenant_id=tenant and e.vehicle_id=source.vehicle_id and e.customer_id=source.customer_id
      and e.insurance_claim_id=claim.id and e.custody_receipt_required and e.vehicle_location='داخل الورشة'
      and w.stage='arrived' and w.review_reason is null
  ) then raise exception 'CANCELLED_CLAIM_RETURN_SAVE_NOT_CONFIRMED'; end if;

  update public.insurance_claims c set vehicle_entry_id=next_entry_id, vehicle_presence_status='in_workshop',
    workshop_arrival_date=p_occurred_at,vehicle_received_at=p_occurred_at,
    vehicle_location_section=null,vehicle_location_bay=null,vehicle_location_note=null,
    vehicle_location_updated_at=p_occurred_at,vehicle_location_updated_by=actor,updated_at=now()
  where c.id=claim.id and c.tenant_id=tenant and c.status::text='pending';
  if not found then raise exception 'CANCELLED_CLAIM_RETURN_SAVE_NOT_CONFIRMED'; end if;

  update public.claim_work_order_operations op set vehicle_presence_status='in_workshop',
    vehicle_received_at=p_occurred_at,vehicle_location_updated_at=p_occurred_at,vehicle_location_updated_by=actor,
    vehicle_location_section=null,vehicle_location_bay=null,vehicle_location_note=null,
    last_changed_from='vehicle_entry', last_changed_by=actor,updated_at=now()
  where op.tenant_id=tenant and op.claim_id=claim.id;

  update app_private.cancelled_claim_vehicle_returns r set return_entry_id=next_entry_id
  where r.source_entry_id=source.id and r.tenant_id=tenant;
  update public.vehicle_visit_workflows w set cancelled_claim_return_entry_id=next_entry_id
  where w.entry_id=source.id and w.tenant_id=tenant;
  insert into public.vehicle_entry_audit_logs (tenant_id,vehicle_entry_id,user_id,action,old_value,new_value,reason)
  values (tenant,source.id,actor,'vehicle_entry.cancelled_claim_return_closed',
      jsonb_build_object('status',source.status,'vehicle_location',source.vehicle_location,'insurance_claim_id',claim.id,
        'claim_workshop_arrival_date',claim.workshop_arrival_date,'claim_vehicle_location_updated_at',claim.vehicle_location_updated_at),
      context||jsonb_build_object('return_entry_id',next_entry_id),nullif(context->>'reason','')),
    (tenant,next_entry_id,actor,'vehicle_entry.cancelled_claim_return_created',null,context,nullif(context->>'reason',''));
  return jsonb_build_object('entry_id',next_entry_id,'existing',false,'requirements_exception_id',exception_id);
end $$;

revoke all on function public.create_cancelled_claim_vehicle_return(uuid,uuid,text,text,text,text,boolean,numeric,text,boolean,text,timestamptz) from public,anon,service_role;
grant execute on function public.create_cancelled_claim_vehicle_return(uuid,uuid,text,text,text,text,boolean,numeric,text,boolean,text,timestamptz) to authenticated;

create function public.get_cancelled_claim_vehicle_return(p_source_entry_id uuid)
returns jsonb language sql stable security definer set search_path='' as $$
  select jsonb_build_object('entry_id',r.return_entry_id,'source_claim_id',r.claim_id,'arrived_at',r.arrived_at)
  from app_private.cancelled_claim_vehicle_returns r
  join public.vehicle_entries e on e.id=r.return_entry_id and e.tenant_id=r.tenant_id and e.deleted_at is null
  where r.source_entry_id=p_source_entry_id and r.tenant_id=public.get_user_tenant_id()
    and exists (select 1 from public.profiles p where p.user_id=auth.uid() and p.tenant_id=r.tenant_id
      and p.account_status='active' and p.disabled_at is null and p.role::text in ('admin','manager','supervisor','insurance','technician'))
$$;
revoke all on function public.get_cancelled_claim_vehicle_return(uuid) from public,anon,service_role;
grant execute on function public.get_cancelled_claim_vehicle_return(uuid) to authenticated;

commit;

