import * as THREE from 'three';
import type { SolidSegment } from './CollisionSystem';
import type { Point3 } from './RoadBuilder';

export interface BridgeInputSegment {
  pts: Point3[];
  width: number;
  isRail: boolean;
  cls: string;
  layer: number;
  tier: 'primary' | 'secondary' | 'minor';
}

export interface GroundRoadRef {
  pts: Point3[];
  cls: string;
  isRail: boolean;
  consumed?: boolean;
}

export interface BuiltBridgeOutputs {
  concreteGeoms: THREE.BufferGeometry[];
  deckAsphaltGeoms: THREE.BufferGeometry[];
  sidewalkGeoms: THREE.BufferGeometry[];
  guardrailGeoms: THREE.BufferGeometry[];
  lampPoleGeoms: THREE.BufferGeometry[];
  lampBulbGeoms: THREE.BufferGeometry[];
  solidSegs: SolidSegment[];
  bridgePaths: Point3[][];
}

function normalizeGeom(raw: THREE.BufferGeometry): THREE.BufferGeometry | null {
  const g = raw.index ? raw.toNonIndexed() : raw;
  if (!g.attributes.position || g.attributes.position.count < 3) {
    g.dispose();
    return null;
  }
  if (!g.attributes.normal) g.computeVertexNormals();
  const count = g.attributes.position.count;
  if (!g.attributes.uv) {
    g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(count * 2), 2));
  }
  for (const k of Object.keys(g.attributes)) {
    if (k !== 'position' && k !== 'normal' && k !== 'uv') g.deleteAttribute(k);
  }
  return g;
}

function dist2D(a: Point3, b: Point3): number {
  return Math.hypot(a.x - b.x, a.z - b.z);
}

function pathLength(pts: Point3[]): number {
  let d = 0;
  for (let i = 1; i < pts.length; i++) d += dist2D(pts[i - 1], pts[i]);
  return d;
}

function trimFromStart(pts: Point3[], dist: number): { taken: Point3[]; remainder: Point3[] } {
  let acc = 0;
  const taken: Point3[] = [pts[0]];
  for (let i = 1; i < pts.length; i++) {
    const seg = dist2D(pts[i - 1], pts[i]);
    if (acc + seg >= dist) {
      const t = seg > 1e-4 ? (dist - acc) / seg : 0;
      const split: Point3 = {
        x: pts[i - 1].x + (pts[i].x - pts[i - 1].x) * t,
        y: pts[i - 1].y + (pts[i].y - pts[i - 1].y) * t,
        z: pts[i - 1].z + (pts[i].z - pts[i - 1].z) * t,
      };
      taken.push(split);
      return { taken, remainder: [split, ...pts.slice(i)] };
    }
    acc += seg;
    taken.push(pts[i]);
  }
  return { taken, remainder: [] };
}

/**
 * Chains contiguous bridge polylines (within 3.5m) into unified spans, and stitches
 * 35m–52m upstream/downstream approaches from connected ground roads so rising ramps
 * never overlap flat asphalt underneath.
 */
