import * as THREE from 'three';

export type RoadTier = 'primary' | 'secondary' | 'minor';
export type RoadSurfaceKind = 'asphalt' | 'gravel' | 'cobblestone';

export interface RoadStyleSpec {
  tier: RoadTier;
  width: number;
  sidewalkPad: number;
  major: boolean;
  lamps: boolean;
  lampSpacing: number;
  yOffset: number;
  speedLimitKmh: number;
}

export function getRoadStyleSpec(cls: string): RoadStyleSpec | null {
  switch (cls) {
    case 'motorway':
      return { tier: 'primary', width: 14.2, sidewalkPad: 1.4, major: true, lamps: true, lampSpacing: 38, yOffset: 0.055, speedLimitKmh: 90 };
    case 'trunk':
      return { tier: 'primary', width: 12.4, sidewalkPad: 1.9, major: true, lamps: true, lampSpacing: 36, yOffset: 0.055, speedLimitKmh: 80 };
    case 'primary':
      return { tier: 'primary', width: 11.0, sidewalkPad: 3.0, major: true, lamps: true, lampSpacing: 34, yOffset: 0.055, speedLimitKmh: 65 };
    case 'secondary':
      return { tier: 'secondary', width: 9.2, sidewalkPad: 2.8, major: true, lamps: true, lampSpacing: 38, yOffset: 0.05, speedLimitKmh: 55 };
    case 'tertiary':
      return { tier: 'secondary', width: 8.0, sidewalkPad: 2.6, major: true, lamps: true, lampSpacing: 42, yOffset: 0.05, speedLimitKmh: 50 };
    case 'minor':
    case 'residential':
      return { tier: 'minor', width: 6.6, sidewalkPad: 2.4, major: false, lamps: true, lampSpacing: 52, yOffset: 0.045, speedLimitKmh: 40 };
    case 'service':
    case 'track':
      return { tier: 'minor', width: 4.8, sidewalkPad: 1.1, major: false, lamps: false, lampSpacing: 60, yOffset: 0.045, speedLimitKmh: 30 };
    default:
      return null;
  }
}

export interface Point3 {
  x: number;
  y: number;
  z: number;
}

/**
 * Curvature-adaptive centripetal CatmullRomCurve3 resampling tightly conforming to the
 * 3D terrain surface (2.4m on curves, 4.5m on straight stretches -> zero chord clipping!).
 */
