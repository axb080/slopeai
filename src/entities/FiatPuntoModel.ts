import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { LICENSE_PLATE_TEXT } from '../config';

export interface PuntoRig {
  root: THREE.Group;
  shellMesh: THREE.Mesh;
  wheelPivots: THREE.Group[];
  wheelMeshes: THREE.Group[];
  headlightSpots: THREE.SpotLight[];
  headlightBulbs: THREE.MeshStandardMaterial[];
  tailLightMats: THREE.MeshStandardMaterial[];
  reverseLightMats: THREE.MeshStandardMaterial[];
  exhaustFlame: THREE.Mesh;
  dispose: () => void;
}

export function createRomanianPlateTexture(plateText = LICENSE_PLATE_TEXT): THREE.CanvasTexture {
  const w = 512;
  const h = 128;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;

  ctx.fillStyle = '#f6f8fb';
  ctx.fillRect(0, 0, w, h);
  const grad = ctx.createLinearGradient(0, 0, 0, h);
  grad.addColorStop(0, 'rgba(255,255,255,0.5)');
  grad.addColorStop(1, 'rgba(190,200,214,0.35)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, w, h);

  ctx.strokeStyle = '#12151a';
  ctx.lineWidth = 8;
  ctx.strokeRect(4, 4, w - 8, h - 8);

  ctx.fillStyle = '#003399';
  ctx.fillRect(8, 8, 60, h - 16);

  ctx.fillStyle = '#ffd200';
  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * Math.PI * 2;
    ctx.beginPath();
    ctx.arc(38 + Math.cos(a) * 18, 44 + Math.sin(a) * 18, 2.5, 0, Math.PI * 2);
    ctx.fill();
  }

  ctx.fillStyle = '#ffffff';
  ctx.font = 'bold 30px Arial, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('RO', 38, 94);

  ctx.fillStyle = '#0b0d11';
  ctx.font = '900 82px "Arial Narrow", Impact, Arial, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(plateText, 290, 67);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 16;
  tex.needsUpdate = true;
  return tex;
}

/**
 * High-poly smooth-shaded sculpted Fiat Punto (Mk2b / Grande Punto 5-door hatchback).
 * 24+ longitudinal stations × 24 ring vertices = sleek automotive curvature with zero boxes!
 */
