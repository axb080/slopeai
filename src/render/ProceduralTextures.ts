import * as THREE from 'three';

export type WallStyleId =
  | 'house-cream'
  | 'house-white'
  | 'block-panel'
  | 'commercial'
  | 'civic'
  | 'historical'
  | 'glass-office'
  | 'industrial'
  | 'church-wall';

export type RoofStyleId = 'roof-terracotta' | 'roof-slate' | 'roof-flat' | 'roof-copper';

export interface WallPBRSet {
  map: THREE.CanvasTexture;
  normalMap: THREE.CanvasTexture;
  emissiveMap: THREE.CanvasTexture;
}

export interface RoadPBRSet {
  map: THREE.CanvasTexture;
  normalMap: THREE.CanvasTexture;
  roughnessMap: THREE.CanvasTexture;
}

export interface SimplePBRSet {
  map: THREE.CanvasTexture;
  normalMap: THREE.CanvasTexture;
}

export interface ProceduralTextureLibrary {
  ground: SimplePBRSet;
  farmland: SimplePBRSet;
  cobblestone: SimplePBRSet;
  pavedYard: SimplePBRSet;
  gravelRoad: RoadPBRSet;
  junctionAsphalt: RoadPBRSet;
  roadPrimary: RoadPBRSet;
  roadSecondary: RoadPBRSet;
  roadMinor: RoadPBRSet;
  crosswalk: THREE.CanvasTexture;
  stopLine: THREE.CanvasTexture;
  sidewalk: SimplePBRSet;
  bridgeConcrete: RoadPBRSet;
  walls: Record<WallStyleId, WallPBRSet>;
  roofs: Record<RoofStyleId, SimplePBRSet>;
  bark: SimplePBRSet;
  foliage: THREE.CanvasTexture;
  waterNormalA: THREE.CanvasTexture;
  waterNormalB: THREE.CanvasTexture;
  dispose: () => void;
}

function hash2D(x: number, y: number): number {
  const s = Math.sin(x * 127.1 + y * 311.7) * 43758.5453123;
  return s - Math.floor(s);
}

function buildNormalFromHeight(
  heightCanvas: HTMLCanvasElement,
  strength = 1.6,
  anisotropy = 4,
  wrapS: THREE.Wrapping = THREE.RepeatWrapping,
  wrapT: THREE.Wrapping = THREE.RepeatWrapping,
): THREE.CanvasTexture {
  const w = heightCanvas.width;
  const h = heightCanvas.height;
  const src = heightCanvas.getContext('2d')!.getImageData(0, 0, w, h).data;
  const outCanvas = document.createElement('canvas');
  outCanvas.width = w;
  outCanvas.height = h;
  const outCtx = outCanvas.getContext('2d')!;
  const out = outCtx.createImageData(w, h);
  const dst = out.data;

  const sample = (x: number, y: number) => {
    const wx = ((x % w) + w) % w;
    const wy = ((y % h) + h) % h;
    return src[(wy * w + wx) * 4] / 255;
  };

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      // Sobel gradient for cleaner normal maps
      const tl = sample(x - 1, y - 1);
      const t = sample(x, y - 1);
      const tr = sample(x + 1, y - 1);
      const l = sample(x - 1, y);
      const r = sample(x + 1, y);
      const bl = sample(x - 1, y + 1);
      const b = sample(x, y + 1);
      const br = sample(x + 1, y + 1);
      const dx = (tr + 2 * r + br - (tl + 2 * l + bl)) * 0.25 * strength;
      const dy = (bl + 2 * b + br - (tl + 2 * t + tr)) * 0.25 * strength;
      let nx = -dx;
      let ny = -dy;
      let nz = 1.0;
      const len = Math.hypot(nx, ny, nz);
      nx /= len;
      ny /= len;
      nz /= len;
      const idx = (y * w + x) * 4;
      dst[idx] = Math.round((nx * 0.5 + 0.5) * 255);
      dst[idx + 1] = Math.round((ny * 0.5 + 0.5) * 255);
      dst[idx + 2] = Math.round((nz * 0.5 + 0.5) * 255);
      dst[idx + 3] = 255;
    }
  }
  outCtx.putImageData(out, 0, 0);

  const tex = new THREE.CanvasTexture(outCanvas);
  tex.wrapS = wrapS;
  tex.wrapT = wrapT;
  tex.colorSpace = THREE.NoColorSpace;
  tex.anisotropy = anisotropy;
  tex.needsUpdate = true;
  return tex;
}

function makeTex(
  canvas: HTMLCanvasElement,
  colorSpace: THREE.ColorSpace,
  anisotropy: number,
  wrapS: THREE.Wrapping = THREE.RepeatWrapping,
  wrapT: THREE.Wrapping = THREE.RepeatWrapping,
): THREE.CanvasTexture {
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = wrapS;
  tex.wrapT = wrapT;
  tex.colorSpace = colorSpace;
  tex.anisotropy = anisotropy;
  tex.needsUpdate = true;
  return tex;
}

function createGroundPBR(aniso: number): SimplePBRSet {
  const size = 512;
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const ctx = c.getContext('2d')!;
  const h = document.createElement('canvas');
  h.width = size;
  h.height = size;
  const hctx = h.getContext('2d')!;

  ctx.fillStyle = '#586b4c';
  ctx.fillRect(0, 0, size, size);
  hctx.fillStyle = '#808080';
  hctx.fillRect(0, 0, size, size);

  for (let i = 0; i < 9500; i++) {
    const x = Math.random() * size;
    const y = Math.random() * size;
    const r = 1.5 + Math.random() * 14;
    const p = Math.random();
    if (p < 0.46) ctx.fillStyle = 'rgba(68, 94, 54, 0.24)';
    else if (p < 0.78) ctx.fillStyle = 'rgba(102, 118, 78, 0.18)';
    else ctx.fillStyle = 'rgba(118, 108, 86, 0.14)';
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();

    const hv = 96 + Math.floor(Math.random() * 64);
    hctx.fillStyle = `rgb(${hv},${hv},${hv})`;
    hctx.fillRect(x, y, 4, 4);
  }

  const map = makeTex(c, THREE.SRGBColorSpace, aniso);
  map.repeat.set(220, 220);
  const normalMap = buildNormalFromHeight(h, 1.1, aniso);
  normalMap.repeat.set(220, 220);
  return { map, normalMap };
}

function createRoadTierPBR(
  tier: 'primary' | 'secondary' | 'minor',
  aniso: number,
): RoadPBRSet {
  const w = 512;
  const h = 512;
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d')!;
  const hc = document.createElement('canvas');
  hc.width = w;
  hc.height = h;
  const hctx = hc.getContext('2d')!;
  const rc = document.createElement('canvas');
  rc.width = w;
  rc.height = h;
  const rctx = rc.getContext('2d')!;

  ctx.fillStyle = tier === 'primary' ? '#2c3038' : tier === 'secondary' ? '#343941' : '#3d424b';
  ctx.fillRect(0, 0, w, h);
  hctx.fillStyle = '#808080';
  hctx.fillRect(0, 0, w, h);
  rctx.fillStyle = '#d8d8d8';
  rctx.fillRect(0, 0, w, h);

  // Fine mineral aggregate speckle
  for (let i = 0; i < 18000; i++) {
    const x = Math.random() * w;
    const y = Math.random() * h;
    const v = 32 + Math.floor(Math.random() * 42);
    ctx.fillStyle = `rgb(${v},${v + 2},${v + 5})`;
    ctx.fillRect(x, y, 2, 2);
    const hv = 85 + Math.floor(Math.random() * 88);
    hctx.fillStyle = `rgb(${hv},${hv},${hv})`;
    hctx.fillRect(x, y, 2, 2);
  }

  // Subtle worn wheel tracks (smoother roughness)
  const tracks = tier === 'primary' ? [0.16, 0.34, 0.66, 0.84] : [0.24, 0.76];
  for (const t of tracks) {
    ctx.fillStyle = 'rgba(18, 20, 24, 0.22)';
    ctx.fillRect(w * t - 22, 0, 44, h);
    rctx.fillStyle = 'rgba(138, 138, 138, 0.58)';
    rctx.fillRect(w * t - 22, 0, 44, h);
  }

  // Realistic tar-sealed cracks
  ctx.strokeStyle = 'rgba(16, 18, 22, 0.44)';
  ctx.lineWidth = 2;
  for (let k = 0; k < 4; k++) {
    let px = 40 + Math.random() * (w - 80);
    let py = Math.random() * h;
    ctx.beginPath();
    ctx.moveTo(px, py);
    for (let s = 0; s < 7; s++) {
      px += (Math.random() - 0.5) * 34;
      py += 20 + Math.random() * 24;
      ctx.lineTo(px, py);
    }
    ctx.stroke();
  }

  // Edge shoulder lines
  if (tier !== 'minor') {
    ctx.fillStyle = 'rgba(232, 236, 242, 0.78)';
    ctx.fillRect(14, 0, 8, h);
    ctx.fillRect(w - 22, 0, 8, h);
  } else {
    ctx.fillStyle = 'rgba(220, 225, 232, 0.35)';
    ctx.fillRect(12, 0, 5, h);
    ctx.fillRect(w - 17, 0, 5, h);
  }

  if (tier === 'primary') {
    // Double yellow median divider
    ctx.fillStyle = 'rgba(238, 194, 58, 0.9)';
    ctx.fillRect(w * 0.5 - 10, 0, 6, h);
    ctx.fillRect(w * 0.5 + 4, 0, 6, h);
    // Dashed lane lines
    ctx.fillStyle = 'rgba(244, 246, 250, 0.82)';
    for (const lx of [w * 0.25, w * 0.75]) {
      ctx.fillRect(lx - 3, 28, 6, 180);
      ctx.fillRect(lx - 3, 284, 6, 180);
    }
  } else if (tier === 'secondary') {
    // Dashed white centerline
    ctx.fillStyle = 'rgba(244, 246, 250, 0.86)';
    ctx.fillRect(w * 0.5 - 6, 28, 12, 184);
    ctx.fillRect(w * 0.5 - 6, 284, 12, 184);
  } else {
    // Quiet dashed subtle centerline
    ctx.fillStyle = 'rgba(230, 234, 240, 0.35)';
    ctx.fillRect(w * 0.5 - 4, 48, 8, 140);
    ctx.fillRect(w * 0.5 - 4, 304, 8, 140);
  }

  return {
    map: makeTex(c, THREE.SRGBColorSpace, aniso, THREE.ClampToEdgeWrapping, THREE.RepeatWrapping),
    normalMap: buildNormalFromHeight(hc, 1.5, aniso, THREE.ClampToEdgeWrapping, THREE.RepeatWrapping),
    roughnessMap: makeTex(rc, THREE.NoColorSpace, aniso, THREE.ClampToEdgeWrapping, THREE.RepeatWrapping),
  };
}

