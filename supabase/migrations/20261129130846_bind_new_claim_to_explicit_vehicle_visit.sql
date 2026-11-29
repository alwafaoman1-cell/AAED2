-- An explicit visit on a newly inserted claim is part of the same save.
-- Run as the caller so the claim and visit use their existing RLS policies.
create function app_private.bind_new_claim_to_explicit_vehicle_visit()
returns trigger language plpgsql set search_path = '' as $$
declare
  visit public.vehicle_entries%rowtype;
begin
  if new.vehicle_entry_id is null or new.deleted_at is not null then
    return new;
  end if;

  select * into visit from public.vehicle_entries e
  where e.id = new.vehicle_entry_id and e.tenant_id = new.tenant_id
    and e.deleted_at is null and e.vehicle_id = new.vehicle_id
  for update;

  if not found or visit.status = 'Cancelled'
    or visit.vehicle_condition ? 'review_return'
    or (visit.insurance_claim_id is not null and visit.insurance_claim_id <> new.id)
    or (visit.converted_claim_id is not null and visit.converted_claim_id <> new.id)
    or exists (
      select 1 from public.vehicle_visit_workflows w
      where w.entry_id = visit.id and w.tenant_id = visit.tenant_id
        and (w.stage in ('delivered','cancelled') or w.review_reason is not null)
    )
    or exists (
      select 1 from public.vehicle_handover_records h
      where h.vehicle_entry_id = visit.id and h.tenant_id = visit.tenant_id and h.status = 'finalized'
    )
  then
    raise exception 'VEHICLE_VISIT_LINK_REVIEW_REQUIRED';
  end if;

  update public.vehicle_entries
  set status = 'Converted to Claim', insurance_claim_id = new.id, converted_claim_id = new.id
  where id = visit.id and tenant_id = new.tenant_id and deleted_at is null;
  if not found then
    raise exception 'VEHICLE_VISIT_LINK_REVIEW_REQUIRED';
  end if;

  insert into public.vehicle_entry_audit_logs (tenant_id, vehicle_entry_id, user_id, action, new_value)
  values (new.tenant_id, visit.id, auth.uid(), 'vehicle_entry.claim_created',
    jsonb_build_object('id', new.id, 'claim_number', new.claim_number));
  return new;
end;
$$;

revoke all on function app_private.bind_new_claim_to_explicit_vehicle_visit() from public, anon, authenticated;

create trigger trg_a_bind_claim_insert_to_explicit_visit
after insert on public.insurance_claims
for each row execute function app_private.bind_new_claim_to_explicit_vehicle_visit();
