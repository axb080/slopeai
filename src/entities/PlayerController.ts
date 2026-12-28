import * as THREE from 'three';
import { CollisionSystem } from '../world/CollisionSystem';
import type { DynamicColliderSystem } from '../world/DynamicColliderSystem';

export interface PlayerInput {
  forward: number; // -1..1
  right: number;   // -1..1
  sprint: boolean;
  jump: boolean;
}

const WALK_SPEED = 5.4;
const SPRINT_SPEED = 10.5;
const JUMP_SPEED = 7.4;
const GRAVITY = 20.5;
const PLAYER_RADIUS = 0.45;
const GROUND_GRACE_SEC = 0.5;

export class PlayerController {
  public readonly group = new THREE.Group();
  public readonly position = new THREE.Vector3();
  public readonly velocity = new THREE.Vector3();
  public yaw = 0; // radians, 0 = -Z (North)
  public grounded = false;
  public active = true;
  public lastValidY = 0;
  public stepDistanceAccum = 0;

  private animPhase = 0;
  private groundMissTimer = 0;
  private jumpCooldown = 0;

  // Avatar limbs
  private leftArm: THREE.Mesh;
  private rightArm: THREE.Mesh;
  private leftLeg: THREE.Mesh;
  private rightLeg: THREE.Mesh;
  private torsoGroup: THREE.Group;

  private tempForward = new THREE.Vector3();
  private tempRight = new THREE.Vector3();
  private tempMove = new THREE.Vector3();

