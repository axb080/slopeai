import * as THREE from 'three';
import { LICENSE_PLATE_TEXT, VEHICLE_STYLES, type VehicleStyle } from '../config';
import { CollisionSystem } from '../world/CollisionSystem';
import type { DynamicColliderSystem } from '../world/DynamicColliderSystem';
import type { WaterSystem } from '../world/WaterSystem';
import {
  buildFiatPuntoModel,
  createRomanianPlateTexture,
} from './FiatPuntoModel';
import { RoadRumble, type DriveSurfaceKind } from './RoadRumble';
import { VehicleDamage } from './VehicleDamage';

export interface VehicleCollisionEvent {
  kind: 'traffic' | 'police' | 'pedestrian' | 'wall' | 'prop' | 'parkedCar';
  id: string;
  impactSpeedMs: number;
  x: number;
  z: number;
}

export interface VehicleInput {
  throttle: number; // -1..1 (W = +1, S = -1)
  steer: number;    // -1..1 (A = -1, D = +1)
  handbrake: boolean;
  nitro: boolean;   // only boosts when arcadeBoost enabled in Settings
}

interface FXParticle {
  mesh: THREE.Mesh;
  vel: THREE.Vector3;
  age: number;
  life: number;
  expand: number;
  startOpacity: number;
  isSpark?: boolean;
}

interface SkidMark {
  mesh: THREE.Mesh;
  age: number;
}

// Authentic Fiat Punto FWD Powertrain Constants
const GRAVITY = 9.81;
const AIR_RHO = 1.225;
const CD_AREA = 0.31 * 2.15; // Cd = 0.31, A = 2.15 m²
const ROLL_RESIST_COEFF = 0.014;
const IDLE_RPM = 850;
const REDLINE_RPM = 6300;
const FINAL_DRIVE = 3.86;
const GEAR_RATIOS = [-3.55, 0, 3.91, 2.16, 1.48, 1.12, 0.9]; // index 0=R, 1=N, 2..6 = 1st..5th
const WHEEL_MU = 1.04;
const REST_LENGTH = 0.42;
const SUSP_FREQ = 1.6;
const SUSP_DAMP_RATIO = 0.62;
const GROUND_GRACE_SEC = 0.35;
const MAX_FX = 75;
const MAX_SKIDS = 100;

function puntoEngineTorqueNm(rpm: number): number {
  const r = Math.max(IDLE_RPM, Math.min(REDLINE_RPM, rpm));
  // Realistic 1.4/1.3MJT-inspired hatchback curve peaking ~158 Nm around 3400-4200 RPM
  const t = (r - 3800) / 2800;
  const base = 158 - t * t * 52;
  const lowBoost = r < 2200 ? 0.85 + ((r - IDLE_RPM) / (2200 - IDLE_RPM)) * 0.15 : 1.0;
  const highDrop = r > 5700 ? Math.max(0.42, 1 - ((r - 5700) / 800) * 0.55) : 1.0;
  return Math.max(70, base * lowBoost * highDrop);
}

export class VehicleController {
  public readonly group = new THREE.Group();
  public readonly effectsGroup = new THREE.Group();
  public readonly position = new THREE.Vector3();
  public readonly velocity = new THREE.Vector3();

  public yaw = 0;
  public pitch = 0;
  public roll = 0;
  public nitro = 1.0;
  public isDrifting = false;
  public isUsingNitro = false;
  public lastValidY = 0;
  public styleIndex = 0;
  public lightsOn = false;
  public autoRecoverTimer = 0;

  // Settings hooks
  public manualShifting = false;
  public arcadeBoost = false;

  // Realistic Powertrain & Physics Telemetry
  public engineRpm = IDLE_RPM;
  public gearIndex = 3; // 0=R, 1=N, 2=1st, 3=2nd, ...
  public slopePitchDeg = 0;
  public wheelContacts = 4;
  public lastImpactSpeed = 0;
  public onBridge = false;

  // WorldHood+ Real-time Damage & Dual-Filtered Cobblestone/Gravel Rumble
  public readonly damage = new VehicleDamage();
  public readonly rumble = new RoadRumble(17);
  public lastCameraRumble = { bob: 0, roll: 0 };
  public lastRumbleIntensity = 0;
  public pendingCameraShake = 0;
  public onCollisionEvent?: (ev: VehicleCollisionEvent) => void;
  private steamTimer = 0;

  // Water-sinking state
  public inWater = false;
  public engineStalled = false;
  public isSubmerged = false;
  public floodLevel = 0;
  public waterSurfaceY = -999;

  private chassisGroup = new THREE.Group();
  private wheelMeshes: THREE.Group[] = [];
  private wheelPivots: THREE.Group[] = [];
  private headlightSpots: THREE.SpotLight[] = [];
  private headlightBulbs: THREE.MeshStandardMaterial[] = [];
  private tailLightMats: THREE.MeshStandardMaterial[] = [];
  private reverseLightMats: THREE.MeshStandardMaterial[] = [];
  private exhaustFlame: THREE.Mesh | null = null;
  private activeRigDispose: (() => void) | null = null;
  private plateTexture: THREE.CanvasTexture;

  private yawRate = 0;
  private wheelSpin = 0;
  private steerAngle = 0;
  private steerInputSmoothed = 0;
  private shiftTimer = 0;
  private wheelHeights = [0, 0, 0, 0];
  private wheelCompression = [0.1, 0.1, 0.1, 0.1];
  private prevCompression = [0.1, 0.1, 0.1, 0.1];
  private smoothedChassisY = 0;
  private verticalVel = 0;
  private groundMissTimer = 0;
  private groundNormal = new THREE.Vector3(0, 1, 0);
  private hasDriver = false;
  private wasInWater = false;
  private splashTimer = 0;
  private longAccelSmoothed = 0;
  private latAccelSmoothed = 0;
  private lastForwardSpeed = 0;

  private fxPool: FXParticle[] = [];
  private fxGeo = new THREE.SphereGeometry(0.28, 12, 10);
  private foamRings: Array<{ mesh: THREE.Mesh; age: number }> = [];
  private foamGeo = new THREE.RingGeometry(0.8, 1.15, 24).rotateX(-Math.PI / 2);
  private skidPool: SkidMark[] = [];
  private skidGeo = new THREE.PlaneGeometry(0.26, 0.72);
  private skidMat = new THREE.MeshBasicMaterial({
    color: 0x111216,
    transparent: true,
    opacity: 0.48,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -6,
    polygonOffsetUnits: -6,
  });
  private smokeTimer = 0;
  private skidTimer = 0;

