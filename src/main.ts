import './styles.css';
import { SoundEngine } from './audio/soundEngine';
import { GameRenderer, type RenderDiagnostics } from './render/GameRenderer';
import {
  applyWorldSave,
  createInitialWorld,
  getQuestCompletedCount,
  INPUT_BUFFER_SECONDS,
  serializeWorldSave,
  setTimePhase,
  stepSimulation,
  triggerStressTestWave,
  type CreateWorldOptions,
} from './sim/simulation';
import type { BufferedActionType, ModalKind, SimInput, SimWorld, TimePhase } from './sim/types';
import { EndModal } from './ui/EndModal';
import { HudView } from './ui/HudView';
import { InventoryModal } from './ui/InventoryModal';
import { SettingsModal } from './ui/SettingsModal';
import { createTitleOverlay } from './ui/TitleOverlay';

const SAVE_KEY = 'thornwake_save_v1';

declare global {
  interface Window {
    __THORNWAKE_DEBUG__?: () => {
      mode: SimWorld['mode'];
      modal: ModalKind;
      player: { x: number; z: number; hp: number; maxHp: number; stamina: number; action: string };
      boss: { x: number; z: number; hp: number; maxHp: number; action: string; alive: boolean };
      questCount: number;
      dayTime: number;
      essence: number;
      unitsAlive: number;
      metrics: SimWorld['metrics'];
      director: SimWorld['director'];
      renderer: RenderDiagnostics;
    };
  }
}

function parseQueryOptions(): {
  worldOpts: CreateWorldOptions;
  sliceMode: 'round' | 'stretch';
  texRes: 256 | 512;
  texExplicit: boolean;
  camPreset: 'balanced' | 'commanding' | null;
  touchOverride: boolean | null;
  stickMode?: 'soft_follow' | 'fixed_origin';
  arcMode?: 'compact_88' | 'wide_106';
  hasFixture: boolean;
} {
  const params = new URLSearchParams(window.location.search);
  const autostart = params.get('autostart') === '1';
  const fixtureParam = params.get('fixture');
  const modalParam = params.get('modal');
  const timeParam = params.get('time');
  const sliceParam = params.get('slice');
  const texParam = params.get('tex');
  const camParam = params.get('cam');
  const touchParam = params.get('touch');
  const stickParam = params.get('stick');
  const arcParam = params.get('arc');
  const stressParam = params.get('stress') === '1';

  let fixture: CreateWorldOptions['fixture'] = autostart || stressParam ? 'courtyard' : 'title';
  if (
    fixtureParam === 'courtyard' ||
    fixtureParam === 'shrine' ||
    fixtureParam === 'victory' ||
    fixtureParam === 'title'
  ) {
    fixture = fixtureParam;
  }

  let modal: ModalKind | undefined;
  if (modalParam === 'inventory' || modalParam === 'settings' || modalParam === 'victory') {
    modal = modalParam;
    if (fixture === 'title') fixture = 'courtyard';
  }

  let time: TimePhase | undefined;
  if (timeParam === 'day' || timeParam === 'sunset' || timeParam === 'night') {
    time = timeParam;
  }

  const hasFixture = Boolean(fixtureParam || modalParam || timeParam || autostart || stressParam);
  return {
    worldOpts: { fixture, modal, time, stress: stressParam },
    sliceMode: sliceParam === 'stretch' ? 'stretch' : 'round',
    texRes: texParam === '256' ? 256 : 512,
    texExplicit: texParam === '256' || texParam === '512',
    camPreset: camParam === 'commanding' ? 'commanding' : camParam === 'balanced' ? 'balanced' : null,
    touchOverride: touchParam === '1' ? true : touchParam === '0' ? false : null,
    stickMode: stickParam === 'fixed' ? 'fixed_origin' : stickParam === 'follow' ? 'soft_follow' : undefined,
    arcMode: arcParam === 'compact' ? 'compact_88' : arcParam === 'wide' ? 'wide_106' : undefined,
    hasFixture,
  };
}

