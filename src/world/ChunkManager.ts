import * as THREE from 'three';
import { VectorTile, classifyRings } from '@mapbox/vector-tile';
import Pbf from 'pbf';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { GraphicsPreset } from '../config';
import { AssetLibrary, type InstancePlacement } from './AssetLibrary';
import {
  buildBridgeMeshes,
  buildEngineeredBridgeProfile,
  stitchBridgesWithApproaches,
  type BridgeInputSegment,
  type GroundRoadRef,
} from './BridgeBuilder';
import {
  BuildingFactory,
  normalizeGeometry,
  type RoofStyleId,
  type WallStyleId,
} from './BuildingFactory';
import type { BuildingLabelEntry, BuildingLabelManager } from './BuildingLabelManager';
import {
  CollisionSystem,
  type SolidPolygon,
  type SolidSegment,
} from './CollisionSystem';
import type {
  DynamicColliderSystem,
  StaticCylinderCollider,
  StaticOBBCollider,
} from './DynamicColliderSystem';
import { enuToLatLonAlt, type LatLonAlt } from './GeoMath';
import { isCobbleSurface, isUnpavedSurface, resolveLandBiome } from './MaterialPalette';
import {
  buildFlankingSidewalks,
  buildRoadRibbonWithSkirts,
  getRoadStyleSpec,
  resampleRoadCurve,
  type Point3,
  type RoadTier,
} from './RoadBuilder';
import {
  buildRoadJunctions,
  type CrosswalkInfo,
  type JunctionInputRoad,
  type SidewalkWalkPath,
  type TrafficRoadSegment,
} from './RoadJunctionBuilder';
import {
  applyHeightGridToTerrain,
  bakeBiomeMaskTexture,
  carveRoadbedsAndRiverbeds,
  createTerrainMesh,
  extractTerrainHeightGrid,
  gradeRoadCorridors,
  sampleElevationBilinear,
  sampleTerrainTriangleY,
  smoothDemTile,
  type BiomeMaskPoly,
  type RoadCarveSegment,
  type RoadGradeSegment,
} from './TerrainSystem';
import { WaterSystem, type WaterPolygon } from './WaterSystem';
import type { BreakableProps, SignPlacement } from './BreakableProps';
import {
  fetchOverpassAreaDetails,
  getDemTileUrl,
  resolveVectorTileUrl,
  type OsmNamedPlace,
} from '../services/OsmFreeApis';

const TILE_Z = 14;
const FLOATING_ORIGIN_THRESHOLD = 2000;
const DEG2RAD = Math.PI / 180;
const RAD2DEG = 180 / Math.PI;
const METERS_PER_DEG_LAT = 111320;
const MAX_CONCURRENT_TILES = 6;

const IDB_NAME = 'hyperstreets_pbr_v3';
const IDB_STORE = 'tiles';

