import {
  computeDerivedStats,
  createInitialInventory,
  equipItemFromSatchel,
  ITEM_CATALOG,
  stowEquippedSlot,
  addSatchelItem,
} from './inventory';
import { NavigationCache } from './navigation';
import {
  applySuppressionAndSplash,
  damageSquadUnit,
  spawnCourtyardGarrison,
  spawnProjectile,
  spawnStressWave,
  stepTacticalAi,
} from './tacticalAi';
import type {
  EquipSlot,
  ModalKind,
  SettingsState,
  SimEvent,
  SimInput,
  SimWorld,
  SquadUnit,
  TimePhase,
} from './types';
import {
  distance2D,
  generateInitialCoverNodes,
  getSurfaceMaterialAt,
  isNearAltar,
  isNearShrine,
  resolveWorldCollisions,
  WORLD_CONSTANTS,
} from './worldLayout';

const UNIT_POOL_CAPACITY = 72;
const PROJECTILE_POOL_CAPACITY = 160;
const SMOKE_POOL_CAPACITY = 16;
const SQUAD_COUNT = 8;

const worldNavMap = new WeakMap<SimWorld, NavigationCache>();
export function getWorldNav(world: SimWorld): NavigationCache {
  let nav = worldNavMap.get(world);
  if (!nav) {
    nav = new NavigationCache();
    worldNavMap.set(world, nav);
  }
  return nav;
}

export const FIXED_DT = 1 / 60;
export const INPUT_BUFFER_SECONDS = 0.12;

export const COMBAT_TUNING = {
  PLAYER_MOVE_SPEED: 6.2,
  PLAYER_BLOCK_SPEED_MULT: 0.54,
  DODGE_SPEED: 13.8,
  DODGE_DURATION: 0.34,
  DODGE_IFRAME_START: 0.02,
  DODGE_IFRAME_END: 0.25,
  DODGE_COST: 22,
  QUICK_CUT_COST: 14,
  QUICK_CUT_WINDUP: 0.09,
  QUICK_CUT_ACTIVE: 0.12,
  QUICK_CUT_RECOVERY: 0.16,
  QUICK_CUT_RANGE: 2.75,
  HEAVY_STRIKE_COST: 26,
  HEAVY_STRIKE_WINDUP: 0.24,
  HEAVY_STRIKE_ACTIVE: 0.14,
  HEAVY_STRIKE_RECOVERY: 0.25,
  HEAVY_STRIKE_RANGE: 3.1,
  PARRY_COST: 12,
  PARRY_WINDOW: 0.19,
  PARRY_DURATION: 0.38,
  SUN_BOLT_COST: 18,
  SUN_BOLT_WINDUP: 0.11,
  SUN_BOLT_DURATION: 0.28,
  HEAL_DURATION: 0.32,
  HEAL_AMOUNT: 45,
  STAMINA_REGEN_DELAY: 0.6,
  DAY_CYCLE_SECONDS: 90,
} as const;

export function createDefaultSettings(): SettingsState {
  return {
    qualityPreset: 'high',
    renderScale: 1.0,
    shadowQuality: 'high',
    worldDetail: 'high',
    contactShadows: true,
    soundEnabled: true,
    masterVolume: 0.75,
    autoCycleTime: true,
    cameraPreset: 'balanced',
    touchControls: 'auto',
    touchStickMode: 'soft_follow',
    showTelemetry: false,
  };
}

export function getTimePhase(dayTime: number): TimePhase {
  const t = ((dayTime % 1) + 1) % 1;
  if (t >= 0.48 && t < 0.70) return 'sunset';
  if (t >= 0.70 || t < 0.18) return 'night';
  return 'day';
}

export function setTimePhase(world: SimWorld, phase: TimePhase): void {
  if (phase === 'day') world.dayTime = 0.31;
  else if (phase === 'sunset') world.dayTime = 0.56;
  else world.dayTime = 0.84;
}

export function getQuestCompletedCount(world: SimWorld): number {
  let count = 0;
  if (world.quest.shrineLit) count++;
  if (world.quest.sentinelSlain) count++;
  if (world.quest.altarClaimed) count++;
  return count;
}

export interface CreateWorldOptions {
  fixture?: 'title' | 'courtyard' | 'shrine' | 'victory';
  modal?: ModalKind;
  time?: TimePhase;
  stress?: boolean;
}

function createEmptyUnitSlot(id: number): SquadUnit {
  return {
    id,
    active: false,
    alive: false,
    role: 'skirmisher',
    squadId: 0,
    x: 0,
    z: 0,
    vx: 0,
    vz: 0,
    facingX: 0,
    facingZ: 1,
    targetFacingX: 0,
    targetFacingZ: 1,
    radius: 0.4,
    hp: 38,
    maxHp: 38,
    suppression: 0,
    morale: 100,
    action: 'idle',
    actionTimer: 0,
    actionDuration: 0,
    attackHitApplied: false,
    cooldown: 0,
    hitFlashTimer: 0,
    distanceMoved: 0,
    coverNodeId: -1,
    crouching: false,
    aiBatch: id % 6,
    flankSlot: id % 8,
    diveDirX: 0,
    diveDirZ: 1,
    koY: 0,
    koVelY: 0,
    koPitch: 0,
    koRoll: 0,
    koDecay: 0,
  };
}

