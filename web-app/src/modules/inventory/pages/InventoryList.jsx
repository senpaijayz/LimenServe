import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, Link } from 'react-router';
import { motion as Motion } from 'framer-motion';
import { Search, Plus, Grid, List, Package, AlertTriangle, Camera, ChevronLeft, ChevronRight, ChevronUp, ChevronDown, ClipboardList, Edit2, Crosshair, Box, FileSpreadsheet } from 'lucide-react';
import Button from '../../../components/ui/Button';
import Card from '../../../components/ui/Card';
import { StockBadge } from '../../../components/ui/Badge';
import Dropdown from '../../../components/ui/Dropdown';
import Modal from '../../../components/ui/Modal';
import ProductCard from '../components/ProductCard';
import { formatCurrency, formatNumber } from '../../../utils/formatters';
import { useToast } from '../../../components/ui/Toast';
import CameraScannerModal from '../../../components/ui/CameraScannerModal';
import { useAuth } from '../../../context/useAuth';
import ProductLabelPreviewModal from '../components/ProductLabelPreviewModal';
import {
    getProductStockHistory,
    getRetailPriceListVersionItems,
    getRetailPriceListVersions,
    updateCatalogProduct,
} from '../../../services/catalogApi';
import useProductCatalog from '../../../hooks/useProductCatalog';
import useBarcodeScanner from '../../../hooks/useBarcodeScanner';
import useDataStore from '../../../store/useDataStore';
import { findProductByIdentifier, getBarcodeLookupCandidates, getPartNumberSearchSuggestions, getProductPartNumber } from '../../../utils/barcode';
import { validateScan } from '../../../utils/scannerPolicy';
import { isShelfObject, normalizeAisle } from '../../locator3d/data/locatorScene';
import { assignProductLocation, removeProductLocation, loadStoreLayout } from '../../locator3d/services/locator3DApi';
import { buildLocator3DUrl } from '../../locator3d/utils/locatorNavigation';
import useInventorySummary from '../hooks/useInventorySummary';

const PAGE_SIZE = 12;
const inventorySearchId = 'inventory-part-search';
const canCaptureInventoryScan = (event) => {
    const target = event.target instanceof Element ? event.target : document.activeElement;
    return target?.id === inventorySearchId || !target?.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="textbox"], [role="dialog"]');
};
const INVENTORY_CATEGORY_OPTIONS = [
    'Brakes & Suspension',
    'Electrical & Lighting',
    'Filters & Fluids',
    'Engine & Ignition',
    'Cooling & A/C',
    'Transmission & Drivetrain',
    'Body & Exterior',
    'Interior & Trim',
    'Hardware & Fasteners',
    'Tools & Consumables',
    'General Parts & Accessories',
].map((category) => ({ value: category, label: category }));

function getReadableClassification(product = {}) {
    const category = product.category || 'General Parts & Accessories';
    const strategy = product.classification?.strategy;
    const confidence = product.classification?.confidence;

    if (strategy === 'fallback') {
        return `${category} (default category)`;
    }

    if (confidence) {
        return `${category} (${confidence} confidence)`;
    }

    return category;
}

function formatCatalogProduct(product) {
    return {
        id: product.id,
        catalogEntryId: product.catalogEntryId || product.id,
        sku: product.sku,
        name: product.name,
        model: product.model,
        category: product.category,
        sourceCategory: product.sourceCategory ?? null,
        classification: product.classification ?? null,
        price: Number(product.price ?? 0),
        priceListPrice: product.priceListPrice == null ? null : Number(product.priceListPrice),
        priceDifference: product.priceDifference == null ? null : Number(product.priceDifference),
        priceListYear: product.priceListYear ?? null,
        priceListListed: product.priceListListed !== false,
        stock: Number(product.stock ?? 0),
        quantity: Number(product.stock ?? 0),
        status: product.status ?? 'in_stock',
        uom: product.uom ?? 'PC',
        brand: product.brand ?? 'Mitsubishi',
        cost: Math.round(Number(product.price ?? 0) * 0.55),
        location: product.location ?? { floor: '-', section: '-', shelf: '-' },
    };
}

function normalizeLocationForDisplay(rawLocation) {
    const location = rawLocation && typeof rawLocation === 'object' ? rawLocation : {};
    const aisle = location.aisle
        ? String(location.aisle).replace(/^aisle\s+/i, '').toUpperCase()
        : '';
    const shelfNumber = location.shelfNumber ?? location.shelf_number ?? location.shelf;
    const level = location.layerNumber ?? location.level;
    const bin = location.bin || location.binNumber || location.bin_number || location.binLabel || location.slot;

    if (location.label) {
        return location.label;
    }

    if (aisle || shelfNumber || bin) {
        return [
            aisle ? `Aisle ${aisle}` : null,
            shelfNumber ? `Shelf ${shelfNumber}` : null,
            level ? `Layer ${level}` : null,
            bin ? `Bin ${bin}` : null,
        ].filter(Boolean).join(' • ');
    }

    const legacy = [
        location.floor ? `F${location.floor}` : null,
        location.section ? `${location.section}` : null,
        location.shelf ? `Shelf ${location.shelf}` : null,
    ].filter(Boolean).join('-');

    return legacy || 'Unassigned';
}

const inputClassName = 'w-full rounded-xl border border-primary-200 bg-white px-4 py-3 text-sm text-primary-950 shadow-sm outline-none transition focus:border-accent-blue focus:ring-2 focus:ring-accent-blue/15';
const buildShelfOptions = (objects = []) => objects
    .filter(isShelfObject)
    .map((object) => ({
        aisle: normalizeAisle(object.aisle),
        binCount: Number(object.binCount || 1),
        layerCount: Number(object.layerCount || (object.type === 'shelf-4-layer' ? 4 : 2)),
        floor: Number(object.floor || 1),
        id: object.id,
        label: `${object.name} / Floor ${object.floor || 1} / Aisle ${normalizeAisle(object.aisle)} Shelf ${object.shelfNumber}`,
        shelfNumber: Number(object.shelfNumber || 1),
    }));

function getShelfOptionByLocation(location = {}, stockroomShelfOptions = []) {
    const shelfObjectId = location.shelfObjectId || location.shelf_object_id;

    return stockroomShelfOptions.find((option) => option.id === shelfObjectId)
        ?? stockroomShelfOptions.find((option) => (
            option.aisle === normalizeAisle(location.aisle)
            && option.shelfNumber === Number(location.shelfNumber ?? location.shelf_number ?? location.shelf)
        ))
        ?? null;
}

function extractLocationFormValues(product = {}) {
    const location = product.location && typeof product.location === 'object' ? product.location : {};
    const shelfOption = getShelfOptionByLocation(location);
    const aisle = location.aisle
        ? String(location.aisle).replace(/^aisle\s+/i, '').toUpperCase()
        : '';

    return {
        locationAisle: aisle,
        locationShelfObjectId: shelfOption?.id || location.shelfObjectId || location.shelf_object_id || '',
        locationShelfNumber: String(location.shelfNumber ?? location.shelf_number ?? location.shelf ?? ''),
        locationLevel: String(location.layerNumber ?? location.level ?? ''),
        locationBin: String(location.bin ?? location.binNumber ?? location.bin_number ?? location.binLabel ?? location.slot ?? ''),
    };
}

