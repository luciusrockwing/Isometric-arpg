import { hasLineOfSight, isBlockedByLowParapet, NavigationCache } from './navigation';
import type {
  CoverNode,
  ProjectileKind,
  SimEvent,
  SimProjectile,
  SimWorld,
  SmokeCloud,
  SquadOrderKind,
  SquadUnit,
  UnitRole,
} from './types';
import {
  distance2D,
  getSurfaceMaterialAt,
  resolveWorldCollisions,
  WORLD_CONSTANTS,
} from './worldLayout';

export const AI_BATCH_COUNT = 6; // 60 Hz / 6 = 10 Hz per unit

export function nextRand(world: SimWorld): number {
  world.rngState = (world.rngState * 1664525 + 1013904223) >>> 0;
  return world.rngState / 4294967296;
}

function normalize2D(x: number, z: number): { x: number; z: number; len: number } {
  const len = Math.hypot(x, z);
  if (len < 1e-5) return { x: 0, z: 0, len: 0 };
  return { x: x / len, z: z / len, len };
}

function pushEvent(world: SimWorld, ev: SimEvent): void {
  world.events.push(ev);
}

export function spawnProjectile(
  world: SimWorld,
  opts: {
    fromPlayer: boolean;
    kind: ProjectileKind;
    x: number;
    y: number;
    z: number;
    targetX: number;
    targetZ: number;
    speed: number;
    damage: number;
    splashRadius: number;
    arcHeight?: number;
  },
): SimProjectile | null {
  let slot: SimProjectile | null = null;
  for (let i = 0; i < world.projectiles.length; i++) {
    if (!world.projectiles[i].active) {
      slot = world.projectiles[i];
      break;
    }
  }
  if (!slot) return null;

  const dx = opts.targetX - opts.x;
  const dz = opts.targetZ - opts.z;
  const horizDist = Math.max(0.5, Math.hypot(dx, dz));
  const flightTime = Math.max(0.18, Math.min(2.2, horizDist / opts.speed));

  slot.active = true;
  slot.fromPlayer = opts.fromPlayer;
  slot.kind = opts.kind;
  slot.x = opts.x;
  slot.y = opts.y;
  slot.z = opts.z;
  slot.targetX = opts.targetX;
  slot.targetZ = opts.targetZ;
  slot.vx = dx / flightTime;
  slot.vz = dz / flightTime;
  const arc = opts.arcHeight ?? 0;
  if (arc > 0) {
    // Ballistic vertical launch so y(flightTime) = 0.08 with g = 14
    const g = 14.0;
    slot.vy = (0.08 - opts.y + 0.5 * g * flightTime * flightTime) / flightTime;
  } else {
    slot.vy = (1.0 - opts.y) / flightTime;
  }
  slot.life = 0;
  slot.maxLife = opts.kind === 'crossbow_bolt' || opts.kind === 'sun_bolt' ? 1.55 : flightTime;
  slot.damage = opts.damage;
  slot.splashRadius = opts.splashRadius;
  return slot;
}

export function deploySmokeCloud(world: SimWorld, x: number, z: number, radius = 3.1, duration = 7.5): void {
  let slot: SmokeCloud | null = null;
  let oldestIdx = 0;
  let minLife = Infinity;
  for (let i = 0; i < world.smokeClouds.length; i++) {
    if (!world.smokeClouds[i].active) {
      slot = world.smokeClouds[i];
      break;
    }
    if (world.smokeClouds[i].life < minLife) {
      minLife = world.smokeClouds[i].life;
      oldestIdx = i;
    }
  }
  if (!slot) slot = world.smokeClouds[oldestIdx];
  slot.active = true;
  slot.x = x;
  slot.z = z;
  slot.radius = radius;
  slot.life = duration;
  slot.maxLife = duration;
  pushEvent(world, { type: 'smoke_deploy', x, z, radius });
}

export function scoreCoverNode(
  node: CoverNode,
  unitId: number,
  unitX: number,
  unitZ: number,
  threatX: number,
  threatZ: number,
  smokeClouds: readonly SmokeCloud[],
): number {
  if (node.occupiedBy !== -1 && node.occupiedBy !== unitId) return -999;

  const toThreatX = threatX - node.x;
  const toThreatZ = threatZ - node.z;
  const threatDist = Math.hypot(toThreatX, toThreatZ);
  if (threatDist < 1.8) return -500; // Too close to melee threat

  const tnx = toThreatX / threatDist;
  const tnz = toThreatZ / threatDist;
  // Cover normal points from cover pocket into the solid parapet/pillar
  const shieldDot = node.nx * tnx + node.nz * tnz;
  if (shieldDot < 0.25) return -250; // Exposed side of cover

  const moveDist = Math.hypot(node.x - unitX, node.z - unitZ);
  let score = shieldDot * 48 - moveDist * 2.1;

  // Ideal engagement band (5.5m - 12m)
  if (threatDist >= 5.0 && threatDist <= 13.0) score += 16;
  else score -= Math.abs(threatDist - 8.5) * 1.4;

  // Bonus for low parapets that allow crouch/peek firing
  if (node.height === 'low') score += 9;

  // Bonus if unit can peek/fire over or around this cover
  if (hasLineOfSight(node.x, node.z, threatX, threatZ, smokeClouds, node.height === 'low')) {
    score += 14;
  }

  return score;
}

