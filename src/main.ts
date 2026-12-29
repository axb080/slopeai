import * as THREE from 'three';
import {
  DEFAULT_LOCATION,
  GRAPHICS_PRESETS,
  type GeoLocation,
  type GraphicsPresetId,
} from './config';
import { Atmosphere } from './render/Atmosphere';
import { PostProcessing } from './render/PostProcessing';
import { WEATHER_UNIFORMS } from './render/WeatherUniforms';
import { CollisionSystem } from './world/CollisionSystem';
import { DynamicColliderSystem } from './world/DynamicColliderSystem';
import { ChunkManager } from './world/ChunkManager';
import { BuildingLabelManager } from './world/BuildingLabelManager';
import { WaterSystem } from './world/WaterSystem';
import { TrafficManager } from './world/TrafficManager';
import { AngryDriverSystem } from './world/AngryDriverSystem';
import { BreakableProps } from './world/BreakableProps';
import { PoliceSystem } from './world/PoliceSystem';
import { BirdLife } from './world/BirdLife';
import { PedestrianManager } from './world/PedestrianManager';
import { PlayerController } from './entities/PlayerController';
import { VehicleController } from './entities/VehicleController';
import { CameraRig } from './camera/CameraRig';
import { SoundEngine } from './audio/SoundEngine';
import { MultiplayerManager } from './network/MultiplayerManager';
import { HUD } from './ui/HUD';
import './style.css';

type GameState = 'BOOT' | 'STREAMING_SPAWN' | 'PLAYING' | 'TELEPORTING';

const SPAWN_TIMEOUT_SEC = 4.0;
const AUTO_RECOVER_AFTER_SEC = 8.0;

function showCrashOverlay(title: string, message: string, detail?: string): void {
  if (document.getElementById('crash-overlay')) return;
  const el = document.createElement('div');
  el.id = 'crash-overlay';
  el.className = 'crash-overlay';
  el.innerHTML = `
    <div class="crash-card">
      <h3>${title}</h3>
      <p>${message}</p>
      ${detail ? `<pre>${detail.slice(0, 320)}</pre>` : ''}
      <button class="btn btn-primary" onclick="location.reload()">Reload WorldDrive 3D</button>
    </div>
  `;
  document.body.appendChild(el);
}

class WorldDriveGame {
  private renderer: THREE.WebGLRenderer;
  private scene: THREE.Scene;
  private camera: THREE.PerspectiveCamera;
  private cameraRig: CameraRig;
  private postProcessing: PostProcessing;
  private collision: CollisionSystem;
  private dynamicColliders: DynamicColliderSystem;
  private water: WaterSystem;
  private osmWorld: ChunkManager;
  private buildingLabels: BuildingLabelManager;
  private breakableProps: BreakableProps;
  private traffic: TrafficManager;
  private angryDrivers: AngryDriverSystem;
  private police: PoliceSystem;
  private birds: BirdLife;
  private pedestrians: PedestrianManager;
  private atmosphere: Atmosphere;
  private player: PlayerController;
  private vehicle: VehicleController;
  private audio: SoundEngine;
  private multiplayer: MultiplayerManager;
  private hud: HUD;

  private state: GameState = 'BOOT';
  private activePresetId: GraphicsPresetId = 'high';
  private currentLocation: GeoLocation = DEFAULT_LOCATION;
  private inVehicle = true;
  private spawnTimer = 0;
  private manualLightsOverride: boolean | null = null;

  // Adaptive DPR governor (WorldHood-inspired smoothness in dense Bucharest!)
  private dprScale = 1.0;
  private dprEvalTimer = 0;

  private keys = new Set<string>();
  private pointerDown = false;
  private lastPointerX = 0;
  private lastPointerY = 0;

  private rafId = 0;
  private startTimeMs = 0;
  private lastFrameTime = 0;
  private fpsSmoothed = 60;
  private frameMsSmoothed = 16.6;
  private hudAccum = 0;
  private lastPoliceMsg: string | null = null;

  private onResizeBound = () => this.handleResize();
  private onKeyDownBound = (e: KeyboardEvent) => this.handleKeyDown(e);
  private onKeyUpBound = (e: KeyboardEvent) => this.handleKeyUp(e);
  private onPointerDownBound = (e: PointerEvent) => this.handlePointerDown(e);
  private onPointerMoveBound = (e: PointerEvent) => this.handlePointerMove(e);
  private onPointerUpBound = () => this.handlePointerUp();
  private onWheelBound = (e: WheelEvent) => this.handleWheel(e);
  private onBeforeUnloadBound = () => this.dispose();

