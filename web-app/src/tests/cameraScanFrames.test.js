import { describe, expect, it } from 'vitest';
import { cameraControlConstraints, cameraTuning, scanFramePlan, scanGuide, scanRegion } from '../utils/cameraScanFrames';

describe('camera frame selection', () => {
    it('keeps the targeted crop sharp, changes its size and periodically reads the entire frame', () => {
        const focused = scanFramePlan(1920, 1080, 0, false, 'focused');
        const wide = scanFramePlan(1920, 1080, 0, false, 'wide');
        expect(focused).toMatchObject({ ...scanRegion(1920, 1080, 'focused'), width: 1651, height: 583, tryHarder: true });
        expect(wide.w).toBeGreaterThan(focused.w);
        expect(scanFramePlan(1920, 1080, 1, false)).toMatchObject({ x: 0, y: 0, w: 1920, h: 1080, tryHarder: false });
        expect(scanFramePlan(1920, 1080, 2, false).rotate).toBe(true);
    });

    it('maps the guide to the actual camera image even when the preview has side bars', () => {
        const area = scanGuide(1080, 1920, 400, 240, 'focused');
        expect(area.width).toBeCloseTo(116.125);
        expect(area.left + area.width / 2).toBeCloseTo(200);
        expect(area.height).toBeCloseTo(129.625);
        expect(area.top + area.height / 2).toBeCloseTo(120);
    });

    it('bounds decode cost and keeps both edges of tall photos in the search plan', () => {
        expect(scanFramePlan(4000, 4800, 4, true).y).toBe(0);
        const bottom = scanFramePlan(4000, 4800, 7, true);
        expect(bottom.y + bottom.h).toBeCloseTo(4800);
        expect(bottom.width * bottom.height).toBeLessThan(2_003_000);
    });
});

describe('capability-aware camera controls', () => {
    it('selects the best supported practical resolution and keeps tuning while switching torch', () => {
        const controls = cameraTuning({
            width: { min: 640, max: 3840 }, height: { min: 360, max: 900 },
            focusMode: ['manual', 'continuous'], exposureMode: ['continuous'], whiteBalanceMode: ['manual'],
        }, { width: 1280, height: 720 }, { deviceId: { exact: 'rear' } });
        expect(cameraControlConstraints(controls.base, controls.automatic, true)).toEqual({
            deviceId: { exact: 'rear' }, width: { ideal: 1920 }, height: { ideal: 900 },
            advanced: [{ focusMode: 'continuous' }, { exposureMode: 'continuous' }, { torch: true }],
        });
    });

    it('does not request a downgrade or invent unsupported controls', () => {
        expect(cameraTuning({ width: { max: 3840 }, height: { max: 2160 } }, { width: 2560, height: 1440 })).toEqual({
            adjusted: false, base: {}, automatic: {},
        });
    });
});
