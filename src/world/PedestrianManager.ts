import * as THREE from 'three';
import type { DynamicColliderSystem, DynamicPedestrianBody } from './DynamicColliderSystem';
import type { CrosswalkInfo, SidewalkWalkPath } from './RoadJunctionBuilder';

const JACKET_COLORS = [0x3b6e8c, 0x8f3434, 0x2f5f4f, 0x4b4e58, 0xc27b38, 0x5f4678, 0xd8c3a5, 0x2c3442];
const PANTS_COLORS = [0x1e2632, 0x354252, 0x3f3730, 0x272a30];
const SKIN_COLORS = [0xf0c7a4, 0xe2b18d, 0xd49b72];
const HAIR_COLORS = [0x2b211a, 0x4a3525, 0x1a1a1d, 0x8a6d4b];

type PedState = 'walk' | 'cross' | 'dodge' | 'knocked' | 'greet';

interface PedAgent {
  id: number;
  group: THREE.Group;
  torso: THREE.Group;
  lArm: THREE.Group;
  rArm: THREE.Group;
  lLeg: THREE.Group;
  rLeg: THREE.Group;
  lKnee: THREE.Group;
  rKnee: THREE.Group;
  path: SidewalkWalkPath;
  shiftX: number;
  shiftZ: number;
  dist: number;
  totalLen: number;
  dir: 1 | -1;
  walkSpeed: number;
  animPhase: number;
  state: PedState;
  stateTimer: number;
  x: number;
  y: number;
  z: number;
  yaw: number;
  knockVx: number;
  knockVz: number;
  crossStart: { x: number; z: number; y: number };
  crossEnd: { x: number; z: number; y: number };
  crossT: number;
}

const TARGET_PEDS = 28;

export class PedestrianManager {
  public readonly group = new THREE.Group();
  private peds: PedAgent[] = [];
  private nextId = 1;
  private spawnTimer = 0;

  // Shared human limb geometries
  private torsoGeo = new THREE.BoxGeometry(0.36, 0.5, 0.2);
  private headGeo = new THREE.SphereGeometry(0.125, 10, 8);
  private upperLimbGeo = new THREE.CylinderGeometry(0.055, 0.048, 0.34, 6).translate(0, -0.17, 0);
  private lowerLegGeo = new THREE.CylinderGeometry(0.048, 0.042, 0.34, 6).translate(0, -0.17, 0);
  private armGeo = new THREE.CylinderGeometry(0.044, 0.036, 0.48, 6).translate(0, -0.22, 0);
  private shoeGeo = new THREE.BoxGeometry(0.1, 0.07, 0.19).translate(0, -0.35, -0.04);
  private backpackGeo = new THREE.BoxGeometry(0.24, 0.32, 0.12);

  public get activeCount(): number {
    return this.peds.length;
  }

  public getCrossingPositions(): Array<{ x: number; z: number }> {
    const out: Array<{ x: number; z: number }> = [];
    for (const p of this.peds) {
      if (p.state === 'cross') out.push({ x: p.x, z: p.z });
    }
    return out;
  }

  public notifyHorn(hornPos: THREE.Vector3): void {
    for (const p of this.peds) {
      if (p.state === 'knocked') continue;
      if (Math.hypot(p.x - hornPos.x, p.z - hornPos.z) < 16) {
        p.state = 'dodge';
        p.stateTimer = 1.6;
      }
    }
  }

  public greetNearest(
    playerPos: THREE.Vector3,
    weatherLabel: string,
    cityName: string,
  ): { line: string; pedPos: THREE.Vector3 } | null {
    let best: PedAgent | null = null;
    let bestDist = 11.0;
    for (const p of this.peds) {
      if (p.state === 'knocked') continue;
      const d = Math.hypot(p.x - playerPos.x, p.z - playerPos.z);
      if (d < bestDist) { bestDist = d; best = p; }
    }
    if (!best) return null;
    best.state = 'greet';
    best.stateTimer = 3.2;
    best.yaw = Math.atan2(-(playerPos.x - best.x), -(playerPos.z - best.z));

    const lines = [
      `Salut! Frumos Fiat Punto gri, îl știu pe IL 04 DOE!`,
      `Bună! Ce vreme de „${weatherLabel}” prin ${cityName}!`,
      `Opa, atenție la trecere cu IL 04 DOE! Drum bun!`,
      `Ce faci, șefule? Merge bine Punto-ul azi!`,
      `Salutări din ${cityName}! Ai grijă la poliție!`,
      `Frumoasă mașină, chiar arată curată azi!`,
    ];
    return {
      line: lines[best.id % lines.length],
      pedPos: new THREE.Vector3(best.x, best.y + 1.8, best.z),
    };
  }