export function resampleRoadCurve(
  rawPts: Point3[],
  curveSpacing = 2.4,
  sampleY?: (x: number, z: number) => number,
  straightSpacing = 4.5,
): Point3[] {
  if (rawPts.length < 2) return rawPts;
  const clean: Point3[] = [rawPts[0]];
  for (let i = 1; i < rawPts.length; i++) {
    const prev = clean[clean.length - 1];
    if (Math.hypot(rawPts[i].x - prev.x, rawPts[i].z - prev.z) >= 0.45) {
      clean.push(rawPts[i]);
    }
  }
  if (clean.length < 2) return rawPts;

  let totalLen = 0;
  for (let i = 1; i < clean.length; i++) {
    totalLen += Math.hypot(clean[i].x - clean[i - 1].x, clean[i].z - clean[i - 1].z);
  }
  if (totalLen < 1.0) return clean;

  if (clean.length === 2) {
    const steps = Math.max(1, Math.min(48, Math.ceil(totalLen / straightSpacing)));
    const out: Point3[] = [];
    const a = clean[0];
    const b = clean[1];
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      const x = a.x + (b.x - a.x) * t;
      const z = a.z + (b.z - a.z) * t;
      const y = sampleY ? sampleY(x, z) : a.y + (b.y - a.y) * t;
      out.push({ x, y, z });
    }
    return out;
  }

  let maxAngle = 0;
  for (let i = 1; i < clean.length - 1; i++) {
    const v1x = clean[i].x - clean[i - 1].x;
    const v1z = clean[i].z - clean[i - 1].z;
    const v2x = clean[i + 1].x - clean[i].x;
    const v2z = clean[i + 1].z - clean[i].z;
    const l1 = Math.hypot(v1x, v1z);
    const l2 = Math.hypot(v2x, v2z);
    if (l1 > 0.1 && l2 > 0.1) {
      const dot = Math.max(-1, Math.min(1, (v1x * v2x + v1z * v2z) / (l1 * l2)));
      const ang = Math.acos(dot);
      if (ang > maxAngle) maxAngle = ang;
    }
  }

  const effectiveSpacing = maxAngle > 0.08 ? curveSpacing : straightSpacing;
  const curve = new THREE.CatmullRomCurve3(
    clean.map((p) => new THREE.Vector3(p.x, p.y, p.z)),
    false,
    'centripetal',
    0.5,
  );
  const steps = Math.max(clean.length, Math.min(160, Math.ceil(totalLen / effectiveSpacing)));
  const rawSampled = curve.getPoints(steps);

  const out: Point3[] = [];
  for (let i = 0; i < rawSampled.length; i++) {
    const p = rawSampled[i];
    const py = sampleY ? sampleY(p.x, p.z) : p.y;
    if (i > 0 && i < rawSampled.length - 1 && out.length > 0) {
      const prev = out[out.length - 1];
      const next = rawSampled[i + 1];
      const nextY = sampleY ? sampleY(next.x, next.z) : next.y;
      const segLen = Math.hypot(p.x - prev.x, p.z - prev.z);
      if (segLen < straightSpacing) {
        const v1x = p.x - prev.x, v1z = p.z - prev.z;
        const v2x = next.x - p.x, v2z = next.z - p.z;
        const l1 = Math.hypot(v1x, v1z) || 1;
        const l2 = Math.hypot(v2x, v2z) || 1;
        const dot = (v1x * v2x + v1z * v2z) / (l1 * l2);
        if (dot > 0.996 && Math.abs(py - (prev.y + nextY) * 0.5) < 0.035) {
          continue;
        }
      }
    }
    out.push({ x: p.x, y: py, z: p.z });
  }
  return out;
}

/**
 * Builds a terrain-conformed road ribbon with a 3-vertex cross-section (left, center, right)
 * independently sampled against the authoritative 3D terrain mesh + outer grounded skirts!
 */
