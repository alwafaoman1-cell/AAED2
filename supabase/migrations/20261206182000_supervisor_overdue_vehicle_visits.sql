-- Count overdue confirmed visits over the same RLS-scoped custody projection
-- used for the supervisor cards. Filter before counting or paginating.
do $migration$
declare
  definition text;
  patch record;
begin
  select pg_get_functiondef('public.vehicle_visit_center_page_v3(uuid,text,jsonb,integer,integer)'::regprocedure)
    into definition;

  for patch in select * from (values
    (
      $old$'delivered','cancelled','needs_review','active','all')$old$,
      $new$'delivered','cancelled','needs_review','active','all','overdue')$new$,
      1
    ),
    (
      $old$  read_tabs := case p_tab$old$,
      $new$  if p_tab='overdue' and coalesce(public.get_user_role()::text,'') not in ('admin','manager','supervisor')
    then raise exception 'VEHICLE_CENTER_OVERDUE_FORBIDDEN' using errcode='42501'; end if;
  read_tabs := case p_tab
    when 'overdue' then array['in_workshop','with_customer']$new$,
      1
    ),
    (
      $old$    where (p_tab<>'active' or not coalesce((r#>>'{entry,_claimOnly}')::boolean,false))$old$,
      $new$    where (p_tab<>'active' or not coalesce((r#>>'{entry,_claimOnly}')::boolean,false))
    and case
      when p_tab<>'overdue' then true
      when (r->>'centerTab'=any(read_tabs)
        and r->>'presence'=r->>'centerTab'
        and r->>'operationalStage' in ('arrived','approved','in_progress','ready')
        and r->>'reviewReason' is null
        and coalesce(r->>'hasFinalHandover','false')<>'true'
        and not coalesce((r#>>'{entry,_claimOnly}')::boolean,false)
        and r#>>'{entry,vehicle_id}' is not null
        and r#>>'{entry,status}' not in ('Draft','Cancelled')) is not true then false
      else (
        -- Date-only arrivals are valid. An explicit null in the effective
        -- manager timeline means this phase has no confirmed arrival date.
        select isfinite(arrival.day) and (now() at time zone 'Asia/Muscat')::date - 25 > arrival.day
        from (
          select case when r#>>'{workflow,manager_adjustment,version}'='1'
            and r#>>'{workflow,entry_id}'=r#>>'{entry,id}'
            and r#>>'{workflow,tenant_id}'=r#>>'{entry,tenant_id}'
            and r#>>'{workflow,vehicle_id}'=r#>>'{entry,vehicle_id}'
            and r#>>'{workflow,stage}' in ('arrived','approved','in_progress','ready')
            and r#>>'{workflow,manager_adjustment,entry_id}'=r#>>'{entry,id}'
            and r#>>'{workflow,manager_adjustment,tenant_id}'=r#>>'{entry,tenant_id}'
            and r#>>'{workflow,manager_adjustment,vehicle_id}'=r#>>'{entry,vehicle_id}'
            and case when r#>>'{workflow,manager_adjustment,dates_revision}' ~ '^[0-9]+$'
              then (r#>>'{workflow,manager_adjustment,dates_revision}')::numeric
                <= (r#>>'{workflow,revision}')::integer else false end
            then public.vehicle_visit_effective_stage_dates((r#>>'{entry,id}')::uuid)
          end as dates
        ) effective
        cross join lateral (
          select case when effective.dates ? 'arrived'
            then ((effective.dates->>'arrived')::timestamptz at time zone 'Asia/Muscat')::date
            else (r->>'arrivalDate')::date end as day
        ) arrival
      )
    end$new$,
      1
    )
  ) as changes(old_sql, new_sql, expected_matches) loop
    if (length(definition) - length(replace(definition, patch.old_sql, ''))) / length(patch.old_sql)
      is distinct from patch.expected_matches then
      raise exception 'SUPERVISOR_OVERDUE_SOURCE_DRIFT: vehicle_visit_center_page_v3' using detail=patch.old_sql;
    end if;
    definition := replace(definition, patch.old_sql, patch.new_sql);
  end loop;

  execute definition;
end
$migration$;