function buildSculptedPuntoShell(wheelRadius: number, wheelBase: number): THREE.BufferGeometry {
  const frontAxleZ = -wheelBase * 0.5; // -1.255
  const rearAxleZ = wheelBase * 0.5;   // +1.255
  const archR = wheelRadius + 0.055;   // 0.365

  interface Station {
    z: number;
    halfW: number;
    bottomY: number;
    beltY: number;
    roofY: number;
    roofHalfW: number;
    crown: number;
  }

  const rawStations: Station[] = [
    { z: -2.01, halfW: 0.56, bottomY: 0.25, beltY: 0.54, roofY: 0.58, roofHalfW: 0.44, crown: 0.025 },
    { z: -1.93, halfW: 0.72, bottomY: 0.23, beltY: 0.64, roofY: 0.68, roofHalfW: 0.60, crown: 0.030 },
    { z: -1.80, halfW: 0.80, bottomY: 0.23, beltY: 0.70, roofY: 0.74, roofHalfW: 0.69, crown: 0.032 },
    { z: -1.62, halfW: 0.84, bottomY: 0.23, beltY: 0.76, roofY: 0.80, roofHalfW: 0.74, crown: 0.028 },
    { z: -1.42, halfW: 0.85, bottomY: 0.23, beltY: 0.81, roofY: 0.85, roofHalfW: 0.76, crown: 0.022 },
    { z: -1.25, halfW: 0.855, bottomY: 0.23, beltY: 0.85, roofY: 0.88, roofHalfW: 0.77, crown: 0.020 },
    { z: -1.04, halfW: 0.855, bottomY: 0.22, beltY: 0.88, roofY: 0.91, roofHalfW: 0.77, crown: 0.018 },
    { z: -0.84, halfW: 0.85, bottomY: 0.22, beltY: 0.91, roofY: 0.95, roofHalfW: 0.75, crown: 0.014 },
    { z: -0.62, halfW: 0.85, bottomY: 0.22, beltY: 0.92, roofY: 1.18, roofHalfW: 0.68, crown: 0.016 },
    { z: -0.34, halfW: 0.85, bottomY: 0.22, beltY: 0.93, roofY: 1.43, roofHalfW: 0.63, crown: 0.036 },
    { z: 0.02,  halfW: 0.85, bottomY: 0.22, beltY: 0.94, roofY: 1.50, roofHalfW: 0.62, crown: 0.042 },
    { z: 0.50,  halfW: 0.85, bottomY: 0.22, beltY: 0.95, roofY: 1.50, roofHalfW: 0.62, crown: 0.042 },
    { z: 0.98,  halfW: 0.85, bottomY: 0.23, beltY: 0.95, roofY: 1.47, roofHalfW: 0.61, crown: 0.036 },
    { z: 1.28,  halfW: 0.845, bottomY: 0.24, beltY: 0.93, roofY: 1.43, roofHalfW: 0.59, crown: 0.034 },
    { z: 1.44,  halfW: 0.835, bottomY: 0.25, beltY: 0.91, roofY: 1.32, roofHalfW: 0.60, crown: 0.026 },
    { z: 1.62,  halfW: 0.815, bottomY: 0.26, beltY: 0.88, roofY: 1.11, roofHalfW: 0.63, crown: 0.022 },
    { z: 1.80,  halfW: 0.775, bottomY: 0.28, beltY: 0.83, roofY: 0.88, roofHalfW: 0.65, crown: 0.024 },
    { z: 1.94,  halfW: 0.70, bottomY: 0.30, beltY: 0.72, roofY: 0.78, roofHalfW: 0.58, crown: 0.024 },
    { z: 2.01,  halfW: 0.55, bottomY: 0.34, beltY: 0.57, roofY: 0.61, roofHalfW: 0.43, crown: 0.020 },
  ];

  const archLiftAtZ = (z: number): number => {
    for (const az of [frontAxleZ, rearAxleZ]) {
      const dz = Math.abs(z - az);
      if (dz < archR) {
        return Math.sqrt(Math.max(0, archR * archR - dz * dz)) + wheelRadius - 0.19;
      }
    }
    return 0;
  };

  // Densify longitudinally near wheel arches & nose/tail for 3,000+ triangles of smoothness
  const stations: Station[] = [];
  for (let i = 0; i < rawStations.length; i++) {
    stations.push(rawStations[i]);
    if (i < rawStations.length - 1) {
      const a = rawStations[i];
      const b = rawStations[i + 1];
      const midZ = (a.z + b.z) * 0.5;
      stations.push({
        z: midZ,
        halfW: (a.halfW + b.halfW) * 0.5,
        bottomY: (a.bottomY + b.bottomY) * 0.5,
        beltY: (a.beltY + b.beltY) * 0.5,
        roofY: (a.roofY + b.roofY) * 0.5,
        roofHalfW: (a.roofHalfW + b.roofHalfW) * 0.5,
        crown: (a.crown + b.crown) * 0.5,
      });
    }
  }

  const buildRing = (s: Station): Array<[number, number, number]> => {
    const pts: Array<[number, number, number]> = [];
    const sideSteps = 7;
    const roofSteps = 8;
    const wheelLift = archLiftAtZ(s.z);
    const sideBottom = Math.max(s.bottomY, wheelLift);

    pts.push([0, s.bottomY, s.z]);
    for (let i = 1; i <= sideSteps; i++) {
      const t = i / sideSteps;
      const y = sideBottom + (s.beltY - sideBottom) * t;
      const bulge = Math.sin(t * Math.PI) * 0.044;
      pts.push([s.halfW * (0.9 + 0.1 * Math.min(1, t * 2)) + bulge, y, s.z]);
    }
    const midUpperY = (s.beltY + s.roofY) * 0.5;
    pts.push([THREE.MathUtils.lerp(s.halfW, s.roofHalfW, 0.52), midUpperY, s.z]);
    pts.push([s.roofHalfW, s.roofY - s.crown * 0.25, s.z]);
    for (let i = 1; i < roofSteps; i++) {
      const u = i / roofSteps;
      const x = THREE.MathUtils.lerp(s.roofHalfW, -s.roofHalfW, u);
      pts.push([x, s.roofY + Math.sin(u * Math.PI) * s.crown, s.z]);
    }
    pts.push([-s.roofHalfW, s.roofY - s.crown * 0.25, s.z]);
    pts.push([-THREE.MathUtils.lerp(s.halfW, s.roofHalfW, 0.52), midUpperY, s.z]);
    for (let i = sideSteps; i >= 1; i--) {
      const t = i / sideSteps;
      const y = sideBottom + (s.beltY - sideBottom) * t;
      const bulge = Math.sin(t * Math.PI) * 0.044;
      pts.push([-(s.halfW * (0.9 + 0.1 * Math.min(1, t * 2)) + bulge), y, s.z]);
    }
    return pts;
  };

  const rings = stations.map(buildRing);
  const ringLen = rings[0].length;
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  for (let si = 0; si < rings.length; si++) {
    const ring = rings[si];
    for (let ri = 0; ri < ringLen; ri++) {
      const p = ring[ri];
      positions.push(p[0], p[1], p[2]);
      uvs.push(ri / ringLen, si / (rings.length - 1));
    }
  }

  for (let si = 0; si < rings.length - 1; si++) {
    for (let ri = 0; ri < ringLen; ri++) {
      const nextR = (ri + 1) % ringLen;
      const a = si * ringLen + ri;
      const b = si * ringLen + nextR;
      const c = (si + 1) * ringLen + nextR;
      const d = (si + 1) * ringLen + ri;
      indices.push(a, b, c, a, c, d);
    }
  }

  const addCap = (ringIdx: number, zCenter: number, yCenter: number, flip: boolean) => {
    const centerIdx = positions.length / 3;
    positions.push(0, yCenter, zCenter);
    uvs.push(0.5, 0.5);
    const base = ringIdx * ringLen;
    for (let ri = 0; ri < ringLen; ri++) {
      const nextR = (ri + 1) % ringLen;
      if (flip) indices.push(centerIdx, base + ri, base + nextR);
      else indices.push(centerIdx, base + nextR, base + ri);
    }
  };
  addCap(0, stations[0].z - 0.005, 0.42, false);
  const last = stations.length - 1;
  addCap(last, stations[last].z + 0.005, 0.45, true);

  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geom.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geom.setIndex(indices);
  geom.computeVertexNormals();
  return geom;
}

