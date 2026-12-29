import * as THREE from 'three';

export interface BuildingLabelEntry {
  x: number;
  y: number;
  z: number;
  name: string;
  category: string;
}

interface LabelRecord {
  sprite: THREE.Sprite;
  texture: THREE.CanvasTexture;
  material: THREE.SpriteMaterial;
  x: number;
  y: number;
  z: number;
  nameKey: string;
}

const FADE_START_M = 125;
const FADE_END_M = 175;
const MIN_SEPARATION_M = 22;
const MAX_LABELS_PER_TILE = 28;
const MAX_OVERPASS_LABELS = 45;

function getCategoryAccent(category: string): { accent: string; badge: string } {
  const c = category.toLowerCase();
  if (c.includes('church') || c.includes('worship') || c.includes('cathedral')) {
    return { accent: '#f6c445', badge: '✦' };
  }
  if (c.includes('station') || c.includes('rail') || c.includes('gară') || c.includes('gara')) {
    return { accent: '#38bdf8', badge: '▣' };
  }
  if (
    c.includes('civic') ||
    c.includes('school') ||
    c.includes('hospital') ||
    c.includes('clinic') ||
    c.includes('college') ||
    c.includes('university') ||
    c.includes('town') ||
    c.includes('police') ||
    c.includes('museum') ||
    c.includes('library') ||
    c.includes('theatre') ||
    c.includes('post')
  ) {
    return { accent: '#60a5fa', badge: '◆' };
  }
  if (
    c.includes('shop') ||
    c.includes('commercial') ||
    c.includes('grocery') ||
    c.includes('supermarket') ||
    c.includes('restaurant') ||
    c.includes('cafe') ||
    c.includes('fast_food') ||
    c.includes('bar') ||
    c.includes('pub') ||
    c.includes('bank') ||
    c.includes('pharmacy') ||
    c.includes('fuel')
  ) {
    return { accent: '#fb923c', badge: '●' };
  }
  return { accent: '#34d399', badge: '▲' };
}

function truncateLabel(text: string, maxLen = 28): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (clean.length <= maxLen) return clean;
  return `${clean.slice(0, maxLen - 1).trimEnd()}…`;
}

function createPlaqueTexture(name: string, category: string): THREE.CanvasTexture {
  const w = 512;
  const h = 128;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;
  const { accent, badge } = getCategoryAccent(category);
  const label = truncateLabel(name, 26);

  ctx.clearRect(0, 0, w, h);

  // Measure text to hug plaque tightly while centered
  ctx.font = '700 32px Inter, "Segoe UI", system-ui, -apple-system, sans-serif';
  const textWidth = ctx.measureText(label).width;
  const padX = 34;
  const iconW = 34;
  const pillW = Math.min(w - 16, Math.max(196, textWidth + padX * 2 + iconW));
  const pillH = 74;
  const px = (w - pillW) * 0.5;
  const py = 18;
  const r = 18;

  // Soft drop shadow
  ctx.save();
  ctx.shadowColor = 'rgba(0, 0, 0, 0.55)';
  ctx.shadowBlur = 14;
  ctx.shadowOffsetY = 5;

  // Dark frosted glass rounded plaque
  const bg = ctx.createLinearGradient(0, py, 0, py + pillH);
  bg.addColorStop(0, 'rgba(15, 23, 36, 0.88)');
  bg.addColorStop(1, 'rgba(9, 14, 24, 0.92)');
  ctx.fillStyle = bg;
  ctx.beginPath();
  ctx.moveTo(px + r, py);
  ctx.lineTo(px + pillW - r, py);
  ctx.quadraticCurveTo(px + pillW, py, px + pillW, py + r);
  ctx.lineTo(px + pillW, py + pillH - r);
  ctx.quadraticCurveTo(px + pillW, py + pillH, px + pillW - r, py + pillH);
  ctx.lineTo(px + r, py + pillH);
  ctx.quadraticCurveTo(px, py + pillH, px, py + pillH - r);
  ctx.lineTo(px, py + r);
  ctx.quadraticCurveTo(px, py, px + r, py);
  ctx.closePath();
  ctx.fill();
  ctx.restore();

  // Subtle rim + left accent bar
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.22)';
  ctx.lineWidth = 2.5;
  ctx.stroke();

  ctx.save();
  ctx.beginPath();
  ctx.moveTo(px + r, py);
  ctx.lineTo(px + pillW - r, py);
  ctx.quadraticCurveTo(px + pillW, py, px + pillW, py + r);
  ctx.lineTo(px + pillW, py + pillH - r);
  ctx.quadraticCurveTo(px + pillW, py + pillH, px + pillW - r, py + pillH);
  ctx.lineTo(px + r, py + pillH);
  ctx.quadraticCurveTo(px, py + pillH, px, py + pillH - r);
  ctx.lineTo(px, py + r);
  ctx.quadraticCurveTo(px, py, px + r, py);
  ctx.closePath();
  ctx.clip();
  ctx.fillStyle = accent;
  ctx.fillRect(px, py, 9, pillH);
  ctx.restore();

  // Bottom pointer tick
  ctx.fillStyle = 'rgba(11, 17, 28, 0.90)';
  ctx.beginPath();
  ctx.moveTo(w * 0.5 - 10, py + pillH);
  ctx.lineTo(w * 0.5 + 10, py + pillH);
  ctx.lineTo(w * 0.5, py + pillH + 14);
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = accent;
  ctx.beginPath();
  ctx.arc(w * 0.5, py + pillH + 18, 4.5, 0, Math.PI * 2);
  ctx.fill();

  // Badge dot & crisp white label
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  const startX = px + 24;
  ctx.fillStyle = accent;
  ctx.font = '700 24px "Segoe UI Symbol", "Segoe UI", system-ui, sans-serif';
  ctx.fillText(badge, startX, py + pillH * 0.5 + 1);

  ctx.fillStyle = '#f8fafc';
  ctx.font = '700 32px Inter, "Segoe UI", system-ui, -apple-system, sans-serif';
  ctx.fillText(label, startX + iconW, py + pillH * 0.5 + 1, pillW - iconW - 44);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  return tex;
}