function createCrosswalkTexture(aniso: number): THREE.CanvasTexture {
  const w = 256;
  const h = 128;
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d')!;
  // Matte dark asphalt backing strip cleanly masks underlying centerlines & dashed dividers
  ctx.fillStyle = 'rgba(54, 58, 66, 0.94)';
  ctx.fillRect(0, 0, w, h);
  ctx.fillStyle = 'rgba(242, 245, 248, 0.92)';
  const stripes = 8;
  const step = w / stripes;
  for (let i = 0; i < stripes; i++) {
    ctx.fillRect(i * step + 6, 10, step - 12, h - 20);
  }
  return makeTex(c, THREE.SRGBColorSpace, aniso, THREE.ClampToEdgeWrapping, THREE.ClampToEdgeWrapping);
}

function createSidewalkPBR(aniso: number): SimplePBRSet {
  const size = 512;
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const ctx = c.getContext('2d')!;
  const hc = document.createElement('canvas');
  hc.width = size;
  hc.height = size;
  const hctx = hc.getContext('2d')!;

  // Dark mortar base
  ctx.fillStyle = '#5e646c';
  ctx.fillRect(0, 0, size, size);
  hctx.fillStyle = '#262626';
  hctx.fillRect(0, 0, size, size);

  const tiles = 8;
  const step = size / tiles;
  const gap = 3;
  for (let row = 0; row < tiles; row++) {
    for (let col = 0; col < tiles; col++) {
      const h = hash2D(col * 3.1 + 7, row * 5.7 + 13);
      const warm = (hash2D(row * 11.3, col * 2.9) - 0.5) * 10;
      const base = 166 + (h - 0.5) * 26;
      const r = Math.round(base + warm * 0.7);
      const g = Math.round(base + warm * 0.25);
      const b = Math.round(base - warm * 0.45 + 3);
      const x = col * step;
      const y = row * step;

      // Chamfered outer rim (slightly darker bevel)
      ctx.fillStyle = `rgb(${r - 18},${g - 18},${b - 18})`;
      ctx.fillRect(x + gap * 0.5, y + gap * 0.5, step - gap, step - gap);
      hctx.fillStyle = '#929292';
      hctx.fillRect(x + gap * 0.5, y + gap * 0.5, step - gap, step - gap);

      // Raised inner paver face
      ctx.fillStyle = `rgb(${r},${g},${b})`;
      ctx.fillRect(x + gap, y + gap, step - gap * 2, step - gap * 2);
      const hv = 198 + Math.round((h - 0.5) * 28);
      hctx.fillStyle = `rgb(${hv},${hv},${hv})`;
      hctx.fillRect(x + gap, y + gap, step - gap * 2, step - gap * 2);

      // Subtle directional bevel highlight (top-left light, bottom-right shade)
      ctx.fillStyle = 'rgba(255,255,255,0.16)';
      ctx.fillRect(x + gap, y + gap, step - gap * 2, 2);
      ctx.fillRect(x + gap, y + gap, 2, step - gap * 2);
      ctx.fillStyle = 'rgba(30,34,40,0.16)';
      ctx.fillRect(x + gap, y + step - gap - 2, step - gap * 2, 2);
      ctx.fillRect(x + step - gap - 2, y + gap, 2, step - gap * 2);
    }
  }

  // Fine stone aggregate micro-grain & subtle grime specks
  for (let i = 0; i < 8500; i++) {
    const px = Math.random() * size;
    const py = Math.random() * size;
    const dark = Math.random() > 0.45;
    ctx.fillStyle = dark ? 'rgba(38,42,48,0.11)' : 'rgba(245,244,240,0.11)';
    ctx.fillRect(px, py, 2, 2);
    const hv = dark ? 140 : 230;
    hctx.fillStyle = `rgba(${hv},${hv},${hv},0.22)`;
    hctx.fillRect(px, py, 1.5, 1.5);
  }

  // Subtle joint wear/dirt halos
  ctx.strokeStyle = 'rgba(42, 46, 52, 0.24)';
  ctx.lineWidth = 4;
  for (let i = 0; i <= size; i += step) {
    ctx.beginPath();
    ctx.moveTo(i, 0);
    ctx.lineTo(i, size);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(0, i);
    ctx.lineTo(size, i);
    ctx.stroke();
  }

  return {
    map: makeTex(c, THREE.SRGBColorSpace, aniso),
    normalMap: buildNormalFromHeight(hc, 1.95, aniso),
  };
}

function createBridgeConcretePBR(aniso: number): RoadPBRSet {
  const size = 512;
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const ctx = c.getContext('2d')!;
  const hc = document.createElement('canvas');
  hc.width = size;
  hc.height = size;
  const hctx = hc.getContext('2d')!;
  const rc = document.createElement('canvas');
  rc.width = size;
  rc.height = size;
  const rctx = rc.getContext('2d')!;

  ctx.fillStyle = '#c4c9d0';
  ctx.fillRect(0, 0, size, size);
  hctx.fillStyle = '#a0a0a0';
  hctx.fillRect(0, 0, size, size);
  rctx.fillStyle = '#dedede';
  rctx.fillRect(0, 0, size, size);

  // Subtle formwork streaks & concrete grain
  for (let i = 0; i < 8000; i++) {
    const v = 172 + Math.floor(Math.random() * 44);
    ctx.fillStyle = `rgba(${v},${v + 2},${v + 5},0.35)`;
    ctx.fillRect(Math.random() * size, Math.random() * size, 3, 2);
    const hv = 110 + Math.floor(Math.random() * 60);
    hctx.fillStyle = `rgb(${hv},${hv},${hv})`;
    hctx.fillRect(Math.random() * size, Math.random() * size, 2, 2);
  }
  for (let x = 0; x < size; x += 128) {
    ctx.fillStyle = 'rgba(72, 78, 86, 0.25)';
    ctx.fillRect(x, 0, 3, size);
    hctx.fillStyle = '#505050';
    hctx.fillRect(x, 0, 3, size);
    // Subtle rain runoff weathering
    const g = ctx.createLinearGradient(0, 0, 0, 120);
    g.addColorStop(0, 'rgba(70, 74, 80, 0.16)');
    g.addColorStop(1, 'rgba(70, 74, 80, 0.0)');
    ctx.fillStyle = g;
    ctx.fillRect(x + 2, 0, 124, 120);
  }
  for (let y = 0; y < size; y += 128) {
    ctx.fillStyle = 'rgba(72, 78, 86, 0.18)';
    ctx.fillRect(0, y, size, 2);
    hctx.fillStyle = '#585858';
    hctx.fillRect(0, y, size, 2);
  }

  return {
    map: makeTex(c, THREE.SRGBColorSpace, aniso),
    normalMap: buildNormalFromHeight(hc, 1.35, aniso),
    roughnessMap: makeTex(rc, THREE.NoColorSpace, aniso),
  };
}

function createRoofPBR(style: RoofStyleId, aniso: number): SimplePBRSet {
  const size = 512;
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const ctx = c.getContext('2d')!;
  const hc = document.createElement('canvas');
  hc.width = size;
  hc.height = size;
  const hctx = hc.getContext('2d')!;
  hctx.fillStyle = '#808080';
  hctx.fillRect(0, 0, size, size);

  if (style === 'roof-terracotta') {
    ctx.fillStyle = '#9a432d';
    ctx.fillRect(0, 0, size, size);
    const tileH = 24;
    const tileW = 36;
    for (let r = 0; r < size / tileH + 1; r++) {
      for (let col = 0; col < size / tileW + 1; col++) {
        const off = (r % 2) * (tileW / 2);
        const shade = (hash2D(col, r) - 0.5) * 34;
        ctx.fillStyle = `rgb(${Math.round(168 + shade)},${Math.round(74 + shade * 0.5)},${Math.round(48 + shade * 0.4)})`;
        ctx.fillRect(col * tileW - off, r * tileH, tileW - 2, tileH - 2);
        ctx.fillStyle = 'rgba(48, 16, 10, 0.38)';
        ctx.fillRect(col * tileW - off, r * tileH + tileH - 4, tileW, 3);
        hctx.fillStyle = '#e4e4e4';
        hctx.fillRect(col * tileW - off + 2, r * tileH + 2, tileW - 4, tileH - 5);
      }
    }
  } else if (style === 'roof-copper') {
    ctx.fillStyle = '#4e786b';
    ctx.fillRect(0, 0, size, size);
    for (let x = 0; x < size; x += 28) {
      ctx.fillStyle = 'rgba(26, 48, 42, 0.44)';
      ctx.fillRect(x, 0, 4, size);
      ctx.fillStyle = 'rgba(130, 182, 166, 0.22)';
      ctx.fillRect(x + 4, 0, 4, size);
      hctx.fillStyle = '#f0f0f0';
      hctx.fillRect(x + 1, 0, 4, size);
    }
  } else if (style === 'roof-slate') {
    ctx.fillStyle = '#383f47';
    ctx.fillRect(0, 0, size, size);
    for (let x = 0; x < size; x += 26) {
      ctx.fillStyle = 'rgba(18, 22, 26, 0.52)';
      ctx.fillRect(x, 0, 4, size);
      ctx.fillStyle = 'rgba(140, 150, 162, 0.16)';
      ctx.fillRect(x + 4, 0, 2, size);
      hctx.fillStyle = '#f0f0f0';
      hctx.fillRect(x + 1, 0, 4, size);
    }
  } else {
    ctx.fillStyle = '#50545b';
    ctx.fillRect(0, 0, size, size);
    for (let i = 0; i < 6500; i++) {
      const v = 64 + Math.floor(Math.random() * 36);
      ctx.fillStyle = `rgb(${v},${v + 1},${v + 3})`;
      ctx.fillRect(Math.random() * size, Math.random() * size, 3, 3);
      const hv = 96 + Math.floor(Math.random() * 64);
      hctx.fillStyle = `rgb(${hv},${hv},${hv})`;
      hctx.fillRect(Math.random() * size, Math.random() * size, 3, 3);
    }
  }

  return {
    map: makeTex(c, THREE.SRGBColorSpace, aniso),
    normalMap: buildNormalFromHeight(hc, 1.55, aniso),
  };
}

