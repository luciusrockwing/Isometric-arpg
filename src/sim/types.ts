export type GameMode = 'title' | 'playing' | 'paused' | 'victory' | 'gameover';

export type ModalKind = 'none' | 'inventory' | 'settings' | 'victory';

export type TimePhase = 'day' | 'sunset' | 'night';

export type PlayerActionKind =
  | 'idle'
  | 'move'
  | 'quick_cut'
  | 'heavy_strike'
  | 'sun_bolt'
  | 'dodge'
  | 'block'
  | 'parry'
  | 'heal'
  | 'staggered'
  | 'ko';

export type BossActionKind =
  | 'idle'
  | 'stalk'
  | 'windup_sweep'
  | 'active_sweep'
  | 'recover_sweep'
  | 'windup_slam'
  | 'active_slam'
  | 'recover_slam'
  | 'windup_sun_barrage'
  | 'staggered'
  | 'ko';

export type UnitRole = 'skirmisher' | 'crossbowman' | 'shieldbearer' | 'alchemist';

export type UnitActionKind =
  | 'idle'
  | 'move'
  | 'take_cover'
  | 'peek_aim'
  | 'fire_bolt'
  | 'throw_pot'
  | 'melee_windup'
  | 'melee_active'
  | 'melee_recover'
  | 'flinch'
  | 'dive'
  | 'pop_smoke'
  | 'staggered'
  | 'ko';

export type SquadOrderKind =
  | 'hold_choke'
  | 'flank_left'
  | 'flank_right'
  | 'overwatch'
  | 'converge_assault'
  | 'regroup';

export type ProjectileKind = 'crossbow_bolt' | 'fire_pot' | 'sun_bolt' | 'smoke_flask';

export type BufferedActionType =
  | 'quick_cut'
  | 'heavy_strike'
  | 'sun_bolt'
  | 'dodge'
  | 'parry'
  | 'heal';

export interface BufferedAction {
  type: BufferedActionType;
  ttl: number;
  dirX: number;
  dirZ: number;
}

export type EquipSlot = 'weapon' | 'shield' | 'helm' | 'armor' | 'boots' | 'cloak' | 'ring';

export interface ItemBonuses {
  quickCutBonus?: number;
  heavyStrikeBonus?: number;
  maxHpBonus?: number;
  staminaRegenBonus?: number;
  armorReduction?: number;
  blockMitigation?: number;
}

export interface ItemDef {
  id: string;
  name: string;
  category: 'equipment' | 'supplies';
  slot?: EquipSlot;
  rarity: 'Common' | 'Relic';
  description: string;
  loreNote: string;
  icon: string;
  bonuses: ItemBonuses;
}

export interface SatchelEntry {
  itemId: string;
  qty: number;
}

export interface InventoryState {
  equipped: Partial<Record<EquipSlot, string>>;
  satchel: SatchelEntry[];
  essence: number;
  selectedItemId: string;
  filter: 'all' | 'equipment' | 'supplies';
}

export interface DerivedStats {
  maxHp: number;
  quickCutDamage: number;
  heavyStrikeDamage: number;
  staminaRegenPerSec: number;
  armorReduction: number;
  blockMitigation: number;
}

export type QualityPreset = 'low' | 'medium' | 'high';
export type ShadowQuality = 'off' | 'low' | 'high';
export type CameraPreset = 'balanced' | 'commanding';
export type TouchControlsMode = 'auto' | 'on' | 'off';
export type TouchStickMode = 'soft_follow' | 'fixed_origin';

export interface SettingsState {
  qualityPreset: QualityPreset;
  renderScale: 0.75 | 1.0 | 1.25 | 1.5;
  shadowQuality: ShadowQuality;
  worldDetail: QualityPreset;
  contactShadows: boolean;
  soundEnabled: boolean;
  masterVolume: number;
  autoCycleTime: boolean;
  cameraPreset: CameraPreset;
  touchControls: TouchControlsMode;
  touchStickMode?: TouchStickMode;
  showTelemetry?: boolean;
}

export interface PlayerState {
  x: number;
  z: number;
  vx: number;
  vz: number;
  facingX: number;
  facingZ: number;
  radius: number;
  hp: number;
  maxHp: number;
  ghostHp: number;
  stamina: number;
  maxStamina: number;
  staminaDelay: number;
  sunflasks: number;
  maxSunflasks: number;
  action: PlayerActionKind;
  actionTimer: number;
  actionDuration: number;
  attackHitApplied: boolean;
  invulnerable: boolean;
  parryWindowActive: boolean;
  dodgeDirX: number;
  dodgeDirZ: number;
  hitFlashTimer: number;
  distanceMoved: number;
}