export function stitchBridgesWithApproaches(
  bridges: BridgeInputSegment[],
  groundRoads: GroundRoadRef[],
): Array<{
  pts: Point3[];
  width: number;
  isRail: boolean;
  cls: string;
  layer: number;
  upRampLen: number;
  downRampLen: number;
}> {
  const used = new Array(bridges.length).fill(false);
  const result: Array<{
    pts: Point3[];
    width: number;
    isRail: boolean;
    cls: string;
    layer: number;
    upRampLen: number;
    downRampLen: number;
  }> = [];

  for (let i = 0; i < bridges.length; i++) {
    if (used[i]) continue;
    used[i] = true;
    const base = bridges[i];
    if (base.pts.length < 2) continue;

    let chain: Point3[] = [...base.pts];

    // Chain contiguous matching bridge segments forward & backward
    let grew = true;
    let safety = 0;
    while (grew && safety++ < 16) {
      grew = false;
      const head = chain[0];
      const tail = chain[chain.length - 1];
      for (let j = 0; j < bridges.length; j++) {
        if (used[j]) continue;
        const cand = bridges[j];
        if (cand.isRail !== base.isRail || cand.pts.length < 2) continue;
        const cHead = cand.pts[0];
        const cTail = cand.pts[cand.pts.length - 1];

        if (dist2D(tail, cHead) < 4.0) {
          chain = [...chain, ...cand.pts.slice(1)];
          used[j] = true;
          grew = true;
        } else if (dist2D(tail, cTail) < 4.0) {
          chain = [...chain, ...[...cand.pts].reverse().slice(1)];
          used[j] = true;
          grew = true;
        } else if (dist2D(head, cTail) < 4.0) {
          chain = [...cand.pts.slice(0, -1), ...chain];
          used[j] = true;
          grew = true;
        } else if (dist2D(head, cHead) < 4.0) {
          chain = [...[...cand.pts].reverse().slice(0, -1), ...chain];
          used[j] = true;
          grew = true;
        }
      }
    }

    const totalBridgeLen = pathLength(chain);
    if (totalBridgeLen < 6) continue;

    // Stitch upstream (start) & downstream (end) ground road approaches (35–50m)
    const desiredApproach = Math.min(48, Math.max(24, totalBridgeLen * 0.45));
    let upApproach: Point3[] = [];
    let downApproach: Point3[] = [];

    const tryStitch = (endPt: Point3, isStart: boolean): Point3[] => {
      for (const gr of groundRoads) {
        if (gr.consumed || gr.isRail !== base.isRail || gr.pts.length < 2) continue;
        const gHead = gr.pts[0];
        const gTail = gr.pts[gr.pts.length - 1];
        const dH = dist2D(endPt, gHead);
        const dT = dist2D(endPt, gTail);
        if (dH > 4.5 && dT > 4.5) continue;

        const ordered = dH <= dT ? gr.pts : [...gr.pts].reverse();
        const { taken, remainder } = trimFromStart(ordered, desiredApproach);
        if (pathLength(taken) < 8) continue;

        if (remainder.length >= 2) {
          gr.pts = remainder;
        } else {
          gr.consumed = true;
        }
        return isStart ? [...taken].reverse().slice(0, -1) : taken.slice(1);
      }
      return [];
    };

    if (!base.isRail) {
      upApproach = tryStitch(chain[0], true);
      downApproach = tryStitch(chain[chain.length - 1], false);
    }

    const combined = [...upApproach, ...chain, ...downApproach];
    const upRampLen = upApproach.length > 0 ? pathLength([...upApproach, chain[0]]) : Math.min(28, totalBridgeLen * 0.25);
    const downRampLen = downApproach.length > 0 ? pathLength([chain[chain.length - 1], ...downApproach]) : Math.min(28, totalBridgeLen * 0.25);

    result.push({
      pts: combined,
      width: base.width,
      isRail: base.isRail,
      cls: base.cls,
      layer: base.layer,
      upRampLen,
      downRampLen,
    });
  }
  return result;
}

/**
 * Generates a high-density world-up-locked spline with smooth cubic Hermite S-curve
 * approaches and a subtle parabolic arched crown across the main bridge span.
 */