function drawLitWindow(
  ctx: CanvasRenderingContext2D,
  ectx: CanvasRenderingContext2D,
  hctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  litProb: number,
  seed: number,
  warm = true,
): void {
  const lit = hash2D(seed, x * 0.1 + y * 0.03) < litProb;
  ctx.fillStyle = '#252f3b';
  ctx.fillRect(x - 3, y - 3, w + 6, h + 6);
  // Rich dark reflective glass in daytime (zero random light-grey blocks!)
  const grad = ctx.createLinearGradient(x, y, x, y + h);
  grad.addColorStop(0, '#2e4560');
  grad.addColorStop(0.5, '#1e2f44');
  grad.addColorStop(1, '#142030');
  ctx.fillStyle = grad;
  ctx.fillRect(x, y, w, h);
  ctx.fillStyle = 'rgba(185,215,248,0.14)';
  ctx.fillRect(x, y, w * 0.4, h * 0.52);
  ctx.fillStyle = '#8b95a2';
  ctx.fillRect(x + w * 0.5 - 1.5, y, 3, h);
  ctx.fillRect(x, y + h * 0.5 - 1.5, w, 3);

  hctx.fillStyle = '#404040';
  hctx.fillRect(x, y, w, h);

  if (lit) {
    ectx.fillStyle = warm ? '#ffca7a' : '#bfe2ff';
    ectx.fillRect(x + 2, y + 2, w - 4, h - 4);
  }
}

function addPlasterGrain(
  ctx: CanvasRenderingContext2D,
  hctx: CanvasRenderingContext2D,
  size: number,
  count: number,
  alpha = 0.05,
): void {
  for (let i = 0; i < count; i++) {
    const x = Math.random() * size;
    const y = Math.random() * size;
    const w = 1.5 + Math.random() * 2.5;
    const dark = Math.random() > 0.45;
    ctx.fillStyle = dark ? `rgba(34,30,26,${alpha})` : `rgba(255,252,246,${alpha * 0.85})`;
    ctx.fillRect(x, y, w, w);
    hctx.fillStyle = dark ? 'rgba(155,155,155,0.22)' : 'rgba(225,225,225,0.22)';
    hctx.fillRect(x, y, w, w);
  }
}

function addWeatherStreak(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, strength = 0.16): void {
  const g = ctx.createLinearGradient(0, y, 0, y + h);
  g.addColorStop(0, `rgba(48,44,38,${strength})`);
  g.addColorStop(1, 'rgba(48,44,38,0)');
  ctx.fillStyle = g;
  ctx.fillRect(x, y, w, h);
}

