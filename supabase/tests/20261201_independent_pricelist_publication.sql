-- Run against an isolated restored database, never production.
begin;
do $$
declare
  v_today date := (now() at time zone 'Asia/Manila')::date;
  v_default uuid;
  v_existing catalog.pricelist_version_items%rowtype;
  v_upload uuid;
  v_other_upload uuid;
  v_future_upload uuid;
  v_duplicate_upload uuid;
  v_version uuid;
  v_other_version uuid;
  v_future_version uuid;
  v_old_base jsonb;
  v_items jsonb;
  v_existing_stock jsonb;
  v_result jsonb;
  v_sku text := 'LIMEN-PUBLICATION-TEST-' || upper(substr(gen_random_uuid()::text, 1, 8));
begin
  if has_function_privilege('anon', 'public.publish_retail_pricelist_source(uuid,uuid)', 'EXECUTE')
    or has_function_privilege('authenticated', 'public.set_reviewed_retail_pricelist_default(uuid,uuid)', 'EXECUTE')
    or not has_function_privilege('service_role', 'public.get_retail_pricelist_comparison_base(integer,date)', 'EXECUTE') then
    raise exception 'Unexpected pricelist function permissions';
  end if;
  select id into strict v_default from catalog.pricelist_versions where price_type = 'retail' and is_active;
  select * into strict v_existing from catalog.pricelist_version_items
    where pricelist_version_id = v_default and product_id is not null and price > 0 order by sku limit 1;
  select to_jsonb(b) into v_existing_stock from catalog.inventory_balances b where b.product_id = v_existing.product_id;
  v_items := jsonb_build_array(
    jsonb_build_object('sku', v_existing.sku, 'name', v_existing.name, 'price', v_existing.price),
    jsonb_build_object('sku', v_sku, 'name', 'Synthetic test part', 'price', 123.45)
  );
  insert into catalog.pricelist_uploads(original_filename, storage_path, file_extension, file_size_bytes, file_checksum)
  values ('publication-test.csv', v_sku || '-first', 'csv', 1, repeat('a',64)) returning id into v_upload;
  insert into catalog.pricelist_uploads(original_filename, storage_path, file_extension, file_size_bytes, file_checksum)
  values ('publication-test.csv', v_sku || '-other', 'csv', 1, repeat('b',64)) returning id into v_other_upload;
  insert into catalog.pricelist_uploads(original_filename, storage_path, file_extension, file_size_bytes, file_checksum)
  values ('publication-test.csv', v_sku || '-future', 'csv', 1, repeat('c',64)) returning id into v_future_upload;
  insert into catalog.pricelist_uploads(original_filename, storage_path, file_extension, file_size_bytes, file_checksum)
  values ('renamed-test.csv', v_sku || '-duplicate', 'csv', 1, repeat('a',64)) returning id into v_duplicate_upload;

  v_old_base := public.get_retail_pricelist_comparison_base(2090, v_today-2);
  v_result := public.save_reviewed_retail_pricelist_draft(v_upload, v_items, 2090, v_today-2, 'test', 'srp_inclusive', repeat('a',64), v_old_base, null);
  v_version := (v_result->>'versionId')::uuid;
  if v_result->>'status' <> 'draft' or exists (select from catalog.products where sku = v_sku) then
    raise exception 'Saving a draft created live products or changed its state';
  end if;
  begin
    perform public.save_reviewed_retail_pricelist_draft(v_other_upload, v_items, 2090, v_today-2, 'test', 'srp_inclusive', repeat('b',64), v_old_base, null);
    raise exception 'An outdated preview was accepted';
  exception when serialization_failure then null;
  end;
  begin
    perform public.set_reviewed_retail_pricelist_default(v_version, null);
    raise exception 'An unpublished draft became the default';
  exception when invalid_parameter_value then null;
  end;
  perform public.publish_retail_pricelist_source(v_version, null);
  perform public.publish_retail_pricelist_source(v_version, null);
  begin
    perform public.save_reviewed_retail_pricelist_draft(v_duplicate_upload, v_items, 2094, v_today, 'test', 'srp_inclusive', repeat('a',64),
      public.get_retail_pricelist_comparison_base(2094, v_today), null);
    raise exception 'The same bytes were saved under another filename';
  exception when unique_violation then null;
  end;

  v_result := public.save_reviewed_retail_pricelist_draft(v_other_upload, v_items, 2091, v_today-1, 'test', 'srp_inclusive', repeat('b',64),
    public.get_retail_pricelist_comparison_base(2091, v_today-1), null);
  v_other_version := (v_result->>'versionId')::uuid;
  perform public.publish_retail_pricelist_source(v_other_version, null);
  if (select count(*) from catalog.pricelist_versions where id in (v_version,v_other_version) and status='published' and not is_active) <> 2 then
    raise exception 'Two published sources did not coexist';
  end if;
  if (select count(*) from catalog.pricelist_version_items where pricelist_version_id in (v_version,v_other_version)
      and sku = upper(btrim(v_existing.sku)) and product_id = v_existing.product_id and price = v_existing.price) <> 2 then
    raise exception 'Same-product memberships did not preserve the catalog identity and price';
  end if;
  if (select count(*) from catalog.products where sku = v_sku) <> 1 then raise exception 'New product was not created exactly once'; end if;
  if not exists (select from catalog.pricelist_versions where id = v_default and is_active) then raise exception 'Default was changed by publication'; end if;
  if v_existing_stock is distinct from (select to_jsonb(b) from catalog.inventory_balances b where b.product_id = v_existing.product_id) then raise exception 'Publication changed existing stock'; end if;
  if (select count(*) from cms.audit_logs where action='pricelist_revision_published' and entity_id=v_version) <> 1 then raise exception 'Publication was not audited exactly once'; end if;

  v_result := public.save_reviewed_retail_pricelist_draft(v_future_upload, v_items, 2092, v_today+1, 'test', 'srp_inclusive', repeat('c',64),
    public.get_retail_pricelist_comparison_base(2092, v_today+1), null);
  v_future_version := (v_result->>'versionId')::uuid;
  perform public.publish_retail_pricelist_source(v_future_version, null);
  begin
    perform public.set_reviewed_retail_pricelist_default(v_future_version, null);
    raise exception 'A future revision became the default early';
  exception when invalid_parameter_value then null;
  end;

  -- A legitimate default change uses existing retail projections and keeps the
  -- prior version/current inventory. The test transaction rolls this back.
  perform public.set_reviewed_retail_pricelist_default(v_other_version, null);
  if not exists (select from catalog.pricelist_versions where id=v_other_version and is_active and status='published')
     or not exists (select from catalog.pricelist_versions where id=v_version and not is_active and status='published')
     or not exists (select from catalog.product_prices where product_id=v_existing.product_id and is_current and price_type='retail' and amount = v_existing.price)
     or (v_existing_stock is distinct from (select to_jsonb(b) from catalog.inventory_balances b where b.product_id = v_existing.product_id)) then
    raise exception 'Explicit default change did not update the projection safely';
  end if;
