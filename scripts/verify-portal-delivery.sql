\set ON_ERROR_STOP on
-- Run only against a clean, disposable loopback PostgreSQL 17 cluster with
-- pgcrypto available and "portal_test_admin" as the bootstrap superuser:
-- psql -X -h 127.0.0.1 -p <isolated-port> -U portal_test_admin -d postgres -f scripts/verify-portal-delivery.sql
-- The login/host/empty-database checks are deliberate. No hosted credentials.
begin;
do $guard$
begin
  if inet_server_addr() is distinct from '127.0.0.1'::inet
     or current_user <> 'portal_test_admin' or current_database() <> 'postgres'
     or exists (select from pg_tables where schemaname='public')
  then raise exception 'Run only on the disposable portal test cluster'; end if;
end $guard$;
set local statement_timeout='10s';
create role anon nologin;
create role authenticated nologin;
create role service_role nologin;
create schema extensions;
create extension pgcrypto with schema extensions;
create schema app_private;
create schema qa;
grant usage on schema qa to anon, authenticated, service_role;
create function qa.id(n integer) returns uuid language sql immutable as $$
  select ('00000000-0000-4000-8000-' || lpad(n::text,12,'0'))::uuid
$$;
create table qa.passed (label text primary key);
grant insert on qa.passed to anon,authenticated,service_role;
create function qa.check_that(label text, test boolean) returns void language plpgsql as $$
begin
  if test is not true then raise exception 'FAILED: %',label; end if;
  insert into qa.passed values (label);
end $$;
create function qa.denied(label text, stmt text, reason text) returns void language plpgsql as $$
begin
  begin
    execute stmt;
  exception when others then
    if sqlerrm <> reason then raise; end if;
    insert into qa.passed values (label);
    return;
  end;
  raise exception 'FAILED: % was allowed',label;
end $$;

-- Minimal supporting schema. Handover fields reflect the existing record and
-- retain the original ink, receiver ID reference and frozen vehicle snapshot.
create table public.tenants(id uuid primary key);
create table public.vehicles(id uuid primary key,tenant_id uuid,customer_id uuid,deleted_at timestamptz,
  brand text,model text,year integer,plate_number text,plate_letters text);
create table public.vehicle_entries(id uuid primary key,tenant_id uuid,vehicle_id uuid,customer_id uuid,
  deleted_at timestamptz,status text,entry_number text);
create table public.vehicle_visit_workflows(entry_id uuid,tenant_id uuid,stage text);
create table public.vehicle_review_returns(id uuid primary key,tenant_id uuid,source_handover_id uuid,
  source_entry_id uuid,return_entry_id uuid);
create table public.job_orders(id uuid primary key,tenant_id uuid,vehicle_id uuid,customer_id uuid,
  deleted_at timestamptz,claim_id uuid,vehicle_entry_id uuid);
create table public.vehicle_handover_records(
  id uuid primary key,tenant_id uuid,vehicle_id uuid,customer_id uuid,vehicle_entry_id uuid,
  work_order_id uuid,claim_id uuid,review_return_id uuid,status text,delivered_at timestamptz,created_at timestamptz,
  finalized_at timestamptz,receipt_number text,snapshot_json jsonb,mileage_out text,vehicle_condition text,
  work_summary text,parts_replaced text,warranty_notes text,satisfaction_notes text,
  workshop_representative text,declaration_ar text,declaration_en text,recipient_name text,
  recipient_phone text,recipient_id_number text,delivery_photo_paths jsonb,
  signature_data_url text,receiver_id_photo_url text);
create table public.vehicle_customer_portals(id uuid primary key,tenant_id uuid,vehicle_id uuid,customer_id uuid,
  token text unique,enabled boolean,access_version integer,override_until timestamptz);
create table public.vehicle_customer_portal_sessions(portal_id uuid,secret_hash text,access_version integer,expires_at timestamptz);
create table public.vehicle_customer_delivery_approvals(handover_id uuid primary key,tenant_id uuid);
create table public.vehicle_customer_portal_audit(portal_id uuid,action text,details jsonb);