  private tempForward = new THREE.Vector3();
  private tempRight = new THREE.Vector3();
  private tempLocalUp = new THREE.Vector3(0, 1, 0);
  private tempWheelMount = new THREE.Vector3();
  private tempProbePos = new THREE.Vector3();
  private tempQuat = new THREE.Quaternion();
  private tempEuler = new THREE.Euler(0, 0, 0, 'YXZ');

  constructor(styleIndex = 0) {
    this.styleIndex = styleIndex % VEHICLE_STYLES.length;
    this.skidGeo.rotateX(-Math.PI / 2);
    this.plateTexture = createRomanianPlateTexture(LICENSE_PLATE_TEXT);
    this.group.add(this.chassisGroup);
    this.rebuildModel(this.style);
  }

  public get style(): VehicleStyle {
    return VEHICLE_STYLES[this.styleIndex];
  }

  public get speedMs(): number {
    this.tempForward.set(-Math.sin(this.yaw), 0, -Math.cos(this.yaw));
    return this.velocity.dot(this.tempForward);
  }

  public get speedKmh(): number {
    return Math.hypot(this.velocity.x, this.velocity.z) * 3.6;
  }

  public get gear(): string {
    if (this.engineStalled) return 'X';
    if (this.gearIndex === 0) return 'R';
    if (this.gearIndex === 1) return 'N';
    return String(this.gearIndex - 1);
  }

  public get rpmNormalized(): number {
    if (this.engineStalled) return 0;
    return Math.max(0, Math.min(1, (this.engineRpm - IDLE_RPM) / (REDLINE_RPM - IDLE_RPM)));
  }

  public get steerAngleRad(): number {
    return this.steerAngle;
  }

  public get isBrakingNow(): boolean {
    return (this.tailLightMats[0]?.emissiveIntensity ?? 0) > 2.5;
  }

  public shiftUp(): void {
    if (!this.manualShifting) return;
    if (this.gearIndex < GEAR_RATIOS.length - 1) {
      this.gearIndex++;
      this.shiftTimer = 0.16;
    }
  }

  public shiftDown(): void {
    if (!this.manualShifting) return;
    if (this.gearIndex > 0) {
      this.gearIndex--;
      this.shiftTimer = 0.16;
    }
  }

  public setDriverPresent(present: boolean): void {
    this.hasDriver = present;
    if (!present) {
      this.isDrifting = false;
      this.isUsingNitro = false;
      if (this.exhaustFlame) this.exhaustFlame.visible = false;
    }
  }

  public setLightsOn(on: boolean): void {
    this.lightsOn = on;
    for (const spot of this.headlightSpots) spot.visible = on && !this.engineStalled;
    for (const mat of this.headlightBulbs) mat.emissiveIntensity = on && !this.engineStalled ? 2.4 : 0.22;
  }

  public toggleLights(): boolean {
    this.setLightsOn(!this.lightsOn);
    return this.lightsOn;
  }

  public cycleStyle(): VehicleStyle {
    this.styleIndex = (this.styleIndex + 1) % VEHICLE_STYLES.length;
    this.rebuildModel(this.style);
    return this.style;
  }

  public placeAt(x: number, y: number, z: number, yaw = 0): void {
    this.position.set(x, y, z);
    this.velocity.set(0, 0, 0);
    this.yaw = yaw;
    this.yawRate = 0;
    this.pitch = 0;
    this.roll = 0;
    this.verticalVel = 0;
    this.smoothedChassisY = y;
    this.lastValidY = y;
    this.wheelHeights = [y, y, y, y];
    this.wheelCompression = [0.08, 0.08, 0.08, 0.08];
    this.prevCompression = [0.08, 0.08, 0.08, 0.08];
    this.groundNormal.set(0, 1, 0);
    this.groundMissTimer = 0;
    this.gearIndex = 2;
    this.engineRpm = IDLE_RPM;
    this.shiftTimer = 0;
    this.steerInputSmoothed = 0;
    this.steerAngle = 0;
    this.longAccelSmoothed = 0;
    this.latAccelSmoothed = 0;
    this.lastForwardSpeed = 0;
    this.isDrifting = false;
    this.isUsingNitro = false;
    this.inWater = false;
    this.wasInWater = false;
    this.engineStalled = false;
    this.isSubmerged = false;
    this.floodLevel = 0;
    this.autoRecoverTimer = 0;
    this.damage.reset();
    this.lastCameraRumble = { bob: 0, roll: 0 };
    this.lastRumbleIntensity = 0;
    this.pendingCameraShake = 0;
    this.setLightsOn(this.lightsOn);
    this.syncTransform();
  }

  public resetUpright(collision: CollisionSystem, dryRoad?: { x: number; y: number; z: number; yaw: number } | null): void {
    const tx = dryRoad ? dryRoad.x : this.position.x;
    const tz = dryRoad ? dryRoad.z : this.position.z;
    const yaw = dryRoad ? dryRoad.yaw : this.yaw;
    const rescue = collision.raycastGround(tx, Math.max(this.position.y, 0) + 120, tz, 260, true);
    const y = rescue ? rescue.point.y + 0.14 : this.lastValidY + 0.3;
    this.placeAt(tx, y, tz, yaw);
  }

  public shiftOrigin(delta: THREE.Vector3): void {
    this.position.sub(delta);
    for (const p of this.fxPool) p.mesh.position.sub(delta);
    for (const r of this.foamRings) r.mesh.position.sub(delta);
    for (const s of this.skidPool) s.mesh.position.sub(delta);
    this.syncTransform();
  }