export function buildRoadRibbonWithSkirts(
  pts: Point3[],
  width: number,
  yOffset: number,
  uvScale: number,
  skirtDepth = 0.18,
  sampleY?: (x: number, z: number) => number,
): THREE.BufferGeometry | null {
  if (pts.length < 2) return null;
  const hw = width * 0.5;
  const pos: number[] = [];
  const norm: number[] = [];
  const uv: number[] = [];
  let runningLen = 0;

  interface Station {
    lx: number; ly: number; lz: number;
    cx: number; cy: number; cz: number;
    rx: number; ry: number; rz: number;
    ux: number; uz: number;
    v: number;
  }

  const stations: Station[] = [];
  for (let i = 0; i < pts.length; i++) {
    const prev = pts[Math.max(0, i - 1)];
    const next = pts[Math.min(pts.length - 1, i + 1)];
    const dx = next.x - prev.x;
    const dz = next.z - prev.z;
    const len = Math.hypot(dx, dz);
    if (len < 1e-4) continue;
    if (i > 0) runningLen += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].z - pts[i - 1].z);

    const ux = -dz / len;
    const uz = dx / len;
    const cx = pts[i].x;
    const cz = pts[i].z;
    const lx = cx + ux * hw;
    const lz = cz + uz * hw;
    const rx = cx - ux * hw;
    const rz = cz - uz * hw;

    stations.push({
      lx,
      ly: (sampleY ? sampleY(lx, lz) : pts[i].y) + yOffset,
      lz,
      cx,
      cy: (sampleY ? sampleY(cx, cz) : pts[i].y) + yOffset,
      cz,
      rx,
      ry: (sampleY ? sampleY(rx, rz) : pts[i].y) + yOffset,
      rz,
      ux,
      uz,
      v: runningLen * uvScale,
    });
  }
  if (stations.length < 2) return null;

  for (let i = 0; i < stations.length - 1; i++) {
    const a = stations[i];
    const b = stations[i + 1];

    // Left half strip (u: 0 -> 0.5)
    pos.push(
      a.lx, a.ly, a.lz,
      b.lx, b.ly, b.lz,
      a.cx, a.cy, a.cz,
      b.lx, b.ly, b.lz,
      b.cx, b.cy, b.cz,
      a.cx, a.cy, a.cz,
    );
    uv.push(0, a.v, 0, b.v, 0.5, a.v, 0, b.v, 0.5, b.v, 0.5, a.v);

    // Right half strip (u: 0.5 -> 1.0)
    pos.push(
      a.cx, a.cy, a.cz,
      b.cx, b.cy, b.cz,
      a.rx, a.ry, a.rz,
      b.cx, b.cy, b.cz,
      b.rx, b.ry, b.rz,
      a.rx, a.ry, a.rz,
    );
    uv.push(0.5, a.v, 0.5, b.v, 1, a.v, 0.5, b.v, 1, b.v, 1, a.v);

    for (let k = 0; k < 12; k++) norm.push(0, 1, 0);

    // Grounded outer left/right skirts buried into terrain
    if (skirtDepth > 0.01) {
      const aLBot = (sampleY ? sampleY(a.lx, a.lz) : a.ly - yOffset) - skirtDepth;
      const bLBot = (sampleY ? sampleY(b.lx, b.lz) : b.ly - yOffset) - skirtDepth;
      pos.push(
        a.lx, a.ly, a.lz,
        a.lx, aLBot, a.lz,
        b.lx, b.ly, b.lz,
        b.lx, b.ly, b.lz,
        a.lx, aLBot, a.lz,
        b.lx, bLBot, b.lz,
      );
      for (let k = 0; k < 6; k++) norm.push(a.ux, 0, a.uz);
      uv.push(0.02, a.v, 0.02, a.v, 0.02, b.v, 0.02, b.v, 0.02, a.v, 0.02, b.v);

      const aRBot = (sampleY ? sampleY(a.rx, a.rz) : a.ry - yOffset) - skirtDepth;
      const bRBot = (sampleY ? sampleY(b.rx, b.rz) : b.ry - yOffset) - skirtDepth;
      pos.push(
        b.rx, b.ry, b.rz,
        b.rx, bRBot, b.rz,
        a.rx, a.ry, a.rz,
        a.rx, a.ry, a.rz,
        b.rx, bRBot, b.rz,
        a.rx, aRBot, a.rz,
      );
      for (let k = 0; k < 6; k++) norm.push(-a.ux, 0, -a.uz);
      uv.push(0.98, b.v, 0.98, b.v, 0.98, a.v, 0.98, a.v, 0.98, b.v, 0.98, a.v);
    }
  }

  if (pos.length < 18) return null;
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(norm, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.computeVertexNormals();
  return g;
}

/**
 * Builds flanking LEFT & RIGHT sidewalks tightly conformed to the 3D terrain mesh
 * with BOTH an inner vertical curb riser (+0.11 down to +0.02) flush with asphalt
 * AND a grounded outer downward skirt (+0.11 down to -0.22)!
 */
