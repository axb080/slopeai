import * as THREE from 'three';
import { CollisionSystem } from '../world/CollisionSystem';

export type CameraMode = 'chase' | 'hood' | 'orbit' | 'photo';

const wrapAngle = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));

function stepSpringAngle(
  value: number,
  vel: number,
  target: number,
  dt: number,
  omega: number,
  zeta: number,
): [number, number] {
  const steps = Math.max(1, Math.ceil(dt / (1 / 90)));
  const h = dt / steps;
  let v = value;
  let u = vel;
  for (let i = 0; i < steps; i++) {
    const err = wrapAngle(target - v);
    u += (omega * omega * err - 2 * zeta * omega * u) * h;
    v = wrapAngle(v + u * h);
  }
  return [v, u];
}

export interface CameraFeelExtras {
  lookTarget?: number; // Q/E side glance in radians
  steer?: number;      // -1..1 for subtle corner lean
  rumbleBob?: number;
  rumbleRoll?: number;
  velocityYaw?: number; // world heading of velocity vector for drift follow
  driftAngle?: number;  // radians
}

export class CameraRig {
  public readonly camera: THREE.PerspectiveCamera;
  public mode: CameraMode = 'chase';
  public orbitYaw = 0;
  public orbitPitch = 0.28;
  public orbitDistance = 9.5;
  public angularSpeed = 0;

  // WorldHood-inspired 2nd-order spring chase feel
  private headingVel = 0;
  private lookAngle = 0;
  private lookVel = 0;
  private camRoll = 0;
  private shake = 0;
  private shakePhase = 0;
  private wallSwing = 0;
  private lastTargetPos = new THREE.Vector3();
  private hasLastTarget = false;

  // Photo mode free-fly state
  private photoPos = new THREE.Vector3();
  private photoYaw = 0;
  private photoPitch = 0;

  // Establishing / swoop-down state
  private isEstablishing = false;
  private isSwooping = false;
  private swoopProgress = 0;
  private swoopStartPos = new THREE.Vector3();
  private swoopStartLook = new THREE.Vector3();

  private currentPos = new THREE.Vector3(0, 120, 140);
  private currentLook = new THREE.Vector3(0, 0, 0);
  private lastForward = new THREE.Vector3(0, 0, -1);
  private tempVec = new THREE.Vector3();
  private tempDir = new THREE.Vector3();
  private desiredPos = new THREE.Vector3();
  private desiredLook = new THREE.Vector3();

  constructor(camera: THREE.PerspectiveCamera) {
    this.camera = camera;
  }

  public get activeYaw(): number {
    return this.mode === 'photo' ? this.photoYaw : this.orbitYaw;
  }

  public triggerShake(strength: number): void {
    this.shake = Math.max(this.shake, Math.min(1.0, Math.max(0, strength)));
  }

  public enterEstablishingView(target = new THREE.Vector3(0, 0, 0)): void {
    this.isEstablishing = true;
    this.isSwooping = false;
    this.shake = 0;
    this.headingVel = 0;
    this.wallSwing = 0;
    this.hasLastTarget = false;
    this.currentPos.set(target.x + 65, target.y + 125, target.z + 115);
    this.currentLook.copy(target);
    this.camera.position.copy(this.currentPos);
    this.camera.lookAt(this.currentLook);
  }

  public startSwoopDown(): void {
    this.isEstablishing = false;
    this.isSwooping = true;
    this.swoopProgress = 0;
    this.swoopStartPos.copy(this.camera.position);
    this.swoopStartLook.copy(this.currentLook);
  }

  public cycleMode(): CameraMode {
    const order: CameraMode[] = ['chase', 'hood', 'orbit'];
    if (this.mode === 'photo') {
      this.mode = 'chase';
      return this.mode;
    }
    const idx = (order.indexOf(this.mode) + 1) % order.length;
    this.mode = order[idx];
    return this.mode;
  }