export function createInitialWorld(opts: CreateWorldOptions = {}): SimWorld {
  const inventory = createInitialInventory();
  const stats = computeDerivedStats(inventory);
  const fixture = opts.fixture ?? 'title';

  const isPlayingFixture = fixture === 'courtyard' || fixture === 'shrine' || fixture === 'victory';

  const playerX =
    fixture === 'shrine' ? WORLD_CONSTANTS.SHRINE_X - 1.8 : WORLD_CONSTANTS.COURTYARD_SPAWN_X;
  const playerZ =
    fixture === 'shrine' ? WORLD_CONSTANTS.SHRINE_Z - 3.2 : WORLD_CONSTANTS.COURTYARD_SPAWN_Z;

  const world: SimWorld = {
    mode: fixture === 'victory' ? 'victory' : isPlayingFixture ? 'playing' : 'title',
    modal: fixture === 'victory' ? 'victory' : (opts.modal ?? 'none'),
    player: {
      x: playerX,
      z: playerZ,
      vx: 0,
      vz: 0,
      facingX: 0.62,
      facingZ: -0.78,
      radius: 0.48,
      hp: fixture === 'courtyard' ? 110 : stats.maxHp,
      maxHp: stats.maxHp,
      ghostHp: stats.maxHp,
      stamina: 100,
      maxStamina: 100,
      staminaDelay: 0,
      sunflasks: 3,
      maxSunflasks: 3,
      action: 'idle',
      actionTimer: 0,
      actionDuration: 0,
      attackHitApplied: false,
      invulnerable: false,
      parryWindowActive: false,
      dodgeDirX: 0,
      dodgeDirZ: -1,
      hitFlashTimer: 0,
      distanceMoved: 0,
    },
    boss: {
      id: 'horned_sentinel',
      name: 'Horned Sentinel of Thornwake',
      x: WORLD_CONSTANTS.BOSS_SPAWN_X,
      z: WORLD_CONSTANTS.BOSS_SPAWN_Z,
      vx: 0,
      vz: 0,
      facingX: -0.62,
      facingZ: 0.78,
      radius: 0.88,
      hp: fixture === 'victory' ? 0 : 260,
      maxHp: 260,
      ghostHp: fixture === 'victory' ? 0 : 260,
      action: fixture === 'victory' ? 'ko' : 'idle',
      actionTimer: 0,
      actionDuration: 0,
      attackHitApplied: false,
      phase2: false,
      attackCooldown: 1.0,
      comboToggle: 0,
      hitFlashTimer: 0,
      distanceMoved: 0,
      alive: fixture !== 'victory',
    },
    units: Array.from({ length: UNIT_POOL_CAPACITY }, (_, i) => createEmptyUnitSlot(i)),
    squads: Array.from({ length: SQUAD_COUNT }, (_, id) => ({
      id,
      order: 'hold_choke',
      lastKnownX: playerX,
      lastKnownZ: playerZ,
      lastSeenAge: 0,
      hasVisual: false,
      anchorX: WORLD_CONSTANTS.BOSS_SPAWN_X,
      anchorZ: WORLD_CONSTANTS.BOSS_SPAWN_Z,
      smokeCooldown: 2.0,
      barrageCooldown: 4.0,
      aliveCount: 0,
      avgSuppression: 0,
    })),
    coverNodes: generateInitialCoverNodes(),
    projectiles: Array.from({ length: PROJECTILE_POOL_CAPACITY }, () => ({
      active: false,
      fromPlayer: false,
      kind: 'crossbow_bolt',
      x: 0,
      y: 0,
      z: 0,
      vx: 0,
      vy: 0,
      vz: 0,
      targetX: 0,
      targetZ: 0,
      life: 0,
      maxLife: 1,
      damage: 0,
      splashRadius: 0,
    })),
    smokeClouds: Array.from({ length: SMOKE_POOL_CAPACITY }, () => ({
      active: false,
      x: 0,
      z: 0,
      radius: 3.0,
      life: 0,
      maxLife: 7.5,
    })),
    director: {
      thinkTimer: 0.25,
      playerSector: 'south_courtyard',
      directiveLabel: 'Courtyard Defense',
    },
    metrics: {
      aiTickMs: 0,
      activeUnits: 0,
      activeProjectiles: 0,
      activeSmokes: 0,
      aiSlicesLastTick: 0,
      stressMode: Boolean(opts.stress),
    },
    aiSliceCursor: 0,
    stepCounter: 0,
    rngState: 0x51a7c913,
    inventory,
    settings: createDefaultSettings(),
    quest: {
      shrineLit: fixture === 'victory',
      sentinelSlain: fixture === 'victory',
      altarClaimed: fixture === 'victory',
    },
    dayTime: 0.31,
    accumulator: 0,
    hitstopTimer: 0,
    trauma: 0,
    koBeatTimer: 0,
    stats: {
      elapsedTime: fixture === 'victory' ? 84.3 : 0,
      hitsLanded: fixture === 'victory' ? 14 : 0,
      parriesLanded: fixture === 'victory' ? 3 : 0,
      damageTaken: fixture === 'victory' ? 42 : 0,
      dodgesUsed: fixture === 'victory' ? 5 : 0,
      unitsDefeated: fixture === 'victory' ? 8 : 0,
    },
    events: [],
  };

  if (opts.time) {
    setTimePhase(world, opts.time);
  }
  if (fixture === 'victory') {
    world.inventory.essence = 1150;
    addSatchelItem(world.inventory, 'fallen_sun_crest', 1);
  } else if (opts.stress) {
    spawnStressWave(world, 60);
    world.settings.showTelemetry = true;
  } else {
    spawnCourtyardGarrison(world);
  }

  getWorldNav(world).buildSpatialHash(world.units);
  return world;
}

