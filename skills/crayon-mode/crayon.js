// crayon.js: "a five-year-old drew it in crayon" look for three.js games (r155 or newer).
// Part of the crayon-mode skill: https://github.com/Jasbenben/crayon-mode
//
//   import { CrayonMode, CRAYONS as C } from './crayon.js';
//   const crayon = new CrayonMode(renderer, scene, camera, { colorFor });
//   crayon.enable();
//   crayon.bindKey('KeyK');           // K toggles crayon on and off
//   // in the game loop, instead of renderer.render(scene, camera):
//   crayon.render(scene, camera);
//   // effects:
//   crayon.burst(position);           // a kid-drawn spiky explosion
//
// How it works:
//   1. Every mesh gets a crayon material (a patched MeshLambertMaterial) that writes, into two
//      render targets at once: its flat colour + how lit it is, and its normal + an object id.
//   2. One full-screen pass draws the page: off-white paper grain, wax-crayon strokes (diagonal
//      scribbles with noise, a different angle per object, uneven pressure, paper showing through),
//      every colour snapped to a 16-crayon box, hatching where it is in shadow, a scribbled blue sky,
//      wobbly dark outlines from depth, normal and object-id edges, and a smiling sun.
//   3. The fill is sampled a few pixels off from the outline, so colour goes over the lines.
//   4. The wobble, the fill offset and the strokes re-roll 12 times a second, like a flipbook.
// No image files: everything is generated in the shaders. Everything is restored by crayon.disable().

import * as THREE from 'three';

// The 16-crayon box (sRGB). Outlines use the dark ones; white is barely-there wax on paper.
export const CRAYONS = {
  red: 0xe63b2e,
  orange: 0xf7882f,
  yellow: 0xfcd535,
  green: 0x3aa64c,
  darkGreen: 0x1e6a3c,
  skyBlue: 0x58b9ec,
  blue: 0x2f62d3,
  indigo: 0x2c2a6b,
  violet: 0x8c55c6,
  pink: 0xf37fb0,
  peach: 0xf8c79c,
  tan: 0xd9a467,
  brown: 0x8b5433,
  darkBrown: 0x4b2d1f,
  grey: 0x9c9aa3,
  white: 0xfbf8f2,
};
const BOX = Object.values(CRAYONS);
// outline crayon for each fill crayon (same order as BOX): warm things get dark brown, greens dark green, the rest indigo
const OUTLINE_FOR = ['darkBrown', 'darkBrown', 'darkBrown', 'darkGreen', 'darkGreen', 'indigo', 'indigo', 'indigo', 'indigo', 'darkBrown', 'darkBrown', 'darkBrown', 'darkBrown', 'darkBrown', 'indigo', 'indigo'].map((k) => CRAYONS[k]);
const FALLBACK = [CRAYONS.red, CRAYONS.blue, CRAYONS.green, CRAYONS.yellow, CRAYONS.violet, CRAYONS.orange, CRAYONS.pink, CRAYONS.skyBlue];

const DEFAULTS = {
  colorFor: null, // (mesh, originalMaterial) => hex | null. Kid logic: grass green, sky blue, sun yellow
  skip: null, // (object) => true to leave an object alone
  strokeSize: 1, // crayon stroke spacing multiplier (1 = 9 px at 1080p)
  lineWidth: 1, // outline width multiplier (1 = about 3-4 px at 1080p)
  wobble: 1, // outline wobble amount
  spill: 1, // how far colour goes outside the lines
  hatch: 1, // shadow hatching strength
  boilFps: 12, // how often lines and strokes are redrawn
  sky: true, // scribbled blue sky where nothing is drawn
  sun: true, // a crayon sun in the top corner of the sky
  sunFace: true, // ...with a smiley face
  sunCorner: 'right', // 'right' | 'left'
  shadows: true, // turn on cast shadows from the main sun light so they can be hatched
  shadowExtent: 26,
  quality: 'auto', // 'auto' lowers the internal resolution if the frame rate drops; or 'high' | 'medium' | 'low'
  worldScale: 1,
  clock: null, // optional () => seconds; use a fixed clock for replays or video capture (default: performance.now)
};

// ---------------------------------------------------------------------------
// Material patch: write albedo + light, and normal + id (MRT)
// ---------------------------------------------------------------------------

const FRAG_HEAD = /* glsl */ `
layout( location = 1 ) out highp vec4 gCrayonInfo;
uniform float uCrayonId;
uniform float uCrayonUnlit;
uniform float uCrayonDirMax;
float crDirect = 0.0;
`;

const FRAG_OUT = /* glsl */ `
{
  float crLight = uCrayonUnlit > 0.5 ? 1.0 : clamp( crDirect / max( 1e-4, uCrayonDirMax ), 0.0, 1.0 );
  gl_FragColor = vec4( diffuseColor.rgb, crLight );
  gCrayonInfo = vec4( normalize( normal ) * 0.5 + 0.5, uCrayonId );
}
`;

