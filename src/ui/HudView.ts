import { ITEM_CATALOG } from '../sim/inventory';
import { getQuestCompletedCount, getTimePhase } from '../sim/simulation';
import type { BufferedActionType, SimWorld, TimePhase } from '../sim/types';
import { CIRCLE_OBSTACLES, isNearAltar, isNearShrine, WORLD_CONSTANTS } from '../sim/worldLayout';
import {
  clampSpawnOrigin,
  computeRadialArcLayout,
  computeThumbstickState,
  type ArcRadiusMode,
  type StickRecenterMode,
} from './touchController';

import type { RenderDiagnostics } from '../render/GameRenderer';

export interface HudCallbacks {
  onToggleInventory: () => void;
  onToggleSettings: () => void;
  onToggleSound: () => void;
  onToggleTelemetry: () => void;
  onTriggerStressTest: () => void;
  onSetTimePhase: (phase: TimePhase) => void;
  onTriggerAction: (action: BufferedActionType) => void;
  onSetBlockHeld: (held: boolean) => void;
  onSetTouchMove: (sx: number, sy: number) => void;
  onTriggerInteract: () => void;
}

export interface HudTouchConfig {
  stickMode?: StickRecenterMode;
  arcMode?: ArcRadiusMode;
}

export class HudView {
  public readonly el: HTMLElement;
  private readonly questProgressEl: HTMLElement;
  private readonly questItems: HTMLLIElement[];
  private readonly bossBarWrap: HTMLElement;
  private readonly bossHpText: HTMLElement;
  private readonly bossFill: HTMLElement;
  private readonly bossGhost: HTMLElement;
  private readonly soundBtn: HTMLButtonElement;
  private readonly minimapCanvas: HTMLCanvasElement;
  private readonly minimapCtx: CanvasRenderingContext2D;
  private readonly timeButtons: Map<TimePhase, HTMLButtonElement>;
  private readonly orbFill: HTMLElement;
  private readonly orbGhost: HTMLElement;
  private readonly hpNumEl: HTMLElement;
  private readonly hpMaxEl: HTMLElement;
  private readonly staminaFill: HTMLElement;
  private readonly sunflaskCountEl: HTMLElement;
  private readonly essenceEl: HTMLElement;
  private readonly interactBtn: HTMLButtonElement;
  private readonly equipMiniEl: HTMLElement;
  private readonly actionRowEl: HTMLElement;
  private readonly actionButtons: Map<string, HTMLButtonElement>;
  private readonly actionFrames: Map<string, HTMLElement>;
  private readonly touchStickZoneEl: HTMLElement;
  private readonly touchStickBaseEl: HTMLElement;
  private readonly touchKnobEl: HTMLElement;
  private readonly telemetryPanelEl: HTMLElement;
  private readonly telemetryStatsEl: HTMLElement;
  private readonly onSetTouchMove: (sx: number, sy: number) => void;
  private readonly onSetBlockHeld: (held: boolean) => void;

  private activeStickPointer: number | null = null;
  private stickOriginX = 68;
  private stickOriginY = 0;
  private stickMode: StickRecenterMode;
  private stickModeLocked: boolean;
  private arcMode: ArcRadiusMode;
  private touchEnabled = false;
  private activeBlockPointer: number | null = null;
  private flashTimers = new Map<string, number>();
  private lastSignature = '';

