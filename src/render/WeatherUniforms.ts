export type WeatherLookId = 'midday' | 'golden' | 'overcast' | 'rain' | 'night';

export const WEATHER_LOOK_ORDER: readonly WeatherLookId[] = Object.freeze([
  'midday',
  'golden',
  'overcast',
  'rain',
  'night',
]);

export const WEATHER_LABELS: Record<WeatherLookId, string> = {
  midday: 'Midday',
  golden: 'Golden Evening',
  overcast: 'Overcast',
  rain: 'Rain',
  night: 'Night',
};

/**
 * Shared GPU weather uniforms consumed directly by shaders (wet roads, night lit windows, rain).
 * Smoothed exponentially each frame inside Atmosphere.update() — zero per-frame uniform copying.
 */
export const WEATHER_UNIFORMS = Object.freeze({
  wetness: { value: 0 },
  rain: { value: 0 },
  night: { value: 0 },
});
