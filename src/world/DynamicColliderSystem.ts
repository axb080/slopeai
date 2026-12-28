import * as THREE from 'three';

export interface StaticCylinderCollider {
  id: string;
  x: number;
  z: number;
  minY: number;
  maxY: number;
  radius: number;
  kind: 'tree' | 'lamp' | 'sign' | 'pole';
}

export interface StaticOBBCollider {
  id: string;
  x: number;
  z: number;
  minY: number;
  maxY: number;
  halfW: number;
  halfL: number;
  yaw: number;
  massKg: number;
  kind: 'parkedCar' | 'bench' | 'prop';
}

export interface DynamicVehicleBody {
  id: number;
  x: number;
  y: number;
  z: number;
  vx: number;
  vz: number;
  yaw: number;
  halfW: number;
  halfL: number;
  massKg: number;
  isPolice?: boolean;
  onImpact?: (impX: number, impZ: number, relSpeed: number, hitOffsetX: number, hitOffsetZ: number) => void;
}

export interface DynamicPedestrianBody {
  id: number;
  x: number;
  y: number;
  z: number;
  radius: number;
  height: number;
  onImpact?: (dirX: number, dirZ: number, impactSpeed: number) => void;
}

export interface OBBCollisionResult {
  hit: boolean;
  id: string;
  pushX: number;
  pushZ: number;
  normalX: number;
  normalZ: number;
  relSpeed: number;
  kind: 'prop' | 'parkedCar' | 'traffic' | 'police' | 'pedestrian';
}

const CELL_SIZE = 12;

interface StaticGroup {
  cyls: StaticCylinderCollider[];
  obbs: StaticOBBCollider[];
  cells: string[];
}

function getOBBAxes(yaw: number): { rx: number; rz: number; fx: number; fz: number } {
  // Forward = (-sin(yaw), -cos(yaw)), Right = (cos(yaw), -sin(yaw))
  return {
    fx: -Math.sin(yaw),
    fz: -Math.cos(yaw),
    rx: Math.cos(yaw),
    rz: -Math.sin(yaw),
  };
}

/**
 * Exact 2D Separating Axis Theorem (SAT) test between two oriented bounding boxes.
 * Returns minimum translation vector (MTV) pointing from B toward A.
 */
export function testOBBvsOBB(
  ax: number, az: number, aHW: number, aHL: number, aYaw: number,
  bx: number, bz: number, bHW: number, bHL: number, bYaw: number,
): { hit: boolean; nx: number; nz: number; overlap: number } {
  const A = getOBBAxes(aYaw);
  const B = getOBBAxes(bYaw);
  const dx = ax - bx;
  const dz = az - bz;

  const axes: Array<[number, number]> = [
    [A.rx, A.rz],
    [A.fx, A.fz],
    [B.rx, B.rz],
    [B.fx, B.fz],
  ];

  let minOverlap = Infinity;
  let bestNx = 0;
  let bestNz = 0;

  for (let i = 0; i < 4; i++) {
    const ux = axes[i][0];
    const uz = axes[i][1];
    const dist = Math.abs(dx * ux + dz * uz);
    const projA = aHW * Math.abs(A.rx * ux + A.rz * uz) + aHL * Math.abs(A.fx * ux + A.fz * uz);
    const projB = bHW * Math.abs(B.rx * ux + B.rz * uz) + bHL * Math.abs(B.fx * ux + B.fz * uz);
    const overlap = projA + projB - dist;
    if (overlap <= 0) return { hit: false, nx: 0, nz: 0, overlap: 0 };
    if (overlap < minOverlap) {
      minOverlap = overlap;
      const sign = dx * ux + dz * uz >= 0 ? 1 : -1;
      bestNx = ux * sign;
      bestNz = uz * sign;
    }
  }
  return { hit: true, nx: bestNx, nz: bestNz, overlap: minOverlap };
}

/**
 * Exact Circle/Capsule vs OBB test. Returns MTV pushing circle away from OBB.
 */