  constructor(cb: HudCallbacks, touchCfg: HudTouchConfig = {}) {
    this.stickMode = touchCfg.stickMode ?? 'soft_follow';
    this.stickModeLocked = Boolean(touchCfg.stickMode);
    this.arcMode = touchCfg.arcMode ?? 'wide_106';

    this.el = document.createElement('div');
    this.el.className = 'hud-layer';
    this.el.dataset.touch = 'off';
    this.el.dataset.stickMode = this.stickMode;
    this.el.dataset.arcMode = this.arcMode;

    this.el.innerHTML = `
      <div class="hud-top-left">
        <div class="brand-lockup">
          <div class="brand-wordmark">THORNWAKE</div>
          <div class="brand-rule" aria-hidden="true"></div>
        </div>
        <div class="quest-block">
          <div class="quest-head">
            <span class="quest-title">A light beneath the leaves</span>
            <span class="quest-progress" data-role="quest-count">0/3</span>
          </div>
          <ul class="quest-list">
            <li data-quest="shrine">Rest at Pilgrim's Rest</li>
            <li data-quest="sentinel">Best the Horned Sentinel</li>
            <li data-quest="altar">Claim the Fallen Sun Crest</li>
          </ul>
        </div>
        <div class="telemetry-panel interactive" data-role="telemetry-panel" style="display:none;">
          <div class="telemetry-head">
            <span>Telemetry</span>
            <button type="button" class="telemetry-btn" data-action="stress-test">Stress 60</button>
          </div>
          <div class="telemetry-grid" data-role="telemetry-stats"></div>
        </div>
      </div>

      <div class="hud-top-center">
        <div class="boss-bar-wrap" data-role="boss-wrap">
          <div class="boss-bar-head">
            <span class="boss-name">Horned Sentinel of Thornwake</span>
            <span class="boss-hp-num" data-role="boss-hp">260 / 260</span>
          </div>
          <div class="boss-bar-track">
            <div class="boss-bar-ghost" data-role="boss-ghost"></div>
            <div class="boss-bar-fill" data-role="boss-fill"></div>
          </div>
        </div>
      </div>

      <div class="hud-top-right interactive">
        <div class="hud-util-row">
          <button type="button" class="hud-chip-btn" data-action="sound" aria-label="Toggle Sound">
            <span class="chip-desktop">Sound On</span>
            <span class="chip-compact">Snd</span>
          </button>
          <button type="button" class="hud-chip-btn" data-action="inventory" aria-label="Open Inventory">
            <span class="chip-desktop">Inventory · I</span>
            <span class="chip-compact">Bag</span>
          </button>
          <button type="button" class="hud-chip-btn" data-action="settings" aria-label="Open Settings">
            <span class="chip-desktop">Settings · Esc</span>
            <span class="chip-compact">Set</span>
          </button>
        </div>
        <div class="minimap-wrap" aria-label="Area Minimap">
          <canvas class="minimap-canvas" width="96" height="96"></canvas>
          <span class="minimap-cardinal" aria-hidden="true">N</span>
          <img class="minimap-bezel" src="/assets/ui/minimap-bezel.png" alt="" />
        </div>
        <div class="time-bar-row" role="group" aria-label="Time of day">
          <button type="button" class="time-btn" data-time="day">Day</button>
          <button type="button" class="time-btn" data-time="sunset">Sunset</button>
          <button type="button" class="time-btn" data-time="night">Night</button>
          <button type="button" class="time-btn" data-action="telemetry" aria-label="Toggle Telemetry">F3</button>
        </div>
      </div>

      <div class="hud-bottom-left">
        <div class="equip-strip" data-role="equip-strip"></div>
        <div class="archetype-label">Knight of the Fallen Sun</div>
      </div>

      <div class="hud-bottom-center">
        <button type="button" class="interact-prompt interactive" data-role="interact-prompt" style="display:none;"></button>
        <div class="combat-dock">
          <div class="vitality-orb-wrap" aria-label="Vitality">
            <div class="vitality-orb-well">
              <div class="vitality-orb-ghost" data-role="orb-ghost"></div>
              <div class="vitality-orb-fill" data-role="orb-fill"></div>
              <div class="vitality-orb-sheen" aria-hidden="true"></div>
            </div>
            <img class="vitality-orb-bezel" src="/assets/ui/orb-bezel.png" alt="" />
            <div class="vitality-orb-text">
              <span class="vitality-hp-num" data-role="hp-num">110</span>
              <span class="vitality-hp-max" data-role="hp-max">/ 110</span>
            </div>
          </div>
          <div class="bars-and-slots">
            <div class="stamina-track" aria-label="Stamina">
              <div class="stamina-fill" data-role="stamina-fill"></div>
            </div>
            <div class="action-slots-row" data-role="action-cluster">
              <svg class="touch-arc-guide" viewBox="0 0 240 240" aria-hidden="true">
                <path d="M 38 190 A 118 118 0 0 1 178 44" fill="none" stroke="rgba(224,195,130,0.22)" stroke-width="1.5" stroke-dasharray="4 6" />
              </svg>
              <button type="button" class="action-slot" data-combat="quick_cut" data-primary="true" aria-label="Quick Cut (J)">
                <div class="action-slot-frame" data-frame="quick_cut"><img src="/assets/ui/icon-quick-cut.png" alt="Quick Cut"/></div>
                <span class="slot-key-tag" data-key-tag>J</span>
                <span class="slot-touch-tag" data-touch-tag>CUT</span>
              </button>
              <button type="button" class="action-slot" data-combat="heavy_strike" aria-label="Heavy Strike (K)">
                <div class="action-slot-frame" data-frame="heavy_strike"><img src="/assets/ui/icon-heavy-strike.png" alt="Heavy Strike"/></div>
                <span class="slot-key-tag" data-key-tag>K</span>
                <span class="slot-touch-tag" data-touch-tag>HVY</span>
              </button>
              <button type="button" class="action-slot" data-combat="dodge" aria-label="Dodge (Space)">
                <div class="action-slot-frame" data-frame="dodge"><img src="/assets/ui/icon-dodge.png" alt="Dodge"/></div>
                <span class="slot-key-tag" data-key-tag>Spc</span>
                <span class="slot-touch-tag" data-touch-tag>EVD</span>
              </button>
              <button type="button" class="action-slot" data-combat="block" aria-label="Shield Block (Shift)">
                <div class="action-slot-frame" data-frame="block"><img src="/assets/ui/icon-block.png" alt="Block"/></div>
                <span class="slot-key-tag" data-key-tag>Shf</span>
                <span class="slot-touch-tag" data-touch-tag>GRD</span>
              </button>
              <button type="button" class="action-slot" data-combat="parry" aria-label="Deflect Parry (Q)">
                <div class="action-slot-frame" data-frame="parry"><img src="/assets/ui/icon-parry.png" alt="Parry"/></div>
                <span class="slot-key-tag" data-key-tag>Q</span>
                <span class="slot-touch-tag" data-touch-tag>PRY</span>
              </button>
              <button type="button" class="action-slot" data-combat="sun_bolt" aria-label="Sun-Fire Bolt (F)">
                <div class="action-slot-frame" data-frame="sun_bolt"><img class="sunbolt-icon" src="/assets/ui/icon-crest.png" alt="Sun-Fire Bolt"/></div>
                <span class="slot-key-tag" data-key-tag>F</span>
                <span class="slot-touch-tag" data-touch-tag>SUN</span>
              </button>
              <button type="button" class="action-slot" data-combat="heal" aria-label="Sunflask (R)">
                <div class="action-slot-frame" data-frame="heal">
                  <img src="/assets/ui/icon-sunflask.png" alt="Sunflask"/>
                  <span class="slot-charge-count" data-role="sunflask-count">3</span>
                </div>
                <span class="slot-key-tag" data-key-tag>R</span>
                <span class="slot-touch-tag" data-touch-tag>FLK</span>
              </button>
            </div>
          </div>
        </div>
      </div>

      <div class="touch-stick-zone interactive" data-role="touch-stick" aria-label="Floating Movement Thumbstick">
        <div class="touch-stick-base" data-role="touch-stick-base">
          <div class="touch-stick-ring"></div>
          <div class="touch-stick-cross"></div>
          <div class="touch-stick-knob" data-role="touch-knob"></div>
          <span class="touch-stick-label">MOVE</span>
        </div>
      </div>

      <div class="hud-bottom-right" data-role="essence">
        <span class="essence-gem" aria-hidden="true"></span>
        <span class="essence-value" data-role="essence-val">700 ESSENCE</span>
      </div>
    `;

    this.questProgressEl = this.el.querySelector('[data-role="quest-count"]')!;
    this.questItems = Array.from(this.el.querySelectorAll('.quest-list li'));
    this.bossBarWrap = this.el.querySelector('[data-role="boss-wrap"]')!;
    this.bossHpText = this.el.querySelector('[data-role="boss-hp"]')!;
    this.bossFill = this.el.querySelector('[data-role="boss-fill"]')!;
    this.bossGhost = this.el.querySelector('[data-role="boss-ghost"]')!;
    this.soundBtn = this.el.querySelector('[data-action="sound"]')!;
    this.minimapCanvas = this.el.querySelector('.minimap-canvas')!;
    this.minimapCtx = this.minimapCanvas.getContext('2d')!;
    this.orbFill = this.el.querySelector('[data-role="orb-fill"]')!;
    this.orbGhost = this.el.querySelector('[data-role="orb-ghost"]')!;
    this.hpNumEl = this.el.querySelector('[data-role="hp-num"]')!;
    this.hpMaxEl = this.el.querySelector('[data-role="hp-max"]')!;
    this.staminaFill = this.el.querySelector('[data-role="stamina-fill"]')!;
    this.sunflaskCountEl = this.el.querySelector('[data-role="sunflask-count"]')!;
    this.essenceEl = this.el.querySelector('[data-role="essence-val"]')!;
    this.interactBtn = this.el.querySelector('[data-role="interact-prompt"]')!;
    this.equipMiniEl = this.el.querySelector('[data-role="equip-strip"]')!;
    this.actionRowEl = this.el.querySelector('[data-role="action-cluster"]')!;
    this.touchStickZoneEl = this.el.querySelector('[data-role="touch-stick"]')!;
    this.touchStickBaseEl = this.el.querySelector('[data-role="touch-stick-base"]')!;
    this.touchKnobEl = this.el.querySelector('[data-role="touch-knob"]')!;
    this.telemetryPanelEl = this.el.querySelector('[data-role="telemetry-panel"]')!;
    this.telemetryStatsEl = this.el.querySelector('[data-role="telemetry-stats"]')!;
    this.onSetTouchMove = cb.onSetTouchMove;
    this.onSetBlockHeld = cb.onSetBlockHeld;

    this.timeButtons = new Map();
    for (const phase of ['day', 'sunset', 'night'] as TimePhase[]) {
      const btn = this.el.querySelector<HTMLButtonElement>(`[data-time="${phase}"]`)!;
      btn.addEventListener('click', () => {
        btn.blur();
        cb.onSetTimePhase(phase);
      });
      this.timeButtons.set(phase, btn);
    }

    this.soundBtn.addEventListener('click', () => {
      this.soundBtn.blur();
      cb.onToggleSound();
    });
    this.el.querySelector('[data-action="telemetry"]')?.addEventListener('click', (e) => {
      (e.currentTarget as HTMLButtonElement).blur();
      cb.onToggleTelemetry();
    });
    this.el.querySelector('[data-action="stress-test"]')?.addEventListener('click', (e) => {
      (e.currentTarget as HTMLButtonElement).blur();
      cb.onTriggerStressTest();
    });
    this.el.querySelector('[data-action="inventory"]')!.addEventListener('click', (e) => {
      (e.currentTarget as HTMLButtonElement).blur();
      cb.onToggleInventory();
    });
    this.el.querySelector('[data-action="settings"]')!.addEventListener('click', (e) => {
      (e.currentTarget as HTMLButtonElement).blur();
      cb.onToggleSettings();
    });

    this.interactBtn.addEventListener('click', () => {
      this.interactBtn.blur();
      cb.onTriggerInteract();
    });

    // Multi-touch floating left thumbstick
    const STICK_MAX_RADIUS = 46;
    const STICK_DEADZONE = 0.12;

    const placeBaseCenter = (cx: number, cy: number) => {
      this.touchStickBaseEl.style.transform = `translate3d(${(cx - 47).toFixed(1)}px, ${(cy - 47).toFixed(1)}px, 0)`;
    };

    const parkStickIdle = () => {
      const rect = this.touchStickZoneEl.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        this.stickOriginX = Math.min(rect.width * 0.44, 68);
        this.stickOriginY = Math.max(48, rect.height - 66);
        placeBaseCenter(this.stickOriginX, this.stickOriginY);
      }
      this.touchKnobEl.style.transform = 'translate3d(0px, 0px, 0)';
    };

