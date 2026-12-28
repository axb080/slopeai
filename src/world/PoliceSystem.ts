import * as THREE from 'three';
import type { CollisionSystem } from './CollisionSystem';
import type { DynamicColliderSystem, DynamicVehicleBody } from './DynamicColliderSystem';
import type { TrafficRoadSegment } from './RoadJunctionBuilder';

export type PoliceStatus = 'CLEAR' | 'PURSUIT' | 'SEARCHING' | 'STOPPED' | 'BUSTED';

export interface PoliceSnapshot {
  enabled: boolean;
  level: number;
  heat: number;
  status: PoliceStatus;
  escapeSeconds: number;
  bustProgress: number;
  unitCount: number;
  message: string | null;
}

interface PatrolUnit {
  id: number;
  group: THREE.Group;
  redLight: THREE.MeshStandardMaterial;
  blueLight: THREE.MeshStandardMaterial;
  wheels: THREE.Mesh[];
  x: number;
  y: number;
  z: number;
  vx: number;
  vz: number;
  yaw: number;
  speed: number;
  wheelSpin: number;
  stuckTimer: number;
}

const wantedLevelFromHeat = (h: number) =>
  h >= 24 ? 5 : h >= 16 ? 4 : h >= 10 ? 3 : h >= 6 ? 2 : h >= 3 ? 1 : 0;

