import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import type { SquadUnit, UnitRole } from '../sim/types';
import type { ProceduralTextureSet } from './textures';

const MAX_RENDER_UNITS = 72;

const _dummy = new THREE.Object3D();
const _color = new THREE.Color();

const ROLE_COLORS: Record<UnitRole, number> = {
  skirmisher: 0x9b4530,
  crossbowman: 0x52734b,
  shieldbearer: 0x4c627d,
  alchemist: 0xb2772c,
};

const ROLE_WEAPON_COLORS: Record<UnitRole, number> = {
  skirmisher: 0xc2c9d1,
  crossbowman: 0x8a643d,
  shieldbearer: 0xc9d1da,
  alchemist: 0xffa640,
};

export class SquadRenderer {
  public readonly root = new THREE.Group();
  private readonly geometries: THREE.BufferGeometry[] = [];
  private readonly materials: THREE.Material[] = [];

  // Tier 0 (Close-up < 9.5 frustumHalf): composite rigged parts
  private readonly tier0Group = new THREE.Group();
  private readonly torsoInst: THREE.InstancedMesh;
  private readonly headInst: THREE.InstancedMesh;
  private readonly weaponInst: THREE.InstancedMesh;
  private readonly shieldInst: THREE.InstancedMesh;

  // Tier 1 (Medium 9.5..15.5 frustumHalf): simplified capsule silhouette
  private readonly tier1Group = new THREE.Group();
  private readonly medBodyInst: THREE.InstancedMesh;
  private readonly medShieldInst: THREE.InstancedMesh;

  // Tier 2 (Macro >= 15.5 frustumHalf): ultra-cheap tactical prism markers
  private readonly tier2Group = new THREE.Group();
  private readonly macroInst: THREE.InstancedMesh;

  // Ground contact shadows (all tiers when contactShadows enabled)
  private readonly shadowInst: THREE.InstancedMesh;

  private activeTier: 0 | 1 | 2 = 0;