  public update(
    dt: number,
    input: VehicleInput,
    collision: CollisionSystem,
    dynamicColliders?: DynamicColliderSystem,
    water?: WaterSystem,
    onWaterSplash?: (intensity: number) => void,
    onImpact?: (intensity: number) => void,
    surfaceKind: DriveSurfaceKind = 'asphalt',
  ): void {
    const cfg = this.style;
    const mass = cfg.massKg || 1130;

    // 1. Water volume check (with elevated bridge dry-deck exemption!)
    const wInfo = water
      ? water.getWaterInfoAt(this.position.x, this.position.y, this.position.z)
      : { inWater: false, waterY: -999, depth: 0, seabedY: -999, distFromShore: 0 };
    this.inWater = wInfo.inWater;
    this.waterSurfaceY = wInfo.waterY;
    this.onBridge = !this.inWater && wInfo.waterY > -500 && this.position.y > wInfo.waterY + 1.5;

    if (this.inWater && !this.wasInWater) {
      const impact = Math.min(1, this.speedKmh / 65);
      onWaterSplash?.(Math.max(0.45, impact));
      this.spawnSplashBurst(this.position.x, wInfo.waterY + 0.15, this.position.z, 14);
      this.spawnFoamRing(this.position.x, wInfo.waterY + 0.2, this.position.z);
    }
    this.wasInWater = this.inWater;

    // Local forward & right vectors in horizontal frame
    this.tempForward.set(-Math.sin(this.yaw), 0, -Math.cos(this.yaw));
    this.tempRight.set(Math.cos(this.yaw), 0, -Math.sin(this.yaw));

    // Slope-projected tangent forward vector so gravity pulls genuinely uphill/downhill!
    const slopeFwd = this.tempForward
      .clone()
      .addScaledVector(this.groundNormal, -this.tempForward.dot(this.groundNormal))
      .normalize();
    const slopeSin = THREE.MathUtils.clamp(slopeFwd.y, -0.55, 0.55); // + = uphill, - = downhill
    this.slopePitchDeg = THREE.MathUtils.radToDeg(Math.asin(slopeSin));

    let vLong = this.velocity.dot(this.tempForward);
    let vLat = this.velocity.dot(this.tempRight);
    const absSpeed = Math.abs(vLong);

    // 2. Realistic Speed-Sensitive Ackermann Steering + Caster Self-Centering
    const targetSteerIn = this.hasDriver && !this.engineStalled ? input.steer : 0;
    const steerRate = Math.abs(targetSteerIn) > Math.abs(this.steerInputSmoothed) ? 5.2 : 7.8;
    this.steerInputSmoothed += (targetSteerIn - this.steerInputSmoothed) * Math.min(1, dt * steerRate);
    // 34 deg max lock (<20 km/h) -> ~8.5 deg at 100+ km/h
    const speedKmhNow = this.speedKmh;
    const maxLockDeg = THREE.MathUtils.lerp(34, 8.5, Math.min(1, Math.max(0, (speedKmhNow - 15) / 105)));
    this.steerAngle = -this.steerInputSmoothed * THREE.MathUtils.degToRad(maxLockDeg);

    // 3. Shift Timer & Gearbox (5-Speed + Reverse)
    if (this.shiftTimer > 0) this.shiftTimer = Math.max(0, this.shiftTimer - dt);

    const wheelOmega = absSpeed / cfg.wheelRadius;
    let activeRatio = GEAR_RATIOS[this.gearIndex] ?? 3.91;

    if (!this.manualShifting && this.hasDriver && !this.engineStalled) {
      if (input.throttle < -0.1 && vLong < 0.8) {
        this.gearIndex = 0; // Reverse
      } else if (input.throttle > 0.1 && vLong < -0.8) {
        this.gearIndex = 2; // 1st forward
      } else if (this.gearIndex < 2 && input.throttle >= 0 && vLong >= -0.3) {
        this.gearIndex = 2;
      }

      if (this.gearIndex >= 2 && this.shiftTimer <= 0) {
        const estRpm = (wheelOmega * Math.abs(GEAR_RATIOS[this.gearIndex]) * FINAL_DRIVE * 60) / (Math.PI * 2);
        if (estRpm > 5450 && this.gearIndex < 6) {
          this.gearIndex++;
          this.shiftTimer = 0.18;
        } else if (estRpm < 2150 && this.gearIndex > 2 && slopeSin > -0.04) {
          this.gearIndex--;
          this.shiftTimer = 0.15;
        } else if (slopeSin > 0.06 && estRpm < 2900 && this.gearIndex > 2 && input.throttle > 0.3) {
          // Automatic downshift climbing steep bridge ramps!
          this.gearIndex--;
          this.shiftTimer = 0.16;
        }
      }
      activeRatio = GEAR_RATIOS[this.gearIndex] ?? 3.91;
    }

    const wheelDrivenRpm = (wheelOmega * Math.abs(activeRatio) * FINAL_DRIVE * 60) / (Math.PI * 2);
    const targetRpm = this.engineStalled
      ? 0
      : Math.max(
          IDLE_RPM + (this.hasDriver ? Math.max(0, Math.abs(input.throttle)) * 1800 : 0),
          Math.min(REDLINE_RPM, wheelDrivenRpm),
        );
    this.engineRpm += (targetRpm - this.engineRpm) * Math.min(1, dt * (this.shiftTimer > 0 ? 4.5 : 10));

    // 4. Longitudinal Forces (Engine Drive, Engine Brake, ABS Foot Brake, Aero Drag, Rolling, Slope Gravity!)
    const throttleCmd = this.hasDriver && !this.engineStalled ? Math.max(0, input.throttle) : 0;
    const reverseCmd = this.hasDriver && !this.engineStalled ? Math.max(0, -input.throttle) : 0;

    let fLong = 0;
    let brakingActive = false;
    let reversingActive = false;

    // Optional Arcade Boost (disabled by default in realistic sim-cade mode!)
    this.isUsingNitro =
      this.arcadeBoost && this.hasDriver && !this.engineStalled && input.nitro && throttleCmd > 0.1 && this.nitro > 0.02 && !this.inWater;
    if (this.isUsingNitro) this.nitro = Math.max(0, this.nitro - dt * 0.25);
    else this.nitro = Math.min(1, this.nitro + dt * 0.09);
    if (this.exhaustFlame) {
      this.exhaustFlame.visible = this.isUsingNitro;
      if (this.isUsingNitro) this.exhaustFlame.scale.set(1, 1, 0.8 + Math.random() * 0.6);
    }

    const driveMult = this.isUsingNitro ? 1.55 : 1.0;

    // True slope gravity component along forward direction: -m * g * sin(slope)
    const fSlopeGravity = -mass * GRAVITY * slopeSin;
    // Aerodynamic drag + rolling resistance
    const fAero = -0.5 * AIR_RHO * CD_AREA * vLong * Math.abs(vLong);
    const fRoll = -Math.sign(vLong) * ROLL_RESIST_COEFF * mass * GRAVITY * (Math.abs(vLong) > 0.05 ? 1 : 0);

    if (this.hasDriver && !this.engineStalled) {
      if (this.gearIndex === 0) {
        // Reverse gear
        if (vLong > 0.5 && reverseCmd > 0.1) {
          fLong -= mass * 9.8 * reverseCmd; // ABS braking 70F/30R
          brakingActive = true;
        } else if (reverseCmd > 0.05) {
          const tq = puntoEngineTorqueNm(this.engineRpm) * 0.62;
          const driveF = ((tq * Math.abs(GEAR_RATIOS[0]) * FINAL_DRIVE * 0.88) / cfg.wheelRadius) * reverseCmd;
          fLong -= Math.min(driveF, mass * 4.5);
          reversingActive = true;
        } else if (throttleCmd > 0.05) {
          fLong += mass * 9.8 * throttleCmd;
          brakingActive = true;
        }
      } else if (this.gearIndex >= 2) {
        // Forward gears 1..5
        if (reverseCmd > 0.05 && vLong > 0.3) {
          // Foot brake with smooth ABS modulation (100 -> 0 km/h in ~39m -> ~9.8 m/s²)
          const absPulse = speedKmhNow > 18 ? 0.94 + Math.sin(performance.now() * 0.04) * 0.06 : 1.0;
          fLong -= mass * 9.85 * reverseCmd * absPulse;
          brakingActive = true;
        } else if (reverseCmd > 0.05 && vLong <= 0.3) {
          // Switch smoothly into reverse or hold gently
          if (reverseCmd > 0.25 && !this.manualShifting) this.gearIndex = 0;
          fLong -= mass * 3.8 * reverseCmd;
          reversingActive = true;
        } else if (throttleCmd > 0.05 && this.shiftTimer <= 0) {
          const tq = puntoEngineTorqueNm(this.engineRpm) * throttleCmd * driveMult;
          const rawDrive = (tq * activeRatio * FINAL_DRIVE * 0.86) / cfg.wheelRadius;
          // Front-axle traction limit (61% static weight + slight squat transfer)
          const fFrontMax = mass * GRAVITY * 0.58 * WHEEL_MU;
          fLong += Math.min(rawDrive, fFrontMax);
        } else if (Math.abs(vLong) > 0.4) {
          // Realistic gear-proportional engine braking
          fLong -= Math.sign(vLong) * (160 + this.engineRpm * 0.095 * (activeRatio / 1.5));
        }
      }

      if (input.handbrake) {
        // Handbrake locks ONLY rear wheels (~35% total braking force)
        fLong -= Math.sign(vLong) * mass * 4.4;
        brakingActive = true;
      }
    } else {
      fLong -= Math.sign(vLong) * mass * (this.engineStalled ? 2.2 : 3.8);
    }

    // Total longitudinal acceleration (clamped gentle hold at near-zero speed on brake!)
    const totalLongF = fLong + fSlopeGravity + fAero + fRoll;
    if (brakingActive && absSpeed < 0.45 && Math.abs(fSlopeGravity) < mass * 5.0) {
      vLong = 0;
      vLat = 0;
    } else {
      vLong += (totalLongF / mass) * dt;
    }
    const maxSpeedMs = (this.isUsingNitro ? cfg.topSpeedKmh * 1.25 : cfg.topSpeedKmh) / 3.6;
    vLong = THREE.MathUtils.clamp(vLong, -14, maxSpeedMs);

    // 5. Dynamic Weight Transfer + Pacejka-Inspired Friction Circle (FWD Understeer vs Handbrake!)
    const instLongAccel = (vLong - this.lastForwardSpeed) / Math.max(0.001, dt);
    this.lastForwardSpeed = vLong;
    this.longAccelSmoothed += (THREE.MathUtils.clamp(instLongAccel, -12, 12) - this.longAccelSmoothed) * Math.min(1, dt * 8);

    const cgH = 0.52;
    const fzTransfer = (mass * this.longAccelSmoothed * cgH) / cfg.wheelBase;
    const fzFront = Math.max(1200, mass * GRAVITY * 0.61 - fzTransfer);
    const fzRear = Math.max(1000, mass * GRAVITY * 0.39 + fzTransfer);

    const speedSafe = Math.max(1.8, Math.abs(vLong));
    const lf = cfg.wheelBase * 0.39;
    const lr = cfg.wheelBase * 0.61;
    const alphaFront = Math.atan2(vLat + this.yawRate * lf, speedSafe) - this.steerAngle * Math.sign(vLong || 1);
    const alphaRear = Math.atan2(vLat - this.yawRate * lr, speedSafe);

    // Smooth Pacejka-inspired lateral tire forces
    const pacejka = (alpha: number, fz: number, mu: number) =>
      -mu * fz * Math.sin(1.55 * Math.atan(7.8 * alpha));

    const muFront = this.inWater ? 0.36 : WHEEL_MU;
    // Handbrake breaks REAR lateral traction sharply while front stays planted!
    const muRear = this.inWater ? 0.34 : input.handbrake ? 0.34 : WHEEL_MU * 1.03;

    // Friction circle attenuation on front axle under heavy throttle/braking (true FWD understeer!)
    const frontLongRatio = Math.min(0.88, Math.abs(fLong * 0.72) / (muFront * fzFront + 1));
    const frontLatScale = Math.sqrt(Math.max(0.18, 1 - frontLongRatio * frontLongRatio));

    const fLatFront = pacejka(alphaFront, fzFront, muFront) * frontLatScale;
    const fLatRear = pacejka(alphaRear, fzRear, muRear);

    if (absSpeed < 0.25) {
      vLat = 0;
      this.yawRate = 0;
    } else if (absSpeed < 3.5) {
      // Low-speed kinematic Ackermann steering (parking maneuver precision!)
      const turnRadius = cfg.wheelBase / Math.tan(Math.max(0.001, Math.abs(this.steerAngle)));
      const targetYawRate = Math.sign(this.steerAngle) * (vLong / Math.max(2.5, turnRadius));
      this.yawRate = THREE.MathUtils.lerp(this.yawRate, targetYawRate, Math.min(1, dt * 12));
      this.yaw += this.yawRate * dt;
      vLat *= Math.max(0, 1 - dt * 10);
    } else {
      const izz = mass * 1.48;
      const sumLat = fLatFront * Math.cos(this.steerAngle) + fLatRear;
      const yawTorque = fLatFront * Math.cos(this.steerAngle) * lf - fLatRear * lr;
      vLat += (sumLat / mass - vLong * this.yawRate) * dt;
      this.yawRate += (yawTorque / izz) * dt;
      this.yawRate *= Math.max(0, 1 - dt * 1.35);
      this.yaw += this.yawRate * dt;
    }

    // Hydrodynamic water drag
    if (this.inWater) {
      const drag = Math.max(0, 1 - (1.85 + Math.abs(vLong) * 0.16) * dt);
      vLong *= drag;
      vLat *= drag;
      this.yawRate *= drag;
    }

    this.latAccelSmoothed += (THREE.MathUtils.clamp(vLong * this.yawRate, -11, 11) - this.latAccelSmoothed) * Math.min(1, dt * 9);

    // Light updates
    for (const mat of this.tailLightMats) {
      mat.emissiveIntensity = brakingActive ? 3.8 : this.lightsOn ? 1.6 : 0.45;
    }
    for (const mat of this.reverseLightMats) {
      mat.emissiveIntensity = reversingActive || vLong < -0.4 ? 3.2 : 0.0;
    }

    this.isDrifting =
      !this.inWater &&
      ((input.handbrake && absSpeed > 5.0) || (Math.abs(alphaRear) > 0.24 && absSpeed > 8.0));

    this.tempForward.set(-Math.sin(this.yaw), 0, -Math.cos(this.yaw));
    this.tempRight.set(Math.cos(this.yaw), 0, -Math.sin(this.yaw));
    this.velocity
      .set(0, 0, 0)
      .addScaledVector(this.tempForward, vLong)
      .addScaledVector(this.tempRight, vLat);

    // 6. Substepped Swept Motion + Universal Collision System (Buildings, Guardrails, Traffic, Props, Pedestrians!)
    const totalStepDist = Math.hypot(this.velocity.x * dt, this.velocity.z * dt);
    const substeps = Math.max(1, Math.min(8, Math.ceil(totalStepDist / 0.28)));
    const subDt = dt / substeps;
    const halfW = cfg.width * 0.5;
    const halfL = cfg.length * 0.5;
    const hullRadius = cfg.width * 0.54;
    const frontOffset = Math.max(0.95, halfL - 0.6);
    const rearOffset = -Math.max(0.95, halfL - 0.6);

    let maxImpact = 0;
    for (let s = 0; s < substeps; s++) {
      this.position.x += this.velocity.x * subDt;
      this.position.z += this.velocity.z * subDt;

      // Static building & guardrail polygons
      for (const fOff of [frontOffset, 0, rearOffset]) {
        const px = this.position.x + this.tempForward.x * fOff;
        const pz = this.position.z + this.tempForward.z * fOff;
        const fpHit = collision.resolveFootprintCollision(px, this.position.y, pz, hullRadius, this.velocity);
        if (fpHit.hit) {
          this.position.x += fpHit.pushX;
          this.position.z += fpHit.pushZ;
        }
        this.tempProbePos.set(px, this.position.y, pz);
        const wall = collision.checkWallSlide(this.tempProbePos, this.velocity, hullRadius, 0.9);
        if (wall.hitWall) {
          this.position.x += wall.pushOut.x;
          this.position.z += wall.pushOut.z;
          const wallSpd = Math.abs(this.speedMs);
          maxImpact = Math.max(maxImpact, wallSpd * 0.55);
          if (wallSpd > 3.2) {
            const plen = Math.hypot(wall.pushOut.x, wall.pushOut.z) || 1;
            const wnx = wall.pushOut.x / plen;
            const wnz = wall.pushOut.z / plen;
            const lnx = -(wnx * this.tempRight.x + wnz * this.tempRight.z);
            const lnz = wnx * this.tempForward.x + wnz * this.tempForward.z;
            this.damage.applyLocalImpact(lnx, lnz, wallSpd);
            this.pendingCameraShake = Math.max(this.pendingCameraShake, Math.min(1, wallSpd / 18));
            this.onCollisionEvent?.({ kind: 'wall', id: 'wall', impactSpeedMs: wallSpd, x: px, z: pz });
          }
        }
      }

      // Universal Dynamic Collider System (trees, poles, parked cars, SAT traffic, police, pedestrians!)
      if (dynamicColliders) {
        const hits = dynamicColliders.resolveVehicleCollisions(
          this.position,
          this.velocity,
          this.yaw,
          halfW,
          halfL,
          mass,
        );
        for (const h of hits) {
          if (h.relSpeed > 1.8) {
            maxImpact = Math.max(maxImpact, h.relSpeed);
            if (h.kind === 'traffic' || h.kind === 'police' || h.kind === 'parkedCar' || h.kind === 'prop') {
              const lnx = -(h.normalX * this.tempRight.x + h.normalZ * this.tempRight.z);
              const lnz = h.normalX * this.tempForward.x + h.normalZ * this.tempForward.z;
              this.damage.applyLocalImpact(lnx, lnz, h.relSpeed);
              this.pendingCameraShake = Math.max(this.pendingCameraShake, Math.min(1, h.relSpeed / 15));
              if (h.kind !== 'prop') {
                const cross = this.tempForward.x * h.normalZ - this.tempForward.z * h.normalX;
                this.yawRate += cross * Math.min(2.2, h.relSpeed * 0.12);
                this.spawnSparks(this.position.x - h.normalX * halfW, this.position.y + 0.6, this.position.z - h.normalZ * halfW);
              }
            }
            this.onCollisionEvent?.({
              kind: h.kind,
              id: h.id,
              impactSpeedMs: h.relSpeed,
              x: this.position.x,
              z: this.position.z,
            });
          }
        }
      }
    }
    if (maxImpact > 1.8) {
      this.lastImpactSpeed = maxImpact * 3.6;
      onImpact?.(Math.min(1, maxImpact / 14));
    }

    // 7. Water Sinking OR True 4-Wheel 3-Ray Fan Spring-Damper Suspension
    const hw = cfg.trackWidth * 0.5;
    const hl = cfg.wheelBase * 0.5;
    const wheelOffsets: Array<[number, number]> = [
      [-hw, -hl], [hw, -hl], [-hw, hl], [hw, hl],
    ];

    if (this.inWater && wInfo.waterY - wInfo.seabedY >= 0.35) {
      const targetSinkDepth = wInfo.waterY - wInfo.seabedY;
      this.splashTimer += dt;
      if (targetSinkDepth >= 0.55) {
        if (!this.engineStalled) {
          this.engineStalled = true;
          this.isSubmerged = true;
        }
        this.floodLevel = Math.min(1, this.floodLevel + dt / 3.5);
        if (this.floodLevel >= 0.99) this.autoRecoverTimer += dt;
        const flicker = this.floodLevel < 0.85 && Math.random() > 0.35 ? 1.4 * (1 - this.floodLevel) : 0.0;
        for (const mat of this.headlightBulbs) mat.emissiveIntensity = flicker;
        for (const spot of this.headlightSpots) spot.visible = flicker > 0.2;
        if (this.splashTimer >= 0.14) {
          this.splashTimer = 0;
          this.spawnBubble(this.position.x + this.tempForward.x * 1.4, this.position.y + 0.5, this.position.z + this.tempForward.z * 1.4);
        }
      } else if (this.splashTimer >= 0.08 && this.speedKmh > 3) {
        this.splashTimer = 0;
        this.spawnSplashBurst(this.position.x, wInfo.waterY + 0.08, this.position.z, 3);
      }
      const desiredY = wInfo.waterY - (0.35 + this.floodLevel * (targetSinkDepth - 0.35));
      this.smoothedChassisY += (Math.max(wInfo.seabedY + 0.02, desiredY) - this.smoothedChassisY) * Math.min(1, dt * 1.8);
      this.position.y = this.smoothedChassisY;
      this.pitch += (-0.38 * Math.min(1, this.floodLevel * 1.25) - this.pitch) * Math.min(1, dt * 2.4);
      this.roll += (Math.sin(performance.now() * 0.0022) * 0.06 * (1 - this.floodLevel * 0.6) - this.roll) * Math.min(1, dt * 2.4);
      this.wheelContacts = 0;
    } else {
      // True 3-Ray Wheel Contact Fan + Spring-Damper Suspension
      this.tempLocalUp.set(0, 1, 0);
      let hitCount = 0;
      let avgHitY = 0;
      const avgNormal = new THREE.Vector3();
      const rawHits: Array<number | null> = [null, null, null, null];

      const quarterMass = mass * 0.25;
      const omegaN = 2 * Math.PI * SUSP_FREQ;
      const kSpring = quarterMass * omegaN * omegaN;
      const cDamp = 2 * SUSP_DAMP_RATIO * Math.sqrt(kSpring * quarterMass);
      let totalSuspForce = 0;

      for (let i = 0; i < 4; i++) {
        const [lx, lz] = wheelOffsets[i];
        this.tempWheelMount.set(
          this.position.x + this.tempRight.x * lx + this.tempForward.x * -lz,
          this.position.y + REST_LENGTH,
          this.position.z + this.tempRight.z * lx + this.tempForward.z * -lz,
        );
        const hit = collision.raycastWheelFan(this.tempWheelMount, this.tempLocalUp, this.tempForward, 2.2);
        if (hit) {
          rawHits[i] = hit.point.y;
          avgHitY += hit.point.y;
          avgNormal.add(hit.normal);
          hitCount++;
          const comp = THREE.MathUtils.clamp(REST_LENGTH - (hit.point.y < this.position.y ? 0 : this.position.y - hit.point.y), 0, REST_LENGTH);
          const vComp = (comp - this.prevCompression[i]) / Math.max(0.001, dt);
          this.prevCompression[i] = comp;
          this.wheelCompression[i] = comp;
          totalSuspForce += Math.max(0, kSpring * comp + cDamp * vComp);
        }
      }

      this.wheelContacts = hitCount;
      if (hitCount > 0) {
        avgHitY /= hitCount;
        avgNormal.normalize();
        this.groundNormal.lerp(avgNormal, Math.min(1, dt * 10)).normalize();
        this.groundMissTimer = 0;

        for (let i = 0; i < 4; i++) {
          const h = rawHits[i] ?? avgHitY;
          this.wheelHeights[i] += (h - this.wheelHeights[i]) * Math.min(1, dt * 20);
        }

        // Smooth spring-clamped vertical chassis tracking (zero crest launch, zero ramp bounce!)
        const targetY = (this.wheelHeights[0] + this.wheelHeights[1] + this.wheelHeights[2] + this.wheelHeights[3]) * 0.25;
        const clampedSuspStep = THREE.MathUtils.clamp((totalSuspForce / mass) * dt, -0.15, 0.15);
        this.smoothedChassisY += (targetY - this.smoothedChassisY) * Math.min(1, dt * 18) + clampedSuspStep * 0.02;
        this.position.y = this.smoothedChassisY;
        this.lastValidY = this.smoothedChassisY;
        this.verticalVel = 0;

        const frontY = (this.wheelHeights[0] + this.wheelHeights[1]) * 0.5;
        const rearY = (this.wheelHeights[2] + this.wheelHeights[3]) * 0.5;
        const leftY = (this.wheelHeights[0] + this.wheelHeights[2]) * 0.5;
        const rightY = (this.wheelHeights[1] + this.wheelHeights[3]) * 0.5;

        const roadPitch = THREE.MathUtils.clamp(Math.atan2(frontY - rearY, cfg.wheelBase), -0.4, 0.4);
        const roadRoll = THREE.MathUtils.clamp(Math.atan2(rightY - leftY, cfg.trackWidth), -0.3, 0.3);
        const divePitch = THREE.MathUtils.clamp(this.longAccelSmoothed * 0.0052, -0.055, 0.04);
        const bodyRoll = THREE.MathUtils.clamp(-this.latAccelSmoothed * 0.0068, -0.08, 0.08);
        this.pitch += (roadPitch + divePitch - this.pitch) * Math.min(1, dt * 12);
        this.roll += (roadRoll + bodyRoll - this.roll) * Math.min(1, dt * 12);
      } else {
        this.groundMissTimer += dt;
        if (this.groundMissTimer < GROUND_GRACE_SEC) {
          this.position.y = this.lastValidY;
          this.verticalVel = 0;
        } else {
          this.verticalVel -= GRAVITY * dt;
          this.position.y += this.verticalVel * dt;
          if (this.position.y < this.lastValidY - 20) this.resetUpright(collision, null);
        }
      }
    }

    // Rotate & steer wheels accurately
    this.wheelSpin -= (vLong / cfg.wheelRadius) * dt;
    for (let i = 0; i < 4; i++) {
      this.wheelMeshes[i].rotation.x = this.wheelSpin;
      if (i < 2) this.wheelPivots[i].rotation.y = this.steerAngle;
    }

    // Dual-filtered cobblestone / gravel / offroad surface rumble (zero eye strain!)
    const rum = this.rumble.update(this.inWater || this.wheelContacts === 0 ? 'asphalt' : surfaceKind, vLong, dt);
    this.lastCameraRumble.bob = rum.cameraBob;
    this.lastCameraRumble.roll = rum.cameraRoll;
    this.lastRumbleIntensity = rum.intensity;
    this.chassisGroup.position.y = rum.bob;
    this.chassisGroup.rotation.x = rum.pitch;
    this.chassisGroup.rotation.z = rum.roll;

    // Radiator steam puffs from crumpled front hood after hard crash!
    if (this.damage.zones.front > 0.45 && !this.inWater) {
      this.steamTimer += dt;
      if (this.steamTimer >= 0.14) {
        this.steamTimer = 0;
        const hx = this.position.x + this.tempForward.x * 1.5;
        const hz = this.position.z + this.tempForward.z * 1.5;
        this.spawnFX(hx, this.position.y + 0.85, hz, 0xe8edf2, 0.28 + this.damage.zones.front * 0.16, 1.0, 1.7, 1.4);
      }
    }

    this.syncTransform();
    this.updateFX(dt, wheelOffsets);
  }

