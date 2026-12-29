import * as THREE from 'three';
import type { GraphicsPreset } from '../config';
import {
  WEATHER_LABELS,
  WEATHER_LOOK_ORDER,
  WEATHER_UNIFORMS,
  type WeatherLookId,
} from './WeatherUniforms';

interface WeatherLookConfig {
  label: string;
  zenith: THREE.Color;
  mid: THREE.Color;
  horizon: THREE.Color;
  ground: THREE.Color;
  sunGlow: THREE.Color;
  cloudLit: THREE.Color;
  cloudShade: THREE.Color;
  coverage: number;
  sunDisc: number;
  cirrus: number;
  sunOffset: THREE.Vector3;
  sunColor: THREE.Color;
  sunIntensity: number;
  hemiSky: THREE.Color;
  hemiGround: THREE.Color;
  hemiIntensity: number;
  fogColor: THREE.Color;
  fogMultiplier: number;
  exposure: number;
  starIntensity: number;
  wetness: number;
  rain: number;
  night: number;
}

const WEATHER_PRESETS: Record<WeatherLookId, WeatherLookConfig> = {
  midday: {
    label: 'Midday',
    zenith: new THREE.Color('#2b64bd'),
    mid: new THREE.Color('#6d9dd6'),
    horizon: new THREE.Color('#c2d4e2'),
    ground: new THREE.Color('#5a6354'),
    sunGlow: new THREE.Color('#fff1d6'),
    cloudLit: new THREE.Color('#fbfbf8'),
    cloudShade: new THREE.Color('#a4b2c4'),
    coverage: 0.5,
    sunDisc: 1.0,
    cirrus: 0.34,
    sunOffset: new THREE.Vector3(-140, 210, 145),
    sunColor: new THREE.Color('#fff4e0'),
    sunIntensity: 2.35,
    hemiSky: new THREE.Color('#dce8f6'),
    hemiGround: new THREE.Color('#687062'),
    hemiIntensity: 1.05,
    fogColor: new THREE.Color('#c2d4e2'),
    fogMultiplier: 0.85,
    exposure: 1.0,
    starIntensity: 0.0,
    wetness: 0.0,
    rain: 0.0,
    night: 0.0,
  },
  golden: {
    label: 'Golden Evening',
    zenith: new THREE.Color('#426aa8'),
    mid: new THREE.Color('#95a8c8'),
    horizon: new THREE.Color('#edc4a0'),
    ground: new THREE.Color('#4a3836'),
    sunGlow: new THREE.Color('#ffd494'),
    cloudLit: new THREE.Color('#ffe0be'),
    cloudShade: new THREE.Color('#948498'),
    coverage: 0.54,
    sunDisc: 1.0,
    cirrus: 0.38,
    sunOffset: new THREE.Vector3(-195, 58, -195),
    sunColor: new THREE.Color('#ffaf60'),
    sunIntensity: 2.3,
    hemiSky: new THREE.Color('#c9b8c8'),
    hemiGround: new THREE.Color('#5f5048'),
    hemiIntensity: 0.92,
    fogColor: new THREE.Color('#e6ba98'),
    fogMultiplier: 0.98,
    exposure: 1.04,
    starIntensity: 0.12,
    wetness: 0.0,
    rain: 0.0,
    night: 0.18,
  },
  overcast: {
    label: 'Overcast',
    zenith: new THREE.Color('#86909a'),
    mid: new THREE.Color('#a6afb7'),
    horizon: new THREE.Color('#c4cacf'),
    ground: new THREE.Color('#525754'),
    sunGlow: new THREE.Color('#d8dde1'),
    cloudLit: new THREE.Color('#d5dade'),
    cloudShade: new THREE.Color('#879097'),
    coverage: 0.06,
    sunDisc: 0.0,
    cirrus: 0.0,
    sunOffset: new THREE.Vector3(-110, 220, 110),
    sunColor: new THREE.Color('#e5eaef'),
    sunIntensity: 0.72,
    hemiSky: new THREE.Color('#cbd3da'),
    hemiGround: new THREE.Color('#666b66'),
    hemiIntensity: 1.18,
    fogColor: new THREE.Color('#c4cacf'),
    fogMultiplier: 1.08,
    exposure: 1.02,
    starIntensity: 0.0,
    wetness: 0.0,
    rain: 0.0,
    night: 0.0,
  },
  rain: {
    label: 'Rain',
    zenith: new THREE.Color('#5d6770'),
    mid: new THREE.Color('#7f8992'),
    horizon: new THREE.Color('#9ea7ae'),
    ground: new THREE.Color('#424746'),
    sunGlow: new THREE.Color('#b6bcc2'),
    cloudLit: new THREE.Color('#b4bcc2'),
    cloudShade: new THREE.Color('#646d75'),
    coverage: 0.02,
    sunDisc: 0.0,
    cirrus: 0.0,
    sunOffset: new THREE.Vector3(-110, 220, 110),
    sunColor: new THREE.Color('#d6dde4'),
    sunIntensity: 0.48,
    hemiSky: new THREE.Color('#aeb7c0'),
    hemiGround: new THREE.Color('#525756'),
    hemiIntensity: 1.05,
    fogColor: new THREE.Color('#9ea7ae'),
    fogMultiplier: 1.65,
    exposure: 0.96,
    starIntensity: 0.0,
    wetness: 1.0,
    rain: 1.0,
    night: 0.25,
  },
  night: {
    label: 'Night',
    zenith: new THREE.Color('#070d1c'),
    mid: new THREE.Color('#13213c'),
    horizon: new THREE.Color('#27314a'),
    ground: new THREE.Color('#0a0f1c'),
    sunGlow: new THREE.Color('#667394'),
    cloudLit: new THREE.Color('#3b4560'),
    cloudShade: new THREE.Color('#101624'),
    coverage: 0.48,
    sunDisc: 0.16,
    cirrus: 0.18,
    sunOffset: new THREE.Vector3(110, 175, -110),
    sunColor: new THREE.Color('#92aee0'),
    sunIntensity: 0.56,
    hemiSky: new THREE.Color('#465a86'),
    hemiGround: new THREE.Color('#2c2826'),
    hemiIntensity: 0.88,
    fogColor: new THREE.Color('#1e2840'),
    fogMultiplier: 1.18,
    exposure: 1.15,
    starIntensity: 1.0,
    wetness: 0.28,
    rain: 0.0,
    night: 1.0,
  },
};