  constructor(textures: ProceduralTextureSet) {
    const trackGeo = <T extends THREE.BufferGeometry>(g: T): T => {
      this.geometries.push(g);
      return g;
    };
    const trackMat = <T extends THREE.Material>(m: T): T => {
      this.materials.push(m);
      return m;
    };

    const armorMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xffffff,
        map: textures.brigandineMap,
        normalMap: textures.brigandineNormal,
        normalScale: new THREE.Vector2(1.0, 1.0),
        roughness: 0.72,
        metalness: 0.25,
        envMapIntensity: 0.4,
      }),
    );

    const ironMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xffffff,
        map: textures.darkIronMap,
        normalMap: textures.darkIronNormal,
        roughness: 0.42,
        metalness: 0.78,
        envMapIntensity: 0.55,
      }),
    );

    const helmMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xffffff,
        normalMap: textures.armorSteelNormal,
        roughnessMap: textures.armorSteelRough,
        roughness: 0.48,
        metalness: 0.72,
      }),
    );

    const macroMat = trackMat(
      new THREE.MeshBasicMaterial({
        color: 0xffffff,
      }),
    );

    const shadowMat = trackMat(
      new THREE.MeshBasicMaterial({
        map: textures.contactShadowMap,
        transparent: true,
        opacity: 0.58,
        depthWrite: false,
      }),
    );

    // Tier 0 sculpted medieval silhouettes (zero extra draw calls: 4 InstancedMeshes)
    const torsoProfile = [
      new THREE.Vector2(0.0, -0.44),
      new THREE.Vector2(0.28, -0.42),
      new THREE.Vector2(0.24, -0.14),
      new THREE.Vector2(0.19, 0.02),
      new THREE.Vector2(0.26, 0.30),
      new THREE.Vector2(0.28, 0.42),
      new THREE.Vector2(0.13, 0.46),
      new THREE.Vector2(0.0, 0.46),
    ];
    const torsoGeo = trackGeo(new THREE.LatheGeometry(torsoProfile, 10));
    torsoGeo.scale(1.06, 1.0, 0.84);

    const helmProfile = [
      new THREE.Vector2(0.0, -0.15),
      new THREE.Vector2(0.17, -0.14),
      new THREE.Vector2(0.25, -0.02),
      new THREE.Vector2(0.20, 0.05),
      new THREE.Vector2(0.17, 0.16),
      new THREE.Vector2(0.08, 0.24),
      new THREE.Vector2(0.0, 0.27),
    ];
    const headGeo = trackGeo(new THREE.LatheGeometry(helmProfile, 10));

    const weaponGeo = trackGeo(new RoundedBoxGeometry(0.09, 0.11, 0.94, 1, 0.02));
    const shieldShape = new THREE.Shape();
    shieldShape.moveTo(-0.26, 0.36);
    shieldShape.lineTo(0.26, 0.36);
    shieldShape.lineTo(0.24, -0.04);
    shieldShape.lineTo(0.0, -0.38);
    shieldShape.lineTo(-0.24, -0.04);
    shieldShape.closePath();
    const shieldGeo = trackGeo(
      new THREE.ExtrudeGeometry(shieldShape, { depth: 0.07, bevelEnabled: false }),
    );
    shieldGeo.center();

    this.torsoInst = new THREE.InstancedMesh(torsoGeo, armorMat, MAX_RENDER_UNITS);
    this.headInst = new THREE.InstancedMesh(headGeo, helmMat, MAX_RENDER_UNITS);
    this.weaponInst = new THREE.InstancedMesh(weaponGeo, ironMat, MAX_RENDER_UNITS);
    this.shieldInst = new THREE.InstancedMesh(shieldGeo, ironMat, MAX_RENDER_UNITS);

    for (const m of [this.torsoInst, this.headInst, this.weaponInst, this.shieldInst]) {
      m.castShadow = true;
      m.receiveShadow = true;
      m.frustumCulled = false;
      m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      this.tier0Group.add(m);
    }

    // Tier 1 geometries (12-tri capsule silhouette using textured brigandine material)
    const medGeo = trackGeo(new THREE.CylinderGeometry(0.24, 0.32, 1.25, 6));
    const medShieldGeo = trackGeo(new THREE.BoxGeometry(0.48, 0.68, 0.1));
    this.medBodyInst = new THREE.InstancedMesh(medGeo, armorMat, MAX_RENDER_UNITS);
    this.medShieldInst = new THREE.InstancedMesh(medShieldGeo, ironMat, MAX_RENDER_UNITS);
    for (const m of [this.medBodyInst, this.medShieldInst]) {
      m.castShadow = true;
      m.receiveShadow = true;
      m.frustumCulled = false;
      m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      this.tier1Group.add(m);
    }

    // Tier 2 geometry (ultra-cheap 6-face tactical marker)
    const macroGeo = trackGeo(new THREE.ConeGeometry(0.38, 1.15, 5));
    this.macroInst = new THREE.InstancedMesh(macroGeo, macroMat, MAX_RENDER_UNITS);
    this.macroInst.frustumCulled = false;
    this.macroInst.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.tier2Group.add(this.macroInst);

    // Contact shadow discs
    const shadowGeo = trackGeo(new THREE.PlaneGeometry(1.3, 1.3));
    shadowGeo.rotateX(-Math.PI / 2);
    this.shadowInst = new THREE.InstancedMesh(shadowGeo, shadowMat, MAX_RENDER_UNITS);
    this.shadowInst.frustumCulled = false;
    this.shadowInst.instanceMatrix.setUsage(THREE.DynamicDrawUsage);

    this.root.add(this.shadowInst, this.tier0Group, this.tier1Group, this.tier2Group);
  }

  public getActiveTier(): 0 | 1 | 2 {
    return this.activeTier;
  }

  public setShadowsEnabled(enabled: boolean): void {
    this.torsoInst.castShadow = enabled;
    this.headInst.castShadow = enabled;
    this.medBodyInst.castShadow = enabled;
  }

  public update(
    units: readonly SquadUnit[],
    frustumHalf: number,
    contactShadows: boolean,
    elapsed: number,
  ): void {
    const tier: 0 | 1 | 2 = frustumHalf < 11.5 ? 0 : frustumHalf < 17.5 ? 1 : 2;
    this.activeTier = tier;
    this.tier0Group.visible = tier === 0;
    this.tier1Group.visible = tier === 1;
    this.tier2Group.visible = tier === 2;
    this.shadowInst.visible = contactShadows;

    let renderCount = 0;
    let shieldCount = 0;

    for (let i = 0; i < units.length && renderCount < MAX_RENDER_UNITS; i++) {
      const u = units[i];
      if (!u.active) continue;
      if (!u.alive && u.koDecay <= 0.02) continue;

      const idx = renderCount++;
      const yaw = Math.atan2(u.facingX, u.facingZ);
      const isMoving = Math.hypot(u.vx, u.vz) > 0.25 && u.alive;
      const walkBob = isMoving ? Math.abs(Math.sin(u.distanceMoved * 5.2 + i)) * 0.08 : 0;

      // Diegetic posture transforms
      let yScale = u.crouching && u.alive ? 0.68 : 1.0;
      let pitch = 0;
      let roll = 0;
      let bodyY = (u.crouching && u.alive ? 0.5 : 0.72) + walkBob;
      let fadeScale = 1.0;

      if (!u.alive) {
        bodyY = Math.max(0.2, 0.26 + u.koY);
        pitch = u.koPitch;
        roll = u.koRoll;
        if (u.koDecay < 0.7) {
          fadeScale = Math.max(0.01, u.koDecay / 0.7);
        }
      } else if (u.action === 'dive') {
        pitch = 1.05;
        const p = 1 - u.actionTimer / Math.max(0.05, u.actionDuration);
        bodyY = 0.42 + Math.sin(p * Math.PI) * 0.48;
      } else if (u.action === 'peek_aim' || u.action === 'fire_bolt' || u.action === 'throw_pot') {
        pitch = 0.14;
      } else if (u.action === 'melee_windup') {
        pitch = -0.18;
      } else if (u.action === 'melee_active') {
        pitch = 0.26;
      } else if (u.action === 'flinch' || u.action === 'staggered') {
        pitch = -0.26;
      }

      // Base body tint + diegetic hit flash / suppression darkening
      const supDim = u.alive ? 1 - (u.suppression / 100) * 0.34 : 0.58;
      if (u.hitFlashTimer > 0) {
        _color.setHex(0xff5238).multiplyScalar(1.45);
      } else {
        _color.setHex(ROLE_COLORS[u.role]).multiplyScalar(supDim);
      }

      // Contact shadow
      if (contactShadows) {
        _dummy.position.set(u.x, 0.036, u.z);
        _dummy.rotation.set(0, 0, 0);
        const sSize = u.alive ? (u.crouching ? 1.08 : 0.95) : 1.15 * fadeScale;
        _dummy.scale.setScalar(sSize);
        _dummy.updateMatrix();
        this.shadowInst.setMatrixAt(idx, _dummy.matrix);
      }

      if (tier === 0) {
        // Torso
        _dummy.position.set(u.x, bodyY, u.z);
        _dummy.rotation.set(pitch, yaw, roll, 'YXZ');
        _dummy.scale.set(fadeScale, yScale * fadeScale, fadeScale);
        _dummy.updateMatrix();
        this.torsoInst.setMatrixAt(idx, _dummy.matrix);
        this.torsoInst.setColorAt(idx, _color);

        // Head / Helm
        const sinP = Math.sin(pitch);
        const cosP = Math.cos(pitch);
        const headOffsetLocalY = 0.62 * yScale;
        const hx = u.x + Math.sin(yaw) * sinP * headOffsetLocalY;
        const hy = bodyY + cosP * headOffsetLocalY;
        const hz = u.z + Math.cos(yaw) * sinP * headOffsetLocalY;
        _dummy.position.set(hx, hy, hz);
        _dummy.rotation.set(pitch, yaw, roll, 'YXZ');
        _dummy.scale.setScalar(fadeScale);
        _dummy.updateMatrix();
        this.headInst.setMatrixAt(idx, _dummy.matrix);
        if (u.hitFlashTimer > 0) {
          this.headInst.setColorAt(idx, _color);
        } else {
          const helmCol = u.role === 'alchemist' ? 0xb88642 : u.role === 'crossbowman' ? 0x5c6654 : 0x7b8088;
          this.headInst.setColorAt(idx, _color.setHex(helmCol).multiplyScalar(supDim));
        }

        // Weapon (positioned in right hand offset)
        const rightX = Math.cos(yaw);
        const rightZ = -Math.sin(yaw);
        const fwdX = Math.sin(yaw);
        const fwdZ = Math.cos(yaw);
        const thrust = u.action === 'melee_active' ? 0.42 : u.action === 'peek_aim' ? 0.22 : 0.14;
        const wx = u.x + rightX * 0.34 + fwdX * thrust;
        const wy = bodyY + (u.crouching ? 0.08 : 0.16);
        const wz = u.z + rightZ * 0.34 + fwdZ * thrust;
        const weaponPitch =
          u.action === 'melee_windup'
            ? -0.75
            : u.action === 'melee_active'
              ? 0.45
              : u.role === 'crossbowman'
                ? 0.02
                : 0.35;
        _dummy.position.set(wx, wy, wz);
        _dummy.rotation.set(weaponPitch + pitch, yaw, roll, 'YXZ');
        if (u.role === 'crossbowman') {
          _dummy.scale.set(2.4 * fadeScale, 0.85 * fadeScale, 0.72 * fadeScale);
        } else if (u.role === 'alchemist') {
          const glowPulse = 1 + Math.sin(elapsed * 7 + i) * 0.14;
          _dummy.scale.set(1.6 * fadeScale * glowPulse, 1.6 * fadeScale * glowPulse, 0.38 * fadeScale);
        } else {
          _dummy.scale.set(fadeScale, fadeScale, 1.15 * fadeScale);
        }
        _dummy.updateMatrix();
        this.weaponInst.setMatrixAt(idx, _dummy.matrix);
        this.weaponInst.setColorAt(idx, _color.setHex(ROLE_WEAPON_COLORS[u.role]));

        // Shield for shieldbearers
        if (u.role === 'shieldbearer' && u.alive) {
          const sx = u.x - rightX * 0.28 + fwdX * 0.28;
          const sz = u.z - rightZ * 0.28 + fwdZ * 0.28;
          _dummy.position.set(sx, bodyY + 0.06, sz);
          _dummy.rotation.set(pitch * 0.5, yaw, 0, 'YXZ');
          _dummy.scale.set(1, u.crouching ? 0.82 : 1, 1);
          _dummy.updateMatrix();
          this.shieldInst.setMatrixAt(shieldCount, _dummy.matrix);
          this.shieldInst.setColorAt(shieldCount, _color.setHex(0x636e7d).multiplyScalar(supDim));
          shieldCount++;
        }
      } else if (tier === 1) {
        _dummy.position.set(u.x, bodyY, u.z);
        _dummy.rotation.set(pitch, yaw, roll, 'YXZ');
        _dummy.scale.set(fadeScale, yScale * fadeScale, fadeScale);
        _dummy.updateMatrix();
        this.medBodyInst.setMatrixAt(idx, _dummy.matrix);
        this.medBodyInst.setColorAt(idx, _color);

        if (u.role === 'shieldbearer' && u.alive) {
          const fwdX = Math.sin(yaw);
          const fwdZ = Math.cos(yaw);
          _dummy.position.set(u.x + fwdX * 0.3, bodyY, u.z + fwdZ * 0.3);
          _dummy.rotation.set(0, yaw, 0);
          _dummy.scale.set(1, yScale, 1);
          _dummy.updateMatrix();
          this.medShieldInst.setMatrixAt(shieldCount, _dummy.matrix);
          this.medShieldInst.setColorAt(shieldCount, _color.setHex(0x707b8a));
          shieldCount++;
        }
      } else {
        // Tier 2 Macro tactical prism
        _dummy.position.set(u.x, u.alive ? 0.65 : 0.22, u.z);
        _dummy.rotation.set(u.alive ? 0 : Math.PI * 0.5, yaw, 0);
        _dummy.scale.setScalar((u.crouching && u.alive ? 0.82 : 1.0) * fadeScale);
        _dummy.updateMatrix();
        this.macroInst.setMatrixAt(idx, _dummy.matrix);
        this.macroInst.setColorAt(idx, _color);
      }
    }

    this.shadowInst.count = contactShadows ? renderCount : 0;
    if (contactShadows) this.shadowInst.instanceMatrix.needsUpdate = true;

    if (tier === 0) {
      this.torsoInst.count = renderCount;
      this.headInst.count = renderCount;
      this.weaponInst.count = renderCount;
      this.shieldInst.count = shieldCount;
      this.torsoInst.instanceMatrix.needsUpdate = true;
      this.headInst.instanceMatrix.needsUpdate = true;
      this.weaponInst.instanceMatrix.needsUpdate = true;
      this.shieldInst.instanceMatrix.needsUpdate = true;
      if (this.torsoInst.instanceColor) this.torsoInst.instanceColor.needsUpdate = true;
      if (this.headInst.instanceColor) this.headInst.instanceColor.needsUpdate = true;
      if (this.weaponInst.instanceColor) this.weaponInst.instanceColor.needsUpdate = true;
      if (this.shieldInst.instanceColor) this.shieldInst.instanceColor.needsUpdate = true;
    } else if (tier === 1) {
      this.medBodyInst.count = renderCount;
      this.medShieldInst.count = shieldCount;
      this.medBodyInst.instanceMatrix.needsUpdate = true;
      this.medShieldInst.instanceMatrix.needsUpdate = true;
      if (this.medBodyInst.instanceColor) this.medBodyInst.instanceColor.needsUpdate = true;
      if (this.medShieldInst.instanceColor) this.medShieldInst.instanceColor.needsUpdate = true;
    } else {
      this.macroInst.count = renderCount;
      this.macroInst.instanceMatrix.needsUpdate = true;
      if (this.macroInst.instanceColor) this.macroInst.instanceColor.needsUpdate = true;
    }
  }

  public dispose(): void {
    this.geometries.forEach((g) => g.dispose());
    this.materials.forEach((m) => m.dispose());
  }
}
