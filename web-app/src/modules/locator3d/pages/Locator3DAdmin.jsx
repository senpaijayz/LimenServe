import { lazy, Suspense, useCallback, useContext, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useSearchParams } from 'react-router';
import {
    AlertTriangle,
    Box,
    Boxes,
    BrickWall,
    Camera,
    CheckCircle2,
    ChevronDown,
    Copy,
    DoorOpen,
    Grid3X3,
    LayoutDashboard,
    Layers3,
    LoaderCircle,
    Lock,
    MapPin,
    Maximize2,
    Minimize2,
    Monitor,
    MousePointer2,
    MoreHorizontal,
    Package,
    PencilLine,
    Plus,
    Ruler,
    Redo2,
    RefreshCw,
    RotateCcw,
    Save,
    Search,
    Star,
    SlidersHorizontal,
    Trash2,
    Undo2,
    Unlock,
    X,
} from 'lucide-react';
import Modal from '../../../components/ui/Modal';
import { useToast } from '../../../components/ui/Toast';
import AuthContext from '../../../context/auth-context';
import { getProductCatalog } from '../../../services/catalogApi';
const Locator3DScene = lazy(() => import('../components/Locator3DScene'));
import StockroomFloorPlan from '../components/StockroomFloorPlan';
import '../locatorWorkspace.css';
import {
    LOCATOR_LAYOUT_NAME,
    SHELF_BIN_RANGE,
    getLocatorObjectById,
    getLocatorObjectSummary,
    getShelfLayerCapacity,
    getShelfLayerSpacing,
    getShelfObjectByLocation,
    isShelfObject,
    locationBelongsToShelf,
    normalizeAisle,
    formatProductLocationLabel,
} from '../data/locatorScene';
import {
    assignProductLocation,
    removeProductLocation,
    getLayoutHistory,
    getLayoutRevision,
    restoreLayoutRevision,
    listStoreLayouts,
    loadStoreLayout,
    saveStoreLayout,
    setStoreLayoutPriority,
} from '../services/locator3DApi';
import { getLocatorAutosave, resetLocator3DStore, useLocator3DStore } from '../store/useLocator3DStore';
import { configureLocatorRecovery, getRecoveryContext, writeLocatorRecovery } from '../utils/locatorRecovery';
import { validateShelfIdentifiers } from '../utils/layoutValidation';

const libraryIconMap = {
    Archive: Box,
    Box,
    Boxes,
    BrickWall,
    DoorOpen,
    Monitor,
    Package,
};

const EMPTY_LOCATION_NOTICE = {
    message: '',
    tone: 'neutral',
};

function cx(...classes) {
    return classes.filter(Boolean).join(' ');
}

function getProductStock(product = {}) {
    const value = product.quantity ?? product.stock ?? product.onHand ?? product.on_hand ?? 0;
    const numericValue = Number(value);
    return Number.isFinite(numericValue) ? numericValue : 0;
}

function getProductPartNumber(product = {}) {
    return String(
        product.sku
        || product.materialCode
        || product.material_code
        || product.partNumber
        || product.part_number
        || product.partCode
        || '',
    ).trim();
}

function formatLocatedProductLabel(location, product) {
    const partNumber = getProductPartNumber(product || {}) || getProductPartNumber(location || {});
    const name = String(product?.name || location?.productName || '').trim();
    return partNumber && name ? `${partNumber} (${name})` : partNumber || name || 'Unnamed product';
}

function resolveProductDetails({ catalogProducts = [], fallbackProduct = null, location = null, productId = '', productName = '', productSku = '' }) {
    const matched = catalogProducts.find((product) => String(product.id) === String(productId)) ?? fallbackProduct ?? {};

    return {
        ...matched,
        id: matched.id || productId,
        name: matched.name || location?.productName || productName || 'Selected product',
        quantity: getProductStock(matched),
        sku: matched.sku || location?.sku || productSku || '',
        stock: getProductStock(matched),
    };
}

function formatLocation(location) {
    if (!location) {
        return 'Location not assigned';
    }

    return formatProductLocationLabel(location);
}

function Button({ children, className = '', tone = 'secondary', type = 'button', ...props }) {
    const tones = {
        danger: 'border-rose-200 bg-rose-50 text-rose-700 hover:bg-rose-100',
        primary: 'border-blue-600 bg-blue-600 text-white shadow-[0_8px_20px_rgba(79,70,229,0.24)] hover:bg-blue-500',
        secondary: 'border-slate-200 bg-white text-slate-700 hover:border-slate-300 hover:bg-slate-50',
        subtle: 'border-transparent bg-transparent text-slate-600 hover:bg-slate-100 hover:text-slate-950',
        success: 'border-emerald-200 bg-emerald-50 text-emerald-700 hover:bg-emerald-100',
    };

    return (
        <button
            className={cx(
                'inline-flex min-h-10 items-center justify-center gap-2 rounded-xl border px-3 text-xs font-bold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50',
                tones[tone],
                className,
            )}
            type={type}
            {...props}
        >
            {children}
        </button>
    );
}

function IconButton({ label, children, className = '', ...props }) {
    return (
        <button
            aria-label={label}
            className={cx(
                'inline-flex h-10 w-10 items-center justify-center rounded-xl border border-slate-200 bg-white text-slate-600 shadow-sm transition hover:border-blue-200 hover:bg-blue-50 hover:text-blue-700 disabled:cursor-not-allowed disabled:opacity-45',
                className,
            )}
            title={label}
            type="button"
            {...props}
        >
            {children}
        </button>
    );
}

function ProductSearch({ isLoading, notice, onLocateProduct, productLocations, products, sceneObjects }) {
    const [query, setQuery] = useState('');
    const [isOpen, setIsOpen] = useState(false);
    const [activeIndex, setActiveIndex] = useState(-1);
    const normalizedQuery = useDeferredValue(query.trim().toLowerCase());
    const [remoteProducts, setRemoteProducts] = useState([]);
    useEffect(() => {
        let active = true;
        const timer = setTimeout(() => {
            if (normalizedQuery.length < 2) { setRemoteProducts([]); return; }
            getProductCatalog({ q: normalizedQuery, pageSize: 20, includeCategories: false }).then((data) => { if (active) setRemoteProducts(data.products || []); }).catch(() => { if (active) setRemoteProducts([]); });
        }, 220);
        return () => { active = false; clearTimeout(timer); };
    }, [normalizedQuery]);
    const searchableProducts = useMemo(() => {
        const knownIds = new Set(products.map((product) => String(product.id)));
        const mappedFallbacks = productLocations
            .filter((location) => location.productId && !knownIds.has(String(location.productId)))
            .map((location) => ({
                id: location.productId,
                name: location.productName || 'Mapped product',
                sku: location.sku || '',
            }));

        return [...new Map([...remoteProducts, ...products, ...mappedFallbacks].map((p) => [String(p.id), p])).values()];
    }, [productLocations, products, remoteProducts]);

    const searchIndex = useMemo(() => {
        const locationsByProduct = new Map();
        for (const location of productLocations) {
            const key = String(location.productId);
            if (!locationsByProduct.has(key)) locationsByProduct.set(key, location);
        }
        const shelvesByProduct = new Map([...locationsByProduct].map(([id, location]) => [id, getShelfObjectByLocation(location, sceneObjects)]));
        return searchableProducts
            .map((product) => {
                const location = locationsByProduct.get(String(product.id)) ?? null;
                const shelf = shelvesByProduct.get(String(product.id)) ?? null;
                const searchable = [
                    product.name,
                    product.sku,
                    product.barcode,
                    product.materialCode,
                    product.material_code,
                    product.partCode,
                    product.part_number,
                    location?.aisle,
                    location?.shelfNumber,
                    location?.binNumber,
                    location?.productName,
                    location?.sku,
                ].filter(Boolean).join(' ').toLowerCase();

                return { location, product, searchable, shelf };
            });
    }, [productLocations, sceneObjects, searchableProducts]);
    const results = useMemo(() => {
        if (!normalizedQuery) return [];
        const matches = [];
        for (const item of searchIndex) {
            if (item.searchable.includes(normalizedQuery)) matches.push(item);
            if (matches.length === 7) break;
        }
        return matches;
    }, [normalizedQuery, searchIndex]);

    const chooseResult = (result) => {
        setQuery(getProductPartNumber(result.product) || result.product.name || '');
        setIsOpen(false);
        onLocateProduct(result.product);
    };

    return (
        <div className="relative w-full" onBlur={(event) => {
            if (!event.currentTarget.contains(event.relatedTarget)) setIsOpen(false);
        }}>
            <div className="relative">
                <Search className="pointer-events-none absolute left-4 top-1/2 h-5 w-5 -translate-y-1/2 text-slate-400" />
                <input
                    aria-controls="locator-product-results"
                    aria-expanded={isOpen && Boolean(query.trim())}
                    aria-autocomplete="list"
                    aria-activedescendant={isOpen && activeIndex >= 0 && results[activeIndex] ? `locator-result-${activeIndex}` : undefined}
                    aria-label="Search by part number, name, shelf, or barcode"
                    className="h-12 w-full min-w-0 rounded-xl border border-slate-200 bg-white pl-11 pr-11 text-sm font-medium text-slate-900 shadow-sm outline-none transition placeholder:text-slate-400 focus:border-blue-400 focus:ring-4 focus:ring-blue-100"
                    onChange={(event) => {
                        setQuery(event.target.value);
                        setIsOpen(true);
                        setActiveIndex(-1);
                    }}
                    onKeyDown={(event) => {
                        if (event.key === 'Escape') { event.stopPropagation(); setIsOpen(false); }
                        if (['ArrowDown', 'ArrowUp'].includes(event.key)) {
                            event.preventDefault();
                            setIsOpen(true);
                            setActiveIndex((current) => results.length ? (current + (event.key === 'ArrowDown' ? 1 : -1) + results.length) % results.length : -1);
                        }
                        if (event.key === 'Enter' && isOpen && results.length) {
                            event.preventDefault();
                            chooseResult(results[activeIndex < 0 ? 0 : activeIndex] || results[0]);
                        }
                    }}
                    onFocus={() => setIsOpen(true)}
                    placeholder="Find a part by part number, name, or barcode…"
                    role="combobox"
                    value={query}
                />
                {query && (
                    <button
                        aria-label="Clear product search"
                        className="absolute right-3 top-1/2 inline-flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-lg text-slate-400 transition hover:bg-slate-200 hover:text-slate-700"
                        onClick={() => {
                            setQuery('');
                            setIsOpen(false);
                        }}
                        type="button"
                    >
                        <X className="h-4 w-4" />
                    </button>
                )}
            </div>

            {notice.message && notice.tone !== 'success' && (
                <p className={cx(
                    'mt-2 text-xs font-medium',
                    notice.tone === 'warning' ? 'text-amber-700' : notice.tone === 'success' ? 'text-emerald-700' : 'text-slate-500',
                )}
                >
                    {notice.message}
                </p>
            )}

            {isOpen && normalizedQuery && (
                <div
                    className="absolute inset-x-0 top-[calc(100%+8px)] z-50 overflow-hidden rounded-2xl border border-slate-200 bg-white p-1.5 shadow-[0_20px_48px_rgba(15,23,42,0.16)]"
                    id="locator-product-results"
                    role="listbox"
                >
                    {results.length ? (
                        results.map((result, index) => (
                            <div role="option" aria-selected={index === activeIndex} id={`locator-result-${index}`} key={String(result.product.id)}>
                            <button
                                aria-label={'Locate ' + result.product.name}
                                className={cx('flex w-full flex-wrap items-center justify-between gap-2 rounded-xl px-3 py-3 text-left transition hover:bg-blue-50 sm:flex-nowrap', index === activeIndex && 'bg-blue-50')}
                                onMouseDown={(event) => event.preventDefault()}
                                onClick={() => chooseResult(result)}
                                type="button"
                            >
                                <span className="min-w-0">
                                    <span className="block truncate font-mono text-sm font-bold text-slate-950">{getProductPartNumber(result.product) || 'No part number'}</span>
                                    <span className="mt-1 block truncate text-xs font-medium text-slate-600">{result.product.name || 'Unnamed product'}</span>
                                </span>
                                <span className={cx(
                                    'max-w-full truncate rounded-full px-2.5 py-1 text-[11px] font-semibold sm:max-w-[54%]',
                                    result.location && result.shelf ? 'bg-blue-50 text-blue-700' : 'bg-amber-50 text-amber-700',
                                )}
                                >
                                    {result.location && result.shelf ? formatLocation(result.location) : 'Not mapped'}
                                </span>
                            </button>
                            </div>
                        ))
                    ) : isLoading ? (
                        <div className="px-4 py-5 text-sm font-medium text-slate-500">Loading products...</div>
                    ) : (
                        <div className="px-4 py-5 text-sm font-medium text-slate-500">No matching products or saved locations.</div>
                    )}
                </div>
            )}
        </div>
    );
}