  public enterPhotoMode(): void {
    if (this.mode === 'photo') return;
    this.mode = 'photo';
    this.photoPos.copy(this.camera.position);
    const euler = new THREE.Euler().setFromQuaternion(this.camera.quaternion, 'YXZ');
    this.photoYaw = euler.y;
    this.photoPitch = euler.x;
  }

  public exitPhotoMode(): void {
    if (this.mode !== 'photo') return;
    this.mode = 'chase';
  }

  public applyMouseLook(dx: number, dy: number): void {
    const sensitivity = 0.0042;
    if (this.mode === 'photo') {
      this.photoYaw -= dx * sensitivity;
      this.photoPitch = THREE.MathUtils.clamp(this.photoPitch - dy * sensitivity, -1.35, 1.35);
    } else {
      this.orbitYaw -= dx * sensitivity;
      this.headingVel = 0;
      this.orbitPitch = THREE.MathUtils.clamp(this.orbitPitch + dy * sensitivity, -0.1, 1.15);
    }
  }

  public applyWheelZoom(deltaY: number): void {
    this.orbitDistance = THREE.MathUtils.clamp(this.orbitDistance + deltaY * 0.012, 4.5, 28);
  }

  public shiftOrigin(delta: THREE.Vector3): void {
    this.currentPos.sub(delta);
    this.currentLook.sub(delta);
    this.photoPos.sub(delta);
    this.swoopStartPos.sub(delta);
    this.swoopStartLook.sub(delta);
    this.lastTargetPos.sub(delta);
    this.camera.position.sub(delta);
  }

