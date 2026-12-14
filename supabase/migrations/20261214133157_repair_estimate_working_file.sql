-- One writable PDF per claim. Existing paths are never adopted for overwrite.
-- A three-minute writer lease bridges the separate Storage and database requests.
create table app_private.repair_estimate_work (
  claim_id uuid primary key references public.insurance_claims(id) on delete cascade,
  tenant_id uuid not null,
  path text not null unique,
  sealed boolean not null default false,
  token uuid,
  writer uuid,
  expires_at timestamptz,
  expected_updated_at timestamptz,
  content_hash text not null,
  published_token uuid
);
alter table app_private.repair_estimate_work enable row level security;
revoke all on app_private.repair_estimate_work from public, anon, authenticated;

-- Narrow existing Storage policies only for these new filenames. A Storage
-- preflight may omit metadata. Publication always checks the persisted token.
create function app_private.repair_estimate_writable(p_path text, p_token text)
returns boolean language sql security definer set search_path = ''
as $$
  select exists (
    select 1 from app_private.repair_estimate_work w
    where w.path = p_path and w.tenant_id = public.get_user_tenant_id()
      and w.writer = auth.uid() and not w.sealed and w.expires_at > clock_timestamp()
      and w.token is not null and (p_token is null or p_token = w.token::text)
  );
$$;
revoke all on function app_private.repair_estimate_writable(text,text) from public, anon;
grant execute on function app_private.repair_estimate_writable(text,text) to authenticated;

create policy repair_estimate_insert on storage.objects as restrictive for insert to authenticated
with check (bucket_id <> 'insurance-docs' or name not like '%/claim_estimate/working-%.pdf'
  or app_private.repair_estimate_writable(name, user_metadata->>'estimate_token'));
create policy repair_estimate_update on storage.objects as restrictive for update to authenticated
using (bucket_id <> 'insurance-docs' or name not like '%/claim_estimate/working-%.pdf'
  or app_private.repair_estimate_writable(name, null))
with check (bucket_id <> 'insurance-docs' or name not like '%/claim_estimate/working-%.pdf'
  or app_private.repair_estimate_writable(name, user_metadata->>'estimate_token'));
create policy repair_estimate_delete on storage.objects as restrictive for delete to authenticated
using (bucket_id <> 'insurance-docs' or name not like '%/claim_estimate/working-%.pdf');

create function app_private.repair_estimate_current(c public.insurance_claims)
returns boolean language sql immutable set search_path = ''
as $$
  select c.claim_estimate_revision > 0 and c.claim_estimate_storage_path is not null
    and c.claim_estimate_generated_at is not null
    and (c.claim_estimate_modified_at is null or c.claim_estimate_generated_at >= c.claim_estimate_modified_at)
    and (c.claim_estimate_document_status in ('ready', 'sent')
      or (c.claim_estimate_document_status = 'modified_after_send'
        and c.claim_estimate_revision > coalesce(c.claim_estimate_sent_revision, 0)));
$$;
revoke all on function app_private.repair_estimate_current(public.insurance_claims) from public, anon, authenticated;

-- Prevent new links to a partially uploaded working PDF. The writer needs
-- readback during the lease. Previous sealed paths remain readable as archives.
create function app_private.repair_estimate_readable(p_path text)
returns boolean language sql security definer set search_path = ''
as $$
  -- Apply the same active staff boundary to current and archived media.
  select exists (
    select 1 from public.profiles p
    where p.user_id = auth.uid() and p.tenant_id = public.get_user_tenant_id()
      and p.account_status = 'active' and p.disabled_at is null
      and p.role::text in ('admin','manager','insurance','supervisor','technician')
  ) and coalesce((
    select coalesce(w.writer = auth.uid() and w.token is not null and w.expires_at > clock_timestamp(), false)
        or (w.published_token is not null and (w.sealed or app_private.repair_estimate_current(c)))
    from app_private.repair_estimate_work w
      join public.insurance_claims c on c.id = w.claim_id and c.tenant_id = w.tenant_id
    where w.path = p_path and w.tenant_id = public.get_user_tenant_id()
  ), exists (
    select from public.vehicle_media m where m.tenant_id = public.get_user_tenant_id()
      and m.storage_bucket = 'insurance-docs' and m.storage_path = p_path
      and m.category = 'claim_estimate' and m.deleted_at is null
  ));
$$;
revoke all on function app_private.repair_estimate_readable(text) from public, anon;
grant execute on function app_private.repair_estimate_readable(text) to authenticated;
create policy repair_estimate_select on storage.objects as restrictive for select to authenticated
using (bucket_id <> 'insurance-docs' or name not like '%/claim_estimate/working-%.pdf'
  or app_private.repair_estimate_readable(name));