function HeaderActions({
    canEditLayout,
    hasUnsavedChanges,
    isSaving,
    readOnlyView,
    layoutName,
    layoutOptions,
    onExitDesignMode,
    onEnterDesignMode,
    onLoadLayout,
    onSaveLayout,
    onSetPriority,
    priorityLayoutName,
    viewMode,
    onViewModeChange,
}) {
    const activeFloor = useLocator3DStore((state) => state.activeFloor);
    const goToFloor = useLocator3DStore((state) => state.goToFloor);
    const isDesignMode = useLocator3DStore((state) => state.isDesignMode);
    const [isMoreOpen, setIsMoreOpen] = useState(false);
    const [selectedLayout, setSelectedLayout] = useState('');
    const [saveAsName, setSaveAsName] = useState('');
    const [saveAsPriority, setSaveAsPriority] = useState(false);

    return (
        <div className="flex flex-wrap items-center gap-2 xl:justify-end">
            <div aria-label="Floor selector" className="inline-flex rounded-xl border border-slate-200 bg-slate-50 p-1">
                {[1, 2].map((floor) => (
                    <button
                        className={cx(
                            'min-h-8 rounded-lg px-3 text-xs font-bold transition',
                            activeFloor === floor ? 'bg-white text-blue-700 shadow-sm ring-1 ring-slate-200' : 'text-slate-500 hover:text-slate-950',
                        )}
                        aria-pressed={activeFloor === floor}
                        key={floor}
                        onClick={() => goToFloor(floor)}
                        type="button"
                    >
                        Floor {floor}
                    </button>
                ))}
            </div>
            <Button
                aria-label="Top-down 2D floor view"
                aria-pressed={viewMode === '2d'}
                onClick={() => onViewModeChange(viewMode === '2d' ? '3d' : '2d')}
            >
                <Grid3X3 className="h-4 w-4" />
                {viewMode === '2d' ? '3D View' : '2D View'}
            </Button>
            {canEditLayout && (
                <Button
                    disabled={isSaving}
                    onClick={() => {
                        if (isDesignMode) {
                            onExitDesignMode();
                        } else {
                            onViewModeChange('3d');
                            onEnterDesignMode();
                        }
                    }}
                    tone={isDesignMode ? 'success' : 'primary'}
                >
                    {isDesignMode ? <CheckCircle2 className="h-4 w-4" /> : <MousePointer2 className="h-4 w-4" />}
                    {isDesignMode ? 'Exit Design' : 'Design Mode'}
                </Button>
            )}
            <div className="relative">
                <IconButton label="More stockroom actions" onClick={() => setIsMoreOpen((value) => !value)}>
                    <MoreHorizontal className="h-5 w-5" />
                </IconButton>
                {isMoreOpen && (
                    <Modal isOpen={isMoreOpen} onClose={() => setIsMoreOpen(false)} title="Stockroom layouts" size="sm">
                        <p className="px-2 pb-2 pt-1 text-[10px] font-bold uppercase tracking-[0.16em] text-slate-400">Saved layouts</p>
                        <select
                            aria-label="Select saved layout"
                            className="h-10 w-full rounded-xl border border-slate-200 bg-slate-50 px-3 text-xs font-semibold text-slate-700 outline-none focus:border-blue-400"
                            onChange={(event) => setSelectedLayout(event.target.value)}
                            value={selectedLayout || layoutName}
                        >
                            {layoutOptions.map((name) => <option key={name} value={name}>{name === priorityLayoutName ? `★ ${name}` : name}</option>)}
                        </select>
                        <Button className="mt-2 w-full" onClick={() => {
                            setIsMoreOpen(false);
                            onLoadLayout(selectedLayout || layoutName);
                        }} disabled={isSaving || readOnlyView}
                        >
                            <RefreshCw className="h-4 w-4" />
                            Load selected layout
                        </Button>
                        {canEditLayout && <>
                        <div className="my-3 border-t border-slate-100" />
                        <p className="px-2 pb-2 text-[10px] font-bold uppercase tracking-[0.16em] text-slate-400">Save a copy</p>
                        <input
                            aria-label="Save layout as"
                            className="h-10 w-full rounded-xl border border-slate-200 bg-slate-50 px-3 text-xs font-medium text-slate-700 outline-none focus:border-blue-400"
                            onChange={(event) => setSaveAsName(event.target.value)}
                            placeholder="e.g. Layout Backup"
                            value={saveAsName}
                        />
                        <label className="mt-2 flex items-center gap-2 px-1 text-[11px] font-semibold text-slate-600">
                            <input checked={saveAsPriority} onChange={(event) => setSaveAsPriority(event.target.checked)} type="checkbox" />
                            Use as priority stockroom
                        </label>
                        <Button
                            className="mt-2 w-full"
                            disabled={!saveAsName.trim() || isSaving}
                            onClick={() => {
                                onSaveLayout(saveAsName.trim(), { priority: saveAsPriority });
                                setSaveAsName('');
                                setSaveAsPriority(false);
                                setIsMoreOpen(false);
                            }}
                            tone="primary"
                        >
                            <Save className="h-4 w-4" />
                            Save As
                        </Button>
                        {onSetPriority && layoutName !== priorityLayoutName && (
                            <Button className="mt-2 w-full" onClick={() => onSetPriority(layoutName)}>
                                <Star className="h-4 w-4" />
                                Set current as priority
                            </Button>
                        )}
                        {hasUnsavedChanges && <p className="px-2 pt-3 text-[11px] font-medium text-amber-700">Unsaved design changes are open in this browser.</p>}
                        </>}
                    </Modal>
                )}
            </div>
        </div>
    );
}

function StockroomHeader(props) {
    const activeFloor = useLocator3DStore((state) => state.activeFloor);
    const isDesignMode = useLocator3DStore((state) => state.isDesignMode);

    return (
        <header className="rounded-2xl border border-slate-200 bg-white p-5 shadow-[0_12px_30px_rgba(15,23,42,0.05)] sm:p-6">
            <div className="flex flex-col gap-5 xl:flex-row xl:items-start xl:justify-between">
                <div className="min-w-0">
                    <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-[0.16em] text-blue-600">
                        <span className="inline-flex h-7 w-7 items-center justify-center rounded-lg bg-blue-50">
                            <LayoutDashboard className="h-4 w-4" />
                        </span>
                        {activeFloor === 1 ? '1st Floor' : '2nd Floor'} · Parts Mapping
                    </div>
                    <h1 className="mt-2 text-2xl font-black tracking-tight !text-slate-950 sm:text-3xl">
                        {isDesignMode ? '3D Stockroom · Design' : '3D Stockroom'}
                    </h1>
                    <p className="mt-1.5 text-sm font-medium text-slate-500">
                        {isDesignMode ? 'Arrange your space. Select a fixture to edit its size and details.' : 'Find the right part, right where it belongs.'}
                    </p>
                    <div className="mt-2 flex flex-wrap items-center gap-2 text-[11px] font-semibold text-slate-500">
                        <span className="max-w-64 truncate">{props.layoutName}</span>
                        <span className={cx('inline-flex items-center gap-1.5 rounded-full px-2 py-0.5', props.hasUnsavedChanges ? 'bg-amber-50 text-amber-700' : 'bg-slate-100 text-slate-600')}>
                            <span className={cx('h-1.5 w-1.5 rounded-full', props.hasUnsavedChanges ? 'bg-amber-500' : 'bg-slate-400')} />
                            {props.hasUnsavedChanges ? 'Unsaved changes' : 'Viewing layout'}
                        </span>
                        {props.layoutName === props.priorityLayoutName && <span className="text-blue-700">★ Priority</span>}
                    </div>
                </div>
                <HeaderActions {...props} />
            </div>
            {!isDesignMode && (
                <div className="mt-4 border-t border-slate-100 pt-4">
                    <ProductSearch
                        isLoading={props.isLoadingProducts}
                        notice={props.locationNotice}
                        onLocateProduct={props.onLocateProduct}
                        productLocations={props.productLocations}
                        products={props.products}
                        sceneObjects={props.sceneObjects}
                    />
                </div>
            )}
        </header>
    );
}

function ViewportControls({ canvasShellRef, viewMode }) {
    const resetCamera = useLocator3DStore((state) => state.resetCamera);
    const requestCameraPreset = useLocator3DStore((state) => state.requestCameraPreset);
    const selectedObjectId = useLocator3DStore((state) => state.selectedObjectId);
    const locatedProduct = useLocator3DStore((state) => state.locatedProduct);
    const [isFullscreen, setIsFullscreen] = useState(false);
    const [isViewOpen, setIsViewOpen] = useState(false);
    const [isSettingsOpen, setIsSettingsOpen] = useState(false);
    const qualityPreference = useLocator3DStore((state) => state.qualityPreference);
    const setQualityPreference = useLocator3DStore((state) => state.setQualityPreference);
    const showLabels = useLocator3DStore((state) => state.showLabels);
    const showGrid = useLocator3DStore((state) => state.showGrid);
    const xrayMode = useLocator3DStore((state) => state.xrayMode);
    const toggleSceneOption = useLocator3DStore((state) => state.toggleSceneOption);

    useEffect(() => {
        const updateFullscreen = () => setIsFullscreen(Boolean(document.fullscreenElement));
        document.addEventListener('fullscreenchange', updateFullscreen);
        return () => document.removeEventListener('fullscreenchange', updateFullscreen);
    }, []);

    const toggleFullscreen = async () => {
        const target = canvasShellRef.current;
        if (!target) {
            return;
        }
        try {
            if (document.fullscreenElement) await document.exitFullscreen?.();
            else await target.requestFullscreen?.();
        } catch { /* Fullscreen may be unavailable in embedded/mobile browsers. */ }
    };

    const nudgeZoom = (deltaY) => {
        const canvas = canvasShellRef.current?.querySelector('canvas');
        canvas?.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY }));
    };

    return (
        <>
            <div className="pointer-events-auto absolute right-4 top-4 z-20 flex items-center gap-2">
                {viewMode === '3d' && <>
                <div className="relative">
                    <Button aria-expanded={isViewOpen} className="bg-white/95 shadow-sm" onClick={() => { setIsViewOpen((value) => !value); setIsSettingsOpen(false); }}>
                        <Camera className="h-4 w-4" />
                        View
                        <ChevronDown className="h-3.5 w-3.5" />
                    </Button>
                    {isViewOpen && (
                        <div className="absolute left-0 top-12 w-48 rounded-xl border border-slate-200 bg-white p-1.5 shadow-[0_18px_40px_rgba(15,23,42,0.18)]">
                            {[
                                ['overview', 'Overview'],
                                ['counter', 'Counter View'],
                                ['topDown', 'Top View'],
                                ['selected', 'Focus Selected'],
                            ].map(([preset, label]) => (
                                <button
                                    className="w-full rounded-lg px-3 py-2 text-left text-xs font-semibold text-slate-700 transition hover:bg-blue-50 hover:text-blue-700 disabled:cursor-not-allowed disabled:opacity-40"
                                    disabled={preset === 'selected' && !selectedObjectId && !locatedProduct}
                                    key={preset}
                                    onClick={() => {
                                        requestCameraPreset(preset);
                                        setIsViewOpen(false);
                                    }}
                                    type="button"
                                >
                                    {label}
                                </button>
                            ))}
                        </div>
                    )}
                </div>
                <IconButton className="bg-white/95" label="Reset camera" onClick={resetCamera}>
                    <RefreshCw className="h-4 w-4" />
                </IconButton>
                <div className="relative">
                    <IconButton label="Display settings" aria-expanded={isSettingsOpen} onClick={() => { setIsSettingsOpen((value) => !value); setIsViewOpen(false); }}><SlidersHorizontal className="h-4 w-4" /></IconButton>
                    {isSettingsOpen && <div className="absolute right-0 top-12 w-56 rounded-2xl border border-slate-200 bg-white p-4 shadow-xl">
                        <label className="text-xs font-bold text-slate-700" htmlFor="locator-quality">3D quality</label>
                        <select id="locator-quality" value={qualityPreference} onChange={(event) => setQualityPreference(event.target.value)} className="mt-2 h-10 w-full rounded-lg border border-slate-200 bg-slate-50 px-2 text-sm text-slate-800">
                            <option value="auto">Auto · match my device</option><option value="high">High · best detail</option><option value="medium">Medium · balanced</option><option value="low">Low · faster on mobile</option>
                        </select>
                        <div className="mt-3 space-y-3 border-t border-slate-100 pt-3">
                            {[['showLabels', 'Shelf labels', showLabels], ['showGrid', 'Floor grid', showGrid], ['xrayMode', 'See through fixtures', xrayMode]].map(([key, label, value]) => (
                                <label className="flex items-center justify-between gap-3 text-xs font-medium text-slate-700" key={key}>{label}<input type="checkbox" checked={value} onChange={() => toggleSceneOption(key)} className="h-4 w-4 accent-blue-600" /></label>
                            ))}
                        </div>
                    </div>}
                </div>
                </>}
                <IconButton className="bg-white/95" label={isFullscreen ? 'Exit fullscreen' : 'Open fullscreen'} onClick={toggleFullscreen}>
                    {isFullscreen ? <Minimize2 className="h-4 w-4" /> : <Maximize2 className="h-4 w-4" />}
                </IconButton>
            </div>
            {viewMode === '3d' && <div className="pointer-events-auto absolute right-4 top-1/2 z-20 flex -translate-y-1/2 flex-col overflow-hidden rounded-xl border border-slate-200 bg-white shadow-[0_12px_30px_rgba(15,23,42,0.16)]">
                <button aria-label="Zoom in" className="flex h-10 w-10 items-center justify-center text-lg font-medium text-slate-700 transition hover:bg-blue-50 hover:text-blue-700" onClick={() => nudgeZoom(-140)} type="button">+</button>
                <span className="mx-2 h-px bg-slate-100" />
                <button aria-label="Zoom out" className="flex h-10 w-10 items-center justify-center text-lg font-medium text-slate-700 transition hover:bg-blue-50 hover:text-blue-700" onClick={() => nudgeZoom(140)} type="button">−</button>
            </div>}
        </>
    );
}

function FloorInfo() {
    const activeFloor = useLocator3DStore((state) => state.activeFloor);
    const sceneObjects = useLocator3DStore((state) => state.sceneObjects);
    const objects = sceneObjects.filter((object) => Number(object.floor || 1) === activeFloor);
    const shelfCount = objects.filter((object) => isShelfObject(object)).length;
    const counterCount = objects.filter((object) => object.type === 'counter-computer').length;
    const stairCount = sceneObjects.filter((object) => object.type === 'stairs').length;

    return (
        <div className="pointer-events-none absolute bottom-4 left-4 z-10 rounded-xl border border-white/35 bg-white/90 px-3.5 py-3 shadow-sm backdrop-blur">
            <p className="text-[10px] font-bold uppercase tracking-[0.16em] text-blue-600">{activeFloor === 1 ? '1st Floor' : '2nd Floor'}</p>
            <p className="mt-1 text-xs font-semibold text-slate-700">{shelfCount} Shelves · {counterCount} Counter · {stairCount} Stair</p>
        </div>
    );
}

function LocatedProductNote({ notice, onFit }) {
    const locatedProduct = useLocator3DStore((state) => state.locatedProduct);
    const clear = useLocator3DStore((state) => state.clearLocatedProduct);

    if (!locatedProduct) {
        return null;
    }

    return (
        <div role="status" className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3">
            <span className="flex items-start gap-2">
                <MapPin className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
                <span className="min-w-0">
                    <span className="block break-words text-sm font-bold text-amber-950">{locatedProduct.productName || 'Product located'}</span>
                    <span className="mt-1 block text-sm font-medium text-amber-900">{locatedProduct.locationLabel || notice.message}</span>
                </span>
            </span>
            <div className="flex gap-2"><Button onClick={() => { onFit?.(); useLocator3DStore.getState().locateProduct(locatedProduct); }}><Maximize2 className="h-4 w-4" />Focus on Product</Button><Button onClick={() => useLocator3DStore.getState().requestCameraPreset('overview')}>Back to Overview</Button><a className="inline-flex min-h-10 items-center rounded-xl border px-3 text-xs font-bold" href="/inventory">Back to Inventory</a><Button onClick={clear} aria-label="Clear located part"><X className="h-4 w-4" /></Button></div>
        </div>
    );
}