export function testCircleVsOBB(
  cx: number, cz: number, cr: number,
  ox: number, oz: number, oHW: number, oHL: number, oYaw: number,
): { hit: boolean; nx: number; nz: number; overlap: number } {
  const O = getOBBAxes(oYaw);
  const dx = cx - ox;
  const dz = cz - oz;
  const localR = dx * O.rx + dz * O.rz;
  const localF = dx * O.fx + dz * O.fz;

  const clampedR = Math.max(-oHW, Math.min(oHW, localR));
  const clampedF = Math.max(-oHL, Math.min(oHL, localF));
  const diffR = localR - clampedR;
  const diffF = localF - clampedF;
  const distSq = diffR * diffR + diffF * diffF;

  if (distSq >= cr * cr) return { hit: false, nx: 0, nz: 0, overlap: 0 };

  if (distSq > 1e-6) {
    const dist = Math.sqrt(distSq);
    const lnx = diffR / dist;
    const lnz = diffF / dist;
    return {
      hit: true,
      nx: O.rx * lnx + O.fx * lnz,
      nz: O.rz * lnx + O.fz * lnz,
      overlap: cr - dist,
    };
  }
  // Center strictly inside OBB: push out closest face
  const penR = oHW - Math.abs(localR);
  const penF = oHL - Math.abs(localF);
  if (penR < penF) {
    const s = localR >= 0 ? 1 : -1;
    return { hit: true, nx: O.rx * s, nz: O.rz * s, overlap: penR + cr };
  }
  const s = localF >= 0 ? 1 : -1;
  return { hit: true, nx: O.fx * s, nz: O.fz * s, overlap: penF + cr };
}

/**
 * Unified Universal Spatial Hash Grid (12m cells) handling solid collisions between:
 * - Player Car <-> Static Urban Props (trees, poles, parked cars, benches)
 * - Player Car <-> Dynamic Traffic Vehicles (SAT OBB + conservation-of-momentum impulses!)
 * - Player Car <-> Animated Pedestrians (Capsule-vs-OBB knockback!)
 * - On-Foot Player <-> Everything
 */
export class DynamicColliderSystem {
  private staticGroups = new Map<string, StaticGroup>();
  private staticGrid = new Map<string, { cyls: StaticCylinderCollider[]; obbs: StaticOBBCollider[] }>();
  private dynamicVehicles: DynamicVehicleBody[] = [];
  private dynamicPeds: DynamicPedestrianBody[] = [];
  private shiftX = 0;
  private shiftZ = 0;

  private getStaticBucket(key: string, create: boolean) {
    let b = this.staticGrid.get(key);
    if (!b && create) {
      b = { cyls: [], obbs: [] };
      this.staticGrid.set(key, b);
    }
    return b;
  }

  public registerStaticGroup(
    groupId: string,
    cyls: StaticCylinderCollider[],
    obbs: StaticOBBCollider[],
  ): void {
    this.unregisterStaticGroup(groupId);
    if (cyls.length === 0 && obbs.length === 0) return;

    const cells = new Set<string>();
    const sx = this.shiftX;
    const sz = this.shiftZ;

    for (const c of cyls) {
      const k = `${Math.floor((c.x - sx) / CELL_SIZE)},${Math.floor((c.z - sz) / CELL_SIZE)}`;
      this.getStaticBucket(k, true)!.cyls.push(c);
      cells.add(k);
    }
    for (const o of obbs) {
      const r = Math.max(o.halfW, o.halfL) + 1.0;
      const minX = Math.floor((o.x - sx - r) / CELL_SIZE);
      const maxX = Math.floor((o.x - sx + r) / CELL_SIZE);
      const minZ = Math.floor((o.z - sz - r) / CELL_SIZE);
      const maxZ = Math.floor((o.z - sz + r) / CELL_SIZE);
      for (let cz = minZ; cz <= maxZ; cz++) {
        for (let cx = minX; cx <= maxX; cx++) {
          const k = `${cx},${cz}`;
          this.getStaticBucket(k, true)!.obbs.push(o);
          cells.add(k);
        }
      }
    }
    this.staticGroups.set(groupId, { cyls, obbs, cells: Array.from(cells) });
  }

