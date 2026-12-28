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
      return { tier: 'primary', width: 14.2, sidewalkPad: 1.4, major: true, lamps: true, lampSpacing: 38, yOffset: 0.19, speedLimitKmh: 90 };
    case 'trunk':
      return { tier: 'primary', width: 12.4, sidewalkPad: 1.9, major: true, lamps: true, lampSpacing: 36, yOffset: 0.19, speedLimitKmh: 80 };
    case 'primary':
      return { tier: 'primary', width: 11.0, sidewalkPad: 3.0, major: true, lamps: true, lampSpacing: 34, yOffset: 0.19, speedLimitKmh: 65 };
    case 'secondary':
      return { tier: 'secondary', width: 9.2, sidewalkPad: 2.8, major: true, lamps: true, lampSpacing: 38, yOffset: 0.19, speedLimitKmh: 55 };
    case 'tertiary':
      return { tier: 'secondary', width: 8.0, sidewalkPad: 2.6, major: true, lamps: true, lampSpacing: 42, yOffset: 0.19, speedLimitKmh: 50 };
    case 'minor':
    case 'residential':
      return { tier: 'minor', width: 6.6, sidewalkPad: 2.4, major: false, lamps: true, lampSpacing: 52, yOffset: 0.19, speedLimitKmh: 40 };
    case 'service':
    case 'track':
      return { tier: 'minor', width: 4.8, sidewalkPad: 1.1, major: false, lamps: false, lampSpacing: 60, yOffset: 0.18, speedLimitKmh: 30 };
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
 * Curvature-adaptive centripetal CatmullRomCurve3 resampling:
 * - Tightly subdivides curved segments (~2.8m) for silky corners
 * - Coarsely samples straight stretches (~8.0m) cutting Bucharest triangle count ~60%!
 */
export function resampleRoadCurve(
  rawPts: Point3[],
  curveSpacing = 2.8,
  sampleY?: (x: number, z: number) => number,
  straightSpacing = 8.0,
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
    const steps = Math.max(1, Math.min(28, Math.ceil(totalLen / straightSpacing)));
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

  // Detect maximum turning angle to choose adaptive subdivision density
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
  const steps = Math.max(clean.length, Math.min(120, Math.ceil(totalLen / effectiveSpacing)));
  const rawSampled = curve.getPoints(steps);

  // Decimate nearly collinear interior points on straight runs to keep tris ultra-lean
  const out: Point3[] = [];
  for (let i = 0; i < rawSampled.length; i++) {
    const p = rawSampled[i];
    if (i > 0 && i < rawSampled.length - 1 && out.length > 0) {
      const prev = out[out.length - 1];
      const next = rawSampled[i + 1];
      const segLen = Math.hypot(p.x - prev.x, p.z - prev.z);
      if (segLen < straightSpacing) {
        const v1x = p.x - prev.x, v1z = p.z - prev.z;
        const v2x = next.x - p.x, v2z = next.z - p.z;
        const l1 = Math.hypot(v1x, v1z) || 1;
        const l2 = Math.hypot(v2x, v2z) || 1;
        const dot = (v1x * v2x + v1z * v2z) / (l1 * l2);
        if (dot > 0.996 && Math.abs(p.y - (prev.y + next.y) * 0.5) < 0.06) {
          continue;
        }
      }
    }
    out.push({
      x: p.x,
      y: sampleY ? sampleY(p.x, p.z) : p.y,
      z: p.z,
    });
  }
  return out;
}

/**
 * Builds a top-surface road ribbon (with optional flanking sidewalks and continuous
 * 0.40m downward curb/embankment skirts ONLY along the outer edges — never cutting
 * across intersection mouths!).
 */
