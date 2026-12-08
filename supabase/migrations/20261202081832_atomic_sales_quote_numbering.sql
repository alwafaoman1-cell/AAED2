-- Allocate new quote references at save time and protect historical references.
-- Existing sales documents, including duplicate old references, are kept as-is.
begin;

create table app_private.sales_quote_number_claims (
  tenant_id uuid not null,
  reference_hash bytea not null,
  document_id uuid not null,
  series_key text,
  serial_value numeric,
  primary key (tenant_id, reference_hash)
);

create index sales_quote_number_claims_series_idx
  on app_private.sales_quote_number_claims (tenant_id, series_key, serial_value desc)
  where serial_value is not null;

alter table app_private.sales_quote_number_claims enable row level security;
revoke all on table app_private.sales_quote_number_claims from public, anon, authenticated;

-- Case, surrounding spaces and numeric zero-padding do not make a quote
-- reference unique. Other manually chosen reference formats keep their text.
create function app_private.sales_quote_number_parts(p_reference text)
returns table(reference_hash bytea, series_key text, serial_value numeric)
language sql immutable set search_path = ''
as $function$
  with input as (
    select upper(btrim(p_reference)) as reference
  ), matched as (
    select reference, regexp_match(reference, '^([A-Z0-9_-]{1,32}-[0-9]{4})-([0-9]+)$') as parts
    from input
  ), canonical as (
    select reference, parts[1] as series_key, coalesce(nullif(ltrim(parts[2], '0'), ''), '0') as suffix
    from matched
  )
  select sha256(convert_to(case when series_key is null then reference else series_key || '-' || suffix end, 'UTF8')),
         series_key,
         case when series_key is not null and length(suffix) <= 1000 then suffix::numeric end
  from canonical;
$function$;

create function app_private.sales_quote_number_config(p_tenant_id uuid)
returns table(series_key text, start_from numeric, padding integer)
language sql stable set search_path = ''
as $function$
  with config as (
    select (
      select value -> 'QT' from public.tenant_settings
      where tenant_id = p_tenant_id and key = 'alwafa_numbering_settings_v1'
    ) as settings
  )
  select coalesce(substring(upper(settings ->> 'prefix') from '^[A-Z0-9_-]{1,32}$'), 'QT') ||
         '-' || extract(year from timezone('Asia/Muscat', statement_timestamp()))::integer::text,
         case when settings ->> 'startFrom' ~ '^[0-9]{1,24}([.][0-9]{1,8})?$'
           then greatest(1, ceil((settings ->> 'startFrom')::numeric)) else 1 end,
         case when settings ->> 'padding' ~ '^[1-8]$' then (settings ->> 'padding')::integer else 5 end
  from config;
$function$;

create function app_private.sales_quote_number_next(p_tenant_id uuid, p_series_key text, p_start_from numeric, p_padding integer)
returns text
language sql stable set search_path = ''
as $function$
  with candidate as (
    select greatest(
      p_start_from,
      coalesce((
        select max(numbers.serial_value) from app_private.sales_quote_number_claims numbers
        where numbers.tenant_id = p_tenant_id and numbers.series_key = p_series_key
          and numbers.serial_value is not null
      ), 0) + 1
    )::text as suffix
  )
  select p_series_key || '-' || lpad(suffix, greatest(p_padding, length(suffix)), '0') from candidate;
$function$;

-- Hold off writes between reading historical references and installing the
-- trigger. This includes cancelled, archived and soft-deleted records.
lock table public.sales_documents in share row exclusive mode;

insert into app_private.sales_quote_number_claims (tenant_id, reference_hash, document_id, series_key, serial_value)
select q.tenant_id, parts.reference_hash, q.id, parts.series_key, parts.serial_value
from public.sales_documents q
cross join lateral app_private.sales_quote_number_parts(q.doc_number) parts
where q.doc_type = 'quote' and nullif(btrim(q.doc_number), '') is not null
order by q.created_at, q.id
on conflict (tenant_id, reference_hash) do nothing;

create function app_private.claim_sales_quote_number()
returns trigger
language plpgsql security definer set search_path = ''
as $function$
declare
  v_current text;
  v_config record;
  v_parts record;