function openTileCacheDB(): Promise<IDBDatabase | null> {
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(IDB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(IDB_STORE)) db.createObjectStore(IDB_STORE);
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function idbGet(key: string): Promise<ArrayBuffer | null> {
  const db = await openTileCacheDB();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readonly');
      const req = tx.objectStore(IDB_STORE).get(key);
      req.onsuccess = () => resolve((req.result as ArrayBuffer | undefined) ?? null);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function idbPut(key: string, data: ArrayBuffer): Promise<void> {
  const db = await openTileCacheDB();
  if (!db) return;
  try {
    const tx = db.transaction(IDB_STORE, 'readwrite');
    tx.objectStore(IDB_STORE).put(data, key);
  } catch {
    // ignore quota
  }
}

export interface ChunkTelemetry {
  visibleTiles: number;
  activeTiles: number;
  loadedModels: number;
  downloading: boolean;
  cachedMB: number;
  maxCacheMB: number;
  originLat: number;
  originLon: number;
}

export interface MinimapSegment {
  ax: number;
  az: number;
  bx: number;
  bz: number;
  major: boolean;
  bridge?: boolean;
}

export interface MinimapPoly {
  pts: Array<[number, number]>;
}

export interface MinimapGeometry {
  roads: MinimapSegment[];
  buildings: MinimapPoly[];
  water: MinimapPoly[];
}

export interface RoadSpawnPoint {
  x: number;
  y: number;
  z: number;
  yaw: number;
  streetName: string;
}

interface StreetLabelEntry {
  x: number;
  z: number;
  name: string;
}

interface RoadLineEntry {
  pts: Array<[number, number]>;
  pts3: Point3[];
  major: boolean;
  bridge: boolean;
  surface: 'asphalt' | 'cobblestone' | 'gravel';
  halfWidth: number;
  name: string;
}

interface CityTile {
  key: string;
  tx: number;
  ty: number;
  lonW: number;
  lonE: number;
  latN: number;
  latS: number;
  width: number;
  depth: number;
  centerX: number;
  centerZ: number;
  group: THREE.Group;
  groundMesh: THREE.Mesh;
  extraMeshes: THREE.Mesh[];
  instancedMeshes: THREE.InstancedMesh[];
  elevData: Float32Array | null;
  preCarveHeights: Float32Array | null;
  biomeMap: THREE.CanvasTexture | null;
  solidPolys: SolidPolygon[];
  mvtLoaded: boolean;
  disposed: boolean;
  shiftX: number;
  shiftZ: number;
  roadLines: RoadLineEntry[];
  bridgePaths: Point3[][];
  trafficSegments: TrafficRoadSegment[];
  crosswalks: CrosswalkInfo[];
  sidewalkPaths: SidewalkWalkPath[];
  streetLabels: StreetLabelEntry[];
  buildingPolys: MinimapPoly[];
  waterPolys: MinimapPoly[];
}

function lonToTileX(lon: number, z: number): number {
  return ((lon + 180) / 360) * Math.pow(2, z);
}

function latToTileY(lat: number, z: number): number {
  const clamped = Math.max(-85.05112878, Math.min(85.05112878, lat));
  const rad = clamped * DEG2RAD;
  return ((1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2) * Math.pow(2, z);
}

function tileXToLon(x: number, z: number): number {
  return (x / Math.pow(2, z)) * 360 - 180;
}

function tileYToLat(y: number, z: number): number {
  const n = Math.PI - (2 * Math.PI * y) / Math.pow(2, z);
  return RAD2DEG * Math.atan(0.5 * (Math.exp(n) - Math.exp(-n)));
}

function hash2D(x: number, y: number): number {
  const s = Math.sin(x * 127.1 + y * 311.7) * 43758.5453123;
  return s - Math.floor(s);
}

function pointToSegDist2D(px: number, pz: number, ax: number, az: number, bx: number, bz: number): number {
  const abx = bx - ax;
  const abz = bz - az;
  const lenSq = abx * abx + abz * abz;
  if (lenSq < 1e-6) return Math.hypot(px - ax, pz - az);
  const t = Math.max(0, Math.min(1, ((px - ax) * abx + (pz - az) * abz) / lenSq));
  return Math.hypot(px - (ax + abx * t), pz - (az + abz * t));
}

const PARKED_TINTS = [0xd8dee6, 0x9aa4b2, 0x3b4858, 0xb83834, 0x2e5f88, 0x4b5c4d, 0xd4b252];

export class ChunkManager {
  public readonly container = new THREE.Group();
  public readonly factory: BuildingFactory;
  public readonly assets = new AssetLibrary();
  public originLat = 0;
  public originLon = 0;
  public originAlt = 0;

  private collision: CollisionSystem;
  private dynamicColliders: DynamicColliderSystem;
  private water: WaterSystem;
  private breakableProps: BreakableProps | null = null;
  private labelManager: BuildingLabelManager | null = null;
  private preset: GraphicsPreset;
  private worldGroup = new THREE.Group();

  private safetyFloor: THREE.Mesh;
  private tiles = new Map<string, CityTile>();
  private elevationCache = new Map<string, Float32Array>();
  private pbfTemplate: string | null = null;
  private pbfTemplatePromise: Promise<string> | null = null;

  private baseGroundElev = 0;
  private hasBaseElev = false;
  private centerElevPromise: Promise<Float32Array | null> | null = null;
  private pendingOverpassPlaces: OsmNamedPlace[] = [];
  private activeDownloads = 0;
  private streamTimer = 0;
  private sessionToken = 0;
  private currentFocus = new THREE.Vector3();

  constructor(
    collision: CollisionSystem,
    dynamicColliders: DynamicColliderSystem,
    water: WaterSystem,
    preset: GraphicsPreset,
    maxAniso: number,
  ) {
    this.collision = collision;
    this.dynamicColliders = dynamicColliders;
    this.water = water;
    this.preset = preset;
    this.factory = new BuildingFactory(maxAniso);
    this.container.add(this.worldGroup);

    void this.assets.preloadAll();

    const floorGeo = new THREE.PlaneGeometry(18000, 18000);
    floorGeo.rotateX(-Math.PI / 2);
    const floorMat = new THREE.MeshStandardMaterial({
      color: 0x455040,
      roughness: 0.96,
      metalness: 0.0,
    });
    this.safetyFloor = new THREE.Mesh(floorGeo, floorMat);
    this.safetyFloor.position.y = -12.0;
    this.safetyFloor.receiveShadow = true;
    this.container.add(this.safetyFloor);
  }

  public setBreakableProps(bp: BreakableProps): void {
    this.breakableProps = bp;
  }

  public setLabelManager(lm: BuildingLabelManager): void {
    this.labelManager = lm;
  }

  public hasWaterNearby(): boolean {
    for (const t of this.tiles.values()) {
      if (t.waterPolys.length > 0) return true;
    }
    return false;
  }

  public get loadedModels(): number {
    let count = 0;
    for (const t of this.tiles.values()) if (t.mvtLoaded) count++;
    return count;
  }

  public get centerTileReady(): boolean {
    const cx = Math.floor(lonToTileX(this.originLon, TILE_Z));
    const cy = Math.floor(latToTileY(this.originLat, TILE_Z));
    const tile = this.tiles.get(`${TILE_Z}/${cx}/${cy}`);
    return Boolean(tile && tile.mvtLoaded);
  }

  public get tileRadius(): number {
    return this.preset.id === 'ultra' ? 2 : 1;
  }

  public getMetersPerDegLon(): number {
    return METERS_PER_DEG_LAT * Math.cos(this.originLat * DEG2RAD);
  }

  public latLonToLocalXZ(lat: number, lon: number): [number, number] {
    return [
      (lon - this.originLon) * this.getMetersPerDegLon(),
      -(lat - this.originLat) * METERS_PER_DEG_LAT,
    ];
  }

  public getTrafficSegments(): Array<{ seg: TrafficRoadSegment; shiftX: number; shiftZ: number }> {
    const out: Array<{ seg: TrafficRoadSegment; shiftX: number; shiftZ: number }> = [];
    for (const t of this.tiles.values()) {
      if (!t.mvtLoaded) continue;
      for (const seg of t.trafficSegments) out.push({ seg, shiftX: t.shiftX, shiftZ: t.shiftZ });
    }
    return out;
  }

  public getCrosswalks(): Array<{ cw: CrosswalkInfo; shiftX: number; shiftZ: number }> {
    const out: Array<{ cw: CrosswalkInfo; shiftX: number; shiftZ: number }> = [];
    for (const t of this.tiles.values()) {
      if (!t.mvtLoaded) continue;
      for (const cw of t.crosswalks) out.push({ cw, shiftX: t.shiftX, shiftZ: t.shiftZ });
    }
    return out;
  }

  public getSidewalkPaths(): Array<{ path: SidewalkWalkPath; shiftX: number; shiftZ: number }> {
    const out: Array<{ path: SidewalkWalkPath; shiftX: number; shiftZ: number }> = [];
    for (const t of this.tiles.values()) {
      if (!t.mvtLoaded) continue;
      for (const path of t.sidewalkPaths) out.push({ path, shiftX: t.shiftX, shiftZ: t.shiftZ });
    }
    return out;
  }

  public load(lat: number, lon: number, alt = 0): void {
    this.clearWorld();
    this.sessionToken++;
    this.originLat = lat;
    this.originLon = lon;
    this.originAlt = alt;
    this.hasBaseElev = false;
    this.baseGroundElev = 0;
    this.pendingOverpassPlaces = [];
    this.currentFocus.set(0, 0, 0);
    this.safetyFloor.position.set(0, -12.0, 0);

    // Anchor baseGroundElev strictly to the spawn center tile before streaming child tiles
    const cx = Math.floor(lonToTileX(lon, TILE_Z));
    const cy = Math.floor(latToTileY(lat, TILE_Z));
    const loadToken = this.sessionToken;
    this.centerElevPromise = this.fetchElevationTile(cx, cy).then((elev) => {
      if (this.sessionToken === loadToken && elev && !this.hasBaseElev) {
        const u = lonToTileX(this.originLon, TILE_Z) - cx;
        const v = latToTileY(this.originLat, TILE_Z) - cy;
        this.baseGroundElev = sampleElevationBilinear(elev, 0, u, v);
        this.originAlt = this.baseGroundElev;
        this.hasBaseElev = true;
      }
      return elev;
    });

    void this.resolvePbfTemplate().then(() => this.streamAround(this.currentFocus));
    this.streamAround(this.currentFocus);

    // Non-blocking Overpass enrichment (real OSM bus-stop signs + real building/shop/amenity names!)
    const activeToken = this.sessionToken;
    void fetchOverpassAreaDetails(lat, lon, 420).then((details) => {
      if (this.sessionToken !== activeToken) return;
      if (this.breakableProps && details.busStops.length > 0) {
        const signs: SignPlacement[] = [];
        for (const bs of details.busStops.slice(0, 24)) {
          const [lx, lz] = this.latLonToLocalXZ(bs.lat, bs.lon);
          if (this.water.getWaterInfoAt(lx, 0, lz).inWater) continue;
          signs.push({ x: lx, y: this.sampleLoadedTerrainY(lx, lz) + 0.05, z: lz, yaw: 0, kind: 'bus' });
        }
        if (signs.length > 0) this.breakableProps.registerTileSigns('overpass_bus_stops', signs);
      }
      if (details.namedPlaces.length > 0) {
        this.pendingOverpassPlaces = details.namedPlaces;
        this.syncOverpassLabels();
      }
    });
  }

  public teleport(lat: number, lon: number, alt = 0): void {
    this.load(lat, lon, alt);
  }

  public setGraphicsPreset(preset: GraphicsPreset): void {
    this.preset = preset;
    this.streamAround(this.currentFocus);
  }

  public setNightMode(isDark: boolean): void {
    this.factory.setNightMode(isDark);
  }

  public update(dt: number, focusPos: THREE.Vector3): void {
    this.currentFocus.copy(focusPos);
    this.safetyFloor.position.x = focusPos.x;
    this.safetyFloor.position.z = focusPos.z;
    this.streamTimer += dt;
    if (this.streamTimer >= 0.45) {
      this.streamTimer = 0;
      this.streamAround(focusPos);
    }
  }

  public checkFloatingOrigin(playerPos: THREE.Vector3): THREE.Vector3 | null {
    const horizDist = Math.hypot(playerPos.x, playerPos.z);
    if (horizDist <= FLOATING_ORIGIN_THRESHOLD) return null;

    const newGeo = enuToLatLonAlt(playerPos.x, 0, playerPos.z, this.originLat, this.originLon, this.originAlt);
    const delta = new THREE.Vector3(playerPos.x, 0, playerPos.z);
    this.originLat = newGeo.lat;
    this.originLon = newGeo.lon;

    for (const tile of this.tiles.values()) {
      tile.group.position.x -= delta.x;
      tile.group.position.z -= delta.z;
      tile.shiftX -= delta.x;
      tile.shiftZ -= delta.z;
    }
    this.safetyFloor.position.x -= delta.x;
    this.safetyFloor.position.z -= delta.z;
    this.water.shiftOrigin(delta);
    this.dynamicColliders.shiftOrigin(delta);
    this.collision.invalidateBounds();
    return delta;
  }

  public getWorldLatLonAlt(localPos: THREE.Vector3): LatLonAlt {
    const geo = enuToLatLonAlt(localPos.x, localPos.y, localPos.z, this.originLat, this.originLon, this.originAlt);
    geo.alt = this.baseGroundElev + localPos.y;
    return geo;
  }

  private sampleLoadedTerrainY(wx: number, wz: number): number {
    for (const t of this.tiles.values()) {
      if (!t.preCarveHeights) continue;
      const cx = t.centerX + t.shiftX;
      const cz = t.centerZ + t.shiftZ;
      if (
        wx >= cx - t.width * 0.5 &&
        wx <= cx + t.width * 0.5 &&
        wz >= cz - t.depth * 0.5 &&
        wz <= cz + t.depth * 0.5
      ) {
        return sampleTerrainTriangleY(t.preCarveHeights, t.width, t.depth, cx, cz, wx, wz);
      }
    }
    return 0;
  }

  private syncOverpassLabels(): void {
    if (!this.labelManager || this.pendingOverpassPlaces.length === 0) return;
    const labels: BuildingLabelEntry[] = [];
    for (const np of this.pendingOverpassPlaces) {
      const [lx, lz] = this.latLonToLocalXZ(np.lat, np.lon);
      if (this.water.getWaterInfoAt(lx, 0, lz).inWater) continue;
      const groundY = this.sampleLoadedTerrainY(lx, lz);
      let topY = groundY + (np.category === 'church' ? 16.5 : np.category === 'shop' ? 9.2 : 10.5);
      let matchedRoof = false;
      for (const t of this.tiles.values()) {
        for (let i = 0; i < t.solidPolys.length; i++) {
          const p = t.solidPolys[i];
          const qx = lx - t.shiftX;
          const qz = lz - t.shiftZ;
          if (qx >= p.minX - 8 && qx <= p.maxX + 8 && qz >= p.minZ - 8 && qz <= p.maxZ + 8) {
            if (!matchedRoof || p.maxY > topY - 1.8) {
              topY = p.maxY + 1.8;
              matchedRoof = true;
            }
          }
        }
      }
      labels.push({ x: lx, y: topY, z: lz, name: np.name, category: np.category });
    }
    if (labels.length > 0) this.labelManager.registerOverpassLabels(labels);
  }

  public findNearestDryRoad(targetX: number, targetZ: number): RoadSpawnPoint | null {
    let bestScore = Infinity;
    let best: RoadSpawnPoint | null = null;
    for (const tile of this.tiles.values()) {
      if (!tile.mvtLoaded) continue;
      for (const road of tile.roadLines) {
        const pts = road.pts;
        for (let i = 0; i < pts.length - 1; i++) {
          const ax = pts[i][0] + tile.shiftX, az = pts[i][1] + tile.shiftZ;
          const bx = pts[i + 1][0] + tile.shiftX, bz = pts[i + 1][1] + tile.shiftZ;
          const abx = bx - ax, abz = bz - az;
          const lenSq = abx * abx + abz * abz;
          if (lenSq < 12) continue;
          const t = Math.max(0, Math.min(1, ((targetX - ax) * abx + (targetZ - az) * abz) / lenSq));
          const px = ax + abx * t, pz = az + abz * t;
          const py = this.sampleLoadedTerrainY(px, pz) + 0.06;
          if (this.water.getWaterInfoAt(px, py, pz).inWater) continue;
          const dist = Math.hypot(px - targetX, pz - targetZ);
          const score = dist + (road.major ? 0 : 12) + (road.bridge ? 36 : 0);
          if (score < bestScore) {
            bestScore = score;
            best = { x: px, y: py, z: pz, yaw: Math.atan2(-abx, -abz), streetName: road.name };
          }
        }
      }
    }
    return best;
  }

  public getNearestStreetName(x: number, z: number): string {
    let bestDistSq = 110 * 110;
    let bestName = '';
    for (const tile of this.tiles.values()) {
      for (const lbl of tile.streetLabels) {
        const lx = lbl.x + tile.shiftX, lz = lbl.z + tile.shiftZ;
        const dSq = (lx - x) * (lx - x) + (lz - z) * (lz - z);
        if (dSq < bestDistSq) { bestDistSq = dSq; bestName = lbl.name; }
      }
    }
    return bestName;
  }

  public getSurfaceTypeAt(x: number, z: number): 'asphalt' | 'cobblestone' | 'gravel' | 'offroad' {
    let bestDist = Infinity;
    let bestSurf: 'asphalt' | 'cobblestone' | 'gravel' | 'offroad' = 'offroad';
    for (const tile of this.tiles.values()) {
      if (!tile.mvtLoaded) continue;
      for (const road of tile.roadLines) {
        const pts = road.pts;
        for (let i = 0; i < pts.length - 1; i++) {
          const ax = pts[i][0] + tile.shiftX, az = pts[i][1] + tile.shiftZ;
          const bx = pts[i + 1][0] + tile.shiftX, bz = pts[i + 1][1] + tile.shiftZ;
          const d = pointToSegDist2D(x, z, ax, az, bx, bz);
          if (d <= road.halfWidth + 1.0 && d < bestDist) {
            bestDist = d;
            bestSurf = road.surface;
          }
        }
      }
    }
    return bestSurf;
  }

  public getMinimapGeometry(x: number, z: number, radius = 195): MinimapGeometry {
    const roads: MinimapSegment[] = [];
    const buildings: MinimapPoly[] = [];
    const water: MinimapPoly[] = [];
    const rSq = (radius + 55) * (radius + 55);
    for (const tile of this.tiles.values()) {
      if (!tile.mvtLoaded) continue;
      for (const poly of tile.waterPolys) {
        water.push({ pts: poly.pts.map(([px, pz]) => [px + tile.shiftX - x, pz + tile.shiftZ - z]) });
      }
      for (const road of tile.roadLines) {
        const pts = road.pts;
        for (let i = 0; i < pts.length - 1; i++) {
          const ax = pts[i][0] + tile.shiftX - x, az = pts[i][1] + tile.shiftZ - z;
          const bx = pts[i + 1][0] + tile.shiftX - x, bz = pts[i + 1][1] + tile.shiftZ - z;
          if (ax * ax + az * az > rSq && bx * bx + bz * bz > rSq) continue;
          roads.push({ ax, az, bx, bz, major: road.major, bridge: road.bridge });
        }
      }
      for (const poly of tile.buildingPolys) {
        const p0 = poly.pts[0];
        if (!p0) continue;
        const dx = p0[0] + tile.shiftX - x, dz = p0[1] + tile.shiftZ - z;
        if (dx * dx + dz * dz > rSq) continue;
        buildings.push({ pts: poly.pts.map(([px, pz]) => [px + tile.shiftX - x, pz + tile.shiftZ - z]) });
      }
    }
    return { roads, buildings, water };
  }

  public getAttributions(): string[] {
    return ['© OpenStreetMap · OpenFreeMap · Poly Haven CC0'];
  }

  public getTelemetry(): ChunkTelemetry {
    return {
      visibleTiles: this.tiles.size,
      activeTiles: this.loadedModels,
      loadedModels: this.loadedModels,
      downloading: this.activeDownloads > 0,
      cachedMB: this.tiles.size * 6.5,
      maxCacheMB: Math.max(256, this.preset.vramMB),
      originLat: this.originLat,
      originLon: this.originLon,
    };
  }

  private async resolvePbfTemplate(): Promise<string> {
    if (this.pbfTemplate) return this.pbfTemplate;
    if (this.pbfTemplatePromise) return this.pbfTemplatePromise;
    this.pbfTemplatePromise = resolveVectorTileUrl().then((url) => {
      this.pbfTemplate = url;
      return url;
    });
    return this.pbfTemplatePromise;
  }

  private streamAround(focusPos: THREE.Vector3): void {
    const focusGeo = enuToLatLonAlt(focusPos.x, 0, focusPos.z, this.originLat, this.originLon, this.originAlt);
    const centerTx = Math.floor(lonToTileX(focusGeo.lon, TILE_Z));
    const centerTy = Math.floor(latToTileY(focusGeo.lat, TILE_Z));
    const radius = this.tileRadius;
    const maxIdx = Math.pow(2, TILE_Z);

    const candidates: Array<{ key: string; tx: number; ty: number; distSq: number }> = [];
    const needed = new Set<string>();
    for (let dy = -radius; dy <= radius; dy++) {
      for (let dx = -radius; dx <= radius; dx++) {
        const tx = (((centerTx + dx) % maxIdx) + maxIdx) % maxIdx;
        const ty = centerTy + dy;
        if (ty < 0 || ty >= maxIdx) continue;
        const key = `${TILE_Z}/${tx}/${ty}`;
        needed.add(key);
        if (!this.tiles.has(key)) candidates.push({ key, tx, ty, distSq: dx * dx + dy * dy });
      }
    }
    candidates.sort((a, b) => a.distSq - b.distSq);
    for (const c of candidates) {
      if (this.activeDownloads >= MAX_CONCURRENT_TILES) break;
      this.createCityTile(c.key, c.tx, c.ty);
    }

    const unloadDist = radius + 1;
    for (const [key, tile] of this.tiles) {
      if (!needed.has(key)) {
        const d = Math.max(Math.abs(tile.tx - centerTx), Math.abs(tile.ty - centerTy));
        if (d > unloadDist) {
          this.disposeCityTile(tile);
          this.tiles.delete(key);
        }
      }
    }
  }

  private createCityTile(key: string, tx: number, ty: number): void {
    const lonW = tileXToLon(tx, TILE_Z);
    const lonE = tileXToLon(tx + 1, TILE_Z);
    const latN = tileYToLat(ty, TILE_Z);
    const latS = tileYToLat(ty + 1, TILE_Z);

    const [xW, zN] = this.latLonToLocalXZ(latN, lonW);
    const [xE, zS] = this.latLonToLocalXZ(latS, lonE);
    const width = xE - xW;
    const depth = zS - zN;
    const centerX = (xW + xE) * 0.5;
    const centerZ = (zN + zS) * 0.5;

    const group = new THREE.Group();
    this.worldGroup.add(group);
    const groundMesh = createTerrainMesh(width, depth, centerX, centerZ, this.factory.groundMaterial);
    group.add(groundMesh);

    const tile: CityTile = {
      key, tx, ty, lonW, lonE, latN, latS, width, depth, centerX, centerZ, group, groundMesh,
      extraMeshes: [], instancedMeshes: [], elevData: null, preCarveHeights: null, biomeMap: null,
      solidPolys: [], mvtLoaded: false, disposed: false,
      shiftX: 0, shiftZ: 0, roadLines: [], bridgePaths: [], trafficSegments: [], crosswalks: [],
      sidewalkPaths: [], streetLabels: [], buildingPolys: [], waterPolys: [],
    };
    this.tiles.set(key, tile);
    this.collision.registerTileScene(groundMesh);

    const token = this.sessionToken;
    this.activeDownloads++;
    Promise.all([
      this.centerElevPromise ?? Promise.resolve(null),
      this.fetchElevationTile(tx, ty),
      this.fetchMvtBuffer(tx, ty),
      this.assets.preloadAll(),
    ])
      .then(([, elevData, pbfBuf]) => {
        if (tile.disposed || this.sessionToken !== token) return;
        if (elevData) {
          tile.elevData = elevData;
          if (!this.hasBaseElev) {
            const u = lonToTileX(this.originLon, TILE_Z) - tx;
            const v = latToTileY(this.originLat, TILE_Z) - ty;
            this.baseGroundElev = sampleElevationBilinear(elevData, 0, u, v);
            this.originAlt = this.baseGroundElev;
            this.hasBaseElev = true;
          }
        }
        if (pbfBuf) {
          this.buildVectorLayers(tile, pbfBuf);
        } else if (elevData) {
          tile.preCarveHeights = extractTerrainHeightGrid(elevData, this.baseGroundElev);
          applyHeightGridToTerrain(groundMesh, tile.preCarveHeights);
        }
      })
      .finally(() => {
        this.activeDownloads = Math.max(0, this.activeDownloads - 1);
      });
  }

  private async fetchElevationTile(tx: number, ty: number): Promise<Float32Array | null> {
    const key = `${TILE_Z}/${tx}/${ty}`;
    const cached = this.elevationCache.get(key);
    if (cached) return cached;
    return new Promise<Float32Array | null>((resolve) => {
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = () => {
        try {
          const canvas = document.createElement('canvas');
          canvas.width = 256; canvas.height = 256;
          const ctx = canvas.getContext('2d');
          if (!ctx) { resolve(null); return; }
          ctx.drawImage(img, 0, 0, 256, 256);
          const pixels = ctx.getImageData(0, 0, 256, 256).data;
          const rawHeights = new Float32Array(256 * 256);
          for (let i = 0; i < 256 * 256; i++) {
            const p = i * 4;
            rawHeights[i] = pixels[p] * 256 + pixels[p + 1] + pixels[p + 2] / 256 - 32768;
          }
          const smoothed = smoothDemTile(rawHeights);
          this.elevationCache.set(key, smoothed);
          resolve(smoothed);
        } catch { resolve(null); }
      };
      img.onerror = () => resolve(null);
      img.src = getDemTileUrl(TILE_Z, tx, ty);
    });
  }

  private async fetchMvtBuffer(tx: number, ty: number): Promise<ArrayBuffer | null> {
    const cacheKey = `mvt_${TILE_Z}_${tx}_${ty}`;
    const cached = await idbGet(cacheKey);
    if (cached) return cached;
    const tmpl = await this.resolvePbfTemplate();
    const url = tmpl.replace('{z}', String(TILE_Z)).replace('{x}', String(tx)).replace('{y}', String(ty));
    try {
      const res = await fetch(url);
      if (!res.ok) return null;
      const buf = await res.arrayBuffer();
      void idbPut(cacheKey, buf);
      return buf;
    } catch { return null; }
  }

  private samplePreCarveElevXZ(tile: CityTile, lx: number, lz: number): number {
    if (tile.preCarveHeights) {
      return sampleTerrainTriangleY(tile.preCarveHeights, tile.width, tile.depth, tile.centerX, tile.centerZ, lx, lz);
    }
    if (!tile.elevData || !this.hasBaseElev) return 0;
    const lon = this.originLon + lx / this.getMetersPerDegLon();
    const lat = this.originLat - lz / METERS_PER_DEG_LAT;
    return sampleElevationBilinear(
      tile.elevData,
      this.baseGroundElev,
      lonToTileX(lon, TILE_Z) - tile.tx,
      latToTileY(lat, TILE_Z) - tile.ty,
    );
  }

  private mvtToLocalXZ(tile: CityTile, mx: number, my: number, extent: number): [number, number] {
    const lon = tile.lonW + (tile.lonE - tile.lonW) * (mx / extent);
    const lat = tileYToLat(tile.ty + my / extent, TILE_Z);
    return this.latLonToLocalXZ(lat, lon);
  }

  private addMergedMesh(
    tile: CityTile,
    geoms: THREE.BufferGeometry[],
    material: THREE.Material,
    castShadow: boolean,
    collidable: boolean,
    renderOrder: number,
    isWater = false,
    isGroundSurface = false,
  ): void {
    if (geoms.length === 0) return;
    const merged = mergeGeometries(geoms, false);
    for (const g of geoms) g.dispose();
    if (!merged) return;
    merged.computeBoundingBox();
    merged.computeBoundingSphere();
    const mesh = new THREE.Mesh(merged, material);
    mesh.castShadow = castShadow;
    mesh.receiveShadow = true;
    mesh.renderOrder = renderOrder;
    if (isWater) this.water.tagWaterMesh(mesh);
    if (isGroundSurface) mesh.userData.isGroundSurface = true;
    tile.group.add(mesh);
    tile.extraMeshes.push(mesh);
    if (collidable && !isWater) this.collision.registerTileScene(mesh);
  }

  private buildVectorLayers(tile: CityTile, pbfBuf: ArrayBuffer): void {
    const vt = new VectorTile(new Pbf(pbfBuf));

    const waterGeoms: THREE.BufferGeometry[] = [];
    const cobbleRoadGeoms: THREE.BufferGeometry[] = [];
    const sidewalkGeoms: THREE.BufferGeometry[] = [];
    const gravelRoadGeoms: THREE.BufferGeometry[] = [];
    const roadGeomsByTier: Record<RoadTier, THREE.BufferGeometry[]> = { primary: [], secondary: [], minor: [] };
    const concreteGeoms: THREE.BufferGeometry[] = [];
    const guardrailGeoms: THREE.BufferGeometry[] = [];
    const railBallastGeoms: THREE.BufferGeometry[] = [];
    const railSteelGeoms: THREE.BufferGeometry[] = [];
    const barkGeoms: THREE.BufferGeometry[] = [];
    const foliageGeoms: THREE.BufferGeometry[] = [];
    const lampPoleGeoms: THREE.BufferGeometry[] = [];
    const lampBulbGeoms: THREE.BufferGeometry[] = [];
    const goldDomeGeoms: THREE.BufferGeometry[] = [];
    const copperDomeGeoms: THREE.BufferGeometry[] = [];

    const wallBuckets: Record<WallStyleId, THREE.BufferGeometry[]> = {
      'house-cream': [], 'house-white': [], 'block-panel': [], commercial: [], civic: [],
      historical: [], 'glass-office': [], industrial: [], 'church-wall': [],
    };
    const roofBuckets: Record<RoofStyleId, THREE.BufferGeometry[]> = {
      'roof-terracotta': [], 'roof-slate': [], 'roof-flat': [], 'roof-copper': [],
    };

    const solidPolys: SolidPolygon[] = [];
    const solidSegs: SolidSegment[] = [];
    const waterVolumes: WaterPolygon[] = [];
    const roadCarveSegs: RoadCarveSegment[] = [];
    const propCyls: StaticCylinderCollider[] = [];
    const propOBBs: StaticOBBCollider[] = [];

    const parkedCarPlacements: InstancePlacement[] = [];
    const benchPlacements: InstancePlacement[] = [];
    const glbTreePlacements: InstancePlacement[] = [];

    // 1. Collect OSM Landuse/Park/Farmland/Plaza Biome Mask -> BAKE DIRECTLY ONTO 3D TERRAIN!
    // ZERO floating landuse/park/plaza ShapeGeometry sheets anywhere!
    const biomeMaskPolys: BiomeMaskPoly[] = [];
    const pendingParkScatters: Array<{ ring: Array<{ x: number; y: number }>; extent: number; maxTrees: number }> = [];
    for (const layerName of ['park', 'landcover', 'landuse']) {
      const layer = vt.layers[layerName];
      if (!layer) continue;
      for (let i = 0; i < layer.length; i++) {
        const f = layer.feature(i);
        if (f.type !== 3) continue;
        const cls = String(f.properties.class ?? '');
        const surface = String(f.properties.surface ?? '');
        const biome = resolveLandBiome(layerName, cls, surface);
        if (!biome) continue;

        const maskKind: BiomeMaskPoly['kind'] =
          biome === 'pavedYard' ? 'urban' : biome;
        for (const rings of classifyRings(f.loadGeometry())) {
          biomeMaskPolys.push({ kind: maskKind, rings, extent: f.extent });
          if (biome === 'park' && (layerName === 'park' || cls === 'wood' || cls === 'forest') && rings[0]) {
            pendingParkScatters.push({ ring: rings[0], extent: f.extent, maxTrees: cls === 'wood' ? 10 : 6 });
          }
        }
      }
    }

    tile.biomeMap = bakeBiomeMaskTexture(biomeMaskPolys, 512);
    tile.groundMesh.material = this.factory.createTerrainTileMaterial(tile.biomeMap, tile.width, tile.depth);

    // 2. Parse 2D Transportation Layer FIRST so terrain road corridors can be graded smoothly!
    const rawBridges: BridgeInputSegment[] = [];
    const junctionInputRoads: JunctionInputRoad[] = [];
    const rawGroundRails: Point3[][] = [];
    const rawGroundRefs: GroundRoadRef[] = [];
    const rawGradeSegs: RoadGradeSegment[] = [];

    const rawHeights = extractTerrainHeightGrid(tile.elevData, this.baseGroundElev);
    const sampleRawY = (x: number, z: number) =>
      sampleTerrainTriangleY(rawHeights, tile.width, tile.depth, tile.centerX, tile.centerZ, x, z);

    const transLayer = vt.layers.transportation;
    if (transLayer) {
      for (let i = 0; i < transLayer.length; i++) {
        const f = transLayer.feature(i);
        if (f.type !== 2) continue;
        const cls = String(f.properties.class ?? '');
        const subclass = String(f.properties.subclass ?? '');
        const surface = String(f.properties.surface ?? '');
        const brunnel = String(f.properties.brunnel ?? '');
        const layerNum = Number(f.properties.layer ?? 0);
        const oneway = f.properties.oneway === 1 || f.properties.oneway === '1' || f.properties.oneway === true;
        const isRoundabout = String(f.properties.junction ?? '') === 'roundabout';
        const isBridge = brunnel === 'bridge' || (layerNum >= 1 && cls !== 'service' && cls !== 'track');

        if (cls === 'rail') {
          for (const line of f.loadGeometry()) {
            if (line.length < 2) continue;
            const pts3 = line.map((pt) => {
              const [lx, lz] = this.mvtToLocalXZ(tile, pt.x, pt.y, f.extent);
              return { x: lx, y: sampleRawY(lx, lz), z: lz };
            });
            if (isBridge) rawBridges.push({ pts: pts3, width: 6.2, isRail: true, cls, layer: layerNum, tier: 'minor' });
            else { rawGroundRails.push(pts3); rawGroundRefs.push({ pts: pts3, cls, isRail: true }); }
          }
          continue;
        }

        const spec = getRoadStyleSpec(cls);
        if (!spec) continue;
        const surfKind = isCobbleSurface(surface, subclass) ? 'cobblestone' : isUnpavedSurface(surface, cls) ? 'gravel' : 'asphalt';

        for (const line of f.loadGeometry()) {
          if (line.length < 2) continue;
          const pts3 = line.map((pt) => {
            const [lx, lz] = this.mvtToLocalXZ(tile, pt.x, pt.y, f.extent);
            return { x: lx, y: sampleRawY(lx, lz), z: lz };
          });
          if (isBridge) {
            rawBridges.push({ pts: pts3, width: spec.width + 2.2, isRail: false, cls, layer: layerNum, tier: spec.tier });
          } else {
            junctionInputRoads.push({ pts: pts3, cls, spec, surface: surfKind, oneway, isRoundabout });
            rawGroundRefs.push({ pts: pts3, cls, isRail: false });
            for (let k = 0; k < pts3.length - 1; k++) {
              rawGradeSegs.push({
                ax: pts3[k].x, az: pts3[k].z, ay: pts3[k].y,
                bx: pts3[k + 1].x, bz: pts3[k + 1].z, by: pts3[k + 1].y,
                halfWidth: spec.width * 0.5 + spec.sidewalkPad,
              });
            }
          }
        }
      }
    }

    // 3. Grade road corridors into the authoritative 128×128 3D terrain mesh!
    gradeRoadCorridors(rawHeights, rawGradeSegs, tile.width, tile.depth, tile.centerX, tile.centerZ);
    tile.preCarveHeights = rawHeights;
    applyHeightGridToTerrain(tile.groundMesh, rawHeights);

    // Single authoritative terrain height sampler matching PlaneGeometry triangles 1:1!
    const sampleY = (x: number, z: number) =>
      sampleTerrainTriangleY(tile.preCarveHeights!, tile.width, tile.depth, tile.centerX, tile.centerZ, x, z);

    // Sync ALL road, rail, and bridge vertices to the final graded 3D terrain surface!
    for (const r of junctionInputRoads) for (const p of r.pts) p.y = sampleY(p.x, p.z);
    for (const rail of rawGroundRails) for (const p of rail) p.y = sampleY(p.x, p.z);
    for (const br of rawBridges) for (const p of br.pts) p.y = sampleY(p.x, p.z);

    // 4. Translucent Dual-Normal Water (sunken below riverbank on authoritative sampleY!)
    const waterLayer = vt.layers.water;
    if (waterLayer) {
      for (let i = 0; i < waterLayer.length; i++) {
        const f = waterLayer.feature(i);
        if (f.type !== 3) continue;
        for (const rings of classifyRings(f.loadGeometry())) {
          const outer = rings[0];
          if (!outer || outer.length < 4) continue;
          let minElev = Infinity;
          const ptsXZ: Array<[number, number]> = [];
          let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
          for (let k = 0; k < outer.length - 1; k++) {
            const [lx, lz] = this.mvtToLocalXZ(tile, outer[k].x, outer[k].y, f.extent);
            ptsXZ.push([lx, lz]);
            const e = sampleY(lx, lz);
            if (e < minElev) minElev = e;
            if (lx < minX) minX = lx; if (lx > maxX) maxX = lx;
            if (lz < minZ) minZ = lz; if (lz > maxZ) maxZ = lz;
          }
          const waterY = (Number.isFinite(minElev) ? minElev : 0) - 0.55;
          const g = this.buildFlatPolygon(tile, rings, f.extent, 0, waterY);
          if (g) waterGeoms.push(g);
          if (ptsXZ.length >= 3) {
            waterVolumes.push({ id: `${tile.key}_w${i}`, pts: ptsXZ, waterY, minX, maxX, minZ, maxZ });
            tile.waterPolys.push({ pts: ptsXZ });
          }
        }
      }
    }
    this.water.registerWaterGroup(tile.key, waterVolumes);

    // 5. Street Names
    const nameLayer = vt.layers.transportation_name;
    if (nameLayer) {
      for (let i = 0; i < nameLayer.length; i++) {
        const f = nameLayer.feature(i);
        const rawName = f.properties.name ?? f.properties['name:latin'] ?? f.properties['name:en'];
        if (!rawName) continue;
        const name = String(rawName);
        for (const line of f.loadGeometry()) {
          const step = Math.max(1, Math.floor(line.length / 3));
          for (let k = 0; k < line.length; k += step) {
            const [lx, lz] = this.mvtToLocalXZ(tile, line[k].x, line[k].y, f.extent);
            tile.streetLabels.push({ x: lx, z: lz, name });
          }
        }
      }
    }

    // 6. Orthodox Churches + Raw Named POIs (grounded deep into hillsides!)
    const churchPositions: Array<[number, number]> = [];
    const rawTileLabels: Array<{ x: number; z: number; name: string; category: string }> = [];
    const poiLayer = vt.layers.poi;
    if (poiLayer) {
      for (let i = 0; i < poiLayer.length; i++) {
        const f = poiLayer.feature(i);
        const cls = String(f.properties.class ?? '');
        const sub = String(f.properties.subclass ?? '');
        const pts = f.loadGeometry();
        if (!pts[0]?.[0]) continue;
        const [lx, lz] = this.mvtToLocalXZ(tile, pts[0][0].x, pts[0][0].y, f.extent);
        if (this.water.getWaterInfoAt(lx, 0, lz).inWater) continue;

        const isChurch = cls === 'place_of_worship' || sub.includes('church') || sub.includes('cathedral');
        if (isChurch && churchPositions.length < 5 && !churchPositions.some(([cx, cz]) => Math.hypot(lx - cx, lz - cz) < 110)) {
          const minCornerY = Math.min(
            sampleY(lx - 6, lz - 6),
            sampleY(lx + 6, lz - 6),
            sampleY(lx - 6, lz + 6),
            sampleY(lx + 6, lz + 6),
          );
          this.factory.appendOrthodoxChurchGeoms(
            lx, minCornerY - 1.5, lz, hash2D(lx, lz) * Math.PI * 2, hash2D(lz, lx) > 0.42,
            wallBuckets['church-wall'], goldDomeGeoms, copperDomeGeoms,
          );
          churchPositions.push([lx, lz]);
        }

        const rawName = f.properties.name ?? f.properties['name:latin'] ?? f.properties['name:en'];
        if (rawName) {
          const nameStr = String(rawName).trim();
          if (nameStr.length >= 2) {
            const cat = isChurch
              ? 'church'
              : cls === 'railway' || sub.includes('station')
                ? 'station'
                : `${cls} ${sub}`;
            rawTileLabels.push({ x: lx, z: lz, name: nameStr, category: cat });
          }
        }
      }
    }

    // 7. Stitch Bridges & Solve Terrain-Conformed Seamless Road Junctions!
    const stitchedBridges = stitchBridgesWithApproaches(rawBridges, rawGroundRefs);
    const jRes = buildRoadJunctions(junctionInputRoads, sampleY);
    tile.trafficSegments = jRes.trafficSegments;
    tile.crosswalks = jRes.crosswalks;
    tile.sidewalkPaths = jRes.sidewalkPaths;

    // Emit Ground Railways conformed to 3D terrain
    for (const rPts of rawGroundRails) {
      const resampled = resampleRoadCurve(rPts, 3.0, sampleY, 6.0);
      const ballast = buildRoadRibbonWithSkirts(resampled, 4.8, 0.04, 0.1, 0.22, sampleY);
      if (ballast) railBallastGeoms.push(ballast);
      this.buildRailTracks(resampled, 0.14, railSteelGeoms, railBallastGeoms);
    }

    // Emit Trimmed Terrain-Conformed Roads (3-vertex cross-section!) + Flanking Sidewalks
    for (const r of jRes.trimmedRoads) {
      const resampled = resampleRoadCurve(r.pts, 2.4, sampleY, 4.5);
      for (let k = 0; k < resampled.length - 1; k++) {
        roadCarveSegs.push({
          ax: resampled[k].x,
          az: resampled[k].z,
          bx: resampled[k + 1].x,
          bz: resampled[k + 1].z,
          halfWidth: r.spec.width * 0.5 + r.spec.sidewalkPad,
        });
      }
      tile.roadLines.push({
        pts: resampled.map((p) => [p.x, p.z]),
        pts3: resampled,
        major: r.spec.major,
        bridge: false,
        surface: r.surface,
        halfWidth: r.spec.width * 0.5,
        name: '',
      });

      const roadGeo = buildRoadRibbonWithSkirts(resampled, r.spec.width, r.spec.yOffset, 0.085, 0.18, sampleY);
      if (roadGeo) {
        if (r.surface === 'gravel') gravelRoadGeoms.push(roadGeo);
        else if (r.surface === 'cobblestone') cobbleRoadGeoms.push(roadGeo);
        else roadGeomsByTier[r.spec.tier].push(roadGeo);
      }

      if (r.spec.sidewalkPad >= 1.2) {
        const flanks = buildFlankingSidewalks(resampled, r.spec.width, r.spec.sidewalkPad, 0.11, 0.22, sampleY);
        sidewalkGeoms.push(...flanks);
      }

      if (r.cls !== 'motorway' && r.cls !== 'trunk' && r.cls !== 'service' && r.cls !== 'track') {
        this.placeParkedCars(resampled, r.spec.width * 0.5 - 1.0, r.spec.major ? 46 : 62, parkedCarPlacements, sampleY);
      }
    }

    // Emit Park Trees & Benches on final graded terrain
    for (const ps of pendingParkScatters) {
      this.scatterParkProps(tile, ps.ring, ps.extent, barkGeoms, foliageGeoms, glbTreePlacements, benchPlacements, propCyls, propOBBs, ps.maxTrees, sampleY);
    }

    // Emit Engineered Curved 3D Bridges & Overpasses
    const [xW, zN] = this.latLonToLocalXZ(tile.latN, tile.lonW);
    const [xE, zS] = this.latLonToLocalXZ(tile.latS, tile.lonE);
    const nearEdge = (p: Point3) =>
      Math.abs(p.x - xW) < 18 || Math.abs(p.x - xE) < 18 || Math.abs(p.z - zN) < 18 || Math.abs(p.z - zS) < 18;

    for (const b of stitchedBridges) {
      let rawLen = 0;
      for (let k = 1; k < b.pts.length; k++) rawLen += Math.hypot(b.pts[k].x - b.pts[k - 1].x, b.pts[k].z - b.pts[k - 1].z);
      const midPt = b.pts[Math.floor(b.pts.length * 0.5)];
      const midWater = this.water.getWaterInfoAt(midPt.x, midPt.y - 2, midPt.z);
      const isWaterCrossing = midWater.inWater || (waterVolumes.length > 0 && rawLen > 90);
      let clearance = 5.6;
      let archCrown = 0.7;
      let minDeckY = -Infinity;
      if (b.isRail) {
        clearance = 6.5; archCrown = rawLen > 60 ? 0.9 : 0.35;
        if (isWaterCrossing) minDeckY = (midWater.inWater ? midWater.waterY : waterVolumes[0].waterY) + 6.0;
      } else if (isWaterCrossing) {
        clearance = rawLen < 60 ? 3.2 : 8.2; archCrown = rawLen < 60 ? 0.45 : 1.1;
        minDeckY = (midWater.inWater ? midWater.waterY : waterVolumes[0].waterY) + (rawLen < 60 ? 2.8 : 6.0);
      } else if (rawLen < 40) { clearance = 4.2; archCrown = 0.4; }

      const deckPts = buildEngineeredBridgeProfile(
        b.pts, clearance, archCrown, b.upRampLen, b.downRampLen, 2.0, minDeckY,
        nearEdge(b.pts[0]), nearEdge(b.pts[b.pts.length - 1]),
      );
      const bridgeOut = {
        concreteGeoms,
        deckAsphaltGeoms: b.isRail ? railBallastGeoms : roadGeomsByTier.primary,
        sidewalkGeoms,
        guardrailGeoms,
        lampPoleGeoms,
        lampBulbGeoms,
        solidSegs,
        bridgePaths: tile.bridgePaths,
      };
      buildBridgeMeshes(deckPts, b.width, b.isRail, rawGroundRefs, bridgeOut, isWaterCrossing);
      if (b.isRail) this.buildRailTracks(deckPts, 0.24, railSteelGeoms, railBallastGeoms);
      else {
        tile.roadLines.push({
          pts: deckPts.map((p) => [p.x, p.z]),
          pts3: deckPts,
          major: true,
          bridge: true,
          surface: 'asphalt',
          halfWidth: b.width * 0.5,
          name: '',
        });
      }
    }

    // 6. Real OSM 3D Buildings (deduped overlapping footprints, grounded on exact min/max terrain corners!)
    const buildingLayer = vt.layers.building;
    const isDenseUrban = Boolean(buildingLayer && buildingLayer.length > 60);
    let realBuildingCount = 0;
    const seenFootprints: Array<{ cx: number; cz: number; area: number }> = [];
    if (buildingLayer) {
      for (let i = 0; i < buildingLayer.length; i++) {
        const f = buildingLayer.feature(i);
        if (f.type !== 3 || f.properties.hide_3d) continue;
        const rawH = Number(f.properties.render_height ?? 0);
        const minH = Number(f.properties.render_min_height ?? 0);
        const rawColour = f.properties.colour ? String(f.properties.colour) : null;
        for (const rings of classifyRings(f.loadGeometry())) {
          const outer = rings[0];
          if (!outer || outer.length < 4) continue;
          const ptsXZ: Array<[number, number]> = [];
          let minBaseY = Infinity;
          let maxBaseY = -Infinity;
          let sumX = 0;
          let sumZ = 0;
          for (let k = 0; k < outer.length - 1; k++) {
            const [px, pz] = this.mvtToLocalXZ(tile, outer[k].x, outer[k].y, f.extent);
            ptsXZ.push([px, pz]);
            sumX += px;
            sumZ += pz;
            const y = sampleY(px, pz);
            if (y < minBaseY) minBaseY = y;
            if (y > maxBaseY) maxBaseY = y;
          }
          if (!Number.isFinite(minBaseY)) continue;

          // Deduplicate near-identical overlapping ground-level OSM footprints (eliminates facade Z-fighting!)
          if (minH <= 0.2) {
            const cx = sumX / ptsXZ.length;
            const cz = sumZ / ptsXZ.length;
            let area = 0;
            for (let k = 0; k < ptsXZ.length; k++) {
              const a = ptsXZ[k], b = ptsXZ[(k + 1) % ptsXZ.length];
              area += a[0] * b[1] - b[0] * a[1];
            }
            area = Math.abs(area) * 0.5;
            if (seenFootprints.some((sf) => Math.hypot(sf.cx - cx, sf.cz - cz) < 1.2 && Math.abs(sf.area - area) / Math.max(1, area) < 0.15)) {
              continue;
            }
            seenFootprints.push({ cx, cz, area });
          }

          this.factory.addBuilding(
            ptsXZ, minBaseY, maxBaseY, rawH, rawColour, isDenseUrban,
            wallBuckets, roofBuckets, concreteGeoms, solidPolys, tile.buildingPolys, minH,
          );
          realBuildingCount++;
        }
      }
    }

    // 7. Sparse Residential Filler (Fetești Center!)
    if (realBuildingCount < 60 && tile.roadLines.length > 0) {
      let added = 0;
      for (const road of tile.roadLines) {
        if (road.bridge || added >= 75) continue;
        const pts = road.pts3;
        let accum = 18;
        for (let i = 0; i < pts.length - 1 && added < 75; i++) {
          const a = pts[i], b = pts[i + 1];
          const dx = b.x - a.x, dz = b.z - a.z;
          const segLen = Math.hypot(dx, dz);
          if (segLen < 1) continue;
          const ux = -dz / segLen, uz = dx / segLen;
          while (accum <= segLen && added < 75) {
            const t = accum / segLen;
            const bx = a.x + dx * t, bz = a.z + dz * t;
            for (const side of [-1, 1]) {
              if (hash2D(bx + side * 7, bz) < 0.28) continue;
              const hx = bx + ux * side * 14.5, hz = bz + uz * side * 14.5;
              if (this.isClearForFiller(hx, hz, solidPolys, churchPositions, roadCarveSegs)) {
                const ang = Math.atan2(dx, dz);
                const hw = 4.2 + hash2D(hx, hz) * 2.0, hd = 3.8 + hash2D(hz, hx) * 1.8;
                const c = Math.cos(ang), s = Math.sin(ang);
                const rect: Array<[number, number]> = [
                  [hx + (-hw * c - -hd * s), hz + (-hw * s + -hd * c)],
                  [hx + (hw * c - -hd * s), hz + (hw * s + -hd * c)],
                  [hx + (hw * c - hd * s), hz + (hw * s + hd * c)],
                  [hx + (-hw * c - hd * s), hz + (-hw * s + hd * c)],
                ];
                let minY = Infinity, maxY = -Infinity;
                for (const [rx, rz] of rect) {
                  const ry = sampleY(rx, rz);
                  if (ry < minY) minY = ry;
                  if (ry > maxY) maxY = ry;
                }
                this.factory.addBuilding(rect, minY, maxY, 0, null, false, wallBuckets, roofBuckets, concreteGeoms, solidPolys, tile.buildingPolys, 0);
                added++;
              }
            }
            accum += 28;
          }
          accum -= segLen;
        }
      }
    }

    // 8. Clear Streetlamps, Boulevard Trees & Parked Cars + REGISTER SOLID PROP COLLIDERS!
    const isOnRoadOrJunction = (x: number, z: number, extraPad = 0.65): boolean => {
      for (const jc of jRes.junctionCenters) {
        if (Math.hypot(x - jc.x, z - jc.z) < jc.radius + extraPad) return true;
      }
      for (let i = 0; i < roadCarveSegs.length; i++) {
        const s = roadCarveSegs[i];
        if (pointToSegDist2D(x, z, s.ax, s.az, s.bx, s.bz) < Math.max(2.6, s.halfWidth - 2.0) + extraPad) return true;
      }
      return false;
    };
    const isInsideBuilding = (x: number, z: number, pad = 2.0): boolean => {
      for (let i = 0; i < solidPolys.length; i++) {
        const b = solidPolys[i];
        if (x > b.minX - pad && x < b.maxX + pad && z > b.minZ - pad && z < b.maxZ + pad) return true;
      }
      return false;
    };

    const validParkedCars = parkedCarPlacements.filter((p) => {
      if (this.water.getWaterInfoAt(p.x, p.y, p.z).inWater) return false;
      if (jRes.junctionCenters.some((jc) => Math.hypot(p.x - jc.x, p.z - jc.z) < jc.radius + 3.0)) return false;
      return !isInsideBuilding(p.x, p.z, 1.5);
    });
    for (let i = 0; i < validParkedCars.length && i < 24; i++) {
      const p = validParkedCars[i];
      propOBBs.push({
        id: `${tile.key}_pc_${i}`, x: p.x, z: p.z, minY: p.y - 0.3, maxY: p.y + 1.8,
        halfW: 0.9, halfL: 2.1, yaw: p.yaw, massKg: 1350, kind: 'parkedCar',
      });
    }

    for (const road of tile.roadLines) {
      if (road.bridge) continue;
      const pts = road.pts3;
      const roadHalf = road.major ? 5.6 : 3.6;

      let lAcc = 22, side = 1;
      for (let i = 0; i < pts.length - 1 && lampPoleGeoms.length < 220; i++) {
        const a = pts[i], b = pts[i + 1];
        const dx = b.x - a.x, dz = b.z - a.z;
        const len = Math.hypot(dx, dz);
        if (len < 1) continue;
        const nx = (-dz / len) * (roadHalf + 1.4), nz = (dx / len) * (roadHalf + 1.4);
        while (lAcc <= len && lampPoleGeoms.length < 220) {
          const t = lAcc / len;
          const lx = a.x + dx * t + nx * side, lz = a.z + dz * t + nz * side;
          const ly = a.y + (b.y - a.y) * t;
          if (!isOnRoadOrJunction(lx, lz, 0.75) && !isInsideBuilding(lx, lz, 1.0) && !this.water.getWaterInfoAt(lx, ly, lz).inWater) {
            const pole = normalizeGeometry(new THREE.CylinderGeometry(0.075, 0.11, 6.0, 6), false);
            if (pole) { pole.translate(lx, ly + 3.0, lz); lampPoleGeoms.push(pole); }
            const arm = normalizeGeometry(new THREE.BoxGeometry(0.95, 0.12, 0.12), false);
            if (arm) { arm.translate(lx - Math.sign(nx) * 0.35, ly + 5.95, lz); lampPoleGeoms.push(arm); }
            const bulb = normalizeGeometry(new THREE.BoxGeometry(0.55, 0.16, 0.32), false);
            if (bulb) { bulb.translate(lx - Math.sign(nx) * 0.65, ly + 5.88, lz); lampBulbGeoms.push(bulb); }
            propCyls.push({ id: `${tile.key}_l_${propCyls.length}`, x: lx, z: lz, minY: ly - 0.5, maxY: ly + 6.0, radius: 0.22, kind: 'lamp' });
          }
          lAcc += road.major ? 38 : 54;
          side = -side;
        }
        lAcc -= len;
      }

      let tAcc = 18, tSide = -1;
      for (let i = 0; i < pts.length - 1 && barkGeoms.length < 280; i++) {
        const a = pts[i], b = pts[i + 1];
        const dx = b.x - a.x, dz = b.z - a.z;
        const len = Math.hypot(dx, dz);
        if (len < 2) continue;
        const nx = (-dz / len) * (roadHalf + 4.4), nz = (dx / len) * (roadHalf + 4.4);
        while (tAcc <= len && barkGeoms.length < 280) {
          const t = tAcc / len;
          const tx = a.x + dx * t + nx * tSide, tz = a.z + dz * t + nz * tSide;
          const ty = a.y + (b.y - a.y) * t;
          if (!isOnRoadOrJunction(tx, tz, 2.2) && !isInsideBuilding(tx, tz, 3.0) && !this.water.getWaterInfoAt(tx, ty, tz).inWater) {
            this.factory.addAlphaCardTree(tx, ty, tz, 0.8 + hash2D(tx, tz) * 0.45, barkGeoms, foliageGeoms);
            propCyls.push({ id: `${tile.key}_t_${propCyls.length}`, x: tx, z: tz, minY: ty - 0.5, maxY: ty + 5.0, radius: 0.38, kind: 'tree' });
          }
          tAcc += road.major ? 32 : 44;
          tSide = -tSide;
        }
        tAcc -= len;
      }
    }

    // Filter sidewalkPaths so pedestrians NEVER walk inside parallel dual-carriageway medians!
    tile.sidewalkPaths = jRes.sidewalkPaths.filter((sw) => {
      const pts = sw.pts;
      let checked = 0;
      let blocked = 0;
      for (let i = 0; i < pts.length - 1; i++) {
        const a = pts[i], b = pts[i + 1];
        const dx = b.x - a.x, dz = b.z - a.z;
        const len = Math.hypot(dx, dz);
        if (len < 1.0) continue;
        const mx = (a.x + b.x) * 0.5 + (-dz / len) * sw.side * sw.offsetFromCenter;
        const mz = (a.z + b.z) * 0.5 + (dx / len) * sw.side * sw.offsetFromCenter;
        checked++;
        for (let k = 0; k < roadCarveSegs.length; k++) {
          const s = roadCarveSegs[k];
          // Check against approximate asphalt carriageway width (exclude own sidewalk pad)
          if (pointToSegDist2D(mx, mz, s.ax, s.az, s.bx, s.bz) < Math.max(2.0, s.halfWidth - 1.9)) {
            blocked++;
            break;
          }
        }
      }
      return checked > 0 && blocked / checked < 0.25;
    });

    // Register breakable Romanian road signs near junctions & major roads!
    if (this.breakableProps) {
      const signPlacements: SignPlacement[] = [];
      for (const jc of jRes.junctionCenters) {
        if (signPlacements.length >= 26) break;
        const sx = jc.x + jc.radius * 0.85;
        const sz = jc.z + jc.radius * 0.35;
        if (isInsideBuilding(sx, sz, 1.0) || this.water.getWaterInfoAt(sx, 0, sz).inWater) continue;
        const rKind = hash2D(sx, sz);
        const kind = rKind < 0.35 ? 'stop' : rKind < 0.65 ? 'crosswalk' : rKind < 0.85 ? 'limit50' : 'bus';
        signPlacements.push({ x: sx, y: sampleY(sx, sz) + 0.05, z: sz, yaw: hash2D(sz, sx) * Math.PI * 2, kind });
      }
      this.breakableProps.registerTileSigns(tile.key, signPlacements);
    }

    // 9. Lightly depress roadbed corridors (-0.07m) and carve riverbeds mathematically!
    carveRoadbedsAndRiverbeds(tile.groundMesh, roadCarveSegs, this.water, waterVolumes.length > 0, tile.width, tile.depth);
    this.collision.invalidateBounds();

    // Register solid building, guardrail & urban prop colliders!
    tile.solidPolys = solidPolys;
    this.collision.registerFootprints(tile.key, solidPolys, solidSegs);
    this.dynamicColliders.registerStaticGroup(tile.key, propCyls, propOBBs);

    // Mount real OSM building & place name plaques snapped above matching building rooftops!
    if (this.labelManager && rawTileLabels.length > 0) {
      const labelEntries: BuildingLabelEntry[] = rawTileLabels.map((lbl) => {
        let topY = sampleY(lbl.x, lbl.z) + 7.5;
        let foundRoof = false;
        for (let i = 0; i < solidPolys.length; i++) {
          const p = solidPolys[i];
          if (lbl.x >= p.minX - 6 && lbl.x <= p.maxX + 6 && lbl.z >= p.minZ - 6 && lbl.z <= p.maxZ + 6) {
            if (!foundRoof || p.maxY > topY - 1.6) {
              topY = p.maxY + 1.6;
              foundRoof = true;
            }
          }
        }
        if (lbl.category === 'church' && topY < sampleY(lbl.x, lbl.z) + 15.5) {
          topY = sampleY(lbl.x, lbl.z) + 15.5;
        }
        return { x: lbl.x, y: topY, z: lbl.z, name: lbl.name, category: lbl.category };
      });
      this.labelManager.registerTile(tile.key, labelEntries);
    }
    this.syncOverpassLabels();

    // Upload batched draw calls (ZERO floating landuse/park/plaza sheets — baked directly onto terrain!)
    this.addMergedMesh(tile, cobbleRoadGeoms, this.factory.cobblestoneMaterial, false, true, 2, false, true);
    this.addMergedMesh(tile, waterGeoms, this.water.material, false, false, 2, true);
    this.addMergedMesh(tile, sidewalkGeoms, this.factory.sidewalkMaterial, false, true, 2, false, true);
    this.addMergedMesh(tile, jRes.junctionSidewalkGeoms, this.factory.sidewalkMaterial, false, true, 2, false, true);
    this.addMergedMesh(tile, gravelRoadGeoms, this.factory.gravelRoadMaterial, false, true, 3, false, true);
    this.addMergedMesh(tile, roadGeomsByTier.minor, this.factory.roadMinorMaterial, false, true, 3, false, true);
    this.addMergedMesh(tile, roadGeomsByTier.secondary, this.factory.roadSecondaryMaterial, false, true, 4, false, true);
    this.addMergedMesh(tile, roadGeomsByTier.primary, this.factory.roadPrimaryMaterial, false, true, 5, false, true);
    this.addMergedMesh(tile, jRes.junctionApronGeoms, this.factory.junctionAsphaltMaterial, false, true, 5, false, true);
    this.addMergedMesh(tile, jRes.roundaboutIslandGeoms, this.factory.parkMaterial, false, true, 6);
    this.addMergedMesh(tile, jRes.crosswalkGeoms, this.factory.crosswalkMaterial, false, false, 6);
    this.addMergedMesh(tile, jRes.stopLineGeoms, this.factory.stopLineMaterial, false, false, 6);
    this.addMergedMesh(tile, concreteGeoms, this.factory.concreteMaterial, this.preset.shadows, true, 3);
    this.addMergedMesh(tile, guardrailGeoms, this.factory.guardrailMaterial, false, true, 4);
    this.addMergedMesh(tile, railBallastGeoms, this.factory.railBallastMaterial, false, true, 2, false, true);
    this.addMergedMesh(tile, railSteelGeoms, this.factory.railSteelMaterial, false, false, 3);
    this.addMergedMesh(tile, barkGeoms, this.factory.barkMaterial, this.preset.shadows, false, 3);
    this.addMergedMesh(tile, foliageGeoms, this.factory.foliageMaterial, this.preset.shadows, false, 3);
    this.addMergedMesh(tile, lampPoleGeoms, this.factory.lampPoleMaterial, false, false, 4);
    this.addMergedMesh(tile, lampBulbGeoms, this.factory.lampBulbMaterial, false, false, 4);
    this.addMergedMesh(tile, goldDomeGeoms, this.factory.goldDomeMaterial, this.preset.shadows, false, 3);
    this.addMergedMesh(tile, copperDomeGeoms, this.factory.copperDomeMaterial, this.preset.shadows, false, 3);

    for (const [id, geoms] of Object.entries(wallBuckets) as Array<[WallStyleId, THREE.BufferGeometry[]]>) {
      this.addMergedMesh(tile, geoms, this.factory.wallMaterials[id], this.preset.shadows, true, 3);
    }
    for (const [id, geoms] of Object.entries(roofBuckets) as Array<[RoofStyleId, THREE.BufferGeometry[]]>) {
      this.addMergedMesh(tile, geoms, this.factory.roofMaterials[id], this.preset.shadows, false, 3);
    }

    if (this.assets.hasAsset('parkedCar') && validParkedCars.length > 0) {
      for (const im of this.assets.buildInstancedBatch('parkedCar', validParkedCars.slice(0, 24), false)) {
        tile.group.add(im); tile.instancedMeshes.push(im);
      }
    }
    if (this.assets.hasAsset('bench') && benchPlacements.length > 0) {
      for (const im of this.assets.buildInstancedBatch('bench', benchPlacements.slice(0, 18), false)) {
        tile.group.add(im); tile.instancedMeshes.push(im);
      }
    }
    if (this.assets.hasAsset('tree') && glbTreePlacements.length > 0) {
      for (const im of this.assets.buildInstancedBatch('tree', glbTreePlacements.slice(0, 16), false)) {
        tile.group.add(im); tile.instancedMeshes.push(im);
      }
    }

    tile.mvtLoaded = true;
  }

  private isClearForFiller(
    x: number, z: number, existing: SolidPolygon[],
    churches: Array<[number, number]>, carveSegs: RoadCarveSegment[],
  ): boolean {
    if (this.water.getWaterInfoAt(x, 0, z).inWater) return false;
    for (const [cx, cz] of churches) if (Math.hypot(x - cx, z - cz) < 26) return false;
    for (let i = 0; i < carveSegs.length; i++) {
      const s = carveSegs[i];
      if (pointToSegDist2D(x, z, s.ax, s.az, s.bx, s.bz) < s.halfWidth + 5.0) return false;
    }
    for (let i = 0; i < existing.length; i++) {
      const p = existing[i];
      if (x > p.minX - 6 && x < p.maxX + 6 && z > p.minZ - 6 && z < p.maxZ + 6) return false;
    }
    return true;
  }

  private buildRailTracks(pts: Point3[], yOffset: number, steelOut: THREE.BufferGeometry[], tieOut: THREE.BufferGeometry[]): void {
    const gaugeHalf = 0.72;
    for (const side of [-gaugeHalf, gaugeHalf]) {
      const pos: number[] = [], norm: number[] = [], uv: number[] = [];
      for (let i = 0; i < pts.length - 1; i++) {
        const a = pts[i], b = pts[i + 1];
        const dx = b.x - a.x, dz = b.z - a.z;
        const len = Math.hypot(dx, dz);
        if (len < 0.3) continue;
        const ox = (-dz / len) * side, oz = (dx / len) * side;
        const hw = (-dz / len) * 0.08, hz = (dx / len) * 0.08;
        const ay = a.y + yOffset, by = b.y + yOffset;
        pos.push(
          a.x + ox + hw, ay, a.z + oz + hz, b.x + ox + hw, by, b.z + oz + hz, a.x + ox - hw, ay, a.z + oz - hz,
          b.x + ox + hw, by, b.z + oz + hz, b.x + ox - hw, by, b.z + oz - hz, a.x + ox - hw, ay, a.z + oz - hz,
        );
        for (let k = 0; k < 6; k++) norm.push(0, 1, 0);
        uv.push(0, 0, 0, 1, 1, 0, 0, 1, 1, 1, 1, 0);
      }
      if (pos.length >= 18) {
        const g = new THREE.BufferGeometry();
        g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
        g.setAttribute('normal', new THREE.Float32BufferAttribute(norm, 3));
        g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
        steelOut.push(g);
      }
    }
    let accum = 0;
    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i], b = pts[i + 1];
      const dx = b.x - a.x, dz = b.z - a.z;
      const len = Math.hypot(dx, dz);
      if (len < 0.5) continue;
      const angle = Math.atan2(dx, dz);
      while (accum <= len && tieOut.length < 1100) {
        const t = accum / len;
        const tie = normalizeGeometry(new THREE.BoxGeometry(2.5, 0.1, 0.24), false);
        if (tie) { tie.rotateY(angle); tie.translate(a.x + dx * t, a.y + yOffset - 0.05, a.z + dz * t); tieOut.push(tie); }
        accum += 2.6;
      }
      accum -= len;
    }
  }

  private buildFlatPolygon(
    tile: CityTile,
    rings: Array<Array<{ x: number; y: number }>>,
    extent: number,
    yOffset: number,
    fixedY?: number,
    uvMeters = 10,
  ): THREE.BufferGeometry | null {
    const outer = rings[0];
    if (!outer || outer.length < 4) return null;
    const outerPts: THREE.Vector2[] = [];
    for (let i = 0; i < outer.length - 1; i++) {
      const [lx, lz] = this.mvtToLocalXZ(tile, outer[i].x, outer[i].y, extent);
      outerPts.push(new THREE.Vector2(lx, -lz));
    }
    if (outerPts.length < 3) return null;
    try {
      const shape = new THREE.Shape(outerPts);
      for (let h = 1; h < rings.length; h++) {
        const hole = rings[h];
        if (!hole || hole.length < 4) continue;
        const holePts: THREE.Vector2[] = [];
        for (let i = 0; i < hole.length - 1; i++) {
          const [lx, lz] = this.mvtToLocalXZ(tile, hole[i].x, hole[i].y, extent);
          holePts.push(new THREE.Vector2(lx, -lz));
        }
        if (holePts.length >= 3) shape.holes.push(new THREE.Path(holePts));
      }
      const raw = new THREE.ShapeGeometry(shape);
      raw.rotateX(-Math.PI / 2);
      const pos = raw.attributes.position as THREE.BufferAttribute;
      const uv = new Float32Array(pos.count * 2);
      for (let i = 0; i < pos.count; i++) {
        const px = pos.getX(i), pz = pos.getZ(i);
        pos.setY(i, fixedY !== undefined ? fixedY : this.samplePreCarveElevXZ(tile, px, pz) + yOffset);
        uv[i * 2] = px / uvMeters;
        uv[i * 2 + 1] = pz / uvMeters;
      }
      pos.needsUpdate = true;
      raw.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
      raw.computeVertexNormals();
      return normalizeGeometry(raw, false);
    } catch { return null; }
  }

  private placeParkedCars(
    pts: Point3[],
    offsetDist: number,
    spacing: number,
    out: InstancePlacement[],
    sampleY?: (x: number, z: number) => number,
  ): void {
    if (out.length >= 24) return;
    let accum = spacing * 0.6, side = 1;
    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i], b = pts[i + 1];
      const dx = b.x - a.x, dz = b.z - a.z;
      const segLen = Math.hypot(dx, dz);
      if (segLen < 3) continue;
      const nx = (-dz / segLen) * offsetDist, nz = (dx / segLen) * offsetDist;
      while (accum <= segLen && out.length < 24) {
        const t = accum / segLen;
        const px = a.x + dx * t + nx * side, pz = a.z + dz * t + nz * side;
        const py = (sampleY ? sampleY(px, pz) : a.y + (b.y - a.y) * t) + 0.06;
        if (hash2D(px, pz) > 0.42) {
          out.push({
            x: px, y: py, z: pz,
            yaw: Math.atan2(dx, dz) + (side > 0 ? 0 : Math.PI),
            scale: 0.96 + hash2D(pz, px) * 0.08,
            tint: PARKED_TINTS[Math.floor(hash2D(px * 3, pz * 7) * PARKED_TINTS.length)],
          });
        }
        accum += spacing;
        side = -side;
      }
      accum -= segLen;
    }
  }

  private scatterParkProps(
    tile: CityTile, ring: Array<{ x: number; y: number }> | undefined, extent: number,
    barkOut: THREE.BufferGeometry[], foliageOut: THREE.BufferGeometry[],
    glbTrees: InstancePlacement[], benches: InstancePlacement[],
    propCyls: StaticCylinderCollider[], propOBBs: StaticOBBCollider[], maxTrees: number,
    sampleY: (x: number, z: number) => number,
  ): void {
    if (!ring || ring.length < 4 || barkOut.length > 400) return;
    let sumMx = 0, sumMy = 0;
    for (let i = 0; i < ring.length - 1; i++) { sumMx += ring[i].x; sumMy += ring[i].y; }
    const cMx = sumMx / (ring.length - 1), cMy = sumMy / (ring.length - 1);
    const [cx, cz] = this.mvtToLocalXZ(tile, cMx, cMy, extent);
    for (let i = 0; i < maxTrees; i++) {
      const a = (i / maxTrees) * Math.PI * 2 + hash2D(i, cMx) * 0.9;
      const dist = 5 + hash2D(cMy, i) * 20;
      const tx = cx + Math.cos(a) * dist, tz = cz + Math.sin(a) * dist;
      const ty = sampleY(tx, tz);
      if (i % 3 === 0 && glbTrees.length < 16) {
        glbTrees.push({ x: tx, y: ty, z: tz, yaw: hash2D(tx, tz) * Math.PI * 2, scale: 0.9 + hash2D(tz, tx) * 0.35 });
      } else {
        this.factory.addAlphaCardTree(tx, ty, tz, 0.9 + hash2D(tx, tz) * 0.65, barkOut, foliageOut);
      }
      propCyls.push({ id: `${tile.key}_pt_${propCyls.length}`, x: tx, z: tz, minY: ty - 0.5, maxY: ty + 5.0, radius: 0.38, kind: 'tree' });
    }
    if (benches.length < 18) {
      const bx = cx + 3, bz = cz + 2, byaw = hash2D(cx, cz) * Math.PI;
      const by = sampleY(bx, bz);
      benches.push({ x: bx, y: by + 0.04, z: bz, yaw: byaw, scale: 1.0 });
      propOBBs.push({ id: `${tile.key}_bn_${benches.length}`, x: bx, z: bz, minY: by - 0.3, maxY: by + 1.0, halfW: 0.8, halfL: 0.35, yaw: byaw, massKg: 120, kind: 'bench' });
    }
  }

  private disposeCityTile(tile: CityTile): void {
    tile.disposed = true;
    this.collision.unregisterFootprints(tile.key);
    this.dynamicColliders.unregisterStaticGroup(tile.key);
    this.breakableProps?.unregisterTileSigns(tile.key);
    this.labelManager?.unregisterTile(tile.key);
    this.water.unregisterWaterGroup(tile.key);
    this.worldGroup.remove(tile.group);
    this.collision.unregisterTileScene(tile.groundMesh);
    if (tile.groundMesh.geometry.boundsTree) tile.groundMesh.geometry.disposeBoundsTree();
    tile.groundMesh.geometry.dispose();
    if (tile.groundMesh.material !== this.factory.groundMaterial) {
      (tile.groundMesh.material as THREE.Material).dispose();
    }
    if (tile.biomeMap) {
      tile.biomeMap.dispose();
      tile.biomeMap = null;
    }
    tile.preCarveHeights = null;
    for (const m of tile.extraMeshes) {
      this.collision.unregisterTileScene(m);
      if (m.geometry.boundsTree) m.geometry.disposeBoundsTree();
      m.geometry.dispose();
    }
    tile.instancedMeshes.length = 0;
    tile.extraMeshes.length = 0;
  }

  private clearWorld(): void {
    for (const tile of this.tiles.values()) this.disposeCityTile(tile);
    this.tiles.clear();
    this.pendingOverpassPlaces = [];
    this.centerElevPromise = null;
    this.breakableProps?.unregisterTileSigns('overpass_bus_stops');
    this.labelManager?.clear();
    this.collision.clear();
    this.dynamicColliders.clear();
    this.water.clear();
  }

  public clear(): void {
    this.sessionToken++;
    this.clearWorld();
  }

  public dispose(): void {
    this.clearWorld();
    this.safetyFloor.geometry.dispose();
    (this.safetyFloor.material as THREE.Material).dispose();
    this.factory.dispose();
    this.assets.dispose();
    this.elevationCache.clear();
  }
}