function DesignToolbar({ isSaving, onDiscardChanges, onOpenAssignment, onRequestDelete, onRequestResetFloor, onRequestResetStockroom, onSave }) {
    const addSceneObject = useLocator3DStore((state) => state.addSceneObject);
    const activeTool = useLocator3DStore((state) => state.activeTool);
    const centerCameraOnSelected = useLocator3DStore((state) => state.centerCameraOnSelected);
    const deleteSelectedObject = useLocator3DStore((state) => state.deleteSelectedObject);
    const duplicateSelectedObject = useLocator3DStore((state) => state.duplicateSelectedObject);
    const history = useLocator3DStore((state) => state.history);
    const isDesignMode = useLocator3DStore((state) => state.isDesignMode);
    const objectLibrary = useLocator3DStore((state) => state.objectLibrary);
    const redo = useLocator3DStore((state) => state.redo);
    const resetCamera = useLocator3DStore((state) => state.resetCamera);
    const rotateSelectedObject = useLocator3DStore((state) => state.rotateSelectedObject);
    const sceneObjects = useLocator3DStore((state) => state.sceneObjects);
    const selectedObjectId = useLocator3DStore((state) => state.selectedObjectId);
    const setActiveTool = useLocator3DStore((state) => state.setActiveTool);
    const snapEnabled = useLocator3DStore((state) => state.snapEnabled);
    const toggleObjectLock = useLocator3DStore((state) => state.toggleObjectLock);
    const toggleSceneOption = useLocator3DStore((state) => state.toggleSceneOption);
    const undo = useLocator3DStore((state) => state.undo);
    const updateObjectDimensions = useLocator3DStore((state) => state.updateObjectDimensions);
    const updateShelfProperties = useLocator3DStore((state) => state.updateShelfProperties);
    const selected = getLocatorObjectById(selectedObjectId, sceneObjects);
    const [isAddOpen, setIsAddOpen] = useState(false);
    const [isMoreOpen, setIsMoreOpen] = useState(false);
    const [sizeObjectId, setSizeObjectId] = useState(null);
    const [sizeDraft, setSizeDraft] = useState({ depth: '', height: '', width: '' });
    const [layerDraft, setLayerDraft] = useState('');
    const isSizeOpen = Boolean(selectedObjectId && sizeObjectId === selectedObjectId);

    if (!isDesignMode) {
        return null;
    }

    const addObject = (type) => {
        addSceneObject(type);
        setActiveTool('move');
        setIsAddOpen(false);
    };
    const openSize = () => {
        if (!selected || isSizeOpen) return;
        setSizeDraft({
            depth: String(selected.dimensions?.depth ?? ''),
            height: String(selected.dimensions?.height ?? ''),
            width: String(selected.dimensions?.width ?? ''),
        });
        setLayerDraft(String(selected.layerCount ?? (selected.type === 'shelf-4-layer' ? 4 : 2)));
        setSizeObjectId(selected.id);
    };

    return (
        <div aria-label="Design toolbar" className="relative z-30 flex flex-wrap items-center gap-2 rounded-2xl border border-blue-100 bg-white p-3 shadow-sm">
            <div className="relative">
                <Button onClick={() => setIsAddOpen((value) => !value)} tone="primary">
                    <Plus className="h-4 w-4" />
                    Add Object
                    <ChevronDown className="h-3.5 w-3.5" />
                </Button>
                {isAddOpen && (
                    <div className="absolute left-0 top-12 z-40 w-56 rounded-xl border border-slate-200 bg-white p-1.5 shadow-[0_18px_40px_rgba(15,23,42,0.18)]">
                        {objectLibrary.map((object) => {
                            const Icon = libraryIconMap[object.icon] ?? Box;
                            return (
                                <button
                                    className="flex w-full items-center gap-2 rounded-lg px-3 py-2.5 text-left text-xs font-semibold text-slate-700 transition hover:bg-blue-50 hover:text-blue-700"
                                    key={object.type}
                                    onClick={() => addObject(object.type)}
                                    type="button"
                                >
                                    <Icon className="h-4 w-4" />
                                    {object.label}
                                </button>
                            );
                        })}
                    </div>
                )}
            </div>
            <Button
                className={activeTool === 'move' || activeTool === 'select' ? 'border-blue-200 bg-blue-50 text-blue-700' : ''}
                onClick={() => setActiveTool('move')}
            >
                <MousePointer2 className="h-4 w-4" />
                Select
            </Button>
            {selected && (
                <>
                    <span className="hidden h-6 w-px bg-slate-200 lg:block" />
                    <span className="max-w-36 truncate px-1 text-xs font-bold text-slate-700">Selected: {selected.name}</span>
                    <div className="relative" onMouseEnter={openSize} onMouseLeave={(event) => {
                        if (!event.currentTarget.contains(document.activeElement)) setSizeObjectId(null);
                    }} onBlur={(event) => {
                        if (!event.currentTarget.contains(event.relatedTarget)) setSizeObjectId(null);
                    }}>
                        <Button
                            aria-expanded={isSizeOpen}
                            onClick={openSize}
                        >
                            <Ruler className="h-4 w-4" />
                            Size
                        </Button>
                        {isSizeOpen && (
                            <div aria-label={`Resize ${selected.name}`} className="absolute left-0 top-full z-50 w-72 max-w-[calc(100vw-2rem)] rounded-2xl border border-slate-200 bg-white p-4 shadow-[0_18px_40px_rgba(15,23,42,0.18)]">
                                <p className="text-[10px] font-black uppercase tracking-[0.16em] text-slate-500">Dimensions · metres</p>
                                <div className="mt-2 grid grid-cols-3 gap-2">
                                    {['width', 'height', 'depth'].map((key) => (
                                        <label className="text-[10px] font-bold uppercase tracking-wide text-slate-500" key={key}>
                                            {key}
                                            <input
                                                aria-label={`${key} dimension`}
                                                className="mt-1 h-9 w-full rounded-lg border border-slate-200 bg-slate-50 px-2 text-xs font-bold text-slate-800 outline-none focus:border-blue-400"
                                                inputMode="decimal"
                                                min="0.25"
                                                onChange={(event) => setSizeDraft((current) => ({ ...current, [key]: event.target.value }))}
                                                step="0.25"
                                                type="number"
                                                value={sizeDraft[key]}
                                            />
                                        </label>
                                    ))}
                                </div>
                                {isShelfObject(selected) && selected.type !== 'parts-cabinet' && (
                                    <label className="mt-2 block text-[10px] font-bold uppercase tracking-wide text-slate-500">
                                        Layers (1–12)
                                        <input
                                            aria-label="shelf layer count"
                                            className="mt-1 h-9 w-full rounded-lg border border-slate-200 bg-slate-50 px-2 text-xs font-bold text-slate-800 outline-none focus:border-blue-400"
                                            inputMode="numeric"
                                            max="12"
                                            min="1"
                                            onChange={(event) => {
                                                const nextLayers = Number(event.target.value);
                                                const previousLayers = Number(layerDraft);
                                                if (Number.isInteger(nextLayers) && nextLayers > previousLayers && nextLayers <= 12) {
                                                    setSizeDraft((current) => ({ ...current, height: String(Number((Number(current.height) + (nextLayers - previousLayers) * 0.5).toFixed(2))) }));
                                                }
                                                setLayerDraft(event.target.value);
                                            }}
                                            step="1"
                                            type="number"
                                            value={layerDraft}
                                        />
                                    </label>
                                )}
                                <Button
                                    className="mt-3 w-full justify-center"
                                    onClick={() => {
                                        const dimensions = Object.fromEntries(Object.entries(sizeDraft).map(([key, value]) => [key, Number(value)]));
                                        if (Object.values(dimensions).every((value) => Number.isFinite(value) && value > 0)
                                            && (!isShelfObject(selected) || selected.type === 'parts-cabinet'
                                                || (Number.isInteger(Number(layerDraft)) && Number(layerDraft) >= 1 && Number(layerDraft) <= 12))) {
                                            if (isShelfObject(selected) && selected.type !== 'parts-cabinet') {
                                                updateShelfProperties(selected.id, { layerCount: Number(layerDraft) });
                                            }
                                            updateObjectDimensions(selected.id, dimensions);
                                            setSizeObjectId(null);
                                        }
                                    }}
                                    tone="primary"
                                >
                                    Apply size
                                </Button>
                            </div>
                        )}
                    </div>
                    <Button aria-label="Rotate selected object" onClick={() => rotateSelectedObject(-15)}>
                        <RotateCcw className="h-4 w-4" />
                        Rotate
                    </Button>
                    <Button aria-label="Rotate selected object 90 degrees" onClick={() => rotateSelectedObject(90)}>90°</Button>
                    <Button aria-label="Duplicate selected object" onClick={duplicateSelectedObject}>
                        <Copy className="h-4 w-4" />
                        Duplicate
                    </Button>
                    {isShelfObject(selected) && (
                        <Button onClick={() => onOpenAssignment(selected)}>
                            <Package className="h-4 w-4" />
                            Assign Part
                        </Button>
                    )}
                    <Button aria-label="Focus selected object" className="hidden xl:inline-flex" onClick={centerCameraOnSelected}>
                        <Camera className="h-4 w-4" />
                        Focus
                    </Button>
                    <IconButton label={selected.isLocked ? 'Unlock selected object' : 'Lock selected object'} onClick={() => toggleObjectLock(selected.id)}>
                        {selected.isLocked ? <Unlock className="h-4 w-4" /> : <Lock className="h-4 w-4" />}
                    </IconButton>
                    <IconButton
                        className="border-rose-200 text-rose-700 hover:border-rose-300 hover:bg-rose-50 hover:text-rose-700"
                        label="Delete selected object"
                        onClick={() => isShelfObject(selected) ? onRequestDelete(selected) : deleteSelectedObject()}
                    >
                        <Trash2 className="h-4 w-4" />
                    </IconButton>
                </>
            )}
            <span className="hidden h-6 w-px bg-slate-200 sm:block" />
            <IconButton disabled={!history?.past?.length} label="Undo" onClick={undo}><Undo2 className="h-4 w-4" /></IconButton>
            <IconButton disabled={!history?.future?.length} label="Redo" onClick={redo}><Redo2 className="h-4 w-4" /></IconButton>
            <Button
                className={snapEnabled ? 'border-emerald-200 bg-emerald-50 text-emerald-700' : ''}
                onClick={() => toggleSceneOption('snapEnabled')}
            >
                Snap {snapEnabled ? '✓' : 'Off'}
            </Button>
            <div className="relative ml-auto">
                <Button onClick={() => setIsMoreOpen((value) => !value)}>
                    More
                    <ChevronDown className="h-3.5 w-3.5" />
                </Button>
                {isMoreOpen && (
                    <div className="absolute right-0 top-12 z-40 w-56 rounded-xl border border-slate-200 bg-white p-1.5 shadow-[0_18px_40px_rgba(15,23,42,0.18)]">
                        <button className="w-full rounded-lg px-3 py-2 text-left text-xs font-semibold text-slate-700 hover:bg-slate-50" onClick={resetCamera} type="button">Reset Camera</button>
                        <button className="w-full rounded-lg px-3 py-2 text-left text-xs font-semibold text-amber-700 hover:bg-amber-50" onClick={onDiscardChanges} type="button">Discard Unsaved Changes</button>
                        <button className="w-full rounded-lg px-3 py-2 text-left text-xs font-semibold text-amber-700 hover:bg-amber-50" onClick={onRequestResetFloor} type="button">Reset Current Floor</button>
                        <button className="w-full rounded-lg px-3 py-2 text-left text-xs font-semibold text-rose-700 hover:bg-rose-50" onClick={onRequestResetStockroom} type="button">Reset Entire Stockroom</button>
                    </div>
                )}
            </div>
            <Button disabled={isSaving} onClick={onSave} tone="primary">
                <Save className="h-4 w-4" />
                {isSaving ? 'Saving…' : 'Save'}
            </Button>
        </div>
    );
}

function SummaryCards() {
    const sceneObjects = useLocator3DStore((state) => state.sceneObjects);
    const summary = getLocatorObjectSummary(sceneObjects);
    const cards = [
        { icon: Boxes, label: 'Shelves', value: summary.shelves },
        { icon: Monitor, label: 'Counters', value: sceneObjects.filter((object) => object.type === 'counter-computer').length },
        { icon: DoorOpen, label: 'Entrances', value: sceneObjects.filter((object) => object.type === 'entrance-door').length },
        { icon: LayoutDashboard, label: 'Floors', value: summary.floors },
    ];

    return (
        <section aria-label="Stockroom summary" className="grid grid-cols-2 gap-3 xl:grid-cols-4">
            {cards.map((card) => {
                const Icon = card.icon;
                return (
                    <div className="flex items-center gap-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-[0_8px_22px_rgba(15,23,42,0.04)]" key={card.label}>
                        <span className="inline-flex h-10 w-10 items-center justify-center rounded-xl bg-blue-50 text-blue-600">
                            <Icon className="h-5 w-5" />
                        </span>
                        <span>
                            <span className="block text-xl font-black leading-none text-slate-950">{card.value}</span>
                            <span className="mt-1 block text-xs font-semibold text-slate-500">{card.label}</span>
                        </span>
                    </div>
                );
            })}
        </section>
    );
}

function AutosaveRecoveryBanner({ onDiscard, onRecover, snapshot }) {
    if (!snapshot) {
        return null;
    }

    return (
        <section className="flex flex-col gap-3 rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
            <p className="text-sm font-medium text-amber-800">An unsaved local layout snapshot is available from {snapshot.createdAt ? new Date(snapshot.createdAt).toLocaleString() : 'an earlier session'}.</p>
            <div className="flex shrink-0 gap-2">
                <Button onClick={onRecover} tone="success">Recover</Button>
                <Button onClick={onDiscard}>Discard</Button>
            </div>
        </section>
    );
}