function createWallPBR(style: WallStyleId, aniso: number): WallPBRSet {
  const size = 512;
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const ctx = c.getContext('2d')!;
  const hc = document.createElement('canvas');
  hc.width = size;
  hc.height = size;
  const hctx = hc.getContext('2d')!;
  hctx.fillStyle = '#c8c8c8';
  hctx.fillRect(0, 0, size, size);
  const ec = document.createElement('canvas');
  ec.width = size;
  ec.height = size;
  const ectx = ec.getContext('2d')!;
  ectx.fillStyle = '#000000';
  ectx.fillRect(0, 0, size, size);

  if (style === 'house-cream' || style === 'house-white') {
    ctx.fillStyle = style === 'house-cream' ? '#e7cbb0' : '#efebe3';
    ctx.fillRect(0, 0, size, size);
    // Subtle plaster grain & top eave shadow
    addPlasterGrain(ctx, hctx, size, 6500, 0.055);
    addWeatherStreak(ctx, 0, 0, size, 34, 0.18);
    // Coursed stone plinth base
    ctx.fillStyle = style === 'house-cream' ? '#7a695b' : '#8c6452';
    ctx.fillRect(0, size - 78, size, 78);
    ctx.fillStyle = 'rgba(255,255,255,0.18)';
    ctx.fillRect(0, size - 80, size, 5);
    ctx.strokeStyle = 'rgba(40,34,28,0.34)';
    ctx.lineWidth = 2;
    for (let y = size - 78; y < size; y += 26) {
      ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(size, y); ctx.stroke();
      const off = ((y / 26) % 2) * 32;
      for (let x = -off; x < size; x += 64) {
        ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x, y + 26); ctx.stroke();
      }
    }
    hctx.fillStyle = '#e0e0e0';
    hctx.fillRect(0, size - 80, size, 6);

    const cols = 3;
    const cw = size / cols;
    for (let r = 0; r < 2; r++) {
      for (let col = 0; col < cols; col++) {
        const wx = col * cw + 46;
        const wy = r * 204 + 66;
        // Outer recessed plaster surround & lintel
        ctx.fillStyle = style === 'house-cream' ? '#f5efe6' : '#ddd7cd';
        ctx.fillRect(wx - 10, wy - 12, 98, 108);
        ctx.fillStyle = 'rgba(30,24,18,0.22)';
        ctx.fillRect(wx - 6, wy - 6, 90, 96);
        drawLitWindow(ctx, ectx, hctx, wx, wy, 78, 86, 0.42, r * 11 + col * 5);
        // Window sill + drip weathering streak
        ctx.fillStyle = '#d4cec4';
        ctx.fillRect(wx - 12, wy + 86, 102, 11);
        addWeatherStreak(ctx, wx - 10, wy + 97, 98, 28, 0.16);
        hctx.fillStyle = '#f2f2f2';
        hctx.fillRect(wx - 12, wy + 86, 102, 11);
      }
    }
  } else if (style === 'block-panel') {
    // Classic Romanian precast concrete apartment block with recessed balconies & panel seams
    ctx.fillStyle = '#d1ccc2';
    ctx.fillRect(0, 0, size, size);
    addPlasterGrain(ctx, hctx, size, 7500, 0.065);
    addWeatherStreak(ctx, 0, 0, size, 42, 0.2);

    // Subtle per-panel tone modulation
    for (let ry = 0; ry < 4; ry++) {
      for (let rx = 0; rx < 4; rx++) {
        const t = (hash2D(rx * 5.3, ry * 9.1) - 0.5) * 18;
        ctx.fillStyle = t > 0 ? `rgba(255,252,245,${t / 255})` : `rgba(48,44,40,${-t / 255})`;
        ctx.fillRect(rx * 128 + 2, ry * 128 + 2, 124, 124);
      }
    }
    for (let y = 0; y < size; y += 64) {
      ctx.fillStyle = 'rgba(64, 60, 54, 0.34)';
      ctx.fillRect(0, y, size, 3);
      ctx.fillStyle = 'rgba(255,255,255,0.12)';
      ctx.fillRect(0, y + 3, size, 1.5);
      hctx.fillStyle = '#5c5c5c';
      hctx.fillRect(0, y, size, 3);
    }
    for (let x = 0; x < size; x += 64) {
      ctx.fillStyle = 'rgba(64, 60, 54, 0.26)';
      ctx.fillRect(x, 0, 2, size);
      hctx.fillStyle = '#707070';
      hctx.fillRect(x, 0, 2, size);
    }
    for (let row = 0; row < 4; row++) {
      for (let col = 0; col < 4; col++) {
        const bx = col * 128 + 14;
        const by = row * 128 + 22;
        if (col === 1 || col === 2) {
          // Deep recessed / enclosed balcony bay with cast inner shadow & parapet ribbing
          ctx.fillStyle = 'rgba(32,36,42,0.28)';
          ctx.fillRect(bx - 2, by - 4, 104, 62);
          ctx.fillStyle = '#9aa0a6';
          ctx.fillRect(bx, by + 56, 100, 40);
          ctx.fillStyle = 'rgba(42,46,52,0.26)';
          for (let rx = bx + 12; rx < bx + 98; rx += 16) ctx.fillRect(rx, by + 58, 2, 36);
          ctx.fillStyle = 'rgba(255,255,255,0.22)';
          ctx.fillRect(bx - 4, by + 53, 108, 4);
          drawLitWindow(ctx, ectx, hctx, bx + 8, by + 6, 84, 50, 0.48, row * 17 + col * 9);
          // Concrete slab edge & runoff shadow
          ctx.fillStyle = '#686f77';
          ctx.fillRect(bx - 5, by + 94, 110, 9);
          addWeatherStreak(ctx, bx - 4, by + 103, 108, 20, 0.22);
          hctx.fillStyle = '#f5f5f5';
          hctx.fillRect(bx - 2, by + 55, 104, 44);
        } else {
          ctx.fillStyle = '#e2ddd4';
          ctx.fillRect(bx + 10, by + 12, 80, 74);
          drawLitWindow(ctx, ectx, hctx, bx + 14, by + 16, 72, 64, 0.44, row * 23 + col * 7);
          ctx.fillStyle = '#bdb8ae';
          ctx.fillRect(bx + 9, by + 80, 82, 7);
          addWeatherStreak(ctx, bx + 10, by + 87, 80, 22, 0.16);
        }
      }
    }
  } else if (style === 'historical') {
    // Bucharest neo-classical facade with stone rustication, pilasters, dentil trim & tall arched windows
    ctx.fillStyle = '#e2d7c2';
    ctx.fillRect(0, 0, size, size);
    addPlasterGrain(ctx, hctx, size, 6200, 0.05);
    ctx.fillStyle = '#b9ae98';
    ctx.fillRect(0, size - 108, size, 108);
    // Subtle rustication lines on ground floor stone
    ctx.strokeStyle = 'rgba(66,56,44,0.28)';
    ctx.lineWidth = 2;
    for (let y = size - 108; y < size; y += 22) {
      ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(size, y); ctx.stroke();
      hctx.fillStyle = '#707070';
      hctx.fillRect(0, y, size, 2);
    }
    // Horizontal cornice bands + drip shadows
    for (const cy of [18, 178, 342, 404]) {
      ctx.fillStyle = '#f2ecdf';
      ctx.fillRect(0, cy, size, 14);
      addWeatherStreak(ctx, 0, cy + 14, size, 22, 0.22);
      hctx.fillStyle = '#ffffff';
      hctx.fillRect(0, cy, size, 14);
    }
    // Dentil blocks under top cornice
    ctx.fillStyle = '#d4cab6';
    for (let x = 4; x < size; x += 16) ctx.fillRect(x, 32, 8, 6);
    for (let x = 0; x < size; x += 128) {
      // Fluted pilaster columns
      ctx.fillStyle = '#ece5d6';
      ctx.fillRect(x, 0, 20, size);
      ctx.fillStyle = 'rgba(70,60,48,0.16)';
      ctx.fillRect(x + 6, 0, 2, size);
      ctx.fillRect(x + 12, 0, 2, size);
      hctx.fillStyle = '#f4f4f4';
      hctx.fillRect(x, 0, 20, size);
    }
    for (let r = 0; r < 3; r++) {
      for (let col = 0; col < 4; col++) {
        const wx = col * 128 + 38;
        const wy = r * 162 + 52;
        ctx.fillStyle = '#f0e9db';
        ctx.fillRect(wx - 7, wy - 9, 70, 110);
        drawLitWindow(ctx, ectx, hctx, wx, wy, 56, 94, 0.5, r * 13 + col * 7);
        ctx.fillStyle = '#d8ceba';
        ctx.fillRect(wx - 9, wy + 94, 74, 8);
        addWeatherStreak(ctx, wx - 6, wy + 102, 68, 18, 0.16);
      }
    }
  } else if (style === 'commercial') {
    ctx.fillStyle = '#d5d8dc';
    ctx.fillRect(0, 0, size, size);
    addPlasterGrain(ctx, hctx, size, 5800, 0.05);
    addWeatherStreak(ctx, 0, 0, size, 28, 0.14);
    // Ground-floor glass storefronts with mullions & awning
    ctx.fillStyle = '#1b2633';
    ctx.fillRect(16, size - 134, size - 32, 122);
    // Storefront glass sheen
    const sg = ctx.createLinearGradient(16, size - 134, 16, size - 12);
    sg.addColorStop(0, 'rgba(150,195,240,0.20)');
    sg.addColorStop(0.45, 'rgba(60,90,120,0.06)');
    sg.addColorStop(1, 'rgba(20,28,38,0.25)');
    ctx.fillStyle = sg;
    ctx.fillRect(16, size - 134, size - 32, 122);
    // Vertical storefront mullions
    ctx.fillStyle = '#6e7680';
    for (let mx = 16; mx <= size - 16; mx += 120) ctx.fillRect(mx - 2, size - 134, 4, 122);
    // Striped shop fascia + awning cast shadow
    ctx.fillStyle = '#d45440';
    ctx.fillRect(14, size - 158, size - 28, 24);
    ctx.fillStyle = 'rgba(255,255,255,0.22)';
    for (let sx = 14; sx < size - 14; sx += 32) ctx.fillRect(sx, size - 158, 12, 24);
    addWeatherStreak(ctx, 14, size - 134, size - 28, 22, 0.34);
    ectx.fillStyle = '#ffd59a';
    ectx.fillRect(28, size - 122, size - 56, 96);
    hctx.fillStyle = '#f2f2f2';
    hctx.fillRect(14, size - 158, size - 28, 24);
    for (let r = 0; r < 2; r++) {
      for (let col = 0; col < 4; col++) {
        const wx = col * 128 + 20;
        const wy = r * 150 + 42;
        ctx.fillStyle = '#e5e7ea';
        ctx.fillRect(wx - 5, wy - 5, 98, 86);
        drawLitWindow(ctx, ectx, hctx, wx, wy, 88, 76, 0.58, r * 19 + col * 3);
        ctx.fillStyle = '#b4bac2';
        ctx.fillRect(wx - 7, wy + 76, 102, 7);
        addWeatherStreak(ctx, wx - 4, wy + 83, 96, 18, 0.14);
      }
    }
  } else if (style === 'glass-office') {
    ctx.fillStyle = '#1b2d40';
    ctx.fillRect(0, 0, size, size);
    for (let r = 0; r < 8; r++) {
      for (let col = 0; col < 6; col++) {
        const lit = hash2D(r * 7, col * 13) < 0.42;
        ctx.fillStyle = '#243c56';
        ctx.fillRect(col * 85 + 6, r * 64 + 6, 73, 52);
        ctx.fillStyle = 'rgba(170,210,248,0.12)';
        ctx.fillRect(col * 85 + 6, r * 64 + 6, 30, 24);
        if (lit) {
          ectx.fillStyle = '#9dd0ff';
          ectx.fillRect(col * 85 + 10, r * 64 + 10, 65, 44);
        }
        hctx.fillStyle = '#606060';
        hctx.fillRect(col * 85 + 6, r * 64 + 6, 73, 52);
      }
    }
  } else if (style === 'industrial') {
    ctx.fillStyle = '#8b929a';
    ctx.fillRect(0, 0, size, size);
    for (let x = 0; x < size; x += 16) {
      ctx.fillStyle = x % 32 === 0 ? 'rgba(255,255,255,0.08)' : 'rgba(0,0,0,0.12)';
      ctx.fillRect(x, 0, 8, size);
      hctx.fillStyle = x % 32 === 0 ? '#e6e6e6' : '#646464';
      hctx.fillRect(x, 0, 8, size);
    }
    for (let col = 0; col < 4; col++) {
      drawLitWindow(ctx, ectx, hctx, col * 128 + 26, 60, 76, 36, 0.35, col * 11, false);
    }
  } else if (style === 'civic') {
    ctx.fillStyle = '#ddd7cb';
    ctx.fillRect(0, 0, size, size);
    ctx.fillStyle = '#999284';
    ctx.fillRect(0, size - 90, size, 90);
    for (let r = 0; r < 3; r++) {
      for (let col = 0; col < 5; col++) {
        drawLitWindow(ctx, ectx, hctx, col * 102 + 22, r * 136 + 38, 58, 78, 0.45, r * 19 + col * 7);
      }
    }
  } else {
    // Orthodox church warm cream stucco + brick trim + arched stained windows
    ctx.fillStyle = '#f2ead8';
    ctx.fillRect(0, 0, size, size);
    ctx.fillStyle = '#b45a3e';
    ctx.fillRect(0, 24, size, 12);
    ctx.fillRect(0, size - 56, size, 16);
    for (let col = 0; col < 4; col++) {
      const wx = col * 128 + 42;
      const wy = 128;
      ctx.fillStyle = '#b45a3e';
      ctx.beginPath();
      ctx.arc(wx + 22, wy, 26, Math.PI, 0);
      ctx.lineTo(wx + 48, wy + 122);
      ctx.lineTo(wx - 4, wy + 122);
      ctx.closePath();
      ctx.fill();

      ctx.fillStyle = '#2d4060';
      ctx.beginPath();
      ctx.arc(wx + 22, wy, 20, Math.PI, 0);
      ctx.lineTo(wx + 42, wy + 114);
      ctx.lineTo(wx + 2, wy + 114);
      ctx.closePath();
      ctx.fill();

      ectx.fillStyle = '#ffbe66';
      ectx.fillRect(wx + 6, wy, 32, 108);
    }
  }

  return {
    map: makeTex(c, THREE.SRGBColorSpace, aniso),
    normalMap: buildNormalFromHeight(hc, 1.35, aniso),
    emissiveMap: makeTex(ec, THREE.SRGBColorSpace, aniso),
  };
}

function createBarkPBR(aniso: number): SimplePBRSet {
  const size = 256;
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const ctx = c.getContext('2d')!;
  const hc = document.createElement('canvas');
  hc.width = size;
  hc.height = size;
  const hctx = hc.getContext('2d')!;

  ctx.fillStyle = '#4e3b2b';
  ctx.fillRect(0, 0, size, size);
  hctx.fillStyle = '#808080';
  hctx.fillRect(0, 0, size, size);

  for (let i = 0; i < 650; i++) {
    const x = Math.random() * size;
    const y = Math.random() * size;
    const h = 18 + Math.random() * 48;
    const shade = Math.random() > 0.5 ? '#35261a' : '#654f3a';
    ctx.fillStyle = shade;
    ctx.fillRect(x, y, 3 + Math.random() * 5, h);
    hctx.fillStyle = shade === '#35261a' ? '#383838' : '#d0d0d0';
    hctx.fillRect(x, y, 4, h);
  }
  return {
    map: makeTex(c, THREE.SRGBColorSpace, aniso),
    normalMap: buildNormalFromHeight(hc, 1.8, aniso),
  };
}