function patchedLambertPars() {
  const src = THREE.ShaderChunk.lights_lambert_pars_fragment;
  const anchor = 'vec3 irradiance = dotNL * directLight.color;';
  if (!src.includes(anchor)) return null;
  return src.replace(anchor, anchor + '\n\tcrDirect += dotNL * dot( directLight.color, vec3( 0.2126, 0.7152, 0.0722 ) );');
}

// ---------------------------------------------------------------------------
// The page: one full-screen pass
// ---------------------------------------------------------------------------

const POST_VERT = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4( position.xy, 0.0, 1.0 );
}
`;

const POST_FRAG = /* glsl */ `
precision highp float;
uniform sampler2D tColor;
uniform sampler2D tInfo;
uniform sampler2D tDepth;
uniform vec2 uRes;
uniform float uScale;
uniform float uTick;
uniform float uNear;
uniform float uFar;
uniform float uOrtho;
uniform vec3 uPal[ 16 ];
uniform vec3 uLinePal[ 16 ];
uniform vec3 uPaper;
uniform vec3 uSkyBlue;
uniform float uStroke;
uniform float uLine;
uniform float uWobble;
uniform float uSpill;
uniform float uHatch;
uniform float uSky;
uniform float uSun;
uniform float uSunFace;
uniform float uSunWink;
uniform vec2 uSunPos;
uniform float uSunR;
varying vec2 vUv;

float h11( float p ) { p = fract( p * 0.1031 ); p *= p + 33.33; p *= p + p; return fract( p ); }
float h12( vec2 p ) { vec3 p3 = fract( vec3( p.xyx ) * 0.1031 ); p3 += dot( p3, p3.yzx + 33.33 ); return fract( ( p3.x + p3.y ) * p3.z ); }
float vn( vec2 p ) {
  vec2 i = floor( p ); vec2 f = fract( p ); f = f * f * ( 3.0 - 2.0 * f );
  return mix( mix( h12( i ), h12( i + vec2( 1.0, 0.0 ) ), f.x ), mix( h12( i + vec2( 0.0, 1.0 ) ), h12( i + vec2( 1.0, 1.0 ) ), f.x ), f.y );
}
float linDepth( float d ) {
  if ( uOrtho > 0.5 ) return uNear + d * ( uFar - uNear );
  float z = d * 2.0 - 1.0;
  return 2.0 * uNear * uFar / ( uFar + uNear - z * ( uFar - uNear ) );
}
bool isSky( float d ) { return d > 0.99999; }
vec3 toSRGB( vec3 c ) { return pow( max( c, vec3( 0.0 ) ), vec3( 1.0 / 2.2 ) ); }
int nearestCrayon( vec3 c ) {
  int best = 0; float bd = 1e9;
  for ( int i = 0; i < 16; i ++ ) {
    vec3 d = c - uPal[ i ];
    float rm = ( c.r + uPal[ i ].r ) * 0.5;
    float dist = ( 2.0 + rm ) * d.r * d.r + 4.0 * d.g * d.g + ( 3.0 - rm ) * d.b * d.b;
    if ( dist < bd ) { bd = dist; best = i; }
  }
  return best;
}
// Wax strokes along a direction. Returns coverage 0..1 (before paper tooth).
float strokes( vec2 px, float ang, float spacing, float seed ) {
  float c = cos( ang ); float s = sin( ang );
  vec2 r = vec2( c * px.x + s * px.y, - s * px.x + c * px.y );
  float row = r.y / spacing;
  float k0 = floor( row );
  row += ( vn( vec2( r.x / spacing * 0.22, k0 * 1.37 + seed ) ) - 0.5 ) * 0.9;
  float k = floor( row );
  float f = fract( row );
  float press = 0.35 + 0.65 * vn( vec2( r.x / spacing * 0.09 + k * 3.7, k * 1.31 + seed * 2.1 ) );
  float w = mix( 0.45, 0.98, press );
  float band = 1.0 - smoothstep( w - 0.35, w, abs( f - 0.5 ) * 2.0 );
  return band * ( 0.45 + 0.55 * press );
}
// paper tooth: wax skips the valleys
float tooth( vec2 px ) { return vn( px * 0.6 ) * 0.65 + h12( floor( px * 1.3 ) ) * 0.35; }
float wax( float cov, float t ) { return clamp( cov * 1.35 - ( 1.0 - t ) * 0.6, 0.0, 1.0 ); }