-- Verbatim helpers from 20261112094812_vehicle_intake_custody_receipts.sql
-- and 20261114143701_unified_vehicle_customer_portal.sql.
create function app_private.custody_immutable() returns trigger language plpgsql set search_path='' as $$
begin raise exception 'CUSTODY_SIGNED_EVIDENCE_IMMUTABLE'; end $$;
create function app_private.portal_expiry(p public.vehicle_customer_portals) returns timestamptz language sql stable security definer set search_path='' as $$
 select case when exists(select 1 from public.vehicle_entries e left join public.vehicle_visit_workflows w on w.entry_id=e.id and w.tenant_id=e.tenant_id
 where e.tenant_id=p.tenant_id and e.vehicle_id=p.vehicle_id and e.customer_id=p.customer_id and e.deleted_at is null and e.status not in ('Cancelled','Draft') and coalesce(w.stage,'arrived') not in ('delivered','cancelled')) then null
 else coalesce(greatest(p.override_until,(select max(h.delivered_at)+interval '10 days' from public.vehicle_handover_records h where h.tenant_id=p.tenant_id and h.vehicle_id=p.vehicle_id and h.customer_id=p.customer_id and h.status='finalized')),'-infinity'::timestamptz) end
$$;
create function app_private.portal_active(p public.vehicle_customer_portals) returns boolean language sql stable security definer set search_path='' as $$
 select p.id is not null and p.enabled and exists(select 1 from public.vehicles v where v.id=p.vehicle_id and v.tenant_id=p.tenant_id and v.customer_id=p.customer_id and v.deleted_at is null)
 and (app_private.portal_expiry(p) is null or app_private.portal_expiry(p)>clock_timestamp())
$$;
create function app_private.portal_require(p_token text,p_session text) returns public.vehicle_customer_portals language plpgsql security definer set search_path='' as $$
declare p public.vehicle_customer_portals;
begin
 select * into p from public.vehicle_customer_portals where token=p_token for share;
 if not found or not app_private.portal_active(p) or not exists(select 1 from public.vehicle_customer_portal_sessions s where s.portal_id=p.id and s.access_version=p.access_version and s.expires_at>clock_timestamp() and s.secret_hash=encode(extensions.digest(coalesce(p_session,''),'sha256'),'hex')) then raise exception 'PORTAL_ACCESS_REQUIRED'; end if;
 return p;
end $$;

\ir ../supabase/migrations/20261213084349_customer_delivery_confirmation.sql

insert into public.tenants values(qa.id(1));
insert into public.vehicles values(qa.id(2),qa.id(1),qa.id(3),null,'Current','Car',2025,'0001','QA');
insert into public.vehicle_entries
  select qa.id(n),qa.id(1),qa.id(2),qa.id(3),null,'Converted to Work Order','ENTRY-'||n
  from generate_series(4,5) n;
insert into public.vehicle_visit_workflows select id,tenant_id,'delivered' from public.vehicle_entries;
insert into public.job_orders values(qa.id(6),qa.id(1),qa.id(2),qa.id(3),null,qa.id(7),qa.id(4));
insert into public.vehicle_handover_records
  select qa.id(n),qa.id(1),qa.id(2),qa.id(3),qa.id(n-4),qa.id(6),qa.id(7),null,'finalized',
    now()-(n-8)*interval '1 day',now(),now(),'QA-VH-'||n,
    '{"documentSnapshot":{"vehicleType":"Saved","model":"Car","year":2024,"plateNumber":"0001 QA",
      "mileageOut":0,"workSummary":"Frozen work","partsReplaced":"Frozen parts","warrantyNotes":"Frozen terms"}}'::jsonb,
    '321','Good','Synthetic work','Synthetic parts','Terms','Notes','Technician','Synthetic AR','Synthetic EN',
    'Original','00000000','OLD-ID',jsonb_build_array('claims/'||qa.id(7)||'/delivery/test.webp'),
    'original-signature','private-id-reference' from generate_series(8,9) n;
create temp table originals as table public.vehicle_handover_records;
insert into public.vehicle_customer_portals values(qa.id(10),qa.id(1),qa.id(2),qa.id(3),repeat('f',64),true,1,null);
insert into public.vehicle_customer_portal_sessions
  select qa.id(10),encode(extensions.digest(repeat(ch,64),'sha256'),'hex'),1,now()+interval '10 minutes'
  from unnest(array['a','b']) ch;

-- Tiny valid PNG and JPEG fixtures, no personal data.
create function qa.png() returns text language sql as $$
  select 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAABHNCSVQICAgIfAhkiAAAAAFzUkdCAK7OHOkAAAAUSURBVAiZY2RgYPjPwMDAwMQABQAOKAEDtjjK0wAAAABJRU5ErkJggg=='