export function buildFlankingSidewalks(
  pts: Point3[],
  roadWidth: number,
  sidewalkWidth: number,
  yOffset = 0.11,
  skirtDepth = 0.22,
  sampleY?: (x: number, z: number) => number,
): THREE.BufferGeometry[] {
  if (pts.length < 2 || sidewalkWidth < 0.4) return [];
  const out: THREE.BufferGeometry[] = [];
  const rHW = roadWidth * 0.5;

  for (const side of [-1, 1]) {
    const pos: number[] = [];
    const norm: number[] = [];
    const uv: number[] = [];
    let runningLen = 0;

    interface SWStation {
      ix: number; iy: number; iz: number; iBaseY: number;
      ox: number; oy: number; oz: number; oBaseY: number;
      ux: number; uz: number; v: number;
    }

    const stations: SWStation[] = [];
    for (let i = 0; i < pts.length; i++) {
      const prev = pts[Math.max(0, i - 1)];
      const next = pts[Math.min(pts.length - 1, i + 1)];
      const dx = next.x - prev.x;
      const dz = next.z - prev.z;
      const len = Math.hypot(dx, dz);
      if (len < 1e-4) continue;
      if (i > 0) runningLen += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].z - pts[i - 1].z);
      const ux = (-dz / len) * side;
      const uz = (dx / len) * side;
      const ix = pts[i].x + ux * rHW;
      const iz = pts[i].z + uz * rHW;
      const ox = pts[i].x + ux * (rHW + sidewalkWidth);
      const oz = pts[i].z + uz * (rHW + sidewalkWidth);
      const iBaseY = sampleY ? sampleY(ix, iz) : pts[i].y;
      const oBaseY = sampleY ? sampleY(ox, oz) : pts[i].y;
      stations.push({
        ix, iy: iBaseY + yOffset, iz, iBaseY,
        ox, oy: oBaseY + yOffset, oz, oBaseY,
        ux, uz, v: runningLen / 3.0,
      });
    }
    if (stations.length < 2) continue;

    for (let i = 0; i < stations.length - 1; i++) {
      const a = stations[i];
      const b = stations[i + 1];
      if (side > 0) {
        pos.push(
          a.ox, a.oy, a.oz,
          b.ox, b.oy, b.oz,
          a.ix, a.iy, a.iz,
          b.ox, b.oy, b.oz,
          b.ix, b.iy, b.iz,
          a.ix, a.iy, a.iz,
        );
      } else {
        pos.push(
          a.ix, a.iy, a.iz,
          b.ix, b.iy, b.iz,
          a.ox, a.oy, a.oz,
          b.ix, b.iy, b.iz,
          b.ox, b.oy, b.oz,
          a.ox, a.oy, a.oz,
        );
      }
      for (let k = 0; k < 6; k++) norm.push(0, 1, 0);
      // World-space metric UVs matching junctionSidewalkGeoms (2.8m) so pavers flow seamlessly around corners!
      const swUv = 2.8;
      if (side > 0) {
        uv.push(
          a.ox / swUv, a.oz / swUv,
          b.ox / swUv, b.oz / swUv,
          a.ix / swUv, a.iz / swUv,
          b.ox / swUv, b.oz / swUv,
          b.ix / swUv, b.iz / swUv,
          a.ix / swUv, a.iz / swUv,
        );
      } else {
        uv.push(
          a.ix / swUv, a.iz / swUv,
          b.ix / swUv, b.iz / swUv,
          a.ox / swUv, a.oz / swUv,
          b.ix / swUv, b.iz / swUv,
          b.ox / swUv, b.oz / swUv,
          a.ox / swUv, a.oz / swUv,
        );
      }

      // Inner vertical curb riser flush against asphalt edge (+0.11 down to +0.02)
      const aCurbBot = a.iBaseY + 0.02;
      const bCurbBot = b.iBaseY + 0.02;
      if (side > 0) {
        pos.push(
          b.ix, b.iy, b.iz,
          b.ix, bCurbBot, b.iz,
          a.ix, a.iy, a.iz,
          a.ix, a.iy, a.iz,
          b.ix, bCurbBot, b.iz,
          a.ix, aCurbBot, a.iz,
        );
      } else {
        pos.push(
          a.ix, a.iy, a.iz,
          a.ix, aCurbBot, a.iz,
          b.ix, b.iy, b.iz,
          b.ix, b.iy, b.iz,
          a.ix, aCurbBot, a.iz,
          b.ix, bCurbBot, b.iz,
        );
      }
      for (let k = 0; k < 6; k++) norm.push(-a.ux, 0, -a.uz);
      uv.push(1, a.v, 1, a.v, 1, b.v, 1, b.v, 1, a.v, 1, b.v);

      // Grounded outer curb downward skirt (+0.11 down to -0.22)
      if (skirtDepth > 0.01) {
        const aBot = a.oBaseY - skirtDepth;
        const bBot = b.oBaseY - skirtDepth;
        if (side > 0) {
          pos.push(
            a.ox, a.oy, a.oz,
            a.ox, aBot, a.oz,
            b.ox, b.oy, b.oz,
            b.ox, b.oy, b.oz,
            a.ox, aBot, a.oz,
            b.ox, bBot, b.oz,
          );
        } else {
          pos.push(
            b.ox, b.oy, b.oz,
            b.ox, bBot, b.oz,
            a.ox, a.oy, a.oz,
            a.ox, a.oy, a.oz,
            b.ox, bBot, b.oz,
            a.ox, aBot, a.oz,
          );
        }
        for (let k = 0; k < 6; k++) norm.push(a.ux, 0, a.uz);
        uv.push(0, a.v, 0, a.v, 0, b.v, 0, b.v, 0, a.v, 0, b.v);
      }
    }

    if (pos.length >= 18) {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      g.setAttribute('normal', new THREE.Float32BufferAttribute(norm, 3));
      g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
      g.computeVertexNormals();
      out.push(g);
    }
  }
  return out;
}