function bootstrap(): void {
  const rootEl = document.getElementById('app')!;
  const canvasMount = document.createElement('div');
  canvasMount.id = 'canvas-mount';
  rootEl.appendChild(canvasMount);

  const query = parseQueryOptions();
  let world = createInitialWorld(query.worldOpts);

  if (!query.hasFixture) {
    const saved = localStorage.getItem(SAVE_KEY);
    if (saved) {
      applyWorldSave(world, saved);
    }
  }
  if (query.camPreset) {
    world.settings.cameraPreset = query.camPreset;
  }
  if (query.worldOpts.time) {
    world.settings.autoCycleTime = false;
  }
  if (query.worldOpts.stress) {
    world.settings.showTelemetry = true;
  }

  const hasCoarseTouch =
    (typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches) ||
    navigator.maxTouchPoints > 0 ||
    /Android|iPhone|iPad|iPod|Mobile|Tablet/i.test(navigator.userAgent || '');
  const resolvedTexRes: 256 | 512 = query.texExplicit ? query.texRes : hasCoarseTouch ? 256 : query.texRes;

  const renderer = new GameRenderer(canvasMount, resolvedTexRes);
  const sound = new SoundEngine();
  sound.setConfig(world.settings.soundEnabled, world.settings.masterVolume);

  const persistSave = () => {
    try {
      localStorage.setItem(SAVE_KEY, serializeWorldSave(world));
    } catch {
      // Ignore storage quota issues
    }
  };

  const keysHeld = new Set<string>();
  let touchSx = 0;
  let touchSy = 0;
  let touchBlockHeld = false;
  let touchSeen = false;

  const shouldShowTouch = (): boolean => {
    if (query.touchOverride !== null) return query.touchOverride;
    if (world.settings.touchControls === 'on') return true;
    if (world.settings.touchControls === 'off') return false;
    return touchSeen || hasCoarseTouch || window.innerWidth <= 820;
  };

  const simInput: SimInput = {
    moveX: 0,
    moveZ: 0,
    blockHeld: false,
    bufferedAction: null,
    interactPressed: false,
  };

  let hudViewRef: HudView | null = null;

  const clearInputs = () => {
    keysHeld.clear();
    touchSx = 0;
    touchSy = 0;
    touchBlockHeld = false;
    simInput.moveX = 0;
    simInput.moveZ = 0;
    simInput.blockHeld = false;
    hudViewRef?.resetTouchControls();
  };

  const syncDomState = () => {
    let bodyState = 'playing';
    if (world.mode === 'title') bodyState = 'title';
    else if (world.mode === 'victory' || world.mode === 'gameover') bodyState = 'gameover';
    else if (world.modal !== 'none') bodyState = 'paused';
    document.body.dataset.state = bodyState;

    titleOverlay.setVisible(world.mode === 'title');
    hudView.setVisible(world.mode !== 'title');
    hudView.setTouchVisible(shouldShowTouch());
    if (world.mode !== 'title') {
      hudView.update(world, renderer.getDiagnostics());
    }
    inventoryModal.setVisible(world.modal === 'inventory', world);
    settingsModal.setVisible(world.modal === 'settings', world);
    endModal.setVisible(world.mode === 'victory' || world.mode === 'gameover', world);
  };

  const startGame = () => {
    sound.unlock();
    clearInputs();
    world.mode = 'playing';
    world.modal = 'none';
    syncDomState();
  };

  const resetChapter = () => {
    sound.unlock();
    clearInputs();
    const preservedSettings = { ...world.settings };
    world = createInitialWorld({ fixture: 'courtyard' });
    world.settings = preservedSettings;
    persistSave();
    syncDomState();
  };

  const toggleModal = (target: 'inventory' | 'settings') => {
    if (world.mode !== 'playing') return;
    clearInputs();
    world.modal = world.modal === target ? 'none' : target;
    syncDomState();
  };

  const queueAction = (type: BufferedActionType) => {
    if (world.mode !== 'playing' || world.modal !== 'none') return;
    sound.unlock();
    simInput.bufferedAction = {
      type,
      ttl: INPUT_BUFFER_SECONDS,
      dirX: simInput.moveX || world.player.facingX,
      dirZ: simInput.moveZ || world.player.facingZ,
    };
  };

  const titleOverlay = createTitleOverlay(startGame);

  const hudView = new HudView(
    {
      onToggleInventory: () => toggleModal('inventory'),
      onToggleSettings: () => toggleModal('settings'),
      onToggleSound: () => {
        world.settings.soundEnabled = !world.settings.soundEnabled;
        sound.setConfig(world.settings.soundEnabled, world.settings.masterVolume);
        persistSave();
      },
      onToggleTelemetry: () => {
        world.settings.showTelemetry = !world.settings.showTelemetry;
        hudView.update(world, renderer.getDiagnostics());
        persistSave();
      },
      onTriggerStressTest: () => {
        triggerStressTestWave(world);
        world.settings.showTelemetry = true;
        renderer.setTargetFrustumHalf(14.5);
        hudView.update(world, renderer.getDiagnostics());
      },
      onSetTimePhase: (phase: TimePhase) => {
        setTimePhase(world, phase);
        world.settings.autoCycleTime = false;
        persistSave();
      },
      onTriggerAction: queueAction,
      onSetBlockHeld: (held: boolean) => {
        if (world.mode === 'playing' && world.modal === 'none') {
          sound.unlock();
          touchBlockHeld = held;
        } else {
          touchBlockHeld = false;
        }
      },
      onSetTouchMove: (sx: number, sy: number) => {
        if (world.mode === 'playing' && world.modal === 'none') {
          sound.unlock();
          touchSx = sx;
          touchSy = sy;
        } else {
          touchSx = 0;
          touchSy = 0;
        }
      },
      onTriggerInteract: () => {
        if (world.mode === 'playing' && world.modal === 'none') {
          sound.unlock();
          simInput.interactPressed = true;
        }
      },
    },
    { stickMode: query.stickMode, arcMode: query.arcMode },
  );
  hudViewRef = hudView;

  const inventoryModal = new InventoryModal(
    query.sliceMode,
    () => persistSave(),
    () => {
      world.modal = 'none';
      syncDomState();
    },
  );

  const settingsModal = new SettingsModal(
    query.sliceMode,
    () => {
      sound.setConfig(world.settings.soundEnabled, world.settings.masterVolume);
      hudView.setTouchVisible(shouldShowTouch());
      persistSave();
    },
    resetChapter,
    () => {
      triggerStressTestWave(world);
      world.settings.showTelemetry = true;
      renderer.setTargetFrustumHalf(14.5);
    },
    () => {
      world.modal = 'none';
      syncDomState();
    },
  );

  const endModal = new EndModal(
    query.sliceMode,
    () => {
      world.mode = 'playing';
      world.modal = 'none';
      syncDomState();
    },
    resetChapter,
  );

  rootEl.append(
    titleOverlay.el,
    hudView.el,
    inventoryModal.el,
    settingsModal.el,
    endModal.el,
  );

  syncDomState();

  // Window keyboard & mouse listeners
  window.addEventListener('keydown', (e) => {
    const code = e.code;

    if (world.mode === 'title') {
      if (code === 'Enter' || code === 'Space') {
        e.preventDefault();
        startGame();
      }
      return;
    }

    if (code === 'KeyI' || code === 'Tab') {
      e.preventDefault();
      toggleModal('inventory');
      return;
    }
    if (code === 'Escape' || code === 'KeyP') {
      e.preventDefault();
      if (world.modal === 'inventory') {
        world.modal = 'none';
        syncDomState();
      } else {
        toggleModal('settings');
      }
      return;
    }
    if (code === 'KeyM') {
      world.settings.soundEnabled = !world.settings.soundEnabled;
      sound.setConfig(world.settings.soundEnabled, world.settings.masterVolume);
      persistSave();
      return;
    }

    if (code === 'F3') {
      e.preventDefault();
      world.settings.showTelemetry = !world.settings.showTelemetry;
      hudView.update(world, renderer.getDiagnostics());
      persistSave();
      return;
    }

    if (world.mode !== 'playing' || world.modal !== 'none') return;

    keysHeld.add(code);
    if (code === 'Space' || code.startsWith('Arrow')) {
      e.preventDefault();
    }
    if (!e.repeat) {
      if (code === 'KeyJ') queueAction('quick_cut');
      else if (code === 'KeyK') queueAction('heavy_strike');
      else if (code === 'KeyF') queueAction('sun_bolt');
      else if (code === 'Space') queueAction('dodge');
      else if (code === 'KeyQ') queueAction('parry');
      else if (code === 'KeyR') queueAction('heal');
      else if (code === 'KeyE') simInput.interactPressed = true;
      else if (code === 'Minus') renderer.adjustZoom(1.3);
      else if (code === 'Equal') renderer.adjustZoom(-1.3);
    }
  });

  window.addEventListener('keyup', (e) => {
    keysHeld.delete(e.code);
  });

  window.addEventListener('resize', () => {
    hudView.setTouchVisible(shouldShowTouch());
  });
  window.addEventListener(
    'pointerdown',
    (e) => {
      if (e.pointerType === 'touch' && !touchSeen) {
        touchSeen = true;
        hudView.setTouchVisible(shouldShowTouch());
      }
    },
    { passive: true },
  );

  window.addEventListener('blur', clearInputs);
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) clearInputs();
  });

  const canvas = renderer.getCanvas();
  canvas.addEventListener('pointerdown', (e) => {
    if (e.pointerType !== 'mouse') return;
    if (world.mode !== 'playing' || world.modal !== 'none') return;
    sound.unlock();
    if (e.button === 0) queueAction('quick_cut');
    else if (e.button === 2) queueAction('heavy_strike');
  });
  canvas.addEventListener(
    'wheel',
    (e) => {
      if (world.mode !== 'playing' || world.modal !== 'none') return;
      e.preventDefault();
      renderer.adjustZoom(e.deltaY > 0 ? 1.05 : -1.05);
    },
    { passive: false },
  );
  canvas.addEventListener('contextmenu', (e) => e.preventDefault());

  window.__THORNWAKE_DEBUG__ = () => ({
    mode: world.mode,
    modal: world.modal,
    player: {
      x: Number(world.player.x.toFixed(3)),
      z: Number(world.player.z.toFixed(3)),
      hp: Math.round(world.player.hp),
      maxHp: world.player.maxHp,
      stamina: Math.round(world.player.stamina),
      action: world.player.action,
    },
    boss: {
      x: Number(world.boss.x.toFixed(3)),
      z: Number(world.boss.z.toFixed(3)),
      hp: Math.round(world.boss.hp),
      maxHp: world.boss.maxHp,
      action: world.boss.action,
      alive: world.boss.alive,
    },
    questCount: getQuestCompletedCount(world),
    dayTime: Number(world.dayTime.toFixed(3)),
    essence: world.inventory.essence,
    unitsAlive: world.units.filter((u) => u.active && u.alive).length,
    metrics: world.metrics,
    director: world.director,
    renderer: renderer.getDiagnostics(),
  });

  // Main Game Loop (software WebGL safe pacing via afterDraw)
  let lastNow = performance.now();
  let elapsed = 0;
  let frameHandle = 0;
  let prevMode = world.mode;

  const updateDirectionalIntent = () => {
    // Screen-aligned isometric directions:
    // Camera is at (+diag, y, +diag) looking toward origin:
    // Screen Up (W) -> (-1, -1), Screen Down (S) -> (+1, +1)
    // Screen Right (D) -> (+1, -1), Screen Left (A) -> (-1, +1)
    let ksx = 0;
    let ksy = 0;
    if (keysHeld.has('KeyW') || keysHeld.has('ArrowUp')) ksy -= 1;
    if (keysHeld.has('KeyS') || keysHeld.has('ArrowDown')) ksy += 1;
    if (keysHeld.has('KeyA') || keysHeld.has('ArrowLeft')) ksx -= 1;
    if (keysHeld.has('KeyD') || keysHeld.has('ArrowRight')) ksx += 1;
    const kLen = Math.hypot(ksx, ksy);
    if (kLen > 1) {
      ksx /= kLen;
      ksy /= kLen;
    }

    let sx = ksx + touchSx;
    let sy = ksy + touchSy;
    const sLen = Math.hypot(sx, sy);
    if (sLen > 1) {
      sx /= sLen;
      sy /= sLen;
    }

    simInput.moveX = sx + sy;
    simInput.moveZ = sy - sx;
    // Normalize isometric projection back so |move| == |screenStick| (<= 1)
    // since (sx+sy)^2 + (sy-sx)^2 = 2*(sx^2 + sy^2)
    simInput.moveX *= Math.SQRT1_2;
    simInput.moveZ *= Math.SQRT1_2;
    simInput.blockHeld = keysHeld.has('ShiftLeft') || keysHeld.has('ShiftRight') || touchBlockHeld;
  };

  const playEventsAudio = () => {
    if (world.events.length === 0) return;
    renderer.consumeSimEvents(world.events);
    for (const ev of world.events) {
      if (ev.type === 'swing_light') sound.playSwing(false);
      else if (ev.type === 'swing_heavy') sound.playSwing(true);
      else if (ev.type === 'hit_enemy' || ev.type === 'hit_player' || ev.type === 'unit_hit') sound.playHit(false);
      else if (ev.type === 'parry_success') sound.playParry();
      else if (ev.type === 'block_deflect') sound.playBlock();
      else if (ev.type === 'heal') sound.playHeal();
      else if (ev.type === 'bolt_fire') sound.playBoltFire(false);
      else if (ev.type === 'pot_explode' || ev.type === 'boss_slam_impact') sound.playExplosion(false);
      else if (ev.type === 'sun_blast') sound.playExplosion(true);
      else if (ev.type === 'shrine_rest' || ev.type === 'altar_claim') {
        sound.playShrineRest();
        persistSave();
      } else if (ev.type === 'boss_ko') {
        sound.playHit(true);
        persistSave();
      }
    }
    world.events.length = 0;
  };

  const tick = () => {
    const now = performance.now();
    const rawDt = Math.min((now - lastNow) / 1000, 0.05);
    lastNow = now;
    elapsed += rawDt;

    updateDirectionalIntent();
    stepSimulation(world, simInput, rawDt);
    playEventsAudio();

    if (world.mode !== prevMode) {
      prevMode = world.mode;
      syncDomState();
      persistSave();
    }

    renderer.renderFrame(world, rawDt, elapsed);
    if (world.mode !== 'title') {
      hudView.update(world, renderer.getDiagnostics());
    }

    if (renderer.isSoftwareGl) {
      frameHandle = renderer.afterDraw(tick);
    } else {
      frameHandle = requestAnimationFrame(tick);
    }
  };

  // Render frame 0 synchronously so initial canvas & diagnostics are populated immediately
  renderer.renderFrame(world, 0, 0);
  if (world.mode !== 'title') {
    hudView.update(world, renderer.getDiagnostics());
  }

  if (renderer.isSoftwareGl) {
    frameHandle = renderer.afterDraw(tick);
  } else {
    frameHandle = requestAnimationFrame(tick);
  }

  window.addEventListener('beforeunload', () => {
    cancelAnimationFrame(frameHandle);
    clearTimeout(frameHandle);
    sound.dispose();
    renderer.dispose();
  });
}

bootstrap();
