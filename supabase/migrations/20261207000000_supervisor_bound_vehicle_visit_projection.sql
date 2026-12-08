-- The latest-intake and overdue lists only count recorded entries. Avoid
-- constructing claim-only rows for those scopes, while keeping source claims
-- available to linked entries and preserving history in every other view.
-- For a plate search, project only potentially matching groups. Keep every
-- visit for a matching vehicle so duplicate detection sees its full history.
do $migration$
declare
  definition text;
  patch record;
begin
  select pg_get_functiondef('public.vehicle_visit_center_page_v3(uuid,text,jsonb,integer,integer)'::regprocedure)
    into definition;

  for patch in select * from (values
    (
      $old$), claim_data as ($old$,
      $new$), plate_entry_candidates as materialized (
  select e.id, e.vehicle_id
  from entries e
  left join center_vehicles v on v.id=e.vehicle_id and v.tenant_id=p_tenant_id
  where plate_digits is not null and exists (
    select 1 from (values (e.vehicle_snapshot->>'plate_number'),
      (e.vehicle_snapshot->>'plateNumber'), (v.plate_number)) as plate(number)
    where position(plate_digits in regexp_replace(
      translate(plate.number,digit_characters,latin_digits),'[^0-9]','','g'))>0
  )
), plate_claim_candidates as materialized (
  select c.id, c.vehicle_id
  from claims c
  left join center_vehicles v on v.id=c.vehicle_id and v.tenant_id=p_tenant_id
  where p_tab not in ('active','overdue') and plate_digits is not null and exists (
    select 1 from (values (c.vehicle_plate), (v.plate_number)) as plate(number)
    where position(plate_digits in regexp_replace(
      translate(plate.number,digit_characters,latin_digits),'[^0-9]','','g'))>0
  )
), claim_data as ($new$
    ),
    (
      $old$  ) inferred_order on true$old$,
      $new$  ) inferred_order on true
  where plate_digits is null
    or e.id in (select id from plate_entry_candidates)
    or e.vehicle_id in (select vehicle_id from plate_entry_candidates)$new$
    ),
    (
      $old$  where not exists(select 1 from entries e where e.insurance_claim_id=c.id or e.converted_claim_id=c.id$old$,
      $new$  where p_tab not in ('active','overdue')
    and (plate_digits is null
      or c.id in (select id from plate_claim_candidates)
      or c.vehicle_id in (select vehicle_id from plate_claim_candidates))
    and not exists(select 1 from entries e where e.insurance_claim_id=c.id or e.converted_claim_id=c.id$new$
    )
  ) as changes(old_sql, new_sql) loop
    if (length(definition) - length(replace(definition, patch.old_sql, ''))) / length(patch.old_sql) is distinct from 1 then
      raise exception 'SUPERVISOR_VISIT_PROJECTION_SOURCE_DRIFT: vehicle_visit_center_page_v3';
    end if;
    definition := replace(definition, patch.old_sql, patch.new_sql);
  end loop;

  execute definition;
end
$migration$;
