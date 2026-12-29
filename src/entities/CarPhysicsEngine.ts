import type { DriveSurfaceKind } from './RoadRumble';

export type DrivetrainMode = 'drift' | 'rwd' | 'fwd' | 'awd';

export interface DrivetrainConfig {
  mode: DrivetrainMode;
  label: string;
  frontTorqueSplit: number;
  rearTorqueSplit: number;
  frontGripBias: number;
  rearGripBias: number;
  lsdLocking: number;
}

export const DRIVETRAIN_CONFIGS: Record<DrivetrainMode, DrivetrainConfig> = {
  drift: {
    mode: 'drift',
    label: 'Sport Drift (25/75)',
    frontTorqueSplit: 0.25,
    rearTorqueSplit: 0.75,
    frontGripBias: 1.04,
    rearGripBias: 0.90,
    lsdLocking: 44,
  },
  rwd: {
    mode: 'rwd',
    label: 'RWD Drift (0/100)',
    frontTorqueSplit: 0.0,
    rearTorqueSplit: 1.0,
    frontGripBias: 1.05,
    rearGripBias: 0.88,
    lsdLocking: 52,
  },
  fwd: {
    mode: 'fwd',
    label: 'Stock FWD (100/0)',
    frontTorqueSplit: 1.0,
    rearTorqueSplit: 0.0,
    frontGripBias: 0.98,
    rearGripBias: 1.04,
    lsdLocking: 18,
  },
  awd: {
    mode: 'awd',
    label: 'Rally AWD (45/55)',
    frontTorqueSplit: 0.45,
    rearTorqueSplit: 0.55,
    frontGripBias: 1.02,
    rearGripBias: 0.96,
    lsdLocking: 40,
  },
};

export interface WheelPhysicsState {
  id: 0 | 1 | 2 | 3; // 0: FL, 1: FR, 2: RL, 3: RR
  isFront: boolean;
  rx: number;        // lateral offset (+ = right, - = left)
  rf: number;        // longitudinal offset (+ = front, - = rear)
  omega: number;     // angular velocity (rad/s, + = forward spin)
  spinAngle: number; // visual wheel X rotation (rad)
  steerAngle: number; // + = LEFT, - = RIGHT (rad)
  compression: number;
  prevCompression: number;
  hubOffsetY: number;
  normalLoadFz: number;
  slipRatio: number;
  slipAngle: number;
  combinedSlip: number;
  isGrounded: boolean;
  groundY: number;
  locked: boolean;
}

export interface PhysicsStepInput {
  dt: number;
  throttle: number; // -1..1 (W = +1, S = -1)
  steer: number;    // -1..1 (A = -1, D = +1)
  handbrake: boolean;
  nitro: boolean;
  hasDriver: boolean;
  engineStalled: boolean;
  inWater: boolean;
  manualShifting: boolean;
  surfaceKind: DriveSurfaceKind;
  wetness: number;
  massKg: number;
  wheelRadius: number;
  wheelBase: number;
  trackWidth: number;
  topSpeedKmh: number;
  groundNormalY: number;
  slopeSin: number; // + = uphill, - = downhill
  wheelProbes: Array<{ grounded: boolean; groundY: number; mountWorldY: number }>;
  chassisY: number;
}

const FIXED_DT = 1 / 120;
const MAX_SUBSTEPS = 8;
const GRAVITY = 9.81;
const AIR_RHO = 1.225;
const CD_AREA = 0.31 * 2.15;
const ROLL_RESIST_COEFF = 0.013;
const IDLE_RPM = 900;
const REDLINE_RPM = 6800;
const FINAL_DRIVE = 3.86;
const GEAR_RATIOS = [-3.55, 0, 3.82, 2.24, 1.54, 1.15, 0.90]; // 0=R, 1=N, 2..6 = 1st..5th
const WHEEL_INERTIA = 1.45; // kg·m² (includes drivetrain reflected inertia)

// 4-Corner suspension constants
const REST_LENGTH = 0.34;
const MAX_TRAVEL = 0.20;
const K_SPRING = 24000;
const C_BUMP = 2100;
const C_REBOUND = 2700;
const K_ARB_F = 11000;
const K_ARB_R = 9500;
const CG_HEIGHT = 0.50;

/**
 * Tuned 1.4 T-Jet hatchback torque curve peaking ~215 Nm across 2,600–5,200 RPM
 * so holding wheelspin and initiating effortless drifts feels punchy & natural.
 */
