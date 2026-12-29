import * as THREE from 'three';
import {
  createProceduralTextureLibrary,
  type ProceduralTextureLibrary,
  type RoofStyleId,
  type WallStyleId,
} from '../render/ProceduralTextures';
import type { SolidPolygon } from './CollisionSystem';
import { resolveBuildingPalette } from './MaterialPalette';
import { WEATHER_UNIFORMS } from '../render/WeatherUniforms';

export type { WallStyleId, RoofStyleId };

function hash2D(x: number, y: number): number {
  const s = Math.sin(x * 127.1 + y * 311.7) * 43758.5453123;
  return s - Math.floor(s);
}

function ringSignedAreaXZ(pts: Array<[number, number]>): number {
  let sum = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    sum += a[0] * -b[1] - b[0] * -a[1];
  }
  return sum * 0.5;
}

/**
 * Gently insets building footprint vertices inward along averaged edge normals (~0.045m)
 * so adjacent shared/party walls in dense Bucharest NEVER suffer coplanar diagonal Z-fighting.
 * Safely skips/clamps skinny footprints (< 3m) so concave rings can never invert.
 */
function insetPolygonXZ(
  ring: Array<[number, number]>,
  insetDist: number,
  spanX: number,
  spanZ: number,
): Array<[number, number]> {
  const minSpan = Math.min(spanX, spanZ);
  if (ring.length < 3 || minSpan < 3.0) return ring;
  const effInset = Math.min(insetDist, minSpan * 0.08);
  if (effInset < 0.008) return ring;

  const n = ring.length;
  const out: Array<[number, number]> = new Array(n);
  // Compute signed area in (x, z) to orient inward normals reliably
  let signedXZ = 0;
  for (let i = 0; i < n; i++) {
    const a = ring[i];
    const b = ring[(i + 1) % n];
    signedXZ += a[0] * b[1] - b[0] * a[1];
  }
  const sign = signedXZ >= 0 ? 1 : -1;

  for (let i = 0; i < n; i++) {
    const prev = ring[(i - 1 + n) % n];
    const curr = ring[i];
    const next = ring[(i + 1) % n];

    const e1x = curr[0] - prev[0];
    const e1z = curr[1] - prev[1];
    const l1 = Math.hypot(e1x, e1z) || 1;
    const e2x = next[0] - curr[0];
    const e2z = next[1] - curr[1];
    const l2 = Math.hypot(e2x, e2z) || 1;

    // Inward normals perpendicular to edges
    const n1x = (-e1z / l1) * sign;
    const n1z = (e1x / l1) * sign;
    const n2x = (-e2z / l2) * sign;
    const n2z = (e2x / l2) * sign;

    let bx = n1x + n2x;
    let bz = n1z + n2z;
    const bl = Math.hypot(bx, bz);
    if (bl < 0.2) {
      bx = n1x;
      bz = n1z;
    } else {
      bx /= bl;
      bz /= bl;
    }
    const dot = Math.max(0.45, bx * n1x + bz * n1z);
    const miter = Math.min(effInset * 1.6, effInset / dot);
    out[i] = [curr[0] + bx * miter, curr[1] + bz * miter];
  }

  // Guard against degenerate/inverted inset
  let outArea = 0;
  for (let i = 0; i < n; i++) {
    const a = out[i];
    const b = out[(i + 1) % n];
    outArea += a[0] * b[1] - b[0] * a[1];
  }
  if (Math.sign(outArea) !== Math.sign(signedXZ) || Math.abs(outArea) < Math.abs(signedXZ) * 0.5) {
    return ring;
  }
  return out;
}

export function normalizeGeometry(
  raw: THREE.BufferGeometry,
  keepColor = false,
): THREE.BufferGeometry | null {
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
    if (k === 'position' || k === 'normal' || k === 'uv') continue;
    if (keepColor && k === 'color') continue;
    g.deleteAttribute(k);
  }
  return g;
}

export function paintVertexColor(geom: THREE.BufferGeometry, color: THREE.Color): void {
  const count = geom.attributes.position.count;
  const arr = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    arr[i * 3] = color.r;
    arr[i * 3 + 1] = color.g;
    arr[i * 3 + 2] = color.b;
  }
  geom.setAttribute('color', new THREE.BufferAttribute(arr, 3));
}

export class BuildingFactory {
  public readonly textures: ProceduralTextureLibrary;

