-- Keep the chosen business date independent of the estimate's audit timestamps.
alter table public.insurance_estimates add column estimate_date date;

-- Set the default separately so older estimates keep their existing records.
alter table public.insurance_estimates
  alter column estimate_date set default ((pg_catalog.now() at time zone 'Asia/Muscat')::date);

create unique index insurance_estimates_tenant_estimate_number_uidx
  on public.insurance_estimates (tenant_id, pg_catalog.upper(pg_catalog.btrim(estimate_number)));

create or replace function public.generate_insurance_estimate_number()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  sequence_digits text;
  number_prefix text;
begin
  if tg_op = 'UPDATE' then
    if new.estimate_number is not distinct from old.estimate_number then
      return new;
    end if;

    new.estimate_number := nullif(pg_catalog.btrim(new.estimate_number), '');
    if new.estimate_number is null then
      raise exception using
        errcode = '22023',
        message = 'INSURANCE_ESTIMATE_NUMBER_REQUIRED';
    end if;
    return new;
  end if;

  new.estimate_number := nullif(pg_catalog.btrim(new.estimate_number), '');
  if new.estimate_number is not null then
    return new;
  end if;

  number_prefix := 'INS-EST-' || pg_catalog.to_char(pg_catalog.now(), 'YYYY') || '-';
  loop
    sequence_digits := pg_catalog.nextval('public.insurance_estimate_seq'::pg_catalog.regclass)::text;
    new.estimate_number := number_prefix ||
      pg_catalog.lpad(sequence_digits, greatest(5, pg_catalog.length(sequence_digits)), '0');
    exit when not exists (
      select 1
      from public.insurance_estimates as estimate
      where estimate.tenant_id = new.tenant_id
        and pg_catalog.upper(pg_catalog.btrim(estimate.estimate_number)) = new.estimate_number
    );
  end loop;

  return new;
end;
$$;

drop trigger trg_insurance_estimate_number on public.insurance_estimates;
create trigger trg_insurance_estimate_number
  before insert or update of estimate_number on public.insurance_estimates
  for each row execute function public.generate_insurance_estimate_number();
