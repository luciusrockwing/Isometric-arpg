import type { BufferedActionType } from '../sim/types';

export type StickRecenterMode = 'fixed_origin' | 'soft_follow';
export type ArcRadiusMode = 'compact_88' | 'wide_106';

export type TouchActionId = BufferedActionType | 'block';

export interface ThumbstickInput {
  originX: number;
  originY: number;
  pointerX: number;
  pointerY: number;
  maxRadius: number;
  deadzone: number;
  mode: StickRecenterMode;
  zoneWidth: number;
  zoneHeight: number;
  edgePadding?: number;
}

export interface ThumbstickOutput {
  originX: number;
  originY: number;
  knobX: number;
  knobY: number;
  moveX: number;
  moveY: number;
  magnitude: number;
}

export interface RadialPadLayout {
  id: TouchActionId;
  right: number;
  bottom: number;
  size: number;
  centerX: number;
  centerY: number;
}

export interface ArcClearanceMetrics {
  minPairwiseEdgeGap: number;
  stickSeparationGap: number;
  minViewportMargin: number;
  maxRightExtent: number;
  maxTopHeightFromBottom: number;
}

export function clampSpawnOrigin(
  rawX: number,
  rawY: number,
  maxRadius: number,
  zoneWidth: number,
  zoneHeight: number,
): { x: number; y: number } {
  const pad = Math.min(maxRadius + 8, Math.floor(Math.min(zoneWidth, zoneHeight) * 0.42));
  const minX = Math.min(pad, zoneWidth * 0.5);
  const maxX = Math.max(minX, zoneWidth - pad);
  const minY = Math.min(pad, zoneHeight * 0.5);
  const maxY = Math.max(minY, zoneHeight - pad);
  return {
    x: Math.max(minX, Math.min(maxX, rawX)),
    y: Math.max(minY, Math.min(maxY, rawY)),
  };
}

export function computeThumbstickState(input: ThumbstickInput): ThumbstickOutput {
  const {
    pointerX,
    pointerY,
    maxRadius,
    deadzone,
    mode,
    zoneWidth,
    zoneHeight,
    edgePadding = maxRadius + 6,
  } = input;

  let originX = input.originX;
  let originY = input.originY;
  let dx = pointerX - originX;
  let dy = pointerY - originY;
  let dist = Math.hypot(dx, dy);

  if (mode === 'soft_follow' && dist > maxRadius && dist > 0.001) {
    const ux = dx / dist;
    const uy = dy / dist;
    const minX = Math.min(edgePadding, zoneWidth * 0.5);
    const maxX = Math.max(minX, zoneWidth - edgePadding);
    const minY = Math.min(edgePadding, zoneHeight * 0.5);
    const maxY = Math.max(minY, zoneHeight - edgePadding);

    originX = Math.max(minX, Math.min(maxX, pointerX - ux * maxRadius));
    originY = Math.max(minY, Math.min(maxY, pointerY - uy * maxRadius));
    dx = pointerX - originX;
    dy = pointerY - originY;
    dist = Math.hypot(dx, dy);
  }

  const clampedDist = Math.min(dist, maxRadius);
  const ux = dist > 0.001 ? dx / dist : 0;
  const uy = dist > 0.001 ? dy / dist : 0;
  const knobX = ux * clampedDist;
  const knobY = uy * clampedDist;

  const magRatio = maxRadius > 0 ? clampedDist / maxRadius : 0;
  if (magRatio < deadzone) {
    return { originX, originY, knobX, knobY, moveX: 0, moveY: 0, magnitude: 0 };
  }

  const scaled = (magRatio - deadzone) / Math.max(0.001, 1 - deadzone);
  return {
    originX,
    originY,
    knobX,
    knobY,
    moveX: ux * scaled,
    moveY: uy * scaled,
    magnitude: scaled,
  };
}