  public readonly groundMaterial: THREE.MeshStandardMaterial;
  public readonly parkMaterial: THREE.MeshStandardMaterial;
  public readonly farmlandMaterial: THREE.MeshStandardMaterial;
  public readonly cobblestoneMaterial: THREE.MeshStandardMaterial;
  public readonly pavedYardMaterial: THREE.MeshStandardMaterial;
  public readonly gravelRoadMaterial: THREE.MeshStandardMaterial;
  public readonly junctionAsphaltMaterial: THREE.MeshStandardMaterial;
  public readonly sidewalkMaterial: THREE.MeshStandardMaterial;
  public readonly roadPrimaryMaterial: THREE.MeshStandardMaterial;
  public readonly roadSecondaryMaterial: THREE.MeshStandardMaterial;
  public readonly roadMinorMaterial: THREE.MeshStandardMaterial;
  public readonly crosswalkMaterial: THREE.MeshStandardMaterial;
  public readonly stopLineMaterial: THREE.MeshStandardMaterial;
  public readonly concreteMaterial: THREE.MeshStandardMaterial;
  public readonly guardrailMaterial: THREE.MeshStandardMaterial;
  public readonly railBallastMaterial: THREE.MeshStandardMaterial;
  public readonly railSteelMaterial: THREE.MeshStandardMaterial;
  public readonly barkMaterial: THREE.MeshStandardMaterial;
  public readonly foliageMaterial: THREE.MeshStandardMaterial;
  public readonly goldDomeMaterial: THREE.MeshPhysicalMaterial;
  public readonly copperDomeMaterial: THREE.MeshPhysicalMaterial;
  public readonly lampPoleMaterial: THREE.MeshStandardMaterial;
  public readonly lampBulbMaterial: THREE.MeshStandardMaterial;

  public readonly wallMaterials: Record<WallStyleId, THREE.MeshStandardMaterial>;
  public readonly roofMaterials: Record<RoofStyleId, THREE.MeshStandardMaterial>;

  private wettableBaseRoughness = new Map<THREE.MeshStandardMaterial, number>();