-- Cover legacy sent/approval flows as well. The existing dirty trigger still
-- owns the claim field signature and the existing recorder owns revision math.
create function app_private.protect_repair_estimate()
returns trigger language plpgsql security definer set search_path = ''
as $$
declare
  w app_private.repair_estimate_work;
  publishing boolean := new.claim_estimate_storage_path is distinct from old.claim_estimate_storage_path
    or new.claim_estimate_generated_at is distinct from old.claim_estimate_generated_at
    or new.claim_estimate_content_hash is distinct from old.claim_estimate_content_hash
    or new.claim_estimate_revision is distinct from old.claim_estimate_revision;
  sending boolean := new.claim_estimate_document_status = 'sent' and
    (old.claim_estimate_document_status <> 'sent'
      or new.claim_estimate_sent_revision is distinct from old.claim_estimate_sent_revision);
begin
  select * into w from app_private.repair_estimate_work
    where claim_id = new.id and tenant_id = new.tenant_id;
  if (publishing or sending) and w.token is not null then
    raise exception 'CLAIM_ESTIMATE_BUSY';
  end if;
  if sending and (publishing or not app_private.repair_estimate_current(old)) then
    raise exception 'CLAIM_ESTIMATE_STALE';
  end if;
  if publishing and new.claim_estimate_storage_path like '%/claim_estimate/working-%.pdf'
     and (w.path is distinct from new.claim_estimate_storage_path or w.published_token is null
       or w.content_hash is distinct from new.claim_estimate_content_hash or w.sealed) then
    raise exception 'CLAIM_ESTIMATE_STALE';
  end if;
  if not w.sealed and w.path = new.claim_estimate_storage_path and
     (sending or new.status::text in ('approved','paid')
      or new.approved_at is not null or new.insurance_approved_at is not null) then
    update app_private.repair_estimate_work set sealed = true where claim_id = new.id;
  end if;
  return new;
end;
$$;
revoke all on function app_private.protect_repair_estimate() from public, anon, authenticated;
create trigger zz_protect_repair_estimate
before update of claim_estimate_storage_path, claim_estimate_generated_at, claim_estimate_content_hash,
  claim_estimate_revision, claim_estimate_document_status, claim_estimate_sent_revision,
  status, approved_at, insurance_approved_at on public.insurance_claims
for each row execute function app_private.protect_repair_estimate();

-- Serialize against the tenant claim before inspecting the private lease.
-- The only change to claim data here is a draft flag before overwriting a PDF.
create function app_private.repair_estimate_lease(
  p_action text, p_claim_id uuid, p_number text default null, p_hash text default null,
  p_updated_at timestamptz default null, p_token uuid default null, p_path text default null,
  p_revision integer default null
) returns jsonb language plpgsql security definer set search_path = ''
as $$
declare
  c public.insurance_claims;
  w app_private.repair_estimate_work;
  number_state jsonb;
  result jsonb;
  file_size bigint;