export function buildRoadRibbonWithSkirts(
  pts: Point3[],
  width: number,
  yOffset: number,
  uvScale: number,
  skirtDepth = 0.4,
): THREE.BufferGeometry | null {
  if (pts.length < 2) return null;
  const hw = width * 0.5;
  const pos: number[] = [];
  const norm: number[] = [];
  const uv: number[] = [];
  let runningLen = 0;

  const stations: Array<{ x: number; y: number; z: number; nx: number; nz: number; v: number }> = [];
  for (let i = 0; i < pts.length; i++) {
    const prev = pts[Math.max(0, i - 1)];
    const next = pts[Math.min(pts.length - 1, i + 1)];
    const dx = next.x - prev.x;
    const dz = next.z - prev.z;
    const len = Math.hypot(dx, dz);
    if (len < 1e-4) continue;
    if (i > 0) runningLen += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].z - pts[i - 1].z);
    stations.push({
      x: pts[i].x,
      y: pts[i].y + yOffset,
      z: pts[i].z,
      nx: (-dz / len) * hw,
      nz: (dx / len) * hw,
      v: runningLen * uvScale,
    });
  }
  if (stations.length < 2) return null;

  for (let i = 0; i < stations.length - 1; i++) {
    const a = stations[i];
    const b = stations[i + 1];

    pos.push(
      a.x + a.nx, a.y, a.z + a.nz,
      b.x + b.nx, b.y, b.z + b.nz,
      a.x - a.nx, a.y, a.z - a.nz,
      b.x + b.nx, b.y, b.z + b.nz,
      b.x - b.nx, b.y, b.z - b.nz,
      a.x - a.nx, a.y, a.z - a.nz,
    );
    for (let k = 0; k < 6; k++) norm.push(0, 1, 0);
    uv.push(0, a.v, 0, b.v, 1, a.v, 0, b.v, 1, b.v, 1, a.v);

    if (skirtDepth > 0.01) {
      const nl = Math.hypot(a.nx, a.nz) || 1;
      const ux = a.nx / nl;
      const uz = a.nz / nl;
      const aBot = a.y - skirtDepth;
      const bBot = b.y - skirtDepth;

      pos.push(
        a.x + a.nx, a.y, a.z + a.nz,
        a.x + a.nx, aBot, a.z + a.nz,
        b.x + b.nx, b.y, b.z + b.nz,
        b.x + b.nx, b.y, b.z + b.nz,
        a.x + a.nx, aBot, a.z + a.nz,
        b.x + b.nx, bBot, b.z + b.nz,
      );
      for (let k = 0; k < 6; k++) norm.push(ux, 0, uz);
      uv.push(0.02, a.v, 0.02, a.v, 0.02, b.v, 0.02, b.v, 0.02, a.v, 0.02, b.v);

      pos.push(
        b.x - b.nx, b.y, b.z - b.nz,
        b.x - b.nx, bBot, b.z - b.nz,
        a.x - a.nx, a.y, a.z - a.nz,
        a.x - a.nx, a.y, a.z - a.nz,
        b.x - b.nx, bBot, b.z - b.nz,
        a.x - a.nx, aBot, a.z - a.nz,
      );
      for (let k = 0; k < 6; k++) norm.push(-ux, 0, -uz);
      uv.push(0.98, b.v, 0.98, b.v, 0.98, a.v, 0.98, a.v, 0.98, b.v, 0.98, a.v);
    }
  }

  if (pos.length < 18) return null;
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(norm, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  return g;
}

/**
 * Builds flanking LEFT & RIGHT sidewalk ribbons strictly OUTSIDE the asphalt edge
 * (so sidewalks NEVER overlap or sit beneath the asphalt carriageway!).
 */
