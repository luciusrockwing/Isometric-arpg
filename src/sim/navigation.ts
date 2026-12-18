import type { SmokeCloud, SquadUnit } from './types';
import { CIRCLE_OBSTACLES, PARAPET_SPECS, WALL_AABBS } from './worldLayout';

const GRID_MIN_X = -14.5;
const GRID_MIN_Z = -14.5;
const GRID_COLS = 30;
const GRID_ROWS = 50;
const GRID_COUNT = GRID_COLS * GRID_ROWS;

const HASH_CELL = 2.0;
const HASH_COLS = 16;
const HASH_ROWS = 26;
const HASH_BUCKETS = HASH_COLS * HASH_ROWS;
const MAX_HASH_UNITS = 128;

function isPointBlocked(wx: number, wz: number, clearance = 0.42): boolean {
  if (wx < -13.1 || wx > 13.1 || wz < -13.1 || wz > 34.2) return true;
  for (let i = 0; i < WALL_AABBS.length; i++) {
    const b = WALL_AABBS[i];
    if (
      wx >= b.minX - clearance &&
      wx <= b.maxX + clearance &&
      wz >= b.minZ - clearance &&
      wz <= b.maxZ + clearance
    ) {
      return true;
    }
  }
  for (let i = 0; i < CIRCLE_OBSTACLES.length; i++) {
    const c = CIRCLE_OBSTACLES[i];
    const r = c.radius + clearance;
    const dx = wx - c.x;
    const dz = wz - c.z;
    if (dx * dx + dz * dz < r * r) return true;
  }
  return false;
}

function segmentIntersectsAabb(
  ax: number,
  az: number,
  bx: number,
  bz: number,
  minX: number,
  maxX: number,
  minZ: number,
  maxZ: number,
): boolean {
  let t0 = 0;
  let t1 = 1;
  const dx = bx - ax;
  const dz = bz - az;

  if (Math.abs(dx) < 1e-8) {
    if (ax < minX || ax > maxX) return false;
  } else {
    const inv = 1 / dx;
    let tNear = (minX - ax) * inv;
    let tFar = (maxX - ax) * inv;
    if (tNear > tFar) {
      const tmp = tNear;
      tNear = tFar;
      tFar = tmp;
    }
    t0 = Math.max(t0, tNear);
    t1 = Math.min(t1, tFar);
    if (t0 > t1) return false;
  }

  if (Math.abs(dz) < 1e-8) {
    if (az < minZ || az > maxZ) return false;
  } else {
    const inv = 1 / dz;
    let tNear = (minZ - az) * inv;
    let tFar = (maxZ - az) * inv;
    if (tNear > tFar) {
      const tmp = tNear;
      tNear = tFar;
      tFar = tmp;
    }
    t0 = Math.max(t0, tNear);
    t1 = Math.min(t1, tFar);
    if (t0 > t1) return false;
  }

  return t0 <= t1;
}

function segmentIntersectsCircle(
  ax: number,
  az: number,
  bx: number,
  bz: number,
  cx: number,
  cz: number,
  radius: number,
): boolean {
  const dx = bx - ax;
  const dz = bz - az;
  const lenSq = dx * dx + dz * dz;
  if (lenSq < 1e-8) {
    return (ax - cx) * (ax - cx) + (az - cz) * (az - cz) <= radius * radius;
  }
  const t = Math.max(0, Math.min(1, ((cx - ax) * dx + (cz - az) * dz) / lenSq));
  const px = ax + dx * t - cx;
  const pz = az + dz * t - cz;
  return px * px + pz * pz <= radius * radius;
}

export function hasLineOfSight(
  ax: number,
  az: number,
  bx: number,
  bz: number,
  smokeClouds: readonly SmokeCloud[],
  allowLowCoverPeek = true,
): boolean {
  for (let i = 0; i < WALL_AABBS.length; i++) {
    const box = WALL_AABBS[i];
    if (allowLowCoverPeek && box.id.startsWith('parapet-')) continue;
    if (segmentIntersectsAabb(ax, az, bx, bz, box.minX, box.maxX, box.minZ, box.maxZ)) {
      return false;
    }
  }
  for (let i = 0; i < CIRCLE_OBSTACLES.length; i++) {
    const c = CIRCLE_OBSTACLES[i];
    if (c.id === 'shrine-brazier') continue;
    if (segmentIntersectsCircle(ax, az, bx, bz, c.x, c.z, c.radius * 0.88)) {
      return false;
    }
  }
  for (let i = 0; i < smokeClouds.length; i++) {
    const s = smokeClouds[i];
    if (!s.active) continue;
    if (segmentIntersectsCircle(ax, az, bx, bz, s.x, s.z, s.radius)) {
      return false;
    }
  }
  return true;
}

export function isBlockedByLowParapet(ax: number, az: number, bx: number, bz: number): boolean {
  for (let i = 0; i < PARAPET_SPECS.length; i++) {
    const p = PARAPET_SPECS[i];
    if (segmentIntersectsAabb(ax, az, bx, bz, p.minX, p.maxX, p.minZ, p.maxZ)) {
      return true;
    }
  }
  return false;
}

