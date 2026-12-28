import * as THREE from 'three';

export interface DamageZones {
  front: number;
  rear: number;
  left: number;
  right: number;
}

/**
 * Real-time 4-zone vertex deformation crash damage on the player car body shell.
 * Inspired by worldhood/src/vehicle-damage.js — clones only this car's shell geometry,
 * crumples front/rear bumpers & dents doors proportionally to real impact velocity,
 * recomputes normals for accurate metallic clearcoat reflections, and restores cleanly on R!
 */
export class VehicleDamage {
  public zones: DamageZones = { front: 0, rear: 0, left: 0, right: 0 };
  public version = 0;

  private mesh: THREE.Mesh | null = null;
  private basePos: Float32Array | null = null;
  private appliedVersion = -1;

  public get total(): number {
    return Math.min(1, (this.zones.front + this.zones.rear + this.zones.left + this.zones.right) * 0.45);
  }

  public bindMesh(mesh: THREE.Mesh | null): void {
    this.mesh = mesh;
    if (!mesh) {
      this.basePos = null;
      this.appliedVersion = -1;
      return;
    }
    const pos = mesh.geometry.attributes.position as THREE.BufferAttribute;
    this.basePos = new Float32Array(pos.array as Float32Array);
    this.appliedVersion = -1;
    this.apply();
  }

  /**
   * Apply impact damage from local-space impact normal (lx, lz) where -Z is front, +X is right.
   */
  public applyLocalImpact(localDirX: number, localDirZ: number, impactSpeedMs: number): void {
    const sev = Math.max(0, Math.min(0.65, (impactSpeedMs - 2.4) / 19.0));
    if (sev <= 0.01) return;
    if (localDirZ < -0.35) this.zones.front = Math.min(1, this.zones.front + sev * Math.abs(localDirZ));
    if (localDirZ > 0.35) this.zones.rear = Math.min(1, this.zones.rear + sev * Math.abs(localDirZ));
    if (localDirX < -0.35) this.zones.left = Math.min(1, this.zones.left + sev * Math.abs(localDirX));
    if (localDirX > 0.35) this.zones.right = Math.min(1, this.zones.right + sev * Math.abs(localDirX));
    this.version++;
    this.apply();
  }

  public reset(): void {
    if (this.total === 0 && this.version === 0) return;
    this.zones = { front: 0, rear: 0, left: 0, right: 0 };
    this.version++;
    this.apply();
  }

  public apply(): void {
    if (!this.mesh || !this.basePos || this.appliedVersion === this.version) return;
    this.appliedVersion = this.version;

    const pos = this.mesh.geometry.attributes.position as THREE.BufferAttribute;
    const base = this.basePos;
    const { front, rear, left, right } = this.zones;

    for (let i = 0; i < pos.count; i++) {
      let x = base[i * 3];
      let y = base[i * 3 + 1];
      let z = base[i * 3 + 2];

      const fAmt = Math.max(0, (-z - 1.15) / 0.88) * front;
      const rAmt = Math.max(0, (z - 1.25) / 0.78) * rear;
      z += fAmt * 0.24 - rAmt * 0.2;
      y -= Math.max(fAmt, rAmt) * 0.1;

      if (y > 0.36 && y < 1.18) {
        const side = x > 0 ? right : left;
        const dent = side * Math.max(0, (Math.abs(x) - 0.5) / 0.38) * Math.max(0, 1 - Math.abs(z) / 1.55);
        x -= Math.sign(x) * dent * 0.15;
      }

      pos.setXYZ(i, x, y, z);
    }

    pos.needsUpdate = true;
    this.mesh.geometry.computeVertexNormals();
    this.mesh.geometry.computeBoundingSphere();
  }
}