  private updateFX(dt: number, wheelOffsets: Array<[number, number]>): void {
    if (this.isDrifting) {
      this.smokeTimer += dt;
      this.skidTimer += dt;
      for (const idx of [2, 3]) {
        const [lx, lz] = wheelOffsets[idx];
        const wx = this.position.x + this.tempRight.x * lx + this.tempForward.x * -lz;
        const wz = this.position.z + this.tempRight.z * lx + this.tempForward.z * -lz;
        const wy = this.position.y + 0.04;
        if (this.smokeTimer >= 0.036) this.spawnFX(wx, wy + 0.14, wz, 0xdde3ea, 0.34, 0.78, 1.9);
        if (this.skidTimer >= 0.035) this.spawnSkid(wx, wy, wz);
      }
      if (this.smokeTimer >= 0.036) this.smokeTimer = 0;
      if (this.skidTimer >= 0.035) this.skidTimer = 0;
    }

    for (let i = this.fxPool.length - 1; i >= 0; i--) {
      const p = this.fxPool[i];
      p.age += dt;
      if (p.age >= p.life) {
        this.effectsGroup.remove(p.mesh);
        (p.mesh.material as THREE.Material).dispose();
        this.fxPool.splice(i, 1);
        continue;
      }
      const t = p.age / p.life;
      p.mesh.position.addScaledVector(p.vel, dt);
      if (p.isSpark) p.vel.y -= 9.8 * dt;
      p.mesh.scale.setScalar(p.isSpark ? 0.25 * (1 - t) : 0.6 + t * p.expand);
      (p.mesh.material as THREE.MeshBasicMaterial).opacity = p.startOpacity * (1 - t);
    }

    for (let i = this.foamRings.length - 1; i >= 0; i--) {
      const r = this.foamRings[i];
      r.age += dt;
      if (r.age >= 2.6) {
        this.effectsGroup.remove(r.mesh);
        (r.mesh.material as THREE.Material).dispose();
        this.foamRings.splice(i, 1);
        continue;
      }
      const t = r.age / 2.6;
      r.mesh.scale.setScalar(1 + t * 5.2);
      (r.mesh.material as THREE.MeshBasicMaterial).opacity = 0.58 * (1 - t);
    }

    for (let i = this.skidPool.length - 1; i >= 0; i--) {
      const s = this.skidPool[i];
      s.age += dt;
      if (s.age > 12) {
        this.effectsGroup.remove(s.mesh);
        this.skidPool.splice(i, 1);
      }
    }
  }

