/**
 * Unified 100% Free OpenStreetMap API Suite (Zero API Key Required!).
 * Providers:
 * - Vector Tiles: OpenFreeMap (OpenMapTiles schema) — optional user MapTiler free-tier key override
 * - Live OSM Street Details: Overpass multi-mirror pool with IndexedDB caching
 * - Elevation DEM: AWS Terrain Tiles (Terrarium PNG)
 */

const OPENFREEMAP_TILEJSON = 'https://tiles.openfreemap.org/planet';
const OPENFREEMAP_FALLBACK = 'https://tiles.openfreemap.org/planet/20261220_080001_pt/{z}/{x}/{y}.pbf';

const OVERPASS_MIRRORS = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
  'https://overpass.private.coffee/api/interpreter',
];

const IDB_NAME = 'worlddrive_overpass_v1';
const IDB_STORE = 'areas';

export interface OsmPoint {
  lat: number;
  lon: number;
  name?: string;
}

export interface OverpassAreaDetails {
  churches: OsmPoint[];
  busStops: OsmPoint[];
  trees: OsmPoint[];
  signals: OsmPoint[];
}

function getOptionalMapTilerKey(): string {
  try {
    const envKey = (import.meta.env?.VITE_MAPTILER_KEY as string | undefined)?.trim();
    if (envKey) return envKey;
    const stored = typeof localStorage !== 'undefined' ? localStorage.getItem('worlddrive_osm_key')?.trim() : '';
    return stored || '';
  } catch {
    return '';
  }
}

export async function resolveVectorTileUrl(): Promise<string> {
  const mtKey = getOptionalMapTilerKey();
  if (mtKey) {
    return `https://api.maptiler.com/tiles/v3/{z}/{x}/{y}.pbf?key=${encodeURIComponent(mtKey)}`;
  }

  try {
    const res = await fetch(OPENFREEMAP_TILEJSON, { signal: AbortSignal.timeout(6000) });
    if (res.ok) {
      const json = (await res.json()) as { tiles?: string[] };
      if (json.tiles?.[0]) return json.tiles[0];
    }
  } catch {
    // fallback below
  }
  return OPENFREEMAP_FALLBACK;
}

export function getDemTileUrl(z: number, tx: number, ty: number): string {
  return `https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${z}/${tx}/${ty}.png`;
}

function openDB(): Promise<IDBDatabase | null> {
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

async function idbGetArea(key: string): Promise<OverpassAreaDetails | null> {
  const db = await openDB();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readonly');
      const req = tx.objectStore(IDB_STORE).get(key);
      req.onsuccess = () => resolve((req.result as OverpassAreaDetails | undefined) ?? null);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function idbPutArea(key: string, value: OverpassAreaDetails): Promise<void> {
  const db = await openDB();
  if (!db) return;
  try {
    const tx = db.transaction(IDB_STORE, 'readwrite');
    tx.objectStore(IDB_STORE).put(value, key);
  } catch {
    // ignore quota
  }
}

export async function fetchOverpassAreaDetails(
  lat: number,
  lon: number,
  radiusM = 380,
): Promise<OverpassAreaDetails> {
  const empty: OverpassAreaDetails = { churches: [], busStops: [], trees: [], signals: [] };
  const cacheKey = `${lat.toFixed(3)}_${lon.toFixed(3)}_${Math.round(radiusM)}`;
  const cached = await idbGetArea(cacheKey);
  if (cached) return cached;

  const query = `[out:json][timeout:6];(
    node["highway"="bus_stop"](around:${radiusM},${lat},${lon});
    node["amenity"="place_of_worship"](around:${radiusM},${lat},${lon});
    node["natural"="tree"](around:${radiusM},${lat},${lon});
    node["highway"="traffic_signals"](around:${radiusM},${lat},${lon});
  );out body 180;`;

  for (const endpoint of OVERPASS_MIRRORS) {
    try {
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8' },
        body: `data=${encodeURIComponent(query)}`,
        signal: AbortSignal.timeout(7000),
      });
      if (!res.ok) continue;
      const json = (await res.json()) as {
        elements?: Array<{
          lat?: number;
          lon?: number;
          tags?: Record<string, string>;
        }>;
      };
      const out: OverpassAreaDetails = { churches: [], busStops: [], trees: [], signals: [] };
      for (const el of json.elements ?? []) {
        if (typeof el.lat !== 'number' || typeof el.lon !== 'number') continue;
        const tags = el.tags ?? {};
        const pt: OsmPoint = { lat: el.lat, lon: el.lon, name: tags.name };
        if (tags.highway === 'bus_stop') out.busStops.push(pt);
        else if (tags.amenity === 'place_of_worship') out.churches.push(pt);
        else if (tags.natural === 'tree') out.trees.push(pt);
        else if (tags.highway === 'traffic_signals') out.signals.push(pt);
      }
      void idbPutArea(cacheKey, out);
      return out;
    } catch {
      // try next mirror
    }
  }
  return empty;
}