begin
  if new.doc_type is distinct from 'quote' then return new; end if;

  if auth.uid() is not null and public.get_user_tenant_id() is distinct from new.tenant_id then
    raise exception 'SALES_QUOTE_TENANT_REQUIRED' using errcode = '42501';
  end if;

  if tg_op = 'INSERT' then
    -- Serialize retries using the same ID. Existing rows then pass through
    -- to the UPDATE side of an upsert without claiming a second reference.
    perform pg_advisory_xact_lock(hashtextextended('sales-quote-document:' || new.tenant_id::text || ':' || new.id::text, 0));
    select q.doc_number into v_current
    from public.sales_documents q
    where q.id = new.id and q.tenant_id = new.tenant_id and q.doc_type = 'quote';
    if found then
      if nullif(btrim(new.doc_number), '') is null then new.doc_number := v_current; end if;
      return new;
    end if;
  elsif old.doc_type = 'quote' and old.tenant_id = new.tenant_id
      and old.doc_number is not distinct from new.doc_number then
    -- Legacy duplicate rows must remain editable without renumbering them.
    return new;
  end if;

  if nullif(btrim(new.doc_number), '') is null then
    if tg_op <> 'INSERT' then
      raise exception 'SALES_QUOTE_NUMBER_REQUIRED' using errcode = '22023';
    end if;
    select * into v_config from app_private.sales_quote_number_config(new.tenant_id);
    perform pg_advisory_xact_lock(hashtextextended('sales-quote-series:' || new.tenant_id::text || ':' || v_config.series_key, 0));
    new.doc_number := app_private.sales_quote_number_next(new.tenant_id, v_config.series_key, v_config.start_from, v_config.padding);
  end if;

  select * into v_parts from app_private.sales_quote_number_parts(new.doc_number);
  if v_parts.series_key is not null then
    perform pg_advisory_xact_lock(hashtextextended('sales-quote-series:' || new.tenant_id::text || ':' || v_parts.series_key, 0));
  end if;

  insert into app_private.sales_quote_number_claims (tenant_id, reference_hash, document_id, series_key, serial_value)
  values (new.tenant_id, v_parts.reference_hash, new.id, v_parts.series_key, v_parts.serial_value)
  on conflict (tenant_id, reference_hash) do nothing;
  if not found then
    raise exception 'SALES_QUOTE_NUMBER_EXISTS' using errcode = '23505';
  end if;
  return new;
end;
$function$;

create trigger trg_claim_sales_quote_number
before insert or update of doc_type, tenant_id, doc_number on public.sales_documents
for each row execute function app_private.claim_sales_quote_number();

create function app_private.peek_next_sales_quote_number()
returns text
language plpgsql stable security definer set search_path = ''
as $function$
declare
  v_tenant_id uuid := public.get_user_tenant_id();
  v_config record;
begin
  if auth.uid() is null or v_tenant_id is null or not exists (
    select 1 from public.profiles p
    where p.user_id = auth.uid() and p.tenant_id = v_tenant_id
      and p.account_status = 'active' and p.disabled_at is null
      and p.role::text in ('admin', 'manager', 'insurance', 'accountant', 'technician')
  ) then
    raise exception 'SALES_QUOTE_TENANT_REQUIRED' using errcode = '42501';
  end if;

  select * into v_config from app_private.sales_quote_number_config(v_tenant_id);
  return app_private.sales_quote_number_next(v_tenant_id, v_config.series_key, v_config.start_from, v_config.padding);
end;
$function$;

create function public.peek_next_sales_quote_number()
returns text
language sql stable security invoker set search_path = ''
as $function$ select app_private.peek_next_sales_quote_number(); $function$;

revoke all on function app_private.sales_quote_number_parts(text) from public, anon, authenticated;
revoke all on function app_private.sales_quote_number_config(uuid) from public, anon, authenticated;
revoke all on function app_private.sales_quote_number_next(uuid, text, numeric, integer) from public, anon, authenticated;
revoke all on function app_private.claim_sales_quote_number() from public, anon, authenticated;
revoke all on function app_private.peek_next_sales_quote_number() from public, anon, authenticated;
grant execute on function app_private.peek_next_sales_quote_number() to authenticated;
revoke all on function public.peek_next_sales_quote_number() from public, anon, authenticated;
grant execute on function public.peek_next_sales_quote_number() to authenticated;

comment on table app_private.sales_quote_number_claims is
  'Retains every claimed quote reference without rewriting historical quote rows.';

commit;