end $$;
rollback;

-- Exercise the publication functions at the size of a real dealer workbook
-- without copying any restored data out of the isolated database.
begin;
do $$
declare
  v_today date := (now() at time zone 'Asia/Manila')::date;
  v_default uuid;
  v_upload uuid;
  v_version uuid;
  v_items jsonb;
  v_checksum text := repeat('d', 64);
begin
  select id into strict v_default from catalog.pricelist_versions where price_type = 'retail' and is_active;
  select jsonb_agg(jsonb_build_object('sku', sku, 'name', name, 'price', price) order by sku) into v_items
    from (select sku, name, price from catalog.pricelist_version_items
      where pricelist_version_id = v_default and product_id is not null and price > 0 order by sku limit 25551) i;
  if coalesce(jsonb_array_length(v_items), 0) <> 25551 then raise exception 'Large-import test requires a populated isolated restore'; end if;
  insert into catalog.pricelist_uploads(original_filename, storage_path, file_extension, file_size_bytes, file_checksum)
  values ('large-publication-test.csv', 'test/' || gen_random_uuid()::text, 'csv', 1, v_checksum) returning id into v_upload;
  v_version := (public.save_reviewed_retail_pricelist_draft(v_upload, v_items, 2095, v_today, 'large test', 'srp_inclusive', v_checksum,
    public.get_retail_pricelist_comparison_base(2095, v_today), null)->>'versionId')::uuid;
  perform public.publish_retail_pricelist_source(v_version, null);
  if (select count(*) from catalog.pricelist_version_items where pricelist_version_id = v_version and product_id is not null) <> 25551
    or not exists (select from catalog.pricelist_versions where id = v_default and is_active) then
    raise exception 'Large publication did not preserve all line memberships and the prior default';
  end if;
end $$;
rollback;