export function computeRadialArcLayout(
  viewportWidth: number,
  viewportHeight: number,
  arcMode: ArcRadiusMode = 'wide_106',
): RadialPadLayout[] {
  const isLandscape = viewportHeight <= 520 && viewportWidth > viewportHeight;
  const anchorSize = isLandscape ? 58 : 64;
  const arcPadSize = isLandscape ? 46 : 50;
  const healPadSize = isLandscape ? 44 : 48;

  const edgeRight = isLandscape ? 24 : 26;
  const edgeBottom = isLandscape ? 22 : 28;

  const baseRadius =
    arcMode === 'compact_88'
      ? isLandscape
        ? 82
        : 88
      : isLandscape
        ? 98
        : 108;
  const outerRadius =
    arcMode === 'compact_88'
      ? isLandscape
        ? 130
        : 138
      : isLandscape
        ? 148
        : 166;

  const anchorCenterFromRight = edgeRight + anchorSize / 2;
  const anchorCenterFromBottom = edgeBottom + anchorSize / 2;

  const toViewportCoord = (fromRightCenter: number, fromBottomCenter: number, size: number) => ({
    right: Math.round(fromRightCenter - size / 2),
    bottom: Math.round(fromBottomCenter - size / 2),
    centerX: Math.round(viewportWidth - fromRightCenter),
    centerY: Math.round(viewportHeight - fromBottomCenter),
  });

  const anchorPos = toViewportCoord(anchorCenterFromRight, anchorCenterFromBottom, anchorSize);
  const pads: RadialPadLayout[] = [
    {
      id: 'quick_cut',
      size: anchorSize,
      ...anchorPos,
    },
  ];

  // Angles measured counter-clockwise from left horizontal (180 deg = left, 90 deg = directly up)
  const arcSpecs: Array<{ id: TouchActionId; angleDeg: number; radius: number; size: number }> = [
    { id: 'dodge', angleDeg: 182, radius: baseRadius, size: arcPadSize },
    { id: 'block', angleDeg: 148, radius: baseRadius, size: arcPadSize },
    { id: 'heavy_strike', angleDeg: 114, radius: baseRadius, size: arcPadSize },
    { id: 'parry', angleDeg: 80, radius: baseRadius, size: arcPadSize },
    { id: 'heal', angleDeg: 131, radius: outerRadius, size: healPadSize },
  ];

  for (const spec of arcSpecs) {
    const rad = (spec.angleDeg * Math.PI) / 180;
    // Leftward shift increases fromRightCenter, upward shift increases fromBottomCenter
    const fromRightCenter = anchorCenterFromRight - Math.cos(rad) * spec.radius;
    const fromBottomCenter = anchorCenterFromBottom + Math.sin(rad) * spec.radius;
    const pos = toViewportCoord(fromRightCenter, fromBottomCenter, spec.size);
    pads.push({
      id: spec.id,
      size: spec.size,
      ...pos,
    });
  }

  return pads;
}

export function measureArcClearances(
  pads: RadialPadLayout[],
  leftZoneRightEdgePx: number,
  viewportWidth: number,
  viewportHeight: number,
): ArcClearanceMetrics {
  let minPairwiseEdgeGap = Infinity;
  let minLeftEdge = Infinity;
  let minViewportMargin = Infinity;
  let maxBottomOffset = 0;

  for (let i = 0; i < pads.length; i++) {
    const a = pads[i];
    const aRadius = a.size / 2;
    const leftEdge = a.centerX - aRadius;
    const rightEdgeGap = viewportWidth - (a.centerX + aRadius);
    const topEdgeGap = a.centerY - aRadius;
    const bottomEdgeGap = viewportHeight - (a.centerY + aRadius);

    minLeftEdge = Math.min(minLeftEdge, leftEdge);
    minViewportMargin = Math.min(minViewportMargin, leftEdge, rightEdgeGap, topEdgeGap, bottomEdgeGap);
    maxBottomOffset = Math.max(maxBottomOffset, a.bottom + a.size);

    for (let j = i + 1; j < pads.length; j++) {
      const b = pads[j];
      const dist = Math.hypot(a.centerX - b.centerX, a.centerY - b.centerY);
      const gap = dist - (aRadius + b.size / 2);
      minPairwiseEdgeGap = Math.min(minPairwiseEdgeGap, gap);
    }
  }

  return {
    minPairwiseEdgeGap: Number(minPairwiseEdgeGap.toFixed(2)),
    stickSeparationGap: Number((minLeftEdge - leftZoneRightEdgePx).toFixed(2)),
    minViewportMargin: Number(minViewportMargin.toFixed(2)),
    maxRightExtent: Number((viewportWidth - minLeftEdge).toFixed(2)),
    maxTopHeightFromBottom: maxBottomOffset,
  };
}