export function applySuppressionAndSplash(
  world: SimWorld,
  nav: NavigationCache,
  cx: number,
  cz: number,
  radius: number,
  damage: number,
  suppressionAmt: number,
  hitsPlayer: boolean,
  hitsUnits: boolean,
): void {
  const p = world.player;
  if (hitsPlayer && p.action !== 'ko' && !p.invulnerable) {
    const dp = distance2D(p.x, p.z, cx, cz);
    if (dp <= radius + p.radius) {
      const falloff = Math.max(0.35, 1 - dp / (radius + p.radius));
      let dmg = Math.round(damage * falloff);
      if (p.action === 'block' && p.stamina > 6) {
        p.stamina = Math.max(0, p.stamina - 14);
        dmg = Math.max(2, Math.round(dmg * 0.35));
        pushEvent(world, { type: 'block_deflect', x: p.x, z: p.z, amount: dmg });
      } else {
        p.hp = Math.max(0, p.hp - dmg);
        p.hitFlashTimer = 0.1;
        world.stats.damageTaken += dmg;
        world.trauma = Math.min(1, world.trauma + 0.28);
        pushEvent(world, { type: 'hit_player', x: p.x, z: p.z, amount: dmg });
        if (p.hp <= 0) {
          p.hp = 0;
          p.action = 'ko';
          p.actionTimer = 0;
          world.koBeatTimer = 0.55;
          pushEvent(world, { type: 'player_ko', x: p.x, z: p.z });
        }
      }
    }
  }

  if (hitsUnits) {
    const queryR = radius + 2.4;
    nav.queryUnitsInRadius(cx, cz, queryR, world.units, (u, dist) => {
      // Near-misses and splash both inflict suppression
      const suppFactor = Math.max(0.2, 1 - dist / queryR);
      u.suppression = Math.min(100, u.suppression + suppressionAmt * suppFactor);
      u.morale = Math.max(0, u.morale - suppressionAmt * 0.32 * suppFactor);

      // Reactive dive away from blast center if caught in outer zone
      if (dist > 0.2 && dist <= radius * 1.15 && u.action !== 'dive' && u.action !== 'ko') {
        const away = normalize2D(u.x - cx, u.z - cz);
        if (away.len > 0) {
          u.diveDirX = away.x;
          u.diveDirZ = away.z;
          u.action = 'dive';
          u.actionTimer = 0;
          u.actionDuration = 0.44;
          u.crouching = true;
          pushEvent(world, { type: 'unit_dive', x: u.x, z: u.z });
        }
      }

      if (dist <= radius + u.radius) {
        const coverMitigation = u.crouching && u.coverNodeId >= 0 ? 0.52 : 1.0;
        const falloff = Math.max(0.3, 1 - dist / (radius + u.radius));
        const finalDmg = Math.max(1, Math.round(damage * falloff * coverMitigation));
        damageSquadUnit(world, u, finalDmg, cx, cz);
      }
    });
  }
}

export function damageSquadUnit(
  world: SimWorld,
  u: SquadUnit,
  damage: number,
  sourceX: number,
  sourceZ: number,
): void {
  if (!u.active || !u.alive) return;
  u.hp = Math.max(0, u.hp - damage);
  u.hitFlashTimer = 0.09;
  u.suppression = Math.min(100, u.suppression + 26);
  u.morale = Math.max(0, u.morale - 18);

  const away = normalize2D(u.x - sourceX, u.z - sourceZ);
  if (u.hp <= 0) {
    u.hp = 0;
    u.alive = false;
    u.action = 'ko';
    u.actionTimer = 0;
    u.actionDuration = 1.1;
    u.crouching = false;
    if (u.coverNodeId >= 0 && world.coverNodes[u.coverNodeId]) {
      world.coverNodes[u.coverNodeId].occupiedBy = -1;
      u.coverNodeId = -1;
    }
    u.vx = (away.len > 0 ? away.x : 0.4) * 3.8;
    u.vz = (away.len > 0 ? away.z : 0.4) * 3.8;
    u.koY = 0.12;
    u.koVelY = 3.4;
    u.koPitch = 0;
    u.koRoll = 0;
    u.koDecay = 18.0; // linger visibly as defeated body before pool recycle
    world.stats.unitsDefeated += 1;
    world.stats.hitsLanded += 1;
    world.inventory.essence += 18;
    pushEvent(world, {
      type: 'unit_ko',
      x: u.x,
      z: u.z,
      nx: away.x,
      nz: away.z,
      surface: getSurfaceMaterialAt(u.x, u.z),
    });
  } else {
    if (u.action !== 'dive' && u.suppression > 42) {
      u.action = 'flinch';
      u.actionTimer = 0;
      u.actionDuration = 0.24;
      u.crouching = true;
    }
    const push = resolveWorldCollisions(u.x + away.x * 0.3, u.z + away.z * 0.3, u.radius, false);
    u.x = push.x;
    u.z = push.z;
    pushEvent(world, { type: 'unit_hit', x: u.x, z: u.z, amount: damage });
  }
}

function classifyPlayerSector(_x: number, z: number): SimWorld['director']['playerSector'] {
  if (z > 24.5) return 'shrine';
  if (z > 15.2) return 'forest_path';
  if (z >= 11.8) return 'archway';
  if (z >= 0) return 'south_courtyard';
  return 'north_courtyard';
}