  public update(
    dt: number,
    targetPos: THREE.Vector3,
    targetYaw: number,
    inVehicle: boolean,
    speedKmh: number,
    collision: CollisionSystem,
    photoInput?: { forward: number; right: number; up: number; sprint: boolean },
    extras?: CameraFeelExtras,
  ): void {
    if (this.isEstablishing) {
      const angle = performance.now() * 0.00018;
      this.currentPos.set(
        targetPos.x + Math.cos(angle) * 118,
        targetPos.y + 120,
        targetPos.z + Math.sin(angle) * 118,
      );
      this.currentLook.lerp(targetPos, Math.min(1, dt * 4));
      this.camera.position.copy(this.currentPos);
      this.camera.lookAt(this.currentLook);
      this.updateAngularSpeed(dt);
      return;
    }

    if (this.mode === 'photo' && photoInput) {
      const speed = photoInput.sprint ? 36 : 12;
      const forward = this.tempVec.set(0, 0, -1).applyEuler(new THREE.Euler(this.photoPitch, this.photoYaw, 0, 'YXZ'));
      const right = this.tempDir.set(1, 0, 0).applyEuler(new THREE.Euler(0, this.photoYaw, 0, 'YXZ'));
      this.photoPos.addScaledVector(forward, photoInput.forward * speed * dt);
      this.photoPos.addScaledVector(right, photoInput.right * speed * dt);
      this.photoPos.y += photoInput.up * speed * dt;
      const gHit = collision.raycastGround(this.photoPos.x, this.photoPos.y + 40, this.photoPos.z, 90, false);
      const minY = (gHit ? gHit.point.y : 0) + 0.8;
      if (this.photoPos.y < minY) this.photoPos.y = minY;
      this.camera.position.copy(this.photoPos);
      this.camera.rotation.set(this.photoPitch, this.photoYaw, 0, 'YXZ');
      this.updateAngularSpeed(dt);
      return;
    }

    // Snap immediately on teleport (>25m jump)
    if (this.hasLastTarget && targetPos.distanceTo(this.lastTargetPos) > 25) {
      this.orbitYaw = targetYaw;
      this.headingVel = 0;
      this.shake = 0;
      this.wallSwing = 0;
    }
    this.lastTargetPos.copy(targetPos);
    this.hasLastTarget = true;

    // Smooth speed FOV surge (58 -> 68 deg; slightly wider under nitro)
    const speedT = Math.min(1, Math.max(0, speedKmh / 180));
    const smoothT = speedT * speedT * (3 - 2 * speedT);
    const targetFov = inVehicle ? 58 + smoothT * 10 : 58;
    if (Math.abs(this.camera.fov - targetFov) > 0.05) {
      this.camera.fov += (targetFov - this.camera.fov) * (1 - Math.exp(-dt * 4.5));
      this.camera.updateProjectionMatrix();
    }

    // Damped collision camera shake
    this.shake *= Math.exp(-dt * 5.5);
    if (this.shake < 0.004) this.shake = 0;
    this.shakePhase += dt * 31;

    // Critically damped Q/E side glance
    const lookTarget = this.mode !== 'photo' ? (extras?.lookTarget ?? 0) : 0;
    [this.lookAngle, this.lookVel] = stepSpringAngle(this.lookAngle, this.lookVel, lookTarget, dt, 7.5, 1.0);

    // Subtle corner turn-in camera roll (±2 deg)
    const steer = extras?.steer ?? 0;
    const rollTarget = this.mode === 'chase' && inVehicle
      ? THREE.MathUtils.clamp(steer * Math.min(1, speedKmh / 55) * 0.035, -0.035, 0.035)
      : 0;
    this.camRoll += (rollTarget - this.camRoll) * (1 - Math.exp(-dt * 6));

    const rumbleBob = this.mode === 'chase' ? (extras?.rumbleBob ?? 0) : 0;
    const rumbleRoll = this.mode === 'chase' ? (extras?.rumbleRoll ?? 0) : 0;

    if (this.mode === 'hood' && inVehicle) {
      const fwdX = -Math.sin(targetYaw + this.lookAngle);
      const fwdZ = -Math.cos(targetYaw + this.lookAngle);
      this.desiredPos.set(targetPos.x - Math.sin(targetYaw) * 0.45, targetPos.y + 1.48, targetPos.z - Math.cos(targetYaw) * 0.45);
      this.desiredLook.set(targetPos.x + fwdX * 28, targetPos.y + 1.32, targetPos.z + fwdZ * 28);
      this.currentPos.lerp(this.desiredPos, 1 - Math.exp(-dt * 24));
      this.currentLook.lerp(this.desiredLook, 1 - Math.exp(-dt * 24));
    } else {
      // 2nd-order damped spring chase heading blended with velocityYaw during drifts!
      // Showcases sideways Fiat Punto (IL 04 DOE) with counter-steered wheels & tire smoke.
      if (this.mode === 'chase' && inVehicle && speedKmh > 3.5) {
        let chaseTargetYaw = targetYaw;
        const absDrift = Math.abs(extras?.driftAngle ?? 0);
        if (speedKmh > 14 && extras?.velocityYaw !== undefined && absDrift > 0.1) {
          const velWeight = Math.min(0.68, ((absDrift - 0.1) / 0.45) * 0.68);
          chaseTargetYaw = wrapAngle(targetYaw + wrapAngle(extras.velocityYaw - targetYaw) * velWeight);
        }
        [this.orbitYaw, this.headingVel] = stepSpringAngle(this.orbitYaw, this.headingVel, chaseTargetYaw, dt, 5.2, 0.78);
      } else if (!inVehicle) {
        this.orbitDistance = Math.min(this.orbitDistance, 9.5);
      }

      const fullDist = inVehicle ? Math.max(7.0, this.orbitDistance) : Math.min(7.5, Math.max(4.5, this.orbitDistance * 0.65));
      const lookHeight = inVehicle ? 1.55 : 1.42;
      const pitch = this.mode === 'chase' ? Math.max(0.16, Math.min(0.6, this.orbitPitch)) : this.orbitPitch;
      const ahead = inVehicle ? 2.4 + Math.abs(this.lookAngle) * 14 : 0;

      this.desiredLook.set(
        targetPos.x - Math.sin(targetYaw + this.lookAngle) * ahead,
        targetPos.y + lookHeight,
        targetPos.z - Math.cos(targetYaw + this.lookAngle) * ahead,
      );

      // Wall-swing camera boom: if backed against a wall, swing smoothly toward open space!
      const testBoom = (yawOffset: number): number => {
        const yw = this.orbitYaw + yawOffset;
        const cosP = Math.cos(pitch);
        const sinP = Math.sin(pitch);
        this.tempDir.set(
          Math.sin(yw) * cosP * fullDist,
          sinP * fullDist,
          Math.cos(yw) * cosP * fullDist,
        );
        const hit = collision.raycastSegment(this.desiredLook, this.tempDir, fullDist);
        return hit ? Math.max(1.6, hit.distance - 0.55) : fullDist;
      };

      let baseDist = testBoom(0);
      let wantSwing = 0;
      if (this.mode === 'chase' && baseDist < fullDist * 0.65) {
        for (const off of [0.38, -0.38, 0.72, -0.72]) {
          const d = testBoom(off);
          if (d > baseDist + 1.5) {
            wantSwing = off;
            break;
          }
        }
      }
      this.wallSwing += (wantSwing - this.wallSwing) * (1 - Math.exp(-dt * 8));
      if (Math.abs(this.wallSwing) < 0.008 && wantSwing === 0) this.wallSwing = 0;

      const finalYaw = this.orbitYaw + this.wallSwing;
      baseDist = this.wallSwing !== 0 ? testBoom(this.wallSwing) : baseDist;
      const liftBoost = Math.max(0, 3.8 - baseDist) * 0.65;

      const cosP = Math.cos(pitch);
      const sinP = Math.sin(pitch);
      this.desiredPos.set(
        targetPos.x + Math.sin(finalYaw) * cosP * baseDist,
        targetPos.y + lookHeight + sinP * baseDist + liftBoost + rumbleBob,
        targetPos.z + Math.cos(finalYaw) * cosP * baseDist,
      );

      if (this.isSwooping) {
        this.swoopProgress += dt / 1.15;
        const t = Math.min(1, this.swoopProgress);
        const eased = 1 - Math.pow(1 - t, 3);
        this.currentPos.lerpVectors(this.swoopStartPos, this.desiredPos, eased);
        this.currentLook.lerpVectors(this.swoopStartLook, this.desiredLook, eased);
        if (t >= 1) this.isSwooping = false;
      } else {
        const followRate = inVehicle ? 11.5 : 12.0;
        this.currentPos.lerp(this.desiredPos, 1 - Math.exp(-dt * followRate));
        this.currentLook.lerp(this.desiredLook, 1 - Math.exp(-dt * 15));
      }
    }

    // Apply impact shake offset + corner/rumble roll cleanly
    const s = this.shake;
    this.camera.position.set(
      this.currentPos.x + s * 0.11 * Math.sin(this.shakePhase),
      this.currentPos.y + s * 0.07 * Math.sin(this.shakePhase * 1.31 + 0.9),
      this.currentPos.z + s * 0.05 * Math.cos(this.shakePhase * 0.83),
    );
    this.camera.lookAt(this.currentLook);
    const totalRoll = this.camRoll + rumbleRoll + s * 0.028 * Math.sin(this.shakePhase * 1.7);
    if (Math.abs(totalRoll) > 1e-4) {
      this.camera.rotateZ(totalRoll);
    }
    this.updateAngularSpeed(dt);
  }

  private updateAngularSpeed(dt: number): void {
    const fwd = this.tempVec.set(0, 0, -1).applyQuaternion(this.camera.quaternion);
    const dot = THREE.MathUtils.clamp(fwd.dot(this.lastForward), -1, 1);
    const angle = Math.acos(dot);
    this.angularSpeed = dt > 1e-4 ? angle / dt : 0;
    this.lastForward.copy(fwd);
  }
}
