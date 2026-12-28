import * as THREE from 'three';
import type { TrafficCrashEvent } from './TrafficManager';

const MAX_ACTIVE_SCENES = 3;
const DELAY_SEC = 0.7;
const DOOR_OPEN_SEC = 0.45;
const CLIMB_OUT_SEC = 0.85;
const STAY_SEC = 8.0;
const RETURN_SEC = 0.8;
const DOOR_CLOSE_SEC = 0.4;
const DOOR_MAX_RAD = 1.1;

const ease = (v: number) => {
  const t = Math.max(0, Math.min(1, v));
  return t * t * (3 - 2 * t);
};

interface AngryScene {
  ev: TrafficCrashEvent;
  hitTime: number;
  startTime: number | null;
  restPos: { x: number; z: number; yaw: number } | null;
  doorGroup: THREE.Group | null;
  doorHinge: THREE.Group | null;
  personGroup: THREE.Group;
  lArm: THREE.Group;
  rArm: THREE.Group;
  lLeg: THREE.Group;
  rLeg: THREE.Group;
  disposeDoor: (() => void) | null;
}

const JACKETS = [0x3b6e8c, 0x8f3434, 0x2f5f4f, 0x4b4e58, 0xc27b38];

/**
 * WorldHood-inspired angry drivers!
 * When the player's Fiat Punto hits an AI traffic car hard and it slides to a stop,
 * its driver swings the left-front door open, climbs out onto the road, faces the player,
 * waves both arms angrily for ~8s, then climbs back in and shuts the door.
 */
export class AngryDriverSystem {
  public readonly group = new THREE.Group();
  private scenes: AngryScene[] = [];
  private simTime = 0;

  private torsoGeo = new THREE.BoxGeometry(0.36, 0.5, 0.2);
  private headGeo = new THREE.SphereGeometry(0.125, 10, 8);
  private armGeo = new THREE.CylinderGeometry(0.044, 0.036, 0.48, 6).translate(0, -0.22, 0);
  private legGeo = new THREE.CylinderGeometry(0.055, 0.044, 0.68, 6).translate(0, -0.34, 0);

  public trigger(ev: TrafficCrashEvent): void {
    const existing = this.scenes.find((s) => s.ev.agentId === ev.agentId);
    if (existing) {
      existing.hitTime = this.simTime;
      return;
    }
    if (this.scenes.length >= MAX_ACTIVE_SCENES) {
      this.removeScene(this.scenes[0]);
    }

    const personGroup = new THREE.Group();
    const jacketMat = new THREE.MeshStandardMaterial({
      color: JACKETS[ev.agentId % JACKETS.length],
      roughness: 0.78,
    });
    const pantsMat = new THREE.MeshStandardMaterial({ color: 0x222834, roughness: 0.88 });
    const skinMat = new THREE.MeshStandardMaterial({ color: 0xe8bc96, roughness: 0.72 });

    const torso = new THREE.Mesh(this.torsoGeo, jacketMat);
    torso.position.y = 1.03;
    personGroup.add(torso);
    const head = new THREE.Mesh(this.headGeo, skinMat);
    head.position.y = 1.44;
    personGroup.add(head);

    const lArm = new THREE.Group(); lArm.position.set(-0.22, 1.24, 0);
    lArm.add(new THREE.Mesh(this.armGeo, jacketMat));
    personGroup.add(lArm);
    const rArm = new THREE.Group(); rArm.position.set(0.22, 1.24, 0);
    rArm.add(new THREE.Mesh(this.armGeo, jacketMat));
    personGroup.add(rArm);

    const lLeg = new THREE.Group(); lLeg.position.set(-0.09, 0.74, 0);
    lLeg.add(new THREE.Mesh(this.legGeo, pantsMat));
    personGroup.add(lLeg);
    const rLeg = new THREE.Group(); rLeg.position.set(0.09, 0.74, 0);
    rLeg.add(new THREE.Mesh(this.legGeo, pantsMat));
    personGroup.add(rLeg);

    personGroup.visible = false;
    this.group.add(personGroup);

    this.scenes.push({
      ev,
      hitTime: this.simTime,
      startTime: null,
      restPos: null,
      doorGroup: null,
      doorHinge: null,
      personGroup,
      lArm,
      rArm,
      lLeg,
      rLeg,
      disposeDoor: null,
    });
  }

  private buildDoor(ev: TrafficCrashEvent) {
    const root = new THREE.Group();
    const hinge = new THREE.Group();
    const hw = ev.width * 0.5;
    const hl = ev.length * 0.5;
    const front = -hl + 0.92;
    const len = 1.05;
    hinge.position.set(-hw - 0.01, 0, front);
    root.add(hinge);

    const paintMat = new THREE.MeshPhysicalMaterial({
      color: ev.colorHex,
      metalness: 0.55,
      roughness: 0.25,
      clearcoat: 1.0,
    });
    const glassMat = new THREE.MeshStandardMaterial({
      color: 0x16222c,
      roughness: 0.1,
      metalness: 0.5,
      transparent: true,
      opacity: 0.65,
    });
    const recessMat = new THREE.MeshStandardMaterial({ color: 0x14171c, roughness: 0.9 });

    const panel = new THREE.Mesh(new THREE.BoxGeometry(0.055, ev.beltY - 0.3, len), paintMat);
    panel.position.set(-0.025, (ev.beltY + 0.3) * 0.5, len * 0.5);
    hinge.add(panel);
    const glass = new THREE.Mesh(new THREE.BoxGeometry(0.03, ev.height - ev.beltY - 0.12, len * 0.85), glassMat);
    glass.position.set(-0.02, (ev.beltY + ev.height - 0.12) * 0.5, len * 0.52);
    hinge.add(glass);

    const recess = new THREE.Mesh(new THREE.BoxGeometry(0.04, ev.height - 0.48, len - 0.08), recessMat);
    recess.position.set(-hw + 0.01, (ev.height + 0.28) * 0.5, front + len * 0.5);
    root.add(recess);

    return {
      root,
      hinge,
      dispose: () => {
        panel.geometry.dispose();
        glass.geometry.dispose();
        recess.geometry.dispose();
        paintMat.dispose();
        glassMat.dispose();
        recessMat.dispose();
      },
    };
  }

