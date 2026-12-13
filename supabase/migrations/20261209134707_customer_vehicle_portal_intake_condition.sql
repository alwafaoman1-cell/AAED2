-- Extend the authorized intake projection without changing portal access or signed documents.
CREATE OR REPLACE FUNCTION public.customer_vehicle_portal_read(p_token text, p_session text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare p public.vehicle_customer_portals;v public.vehicles;c public.customers;entries jsonb;j public.job_orders;cl public.insurance_claims;h public.vehicle_handover_records;order_data jsonb;delivery jsonb;sig public.customer_portal_tokens;consent public.vehicle_customer_order_consents;content jsonb;tracking jsonb;
begin
 p:=app_private.portal_require(p_token,p_session);
 select * into v from public.vehicles where id=p.vehicle_id and tenant_id=p.tenant_id;
 select * into c from public.customers where id=p.customer_id and tenant_id=p.tenant_id;
 select coalesce(jsonb_agg(jsonb_build_object('id',e.id,'entry_number',e.entry_number,'revision',e.intake_revision,'arrival_date',e.arrival_date,'arrival_time',e.arrival_time,
 'running_status',coalesce(e.vehicle_condition->>'running_status','unknown'),'mileage',e.vehicle_snapshot->'mileage','condition',e.vehicle_condition->>'condition_description','notes',e.vehicle_condition->>'additional_notes',
 'visible_damage',case when frozen.id is not null then frozen.snapshot#>>'{vehicle_condition,visible_damage}' else e.vehicle_condition->>'visible_damage' end,
 'fuel_level',case when frozen.id is not null then frozen.snapshot#>>'{vehicle_contents,fuel_level}' else e.vehicle_contents->>'fuel_level' end,
 'damage_marks',(
   select coalesce(jsonb_agg(jsonb_build_object(
     'mark_number', m.mark_number, 'damage_type', m.damage_type, 'vehicle_part', m.vehicle_part,
     'description', m.description, 'expected_action', m.expected_action, 'x', m.x, 'y', m.y
   ) order by m.mark_number), '[]'::jsonb)
   from (
     select current_mark.mark_number, current_mark.damage_type, current_mark.vehicle_part,
            current_mark.description, current_mark.expected_action, current_mark.x, current_mark.y
     from public.vehicle_entry_damage_marks current_mark
     where frozen.id is null and current_mark.tenant_id=e.tenant_id and current_mark.vehicle_entry_id=e.id
     union all
     select signed_mark.mark_number, signed_mark.damage_type, signed_mark.vehicle_part,
            signed_mark.description, signed_mark.expected_action, signed_mark.x, signed_mark.y
     from jsonb_to_recordset(case when frozen.id is not null and jsonb_typeof(frozen.snapshot->'damage_marks')='array'
          then frozen.snapshot->'damage_marks' else '[]'::jsonb end)
       as signed_mark(mark_number integer, damage_type text, vehicle_part text,
                      description text, expected_action text, x numeric, y numeric)
   ) m
 ),
 'review_reason',e.vehicle_condition#>>'{review_return,reason}','new_damage',e.vehicle_condition->'new_damage','new_damage_notes',e.vehicle_condition->>'new_damage_notes','review_source_entry_id',e.vehicle_condition#>>'{review_return,source_entry_id}',
 'declaration_ar',e.declaration_ar,'declaration_en',e.declaration_en,'signed',s.id is not null,'legacy_signature',s.id is not null and s.intake_revision is null and e.custody_receipt_required is false and e.intake_revision=1,'has_frozen_document',r.id is not null and frozen.id is not null,'signer_name',s.signer_name,'signed_at',s.signed_at,'signature_data_url',s.signature_data_url,'signature_id',s.id,'receipt_id',r.id,
 'signer_id_number',case when frozen.id is not null and s.intake_revision is not null and frozen.snapshot#>>'{delivered_by,full_name}'=s.signer_name then frozen.snapshot#>>'{delivered_by,id_number}' else null end,
 'delivered_by',case when s.id is null then jsonb_build_object('full_name',e.delivered_by->>'full_name','id_number',e.delivered_by->>'id_number')
  when frozen.id is not null then jsonb_build_object('full_name',frozen.snapshot#>>'{delivered_by,full_name}','id_number',case when frozen.snapshot#>>'{delivered_by,full_name}'=s.signer_name then frozen.snapshot#>>'{delivered_by,id_number}' else null end)
  else null end,'receipt_number',r.receipt_number,
 'releases',(select coalesce(jsonb_agg((app_private.portal_release_content(x)||jsonb_build_object('digest',encode(extensions.digest(app_private.portal_release_content(x)::text,'sha256'),'hex'),'id',x.id,'release_number',x.release_number,'status',x.status,'declaration_ar',x.declaration_ar,'declaration_en',x.declaration_en,'released_at',x.released_at,'signer_name',x.signer_name,'signed_at',x.signed_at,'signature_data_url',x.signature_data_url,'recipient_name',x.form_data->>'recipient_name')) order by x.created_at desc),'[]'::jsonb) from public.vehicle_inspection_releases x where x.vehicle_entry_id=e.id and x.tenant_id=p.tenant_id and x.status in ('awaiting_signature','signed'))) order by e.created_at desc),'[]'::jsonb) into entries
 from public.vehicle_entries e left join lateral(select * from public.vehicle_entry_signatures s where s.vehicle_entry_id=e.id and s.tenant_id=e.tenant_id and s.signature_role='delivered_by' and (s.intake_revision=e.intake_revision or (e.custody_receipt_required is false and e.intake_revision=1 and s.intake_revision is null)) order by case when s.intake_revision=e.intake_revision then 0 else 1 end,s.created_at desc,s.id desc limit 1)s on true
 left join public.vehicle_entry_custody_receipts r on r.signature_id=s.id and r.tenant_id=e.tenant_id
 left join public.vehicle_entry_signed_revisions frozen on frozen.id=r.revision_id and frozen.tenant_id=e.tenant_id and frozen.vehicle_entry_id=e.id and frozen.signature_id=s.id and frozen.revision=e.intake_revision
 where e.tenant_id=p.tenant_id and e.vehicle_id=p.vehicle_id and e.customer_id=p.customer_id and e.deleted_at is null and e.status in ('Received','Issued','Converted to Claim','Converted to Work Order');
 select * into j from public.job_orders where tenant_id=p.tenant_id and vehicle_id=p.vehicle_id and customer_id=p.customer_id and deleted_at is null order by created_at desc limit 1;
 if j.id is not null then
 select * into cl from public.insurance_claims where id=j.claim_id and tenant_id=p.tenant_id;
 select * into sig from public.customer_portal_tokens where job_order_id=j.id and tenant_id=p.tenant_id and revoked_at is null;
 order_data:=jsonb_build_object('enabled',case when j.claim_id is null then exists(select 1 from public.vehicle_visit_workflows w join public.vehicle_entries e on e.id=w.entry_id and e.tenant_id=w.tenant_id
  where w.entry_id=j.vehicle_entry_id and w.tenant_id=p.tenant_id and ((not app_private.vehicle_visit_manager_stage_active(e,w) and w.stage in ('approved','in_progress','ready','delivered'))
   or (app_private.vehicle_visit_manager_stage_active(e,w) and exists(select 1 from public.vehicle_visit_transitions x where x.entry_id=e.id and x.tenant_id=e.tenant_id
     and x.to_stage='approved' and x.requirements->>'customer_approved'='true' and coalesce(x.requirements->>'action','')<>'manager_adjustment')))) else cl.status::text in ('approved','paid') end,
 'status',j.status);
 select * into consent from public.vehicle_customer_order_consents where job_order_id=j.id and tenant_id=p.tenant_id and signature_token_id=sig.id and signed_at=sig.signed_at and signature_data_url=sig.signature_data_url and signer_name=sig.signer_name order by signed_at desc,id desc limit 1;
 content:=coalesce(consent.content,app_private.portal_order_content(j));
 order_data:=order_data||content||jsonb_build_object('digest',coalesce(consent.digest,encode(extensions.digest(content::text,'sha256'),'hex')),'signed',consent.job_order_id is not null or sig.signed_at is not null,'legacy_signature',consent.job_order_id is null and sig.signed_at is not null,'signer_name',coalesce(consent.signer_name,sig.signer_name),'signed_at',coalesce(consent.signed_at,sig.signed_at),'signature_data_url',consent.signature_data_url);
 tracking:=jsonb_build_object('stage_key',case j.status::text when 'delivered' then 'delivered' when 'completed' then 'quality' when 'in_progress' then 'in_repair' when 'waiting_parts' then 'parts_in_transit' when 'inspection' then 'inspection' else 'received' end,
 'progress_pct',case j.status::text when 'delivered' then 100 when 'completed' then 90 when 'in_progress' then 70 when 'waiting_parts' then 55 when 'inspection' then 20 else 10 end,'updated_at',j.updated_at,
 'photos',(select coalesce(jsonb_agg(jsonb_build_object('url',coalesce(x->>'url',x->>'dataUrl'),'caption',x->>'caption','phase',coalesce(x->>'phase','in_progress'))),'[]'::jsonb) from jsonb_array_elements(case when jsonb_typeof(j.photos)='array' then j.photos else '[]'::jsonb end) x where coalesce(x->>'internal','false')='false' and coalesce(x->>'is_customer_visible','true')='true' and coalesce(x->>'url',x->>'dataUrl') is not null),
 'feedback',(select jsonb_build_object('rating',rating,'comment',comment,'created_at',created_at) from public.customer_feedback where tenant_id=p.tenant_id and job_order_id=j.id limit 1),
 'messages',(select coalesce(jsonb_agg(jsonb_build_object('message',note,'created_at',submitted_at) order by submitted_at desc),'[]'::jsonb) from (select note,submitted_at from public.customer_portal_notes where tenant_id=p.tenant_id and job_order_id=j.id and status in ('approved','pending') order by submitted_at desc limit 20)n));
 -- Overlay only the operational tracking projection; do not reissue signed
 -- order content or expose accounting while correcting workshop stages.
 content:=app_private.vehicle_visit_manager_portal_stage(p.tenant_id,p.vehicle_id,p.customer_id,j.id);
 if content is not null then
  tracking:=tracking||jsonb_build_object('stage_key',case content->>'stage' when 'arrived' then 'received' when 'approved' then 'inspection' when 'in_progress' then 'in_repair' when 'ready' then 'quality' end,
   'progress_pct',case content->>'stage' when 'arrived' then 10 when 'approved' then 20 when 'in_progress' then 70 when 'ready' then 90 end,'updated_at',content->'updated_at');
 end if;
 order_data:=order_data||jsonb_build_object('tracking',tracking);
 if not coalesce((order_data->>'enabled')::boolean,false) then order_data:=jsonb_build_object('enabled',false);end if;
 end if;
 select h0.* into h from public.vehicle_handover_records h0 where h0.tenant_id=p.tenant_id and h0.vehicle_id=p.vehicle_id and h0.customer_id=p.customer_id and h0.status='finalized' order by h0.delivered_at desc,h0.created_at desc limit 1;
 delivery:=case when h.id is null or not exists(select 1 from public.vehicle_customer_delivery_approvals a where a.handover_id=h.id and a.tenant_id=p.tenant_id) then jsonb_build_object('enabled',false) else jsonb_build_object('enabled',true,'receipt_number',h.receipt_number,'delivered_at',h.delivered_at,'recipient_name',h.recipient_name,'signature_data_url',h.signature_data_url,'work_summary',h.work_summary) end;
 return jsonb_build_object('vehicle',jsonb_build_object('make',v.brand,'model',v.model,'year',v.year,'plate_number',v.plate_number,'plate_letters',v.plate_letters),'customer',jsonb_build_object('name',c.name),'entries',entries,'order',order_data,'delivery',delivery,'expires_at',app_private.portal_expiry(p));
end $function$;
