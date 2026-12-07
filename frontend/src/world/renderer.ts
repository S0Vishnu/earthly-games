/**
 * Renderer + film pipeline: HDR scene → ambient occlusion → exposure (eye
 * adaptation) → bloom → AgX tone mapping → SMAA → vignette + a little grain.
 * Quality adapts to keep the frame rate up next to the model on a 4 GB GPU.
 */
import * as THREE from 'three';
import {
  BlendFunction,
  BloomEffect,
  Effect,
  EffectComposer,
  EffectPass,
  NoiseEffect,
  RenderPass,
  SMAAEffect,
  ToneMappingEffect,
  ToneMappingMode,
  VignetteEffect,
} from 'postprocessing';
import { N8AOPostPass } from 'n8ao';

export type Quality = 'high' | 'balanced' | 'low';

const PRESETS: Record<Quality, { scale: number; shadow: number; ao: boolean; aoHalf: boolean }> = {
  high: { scale: 1.25, shadow: 4096, ao: true, aoHalf: false },
  balanced: { scale: 1.0, shadow: 2048, ao: true, aoHalf: true },
  low: { scale: 0.75, shadow: 1024, ao: false, aoHalf: true },
};

/**
 * Exposure on top of the sky's pre-exposure, and night vision: in very dim light the rods
 * take over from the cones, colours fade and shift toward blue-green (the Purkinje shift).
 */
class ExposureEffect extends Effect {
  constructor() {
    super(
      'ExposureEffect',
      /* glsl */ `uniform float exposure;
      uniform float night;
      void mainImage(const in vec4 inputColor, const in vec2 uv, out vec4 outputColor) {
        vec3 c = inputColor.rgb * exposure;
        if (night > 0.0) {
          // rod (scotopic) response peaks near 507 nm: blues and greens count, reds hardly at all
          float rod = dot(c, vec3(0.06, 0.58, 0.42));
          c = mix(c, rod * vec3(0.78, 0.9, 1.08), night * 0.7);
        }
        outputColor = vec4(c, inputColor.a);
      }`,
      { uniforms: new Map([['exposure', new THREE.Uniform(1)], ['night', new THREE.Uniform(0)]]) },
    );
  }
  set value(v: number) {
    this.uniforms.get('exposure')!.value = v;
  }
  set night(v: number) {
    this.uniforms.get('night')!.value = v;
  }
}

/** Glare (bloom), in terms of the exposed image: only what looks really bright glows, softly. */
const GLARE = { threshold: 4.5, smoothing: 4, intensity: 0.5 };

export class Renderer {
  readonly renderer: THREE.WebGLRenderer;
  readonly composer: EffectComposer;
  private ao: any;
  private exposureFx = new ExposureEffect();
  private exposure = 1;
  private bloom!: BloomEffect;
  private tone!: ToneMappingEffect;
  private mainPass!: EffectPass;
  quality: Quality;
  private scale: number;
  private fpsAcc = 0;
  private fpsFrames = 0;
  private slowFor = 0;
  private fastFor = 0;
  onShadowSize: ((size: number) => void) | null = null;

  constructor(
    container: HTMLElement,
    private scene: THREE.Scene,
    private camera: THREE.PerspectiveCamera,
    opts: { quality: Quality; preserve?: boolean; adaptive?: boolean },
  ) {
    this.quality = opts.quality;
    this.scale = PRESETS[this.quality].scale;
    this.adaptive = opts.adaptive ?? true;
    this.renderer = new THREE.WebGLRenderer({
      antialias: false,
      stencil: false,
      depth: true,
      powerPreference: 'high-performance',
      preserveDrawingBuffer: opts.preserve ?? false,
    });
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.NoToneMapping;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    container.appendChild(this.renderer.domElement);

    this.composer = new EffectComposer(this.renderer, { frameBufferType: THREE.HalfFloatType, multisampling: 0 });
    this.composer.addPass(new RenderPass(scene, camera));

    this.ao = new N8AOPostPass(scene, camera, 512, 512);
    this.ao.configuration.aoRadius = 1.4;
    this.ao.configuration.distanceFalloff = 0.8;
    this.ao.configuration.intensity = 2.6;
    this.ao.configuration.gammaCorrection = false;
    this.ao.configuration.halfRes = PRESETS[this.quality].aoHalf;
    this.ao.setQualityMode('Medium');
    this.ao.enabled = PRESETS[this.quality].ao;
    this.composer.addPass(this.ao);

    const bloom = new BloomEffect({
      mipmapBlur: true,
      luminanceThreshold: GLARE.threshold,
      luminanceSmoothing: GLARE.smoothing,
      intensity: GLARE.intensity,
      radius: 0.6,
    });
    this.bloom = bloom;
    // AgX rolls bright skies off smoothly (NEUTRAL clipped the low sun's glow into a hard-edged blob)
    const tone = new ToneMappingEffect({ mode: ToneMappingMode.AGX });
    this.tone = tone;
    this.mainPass = new EffectPass(camera, this.exposureFx, bloom, tone);
    this.composer.addPass(this.mainPass);

    const vignette = new VignetteEffect({ darkness: 0.42, offset: 0.28 });
    const noise = new NoiseEffect({ premultiply: true, blendFunction: BlendFunction.SCREEN });
    noise.blendMode.opacity.value = 0.035;
    this.composer.addPass(new EffectPass(camera, new SMAAEffect(), vignette, noise));

    this.resize();
    window.addEventListener('resize', () => this.resize());
  }