  private spawnFX(x: number, y: number, z: number, colorHex: number, opacity: number, life: number, expand: number, vy = 1.0, isSpark = false): void {
    if (this.fxPool.length >= MAX_FX) {
      const oldest = this.fxPool.shift();
      if (oldest) {
        this.effectsGroup.remove(oldest.mesh);
        (oldest.mesh.material as THREE.Material).dispose();
      }
    }
    const mat = new THREE.MeshBasicMaterial({ color: colorHex, transparent: true, opacity, depthWrite: false });
    const mesh = new THREE.Mesh(this.fxGeo, mat);
    mesh.position.set(x + (Math.random() - 0.5) * 0.2, y, z + (Math.random() - 0.5) * 0.2);
    this.effectsGroup.add(mesh);
    this.fxPool.push({
      mesh,
      vel: new THREE.Vector3((Math.random() - 0.5) * (isSpark ? 5.5 : 2.0), vy + Math.random() * 1.4, (Math.random() - 0.5) * (isSpark ? 5.5 : 2.0)),
      age: 0,
      life,
      expand,
      startOpacity: opacity,
      isSpark,
    });
  }

  private spawnSparks(x: number, y: number, z: number): void {
    for (let i = 0; i < 6; i++) this.spawnFX(x, y, z, 0xffd166, 0.95, 0.35, 0.2, 2.2, true);
  }