  public unregisterStaticGroup(groupId: string): void {
    const g = this.staticGroups.get(groupId);
    if (!g) return;
    this.staticGroups.delete(groupId);
    const cylSet = new Set(g.cyls);
    const obbSet = new Set(g.obbs);
    for (const k of g.cells) {
      const b = this.staticGrid.get(k);
      if (!b) continue;
      if (cylSet.size > 0) b.cyls = b.cyls.filter((c) => !cylSet.has(c));
      if (obbSet.size > 0) b.obbs = b.obbs.filter((o) => !obbSet.has(o));
      if (b.cyls.length === 0 && b.obbs.length === 0) this.staticGrid.delete(k);
    }
  }

  public shiftOrigin(delta: THREE.Vector3): void {
    this.shiftX -= delta.x;
    this.shiftZ -= delta.z;
  }

  public setDynamicVehicles(vehicles: DynamicVehicleBody[]): void {
    this.dynamicVehicles = vehicles;
  }

  public appendDynamicVehicles(extra: DynamicVehicleBody[]): void {
    if (extra.length === 0) return;
    this.dynamicVehicles = this.dynamicVehicles.concat(extra);
  }

  public setDynamicPedestrians(peds: DynamicPedestrianBody[]): void {
    this.dynamicPeds = peds;
  }

  public clear(): void {
    this.staticGroups.clear();
    this.staticGrid.clear();
    this.dynamicVehicles = [];
    this.dynamicPeds = [];
    this.shiftX = 0;
    this.shiftZ = 0;
  }