void main() {
  vec2 px = gl_FragCoord.xy / uScale;          // "paper pixels": 1080 tall whatever the real size
  float tk = uTick;
  vec2 boil = vec2( h11( tk * 1.7 ), h11( tk * 2.9 + 4.0 ) ) - 0.5;
  vec2 pxb = px + boil * 3.0;                    // strokes shift a little each step
  vec2 texel = 1.0 / uRes;

  // ---- fill: sampled off the outline so colour goes over the lines
  vec2 spill = ( vec2( vn( px * 0.004 + tk * 0.31 ), vn( px * 0.004 + 9.1 + tk * 0.27 ) ) - 0.5 ) * 2.0;
  spill = ( spill * 7.0 + boil * 3.0 + vec2( 4.5, -3.5 ) ) * uSpill;
  vec2 fuv = vUv + spill * uScale * texel;
  vec4 fc = texture( tColor, fuv );
  vec4 fi = texture( tInfo, fuv );
  float fd = texture( tDepth, fuv ).r;

  float t = tooth( px );
  float grain = vn( px * 0.09 ) * 0.6 + vn( px * 0.5 ) * 0.4;
  vec3 col = uPaper * ( 0.955 + 0.06 * grain );

  float spacing = 9.0 * uStroke;
  if ( isSky( fd ) ) {
    if ( uSky > 0.5 ) {
      float edge = 0.48 + ( vn( vec2( px.x * 0.006, 3.0 ) ) - 0.5 ) * 0.16;
      float skyMask = smoothstep( edge, edge + 0.32, vUv.y );
      float s1 = strokes( pxb, 0.16, spacing * 1.15, 11.0 );
      float s2 = strokes( pxb, -0.12, spacing * 1.6, 23.0 ) * 0.7;
      float cov = wax( max( s1, s2 ) * skyMask * ( 0.75 + 0.35 * vn( px * 0.01 ) ), t );
      col = mix( col, uSkyBlue, cov );
    }
  } else {
    int ci = nearestCrayon( toSRGB( fc.rgb ) );
    vec3 crayon = uPal[ ci ];
    vec3 dark = uLinePal[ ci ];
    float id = fi.a;
    float ang = ( 0.42 + 0.62 * h11( id * 97.0 + 1.0 ) ) * ( h11( id * 53.0 + 7.0 ) > 0.5 ? 1.0 : -1.0 );
    float seed = id * 41.0;
    float s1 = strokes( pxb, ang, spacing, seed );
    float s2 = strokes( pxb, ang + 0.33, spacing * 1.35, seed + 5.0 ) * 0.85;
    float patchy = 0.72 + 0.4 * vn( px * 0.012 + id * 31.0 );
    float isWhite = step( 15.5, float( ci ) );
    float cov = wax( max( s1, s2 ) * patchy * ( 1.0 - 0.6 * isWhite ), t );
    col = mix( col, crayon * ( 0.93 + 0.12 * vn( px * 0.2 ) ), cov );
    // shadows become hatching in the object's dark crayon
    float light = fc.a;
    float h1 = strokes( pxb, ang + 1.45, spacing * 0.8, seed + 13.0 ) * smoothstep( 0.62, 0.3, light );
    float h2 = strokes( pxb, ang - 0.75, spacing * 0.8, seed + 29.0 ) * smoothstep( 0.3, 0.08, light );
    float hc = wax( max( h1, h2 ) * uHatch, t ) * 0.8;
    col = mix( col, mix( crayon, dark, 0.8 ), hc );
  }

  // ---- the sun, top corner, only on sky
  float here = texture( tDepth, vUv ).r;
  if ( uSun > 0.5 && isSky( here ) ) {
    vec2 sp = ( gl_FragCoord.xy - uSunPos ) / uSunR;
    float d = length( sp );
    if ( d < 2.3 ) {
      float a = atan( sp.y, sp.x );
      float rim = ( vn( vec2( a * 2.0 + tk * 0.7, tk ) ) - 0.5 ) * 0.1;
      vec3 yel = uPal[ 2 ];
      vec3 ora = uPal[ 1 ];
      vec3 ink = uPal[ 13 ];
      // body
      float disc = 1.0 - smoothstep( 0.95 + rim, 1.0 + rim, d );
      float sc = max( strokes( pxb, 0.85, spacing * 0.9, 3.0 ), strokes( pxb, -0.6, spacing * 1.2, 4.0 ) * 0.9 );
      col = mix( col, yel, wax( sc * disc * 1.15, t ) );
      // wiggly rays, re-rolled every step
      float N = 11.0;
      float seg = 6.2831853 / N;
      float k = floor( a / seg + 0.5 );
      float ac = k * seg + ( h11( k * 3.3 + tk ) - 0.5 ) * 0.14;
      float da = atan( sin( a - ac ), cos( a - ac ) );
      float lat = abs( d * sin( da ) + sin( d * 10.0 + tk * 1.9 + k ) * 0.05 );
      float len = 1.7 + 0.25 * h11( k * 7.1 + tk * 1.3 );
      float ray = ( 1.0 - smoothstep( 0.05, 0.1, lat ) ) * step( 1.22, d ) * ( 1.0 - smoothstep( len - 0.05, len, d ) );
      float ring = 1.0 - smoothstep( 0.04, 0.085, abs( d - 1.0 - rim ) );
      col = mix( col, ora, wax( max( ray, ring ) * 1.3, t ) );
      if ( uSunFace > 0.5 ) {
        vec2 le = sp - vec2( -0.36, 0.22 );
        vec2 re = sp - vec2( 0.36, 0.22 );
        float eyeL = 1.0 - smoothstep( 0.09, 0.13, length( le * vec2( 1.0, 0.8 ) ) );
        float eyeR;
        if ( uSunWink > 0.5 ) {
          // a closed, happy eye: a little arch
          float ar = abs( length( re - vec2( 0.0, -0.12 ) ) - 0.14 );
          eyeR = ( 1.0 - smoothstep( 0.03, 0.06, ar ) ) * step( -0.07, re.y );
        } else {
          eyeR = 1.0 - smoothstep( 0.09, 0.13, length( re * vec2( 1.0, 0.8 ) ) );
        }
        vec2 m = sp - vec2( 0.0, 0.12 );
        float smile = ( 1.0 - smoothstep( 0.035, 0.07, abs( length( m ) - 0.55 ) ) ) * step( m.y, -0.24 );
        float cheeks = ( 1.0 - smoothstep( 0.12, 0.16, length( sp - vec2( -0.6, -0.12 ) ) ) ) + ( 1.0 - smoothstep( 0.12, 0.16, length( sp - vec2( 0.6, -0.12 ) ) ) );
        col = mix( col, uPal[ 9 ] * 0.4 + uPal[ 10 ] * 0.6, wax( cheeks * 0.9, t ) );
        col = mix( col, ink, wax( max( max( eyeL, eyeR ), smile ) * 1.3, t ) );
      }
    }
  }

  // ---- outlines: wobbly, uneven, from depth + normal + id edges, never black
  vec2 wob = ( vec2( vn( px * 0.011 + tk * 3.17 ), vn( px * 0.011 + 17.3 + tk * 2.71 ) ) - 0.5 ) * 2.0 * 4.5 * uWobble;
  vec2 euv = vUv + wob * uScale * texel;
  float press = vn( px * 0.006 + tk * 0.53 );
  float lw = uLine * ( 2.0 + 2.4 * press ) * uScale;
  float dC0 = texture( tDepth, euv ).r;
  float dC = linDepth( dC0 );
  bool sc = isSky( dC0 );
  vec4 iC = texture( tInfo, euv );
  vec3 nC = iC.xyz * 2.0 - 1.0;
  float edge = 0.0;
  float nearD = sc ? 1e9 : dC;
  vec2 nearUv = euv;
  // a cross of 4 neighbours: 5 depth + 5 info reads
  vec2 ox = vec2( lw, 0.0 ) * texel;
  vec2 oy = vec2( 0.0, lw ) * texel;
  vec2 offs[ 4 ];
  offs[ 0 ] = ox; offs[ 1 ] = -ox; offs[ 2 ] = oy; offs[ 3 ] = -oy;
  float dd[ 4 ];
  for ( int i = 0; i < 4; i ++ ) {
    vec2 q = euv + offs[ i ];
    float raw = texture( tDepth, q ).r;
    bool s = isSky( raw );
    float d = linDepth( raw );
    dd[ i ] = d;
    if ( s != sc ) edge = 1.0;
    if ( !s && !sc ) {
      vec4 inf = texture( tInfo, q );
      edge = max( edge, step( 0.0025, abs( inf.a - iC.a ) ) );
      edge = max( edge, smoothstep( 0.22, 0.45, 1.0 - dot( inf.xyz * 2.0 - 1.0, nC ) ) );
    }
    if ( !s && d < nearD ) { nearD = d; nearUv = q; }
  }
  if ( !sc ) {
    // 1/z is linear across any flat surface, so its second difference is ~0 except at real steps
    float lapX = abs( 1.0 / dd[ 0 ] + 1.0 / dd[ 1 ] - 2.0 / dC ) * dC;
    float lapY = abs( 1.0 / dd[ 2 ] + 1.0 / dd[ 3 ] - 2.0 / dC ) * dC;
    edge = max( edge, smoothstep( 0.02, 0.06, max( lapX, lapY ) ) );
  }
  if ( edge > 0.0 ) {
    int li = nearestCrayon( toSRGB( texture( tColor, nearUv ).rgb ) );
    vec3 lineCol = uLinePal[ li ];
    float breakup = smoothstep( 0.05, 0.4, vn( px * 0.45 + tk ) * 0.6 + t * 0.55 );
    float lc = edge * ( 0.85 + 0.15 * press ) * breakup;
    col = mix( col, lineCol, clamp( lc * 1.25, 0.0, 1.0 ) );
  }

  gl_FragColor = vec4( col, 1.0 );
}
`;

// ---------------------------------------------------------------------------
// CrayonMode
// ---------------------------------------------------------------------------

// A stable key for an object: its names and sibling positions from the root. Used for seeds, so
// the same scene always gets the same look, whatever order things were converted in.
function pathKey(o) {
  const parts = [];
  for (let n = o; n; n = n.parent) {
    // index among same-named siblings only, so unrelated objects added elsewhere don't reshuffle seeds
    const same = n.parent ? n.parent.children.filter((c) => c.name === n.name) : [n];
    parts.push(`${n.name}#${same.indexOf(n)}`);
  }
  return parts.join('/');
}

