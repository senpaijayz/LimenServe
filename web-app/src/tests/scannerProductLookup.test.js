import { afterEach, describe, expect, it, vi } from 'vitest';
vi.mock('../services/catalogApi', () => ({ getProductCatalog: vi.fn() }));
import { getProductCatalog } from '../services/catalogApi';
import useDataStore from '../store/useDataStore';

afterEach(() => { useDataStore.setState({ products: [] }); vi.restoreAllMocks(); vi.clearAllMocks(); });
describe('scanner catalogue integration', () => {
    it('keeps the exact full identifier before legacy alternatives', async () => {
        const exact = { id: 'two', sku: 'MD0941200001' };
        useDataStore.setState({ products: [{ id: 'one', sku: 'MD094120' }, exact] });
        expect(await useDataStore.getState().findProduct('MD0941200001')).toBe(exact);
        expect(getProductCatalog).not.toHaveBeenCalled();
    });
    it('looks up the validated value remotely and returns the matching product', async () => {
        getProductCatalog.mockResolvedValue({ products: [{ id: 'one', sku: '6370A933HA', name: 'Lock', stock: 4 }] });
        const result = await useDataStore.getState().findProduct('6370A933HA', { throwOnError: true });
        expect(getProductCatalog).toHaveBeenCalledWith(expect.objectContaining({ q: '6370A933HA', includeCategories: false }), { liveOnly: true });
        expect(result.sku).toBe('6370A933HA'); expect(result.quantity).toBe(4);
    });
    it('finds an inventory part when a physical label includes a space and a legacy suffix', async () => {
        getProductCatalog.mockImplementation(async ({ q }) => ({
            products: q === '1582A483' ? [{ id: 'egr', sku: q, name: 'EGR Valve' }] : [],
        }));
        await expect(useDataStore.getState().findProduct('1582A483 0001', { throwOnError: true })).resolves.toMatchObject({ sku: '1582A483' });
        expect(getProductCatalog.mock.calls.map(([parameters]) => parameters.q)).toEqual(['1582A4830001', '1582A483']);
    });
    it('distinguishes lookup failure from no matching part without changing legacy callers', async () => {
        vi.spyOn(console, 'error').mockImplementation(() => {});
        getProductCatalog.mockRejectedValue(new Error('Network failed'));
        await expect(useDataStore.getState().findProduct('MD094120', { throwOnError: true })).rejects.toThrow('Network failed');
        expect(await useDataStore.getState().findProduct('MD094120')).toBeNull();
        getProductCatalog.mockResolvedValue({ products: [] });
        expect(await useDataStore.getState().findProduct('MD094120', { throwOnError: true })).toBeNull();
    });
    it('can find an EAN-13 registration from the zero-padded GS1-128 product GTIN', async () => {
        getProductCatalog.mockImplementation(async ({ q }) => ({
            products: q === '5901234123457' ? [{ id: 'gs1-part', sku: q, name: 'Filter' }] : [],
        }));
        const result = await useDataStore.getState().findProduct('05901234123457', { throwOnError: true });
        expect(result?.id).toBe('gs1-part');
        expect(getProductCatalog.mock.calls.map(([parameters]) => parameters.q)).toEqual(['05901234123457', '5901234123457']);
    });
    it('preserves the existing barcode identifier if the catalog result supplies one', async () => {
        getProductCatalog.mockResolvedValue({ products: [{ id: 'labeled-part', sku: 'PART-1', barcode: 'BOX7890' }] });
        expect(await useDataStore.getState().findProduct('BOX7890', { throwOnError: true })).toMatchObject({ id: 'labeled-part', barcode: 'BOX7890' });
    });
});
