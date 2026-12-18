import { createDefaultSettings, getTimePhase, setTimePhase } from '../sim/simulation';
import type {
  CameraPreset,
  QualityPreset,
  SettingsState,
  ShadowQuality,
  SimWorld,
  TimePhase,
  TouchControlsMode,
  TouchStickMode,
} from '../sim/types';

type SettingsTab = 'gameplay' | 'graphics' | 'controls' | 'sound';

export class SettingsModal {
  public readonly el: HTMLElement;
  private readonly modalCard: HTMLElement;
  private readonly navBtns: Map<SettingsTab, HTMLButtonElement>;
  private readonly paneEl: HTMLElement;
  private activeTab: SettingsTab = 'graphics';
  private worldRef: SimWorld | null = null;
  private onChanged: () => void;
  private onResetChapter: () => void;
  private onTriggerStress: () => void;
  private onClose: () => void;

  constructor(
    sliceMode: 'round' | 'stretch',
    onChanged: () => void,
    onResetChapter: () => void,
    onTriggerStress: () => void,
    onClose: () => void,
  ) {
    this.onChanged = onChanged;
    this.onResetChapter = onResetChapter;
    this.onTriggerStress = onTriggerStress;
    this.onClose = onClose;

    this.el = document.createElement('div');
    this.el.className = 'modal-backdrop';
    this.el.style.display = 'none';
    this.el.setAttribute('role', 'dialog');
    this.el.setAttribute('aria-modal', 'true');
    this.el.setAttribute('aria-label', 'Settings');

    this.el.innerHTML = `
      <div class="ornate-modal ornate-modal-medium" data-slice-mode="${sliceMode}">
        <img class="modal-medallion" src="/assets/ui/frame-medallion.png" alt="" />
        <div class="modal-header">
          <div class="modal-kicker">Campfire Sanctuary</div>
          <h2 class="modal-title">Settings</h2>
        </div>
        <div class="modal-scroll-body">
          <div class="settings-grid">
            <nav class="settings-nav" aria-label="Settings Categories">
              <button type="button" class="settings-nav-btn" data-tab="gameplay">Gameplay</button>
              <button type="button" class="settings-nav-btn active" data-tab="graphics">Graphics</button>
              <button type="button" class="settings-nav-btn" data-tab="controls">Controls</button>
              <button type="button" class="settings-nav-btn" data-tab="sound">Sound</button>
            </nav>
            <div data-role="settings-pane"></div>
          </div>
        </div>
        <div class="modal-footer">
          <button type="button" class="fantasy-btn" data-action="restore-defaults">Restore Defaults</button>
          <button type="button" class="fantasy-btn fantasy-btn-primary" data-action="continue-journey">Continue Journey</button>
        </div>
      </div>
    `;

    this.modalCard = this.el.querySelector('.ornate-modal')!;
    this.paneEl = this.el.querySelector('[data-role="settings-pane"]')!;
    this.navBtns = new Map();
    for (const tab of ['gameplay', 'graphics', 'controls', 'sound'] as SettingsTab[]) {
      const btn = this.el.querySelector<HTMLButtonElement>(`[data-tab="${tab}"]`)!;
      btn.addEventListener('click', () => {
        this.activeTab = tab;
        if (this.worldRef) this.render(this.worldRef);
      });
      this.navBtns.set(tab, btn);
    }

    this.el.querySelector('[data-action="restore-defaults"]')!.addEventListener('click', () => {
      if (!this.worldRef) return;
      this.worldRef.settings = createDefaultSettings();
      this.onChanged();
      this.render(this.worldRef);
    });
    this.el.querySelector('[data-action="continue-journey"]')!.addEventListener('click', () => {
      this.onClose();
    });
  }

  public setSliceMode(mode: 'round' | 'stretch'): void {
    this.modalCard.dataset.sliceMode = mode;
  }

  public setVisible(visible: boolean, world?: SimWorld): void {
    this.el.style.display = visible ? 'flex' : 'none';
    if (visible && world) {
      this.render(world);
    }
  }

