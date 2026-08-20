import * as THREE from "three";
import {
  hullTexture, deckTexture, sailTexture, flagTexture, smokeTexture, flashTexture,
  splashTexture, glowTexture, cloudTexture, shardTexture, ringTexture, barrelTexture,
} from "./textures";
import { sfx } from "./audio";

/* =========================================================================
   SALT & POWDER — pirate crewmate simulator engine
   Ship space: bow points to +X, stern to -X. Crew & cannons are children of
   the ship group so they inherit the wave roll/pitch/heave.
   ========================================================================= */

export interface HudState {
  gold: number;
  hits: number;
  shots: number;
  streak: number;
  best: number;
  powder: number; // 0..100
  armed: boolean;
  inCone: boolean; // armed gun can actually bear on the aim point
  sailing: boolean;
  windDeg: number;
}

export interface ToastMsg {
  msg: string;
  kind: "gold" | "info" | "warn";
}

export interface GameAPI {
  setSailing(v: boolean): void;
  dispose(): void;
}

/* ----------------------------- helpers --------------------------------- */
const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const smoothstep = (a: number, b: number, x: number) => {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};
const lerpAngle = (a: number, b: number, t: number) => {
  let d = (b - a) % (Math.PI * 2);
  if (d > Math.PI) d -= Math.PI * 2;
  if (d < -Math.PI) d += Math.PI * 2;
  return a + d * t;
};
/** shortest signed difference a−b wrapped to (−π, π] */
const angDelta = (a: number, b: number) => {
  let d = (a - b) % (Math.PI * 2);
  if (d > Math.PI) d -= Math.PI * 2;
  if (d < -Math.PI) d += Math.PI * 2;
  return d;
};
/** realistic carriage traverse: a broadside piece trains ~45° either side of the beam */
const CANNON_TRAVERSE = Math.PI / 4;

/** Ballistics: v=30, g=20. Flat-root launch elevation for a target `d` away
 *  horizontally and `h` below the muzzle (negative theta = depressed shot). */
const BALL_V2 = 900;
const BALL_G = 20;
function elevFor(d: number, h: number) {
  const A = (BALL_G * d * d) / (2 * BALL_V2);
  const disc = d * d - 4 * A * (A - h);
  const tanT = (d - Math.sqrt(Math.max(disc, 0))) / (2 * A);
  return Math.atan(clamp(tanT, -0.9, 1.35));
}

/** JS mirror of the GLSL wave field — must match the ocean shader exactly. */
function waveH(x: number, z: number, t: number) {
  return (
    0.55 * Math.sin(x * 0.16 + t * 1.1) +
    0.4 * Math.sin(z * 0.21 - t * 0.9) +
    0.25 * Math.sin((x + z) * 0.32 + t * 1.7) +
    0.12 * Math.sin(x * 0.9 - z * 0.7 + t * 2.3)
  );
}

const HALF_L = 8.5; // hull half length
const HALF_W = 3.2; // hull half beam

function hullTaper(x: number) {
  const u = x / HALF_L;
  const bow = smoothstep(0.55, 1.0, u);
  const stern = smoothstep(0.7, 1.0, -u) * 0.75;
  return Math.max(bow, stern);
}
/** deck half-beam at station x */
function hw(x: number) {
  return HALF_W * (1 - hullTaper(x) * 0.88);
}
function deckY(x: number) {
  return 1.62 + Math.pow(Math.abs(x) / HALF_L, 2.6) * 1.25;
}
function clampToDeck(x: number, z: number): [number, number] {
  x = clamp(x, -4.7, 4.9);
  const w = hw(x) - 0.38;
  return [x, clamp(z, -w, w)];
}