function buildConformalRoadDecal(
  cx: number,
  cy: number,
  cz: number,
  dirX: number,
  dirZ: number,
  roadWidth: number,
  halfLen: number,
  yOffset: number,
  sampleY?: (x: number, z: number) => number,
): THREE.BufferGeometry {
  const len = Math.hypot(dirX, dirZ) || 1;
  const fx = dirX / len;
  const fz = dirZ / len;
  const rx = -fz;
  const rz = fx;
  const hw = roadWidth * 0.44;
  const segs = 4;

  const pos: number[] = [];
  const norm: number[] = [];
  const uv: number[] = [];

  for (let i = 0; i < segs; i++) {
    const t0 = i / segs;
    const t1 = (i + 1) / segs;
    const r0 = hw - t0 * hw * 2;
    const r1 = hw - t1 * hw * 2;

    const p0x = cx + rx * r0 - fx * halfLen, p0z = cz + rz * r0 - fz * halfLen;
    const p1x = cx + rx * r0 + fx * halfLen, p1z = cz + rz * r0 + fz * halfLen;
    const p2x = cx + rx * r1 - fx * halfLen, p2z = cz + rz * r1 - fz * halfLen;
    const p3x = cx + rx * r1 + fx * halfLen, p3z = cz + rz * r1 + fz * halfLen;

    const y0 = (sampleY ? sampleY(p0x, p0z) : cy) + yOffset;
    const y1 = (sampleY ? sampleY(p1x, p1z) : cy) + yOffset;
    const y2 = (sampleY ? sampleY(p2x, p2z) : cy) + yOffset;
    const y3 = (sampleY ? sampleY(p3x, p3z) : cy) + yOffset;

    pos.push(
      p0x, y0, p0z, p1x, y1, p1z, p2x, y2, p2z,
      p1x, y1, p1z, p3x, y3, p3z, p2x, y2, p2z,
    );
    for (let k = 0; k < 6; k++) norm.push(0, 1, 0);
    uv.push(t0, 0, t0, 1, t1, 0, t0, 1, t1, 1, t1, 0);
  }

  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(norm, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.computeVertexNormals();
  return g;
}

export function buildCrosswalkDecal(
  cx: number,
  cy: number,
  cz: number,
  dirX: number,
  dirZ: number,
  roadWidth: number,
  yOffset = 0.072,
  sampleY?: (x: number, z: number) => number,
): THREE.BufferGeometry {
  return buildConformalRoadDecal(cx, cy, cz, dirX, dirZ, roadWidth, 1.5, yOffset, sampleY);
}

export function buildStopLineDecal(
  cx: number,
  cy: number,
  cz: number,
  dirX: number,
  dirZ: number,
  roadWidth: number,
  yOffset = 0.072,
  sampleY?: (x: number, z: number) => number,
): THREE.BufferGeometry {
  return buildConformalRoadDecal(cx, cy, cz, dirX, dirZ, roadWidth, 0.35, yOffset, sampleY);
}