function ShelfInspector({ onLayerSelect, onOpenAssignment, productLocations, products, selectedShelfLayer }) {
    const isDesignMode = useLocator3DStore((state) => state.isDesignMode);
    const selectedObjectId = useLocator3DStore((state) => state.selectedObjectId);
    const sceneObjects = useLocator3DStore((state) => state.sceneObjects);
    const shelf = getLocatorObjectById(selectedObjectId, sceneObjects);

    if (!isDesignMode || !shelf || !isShelfObject(shelf)) {
        return null;
    }

    return (
        <ShelfInspectorForm
            key={shelf.id}
            onLayerSelect={onLayerSelect}
            onOpenAssignment={onOpenAssignment}
            productLocations={productLocations}
            products={products}
            shelf={shelf}
            selectedLayerNumber={selectedShelfLayer?.shelfId === shelf.id ? selectedShelfLayer.layerNumber : 1}
        />
    );
}

function ShelfInspectorForm({ onLayerSelect, onOpenAssignment, productLocations, products, shelf, selectedLayerNumber }) {
    const { warning } = useToast();
    const updateShelfProperties = useLocator3DStore((state) => state.updateShelfProperties);
    const [nameDraft, setNameDraft] = useState(shelf.name || '');
    const [descriptionDraft, setDescriptionDraft] = useState(shelf.description || '');
    const [aisleDraft, setAisleDraft] = useState(shelf.aisle || '');
    const [numberDraft, setNumberDraft] = useState(shelf.shelfNumber || 1);

    const assignedProducts = useMemo(() => {
        if (!shelf || !isShelfObject(shelf)) {
            return [];
        }

        return productLocations
            .filter((location) => locationBelongsToShelf(location, shelf))
            .map((location) => ({
                ...location,
                displayLayer: Number(location.layerNumber) || 'Not confirmed',
                product: products.find((item) => String(item.id) === String(location.productId)),
            }));
    }, [productLocations, products, shelf]);

    const layerCount = Math.max(1, Number(shelf.layerCount || 1));
    const activeLayer = Math.min(layerCount, Math.max(1, Number(selectedLayerNumber) || 1));
    const activeLayerAssignments = assignedProducts.filter((location) => Number(location.layerNumber) === activeLayer);
    const layerCapacity = getShelfLayerCapacity(shelf, activeLayer);
    const layerSpacing = getShelfLayerSpacing(shelf, activeLayer);
    const layerIsOverCapacity = activeLayerAssignments.length > layerCapacity;
    const saveDetails = () => {
        const candidate = { ...shelf, aisle: normalizeAisle(aisleDraft), shelfNumber: Number(numberDraft) };
        const issue = validateShelfIdentifiers(useLocator3DStore.getState().sceneObjects.map((object) => object.id === shelf.id ? candidate : object))[0];
        if (issue) { warning(issue.message); return; }
        updateShelfProperties(shelf.id, {
            aisle: candidate.aisle,
            shelfNumber: candidate.shelfNumber,
            description: descriptionDraft,
            name: nameDraft,
        });
    };

    return (
        <aside aria-label="Shelf inspector" className="pointer-events-auto absolute bottom-4 right-4 z-30 max-h-[calc(100%-2rem)] w-[min(360px,calc(100%-2rem))] overflow-y-auto rounded-2xl border border-slate-200 bg-white/95 shadow-[0_20px_50px_rgba(15,23,42,0.22)] backdrop-blur">
            <div className="border-b border-slate-100 bg-gradient-to-r from-blue-50 to-sky-50 px-4 py-3">
                <div className="flex items-start justify-between gap-3">
                    <div>
                        <p className="text-[10px] font-black uppercase tracking-[0.18em] text-blue-600">Shelf inspector</p>
                        <h2 className="mt-1 text-sm font-black text-slate-950">{shelf.name || 'Selected shelf'}</h2>
                    </div>
                    <Layers3 className="h-5 w-5 text-blue-500" />
                </div>
                <div className="mt-3 grid grid-cols-4 gap-1.5 text-center text-[10px] font-bold text-slate-600">
                    <span className="rounded-lg bg-white/80 px-1.5 py-2">F{shelf.floor || 1}</span>
                    <span className="rounded-lg bg-white/80 px-1.5 py-2">A{normalizeAisle(shelf.aisle) || '-'}</span>
                    <span className="rounded-lg bg-white/80 px-1.5 py-2">S{shelf.shelfNumber || '-'}</span>
                    <span className="rounded-lg bg-white/80 px-1.5 py-2">{layerCount} layers</span>
                </div>
            </div>
            <div className="space-y-3 p-4">
                <label className="block text-[10px] font-black uppercase tracking-[0.12em] text-slate-500" htmlFor="shelf-inspector-name">
                    Shelf name
                    <span className="relative mt-1 block">
                        <PencilLine className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-slate-400" />
                        <input
                            aria-label="Shelf name"
                            className="h-9 w-full rounded-lg border border-slate-200 bg-slate-50 pl-9 pr-2 text-xs font-semibold normal-case tracking-normal text-slate-900 outline-none focus:border-blue-400 focus:bg-white"
                            id="shelf-inspector-name"
                            maxLength={80}
                            onChange={(event) => setNameDraft(event.target.value)}
                            value={nameDraft}
                        />
                    </span>
                </label>
                <div className="grid grid-cols-2 gap-2">
                    <label className="text-xs font-semibold text-slate-600">Aisle<input aria-label="Shelf aisle" className="mt-1 h-10 w-full min-w-0 rounded-lg border border-slate-200 px-2" maxLength={24} value={aisleDraft} onChange={(event) => setAisleDraft(event.target.value)} /></label>
                    <label className="text-xs font-semibold text-slate-600">Shelf number<input aria-label="Shelf number" className="mt-1 h-10 w-full min-w-0 rounded-lg border border-slate-200 px-2" type="number" min="1" max="9999" step="1" value={numberDraft} onChange={(event) => setNumberDraft(event.target.value)} /></label>
                </div>
                <label className="block text-[10px] font-black uppercase tracking-[0.12em] text-slate-500" htmlFor="shelf-inspector-description">
                    Location description
                    <textarea
                        aria-label="Shelf description"
                        className="mt-1 min-h-16 w-full resize-y rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-medium normal-case tracking-normal text-slate-700 outline-none focus:border-blue-400 focus:bg-white"
                        id="shelf-inspector-description"
                        maxLength={240}
                        onChange={(event) => setDescriptionDraft(event.target.value)}
                        placeholder="Example: Fast-moving filters beside the receiving lane"
                        value={descriptionDraft}
                    />
                </label>
                <section aria-label="Selected shelf layer settings" className="rounded-xl border border-blue-100 bg-blue-50/60 p-3">
                    <div className="flex items-center justify-between gap-2">
                        <div>
                            <p className="text-[10px] font-black uppercase tracking-[0.12em] text-blue-700">Layer distribution</p>
                            <p className="mt-1 text-xs font-bold text-slate-800">Select a layer in the 3D shelf or below</p>
                        </div>
                        <span className="rounded-full bg-white px-2 py-1 text-[10px] font-black text-blue-800">Layer {activeLayer}</span>
                    </div>
                    <div className="mt-2 grid grid-cols-4 gap-1.5">
                        {Array.from({ length: layerCount }, (_, index) => index + 1).map((layer) => (
                            <button key={layer} aria-pressed={activeLayer === layer} className={`min-h-9 rounded-lg border text-xs font-bold ${activeLayer === layer ? 'border-blue-600 bg-blue-600 text-white' : 'border-blue-200 bg-white text-blue-800'}`} onClick={() => onLayerSelect?.(shelf, layer)} type="button">
                                Layer {layer}
                            </button>
                        ))}
                    </div>
                    <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
                        <span className="text-xs font-semibold text-slate-700">Max parts on this layer</span>
                        <div className="flex gap-1.5" role="group" aria-label={`Layer ${activeLayer} maximum parts`}>
                            {[3, 4, 5].map((capacity) => (
                                <button key={capacity} aria-pressed={layerCapacity === capacity} className={`min-h-9 min-w-10 rounded-lg border text-sm font-black ${layerCapacity === capacity ? 'border-blue-700 bg-blue-700 text-white' : 'border-slate-200 bg-white text-slate-700'}`} disabled={shelf.isLocked} onClick={() => updateShelfProperties(shelf.id, { layerCapacities: { [activeLayer]: capacity } })} type="button">
                                    {capacity}
                                </button>
                            ))}
                        </div>
                    </div>
                    <label className="mt-3 block text-xs font-semibold text-slate-700" htmlFor="layer-spacing">
                        Spacing · {Math.round(layerSpacing * 100)}% of shelf width
                        <input aria-label="Layer spacing" className="mt-2 block w-full accent-blue-700" disabled={shelf.isLocked} id="layer-spacing" max="100" min="80" onChange={(event) => updateShelfProperties(shelf.id, { layerSpacingByNumber: { [activeLayer]: Number(event.target.value) / 100 } })} step="5" type="range" value={Math.round(layerSpacing * 100)} />
                    </label>
                    <p className="mt-2 text-xs font-medium text-slate-700">Assigned: {activeLayerAssignments.length} / {layerCapacity} parts</p>
                    {layerIsOverCapacity && <p role="status" className="mt-2 rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-2 text-[11px] font-semibold leading-4 text-amber-900">Existing product locations are preserved. Reassign some parts or choose a higher limit before adding more.</p>}
                    {shelf.isLocked && <p className="mt-2 text-[11px] font-semibold text-amber-800">Unlock this shelf to change layer settings.</p>}
                    <p className="mt-2 text-[10px] font-medium leading-4 text-slate-500">Preview is immediate. Save the layout to keep these settings after reopening it.</p>
                </section>
                <Button className="w-full justify-center" onClick={saveDetails} tone="primary">
                    Save shelf details
                </Button>

                <div className="border-t border-slate-100 pt-3">
                    <div className="flex items-center justify-between gap-2">
                        <p className="text-[10px] font-black uppercase tracking-[0.14em] text-slate-500">Products to put here</p>
                        <Button className="px-2.5 py-1.5 text-[10px]" onClick={() => onOpenAssignment?.(shelf)}>
                            <Package className="h-3.5 w-3.5" />
                            Assign
                        </Button>
                    </div>
                    <div className="mt-2 max-h-36 space-y-1.5 overflow-y-auto">
                        {assignedProducts.map((location) => (
                            <div className="rounded-lg border border-slate-100 bg-slate-50 px-3 py-2" key={location.productId}>
                                <p className="truncate text-xs font-bold text-slate-800">{formatLocatedProductLabel(location, location.product)}</p>
                                <p className="mt-1 text-[10px] font-semibold text-slate-500">
                                    Layer {location.displayLayer} · Bin {location.binNumber || '-'} · Floor {location.floor || shelf.floor || 1} · Aisle {normalizeAisle(location.aisle || shelf.aisle) || '-'}
                                </p>
                            </div>
                        ))}
                        {!assignedProducts.length && (
                            <p className="rounded-lg border border-dashed border-slate-200 px-3 py-3 text-xs font-medium leading-5 text-slate-500">
                                No product is mapped yet. Assign one to make its layer and bin easy to find.
                            </p>
                        )}
                    </div>
                </div>
            </div>
        </aside>
    );
}