$$;
create function qa.jpg() returns text language sql as $$
  select 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQEAYABgAAD/2wBDAAMCAgMCAgMDAwMEAwMEBQgFBQQEBQoHBwYIDAoMDAsKCwsNDhIQDQ4RDgsLEBYQERMUFRUVDA8XGBYUGBIUFRT/2wBDAQMEBAUEBQkFBQkUDQsNFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBT/wAARCAAEAAQDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwD8tNW1a+1/Vb3U9TvbjUdSvZnubq8u5WlmnldizyO7ElmZiSWJJJJJooooA//Z'
$$;
create function qa.details(session_key text default 'a', handover integer default 8) returns jsonb language sql as $$
  select public.customer_vehicle_portal_delivery(repeat('f',64), repeat(session_key,64), qa.id(handover))
$$;
create function qa.doc(session_key text default 'a') returns jsonb language sql as $$
  select public.customer_vehicle_portal_delivery_document(repeat('f',64), repeat(session_key,64), qa.id(8))
$$;
create function qa.sign(session_key text default 'a', signer text default 'Other Recipient',
  ink text default qa.png(), pages jsonb default jsonb_build_array(qa.jpg()), consent boolean default true,
  digest text default null) returns jsonb language sql as $$
  select public.customer_vehicle_portal_confirm_delivery(
    repeat('f',64),repeat(session_key,64),qa.id(8),coalesce(digest,qa.details(session_key)->>'digest'),
    signer,'+96800000001','QA-ID-2',ink,pages,'en',consent)
$$;

set local role anon;
select qa.denied('approval required', 'select qa.details()', 'PORTAL_DELIVERY_UNAVAILABLE');
reset role;
insert into public.vehicle_customer_delivery_approvals values(qa.id(8),qa.id(1)),(qa.id(9),qa.id(1));
update public.vehicles set customer_id=qa.id(20);
select qa.denied('wrong current owner','select qa.details()', 'PORTAL_ACCESS_REQUIRED');
update public.vehicles set customer_id=qa.id(3);
update public.job_orders set claim_id=qa.id(20);
select qa.denied('claim mismatch','select qa.details()', 'PORTAL_DELIVERY_UNAVAILABLE');
update public.job_orders set claim_id=qa.id(7);
update public.job_orders set customer_id=qa.id(13);
select qa.denied('ordinary visit rejects different financial customer','select qa.details()', 'PORTAL_DELIVERY_UNAVAILABLE');
update public.job_orders set customer_id=qa.id(3);
set local role anon;
select qa.denied('bad session', $$select qa.details('x')$$, 'PORTAL_ACCESS_REQUIRED');
select qa.denied('stale approved handover', $$select qa.details('a',9)$$, 'PORTAL_DELIVERY_UNAVAILABLE');
select qa.denied('document not signed','select qa.doc()', 'PORTAL_DELIVERY_UNAVAILABLE');
select qa.check_that('verified projection', (select
  d->>'entry_number'='ENTRY-4' and d->>'receipt_number'='QA-VH-8' and d->>'mileage_out'='0'
  and d->>'vehicle'='Saved Car 2024' and d->>'warranty_notes'='Frozen terms' and d->>'satisfaction_notes'='Notes'
  and d->>'photo_order_id'=qa.id(6)::text and d->>'recipient_name'='Original'
  and not d ?| array['delivery_photo_paths','receiver_id_photo_url','signature_data_url','identity_images','session_hash']
  from (select qa.details() d) x));
select qa.denied('stale digest', $$select qa.sign(digest=>'stale')$$, 'PORTAL_DELIVERY_CHANGED');
select qa.denied('no consent', 'select qa.sign(consent=>false)', 'PORTAL_DELIVERY_INVALID');
select qa.denied('invalid PNG bytes', $$select qa.sign(ink=>replace(qa.jpg(),'image/jpeg','image/png'))$$, 'PORTAL_DELIVERY_INVALID');
select qa.denied('invalid JPEG bytes', $$select qa.sign(pages=>jsonb_build_array(replace(qa.png(),'image/png','image/jpeg')))$$, 'PORTAL_DELIVERY_INVALID');
select qa.denied('too many pages','select qa.sign(pages=>jsonb_build_array(qa.jpg(),qa.jpg(),qa.jpg()))', 'PORTAL_DELIVERY_INVALID');
select qa.denied('unconverted PDF', $$select qa.sign(pages=>jsonb_build_array('data:application/pdf;base64,AAAA'))$$, 'PORTAL_DELIVERY_INVALID');

