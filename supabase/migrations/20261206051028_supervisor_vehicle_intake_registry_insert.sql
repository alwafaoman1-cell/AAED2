-- Intake is security invoker. A supervisor can register an active vehicle for a
-- customer in the same workshop when the visit has no existing vehicle record.
create policy "Active supervisors insert workshop vehicles"
on public.vehicles
for insert
to authenticated
with check (
  tenant_id = (select public.get_user_tenant_id())
  and (select public.get_user_role()) = 'supervisor'::public.app_role
  and archived_at is null
  and deleted_at is null
  and exists (
    select 1
    from public.customers as customer
    where customer.id = vehicles.customer_id
      and customer.tenant_id = vehicles.tenant_id
      and customer.deleted_at is null
  )
);
