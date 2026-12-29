import {
  GRAPHICS_PRESETS,
  PRESET_CITIES,
  type GeoLocation,
  type GraphicsPresetId,
} from '../config';
import { searchPlaces } from '../services/Geocoder';
import type { ChunkTelemetry, MinimapGeometry } from '../world/ChunkManager';
import type { DrivetrainMode } from '../entities/CarPhysicsEngine';
import { formatLatLon } from '../world/GeoMath';
import type { PoliceSnapshot } from '../world/PoliceSystem';
import {
  MP_CAR_COLORS,
  type ChatMessage,
  type PeerSummary,
  type PlayerProfile,
  type RemoteBlip,
} from '../network/MultiplayerManager';

export interface HUDCallbacks {
  onTeleport: (loc: GeoLocation) => void;
  onGraphicsPreset: (id: GraphicsPresetId) => void;
  onAOToggle: (enabled: boolean) => void;
  onManualShiftToggle: (enabled: boolean) => void;
  onDrivetrainChange: (mode: DrivetrainMode) => void;
  onArcadeBoostToggle: (enabled: boolean) => void;
  onPoliceToggle: (enabled: boolean) => void;
  onMpConnect: (roomId: string, profile: PlayerProfile) => void;
  onMpDisconnect: () => void;
  onMpCopyInvite: () => void;
  onMpSendChat: (text: string) => void;
  onMpTeleportToPeer: (lat: number, lon: number, name: string) => void;
  onVolumeChange: (vol: number) => void;
  onMuteToggle: (muted: boolean) => void;
  onOpenSearch: () => void;
  onOpenSettings: () => void;
  onCycleCamera: () => void;
  onCycleTime: () => void;
  onScreenshot: () => void;
  onExitPhotoMode: () => void;
  onTouchInput: (key: string, pressed: boolean) => void;
}

const RPM_ARC_LEN = 204;

export class HUD {
  private root: HTMLElement;
  private callbacks: HUDCallbacks;

  private streamingPill!: HTMLElement;
  private streamingText!: HTMLElement;
  private waterBanner!: HTMLElement;
  private underwaterVignette!: HTMLElement;
  private cityLabel!: HTMLElement;
  private speedValue!: HTMLElement;
  private gearBadge!: HTMLElement;
  private rpmArcFill!: SVGPathElement;
  private nitroFill!: HTMLElement;
  private modeLabel!: HTMLElement;
  private camLabel!: HTMLElement;
  private driftBadge!: HTMLElement;
  private coordsEl!: HTMLElement;
  private streetPill!: HTMLElement;
  private streetText!: HTMLElement;
  private actionPromptText!: HTMLElement;
  private minimapCtx!: CanvasRenderingContext2D;
  private minimapCanvas!: HTMLCanvasElement;
  private attributionText!: HTMLElement;
  private telemetryPanel!: HTMLElement;
  private photoBar!: HTMLElement;
  private toastEl!: HTMLElement;
  private wantedPill!: HTMLElement;
  private wantedStars!: HTMLElement;
  private wantedStatus!: HTMLElement;
  private greetBubble!: HTMLElement;
  private damageChip!: HTMLElement;
  private greetTimer = 0;

  private searchModal!: HTMLElement;
  private searchInput!: HTMLInputElement;
  private searchResults!: HTMLElement;
  private coordsInput!: HTMLInputElement;
  private settingsModal!: HTMLElement;
  private volSlider!: HTMLInputElement;
  private mpModal!: HTMLElement;
  private mpChipDot!: HTMLElement;
  private mpChipText!: HTMLElement;
  private mpRoomInput!: HTMLInputElement;
  private mpNameInput!: HTMLInputElement;
  private mpPlateInput!: HTMLInputElement;
  private mpPeersList!: HTMLElement;
  private mpStatusText!: HTMLElement;
  private chatLog!: HTMLElement;
  private chatInput!: HTMLInputElement;
  private mpSelectedColor = 0x6e747a;
  private chatMessages: ChatMessage[] = [];

  private toastTimer = 0;
  private currentCityName = 'Fetești';
  private telemetryVisible = false;
  private muted = false;

  constructor(root: HTMLElement, callbacks: HUDCallbacks) {
    this.root = root;
    this.callbacks = callbacks;
    this.buildDOM();
    this.wireEvents();
  }

  public get hasOpenModal(): boolean {
    return (
      !this.searchModal.classList.contains('hidden') ||
      !this.settingsModal.classList.contains('hidden') ||
      !this.mpModal.classList.contains('hidden')
    );
  }