function buildEditProductForm(product = {}) {
    const stock = Number(product.quantity ?? product.stock ?? 0);

    return {
        sku: product.sku || '',
        name: product.name || '',
        model: product.model || '',
        category: product.category || 'General Parts & Accessories',
        sourceCategory: product.sourceCategory || '',
        brand: product.brand || 'Mitsubishi',
        uom: product.uom || 'PC',
        stock: String(Number.isFinite(stock) ? stock : 0),
        price: String(product.price ?? 0),
        ...extractLocationFormValues(product),
    };
}

function getStockStatusLabel(stock) {
    const quantity = Number(stock ?? 0);

    if (quantity <= 0) {
        return 'Out of Stock';
    }

    if (quantity <= 5) {
        return 'Low Stock';
    }

    return 'In Stock';
}

function EditProductModal({ isOpen, product, isSaving, onClose, onSave, stockroomShelfOptions }) {
    if (!product) {
        return null;
    }

    return (
        <EditProductModalContent
            key={product.id}
            stockroomShelfOptions={stockroomShelfOptions}
            isOpen={isOpen}
            product={product}
            isSaving={isSaving}
            onClose={onClose}
            onSave={onSave}
        />
    );
}

function EditProductModalContent({ isOpen, product, isSaving, onClose, onSave, stockroomShelfOptions = [] }) {
    const [form, setForm] = useState(() => buildEditProductForm(product));
    const selectedShelf = stockroomShelfOptions.find((option) => option.id === form.locationShelfObjectId) ?? null;
    const binOptions = Array.from({ length: selectedShelf?.binCount || 0 }, (_, index) => String(index + 1));
    const stockStatusLabel = getStockStatusLabel(form.stock);

    const updateForm = (field, value) => {
        setForm((current) => ({ ...current, [field]: value }));
    };

    const handleShelfChange = (value) => {
        const shelf = stockroomShelfOptions.find((option) => option.id === value);

        setForm((current) => ({
            ...current,
            locationAisle: shelf?.aisle || '',
            locationBin: shelf ? '1' : '',
            locationLevel: shelf ? '1' : '',
            locationShelfNumber: shelf ? String(shelf.shelfNumber) : '',
            locationShelfObjectId: value,
        }));
    };

    const handleSubmit = (event) => {
        event.preventDefault();
        onSave(form);
    };

    return (
        <Modal
            isOpen={isOpen}
            onClose={onClose}
            title="Edit Inventory Details"
            size="xl"
            footer={(
                <>
                    <Button variant="secondary" onClick={onClose} disabled={isSaving}>Cancel</Button>
                    <Button variant="primary" type="submit" form="inventory-product-edit-form" isLoading={isSaving} leftIcon={<Edit2 className="h-4 w-4" />}>
                        Save Details
                    </Button>
                </>
            )}
        >
            <form id="inventory-product-edit-form" onSubmit={handleSubmit} className="space-y-5">
                <div className="rounded-2xl border border-primary-200 bg-primary-50 px-4 py-3">
                    <p className="text-xs font-bold uppercase tracking-[0.18em] text-primary-500">Current classification</p>
                    <p className="mt-1 text-sm font-semibold text-primary-950">{getReadableClassification(product)}</p>
                    <p className="mt-1 text-xs text-primary-500">Change the category below to replace internal fallback labels with a clear inventory category.</p>
                </div>

                <div className="grid gap-4 md:grid-cols-2">
                    <label className="block">
                        <span className="text-xs font-bold uppercase tracking-[0.16em] text-primary-500">Part number</span>
                        <input className={`${inputClassName} mt-2`} value={form.sku} onChange={(event) => updateForm('sku', event.target.value)} required />
                    </label>
                    <label className="block">
                        <span className="text-xs font-bold uppercase tracking-[0.16em] text-primary-500">Retail price</span>
                        <input className={`${inputClassName} mt-2`} type="number" min="0" step="0.01" value={form.price} onChange={(event) => updateForm('price', event.target.value)} required />
                    </label>
                    <label className="block md:col-span-2">
                        <span className="text-xs font-bold uppercase tracking-[0.16em] text-primary-500">Product name</span>
                        <input className={`${inputClassName} mt-2`} value={form.name} onChange={(event) => updateForm('name', event.target.value)} required />
                    </label>
                    <label className="block">
                        <span className="text-xs font-bold uppercase tracking-[0.16em] text-primary-500">Category</span>
                        <select className={`${inputClassName} mt-2`} value={form.category} onChange={(event) => updateForm('category', event.target.value)} required>
                            {INVENTORY_CATEGORY_OPTIONS.map((option) => (
                                <option key={option.value} value={option.value}>{option.label}</option>
                            ))}
                        </select>
                    </label>
                    <label className="block">
                        <span className="text-xs font-bold uppercase tracking-[0.16em] text-primary-500">Stock available</span>
                        <input
                            className={`${inputClassName} mt-2`}
                            type="number"
                            min="0"
                            step="1"
                            value={form.stock}
                            onChange={(event) => updateForm('stock', event.target.value)}
                            required
                        />
                        <span className="mt-2 inline-flex rounded-full border border-primary-200 bg-primary-50 px-3 py-1 text-xs font-bold text-primary-700">
                            Status: {stockStatusLabel}
                        </span>
                    </label>
                    <label className="block">
                        <span className="text-xs font-bold uppercase tracking-[0.16em] text-primary-500">Vehicle model</span>
                        <input className={`${inputClassName} mt-2`} value={form.model} onChange={(event) => updateForm('model', event.target.value)} placeholder="Example: MONTERO CR45" />
                    </label>
                    <label className="block">
                        <span className="text-xs font-bold uppercase tracking-[0.16em] text-primary-500">Source category</span>
                        <input className={`${inputClassName} mt-2`} value={form.sourceCategory} onChange={(event) => updateForm('sourceCategory', event.target.value)} placeholder="Original pricelist/category label" />
                    </label>
                    <label className="block">
                        <span className="text-xs font-bold uppercase tracking-[0.16em] text-primary-500">Brand</span>
                        <input className={`${inputClassName} mt-2`} value={form.brand} onChange={(event) => updateForm('brand', event.target.value)} />
                    </label>
                    <label className="block">
                        <span className="text-xs font-bold uppercase tracking-[0.16em] text-primary-500">Unit</span>
                        <input className={`${inputClassName} mt-2`} value={form.uom} onChange={(event) => updateForm('uom', event.target.value)} placeholder="PC" />
                    </label>
                </div>

                <div className="rounded-2xl border border-primary-200 bg-white p-4">
                    <div className="mb-4 flex items-center gap-2">
                        <Crosshair className="h-4 w-4 text-accent-blue" />
                        <p className="text-xs font-bold uppercase tracking-[0.16em] text-primary-500">Stockroom location</p>
                    </div>
                    <div className="grid gap-4 md:grid-cols-[minmax(0,1fr)_180px]">
                        <label className="block">
                            <span className="text-xs font-bold uppercase tracking-[0.16em] text-primary-500">Shelf object</span>
                            <select
                                className={`${inputClassName} mt-2`}
                                value={form.locationShelfObjectId}
                                onChange={(event) => handleShelfChange(event.target.value)}
                            >
                                <option value="">Unassigned</option>
                                {stockroomShelfOptions.map((option) => (
                                    <option key={option.id} value={option.id}>{option.label}</option>
                                ))}
                            </select>
                        </label>
                        <label className="block">
                            <span className="text-xs font-bold uppercase tracking-[0.16em] text-primary-500">Layer (1 is the bottom)</span>
                            <select className={`${inputClassName} mt-2 mb-3`} disabled={!selectedShelf} value={form.locationLevel || ''} onChange={(event) => updateForm('locationLevel', event.target.value)}>
                                <option value="">Choose layer</option>
                                {Array.from({ length: selectedShelf?.layerCount || 0 }, (_, i) => <option key={i + 1} value={i + 1}>Layer {i + 1}</option>)}
                            </select>
                            <span className="text-xs font-bold uppercase tracking-[0.16em] text-primary-500">Bin</span>
                            <select
                                className={`${inputClassName} mt-2`}
                                disabled={!selectedShelf}
                                value={selectedShelf ? form.locationBin || '1' : ''}
                                onChange={(event) => updateForm('locationBin', event.target.value)}
                            >
                                {!selectedShelf && <option value="">Select shelf first</option>}
                                {binOptions.map((bin) => (
                                    <option key={bin} value={bin}>Bin {bin}</option>
                                ))}
                            </select>
                        </label>
                        {selectedShelf && (
                            <div className="md:col-span-2 rounded-xl border border-accent-blue/15 bg-accent-blue/5 px-4 py-3 text-sm font-semibold text-primary-700">
                                Floor {selectedShelf.floor} / Aisle {selectedShelf.aisle} / Shelf {selectedShelf.shelfNumber} / {selectedShelf.binCount} bins available
                            </div>
                        )}
                    </div>
                </div>
            </form>
        </Modal>
    );
}

