/**
 * Tiling noise for the clouds, generated once on the GPU at startup (a few ms):
 *
 * - shape  128³ RGBA: R = Perlin-Worley (billowy cloud bodies), GBA = Worley fBm at
 *          rising frequencies (used to carve the bodies).
 * - detail  32³ RGB:  Worley fBm, eroding the edges into wisps and cauliflower tops.
 * - weather 512² RG:  R = Perlin fBm, G = Worley fBm, for where clouds are (coverage).
 *
 * All of it tiles seamlessly, so a few small textures cover an endless sky.
 */
import * as THREE from 'three';

const NOISE_GLSL = /* glsl */ `
uniform float uSize;
uniform float uZ;
vec3 hash33( vec3 p ) {
  p = fract( p * vec3( 0.1031, 0.1030, 0.0973 ) );
  p += dot( p, p.yxz + 33.33 );
  return fract( ( p.xxy + p.yxx ) * p.zyx );
}
float corner( vec3 cell, vec3 o, vec3 w, float freq ) {
  return dot( hash33( mod( cell + o, freq ) ) * 2.0 - 1.0, w - o );
}
// gradient noise that repeats every 'freq' cells
float gradNoise( vec3 x, float freq ) {
  vec3 p = floor( x );
  vec3 w = fract( x );
  vec3 u = w * w * w * ( w * ( w * 6.0 - 15.0 ) + 10.0 );
  float a = corner( p, vec3( 0, 0, 0 ), w, freq );
  float b = corner( p, vec3( 1, 0, 0 ), w, freq );
  float c = corner( p, vec3( 0, 1, 0 ), w, freq );
  float d = corner( p, vec3( 1, 1, 0 ), w, freq );
  float e = corner( p, vec3( 0, 0, 1 ), w, freq );
  float f = corner( p, vec3( 1, 0, 1 ), w, freq );
  float g = corner( p, vec3( 0, 1, 1 ), w, freq );
  float h = corner( p, vec3( 1, 1, 1 ), w, freq );
  return mix( mix( mix( a, b, u.x ), mix( c, d, u.x ), u.y ), mix( mix( e, f, u.x ), mix( g, h, u.x ), u.y ), u.z );
}
float perlinFbm( vec3 p, float freq, int octaves ) {
  float amp = 1.0;
  float n = 0.0;
  for ( int i = 0; i < 8; i ++ ) {
    if ( i >= octaves ) break;
    n += amp * gradNoise( p * freq, freq );
    freq *= 2.0;
    amp *= 0.555;
  }
  return n;
}
// cellular noise, 1 at feature points, repeating every 'freq' cells
float worley( vec3 p, float freq ) {
  vec3 id = floor( p * freq );
  vec3 f = fract( p * freq );
  float best = 1e4;
  for ( int x = -1; x <= 1; x ++ )
  for ( int y = -1; y <= 1; y ++ )
  for ( int z = -1; z <= 1; z ++ ) {
    vec3 o = vec3( float( x ), float( y ), float( z ) );
    vec3 h = hash33( mod( id + o, vec3( freq ) ) ) + o;
    vec3 d = f - h;
    best = min( best, dot( d, d ) );
  }
  return 1.0 - best;
}
float worleyFbm( vec3 p, float freq ) {
  return worley( p, freq ) * 0.625 + worley( p, freq * 2.0 ) * 0.25 + worley( p, freq * 4.0 ) * 0.125;
}
float remap( float x, float a, float b, float c, float d ) {
  return c + ( x - a ) / ( b - a ) * ( d - c );
}
`;

const SHAPE_FRAG = /* glsl */ `
void main() {
  vec3 p = vec3( gl_FragCoord.xy / uSize, uZ );
  float pfbm = mix( 1.0, perlinFbm( p, 4.0, 7 ), 0.5 );
  pfbm = abs( pfbm * 2.0 - 1.0 ); // billowy
  vec4 col;
  col.g = worleyFbm( p, 4.0 );
  col.b = worleyFbm( p, 8.0 );
  col.a = worleyFbm( p, 16.0 );
  col.r = clamp( remap( pfbm, 0.0, 1.0, col.g, 1.0 ), 0.0, 1.0 ); // Perlin-Worley
  gl_FragColor = col;
}`;

const DETAIL_FRAG = /* glsl */ `
void main() {
  vec3 p = vec3( gl_FragCoord.xy / uSize, uZ );
  gl_FragColor = vec4( worleyFbm( p, 2.0 ), worleyFbm( p, 4.0 ), worleyFbm( p, 8.0 ), 1.0 );
}`;

const WEATHER_FRAG = /* glsl */ `
void main() {
  vec3 p = vec3( gl_FragCoord.xy / uSize, 0.37 );
  float perlin = clamp( perlinFbm( p, 4.0, 6 ) * 0.5 + 0.5, 0.0, 1.0 );
  float cells = worleyFbm( p, 6.0 );
  gl_FragColor = vec4( perlin, cells, 0.0, 1.0 );
}`;

const VERT = /* glsl */ `void main() { gl_Position = vec4( position.xy, 0.0, 1.0 ); }`;

function painter(frag: string) {
  const material = new THREE.ShaderMaterial({
    uniforms: { uSize: { value: 1 }, uZ: { value: 0 } },
    vertexShader: VERT,
    fragmentShader: NOISE_GLSL + frag,
    depthTest: false,
    depthWrite: false,
  });
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), material);
  mesh.frustumCulled = false;
  const scene = new THREE.Scene();
  scene.add(mesh);
  const dispose = () => {
    material.dispose();
    mesh.geometry.dispose();
  };
  return { scene, material, dispose };
}