function tunedEngineTorqueNm(rpm: number): number {
  const r = Math.max(IDLE_RPM, Math.min(REDLINE_RPM, rpm));
  if (r < 2600) {
    return 145 + ((r - IDLE_RPM) / (2600 - IDLE_RPM)) * 70;
  }
  if (r <= 5200) {
    const mid = (r - 3900) / 1300;
    return 215 - mid * mid * 10;
  }
  const drop = (r - 5200) / (REDLINE_RPM - 5200);
  return Math.max(122, 205 - drop * 78);
}

function getBaseSurfaceMu(surface: DriveSurfaceKind, wetness: number, inWater: boolean): number {
  if (inWater) return 0.34;
  switch (surface) {
    case 'asphalt':
      return 1.08 - Math.max(0, Math.min(1, wetness)) * 0.30; // 1.08 dry -> 0.78 wet
    case 'cobblestone':
      return 0.88 - Math.max(0, Math.min(1, wetness)) * 0.20;
    case 'gravel':
      return 0.72;
    case 'offroad':
      return 0.64;
  }
}

/**
 * Pacejka Magic Formula (normalized so peak = D).
 * Front tires: crisp bite & predictable counter-steer (E = 0.32).
 * Rear tires: smooth progressive plateau past peak slip (E = -0.20) for silky drifts!
 */
function magicFormula(normSlip: number, isFront: boolean): number {
  const B = isFront ? 1.48 : 1.32;
  const C = isFront ? 1.52 : 1.38;
  const D = isFront ? 1.08 : 1.00;
  const E = isFront ? 0.32 : -0.20;
  const bx = B * normSlip;
  return D * Math.sin(C * Math.atan(bx - E * (bx - Math.atan(bx))));
}

export class CarPhysicsEngine {
  public drivetrainMode: DrivetrainMode = 'drift';

  // Core rigid-body planar & rotational state (exact right-handed Three.js frame)
  public yaw = 0;
  public yawRate = 0;
  public vLong = 0; // + = forward
  public vLat = 0;  // + = right

  // Powertrain state
  public engineRpm = IDLE_RPM;
  public gearIndex = 2; // 0=R, 1=N, 2..6 = 1st..5th
  public shiftTimer = 0;
  public throttleLoad = 0;
  public brakingActive = false;
  public reversingActive = false;
  public exhaustPopTriggered = false;

  // Derived chassis attitude & drift telemetry
  public driftAngleRad = 0;
  public driftAngleDeg = 0;
  public velocityYaw = 0;
  public tireSlipIntensity = 0;
  public isDrifting = false;
  public centerSteerAngle = 0; // + = LEFT
  public bodyPitchOffset = 0;
  public bodyRollOffset = 0;
  public longAccelSmoothed = 0;
  public latAccelSmoothed = 0;
  public wheelContacts = 4;

  // 4 independent wheels (FL, FR, RL, RR)
  public readonly wheels: [WheelPhysicsState, WheelPhysicsState, WheelPhysicsState, WheelPhysicsState];

  private accumulator = 0;
  private steerSmoothed = 0;
  private prevThrottle = 0;
  private popCooldown = 0;

  constructor(wheelBase = 2.51, trackWidth = 1.47) {
    const lf = wheelBase * 0.44; // 56F/44R sport Punto weight bias
    const lr = wheelBase * 0.56;
    const hw = trackWidth * 0.5;
    const makeWheel = (id: 0 | 1 | 2 | 3, isFront: boolean, rx: number, rf: number): WheelPhysicsState => ({
      id,
      isFront,
      rx,
      rf,
      omega: 0,
      spinAngle: 0,
      steerAngle: 0,
      compression: 0.08,
      prevCompression: 0.08,
      hubOffsetY: 0,
      normalLoadFz: 2770,
      slipRatio: 0,
      slipAngle: 0,
      combinedSlip: 0,
      isGrounded: true,
      groundY: 0,
      locked: false,
    });
    this.wheels = [
      makeWheel(0, true, -hw, lf),   // FL
      makeWheel(1, true, hw, lf),    // FR
      makeWheel(2, false, -hw, -lr), // RL
      makeWheel(3, false, hw, -lr),  // RR
    ];
  }