const InventoryList = () => {
    const navigate = useNavigate();
    const { success, error: showError } = useToast();
    const { isAdmin, user } = useAuth();
    const findProduct = useDataStore((state) => state.findProduct);
    const { summary: catalogSummary, loading: summaryLoading, error: summaryError, refresh: refreshInventoryMeta } = useInventorySummary(user?.id ? `${user.id}:${user.role || ''}` : null);
    const [priceListError, setPriceListError] = useState('');
    const [searchQuery, setSearchQuery] = useState('');
    const partLookup = useRef({ sequence: 0, timer: null });
    const [selectedCategory, setSelectedCategory] = useState('all');
    const [selectedStockFilter, setSelectedStockFilter] = useState('all');
    const [selectedSortBy, setSelectedSortBy] = useState('stock-desc');
    const [viewMode, setViewMode] = useState('grid');
    const [showFilters, setShowFilters] = useState(false);
    const [showCameraScanner, setShowCameraScanner] = useState(false);
    const [currentPage, setCurrentPage] = useState(1);
    const [refreshKey, setRefreshKey] = useState(0);
    const [productOverrides, setProductOverrides] = useState({});
    const [selectedPreviewProduct, setSelectedPreviewProduct] = useState(null);
    const [previewStockHistory, setPreviewStockHistory] = useState([]);
    const [previewHistoryLoading, setPreviewHistoryLoading] = useState(false);
    const [editingProduct, setEditingProduct] = useState(null);
    const [publishedStockroom, setPublishedStockroom] = useState(null);
    const [stockroomLocationStatus, setStockroomLocationStatus] = useState('Loading location…');
    const stockroomShelfOptions = useMemo(() => buildShelfOptions(publishedStockroom?.layoutData?.objects), [publishedStockroom]);
    const [savingProductDetails, setSavingProductDetails] = useState(false);
    const [sortConfig, setSortConfig] = useState({ key: null, dir: null });
    const [priceListVersions, setPriceListVersions] = useState([]);
    const [selectedPriceListVersionId, setSelectedPriceListVersionId] = useState('');
    const [selectedVersionPrices, setSelectedVersionPrices] = useState({});
    const {
        products,
        categories: catalogCategories,
        pagination,
        loading,
        error: catalogError,
    } = useProductCatalog({
        page: currentPage,
        pageSize: PAGE_SIZE,
        searchQuery,
        selectedCategory,
        sortBy: selectedSortBy,
        stockFilter: selectedStockFilter,
        refreshKey,
    });

    useEffect(() => {
        if (!isAdmin) {
            return undefined;
        }

        let active = true;
        void getRetailPriceListVersions()
            .then((versions) => {
                if (!active) return;
                setPriceListVersions(versions ?? []);
                setPriceListError('');
                const activeVersion = (versions ?? []).find((version) => version.isActive);
                setSelectedPriceListVersionId((current) => current || activeVersion?.id || versions?.[0]?.id || '');
            })
            .catch((loadError) => {
                if (active) {
                    setPriceListError(loadError.message || 'Unable to load price list versions.');
                }
            });

        return () => {
            active = false;
        };
    }, [isAdmin, refreshKey]);

    useEffect(() => {
        let active = true;
        const refresh = () => loadStoreLayout('', { publishedOnly: true }).then((layout) => {
            if (active) { setPublishedStockroom(layout); setStockroomLocationStatus(''); }
        }).catch(() => { if (active) { setPublishedStockroom(null); setStockroomLocationStatus('Location unavailable'); } });
        void refresh();
        window.addEventListener('focus', refresh);
        return () => { active = false; window.removeEventListener('focus', refresh); };
    }, [refreshKey]);

    const visibleProducts = useMemo(() => (
        products.map((product) => ({ ...(productOverrides[product.id] ?? formatCatalogProduct(product)), location: publishedStockroom ? (publishedStockroom.locations?.find((item) => item.productId === product.id) || {}) : { label: stockroomLocationStatus || 'Unassigned' } }))
    ), [productOverrides, products, publishedStockroom, stockroomLocationStatus]);

    const visibleProductSkus = useMemo(() => visibleProducts.map((product) => product.sku).filter(Boolean), [visibleProducts]);
    const visibleProductSkuKey = visibleProductSkus.join('|');

    useEffect(() => {
        const requestedSkus = visibleProductSkuKey.split('|').filter(Boolean);
        if (!isAdmin || !selectedPriceListVersionId || requestedSkus.length === 0) {
            setSelectedVersionPrices({});
            return undefined;
        }

        let active = true;
        void getRetailPriceListVersionItems(selectedPriceListVersionId, { skus: requestedSkus })
            .then((items) => {
                if (!active) return;
                setSelectedVersionPrices(Object.fromEntries((items ?? []).map((item) => [item.sku, Number(item.price ?? 0)])));
            })
            .catch(() => {
                if (active) setSelectedVersionPrices({});
            });

        return () => {
            active = false;
        };
    }, [isAdmin, selectedPriceListVersionId, visibleProductSkuKey]);

    const pricedProducts = useMemo(() => visibleProducts.map((product) => {
        if (!selectedPriceListVersionId) return product;
        const hasSelectedPrice = Object.prototype.hasOwnProperty.call(selectedVersionPrices, product.sku);
        const selectedPrice = hasSelectedPrice ? selectedVersionPrices[product.sku] : null;
        return {
            ...product,
            priceListPrice: selectedPrice,
            priceDifference: selectedPrice == null ? null : Number((selectedPrice - product.price).toFixed(2)),
            priceListYear: priceListVersions.find((version) => version.id === selectedPriceListVersionId)?.versionYear ?? null,
            priceListListed: hasSelectedPrice,
        };
    }), [priceListVersions, selectedPriceListVersionId, selectedVersionPrices, visibleProducts]);

    const categories = useMemo(() => (
        catalogCategories.map((category) => ({
            value: category.value,
            label: category.label,
        }))
    ), [catalogCategories]);

    const stockFilters = useMemo(() => {
        return [
            { value: 'all', label: 'All Items' },
            { value: 'available', label: 'Available Stock' },
            { value: 'high', label: 'Strong Stock' },
            { value: 'medium', label: 'Standard Stock' },
            { value: 'low', label: 'Low Stock' },
            { value: 'out', label: 'No Stock' },
        ];
    }, []);

    const inventorySortOptions = useMemo(() => ([
        { value: 'stock-desc', label: 'Stock: High to Low' },
        { value: 'price-asc', label: 'Price: Low to High' },
        { value: 'price-desc', label: 'Price: High to Low' },
        { value: 'stock-asc', label: 'Stock: Low to High' },
        { value: 'name-asc', label: 'Name: A to Z' },
        { value: 'name-desc', label: 'Name: Z to A' },
    ]), []);

    const filteredProducts = pricedProducts;

    const sortedProducts = useMemo(() => {
        if (!sortConfig.key || !sortConfig.dir) return filteredProducts;
        return [...filteredProducts].sort((a, b) => {
            let aVal = a[sortConfig.key];
            let bVal = b[sortConfig.key];
            if (sortConfig.key === 'price' || sortConfig.key === 'quantity' || sortConfig.key === 'priceListPrice' || sortConfig.key === 'priceDifference') {
                aVal = Number(aVal ?? 0);
                bVal = Number(bVal ?? 0);
                return sortConfig.dir === 'asc' ? aVal - bVal : bVal - aVal;
            }
            aVal = String(aVal ?? '').toLowerCase();
            bVal = String(bVal ?? '').toLowerCase();
            if (aVal < bVal) return sortConfig.dir === 'asc' ? -1 : 1;
            if (aVal > bVal) return sortConfig.dir === 'asc' ? 1 : -1;
            return 0;
        });
    }, [filteredProducts, sortConfig]);
    const partNumberSuggestions = useMemo(() => getPartNumberSearchSuggestions(visibleProducts, searchQuery, 5), [searchQuery, visibleProducts]);

    const handleSort = useCallback((key) => {
        setSortConfig((current) => {
            if (current.key !== key) return { key, dir: 'asc' };
            if (current.dir === 'asc') return { key, dir: 'desc' };
            return { key: null, dir: null };
        });
    }, []);

    const totalProducts = catalogSummary ? formatNumber(catalogSummary.totalProducts) : '—';
    const inStockProducts = catalogSummary ? formatNumber(catalogSummary.inStockProducts) : '—';
    const totalValue = catalogSummary ? formatCurrency(catalogSummary.inventoryValue) : '—';
    const summaryTime = catalogSummary ? new Intl.DateTimeFormat('en-PH', { timeZone: 'Asia/Manila', dateStyle: 'medium', timeStyle: 'short' }).format(new Date(catalogSummary.fetchedAt)) : '';
    const canGoPrev = (pagination.page ?? currentPage) > 1;
    const canGoNext = (pagination.page ?? currentPage) < (pagination.totalPages ?? 1);
    const rangeStart = pagination.totalCount === 0 ? 0 : (((pagination.page ?? currentPage) - 1) * (pagination.pageSize ?? PAGE_SIZE)) + 1;
    const rangeEnd = pagination.totalCount === 0 ? 0 : Math.min((pagination.page ?? currentPage) * (pagination.pageSize ?? PAGE_SIZE), pagination.totalCount ?? 0);

    const openPreview = useCallback((product) => {
        if (!product) {
            return;
        }

        const normalizedProduct = { ...(productOverrides[product.id] ?? formatCatalogProduct(product)), location: publishedStockroom?.locations?.find((item) => item.productId === product.id) || { label: stockroomLocationStatus || 'Unassigned' } };
        setSelectedPreviewProduct(normalizedProduct);
        setPreviewStockHistory([]);
        setPreviewHistoryLoading(true);

        void (async () => {
            try {
                setPreviewStockHistory(await getProductStockHistory(normalizedProduct.id, 30));
            } catch (historyError) {
                showError(historyError.message || 'Unable to load stock movement history.');
            } finally {
                setPreviewHistoryLoading(false);
            }
        })();
    }, [productOverrides, publishedStockroom, showError, stockroomLocationStatus]);

    const cancelPartLookup = useCallback(() => {
        window.clearTimeout(partLookup.current.timer);
        partLookup.current.sequence += 1;
    }, []);
    useEffect(() => cancelPartLookup, [cancelPartLookup]);

    const handleSearchQueryChange = useCallback((value) => {
        cancelPartLookup();
        setSearchQuery(value);
        setCurrentPage(1);
    }, [cancelPartLookup]);

    const handleCategoryChange = useCallback((value) => {
        setSelectedCategory(value);
        setCurrentPage(1);
    }, []);

    const handleStockFilterChange = useCallback((value) => {
        setSelectedStockFilter(value);
        setCurrentPage(1);
    }, []);

    const handleSortByChange = useCallback((value) => {
        setSelectedSortBy(value);
        setSortConfig({ key: null, dir: null });
        setCurrentPage(1);
    }, []);

    const openEditProduct = useCallback(async (product) => {
        setPublishedStockroom(null);
        const normalized = productOverrides[product.id] ?? formatCatalogProduct(product);
        // Fetch the current published revision before opening the assignment form.
        try {
            const layout = await loadStoreLayout('', { publishedOnly: true });
            setPublishedStockroom(layout);
            setEditingProduct({ ...normalized, location: layout?.locations?.find((item) => item.productId === product.id) || {} });
        } catch {
            // Product editing still works; no guessed/default shelves are offered.
            setEditingProduct(normalized);
        }
    }, [productOverrides]);

    const handleLocateIn3D = useCallback((product) => {
        if (!product) {
            return;
        }

        const normalizedProduct = { ...(productOverrides[product.id] ?? formatCatalogProduct(product)), location: publishedStockroom?.locations?.find((item) => item.productId === product.id) || {} };

        setSelectedPreviewProduct(null);
        navigate(buildLocator3DUrl(normalizedProduct), {
            state: {
                product: normalizedProduct,
                productId: normalizedProduct.id,
            },
        });
    }, [navigate, productOverrides, publishedStockroom]);

    const handleSaveProductDetails = async (form) => {
        if (!editingProduct?.id) {
            return;
        }

        setSavingProductDetails(true);
        let detailsSaved = false;
        try {
            const productForm = { ...form };
            const { locationBin, locationShelfObjectId, locationLevel } = productForm;
            delete productForm.locationAisle;
            delete productForm.locationShelfNumber;
            delete productForm.locationLevel;
            delete productForm.locationBin;
            delete productForm.locationShelfObjectId;
            const hasLocationInput = Boolean(String(locationShelfObjectId || '').trim());
            const selectedShelf = stockroomShelfOptions.find((option) => option.id === locationShelfObjectId);

            if (hasLocationInput && !selectedShelf) {
                throw new Error('Choose an available shelf before saving a stockroom location.');
            }

            if (selectedShelf && (!Number.isInteger(Number(locationLevel)) || Number(locationLevel) < 1 || Number(locationLevel) > selectedShelf.layerCount)) throw new Error('Choose a valid shelf layer.');
            const shouldRemoveLocation = !selectedShelf && Boolean(editingProduct.location?.shelfObjectId);
            if (shouldRemoveLocation && !window.confirm('Remove this product’s saved stockroom location? Its stock quantity will not change.')) return;
            const updatedProduct = await updateCatalogProduct(editingProduct.id, {
                ...productForm,
                price: Number(productForm.price ?? 0),
                stock: Number(productForm.stock ?? 0),
            });
            detailsSaved = true;
            let updatedLocation = editingProduct.location;

            if (selectedShelf) {
                const savedLocation = await assignProductLocation({
                    aisle: selectedShelf.aisle,
                    binNumber: Number(locationBin || 1),
                    layerNumber: Number(locationLevel),
                    floor: selectedShelf.floor,
                    productId: editingProduct.id,
                    productName: productForm.name || editingProduct.name,
                    shelfNumber: selectedShelf.shelfNumber,
                    shelfObjectId: selectedShelf.id,
                    sku: productForm.sku || editingProduct.sku,
                }, { layoutId: publishedStockroom?.id, expectedRevision: publishedStockroom?.revision });
                setPublishedStockroom((layout) => ({ ...layout, revision: savedLocation.layoutRevision, locations: [...(layout?.locations || []).filter((item) => item.productId !== editingProduct.id), savedLocation] }));
                updatedLocation = {
                    ...savedLocation,
                    aisle: savedLocation?.aisle ?? selectedShelf.aisle,
                    bin: String(savedLocation?.binNumber ?? locationBin ?? 1),
                    binNumber: savedLocation?.binNumber ?? Number(locationBin || 1),
                    floor: savedLocation?.floor ?? selectedShelf.floor,
                    shelfNumber: savedLocation?.shelfNumber ?? selectedShelf.shelfNumber,
                    shelfObjectId: savedLocation?.shelfObjectId ?? selectedShelf.id,
                };
            }

            if (shouldRemoveLocation) {
                const layout = await removeProductLocation(editingProduct.id, { layoutId: publishedStockroom?.id, expectedRevision: publishedStockroom?.revision });
                setPublishedStockroom(layout);
                updatedLocation = {};
            }
            const normalizedProduct = {
                ...editingProduct,
                ...formatCatalogProduct({
                    ...updatedProduct,
                    stock: updatedProduct?.stock ?? productForm.stock ?? 0,
                    location: updatedLocation,
                }),
            };

            setProductOverrides((current) => ({
                ...current,
                [editingProduct.id]: normalizedProduct,
            }));
            setSelectedPreviewProduct((current) => (current?.id === editingProduct.id ? normalizedProduct : current));
            setEditingProduct(null);
            setRefreshKey((value) => value + 1);
            void refreshInventoryMeta().catch(() => {});
            success('Inventory details updated successfully.');
        } catch (saveError) {
            showError(detailsSaved ? `Product details were saved, but the location was not confirmed. ${saveError.message || 'Reload the stockroom and try assigning the location again.'}` : (saveError.message || 'Unable to update inventory details.'));
        } finally {
            setSavingProductDetails(false);
        }
    };
    const lookupInventoryPart = async (identifier, { preview = false, reportMissing = false } = {}) => {
        const trimmedIdentifier = String(identifier || '').trim();
        if (!trimmedIdentifier) return;
        cancelPartLookup();
        const sequence = partLookup.current.sequence;
        try {
            // The shared POS/receiving lookup checks the full label before its legacy aliases.
            const product = preview && findProductByIdentifier(visibleProducts, trimmedIdentifier)
                || await findProduct(trimmedIdentifier, { throwOnError: true });
            if (sequence !== partLookup.current.sequence) return;
            if (product) {
                handleSearchQueryChange(product.sku || getProductPartNumber(product) || trimmedIdentifier);
                if (preview) openPreview(product);
            } else if (reportMissing) {
                showError(`No inventory item matched ${trimmedIdentifier}.`);
            }
        } catch {
            if (sequence === partLookup.current.sequence && reportMissing) showError('Unable to look up the part. Check your connection and try again.');
        }
    };

    const handleInventorySearchInput = (value) => {
        handleSearchQueryChange(value);
        const barcode = validateScan(value);
        // Also support pasted labels or scanners without an Enter suffix. Don't
        // run an exact lookup for ordinary part names or normal typed searches.
        if (barcode && (getBarcodeLookupCandidates(barcode).length > 1 || /^\*.+\*$/.test(value.trim()))) {
            partLookup.current.timer = window.setTimeout(() => void lookupInventoryPart(barcode), 180);
        }
    };

    useBarcodeScanner((barcode) => {
        handleSearchQueryChange(barcode);
        return lookupInventoryPart(barcode, { reportMissing: true });
    }, { enabled: !showCameraScanner && !selectedPreviewProduct && !editingProduct, capture: true, shouldCapture: canCaptureInventoryScan });

    return (
        <div className="space-y-6">
            {/* Page Header */}
            <div className="flex flex-wrap items-start justify-between gap-4">
                <div>
                    <h1 className="text-2xl font-bold font-display text-primary-950 tracking-tight">Inventory</h1>
                    <p className="text-sm text-primary-500 mt-0.5">Manage stock levels and product inventory</p>
                </div>
                <div className="flex flex-wrap gap-2">
                <Link
                    to="/inventory/logs"
                    className="flex-shrink-0 inline-flex items-center gap-2 rounded-xl border border-primary-200 bg-white px-4 py-2.5 text-sm font-semibold text-primary-700 shadow-sm hover:border-accent-blue hover:text-accent-blue transition-colors"
                >
                    <ClipboardList className="w-4 h-4" />
                    View Logs
                </Link>
                <Button variant="secondary" isLoading={summaryLoading} onClick={() => { void refreshInventoryMeta().catch(() => {}); }}>Refresh totals</Button>
                </div>
            </div>

            {/* KPI Stats Row */}
            <div aria-busy={summaryLoading} className="grid grid-cols-2 gap-2 sm:grid-cols-3 sm:gap-4 [&>div]:p-3 [&>div]:gap-2 [&>div:last-child]:col-span-2 sm:[&>div:last-child]:col-span-1 [&>div>div:first-child]:hidden sm:[&>div>div:first-child]:flex">
                <div className="bg-white border border-primary-200 border-l-4 border-l-accent-info rounded-2xl p-5 shadow-sm flex items-center gap-4">
                    <div className="flex-shrink-0 w-12 h-12 rounded-xl bg-accent-info/10 flex items-center justify-center">
                        <Package className="w-6 h-6 text-accent-info" />
                    </div>
                    <div className="min-w-0">
                        <p className="text-xs font-bold uppercase tracking-[0.16em] text-primary-500 mb-0.5">Active Products</p>
                        <p className="break-words text-lg font-bold font-display text-primary-950 leading-tight sm:text-2xl">{totalProducts}</p>
                    </div>
                </div>

                <div className="bg-white border border-primary-200 border-l-4 border-l-accent-success rounded-2xl p-5 shadow-sm flex items-center gap-4">
                    <div className="flex-shrink-0 w-12 h-12 rounded-xl bg-accent-success/10 flex items-center justify-center">
                        <Package className="w-6 h-6 text-accent-success" />
                    </div>
                    <div className="min-w-0">
                        <p className="text-xs font-bold uppercase tracking-[0.16em] text-primary-500 mb-0.5">In Stock</p>
                        <p className="text-2xl font-bold font-display text-primary-950 leading-none">{inStockProducts}</p>
                    </div>
                </div>

                <div className="bg-white border border-primary-200 border-l-4 border-l-accent-success rounded-2xl p-5 shadow-sm flex items-center gap-4">
                    <div className="flex-shrink-0 w-12 h-12 rounded-xl bg-accent-success/10 flex items-center justify-center">
                        <Package className="w-6 h-6 text-accent-success" />
                    </div>
                    <div className="min-w-0">
                        <p className="text-xs font-bold uppercase tracking-[0.16em] text-primary-500 mb-0.5">Stock Retail Value</p>
                        <p className="break-words text-lg font-bold font-display text-primary-950 leading-tight sm:text-2xl">{totalValue}</p>
                    </div>
                </div>
            </div>

            <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0 flex-1">
                    <p className="text-xs text-primary-700">Totals cover all active products, not just your search. Stock value uses current retail prices, not purchase cost.</p>
                    <p role={summaryError && !summaryLoading ? 'alert' : 'status'} className={`mt-1 text-xs ${summaryError && !summaryLoading ? 'text-red-700' : 'text-primary-600'}`}>
                        {summaryLoading ? 'Loading inventory totals…' : summaryError || `Checked ${summaryTime} (Philippine time). For recent changes, wait ${catalogSummary.cacheMaxAgeSeconds} seconds and refresh.`}
                    </p>
                </div>
            </div>
            {isAdmin && priceListError && <div role="alert" className="flex flex-wrap items-center gap-2 rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-800"><span>{priceListError}</span><Button variant="secondary" size="sm" onClick={() => setRefreshKey((value) => value + 1)}>Retry price lists</Button></div>}

            {/* Toolbar */}

            <div className="flex flex-wrap gap-2 items-center">
                {/* Search + Camera */}
                <div className="relative flex w-full min-w-0 gap-2 sm:w-auto sm:flex-1 sm:max-w-xs">
                    <div className="relative flex-1">
                        <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-primary-400" />
                        <input
                            id={inventorySearchId}
                            type="text"
                            aria-label="Search inventory parts"
                            placeholder="Search part number, product, or scan barcode..."
                            value={searchQuery}
                            onChange={(event) => handleInventorySearchInput(event.target.value)}
                            onKeyDown={(event) => {
                                if (event.key === 'Enter' && !event.defaultPrevented && !event.nativeEvent.isComposing) {
                                    event.preventDefault();
                                    void lookupInventoryPart(searchQuery, { preview: true, reportMissing: true });
                                }
                            }}
                            className="w-full pl-10 pr-4 py-2.5 bg-white border border-primary-200 rounded-xl text-primary-950 placeholder-primary-400 focus:outline-none focus:border-accent-blue focus:ring-2 focus:ring-accent-blue/10 shadow-sm text-sm"
                        />
                        {searchQuery.trim() && partNumberSuggestions.length > 0 && (
                            <div className="absolute z-20 mt-2 max-h-48 w-full overflow-y-auto rounded-xl border border-primary-200 bg-white py-1 shadow-lg">
                                {partNumberSuggestions.map((product) => (
                                    <button
                                        key={product.catalogEntryId || product.id}
                                        type="button"
                                        onClick={() => {
                                            const partNumber = getProductPartNumber(product);
                                            handleSearchQueryChange(partNumber);
                                            openPreview(product);
                                        }}
                                        className="flex w-full flex-col px-3 py-2 text-left transition hover:bg-primary-50"
                                    >
                                        <span className="truncate text-sm font-semibold text-primary-950">{product.name}</span>
                                        <span className="text-xs text-primary-500">
                                            <span className="font-mono font-semibold text-primary-900">{getProductPartNumber(product) || 'No part number'}</span>
                                            {' · Stock: '}{formatNumber(product.quantity ?? product.stock ?? 0)}
                                        </span>
                                    </button>
                                ))}
                            </div>
                        )}
                    </div>
                    <Button
                        variant="secondary"
                        className="px-3 flex-shrink-0"
                        onClick={() => { cancelPartLookup(); setShowCameraScanner(true); }}
                        title="Scan Barcode with Camera"
                    >
                        <Camera className="w-4 h-4 text-primary-600" />
                    </Button>
                </div>

                <button type="button" className="btn btn-secondary sm:hidden" aria-expanded={showFilters} onClick={() => setShowFilters((v) => !v)}>Filters</button>
                <div className={`${showFilters ? 'grid' : 'hidden'} w-full gap-3 rounded-xl border border-primary-200 bg-white p-3 sm:contents`}>
                {/* Category dropdown */}
                <div className="w-full sm:w-44 sm:shrink-0">
                    <Dropdown
                        options={categories}
                        value={selectedCategory}
                        onChange={handleCategoryChange}
                    />
                </div>

                {/* Stock level dropdown — fixed width, never grows */}
                <div className="w-full sm:w-48 sm:shrink-0">
                    <Dropdown
                        options={stockFilters}
                        value={selectedStockFilter}
                        onChange={handleStockFilterChange}
                    />
                </div>

                <div className="w-full sm:w-48 sm:shrink-0">
                    <Dropdown
                        options={inventorySortOptions}
                        value={selectedSortBy}
                        onChange={handleSortByChange}
                    />
                </div>

                {isAdmin && priceListVersions.length > 0 && (
                    <div className="w-full sm:w-52 sm:shrink-0">
                        <Dropdown
                            options={priceListVersions.map((version) => ({
                                value: version.id,
                                label: `${version.versionYear} · ${version.effectiveFrom} · revision ${version.revision ?? 1}${version.isActive ? ' · active' : ''}`,
                            }))}
                            value={selectedPriceListVersionId}
                            onChange={setSelectedPriceListVersionId}
                        />
                    </div>
                )}

                </div>
                {/* Right actions */}
                <div className="ml-auto flex max-w-full flex-wrap items-center gap-2">
                    {isAdmin && (
                        <Link to="/inventory/pricelists" className="btn btn-secondary">
                            <FileSpreadsheet className="h-4 w-4" aria-hidden="true" /> Update Pricelist
                        </Link>
                    )}

                    <div className="flex items-center border border-primary-200 rounded-xl bg-primary-50 p-1 gap-0.5">
                        <button
                            onClick={() => setViewMode('grid')}
                            className={`min-h-9 min-w-9 rounded-lg p-2 transition-all duration-150 ${viewMode === 'grid' ? 'bg-white text-accent-primary shadow-sm border border-primary-200' : 'text-primary-400 hover:text-primary-700'}`}
                            aria-label="Show inventory as cards"
                        >
                            <Grid className="w-4 h-4" />
                        </button>
                        <button
                            onClick={() => setViewMode('list')}
                            className={`min-h-9 min-w-9 rounded-lg p-2 transition-all duration-150 ${viewMode === 'list' ? 'bg-white text-accent-primary shadow-sm border border-primary-200' : 'text-primary-400 hover:text-primary-700'}`}
                            aria-label="Show inventory as table"
                        >
                            <List className="w-4 h-4" />
                        </button>
                    </div>

                    <Button
                        variant="primary"
                        leftIcon={<Plus className="w-4 h-4" />}
                        onClick={() => navigate('/inventory/receive')}
                        className="whitespace-nowrap"
                    >
                        Add Stock
                    </Button>
                </div>
            </div>

            {isAdmin && selectedPriceListVersionId && (
                <div className="mb-4 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-xl border border-accent-blue/20 bg-accent-blue/5 px-4 py-3 text-sm text-primary-700">
                    <span className="font-semibold text-primary-950">
                        Comparing inventory with the {priceListVersions.find((version) => version.id === selectedPriceListVersionId)?.versionYear} price list
                    </span>
                    <span className="text-primary-500">Selected-list prices are shown beside the active price; omitted parts stay in inventory history.</span>
                </div>
            )}

            {loading ? (
                <Card className="text-center py-12">
                    <Package className="w-12 h-12 text-primary-400 mx-auto mb-4 animate-pulse" />
                    <h3 className="text-lg font-semibold text-primary-300 mb-2">Loading inventory...</h3>
                    <p className="text-primary-500">Fetching live inventory data</p>
                </Card>
            ) : catalogError ? (
                <Card className="text-center py-12">
                    <AlertTriangle className="w-12 h-12 text-accent-danger mx-auto mb-4" />
                    <h3 className="text-lg font-bold text-primary-900 mb-2">Inventory unavailable</h3>
                    <p className="text-primary-500 font-medium">{catalogError}</p>
                </Card>
            ) : filteredProducts.length === 0 ? (
                <Card className="text-center py-12">
                    <Package className="w-12 h-12 text-primary-300 mx-auto mb-4" />
                    <h3 className="text-lg font-bold text-primary-900 mb-2">No products found</h3>
                    <p className="text-primary-500 font-medium">Try adjusting your search or filter criteria</p>
                </Card>
            ) : viewMode === 'grid' ? (
                <Motion.div
                    initial={{ opacity: 0 }}
                    animate={{ opacity: 1 }}
                    className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4"
                >
                    {sortedProducts.map((product) => (
                        <ProductCard
                            key={product.catalogEntryId || product.id}
                            product={product}
                            onEdit={isAdmin ? openEditProduct : null}
                            onLocate={handleLocateIn3D}
                            onSelect={openPreview}
                        />
                    ))}
                </Motion.div>
            ) : (
                <Card padding="none">
                    <div className="divide-y sm:hidden">{sortedProducts.map((product) => <article key={product.catalogEntryId || product.id} className="space-y-2 p-4"><button type="button" className="w-full text-left" onClick={() => openPreview(product)}><strong className="block break-all font-mono text-primary-950">{getProductPartNumber(product)}</strong><span className="block text-sm">{product.name}</span></button><div className="flex flex-wrap justify-between gap-2 text-sm"><span>{formatCurrency(product.price)}</span><StockBadge quantity={product.quantity} /><span>Qty: {product.quantity}</span></div><p className="break-words text-xs text-primary-500">{normalizeLocationForDisplay(product.location)}</p><div className="flex flex-wrap gap-2"><Button size="sm" variant="secondary" onClick={() => handleLocateIn3D(product)}>Locate in 3D</Button>{isAdmin && <Button size="sm" variant="outline" onClick={() => openEditProduct(product)}>Edit</Button>}</div></article>)}</div>
                    <div className="hidden overflow-x-auto sm:block">
                        <table className="table">
                            <thead>
                                <tr>
                                    {[{ key: 'name', label: 'Product', align: 'left' }, { key: 'sku', label: 'Part Number', align: 'left' }, { key: 'category', label: 'Category', align: 'left' }, { key: 'price', label: 'Active price', align: 'right' }, ...(selectedPriceListVersionId ? [{ key: 'priceListPrice', label: 'Selected list', align: 'right' }, { key: 'priceDifference', label: 'Difference', align: 'right' }] : []), { key: 'quantity', label: 'Qty', align: 'right' }].map(({ key, label, align }) => (
                                        <th key={key} className={`cursor-pointer select-none ${align === 'right' ? 'text-right' : 'text-left'}`}>
                                            <button
                                                type="button"
                                                onClick={() => handleSort(key)}
                                                className={`inline-flex items-center gap-1 group font-bold uppercase tracking-[0.12em] text-xs transition-colors ${
                                                    sortConfig.key === key ? 'text-accent-blue' : 'text-primary-400 hover:text-primary-700'
                                                } ${align === 'right' ? 'flex-row-reverse' : ''}`}
                                            >
                                                {label}
                                                <span className="flex flex-col opacity-60">
                                                    <ChevronUp className={`w-2.5 h-2.5 -mb-0.5 transition-opacity ${
                                                        sortConfig.key === key && sortConfig.dir === 'asc' ? 'opacity-100 text-accent-blue' : 'opacity-30'
                                                    }`} />
                                                    <ChevronDown className={`w-2.5 h-2.5 -mt-0.5 transition-opacity ${
                                                        sortConfig.key === key && sortConfig.dir === 'desc' ? 'opacity-100 text-accent-blue' : 'opacity-30'
                                                    }`} />
                                                </span>
                                            </button>
                                        </th>
                                    ))}
                                    <th className="text-left text-xs font-bold uppercase tracking-[0.12em] text-primary-400">Status</th>
                                    <th className="text-left text-xs font-bold uppercase tracking-[0.12em] text-primary-400">Location</th>
                                    <th className="text-left text-xs font-bold uppercase tracking-[0.12em] text-primary-400">Actions</th>
                                </tr>
                            </thead>
                            <tbody>
                                {sortedProducts.map((product) => (
                                    <tr
                                        key={product.catalogEntryId || product.id}
                                        className="cursor-pointer hover:bg-primary-50 transition-colors"
                                        onClick={() => openPreview(product)}
                                    >
                                        <td className="font-bold text-primary-950 border-b border-primary-100 py-3">{product.name}</td>
                                        <td className="border-b border-primary-100 py-3">
                                            <span className="font-mono text-sm font-semibold text-primary-900">{getProductPartNumber(product)}</span>
                                        </td>
                                        <td className="border-b border-primary-100 py-3 text-primary-700">{product.category}</td>
                                        <td className="text-right border-b border-primary-100 py-3 font-semibold text-accent-blue">{formatCurrency(product.price)}</td>
                                        {selectedPriceListVersionId && (
                                            <>
                                                <td className={`text-right border-b border-primary-100 py-3 font-semibold ${product.priceListListed ? 'text-primary-900' : 'text-primary-400'}`}>
                                                    {product.priceListListed ? formatCurrency(product.priceListPrice) : 'Not listed'}
                                                </td>
                                                <td className={`text-right border-b border-primary-100 py-3 font-semibold ${Number(product.priceDifference ?? 0) > 0 ? 'text-accent-danger' : Number(product.priceDifference ?? 0) < 0 ? 'text-emerald-700' : 'text-primary-500'}`}>
                                                    {product.priceDifference == null ? '—' : formatCurrency(product.priceDifference)}
                                                </td>
                                            </>
                                        )}
                                        <td className="text-right border-b border-primary-100 py-3 text-primary-900 font-bold">{product.quantity}</td>
                                        <td className="border-b border-primary-100 py-3"><StockBadge quantity={product.quantity} /></td>
                                        <td className="border-b border-primary-100 py-3">
                                            <button
                                                type="button"
                                                className="rounded-full border border-accent-blue/20 bg-accent-blue/10 px-3 py-1.5 text-xs font-bold text-accent-blue transition hover:border-accent-blue/50 hover:bg-accent-blue/15"
                                                onClick={(event) => {
                                                    event.stopPropagation();
                                                    openPreview(product);
                                                }}
                                            >
                                                {normalizeLocationForDisplay(product.location)}
                                            </button>
                                        </td>
                                        <td className="border-b border-primary-100 py-3">
                                            <div className="flex flex-wrap gap-2">
                                                <Button
                                                    variant="secondary"
                                                    size="sm"
                                                    leftIcon={<Box className="h-4 w-4" />}
                                                    onClick={(event) => {
                                                        event.stopPropagation();
                                                        handleLocateIn3D(product);
                                                    }}
                                                >
                                                    Locate in 3D
                                                </Button>
                                                {isAdmin && (
                                                <Button
                                                    variant="outline"
                                                    size="sm"
                                                    leftIcon={<Edit2 className="h-4 w-4" />}
                                                    onClick={(event) => {
                                                        event.stopPropagation();
                                                        openEditProduct(product);
                                                    }}
                                                >
                                                    Edit
                                                </Button>
                                                )}
                                            </div>
                                        </td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                </Card>
            )}

            {!loading && !catalogError && pagination.totalPages > 1 && (
                <Card padding="sm">
                    <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                        <p className="text-sm text-primary-600">
                            Showing <span className="font-semibold text-primary-950">{rangeStart}-{rangeEnd}</span> of <span className="font-semibold text-primary-950">{formatNumber(pagination.totalCount ?? 0)}</span> products
                        </p>
                        <div className="flex w-full flex-col gap-2 min-[420px]:flex-row sm:w-auto sm:items-center">
                            <Button
                                variant="secondary"
                                onClick={() => setCurrentPage((page) => Math.max(page - 1, 1))}
                                disabled={!canGoPrev}
                                leftIcon={<ChevronLeft className="h-4 w-4" />}
                                className="w-full min-[420px]:w-auto"
                            >
                                Previous
                            </Button>
                            <span className="min-w-[108px] text-center text-sm font-semibold text-primary-700">
                                Page {pagination.page ?? currentPage} of {pagination.totalPages ?? 1}
                            </span>
                            <Button
                                variant="secondary"
                                onClick={() => setCurrentPage((page) => Math.min(page + 1, pagination.totalPages ?? page))}
                                disabled={!canGoNext}
                                rightIcon={<ChevronRight className="h-4 w-4" />}
                                className="w-full min-[420px]:w-auto"
                            >
                                Next
                            </Button>
                        </div>
                    </div>
                </Card>
            )}



            <CameraScannerModal
                isOpen={showCameraScanner}
                onClose={() => setShowCameraScanner(false)}
                onScan={async (barcode) => {
                    const product = findProductByIdentifier(visibleProducts, barcode)
                        || await findProduct(barcode, { throwOnError: true });
                    return { found: Boolean(product), product };
                }}
                onMatch={(product) => {
                    if (!product) return;
                    handleSearchQueryChange(getProductPartNumber(product));
                    openPreview(product);
                }}
            />

            <ProductLabelPreviewModal
                isOpen={Boolean(selectedPreviewProduct)}
                onClose={() => setSelectedPreviewProduct(null)}
                product={selectedPreviewProduct}
                title="Inventory Activity"
                stockHistory={previewStockHistory}
                historyLoading={previewHistoryLoading}
                locationEditAction={null}
                locateAction={selectedPreviewProduct ? {
                    label: 'Locate in 3D',
                    onClick: () => handleLocateIn3D(selectedPreviewProduct),
                } : null}
                editAction={isAdmin ? {
                    label: 'Edit Details',
                    icon: <Edit2 className="h-4 w-4" />,
                    onClick: () => {
                        if (selectedPreviewProduct) {
                            openEditProduct(selectedPreviewProduct);
                        }
                    },
                } : null}
            />

            <EditProductModal
                stockroomShelfOptions={stockroomShelfOptions}
                isOpen={Boolean(editingProduct)}
                product={editingProduct}
                isSaving={savingProductDetails}
                onClose={() => setEditingProduct(null)}
                onSave={handleSaveProductDetails}
            />
        </div>
    );
};

export default InventoryList;