function hashString(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}
function srgbToVec3(hex) {
  const c = new THREE.Color().setHex(hex, THREE.LinearSRGBColorSpace); // raw sRGB bytes, no conversion
  return new THREE.Vector3(c.r, c.g, c.b);
}
// nearest crayon to an sRGB colour (same "redmean" distance as the shader)
export function nearestCrayon(hex) {
  const c = srgbToVec3(hex);
  let best = 0, bd = Infinity;
  BOX.forEach((b, i) => {
    const p = srgbToVec3(b);
    const rm = (c.x + p.x) / 2;
    const d = (2 + rm) * (c.x - p.x) ** 2 + 4 * (c.y - p.y) ** 2 + (3 - rm) * (c.z - p.z) ** 2;
    if (d < bd) { bd = d; best = i; }
  });
  return BOX[best];
}
function defaultSkip(o) {
  const mats = Array.isArray(o.material) ? o.material : [o.material];
  return mats.some((m) => !m || m.isShaderMaterial || m.blending === THREE.AdditiveBlending);
}

export class CrayonMode {
  constructor(renderer, scene, camera, options = {}) {
    this.renderer = renderer;
    this.scene = scene;
    this.camera = camera;
    this.opts = { ...DEFAULTS, ...options };
    this.enabled = false;
    this.wink = false; // set true to make the sun wink
    this.sunOverride = null; // { x, y, size } in screen fractions (y from the top) to place the sun yourself
    this._meshes = new Map();
    this._seq = 0;
    this._last = null;
    this._clock = 0;
    this._tick = -1;
    this.fps = 60;
    this._slow = 0;
    this.resScale = 1;
    this.bursts = [];
    this.focus = new THREE.Vector3();
    this.shared = { uCrayonDirMax: { value: 1 } };
    this._lambertPars = patchedLambertPars();
    if (!this._lambertPars) console.warn('[crayon] could not patch the Lambert light chunk (three.js changed it); shading will be flat');
    this._buildPost();
  }