  private spawnSplashBurst(x: number, y: number, z: number, count: number): void {
    for (let i = 0; i < count; i++) this.spawnFX(x + (Math.random() - 0.5) * 1.8, y, z + (Math.random() - 0.5) * 1.8, 0xdff6ff, 0.72, 0.9, 1.5, 2.8);
  }

  private spawnFoamRing(x: number, y: number, z: number): void {
    const mat = new THREE.MeshBasicMaterial({ color: 0xe6f8ff, transparent: true, opacity: 0.58, depthWrite: false });
    const mesh = new THREE.Mesh(this.foamGeo, mat);
    mesh.position.set(x, y, z);
    this.effectsGroup.add(mesh);
    this.foamRings.push({ mesh, age: 0 });
  }

  private spawnBubble(x: number, y: number, z: number): void {
    this.spawnFX(x, y, z, 0xe8fbff, 0.65, 1.2, 0.4, 1.5);
  }

  private spawnSkid(x: number, y: number, z: number): void {
    if (this.skidPool.length >= MAX_SKIDS) {
      const oldest = this.skidPool.shift();
      if (oldest) this.effectsGroup.remove(oldest.mesh);
    }
    const mesh = new THREE.Mesh(this.skidGeo, this.skidMat);
    mesh.position.set(x, y, z);
    mesh.rotation.y = this.yaw;
    this.effectsGroup.add(mesh);
    this.skidPool.push({ mesh, age: 0 });
  }

