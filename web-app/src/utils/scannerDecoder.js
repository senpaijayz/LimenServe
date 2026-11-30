import { scanFramePlan } from './cameraScanFrames';
import { validateDetectedScan, withTimeout } from './scannerPolicy';

const NATIVE_FORMATS = ['ean_13', 'ean_8', 'upc_a', 'upc_e', 'code_128', 'code_39', 'code_93', 'itf', 'codabar', 'qr_code', 'data_matrix', 'pdf417', 'aztec'];

async function nativeDetector() {
    const Detector = globalThis.BarcodeDetector;
    if (typeof Detector?.getSupportedFormats !== 'function') return null;
    const supported = await Detector.getSupportedFormats();
    const formats = NATIVE_FORMATS.filter((format) => supported.includes(format));
    return formats.length ? new Detector({ formats }) : null;
}

export function createScannerDecoder() {
    const canvas = document.createElement('canvas');
    const context = canvas.getContext('2d', { willReadFrequently: true });
    if (!context) throw new Error('Canvas unavailable');
    const controller = new AbortController();
    let worker = null;
    let waiting = null;
    let closed = false;
    let busy = false;
    let warmed = false;
    let workerFailed = false;
    let detector;
    const finish = (error, result) => {
        if (!waiting) return;
        clearTimeout(waiting.timer);
        const { resolve, reject } = waiting;
        waiting = null;
        if (error) reject(error); else { warmed = true; resolve(result); }
    };
    const disableWorker = (error) => {
        workerFailed = true;
        worker?.terminate();
        worker = null;
        finish(error);
    };
    const runWorker = (tryHarder, recoverLighting) => {
        if (workerFailed) throw new Error('Decoder unavailable');
        if (!worker) {
            worker = new Worker(new URL('./barcodeDecoder.worker.js', import.meta.url), { type: 'module' });
            worker.onmessage = ({ data }) => data.error ? disableWorker(new Error(data.error)) : finish(null, data);
            worker.onerror = () => disableWorker(new Error('Decoder unavailable'));
        }
        const width = canvas.width; const height = canvas.height;
        const rgba = context.getImageData(0, 0, width, height).data;
        return new Promise((resolve, reject) => {
            waiting = { resolve, reject, timer: setTimeout(() => {
                disableWorker(new Error('Decoder timed out'));
            }, warmed ? 4000 : 12000) };
            try { worker.postMessage({ pixels: rgba.buffer, width, height, tryHarder, recoverLighting }, [rgba.buffer]); }
            catch (error) { disableWorker(error); }
        });
    };
    return {
        async decode(source, attempt = 0, photo = false, region = 'focused') {
            if (closed || busy) throw new Error('Decoder unavailable');
            const width = source.videoWidth || source.naturalWidth || source.width;
            const height = source.videoHeight || source.naturalHeight || source.height;
            if (!width || !height) return { text: '' };
            busy = true;
            try {
                const plan = scanFramePlan(width, height, attempt, photo, region);
                canvas.width = plan.rotate ? plan.height : plan.width;
                canvas.height = plan.rotate ? plan.width : plan.height;
                context.save();
                if (plan.rotate) { context.translate(canvas.width, 0); context.rotate(Math.PI / 2); }
                context.drawImage(source, plan.x, plan.y, plan.w, plan.h, 0, 0, plan.width, plan.height);
                context.restore();
                let invalid = false;
                try {
                    if (detector === undefined) detector = await withTimeout(nativeDetector(), 350, controller.signal);
                    if (closed) return { text: '' };
                    if (detector) {
                        const results = await withTimeout(detector.detect(canvas), 450, controller.signal);
                        const distance = ({ boundingBox: box }) => box
                            ? Math.hypot((box.x + box.width / 2) / canvas.width - 0.5, (box.y + box.height / 2) / canvas.height - 0.5) : 0;
                        for (const match of [...results].sort((a, b) => distance(a) - distance(b))) {
                            // Native results don't always identify the FNC1 marker.
                            // Let ZXing interpret structured Code 128 when in doubt.
                            if (match.format === 'code_128' && /^(?:\]C1|\(?01\)?\d{14})/.test(match.rawValue)) continue;
                            const text = validateDetectedScan(match.rawValue);
                            if (text) return { text, format: match.format };
                            invalid = true;
                        }
                    }
                } catch { detector = null; }
                if (closed) return { text: '' };
                try {
                    const result = await runWorker(plan.tryHarder, attempt % 4 === 3);
                    return !result.text && invalid ? { text: '', unsupported: true } : result;
                } catch (error) {
                    if (closed || detector) return invalid ? { text: '', unsupported: true } : { text: '' };
                    throw error;
                }
            } finally { busy = false; }
        },
        close() {
            if (closed) return;
            closed = true;
            controller.abort();
            disableWorker(new Error('Decoder closed'));
            canvas.width = 0; canvas.height = 0;
        },
    };
}