export function triggerStressTestWave(world: SimWorld, count = 60): void {
  spawnStressWave(world, count);
  getWorldNav(world).buildSpatialHash(world.units);
  world.settings.showTelemetry = true;
}

export function syncPlayerStatsFromInventory(world: SimWorld): void {
  const prevMax = world.player.maxHp;
  const derived = computeDerivedStats(world.inventory);
  world.player.maxHp = derived.maxHp;
  if (derived.maxHp > prevMax) {
    world.player.hp = Math.min(derived.maxHp, world.player.hp + (derived.maxHp - prevMax));
  } else {
    world.player.hp = Math.min(derived.maxHp, world.player.hp);
  }
  world.player.ghostHp = Math.max(world.player.hp, Math.min(derived.maxHp, world.player.ghostHp));
}

export function equipItemAndSync(world: SimWorld, itemId: string): boolean {
  const ok = equipItemFromSatchel(world.inventory, itemId);
  if (ok) syncPlayerStatsFromInventory(world);
  return ok;
}

export function stowSlotAndSync(world: SimWorld, slot: EquipSlot): boolean {
  const ok = stowEquippedSlot(world.inventory, slot);
  if (ok) syncPlayerStatsFromInventory(world);
  return ok;
}

export function useSunflaskInInventory(world: SimWorld): boolean {
  if (world.player.sunflasks <= 0 || world.player.hp >= world.player.maxHp) return false;
  world.player.sunflasks -= 1;
  world.player.hp = Math.min(world.player.maxHp, world.player.hp + COMBAT_TUNING.HEAL_AMOUNT);
  world.events.push({ type: 'heal', x: world.player.x, z: world.player.z, amount: COMBAT_TUNING.HEAL_AMOUNT });
  return true;
}

function pushEvent(world: SimWorld, event: SimEvent): void {
  world.events.push(event);
}

function normalize2D(x: number, z: number): { x: number; z: number; len: number } {
  const len = Math.hypot(x, z);
  if (len < 1e-5) return { x: 0, z: 0, len: 0 };
  return { x: x / len, z: z / len, len };
}

function isPlayerActionLockFree(world: SimWorld): boolean {
  const a = world.player.action;
  return a === 'idle' || a === 'move' || a === 'block';
}

function tryStartBufferedAction(world: SimWorld, input: SimInput): boolean {
  const buf = input.bufferedAction;
  if (!buf || buf.ttl <= 0) return false;
  if (!isPlayerActionLockFree(world)) return false;

  const p = world.player;
  const dir = normalize2D(buf.dirX, buf.dirZ);
  if (dir.len > 0) {
    p.facingX = dir.x;
    p.facingZ = dir.z;
  }

  switch (buf.type) {
    case 'quick_cut': {
      if (p.stamina < COMBAT_TUNING.QUICK_CUT_COST) return false;
      p.stamina -= COMBAT_TUNING.QUICK_CUT_COST;
      p.staminaDelay = COMBAT_TUNING.STAMINA_REGEN_DELAY;
      p.action = 'quick_cut';
      p.actionTimer = 0;
      p.actionDuration =
        COMBAT_TUNING.QUICK_CUT_WINDUP +
        COMBAT_TUNING.QUICK_CUT_ACTIVE +
        COMBAT_TUNING.QUICK_CUT_RECOVERY;
      p.attackHitApplied = false;
      p.invulnerable = false;
      p.parryWindowActive = false;
      pushEvent(world, { type: 'swing_light', x: p.x, z: p.z });
      input.bufferedAction = null;
      return true;
    }
    case 'heavy_strike': {
      if (p.stamina < COMBAT_TUNING.HEAVY_STRIKE_COST) return false;
      p.stamina -= COMBAT_TUNING.HEAVY_STRIKE_COST;
      p.staminaDelay = COMBAT_TUNING.STAMINA_REGEN_DELAY;
      p.action = 'heavy_strike';
      p.actionTimer = 0;
      p.actionDuration =
        COMBAT_TUNING.HEAVY_STRIKE_WINDUP +
        COMBAT_TUNING.HEAVY_STRIKE_ACTIVE +
        COMBAT_TUNING.HEAVY_STRIKE_RECOVERY;
      p.attackHitApplied = false;
      p.invulnerable = false;
      p.parryWindowActive = false;
      pushEvent(world, { type: 'swing_heavy', x: p.x, z: p.z });
      input.bufferedAction = null;
      return true;
    }
    case 'dodge': {
      if (p.stamina < COMBAT_TUNING.DODGE_COST) return false;
      p.stamina -= COMBAT_TUNING.DODGE_COST;
      p.staminaDelay = COMBAT_TUNING.STAMINA_REGEN_DELAY;
      const moveNorm = normalize2D(input.moveX, input.moveZ);
      p.dodgeDirX = moveNorm.len > 0 ? moveNorm.x : p.facingX;
      p.dodgeDirZ = moveNorm.len > 0 ? moveNorm.z : p.facingZ;
      p.facingX = p.dodgeDirX;
      p.facingZ = p.dodgeDirZ;
      p.action = 'dodge';
      p.actionTimer = 0;
      p.actionDuration = COMBAT_TUNING.DODGE_DURATION;
      p.invulnerable = true;
      p.parryWindowActive = false;
      world.stats.dodgesUsed += 1;
      pushEvent(world, { type: 'dodge_whoosh', x: p.x, z: p.z });
      input.bufferedAction = null;
      return true;
    }
    case 'parry': {
      if (p.stamina < COMBAT_TUNING.PARRY_COST) return false;
      p.stamina -= COMBAT_TUNING.PARRY_COST;
      p.staminaDelay = COMBAT_TUNING.STAMINA_REGEN_DELAY;
      p.action = 'parry';
      p.actionTimer = 0;
      p.actionDuration = COMBAT_TUNING.PARRY_DURATION;
      p.parryWindowActive = true;
      p.invulnerable = false;
      input.bufferedAction = null;
      return true;
    }
    case 'heal': {
      if (p.sunflasks <= 0 || p.hp >= p.maxHp) {
        input.bufferedAction = null;
        return false;
      }
      p.sunflasks -= 1;
      p.hp = Math.min(p.maxHp, p.hp + COMBAT_TUNING.HEAL_AMOUNT);
      p.action = 'heal';
      p.actionTimer = 0;
      p.actionDuration = COMBAT_TUNING.HEAL_DURATION;
      p.invulnerable = false;
      p.parryWindowActive = false;
      pushEvent(world, { type: 'heal', x: p.x, z: p.z, amount: COMBAT_TUNING.HEAL_AMOUNT });
      input.bufferedAction = null;
      return true;
    }
    case 'sun_bolt': {
      if (p.stamina < COMBAT_TUNING.SUN_BOLT_COST) return false;
      p.stamina -= COMBAT_TUNING.SUN_BOLT_COST;
      p.staminaDelay = COMBAT_TUNING.STAMINA_REGEN_DELAY;
      p.action = 'sun_bolt';
      p.actionTimer = 0;
      p.actionDuration = COMBAT_TUNING.SUN_BOLT_DURATION;
      p.attackHitApplied = false;
      p.invulnerable = false;
      p.parryWindowActive = false;
      input.bufferedAction = null;
      return true;
    }
  }
}