function ProductAssignmentModal({ canAssign = false, layoutContext, mutationLock, isOpen, onAssigned, onRemoved, onClose, products, shelf }) {
    const [query, setQuery] = useState('');
    const [selectedProduct, setSelectedProduct] = useState(null);
    const [binNumber, setBinNumber] = useState(null);
    const [layerNumber, setLayerNumber] = useState(null);
    const stepRef = useRef(null);
    const [searchState, setSearchState] = useState('idle');
    const [isSaving, setIsSaving] = useState(false);
    const [pendingRemoval, setPendingRemoval] = useState(null);
    const [remoteProducts, setRemoteProducts] = useState([]);
    useEffect(() => {
        let active = true;
        setRemoteProducts([]);
        if (!isOpen || selectedProduct || query.trim().length < 2) {
            setSearchState('idle');
            return;
        }
        setSearchState('loading');
        const timer = setTimeout(() => {
            getProductCatalog({ q: query.trim(), pageSize: 8, includeCategories: false }).then((data) => {
                if (!active) return;
                setRemoteProducts(data.products || []);
                setSearchState('done');
            }).catch(() => { if (active) setSearchState('error'); });
        }, 220);
        return () => { active = false; clearTimeout(timer); };
    }, [isOpen, query, selectedProduct]);
    useEffect(() => {
        useLocator3DStore.setState({ assignmentPreview: isOpen && shelf && selectedProduct && layerNumber && binNumber ? { shelfObjectId: shelf.id, layerNumber, binNumber, productId: selectedProduct.id } : null });
        return () => useLocator3DStore.setState({ assignmentPreview: null });
    }, [binNumber, isOpen, layerNumber, selectedProduct, shelf]);
    const assignmentInFlight = useRef(false);
    const assignmentMounted = useRef(true);
    useEffect(() => {
        assignmentMounted.current = true;
        return () => { assignmentMounted.current = false; };
    }, []);
    const { error, success } = useToast();
    const productLocations = useLocator3DStore((state) => state.productLocations);

    useEffect(() => {
        if (!isOpen) {
            return;
        }
        setPendingRemoval(null);
        const selected = useLocator3DStore.getState().selectedProductForLocation;
        setQuery(getProductPartNumber(selected || {}) || selected?.name || '');
        setSelectedProduct(selected || null);
        const existing = productLocations.find((location) => location.productId === selected?.id && locationBelongsToShelf(location, shelf));
        setBinNumber(Number(existing?.binNumber) || null);
        setLayerNumber(Number(existing?.layerNumber) || null);
    }, [isOpen, shelf, productLocations]);

    const assignedProducts = useMemo(() => productLocations.filter((location) => locationBelongsToShelf(location, shelf)), [productLocations, shelf]);
    const previousLocation = selectedProduct && productLocations.find(location => String(location.productId) === String(selectedProduct.id));
    const currentProductLocation = locationBelongsToShelf(previousLocation, shelf) ? previousLocation : null;
    const layerCount = Math.max(1, Math.min(shelf?.layerCount || (shelf?.type === 'shelf-4-layer' ? 4 : 2), 12));
    const binCount = Math.max(1, Math.min(shelf?.binCount || 1, SHELF_BIN_RANGE.MAX));
    useEffect(() => {
        if (isOpen) stepRef.current?.focus();
    }, [isOpen, selectedProduct]);
    const countLayerAssignments = (layer) => assignedProducts.filter((location) => (
        Number(location.layerNumber || 1) === layer
        && String(location.productId) !== String(selectedProduct?.id)
    )).length;
    const layers = Array.from({ length: layerCount }, (_, index) => {
        const layer = layerCount - index;
        const free = getShelfLayerCapacity(shelf, layer) - countLayerAssignments(layer);
        const existingHere = Number(currentProductLocation?.layerNumber) === layer;
        return { layer, free, existingHere, full: free <= 0 && !existingHere };
    });
    const layerAtCapacity = layers.find(item => item.layer === layerNumber)?.full;

    const results = useMemo(() => {
        const normalized = query.trim().toLowerCase();
        if (!normalized) {
            return [];
        }
        return [...new Map([...remoteProducts, ...products].map((p) => [p.id, p])).values()].filter((product) => [
            product.name,
            product.sku,
            product.barcode,
            product.materialCode,
            product.material_code,
        ].filter(Boolean).join(' ').toLowerCase().includes(normalized)).slice(0, 6);
    }, [products, query, remoteProducts]);

    const validSlot = Number.isInteger(layerNumber) && layerNumber >= 1 && layerNumber <= layerCount
        && Number.isInteger(binNumber) && binNumber >= 1 && binNumber <= binCount && !layerAtCapacity;
    const saveAssignment = async () => {
        if (!canAssign || !validSlot || !shelf || !selectedProduct || assignmentInFlight.current || mutationLock?.current) {
            return;
        }
        assignmentInFlight.current = true;
        if (mutationLock) mutationLock.current = true;
        setIsSaving(true);
        try {
            const location = await assignProductLocation({
                aisle: shelf.aisle || 'A',
                binNumber,
                floor: shelf.floor || 1,
                layerNumber,
                productId: selectedProduct.id,
                productName: selectedProduct.name || '',
                shelfNumber: shelf.shelfNumber || 1,
                shelfObjectId: shelf.id,
                sku: selectedProduct.sku || '',
            }, layoutContext);
            if (!assignmentMounted.current) return;
            useLocator3DStore.getState().upsertProductLocation(location);
            onAssigned?.(location);
            success('Product location saved.');
            onClose();
        } catch (saveError) {
            if (assignmentMounted.current) error(saveError.message || 'Unable to save product location.');
        } finally {
            assignmentInFlight.current = false;
            if (mutationLock) mutationLock.current = false;
            if (assignmentMounted.current) setIsSaving(false);
        }
    };
    const removeAssignment = async (productId) => {
        if (!canAssign || !productId || assignmentInFlight.current || mutationLock?.current) return;
        assignmentInFlight.current = true;
        if (mutationLock) mutationLock.current = true;
        setIsSaving(true);
        try {
            const saved = await removeProductLocation(productId, layoutContext);
            if (!assignmentMounted.current) return;
            useLocator3DStore.getState().removeProductLocation(productId);
            onRemoved?.(saved);
            setPendingRemoval(null);
            if (String(selectedProduct?.id) === String(productId)) setSelectedProduct(null);
            success('Product removed from this shelf. The product remains in the catalog.');
        } catch (removeError) {
            if (assignmentMounted.current) error(removeError.message || 'Unable to remove the product location.');
        } finally {
            assignmentInFlight.current = false;
            if (mutationLock) mutationLock.current = false;
            if (assignmentMounted.current) setIsSaving(false);
        }
    };

    return (
        <Modal isOpen={isOpen} onClose={() => { if (!assignmentInFlight.current) onClose(); }} size="md" title={canAssign ? 'Assign product' : 'Shelf products'}>
            <div className="space-y-4">
                <div className="rounded-xl border border-blue-100 bg-blue-50 p-3">
                    <p className="text-sm font-bold text-blue-900">
                        Floor {shelf?.floor || 1} · Aisle {normalizeAisle(shelf?.aisle) || 'A'} · Shelf {shelf?.shelfNumber || 1}
                    </p>
                    <p className="mt-1 break-words text-xs text-slate-600">Shelf name: {shelf?.name || 'Shelf'}</p>
                    {shelf?.description && <p className="mt-2 text-xs text-slate-600">{shelf.description}</p>}
                </div>
                {canAssign && !selectedProduct && (
                <div>
                    <label className="text-sm font-bold text-slate-900" htmlFor="assignment-product">Step 1 of 2 · Find a product</label>
                    <input
                        ref={stepRef}
                        autoComplete="off"
                        className="mt-2 h-11 w-full rounded-xl border border-slate-200 bg-slate-50 px-3 text-sm font-medium text-slate-900 outline-none focus:border-blue-400 focus:bg-white"
                        id="assignment-product"
                        disabled={isSaving}
                        onChange={(event) => {
                            setQuery(event.target.value);
                            setSelectedProduct(null);
                        }}
                        placeholder="Search by part number or name"
                        value={query}
                    />
                    {results.length > 0 && !selectedProduct && (
                        <div className="mt-2 overflow-hidden rounded-xl border border-slate-200">
                            {results.map((product) => (
                                <button
                                    className="flex w-full items-center justify-between gap-3 border-b border-slate-100 px-3 py-2.5 text-left text-sm transition last:border-b-0 hover:bg-blue-50"
                                    key={product.id}
                                    disabled={isSaving}
                                    onClick={() => {
                                        setSelectedProduct(product);
                                        setQuery(getProductPartNumber(product) || product.name || '');
                                        const existing = productLocations.find((location) => location.productId === product.id && locationBelongsToShelf(location, shelf));
                                        setBinNumber(Number(existing?.binNumber) || null);
                                        setLayerNumber(Number(existing?.layerNumber) || null);
                                    }}
                                    type="button"
                                >
                                    <span className="min-w-0">
                                        <span className="block truncate font-mono text-xs font-bold text-slate-900">{getProductPartNumber(product) || 'No part number'}</span>
                                        <span className="mt-0.5 block truncate text-xs text-slate-600">{product.name || 'Unnamed product'}</span>
                                    </span>
                                </button>
                            ))}
                        </div>
                    )}
                    <p role="status" className="mt-2 text-xs text-slate-600">
                        {searchState === 'error' ? 'Could not search the full catalog. Check your connection and try again.'
                            : results.length ? 'Select a product to choose its location.'
                            : searchState === 'loading' ? 'Searching…'
                            : query.trim().length < 2 ? 'Type at least two characters to search the catalog.'
                            : 'No matches. Try a different part number or name.'}
                    </p>
                </div>
                )}
                {canAssign && selectedProduct && <>
                    <div className="flex items-center justify-between gap-3">
                        <div className="min-w-0 break-words">
                            <p className="font-mono text-xs font-bold text-blue-700">{getProductPartNumber(selectedProduct)}</p>
                            <p className="text-sm font-bold text-slate-900">{selectedProduct.name || 'Unnamed product'}</p>
                        </div>
                        <Button disabled={isSaving} onClick={() => {
                            setSelectedProduct(null);
                            setQuery('');
                            setLayerNumber(null);
                            setBinNumber(null);
                        }}>Change product</Button>
                    </div>
                    {previousLocation && <p className="text-xs text-slate-600">
                        Current location: {formatProductLocationLabel(previousLocation)}. Saving will replace this location.
                    </p>}
                    <div>
                        <h3 ref={stepRef} tabIndex={-1} className="text-sm font-bold text-slate-900 outline-none">Step 2 of 2 · Choose a layer and bin</h3>
                        <p className="mt-1 text-xs text-slate-600">Face the shelf. Layer 1 is at the bottom.</p>
                        <div className="mt-3 grid gap-1.5 rounded-xl border border-slate-200 bg-slate-50 p-2" role="group" aria-label="Layers">
                            {layers.map(({ layer, free, existingHere, full }) => {
                                const selected = layerNumber === layer;
                                return <Button key={layer} aria-label={`Layer ${layer}`} aria-pressed={selected}
                                    aria-describedby={`layer-capacity-${layer}`} disabled={isSaving || full}
                                    className="min-h-11 justify-between" tone={selected ? 'primary' : 'secondary'}
                                    onClick={() => {
                                        if (selected) return;
                                        setLayerNumber(layer);
                                        setBinNumber(null);
                                    }}>
                                    Layer {layer}{layer === 1 && ' (bottom)'}
                                    <span id={`layer-capacity-${layer}`} className="ml-auto font-medium">
                                        {full ? 'Full' : existingHere ? 'Current layer' : `${free} free`}
                                    </span>
                                </Button>;
                            })}
                        </div>
                    </div>
                    {layers.every(item => item.full) && (
                        <p role="status" className="text-sm text-amber-800">This shelf is full. Cancel and select another shelf.</p>
                    )}
                    {layerNumber && !layerAtCapacity && <fieldset>
                        <legend className="text-sm font-bold text-slate-900">Choose a bin on layer {layerNumber}</legend>
                        <p className="mt-1 text-xs text-slate-600">Count from left to right. Bins can hold multiple products.</p>
                        <div className="mt-2 grid grid-cols-4 gap-1.5 sm:grid-cols-6">
                            {Array.from({ length: binCount }, (_, index) => {
                                const bin = index + 1;
                                const count = assignedProducts.filter(item => Number(item.layerNumber) === layerNumber && Number(item.binNumber) === bin).length;
                                return <Button key={bin} disabled={isSaving} aria-label={`Bin ${bin}`}
                                    aria-pressed={binNumber === bin} aria-describedby={`bin-count-${bin}`}
                                    tone={binNumber === bin ? 'primary' : 'secondary'}
                                    className="min-w-0 flex-col gap-0.5 px-1 py-2" onClick={() => setBinNumber(bin)}>
                                    {bin}
                                    <span id={`bin-count-${bin}`} className="whitespace-nowrap text-[10px] font-medium">
                                        {count ? `${count} ${count === 1 ? 'item' : 'items'}` : 'Empty'}
                                    </span>
                                </Button>;
                            })}
                        </div>
                    </fieldset>}
                    {validSlot && <div role="status" className="rounded-xl border border-blue-200 bg-blue-50 p-3 text-sm text-blue-900">
                        <p className="font-bold">Review location</p>
                        <p className="mt-1">{formatProductLocationLabel({ floor: shelf?.floor, aisle: shelf?.aisle || 'A', shelfNumber: shelf?.shelfNumber || 1, layerNumber, binNumber })}</p>
                    </div>}
                </>}
                <details open={!canAssign || undefined} className="rounded-xl border border-slate-200 bg-slate-50 p-3">
                    <summary className="cursor-pointer text-xs font-semibold text-slate-600">Current shelf map ({assignedProducts.length})</summary>
                    <div className="mt-2 space-y-1.5">
                        {assignedProducts.map((location) => (
                            <div className="flex items-start justify-between gap-2 rounded-lg bg-white px-2 py-1.5" key={location.productId}>
                                <p className="min-w-0 text-xs font-semibold text-slate-600">
                                    {formatLocatedProductLabel(location, products.find((product) => String(product.id) === String(location.productId)))} · Layer {location.layerNumber || 'not confirmed'} · Bin {location.binNumber || '-'}
                                </p>
                                {canAssign && (pendingRemoval === location.productId ? (
                                    <span className="flex shrink-0 gap-1">
                                        <button className="text-xs font-bold text-red-700 hover:underline" disabled={isSaving} onClick={() => void removeAssignment(location.productId)} type="button">Remove</button>
                                        <button className="text-xs text-slate-500 hover:underline" onClick={() => setPendingRemoval(null)} type="button">Cancel</button>
                                    </span>
                                ) : (
                                    <button aria-label={`Remove ${formatLocatedProductLabel(location, products.find((product) => String(product.id) === String(location.productId)))} from shelf`} className="shrink-0 rounded p-1 text-slate-500 hover:bg-red-50 hover:text-red-700" disabled={isSaving} onClick={() => setPendingRemoval(location.productId)} title="Remove from shelf" type="button"><Trash2 className="h-3.5 w-3.5" /></button>
                                ))}
                            </div>
                        ))}
                        {!assignedProducts.length && <p className="text-xs text-slate-400">No products assigned yet.</p>}
                    </div>
                </details>
                <div className="flex justify-end gap-2 pt-1">
                    <Button disabled={isSaving} onClick={onClose}>Cancel</Button>
                    {canAssign && <Button disabled={!selectedProduct || !validSlot || isSaving} onClick={() => void saveAssignment()} tone="primary">
                        <Save className="h-4 w-4" />
                        {isSaving ? 'Saving…' : 'Save location'}
                    </Button>}
                </div>
            </div>
        </Modal>
    );
}

function useLocatorKeyboardShortcuts(onSaveLayout, enabled) {
    const { warning } = useToast();
    const activeTool = useLocator3DStore((state) => state.activeTool);
    const cancelWallDrawing = useLocator3DStore((state) => state.cancelWallDrawing);
    const clearSelection = useLocator3DStore((state) => state.clearSelection);
    const deleteSelectedObject = useLocator3DStore((state) => state.deleteSelectedObject);
    const duplicateSelectedObject = useLocator3DStore((state) => state.duplicateSelectedObject);
    const nudgeSelectedObjects = useLocator3DStore((state) => state.nudgeSelectedObjects);
    const redo = useLocator3DStore((state) => state.redo);
    const undo = useLocator3DStore((state) => state.undo);

    useEffect(() => {
        const onKeyDown = (event) => {
            if (!enabled || !useLocator3DStore.getState().isDesignMode) return;
            const tag = event.target?.tagName?.toLowerCase();
            const isEditing = tag === 'input' || tag === 'textarea' || tag === 'select';
            if (isEditing || event.target?.isContentEditable || event.target?.closest?.('[role="dialog"]')) return;

            if (event.key === 'Escape') {
                if (activeTool === 'draw-wall') {
                    cancelWallDrawing();
                } else {
                    clearSelection();
                }
                return;
            }
            if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
                event.preventDefault();
                onSaveLayout?.();
                return;
            }
            if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z' && !event.shiftKey) {
                event.preventDefault();
                undo();
                return;
            }
            if ((event.ctrlKey || event.metaKey) && (event.key.toLowerCase() === 'y' || (event.key.toLowerCase() === 'z' && event.shiftKey))) {
                event.preventDefault();
                redo();
                return;
            }
            if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'd' && !isEditing) {
                event.preventDefault();
                duplicateSelectedObject();
                return;
            }
            if ((event.key === 'Delete' || event.key === 'Backspace') && !isEditing) {
                event.preventDefault();
                if (deleteSelectedObject() === false) warning('Move the product mappings to another shelf before deleting this selection.');
                return;
            }
            if (event.key.startsWith('Arrow') && !isEditing) {
                event.preventDefault();
                nudgeSelectedObjects(event.key, event.shiftKey ? 4 : 1);
            }
        };

        window.addEventListener('keydown', onKeyDown);
        return () => window.removeEventListener('keydown', onKeyDown);
    }, [activeTool, cancelWallDrawing, clearSelection, deleteSelectedObject, duplicateSelectedObject, enabled, nudgeSelectedObjects, onSaveLayout, redo, undo, warning]);
}

