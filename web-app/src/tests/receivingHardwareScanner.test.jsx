import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import ReceiveStock from '../modules/inventory/pages/ReceiveStock';

const api = vi.hoisted(() => ({ findProduct: vi.fn(), getProductCatalog: vi.fn(), getSuppliers: vi.fn(), receiveInventoryBatch: vi.fn() }));
vi.mock('../services/catalogApi', () => api);
vi.mock('../store/useDataStore', () => ({ default: { getState: () => ({ findProduct: api.findProduct }) } }));
vi.mock('../context/useAuth', () => ({ useAuth: () => ({ user: { id: 'inventory-test', role: 'stock_clerk' } }) }));
vi.mock('../context/ThemeContext', () => ({ useTheme: () => ({ sidebarCollapsed: false }) }));
vi.mock('../components/ui/CameraScannerModal', () => ({ default: () => null }));
vi.mock('../modules/inventory/components/ReceivedStockHandoff', () => ({ default: () => null }));
vi.mock('../modules/locator3d/store/useLocator3DStore', () => ({ useLocator3DStore: { getState: () => ({}) } }));

const part = { id: 'egr-valve', name: 'EGR Valve', sku: '1582A483', stock: 4 };
const barcode = '001582A4830001';
const mount = () => render(<MemoryRouter><ReceiveStock /></MemoryRouter>);
const scan = (code, target = document.body) => act(async () => {
  for (const key of [...code, 'Enter']) fireEvent.keyDown(target, { key });
});

beforeEach(() => {
  vi.resetAllMocks();
  localStorage.clear();
  api.getSuppliers.mockResolvedValue([]);
  api.findProduct.mockResolvedValue(part);
  api.getProductCatalog.mockResolvedValue({ products: [part] });
});
afterEach(cleanup);

it('fills Add products from a physical scan without focus and waits for the clerk to add the result', async () => {
  mount();
  await scan(barcode);
  const result = await screen.findByRole('button', { name: /EGR Valve/ });
  expect(api.findProduct).toHaveBeenCalledExactlyOnceWith(barcode, { throwOnError: true });
  expect(screen.getByLabelText('Search receiving products').value).toBe('1582A483');
  expect(screen.getByRole('heading', { name: 'Receiving list · 0 products' })).toBeTruthy();
  expect(api.receiveInventoryBatch).not.toHaveBeenCalled();

  fireEvent.change(screen.getByLabelText('Quantity to add'), { target: { value: '3' } });
  fireEvent.click(result);
  expect(screen.getByRole('heading', { name: 'Receiving list · 1 products' })).toBeTruthy();
  expect(screen.getByLabelText('Add quantity').value).toBe('3');
  expect(api.receiveInventoryBatch).not.toHaveBeenCalled();
});

it('handles Enter only once when a scanner fires inside the product field', async () => {
  mount();
  const search = screen.getByLabelText('Search receiving products');
  search.focus();
  fireEvent.change(search, { target: { value: barcode } });
  await scan(barcode, search);

  await screen.findByRole('button', { name: /EGR Valve/ });
  expect(api.findProduct).toHaveBeenCalledTimes(1);
  expect(api.getProductCatalog).not.toHaveBeenCalled();
  expect(screen.getByRole('heading', { name: 'Receiving list · 0 products' })).toBeTruthy();
});

it('preserves manual Enter and does not intercept input in receipt details', async () => {
  mount();
  const reference = screen.getByLabelText('Reference number (Optional)');
  reference.focus();
  await scan('REF54321', reference);
  expect(api.findProduct).not.toHaveBeenCalled();
  expect(document.activeElement).toBe(reference);

  const search = screen.getByLabelText('Search receiving products');
  fireEvent.change(search, { target: { value: part.sku } });
  fireEvent.keyDown(search, { key: 'Enter' });
  await screen.findByRole('heading', { name: 'Receiving list · 1 products' });
  expect(api.getProductCatalog).toHaveBeenCalledWith(expect.objectContaining({ q: part.sku }));
  expect(api.receiveInventoryBatch).not.toHaveBeenCalled();
});

it('keeps the latest scan and reports an unrecognized barcode without changing the draft', async () => {
  let finishFirst;
  api.findProduct.mockImplementationOnce(() => new Promise((resolve) => { finishFirst = resolve; })).mockResolvedValueOnce(null);
  mount();
  await scan(barcode);
  await scan('UNKNOWN123');
  await screen.findByText(/No part matches this barcode/);
  await act(async () => { finishFirst(part); });
  expect(screen.getByLabelText('Search receiving products').value).toBe('UNKNOWN123');
  expect(screen.queryByRole('button', { name: /EGR Valve/ })).toBeNull();
});

it('ignores scans when a submitted receipt is locked for confirmation', async () => {
  localStorage.setItem('limen:receiving:v1:inventory-test', JSON.stringify({ version: 1, items: [], submitted: true, notes: '', referenceNumber: '', receivedDate: '2026-12-01', supplierId: '' }));
  mount();
  await waitFor(() => expect(screen.getByLabelText('Search receiving products').disabled).toBe(true));
  await scan(barcode);
  expect(api.findProduct).not.toHaveBeenCalled();
});