function stepTacticalDirector(world: SimWorld, dt: number): void {
  world.director.thinkTimer -= dt;
  if (world.director.thinkTimer > 0) return;
  world.director.thinkTimer = 0.5; // 2 Hz strategic command evaluation

  const p = world.player;
  const sector = classifyPlayerSector(p.x, p.z);
  world.director.playerSector = sector;

  for (let s = 0; s < world.squads.length; s++) {
    const sq = world.squads[s];
    let alive = 0;
    let sumSupp = 0;
    for (let i = 0; i < world.units.length; i++) {
      const u = world.units[i];
      if (u.active && u.alive && u.squadId === s) {
        alive++;
        sumSupp += u.suppression;
      }
    }
    sq.aliveCount = alive;
    sq.avgSuppression = alive > 0 ? sumSupp / alive : 0;
    if (alive === 0) continue;

    // Assign coordinated squad roles based on squad index & battlefield state
    let order: SquadOrderKind = 'converge_assault';
    if (sq.avgSuppression >= 65) {
      order = 'regroup';
    } else if (sector === 'archway' || sector === 'forest_path') {
      order = s % 3 === 0 ? 'hold_choke' : s % 3 === 1 ? 'overwatch' : 'flank_left';
    } else if (s % 4 === 0) {
      order = 'hold_choke';
    } else if (s % 4 === 1) {
      order = 'overwatch';
    } else if (s % 4 === 2) {
      order = 'flank_left';
    } else {
      order = 'flank_right';
    }
    sq.order = order;

    // Compute squad tactical anchor offset around lastKnown player position
    const tx = sq.lastKnownX;
    const tz = sq.lastKnownZ;
    if (order === 'hold_choke') {
      sq.anchorX = sector === 'forest_path' || sector === 'shrine' ? WORLD_CONSTANTS.ARCH_CENTER_X : tx * 0.65;
      sq.anchorZ = sector === 'forest_path' || sector === 'shrine' ? 11.8 : Math.max(-11, tz - 3.6);
    } else if (order === 'flank_left') {
      sq.anchorX = Math.max(-11.5, tx - 5.8);
      sq.anchorZ = Math.max(-11.5, Math.min(12.2, tz - 1.4));
    } else if (order === 'flank_right') {
      sq.anchorX = Math.min(11.5, tx + 5.8);
      sq.anchorZ = Math.max(-11.5, Math.min(12.2, tz - 1.4));
    } else if (order === 'overwatch') {
      sq.anchorX = s % 2 === 0 ? -7.8 : 7.0;
      sq.anchorZ = tz > 2 ? -2.8 : 8.2;
    } else if (order === 'regroup') {
      sq.anchorX = s % 2 === 0 ? -8.4 : 7.2;
      sq.anchorZ = -8.4;
    } else {
      sq.anchorX = tx;
      sq.anchorZ = tz;
    }
  }

  world.director.directiveLabel =
    sector === 'archway'
      ? 'Choke Containment'
      : sector === 'north_courtyard'
        ? 'Sanctum Crossfire'
        : sector === 'south_courtyard'
          ? 'Flank Pincer'
          : 'Forest Overwatch';
}

function getRoleTuning(role: UnitRole): {
  speed: number;
  prefDist: number;
  fireRate: number;
  hp: number;
  radius: number;
} {
  switch (role) {
    case 'shieldbearer':
      return { speed: 3.1, prefDist: 2.1, fireRate: 1.35, hp: 58, radius: 0.46 };
    case 'skirmisher':
      return { speed: 4.5, prefDist: 2.0, fireRate: 1.05, hp: 38, radius: 0.39 };
    case 'crossbowman':
      return { speed: 3.6, prefDist: 9.8, fireRate: 2.15, hp: 34, radius: 0.38 };
    case 'alchemist':
      return { speed: 3.4, prefDist: 10.6, fireRate: 3.4, hp: 36, radius: 0.4 };
  }
}

function releaseCover(world: SimWorld, u: SquadUnit): void {
  if (u.coverNodeId >= 0 && world.coverNodes[u.coverNodeId]) {
    if (world.coverNodes[u.coverNodeId].occupiedBy === u.id) {
      world.coverNodes[u.coverNodeId].occupiedBy = -1;
    }
  }
  u.coverNodeId = -1;
}

