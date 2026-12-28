export interface GeoLocation {
  name: string;
  shortName: string;
  lat: number;
  lon: number;
  alt?: number;
  headingDeg?: number;
}

export type GraphicsPresetId = 'low' | 'medium' | 'high' | 'ultra';

export interface GraphicsPreset {
  id: GraphicsPresetId;
  label: string;
  vramMB: number;
  pixelRatioCap: number;
  shadows: boolean;
  shadowMapSize: number;
  fogDensity: number;
  enableAO: boolean;
  aoHalfRes: boolean;
  enableBloom: boolean;
  bloomStrength: number;
}

export type VehicleStyleId = 'punto' | 'coupe' | 'suv' | 'cyber';

export interface VehicleStyle {
  id: VehicleStyleId;
  name: string;
  bodyColor: number;
  accentColor: number;
  length: number;
  width: number;
  height: number;
  massKg: number;
  wheelRadius: number;
  wheelBase: number;
  trackWidth: number;
  topSpeedKmh: number;
  rideHeight: number;
}

import type { WeatherLookId } from './render/WeatherUniforms';

export type TimeOfDayPreset = WeatherLookId;

export interface EngineSettings {
  manualShifting: boolean;
  arcadeBoost: boolean;
  aoEnabled: boolean;
  policeEnabled: boolean;
}

export const DEFAULT_SETTINGS: EngineSettings = {
  manualShifting: false,
  arcadeBoost: false,
  aoEnabled: true,
  policeEnabled: true,
};

export const PRESET_CITIES: GeoLocation[] = [
  {
    name: 'Fetești — Center',
    shortName: 'Fetești',
    lat: 44.3833,
    lon: 27.8333,
    headingDeg: 90,
  },
  {
    name: 'Fetești — Gară',
    shortName: 'Fetești-Gară',
    lat: 44.4150,
    lon: 27.8260,
    headingDeg: 90,
  },
  {
    name: 'Fetești — Brațul Borcea & Bridge',
    shortName: 'Brațul Borcea',
    lat: 44.3765,
    lon: 27.8495,
    headingDeg: 115,
  },
  {
    name: 'Bucharest — Piața Universității',
    shortName: 'Bucharest Univ.',
    lat: 44.4355,
    lon: 26.1025,
    headingDeg: 180,
  },
  {
    name: 'Bucharest — Pasajul Basarab',
    shortName: 'Pasajul Basarab',
    lat: 44.4503,
    lon: 26.0686,
    headingDeg: 90,
  },
  {
    name: 'Bucharest — Podul Izvor / Dâmbovița',
    shortName: 'Podul Izvor',
    lat: 44.4317,
    lon: 26.0906,
    headingDeg: 90,
  },
  {
    name: 'Bucharest — Piața Unirii / Dealul Patriarhiei',
    shortName: 'Piața Unirii',
    lat: 44.4275,
    lon: 26.1025,
    headingDeg: 180,
  },
  {
    name: 'Bucharest — Lacul Herăstrău',
    shortName: 'Lacul Herăstrău',
    lat: 44.4705,
    lon: 26.0825,
    headingDeg: 90,
  },
  {
    name: 'Paris — Eiffel Tower',
    shortName: 'Paris',
    lat: 48.8584,
    lon: 2.2945,
    headingDeg: 140,
  },
  {
    name: 'New York — Times Square',
    shortName: 'New York',
    lat: 40.7580,
    lon: -73.9855,
    headingDeg: 25,
  },
  {
    name: 'Tokyo — Shibuya Crossing',
    shortName: 'Tokyo',
    lat: 35.6595,
    lon: 139.7004,
    headingDeg: 320,
  },
];

export const DEFAULT_LOCATION: GeoLocation = PRESET_CITIES[0];

export const GRAPHICS_PRESETS: Record<GraphicsPresetId, GraphicsPreset> = {
  low: {
    id: 'low',
    label: 'Low',
    vramMB: 256,
    pixelRatioCap: 1.0,
    shadows: false,
    shadowMapSize: 1024,
    fogDensity: 0.0012,
    enableAO: false,
    aoHalfRes: true,
    enableBloom: false,
    bloomStrength: 0.0,
  },
  medium: {
    id: 'medium',
    label: 'Medium',
    vramMB: 512,
    pixelRatioCap: 1.5,
    shadows: true,
    shadowMapSize: 1024,
    fogDensity: 0.00095,
    enableAO: true,
    aoHalfRes: true,
    enableBloom: true,
    bloomStrength: 0.18,
  },
  high: {
    id: 'high',
    label: 'High',
    vramMB: 512,
    pixelRatioCap: 2.0,
    shadows: true,
    shadowMapSize: 2048,
    fogDensity: 0.00072,
    enableAO: true,
    aoHalfRes: true,
    enableBloom: true,
    bloomStrength: 0.2,
  },
  ultra: {
    id: 'ultra',
    label: 'Ultra',
    vramMB: 1024,
    pixelRatioCap: 2.0,
    shadows: true,
    shadowMapSize: 4096,
    fogDensity: 0.00055,
    enableAO: true,
    aoHalfRes: false,
    enableBloom: true,
    bloomStrength: 0.24,
  },
};

export const VEHICLE_STYLES: VehicleStyle[] = [
  {
    id: 'punto',
    name: 'Fiat Punto (IL 04 DOE)',
    bodyColor: 0x6e747a,
    accentColor: 0x1a1e24,
    length: 4.03,
    width: 1.68,
    height: 1.49,
    massKg: 1130,
    wheelRadius: 0.31,
    wheelBase: 2.51,
    trackWidth: 1.47,
    topSpeedKmh: 180,
    rideHeight: 0.42,
  },
  {
    id: 'coupe',
    name: 'Sports Coupe',
    bodyColor: 0xe63946,
    accentColor: 0x1d3557,
    length: 4.35,
    width: 1.9,
    height: 1.24,
    massKg: 1380,
    wheelRadius: 0.35,
    wheelBase: 2.65,
    trackWidth: 1.66,
    topSpeedKmh: 215,
    rideHeight: 0.48,
  },
  {
    id: 'suv',
    name: 'SUV',
    bodyColor: 0x2a6f97,
    accentColor: 0x22272e,
    length: 4.68,
    width: 1.98,
    height: 1.72,
    massKg: 1750,
    wheelRadius: 0.41,
    wheelBase: 2.78,
    trackWidth: 1.72,
    topSpeedKmh: 175,
    rideHeight: 0.62,
  },
  {
    id: 'cyber',
    name: 'Cyber Hatchback',
    bodyColor: 0xe9eef2,
    accentColor: 0x00d1ff,
    length: 4.2,
    width: 1.92,
    height: 1.42,
    massKg: 1520,
    wheelRadius: 0.36,
    wheelBase: 2.58,
    trackWidth: 1.7,
    topSpeedKmh: 205,
    rideHeight: 0.5,
  },
];

export const LICENSE_PLATE_TEXT = 'IL 04 DOE';
