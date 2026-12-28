import * as THREE from 'three';
import type { SkyLiveState } from '../render/Atmosphere';

export interface WaterPolygon {
  id: string;
  pts: Array<[number, number]>;
  waterY: number;
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

export interface WaterQueryResult {
  inWater: boolean;
  waterY: number;
  depth: number;
  seabedY: number;
  distFromShore: number;
}

interface WaterGroup {
  id: string;
  polys: WaterPolygon[];
  cells: string[];
}

const GRID_CELL_SIZE = 48;
const MAX_WATER_DEPTH = 4.5;
const SHORE_SLOPE_DIST = 6.0;
const BRIDGE_EXEMPTION_CLEARANCE = 1.5;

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

function minDistToEdges(px: number, pz: number, pts: Array<[number, number]>): number {
  let best = Infinity;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    const abx = b[0] - a[0];
    const abz = b[1] - a[1];
    const lenSq = abx * abx + abz * abz;
    const t = lenSq > 1e-9 ? Math.max(0, Math.min(1, ((px - a[0]) * abx + (pz - a[1]) * abz) / lenSq)) : 0;
    const d = Math.hypot(px - (a[0] + abx * t), pz - (a[1] + abz * t));
    if (d < best) best = d;
  }
  return best;
}

/**
 * Tileable isotropic ripple slope & height DataTexture (28 integer-frequency waves: RG = dx/dz, B = height).
 * Inspired by worldhood/src/sea.js — zero visible tiling stripes!
 */
export function createIsotropicRippleTexture(size = 128, seed = 7): THREE.DataTexture {
  let s = seed >>> 0;
  const rnd = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
  const waves: Array<[number, number, number, number]> = [];
  for (let i = 0; i < 28; i++) {
    let kx = 0;
    let ky = 0;
    do {
      kx = Math.round((rnd() * 2 - 1) * 11);
      ky = Math.round((rnd() * 2 - 1) * 11);
    } while (Math.hypot(kx, ky) < 2);
    waves.push([kx, ky, rnd() * Math.PI * 2, 1 / Math.pow(Math.hypot(kx, ky), 1.35)]);
  }
  const sx = new Float32Array(size * size);
  const sz = new Float32Array(size * size);
  const sh = new Float32Array(size * size);
  let maxSlope = 1e-5;
  let maxH = 1e-5;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let dx = 0, dz = 0, h = 0;
      for (const [kx, ky, ph, a] of waves) {
        const c = Math.cos(((kx * x + ky * y) * 2 * Math.PI) / size + ph) * a;
        dx += c * kx;
        dz += c * ky;
        h += c;
      }
      const idx = y * size + x;
      sx[idx] = dx;
      sz[idx] = dz;
      sh[idx] = h;
      maxSlope = Math.max(maxSlope, Math.abs(dx), Math.abs(dz));
      maxH = Math.max(maxH, Math.abs(h));
    }
  }
  const data = new Uint8Array(size * size * 4);
  for (let i = 0; i < size * size; i++) {
    data[i * 4] = Math.round(127.5 + (127 * sx[i]) / maxSlope);
    data[i * 4 + 1] = Math.round(127.5 + (127 * sz[i]) / maxSlope);
    data[i * 4 + 2] = Math.round(127.5 + (127 * sh[i]) / maxH);
    data[i * 4 + 3] = 255;
  }
  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.anisotropy = 4;
  tex.colorSpace = THREE.NoColorSpace;
  tex.needsUpdate = true;
  return tex;
}

const WATER_VERTEX = /* glsl */ `
#include <common>
#include <fog_pars_vertex>
varying vec3 vWaterWorld;
void main() {
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vWaterWorld = wp.xyz;
  vec4 mvPosition = viewMatrix * wp;
  gl_Position = projectionMatrix * mvPosition;
  #include <fog_vertex>
}
`;

