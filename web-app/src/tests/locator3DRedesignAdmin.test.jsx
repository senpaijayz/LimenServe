import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ToastProvider } from '../components/ui/Toast';
import AuthContext from '../context/auth-context';
import { resetLocator3DStore, useLocator3DStore } from '../modules/locator3d/store/useLocator3DStore';

vi.mock('../modules/locator3d/components/Locator3DScene', () => ({
    default: () => <div data-testid="locator-3d-scene" />,
}));

vi.mock('../services/catalogApi', () => ({
    getProductCatalog: vi.fn(async () => ({ products: [
        { id: 'product-1', name: 'Oil Filter', quantity: 12, sku: 'OF-1', stock: 12 },
        { id: 'product-2', name: 'Brake Pad', quantity: 0, sku: 'BP-2', stock: 0 },
    ] })),
}));

vi.mock('../modules/locator3d/services/locator3DApi', () => ({
    assignProductLocation: vi.fn(async (location) => location),
    getProductLocations: vi.fn(async () => [
        {
            aisle: 'B',
            binNumber: 4,
            floor: 1,
            layerNumber: 1,
            productId: 'product-1',
            productName: 'Oil Filter',
            shelfNumber: 2,
            shelfObjectId: 'shelf-4-a',
            sku: 'OF-1',
        },
    ]),
    loadStoreLayout: vi.fn(async () => ({
        id: 'layout-1', revision: 2, status: 'draft',
        layoutData: { objects: useLocator3DStore.getState().sceneObjects },
        locations: [{ aisle: 'B', binNumber: 4, floor: 1, layerNumber: 1, productId: 'product-1', productName: 'Oil Filter', shelfNumber: 2, shelfObjectId: 'shelf-4-a', sku: 'OF-1' }],
    })),
    listStoreLayouts: vi.fn(async () => [{ layoutName: 'main-store' }]),
    saveStoreLayout: vi.fn(async () => ({ id: 'layout-1' })),
    getLayoutHistory: vi.fn(), restoreLayoutRevision: vi.fn(), setStoreLayoutPriority: vi.fn(),
}));

import { saveStoreLayout } from '../modules/locator3d/services/locator3DApi';
import Locator3DAdmin from '../modules/locator3d/pages/Locator3DAdmin';

function renderLocator(route = '/locator-3d') {
    return render(
        <MemoryRouter initialEntries={[route]}>
            <AuthContext.Provider value={{ isAdmin: true }}>
                <ToastProvider>
                    <Locator3DAdmin />
                </ToastProvider>
            </AuthContext.Provider>
        </MemoryRouter>,
    );
}

