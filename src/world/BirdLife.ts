import * as THREE from 'three';

type BirdKind = 'gull' | 'pigeon' | 'crow';

interface BirdAgent {
  kind: BirdKind;
  x: number;
  y: number;
  z: number;
  homeX: number;
  homeZ: number;
  homeY: number;
  yaw: number;
  phase: number;
  radius: number;
  speed: number;
  scale: number;
  state: 'soar' | 'ground' | 'flee';
  fleeTimer: number;
  vy: number;
  vx: number;
  vz: number;
}

const MAX_BIRDS = 64;

function buildBirdGeometry(): THREE.BufferGeometry {
  // Simple sleek bird silhouette: body wedge + 2 wings (flattened in Y, flapped per-instance via custom scale/rot!)
  const positions = new Float32Array([
    // Body triangle
    0, 0, -0.32,  0.09, 0.02, 0.24,  -0.09, 0.02, 0.24,
    // Left wing
    -0.05, 0.02, -0.1,  -0.62, 0.06, 0.05,  -0.05, 0.01, 0.16,
    // Right wing
    0.05, 0.02, -0.1,  0.05, 0.01, 0.16,  0.62, 0.06, 0.05,
  ]);
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  g.computeVertexNormals();
  return g;
}

/**
 * Single-draw-call InstancedMesh living city birds (inspired by worldhood/src/birds.js):
 * - Gulls circling over water polygons (Brațul Borcea, Dâmbovița, Herăstrău).
 * - Pigeons pecking near streets/squares that scatter skyward when the Fiat Punto gets close or honks!
 * - Crows gliding lazily over parks & rooftops.
 */
export class BirdLife {
  public readonly mesh: THREE.InstancedMesh;
  private birds: BirdAgent[] = [];
  private simTime = 0;
  private spawnTimer = 0;
  private dummy = new THREE.Object3D();