  private buildDOM(): void {
    this.root.innerHTML = `
      <div class="top-left-bar hud-interactive">
        <button class="chip" id="btn-city-chip" title="Open Search & Teleport (M)">
          <span class="dot"></span>
          <span id="city-label">Fetești</span>
        </button>
        <button class="chip" id="btn-mp-chip" title="Multiplayer P2P (N)">
          <span class="mp-dot" id="mp-chip-dot"></span>
          <span id="mp-chip-text">Online</span>
        </button>
        <button class="chip" id="btn-settings-chip" title="Settings (Esc)">⚙</button>
        <button class="chip" id="btn-time-chip" title="Cycle Weather (T)">☀</button>
        <button class="chip" id="btn-cam-chip" title="Cycle Camera (V)">🎥</button>
        <span class="damage-chip hidden" id="damage-chip">0% DMG</span>
      </div>

      <div class="wanted-pill hidden" id="wanted-pill">
        <span class="wanted-stars" id="wanted-stars">★</span>
        <span class="wanted-status" id="wanted-status">POLIȚIA</span>
      </div>

      <div class="greet-bubble" id="greet-bubble"></div>

      <div class="streaming-pill" id="streaming-pill">
        <span class="spinner"></span>
        <span id="streaming-text">Streaming 3D PBR World...</span>
      </div>

      <div class="underwater-vignette hidden" id="underwater-vignette"></div>

      <div class="water-banner hidden" id="water-banner">
        MAȘINA S-A SCUFUNDAT — Apasă <b>R</b> pentru recuperare pe șosea
      </div>

      <div class="telemetry-panel hidden" id="telemetry-panel"></div>

      <div class="minimap-card">
        <div class="minimap-ring">
          <canvas id="minimap-canvas" width="304" height="304"></canvas>
        </div>
        <button class="street-pill hud-interactive" id="street-pill" title="Open Map & Search (M)">
          <span class="s-dot"></span>
          <span id="street-text">Fetești</span>
        </button>
        <div class="coords-readout" id="coords-readout">44.38330° N, 27.83330° E</div>
      </div>

      <div class="action-prompt">
        <kbd>F</kbd>
        <span id="action-prompt-text">GET OUT</span>
      </div>

      <div class="speed-panel">
        <div class="drift-badge hidden" id="drift-badge">DRIFT 0°</div>
        <div class="speed-card" style="align-items:center;">
          <div style="display:flex;align-items:center;gap:8px;width:100%;justify-content:space-between;">
            <div class="rpm-arc-wrap">
              <svg class="rpm-svg" viewBox="0 0 156 92">
                <path d="M 14 82 A 65 65 0 0 1 142 82" fill="none" stroke="rgba(255,255,255,0.12)" stroke-width="8" stroke-linecap="round"/>
                <path id="rpm-arc-fill" d="M 14 82 A 65 65 0 0 1 142 82" fill="none" stroke="url(#rpmGrad)" stroke-width="8" stroke-linecap="round" stroke-dasharray="${RPM_ARC_LEN}" stroke-dashoffset="${RPM_ARC_LEN}"/>
                <defs>
                  <linearGradient id="rpmGrad" x1="0" y1="0" x2="1" y2="0">
                    <stop offset="0%" stop-color="#38bdf8"/>
                    <stop offset="55%" stop-color="#f5a623"/>
                    <stop offset="100%" stop-color="#ff5a5f"/>
                  </linearGradient>
                </defs>
              </svg>
              <div class="rpm-center">
                <div class="speed-value" id="speed-value" style="font-size:38px;">0</div>
                <div class="speed-unit">KM/H</div>
              </div>
            </div>
            <div class="gear-badge" id="gear-badge">1</div>
          </div>
          <div class="nitro-track"><div class="nitro-fill" id="nitro-fill"></div></div>
          <div class="mode-meta" style="width:100%;">
            <span id="mode-label">Fiat Punto (IL 04 DOE)</span>
            <span id="cam-label">Chase</span>
          </div>
        </div>
        <div class="keybinds-bar">
          <span class="kbd-chip"><b>WASD</b> Drive</span>
          <span class="kbd-chip"><b>Space</b> Handbrake</span>
          <span class="kbd-chip"><b>F</b> Exit</span>
          <span class="kbd-chip"><b>C</b> Car</span>
          <span class="kbd-chip"><b>V</b> Cam</span>
          <span class="kbd-chip"><b>L</b> Lights</span>
          <span class="kbd-chip"><b>R</b> Recover</span>
          <span class="kbd-chip"><b>H</b> Horn</span>
          <span class="kbd-chip"><b>G</b> Greet</span>
          <span class="kbd-chip"><b>N</b> Online</span>
          <span class="kbd-chip"><b>Y</b> Chat</span>
          <span class="kbd-chip"><b>M</b> Map</span>
          <span class="kbd-chip"><b>T</b> Weather</span>
          <span class="kbd-chip"><b>P</b> Photo</span>
          <span class="kbd-chip"><b>F3</b> Stats</span>
        </div>
      </div>

      <div class="mp-chat-box">
        <div class="mp-chat-log" id="mp-chat-log"></div>
        <input class="mp-chat-input hidden" id="mp-chat-input" type="text" maxlength="160" placeholder="Message room... (Enter send, Esc cancel)" />
      </div>

      <div class="attribution-bar">
        <span class="google-logo">🌍</span>
        <span class="attribution-text" id="attribution-text">© OpenStreetMap · OpenMapTiles · OpenFreeMap · Pure PBR</span>
      </div>

      <div class="photo-bar hidden hud-interactive" id="photo-bar">
        <span>Photo Mode — WASD fly · Shift fast · Q/E down/up · Drag look</span>
        <button class="btn btn-primary" id="btn-photo-shot">Download PNG</button>
        <button class="btn" id="btn-photo-exit">Exit (P)</button>
      </div>

      <div class="toast" id="toast"></div>

      <div class="touch-controls">
        <div class="touch-pad touch-left">
          <button class="touch-btn" data-key="KeyA">◀</button>
          <button class="touch-btn" data-key="KeyD">▶</button>
        </div>
        <div class="touch-pad touch-right">
          <button class="touch-btn" data-key="KeyW">▲</button>
          <button class="touch-btn" data-key="Space">◎</button>
          <button class="touch-btn" data-key="KeyS">▼</button>
        </div>
      </div>

      <!-- Search & Teleport Modal (M) -->
      <div class="modal-backdrop hidden hud-interactive" id="search-modal">
        <div class="modal">
          <div class="modal-header">
            <h2>Global Search &amp; Teleport</h2>
            <button class="btn" id="btn-close-search">Close</button>
          </div>
          <div class="field">
            <label>Search Any Address, Landmark, or City (OpenStreetMap)</label>
            <div class="input-row">
              <input id="search-input" type="text" placeholder="e.g. Fetesti, Bucharest, Paris, Tokyo..." />
              <button class="btn btn-primary" id="btn-run-search">Search</button>
            </div>
            <div class="search-results" id="search-results"></div>
          </div>
          <div class="field">
            <label>Quick Teleport Presets</label>
            <div class="preset-grid" id="preset-grid">
              ${PRESET_CITIES.map(
                (c, i) => `
                <button class="preset-btn" data-preset="${i}">
                  <strong>${c.name}</strong>
                  <span>${c.lat.toFixed(4)}, ${c.lon.toFixed(4)}</span>
                </button>`,
              ).join('')}
            </div>
          </div>
          <div class="field">
            <label>Custom Coordinates (lat, lon)</label>
            <div class="input-row">
              <input id="coords-input" type="text" placeholder="44.3833, 27.8333" />
              <button class="btn" id="btn-teleport-coords">Go</button>
            </div>
          </div>
        </div>
      </div>

      <!-- Settings / Pause Modal (Esc) -->
      <div class="modal-backdrop hidden hud-interactive" id="settings-modal">
        <div class="modal">
          <div class="modal-header">
            <h2>Settings &amp; Driving Physics</h2>
            <button class="btn" id="btn-close-settings">Resume</button>
          </div>
          <div class="field">
            <label>Graphics Preset</label>
            <div class="seg-group" id="preset-buttons">
              ${(['low', 'medium', 'high', 'ultra'] as GraphicsPresetId[])
                .map(
                  (id) =>
                    `<button class="seg-btn ${id === 'high' ? 'active' : ''}" data-gfx="${id}">${GRAPHICS_PRESETS[id].label}</button>`,
                )
                .join('')}
            </div>
          </div>
          <div class="field">
            <label>Real-Time Ambient Occlusion (N8AO)</label>
            <div class="seg-group" style="grid-template-columns: repeat(2, 1fr);" id="ao-buttons">
              <button class="seg-btn active" data-ao="on">N8AO On</button>
              <button class="seg-btn" data-ao="off">Off</button>
            </div>
          </div>
          <div class="field">
            <label>Drivetrain &amp; Drift Physics</label>
            <div class="seg-group" style="grid-template-columns: repeat(2, 1fr);" id="drivetrain-buttons">
              <button class="seg-btn active" data-drive="drift">Sport Drift</button>
              <button class="seg-btn" data-drive="rwd">RWD Drift</button>
              <button class="seg-btn" data-drive="fwd">Stock FWD</button>
              <button class="seg-btn" data-drive="awd">Rally AWD</button>
            </div>
          </div>
          <div class="field">
            <label>Transmission (5-Speed + Rev)</label>
            <div class="seg-group" style="grid-template-columns: repeat(2, 1fr);" id="tx-buttons">
              <button class="seg-btn active" data-tx="auto">Automatic</button>
              <button class="seg-btn" data-tx="manual">Manual (Q / E)</button>
            </div>
          </div>
          <div class="field">
            <label>Arcade Boost (Shift)</label>
            <div class="seg-group" style="grid-template-columns: repeat(2, 1fr);" id="boost-buttons">
              <button class="seg-btn active" data-boost="off">Realistic (Off)</button>
              <button class="seg-btn" data-boost="on">Arcade Boost</button>
            </div>
          </div>
          <div class="field">
            <label>Poliția Pursuit &amp; Wanted Stars</label>
            <div class="seg-group" style="grid-template-columns: repeat(2, 1fr);" id="police-buttons">
              <button class="seg-btn active" data-police="on">Enabled</button>
              <button class="seg-btn" data-police="off">Free Roam (Off)</button>
            </div>
          </div>
          <div class="field">
            <label>Audio Volume</label>
            <div class="input-row" style="align-items:center;">
              <input id="vol-slider" type="range" min="0" max="1" step="0.05" value="0.65" />
              <button class="btn" id="btn-mute">Mute</button>
            </div>
          </div>
        </div>
      </div>

      <!-- Serverless WebRTC Multiplayer Modal (N) -->
      <div class="modal-backdrop hidden hud-interactive" id="mp-modal">
        <div class="modal">
          <div class="modal-header">
            <h2>Multiplayer Online (P2P Free)</h2>
            <button class="btn" id="btn-close-mp">Close</button>
          </div>
          <div class="field">
            <label id="mp-status-text">Status: Connecting...</label>
            <div class="input-row">
              <input id="mp-room-input" type="text" placeholder="romania-public" maxlength="32" />
              <button class="btn btn-primary" id="btn-mp-connect">Join</button>
              <button class="btn" id="btn-mp-disconnect">Leave</button>
            </div>
            <div class="seg-group" style="grid-template-columns: repeat(3, 1fr); margin-top: 6px;">
              <button class="seg-btn" data-mproom="romania-public">romania-public</button>
              <button class="seg-btn" data-mproom="fetesti-doe">fetesti-doe</button>
              <button class="seg-btn" data-mproom="bucuresti">bucuresti</button>
            </div>
          </div>
          <div class="field">
            <label>Driver Name &amp; License Plate</label>
            <div class="input-row">
              <input id="mp-name-input" type="text" maxlength="18" placeholder="Șofer DOE" />
              <input id="mp-plate-input" type="text" maxlength="12" placeholder="IL 04 DOE" />
            </div>
          </div>
          <div class="field">
            <label>Fiat Punto Paint (visible to friends)</label>
            <div class="mp-swatches" id="mp-swatches">
              ${MP_CAR_COLORS.map(
                (c) => `<button class="mp-swatch" data-mpcolor="${c.hex}" title="${c.label}" style="background:#${c.hex.toString(16).padStart(6, '0')}"></button>`,
              ).join('')}
            </div>
          </div>
          <div class="field">
            <button class="btn btn-primary" id="btn-mp-invite" style="width:100%;">Copy Invite Link (?room=...)</button>
          </div>
          <div class="field">
            <label>Online Players in Room</label>
            <div class="mp-peers-list" id="mp-peers-list">
              <div class="mp-peer-row"><small>No other players connected yet. Share the invite link!</small></div>
            </div>
          </div>
        </div>
      </div>
    `;

    this.streamingPill = this.root.querySelector('#streaming-pill')!;
    this.streamingText = this.root.querySelector('#streaming-text')!;
    this.waterBanner = this.root.querySelector('#water-banner')!;
    this.underwaterVignette = this.root.querySelector('#underwater-vignette')!;
    this.cityLabel = this.root.querySelector('#city-label')!;
    this.speedValue = this.root.querySelector('#speed-value')!;
    this.gearBadge = this.root.querySelector('#gear-badge')!;
    this.rpmArcFill = this.root.querySelector('#rpm-arc-fill')!;
    this.nitroFill = this.root.querySelector('#nitro-fill')!;
    this.modeLabel = this.root.querySelector('#mode-label')!;
    this.camLabel = this.root.querySelector('#cam-label')!;
    this.driftBadge = this.root.querySelector('#drift-badge')!;
    this.coordsEl = this.root.querySelector('#coords-readout')!;
    this.streetPill = this.root.querySelector('#street-pill')!;
    this.streetText = this.root.querySelector('#street-text')!;
    this.actionPromptText = this.root.querySelector('#action-prompt-text')!;
    this.minimapCanvas = this.root.querySelector('#minimap-canvas')!;
    this.minimapCtx = this.minimapCanvas.getContext('2d')!;
    this.attributionText = this.root.querySelector('#attribution-text')!;
    this.telemetryPanel = this.root.querySelector('#telemetry-panel')!;
    this.photoBar = this.root.querySelector('#photo-bar')!;
    this.toastEl = this.root.querySelector('#toast')!;
    this.wantedPill = this.root.querySelector('#wanted-pill')!;
    this.wantedStars = this.root.querySelector('#wanted-stars')!;
    this.wantedStatus = this.root.querySelector('#wanted-status')!;
    this.greetBubble = this.root.querySelector('#greet-bubble')!;
    this.damageChip = this.root.querySelector('#damage-chip')!;

    this.searchModal = this.root.querySelector('#search-modal')!;
    this.searchInput = this.root.querySelector('#search-input')!;
    this.searchResults = this.root.querySelector('#search-results')!;
    this.coordsInput = this.root.querySelector('#coords-input')!;
    this.settingsModal = this.root.querySelector('#settings-modal')!;
    this.volSlider = this.root.querySelector('#vol-slider')!;
    this.mpModal = this.root.querySelector('#mp-modal')!;
    this.mpChipDot = this.root.querySelector('#mp-chip-dot')!;
    this.mpChipText = this.root.querySelector('#mp-chip-text')!;
    this.mpRoomInput = this.root.querySelector('#mp-room-input')!;
    this.mpNameInput = this.root.querySelector('#mp-name-input')!;
    this.mpPlateInput = this.root.querySelector('#mp-plate-input')!;
    this.mpPeersList = this.root.querySelector('#mp-peers-list')!;
    this.mpStatusText = this.root.querySelector('#mp-status-text')!;
    this.chatLog = this.root.querySelector('#mp-chat-log')!;
    this.chatInput = this.root.querySelector('#mp-chat-input')!;
  }