export class NavigationCache {
  private readonly blocked = new Uint8Array(GRID_COUNT);
  private readonly dist = new Float32Array(GRID_COUNT);
  private readonly flowX = new Float32Array(GRID_COUNT);
  private readonly flowZ = new Float32Array(GRID_COUNT);
  private readonly queue = new Int32Array(GRID_COUNT);
  private readonly inQueue = new Uint8Array(GRID_COUNT);

  private readonly hashHead = new Int16Array(HASH_BUCKETS);
  private readonly hashNext = new Int16Array(MAX_HASH_UNITS);

  private cachedGoalCol = -999;
  private cachedGoalRow = -999;
  public rebuildCount = 0;

  constructor() {
    for (let r = 0; r < GRID_ROWS; r++) {
      const wz = GRID_MIN_Z + r + 0.5;
      for (let c = 0; c < GRID_COLS; c++) {
        const wx = GRID_MIN_X + c + 0.5;
        this.blocked[r * GRID_COLS + c] = isPointBlocked(wx, wz, 0.36) ? 1 : 0;
      }
    }
    this.dist.fill(1e6);
    this.hashHead.fill(-1);
    this.hashNext.fill(-1);
  }

  private worldToCol(x: number): number {
    return Math.max(0, Math.min(GRID_COLS - 1, Math.floor(x - GRID_MIN_X)));
  }

  private worldToRow(z: number): number {
    return Math.max(0, Math.min(GRID_ROWS - 1, Math.floor(z - GRID_MIN_Z)));
  }

