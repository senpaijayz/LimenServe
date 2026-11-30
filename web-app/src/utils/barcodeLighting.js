// Last-pass illumination correction for a frame the original decoder missed.
// Estimate local paper brightness on a coarse grid; retain the bar and white
// margins, rather than applying a fixed contrast boost across the whole frame.
export function balanceBarcodeLighting(pixels, width, height) {
    const tile = 48;
    const columns = Math.ceil(width / tile);
    const rows = Math.ceil(height / tile);
    const peaks = new Uint8Array(columns * rows);
    const luma = (i) => (77 * pixels[i] + 150 * pixels[i + 1] + 29 * pixels[i + 2]) >> 8;
    for (let y = 0; y < height; y += 4) for (let x = 0; x < width; x += 4) {
        const cell = Math.floor(y / tile) * columns + Math.floor(x / tile);
        peaks[cell] = Math.max(peaks[cell], luma((y * width + x) * 4));
    }
    const xTile = new Uint16Array(width);
    const xWeight = new Float32Array(width);
    for (let x = 0; x < width; x++) {
        const position = Math.max(0, x / tile - 0.5);
        xTile[x] = Math.floor(position);
        xWeight[x] = position - xTile[x];
    }
    for (let y = 0; y < height; y++) {
        const position = Math.max(0, y / tile - 0.5);
        const row = Math.floor(position);
        const lower = Math.min(row + 1, rows - 1) * columns;
        const upper = row * columns;
        const v = position - row;
        for (let x = 0; x < width; x++) {
            const i = (y * width + x) * 4;
            const left = xTile[x];
            const right = Math.min(left + 1, columns - 1);
            const u = xWeight[x];
            const top = peaks[upper + left] * (1 - u) + peaks[upper + right] * u;
            const bottom = peaks[lower + left] * (1 - u) + peaks[lower + right] * u;
            const background = Math.max(52, top * (1 - v) + bottom * v);
            pixels[i] = pixels[i + 1] = pixels[i + 2] = luma(i) * 230 / background;
        }
    }
}