begin
  if auth.uid() is null or not exists (
    select from public.profiles p where p.user_id = auth.uid()
      and p.tenant_id = public.get_user_tenant_id() and p.account_status = 'active'
      and p.disabled_at is null and (p.role::text in ('admin','manager','insurance')
        or (p_action = 'seal' and p.role::text = 'supervisor'))
  ) then raise exception 'CLAIM_NOT_FOUND_OR_FORBIDDEN'; end if;
  -- Supervisors may freeze an attachment for the existing engineer-email
  -- workflow. Marking it sent or editing the estimate remains restricted.
  if p_action = 'send' then p_action := 'seal'; end if;
  select * into c from public.insurance_claims
    where id = p_claim_id and tenant_id = public.get_user_tenant_id() and deleted_at is null for update;
  if not found then raise exception 'CLAIM_NOT_FOUND_OR_FORBIDDEN'; end if;
  select * into w from app_private.repair_estimate_work where claim_id = c.id and tenant_id = c.tenant_id for update;
  result := jsonb_build_object('path', c.claim_estimate_storage_path, 'revision', c.claim_estimate_revision,
    'status', c.claim_estimate_document_status, 'updated_at', c.updated_at);

  if p_action in ('abort','commit') then
    if w.writer is distinct from auth.uid() or p_token is null or w.token is distinct from p_token then
      raise exception 'CLAIM_ESTIMATE_STALE';
    end if;
    if p_action = 'abort' then
      -- Never expose an overwritten but uncommitted PDF as a ready document.
      update app_private.repair_estimate_work set token = null, expires_at = null where claim_id = c.id;
      return result;
    end if;
    if w.sealed or w.expires_at <= clock_timestamp() or w.expected_updated_at is distinct from c.updated_at then
      raise exception 'CLAIM_ESTIMATE_STALE';
    end if;
    select (o.metadata->>'size')::bigint into file_size from storage.objects o
      where o.bucket_id = 'insurance-docs' and o.name = w.path
        and o.user_metadata->>'estimate_token' = p_token::text and o.metadata->>'mimetype' = 'application/pdf';
    if coalesce(file_size, 0) <= 0 then raise exception 'CLAIM_ESTIMATE_UPLOAD_NOT_CONFIRMED'; end if;
    update app_private.repair_estimate_work set token = null, expires_at = null, published_token = p_token
      where claim_id = c.id;
    return jsonb_build_object('path', w.path, 'hash', w.content_hash, 'size', file_size);
  end if;

  if w.token is not null and (w.expires_at > clock_timestamp() or p_action = 'seal') then
    raise exception 'CLAIM_ESTIMATE_BUSY';
  end if;
  number_state := public.get_claim_estimate_number_state(c.id);
  if (number_state->>'historical_conflict')::boolean then
    raise exception 'CLAIM_ESTIMATE_HISTORICAL_NUMBER_CONFLICT';
  end if;
  if number_state->>'number' is null or (p_action = 'begin' and p_number is distinct from (number_state->>'number')) then
    raise exception 'CLAIM_ESTIMATE_NUMBER_NOT_RESERVED';
  end if;
  if p_action = 'begin' then
    if p_updated_at is not null and c.updated_at is distinct from p_updated_at then
      raise exception 'CLAIM_ESTIMATE_STALE';
    end if;
    if coalesce(p_hash,'') !~ '^([0-9a-f]{64}|fnv1a-[0-9a-f]{8})$' then
      raise exception 'CLAIM_ESTIMATE_INVALID_HASH';
    end if;
  elsif p_action = 'seal' then
    if p_path is distinct from c.claim_estimate_storage_path or p_revision is distinct from c.claim_estimate_revision then
      raise exception 'CLAIM_ESTIMATE_STALE';
    end if;
  else raise exception 'CLAIM_ESTIMATE_INVALID_ACTION';
  end if;
  if app_private.repair_estimate_current(c)
     and (p_action = 'seal' or p_hash = c.claim_estimate_content_hash)
     and exists (select from storage.objects o where o.bucket_id = 'insurance-docs'
       and o.name = c.claim_estimate_storage_path and (o.metadata->>'size')::bigint > 0
       and (o.name not like '%/claim_estimate/working-%.pdf' or o.name <> w.path or
         (o.name = w.path and o.user_metadata->>'estimate_token' = w.published_token::text))) then
    if p_action = 'seal' then
      update app_private.repair_estimate_work set sealed = true where claim_id = c.id and path = p_path;
    elsif w.token is not null then
      update app_private.repair_estimate_work set token = null, expires_at = null where claim_id = c.id;
    end if;
    return result || jsonb_build_object('reuse', true, 'token', null);
  elsif p_action = 'seal' then
    raise exception 'CLAIM_ESTIMATE_STALE';
  end if;

  if w.path is null or w.sealed or (w.path = c.claim_estimate_storage_path and
    (c.claim_estimate_sent_revision = c.claim_estimate_revision or c.status::text in ('approved','paid')
      or c.approved_at is not null or c.insurance_approved_at is not null)) then
    w.path := c.tenant_id::text || '/' || c.id::text || '/claim_estimate/working-' || gen_random_uuid() || '.pdf';
  elsif w.path = c.claim_estimate_storage_path and c.claim_estimate_document_status <> 'draft' then
    update public.insurance_claims set claim_estimate_document_status = 'draft'
      where id = c.id returning * into c;
  end if;
  insert into app_private.repair_estimate_work
    (claim_id,tenant_id,path,token,writer,expires_at,expected_updated_at,content_hash)
    values (c.id,c.tenant_id,w.path,gen_random_uuid(),auth.uid(),clock_timestamp() + interval '3 minutes',c.updated_at,p_hash)
  on conflict (claim_id) do update set
    path = excluded.path, sealed = false, token = excluded.token, writer = excluded.writer,
    expires_at = excluded.expires_at, expected_updated_at = excluded.expected_updated_at,
    content_hash = excluded.content_hash, published_token = null
  returning * into w;
  return jsonb_build_object('reuse', false, 'path', w.path, 'token', w.token, 'revision', c.claim_estimate_revision,
    'status', c.claim_estimate_document_status, 'updated_at', c.updated_at);
