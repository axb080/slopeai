import * as THREE from 'three';
import { LICENSE_PLATE_TEXT, VEHICLE_STYLES, type VehicleStyle } from '../config';
import { CollisionSystem } from '../world/CollisionSystem';
import type { DynamicColliderSystem } from '../world/DynamicColliderSystem';
import type { WaterSystem } from '../world/WaterSystem';
import {
  CarPhysicsEngine,
  DRIVETRAIN_CONFIGS,
  type DrivetrainMode,
} from './CarPhysicsEngine';
import {
  buildFiatPuntoModel,
  createRomanianPlateTexture,
} from './FiatPuntoModel';
import { RoadRumble, type DriveSurfaceKind } from './RoadRumble';
import { VehicleDamage } from './VehicleDamage';

export type { DrivetrainMode };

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
  obj: THREE.Object3D;
  mat: THREE.MeshBasicMaterial | THREE.SpriteMaterial;
  vel: THREE.Vector3;
  age: number;
  life: number;
  startScale: number;
  expand: number;
  startOpacity: number;
  isSpark?: boolean;
}

function createSoftSmokeTexture(): THREE.CanvasTexture {
  const size = 64;
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const ctx = c.getContext('2d')!;
  const grad = ctx.createRadialGradient(size * 0.5, size * 0.5, 2, size * 0.5, size * 0.5, size * 0.5);
  grad.addColorStop(0.0, 'rgba(236, 240, 246, 0.72)');
  grad.addColorStop(0.38, 'rgba(222, 228, 236, 0.36)');
  grad.addColorStop(0.72, 'rgba(205, 214, 226, 0.10)');
  grad.addColorStop(1.0, 'rgba(200, 210, 222, 0.0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

interface SkidMark {
  mesh: THREE.Mesh;
  age: number;
}

const GRAVITY = 9.81;
const IDLE_RPM = 900;
const REDLINE_RPM = 6800;
const GROUND_GRACE_SEC = 0.35;
const MAX_FX = 90;
const MAX_SKIDS = 140;

export class VehicleController {
  public readonly group = new THREE.Group();
  public readonly effectsGroup = new THREE.Group();
  public readonly position = new THREE.Vector3();
  public readonly velocity = new THREE.Vector3();
  public readonly physics = new CarPhysicsEngine();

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

  // Powertrain & Drift Telemetry
  public engineRpm = IDLE_RPM;
  public gearIndex = 2; // 0=R, 1=N, 2..6 = 1st..5th
  public slopePitchDeg = 0;
  public wheelContacts = 4;
  public lastImpactSpeed = 0;
  public onBridge = false;
  public driftAngleDeg = 0;
  public driftAngleRad = 0;
  public velocityYaw = 0;
  public tireSlipIntensity = 0;
  public throttleLoad = 0;
  public onExhaustPop?: () => void;

  // WorldHood+ Real-time Damage & Dual-Filtered Cobblestone/Gravel Rumble
  public readonly damage = new VehicleDamage();
  public readonly rumble = new RoadRumble(17);
  public lastCameraRumble = { bob: 0, roll: 0 };
  public lastRumbleIntensity = 0;
  public pendingCameraShake = 0;
  public onCollisionEvent?: (ev: VehicleCollisionEvent) => void;
  private steamTimer = 0;
  private popFlashTimer = 0;

  // Water-sinking state
  public inWater = false;
  public engineStalled = false;
  public isSubmerged = false;
  public floodLevel = 0;
  public waterSurfaceY = -999;

  private chassisGroup = new THREE.Group();
  private wheelMeshes: THREE.Group[] = [];
  private wheelPivots: THREE.Group[] = [];
  private baseWheelY = 0.32;
  private headlightSpots: THREE.SpotLight[] = [];
  private headlightBulbs: THREE.MeshStandardMaterial[] = [];
  private tailLightMats: THREE.MeshStandardMaterial[] = [];
  private reverseLightMats: THREE.MeshStandardMaterial[] = [];
  private exhaustFlame: THREE.Mesh | null = null;
  private activeRigDispose: (() => void) | null = null;
  private plateTexture: THREE.CanvasTexture;

  private wheelHeights = [0, 0, 0, 0];
  private smoothedChassisY = 0;
  private verticalVel = 0;
  private groundMissTimer = 0;
  private groundNormal = new THREE.Vector3(0, 1, 0);
  private hasDriver = false;
  private wasInWater = false;
  private splashTimer = 0;

  private fxPool: FXParticle[] = [];
  private fxGeo = new THREE.SphereGeometry(0.24, 10, 8);
  private smokeTex = createSoftSmokeTexture();
  private foamRings: Array<{ mesh: THREE.Mesh; age: number }> = [];
  private foamGeo = new THREE.RingGeometry(0.8, 1.15, 24).rotateX(-Math.PI / 2);
  private skidPool: SkidMark[] = [];
  private skidGeo = new THREE.PlaneGeometry(0.26, 0.78);
  private skidMat = new THREE.MeshBasicMaterial({
    color: 0x111216,
    transparent: true,
    opacity: 0.5,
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

  public get drivetrainMode(): DrivetrainMode {
    return this.physics.drivetrainMode;
  }

  public set drivetrainMode(mode: DrivetrainMode) {
    this.physics.drivetrainMode = mode;
  }

  public get drivetrainLabel(): string {
    return DRIVETRAIN_CONFIGS[this.physics.drivetrainMode].label;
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
    return this.physics.centerSteerAngle;
  }

  public get isBrakingNow(): boolean {
    return (this.tailLightMats[0]?.emissiveIntensity ?? 0) > 2.5;
  }

  public shiftUp(): void {
    if (!this.manualShifting) return;
    this.physics.shiftUp();
    this.gearIndex = this.physics.gearIndex;
  }

  public shiftDown(): void {
    if (!this.manualShifting) return;
    this.physics.shiftDown();
    this.gearIndex = this.physics.gearIndex;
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
    this.pitch = 0;
    this.roll = 0;
    this.verticalVel = 0;
    this.smoothedChassisY = y;
    this.lastValidY = y;
    this.wheelHeights = [y, y, y, y];
    this.groundNormal.set(0, 1, 0);
    this.groundMissTimer = 0;
    this.physics.reset(yaw, y);
    this.gearIndex = 2;
    this.engineRpm = IDLE_RPM;
    this.driftAngleDeg = 0;
    this.driftAngleRad = 0;
    this.velocityYaw = yaw;
    this.tireSlipIntensity = 0;
    this.throttleLoad = 0;
    this.isDrifting = false;
    this.isUsingNitro = false;
    this.inWater = false;
    this.wasInWater = false;
    this.engineStalled = false;
    this.isSubmerged = false;
    this.floodLevel = 0;
    this.autoRecoverTimer = 0;
    this.popFlashTimer = 0;
    this.damage.reset();
    this.lastCameraRumble = { bob: 0, roll: 0 };
    this.lastRumbleIntensity = 0;
    this.pendingCameraShake = 0;
    for (let i = 0; i < this.wheelPivots.length; i++) {
      this.wheelPivots[i].position.y = this.baseWheelY;
      this.wheelPivots[i].rotation.y = 0;
    }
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
    for (const w of this.physics.wheels) w.groundY -= delta.y;
    for (const p of this.fxPool) p.obj.position.sub(delta);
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
    wetness = 0,
  ): void {
    const cfg = this.style;
    const mass = cfg.massKg || 1130;
    const hw = cfg.trackWidth * 0.5;
    const hl = cfg.wheelBase * 0.5;
    const wheelOffsets: Array<[number, number]> = [
      [-hw, -hl], [hw, -hl], [-hw, hl], [hw, hl],
    ];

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

    // 2. Cast 4-Corner 3-Ray Wheel Contact Fan probes BEFORE stepping CarPhysicsEngine!
    this.tempForward.set(-Math.sin(this.yaw), 0, -Math.cos(this.yaw));
    this.tempRight.set(Math.cos(this.yaw), 0, -Math.sin(this.yaw));
    this.tempLocalUp.set(0, 1, 0);

    let hitCount = 0;
    let avgHitY = 0;
    const avgNormal = new THREE.Vector3();
    const rawHits: Array<number | null> = [null, null, null, null];
    const wheelProbes: Array<{ grounded: boolean; groundY: number; mountWorldY: number }> = [];

    for (let i = 0; i < 4; i++) {
      const [lx, lz] = wheelOffsets[i];
      const mountY = this.position.y + cfg.wheelRadius + 0.34;
      this.tempWheelMount.set(
        this.position.x + this.tempRight.x * lx + this.tempForward.x * -lz,
        mountY,
        this.position.z + this.tempRight.z * lx + this.tempForward.z * -lz,
      );
      const hit = this.inWater ? null : collision.raycastWheelFan(this.tempWheelMount, this.tempLocalUp, this.tempForward, 2.2);
      if (hit) {
        rawHits[i] = hit.point.y;
        avgHitY += hit.point.y;
        avgNormal.add(hit.normal);
        hitCount++;
        wheelProbes.push({ grounded: true, groundY: hit.point.y, mountWorldY: mountY });
      } else {
        wheelProbes.push({ grounded: false, groundY: this.position.y, mountWorldY: mountY });
      }
    }

    if (hitCount > 0) {
      avgHitY /= hitCount;
      avgNormal.normalize();
      this.groundNormal.lerp(avgNormal, Math.min(1, dt * 10)).normalize();
    }

    const slopeFwd = this.tempForward
      .clone()
      .addScaledVector(this.groundNormal, -this.tempForward.dot(this.groundNormal))
      .normalize();
    const slopeSin = THREE.MathUtils.clamp(slopeFwd.y, -0.55, 0.55);
    this.slopePitchDeg = THREE.MathUtils.radToDeg(Math.asin(slopeSin));

    // Optional Arcade Boost (off by default)
    const throttleCmd = this.hasDriver && !this.engineStalled ? Math.max(0, input.throttle) : 0;
    this.isUsingNitro =
      this.arcadeBoost && this.hasDriver && !this.engineStalled && input.nitro && throttleCmd > 0.1 && this.nitro > 0.02 && !this.inWater;
    if (this.isUsingNitro) this.nitro = Math.max(0, this.nitro - dt * 0.25);
    else this.nitro = Math.min(1, this.nitro + dt * 0.09);

    // 3. Step 120 Hz 4-Wheel Pacejka & Drift Physics Solver (skip drive when deeply submerged)
    const isDeepSubmerged = this.inWater && wInfo.waterY - wInfo.seabedY >= 0.55;
    if (!isDeepSubmerged) {
      const outVel = this.physics.step({
        dt,
        throttle: input.throttle,
        steer: input.steer,
        handbrake: input.handbrake,
        nitro: this.isUsingNitro,
        hasDriver: this.hasDriver,
        engineStalled: this.engineStalled,
        inWater: this.inWater,
        manualShifting: this.manualShifting,
        surfaceKind,
        wetness,
        massKg: mass,
        wheelRadius: cfg.wheelRadius,
        wheelBase: cfg.wheelBase,
        trackWidth: cfg.trackWidth,
        topSpeedKmh: cfg.topSpeedKmh,
        groundNormalY: this.groundNormal.y,
        slopeSin,
        wheelProbes,
        chassisY: this.position.y,
      });

      this.velocity.x = outVel.vx;
      this.velocity.z = outVel.vz;
      this.yaw = this.physics.yaw;
      this.engineRpm = this.physics.engineRpm;
      this.gearIndex = this.physics.gearIndex;
      this.isDrifting = this.physics.isDrifting;
      this.driftAngleDeg = this.physics.driftAngleDeg;
      this.driftAngleRad = this.physics.driftAngleRad;
      this.velocityYaw = this.physics.velocityYaw;
      this.tireSlipIntensity = this.physics.tireSlipIntensity;
      this.throttleLoad = this.physics.throttleLoad;

      if (this.physics.exhaustPopTriggered) {
        this.popFlashTimer = 0.09;
        this.onExhaustPop?.();
      }
    } else {
      this.velocity.multiplyScalar(Math.max(0, 1 - dt * 2.6));
      this.engineRpm = 0;
      this.isDrifting = false;
      this.tireSlipIntensity = 0;
      this.driftAngleDeg = 0;
      this.driftAngleRad = 0;
      this.throttleLoad = 0;
    }

    // Exhaust flame (nitro or brief exhaust pop flash!)
    if (this.popFlashTimer > 0) this.popFlashTimer = Math.max(0, this.popFlashTimer - dt);
    if (this.exhaustFlame) {
      const showFlame = this.isUsingNitro || this.popFlashTimer > 0;
      this.exhaustFlame.visible = showFlame;
      if (showFlame) {
        this.exhaustFlame.scale.set(
          this.isUsingNitro ? 1.0 : 0.72,
          this.isUsingNitro ? 1.0 : 0.72,
          this.isUsingNitro ? 0.8 + Math.random() * 0.6 : 0.55 + Math.random() * 0.35,
        );
      }
    }

    // Light updates
    const brakingActive = this.physics.brakingActive;
    const reversingActive = this.physics.reversingActive;
    for (const mat of this.tailLightMats) {
      mat.emissiveIntensity = brakingActive ? 3.8 : this.lightsOn ? 1.6 : 0.45;
    }
    for (const mat of this.reverseLightMats) {
      mat.emissiveIntensity = reversingActive || this.physics.vLong < -0.4 ? 3.2 : 0.0;
    }

    // Refresh basis vectors after yaw update
    this.tempForward.set(-Math.sin(this.yaw), 0, -Math.cos(this.yaw));
    this.tempRight.set(Math.cos(this.yaw), 0, -Math.sin(this.yaw));

    // 4. Substepped Swept Motion + Universal Collision System
    const totalStepDist = Math.hypot(this.velocity.x * dt, this.velocity.z * dt);
    const substeps = Math.max(1, Math.min(8, Math.ceil(totalStepDist / 0.28)));
    const subDt = dt / substeps;
    const halfW = cfg.width * 0.5;
    const halfL = cfg.length * 0.5;
    const hullRadius = cfg.width * 0.54;
    const frontOffset = Math.max(0.95, halfL - 0.6);
    const rearOffset = -Math.max(0.95, halfL - 0.6);

    let maxImpact = 0;
    let collidedExternally = false;
    let yawImpulse = 0;
    for (let s = 0; s < substeps; s++) {
      this.position.x += this.velocity.x * subDt;
      this.position.z += this.velocity.z * subDt;

      for (const fOff of [frontOffset, 0, rearOffset]) {
        const px = this.position.x + this.tempForward.x * fOff;
        const pz = this.position.z + this.tempForward.z * fOff;
        const fpHit = collision.resolveFootprintCollision(px, this.position.y, pz, hullRadius, this.velocity);
        if (fpHit.hit) {
          this.position.x += fpHit.pushX;
          this.position.z += fpHit.pushZ;
          collidedExternally = true;
        }
        this.tempProbePos.set(px, this.position.y, pz);
        const wall = collision.checkWallSlide(this.tempProbePos, this.velocity, hullRadius, 0.9);
        if (wall.hitWall) {
          this.position.x += wall.pushOut.x;
          this.position.z += wall.pushOut.z;
          collidedExternally = true;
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
          collidedExternally = true;
          if (h.relSpeed > 1.8) {
            maxImpact = Math.max(maxImpact, h.relSpeed);
            if (h.kind === 'traffic' || h.kind === 'police' || h.kind === 'parkedCar' || h.kind === 'prop') {
              const lnx = -(h.normalX * this.tempRight.x + h.normalZ * this.tempRight.z);
              const lnz = h.normalX * this.tempForward.x + h.normalZ * this.tempForward.z;
              this.damage.applyLocalImpact(lnx, lnz, h.relSpeed);
              this.pendingCameraShake = Math.max(this.pendingCameraShake, Math.min(1, h.relSpeed / 15));
              if (h.kind !== 'prop') {
                const cross = this.tempForward.x * h.normalZ - this.tempForward.z * h.normalX;
                yawImpulse += cross * Math.min(2.2, h.relSpeed * 0.12);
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
    if (collidedExternally) {
      this.physics.syncFromWorldVelocity(this.velocity.x, this.velocity.z, yawImpulse);
    }
    if (maxImpact > 1.8) {
      this.lastImpactSpeed = maxImpact * 3.6;
      onImpact?.(Math.min(1, maxImpact / 14));
    }

    // 5. Water Sinking OR Grounded 4-Wheel Vertical Tracking & Body Pitch/Roll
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
      this.wheelContacts = hitCount;
      if (hitCount > 0) {
        this.groundMissTimer = 0;
        for (let i = 0; i < 4; i++) {
          const h = rawHits[i] ?? avgHitY;
          this.wheelHeights[i] += (h - this.wheelHeights[i]) * Math.min(1, dt * 20);
        }

        const targetY = (this.wheelHeights[0] + this.wheelHeights[1] + this.wheelHeights[2] + this.wheelHeights[3]) * 0.25;
        this.smoothedChassisY += (targetY - this.smoothedChassisY) * Math.min(1, dt * 18);
        this.position.y = this.smoothedChassisY;
        this.lastValidY = this.smoothedChassisY;
        this.verticalVel = 0;

        const frontY = (this.wheelHeights[0] + this.wheelHeights[1]) * 0.5;
        const rearY = (this.wheelHeights[2] + this.wheelHeights[3]) * 0.5;
        const leftY = (this.wheelHeights[0] + this.wheelHeights[2]) * 0.5;
        const rightY = (this.wheelHeights[1] + this.wheelHeights[3]) * 0.5;

        const roadPitch = THREE.MathUtils.clamp(Math.atan2(frontY - rearY, cfg.wheelBase), -0.4, 0.4);
        const roadRoll = THREE.MathUtils.clamp(Math.atan2(rightY - leftY, cfg.trackWidth), -0.3, 0.3);
        this.pitch += (roadPitch + this.physics.bodyPitchOffset - this.pitch) * Math.min(1, dt * 12);
        this.roll += (roadRoll + this.physics.bodyRollOffset - this.roll) * Math.min(1, dt * 12);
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

    // 6. Independent Visual Wheel Articulation (Hub Travel + Ackermann Steer + Individual Spin/Lock!)
    for (let i = 0; i < 4; i++) {
      const w = this.physics.wheels[i];
      if (this.wheelMeshes[i]) this.wheelMeshes[i].rotation.x = w.spinAngle;
      if (this.wheelPivots[i]) {
        this.wheelPivots[i].position.y = this.baseWheelY + w.hubOffsetY;
        if (i < 2) this.wheelPivots[i].rotation.y = w.steerAngle;
      }
    }

    // Dual-filtered cobblestone / gravel / offroad surface rumble (zero eye strain!)
    const rum = this.rumble.update(this.inWater || this.wheelContacts === 0 ? 'asphalt' : surfaceKind, this.physics.vLong, dt);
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
    const speedKmh = this.speedKmh;
    const velHeading = speedKmh > 3 ? Math.atan2(this.velocity.x, this.velocity.z) : this.yaw;

    this.smokeTimer += dt;
    this.skidTimer += dt;
    let emitSmoke = false;
    let emitSkid = false;

    if (!this.inWater && speedKmh > 10) {
      for (let i = 0; i < 4; i++) {
        const w = this.physics.wheels[i];
        if (!w.isGrounded || w.combinedSlip <= 0.45) continue;
        const slipStrength = Math.min(1, (w.combinedSlip - 0.45) / 0.9);
        const [lx, lz] = wheelOffsets[i];
        const wx = this.position.x + this.tempRight.x * lx + this.tempForward.x * -lz;
        const wz = this.position.z + this.tempRight.z * lx + this.tempForward.z * -lz;
        const groundY = w.groundY + 0.028;

        if (this.smokeTimer >= 0.055) {
          this.spawnFX(
            wx,
            groundY + 0.08,
            wz,
            0xe6ebf2,
            0.16 + slipStrength * 0.16,
            0.62 + slipStrength * 0.25,
            1.15 + slipStrength * 0.85,
            0.45,
          );
          emitSmoke = true;
        }
        if (this.skidTimer >= 0.028) {
          this.spawnSkid(wx, groundY, wz, velHeading);
          emitSkid = true;
        }
      }
    }
    if (emitSmoke || this.smokeTimer >= 0.06) this.smokeTimer = 0;
    if (emitSkid || this.skidTimer >= 0.035) this.skidTimer = 0;

    for (let i = this.fxPool.length - 1; i >= 0; i--) {
      const p = this.fxPool[i];
      p.age += dt;
      if (p.age >= p.life) {
        this.effectsGroup.remove(p.obj);
        p.mat.dispose();
        this.fxPool.splice(i, 1);
        continue;
      }
      const t = p.age / p.life;
      p.obj.position.addScaledVector(p.vel, dt);
      if (p.isSpark) {
        p.vel.y -= 9.8 * dt;
        p.obj.scale.setScalar(0.25 * (1 - t));
      } else {
        p.obj.scale.setScalar(p.startScale + t * p.expand);
      }
      p.mat.opacity = p.startOpacity * (1 - t);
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
      if (s.age > 14) {
        this.effectsGroup.remove(s.mesh);
        this.skidPool.splice(i, 1);
      }
    }
  }

  private spawnFX(x: number, y: number, z: number, colorHex: number, opacity: number, life: number, expand: number, vy = 1.0, isSpark = false): void {
    if (this.fxPool.length >= MAX_FX) {
      const oldest = this.fxPool.shift();
      if (oldest) {
        this.effectsGroup.remove(oldest.obj);
        oldest.mat.dispose();
      }
    }
    if (isSpark) {
      const mat = new THREE.MeshBasicMaterial({ color: colorHex, transparent: true, opacity, depthWrite: false });
      const mesh = new THREE.Mesh(this.fxGeo, mat);
      mesh.position.set(x + (Math.random() - 0.5) * 0.2, y, z + (Math.random() - 0.5) * 0.2);
      this.effectsGroup.add(mesh);
      this.fxPool.push({
        obj: mesh,
        mat,
        vel: new THREE.Vector3((Math.random() - 0.5) * 5.5, vy + Math.random() * 1.4, (Math.random() - 0.5) * 5.5),
        age: 0,
        life,
        startScale: 0.25,
        expand,
        startOpacity: opacity,
        isSpark: true,
      });
    } else {
      const mat = new THREE.SpriteMaterial({
        map: this.smokeTex,
        color: colorHex,
        transparent: true,
        opacity,
        depthWrite: false,
      });
      const sprite = new THREE.Sprite(mat);
      sprite.position.set(x + (Math.random() - 0.5) * 0.24, y, z + (Math.random() - 0.5) * 0.24);
      const startScale = 0.72;
      sprite.scale.setScalar(startScale);
      this.effectsGroup.add(sprite);
      this.fxPool.push({
        obj: sprite,
        mat,
        vel: new THREE.Vector3((Math.random() - 0.5) * 1.1, vy + Math.random() * 0.55, (Math.random() - 0.5) * 1.1),
        age: 0,
        life,
        startScale,
        expand,
        startOpacity: opacity,
        isSpark: false,
      });
    }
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

  private spawnSkid(x: number, y: number, z: number, velHeading: number): void {
    if (this.skidPool.length >= MAX_SKIDS) {
      const oldest = this.skidPool.shift();
      if (oldest) this.effectsGroup.remove(oldest.mesh);
    }
    const mesh = new THREE.Mesh(this.skidGeo, this.skidMat);
    mesh.position.set(x, y, z);
    mesh.rotation.y = velHeading;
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
      this.baseWheelY = cfg.wheelRadius + 0.01;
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

    this.baseWheelY = cfg.wheelRadius;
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
    for (const p of this.fxPool) { this.effectsGroup.remove(p.obj); p.mat.dispose(); }
    this.fxPool.length = 0;
    for (const r of this.foamRings) { this.effectsGroup.remove(r.mesh); (r.mesh.material as THREE.Material).dispose(); }
    this.foamRings.length = 0;
    for (const s of this.skidPool) this.effectsGroup.remove(s.mesh);
    this.skidPool.length = 0;
  }

  public dispose(): void {
    this.clearEffects();
    this.fxGeo.dispose();
    this.smokeTex.dispose();
    this.foamGeo.dispose();
    this.skidGeo.dispose();
    this.skidMat.dispose();
    this.plateTexture.dispose();
    this.activeRigDispose?.();
  }
}