export interface BossState {
  id: string;
  name: string;
  x: number;
  z: number;
  vx: number;
  vz: number;
  facingX: number;
  facingZ: number;
  radius: number;
  hp: number;
  maxHp: number;
  ghostHp: number;
  action: BossActionKind;
  actionTimer: number;
  actionDuration: number;
  attackHitApplied: boolean;
  phase2: boolean;
  attackCooldown: number;
  comboToggle: number;
  hitFlashTimer: number;
  distanceMoved: number;
  alive: boolean;
}

export interface CoverNode {
  id: number;
  x: number;
  z: number;
  nx: number;
  nz: number;
  height: 'low' | 'high';
  occupiedBy: number;
}

export interface SquadUnit {
  id: number;
  active: boolean;
  alive: boolean;
  role: UnitRole;
  squadId: number;
  x: number;
  z: number;
  vx: number;
  vz: number;
  facingX: number;
  facingZ: number;
  targetFacingX: number;
  targetFacingZ: number;
  radius: number;
  hp: number;
  maxHp: number;
  suppression: number; // 0..100
  morale: number; // 0..100
  action: UnitActionKind;
  actionTimer: number;
  actionDuration: number;
  attackHitApplied: boolean;
  cooldown: number;
  hitFlashTimer: number;
  distanceMoved: number;
  coverNodeId: number;
  crouching: boolean;
  aiBatch: number;
  flankSlot: number;
  diveDirX: number;
  diveDirZ: number;
  koY: number;
  koVelY: number;
  koPitch: number;
  koRoll: number;
  koDecay: number;
}

export interface SquadBlackboard {
  id: number;
  order: SquadOrderKind;
  lastKnownX: number;
  lastKnownZ: number;
  lastSeenAge: number;
  hasVisual: boolean;
  anchorX: number;
  anchorZ: number;
  smokeCooldown: number;
  barrageCooldown: number;
  aliveCount: number;
  avgSuppression: number;
}

export interface TacticalDirectorState {
  thinkTimer: number;
  playerSector: 'north_courtyard' | 'south_courtyard' | 'archway' | 'forest_path' | 'shrine';
  directiveLabel: string;
}

export interface SimProjectile {
  active: boolean;
  fromPlayer: boolean;
  kind: ProjectileKind;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  targetX: number;
  targetZ: number;
  life: number;
  maxLife: number;
  damage: number;
  splashRadius: number;
}

export interface SmokeCloud {
  active: boolean;
  x: number;
  z: number;
  radius: number;
  life: number;
  maxLife: number;
}

export interface SimMetrics {
  aiTickMs: number;
  activeUnits: number;
  activeProjectiles: number;
  activeSmokes: number;
  aiSlicesLastTick: number;
  stressMode: boolean;
}

export interface QuestState {
  shrineLit: boolean;
  sentinelSlain: boolean;
  altarClaimed: boolean;
}

export type SimEventType =
  | 'swing_light'
  | 'swing_heavy'
  | 'hit_enemy'
  | 'hit_player'
  | 'parry_success'
  | 'block_deflect'
  | 'dodge_whoosh'
  | 'heal'
  | 'shrine_rest'
  | 'altar_claim'
  | 'boss_telegraph'
  | 'boss_slam_impact'
  | 'boss_ko'
  | 'player_ko'
  | 'bolt_fire'
  | 'bolt_impact'
  | 'pot_throw'
  | 'pot_explode'
  | 'sun_blast'
  | 'smoke_deploy'
  | 'unit_hit'
  | 'unit_ko'
  | 'unit_dive'
  | 'footstep_scuff';

export interface SimEvent {
  type: SimEventType;
  x: number;
  z: number;
  amount?: number;
  nx?: number;
  nz?: number;
  radius?: number;
  surface?: 'stone' | 'earth' | 'metal';
}

export interface SimInput {
  moveX: number;
  moveZ: number;
  blockHeld: boolean;
  bufferedAction: BufferedAction | null;
  interactPressed: boolean;
}

export interface SimRunStats {
  elapsedTime: number;
  hitsLanded: number;
  parriesLanded: number;
  damageTaken: number;
  dodgesUsed: number;
  unitsDefeated: number;
}

export interface SimWorld {
  mode: GameMode;
  modal: ModalKind;
  player: PlayerState;
  boss: BossState;
  units: SquadUnit[];
  squads: SquadBlackboard[];
  coverNodes: CoverNode[];
  projectiles: SimProjectile[];
  smokeClouds: SmokeCloud[];
  director: TacticalDirectorState;
  metrics: SimMetrics;
  aiSliceCursor: number;
  stepCounter: number;
  rngState: number;
  inventory: InventoryState;
  settings: SettingsState;
  quest: QuestState;
  dayTime: number; // 0..1 continuous cycle
  accumulator: number;
  hitstopTimer: number;
  trauma: number;
  koBeatTimer: number;
  stats: SimRunStats;
  events: SimEvent[];
}