export function buildEngineeredBridgeProfile(
  rawPts: Point3[],
  clearanceHeight: number,
  archCrown: number,
  upRampLen: number,
  downRampLen: number,
  spacing = 2.0,
  minDeckY = -Infinity,
  keepStartElevated = false,
  keepEndElevated = false,
): Point3[] {
  const clean: Point3[] = [rawPts[0]];
  for (let i = 1; i < rawPts.length; i++) {
    const prev = clean[clean.length - 1];
    if (dist2D(rawPts[i], prev) >= 0.6) clean.push(rawPts[i]);
  }
  if (clean.length < 2) return rawPts;

  const totalRaw = pathLength(clean);
  const steps = Math.max(8, Math.min(240, Math.ceil(totalRaw / Math.max(1.8, spacing))));
  let sampled: THREE.Vector3[];
  if (clean.length >= 3) {
    const curve = new THREE.CatmullRomCurve3(
      clean.map((p) => new THREE.Vector3(p.x, p.y, p.z)),
      false,
      'centripetal',
      0.5,
    );
    sampled = curve.getPoints(steps);
  } else {
    sampled = [];
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      sampled.push(
        new THREE.Vector3(
          clean[0].x + (clean[1].x - clean[0].x) * t,
          clean[0].y + (clean[1].y - clean[0].y) * t,
          clean[0].z + (clean[1].z - clean[0].z) * t,
        ),
      );
    }
  }

  const cum: number[] = [0];
  let total = 0;
  for (let i = 1; i < sampled.length; i++) {
    total += Math.hypot(sampled[i].x - sampled[i - 1].x, sampled[i].z - sampled[i - 1].z);
    cum.push(total);
  }

  // Smooth linear base grade between start and end (eliminates undulating double-humps over valleys/rivers!)
  const startBaseY = sampled[0].y;
  const endBaseY = sampled[sampled.length - 1].y;
  const rUp = keepStartElevated ? 0 : Math.min(upRampLen, total * 0.36);
  const rDown = keepEndElevated ? 0 : Math.min(downRampLen, total * 0.36);
  const spanStart = rUp;
  const spanEnd = Math.max(spanStart + 1, total - rDown);
  const spanLen = spanEnd - spanStart;

  return sampled.map((p, i) => {
    const d = cum[i];
    const frac = total > 1e-4 ? d / total : 0;
    const baseGradeY = startBaseY + (endBaseY - startBaseY) * frac;
    let lift = clearanceHeight;
    if (d < rUp && rUp > 0.1) {
      const t = d / rUp;
      lift = clearanceHeight * (t * t * (3 - 2 * t));
    } else if (total - d < rDown && rDown > 0.1) {
      const t = (total - d) / rDown;
      lift = clearanceHeight * (t * t * (3 - 2 * t));
    } else {
      const u = Math.max(0, Math.min(1, (d - spanStart) / Math.max(1, spanLen)));
      lift = clearanceHeight + archCrown * (4 * u * (1 - u));
    }
    const y = baseGradeY + lift;
    // Never let an elevated main span dip below river deck clearance!
    const safeY = (d >= rUp && total - d >= rDown && Number.isFinite(minDeckY))
      ? Math.max(y, minDeckY)
      : y;
    return { x: p.x, y: safeY, z: p.z };
  });
}

function distPointToSeg2D(px: number, pz: number, ax: number, az: number, bx: number, bz: number): number {
  const abx = bx - ax;
  const abz = bz - az;
  const lenSq = abx * abx + abz * abz;
  if (lenSq < 1e-6) return Math.hypot(px - ax, pz - az);
  const t = Math.max(0, Math.min(1, ((px - ax) * abx + (pz - az) * abz) / lenSq));
  return Math.hypot(px - (ax + abx * t), pz - (az + abz * t));
}

function pushQuad(
  pos: number[],
  norm: number[],
  uv: number[],
  ax: number, ay: number, az: number,
  bx: number, by: number, bz: number,
  cx: number, cy: number, cz: number,
  dx: number, dy: number, dz: number,
  nx: number, ny: number, nz: number,
  u0: number, v0: number, u1: number, v1: number,
): void {
  pos.push(ax, ay, az, bx, by, bz, cx, cy, cz, ax, ay, az, cx, cy, cz, dx, dy, dz);
  for (let k = 0; k < 6; k++) norm.push(nx, ny, nz);
  uv.push(u0, v0, u1, v0, u1, v1, u0, v0, u1, v1, u0, v1);
}

/**
 * Sweeps a civil-engineering rounded haunched box-girder bridge with:
 * - World-up locked horizontal cross-sections (zero banking twist around curves)
 * - Curved concrete haunched soffit, chamfered curbs & raised sidewalks
 * - Continuous sloped Jersey barriers + swept cylindrical tubular steel railings
 * - Buried concrete abutments & angled wing-walls
 * - 16-segment cylindrical piers with hammerhead caps avoiding lower roads
 * - Twin parabolic arch ribs + suspender cables + curved bridge lights on spans > 45m
 */