function createAlphaLeafClusterTexture(aniso: number): THREE.CanvasTexture {
  const size = 512;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  ctx.clearRect(0, 0, size, size);

  // Organic branching woody twigs
  ctx.strokeStyle = '#3b2b1e';
  ctx.lineWidth = 10;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(size * 0.5, size * 0.96);
  ctx.quadraticCurveTo(size * 0.48, size * 0.58, size * 0.5, size * 0.22);
  ctx.stroke();

  ctx.lineWidth = 6;
  const branches: Array<[number, number, number, number]> = [
    [0.5, 0.72, 0.2, 0.48],
    [0.5, 0.66, 0.8, 0.44],
    [0.5, 0.50, 0.24, 0.28],
    [0.5, 0.46, 0.76, 0.26],
    [0.34, 0.58, 0.16, 0.34],
    [0.66, 0.54, 0.84, 0.32],
  ];
  for (const [x0, y0, x1, y1] of branches) {
    ctx.beginPath();
    ctx.moveTo(x0 * size, y0 * size);
    ctx.lineTo(x1 * size, y1 * size);
    ctx.stroke();
  }

  // Multi-tier organic leaf clusters (shaded deep interior -> mid green -> sunlit tips)
  const layers = [
    { count: 140, radius: 190, lightBase: 16, lightRange: 8, wMin: 34, hMin: 44 },
    { count: 180, radius: 180, lightBase: 26, lightRange: 10, wMin: 26, hMin: 36 },
    { count: 120, radius: 155, lightBase: 36, lightRange: 12, wMin: 20, hMin: 28 },
  ];
  for (let li = 0; li < layers.length; li++) {
    const L = layers[li];
    for (let i = 0; i < L.count; i++) {
      const s = i + li * 317;
      const a = hash2D(s, 1.3) * Math.PI * 2;
      const r = Math.pow(hash2D(s, 2.7), 0.58) * L.radius;
      const lx = size * 0.5 + Math.cos(a) * r;
      const ly = size * 0.45 + Math.sin(a) * r * 0.88;
      const rot = hash2D(s, 4.1) * Math.PI * 2;
      const w = L.wMin + hash2D(s, 5.5) * 18;
      const h = L.hMin + hash2D(s, 6.9) * 20;
      const topLight = (1 - ly / size) * 12;
      const hue = 82 + (hash2D(s, 8.2) - 0.5) * 26;
      const sat = 36 + hash2D(s, 9.1) * 22;
      const light = L.lightBase + topLight + (hash2D(s, 7.4) - 0.5) * L.lightRange;

      ctx.save();
      ctx.translate(lx, ly);
      ctx.rotate(rot);
      ctx.fillStyle = `hsl(${hue}, ${sat}%, ${Math.max(11, Math.min(54, light))}%)`;
      ctx.beginPath();
      ctx.moveTo(0, -h * 0.55);
      ctx.quadraticCurveTo(w * 0.65, -h * 0.1, 0, h * 0.55);
      ctx.quadraticCurveTo(-w * 0.65, -h * 0.1, 0, -h * 0.55);
      ctx.fill();
      ctx.restore();
    }
  }

  return makeTex(canvas, THREE.SRGBColorSpace, aniso, THREE.ClampToEdgeWrapping, THREE.ClampToEdgeWrapping);
}