/* ======================================================================= */
export function createGame(
  canvas: HTMLCanvasElement,
  onHud: (h: HudState) => void,
  onToast: (t: ToastMsg) => void
): GameAPI {
  /* ------------------------------ renderer ----------------------------- */
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: "high-performance" });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.setSize(canvas.clientWidth, canvas.clientHeight, false);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.08;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;

  const scene = new THREE.Scene();
  const FOG_COL = new THREE.Color("#e0a06a");
  scene.fog = new THREE.Fog(FOG_COL, 110, 470);

  const camera = new THREE.PerspectiveCamera(52, canvas.clientWidth / canvas.clientHeight, 0.1, 900);
  const camFocus = new THREE.Vector3(0, 2, 0);
  let camYaw = -0.85;
  let camPitch = 0.42;
  let camDist = 15.5;
  let shake = 0;

  const SUN_DIR = new THREE.Vector3(0.42, 0.3, -0.86).normalize();

  /* ------------------------------- lights ------------------------------ */
  scene.add(new THREE.HemisphereLight(0xcfe4ee, 0x0a3742, 1.0));
  const sun = new THREE.DirectionalLight(0xffd9a0, 2.3);
  sun.position.copy(SUN_DIR).multiplyScalar(60);
  sun.castShadow = true;
  sun.shadow.mapSize.set(1024, 1024);
  sun.shadow.camera.left = -20;
  sun.shadow.camera.right = 20;
  sun.shadow.camera.top = 20;
  sun.shadow.camera.bottom = -20;
  sun.shadow.camera.near = 10;
  sun.shadow.camera.far = 130;
  sun.shadow.bias = -0.0015;
  scene.add(sun);
  scene.add(sun.target);

  /* -------------------------------- sky -------------------------------- */
  const skyMat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    uniforms: { uSun: { value: SUN_DIR } },
    vertexShader: `
      varying vec3 vDir;
      void main(){
        vDir = (modelMatrix * vec4(position,1.0)).xyz;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0);
      }`,
    fragmentShader: `
      varying vec3 vDir;
      uniform vec3 uSun;
      void main(){
        vec3 d = normalize(vDir);
        float h = d.y;
        vec3 zen = vec3(0.075,0.21,0.35);
        vec3 mid = vec3(0.24,0.47,0.53);
        vec3 hor = vec3(1.0,0.66,0.38);
        float up = smoothstep(-0.04,0.55,h);
        vec3 col = mix(hor, zen, pow(up,0.8));
        float band = smoothstep(-0.02,0.14,h)*(1.0-smoothstep(0.14,0.42,h));
        col = mix(col, mid, band*0.6);
        float s = max(dot(d,uSun),0.0);
        col += vec3(1.0,0.75,0.45)*pow(s,260.0)*1.4;
        col += vec3(1.0,0.58,0.28)*pow(s,22.0)*0.38;
        col = mix(col, vec3(0.88,0.63,0.42), smoothstep(0.0,-0.25,h));
        gl_FragColor = vec4(col,1.0);
      }`,
  });
  scene.add(new THREE.Mesh(new THREE.SphereGeometry(460, 24, 14), skyMat));

  const sunSprite = new THREE.Sprite(
    new THREE.SpriteMaterial({ map: glowTexture(), color: 0xffe2b0, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true, opacity: 0.95 })
  );
  sunSprite.position.copy(SUN_DIR).multiplyScalar(400);
  sunSprite.scale.setScalar(120);
  scene.add(sunSprite);

  /* -------------------------------- ocean ------------------------------ */
  const WAVE_GLSL = `
    float waves(float x, float z, float t){
      return 0.55*sin(x*0.16 + t*1.1)
           + 0.40*sin(z*0.21 - t*0.9)
           + 0.25*sin((x+z)*0.32 + t*1.7)
           + 0.12*sin(x*0.9 - z*0.7 + t*2.3);
    }`;
  const oceanMat = new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uSun: { value: SUN_DIR },
      uCam: { value: new THREE.Vector3() },
      uFog: { value: FOG_COL },
    },
    vertexShader: `
      uniform float uTime;
      varying vec3 vWorld; varying vec3 vN; varying float vH;
      ${WAVE_GLSL}
      void main(){
        vec3 p = position;
        float h = waves(p.x, p.z, uTime);
        p.y += h;
        float e = 0.7;
        float hx = waves(p.x+e, p.z, uTime);
        float hz = waves(p.x, p.z+e, uTime);
        vN = normalize(vec3(h-hx, e, h-hz));
        vH = h;
        vec4 wp = modelMatrix * vec4(p,1.0);
        vWorld = wp.xyz;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }`,
    fragmentShader: `
      uniform vec3 uSun; uniform vec3 uCam; uniform vec3 uFog; uniform float uTime;
      varying vec3 vWorld; varying vec3 vN; varying float vH;
      void main(){
        vec3 N = normalize(vN);
        vec3 V = normalize(uCam - vWorld);
        vec3 deep  = vec3(0.016,0.16,0.21);
        vec3 crest = vec3(0.05,0.38,0.44);
        float m = smoothstep(-1.2, 1.3, vH);
        vec3 col = mix(deep, crest, m);
        float fres = pow(1.0 - max(dot(N,V),0.0), 3.0);
        col = mix(col, vec3(0.62,0.66,0.62), fres*0.65);
        float rip = sin(vWorld.x*1.7 + uTime*2.0)*sin(vWorld.z*1.3 - uTime*1.6);
        float foam = smoothstep(0.72, 1.18, vH) * (0.55 + 0.45*rip);
        col = mix(col, vec3(0.93,0.98,0.95), foam*0.5);
        vec3 L = normalize(uSun);
        float spec = pow(max(dot(reflect(-L,N),V),0.0), 150.0);
        col += vec3(1.0,0.78,0.5)*spec*1.5;
        float dist = length(uCam - vWorld);
        col = mix(col, uFog, smoothstep(110.0, 470.0, dist));
        gl_FragColor = vec4(col,1.0);
      }`,
  });
  const oceanGeo = new THREE.PlaneGeometry(640, 640, 150, 150);
  oceanGeo.rotateX(-Math.PI / 2); // bake into geometry: shader displaces object-space Y
  const ocean = new THREE.Mesh(oceanGeo, oceanMat);
  scene.add(ocean);

  /* ------------------------------- clouds ------------------------------ */
  const cloudTex = cloudTexture();
  const clouds: THREE.Sprite[] = [];
  for (let i = 0; i < 9; i++) {
    const s = new THREE.Sprite(
      new THREE.SpriteMaterial({ map: cloudTex, transparent: true, opacity: 0.42 + Math.random() * 0.3, depthWrite: false, color: 0xfff2de })
    );
    const a = Math.random() * Math.PI * 2;
    const r = 130 + Math.random() * 150;
    s.position.set(Math.cos(a) * r, 38 + Math.random() * 40, Math.sin(a) * r);
    const w = 30 + Math.random() * 34;
    s.scale.set(w, w * 0.42, 1);
    scene.add(s);
    clouds.push(s);
  }

  /* ================================ SHIP ================================ */
  const ship = new THREE.Group();
  scene.add(ship);

  const woodHullMat = new THREE.MeshStandardMaterial({ map: hullTexture(), color: 0xb08a63, roughness: 0.88 });
  woodHullMat.map!.repeat.set(3, 1);
  const woodDarkMat = new THREE.MeshStandardMaterial({ color: 0x3f2817, roughness: 0.9 });
  const woodMidMat = new THREE.MeshStandardMaterial({ color: 0x5d3b20, roughness: 0.9 });
  const ropeMat = new THREE.MeshStandardMaterial({ color: 0x8a7448, roughness: 1 });
  const ironMat = new THREE.MeshStandardMaterial({ color: 0x2e2f35, metalness: 0.7, roughness: 0.42 });

  /* hull */
  {
    const g = new THREE.BoxGeometry(HALF_L * 2, 3.4, HALF_W * 2, 30, 5, 14);
    const pos = g.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < pos.count; i++) {
      let x = pos.getX(i);
      let y = pos.getY(i);
      let z = pos.getZ(i);
      const u = x / HALF_L;
      let wScale = lerp(0.45, 1.0, (y + 1.7) / 3.4);
      wScale *= 1 - hullTaper(x) * 0.88;
      z *= wScale;
      if (y > 0) y += Math.pow(Math.abs(u), 2.6) * 1.25 * (y / 1.7);
      if (y < 0) y += Math.pow(Math.abs(u), 3.0) * 1.35 * (-y / 1.7);
      pos.setXYZ(i, x, y, z);
    }
    g.computeVertexNormals();
    const hull = new THREE.Mesh(g, woodHullMat);
    hull.castShadow = true;
    hull.receiveShadow = true;
    ship.add(hull);
    // keel strip + false stem for a cleaner silhouette
    const keel = new THREE.Mesh(new THREE.BoxGeometry(15.5, 0.35, 0.3), woodDarkMat);
    keel.position.y = -1.55;
    ship.add(keel);
  }

  /* deck — a sheered, tapered plank field */
  {
    const g = new THREE.PlaneGeometry(HALF_L * 2, HALF_W * 2, 64, 16);
    g.rotateX(-Math.PI / 2);
    const pos = g.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i);
      let z = pos.getZ(i);
      const w = hw(x) - 0.02;
      z = clamp(z, -w, w);
      pos.setXYZ(i, x, deckY(x), z);
    }
    g.computeVertexNormals();
    const dtex = deckTexture();
    dtex.repeat.set(2.4, 1.1);
    dtex.center.set(0.5, 0.5);
    dtex.rotation = Math.PI / 2;
    const deck = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ map: dtex, roughness: 0.92 }));
    deck.receiveShadow = true;
    ship.add(deck);
  }

  /* rails + stanchions following the deck sheer */
  {
    const railPts = (h: number) => {
      const pts: THREE.Vector3[] = [];
      const n = 26;
      for (let i = 0; i <= n; i++) {
        const x = lerp(8.0, -8.0, i / n);
        pts.push(new THREE.Vector3(x, deckY(x) + h, Math.max(hw(x) * 0.97, 0.25)));
      }
      for (let i = 0; i <= n; i++) {
        const x = lerp(-8.0, 8.0, i / n);
        pts.push(new THREE.Vector3(x, deckY(x) + h, -Math.max(hw(x) * 0.97, 0.25)));
      }
      return pts;
    };
    for (const h of [0.42, 0.8]) {
      const curve = new THREE.CatmullRomCurve3(railPts(h), true, "catmullrom", 0.4);
      ship.add(new THREE.Mesh(new THREE.TubeGeometry(curve, 150, 0.05, 5, true), woodDarkMat));
    }
    const postGeo = new THREE.BoxGeometry(0.1, 0.85, 0.1);
    const spots: THREE.Vector3[] = [];
    for (let i = 0; i < 26; i += 2) {
      const x = lerp(7.6, -7.6, i / 26);
      const w = Math.max(hw(x) * 0.97, 0.25);
      spots.push(new THREE.Vector3(x, deckY(x) + 0.42, w), new THREE.Vector3(x, deckY(x) + 0.42, -w));
    }
    const posts = new THREE.InstancedMesh(postGeo, woodDarkMat, spots.length);
    const dummy = new THREE.Object3D();
    spots.forEach((p, i) => {
      dummy.position.copy(p);
      dummy.updateMatrix();
      posts.setMatrixAt(i, dummy.matrix);
    });
    ship.add(posts);
  }

  /* sterncastle (poop deck) + helm + stern windows */
  const wheelSpin: THREE.Group[] = [];
  {
    const top = deckY(-6.35) + 0.9;
    const poop = new THREE.Mesh(new THREE.BoxGeometry(3.0, 0.9, 5.2), woodHullMat);
    poop.position.set(-6.35, deckY(-6.35) + 0.45, 0);
    poop.castShadow = true;
    poop.receiveShadow = true;
    ship.add(poop);
    const trim = new THREE.Mesh(new THREE.BoxGeometry(3.06, 0.12, 5.26), woodDarkMat);
    trim.position.set(-6.35, top + 0.02, 0);
    ship.add(trim);
    // poop rails
    const railY = top + 0.5;
    const mkRail = (len: number) => new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0.045, len, 5), woodDarkMat);
    for (const zz of [2.5, -2.5]) {
      const r = mkRail(2.9);
      r.rotation.z = Math.PI / 2;
      r.position.set(-6.35, railY, zz);
      ship.add(r);
    }
    const back = mkRail(5.0);
    back.rotation.x = Math.PI / 2;
    back.position.set(-7.8, railY, 0);
    ship.add(back);
    for (const px of [-5.0, -6.35, -7.7]) {
      for (const zz of [2.5, -2.5]) {
        const p = new THREE.Mesh(new THREE.BoxGeometry(0.09, 0.6, 0.09), woodDarkMat);
        p.position.set(px, top + 0.25, zz);
        ship.add(p);
      }
    }
    // helm wheel
    const helm = new THREE.Group();
    helm.position.set(-6.9, top, 0);
    const post = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.09, 0.8, 6), woodDarkMat);
    post.position.y = 0.4;
    helm.add(post);
    const wheel = new THREE.Group();
    wheel.position.y = 0.95;
    wheel.rotation.y = Math.PI / 2;
    const rim = new THREE.Mesh(new THREE.TorusGeometry(0.5, 0.05, 6, 20), woodMidMat);
    wheel.add(rim);
    for (let i = 0; i < 6; i++) {
      const spoke = new THREE.Mesh(new THREE.CylinderGeometry(0.028, 0.028, 1.28, 4), woodMidMat);
      spoke.rotation.x = (i * Math.PI) / 3;
      wheel.add(spoke);
    }
    const hub = new THREE.Mesh(new THREE.SphereGeometry(0.09, 8, 6), ironMat);
    wheel.add(hub);
    helm.add(wheel);
    wheelSpin.push(wheel);
    ship.add(helm);
    // glowing stern windows on the poop-deck transom
    const winMat = new THREE.MeshStandardMaterial({ color: 0x3a2408, emissive: 0xffb659, emissiveIntensity: 1.6 });
    for (const zz of [-0.85, 0, 0.85]) {
      const w = new THREE.Mesh(new THREE.PlaneGeometry(0.55, 0.46), winMat);
      w.position.set(-7.86, deckY(-6.35) + 0.48, zz);
      w.rotation.y = -Math.PI / 2;
      ship.add(w);
    }
  }

  /* bowsprit */
  {
    const bs = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.12, 4.6, 6), woodMidMat);
    bs.position.set(9.6, deckY(8.2) + 0.7, 0);
    bs.rotation.z = Math.PI / 2 + 0.5;
    ship.add(bs);
  }

  /* masts, yards, sails, flag, rigging */
  const sails: { mesh: THREE.Mesh; base: Float32Array; w: number; h: number; phase: number }[] = [];
  let flagMesh: THREE.Mesh;
  let flagBase: Float32Array;
  {
    const mastDefs = [
      { x: 3.0, h: 8.6, base: deckY(3.0), yard: 7.0, sw: 4.6, sh: 3.8 },
      { x: -0.8, h: 10.4, base: deckY(-0.8), yard: 7.6, sw: 5.6, sh: 4.4 },
      { x: -4.6, h: 7.0, base: deckY(-6.35) + 0.9, yard: 8.8, sw: 3.0, sh: 2.8 },
    ];
    const stex = sailTexture();
    mastDefs.forEach((d, mi) => {
      const mast = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.16, d.h, 8), woodMidMat);
      mast.position.set(d.x, d.base + d.h / 2, 0);
      mast.castShadow = true;
      ship.add(mast);
      const yard = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.055, d.sw + 0.7, 6), woodDarkMat);
      yard.rotation.z = Math.PI / 2;
      yard.position.set(d.x, d.yard, 0);
      ship.add(yard);
      // lift lines from yard tips to masthead
      const top = d.base + d.h;
      for (const sx of [-1, 1]) {
        ship.add(
          rigLine(new THREE.Vector3(d.x + (sx * (d.sw + 0.7)) / 2, d.yard, 0), new THREE.Vector3(d.x, top - 0.15, 0), 0.02, ropeMat)
        );
      }
      const sg = new THREE.PlaneGeometry(d.sw, d.sh, 14, 9);
      const sail = new THREE.Mesh(
        sg,
        new THREE.MeshStandardMaterial({ map: stex, side: THREE.DoubleSide, roughness: 1, color: mi === 2 ? 0xe6d9b8 : 0xf0e6cc })
      );
      sail.position.set(d.x, d.yard - d.sh / 2 - 0.05, 0);
      sail.castShadow = true;
      const base = Float32Array.from((sg.attributes.position as THREE.BufferAttribute).array);
      sails.push({ mesh: sail, base, w: d.sw, h: d.sh, phase: mi * 2.1 });
      ship.add(sail);
    });
    // stays between mastheads and rails
    ship.add(rigLine(new THREE.Vector3(3.0, deckY(3.0) + 8.4, 0), new THREE.Vector3(7.6, deckY(7.6) + 0.6, 0.7), 0.022, ropeMat));
    ship.add(rigLine(new THREE.Vector3(3.0, deckY(3.0) + 8.4, 0), new THREE.Vector3(7.6, deckY(7.6) + 0.6, -0.7), 0.022, ropeMat));
    ship.add(rigLine(new THREE.Vector3(-0.8, deckY(-0.8) + 10.2, 0), new THREE.Vector3(3.0, deckY(3.0) + 8.5, 0), 0.022, ropeMat));
    ship.add(rigLine(new THREE.Vector3(-0.8, deckY(-0.8) + 10.2, 0), new THREE.Vector3(1.6, deckY(1.6) + 0.7, 3.0), 0.02, ropeMat));
    ship.add(rigLine(new THREE.Vector3(-0.8, deckY(-0.8) + 10.2, 0), new THREE.Vector3(1.6, deckY(1.6) + 0.7, -3.0), 0.02, ropeMat));
    // Jolly Roger at the main masthead
    const fg = new THREE.PlaneGeometry(2.0, 1.25, 12, 7);
    fg.translate(1.0, 0, 0);
    const flag = new THREE.Mesh(fg, new THREE.MeshStandardMaterial({ map: flagTexture(), side: THREE.DoubleSide, roughness: 1 }));
    flag.position.set(-0.8, deckY(-0.8) + 10.9, 0);
    ship.add(flag);
    flagMesh = flag;
    flagBase = Float32Array.from((fg.attributes.position as THREE.BufferAttribute).array);
  }

  function rigLine(a: THREE.Vector3, b: THREE.Vector3, r: number, mat: THREE.Material) {
    const dir = b.clone().sub(a);
    const len = dir.length();
    const m = new THREE.Mesh(new THREE.CylinderGeometry(r, r, len, 4), mat);
    m.position.copy(a).addScaledVector(dir, 0.5);
    m.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.normalize());
    return m;
  }

  /* lanterns */
  {
    const lanMat = new THREE.MeshStandardMaterial({ color: 0x2b1a08, emissive: 0xffb659, emissiveIntensity: 2.2 });
    for (const zz of [2.45, -2.45]) {
      const x = 1.9;
      const post = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.06, 1.7, 6), woodDarkMat);
      post.position.set(x, deckY(x) + 0.85, zz);
      ship.add(post);
      const lamp = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.3, 0.24), lanMat);
      lamp.position.set(x, deckY(x) + 1.8, zz);
      ship.add(lamp);
      const pl = new THREE.PointLight(0xff9f4d, 22, 10, 2);
      pl.position.set(x, deckY(x) + 1.8, zz * 0.85);
      ship.add(pl);
    }
  }

  /* deck props: crates, spare barrels, rope coils */
  {
    const crateMat = new THREE.MeshStandardMaterial({ color: 0x7a5228, roughness: 0.95 });
    const c1 = new THREE.Mesh(new THREE.BoxGeometry(1.1, 1.1, 1.1), crateMat);
    c1.position.set(-3.5, deckY(-3.5) + 0.55, 1.25);
    c1.rotation.y = 0.4;
    c1.castShadow = true;
    ship.add(c1);
    const c2 = new THREE.Mesh(new THREE.BoxGeometry(0.85, 0.85, 0.85), crateMat);
    c2.position.set(-3.1, deckY(-3.1) + 1.5, 1.0);
    c2.rotation.y = -0.25;
    c2.castShadow = true;
    ship.add(c2);
    const bTex = barrelTexture();
    const barrelMat = new THREE.MeshStandardMaterial({ map: bTex, roughness: 0.9 });
    for (const [bx, bz] of [[5.0, -0.9], [5.4, 0.2], [4.6, 0.95]] as const) {
      const b = new THREE.Mesh(new THREE.CylinderGeometry(0.38, 0.38, 0.85, 10), barrelMat);
      b.position.set(bx, deckY(bx) + 0.42, bz);
      b.castShadow = true;
      ship.add(b);
    }
    const coilMat = new THREE.MeshStandardMaterial({ color: 0x9a8254, roughness: 1 });
    for (const [cx, cz] of [[1.4, -1.5], [-1.7, 1.55], [4.2, -1.6]] as const) {
      const coil = new THREE.Mesh(new THREE.TorusGeometry(0.34, 0.09, 6, 14), coilMat);
      coil.rotation.x = Math.PI / 2;
      coil.position.set(cx, deckY(cx) + 0.09, cz);
      ship.add(coil);
    }
  }

  /* ------------------------------- cannons ------------------------------ */
  interface Cannon {
    anchor: THREE.Group;
    yawG: THREE.Group;
    pitchG: THREE.Group;
    muzzle: THREE.Object3D;
    barrelMat: THREE.MeshStandardMaterial;
    flash: THREE.Sprite;
    side: 1 | -1;
    yawTarget: number;
    elev: number;
    cooldown: number;
    recoil: number;
    flashT: number;
    localPos: THREE.Vector3;
    inCone: boolean;
  }
  const cannons: Cannon[] = [];
  {
    const carriageMat = new THREE.MeshStandardMaterial({ color: 0x4a2c15, roughness: 0.9 });
    for (const cx of [-2.4, 0.4, 3.2]) {
      for (const side of [1, -1] as const) {
        const z = side * (hw(cx) - 0.85);
        const anchor = new THREE.Group();
        anchor.position.set(cx, deckY(cx), z);
        anchor.rotation.y = side > 0 ? 0 : Math.PI;
        const yawG = new THREE.Group();
        anchor.add(yawG);
        const carriage = new THREE.Mesh(new THREE.BoxGeometry(1.0, 0.32, 0.56), carriageMat);
        carriage.position.set(0, 0.34, -0.18);
        carriage.castShadow = true;
        yawG.add(carriage);
        for (const wx of [-0.38, 0.38]) {
          for (const wz of [-0.24, 0.24]) {
            const wheel = new THREE.Mesh(new THREE.CylinderGeometry(0.17, 0.17, 0.09, 10), woodDarkMat);
            wheel.rotation.x = Math.PI / 2;
            wheel.position.set(wx, 0.17, wz);
            yawG.add(wheel);
          }
        }
        const pitchG = new THREE.Group();
        pitchG.position.set(0, 0.55, 0);
        yawG.add(pitchG);
        const bMat = ironMat.clone();
        const barrel = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.19, 1.5, 12), bMat);
        barrel.rotation.x = Math.PI / 2;
        barrel.position.z = 0.45;
        barrel.castShadow = true;
        pitchG.add(barrel);
        const breech = new THREE.Mesh(new THREE.SphereGeometry(0.2, 10, 8), bMat);
        breech.position.z = -0.34;
        pitchG.add(breech);
        const muzzleRing = new THREE.Mesh(new THREE.TorusGeometry(0.155, 0.035, 6, 14), bMat);
        muzzleRing.position.z = 1.18;
        pitchG.add(muzzleRing);
        const muzzle = new THREE.Object3D();
        muzzle.position.z = 1.38;
        pitchG.add(muzzle);
        const flash = new THREE.Sprite(
          new THREE.SpriteMaterial({ map: flashTexture(), blending: THREE.AdditiveBlending, depthWrite: false, transparent: true, opacity: 0 })
        );
        flash.scale.setScalar(1.7);
        muzzle.add(flash);
        ship.add(anchor);
        cannons.push({
          anchor, yawG, pitchG, muzzle, barrelMat: bMat, flash, side,
          yawTarget: 0, elev: 0.2, cooldown: 0, recoil: 0, flashT: 0,
          localPos: new THREE.Vector3(cx, 0, z), inCone: true,
        });
      }
    }
  }

  /* ------------------------------ crew ---------------------------------- */
  interface Pirate {
    g: THREE.Group;
    legL: THREE.Mesh; legR: THREE.Mesh;
    armL: THREE.Mesh; armR: THREE.Mesh;
    mop: THREE.Group;
    ring?: THREE.Mesh;
    phase: number;
    // AI
    state: "run" | "swab" | "haul" | "idle" | "cheer";
    target: THREE.Vector3;
    timer: number;
    vy: number;
    jumpY: number;
    bob: number;
    faceYaw: number;
    isPlayer: boolean;
    haulYaw: number;
  }
  const skinTones = [0xe8b48a, 0xc98e62, 0x8a5a3a, 0x6e452c, 0xd9a06e];
  const shirtCols = [0xb23a2e, 0x2e5e8c, 0xd9d2c0, 0x3a6e4f, 0x8c6a2e, 0x29434e, 0x954535];
  const bandCols = [0xb23a2e, 0xd9a441, 0x2e5e8c, 0x22242a, 0x3a6e4f, 0xd9d2c0, 0x6e2e2e, 0xb23a2e];

  function buildPirate(i: number, isPlayer: boolean): Pirate {
    const g = new THREE.Group();
    const skin = new THREE.MeshStandardMaterial({ color: skinTones[i % skinTones.length], roughness: 0.85 });
    const shirt = new THREE.MeshStandardMaterial({ color: isPlayer ? 0xe4dcc8 : shirtCols[i % shirtCols.length], roughness: 0.95 });
    const pants = new THREE.MeshStandardMaterial({ color: 0x3c332a, roughness: 1 });
    const band = new THREE.MeshStandardMaterial({ color: isPlayer ? 0xb23a2e : bandCols[i % bandCols.length], roughness: 0.9 });

    const legGeo = new THREE.BoxGeometry(0.16, 0.42, 0.16);
    legGeo.translate(0, -0.21, 0);
    const legL = new THREE.Mesh(legGeo, pants);
    legL.position.set(-0.11, 0.44, 0);
    const legR = new THREE.Mesh(legGeo, pants);
    legR.position.set(0.11, 0.44, 0);
    legL.castShadow = legR.castShadow = true;
    g.add(legL, legR);

    const torso = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.58, 0.3), shirt);
    torso.position.y = 0.74;
    torso.castShadow = true;
    g.add(torso);
    const belt = new THREE.Mesh(new THREE.BoxGeometry(0.52, 0.1, 0.32), new THREE.MeshStandardMaterial({ color: 0x241609, roughness: 0.8 }));
    belt.position.y = 0.5;
    g.add(belt);
    const buckle = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.08, 0.03), new THREE.MeshStandardMaterial({ color: 0xe8b34b, metalness: 0.8, roughness: 0.3 }));
    buckle.position.set(0, 0.5, 0.17);
    g.add(buckle);

    const armGeo = new THREE.BoxGeometry(0.13, 0.46, 0.13);
    armGeo.translate(0, -0.2, 0);
    const armL = new THREE.Mesh(armGeo, shirt);
    armL.position.set(-0.33, 1.0, 0);
    const armR = new THREE.Mesh(armGeo, shirt);
    armR.position.set(0.33, 1.0, 0);
    armL.castShadow = armR.castShadow = true;
    g.add(armL, armR);

    const head = new THREE.Mesh(new THREE.SphereGeometry(0.2, 12, 10), skin);
    head.position.y = 1.26;
    head.castShadow = true;
    g.add(head);
    const bandana = new THREE.Mesh(new THREE.SphereGeometry(0.215, 12, 6, 0, Math.PI * 2, 0, Math.PI * 0.52), band);
    bandana.position.y = 1.28;
    g.add(bandana);
    const knot = new THREE.Mesh(new THREE.SphereGeometry(0.06, 6, 5), band);
    knot.position.set(0, 1.33, -0.2);
    g.add(knot);
    if (i % 3 === 1) {
      const patch = new THREE.Mesh(new THREE.CircleGeometry(0.055, 8), new THREE.MeshStandardMaterial({ color: 0x111111 }));
      patch.position.set(0.085, 1.27, 0.175);
      g.add(patch);
    }
    if (i % 4 === 2) {
      const beard = new THREE.Mesh(new THREE.ConeGeometry(0.13, 0.2, 7), new THREE.MeshStandardMaterial({ color: 0x2c1c10, roughness: 1 }));
      beard.position.set(0, 1.08, 0.09);
      beard.rotation.x = Math.PI + 0.25;
      g.add(beard);
    }
    if (i === 4) {
      // parrot pal
      const body = new THREE.Mesh(new THREE.SphereGeometry(0.09, 8, 6), new THREE.MeshStandardMaterial({ color: 0x3fae4e }));
      body.position.set(-0.36, 1.16, 0);
      body.scale.set(1, 1.25, 1);
      g.add(body);
      const beak = new THREE.Mesh(new THREE.ConeGeometry(0.035, 0.08, 5), new THREE.MeshStandardMaterial({ color: 0xe8b34b }));
      beak.position.set(-0.36, 1.16, 0.11);
      beak.rotation.x = Math.PI / 2;
      g.add(beak);
    }

    const mop = new THREE.Group();
    const stick = new THREE.Mesh(new THREE.CylinderGeometry(0.028, 0.028, 1.0, 5), woodMidMat);
    stick.position.y = -0.5;
    mop.add(stick);
    const headMop = new THREE.Mesh(new THREE.ConeGeometry(0.12, 0.3, 7), new THREE.MeshStandardMaterial({ color: 0xc9b98e, roughness: 1 }));
    headMop.position.y = -1.05;
    headMop.rotation.x = Math.PI;
    mop.add(headMop);
    mop.visible = false;
    armR.add(mop);
    mop.position.set(0, -0.42, 0.05);

    let ring: THREE.Mesh | undefined;
    if (isPlayer) {
      ring = new THREE.Mesh(
        new THREE.TorusGeometry(0.45, 0.035, 6, 24),
        new THREE.MeshStandardMaterial({ color: 0x7a5a10, emissive: 0xe8b34b, emissiveIntensity: 1.4 })
      );
      ring.rotation.x = Math.PI / 2;
      ring.position.y = 0.04;
      g.add(ring);
    }

    g.position.set(lerp(-3, 4, Math.random()), 0, lerp(-1.8, 1.8, Math.random()));
    [g.position.x, g.position.z] = clampToDeck(g.position.x, g.position.z);
    ship.add(g);
    return {
      g, legL, legR, armL, armR, mop, ring,
      phase: Math.random() * 10, state: "idle", target: new THREE.Vector3(),
      timer: 0.5 + Math.random(), vy: 0, jumpY: 0, bob: 0, faceYaw: Math.random() * 6.28,
      isPlayer, haulYaw: 0,
    };
  }

  const crewNames = ["One-Eyed Pete", "Barnacle Bess", "Salt-Tooth Sal", "Powder-Monkey Ned", "Cutlass Kate", "Groggy Gus", "Mop-Hand Mo"];
  const npcs: Pirate[] = [];
  for (let i = 0; i < 7; i++) npcs.push(buildPirate(i, false));
  const player = buildPirate(7, true);
  player.g.position.set(-1.2, 0, 0.6);

  const ropeSpots = [
    new THREE.Vector3(3.0, 0, 2.0), new THREE.Vector3(3.0, 0, -2.0),
    new THREE.Vector3(-0.8, 0, 2.15), new THREE.Vector3(-0.8, 0, -2.15),
  ];

  function randomDeckPoint(): THREE.Vector3 {
    const x = lerp(-4.3, 4.5, Math.random());
    const w = hw(x) - 0.7;
    return new THREE.Vector3(x, 0, lerp(-w, w, Math.random()));
  }

  function pickTask(p: Pirate) {
    const r = Math.random();
    if (r < 0.4) {
      p.state = "run";
      p.target.copy(randomDeckPoint());
      (p as unknown as { nextTask: string }).nextTask = "swab";
    } else if (r < 0.65) {
      p.state = "run";
      const spot = ropeSpots[(Math.random() * ropeSpots.length) | 0];
      p.target.copy(spot).add(new THREE.Vector3(lerp(-0.4, 0.4, Math.random()), 0, lerp(-0.4, 0.4, Math.random())));
      (p as unknown as { nextTask: string }).nextTask = "haul";
    } else if (r < 0.85) {
      p.state = "run";
      p.target.copy(randomDeckPoint());
      (p as unknown as { nextTask: string }).nextTask = "idle";
    } else {
      p.state = "idle";
      p.timer = 1.2 + Math.random() * 2;
    }
  }

  /* --------------------------- floating targets ------------------------- */
  interface Barrel {
    g: THREE.Group;
    angle: number;
    radius: number;
    dir: number;
    alive: boolean;
    respawn: number;
    y: number;
  }
  const barrels: Barrel[] = [];
  {
    const bMat = new THREE.MeshStandardMaterial({ map: barrelTexture(), roughness: 0.88 });
    const poleMat = new THREE.MeshStandardMaterial({ color: 0x4a2c15, roughness: 1 });
    const flagMat = new THREE.MeshStandardMaterial({ color: 0xc1362a, side: THREE.DoubleSide, roughness: 0.9 });
    for (let i = 0; i < 7; i++) {
      const g = new THREE.Group();
      const body = new THREE.Mesh(new THREE.CylinderGeometry(0.48, 0.48, 1.05, 10), bMat);
      body.position.y = 0.1;
      g.add(body);
      const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.035, 1.6, 5), poleMat);
      pole.position.y = 1.3;
      g.add(pole);
      const fl = new THREE.Mesh(new THREE.PlaneGeometry(0.6, 0.34), flagMat);
      fl.position.set(0.3, 1.9, 0);
      g.add(fl);
      scene.add(g);
      barrels.push({
        g, angle: (i / 7) * Math.PI * 2 + Math.random(), radius: 17 + Math.random() * 17,
        dir: Math.random() > 0.5 ? 1 : -1, alive: true, respawn: 0, y: 0,
      });
    }
  }
  function respawnBarrel(b: Barrel) {
    b.angle = Math.random() * Math.PI * 2;
    b.radius = 17 + Math.random() * 17;
    b.alive = true;
    b.g.visible = true;
  }

  /* ---------------------------- particles ------------------------------- */
  const texSmoke = smokeTexture();
  const texSplash = splashTexture();
  const texShard = shardTexture();
  interface Particle {
    sp: THREE.Sprite;
    vel: THREE.Vector3;
    life: number; maxLife: number;
    grow: number; grav: number; drag: number;
    spin: number;
    active: boolean;
  }
  const particles: Particle[] = [];
  const pGeoMats: Record<string, THREE.SpriteMaterial> = {};
  function pMat(key: string, map: THREE.Texture) {
    if (!pGeoMats[key]) {
      pGeoMats[key] = new THREE.SpriteMaterial({
        map, color: 0xffffff, transparent: true, depthWrite: false,
      });
    }
    return pGeoMats[key].clone();
  }
  for (let i = 0; i < 240; i++) {
    const sp = new THREE.Sprite(pMat("smoke", texSmoke));
    sp.visible = false;
    scene.add(sp);
    particles.push({ sp, vel: new THREE.Vector3(), life: 0, maxLife: 1, grow: 0, grav: 0, drag: 0, spin: 0, active: false });
  }
  function spawnP(kind: "smoke" | "splash" | "shard" | "puff", pos: THREE.Vector3, vel: THREE.Vector3, opts: Partial<{ life: number; size: number; grow: number; grav: number; color: number; drag: number }> = {}) {
    const p = particles.find((q) => !q.active);
    if (!p) return;
    const map = kind === "smoke" || kind === "puff" ? texSmoke : kind === "splash" ? texSplash : texShard;
    const mat = pMat(kind, map);
    mat.color.setHex(opts.color ?? (kind === "splash" ? 0xe8f6f2 : kind === "shard" ? 0xffffff : 0xd8d8d8));
    p.sp.material = mat;
    p.sp.position.copy(pos);
    p.vel.copy(vel);
    p.maxLife = p.life = opts.life ?? 1;
    const s = opts.size ?? 0.6;
    p.sp.scale.set(s, s, 1);
    p.grow = opts.grow ?? 0.8;
    p.grav = opts.grav ?? 0;
    p.drag = opts.drag ?? 0;
    p.spin = kind === "shard" ? (Math.random() - 0.5) * 10 : (Math.random() - 0.5) * 1.2;
    p.sp.material.opacity = kind === "smoke" ? 0.65 : 0.95;
    p.sp.visible = true;
    p.active = true;
  }
  function burst(kind: "smoke" | "splash" | "shard", pos: THREE.Vector3, n: number, speed: number, up: number, opts: Partial<{ life: number; size: number; grow: number; grav: number; color: number }> = {}) {
    for (let i = 0; i < n; i++) {
      const v = new THREE.Vector3((Math.random() - 0.5) * 2, Math.random() * up, (Math.random() - 0.5) * 2).normalize().multiplyScalar(speed * (0.5 + Math.random() * 0.7));
      v.y = Math.abs(v.y) * (0.6 + Math.random());
      spawnP(kind, pos, v, opts);
    }
  }

  /* splash rings */
  const rings: { m: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial>; life: number; maxLife: number }[] = [];
  const ringMatBase = new THREE.MeshBasicMaterial({ map: ringTexture(), transparent: true, depthWrite: false, color: 0xdff4ee, side: THREE.DoubleSide });
  for (let i = 0; i < 6; i++) {
    const m = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), ringMatBase.clone());
    m.rotation.x = -Math.PI / 2;
    m.visible = false;
    scene.add(m);
    rings.push({ m, life: 0, maxLife: 0.9 });
  }
  function spawnRing(pos: THREE.Vector3) {
    const r = rings.find((q) => q.life <= 0);
    if (!r) return;
    r.m.visible = true;
    r.m.position.set(pos.x, pos.y + 0.12, pos.z);
    r.life = r.maxLife = 0.9;
  }

  /* score popups */
  const popups: { sp: THREE.Sprite; life: number }[] = [];
  function popup(text: string, pos: THREE.Vector3, color = "#ffd98a") {
    const c = document.createElement("canvas");
    c.width = 256; c.height = 96;
    const g = c.getContext("2d")!;
    g.font = '64px "Pirata One", Georgia, serif';
    g.textAlign = "center";
    g.textBaseline = "middle";
    g.lineWidth = 10;
    g.strokeStyle = "#2b1608";
    g.strokeText(text, 128, 52);
    g.fillStyle = color;
    g.fillText(text, 128, 52);
    const t = new THREE.CanvasTexture(c);
    t.colorSpace = THREE.SRGBColorSpace;
    const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: t, transparent: true, depthWrite: false }));
    sp.position.copy(pos).add(new THREE.Vector3(0, 1.4, 0));
    sp.scale.set(3.4, 1.28, 1);
    scene.add(sp);
    popups.push({ sp, life: 1.4 });
  }

  /* ------------------------------ reticle ------------------------------- */
  const reticle = new THREE.Group();
  {
    const r1 = new THREE.Mesh(
      new THREE.TorusGeometry(0.85, 0.05, 6, 28),
      new THREE.MeshBasicMaterial({ color: 0xe8b34b, transparent: true, opacity: 0.9 })
    );
    r1.rotation.x = Math.PI / 2;
    const dot = new THREE.Mesh(new THREE.SphereGeometry(0.12, 8, 6), new THREE.MeshBasicMaterial({ color: 0xe8b34b }));
    reticle.add(r1, dot);
    reticle.visible = false;
    scene.add(reticle);
  }
  const reticlePos = new THREE.Vector3(14, 0, 10);
  const aimPoint = new THREE.Vector3(14, 0, 10);

  /* firing-arc fan projected on the water for the armed gun */
  const fanMesh = (() => {
    const shape = new THREE.Shape();
    shape.moveTo(0, 0);
    shape.absarc(0, 0, 44, -CANNON_TRAVERSE - Math.PI / 2, CANNON_TRAVERSE - Math.PI / 2, false);
    shape.closePath();
    const g = new THREE.ShapeGeometry(shape, 28);
    g.rotateX(-Math.PI / 2); // fan now opens toward local +Z (broadside of a starboard gun)
    const m = new THREE.Mesh(
      g,
      new THREE.MeshBasicMaterial({
        color: 0xe8b34b, transparent: true, opacity: 0.1, side: THREE.DoubleSide,
        depthWrite: false, blending: THREE.AdditiveBlending,
      })
    );
    m.visible = false;
    scene.add(m);
    return m;
  })();

  /* ------------------------------- state -------------------------------- */
  let sailing = false;
  let gold = 0;
  let hits = 0;
  let shots = 0;
  let streak = 0;
  let best = 0;
  let powder = 100;
  let rallyCd = 0;
  let armedCannon: Cannon | null = null;
  let toastCd = 0;
  let gullT = 6;
  let creakT = 4;
  let hudAcc = 0;
  let time = 0;
  let disposed = false;
  let rafId = 0;

  const keys = new Set<string>();
  const mouse = new THREE.Vector2(0, 0);
  let orbitDrag = false;
  let ldrag = false;
  let moved = false;
  let downX = 0;
  let downY = 0;
  let lastPX = 0;
  let lastPY = 0;

  const raycaster = new THREE.Raycaster();
  const planeY0 = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
  const tmpV = new THREE.Vector3();
  const tmpV2 = new THREE.Vector3();
  const tmpV3 = new THREE.Vector3();

  function toast(msg: string, kind: ToastMsg["kind"]) {
    if (toastCd > 0 && kind !== "gold") return;
    toastCd = 1.1;
    onToast({ msg, kind });
  }

  /* ------------------------------ firing -------------------------------- */
  function fireCannon(c: Cannon, aim: THREE.Vector3) {
    const mw = c.muzzle.getWorldPosition(tmpV).clone();
    const dx = aim.x - mw.x;
    const dz = aim.z - mw.z;
    const hd = Math.max(Math.hypot(dx, dz), 0.001);
    const d = clamp(hd, 4, 46);
    const theta = elevFor(d, mw.y - aim.y);
    const v = 30;
    const nx = dx / hd;
    const nz = dz / hd;
    const jit = 0.012;
    const vel = new THREE.Vector3(
      nx * Math.cos(theta) * v + (Math.random() - 0.5) * jit * v,
      Math.sin(theta) * v,
      nz * Math.cos(theta) * v + (Math.random() - 0.5) * jit * v
    );
    const ball = newCannonball();
    ball.position.copy(mw);
    balls.push({ mesh: ball, vel, alive: true, trailT: 0 });
    c.cooldown = 1.5;
    c.recoil = 1;
    c.flashT = 0.1;
    c.elev = theta;
    // yaw toward aim (carriage can only traverse its arc)
    const baseYaw = c.side > 0 ? 0 : Math.PI;
    const worldYaw = Math.atan2(dx, dz);
    c.yawTarget = clamp(angDelta(worldYaw, baseYaw), -CANNON_TRAVERSE, CANNON_TRAVERSE);
    shots++;
    powder = Math.max(0, powder - 34);
    shake = Math.min(shake + 0.5, 0.8);
    sfx.boom();
    burst("smoke", mw.clone().addScaledVector(vel.clone().normalize(), 0.6), 14, 3.4, 0.9, { life: 1.3, size: 0.7, grow: 1.6, color: 0xcfcfcf });
    toastCd = Math.min(toastCd, 0.2);
  }

  function tryFire() {
    if (!sailing) return;
    const c = armedCannon;
    if (!c) {
      sfx.dry();
      toast("No cannon in reach — sidle up to the rails!", "warn");
      return;
    }
    if (c.cooldown > 0) {
      sfx.dry();
      toast("Still ramming the last ball home…", "warn");
      return;
    }
    if (powder < 34) {
      sfx.dry();
      toast("The powder is wet! Give it a moment.", "warn");
      return;
    }
    if (!c.inCone) {
      sfx.dry();
      toast("That piece won't train so far — bear off, or man another gun!", "warn");
      return;
    }
    fireCannon(c, aimPoint.clone());
  }

  /* ---------------------------- cannonballs ----------------------------- */
  const ballGeo = new THREE.SphereGeometry(0.22, 10, 8);
  const ballMat = new THREE.MeshStandardMaterial({ color: 0x1d1e22, metalness: 0.75, roughness: 0.35, emissive: 0x2a160a, emissiveIntensity: 0.6 });
  interface Ball { mesh: THREE.Mesh; vel: THREE.Vector3; alive: boolean; trailT: number }
  const balls: Ball[] = [];
  function newCannonball() {
    const m = new THREE.Mesh(ballGeo, ballMat);
    scene.add(m);
    return m;
  }
  function splashAt(pos: THREE.Vector3) {
    sfx.splash();
    burst("splash", pos, 16, 3.2, 3.4, { life: 0.75, size: 0.55, grow: 0.7, grav: -13, color: 0xeafaf5 });
    spawnRing(pos);
    streak = 0;
  }

  /* ------------------------------ input --------------------------------- */
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.repeat) return;
    keys.add(e.code);
    if (e.code === "Space") {
      e.preventDefault();
      tryFire();
    }
    if (e.code === "KeyR" && sailing && rallyCd <= 0) {
      rallyCd = 6;
      sfx.cheer();
      toast(`${crewNames[(Math.random() * crewNames.length) | 0]} raises a grog — yo-ho-ho!`, "info");
      for (const p of [...npcs, player]) {
        p.state = "cheer";
        p.timer = 1.3 + Math.random() * 0.5;
        p.vy = 3.4 + Math.random() * 1.2;
        p.mop.visible = false;
      }
    }
  };
  const onKeyUp = (e: KeyboardEvent) => keys.delete(e.code);
  const onPointerMove = (e: PointerEvent) => {
    const r = canvas.getBoundingClientRect();
    mouse.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
    if (orbitDrag || ldrag) {
      if (Math.abs(e.clientX - downX) + Math.abs(e.clientY - downY) > 7) moved = true;
      if (moved) {
        camYaw -= (e.clientX - lastPX) * 0.0055;
        camPitch = clamp(camPitch + (e.clientY - lastPY) * 0.0042, 0.14, 1.25);
      }
      lastPX = e.clientX;
      lastPY = e.clientY;
    }
  };
  const onPointerDown = (e: PointerEvent) => {
    try {
      canvas.setPointerCapture(e.pointerId);
    } catch {
      /* pointer capture unsupported — drag still works over the canvas */
    }
    if (e.button === 2 || e.button === 1) orbitDrag = true;
    else if (e.button === 0) ldrag = true;
    downX = lastPX = e.clientX;
    downY = lastPY = e.clientY;
    moved = false;
  };
  const onPointerUp = (e: PointerEvent) => {
    if (e.button === 2 || e.button === 1) orbitDrag = false;
    if (e.button === 0) {
      if (!moved) tryFire();
      ldrag = false;
    }
  };
  const onWheel = (e: WheelEvent) => {
    camDist = clamp(camDist + e.deltaY * 0.012, 9, 26);
  };
  const onCtx = (e: Event) => e.preventDefault();
  const onResize = () => {
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
  };
  window.addEventListener("keydown", onKeyDown);
  window.addEventListener("keyup", onKeyUp);
  window.addEventListener("resize", onResize);
  canvas.addEventListener("pointermove", onPointerMove);
  canvas.addEventListener("pointerdown", onPointerDown);
  window.addEventListener("pointerup", onPointerUp);
  canvas.addEventListener("wheel", onWheel, { passive: true });
  canvas.addEventListener("contextmenu", onCtx);

  /* --------------------------- crew animation --------------------------- */
  const playerPos = player.g.position;

  function updateCrew(dt: number) {
    // player cheer jump physics (rally)
    if (player.state === "cheer") {
      player.timer -= dt;
      player.vy -= 10.5 * dt;
      player.jumpY += player.vy * dt;
      if (player.jumpY <= 0) {
        player.jumpY = 0;
        player.vy = player.timer > 0 ? 2.6 : 0;
      }
      player.armL.rotation.z = 2.6 + Math.sin(time * 12) * 0.25;
      player.armR.rotation.z = -2.6 - Math.sin(time * 12 + 1) * 0.25;
      player.armL.rotation.x = player.armR.rotation.x = 0;
      if (player.timer <= 0 && player.jumpY === 0) player.state = "idle";
    }
    // player movement
    let mx = 0;
    let mz = 0;
    if (keys.has("KeyW") || keys.has("ArrowUp")) mz -= 1;
    if (keys.has("KeyS") || keys.has("ArrowDown")) mz += 1;
    if (keys.has("KeyA") || keys.has("ArrowLeft")) mx -= 1;
    if (keys.has("KeyD") || keys.has("ArrowRight")) mx += 1;
    const sprint = keys.has("ShiftLeft") || keys.has("ShiftRight");
    let pSpeed = 0;
    if (sailing && (mx !== 0 || mz !== 0)) {
      const fwd = tmpV.set(-Math.sin(camYaw), 0, -Math.cos(camYaw));
      const rgt = tmpV2.set(-fwd.z, 0, fwd.x);
      tmpV3.copy(fwd).multiplyScalar(-mz).addScaledVector(rgt, mx).normalize();
      pSpeed = sprint ? 6.2 : 4.2;
      playerPos.x += tmpV3.x * pSpeed * dt;
      playerPos.z += tmpV3.z * pSpeed * dt;
      const want = Math.atan2(tmpV3.x, tmpV3.z);
      player.faceYaw = lerpAngle(player.faceYaw, want, Math.min(1, dt * 12));
    }
    player.g.rotation.y = player.faceYaw;
    [playerPos.x, playerPos.z] = clampToDeck(playerPos.x, playerPos.z);
    player.phase += pSpeed * dt * 2.4;
    animatePirate(player, dt, pSpeed);
    player.g.position.y = deckY(playerPos.x) + player.jumpY + player.bob;
    if (player.ring) {
      const s = 1 + Math.sin(time * 5) * 0.08;
      player.ring.scale.set(s, s, 1);
    }

    // NPCs
    for (const p of npcs) {
      const pos = p.g.position;
      if (p.state === "cheer") {
        p.timer -= dt;
        p.vy -= 10.5 * dt;
        p.jumpY += p.vy * dt;
        if (p.jumpY <= 0) {
          p.jumpY = 0;
          p.vy = p.timer > 0 ? 2.6 : 0;
        }
        p.armL.rotation.z = 2.6 + Math.sin(time * 12) * 0.25;
        p.armR.rotation.z = -2.6 - Math.sin(time * 12 + 1) * 0.25;
        p.armL.rotation.x = p.armR.rotation.x = 0;
        p.g.rotation.x = 0;
        if (p.timer <= 0 && p.jumpY === 0) pickTask(p);
        p.g.position.y = deckY(pos.x) + p.jumpY;
        continue;
      }
      let speed = 0;
      if (p.state === "run") {
        tmpV.copy(p.target).sub(pos);
        tmpV.y = 0;
        const dist = tmpV.length();
        if (dist < 0.28) {
          const next = (p as unknown as { nextTask?: string }).nextTask ?? "idle";
          if (next === "swab") {
            p.state = "swab";
            p.timer = 2.6 + Math.random() * 2.4;
            p.mop.visible = true;
          } else if (next === "haul") {
            p.state = "haul";
            p.timer = 2.4 + Math.random() * 2;
            p.haulYaw = Math.atan2(p.target.x - pos.x, -pos.z || 0.01);
          } else {
            p.state = "idle";
            p.timer = 1 + Math.random() * 1.8;
          }
        } else {
          tmpV.normalize();
          speed = 3.4;
          pos.x += tmpV.x * speed * dt;
          pos.z += tmpV.z * speed * dt;
          [pos.x, pos.z] = clampToDeck(pos.x, pos.z);
          p.faceYaw = lerpAngle(p.faceYaw, Math.atan2(tmpV.x, tmpV.z), Math.min(1, dt * 10));
        }
      } else if (p.state === "swab") {
        p.timer -= dt;
        p.faceYaw += Math.sin(time * 3.4 + p.phase) * dt * 1.6;
        if (p.timer <= 0) {
          p.mop.visible = false;
          pickTask(p);
        }
      } else if (p.state === "haul") {
        p.timer -= dt;
        if (p.timer <= 0) pickTask(p);
      } else if (p.state === "idle") {
        p.timer -= dt;
        p.faceYaw += Math.sin(time * 0.9 + p.phase) * dt * 0.5;
        if (p.timer <= 0) pickTask(p);
      }
      p.g.rotation.y = p.faceYaw;
      p.phase += speed * dt * 2.4;
      animatePirate(p, dt, speed);
      p.g.position.y = deckY(pos.x) + p.jumpY + p.bob;
    }

    // gentle separation so the deck never stacks pirates
    const all = [...npcs, player];
    for (let i = 0; i < all.length; i++) {
      for (let j = i + 1; j < all.length; j++) {
        const a = all[i].g.position;
        const b = all[j].g.position;
        const dx = b.x - a.x;
        const dz = b.z - a.z;
        const d2 = dx * dx + dz * dz;
        if (d2 < 0.55 && d2 > 0.0001) {
          const d = Math.sqrt(d2);
          const push = (0.74 - d) * 0.5;
          const nx = dx / d;
          const nz = dz / d;
          a.x -= nx * push; a.z -= nz * push;
          b.x += nx * push; b.z += nz * push;
        }
      }
    }
    for (const q of all) {
      const pos = q.g.position;
      [pos.x, pos.z] = clampToDeck(pos.x, pos.z);
    }
  }

  function animatePirate(p: Pirate, dt: number, speed: number) {
    const swing = speed > 0.1 ? Math.sin(p.phase) * 0.85 : 0;
    p.legL.rotation.x = lerp(p.legL.rotation.x, swing, Math.min(1, dt * 14));
    p.legR.rotation.x = lerp(p.legR.rotation.x, -swing, Math.min(1, dt * 14));
    if (p.state === "swab") {
      p.g.rotation.x = lerp(p.g.rotation.x, 0.34, dt * 8);
      p.armR.rotation.x = lerp(p.armR.rotation.x, -0.95, dt * 8);
      p.armR.rotation.z = Math.sin(time * 5 + p.phase) * 0.45;
      p.armL.rotation.x = lerp(p.armL.rotation.x, 0.25, dt * 8);
      p.armL.rotation.z = lerp(p.armL.rotation.z, 0.12, dt * 8);
    } else if (p.state === "haul") {
      p.g.rotation.x = lerp(p.g.rotation.x, -0.3 + Math.sin(time * 3.2 + p.phase) * 0.09, dt * 8);
      p.g.rotation.y = p.haulYaw;
      p.armL.rotation.x = p.armR.rotation.x = -2.5 + Math.sin(time * 3.2 + p.phase) * 0.35;
      p.armL.rotation.z = lerp(p.armL.rotation.z, 0.3, dt * 8);
      p.armR.rotation.z = lerp(p.armR.rotation.z, -0.3, dt * 8);
    } else if (p.state === "cheer") {
      p.g.rotation.x = lerp(p.g.rotation.x, 0, dt * 8);
    } else {
      p.g.rotation.x = lerp(p.g.rotation.x, speed > 0.1 ? 0.1 : 0, dt * 8);
      const armSwing = speed > 0.1 ? -swing * 0.6 : 0;
      p.armL.rotation.x = lerp(p.armL.rotation.x, armSwing, Math.min(1, dt * 12));
      p.armR.rotation.x = lerp(p.armR.rotation.x, -armSwing, Math.min(1, dt * 12));
      p.armL.rotation.z = lerp(p.armL.rotation.z, speed > 0.1 ? 0.15 : 0.05, dt * 8);
      p.armR.rotation.z = lerp(p.armR.rotation.z, speed > 0.1 ? -0.15 : -0.05, dt * 8);
    }
    // breathing / running bob (applied on top of deck height by the caller)
    p.bob = speed > 0.1 ? Math.abs(Math.sin(p.phase)) * 0.05 : Math.sin(time * 2 + p.phase) * 0.008;
  }

  /* ------------------------------ main loop ----------------------------- */
  const clock = new THREE.Clock();
  const hudSnapshot: HudState = { gold: 0, hits: 0, shots: 0, streak: 0, best: 0, powder: 100, armed: false, inCone: false, sailing: false, windDeg: 0 };

  function loop() {
    if (disposed) return;
    rafId = requestAnimationFrame(loop);
    const dt = Math.min(clock.getDelta(), 0.05);
    time += dt;
    toastCd -= dt;
    rallyCd -= dt;

    /* ocean + ambience */
    oceanMat.uniforms.uTime.value = time;
    oceanMat.uniforms.uCam.value.copy(camera.position);
    for (const c of clouds) {
      c.position.x += dt * 1.1;
      if (c.position.x > 320) c.position.x = -320;
    }
    gullT -= dt;
    if (gullT < 0) {
      gullT = 8 + Math.random() * 9;
      sfx.gull();
    }
    creakT -= dt;
    if (creakT < 0 && sailing) {
      creakT = 6 + Math.random() * 8;
      sfx.creak();
    }

    /* ship motion on the swell */
    ship.position.y = waveH(0, 0, time) * 0.55 + 0.2;
    ship.rotation.x = ((waveH(0, 3, time) - waveH(0, -3, time)) / 6) * 0.5;
    ship.rotation.z = ((waveH(-4, 0, time) - waveH(4, 0, time)) / 8) * 0.5;
    wheelSpin[0].rotation.z += dt * 0.6;

    /* sails & flag flutter */
    for (const s of sails) {
      const pos = s.mesh.geometry.attributes.position as THREE.BufferAttribute;
      for (let i = 0; i < pos.count; i++) {
        const bx = s.base[i * 3];
        const by = s.base[i * 3 + 1];
        const u = (bx + s.w / 2) / s.w;
        const yN = (by + s.h / 2) / s.h;
        const bulge = Math.sin(u * Math.PI);
        const z = bulge * (0.5 + 0.3 * Math.sin(time * 1.4 + s.phase + by * 0.9)) * (0.45 + 0.55 * yN)
          + (yN < 0.3 ? Math.sin(time * 6 + bx * 3 + s.phase) * 0.07 * (0.3 - yN) : 0);
        pos.setZ(i, z);
      }
      pos.needsUpdate = true;
      s.mesh.geometry.computeVertexNormals();
    }
    {
      const pos = flagMesh.geometry.attributes.position as THREE.BufferAttribute;
      for (let i = 0; i < pos.count; i++) {
        const bx = flagBase[i * 3];
        const u = bx / 2;
        pos.setZ(i, Math.sin(u * 4.2 - time * 7) * 0.2 * u);
      }
      pos.needsUpdate = true;
      flagMesh.geometry.computeVertexNormals();
    }

    updateCrew(dt);

    /* barrels drifting on the swell */
    for (const b of barrels) {
      if (!b.alive) {
        b.respawn -= dt;
        if (b.respawn <= 0) respawnBarrel(b);
        continue;
      }
      b.angle += dt * 0.028 * b.dir;
      const x = Math.cos(b.angle) * b.radius;
      const z = Math.sin(b.angle) * b.radius;
      b.y = waveH(x, z, time) + 0.28;
      b.g.position.set(x, b.y, z);
      const tx = (waveH(x + 0.7, z, time) - waveH(x - 0.7, z, time)) / 1.4;
      const tz = (waveH(x, z + 0.7, time) - waveH(x, z - 0.7, time)) / 1.4;
      b.g.rotation.z = tx * 0.5;
      b.g.rotation.x = -tz * 0.5;
    }

    /* aim + nearest cannon */
    armedCannon = null;
    if (sailing) {
      raycaster.setFromCamera(mouse, camera);
      // hold the aim steady while the camera is being swung around
      const hit = orbitDrag || ldrag ? null : raycaster.ray.intersectPlane(planeY0, tmpV);
      if (hit) {
        const pw = player.g.getWorldPosition(tmpV2);
        tmpV.sub(pw);
        tmpV.y = 0;
        let len = tmpV.length();
        if (len > 46) {
          tmpV.multiplyScalar(46 / len);
          len = 46;
        }
        if (len < 5 && len > 0.01) tmpV.multiplyScalar(5 / len);
        aimPoint.copy(pw).add(tmpV);
      }
      let bestD = 3.4;
      for (const c of cannons) {
        const d = Math.hypot(c.localPos.x - playerPos.x, c.localPos.z - playerPos.z);
        if (d < bestD) {
          bestD = d;
          armedCannon = c;
        }
      }
    }

    /* cannons: track targets, recoil, flash */
    for (const c of cannons) {
      c.cooldown = Math.max(0, c.cooldown - dt);
      c.recoil = Math.max(0, c.recoil - dt * 2.6);
      c.flashT = Math.max(0, c.flashT - dt);
      c.flash.material.opacity = c.flashT > 0 ? c.flashT / 0.1 : 0;
      c.pitchG.position.z = -0.42 * c.recoil;
      if (c === armedCannon) {
        const aw = c.anchor.getWorldPosition(tmpV3);
        const dx = aimPoint.x - aw.x;
        const dz = aimPoint.z - aw.z;
        const d = Math.hypot(dx, dz);
        const baseYaw = c.side > 0 ? 0 : Math.PI;
        const delta = angDelta(Math.atan2(dx, dz), baseYaw);
        c.inCone = Math.abs(delta) <= CANNON_TRAVERSE + 0.08;
        c.yawTarget = clamp(delta, -CANNON_TRAVERSE, CANNON_TRAVERSE);
        c.elev = elevFor(clamp(d, 4, 46), aw.y);
        c.barrelMat.emissive.setHex(c.inCone ? 0xe8b34b : 0xc8502e);
        c.barrelMat.emissiveIntensity = 0.22 + Math.sin(time * 6) * 0.12;
      } else {
        // idle: lazily track the nearest target barrel that lies inside this gun's arc
        const baseYaw = c.side > 0 ? 0 : Math.PI;
        let bd = Infinity;
        let bdelta = 0;
        for (const b of barrels) {
          if (!b.alive || Math.sign(b.g.position.z) !== c.side) continue;
          const delta = angDelta(Math.atan2(b.g.position.x - c.localPos.x, b.g.position.z - c.localPos.z), baseYaw);
          if (Math.abs(delta) > CANNON_TRAVERSE) continue;
          const d = Math.hypot(b.g.position.x - c.localPos.x, b.g.position.z - c.localPos.z);
          if (d < bd) {
            bd = d;
            bdelta = delta;
          }
        }
        if (bd < Infinity) c.yawTarget = clamp(bdelta, -CANNON_TRAVERSE, CANNON_TRAVERSE);
        c.elev = lerp(c.elev, 0.16, dt * 2);
        c.barrelMat.emissiveIntensity = Math.max(0, c.barrelMat.emissiveIntensity - dt * 2);
      }
      c.yawG.rotation.y = lerpAngle(c.yawG.rotation.y, c.yawTarget, Math.min(1, dt * (c === armedCannon ? 9 : 1.6)));
      c.pitchG.rotation.x = lerp(c.pitchG.rotation.x, -c.elev, Math.min(1, dt * 7));
    }

    /* reticle */
    if (sailing) {
      reticle.visible = true;
      reticlePos.lerp(tmpV.set(aimPoint.x, waveH(aimPoint.x, aimPoint.z, time) + 0.16, aimPoint.z), Math.min(1, dt * 10));
      reticle.position.copy(reticlePos);
      // gold = locked and in arc · hot red = gun can't train that far · dull = no gun in reach
      const col = armedCannon ? (armedCannon.inCone ? 0xe8b34b : 0xff5a3c) : 0xb0503f;
      (reticle.children[0] as THREE.Mesh<THREE.TorusGeometry, THREE.MeshBasicMaterial>).material.color.setHex(col);
      (reticle.children[1] as THREE.Mesh<THREE.SphereGeometry, THREE.MeshBasicMaterial>).material.color.setHex(col);
      const s = 1 + Math.sin(time * 6) * 0.09;
      reticle.scale.setScalar(s);

      fanMesh.visible = !!armedCannon;
      if (armedCannon) {
        const aw = armedCannon.anchor.getWorldPosition(tmpV3);
        fanMesh.position.set(aw.x, waveH(aw.x, aw.z, time) + 0.42, aw.z);
        fanMesh.rotation.y = armedCannon.side > 0 ? 0 : Math.PI;
        (fanMesh.material as THREE.MeshBasicMaterial).color.setHex(armedCannon.inCone ? 0xe8b34b : 0xd8543e);
        (fanMesh.material as THREE.MeshBasicMaterial).opacity = 0.08 + Math.sin(time * 3) * 0.02;
      }
    } else {
      reticle.visible = false;
      fanMesh.visible = false;
    }

    /* cannonballs */
    for (let i = balls.length - 1; i >= 0; i--) {
      const b = balls[i];
      b.vel.y -= 20 * dt;
      b.mesh.position.addScaledVector(b.vel, dt);
      b.trailT -= dt;
      if (b.trailT <= 0) {
        b.trailT = 0.03;
        spawnP("puff", b.mesh.position, new THREE.Vector3(0, 0.3, 0), { life: 0.5, size: 0.3, grow: 0.5, color: 0x9a9a9a });
      }
      const p = b.mesh.position;
      let consumed = false;
      for (const bar of barrels) {
        if (!bar.alive) continue;
        const dx = p.x - bar.g.position.x;
        const dz = p.z - bar.g.position.z;
        if (dx * dx + dz * dz < 2.1 && Math.abs(p.y - bar.y) < 2.2) {
          bar.alive = false;
          bar.g.visible = false;
          bar.respawn = 7;
          streak++;
          best = Math.max(best, streak);
          hits++;
          const reward = 20 + streak * 5;
          gold += reward;
          sfx.coin();
          burst("shard", bar.g.position.clone().setY(bar.y + 0.6), 14, 4.5, 3.2, { life: 1.1, size: 0.4, grow: 0.1, grav: -12 });
          spawnRing(tmpV.set(bar.g.position.x, waveH(bar.g.position.x, bar.g.position.z, time), bar.g.position.z));
          popup(`+${reward}`, bar.g.position.clone().setY(bar.y + 0.8), streak > 1 ? "#ff9d5c" : "#ffd98a");
          if (streak > 1) popup(`streak ×${streak}`, bar.g.position.clone().setY(bar.y - 0.2), "#8ce0d2");
          toast(`Barrel smashed! +${reward} doubloons`, "gold");
          consumed = true;
          break;
        }
      }
      const wh = waveH(p.x, p.z, time);
      if (!consumed && p.y <= wh + 0.05) {
        splashAt(tmpV2.set(p.x, wh, p.z));
        consumed = true;
      }
      if (consumed || p.length() > 220) {
        scene.remove(b.mesh);
        balls.splice(i, 1);
      }
    }

    /* particles / rings / popups */
    for (const p of particles) {
      if (!p.active) continue;
      p.life -= dt;
      if (p.life <= 0) {
        p.active = false;
        p.sp.visible = false;
        continue;
      }
      p.vel.y += p.grav * dt;
      if (p.drag) p.vel.multiplyScalar(Math.max(0, 1 - p.drag * dt));
      p.sp.position.addScaledVector(p.vel, dt);
      const k = 1 - p.life / p.maxLife;
      const s = p.sp.scale.x + p.grow * dt;
      p.sp.scale.set(s, s, 1);
      p.sp.material.opacity = (1 - k) * (p.sp.material.opacity > 0.9 ? 0.95 : 0.65) * (p.life < 0.3 ? p.life / 0.3 : 1);
      p.sp.material.rotation += p.spin * dt;
    }
    for (const r of rings) {
      if (r.life <= 0) continue;
      r.life -= dt;
      const k = 1 - r.life / r.maxLife;
      const s = 1.2 + k * 7.5;
      r.m.scale.set(s, s, 1);
      r.m.material.opacity = (1 - k) * 0.85;
      if (r.life <= 0) r.m.visible = false;
    }
    for (let i = popups.length - 1; i >= 0; i--) {
      const pu = popups[i];
      pu.life -= dt;
      pu.sp.position.y += dt * 1.15;
      pu.sp.material.opacity = pu.life < 0.45 ? pu.life / 0.45 : 1;
      if (pu.life <= 0) {
        scene.remove(pu.sp);
        pu.sp.material.map?.dispose();
        pu.sp.material.dispose();
        popups.splice(i, 1);
      }
    }

    /* powder + camera */
    if (sailing) powder = Math.min(100, powder + dt * 9);

    const pw = player.g.getWorldPosition(tmpV);
    camFocus.lerp(tmpV2.set(pw.x, pw.y + 1.15, pw.z), Math.min(1, dt * 5.5));
    shake = Math.max(0, shake - dt * 1.6);
    const shX = (Math.random() - 0.5) * shake * 0.5;
    const shY = (Math.random() - 0.5) * shake * 0.5;
    camera.position.set(
      camFocus.x + Math.sin(camYaw) * Math.cos(camPitch) * camDist + shX,
      camFocus.y + Math.sin(camPitch) * camDist + shY,
      camFocus.z + Math.cos(camYaw) * Math.cos(camPitch) * camDist + shX
    );
    camera.lookAt(camFocus.x + shX * 0.4, camFocus.y + 0.4, camFocus.z);

    /* HUD throttle */
    hudAcc += dt;
    if (hudAcc > 0.12) {
      hudAcc = 0;
      hudSnapshot.gold = gold;
      hudSnapshot.hits = hits;
      hudSnapshot.shots = shots;
      hudSnapshot.streak = streak;
      hudSnapshot.best = best;
      hudSnapshot.powder = powder;
      hudSnapshot.armed = !!armedCannon;
      hudSnapshot.inCone = !!armedCannon && armedCannon.inCone;
      hudSnapshot.sailing = sailing;
      hudSnapshot.windDeg = Math.sin(time * 0.05) * 26 + 8;
      onHud({ ...hudSnapshot });
    }

    renderer.render(scene, camera);
  }
  onResize();
  loop();

  /* ------------------------------- API ---------------------------------- */
  return {
    setSailing(v: boolean) {
      if (v && !sailing) {
        sailing = true;
        toast("Salute! Show those barrels no mercy.", "info");
        // opening broadside
        for (const c of cannons) {
          if (c.localPos.x === 0.4) {
            const side = c.side;
            const aim = new THREE.Vector3(c.localPos.x + 4, 0, side * 26);
            setTimeout(() => {
              if (!disposed) {
                powder = 100;
                fireCannon(c, aim);
              }
            }, side > 0 ? 300 : 750);
          }
        }
      }
      sailing = v;
    },
    dispose() {
      disposed = true;
      cancelAnimationFrame(rafId);
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("resize", onResize);
      canvas.removeEventListener("pointermove", onPointerMove);
      canvas.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("pointerup", onPointerUp);
      canvas.removeEventListener("wheel", onWheel);
      canvas.removeEventListener("contextmenu", onCtx);
      scene.traverse((o) => {
        const m = o as THREE.Mesh;
        if (m.geometry) m.geometry.dispose();
        const mat = (m as THREE.Mesh).material as THREE.Material | THREE.Material[] | undefined;
        if (Array.isArray(mat)) mat.forEach((x) => x.dispose());
        else mat?.dispose();
      });
      renderer.dispose();
    },
  };
}