function evaluateUnitAiSlice(world: SimWorld, u: SquadUnit): void {
  const p = world.player;
  const sq = world.squads[u.squadId];
  const distToPlayer = distance2D(u.x, u.z, p.x, p.z);

  // Perception update (blocked by walls, pillars, and smoke clouds)
  const canSee =
    p.action !== 'ko' &&
    distToPlayer <= 22.0 &&
    hasLineOfSight(u.x, u.z, p.x, p.z, world.smokeClouds, true);

  if (canSee) {
    sq.lastKnownX = p.x;
    sq.lastKnownZ = p.z;
    sq.lastSeenAge = 0;
    sq.hasVisual = true;
  }

  // Danger avoidance: check incoming fire_pot or sun_bolt projectiles targeting near unit
  if (u.action !== 'dive' && u.action !== 'ko') {
    for (let i = 0; i < world.projectiles.length; i++) {
      const pr = world.projectiles[i];
      if (!pr.active || pr.splashRadius < 1.2) continue;
      if (pr.kind !== 'fire_pot' && pr.kind !== 'sun_bolt') continue;
      const dToTarget = distance2D(u.x, u.z, pr.targetX, pr.targetZ);
      if (dToTarget < pr.splashRadius + 1.1) {
        const away = normalize2D(u.x - pr.targetX, u.z - pr.targetZ);
        u.diveDirX = away.len > 0 ? away.x : 1;
        u.diveDirZ = away.len > 0 ? away.z : 0;
        u.action = 'dive';
        u.actionTimer = 0;
        u.actionDuration = 0.46;
        u.crouching = true;
        pushEvent(world, { type: 'unit_dive', x: u.x, z: u.z });
        return;
      }
    }
  }

  // Smoke deployment utility when squad is suppressed or damaged
  if (
    (u.role === 'alchemist' || u.role === 'shieldbearer') &&
    sq.smokeCooldown <= 0 &&
    u.suppression >= 44 &&
    u.hp < u.maxHp * 0.72 &&
    u.action !== 'dive' &&
    u.action !== 'pop_smoke'
  ) {
    sq.smokeCooldown = 14.0;
    u.action = 'pop_smoke';
    u.actionTimer = 0;
    u.actionDuration = 0.35;
    u.crouching = true;
    const midX = (u.x + sq.lastKnownX) * 0.5;
    const midZ = (u.z + sq.lastKnownZ) * 0.5;
    const dir = normalize2D(midX - u.x, midZ - u.z);
    const sx = u.x + dir.x * Math.min(3.5, distance2D(u.x, u.z, sq.lastKnownX, sq.lastKnownZ) * 0.5);
    const sz = u.z + dir.z * Math.min(3.5, distance2D(u.x, u.z, sq.lastKnownX, sq.lastKnownZ) * 0.5);
    deploySmokeCloud(world, sx, sz, 3.2, 7.5);
    return;
  }

  // Locked actions finish naturally
  if (
    u.action === 'dive' ||
    u.action === 'flinch' ||
    u.action === 'staggered' ||
    u.action === 'melee_windup' ||
    u.action === 'melee_active' ||
    u.action === 'melee_recover' ||
    u.action === 'fire_bolt' ||
    u.action === 'throw_pot' ||
    u.action === 'pop_smoke'
  ) {
    // Under heavy suppression, break off melee windup
    if (u.action === 'melee_windup' && u.suppression >= 68) {
      u.action = 'take_cover';
      u.crouching = true;
    }
    return;
  }

  const threatX = sq.lastKnownX;
  const threatZ = sq.lastKnownZ;
  const distToThreat = distance2D(u.x, u.z, threatX, threatZ);
  const needsCover =
    u.suppression >= 38 ||
    u.role === 'crossbowman' ||
    u.role === 'alchemist' ||
    sq.order === 'overwatch' ||
    sq.order === 'regroup';

  // Evaluate best cover node in this staggered AI slice
  if (needsCover) {
    let bestId = -1;
    let bestScore = -120;
    for (let c = 0; c < world.coverNodes.length; c++) {
      const node = world.coverNodes[c];
      const sc = scoreCoverNode(node, u.id, u.x, u.z, threatX, threatZ, world.smokeClouds);
      if (sc > bestScore) {
        bestScore = sc;
        bestId = c;
      }
    }
    if (bestId !== -1 && bestId !== u.coverNodeId) {
      releaseCover(world, u);
      world.coverNodes[bestId].occupiedBy = u.id;
      u.coverNodeId = bestId;
    }
  } else {
    releaseCover(world, u);
  }

  // Decide tactical combat action
  u.crouching = u.suppression >= 45;
  const atCover =
    u.coverNodeId >= 0 && distance2D(u.x, u.z, world.coverNodes[u.coverNodeId].x, world.coverNodes[u.coverNodeId].z) < 0.85;

  if (atCover) {
    u.crouching = true;
  }

  const toThreat = normalize2D(threatX - u.x, threatZ - u.z);
  if (toThreat.len > 0) {
    u.targetFacingX = toThreat.x;
    u.targetFacingZ = toThreat.z;
  }

  // Ranged roles: crossbowman & alchemist peek & fire when LOS exists (or suppress lastKnown if recently seen)
  if ((u.role === 'crossbowman' || u.role === 'alchemist') && p.action !== 'ko' && sq.lastSeenAge < 5.5) {
    const firingLos = canSee || (sq.lastSeenAge < 2.2 && !isBlockedByLowParapet(u.x, u.z, threatX, threatZ));
    if (firingLos && u.cooldown <= 0 && u.suppression < 82 && distToThreat <= 16.5 && distToThreat >= 2.2) {
      // Aim-turn check before shooting (diegetic windup)
      u.action = 'peek_aim';
      u.actionTimer = 0;
      u.actionDuration = u.role === 'alchemist' ? 0.55 : 0.42;
      u.crouching = false;
      return;
    }
  }

  // Melee roles: skirmisher & shieldbearer strike when close and not pinned
  if ((u.role === 'skirmisher' || u.role === 'shieldbearer') && canSee && distToPlayer <= 2.35 && u.cooldown <= 0 && u.suppression < 62) {
    u.action = 'melee_windup';
    u.actionTimer = 0;
    u.actionDuration = u.role === 'shieldbearer' ? 0.48 : 0.36;
    u.attackHitApplied = false;
    u.crouching = false;
    return;
  }

  u.action = u.coverNodeId >= 0 ? 'take_cover' : 'move';
}