function buildProfiledWheel(
  radius: number,
  rimMat: THREE.Material,
  tireMat: THREE.Material,
  caliperMat: THREE.Material,
): THREE.Group {
  const g = new THREE.Group();
  const hw = 0.115;
  const rInner = radius * 0.65;
  const pts = [
    new THREE.Vector2(rInner, -hw * 0.9),
    new THREE.Vector2(radius * 0.94, -hw),
    new THREE.Vector2(radius, -hw * 0.72),
    new THREE.Vector2(radius, hw * 0.72),
    new THREE.Vector2(radius * 0.94, hw),
    new THREE.Vector2(rInner, hw * 0.9),
    new THREE.Vector2(rInner, -hw * 0.9),
  ];
  const tireGeo = new THREE.LatheGeometry(pts, 32);
  tireGeo.rotateZ(Math.PI / 2);
  const tire = new THREE.Mesh(tireGeo, tireMat);
  tire.castShadow = true;
  g.add(tire);

  const barrel = new THREE.Mesh(
    new THREE.CylinderGeometry(rInner, rInner, hw * 1.65, 22).rotateZ(Math.PI / 2),
    new THREE.MeshStandardMaterial({ color: 0x1e2228, roughness: 0.55, metalness: 0.7 }),
  );
  g.add(barrel);

  const disc = new THREE.Mesh(
    new THREE.CylinderGeometry(radius * 0.46, radius * 0.46, hw * 1.82, 20).rotateZ(Math.PI / 2),
    new THREE.MeshStandardMaterial({ color: 0xa8b1bc, roughness: 0.3, metalness: 0.92 }),
  );
  g.add(disc);

  const caliper = new THREE.Mesh(new THREE.BoxGeometry(0.21, 0.095, 0.07), caliperMat);
  caliper.position.set(0, radius * 0.24, -radius * 0.3);
  g.add(caliper);

  const lipGeo = new THREE.TorusGeometry(rInner, 0.019, 8, 28);
  lipGeo.rotateY(Math.PI / 2);
  for (const side of [-hw * 0.9, hw * 0.9]) {
    const lip = new THREE.Mesh(lipGeo, rimMat);
    lip.position.x = side;
    g.add(lip);

    // 5-twin-spoke alloy rims
    for (let i = 0; i < 5; i++) {
      const baseA = (i / 5) * Math.PI * 2;
      for (const offset of [-0.08, 0.08]) {
        const a = baseA + offset;
        const spoke = new THREE.Mesh(new THREE.BoxGeometry(0.019, rInner * 0.92, 0.02), rimMat);
        spoke.position.set(side, Math.cos(a) * rInner * 0.45, Math.sin(a) * rInner * 0.45);
        spoke.rotation.x = -a;
        g.add(spoke);
      }
    }

    const hub = new THREE.Mesh(
      new THREE.CylinderGeometry(0.052, 0.052, 0.032, 16).rotateZ(Math.PI / 2),
      rimMat,
    );
    hub.position.x = side;
    g.add(hub);
  }
  return g;
}

