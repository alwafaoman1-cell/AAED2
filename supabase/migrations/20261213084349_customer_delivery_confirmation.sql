-- The workshop handover is already final. Store one additional customer
-- acknowledgement without rewriting it or changing the visit, customer or order.
create table app_private.portal_delivery_confirmations (
  handover_id uuid primary key references public.vehicle_handover_records(id),
  tenant_id uuid not null references public.tenants(id),
  portal_id uuid not null references public.vehicle_customer_portals(id),
  session_hash text not null,
  digest text not null,
  document jsonb not null,
  signed_at timestamptz not null,
  constraint delivery_doc_size check (octet_length(document::text) < 1800000)
);
alter table app_private.portal_delivery_confirmations enable row level security;
revoke all on app_private.portal_delivery_confirmations from public, anon, authenticated, service_role;
create trigger portal_delivery_confirmation_immutable before update or delete on app_private.portal_delivery_confirmations
  for each row execute function app_private.custody_immutable();

-- Match the portal's latest final delivery. A stale link must never silently
-- switch to a different handover, including after a return visit.
create function app_private.portal_delivery_scope(p public.vehicle_customer_portals, requested uuid)
returns public.vehicle_handover_records language plpgsql set search_path='' as $$
declare h public.vehicle_handover_records;
begin
  select h0.* into h from public.vehicle_handover_records h0
    where h0.tenant_id=p.tenant_id and h0.vehicle_id=p.vehicle_id and h0.customer_id=p.customer_id
      and h0.status='finalized' order by h0.delivered_at desc,h0.created_at desc,h0.id desc limit 1 for share;
  if h.id is null or h.finalized_at is null or h.vehicle_entry_id is null
    or (requested is not null and h.id<>requested)
    or not exists(select 1 from public.vehicle_customer_delivery_approvals a
      where a.handover_id=h.id and a.tenant_id=p.tenant_id)
    or not exists(select 1 from public.vehicle_entries e
      where e.id=h.vehicle_entry_id and e.tenant_id=p.tenant_id and e.vehicle_id=p.vehicle_id
      and e.customer_id=p.customer_id and e.deleted_at is null and e.status not in ('Cancelled','Draft'))
    or not exists(select 1 from public.job_orders j
      where j.id=h.work_order_id and j.tenant_id=p.tenant_id and j.vehicle_id=p.vehicle_id
      and j.deleted_at is null and j.claim_id is not distinct from h.claim_id
      and ((h.review_return_id is null and j.customer_id=p.customer_id)
        or exists(select 1 from public.vehicle_review_returns r
          join public.vehicle_handover_records src on src.id=r.source_handover_id and src.tenant_id=r.tenant_id
            and src.vehicle_entry_id=r.source_entry_id and src.vehicle_id=p.vehicle_id and src.status='finalized'
            and src.work_order_id=j.id and src.claim_id is not distinct from h.claim_id
          where r.id=h.review_return_id and r.tenant_id=p.tenant_id and r.return_entry_id=h.vehicle_entry_id)))
  then raise exception 'PORTAL_DELIVERY_UNAVAILABLE'; end if;
  return h;
end $$;

