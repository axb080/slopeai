import * as THREE from 'three';
import {
  acceleratedRaycast,
  computeBoundsTree,
  disposeBoundsTree,
} from 'three-mesh-bvh';

let bvhPatched = false;

export function patchThreeMeshBVH(): void {
  if (bvhPatched) return;
  bvhPatched = true;
  THREE.BufferGeometry.prototype.computeBoundsTree = computeBoundsTree;
  THREE.BufferGeometry.prototype.disposeBoundsTree = disposeBoundsTree;
  THREE.Mesh.prototype.raycast = acceleratedRaycast;
}

export interface GroundHit {
  point: THREE.Vector3;
  normal: THREE.Vector3;
  distance: number;
  mesh: THREE.Mesh;
}

export interface WallSlideResult {
  pushOut: THREE.Vector3;
  hitWall: boolean;
  wallNormal: THREE.Vector3;
}

export interface SolidPolygon {
  pts: Array<[number, number]>;
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  minY: number;
  maxY: number;
}

export interface SolidSegment {
  ax: number;
  az: number;
  bx: number;
  bz: number;
  minY: number;
  maxY: number;
  halfThick: number;
}

export interface FootprintHit {
  pushX: number;
  pushZ: number;
  hit: boolean;
}

interface FootprintGroup {
  id: string;
  polys: SolidPolygon[];
  segs: SolidSegment[];
  cells: string[];
}

interface GridBucket {
  polys: SolidPolygon[];
  segs: SolidSegment[];
}

interface TrackedMesh {
  mesh: THREE.Mesh;
  worldCenter: THREE.Vector3;
  worldRadius: number;
  hasBVH: boolean;
  lastSphereUpdateFrame: number;
}

const BUBBLE_RADIUS = 180;
const BUBBLE_HYSTERESIS = 215;
const MAX_BVH_BUILDS_PER_FRAME = 4;
const GRID_CELL_SIZE = 32;