function stepUnitKinematics(world: SimWorld, nav: NavigationCache, u: SquadUnit, idx: number, dt: number): void {
  if (!u.active) return;

  if (u.hitFlashTimer > 0) u.hitFlashTimer = Math.max(0, u.hitFlashTimer - dt);

  if (!u.alive) {
    if (u.koDecay > 0) {
      u.koDecay -= dt;
      if (u.koY > 0.04 || u.koVelY > 0) {
        u.koVelY -= 16 * dt;
        u.koY = Math.max(0.04, u.koY + u.koVelY * dt);
        u.x += u.vx * dt;
        u.z += u.vz * dt;
        u.vx *= 0.92;
        u.vz *= 0.92;
        u.koPitch = Math.min(Math.PI * 0.48, u.koPitch + dt * 5.2);
        u.koRoll += dt * (u.id % 2 === 0 ? 3.2 : -3.2);
      }
      if (u.koDecay <= 0) {
        u.active = false;
      }
    }
    return;
  }

  // Suppression & morale natural recovery
  const coverRecoveryBoost = u.crouching && u.coverNodeId >= 0 ? 1.8 : 1.0;
  if (u.suppression > 0) u.suppression = Math.max(0, u.suppression - 11.5 * coverRecoveryBoost * dt);
  if (u.morale < 100) u.morale = Math.min(100, u.morale + 5.5 * dt);
  if (u.cooldown > 0) u.cooldown = Math.max(0, u.cooldown - dt);

  // Smooth readable aim-turn interpolation
  const fDot = u.facingX * u.targetFacingX + u.facingZ * u.targetFacingZ;
  if (fDot < 0.999) {
    const turnRate = Math.min(1, dt * 10.5);
    const nf = normalize2D(
      u.facingX + (u.targetFacingX - u.facingX) * turnRate,
      u.facingZ + (u.targetFacingZ - u.facingZ) * turnRate,
    );
    if (nf.len > 0) {
      u.facingX = nf.x;
      u.facingZ = nf.z;
    }
  }

  const p = world.player;
  const sq = world.squads[u.squadId];
  const tuning = getRoleTuning(u.role);

  if (u.action === 'dive') {
    u.actionTimer += dt;
    const spd = 7.4 * (1 - (u.actionTimer / u.actionDuration) * 0.5);
    u.vx = u.diveDirX * spd;
    u.vz = u.diveDirZ * spd;
    const res = resolveWorldCollisions(u.x + u.vx * dt, u.z + u.vz * dt, u.radius, false);
    u.x = res.x;
    u.z = res.z;
    if (u.actionTimer >= u.actionDuration) {
      u.action = 'take_cover';
      u.actionTimer = 0;
    }
    return;
  }

  if (u.action === 'flinch' || u.action === 'staggered' || u.action === 'pop_smoke') {
    u.actionTimer += dt;
    u.vx = 0;
    u.vz = 0;
    if (u.actionTimer >= u.actionDuration) {
      u.action = 'take_cover';
      u.actionTimer = 0;
    }
    return;
  }

  if (u.action === 'peek_aim') {
    u.actionTimer += dt;
    u.vx = 0;
    u.vz = 0;
    const aimDir = normalize2D(sq.lastKnownX - u.x, sq.lastKnownZ - u.z);
    if (aimDir.len > 0) {
      u.targetFacingX = aimDir.x;
      u.targetFacingZ = aimDir.z;
    }
    if (u.actionTimer >= u.actionDuration) {
      if (u.role === 'alchemist') {
        u.action = 'throw_pot';
        u.actionTimer = 0;
        u.actionDuration = 0.28;
        u.cooldown = tuning.fireRate + nextRand(world) * 0.9;
        // Lead target slightly
        const tx = sq.lastKnownX + (sq.hasVisual ? p.vx * 0.32 : 0) + (nextRand(world) - 0.5) * 1.1;
        const tz = sq.lastKnownZ + (sq.hasVisual ? p.vz * 0.32 : 0) + (nextRand(world) - 0.5) * 1.1;
        spawnProjectile(world, {
          fromPlayer: false,
          kind: 'fire_pot',
          x: u.x + u.facingX * 0.45,
          y: 1.35,
          z: u.z + u.facingZ * 0.45,
          targetX: tx,
          targetZ: tz,
          speed: 9.2,
          damage: 16,
          splashRadius: 2.35,
          arcHeight: 2.4,
        });
        pushEvent(world, { type: 'pot_throw', x: u.x, z: u.z, nx: u.facingX, nz: u.facingZ });
      } else {
        u.action = 'fire_bolt';
        u.actionTimer = 0;
        u.actionDuration = 0.24;
        u.cooldown = tuning.fireRate + nextRand(world) * 0.65;
        const spread = (u.suppression / 100) * 1.4 + (sq.hasVisual ? 0.25 : 1.15);
        const tx = sq.lastKnownX + (nextRand(world) - 0.5) * spread;
        const tz = sq.lastKnownZ + (nextRand(world) - 0.5) * spread;
        spawnProjectile(world, {
          fromPlayer: false,
          kind: 'crossbow_bolt',
          x: u.x + u.facingX * 0.45,
          y: 1.18,
          z: u.z + u.facingZ * 0.45,
          targetX: tx,
          targetZ: tz,
          speed: 19.5,
          damage: 11,
          splashRadius: 0.45,
        });
        pushEvent(world, { type: 'bolt_fire', x: u.x, z: u.z, nx: u.facingX, nz: u.facingZ });
      }
    }
    return;
  }

  if (u.action === 'fire_bolt' || u.action === 'throw_pot') {
    u.actionTimer += dt;
    u.vx = 0;
    u.vz = 0;
    if (u.actionTimer >= u.actionDuration) {
      u.action = u.coverNodeId >= 0 ? 'take_cover' : 'move';
      u.crouching = u.coverNodeId >= 0;
      u.actionTimer = 0;
    }
    return;
  }

  if (u.action === 'melee_windup') {
    u.actionTimer += dt;
    u.vx = 0;
    u.vz = 0;
    if (u.actionTimer >= u.actionDuration) {
      u.action = 'melee_active';
      u.actionTimer = 0;
      u.actionDuration = 0.14;
      u.attackHitApplied = false;
    }
    return;
  }

  if (u.action === 'melee_active') {
    u.actionTimer += dt;
    const step = 2.6 * dt;
    const res = resolveWorldCollisions(u.x + u.facingX * step, u.z + u.facingZ * step, u.radius, false);
    u.x = res.x;
    u.z = res.z;
    if (!u.attackHitApplied && p.action !== 'ko' && !p.invulnerable) {
      const dp = distance2D(u.x, u.z, p.x, p.z);
      if (dp <= 2.15 + p.radius) {
        u.attackHitApplied = true;
        if (p.action === 'parry' && p.parryWindowActive) {
          u.action = 'staggered';
          u.actionTimer = 0;
          u.actionDuration = 1.25;
          u.suppression = Math.min(100, u.suppression + 55);
          world.stats.parriesLanded += 1;
          pushEvent(world, { type: 'parry_success', x: u.x, z: u.z });
          return;
        }
        let dmg = u.role === 'shieldbearer' ? 12 : 9;
        if (p.action === 'block' && p.stamina > 6) {
          p.stamina = Math.max(0, p.stamina - 10);
          dmg = Math.max(1, Math.round(dmg * 0.3));
          pushEvent(world, { type: 'block_deflect', x: p.x, z: p.z, amount: dmg });
        } else {
          p.hp = Math.max(0, p.hp - dmg);
          p.hitFlashTimer = 0.08;
          world.stats.damageTaken += dmg;
          pushEvent(world, { type: 'hit_player', x: p.x, z: p.z, amount: dmg });
          if (p.hp <= 0) {
            p.hp = 0;
            p.action = 'ko';
            p.actionTimer = 0;
            world.koBeatTimer = 0.55;
            pushEvent(world, { type: 'player_ko', x: p.x, z: p.z });
          }
        }
      }
    }
    if (u.actionTimer >= u.actionDuration) {
      u.action = 'melee_recover';
      u.actionTimer = 0;
      u.actionDuration = 0.42;
      u.cooldown = tuning.fireRate;
    }
    return;
  }

  if (u.action === 'melee_recover') {
    u.actionTimer += dt;
    u.vx = 0;
    u.vz = 0;
    if (u.actionTimer >= u.actionDuration) {
      u.action = 'move';
      u.actionTimer = 0;
    }
    return;
  }

  // Movement: either toward assigned cover node or via cached flow field + flank offset + O(1) separation
  let goalX = sq.anchorX;
  let goalZ = sq.anchorZ;
  let usingCoverGoal = false;

  if (u.coverNodeId >= 0) {
    const cNode = world.coverNodes[u.coverNodeId];
    goalX = cNode.x;
    goalZ = cNode.z;
    usingCoverGoal = true;
  } else if (sq.order === 'converge_assault' || u.role === 'skirmisher' || u.role === 'shieldbearer') {
    // Spread units into flanking slots around player/anchor so they never stack
    const slotAngle = (u.flankSlot / 8) * Math.PI * 2;
    const ring = u.role === 'shieldbearer' ? 2.1 : 2.6;
    goalX = sq.lastKnownX + Math.cos(slotAngle) * ring;
    goalZ = sq.lastKnownZ + Math.sin(slotAngle) * ring;
  }

  const distToGoal = distance2D(u.x, u.z, goalX, goalZ);
  if (usingCoverGoal && distToGoal < 0.42) {
    u.vx = 0;
    u.vz = 0;
    u.crouching = true;
    const threatDir = normalize2D(sq.lastKnownX - u.x, sq.lastKnownZ - u.z);
    if (threatDir.len > 0) {
      u.targetFacingX = threatDir.x;
      u.targetFacingZ = threatDir.z;
    }
    return;
  }

  // Use cached flow field for long-range courtyard/arch navigation, direct vector when close
  let moveX = 0;
  let moveZ = 0;
  if (!usingCoverGoal && distance2D(u.x, u.z, sq.lastKnownX, sq.lastKnownZ) > 4.2 && sq.order === 'converge_assault') {
    const flow = nav.sampleFlow(u.x, u.z);
    moveX = flow.fx;
    moveZ = flow.fz;
  }
  if (Math.hypot(moveX, moveZ) < 0.1) {
    const direct = normalize2D(goalX - u.x, goalZ - u.z);
    moveX = direct.x;
    moveZ = direct.z;
  }

  // Spatial-hash anti-clumping separation
  const sep = nav.computeSeparation(idx, u.x, u.z, world.units, 1.45);
  const combined = normalize2D(moveX + sep.sx * 1.35, moveZ + sep.sz * 1.35);

  const suppSpeedMult = u.crouching ? 0.62 : u.suppression > 50 ? 0.82 : 1.0;
  const spd = tuning.speed * suppSpeedMult;
  u.vx = combined.x * spd;
  u.vz = combined.z * spd;

  if (combined.len > 0.1) {
    u.targetFacingX = combined.x;
    u.targetFacingZ = combined.z;
  }

  const prevX = u.x;
  const prevZ = u.z;
  const res = resolveWorldCollisions(u.x + u.vx * dt, u.z + u.vz * dt, u.radius, false);
  u.x = res.x;
  u.z = res.z;
  const moved = Math.hypot(u.x - prevX, u.z - prevZ);
  const prevStepBand = Math.floor(u.distanceMoved / 1.4);
  u.distanceMoved += moved;
  if (Math.floor(u.distanceMoved / 1.4) > prevStepBand && (world.stepCounter + u.id) % 3 === 0) {
    pushEvent(world, {
      type: 'footstep_scuff',
      x: u.x,
      z: u.z,
      nx: u.facingX,
      nz: u.facingZ,
      surface: getSurfaceMaterialAt(u.x, u.z),
    });
  }
}

