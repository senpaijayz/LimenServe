begin;

-- Select the latest revision of the requested retail source. The current
-- default is a comparison baseline only when this source has no revision yet.
create function public.get_retail_pricelist_comparison_base(p_year integer, p_effective_from date)
returns jsonb
language sql stable security definer
set search_path = pg_catalog, catalog
set timezone = 'UTC'
as $$
  select to_jsonb(v) from (
    select id, version_year, revision, effective_from, status, is_active, row_count, updated_at, display_name
    from catalog.pricelist_versions
    where price_type = 'retail'
      and (is_active or (status <> 'archived' and version_year = p_year and effective_from = p_effective_from))
    order by coalesce(version_year = p_year and effective_from = p_effective_from and status <> 'archived', false) desc,
      revision desc, id desc
    limit 1
  ) v;
$$;

create function public.save_reviewed_retail_pricelist_draft(
  p_upload uuid, p_items jsonb, p_year integer, p_date date, p_sheet text,
  p_category text, p_checksum text, p_base jsonb, p_actor uuid
) returns jsonb
language plpgsql security definer
set search_path = pg_catalog, catalog
as $$
declare
  v_base jsonb;
  v_result jsonb;
begin
  perform pg_advisory_xact_lock(73841590214631::bigint);
  v_base := public.get_retail_pricelist_comparison_base(p_year, p_date);
  if v_base is distinct from nullif(p_base, 'null'::jsonb) then
    raise exception using errcode = '40001', message = 'The comparison revision changed. Review the price comparison again.';
  end if;
  if exists (select from catalog.pricelist_uploads where file_checksum = p_checksum and pricelist_version_id is not null) then
    raise exception using errcode = '23505', message = 'This exact workbook is already linked to a saved revision.';
  end if;
  v_result := public.create_pricelist_version_from_upload(
    p_upload, p_items, p_year, p_date, p_sheet, p_category, p_checksum, p_actor
  );
  perform cms.log_audit(p_actor, 'pricelist_draft_saved', 'pricelist_version', (v_result->>'versionId')::uuid,
    jsonb_build_object('uploadId', p_upload, 'comparisonVersionId', v_base->>'id', 'itemCount', v_result->'itemCount'));
  return v_result;
end;
$$;

-- Publication does not alter the POS default, the current-price projection,
-- or existing stock. Only brand-new products are inserted (at zero stock).
create function public.publish_retail_pricelist_source(p_version uuid, p_actor uuid)
returns jsonb
language plpgsql security definer
set search_path = pg_catalog, catalog
as $$
declare
  v_version catalog.pricelist_versions%rowtype;
  v_count integer;
begin
  perform pg_advisory_xact_lock(73841590214631::bigint);
  select * into v_version from catalog.pricelist_versions where id = p_version and price_type = 'retail' for update;
  if not found or v_version.status not in ('draft', 'published') then
    raise exception using errcode = '22023', message = 'Select a saved draft to publish.';
  end if;
  if v_version.status = 'published' then
    return jsonb_build_object('versionId', p_version, 'status', 'published', 'isActive', v_version.is_active);
  end if;
  select count(*) into v_count from catalog.pricelist_version_items where pricelist_version_id = p_version;
  -- Legacy drafts may not have an original file; verify the link when present.
  if v_count < 1 or v_count <> v_version.row_count or exists (
      select from catalog.pricelist_uploads u where u.pricelist_version_id = p_version
        and (u.import_status <> 'imported' or u.file_checksum is distinct from v_version.source_checksum or u.storage_bucket <> 'pricelist-files')
  ) then
    raise exception using errcode = '23514', message = 'This draft or its saved workbook could not be verified.';
  end if;

  insert into catalog.products (sku, name, model_name, category, brand, uom, status, is_active,
    source_category, metadata, business_date, updated_at)
  select i.sku, i.name, i.model_name, coalesce(i.category, 'General Parts & Accessories'), 'Mitsubishi',
    coalesce(i.uom, 'PC'), 'out_of_stock', true, i.source_category,
    jsonb_build_object('priceListVersionYear', v_version.version_year), v_version.effective_from, now()
  from catalog.pricelist_version_items i where i.pricelist_version_id = p_version and i.product_id is null
  on conflict (sku) do nothing;

  update catalog.pricelist_version_items i set product_id = p.id, updated_at = now()
    from catalog.products p where i.pricelist_version_id = p_version and i.product_id is null and p.sku = i.sku;
  if exists (select from catalog.pricelist_version_items where pricelist_version_id = p_version and product_id is null) then
    raise exception using errcode = '23514', message = 'One or more parts could not be linked to the catalog.';
  end if;

  update catalog.pricelist_versions set status = 'published', updated_at = now() where id = p_version;
  update catalog.pricelist_uploads set import_status = 'published', updated_at = now() where pricelist_version_id = p_version;
  perform cms.log_audit(p_actor, 'pricelist_revision_published', 'pricelist_version', p_version,
    jsonb_build_object('effectiveFrom', v_version.effective_from, 'rowCount', v_count));
  return jsonb_build_object('versionId', p_version, 'status', 'published', 'isActive', false);
end;
$$;

create function public.set_reviewed_retail_pricelist_default(p_version uuid, p_actor uuid)
returns jsonb
language plpgsql security definer
set search_path = pg_catalog, catalog
as $$
declare
  v_version catalog.pricelist_versions%rowtype;
  v_today date := (now() at time zone 'Asia/Manila')::date;
  v_result jsonb;
begin
  perform pg_advisory_xact_lock(73841590214631::bigint);
  select * into v_version from catalog.pricelist_versions where id = p_version and price_type = 'retail' for update;
  if not found or v_version.status = 'draft' then
    raise exception using errcode = '22023', message = 'Publish this draft before making it the default.';
  end if;
  if v_version.effective_from > v_today or (v_version.effective_to is not null and v_version.effective_to < v_today) then
    raise exception using errcode = '22023', message = 'This revision is not currently effective. Review its effective dates.';
  end if;
  if v_version.is_active then return jsonb_build_object('versionId', p_version, 'isActive', true); end if;
  v_result := public.activate_pricelist_version_audited(p_version, p_actor);
  perform cms.log_audit(p_actor, 'pricelist_default_changed', 'pricelist_version', p_version,
    jsonb_build_object('previousVersionId', v_result->'previousVersionId'));
  return v_result;
end;
$$;

revoke all on function public.get_retail_pricelist_comparison_base(integer,date),
  public.save_reviewed_retail_pricelist_draft(uuid,jsonb,integer,date,text,text,text,jsonb,uuid),
  public.publish_retail_pricelist_source(uuid,uuid), public.set_reviewed_retail_pricelist_default(uuid,uuid)
  from public, anon, authenticated;
grant execute on function public.get_retail_pricelist_comparison_base(integer,date),
  public.save_reviewed_retail_pricelist_draft(uuid,jsonb,integer,date,text,text,text,jsonb,uuid),
  public.publish_retail_pricelist_source(uuid,uuid), public.set_reviewed_retail_pricelist_default(uuid,uuid)
  to service_role;

notify pgrst, 'reload schema';
commit;
