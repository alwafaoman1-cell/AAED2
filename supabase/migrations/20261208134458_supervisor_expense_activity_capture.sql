-- Expense creation already stores its author. Keep the current accounting
-- operation intact and record later edits without copying financial fields.
create or replace function app_private.capture_supervisor_expense_edit()
returns trigger
language plpgsql
security definer
set search_path = ''
as $capture$
declare
  actor_id uuid := auth.uid();
begin
  if actor_id is not null and exists (
    select 1 from public.profiles p
    where p.user_id = actor_id and p.tenant_id = new.tenant_id
      and p.role = 'supervisor' and p.account_status = 'active' and p.disabled_at is null
  ) then
    insert into public.operational_audit_log (tenant_id, user_id, action, entity_type, entity_id)
    values (new.tenant_id, actor_id, 'supervisor_activity.expense_edited', 'expense', new.id::text);
  end if;
  return new;
end;
$capture$;

revoke all on function app_private.capture_supervisor_expense_edit() from public, anon, authenticated, service_role;

drop trigger if exists capture_supervisor_expense_edit on public.expenses;
create trigger capture_supervisor_expense_edit
after update of description, notes, date, category_id, subcategory_id, amount, subtotal, total, vat_amount,
  beneficiary, payment_method, cashbox_id, supplier_id, supplier_invoice_number, reference_number, attachments
on public.expenses for each row
when (old.deleted_at is null and new.deleted_at is null and
  (new.description, new.notes, new.date, new.category_id, new.subcategory_id, new.amount, new.subtotal, new.total,
    new.vat_amount, new.beneficiary, new.payment_method, new.cashbox_id, new.supplier_id,
    new.supplier_invoice_number, new.reference_number, new.attachments) is distinct from
  (old.description, old.notes, old.date, old.category_id, old.subcategory_id, old.amount, old.subtotal, old.total,
    old.vat_amount, old.beneficiary, old.payment_method, old.cashbox_id, old.supplier_id,
    old.supplier_invoice_number, old.reference_number, old.attachments))
execute function app_private.capture_supervisor_expense_edit();

drop policy if exists supervisor_activity_reserved_operational_audit on public.operational_audit_log;
create policy supervisor_activity_reserved_operational_audit on public.operational_audit_log
as restrictive for all to authenticated
using (left(action, length('supervisor_activity.')) <> 'supervisor_activity.')
with check (left(action, length('supervisor_activity.')) <> 'supervisor_activity.');