end;
$$;
revoke all on function app_private.repair_estimate_lease(text,uuid,text,text,timestamptz,uuid,text,integer) from public, anon;
grant execute on function app_private.repair_estimate_lease(text,uuid,text,text,timestamptz,uuid,text,integer) to authenticated;

create function public.begin_repair_estimate_write(
  p_claim_id uuid, p_estimate_number text, p_content_hash text, p_expected_updated_at timestamptz default null
) returns jsonb language sql security invoker set search_path = ''
as $$
  select app_private.repair_estimate_lease('begin',p_claim_id,p_estimate_number,p_content_hash,p_expected_updated_at);
$$;

-- Keep the publishing writes under the caller's existing claim, media and audit
-- RLS. Any failure rolls back the lease commit and the whole revision together.
create function public.finish_repair_estimate_write(p_claim_id uuid, p_token uuid, p_commit boolean)
returns jsonb language plpgsql security invoker set search_path = ''
as $$
declare
  c public.insurance_claims;
  lease jsonb;
  result jsonb;
  file_name text;
begin
  lease := app_private.repair_estimate_lease(case when p_commit then 'commit' else 'abort' end,
    p_claim_id, p_token => p_token);
  if p_commit is not true then return lease; end if;
  select * into strict c from public.insurance_claims where id = p_claim_id and tenant_id = public.get_user_tenant_id();
  result := public.record_claim_estimate_document(c.id, lease->>'hash', lease->>'path', c.claim_estimate_number);
  file_name := 'Estimate-' || c.claim_estimate_number || '.pdf';
  insert into public.vehicle_media as m
    (tenant_id,claim_id,vehicle_id,work_order_id,storage_bucket,storage_path,media_type,category,
     file_name,mime_type,file_size,source,uploaded_at,uploaded_by)
    values (c.tenant_id,c.id,c.vehicle_id,coalesce(c.job_order_id,c.auto_job_order_id),'insurance-docs',
      lease->>'path','document','claim_estimate',file_name,'application/pdf',(lease->>'size')::bigint,
      'generated_claim_document',now(),auth.uid())
  on conflict (tenant_id,storage_bucket,storage_path) do update set
    vehicle_id = excluded.vehicle_id, work_order_id = excluded.work_order_id, file_name = excluded.file_name,
    file_size = excluded.file_size, uploaded_at = excluded.uploaded_at, updated_at = now(), uploaded_by = excluded.uploaded_by
  where m.claim_id = excluded.claim_id and m.deleted_at is null and m.category = 'claim_estimate';
  if not found then raise exception 'CLAIM_ESTIMATE_STALE'; end if;
  insert into public.claim_audit_logs (tenant_id,claim_id,user_id,action,category,file_path,details)
    values (c.tenant_id,c.id,auth.uid(),'document_generated','claim_estimate',lease->>'path',
      jsonb_build_object('estimate_number',c.claim_estimate_number,'revision',result->'revision',
        'content_hash',lease->>'hash','file_name',file_name,'mime_type','application/pdf'));
  return result || jsonb_build_object('path',lease->>'path',
    'updated_at',(select updated_at from public.insurance_claims where id = c.id));
end;
$$;

create function public.seal_repair_estimate(p_claim_id uuid, p_path text, p_revision integer, p_sent boolean default false)
returns jsonb language plpgsql security invoker set search_path = ''
as $$
declare
  result jsonb;
begin
  result := app_private.repair_estimate_lease(case when p_sent then 'send' else 'seal' end,
    p_claim_id,p_path => p_path,p_revision => p_revision);
  if p_sent then
    result := result || public.mark_claim_estimate_sent(p_claim_id);
    result := result || jsonb_build_object('updated_at',(select updated_at from public.insurance_claims where id = p_claim_id));
  end if;
  return result;
end;
$$;

revoke all on function public.begin_repair_estimate_write(uuid,text,text,timestamptz),
  public.finish_repair_estimate_write(uuid,uuid,boolean), public.seal_repair_estimate(uuid,text,integer,boolean)
  from public, anon;
grant execute on function public.begin_repair_estimate_write(uuid,text,text,timestamptz),
  public.finish_repair_estimate_write(uuid,uuid,boolean), public.seal_repair_estimate(uuid,text,integer,boolean)
  to authenticated;
