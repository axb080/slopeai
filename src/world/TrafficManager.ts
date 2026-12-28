import * as THREE from 'three';
import type { DynamicColliderSystem, DynamicVehicleBody } from './DynamicColliderSystem';
import type { CrosswalkInfo, TrafficRoadSegment } from './RoadJunctionBuilder';
import type { CollisionSystem } from './CollisionSystem';
import type { WaterSystem } from './WaterSystem';

export type TrafficArchetype = 'sedan' | 'hatchback' | 'suv' | 'van' | 'taxi' | 'bus';

export interface KnockedState {
  vx: number;
  vz: number;
  spin: number;
  at: number;
  rest: number | null;
  pushedAt: number;
}

export interface TrafficCrashEvent {
  agentId: number;
  x: number;
  y: number;
  z: number;
  yaw: number;
  width: number;
  length: number;
  beltY: number;
  height: number;
  colorHex: number;
  getPose: () => { x: number; y: number; z: number; yaw: number; knocked: KnockedState | null; alive: boolean };
}

interface TrafficSpec {
  length: number;
  width: number;
  height: number;
  massKg: number;
  wheelR: number;
  wheelBase: number;
  colors: number[];
}

const SPECS: Record<TrafficArchetype, TrafficSpec> = {
  sedan: { length: 4.5, width: 1.8, height: 1.48, massKg: 1350, wheelR: 0.32, wheelBase: 2.65, colors: [0xcbd2da, 0xf2f4f7, 0x263850, 0x7b2c32, 0x5c636c] },
  hatchback: { length: 4.02, width: 1.74, height: 1.46, massKg: 1180, wheelR: 0.31, wheelBase: 2.52, colors: [0xc43636, 0x2c64a8, 0x4b525c, 0xecf0f4, 0x3b6e52] },
  suv: { length: 4.46, width: 1.88, height: 1.68, massKg: 1750, wheelR: 0.37, wheelBase: 2.7, colors: [0x8b6a48, 0x1e2228, 0xebeff3, 0x3b586e] },
  van: { length: 5.2, width: 1.98, height: 2.24, massKg: 2350, wheelR: 0.36, wheelBase: 3.25, colors: [0xf0f2f5, 0xe4e9ee, 0x355f96] },
  taxi: { length: 4.48, width: 1.8, height: 1.48, massKg: 1350, wheelR: 0.32, wheelBase: 2.64, colors: [0xf4c42a] },
  bus: { length: 10.6, width: 2.48, height: 2.95, massKg: 9500, wheelR: 0.48, wheelBase: 5.6, colors: [0x2c68b2] },
};

interface TrafficAgent {
  id: number;
  kind: TrafficArchetype;
  spec: TrafficSpec;
  colorHex: number;
  alive: boolean;
  group: THREE.Group;
  wheels: THREE.Mesh[];
  brakeMat: THREE.MeshStandardMaterial;
  hazardMat: THREE.MeshStandardMaterial;
  headlightMat: THREE.MeshStandardMaterial;
  seg: TrafficRoadSegment;
  shiftX: number;
  shiftZ: number;
  dist: number;
  totalLen: number;
  dir: 1 | -1;
  speed: number;
  targetSpeed: number;
  x: number;
  y: number;
  z: number;
  vx: number;
  vz: number;
  yaw: number;
  hazardTimer: number;
  blockedTimer: number;
  hornCooldown: number;
  wheelSpin: number;
  knocked: KnockedState | null;
  damage: number;
}

