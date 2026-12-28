import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { N8AOPass } from 'n8ao';
import type { GraphicsPreset } from '../config';

/**
 * AAA WebGL2 Post-Processing Pipeline:
 * - Multisampled 4x MSAA (2x on Medium) HalfFloat RenderTarget for crisp edges
 * - N8AOPass real-time screen-space ambient occlusion (contact shadows under tires, curbs & bridges)
 * - Selective UnrealBloomPass strictly triggered by headlights, taillights, streetlamps & sun glint
 * - OutputPass for accurate ACESFilmic tone mapping + sRGB conversion
 */
export class PostProcessing {
  private renderer: THREE.WebGLRenderer;
  private scene: THREE.Scene;
  private camera: THREE.PerspectiveCamera;
  private composer: EffectComposer | null = null;
  private renderTarget: THREE.WebGLRenderTarget | null = null;
  private n8aoPass: N8AOPass | null = null;
  private renderPass: RenderPass | null = null;
  private bloomPass: UnrealBloomPass | null = null;
  private outputPass: OutputPass | null = null;
  private activePreset: GraphicsPreset;
  private aoOverride: boolean | null = null;
  private fallbackDirect = false;

  constructor(
    renderer: THREE.WebGLRenderer,
    scene: THREE.Scene,
    camera: THREE.PerspectiveCamera,
    preset: GraphicsPreset,
  ) {
    this.renderer = renderer;
    this.scene = scene;
    this.camera = camera;
    this.activePreset = preset;
    this.buildPipeline();
  }

  public get aoEnabled(): boolean {
    return this.aoOverride ?? this.activePreset.enableAO;
  }

  public get isAOActive(): boolean {
    return Boolean(this.n8aoPass && this.n8aoPass.enabled && !this.fallbackDirect);
  }

  public setAOEnabled(enabled: boolean): void {
    if (this.aoOverride === enabled) return;
    this.aoOverride = enabled;
    this.buildPipeline();
  }

  private buildPipeline(): void {
    this.dispose();
    this.fallbackDirect = false;

    const w = Math.max(2, window.innerWidth);
    const h = Math.max(2, window.innerHeight);
    const dpr = this.renderer.getPixelRatio();
    const samples = this.renderer.capabilities.isWebGL2
      ? this.activePreset.id === 'medium'
        ? 2
        : 4
      : 0;

    try {
      this.renderTarget = new THREE.WebGLRenderTarget(
        Math.floor(w * dpr),
        Math.floor(h * dpr),
        {
          type: THREE.HalfFloatType,
          format: THREE.RGBAFormat,
          samples,
        },
      );

      this.composer = new EffectComposer(this.renderer, this.renderTarget);
      this.composer.setPixelRatio(dpr);
      this.composer.setSize(w, h);

      if (this.aoEnabled) {
        const ao = new N8AOPass(this.scene, this.camera, Math.floor(w * dpr), Math.floor(h * dpr));
        ao.configuration.gammaCorrection = false;
        ao.configuration.aoRadius = 1.8;
        ao.configuration.distanceFalloff = 1.0;
        ao.configuration.intensity = 1.85;
        ao.configuration.denoiseSamples = 8;
        ao.configuration.denoiseRadius = 6;
        ao.configuration.aoSamples = this.activePreset.id === 'ultra' ? 16 : 12;
        ao.configuration.halfRes = this.activePreset.aoHalfRes;
        ao.configuration.depthAwareUpsampling = true;
        ao.configuration.transparencyAware = true;
        ao.configuration.color = new THREE.Color(0x0c1018);
        this.n8aoPass = ao;
        this.composer.addPass(ao);
      } else {
        this.renderPass = new RenderPass(this.scene, this.camera);
        this.composer.addPass(this.renderPass);
      }

      this.bloomPass = new UnrealBloomPass(
        new THREE.Vector2(w, h),
        Math.min(0.2, this.activePreset.bloomStrength),
        0.4,
        1.04,
      );
      this.bloomPass.enabled = this.activePreset.enableBloom;
      this.composer.addPass(this.bloomPass);

      this.outputPass = new OutputPass();
      this.composer.addPass(this.outputPass);
    } catch (err) {
      console.warn('[PostProcessing] Falling back to direct renderer:', err);
      this.dispose();
      this.fallbackDirect = true;
    }
  }

  public applyPreset(preset: GraphicsPreset): void {
    const aoToggled = this.aoOverride === null && preset.enableAO !== this.activePreset.enableAO;
    const samplesChanged = (preset.id === 'medium') !== (this.activePreset.id === 'medium');
    this.activePreset = preset;

    if (aoToggled || samplesChanged || !this.composer) {
      this.buildPipeline();
      return;
    }
    if (this.n8aoPass) {
      this.n8aoPass.configuration.halfRes = preset.aoHalfRes;
      this.n8aoPass.configuration.aoSamples = preset.id === 'ultra' ? 16 : 12;
    }
    if (this.bloomPass) {
      this.bloomPass.enabled = preset.enableBloom;
      this.bloomPass.strength = Math.min(0.24, preset.bloomStrength);
    }
    this.onResize();
  }

  public onResize(): void {
    if (!this.composer) return;
    const w = Math.max(2, window.innerWidth);
    const h = Math.max(2, window.innerHeight);
    const dpr = this.renderer.getPixelRatio();
    this.composer.setPixelRatio(dpr);
    this.composer.setSize(w, h);
    if (this.n8aoPass) this.n8aoPass.setSize(Math.floor(w * dpr), Math.floor(h * dpr));
    if (this.bloomPass) this.bloomPass.setSize(w, h);
  }

  public render(): void {
    if (this.fallbackDirect || !this.composer) {
      this.renderer.render(this.scene, this.camera);
      return;
    }
    try {
      this.composer.render();
    } catch (err) {
      console.warn('[PostProcessing] Runtime error, switching to direct render:', err);
      this.dispose();
      this.fallbackDirect = true;
      this.renderer.render(this.scene, this.camera);
    }
  }

  public dispose(): void {
    this.n8aoPass?.dispose();
    this.bloomPass?.dispose();
    this.outputPass?.dispose();
    this.renderTarget?.dispose();
    this.composer = null;
    this.n8aoPass = null;
    this.renderPass = null;
    this.bloomPass = null;
    this.outputPass = null;
    this.renderTarget = null;
  }
}
