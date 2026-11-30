export const SCAN_REGIONS = {
    focused: { width: 0.86, height: 0.54 },
    wide: { width: 0.96, height: 0.85 },
};

export function scanRegion(width, height, region = 'focused') {
    const settings = SCAN_REGIONS[region] || SCAN_REGIONS.focused;
    const w = Math.round(width * settings.width);
    const h = Math.round(height * settings.height);
    return { x: (width - w) / 2, y: (height - h) / 2, w, h };
}

// The preview uses object-fit: contain; exclude the letterbox from the guide.
export function scanGuide(width, height, viewportWidth, viewportHeight, region) {
    if (![width, height, viewportWidth, viewportHeight].every((value) => value > 0)) return undefined;
    const scale = Math.min(viewportWidth / width, viewportHeight / height);
    const { x, y, w, h } = scanRegion(width, height, region);
    return {
        left: (viewportWidth - width * scale) / 2 + x * scale,
        top: (viewportHeight - height * scale) / 2 + y * scale,
        width: w * scale,
        height: h * scale,
    };
}

export function scanFramePlan(width, height, attempt, photo, region) {
    const phase = attempt % 4;
    let crop = { x: 0, y: 0, w: width, h: height };
    if (!photo && (phase === 0 || phase === 2)) crop = scanRegion(width, height, region);
    if (photo && attempt >= 4) {
        crop.y = height * [0, 0.23, 0.46, 0.69][(attempt - 4) % 4];
        crop.h = height * 0.31;
    } else if (photo && phase === 2) crop = scanRegion(width, height, 'wide');
    const longEdge = photo ? 2200 : phase === 1 ? 1440 : 1920;
    const pixelBudget = photo ? 2_000_000 : phase === 1 ? 900_000 : 1_600_000;
    const scale = Math.min(1, longEdge / Math.max(crop.w, crop.h), Math.sqrt(pixelBudget / (crop.w * crop.h)));
    return {
        ...crop,
        width: Math.max(1, Math.round(crop.w * scale)),
        height: Math.max(1, Math.round(crop.h * scale)),
        rotate: phase === 2,
        tryHarder: photo || phase !== 1,
    };
}

export function cameraTuning(capabilities = {}, settings = {}, constraints = {}) {
    const base = { ...constraints };
    delete base.advanced;
    const resolution = {};
    for (const [axis, target] of [['width', 1920], ['height', 1080]]) {
        const { min = 1, max } = capabilities[axis] || {};
        const current = settings[axis];
        if (!Number.isFinite(max) || !Number.isFinite(current) || max <= current) continue;
        const ideal = Math.max(min, Math.min(max, target));
        if (ideal > current) resolution[axis] = { ideal };
    }
    const automatic = Object.fromEntries(['focusMode', 'exposureMode', 'whiteBalanceMode']
        .filter((name) => capabilities[name]?.includes?.('continuous'))
        .map((name) => [name, 'continuous']));
    return { base: { ...base, ...resolution }, automatic, adjusted: Object.keys(resolution).length > 0 };
}

export function cameraControlConstraints(base, automatic, torch) {
    const advanced = Object.entries(automatic).map(([name, value]) => ({ [name]: value }));
    if (typeof torch === 'boolean') advanced.push({ torch });
    return advanced.length ? { ...base, advanced } : base;
}