export default function Locator3DAdmin() {
    const { error: showError, info, success, warning } = useToast();
    const authContext = useContext(AuthContext);
    const routeLocation = useLocation();
    const [searchParams] = useSearchParams();
    const productFromRoute = routeLocation.state?.product ?? null;
    const productId = searchParams.get('productId') || routeLocation.state?.productId || productFromRoute?.id || '';
    const productName = searchParams.get('name') || productFromRoute?.name || '';
    const productSku = searchParams.get('sku') || productFromRoute?.sku || '';

    const activeFloor = useLocator3DStore((state) => state.activeFloor);
    const defaultLayoutObjects = useLocator3DStore((state) => state.defaultLayoutObjects);
    const discardAutosave = useLocator3DStore((state) => state.discardAutosave);
    const discardUnsavedChanges = useLocator3DStore((state) => state.discardUnsavedChanges);
    const hasUnsavedChanges = useLocator3DStore((state) => state.hasUnsavedChanges);
    const loadLayoutData = useLocator3DStore((state) => state.loadLayoutData);
    const locateProduct = useLocator3DStore((state) => state.locateProduct);
    const markLayoutSaved = useLocator3DStore((state) => state.markLayoutSaved);
    const productLocations = useLocator3DStore((state) => state.productLocations);
    const recoverAutosave = useLocator3DStore((state) => state.recoverAutosave);
    const resetCurrentFloor = useLocator3DStore((state) => state.resetCurrentFloor);
    const resetToDefaultLayout = useLocator3DStore((state) => state.resetToDefaultLayout);
    const sceneObjects = useLocator3DStore((state) => state.sceneObjects);
    const setDesignMode = useLocator3DStore((state) => state.setDesignMode);
    const setProductLocations = useLocator3DStore((state) => state.setProductLocations);
    const setSelectedProductForLocation = useLocator3DStore((state) => state.setSelectedProductForLocation);

    const [autosaveSnapshot, setAutosaveSnapshot] = useState(null);
    const [assignmentShelf, setAssignmentShelf] = useState(null);
    const shelfPicker = useRef(null);
    const [isLoadingLayout, setIsLoadingLayout] = useState(false);
    const [isLoadingProducts, setIsLoadingProducts] = useState(false);
    const [isSavingLayout, setIsSavingLayout] = useState(false);
    const [layoutName, setLayoutName] = useState(LOCATOR_LAYOUT_NAME);
    const [currentLayout, setCurrentLayout] = useState(null);
    const [draftLayoutNames, setDraftLayoutNames] = useState([]);
    const [history, setHistory] = useState(null);
    const [selectedShelfLayer, setSelectedShelfLayer] = useState(null);
    const [readOnlyLayout, setReadOnlyLayout] = useState(null);
    const [layoutOptions, setLayoutOptions] = useState([LOCATOR_LAYOUT_NAME]);
    const [priorityLayoutName, setPriorityLayoutName] = useState('');
    const [locationNotice, setLocationNotice] = useState(EMPTY_LOCATION_NOTICE);
    const [pendingAction, setPendingAction] = useState(null);
    const [products, setProducts] = useState([]);
    const recentStock = useLocator3DStore((state) => state.recentlyReceivedStock);
    const [saveFailure, setSaveFailure] = useState(false);
    useEffect(() => {
        useLocator3DStore.getState().clearRecentlyReceivedStock();
        if (!authContext?.user?.id) return;
        try {
            const saved = JSON.parse(sessionStorage.getItem(`limen:received:${authContext.user.id}`) || 'null');
            if (saved?.items?.length && Date.now() - saved.savedAt < 86400000) useLocator3DStore.getState().setRecentlyReceivedStock(saved);
        } catch { /* Optional device-local handoff. */ }
    }, [authContext?.user?.id, currentLayout?.id]);
    const [viewMode, setViewMode] = useState('3d');
    const canvasShellRef = useRef(null);
    const saveInFlight = useRef(false);
    const loadSequence = useRef(0);
    const editorSessionRef = useRef(null);
    const canEditLayout = Boolean(authContext?.isAdmin);
    const recoveryUserId = authContext?.user?.id;

    useEffect(() => {
        if (getRecoveryContext()?.userId !== recoveryUserId) resetLocator3DStore();
        configureLocatorRecovery(null);
        return () => configureLocatorRecovery(null);
    }, [recoveryUserId]);

    useEffect(() => {
        const previous = getRecoveryContext();
        if (previous?.userId === recoveryUserId && previous?.layoutId && currentLayout?.id && previous.layoutId !== currentLayout.id && useLocator3DStore.getState().hasUnsavedChanges) writeLocatorRecovery(useLocator3DStore.getState().sceneObjects);
        configureLocatorRecovery(canEditLayout ? { userId: recoveryUserId, layoutId: currentLayout?.id, revision: currentLayout?.revision } : null);
        setAutosaveSnapshot(getLocatorAutosave());
    }, [canEditLayout, currentLayout?.id, currentLayout?.revision, recoveryUserId]);

    useEffect(() => {
        const onBeforeUnload = (event) => {
            if (!hasUnsavedChanges) {
                return;
            }
            event.preventDefault();
            event.returnValue = '';
        };
        window.addEventListener('beforeunload', onBeforeUnload);
        return () => window.removeEventListener('beforeunload', onBeforeUnload);
    }, [hasUnsavedChanges]);

    const continueWithEditableDraft = useCallback(async (publishedLayout, name, objects) => {
        try {
            const draft = await saveStoreLayout(objects, name, {
                layoutId: publishedLayout.id,
                expectedRevision: publishedLayout.revision,
            });
            setCurrentLayout(draft);
            setLayoutName(draft.layoutName || name);
            setProductLocations(draft.locations || []);
            setLayoutOptions((current) => [...new Set([draft.layoutName || name, ...current])]);
            setDraftLayoutNames((current) => [...new Set([draft.layoutName || name, ...current])]);
            markLayoutSaved();
            setAutosaveSnapshot(null);
            return true;
        } catch (error) {
            // Publishing has already committed. Keep that published revision intact
            // and leave the current scene available so the user can retry Save As.
            setCurrentLayout(publishedLayout);
            showError(`Published successfully, but a new editable draft could not be created. Your layout is still published. ${error.message || 'Use Save As to continue editing.'}`);
            return false;
        }
    }, [markLayoutSaved, setProductLocations, showError]);

    const handleSaveLayout = useCallback(async (name = layoutName, options = {}) => {
        if (!canEditLayout || saveInFlight.current) return false;
        if (readOnlyLayout) {
            warning('This is a read-only layout view. Return to the editor before saving changes.');
            return false;
        }
        if (isLoadingLayout) {
            warning('Wait for the saved layout to finish loading before saving.');
            return false;
        }
        const identifierIssue = validateShelfIdentifiers(sceneObjects)[0];
        if (identifierIssue) { warning(identifierIssue.message); return false; }
        saveInFlight.current = true;
        const safeName = String(name || LOCATOR_LAYOUT_NAME).trim() || LOCATOR_LAYOUT_NAME;
        const priority = options.priority === true;
        setIsSavingLayout(true);
        setSaveFailure(false);
        let followUpDraftCreated = true;
        try {
            // A saved, unchanged draft can be acknowledged/published directly.
            // Published layouts still require a new draft; save-as still writes.
            const unchangedDraft = currentLayout?.status === 'draft'
                && currentLayout.layoutName === safeName
                && !hasUnsavedChanges;
            let saved = unchangedDraft ? currentLayout : await saveStoreLayout(sceneObjects, safeName, {
                layoutId: currentLayout?.id, expectedRevision: currentLayout?.revision,
            });
            setCurrentLayout(saved);
            setProductLocations(saved?.locations || []);
            // Only acknowledge the snapshot that was actually sent to the server.
            if (useLocator3DStore.getState().sceneObjects === sceneObjects) {
                markLayoutSaved();
                setAutosaveSnapshot(null);
            }
            setLayoutName(safeName);
            setLayoutOptions((current) => [...new Set([safeName, ...current])]);
            if (priority) {
                try {
                    saved = await setStoreLayoutPriority(safeName, { layoutId: saved.id, expectedRevision: saved.revision });
                    setCurrentLayout(saved);
                    setPriorityLayoutName(safeName);
                    followUpDraftCreated = await continueWithEditableDraft(saved, safeName, sceneObjects);
                } catch (publishError) {
                    showError(`Draft saved, but publishing failed. ${publishError.message || 'Try Publish for staff again.'}`);
                    return false;
                }
            }
            if (priority && !followUpDraftCreated) return true;
            success(priority ? 'Layout published for staff. An editable draft copy is ready.' : 'Draft saved. Publish it when ready for staff.');
            return true;
        } catch (saveError) {
            setSaveFailure(true);
            showError(saveError.message || 'Could not save layout. Your changes remain open in this session.');
            return false;
        } finally {
            saveInFlight.current = false;
            setIsSavingLayout(false);
        }
    }, [canEditLayout, continueWithEditableDraft, currentLayout, hasUnsavedChanges, isLoadingLayout, layoutName, markLayoutSaved, readOnlyLayout, sceneObjects, setProductLocations, showError, success, warning]);

    const handleSetPriority = useCallback(async (name) => {
        if (!canEditLayout || saveInFlight.current) return;
        if (readOnlyLayout) {
            warning('Return to the editor before publishing a layout.');
            return;
        }
        if (hasUnsavedChanges || !currentLayout?.id) {
            warning('Save your draft before publishing.');
            return;
        }
        const safeName = String(name || '').trim();
        if (!safeName) {
            return;
        }
        saveInFlight.current = true;
        setIsSavingLayout(true);
        try {
            const saved = await setStoreLayoutPriority(safeName, { layoutId: currentLayout.id, expectedRevision: currentLayout.revision });
            setCurrentLayout(saved);
            setPriorityLayoutName(safeName);
            const followUpDraftCreated = await continueWithEditableDraft(saved, safeName, sceneObjects);
            if (!followUpDraftCreated) return;
            success(`“${safeName}” is published for staff. An editable draft copy is ready.`);
        } catch (priorityError) {
            showError(priorityError.message || 'Could not update the priority stockroom.');
        } finally {
            saveInFlight.current = false;
            setIsSavingLayout(false);
        }
    }, [canEditLayout, continueWithEditableDraft, currentLayout, hasUnsavedChanges, readOnlyLayout, sceneObjects, showError, success, warning]);

    const locateFromProduct = useCallback((product, locations = productLocations) => {
        const location = locations.find((item) => String(item.productId) === String(product.id)) ?? null;
        const details = resolveProductDetails({
            catalogProducts: products,
            fallbackProduct: product,
            location,
            productId: product.id,
            productName: product.name,
            productSku: product.sku,
        });
        setSelectedProductForLocation(details);

        if (!location) {
            locateProduct(null);
            setLocationNotice({
                message: 'This product has no saved shelf and bin location yet.',
                unassigned: details,
                tone: 'warning',
            });
            warning('This product does not have a saved 3D bin location yet.');
            return;
        }

        const shelf = getShelfObjectByLocation(location, useLocator3DStore.getState().sceneObjects);
        if (!shelf) {
            locateProduct(null);
            setLocationNotice({
                message: 'The saved location belongs to a shelf that is not in this layout.',
                tone: 'warning',
            });
            warning('This product location is not mapped to the current 3D layout.');
            return;
        }

        const mappedLocation = {
            ...location,
            floor: Number(location.floor || shelf.floor || 1),
            productName: details.name || location.productName,
            shelfObjectId: shelf.id || location.shelfObjectId,
            sku: details.sku || location.sku,
        };
        locateProduct(mappedLocation);
        setLocationNotice({
            message: 'Located ' + details.name + ' · ' + formatLocation(mappedLocation),
            tone: 'success',
        });
    }, [locateProduct, productLocations, products, setSelectedProductForLocation, warning]);

    const handleLoadLayout = useCallback(async (name = layoutName, discard = false, publishedOnly = false) => {
        if (readOnlyLayout) {
            warning('Return to the editor before loading another layout.');
            return;
        }
        const safeName = String(name || LOCATOR_LAYOUT_NAME).trim() || LOCATOR_LAYOUT_NAME;
        if (saveInFlight.current) return;
        if (useLocator3DStore.getState().hasUnsavedChanges && !discard) {
            setPendingAction({ type: 'load-layout', name: safeName });
            return;
        }
        const sequence = ++loadSequence.current;
        const startingObjects = useLocator3DStore.getState().sceneObjects;
        setIsLoadingLayout(true);
        try {
            const savedLayout = await loadStoreLayout(safeName, { publishedOnly });
            if (sequence !== loadSequence.current) return;
            if (startingObjects !== useLocator3DStore.getState().sceneObjects) {
                warning('Your layout changed while loading. Your current edits have been kept.');
                return;
            }
            if (savedLayout?.layoutData) {
                setCurrentLayout(savedLayout);
                loadLayoutData(savedLayout.layoutData);
                setLayoutName(savedLayout.layoutName || safeName);
                if (savedLayout.isPriority) {
                    setPriorityLayoutName(savedLayout.layoutName || safeName);
                }
            } else {
                setCurrentLayout(null);
                resetToDefaultLayout();
                markLayoutSaved();
                info('No saved layout was found. The protected default layout is shown.');
            }
            setProductLocations(savedLayout?.locations || []);
            setAutosaveSnapshot(null);
            setLocationNotice(EMPTY_LOCATION_NOTICE);
            success('3D layout loaded.');
        } catch (loadError) {
            showError(loadError.message || 'Could not load the 3D layout.');
        } finally {
            if (sequence === loadSequence.current) setIsLoadingLayout(false);
        }
    }, [info, layoutName, loadLayoutData, markLayoutSaved, readOnlyLayout, resetToDefaultLayout, setProductLocations, showError, success, warning]);

    const addedShelfMappings = useMemo(() => {
        const defaultIds = new Set(defaultLayoutObjects.map((object) => object.id));
        return productLocations.filter((location) => (
            location.shelfObjectId
            && !defaultIds.has(location.shelfObjectId)
            && (activeFloor ? Number(location.floor || 1) === activeFloor : true)
        ));
    }, [activeFloor, defaultLayoutObjects, productLocations]);

    const requestResetFloor = () => {
        if (addedShelfMappings.length) {
            setPendingAction({ count: addedShelfMappings.length, type: 'mapping-safety' });
            return;
        }
        setPendingAction({ type: 'reset-floor' });
    };

    const requestResetStockroom = () => {
        const defaultIds = new Set(defaultLayoutObjects.map((object) => object.id));
        const mappings = productLocations.filter((location) => location.shelfObjectId && !defaultIds.has(location.shelfObjectId));
        if (mappings.length) {
            setPendingAction({ count: mappings.length, type: 'mapping-safety' });
            return;
        }
        setPendingAction({ type: 'reset-all' });
    };

    const requestDeleteShelf = (shelf) => {
        const mappings = productLocations.filter((location) => locationBelongsToShelf(location, shelf));
        if (mappings.length) {
            setPendingAction({ count: mappings.length, shelf, type: 'delete-mapped-shelf' });
            return;
        }
        useLocator3DStore.getState().deleteSelectedObject();
    };

    const confirmPendingAction = async () => {
        const type = pendingAction?.type;
        const requestedLayout = pendingAction?.name;
        setPendingAction(null);
        if (type === 'load-layout') {
            await handleLoadLayout(requestedLayout, true);
            return;
        }
        if (type === 'reset-floor') {
            resetCurrentFloor();
            locateProduct(null);
            setLocationNotice(EMPTY_LOCATION_NOTICE);
            success('Current floor restored locally. Save when you are ready.');
            return;
        }
        if (type === 'reset-all') {
            resetToDefaultLayout();
            locateProduct(null);
            setLocationNotice(EMPTY_LOCATION_NOTICE);
            success('The protected default stockroom is restored locally. Save when you are ready.');
            return;
        }
        if (type === 'exit-save') {
            if (await handleSaveLayout()) {
                setDesignMode(false);
            }
            return;
        }
        if (type === 'exit-discard') {
            discardUnsavedChanges();
            setAutosaveSnapshot(null);
            setDesignMode(false);
            success('Unsaved layout changes discarded.');
        }
    };

    const exitDesignMode = () => {
        if (!hasUnsavedChanges) {
            setDesignMode(false);
            return;
        }
        setPendingAction({ type: 'exit' });
    };

    const enterDesignMode = async () => {
        if (saveInFlight.current) return;
        if (readOnlyLayout) {
            warning('This layout is read-only. Return to the editor to resume editing your draft.');
            return;
        }
        // Resume a known saved draft before editing the published model. Never
        // replace recovered/local edits or silently overwrite a newer draft.
        if (currentLayout?.status !== 'published' || hasUnsavedChanges
            || !draftLayoutNames.includes(layoutName)) {
            setDesignMode(true);
            return;
        }
        if (isLoadingLayout) return;
        const startingObjects = useLocator3DStore.getState().sceneObjects;
        const sequence = ++loadSequence.current;
        setIsLoadingLayout(true);
        try {
            const draft = await loadStoreLayout(layoutName);
            if (sequence !== loadSequence.current) return;
            if (startingObjects !== useLocator3DStore.getState().sceneObjects) {
                warning('Your current edits have been kept. Use Save As to keep a separate copy.');
            } else if (draft?.status === 'draft' && draft.layoutData) {
                setCurrentLayout(draft);
                loadLayoutData(draft.layoutData);
                setProductLocations(draft.locations || []);
                info('Resumed your saved draft. The published stockroom is unchanged.');
            }
            setDesignMode(true);
        } catch (error) {
            showError(error.message || 'Could not open the saved draft. Try Design Mode again.');
        } finally {
            if (sequence === loadSequence.current) setIsLoadingLayout(false);
        }
    };

    useEffect(() => {
        let active = true;
        const sequence = ++loadSequence.current;
        const startingObjects = useLocator3DStore.getState().sceneObjects;
        setIsLoadingProducts(true);
        setIsLoadingLayout(true);
        // Product lookup is independent of the model: slow/failed catalog requests
        // must not block viewing, editing, or saving the stockroom.
        let catalogProducts = [];
        void getProductCatalog({ pageSize: 20, includeCategories: false })
            .then((result) => {
                catalogProducts = result.products || [];
                if (active) setProducts(catalogProducts);
            })
            .catch(() => {
                if (active) showError('Product search is unavailable. The stockroom can still be viewed and edited. Reopen it to retry product loading.');
            })
            .finally(() => { if (active) setIsLoadingProducts(false); });
        void listStoreLayouts()
            .then(async (layouts) => {
                if (!active || sequence !== loadSequence.current) return;
                const priority = layouts.find((layout) => layout.isPriority)?.layoutName || '';
                const initialName = priority || LOCATOR_LAYOUT_NAME;
                setLayoutOptions([...new Set([LOCATOR_LAYOUT_NAME, ...layouts.map((layout) => layout.layoutName).filter(Boolean)])]);
                setDraftLayoutNames(layouts.filter((layout) => layout.status === 'draft').map((layout) => layout.layoutName));
                setPriorityLayoutName(priority);
                const savedLayout = await loadStoreLayout(initialName, { publishedOnly: Boolean(priority) });
                if (!active || sequence !== loadSequence.current) return;
                const current = useLocator3DStore.getState();
                const locations = savedLayout?.locations || [];
                setProductLocations(locations);
                setCurrentLayout(savedLayout);
                // Retain server identity/revision without replacing active local edits.
                if (current.hasUnsavedChanges || current.isDesignMode || current.sceneObjects !== startingObjects) return;
                if (savedLayout?.layoutData) {
                    loadLayoutData(savedLayout.layoutData);
                    // Loading the server snapshot must not erase a recoverable local draft.
                    setLayoutName(savedLayout.layoutName || initialName);
                }
                if (!productId) return;
                const product = resolveProductDetails({
                    catalogProducts: catalogProducts || [],
                    fallbackProduct: productFromRoute,
                    location: (locations || []).find((item) => String(item.productId) === String(productId)),
                    productId,
                    productName,
                    productSku,
                });
                const location = (locations || []).find((item) => String(item.productId) === String(product.id)) ?? null;
                const shelf = location ? getShelfObjectByLocation(location, useLocator3DStore.getState().sceneObjects) : null;
                if (location && shelf) {
                    locateProduct({ ...location, productName: product.name, shelfObjectId: shelf.id, sku: product.sku || location.sku });
                    setLocationNotice({ message: 'Located ' + product.name + ' · ' + formatLocation(location), tone: 'success' });
                } else {
                    locateProduct(null);
                    setSelectedProductForLocation(product);
                    setLocationNotice({
                        message: location ? 'The saved shelf is missing from this layout.' : product.name + ' has no saved shelf and bin location yet.',
                        unassigned: location ? null : product,
                        tone: 'warning',
                    });
                }
            })
            .catch((loadError) => {
                if (active) {
                    showError(loadError.message || 'Could not load the stockroom. Use saved layouts to retry.');
                }
            })
            .finally(() => {
                if (active) {
                    if (sequence === loadSequence.current) setIsLoadingLayout(false);
                }
            });
        return () => {
            active = false;
        };
    }, [loadLayoutData, locateProduct, productFromRoute, productId, productName, productSku, setProductLocations, setSelectedProductForLocation, showError]);

    useLocatorKeyboardShortcuts(() => void handleSaveLayout(), canEditLayout && !readOnlyLayout);

    const enterReadOnlyView = (layout, source = {}) => {
        if (!layout?.layoutData || readOnlyLayout) return;
        editorSessionRef.current = {
            currentLayout,
            layoutName,
            autosaveSnapshot,
            assignmentShelf,
            selectedShelfLayer,
            storeState: useLocator3DStore.getState(),
        };
        setReadOnlyLayout({ ...layout, ...source });
        loadLayoutData(layout.layoutData);
        setProductLocations(layout.locations || []);
        setDesignMode(false);
        setAssignmentShelf(null);
        setSelectedShelfLayer(null);
        setAutosaveSnapshot(null);
        setLocationNotice(EMPTY_LOCATION_NOTICE);
        setHistory(null);
    };

    const viewPublishedLayout = async () => {
        if (!priorityLayoutName || isLoadingLayout || readOnlyLayout) return;
        setIsLoadingLayout(true);
        try {
            const published = await loadStoreLayout(priorityLayoutName, { publishedOnly: true });
            if (!published || published.status !== 'published') {
                showError('There is no currently published stockroom layout to view.');
                return;
            }
            enterReadOnlyView(published, { viewKind: 'published' });
        } catch (error) { showError(error.message || 'Could not load the published layout.'); }
        finally { setIsLoadingLayout(false); }
    };

    const viewRevision = async (entry) => {
        if (!currentLayout?.id || !entry?.revision || isLoadingLayout || readOnlyLayout) return;
        setIsLoadingLayout(true);
        try {
            const revisionLayout = await getLayoutRevision(currentLayout.id, entry.revision);
            if (!revisionLayout?.layoutData) {
                showError('That saved revision could not be opened. Your draft has not changed.');
                return;
            }
            enterReadOnlyView(revisionLayout, {
                eventType: entry.event_type,
                viewKind: 'revision',
                viewedRevision: entry.revision,
            });
        } catch (error) { showError(error.message || 'Could not load this revision.'); }
        finally { setIsLoadingLayout(false); }
    };

    const returnToEditor = () => {
        const savedSession = editorSessionRef.current;
        if (!savedSession) {
            setReadOnlyLayout(null);
            return;
        }
        useLocator3DStore.setState(savedSession.storeState);
        setCurrentLayout(savedSession.currentLayout);
        setLayoutName(savedSession.layoutName);
        setAutosaveSnapshot(savedSession.autosaveSnapshot);
        setAssignmentShelf(savedSession.assignmentShelf);
        setSelectedShelfLayer(savedSession.selectedShelfLayer);
        editorSessionRef.current = null;
        setReadOnlyLayout(null);
    };

    const handleLayerSelect = (shelf, layerNumber) => {
        if (!useLocator3DStore.getState().isDesignMode || readOnlyLayout) return;
        useLocator3DStore.getState().selectObject(shelf.id, { allowLocked: true });
        setSelectedShelfLayer({ shelfId: shelf.id, layerNumber });
    };

    const showHistory = async () => {
        if (!currentLayout?.id || readOnlyLayout) return;
        try {
            setHistory(await getLayoutHistory({ layoutId: currentLayout.id }) || []);
        } catch (error) { showError(error.message); }
    };
    const restoreRevision = async (revision) => {
        if (!currentLayout?.id || saveInFlight.current || hasUnsavedChanges || readOnlyLayout) return;
        const confirmed = window.confirm(`Restore Revision ${revision} as a separate draft? Your current draft and the published layout will remain unchanged.`);
        if (!confirmed) return;
        const stamp = Date.now().toString(36);
        const restoredName = `${String(layoutName || LOCATOR_LAYOUT_NAME).slice(0, 58)} (restored R${revision}-${stamp})`.slice(0, 100);
        saveInFlight.current = true;
        setIsSavingLayout(true);
        try {
            const restored = await restoreLayoutRevision({
                layoutId: currentLayout.id,
                expectedRevision: currentLayout.revision,
                restoreRevision: revision,
                name: restoredName,
            });
            setCurrentLayout(restored);
            setLayoutName(restored.layoutName || restoredName);
            setLayoutOptions((current) => [...new Set([restored.layoutName || restoredName, ...current])]);
            setDraftLayoutNames((current) => [...new Set([restored.layoutName || restoredName, ...current])]);
            loadLayoutData(restored.layoutData);
            setProductLocations(restored.locations || []);
            markLayoutSaved();
            setHistory(null);
            success(`Revision ${revision} restored as a separate draft. Review it before publishing.`);
        } catch (error) { showError(error.message); }
        finally { saveInFlight.current = false; setIsSavingLayout(false); }
    };

    const pendingTitle = pendingAction?.type === 'load-layout' ? 'Load a different layout?'
        : pendingAction?.type === 'exit'
        ? 'Save layout changes?'
        : pendingAction?.type === 'reset-floor'
            ? 'Reset Floor ' + activeFloor + '?'
            : pendingAction?.type === 'reset-all'
                ? 'Reset entire stockroom?'
                : pendingAction?.type === 'delete-mapped-shelf'
                    ? 'Delete ' + (pendingAction?.shelf?.name || 'shelf') + '?'
                    : 'Product locations need attention';
    const visibleLayout = readOnlyLayout || currentLayout;
    const readOnlyReturnLabel = currentLayout?.status === 'draft' ? 'Return to Current Draft' : 'Back to Editor';

    return (
        <div className="locator-workspace min-w-0 space-y-4 bg-primary-50 p-3 text-slate-950 sm:p-5 lg:p-6">
            <StockroomHeader
                canEditLayout={canEditLayout && !readOnlyLayout}
                hasUnsavedChanges={hasUnsavedChanges}
                isLoadingProducts={isLoadingProducts}
                isSaving={isSavingLayout}
                layoutName={readOnlyLayout?.layoutName || layoutName}
                layoutOptions={layoutOptions}
                priorityLayoutName={visibleLayout?.status === 'published' || readOnlyLayout?.viewKind === 'published' ? priorityLayoutName : ''}
                readOnlyView={Boolean(readOnlyLayout)}
                onSetPriority={(name) => void handleSetPriority(name)}
                locationNotice={locationNotice}
                onExitDesignMode={exitDesignMode}
                onReturnToEditor={returnToEditor}
                onLoadLayout={(name) => void handleLoadLayout(name)}
                onEnterDesignMode={() => void enterDesignMode()}
                onLocateProduct={locateFromProduct}
                onSaveLayout={(name, options) => void handleSaveLayout(name, options)}
                viewMode={viewMode}
                onViewModeChange={setViewMode}
                productLocations={productLocations}
                products={products}
                sceneObjects={sceneObjects}
            />

            {readOnlyLayout && <section aria-label="Read-only layout view" className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-blue-200 bg-blue-50 px-4 py-3">
                <div>
                    <p className="text-sm font-bold text-blue-950">
                        {readOnlyLayout.viewKind === 'revision'
                            ? `Viewing historical Revision ${readOnlyLayout.viewedRevision} · read-only`
                            : `Viewing published layout · Revision ${readOnlyLayout.revision} · read-only`}
                    </p>
                    <p className="mt-1 text-xs text-blue-800">Your editor session is preserved. This view cannot change the saved draft or published layout.</p>
                </div>
                <Button onClick={returnToEditor} tone="primary">{readOnlyReturnLabel}</Button>
            </section>}

            {locationNotice.unassigned && !isLoadingLayout && (
                <section className="flex flex-wrap items-center gap-3 rounded-xl border border-amber-200 bg-amber-50 p-4">
                    <div className="min-w-0 flex-1 basis-56">
                        <h2 className="break-words text-sm font-bold text-amber-900">
                            Location not set · {locationNotice.unassigned.sku} {locationNotice.unassigned.name}
                        </h2>
                        <p className="mt-1 text-sm text-slate-700">
                            {!canEditLayout ? 'Ask an administrator to assign this product to a shelf.'
                                : readOnlyLayout || !currentLayout?.id ? 'Open an editable stockroom layout to assign this product.'
                                : hasUnsavedChanges ? 'Save your layout changes before assigning this product.'
                                : 'Choose a shelf below or select one on the map, then pick a layer and bin.'}
                        </p>
                    </div>
                    {canEditLayout && !readOnlyLayout && currentLayout?.id && !hasUnsavedChanges && (
                        <Button tone="primary" disabled={isSavingLayout} onClick={() => {
                            setSelectedProductForLocation(locationNotice.unassigned);
                            const picker = shelfPicker.current;
                            picker?.focus();
                            picker?.scrollIntoView?.({ block: 'center' });
                            try { picker?.showPicker?.(); } catch { /* Keyboard selection remains available. */ }
                        }}>Set location</Button>
                    )}
                </section>
            )}
            <div className="flex flex-wrap items-end gap-3 rounded-xl border border-slate-200 bg-white p-3">
                <label className="min-w-0 flex-1 text-xs font-bold text-slate-600">Open shelf / assign location
                    <select ref={shelfPicker} aria-label="Choose shelf for assignment" className="mt-1 min-h-11 w-full rounded-lg border border-slate-200 bg-white px-3 text-sm" disabled={Boolean(readOnlyLayout)} value="" onChange={(e) => setAssignmentShelf(sceneObjects.find((o) => o.id === e.target.value) || null)}>
                        <option value="">Choose floor, aisle and shelf…</option>{sceneObjects.filter(isShelfObject).map((o) => <option key={o.id} value={o.id}>Floor {o.floor} · Aisle {o.aisle} · Shelf {o.shelfNumber} — {o.name}</option>)}
                    </select>
                </label>
                <span role="status" className="text-sm font-semibold text-slate-700">{readOnlyLayout ? 'Read-only view — changes are disabled' : isSavingLayout ? 'Saving...' : saveFailure ? 'Save Failed — Changes Preserved' : hasUnsavedChanges ? 'Unsaved Changes — recovery copy on this device' : currentLayout?.status === 'published' ? 'Published' : 'Draft Saved'}</span>
            </div>
            {recentStock?.items?.length > 0 && <details className="rounded-xl border border-emerald-200 bg-emerald-50 p-3" open={searchParams.get('received') === '1' || undefined}><summary className="cursor-pointer text-sm font-bold">Recently received · {recentStock.items.length} products</summary><div className="mt-2 grid gap-2 sm:grid-cols-2">{recentStock.items.map((item) => <button key={item.productId || item.partNumber} className="min-h-14 rounded-xl border border-emerald-100 bg-white p-3 text-left" onClick={() => { const product = { id: item.productId, sku: item.partNumber, name: item.description }; setSelectedProductForLocation(product); void locateFromProduct(product); }}><strong className="block break-all font-mono text-xs">{item.partNumber} · +{item.quantity}</strong><span className="block text-sm">{item.description}</span><span className="text-xs text-emerald-800">{productLocations.some((x) => x.productId === item.productId) ? 'Location assigned' : 'Not assigned — choose a shelf above'}</span></button>)}</div></details>}
            {visibleLayout && (
                <div className="flex flex-wrap items-center gap-3 rounded-xl border border-slate-200 bg-white px-4 py-3 text-sm">
                    <span className="font-semibold text-slate-800">{readOnlyLayout ? (readOnlyLayout.viewKind === 'revision' ? 'Historical revision' : 'Published for staff') : currentLayout.status === 'published' ? 'Published for staff' : 'Design draft'} · Revision {visibleLayout.revision}</span>
                    {canEditLayout && !readOnlyLayout && <>
                        <Button disabled={isSavingLayout || isLoadingLayout} onClick={() => void showHistory()}>Version history</Button>
                        {currentLayout.status !== 'published' && priorityLayoutName && <Button disabled={isSavingLayout || isLoadingLayout} onClick={() => void viewPublishedLayout()}>View published layout</Button>}
                        {currentLayout.status !== 'published' && <Button disabled={isSavingLayout || hasUnsavedChanges} onClick={() => void handleSetPriority(layoutName)} tone="primary">Publish for staff</Button>}
                        {hasUnsavedChanges && <span className="text-slate-600">Save changes before publishing or assigning products.</span>}
                    </>}
                </div>
            )}
            <Modal isOpen={history !== null} onClose={() => setHistory(null)} title="Layout version history">
                <p className="mb-4 text-sm text-slate-600">View a saved revision without changing the editor. Restore creates a separate draft; it does not overwrite this draft or the published layout.</p>
                {hasUnsavedChanges && <p role="status" className="mb-3 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">Save or discard your current changes before restoring a revision.</p>}
                <div className="max-h-80 space-y-2 overflow-y-auto">
                    {(history || []).map((entry) => (
                        <div key={entry.revision} className="flex items-center justify-between gap-3 rounded-lg border border-slate-200 p-3">
                            <div><p className="font-semibold">Revision {entry.revision} · {entry.event_type === 'published' ? 'Published' : entry.event_type === 'updated' ? 'Updated' : entry.event_type === 'archived' ? 'Updated' : 'Draft'}</p><p className="text-xs text-slate-500">{new Date(entry.created_at).toLocaleString()}</p></div>
                            <div className="flex shrink-0 gap-2">
                                <Button disabled={isSavingLayout || isLoadingLayout} onClick={() => void viewRevision(entry)}>View Revision</Button>
                                <Button disabled={isSavingLayout || isLoadingLayout || hasUnsavedChanges} onClick={() => void restoreRevision(entry.revision)}>Restore as Draft</Button>
                            </div>
                        </div>
                    ))}
                    {!history?.length && <p>No saved revisions yet.</p>}
                </div>
            </Modal>
            <AutosaveRecoveryBanner
                onDiscard={() => {
                    discardAutosave();
                    setAutosaveSnapshot(null);
                }}
                onRecover={() => {
                    if (autosaveSnapshot?.revision !== currentLayout?.revision && !window.confirm('This recovery copy is based on a different saved revision. Recover it for comparison? Review and reconcile its changes before saving.')) return;
                    if (recoverAutosave()) {
                        setAutosaveSnapshot(null);
                        info('Unsaved 3D layout recovered locally.');
                    }
                }}
                snapshot={autosaveSnapshot}
            />
            {autosaveSnapshot && autosaveSnapshot.revision !== currentLayout?.revision && <p className="text-sm text-amber-800">This recovery copy is based on an older revision. Compare it with the saved design before publishing.</p>}
            <LocatedProductNote notice={locationNotice} onFit={() => setViewMode('3d')} />

            <DesignToolbar
                    isSaving={isSavingLayout}
                    onDiscardChanges={() => {
                        discardUnsavedChanges();
                        setAutosaveSnapshot(null);
                        success('Unsaved layout changes discarded.');
                    }}
                    onOpenAssignment={setAssignmentShelf}
                    onRequestDelete={requestDeleteShelf}
                    onRequestResetFloor={requestResetFloor}
                    onRequestResetStockroom={requestResetStockroom}
                    onSave={() => void handleSaveLayout()}
                />
            <div className="locator-canvas-layout">
            <main
                aria-label="3D stockroom canvas"
                className="locator-canvas relative min-w-0 overflow-hidden rounded-2xl border border-slate-200 bg-slate-100 shadow-sm"
                ref={canvasShellRef}
            >
                {viewMode === '2d'
                    ? <StockroomFloorPlan onShelfClick={readOnlyLayout ? undefined : setAssignmentShelf} />
                    : <Suspense fallback={<p role="status" className="p-6">Opening 3D stockroom… You can use the shelf selector while it loads.</p>}><Locator3DScene onShelfClick={readOnlyLayout ? undefined : setAssignmentShelf} onLayerSelect={handleLayerSelect} /></Suspense>}
                {viewMode === '3d' && <FloorInfo />}
                <ViewportControls canvasShellRef={canvasShellRef} viewMode={viewMode} />
                {isLoadingLayout && (
                    <div aria-live="polite" className="pointer-events-none absolute inset-0 z-40 flex items-center justify-center bg-slate-950/35 backdrop-blur-sm" role="status">
                        <div className="flex items-center gap-3 rounded-2xl bg-white px-5 py-4 text-sm font-semibold text-slate-700 shadow-xl">
                            <LoaderCircle className="h-5 w-5 animate-spin text-blue-600" />
                            Loading stockroom…
                        </div>
                    </div>
                )}
                {isSavingLayout && (
                    <div aria-live="polite" className="pointer-events-none absolute left-3 top-3 z-40" role="status">
                        <div className="flex items-center gap-3 rounded-xl border border-slate-200 bg-white px-4 py-3 text-sm font-semibold text-slate-700 shadow-sm">
                            <LoaderCircle className="h-5 w-5 animate-spin text-blue-600" />
                            Saving stockroom design…
                        </div>
                    </div>
                )}
                {viewMode === '3d' && <div className="pointer-events-none absolute bottom-4 right-4 z-10 hidden rounded-lg bg-white/90 px-3 py-2 text-[11px] font-medium text-slate-600 backdrop-blur sm:block">Drag to rotate · Pinch or scroll to zoom</div>}
            </main>
                <ShelfInspector onLayerSelect={handleLayerSelect} onOpenAssignment={readOnlyLayout ? undefined : setAssignmentShelf} productLocations={productLocations} products={products} selectedShelfLayer={selectedShelfLayer} />
            </div>

            <SummaryCards />

            <ProductAssignmentModal
                canAssign={canEditLayout && !readOnlyLayout && !hasUnsavedChanges && !isLoadingLayout && !isSavingLayout && Boolean(currentLayout?.id)}
                mutationLock={saveInFlight}
                layoutContext={{ layoutId: currentLayout?.id, expectedRevision: currentLayout?.revision }}
                isOpen={Boolean(assignmentShelf)}
                onAssigned={(location) => {
                    locateProduct(location);
                    setCurrentLayout((layout) => ({ ...layout, revision: location.layoutRevision,
                        locations: [...(layout?.locations || []).filter((item) => item.productId !== location.productId), location],
                    }));
                    setLocationNotice({ message: 'Mapped ' + (location.productName || 'product') + ' · ' + formatLocation(location), tone: 'success' });
                }}
                onRemoved={(layout) => {
                    locateProduct(null);
                    setProductLocations(layout.locations || []);
                    setCurrentLayout(layout);
                    setLocationNotice({ message: 'Product location removed from this shelf.', tone: 'success' });
                }}
                onClose={() => setAssignmentShelf(null)}
                products={products}
                shelf={assignmentShelf}
            />

            <Modal
                closeOnBackdrop={pendingAction?.type !== 'exit'}
                isOpen={Boolean(pendingAction)}
                onClose={() => setPendingAction(null)}
                title={pendingTitle}
                footer={pendingAction?.type === 'exit' ? (
                    <div className="flex flex-wrap justify-end gap-2">
                        <Button onClick={() => setPendingAction(null)}>Cancel</Button>
                        <Button onClick={() => { discardUnsavedChanges(); setAutosaveSnapshot(null); setDesignMode(false); setPendingAction(null); }} tone="danger">Discard</Button>
                        <Button disabled={isSavingLayout} onClick={async () => { if (await handleSaveLayout()) { setDesignMode(false); setPendingAction(null); } }} tone="primary">Save & Exit</Button>
                    </div>
                ) : pendingAction?.type === 'mapping-safety' || pendingAction?.type === 'delete-mapped-shelf' ? (
                    <div className="flex justify-end gap-2">
                        <Button onClick={() => setPendingAction(null)}>Cancel</Button>
                        <Button onClick={() => {
                            setPendingAction(null);
                            warning('Move the listed product mappings to a different shelf before changing this structure.');
                        }}
                        tone="primary"
                        >
                            Move Products First
                        </Button>
                    </div>
                ) : (
                    <div className="flex justify-end gap-2">
                        <Button onClick={() => setPendingAction(null)}>Cancel</Button>
                        <Button onClick={() => void confirmPendingAction()} tone="danger">
                            {pendingAction?.type === 'load-layout' ? 'Discard edits & load' : pendingAction?.type === 'reset-floor' ? 'Reset Floor' : 'Reset Stockroom'}
                        </Button>
                    </div>
                )}
            >
                {pendingAction?.type === 'load-layout' ? <p className="text-sm leading-6 text-slate-600">Loading “{pendingAction.name}” will replace your unsaved layout edits. Cancel to keep working or save them first.</p> : pendingAction?.type === 'exit' ? (
                    <p className="text-sm leading-6 text-slate-600">Your current layout edits are local and unsaved. Product, inventory, and business records will not be affected.</p>
                ) : pendingAction?.type === 'mapping-safety' ? (
                    <div className="flex gap-3 text-sm leading-6 text-slate-600">
                        <AlertTriangle className="mt-1 h-5 w-5 shrink-0 text-amber-600" />
                        <p>{pendingAction.count} product mapping{pendingAction.count === 1 ? '' : 's'} belong to shelves added outside the protected default layout. Reassign those products before reset so no saved location becomes orphaned.</p>
                    </div>
                ) : pendingAction?.type === 'delete-mapped-shelf' ? (
                    <div className="flex gap-3 text-sm leading-6 text-slate-600">
                        <AlertTriangle className="mt-1 h-5 w-5 shrink-0 text-amber-600" />
                        <p>This shelf contains {pendingAction.count} mapped product{pendingAction.count === 1 ? '' : 's'}. Reassign them first; the editor will not silently delete any product-location mapping.</p>
                    </div>
                ) : (
                    <p className="text-sm leading-6 text-slate-600">
                        {pendingAction?.type === 'reset-floor'
                            ? 'This restores only the active floor to the protected default layout. Other floors and all business data remain unchanged.'
                            : 'This restores all 3D layout objects to the protected default. Products, inventory, users, sales, and all other business data remain unchanged.'}
                    </p>
                )}
            </Modal>
        </div>
    );
}
