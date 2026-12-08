-- Extend supervisor search over the same RLS-scoped rows, before pagination.
-- Searches in other workspaces keep their existing semantics.
do $migration$
declare
  definition text;
  patch record;
begin
  select pg_get_functiondef('public.vehicle_visit_center_page_v3(uuid,text,jsonb,integer,integer)'::regprocedure)
    into definition;

  for patch in select * from (values
    (
      $old$  plate_letters text := nullif(p_filters->>'plateLetters', '');$old$,
      $new$  plate_letters text := nullif(p_filters->>'plateLetters', '');
  digit_characters constant text := '٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹';
  latin_digits constant text := '01234567890123456789';
  supervisor_search text;
  supervisor_phone text;
  supervisor_vin text;$new$,
      1
    ),
    (
      $old$  with center_rows as materialized ($old$,
      $new$  if p_filters ? 'supervisorSearch' then
    if coalesce(public.get_user_role()::text,'') not in ('admin','manager','supervisor') then
      raise exception 'VEHICLE_CENTER_SUPERVISOR_SEARCH_FORBIDDEN' using errcode='42501';
    end if;
    if jsonb_typeof(p_filters->'supervisorSearch') is distinct from 'string'
      or char_length(p_filters->>'supervisorSearch') > 100
      or plate_digits is not null then
      raise exception 'VEHICLE_CENTER_INVALID_REQUEST' using errcode='22023';
    end if;
    supervisor_search := lower(btrim(regexp_replace(
      translate(p_filters->>'supervisorSearch',digit_characters,latin_digits),'[[:space:]]+',' ','g'
    )));
    if supervisor_search='' then
      raise exception 'VEHICLE_CENTER_INVALID_REQUEST' using errcode='22023';
    end if;
    if supervisor_search ~ '^[+0-9()[:space:].-]+$' then
      supervisor_phone := nullif(regexp_replace(
        regexp_replace(supervisor_search,'[^0-9]','','g'),'^00(?=[1-9][0-9]{7,14}$)',''
      ),'');
    end if;
    if supervisor_search ~ '^[a-z0-9[:space:]-]+$' then
      supervisor_vin := nullif(regexp_replace(supervisor_search,'[[:space:]-]+','','g'),'');
    end if;
  end if;
  with center_rows as materialized ($new$,
      1
    ),
    (
      $old$  ) payload from claims c$old$,
      $new$  ) || case when supervisor_search is not null then jsonb_build_object('vehicle_vin',c.vehicle_vin)
    else '{}'::jsonb end payload from claims c$new$,
      1
    ),
    (
      $old$'vin_number',v.vin_number)$old$,
      $new$'vin_number',case when supervisor_search is not null then coalesce(nullif(v.vin_number,''),v.vin) else v.vin_number end)$new$,
      2
    ),
    (
      $old$    -- Search displayable plate components, separately from the cross-field text search.$old$,
      $new$    and case when supervisor_search is null then true else (
      exists (
        select 1 from (values
          (r#>>'{entry,customer,name}'),
          (r#>>'{entry,customer_snapshot,name}'),
          (r#>>'{entry,claim,vehicle_owner_name}'),
          (r#>>'{entry,converted_claim,vehicle_owner_name}'),
          (r#>>'{entry,claim,customer,name}'),
          (r#>>'{entry,converted_claim,customer,name}'),
          (r#>>'{entry,claim,claim_number}'),
          (r#>>'{entry,converted_claim,claim_number}'),
          (r#>>'{entry,insurance_snapshot,claim_number}'),
          (concat_ws(' ',r#>>'{entry,vehicle,brand}',r#>>'{entry,vehicle,model}')),
          (concat_ws(' ',r#>>'{entry,vehicle_snapshot,make}',r#>>'{entry,vehicle_snapshot,model}')),
          (concat_ws(' ',r#>>'{entry,vehicle_snapshot,brand}',r#>>'{entry,vehicle_snapshot,model}')),
          (concat_ws(' ',r#>>'{entry,claim,vehicle_make}',r#>>'{entry,claim,vehicle_model}')),
          (concat_ws(' ',r#>>'{entry,converted_claim,vehicle_make}',r#>>'{entry,converted_claim,vehicle_model}'))
        ) AS field(value)
        where position(supervisor_search in lower(regexp_replace(
          translate(field.value,digit_characters,latin_digits),'[[:space:]]+',' ','g'
        ))) > 0
      )
      or (supervisor_phone is not null and exists (
        select 1 from (values
          (r#>>'{entry,customer,phone}'),
          (r#>>'{entry,customer_snapshot,phone}'),
          (r#>>'{entry,claim,vehicle_owner_phone}'),
          (r#>>'{entry,converted_claim,vehicle_owner_phone}'),
          (r#>>'{entry,claim,customer,phone}'),
          (r#>>'{entry,converted_claim,customer,phone}')
        ) AS phone(value)
        cross join lateral (
          select regexp_replace(translate(phone.value,digit_characters,latin_digits),'[^0-9]','','g') digits
        ) normalized
        where position(supervisor_phone in case when normalized.digits like '00%' then substr(normalized.digits,3)
          when length(normalized.digits)=8 then '968'||normalized.digits else normalized.digits end) > 0
      ))
      or (supervisor_vin is not null and exists (
        select 1 from (values
          (r#>>'{entry,vehicle,vin_number}'),
          (r#>>'{entry,vehicle_snapshot,vin}'),
          (r#>>'{entry,vehicle_snapshot,vin_number}'),
          (r#>>'{entry,claim,vehicle_vin}'),
          (r#>>'{entry,converted_claim,vehicle_vin}')
        ) AS vin(value)
        where position(supervisor_vin in lower(regexp_replace(
          translate(vin.value,digit_characters,latin_digits),'[[:space:]-]+','','g'
        ))) > 0
      ))
    ) end

    -- Search displayable plate components, separately from the cross-field text search.$new$,
      1
    ),
    (
      $old$      where p_tab='all' and plate_digits is not null$old$,
      $new$      where p_tab='all' and (plate_digits is not null or supervisor_search is not null)$new$,
      1
    )
  ) as changes(old_sql, new_sql, expected_matches) loop
    if (length(definition) - length(replace(definition, patch.old_sql, ''))) / length(patch.old_sql)
      is distinct from patch.expected_matches then
      raise exception 'SUPERVISOR_GENERAL_SEARCH_SOURCE_DRIFT: vehicle_visit_center_page_v3' using detail=patch.old_sql;
    end if;
    definition := replace(definition, patch.old_sql, patch.new_sql);
  end loop;

  execute definition;
end
$migration$;