  public render(world: SimWorld): void {
    this.worldRef = world;
    const s = world.settings;

    this.navBtns.forEach((btn, tab) => btn.classList.toggle('active', tab === this.activeTab));

    if (this.activeTab === 'graphics') {
      const pxW = Math.round(window.innerWidth * s.renderScale);
      const pxH = Math.round(window.innerHeight * s.renderScale);
      this.paneEl.innerHTML = `
        <h3 class="settings-pane-title">The living weald</h3>
        <p class="settings-pane-sub">Set clarity, shadow detail, and foliage density for the courtyard.</p>
        <div class="setting-row">
          <div>
            <div class="setting-label">Quality preset</div>
            <div class="setting-desc">Applies resolution, shadows, and foliage together</div>
          </div>
          <select class="fantasy-select" aria-label="Quality preset" data-setting="qualityPreset">
            <option value="low" ${s.qualityPreset === 'low' ? 'selected' : ''}>Low</option>
            <option value="medium" ${s.qualityPreset === 'medium' ? 'selected' : ''}>Medium</option>
            <option value="high" ${s.qualityPreset === 'high' ? 'selected' : ''}>High</option>
          </select>
        </div>
        <div class="setting-row">
          <div>
            <div class="setting-label">Render resolution</div>
            <div class="setting-desc mono-val">${pxW} × ${pxH} pixels</div>
          </div>
          <select class="fantasy-select" aria-label="Render resolution" data-setting="renderScale">
            <option value="0.75" ${s.renderScale === 0.75 ? 'selected' : ''}>75%</option>
            <option value="1" ${s.renderScale === 1 ? 'selected' : ''}>100%</option>
            <option value="1.25" ${s.renderScale === 1.25 ? 'selected' : ''}>125%</option>
            <option value="1.5" ${s.renderScale === 1.5 ? 'selected' : ''}>150%</option>
          </select>
        </div>
        <div class="setting-row">
          <div>
            <div class="setting-label">Shadow quality</div>
            <div class="setting-desc">Controls softness of sunlit pillar and canopy shadows</div>
          </div>
          <select class="fantasy-select" aria-label="Shadow quality" data-setting="shadowQuality">
            <option value="off" ${s.shadowQuality === 'off' ? 'selected' : ''}>Off</option>
            <option value="low" ${s.shadowQuality === 'low' ? 'selected' : ''}>Low</option>
            <option value="high" ${s.shadowQuality === 'high' ? 'selected' : ''}>High</option>
          </select>
        </div>
        <div class="setting-row">
          <div>
            <div class="setting-label">World detail</div>
            <div class="setting-desc">Adjusts undergrowth, rubble, and moss clusters</div>
          </div>
          <select class="fantasy-select" aria-label="World detail" data-setting="worldDetail">
            <option value="low" ${s.worldDetail === 'low' ? 'selected' : ''}>Low</option>
            <option value="medium" ${s.worldDetail === 'medium' ? 'selected' : ''}>Medium</option>
            <option value="high" ${s.worldDetail === 'high' ? 'selected' : ''}>High</option>
          </select>
        </div>
        <div class="setting-row">
          <div>
            <div class="setting-label">Contact shadows</div>
            <div class="setting-desc">Anchors character feet to the flagstones</div>
          </div>
          <input type="checkbox" aria-label="Contact shadows" data-setting="contactShadows" ${s.contactShadows ? 'checked' : ''} class="fantasy-check" />
        </div>
        <div class="setting-row">
          <div>
            <div class="setting-label">Telemetry HUD (F3)</div>
            <div class="setting-desc">Displays FPS, frame time, AI tick time, active units, VFX, and decals</div>
          </div>
          <input type="checkbox" aria-label="Telemetry HUD" data-setting="showTelemetry" ${s.showTelemetry ? 'checked' : ''} class="fantasy-check" />
        </div>
      `;

      this.paneEl.querySelector<HTMLSelectElement>('[data-setting="qualityPreset"]')?.addEventListener('change', (e) => {
        const val = (e.currentTarget as HTMLSelectElement).value as QualityPreset;
        s.qualityPreset = val;
        if (val === 'low') {
          s.renderScale = 0.75;
          s.shadowQuality = 'off';
          s.worldDetail = 'low';
        } else if (val === 'medium') {
          s.renderScale = 1.0;
          s.shadowQuality = 'low';
          s.worldDetail = 'medium';
        } else {
          s.renderScale = 1.0;
          s.shadowQuality = 'high';
          s.worldDetail = 'high';
        }
        this.onChanged();
        this.render(world);
      });

      this.paneEl.querySelector<HTMLSelectElement>('[data-setting="renderScale"]')?.addEventListener('change', (e) => {
        s.renderScale = Number((e.currentTarget as HTMLSelectElement).value) as SettingsState['renderScale'];
        this.onChanged();
        this.render(world);
      });

      this.paneEl.querySelector<HTMLSelectElement>('[data-setting="shadowQuality"]')?.addEventListener('change', (e) => {
        s.shadowQuality = (e.currentTarget as HTMLSelectElement).value as ShadowQuality;
        this.onChanged();
        this.render(world);
      });

      this.paneEl.querySelector<HTMLSelectElement>('[data-setting="worldDetail"]')?.addEventListener('change', (e) => {
        s.worldDetail = (e.currentTarget as HTMLSelectElement).value as QualityPreset;
        this.onChanged();
        this.render(world);
      });

      this.paneEl.querySelector<HTMLInputElement>('[data-setting="contactShadows"]')?.addEventListener('change', (e) => {
        s.contactShadows = (e.currentTarget as HTMLInputElement).checked;
        this.onChanged();
      });

      this.paneEl.querySelector<HTMLInputElement>('[data-setting="showTelemetry"]')?.addEventListener('change', (e) => {
        s.showTelemetry = (e.currentTarget as HTMLInputElement).checked;
        this.onChanged();
      });
    } else if (this.activeTab === 'gameplay') {
      const curPhase = getTimePhase(world.dayTime);
      this.paneEl.innerHTML = `
        <h3 class="settings-pane-title">Pilgrimage and time</h3>
        <p class="settings-pane-sub">Set the solar phase, camera pitch, and chapter state.</p>
        <div class="setting-row">
          <div>
            <div class="setting-label">Time of day</div>
            <div class="setting-desc">Switch directly between Daylight, Sunset, and Night</div>
          </div>
          <select class="fantasy-select" aria-label="Time of day" data-setting="timePhase">
            <option value="day" ${curPhase === 'day' ? 'selected' : ''}>Daylight</option>
            <option value="sunset" ${curPhase === 'sunset' ? 'selected' : ''}>Sunset</option>
            <option value="night" ${curPhase === 'night' ? 'selected' : ''}>Night</option>
          </select>
        </div>
        <div class="setting-row">
          <div>
            <div class="setting-label">Automatic day cycle</div>
            <div class="setting-desc">Advances sun angle and sky light during play</div>
          </div>
          <input type="checkbox" aria-label="Automatic day cycle" data-setting="autoCycleTime" ${s.autoCycleTime ? 'checked' : ''} class="fantasy-check" />
        </div>
        <div class="setting-row">
          <div>
            <div class="setting-label">Isometric camera framing</div>
            <div class="setting-desc">Close 35 degree view or wide 38 degree courtyard pitch</div>
          </div>
          <select class="fantasy-select" aria-label="Isometric camera framing" data-setting="cameraPreset">
            <option value="balanced" ${s.cameraPreset === 'balanced' ? 'selected' : ''}>Balanced (35 deg)</option>
            <option value="commanding" ${s.cameraPreset === 'commanding' ? 'selected' : ''}>Commanding (38 deg)</option>
          </select>
        </div>
        <div class="setting-row">
          <div>
            <div class="setting-label">Chapter progress</div>
            <div class="setting-desc">Reset courtyard fight, shrine state, and satchel</div>
          </div>
          <button type="button" class="fantasy-btn" data-action="reset-chapter">Reset Chapter</button>
        </div>
        <div class="setting-row">
          <div>
            <div class="setting-label">Squad stress wave</div>
            <div class="setting-desc">Spawn 60 coordinated courtyard raiders and enable telemetry</div>
          </div>
          <button type="button" class="fantasy-btn" data-action="trigger-stress">Spawn 60 Raiders</button>
        </div>
      `;

      this.paneEl.querySelector<HTMLSelectElement>('[data-setting="timePhase"]')?.addEventListener('change', (e) => {
        setTimePhase(world, (e.currentTarget as HTMLSelectElement).value as TimePhase);
        this.onChanged();
      });
      this.paneEl.querySelector<HTMLInputElement>('[data-setting="autoCycleTime"]')?.addEventListener('change', (e) => {
        s.autoCycleTime = (e.currentTarget as HTMLInputElement).checked;
        this.onChanged();
      });
      this.paneEl.querySelector<HTMLSelectElement>('[data-setting="cameraPreset"]')?.addEventListener('change', (e) => {
        s.cameraPreset = (e.currentTarget as HTMLSelectElement).value as CameraPreset;
        this.onChanged();
      });
      this.paneEl.querySelector<HTMLButtonElement>('[data-action="reset-chapter"]')?.addEventListener('click', () => {
        this.onResetChapter();
      });
      this.paneEl.querySelector<HTMLButtonElement>('[data-action="trigger-stress"]')?.addEventListener('click', () => {
        this.onTriggerStress();
        this.onClose();
      });
    } else if (this.activeTab === 'controls') {
      const stickMode = s.touchStickMode ?? 'soft_follow';
      this.paneEl.innerHTML = `
        <h3 class="settings-pane-title">Touch and blade controls</h3>
        <p class="settings-pane-sub">A 120 millisecond input buffer queues strikes, parries, and dodges smoothly.</p>
        <div class="setting-row">
          <div>
            <div class="setting-label">Touch screen controls</div>
            <div class="setting-desc">Floating left thumbstick and curved right-thumb action arc</div>
          </div>
          <select class="fantasy-select" aria-label="Touch screen controls" data-setting="touchControls">
            <option value="auto" ${s.touchControls === 'auto' ? 'selected' : ''}>Auto (Touch / Narrow)</option>
            <option value="on" ${s.touchControls === 'on' ? 'selected' : ''}>Always On</option>
            <option value="off" ${s.touchControls === 'off' ? 'selected' : ''}>Off</option>
          </select>
        </div>
        <div class="setting-row">
          <div>
            <div class="setting-label">Floating stick tracking</div>
            <div class="setting-desc">Soft-follow recenters base on long drags for fast turns</div>
          </div>
          <select class="fantasy-select" aria-label="Floating stick tracking" data-setting="touchStickMode">
            <option value="soft_follow" ${stickMode === 'soft_follow' ? 'selected' : ''}>Soft-Follow</option>
            <option value="fixed_origin" ${stickMode === 'fixed_origin' ? 'selected' : ''}>Fixed Origin</option>
          </select>
        </div>
        <div class="setting-row"><span class="setting-label">Move</span><strong class="binding-code">Floating Left Stick or WASD</strong></div>
        <div class="setting-row"><span class="setting-label">Quick Cut</span><strong class="binding-code">Primary Arc Pad, J, or Left Click</strong></div>
        <div class="setting-row"><span class="setting-label">Heavy Strike</span><strong class="binding-code">Upper Arc Pad, K, or Right Click</strong></div>
        <div class="setting-row"><span class="setting-label">Dodge Roll</span><strong class="binding-code">Inner Arc Pad or Space</strong></div>
        <div class="setting-row"><span class="setting-label">Shield Block</span><strong class="binding-code">Hold Guard Arc Pad or Shift</strong></div>
        <div class="setting-row"><span class="setting-label">Deflect Parry</span><strong class="binding-code">Top Arc Pad or Q</strong></div>
        <div class="setting-row"><span class="setting-label">Sun-Fire Bolt</span><strong class="binding-code">Sun Arc Pad or F</strong></div>
        <div class="setting-row"><span class="setting-label">Drink Sunflask</span><strong class="binding-code">Outer Arc Pad or R</strong></div>
        <div class="setting-row"><span class="setting-label">Camera Zoom</span><strong class="binding-code">Mouse Wheel or - / =</strong></div>
        <div class="setting-row"><span class="setting-label">Telemetry HUD</span><strong class="binding-code">F3 or Perf Button</strong></div>
        <div class="setting-row"><span class="setting-label">Interact</span><strong class="binding-code">Tap Prompt or E</strong></div>
      `;
      this.paneEl.querySelector<HTMLSelectElement>('[data-setting="touchControls"]')?.addEventListener('change', (e) => {
        s.touchControls = (e.currentTarget as HTMLSelectElement).value as TouchControlsMode;
        this.onChanged();
      });
      this.paneEl.querySelector<HTMLSelectElement>('[data-setting="touchStickMode"]')?.addEventListener('change', (e) => {
        s.touchStickMode = (e.currentTarget as HTMLSelectElement).value as TouchStickMode;
        this.onChanged();
      });
    } else {
      this.paneEl.innerHTML = `
        <h3 class="settings-pane-title">Echoes of the weald</h3>
        <p class="settings-pane-sub">Synthesized steel clangs, footsteps, and brazier chimes.</p>
        <div class="setting-row">
          <div>
            <div class="setting-label">Sound enabled</div>
            <div class="setting-desc">Toggle combat and environment audio</div>
          </div>
          <input type="checkbox" aria-label="Sound enabled" data-setting="soundEnabled" ${s.soundEnabled ? 'checked' : ''} class="fantasy-check" />
        </div>
        <div class="setting-row">
          <div>
            <div class="setting-label">Master volume</div>
            <div class="setting-desc mono-val">${Math.round(s.masterVolume * 100)}%</div>
          </div>
          <input type="range" aria-label="Master volume" min="0" max="100" value="${Math.round(s.masterVolume * 100)}" data-setting="masterVolume" class="fantasy-range" />
        </div>
      `;
      this.paneEl.querySelector<HTMLInputElement>('[data-setting="soundEnabled"]')?.addEventListener('change', (e) => {
        s.soundEnabled = (e.currentTarget as HTMLInputElement).checked;
        this.onChanged();
      });
      this.paneEl.querySelector<HTMLInputElement>('[data-setting="masterVolume"]')?.addEventListener('input', (e) => {
        s.masterVolume = Number((e.currentTarget as HTMLInputElement).value) / 100;
        this.onChanged();
        const desc = this.paneEl.querySelector('.setting-row:nth-of-type(2) .setting-desc');
        if (desc) desc.textContent = `${Math.round(s.masterVolume * 100)}%`;
      });
    }
  }
}
