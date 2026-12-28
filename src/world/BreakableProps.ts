import * as THREE from 'three';
import type { CollisionSystem } from './CollisionSystem';

export type SignKind = 'stop' | 'crosswalk' | 'limit50' | 'bus';

export interface SignPlacement {
  x: number;
  y: number;
  z: number;
  yaw: number;
  kind: SignKind;
}

interface SignBody {
  tileKey: string;
  x: number;
  y: number;
  z: number;
  yaw: number;
  kind: SignKind;
  group: THREE.Group;
  stump: THREE.Mesh;
  pivot: THREE.Vector3;
  com: THREE.Vector3;
  state: 'upright' | 'bent' | 'flying' | 'down';
  q: THREE.Quaternion;
  c: THREE.Vector3;
  v: THREE.Vector3;
  w: THREE.Vector3;
  axis: THREE.Vector3;
  theta: number;
  rate: number;
  target: number;
  touching: boolean;
  knocked: boolean;
  restTime: number;
  qRest: THREE.Quaternion | null;
}

const GRAVITY = 9.81;
const BEND_SPEED = 2.0;
const SNAP_SPEED = 7.8;
const MAX_BEND = 1.4;
const RESPAWN_SEC = 60;
const RESPAWN_CLEAR = 70;
const CELL = 8;
const UP = new THREE.Vector3(0, 1, 0);

