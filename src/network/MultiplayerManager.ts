import * as THREE from 'three';
import { joinRoom, type MessageAction, type Room } from 'trystero';
import {
  buildFiatPuntoModel,
  createRomanianPlateTexture,
  type PuntoRig,
} from '../entities/FiatPuntoModel';
import type { CollisionSystem } from '../world/CollisionSystem';
import type { DynamicColliderSystem, DynamicVehicleBody } from '../world/DynamicColliderSystem';

export interface PlayerProfile {
  name: string;
  plate: string;
  carColor: number;
}

export interface PeerStatePacket {
  lat: number;
  lon: number;
  alt: number;
  yaw: number;
  pitch: number;
  roll: number;
  steer: number;
  speedMs: number;
  braking: boolean;
  lightsOn: boolean;
  drifting: boolean;
  inVehicle: boolean;
  name: string;
  plate: string;
  color: number;
  city: string;
}

export interface ChatMessage {
  id: string;
  sender: string;
  plate: string;
  text: string;
  local: boolean;
  time: number;
}

export interface PeerSummary {
  peerId: string;
  name: string;
  plate: string;
  color: number;
  city: string;
  lat: number;
  lon: number;
  distanceM: number | null;
}

export interface RemoteBlip {
  dx: number;
  dz: number;
  yaw: number;
  name: string;
}

interface RemotePeerEntity {
  peerId: string;
  state: PeerStatePacket;
  lastHeardMs: number;
  rig: PuntoRig | null;
  plateTex: THREE.CanvasTexture | null;
  tagSprite: THREE.Sprite | null;
  tagTex: THREE.CanvasTexture | null;
  renderedColor: number;
  renderedPlate: string;
  renderedName: string;
  localX: number;
  localY: number;
  localZ: number;
  renderX: number;
  renderY: number;
  renderZ: number;
  renderYaw: number;
  renderPitch: number;
  renderRoll: number;
  wheelSpin: number;
  hasRenderPos: boolean;
}

const APP_ID = 'worlddrive-3d-il04doe-v1';
const DEFAULT_ROOM = 'romania-public';
const SEND_INTERVAL_SEC = 0.05; // 20 Hz WebRTC P2P sync
const PROFILE_STORAGE_KEY = 'worlddrive_mp_profile_v1';

const STUN_SERVERS: RTCIceServer[] = [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' },
];

export const MP_CAR_COLORS = [
  { label: 'Grigio Punto', hex: 0x6e747a },
  { label: 'Rosso', hex: 0xc42828 },
  { label: 'Albastru', hex: 0x2563eb },
  { label: 'Alb Perlat', hex: 0xe9eef4 },
  { label: 'Verde', hex: 0x1e6b4f },
  { label: 'Galben Taxi', hex: 0xeab308 },
  { label: 'Negru', hex: 0x1c2026 },
];

function loadSavedProfile(): PlayerProfile {
  try {
    const raw = localStorage.getItem(PROFILE_STORAGE_KEY);
    if (raw) {
      const p = JSON.parse(raw) as Partial<PlayerProfile>;
      if (typeof p.name === 'string' && typeof p.plate === 'string' && typeof p.carColor === 'number') {
        return {
          name: p.name.slice(0, 18) || 'Șofer DOE',
          plate: p.plate.slice(0, 12).toUpperCase() || 'IL 04 DOE',
          carColor: p.carColor,
        };
      }
    }
  } catch {
    // ignore storage errors
  }
  return {
    name: `Șofer ${Math.floor(100 + Math.random() * 899)}`,
    plate: 'IL 04 DOE',
    carColor: 0x6e747a,
  };
}