reset role;
select qa.check_that('no invalid writes',not exists(table app_private.portal_delivery_confirmations));
select qa.check_that('no direct table access',not exists(
  select from unnest(array['anon','authenticated','service_role']) r
  where has_table_privilege(r,'app_private.portal_delivery_confirmations','SELECT,INSERT,UPDATE,DELETE')));
select qa.check_that('service-only media privileges',(
  select has_function_privilege('service_role',f,'EXECUTE')
    and not has_function_privilege('anon',f,'EXECUTE') and not has_function_privilege('authenticated',f,'EXECUTE')
  from (select 'public.customer_vehicle_portal_delivery_media_scope(text,text,uuid,uuid)' as f) x));
set local role service_role;
select qa.check_that('media scope for exact visit', (select d->'paths'=jsonb_build_array('claims/'||qa.id(7)||'/delivery/test.webp')
  and d->>'entry_id'=qa.id(4)::text and d->>'handover_id'=qa.id(8)::text
  and not d ?| array['identity_images','signature_data_url','receiver_id_photo_url']
  from (select public.customer_vehicle_portal_delivery_media_scope(repeat('f',64),repeat('a',64),qa.id(4),qa.id(8)) d) x));
select qa.denied('media wrong visit', $$select public.customer_vehicle_portal_delivery_media_scope(
  repeat('f',64),repeat('a',64),qa.id(5),qa.id(8))$$, 'PORTAL_DELIVERY_UNAVAILABLE');

reset role;
set local role anon;
select qa.check_that('sign and read back', (qa.sign()->>'handover_id')=qa.id(8)::text);
select qa.check_that('signed confirmation prefers the frozen delivery snapshot including zero mileage',(select
  d->>'mileage_out'='0' and d->>'work_summary'='Frozen work'
  and d->>'parts_replaced'='Frozen parts' and d->>'warranty_notes'='Frozen terms'
  from (select qa.doc() d) x));
select qa.check_that('recipient and evidence on signed document',(select d->>'recipient_name'='Other Recipient'
  and d->>'recipient_id_number'='QA-ID-2' and d->>'recipient_phone'='+96800000001'
  and d->>'signature_data_url'=qa.png() and d->'identity_images'=jsonb_build_array(qa.jpg())
  and d->>'signed_language'='en' and d->>'signed_at'=qa.details()->>'signed_at' and d->>'digest'=qa.details()->>'digest'
  from (select qa.doc() d) x));
select qa.check_that('same signing session can read',(qa.details()->>'can_view_document')::boolean);
select qa.check_that('identical retry is idempotent', qa.sign()->>'signed_at'=qa.doc()->>'signed_at');
select qa.denied('cannot replace recipient', $$select qa.sign(signer=>'Different')$$, 'PORTAL_DELIVERY_CHANGED');
set local role authenticated;
select qa.denied('second session cannot sign again', $$select qa.sign('b')$$, 'PORTAL_DELIVERY_CHANGED');
select qa.denied('second session cannot read signed document', $$select qa.doc('b')$$, 'PORTAL_DELIVERY_UNAVAILABLE');
select qa.check_that('second session sees status only',(select not (d->>'can_view_document')::boolean
  and d->>'signed_at' is not null and d->>'recipient_name'='Original' and d::text not like '%QA-ID-2%'
  and not d ?| array['identity_images','signature_data_url','session_hash'] from (select qa.details('b') d) x));
reset role;
select qa.check_that('single private confirmation',(select count(*)=1 from app_private.portal_delivery_confirmations));
select qa.check_that('single redacted audit',(select count(*)=1 and bool_and(details->>'identity_pages'='1'
  and details::text not like '%QA-ID-2%' and details::text not like '%base64%')
  from public.vehicle_customer_portal_audit where action='delivery_confirmed'));
select qa.denied('no confirmation updates', $$update app_private.portal_delivery_confirmations set document='{}'$$, 'CUSTODY_SIGNED_EVIDENCE_IMMUTABLE');
select qa.denied('no confirmation deletes','delete from app_private.portal_delivery_confirmations', 'CUSTODY_SIGNED_EVIDENCE_IMMUTABLE');
select qa.check_that('original handovers unchanged',
  not exists(table originals except table public.vehicle_handover_records)
  and not exists(table public.vehicle_handover_records except table originals));