function handleInteractions(world: SimWorld, input: SimInput): void {
  if (!input.interactPressed) return;
  const p = world.player;

  if (isNearShrine(p.x, p.z)) {
    p.hp = p.maxHp;
    p.ghostHp = p.maxHp;
    p.stamina = p.maxStamina;
    p.sunflasks = p.maxSunflasks;
    if (!world.quest.shrineLit) {
      world.quest.shrineLit = true;
      world.inventory.essence += 150;
    }
    pushEvent(world, { type: 'shrine_rest', x: WORLD_CONSTANTS.SHRINE_X, z: WORLD_CONSTANTS.SHRINE_Z });
    checkChapterComplete(world);
    return;
  }

  if (isNearAltar(p.x, p.z) && world.quest.sentinelSlain && !world.quest.altarClaimed) {
    world.quest.altarClaimed = true;
    world.inventory.essence += 250;
    addSatchelItem(world.inventory, 'fallen_sun_crest', 1);
    pushEvent(world, { type: 'altar_claim', x: WORLD_CONSTANTS.ALTAR_X, z: WORLD_CONSTANTS.ALTAR_Z });
    checkChapterComplete(world);
  }
}

function checkChapterComplete(world: SimWorld): void {
  if (world.quest.shrineLit && world.quest.sentinelSlain && world.quest.altarClaimed) {
    world.mode = 'victory';
    world.modal = 'victory';
  }
}

function checkPlayerMeleeHit(world: SimWorld): void {
  const p = world.player;
  const b = world.boss;
  if (p.attackHitApplied) return;

  const isQuick = p.action === 'quick_cut';
  const isHeavy = p.action === 'heavy_strike';
  if (!isQuick && !isHeavy) return;

  const activeStart = isQuick ? COMBAT_TUNING.QUICK_CUT_WINDUP : COMBAT_TUNING.HEAVY_STRIKE_WINDUP;
  const activeEnd =
    activeStart + (isQuick ? COMBAT_TUNING.QUICK_CUT_ACTIVE : COMBAT_TUNING.HEAVY_STRIKE_ACTIVE);

  if (p.actionTimer < activeStart || p.actionTimer > activeEnd) return;

  const stats = computeDerivedStats(world.inventory);
  const baseDmg = isQuick ? stats.quickCutDamage : stats.heavyStrikeDamage;
  const reachBase = isQuick ? COMBAT_TUNING.QUICK_CUT_RANGE : COMBAT_TUNING.HEAVY_STRIKE_RANGE;
  const minDot = isQuick ? 0.18 : -0.05;
  let landedAny = false;

  if (b.alive) {
    const dx = b.x - p.x;
    const dz = b.z - p.z;
    const dist = Math.hypot(dx, dz);
    if (dist <= reachBase + b.radius * 0.5) {
      const dir = normalize2D(dx, dz);
      const dot = dir.x * p.facingX + dir.z * p.facingZ;
      if (dot >= minDot || dist <= 1.1) {
        landedAny = true;
        let dmg = baseDmg;
        if (b.action === 'staggered') {
          dmg = Math.round(dmg * 1.5);
        }
        b.hp = Math.max(0, b.hp - dmg);
        b.hitFlashTimer = 0.08;
        world.stats.hitsLanded += 1;
        world.hitstopTimer = isHeavy ? 0.065 : 0.035;
        world.trauma = Math.min(1, world.trauma + (isHeavy ? 0.42 : 0.2));

        const pushed = resolveWorldCollisions(
          b.x + dir.x * (isHeavy ? 0.55 : 0.28),
          b.z + dir.z * (isHeavy ? 0.55 : 0.28),
          b.radius,
          true,
        );
        b.x = pushed.x;
        b.z = pushed.z;

        pushEvent(world, { type: 'hit_enemy', x: b.x, z: b.z, amount: dmg });

        if (b.hp <= b.maxHp * 0.5) {
          b.phase2 = true;
        }
        if (b.hp <= 0) {
          b.hp = 0;
          b.alive = false;
          b.action = 'ko';
          b.actionTimer = 0;
          b.actionDuration = 0.65;
          world.quest.sentinelSlain = true;
          world.inventory.essence += 300;
          world.hitstopTimer = 0.09;
          world.trauma = 0.72;
          pushEvent(world, { type: 'boss_ko', x: b.x, z: b.z });
          checkChapterComplete(world);
        }
      }
    }
  }

  // Cleave any active squad units within swing arc via O(1) spatial hash
  const nav = getWorldNav(world);
  nav.queryUnitsInRadius(p.x, p.z, reachBase + 0.5, world.units, (u, dist) => {
    const dir = normalize2D(u.x - p.x, u.z - p.z);
    const dot = dir.x * p.facingX + dir.z * p.facingZ;
    if (dot >= minDot || dist <= 1.15) {
      landedAny = true;
      damageSquadUnit(world, u, baseDmg, p.x, p.z);
    }
  });

  if (landedAny) {
    p.attackHitApplied = true;
    if (isHeavy) {
      applySuppressionAndSplash(
        world,
        nav,
        p.x + p.facingX * 1.4,
        p.z + p.facingZ * 1.4,
        2.6,
        0,
        35,
        false,
        true,
      );
    }
  }
}