// Outputs linear HDR color (tone mapping & sRGB handled ONCE by OutputPass!)
// Translucent Fresnel alpha (0.68 looking straight down -> 0.94 grazing) lets the sinking Punto remain visible!
const WATER_FRAGMENT = /* glsl */ `
uniform sampler2D uRipples;
uniform float uWaterTime;
uniform vec3 uDeep, uSkyHorizon, uSkyMid, uSkyZenith, uShore, uSunDir, uSunColor;
#include <common>
#include <fog_pars_fragment>
varying vec3 vWaterWorld;
void main() {
  vec2 p = vWaterWorld.xz;
  vec3 toCam = cameraPosition - vWaterWorld;
  float dist = length(toCam);
  vec3 V = toCam / max(dist, 0.001);

  // 3 rotated scrolling isotropic ripple layers
  vec2 s = texture2D(uRipples, p * 0.029 + uWaterTime * vec2(0.008, 0.003)).xy * 2.0 - 1.0;
  s += (texture2D(uRipples, mat2(0.8, -0.6, 0.6, 0.8) * p * 0.083 + uWaterTime * vec2(-0.013, 0.016)).xy * 2.0 - 1.0) * 0.72;
  s += (texture2D(uRipples, mat2(-0.28, 0.96, -0.96, -0.28) * p * 0.27 + uWaterTime * vec2(0.032, 0.024)).xy * 2.0 - 1.0) * 0.35 * (1.0 - smoothstep(20.0, 75.0, dist));

  // Wind gusts ("cat's paws")
  float gust = smoothstep(0.35, 0.8,
    texture2D(uRipples, p * 0.0042 + uWaterTime * vec2(0.0032, -0.0022)).z * 0.6 +
    texture2D(uRipples, p * 0.011 - uWaterTime * vec2(0.004, 0.0014)).z * 0.4
  );
  float strength = mix(0.095, 0.032, smoothstep(18.0, 320.0, dist)) * (0.75 + 0.6 * gust);
  vec3 N = normalize(vec3(-s.x * strength, 1.0, -s.y * strength));

  float NdV = clamp(dot(N, V), 0.0, 1.0);
  float fresnel = 0.03 + 0.97 * pow(1.0 - NdV, 5.0);
  vec3 R = reflect(-V, N);
  R.y = max(R.y, 0.0);

  // Live 3-stop sky dome reflection
  vec3 sky = mix(mix(uSkyHorizon, uSkyMid, smoothstep(0.0, 0.22, R.y)), uSkyZenith, smoothstep(0.12, 0.9, R.y));
  vec2 Rh = normalize(R.xz + vec2(1e-4, 0.0));
  vec2 Sh = normalize(uSunDir.xz + vec2(1e-4, 0.0));
  float toward = max(dot(Rh, Sh), 0.0);
  sky = mix(sky, uSunColor, pow(toward, 6.0) * (1.0 - smoothstep(0.0, 0.3, R.y)) * 0.24);
  sky = mix(sky, uShore, (1.0 - smoothstep(0.03, 0.24, R.y)) * 0.65);

  vec3 deep = uDeep * (0.85 + 0.3 * (s.x * 0.5 + 0.5)) * (1.0 - gust * 0.14);
  vec3 color = mix(deep, sky * 0.82, fresnel * (1.0 - gust * 0.15));

  // Sun glint + close-up specular sparkle facets
  float sun = max(dot(R, normalize(uSunDir)), 0.0);
  color += uSunColor * (pow(sun, 240.0) * 1.25 + pow(sun, 72.0) * 0.14 + pow(sun, 24.0) * 0.035) * (0.35 + 0.65 * fresnel);
  color += uSunColor * pow(sun, 820.0) * 3.8 * (1.0 - smoothstep(30.0, 160.0, dist)) * step(0.56, fract(s.x * 7.0 + s.y * 5.0));

  // Translucent alpha so the sinking Fiat Punto remains clearly readable beneath the surface!
  float alpha = mix(0.68, 0.94, fresnel);
  gl_FragColor = vec4(color, alpha);
  #include <fog_fragment>
}
`;

export class WaterSystem {
  public readonly material: THREE.ShaderMaterial;
  public readonly seabedMaterial: THREE.MeshStandardMaterial;

  private rippleTex: THREE.DataTexture;
  private groups = new Map<string, WaterGroup>();
  private grid = new Map<string, WaterPolygon[]>();
  private shiftX = 0;
  private shiftZ = 0;
  private scrollTime = 0;

  constructor() {
    this.rippleTex = createIsotropicRippleTexture(128, 7);
    const uniforms = THREE.UniformsUtils.merge([THREE.UniformsLib.fog]);
    Object.assign(uniforms, {
      uRipples: { value: this.rippleTex },
      uWaterTime: { value: 0 },
      uDeep: { value: new THREE.Color('#0c4f68') },
      uShore: { value: new THREE.Color('#2f5254') },
      uSkyHorizon: { value: new THREE.Color('#c2d4e2') },
      uSkyMid: { value: new THREE.Color('#6d9dd6') },
      uSkyZenith: { value: new THREE.Color('#2b64bd') },
      uSunDir: { value: new THREE.Vector3(-0.5, 0.72, 0.48).normalize() },
      uSunColor: { value: new THREE.Color('#fff1d6') },
    });

    this.material = new THREE.ShaderMaterial({
      name: 'WorldHoodPlusWater',
      uniforms,
      vertexShader: WATER_VERTEX,
      fragmentShader: WATER_FRAGMENT,
      transparent: true,
      depthWrite: false,
      fog: true,
    });

    this.seabedMaterial = new THREE.MeshStandardMaterial({
      color: 0x1b2b2c,
      roughness: 0.96,
      metalness: 0.0,
    });
  }