  // ---- public API ---------------------------------------------------------

  enable() {
    if (this.enabled) return;
    this.enabled = true;
    this._convertAll();
    this._makeTargets();
    if (this.opts.shadows) this._enableShadows();
    const startScale = { high: 1, auto: 1, medium: 0.8, low: 0.66 }[this.opts.quality] ?? 1;
    this.setResolutionScale(startScale);
    this._tick = -1;
  }

  disable() {
    if (!this.enabled) return;
    this.enabled = false;
    // crayon explosions still playing don't belong in the un-crayoned game
    for (const b of this.bursts) this.scene.remove(b.group);
    this.bursts = [];
    for (const [mesh, orig] of this._meshes) {
      mesh.material = orig.material;
      mesh.castShadow = orig.castShadow;
      mesh.receiveShadow = orig.receiveShadow;
    }
    this._meshes.clear();
    this._disableShadows();
    this.rt?.dispose();
    this.rt = null;
  }

  toggle() {
    if (this.enabled) this.disable();
    else this.enable();
    return this.enabled;
  }

  bindKey(code = 'KeyK') {
    addEventListener('keydown', (e) => {
      if (e.code !== code || e.repeat) return;
      const t = e.target;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
      this.toggle();
    });
    return this;
  }

  // Drop-in replacement for renderer.render(scene, camera).
  render(scene = this.scene, camera = this.camera) {
    const now = this.opts.clock ? this.opts.clock() : performance.now() / 1000;
    const dt = this._last === null ? 0 : Math.min(0.1, Math.max(0, now - this._last));
    this._last = now;
    if (dt > 0) this.fps += (1 / dt - this.fps) * 0.05;
    this._updateBursts(dt, camera);
    if (!this.enabled) {
      this.renderer.render(scene, camera);
      return;
    }
    this._autoQuality(dt);
    this._clock = this.opts.clock ? now : this._clock + dt;
    this._tick = Math.floor(this._clock * this.opts.boilFps);
    this._updateLights(camera);
    this._ensureTargets();

    // convert anything new right away, and hide what can't be drawn into the crayon buffers
    const hidden = this._prepareFrame(scene);
    const bg = scene.background;
    scene.background = null; // the page pass draws the sky
    const r = this.renderer;
    const prevTarget = r.getRenderTarget();
    r.setRenderTarget(this.rt);
    r.render(scene, camera);
    r.setRenderTarget(prevTarget);
    scene.background = bg;
    for (const o of hidden) o.visible = true;

    const u = this.post.uniforms;
    const size = r.getDrawingBufferSize(new THREE.Vector2());
    u.uRes.value.set(this.rt.width, this.rt.height);
    u.uScale.value = size.y / 1080;
    u.uTick.value = this._tick % 1000;
    u.uNear.value = camera.near;
    u.uFar.value = camera.far;
    u.uOrtho.value = camera.isOrthographicCamera ? 1 : 0;
    u.uSun.value = this.opts.sun ? 1 : 0;
    u.uSunFace.value = this.opts.sunFace ? 1 : 0;
    u.uSunWink.value = this.wink ? 1 : 0;
    u.uSky.value = this.opts.sky ? 1 : 0;
    const R = size.y * 0.065;
    const inset = size.y * 0.17;
    u.uSunR.value = R;
    u.uSunPos.value.set(this.opts.sunCorner === 'left' ? inset : size.x - inset, size.y - inset);
    if (this.sunOverride) {
      // e.g. a cutscene that tilts up to the sun
      u.uSunR.value = size.y * this.sunOverride.size;
      u.uSunPos.value.set(size.x * this.sunOverride.x, size.y * (1 - this.sunOverride.y));
    }
    r.render(this.postScene, this.postCam);
  }