  public reset(yaw = 0, groundY = 0): void {
    this.yaw = yaw;
    this.yawRate = 0;
    this.vLong = 0;
    this.vLat = 0;
    this.engineRpm = IDLE_RPM;
    this.gearIndex = 2;
    this.shiftTimer = 0;
    this.throttleLoad = 0;
    this.brakingActive = false;
    this.reversingActive = false;
    this.exhaustPopTriggered = false;
    this.driftAngleRad = 0;
    this.driftAngleDeg = 0;
    this.velocityYaw = yaw;
    this.tireSlipIntensity = 0;
    this.isDrifting = false;
    this.centerSteerAngle = 0;
    this.bodyPitchOffset = 0;
    this.bodyRollOffset = 0;
    this.longAccelSmoothed = 0;
    this.latAccelSmoothed = 0;
    this.accumulator = 0;
    this.steerSmoothed = 0;
    this.prevThrottle = 0;
    this.popCooldown = 0;
    for (const w of this.wheels) {
      w.omega = 0;
      w.spinAngle = 0;
      w.steerAngle = 0;
      w.compression = 0.08;
      w.prevCompression = 0.08;
      w.hubOffsetY = 0;
      w.slipRatio = 0;
      w.slipAngle = 0;
      w.combinedSlip = 0;
      w.isGrounded = true;
      w.groundY = groundY;
      w.locked = false;
    }
  }

  /** Syncs external collision deflection back into the 120 Hz physics state. */
  public syncFromWorldVelocity(vx: number, vz: number, yawRateDelta = 0): void {
    const fwdX = -Math.sin(this.yaw);
    const fwdZ = -Math.cos(this.yaw);
    const rightX = Math.cos(this.yaw);
    const rightZ = -Math.sin(this.yaw);
    this.vLong = vx * fwdX + vz * fwdZ;
    this.vLat = vx * rightX + vz * rightZ;
    this.yawRate += yawRateDelta;
    this.yawRate = Math.max(-4.5, Math.min(4.5, this.yawRate));
  }

  public shiftUp(): void {
    if (this.gearIndex < GEAR_RATIOS.length - 1) {
      if (this.engineRpm > 5100 && this.popCooldown <= 0) {
        this.exhaustPopTriggered = true;
        this.popCooldown = 0.35;
      }
      this.gearIndex++;
      this.shiftTimer = 0.14;
    }
  }

  public shiftDown(): void {
    if (this.gearIndex > 0) {
      this.gearIndex--;
      this.shiftTimer = 0.14;
    }
  }

  public step(inp: PhysicsStepInput): { vx: number; vz: number } {
    this.exhaustPopTriggered = false;
    if (this.popCooldown > 0) this.popCooldown = Math.max(0, this.popCooldown - inp.dt);

    // Update wheel geometry in case vehicle style changed (SUV / Coupe / Punto)
    const lf = inp.wheelBase * 0.44;
    const lr = inp.wheelBase * 0.56;
    const hw = inp.trackWidth * 0.5;
    this.wheels[0].rx = -hw; this.wheels[0].rf = lf;
    this.wheels[1].rx = hw;  this.wheels[1].rf = lf;
    this.wheels[2].rx = -hw; this.wheels[2].rf = -lr;
    this.wheels[3].rx = hw;  this.wheels[3].rf = -lr;

    this.accumulator = Math.min(this.accumulator + inp.dt, FIXED_DT * MAX_SUBSTEPS);
    let steps = 0;
    while (this.accumulator >= FIXED_DT && steps < MAX_SUBSTEPS) {
      this.stepSubstep(FIXED_DT, inp);
      this.accumulator -= FIXED_DT;
      steps++;
    }

    const fwdX = -Math.sin(this.yaw);
    const fwdZ = -Math.cos(this.yaw);
    const rightX = Math.cos(this.yaw);
    const rightZ = -Math.sin(this.yaw);
    const vx = fwdX * this.vLong + rightX * this.vLat;
    const vz = fwdZ * this.vLong + rightZ * this.vLat;
    const horizSpeed = Math.hypot(vx, vz);
    this.velocityYaw = horizSpeed > 3.0 ? Math.atan2(-vx, -vz) : this.yaw;

    return { vx, vz };
  }

