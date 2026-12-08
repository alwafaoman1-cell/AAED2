-- Capture confirmed work-order actions that otherwise have no actor history.
-- The trigger shares the business transaction and writes only event codes and
-- photo counts. Existing visit, claim and file flows keep their own records.
create or replace function app_private.capture_supervisor_work_order_activity()
returns trigger
language plpgsql
security definer
set search_path = ''
as $capture$
declare
  actor_id uuid := auth.uid();
  photos_added integer := 0;
  photos_removed integer := 0;
begin
  if actor_id is null or not exists (
    select 1 from public.profiles p
    where p.user_id = actor_id and p.tenant_id = new.tenant_id
      and p.role = 'supervisor' and p.account_status = 'active' and p.disabled_at is null
  ) then
    return new;
  end if;

  if tg_op = 'INSERT' then
    insert into public.job_order_logs (tenant_id, job_order_id, user_id, action)
    values (new.tenant_id, new.id, actor_id, 'supervisor_activity.work_order_created');
    return new;
  end if;

  if new.photos is distinct from old.photos then
    -- Identity, rather than signed URLs or captions, determines whether a
    -- file was added or removed. Those private values never enter the log.
    with before_photos as (
      select coalesce(nullif(photo->>'id', ''), nullif(photo->>'storagePath', '')) as file_key
      from jsonb_array_elements(case when jsonb_typeof(old.photos) = 'array' then old.photos else '[]'::jsonb end) photo
    ), after_photos as (
      select coalesce(nullif(photo->>'id', ''), nullif(photo->>'storagePath', '')) as file_key
      from jsonb_array_elements(case when jsonb_typeof(new.photos) = 'array' then new.photos else '[]'::jsonb end) photo
    )
    select
      (select count(*) from (select file_key from after_photos where file_key is not null
        except select file_key from before_photos) added),
      (select count(*) from (select file_key from before_photos where file_key is not null
        except select file_key from after_photos) removed)
    into photos_added, photos_removed;
  end if;

  insert into public.job_order_logs (tenant_id, job_order_id, user_id, action, details)
  select new.tenant_id, new.id, actor_id, 'supervisor_activity.' || action.code, action.details
  from (values
    ('parts_changed', new.parts_needed is distinct from old.parts_needed, null::jsonb),
    ('work_order_status_changed', new.status is distinct from old.status,
      jsonb_build_object('from', old.status, 'to', new.status)),
    ('technician_changed', (new.technician_id, new.technician_name) is distinct from (old.technician_id, old.technician_name), null),
    ('work_order_edited',
      (new.description, new.diagnosis, new.diagnosis_notes, new.notes, new.service_type, new.metadata->'closingReview')
      is distinct from
      (old.description, old.diagnosis, old.diagnosis_notes, old.notes, old.service_type, old.metadata->'closingReview'), null),
    ('work_order_photos_added', photos_added > 0, jsonb_build_object('count', photos_added)),
    ('work_order_photos_removed', photos_removed > 0, jsonb_build_object('count', photos_removed))
  ) action(code, changed, details)
  where action.changed;

  return new;
end;
$capture$;

revoke all on function app_private.capture_supervisor_work_order_activity() from public, anon, authenticated, service_role;

drop trigger if exists capture_supervisor_work_order_activity on public.job_orders;
create trigger capture_supervisor_work_order_activity
after insert or update of parts_needed, status, technician_id, technician_name, description, diagnosis,
  diagnosis_notes, notes, service_type, metadata, photos on public.job_orders
for each row execute function app_private.capture_supervisor_work_order_activity();

-- These codes can only be written through the trigger. Ordinary work-order
-- log readers and existing non-reserved audit actions retain their behavior.
drop policy if exists supervisor_activity_reserved_job_order_logs on public.job_order_logs;
create policy supervisor_activity_reserved_job_order_logs on public.job_order_logs
as restrictive for all to authenticated
using (left(action, length('supervisor_activity.')) <> 'supervisor_activity.')
with check (left(action, length('supervisor_activity.')) <> 'supervisor_activity.');
