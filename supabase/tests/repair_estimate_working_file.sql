-- Disposable local PostgreSQL only. psql -X -h 127.0.0.1 -d repair_estimate_test -f <this file>
-- Test the real number reservation and lifecycle functions with synthetic tenants.
-- Simulates Storage's persisted metadata and RLS, not the HTTP uploader.
\set ON_ERROR_STOP on
begin;
do $$ begin
  if current_database() <> 'repair_estimate_test' or inet_server_addr() is distinct from '127.0.0.1'::inet
    or to_regclass('public.insurance_claims') is not null then raise exception 'EMPTY_LOOPBACK_TEST_DB_ONLY'; end if;
end $$;
create role anon;
create role authenticated;
create schema auth;
create schema storage;
create schema app_private;
create function auth.uid() returns uuid language sql stable as $$ select current_setting('test.actor')::uuid $$;
create function public.get_user_tenant_id() returns uuid language sql stable as $$ select current_setting('test.tenant')::uuid $$;
set local test.actor = '10000000-0000-4000-8000-000000000001';
set local test.tenant = '20000000-0000-4000-8000-000000000001';
create table public.profiles(user_id uuid, tenant_id uuid, role text, account_status text, disabled_at timestamptz);
insert into public.profiles values
  (auth.uid(),public.get_user_tenant_id(),'insurance','active',null),
  ('10000000-0000-4000-8000-000000000002',public.get_user_tenant_id(),'manager','active',null),
  ('10000000-0000-4000-8000-000000000003',public.get_user_tenant_id(),'customer','active',null),
  ('10000000-0000-4000-8000-000000000004',public.get_user_tenant_id(),'supervisor','active',null);
create table public.insurance_claims(
  id uuid primary key, tenant_id uuid, created_at timestamptz default now(), updated_at timestamptz default now(),
  deleted_at timestamptz, estimate_date date default '2026-12-01', vehicle_id uuid default gen_random_uuid(),
  job_order_id uuid, auto_job_order_id uuid default gen_random_uuid(), status text default 'pending',
  approved_at timestamptz, insurance_approved_at timestamptz, notes text
);
create function public.touch() returns trigger language plpgsql as $$
begin new.updated_at := clock_timestamp(); return new; end $$;
create trigger touch before update on public.insurance_claims for each row execute function public.touch();
create table public.vehicle_media (
  id uuid default gen_random_uuid(), tenant_id uuid, claim_id uuid, vehicle_id uuid, work_order_id uuid,
  storage_bucket text, storage_path text, media_type text, category text, file_name text, mime_type text,
  file_size bigint, source text, uploaded_at timestamptz, uploaded_by uuid, updated_at timestamptz,
  deleted_at timestamptz, unique(tenant_id,storage_bucket,storage_path)
);
create table public.claim_audit_logs(tenant_id uuid, claim_id uuid, user_id uuid, action text,
  category text, file_path text, details jsonb, created_at timestamptz default now());
create table storage.objects(bucket_id text, name text, user_metadata jsonb,
  metadata jsonb default '{"size":4096,"mimetype":"application/pdf"}', primary key(bucket_id,name));
alter table storage.objects enable row level security;
create policy storage_fixture on storage.objects for all to authenticated
  using (bucket_id = 'insurance-docs' and split_part(name,'/',1) = public.get_user_tenant_id()::text);
grant usage on schema auth, storage to authenticated;
grant select,insert,update,delete on public.insurance_claims, public.vehicle_media, public.claim_audit_logs, storage.objects to authenticated;
\ir ../migrations/20260924100000_single_claim_estimate_lifecycle.sql
\ir ../migrations/20261129130547_fixed_claim_estimate_numbers.sql
\ir ../migrations/20261214133157_repair_estimate_working_file.sql

create function pg_temp.upload(r jsonb) returns void language sql security invoker as $$
  insert into storage.objects(bucket_id,name,user_metadata)
    values ('insurance-docs',r->>'path',jsonb_build_object('estimate_token',r->>'token'))
    on conflict(bucket_id,name) do update set user_metadata = excluded.user_metadata;
