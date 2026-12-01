import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import InventoryList from '../modules/inventory/pages/InventoryList';

const api = vi.hoisted(() => ({
  findProduct: vi.fn(), catalog: vi.fn(), getProductStockHistory: vi.fn(),
  getRetailPriceListVersions: vi.fn(), getRetailPriceListVersionItems: vi.fn(), loadStoreLayout: vi.fn(),
  success: vi.fn(), error: vi.fn(),
}));
const part = { id: 'part-a', sku: '1582A483', name: 'EGR Valve', stock: 2, price: 100 };
const formatWithSuffix = '1582A483 0001';
vi.mock('../context/useAuth', () => ({ useAuth: () => ({ isAdmin: true, user: { id: 'inventory-test', role: 'admin' } }) }));
vi.mock('../components/ui/Toast', () => ({ useToast: () => ({ success: api.success, error: api.error }) }));
vi.mock('../services/catalogApi', () => api);
vi.mock('../hooks/useProductCatalog', () => ({ default: (options) => api.catalog(options) }));
vi.mock('../store/useDataStore', () => ({ default: (selector) => selector({ findProduct: api.findProduct }) }));
vi.mock('../modules/inventory/hooks/useInventorySummary', () => ({ default: () => ({ summary: null, loading: true }) }));
vi.mock('../components/ui/CameraScannerModal', () => ({ default: () => null }));
vi.mock('../modules/inventory/components/ProductLabelPreviewModal', () => ({ default: ({ isOpen }) => isOpen ? <div role="dialog">Inventory preview</div> : null }));
vi.mock('../modules/inventory/components/ProductCard', () => ({ default: ({ product }) => <div>Inventory part: {product.sku}</div> }));
vi.mock('../modules/locator3d/services/locator3DApi', () => ({ loadStoreLayout: api.loadStoreLayout, assignProductLocation: vi.fn(), removeProductLocation: vi.fn() }));

const mount = () => render(<MemoryRouter><InventoryList /></MemoryRouter>);
const searchBox = () => screen.getByRole('textbox', { name: 'Search inventory parts' });
const scan = (code, node = document.body) => act(async () => {
  for (const key of [...code, 'Enter']) fireEvent.keyDown(node, { key });
});
beforeEach(() => {
  vi.resetAllMocks();
  api.findProduct.mockResolvedValue(part);
  api.catalog.mockImplementation(({ searchQuery, page }) => ({
    products: searchQuery === part.sku || searchQuery === 'EGR Valve' ? [part] : [],
    categories: [], pagination: { page, totalPages: 1, totalCount: 1 }, loading: false,
  }));
  api.getProductStockHistory.mockResolvedValue([]);
  api.getRetailPriceListVersions.mockResolvedValue([{ id: 'default-2026', versionYear: 2026, effectiveFrom: '2026-10-01', isActive: true }]);
  api.getRetailPriceListVersionItems.mockResolvedValue([]);
  api.loadStoreLayout.mockResolvedValue({ locations: [], layoutData: { objects: [] } });
});
afterEach(cleanup);

it('fills Inventory search from a physical scan without needing to focus the field', async () => {
  mount();
  await scan(formatWithSuffix);
  await screen.findByText(`Inventory part: ${part.sku}`);
  expect(api.findProduct).toHaveBeenCalledExactlyOnceWith('1582A4830001', { throwOnError: true });
  expect(searchBox().value).toBe(part.sku);
  expect(screen.queryByRole('dialog')).toBeNull();
  await waitFor(() => expect(api.getRetailPriceListVersionItems).toHaveBeenCalledWith('default-2026', { skus: [part.sku] }));
});

it('looks up a label pasted with spaces and a suffix even without Enter', async () => {
  mount();
  fireEvent.change(searchBox(), { target: { value: formatWithSuffix } });
  await screen.findByText(`Inventory part: ${part.sku}`);
  expect(searchBox().value).toBe(part.sku);
  expect(api.findProduct).toHaveBeenCalledTimes(1);
});

it('does not open the manual preview when the scanner sends Enter in the field', async () => {
  mount();
  const field = searchBox();
  field.focus();
  fireEvent.change(field, { target: { value: formatWithSuffix } });
  await scan(formatWithSuffix, field);
  await screen.findByText(`Inventory part: ${part.sku}`);
  expect(api.findProduct).toHaveBeenCalledTimes(1);
  expect(api.getProductStockHistory).not.toHaveBeenCalled();
});

it('does not replace a newer typed search when an earlier scan finishes', async () => {
  let finish;
  api.findProduct.mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
  mount();
  await scan(formatWithSuffix);
  fireEvent.change(searchBox(), { target: { value: 'EGR Valve' } });
  await act(async () => { finish(part); });
  expect(searchBox().value).toBe('EGR Valve');
  expect(api.findProduct).toHaveBeenCalledTimes(1);
});

it('keeps an exact part number that legitimately ends in 0001', async () => {
  api.findProduct.mockResolvedValue({ id: 'exact', sku: '1582A4830001', name: 'Different part' });
  mount();
  await scan('1582A4830001');
  await waitFor(() => expect(api.findProduct).toHaveBeenCalledWith('1582A4830001', { throwOnError: true }));
  expect(searchBox().value).toBe('1582A4830001');
});
