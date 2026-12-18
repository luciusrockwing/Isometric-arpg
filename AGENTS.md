# Thornwake project instructions

Thornwake is an isometric dark fantasy action RPG. The client runs on Vite, TypeScript, Three.js r187, and Tailwind CSS.

## Active skills

Project tasks use three engineering discipline skills stored in `.skills/`:

- `.skills/reframe/SKILL.md`: frame problem descriptions with exact domain terms, real system references, and missing constraints before implementation.
- `.skills/sharpen/SKILL.md`: push implementations deeper, start from raw source materials and measurements, prototype choices an experiment can settle, and verify results against independent automated checks.
- `.skills/unslop/SKILL.md`: apply writing rules across responses, UI copy, documentation, and planning artifacts.

For any game development task, load the router skill from `.skills/router/SKILL.md` first and follow the skill it points to.

## Architecture rules

Keep the simulation decoupled from the renderer and the DOM.

- Game rules, movement math, tactical AI, inventory, quests, and day cycle logic live in `src/sim/`. Code in `src/sim/` must not import Three.js or access the DOM.
- Visuals live in `src/render/`. The renderer mounts the canvas, camera, and WebGL context once. It updates scene objects from simulation state snapshots.
- UI overlays and modals live in `src/ui/`. UI elements use semantic HTML elements with data attributes for testing.
- Sound effects synthesize procedurally in `src/audio/soundEngine.ts` via the Web Audio API without external audio files.
- UI images in `public/assets/ui/` must be 8-bit RGBA PNG files with transparent corner pixels.

## Verification commands

Run automated checks before finishing any task:

- `npm run lint`: validates TypeScript types across the project.
- `npm test`: executes Vitest unit test suites for simulation and touch controls.
- `npm run audit:assets`: validates PNG color mode, bit depth, and corner transparency for all UI assets.
- `npm run build`: builds the bundle with Vite and verifies that bundle sizes stay below the limits set in `scripts/build-report.mjs`.
- `bash scripts/verify-e2e.sh`: runs headless browser journeys, WebGL render tests, camera comparisons, and touch control verification.

## Test fixtures and debug interface

The application accepts query parameters to launch directly into specific scenarios:

- `autostart=1`: skips the title screen overlay and starts simulation immediately.
- `fixture=courtyard`: loads the courtyard encounter with the Sentinel boss.
- `fixture=shrine`: loads the shrine encounter.
- `fixture=victory`: loads the game victory state.
- `modal=inventory`: opens the inventory modal on load.
- `modal=settings`: opens the settings modal on load.
- `time=dawn`: sets dawn lighting.
- `time=day`: sets day lighting.
- `time=sunset`: sets sunset lighting.
- `time=night`: sets night lighting.
- `cam=balanced`: selects the default isometric camera angle.
- `cam=commanding`: selects the wide isometric camera angle.
- `tex=256`: uses 256 by 256 procedural textures.
- `tex=512`: uses 512 by 512 procedural textures.
- `touch=1`: activates touch controls for mobile testing.
- `arc=compact`: sets the 88 pixel radial combat action dock.
- `arc=wide`: sets the 106 pixel radial combat action dock.
- `slice=round`: uses rounded nine-slice modal frames.
- `slice=stretch`: uses stretched nine-slice modal frames.

The window exposes `window.__THORNWAKE_DEBUG__()` in all environments. This function returns current player coordinates, boss health, unit counts, metrics, director timers, and WebGL renderer diagnostics. Automated verification scripts evaluate this function to inspect state without changing simulation state.