function buildLoftedBody(stations: Array<{ z: number; hw: number; yb: number; yt: number; rhw: number }>): THREE.BufferGeometry {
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

const TARGET_ACTIVE_COUNT = 16;

export class TrafficManager {
  public readonly group = new THREE.Group();
  private agents: TrafficAgent[] = [];
  private bodyGeoCache = new Map<TrafficArchetype, THREE.BufferGeometry>();
  private wheelGeoCache = new Map<TrafficArchetype, THREE.BufferGeometry>();
  private glassMat = new THREE.MeshPhysicalMaterial({ color: 0x0e1a28, roughness: 0.08, metalness: 0.45, clearcoat: 1.0 });
  private tireMat = new THREE.MeshStandardMaterial({ color: 0x16181c, roughness: 0.92 });
  private rimMat = new THREE.MeshStandardMaterial({ color: 0xd0d8e0, roughness: 0.25, metalness: 0.85 });
  private trimMat = new THREE.MeshStandardMaterial({ color: 0x1a1e24, roughness: 0.7 });
  private taxiSignMat = new THREE.MeshStandardMaterial({ color: 0xfff3b0, emissive: 0xffd166, emissiveIntensity: 0.6 });
  private busAccentMat = new THREE.MeshStandardMaterial({ color: 0xeef2f6, roughness: 0.3, metalness: 0.2 });

  private nextId = 1;
  private isDark = false;
  private spawnTimer = 0;
  private isBucharest = false;
  private simTime = 0;
  public onHardCrash?: (ev: TrafficCrashEvent) => void;

  public get activeCount(): number {
    return this.agents.length;
  }

  public setCityContext(lat: number, lon: number): void {
    this.isBucharest = lat > 44.3 && lat < 44.56 && lon > 25.95 && lon < 26.25;
  }

  public setNightMode(isDark: boolean): void {
    this.isDark = isDark;
    this.taxiSignMat.emissiveIntensity = isDark ? 2.8 : 0.6;
    for (const ag of this.agents) {
      ag.headlightMat.emissiveIntensity = isDark ? 2.6 : 0.22;
    }
  }

  private getBodyGeo(kind: TrafficArchetype): THREE.BufferGeometry {
    let g = this.bodyGeoCache.get(kind);
    if (g) return g;
    const s = SPECS[kind];
    const hw = s.width * 0.5;
    const hl = s.length * 0.5;

    if (kind === 'van') {
      g = buildLoftedBody([
        { z: -hl, hw: hw * 0.82, yb: 0.32, yt: 0.92, rhw: hw * 0.74 },
        { z: -hl + 0.45, hw: hw * 0.96, yb: 0.28, yt: 1.18, rhw: hw * 0.86 },
        { z: -hl + 1.05, hw, yb: 0.28, yt: s.height, rhw: hw * 0.9 },
        { z: hl - 0.15, hw, yb: 0.28, yt: s.height, rhw: hw * 0.9 },
        { z: hl, hw: hw * 0.94, yb: 0.34, yt: s.height * 0.94, rhw: hw * 0.85 },
      ]);
    } else if (kind === 'bus') {
      g = buildLoftedBody([
        { z: -hl, hw: hw * 0.92, yb: 0.36, yt: s.height * 0.94, rhw: hw * 0.86 },
        { z: -hl + 0.4, hw, yb: 0.32, yt: s.height, rhw: hw * 0.92 },
        { z: hl - 0.4, hw, yb: 0.32, yt: s.height, rhw: hw * 0.92 },
        { z: hl, hw: hw * 0.92, yb: 0.36, yt: s.height * 0.95, rhw: hw * 0.86 },
      ]);
    } else if (kind === 'suv') {
      g = buildLoftedBody([
        { z: -hl, hw: hw * 0.82, yb: 0.34, yt: 0.78, rhw: hw * 0.74 },
        { z: -hl + 0.55, hw, yb: 0.3, yt: 1.0, rhw: hw * 0.9 },
        { z: -hl + 1.25, hw, yb: 0.3, yt: 1.08, rhw: hw * 0.9 },
        { z: -0.35, hw, yb: 0.3, yt: s.height, rhw: hw * 0.78 },
        { z: hl - 0.65, hw, yb: 0.3, yt: s.height * 0.96, rhw: hw * 0.76 },
        { z: hl - 0.12, hw: hw * 0.92, yb: 0.34, yt: 1.02, rhw: hw * 0.82 },
        { z: hl, hw: hw * 0.78, yb: 0.38, yt: 0.8, rhw: hw * 0.68 },
      ]);
    } else if (kind === 'hatchback') {
      g = buildLoftedBody([
        { z: -hl, hw: hw * 0.78, yb: 0.25, yt: 0.62, rhw: hw * 0.66 },
        { z: -hl + 0.48, hw: hw * 0.96, yb: 0.23, yt: 0.82, rhw: hw * 0.85 },
        { z: -0.78, hw, yb: 0.22, yt: 0.92, rhw: hw * 0.86 },
        { z: -0.18, hw, yb: 0.22, yt: s.height, rhw: hw * 0.74 },
        { z: hl - 0.75, hw, yb: 0.24, yt: s.height * 0.97, rhw: hw * 0.72 },
        { z: hl - 0.15, hw: hw * 0.9, yb: 0.28, yt: 0.84, rhw: hw * 0.78 },
        { z: hl, hw: hw * 0.72, yb: 0.34, yt: 0.64, rhw: hw * 0.6 },
      ]);
    } else {
      // Romanian compact sedan / Bucharest taxi
      g = buildLoftedBody([
        { z: -hl, hw: hw * 0.78, yb: 0.26, yt: 0.64, rhw: hw * 0.68 },
        { z: -hl + 0.52, hw: hw * 0.96, yb: 0.24, yt: 0.86, rhw: hw * 0.86 },
        { z: -0.88, hw, yb: 0.24, yt: 0.94, rhw: hw * 0.88 },
        { z: -0.22, hw, yb: 0.24, yt: s.height, rhw: hw * 0.74 },
        { z: 0.72, hw, yb: 0.24, yt: s.height * 0.98, rhw: hw * 0.72 },
        { z: 1.38, hw: hw * 0.96, yb: 0.26, yt: 0.98, rhw: hw * 0.84 },
        { z: hl - 0.1, hw: hw * 0.9, yb: 0.28, yt: 0.88, rhw: hw * 0.78 },
        { z: hl, hw: hw * 0.74, yb: 0.34, yt: 0.66, rhw: hw * 0.62 },
      ]);
    }
    this.bodyGeoCache.set(kind, g);
    return g;
  }

  private getWheelGeo(kind: TrafficArchetype): THREE.BufferGeometry {
    let g = this.wheelGeoCache.get(kind);
    if (!g) {
      g = new THREE.CylinderGeometry(SPECS[kind].wheelR, SPECS[kind].wheelR, 0.22, 16).rotateZ(Math.PI / 2);
      this.wheelGeoCache.set(kind, g);
    }
    return g;
  }

  private createAgentMesh(kind: TrafficArchetype, colorHex: number): {
    group: THREE.Group;
    wheels: THREE.Mesh[];
    brakeMat: THREE.MeshStandardMaterial;
    hazardMat: THREE.MeshStandardMaterial;
    headlightMat: THREE.MeshStandardMaterial;
  } {
    const s = SPECS[kind];
    const g = new THREE.Group();
    const paintMat = new THREE.MeshPhysicalMaterial({
      color: colorHex,
      metalness: 0.56,
      roughness: 0.25,
      clearcoat: 1.0,
      clearcoatRoughness: 0.08,
      envMapIntensity: 1.25,
    });
    const body = new THREE.Mesh(this.getBodyGeo(kind), paintMat);
    body.castShadow = false;
    body.receiveShadow = true;
    g.add(body);

    const hl = s.length * 0.5;
    const hw = s.width * 0.5;

    // Sculpted sloped lofted greenhouse window band (flush outside curved body tumblehome, below roof!)
    let glassStations: Array<{ z: number; hw: number; yb: number; yt: number; rhw: number }>;
    if (kind === 'van') {
      glassStations = [
        { z: -hl + 0.48, hw: hw * 0.94, yb: 1.16, yt: 1.28, rhw: hw * 0.86 },
        { z: -hl + 1.04, hw: hw * 1.01, yb: 1.18, yt: s.height - 0.16, rhw: hw * 0.92 },
        { z: -hl + 2.15, hw: hw * 1.01, yb: 1.18, yt: s.height - 0.16, rhw: hw * 0.92 },
      ];
    } else if (kind === 'bus') {
      glassStations = [
        { z: -hl + 0.08, hw: hw * 1.01, yb: 1.28, yt: s.height - 0.28, rhw: hw * 0.94 },
        { z: hl - 0.08, hw: hw * 1.01, yb: 1.28, yt: s.height - 0.28, rhw: hw * 0.94 },
      ];
    } else if (kind === 'suv') {
      glassStations = [
        { z: -hl + 1.2, hw: hw * 0.97, yb: 1.02, yt: 1.1, rhw: hw * 0.89 },
        { z: -0.35, hw: hw * 1.0, yb: 1.03, yt: s.height - 0.1, rhw: hw * 0.83 },
        { z: hl - 0.65, hw: hw * 1.0, yb: 1.04, yt: s.height - 0.14, rhw: hw * 0.81 },
        { z: hl - 0.16, hw: hw * 0.91, yb: 1.02, yt: 1.12, rhw: hw * 0.82 },
      ];
    } else if (kind === 'hatchback') {
      glassStations = [
        { z: -0.78, hw: hw * 0.96, yb: 0.89, yt: 0.96, rhw: hw * 0.87 },
        { z: -0.18, hw: hw * 1.0, yb: 0.92, yt: s.height - 0.08, rhw: hw * 0.8 },
        { z: hl - 0.75, hw: hw * 0.99, yb: 0.93, yt: s.height - 0.11, rhw: hw * 0.78 },
        { z: hl - 0.2, hw: hw * 0.89, yb: 0.89, yt: 0.97, rhw: hw * 0.79 },
      ];
    } else {
      // Romanian compact sedan / Bucharest taxi
      glassStations = [
        { z: -0.88, hw: hw * 0.97, yb: 0.91, yt: 0.98, rhw: hw * 0.89 },
        { z: -0.22, hw: hw * 1.0, yb: 0.95, yt: s.height - 0.09, rhw: hw * 0.8 },
        { z: 0.72, hw: hw * 0.99, yb: 0.95, yt: s.height - 0.11, rhw: hw * 0.78 },
        { z: 1.32, hw: hw * 0.94, yb: 0.93, yt: 1.0, rhw: hw * 0.84 },
      ];
    }
    const winBand = new THREE.Mesh(buildLoftedBody(glassStations), this.glassMat);
    g.add(winBand);

    // Side mirrors
    if (kind !== 'bus') {
      for (const sx of [-1, 1]) {
        const mir = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.08, 0.11), paintMat);
        mir.position.set(sx * (hw + 0.05), kind === 'van' ? 1.24 : 0.94, kind === 'van' ? -hl + 1.05 : -0.68);
        g.add(mir);
      }
    }

    // Subtle bus lower cream livery stripe
    if (kind === 'bus') {
      const stripe = new THREE.Mesh(new THREE.BoxGeometry(s.width * 1.01, 0.42, s.length * 0.94), this.busAccentMat);
      stripe.position.set(0, 0.92, 0);
      g.add(stripe);
    }

    // Glowing roof TAXI sign for Bucharest yellow taxis!
    if (kind === 'taxi') {
      const sign = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.14, 0.18), this.taxiSignMat);
      sign.position.set(0, s.height + 0.1, -0.05);
      g.add(sign);
    }

    // Front grille
    const grille = new THREE.Mesh(new THREE.BoxGeometry(s.width * 0.52, 0.22, 0.06), this.trimMat);
    grille.position.set(0, kind === 'bus' ? 0.78 : 0.48, -hl - 0.01);
    g.add(grille);

    // Headlights
    const headlightMat = new THREE.MeshStandardMaterial({
      color: 0xf4f6f8,
      emissive: 0xfff0c4,
      emissiveIntensity: this.isDark ? 2.6 : 0.22,
    });
    for (const sx of [-1, 1]) {
      const h = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.14, 0.06), headlightMat);
      h.position.set(sx * hw * 0.68, kind === 'bus' ? 0.85 : 0.62, -hl - 0.01);
      g.add(h);
    }

    // Brake lights + amber hazard lights
    const brakeMat = new THREE.MeshStandardMaterial({
      color: 0xb91c1c,
      emissive: 0xff1e24,
      emissiveIntensity: this.isDark ? 1.1 : 0.28,
    });
    const hazardMat = new THREE.MeshStandardMaterial({
      color: 0xf59e0b,
      emissive: 0xffaa00,
      emissiveIntensity: 0.0,
    });
    for (const sx of [-1, 1]) {
      const b = new THREE.Mesh(new THREE.BoxGeometry(0.34, 0.15, 0.06), brakeMat);
      b.position.set(sx * hw * 0.68, kind === 'bus' ? 1.1 : 0.72, hl + 0.01);
      g.add(b);
      const hz = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.12, 0.06), hazardMat);
      hz.position.set(sx * hw * 0.85, kind === 'bus' ? 1.1 : 0.72, hl + 0.015);
      g.add(hz);
    }

    // 4 rotating wheels with alloy hubs
    const wheels: THREE.Mesh[] = [];
    const wGeo = this.getWheelGeo(kind);
    const rimGeo = new THREE.CylinderGeometry(s.wheelR * 0.56, s.wheelR * 0.56, 0.24, 10).rotateZ(Math.PI / 2);
    const wbHalf = s.wheelBase * 0.5;
    for (const [wx, wz] of [[-hw * 0.92, -wbHalf], [hw * 0.92, -wbHalf], [-hw * 0.92, wbHalf], [hw * 0.92, wbHalf]]) {
      const w = new THREE.Mesh(wGeo, this.tireMat);
      w.position.set(wx, s.wheelR, wz);
      w.add(new THREE.Mesh(rimGeo, this.rimMat));
      g.add(w);
      wheels.push(w);
    }

    return { group: g, wheels, brakeMat, hazardMat, headlightMat };
  }

  private pickArchetype(major: boolean): TrafficArchetype {
    const r = Math.random();
    if (this.isBucharest) {
      if (major && r < 0.09) return 'bus';
      if (r < 0.28) return 'taxi';
      if (r < 0.5) return 'sedan';
      if (r < 0.72) return 'hatchback';
      if (r < 0.88) return 'suv';
      return 'van';
    }
    if (r < 0.34) return 'sedan';
    if (r < 0.62) return 'hatchback';
    if (r < 0.8) return 'suv';
    if (r < 0.92) return 'van';
    return 'taxi';
  }

  public shiftOrigin(delta: THREE.Vector3): void {
    for (const ag of this.agents) {
      ag.shiftX -= delta.x;
      ag.shiftZ -= delta.z;
      ag.x -= delta.x;
      ag.z -= delta.z;
      ag.group.position.sub(delta);
    }
  }

  public clear(): void {
    for (const ag of this.agents) {
      ag.alive = false;
      this.group.remove(ag.group);
    }
    this.agents.length = 0;
  }

  public update(
    dt: number,
    playerPos: THREE.Vector3,
    playerYaw: number,
    playerSpeedMs: number,
    availableSegs: Array<{ seg: TrafficRoadSegment; shiftX: number; shiftZ: number }>,
    crosswalks: Array<{ cw: CrosswalkInfo; shiftX: number; shiftZ: number }>,
    pedCrossingPositions: Array<{ x: number; z: number }>,
    dynamicColliders: DynamicColliderSystem,
    onTrafficHorn?: () => void,
    collision?: CollisionSystem,
    water?: WaterSystem,
  ): void {
    this.simTime += dt;
    this.spawnTimer += dt;
    if (this.spawnTimer >= 0.45 && this.agents.length < TARGET_ACTIVE_COUNT && availableSegs.length > 0) {
      this.spawnTimer = 0;
      this.trySpawn(playerPos, availableSegs);
    }

    const blinkOn = Math.floor(performance.now() / 360) % 2 === 0;
    const bodies: DynamicVehicleBody[] = [];

    for (let i = this.agents.length - 1; i >= 0; i--) {
      const ag = this.agents[i];

      // Off-rail sliding / spinning crash physics (inspired by worldhood/src/crash-physics.js)!
      if (ag.knocked) {
        const k = ag.knocked;
        const distPlayerK = Math.hypot(ag.x - playerPos.x, ag.z - playerPos.z);
        if (distPlayerK > 315 || (k.rest !== null && this.simTime - k.rest > 28 && distPlayerK > 65)) {
          ag.alive = false;
          this.group.remove(ag.group);
          this.agents.splice(i, 1);
          continue;
        }

        const spd = Math.hypot(k.vx, k.vz);
        const pushed = this.simTime - k.pushedAt < 0.16;
        if (k.rest === null) {
          if (spd < 0.18 && !pushed) {
            k.vx = 0;
            k.vz = 0;
            k.spin = 0;
            k.rest = this.simTime;
            ag.speed = 0;
          } else {
            if (!pushed) {
              const decay = Math.max(0, spd - 6.5 * dt) / Math.max(spd, 1e-4);
              k.vx *= decay;
              k.vz *= decay;
            }
            k.spin = Math.sign(k.spin) * Math.max(0, Math.abs(k.spin) - 2.5 * dt);
            const nx = ag.x + k.vx * dt;
            const nz = ag.z + k.vz * dt;
            const nyaw = ag.yaw + k.spin * dt;
            const blockedBuilding = collision ? collision.resolveFootprintCollision(nx, ag.y, nz, ag.spec.width * 0.52, { x: k.vx, z: k.vz } as THREE.Vector3).hit : false;
            const blockedWater = water ? water.getWaterInfoAt(nx, ag.y, nz).inWater : false;
            if (blockedBuilding || blockedWater) {
              k.vx *= -0.2;
              k.vz *= -0.2;
              k.spin *= 0.35;
            } else {
              // Chain-shunt into neighboring AI traffic cars!
              for (let j = 0; j < this.agents.length; j++) {
                if (i === j) continue;
                const o = this.agents[j];
                const d = Math.hypot(nx - o.x, nz - o.z);
                if (d < ag.spec.length * 0.65 && d > 0.1) {
                  const ux = (o.x - nx) / d, uz = (o.z - nz) / d;
                  const clos = k.vx * ux + k.vz * uz;
                  if (clos > 0.4) {
                    const share = clos * 0.55;
                    o.knocked = {
                      vx: o.vx + ux * share,
                      vz: o.vz + uz * share,
                      spin: (Math.random() - 0.5) * 0.9,
                      at: this.simTime,
                      rest: null,
                      pushedAt: -Infinity,
                    };
                    o.hazardTimer = 25;
                    k.vx -= ux * share;
                    k.vz -= uz * share;
                    k.spin *= 0.5;
                    break;
                  }
                }
              }
              ag.x = nx;
              ag.z = nz;
              ag.yaw = nyaw;
            }
            ag.speed = Math.hypot(k.vx, k.vz);
            ag.vx = k.vx;
            ag.vz = k.vz;
          }
        }
        ag.hazardTimer = Math.max(0, ag.hazardTimer - dt);
        ag.hazardMat.emissiveIntensity = blinkOn ? 3.2 : 0.0;
        ag.brakeMat.emissiveIntensity = 3.2;
        ag.group.position.set(ag.x, ag.y, ag.z);
        ag.group.rotation.y = ag.yaw;

        bodies.push({
          id: ag.id, x: ag.x, y: ag.y, z: ag.z, vx: ag.vx, vz: ag.vz, yaw: ag.yaw,
          halfW: ag.spec.width * 0.5, halfL: ag.spec.length * 0.5, massKg: ag.spec.massKg,
          onImpact: (ix, iz, relSpd, hx, hz) => this.applyAgentImpact(ag, ix, iz, relSpd, hx, hz),
        });
        continue;
      }

      // Sample spline position & tangent
      const pts = ag.seg.pts;
      let rem = ag.dist;
      let idx = 0;
      let t = 0;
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
      const fx = (dx / sl) * ag.dir;
      const fz = (dz / sl) * ag.dir;
      const rx = -fz;
      const rz = fx;
      // Romanian right-hand lane offset
      const laneOff = ag.seg.oneway ? 0 : Math.min(2.6, Math.max(1.5, ag.seg.width * 0.24));

      const roadX = a.x + dx * t + rx * laneOff + ag.shiftX;
      const roadZ = a.z + dz * t + rz * laneOff + ag.shiftZ;
      const roadY = a.y + (b.y - a.y) * t + 0.19;

      // Despawn cleanly when far away
      const distPlayer = Math.hypot(roadX - playerPos.x, roadZ - playerPos.z);
      if (distPlayer > 315) {
        ag.alive = false;
        this.group.remove(ag.group);
        this.agents.splice(i, 1);
        continue;
      }

      // Forward look-ahead sensor (22m) for player, other cars & crossing pedestrians!
      let shouldStop = false;
      let targetSpd = ag.targetSpeed;

      // Player blocking lane
      const px = playerPos.x - ag.x;
      const pz = playerPos.z - ag.z;
      const fwdDist = px * fx + pz * fz;
      const latDist = Math.abs(px * rx + pz * rz);
      if (fwdDist > 0 && fwdDist < 22 && latDist < (ag.spec.width * 0.5 + 1.4)) {
        if (fwdDist < 9.5) {
          shouldStop = true;
          targetSpd = 0;
        } else {
          targetSpd = Math.min(targetSpd, Math.max(0, playerSpeedMs));
        }
      }

      // Other traffic cars ahead in same lane
      for (let j = 0; j < this.agents.length; j++) {
        if (i === j) continue;
        const o = this.agents[j];
        const ox = o.x - ag.x, oz = o.z - ag.z;
        const odF = ox * fx + oz * fz;
        const odL = Math.abs(ox * rx + oz * rz);
        if (odF > 0 && odF < 18 && odL < 2.2) {
          if (odF < ag.spec.length * 0.8 + o.spec.length * 0.5 + 2.0) {
            shouldStop = true;
            targetSpd = 0;
          } else {
            targetSpd = Math.min(targetSpd, o.speed);
          }
        }
      }

      // Yield to crossing pedestrians near crosswalks!
      if (pedCrossingPositions.length > 0 && crosswalks.length > 0) {
        for (const pc of pedCrossingPositions) {
          const pdx = pc.x - ag.x, pdz = pc.z - ag.z;
          const pf = pdx * fx + pdz * fz;
          const pl = Math.abs(pdx * rx + pdz * rz);
          if (pf > 1.0 && pf < 14 && pl < ag.seg.width * 0.65) {
            shouldStop = true;
            targetSpd = 0;
            break;
          }
        }
      }

      // Honk briefly if player blocks lane for > 3s
      ag.hornCooldown = Math.max(0, ag.hornCooldown - dt);
      if (shouldStop && fwdDist > 0 && fwdDist < 12) {
        ag.blockedTimer += dt;
        if (ag.blockedTimer > 3.0 && ag.hornCooldown <= 0) {
          ag.blockedTimer = 0;
          ag.hornCooldown = 5.0;
          onTrafficHorn?.();
        }
      } else {
        ag.blockedTimer = 0;
      }

      const prevSpd = ag.speed;
      const rate = targetSpd < ag.speed ? 6.8 : 2.6;
      ag.speed += (targetSpd - ag.speed) * Math.min(1, dt * rate);
      if (shouldStop && ag.speed < 0.25) ag.speed = 0;

      ag.dist += ag.speed * dt * ag.dir;
      if (ag.dist >= ag.totalLen) {
        if (ag.seg.oneway) ag.dist = 0;
        else { ag.dist = ag.totalLen; ag.dir = -1; }
      } else if (ag.dist <= 0) {
        if (ag.seg.oneway) ag.dist = ag.totalLen;
        else { ag.dist = 0; ag.dir = 1; }
      }

      ag.x = roadX;
      ag.z = roadZ;
      ag.y = roadY;
      ag.vx = fx * ag.speed;
      ag.vz = fz * ag.speed;
      ag.yaw = Math.atan2(-fx, -fz);

      const braking = ag.speed < prevSpd - 0.1 || ag.speed < 0.15;
      ag.brakeMat.emissiveIntensity = braking ? 3.6 : this.isDark ? 1.1 : 0.28;
      ag.hazardMat.emissiveIntensity = 0.0;

      ag.wheelSpin -= (ag.speed / ag.spec.wheelR) * dt;
      for (const w of ag.wheels) w.rotation.x = ag.wheelSpin;

      ag.group.position.set(ag.x, ag.y, ag.z);
      ag.group.rotation.y = ag.yaw;

      bodies.push({
        id: ag.id, x: ag.x, y: ag.y, z: ag.z, vx: ag.vx, vz: ag.vz, yaw: ag.yaw,
        halfW: ag.spec.width * 0.5, halfL: ag.spec.length * 0.5, massKg: ag.spec.massKg,
        onImpact: (ix, iz, relSpd, hx, hz) => this.applyAgentImpact(ag, ix, iz, relSpd, hx, hz),
      });
    }

    void playerYaw;
    dynamicColliders.setDynamicVehicles(bodies);
  }

  private applyAgentImpact(
    ag: TrafficAgent,
    impX: number,
    impZ: number,
    relSpeed: number,
    hitOffsetX: number,
    hitOffsetZ: number,
  ): void {
    const push = relSpeed < 2.2;
    const lever = hitOffsetX * impZ - hitOffsetZ * impX;
    const spin = Math.max(-3.0, Math.min(3.0, -lever * (push ? 0.09 : 0.28)));
    if (!ag.knocked) {
      ag.knocked = {
        vx: ag.vx + impX,
        vz: ag.vz + impZ,
        spin,
        at: this.simTime,
        rest: null,
        pushedAt: push ? this.simTime : -Infinity,
      };
    } else {
      ag.knocked.vx += impX;
      ag.knocked.vz += impZ;
      ag.knocked.spin = Math.max(-3.0, Math.min(3.0, ag.knocked.spin + spin));
      ag.knocked.rest = null;
      if (push) ag.knocked.pushedAt = this.simTime;
    }
    ag.hazardTimer = 25;
    if (!push && relSpeed > 3.2 && ag.kind !== 'bus') {
      ag.damage = Math.min(1, ag.damage + relSpeed / 25);
      this.onHardCrash?.({
        agentId: ag.id,
        x: ag.x,
        y: ag.y,
        z: ag.z,
        yaw: ag.yaw,
        width: ag.spec.width,
        length: ag.spec.length,
        beltY: 0.92,
        height: ag.spec.height,
        colorHex: ag.colorHex,
        getPose: () => ({ x: ag.x, y: ag.y, z: ag.z, yaw: ag.yaw, knocked: ag.knocked, alive: ag.alive }),
      });
    }
  }

  private trySpawn(
    playerPos: THREE.Vector3,
    availableSegs: Array<{ seg: TrafficRoadSegment; shiftX: number; shiftZ: number }>,
  ): void {
    for (let attempt = 0; attempt < 8; attempt++) {
      const pick = availableSegs[Math.floor(Math.random() * availableSegs.length)];
      const pts = pick.seg.pts;
      if (pts.length < 2) continue;
      let len = 0;
      for (let i = 1; i < pts.length; i++) len += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].z - pts[i - 1].z);
      if (len < 30) continue;

      const p0 = pts[Math.floor(pts.length * 0.5)];
      const wx = p0.x + pick.shiftX, wz = p0.z + pick.shiftZ;
      const dist = Math.hypot(wx - playerPos.x, wz - playerPos.z);
      if (dist < 42 || dist > 260) continue;

      // Avoid stacking right on top of existing car
      if (this.agents.some((a) => Math.hypot(a.x - wx, a.z - wz) < 16)) continue;

      const kind = this.pickArchetype(pick.seg.major);
      const spec = SPECS[kind];
      const color = spec.colors[Math.floor(Math.random() * spec.colors.length)];
      const mesh = this.createAgentMesh(kind, color);
      const dir: 1 | -1 = pick.seg.oneway ? 1 : Math.random() > 0.5 ? 1 : -1;
      const startDist = Math.random() * len;

      this.group.add(mesh.group);
      this.agents.push({
        id: this.nextId++,
        kind,
        spec,
        colorHex: color,
        alive: true,
        ...mesh,
        seg: pick.seg,
        shiftX: pick.shiftX,
        shiftZ: pick.shiftZ,
        dist: startDist,
        totalLen: len,
        dir,
        speed: 6,
        targetSpeed: (pick.seg.speedLimitKmh * (0.72 + Math.random() * 0.24)) / 3.6,
        x: wx,
        y: p0.y + 0.19,
        z: wz,
        vx: 0,
        vz: 0,
        yaw: 0,
        hazardTimer: 0,
        blockedTimer: 0,
        hornCooldown: 0,
        wheelSpin: 0,
        knocked: null,
        damage: 0,
      });
      return;
    }
  }

  public dispose(): void {
    this.clear();
    for (const g of this.bodyGeoCache.values()) g.dispose();
    for (const g of this.wheelGeoCache.values()) g.dispose();
    this.bodyGeoCache.clear();
    this.wheelGeoCache.clear();
    this.glassMat.dispose();
    this.tireMat.dispose();
    this.rimMat.dispose();
    this.trimMat.dispose();
    this.taxiSignMat.dispose();
    this.busAccentMat.dispose();
  }
}
