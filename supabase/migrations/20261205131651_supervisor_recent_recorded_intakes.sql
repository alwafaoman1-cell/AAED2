-- The supervisor's recent scope shows recorded, active vehicle intakes.
-- Keep the original arrival ordering and claim-only projection for other scopes.
do $migration$
declare
  definition text;
  patch record;
begin
  select pg_get_functiondef('public.vehicle_visit_center_page_v3(uuid,text,jsonb,integer,integer)'::regprocedure)
    into definition;

  for patch in select * from (values
    (
      $old$  read_tabs := case p_tab$old$,
      $new$  if p_tab='active' then p_page_size := least(p_page_size,10); end if;
  read_tabs := case p_tab$new$,
      1
    ),
    (
      $old$    where (coalesce(p_filters->>'search','')=''$old$,
      $new$    where (p_tab<>'active' or not coalesce((r#>>'{entry,_claimOnly}')::boolean,false))
      and (coalesce(p_filters->>'search','')=''$new$,
      1
    ),
    (
      $old$    select r from stage_filtered where r->>'centerTab'=any(read_tabs)$old$,
      $new$    select r,
      case when p_tab='active' then (r#>>'{entry,created_at}')::timestamptz end as intake_recorded_at,
      case when p_tab<>'active' then r->>'arrivalDate' end as arrival_date_for_sort,
      case when p_tab<>'active' then r#>>'{entry,arrival_time}' end as arrival_time_for_sort
    from stage_filtered where r->>'centerTab'=any(read_tabs)$new$,
      1
    ),
    (
      $old$    select r from selected order by$old$,
      $new$    select * from selected order by$new$,
      1
    ),
    (
      $old$      else r end r from page_candidates$old$,
      $new$      else r end r, intake_recorded_at, arrival_date_for_sort, arrival_time_for_sort from page_candidates$new$,
      1
    ),
    (
      $old$r->>'arrivalDate' desc nulls last,r->'entry'->>'arrival_time' desc nulls last,r->>'itemKey'$old$,
      $new$intake_recorded_at desc nulls last,arrival_date_for_sort desc nulls last,arrival_time_for_sort desc nulls last,r->>'itemKey'$new$,
      2
    )
  ) as changes(old_sql, new_sql, expected_matches) loop
    if (length(definition) - length(replace(definition, patch.old_sql, ''))) / length(patch.old_sql)
      is distinct from patch.expected_matches then
      raise exception 'SUPERVISOR_RECENT_INTAKES_SOURCE_DRIFT: vehicle_visit_center_page_v3';
    end if;
    definition := replace(definition, patch.old_sql, patch.new_sql);
  end loop;

  execute definition;
end
$migration$;