  constructor(maxAniso: number) {
    this.textures = createProceduralTextureLibrary(maxAniso);

    // Deterministic polygonOffset + renderOrder layers preventing ANY ground/road overlap
    this.groundMaterial = new THREE.MeshStandardMaterial({
      color: 0xd0dac4,
      map: this.textures.ground.map,
      normalMap: this.textures.ground.normalMap,
      normalScale: new THREE.Vector2(0.55, 0.55),
      roughness: 0.94,
      metalness: 0.0,
      polygonOffset: true,
      polygonOffsetFactor: 2,
      polygonOffsetUnits: 2,
    });

    this.parkMaterial = new THREE.MeshStandardMaterial({
      color: 0x8ab87e,
      map: this.textures.ground.map,
      roughness: 0.95,
      metalness: 0.0,
      polygonOffset: true,
      polygonOffsetFactor: 6,
      polygonOffsetUnits: 6,
    });

    this.farmlandMaterial = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: this.textures.farmland.map,
      normalMap: this.textures.farmland.normalMap,
      normalScale: new THREE.Vector2(0.7, 0.7),
      roughness: 0.96,
      polygonOffset: true,
      polygonOffsetFactor: 6,
      polygonOffsetUnits: 6,
    });

    this.cobblestoneMaterial = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: this.textures.cobblestone.map,
      normalMap: this.textures.cobblestone.normalMap,
      normalScale: new THREE.Vector2(0.75, 0.75),
      roughness: 0.85,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    });

    this.pavedYardMaterial = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: this.textures.pavedYard.map,
      normalMap: this.textures.pavedYard.normalMap,
      normalScale: new THREE.Vector2(0.45, 0.45),
      roughness: 0.92,
      polygonOffset: true,
      polygonOffsetFactor: 8,
      polygonOffsetUnits: 8,
    });

    this.gravelRoadMaterial = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: this.textures.gravelRoad.map,
      normalMap: this.textures.gravelRoad.normalMap,
      normalScale: new THREE.Vector2(0.75, 0.75),
      roughnessMap: this.textures.gravelRoad.roughnessMap,
      roughness: 0.96,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    });

    this.junctionAsphaltMaterial = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: this.textures.junctionAsphalt.map,
      normalMap: this.textures.junctionAsphalt.normalMap,
      normalScale: new THREE.Vector2(0.55, 0.55),
      roughnessMap: this.textures.junctionAsphalt.roughnessMap,
      roughness: 0.88,
      metalness: 0.05,
      polygonOffset: true,
      polygonOffsetFactor: -4,
      polygonOffsetUnits: -4,
    });

    this.sidewalkMaterial = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: this.textures.sidewalk.map,
      normalMap: this.textures.sidewalk.normalMap,
      normalScale: new THREE.Vector2(0.5, 0.5),
      roughness: 0.88,
      metalness: 0.02,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -1,
    });

    this.roadMinorMaterial = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: this.textures.roadMinor.map,
      normalMap: this.textures.roadMinor.normalMap,
      normalScale: new THREE.Vector2(0.55, 0.55),
      roughnessMap: this.textures.roadMinor.roughnessMap,
      roughness: 0.92,
      metalness: 0.04,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    });

    this.roadSecondaryMaterial = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: this.textures.roadSecondary.map,
      normalMap: this.textures.roadSecondary.normalMap,
      normalScale: new THREE.Vector2(0.55, 0.55),
      roughnessMap: this.textures.roadSecondary.roughnessMap,
      roughness: 0.9,
      metalness: 0.05,
      polygonOffset: true,
      polygonOffsetFactor: -3,
      polygonOffsetUnits: -3,
    });

    this.roadPrimaryMaterial = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: this.textures.roadPrimary.map,
      normalMap: this.textures.roadPrimary.normalMap,
      normalScale: new THREE.Vector2(0.58, 0.58),
      roughnessMap: this.textures.roadPrimary.roughnessMap,
      roughness: 0.88,
      metalness: 0.06,
      polygonOffset: true,
      polygonOffsetFactor: -4,
      polygonOffsetUnits: -4,
    });

    this.crosswalkMaterial = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: this.textures.crosswalk,
      transparent: true,
      roughness: 0.72,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -7,
      polygonOffsetUnits: -7,
    });

    this.stopLineMaterial = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: this.textures.stopLine,
      transparent: true,
      roughness: 0.72,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -5,
      polygonOffsetUnits: -5,
    });

    this.concreteMaterial = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: this.textures.bridgeConcrete.map,
      normalMap: this.textures.bridgeConcrete.normalMap,
      normalScale: new THREE.Vector2(0.65, 0.65),
      roughnessMap: this.textures.bridgeConcrete.roughnessMap,
      roughness: 0.86,
      metalness: 0.05,
    });

    this.guardrailMaterial = new THREE.MeshStandardMaterial({
      color: 0xb2bac4,
      roughness: 0.36,
      metalness: 0.74,
    });

    this.railBallastMaterial = new THREE.MeshStandardMaterial({
      color: 0x5d564e,
      roughness: 0.96,
      metalness: 0.02,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    });

    this.railSteelMaterial = new THREE.MeshStandardMaterial({
      color: 0x8a939e,
      roughness: 0.28,
      metalness: 0.9,
    });

    this.barkMaterial = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: this.textures.bark.map,
      normalMap: this.textures.bark.normalMap,
      normalScale: new THREE.Vector2(0.8, 0.8),
      roughness: 0.94,
    });

    // Alpha-cutout multi-species botanical leaf cluster cards (zero primitive spheres or cones!)
    this.foliageMaterial = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: this.textures.foliage,
      alphaTest: 0.45,
      side: THREE.DoubleSide,
      roughness: 0.82,
    });

    this.goldDomeMaterial = new THREE.MeshPhysicalMaterial({
      color: 0xd9aa3c,
      metalness: 0.92,
      roughness: 0.2,
      clearcoat: 0.85,
      envMapIntensity: 1.5,
    });

    this.copperDomeMaterial = new THREE.MeshPhysicalMaterial({
      color: 0x588a77,
      metalness: 0.64,
      roughness: 0.3,
      clearcoat: 0.55,
      envMapIntensity: 1.3,
    });

    this.lampPoleMaterial = new THREE.MeshStandardMaterial({
      color: 0x262c34,
      roughness: 0.42,
      metalness: 0.78,
    });

    this.lampBulbMaterial = new THREE.MeshStandardMaterial({
      color: 0xfff0cc,
      emissive: new THREE.Color(0xffb858),
      emissiveIntensity: 0.35,
      roughness: 0.15,
    });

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
    this.wallMaterials = {} as Record<WallStyleId, THREE.MeshStandardMaterial>;
    for (const id of wallIds) {
      const pbr = this.textures.walls[id];
      const mat = new THREE.MeshStandardMaterial({
        color: 0xffffff,
        map: pbr.map,
        normalMap: pbr.normalMap,
        normalScale: new THREE.Vector2(0.58, 0.58),
        emissive: new THREE.Color(id === 'glass-office' ? 0xb8e0ff : 0xffca78),
        emissiveMap: pbr.emissiveMap,
        emissiveIntensity: 0.0,
        roughness: id === 'glass-office' ? 0.16 : 0.78,
        metalness: id === 'glass-office' ? 0.82 : 0.04,
        vertexColors: true,
      });

      // Per-apartment hash-lit warm windows after dark (WorldHood-inspired, zero daylight cost!)
      if (id !== 'industrial' && id !== 'church-wall') {
        const isOffice = id === 'glass-office';
        mat.onBeforeCompile = (shader) => {
          shader.uniforms.uNight = WEATHER_UNIFORMS.night;
          shader.vertexShader = shader.vertexShader
            .replace('#include <common>', '#include <common>\nvarying vec3 vLitWorld;')
            .replace('#include <project_vertex>', '#include <project_vertex>\nvLitWorld = (modelMatrix * vec4(transformed, 1.0)).xyz;');
          shader.fragmentShader = shader.fragmentShader
            .replace('#include <common>', '#include <common>\nuniform float uNight;\nvarying vec3 vLitWorld;')
            .replace(
              '#include <emissivemap_fragment>',
              `#include <emissivemap_fragment>
              if (uNight > 0.02) {
                vec3 cell = floor(vLitWorld * vec3(0.37, 0.32, 0.37));
                float h = fract(sin(mod(dot(cell, vec3(1.0, 57.0, 113.0)), 997.0) * 1.371) * 43758.5);
                float lum = dot(diffuseColor.rgb, vec3(0.299, 0.587, 0.114));
                float isGlass = 1.0 - smoothstep(${isOffice ? '0.26' : '0.16'}, ${isOffice ? '0.42' : '0.27'}, lum);
                float on = step(${isOffice ? '0.52' : '0.48'}, h) * uNight * isGlass;
                vec3 warm = ${isOffice ? 'mix(vec3(0.75, 0.88, 1.0), vec3(1.0, 0.9, 0.68), fract(h * 7.3))' : 'mix(vec3(1.0, 0.66, 0.34), vec3(1.0, 0.88, 0.64), fract(h * 7.3))'};
                totalEmissiveRadiance += warm * on * (0.65 + 0.5 * fract(h * 13.1));
              }`,
            );
        };
        mat.customProgramCacheKey = () => `wh-litwin-${id}`;
      }
      this.wallMaterials[id] = mat;
    }

    // Track road & sidewalk base roughness for smooth wet-weather reflections
    for (const m of [
      this.roadPrimaryMaterial,
      this.roadSecondaryMaterial,
      this.roadMinorMaterial,
      this.junctionAsphaltMaterial,
      this.cobblestoneMaterial,
      this.sidewalkMaterial,
    ]) {
      this.wettableBaseRoughness.set(m, m.roughness);
    }

    const roofIds: RoofStyleId[] = ['roof-terracotta', 'roof-slate', 'roof-flat', 'roof-copper'];
    this.roofMaterials = {} as Record<RoofStyleId, THREE.MeshStandardMaterial>;
    for (const id of roofIds) {
      const rPbr = this.textures.roofs[id];
      this.roofMaterials[id] = new THREE.MeshStandardMaterial({
        color: 0xffffff,
        map: rPbr.map,
        normalMap: rPbr.normalMap,
        normalScale: new THREE.Vector2(0.65, 0.65),
        roughness: id === 'roof-slate' || id === 'roof-copper' ? 0.52 : 0.86,
        metalness: id === 'roof-copper' ? 0.58 : id === 'roof-slate' ? 0.28 : 0.04,
      });
    }
  }

  public setNightMode(isDark: boolean): void {
    // Wall window glow is now smoothly driven per-apartment by WEATHER_UNIFORMS.night!
    for (const mat of Object.values(this.wallMaterials)) {
      mat.emissiveIntensity = isDark ? 0.25 : 0.0;
    }
    this.lampBulbMaterial.emissiveIntensity = isDark ? 4.2 : 0.35;
    this.groundMaterial.color.set(isDark ? 0x454e56 : 0xd0dac4);
    this.parkMaterial.color.set(isDark ? 0x3b5c3e : 0x8ab87e);
  }

  /**
   * Creates a per-tile 3D terrain material with OSM biome splatting baked onto the actual
   * 128×128 terrain triangles (ZERO floating landuse/park/plaza sheets!).
   */
  public createTerrainTileMaterial(
    biomeMap: THREE.CanvasTexture,
    tileWidth: number,
    tileDepth: number,
  ): THREE.MeshStandardMaterial {
    const mat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: this.textures.ground.map,
      normalMap: this.textures.ground.normalMap,
      normalScale: new THREE.Vector2(0.85, 0.85),
      roughness: 0.94,
      metalness: 0.0,
      polygonOffset: true,
      polygonOffsetFactor: 2,
      polygonOffsetUnits: 2,
    });

    mat.onBeforeCompile = (shader) => {
      shader.uniforms.uBiomeMap = { value: biomeMap };
      shader.uniforms.uFarmlandMap = { value: this.textures.farmland.map };
      shader.uniforms.uCobbleMap = { value: this.textures.cobblestone.map };
      shader.uniforms.uTileSize = { value: new THREE.Vector2(tileWidth, tileDepth) };
      shader.uniforms.uNight = WEATHER_UNIFORMS.night;
      shader.uniforms.uWetness = WEATHER_UNIFORMS.wetness;

      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nvarying vec2 vBiomeUv;')
        .replace('#include <uv_vertex>', '#include <uv_vertex>\nvBiomeUv = uv;');

      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          `#include <common>
          uniform sampler2D uBiomeMap;
          uniform sampler2D uFarmlandMap;
          uniform sampler2D uCobbleMap;
          uniform vec2 uTileSize;
          uniform float uNight;
          uniform float uWetness;
          varying vec2 vBiomeUv;`,
        )
        .replace(
          '#include <map_fragment>',
          `#include <map_fragment>
          vec3 bMask = texture2D(uBiomeMap, vBiomeUv).rgb;
          vec2 tileMeters = vBiomeUv * uTileSize;
          // Dual-scale metric photographic leafy_grass with boosted micro-contrast & macro meadow breakup!
          vec3 grassFine = texture2D(map, tileMeters / 3.4).rgb;
          vec3 grassMacro = texture2D(map, tileMeters / 17.5 + vec2(0.37, 0.61)).rgb;
          float meadowPatch = 0.86 + 0.14 * sin(tileMeters.x * 0.13 + sin(tileMeters.y * 0.09) * 1.6) * cos(tileMeters.y * 0.11);
          float microTuft = 0.90 + 0.22 * fract(sin(dot(floor(tileMeters * 2.2), vec2(12.9898, 78.233))) * 43758.5453);
          vec3 grassBlend = mix(grassFine, grassMacro, 0.42);
          grassBlend = max(vec3(0.01), (grassBlend - 0.12) * 1.45 + 0.12);
          diffuseColor.rgb = grassBlend * vec3(0.84, 1.12, 0.66) * meadowPatch * mix(1.0, microTuft, 0.32);
          float parkW = bMask.r;
          float farmW = bMask.g;
          float cobbleFull = smoothstep(0.55, 0.95, bMask.b);
          float urbanW = smoothstep(0.08, 0.34, bMask.b) * (1.0 - cobbleFull) * (1.0 - parkW) * (1.0 - farmW);
          if (farmW > 0.01) {
            vec3 farmCol = texture2D(uFarmlandMap, tileMeters / 12.0).rgb;
            diffuseColor.rgb = mix(diffuseColor.rgb, farmCol, farmW * 0.72);
          }
          if (parkW > 0.01) {
            vec3 parkCol = diffuseColor.rgb * vec3(0.84, 1.08, 0.76);
            diffuseColor.rgb = mix(diffuseColor.rgb, parkCol, parkW * 0.65);
          }
          if (urbanW > 0.01) {
            vec3 yardCol = vec3(0.28, 0.30, 0.28);
            diffuseColor.rgb = mix(diffuseColor.rgb, yardCol, urbanW * 0.14);
          }
          if (cobbleFull > 0.01) {
            vec3 cobCol = texture2D(uCobbleMap, tileMeters / 3.8).rgb;
            diffuseColor.rgb = mix(diffuseColor.rgb, cobCol, cobbleFull);
          }
          diffuseColor.rgb *= mix(1.0, 0.44, uNight) * mix(1.0, 0.78, uWetness * (0.35 + 0.65 * cobbleFull));`,
        )
        .replace(
          '#include <roughnessmap_fragment>',
          `#include <roughnessmap_fragment>
          float cobWetMask = smoothstep(0.55, 0.95, texture2D(uBiomeMap, vBiomeUv).b);
          roughnessFactor = mix(roughnessFactor, max(0.18, roughnessFactor * 0.32), cobWetMask * uWetness);`,
        );
    };
    mat.customProgramCacheKey = () => 'worlddrive-terrain-splat-v3';
    return mat;
  }

  public updateWeatherSurface(wetness: number, night: number): void {
    const w = Math.max(0, Math.min(1, wetness));
    const n = Math.max(0, Math.min(1, night));
    for (const [mat, baseRough] of this.wettableBaseRoughness) {
      mat.roughness = Math.max(0.14, baseRough * (1 - w * 0.74));
      const shade = 1 - w * 0.26;
      mat.color.setRGB(shade, shade, shade);
    }
    this.lampBulbMaterial.emissiveIntensity = 0.35 + n * 3.85;
  }

  /**
   * Batches a Romanian Orthodox Church directly into shared wall/dome geometry buckets
   * (zero extra draw calls per church — huge FPS boost in dense Bucharest!).
   */
  public appendOrthodoxChurchGeoms(
    x: number,
    y: number,
    z: number,
    yaw: number,
    goldDome: boolean,
    wallOut: THREE.BufferGeometry[],
    goldOut: THREE.BufferGeometry[],
    copperOut: THREE.BufferGeometry[],
  ): void {
    const white = new THREE.Color(0xfaf6f0);
    const domeOut = goldDome ? goldOut : copperOut;
    const mat4 = new THREE.Matrix4().compose(
      new THREE.Vector3(x, y, z),
      new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw),
      new THREE.Vector3(1, 1, 1),
    );
    const pushPart = (raw: THREE.BufferGeometry, target: THREE.BufferGeometry[], withColor: boolean) => {
      raw.applyMatrix4(mat4);
      const g = normalizeGeometry(raw, false);
      if (!g) return;
      if (withColor) paintVertexColor(g, white);
      target.push(g);
    };

    pushPart(new THREE.BoxGeometry(11, 8.2, 20).translate(0, 4.1, 0), wallOut, true);
    pushPart(new THREE.BoxGeometry(16, 7.6, 8.5).translate(0, 3.8, -1.5), wallOut, true);
    pushPart(new THREE.BoxGeometry(6.4, 5.2, 4.5).translate(0, 2.6, 11.5), wallOut, true);
    pushPart(new THREE.CylinderGeometry(3.2, 3.3, 6.5, 8).translate(0, 12.2, -1.5), wallOut, true);
    pushPart(new THREE.CylinderGeometry(2.1, 2.25, 6.0, 8).translate(0, 11.2, 7.6), wallOut, true);

    pushPart(new THREE.ConeGeometry(8.8, 3.2, 4).rotateY(Math.PI / 4).scale(1, 1, 1.75).translate(0, 9.7, 0), domeOut, false);
    pushPart(new THREE.SphereGeometry(3.4, 14, 10, 0, Math.PI * 2, 0, Math.PI * 0.58).translate(0, 15.1, -1.5), domeOut, false);
    pushPart(new THREE.SphereGeometry(2.25, 10, 8, 0, Math.PI * 2, 0, Math.PI * 0.58).translate(0, 14.0, 7.6), domeOut, false);

    // Orthodox crosses
    for (const [cx, cy, cz, s] of [[0, 18.4, -1.5, 1.15], [0, 16.1, 7.6, 0.85]]) {
      pushPart(new THREE.BoxGeometry(0.14 * s, 2.4 * s, 0.14 * s).translate(cx, cy + 1.2 * s, cz), goldOut, false);
      pushPart(new THREE.BoxGeometry(1.1 * s, 0.14 * s, 0.14 * s).translate(cx, cy + 1.75 * s, cz), goldOut, false);
    }
  }
  public buildOrthodoxChurch(x: number, y: number, z: number, yaw: number, goldDome: boolean): THREE.Group {
    const g = new THREE.Group();
    g.position.set(x, y, z);
    g.rotation.y = yaw;

    const wallMat = this.wallMaterials['church-wall'];
    const domeMat = goldDome ? this.goldDomeMaterial : this.copperDomeMaterial;
    const white = new THREE.Color(0xfaf6f0);

    const addBox = (w: number, h: number, d: number, ox: number, oy: number, oz: number) => {
      const geo = normalizeGeometry(new THREE.BoxGeometry(w, h, d), false);
      if (!geo) return;
      paintVertexColor(geo, white);
      const m = new THREE.Mesh(geo, wallMat);
      m.position.set(ox, oy, oz);
      m.castShadow = true;
      m.receiveShadow = true;
      g.add(m);
    };

    addBox(11, 8.2, 20, 0, 4.1, 0);
    addBox(16, 7.6, 8.5, 0, 3.8, -1.5);
    addBox(6.4, 5.2, 4.5, 0, 2.6, 11.5);

    const roof = new THREE.Mesh(new THREE.ConeGeometry(8.8, 3.2, 4).rotateY(Math.PI / 4), domeMat);
    roof.scale.set(1.0, 1.0, 1.75);
    roof.position.set(0, 9.7, 0);
    roof.castShadow = true;
    g.add(roof);

    const drumGeo = normalizeGeometry(new THREE.CylinderGeometry(3.2, 3.3, 6.5, 8), false);
    if (drumGeo) {
      paintVertexColor(drumGeo, white);
      const drum = new THREE.Mesh(drumGeo, wallMat);
      drum.position.set(0, 12.2, -1.5);
      drum.castShadow = true;
      g.add(drum);
    }

    const dome = new THREE.Mesh(
      new THREE.SphereGeometry(3.4, 16, 12, 0, Math.PI * 2, 0, Math.PI * 0.58),
      domeMat,
    );
    dome.position.set(0, 15.1, -1.5);
    dome.castShadow = true;
    g.add(dome);

    const addCross = (cx: number, cy: number, cz: number, s = 1.0) => {
      const v = new THREE.Mesh(new THREE.BoxGeometry(0.14 * s, 2.4 * s, 0.14 * s), this.goldDomeMaterial);
      v.position.set(cx, cy + 1.2 * s, cz);
      g.add(v);
      const h1 = new THREE.Mesh(new THREE.BoxGeometry(1.1 * s, 0.14 * s, 0.14 * s), this.goldDomeMaterial);
      h1.position.set(cx, cy + 1.75 * s, cz);
      g.add(h1);
      const h2 = new THREE.Mesh(new THREE.BoxGeometry(0.65 * s, 0.1 * s, 0.1 * s), this.goldDomeMaterial);
      h2.position.set(cx, cy + 0.9 * s, cz);
      h2.rotation.z = 0.25;
      g.add(h2);
    };
    addCross(0, 18.4, -1.5, 1.15);

    const bellGeo = normalizeGeometry(new THREE.CylinderGeometry(2.1, 2.25, 6.0, 8), false);
    if (bellGeo) {
      paintVertexColor(bellGeo, white);
      const bell = new THREE.Mesh(bellGeo, wallMat);
      bell.position.set(0, 11.2, 7.6);
      bell.castShadow = true;
      g.add(bell);
    }
    const bellDome = new THREE.Mesh(
      new THREE.SphereGeometry(2.25, 12, 10, 0, Math.PI * 2, 0, Math.PI * 0.58),
      domeMat,
    );
    bellDome.position.set(0, 14.0, 7.6);
    g.add(bellDome);
    addCross(0, 16.1, 7.6, 0.85);

    return g;
  }

  public addAlphaCardTree(
    x: number,
    y: number,
    z: number,
    scale: number,
    barkOut: THREE.BufferGeometry[],
    foliageOut: THREE.BufferGeometry[],
  ): void {
    const trunk = normalizeGeometry(new THREE.CylinderGeometry(0.16 * scale, 0.36 * scale, 3.6 * scale, 7), false);
    if (trunk) {
      trunk.translate(x, y + 1.8 * scale, z);
      barkOut.push(trunk);
    }
    const rotBase = hash2D(x, z) * Math.PI;
    // Lower lush crown (4 crossed botanical leaf cards)
    for (let i = 0; i < 4; i++) {
      const card = normalizeGeometry(new THREE.PlaneGeometry(5.2 * scale, 5.2 * scale), false);
      if (!card) continue;
      card.rotateY(rotBase + (i * Math.PI) / 4);
      card.rotateX((i % 2 === 0 ? 1 : -1) * 0.16);
      card.translate(x, y + 4.3 * scale, z);
      foliageOut.push(card);
    }
    // Upper canopy fullness tier (2 crossed cards)
    for (let i = 0; i < 2; i++) {
      const top = normalizeGeometry(new THREE.PlaneGeometry(3.8 * scale, 3.8 * scale), false);
      if (!top) continue;
      top.rotateY(rotBase + 0.4 + (i * Math.PI) / 2);
      top.rotateX((i === 0 ? 1 : -1) * 0.24);
      top.translate(x, y + 6.1 * scale, z);
      foliageOut.push(top);
    }
  }

  public addBuilding(
    ptsXZ: Array<[number, number]>,
    minBaseY: number,
    maxBaseY: number,
    rawRenderHeight: number,
    rawColour: string | null,
    isDenseUrban: boolean,
    wallBuckets: Record<WallStyleId, THREE.BufferGeometry[]>,
    roofBuckets: Record<RoofStyleId, THREE.BufferGeometry[]>,
    concreteOut: THREE.BufferGeometry[],
    solidPolysOut: SolidPolygon[],
    minimapPolysOut: Array<{ pts: Array<[number, number]> }>,
    minH = 0,
  ): void {
    if (ptsXZ.length < 3) return;
    const signed = ringSignedAreaXZ(ptsXZ);
    const area = Math.abs(signed);
    if (area < 8) return;

    const rawRing = signed < 0 ? [...ptsXZ].reverse() : ptsXZ;

    let sumX = 0, sumZ = 0;
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (const [x, z] of rawRing) {
      sumX += x;
      sumZ += z;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (z < minZ) minZ = z;
      if (z > maxZ) maxZ = z;
    }
    const cx = sumX / rawRing.length;
    const cz = sumZ / rawRing.length;
    const spanX = maxX - minX;
    const spanZ = maxZ - minZ;

    // Deterministic per-building inset (0.06m..0.20m) separates coplanar party walls
    // AND overlapping building/building:part edges to eliminate diagonal Z-fighting!
    const wallInset = 0.06 + hash2D(cx * 7.1 + 3.3, cz * 3.7 + 9.1) * 0.14;
    const ring = insetPolygonXZ(rawRing, wallInset, spanX, spanZ);

    const paletteChoice = resolveBuildingPalette(
      Math.round(cx * 3.1) + Math.round(cz * 7.3) * 131,
      area,
      rawRenderHeight,
      rawColour,
      null,
      null,
      isDenseUrban,
    );
    const { wallStyle, roofStyle, wallHeight, pitchedRoof, wallColor } = paletteChoice;
    const s1 = hash2D(Math.round(cx * 2), Math.round(cz * 2));
    const s2 = hash2D(Math.round(cx * 5 + 17), Math.round(cz * 5 + 9));

    const foundationY = minH > 0.2 ? maxBaseY + minH : minBaseY - 2.2;
    const avgBaseY = (minBaseY + maxBaseY) * 0.5;
    const roofJitter = (hash2D(cx * 11, cz * 13) - 0.5) * 0.08;
    const topY = Math.max(maxBaseY + 3.0, avgBaseY + wallHeight) + roofJitter;

    solidPolysOut.push({
      pts: rawRing,
      minX,
      maxX,
      minZ,
      maxZ,
      minY: foundationY - 0.5,
      maxY: topY + 6,
    });
    if (minimapPolysOut.length < 2200) minimapPolysOut.push({ pts: rawRing });

    // Floor-snapped metric world-space UVs so rooflines NEVER slice windows in half!
    const pos: number[] = [], norm: number[] = [], uv: number[] = [], col: number[] = [];
    const storyH = 3.2;
    const uvUnitX =
      wallStyle === 'house-cream' || wallStyle === 'house-white'
        ? 9.6
        : wallStyle === 'glass-office'
          ? 16.0
          : 12.8;
    const visibleH = Math.max(storyH, topY - maxBaseY);
    const floors = Math.max(1, Math.round(visibleH / storyH));
    const vTop = floors * 0.25;
    const vBot = vTop - ((topY - foundationY) / visibleH) * vTop;
    // Subtle vertical base-to-roof AO grounds buildings solidly onto sidewalks
    const aoBot = 0.80;
    const br = wallColor.r * aoBot, bg = wallColor.g * aoBot, bb = wallColor.b * aoBot;
    const tr = wallColor.r, tg = wallColor.g, tb = wallColor.b;

    for (let i = 0; i < ring.length; i++) {
      const a = ring[i];
      const b = ring[(i + 1) % ring.length];
      const dx = b[0] - a[0];
      const dz = b[1] - a[1];
      const edgeLen = Math.hypot(dx, dz);
      if (edgeLen < 0.15) continue;

      const nx = -dz / edgeLen;
      const nz = dx / edgeLen;
      const u1 = Math.max(0.25, edgeLen / uvUnitX);

      pos.push(
        a[0], foundationY, a[1],
        b[0], foundationY, b[1],
        b[0], topY, b[1],
        a[0], foundationY, a[1],
        b[0], topY, b[1],
        a[0], topY, a[1],
      );
      for (let k = 0; k < 6; k++) norm.push(nx, 0, nz);
      uv.push(0, vBot, u1, vBot, u1, vTop, 0, vBot, u1, vTop, 0, vTop);
      col.push(
        br, bg, bb,
        br, bg, bb,
        tr, tg, tb,
        br, bg, bb,
        tr, tg, tb,
        tr, tg, tb,
      );
    }

    if (pos.length >= 18) {
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      geo.setAttribute('normal', new THREE.Float32BufferAttribute(norm, 3));
      geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
      geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
      wallBuckets[wallStyle].push(geo);
    }

    if (pitchedRoof) {
      const peakY = topY + Math.min(3.5, Math.max(1.8, Math.min(spanX, spanZ) * 0.25));
      const rPos: number[] = [], rUv: number[] = [];
      for (let i = 0; i < ring.length; i++) {
        const a = ring[i];
        const b = ring[(i + 1) % ring.length];
        const ax = cx + (a[0] - cx) * 1.06;
        const az = cz + (a[1] - cz) * 1.06;
        const bx = cx + (b[0] - cx) * 1.06;
        const bz = cz + (b[1] - cz) * 1.06;
        rPos.push(ax, topY, az, bx, topY, bz, cx, peakY, cz);
        const el = Math.hypot(bx - ax, bz - az);
        rUv.push(0, 0, el / 5, 0, el / 10, 1.2);
      }
      if (rPos.length >= 9) {
        const rGeo = new THREE.BufferGeometry();
        rGeo.setAttribute('position', new THREE.Float32BufferAttribute(rPos, 3));
        rGeo.setAttribute('uv', new THREE.Float32BufferAttribute(rUv, 2));
        rGeo.computeVertexNormals();
        roofBuckets[roofStyle].push(rGeo);
      }
      // Brick chimney on detached houses
      if (wallStyle === 'house-cream' || wallStyle === 'house-white') {
        const chim = normalizeGeometry(new THREE.BoxGeometry(0.6, 1.35, 0.6), false);
        if (chim) {
          chim.translate(cx + spanX * 0.16, peakY - 0.1, cz + spanZ * 0.12);
          concreteOut.push(chim);
        }
      }
    } else {
      try {
        const shape = new THREE.Shape(ring.map(([x, z]) => new THREE.Vector2(x, -z)));
        const raw = new THREE.ShapeGeometry(shape);
        raw.rotateX(-Math.PI / 2);
        raw.translate(0, topY, 0);
        const rGeo = normalizeGeometry(raw, false);
        if (rGeo) {
          const rp = rGeo.attributes.position as THREE.BufferAttribute;
          const ruv = rGeo.attributes.uv as THREE.BufferAttribute;
          for (let i = 0; i < rp.count; i++) ruv.setXY(i, rp.getX(i) / 10, rp.getZ(i) / 10);
          roofBuckets[roofStyle].push(rGeo);
        }
        // Rooftop elevator housing / HVAC units or cylindrical industrial silos
        if (wallStyle === 'industrial' && area > 950 && s1 > 0.55 && concreteOut.length < 480) {
          const silo = normalizeGeometry(new THREE.CylinderGeometry(2.6, 2.6, wallHeight * 0.9, 12), false);
          if (silo) {
            silo.translate(minX - 3.6, avgBaseY + wallHeight * 0.45, cz);
            concreteOut.push(silo);
          }
        } else if (wallHeight >= 10 && area >= 220 && concreteOut.length < 480) {
          const hvac = normalizeGeometry(
            new THREE.BoxGeometry(Math.min(4.5, spanX * 0.22), 1.8 + s2 * 1.4, Math.min(4.5, spanZ * 0.22)),
            false,
          );
          if (hvac) {
            hvac.translate(cx, topY + 0.9 + s2 * 0.7, cz);
            concreteOut.push(hvac);
          }
        }
      } catch {
        // skip degenerate roof
      }
    }
  }

  public dispose(): void {
    this.textures.dispose();
    this.groundMaterial.dispose();
    this.parkMaterial.dispose();
    this.farmlandMaterial.dispose();
    this.cobblestoneMaterial.dispose();
    this.pavedYardMaterial.dispose();
    this.gravelRoadMaterial.dispose();
    this.junctionAsphaltMaterial.dispose();
    this.sidewalkMaterial.dispose();
    this.roadPrimaryMaterial.dispose();
    this.roadSecondaryMaterial.dispose();
    this.roadMinorMaterial.dispose();
    this.crosswalkMaterial.dispose();
    this.stopLineMaterial.dispose();
    this.concreteMaterial.dispose();
    this.guardrailMaterial.dispose();
    this.railBallastMaterial.dispose();
    this.railSteelMaterial.dispose();
    this.barkMaterial.dispose();
    this.foliageMaterial.dispose();
    this.goldDomeMaterial.dispose();
    this.copperDomeMaterial.dispose();
    this.lampPoleMaterial.dispose();
    this.lampBulbMaterial.dispose();
    for (const mat of Object.values(this.wallMaterials)) mat.dispose();
    for (const mat of Object.values(this.roofMaterials)) mat.dispose();
  }
}
