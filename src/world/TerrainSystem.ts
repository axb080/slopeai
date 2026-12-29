import * as THREE from 'three';
import type { WaterSystem } from './WaterSystem';

export const GROUND_SEGMENTS = 128;

export interface RoadCarveSegment {
  ax: number;
  az: number;
  bx: number;
  bz: number;
  halfWidth: number;
}

export interface RoadGradeSegment {
  ax: number;
  az: number;
  bx: number;
  bz: number;
  ay: number;
  by: number;
  halfWidth: number;
}

export interface BiomeMaskPoly {
  kind: 'urban' | 'farmland' | 'park' | 'cobblestone';
  rings: Array<Array<{ x: number; y: number }>>;
  extent: number;
}

const CARVE_CELL_SIZE = 28;
const CARVE_DEPTH = 0.07;
const EDGE_PRESERVE_M = 16;

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - edge0) / Math.max(1e-6, edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

function pointToSegClosest2D(
  px: number,
  pz: number,
  ax: number,
  az: number,
  bx: number,
  bz: number,
): { dist: number; t: number } {
  const abx = bx - ax;
  const abz = bz - az;
  const lenSq = abx * abx + abz * abz;
  if (lenSq < 1e-8) return { dist: Math.hypot(px - ax, pz - az), t: 0 };
  const t = Math.max(0, Math.min(1, ((px - ax) * abx + (pz - az) * abz) / lenSq));
  return { dist: Math.hypot(px - (ax + abx * t), pz - (az + abz * t)), t };
}

/**
 * 2-pass separable box filter (radius 5) eliminating noisy 4–8m urban radar DSM spikes
 * while blending smoothly back to raw values within 8 pixels of all 4 tile borders
 * so adjacent Zoom-14 tiles stay 0.000m watertight!
 */
export function smoothDemTile(raw: Float32Array): Float32Array {
  const size = 256;
  const radius = 5;
  const passA = new Float32Array(size * size);
  const passB = new Float32Array(size * size);
  const temp = new Float32Array(size * size);

  const blurSeparable = (src: Float32Array, dst: Float32Array) => {
    // Horizontal pass
    for (let y = 0; y < size; y++) {
      const row = y * size;
      let sum = 0;
      for (let x = -radius; x <= radius; x++) {
        sum += src[row + Math.max(0, Math.min(size - 1, x))];
      }
      for (let x = 0; x < size; x++) {
        temp[row + x] = sum / (radius * 2 + 1);
        const rem = Math.max(0, x - radius);
        const add = Math.min(size - 1, x + radius + 1);
        sum += src[row + add] - src[row + rem];
      }
    }
    // Vertical pass
    for (let x = 0; x < size; x++) {
      let sum = 0;
      for (let y = -radius; y <= radius; y++) {
        sum += temp[Math.max(0, Math.min(size - 1, y)) * size + x];
      }
      for (let y = 0; y < size; y++) {
        dst[y * size + x] = sum / (radius * 2 + 1);
        const rem = Math.max(0, y - radius);
        const add = Math.min(size - 1, y + radius + 1);
        sum += temp[add * size + x] - temp[rem * size + x];
      }
    }
  };

  blurSeparable(raw, passA);
  blurSeparable(passA, passB);

  const out = new Float32Array(size * size);
  for (let y = 0; y < size; y++) {
    const dy = Math.min(y, size - 1 - y);
    for (let x = 0; x < size; x++) {
      const dx = Math.min(x, size - 1 - x);
      const edgeBlend = smoothstep(0, 8, Math.min(dx, dy));
      const idx = y * size + x;
      out[idx] = raw[idx] + (passB[idx] - raw[idx]) * edgeBlend;
    }
  }
  return out;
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
 * Extracts a (129 × 129) authoritative height grid matching Three.js PlaneGeometry vertices
 * (iy = 0..128 North->South, ix = 0..128 West->East).
 */
export function extractTerrainHeightGrid(
  elevData: Float32Array | null,
  baseGroundElev: number,
): Float32Array {
  const rowLen = GROUND_SEGMENTS + 1;
  const grid = new Float32Array(rowLen * rowLen);
  if (!elevData) return grid;
  for (let iy = 0; iy < rowLen; iy++) {
    const v = iy / GROUND_SEGMENTS;
    for (let ix = 0; ix < rowLen; ix++) {
      const u = ix / GROUND_SEGMENTS;
      grid[iy * rowLen + ix] = sampleElevationBilinear(elevData, baseGroundElev, u, v);
    }
  }
  return grid;
}

/**
 * Gently grades terrain vertices inside road corridors toward the smoothed centerline grade
 * so wide boulevards & intersections sit cleanly without steep sideways cross-slopes.
 * Skips vertices within 16m of tile borders to guarantee exact inter-tile continuity!
 */
export function gradeRoadCorridors(
  heights: Float32Array,
  roadSegs: RoadGradeSegment[],
  width: number,
  depth: number,
  centerX: number,
  centerZ: number,
): void {
  if (roadSegs.length === 0) return;

  const grid = new Map<string, RoadGradeSegment[]>();
  const feather = 10.0;
  const pad = 2.0 + feather;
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

  const rowLen = GROUND_SEGMENTS + 1;
  const minTileX = centerX - width * 0.5;
  const minTileZ = centerZ - depth * 0.5;

  for (let iy = 0; iy < rowLen; iy++) {
    const v = iy / GROUND_SEGMENTS;
    const wz = minTileZ + v * depth;
    const distZ = Math.min(v * depth, (1 - v) * depth);
    if (distZ < EDGE_PRESERVE_M) continue;

    for (let ix = 0; ix < rowLen; ix++) {
      const u = ix / GROUND_SEGMENTS;
      const wx = minTileX + u * width;
      const distX = Math.min(u * width, (1 - u) * width);
      if (distX < EDGE_PRESERVE_M) continue;

      const bucket = grid.get(`${Math.floor(wx / CARVE_CELL_SIZE)},${Math.floor(wz / CARVE_CELL_SIZE)}`);
      if (!bucket) continue;

      let weightSum = 0;
      let targetSum = 0;
      let maxFactor = 0;

      for (let k = 0; k < bucket.length; k++) {
        const s = bucket[k];
        const inner = s.halfWidth + 2.0;
        const outer = inner + feather;
        if (
          wx < Math.min(s.ax, s.bx) - outer ||
          wx > Math.max(s.ax, s.bx) + outer ||
          wz < Math.min(s.az, s.bz) - outer ||
          wz > Math.max(s.az, s.bz) + outer
        ) {
          continue;
        }
        const { dist, t } = pointToSegClosest2D(wx, wz, s.ax, s.az, s.bx, s.bz);
        if (dist >= outer) continue;
        const factor = dist <= inner ? 1.0 : 1.0 - smoothstep(inner, outer, dist);
        if (factor > 0.001) {
          const roadY = s.ay + (s.by - s.ay) * t;
          weightSum += factor;
          targetSum += roadY * factor;
          if (factor > maxFactor) maxFactor = factor;
        }
      }

      if (weightSum > 0.001) {
        const avgTarget = targetSum / weightSum;
        const idx = iy * rowLen + ix;
        const blend = maxFactor * 0.65;
        heights[idx] += (avgTarget - heights[idx]) * blend;
      }
    }
  }
}

/**
 * Generates an authoritative 128×128 terrain chunk mesh tagged `isGroundSurface = true`
 * so hills never trigger horizontal building wall-slide responses.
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
  mesh.userData.isGroundSurface = true;
  return mesh;
}

export function applyHeightGridToTerrain(groundMesh: THREE.Mesh, heights: Float32Array): void {
  const pos = groundMesh.geometry.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < pos.count && i < heights.length; i++) {
    pos.setY(i, heights[i]);
  }
  pos.needsUpdate = true;
  groundMesh.geometry.computeVertexNormals();
  groundMesh.geometry.computeBoundingBox();
  groundMesh.geometry.computeBoundingSphere();
  if (groundMesh.geometry.boundsTree) groundMesh.geometry.disposeBoundsTree();
}

export function applyTerrainElevation(
  groundMesh: THREE.Mesh,
  elevData: Float32Array,
  baseGroundElev: number,
): void {
  const grid = extractTerrainHeightGrid(elevData, baseGroundElev);
  applyHeightGridToTerrain(groundMesh, grid);
}

/**
 * Exact O(1) barycentric height lookup matching Three.js PlaneGeometry triangles 1:1
 * (rotated -PI/2 around X, split along diagonal b(0,1) -> d(1,0)).
 */
export function sampleTerrainTriangleY(
  heights: Float32Array,
  width: number,
  depth: number,
  centerX: number,
  centerZ: number,
  wx: number,
  wz: number,
): number {
  const u = Math.max(0, Math.min(1, (wx - (centerX - width * 0.5)) / Math.max(1e-6, width)));
  const v = Math.max(0, Math.min(1, (wz - (centerZ - depth * 0.5)) / Math.max(1e-6, depth)));
  const gx = u * GROUND_SEGMENTS;
  const gz = v * GROUND_SEGMENTS;
  const ix = Math.min(GROUND_SEGMENTS - 1, Math.floor(gx));
  const iz = Math.min(GROUND_SEGMENTS - 1, Math.floor(gz));
  const fx = gx - ix;
  const fz = gz - iz;
  const rowLen = GROUND_SEGMENTS + 1;
  const ya = heights[iz * rowLen + ix];
  const yb = heights[(iz + 1) * rowLen + ix];
  const yc = heights[(iz + 1) * rowLen + ix + 1];
  const yd = heights[iz * rowLen + ix + 1];
  if (fx + fz <= 1) {
    return ya + (yd - ya) * fx + (yb - ya) * fz;
  }
  return yc + (yb - yc) * (1 - fx) + (yd - yc) * (1 - fz);
}

/**
 * Bakes ALL OSM landuse/park/farmland/plaza biomes directly into a crisp 512×512 splat mask
 * sampled on the 3D terrain shader — ZERO floating flat ShapeGeometry sheets!
 * Channels: R = park/wood/grass, G = farmland/orchard, B = cobblestone/plaza (or subtle 72/255 urban courtyard).
 */
export function bakeBiomeMaskTexture(polys: BiomeMaskPoly[], size = 512): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#000000';
  ctx.fillRect(0, 0, size, size);

  const drawGroup = (kind: BiomeMaskPoly['kind'], fillStyle: string) => {
    ctx.fillStyle = fillStyle;
    for (let i = 0; i < polys.length; i++) {
      const p = polys[i];
      if (p.kind !== kind) continue;
      const scale = size / Math.max(1, p.extent);
      ctx.beginPath();
      for (const ring of p.rings) {
        if (!ring || ring.length < 3) continue;
        ctx.moveTo(ring[0].x * scale, ring[0].y * scale);
        for (let k = 1; k < ring.length; k++) {
          ctx.lineTo(ring[k].x * scale, ring[k].y * scale);
        }
        ctx.closePath();
      }
      ctx.fill('evenodd');
    }
  };

  // Paint in priority order: subtle urban ground -> farmland -> park -> cobblestone plaza
  drawGroup('urban', 'rgb(0, 0, 72)');
  drawGroup('farmland', 'rgb(0, 255, 0)');
  drawGroup('park', 'rgb(255, 0, 0)');
  drawGroup('cobblestone', 'rgb(0, 0, 255)');

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.NoColorSpace;
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Lightly depresses roadbed corridors (-0.07m) beneath +0.045..0.055m terrain-conformed roads
 * and carves riverbeds beneath translucent water polygons so ZERO terrain triangles ever poke through.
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
  const innerExtra = Math.max(1.2, cellStep * 0.7);
  const blendDist = Math.max(2.2, cellStep * 0.75);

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

    // 1. Subtle roadbed clearance (-0.07m)
    if (roadSegs.length > 0) {
      const bucket = grid.get(`${Math.floor(wx / CARVE_CELL_SIZE)},${Math.floor(wz / CARVE_CELL_SIZE)}`);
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
          const { dist } = pointToSegClosest2D(wx, wz, s.ax, s.az, s.bx, s.bz);
          if (dist <= inner) {
            bestFactor = 1.0;
            break;
          } else if (dist < outer) {
            const f = 1.0 - smoothstep(inner, outer, dist);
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