function cloneLook(src: WeatherLookConfig): WeatherLookConfig {
  return {
    ...src,
    zenith: src.zenith.clone(),
    mid: src.mid.clone(),
    horizon: src.horizon.clone(),
    ground: src.ground.clone(),
    sunGlow: src.sunGlow.clone(),
    cloudLit: src.cloudLit.clone(),
    cloudShade: src.cloudShade.clone(),
    sunOffset: src.sunOffset.clone(),
    sunColor: src.sunColor.clone(),
    hemiSky: src.hemiSky.clone(),
    hemiGround: src.hemiGround.clone(),
    fogColor: src.fogColor.clone(),
  };
}

const RAIN_COUNT = 2600;
const RAIN_BOX = new THREE.Vector3(44, 26, 44);

export interface SkyLiveState {
  zenith: THREE.Color;
  mid: THREE.Color;
  horizon: THREE.Color;
  sunGlow: THREE.Color;
  sunDir: THREE.Vector3;
}

export class Atmosphere {
  public readonly skyDome: THREE.Mesh;
  public readonly rainLines: THREE.LineSegments;
  public readonly sunLight: THREE.DirectionalLight;
  public readonly hemiLight: THREE.HemisphereLight;
  public readonly fog: THREE.FogExp2;

  private weatherId: WeatherLookId = 'midday';
  private current: WeatherLookConfig;
  private target: WeatherLookConfig;
  private baseFogDensity: number;
  private scene: THREE.Scene;
  private renderer: THREE.WebGLRenderer;
  private pmrem: THREE.PMREMGenerator;
  private envRenderTarget: THREE.WebGLRenderTarget | null = null;
  private shadowFrustumSize = 90;
  private sunDir = new THREE.Vector3(-0.5, 0.72, 0.48).normalize();
  private underwaterActive = false;
  private underwaterFogColor = new THREE.Color(0x0d3b46);
  private transitioning = false;
  private lastEnvBakeSec = -10;
  private rainMat: THREE.ShaderMaterial;
  private domeMat: THREE.ShaderMaterial;