function createNameSprite(name: string, plate: string): { sprite: THREE.Sprite; tex: THREE.CanvasTexture } {
  const c = document.createElement('canvas');
  c.width = 384;
  c.height = 96;
  const ctx = c.getContext('2d')!;
  ctx.clearRect(0, 0, c.width, c.height);

  ctx.fillStyle = 'rgba(10, 14, 22, 0.78)';
  ctx.strokeStyle = 'rgba(56, 189, 248, 0.75)';
  ctx.lineWidth = 4;
  ctx.beginPath();
  ctx.roundRect(12, 10, c.width - 24, c.height - 20, 22);
  ctx.fill();
  ctx.stroke();

  ctx.fillStyle = '#f8fafc';
  ctx.font = 'bold 28px system-ui, Arial, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(name.slice(0, 16), c.width * 0.5, 36);

  ctx.fillStyle = '#38bdf8';
  ctx.font = '700 22px ui-monospace, monospace';
  ctx.fillText(plate.slice(0, 12), c.width * 0.5, 66);

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  const mat = new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: true });
  const sprite = new THREE.Sprite(mat);
  sprite.scale.set(3.2, 0.8, 1);
  sprite.position.set(0, 2.35, 0);
  return { sprite, tex };
}

function wrapAngleDiff(target: number, current: number): number {
  let d = target - current;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return d;
}

/**
 * 100% Free Serverless WebRTC P2P Multiplayer (powered by Trystero Nostr relays + public STUN).
 * Works natively on static GitHub Pages with ZERO backend servers or API keys!
 */
export class MultiplayerManager {
  public readonly group = new THREE.Group();
  public profile: PlayerProfile;
  public roomId: string;
  public connected = false;
  public connecting = false;
  public onChatMessage?: (msg: ChatMessage) => void;
  public onRemoteHorn?: (distanceM: number) => void;
  public onStatusChange?: () => void;

  private room: Room | null = null;
  private stateAction: MessageAction<PeerStatePacket> | null = null;
  private chatAction: MessageAction<{ sender: string; plate: string; text: string }> | null = null;
  private hornAction: MessageAction<{ lat: number; lon: number }> | null = null;
  private peers = new Map<string, RemotePeerEntity>();
  private sendAccum = 0;
  private lastLocalLat = 44.3833;
  private lastLocalLon = 27.8333;

  constructor() {
    this.profile = loadSavedProfile();
    const params = new URLSearchParams(window.location.search);
    const urlRoom = params.get('room')?.trim().toLowerCase().replace(/[^a-z0-9-_]/g, '');
    this.roomId = urlRoom || DEFAULT_ROOM;
  }

  public get peerCount(): number {
    return this.peers.size;
  }

  public saveProfile(profile: Partial<PlayerProfile>): void {
    this.profile = {
      name: (profile.name ?? this.profile.name).trim().slice(0, 18) || 'Șofer DOE',
      plate: (profile.plate ?? this.profile.plate).trim().slice(0, 12).toUpperCase() || 'IL 04 DOE',
      carColor: profile.carColor ?? this.profile.carColor,
    };
    try {
      localStorage.setItem(PROFILE_STORAGE_KEY, JSON.stringify(this.profile));
    } catch {
      // ignore storage errors
    }
    this.onStatusChange?.();
  }

  public getInviteUrl(): string {
    const url = new URL(window.location.href);
    url.searchParams.set('room', this.roomId);
    return url.toString();
  }

