import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import MainLayout from '../components/layout/MainLayout';
import PriceListManager from '../modules/inventory/pages/PriceListManager';

const api = vi.hoisted(() => ({
  getRetailPriceListVersions: vi.fn(), uploadRetailPriceList: vi.fn(),
  previewRetailPriceListUpload: vi.fn(), importRetailPriceListUpload: vi.fn(),
  error: vi.fn(), success: vi.fn(), role: 'admin',
}));
vi.mock('../services/catalogApi', () => api);
vi.mock('../components/ui/Toast', () => ({ useToast: () => ({ error: api.error, success: api.success }) }));
vi.mock('../context/useAuth', () => ({ useAuth: () => ({ user: { role: api.role }, isAuthenticated: true }) }));
vi.mock('../context/ThemeContext', () => ({ useTheme: () => ({ sidebarCollapsed: false }) }));
vi.mock('../components/layout/Sidebar', () => ({ default: () => null }));
vi.mock('../components/layout/Header', () => ({ default: () => null }));

const workbook = new File(['SKU,SRP\nX1,50'], 'Dealer-February-2024.csv', { type: 'text/csv' });
const mount = (path = '/inventory/pricelists') => render(
  <MemoryRouter initialEntries={[path]}>
    <Routes>
      <Route element={<MainLayout />}>
        <Route path="/inventory/pricelists" element={<PriceListManager />} />
      </Route>
    </Routes>
  </MemoryRouter>,
);

beforeEach(() => {
  vi.clearAllMocks();
  api.role = 'admin';
  api.getRetailPriceListVersions.mockResolvedValue([{ id: '2024', displayName: 'Saved retail list', versionYear: 2024,
    status: 'published', isActive: true, rowCount: 1, effectiveFrom: '2024-02-01' }]);
  api.uploadRetailPriceList.mockResolvedValue({
    upload: { id: 'upload-1', suggestedEffectiveDate: '2024-02-01' }, recommendedSheetName: 'Sheet1',
    sheets: [{ name: 'Sheet1', mapping: { sku: 0, price: 1 }, rowCount: 1,
      priceColumns: [{ index: 1, label: 'SRP', priceKind: 'srp', vatStatus: 'inclusive', priceBasis: 'per_unit' }] }],
  });
  api.previewRetailPriceListUpload.mockImplementation(async (_id, { effectiveFrom }) => ({
    canImport: true, previewToken: `preview-${effectiveFrom}`, counts: {},
  }));
  api.importRetailPriceListUpload.mockResolvedValue({ versionId: 'saved-draft', isActive: false, effectiveFrom: '2024-02-01' });
});
afterEach(cleanup);

it('uses the date picked before upload, and requires a fresh preview after the date changes', async () => {
  mount();
  expect(screen.getByRole('heading', { name: 'Update Pricelist' })).toBeTruthy();
  expect(screen.queryByRole('dialog')).toBeNull();
  const dateField = screen.getByLabelText(/effective date/i);
  const uploadButton = screen.getByRole('button', { name: 'Upload and compare' });
  fireEvent.change(screen.getByLabelText('Excel or CSV file'), { target: { files: [workbook] } });
  expect(uploadButton.disabled).toBe(true);
  expect(api.uploadRetailPriceList).not.toHaveBeenCalled();

  fireEvent.change(dateField, { target: { value: '2025-03-14' } });
  fireEvent.click(uploadButton);
  await waitFor(() => expect(api.previewRetailPriceListUpload).toHaveBeenCalledWith('upload-1', expect.objectContaining({
    effectiveFrom: '2025-03-14', versionYear: '2025',
  })));
  const suggestedDate = await screen.findByRole('button', { name: 'Use detected date' });
  const save = screen.getByRole('button', { name: 'Save draft' });
  await waitFor(() => expect(save.disabled).toBe(false));
  expect(dateField.value).toBe('2025-03-14');

  fireEvent.click(suggestedDate);
  expect(dateField.value).toBe('2024-02-01');
  expect(save.disabled).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: 'Review price changes' }));
  await waitFor(() => expect(save.disabled).toBe(false));
  fireEvent.click(save);
  await waitFor(() => expect(api.importRetailPriceListUpload).toHaveBeenCalledWith('upload-1', 'preview-2024-02-01'));
  expect(await screen.findByRole('link', { name: 'View saved price lists' })).toBeTruthy();
});

it('opens saved revisions in a separate tab and keeps the in-progress upload when switching back', async () => {
  mount();
  fireEvent.change(screen.getByLabelText('Excel or CSV file'), { target: { files: [workbook] } });
  fireEvent.change(screen.getByLabelText(/effective date/i), { target: { value: '2024-02-01' } });
  fireEvent.click(screen.getByRole('link', { name: 'Saved price lists' }));
  expect(await screen.findByText('Saved retail list')).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Save draft' })).toBeNull();
  expect(screen.getByRole('link', { name: 'Saved price lists' }).getAttribute('aria-current')).toBe('page');
  fireEvent.click(screen.getByRole('link', { name: 'Upload and compare' }));
  expect(screen.getByLabelText(/effective date/i).value).toBe('2024-02-01');
  expect(screen.getByText(workbook.name)).toBeTruthy();
});

it('restricts the dedicated pricelist route to administrators', () => {
  api.role = 'stock_clerk';
  mount('/inventory/pricelists?tab=saved');
  expect(screen.getByRole('heading', { name: 'This workspace is restricted' })).toBeTruthy();
  expect(api.getRetailPriceListVersions).not.toHaveBeenCalled();
});
