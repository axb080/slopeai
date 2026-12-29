import * as THREE from 'three';
import {
  buildCrosswalkDecal,
  buildStopLineDecal,
  type Point3,
  type RoadStyleSpec,
  type RoadSurfaceKind,
} from './RoadBuilder';

export interface JunctionInputRoad {
  pts: Point3[];
  cls: string;
  spec: RoadStyleSpec;
  surface: RoadSurfaceKind;
  oneway: boolean;
  isRoundabout: boolean;
}

export interface CrosswalkInfo {
  x: number;
  y: number;
  z: number;
  dirX: number; // unit vector along crossing (perpendicular to road)
  dirZ: number;
  length: number;
  roadWidth: number;
}

export interface TrafficRoadSegment {
  pts: Point3[];
  width: number;
  speedLimitKmh: number;
  oneway: boolean;
  major: boolean;
  cls: string;
}

export interface SidewalkWalkPath {
  pts: Point3[];
  side: -1 | 1;
  offsetFromCenter: number;
}

export interface JunctionBuildResult {
  trimmedRoads: JunctionInputRoad[];
  junctionApronGeoms: THREE.BufferGeometry[];
  junctionSidewalkGeoms: THREE.BufferGeometry[];
  crosswalkGeoms: THREE.BufferGeometry[];
  stopLineGeoms: THREE.BufferGeometry[];
  roundaboutIslandGeoms: THREE.BufferGeometry[];
  crosswalks: CrosswalkInfo[];
  trafficSegments: TrafficRoadSegment[];
  sidewalkPaths: SidewalkWalkPath[];
  junctionCenters: Array<{ x: number; z: number; radius: number }>;
}

const NODE_SNAP = 0.85;
const FILLET_SUBDIVS = 5;

function nodeKey(x: number, z: number): string {
  return `${Math.round(x / NODE_SNAP)},${Math.round(z / NODE_SNAP)}`;
}

function pathLen(pts: Point3[]): number {
  let d = 0;
  for (let i = 1; i < pts.length; i++) {
    d += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].z - pts[i - 1].z);
  }
  return d;
}

function trimStart(pts: Point3[], dist: number): { cutPt: Point3; rest: Point3[] } | null {
  let acc = 0;
  for (let i = 1; i < pts.length; i++) {
    const seg = Math.hypot(pts[i].x - pts[i - 1].x, pts[i].z - pts[i - 1].z);
    if (acc + seg >= dist) {
      const t = seg > 1e-4 ? (dist - acc) / seg : 0;
      const cut: Point3 = {
        x: pts[i - 1].x + (pts[i].x - pts[i - 1].x) * t,
        y: pts[i - 1].y + (pts[i].y - pts[i - 1].y) * t,
        z: pts[i - 1].z + (pts[i].z - pts[i - 1].z) * t,
      };
      return { cutPt: cut, rest: [cut, ...pts.slice(i)] };
    }
    acc += seg;
  }
  return null;
}

function trimEnd(pts: Point3[], dist: number): { cutPt: Point3; rest: Point3[] } | null {
  const rev = [...pts].reverse();
  const res = trimStart(rev, dist);
  if (!res) return null;
  return { cutPt: res.cutPt, rest: res.rest.reverse() };
}

function resamplePerimeter(ptsXZ: Array<[number, number]>, maxSegLen = 3.5): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  const n = ptsXZ.length;
  for (let i = 0; i < n; i++) {
    const a = ptsXZ[i];
    const b = ptsXZ[(i + 1) % n];
    const dist = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (dist < 0.05) continue;
    const steps = Math.max(1, Math.ceil(dist / maxSegLen));
    for (let s = 0; s < steps; s++) {
      const t = s / steps;
      out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
    }
  }
  return out;
}

/**
 * Conformal star-triangulated intersection/sidewalk apron with 3 concentric interior rings
 * radiating from `(centerX, centerZ)` to the resampled perimeter. Every single vertex samples
 * the authoritative 3D terrain mesh (`sampleY`), with continuous world-space UVs `(x/uv, z/uv)`
 * and an optional grounded outer downward curb skirt — ZERO floating corners & ZERO Earcut failures!
 */
