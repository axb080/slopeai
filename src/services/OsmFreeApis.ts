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

const IDB_NAME = 'worlddrive_overpass_v2';
const IDB_STORE = 'areas';

export interface OsmPoint {
  lat: number;
  lon: number;
  name?: string;
}

export interface OsmNamedPlace {
  lat: number;
  lon: number;
  name: string;
  category: string;
}

export interface OverpassAreaDetails {
  churches: OsmPoint[];
  busStops: OsmPoint[];
  trees: OsmPoint[];
  signals: OsmPoint[];
  namedPlaces: OsmNamedPlace[];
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
  radiusM = 420,
): Promise<OverpassAreaDetails> {
  const empty: OverpassAreaDetails = { churches: [], busStops: [], trees: [], signals: [], namedPlaces: [] };
  const cacheKey = `${lat.toFixed(3)}_${lon.toFixed(3)}_${Math.round(radiusM)}`;
  const cached = await idbGetArea(cacheKey);
  if (cached && Array.isArray(cached.namedPlaces)) return cached;

  const query = `[out:json][timeout:8];(
    node["highway"="bus_stop"](around:${radiusM},${lat},${lon});
    node["amenity"="place_of_worship"](around:${radiusM},${lat},${lon});
    node["natural"="tree"](around:${radiusM},${lat},${lon});
    node["highway"="traffic_signals"](around:${radiusM},${lat},${lon});
    way["building"]["name"](around:${radiusM},${lat},${lon});
    node["shop"]["name"](around:${radiusM},${lat},${lon});
    node["amenity"]["name"](around:${radiusM},${lat},${lon});
  );out center 220;`;

  for (const endpoint of OVERPASS_MIRRORS) {
    try {
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8' },
        body: `data=${encodeURIComponent(query)}`,
        signal: AbortSignal.timeout(8500),
      });
      if (!res.ok) continue;
      const json = (await res.json()) as {
        elements?: Array<{
          lat?: number;
          lon?: number;
          center?: { lat?: number; lon?: number };
          tags?: Record<string, string>;
        }>;
      };
      const out: OverpassAreaDetails = { churches: [], busStops: [], trees: [], signals: [], namedPlaces: [] };
      for (const el of json.elements ?? []) {
        const elLat = el.lat ?? el.center?.lat;
        const elLon = el.lon ?? el.center?.lon;
        if (typeof elLat !== 'number' || typeof elLon !== 'number') continue;
        const tags = el.tags ?? {};
        const name = tags.name?.trim();
        const pt: OsmPoint = { lat: elLat, lon: elLon, name };
        if (tags.highway === 'bus_stop') out.busStops.push(pt);
        else if (tags.amenity === 'place_of_worship') out.churches.push(pt);
        else if (tags.natural === 'tree') out.trees.push(pt);
        else if (tags.highway === 'traffic_signals') out.signals.push(pt);

        if (name && name.length >= 2) {
          let category = 'building';
          if (tags.amenity === 'place_of_worship' || tags.building === 'church' || tags.building === 'cathedral') category = 'church';
          else if (tags.railway === 'station' || tags.building === 'train_station' || tags.public_transport === 'station') category = 'station';
          else if (tags.amenity === 'school' || tags.amenity === 'university' || tags.amenity === 'college' || tags.amenity === 'hospital' || tags.amenity === 'clinic' || tags.amenity === 'townhall' || tags.amenity === 'police' || tags.amenity === 'post_office' || tags.amenity === 'library' || tags.amenity === 'theatre' || tags.amenity === 'museum') category = 'civic';
          else if (tags.shop || tags.amenity === 'restaurant' || tags.amenity === 'cafe' || tags.amenity === 'bank' || tags.amenity === 'pharmacy' || tags.amenity === 'fuel' || tags.amenity === 'supermarket' || tags.amenity === 'marketplace' || tags.amenity === 'fast_food' || tags.amenity === 'bar' || tags.amenity === 'pub') category = 'shop';
          else if (tags.tourism) category = 'landmark';
          out.namedPlaces.push({ lat: elLat, lon: elLon, name, category });
        }
      }
      void idbPutArea(cacheKey, out);
      return out;
    } catch {
      // try next mirror
    }
  }
  return empty;
}