  private syncTransform(): void {
    this.group.position.copy(this.position);
    this.tempEuler.set(this.pitch, this.yaw, this.roll, 'YXZ');
    this.tempQuat.setFromEuler(this.tempEuler);
    this.group.quaternion.copy(this.tempQuat);
  }

  private rebuildModel(cfg: VehicleStyle): void {
    if (this.activeRigDispose) { this.activeRigDispose(); this.activeRigDispose = null; }
    this.chassisGroup.clear();
    this.wheelMeshes = []; this.wheelPivots = [];
    this.headlightSpots = []; this.headlightBulbs = [];
    this.tailLightMats = []; this.reverseLightMats = [];
    this.exhaustFlame = null;

    if (cfg.id === 'punto') {
      const rig = buildFiatPuntoModel(this.plateTexture, cfg.wheelRadius, cfg.wheelBase, cfg.trackWidth);
      this.chassisGroup.add(rig.root);
      this.wheelPivots = rig.wheelPivots;
      this.wheelMeshes = rig.wheelMeshes;
      this.headlightSpots = rig.headlightSpots;
      this.headlightBulbs = rig.headlightBulbs;
      this.tailLightMats = rig.tailLightMats;
      this.reverseLightMats = rig.reverseLightMats;
      this.exhaustFlame = rig.exhaustFlame;
      this.activeRigDispose = rig.dispose;
      this.damage.bindMesh(rig.shellMesh);
      this.setLightsOn(this.lightsOn);
      return;
    }

    const altGroup = new THREE.Group();
    const bodyMat = new THREE.MeshPhysicalMaterial({ color: cfg.bodyColor, metalness: 0.62, roughness: 0.22, clearcoat: 1.0, clearcoatRoughness: 0.08 });
    const glassMat = new THREE.MeshStandardMaterial({ color: 0x0f172a, roughness: 0.08, metalness: 0.9 });
    const tireMat = new THREE.MeshStandardMaterial({ color: 0x16171b, roughness: 0.92 });
    const rimMat = new THREE.MeshStandardMaterial({ color: 0xd0d8e0, roughness: 0.22, metalness: 0.88 });

    const lowerH = cfg.height * 0.48;
    const body = new THREE.Mesh(new THREE.BoxGeometry(cfg.width, lowerH, cfg.length), bodyMat);
    body.position.y = cfg.rideHeight + lowerH * 0.5; body.castShadow = true;
    altGroup.add(body);
    const cabin = new THREE.Mesh(new THREE.BoxGeometry(cfg.width * 0.84, cfg.height * 0.44, cfg.length * (cfg.id === 'suv' ? 0.62 : 0.48)), glassMat);
    cabin.position.set(0, cfg.rideHeight + lowerH + cfg.height * 0.2, cfg.length * 0.06);
    altGroup.add(cabin);

    const addPlate = (y: number, z: number, rear: boolean) => {
      const plate = new THREE.Mesh(new THREE.PlaneGeometry(0.52, 0.12), new THREE.MeshStandardMaterial({ map: this.plateTexture, roughness: 0.35 }));
      plate.position.set(0, y, z); if (!rear) plate.rotation.y = Math.PI;
      altGroup.add(plate);
    };
    addPlate(cfg.rideHeight + 0.16, -cfg.length * 0.5 - 0.015, false);
    addPlate(cfg.rideHeight + 0.22, cfg.length * 0.5 + 0.015, true);

    const hw = cfg.trackWidth * 0.5, hl = cfg.wheelBase * 0.5;
    for (const [wx, wz] of [[-hw, -hl], [hw, -hl], [-hw, hl], [hw, hl]]) {
      const pivot = new THREE.Group(); pivot.position.set(wx, cfg.wheelRadius, wz);
      const wg = new THREE.Group();
      wg.add(
        new THREE.Mesh(new THREE.CylinderGeometry(cfg.wheelRadius, cfg.wheelRadius, 0.24, 18).rotateZ(Math.PI / 2), tireMat),
        new THREE.Mesh(new THREE.CylinderGeometry(cfg.wheelRadius * 0.62, cfg.wheelRadius * 0.62, 0.26, 12).rotateZ(Math.PI / 2), rimMat),
      );
      pivot.add(wg); altGroup.add(pivot);
      this.wheelPivots.push(pivot); this.wheelMeshes.push(wg);
    }

    this.chassisGroup.add(altGroup);
    this.activeRigDispose = () => {
      altGroup.traverse((o) => {
        const m = o as THREE.Mesh;
        if (m.isMesh) { m.geometry.dispose(); const mats = Array.isArray(m.material) ? m.material : [m.material]; mats.forEach((mm) => mm?.dispose()); }
      });
    };
  }

  public clearEffects(): void {
    for (const p of this.fxPool) { this.effectsGroup.remove(p.mesh); (p.mesh.material as THREE.Material).dispose(); }
    this.fxPool.length = 0;
    for (const r of this.foamRings) { this.effectsGroup.remove(r.mesh); (r.mesh.material as THREE.Material).dispose(); }
    this.foamRings.length = 0;
    for (const s of this.skidPool) this.effectsGroup.remove(s.mesh);
    this.skidPool.length = 0;
  }

  public dispose(): void {
    this.clearEffects();
    this.fxGeo.dispose();
    this.foamGeo.dispose();
    this.skidGeo.dispose();
    this.skidMat.dispose();
    this.plateTexture.dispose();
    this.activeRigDispose?.();
  }
}