  /**
   * Resolves all solid collisions for the player's vehicle OBB against static props,
   * parked cars, dynamic AI traffic (SAT + momentum impulse!), and pedestrians.
   */
  public resolveVehicleCollisions(
    pos: THREE.Vector3,
    vel: THREE.Vector3,
    yaw: number,
    halfW: number,
    halfL: number,
    massKg: number,
  ): OBBCollisionResult[] {
    const results: OBBCollisionResult[] = [];
    const qx = pos.x - this.shiftX;
    const qz = pos.z - this.shiftZ;
    const queryR = Math.max(halfW, halfL) + 3.2;

    // 1. Static props & parked cars in SpatialHashGrid
    const minCX = Math.floor((qx - queryR) / CELL_SIZE);
    const maxCX = Math.floor((qx + queryR) / CELL_SIZE);
    const minCZ = Math.floor((qz - queryR) / CELL_SIZE);
    const maxCZ = Math.floor((qz + queryR) / CELL_SIZE);

    const seenCyl = new Set<StaticCylinderCollider>();
    const seenOBB = new Set<StaticOBBCollider>();

    for (let cz = minCZ; cz <= maxCZ; cz++) {
      for (let cx = minCX; cx <= maxCX; cx++) {
        const bucket = this.staticGrid.get(`${cx},${cz}`);
        if (!bucket) continue;

        for (const c of bucket.cyls) {
          if (seenCyl.has(c)) continue;
          seenCyl.add(c);
          if (pos.y + 1.5 < c.minY || pos.y > c.maxY) continue;
          const res = testCircleVsOBB(c.x, c.z, c.radius, qx, qz, halfW, halfL, yaw);
          if (!res.hit) continue;

          // MTV points from vehicle toward cylinder; negate to push vehicle away
          const nx = -res.nx;
          const nz = -res.nz;
          const pen = res.overlap + 0.03;
          pos.x += nx * pen;
          pos.z += nz * pen;

          const vn = vel.x * nx + vel.z * nz;
          if (vn < 0) {
            const restitution = 0.25;
            vel.x -= (1 + restitution) * vn * nx;
            vel.z -= (1 + restitution) * vn * nz;
            results.push({ hit: true, id: c.id, pushX: nx * pen, pushZ: nz * pen, normalX: nx, normalZ: nz, relSpeed: Math.abs(vn), kind: 'prop' });
          }
        }

        for (const o of bucket.obbs) {
          if (seenOBB.has(o)) continue;
          seenOBB.add(o);
          if (pos.y + 1.5 < o.minY || pos.y > o.maxY) continue;
          const res = testOBBvsOBB(qx, qz, halfW, halfL, yaw, o.x, o.z, o.halfW, o.halfL, o.yaw);
          if (!res.hit) continue;

          const pen = res.overlap + 0.04;
          pos.x += res.nx * pen;
          pos.z += res.nz * pen;

          const vn = vel.x * res.nx + vel.z * res.nz;
          if (vn < 0) {
            const restitution = 0.28;
            vel.x -= (1 + restitution) * vn * res.nx;
            vel.z -= (1 + restitution) * vn * res.nz;
            results.push({
              hit: true,
              id: o.id,
              pushX: res.nx * pen,
              pushZ: res.nz * pen,
              normalX: res.nx,
              normalZ: res.nz,
              relSpeed: Math.abs(vn),
              kind: o.kind === 'parkedCar' ? 'parkedCar' : 'prop',
            });
          }
        }
      }
    }

    // 2. Dynamic AI Traffic Vehicles (SAT OBB-vs-OBB + conservation of momentum!)
    for (let i = 0; i < this.dynamicVehicles.length; i++) {
      const tv = this.dynamicVehicles[i];
      if (Math.abs(tv.x - pos.x) > 8.5 || Math.abs(tv.z - pos.z) > 8.5) continue;
      if (Math.abs(tv.y - pos.y) > 2.2) continue;

      const res = testOBBvsOBB(pos.x, pos.z, halfW, halfL, yaw, tv.x, tv.z, tv.halfW, tv.halfL, tv.yaw);
      if (!res.hit) continue;

      const invM1 = 1 / massKg;
      const invM2 = 1 / Math.max(400, tv.massKg);
      const invSum = invM1 + invM2;
      const sep1 = (invM1 / invSum) * (res.overlap + 0.05);
      const sep2 = (invM2 / invSum) * (res.overlap + 0.05);

      pos.x += res.nx * sep1;
      pos.z += res.nz * sep1;

      const relVx = vel.x - tv.vx;
      const relVz = vel.z - tv.vz;
      const vn = relVx * res.nx + relVz * res.nz;
      if (vn < 0) {
        const e = 0.34;
        const j = (-(1 + e) * vn) / invSum;
        vel.x += j * invM1 * res.nx;
        vel.z += j * invM1 * res.nz;
        const imp2X = -j * invM2 * res.nx - res.nx * sep2 * 0.5;
        const imp2Z = -j * invM2 * res.nz - res.nz * sep2 * 0.5;
        const hitOffsetX = pos.x - tv.x;
        const hitOffsetZ = pos.z - tv.z;
        tv.onImpact?.(imp2X, imp2Z, Math.abs(vn), hitOffsetX, hitOffsetZ);
        results.push({
          hit: true,
          id: `${tv.isPolice ? 'police' : 'traffic'}_${tv.id}`,
          pushX: res.nx * sep1,
          pushZ: res.nz * sep1,
          normalX: res.nx,
          normalZ: res.nz,
          relSpeed: Math.abs(vn),
          kind: tv.isPolice ? 'police' : 'traffic',
        });
      }
    }

    // 3. Dynamic Pedestrians (Capsule vs OBB knockback!)
    for (let i = 0; i < this.dynamicPeds.length; i++) {
      const p = this.dynamicPeds[i];
      if (Math.abs(p.x - pos.x) > 4.2 || Math.abs(p.z - pos.z) > 4.2) continue;
      if (Math.abs(p.y - pos.y) > 2.2) continue;

      const res = testCircleVsOBB(p.x, p.z, p.radius, pos.x, pos.z, halfW, halfL, yaw);
      if (!res.hit) continue;

      const spd = Math.hypot(vel.x, vel.z);
      p.onImpact?.(res.nx, res.nz, Math.max(3.5, spd));
      vel.multiplyScalar(0.92);
      results.push({
        hit: true,
        id: `ped_${p.id}`,
        pushX: 0,
        pushZ: 0,
        normalX: -res.nx,
        normalZ: -res.nz,
        relSpeed: spd,
        kind: 'pedestrian',
      });
    }

    return results;
  }