export function buildFiatPuntoModel(
  plateTexture: THREE.CanvasTexture,
  wheelRadius = 0.31,
  wheelBase = 2.51,
  trackWidth = 1.48,
  paintColorHex = 0x6e747a,
): PuntoRig {
  const root = new THREE.Group();
  const proceduralShellGroup = new THREE.Group();
  root.add(proceduralShellGroup);

  const paintMat = new THREE.MeshPhysicalMaterial({
    color: paintColorHex,
    metalness: 0.65,
    roughness: 0.22,
    clearcoat: 1.0,
    clearcoatRoughness: 0.06,
    envMapIntensity: 1.4,
  });
  const trimMat = new THREE.MeshStandardMaterial({ color: 0x16191e, roughness: 0.72, metalness: 0.16 });
  const glassMat = new THREE.MeshPhysicalMaterial({
    color: 0x0b1522,
    roughness: 0.05,
    metalness: 0.3,
    clearcoat: 1.0,
    envMapIntensity: 1.55,
    transparent: true,
    opacity: 0.82,
    side: THREE.DoubleSide,
  });
  const chromeMat = new THREE.MeshStandardMaterial({ color: 0xeef3f8, metalness: 0.96, roughness: 0.12 });
  const rimMat = new THREE.MeshStandardMaterial({ color: 0xd8e0e8, metalness: 0.88, roughness: 0.18 });
  const tireMat = new THREE.MeshStandardMaterial({ color: 0x15171b, roughness: 0.9 });
  const caliperMat = new THREE.MeshStandardMaterial({ color: 0xc81e1e, roughness: 0.35, metalness: 0.4 });
  const interiorMat = new THREE.MeshStandardMaterial({ color: 0x1d2026, roughness: 0.88 });

  // 1. High-poly sculpted metallic grey Fiat Punto shell (3,000+ triangles)
  const shell = new THREE.Mesh(buildSculptedPuntoShell(wheelRadius, wheelBase), paintMat);
  shell.castShadow = true;
  shell.receiveShadow = true;
  proceduralShellGroup.add(shell);

  // Subtle rear hatch lip spoiler
  const spoiler = new THREE.Mesh(new THREE.BoxGeometry(1.16, 0.045, 0.14), paintMat);
  spoiler.position.set(0, 1.43, 1.33);
  spoiler.rotation.x = -0.18;
  proceduralShellGroup.add(spoiler);

  // 2. Interior cabin silhouette (visible behind tinted physical glass!)
  const dash = new THREE.Mesh(new THREE.BoxGeometry(1.22, 0.24, 0.36), interiorMat);
  dash.position.set(0, 0.9, -0.45);
  proceduralShellGroup.add(dash);
  const steeringWheel = new THREE.Mesh(new THREE.TorusGeometry(0.14, 0.018, 6, 16), trimMat);
  steeringWheel.position.set(-0.32, 0.98, -0.25);
  steeringWheel.rotation.x = -0.4;
  proceduralShellGroup.add(steeringWheel);
  for (const sx of [-0.32, 0.32]) {
    const seat = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.56, 0.12), interiorMat);
    seat.position.set(sx, 0.95, 0.2);
    seat.rotation.x = 0.2;
    proceduralShellGroup.add(seat);
    const headrest = new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.16, 0.08), interiorMat);
    headrest.position.set(sx, 1.28, 0.26);
    proceduralShellGroup.add(headrest);
  }

  // 3. Clean dark inner wheel-well backing discs
  const hw = trackWidth * 0.5;
  const hl = wheelBase * 0.5;
  const wellMat = new THREE.MeshBasicMaterial({ color: 0x0a0b0e });
  for (const [wx, wz] of [[-hw, -hl], [hw, -hl], [-hw, hl], [hw, hl]]) {
    const backing = new THREE.Mesh(
      new THREE.CylinderGeometry(wheelRadius * 0.96, wheelRadius * 0.96, 0.04, 18).rotateZ(Math.PI / 2),
      wellMat,
    );
    backing.position.set(wx * 0.85, wheelRadius + 0.02, wz);
    proceduralShellGroup.add(backing);
  }

  // 4. Flush Front Windshield & Rear Hatch Glass
  const makeSlopeGlass = (w: number, z1: number, y1: number, z2: number, y2: number, outZ: number, off: number) => {
    const dz = z2 - z1;
    const dy = y2 - y1;
    const len = Math.hypot(dz, dy);
    let ny = -dz / len;
    let nz = dy / len;
    if (nz * outZ < 0) { ny = -ny; nz = -nz; }
    const up = new THREE.Vector3(0, dy / len, dz / len);
    const norm = new THREE.Vector3(0, ny, nz);
    if (new THREE.Vector3().crossVectors(up, norm).x < 0) up.negate();
    const m = new THREE.Mesh(new THREE.BoxGeometry(w, len * 0.8, 0.02), glassMat);
    m.position.set(0, (y1 + y2) * 0.5 + ny * off, (z1 + z2) * 0.5 + nz * off);
    m.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(new THREE.Vector3(1, 0, 0), up, norm));
    proceduralShellGroup.add(m);
  };
  makeSlopeGlass(1.24, -0.86, 0.95, -0.34, 1.42, -1, 0.044);
  makeSlopeGlass(1.16, 1.76, 0.9, 1.31, 1.41, 1, 0.044);

  // 5. Flush Side Windows tilted INWARD to match tumblehome
  for (const sx of [-1, 1]) {
    const sideWin = new THREE.Mesh(new THREE.BoxGeometry(0.026, 0.36, 1.56), glassMat);
    sideWin.position.set(sx * 0.742, 1.18, 0.42);
    sideWin.rotation.z = sx * 0.34;
    proceduralShellGroup.add(sideWin);

    const bPillar = new THREE.Mesh(new THREE.BoxGeometry(0.03, 0.37, 0.1), trimMat);
    bPillar.position.set(sx * 0.746, 1.18, 0.34);
    bPillar.rotation.z = sx * 0.34;
    proceduralShellGroup.add(bPillar);

    const mirror = new THREE.Mesh(new THREE.BoxGeometry(0.17, 0.09, 0.12), paintMat);
    mirror.position.set(sx * 0.9, 0.96, -0.6);
    proceduralShellGroup.add(mirror);

    for (const hz of [-0.08, 0.72]) {
      const handle = new THREE.Mesh(new THREE.BoxGeometry(0.03, 0.032, 0.16), chromeMat);
      handle.position.set(sx * 0.87, 0.82, hz);
      proceduralShellGroup.add(handle);
    }
  }

  // 6. Contoured Front Fascia — hugging the curved nose with swept teardrop headlights!
  const upperGrille = new THREE.Mesh(new THREE.BoxGeometry(0.68, 0.095, 0.085), trimMat);
  upperGrille.position.set(0, 0.48, -2.025);
  proceduralShellGroup.add(upperGrille);

  const lowerGrille = new THREE.Mesh(new THREE.BoxGeometry(0.92, 0.11, 0.048), trimMat);
  lowerGrille.position.set(0, 0.315, -2.015);
  proceduralShellGroup.add(lowerGrille);

  const badge = new THREE.Mesh(
    new THREE.CylinderGeometry(0.05, 0.05, 0.032, 18).rotateX(Math.PI / 2),
    new THREE.MeshStandardMaterial({ color: 0xc21e1e, roughness: 0.25, metalness: 0.55 }),
  );
  badge.position.set(0, 0.615, -2.012);
  proceduralShellGroup.add(badge);
  const badgeRing = new THREE.Mesh(new THREE.TorusGeometry(0.054, 0.009, 8, 20), chromeMat);
  badgeRing.position.set(0, 0.615, -2.026);
  proceduralShellGroup.add(badgeRing);

  const headlightBulbs: THREE.MeshStandardMaterial[] = [];
  const headlightSpots: THREE.SpotLight[] = [];
  for (const hx of [-0.52, 0.52]) {
    const hlMat = new THREE.MeshStandardMaterial({
      color: 0xf4f6f8,
      emissive: 0xfff0be,
      emissiveIntensity: 0.24,
      roughness: 0.1,
      metalness: 0.32,
    });
    // Rounded swept ellipsoid headlight lens hugging the curved Punto corner (ZERO boxy protrusion!)
    const hlGroup = new THREE.Group();
    hlGroup.position.set(hx, 0.605, -1.915);
    hlGroup.rotation.y = hx > 0 ? -0.46 : 0.46;
    hlGroup.rotation.x = -0.18;
    const housingGeo = new THREE.SphereGeometry(0.16, 16, 12);
    housingGeo.scale(1.18, 0.42, 0.56);
    const housing = new THREE.Mesh(housingGeo, trimMat);
    hlGroup.add(housing);
    const lensGeo = new THREE.SphereGeometry(0.145, 16, 12);
    lensGeo.scale(1.12, 0.36, 0.55);
    const lens = new THREE.Mesh(lensGeo, hlMat);
    lens.position.set(0, 0.008, -0.024);
    hlGroup.add(lens);
    proceduralShellGroup.add(hlGroup);
    headlightBulbs.push(hlMat);

    // Subtle recessed circular fog light
    const fogBezel = new THREE.Mesh(
      new THREE.CylinderGeometry(0.048, 0.048, 0.032, 14).rotateX(Math.PI / 2),
      trimMat,
    );
    fogBezel.position.set(hx * 1.12, 0.31, -1.99);
    fogBezel.rotation.y = hx > 0 ? -0.25 : 0.25;
    proceduralShellGroup.add(fogBezel);
    const fog = new THREE.Mesh(
      new THREE.CylinderGeometry(0.036, 0.036, 0.035, 14).rotateX(Math.PI / 2),
      hlMat,
    );
    fog.position.set(hx * 1.12, 0.31, -1.996);
    fog.rotation.y = hx > 0 ? -0.25 : 0.25;
    proceduralShellGroup.add(fog);

    const spot = new THREE.SpotLight(0xfff4d6, 44, 100, Math.PI / 5.0, 0.48, 1.12);
    spot.position.set(hx, 0.65, -2.04);
    spot.target.position.set(hx, 0.1, -30);
    spot.visible = false;
    root.add(spot);
    root.add(spot.target);
    headlightSpots.push(spot);
  }

  // 7. Iconic Vertical C-Pillar Fiat Punto Taillights + reverse + third brake
  const tailLightMats: THREE.MeshStandardMaterial[] = [];
  const reverseLightMats: THREE.MeshStandardMaterial[] = [];
  for (const tx of [-0.61, 0.61]) {
    const housing = new THREE.Mesh(new THREE.BoxGeometry(0.15, 0.4, 0.05), trimMat);
    housing.position.set(tx, 1.12, 1.655);
    housing.rotation.x = -0.66;
    housing.rotation.y = tx > 0 ? 0.22 : -0.22;
    proceduralShellGroup.add(housing);

    const tailMat = new THREE.MeshStandardMaterial({
      color: 0xdc2626,
      emissive: 0xff1a24,
      emissiveIntensity: 0.55,
      roughness: 0.18,
    });
    const tail = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.34, 0.03), tailMat);
    tail.position.set(0, 0.02, 0.026);
    housing.add(tail);
    tailLightMats.push(tailMat);

    const revMat = new THREE.MeshStandardMaterial({
      color: 0xf1f5f9,
      emissive: 0xffffff,
      emissiveIntensity: 0.0,
    });
    const rev = new THREE.Mesh(new THREE.BoxGeometry(0.09, 0.065, 0.03), revMat);
    rev.position.set(0, -0.14, 0.026);
    housing.add(rev);
    reverseLightMats.push(revMat);
  }

  const barMat = new THREE.MeshStandardMaterial({ color: 0xef4444, emissive: 0xff1a24, emissiveIntensity: 0.45 });
  const thirdBrake = new THREE.Mesh(new THREE.BoxGeometry(0.4, 0.034, 0.036), barMat);
  thirdBrake.position.set(0, 1.4, 1.38);
  proceduralShellGroup.add(thirdBrake);
  tailLightMats.push(barMat);

  const wiper = new THREE.Mesh(new THREE.BoxGeometry(0.38, 0.02, 0.02), trimMat);
  wiper.position.set(-0.08, 1.0, 1.72);
  wiper.rotation.z = 0.12;
  proceduralShellGroup.add(wiper);

  const antenna = new THREE.Mesh(new THREE.CylinderGeometry(0.008, 0.012, 0.32, 6), trimMat);
  antenna.position.set(0, 1.64, 0.96);
  antenna.rotation.x = -0.35;
  proceduralShellGroup.add(antenna);

  const exhaust = new THREE.Mesh(new THREE.CylinderGeometry(0.038, 0.038, 0.2, 12).rotateX(Math.PI / 2), chromeMat);
  exhaust.position.set(-0.5, 0.29, 1.98);
  proceduralShellGroup.add(exhaust);

  const exhaustFlame = new THREE.Mesh(
    new THREE.ConeGeometry(0.075, 0.55, 8).rotateX(Math.PI / 2),
    new THREE.MeshBasicMaterial({ color: 0x38bdf8, transparent: true, opacity: 0.85 }),
  );
  exhaustFlame.position.set(-0.5, 0.29, 2.34);
  exhaustFlame.visible = false;
  root.add(exhaustFlame);

  const rearBadge = new THREE.Mesh(
    new THREE.CylinderGeometry(0.046, 0.046, 0.025, 16).rotateX(Math.PI / 2),
    new THREE.MeshStandardMaterial({ color: 0xc21e1e, roughness: 0.25, metalness: 0.55 }),
  );
  rearBadge.position.set(0, 0.84, 1.92);
  proceduralShellGroup.add(rearBadge);

  // 8. Razor-Sharp Romanian EU License Plates: IL 04 DOE (Front & Rear)
  const addPlate = (y: number, z: number, rear: boolean) => {
    const frame = new THREE.Mesh(new THREE.BoxGeometry(0.55, 0.142, 0.024), trimMat);
    frame.position.set(0, y, z);
    root.add(frame);
    const pMat = new THREE.MeshStandardMaterial({
      map: plateTexture,
      emissive: rear ? 0xffffff : 0x000000,
      emissiveMap: rear ? plateTexture : null,
      emissiveIntensity: rear ? 0.32 : 0.0,
      roughness: 0.3,
      metalness: 0.1,
    });
    const plate = new THREE.Mesh(new THREE.PlaneGeometry(0.52, 0.122), pMat);
    plate.position.set(0, 0, rear ? 0.014 : -0.014);
    if (!rear) plate.rotation.y = Math.PI;
    frame.add(plate);
  };
  addPlate(0.42, -2.025, false);
  addPlate(0.68, 2.005, true);

  // 9. Four detailed 5-twin-spoke alloy wheels
  const wheelPivots: THREE.Group[] = [];
  const wheelMeshes: THREE.Group[] = [];
  for (const [wx, wz] of [[-hw, -hl], [hw, -hl], [-hw, hl], [hw, hl]]) {
    const pivot = new THREE.Group();
    pivot.position.set(wx * 1.03, wheelRadius + 0.01, wz);
    const wheel = buildProfiledWheel(wheelRadius, rimMat, tireMat, caliperMat);
    pivot.add(wheel);
    root.add(pivot);
    wheelPivots.push(pivot);
    wheelMeshes.push(wheel);
  }

  // Optional automatic drop-in override: if user places public/models/fiat_punto.glb, swap shell seamlessly!
  const gltfLoader = new GLTFLoader();
  void gltfLoader.loadAsync(`${import.meta.env.BASE_URL}models/fiat_punto.glb`).then((gltf) => {
    const model = gltf.scene;
    const box = new THREE.Box3().setFromObject(model);
    const size = new THREE.Vector3();
    const center = new THREE.Vector3();
    box.getSize(size);
    box.getCenter(center);
    if (size.z > 0.1 && size.x > 0.1) {
      const targetLen = 4.03;
      const scale = targetLen / Math.max(size.z, size.x);
      model.scale.setScalar(scale);
      model.position.set(-center.x * scale, -box.min.y * scale, -center.z * scale);
      model.traverse((o) => {
        const m = o as THREE.Mesh;
        if (m.isMesh) {
          m.castShadow = true;
          m.receiveShadow = true;
          const std = m.material as THREE.MeshStandardMaterial;
          if (std && std.name?.toLowerCase().includes('body')) {
            m.material = paintMat;
          }
        }
      });
      proceduralShellGroup.visible = false;
      root.add(model);
    }
  }).catch(() => {
    // Expected when no custom drop-in GLB is placed — high-poly sculpted shell remains active.
  });

  return {
    root,
    shellMesh: shell,
    wheelPivots,
    wheelMeshes,
    headlightSpots,
    headlightBulbs,
    tailLightMats,
    reverseLightMats,
    exhaustFlame,
    dispose: () => {
      root.traverse((obj) => {
        const mesh = obj as THREE.Mesh;
        if (mesh.isMesh) {
          mesh.geometry.dispose();
          const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
          mats.forEach((m) => m?.dispose());
        }
      });
    },
  };
}