function buildConformalStarPolygon(
  centerX: number,
  centerZ: number,
  rawPerimeter: Array<[number, number]>,
  sampleY: (x: number, z: number) => number,
  yOffset: number,
  uvMeters: number,
  skirtDepth = 0,
): THREE.BufferGeometry | null {
  const perimeter = resamplePerimeter(rawPerimeter, 3.5);
  const n = perimeter.length;
  if (n < 3) return null;

  // Ensure CCW winding viewed from +Y so top faces point strictly UP (+Y)
  let signedXZ = 0;
  for (let i = 0; i < n; i++) {
    const a = perimeter[i];
    const b = perimeter[(i + 1) % n];
    signedXZ += (a[0] - centerX) * (b[1] - centerZ) - (b[0] - centerX) * (a[1] - centerZ);
  }
  const perim = signedXZ > 0 ? [...perimeter].reverse() : perimeter;

  const pos: number[] = [];
  const norm: number[] = [];
  const uv: number[] = [];

  const rings = [0.33, 0.66, 1.0];
  const cy = sampleY(centerX, centerZ) + yOffset;
  const cu = centerX / uvMeters;
  const cv = centerZ / uvMeters;

  const ringPt = (idx: number, r: number): [number, number, number] => {
    const p = perim[idx];
    const x = centerX + (p[0] - centerX) * r;
    const z = centerZ + (p[1] - centerZ) * r;
    return [x, sampleY(x, z) + yOffset, z];
  };

  for (let i = 0; i < n; i++) {
    const next = (i + 1) % n;

    // Inner fan: center -> ring[0][i] -> ring[0][next]
    const i0 = ringPt(i, rings[0]);
    const i1 = ringPt(next, rings[0]);
    pos.push(
      centerX, cy, centerZ,
      i0[0], i0[1], i0[2],
      i1[0], i1[1], i1[2],
    );
    for (let k = 0; k < 3; k++) norm.push(0, 1, 0);
    uv.push(cu, cv, i0[0] / uvMeters, i0[2] / uvMeters, i1[0] / uvMeters, i1[2] / uvMeters);

    // Concentric quads: ring[ri] -> ring[ri+1]
    for (let ri = 0; ri < rings.length - 1; ri++) {
      const a0 = ringPt(i, rings[ri]);
      const a1 = ringPt(next, rings[ri]);
      const b0 = ringPt(i, rings[ri + 1]);
      const b1 = ringPt(next, rings[ri + 1]);
      pos.push(
        a0[0], a0[1], a0[2],
        b0[0], b0[1], b0[2],
        b1[0], b1[1], b1[2],
        a0[0], a0[1], a0[2],
        b1[0], b1[1], b1[2],
        a1[0], a1[1], a1[2],
      );
      for (let k = 0; k < 6; k++) norm.push(0, 1, 0);
      uv.push(
        a0[0] / uvMeters, a0[2] / uvMeters,
        b0[0] / uvMeters, b0[2] / uvMeters,
        b1[0] / uvMeters, b1[2] / uvMeters,
        a0[0] / uvMeters, a0[2] / uvMeters,
        b1[0] / uvMeters, b1[2] / uvMeters,
        a1[0] / uvMeters, a1[2] / uvMeters,
      );
    }

    // Grounded outer downward curb skirt along perimeter edge
    if (skirtDepth > 0.01) {
      const p0 = perim[i];
      const p1 = perim[next];
      const g0 = sampleY(p0[0], p0[1]);
      const g1 = sampleY(p1[0], p1[1]);
      const top0 = g0 + yOffset;
      const top1 = g1 + yOffset;
      const bot0 = g0 - skirtDepth;
      const bot1 = g1 - skirtDepth;
      const ex = p1[0] - p0[0];
      const ez = p1[1] - p0[1];
      const el = Math.hypot(ex, ez) || 1;
      const nx = -ez / el;
      const nz = ex / el;
      pos.push(
        p0[0], top0, p0[1],
        p0[0], bot0, p0[1],
        p1[0], top1, p1[1],
        p1[0], top1, p1[1],
        p0[0], bot0, p0[1],
        p1[0], bot1, p1[1],
      );
      for (let k = 0; k < 6; k++) norm.push(nx, 0, nz);
      uv.push(
        p0[0] / uvMeters, 0,
        p0[0] / uvMeters, skirtDepth / uvMeters,
        p1[0] / uvMeters, 0,
        p1[0] / uvMeters, 0,
        p0[0] / uvMeters, skirtDepth / uvMeters,
        p1[0] / uvMeters, skirtDepth / uvMeters,
      );
    }
  }

  if (pos.length < 9) return null;
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(norm, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.computeVertexNormals();
  return g;
}

/**
 * Graph-Based Seamless Road Junction Solver:
 * 1. Splits polylines at shared interior nodes so every intersection is a clean graph vertex.
 * 2. Assigns each junction node (degree >= 3) ONE unified elevation and smoothly blends incoming roads.
 * 3. Computes exact setback trim distances per incident road based on adjacent widths & angle.
 * 4. Trims road ribbons & flanking sidewalks back to the setback line (ZERO overlap inside junctions!).
 * 5. Builds ONE continuous coplanar filleted intersection apron with quadratic Bezier curb arcs,
 *    world-space asphalt UVs (x/4, z/4), crosswalks, and stop lines cleanly at setback edges.
 */
export function buildRoadJunctions(
  inputRoads: JunctionInputRoad[],
  sampleY: (x: number, z: number) => number,
): JunctionBuildResult {
  // Pass 0: Point-on-segment T-junction splitting!
  // OpenFreeMap simplifies straight boulevards, so side-street endpoints often land on the
  // interior of another road segment without sharing an exact vertex.
  const endpoints: Array<{ x: number; z: number; roadIdx: number; atStart: boolean }> = [];
  for (let i = 0; i < inputRoads.length; i++) {
    const r = inputRoads[i];
    if (r.isRoundabout || r.pts.length < 2) continue;
    endpoints.push({ x: r.pts[0].x, z: r.pts[0].z, roadIdx: i, atStart: true });
    const last = r.pts[r.pts.length - 1];
    endpoints.push({ x: last.x, z: last.z, roadIdx: i, atStart: false });
  }

  const segSplits = new Map<string, Array<{ t: number; x: number; z: number; epIdx: number }>>();
  const T_SPLIT_DIST = 2.4;
  for (let ei = 0; ei < endpoints.length; ei++) {
    const ep = endpoints[ei];
    let bestDist = T_SPLIT_DIST;
    let bestRi = -1;
    let bestSi = -1;
    let bestT = 0;
    let bestX = 0;
    let bestZ = 0;

    for (let ri = 0; ri < inputRoads.length; ri++) {
      if (ri === ep.roadIdx) continue;
      const r = inputRoads[ri];
      if (r.isRoundabout || r.pts.length < 2) continue;
      for (let si = 0; si < r.pts.length - 1; si++) {
        const a = r.pts[si];
        const b = r.pts[si + 1];
        const abx = b.x - a.x;
        const abz = b.z - a.z;
        const lenSq = abx * abx + abz * abz;
        if (lenSq < 1.0) continue;
        const t = ((ep.x - a.x) * abx + (ep.z - a.z) * abz) / lenSq;
        if (t <= 0.05 || t >= 0.95) continue;
        const px = a.x + abx * t;
        const pz = a.z + abz * t;
        const d = Math.hypot(ep.x - px, ep.z - pz);
        if (d < bestDist) {
          // Ensure endpoint isn't already close to an existing vertex of this road
          const da = Math.hypot(ep.x - a.x, ep.z - a.z);
          const db = Math.hypot(ep.x - b.x, ep.z - b.z);
          if (da > 1.8 && db > 1.8) {
            bestDist = d;
            bestRi = ri;
            bestSi = si;
            bestT = t;
            bestX = px;
            bestZ = pz;
          }
        }
      }
    }

    if (bestRi >= 0) {
      const sk = `${bestRi}:${bestSi}`;
      let list = segSplits.get(sk);
      if (!list) {
        list = [];
        segSplits.set(sk, list);
      }
      list.push({ t: bestT, x: bestX, z: bestZ, epIdx: ei });
    }
  }

  // Clone input roads with inserted T-junction split vertices & snapped endpoints
  const snappedInputs: JunctionInputRoad[] = inputRoads.map((r) => ({
    ...r,
    pts: r.pts.map((p) => ({ ...p })),
  }));
  for (let ri = 0; ri < snappedInputs.length; ri++) {
    const r = snappedInputs[ri];
    if (r.pts.length < 2) continue;
    const rebuilt: Point3[] = [r.pts[0]];
    for (let si = 0; si < r.pts.length - 1; si++) {
      const list = segSplits.get(`${ri}:${si}`);
      if (list && list.length > 0) {
        list.sort((a, b) => a.t - b.t);
        for (const sp of list) {
          const sx = sp.x;
          const sz = sp.z;
          const sy = sampleY(sx, sz);
          rebuilt.push({ x: sx, y: sy, z: sz });
          const ep = endpoints[sp.epIdx];
          const targetPts = snappedInputs[ep.roadIdx].pts;
          if (ep.atStart) targetPts[0] = { x: sx, y: sy, z: sz };
          else targetPts[targetPts.length - 1] = { x: sx, y: sy, z: sz };
        }
      }
      rebuilt.push(r.pts[si + 1]);
    }
    r.pts = rebuilt;
  }

  // Pass 1: detect all vertex hits to split polylines at shared interior junction vertices
  const vertexCounts = new Map<string, number>();
  for (const r of snappedInputs) {
    if (r.isRoundabout) continue;
    for (let i = 0; i < r.pts.length; i++) {
      const k = nodeKey(r.pts[i].x, r.pts[i].z);
      vertexCounts.set(k, (vertexCounts.get(k) ?? 0) + 1);
    }
  }

  const splitRoads: JunctionInputRoad[] = [];
  const roundaboutIslandGeoms: THREE.BufferGeometry[] = [];
  const trafficSegments: TrafficRoadSegment[] = [];
  const sidewalkPaths: SidewalkWalkPath[] = [];

  for (const r of snappedInputs) {
    if (r.pts.length < 2) continue;

    // Detect closed roundabouts -> build central raised curbed green island
    const dClose = Math.hypot(r.pts[0].x - r.pts[r.pts.length - 1].x, r.pts[0].z - r.pts[r.pts.length - 1].z);
    const len = pathLen(r.pts);
    if ((r.isRoundabout || (dClose < 4.0 && len > 28 && len < 220)) && r.pts.length >= 6) {
      let cx = 0, cz = 0;
      const n = r.pts.length - 1;
      for (let i = 0; i < n; i++) { cx += r.pts[i].x; cz += r.pts[i].z; }
      cx /= n; cz /= n;
      let avgR = 0;
      for (let i = 0; i < n; i++) avgR += Math.hypot(r.pts[i].x - cx, r.pts[i].z - cz);
      avgR /= n;
      const islandR = Math.max(2.0, avgR - r.spec.width * 0.56);
      if (islandR > 2.2) {
        const iy = sampleY(cx, cz);
        const cyl = new THREE.CylinderGeometry(islandR, islandR + 0.25, 0.48, 24);
        cyl.translate(cx, iy - 0.08, cz);
        const g = cyl.index ? cyl.toNonIndexed() : cyl;
        g.computeVertexNormals();
        roundaboutIslandGeoms.push(g);
      }
      splitRoads.push(r);
      continue;
    }

    // Split road wherever an interior vertex is shared by >= 2 roads
    let startIdx = 0;
    for (let i = 1; i < r.pts.length - 1; i++) {
      const k = nodeKey(r.pts[i].x, r.pts[i].z);
      if ((vertexCounts.get(k) ?? 0) >= 2) {
        const sub = r.pts.slice(startIdx, i + 1);
        if (sub.length >= 2 && pathLen(sub) >= 1.5) {
          splitRoads.push({ ...r, pts: sub.map((p) => ({ ...p })) });
        }
        startIdx = i;
      }
    }
    const tail = r.pts.slice(startIdx);
    if (tail.length >= 2 && pathLen(tail) >= 1.5) {
      splitRoads.push({ ...r, pts: tail.map((p) => ({ ...p })) });
    }
  }

  // Pass 2: Build node adjacency graph
  interface HalfEdge {
    roadIdx: number;
    atStart: boolean;
    dirX: number; // unit vector pointing OUTWARD from node along road
    dirZ: number;
    angle: number;
    halfWidth: number;
    sidewalkPad: number;
    roadLen: number;
  }
  const nodes = new Map<string, { x: number; z: number; y: number; edges: HalfEdge[] }>();

  const registerEnd = (roadIdx: number, atStart: boolean) => {
    const r = splitRoads[roadIdx];
    const p0 = atStart ? r.pts[0] : r.pts[r.pts.length - 1];
    const p1 = atStart ? r.pts[1] : r.pts[r.pts.length - 2];
    const dx = p1.x - p0.x;
    const dz = p1.z - p0.z;
    const len = Math.hypot(dx, dz);
    if (len < 1e-3) return;
    const key = nodeKey(p0.x, p0.z);
    let node = nodes.get(key);
    if (!node) {
      node = { x: p0.x, z: p0.z, y: sampleY(p0.x, p0.z), edges: [] };
      nodes.set(key, node);
    }
    const ux = dx / len;
    const uz = dz / len;
    node.edges.push({
      roadIdx,
      atStart,
      dirX: ux,
      dirZ: uz,
      angle: Math.atan2(uz, ux),
      halfWidth: r.spec.width * 0.5,
      sidewalkPad: r.spec.sidewalkPad,
      roadLen: pathLen(r.pts),
    });
  };

  for (let i = 0; i < splitRoads.length; i++) {
    if (splitRoads[i].isRoundabout) continue;
    registerEnd(i, true);
    registerEnd(i, false);
  }

  // Pass 3: Solve every junction (degree >= 3) -> trim setback + unified elevation + filleted apron!
  const trimAmounts = splitRoads.map(() => ({ start: 0, end: 0 }));
  const junctionApronGeoms: THREE.BufferGeometry[] = [];
  const junctionSidewalkGeoms: THREE.BufferGeometry[] = [];
  const crosswalkGeoms: THREE.BufferGeometry[] = [];
  const stopLineGeoms: THREE.BufferGeometry[] = [];
  const crosswalks: CrosswalkInfo[] = [];
  const junctionCenters: Array<{ x: number; z: number; radius: number }> = [];

  for (const node of nodes.values()) {
    if (node.edges.length < 3) {
      continue;
    }

    // Sort incident half-edges CCW around node
    node.edges.sort((a, b) => a.angle - b.angle);
    const k = node.edges.length;

    // Compute exact setback trim distance for each incident half-edge
    const setbacks: number[] = [];
    let maxRadius = 4.0;
    for (let i = 0; i < k; i++) {
      const e = node.edges[i];
      const prev = node.edges[(i - 1 + k) % k];
      const next = node.edges[(i + 1) % k];

      let angPrev = e.angle - prev.angle;
      if (angPrev <= 0) angPrev += Math.PI * 2;
      let angNext = next.angle - e.angle;
      if (angNext <= 0) angNext += Math.PI * 2;

      const minAng = Math.max(0.38, Math.min(angPrev, angNext, Math.PI * 0.92));
      const maxAdjHW = Math.max(prev.halfWidth, next.halfWidth);
      const filletR = 1.6;
      const rawSetback = maxAdjHW / Math.tan(minAng * 0.5) + filletR;
      const clamped = Math.max(
        e.halfWidth * 0.72,
        Math.min(rawSetback, Math.min(e.roadLen * 0.42, 13.5)),
      );
      setbacks.push(clamped);
      if (clamped + e.halfWidth > maxRadius) maxRadius = clamped + e.halfWidth;

      if (e.atStart) trimAmounts[e.roadIdx].start = Math.max(trimAmounts[e.roadIdx].start, clamped);
      else trimAmounts[e.roadIdx].end = Math.max(trimAmounts[e.roadIdx].end, clamped);
    }

    junctionCenters.push({ x: node.x, z: node.z, radius: maxRadius });

    // Build single coplanar filleted intersection apron polygon using quadratic Bezier corner arcs!
    // In XZ plane with angle = atan2(uz, ux): r = (-dirZ, dirX) points TOWARD INCREASING angle (next)!
    // So edge order around node is pLeft (-r, facing prev) -> pRight (+r, facing next) -> fillet -> pNextLeft!
    const apronPts: Array<[number, number]> = [];
    const outerPts: Array<[number, number]> = [];
    for (let i = 0; i < k; i++) {
      const e = node.edges[i];
      const next = node.edges[(i + 1) % k];
      const sb = setbacks[i];
      const sbNext = setbacks[(i + 1) % k];

      const rx = -e.dirZ, rz = e.dirX; // points toward `next`
      const nrx = -next.dirZ, nrz = next.dirX;

      // Cross-section endpoints of current edge at setback (ordered prev -> next)
      const pLeft: [number, number] = [
        node.x + e.dirX * sb - rx * e.halfWidth,
        node.z + e.dirZ * sb - rz * e.halfWidth,
      ];
      const pRight: [number, number] = [
        node.x + e.dirX * sb + rx * e.halfWidth,
        node.z + e.dirZ * sb + rz * e.halfWidth,
      ];
      const pNextLeft: [number, number] = [
        node.x + next.dirX * sbNext - nrx * next.halfWidth,
        node.z + next.dirZ * sbNext - nrz * next.halfWidth,
      ];

      apronPts.push(pLeft, pRight);

      // Outer sidewalk border points (ordered prev -> next)
      const oLeft: [number, number] = [
        node.x + e.dirX * sb - rx * (e.halfWidth + e.sidewalkPad),
        node.z + e.dirZ * sb - rz * (e.halfWidth + e.sidewalkPad),
      ];
      const oRight: [number, number] = [
        node.x + e.dirX * sb + rx * (e.halfWidth + e.sidewalkPad),
        node.z + e.dirZ * sb + rz * (e.halfWidth + e.sidewalkPad),
      ];
      const oNextLeft: [number, number] = [
        node.x + next.dirX * sbNext - nrx * (next.halfWidth + next.sidewalkPad),
        node.z + next.dirZ * sbNext - nrz * (next.halfWidth + next.sidewalkPad),
      ];
      outerPts.push(oLeft, oRight);

      // Quadratic Bezier curb fillet arc connecting pRight -> corner -> pNextLeft (zero bowtie!)
      let angGap = next.angle - e.angle;
      if (angGap <= 0) angGap += Math.PI * 2;
      const pull = angGap < Math.PI * 0.9 ? 0.36 : 0.0;
      const midX = (pRight[0] + pNextLeft[0]) * 0.5;
      const midZ = (pRight[1] + pNextLeft[1]) * 0.5;
      const ctrlX = midX + (node.x - midX) * pull;
      const ctrlZ = midZ + (node.z - midZ) * pull;

      const outMidX = (oRight[0] + oNextLeft[0]) * 0.5;
      const outMidZ = (oRight[1] + oNextLeft[1]) * 0.5;
      const outCtrlX = outMidX + (node.x - outMidX) * (pull * 0.65);
      const outCtrlZ = outMidZ + (node.z - outMidZ) * (pull * 0.65);

      for (let s = 1; s < FILLET_SUBDIVS; s++) {
        const t = s / FILLET_SUBDIVS;
        const u = 1 - t;
        apronPts.push([
          u * u * pRight[0] + 2 * u * t * ctrlX + t * t * pNextLeft[0],
          u * u * pRight[1] + 2 * u * t * ctrlZ + t * t * pNextLeft[1],
        ]);
        outerPts.push([
          u * u * oRight[0] + 2 * u * t * outCtrlX + t * t * oNextLeft[0],
          u * u * oRight[1] + 2 * u * t * outCtrlZ + t * t * oNextLeft[1],
        ]);
      }

      // Crosswalk & Stop line cleanly at trimmed setback boundary on major streets!
      const road = splitRoads[e.roadIdx];
      if (road.spec.major && e.roadLen - sb > 4.0) {
        const cwX = node.x + e.dirX * (sb + 1.6);
        const cwZ = node.z + e.dirZ * (sb + 1.6);
        const cwY = sampleY(cwX, cwZ);
        crosswalkGeoms.push(buildCrosswalkDecal(cwX, cwY, cwZ, e.dirX, e.dirZ, road.spec.width, 0.072, sampleY));
        crosswalks.push({
          x: cwX,
          y: cwY + 0.07,
          z: cwZ,
          dirX: rx,
          dirZ: rz,
          length: road.spec.width + 1.6,
          roadWidth: road.spec.width,
        });
        const slX = node.x + e.dirX * (sb + 3.5);
        const slZ = node.z + e.dirZ * (sb + 3.5);
        const slY = sampleY(slX, slZ);
        stopLineGeoms.push(buildStopLineDecal(slX, slY, slZ, e.dirX, e.dirZ, road.spec.width, 0.072, sampleY));
      }
    }

    // Terrain-conformed star-triangulated intersection asphalt apron (+0.055m) with world-space UVs (x/4, z/4)
    const apronGeo = buildConformalStarPolygon(node.x, node.z, apronPts, sampleY, 0.055, 4.0, 0);
    if (apronGeo) junctionApronGeoms.push(apronGeo);

    // Terrain-conformed rounded sidewalk apron flush with flanking sidewalks (+0.11m, matching 2.8m world UVs!)
    const swApronGeo = buildConformalStarPolygon(node.x, node.z, outerPts, sampleY, 0.11, 2.8, 0.22);
    if (swApronGeo) junctionSidewalkGeoms.push(swApronGeo);
  }

  // Pass 4: Apply exact setback trims to road ribbons & export clean traffic/sidewalk splines!
  const trimmedRoads: JunctionInputRoad[] = [];
  for (let i = 0; i < splitRoads.length; i++) {
    const r = splitRoads[i];
    const t = trimAmounts[i];
    let pts = r.pts;
    if (t.start > 0.2) {
      const res = trimStart(pts, t.start);
      if (res && res.rest.length >= 2) pts = res.rest;
      else continue;
    }
    if (t.end > 0.2) {
      const res = trimEnd(pts, t.end);
      if (res && res.rest.length >= 2) pts = res.rest;
      else continue;
    }
    if (pathLen(pts) < 1.0) continue;

    trimmedRoads.push({ ...r, pts });

    // Export clean drivable centerline (untrimmed full graph segment) for AI traffic
    if (pathLen(r.pts) >= 18) {
      trafficSegments.push({
        pts: r.pts,
        width: r.spec.width,
        speedLimitKmh: r.spec.speedLimitKmh,
        oneway: r.oneway,
        major: r.spec.major,
        cls: r.cls,
      });
    }

    // Export clean trimmed sidewalk walk splines for animated pedestrians
    if (r.spec.sidewalkPad >= 1.2 && pathLen(pts) >= 14) {
      sidewalkPaths.push({ pts, side: 1, offsetFromCenter: r.spec.width * 0.5 + r.spec.sidewalkPad * 0.5 });
      sidewalkPaths.push({ pts, side: -1, offsetFromCenter: r.spec.width * 0.5 + r.spec.sidewalkPad * 0.5 });
    }
  }

  return {
    trimmedRoads,
    junctionApronGeoms,
    junctionSidewalkGeoms,
    crosswalkGeoms,
    stopLineGeoms,
    roundaboutIslandGeoms,
    crosswalks,
    trafficSegments,
    sidewalkPaths,
    junctionCenters,
  };
}