const camera = new THREE.Camera();

function render3D(renderer: THREE.WebGLRenderer, size: number, frag: string): THREE.Data3DTexture {
  const rt = new THREE.WebGL3DRenderTarget(size, size, size, {
    format: THREE.RGBAFormat,
    type: THREE.UnsignedByteType,
    minFilter: THREE.LinearFilter,
    magFilter: THREE.LinearFilter,
    depthBuffer: false,
  });
  const tex = rt.texture;
  tex.wrapS = tex.wrapT = tex.wrapR = THREE.RepeatWrapping;
  const p = painter(frag);
  p.material.uniforms.uSize.value = size;
  const prev = renderer.getRenderTarget();
  for (let z = 0; z < size; z++) {
    p.material.uniforms.uZ.value = (z + 0.5) / size;
    renderer.setRenderTarget(rt, z);
    renderer.render(p.scene, camera);
  }
  renderer.setRenderTarget(prev);
  p.dispose();
  return tex;
}

export interface CloudNoise {
  shape: THREE.Data3DTexture;
  detail: THREE.Data3DTexture;
  weather: THREE.Texture;
  /** Sky-cover thresholds: `lowThreshold(c)` is the weather value above which a fraction `c` of the sky is covered. */
  lowThreshold: (cover: number) => number;
  highThreshold: (cover: number) => number;
  /** The same coverage signal the shaders read (`weatherAt`), on the CPU. */
  weatherAt: (x: number, z: number) => number;
}

export function makeCloudNoise(renderer: THREE.WebGLRenderer): CloudNoise {
  const shape = render3D(renderer, 128, SHAPE_FRAG);
  const detail = render3D(renderer, 32, DETAIL_FRAG);

  const size = 512;
  const rt = new THREE.WebGLRenderTarget(size, size, {
    format: THREE.RGBAFormat,
    type: THREE.UnsignedByteType,
    minFilter: THREE.LinearFilter,
    magFilter: THREE.LinearFilter,
    wrapS: THREE.RepeatWrapping,
    wrapT: THREE.RepeatWrapping,
    depthBuffer: false,
  });
  const p = painter(WEATHER_FRAG);
  p.material.uniforms.uSize.value = size;
  const prev = renderer.getRenderTarget();
  renderer.setRenderTarget(rt);
  renderer.render(p.scene, camera);

  // Read it back once to learn the distribution of the coverage signal, so a weather
  // report of "40% cloud" really covers 40% of the sky.
  const px = new Uint8Array(size * size * 4);
  renderer.readRenderTargetPixels(rt, 0, 0, size, size, px);
  renderer.setRenderTarget(prev);
  p.dispose();

  const quantiles = (wa: number, wb: number) => {
    let s = 12345;
    const rnd = () => ((s = (s * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
    const n = 20000;
    const v = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const a = Math.floor(rnd() * size * size) * 4;
      const b = Math.floor(rnd() * size * size) * 4 + 1;
      v[i] = (wa * px[a] + wb * px[b]) / 255;
    }
    v.sort();
    return (cover: number) => {
      const c = Math.min(1, Math.max(0, cover));
      if (c >= 0.999) return -1; // everything
      if (c <= 0.001) return 2; // nothing
      return v[Math.min(n - 1, Math.floor((1 - c) * n))];
    };
  };

  // bilinear, repeating lookup matching texture() on the GPU
  const tex = (u: number, v: number, ch: number) => {
    const fx = (u - Math.floor(u)) * size - 0.5;
    const fy = (v - Math.floor(v)) * size - 0.5;
    const x0 = Math.floor(fx);
    const y0 = Math.floor(fy);
    const tx = fx - x0;
    const ty = fy - y0;
    const at = (x: number, y: number) => px[((((y % size) + size) % size) * size + (((x % size) + size) % size)) * 4 + ch] / 255;
    return (at(x0, y0) * (1 - tx) + at(x0 + 1, y0) * tx) * (1 - ty) + (at(x0, y0 + 1) * (1 - tx) + at(x0 + 1, y0 + 1) * tx) * ty;
  };

  return {
    shape,
    detail,
    weather: rt.texture,
    // must match weatherAt() in clouds.ts: warped, each scale turned to its own angle
    weatherAt: (x, z) => {
      const wx = (tex(x / 61000 + 0.13, z / 61000 + 0.58, 0) - 0.5) * 9000;
      const wz = (tex(x / 61000 + 0.13, z / 61000 + 0.58, 1) - 0.5) * 9000;
      const qx = x + wx;
      const qz = z + wz;
      // GLSL mat2(a, b, c, d) * v = (a·x + c·y, b·x + d·y)
      const ax = 0.8253 * qx - 0.5646 * qz;
      const az = 0.5646 * qx + 0.8253 * qz;
      const bx = -0.3299 * qx - 0.944 * qz;
      const bz = 0.944 * qx - 0.3299 * qz;
      return tex(ax / 12700, az / 12700, 0) * 0.65 + tex(bx / 3900 + 0.37, bz / 3900 + 0.71, 1) * 0.35;
    },
    lowThreshold: quantiles(0.65, 0.35),
    highThreshold: quantiles(0.6, 0.4),
  };
}
