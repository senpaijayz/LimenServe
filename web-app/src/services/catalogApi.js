import apiClient, { cachedApiGet, clearApiClientCache, extractApiError, INVENTORY_API_TIMEOUT_MS, PRICE_LIST_UPLOAD_TIMEOUT_MS } from './apiClient';
import { ALL_VEHICLE_MODELS, products as fallbackProducts } from '../data/productData';
import inventoryClassifier from '../lib/inventoryClassifier';
import { queryClient } from '../lib/queryClient';
import { createIdempotencyKey } from '../utils/idempotency';
import { parseCatalogSummary } from '../modules/inventory/utils/catalogSummary';

const { OPERATIONAL_CATEGORIES, classifyInventoryItem } = inventoryClassifier;

const CURRENT_YEAR = new Date().getFullYear();
const MODEL_YEAR_LOOKAHEAD = 1;
const FITMENT_CACHE_TTL_MS = 10 * 60 * 1000;
const CATALOG_CACHE_TTL_MS = 2 * 60 * 1000;
const VEHICLE_MODEL_ALIASES = {
  'montero sport': ['montero qx', 'montero'],
  'montero sports': ['montero qx', 'montero'],
  'pajero sport': ['montero qx', 'montero'],
  'xpander cross': ['xpander'],
  mirage: ['mirage hb', 'mirage g4'],
  'mirage hatchback': ['mirage hb', 'mirage'],
  'mirage hb': ['mirage hatchback', 'mirage'],
  'outlander sport': ['asx', 'outlander'],
  adventure: ['kz'],
  l300: ['l300', 'l300 vv'],
  strada: ['strada cr', 'strada su', 'strada k64 k74', 'strada l200', 'triton'],
  triton: ['triton', 'strada cr', 'strada su', 'strada l200'],
};

const requestCache = new Map();
const inflightRequests = new Map();
let requestCacheVersion = 0;

function isNetworkFailure(error) {
  return !error?.response;
}

function buildRequestKey(scope, params = {}) {
  const normalizedParams = Object.keys(params)
    .sort()
    .reduce((result, key) => {
      const value = params[key];
      if (value !== undefined && value !== null && value !== '') {
        result[key] = value;
      }
      return result;
    }, {});

  return `${scope}:${JSON.stringify(normalizedParams)}`;
}

async function withCachedRequest(key, ttlMs, loader) {
  const cached = requestCache.get(key);
  if (cached && Date.now() - cached.timestamp < ttlMs) {
    return cached.value;
  }

  const inflight = inflightRequests.get(key);
  if (inflight) {
    return inflight;
  }

  const cacheVersion = requestCacheVersion;
  const request = loader()
    .then((value) => {
      if (cacheVersion === requestCacheVersion) {
        requestCache.set(key, {
          timestamp: Date.now(),
          value,
        });
      }
      return value;
    })
    .finally(() => {
      inflightRequests.delete(key);
    });

  inflightRequests.set(key, request);
  return request;
}

function clearRequestCache(matcher = null) {
  requestCacheVersion += 1;

  for (const key of requestCache.keys()) {
    if (!matcher || matcher(key)) {
      requestCache.delete(key);
    }
  }

  for (const key of inflightRequests.keys()) {
    if (!matcher || matcher(key)) {
      inflightRequests.delete(key);
    }
  }
}

export function invalidateCatalogClientCaches() {
  clearApiClientCache('/catalog/products');
  clearRequestCache((key) => key.startsWith('catalog-products:') || key.startsWith('full-product-catalog:'));
  return queryClient.invalidateQueries({ queryKey: ['product-catalog'] });
}

function clearProductCatalogCaches() {
  void invalidateCatalogClientCaches();
}

function normalizeText(value) {
  return String(value || '').trim().toLowerCase();
}

export function getVehicleModelAliases(modelName) {
  const normalized = normalizeText(cleanVehicleModelLabel(modelName)).replace(/\s+/g, ' ').trim();
  const aliases = new Set(normalized ? [normalized] : []);

  (VEHICLE_MODEL_ALIASES[normalized] ?? []).forEach((alias) => aliases.add(normalizeText(alias)));

  if (normalized.includes('montero') && normalized.includes('sport')) {
    aliases.add('montero qx');
    aliases.add('montero');
  }

  if (normalized.includes('mirage') && normalized.includes('hatch')) {
    aliases.add('mirage hb');
    aliases.add('mirage');
  }

  return Array.from(aliases).filter(Boolean);
}