  constructor() {
    const canvas = document.getElementById('scene-canvas') as HTMLCanvasElement;
    const hudRoot = document.getElementById('hud-root') as HTMLElement;
    const preset = GRAPHICS_PRESETS[this.activePresetId];

    canvas.addEventListener('webglcontextlost', (e) => {
      e.preventDefault();
      showCrashOverlay('WebGL Context Lost', 'The graphics context was interrupted. Reload to resume driving the Fiat Punto (IL 04 DOE).');
    });

    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      powerPreference: 'high-performance',
      stencil: false,
      preserveDrawingBuffer: true,
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, preset.pixelRatioCap));
    this.renderer.setSize(window.innerWidth, window.innerHeight);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.02;
    this.renderer.shadowMap.enabled = preset.shadows;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.info.autoReset = false;

    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(58, window.innerWidth / window.innerHeight, 0.5, 2400);
    this.cameraRig = new CameraRig(this.camera);

    this.collision = new CollisionSystem();
    this.dynamicColliders = new DynamicColliderSystem();
    this.water = new WaterSystem();
    this.atmosphere = new Atmosphere(this.scene, this.renderer, preset);
    this.water.syncSky(this.atmosphere.getSkyUniforms());
    this.postProcessing = new PostProcessing(this.renderer, this.scene, this.camera, preset);
    this.audio = new SoundEngine();

    this.hud = new HUD(hudRoot, {
      onTeleport: (loc) => this.teleportTo(loc),
      onGraphicsPreset: (id) => this.applyGraphicsPreset(id),
      onAOToggle: (enabled) => {
        this.postProcessing.setAOEnabled(enabled);
        this.hud.showToast(`N8AO: ${enabled ? 'ON' : 'OFF'}`);
      },
      onManualShiftToggle: (enabled) => {
        this.vehicle.manualShifting = enabled;
        this.hud.showToast(`Transmission: ${enabled ? 'Manual (Q/E)' : 'Automatic'}`);
      },
      onDrivetrainChange: (mode) => {
        this.vehicle.drivetrainMode = mode;
        this.hud.showToast(`Drivetrain: ${this.vehicle.drivetrainLabel}`);
      },
      onArcadeBoostToggle: (enabled) => {
        this.vehicle.arcadeBoost = enabled;
        this.hud.showToast(`Arcade Boost: ${enabled ? 'ON' : 'OFF'}`);
      },
      onPoliceToggle: (enabled) => {
        this.police.setEnabled(enabled);
        this.hud.showToast(`Poliția: ${enabled ? 'ON' : 'OFF'}`);
      },
      onMpConnect: (roomId, profile) => {
        this.multiplayer.saveProfile(profile);
        this.multiplayer.connect(roomId);
        this.refreshMultiplayerUI();
        this.hud.showToast(`Joined P2P room: ${this.multiplayer.roomId}`);
      },
      onMpDisconnect: () => {
        this.multiplayer.disconnect();
        this.refreshMultiplayerUI();
        this.hud.showToast('Disconnected from P2P room');
      },
      onMpCopyInvite: () => {
        const url = this.multiplayer.getInviteUrl();
        void navigator.clipboard?.writeText(url).catch(() => {});
        this.hud.showToast(`Invite copied: ?room=${this.multiplayer.roomId}`);
      },
      onMpSendChat: (text) => this.multiplayer.sendChat(text),
      onMpTeleportToPeer: (lat, lon, name) => {
        this.teleportTo({ name, shortName: name.slice(0, 18), lat, lon });
      },
      onVolumeChange: (v) => this.audio.setVolume(v),
      onMuteToggle: (m) => this.audio.setMuted(m),
      onOpenSearch: () => this.hud.openSearch(),
      onOpenSettings: () => this.hud.openSettings(),
      onCycleCamera: () => this.cycleCamera(),
      onCycleTime: () => this.cycleWeather(),
      onScreenshot: () => this.takeScreenshot(),
      onExitPhotoMode: () => this.togglePhotoMode(false),
      onTouchInput: (key, pressed) => {
        this.audio.unlock();
        if (pressed) this.keys.add(key);
        else this.keys.delete(key);
      },
    });

    this.breakableProps = new BreakableProps();
    this.scene.add(this.breakableProps.group);

    this.buildingLabels = new BuildingLabelManager();
    this.scene.add(this.buildingLabels.group);

    this.osmWorld = new ChunkManager(
      this.collision,
      this.dynamicColliders,
      this.water,
      preset,
      this.renderer.capabilities.getMaxAnisotropy(),
    );
    this.osmWorld.setBreakableProps(this.breakableProps);
    this.osmWorld.setLabelManager(this.buildingLabels);
    this.scene.add(this.osmWorld.container);

    this.angryDrivers = new AngryDriverSystem();
    this.scene.add(this.angryDrivers.group);

    this.traffic = new TrafficManager();
    this.traffic.onHardCrash = (ev) => this.angryDrivers.trigger(ev);
    this.scene.add(this.traffic.group);

    this.police = new PoliceSystem();
    this.scene.add(this.police.group);

    this.birds = new BirdLife();
    this.scene.add(this.birds.mesh);

    this.pedestrians = new PedestrianManager();
    this.scene.add(this.pedestrians.group);

    this.player = new PlayerController();
    this.player.setVisible(false);
    this.scene.add(this.player.group);

    this.vehicle = new VehicleController(0);
    this.vehicle.setDriverPresent(true);
    this.vehicle.onExhaustPop = () => this.audio.playExhaustPop();
    this.vehicle.onCollisionEvent = (ev) => {
      if (ev.kind === 'traffic' || ev.kind === 'police' || ev.kind === 'pedestrian') {
        this.police.reportIncident(ev.kind, ev.id, ev.impactSpeedMs);
      }
      if (ev.impactSpeedMs > 3.5) {
        this.cameraRig.triggerShake(Math.min(1, ev.impactSpeedMs / 16));
      }
    };
    this.scene.add(this.vehicle.group);
    this.scene.add(this.vehicle.effectsGroup);

    // Serverless WebRTC P2P Multiplayer (auto-joins ?room=... or romania-public!)
    this.multiplayer = new MultiplayerManager();
    this.multiplayer.onChatMessage = (msg) => this.hud.pushChatMessage(msg);
    this.multiplayer.onRemoteHorn = () => this.audio.playHorn();
    this.multiplayer.onStatusChange = () => this.refreshMultiplayerUI();
    this.scene.add(this.multiplayer.group);
    this.multiplayer.connect();

    this.attachListeners();
    this.hud.setCityLabel(this.currentLocation.shortName);
    this.refreshMultiplayerUI();
    this.startWorld(this.currentLocation);

    this.startTimeMs = performance.now();
    this.lastFrameTime = this.startTimeMs;
    this.rafId = requestAnimationFrame((now) => this.loop(now));
  }

  private attachListeners(): void {
    window.addEventListener('resize', this.onResizeBound);
    window.addEventListener('keydown', this.onKeyDownBound);
    window.addEventListener('keyup', this.onKeyUpBound);
    this.renderer.domElement.addEventListener('pointerdown', this.onPointerDownBound);
    window.addEventListener('pointermove', this.onPointerMoveBound);
    window.addEventListener('pointerup', this.onPointerUpBound);
    this.renderer.domElement.addEventListener('wheel', this.onWheelBound, { passive: true });
    window.addEventListener('beforeunload', this.onBeforeUnloadBound);
  }

  private detachListeners(): void {
    window.removeEventListener('resize', this.onResizeBound);
    window.removeEventListener('keydown', this.onKeyDownBound);
    window.removeEventListener('keyup', this.onKeyUpBound);
    this.renderer.domElement.removeEventListener('pointerdown', this.onPointerDownBound);
    window.removeEventListener('pointermove', this.onPointerMoveBound);
    window.removeEventListener('pointerup', this.onPointerUpBound);
    this.renderer.domElement.removeEventListener('wheel', this.onWheelBound);
    window.removeEventListener('beforeunload', this.onBeforeUnloadBound);
  }

  private resetDynamicSystems(location: GeoLocation): void {
    this.traffic.clear();
    this.traffic.setCityContext(location.lat, location.lon);
    this.traffic.setNightMode(this.atmosphere.isDark);
    this.angryDrivers.clear();
    this.police.reset();
    this.birds.clear();
    this.pedestrians.clear();
    this.breakableProps.clear();
    this.vehicle.clearEffects();
  }

  private startWorld(location: GeoLocation): void {
    this.currentLocation = location;
    this.state = 'STREAMING_SPAWN';
    this.spawnTimer = 0;

    this.hud.setCityLabel(location.shortName);
    this.hud.setStreamingStatus(true, `Streaming ${location.shortName}...`);
    this.resetDynamicSystems(location);

    const headingRad = THREE.MathUtils.degToRad(location.headingDeg ?? 0);
    this.vehicle.placeAt(0, 0, 0, headingRad);
    this.player.placeAt(2.5, 0, 0, headingRad);
    this.cameraRig.orbitYaw = headingRad;
    this.cameraRig.enterEstablishingView(new THREE.Vector3(0, 0, 0));

    this.osmWorld.setNightMode(this.atmosphere.isDark);
    this.osmWorld.load(location.lat, location.lon, location.alt ?? 0);
  }

  private teleportTo(location: GeoLocation): void {
    this.audio.unlock();
    this.currentLocation = location;
    this.state = 'TELEPORTING';
    this.spawnTimer = 0;

    this.hud.setCityLabel(location.shortName);
    this.hud.setStreamingStatus(true, `Streaming ${location.shortName}...`);
    this.resetDynamicSystems(location);

    const headingRad = THREE.MathUtils.degToRad(location.headingDeg ?? 0);
    this.vehicle.placeAt(0, 0, 0, headingRad);
    this.player.placeAt(2.5, 0, 0, headingRad);
    this.cameraRig.orbitYaw = headingRad;
    this.cameraRig.enterEstablishingView(new THREE.Vector3(0, 0, 0));

    this.osmWorld.teleport(location.lat, location.lon, location.alt ?? 0);
  }

  private applyGraphicsPreset(id: GraphicsPresetId): void {
    this.activePresetId = id;
    this.dprScale = 1.0;
    const preset = GRAPHICS_PRESETS[id];
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, preset.pixelRatioCap));
    this.renderer.shadowMap.enabled = preset.shadows;
    this.atmosphere.applyGraphicsPreset(preset);
    this.postProcessing.applyPreset(preset);
    this.osmWorld.setGraphicsPreset(preset);
    this.hud.showToast(`Graphics: ${preset.label}`);
  }

  private cycleCamera(): void {
    const mode = this.cameraRig.cycleMode();
    this.hud.setPhotoMode(false);
    this.hud.showToast(`Camera: ${mode.charAt(0).toUpperCase() + mode.slice(1)}`);
  }

  private cycleWeather(): void {
    this.atmosphere.cycleWeather();
    this.vehicle.setLightsOn(this.manualLightsOverride ?? this.atmosphere.isDark);
    this.osmWorld.setNightMode(this.atmosphere.isDark);
    this.traffic.setNightMode(this.atmosphere.isDark);
    this.hud.showToast(`Weather: ${this.atmosphere.currentWeatherLabel}`);
  }

  private togglePhotoMode(force?: boolean): void {
    const enter = force ?? this.cameraRig.mode !== 'photo';
    if (enter) { this.cameraRig.enterPhotoMode(); this.hud.setPhotoMode(true); }
    else { this.cameraRig.exitPhotoMode(); this.hud.setPhotoMode(false); }
  }

  private takeScreenshot(): void {
    this.renderer.info.reset();
    this.postProcessing.render();
    const a = document.createElement('a');
    a.href = this.renderer.domElement.toDataURL('image/png');
    a.download = `worlddrive-${this.currentLocation.shortName.toLowerCase().replace(/\s+/g, '-')}.png`;
    a.click();
    this.hud.showToast('Screenshot saved');
  }

  private toggleEnterExitVehicle(): void {
    if (this.inVehicle) {
      const rightX = Math.cos(this.vehicle.yaw), rightZ = -Math.sin(this.vehicle.yaw);
      const exitX = this.vehicle.position.x - rightX * 2.2;
      const exitZ = this.vehicle.position.z - rightZ * 2.2;
      const hit = this.collision.raycastGround(exitX, this.vehicle.position.y + 4, exitZ, 12, false);
      const exitY = hit ? hit.point.y + 0.1 : this.vehicle.position.y;
      this.player.placeAt(exitX, exitY, exitZ, this.vehicle.yaw);
      this.player.setVisible(true);
      this.vehicle.setDriverPresent(false);
      this.inVehicle = false;
      this.hud.showToast('On Foot');
    } else {
      const dist = this.player.position.distanceTo(this.vehicle.position);
      if (dist <= 7.0) {
        this.player.setVisible(false);
        this.vehicle.setDriverPresent(true);
        this.inVehicle = true;
        this.hud.showToast(`Driving ${this.vehicle.style.name}`);
      } else {
        const hit = this.collision.raycastGround(this.player.position.x, this.player.position.y + 8, this.player.position.z, 20, false);
        this.vehicle.placeAt(this.player.position.x, hit ? hit.point.y + 0.15 : this.player.position.y, this.player.position.z, this.player.yaw);
        this.player.setVisible(false);
        this.vehicle.setDriverPresent(true);
        this.inVehicle = true;
        this.hud.showToast(`Summoned ${this.vehicle.style.name}`);
      }
    }
  }

  private recoverVehicle(): void {
    const dryRoad = this.osmWorld.findNearestDryRoad(this.vehicle.position.x, this.vehicle.position.z);
    this.vehicle.resetUpright(this.collision, dryRoad);
    if (dryRoad) this.cameraRig.orbitYaw = dryRoad.yaw;
    this.police.reset();
    this.atmosphere.setUnderwater(false);
    this.audio.setUnderwater(false);
    this.hud.showToast('Repaired & recovered onto dry road');
  }

  private handleResize(): void {
    this.camera.aspect = window.innerWidth / window.innerHeight;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(window.innerWidth, window.innerHeight);
    this.postProcessing.onResize();
  }

  private handleKeyDown(e: KeyboardEvent): void {
    this.audio.unlock();
    const tag = (e.target as HTMLElement | null)?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA') { if (e.key === 'Escape') this.hud.closeModals(); return; }
    if (e.code === 'F3') { e.preventDefault(); this.hud.toggleTelemetry(); return; }
    if (e.code === 'Escape') {
      if (this.cameraRig.mode === 'photo') this.togglePhotoMode(false);
      else if (this.hud.hasOpenModal) this.hud.closeModals();
      else this.hud.openSettings();
      return;
    }
    if (e.code === 'KeyM') { this.hud.openSearch(); return; }
    if (e.code === 'KeyN') { this.refreshMultiplayerUI(); this.hud.openMultiplayer(); return; }
    if (e.code === 'KeyY' && !this.hud.hasOpenModal) { e.preventDefault(); this.hud.focusChat(); return; }
    if (this.hud.hasOpenModal) return;

    this.keys.add(e.code);
    if (e.repeat) return;

    switch (e.code) {
      case 'KeyF': this.toggleEnterExitVehicle(); break;
      case 'KeyC': { const s = this.vehicle.cycleStyle(); this.hud.showToast(`Vehicle: ${s.name}`); break; }
      case 'KeyV': this.cycleCamera(); break;
      case 'KeyL': {
        const on = this.vehicle.toggleLights();
        this.manualLightsOverride = on;
        this.hud.showToast(`Headlights: ${on ? 'ON (Manual)' : 'OFF (Manual)'}`);
        break;
      }
      case 'KeyR': this.recoverVehicle(); break;
      case 'KeyH': {
        this.audio.playHorn();
        const geo = this.osmWorld.getWorldLatLonAlt(this.getActivePosition());
        this.multiplayer.sendHorn(geo.lat, geo.lon);
        this.pedestrians.notifyHorn(this.getActivePosition());
        this.birds.startle(this.getActivePosition(), 26);
        break;
      }
      case 'KeyG': {
        const res = this.pedestrians.greetNearest(
          this.getActivePosition(),
          this.atmosphere.currentWeatherLabel,
          this.currentLocation.shortName,
        );
        if (res) this.hud.showGreeting(res.line);
        else this.hud.showToast('No pedestrian nearby to greet');
        break;
      }
      case 'KeyQ':
        if (this.inVehicle && this.cameraRig.mode !== 'photo' && this.vehicle.manualShifting) this.vehicle.shiftDown();
        break;
      case 'KeyE':
        if (this.inVehicle && this.cameraRig.mode !== 'photo' && this.vehicle.manualShifting) this.vehicle.shiftUp();
        break;
      case 'KeyT': this.cycleWeather(); break;
      case 'KeyP': this.togglePhotoMode(); break;
    }
  }

  private handleKeyUp(e: KeyboardEvent): void { this.keys.delete(e.code); }
  private handlePointerDown(e: PointerEvent): void { this.audio.unlock(); this.pointerDown = true; this.lastPointerX = e.clientX; this.lastPointerY = e.clientY; }
  private handlePointerMove(e: PointerEvent): void {
    if (!this.pointerDown || this.hud.hasOpenModal) return;
    const dx = e.clientX - this.lastPointerX, dy = e.clientY - this.lastPointerY;
    this.lastPointerX = e.clientX; this.lastPointerY = e.clientY;
    this.cameraRig.applyMouseLook(dx, dy);
  }
  private handlePointerUp(): void { this.pointerDown = false; }
  private handleWheel(e: WheelEvent): void { if (!this.hud.hasOpenModal) this.cameraRig.applyWheelZoom(e.deltaY); }

  private refreshMultiplayerUI(): void {
    const pos = this.getActivePosition();
    this.hud.syncMultiplayerUI(
      this.multiplayer.connected,
      this.multiplayer.roomId,
      this.multiplayer.profile,
      this.multiplayer.getPeersList(pos.x, pos.z),
    );
  }

  private getActivePosition(): THREE.Vector3 { return this.inVehicle ? this.vehicle.position : this.player.position; }
  private getActiveYaw(): number { return this.inVehicle ? this.vehicle.yaw : this.player.yaw; }

  private readMovementAxes() {
    return {
      forward: (this.keys.has('KeyW') || this.keys.has('ArrowUp') ? 1 : 0) - (this.keys.has('KeyS') || this.keys.has('ArrowDown') ? 1 : 0),
      right: (this.keys.has('KeyD') || this.keys.has('ArrowRight') ? 1 : 0) - (this.keys.has('KeyA') || this.keys.has('ArrowLeft') ? 1 : 0),
      sprint: this.keys.has('ShiftLeft') || this.keys.has('ShiftRight'),
      jump: this.keys.has('Space'),
    };
  }

  private loop(now: number): void {
    this.rafId = requestAnimationFrame((t) => this.loop(t));
    try {
      const rawMs = now - this.lastFrameTime;
      this.lastFrameTime = now;
      const dt = Math.min(0.05, Math.max(0.001, rawMs / 1000));
      const elapsedSec = (now - this.startTimeMs) / 1000;
      this.frameMsSmoothed += (rawMs - this.frameMsSmoothed) * 0.08;
      this.fpsSmoothed = 1000 / Math.max(1, this.frameMsSmoothed);

      // Adaptive Pixel-Ratio Governor keeps dense Bucharest smooth!
      this.dprEvalTimer += dt;
      if (this.dprEvalTimer >= 1.5 && this.state === 'PLAYING') {
        this.dprEvalTimer = 0;
        const cap = Math.min(window.devicePixelRatio, GRAPHICS_PRESETS[this.activePresetId].pixelRatioCap);
        let nextScale = this.dprScale;
        if (this.frameMsSmoothed > 32 && this.dprScale > 0.7) nextScale = Math.max(0.7, this.dprScale - 0.1);
        else if (this.frameMsSmoothed < 15 && this.dprScale < 1.0) nextScale = Math.min(1.0, this.dprScale + 0.08);
        if (Math.abs(nextScale - this.dprScale) > 0.01) {
          this.dprScale = nextScale;
          this.renderer.setPixelRatio(Math.max(0.75, cap * this.dprScale));
          this.postProcessing.onResize();
        }
      }

      const activePos = this.getActivePosition();
      const speedKmh = this.inVehicle ? this.vehicle.speedKmh : this.player.horizontalSpeed * 3.6;

      this.water.update(dt);
      this.osmWorld.update(dt, activePos);
      this.buildingLabels.update(activePos);

      let surfaceKind: 'asphalt' | 'cobblestone' | 'gravel' | 'offroad' = 'asphalt';

      if (this.state === 'STREAMING_SPAWN' || this.state === 'TELEPORTING') {
        this.spawnTimer += dt;
        this.hud.setStreamingStatus(true, `Streaming ${this.currentLocation.shortName}...`, this.osmWorld.loadedModels);
        if (this.osmWorld.centerTileReady || this.spawnTimer >= SPAWN_TIMEOUT_SEC) {
          let sx = 0, sz = 0;
          let yaw = THREE.MathUtils.degToRad(this.currentLocation.headingDeg ?? 0);
          const rs = this.osmWorld.findNearestDryRoad(0, 0);
          if (rs) { sx = rs.x; sz = rs.z; yaw = rs.yaw; }
          const hit = this.collision.raycastGround(sx, 1500, sz, 2600, true);
          const sy = hit ? hit.point.y + 0.14 : 0.2;
          this.vehicle.placeAt(sx, sy, sz, yaw);
          this.player.placeAt(sx + 2.5, sy, sz, yaw);
          this.cameraRig.orbitYaw = yaw;
          this.cameraRig.startSwoopDown();
          this.hud.setStreamingStatus(false);
          this.state = 'PLAYING';
        }
        this.cameraRig.update(dt, activePos, this.getActiveYaw(), this.inVehicle, 0, this.collision);
      } else if (this.state === 'PLAYING') {
        this.collision.updateBubble(activePos);
        const move = this.hud.hasOpenModal ? { forward: 0, right: 0, sprint: false, jump: false } : this.readMovementAxes();
        const roadSegs = this.osmWorld.getTrafficSegments();
        const crosswalks = this.osmWorld.getCrosswalks();
        surfaceKind = this.osmWorld.getSurfaceTypeAt(activePos.x, activePos.z);

        // Animated pedestrians, sliding/spinning AI traffic, angry drivers, birds & POLIȚIA
        this.pedestrians.update(dt, activePos, this.osmWorld.getSidewalkPaths(), crosswalks, this.dynamicColliders);
        this.traffic.update(
          dt,
          activePos,
          this.getActiveYaw(),
          this.inVehicle ? this.vehicle.speedMs : 0,
          roadSegs,
          crosswalks,
          this.pedestrians.getCrossingPositions(),
          this.dynamicColliders,
          () => this.audio.playTrafficHorn(),
          this.collision,
          this.water,
        );
        this.angryDrivers.update(dt, activePos);
        this.police.update(
          dt,
          activePos,
          this.inVehicle ? this.vehicle.speedMs : 0,
          this.inVehicle,
          roadSegs,
          this.collision,
          this.dynamicColliders,
        );
        this.birds.update(dt, activePos, this.osmWorld.hasWaterNearby());

        // Serverless WebRTC P2P Multiplayer sync (20 Hz global WGS84 + PvP OBB collisions!)
        const localGeo = this.osmWorld.getWorldLatLonAlt(activePos);
        this.multiplayer.update(
          dt,
          {
            lat: localGeo.lat,
            lon: localGeo.lon,
            alt: localGeo.alt,
            yaw: this.getActiveYaw(),
            pitch: this.inVehicle ? this.vehicle.pitch : 0,
            roll: this.inVehicle ? this.vehicle.roll : 0,
            steer: this.inVehicle ? this.vehicle.steerAngleRad : 0,
            speedMs: this.inVehicle ? this.vehicle.speedMs : this.player.horizontalSpeed,
            braking: this.inVehicle ? this.vehicle.isBrakingNow : false,
            lightsOn: this.vehicle.lightsOn,
            drifting: this.inVehicle && this.vehicle.isDrifting,
            inVehicle: this.inVehicle,
            city: this.currentLocation.shortName,
          },
          activePos,
          (la, lo) => this.osmWorld.latLonToLocalXZ(la, lo),
          this.collision,
          this.dynamicColliders,
        );

        this.breakableProps.update(
          dt,
          this.vehicle.position,
          this.vehicle.velocity,
          this.vehicle.yaw,
          this.inVehicle && !this.police.isBusted,
          this.collision,
          (snapped, spdMs, sx, sz) => {
            this.audio.playImpactThud(Math.min(1, spdMs / 10));
            this.cameraRig.triggerShake(snapped ? 0.38 : 0.16);
            if (snapped) this.police.reportIncident('sign', `${Math.round(sx)},${Math.round(sz)}`, spdMs);
          },
        );

        if (this.cameraRig.mode === 'photo') {
          const up = (this.keys.has('KeyE') ? 1 : 0) - (this.keys.has('KeyQ') ? 1 : 0);
          this.cameraRig.update(dt, activePos, this.getActiveYaw(), this.inVehicle, 0, this.collision, {
            forward: move.forward, right: move.right, up, sprint: move.sprint,
          });
        } else {
          if (this.inVehicle) {
            const input = this.police.isBusted
              ? { throttle: 0, steer: 0, handbrake: true, nitro: false }
              : { throttle: move.forward, steer: move.right, handbrake: move.jump, nitro: move.sprint };
            this.vehicle.update(
              dt,
              input,
              this.collision,
              this.dynamicColliders,
              this.water,
              (i) => this.audio.playWaterSplash(i),
              (i) => this.audio.playImpactThud(i),
              surfaceKind,
              WEATHER_UNIFORMS.wetness.value,
            );
            if (this.vehicle.pendingCameraShake > 0) {
              this.cameraRig.triggerShake(this.vehicle.pendingCameraShake);
              this.vehicle.pendingCameraShake = 0;
            }
            if (this.vehicle.autoRecoverTimer >= AUTO_RECOVER_AFTER_SEC) this.recoverVehicle();
          } else {
            this.vehicle.update(dt, { throttle: 0, steer: 0, handbrake: false, nitro: false }, this.collision, this.dynamicColliders, this.water, undefined, undefined, surfaceKind, WEATHER_UNIFORMS.wetness.value);
            this.player.update(dt, move, this.cameraRig.activeYaw, this.collision, (sp) => this.audio.playFootstep(sp), this.dynamicColliders);
          }

          const shiftDelta = this.osmWorld.checkFloatingOrigin(this.getActivePosition());
          if (shiftDelta) {
            this.collision.shiftOrigin(shiftDelta);
            this.buildingLabels.shiftOrigin(shiftDelta);
            this.traffic.shiftOrigin(shiftDelta);
            this.angryDrivers.shiftOrigin(shiftDelta);
            this.police.shiftOrigin(shiftDelta);
            this.birds.shiftOrigin(shiftDelta);
            this.pedestrians.shiftOrigin(shiftDelta);
            this.breakableProps.shiftOrigin(shiftDelta);
            this.multiplayer.shiftOrigin(shiftDelta);
            this.player.shiftOrigin(shiftDelta);
            this.vehicle.shiftOrigin(shiftDelta);
            this.cameraRig.shiftOrigin(shiftDelta);
          }

          // Smooth Q/E side-glance when Automatic transmission!
          const lookTarget = this.inVehicle && !this.vehicle.manualShifting && !this.hud.hasOpenModal
            ? ((this.keys.has('KeyQ') ? 1 : 0) - (this.keys.has('KeyE') ? 1 : 0)) * 0.58
            : 0;

          this.cameraRig.update(
            dt,
            this.getActivePosition(),
            this.getActiveYaw(),
            this.inVehicle,
            this.vehicle.isUsingNitro ? speedKmh * 1.2 : speedKmh,
            this.collision,
            undefined,
            {
              lookTarget,
              steer: move.right,
              rumbleBob: this.vehicle.lastCameraRumble.bob,
              rumbleRoll: this.vehicle.lastCameraRumble.roll,
              velocityYaw: this.vehicle.velocityYaw,
              driftAngle: this.vehicle.driftAngleRad,
            },
          );
        }

        const camWater = this.water.getWaterInfoAt(this.camera.position.x, this.camera.position.y, this.camera.position.z);
        const isCamUnder = camWater.inWater && this.camera.position.y < camWater.waterY;
        this.atmosphere.setUnderwater(isCamUnder);
        this.audio.setUnderwater(isCamUnder);
        this.audio.update(
          this.inVehicle && this.cameraRig.mode !== 'photo' && !this.vehicle.engineStalled,
          this.vehicle.rpmNormalized,
          speedKmh,
          this.vehicle.tireSlipIntensity,
          this.vehicle.throttleLoad,
        );
        this.audio.setEnvironmentAudio(
          this.atmosphere.rain,
          this.inVehicle ? this.vehicle.lastRumbleIntensity : 0,
          this.police.sirenIntensity,
        );
      } else {
        this.cameraRig.update(dt, activePos, this.getActiveYaw(), this.inVehicle, 0, this.collision);
      }

      this.atmosphere.update(dt, this.getActivePosition(), elapsedSec);
      this.water.syncSky(this.atmosphere.getSkyUniforms());
      this.osmWorld.factory.updateWeatherSurface(WEATHER_UNIFORMS.wetness.value, WEATHER_UNIFORMS.night.value);

      this.renderer.info.reset();
      this.postProcessing.render();

      this.hudAccum += dt;
      if (this.hudAccum >= 0.066) {
        this.hudAccum = 0;
        const pos = this.getActivePosition();
        const geo = this.osmWorld.getWorldLatLonAlt(pos);
        const camWater = this.water.getWaterInfoAt(this.camera.position.x, this.camera.position.y, this.camera.position.z);
        const isCamUnder = camWater.inWater && this.camera.position.y < camWater.waterY;
        const camLabel = this.cameraRig.mode === 'chase' ? 'Chase' : this.cameraRig.mode === 'hood' ? 'Hood' : this.cameraRig.mode === 'orbit' ? 'Orbit' : 'Photo';
        const surfaceState = this.vehicle.isSubmerged
          ? 'SUBMERGED'
          : this.vehicle.inWater
            ? 'WATER'
            : this.vehicle.onBridge
              ? 'BRIDGE'
              : this.atmosphere.rain > 0.35
                ? 'RAIN'
                : this.atmosphere.wetness > 0.35
                  ? 'WET'
                  : 'DRY';
        const policeSnap = this.police.getSnapshot();
        if (policeSnap.message && policeSnap.message !== this.lastPoliceMsg) {
          this.lastPoliceMsg = policeSnap.message;
          this.hud.showToast(policeSnap.message);
        } else if (!policeSnap.message) {
          this.lastPoliceMsg = null;
        }

        this.hud.updateHUD({
          fps: this.fpsSmoothed,
          frameMs: this.frameMsSmoothed,
          speedKmh: this.inVehicle ? this.vehicle.speedKmh : this.player.horizontalSpeed * 3.6,
          rpm: this.inVehicle ? this.vehicle.rpmNormalized : 0,
          engineRpm: this.inVehicle ? this.vehicle.engineRpm : 0,
          slopePitchDeg: this.inVehicle ? this.vehicle.slopePitchDeg : 0,
          wheelContacts: this.inVehicle ? this.vehicle.wheelContacts : 1,
          gear: this.inVehicle ? this.vehicle.gear : 'F',
          nitro: this.vehicle.nitro,
          inVehicle: this.inVehicle,
          submerged: this.vehicle.isSubmerged,
          modeLabel: this.inVehicle ? this.vehicle.style.name : 'On Foot',
          camLabel,
          lat: geo.lat,
          lon: geo.lon,
          alt: geo.alt,
          yaw: this.getActiveYaw(),
          streetName: this.osmWorld.getNearestStreetName(pos.x, pos.z),
          minimap: this.osmWorld.getMinimapGeometry(pos.x, pos.z, 195),
          attributions: this.osmWorld.getAttributions(),
          telemetry: this.osmWorld.getTelemetry(),
          bubbleMeshes: this.collision.activeBubbleCount,
          aoActive: this.postProcessing.isAOActive,
          drawCalls: this.renderer.info.render.calls,
          triangles: this.renderer.info.render.triangles,
          gpuGeoms: this.renderer.info.memory.geometries,
          gpuTextures: this.renderer.info.memory.textures,
          surfaceState,
          underwater: isCamUnder,
          trafficCount: this.traffic.activeCount,
          pedCount: this.pedestrians.activeCount,
          weatherLabel: this.atmosphere.currentWeatherLabel,
          damagePct: this.vehicle.damage.total * 100,
          police: policeSnap,
          surfaceKind,
          driftAngleDeg: this.inVehicle ? this.vehicle.driftAngleDeg : 0,
          tireSlipIntensity: this.inVehicle ? this.vehicle.tireSlipIntensity : 0,
          remoteBlips: this.multiplayer.getRemoteBlips(pos.x, pos.z),
        });
        this.refreshMultiplayerUI();
      }
    } catch (err) {
      cancelAnimationFrame(this.rafId);
      console.error('[WorldDrive] Fatal loop error:', err);
      showCrashOverlay(
        'The game stopped unexpectedly',
        'An unexpected runtime error occurred. Reload to restart your Fiat Punto (IL 04 DOE).',
        err instanceof Error ? `${err.name}: ${err.message}` : String(err),
      );
    }
  }

  public dispose(): void {
    cancelAnimationFrame(this.rafId);
    this.detachListeners();
    this.postProcessing.dispose();
    this.osmWorld.dispose();
    this.buildingLabels.dispose();
    this.breakableProps.dispose();
    this.traffic.dispose();
    this.angryDrivers.dispose();
    this.police.dispose();
    this.birds.dispose();
    this.pedestrians.dispose();
    this.multiplayer.dispose();
    this.water.dispose();
    this.collision.clear();
    this.dynamicColliders.clear();
    this.player.dispose();
    this.vehicle.dispose();
    this.atmosphere.dispose();
    this.audio.dispose();
    this.renderer.dispose();
  }
}

window.addEventListener('DOMContentLoaded', () => {
  try {
    new WorldDriveGame();
  } catch (err) {
    showCrashOverlay(
      'Unable to start WorldDrive 3D',
      'WebGL2 initialization failed. Please reload or check GPU acceleration.',
      err instanceof Error ? `${err.name}: ${err.message}` : String(err),
    );
  }
});