function createWaterNormalTexture(seed: number, repeat: number, aniso: number): THREE.CanvasTexture {
  const size = 256;
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const ctx = c.getContext('2d')!;
  const h = (u: number, v: number) => {
    const a = Math.sin(u * Math.PI * 2 * 3 + seed) * Math.cos(v * Math.PI * 2 * 2 + seed * 0.7);
    const b = Math.sin((u * 5 + v * 4) * Math.PI * 2 + seed * 1.9) * 0.5;
    const d = Math.cos((u * 7 - v * 6) * Math.PI * 2 + seed * 2.3) * 0.25;
    const e = Math.sin((u * 13 + v * 11) * Math.PI * 2 + seed * 0.4) * 0.14;
    return a + b + d + e;
  };
  const img = ctx.createImageData(size, size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const hv = Math.max(0, Math.min(255, Math.round(128 + h(x / size, y / size) * 52)));
      const idx = (y * size + x) * 4;
      img.data[idx] = hv;
      img.data[idx + 1] = hv;
      img.data[idx + 2] = hv;
      img.data[idx + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  const tex = buildNormalFromHeight(c, 2.2, aniso);
  tex.repeat.set(repeat, repeat);
  return tex;
}

function createJunctionAsphaltPBR(aniso: number): RoadPBRSet {
  const size = 512;
  const c = document.createElement('canvas'); c.width = size; c.height = size;
  const ctx = c.getContext('2d')!;
  const hc = document.createElement('canvas'); hc.width = size; hc.height = size;
  const hctx = hc.getContext('2d')!;
  const rc = document.createElement('canvas'); rc.width = size; rc.height = size;
  const rctx = rc.getContext('2d')!;

  ctx.fillStyle = '#30343c'; ctx.fillRect(0, 0, size, size);
  hctx.fillStyle = '#808080'; hctx.fillRect(0, 0, size, size);
  rctx.fillStyle = '#d4d4d4'; rctx.fillRect(0, 0, size, size);

  for (let i = 0; i < 16000; i++) {
    const x = Math.random() * size, y = Math.random() * size;
    const v = 34 + Math.floor(Math.random() * 38);
    ctx.fillStyle = `rgb(${v},${v + 2},${v + 5})`;
    ctx.fillRect(x, y, 2, 2);
    const hv = 88 + Math.floor(Math.random() * 82);
    hctx.fillStyle = `rgb(${hv},${hv},${hv})`;
    hctx.fillRect(x, y, 2, 2);
  }
  ctx.strokeStyle = 'rgba(18, 20, 24, 0.36)'; ctx.lineWidth = 1.6;
  for (let k = 0; k < 3; k++) {
    let px = Math.random() * size, py = Math.random() * size;
    ctx.beginPath(); ctx.moveTo(px, py);
    for (let s = 0; s < 6; s++) { px += (Math.random() - 0.5) * 44; py += 20 + Math.random() * 26; ctx.lineTo(px, py); }
    ctx.stroke();
  }
  return {
    map: makeTex(c, THREE.SRGBColorSpace, aniso),
    normalMap: buildNormalFromHeight(hc, 1.45, aniso),
    roughnessMap: makeTex(rc, THREE.NoColorSpace, aniso),
  };
}

function createFarmlandPBR(aniso: number): SimplePBRSet {
  const size = 512;
  const c = document.createElement('canvas'); c.width = size; c.height = size;
  const ctx = c.getContext('2d')!;
  const hc = document.createElement('canvas'); hc.width = size; hc.height = size;
  const hctx = hc.getContext('2d')!;
  ctx.fillStyle = '#736044'; ctx.fillRect(0, 0, size, size);
  hctx.fillStyle = '#808080'; hctx.fillRect(0, 0, size, size);
  for (let y = 0; y < size; y += 16) {
    ctx.fillStyle = y % 32 === 0 ? 'rgba(92, 114, 58, 0.42)' : 'rgba(72, 54, 34, 0.45)';
    ctx.fillRect(0, y, size, 10);
    hctx.fillStyle = y % 32 === 0 ? '#d8d8d8' : '#404040';
    hctx.fillRect(0, y, size, 10);
  }
  for (let i = 0; i < 6500; i++) {
    const v = Math.random() > 0.5 ? 'rgba(130,115,82,0.22)' : 'rgba(54,42,28,0.22)';
    ctx.fillStyle = v;
    ctx.fillRect(Math.random() * size, Math.random() * size, 3, 2);
  }
  const map = makeTex(c, THREE.SRGBColorSpace, aniso);
  const normalMap = buildNormalFromHeight(hc, 1.65, aniso);
  return { map, normalMap };
}

function createCobblestonePBR(aniso: number): SimplePBRSet {
  const size = 512;
  const c = document.createElement('canvas'); c.width = size; c.height = size;
  const ctx = c.getContext('2d')!;
  const hc = document.createElement('canvas'); hc.width = size; hc.height = size;
  const hctx = hc.getContext('2d')!;
  ctx.fillStyle = '#5a5c60'; ctx.fillRect(0, 0, size, size);
  hctx.fillStyle = '#303030'; hctx.fillRect(0, 0, size, size);
  const rw = 32, rh = 24;
  for (let row = 0; row < size / rh + 1; row++) {
    const off = (row % 2) * (rw * 0.5);
    for (let col = -1; col < size / rw + 2; col++) {
      const shade = 128 + (hash2D(col, row) - 0.5) * 44;
      const warm = (hash2D(row + 7, col) - 0.5) * 14;
      ctx.fillStyle = `rgb(${Math.round(shade + warm)},${Math.round(shade)},${Math.round(shade - warm * 0.5)})`;
      ctx.fillRect(col * rw + off + 2, row * rh + 2, rw - 4, rh - 4);
      hctx.fillStyle = '#e0e0e0';
      hctx.fillRect(col * rw + off + 3, row * rh + 3, rw - 6, rh - 6);
    }
  }
  return { map: makeTex(c, THREE.SRGBColorSpace, aniso), normalMap: buildNormalFromHeight(hc, 1.9, aniso) };
}

function createPavedYardPBR(aniso: number): SimplePBRSet {
  const size = 512;
  const c = document.createElement('canvas'); c.width = size; c.height = size;
  const ctx = c.getContext('2d')!;
  const hc = document.createElement('canvas'); hc.width = size; hc.height = size;
  const hctx = hc.getContext('2d')!;
  ctx.fillStyle = '#9aa0a6'; ctx.fillRect(0, 0, size, size);
  hctx.fillStyle = '#a0a0a0'; hctx.fillRect(0, 0, size, size);
  for (let i = 0; i < 6500; i++) {
    const v = 136 + Math.floor(Math.random() * 44);
    ctx.fillStyle = `rgb(${v},${v + 1},${v + 3})`;
    ctx.fillRect(Math.random() * size, Math.random() * size, 2.5, 2.5);
  }
  ctx.strokeStyle = 'rgba(72,76,82,0.22)'; ctx.lineWidth = 2;
  for (let i = 0; i <= size; i += 64) {
    ctx.beginPath(); ctx.moveTo(i, 0); ctx.lineTo(i, size); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(0, i); ctx.lineTo(size, i); ctx.stroke();
    hctx.fillStyle = '#505050'; hctx.fillRect(i, 0, 2, size); hctx.fillRect(0, i, size, 2);
  }
  return { map: makeTex(c, THREE.SRGBColorSpace, aniso), normalMap: buildNormalFromHeight(hc, 1.15, aniso) };
}

function createGravelRoadPBR(aniso: number): RoadPBRSet {
  const size = 512;
  const c = document.createElement('canvas'); c.width = size; c.height = size;
  const ctx = c.getContext('2d')!;
  const hc = document.createElement('canvas'); hc.width = size; hc.height = size;
  const hctx = hc.getContext('2d')!;
  const rc = document.createElement('canvas'); rc.width = size; rc.height = size;
  const rctx = rc.getContext('2d')!;
  ctx.fillStyle = '#8b806d'; ctx.fillRect(0, 0, size, size);
  hctx.fillStyle = '#808080'; hctx.fillRect(0, 0, size, size);
  rctx.fillStyle = '#f0f0f0'; rctx.fillRect(0, 0, size, size);
  for (let i = 0; i < 18000; i++) {
    const x = Math.random() * size, y = Math.random() * size;
    const v = 96 + Math.floor(Math.random() * 82);
    ctx.fillStyle = `rgb(${v + 10},${v + 2},${v - 10})`;
    ctx.fillRect(x, y, 2.5, 2.5);
    const hv = 65 + Math.floor(Math.random() * 130);
    hctx.fillStyle = `rgb(${hv},${hv},${hv})`;
    hctx.fillRect(x, y, 2.5, 2.5);
  }
  return {
    map: makeTex(c, THREE.SRGBColorSpace, aniso),
    normalMap: buildNormalFromHeight(hc, 1.9, aniso),
    roughnessMap: makeTex(rc, THREE.NoColorSpace, aniso),
  };
}

function createStopLineTexture(aniso: number): THREE.CanvasTexture {
  const w = 128, h = 64;
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  const ctx = c.getContext('2d')!;
  ctx.clearRect(0, 0, w, h);
  ctx.fillStyle = 'rgba(246, 248, 250, 0.92)';
  ctx.fillRect(4, 24, w - 8, 16);
  return makeTex(c, THREE.SRGBColorSpace, aniso, THREE.ClampToEdgeWrapping, THREE.ClampToEdgeWrapping);
}

export function createProceduralTextureLibrary(rawMaxAniso: number): ProceduralTextureLibrary {
  const aniso = Math.max(1, Math.min(16, rawMaxAniso));
  const tracked: THREE.Texture[] = [];
  const reg = <T extends THREE.Texture>(t: T): T => {
    tracked.push(t);
    return t;
  };

  const groundRaw = createGroundPBR(aniso);
  const ground: SimplePBRSet = { map: reg(groundRaw.map), normalMap: reg(groundRaw.normalMap) };
  const fm = createFarmlandPBR(aniso);
  const farmland: SimplePBRSet = { map: reg(fm.map), normalMap: reg(fm.normalMap) };
  const cb = createCobblestonePBR(aniso);
  const cobblestone: SimplePBRSet = { map: reg(cb.map), normalMap: reg(cb.normalMap) };
  const py = createPavedYardPBR(aniso);
  const pavedYard: SimplePBRSet = { map: reg(py.map), normalMap: reg(py.normalMap) };
  const gr = createGravelRoadPBR(aniso);
  const gravelRoad: RoadPBRSet = { map: reg(gr.map), normalMap: reg(gr.normalMap), roughnessMap: reg(gr.roughnessMap) };
  const ja = createJunctionAsphaltPBR(aniso);
  const junctionAsphalt: RoadPBRSet = { map: reg(ja.map), normalMap: reg(ja.normalMap), roughnessMap: reg(ja.roughnessMap) };

  const rp = createRoadTierPBR('primary', aniso);
  const roadPrimary: RoadPBRSet = {
    map: reg(rp.map),
    normalMap: reg(rp.normalMap),
    roughnessMap: reg(rp.roughnessMap),
  };
  const rs = createRoadTierPBR('secondary', aniso);
  const roadSecondary: RoadPBRSet = {
    map: reg(rs.map),
    normalMap: reg(rs.normalMap),
    roughnessMap: reg(rs.roughnessMap),
  };
  const rm = createRoadTierPBR('minor', aniso);
  const roadMinor: RoadPBRSet = {
    map: reg(rm.map),
    normalMap: reg(rm.normalMap),
    roughnessMap: reg(rm.roughnessMap),
  };

  const crosswalk = reg(createCrosswalkTexture(aniso));
  const stopLine = reg(createStopLineTexture(aniso));
  const sw = createSidewalkPBR(aniso);
  const sidewalk: SimplePBRSet = { map: reg(sw.map), normalMap: reg(sw.normalMap) };

  const bc = createBridgeConcretePBR(aniso);
  const bridgeConcrete: RoadPBRSet = {
    map: reg(bc.map),
    normalMap: reg(bc.normalMap),
    roughnessMap: reg(bc.roughnessMap),
  };

  const wallIds: WallStyleId[] = [
    'house-cream',
    'house-white',
    'block-panel',
    'commercial',
    'civic',
    'historical',
    'glass-office',
    'industrial',
    'church-wall',
  ];
  const walls = {} as Record<WallStyleId, WallPBRSet>;
  for (const id of wallIds) {
    const w = createWallPBR(id, aniso);
    walls[id] = {
      map: reg(w.map),
      normalMap: reg(w.normalMap),
      emissiveMap: reg(w.emissiveMap),
    };
  }

  const roofIds: RoofStyleId[] = ['roof-terracotta', 'roof-slate', 'roof-flat', 'roof-copper'];
  const roofs = {} as Record<RoofStyleId, SimplePBRSet>;
  for (const id of roofIds) {
    const r = createRoofPBR(id, aniso);
    roofs[id] = { map: reg(r.map), normalMap: reg(r.normalMap) };
  }

  const bk = createBarkPBR(aniso);
  const bark: SimplePBRSet = { map: reg(bk.map), normalMap: reg(bk.normalMap) };
  const foliage = reg(createAlphaLeafClusterTexture(aniso));
  const waterNormalA = reg(createWaterNormalTexture(1.37, 16, aniso));
  const waterNormalB = reg(createWaterNormalTexture(4.91, 22, aniso));

  const lib: ProceduralTextureLibrary = {
    ground,
    farmland,
    cobblestone,
    pavedYard,
    gravelRoad,
    junctionAsphalt,
    roadPrimary,
    roadSecondary,
    roadMinor,
    crosswalk,
    stopLine,
    sidewalk,
    bridgeConcrete,
    walls,
    roofs,
    bark,
    foliage,
    waterNormalA,
    waterNormalB,
    dispose: () => {
      for (const tex of tracked) tex.dispose();
      tracked.length = 0;
    },
  };

  void hydrateRealPBRTextures(lib);
  return lib;
}

function loadImg(url: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = url;
  });
}

function paintCanvasTex(
  tex: THREE.CanvasTexture,
  size: number,
  draw: (ctx: CanvasRenderingContext2D, w: number, h: number) => void,
): void {
  const canvas = tex.image as HTMLCanvasElement;
  if (!canvas || !canvas.getContext) return;
  if (canvas.width !== size || canvas.height !== size) {
    canvas.width = size;
    canvas.height = size;
  }
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  draw(ctx, size, size);
  tex.needsUpdate = true;
}

function drawArchWindow(
  ctx: CanvasRenderingContext2D,
  ectx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  seed: number,
  warm = true,
): void {
  // Subtle recessed reveal shadow
  ctx.fillStyle = 'rgba(18, 22, 28, 0.42)';
  ctx.fillRect(x - 6, y - 6, w + 12, h + 12);
  // Crisp outer window frame
  ctx.fillStyle = '#dde1e6';
  ctx.fillRect(x - 3, y - 3, w + 6, h + 6);
  // Reflective multi-tone glass pane with subtle interior curtain/blind variation
  const tone = hash2D(seed * 2.1, x * 0.13 + y * 0.07);
  const g = ctx.createLinearGradient(x, y, x, y + h);
  if (tone < 0.33) {
    g.addColorStop(0, '#5a7898');
    g.addColorStop(0.55, '#2b4058');
    g.addColorStop(1, '#1a2736');
  } else if (tone < 0.66) {
    g.addColorStop(0, '#44607c');
    g.addColorStop(0.5, '#213347');
    g.addColorStop(1, '#131f2e');
  } else {
    g.addColorStop(0, '#6a829a');
    g.addColorStop(0.45, '#34495f');
    g.addColorStop(1, '#202e3e');
  }
  ctx.fillStyle = g;
  ctx.fillRect(x, y, w, h);

  // Subtle horizontal venetian blinds or curtain sheen on select windows
  if (tone > 0.55) {
    ctx.fillStyle = 'rgba(225, 220, 210, 0.22)';
    ctx.fillRect(x + 2, y + 2, w - 4, h * (0.28 + (tone - 0.55) * 0.6));
  }
  // Diagonal sky reflection streak
  ctx.fillStyle = 'rgba(205, 228, 250, 0.16)';
  ctx.beginPath();
  ctx.moveTo(x + 2, y + 2);
  ctx.lineTo(x + w * 0.52, y + 2);
  ctx.lineTo(x + w * 0.22, y + h - 2);
  ctx.lineTo(x + 2, y + h - 2);
  ctx.closePath();
  ctx.fill();

  // Mullions
  ctx.fillStyle = '#c8ced6';
  ctx.fillRect(x + w * 0.5 - 2, y, 4, h);
  ctx.fillRect(x, y + h * 0.42 - 1.5, w, 3);
  // Dark bottom sill shadow + stone sill + drip stain
  ctx.fillStyle = '#b4b9c0';
  ctx.fillRect(x - 10, y + h + 3, w + 20, 12);
  ctx.fillStyle = 'rgba(30, 32, 36, 0.22)';
  const drip = ctx.createLinearGradient(0, y + h + 15, 0, y + h + 46);
  drip.addColorStop(0, 'rgba(34, 32, 30, 0.22)');
  drip.addColorStop(1, 'rgba(34, 32, 30, 0.0)');
  ctx.fillStyle = drip;
  ctx.fillRect(x - 8, y + h + 15, w + 16, 32);

  if (hash2D(seed * 3.7, x * 0.09 + y * 0.05) < 0.44) {
    ectx.fillStyle = warm ? '#ffc97a' : '#b8e0ff';
    ectx.fillRect(x + 2, y + 2, w - 4, h - 4);
  }
}