  // Convert an object (and its children) now instead of on the next frame, e.g. right after spawning it.
  convert(object) {
    if (!this.enabled) return;
    object.traverse((o) => {
      if (o.isMesh && !o.isPoints && !o.isLine && !o.isSprite && !this._meshes.has(o) && !this._skipped(o)) this._convert(o);
    });
  }

  // A kid-drawn explosion: spiky star scribbles (red, orange, yellow) that pop, wobble and shrink.
  burst(position, { size = 1, life = 1.1 } = {}) {
    const group = new THREE.Group();
    group.name = 'crayon-burst';
    group.position.copy(position);
    const layers = [
      [CRAYONS.red, 1.0, 0],
      [CRAYONS.orange, 0.72, 0.02],
      [CRAYONS.yellow, 0.45, 0.04],
    ];
    let s = hashString(`${position.x.toFixed(2)},${position.z.toFixed(2)},${this.bursts.length}`);
    const rnd = () => ((s = Math.imul(s ^ (s >>> 15), 2246822507) ^ Math.imul(s ^ (s >>> 13), 3266489909)) >>> 0) / 4294967296;
    for (const [color, scale, z] of layers) {
      const shape = new THREE.Shape();
      const n = 11;
      for (let i = 0; i <= n * 2; i++) {
        const a = (i / (n * 2)) * Math.PI * 2;
        const r = (i % 2 === 0 ? 1.0 + rnd() * 0.45 : 0.45 + rnd() * 0.15) * 1.6 * size * scale;
        const x = Math.cos(a) * r, y = Math.sin(a) * r;
        if (i === 0) shape.moveTo(x, y);
        else shape.lineTo(x, y);
      }
      const m = new THREE.Mesh(new THREE.ShapeGeometry(shape), new THREE.MeshBasicMaterial({ color, side: THREE.DoubleSide }));
      m.position.z = z * size;
      m.userData.crayonUnlit = true;
      m.userData.crayonKeepColor = true;
      group.add(m);
    }
    group.scale.setScalar(0.001);
    this.scene.add(group);
    this.convert(group);
    this.bursts.push({ group, t: 0, life, spin: (rnd() - 0.5) * 0.6 });
    return group;
  }

  showFps() {
    const el = document.createElement('div');
    el.style.cssText = 'position:fixed;right:8px;top:8px;font:12px monospace;background:#0008;color:#fff;padding:2px 6px;z-index:9999';
    document.body.appendChild(el);
    setInterval(() => (el.textContent = `${this.enabled ? 'crayon' : 'off'} ${this.fps.toFixed(0)} fps`), 500);
  }

  setResolutionScale(k) {
    this.resScale = k;
    this._targetsDirty = true;
  }

  // ---- materials ----------------------------------------------------------

  _skipped(o) {
    return (this.opts.skip && this.opts.skip(o)) || defaultSkip(o);
  }

  _convertAll() {
    this.scene.traverse((o) => {
      if (!o.isMesh || o.isPoints || o.isLine || o.isSprite) return;
      if (this._meshes.has(o) || this._skipped(o)) return;
      this._convert(o);
    });
  }

  // Per frame: convert new meshes, and hide (just for the crayon pass) anything that can't write the
  // crayon buffers: points, lines, sprites, skipped meshes, and see-through things that have faded out.
  _prepareFrame(scene) {
    const hidden = [];
    const hide = (o) => {
      o.visible = false;
      hidden.push(o);
    };
    scene.traverse((o) => {
      if (!o.visible) return;
      if (o.isPoints || o.isLine || o.isSprite) return hide(o);
      if (!o.isMesh) return;
      let entry = this._meshes.get(o);
      if (!entry) {
        if (this._skipped(o)) return hide(o);
        this._convert(o);
        entry = this._meshes.get(o);
      }
      // a kid either draws the smoke or doesn't: solid while mostly visible, gone once faded
      if (entry.translucent && this._opacityOf(o, entry) < 0.35) hide(o);
    });
    return hidden;
  }

  _convert(mesh) {
    const orig = { material: mesh.material, castShadow: mesh.castShadow, receiveShadow: mesh.receiveShadow };
    this._meshes.set(mesh, orig);
    const id = ((hashString(pathKey(mesh)) % 251) + 2) / 255;
    const make = (m) => this._makeMaterial(mesh, m, id);
    mesh.material = Array.isArray(mesh.material) ? mesh.material.map(make) : make(mesh.material);
    const src = Array.isArray(orig.material) ? orig.material[0] : orig.material;
    if (src?.transparent) {
      // the game may fade either its own material or mesh.material: follow whichever changes
      orig.translucent = true;
      orig.value = orig.lastSrc = orig.lastMat = src.opacity ?? 1;
    }
    if (this.opts.shadows) {
      mesh.castShadow = true;
      mesh.receiveShadow = true;
    }
  }

