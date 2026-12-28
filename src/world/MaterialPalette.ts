import * as THREE from 'three';
import type { RoofStyleId, WallStyleId } from '../render/ProceduralTextures';

export type LandBiomeId = 'park' | 'farmland' | 'cobblestone' | 'pavedYard';

export interface BuildingPaletteChoice {
  wallStyle: WallStyleId;
  roofStyle: RoofStyleId;
  wallColor: THREE.Color;
  roofColor: THREE.Color;
  wallHeight: number;
  pitchedRoof: boolean;
}

function hashId(seed: number): number {
  const s = Math.sin(seed * 127.1 + 311.7) * 43758.5453123;
  return s - Math.floor(s);
}

// Curated authentic Romanian & European architectural palettes (never neon, never uniform grey!)
const HOUSE_WALL_HEX = [0xf2e8d5, 0xecd9bc, 0xe8d0b3, 0xe6e1d6, 0xefe3c8, 0xe4c7a9, 0xede6da, 0xdfd3be];
const BLOCK_WALL_HEX = [0xd6d0c4, 0xcbc7bf, 0xd8cbb8, 0xc6cfd6, 0xd9c2b2, 0xcbd0c8, 0xcec6bd, 0xd5d2cc];
const HISTORIC_WALL_HEX = [0xe8dcc4, 0xdfcfb4, 0xeee4d0, 0xd8c6ad, 0xe3d6c4, 0xdccbb5];
const COMMERCIAL_WALL_HEX = [0xd8dce0, 0xdfe2e5, 0xd4cfc7, 0xdbe0e6, 0xcfd4da];
const HOUSE_ROOF_HEX = [0xa84c35, 0x99422e, 0xb25a3c, 0x454c54, 0x3b4249, 0x7c3e30];

export function resolveLandBiome(layerName: string, cls: string, surface: string): LandBiomeId | null {
  if (surface === 'cobblestone' || surface === 'paving_stones' || cls === 'plaza' || cls === 'pedestrian') {
    return 'cobblestone';
  }
  if (cls === 'farmland' || cls === 'orchard' || cls === 'vineyard' || cls === 'allotments') {
    return 'farmland';
  }
  if (
    layerName === 'park' ||
    cls === 'grass' ||
    cls === 'meadow' ||
    cls === 'village_green' ||
    cls === 'wood' ||
    cls === 'forest' ||
    cls === 'park' ||
    cls === 'cemetery' ||
    cls === 'garden'
  ) {
    return 'park';
  }
  if (cls === 'residential' || cls === 'commercial' || cls === 'retail' || cls === 'industrial') {
    return 'pavedYard';
  }
  return null;
}

export function isUnpavedSurface(surface: string, cls: string): boolean {
  return (
    surface === 'gravel' ||
    surface === 'dirt' ||
    surface === 'unpaved' ||
    surface === 'ground' ||
    surface === 'compacted' ||
    cls === 'track'
  );
}

export function isCobbleSurface(surface: string, subclass: string): boolean {
  return (
    surface === 'cobblestone' ||
    surface === 'paving_stones' ||
    surface === 'sett' ||
    subclass === 'pedestrian'
  );
}

function parseSafeColor(raw: string | null): THREE.Color | null {
  if (!raw || raw.length < 3) return null;
  try {
    const col = new THREE.Color(raw);
    // Avoid overly neon/pure-saturated colors while preserving genuine architectural hues
    const hsl = { h: 0, s: 0, l: 0 };
    col.getHSL(hsl);
    if (hsl.s > 0.72) col.setHSL(hsl.h, 0.55, Math.min(0.86, Math.max(0.28, hsl.l)));
    return col;
  } catch {
    return null;
  }
}