  public ensureFlowFieldForTarget(targetX: number, targetZ: number): void {
    let gCol = this.worldToCol(targetX);
    let gRow = this.worldToRow(targetZ);

    // If goal cell is blocked (e.g. hugging wall), snap to nearest open neighbor
    if (this.blocked[gRow * GRID_COLS + gCol]) {
      let bestCol = gCol;
      let bestRow = gRow;
      let bestD = 99;
      for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -2; dc <= 2; dc++) {
          const nc = gCol + dc;
          const nr = gRow + dr;
          if (nc < 0 || nc >= GRID_COLS || nr < 0 || nr >= GRID_ROWS) continue;
          if (!this.blocked[nr * GRID_COLS + nc]) {
            const d = dc * dc + dr * dr;
            if (d < bestD) {
              bestD = d;
              bestCol = nc;
              bestRow = nr;
            }
          }
        }
      }
      gCol = bestCol;
      gRow = bestRow;
    }

    if (gCol === this.cachedGoalCol && gRow === this.cachedGoalRow) return;
    this.cachedGoalCol = gCol;
    this.cachedGoalRow = gRow;
    this.rebuildCount += 1;

    this.dist.fill(1e6);
    this.inQueue.fill(0);
    const goalIdx = gRow * GRID_COLS + gCol;
    this.dist[goalIdx] = 0;

    let head = 0;
    let tail = 0;
    let queueCount = 1;
    this.queue[tail] = goalIdx;
    tail = (tail + 1) % GRID_COUNT;
    this.inQueue[goalIdx] = 1;

    const dirs = [
      [1, 0, 1.0],
      [-1, 0, 1.0],
      [0, 1, 1.0],
      [0, -1, 1.0],
      [1, 1, 1.414],
      [-1, 1, 1.414],
      [1, -1, 1.414],
      [-1, -1, 1.414],
    ];

    while (queueCount > 0) {
      const cur = this.queue[head];
      head = (head + 1) % GRID_COUNT;
      queueCount--;
      this.inQueue[cur] = 0;
      const curC = cur % GRID_COLS;
      const curR = (cur - curC) / GRID_COLS;
      const curD = this.dist[cur];

      for (let d = 0; d < 8; d++) {
        const dc = dirs[d][0];
        const dr = dirs[d][1];
        const nc = curC + dc;
        const nr = curR + dr;
        if (nc < 0 || nc >= GRID_COLS || nr < 0 || nr >= GRID_ROWS) continue;
        const nIdx = nr * GRID_COLS + nc;
        if (this.blocked[nIdx]) continue;
        // Prevent diagonal corner cutting through blocked cardinal cells
        if (dc !== 0 && dr !== 0) {
          if (this.blocked[curR * GRID_COLS + nc] || this.blocked[nr * GRID_COLS + curC]) continue;
        }
        const cand = curD + dirs[d][2];
        if (cand < this.dist[nIdx]) {
          this.dist[nIdx] = cand;
          if (!this.inQueue[nIdx] && queueCount < GRID_COUNT) {
            this.queue[tail] = nIdx;
            tail = (tail + 1) % GRID_COUNT;
            queueCount++;
            this.inQueue[nIdx] = 1;
          }
        }
      }
    }

    // Compute gradient flow vectors
    for (let r = 0; r < GRID_ROWS; r++) {
      for (let c = 0; c < GRID_COLS; c++) {
        const idx = r * GRID_COLS + c;
        if (this.blocked[idx] || idx === goalIdx) {
          this.flowX[idx] = 0;
          this.flowZ[idx] = 0;
          continue;
        }
        let bestD = this.dist[idx];
        let vx = 0;
        let vz = 0;
        for (let dr = -1; dr <= 1; dr++) {
          for (let dc = -1; dc <= 1; dc++) {
            if (dc === 0 && dr === 0) continue;
            const nc = c + dc;
            const nr = r + dr;
            if (nc < 0 || nc >= GRID_COLS || nr < 0 || nr >= GRID_ROWS) continue;
            const nd = this.dist[nr * GRID_COLS + nc];
            if (nd < bestD) {
              bestD = nd;
              vx = dc;
              vz = dr;
            }
          }
        }
        const len = Math.hypot(vx, vz);
        if (len > 0) {
          this.flowX[idx] = vx / len;
          this.flowZ[idx] = vz / len;
        } else {
          this.flowX[idx] = 0;
          this.flowZ[idx] = 0;
        }
      }
    }
  }

  public sampleFlow(x: number, z: number): { fx: number; fz: number } {
    const c = this.worldToCol(x);
    const r = this.worldToRow(z);
    const idx = r * GRID_COLS + c;
    return { fx: this.flowX[idx], fz: this.flowZ[idx] };
  }

  public buildSpatialHash(units: readonly SquadUnit[]): void {
    this.hashHead.fill(-1);
    const limit = Math.min(units.length, MAX_HASH_UNITS);
    for (let i = 0; i < limit; i++) {
      const u = units[i];
      if (!u.active || !u.alive) continue;
      const hc = Math.max(0, Math.min(HASH_COLS - 1, Math.floor((u.x - GRID_MIN_X) / HASH_CELL)));
      const hr = Math.max(0, Math.min(HASH_ROWS - 1, Math.floor((u.z - GRID_MIN_Z) / HASH_CELL)));
      const bucket = hr * HASH_COLS + hc;
      this.hashNext[i] = this.hashHead[bucket];
      this.hashHead[bucket] = i;
    }
  }

  public computeSeparation(
    unitIdx: number,
    ux: number,
    uz: number,
    units: readonly SquadUnit[],
    desiredSpacing = 1.35,
  ): { sx: number; sz: number } {
    const hc = Math.max(0, Math.min(HASH_COLS - 1, Math.floor((ux - GRID_MIN_X) / HASH_CELL)));
    const hr = Math.max(0, Math.min(HASH_ROWS - 1, Math.floor((uz - GRID_MIN_Z) / HASH_CELL)));
    let sx = 0;
    let sz = 0;
    const minSq = desiredSpacing * desiredSpacing;

    for (let dr = -1; dr <= 1; dr++) {
      const nr = hr + dr;
      if (nr < 0 || nr >= HASH_ROWS) continue;
      for (let dc = -1; dc <= 1; dc++) {
        const nc = hc + dc;
        if (nc < 0 || nc >= HASH_COLS) continue;
        let idx = this.hashHead[nr * HASH_COLS + nc];
        while (idx !== -1) {
          if (idx !== unitIdx) {
            const other = units[idx];
            const dx = ux - other.x;
            const dz = uz - other.z;
            const dSq = dx * dx + dz * dz;
            if (dSq < minSq) {
              if (dSq > 1e-5) {
                const d = Math.sqrt(dSq);
                const push = (desiredSpacing - d) / desiredSpacing;
                sx += (dx / d) * push;
                sz += (dz / d) * push;
              } else {
                // Deterministic tie-breaker when stacked
                const ang = (unitIdx * 1.732) % (Math.PI * 2);
                sx += Math.cos(ang);
                sz += Math.sin(ang);
              }
            }
          }
          idx = this.hashNext[idx];
        }
      }
    }
    return { sx, sz };
  }

  public queryUnitsInRadius(
    cx: number,
    cz: number,
    radius: number,
    units: readonly SquadUnit[],
    callback: (unit: SquadUnit, dist: number) => void,
  ): void {
    const minC = Math.max(0, Math.floor((cx - radius - GRID_MIN_X) / HASH_CELL));
    const maxC = Math.min(HASH_COLS - 1, Math.floor((cx + radius - GRID_MIN_X) / HASH_CELL));
    const minR = Math.max(0, Math.floor((cz - radius - GRID_MIN_Z) / HASH_CELL));
    const maxR = Math.min(HASH_ROWS - 1, Math.floor((cz + radius - GRID_MIN_Z) / HASH_CELL));
    const rSq = radius * radius;

    for (let r = minR; r <= maxR; r++) {
      for (let c = minC; c <= maxC; c++) {
        let idx = this.hashHead[r * HASH_COLS + c];
        while (idx !== -1) {
          const u = units[idx];
          const dx = u.x - cx;
          const dz = u.z - cz;
          const dSq = dx * dx + dz * dz;
          if (dSq <= rSq) {
            callback(u, Math.sqrt(dSq));
          }
          idx = this.hashNext[idx];
        }
      }
    }
  }
}