function stepProjectiles(world: SimWorld, nav: NavigationCache, dt: number): void {
  let activeCount = 0;
  for (let i = 0; i < world.projectiles.length; i++) {
    const pr = world.projectiles[i];
    if (!pr.active) continue;
    activeCount++;

    pr.life += dt;
    if (pr.kind === 'fire_pot' || pr.kind === 'smoke_flask') {
      pr.vy -= 14.0 * dt;
    }
    pr.x += pr.vx * dt;
    pr.y += pr.vy * dt;
    pr.z += pr.vz * dt;

    // Ballistic landing check
    if ((pr.kind === 'fire_pot' || pr.kind === 'smoke_flask') && (pr.y <= 0.08 || pr.life >= pr.maxLife)) {
      pr.active = false;
      if (pr.kind === 'smoke_flask') {
        deploySmokeCloud(world, pr.x, pr.z, 3.2, 7.5);
      } else {
        const surf = getSurfaceMaterialAt(pr.x, pr.z);
        pushEvent(world, {
          type: 'pot_explode',
          x: pr.x,
          z: pr.z,
          radius: pr.splashRadius,
          surface: surf,
        });
        applySuppressionAndSplash(world, nav, pr.x, pr.z, pr.splashRadius, pr.damage, 48, true, true);
      }
      continue;
    }

    // Direct bolt collision against walls/obstacles
    if (pr.kind === 'crossbow_bolt' || pr.kind === 'sun_bolt') {
      if (pr.life >= pr.maxLife || !hasLineOfSight(pr.x - pr.vx * dt, pr.z - pr.vz * dt, pr.x, pr.z, [], false)) {
        pr.active = false;
        if (pr.kind === 'sun_bolt') {
          pushEvent(world, {
            type: 'sun_blast',
            x: pr.x,
            z: pr.z,
            radius: pr.splashRadius,
            surface: getSurfaceMaterialAt(pr.x, pr.z),
          });
          applySuppressionAndSplash(world, nav, pr.x, pr.z, pr.splashRadius, pr.damage, 62, false, true);
        } else {
          pushEvent(world, { type: 'bolt_impact', x: pr.x, z: pr.z, surface: 'stone' });
        }
        continue;
      }

      if (pr.fromPlayer) {
        // Check boss hit
        const b = world.boss;
        if (b.alive && distance2D(pr.x, pr.z, b.x, b.z) <= b.radius + 0.35) {
          pr.active = false;
          b.hp = Math.max(0, b.hp - pr.damage);
          b.hitFlashTimer = 0.08;
          if (b.hp <= b.maxHp * 0.5) b.phase2 = true;
          pushEvent(world, {
            type: 'sun_blast',
            x: pr.x,
            z: pr.z,
            radius: pr.splashRadius,
            surface: 'stone',
          });
          applySuppressionAndSplash(world, nav, pr.x, pr.z, pr.splashRadius, Math.round(pr.damage * 0.65), 62, false, true);
          if (b.hp <= 0) {
            b.hp = 0;
            b.alive = false;
            b.action = 'ko';
            b.actionTimer = 0;
            b.actionDuration = 0.65;
            world.quest.sentinelSlain = true;
            world.inventory.essence += 300;
            pushEvent(world, { type: 'boss_ko', x: b.x, z: b.z });
          }
          continue;
        }

        // Check unit hit
        let hitUnit: SquadUnit | null = null;
        nav.queryUnitsInRadius(pr.x, pr.z, 0.72, world.units, (u) => {
          if (!hitUnit) hitUnit = u;
        });
        if (hitUnit) {
          pr.active = false;
          pushEvent(world, {
            type: 'sun_blast',
            x: pr.x,
            z: pr.z,
            radius: pr.splashRadius,
            surface: getSurfaceMaterialAt(pr.x, pr.z),
          });
          applySuppressionAndSplash(world, nav, pr.x, pr.z, pr.splashRadius, pr.damage, 66, false, true);
          continue;
        }
      } else {
        // Enemy crossbow bolt vs player
        const p = world.player;
        if (p.action !== 'ko' && distance2D(pr.x, pr.z, p.x, p.z) <= p.radius + 0.28) {
          pr.active = false;
          if (!p.invulnerable) {
            if (p.action === 'parry' && p.parryWindowActive) {
              world.stats.parriesLanded += 1;
              pushEvent(world, { type: 'parry_success', x: p.x, z: p.z });
            } else if (p.action === 'block' && p.stamina > 5) {
              p.stamina = Math.max(0, p.stamina - 8);
              const dmg = Math.max(1, Math.round(pr.damage * 0.28));
              p.hp = Math.max(0, p.hp - dmg);
              world.stats.damageTaken += dmg;
              pushEvent(world, { type: 'block_deflect', x: p.x, z: p.z, amount: dmg });
            } else {
              p.hp = Math.max(0, p.hp - pr.damage);
              p.hitFlashTimer = 0.08;
              world.stats.damageTaken += pr.damage;
              pushEvent(world, { type: 'hit_player', x: p.x, z: p.z, amount: pr.damage });
              if (p.hp <= 0) {
                p.hp = 0;
                p.action = 'ko';
                p.actionTimer = 0;
                world.koBeatTimer = 0.55;
                pushEvent(world, { type: 'player_ko', x: p.x, z: p.z });
              }
            }
          }
          continue;
        }
      }
    }
  }
  world.metrics.activeProjectiles = activeCount;
}