  constructor(scene: THREE.Scene, renderer: THREE.WebGLRenderer, preset: GraphicsPreset) {
    this.scene = scene;
    this.renderer = renderer;
    this.baseFogDensity = preset.fogDensity;
    this.pmrem = new THREE.PMREMGenerator(renderer);
    this.pmrem.compileEquirectangularShader();

    this.current = cloneLook(WEATHER_PRESETS.midday);
    this.target = cloneLook(WEATHER_PRESETS.midday);

    // WorldHood-inspired procedural 3-stop sky dome + 5-octave sunlit FBM cumulus clouds + stars
    this.domeMat = new THREE.ShaderMaterial({
      name: 'WorldHoodPlusSky',
      side: THREE.BackSide,
      depthWrite: false,
      fog: false,
      uniforms: {
        uZenith: { value: this.current.zenith.clone() },
        uMid: { value: this.current.mid.clone() },
        uHorizon: { value: this.current.horizon.clone() },
        uGround: { value: this.current.ground.clone() },
        uSunGlow: { value: this.current.sunGlow.clone() },
        uCloudLit: { value: this.current.cloudLit.clone() },
        uCloudShade: { value: this.current.cloudShade.clone() },
        uSunDir: { value: this.sunDir.clone() },
        uTime: { value: 0 },
        uDrift: { value: new THREE.Vector2() },
        uCoverage: { value: this.current.coverage },
        uSunDisc: { value: this.current.sunDisc },
        uCirrus: { value: this.current.cirrus },
        uStarIntensity: { value: this.current.starIntensity },
      },
      vertexShader: /* glsl */ `
        varying vec3 vDir;
        void main() {
          vDir = position;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        uniform vec3 uZenith, uMid, uHorizon, uGround, uSunGlow, uCloudLit, uCloudShade, uSunDir;
        uniform float uTime, uCoverage, uSunDisc, uCirrus, uStarIntensity;
        uniform vec2 uDrift;
        varying vec3 vDir;

        float hash(vec2 p) {
          p = fract(p * vec2(123.34, 456.21));
          p += dot(p, p + 45.32);
          return fract(p.x * p.y);
        }
        float hash3(vec3 p) {
          p = fract(p * 0.3183099 + 0.1);
          p *= 17.0;
          return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
        }
        float noise(vec2 p) {
          vec2 i = floor(p), f = fract(p);
          vec2 u = f * f * (3.0 - 2.0 * f);
          return mix(
            mix(hash(i), hash(i + vec2(1.0, 0.0)), u.x),
            mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), u.x),
            u.y
          );
        }
        const mat2 ROT = mat2(1.6, 1.2, -1.2, 1.6);
        float fbm5(vec2 p) {
          float a = 0.5, s = 0.0;
          for (int i = 0; i < 5; i++) { s += a * noise(p); p = ROT * p + vec2(3.1, 1.7); a *= 0.5; }
          return s;
        }
        float fbm3(vec2 p) {
          float a = 0.5, s = 0.0;
          for (int i = 0; i < 3; i++) { s += a * noise(p); p = ROT * p + vec2(3.1, 1.7); a *= 0.5; }
          return s;
        }

        void main() {
          vec3 dir = normalize(vDir);
          float h = clamp(dir.y, 0.0, 1.0);
          float toMid = smoothstep(0.0, 0.22, h);
          float toZenith = smoothstep(0.12, 0.9, h);
          vec3 col = dir.y >= 0.0
            ? uHorizon * (1.0 - toMid) + uMid * (toMid * (1.0 - toZenith)) + uZenith * (toMid * toZenith)
            : mix(uHorizon, uGround, pow(clamp(-dir.y, 0.0, 1.0), 0.45));

          vec3 sunD = normalize(uSunDir);
          float mu = max(dot(dir, sunD), 0.0);
          // Forward-scattering haze + soft corona + disc
          col = mix(col, uSunGlow, pow(mu, 4.0) * pow(1.0 - h, 5.0) * 0.28 * smoothstep(-0.08, 0.05, dir.y));
          col += (uSunGlow * (pow(mu, 22.0) * 0.16 + pow(mu, 240.0) * 0.42) + vec3(smoothstep(0.99945, 0.99982, mu))) * uSunDisc * smoothstep(-0.05, 0.03, dir.y);

          // Twinkling circular stars at night (before clouds so clouds occlude stars naturally!)
          float cloudMask = 0.0;
          if (uStarIntensity > 0.01 && dir.y > 0.05) {
            vec3 cellP = dir * 210.0;
            vec3 cell = floor(cellP);
            vec3 f = fract(cellP) - 0.5;
            float n = hash3(cell);
            float twinkle = 0.72 + 0.28 * sin(uTime * 1.8 + n * 40.0);
            float radial = 1.0 - smoothstep(0.06, 0.24, length(f));
            float star = step(0.9964, n) * radial * (0.45 + 0.55 * fract(n * 41.3)) * twinkle;
            col += vec3(0.86, 0.93, 1.0) * star * uStarIntensity * smoothstep(0.05, 0.28, dir.y);
          }

          // Animated sunlit 5-octave cumulus + subtle cirrus streaks
          if (dir.y > 0.0) {
            vec2 p = dir.xz / (dir.y + 0.1);
            vec2 cu = p * 1.25 + uDrift + vec2(uTime * 0.008, uTime * 0.0028);
            float n = fbm5(cu);
            float d = smoothstep(uCoverage, uCoverage + 0.12, n + 0.07 * noise(cu * 9.0));
            vec2 toSun = normalize(sunD.xz + vec2(1e-4, 0.0)) * 0.09;
            float n2 = fbm3(cu + toSun);
            float lit = clamp(0.62 + (n - n2) * 4.0, 0.0, 1.0);
            vec3 cloud = mix(uCloudShade, uCloudLit, lit * mix(0.8, 1.0, mu));
            cloud = mix(cloud, uCloudShade, smoothstep(0.62, 0.9, n) * 0.4);
            cloud += uSunGlow * pow(mu, 10.0) * (1.0 - d) * 0.42;

            vec2 ci = vec2(p.x * 0.18 + p.y * 0.05, p.y * 0.7 - p.x * 0.2) + uDrift * 0.55 + vec2(uTime * 0.006, 0.0);
            float c = smoothstep(0.52, 0.86, fbm3(ci * vec2(1.0, 3.4))) * uCirrus;
            float fade = smoothstep(0.015, 0.28, dir.y);
            vec3 haze = mix(uHorizon, col, 0.35);
            cloud = mix(haze, cloud, smoothstep(0.02, 0.35, h));
            col = mix(col, mix(col, uCloudLit, 0.8), c * fade * (1.0 - d));
            cloudMask = d * fade * 0.92;
            col = mix(col, cloud, cloudMask);
          }

          col += (hash(gl_FragCoord.xy) - 0.5) / 255.0;
          gl_FragColor = vec4(col, 1.0);
        }
      `,
    });

    this.skyDome = new THREE.Mesh(new THREE.SphereGeometry(2200, 32, 20), this.domeMat);
    this.skyDome.frustumCulled = false;
    this.skyDome.renderOrder = -1000;
    scene.add(this.skyDome);

    // 1-draw-call GPU Rain Streaks wrapping continuously around the active camera
    this.rainMat = new THREE.ShaderMaterial({
      name: 'WorldHoodRain',
      transparent: true,
      depthWrite: false,
      fog: false,
      uniforms: {
        uTime: { value: 0 },
        uRain: WEATHER_UNIFORMS.rain,
        uBox: { value: RAIN_BOX.clone() },
        uColor: { value: new THREE.Color('#c2ccd6') },
      },
      vertexShader: /* glsl */ `
        attribute vec3 aSeed;
        uniform float uTime;
        uniform vec3 uBox;
        varying float vAlpha;
        void main() {
          vec3 origin = cameraPosition - uBox * 0.5;
          vec3 p = aSeed * uBox;
          p.y -= uTime * (10.0 + 4.8 * aSeed.x);
          p.x += uTime * 1.4;
          p = origin + mod(p - origin, uBox);
          float len = 0.55 + 0.55 * aSeed.y;
          vec3 q = p + vec3(-0.12 * len, len, 0.0) * position.x;
          float d = distance(p, cameraPosition);
          vAlpha = smoothstep(0.7, 2.5, d) * (1.0 - smoothstep(uBox.x * 0.3, uBox.x * 0.5, d)) * mix(0.18, 0.44, aSeed.z);
          gl_Position = projectionMatrix * viewMatrix * vec4(q, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        uniform float uRain;
        uniform vec3 uColor;
        varying float vAlpha;
        void main() {
          gl_FragColor = vec4(uColor, vAlpha * uRain);
        }
      `,
    });
    this.rainLines = this.createRainMesh(this.rainMat);
    scene.add(this.rainLines);

    // Texel-snapped directional sunlight with tight shadow frustum (±90m)
    this.sunLight = new THREE.DirectionalLight(0xfff4e0, 2.35);
    this.sunLight.castShadow = preset.shadows;
    this.sunLight.shadow.mapSize.set(preset.shadowMapSize, preset.shadowMapSize);
    this.sunLight.shadow.camera.near = 10;
    this.sunLight.shadow.camera.far = 420;
    const half = this.shadowFrustumSize;
    this.sunLight.shadow.camera.left = -half;
    this.sunLight.shadow.camera.right = half;
    this.sunLight.shadow.camera.top = half;
    this.sunLight.shadow.camera.bottom = -half;
    this.sunLight.shadow.bias = -0.0004;
    this.sunLight.shadow.normalBias = 0.035;
    scene.add(this.sunLight);
    scene.add(this.sunLight.target);

    this.hemiLight = new THREE.HemisphereLight(0xdce8f6, 0x687062, 1.05);
    scene.add(this.hemiLight);

    this.fog = new THREE.FogExp2(0xc2d4e2, preset.fogDensity);
    scene.fog = this.fog;

    this.setWeather('midday', true);
  }

