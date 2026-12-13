-- Group visible candidate links once instead of rescanning claims and work
-- orders for each visit. Keep ambiguous links distinct from confirmed links.
do $migration$
declare
  definition text;
  patch record;
begin
  select pg_get_functiondef('public.vehicle_visit_center_page_v3(uuid,text,jsonb,integer,integer)'::regprocedure)
    into definition;

  for patch in select * from (values
    (
      $old$), entry_data as ($old$,
      $new$), reverse_claim_groups as materialized (
  select vehicle_entry_id,vehicle_id,count(*) candidates,
    case when count(*)=1 then min(id::text)::uuid end only_id
  from claims
  where vehicle_entry_id is not null and vehicle_id is not null
  group by vehicle_entry_id,vehicle_id
), order_claim_groups as materialized (
  select claim_id,vehicle_id,count(*) candidates,
    case when count(*)=1 then min(id::text)::uuid end only_id
  from orders
  where claim_id is not null and vehicle_id is not null
  group by claim_id,vehicle_id
), direct_entry_claims as materialized (
  select insurance_claim_id id from entries where insurance_claim_id is not null
  union
  select converted_claim_id from entries where converted_claim_id is not null
), entry_data as ($new$
    ),
    (
      $old$cd.payload is null and ccd.payload is null and reverse_claim.candidates>0$old$,
      $new$cd.payload is null and ccd.payload is null and coalesce(reverse_match.candidates,0)>0$new$
    ),
    (
      $old$e.work_order_id is null and e.converted_work_order_id is null and inferred_order.candidates>0$old$,
      $new$e.work_order_id is null and e.converted_work_order_id is null and coalesce(order_match.candidates,0)>0$new$
    ),
    (
      $old$  left join lateral (
    select count(*) candidates,case when count(*)=1 then jsonb_agg(d.payload)->0 end payload from claims c join claim_data d on d.id=c.id
    where c.vehicle_entry_id=e.id and c.vehicle_id=e.vehicle_id
      and e.insurance_claim_id is null and e.converted_claim_id is null
  ) reverse_claim on true
  left join lateral (
    select count(*) candidates, case when count(*)=1 and ((jsonb_agg(d.payload)->0->>'vehicle_entry_id') is null
      or (jsonb_agg(d.payload)->0->>'vehicle_entry_id')=e.id::text) then (jsonb_agg(d.payload)->0) end payload
    from orders o join order_data d on d.id=o.id
    where o.claim_id=coalesce(e.insurance_claim_id,e.converted_claim_id,(reverse_claim.payload->>'id')::uuid)
      and o.vehicle_id=e.vehicle_id and e.work_order_id is null and e.converted_work_order_id is null
  ) inferred_order on true$old$,
      $new$  left join reverse_claim_groups reverse_match
    on reverse_match.vehicle_entry_id=e.id and reverse_match.vehicle_id=e.vehicle_id
    and e.insurance_claim_id is null and e.converted_claim_id is null
  left join claim_data reverse_claim on reverse_claim.id=reverse_match.only_id
  left join order_claim_groups order_match
    on order_match.claim_id=coalesce(e.insurance_claim_id,e.converted_claim_id,reverse_match.only_id)
    and order_match.vehicle_id=e.vehicle_id and e.work_order_id is null and e.converted_work_order_id is null
  left join order_data inferred_order on inferred_order.id=order_match.only_id
    and (inferred_order.payload->>'vehicle_entry_id' is null or inferred_order.payload->>'vehicle_entry_id'=e.id::text)$new$
    ),
    (
      $old$    co.candidates>1 duplicate_order
  from claims c join claim_data d on d.id=c.id
  left join lateral (
    select count(*) candidates,case when count(*)=1 then jsonb_agg(od.payload)->0 end payload
    from orders o join order_data od on od.id=o.id where o.claim_id=c.id and o.vehicle_id=c.vehicle_id
  ) co on true$old$,
      $new$    coalesce(co_match.candidates,0)>1 duplicate_order
  from claims c join claim_data d on d.id=c.id
  left join order_claim_groups co_match on co_match.claim_id=c.id and co_match.vehicle_id=c.vehicle_id
  left join order_data co on co.id=co_match.only_id$new$
    ),
    (
      $old$    and not exists(select 1 from entries e where e.insurance_claim_id=c.id or e.converted_claim_id=c.id
    or (c.vehicle_entry_id=e.id and c.vehicle_id=e.vehicle_id
      and (e.insurance_claim_id is null or e.insurance_claim_id=c.id) and (e.converted_claim_id is null or e.converted_claim_id=c.id)
      and (e.insurance_claim_id=c.id or e.converted_claim_id=c.id or
        (select count(*) from claims c2 where c2.vehicle_entry_id=e.id and c2.vehicle_id=e.vehicle_id)=1)))$old$,
      $new$    and not exists(select 1 from direct_entry_claims link where link.id=c.id)
    and not exists(
      select 1 from entries e
      join reverse_claim_groups reverse_match on reverse_match.vehicle_entry_id=e.id
        and reverse_match.vehicle_id=e.vehicle_id and reverse_match.candidates=1
      where e.id=c.vehicle_entry_id and e.vehicle_id=c.vehicle_id
        and e.insurance_claim_id is null and e.converted_claim_id is null
    )$new$
    )
  ) as changes(old_sql, new_sql) loop
    if (length(definition) - length(replace(definition, patch.old_sql, ''))) / length(patch.old_sql) is distinct from 1 then
      raise exception 'VEHICLE_CENTER_LINK_EVIDENCE_SOURCE_DRIFT: vehicle_visit_center_page_v3';
    end if;
    definition := replace(definition, patch.old_sql, patch.new_sql);
  end loop;

  execute definition;

  -- The useful plan depends on the requested tab and search. Keep this
  -- setting local to the read function so its callers keep their plan mode.
  alter function public.vehicle_visit_center_page_v3(uuid,text,jsonb,integer,integer)
    set plan_cache_mode = 'force_custom_plan';
end
$migration$;
