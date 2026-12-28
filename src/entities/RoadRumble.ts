export type DriveSurfaceKind = 'asphalt' | 'cobblestone' | 'gravel' | 'offroad';

export interface RumbleOutput {
  bob: number;
  roll: number;
  pitch: number;
  cameraBob: number;
  cameraRoll: number;
  intensity: number;
}

const SURFACE_ROUGHNESS: Record<DriveSurfaceKind, number> = {
  asphalt: 0,
  cobblestone: 0.95,
  gravel: 0.75,
  offroad: 0.45,
};

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const hash = (k: number, seed: number) => {
  const s = Math.sin(k * 12.9898 + seed * 78.233) * 43758.5453;
  return s - Math.floor(s);
};
const smooth = (t: number) => t * t * (3 - 2 * t);

function envelope(phase: number, seed: number, lo = 0.6): number {
  const k = Math.floor(phase / Math.PI);
  const t = smooth(phase / Math.PI - k);
  return lo + (1 - lo) * (hash(k, seed) * (1 - t) + hash(k + 1, seed) * t);
}

/**
 * Dual-filtered cobblestone/gravel/offroad rumble (inspired by worldhood/src/road-surface.js):
 * - Body gets crisp 8–12 Hz bump train (24 Hz critically damped low-pass) so the Fiat Punto feels alive on setts.
 * - Camera receives ONLY gentle low-frequency lurch sway (<5 Hz low-pass) — zero eye strain!
 */
export class RoadRumble {
  private seed: number;
  private intensity = 0;
  private phase = 0;
  private bob = 0; private bobVel = 0;
  private roll = 0; private rollVel = 0;
  private pitch = 0; private pitchVel = 0;
  private cameraBob = 0; private cameraBobVel = 0;
  private cameraRoll = 0; private cameraRollVel = 0;

  constructor(seed = 17) {
    this.seed = seed;
  }

  private lowpass(
    cur: number,
    vel: number,
    target: number,
    dt: number,
    hz: number,
  ): [number, number] {
    const w = 2 * Math.PI * hz;
    const steps = Math.max(1, Math.ceil(dt / (1 / 240)));
    const h = dt / steps;
    let y = cur;
    let v = vel;
    for (let i = 0; i < steps; i++) {
      v += (w * w * (target - y) - 2 * w * v) * h;
      y += v * h;
    }
    if (target === 0 && Math.abs(y) < 1e-5 && Math.abs(v) < 1e-3) {
      return [0, 0];
    }
    return [y, v];
  }

  public update(surface: DriveSurfaceKind, speedMs: number, rawDt: number): RumbleOutput {
    const dt = clamp(Number.isFinite(rawDt) ? rawDt : 0, 0, 0.1);
    const targetRough = SURFACE_ROUGHNESS[surface] ?? 0;
    this.intensity += (targetRough - this.intensity) * (1 - Math.exp(-dt * 9));
    if (this.intensity < 1e-4 && targetRough === 0) this.intensity = 0;

    const kmh = Math.abs(speedMs) * 3.6;
    const amp = Math.min(0.042, kmh < 18 ? 0.02 * (kmh / 18) : 0.02 + (kmh - 18) * (0.022 / 35));
    const freq = 8 + 4 * clamp(kmh / 50, 0, 1);

    if (this.intensity > 0 && amp > 0) this.phase += 2 * Math.PI * freq * dt;

    const I = this.intensity * amp;
    const p = this.phase;
    const s = this.seed;
    const lurch = envelope(p * 0.37, s + 1) * Math.sin(p * 0.37 + 1.3);
    const sway = envelope(p * 0.21, s + 4) * Math.sin(p * 0.21 + 0.4);
    const tilt = this.intensity * ((0.3 * Math.PI) / 180) * clamp(amp / 0.032, 0, 1);

    [this.bob, this.bobVel] = this.lowpass(
      this.bob, this.bobVel,
      I * (0.8 * envelope(p, s) * Math.sin(p) + 0.25 * lurch),
      dt, 24,
    );
    [this.roll, this.rollVel] = this.lowpass(
      this.roll, this.rollVel,
      tilt * envelope(p * 0.53, s + 2, 0.4) * Math.sin(p * 0.53 + 0.7),
      dt, 24,
    );
    [this.pitch, this.pitchVel] = this.lowpass(
      this.pitch, this.pitchVel,
      tilt * envelope(p * 0.71, s + 3, 0.4) * Math.sin(p * 0.71 + 2.1),
      dt, 24,
    );
    [this.cameraBob, this.cameraBobVel] = this.lowpass(
      this.cameraBob, this.cameraBobVel,
      I * 0.38 * (0.7 * lurch + 0.5 * sway),
      dt, 5,
    );
    [this.cameraRoll, this.cameraRollVel] = this.lowpass(
      this.cameraRoll, this.cameraRollVel,
      tilt * 0.28 * envelope(p * 0.29, s + 5, 0.4) * Math.sin(p * 0.29 + 2.6),
      dt, 5,
    );

    return {
      bob: this.bob,
      roll: this.roll,
      pitch: this.pitch,
      cameraBob: this.cameraBob,
      cameraRoll: this.cameraRoll,
      intensity: this.intensity * clamp(kmh / 18, 0, 1),
    };
  }
}