function makePoliceBodyGeo(): THREE.BufferGeometry {
  const hw = 0.92;
  const hl = 2.28;
  const stations = [
    { z: -hl, hw: hw * 0.78, yb: 0.26, yt: 0.64, rhw: hw * 0.68 },
    { z: -hl + 0.52, hw: hw * 0.96, yb: 0.24, yt: 0.86, rhw: hw * 0.86 },
    { z: -0.88, hw, yb: 0.24, yt: 0.94, rhw: hw * 0.88 },
    { z: -0.22, hw, yb: 0.24, yt: 1.48, rhw: hw * 0.74 },
    { z: 0.72, hw, yb: 0.24, yt: 1.46, rhw: hw * 0.72 },
    { z: 1.38, hw: hw * 0.96, yb: 0.26, yt: 0.98, rhw: hw * 0.84 },
    { z: hl - 0.1, hw: hw * 0.9, yb: 0.28, yt: 0.88, rhw: hw * 0.78 },
    { z: hl, hw: hw * 0.74, yb: 0.34, yt: 0.66, rhw: hw * 0.62 },
  ];
  const rings = stations.map((s) => {
    const midY = (s.yb + s.yt) * 0.56;
    return [
      [0, s.yb, s.z],
      [s.hw, s.yb + 0.05, s.z],
      [s.hw * 1.02, midY, s.z],
      [s.rhw, s.yt, s.z],
      [0, s.yt + 0.04, s.z],
      [-s.rhw, s.yt, s.z],
      [-s.hw * 1.02, midY, s.z],
      [-s.hw, s.yb + 0.05, s.z],
    ];
  });
  const rl = rings[0].length;
  const pos: number[] = [];
  const idx: number[] = [];
  for (let si = 0; si < rings.length; si++) {
    for (let ri = 0; ri < rl; ri++) pos.push(...rings[si][ri]);
  }
  for (let si = 0; si < rings.length - 1; si++) {
    for (let ri = 0; ri < rl; ri++) {
      const nr = (ri + 1) % rl;
      const a = si * rl + ri, b = si * rl + nr, c = (si + 1) * rl + nr, d = (si + 1) * rl + ri;
      idx.push(a, b, c, a, c, d);
    }
  }
  const addCap = (ri: number, flip: boolean) => {
    const ci = pos.length / 3;
    pos.push(0, (stations[ri].yb + stations[ri].yt) * 0.5, stations[ri].z);
    const base = ri * rl;
    for (let k = 0; k < rl; k++) {
      const nk = (k + 1) % rl;
      if (flip) idx.push(ci, base + k, base + nk);
      else idx.push(ci, base + nk, base + k);
    }
  };
  addCap(0, false);
  addCap(rings.length - 1, true);
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

/**
 * Romanian POLIȚIA Pursuit & Wanted Level System (inspired by worldhood/src/police.js):
 * - 0–5 stars earned from reckless speeding (>115 km/h), hard crashes, pedestrian hits, snapped signs, or hitting patrol cars.
 * - Authentic white/navy/neon-yellow Romanian patrol sedans with alternating flashing red/blue roof lightbars.
 * - Smooth escape countdown when out of sight, arrest progress when boxed in at low speed, full reset on R or teleport.
 */
export class PoliceSystem {
  public readonly group = new THREE.Group();
  public enabled = true;

  private units: PatrolUnit[] = [];
  private bodyGeo: THREE.BufferGeometry;
  private wheelGeo: THREE.BufferGeometry;
  private glassGeo: THREE.BufferGeometry;
  private whiteMat = new THREE.MeshPhysicalMaterial({ color: 0xf4f6f9, metalness: 0.4, roughness: 0.25, clearcoat: 1.0 });
  private navyMat = new THREE.MeshStandardMaterial({ color: 0x0f2547, roughness: 0.35, metalness: 0.35 });
  private neonMat = new THREE.MeshStandardMaterial({ color: 0xd9f99d, emissive: 0xa3e635, emissiveIntensity: 0.25, roughness: 0.35 });
  private glassMat = new THREE.MeshPhysicalMaterial({ color: 0x0d1a26, roughness: 0.08, metalness: 0.5, clearcoat: 1.0 });
  private tireMat = new THREE.MeshStandardMaterial({ color: 0x16181c, roughness: 0.92 });
  private rimMat = new THREE.MeshStandardMaterial({ color: 0xd0d8e0, roughness: 0.24, metalness: 0.85 });

  private simTime = 0;
  private heat = 0;
  private busted = false;
  private escapeTimer = 0;
  private bustTimer = 0;
  private recklessTimer = 0;
  private recklessCooldown = 0;
  private dispatchCooldown = 0;
  private signSnapsRecent = 0;
  private contacts = new Map<string, number>();
  private message: string | null = null;
  private messageTimer = 0;
  private nextId = 1;
  private seen = false;

  constructor() {
    this.bodyGeo = makePoliceBodyGeo();
    this.wheelGeo = new THREE.CylinderGeometry(0.32, 0.32, 0.22, 16).rotateZ(Math.PI / 2);
    this.glassGeo = new THREE.BoxGeometry(1.56, 0.4, 2.02);
  }

  public get level(): number {
    return this.enabled ? wantedLevelFromHeat(this.heat) : 0;
  }

  public get isBusted(): boolean {
    return this.busted;
  }

  public get sirenIntensity(): number {
    if (!this.enabled || this.level === 0 || this.units.length === 0 || this.busted) return 0;
    return 1;
  }

  public setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    if (!enabled) this.reset();
  }

  public reset(): void {
    for (const u of this.units) this.group.remove(u.group);
    this.units.length = 0;
    this.heat = 0;
    this.busted = false;
    this.escapeTimer = 0;
    this.bustTimer = 0;
    this.recklessTimer = 0;
    this.recklessCooldown = 0;
    this.dispatchCooldown = 0;
    this.signSnapsRecent = 0;
    this.contacts.clear();
    this.message = null;
    this.messageTimer = 0;
    this.seen = false;
  }

  public reportIncident(
    kind: 'traffic' | 'police' | 'pedestrian' | 'sign' | 'reckless',
    id: string,
    impactSpeedMs: number,
  ): void {
    if (!this.enabled || this.busted) return;
    if (kind === 'traffic' && impactSpeedMs < 4.5) return;
    if (kind === 'police' && impactSpeedMs < 3.0) return;

    const key = `${kind}:${id}`;
    const last = this.contacts.get(key) ?? -999;
    if (this.simTime - last < 3.0) return;
    this.contacts.set(key, this.simTime);

    let add = 0;
    let msg = '';
    if (kind === 'reckless') { add = 3; msg = 'Viteză excesivă — Poliția a fost alertată!'; }
    else if (kind === 'traffic') { add = impactSpeedMs >= 14 ? 7 : 6; msg = 'Accident rutier — Echipaj POLIȚIA în urmărire!'; }
    else if (kind === 'police') { add = 8; msg = 'Ai lovit mașina de Poliție!'; }
    else if (kind === 'pedestrian') { add = 8; msg = 'Pieton accidentat — Alertă Poliție!'; }
    else if (kind === 'sign') {
      this.signSnapsRecent++;
      if (this.signSnapsRecent >= 2) { add = 3; msg = 'Distrugere indicatoare — Poliția vine!'; this.signSnapsRecent = 0; }
    }
    if (add <= 0) return;

    this.heat = Math.min(30, this.heat + add);
    this.escapeTimer = 0;
    this.message = msg;
    this.messageTimer = 4.0;
  }

  private createPatrolUnit(x: number, y: number, z: number, yaw: number): PatrolUnit {
    const g = new THREE.Group();
    const body = new THREE.Mesh(this.bodyGeo, this.whiteMat);
    body.receiveShadow = true;
    g.add(body);

    const hoodBand = new THREE.Mesh(new THREE.BoxGeometry(1.78, 0.08, 1.15), this.navyMat);
    hoodBand.position.set(0, 0.87, -1.4);
    hoodBand.rotation.x = 0.09;
    g.add(hoodBand);

    for (const sx of [-1, 1]) {
      const stripe = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.22, 3.6), this.navyMat);
      stripe.position.set(sx * 0.92, 0.64, 0.0);
      g.add(stripe);
      const neon = new THREE.Mesh(new THREE.BoxGeometry(0.065, 0.09, 3.4), this.neonMat);
      neon.position.set(sx * 0.925, 0.48, 0.0);
      g.add(neon);
    }

    const glass = new THREE.Mesh(this.glassGeo, this.glassMat);
    glass.position.set(0, 1.18, 0.08);
    g.add(glass);

    // Flashing red/blue roof lightbar
    const bar = new THREE.Mesh(new THREE.BoxGeometry(1.06, 0.08, 0.24), this.navyMat);
    bar.position.set(0, 1.54, 0.08);
    g.add(bar);
    const redLight = new THREE.MeshStandardMaterial({ color: 0xef4444, emissive: 0xff1111, emissiveIntensity: 3.5 });
    const blueLight = new THREE.MeshStandardMaterial({ color: 0x3b82f6, emissive: 0x1177ff, emissiveIntensity: 3.5 });
    const rMesh = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.14, 0.22), redLight);
    rMesh.position.set(-0.28, 1.6, 0.08);
    g.add(rMesh);
    const bMesh = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.14, 0.22), blueLight);
    bMesh.position.set(0.28, 1.6, 0.08);
    g.add(bMesh);

    const wheels: THREE.Mesh[] = [];
    for (const [wx, wz] of [[-0.86, -1.32], [0.86, -1.32], [-0.86, 1.32], [0.86, 1.32]]) {
      const w = new THREE.Mesh(this.wheelGeo, this.tireMat);
      w.position.set(wx, 0.32, wz);
      w.add(new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.18, 0.24, 10).rotateZ(Math.PI / 2), this.rimMat));
      g.add(w);
      wheels.push(w);
    }

    g.position.set(x, y, z);
    g.rotation.y = yaw;
    this.group.add(g);

    return {
      id: this.nextId++,
      group: g,
      redLight,
      blueLight,
      wheels,
      x, y, z,
      vx: 0, vz: 0,
      yaw,
      speed: 8,
      wheelSpin: 0,
      stuckTimer: 0,
    };
  }

  public shiftOrigin(delta: THREE.Vector3): void {
    for (const u of this.units) {
      u.x -= delta.x;
      u.z -= delta.z;
      u.group.position.sub(delta);
    }
  }

  public update(
    dt: number,
    playerPos: THREE.Vector3,
    playerSpeedMs: number,
    inVehicle: boolean,
    roadSegs: Array<{ seg: TrafficRoadSegment; shiftX: number; shiftZ: number }>,
    collision: CollisionSystem,
    dynamicColliders: DynamicColliderSystem,
  ): void {
    this.simTime += dt;
    if (this.messageTimer > 0) {
      this.messageTimer -= dt;
      if (this.messageTimer <= 0) this.message = null;
    }

    if (!this.enabled) return;

    // Reckless speed check (>115 km/h for 2.5s)
    this.recklessCooldown = Math.max(0, this.recklessCooldown - dt);
    if (inVehicle && Math.abs(playerSpeedMs) * 3.6 > 115 && !this.busted) {
      this.recklessTimer += dt;
      if (this.recklessTimer >= 2.5 && this.recklessCooldown <= 0) {
        this.recklessTimer = 0;
        this.recklessCooldown = 8.0;
        this.reportIncident('reckless', 'speeding', Math.abs(playerSpeedMs));
      }
    } else {
      this.recklessTimer = Math.max(0, this.recklessTimer - dt * 1.5);
    }

    const lvl = this.level;
    if (lvl === 0 || this.busted) {
      // Push empty patrol vehicles list if cleared
      return;
    }

    const targetUnits = Math.min(4, Math.max(1, lvl));
    this.dispatchCooldown -= dt;
    if (this.units.length < targetUnits && this.dispatchCooldown <= 0 && roadSegs.length > 0) {
      this.dispatchCooldown = 2.6;
      for (let attempt = 0; attempt < 10; attempt++) {
        const pick = roadSegs[Math.floor(Math.random() * roadSegs.length)];
        const p = pick.seg.pts[Math.floor(pick.seg.pts.length * 0.5)];
        const sx = p.x + pick.shiftX;
        const sz = p.z + pick.shiftZ;
        const d = Math.hypot(sx - playerPos.x, sz - playerPos.z);
        if (d >= 58 && d <= 145) {
          this.units.push(this.createPatrolUnit(sx, p.y + 0.19, sz, Math.atan2(-(playerPos.x - sx), -(playerPos.z - sz))));
          break;
        }
      }
    }

    const flash = Math.floor(this.simTime * 8) % 2 === 0;
    const bodies: DynamicVehicleBody[] = [];
    let anyClose = false;
    this.seen = false;

    for (let i = this.units.length - 1; i >= 0; i--) {
      const u = this.units[i];
      u.redLight.emissiveIntensity = flash ? 5.2 : 0.2;
      u.blueLight.emissiveIntensity = flash ? 0.2 : 5.2;

      const dx = playerPos.x - u.x;
      const dz = playerPos.z - u.z;
      const dist = Math.hypot(dx, dz);
      if (dist > 320) {
        this.group.remove(u.group);
        this.units.splice(i, 1);
        continue;
      }

      if (dist < 135) this.seen = true;
      if (dist < 9.5) anyClose = true;

      // Steer smoothly toward the player Fiat Punto while respecting solid buildings
      const desiredYaw = Math.atan2(-dx, -dz);
      let diff = desiredYaw - u.yaw;
      while (diff > Math.PI) diff -= Math.PI * 2;
      while (diff < -Math.PI) diff += Math.PI * 2;
      u.yaw += THREE.MathUtils.clamp(diff, -2.2 * dt, 2.2 * dt);

      const targetSpd = dist < 8.5 ? 0 : Math.min(26 + lvl * 2.5, Math.max(8, dist * 0.9));
      u.speed += (targetSpd - u.speed) * Math.min(1, dt * 3.8);

      const fx = -Math.sin(u.yaw);
      const fz = -Math.cos(u.yaw);
      const nx = u.x + fx * u.speed * dt;
      const nz = u.z + fz * u.speed * dt;

      const wallHit = collision.resolveFootprintCollision(nx, u.y, nz, 1.0, { x: fx * u.speed, z: fz * u.speed } as THREE.Vector3);
      if (wallHit.hit) {
        u.x = nx + wallHit.pushX;
        u.z = nz + wallHit.pushZ;
        u.yaw += 0.55 * dt;
        u.speed *= 0.65;
      } else {
        u.x = nx;
        u.z = nz;
      }

      const gHit = collision.raycastGround(u.x, u.y + 8, u.z, 20, true);
      if (gHit) u.y = gHit.point.y + 0.08;

      u.vx = fx * u.speed;
      u.vz = fz * u.speed;
      u.wheelSpin -= (u.speed / 0.32) * dt;
      for (const w of u.wheels) w.rotation.x = u.wheelSpin;

      u.group.position.set(u.x, u.y, u.z);
      u.group.rotation.y = u.yaw;

      bodies.push({
        id: 10000 + u.id,
        x: u.x, y: u.y, z: u.z,
        vx: u.vx, vz: u.vz,
        yaw: u.yaw,
        halfW: 0.92, halfL: 2.28,
        massKg: 1480,
        isPolice: true,
        onImpact: (ix, iz) => {
          u.x += ix * 0.08;
          u.z += iz * 0.08;
          u.speed *= 0.4;
        },
      });
    }

    // Merge patrol cars into dynamicColliders alongside AI traffic!
    if (bodies.length > 0) {
      dynamicColliders.appendDynamicVehicles(bodies);
    }

    // Arrest / Escape progression
    if (anyClose && Math.abs(playerSpeedMs) < 2.5) {
      this.bustTimer += dt;
      if (this.bustTimer >= 3.0) {
        this.busted = true;
        this.message = 'ARESTAT! Apasă R pentru a continua.';
        this.messageTimer = 999;
      }
    } else {
      this.bustTimer = Math.max(0, this.bustTimer - dt * 1.5);
    }

    if (!this.seen) {
      this.escapeTimer += dt;
      const needed = 12 + lvl * 2.5;
      if (this.escapeTimer >= needed) {
        this.reset();
        this.message = 'Ai scăpat de Poliție!';
        this.messageTimer = 3.5;
      }
    } else {
      this.escapeTimer = 0;
    }
  }

  public getSnapshot(): PoliceSnapshot {
    const lvl = this.level;
    const needed = 12 + lvl * 2.5;
    let status: PoliceStatus = 'CLEAR';
    if (this.busted) status = 'BUSTED';
    else if (lvl > 0) {
      if (this.bustTimer > 0.2) status = 'STOPPED';
      else if (!this.seen && this.escapeTimer > 1.0) status = 'SEARCHING';
      else status = 'PURSUIT';
    }
    return {
      enabled: this.enabled,
      level: lvl,
      heat: this.heat,
      status,
      escapeSeconds: Math.max(0, Math.ceil(needed - this.escapeTimer)),
      bustProgress: Math.min(1, this.bustTimer / 3.0),
      unitCount: this.units.length,
      message: this.message,
    };
  }

  public dispose(): void {
    this.reset();
    this.bodyGeo.dispose();
    this.wheelGeo.dispose();
    this.glassGeo.dispose();
    this.whiteMat.dispose();
    this.navyMat.dispose();
    this.neonMat.dispose();
    this.glassMat.dispose();
    this.tireMat.dispose();
    this.rimMat.dispose();
  }
}