-- A review may reuse a previous financial customer's work order, but only
-- through a verified source handover. Its old photos and recipient stay private.
insert into public.vehicle_entries values
  (qa.id(14),qa.id(1),qa.id(2),qa.id(13),null,'Converted to Work Order','SOURCE'),
  (qa.id(15),qa.id(1),qa.id(2),qa.id(3),null,'Issued','REVIEW');
insert into public.vehicle_visit_workflows values(qa.id(14),qa.id(1),'delivered'),(qa.id(15),qa.id(1),'delivered');
insert into public.job_orders values(qa.id(16),qa.id(1),qa.id(2),qa.id(13),null,qa.id(17),qa.id(14));
insert into public.vehicle_handover_records(id,tenant_id,vehicle_id,customer_id,vehicle_entry_id,work_order_id,
  claim_id,review_return_id,status,delivered_at,created_at,finalized_at,receipt_number,recipient_name,delivery_photo_paths,
  mileage_out,work_summary,parts_replaced,warranty_notes)
values
  (qa.id(18),qa.id(1),qa.id(2),qa.id(13),qa.id(14),qa.id(16),qa.id(17),null,'finalized',now()-interval '2 days',
   now()-interval '2 days',now()-interval '2 days','VH-SOURCE','Private Source',jsonb_build_array('claims/'||qa.id(17)||'/delivery/source.webp'),
   null,null,null,null),
  (qa.id(19),qa.id(1),qa.id(2),qa.id(3),qa.id(15),qa.id(16),qa.id(17),qa.id(20),'finalized',clock_timestamp(),
   clock_timestamp(),clock_timestamp(),'VH-REVIEW','Review Recipient','[]',
   '1543','Review work','Review parts','Review terms');
insert into public.vehicle_customer_delivery_approvals values(qa.id(19),qa.id(1));
select qa.denied('review mapping required', $$select qa.details('a',19)$$,'PORTAL_DELIVERY_UNAVAILABLE');
insert into public.vehicle_review_returns values(qa.id(20),qa.id(1),qa.id(18),qa.id(4),qa.id(15));
select qa.denied('wrong source visit rejected', $$select qa.details('a',19)$$,'PORTAL_DELIVERY_UNAVAILABLE');
update public.vehicle_review_returns set source_entry_id=qa.id(14),return_entry_id=qa.id(4);
select qa.denied('wrong return visit rejected', $$select qa.details('a',19)$$,'PORTAL_DELIVERY_UNAVAILABLE');
update public.vehicle_review_returns set return_entry_id=qa.id(15),source_handover_id=qa.id(8),source_entry_id=qa.id(4);
select qa.denied('wrong source claim and order rejected', $$select qa.details('a',19)$$,'PORTAL_DELIVERY_UNAVAILABLE');
update public.vehicle_review_returns set source_handover_id=qa.id(18),source_entry_id=qa.id(14);
set local role anon;
select qa.check_that('missing document snapshot falls back to this handover only',(select
  d->>'mileage_out'='1543' and d->>'work_summary'='Review work'
  and d->>'parts_replaced'='Review parts' and d->>'warranty_notes'='Review terms'
  from (select qa.details('a',19) d) x));
select qa.check_that('verified review with a separate financial customer',(select
  d->>'entry_number'='REVIEW' and d->>'receipt_number'='VH-REVIEW' and d->>'recipient_name'='Review Recipient'
  and d->>'photo_order_id' is null and (d->>'has_delivery_photos')::boolean is false
  and d::text not like '%Private Source%' and d::text not like '%source.webp%'
  from (select qa.details('a',19) d) x));
set local role service_role;
select qa.check_that('review excludes all source handover photos',(select d->'paths'='[]'::jsonb
  and d->>'entry_id'=qa.id(15)::text and d->>'handover_id'=qa.id(19)::text
  from (select public.customer_vehicle_portal_delivery_media_scope(repeat('f',64),repeat('a',64),qa.id(15),qa.id(19)) d) x));
reset role;
update public.vehicle_customer_portals set enabled=false;
select qa.denied('paused portal closes document','select qa.doc()', 'PORTAL_ACCESS_REQUIRED');
update public.vehicle_customer_portals set enabled=true,access_version=2;
select qa.denied('old session remains revoked','select qa.doc()', 'PORTAL_ACCESS_REQUIRED');
select count(*) as portal_delivery_checks_passed from qa.passed;
rollback;