  /**
   * Solid collision for the on-foot player against trees, poles, parked cars, traffic, and pedestrians.
   */
  public resolveCircleCollision(
    pos: THREE.Vector3,
    vel: THREE.Vector3,
    radius: number,
  ): boolean {
    let hitAny = false;
    const qx = pos.x - this.shiftX;
    const qz = pos.z - this.shiftZ;
    const minCX = Math.floor((qx - radius - 2) / CELL_SIZE);
    const maxCX = Math.floor((qx + radius + 2) / CELL_SIZE);
    const minCZ = Math.floor((qz - radius - 2) / CELL_SIZE);
    const maxCZ = Math.floor((qz + radius + 2) / CELL_SIZE);

    for (let cz = minCZ; cz <= maxCZ; cz++) {
      for (let cx = minCX; cx <= maxCX; cx++) {
        const b = this.staticGrid.get(`${cx},${cz}`);
        if (!b) continue;
        for (const c of b.cyls) {
          if (pos.y + 1.6 < c.minY || pos.y > c.maxY) continue;
          const dx = qx - c.x, dz = qz - c.z;
          const d = Math.hypot(dx, dz);
          const minD = radius + c.radius;
          if (d < minD && d > 1e-4) {
            const nx = dx / d, nz = dz / d;
            pos.x += nx * (minD - d);
            pos.z += nz * (minD - d);
            const vn = vel.x * nx + vel.z * nz;
            if (vn < 0) { vel.x -= nx * vn; vel.z -= nz * vn; }
            hitAny = true;
          }
        }
        for (const o of b.obbs) {
          if (pos.y + 1.6 < o.minY || pos.y > o.maxY) continue;
          const res = testCircleVsOBB(qx, qz, radius, o.x, o.z, o.halfW, o.halfL, o.yaw);
          if (res.hit) {
            pos.x += res.nx * res.overlap;
            pos.z += res.nz * res.overlap;
            const vn = vel.x * res.nx + vel.z * res.nz;
            if (vn < 0) { vel.x -= res.nx * vn; vel.z -= res.nz * vn; }
            hitAny = true;
          }
        }
      }
    }

    for (const tv of this.dynamicVehicles) {
      if (Math.abs(tv.x - pos.x) > 6 || Math.abs(tv.z - pos.z) > 6) continue;
      const res = testCircleVsOBB(pos.x, pos.z, radius, tv.x, tv.z, tv.halfW, tv.halfL, tv.yaw);
      if (res.hit) {
        pos.x += res.nx * res.overlap;
        pos.z += res.nz * res.overlap;
        const vn = vel.x * res.nx + vel.z * res.nz;
        if (vn < 0) { vel.x -= res.nx * vn; vel.z -= res.nz * vn; }
        hitAny = true;
      }
    }

    for (const p of this.dynamicPeds) {
      if (Math.abs(p.x - pos.x) > 2 || Math.abs(p.z - pos.z) > 2) continue;
      const dx = pos.x - p.x, dz = pos.z - p.z;
      const d = Math.hypot(dx, dz);
      const minD = radius + p.radius;
      if (d < minD && d > 1e-4) {
        const nx = dx / d, nz = dz / d;
        pos.x += nx * (minD - d) * 0.5;
        pos.z += nz * (minD - d) * 0.5;
        hitAny = true;
      }
    }

    return hitAny;
  }
}
