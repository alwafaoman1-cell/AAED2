-- Count and page the same tenant-scoped set of approved visits after 72
-- elapsed hours without operational action. Keep the existing invoker RPC,
-- custody projection, RLS, and every other center scope unchanged.
do $migration$
declare
  definition text;
  patch record;
begin
  select pg_get_functiondef('public.vehicle_visit_center_page_v3(uuid,text,jsonb,integer,integer)'::regprocedure)
    into definition;

  for patch in select * from (values
    (
      $old$'delivered','cancelled','needs_review','active','all','overdue')$old$,
      $new$'delivered','cancelled','needs_review','active','all','overdue','approval_idle')$new$,
      1
    ),
    (
      $old$  read_tabs := case p_tab
    when 'overdue' then array['in_workshop','with_customer']$old$,
      $new$  if p_tab='approval_idle' and coalesce(public.get_user_role()::text,'') not in ('admin','manager','supervisor')
    then raise exception 'VEHICLE_CENTER_APPROVAL_IDLE_FORBIDDEN' using errcode='42501'; end if;
  read_tabs := case p_tab
    when 'approval_idle' then array['in_workshop','with_customer']
    when 'overdue' then array['in_workshop','with_customer']$new$,
      1
    ),
    (
      $old$p_tab not in ('active','overdue')$old$,
      $new$p_tab not in ('active','overdue','approval_idle')$new$,
      2
    ),
    (
      $old$    and case
      when p_tab<>'overdue' then true$old$,
      $new$    and case
      when p_tab='approval_idle' then case
        when (r->>'centerTab'=any(read_tabs)
          and r->>'presence'=r->>'centerTab'
          and r->>'operationalStage'='approved'
          and r->>'stage'='approved'
          and r->>'reviewReason' is null
          and coalesce(r->>'duplicateOpenVisit','false')<>'true'
          and coalesce(r->>'hasFinalHandover','false')<>'true'
          and not coalesce((r#>>'{entry,_claimOnly}')::boolean,false)
          and r#>>'{entry,tenant_id}'=p_tenant_id::text
          and r#>>'{entry,id}' is not null
          and r#>>'{entry,vehicle_id}' is not null
          and (r->>'centerTab'<>'in_workshop'
            or r#>>'{entry,vehicle_condition,arrival_confirmation}' is distinct from 'pending')
          and r#>>'{entry,status}' not in ('Draft','Cancelled')) is not true then false
        else exists (
          select 1
          from (
            select (r#>>'{entry,id}')::uuid as entry_id,
              r#>>'{entry,vehicle_id}' as vehicle_id,
              coalesce(r#>>'{entry,insurance_claim_id}',r#>>'{entry,converted_claim_id}') as claim_id,
              coalesce(r#>>'{entry,work_order_id}',r#>>'{entry,converted_work_order_id}') as order_id,
              coalesce(nullif(r#>'{entry,claim}','null'::jsonb),r#>'{entry,converted_claim}') as claim,
              coalesce(nullif(r#>'{entry,work_order}','null'::jsonb),r#>'{entry,converted_work_order}') as work_order,
              (
                r#>>'{entry,insurance_company_id}' is not null
                or r#>'{entry,insurance_snapshot,is_insurance_related}'='true'::jsonb
                or nullif(btrim(r#>>'{entry,insurance_snapshot,claim_number}'),'') is not null
                or nullif(btrim(r#>>'{entry,insurance_snapshot,company_name}'),'') is not null
              ) as insurance_hint
          ) as visit
          left join lateral (
            select event.occurred_at
            from public.vehicle_visit_transitions event
            where event.tenant_id=p_tenant_id and event.entry_id=visit.entry_id
              and event.from_stage='arrived' and event.to_stage='approved'
              and event.requirements->>'action' is distinct from 'manager_adjustment'
              and (visit.claim_id is not null or event.requirements->>'customer_approved'='true')
              and (visit.claim_id is null or (visit.claim->>'insurance_approved_at' is null
                and visit.claim->>'approved_at' is null))
            order by event.revision desc
            limit 1
          ) as approval_event on true
          cross join lateral (
            select case when r#>>'{workflow,manager_adjustment,version}'='1'
              and r#>>'{workflow,manager_adjustment,entry_id}'=visit.entry_id::text
              and r#>>'{workflow,manager_adjustment,tenant_id}'=p_tenant_id::text
              and r#>>'{workflow,manager_adjustment,vehicle_id}'=visit.vehicle_id
              then public.vehicle_visit_effective_stage_dates(visit.entry_id)
            end as dates
          ) as effective
          cross join lateral (
            select case when effective.dates ? 'approved'
              then (effective.dates->>'approved')::timestamptz
              else coalesce((visit.claim->>'insurance_approved_at')::timestamptz,
                (visit.claim->>'approved_at')::timestamptz,approval_event.occurred_at)
            end as at
          ) as approval
          where case when visit.claim_id is not null then
            visit.claim->>'id'=visit.claim_id
            and visit.claim->>'tenant_id'=p_tenant_id::text
            and visit.claim->>'vehicle_id'=visit.vehicle_id
            and visit.claim->>'status' in ('approved','paid')
          else not coalesce(visit.insurance_hint,false)
            and approval_event.occurred_at is not null
            and visit.work_order->>'id'=visit.order_id
            and visit.work_order->>'tenant_id'=p_tenant_id::text
            and visit.work_order->>'vehicle_id'=visit.vehicle_id
            and visit.work_order->>'work_order_type' is distinct from 'insurance'
          end
            and isfinite(approval.at) and approval.at <= now()-interval '72 hours'
            -- An old approved stage may lag behind actual repairs. Check
            -- source progress as well as the visit's immutable history.
            and coalesce(visit.work_order->>'status','') not in ('in_progress','waiting_parts','completed','delivered','cancelled','canceled')
            and coalesce(visit.claim->>'repair_stage','') not in ('repairing','in_progress','ready','quality_check','delivered')
            and not exists (
              select 1 from (values
                ((visit.work_order->>'work_started_at')::timestamptz),
                ((visit.work_order->>'work_completed_at')::timestamptz),
                ((visit.claim->>'work_started_at')::timestamptz),
                ((visit.claim->>'work_completed_at')::timestamptz)
              ) as progress(at)
              where progress.at between approval.at and now()
            )
            and not exists (
              select 1 from public.vehicle_visit_transitions progress
              where progress.tenant_id=p_tenant_id and progress.entry_id=visit.entry_id
                and progress.to_stage in ('in_progress','ready','delivered')
                and progress.from_stage is distinct from progress.to_stage
                and progress.requirements->>'action' is distinct from 'manager_adjustment'
                and progress.occurred_at between approval.at and now()
            )
            -- Reserving stock restarts the inactivity timer without moving
            -- the repair stage. Generic attachments are not repair actions.
            and not exists (
              select 1 from public.job_order_parts part
              where part.tenant_id=p_tenant_id and part.job_order_id=visit.order_id::uuid
                and part.created_at between approval.at and now()
                and part.created_at > now()-interval '72 hours'
            )
        )
      end
      when p_tab<>'overdue' then true$new$,
      1
    )
  ) as changes(old_sql, new_sql, expected_matches) loop
    if (length(definition) - length(replace(definition, patch.old_sql, ''))) / length(patch.old_sql)
      is distinct from patch.expected_matches then
      raise exception 'VEHICLE_CENTER_APPROVAL_IDLE_SOURCE_DRIFT' using detail=patch.old_sql;
    end if;
    definition := replace(definition, patch.old_sql, patch.new_sql);
  end loop;

  execute definition;
end
$migration$;