  private adaptive: boolean;

  get canvas() {
    return this.renderer.domElement;
  }

  /** Put the aerial perspective (the air between the eye and the scene) first in the film pipeline. */
  setAerial(effect: Effect) {
    const i = this.composer.passes.indexOf(this.mainPass);
    this.composer.removePass(this.mainPass);
    this.mainPass.dispose();
    this.mainPass = new EffectPass(this.camera, effect, this.exposureFx, this.bloom, this.tone);
    this.composer.addPass(this.mainPass, i);
  }

  /** 0 daylight .. 1 fully dark-adapted. */
  setNightVision(v: number) {
    this.exposureFx.night = v;
  }

  setExposure(target: number, dt: number) {
    // eyes adjust over a few seconds
    this.exposure += (target - this.exposure) * (1 - Math.exp(-dt * 0.8));
    this.applyExposure();
  }

  snapExposure(v: number) {
    this.exposure = v;
    this.applyExposure();
  }

  /**
   * Bloom reads the scene before exposure, but glare belongs to the image the eye
   * actually sees. Scaling its threshold and strength by the exposure makes it bloom
   * the exposed picture: a midday sun gets a tight glow instead of its bright haze
   * blooming into a huge white blob, and night lights still glow.
   */
  private applyExposure() {
    const ex = Math.max(this.exposure, 1e-3);
    this.exposureFx.value = ex;
    this.bloom.luminanceMaterial.threshold = GLARE.threshold / ex;
    this.bloom.luminanceMaterial.smoothing = GLARE.smoothing / ex;
    this.bloom.intensity = GLARE.intensity * ex;
  }

  setQuality(q: Quality) {
    this.quality = q;
    this.scale = PRESETS[q].scale;
    this.ao.enabled = PRESETS[q].ao;
    this.ao.configuration.halfRes = PRESETS[q].aoHalf;
    this.onShadowSize?.(PRESETS[q].shadow);
    this.resize();
  }

  get shadowSize() {
    return PRESETS[this.quality].shadow;
  }

  resize() {
    const el = this.renderer.domElement.parentElement!;
    const w = el.clientWidth || window.innerWidth;
    const h = el.clientHeight || window.innerHeight;
    const ratio = Math.min(window.devicePixelRatio || 1, 2) * this.scale;
    this.renderer.setPixelRatio(ratio);
    this.renderer.setSize(w, h, false);
    this.renderer.domElement.style.width = '100%';
    this.renderer.domElement.style.height = '100%';
    this.composer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  render(dt: number) {
    this.composer.render(dt);
    if (!this.adaptive) return;
    // adapt resolution to keep ~45+ fps
    this.fpsAcc += dt;
    this.fpsFrames++;
    if (this.fpsAcc >= 1) {
      const fps = this.fpsFrames / this.fpsAcc;
      this.fpsAcc = 0;
      this.fpsFrames = 0;
      if (fps < 40) this.slowFor++;
      else this.slowFor = 0;
      if (fps > 58) this.fastFor++;
      else this.fastFor = 0;
      const max = PRESETS[this.quality].scale;
      if (this.slowFor >= 3 && this.scale > 0.55) {
        this.scale = Math.max(0.55, this.scale - 0.1);
        this.slowFor = 0;
        this.resize();
      } else if (this.fastFor >= 6 && this.scale < max) {
        this.scale = Math.min(max, this.scale + 0.1);
        this.fastFor = 0;
        this.resize();
      }
    }
  }
}