create function app_private.portal_delivery_fields(h public.vehicle_handover_records)
returns jsonb language sql stable set search_path='' as $$
  select jsonb_build_object(
    'handover_id',h.id,'entry_id',e.id,'entry_number',e.entry_number,
    'receipt_number',h.receipt_number,'delivered_at',h.delivered_at,
    'vehicle',coalesce(nullif(btrim(concat_ws(' ',h.snapshot_json#>>'{documentSnapshot,vehicleType}',
      h.snapshot_json#>>'{documentSnapshot,model}',h.snapshot_json#>>'{documentSnapshot,year}')),''),
      btrim(concat_ws(' ',v.brand,v.model,v.year))),
    'plate',coalesce(nullif(h.snapshot_json#>>'{documentSnapshot,plateNumber}',''),btrim(concat_ws(' ',v.plate_number,v.plate_letters))),
    'mileage_out',coalesce(h.snapshot_json#>>'{documentSnapshot,mileageOut}',h.mileage_out),
    'vehicle_condition',h.vehicle_condition,
    'work_summary',coalesce(h.snapshot_json#>>'{documentSnapshot,workSummary}',h.work_summary),
    'parts_replaced',coalesce(h.snapshot_json#>>'{documentSnapshot,partsReplaced}',h.parts_replaced),
    'warranty_notes',coalesce(h.snapshot_json#>>'{documentSnapshot,warrantyNotes}',h.warranty_notes),
    'satisfaction_notes',h.satisfaction_notes,
    'workshop_representative',h.workshop_representative,'declaration_ar',coalesce(h.declaration_ar,''),
    'declaration_en',coalesce(h.declaration_en,''),
    'recipient_name',h.recipient_name,'recipient_id_number',coalesce(h.recipient_id_number,''),
    'recipient_phone',coalesce(h.recipient_phone,''),'has_delivery_photos',jsonb_array_length(h.delivery_photo_paths)>0,
    'photo_digest', encode(extensions.digest(h.delivery_photo_paths::text,'sha256'),'hex'),
    'photo_order_id',case when h.review_return_id is null and j.vehicle_entry_id=e.id and j.customer_id=e.customer_id then j.id end)
  from public.vehicle_entries e join public.vehicles v on v.id=e.vehicle_id and v.tenant_id=e.tenant_id
    join public.job_orders j on j.id=h.work_order_id and j.tenant_id=e.tenant_id
  where e.id=h.vehicle_entry_id and e.tenant_id=h.tenant_id
$$;

create function public.customer_vehicle_portal_delivery(p_token text,p_session text,p_handover_id uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
declare p public.vehicle_customer_portals; h public.vehicle_handover_records; fields jsonb;
  saved_at timestamptz; own_session boolean;
begin
  p:=app_private.portal_require(p_token,p_session);
  h:=app_private.portal_delivery_scope(p,p_handover_id);
  fields:=app_private.portal_delivery_fields(h);
  select c.signed_at, c.session_hash=encode(extensions.digest(p_session,'sha256'),'hex')
    into saved_at,own_session from app_private.portal_delivery_confirmations c
    where c.handover_id=h.id and c.portal_id=p.id and c.tenant_id=p.tenant_id;
  return fields || jsonb_build_object('digest',encode(extensions.digest(fields::text,'sha256'),'hex'),
    'signed_at',saved_at,'can_view_document',coalesce(own_session,false));
end $$;

-- Only the media service can receive storage references. Never include ID,
-- satisfaction, claim attachments or photos submitted by the portal recipient.
create function public.customer_vehicle_portal_delivery_media_scope(p_token text,p_session text,p_entry_id uuid,p_handover_id uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
declare p public.vehicle_customer_portals; h public.vehicle_handover_records;
begin
  p:=app_private.portal_require(p_token,p_session);
  h:=app_private.portal_delivery_scope(p,p_handover_id);
  if h.id is distinct from p_handover_id or h.vehicle_entry_id is distinct from p_entry_id then
    raise exception 'PORTAL_DELIVERY_UNAVAILABLE'; end if;
  return jsonb_build_object('tenant_id',p.tenant_id,'entry_id',h.vehicle_entry_id,'handover_id',h.id,
    'claim_id',h.claim_id,'paths',h.delivery_photo_paths);
end $$;

create function public.customer_vehicle_portal_confirm_delivery(
  p_token text,p_session text,p_handover_id uuid,p_digest text,p_name text,p_phone text,p_id_number text,
  p_signature text,p_identity_images jsonb,p_language text,p_consent boolean)
returns jsonb language plpgsql security definer set search_path='' as $$
declare p public.vehicle_customer_portals; h public.vehicle_handover_records; fields jsonb; doc jsonb;
  stamp timestamptz:=clock_timestamp(); img text; raw_bytes bytea; saved timestamptz;
begin
  p:=app_private.portal_require(p_token,p_session);
  h:=app_private.portal_delivery_scope(p,p_handover_id);
  fields:=app_private.portal_delivery_fields(h);
  if h.id is distinct from p_handover_id or fields is null
    or p_digest is distinct from encode(extensions.digest(fields::text,'sha256'),'hex')
  then raise exception 'PORTAL_DELIVERY_CHANGED'; end if;
  if p_consent is not true or coalesce(p_language,'') not in ('ar','en')
    or length(btrim(coalesce(p_name,''))) not between 1 and 160
    or length(btrim(coalesce(p_id_number,''))) not between 1 and 80
    or p_name ~ '[[:cntrl:]]' or p_id_number ~ '[[:cntrl:]]'
    or coalesce(p_phone,'') !~ '^[+]?[0-9]{7,15}$'
    or jsonb_typeof(p_identity_images) is distinct from 'array'
    or octet_length(p_identity_images::text)>1200020
    or octet_length(coalesce(p_signature,'')) not between 70 and 400000
    or p_signature !~ '^data:image/png;base64,[A-Za-z0-9+/]+={0,2}$'
  then raise exception 'PORTAL_DELIVERY_INVALID'; end if;
  raw_bytes:=decode(split_part(p_signature,',',2),'base64');
  if substring(raw_bytes from 1 for 8)<>decode('89504e470d0a1a0a','hex')
    or right(encode(raw_bytes,'hex'),16)<>'49454e44ae426082'
    or jsonb_array_length(p_identity_images)>2 then raise exception 'PORTAL_DELIVERY_INVALID'; end if;
  for img in select jsonb_array_elements_text(p_identity_images) loop
    if octet_length(coalesce(img,'')) not between 100 and 600000
      or img !~ '^data:image/jpeg;base64,[A-Za-z0-9+/]+={0,2}$'
    then raise exception 'PORTAL_DELIVERY_INVALID'; end if;
    raw_bytes:=decode(split_part(img,',',2),'base64');
    if substring(raw_bytes from 1 for 3)<>decode('ffd8ff','hex')
      or substring(raw_bytes from octet_length(raw_bytes)-1 for 2)<>decode('ffd9','hex')
    then raise exception 'PORTAL_DELIVERY_INVALID'; end if;
  end loop;
  doc:=fields || jsonb_build_object('recipient_name',btrim(p_name),'recipient_id_number',btrim(p_id_number),
    'recipient_phone',p_phone,'signature_data_url',p_signature,'identity_images',p_identity_images,
    'signed_at',stamp,'signed_language',p_language,'consent_version',1,'digest',p_digest);
  insert into app_private.portal_delivery_confirmations(handover_id,tenant_id,portal_id,session_hash,digest,document,signed_at)
    values (h.id,p.tenant_id,p.id,encode(extensions.digest(p_session,'sha256'),'hex'),p_digest,doc,stamp)
    on conflict(handover_id) do nothing returning signed_at into saved;
  if saved is null then
    -- Only an identical retry from the signing session is idempotent.
    select c.signed_at into saved from app_private.portal_delivery_confirmations c
      where c.handover_id=h.id and c.portal_id=p.id and c.tenant_id=p.tenant_id
      and c.session_hash=encode(extensions.digest(p_session,'sha256'),'hex')
      and (c.document-'signed_at')=(doc-'signed_at');
    if saved is null then raise exception 'PORTAL_DELIVERY_CHANGED'; end if;
  else
    insert into public.vehicle_customer_portal_audit(portal_id,action,details) values
      (p.id,'delivery_confirmed',jsonb_build_object('handover_id',h.id,'entry_id',h.vehicle_entry_id,
      'identity_pages',jsonb_array_length(p_identity_images),'language',p_language));
  end if;
  return jsonb_build_object('handover_id',h.id,'signed_at',saved,'digest',p_digest);
end $$;

-- The new recipient's ID, phone and signature never go into the general portal
-- projection. The document is available only to the still-active signing session.
create function public.customer_vehicle_portal_delivery_document(p_token text,p_session text,p_handover_id uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
declare p public.vehicle_customer_portals; h public.vehicle_handover_records; doc jsonb;
begin
  p:=app_private.portal_require(p_token,p_session);
  h:=app_private.portal_delivery_scope(p,p_handover_id);
  select c.document into doc from app_private.portal_delivery_confirmations c
    where c.handover_id=h.id and c.handover_id=p_handover_id and c.tenant_id=p.tenant_id and c.portal_id=p.id
    and c.session_hash=encode(extensions.digest(p_session,'sha256'),'hex');
  if doc is null then raise exception 'PORTAL_DELIVERY_UNAVAILABLE'; end if;
  return doc;
end $$;

revoke all on function app_private.portal_delivery_scope(public.vehicle_customer_portals,uuid),
  app_private.portal_delivery_fields(public.vehicle_handover_records),
  public.customer_vehicle_portal_delivery(text,text,uuid),
  public.customer_vehicle_portal_delivery_media_scope(text,text,uuid,uuid),
  public.customer_vehicle_portal_confirm_delivery(text,text,uuid,text,text,text,text,text,jsonb,text,boolean),
  public.customer_vehicle_portal_delivery_document(text,text,uuid)
from public, anon, authenticated, service_role;
grant execute on function public.customer_vehicle_portal_delivery_media_scope(text,text,uuid,uuid) to service_role;
grant execute on function public.customer_vehicle_portal_delivery(text,text,uuid),
  public.customer_vehicle_portal_confirm_delivery(text,text,uuid,text,text,text,text,text,jsonb,text,boolean),
  public.customer_vehicle_portal_delivery_document(text,text,uuid) to anon,authenticated;
