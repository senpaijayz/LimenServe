import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ToastProvider } from '../components/ui/Toast';
import AuthContext from '../context/auth-context';
import { resetLocator3DStore, useLocator3DStore } from '../modules/locator3d/store/useLocator3DStore';
import { LOCATOR_SCENE_OBJECTS } from '../modules/locator3d/data/locatorScene';
import { configureLocatorRecovery } from '../modules/locator3d/utils/locatorRecovery';

vi.mock('../modules/locator3d/components/Locator3DScene', () => ({ default: () => <div data-testid="scene" /> }));
vi.mock('../services/catalogApi', () => ({ getProductCatalog: vi.fn(async () => ({ products: [{ id: 'part-1', name: 'Oil Filter', sku: 'OF-1' }] })) }));
vi.mock('../modules/locator3d/services/locator3DApi', () => ({
    assignProductLocation: vi.fn(async (location) => location),
    removeProductLocation: vi.fn(),
    getProductLocations: vi.fn(async () => [{ productId: 'part-1', productName: 'Oil Filter', shelfObjectId: 'shelf-4-a', aisle: 'B', shelfNumber: 2, floor: 1, binNumber: 4 }]),
    listStoreLayouts: vi.fn(), loadStoreLayout: vi.fn(), saveStoreLayout: vi.fn(), setStoreLayoutPriority: vi.fn(),
    getLayoutHistory: vi.fn(), restoreLayoutRevision: vi.fn(),
}));
import { assignProductLocation, listStoreLayouts, loadStoreLayout, removeProductLocation, saveStoreLayout, setStoreLayoutPriority } from '../modules/locator3d/services/locator3DApi';
import Locator3DAdmin from '../modules/locator3d/pages/Locator3DAdmin';
import { getProductCatalog } from '../services/catalogApi';

function mount(isAdmin = true) {
    return render(<MemoryRouter><AuthContext.Provider value={{ isAdmin, user: { id: 'test-admin' } }}><ToastProvider><Locator3DAdmin /></ToastProvider></AuthContext.Provider></MemoryRouter>);
}
async function loaded() {
    await waitFor(() => expect(loadStoreLayout).toHaveBeenCalled());
    await waitFor(() => expect(screen.queryByText('Loading stockroom…')).toBeNull());
}

