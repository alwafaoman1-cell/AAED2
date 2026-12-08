-- Read existing actor-attributed cloud events. No duplicate event store or backfill.
create or replace function public.supervisor_activity_page(
  p_tenant_id uuid,
  p_user_id uuid default null,
  p_category text default null,
  p_search text default null,
  p_from date default null,
  p_to date default null,
  p_page integer default 1
) returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_actor uuid := auth.uid();
  v_to date := coalesce(p_to, (now() at time zone 'Asia/Muscat')::date);
  v_from date := coalesce(p_from, v_to - 29);
  v_start timestamptz;
  v_end timestamptz;
  v_search text := nullif(btrim(p_search), '');
  v_page_size constant integer := 30;
  v_result jsonb;
begin
  if v_actor is null or p_tenant_id is null
    or p_tenant_id is distinct from public.get_user_tenant_id()
    or not exists (
      select 1 from public.profiles p
      where p.user_id=v_actor and p.tenant_id=p_tenant_id
        and p.account_status='active' and p.disabled_at is null
        and p.role::text in ('admin','manager')
    )
  then raise exception 'SUPERVISOR_ACTIVITY_FORBIDDEN' using errcode='42501'; end if;

  if p_page is null or p_page<1 or not isfinite(v_from) or not isfinite(v_to)
    or v_to<v_from or v_to-v_from>365 or char_length(v_search)>150
    or (p_category is not null and p_category not in
      ('upload','update','intake','stage','approval','expense','parts','message','removal','other'))
  then raise exception 'SUPERVISOR_ACTIVITY_INVALID_FILTERS' using errcode='22023'; end if;

  if p_user_id is not null and not exists (
    select 1 from public.profiles p
    where p.tenant_id=p_tenant_id and p.user_id=p_user_id and p.role::text='supervisor'
  ) then raise exception 'SUPERVISOR_ACTIVITY_INVALID_FILTERS' using errcode='22023'; end if;

  v_start := v_from::timestamp at time zone 'Asia/Muscat';
  v_end := (v_to+1)::timestamp at time zone 'Asia/Muscat';
  v_search := translate(lower(v_search), '٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹', '01234567890123456789');

  with supervisors as materialized (
    select distinct on (p.user_id) p.user_id,
      coalesce(nullif(btrim(p.full_name),''),p.user_id::text) as name
    from public.profiles p
    where p.tenant_id=p_tenant_id and p.role::text='supervisor'
    order by p.user_id, p.id
  ), selected as materialized (
    select s.* from supervisors s where p_user_id is null or s.user_id=p_user_id
  ), events(event_id, actor_id, event_at, action_key, subject_type, subject_id, detail) as (
    select 'intake:'||a.id, a.user_id, a.created_at,
      case
        when a.action in ('vehicle_entry.created','vehicle_entry_created') then
          case when a.new_value->>'status'='Draft' then 'intake_draft_saved' else 'intake_created' end
        when a.action in ('vehicle_entry.updated','vehicle_entry_updated') then
          case when a.new_value->>'status'='Draft' then 'intake_draft_saved'
            when a.new_value->>'status' in ('Received','Issued')
              and coalesce(a.old_value->>'status', (
                select previous.new_value->>'status' from public.vehicle_entry_audit_logs previous
                where previous.tenant_id=a.tenant_id and previous.vehicle_entry_id=a.vehicle_entry_id
                  and previous.created_at<a.created_at and previous.new_value ? 'status'
                order by previous.created_at desc,previous.id desc limit 1
              ))='Draft' then 'intake_confirmed'
            else 'intake_updated' end
        when a.action='vehicle_entry.issued' or a.action ~ '(confirmed_intake|intake_confirmed|arrival_confirmed)' then 'intake_confirmed'
        when a.action ~ '(return|reentry)' then 'vehicle_returned'
        when a.action ~ '(custody|location|temporary_release)' then 'vehicle_custody_changed'
        when a.action ~ '(deleted|removed|cancelled)' then 'record_removed'
        else 'vehicle_visit_updated'
      end, 'vehicle_entry', a.vehicle_entry_id, null::text
    from public.vehicle_entry_audit_logs a join selected s on s.user_id=a.user_id
    where a.tenant_id=p_tenant_id and a.created_at>=v_start and a.created_at<v_end
      -- Batch mirrors are recorded after each file has been registered in the cloud.
      and a.action not in ('vehicle_entry.photo_uploaded','vehicle_entry.document_uploaded')

    union all
    select 'declaration:'||a.id||':created', a.created_by, a.created_at,
      'technical_declaration_created', 'vehicle_entry', a.vehicle_entry_id, null
    from public.vehicle_technical_declarations a join selected s on s.user_id=a.created_by
    where a.tenant_id=p_tenant_id and a.created_at>=v_start and a.created_at<v_end

    union all
    select 'declaration:'||a.id||':updated', a.updated_by, a.updated_at,
      'technical_declaration_updated', 'vehicle_entry', a.vehicle_entry_id, null
    from public.vehicle_technical_declarations a join selected s on s.user_id=a.updated_by
    where a.tenant_id=p_tenant_id and a.revision>1 and a.updated_at>=v_start and a.updated_at<v_end

    union all
    select 'stage:'||a.id, a.recorded_by, a.recorded_at,
      'stage_changed', 'vehicle_entry', a.entry_id,
      case when a.to_stage in ('arrived','approved','in_progress','ready','delivered','cancelled') then a.to_stage end
    from public.vehicle_visit_transitions a join selected s on s.user_id=a.recorded_by
    where a.tenant_id=p_tenant_id and a.recorded_at>=v_start and a.recorded_at<v_end
      and a.from_stage is not null and a.from_stage is distinct from a.to_stage
      and not (a.source='claim' and a.to_stage='approved' and exists (
        select 1
        from public.vehicle_entries e
        join public.claim_audit_logs c on c.tenant_id=e.tenant_id
          and c.claim_id in (e.insurance_claim_id,e.converted_claim_id)
        where e.tenant_id=a.tenant_id and e.id=a.entry_id and c.user_id=a.recorded_by
          and (c.action='claim_approved' or (c.action='job_order_created' and c.details->>'auto'='true'))
          and c.created_at>=v_start and c.created_at<v_end
          and c.created_at between a.recorded_at-interval '1 minute' and a.recorded_at+interval '1 minute'
      ))

    union all
    select 'claim:'||a.id, a.user_id, a.created_at,
      case
        when a.action='claim_approved'
          or (a.action='job_order_created' and a.details->>'auto'='true') then 'claim_approved'
        when a.action ~ '(^|[._])(delete|deleted|remove|removed)([._]|$)' then 'file_removed'
        when a.action ~ '(^|[._])upload(ed)?([._]|$)' then
          case when a.details->>'kind'='pdf' or a.action ~ '(file|document)' then 'file_uploaded' else 'photo_uploaded' end
        else 'claim_updated'
      end, 'claim', a.claim_id,
      case when a.action ~ '(^|[._])upload(ed)?([._]|$)'
        and coalesce(a.category,'') not in ('receiver_id','identity','id_card')
        then a.details->>'name' end
    from public.claim_audit_logs a join selected s on s.user_id=a.user_id
    where a.tenant_id=p_tenant_id and a.created_at>=v_start and a.created_at<v_end
      and not (a.action ~ '(^|[._])upload(ed)?([._]|$)' and exists (
        select 1 from public.vehicle_media m
        where m.tenant_id=a.tenant_id and m.claim_id=a.claim_id and m.uploaded_by=a.user_id
          and m.storage_path=a.file_path and m.source is distinct from 'work_order'
          and m.uploaded_at>=v_start and m.uploaded_at<v_end
      ))
      and not (a.action='job_order_created' and a.details->>'auto'='true' and exists (
        select 1 from public.claim_audit_logs c
        where c.tenant_id=a.tenant_id and c.claim_id=a.claim_id and c.user_id=a.user_id
          and c.action='claim_approved' and c.created_at>=v_start and c.created_at<v_end
          and c.created_at between a.created_at-interval '1 minute' and a.created_at+interval '1 minute'
      ))

    union all
    select 'document:'||a.id, a.linked_by, a.linked_at,
      case when f.mime_type like 'image/%' then 'photo_uploaded' else 'file_uploaded' end,
      a.entity_type, a.entity_id, f.original_file_name
    from public.document_links a
    join selected s on s.user_id=a.linked_by
    join public.document_files f on f.tenant_id=a.tenant_id and f.id=a.file_id
    where a.tenant_id=p_tenant_id and a.linked_at>=v_start and a.linked_at<v_end
      and a.entity_type in ('vehicle_entry','claim','work_order','expense')
      and f.access_scope='operational'

    union all
    select 'entry_document:'||a.id, a.uploaded_by, a.uploaded_at,
      case when m.media_type='image' then 'photo_uploaded' else 'file_uploaded' end,
      'vehicle_entry', a.vehicle_entry_id, a.file_name
    from public.vehicle_entry_documents a join selected s on s.user_id=a.uploaded_by
    left join public.vehicle_media m on m.tenant_id=a.tenant_id and m.id=a.vehicle_media_id
    where a.tenant_id=p_tenant_id and a.uploaded_at>=v_start and a.uploaded_at<v_end

    union all
    select 'media:'||a.id, a.uploaded_by, a.uploaded_at,
      case when a.media_type='image' then 'photo_uploaded' else 'file_uploaded' end,
      case when a.vehicle_entry_id is not null then 'vehicle_entry'
        when a.work_order_id is not null then 'work_order'
        when a.claim_id is not null then 'claim' else 'document' end,
      coalesce(a.vehicle_entry_id,a.work_order_id,a.claim_id,a.id), a.file_name
    from public.vehicle_media a join selected s on s.user_id=a.uploaded_by
    where a.tenant_id=p_tenant_id and a.uploaded_at>=v_start and a.uploaded_at<v_end
      -- Work-order photo index upserts overwrite the uploader and timestamp on old photos.
      -- Only the audited work-order delta can identify a newly added photo.
      and a.source is distinct from 'work_order'
      and not exists (
        select 1 from public.vehicle_entry_documents d
        where d.tenant_id=a.tenant_id and d.vehicle_media_id=a.id and d.uploaded_by=a.uploaded_by
          and d.uploaded_at>=v_start and d.uploaded_at<v_end
      )

    union all
    select 'expense:'||a.id, a.created_by, a.created_at,
      'expense_created', 'expense', a.id, null
    from public.expenses a join selected s on s.user_id=a.created_by
    where a.tenant_id=p_tenant_id and a.created_at>=v_start and a.created_at<v_end

    union all
    select 'order:'||a.id, a.user_id, a.created_at,
      case when a.action='supervisor_activity.work_order_created' then 'work_order_created'
        when a.action='supervisor_activity.parts_changed' then 'work_order_parts_changed'
        when a.action='supervisor_activity.work_order_status_changed' then 'work_order_status_changed'
        when a.action='supervisor_activity.technician_changed' then 'work_order_technician_changed'
        when a.action='supervisor_activity.work_order_photos_added' then 'work_order_photo_uploaded'
        when a.action='supervisor_activity.work_order_photos_removed' then 'work_order_photo_removed'
        when a.action ~ '(^|[._])(part|parts)([._]|$)' then 'part_requested'
        when a.action ~ '(^|[._])(delete|deleted|remove|removed|archived)([._]|$)' then 'record_removed'
        else 'work_order_updated' end, 'work_order', a.job_order_id, null
    from public.job_order_logs a join selected s on s.user_id=a.user_id
    where a.tenant_id=p_tenant_id and a.created_at>=v_start and a.created_at<v_end
      and not (a.action='supervisor_activity.work_order_status_changed' and exists (
        select 1 from public.job_orders j
        join public.vehicle_visit_transitions t on t.tenant_id=j.tenant_id and t.entry_id=j.vehicle_entry_id
        where j.tenant_id=a.tenant_id and j.id=a.job_order_id
          and t.recorded_by=a.user_id and t.recorded_at=a.created_at
          and t.from_stage is not null and t.from_stage is distinct from t.to_stage
      ))

    union all
    select 'message:'||a.id, coalesce(a.created_by,a.user_id), a.created_at,
      case when coalesce(a.template_type,a.template_key)='parts_request' then 'part_requested'
        when a.status in ('sent','delivered','read') then 'message_sent'
        when a.status='failed' then 'message_failed'
        else 'message_prepared' end,
      case when a.work_order_id ~ '^[0-9a-fA-F-]{36}$' and
          a.work_order_id ~ '^[0-9a-fA-F]{8}(-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}$' then 'work_order'
        when a.claim_id is not null then 'claim' else 'document' end,
      coalesce(case when a.work_order_id ~ '^[0-9a-fA-F]{8}(-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}$'
        then a.work_order_id::uuid end,a.claim_id,a.id),
      case when a.channel in ('whatsapp','email','sms','call') then a.channel end
    from public.message_logs a join selected s on s.user_id=coalesce(a.created_by,a.user_id)
    where a.tenant_id=p_tenant_id and a.created_at>=v_start and a.created_at<v_end and a.direction='outbound'

    union all
    select 'operation:'||a.id, a.user_id, a.created_at,
      case when a.action='supervisor_activity.expense_edited' and a.entity_type='expense' then 'expense_updated'
        when a.action ~ '(delete|remove|archive|cancel)' then 'record_removed' else 'activity_recorded' end,
      case when a.entity_type='vehicle_entry' then 'vehicle_entry'
        when a.entity_type in ('insurance_claim','claim') then 'claim'
        when a.entity_type in ('job_order','work_order') then 'work_order'
        when a.entity_type='expense' then 'expense' else 'document' end,
      case when a.entity_id ~ '^[0-9a-fA-F]{8}(-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}$' then a.entity_id::uuid else a.id end, null
    from public.operational_audit_log a join selected s on s.user_id=a.user_id
    where a.tenant_id=p_tenant_id and a.created_at>=v_start and a.created_at<v_end
  ), classified as (
    select a.*, case
      when action_key in ('photo_uploaded','file_uploaded','work_order_photo_uploaded') then 'upload'
      when action_key in ('intake_created','intake_confirmed','intake_draft_saved','vehicle_returned') then 'intake'
      when action_key in ('intake_updated','vehicle_custody_changed','vehicle_visit_updated','claim_updated',
        'technical_declaration_created','technical_declaration_updated','work_order_created','work_order_updated','work_order_technician_changed') then 'update'
      when action_key in ('stage_changed','work_order_status_changed') then 'stage'
      when action_key='claim_approved' then 'approval'
      when action_key in ('expense_created','expense_updated') then 'expense'
      when action_key in ('part_requested','work_order_parts_changed') then 'parts'
      when action_key in ('message_sent','message_failed','message_prepared') then 'message'
      when action_key in ('record_removed','file_removed','work_order_photo_removed') then 'removal'
      else 'other' end as category
    from events a
  ), enriched as (
    select a.event_id, a.actor_id, s.name as actor_name, a.event_at, a.category,
      a.action_key, a.subject_type, a.subject_id,
      coalesce(nullif(e.entry_number,''),nullif(c.claim_number,''),nullif(j.order_number,''),nullif(x.voucher_number,''),a.subject_id::text) as reference,
      nullif(left(regexp_replace(reverse(split_part(reverse(replace(split_part(split_part(a.detail,'?',1),'#',1), chr(92), '/')), '/', 1)),
        '[[:cntrl:]]','','g'),160),'') as safe_detail,
      concat_ws(' ',
        coalesce(e.vehicle_snapshot->>'plate_letters',e.vehicle_snapshot->>'plateLetters',v.plate_letters),
        coalesce(e.vehicle_snapshot->>'plate_number',e.vehicle_snapshot->>'plateNumber',c.vehicle_plate,x.linked_vehicle_plate,v.plate_number)) as plate
    from classified a join selected s on s.user_id=a.actor_id
    left join public.vehicle_entries e on a.subject_type='vehicle_entry' and e.tenant_id=p_tenant_id and e.id=a.subject_id
    left join public.insurance_claims c on a.subject_type='claim' and c.tenant_id=p_tenant_id and c.id=a.subject_id
    left join public.job_orders j on a.subject_type='work_order' and j.tenant_id=p_tenant_id and j.id=a.subject_id
    left join public.expenses x on a.subject_type='expense' and x.tenant_id=p_tenant_id and x.id=a.subject_id
    left join public.vehicles v on v.tenant_id=p_tenant_id and v.id=coalesce(e.vehicle_id,c.vehicle_id,j.vehicle_id,x.vehicle_id)
    where p_category is null or p_category=a.category
  ), matching as materialized (
    select a.* from enriched a
    where v_search is null or exists (
      select 1 from (values
        (a.actor_name),(a.category),(replace(a.action_key,'_',' ')),(a.action_key),
        (a.reference),(a.safe_detail),(a.plate),(a.subject_id::text)
      ) as terms(term)
      where position(v_search in translate(lower(terms.term),'٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹','01234567890123456789'))>0
    )
  ), paged as (
    select a.* from matching a order by a.event_at desc,a.event_id desc
    limit v_page_size offset ((p_page::bigint-1)*v_page_size)
  )
  select jsonb_build_object(
    'total',(select count(*) from matching), 'page',p_page,'pageSize',v_page_size,
    'supervisors',coalesce((select jsonb_agg(jsonb_build_object('id',s.user_id,'name',s.name) order by s.name,s.user_id)
      from supervisors s),'[]'::jsonb),
    'items',coalesce((select jsonb_agg(jsonb_build_object(
      'id',a.event_id,'actorId',a.actor_id,'actorName',a.actor_name,'occurredAt',a.event_at,
      'category',a.category,'action',a.action_key,'subjectType',a.subject_type,'subjectId',a.subject_id,
      'reference',a.reference,'details',a.safe_detail
    ) order by a.event_at desc,a.event_id desc) from paged a),'[]'::jsonb)
  ) into v_result;
  return v_result;
end;
$$;

revoke all on function public.supervisor_activity_page(uuid,uuid,text,text,date,date,integer)
  from public,anon,authenticated,service_role;
grant execute on function public.supervisor_activity_page(uuid,uuid,text,text,date,date,integer)
  to authenticated;