  private createRainMesh(material: THREE.ShaderMaterial): THREE.LineSegments {
    const geom = new THREE.BufferGeometry();
    const pos = new Float32Array(RAIN_COUNT * 2 * 3);
    const seed = new Float32Array(RAIN_COUNT * 2 * 3);
    let s = 12345;
    const rnd = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
    for (let i = 0; i < RAIN_COUNT; i++) {
      const a = rnd(), b = rnd(), c = rnd();
      for (let k = 0; k < 2; k++) {
        const j = (i * 2 + k) * 3;
        pos[j] = k;
        seed[j] = a;
        seed[j + 1] = b;
        seed[j + 2] = c;
      }
    }
    geom.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geom.setAttribute('aSeed', new THREE.BufferAttribute(seed, 3));
    geom.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e6);
    const lines = new THREE.LineSegments(geom, material);
    lines.name = 'rain';
    lines.frustumCulled = false;
    lines.renderOrder = 50;
    lines.visible = false;
    lines.raycast = () => {};
    return lines;
  }

  public get currentWeather(): WeatherLookId {
    return this.weatherId;
  }

  public get currentWeatherLabel(): string {
    return WEATHER_LABELS[this.weatherId];
  }

  public get isDark(): boolean {
    return this.weatherId === 'night' || this.weatherId === 'golden';
  }

  public get wetness(): number {
    return WEATHER_UNIFORMS.wetness.value;
  }

  public get rain(): number {
    return WEATHER_UNIFORMS.rain.value;
  }

  public getSkyUniforms(): SkyLiveState {
    return {
      zenith: this.current.zenith,
      mid: this.current.mid,
      horizon: this.current.horizon,
      sunGlow: this.current.sunGlow,
      sunDir: this.sunDir,
    };
  }

  public setWeather(id: WeatherLookId, instant = false): void {
    this.weatherId = id;
    this.target = cloneLook(WEATHER_PRESETS[id]);
    this.transitioning = !instant;
    if (instant) {
      this.current = cloneLook(this.target);
      this.applyCurrent();
      this.bakeEnvironment();
    }
  }

  public cycleWeather(): WeatherLookId {
    const idx = (WEATHER_LOOK_ORDER.indexOf(this.weatherId) + 1) % WEATHER_LOOK_ORDER.length;
    const next = WEATHER_LOOK_ORDER[idx];
    this.setWeather(next, false);
    return next;
  }

  public setUnderwater(active: boolean): void {
    if (active === this.underwaterActive) return;
    this.underwaterActive = active;
    if (active) {
      this.fog.color.copy(this.underwaterFogColor);
      this.fog.density = 0.085;
      this.scene.background = this.underwaterFogColor.clone();
    } else {
      this.applyCurrent();
    }
  }

  public applyGraphicsPreset(preset: GraphicsPreset): void {
    this.baseFogDensity = preset.fogDensity;
    if (!this.underwaterActive) {
      this.fog.density = this.baseFogDensity * this.current.fogMultiplier;
    }
    this.sunLight.castShadow = preset.shadows;
    if (this.sunLight.shadow.mapSize.x !== preset.shadowMapSize) {
      this.sunLight.shadow.map?.dispose();
      this.sunLight.shadow.map = null;
      this.sunLight.shadow.mapSize.set(preset.shadowMapSize, preset.shadowMapSize);
    }
  }

  private blendLook(k: number): boolean {
    const c = this.current;
    const t = this.target;
    c.zenith.lerp(t.zenith, k);
    c.mid.lerp(t.mid, k);
    c.horizon.lerp(t.horizon, k);
    c.ground.lerp(t.ground, k);
    c.sunGlow.lerp(t.sunGlow, k);
    c.cloudLit.lerp(t.cloudLit, k);
    c.cloudShade.lerp(t.cloudShade, k);
    c.sunOffset.lerp(t.sunOffset, k);
    c.sunColor.lerp(t.sunColor, k);
    c.hemiSky.lerp(t.hemiSky, k);
    c.hemiGround.lerp(t.hemiGround, k);
    c.fogColor.lerp(t.fogColor, k);

    const lf = (a: number, b: number) => a + (b - a) * k;
    c.coverage = lf(c.coverage, t.coverage);
    c.sunDisc = lf(c.sunDisc, t.sunDisc);
    c.cirrus = lf(c.cirrus, t.cirrus);
    c.sunIntensity = lf(c.sunIntensity, t.sunIntensity);
    c.hemiIntensity = lf(c.hemiIntensity, t.hemiIntensity);
    c.fogMultiplier = lf(c.fogMultiplier, t.fogMultiplier);
    c.exposure = lf(c.exposure, t.exposure);
    c.starIntensity = lf(c.starIntensity, t.starIntensity);
    c.wetness = lf(c.wetness, t.wetness);
    const rainK = t.rain < c.rain ? Math.min(1, k * 3.6) : k;
    c.rain = c.rain + (t.rain - c.rain) * rainK;
    c.night = lf(c.night, t.night);

    const diff =
      Math.abs(c.wetness - t.wetness) +
      Math.abs(c.rain - t.rain) +
      Math.abs(c.night - t.night) +
      Math.abs(c.sunIntensity - t.sunIntensity) +
      Math.abs(c.coverage - t.coverage) +
      Math.abs(c.fogColor.r - t.fogColor.r) +
      Math.abs(c.horizon.b - t.horizon.b);
    return diff < 0.015;
  }

  private applyCurrent(): void {
    const c = this.current;
    this.sunDir.copy(c.sunOffset).normalize();

    const u = this.domeMat.uniforms;
    u.uZenith.value.copy(c.zenith);
    u.uMid.value.copy(c.mid);
    u.uHorizon.value.copy(c.horizon);
    u.uGround.value.copy(c.ground);
    u.uSunGlow.value.copy(c.sunGlow);
    u.uCloudLit.value.copy(c.cloudLit);
    u.uCloudShade.value.copy(c.cloudShade);
    u.uSunDir.value.copy(this.sunDir);
    u.uCoverage.value = c.coverage;
    u.uSunDisc.value = c.sunDisc;
    u.uCirrus.value = c.cirrus;
    u.uStarIntensity.value = c.starIntensity;

    this.sunLight.color.copy(c.sunColor);
    this.sunLight.intensity = c.sunIntensity;
    this.hemiLight.color.copy(c.hemiSky);
    this.hemiLight.groundColor.copy(c.hemiGround);
    this.hemiLight.intensity = c.hemiIntensity;

    WEATHER_UNIFORMS.wetness.value = c.wetness;
    WEATHER_UNIFORMS.rain.value = c.rain;
    WEATHER_UNIFORMS.night.value = c.night;
    this.rainLines.visible = c.rain > 0.015 && !this.underwaterActive;

    if (!this.underwaterActive) {
      this.fog.color.copy(c.fogColor);
      this.fog.density = this.baseFogDensity * c.fogMultiplier;
      this.scene.background = c.horizon.clone();
    }
    this.renderer.toneMappingExposure = c.exposure;
  }

  private bakeEnvironment(): void {
    try {
      const envScene = new THREE.Scene();
      const envMat = new THREE.ShaderMaterial({
        side: THREE.BackSide,
        uniforms: {
          uZenith: { value: this.current.zenith.clone().multiplyScalar(0.88) },
          uHorizon: { value: this.current.horizon.clone().multiplyScalar(0.82) },
          uGround: { value: this.current.ground.clone().multiplyScalar(0.65) },
        },
        vertexShader: /* glsl */ `
          varying vec3 vD;
          void main() { vD = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }
        `,
        fragmentShader: /* glsl */ `
          uniform vec3 uZenith; uniform vec3 uHorizon; uniform vec3 uGround;
          varying vec3 vD;
          void main() {
            float h = vD.y;
            vec3 c = h >= 0.0
              ? mix(uHorizon, uZenith, pow(clamp(h, 0.0, 1.0), 0.58))
              : mix(uHorizon, uGround, pow(clamp(-h, 0.0, 1.0), 0.5));
            gl_FragColor = vec4(c, 1.0);
          }
        `,
      });
      const envSphere = new THREE.Mesh(new THREE.SphereGeometry(50, 24, 16), envMat);
      envScene.add(envSphere);

      const sunCard = new THREE.Mesh(
        new THREE.SphereGeometry(6, 10, 8),
        new THREE.MeshBasicMaterial({ color: this.current.sunGlow.clone() }),
      );
      sunCard.position.copy(this.sunDir).multiplyScalar(32);
      envScene.add(sunCard);

      const nextRT = this.pmrem.fromScene(envScene, 0.04);
      this.envRenderTarget?.dispose();
      this.envRenderTarget = nextRT;
      this.scene.environment = nextRT.texture;
      envSphere.geometry.dispose();
      envMat.dispose();
      sunCard.geometry.dispose();
      (sunCard.material as THREE.Material).dispose();
    } catch {
      // keep previous environment
    }
  }

  public update(dt: number, focusPos: THREE.Vector3, elapsedSec: number): void {
    this.skyDome.position.copy(focusPos);
    this.domeMat.uniforms.uTime.value = elapsedSec % 10000;
    this.domeMat.uniforms.uDrift.value.set(focusPos.x * 1.1e-4, focusPos.z * 1.1e-4);
    this.rainMat.uniforms.uTime.value = elapsedSec % 1000;

    if (this.transitioning) {
      const k = 1 - Math.exp(-dt / 0.65);
      const settled = this.blendLook(k);
      this.applyCurrent();
      if (settled || elapsedSec - this.lastEnvBakeSec >= 0.55) {
        this.bakeEnvironment();
        this.lastEnvBakeSec = elapsedSec;
      }
      if (settled) {
        this.transitioning = false;
      }
    }

    // Texel-snap shadow camera target in light-space to eliminate shadow shimmering!
    const mapSize = this.sunLight.shadow.mapSize.x || 2048;
    const texelSize = (this.shadowFrustumSize * 2) / mapSize;
    const snappedX = Math.round(focusPos.x / texelSize) * texelSize;
    const snappedZ = Math.round(focusPos.z / texelSize) * texelSize;
    const snappedY = Math.round(focusPos.y / texelSize) * texelSize;

    this.sunLight.target.position.set(snappedX, snappedY, snappedZ);
    this.sunLight.position.set(
      snappedX + this.current.sunOffset.x,
      snappedY + this.current.sunOffset.y,
      snappedZ + this.current.sunOffset.z,
    );
    this.sunLight.target.updateMatrixWorld();
  }

  public dispose(): void {
    this.envRenderTarget?.dispose();
    this.pmrem.dispose();
    this.skyDome.geometry.dispose();
    this.domeMat.dispose();
    this.rainLines.geometry.dispose();
    this.rainMat.dispose();
  }
}