describe('Stockroom workspace workflows', () => {
    beforeEach(() => {
        vi.resetAllMocks();
        resetLocator3DStore();
        configureLocatorRecovery({ userId: 'test-admin', layoutId: 'layout-1', revision: 4 });
        listStoreLayouts.mockResolvedValue([{ layoutName: 'main-store' }, { layoutName: 'Workshop', isPriority: true }]);
        loadStoreLayout.mockImplementation(async (name) => ({
            id: 'layout-1', revision: 4, status: 'published', layoutName: name, layoutData: { objects: LOCATOR_SCENE_OBJECTS },
            locations: [{ productId: 'part-1', productName: 'Oil Filter', shelfObjectId: 'shelf-4-a', aisle: 'B', shelfNumber: 2, floor: 1, binNumber: 4 }],
        }));
        saveStoreLayout.mockResolvedValue({ id: 'saved' });
    });

    it('loads the priority saved design when opened without a product link', async () => {
        mount(); await loaded();
        expect(loadStoreLayout).toHaveBeenCalledWith('Workshop', { publishedOnly: true });
        expect(screen.getByText('Workshop')).toBeTruthy();
    });

    it('resumes the existing draft before editing a published layout and saves its revision', async () => {
        listStoreLayouts.mockResolvedValue([
            { layoutName: 'Workshop', status: 'published', isPriority: true },
            { layoutName: 'Workshop', status: 'draft' },
        ]);
        loadStoreLayout.mockResolvedValueOnce({
            id: 'published', revision: 4, status: 'published', layoutName: 'Workshop',
            layoutData: { objects: LOCATOR_SCENE_OBJECTS }, locations: [],
        });
        loadStoreLayout.mockResolvedValueOnce({
            id: 'existing-draft', revision: 8, status: 'draft', layoutName: 'Workshop',
            layoutData: { objects: LOCATOR_SCENE_OBJECTS }, locations: [],
        });
        mount(); await loaded();
        fireEvent.click(screen.getByRole('button', { name: 'Design Mode' }));
        await screen.findByText('Resumed your saved draft. The published stockroom is unchanged.');
        expect(loadStoreLayout).toHaveBeenLastCalledWith('Workshop');
        act(() => useLocator3DStore.getState().addSceneObject('shelf'));
        fireEvent.keyDown(window, { key: 's', ctrlKey: true });
        await waitFor(() => expect(saveStoreLayout).toHaveBeenCalledWith(expect.any(Array), 'Workshop', { layoutId: 'existing-draft', expectedRevision: 8 }));
    });

    it('does not replace local edits with an existing draft on entering design mode', async () => {
        listStoreLayouts.mockResolvedValue([
            { layoutName: 'Workshop', status: 'published', isPriority: true },
            { layoutName: 'Workshop', status: 'draft' },
        ]);
        mount(); await loaded();
        act(() => useLocator3DStore.getState().addSceneObject('shelf'));
        const edited = useLocator3DStore.getState().sceneObjects;
        fireEvent.click(screen.getByRole('button', { name: 'Design Mode' }));
        expect(useLocator3DStore.getState().sceneObjects).toBe(edited);
        expect(loadStoreLayout).toHaveBeenCalledTimes(1);
    });

    it('loads the model and allows saving while the catalog is still pending', async () => {
        let releaseCatalog;
        getProductCatalog.mockImplementationOnce(() => new Promise((resolve) => { releaseCatalog = resolve; }));
        mount(); await loaded();
        expect(screen.getByText('Workshop')).toBeTruthy();
        fireEvent.click(screen.getByRole('button', { name: 'Design Mode' }));
        fireEvent.keyDown(window, { key: 's', ctrlKey: true });
        await waitFor(() => expect(saveStoreLayout).toHaveBeenCalledOnce());
        await act(async () => releaseCatalog({ products: [] }));
    });

    it('still loads the saved model when product lookup fails', async () => {
        getProductCatalog.mockRejectedValueOnce(new Error('Catalog timeout'));
        mount(); await loaded();
        expect(screen.getByText('Workshop')).toBeTruthy();
        expect(screen.getByText(/Product search is unavailable/)).toBeTruthy();
    });

    it('does not rewrite an unchanged saved draft, but saves new edits', async () => {
        loadStoreLayout.mockResolvedValueOnce({
            id: 'draft-1', revision: 7, status: 'draft', layoutName: 'Workshop',
            layoutData: { objects: LOCATOR_SCENE_OBJECTS }, locations: [],
        });
        mount(); await loaded();
        fireEvent.click(screen.getByRole('button', { name: 'Design Mode' }));
        fireEvent.keyDown(window, { key: 's', ctrlKey: true });
        await screen.findByText('Draft saved. Publish it when ready for staff.');
        expect(saveStoreLayout).not.toHaveBeenCalled();
        act(() => useLocator3DStore.getState().addSceneObject('shelf'));
        fireEvent.keyDown(window, { key: 's', ctrlKey: true });
        await waitFor(() => expect(saveStoreLayout).toHaveBeenCalledOnce());
    });
    it('prefills an existing assignment and retains its new mapping when an unchanged draft is saved', async () => {
        const initial = { productId: 'part-1', productName: 'Oil Filter', sku: 'OF-1', shelfObjectId: 'shelf-4-a', aisle: 'B', shelfNumber: 2, floor: 1, layerNumber: 2, binNumber: 4 };
        loadStoreLayout.mockResolvedValueOnce({ id: 'draft-1', revision: 7, status: 'draft', layoutName: 'Workshop', layoutData: { objects: LOCATOR_SCENE_OBJECTS }, locations: [initial] });
        assignProductLocation.mockImplementation(async (location) => ({ ...location, layoutRevision: 8 }));
        mount(); await loaded();
        fireEvent.click(screen.getByRole('button', { name: 'Top-down 2D floor view' }));
        expect(screen.getByTestId('floor-plan-stair-footprint').tagName.toLowerCase()).toBe('path');
        const stairMarker = screen.getByTestId('floor-plan-stair-footprint').parentElement;
        const shelfMarker = screen.getByRole('button', { name: 'Aisle B 4-Layer Shelf' });
        expect(stairMarker.compareDocumentPosition(shelfMarker) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
        fireEvent.keyDown(screen.getByRole('button', { name: 'Aisle B 4-Layer Shelf' }), { key: 'Enter' });
        const dialog = screen.getByRole('dialog');
        fireEvent.change(within(dialog).getByPlaceholderText('Search by part number or name'), { target: { value: 'OF-1' } });
        fireEvent.click(within(dialog).getByRole('button', { name: /^OF-1.*Oil Filter/ }));
        expect(within(dialog).getByRole('button', { name: 'Layer 2', pressed: true })).toBeTruthy();
        expect(within(dialog).getByRole('button', { name: 'Bin 4', pressed: true })).toBeTruthy();
        fireEvent.click(within(dialog).getByRole('button', { name: 'Bin 3' }));
        assignProductLocation.mockRejectedValueOnce(new Error('Location not saved. Check connection.'));
        fireEvent.click(within(dialog).getByRole('button', { name: 'Save location' }));
        await screen.findByText('Location not saved. Check connection.');
        expect(useLocator3DStore.getState().productLocations[0]).toMatchObject({ layerNumber: 2, binNumber: 4 });
        expect(within(dialog).getByRole('button', { name: 'Bin 3', pressed: true })).toBeTruthy();
        fireEvent.click(within(dialog).getByRole('button', { name: 'Save location' }));
        await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
        fireEvent.click(screen.getByRole('button', { name: 'Design Mode' }));
        fireEvent.keyDown(window, { key: 's', ctrlKey: true });
        await screen.findByText('Draft saved. Publish it when ready for staff.');
        expect(useLocator3DStore.getState().productLocations[0]).toMatchObject({ layerNumber: 2, binNumber: 3 });
        expect(saveStoreLayout).not.toHaveBeenCalled();
    });
    it('blocks full layers and clears an unsaved location when changing the chosen product', async () => {
        const locations = Array.from({ length: 5 }, (_, i) => ({
            productId: 'occupied-' + i, sku: 'USED-' + i, shelfObjectId: 'shelf-4-a',
            floor: 1, aisle: 'B', shelfNumber: 2, layerNumber: 1, binNumber: i + 1,
        }));
        loadStoreLayout.mockResolvedValueOnce({
            id: 'layout-1', revision: 4, status: 'published', layoutName: 'Workshop',
            layoutData: { objects: LOCATOR_SCENE_OBJECTS }, locations,
        });
        mount(); await loaded();
        fireEvent.click(screen.getByRole('button', { name: 'Top-down 2D floor view' }));
        fireEvent.keyDown(screen.getByRole('button', { name: 'Aisle B 4-Layer Shelf' }), { key: 'Enter' });
        const dialog = within(screen.getByRole('dialog'));
        const search = () => dialog.getByPlaceholderText('Search by part number or name');
        const button = (name) => dialog.getByRole('button', { name });
        expect(dialog.queryByRole('button', { name: 'Layer 1' })).toBeNull();
        fireEvent.change(search(), { target: { value: 'OF-1' } });
        fireEvent.click(button(/OF-1.*Oil Filter/));
        expect(button('Layer 1').disabled).toBe(true);
        fireEvent.click(button('Layer 1'));
        expect(useLocator3DStore.getState().assignmentPreview).toBeNull();
        fireEvent.click(button('Layer 2'));
        expect(button('Save location').disabled).toBe(true);
        fireEvent.click(button('Bin 3'));
        expect(useLocator3DStore.getState().assignmentPreview).toMatchObject({
            shelfObjectId: 'shelf-4-a', layerNumber: 2, binNumber: 3, productId: 'part-1',
        });
        expect(button('Save location').disabled).toBe(false);
        fireEvent.click(button('Change product'));
        expect(search()).toBeTruthy();
        expect(useLocator3DStore.getState().assignmentPreview).toBeNull();
        expect(assignProductLocation).not.toHaveBeenCalled();
    });
    it('removes a selected shelf assignment without deleting its product', async () => {
        removeProductLocation.mockResolvedValue({ id: 'layout-1', revision: 5, status: 'published', layoutName: 'Workshop', layoutData: { objects: LOCATOR_SCENE_OBJECTS }, locations: [] });
        mount(); await loaded();
        fireEvent.click(screen.getByRole('button', { name: 'Top-down 2D floor view' }));
        fireEvent.keyDown(screen.getByRole('button', { name: 'Aisle B 4-Layer Shelf' }), { key: 'Enter' });
        const dialog = screen.getByRole('dialog');
        fireEvent.click(within(dialog).getByText(/Current shelf map/i));
        fireEvent.click(within(dialog).getByRole('button', { name: 'Remove OF-1 (Oil Filter) from shelf' }));
        fireEvent.click(within(dialog).getByRole('button', { name: 'Remove' }));
        await waitFor(() => expect(removeProductLocation).toHaveBeenCalledWith('part-1', { layoutId: 'layout-1', expectedRevision: 4 }));
        await waitFor(() => expect(within(dialog).getByText('No products assigned yet.')).toBeTruthy());
        expect(getProductCatalog).toHaveBeenCalled();
    });
    it('prevents duplicate assignments and layout saves while assignment is in flight', async () => {
        loadStoreLayout.mockResolvedValueOnce({ id: 'draft-1', revision: 7, status: 'draft', layoutName: 'Workshop', layoutData: { objects: LOCATOR_SCENE_OBJECTS }, locations: [] });
        let finish;
        assignProductLocation.mockImplementation((location) => new Promise((resolve) => { finish = () => resolve({ ...location, layoutRevision: 8 }); }));
        mount(); await loaded();
        fireEvent.click(screen.getByRole('button', { name: 'Top-down 2D floor view' }));
        fireEvent.keyDown(screen.getByRole('button', { name: 'Aisle B 4-Layer Shelf' }), { key: 'Enter' });
        const dialog = screen.getByRole('dialog');
        fireEvent.change(within(dialog).getByPlaceholderText('Search by part number or name'), { target: { value: 'OF-1' } });
        fireEvent.click(within(dialog).getByRole('button', { name: /OF-1.*Oil Filter/ }));
        fireEvent.click(within(dialog).getByRole('button', { name: 'Layer 1' }));
        fireEvent.click(within(dialog).getByRole('button', { name: 'Bin 1' }));
        const save = within(dialog).getByRole('button', { name: 'Save location' });
        fireEvent.click(save); fireEvent.click(save);
        fireEvent.keyDown(window, { key: 's', ctrlKey: true });
        expect(assignProductLocation).toHaveBeenCalledOnce();
        expect(saveStoreLayout).not.toHaveBeenCalled();
        expect(within(dialog).getByRole('button', { name: 'Bin 1' }).disabled).toBe(true);
        expect(within(dialog).getByRole('button', { name: 'Cancel' }).disabled).toBe(true);
        await act(async () => finish());
        await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    });

    it('locates a product with the keyboard and closes results on Escape', async () => {
        mount(); await loaded();
        const input = screen.getByRole('combobox', { name: /Search by part number/ });
        fireEvent.change(input, { target: { value: 'OF-1' } });
        const result = await screen.findByRole('button', { name: 'Locate Oil Filter' });
        expect(result.textContent.indexOf('OF-1')).toBeLessThan(result.textContent.indexOf('Oil Filter'));
        fireEvent.keyDown(input, { key: 'ArrowDown' });
        fireEvent.keyDown(input, { key: 'Enter' });
        expect(useLocator3DStore.getState().locatedProduct?.productId).toBe('part-1');
        expect(input.value).toBe('OF-1');
        fireEvent.focus(input);
        fireEvent.keyDown(input, { key: 'Escape' });
        expect(screen.queryByRole('listbox')).toBeNull();
    });

    it('preserves the recovery copy after the saved design finishes loading', async () => {
        useLocator3DStore.getState().addSceneObject('shelf');
        const recoveredIds = useLocator3DStore.getState().sceneObjects.map((object) => object.id);
        useLocator3DStore.getState().loadLayoutData({ objects: LOCATOR_SCENE_OBJECTS });
        mount(); await loaded();
        fireEvent.click(screen.getByRole('button', { name: 'Recover', exact: true }));
        expect(useLocator3DStore.getState().sceneObjects.map((object) => object.id)).toEqual(recoveredIds);
        expect(useLocator3DStore.getState().hasUnsavedChanges).toBe(true);
    });

    it('supports shelf lookup and stair navigation in the floor plan without selecting design objects', async () => {
        mount(false); await loaded();
        fireEvent.click(screen.getByRole('button', { name: 'Top-down 2D floor view' }));
        fireEvent.keyDown(screen.getByRole('button', { name: 'Aisle B 4-Layer Shelf' }), { key: 'Enter' });
        const dialog = screen.getByRole('dialog');
        expect(await within(dialog).findByText(/OF-1 \(Oil Filter\)/)).toBeTruthy();
        expect(within(dialog).queryByRole('button', { name: 'Save location' })).toBeNull();
        expect(useLocator3DStore.getState().selectedObjectId).toBeNull();
        fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
        fireEvent.click(screen.getByRole('button', { name: 'Stairs to Floor 2' }));
        expect(screen.getByRole('region', { name: 'Floor 2 floor plan' })).toBeTruthy();
        expect(screen.queryByRole('button', { name: 'Aisle B 4-Layer Shelf' })).toBeNull();
        fireEvent.click(screen.getByRole('button', { name: 'Stairs to Floor 1' }));
        expect(useLocator3DStore.getState().activeFloor).toBe(1);
    });

    it('does not overwrite edits started while the saved layout is loading', async () => {
        let release;
        loadStoreLayout.mockImplementationOnce(() => new Promise((resolve) => { release = resolve; }));
        mount();
        await waitFor(() => expect(loadStoreLayout).toHaveBeenCalled());
        act(() => { useLocator3DStore.getState().addSceneObject('shelf'); });
        const edited = useLocator3DStore.getState().sceneObjects;
        await act(async () => release({ layoutName: 'Workshop', layoutData: { objects: LOCATOR_SCENE_OBJECTS } }));
        expect(useLocator3DStore.getState().sceneObjects).toBe(edited);
        expect(useLocator3DStore.getState().hasUnsavedChanges).toBe(true);
    });

    it('keeps newer edits dirty and prevents duplicate saves while a request is running', async () => {
        mount(); await loaded();
        let release;
        saveStoreLayout.mockImplementationOnce(() => new Promise((resolve) => { release = resolve; }));
        fireEvent.click(screen.getByRole('button', { name: 'Design Mode' }));
        fireEvent.keyDown(window, { key: 's', ctrlKey: true });
        fireEvent.keyDown(window, { key: 's', ctrlKey: true });
        expect(saveStoreLayout).toHaveBeenCalledTimes(1);
        act(() => { useLocator3DStore.getState().addSceneObject('shelf'); });
        await act(async () => release({ id: 'saved' }));
        expect(useLocator3DStore.getState().hasUnsavedChanges).toBe(true);
    });

    it('retains the saved draft identity when publishing fails so retry does not create another copy', async () => {
        mount(); await loaded();
        saveStoreLayout.mockResolvedValue({ id: 'draft-2', revision: 2, status: 'draft', locations: [] });
        setStoreLayoutPriority.mockRejectedValueOnce(new Error('Source revision changed.'));
        setStoreLayoutPriority.mockResolvedValueOnce({ id: 'draft-2', revision: 3, status: 'published', locations: [] });
        fireEvent.click(screen.getByRole('button', { name: 'More stockroom actions' }));
        fireEvent.change(screen.getByLabelText('Save layout as'), { target: { value: 'New design' } });
        fireEvent.click(screen.getByLabelText('Use as priority stockroom'));
        fireEvent.click(screen.getByRole('button', { name: 'Save As' }));
        await screen.findByText(/Draft saved, but publishing failed/);
        fireEvent.click(screen.getByRole('button', { name: 'Publish for staff' }));
        await waitFor(() => expect(setStoreLayoutPriority).toHaveBeenCalledTimes(2));
        expect(setStoreLayoutPriority).toHaveBeenLastCalledWith('New design', { layoutId: 'draft-2', expectedRevision: 2 });
        expect(saveStoreLayout).toHaveBeenCalledTimes(2);
        expect(saveStoreLayout).toHaveBeenLastCalledWith(expect.any(Array), 'New design', { layoutId: 'draft-2', expectedRevision: 3 });
    });

    it('keeps edits open on a stale revision and never publishes an ordinary save', async () => {
        mount(); await loaded();
        fireEvent.click(screen.getByRole('button', { name: 'Design Mode' }));
        act(() => useLocator3DStore.getState().addSceneObject('shelf'));
        saveStoreLayout.mockRejectedValueOnce(new Error('Layout changed. Reload before saving.'));
        fireEvent.keyDown(window, { key: 's', ctrlKey: true });
        await screen.findByText('Layout changed. Reload before saving.');
        expect(useLocator3DStore.getState().hasUnsavedChanges).toBe(true);
        expect(setStoreLayoutPriority).not.toHaveBeenCalled();
    });

    it('protects product mappings when a shelf is deleted with the keyboard', async () => {
        mount(); await loaded();
        fireEvent.click(screen.getByRole('button', { name: 'Design Mode' }));
        act(() => useLocator3DStore.getState().forceSelectObject('shelf-4-a'));
        const before = useLocator3DStore.getState().sceneObjects;
        fireEvent.keyDown(window, { key: 'Delete' });
        expect(useLocator3DStore.getState().sceneObjects).toBe(before);
        expect(screen.getByText(/Move the product mappings/)).toBeTruthy();
    });

    it('asks before replacing unsaved edits and leaves the active save name unchanged', async () => {
        mount(); await loaded();
        act(() => { useLocator3DStore.getState().addSceneObject('shelf'); });
        fireEvent.click(screen.getByRole('button', { name: 'More stockroom actions' }));
        fireEvent.change(screen.getByLabelText('Select saved layout'), { target: { value: 'main-store' } });
        fireEvent.click(screen.getByRole('button', { name: 'Load selected layout' }));
        expect(screen.getByRole('dialog', { name: 'Load a different layout?' })).toBeTruthy();
        expect(loadStoreLayout).toHaveBeenCalledTimes(1);
        fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
        expect(screen.getByText('Workshop')).toBeTruthy();
        expect(useLocator3DStore.getState().hasUnsavedChanges).toBe(true);
    });

    it('exposes device quality controls and keeps save shortcuts inactive for viewing staff', async () => {
        mount(false); await loaded();
        fireEvent.click(screen.getByRole('button', { name: 'Display settings' }));
        fireEvent.change(screen.getByLabelText('3D quality'), { target: { value: 'low' } });
        expect(useLocator3DStore.getState().qualityPreference).toBe('low');
        fireEvent.keyDown(window, { key: 's', ctrlKey: true });
        expect(saveStoreLayout).not.toHaveBeenCalled();
        fireEvent.click(screen.getByRole('button', { name: 'More stockroom actions' }));
        expect(screen.queryByRole('button', { name: 'Save As' })).toBeNull();
    });
});