  /** Kept for compatibility with ChunkManager bootstrap. */
  public setNormalMaps(_a: THREE.CanvasTexture, _b: THREE.CanvasTexture): void {
    // Custom isotropic ripple DataTexture drives the Fresnel shader natively.
  }

  public syncSky(sky: SkyLiveState): void {
    const u = this.material.uniforms;
    u.uSkyHorizon.value.copy(sky.horizon);
    u.uSkyMid.value.copy(sky.mid);
    u.uSkyZenith.value.copy(sky.zenith);
    u.uSunColor.value.copy(sky.sunGlow);
    u.uSunDir.value.copy(sky.sunDir).normalize();
  }

  public tagWaterMesh(mesh: THREE.Mesh): void {
    mesh.userData.isWater = true;
    mesh.renderOrder = 2;
    mesh.castShadow = false;
    mesh.receiveShadow = false;
  }

  public registerWaterGroup(groupId: string, polys: WaterPolygon[]): void {
    this.unregisterWaterGroup(groupId);
    if (polys.length === 0) return;

    const touched = new Set<string>();
    const sx = this.shiftX;
    const sz = this.shiftZ;

    for (const poly of polys) {
      const cMinX = Math.floor((poly.minX - sx) / GRID_CELL_SIZE);
      const cMaxX = Math.floor((poly.maxX - sx) / GRID_CELL_SIZE);
      const cMinZ = Math.floor((poly.minZ - sz) / GRID_CELL_SIZE);
      const cMaxZ = Math.floor((poly.maxZ - sz) / GRID_CELL_SIZE);
      for (let cz = cMinZ; cz <= cMaxZ; cz++) {
        for (let cx = cMinX; cx <= cMaxX; cx++) {
          const key = `${cx},${cz}`;
          let arr = this.grid.get(key);
          if (!arr) {
            arr = [];
            this.grid.set(key, arr);
          }
          arr.push(poly);
          touched.add(key);
        }
      }
    }
    this.groups.set(groupId, { id: groupId, polys, cells: Array.from(touched) });
  }

  public unregisterWaterGroup(groupId: string): void {
    const group = this.groups.get(groupId);
    if (!group) return;
    this.groups.delete(groupId);
    const set = new Set(group.polys);
    for (const key of group.cells) {
      const arr = this.grid.get(key);
      if (!arr) continue;
      const filtered = arr.filter((p) => !set.has(p));
      if (filtered.length === 0) this.grid.delete(key);
      else this.grid.set(key, filtered);
    }
  }

  public shiftOrigin(delta: THREE.Vector3): void {
    this.shiftX -= delta.x;
    this.shiftZ -= delta.z;
  }

  public update(dt: number): void {
    this.scrollTime += dt;
    this.material.uniforms.uWaterTime.value = this.scrollTime;
  }

  /**
   * Fast spatial water volume lookup.
   * CRITICAL: Elevated bridges (y > waterY + 1.5m) are strictly exempted (`inWater = false`).
   */
  public getWaterInfoAt(worldX: number, worldY: number, worldZ: number): WaterQueryResult {
    if (this.grid.size === 0) {
      return { inWater: false, waterY: -999, depth: 0, seabedY: -999, distFromShore: 0 };
    }

    const qx = worldX - this.shiftX;
    const qz = worldZ - this.shiftZ;
    const arr = this.grid.get(`${Math.floor(qx / GRID_CELL_SIZE)},${Math.floor(qz / GRID_CELL_SIZE)}`);
    if (!arr || arr.length === 0) {
      return { inWater: false, waterY: -999, depth: 0, seabedY: -999, distFromShore: 0 };
    }

    for (let i = 0; i < arr.length; i++) {
      const poly = arr[i];
      if (qx < poly.minX || qx > poly.maxX || qz < poly.minZ || qz > poly.maxZ) continue;
      if (!pointInPolygon(qx, qz, poly.pts)) continue;

      const waterY = poly.waterY;
      if (worldY > waterY + BRIDGE_EXEMPTION_CLEARANCE) {
        return { inWater: false, waterY, depth: 0, seabedY: waterY - MAX_WATER_DEPTH, distFromShore: 0 };
      }

      const dist = minDistToEdges(qx, qz, poly.pts);
      const slopeT = Math.min(1, dist / SHORE_SLOPE_DIST);
      const seabedY = waterY - (0.35 + slopeT * (MAX_WATER_DEPTH - 0.35));
      const depth = Math.max(0, waterY - worldY);
      return { inWater: true, waterY, depth, seabedY, distFromShore: dist };
    }

    return { inWater: false, waterY: -999, depth: 0, seabedY: -999, distFromShore: 0 };
  }

  public clear(): void {
    this.groups.clear();
    this.grid.clear();
    this.shiftX = 0;
    this.shiftZ = 0;
  }

  public dispose(): void {
    this.clear();
    this.rippleTex.dispose();
    this.material.dispose();
    this.seabedMaterial.dispose();
  }
}
