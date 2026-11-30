import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createScannerDecoder } from '../utils/scannerDecoder';

const source = { videoWidth: 1920, videoHeight: 1080 };
const post = vi.fn();
const terminate = vi.fn();
let detect;
let createWorker;
let createNative;

beforeEach(() => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
        save: vi.fn(), restore: vi.fn(), translate: vi.fn(), rotate: vi.fn(), drawImage: vi.fn(),
        getImageData: (_x, _y, w, h) => ({ data: new Uint8ClampedArray(w * h * 4) }),
    });
    detect = vi.fn().mockResolvedValue([]);
    createNative = vi.fn();
    vi.stubGlobal('BarcodeDetector', class {
        static async getSupportedFormats() { return ['code_128', 'qr_code', 'unknown']; }
        constructor(options) { createNative(options); this.detect = detect; }
    });
    createWorker = vi.fn();
    post.mockClear(); terminate.mockClear();
    vi.stubGlobal('Worker', class {
        constructor() { createWorker(); }
        postMessage(data) {
            post(data);
            queueMicrotask(() => this.onmessage?.({ data: { text: 'MD094120', format: 'Code128' } }));
        }
        terminate() { terminate(); }
    });
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers(); });

describe('browser decoder routing', () => {
    it('uses native results without starting WASM and enables only advertised formats', async () => {
        detect.mockResolvedValue([{ rawValue: 'MD094120', format: 'code_128' }]);
        const decoder = createScannerDecoder();
        expect(await decoder.decode(source)).toEqual({ text: 'MD094120', format: 'code_128' });
        expect(createNative).toHaveBeenCalledWith({ formats: ['code_128', 'qr_code'] });
        expect(createWorker).not.toHaveBeenCalled();
        decoder.close();
    });

    it('runs the full crop through ZXing on native misses and preserves camera detection after native errors', async () => {
        const decoder = createScannerDecoder();
        await expect(decoder.decode(source)).resolves.toMatchObject({ text: 'MD094120' });
        expect(post).toHaveBeenCalledWith(expect.objectContaining({ width: 1651, height: 583, tryHarder: true }));
        detect.mockRejectedValue(new Error('native unavailable'));
        await expect(decoder.decode(source, 1)).resolves.toMatchObject({ text: 'MD094120' });
        await expect(decoder.decode(source, 2)).resolves.toMatchObject({ text: 'MD094120' });
        expect(detect).toHaveBeenCalledTimes(2);
        expect(createWorker).toHaveBeenCalledTimes(1);
        decoder.close(); expect(terminate).toHaveBeenCalledTimes(1);
    });

    it('routes structured Code 128 to ZXing instead of treating its payload as a plain part number', async () => {
        detect.mockResolvedValue([{ rawValue: '010590123412345710LOT9', format: 'code_128' }]);
        const decoder = createScannerDecoder();
        expect(await decoder.decode(source)).toMatchObject({ format: 'Code128' });
        expect(createWorker).toHaveBeenCalledTimes(1);
        decoder.close();
    });

    it('falls back when native detection stalls and ignores late completion', async () => {
        vi.useFakeTimers();
        detect.mockReturnValue(new Promise(() => {}));
        const decoder = createScannerDecoder();
        const lookup = decoder.decode(source);
        await vi.advanceTimersByTimeAsync(500);
        await expect(lookup).resolves.toMatchObject({ text: 'MD094120' });
        expect(createWorker).toHaveBeenCalledTimes(1);
        decoder.close();
    });
});