export function stepTacticalAi(world: SimWorld, nav: NavigationCache, dt: number): void {
  const tStart = performance.now();

  world.stepCounter += 1;

  // Decay smoke clouds
  let activeSmokes = 0;
  for (let i = 0; i < world.smokeClouds.length; i++) {
    const s = world.smokeClouds[i];
    if (!s.active) continue;
    s.life -= dt;
    if (s.life <= 0) {
      s.active = false;
    } else {
      activeSmokes++;
    }
  }
  world.metrics.activeSmokes = activeSmokes;

  // Update squad blackboard timers
  for (let s = 0; s < world.squads.length; s++) {
    const sq = world.squads[s];
    sq.lastSeenAge += dt;
    sq.hasVisual = false;
    if (sq.smokeCooldown > 0) sq.smokeCooldown = Math.max(0, sq.smokeCooldown - dt);
    if (sq.barrageCooldown > 0) sq.barrageCooldown = Math.max(0, sq.barrageCooldown - dt);
  }

  // Build spatial hash + cached flow field toward player
  nav.buildSpatialHash(world.units);
  nav.ensureFlowFieldForTarget(world.player.x, world.player.z);

  // Run 2 Hz strategic commander
  stepTacticalDirector(world, dt);

  // Time-sliced AI evaluation (10 Hz per unit across 6 slices)
  const activeBatch = world.aiSliceCursor;
  world.aiSliceCursor = (world.aiSliceCursor + 1) % AI_BATCH_COUNT;
  let slicedEvaluated = 0;
  let activeCount = 0;

  for (let i = 0; i < world.units.length; i++) {
    const u = world.units[i];
    if (!u.active) continue;
    if (u.alive) activeCount++;
    if (u.alive && u.aiBatch === activeBatch) {
      evaluateUnitAiSlice(world, u);
      slicedEvaluated++;
    }
    stepUnitKinematics(world, nav, u, i, dt);
  }

  stepProjectiles(world, nav, dt);

  world.metrics.activeUnits = activeCount;
  world.metrics.aiSlicesLastTick = slicedEvaluated;
  world.metrics.aiTickMs = Number((performance.now() - tStart).toFixed(3));
}