function stepPlayer(world: SimWorld, input: SimInput, dt: number): void {
  const p = world.player;
  const derived = computeDerivedStats(world.inventory);

  if (p.hitFlashTimer > 0) p.hitFlashTimer = Math.max(0, p.hitFlashTimer - dt);
  if (p.ghostHp > p.hp) {
    p.ghostHp = Math.max(p.hp, p.ghostHp - 32 * dt);
  } else {
    p.ghostHp = p.hp;
  }

  // Try consuming input buffer on first legal frame
  tryStartBufferedAction(world, input);

  // Stamina regeneration when not swinging/dodging
  if (p.staminaDelay > 0) {
    p.staminaDelay = Math.max(0, p.staminaDelay - dt);
  } else if (p.action === 'idle' || p.action === 'move' || p.action === 'block') {
    const rate = p.action === 'block' ? derived.staminaRegenPerSec * 0.45 : derived.staminaRegenPerSec;
    p.stamina = Math.min(p.maxStamina, p.stamina + rate * dt);
  }

  if (p.action === 'ko') {
    p.actionTimer += dt;
    return;
  }

  if (p.action === 'quick_cut' || p.action === 'heavy_strike') {
    p.actionTimer += dt;
    // Slight forward lunge during windup->active
    if (p.actionTimer < 0.22) {
      const lunge = p.action === 'quick_cut' ? 2.4 : 2.9;
      p.vx = p.facingX * lunge;
      p.vz = p.facingZ * lunge;
    } else {
      p.vx = 0;
      p.vz = 0;
    }
    checkPlayerMeleeHit(world);
    if (p.actionTimer >= p.actionDuration) {
      p.action = 'idle';
      p.actionTimer = 0;
      tryStartBufferedAction(world, input);
    }
  } else if (p.action === 'dodge') {
    p.actionTimer += dt;
    p.invulnerable =
      p.actionTimer >= COMBAT_TUNING.DODGE_IFRAME_START &&
      p.actionTimer <= COMBAT_TUNING.DODGE_IFRAME_END;
    const speedCurve = 1 - (p.actionTimer / p.actionDuration) * 0.45;
    p.vx = p.dodgeDirX * COMBAT_TUNING.DODGE_SPEED * speedCurve;
    p.vz = p.dodgeDirZ * COMBAT_TUNING.DODGE_SPEED * speedCurve;
    if (p.actionTimer >= p.actionDuration) {
      p.action = 'idle';
      p.invulnerable = false;
      p.actionTimer = 0;
      tryStartBufferedAction(world, input);
    }
  } else if (p.action === 'parry') {
    p.actionTimer += dt;
    p.parryWindowActive = p.actionTimer <= COMBAT_TUNING.PARRY_WINDOW;
    p.vx = 0;
    p.vz = 0;
    if (p.actionTimer >= p.actionDuration) {
      p.action = 'idle';
      p.parryWindowActive = false;
      p.actionTimer = 0;
      tryStartBufferedAction(world, input);
    }
  } else if (p.action === 'sun_bolt') {
    p.actionTimer += dt;
    p.vx = 0;
    p.vz = 0;
    if (!p.attackHitApplied && p.actionTimer >= COMBAT_TUNING.SUN_BOLT_WINDUP) {
      p.attackHitApplied = true;
      const stats = computeDerivedStats(world.inventory);
      spawnProjectile(world, {
        fromPlayer: true,
        kind: 'sun_bolt',
        x: p.x + p.facingX * 0.6,
        y: 1.15,
        z: p.z + p.facingZ * 0.6,
        targetX: p.x + p.facingX * 15.0,
        targetZ: p.z + p.facingZ * 15.0,
        speed: 22.0,
        damage: Math.round(stats.heavyStrikeDamage * 0.78),
        splashRadius: 2.55,
      });
      pushEvent(world, { type: 'bolt_fire', x: p.x, z: p.z, nx: p.facingX, nz: p.facingZ });
    }
    if (p.actionTimer >= p.actionDuration) {
      p.action = 'idle';
      p.actionTimer = 0;
      tryStartBufferedAction(world, input);
    }
  } else if (p.action === 'heal' || p.action === 'staggered') {
    p.actionTimer += dt;
    p.vx = 0;
    p.vz = 0;
    if (p.actionTimer >= p.actionDuration) {
      p.action = 'idle';
      p.actionTimer = 0;
      tryStartBufferedAction(world, input);
    }
  } else {
    // Free movement or block (supports digital WASD and analog touch thumbstick magnitude)
    const move = normalize2D(input.moveX, input.moveZ);
    const analogMag = Math.min(1, move.len);
    const baseSpeed = input.blockHeld
      ? COMBAT_TUNING.PLAYER_MOVE_SPEED * COMBAT_TUNING.PLAYER_BLOCK_SPEED_MULT
      : COMBAT_TUNING.PLAYER_MOVE_SPEED;
    const speed = baseSpeed * analogMag;
    p.vx = move.x * speed;
    p.vz = move.z * speed;
    if (move.len > 0) {
      p.facingX = move.x;
      p.facingZ = move.z;
    }
    p.action = input.blockHeld ? 'block' : move.len > 0 ? 'move' : 'idle';
  }

  // Integrate & collide
  const prevX = p.x;
  const prevZ = p.z;
  const resolved = resolveWorldCollisions(p.x + p.vx * dt, p.z + p.vz * dt, p.radius, false);
  p.x = resolved.x;
  p.z = resolved.z;
  const stepDist = Math.hypot(p.x - prevX, p.z - prevZ);
  const prevStepBand = Math.floor(p.distanceMoved / 1.35);
  p.distanceMoved += stepDist;
  if (Math.floor(p.distanceMoved / 1.35) > prevStepBand && (p.action === 'move' || p.action === 'dodge')) {
    pushEvent(world, {
      type: 'footstep_scuff',
      x: p.x,
      z: p.z,
      nx: p.facingX,
      nz: p.facingZ,
      surface: getSurfaceMaterialAt(p.x, p.z),
    });
  }
}