export function buildBridgeMeshes(
  pts: Point3[],
  deckWidth: number,
  isRail: boolean,
  lowerRoads: GroundRoadRef[],
  outputs: BuiltBridgeOutputs,
  allowArch = false,
): void {
  if (pts.length < 2) return;
  const hw = deckWidth * 0.5;
  const curbW = isRail ? 0.65 : 1.1;
  const asphaltHW = Math.max(2.0, hw - curbW);
  const soffitDepth = isRail ? 1.55 : 1.15;
  const railHeight = isRail ? 1.75 : 1.1;

  // Compute World-Up locked frames + cumulative arc length
  interface Frame {
    x: number;
    y: number;
    z: number;
    rx: number;
    rz: number;
    fx: number;
    fz: number;
    s: number;
  }
  const frames: Frame[] = [];
  let sAccum = 0;
  for (let i = 0; i < pts.length; i++) {
    const prev = pts[Math.max(0, i - 1)];
    const next = pts[Math.min(pts.length - 1, i + 1)];
    const tx = next.x - prev.x;
    const tz = next.z - prev.z;
    const tLen = Math.hypot(tx, tz);
    if (tLen < 1e-4) continue;
    const fx = tx / tLen;
    const fz = tz / tLen;
    const rx = -fz;
    const rz = fx;
    if (i > 0) sAccum += dist2D(pts[i - 1], pts[i]);
    frames.push({ x: pts[i].x, y: pts[i].y, z: pts[i].z, rx, rz, fx, fz, s: sAccum });
  }
  if (frames.length < 2) return;
  const totalLen = frames[frames.length - 1].s;
  const addArch = allowArch && totalLen > 95;

  // Swept buffers
  const cPos: number[] = [], cNorm: number[] = [], cUv: number[] = [];
  const aPos: number[] = [], aNorm: number[] = [], aUv: number[] = [];
  const swPos: number[] = [], swNorm: number[] = [], swUv: number[] = [];
  const gPos: number[] = [], gNorm: number[] = [], gUv: number[] = [];

  // Haunched concrete cross-section profile around deck (lateral offset r, vertical offset y)
  const deckProfile: Array<[number, number, number, number]> = [
    [-hw, 0.04, -1, 0.3],
    [-hw - 0.14, -0.22, -0.92, -0.35],
    [-hw + 0.52, -0.58, -0.68, -0.73],
    [-hw + 1.35, -soffitDepth, -0.22, -0.97],
    [hw - 1.35, -soffitDepth, 0.22, -0.97],
    [hw - 0.52, -0.58, 0.68, -0.73],
    [hw + 0.14, -0.22, 0.92, -0.35],
    [hw, 0.04, 1, 0.3],
  ];

  // Swept cylindrical top railing tube (8-segment smooth circle at top of barrier)
  const tubeSegs = 6;
  const tubeR = 0.065;
  const tubeOffsetY = railHeight;

  let pierAccum = 14;
  let postAccum = 0;
  let lampAccum = 12;
  let cableAccum = 6;

  for (let i = 0; i < frames.length - 1; i++) {
    const a = frames[i];
    const b = frames[i + 1];
    const va = a.s / 10;
    const vb = b.s / 10;
    const segLen = b.s - a.s;
    if (segLen < 0.05) continue;

    // 1. Roadway Asphalt Deck (aligned flush with terrain-conformed primary roads at +0.055m!)
    pushQuad(
      aPos, aNorm, aUv,
      a.x - a.rx * asphaltHW, a.y + 0.055, a.z - a.rz * asphaltHW,
      a.x + a.rx * asphaltHW, a.y + 0.055, a.z + a.rz * asphaltHW,
      b.x + b.rx * asphaltHW, b.y + 0.055, b.z + b.rz * asphaltHW,
      b.x - b.rx * asphaltHW, b.y + 0.055, b.z - b.rz * asphaltHW,
      0, 1, 0,
      0, a.s * 0.09, 1, b.s * 0.09,
    );

    // 2. Raised Chamfered Sidewalks (+0.11m, flush with terrain-conformed flanking sidewalks!)
    for (const side of [-1, 1]) {
      const rIn = side * asphaltHW;
      const rOut = side * hw;
      pushQuad(
        swPos, swNorm, swUv,
        a.x + a.rx * rIn, a.y + 0.11, a.z + a.rz * rIn,
        a.x + a.rx * rOut, a.y + 0.11, a.z + a.rz * rOut,
        b.x + b.rx * rOut, b.y + 0.11, b.z + b.rz * rOut,
        b.x + b.rx * rIn, b.y + 0.11, b.z + b.rz * rIn,
        0, 1, 0,
        0, va, curbW / 3, vb,
      );
      // Inner chamfered curb riser (+0.03 to +0.11)
      pushQuad(
        cPos, cNorm, cUv,
        a.x + a.rx * rIn, a.y + 0.03, a.z + a.rz * rIn,
        b.x + b.rx * rIn, b.y + 0.03, b.z + b.rz * rIn,
        b.x + b.rx * rIn, b.y + 0.11, b.z + b.rz * rIn,
        a.x + a.rx * rIn, a.y + 0.11, a.z + a.rz * rIn,
        -side * a.rx, 0.25, -side * a.rz,
        0, va, 0.2, vb,
      );
    }

    // 3. Rounded Haunched Box-Girder Concrete Deck Underside
    for (let p = 0; p < deckProfile.length - 1; p++) {
      const [r0, y0, nr0, ny0] = deckProfile[p];
      const [r1, y1, nr1, ny1] = deckProfile[p + 1];
      const mx = ((nr0 + nr1) * 0.5) * a.rx;
      const mz = ((nr0 + nr1) * 0.5) * a.rz;
      const my = (ny0 + ny1) * 0.5;
      pushQuad(
        cPos, cNorm, cUv,
        a.x + a.rx * r0, a.y + y0, a.z + a.rz * r0,
        b.x + b.rx * r0, b.y + y0, b.z + b.rz * r0,
        b.x + b.rx * r1, b.y + y1, b.z + b.rz * r1,
        a.x + a.rx * r1, a.y + y1, a.z + a.rz * r1,
        mx, my, mz,
        p / deckProfile.length, va, (p + 1) / deckProfile.length, vb,
      );
    }

    // 4. Sloped Concrete Jersey Barriers + Continuous Swept Cylindrical Steel Railings
    const barrierH = 0.62;
    for (const side of [-1, 1]) {
      const rB = side * (hw - 0.12);
      const outN = side;
      // Concrete parapet curb wall (flush with +0.11m sidewalk)
      pushQuad(
        cPos, cNorm, cUv,
        a.x + a.rx * rB, a.y + 0.1, a.z + a.rz * rB,
        a.x + a.rx * (rB + side * 0.22), a.y + 0.1, a.z + a.rz * (rB + side * 0.22),
        b.x + b.rx * (rB + side * 0.22), b.y + 0.1, b.z + b.rz * (rB + side * 0.22),
        b.x + b.rx * rB, b.y + 0.1, b.z + b.rz * rB,
        0, 1, 0, 0, va, 0.2, vb,
      );
      pushQuad(
        cPos, cNorm, cUv,
        a.x + a.rx * (rB + side * 0.22), a.y + 0.1, a.z + a.rz * (rB + side * 0.22),
        b.x + b.rx * (rB + side * 0.22), b.y + 0.1, b.z + b.rz * (rB + side * 0.22),
        b.x + b.rx * (rB + side * 0.12), b.y + barrierH, b.z + b.rz * (rB + side * 0.12),
        a.x + a.rx * (rB + side * 0.12), a.y + barrierH, a.z + a.rz * (rB + side * 0.12),
        outN * a.rx, 0.2, outN * a.rz, 0, va, 0.35, vb,
      );
      pushQuad(
        cPos, cNorm, cUv,
        b.x + b.rx * rB, b.y + 0.1, b.z + b.rz * rB,
        a.x + a.rx * rB, a.y + 0.1, a.z + a.rz * rB,
        a.x + a.rx * (rB + side * 0.08), a.y + barrierH, a.z + a.rz * (rB + side * 0.08),
        b.x + b.rx * (rB + side * 0.08), b.y + barrierH, b.z + b.rz * (rB + side * 0.08),
        -outN * a.rx, 0.2, -outN * a.rz, 0, vb, 0.35, va,
      );

      // Smooth swept tubular steel railing
      const rTube = side * (hw - 0.02);
      for (let t = 0; t < tubeSegs; t++) {
        const ang0 = (t / tubeSegs) * Math.PI * 2;
        const ang1 = ((t + 1) / tubeSegs) * Math.PI * 2;
        const c0 = Math.cos(ang0), s0 = Math.sin(ang0);
        const c1 = Math.cos(ang1), s1 = Math.sin(ang1);
        pushQuad(
          gPos, gNorm, gUv,
          a.x + a.rx * (rTube + c0 * tubeR), a.y + tubeOffsetY + s0 * tubeR, a.z + a.rz * (rTube + c0 * tubeR),
          b.x + b.rx * (rTube + c0 * tubeR), b.y + tubeOffsetY + s0 * tubeR, b.z + b.rz * (rTube + c0 * tubeR),
          b.x + b.rx * (rTube + c1 * tubeR), b.y + tubeOffsetY + s1 * tubeR, b.z + b.rz * (rTube + c1 * tubeR),
          a.x + a.rx * (rTube + c1 * tubeR), a.y + tubeOffsetY + s1 * tubeR, a.z + a.rz * (rTube + c1 * tubeR),
          a.rx * c0, s0, a.rz * c0,
          0, va, 0.2, vb,
        );
      }

      // Register continuous impenetrable guardrail collider along elevated deck
      if (Math.max(a.y, b.y) > 0.45) {
        outputs.solidSegs.push({
          ax: a.x + a.rx * (hw - 0.1),
          az: a.z + a.rz * (hw - 0.1),
          bx: b.x + b.rx * (hw - 0.1),
          bz: b.z + b.rz * (hw - 0.1),
          minY: Math.min(a.y, b.y) - 0.2,
          maxY: Math.max(a.y, b.y) + railHeight + 1.0,
          halfThick: 0.34,
        });
      }
    }

    // 5. Steel Railing Stanchions every 3.0m
    postAccum += segLen;
    if (postAccum >= 3.0) {
      postAccum = 0;
      for (const side of [-1, 1]) {
        const post = normalizeGeom(new THREE.CylinderGeometry(0.05, 0.06, railHeight - 0.42, 6));
        if (post) {
          post.translate(
            b.x + b.rx * side * (hw - 0.02),
            b.y + 0.56 + (railHeight - 0.42) * 0.5,
            b.z + b.rz * side * (hw - 0.02),
          );
          outputs.guardrailGeoms.push(post);
        }
      }
    }

    // 6. Signature Parabolic Arch Ribs & Vertical Suspender Cables (major water/rail spans > 95m only)
    if (addArch) {
      const ua = Math.max(0, Math.min(1, a.s / totalLen));
      const ub = Math.max(0, Math.min(1, b.s / totalLen));
      const archPeak = Math.min(10.5, Math.max(5.5, totalLen * 0.055));
      const hA = 4 * ua * (1 - ua) * archPeak;
      const hB = 4 * ub * (1 - ub) * archPeak;
      if (hA > 0.6 || hB > 0.6) {
        for (const side of [-1, 1]) {
          const ribR = side * (hw + 0.1);
          const halfThick = 0.28;
          // Arch rib top & sides
          pushQuad(
            gPos, gNorm, gUv,
            a.x + a.rx * (ribR - halfThick), a.y + hA, a.z + a.rz * (ribR - halfThick),
            b.x + b.rx * (ribR - halfThick), b.y + hB, b.z + b.rz * (ribR - halfThick),
            b.x + b.rx * (ribR + halfThick), b.y + hB, b.z + b.rz * (ribR + halfThick),
            a.x + a.rx * (ribR + halfThick), a.y + hA, a.z + a.rz * (ribR + halfThick),
            0, 1, 0, 0, va, 0.3, vb,
          );
          pushQuad(
            gPos, gNorm, gUv,
            a.x + a.rx * (ribR + halfThick), a.y + hA - 0.55, a.z + a.rz * (ribR + halfThick),
            b.x + b.rx * (ribR + halfThick), b.y + hB - 0.55, b.z + b.rz * (ribR + halfThick),
            b.x + b.rx * (ribR + halfThick), b.y + hB, b.z + b.rz * (ribR + halfThick),
            a.x + a.rx * (ribR + halfThick), a.y + hA, a.z + a.rz * (ribR + halfThick),
            a.rx, 0, a.rz, 0, va, 0.3, vb,
          );
          pushQuad(
            gPos, gNorm, gUv,
            b.x + b.rx * (ribR - halfThick), b.y + hB - 0.55, b.z + b.rz * (ribR - halfThick),
            a.x + a.rx * (ribR - halfThick), a.y + hA - 0.55, a.z + a.rz * (ribR - halfThick),
            a.x + a.rx * (ribR - halfThick), a.y + hA, a.z + a.rz * (ribR - halfThick),
            b.x + b.rx * (ribR - halfThick), b.y + hB, b.z + b.rz * (ribR - halfThick),
            -a.rx, 0, -a.rz, 0, vb, 0.3, va,
          );
        }
        cableAccum += segLen;
        if (cableAccum >= 8.0 && hB > 1.8) {
          cableAccum = 0;
          for (const side of [-1, 1]) {
            const cable = normalizeGeom(new THREE.CylinderGeometry(0.055, 0.055, hB, 6));
            if (cable) {
              cable.translate(b.x + b.rx * side * (hw + 0.1), b.y + hB * 0.5, b.z + b.rz * side * (hw + 0.1));
              outputs.guardrailGeoms.push(cable);
            }
          }
        }
      }
    }

    // 7. Smooth 16-segment Cylindrical Concrete Piers + Hammerhead Caps (skip if blocking lower road!)
    pierAccum += segLen;
    if (pierAccum >= 24 && b.s > 12 && totalLen - b.s > 12) {
      let blocksRoad = false;
      for (const gr of lowerRoads) {
        if (gr.consumed) continue;
        for (let k = 0; k < gr.pts.length - 1; k++) {
          if (distPointToSeg2D(b.x, b.z, gr.pts[k].x, gr.pts[k].z, gr.pts[k + 1].x, gr.pts[k + 1].z) < 6.0) {
            blocksRoad = true;
            break;
          }
        }
        if (blocksRoad) break;
      }
      if (!blocksRoad) {
        pierAccum = 0;
        const pierH = Math.max(12, b.y + 12);
        const angle = Math.atan2(b.fx, b.fz);
        const cap = normalizeGeom(new THREE.BoxGeometry(deckWidth * 0.88, 1.05, 2.2));
        if (cap) {
          cap.rotateY(angle);
          cap.translate(b.x, b.y - soffitDepth - 0.52, b.z);
          outputs.concreteGeoms.push(cap);
        }
        for (const side of [-0.58, 0.58]) {
          const pier = normalizeGeom(new THREE.CylinderGeometry(0.78, 0.96, pierH, 16));
          if (pier) {
            pier.translate(
              b.x + b.rx * hw * side,
              b.y - soffitDepth - 0.9 - pierH * 0.5,
              b.z + b.rz * hw * side,
            );
            outputs.concreteGeoms.push(pier);
          }
        }
      }
    }

    // 8. Curved Modern Bridge Streetlights every 24m
    if (!isRail) {
      lampAccum += segLen;
      if (lampAccum >= 24 && outputs.lampPoleGeoms.length < 220) {
        lampAccum = 0;
        for (const side of [-1, 1]) {
          const lx = b.x + b.rx * side * (hw - 0.08);
          const lz = b.z + b.rz * side * (hw - 0.08);
          const pole = normalizeGeom(new THREE.CylinderGeometry(0.075, 0.11, 5.6, 8));
          if (pole) {
            pole.translate(lx, b.y + 2.8, lz);
            outputs.lampPoleGeoms.push(pole);
          }
          const arm = normalizeGeom(new THREE.BoxGeometry(0.14, 0.12, 1.25));
          if (arm) {
            arm.rotateY(Math.atan2(-b.rx * side, -b.rz * side));
            arm.translate(lx - b.rx * side * 0.55, b.y + 5.55, lz - b.rz * side * 0.55);
            outputs.lampPoleGeoms.push(arm);
          }
          const bulb = normalizeGeom(new THREE.BoxGeometry(0.28, 0.16, 0.48));
          if (bulb) {
            bulb.rotateY(Math.atan2(-b.rx * side, -b.rz * side));
            bulb.translate(lx - b.rx * side * 0.98, b.y + 5.45, lz - b.rz * side * 0.98);
            outputs.lampBulbGeoms.push(bulb);
          }
        }
      }
    }
  }

  // 9. Buried Concrete Abutments & Wing-Walls at Start and End (extending 6m down!)
  for (const endFrame of [frames[0], frames[frames.length - 1]]) {
    const ab = normalizeGeom(new THREE.BoxGeometry(deckWidth + 0.9, 6.2, 3.2));
    if (ab) {
      ab.rotateY(Math.atan2(endFrame.fx, endFrame.fz));
      ab.translate(endFrame.x, endFrame.y - 3.05, endFrame.z);
      outputs.concreteGeoms.push(ab);
    }
  }

  const makeGeo = (pos: number[], norm: number[], uv: number[]): THREE.BufferGeometry | null => {
    if (pos.length < 18) return null;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(norm, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    return g;
  };

  const cG = makeGeo(cPos, cNorm, cUv);
  if (cG) outputs.concreteGeoms.push(cG);
  const aG = makeGeo(aPos, aNorm, aUv);
  if (aG) outputs.deckAsphaltGeoms.push(aG);
  const sG = makeGeo(swPos, swNorm, swUv);
  if (sG) outputs.sidewalkGeoms.push(sG);
  const gG = makeGeo(gPos, gNorm, gUv);
  if (gG) outputs.guardrailGeoms.push(gG);
  outputs.bridgePaths.push(pts);
}