  private stepSubstep(h: number, inp: PhysicsStepInput): void {
    const dtCfg = DRIVETRAIN_CONFIGS[this.drivetrainMode];
    const mass = inp.massKg || 1130;
    const R = inp.wheelRadius || 0.31;
    const izz = mass * 1.42;
    const baseMu = getBaseSurfaceMu(inp.surfaceKind, inp.wetness, inp.inWater);

    // 1. Suspension compression & Anti-Roll Bar loads
    const staticFz = mass * GRAVITY;
    const staticCompF = (staticFz * 0.56 * 0.5) / K_SPRING;
    const staticCompR = (staticFz * 0.44 * 0.5) / K_SPRING;

    let groundedCount = 0;
    const suspForce: [number, number, number, number] = [0, 0, 0, 0];
    for (let i = 0; i < 4; i++) {
      const w = this.wheels[i];
      const probe = inp.wheelProbes[i];
      w.isGrounded = Boolean(probe?.grounded);
      if (probe?.grounded) {
        w.groundY = probe.groundY;
        const distToGround = probe.mountWorldY - probe.groundY - R;
        const rawComp = REST_LENGTH - distToGround;
        w.compression = Math.max(0, Math.min(MAX_TRAVEL, rawComp));
        groundedCount++;
      } else {
        w.groundY = inp.chassisY;
        w.compression = Math.max(0, w.compression - h * 1.2);
      }
      const vComp = (w.compression - w.prevCompression) / h;
      w.prevCompression = w.compression;
      const damp = vComp >= 0 ? C_BUMP : C_REBOUND;
      suspForce[i] = w.isGrounded ? Math.max(0, K_SPRING * w.compression + damp * vComp) : 0;

      // Smooth visual wheel hub travel inside wheel arch (±0.095m)
      const staticComp = w.isFront ? staticCompF : staticCompR;
      const targetHub = Math.max(-0.095, Math.min(0.095, (w.compression - staticComp) * 0.85));
      w.hubOffsetY += (targetHub - w.hubOffsetY) * Math.min(1, h * 26);
    }
    this.wheelContacts = groundedCount;

    // Anti-roll bars resist body roll & transfer lateral load crisply during drifting
    const arbF = (this.wheels[0].compression - this.wheels[1].compression) * K_ARB_F;
    const arbR = (this.wheels[2].compression - this.wheels[3].compression) * K_ARB_R;

    // Dynamic longitudinal & lateral weight transfer
    const dFzLong = (mass * this.longAccelSmoothed * CG_HEIGHT) / Math.max(1.5, inp.wheelBase);
    const dFzLat = (mass * this.latAccelSmoothed * CG_HEIGHT) / Math.max(1.0, inp.trackWidth);
    const fzFrontAxle = Math.max(900, staticFz * 0.56 - dFzLong);
    const fzRearAxle = Math.max(900, staticFz * 0.44 + dFzLong);
    const latFront = dFzLat * 0.54 + arbF * 0.14;
    const latRear = dFzLat * 0.46 + arbR * 0.14;

    this.wheels[0].normalLoadFz = Math.max(300, fzFrontAxle * 0.5 + latFront);
    this.wheels[1].normalLoadFz = Math.max(300, fzFrontAxle * 0.5 - latFront);
    this.wheels[2].normalLoadFz = Math.max(300, fzRearAxle * 0.5 + latRear);
    this.wheels[3].normalLoadFz = Math.max(300, fzRearAxle * 0.5 - latRear);

    // 2. Drift Angle + Natural Forza-Style Keyboard Steering with Caster Self-Alignment
    const absLong = Math.abs(this.vLong);
    const speedKmh = Math.hypot(this.vLong, this.vLat) * 3.6;
    const rawDriftAngle =
      this.vLong > 2.0 ? Math.atan2(this.vLat, Math.max(2.2, this.vLong)) : 0;
    this.driftAngleRad = rawDriftAngle;
    this.driftAngleDeg = (rawDriftAngle * 180) / Math.PI;

    const rawPlayerSteer = inp.hasDriver && !inp.engineStalled ? -inp.steer : 0; // + = LEFT
    const steerRate = Math.abs(rawPlayerSteer) > Math.abs(this.steerSmoothed) ? 8.5 : 10.5;
    this.steerSmoothed += (rawPlayerSteer - this.steerSmoothed) * Math.min(1, h * steerRate);

    // Speed-sensitive lock: 38° city -> 15° highway -> smoothly unlocks up to 46° mid-drift!
    const baseLockDeg = 38 + (15 - 38) * Math.min(1, Math.max(0, (speedKmh - 25) / 125));
    const slidingBoost = this.vLong > 5.0 ? Math.min(1, Math.max(0, (Math.abs(rawDriftAngle) - 0.08) / 0.30)) : 0;
    const maxLockDeg = baseLockDeg + (46 - baseLockDeg) * slidingBoost;
    const maxLockRad = (maxLockDeg * Math.PI) / 180;

    // Natural caster counter-steer: releasing A/D lets front wheels track velocity and catch slides!
    const casterSteer =
      this.vLong > 5.0 && Math.abs(rawDriftAngle) > 0.08
        ? Math.max(-0.88, Math.min(0.88, -rawDriftAngle * 0.78))
        : 0;
    const combinedSteerNorm = Math.max(-1, Math.min(1, this.steerSmoothed + casterSteer * (1 - Math.abs(this.steerSmoothed) * 0.25)));
    this.centerSteerAngle = combinedSteerNorm * maxLockRad;

    // True Ackermann geometry on FL [0] and FR [1]
    if (Math.abs(this.centerSteerAngle) > 0.002) {
      const turnR = inp.wheelBase / Math.tan(Math.abs(this.centerSteerAngle));
      const inner = Math.atan(inp.wheelBase / Math.max(0.9, turnR - inp.trackWidth * 0.5));
      const outer = Math.atan(inp.wheelBase / (turnR + inp.trackWidth * 0.5));
      if (this.centerSteerAngle > 0) {
        // Turning LEFT: FL is inner, FR is outer
        this.wheels[0].steerAngle = inner;
        this.wheels[1].steerAngle = outer;
      } else {
        // Turning RIGHT: FR is inner, FL is outer
        this.wheels[0].steerAngle = -outer;
        this.wheels[1].steerAngle = -inner;
      }
    } else {
      this.wheels[0].steerAngle = 0;
      this.wheels[1].steerAngle = 0;
    }
    this.wheels[2].steerAngle = 0;
    this.wheels[3].steerAngle = 0;

    // 3. Gearbox & Engine RPM (holds gear cleanly during active drift!)
    if (this.shiftTimer > 0) this.shiftTimer = Math.max(0, this.shiftTimer - h);

    const throttleCmd = inp.hasDriver && !inp.engineStalled ? Math.max(0, inp.throttle) : 0;
    const reverseCmd = inp.hasDriver && !inp.engineStalled ? Math.max(0, -inp.throttle) : 0;

    // Exhaust pop on lift-off from high RPM while drifting!
    if (
      this.prevThrottle > 0.5 &&
      throttleCmd < 0.15 &&
      this.engineRpm > 4600 &&
      this.isDrifting &&
      this.popCooldown <= 0
    ) {
      this.exhaustPopTriggered = true;
      this.popCooldown = 0.4;
    }
    this.prevThrottle = throttleCmd;

    let activeRatio = GEAR_RATIOS[this.gearIndex] ?? 3.82;
    let drivenOmegaSum = 0;
    let drivenWeightSum = 0;
    for (const w of this.wheels) {
      const split = w.isFront ? dtCfg.frontTorqueSplit : dtCfg.rearTorqueSplit;
      if (split > 0.01) {
        drivenOmegaSum += Math.abs(w.omega) * split;
        drivenWeightSum += split;
      }
    }
    const avgDrivenOmega = drivenWeightSum > 0 ? drivenOmegaSum / drivenWeightSum : absLong / R;

    if (!inp.manualShifting && inp.hasDriver && !inp.engineStalled) {
      if (reverseCmd > 0.1 && this.vLong < 0.8) this.gearIndex = 0;
      else if (throttleCmd > 0.1 && this.vLong < -0.8) this.gearIndex = 2;
      else if (this.gearIndex < 2 && throttleCmd >= 0 && this.vLong >= -0.3) this.gearIndex = 2;

      if (this.gearIndex >= 2 && this.shiftTimer <= 0) {
        // Use ACTUAL ground wheel speed for automatic shift points so wheelspin/drifts
        // NEVER cause 1st<->2nd gear hunting while engineRpm still revs freely!
        const groundOmega = absLong / R;
        const estRpm = (groundOmega * Math.abs(GEAR_RATIOS[this.gearIndex]) * FINAL_DRIVE * 60) / (Math.PI * 2);
        const upshiftRpm = this.isDrifting ? 6450 : 6050;
        const downshiftRpm = this.isDrifting ? 3400 : 2500;
        if (estRpm > upshiftRpm && this.gearIndex < 6) {
          if (estRpm > 5100 && this.popCooldown <= 0) {
            this.exhaustPopTriggered = true;
            this.popCooldown = 0.35;
          }
          this.gearIndex++;
          this.shiftTimer = 0.08;
        } else if (estRpm < downshiftRpm && this.gearIndex > 2 && inp.slopeSin > -0.05) {
          this.gearIndex--;
          this.shiftTimer = 0.08;
        } else if (inp.slopeSin > 0.06 && estRpm < 3300 && this.gearIndex > 2 && throttleCmd > 0.3) {
          this.gearIndex--;
          this.shiftTimer = 0.08;
        }
      }
      activeRatio = GEAR_RATIOS[this.gearIndex] ?? 3.82;
    }

    // Clutch slip below 12 km/h so launches rev smoothly with strong low-end torque
    const clutchSlipRpm = speedKmh < 12 && (throttleCmd > 0.1 || reverseCmd > 0.1) ? 2350 * Math.max(throttleCmd, reverseCmd) : 0;
    const rawWheelRpm = (avgDrivenOmega * Math.abs(activeRatio) * FINAL_DRIVE * 60) / (Math.PI * 2);
    const targetRpm = inp.engineStalled
      ? 0
      : Math.max(
          IDLE_RPM + Math.max(throttleCmd, reverseCmd) * 1600,
          clutchSlipRpm,
          Math.min(REDLINE_RPM, rawWheelRpm),
        );
    this.engineRpm += (targetRpm - this.engineRpm) * Math.min(1, h * (this.shiftTimer > 0 ? 6 : 12));

    // Determine engine drive, foot brake, and reverse commands
    let engineDriveTorque = 0;
    let footBrakeRatio = 0;
    this.brakingActive = false;
    this.reversingActive = false;
    const boostMult = inp.nitro ? 1.48 : 1.0;

    if (inp.hasDriver && !inp.engineStalled) {
      if (this.gearIndex === 0) {
        if (this.vLong > 0.5 && reverseCmd > 0.05) {
          footBrakeRatio = reverseCmd;
          this.brakingActive = true;
        } else if (reverseCmd > 0.05) {
          engineDriveTorque = -tunedEngineTorqueNm(this.engineRpm) * Math.abs(GEAR_RATIOS[0]) * FINAL_DRIVE * 0.72 * reverseCmd;
          this.reversingActive = true;
        } else if (throttleCmd > 0.05) {
          footBrakeRatio = throttleCmd;
          this.brakingActive = true;
        }
      } else if (this.gearIndex >= 2) {
        if (reverseCmd > 0.05 && this.vLong > 0.35) {
          footBrakeRatio = reverseCmd;
          this.brakingActive = true;
        } else if (reverseCmd > 0.05 && this.vLong <= 0.35) {
          if (!inp.manualShifting && reverseCmd > 0.25) this.gearIndex = 0;
          engineDriveTorque = -tunedEngineTorqueNm(this.engineRpm) * 3.55 * FINAL_DRIVE * 0.55 * reverseCmd;
          this.reversingActive = true;
        } else if (throttleCmd > 0.05 && this.shiftTimer <= 0) {
          // Slightly stronger launch/drift torque multiplier for crisp playful feel
          engineDriveTorque = tunedEngineTorqueNm(this.engineRpm) * Math.abs(activeRatio) * FINAL_DRIVE * 0.94 * throttleCmd * boostMult;
        }
      }
    }
    this.throttleLoad = Math.max(throttleCmd, this.reversingActive ? reverseCmd : 0);

    if (inp.handbrake) this.brakingActive = true;

    // 4. Independent 4-Wheel Combined-Slip Pacejka Forces & Angular Dynamics
    let sumFLong = -mass * GRAVITY * inp.slopeSin - 0.5 * AIR_RHO * CD_AREA * this.vLong * Math.abs(this.vLong);
    let sumFLat = 0;
    let yawTorque = 0;
    let maxSlip = 0;

    for (let i = 0; i < 4; i++) {
      const w = this.wheels[i];
      const delta = w.steerAngle;
      const cosD = Math.cos(delta);
      const sinD = Math.sin(delta);

      // Exact wheel contact velocity in car (fwd, right) frame:
      const vLongW = this.vLong + this.yawRate * w.rx;
      const vLatW = this.vLat - this.yawRate * w.rf;

      // Exact wheel steered frame (delta > 0 = LEFT):
      const vWheelFwd = vLongW * cosD - vLatW * sinD;
      const vWheelRight = vLongW * sinD + vLatW * cosD;

      // Drivetrain torque split (0.5 per wheel on front/rear axle) + LSD coupling across axle
      const axleSplit = w.isFront ? dtCfg.frontTorqueSplit : dtCfg.rearTorqueSplit;
      const wheelDriveTq = engineDriveTorque * axleSplit * 0.5;
      const sibling = this.wheels[w.isFront ? (i === 0 ? 1 : 0) : (i === 2 ? 3 : 2)];
      const lsdTq = axleSplit > 0.01 ? dtCfg.lsdLocking * (sibling.omega - w.omega) : 0;

      // Engine braking when off-throttle
      const engineBrakeTq =
        axleSplit > 0.01 && Math.abs(engineDriveTorque) < 1 && !inp.handbrake
          ? -Math.sign(w.omega) * (6 + this.engineRpm * 0.008)
          : 0;

      // Foot brake (70F/30R) with ABS modulation if wheel starts locking (kappa < -0.17)
      let brakeTq = 0;
      if (footBrakeRatio > 0.02) {
        const absCut = speedKmh > 14 && w.slipRatio < -0.17 ? 0.35 : 1.0;
        const maxBrake = w.isFront ? 1450 : 620;
        brakeTq = maxBrake * footBrakeRatio * absCut;
      }

      // Handbrake locks ONLY rear wheels [2, 3] hard (2600 Nm)!
      const isHandbrakeWheel = !w.isFront && inp.handbrake && inp.hasDriver && !inp.engineStalled;
      if (isHandbrakeWheel) brakeTq = 2600;
      w.locked = isHandbrakeWheel || (footBrakeRatio > 0.85 && Math.abs(w.omega) < 0.6 && speedKmh > 10);

      if (!w.isGrounded) {
        // Free-spinning airborne wheel
        w.omega += ((wheelDriveTq + lsdTq + engineBrakeTq) / WHEEL_INERTIA) * h;
        if (brakeTq > 0) {
          const decel = (brakeTq / WHEEL_INERTIA) * h;
          w.omega = Math.abs(w.omega) <= decel ? 0 : w.omega - Math.sign(w.omega) * decel;
        }
        w.omega = Math.max(-65, Math.min(200, w.omega));
        w.spinAngle -= w.omega * h;
        w.slipRatio = 0;
        w.slipAngle = 0;
        w.combinedSlip = 0;
        continue;
      }

      // Compute longitudinal slip ratio (kappa) & lateral slip angle (alpha)
      const rimSpeed = w.omega * R;
      const denomLong = Math.max(1.8, Math.abs(vWheelFwd), Math.abs(rimSpeed));
      const kappa = Math.max(-1, Math.min(1, (rimSpeed - vWheelFwd) / denomLong));
      const alpha = Math.atan2(vWheelRight, Math.max(1.5, Math.abs(vWheelFwd)));
      w.slipRatio = kappa;
      w.slipAngle = alpha;

      // Normalized combined slip (true friction ellipse!)
      const sx = kappa / 0.14;
      const sy = alpha / (w.isFront ? 0.15 : 0.19);
      const s = Math.hypot(sx, sy);
      w.combinedSlip = s;

      // Low-speed smooth deadzone damping so car parks dead still on slopes without jitter!
      let fxW = 0;
      let fyW = 0;
      const axleGripBias = w.isFront ? dtCfg.frontGripBias : dtCfg.rearGripBias;
      const hbGripDrop = isHandbrakeWheel ? 0.72 : 1.0;
      const muWheel = baseMu * axleGripBias * hbGripDrop;

      if (Math.hypot(vWheelFwd, vWheelRight) < 0.35 && Math.abs(engineDriveTorque) < 1 && (footBrakeRatio > 0.05 || inp.handbrake || Math.abs(inp.slopeSin) < 0.05)) {
        fxW = 0;
        fyW = 0;
      } else if (s > 1e-4) {
        const mf = magicFormula(Math.min(2.4, s), w.isFront);
        const fMag = mf * muWheel * w.normalLoadFz;
        fxW = (sx / s) * fMag;
        fyW = -(sy / s) * fMag;
      }

      // Slight rolling resistance
      fxW -= Math.sign(vWheelFwd) * ROLL_RESIST_COEFF * w.normalLoadFz * (Math.abs(vWheelFwd) > 0.05 ? 1 : 0);

      // Rotate tire force back to car (fwd, right) frame:
      const fxCar = fxW * cosD + fyW * sinD;
      const fyCar = -fxW * sinD + fyW * cosD;

      sumFLong += fxCar;
      sumFLat += fyCar;
      yawTorque += w.rx * fxCar - w.rf * fyCar;

      // Normalize slip ratio cleanly so launching never spikes to infinite omega
      const isLaunchGear = this.gearIndex === 2 && speedKmh < 35 && !inp.handbrake;
      const effDriveTq = isLaunchGear ? wheelDriveTq * 0.82 : wheelDriveTq;
      // Integrate independent wheel angular velocity (omega)
      const netDriveTq = effDriveTq + lsdTq + engineBrakeTq - fxW * R;
      w.omega += (netDriveTq / WHEEL_INERTIA) * h;

      if (brakeTq > 0) {
        const brakeStep = (brakeTq / WHEEL_INERTIA) * h;
        if (Math.abs(w.omega) <= brakeStep) w.omega = 0;
        else w.omega -= Math.sign(w.omega) * brakeStep;
      }
      // Cap wheelspin to ~2.1× ground speed when not airborne (prevents runaway rim speed!)
      const maxSpinOmega = Math.max(24, (absLong / R) * 1.95 + 14);
      w.omega = Math.max(-55, Math.min(maxSpinOmega, w.omega));
      w.spinAngle -= w.omega * h;

      if (w.combinedSlip > maxSlip && speedKmh > 6) maxSlip = w.combinedSlip;
    }

    // 5. Rotating-frame rigid-body integration (exact signs!)
    const prevLong = this.vLong;
    this.vLong += (sumFLong / mass - this.vLat * this.yawRate) * h;
    this.vLat += (sumFLat / mass + this.vLong * this.yawRate) * h;
    this.yawRate += (yawTorque / izz) * h;

    // Hydrodynamic water drag
    if (inp.inWater) {
      const wDrag = Math.max(0, 1 - (1.9 + absLong * 0.16) * h);
      this.vLong *= wDrag;
      this.vLat *= wDrag;
      this.yawRate *= wDrag;
    }

    // Progressive drift-angle stability damping keeps keyboard slides in the Forza 28°-48° sweet spot!
    const absDriftRad = Math.abs(this.driftAngleRad);
    if (absDriftRad > 0.62 && this.vLong > 4.0) {
      const excess = absDriftRad - 0.62;
      this.yawRate *= Math.max(0, 1 - Math.min(8.5, excess * 6.5) * h);
    }
    this.yawRate *= Math.max(0, 1 - 0.65 * h);

    // Dead-stop hold when stopped & braking/idle on mild slope
    if (
      Math.hypot(this.vLong, this.vLat) < 0.25 &&
      Math.abs(engineDriveTorque) < 1 &&
      (this.brakingActive || !inp.hasDriver || Math.abs(inp.slopeSin) < 0.04)
    ) {
      this.vLong = 0;
      this.vLat = 0;
      this.yawRate = 0;
      for (const w of this.wheels) w.omega = 0;
    }

    // Clamp top speed safely
    const maxSpeedMs = (inp.nitro ? inp.topSpeedKmh * 1.25 : inp.topSpeedKmh) / 3.6;
    this.vLong = Math.max(-15, Math.min(maxSpeedMs, this.vLong));
    this.vLat = Math.max(-32, Math.min(32, this.vLat));
    this.yawRate = Math.max(-4.2, Math.min(4.2, this.yawRate));
    this.yaw += this.yawRate * h;

    // Smooth acceleration signals for dynamic weight transfer & visual body dive/roll
    const instLongA = Math.max(-12, Math.min(12, (this.vLong - prevLong) / h));
    const instLatA = Math.max(-12, Math.min(12, this.vLong * this.yawRate));
    this.longAccelSmoothed += (instLongA - this.longAccelSmoothed) * Math.min(1, h * 9);
    this.latAccelSmoothed += (instLatA - this.latAccelSmoothed) * Math.min(1, h * 9);

    this.bodyPitchOffset = Math.max(-0.06, Math.min(0.045, this.longAccelSmoothed * 0.0052));
    this.bodyRollOffset = Math.max(-0.085, Math.min(0.085, -this.latAccelSmoothed * 0.0072));

    // Normalized tire slip intensity (0..1) for audio screech & FX
    const normSlip = Math.max(0, Math.min(1, (maxSlip - 0.38) / 0.85));
    this.tireSlipIntensity += (normSlip - this.tireSlipIntensity) * Math.min(1, h * 14);
    this.isDrifting =
      !inp.inWater &&
      groundedCount >= 2 &&
      speedKmh >= 16 &&
      (Math.abs(this.driftAngleDeg) >= 10 || (inp.handbrake && speedKmh >= 18) || this.tireSlipIntensity > 0.45);
  }
}