function applyBossDamageToPlayer(world: SimWorld, rawDamage: number, reach: number, arcMinDot: number): void {
  const b = world.boss;
  const p = world.player;
  if (b.attackHitApplied) return;

  const dx = p.x - b.x;
  const dz = p.z - b.z;
  const dist = Math.hypot(dx, dz);
  if (dist > reach + p.radius) return;

  const dir = normalize2D(dx, dz);
  const dot = dir.x * b.facingX + dir.z * b.facingZ;
  if (arcMinDot > -1 && dot < arcMinDot && dist > 1.2) return;

  b.attackHitApplied = true;

  // Dodge i-frames check
  if (p.invulnerable) {
    return;
  }

  // Timed Parry check!
  if (p.action === 'parry' && p.parryWindowActive) {
    b.action = 'staggered';
    b.actionTimer = 0;
    b.actionDuration = 1.65;
    b.attackHitApplied = true;
    world.hitstopTimer = 0.075;
    world.trauma = Math.min(1, world.trauma + 0.5);
    world.stats.parriesLanded += 1;
    world.inventory.essence += 35;
    pushEvent(world, { type: 'parry_success', x: (p.x + b.x) * 0.5, z: (p.z + b.z) * 0.5 });
    return;
  }

  const derived = computeDerivedStats(world.inventory);
  let damage = rawDamage * (1 - derived.armorReduction);

  // Shield Block check
  if (p.action === 'block' && p.stamina > 8) {
    p.stamina = Math.max(0, p.stamina - 18);
    p.staminaDelay = COMBAT_TUNING.STAMINA_REGEN_DELAY;
    damage = Math.max(2, Math.round(damage * (1 - derived.blockMitigation)));
    p.hp = Math.max(0, p.hp - damage);
    world.stats.damageTaken += damage;
    world.hitstopTimer = 0.035;
    world.trauma = Math.min(1, world.trauma + 0.22);
    pushEvent(world, { type: 'block_deflect', x: p.x, z: p.z, amount: damage });
  } else {
    const finalDmg = Math.max(1, Math.round(damage));
    p.hp = Math.max(0, p.hp - finalDmg);
    p.hitFlashTimer = 0.1;
    p.action = 'staggered';
    p.actionTimer = 0;
    p.actionDuration = 0.18;
    world.stats.damageTaken += finalDmg;
    world.hitstopTimer = 0.055;
    world.trauma = Math.min(1, world.trauma + 0.45);
    // Knockback away from Sentinel
    const pushed = resolveWorldCollisions(p.x + dir.x * 0.75, p.z + dir.z * 0.75, p.radius, false);
    p.x = pushed.x;
    p.z = pushed.z;
    pushEvent(world, { type: 'hit_player', x: p.x, z: p.z, amount: finalDmg });
  }

  if (p.hp <= 0) {
    p.hp = 0;
    p.action = 'ko';
    p.actionTimer = 0;
    world.koBeatTimer = 0.55;
    pushEvent(world, { type: 'player_ko', x: p.x, z: p.z });
  }
}

