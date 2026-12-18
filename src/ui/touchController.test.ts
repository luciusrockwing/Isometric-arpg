import { describe, expect, it } from 'vitest';
import {
  clampSpawnOrigin,
  computeRadialArcLayout,
  computeThumbstickState,
  measureArcClearances,
} from './touchController';

describe('Floating thumbstick and radial action arc geometry', () => {
  it('enforces a 12% deadzone and rescales directional magnitude cleanly', () => {
    const withinDeadzone = computeThumbstickState({
      originX: 80,
      originY: 120,
      pointerX: 84,
      pointerY: 122,
      maxRadius: 46,
      deadzone: 0.12,
      mode: 'fixed_origin',
      zoneWidth: 170,
      zoneHeight: 360,
    });
    expect(withinDeadzone.moveX).toBe(0);
    expect(withinDeadzone.moveY).toBe(0);
    expect(withinDeadzone.magnitude).toBe(0);

    const active = computeThumbstickState({
      originX: 80,
      originY: 120,
      pointerX: 80 + 46,
      pointerY: 120,
      maxRadius: 46,
      deadzone: 0.12,
      mode: 'fixed_origin',
      zoneWidth: 170,
      zoneHeight: 360,
    });
    expect(active.moveX).toBeCloseTo(1, 5);
    expect(active.moveY).toBeCloseTo(0, 5);
    expect(active.knobX).toBeCloseTo(46, 5);
  });

  it('recenters origin smoothly in soft_follow mode when dragging past maxRadius', () => {
    const res = computeThumbstickState({
      originX: 80,
      originY: 140,
      pointerX: 150,
      pointerY: 140,
      maxRadius: 46,
      deadzone: 0.12,
      mode: 'soft_follow',
      zoneWidth: 180,
      zoneHeight: 360,
      edgePadding: 36,
    });
    expect(res.originX).toBeCloseTo(104, 2);
    expect(res.knobX).toBeCloseTo(46, 2);
    expect(res.moveX).toBeCloseTo(1, 4);
  });

  it('clamps initial touchdown spawn inside the capture zone border', () => {
    const clamped = clampSpawnOrigin(4, 396, 46, 170, 400);
    expect(clamped.x).toBeGreaterThanOrEqual(50);
    expect(clamped.y).toBeLessThanOrEqual(350);
  });

  it('compares compact_88 vs wide_106 radial arc clearances on 390x844 and 844x390', () => {
    const compactPortrait = measureArcClearances(
      computeRadialArcLayout(390, 844, 'compact_88'),
      390 * 0.44,
      390,
      844,
    );
    const widePortrait = measureArcClearances(
      computeRadialArcLayout(390, 844, 'wide_106'),
      390 * 0.44,
      390,
      844,
    );

    // wide_106 gives >= 12px gap between all adjacent pads while staying clear of the 44% left thumb zone
    expect(compactPortrait.minPairwiseEdgeGap).toBeLessThan(widePortrait.minPairwiseEdgeGap);
    expect(widePortrait.minPairwiseEdgeGap).toBeGreaterThanOrEqual(12);
    expect(widePortrait.stickSeparationGap).toBeGreaterThanOrEqual(18);
    expect(widePortrait.minViewportMargin).toBeGreaterThanOrEqual(12);

    const wideLandscape = measureArcClearances(
      computeRadialArcLayout(844, 390, 'wide_106'),
      844 * 0.34,
      844,
      390,
    );
    expect(wideLandscape.minPairwiseEdgeGap).toBeGreaterThanOrEqual(10);
    expect(wideLandscape.minViewportMargin).toBeGreaterThanOrEqual(12);
    expect(wideLandscape.stickSeparationGap).toBeGreaterThan(200);
  });
});
