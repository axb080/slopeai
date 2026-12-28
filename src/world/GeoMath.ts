import * as THREE from 'three';

/** WGS84 semi-major axis in meters. */
export const WGS84_A = 6378137.0;
/** WGS84 flattening. */
export const WGS84_F = 1 / 298.257223563;
/** WGS84 first eccentricity squared. */
export const WGS84_E2 = WGS84_F * (2 - WGS84_F);
/** WGS84 semi-minor axis in meters. */
export const WGS84_B = WGS84_A * (1 - WGS84_F);

const DEG2RAD = Math.PI / 180;
const RAD2DEG = 180 / Math.PI;

export interface LatLonAlt {
  lat: number;
  lon: number;
  alt: number;
}

/**
 * Converts geodetic WGS84 coordinates (degrees, meters) to ECEF coordinates (meters).
 */
export function latLonAltToECEF(
  latDeg: number,
  lonDeg: number,
  alt = 0,
  target = new THREE.Vector3(),
): THREE.Vector3 {
  const lat = latDeg * DEG2RAD;
  const lon = lonDeg * DEG2RAD;
  const sinLat = Math.sin(lat);
  const cosLat = Math.cos(lat);
  const sinLon = Math.sin(lon);
  const cosLon = Math.cos(lon);

  const N = WGS84_A / Math.sqrt(1 - WGS84_E2 * sinLat * sinLat);
  const x = (N + alt) * cosLat * cosLon;
  const y = (N + alt) * cosLat * sinLon;
  const z = (N * (1 - WGS84_E2) + alt) * sinLat;

  return target.set(x, y, z);
}

/**
 * Converts ECEF coordinates (meters) to geodetic WGS84 coordinates (degrees, meters)
 * using Bowring's / iterative exact solution.
 */
export function ecefToLatLonAlt(x: number, y: number, z: number): LatLonAlt {
  const p = Math.hypot(x, y);
  if (p < 1e-9) {
    const lat = z >= 0 ? 90 : -90;
    return { lat, lon: 0, alt: Math.abs(z) - WGS84_B };
  }

  const lon = Math.atan2(y, x);
  let lat = Math.atan2(z, p * (1 - WGS84_E2));
  let alt = 0;

  for (let i = 0; i < 8; i++) {
    const sinLat = Math.sin(lat);
    const cosLat = Math.cos(lat);
    const N = WGS84_A / Math.sqrt(1 - WGS84_E2 * sinLat * sinLat);
    alt = Math.abs(cosLat) > 1e-6 ? p / cosLat - N : Math.abs(z) / Math.abs(sinLat) - N * (1 - WGS84_E2);
    const nextLat = Math.atan2(z, p * (1 - (WGS84_E2 * N) / (N + alt)));
    if (Math.abs(nextLat - lat) < 1e-12) {
      lat = nextLat;
      break;
    }
    lat = nextLat;
  }

  return {
    lat: lat * RAD2DEG,
    lon: lon * RAD2DEG,
    alt,
  };
}

/**
 * Builds a right-handed matrix that transforms WGS84 ECEF coordinates into a local
 * Three.js world frame centered at (latDeg, lonDeg, alt):
 *   +X = local East
 *   +Y = local Up (ellipsoid normal)
 *   -Z = local North (+Z = local South)
 */
export function buildEcefToEnuMatrix(
  latDeg: number,
  lonDeg: number,
  alt = 0,
  target = new THREE.Matrix4(),
): THREE.Matrix4 {
  const lat = latDeg * DEG2RAD;
  const lon = lonDeg * DEG2RAD;
  const sinLat = Math.sin(lat);
  const cosLat = Math.cos(lat);
  const sinLon = Math.sin(lon);
  const cosLon = Math.cos(lon);

  // Basis vectors in ECEF
  const ex = -sinLon;
  const ey = cosLon;
  const ez = 0;

  const ux = cosLat * cosLon;
  const uy = cosLat * sinLon;
  const uz = sinLat;

  // +Z = South = -(North) = East x Up
  const sx = sinLat * cosLon;
  const sy = sinLat * sinLon;
  const sz = -cosLat;

  const origin = latLonAltToECEF(latDeg, lonDeg, alt);

  // Translation: -R * origin
  const tx = -(ex * origin.x + ey * origin.y + ez * origin.z);
  const ty = -(ux * origin.x + uy * origin.y + uz * origin.z);
  const tz = -(sx * origin.x + sy * origin.y + sz * origin.z);

  // THREE.Matrix4.set takes elements in row-major order
  return target.set(
    ex, ey, ez, tx,
    ux, uy, uz, ty,
    sx, sy, sz, tz,
    0, 0, 0, 1,
  );
}

/**
 * Converts a local Three.js ENU point (East = +X, Up = +Y, South = +Z)
 * relative to (originLat, originLon, originAlt) back to WGS84 (lat, lon, alt).
 */
export function enuToLatLonAlt(
  localX: number,
  localY: number,
  localZ: number,
  originLat: number,
  originLon: number,
  originAlt = 0,
): LatLonAlt {
  const ecefToEnu = buildEcefToEnuMatrix(originLat, originLon, originAlt);
  const enuToEcef = ecefToEnu.clone().invert();
  const p = new THREE.Vector3(localX, localY, localZ).applyMatrix4(enuToEcef);
  return ecefToLatLonAlt(p.x, p.y, p.z);
}

/**
 * Converts a WGS84 (lat, lon, alt) point to local Three.js ENU coordinates
 * relative to (originLat, originLon, originAlt).
 */
export function latLonAltToEnu(
  lat: number,
  lon: number,
  alt: number,
  originLat: number,
  originLon: number,
  originAlt = 0,
  target = new THREE.Vector3(),
): THREE.Vector3 {
  const ecef = latLonAltToECEF(lat, lon, alt, target);
  const ecefToEnu = buildEcefToEnuMatrix(originLat, originLon, originAlt);
  return ecef.applyMatrix4(ecefToEnu);
}

/**
 * Formats coordinates nicely for UI display (e.g., `44.4355° N, 26.1025° E`).
 */
export function formatLatLon(lat: number, lon: number): string {
  const ns = lat >= 0 ? 'N' : 'S';
  const ew = lon >= 0 ? 'E' : 'W';
  return `${Math.abs(lat).toFixed(5)}° ${ns}, ${Math.abs(lon).toFixed(5)}° ${ew}`;
}