export function resolveBuildingPalette(
  elementSeed: number,
  area: number,
  rawRenderHeight: number,
  rawColour: string | null,
  rawRoofColour: string | null,
  rawMaterial: string | null,
  isDenseUrban: boolean,
): BuildingPaletteChoice {
  const s1 = hashId(elementSeed * 1.13 + 0.17);
  const s2 = hashId(elementSeed * 2.41 + 11.3);
  const s3 = hashId(elementSeed * 3.77 + 29.5);
  const matHint = (rawMaterial ?? '').toLowerCase();

  let wallStyle: WallStyleId;
  let roofStyle: RoofStyleId;
  let wallHeight: number;
  let pitchedRoof = false;
  let palette = HOUSE_WALL_HEX;

  if (rawRenderHeight >= 11) {
    wallHeight = Math.min(240, rawRenderHeight);
    if (rawRenderHeight > 34 || matHint === 'glass') {
      wallStyle = s1 < 0.65 ? 'glass-office' : 'block-panel';
      roofStyle = 'roof-flat';
      palette = COMMERCIAL_WALL_HEX;
    } else if (isDenseUrban && s1 < 0.3 && wallHeight <= 32) {
      wallStyle = 'historical';
      roofStyle = s2 > 0.45 ? 'roof-copper' : 'roof-slate';
      pitchedRoof = true;
      palette = HISTORIC_WALL_HEX;
    } else {
      wallStyle = s1 < 0.52 ? 'block-panel' : s1 < 0.78 ? 'commercial' : 'glass-office';
      roofStyle = 'roof-flat';
      palette = wallStyle === 'block-panel' ? BLOCK_WALL_HEX : COMMERCIAL_WALL_HEX;
    }
  } else if (area < 240) {
    wallHeight = 4.2 + s1 * 3.1;
    wallStyle = s2 < 0.52 ? 'house-cream' : 'house-white';
    roofStyle = s1 < 0.68 ? 'roof-terracotta' : 'roof-slate';
    pitchedRoof = true;
    palette = HOUSE_WALL_HEX;
  } else if (area < 920) {
    if (isDenseUrban && s1 < 0.3) {
      wallHeight = 11.5 + s2 * 7.5;
      wallStyle = 'historical';
      roofStyle = s2 > 0.48 ? 'roof-copper' : 'roof-slate';
      pitchedRoof = true;
      palette = HISTORIC_WALL_HEX;
    } else if (s1 < 0.44) {
      wallHeight = 12.0 + s2 * 9.5;
      wallStyle = 'block-panel';
      roofStyle = 'roof-flat';
      palette = BLOCK_WALL_HEX;
    } else if (s1 < 0.7) {
      wallHeight = 7.6 + s2 * 4.6;
      wallStyle = 'commercial';
      roofStyle = 'roof-flat';
      palette = COMMERCIAL_WALL_HEX;
    } else if (s1 < 0.85) {
      wallHeight = 8.4 + s2 * 3.8;
      wallStyle = 'civic';
      roofStyle = 'roof-flat';
      palette = HISTORIC_WALL_HEX;
    } else {
      wallHeight = 6.2 + s2 * 2.4;
      wallStyle = s2 > 0.5 ? 'house-cream' : 'house-white';
      roofStyle = s2 > 0.5 ? 'roof-terracotta' : 'roof-slate';
      pitchedRoof = true;
      palette = HOUSE_WALL_HEX;
    }
  } else {
    wallHeight = 8.0 + s1 * 6.8;
    wallStyle = s2 < 0.48 ? 'industrial' : 'commercial';
    roofStyle = 'roof-flat';
    palette = COMMERCIAL_WALL_HEX;
  }

  const parsedWall = parseSafeColor(rawColour);
  const wallColor = parsedWall ?? new THREE.Color(palette[Math.floor(s3 * palette.length)]);

  const parsedRoof = parseSafeColor(rawRoofColour);
  const roofColor =
    parsedRoof ??
    (roofStyle === 'roof-terracotta' || roofStyle === 'roof-slate'
      ? new THREE.Color(HOUSE_ROOF_HEX[Math.floor(s2 * HOUSE_ROOF_HEX.length)])
      : new THREE.Color(0xffffff));

  return { wallStyle, roofStyle, wallColor, roofColor, wallHeight, pitchedRoof };
}
