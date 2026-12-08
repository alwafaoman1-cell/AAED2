-- Extend the existing read-only vehicle centre. Keep its tenant, role, RLS,
-- projection, sort order and per-location contract for all existing callers.
do $migration$
declare
  definition text;
  patch record;
  previous text;
begin
  select pg_get_functiondef('public.vehicle_visit_center_page_v3(uuid,text,jsonb,integer,integer)'::regprocedure)
    into definition;

  for patch in select * from (values
    (
      $old$declare result jsonb;$old$,
      $new$declare
  result jsonb;
  read_tabs text[];
  plate_digits text := nullif(p_filters->>'plateDigits', '');
  plate_letters text := nullif(p_filters->>'plateLetters', '');$new$
    ),
    (
      $old$if p_tab is null or p_tab not in ('in_workshop','awaiting_arrival','with_customer','delivered','cancelled','needs_review')$old$,
      $new$if p_tab is null or p_tab not in ('in_workshop','awaiting_arrival','with_customer','delivered','cancelled','needs_review','active','all')$new$
    ),
    (
      $old$  with center_rows as materialized ($old$,
      $new$  if (plate_digits is not null and plate_digits !~ '^[0-9]{1,7}$')
    or (plate_letters is not null and (plate_digits is null or plate_letters !~ '^[A-Z]{1,4}$'))
    then raise exception 'VEHICLE_CENTER_INVALID_REQUEST'; end if;
  read_tabs := case p_tab
    when 'active' then array['in_workshop','awaiting_arrival','with_customer','needs_review']
    when 'all' then array['in_workshop','awaiting_arrival','with_customer','needs_review','delivered','cancelled']
    else array[p_tab]
  end;
  with center_rows as materialized ($new$
    ),
    (
      $old$    -- supervisor_channel_filter_v1:$old$,
      $new$    -- Search displayable plate components, separately from the cross-field text search.
    and (plate_digits is null or exists (
      select 1 from (values
        (coalesce(nullif(btrim(r#>>'{entry,vehicle_snapshot,plate_number}'),''),
                  nullif(btrim(r#>>'{entry,vehicle_snapshot,plateNumber}'),''),
                  r#>>'{entry,vehicle,plate_number}'),
         coalesce(nullif(btrim(r#>>'{entry,vehicle_snapshot,plate_letters}'),''),
                  nullif(btrim(r#>>'{entry,vehicle_snapshot,plateLetters}'),''),
                  r#>>'{entry,vehicle,plate_letters}')),
        (r#>>'{entry,vehicle,plate_number}', r#>>'{entry,vehicle,plate_letters}')
      ) as plate(number, letters)
      cross join lateral (
        select regexp_replace(translate(coalesce(plate.number,''),'٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹','01234567890123456789'),'[^0-9]','','g') as digits,
          regexp_replace(translate(upper(coalesce(plate.letters,'')),'ابتثجحخدذرزسشصضطظعغفقكلمنهوي','ABTTJHKDDRZSSSDTZAGFQKLMNHWY'),'[^A-Z]','','g') as stored_letters,
          regexp_replace(translate(upper(coalesce(plate.number,'')),'ابتثجحخدذرزسشصضطظعغفقكلمنهوي','ABTTJHKDDRZSSSDTZAGFQKLMNHWY'),'[^A-Z]','','g') as embedded_letters
      ) as normalized
      where case when plate_letters is null then position(plate_digits in normalized.digits)>0
        else normalized.digits=plate_digits
          and coalesce(nullif(normalized.embedded_letters,''),normalized.stored_letters)=plate_letters end
    ))

    -- supervisor_channel_filter_v1:$new$
    ),
    (
      $old$r->>'centerTab'=p_tab$old$,
      $new$r->>'centerTab'=any(read_tabs)$new$
    )
  ) as changes(old_sql, new_sql) loop
    previous := definition;
    definition := replace(definition, patch.old_sql, patch.new_sql);
    if definition is not distinct from previous then
      raise exception 'SUPERVISOR_VEHICLE_CENTER_SOURCE_DRIFT: vehicle_visit_center_page_v3';
    end if;
  end loop;

  execute definition;
end
$migration$;