  private removeScene(s: AngryScene): void {
    const idx = this.scenes.indexOf(s);
    if (idx >= 0) this.scenes.splice(idx, 1);
    if (s.doorGroup) this.group.remove(s.doorGroup);
    s.disposeDoor?.();
    this.group.remove(s.personGroup);
    s.personGroup.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh && m.material) (m.material as THREE.Material).dispose();
    });
  }

  public shiftOrigin(delta: THREE.Vector3): void {
    for (const s of this.scenes) {
      if (s.restPos) {
        s.restPos.x -= delta.x;
        s.restPos.z -= delta.z;
      }
      if (s.doorGroup) s.doorGroup.position.sub(delta);
      s.personGroup.position.sub(delta);
    }
  }

  public clear(): void {
    for (const s of [...this.scenes]) this.removeScene(s);
  }

  public update(dt: number, playerPos: THREE.Vector3): void {
    this.simTime += dt;

    for (const s of [...this.scenes]) {
      const pose = s.ev.getPose();
      if (!pose.alive || !pose.knocked) {
        this.removeScene(s);
        continue;
      }

      if (s.startTime === null) {
        if (pose.knocked.rest === null || this.simTime - s.hitTime < DELAY_SEC) continue;
        s.startTime = this.simTime;
        s.restPos = { x: pose.x, z: pose.z, yaw: pose.yaw };
        const d = this.buildDoor(s.ev);
        d.root.position.set(pose.x, pose.y, pose.z);
        d.root.rotation.y = pose.yaw;
        this.group.add(d.root);
        s.doorGroup = d.root;
        s.doorHinge = d.hinge;
        s.disposeDoor = d.dispose;
        s.personGroup.visible = true;
      }

      // Cancel cleanly if bumped again
      if (
        pose.knocked.rest === null ||
        !s.restPos ||
        Math.hypot(pose.x - s.restPos.x, pose.z - s.restPos.z) > 0.6
      ) {
        this.removeScene(s);
        continue;
      }

      const t = this.simTime - s.startTime;
      const leaveAt = DOOR_OPEN_SEC + CLIMB_OUT_SEC + STAY_SEC;
      const backFrac = t > leaveAt ? (t - leaveAt) / RETURN_SEC : 0;
      if (backFrac >= 1 + DOOR_CLOSE_SEC / RETURN_SEC) {
        this.removeScene(s);
        continue;
      }

      const openAmt = backFrac > 1
        ? 1 - ease(((backFrac - 1) * RETURN_SEC) / DOOR_CLOSE_SEC)
        : ease(t / DOOR_OPEN_SEC);
      if (s.doorHinge) s.doorHinge.rotation.y = -DOOR_MAX_RAD * openAmt;

      const outAmt = ease((t - DOOR_OPEN_SEC * 0.5) / CLIMB_OUT_SEC) * (1 - ease(backFrac));
      const lx = -Math.cos(s.restPos.yaw);
      const lz = Math.sin(s.restPos.yaw);
      const fx = -Math.sin(s.restPos.yaw);
      const fz = -Math.cos(s.restPos.yaw);
      const lateralDist = 0.45 + 1.15 * outAmt;
      const px = s.restPos.x + fx * 0.25 + lx * lateralDist;
      const pz = s.restPos.z + fz * 0.25 + lz * lateralDist;

      s.personGroup.visible = backFrac < 1;
      s.personGroup.position.set(px, pose.y - 0.5 * (1 - outAmt), pz);
      s.personGroup.rotation.y = outAmt < 0.72
        ? Math.atan2(-lx, -lz)
        : Math.atan2(-(playerPos.x - px), -(playerPos.z - pz));

      // Angry double-arm waving gesture ("Ce faci, mă?!")
      if (outAmt > 0.75 && backFrac === 0) {
        const w = Math.sin(this.simTime * 11);
        s.rArm.rotation.x = -2.4 + w * 0.35;
        s.rArm.rotation.z = -0.25 + Math.cos(this.simTime * 8) * 0.15;
        s.lArm.rotation.x = -1.25 + w * 0.2;
        s.lArm.rotation.z = 0.45;
        s.lLeg.rotation.x = 0;
        s.rLeg.rotation.x = 0;
      } else {
        const stride = Math.sin(this.simTime * 7) * 0.4;
        s.lLeg.rotation.x = stride;
        s.rLeg.rotation.x = -stride;
        s.lArm.rotation.x = -stride * 0.6;
        s.rArm.rotation.x = stride * 0.6;
      }
    }
  }

  public dispose(): void {
    this.clear();
    this.torsoGeo.dispose();
    this.headGeo.dispose();
    this.armGeo.dispose();
    this.legGeo.dispose();
  }
}