describe('3D Locator rebuild', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        act(() => {
            resetLocator3DStore();
        });
    });

    it('uses a search-first interface with no permanent finder or location panels', async () => {
        act(() => {
            useLocator3DStore.getState().setProductLocations([{
                aisle: 'B',
                binNumber: 4,
                floor: 1,
                productId: 'product-1',
                productName: 'Oil Filter',
                shelfNumber: 2,
                shelfObjectId: 'shelf-4-a',
                sku: 'OF-1',
            }]);
        });
        renderLocator();

        expect(screen.getByRole('heading', { name: '3D Stockroom' })).toBeTruthy();
        expect((await screen.findByTestId('locator-3d-scene')).closest('main')?.getAttribute('aria-label')).toBe('3D stockroom canvas');
        expect(screen.getByRole('button', { name: 'View' })).toBeTruthy();
        expect(screen.getByRole('button', { name: 'Reset camera' })).toBeTruthy();
        expect(screen.queryByLabelText('Design toolbar')).toBeNull();
        expect(screen.queryByText('Located Products')).toBeNull();
        expect(screen.queryByText('Product Location')).toBeNull();

        const search = screen.getByRole('combobox', { name: 'Search by part number, name, shelf, or barcode' });
        fireEvent.change(search, { target: { value: 'Oil Filter' } });
        fireEvent.click(await screen.findByRole('button', { name: 'Locate Oil Filter' }));

        await waitFor(() => expect(useLocator3DStore.getState().locatedProduct?.productId).toBe('product-1'));
        expect(screen.getByText('Oil Filter').closest('[role="status"]')?.textContent).toContain('Oil Filter');
        expect(screen.getByRole('button', { name: 'Focus on Product' })).toBeTruthy();
        expect(useLocator3DStore.getState().activeFloor).toBe(1);
    });

    it('deep-links to a mapped product and shows a compact location marker', async () => {
        renderLocator('/locator-3d?productId=product-1');

        await waitFor(() => expect(useLocator3DStore.getState().locatedProduct?.productId).toBe('product-1'));
        expect(screen.getByText('Oil Filter')).toBeTruthy();
        expect(screen.getAllByText(/Floor 1 → Aisle B → Shelf 2 → Layer 1 → Bin 4/i).length).toBeGreaterThan(0);
        expect(screen.getByRole('button', { name: 'Focus on Product' })).toBeTruthy();
        expect(useLocator3DStore.getState().selectedObjectId).toBe('shelf-4-a');
    });

    it('keeps an unmapped deep-linked product safe and explains what is missing', async () => {
        renderLocator('/locator-3d?productId=product-2&sku=BP-2&name=Brake+Pad');

        await screen.findByText(/Brake Pad has no saved shelf and bin location yet/i);
        expect(useLocator3DStore.getState().locatedProduct).toBeNull();
        expect(useLocator3DStore.getState().selectedProductForLocation?.id).toBe('product-2');
        const setLocation = await screen.findByRole('button', { name: 'Set location' });
        fireEvent.click(setLocation);
        const picker = screen.getByLabelText('Choose shelf for assignment');
        expect(document.activeElement).toBe(picker);
        fireEvent.change(picker, { target: { value: 'shelf-4-a' } });
        expect((await screen.findByRole('dialog')).textContent).toContain('Brake Pad');
        expect(screen.getByRole('button', { name: 'Save location' }).disabled).toBe(true);
    });

    it('keeps design mode canvas-first while supporting add, direct transforms, and save', async () => {
        renderLocator();
        await waitFor(() => expect(screen.queryByText('Loading stockroom…')).toBeNull());

        fireEvent.click(screen.getByRole('button', { name: 'Design Mode' }));
        expect(screen.getByRole('heading', { name: '3D Stockroom · Design' })).toBeTruthy();
        expect(screen.getByLabelText('Design toolbar')).toBeTruthy();
        expect(screen.queryByRole('button', { name: 'Draw Wall' })).toBeNull();
        expect(screen.queryByText('Properties')).toBeNull();

        const initialCount = useLocator3DStore.getState().sceneObjects.length;
        fireEvent.click(screen.getByRole('button', { name: 'Add Object' }));
        fireEvent.click(screen.getByRole('button', { name: 'Shelf' }));
        expect(useLocator3DStore.getState().sceneObjects).toHaveLength(initialCount + 1);

        act(() => {
            useLocator3DStore.getState().forceSelectObject('shelf-4-a');
            useLocator3DStore.getState().updateObjectDimensions('shelf-4-a', { width: 4.5 });
            useLocator3DStore.getState().updateObjectTransform('shelf-4-a', { position: [-3.5, 0, 1], rotation: [0, Math.PI / 4, 0] });
        });

        const shelf = useLocator3DStore.getState().sceneObjects.find((object) => object.id === 'shelf-4-a');
        expect(shelf.dimensions.width).toBe(4.5);
        expect(shelf.position[0]).toBe(-3.5);
        expect(shelf.rotation[1]).toBeCloseTo(Math.PI / 4, 3);

        fireEvent.click(screen.getByRole('button', { name: 'Save' }));
        await waitFor(() => expect(saveStoreLayout).toHaveBeenCalledWith(expect.any(Array), 'main-store', expect.any(Object)));
    });

    it('shows editable shelf details and product positions in Design Mode', async () => {
        act(() => {
            useLocator3DStore.getState().forceSelectObject('shelf-4-a');
            useLocator3DStore.getState().setProductLocations([{
                aisle: 'B',
                binNumber: 4,
                floor: 1,
                layerNumber: 2,
                productId: 'product-1',
                productName: 'Oil Filter',
                shelfNumber: 2,
                shelfObjectId: 'shelf-4-a',
                sku: 'OF-1',
            }]);
        });

        renderLocator();
        fireEvent.click(screen.getByRole('button', { name: 'Design Mode' }));

        expect(screen.getByRole('complementary', { name: 'Shelf inspector' })).toBeTruthy();
        expect(screen.getByDisplayValue('Aisle B 4-Layer Shelf')).toBeTruthy();
        expect(screen.getByText('OF-1 (Oil Filter)')).toBeTruthy();
        expect(screen.getByText(/Layer 2 · Bin 4 · Floor 1 · Aisle B/)).toBeTruthy();

        fireEvent.change(screen.getByLabelText('Shelf name'), { target: { value: 'Fast Filters' } });
        fireEvent.change(screen.getByLabelText('Shelf description'), { target: { value: 'Near receiving lane' } });
        fireEvent.click(screen.getByRole('button', { name: 'Save shelf details' }));

        expect(useLocator3DStore.getState().sceneObjects.find((object) => object.id === 'shelf-4-a')).toEqual(expect.objectContaining({
            description: 'Near receiving lane',
            name: 'Fast Filters',
        }));
    });

    it('opens shelf sizing beside Size on hover and raises height when a layer is added', async () => {
        renderLocator();
        fireEvent.click(screen.getByRole('button', { name: 'Design Mode' }));
        act(() => useLocator3DStore.getState().forceSelectObject('shelf-4-a'));
        const sizeButton = screen.getByRole('button', { name: 'Size' });
        fireEvent.mouseEnter(sizeButton.parentElement);
        expect(screen.getByLabelText('Resize Aisle B 4-Layer Shelf')).toBeTruthy();
        expect(screen.queryByRole('dialog', { name: /Resize/ })).toBeNull();
        fireEvent.change(screen.getByLabelText('shelf layer count'), { target: { value: '5' } });
        expect(screen.getByLabelText('height dimension').value).toBe('3.05');
        fireEvent.click(screen.getByRole('button', { name: 'Apply size' }));
        expect(useLocator3DStore.getState().sceneObjects.find((object) => object.id === 'shelf-4-a')).toMatchObject({
            layerCount: 5, dimensions: { height: 3.05 },
        });
    });

    it('protects mapped shelves from accidental deletion', async () => {
        act(() => {
            useLocator3DStore.getState().setProductLocations([{
                floor: 1,
                productId: 'product-1',
                shelfObjectId: 'shelf-4-a',
            }]);
            useLocator3DStore.getState().forceSelectObject('shelf-4-a');
        });
        renderLocator();

        fireEvent.click(screen.getByRole('button', { name: 'Design Mode' }));
        fireEvent.click(screen.getByRole('button', { name: 'Delete selected object' }));

        expect(screen.getByText(/This shelf contains 1 mapped product/i)).toBeTruthy();
        expect(useLocator3DStore.getState().sceneObjects.some((object) => object.id === 'shelf-4-a')).toBe(true);
    });
});