  public shiftOrigin(delta: THREE.Vector3): void {
    for (const p of this.peds) {
      p.shiftX -= delta.x;
      p.shiftZ -= delta.z;
      p.x -= delta.x;
      p.z -= delta.z;
      p.crossStart.x -= delta.x;
      p.crossStart.z -= delta.z;
      p.crossEnd.x -= delta.x;
      p.crossEnd.z -= delta.z;
      p.group.position.sub(delta);
    }
  }

  public clear(): void {
    for (const p of this.peds) this.group.remove(p.group);
    this.peds.length = 0;
  }

  private buildHumanRig() {
    const scale = 0.94 + Math.random() * 0.16; // 1.62m–1.86m natural height variance
    const group = new THREE.Group();
    group.scale.setScalar(scale);

    const torso = new THREE.Group();
    torso.position.y = 0.78;
    group.add(torso);

    const jacketMat = new THREE.MeshStandardMaterial({ color: JACKET_COLORS[Math.floor(Math.random() * JACKET_COLORS.length)], roughness: 0.78 });
    const pantsMat = new THREE.MeshStandardMaterial({ color: PANTS_COLORS[Math.floor(Math.random() * PANTS_COLORS.length)], roughness: 0.88 });
    const skinMat = new THREE.MeshStandardMaterial({ color: SKIN_COLORS[Math.floor(Math.random() * SKIN_COLORS.length)], roughness: 0.72 });
    const hairMat = new THREE.MeshStandardMaterial({ color: HAIR_COLORS[Math.floor(Math.random() * HAIR_COLORS.length)], roughness: 0.82 });
    const shoeMat = new THREE.MeshStandardMaterial({ color: 0x1b1d22, roughness: 0.75 });

    const body = new THREE.Mesh(this.torsoGeo, jacketMat);
    body.position.y = 0.25;
    torso.add(body);

    if (Math.random() < 0.35) {
      const pack = new THREE.Mesh(this.backpackGeo, pantsMat);
      pack.position.set(0, 0.26, 0.15);
      torso.add(pack);
    }

    const head = new THREE.Mesh(this.headGeo, skinMat);
    head.position.y = 0.66;
    torso.add(head);

    const hair = new THREE.Mesh(new THREE.SphereGeometry(0.132, 10, 6, 0, Math.PI * 2, 0, Math.PI * 0.56), hairMat);
    hair.position.y = 0.68;
    torso.add(hair);

    // Articulated arms
    const lArm = new THREE.Group(); lArm.position.set(-0.22, 0.46, 0);
    lArm.add(new THREE.Mesh(this.armGeo, jacketMat));
    torso.add(lArm);
    const rArm = new THREE.Group(); rArm.position.set(0.22, 0.46, 0);
    rArm.add(new THREE.Mesh(this.armGeo, jacketMat));
    torso.add(rArm);

    // Articulated legs + knees + shoes
    const lLeg = new THREE.Group(); lLeg.position.set(-0.09, 0.76, 0);
    lLeg.add(new THREE.Mesh(this.upperLimbGeo, pantsMat));
    const lKnee = new THREE.Group(); lKnee.position.y = -0.34;
    lKnee.add(new THREE.Mesh(this.lowerLegGeo, pantsMat), new THREE.Mesh(this.shoeGeo, shoeMat));
    lLeg.add(lKnee);
    group.add(lLeg);

    const rLeg = new THREE.Group(); rLeg.position.set(0.09, 0.76, 0);
    rLeg.add(new THREE.Mesh(this.upperLimbGeo, pantsMat));
    const rKnee = new THREE.Group(); rKnee.position.y = -0.34;
    rKnee.add(new THREE.Mesh(this.lowerLegGeo, pantsMat), new THREE.Mesh(this.shoeGeo, shoeMat));
    rLeg.add(rKnee);
    group.add(rLeg);

    return { group, torso, lArm, rArm, lLeg, rLeg, lKnee, rKnee };
  }