function stepBoss(world: SimWorld, dt: number): void {
  const b = world.boss;
  const p = world.player;

  if (b.hitFlashTimer > 0) b.hitFlashTimer = Math.max(0, b.hitFlashTimer - dt);
  if (b.ghostHp > b.hp) {
    b.ghostHp = Math.max(b.hp, b.ghostHp - 42 * dt);
  } else {
    b.ghostHp = b.hp;
  }

  if (!b.alive) {
    if (b.action === 'ko') {
      b.actionTimer += dt;
    }
    return;
  }

  const dx = p.x - b.x;
  const dz = p.z - b.z;
  const dist = Math.hypot(dx, dz);
  const toPlayer = normalize2D(dx, dz);
  const playerInCourtyard = p.z < 13.5;

  if (b.attackCooldown > 0) {
    b.attackCooldown = Math.max(0, b.attackCooldown - dt);
  }

  if (b.action === 'staggered') {
    b.actionTimer += dt;
    b.vx = 0;
    b.vz = 0;
    if (b.actionTimer >= b.actionDuration) {
      b.action = 'stalk';
      b.actionTimer = 0;
      b.attackCooldown = 0.45;
    }
    return;
  }

  if (b.action === 'windup_sweep') {
    b.actionTimer += dt;
    if (toPlayer.len > 0 && b.actionTimer < b.actionDuration * 0.65) {
      b.facingX = toPlayer.x;
      b.facingZ = toPlayer.z;
    }
    if (b.actionTimer >= b.actionDuration) {
      b.action = 'active_sweep';
      b.actionTimer = 0;
      b.actionDuration = 0.16;
      b.attackHitApplied = false;
    }
  } else if (b.action === 'active_sweep') {
    b.actionTimer += dt;
    const stepFwd = 3.2 * dt;
    const res = resolveWorldCollisions(b.x + b.facingX * stepFwd, b.z + b.facingZ * stepFwd, b.radius, true);
    b.x = res.x;
    b.z = res.z;
    applyBossDamageToPlayer(world, b.phase2 ? 26 : 22, 3.05, 0.05);
    if (b.actionTimer >= b.actionDuration) {
      b.action = 'recover_sweep';
      b.actionTimer = 0;
      b.actionDuration = b.phase2 ? 0.42 : 0.56;
    }
  } else if (b.action === 'recover_sweep') {
    b.actionTimer += dt;
    if (b.actionTimer >= b.actionDuration) {
      b.action = 'stalk';
      b.actionTimer = 0;
      b.attackCooldown = b.phase2 ? 0.55 : 0.9;
    }
  } else if (b.action === 'windup_slam') {
    b.actionTimer += dt;
    if (toPlayer.len > 0 && b.actionTimer < b.actionDuration * 0.7) {
      b.facingX = toPlayer.x;
      b.facingZ = toPlayer.z;
    }
    if (b.actionTimer >= b.actionDuration) {
      b.action = 'active_slam';
      b.actionTimer = 0;
      b.actionDuration = 0.18;
      b.attackHitApplied = false;
      world.trauma = Math.min(1, world.trauma + 0.32);
      const impactX = b.x + b.facingX * 1.4;
      const impactZ = b.z + b.facingZ * 1.4;
      pushEvent(world, {
        type: 'boss_slam_impact',
        x: impactX,
        z: impactZ,
        radius: 3.35,
        surface: getSurfaceMaterialAt(impactX, impactZ),
      });
      applySuppressionAndSplash(world, getWorldNav(world), impactX, impactZ, 3.6, 0, 58, false, true);
    }
  } else if (b.action === 'active_slam') {
    b.actionTimer += dt;
    applyBossDamageToPlayer(world, b.phase2 ? 36 : 30, 3.35, -1); // Full 360 radial shockwave
    if (b.actionTimer >= b.actionDuration) {
      b.action = 'recover_slam';
      b.actionTimer = 0;
      b.actionDuration = b.phase2 ? 0.55 : 0.75;
    }
  } else if (b.action === 'recover_slam') {
    b.actionTimer += dt;
    if (b.actionTimer >= b.actionDuration) {
      b.action = 'stalk';
      b.actionTimer = 0;
      b.attackCooldown = b.phase2 ? 0.65 : 1.0;
    }
  } else {
    // Idle or Stalk
    if (!playerInCourtyard || dist > 16.5) {
      b.action = 'idle';
      b.vx = 0;
      b.vz = 0;
      // Gently drift back toward courtyard center if player left through archway
      const homeDist = distance2D(b.x, b.z, WORLD_CONSTANTS.BOSS_SPAWN_X, WORLD_CONSTANTS.BOSS_SPAWN_Z);
      if (homeDist > 1.2) {
        const toHome = normalize2D(WORLD_CONSTANTS.BOSS_SPAWN_X - b.x, WORLD_CONSTANTS.BOSS_SPAWN_Z - b.z);
        const res = resolveWorldCollisions(b.x + toHome.x * 2.2 * dt, b.z + toHome.z * 2.2 * dt, b.radius, true);
        b.x = res.x;
        b.z = res.z;
        b.facingX = toHome.x;
        b.facingZ = toHome.z;
      }
      return;
    }

    b.action = 'stalk';
    if (toPlayer.len > 0) {
      b.facingX = toPlayer.x;
      b.facingZ = toPlayer.z;
    }

    if (dist <= 3.1 && b.attackCooldown <= 0 && p.action !== 'ko') {
      b.comboToggle = (b.comboToggle + 1) % 3;
      if (b.comboToggle === 2) {
        b.action = 'windup_slam';
        b.actionTimer = 0;
        b.actionDuration = b.phase2 ? 0.56 : 0.72;
      } else {
        b.action = 'windup_sweep';
        b.actionTimer = 0;
        b.actionDuration = b.phase2 ? 0.44 : 0.56;
      }
      pushEvent(world, { type: 'boss_telegraph', x: b.x, z: b.z });
      return;
    }

    const stalkSpeed = b.phase2 ? 3.45 : 2.85;
    if (dist > 2.35) {
      const prevX = b.x;
      const prevZ = b.z;
      const res = resolveWorldCollisions(
        b.x + toPlayer.x * stalkSpeed * dt,
        b.z + toPlayer.z * stalkSpeed * dt,
        b.radius,
        true,
      );
      b.x = res.x;
      b.z = res.z;
      b.distanceMoved += Math.hypot(b.x - prevX, b.z - prevZ);
    }
  }
}