export class BuildingLabelManager {
  public readonly group = new THREE.Group();
  private tiles = new Map<string, LabelRecord[]>();

  public registerTile(tileKey: string, entries: BuildingLabelEntry[], maxCount = MAX_LABELS_PER_TILE): void {
    this.unregisterTile(tileKey);
    if (entries.length === 0) return;

    const records: LabelRecord[] = [];
    for (const entry of entries) {
      if (records.length >= maxCount) break;
      const cleanName = entry.name.replace(/\s+/g, ' ').trim();
      if (cleanName.length < 2) continue;
      const nameKey = cleanName.toLowerCase();

      // Deduplicate against already registered labels in all tiles
      if (this.isTooClose(entry.x, entry.z, nameKey)) continue;
      if (records.some((r) => Math.hypot(r.x - entry.x, r.z - entry.z) < MIN_SEPARATION_M || r.nameKey === nameKey)) {
        continue;
      }

      const texture = createPlaqueTexture(cleanName, entry.category);
      const material = new THREE.SpriteMaterial({
        map: texture,
        transparent: true,
        depthTest: true,
        depthWrite: false,
        opacity: 0,
        sizeAttenuation: true,
        fog: true,
      });
      const sprite = new THREE.Sprite(material);
      sprite.position.set(entry.x, entry.y, entry.z);
      sprite.scale.set(8.2, 2.05, 1);
      sprite.renderOrder = 25;
      this.group.add(sprite);

      records.push({
        sprite,
        texture,
        material,
        x: entry.x,
        y: entry.y,
        z: entry.z,
        nameKey,
      });
    }

    if (records.length > 0) this.tiles.set(tileKey, records);
  }

  public registerOverpassLabels(entries: BuildingLabelEntry[]): void {
    this.registerTile('overpass_labels', entries, MAX_OVERPASS_LABELS);
  }

  public unregisterTile(tileKey: string): void {
    const records = this.tiles.get(tileKey);
    if (!records) return;
    for (const rec of records) {
      this.group.remove(rec.sprite);
      rec.texture.dispose();
      rec.material.dispose();
    }
    this.tiles.delete(tileKey);
  }

  public update(playerPos: THREE.Vector3): void {
    const px = playerPos.x;
    const pz = playerPos.z;
    for (const records of this.tiles.values()) {
      for (let i = 0; i < records.length; i++) {
        const rec = records[i];
        const dist = Math.hypot(rec.x - px, rec.z - pz);
        if (dist >= FADE_END_M) {
          rec.sprite.visible = false;
          continue;
        }
        rec.sprite.visible = true;
        // Gently scale down very close plaques so approaching a landmark doesn't fill the screen
        const closeFactor = dist < 34 ? Math.max(0.45, dist / 34) : 1.0;
        rec.sprite.scale.set(8.2 * closeFactor, 2.05 * closeFactor, 1);
        if (dist <= FADE_START_M) {
          rec.material.opacity = dist < 6 ? Math.max(0.45, dist / 6) : 0.94;
        } else {
          const t = 1 - (dist - FADE_START_M) / (FADE_END_M - FADE_START_M);
          rec.material.opacity = t * 0.94;
        }
      }
    }
  }

  public shiftOrigin(delta: THREE.Vector3): void {
    for (const records of this.tiles.values()) {
      for (const rec of records) {
        rec.x -= delta.x;
        rec.z -= delta.z;
        rec.sprite.position.x = rec.x;
        rec.sprite.position.z = rec.z;
      }
    }
  }

  public get activeCount(): number {
    let total = 0;
    for (const records of this.tiles.values()) total += records.length;
    return total;
  }

  public clear(): void {
    for (const key of Array.from(this.tiles.keys())) this.unregisterTile(key);
  }

  public dispose(): void {
    this.clear();
  }

  private isTooClose(x: number, z: number, nameKey: string): boolean {
    for (const records of this.tiles.values()) {
      for (let i = 0; i < records.length; i++) {
        const r = records[i];
        const d = Math.hypot(r.x - x, r.z - z);
        if (d < MIN_SEPARATION_M) return true;
        if (r.nameKey === nameKey && d < 85) return true;
      }
    }
    return false;
  }
}