$$;
create function pg_temp.commit_pdf(id uuid,r jsonb) returns jsonb language plpgsql security invoker as $$
begin
  perform pg_temp.upload(r);
  return public.finish_repair_estimate_write(id,(r->>'token')::uuid,true);
end $$;
set local role authenticated;
do $$
declare
  id1 uuid := gen_random_uuid();
  id2 uuid := gen_random_uuid();
  actor uuid := auth.uid();
  tenant uuid := public.get_user_tenant_id();
  a text := repeat('a',64);
  b text := repeat('b',64);
  n text;
  r jsonb;
  s jsonb;
  original text;
  frozen text;
  t timestamptz;
begin
  insert into public.insurance_claims(id,tenant_id) values (id1,tenant),(id2,gen_random_uuid());
  n := public.reserve_claim_estimate_number(id1)->>'number';
  assert n = 'ALW-26-00001';
  select updated_at into t from public.insurance_claims where id = id1;
  begin
    perform public.begin_repair_estimate_write(id2,n,a);
    raise exception 'another tenant was permitted';
  exception when others then assert sqlerrm = 'CLAIM_NOT_FOUND_OR_FORBIDDEN',sqlerrm; end;
  perform set_config('test.actor','10000000-0000-4000-8000-000000000003',true);
  begin
    perform public.begin_repair_estimate_write(id1,n,a);
    raise exception 'customer was permitted';
  exception when others then assert sqlerrm = 'CLAIM_NOT_FOUND_OR_FORBIDDEN',sqlerrm; end;
  perform set_config('test.actor',actor::text,true);
  begin
    perform public.begin_repair_estimate_write(id1,'OTHER',a);
    raise exception 'wrong number accepted';
  exception when others then assert sqlerrm = 'CLAIM_ESTIMATE_NUMBER_NOT_RESERVED',sqlerrm; end;
  begin
    perform public.begin_repair_estimate_write(id1,n,a,t - interval '1 minute');
    raise exception 'stale form allowed';
  exception when others then assert sqlerrm = 'CLAIM_ESTIMATE_STALE',sqlerrm; end;
  r := public.begin_repair_estimate_write(id1,n,a,t);
  original := r->>'path';
  assert original like tenant::text || '/' || id1::text || '/claim_estimate/working-%.pdf';
  assert r->>'reuse' = 'false';
  begin
    perform public.finish_repair_estimate_write(id1,(r->>'token')::uuid,true);
    raise exception 'missing object published';
  exception when others then assert sqlerrm = 'CLAIM_ESTIMATE_UPLOAD_NOT_CONFIRMED',sqlerrm; end;
  perform set_config('test.actor','10000000-0000-4000-8000-000000000002',true);
  begin
    perform public.begin_repair_estimate_write(id1,n,b,t);
    raise exception 'parallel lease allowed';
  exception when others then assert sqlerrm = 'CLAIM_ESTIMATE_BUSY',sqlerrm; end;
  begin
    perform pg_temp.upload(r);
    raise exception 'wrong actor uploaded';
  exception when insufficient_privilege then null; end;
  begin
    perform public.finish_repair_estimate_write(id1,(r->>'token')::uuid,false);
    raise exception 'another actor aborted lease';
  exception when others then assert sqlerrm = 'CLAIM_ESTIMATE_STALE',sqlerrm; end;
  perform set_config('test.actor',actor::text,true);
  perform public.finish_repair_estimate_write(id1,(r->>'token')::uuid,false);
  assert not exists (select from public.claim_audit_logs) and not exists (select from public.vehicle_media);
  r := public.begin_repair_estimate_write(id1,n,a);
  assert r->>'path' = original;
  s := pg_temp.commit_pdf(id1,r);
  assert s->>'revision' = '1' and s->>'status' = 'ready';
  perform set_config('test.actor','10000000-0000-4000-8000-000000000004',true);
  assert exists (select from storage.objects where name = original), 'active supervisor could not read published estimate';
  perform set_config('test.actor','10000000-0000-4000-8000-000000000003',true);
  assert not exists (select from storage.objects where name = original), 'same-tenant customer read published estimate';
  perform set_config('test.actor',actor::text,true);
  assert (select m.work_order_id = c.auto_job_order_id and m.vehicle_id = c.vehicle_id and m.file_size = 4096
    from public.vehicle_media m join public.insurance_claims c on c.id = m.claim_id where c.id = id1);
  r := public.begin_repair_estimate_write(id1,n,a,(s->>'updated_at')::timestamptz);
  assert r->>'reuse' = 'true' and r->>'token' is null and r->>'path' = original;
  r := public.begin_repair_estimate_write(id1,n,b);
  assert r->>'path' = original and r->>'status' = 'draft';
  begin
    perform public.mark_claim_estimate_sent(id1);
    raise exception 'sent while writing';
  exception when others then assert sqlerrm = 'CLAIM_ESTIMATE_BUSY',sqlerrm; end;
  begin
    perform public.finish_repair_estimate_write(id1,(r->>'token')::uuid,true);
    raise exception 'previous object published under new hash';
  exception when others then assert sqlerrm = 'CLAIM_ESTIMATE_UPLOAD_NOT_CONFIRMED',sqlerrm; end;
  perform pg_temp.upload(r);
  update public.insurance_claims set notes = 'concurrent edit' where id = id1;
  begin
    perform public.finish_repair_estimate_write(id1,(r->>'token')::uuid,true);
    raise exception 'concurrent claim edit ignored';
  exception when others then assert sqlerrm = 'CLAIM_ESTIMATE_STALE',sqlerrm; end;
  perform public.finish_repair_estimate_write(id1,(r->>'token')::uuid,false);
  assert not exists (select from storage.objects where name = original), 'unconfirmed contents were visible';
  begin
    perform public.mark_claim_estimate_sent(id1);
    raise exception 'draft was sent';
  exception when others then assert sqlerrm = 'CLAIM_ESTIMATE_STALE',sqlerrm; end;
  r := public.begin_repair_estimate_write(id1,n,b);
  s := pg_temp.commit_pdf(id1,r);
  assert s->>'path' = original and s->>'revision' = '2';
  assert (select count(*) from public.vehicle_media) = 1 and (select count(*) from public.claim_audit_logs) = 2;
  begin
    perform public.seal_repair_estimate(id1,original,1,true);
    raise exception 'wrong revision sent';
  exception when others then assert sqlerrm = 'CLAIM_ESTIMATE_STALE',sqlerrm; end;
  select updated_at into t from public.insurance_claims where id = id1;
  perform set_config('test.actor','10000000-0000-4000-8000-000000000004',true);
  s := public.seal_repair_estimate(id1,original,2);
  assert s->>'status' = 'ready' and (s->>'updated_at')::timestamptz = t;
  begin
    perform public.seal_repair_estimate(id1,original,2,true);
    raise exception 'supervisor marked as sent';
  exception when others then assert sqlerrm = 'CLAIM_NOT_FOUND_OR_FORBIDDEN',sqlerrm; end;
  begin
    perform public.begin_repair_estimate_write(id1,n,b);
    raise exception 'supervisor modified estimate';
  exception when others then assert sqlerrm = 'CLAIM_NOT_FOUND_OR_FORBIDDEN',sqlerrm; end;
  perform set_config('test.actor',actor::text,true);
  r := public.begin_repair_estimate_write(id1,n,a);
  assert r->>'path' <> original, 'preparing an attachment did not freeze that path';
  perform public.finish_repair_estimate_write(id1,(r->>'token')::uuid,false);
  s := public.seal_repair_estimate(id1,original,2,true);
  assert s->>'status' = 'sent' and (s->>'updated_at')::timestamptz > t;
  s := public.seal_repair_estimate(id1,original,2,true);
  assert (select count(*) from public.claim_audit_logs where action = 'claim_estimate_sent') = 1;
  r := public.begin_repair_estimate_write(id1,n,b);
  assert r->>'reuse' = 'true' and r->>'status' = 'sent';
  r := public.begin_repair_estimate_write(id1,n,a);
  assert r->>'path' <> original;
  delete from storage.objects where name = original;
  assert not found;
  update storage.objects set user_metadata = '{}' where name = original;
  assert not found;
  s := pg_temp.commit_pdf(id1,r);
  frozen := s->>'path';
  assert s->>'status' = 'modified_after_send' and s->>'revision' = '3';
  update public.insurance_claims set status = 'approved' where id = id1;
  r := public.begin_repair_estimate_write(id1,n,b);
  assert r->>'path' not in (original,frozen);
  s := pg_temp.commit_pdf(id1,r);
  assert (select count(*) from public.vehicle_media) = 3;
  assert (select count(*) from storage.objects where name in (original,frozen)) = 2;
  perform set_config('test.actor','10000000-0000-4000-8000-000000000003',true);
  assert not exists (select from storage.objects where name in (original,frozen,s->>'path')), 'same-tenant customer read sealed estimate';
  perform set_config('test.actor',actor::text,true);
  raise notice 'PASS tenant, role, number, stale data, lease, Storage authorization, verified upload, same path, revision, audit, sealing and approval';