function paintRoadOverlay(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  asphaltImg: HTMLImageElement,
  tier: 'primary' | 'secondary' | 'minor' | 'junction',
): void {
  // Base real Poly Haven asphalt_02 photograph!
  ctx.drawImage(asphaltImg, 0, 0, w, h);
  // Slightly deepen asphalt tone for crisp contrast against painted lane lines & car clearcoat
  ctx.fillStyle = tier === 'primary' ? 'rgba(18, 22, 28, 0.28)' : tier === 'secondary' ? 'rgba(20, 24, 30, 0.20)' : 'rgba(24, 28, 34, 0.12)';
  ctx.fillRect(0, 0, w, h);

  if (tier === 'junction') return;

  // Very subtle soft tire-wear tracks (zero harsh solid bars!)
  const tracks = tier === 'primary' ? [0.16, 0.34, 0.66, 0.84] : [0.24, 0.76];
  for (const t of tracks) {
    const cx = w * t;
    const g = ctx.createLinearGradient(cx - 48, 0, cx + 48, 0);
    g.addColorStop(0, 'rgba(0,0,0,0)');
    g.addColorStop(0.5, 'rgba(8,10,14,0.16)');
    g.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = g;
    ctx.fillRect(cx - 48, 0, 96, h);
  }

  // Painted edge shoulder lines
  ctx.fillStyle = tier === 'minor' ? 'rgba(226, 230, 236, 0.42)' : 'rgba(235, 239, 244, 0.82)';
  const ew = tier === 'minor' ? 8 : 12;
  ctx.fillRect(18, 0, ew, h);
  ctx.fillRect(w - 18 - ew, 0, ew, h);

  if (tier === 'primary') {
    ctx.fillStyle = 'rgba(236, 192, 58, 0.90)';
    ctx.fillRect(w * 0.5 - 15, 0, 9, h);
    ctx.fillRect(w * 0.5 + 6, 0, 9, h);
    ctx.fillStyle = 'rgba(242, 245, 249, 0.84)';
    for (const lx of [w * 0.25, w * 0.75]) {
      ctx.fillRect(lx - 5, 40, 10, 270);
      ctx.fillRect(lx - 5, 424, 10, 270);
    }
  } else if (tier === 'secondary') {
    ctx.fillStyle = 'rgba(242, 245, 249, 0.86)';
    ctx.fillRect(w * 0.5 - 8, 40, 16, 270);
    ctx.fillRect(w * 0.5 - 8, 424, 16, 270);
  } else {
    ctx.fillStyle = 'rgba(232, 236, 242, 0.42)';
    ctx.fillRect(w * 0.5 - 6, 70, 12, 210);
    ctx.fillRect(w * 0.5 - 6, 454, 12, 210);
  }

  // Subtle asphalt wear speckles punched over painted lines so they look genuinely worn in!
  for (let i = 0; i < 650; i++) {
    ctx.fillStyle = 'rgba(42, 46, 52, 0.28)';
    ctx.fillRect(Math.random() * w, Math.random() * h, 2, 2);
  }
}