  constructor() {
    const geo = buildBirdGeometry();
    const mat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.72,
      side: THREE.DoubleSide,
    });
    this.mesh = new THREE.InstancedMesh(geo, mat, MAX_BIRDS);
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.frustumCulled = false;
    this.mesh.count = 0;
  }

  public startle(pos: THREE.Vector3, radius = 22): void {
    for (const b of this.birds) {
      if (b.state === 'ground' && Math.hypot(b.x - pos.x, b.z - pos.z) < radius) {
        b.state = 'flee';
        b.fleeTimer = 3.2 + Math.random() * 2.0;
        const dx = b.x - pos.x;
        const dz = b.z - pos.z;
        const d = Math.hypot(dx, dz) || 1;
        b.vx = (dx / d) * 6.5 + (Math.random() - 0.5) * 2;
        b.vz = (dz / d) * 6.5 + (Math.random() - 0.5) * 2;
        b.vy = 3.6 + Math.random() * 2.2;
      }
    }
  }

  public shiftOrigin(delta: THREE.Vector3): void {
    for (const b of this.birds) {
      b.x -= delta.x; b.z -= delta.z;
      b.homeX -= delta.x; b.homeZ -= delta.z;
    }
  }

  public clear(): void {
    this.birds.length = 0;
    this.mesh.count = 0;
  }

  public update(dt: number, playerPos: THREE.Vector3, hasWaterNearby: boolean): void {
    this.simTime += dt;
    this.spawnTimer += dt;
    if (this.spawnTimer >= 0.4 && this.birds.length < 44) {
      this.spawnTimer = 0;
      const roll = Math.random();
      const kind: BirdKind = hasWaterNearby && roll < 0.45 ? 'gull' : roll < 0.78 ? 'pigeon' : 'crow';
      const ang = Math.random() * Math.PI * 2;
      const dist = kind === 'pigeon' ? 14 + Math.random() * 48 : 28 + Math.random() * 90;
      const hx = playerPos.x + Math.cos(ang) * dist;
      const hz = playerPos.z + Math.sin(ang) * dist;
      const hy = kind === 'pigeon' ? playerPos.y + 0.14 : playerPos.y + 12 + Math.random() * 20;
      const b: BirdAgent = {
        kind,
        x: hx, y: hy, z: hz,
        homeX: hx, homeZ: hz, homeY: hy,
        yaw: Math.random() * Math.PI * 2,
        phase: Math.random() * Math.PI * 2,
        radius: 10 + Math.random() * 18,
        speed: kind === 'gull' ? 0.42 : 0.34,
        scale: kind === 'gull' ? 1.15 : kind === 'crow' ? 0.85 : 0.58,
        state: kind === 'pigeon' ? 'ground' : 'soar',
        fleeTimer: 0,
        vx: 0, vy: 0, vz: 0,
      };
      this.birds.push(b);
      const col = new THREE.Color(kind === 'gull' ? 0xf2f4f0 : kind === 'pigeon' ? 0x7a838e : 0x202226);
      this.mesh.setColorAt(this.birds.length - 1, col);
      if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
    }

    for (let i = this.birds.length - 1; i >= 0; i--) {
      const b = this.birds[i];
      if (Math.hypot(b.x - playerPos.x, b.z - playerPos.z) > 160) {
        this.birds.splice(i, 1);
        continue;
      }

      if (b.state === 'ground') {
        b.y = playerPos.y + 0.15;
        if (Math.hypot(b.x - playerPos.x, b.z - playerPos.z) < 7.5) {
          this.startle(playerPos, 9.0);
        }
        b.phase += dt * 2.5;
        this.dummy.position.set(b.x, b.y + Math.abs(Math.sin(b.phase)) * 0.04, b.z);
        this.dummy.rotation.set(Math.sin(b.phase) * 0.25, b.yaw, 0);
        this.dummy.scale.set(b.scale * 0.55, b.scale, b.scale);
      } else if (b.state === 'flee') {
        b.fleeTimer -= dt;
        b.x += b.vx * dt;
        b.y += b.vy * dt;
        b.z += b.vz * dt;
        b.yaw = Math.atan2(-b.vx, -b.vz);
        b.phase += dt * 16;
        const flap = 0.35 + Math.abs(Math.sin(b.phase)) * 0.95;
        this.dummy.position.set(b.x, b.y, b.z);
        this.dummy.rotation.set(-0.2, b.yaw, Math.sin(b.phase) * 0.16);
        this.dummy.scale.set(b.scale, b.scale * flap, b.scale);
        if (b.fleeTimer <= 0) {
          b.state = 'soar';
          b.homeX = b.x;
          b.homeZ = b.z;
          b.homeY = b.y;
        }
      } else {
        b.phase += dt * (b.kind === 'gull' ? 5.0 : 6.8);
        const theta = this.simTime * b.speed + i * 0.7;
        const nx = b.homeX + Math.cos(theta) * b.radius;
        const nz = b.homeZ + Math.sin(theta) * b.radius;
        b.yaw = Math.atan2(-(nx - b.x), -(nz - b.z));
        b.x = nx;
        b.z = nz;
        b.y = b.homeY + Math.sin(theta * 2) * 1.4;
        const glide = Math.sin(b.phase * 0.35) > 0.2 ? 0.22 : Math.sin(b.phase) * 0.85;
        this.dummy.position.set(b.x, b.y, b.z);
        this.dummy.rotation.set(0, b.yaw, Math.sin(theta) * 0.14 + glide * 0.08);
        this.dummy.scale.set(b.scale, b.scale * (0.4 + Math.abs(glide)), b.scale);
      }
      this.dummy.updateMatrix();
      this.mesh.setMatrixAt(i, this.dummy.matrix);
    }

    this.mesh.count = this.birds.length;
    this.mesh.instanceMatrix.needsUpdate = true;
  }

  public dispose(): void {
    this.clear();
    this.mesh.geometry.dispose();
    (this.mesh.material as THREE.Material).dispose();
  }
}
