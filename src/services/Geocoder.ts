export interface GeocoderResult {
  name: string;
  lat: number;
  lon: number;
  source: 'photon' | 'nominatim' | 'coords';
}

const COORD_REGEX = /^\s*(-?\d+(?:\.\d+)?)\s*[,;\s]\s*(-?\d+(?:\.\d+)?)\s*$/;

export function parseLatLonInput(query: string): GeocoderResult | null {
  const m = query.match(COORD_REGEX);
  if (!m) return null;
  const lat = Number(m[1]);
  const lon = Number(m[2]);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  if (lat < -90 || lat > 90 || lon < -180 || lon > 180) return null;
  return {
    name: `Custom Coordinates (${lat.toFixed(5)}, ${lon.toFixed(5)})`,
    lat,
    lon,
    source: 'coords',
  };
}

/**
 * 100% Free OpenStreetMap global search (zero API keys required!):
 * 1. Primary: Komoot Photon (fast fuzzy search, handles Romanian diacritics gracefully)
 * 2. Fallback: OpenStreetMap Nominatim
 */
export async function searchPlaces(query: string): Promise<GeocoderResult[]> {
  const trimmed = query.trim();
  if (!trimmed) return [];

  const direct = parseLatLonInput(trimmed);
  if (direct) return [direct];

  // Primary: Photon (fast, free OSM fuzzy search)
  try {
    const photonUrl = `https://photon.komoot.io/api/?q=${encodeURIComponent(trimmed)}&limit=6`;
    const res = await fetch(photonUrl, {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(5500),
    });
    if (res.ok) {
      const json = (await res.json()) as {
        features?: Array<{
          geometry?: { coordinates?: [number, number] };
          properties?: {
            name?: string;
            street?: string;
            city?: string;
            state?: string;
            country?: string;
          };
        }>;
      };
      const out: GeocoderResult[] = [];
      for (const f of json.features ?? []) {
        const coords = f.geometry?.coordinates;
        if (!coords || coords.length < 2) continue;
        const p = f.properties ?? {};
        const label = [p.name, p.street, p.city, p.state, p.country].filter(Boolean).join(', ');
        if (!label) continue;
        out.push({
          name: label,
          lat: coords[1],
          lon: coords[0],
          source: 'photon',
        });
      }
      if (out.length > 0) return out;
    }
  } catch {
    // fall through to Nominatim
  }

  // Fallback: OpenStreetMap Nominatim
  try {
    const nomUrl = `https://nominatim.openstreetmap.org/search?format=json&limit=6&q=${encodeURIComponent(trimmed)}`;
    const res = await fetch(nomUrl, {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(6500),
    });
    if (res.ok) {
      const data = (await res.json()) as Array<{
        display_name: string;
        lat: string;
        lon: string;
      }>;
      return data.map((item) => ({
        name: item.display_name,
        lat: Number(item.lat),
        lon: Number(item.lon),
        source: 'nominatim',
      }));
    }
  } catch {
    // ignore network failure
  }

  return [];
}