    const updateStickFromEvent = (e: PointerEvent) => {
      const rect = this.touchStickZoneEl.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      const pointerX = e.clientX - rect.left;
      const pointerY = e.clientY - rect.top;

      const next = computeThumbstickState({
        originX: this.stickOriginX,
        originY: this.stickOriginY,
        pointerX,
        pointerY,
        maxRadius: STICK_MAX_RADIUS,
        deadzone: STICK_DEADZONE,
        mode: this.stickMode,
        zoneWidth: rect.width,
        zoneHeight: rect.height,
      });

      this.stickOriginX = next.originX;
      this.stickOriginY = next.originY;
      placeBaseCenter(this.stickOriginX, this.stickOriginY);
      this.touchKnobEl.style.transform = `translate3d(${next.knobX.toFixed(1)}px, ${next.knobY.toFixed(1)}px, 0)`;
      this.onSetTouchMove(next.moveX, next.moveY);
    };

    const releaseStick = (e?: PointerEvent) => {
      if (e && this.activeStickPointer !== null && e.pointerId !== this.activeStickPointer) return;
      this.activeStickPointer = null;
      this.touchStickZoneEl.classList.remove('active');
      parkStickIdle();
      this.onSetTouchMove(0, 0);
    };

    this.touchStickZoneEl.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 && e.pointerType === 'mouse') return;
      e.preventDefault();
      this.activeStickPointer = e.pointerId;
      const rect = this.touchStickZoneEl.getBoundingClientRect();
      const rawX = e.clientX - rect.left;
      const rawY = e.clientY - rect.top;
      const origin = clampSpawnOrigin(rawX, rawY, STICK_MAX_RADIUS, rect.width, rect.height);
      this.stickOriginX = origin.x;
      this.stickOriginY = origin.y;
      placeBaseCenter(origin.x, origin.y);
      this.touchStickZoneEl.classList.add('active');
      try {
        this.touchStickZoneEl.setPointerCapture(e.pointerId);
      } catch {
        // Synthetic events without active pointer id
      }
      updateStickFromEvent(e);
    });
    this.touchStickZoneEl.addEventListener('pointermove', (e) => {
      if (e.pointerId !== this.activeStickPointer) return;
      e.preventDefault();
      updateStickFromEvent(e);
    });
    this.touchStickZoneEl.addEventListener('pointerup', releaseStick);
    this.touchStickZoneEl.addEventListener('pointercancel', releaseStick);
    this.touchStickZoneEl.addEventListener('lostpointercapture', releaseStick);

    // Multi-touch radial arc pads + desktop action bar buttons
    this.actionButtons = new Map();
    this.actionFrames = new Map();

    const triggerPadFlash = (act: string, frame: HTMLElement) => {
      frame.classList.add('touch-flash');
      const prev = this.flashTimers.get(act);
      if (prev) window.clearTimeout(prev);
      this.flashTimers.set(
        act,
        window.setTimeout(() => {
          frame.classList.remove('touch-flash');
          this.flashTimers.delete(act);
        }, 170),
      );
    };

    this.el.querySelectorAll<HTMLButtonElement>('[data-combat]').forEach((btn) => {
      const act = btn.dataset.combat!;
      const frame = btn.querySelector<HTMLElement>('[data-frame]')!;
      this.actionButtons.set(act, btn);
      this.actionFrames.set(act, frame);

      if (act === 'block') {
        const endBlock = (e: PointerEvent) => {
          if (this.activeBlockPointer !== null && e.pointerId !== this.activeBlockPointer) return;
          this.activeBlockPointer = null;
          frame.classList.remove('touch-held');
          this.onSetBlockHeld(false);
        };
        btn.addEventListener('pointerdown', (e) => {
          if (e.button !== 0 && e.pointerType === 'mouse') return;
          e.preventDefault();
          btn.blur();
          this.activeBlockPointer = e.pointerId;
          frame.classList.add('touch-held');
          try {
            btn.setPointerCapture(e.pointerId);
          } catch {
            // Synthetic events without active pointer id
          }
          this.onSetBlockHeld(true);
        });
        btn.addEventListener('pointerup', endBlock);
        btn.addEventListener('pointercancel', endBlock);
        btn.addEventListener('lostpointercapture', endBlock);
      } else {
        btn.addEventListener('pointerdown', (e) => {
          if (e.button !== 0 && e.pointerType === 'mouse') return;
          e.preventDefault();
          btn.blur();
          triggerPadFlash(act, frame);
          cb.onTriggerAction(act as BufferedActionType);
        });
      }

      btn.addEventListener('keydown', (e) => {
        if ((e.code === 'Enter' || e.code === 'Space') && act !== 'block') {
          e.preventDefault();
          cb.onTriggerAction(act as BufferedActionType);
        }
      });
    });

    requestAnimationFrame(() => parkStickIdle());
  }

  public setTouchVisible(visible: boolean): void {
    this.touchEnabled = visible;
    this.el.dataset.touch = visible ? 'on' : 'off';
    this.applyResponsiveTouchLayout();
  }

  public setStickMode(mode: StickRecenterMode): void {
    if (this.stickModeLocked) return;
    this.stickMode = mode;
    this.el.dataset.stickMode = mode;
  }

  public applyResponsiveTouchLayout(): void {
    if (!this.touchEnabled) {
      this.actionButtons.forEach((btn) => {
        btn.style.removeProperty('--pad-right');
        btn.style.removeProperty('--pad-bottom');
        btn.style.removeProperty('--pad-size');
      });
      this.actionRowEl.dataset.arcLayout = 'desktop';
      return;
    }

    const layout = computeRadialArcLayout(window.innerWidth, window.innerHeight, this.arcMode);
    this.actionRowEl.dataset.arcLayout = this.arcMode;
    for (const pad of layout) {
      const btn = this.actionButtons.get(pad.id);
      if (!btn) continue;
      btn.style.setProperty('--pad-right', `${pad.right}px`);
      btn.style.setProperty('--pad-bottom', `${pad.bottom}px`);
      btn.style.setProperty('--pad-size', `${pad.size}px`);
    }
    const sunBtn = this.actionButtons.get('sun_bolt');
    if (sunBtn) {
      sunBtn.style.setProperty('--pad-right', '26px');
      sunBtn.style.setProperty('--pad-bottom', '214px');
      sunBtn.style.setProperty('--pad-size', '42px');
    }

    if (this.activeStickPointer === null) {
      const rect = this.touchStickZoneEl.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        this.stickOriginX = Math.min(rect.width * 0.48, 72);
        this.stickOriginY = Math.max(48, rect.height - 70);
        this.touchStickBaseEl.style.transform = `translate3d(${(this.stickOriginX - 47).toFixed(1)}px, ${(this.stickOriginY - 47).toFixed(1)}px, 0)`;
      }
    }
  }

  public resetTouchControls(): void {
    this.activeStickPointer = null;
    this.activeBlockPointer = null;
    this.touchStickZoneEl.classList.remove('active');
    const rect = this.touchStickZoneEl.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0) {
      this.stickOriginX = Math.min(rect.width * 0.48, 72);
      this.stickOriginY = Math.max(48, rect.height - 70);
      this.touchStickBaseEl.style.transform = `translate3d(${(this.stickOriginX - 47).toFixed(1)}px, ${(this.stickOriginY - 47).toFixed(1)}px, 0)`;
    }
    this.touchKnobEl.style.transform = 'translate3d(0px, 0px, 0)';
    this.actionFrames.get('block')?.classList.remove('touch-held');
    this.onSetTouchMove(0, 0);
    this.onSetBlockHeld(false);
  }

  public setVisible(visible: boolean): void {
    this.el.style.display = visible ? 'block' : 'none';
    if (visible) {
      this.applyResponsiveTouchLayout();
    }
  }

  public update(world: SimWorld, diag?: RenderDiagnostics): void {
    const hpRatio = Math.max(0, Math.min(1, world.player.hp / Math.max(1, world.player.maxHp)));
    const ghostRatio = Math.max(0, Math.min(1, world.player.ghostHp / Math.max(1, world.player.maxHp)));
    this.orbFill.style.transform = `scaleY(${hpRatio.toFixed(4)})`;
    this.orbGhost.style.transform = `scaleY(${ghostRatio.toFixed(4)})`;
    this.staminaFill.style.transform = `scaleX(${Math.max(0, Math.min(1, world.player.stamina / world.player.maxStamina)).toFixed(4)})`;

    const bossRatio = Math.max(0, Math.min(1, world.boss.hp / world.boss.maxHp));
    const bossGhostRatio = Math.max(0, Math.min(1, world.boss.ghostHp / world.boss.maxHp));
    this.bossFill.style.transform = `scaleX(${bossRatio.toFixed(4)})`;
    this.bossGhost.style.transform = `scaleX(${bossGhostRatio.toFixed(4)})`;

    if (world.settings.touchStickMode && world.settings.touchStickMode !== this.stickMode) {
      this.setStickMode(world.settings.touchStickMode);
    }

    const showTel = Boolean(world.settings.showTelemetry);
    this.telemetryPanelEl.style.display = showTel ? 'block' : 'none';
    if (showTel && diag) {
      const vfxActive = diag.vfx.activeDebris + diag.vfx.activeFlipbooks + diag.vfx.activeProjectiles;
      this.telemetryStatsEl.innerHTML = [
        `<span>FPS</span><strong>${diag.fps}</strong>`,
        `<span>Frame</span><strong>${diag.lastFrameMs.toFixed(1)} ms</strong>`,
        `<span>AI Tick</span><strong>${world.metrics.aiTickMs.toFixed(2)} ms</strong>`,
        `<span>Units</span><strong>${world.metrics.activeUnits}</strong>`,
        `<span>VFX / Decals</span><strong>${vfxActive} / ${diag.vfx.activeDecals}</strong>`,
        `<span>Zoom / LOD</span><strong>${diag.frustumHalf.toFixed(1)}m · L${diag.lodTier}</strong>`,
        `<span>Draws</span><strong>${diag.drawCalls}</strong>`,
        `<span>Director</span><strong>${world.director.directiveLabel}</strong>`,
      ].join('');
    }

    this.drawMinimap(world);

    const phase = getTimePhase(world.dayTime);
    const nearShrine = isNearShrine(world.player.x, world.player.z);
    const nearAltar = isNearAltar(world.player.x, world.player.z);
    const promptMode = nearShrine
      ? 'shrine'
      : nearAltar
        ? world.quest.sentinelSlain
          ? world.quest.altarClaimed
            ? 'none'
            : 'altar'
          : 'locked-altar'
        : 'none';

    const sig = [
      Math.round(world.player.hp),
      world.player.maxHp,
      world.player.sunflasks,
      Math.round(world.boss.hp),
      world.boss.alive,
      world.inventory.essence,
      world.quest.shrineLit,
      world.quest.sentinelSlain,
      world.quest.altarClaimed,
      world.settings.soundEnabled,
      phase,
      world.player.action,
      promptMode,
      world.inventory.equipped.weapon ?? '',
      world.inventory.equipped.shield ?? '',
      world.inventory.equipped.helm ?? '',
      world.inventory.equipped.armor ?? '',
    ].join('|');

    if (sig === this.lastSignature) return;
    this.lastSignature = sig;

    this.hpNumEl.textContent = String(Math.round(world.player.hp));
    this.hpMaxEl.textContent = `/ ${world.player.maxHp}`;
    this.sunflaskCountEl.textContent = String(world.player.sunflasks);
    this.essenceEl.textContent = `${world.inventory.essence} ESSENCE`;

    this.bossBarWrap.style.display = world.boss.alive ? 'block' : 'none';
    this.bossHpText.textContent = `${Math.round(world.boss.hp)} / ${world.boss.maxHp}`;

    const qCount = getQuestCompletedCount(world);
    this.questProgressEl.textContent = `${qCount}/3`;
    this.questItems[0].classList.toggle('done', world.quest.shrineLit);
    this.questItems[1].classList.toggle('done', world.quest.sentinelSlain);
    this.questItems[2].classList.toggle('done', world.quest.altarClaimed);

    const desktopSound = this.soundBtn.querySelector('.chip-desktop');
    const compactSound = this.soundBtn.querySelector('.chip-compact');
    if (desktopSound) desktopSound.textContent = world.settings.soundEnabled ? 'Sound On' : 'Muted';
    if (compactSound) compactSound.textContent = world.settings.soundEnabled ? 'Snd' : 'Mute';

    this.timeButtons.forEach((btn, p) => btn.classList.toggle('active', p === phase));
    this.actionFrames.forEach((frame, key) => frame.classList.toggle('active', world.player.action === key));

    if (promptMode === 'shrine') {
      this.interactBtn.style.display = 'block';
      this.interactBtn.textContent = this.touchEnabled ? "Tap to Rest at Pilgrim's Rest" : "[ E ] Rest at Pilgrim's Rest";
    } else if (promptMode === 'altar') {
      this.interactBtn.style.display = 'block';
      this.interactBtn.textContent = this.touchEnabled ? 'Tap to Claim Fallen Sun Crest' : '[ E ] Claim Fallen Sun Crest';
    } else if (promptMode === 'locked-altar') {
      this.interactBtn.style.display = 'block';
      this.interactBtn.textContent = 'Sentinel Guards the Relic';
    } else {
      this.interactBtn.style.display = 'none';
    }

    const miniSlots = ['weapon', 'shield', 'helm', 'armor'] as const;
    this.equipMiniEl.innerHTML = miniSlots
      .map((slot) => {
        const id = world.inventory.equipped[slot];
        const def = id ? ITEM_CATALOG[id] : null;
        return `<div class="equip-mini-slot" title="${def ? def.name : slot}">${
          def ? `<img src="${def.icon}" alt="${def.name}" />` : ''
        }</div>`;
      })
      .join('');
  }

  private drawMinimap(world: SimWorld): void {
    const ctx = this.minimapCtx;
    const S = 96;
    const cx = S / 2;
    const cy = S / 2;
    const scale = 2.05;

    ctx.clearRect(0, 0, S, S);
    ctx.fillStyle = '#0c110c';
    ctx.fillRect(0, 0, S, S);

    // Subtle distance reticle ring
    ctx.strokeStyle = 'rgba(168, 138, 77, 0.16)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.arc(cx, cy, 24, 0, Math.PI * 2);
    ctx.stroke();

    const toMini = (wx: number, wz: number): [number, number] => [
      cx + (wx - world.player.x) * scale,
      cy + (wz - world.player.z) * scale,
    ];

    const [c0x, c0y] = toMini(-14, -14);
    ctx.fillStyle = '#23281f';
    ctx.fillRect(c0x, c0y, 28 * scale, 28 * scale);
    ctx.strokeStyle = 'rgba(168, 138, 77, 0.25)';
    ctx.strokeRect(c0x, c0y, 28 * scale, 28 * scale);

    const [p0x, p0y] = toMini(-6.5, 14);
    ctx.fillStyle = '#252a19';
    ctx.fillRect(p0x, p0y, 9 * scale, 18 * scale);

    ctx.fillStyle = '#736d59';
    for (const obs of CIRCLE_OBSTACLES) {
      if (!obs.id.startsWith('pillar-')) continue;
      const [ox, oy] = toMini(obs.x, obs.z);
      ctx.beginPath();
      ctx.arc(ox, oy, 2.2, 0, Math.PI * 2);
      ctx.fill();
    }

    const [sx, sy] = toMini(WORLD_CONSTANTS.SHRINE_X, WORLD_CONSTANTS.SHRINE_Z);
    ctx.fillStyle = world.quest.shrineLit ? '#f4cd6d' : '#d47c2e';
    ctx.beginPath();
    ctx.arc(sx, sy, 3.4, 0, Math.PI * 2);
    ctx.fill();

    if (!world.quest.altarClaimed) {
      const [ax, ay] = toMini(WORLD_CONSTANTS.ALTAR_X, WORLD_CONSTANTS.ALTAR_Z);
      ctx.fillStyle = '#e8d07c';
      ctx.fillRect(ax - 2.6, ay - 2.6, 5.2, 5.2);
    }

    for (const sc of world.smokeClouds) {
      if (!sc.active) continue;
      const [smx, smy] = toMini(sc.x, sc.z);
      ctx.fillStyle = 'rgba(206, 214, 198, 0.28)';
      ctx.beginPath();
      ctx.arc(smx, smy, sc.radius * scale, 0, Math.PI * 2);
      ctx.fill();
    }

    for (const u of world.units) {
      if (!u.active || !u.alive) continue;
      const [ux, uy] = toMini(u.x, u.z);
      ctx.fillStyle = u.role === 'alchemist' ? '#ff9f42' : '#d85c42';
      ctx.beginPath();
      ctx.arc(ux, uy, 1.8, 0, Math.PI * 2);
      ctx.fill();
    }

    if (world.boss.alive) {
      const [bx, by] = toMini(world.boss.x, world.boss.z);
      ctx.fillStyle = '#d9483b';
      ctx.beginPath();
      ctx.arc(bx, by, 3.7, 0, Math.PI * 2);
      ctx.fill();
    }

    ctx.fillStyle = '#f2ecda';
    ctx.beginPath();
    ctx.arc(cx, cy, 3.2, 0, Math.PI * 2);
    ctx.fill();
  }
}