end $$;

-- An interrupted migration from a legacy PDF never takes ownership of it.
do $$
declare
  id3 uuid := gen_random_uuid();
  legacy text := public.get_user_tenant_id()::text || '/' || id3::text || '/claim_estimate/old-hash.pdf';
  n text;
  r jsonb;
begin
  insert into public.insurance_claims(id,tenant_id) values (id3,public.get_user_tenant_id());
  n := public.reserve_claim_estimate_number(id3)->>'number';
  insert into storage.objects(bucket_id,name) values ('insurance-docs',legacy);
  perform public.record_claim_estimate_document(id3,repeat('c',64),legacy,n);
  r := public.begin_repair_estimate_write(id3,n,repeat('c',64));
  assert r->>'reuse' = 'true' and r->>'path' = legacy;
  r := public.begin_repair_estimate_write(id3,n,repeat('d',64));
  assert r->>'path' <> legacy;
  perform pg_temp.upload(r);
  perform set_config('test.abandoned',r::text,true);
  perform set_config('test.id',id3::text,true);
end $$;
reset role;
update app_private.repair_estimate_work set expires_at = clock_timestamp() - interval '1 minute'
  where claim_id = current_setting('test.id')::uuid;
set local role authenticated;
do $$
declare
  id3 uuid := current_setting('test.id')::uuid;
  abandoned jsonb := current_setting('test.abandoned')::jsonb;
  n text;
  r jsonb;
begin
  select claim_estimate_number into n from public.insurance_claims where id = id3;
  assert not exists (select from storage.objects where name = abandoned->>'path');
  begin
    perform public.finish_repair_estimate_write(id3,(abandoned->>'token')::uuid,true);
    raise exception 'expired token accepted';
  exception when others then assert sqlerrm = 'CLAIM_ESTIMATE_STALE',sqlerrm; end;
  r := public.begin_repair_estimate_write(id3,n,repeat('d',64));
  assert r->>'path' = abandoned->>'path' and r->>'token' <> abandoned->>'token';
  begin
    perform pg_temp.upload(abandoned);
    raise exception 'late upload was accepted';
  exception when insufficient_privilege then null; end;
  perform pg_temp.commit_pdf(id3,r);
  assert exists (select from storage.objects where name like '%/old-hash.pdf' and user_metadata is null);
  raise notice 'PASS legacy PDF preserved, expired lease recovered, interrupted read and late upload blocked';
end $$;
rollback;