  private wireEvents(): void {
    this.root.querySelector('#btn-city-chip')?.addEventListener('click', () => this.callbacks.onOpenSearch());
    this.root.querySelector('#btn-mp-chip')?.addEventListener('click', () => this.openMultiplayer());
    this.root.querySelector('#btn-close-mp')?.addEventListener('click', () => this.closeModals());
    this.root.querySelector('#btn-mp-connect')?.addEventListener('click', () => {
      this.callbacks.onMpConnect(this.mpRoomInput.value, {
        name: this.mpNameInput.value,
        plate: this.mpPlateInput.value,
        carColor: this.mpSelectedColor,
      });
    });
    this.root.querySelector('#btn-mp-disconnect')?.addEventListener('click', () => this.callbacks.onMpDisconnect());
    this.root.querySelector('#btn-mp-invite')?.addEventListener('click', () => this.callbacks.onMpCopyInvite());
    this.root.querySelectorAll('[data-mproom]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const room = (btn as HTMLElement).dataset.mproom || 'romania-public';
        this.mpRoomInput.value = room;
        this.callbacks.onMpConnect(room, {
          name: this.mpNameInput.value,
          plate: this.mpPlateInput.value,
          carColor: this.mpSelectedColor,
        });
      });
    });
    this.root.querySelectorAll('.mp-swatch').forEach((btn) => {
      btn.addEventListener('click', () => {
        const hex = Number((btn as HTMLElement).dataset.mpcolor);
        this.mpSelectedColor = hex;
        this.root.querySelectorAll('.mp-swatch').forEach((s) => s.classList.toggle('active', Number((s as HTMLElement).dataset.mpcolor) === hex));
      });
    });
    this.chatInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        const val = this.chatInput.value;
        this.chatInput.value = '';
        this.chatInput.classList.add('hidden');
        this.chatInput.blur();
        this.callbacks.onMpSendChat(val);
      } else if (e.key === 'Escape') {
        this.chatInput.value = '';
        this.chatInput.classList.add('hidden');
        this.chatInput.blur();
      }
    });
    this.streetPill.addEventListener('click', () => this.callbacks.onOpenSearch());
    this.root.querySelector('#btn-settings-chip')?.addEventListener('click', () => this.callbacks.onOpenSettings());
    this.root.querySelector('#btn-time-chip')?.addEventListener('click', () => this.callbacks.onCycleTime());
    this.root.querySelector('#btn-cam-chip')?.addEventListener('click', () => this.callbacks.onCycleCamera());
    this.root.querySelector('#btn-photo-shot')?.addEventListener('click', () => this.callbacks.onScreenshot());
    this.root.querySelector('#btn-photo-exit')?.addEventListener('click', () => this.callbacks.onExitPhotoMode());

    this.root.querySelector('#btn-close-search')?.addEventListener('click', () => this.closeModals());
    this.root.querySelector('#btn-run-search')?.addEventListener('click', () => void this.runSearch());
    this.searchInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') void this.runSearch(); });

    this.root.querySelectorAll('.preset-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const city = PRESET_CITIES[Number((btn as HTMLElement).dataset.preset)];
        if (city) { this.closeModals(); this.callbacks.onTeleport(city); }
      });
    });

    this.root.querySelector('#btn-teleport-coords')?.addEventListener('click', () => {
      const parts = this.coordsInput.value.split(/[,\s]+/).map(Number);
      if (parts.length >= 2 && Number.isFinite(parts[0]) && Number.isFinite(parts[1])) {
        const lat = Math.max(-85, Math.min(85, parts[0]));
        const lon = Math.max(-180, Math.min(180, parts[1]));
        this.closeModals();
        this.callbacks.onTeleport({ name: `${lat.toFixed(4)}, ${lon.toFixed(4)}`, shortName: `${lat.toFixed(2)}, ${lon.toFixed(2)}`, lat, lon });
      }
    });

    this.root.querySelector('#btn-close-settings')?.addEventListener('click', () => this.closeModals());
    this.root.querySelectorAll('#preset-buttons .seg-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = (btn as HTMLElement).dataset.gfx as GraphicsPresetId;
        this.root.querySelectorAll('#preset-buttons .seg-btn').forEach((b) => b.classList.toggle('active', (b as HTMLElement).dataset.gfx === id));
        this.callbacks.onGraphicsPreset(id);
      });
    });
    this.root.querySelectorAll('#ao-buttons .seg-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const enabled = (btn as HTMLElement).dataset.ao === 'on';
        this.root.querySelectorAll('#ao-buttons .seg-btn').forEach((b) => b.classList.toggle('active', (b as HTMLElement).dataset.ao === (enabled ? 'on' : 'off')));
        this.callbacks.onAOToggle(enabled);
      });
    });
    this.root.querySelectorAll('#drivetrain-buttons .seg-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const mode = (btn as HTMLElement).dataset.drive as DrivetrainMode;
        this.root.querySelectorAll('#drivetrain-buttons .seg-btn').forEach((b) => b.classList.toggle('active', (b as HTMLElement).dataset.drive === mode));
        this.callbacks.onDrivetrainChange(mode);
      });
    });
    this.root.querySelectorAll('#tx-buttons .seg-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const manual = (btn as HTMLElement).dataset.tx === 'manual';
        this.root.querySelectorAll('#tx-buttons .seg-btn').forEach((b) => b.classList.toggle('active', (b as HTMLElement).dataset.tx === (manual ? 'manual' : 'auto')));
        this.callbacks.onManualShiftToggle(manual);
      });
    });
    this.root.querySelectorAll('#boost-buttons .seg-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const on = (btn as HTMLElement).dataset.boost === 'on';
        this.root.querySelectorAll('#boost-buttons .seg-btn').forEach((b) => b.classList.toggle('active', (b as HTMLElement).dataset.boost === (on ? 'on' : 'off')));
        this.callbacks.onArcadeBoostToggle(on);
      });
    });
    this.root.querySelectorAll('#police-buttons .seg-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const on = (btn as HTMLElement).dataset.police === 'on';
        this.root.querySelectorAll('#police-buttons .seg-btn').forEach((b) => b.classList.toggle('active', (b as HTMLElement).dataset.police === (on ? 'on' : 'off')));
        this.callbacks.onPoliceToggle(on);
      });
    });

    this.volSlider.addEventListener('input', () => this.callbacks.onVolumeChange(Number(this.volSlider.value)));
    const muteBtn = this.root.querySelector('#btn-mute') as HTMLButtonElement;
    muteBtn.addEventListener('click', () => {
      this.muted = !this.muted;
      muteBtn.textContent = this.muted ? 'Unmute' : 'Mute';
      this.callbacks.onMuteToggle(this.muted);
    });

    this.root.querySelectorAll('.touch-btn').forEach((btn) => {
      const key = (btn as HTMLElement).dataset.key!;
      const down = (e: Event) => { e.preventDefault(); this.callbacks.onTouchInput(key, true); };
      const up = (e: Event) => { e.preventDefault(); this.callbacks.onTouchInput(key, false); };
      btn.addEventListener('pointerdown', down);
      btn.addEventListener('pointerup', up);
      btn.addEventListener('pointerleave', up);
      btn.addEventListener('pointercancel', up);
    });
  }

  private async runSearch(): Promise<void> {
    const query = this.searchInput.value.trim();
    if (!query) return;
    this.searchResults.innerHTML = `<div class="search-item"><small>Searching global places...</small></div>`;
    const results = await searchPlaces(query);
    if (results.length === 0) {
      this.searchResults.innerHTML = `<div class="search-item"><small>No matching places found.</small></div>`;
      return;
    }
    this.searchResults.innerHTML = '';
    for (const r of results) {
      const el = document.createElement('button');
      el.className = 'search-item';
      const label = r.name.length > 72 ? `${r.name.slice(0, 72)}…` : r.name;
      el.innerHTML = `${label}<small>${r.lat.toFixed(5)}, ${r.lon.toFixed(5)} · via ${r.source}</small>`;
      el.addEventListener('click', () => {
        this.closeModals();
        this.callbacks.onTeleport({ name: r.name, shortName: r.name.split(',')[0].slice(0, 22), lat: r.lat, lon: r.lon });
      });
      this.searchResults.appendChild(el);
    }
  }

  public openSearch(): void {
    const wasOpen = !this.searchModal.classList.contains('hidden');
    this.closeModals();
    if (!wasOpen) {
      this.searchModal.classList.remove('hidden');
      setTimeout(() => this.searchInput.focus(), 40);
    }
  }

  public openSettings(): void {
    const wasOpen = !this.settingsModal.classList.contains('hidden');
    this.closeModals();
    if (!wasOpen) this.settingsModal.classList.remove('hidden');
  }

  public openMultiplayer(): void {
    const wasOpen = !this.mpModal.classList.contains('hidden');
    this.closeModals();
    if (!wasOpen) this.mpModal.classList.remove('hidden');
  }

  public focusChat(): void {
    this.closeModals();
    this.chatInput.value = '';
    this.chatInput.classList.remove('hidden');
    requestAnimationFrame(() => {
      this.chatInput.value = '';
      this.chatInput.focus();
    });
  }

  public pushChatMessage(msg: ChatMessage): void {
    this.chatMessages.push(msg);
    if (this.chatMessages.length > 6) this.chatMessages.shift();
    this.chatLog.innerHTML = this.chatMessages
      .map((m) => `<div class="mp-chat-msg ${m.local ? 'local' : ''}"><b>${this.escapeHtml(m.sender)} [${this.escapeHtml(m.plate)}]</b>${this.escapeHtml(m.text)}</div>`)
      .join('');
  }

  private escapeHtml(s: string): string {
    return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] || c));
  }

  public syncMultiplayerUI(
    connected: boolean,
    roomId: string,
    profile: PlayerProfile,
    peers: PeerSummary[],
  ): void {
    this.mpChipDot.classList.toggle('online', connected);
    this.mpChipText.textContent = connected ? `Online (${peers.length + 1})` : 'Offline';
    this.mpStatusText.textContent = connected
      ? `Connected · Room "${roomId}" · ${peers.length + 1} player(s) · WebRTC P2P`
      : 'Disconnected (Click Join to play online)';
    if (!this.mpRoomInput.matches(':focus') && !this.mpRoomInput.value) this.mpRoomInput.value = roomId;
    if (!this.mpNameInput.matches(':focus') && !this.mpNameInput.value) this.mpNameInput.value = profile.name;
    if (!this.mpPlateInput.matches(':focus') && !this.mpPlateInput.value) this.mpPlateInput.value = profile.plate;
    this.mpSelectedColor = profile.carColor;
    this.root.querySelectorAll('.mp-swatch').forEach((s) =>
      s.classList.toggle('active', Number((s as HTMLElement).dataset.mpcolor) === profile.carColor),
    );

    if (this.mpModal.classList.contains('hidden')) return;

    if (peers.length === 0) {
      this.mpPeersList.innerHTML = `<div class="mp-peer-row"><small>${connected ? 'Waiting for friends... Copy Invite Link above!' : 'Join a room to see online drivers.'}</small></div>`;
      return;
    }
    this.mpPeersList.innerHTML = '';
    for (const p of peers) {
      const row = document.createElement('div');
      row.className = 'mp-peer-row';
      const distTxt = p.distanceM !== null ? `${Math.round(p.distanceM)}m` : p.city;
      row.innerHTML = `
        <div class="mp-peer-meta">
          <strong>${this.escapeHtml(p.name)} <span style="color:#38bdf8">${this.escapeHtml(p.plate)}</span></strong>
          <small>${this.escapeHtml(distTxt)} · ${p.lat.toFixed(4)}, ${p.lon.toFixed(4)}</small>
        </div>
        <button class="btn" style="padding:4px 10px;font-size:11px;">TP</button>
      `;
      row.querySelector('button')?.addEventListener('click', () => {
        this.closeModals();
        this.callbacks.onMpTeleportToPeer(p.lat, p.lon, p.name);
      });
      this.mpPeersList.appendChild(row);
    }
  }

  public closeModals(): void {
    this.searchModal.classList.add('hidden');
    this.settingsModal.classList.add('hidden');
    this.mpModal.classList.add('hidden');
  }

  public setCityLabel(name: string): void {
    this.currentCityName = name;
    this.cityLabel.textContent = name;
    this.streetText.textContent = name;
  }

  public setStreamingStatus(visible: boolean, text = 'Streaming 3D PBR World...', tileCount = 0): void {
    this.streamingPill.classList.toggle('hidden', !visible);
    if (visible) this.streamingText.textContent = tileCount > 0 ? `${text} (${tileCount} chunks)` : text;
  }

  public setPhotoMode(active: boolean): void {
    this.root.classList.toggle('hud-hidden', active);
    this.photoBar.classList.toggle('hidden', !active);
  }

  public toggleTelemetry(): void {
    this.telemetryVisible = !this.telemetryVisible;
    this.telemetryPanel.classList.toggle('hidden', !this.telemetryVisible);
  }

  public showToast(msg: string): void {
    this.toastEl.textContent = msg;
    this.toastEl.classList.add('visible');
    window.clearTimeout(this.toastTimer);
    this.toastTimer = window.setTimeout(() => this.toastEl.classList.remove('visible'), 2200);
  }

  public showGreeting(line: string): void {
    this.greetBubble.textContent = `“${line}”`;
    this.greetBubble.classList.add('visible');
    window.clearTimeout(this.greetTimer);
    this.greetTimer = window.setTimeout(() => this.greetBubble.classList.remove('visible'), 3600);
  }

  public updateHUD(params: {
    fps: number;
    frameMs: number;
    speedKmh: number;
    rpm: number;
    engineRpm: number;
    slopePitchDeg: number;
    wheelContacts: number;
    gear: string;
    nitro: number;
    inVehicle: boolean;
    submerged: boolean;
    modeLabel: string;
    camLabel: string;
    lat: number;
    lon: number;
    alt: number;
    yaw: number;
    streetName?: string;
    minimap?: MinimapGeometry | null;
    attributions: string[];
    telemetry: ChunkTelemetry;
    bubbleMeshes: number;
    aoActive: boolean;
    drawCalls: number;
    triangles: number;
    gpuGeoms: number;
    gpuTextures: number;
    surfaceState: string;
    underwater: boolean;
    trafficCount: number;
    pedCount: number;
    weatherLabel: string;
    damagePct: number;
    police: PoliceSnapshot;
    surfaceKind: string;
    driftAngleDeg?: number;
    tireSlipIntensity?: number;
    remoteBlips?: RemoteBlip[];
  }): void {
    this.speedValue.textContent = String(Math.round(params.speedKmh));
    this.gearBadge.textContent = params.inVehicle ? params.gear : 'F';
    this.rpmArcFill.style.strokeDashoffset = String(Math.round(RPM_ARC_LEN * (1 - (params.inVehicle ? Math.max(0, Math.min(1, params.rpm)) : 0))));
    this.nitroFill.style.width = `${Math.round(params.nitro * 100)}%`;
    this.modeLabel.textContent = params.modeLabel;
    this.camLabel.textContent = params.camLabel;
    this.actionPromptText.textContent = params.inVehicle ? 'GET OUT' : 'DRIVE';
    const absDrift = Math.abs(params.driftAngleDeg ?? 0);
    const showDrift = params.inVehicle && absDrift >= 10 && params.speedKmh >= 18;
    this.driftBadge.classList.toggle('hidden', !showDrift);
    if (showDrift) this.driftBadge.textContent = `DRIFT ${Math.round(absDrift)}°`;
    this.waterBanner.classList.toggle('hidden', !params.submerged);
    this.underwaterVignette.classList.toggle('hidden', !params.underwater);

    // Subtle vehicle damage indicator
    if (params.damagePct >= 8) {
      this.damageChip.classList.remove('hidden');
      this.damageChip.textContent = `${Math.round(params.damagePct)}% DMG · R`;
    } else {
      this.damageChip.classList.add('hidden');
    }

    // WorldHood+ Wanted Stars Pill
    const pol = params.police;
    if (pol.level > 0 || pol.status === 'BUSTED') {
      this.wantedPill.classList.remove('hidden');
      this.wantedStars.textContent = '★'.repeat(Math.max(1, pol.level)) + '☆'.repeat(Math.max(0, 5 - Math.max(1, pol.level)));
      this.wantedStatus.textContent =
        pol.status === 'BUSTED'
          ? 'ARESTAT · R'
          : pol.status === 'SEARCHING'
            ? `SCAPI ${pol.escapeSeconds}s`
            : pol.status === 'STOPPED'
              ? `OPRIT ${Math.round(pol.bustProgress * 100)}%`
              : `URMĂRIRE (${pol.unitCount})`;
    } else {
      this.wantedPill.classList.add('hidden');
    }

    this.streetText.textContent = params.streetName
      ? `${params.streetName} · ${this.currentCityName}`
      : this.currentCityName;
    this.coordsEl.textContent = formatLatLon(params.lat, params.lon);
    if (params.attributions.length > 0) this.attributionText.textContent = params.attributions.join(' · ');

    this.drawMinimap(params.yaw, params.speedKmh, params.minimap ?? null, params.remoteBlips ?? []);

    if (this.telemetryVisible) {
      const t = params.telemetry;
      this.telemetryPanel.innerHTML = `
        <div class="telemetry-row"><span>FPS / Frame</span><span>${Math.round(params.fps)} (${params.frameMs.toFixed(1)}ms)</span></div>
        <div class="telemetry-row"><span>Draw / Tris</span><span>${params.drawCalls} / ${(params.triangles / 1000).toFixed(1)}k</span></div>
        <div class="telemetry-row"><span>GPU Geo / Tex</span><span>${params.gpuGeoms} / ${params.gpuTextures}</span></div>
        <div class="telemetry-row"><span>AO / Weather</span><span>${params.aoActive ? 'N8AO' : 'OFF'} / ${params.weatherLabel}</span></div>
        <div class="telemetry-row"><span>RPM / Slope</span><span>${Math.round(params.engineRpm)} / ${params.slopePitchDeg.toFixed(1)}°</span></div>
        <div class="telemetry-row"><span>${params.inVehicle ? 'Wheels / Surface' : 'Mode / Surface'}</span><span>${params.inVehicle ? `${params.wheelContacts}/4` : 'On Foot'} / ${params.surfaceKind}</span></div>
        ${params.inVehicle ? `<div class="telemetry-row"><span>Drift / Slip</span><span>${Math.round(absDrift)}° / ${Math.round((params.tireSlipIntensity ?? 0) * 100)}%</span></div>` : ''}
        <div class="telemetry-row"><span>Traffic / Peds</span><span>${params.trafficCount} / ${params.pedCount}</span></div>
        <div class="telemetry-row"><span>Chunks / BVH</span><span>${t.activeTiles}/${t.visibleTiles} / ${params.bubbleMeshes}</span></div>
        <div class="telemetry-row"><span>State / Alt</span><span>${params.surfaceState} / ${params.alt.toFixed(1)}m</span></div>
      `;
    }
  }

  private drawMinimap(yaw: number, speedKmh: number, minimap: MinimapGeometry | null, remoteBlips: RemoteBlip[] = []): void {
    const ctx = this.minimapCtx;
    const w = this.minimapCanvas.width, h = this.minimapCanvas.height;
    const cx = w / 2, cy = h / 2, r = w * 0.48, pxPerMeter = r / 190;

    ctx.clearRect(0, 0, w, h);
    ctx.save();
    ctx.beginPath(); ctx.arc(cx, cy, r, 0, Math.PI * 2); ctx.clip();
    ctx.fillStyle = '#0f1218'; ctx.fillRect(0, 0, w, h);
    ctx.save(); ctx.translate(cx, cy); ctx.rotate(yaw);

    if (minimap) {
      ctx.fillStyle = '#15506d';
      for (const poly of minimap.water) {
        if (poly.pts.length < 3) continue;
        ctx.beginPath();
        ctx.moveTo(poly.pts[0][0] * pxPerMeter, poly.pts[0][1] * pxPerMeter);
        for (let i = 1; i < poly.pts.length; i++) ctx.lineTo(poly.pts[i][0] * pxPerMeter, poly.pts[i][1] * pxPerMeter);
        ctx.closePath(); ctx.fill();
      }
      ctx.fillStyle = '#222631'; ctx.strokeStyle = '#303645'; ctx.lineWidth = 1;
      for (const poly of minimap.buildings) {
        if (poly.pts.length < 3) continue;
        ctx.beginPath();
        ctx.moveTo(poly.pts[0][0] * pxPerMeter, poly.pts[0][1] * pxPerMeter);
        for (let i = 1; i < poly.pts.length; i++) ctx.lineTo(poly.pts[i][0] * pxPerMeter, poly.pts[i][1] * pxPerMeter);
        ctx.closePath(); ctx.fill(); ctx.stroke();
      }
      ctx.strokeStyle = '#3b4354'; ctx.lineWidth = 3.5; ctx.lineCap = 'round'; ctx.beginPath();
      for (const s of minimap.roads) { if (!s.major) { ctx.moveTo(s.ax * pxPerMeter, s.az * pxPerMeter); ctx.lineTo(s.bx * pxPerMeter, s.bz * pxPerMeter); } }
      ctx.stroke();
      ctx.strokeStyle = '#6c778c'; ctx.lineWidth = 6; ctx.beginPath();
      for (const s of minimap.roads) { if (s.major) { ctx.moveTo(s.ax * pxPerMeter, s.az * pxPerMeter); ctx.lineTo(s.bx * pxPerMeter, s.bz * pxPerMeter); } }
      ctx.stroke();
    }

    // Remote P2P multiplayer friends (bright cyan markers!)
    for (const b of remoteBlips) {
      const bx = b.dx * pxPerMeter;
      const bz = b.dz * pxPerMeter;
      if (bx * bx + bz * bz > (r - 12) * (r - 12)) continue;
      ctx.save();
      ctx.translate(bx, bz);
      ctx.fillStyle = '#38bdf8';
      ctx.strokeStyle = '#0c1220';
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.arc(0, 0, 7, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.restore();
    }

    ctx.fillStyle = '#ff5a5f'; ctx.font = '900 22px system-ui, sans-serif';
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText('N', 0, -(r - 20));
    ctx.restore();

    const cone = ctx.createRadialGradient(cx, cy, 4, cx, cy, 74);
    cone.addColorStop(0, 'rgba(255, 90, 95, 0.36)');
    cone.addColorStop(1, 'rgba(255, 90, 95, 0.0)');
    ctx.fillStyle = cone; ctx.beginPath(); ctx.moveTo(cx, cy);
    ctx.arc(cx, cy, 74, -Math.PI / 2 - 0.52, -Math.PI / 2 + 0.52);
    ctx.closePath(); ctx.fill();

    ctx.save(); ctx.translate(cx, cy);
    const scale = 1 + Math.min(0.22, speedKmh / 350); ctx.scale(scale, scale);
    ctx.fillStyle = '#ffffff'; ctx.strokeStyle = '#ff5a5f'; ctx.lineWidth = 3;
    ctx.beginPath(); ctx.moveTo(0, -17); ctx.lineTo(12, 12); ctx.lineTo(0, 6); ctx.lineTo(-12, 12);
    ctx.closePath(); ctx.fill(); ctx.stroke();
    ctx.restore(); ctx.restore();
  }
}