function parseModelYearRange(value) {
  const match = String(value || '').match(/(\d{4})\s*(?:-|\/|to)\s*(present|\d{4})/i);
  if (!match) {
    return null;
  }

  return {
    start: Number(match[1]),
    end: match[2].toLowerCase() === 'present' ? CURRENT_YEAR + MODEL_YEAR_LOOKAHEAD : Number(match[2]),
  };
}

export function catalogProductMatchesVehicle(product, selectedVehicleModel, selectedVehicleYear) {
  if (!selectedVehicleModel) {
    return true;
  }

  const productModel = normalizeText(cleanVehicleModelLabel(product.model)).replace(/\s+/g, ' ').trim();
  const requestedAliases = getVehicleModelAliases(selectedVehicleModel);

  if (!requestedAliases.some((alias) => productModel.includes(alias) || alias.includes(productModel))) {
    return false;
  }

  const year = Number.parseInt(selectedVehicleYear, 10);
  const yearRange = parseModelYearRange(product.model);

  return !Number.isFinite(year) || !yearRange || (year >= yearRange.start && year <= yearRange.end);
}

export function cleanVehicleModelLabel(modelName) {
  return String(modelName || '')
    .replace(/\((?:19|20)\d{2}\s*[-/]\s*(?:present|(?:19|20)\d{2})\)/ig, ' ')
    .replace(/\b(?:19|20)\d{2}\s*[-/]\s*(?:present|(?:19|20)\d{2})\b/ig, ' ')
    .replace(/\b(?:19|20)\d{2}\b/ig, ' ')
    .replace(/\(\s*\)/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

let fallbackCatalogPromise = null;

function normalizeFallbackProduct(product, index = 0) {
  const sourceCategory = product.sourceCategory ?? product.source_category ?? null;
  const runtimeClassification = classifyInventoryItem({
    sku: product.sku,
    name: product.name,
    model_name: product.model,
    category: product.category,
    sourceCategory,
    pcc: product.pcc,
    metadata: {
      ...(product.classification ? { classification: product.classification } : {}),
      ...(product.pcc ? { pcc: product.pcc } : {}),
      ...(sourceCategory ? { sourceCategory } : {}),
    },
  });

  return {
    ...product,
    id: product.id ?? `${product.sku || 'fallback'}-${index + 1}`,
    model: product.model ?? product.model_name ?? '',
    category: runtimeClassification.category,
    sourceCategory: runtimeClassification.sourceCategory ?? sourceCategory,
    classification: product.classification ?? runtimeClassification.trace,
  };
}

async function loadFallbackCatalogSource() {
  if (!fallbackCatalogPromise) {
    fallbackCatalogPromise = (async () => {
      try {
        const response = await fetch('/data/fullPricelist.json', { cache: 'force-cache' });
        if (response.ok) {
          const data = await response.json();
          if (Array.isArray(data) && data.length > 0) {
            return data.map(normalizeFallbackProduct);
          }
        }
      } catch {
        // Fall through to the curated embedded sample.
      }

      return fallbackProducts.map(normalizeFallbackProduct);
    })();
  }

  return fallbackCatalogPromise;
}

function buildFallbackCategoryOptions(items, selectedCategory = 'all') {
  const counts = OPERATIONAL_CATEGORIES.map((category) => {
    const categoryCount = items.filter((product) => product.category === category).length;
    return {
      value: category.toLowerCase(),
      label: category,
      count: categoryCount,
    };
  }).filter((category) => category.count > 0 || category.value === selectedCategory);

  return [
    {
      value: 'all',
      label: 'All categories',
      count: items.length,
    },
    ...counts,
  ];
}

function sortFallbackProducts(items, sortBy) {
  const sorted = [...items];

  sorted.sort((left, right) => {
    if (sortBy === 'stock-asc') {
      return Number(left.stock ?? left.quantity ?? 0) - Number(right.stock ?? right.quantity ?? 0)
        || String(left.name || '').localeCompare(String(right.name || ''));
    }

    if (sortBy === 'stock-desc') {
      return Number(right.stock ?? right.quantity ?? 0) - Number(left.stock ?? left.quantity ?? 0)
        || String(left.name || '').localeCompare(String(right.name || ''));
    }

    if (sortBy === 'price-asc') {
      return Number(left.price ?? 0) - Number(right.price ?? 0);
    }

    if (sortBy === 'price-desc') {
      return Number(right.price ?? 0) - Number(left.price ?? 0);
    }

    const leftName = String(left.name || '');
    const rightName = String(right.name || '');
    return sortBy === 'name-desc'
      ? rightName.localeCompare(leftName)
      : leftName.localeCompare(rightName);
  });

  return sorted;
}

function buildFallbackPagination(items, page = 1, pageSize = 12) {
  const totalCount = items.length;
  const totalPages = Math.max(1, Math.ceil(totalCount / pageSize));
  const safePage = Math.min(Math.max(Number(page) || 1, 1), totalPages);
  const startIndex = (safePage - 1) * pageSize;

  return {
    items: items.slice(startIndex, startIndex + pageSize),
    pagination: {
      page: safePage,
      pageSize,
      totalCount,
      totalPages,
    },
  };
}

async function getFallbackCatalog(params = {}) {
  const page = Number(params.page) || 1;
  const pageSize = Number(params.pageSize) || 12;
  const searchQuery = normalizeText(params.q);
  const selectedCategory = normalizeText(params.category || 'all');
  const selectedStockFilter = normalizeText(params.stockFilter || 'all');
  const selectedVehicleModel = normalizeText(params.vehicleModel);
  const selectedVehicleYear = normalizeText(params.vehicleYear);
  const fallbackCatalog = await loadFallbackCatalogSource();

  const filteredProducts = fallbackCatalog.filter((product) => {
    const matchesSearch = !searchQuery || [
      product.name,
      product.sku,
      product.model,
      product.category,
    ].some((field) => normalizeText(field).includes(searchQuery));

    const matchesCategory = selectedCategory === 'all' || normalizeText(product.category) === selectedCategory;
    const matchesVehicle = catalogProductMatchesVehicle(product, selectedVehicleModel, selectedVehicleYear);

    const stock = Number(product.stock ?? product.quantity ?? 0);
    const matchesStock = selectedStockFilter === 'all'
      || (selectedStockFilter === 'available' && stock > 0)
      || (selectedStockFilter === 'out' && stock <= 0)
      || (selectedStockFilter === 'low' && stock > 0 && stock <= 5)
      || (selectedStockFilter === 'medium' && stock >= 6 && stock <= 20)
      || (selectedStockFilter === 'high' && stock > 20);

    return matchesSearch && matchesCategory && matchesVehicle && matchesStock;
  });

  const sortedProducts = sortFallbackProducts(filteredProducts, params.sortBy);
  const paginated = buildFallbackPagination(sortedProducts, page, pageSize);
  const categorySource = fallbackCatalog.filter((product) => {
    const matchesSearch = !searchQuery || [
      product.name,
      product.sku,
      product.model,
      product.category,
    ].some((field) => normalizeText(field).includes(searchQuery));

    const matchesVehicle = catalogProductMatchesVehicle(product, selectedVehicleModel, selectedVehicleYear);

    return matchesSearch && matchesVehicle;
  });

  return {
    products: paginated.items,
    pagination: paginated.pagination,
    categories: buildFallbackCategoryOptions(categorySource, selectedCategory),
  };
}

function buildFallbackYearOptions(model) {
  const label = String(model || '').trim();
  const rangeMatch = label.match(/\((\d{4})-(PRESENT|\d{4})\)/i);

  if (!rangeMatch) {
    return [];
  }

  const startYear = Number(rangeMatch[1]);
  const endYear = rangeMatch[2].toUpperCase() === 'PRESENT' ? CURRENT_YEAR + MODEL_YEAR_LOOKAHEAD : Number(rangeMatch[2]);

  if (!Number.isFinite(startYear) || !Number.isFinite(endYear) || endYear < startYear) {
    return [];
  }

  const years = [];
  for (let year = endYear; year >= startYear; year -= 1) {
    years.push({
      value: String(year),
      label: String(year),
    });
  }
  return years;
}

function getFallbackVehicleFitmentOptions(model = '') {
  const normalizedModel = normalizeText(cleanVehicleModelLabel(model));
  const yearMap = new Map();
  const rawModels = [...new Set(ALL_VEHICLE_MODELS)].filter(Boolean);

  rawModels.forEach((item) => {
    const cleanModel = cleanVehicleModelLabel(item);
    if (!cleanModel) {
      return;
    }

    if (!yearMap.has(cleanModel)) {
      yearMap.set(cleanModel, new Map());
    }

    buildFallbackYearOptions(item).forEach((yearOption) => {
      yearMap.get(cleanModel).set(yearOption.value, yearOption);
    });
  });

  const models = [...yearMap.keys()]
    .sort((left, right) => left.localeCompare(right))
    .map((item) => ({
      value: item,
      label: item,
    }));
  const modelYears = [...yearMap.entries()].reduce((result, [modelName, yearsForModel]) => {
    result[modelName] = [...yearsForModel.values()].sort((left, right) => Number(right.value) - Number(left.value));
    return result;
  }, {});

  const selectedModel = models.find((item) => normalizeText(item.value) === normalizedModel)?.value || cleanVehicleModelLabel(model);
  const fallbackYears = selectedModel && modelYears[selectedModel] ? modelYears[selectedModel] : [];

  return {
    models,
    years: fallbackYears,
    modelYears,
  };
}



export async function getProductCatalog(params = {}, { liveOnly = false } = {}) {
  try {
    const cacheKey = buildRequestKey('catalog-products', params);
    return await withCachedRequest(cacheKey, CATALOG_CACHE_TTL_MS, async () => {
      // The catalog service cache is the browser-memory owner for this endpoint.
      // React Query owns view-level freshness; avoid a third API-client cache.
      const { data } = await apiClient.get('/catalog/products', { params });
      return {
        products: data.products ?? [],
        pagination: data.pagination ?? { page: 1, pageSize: 12, totalCount: 0, totalPages: 1 },
        categories: data.categories ?? [],
      };
    });
  } catch (error) {
    // Estimates and explicit scanner lookups must not substitute a bundled
    // catalogue when the active one cannot be reached.
    if (!liveOnly && isNetworkFailure(error) && params.source !== 'estimate') {
      return getFallbackCatalog(params);
    }
    extractApiError(error, 'Failed to load product catalog.');
  }
}

export async function getVehicleFitmentOptions(params = {}) {
  try {
    const cacheKey = buildRequestKey('vehicle-fitment-options', params);
    return await withCachedRequest(cacheKey, FITMENT_CACHE_TTL_MS, async () => {
      const { data } = await cachedApiGet('/catalog/vehicle-fitment/options', { params });
      return {
        models: data.models ?? [],
        years: data.years ?? [],
        modelYears: data.modelYears ?? {},
      };
    });
  } catch (error) {
    if (isNetworkFailure(error)) {
      return getFallbackVehicleFitmentOptions(params.model);
    }
    extractApiError(error, 'Failed to load Mitsubishi fitment options.');
  }
}


export async function getFullProductCatalog() {
  try {
    const cacheKey = buildRequestKey('full-product-catalog');
    return await withCachedRequest(cacheKey, CATALOG_CACHE_TTL_MS, async () => {
      const { data } = await apiClient.get('/catalog/products/all', {
        timeout: INVENTORY_API_TIMEOUT_MS,
      });
      return data.products ?? [];
    });
  } catch (error) {
    if (isNetworkFailure(error)) {
      return loadFallbackCatalogSource();
    }
    extractApiError(error, 'Failed to load full product catalog.');
  }
}

export async function getCatalogSummary(signal) {
  try {
    const { data } = await apiClient.get('/catalog/summary', {
      timeout: INVENTORY_API_TIMEOUT_MS,
      signal,
    });
    return parseCatalogSummary(data.summary);
  } catch (error) {
    extractApiError(error, 'Failed to load catalog summary.');
  }
}

export async function createCatalogProduct(payload) {
  try {
    const { data } = await apiClient.post('/catalog/products', payload, {
      timeout: INVENTORY_API_TIMEOUT_MS,
    });
    clearProductCatalogCaches();
    return data.product ?? data;
  } catch (error) {
    extractApiError(error, 'Failed to create new product.');
  }
}

export async function getSuppliers() {
  try {
    const { data } = await apiClient.get('/catalog/suppliers', {
      timeout: INVENTORY_API_TIMEOUT_MS,
    });
    return data.suppliers ?? [];
  } catch (error) {
    extractApiError(error, 'Failed to load suppliers.');
  }
}

export async function createSupplier(payload) {
  try {
    const { data } = await apiClient.post('/catalog/suppliers', payload, {
      timeout: INVENTORY_API_TIMEOUT_MS,
    });
    clearProductCatalogCaches();
    return data.supplier;
  } catch (error) {
    extractApiError(error, 'Failed to create supplier.');
  }
}

export async function updateSupplier(supplierId, payload) {
  try {
    const { data } = await apiClient.patch(`/catalog/suppliers/${supplierId}`, payload, {
      timeout: INVENTORY_API_TIMEOUT_MS,
    });
    clearProductCatalogCaches();
    return data.supplier;
  } catch (error) {
    extractApiError(error, 'Failed to update supplier.');
  }
}

export async function deleteSupplier(supplierId) {
  try {
    await apiClient.delete(`/catalog/suppliers/${supplierId}`, {
      timeout: INVENTORY_API_TIMEOUT_MS,
    });
    clearProductCatalogCaches();
  } catch (error) {
    extractApiError(error, 'Failed to delete supplier.');
  }
}

export async function getManagedCategories() {
  try {
    const { data } = await apiClient.get('/catalog/categories', {
      timeout: INVENTORY_API_TIMEOUT_MS,
    });
    return data.categories ?? [];
  } catch (error) {
    extractApiError(error, 'Failed to load categories.');
  }
}

export async function createManagedCategory(payload) {
  try {
    const { data } = await apiClient.post('/catalog/categories', payload, {
      timeout: INVENTORY_API_TIMEOUT_MS,
    });
    clearProductCatalogCaches();
    return data.category;
  } catch (error) {
    extractApiError(error, 'Failed to create category.');
  }
}

export async function updateManagedCategory(categoryId, payload) {
  try {
    const { data } = await apiClient.patch(`/catalog/categories/${categoryId}`, payload, {
      timeout: INVENTORY_API_TIMEOUT_MS,
    });
    clearProductCatalogCaches();
    return data.category;
  } catch (error) {
    extractApiError(error, 'Failed to update category.');
  }
}

export async function deleteManagedCategory(categoryId) {
  try {
    await apiClient.delete(`/catalog/categories/${categoryId}`, {
      timeout: INVENTORY_API_TIMEOUT_MS,
    });
    clearProductCatalogCaches();
  } catch (error) {
    extractApiError(error, 'Failed to delete category.');
  }
}

export async function receiveInventoryStock(payload, options = {}) {
  const idempotencyKey = options.idempotencyKey || createIdempotencyKey('stock');

  try {
    const { data } = await apiClient.post('/catalog/stock/receive', payload, {
      timeout: INVENTORY_API_TIMEOUT_MS,
      headers: {
        'Idempotency-Key': idempotencyKey,
      },
    });
    clearProductCatalogCaches();
    return data;
  } catch (error) {
    extractApiError(error, 'Failed to receive stock.');
  }
}

export async function receiveInventoryBatch(payload, { idempotencyKey } = {}) {
  try {
    const { data } = await apiClient.post('/catalog/stock/receive-batch', payload, {
      timeout: INVENTORY_API_TIMEOUT_MS,
      headers: { 'Idempotency-Key': idempotencyKey },
    });
    clearProductCatalogCaches();
    return data;
  } catch (error) {
    try { extractApiError(error, 'Unable to confirm this stock receipt.'); }
    catch (friendly) {
      friendly.receiptRejected = [400, 404, 422].includes(error?.response?.status);
      throw friendly;
    }
  }
}

export async function getProductStockHistory(productId, limit = 20) {
  try {
    const { data } = await apiClient.get(`/catalog/products/${productId}/stock-history`, {
      params: { limit },
      timeout: INVENTORY_API_TIMEOUT_MS,
    });
    return data.history ?? [];
  } catch (error) {
    extractApiError(error, 'Failed to load product stock history.');
  }
}

export async function getInventoryMovementPage(limit = 50, params = {}) {
  try {
    const { data } = await apiClient.get('/catalog/stock/movements', {
      params: { limit, ...params },
      timeout: INVENTORY_API_TIMEOUT_MS,
    });
    return data;
  } catch (error) {
    extractApiError(error, 'Failed to load inventory movement history.');
  }
}

export async function getInventoryMovementExport(params, signal) {
  try {
    return (await apiClient.get('/catalog/stock/movements/export', { params, signal, timeout: 60000 })).data;
  } catch (error) {
    extractApiError(error, 'The movement export could not finish. Try again; no stock was changed.');
  }
}

export async function getInventoryMovements(limit = 12, params = {}) {
  return (await getInventoryMovementPage(limit, params)).movements || [];
}

export async function getCatalogProductByPartNumber(partNumber, options = {}) {
  try {
    const { data } = await apiClient.get(`/catalog/products/part-number/${encodeURIComponent(partNumber)}`, {
      params: options.optional ? { optional: true } : undefined,
      timeout: INVENTORY_API_TIMEOUT_MS,
    });
    return data.product ?? null;
  } catch (error) {
    if (error?.response?.status === 404) {
      return null;
    }

    extractApiError(error, 'Failed to check part number.');
  }
}

export async function archiveCatalogProduct(productId, { archive = true, reason = '' } = {}) {
  try {
    const { data } = await apiClient.patch(`/catalog/products/${productId}/archive`, {
      archive,
      reason,
    });
    clearProductCatalogCaches();
    return data;
  } catch (error) {
    extractApiError(error, archive ? 'Failed to archive product.' : 'Failed to restore product.');
  }
}

export async function updateCatalogProduct(productId, payload) {
  try {
    const { data } = await apiClient.patch(`/catalog/products/${productId}`, payload);
    clearProductCatalogCaches();
    return data.product;
  } catch (error) {
    extractApiError(error, 'Failed to update product details.');
  }
}

export async function getArchivedCatalogProducts(limit = 250) {
  try {
    const { data } = await apiClient.get('/catalog/products/archived', {
      params: { limit },
    });
    return data.products ?? [];
  } catch (error) {
    extractApiError(error, 'Failed to load archived products.');
  }
}

export async function deleteArchivedCatalogProduct(productId, confirmSku) {
  try {
    const { data } = await apiClient.delete(`/catalog/products/${productId}`, { data: { confirmSku } });
    clearProductCatalogCaches();
    return data;
  } catch (error) {
    extractApiError(error, 'Failed to delete the archived product.');
  }
}

const SERVICE_CATALOG_CACHE_TTL_MS = 5 * 60 * 1000;
export async function getServiceCatalog() {
  try {
    const cacheKey = buildRequestKey('service-catalog');
    return await withCachedRequest(cacheKey, SERVICE_CATALOG_CACHE_TTL_MS, async () => {
      const { data } = await cachedApiGet('/catalog/services');
      return data.services ?? [];
    });
  } catch (error) {
    extractApiError(error, 'Failed to load service catalog.');
  }
}

export async function getCurrentRetailPriceList() {
  try {
    const { data } = await apiClient.get('/catalog/prices/current');
    // Preserve the historical array contract; the endpoint also returns
    // `activeVersion` for callers that need metadata about the selected year.
    return data.priceList ?? [];
  } catch (error) {
    extractApiError(error, 'Failed to load the current price list.');
  }
}

export async function getRetailPriceListVersions() {
  try {
    const { data } = await apiClient.get('/catalog/prices/versions');
    return data.versions ?? [];
  } catch (error) {
    extractApiError(error, 'Failed to load saved price list versions.');
  }
}

export async function updateRetailPriceListVersion(versionId, changes) {
  try {
    const { data } = await apiClient.patch(`/catalog/prices/versions/${encodeURIComponent(versionId)}`, changes);
    return data;
  } catch (error) {
    extractApiError(error, 'Unable to update the revision details. Its prices were not changed.');
  }
}

export async function archiveRetailPriceListVersion(versionId) {
  try {
    const { data } = await apiClient.post(`/catalog/prices/versions/${encodeURIComponent(versionId)}/archive`);
    return data;
  } catch (error) {
    extractApiError(error, 'Unable to archive this revision. Its price history was not changed.');
  }
}

export async function deleteRetailPriceListVersion(versionId) {
  try {
    const { data } = await apiClient.delete(`/catalog/prices/versions/${encodeURIComponent(versionId)}`, { data: { confirm: true } });
    return data;
  } catch (error) {
    extractApiError(error, 'Unable to delete this draft. Published price history and product records are protected.');
  }
}

export async function getProductPriceHistory(productId, signal) {
  try {
    const { data } = await apiClient.get(`/catalog/products/${encodeURIComponent(productId)}/price-history`, { signal });
    return data;
  } catch (error) {
    if (signal?.aborted) throw error;
    extractApiError(error, 'Unable to load product price history.');
  }
}

export async function getCurrentRetailPrices(productIds) {
  try {
    const { data } = await apiClient.post('/catalog/prices/quote', { productIds });
    return data.prices ?? [];
  } catch (error) {
    extractApiError(error, 'Unable to verify current selling prices. No sale has been submitted.');
  }
}

export async function getRetailPriceListVersionItems(versionId, params = {}) {
  try {
    const { data } = await apiClient.get(`/catalog/prices/versions/${encodeURIComponent(versionId)}/items`, {
      params: {
        ...params,
        skus: Array.isArray(params.skus) ? params.skus.join(',') : params.skus,
      },
    });
    return data.items ?? [];
  } catch (error) {
    extractApiError(error, 'Failed to load the selected price list.');
  }
}

export function publishRetailPriceListVersion(versionId) {
  return waitForRetailPriceListAction(versionId, 'publish', 'publication-status', 'Publication');
}

export function activateRetailPriceListVersion(versionId) {
  return waitForRetailPriceListAction(versionId, 'activate', 'activation-status', 'Default change');
}

async function waitForRetailPriceListAction(versionId, action, statusPath, label) {
  const path = `/catalog/prices/versions/${encodeURIComponent(versionId)}`;
  const temporary = (error) => !error?.response || [502, 503, 504].includes(error.response.status);
  const activationError = (message) => Object.assign(new Error(message), { isActivationStatus: true });
  try {
    let status;
    try {
      ({ data: status } = await apiClient.post(`${path}/${action}`, { background: true }));
    } catch (error) {
      if (!temporary(error)) throw error;
    }
    const startedAt = Date.now();
    while (true) {
      if (status?.state === 'completed' || (status?.versionId && !status.state)) {
        clearProductCatalogCaches();
        return status.result ?? status;
      }
      if (status?.state === 'failed') throw activationError(status.error || `${label} failed.`);
      if (Date.now() - startedAt >= 12 * 60 * 1000
        || (status?.state === 'idle' && Date.now() - startedAt >= 30_000)) {
        throw activationError(`${label} could not be confirmed. Check Saved price lists before retrying.`);
      }
      await new Promise((resolve) => setTimeout(resolve, 5000));
      try {
        ({ data: status } = await apiClient.get(`${path}/${statusPath}`, { timeout: 15_000 }));
      } catch (error) {
        if (!temporary(error)) throw error;
        status = null;
      }
    }
  } catch (error) {
    if (error?.isActivationStatus) throw error;
    extractApiError(error, `${label} failed.`);
  }
}

export async function replaceRetailPriceList(items, effectiveFrom, options = {}) {
  try {
    const { data } = await apiClient.post('/catalog/prices/bulk-replace', {
      items,
      effectiveFrom,
      versionYear: options.versionYear,
      activate: options.activate !== false,
      confirmZeroPrices: options.confirmZeroPrices === true,
    }, {
      timeout: PRICE_LIST_UPLOAD_TIMEOUT_MS,
    });

    clearProductCatalogCaches();
    return data;
  } catch (error) {
    extractApiError(error, 'Failed to replace the price list.');
  }
}

export async function replaceRetailPriceListFile(file, effectiveFrom, requestOptions = {}) {
  try {
    const formData = new FormData();
    formData.append('priceList', file);
    formData.append('effectiveFrom', effectiveFrom);
    if (requestOptions.versionYear) {
      formData.append('versionYear', requestOptions.versionYear);
    }
    if (requestOptions.confirmZeroPrices === true) formData.append('confirmZeroPrices', 'true');
    formData.append('activate', requestOptions.activate === false ? 'false' : 'true');

    const { data } = await apiClient.post('/catalog/prices/bulk-replace-file', formData, {
      timeout: PRICE_LIST_UPLOAD_TIMEOUT_MS,
      onUploadProgress: requestOptions.onUploadProgress,
    });

    clearProductCatalogCaches();
    return data;
  } catch (error) {
    extractApiError(error, 'Failed to upload the price list file.');
  }
}

export async function uploadRetailPriceList(file, onUploadProgress) {
  try {
    const formData = new FormData();
    formData.append('priceList', file);
    const { data } = await apiClient.post('/catalog/prices/uploads', formData, {
      timeout: PRICE_LIST_UPLOAD_TIMEOUT_MS,
      onUploadProgress,
    });
    return data;
  } catch (error) {
    if (error.response?.data?.code === 'PRICELIST_DUPLICATE_FILE') {
      const { error: message, code, resumeUploadId } = error.response.data;
      throw Object.assign(new Error(message), { code, resumeUploadId });
    }
    extractApiError(error, 'Unable to preserve and analyze this workbook. No live prices were changed.');
  }
}

export async function resumeRetailPriceListUpload(uploadId) {
  try {
    const { data } = await apiClient.get(`/catalog/prices/uploads/${encodeURIComponent(uploadId)}/resume`, {
      timeout: PRICE_LIST_UPLOAD_TIMEOUT_MS,
    });
    return data;
  } catch (error) {
    extractApiError(error, 'Unable to reopen the saved workbook. No live prices were changed.');
  }
}

export async function previewRetailPriceListUpload(uploadId, selection) {
  try {
    const { data } = await apiClient.post(`/catalog/prices/uploads/${encodeURIComponent(uploadId)}/preview`, selection, {
      timeout: PRICE_LIST_UPLOAD_TIMEOUT_MS,
    });
    return data;
  } catch (error) {
    extractApiError(error, 'Unable to preview this worksheet. Check its column mapping.');
  }
}

export async function importRetailPriceListUpload(uploadId, previewToken) {
  const importStatusError = (message) => Object.assign(new Error(message), { isPricelistImportStatus: true });
  const path = `/catalog/prices/uploads/${encodeURIComponent(uploadId)}`;
  const isTemporaryNetworkError = (error) => !error?.response || [502, 503, 504].includes(error.response.status);
  const readStatus = async () => {
    const response = await apiClient.get(`${path}/import-status`, { timeout: 15_000, params: { t: Date.now() } });
    return response.data;
  };
  try {
    let data;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const response = await apiClient.post(`${path}/save-draft`, {
          previewToken, confirm: true,
        }, { timeout: PRICE_LIST_UPLOAD_TIMEOUT_MS });
        data = response.data;
        break;
      } catch (error) {
        if (!isTemporaryNetworkError(error)) throw error;
        // The request may have reached the server before its response was lost.
        // Reconcile its state before retrying, so an interrupted connection
        // never saves a duplicate draft.
        for (let check = 0; check < 4; check++) {
          await new Promise((resolve) => setTimeout(resolve, 2500 * (check + 1)));
          try {
            const status = await readStatus();
            if (status?.state !== 'idle') { data = status; break; }
          } catch (statusError) {
            if (!isTemporaryNetworkError(statusError)) throw statusError;
          }
        }
        if (data) break;
        if (attempt === 2) throw importStatusError('The server is temporarily unavailable. No new update was confirmed. Check Saved Price Lists before retrying.');
      }
    }
    if (data?.state === 'completed' && data.result) {
      clearProductCatalogCaches();
      return data.result;
    }
    if (data?.state === 'failed') throw importStatusError(data.error || 'The pricelist update failed. The active prices were not changed.');
    if (data?.state === 'running') {
      const deadline = Date.now() + 15 * 60 * 1000;
      let temporaryFailures = 0;
      while (Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 3000));
        let status;
        try {
          status = await readStatus();
          temporaryFailures = 0;
        } catch (pollError) {
          if (++temporaryFailures < 4) continue;
          throw pollError;
        }
        if (status?.state === 'completed' && status.result) {
          clearProductCatalogCaches();
          return status.result;
        }
        if (status?.state === 'failed') throw importStatusError(status.error || 'The pricelist update failed. The active prices were not changed.');
        if (status?.state === 'idle') throw importStatusError('The import was interrupted before it finished. Check Saved Price Lists, then review the workbook again before retrying.');
      }
      throw importStatusError('The import is still processing. Check Saved Price Lists before starting another update.');
    }
    clearProductCatalogCaches();
    return data;
  } catch (error) {
    if (error?.isPricelistImportStatus) throw error;
    if (error?.response?.data?.code === 'PRICELIST_PREVIEW_STALE') {
      throw Object.assign(new Error(error.response.data.error), { code: 'PRICELIST_PREVIEW_STALE' });
    }
    extractApiError(error, 'The pricelist update did not finish. Check Saved Price Lists before retrying.');
  }
}

export async function getRetailPriceListOriginalDownload(versionId) {
  try {
    const { data } = await apiClient.get(`/catalog/prices/versions/${encodeURIComponent(versionId)}/download`);
    return data;
  } catch (error) {
    extractApiError(error, 'Unable to download the original workbook for this revision.');
  }
}

export async function getAnalyticsRefreshRuns(limitCount = 10) {
  try {
    const { data } = await apiClient.get('/analytics/refresh-runs', {
      params: { limit: limitCount },
    });
    return data.refreshRuns ?? [];
  } catch (error) {
    extractApiError(error, 'Failed to load analytics refresh runs.');
  }
}