  constructor() {
    this.torsoGroup = new THREE.Group();
    this.group.add(this.torsoGroup);

    const skinMat = new THREE.MeshStandardMaterial({ color: 0xf1c29b, roughness: 0.75 });
    const jacketMat = new THREE.MeshStandardMaterial({ color: 0x0ea5e9, roughness: 0.6, metalness: 0.1 });
    const pantsMat = new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.85 });
    const accentMat = new THREE.MeshStandardMaterial({ color: 0xf8fafc, roughness: 0.5 });

    // Torso
    const torso = new THREE.Mesh(new THREE.BoxGeometry(0.46, 0.56, 0.26), jacketMat);
    torso.position.y = 1.12;
    torso.castShadow = true;
    this.torsoGroup.add(torso);

    // Backpack
    const pack = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.38, 0.14), accentMat);
    pack.position.set(0, 1.13, 0.2);
    pack.castShadow = true;
    this.torsoGroup.add(pack);

    // Head
    const head = new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.28, 0.28), skinMat);
    head.position.y = 1.56;
    head.castShadow = true;
    this.torsoGroup.add(head);

    // Visor / hair cap (shows facing direction clearly)
    const cap = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.1, 0.32), pantsMat);
    cap.position.set(0, 1.69, -0.02);
    this.torsoGroup.add(cap);

    // Limbs with top pivot geometry
    const armGeo = new THREE.BoxGeometry(0.14, 0.52, 0.14);
    armGeo.translate(0, -0.22, 0);
    this.leftArm = new THREE.Mesh(armGeo, jacketMat);
    this.leftArm.position.set(-0.31, 1.34, 0);
    this.leftArm.castShadow = true;
    this.torsoGroup.add(this.leftArm);

    this.rightArm = new THREE.Mesh(armGeo, jacketMat);
    this.rightArm.position.set(0.31, 1.34, 0);
    this.rightArm.castShadow = true;
    this.torsoGroup.add(this.rightArm);

    const legGeo = new THREE.BoxGeometry(0.17, 0.72, 0.17);
    legGeo.translate(0, -0.34, 0);
    this.leftLeg = new THREE.Mesh(legGeo, pantsMat);
    this.leftLeg.position.set(-0.13, 0.82, 0);
    this.leftLeg.castShadow = true;
    this.torsoGroup.add(this.leftLeg);

    this.rightLeg = new THREE.Mesh(legGeo, pantsMat);
    this.rightLeg.position.set(0.13, 0.82, 0);
    this.rightLeg.castShadow = true;
    this.torsoGroup.add(this.rightLeg);
  }

  public get horizontalSpeed(): number {
    return Math.hypot(this.velocity.x, this.velocity.z);
  }

  public placeAt(x: number, y: number, z: number, yaw = 0): void {
    this.position.set(x, y, z);
    this.velocity.set(0, 0, 0);
    this.yaw = yaw;
    this.lastValidY = y;
    this.groundMissTimer = 0;
    this.grounded = true;
    this.syncTransform();
  }

  public shiftOrigin(delta: THREE.Vector3): void {
    this.position.sub(delta);
    this.syncTransform();
  }

  public setVisible(visible: boolean): void {
    this.active = visible;
    this.group.visible = visible;
  }

  public update(
    dt: number,
    input: PlayerInput,
    cameraYaw: number,
    collision: CollisionSystem,
    onFootstep?: (sprinting: boolean) => void,
    dynamicColliders?: DynamicColliderSystem,
  ): void {
    if (!this.active) return;

    this.jumpCooldown = Math.max(0, this.jumpCooldown - dt);

    // Camera-relative movement direction
    this.tempForward.set(-Math.sin(cameraYaw), 0, -Math.cos(cameraYaw));
    this.tempRight.set(Math.cos(cameraYaw), 0, -Math.sin(cameraYaw));
    this.tempMove.set(0, 0, 0);
    this.tempMove.addScaledVector(this.tempForward, input.forward);
    this.tempMove.addScaledVector(this.tempRight, input.right);

    const moving = this.tempMove.lengthSq() > 0.001;
    if (moving) {
      this.tempMove.normalize();
      const targetYaw = Math.atan2(-this.tempMove.x, -this.tempMove.z);
      let diff = targetYaw - this.yaw;
      while (diff > Math.PI) diff -= Math.PI * 2;
      while (diff < -Math.PI) diff += Math.PI * 2;
      this.yaw += diff * Math.min(1, dt * 12);
    }

    const maxSpeed = input.sprint ? SPRINT_SPEED : WALK_SPEED;
    const targetVx = moving ? this.tempMove.x * maxSpeed : 0;
    const targetVz = moving ? this.tempMove.z * maxSpeed : 0;
    const accelRate = this.grounded ? (moving ? 14 : 16) : 5;

    this.velocity.x += (targetVx - this.velocity.x) * Math.min(1, dt * accelRate);
    this.velocity.z += (targetVz - this.velocity.z) * Math.min(1, dt * accelRate);

    // Jump
    if (input.jump && this.grounded && this.jumpCooldown <= 0) {
      this.velocity.y = JUMP_SPEED;
      this.grounded = false;
      this.jumpCooldown = 0.22;
    }

    // Gravity
    this.velocity.y -= GRAVITY * dt;
    this.velocity.y = Math.max(-45, this.velocity.y);

    // Wall slide check at torso height + impenetrable 2D building footprint collision
    const wall = collision.checkWallSlide(this.position, this.velocity, PLAYER_RADIUS, 0.9);
    if (wall.hitWall) {
      this.position.add(wall.pushOut);
    }

    // Integrate motion
    this.position.addScaledVector(this.velocity, dt);

    const fp = collision.resolveFootprintCollision(
      this.position.x,
      this.position.y,
      this.position.z,
      PLAYER_RADIUS,
      this.velocity,
    );
    if (fp.hit) {
      this.position.x += fp.pushX;
      this.position.z += fp.pushZ;
    }
    if (dynamicColliders) {
      dynamicColliders.resolveCircleCollision(this.position, this.velocity, PLAYER_RADIUS);
    }

    // Ground snapping raycast (allows stepping onto low photogrammetry bumps/curbs)
    const groundHit = collision.raycastGround(
      this.position.x,
      this.position.y + 1.6,
      this.position.z,
      4.5,
      false,
    );

    if (groundHit) {
      const groundY = groundHit.point.y;
      const distAbove = this.position.y - groundY;

      if (distAbove <= 0.45 && this.velocity.y <= 0.5) {
        // Smooth snap to ground
        this.position.y += (groundY - this.position.y) * Math.min(1, dt * 20);
        this.velocity.y = 0;
        this.grounded = true;
        this.lastValidY = groundY;
        this.groundMissTimer = 0;
      } else if (distAbove < 0) {
        this.position.y = groundY;
        this.velocity.y = 0;
        this.grounded = true;
        this.lastValidY = groundY;
        this.groundMissTimer = 0;
      } else {
        this.grounded = false;
        this.groundMissTimer = 0;
      }
    } else {
      // Anti-void safety net: hold elevation briefly across micro LOD cracks
      this.groundMissTimer += dt;
      if (this.groundMissTimer < GROUND_GRACE_SEC && this.position.y < this.lastValidY) {
        this.position.y = this.lastValidY;
        this.velocity.y = 0;
        this.grounded = true;
      } else if (this.position.y < this.lastValidY - 20) {
        // High-altitude recovery raycast
        const rescue = collision.raycastGround(this.position.x, 1500, this.position.z, 2500, true);
        const targetY = rescue ? rescue.point.y + 0.15 : this.lastValidY + 0.5;
        this.position.y = targetY;
        this.velocity.y = 0;
        this.lastValidY = targetY;
        this.groundMissTimer = 0;
        this.grounded = true;
      }
    }

    // Procedural animation & footsteps
    const hSpeed = this.horizontalSpeed;
    if (this.grounded && hSpeed > 0.35) {
      const rate = input.sprint ? 14 : 9.5;
      this.animPhase += dt * rate * Math.min(1.4, hSpeed / WALK_SPEED);
      const swing = Math.sin(this.animPhase) * (input.sprint ? 0.72 : 0.48);
      this.leftLeg.rotation.x = swing;
      this.rightLeg.rotation.x = -swing;
      this.leftArm.rotation.x = -swing * 0.85;
      this.rightArm.rotation.x = swing * 0.85;
      this.torsoGroup.position.y = Math.abs(Math.cos(this.animPhase)) * (input.sprint ? 0.08 : 0.04);

      this.stepDistanceAccum += hSpeed * dt;
      const stride = input.sprint ? 2.4 : 1.85;
      if (this.stepDistanceAccum >= stride) {
        this.stepDistanceAccum -= stride;
        onFootstep?.(input.sprint);
      }
    } else {
      const damp = Math.min(1, dt * 10);
      this.leftLeg.rotation.x *= 1 - damp;
      this.rightLeg.rotation.x *= 1 - damp;
      this.leftArm.rotation.x *= 1 - damp;
      this.rightArm.rotation.x *= 1 - damp;
      this.torsoGroup.position.y *= 1 - damp;
    }

    this.syncTransform();
  }

  private syncTransform(): void {
    this.group.position.copy(this.position);
    this.group.rotation.y = this.yaw;
  }

  public dispose(): void {
    this.group.traverse((obj) => {
      const mesh = obj as THREE.Mesh;
      if (mesh.isMesh) {
        mesh.geometry.dispose();
        const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
        mats.forEach((m) => m?.dispose());
      }
    });
  }
}