  public update(
    dt: number,
    playerPos: THREE.Vector3,
    availableSidewalks: Array<{ path: SidewalkWalkPath; shiftX: number; shiftZ: number }>,
    crosswalks: Array<{ cw: CrosswalkInfo; shiftX: number; shiftZ: number }>,
    dynamicColliders: DynamicColliderSystem,
  ): void {
    this.spawnTimer += dt;
    if (this.spawnTimer >= 0.35 && this.peds.length < TARGET_PEDS && availableSidewalks.length > 0) {
      this.spawnTimer = 0;
      this.trySpawn(playerPos, availableSidewalks);
    }

    const bodies: DynamicPedestrianBody[] = [];

    for (let i = this.peds.length - 1; i >= 0; i--) {
      const p = this.peds[i];
      const distPlayer = Math.hypot(p.x - playerPos.x, p.z - playerPos.z);
      if (distPlayer > 175) {
        this.group.remove(p.group);
        this.peds.splice(i, 1);
        continue;
      }

      if (p.state === 'knocked') {
        p.stateTimer -= dt;
        p.x += p.knockVx * dt;
        p.z += p.knockVz * dt;
        p.knockVx *= Math.max(0, 1 - dt * 5.0);
        p.knockVz *= Math.max(0, 1 - dt * 5.0);
        // Realistic knockback tumble on ground -> stand back up after 3.5s
        const t = Math.max(0, Math.min(1, p.stateTimer / 3.5));
        p.group.rotation.x = Math.sin(t * Math.PI * 0.5) * 1.48;
        p.group.position.set(p.x, p.y + (t > 0.85 ? 0.25 * (t - 0.85) * 6 : 0.08), p.z);
        if (p.stateTimer <= 0) {
          p.group.rotation.x = 0;
          p.state = 'walk';
        }
        continue;
      }

      if (p.state === 'greet') {
        p.stateTimer -= dt;
        p.yaw = Math.atan2(-(playerPos.x - p.x), -(playerPos.z - p.z));
        p.lLeg.rotation.x = 0; p.rLeg.rotation.x = 0;
        p.lKnee.rotation.x = 0; p.rKnee.rotation.x = 0;
        p.rArm.rotation.x = -2.3 + Math.sin(performance.now() * 0.011) * 0.28;
        p.rArm.rotation.z = -0.25;
        p.lArm.rotation.x = 0;
        p.group.rotation.x = 0;
        p.group.rotation.y = p.yaw;
        p.group.position.set(p.x, p.y, p.z);
        if (p.stateTimer <= 0) {
          p.rArm.rotation.z = 0;
          p.state = 'walk';
        }
        continue;
      }

      // Near-miss dodge reaction
      if (distPlayer < 4.0 && p.state === 'walk') {
        p.state = 'dodge';
        p.stateTimer = 1.1;
      }

      let activeSpd = p.walkSpeed;
      if (p.state === 'dodge') {
        p.stateTimer -= dt;
        activeSpd = p.walkSpeed * 2.4;
        if (p.stateTimer <= 0) p.state = 'walk';
      }

      if (p.state === 'cross') {
        p.crossT += (activeSpd * dt) / Math.max(3.0, Math.hypot(p.crossEnd.x - p.crossStart.x, p.crossEnd.z - p.crossStart.z));
        p.x = p.crossStart.x + (p.crossEnd.x - p.crossStart.x) * p.crossT;
        p.z = p.crossStart.z + (p.crossEnd.z - p.crossStart.z) * p.crossT;
        p.y = p.crossStart.y + (p.crossEnd.y - p.crossStart.y) * p.crossT;
        p.yaw = Math.atan2(-(p.crossEnd.x - p.crossStart.x), -(p.crossEnd.z - p.crossStart.z));
        if (p.crossT >= 1.0) p.state = 'walk';
      } else {
        // Walk along real sidewalk path
        p.dist += activeSpd * dt * p.dir;
        if (p.dist >= p.totalLen) { p.dist = p.totalLen; p.dir = -1; }
        else if (p.dist <= 0) { p.dist = 0; p.dir = 1; }

        const pts = p.path.pts;
        let rem = p.dist;
        let idx = 0, t = 0;
        for (let k = 0; k < pts.length - 1; k++) {
          const sl = Math.hypot(pts[k + 1].x - pts[k].x, pts[k + 1].z - pts[k].z);
          if (rem <= sl || k === pts.length - 2) {
            idx = k;
            t = sl > 1e-4 ? Math.max(0, Math.min(1, rem / sl)) : 0;
            break;
          }
          rem -= sl;
        }
        const a = pts[idx], b = pts[idx + 1];
        const dx = b.x - a.x, dz = b.z - a.z;
        const sl = Math.hypot(dx, dz) || 1;
        const nx = (-dz / sl) * p.path.side * p.path.offsetFromCenter;
        const nz = (dx / sl) * p.path.side * p.path.offsetFromCenter;
        p.x = a.x + dx * t + nx + p.shiftX;
        p.z = a.z + dz * t + nz + p.shiftZ;
        p.y = a.y + (b.y - a.y) * t + 0.09;
        p.yaw = Math.atan2(-(dx * p.dir), -(dz * p.dir));

        // Occasionally cross street at nearby zebra crosswalk!
        if (Math.random() < 0.004 && crosswalks.length > 0) {
          for (const entry of crosswalks) {
            const cx = entry.cw.x + entry.shiftX;
            const cz = entry.cw.z + entry.shiftZ;
            if (Math.hypot(p.x - cx, p.z - cz) < 4.5) {
              const halfLen = entry.cw.length * 0.5;
              p.crossStart = { x: p.x, y: p.y, z: p.z };
              p.crossEnd = {
                x: cx + (cx - p.x > 0 ? 1 : -1) * entry.cw.dirX * halfLen,
                y: entry.cw.y,
                z: cz + (cz - p.z > 0 ? 1 : -1) * entry.cw.dirZ * halfLen,
              };
              p.crossT = 0;
              p.state = 'cross';
              break;
            }
          }
        }
      }

      // Smooth articulated walk cycle with knee bend, arm swing & subtle hip bob
      p.animPhase += dt * activeSpd * 4.4;
      const swing = Math.sin(p.animPhase) * (p.state === 'dodge' ? 0.8 : 0.48);
      p.lLeg.rotation.x = swing;
      p.rLeg.rotation.x = -swing;
      p.lKnee.rotation.x = Math.max(0, -Math.sin(p.animPhase)) * 0.6;
      p.rKnee.rotation.x = Math.max(0, Math.sin(p.animPhase)) * 0.6;
      p.lArm.rotation.x = -swing * 0.85;
      p.rArm.rotation.x = swing * 0.85;
      p.torso.position.y = 0.78 + Math.abs(Math.cos(p.animPhase)) * 0.035;
      p.torso.rotation.y = Math.sin(p.animPhase) * 0.07;

      p.group.rotation.x = 0;
      p.group.rotation.y = p.yaw;
      p.group.position.set(p.x, p.y, p.z);

      bodies.push({
        id: p.id,
        x: p.x,
        y: p.y,
        z: p.z,
        radius: 0.34,
        height: 1.75,
        onImpact: (dirX, dirZ, impactSpeed) => {
          p.state = 'knocked';
          p.stateTimer = 3.5;
          p.knockVx = dirX * Math.min(9.5, impactSpeed * 0.85);
          p.knockVz = dirZ * Math.min(9.5, impactSpeed * 0.85);
        },
      });
    }

    dynamicColliders.setDynamicPedestrians(bodies);
  }