  public connect(roomIdInput?: string): void {
    const cleaned = (roomIdInput ?? this.roomId)
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9-_]/g, '')
      .slice(0, 32);
    const targetRoom = cleaned || DEFAULT_ROOM;

    if (this.connected && targetRoom === this.roomId) return;
    this.disconnect();

    this.roomId = targetRoom;
    this.connecting = true;
    this.onStatusChange?.();

    try {
      const room = joinRoom(
        {
          appId: APP_ID,
          rtcConfig: { iceServers: STUN_SERVERS },
        },
        targetRoom,
      );
      this.room = room;
      this.connected = true;
      this.connecting = false;

      const stateAction = room.makeAction<PeerStatePacket>('state');
      const chatAction = room.makeAction<{ sender: string; plate: string; text: string }>('chat');
      const hornAction = room.makeAction<{ lat: number; lon: number }>('horn');
      this.stateAction = stateAction;
      this.chatAction = chatAction;
      this.hornAction = hornAction;

      room.onPeerJoin(({ peerId }) => {
        if (!this.peers.has(peerId)) {
          this.onStatusChange?.();
        }
      });

      room.onPeerLeave(({ peerId }) => {
        this.removePeer(peerId);
        this.onStatusChange?.();
      });

      stateAction.onMessage((pkt, { peerId }) => {
        if (!pkt || typeof pkt.lat !== 'number' || typeof pkt.lon !== 'number') return;
        this.handleRemoteState(peerId, pkt);
      });

      chatAction.onMessage((msg, { peerId }) => {
        if (!msg || typeof msg.text !== 'string') return;
        this.onChatMessage?.({
          id: `${peerId}_${Date.now()}`,
          sender: String(msg.sender || 'Șofer').slice(0, 18),
          plate: String(msg.plate || 'RO').slice(0, 12),
          text: msg.text.slice(0, 160),
          local: false,
          time: Date.now(),
        });
      });

      hornAction.onMessage((data) => {
        if (!data || typeof data.lat !== 'number' || typeof data.lon !== 'number') return;
        const dLat = (data.lat - this.lastLocalLat) * 111320;
        const dLon = (data.lon - this.lastLocalLon) * 111320 * Math.cos((this.lastLocalLat * Math.PI) / 180);
        const dist = Math.hypot(dLat, dLon);
        if (dist < 85) this.onRemoteHorn?.(dist);
      });

      this.onStatusChange?.();
    } catch (err) {
      console.warn('[Multiplayer] Failed to connect P2P room:', err);
      this.connected = false;
      this.connecting = false;
      this.onStatusChange?.();
    }
  }

  public disconnect(): void {
    if (this.room) {
      void this.room.leave().catch(() => {});
      this.room = null;
    }
    this.stateAction = null;
    this.chatAction = null;
    this.hornAction = null;
    this.connected = false;
    this.connecting = false;
    for (const id of Array.from(this.peers.keys())) this.removePeer(id);
    this.onStatusChange?.();
  }

  public sendChat(rawText: string): void {
    const text = rawText.trim().slice(0, 160);
    if (!text) return;
    this.onChatMessage?.({
      id: `local_${Date.now()}`,
      sender: this.profile.name,
      plate: this.profile.plate,
      text,
      local: true,
      time: Date.now(),
    });
    if (this.connected && this.chatAction) {
      void this.chatAction.send({
        sender: this.profile.name,
        plate: this.profile.plate,
        text,
      }).catch(() => {});
    }
  }

  public sendHorn(lat: number, lon: number): void {
    if (this.connected && this.hornAction) {
      void this.hornAction.send({ lat, lon }).catch(() => {});
    }
  }

  private handleRemoteState(peerId: string, pkt: PeerStatePacket): void {
    let entity = this.peers.get(peerId);
    if (!entity) {
      entity = {
        peerId,
        state: pkt,
        lastHeardMs: performance.now(),
        rig: null,
        plateTex: null,
        tagSprite: null,
        tagTex: null,
        renderedColor: pkt.color,
        renderedPlate: pkt.plate,
        renderedName: pkt.name,
        localX: 0,
        localY: 0,
        localZ: 0,
        renderX: 0,
        renderY: 0,
        renderZ: 0,
        renderYaw: pkt.yaw,
        renderPitch: pkt.pitch,
        renderRoll: pkt.roll,
        wheelSpin: 0,
        hasRenderPos: false,
      };
      this.peers.set(peerId, entity);
      this.onStatusChange?.();
    } else {
      entity.state = pkt;
      entity.lastHeardMs = performance.now();
    }
  }

  private ensurePeerRig(entity: RemotePeerEntity): void {
    const st = entity.state;
    const needsRebuild =
      !entity.rig ||
      entity.renderedColor !== st.color ||
      entity.renderedPlate !== st.plate;

    if (needsRebuild) {
      this.disposePeerVisuals(entity);
      const plateTex = createRomanianPlateTexture(st.plate || 'RO');
      const rig = buildFiatPuntoModel(plateTex, 0.31, 2.51, 1.47, st.color || 0xc42828);
      const { sprite, tex } = createNameSprite(st.name || 'Șofer', st.plate || 'RO');
      rig.root.add(sprite);
      this.group.add(rig.root);

      entity.rig = rig;
      entity.plateTex = plateTex;
      entity.tagSprite = sprite;
      entity.tagTex = tex;
      entity.renderedColor = st.color;
      entity.renderedPlate = st.plate;
      entity.renderedName = st.name;
      return;
    }

    if (entity.renderedName !== st.name && entity.rig && entity.tagSprite) {
      entity.rig.root.remove(entity.tagSprite);
      entity.tagTex?.dispose();
      (entity.tagSprite.material as THREE.Material).dispose();
      const { sprite, tex } = createNameSprite(st.name || 'Șofer', st.plate || 'RO');
      entity.rig.root.add(sprite);
      entity.tagSprite = sprite;
      entity.tagTex = tex;
      entity.renderedName = st.name;
    }
  }

  private disposePeerVisuals(entity: RemotePeerEntity): void {
    if (entity.rig) {
      this.group.remove(entity.rig.root);
      entity.rig.dispose();
      entity.rig = null;
    }
    entity.plateTex?.dispose();
    entity.plateTex = null;
    if (entity.tagSprite) {
      entity.tagTex?.dispose();
      (entity.tagSprite.material as THREE.Material).dispose();
      entity.tagSprite = null;
      entity.tagTex = null;
    }
  }

  private removePeer(peerId: string): void {
    const entity = this.peers.get(peerId);
    if (!entity) return;
    this.disposePeerVisuals(entity);
    this.peers.delete(peerId);
  }

  public shiftOrigin(delta: THREE.Vector3): void {
    for (const entity of this.peers.values()) {
      entity.localX -= delta.x;
      entity.localZ -= delta.z;
      entity.renderX -= delta.x;
      entity.renderZ -= delta.z;
      if (entity.rig) entity.rig.root.position.sub(delta);
    }
  }

  public update(
    dt: number,
    localPacket: Omit<PeerStatePacket, 'name' | 'plate' | 'color'>,
    playerPos: THREE.Vector3,
    latLonToLocalXZ: (lat: number, lon: number) => [number, number],
    collision: CollisionSystem,
    dynamicColliders: DynamicColliderSystem,
  ): void {
    this.lastLocalLat = localPacket.lat;
    this.lastLocalLon = localPacket.lon;

    // Broadcast local state at 20 Hz
    if (this.connected && this.stateAction && this.peers.size > 0) {
      this.sendAccum += dt;
      if (this.sendAccum >= SEND_INTERVAL_SEC) {
        this.sendAccum = 0;
        const pkt: PeerStatePacket = {
          ...localPacket,
          name: this.profile.name,
          plate: this.profile.plate,
          color: this.profile.carColor,
        };
        void this.stateAction.send(pkt).catch(() => {});
      }
    }

    const nowMs = performance.now();
    const vehiclesForCollision: DynamicVehicleBody[] = [];

    for (const [peerId, entity] of this.peers) {
      if (nowMs - entity.lastHeardMs > 15000) {
        this.removePeer(peerId);
        this.onStatusChange?.();
        continue;
      }

      const st = entity.state;
      const [lx, lz] = latLonToLocalXZ(st.lat, st.lon);
      entity.localX = lx;
      entity.localZ = lz;

      const dist = Math.hypot(lx - playerPos.x, lz - playerPos.z);
      if (dist > 340) {
        if (entity.rig) entity.rig.root.visible = false;
        continue;
      }

      this.ensurePeerRig(entity);
      const rig = entity.rig!;
      rig.root.visible = true;

      let targetY = st.alt;
      if (dist < 220) {
        const hit = collision.raycastGround(lx, Math.max(playerPos.y, 0) + 80, lz, 160, true);
        if (hit) targetY = hit.point.y + 0.08;
      }
      entity.localY = targetY;

      if (!entity.hasRenderPos || Math.hypot(lx - entity.renderX, lz - entity.renderZ) > 35) {
        entity.renderX = lx;
        entity.renderY = targetY;
        entity.renderZ = lz;
        entity.renderYaw = st.yaw;
        entity.renderPitch = st.pitch;
        entity.renderRoll = st.roll;
        entity.hasRenderPos = true;
      } else {
        const k = 1 - Math.exp(-dt * 12);
        entity.renderX += (lx - entity.renderX) * k;
        entity.renderY += (targetY - entity.renderY) * k;
        entity.renderZ += (lz - entity.renderZ) * k;
        entity.renderYaw += wrapAngleDiff(st.yaw, entity.renderYaw) * k;
        entity.renderPitch += (st.pitch - entity.renderPitch) * k;
        entity.renderRoll += (st.roll - entity.renderRoll) * k;
      }

      rig.root.position.set(entity.renderX, entity.renderY, entity.renderZ);
      rig.root.rotation.set(entity.renderPitch, entity.renderYaw, entity.renderRoll, 'YXZ');

      entity.wheelSpin -= (st.speedMs / 0.31) * dt;
      for (let i = 0; i < rig.wheelMeshes.length; i++) {
        rig.wheelMeshes[i].rotation.x = entity.wheelSpin;
        if (i < 2 && rig.wheelPivots[i]) rig.wheelPivots[i].rotation.y = st.steer;
      }
      for (const m of rig.headlightBulbs) m.emissiveIntensity = st.lightsOn ? 2.4 : 0.22;
      for (const m of rig.tailLightMats) m.emissiveIntensity = st.braking ? 3.8 : st.lightsOn ? 1.5 : 0.4;

      if (dist < 120) {
        const fx = -Math.sin(entity.renderYaw);
        const fz = -Math.cos(entity.renderYaw);
        vehiclesForCollision.push({
          id: 50000 + Math.abs(hashPeerId(peerId) % 9000),
          x: entity.renderX,
          y: entity.renderY,
          z: entity.renderZ,
          vx: fx * st.speedMs,
          vz: fz * st.speedMs,
          yaw: entity.renderYaw,
          halfW: 0.84,
          halfL: 2.01,
          massKg: 1130,
        });
      }
    }

    if (vehiclesForCollision.length > 0) {
      dynamicColliders.appendDynamicVehicles(vehiclesForCollision);
    }
  }

  public getRemoteBlips(playerX: number, playerZ: number): RemoteBlip[] {
    const out: RemoteBlip[] = [];
    for (const entity of this.peers.values()) {
      const dx = entity.localX - playerX;
      const dz = entity.localZ - playerZ;
      if (Math.hypot(dx, dz) > 260) continue;
      out.push({ dx, dz, yaw: entity.renderYaw, name: entity.state.name });
    }
    return out;
  }

  public getPeersList(playerX: number, playerZ: number): PeerSummary[] {
    const out: PeerSummary[] = [];
    for (const entity of this.peers.values()) {
      const d = entity.hasRenderPos
        ? Math.hypot(entity.localX - playerX, entity.localZ - playerZ)
        : null;
      out.push({
        peerId: entity.peerId,
        name: entity.state.name,
        plate: entity.state.plate,
        color: entity.state.color,
        city: entity.state.city,
        lat: entity.state.lat,
        lon: entity.state.lon,
        distanceM: d,
      });
    }
    return out;
  }

  public dispose(): void {
    this.disconnect();
  }
}

function hashPeerId(id: string): number {
  let h = 0;
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) | 0;
  return h;
}