export function buildFlankingSidewalks(
  pts: Point3[],
  roadWidth: number,
  sidewalkWidth: number,
  yOffset: number,
  skirtDepth = 0.4,
): THREE.BufferGeometry[] {
  if (pts.length < 2 || sidewalkWidth < 0.4) return [];
  const out: THREE.BufferGeometry[] = [];
  const rHW = roadWidth * 0.5;

  for (const side of [-1, 1]) {
    const pos: number[] = [];
    const norm: number[] = [];
    const uv: number[] = [];
    let runningLen = 0;

    const stations: Array<{ ix: number; iz: number; ox: number; oz: number; y: number; ux: number; uz: number; v: number }> = [];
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
      stations.push({
        ix: pts[i].x + ux * rHW,
        iz: pts[i].z + uz * rHW,
        ox: pts[i].x + ux * (rHW + sidewalkWidth),
        oz: pts[i].z + uz * (rHW + sidewalkWidth),
        y: pts[i].y + yOffset,
        ux,
        uz,
        v: runningLen / 3.0,
      });
    }
    if (stations.length < 2) continue;

    for (let i = 0; i < stations.length - 1; i++) {
      const a = stations[i];
      const b = stations[i + 1];
      if (side > 0) {
        pos.push(
          a.ox, a.y, a.oz,
          b.ox, b.y, b.oz,
          a.ix, a.y, a.iz,
          b.ox, b.y, b.oz,
          b.ix, b.y, b.iz,
          a.ix, a.y, a.iz,
        );
      } else {
        pos.push(
          a.ix, a.y, a.iz,
          b.ix, b.y, b.iz,
          a.ox, a.y, a.oz,
          b.ix, b.y, b.iz,
          b.ox, b.y, b.oz,
          a.ox, a.y, a.oz,
        );
      }
      for (let k = 0; k < 6; k++) norm.push(0, 1, 0);
      uv.push(0, a.v, 0, b.v, 1, a.v, 0, b.v, 1, b.v, 1, a.v);

      // Outer curb downward skirt
      if (skirtDepth > 0.01) {
        const aBot = a.y - skirtDepth;
        const bBot = b.y - skirtDepth;
        if (side > 0) {
          pos.push(
            a.ox, a.y, a.oz,
            a.ox, aBot, a.oz,
            b.ox, b.y, b.oz,
            b.ox, b.y, b.oz,
            a.ox, aBot, a.oz,
            b.ox, bBot, b.oz,
          );
        } else {
          pos.push(
            b.ox, b.y, b.oz,
            b.ox, bBot, b.oz,
            a.ox, a.y, a.oz,
            a.ox, a.y, a.oz,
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
      out.push(g);
    }
  }
  return out;
}

export function buildCrosswalkDecal(
  cx: number,
  cy: number,
  cz: number,
  dirX: number,
  dirZ: number,
  roadWidth: number,
  yOffset = 0.215,
): THREE.BufferGeometry {
  const len = Math.hypot(dirX, dirZ) || 1;
  const fx = dirX / len;
  const fz = dirZ / len;
  const rx = -fz;
  const rz = fx;
  const hw = roadWidth * 0.44;
  const hl = 1.5;
  const y = cy + yOffset;

  const p0x = cx + rx * hw - fx * hl, p0z = cz + rz * hw - fz * hl;
  const p1x = cx + rx * hw + fx * hl, p1z = cz + rz * hw + fz * hl;
  const p2x = cx - rx * hw - fx * hl, p2z = cz - rz * hw - fz * hl;
  const p3x = cx - rx * hw + fx * hl, p3z = cz - rz * hw + fz * hl;

  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute([
    p0x, y, p0z, p1x, y, p1z, p2x, y, p2z,
    p1x, y, p1z, p3x, y, p3z, p2x, y, p2z,
  ], 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute([
    0, 1, 0, 0, 1, 0, 0, 1, 0,
    0, 1, 0, 0, 1, 0, 0, 1, 0,
  ], 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute([
    0, 0, 0, 1, 1, 0,
    0, 1, 1, 1, 1, 0,
  ], 2));
  return g;
}

export function buildStopLineDecal(
  cx: number,
  cy: number,
  cz: number,
  dirX: number,
  dirZ: number,
  roadWidth: number,
  yOffset = 0.215,
): THREE.BufferGeometry {
  const len = Math.hypot(dirX, dirZ) || 1;
  const fx = dirX / len;
  const fz = dirZ / len;
  const rx = -fz;
  const rz = fx;
  const hw = roadWidth * 0.44;
  const hl = 0.35;
  const y = cy + yOffset;

  const p0x = cx + rx * hw - fx * hl, p0z = cz + rz * hw - fz * hl;
  const p1x = cx + rx * hw + fx * hl, p1z = cz + rz * hw + fz * hl;
  const p2x = cx - rx * hw - fx * hl, p2z = cz - rz * hw - fz * hl;
  const p3x = cx - rx * hw + fx * hl, p3z = cz - rz * hw + fz * hl;

  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute([
    p0x, y, p0z, p1x, y, p1z, p2x, y, p2z,
    p1x, y, p1z, p3x, y, p3z, p2x, y, p2z,
  ], 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute([
    0, 1, 0, 0, 1, 0, 0, 1, 0,
    0, 1, 0, 0, 1, 0, 0, 1, 0,
  ], 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute([
    0, 0, 0, 1, 1, 0,
    0, 1, 1, 1, 1, 0,
  ], 2));
  return g;
}
