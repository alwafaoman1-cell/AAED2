-- Local comparison on a disposable PostgreSQL 17 database called center_fixture.
-- psql -X -h 127.0.0.1 -U postgres -d center_fixture -f supabase/tests/vehicle_center_read_pressure.sql
-- Requires the pre-upgrade schema through 20261213060107, synthetic visits,
-- active profiles for the six roles below, and another synthetic tenant.
-- Both reads run as authenticated within one transaction at the same clock.
\set ON_ERROR_STOP on
begin;
do $$ begin
  if current_database()<>'center_fixture' or inet_server_addr() is distinct from '127.0.0.1'::inet
    or exists(select from pg_proc where proname='vehicle_visit_center_page_v3' and prosrc like '%summaryOnly%')
  then raise exception 'EXPECTED_LOCAL_PRE_UPGRADE_FIXTURE'; end if;
end $$;

create temp table actors as
with home as (select tenant_id from public.vehicle_entries group by 1 order by count(*) desc limit 1)
select distinct on(p.role) p.user_id,p.tenant_id,p.role::text actor,
  (select tenant_id from public.profiles where tenant_id<>p.tenant_id limit 1) other_tenant
from public.profiles p join home using(tenant_id)
where p.account_status='active' and p.disabled_at is null
  and p.role::text in ('admin','manager','insurance','supervisor','technician','customer')
order by p.role,p.user_id;
do $$ begin
  if (select count(*) from actors)<>6 or exists(select from actors where other_tenant is null)
    then raise exception 'INCOMPLETE_TEST_PROFILES';end if;
end $$;

create temp table cases(tab text,filters jsonb default '{}',page int default 1,size int default 30);
insert into cases(tab) values ('all'),('in_workshop'),('active'),('overdue'),('approval_idle'),
  ('with_customer'),('awaiting_arrival'),('delivered'),('cancelled'),('needs_review');
insert into cases(tab,filters,page,size) values
  ('in_workshop','{}',2,15),('all','{}',1,100),('all','{}',2,100),
  ('all','{"plateDigits":"41"}',1,10),('all','{"plateDigits":"4102","plateLetters":"M"}',1,10),
  ('all','{"supervisorSearch":"Maker"}',1,10),('all','{"search":"TEST"}',1,20),
  ('all','{"stage":"needs_review"}',1,25),('in_workshop','{"technician":"Tech 2","minDays":10}',1,30),
  ('all','{"channel":"cash"}',1,20),('in_workshop','{"stage":"approved"}',1,25),
  ('all','{"search":"___empty___"}',1,10),('approval_idle','{}',1,1);
create temp table results(variant text, actor text, check_name text, value jsonb, primary key(variant,actor,check_name));
grant select on actors,cases to authenticated;
grant select,insert on results to authenticated;

create function pg_temp.capture(variant text) returns void language plpgsql as $$
declare a record; c record; tbl text; val jsonb; old_total int;
begin
  for a in select * from actors loop
    perform set_config('request.jwt.claim.sub',a.user_id::text,true);
    if public.get_user_role()::text is distinct from a.actor or public.get_user_tenant_id() is distinct from a.tenant_id
      then raise exception 'FIXTURE_ROLE_MISMATCH'; end if;
    -- Compare actual visible row sets, including restrictive customer policies.
    foreach tbl in array array['customers','vehicles','insurance_claims','insurance_companies','job_orders',
      'job_order_parts','vehicle_entries','vehicle_handover_records','vehicle_inspection_releases',
      'vehicle_visit_transitions','vehicle_visit_workflows'] loop
      execute format('select jsonb_build_array(count(*),count(*) filter (where tenant_id<>$1),
        md5(string_agg(md5(t::text),'''' order by md5(t::text)))) from public.%I t',tbl)
        into val using a.tenant_id;
      if val->>1<>'0' then raise exception 'CROSS_TENANT_READ %.%',a.actor,tbl; end if;
      insert into results values(variant,a.actor,tbl,val);
    end loop;
    begin
      perform public.vehicle_visit_center_page_v3(a.other_tenant);
      raise exception 'CROSS_TENANT_RPC %',a.actor;
    exception when insufficient_privilege then null; end;
    for c in select * from cases where a.actor='admin' or
      (tab in ('all','approval_idle','overdue') and page=1 and size=30) loop
      begin
        val:=public.vehicle_visit_center_page_v3(a.tenant_id,c.tab,c.filters,c.page,c.size);
        if a.actor='customer' or (c.tab in ('approval_idle','overdue') and a.actor in ('insurance','technician'))
          then raise exception 'UNEXPECTED_ACCESS %.%',a.actor,c.tab;end if;
      exception when insufficient_privilege then
        if a.actor<>'customer' and not(c.tab in ('approval_idle','overdue') and a.actor in ('insurance','technician'))
          then raise; end if;
        val:='"forbidden"'::jsonb;
      end;
      insert into results values(variant,a.actor,c::text,val);
      if c.tab='approval_idle' and c.size=30 then old_total:=(val->>'total')::int; end if;
    end loop;
    if variant='after' then
      begin
        perform public.vehicle_visit_center_page_v3(a.other_tenant,'approval_idle','{"summaryOnly":true}',1,1);
        raise exception 'CROSS_TENANT_SUMMARY %',a.actor;
      exception when insufficient_privilege then null; end;
      begin
        val:=public.vehicle_visit_center_page_v3(a.tenant_id,'approval_idle','{"summaryOnly":true}',1,1);
        if old_total is null or val is distinct from jsonb_build_object('summaryOnly',true,'total',old_total)
          then raise exception 'BAD_IDLE_SUMMARY %',a.actor; end if;
      exception when insufficient_privilege then if old_total is not null then raise; end if; end;
      if a.actor='admin' then
        for c in select * from (values
          ('all','{"summaryOnly":true}',1,1),('approval_idle','{"summaryOnly":false}',1,1),
          ('approval_idle','{"summaryOnly":true,"stage":"approved"}',1,1),
          ('approval_idle','{"summaryOnly":true}',1,2),('approval_idle','{"summaryOnly":true}',2,1)
        ) bad(tab,filters,page,size) loop
          begin
            perform public.vehicle_visit_center_page_v3(a.tenant_id,c.tab,c.filters::jsonb,c.page,c.size);
            raise exception 'INVALID_SUMMARY_ACCEPTED %',c;
          exception when invalid_parameter_value then null; end;
        end loop;
      end if;
    end if;
  end loop;
end $$;

set local role authenticated;
select pg_temp.capture('before');
reset role;
\ir ../migrations/20261214140233_vehicle_center_read_pressure.sql
set local role authenticated;
select pg_temp.capture('after');
do $$
declare diff record;
begin
  select actor,check_name into diff from results group by actor,check_name
    having count(*)<>2 or count(distinct value)<>1 limit 1;
  if found then raise exception 'VEHICLE_CENTER_MISMATCH %.%',diff.actor,diff.check_name; end if;
  raise notice '% comparisons passed, including exact items, counts, order, scope token and RLS visibility',
    (select count(*) from results where variant='after');
end $$;
rollback;