  private trySpawn(
    playerPos: THREE.Vector3,
    availableSidewalks: Array<{ path: SidewalkWalkPath; shiftX: number; shiftZ: number }>,
  ): void {
    for (let attempt = 0; attempt < 8; attempt++) {
      const pick = availableSidewalks[Math.floor(Math.random() * availableSidewalks.length)];
      const pts = pick.path.pts;
      if (pts.length < 2) continue;
      let len = 0;
      for (let i = 1; i < pts.length; i++) len += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].z - pts[i - 1].z);
      if (len < 16) continue;

      const p0 = pts[Math.floor(Math.random() * pts.length)];
      const wx = p0.x + pick.shiftX, wz = p0.z + pick.shiftZ;
      const d = Math.hypot(wx - playerPos.x, wz - playerPos.z);
      if (d < 10 || d > 155) continue;

      if (this.peds.some((pe) => Math.hypot(pe.x - wx, pe.z - wz) < 3.5)) continue;

      const rig = this.buildHumanRig();
      this.group.add(rig.group);
      this.peds.push({
        id: this.nextId++,
        ...rig,
        path: pick.path,
        shiftX: pick.shiftX,
        shiftZ: pick.shiftZ,
        dist: Math.random() * len,
        totalLen: len,
        dir: Math.random() > 0.5 ? 1 : -1,
        walkSpeed: 1.25 + Math.random() * 0.65,
        animPhase: Math.random() * Math.PI * 2,
        state: 'walk',
        stateTimer: 0,
        x: wx,
        y: p0.y + 0.09,
        z: wz,
        yaw: 0,
        knockVx: 0,
        knockVz: 0,
        crossStart: { x: wx, y: p0.y, z: wz },
        crossEnd: { x: wx, y: p0.y, z: wz },
        crossT: 0,
      });
      return;
    }
  }

  public dispose(): void {
    this.clear();
    this.torsoGeo.dispose();
    this.headGeo.dispose();
    this.upperLimbGeo.dispose();
    this.lowerLegGeo.dispose();
    this.armGeo.dispose();
    this.shoeGeo.dispose();
    this.backpackGeo.dispose();
  }
}
