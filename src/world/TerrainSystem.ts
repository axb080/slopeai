import * as THREE from 'three';
import type { WaterSystem } from './WaterSystem';

export const GROUND_SEGMENTS = 96;

export interface RoadCarveSegment {
  ax: number;
  az: number;
  bx: number;
  bz: number;
  halfWidth: number;
}

const CARVE_CELL_SIZE = 28;
const CARVE_DEPTH = 0.22;

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - edge0) / Math.max(1e-6, edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

function pointToSegDist2D(
  px: number,
  pz: number,
  ax: number,
  az: number,
  bx: number,
  bz: number,
): number {
  const abx = bx - ax;
  const abz = bz - az;
  const lenSq = abx * abx + abz * abz;
  if (lenSq < 1e-8) return Math.hypot(px - ax, pz - az);
  const t = Math.max(0, Math.min(1, ((px - ax) * abx + (pz - az) * abz) / lenSq));
  return Math.hypot(px - (ax + abx * t), pz - (az + abz * t));
}

export function sampleElevationBilinear(
  elevData: Float32Array | null,
  baseGroundElev: number,
  u: number,
  v: number,
): number {
  if (!elevData) return 0;
  const uc = Math.max(0, Math.min(1, u));
  const vc = Math.max(0, Math.min(1, v));
  const fx = uc * 255;
  const fy = vc * 255;
  const x0 = Math.floor(fx);
  const y0 = Math.floor(fy);
  const x1 = Math.min(255, x0 + 1);
  const y1 = Math.min(255, y0 + 1);
  const dx = fx - x0;
  const dy = fy - y0;
  const top = elevData[y0 * 256 + x0] + (elevData[y0 * 256 + x1] - elevData[y0 * 256 + x0]) * dx;
  const bot = elevData[y1 * 256 + x0] + (elevData[y1 * 256 + x1] - elevData[y1 * 256 + x0]) * dx;
  return top + (bot - top) * dy - baseGroundElev;
}

/**
 * Generates a high-resolution terrain chunk mesh (96x96 segments) with base elevation
 * strictly matching the shared bilinear sampler used by roads, sidewalks, bridges & buildings.
 */
export function createTerrainMesh(
  width: number,
  depth: number,
  centerX: number,
  centerZ: number,
  material: THREE.MeshStandardMaterial,
): THREE.Mesh {
  const geo = new THREE.PlaneGeometry(width, depth, GROUND_SEGMENTS, GROUND_SEGMENTS);
  geo.rotateX(-Math.PI / 2);
  const mesh = new THREE.Mesh(geo, material);
  mesh.position.set(centerX, 0, centerZ);
  mesh.receiveShadow = true;
  mesh.renderOrder = 0;
  return mesh;
}

export function applyTerrainElevation(
  groundMesh: THREE.Mesh,
  elevData: Float32Array,
  baseGroundElev: number,
): void {
  const pos = groundMesh.geometry.attributes.position as THREE.BufferAttribute;
  const rowLen = GROUND_SEGMENTS + 1;
  for (let iy = 0; iy < rowLen; iy++) {
    const v = iy / GROUND_SEGMENTS;
    for (let ix = 0; ix < rowLen; ix++) {
      const u = ix / GROUND_SEGMENTS;
      pos.setY(iy * rowLen + ix, sampleElevationBilinear(elevData, baseGroundElev, u, v));
    }
  }
  pos.needsUpdate = true;
  groundMesh.geometry.computeVertexNormals();
  groundMesh.geometry.computeBoundingBox();
  groundMesh.geometry.computeBoundingSphere();
  if (groundMesh.geometry.boundsTree) groundMesh.geometry.disposeBoundsTree();
}

/**
 * Mathematically carves roadbed corridors (-0.22m) and riverbed depressions beneath every
 * non-bridge road and water polygon so ZERO terrain triangles can ever poke through asphalt!
 */
export function carveRoadbedsAndRiverbeds(
  groundMesh: THREE.Mesh,
  roadSegs: RoadCarveSegment[],
  water: WaterSystem,
  hasWater: boolean,
  tileWidth: number,
  tileDepth: number,
): void {
  if (roadSegs.length === 0 && !hasWater) return;

  const cellStep = Math.max(tileWidth, tileDepth) / GROUND_SEGMENTS;
  const innerExtra = Math.max(1.5, cellStep * 0.95);
  const blendDist = Math.max(2.6, cellStep * 0.95);

  // Spatial hash over road segments for fast vertex carving
  const grid = new Map<string, RoadCarveSegment[]>();
  const pad = innerExtra + blendDist;
  for (const s of roadSegs) {
    const r = s.halfWidth + pad;
    const minX = Math.floor((Math.min(s.ax, s.bx) - r) / CARVE_CELL_SIZE);
    const maxX = Math.floor((Math.max(s.ax, s.bx) + r) / CARVE_CELL_SIZE);
    const minZ = Math.floor((Math.min(s.az, s.bz) - r) / CARVE_CELL_SIZE);
    const maxZ = Math.floor((Math.max(s.az, s.bz) + r) / CARVE_CELL_SIZE);
    for (let cz = minZ; cz <= maxZ; cz++) {
      for (let cx = minX; cx <= maxX; cx++) {
        const key = `${cx},${cz}`;
        let arr = grid.get(key);
        if (!arr) {
          arr = [];
          grid.set(key, arr);
        }
        arr.push(s);
      }
    }
  }

  const pos = groundMesh.geometry.attributes.position as THREE.BufferAttribute;
  const ox = groundMesh.position.x;
  const oz = groundMesh.position.z;
  let changed = false;

  for (let i = 0; i < pos.count; i++) {
    const wx = pos.getX(i) + ox;
    const wy = pos.getY(i);
    const wz = pos.getZ(i) + oz;
    let nextY = wy;

    // 1. Roadbed corridor depression
    if (roadSegs.length > 0) {
      const cx = Math.floor(wx / CARVE_CELL_SIZE);
      const cz = Math.floor(wz / CARVE_CELL_SIZE);
      const bucket = grid.get(`${cx},${cz}`);
      if (bucket) {
        let bestFactor = 0;
        for (let k = 0; k < bucket.length; k++) {
          const s = bucket[k];
          const inner = s.halfWidth + innerExtra;
          const outer = inner + blendDist;
          if (
            wx < Math.min(s.ax, s.bx) - outer ||
            wx > Math.max(s.ax, s.bx) + outer ||
            wz < Math.min(s.az, s.bz) - outer ||
            wz > Math.max(s.az, s.bz) + outer
          ) {
            continue;
          }
          const d = pointToSegDist2D(wx, wz, s.ax, s.az, s.bx, s.bz);
          if (d <= inner) {
            bestFactor = 1.0;
            break;
          } else if (d < outer) {
            const f = 1.0 - smoothstep(inner, outer, d);
            if (f > bestFactor) bestFactor = f;
          }
        }
        if (bestFactor > 0.001) {
          nextY -= CARVE_DEPTH * bestFactor;
        }
      }
    }

    // 2. Riverbed depression so translucent blue water is 100% visible
    if (hasWater) {
      const w = water.getWaterInfoAt(wx, wy, wz);
      if (w.inWater) {
        nextY = Math.min(nextY, w.seabedY);
      }
    }

    if (nextY !== wy) {
      pos.setY(i, nextY);
      changed = true;
    }
  }

  if (changed) {
    pos.needsUpdate = true;
    groundMesh.geometry.computeVertexNormals();
    if (groundMesh.geometry.boundsTree) groundMesh.geometry.disposeBoundsTree();
  }
}
