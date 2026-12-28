import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';

export type AssetKind = 'lamp' | 'bench' | 'parkedCar' | 'tree';

export interface InstancePlacement {
  x: number;
  y: number;
  z: number;
  yaw: number;
  scale: number;
  tint?: number;
}

interface NormalizedPart {
  geometry: THREE.BufferGeometry;
  material: THREE.Material;
  localMatrix: THREE.Matrix4;
}

interface NormalizedAsset {
  parts: NormalizedPart[];
}

const BASE = import.meta.env.BASE_URL;
const ASSET_SPECS: Record<AssetKind, { url: string; targetHeight: number }> = {
  lamp: { url: `${BASE}assets/models/poste_luz.glb`, targetHeight: 6.2 },
  bench: { url: `${BASE}assets/models/banco_praca.glb`, targetHeight: 0.85 },
  parkedCar: { url: `${BASE}assets/models/carro.glb`, targetHeight: 1.48 },
  tree: { url: `${BASE}assets/models/arvores_mata.glb`, targetHeight: 7.4 },
};

/**
 * Manages verified CC0 .glb models stored locally in public/assets/models/.
 * Normalizes pivots (min.y = 0) and uniform real-world meter heights, then
 * builds GPU-instanced THREE.InstancedMesh batches per chunk (< 250 draw calls).
 */
export class AssetLibrary {
  private loader = new GLTFLoader();
  private cache = new Map<AssetKind, NormalizedAsset | null>();
  private loadingPromise: Promise<void> | null = null;
  private ready = false;

  public get isReady(): boolean {
    return this.ready;
  }

  public preloadAll(): Promise<void> {
    if (this.loadingPromise) return this.loadingPromise;
    const entries = Object.entries(ASSET_SPECS) as Array<[AssetKind, { url: string; targetHeight: number }]>;
    this.loadingPromise = Promise.all(
      entries.map(([kind, spec]) => this.loadAndNormalize(kind, spec.url, spec.targetHeight)),
    ).then(() => {
      this.ready = true;
    });
    return this.loadingPromise;
  }

  private async loadAndNormalize(kind: AssetKind, url: string, targetHeight: number): Promise<void> {
    try {
      const gltf = await this.loader.loadAsync(url);
      const root = gltf.scene;
      root.updateMatrixWorld(true);

      const box = new THREE.Box3().setFromObject(root);
      const size = new THREE.Vector3();
      const center = new THREE.Vector3();
      box.getSize(size);
      box.getCenter(center);

      const maxDim = Math.max(0.01, size.y);
      const scale = targetHeight / maxDim;

      const normRoot = new THREE.Matrix4()
        .makeScale(scale, scale, scale)
        .multiply(new THREE.Matrix4().makeTranslation(-center.x, -box.min.y, -center.z));

      const parts: NormalizedPart[] = [];
      root.traverse((obj) => {
        const mesh = obj as THREE.Mesh;
        if (!mesh.isMesh || !mesh.geometry) return;
        const g = mesh.geometry.clone();
        const localMatrix = new THREE.Matrix4().multiplyMatrices(normRoot, mesh.matrixWorld);
        const srcMat = Array.isArray(mesh.material) ? mesh.material[0] : mesh.material;
        const mat = srcMat ? srcMat.clone() : new THREE.MeshStandardMaterial({ color: 0x9aa2aa, roughness: 0.7 });
        parts.push({ geometry: g, material: mat, localMatrix });
      });

      this.cache.set(kind, parts.length > 0 ? { parts } : null);
    } catch {
      this.cache.set(kind, null);
    }
  }

  public hasAsset(kind: AssetKind): boolean {
    return Boolean(this.cache.get(kind));
  }

  public buildInstancedBatch(
    kind: AssetKind,
    placements: InstancePlacement[],
    castShadow = false,
  ): THREE.InstancedMesh[] {
    const asset = this.cache.get(kind);
    if (!asset || placements.length === 0) return [];

    const out: THREE.InstancedMesh[] = [];
    const dummy = new THREE.Matrix4();
    const rot = new THREE.Matrix4();
    const scl = new THREE.Matrix4();
    const pos = new THREE.Matrix4();
    const finalM = new THREE.Matrix4();
    const color = new THREE.Color();

    for (const part of asset.parts) {
      const im = new THREE.InstancedMesh(part.geometry, part.material, placements.length);
      im.castShadow = castShadow;
      im.receiveShadow = true;
      im.frustumCulled = true;

      let hasTint = false;
      for (let i = 0; i < placements.length; i++) {
        const p = placements[i];
        pos.makeTranslation(p.x, p.y, p.z);
        rot.makeRotationY(p.yaw);
        scl.makeScale(p.scale, p.scale, p.scale);
        dummy.multiplyMatrices(pos, rot).multiply(scl);
        finalM.multiplyMatrices(dummy, part.localMatrix);
        im.setMatrixAt(i, finalM);
        if (p.tint !== undefined) {
          color.setHex(p.tint);
          im.setColorAt(i, color);
          hasTint = true;
        }
      }
      im.instanceMatrix.needsUpdate = true;
      if (hasTint && im.instanceColor) im.instanceColor.needsUpdate = true;
      im.computeBoundingSphere();
      out.push(im);
    }
    return out;
  }

  /**
   * Builds a single cloned Mesh group for dynamic ambient traffic vehicles.
   */
  public cloneSingle(kind: AssetKind, tintHex?: number): THREE.Group | null {
    const asset = this.cache.get(kind);
    if (!asset) return null;
    const g = new THREE.Group();
    for (const part of asset.parts) {
      const mat = part.material.clone() as THREE.MeshStandardMaterial;
      if (tintHex !== undefined && mat.color) mat.color.setHex(tintHex);
      const m = new THREE.Mesh(part.geometry, mat);
      m.applyMatrix4(part.localMatrix);
      m.castShadow = false;
      m.receiveShadow = true;
      g.add(m);
    }
    return g;
  }

  public dispose(): void {
    for (const asset of this.cache.values()) {
      if (!asset) continue;
      for (const part of asset.parts) {
        part.geometry.dispose();
        part.material.dispose();
      }
    }
    this.cache.clear();
  }
}