function pointInPolygon(px: number, pz: number, pts: Array<[number, number]>): boolean {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const xi = pts[i][0];
    const zi = pts[i][1];
    const xj = pts[j][0];
    const zj = pts[j][1];
    const intersect =
      (zi > pz) !== (zj > pz) && px < ((xj - xi) * (pz - zi)) / (zj - zi + 1e-12) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

function closestPointOnSegment2D(
  px: number,
  pz: number,
  ax: number,
  az: number,
  bx: number,
  bz: number,
): [number, number, number] {
  const abx = bx - ax;
  const abz = bz - az;
  const lenSq = abx * abx + abz * abz;
  if (lenSq < 1e-9) {
    return [ax, az, Math.hypot(px - ax, pz - az)];
  }
  let t = ((px - ax) * abx + (pz - az) * abz) / lenSq;
  if (t < 0) t = 0;
  else if (t > 1) t = 1;
  const cx = ax + abx * t;
  const cz = az + abz * t;
  return [cx, cz, Math.hypot(px - cx, pz - cz)];
}

export class CollisionSystem {
  private meshes = new Map<THREE.Mesh, TrackedMesh>();
  private activeBubble: THREE.Mesh[] = [];
  private raycaster = new THREE.Raycaster();
  private tempVec = new THREE.Vector3();
  private tempOrigin = new THREE.Vector3();
  private tempDir = new THREE.Vector3();
  private tempNormal = new THREE.Vector3();
  private tempNormalMatrix = new THREE.Matrix3();
  private frameCounter = 0;

  private footprintGroups = new Map<string, FootprintGroup>();
  private grid = new Map<string, GridBucket>();
  private gridShiftX = 0;
  private gridShiftZ = 0;

  constructor() {
    patchThreeMeshBVH();
    this.raycaster.firstHitOnly = true;
  }

  get totalTrackedMeshes(): number {
    return this.meshes.size;
  }

  get activeBubbleCount(): number {
    return this.activeBubble.length;
  }

  private getBucket(cx: number, cz: number, create: boolean): GridBucket | undefined {
    const key = `${cx},${cz}`;
    let bucket = this.grid.get(key);
    if (!bucket && create) {
      bucket = { polys: [], segs: [] };
      this.grid.set(key, bucket);
    }
    return bucket;
  }

  registerFootprints(groupId: string, polys: SolidPolygon[], segs: SolidSegment[]): void {
    this.unregisterFootprints(groupId);
    if (polys.length === 0 && segs.length === 0) return;

    const touchedCells = new Set<string>();
    const sx = this.gridShiftX;
    const sz = this.gridShiftZ;

    for (const poly of polys) {
      const cMinX = Math.floor((poly.minX - sx) / GRID_CELL_SIZE);
      const cMaxX = Math.floor((poly.maxX - sx) / GRID_CELL_SIZE);
      const cMinZ = Math.floor((poly.minZ - sz) / GRID_CELL_SIZE);
      const cMaxZ = Math.floor((poly.maxZ - sz) / GRID_CELL_SIZE);
      for (let cz = cMinZ; cz <= cMaxZ; cz++) {
        for (let cx = cMinX; cx <= cMaxX; cx++) {
          const b = this.getBucket(cx, cz, true)!;
          b.polys.push(poly);
          touchedCells.add(`${cx},${cz}`);
        }
      }
    }

    for (const seg of segs) {
      const cMinX = Math.floor((Math.min(seg.ax, seg.bx) - seg.halfThick - sx) / GRID_CELL_SIZE);
      const cMaxX = Math.floor((Math.max(seg.ax, seg.bx) + seg.halfThick - sx) / GRID_CELL_SIZE);
      const cMinZ = Math.floor((Math.min(seg.az, seg.bz) - seg.halfThick - sz) / GRID_CELL_SIZE);
      const cMaxZ = Math.floor((Math.max(seg.az, seg.bz) + seg.halfThick - sz) / GRID_CELL_SIZE);
      for (let cz = cMinZ; cz <= cMaxZ; cz++) {
        for (let cx = cMinX; cx <= cMaxX; cx++) {
          const b = this.getBucket(cx, cz, true)!;
          b.segs.push(seg);
          touchedCells.add(`${cx},${cz}`);
        }
      }
    }

    this.footprintGroups.set(groupId, {
      id: groupId,
      polys,
      segs,
      cells: Array.from(touchedCells),
    });
  }

  unregisterFootprints(groupId: string): void {
    const group = this.footprintGroups.get(groupId);
    if (!group) return;
    this.footprintGroups.delete(groupId);

    const polySet = new Set(group.polys);
    const segSet = new Set(group.segs);

    for (const key of group.cells) {
      const bucket = this.grid.get(key);
      if (!bucket) continue;
      if (polySet.size > 0) bucket.polys = bucket.polys.filter((p) => !polySet.has(p));
      if (segSet.size > 0) bucket.segs = bucket.segs.filter((s) => !segSet.has(s));
      if (bucket.polys.length === 0 && bucket.segs.length === 0) this.grid.delete(key);
    }
  }

  shiftOrigin(delta: THREE.Vector3): void {
    this.gridShiftX -= delta.x;
    this.gridShiftZ -= delta.z;
    this.invalidateBounds();
  }

  resolveFootprintCollision(
    worldX: number,
    worldY: number,
    worldZ: number,
    radius: number,
    velocity: THREE.Vector3,
  ): FootprintHit {
    let pushX = 0;
    let pushZ = 0;
    let hit = false;

    if (this.grid.size === 0) return { pushX, pushZ, hit };

    const qx = worldX - this.gridShiftX;
    const qz = worldZ - this.gridShiftZ;
    const pad = radius + 0.5;

    const cMinX = Math.floor((qx - pad) / GRID_CELL_SIZE);
    const cMaxX = Math.floor((qx + pad) / GRID_CELL_SIZE);
    const cMinZ = Math.floor((qz - pad) / GRID_CELL_SIZE);
    const cMaxZ = Math.floor((qz + pad) / GRID_CELL_SIZE);

    const testedPolys = new Set<SolidPolygon>();
    const testedSegs = new Set<SolidSegment>();

    for (let cz = cMinZ; cz <= cMaxZ; cz++) {
      for (let cx = cMinX; cx <= cMaxX; cx++) {
        const bucket = this.grid.get(`${cx},${cz}`);
        if (!bucket) continue;

        for (const poly of bucket.polys) {
          if (testedPolys.has(poly)) continue;
          testedPolys.add(poly);

          if (worldY + 1.4 < poly.minY || worldY > poly.maxY) continue;
          if (
            qx + radius < poly.minX ||
            qx - radius > poly.maxX ||
            qz + radius < poly.minZ ||
            qz - radius > poly.maxZ
          ) {
            continue;
          }

          const pts = poly.pts;
          if (pts.length < 3) continue;

          let bestDist = Infinity;
          let bestCx = 0;
          let bestCz = 0;
          for (let i = 0; i < pts.length; i++) {
            const a = pts[i];
            const b = pts[(i + 1) % pts.length];
            const [cxPt, czPt, d] = closestPointOnSegment2D(qx, qz, a[0], a[1], b[0], b[1]);
            if (d < bestDist) {
              bestDist = d;
              bestCx = cxPt;
              bestCz = czPt;
            }
          }

          const inside = pointInPolygon(qx, qz, pts);
          if (!inside && bestDist >= radius) continue;

          let nx = qx - bestCx;
          let nz = qz - bestCz;
          const len = Math.hypot(nx, nz);
          if (len > 1e-6) {
            nx /= len;
            nz /= len;
          } else {
            nx = 1;
            nz = 0;
          }
          if (inside) {
            nx = -nx;
            nz = -nz;
          }

          const pen = (inside ? bestDist + radius : radius - bestDist) + 0.05;
          pushX += nx * pen;
          pushZ += nz * pen;
          hit = true;

          const vDotN = velocity.x * nx + velocity.z * nz;
          if (vDotN < 0) {
            velocity.x -= nx * vDotN * 1.04;
            velocity.z -= nz * vDotN * 1.04;
          }
        }

        for (const seg of bucket.segs) {
          if (testedSegs.has(seg)) continue;
          testedSegs.add(seg);

          if (worldY + 1.2 < seg.minY || worldY - 0.5 > seg.maxY) continue;
          const effR = radius + seg.halfThick;
          const [cxPt, czPt, d] = closestPointOnSegment2D(qx, qz, seg.ax, seg.az, seg.bx, seg.bz);
          if (d >= effR) continue;

          let nx = qx - cxPt;
          let nz = qz - czPt;
          const len = Math.hypot(nx, nz);
          if (len > 1e-6) {
            nx /= len;
            nz /= len;
          } else {
            continue;
          }

          const pen = effR - d + 0.05;
          pushX += nx * pen;
          pushZ += nz * pen;
          hit = true;

          const vDotN = velocity.x * nx + velocity.z * nz;
          if (vDotN < 0) {
            velocity.x -= nx * vDotN * 1.02;
            velocity.z -= nz * vDotN * 1.02;
          }
        }
      }
    }

    return { pushX, pushZ, hit };
  }

  registerTileScene(root: THREE.Object3D): void {
    root.updateMatrixWorld(true);
    root.traverse((obj) => {
      if ((obj as THREE.Mesh).isMesh) {
        const mesh = obj as THREE.Mesh;
        // Strictly exclude water meshes from solid ground BVH!
        if (mesh.userData?.isWater) return;
        if (!mesh.geometry || !mesh.geometry.attributes.position) return;
        if (!this.meshes.has(mesh)) {
          this.meshes.set(mesh, {
            mesh,
            worldCenter: new THREE.Vector3(),
            worldRadius: 0,
            hasBVH: Boolean(mesh.geometry.boundsTree),
            lastSphereUpdateFrame: -1,
          });
        }
      }
    });
  }

  unregisterTileScene(root: THREE.Object3D): void {
    root.traverse((obj) => {
      if ((obj as THREE.Mesh).isMesh) {
        const mesh = obj as THREE.Mesh;
        const entry = this.meshes.get(mesh);
        if (entry) {
          if (entry.hasBVH && mesh.geometry.boundsTree) {
            mesh.geometry.disposeBoundsTree();
          }
          this.meshes.delete(mesh);
        }
      }
    });
  }

  invalidateBounds(): void {
    for (const entry of this.meshes.values()) {
      entry.lastSphereUpdateFrame = -1;
    }
  }

  /**
   * Lazy 180m physics bubble around the player.
   * Always updates mesh world matrix before computing bounding spheres/BVH.
   */
  updateBubble(centerPos: THREE.Vector3): void {
    this.frameCounter++;
    this.activeBubble.length = 0;
    let buildsThisFrame = 0;

    for (const entry of this.meshes.values()) {
      const { mesh } = entry;
      if (!mesh.parent || !mesh.visible || mesh.userData?.isWater) continue;

      if (entry.lastSphereUpdateFrame < 0 || entry.worldRadius === 0) {
        mesh.updateMatrixWorld(true);
        const geom = mesh.geometry;
        if (!geom.boundingSphere) geom.computeBoundingSphere();
        if (geom.boundingSphere) {
          entry.worldCenter.copy(geom.boundingSphere.center).applyMatrix4(mesh.matrixWorld);
          const scale = mesh.matrixWorld.getMaxScaleOnAxis();
          entry.worldRadius = geom.boundingSphere.radius * scale;
        }
        entry.lastSphereUpdateFrame = this.frameCounter;
      }

      const dist = entry.worldCenter.distanceTo(centerPos) - entry.worldRadius;
      if (dist <= BUBBLE_RADIUS) {
        this.activeBubble.push(mesh);
        if (!entry.hasBVH && buildsThisFrame < MAX_BVH_BUILDS_PER_FRAME) {
          const posAttr = mesh.geometry.attributes.position;
          if (posAttr && posAttr.count >= 3 && posAttr.count < 1500000) {
            try {
              mesh.updateMatrixWorld(true);
              mesh.geometry.computeBoundsTree();
              entry.hasBVH = true;
              buildsThisFrame++;
            } catch {
              entry.hasBVH = false;
            }
          }
        }
      } else if (dist > BUBBLE_HYSTERESIS && entry.hasBVH) {
        if (mesh.geometry.boundsTree) mesh.geometry.disposeBoundsTree();
        entry.hasBVH = false;
      }
    }
  }

  raycastGround(
    x: number,
    yStart: number,
    z: number,
    maxDist: number,
    includeAllLoaded = false,
  ): GroundHit | null {
    const targets = includeAllLoaded ? this.getAllVisibleMeshes() : this.activeBubble;
    if (targets.length === 0) return null;

    this.tempOrigin.set(x, yStart, z);
    this.tempDir.set(0, -1, 0);
    this.raycaster.set(this.tempOrigin, this.tempDir);
    this.raycaster.near = 0;
    this.raycaster.far = maxDist;
    this.raycaster.firstHitOnly = false;

    const hits = this.raycaster.intersectObjects(targets, false);
    this.raycaster.firstHitOnly = true;
    if (hits.length === 0) return null;

    const hit = hits[0];
    const normal = this.extractWorldNormal(hit, this.tempNormal);
    return {
      point: hit.point.clone(),
      normal: normal.clone(),
      distance: hit.distance,
      mesh: hit.object as THREE.Mesh,
    };
  }

  /**
   * 3-Ray Wheel Contact Fan per wheel (center + forward/back ±0.22m along wheel radius).
   * Eliminates single-ray snagging on ramp entry creases, bridge joints & curbs!
   */
  raycastWheelFan(
    mountPos: THREE.Vector3,
    localUp: THREE.Vector3,
    localFwd: THREE.Vector3,
    maxDist = 2.2,
  ): GroundHit | null {
    if (this.activeBubble.length === 0) return null;
    this.tempDir.copy(localUp).negate().normalize();
    this.raycaster.near = 0;
    this.raycaster.far = maxDist;
    this.raycaster.firstHitOnly = true;

    const offsets = [0, 0.22, -0.22];
    let hitCount = 0;
    let sumY = 0;
    let sumX = 0;
    let sumZ = 0;
    let sumDist = 0;
    const avgNorm = new THREE.Vector3();
    let bestMesh: THREE.Mesh | null = null;

    for (let i = 0; i < 3; i++) {
      this.tempOrigin
        .copy(mountPos)
        .addScaledVector(localUp, 1.1)
        .addScaledVector(localFwd, offsets[i]);
      this.raycaster.set(this.tempOrigin, this.tempDir);
      const hits = this.raycaster.intersectObjects(this.activeBubble, false);
      if (hits.length === 0) continue;
      const h = hits[0];
      const n = this.extractWorldNormal(h, this.tempNormal);
      if (n.y < 0.45) continue; // ignore vertical walls
      hitCount++;
      sumX += h.point.x;
      sumY += h.point.y;
      sumZ += h.point.z;
      sumDist += h.distance;
      avgNorm.add(n);
      bestMesh = h.object as THREE.Mesh;
    }

    if (hitCount === 0 || !bestMesh) return null;
    avgNorm.normalize();
    return {
      point: new THREE.Vector3(sumX / hitCount, sumY / hitCount, sumZ / hitCount),
      normal: avgNorm,
      distance: sumDist / hitCount,
      mesh: bestMesh,
    };
  }

  raycastSegment(
    origin: THREE.Vector3,
    dir: THREE.Vector3,
    maxDist: number,
  ): GroundHit | null {
    if (this.activeBubble.length === 0) return null;

    this.tempDir.copy(dir).normalize();
    this.raycaster.set(origin, this.tempDir);
    this.raycaster.near = 0.05;
    this.raycaster.far = maxDist;
    this.raycaster.firstHitOnly = true;

    const hits = this.raycaster.intersectObjects(this.activeBubble, false);
    if (hits.length === 0) return null;

    const hit = hits[0];
    const normal = this.extractWorldNormal(hit, this.tempNormal);
    return {
      point: hit.point.clone(),
      normal: normal.clone(),
      distance: hit.distance,
      mesh: hit.object as THREE.Mesh,
    };
  }

  /**
   * 8-ray horizontal wall-sliding probes checked at both +0.55m and +1.0m height.
   * Any hit with normal.y < 0.62 pushes out with +0.05m margin and slides velocity.
   */
  checkWallSlide(
    pos: THREE.Vector3,
    velocity: THREE.Vector3,
    radius: number,
    probeHeight = 0.95,
  ): WallSlideResult {
    const pushOut = new THREE.Vector3();
    const wallNormal = new THREE.Vector3();
    let hitWall = false;

    const wallTargets = this.activeBubble.filter((m) => !m.userData?.isGroundSurface);
    if (wallTargets.length === 0) {
      return { pushOut, hitWall, wallNormal };
    }

    const heights = probeHeight > 0.7 ? [0.55, probeHeight] : [probeHeight];
    const probeDist = radius + 0.5;
    const dirs: Array<[number, number]> = [
      [1, 0],
      [-1, 0],
      [0, 1],
      [0, -1],
      [0.707, 0.707],
      [-0.707, 0.707],
      [0.707, -0.707],
      [-0.707, -0.707],
    ];

    this.raycaster.near = 0.02;
    this.raycaster.far = probeDist;
    this.raycaster.firstHitOnly = true;

    let maxPenetration = 0;

    for (const h of heights) {
      this.tempOrigin.set(pos.x, pos.y + h, pos.z);
      for (let i = 0; i < dirs.length; i++) {
        const [dx, dz] = dirs[i];
        this.tempDir.set(dx, 0, dz);
        this.raycaster.set(this.tempOrigin, this.tempDir);

        const hits = this.raycaster.intersectObjects(wallTargets, false);
        if (hits.length === 0) continue;

        const hit = hits[0];
        const n = this.extractWorldNormal(hit, this.tempNormal);

        // Steep walls (buildings, churches, guardrails)
        if (Math.abs(n.y) >= 0.62) continue;
        if (n.dot(this.tempDir) > 0) n.negate();

        const penetration = radius - hit.distance + 0.05;
        if (penetration > 0) {
          hitWall = true;
          this.tempVec.set(n.x, 0, n.z);
          if (this.tempVec.lengthSq() > 1e-6) {
            this.tempVec.normalize();
            pushOut.addScaledVector(this.tempVec, penetration);
            if (penetration > maxPenetration) {
              maxPenetration = penetration;
              wallNormal.copy(this.tempVec);
            }
            const vDotN = velocity.x * this.tempVec.x + velocity.z * this.tempVec.z;
            if (vDotN < 0) {
              velocity.x -= this.tempVec.x * vDotN;
              velocity.z -= this.tempVec.z * vDotN;
            }
          }
        }
      }
    }

    const maxPush = 1.5;
    if (pushOut.lengthSq() > maxPush * maxPush) pushOut.setLength(maxPush);
    return { pushOut, hitWall, wallNormal };
  }

  clear(): void {
    for (const entry of this.meshes.values()) {
      if (entry.hasBVH && entry.mesh.geometry?.boundsTree) {
        entry.mesh.geometry.disposeBoundsTree();
      }
    }
    this.meshes.clear();
    this.activeBubble.length = 0;
    this.footprintGroups.clear();
    this.grid.clear();
    this.gridShiftX = 0;
    this.gridShiftZ = 0;
  }

  private getAllVisibleMeshes(): THREE.Mesh[] {
    const out: THREE.Mesh[] = [];
    for (const entry of this.meshes.values()) {
      if (entry.mesh.parent && entry.mesh.visible && !entry.mesh.userData?.isWater) {
        out.push(entry.mesh);
      }
    }
    return out;
  }

  private extractWorldNormal(hit: THREE.Intersection, target: THREE.Vector3): THREE.Vector3 {
    if (!hit.face) return target.set(0, 1, 0);
    this.tempNormalMatrix.getNormalMatrix(hit.object.matrixWorld);
    target.copy(hit.face.normal).applyMatrix3(this.tempNormalMatrix).normalize();
    return target;
  }
}