function makeSignTexture(kind: SignKind): THREE.CanvasTexture {
  const s = 128;
  const c = document.createElement('canvas');
  c.width = s;
  c.height = s;
  const ctx = c.getContext('2d')!;
  ctx.clearRect(0, 0, s, s);

  if (kind === 'stop') {
    ctx.fillStyle = '#c81e1e';
    ctx.beginPath();
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2 + Math.PI / 8;
      const px = s * 0.5 + Math.cos(a) * 58;
      const py = s * 0.5 + Math.sin(a) * 58;
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 6;
    ctx.stroke();
    ctx.fillStyle = '#ffffff';
    ctx.font = '900 34px Arial, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('STOP', s * 0.5, s * 0.52);
  } else if (kind === 'crosswalk') {
    ctx.fillStyle = '#1d4ed8';
    ctx.fillRect(6, 6, s - 12, s - 12);
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 6;
    ctx.strokeRect(10, 10, s - 20, s - 20);
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.moveTo(s * 0.5, 22);
    ctx.lineTo(104, 102);
    ctx.lineTo(24, 102);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = '#111827';
    for (let i = 0; i < 4; i++) ctx.fillRect(42 + i * 12, 86, 7, 13);
    ctx.beginPath();
    ctx.arc(s * 0.5, 52, 7, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillRect(s * 0.5 - 6, 60, 12, 22);
  } else if (kind === 'limit50') {
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.arc(s * 0.5, s * 0.5, 58, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#dc2626';
    ctx.lineWidth = 14;
    ctx.stroke();
    ctx.fillStyle = '#111827';
    ctx.font = '900 54px Arial, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('50', s * 0.5, s * 0.53);
  } else {
    ctx.fillStyle = '#2563eb';
    ctx.fillRect(10, 10, s - 20, s - 20);
    ctx.strokeStyle = '#facc15';
    ctx.lineWidth = 6;
    ctx.strokeRect(12, 12, s - 24, s - 24);
    ctx.fillStyle = '#ffffff';
    ctx.font = '900 28px Arial, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('STB', s * 0.5, s * 0.34);
    ctx.fillRect(30, 56, 68, 34);
    ctx.fillStyle = '#2563eb';
    ctx.fillRect(36, 62, 22, 14);
    ctx.fillRect(62, 62, 30, 14);
  }

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

/**
 * Breakable / bendable Romanian road signs (inspired by worldhood/src/breakable-signs.js):
 * - Low/medium hit (2–7.8 m/s): folds over at base with under-damped spring wobble!
 * - High-speed hit (>= 7.8 m/s): snaps cleanly, reveals ground stump, flies & settles flat!
 * - Uses an 8m spatial hash grid so checking hundreds of signs costs near-zero CPU.
 */
export class BreakableProps {
  public readonly group = new THREE.Group();
  private bodiesByTile = new Map<string, SignBody[]>();
  private grid = new Map<string, SignBody[]>();
  private active = new Set<SignBody>();

  private poleGeo = new THREE.CylinderGeometry(0.036, 0.042, 2.55, 7).translate(0, 1.275, 0);
  private stumpGeo = new THREE.CylinderGeometry(0.038, 0.044, 0.34, 7).translate(0, 0.17, 0);
  private plateGeo = new THREE.PlaneGeometry(0.66, 0.66);
  private backGeo = new THREE.BoxGeometry(0.66, 0.66, 0.035);
  private poleMat = new THREE.MeshStandardMaterial({ color: 0xa2abb5, metalness: 0.72, roughness: 0.36 });
  private backMat = new THREE.MeshStandardMaterial({ color: 0x6b7280, metalness: 0.5, roughness: 0.55 });
  private plateMats: Record<SignKind, THREE.MeshStandardMaterial>;
  private plateTextures: Record<SignKind, THREE.CanvasTexture>;

  private tempQ = new THREE.Quaternion();
  private tempV = new THREE.Vector3();
  private tempH = new THREE.Vector3();
  private tempM = new THREE.Matrix4();
  private tempT = new THREE.Matrix4();

  constructor() {
    this.plateTextures = {
      stop: makeSignTexture('stop'),
      crosswalk: makeSignTexture('crosswalk'),
      limit50: makeSignTexture('limit50'),
      bus: makeSignTexture('bus'),
    };
    this.plateMats = {
      stop: new THREE.MeshStandardMaterial({ map: this.plateTextures.stop, transparent: true, alphaTest: 0.4, roughness: 0.4 }),
      crosswalk: new THREE.MeshStandardMaterial({ map: this.plateTextures.crosswalk, roughness: 0.4 }),
      limit50: new THREE.MeshStandardMaterial({ map: this.plateTextures.limit50, transparent: true, alphaTest: 0.4, roughness: 0.4 }),
      bus: new THREE.MeshStandardMaterial({ map: this.plateTextures.bus, roughness: 0.4 }),
    };
  }

  private cellKey(x: number, z: number): string {
    return `${Math.floor(x / CELL)},${Math.floor(z / CELL)}`;
  }

  public registerTileSigns(tileKey: string, placements: SignPlacement[]): void {
    this.unregisterTileSigns(tileKey);
    if (placements.length === 0) return;

    const list: SignBody[] = [];
    for (const p of placements) {
      const g = new THREE.Group();
      const pole = new THREE.Mesh(this.poleGeo, this.poleMat);
      g.add(pole);

      const back = new THREE.Mesh(this.backGeo, this.backMat);
      back.position.set(0, 2.35, 0);
      g.add(back);

      const front = new THREE.Mesh(this.plateGeo, this.plateMats[p.kind]);
      front.position.set(0, 2.35, 0.02);
      g.add(front);

      const stump = new THREE.Mesh(this.stumpGeo, this.poleMat);
      stump.position.set(p.x, p.y, p.z);
      stump.visible = false;
      this.group.add(stump);

      const pivot = new THREE.Vector3(p.x, p.y, p.z);
      const com = new THREE.Vector3(0, 1.5, 0);
      g.position.copy(pivot);
      g.rotation.y = p.yaw;
      this.group.add(g);

      const body: SignBody = {
        tileKey,
        x: p.x, y: p.y, z: p.z,
        yaw: p.yaw,
        kind: p.kind,
        group: g,
        stump,
        pivot,
        com,
        state: 'upright',
        q: new THREE.Quaternion().setFromAxisAngle(UP, p.yaw),
        c: pivot.clone().add(com),
        v: new THREE.Vector3(),
        w: new THREE.Vector3(),
        axis: new THREE.Vector3(1, 0, 0),
        theta: 0,
        rate: 0,
        target: 0,
        touching: false,
        knocked: false,
        restTime: 0,
        qRest: null,
      };
      list.push(body);
      const ck = this.cellKey(p.x, p.z);
      let arr = this.grid.get(ck);
      if (!arr) { arr = []; this.grid.set(ck, arr); }
      arr.push(body);
    }
    this.bodiesByTile.set(tileKey, list);
  }

  public unregisterTileSigns(tileKey: string): void {
    const list = this.bodiesByTile.get(tileKey);
    if (!list) return;
    this.bodiesByTile.delete(tileKey);
    const set = new Set(list);
    for (const s of list) {
      this.group.remove(s.group);
      this.group.remove(s.stump);
      this.active.delete(s);
      const ck = this.cellKey(s.x, s.z);
      const arr = this.grid.get(ck);
      if (arr) {
        const next = arr.filter((b) => !set.has(b));
        if (next.length === 0) this.grid.delete(ck);
        else this.grid.set(ck, next);
      }
    }
  }

  public shiftOrigin(delta: THREE.Vector3): void {
    for (const list of this.bodiesByTile.values()) {
      for (const s of list) {
        s.x -= delta.x; s.z -= delta.z;
        s.pivot.sub(delta);
        s.c.sub(delta);
        s.stump.position.sub(delta);
        this.applyPose(s);
      }
    }
    // Rebuild grid keys after origin shift
    this.grid.clear();
    for (const list of this.bodiesByTile.values()) {
      for (const s of list) {
        const ck = this.cellKey(s.x, s.z);
        let arr = this.grid.get(ck);
        if (!arr) { arr = []; this.grid.set(ck, arr); }
        arr.push(s);
      }
    }
  }

  private applyPose(s: SignBody): void {
    if (s.state === 'upright') {
      s.group.position.copy(s.pivot);
      s.group.quaternion.setFromAxisAngle(UP, s.yaw);
      s.stump.visible = false;
      return;
    }
    this.tempM.makeRotationFromQuaternion(s.q).setPosition(s.c);
    this.tempT.makeTranslation(-s.com.x, -s.com.y, -s.com.z);
    this.tempM.multiply(this.tempT);
    s.group.matrixAutoUpdate = false;
    s.group.matrix.copy(this.tempM);
    s.group.matrixWorldNeedsUpdate = true;
    s.stump.visible = s.state === 'flying' || s.state === 'down';
  }

  private resetBody(s: SignBody): void {
    s.state = 'upright';
    s.q.setFromAxisAngle(UP, s.yaw);
    s.c.copy(s.pivot).add(s.com);
    s.v.set(0, 0, 0);
    s.w.set(0, 0, 0);
    s.theta = 0;
    s.rate = 0;
    s.target = 0;
    s.touching = false;
    s.knocked = false;
    s.restTime = 0;
    s.qRest = null;
    s.group.matrixAutoUpdate = true;
    this.applyPose(s);
  }

  public update(
    dt: number,
    carPos: THREE.Vector3,
    carVel: THREE.Vector3,
    carYaw: number,
    inVehicle: boolean,
    collision: CollisionSystem,
    onSignHit?: (snapped: boolean, speedMs: number, x: number, z: number) => void,
  ): void {
    const cx = Math.floor(carPos.x / CELL);
    const cz = Math.floor(carPos.z / CELL);
    for (let i = -1; i <= 1; i++) {
      for (let j = -1; j <= 1; j++) {
        const arr = this.grid.get(`${cx + i},${cz + j}`);
        if (arr) for (const s of arr) this.active.add(s);
      }
    }

    const carSpd = Math.hypot(carVel.x, carVel.z);
    const fx = -Math.sin(carYaw);
    const fz = -Math.cos(carYaw);
    const rx = Math.cos(carYaw);
    const rz = -Math.sin(carYaw);

    for (const s of this.active) {
      let hitNow = false;
      if (inVehicle && s.state !== 'flying' && s.state !== 'down' && s.theta < 1.05 && carSpd > 0.35 && Math.abs(carPos.x - s.x) < 4.5 && Math.abs(carPos.z - s.z) < 4.5 && Math.abs(carPos.y - s.y) < 2.6) {
        const dx = s.x - carPos.x;
        const dz = s.z - carPos.z;
        const lf = dx * fx + dz * fz;
        const lr = dx * rx + dz * rz;
        if (Math.abs(lf) < 2.1 && Math.abs(lr) < 0.98) {
          hitNow = true;
          const vx = carVel.x / Math.max(carSpd, 0.01);
          const vz = carVel.z / Math.max(carSpd, 0.01);
          const len = Math.hypot(vx, vz) || 1;
          s.axis.set(vz / len, 0, -vx / len);
          const firstHit = !s.knocked;
          s.knocked = true;
          s.restTime = 0;

          if (carSpd >= SNAP_SPEED) {
            s.state = 'flying';
            s.qRest = null;
            s.v.set(vx * carSpd * 1.05, Math.min(7.5, 2.2 + carSpd * 0.2), vz * carSpd * 1.05);
            s.w.copy(s.axis).multiplyScalar(3.2 + carSpd * 0.28);
            carVel.multiplyScalar(0.93);
            this.applyPose(s);
            onSignHit?.(true, carSpd, s.x, s.z);
          } else {
            if (!s.touching) {
              s.state = 'bent';
              if (carSpd >= BEND_SPEED) {
                s.target = Math.max(s.target, Math.min(MAX_BEND, 0.55 + ((carSpd - BEND_SPEED) / (SNAP_SPEED - BEND_SPEED)) * 0.85));
                s.rate += carSpd * 0.75;
                carVel.multiplyScalar(0.96);
              }
              if (firstHit) onSignHit?.(false, carSpd, s.x, s.z);
            }
            s.target = Math.min(MAX_BEND, Math.max(s.target, s.theta + (carSpd * dt) / 0.65));
          }
        }
      }
      s.touching = hitNow;

      if (s.state === 'bent') {
        s.rate += (90 * (s.target - s.theta) - 11 * s.rate) * dt;
        s.theta = Math.min(MAX_BEND, Math.max(0, s.theta + s.rate * dt));
        s.q.setFromAxisAngle(s.axis, s.theta);
        s.c.copy(s.com).applyQuaternion(s.q).add(s.pivot);
        s.q.multiply(this.tempQ.setFromAxisAngle(UP, s.yaw));
        this.applyPose(s);
      } else if (s.state === 'flying') {
        if (!s.qRest) s.v.y -= GRAVITY * dt;
        const nx = s.c.x + s.v.x * dt;
        const nz = s.c.z + s.v.z * dt;
        if (collision.resolveFootprintCollision(nx, s.c.y, nz, 0.3, s.v).hit) {
          s.v.x *= -0.35;
          s.v.z *= -0.35;
        } else {
          s.c.x = nx;
          s.c.z = nz;
        }
        s.c.y += s.v.y * dt;
        if (!s.qRest) {
          const ang = s.w.length();
          if (ang > 1e-5) {
            this.tempQ.setFromAxisAngle(this.tempV.copy(s.w).divideScalar(ang), ang * dt);
            s.q.premultiply(this.tempQ).normalize();
          }
        }
        if (s.c.y <= s.y + 0.14) {
          s.c.y = s.y + 0.14;
          if (!s.qRest) {
            if (s.v.y < -1.5) {
              s.v.y *= -0.26;
              s.w.multiplyScalar(0.5);
            } else {
              s.v.y = 0;
              const u = this.tempV.copy(UP).applyQuaternion(s.q);
              this.tempH.set(u.x, 0, u.z);
              if (this.tempH.lengthSq() < 1e-5) this.tempH.set(1, 0, 0);
              this.tempH.normalize();
              s.qRest = new THREE.Quaternion().setFromUnitVectors(u.normalize(), this.tempH).multiply(s.q);
            }
          }
          const damp = Math.exp(-dt * 3.8);
          s.v.x *= damp;
          s.v.z *= damp;
        }
        if (s.qRest) {
          s.w.set(0, 0, 0);
          s.q.slerp(s.qRest, 1 - Math.exp(-dt * 7));
          if (s.q.angleTo(s.qRest) < 0.02 && Math.hypot(s.v.x, s.v.z) < 0.08) {
            s.q.copy(s.qRest);
            s.v.set(0, 0, 0);
            s.state = 'down';
          }
        }
        this.applyPose(s);
      }

      if (s.knocked && (s.state === 'down' || (s.state === 'bent' && Math.abs(s.rate) < 0.02))) {
        s.restTime += dt;
        if (s.restTime > RESPAWN_SEC && Math.hypot(carPos.x - s.x, carPos.z - s.z) > RESPAWN_CLEAR) {
          this.resetBody(s);
        }
      }
      if (!s.knocked && !s.touching && s.state === 'upright' && Math.hypot(carPos.x - s.x, carPos.z - s.z) > 16) {
        this.active.delete(s);
      }
    }
  }

  public clear(): void {
    for (const key of Array.from(this.bodiesByTile.keys())) {
      this.unregisterTileSigns(key);
    }
    this.grid.clear();
    this.active.clear();
  }

  public dispose(): void {
    this.clear();
    this.poleGeo.dispose();
    this.stumpGeo.dispose();
    this.plateGeo.dispose();
    this.backGeo.dispose();
    this.poleMat.dispose();
    this.backMat.dispose();
    for (const t of Object.values(this.plateTextures)) t.dispose();
    for (const m of Object.values(this.plateMats)) m.dispose();
  }
}