  _opacityOf(mesh, entry) {
    const src = Array.isArray(entry.material) ? entry.material[0] : entry.material;
    const mat = Array.isArray(mesh.material) ? mesh.material[0] : mesh.material;
    if (mat.opacity !== entry.lastMat) entry.value = entry.lastMat = mat.opacity;
    if (src.opacity !== entry.lastSrc) entry.value = entry.lastSrc = src.opacity;
    return entry.value;
  }

  _pickColor(mesh, m) {
    if (mesh.userData.crayonKeepColor && m?.color) return new THREE.Color(nearestCrayon(m.color.getHex(THREE.SRGBColorSpace)));
    const c = this.opts.colorFor ? this.opts.colorFor(mesh, m) : null;
    if (c !== null && c !== undefined) return new THREE.Color(nearestCrayon(c));
    if (!m || !m.color) return new THREE.Color(CRAYONS.white);
    if (m.map || m.vertexColors) return m.color.clone(); // snapped per pixel in the page pass
    const hex = m.color.getHex(THREE.SRGBColorSpace);
    const hsl = {};
    m.color.getHSL(hsl, THREE.SRGBColorSpace);
    if (hsl.s < 0.08 && hsl.l > 0.15 && hsl.l < 0.85) return new THREE.Color(FALLBACK[hashString(mesh.name || mesh.uuid) % FALLBACK.length]);
    return new THREE.Color(nearestCrayon(hex));
  }

  _makeMaterial(mesh, m, id) {
    const color = this._pickColor(mesh, m);
    const mat = new THREE.MeshLambertMaterial({
      color,
      map: m?.map || null,
      vertexColors: !!m?.vertexColors,
      side: m?.side ?? THREE.FrontSide,
      alphaTest: m?.alphaTest || 0,
    });
    mat.name = 'crayon';
    const unlit = !!(m?.isMeshBasicMaterial || mesh.userData.crayonUnlit);
    const own = { uCrayonId: { value: id }, uCrayonUnlit: { value: unlit ? 1 : 0 } };
    mat.opacity = m?.opacity ?? 1; // mirrored, not rendered: see _opacityOf
    mat.userData.crayonOwn = own;
    const shared = this.shared;
    const pars = this._lambertPars;
    mat.onBeforeCompile = (shader) => {
      Object.assign(shader.uniforms, shared, own);
      let f = shader.fragmentShader.replace('#include <common>', '#include <common>\n' + FRAG_HEAD);
      if (pars) f = f.replace('#include <lights_lambert_pars_fragment>', pars);
      f = f.replace('#include <dithering_fragment>', '#include <dithering_fragment>\n' + FRAG_OUT);
      shader.fragmentShader = f;
    };
    mat.customProgramCacheKey = () => 'crayon-mode-v1';
    return mat;
  }

  // ---- render targets and the page pass -----------------------------------

