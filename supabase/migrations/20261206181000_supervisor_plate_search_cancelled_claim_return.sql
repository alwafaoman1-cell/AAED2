-- Plate search shows the current visit when a verified return superseded the
-- cancelled intake. Both records remain available in the explicit history.
do $migration$
declare
  definition text;
  patch record;
begin
  select pg_get_functiondef('public.vehicle_visit_center_page_v3(uuid,text,jsonb,integer,integer)'::regprocedure)
    into definition;

  for patch in select * from (values
    (
      $old$  ), filtered as materialized ($old$,
      $new$  ), matched as materialized ($new$
    ),
    (
      $old$  ), stage_filtered as materialized ($old$,
      $new$  ), filtered as materialized (
    select cancelled.r from matched cancelled
    where not exists (
      select 1 from matched successor
      where p_tab='all' and plate_digits is not null
        and coalesce(p_filters->>'stage','all')='all'
        and cancelled.r->>'centerTab'='cancelled'
        and cancelled.r#>>'{entry,status}'='Cancelled'
        and cancelled.r#>>'{workflow,stage}'='cancelled'
        and cancelled.r#>>'{workflow,cancelled_claim_return_entry_id}'=successor.r#>>'{entry,id}'
        and successor.r#>>'{entry,vehicle_condition,cancelled_claim_return,source_entry_id}'=cancelled.r#>>'{entry,id}'
        and successor.r#>>'{entry,tenant_id}'=cancelled.r#>>'{entry,tenant_id}'
        and successor.r#>>'{entry,vehicle_id}'=cancelled.r#>>'{entry,vehicle_id}'
        and successor.r->>'operationalStage'<>'cancelled'
        and successor.r#>>'{entry,vehicle_condition,cancelled_claim_return,source_claim_id}' in (
          successor.r#>>'{entry,claim,id}',successor.r#>>'{entry,converted_claim,id}'
        )
    )
  ), stage_filtered as materialized ($new$
    )
  ) as changes(old_sql, new_sql) loop
    if (length(definition) - length(replace(definition, patch.old_sql, ''))) / length(patch.old_sql)
      is distinct from 1 then
      raise exception 'SUPERVISOR_PLATE_RETURN_SOURCE_DRIFT: vehicle_visit_center_page_v3';
    end if;
    definition := replace(definition, patch.old_sql, patch.new_sql);
  end loop;

  execute definition;
end
$migration$;