export function spawnCourtyardGarrison(world: SimWorld): void {
  // Clear existing units
  for (let i = 0; i < world.units.length; i++) {
    world.units[i].active = false;
    world.units[i].alive = false;
    world.units[i].coverNodeId = -1;
  }
  for (let c = 0; c < world.coverNodes.length; c++) {
    world.coverNodes[c].occupiedBy = -1;
  }

  // 10 tactical squad units placed well clear (>11m) of player courtyard spawn (-3.8, 7.2)
  const specs: Array<{ role: UnitRole; squadId: number; x: number; z: number; slot: number }> = [
    // Squad 0: North-West vanguard (parapet-nw sector)
    { role: 'shieldbearer', squadId: 0, x: -8.6, z: -4.2, slot: 0 },
    { role: 'skirmisher', squadId: 0, x: -6.8, z: -4.8, slot: 1 },
    { role: 'crossbowman', squadId: 0, x: -9.5, z: -9.6, slot: 2 },
    // Squad 1: North-East overwatch (altar / parapet-ne flank)
    { role: 'shieldbearer', squadId: 1, x: 7.4, z: -3.2, slot: 3 },
    { role: 'alchemist', squadId: 1, x: 8.8, z: -4.6, slot: 4 },
    { role: 'crossbowman', squadId: 1, x: 6.2, z: -10.8, slot: 5 },
    { role: 'skirmisher', squadId: 1, x: 9.8, z: 0.4, slot: 6 },
    // Squad 2: Forest trail patrol south of archway
    { role: 'skirmisher', squadId: 2, x: -3.8, z: 19.6, slot: 7 },
    { role: 'crossbowman', squadId: 2, x: -6.4, z: 22.8, slot: 0 },
    { role: 'alchemist', squadId: 2, x: 1.6, z: 24.4, slot: 1 },
  ];

  for (let i = 0; i < specs.length && i < world.units.length; i++) {
    const s = specs[i];
    const u = world.units[i];
    const tuning = getRoleTuning(s.role);
    u.active = true;
    u.alive = true;
    u.role = s.role;
    u.squadId = s.squadId;
    u.x = s.x;
    u.z = s.z;
    u.vx = 0;
    u.vz = 0;
    u.facingX = 0;
    u.facingZ = 1;
    u.targetFacingX = 0;
    u.targetFacingZ = 1;
    u.radius = tuning.radius;
    u.hp = tuning.hp;
    u.maxHp = tuning.hp;
    u.suppression = 0;
    u.morale = 100;
    u.action = 'idle';
    u.actionTimer = 0;
    u.actionDuration = 0;
    u.attackHitApplied = false;
    u.cooldown = 0.85 + (i % 3) * 0.25; // >0.5s initial readiness delay
    u.hitFlashTimer = 0;
    u.distanceMoved = 0;
    u.coverNodeId = -1;
    u.crouching = false;
    u.aiBatch = i % AI_BATCH_COUNT;
    u.flankSlot = s.slot;
    u.koY = 0;
    u.koVelY = 0;
    u.koPitch = 0;
    u.koRoll = 0;
    u.koDecay = 0;
  }

  for (let s = 0; s < world.squads.length; s++) {
    world.squads[s].lastKnownX = world.player.x;
    world.squads[s].lastKnownZ = world.player.z;
    world.squads[s].lastSeenAge = 0;
  }
  world.metrics.stressMode = false;
}

export function spawnStressWave(world: SimWorld, count = 60): void {
  const capped = Math.min(count, world.units.length);
  for (let i = 0; i < world.units.length; i++) {
    world.units[i].active = false;
    world.units[i].alive = false;
    world.units[i].coverNodeId = -1;
  }
  for (let c = 0; c < world.coverNodes.length; c++) {
    world.coverNodes[c].occupiedBy = -1;
  }

  const roles: UnitRole[] = ['skirmisher', 'crossbowman', 'shieldbearer', 'alchemist'];
  // 6 squad staging zones across courtyard + forest flank
  const anchors: Array<[number, number]> = [
    [-9.5, -9.5],
    [0.5, -10.5],
    [9.5, -9.5],
    [-9.5, 1.5],
    [9.5, 4.5],
    [-3.5, 19.5],
  ];

  for (let i = 0; i < capped; i++) {
    const u = world.units[i];
    const squadId = i % 6;
    const role = roles[(i + squadId) % roles.length];
    const tuning = getRoleTuning(role);
    const [ax, az] = anchors[squadId];
    const ang = ((Math.floor(i / 6) * 2.39996) % (Math.PI * 2));
    const rad = 1.2 + (Math.floor(i / 6) % 3) * 1.1;
    const pos = resolveWorldCollisions(ax + Math.cos(ang) * rad, az + Math.sin(ang) * rad, tuning.radius, false);

    u.active = true;
    u.alive = true;
    u.role = role;
    u.squadId = squadId;
    u.x = pos.x;
    u.z = pos.z;
    u.vx = 0;
    u.vz = 0;
    u.facingX = 0;
    u.facingZ = 1;
    u.targetFacingX = 0;
    u.targetFacingZ = 1;
    u.radius = tuning.radius;
    u.hp = tuning.hp;
    u.maxHp = tuning.hp;
    u.suppression = 0;
    u.morale = 100;
    u.action = 'move';
    u.actionTimer = 0;
    u.actionDuration = 0;
    u.attackHitApplied = false;
    u.cooldown = 0.5 + (i % 6) * 0.25;
    u.hitFlashTimer = 0;
    u.distanceMoved = 0;
    u.coverNodeId = -1;
    u.crouching = false;
    u.aiBatch = i % AI_BATCH_COUNT;
    u.flankSlot = i % 8;
    u.koY = 0;
    u.koVelY = 0;
    u.koPitch = 0;
    u.koRoll = 0;
    u.koDecay = 0;
  }

  for (let s = 0; s < world.squads.length; s++) {
    world.squads[s].lastKnownX = world.player.x;
    world.squads[s].lastKnownZ = world.player.z;
    world.squads[s].lastSeenAge = 0;
  }
  world.metrics.stressMode = true;
  world.metrics.activeUnits = capped;
}
