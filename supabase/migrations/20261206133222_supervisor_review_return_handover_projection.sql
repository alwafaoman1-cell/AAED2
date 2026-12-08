-- A review return has its own finalized handover and keeps the original
-- order on the previous visit. The existing handover guard verifies the
-- review_return_id, tenant and return-entry relation at write time.
do $migration$
declare
  definition text;
  previous text := $old$and h.status='finalized' and h.work_order_id in (e.work_order_id,e.converted_work_order_id)) final_handover$old$;
  replacement text := $new$and h.status='finalized'
      and (h.work_order_id in (e.work_order_id,e.converted_work_order_id)
        or (h.review_return_id is not null and h.vehicle_id=e.vehicle_id))) final_handover$new$;
begin
  select pg_get_functiondef('public.vehicle_visit_center_page_v3(uuid,text,jsonb,integer,integer)'::regprocedure)
    into definition;
  if (length(definition) - length(replace(definition, previous, ''))) / length(previous) <> 1 then
    raise exception 'SUPERVISOR_REVIEW_HANDOVER_SOURCE_DRIFT: vehicle_visit_center_page_v3';
  end if;

  execute replace(definition, previous, replacement);
end
$migration$;