function separateActors(world: SimWorld): void {
  const p = world.player;
  const b = world.boss;
  if (!b.alive) return;
  const dx = p.x - b.x;
  const dz = p.z - b.z;
  const minDist = p.radius + b.radius * 0.92;
  const distSq = dx * dx + dz * dz;
  if (distSq < minDist * minDist) {
    const dist = Math.sqrt(distSq) || 0.001;
    const overlap = minDist - dist;
    const nx = dx / dist;
    const nz = dz / dist;
    const pPos = resolveWorldCollisions(p.x + nx * overlap * 0.7, p.z + nz * overlap * 0.7, p.radius, false);
    const bPos = resolveWorldCollisions(b.x - nx * overlap * 0.3, b.z - nz * overlap * 0.3, b.radius, true);
    p.x = pPos.x;
    p.z = pPos.z;
    b.x = bPos.x;
    b.z = bPos.z;
  }
}

export function stepSimulation(world: SimWorld, input: SimInput, rawDt: number): void {
  const dt = Math.min(Math.max(rawDt, 0), 0.05);

  // Trauma & hitstop decay in real time even during hitstop freeze
  if (world.trauma > 0) {
    world.trauma = Math.max(0, world.trauma - dt * 2.1);
  }
  if (world.mode !== 'playing' || world.modal !== 'none') {
    return;
  }

  // Handle KO beat before showing defeat modal
  if (world.player.action === 'ko') {
    world.koBeatTimer -= dt;
    if (world.koBeatTimer <= 0) {
      world.mode = 'gameover';
    }
    return;
  }

  // Decay input buffer TTL
  if (input.bufferedAction) {
    input.bufferedAction.ttl -= dt;
    if (input.bufferedAction.ttl <= 0) {
      input.bufferedAction = null;
    }
  }

  // Hitstop freezes sim physics briefly while keeping render & flash active
  if (world.hitstopTimer > 0) {
    world.hitstopTimer = Math.max(0, world.hitstopTimer - dt);
    return;
  }

  world.accumulator += dt;
  while (world.accumulator >= FIXED_DT) {
    world.accumulator -= FIXED_DT;
    world.stats.elapsedTime += FIXED_DT;

    if (world.settings.autoCycleTime) {
      world.dayTime = (world.dayTime + FIXED_DT / COMBAT_TUNING.DAY_CYCLE_SECONDS) % 1;
    }

    handleInteractions(world, input);
    input.interactPressed = false;

    stepPlayer(world, input, FIXED_DT);
    stepBoss(world, FIXED_DT);
    stepTacticalAi(world, getWorldNav(world), FIXED_DT);
    separateActors(world);
    if (world.quest.sentinelSlain && world.mode === 'playing') {
      checkChapterComplete(world);
    }
  }
}

export function serializeWorldSave(world: SimWorld): string {
  return JSON.stringify({
    version: 1,
    inventory: world.inventory,
    settings: world.settings,
    quest: world.quest,
    dayTime: world.dayTime,
    playerHp: world.player.hp,
    sunflasks: world.player.sunflasks,
  });
}

export function applyWorldSave(world: SimWorld, rawJson: string): boolean {
  try {
    const parsed = JSON.parse(rawJson);
    if (!parsed || parsed.version !== 1) return false;
    if (parsed.inventory?.equipped && Array.isArray(parsed.inventory?.satchel)) {
      // Validate item IDs exist in catalog
      for (const key of Object.keys(parsed.inventory.equipped)) {
        const id = parsed.inventory.equipped[key];
        if (id && !ITEM_CATALOG[id]) return false;
      }
      world.inventory = parsed.inventory;
      syncPlayerStatsFromInventory(world);
    }
    if (parsed.settings) {
      world.settings = { ...createDefaultSettings(), ...parsed.settings };
    }
    if (parsed.quest) {
      world.quest = {
        shrineLit: Boolean(parsed.quest.shrineLit),
        sentinelSlain: Boolean(parsed.quest.sentinelSlain),
        altarClaimed: Boolean(parsed.quest.altarClaimed),
      };
      if (world.quest.sentinelSlain) {
        world.boss.hp = 0;
        world.boss.alive = false;
        world.boss.action = 'ko';
      }
    }
    if (typeof parsed.dayTime === 'number' && Number.isFinite(parsed.dayTime)) {
      world.dayTime = ((parsed.dayTime % 1) + 1) % 1;
    }
    if (typeof parsed.playerHp === 'number') {
      world.player.hp = Math.max(1, Math.min(world.player.maxHp, parsed.playerHp));
      world.player.ghostHp = world.player.hp;
    }
    if (typeof parsed.sunflasks === 'number') {
      world.player.sunflasks = Math.max(0, Math.min(world.player.maxSunflasks, parsed.sunflasks));
    }
    return true;
  } catch {
    return false;
  }
}