async function hydrateRealPBRTextures(lib: ProceduralTextureLibrary): Promise<void> {
  const base = `${import.meta.env.BASE_URL}textures/`;
  const names = [
    'asphalt_diff', 'asphalt_nor', 'asphalt_rough',
    'sidewalk_diff', 'sidewalk_nor',
    'grass_diff', 'grass_nor',
    'cobble_diff', 'cobble_nor',
    'farmland_diff', 'farmland_nor',
    'concrete_diff', 'concrete_nor',
    'plaster_diff', 'plaster_nor',
    'roof_clay_diff', 'roof_clay_nor',
    'roof_slate_diff', 'roof_slate_nor',
    'metal_diff', 'metal_nor',
    'bark_diff', 'bark_nor',
    'gravel_diff', 'gravel_nor',
  ] as const;

  const loaded = await Promise.all(names.map((n) => loadImg(`${base}${n}.jpg`)));
  const imgs: Partial<Record<(typeof names)[number], HTMLImageElement>> = {};
  names.forEach((n, i) => {
    if (loaded[i]) imgs[n] = loaded[i]!;
  });

  // 1. Direct Photographic Terrain, Sidewalk, Roof, Bridge, Gravel & Bark PBR Maps
  if (imgs.grass_diff) paintCanvasTex(lib.ground.map, 768, (ctx, w, h) => {
    ctx.drawImage(imgs.grass_diff!, 0, 0, w, h);
  });
  if (imgs.grass_nor) paintCanvasTex(lib.ground.normalMap, 768, (ctx, w, h) => ctx.drawImage(imgs.grass_nor!, 0, 0, w, h));

  if (imgs.sidewalk_diff) paintCanvasTex(lib.sidewalk.map, 768, (ctx, w, h) => {
    ctx.drawImage(imgs.sidewalk_diff!, 0, 0, w, h);
    ctx.fillStyle = 'rgba(65, 72, 82, 0.16)';
    ctx.fillRect(0, 0, w, h);
  });
  if (imgs.sidewalk_nor) paintCanvasTex(lib.sidewalk.normalMap, 768, (ctx, w, h) => ctx.drawImage(imgs.sidewalk_nor!, 0, 0, w, h));

  if (imgs.cobble_diff) paintCanvasTex(lib.cobblestone.map, 768, (ctx, w, h) => ctx.drawImage(imgs.cobble_diff!, 0, 0, w, h));
  if (imgs.cobble_nor) paintCanvasTex(lib.cobblestone.normalMap, 768, (ctx, w, h) => ctx.drawImage(imgs.cobble_nor!, 0, 0, w, h));

  if (imgs.farmland_diff) paintCanvasTex(lib.farmland.map, 768, (ctx, w, h) => ctx.drawImage(imgs.farmland_diff!, 0, 0, w, h));
  if (imgs.farmland_nor) paintCanvasTex(lib.farmland.normalMap, 768, (ctx, w, h) => ctx.drawImage(imgs.farmland_nor!, 0, 0, w, h));

  if (imgs.gravel_diff) paintCanvasTex(lib.gravelRoad.map, 768, (ctx, w, h) => ctx.drawImage(imgs.gravel_diff!, 0, 0, w, h));
  if (imgs.gravel_nor) paintCanvasTex(lib.gravelRoad.normalMap, 768, (ctx, w, h) => ctx.drawImage(imgs.gravel_nor!, 0, 0, w, h));

  if (imgs.concrete_diff) paintCanvasTex(lib.bridgeConcrete.map, 768, (ctx, w, h) => ctx.drawImage(imgs.concrete_diff!, 0, 0, w, h));
  if (imgs.concrete_nor) paintCanvasTex(lib.bridgeConcrete.normalMap, 768, (ctx, w, h) => ctx.drawImage(imgs.concrete_nor!, 0, 0, w, h));

  if (imgs.roof_clay_diff) paintCanvasTex(lib.roofs['roof-terracotta'].map, 768, (ctx, w, h) => ctx.drawImage(imgs.roof_clay_diff!, 0, 0, w, h));
  if (imgs.roof_clay_nor) paintCanvasTex(lib.roofs['roof-terracotta'].normalMap, 768, (ctx, w, h) => ctx.drawImage(imgs.roof_clay_nor!, 0, 0, w, h));

  if (imgs.roof_slate_diff) paintCanvasTex(lib.roofs['roof-slate'].map, 768, (ctx, w, h) => ctx.drawImage(imgs.roof_slate_diff!, 0, 0, w, h));
  if (imgs.roof_slate_nor) paintCanvasTex(lib.roofs['roof-slate'].normalMap, 768, (ctx, w, h) => ctx.drawImage(imgs.roof_slate_nor!, 0, 0, w, h));

  if (imgs.concrete_diff) paintCanvasTex(lib.roofs['roof-flat'].map, 768, (ctx, w, h) => {
    ctx.drawImage(imgs.concrete_diff!, 0, 0, w, h);
    ctx.fillStyle = 'rgba(30, 34, 40, 0.42)';
    ctx.fillRect(0, 0, w, h);
  });
  if (imgs.concrete_nor) paintCanvasTex(lib.roofs['roof-flat'].normalMap, 768, (ctx, w, h) => ctx.drawImage(imgs.concrete_nor!, 0, 0, w, h));

  if (imgs.bark_diff) paintCanvasTex(lib.bark.map, 768, (ctx, w, h) => ctx.drawImage(imgs.bark_diff!, 0, 0, w, h));
  if (imgs.bark_nor) paintCanvasTex(lib.bark.normalMap, 768, (ctx, w, h) => ctx.drawImage(imgs.bark_nor!, 0, 0, w, h));

  // 2. Photographic Composite Roads & Crosswalk (real Poly Haven asphalt_02 + weathered markings)
  if (imgs.asphalt_diff) {
    const aImg = imgs.asphalt_diff;
    paintCanvasTex(lib.roadPrimary.map, 768, (ctx, w, h) => paintRoadOverlay(ctx, w, h, aImg, 'primary'));
    paintCanvasTex(lib.roadSecondary.map, 768, (ctx, w, h) => paintRoadOverlay(ctx, w, h, aImg, 'secondary'));
    paintCanvasTex(lib.roadMinor.map, 768, (ctx, w, h) => paintRoadOverlay(ctx, w, h, aImg, 'minor'));
    paintCanvasTex(lib.junctionAsphalt.map, 768, (ctx, w, h) => paintRoadOverlay(ctx, w, h, aImg, 'junction'));

    const cwCanvas = lib.crosswalk.image as HTMLCanvasElement;
    if (cwCanvas && cwCanvas.getContext) {
      const cwCtx = cwCanvas.getContext('2d')!;
      cwCtx.drawImage(aImg, 0, 0, cwCanvas.width, cwCanvas.height);
      cwCtx.fillStyle = 'rgba(20, 24, 30, 0.25)';
      cwCtx.fillRect(0, 0, cwCanvas.width, cwCanvas.height);
      cwCtx.fillStyle = 'rgba(242, 245, 248, 0.90)';
      const stripes = 8;
      const step = cwCanvas.width / stripes;
      for (let i = 0; i < stripes; i++) {
        cwCtx.fillRect(i * step + 6, 10, step - 12, cwCanvas.height - 20);
      }
      lib.crosswalk.needsUpdate = true;
    }
  }
  if (imgs.asphalt_nor) {
    const nImg = imgs.asphalt_nor;
    for (const set of [lib.roadPrimary, lib.roadSecondary, lib.roadMinor, lib.junctionAsphalt]) {
      paintCanvasTex(set.normalMap, 768, (ctx, w, h) => ctx.drawImage(nImg, 0, 0, w, h));
    }
  }
  if (imgs.asphalt_rough) {
    const rImg = imgs.asphalt_rough;
    for (const set of [lib.roadPrimary, lib.roadSecondary, lib.roadMinor, lib.junctionAsphalt]) {
      paintCanvasTex(set.roughnessMap, 768, (ctx, w, h) => ctx.drawImage(rImg, 0, 0, w, h));
    }
  }

  // 3. Photographic Composite 4-Story Seamless Architectural Facades (1024×1024, 256px/floor!)
  const wallBase = (
    id: WallStyleId,
    photo: HTMLImageElement | undefined,
    norPhoto: HTMLImageElement | undefined,
    tint: string,
    drawDetails: (ctx: CanvasRenderingContext2D, ectx: CanvasRenderingContext2D, size: number) => void,
  ) => {
    const wSet = lib.walls[id];
    const emCanvas = wSet.emissiveMap.image as HTMLCanvasElement;
    emCanvas.width = 1024;
    emCanvas.height = 1024;
    const ectx = emCanvas.getContext('2d')!;
    ectx.fillStyle = '#000000';
    ectx.fillRect(0, 0, 1024, 1024);

    paintCanvasTex(wSet.map, 1024, (ctx, size) => {
      if (photo) {
        ctx.drawImage(photo, 0, 0, size, size);
      }
      ctx.fillStyle = tint;
      ctx.fillRect(0, 0, size, size);
      drawDetails(ctx, ectx, size);
    });
    wSet.emissiveMap.needsUpdate = true;

    if (norPhoto) {
      paintCanvasTex(wSet.normalMap, 768, (ctx, w, h) => ctx.drawImage(norPhoto, 0, 0, w, h));
    }
  };

  wallBase('block-panel', imgs.concrete_diff, imgs.concrete_nor, 'rgba(218, 212, 202, 0.22)', (ctx, ectx, size) => {
    // 4 seamless floors × 256px
    for (let r = 0; r < 4; r++) {
      const fy = r * 256;
      // Horizontal floor slab seam + runoff shadow
      ctx.fillStyle = 'rgba(42, 44, 48, 0.34)';
      ctx.fillRect(0, fy, size, 6);
      const sg = ctx.createLinearGradient(0, fy + 6, 0, fy + 32);
      sg.addColorStop(0, 'rgba(38,38,38,0.18)');
      sg.addColorStop(1, 'rgba(38,38,38,0)');
      ctx.fillStyle = sg;
      ctx.fillRect(0, fy + 6, size, 26);

      for (let col = 0; col < 4; col++) {
        const bx = col * 256;
        ctx.fillStyle = 'rgba(48, 50, 54, 0.22)';
        ctx.fillRect(bx, fy, 4, 256);

        if (col === 1 || col === 2) {
          // Recessed balcony bay with railing & parapet
          ctx.fillStyle = 'rgba(26, 30, 36, 0.28)';
          ctx.fillRect(bx + 24, fy + 34, 208, 128);
          drawArchWindow(ctx, ectx, bx + 38, fy + 44, 180, 108, r * 17 + col * 9);
          ctx.fillStyle = 'rgba(136, 142, 150, 0.90)';
          ctx.fillRect(bx + 24, fy + 158, 208, 72);
          ctx.fillStyle = 'rgba(255,255,255,0.22)';
          ctx.fillRect(bx + 20, fy + 152, 216, 8);
          ctx.fillStyle = 'rgba(46, 50, 56, 0.32)';
          for (let rx = bx + 44; rx < bx + 220; rx += 28) ctx.fillRect(rx, fy + 164, 3, 60);
          ctx.fillStyle = 'rgba(24, 28, 34, 0.42)';
          ctx.fillRect(bx + 18, fy + 228, 220, 12);
        } else {
          drawArchWindow(ctx, ectx, bx + 54, fy + 58, 148, 128, r * 23 + col * 7);
        }
      }
    }
  });

  wallBase('house-cream', imgs.plaster_diff, imgs.plaster_nor, 'rgba(232, 204, 174, 0.32)', (ctx, ectx) => {
    for (let r = 0; r < 4; r++) {
      const fy = r * 256;
      for (let col = 0; col < 3; col++) {
        const wx = col * 341 + 96;
        drawArchWindow(ctx, ectx, wx, fy + 58, 148, 132, r * 11 + col * 5);
      }
    }
  });

  wallBase('house-white', imgs.plaster_diff, imgs.plaster_nor, 'rgba(240, 236, 228, 0.40)', (ctx, ectx) => {
    for (let r = 0; r < 4; r++) {
      const fy = r * 256;
      for (let col = 0; col < 3; col++) {
        const wx = col * 341 + 96;
        drawArchWindow(ctx, ectx, wx, fy + 58, 148, 132, r * 13 + col * 7);
      }
    }
  });

  wallBase('historical', imgs.plaster_diff, imgs.plaster_nor, 'rgba(224, 210, 184, 0.30)', (ctx, ectx, size) => {
    for (let r = 0; r < 4; r++) {
      const fy = r * 256;
      // Classical cornice belt + dentil molding
      ctx.fillStyle = '#ece5d6';
      ctx.fillRect(0, fy, size, 18);
      ctx.fillStyle = 'rgba(72, 60, 48, 0.28)';
      for (let x = 8; x < size; x += 24) ctx.fillRect(x, fy + 18, 12, 8);
      for (let col = 0; col < 4; col++) {
        const bx = col * 256;
        ctx.fillStyle = 'rgba(242, 236, 224, 0.65)';
        ctx.fillRect(bx, fy, 30, 256);
        drawArchWindow(ctx, ectx, bx + 78, fy + 52, 102, 152, r * 19 + col * 7);
      }
    }
  });

  wallBase('commercial', imgs.plaster_diff, imgs.plaster_nor, 'rgba(208, 214, 222, 0.28)', (ctx, ectx, size) => {
    for (let r = 0; r < 4; r++) {
      const fy = r * 256;
      ctx.fillStyle = 'rgba(54, 60, 70, 0.26)';
      ctx.fillRect(0, fy, size, 10);
      for (let col = 0; col < 4; col++) {
        const bx = col * 256;
        drawArchWindow(ctx, ectx, bx + 36, fy + 48, 184, 156, r * 15 + col * 11, true);
      }
    }
  });

  wallBase('civic', imgs.concrete_diff, imgs.concrete_nor, 'rgba(222, 216, 204, 0.28)', (ctx, ectx, size) => {
    for (let r = 0; r < 4; r++) {
      const fy = r * 256;
      ctx.fillStyle = 'rgba(70, 68, 62, 0.28)';
      ctx.fillRect(0, fy, size, 12);
      for (let col = 0; col < 5; col++) {
        const bx = col * 204;
        drawArchWindow(ctx, ectx, bx + 44, fy + 50, 118, 150, r * 21 + col * 3);
      }
    }
  });

  wallBase('industrial', imgs.metal_diff, imgs.metal_nor, 'rgba(130, 140, 152, 0.14)', (ctx, ectx, size) => {
    for (let col = 0; col < 4; col++) {
      drawArchWindow(ctx, ectx, col * 256 + 46, 96, 164, 72, col * 17, false);
    }
    ctx.fillStyle = 'rgba(40, 44, 52, 0.24)';
    ctx.fillRect(0, size - 48, size, 48);
  });

  wallBase('church-wall', imgs.plaster_diff, imgs.plaster_nor, 'rgba(244, 234, 212, 0.34)', (ctx, ectx, size) => {
    ctx.fillStyle = '#a85238';
    ctx.fillRect(0, 32, size, 18);
    ctx.fillRect(0, size - 90, size, 24);
    for (let col = 0; col < 4; col++) {
      const wx = col * 256 + 84;
      const wy = 240;
      ctx.fillStyle = '#a85238';
      ctx.beginPath();
      ctx.arc(wx + 44, wy, 52, Math.PI, 0);
      ctx.lineTo(wx + 96, wy + 250);
      ctx.lineTo(wx - 8, wy + 250);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = '#2d4466';
      ctx.beginPath();
      ctx.arc(wx + 44, wy, 40, Math.PI, 0);
      ctx.lineTo(wx + 84, wy + 236);
      ctx.lineTo(wx + 4, wy + 236);
      ctx.closePath();
      ctx.fill();
      ectx.fillStyle = '#ffbe66';
      ectx.fillRect(wx + 14, wy, 60, 224);
    }
  });
}