  _buildPost() {
    const pal = BOX.map(srgbToVec3);
    const line = OUTLINE_FOR.map(srgbToVec3);
    this.post = new THREE.ShaderMaterial({
      vertexShader: POST_VERT,
      fragmentShader: POST_FRAG,
      uniforms: {
        tColor: { value: null },
        tInfo: { value: null },
        tDepth: { value: null },
        uRes: { value: new THREE.Vector2(1, 1) },
        uScale: { value: 1 },
        uTick: { value: 0 },
        uNear: { value: 0.1 },
        uFar: { value: 1000 },
        uOrtho: { value: 0 },
        uPal: { value: pal },
        uLinePal: { value: line },
        uPaper: { value: srgbToVec3(0xfbf6e9) },
        uSkyBlue: { value: srgbToVec3(CRAYONS.skyBlue) },
        uStroke: { value: this.opts.strokeSize },
        uLine: { value: this.opts.lineWidth },
        uWobble: { value: this.opts.wobble },
        uSpill: { value: this.opts.spill },
        uHatch: { value: this.opts.hatch },
        uSky: { value: 1 },
        uSun: { value: 1 },
        uSunFace: { value: 1 },
        uSunWink: { value: 0 },
        uSunPos: { value: new THREE.Vector2() },
        uSunR: { value: 60 },
      },
      depthTest: false,
      depthWrite: false,
    });
    this.postScene = new THREE.Scene();
    const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.post);
    quad.frustumCulled = false;
    this.postScene.add(quad);
    this.postCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  }

  _makeTargets() {
    const size = this.renderer.getDrawingBufferSize(new THREE.Vector2());
    const w = Math.max(1, Math.round(size.x * this.resScale));
    const h = Math.max(1, Math.round(size.y * this.resScale));
    this.rt?.dispose();
    const depth = new THREE.DepthTexture(w, h);
    depth.type = THREE.UnsignedIntType;
    this.rt = new THREE.WebGLRenderTarget(w, h, { count: 2, type: THREE.UnsignedByteType, depthTexture: depth, samples: 0 });
    for (const t of this.rt.textures) {
      t.minFilter = THREE.NearestFilter;
      t.magFilter = THREE.NearestFilter;
      t.generateMipmaps = false;
    }
    const u = this.post.uniforms;
    u.tColor.value = this.rt.textures[0];
    u.tInfo.value = this.rt.textures[1];
    u.tDepth.value = depth;
    this._rtFor = `${size.x}x${size.y}@${this.resScale}`;
    this._targetsDirty = false;
  }

  _ensureTargets() {
    const size = this.renderer.getDrawingBufferSize(new THREE.Vector2());
    if (!this.rt || this._targetsDirty || this._rtFor !== `${size.x}x${size.y}@${this.resScale}`) this._makeTargets();
  }

  _autoQuality(dt) {
    if (this.opts.quality !== 'auto' || dt <= 0) return;
    if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return;
    this._slow = 1 / dt < 52 ? this._slow + dt : Math.max(0, this._slow - dt * 2);
    if (this._slow > 2.5 && this.resScale > 0.6) {
      this._slow = 0;
      this.setResolutionScale(this.resScale > 0.9 ? 0.8 : 0.66);
      console.info(`[crayon] frame rate low, internal resolution now ${Math.round(this.resScale * 100)}%`);
    }
  }

  // ---- lights -------------------------------------------------------------

  _enableShadows() {
    let sun = null;
    this.scene.traverse((o) => {
      if (o.isDirectionalLight && o.visible && (!sun || o.intensity > sun.intensity)) sun = o;
    });
    const r = this.renderer;
    this._shadowState = { enabled: r.shadowMap.enabled, type: r.shadowMap.type, sun, cast: sun?.castShadow, follow: false };
    if (!sun) return;
    r.shadowMap.enabled = true;
    r.shadowMap.type = THREE.PCFShadowMap;
    if (!sun.castShadow) {
      // the game had no shadows: add a simple one that follows the camera
      sun.castShadow = true;
      const e = this.opts.shadowExtent;
      sun.shadow.mapSize.set(2048, 2048);
      Object.assign(sun.shadow.camera, { left: -e, right: e, top: e, bottom: -e, near: 0.5, far: 200 * this.opts.worldScale });
      sun.shadow.camera.updateProjectionMatrix();
      sun.shadow.bias = -0.0005;
      sun.shadow.normalBias = 0.03 * this.opts.worldScale;
      this._shadowState.follow = true;
      this._shadowState.offset = sun.position.clone().sub(sun.target.position);
      this._shadowState.sunPos = sun.position.clone();
      this._shadowState.targetPos = sun.target.position.clone();
      if (!sun.target.parent) this.scene.add(sun.target), (this._shadowState.addedTarget = true);
    }
  }

  _disableShadows() {
    const s = this._shadowState;
    if (!s) return;
    const r = this.renderer;
    r.shadowMap.enabled = s.enabled;
    r.shadowMap.type = s.type;
    if (s.sun) {
      s.sun.castShadow = s.cast;
      if (s.follow) {
        s.sun.position.copy(s.sunPos);
        s.sun.target.position.copy(s.targetPos);
        if (s.addedTarget) this.scene.remove(s.sun.target);
      }
    }
    this._shadowState = null;
  }

  _updateLights(camera) {
    // how bright "fully lit" is, so the material can tell lit from shadow
    let dir = 0;
    this.scene.traverse((o) => {
      if (o.isDirectionalLight && o.visible) dir += o.intensity * (0.2126 * o.color.r + 0.7152 * o.color.g + 0.0722 * o.color.b);
    });
    this.shared.uCrayonDirMax.value = Math.max(1e-3, dir);
    const s = this._shadowState;
    if (s?.follow && s.sun) {
      const d = new THREE.Vector3();
      camera.getWorldDirection(d);
      this.focus.setFromMatrixPosition(camera.matrixWorld).addScaledVector(d, 12 * this.opts.worldScale);
      this.focus.y = 0;
      s.sun.target.position.copy(this.focus);
      s.sun.position.copy(this.focus).add(s.offset.clone().normalize().multiplyScalar(60 * this.opts.worldScale));
      s.sun.target.updateMatrixWorld();
    }
  }

  // ---- bursts -------------------------------------------------------------

  _updateBursts(dt, camera) {
    if (!this.bursts.length) return;
    for (const b of this.bursts) {
      b.t += dt;
      const t = b.t;
      let k;
      if (t < 0.12) k = (t / 0.12) * 1.3;
      else if (t < 0.25) k = 1.3 - ((t - 0.12) / 0.13) * 0.3;
      else if (t < b.life - 0.25) k = 1 + Math.sin(t * 25) * 0.04;
      else k = Math.max(0.001, (b.life - t) / 0.25);
      b.group.scale.setScalar(k);
      b.group.quaternion.copy(camera.quaternion);
      b.group.rotateZ(b.spin * t);
    }
    this.bursts = this.bursts.filter((b) => {
      if (b.t >= b.life) {
        this.scene.remove(b.group);
        b.group.traverse((o) => {
          o.geometry?.dispose();
          if (o.material) {
            for (const m of Array.isArray(o.material) ? o.material : [o.material]) m.dispose();
          }
          this._meshes.delete(o);
        });
        return false;
      }
      return true;
    });
  }
}
