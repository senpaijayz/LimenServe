import { prepareZXingModule, readBarcodes } from 'zxing-wasm/reader';
import wasmUrl from 'zxing-wasm/reader/zxing_reader.wasm?url';
import { validateDetectedScan } from './scannerPolicy';
import { balanceBarcodeLighting } from './barcodeLighting';

// Pin and self-host the matching binary. Images never leave this worker.
prepareZXingModule({ overrides: { locateFile: () => wasmUrl } });
const formats = ['EAN13', 'EAN8', 'UPCA', 'UPCE', 'Code128', 'Code39', 'Code93', 'ITF', 'Codabar', 'QRCode', 'DataMatrix', 'PDF417', 'Aztec'];
self.onmessage = async ({ data }) => {
    try {
        const frame = { data: new Uint8ClampedArray(data.pixels), width: data.width, height: data.height };
        const options = {
            formats, tryHarder: data.tryHarder !== false, tryRotate: true, tryInvert: true, tryDownscale: true,
            maxNumberOfSymbols: 4, minLineCount: 2, returnErrors: false, textMode: 'Plain',
        };
        let results = await readBarcodes(frame, options);
        if (!results.length && data.recoverLighting) {
            balanceBarcodeLighting(frame.data, frame.width, frame.height);
            results = await readBarcodes(frame, options);
        }
        const distance = (result) => {
            const points = Object.values(result.position);
            const x = points.reduce((sum, point) => sum + point.x, 0) / points.length;
            const y = points.reduce((sum, point) => sum + point.y, 0) / points.length;
            return Math.hypot((x - data.width / 2) / data.width, (y - data.height / 2) / data.height);
        };
        for (const result of results.sort((a, b) => distance(a) - distance(b))) {
            // ZXing normalizes UPC-E to GTIN-13. Preserve the printed digits.
            let originalUpce;
            try { if (result.format === 'UPCE' && result.extra) originalUpce = JSON.parse(result.extra).UPCE; } catch { /* Optional metadata. */ }
            const text = validateDetectedScan(/^\d{8}$/.test(originalUpce) ? originalUpce : result.text, result.symbologyIdentifier);
            if (text) { self.postMessage({ text, format: result.format }); return; }
        }
        self.postMessage(results.length ? { text: '', unsupported: true } : { text: '' });
    } catch { self.postMessage({ error: 'Decoder unavailable' }); }
};
