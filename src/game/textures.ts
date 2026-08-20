import * as THREE from "three";

function cnv(w: number, h: number) {
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  return { c, g: c.getContext("2d")! };
}

function tex(c: HTMLCanvasElement, srgb = true) {
  const t = new THREE.CanvasTexture(c);
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}

function rand(a: number, b: number) {
  return a + Math.random() * (b - a);
}

/** Horizontal hull planks, dark weathered wood. */
export function hullTexture(): THREE.CanvasTexture {
  const { c, g } = cnv(256, 256);
  g.fillStyle = "#4a2e19";
  g.fillRect(0, 0, 256, 256);
  const row = 22;
  for (let y = 0; y < 256; y += row) {
    const shade = 0.82 + Math.random() * 0.3;
    g.fillStyle = `rgb(${(74 * shade) | 0},${(46 * shade) | 0},${(25 * shade) | 0})`;
    g.fillRect(0, y, 256, row - 3);
    g.fillStyle = "rgba(20,10,4,0.85)";
    g.fillRect(0, y + row - 3, 256, 3);
    // grain streaks
    for (let i = 0; i < 14; i++) {
      g.fillStyle = `rgba(30,16,6,${rand(0.08, 0.22)})`;
      g.fillRect(rand(0, 256), y + rand(2, row - 5), rand(18, 70), 1);
    }
    // bolt heads
    g.fillStyle = "rgba(15,15,18,0.9)";
    for (let x = 10; x < 256; x += 42) g.fillRect(x + (y % 2) * 20, y + 4, 3, 3);
  }
  const t = tex(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  return t;
}

/** Deck planks running along the ship's length. */
export function deckTexture(): THREE.CanvasTexture {
  const { c, g } = cnv(256, 256);
  g.fillStyle = "#8a5f33";
  g.fillRect(0, 0, 256, 256);
  const col = 26;
  for (let x = 0; x < 256; x += col) {
    const shade = 0.85 + Math.random() * 0.3;
    g.fillStyle = `rgb(${(138 * shade) | 0},${(95 * shade) | 0},${(51 * shade) | 0})`;
    g.fillRect(x, 0, col - 2, 256);
    g.fillStyle = "rgba(40,22,8,0.8)";
    g.fillRect(x + col - 2, 0, 2, 256);
    for (let i = 0; i < 10; i++) {
      g.fillStyle = `rgba(60,34,12,${rand(0.1, 0.25)})`;
      g.fillRect(x + rand(2, col - 6), rand(0, 256), 1, rand(20, 70));
    }
    // plank end seams, staggered
    g.fillStyle = "rgba(35,18,6,0.85)";
    const off = ((x / col) % 2) * 128;
    g.fillRect(x, (60 + off) % 256, col - 2, 2);
    g.fillRect(x, (190 + off) % 256, col - 2, 2);
  }
  const t = tex(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  return t;
}

/** Pale canvas sail with seams and a patched hole. */
export function sailTexture(): THREE.CanvasTexture {
  const { c, g } = cnv(256, 256);
  g.fillStyle = "#e7dcc2";
  g.fillRect(0, 0, 256, 256);
  // vertical seams
  for (let x = 0; x <= 256; x += 42) {
    g.strokeStyle = "rgba(120,100,66,0.55)";
    g.lineWidth = 2;
    g.beginPath();
    g.moveTo(x, 0);
    g.lineTo(x, 256);
    g.stroke();
  }
  // horizontal stitch lines
  for (let y = 20; y < 256; y += 34) {
    g.strokeStyle = "rgba(140,118,80,0.3)";
    g.setLineDash([4, 5]);
    g.beginPath();
    g.moveTo(0, y);
    g.lineTo(256, y);
    g.stroke();
    g.setLineDash([]);
  }
  // grime blotches
  for (let i = 0; i < 26; i++) {
    const r = rand(8, 34);
    const x = rand(0, 256);
    const y = rand(0, 256);
    const gr = g.createRadialGradient(x, y, 1, x, y, r);
    gr.addColorStop(0, "rgba(150,128,88,0.16)");
    gr.addColorStop(1, "rgba(150,128,88,0)");
    g.fillStyle = gr;
    g.fillRect(x - r, y - r, r * 2, r * 2);
  }
  // patch
  g.save();
  g.translate(180, 70);
  g.rotate(0.3);
  g.fillStyle = "#d9c9a4";
  g.fillRect(-22, -18, 44, 36);
  g.strokeStyle = "rgba(90,70,40,0.8)";
  g.setLineDash([3, 4]);
  g.strokeRect(-22, -18, 44, 36);
  g.restore();
  return tex(c);
}

/** Jolly Roger — black field, white skull & crossed bones. */
export function flagTexture(): THREE.CanvasTexture {
  const { c, g } = cnv(256, 160);
  g.fillStyle = "#101014";
  g.fillRect(0, 0, 256, 160);
  for (let i = 0; i < 90; i++) {
    g.fillStyle = `rgba(255,255,255,${rand(0.01, 0.04)})`;
    g.fillRect(rand(0, 256), rand(0, 160), 2, 2);
  }
  g.strokeStyle = "#e9e4d4";
  g.fillStyle = "#e9e4d4";
  g.lineCap = "round";
  // crossed bones
  g.lineWidth = 9;
  g.beginPath();
  g.moveTo(78, 118);
  g.lineTo(178, 52);
  g.moveTo(178, 118);
  g.lineTo(78, 52);
  g.stroke();
  [[78, 118], [178, 52], [178, 118], [78, 52]].forEach(([x, y], i) => {
    g.beginPath();
    g.arc(x + (i % 2 ? 4 : -4), y - 3, 6, 0, Math.PI * 2);
    g.arc(x + (i % 2 ? -4 : 4), y + 3, 6, 0, Math.PI * 2);
    g.fill();
  });
  // skull
  g.beginPath();
  g.arc(128, 66, 30, Math.PI * 0.95, Math.PI * 2.05);
  g.quadraticCurveTo(158, 84, 146, 96);
  g.lineTo(110, 96);
  g.quadraticCurveTo(98, 84, 128 - 30, 74);
  g.fill();
  g.fillRect(118, 92, 20, 14);
  // jaw teeth
  g.fillStyle = "#101014";
  for (let x = 120; x <= 134; x += 5) g.fillRect(x, 98, 2, 8);
  // eyes + nose
  g.beginPath();
  g.arc(116, 66, 8, 0, Math.PI * 2);
  g.arc(140, 66, 8, 0, Math.PI * 2);
  g.fill();
  g.beginPath();
  g.moveTo(128, 72);
  g.lineTo(123, 82);
  g.lineTo(133, 82);
  g.fill();
  return tex(c);
}

function softRadial(size: number, stops: [number, string][]): THREE.CanvasTexture {
  const { c, g } = cnv(size, size);
  const gr = g.createRadialGradient(size / 2, size / 2, 1, size / 2, size / 2, size / 2);
  stops.forEach(([o, col]) => gr.addColorStop(o, col));
  g.fillStyle = gr;
  g.fillRect(0, 0, size, size);
  return tex(c, false);
}

export function smokeTexture() {
  return softRadial(64, [
    [0, "rgba(225,225,225,0.85)"],
    [0.4, "rgba(205,205,205,0.45)"],
    [1, "rgba(190,190,190,0)"],
  ]);
}
export function flashTexture() {
  return softRadial(64, [
    [0, "rgba(255,255,240,1)"],
    [0.25, "rgba(255,214,120,0.9)"],
    [0.6, "rgba(255,140,40,0.35)"],
    [1, "rgba(255,120,20,0)"],
  ]);
}
export function splashTexture() {
  return softRadial(64, [
    [0, "rgba(240,252,250,0.95)"],
    [0.45, "rgba(190,230,228,0.55)"],
    [1, "rgba(160,220,218,0)"],
  ]);
}
export function glowTexture() {
  return softRadial(128, [
    [0, "rgba(255,244,214,1)"],
    [0.2, "rgba(255,214,140,0.55)"],
    [0.55, "rgba(255,170,80,0.16)"],
    [1, "rgba(255,150,60,0)"],
  ]);
}

export function cloudTexture(): THREE.CanvasTexture {
  const { c, g } = cnv(256, 128);
  for (let i = 0; i < 9; i++) {
    const x = rand(40, 216);
    const y = rand(45, 85);
    const r = rand(20, 44);
    const gr = g.createRadialGradient(x, y, 2, x, y, r);
    gr.addColorStop(0, "rgba(255,242,224,0.85)");
    gr.addColorStop(0.6, "rgba(255,236,214,0.4)");
    gr.addColorStop(1, "rgba(255,230,205,0)");
    g.fillStyle = gr;
    g.fillRect(x - r, y - r, r * 2, r * 2);
  }
  return tex(c, false);
}

/** Small brown splinter shard. */
export function shardTexture(): THREE.CanvasTexture {
  const { c, g } = cnv(32, 32);
  g.fillStyle = "#7a4c22";
  g.beginPath();
  g.moveTo(4, 26);
  g.lineTo(16, 3);
  g.lineTo(28, 24);
  g.lineTo(15, 29);
  g.closePath();
  g.fill();
  g.strokeStyle = "#4b2c10";
  g.lineWidth = 2;
  g.stroke();
  g.fillStyle = "rgba(255,220,160,0.5)";
  g.fillRect(13, 8, 3, 14);
  return tex(c);
}

/** Ring used for splash shockwaves and the aiming reticle. */
export function ringTexture(): THREE.CanvasTexture {
  const { c, g } = cnv(128, 128);
  g.strokeStyle = "rgba(255,255,255,0.95)";
  g.lineWidth = 7;
  g.beginPath();
  g.arc(64, 64, 52, 0, Math.PI * 2);
  g.stroke();
  g.strokeStyle = "rgba(255,255,255,0.35)";
  g.lineWidth = 2;
  g.beginPath();
  g.arc(64, 64, 40, 0, Math.PI * 2);
  g.stroke();
  return tex(c, false);
}

export function barrelTexture(): THREE.CanvasTexture {
  const { c, g } = cnv(128, 128);
  for (let x = 0; x < 128; x += 18) {
    const s = 0.8 + Math.random() * 0.35;
    g.fillStyle = `rgb(${(122 * s) | 0},${(76 * s) | 0},${(34 * s) | 0})`;
    g.fillRect(x, 0, 16, 128);
    g.fillStyle = "rgba(40,20,6,0.8)";
    g.fillRect(x + 16, 0, 2, 128);
  }
  g.fillStyle = "#3c3f45";
  g.fillRect(0, 16, 128, 9);
  g.fillRect(0, 102, 128, 9);
  g.fillStyle = "rgba(255,255,255,0.22)";
  g.fillRect(0, 18, 128, 2);
  g.fillRect(0, 104, 128, 2);
  const t = tex(c);
  t.wrapS = THREE.RepeatWrapping;
  return t;
}
