// ======================= YOUR VERY OWN WORLD =======================
// A little voxel sandbox. The world is one big array of block ids; it gets
// turned into geometry one 16x16 chunk at a time, and only the block faces
// that actually touch air are ever sent to the GPU. Lighting and ambient
// occlusion are baked straight into vertex colours, so there are no lights
// in the scene at all -- which is why it stays fast on a laptop.
//
// three.js is vendored in lib/ on purpose: no build step, no CDN, opens
// straight off the file system just like the other games here.

// ----------------------------- World shape -----------------------------
const CH = 16;              // chunk footprint in blocks (x and z)
const CHUNKS = 120;         // chunks per side -> a 1920 x 1920 block world
const SX = CH * CHUNKS;     // world width, in blocks
const SZ = CH * CHUNKS;     // world depth, in blocks
const SY = 64;              // world height, in blocks
const SEA = 20;             // water surface height
const SEABED = 14;          // ocean floor between the islands
const DECK = SEA + 1;       // bridge walkway height, one block clear of the sea
const ISLE_GRID = 3;        // islands sit on a jittered 3 x 3 grid
const ISLE_RIM = 0.5;       // fraction of an island's radius spent climbing

const REACH = 6;            // how far you can break/place, in blocks
const VIEW = 180;           // chunks past this distance stop drawing
// This world is far too big to hold as finished meshes all at once, so only a
// disc around the player is ever built. Chunks are meshed a little further out
// than they are drawn, and only thrown away a good deal further out again --
// the gap between the two is what stops pacing over one spot rebuilding it
// again and again.
const BUILD = VIEW + 32;
const KEEP = VIEW + 140;

// ----------------------------- Blocks -----------------------------
// `color` is the sides. `top`/`bottom` override it for those faces.
// `alpha` marks a block as see-through (and see-through blocks never hide
// the faces of the blocks behind them). `tough` blocks can never be broken.
const AIR = 0;
const BLOCKS = [
  null,
  { name: 'Grass',     color: 0x8a6a3f, top: 0x7cb342, bottom: 0x7a5533 },
  { name: 'Dirt',      color: 0x8a6239 },
  { name: 'Stone',     color: 0x8d9299 },
  { name: 'Cobble',    color: 0x74777c },
  { name: 'Sand',      color: 0xe2d5a4 },
  { name: 'Wood',      color: 0x6d5035, top: 0xa9824f, bottom: 0xa9824f },
  { name: 'Leaves',    color: 0x4e9138, top: 0x5aa33f },
  { name: 'Planks',    color: 0xbb8e52 },
  { name: 'Brick',     color: 0xa5503c },
  { name: 'Glass',     color: 0xcfeaf5, alpha: 0.30 },
  { name: 'Snow',      color: 0xeef4f9, top: 0xf7fbff },
  { name: 'Water',     color: 0x2f6fb5, alpha: 0.62, liquid: true },
  { name: 'Sandstone', color: 0xd8c48c, top: 0xe4d2a4 },
  { name: 'Clay',      color: 0xb5705a },
  { name: 'Obsidian',  color: 0x2a2436, top: 0x332c42 },
  { name: 'Gold',      color: 0xe8c33f, top: 0xf3d45c },
  { name: 'Ice',       color: 0x9fd4ee, alpha: 0.55 },
  { name: 'Red',       color: 0xc0392b },
  { name: 'Blue',      color: 0x3f6fd8 },
  { name: 'Purple',    color: 0x8e5bbf },
  { name: 'Bridge',    color: 0x7a5a3c, top: 0x926e49, tough: true },
  { name: 'Pillar',    color: 0x9aa0a6, top: 0xa8aeb4, tough: true },
  // Castle stone is `tough` on purpose: a kingdom you could simply dig into
  // would not be a kingdom you had to beat.
  { name: 'Castle',    color: 0x8a8f98, top: 0x9aa0a9, tough: true },
  { name: 'Rampart',   color: 0x6f747c, top: 0x7c828a, tough: true },
  { name: 'Banner',    color: 0x8e2f4a, top: 0x9c3752, tough: true },
  { name: 'Armory',    color: 0x3b3550, top: 0x463f60, tough: true },
  { name: 'Rack',      color: 0xc9a227, top: 0xdbb53a, tough: true },
];
const GRASS = 1, DIRT = 2, STONE = 3, SAND = 5, WOOD = 6, LEAVES = 7;
const SNOW = 11, WATER = 12, SANDSTONE = 13, BRIDGE = 21, PILLAR = 22;
const CASTLE = 23, RAMPART = 24, BANNER = 25, ARMORY = 26, RACK = 27;

// What you can build with, in hotbar order (keys 1-9 then 0, rest by Q/E or
// the wheel). The bridge materials are left out on purpose -- they are world
// furniture, not building supplies.
const PALETTE = [
  GRASS, DIRT, STONE, 4, SAND, WOOD, LEAVES, 8, 9, 10,
  SANDSTONE, 14, 15, 16, 17, SNOW, 18, 19, 20, WATER,
];

// Unpack the hex colours into float rgb triples once, up front.
for (const b of BLOCKS) {
  if (!b) continue;
  const rgb = (hex) => [(hex >> 16 & 255) / 255, (hex >> 8 & 255) / 255, (hex & 255) / 255];
  b.sideRGB = rgb(b.color);
  b.topRGB = rgb(b.top !== undefined ? b.top : b.color);
  b.botRGB = rgb(b.bottom !== undefined ? b.bottom : b.color);
  b.solid = !b.liquid;
}

// ----------------------------- Face tables -----------------------------
// Each face is a corner (`base`) plus two edge vectors (`u`, `v`) chosen so
// that u cross v points along the face normal -- that keeps every triangle
// wound the right way round without having to think about it per face.
const FACES = [
  { n: [ 1,  0,  0], base: [1, 0, 0], u: [0, 1, 0], v: [0, 0, 1], shade: 0.84 },
  { n: [-1,  0,  0], base: [0, 0, 0], u: [0, 0, 1], v: [0, 1, 0], shade: 0.72 },
  { n: [ 0,  1,  0], base: [0, 1, 0], u: [0, 0, 1], v: [1, 0, 0], shade: 1.00 },
  { n: [ 0, -1,  0], base: [0, 0, 0], u: [1, 0, 0], v: [0, 0, 1], shade: 0.50 },
  { n: [ 0,  0,  1], base: [0, 0, 1], u: [1, 0, 0], v: [0, 1, 0], shade: 0.90 },
  { n: [ 0,  0, -1], base: [0, 0, 0], u: [0, 1, 0], v: [1, 0, 0], shade: 0.64 },
];
const CORNER = [[0, 0], [1, 0], [1, 1], [0, 1]];  // (u, v) of each face vertex
const AO_LEVEL = [0.58, 0.74, 0.88, 1.00];        // brightness per occlusion count

// For every face vertex, the three neighbouring blocks that can shadow it:
// the two along the face's own axes plus the diagonal corner between them.
const AO_OFF = FACES.map((F) => CORNER.map(([au, av]) => {
  const su = au ? 1 : -1, sv = av ? 1 : -1;
  const add = (a, b, c) => [a[0] + b[0] + c[0], a[1] + b[1] + c[1], a[2] + b[2] + c[2]];
  const mul = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
  const U = mul(F.u, su), V = mul(F.v, sv), Z = [0, 0, 0];
  return [add(F.n, U, Z), add(F.n, V, Z), add(F.n, U, V)];
}));

// ----------------------------- Voxel storage -----------------------------
const voxels = new Uint8Array(SX * SY * SZ);
const vi = (x, y, z) => x + SX * (z + SZ * y);
// The way back, for edits that turn up as a bare index: out of a save file, or
// off the wire from whoever you are playing with.
function fromIndex(idx) {
  const y = Math.floor(idx / (SX * SZ));
  const rest = idx - y * SX * SZ;
  return { x: rest % SX, y, z: Math.floor(rest / SX) };
}
const inside = (x, y, z) => x >= 0 && x < SX && y >= 0 && y < SY && z >= 0 && z < SZ;

// Reads outside the world: pretend there is stone below the floor (so the
// underside of the world is never meshed) and air everywhere else.
function blockAt(x, y, z) {
  if (y < 0) return STONE;
  if (!inside(x, y, z)) return AIR;
  return voxels[vi(x, y, z)];
}
function opaqueAt(x, y, z) {
  const id = blockAt(x, y, z);
  return id !== AIR && BLOCKS[id].alpha === undefined;
}
// Water you can swim through; the invisible walls at the world edge stop you
// from wandering off into nothing.
function solidAt(x, y, z) {
  if (y < 0) return true;
  if (x < 0 || x >= SX || z < 0 || z >= SZ) return true;
  if (y >= SY) return false;
  const id = voxels[vi(x, y, z)];
  return id !== AIR && BLOCKS[id].solid;
}
// Flat lookup of "is this block opaque", for the innermost meshing loop.
const OPAQUE = new Uint8Array(BLOCKS.length);
for (let i = 1; i < BLOCKS.length; i++) OPAQUE[i] = BLOCKS[i].alpha === undefined ? 1 : 0;

// Highest non-air block in each column. Meshing uses it to skip the empty sky
// above the terrain, which is most of the world.
const colTop = new Uint8Array(SX * SZ);
function recomputeColTop(x, z) {
  const c = x + SX * z;
  let y = colTop[c];
  while (y > 0 && voxels[vi(x, y, z)] === AIR) y--;
  colTop[c] = y;
}

// ----------------------------- Noise -----------------------------
function hash2(x, z, s) {
  let h = Math.imul(x | 0, 374761393) ^ Math.imul(z | 0, 668265263) ^ Math.imul(s | 0, 2246822519);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}
function vnoise(x, z, s) {
  const ix = Math.floor(x), iz = Math.floor(z);
  const fx = x - ix, fz = z - iz;
  const sx = fx * fx * (3 - 2 * fx), sz = fz * fz * (3 - 2 * fz);
  const a = hash2(ix, iz, s), b = hash2(ix + 1, iz, s);
  const c = hash2(ix, iz + 1, s), d = hash2(ix + 1, iz + 1, s);
  const lo = a + (b - a) * sx, hi = c + (d - c) * sx;
  return lo + (hi - lo) * sz;
}
function fbm(x, z, oct, s) {
  let amp = 1, freq = 1, sum = 0, norm = 0;
  for (let i = 0; i < oct; i++) {
    sum += amp * vnoise(x * freq, z * freq, s + i * 1013);
    norm += amp;
    amp *= 0.5;
    freq *= 2;
  }
  return sum / norm;
}

// ----------------------------- World generation -----------------------------
let seed = 1;
const heights = new Uint8Array(SX * SZ);  // surface height per column
let islands = [];

// Writes a block during world building and keeps the column's top marker up to
// date, so anything placed above the terrain still gets meshed.
function setGen(x, y, z, id) {
  if (!inside(x, y, z)) return;
  voxels[vi(x, y, z)] = id;
  if (y > colTop[x + SX * z]) colTop[x + SX * z] = y;
}

// One island per cell of a jittered grid, each with its own size and peak, so
// they feel hand-placed rather than evenly stamped out.
function makeIslands() {
  const cell = SX / ISLE_GRID;
  const list = [];
  for (let gz = 0; gz < ISLE_GRID; gz++) {
    for (let gx = 0; gx < ISLE_GRID; gx++) {
      list.push({
        x: (gx + 0.5) * cell + (hash2(gx, gz, seed + 101) - 0.5) * cell * 0.22,
        z: (gz + 0.5) * cell + (hash2(gx, gz, seed + 202) - 0.5) * cell * 0.22,
        // Wide enough to have an inland you can build on, but still short of
        // half a cell so the channels (and the bridges across them) survive.
        r: cell * (0.33 + hash2(gx, gz, seed + 303) * 0.14),
        // Deliberately shallow: a dome that climbs too fast shows nothing but
        // grass-block *sides*, which are brown, so the island reads as a mound
        // of dirt. Low enough to stay green, high enough to be worth standing on.
        peak: SEA + 3 + Math.floor(hash2(gx, gz, seed + 404) * 6),
        kingdom: true,
      });
    }
  }
  // And your own: a small bare one, tucked into a gap in the grid so it has
  // open water all round it and no army on it. Everything else out there
  // belongs to somebody who would rather you stayed here.
  list.push({
    x: cell, z: cell,
    r: 46,
    peak: SEA + 4,
    kingdom: false,
    home: true,
  });
  return list;
}

function surfaceHeight(x, z) {
  // Every island is a plateau; a column takes whichever one lifts it most.
  let lift = 0;
  for (const isle of islands) {
    const dx = x - isle.x, dz = z - isle.z;
    // Wobbling the distance keeps the coastlines from being perfect circles.
    const d = Math.hypot(dx, dz) + (fbm(x * 0.018, z * 0.018, 3, seed + 55) - 0.5) * isle.r * 0.55;
    const t = 1 - d / isle.r;
    if (t <= 0) continue;
    // Climb over the rim band only, then hold the peak across the whole middle.
    // A plain dome ties width to height, so lowering the peak also pulled the
    // waterline inwards; spending the rise at the rim keeps a short island wide.
    const u = Math.min(1, t / ISLE_RIM);
    const dome = u * u * (3 - 2 * u) * (isle.peak - SEABED);
    if (dome > lift) lift = dome;
  }
  // Rounding a smooth dome to whole blocks gives perfect concentric terraces,
  // so rough it up at two scales: broad lumps for the shape of the island and
  // a short wavelength on top to keep the contours from reading as rings.
  // Both fade out towards the shore so the sea floor stays smooth.
  // Scaled to the dome: on these flatter islands the old amplitude was tall
  // enough to read as noise rather than as hills, and to punch ponds inland.
  const rough = ((fbm(x * 0.045, z * 0.045, 3, seed + 77) - 0.5) * 4.5
               + (fbm(x * 0.130, z * 0.130, 2, seed + 91) - 0.5) * 1.8) * Math.min(1, lift / 4);
  return Math.max(1, Math.min(SY - 14, Math.round(SEABED + lift + rough)));
}

function generate() {
  voxels.fill(AIR);
  islands = makeIslands();

  for (let z = 0; z < SZ; z++) {
    for (let x = 0; x < SX; x++) {
      const h = surfaceHeight(x, z);
      heights[x + SX * z] = h;
      const beach = h <= SEA + 1;
      const snowy = h >= 29;   // caps the tallest islands only
      for (let y = 0; y <= h; y++) {
        let id;
        if (y === h) id = beach ? SAND : (snowy ? SNOW : GRASS);
        else if (y >= h - 2) id = beach ? SAND : DIRT;
        else if (beach && y >= h - 5) id = SANDSTONE;  // shows up when you dig a beach
        else id = STONE;
        voxels[vi(x, y, z)] = id;
      }
      for (let y = h + 1; y <= SEA; y++) voxels[vi(x, y, z)] = WATER;
      colTop[x + SX * z] = Math.max(h, SEA);
    }
  }

  // Trees go in a second pass so their leaves can reach over neighbours.
  for (let z = 3; z < SZ - 3; z++) {
    for (let x = 3; x < SX - 3; x++) {
      const h = heights[x + SX * z];
      if (voxels[vi(x, h, z)] !== GRASS || h > 38) continue;
      // Each tree's canopy covers ~25 columns, so even this is a decent wood.
      if (hash2(x, z, seed + 9001) > 0.004) continue;
      plantTree(x, h, z);
    }
  }

  buildBridges();
  // Castles go in last so they can flatten whatever the terrain, the trees and
  // the bridge builder left behind them.
  Kingdoms.generate(islands);
}

function plantTree(x, h, z) {
  const trunk = 4 + Math.floor(hash2(x, z, seed + 5) * 3);
  const top = h + trunk;
  for (let y = h + 1; y <= top; y++) setGen(x, y, z, WOOD);
  for (let dy = -2; dy <= 1; dy++) {
    for (let dz = -2; dz <= 2; dz++) {
      for (let dx = -2; dx <= 2; dx++) {
        if (Math.abs(dx) + Math.abs(dy) + Math.abs(dz) > 3) continue;
        const lx = x + dx, ly = top + dy, lz = z + dz;
        if (!inside(lx, ly, lz) || voxels[vi(lx, ly, lz)] !== AIR) continue;
        setGen(lx, ly, lz, LEAVES);
      }
    }
  }
}

// ----------------------------- Bridges -----------------------------
// Link every island with as little bridge as possible: grow a tree outwards,
// each step reaching for the nearest island not yet connected. That guarantees
// you can walk anywhere without ringing the map in redundant walkways.
function buildBridges() {
  const joined = islands.map(() => false);
  joined[0] = true;
  for (let n = 1; n < islands.length; n++) {
    let from = -1, to = -1, best = Infinity;
    for (let a = 0; a < islands.length; a++) {
      if (!joined[a]) continue;
      for (let b = 0; b < islands.length; b++) {
        if (joined[b]) continue;
        const d = Math.hypot(islands[a].x - islands[b].x, islands[a].z - islands[b].z);
        if (d < best) { best = d; from = a; to = b; }
      }
    }
    if (to < 0) break;
    joined[to] = true;
    spanBridge(islands[from], islands[to]);
  }
}

function spanBridge(a, b) {
  const dx = b.x - a.x, dz = b.z - a.z;
  const len = Math.hypot(dx, dz);
  if (len < 1) return;
  const ux = dx / len, uz = dz / len;   // along the span
  const px = -uz, pz = ux;              // across it

  // Half-block steps, so even a steep diagonal lays down an unbroken deck.
  for (let s = 0; s <= len * 2; s++) {
    const cx = a.x + ux * s * 0.5, cz = a.z + uz * s * 0.5;
    for (let w = -2; w <= 2; w++) {
      const bx = Math.round(cx + px * w), bz = Math.round(cz + pz * w);
      if (!inside(bx, DECK, bz)) continue;
      if (heights[bx + SX * bz] >= DECK) continue;   // already dry land, leave it be
      setGen(bx, DECK, bz, BRIDGE);
      if (w === -2 || w === 2) setGen(bx, DECK + 1, bz, BRIDGE);  // railing
    }
    // Legs down to the sea floor every few blocks, so it reads as a bridge
    // rather than a plank hovering over the water.
    if (s % 14 !== 0) continue;
    for (const w of [-1, 1]) {
      const bx = Math.round(cx + px * w), bz = Math.round(cz + pz * w);
      if (!inside(bx, DECK, bz)) continue;
      const floor = heights[bx + SX * bz];
      if (floor >= DECK) continue;
      for (let y = floor + 1; y < DECK; y++) setGen(bx, y, bz, PILLAR);
    }
  }
}

// ----------------------------- Scene -----------------------------
const SKY = 0x8fc4ee;
const UNDERWATER = 0x1d4b7a;

const canvas = document.getElementById('game');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));

const scene = new THREE.Scene();
scene.background = new THREE.Color(SKY);
scene.fog = new THREE.Fog(SKY, 55, 155);

const camera = new THREE.PerspectiveCamera(72, 1, 0.1, 600);
camera.rotation.order = 'YXZ';

const opaqueMat = new THREE.MeshBasicMaterial({ vertexColors: true });
const glassMat = new THREE.MeshBasicMaterial({
  vertexColors: true,
  transparent: true,
  depthWrite: false,
  side: THREE.DoubleSide,
});

// The wireframe box that outlines whichever block you are pointing at.
const outline = new THREE.LineSegments(
  new THREE.EdgesGeometry(new THREE.BoxGeometry(1.002, 1.002, 1.002)),
  new THREE.LineBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.55 })
);
outline.visible = false;
scene.add(outline);

function resize() {
  const w = window.innerWidth, h = window.innerHeight;
  renderer.setSize(w, h, false);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
}
window.addEventListener('resize', resize);
resize();

// ----------------------------- Chunk meshing -----------------------------
const chunks = [];  // one entry per chunk, indexed cx + CHUNKS * cz
for (let i = 0; i < CHUNKS * CHUNKS; i++) chunks[i] = { solid: null, clear: null, built: false };

function emitFace(buf, x, y, z, f, b, tint) {
  const F = FACES[f];
  const start = buf.pos.length / 3;
  const col = f === 2 ? b.topRGB : (f === 3 ? b.botRGB : b.sideRGB);
  const alpha = b.alpha !== undefined ? b.alpha : 1;

  const ao = [0, 0, 0, 0];
  for (let j = 0; j < 4; j++) {
    const o = AO_OFF[f][j];
    const s1 = opaqueAt(x + o[0][0], y + o[0][1], z + o[0][2]) ? 1 : 0;
    const s2 = opaqueAt(x + o[1][0], y + o[1][1], z + o[1][2]) ? 1 : 0;
    const cr = opaqueAt(x + o[2][0], y + o[2][1], z + o[2][2]) ? 1 : 0;
    // Two touching sides fully pinch the corner, however the diagonal looks.
    ao[j] = (s1 && s2) ? 0 : 3 - (s1 + s2 + cr);
  }

  for (let j = 0; j < 4; j++) {
    const au = CORNER[j][0], av = CORNER[j][1];
    buf.pos.push(
      x + F.base[0] + F.u[0] * au + F.v[0] * av,
      y + F.base[1] + F.u[1] * au + F.v[1] * av,
      z + F.base[2] + F.u[2] * au + F.v[2] * av
    );
    const light = F.shade * AO_LEVEL[ao[j]] * tint;
    buf.col.push(col[0] * light, col[1] * light, col[2] * light, alpha);
  }

  // Split the quad along whichever diagonal joins the two most similar
  // corners, so a hard shade gradient never gets smeared across a triangle.
  if (Math.abs(ao[0] - ao[2]) <= Math.abs(ao[1] - ao[3])) {
    buf.idx.push(start, start + 1, start + 2, start, start + 2, start + 3);
  } else {
    buf.idx.push(start + 1, start + 2, start + 3, start + 1, start + 3, start);
  }
}

function toMesh(buf, material) {
  if (buf.idx.length === 0) return null;
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(buf.pos, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(buf.col, 4));
  g.setIndex(buf.idx);
  g.computeBoundingSphere();
  const m = new THREE.Mesh(g, material);
  m.frustumCulled = true;
  return m;
}

// Which chunks currently have meshes. Walking this is how the rest of the game
// avoids ever looping over all 14400 chunks in a frame.
const live = new Set();

function dropChunk(key) {
  const slot = chunks[key];
  for (const old of [slot.solid, slot.clear]) {
    if (old) { scene.remove(old); old.geometry.dispose(); }
  }
  slot.solid = null;
  slot.clear = null;
  slot.built = false;
  live.delete(key);
}

function buildChunk(cx, cz) {
  const slot = chunks[cx + CHUNKS * cz];
  for (const old of [slot.solid, slot.clear]) {
    if (old) { scene.remove(old); old.geometry.dispose(); }
  }

  const solid = { pos: [], col: [], idx: [] };
  const clear = { pos: [], col: [], idx: [] };
  const x0 = cx * CH, z0 = cz * CH;

  // Nothing above the tallest column in this chunk can have a face, so stop
  // there instead of walking all the way up through empty sky.
  let yTop = 0;
  for (let z = z0; z < z0 + CH; z++) {
    for (let x = x0; x < x0 + CH; x++) {
      const t = colTop[x + SX * z];
      if (t > yTop) yTop = t;
    }
  }

  // y outermost keeps the walk through `voxels` sequential in memory.
  for (let y = 0; y <= yTop; y++) {
    for (let z = z0; z < z0 + CH; z++) {
      for (let x = x0; x < x0 + CH; x++) {
        const id = voxels[vi(x, y, z)];
        if (id === AIR) continue;
        const b = BLOCKS[id];
        const buf = b.alpha !== undefined ? clear : solid;
        let tint = -1;

        for (let f = 0; f < 6; f++) {
          const F = FACES[f];
          const nx = x + F.n[0], ny = y + F.n[1], nz = z + F.n[2];
          const nb = (nx >= 0 && nx < SX && nz >= 0 && nz < SZ && ny >= 0 && ny < SY)
            ? voxels[nx + SX * (nz + SZ * ny)]
            : blockAt(nx, ny, nz);
          // An opaque neighbour always hides this face; a see-through one only
          // hides its own kind, so glass panes merge but water behind glass shows.
          if (nb !== AIR && (OPAQUE[nb] || nb === id)) continue;
          // A whisper of per-block brightness variation stands in for texture.
          // Worked out on first visible face only -- most blocks have none.
          if (tint < 0) tint = 0.94 + hash2(x + y * 31, z, 7) * 0.12;
          emitFace(buf, x, y, z, f, b, tint);
        }
      }
    }
  }

  slot.solid = toMesh(solid, opaqueMat);
  slot.clear = toMesh(clear, glassMat);
  if (slot.solid) scene.add(slot.solid);
  if (slot.clear) scene.add(slot.clear);
  slot.built = true;
  live.add(cx + CHUNKS * cz);
}

const dirty = new Set();
function markDirty(cx, cz) {
  if (cx >= 0 && cx < CHUNKS && cz >= 0 && cz < CHUNKS) dirty.add(cx + CHUNKS * cz);
}
function flushDirty(budget) {
  let done = 0;
  for (const key of dirty) {
    if (done >= budget) break;
    dirty.delete(key);
    // A chunk that is not currently meshed needs no rebuilding: it will be
    // meshed from the voxels as they now stand when you next go near it.
    if (!chunks[key].built) continue;
    buildChunk(key % CHUNKS, Math.floor(key / CHUNKS));
    done++;
  }
}

// ----------------------------- Chunk streaming -----------------------------
// Nearest-first list of chunks near the player that still need meshing. Sorted
// furthest-first so the nearest one is simply the next pop().
let toBuild = [];
let streamedAt = -1;

const chunkDist2 = (cx, cz) => {
  const dx = (cx * CH + CH / 2) - player.pos.x;
  const dz = (cz * CH + CH / 2) - player.pos.z;
  return dx * dx + dz * dz;
};

// Work out what wants building and what can go. Only worth redoing when the
// player has crossed into a different chunk, which is rare enough that the
// scan below costs nothing over a whole session.
function restream(force) {
  const pcx = Math.floor(player.pos.x / CH), pcz = Math.floor(player.pos.z / CH);
  const key = pcx + CHUNKS * pcz;
  if (!force && key === streamedAt) return;
  streamedAt = key;

  for (const k of live) {
    if (chunkDist2(k % CHUNKS, Math.floor(k / CHUNKS)) > KEEP * KEEP) dropChunk(k);
  }

  toBuild = [];
  const reach = Math.ceil(BUILD / CH) + 1;
  for (let cz = Math.max(0, pcz - reach); cz <= Math.min(CHUNKS - 1, pcz + reach); cz++) {
    for (let cx = Math.max(0, pcx - reach); cx <= Math.min(CHUNKS - 1, pcx + reach); cx++) {
      if (chunks[cx + CHUNKS * cz].built) continue;
      const d2 = chunkDist2(cx, cz);
      if (d2 <= BUILD * BUILD) toBuild.push([d2, cx, cz]);
    }
  }
  toBuild.sort((a, b) => b[0] - a[0]);
}

// Mesh as many of them as will fit in the time we are willing to give up.
function streamChunks(ms) {
  if (!toBuild.length) return;
  const until = performance.now() + ms;
  while (toBuild.length && performance.now() < until) {
    const [, cx, cz] = toBuild.pop();
    if (!chunks[cx + CHUNKS * cz].built) buildChunk(cx, cz);
  }
}

// Fog hides anything this far out anyway, so stop drawing it.
function updateVisibility() {
  for (const k of live) {
    const slot = chunks[k];
    const near = chunkDist2(k % CHUNKS, Math.floor(k / CHUNKS)) < VIEW * VIEW;
    if (slot.solid) slot.solid.visible = near;
    if (slot.clear) slot.clear.visible = near;
  }
}

// ----------------------------- Editing -----------------------------
const edits = new Map();  // voxel index -> block id, the only thing we save

function setBlock(x, y, z, id, record = true) {
  if (!inside(x, y, z)) return;
  voxels[vi(x, y, z)] = id;
  if (record) edits.set(vi(x, y, z), id);

  const col = x + SX * z;
  if (id !== AIR) { if (y > colTop[col]) colTop[col] = y; }
  else if (y === colTop[col]) recomputeColTop(x, z);

  const cx = Math.floor(x / CH), cz = Math.floor(z / CH);
  markDirty(cx, cz);
  // A block on a chunk seam changes how its neighbour's edge faces look.
  if (x % CH === 0) markDirty(cx - 1, cz);
  if (x % CH === CH - 1) markDirty(cx + 1, cz);
  if (z % CH === 0) markDirty(cx, cz - 1);
  if (z % CH === CH - 1) markDirty(cx, cz + 1);
}

// Walk the grid one block boundary at a time (Amanatides & Woo) and stop at
// the first block that is actually there.
function pickBlock() {
  const o = camera.position;
  const d = new THREE.Vector3();
  camera.getWorldDirection(d);

  let x = Math.floor(o.x), y = Math.floor(o.y), z = Math.floor(o.z);
  const step = [Math.sign(d.x), Math.sign(d.y), Math.sign(d.z)];
  const delta = [Math.abs(1 / d.x), Math.abs(1 / d.y), Math.abs(1 / d.z)];
  const dist = [
    step[0] > 0 ? x + 1 - o.x : o.x - x,
    step[1] > 0 ? y + 1 - o.y : o.y - y,
    step[2] > 0 ? z + 1 - o.z : o.z - z,
  ];
  const next = [dist[0] * delta[0], dist[1] * delta[1], dist[2] * delta[2]];
  // A ray exactly parallel to an axis gives 0 * Infinity; keep it out of the
  // running instead of letting NaN decide which way to step.
  for (let i = 0; i < 3; i++) if (!(next[i] >= 0)) next[i] = Infinity;
  let normal = [0, 0, 0];

  for (let i = 0; i < 128; i++) {
    const id = inside(x, y, z) ? voxels[vi(x, y, z)] : AIR;
    if (id !== AIR && !BLOCKS[id].liquid) return { x, y, z, id, normal };

    // Advance along whichever axis has the nearest upcoming grid line.
    const axis = next[0] < next[1] ? (next[0] < next[2] ? 0 : 2) : (next[1] < next[2] ? 1 : 2);
    if (next[axis] > REACH) return null;
    if (axis === 0) { x += step[0]; normal = [-step[0], 0, 0]; }
    else if (axis === 1) { y += step[1]; normal = [0, -step[1], 0]; }
    else { z += step[2]; normal = [0, 0, -step[2]]; }
    next[axis] += delta[axis];
    if (y < -1 || y > SY) return null;
  }
  return null;
}

let target = null;
function updateTarget() {
  target = pickBlock();
  outline.visible = !!target;
  if (target) outline.position.set(target.x + 0.5, target.y + 0.5, target.z + 0.5);
}

function breakBlock() {
  if (!target) return;
  if (target.y === 0) { toast("The bottom layer can't be broken"); return; }
  if (BLOCKS[target.id].tough) { toast(`${BLOCKS[target.id].name} can't be broken`); return; }
  // Breaking below the waterline lets the sea back in.
  const flooded = target.y <= SEA && [
    [1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, 0, 1], [0, 0, -1],
  ].some(([a, b, c]) => blockAt(target.x + a, target.y + b, target.z + c) === WATER);
  const id = flooded ? WATER : AIR;
  setBlock(target.x, target.y, target.z, id);
  Net.sendEdit(vi(target.x, target.y, target.z), id);
  queueSave();
}

function placeBlock() {
  if (!target) return;
  const x = target.x + target.normal[0];
  const y = target.y + target.normal[1];
  const z = target.z + target.normal[2];
  if (!inside(x, y, z)) return;

  const here = voxels[vi(x, y, z)];
  if (here !== AIR && !BLOCKS[here].liquid) return;

  const id = PALETTE[selected];
  // Never let a solid block get placed inside your own body.
  if (BLOCKS[id].solid && boxHitsBlock(x, y, z)) { toast('No room there'); return; }
  setBlock(x, y, z, id);
  Net.sendEdit(vi(x, y, z), id);
  queueSave();
}

// ----------------------------- Player -----------------------------
const HALF = 0.3;      // half width of the player box
const TALL = 1.8;
const EYE = 1.62;
const GRAVITY = 28;
const JUMP = 8.6;
const WALK = 4.4, RUN = 7.0, FLY = 11, FLY_FAST = 22;
const SWIM = 3.3, SWIM_UP = 4.2;
// Ceiling on the scramble-out kick, so a misread ledge can never fling you.
const CLIMB_MAX = 14;
const EPS = 1e-4;

const player = {
  pos: new THREE.Vector3(),
  vel: new THREE.Vector3(),
  yaw: 0,
  pitch: 0,
  onGround: false,
  flying: false,
  inWater: false,
};
let spawn = new THREE.Vector3();
let underwaterNow = false;

function boxHitsBlock(bx, by, bz) {
  return player.pos.x + HALF > bx && player.pos.x - HALF < bx + 1 &&
         player.pos.y + TALL > by && player.pos.y < by + 1 &&
         player.pos.z + HALF > bz && player.pos.z - HALF < bz + 1;
}

// Looking straight ahead, what height could we stand on? Returns the y to aim
// for, or -1 if there is nothing climbable there. Only searches a few blocks
// up: past that it is a cliff, and a kick that cannot clear it just bumps you
// uselessly against the wall.
function standableAhead(dx, dz) {
  const len = Math.hypot(dx, dz);
  if (len === 0) return -1;
  const fx = Math.floor(player.pos.x + (dx / len) * (HALF + 0.4));
  const fz = Math.floor(player.pos.z + (dz / len) * (HALF + 0.4));
  const base = Math.floor(player.pos.y);
  // Topmost first, so we find the step rather than the wall holding it up.
  for (let y = base + 3; y >= base; y--) {
    if (!solidAt(fx, y, fz)) continue;
    return (!solidAt(fx, y + 1, fz) && !solidAt(fx, y + 2, fz)) ? y + 1 : -1;
  }
  return -1;
}

// Move along a single axis, then push back out of anything we ended up inside.
function moveAxis(axis, d) {
  if (d === 0) return;
  const p = player.pos;
  p[axis] += d;

  const x0 = Math.floor(p.x - HALF), x1 = Math.floor(p.x + HALF);
  const y0 = Math.floor(p.y), y1 = Math.floor(p.y + TALL - EPS);
  const z0 = Math.floor(p.z - HALF), z1 = Math.floor(p.z + HALF);

  for (let y = y0; y <= y1; y++) {
    for (let z = z0; z <= z1; z++) {
      for (let x = x0; x <= x1; x++) {
        if (!solidAt(x, y, z)) continue;
        if (axis === 'x') p.x = d > 0 ? x - HALF - EPS : x + 1 + HALF + EPS;
        else if (axis === 'z') p.z = d > 0 ? z - HALF - EPS : z + 1 + HALF + EPS;
        else if (d > 0) p.y = y - TALL - EPS;
        else { p.y = y + 1 + EPS; player.onGround = true; }
        player.vel[axis] = 0;
        return;
      }
    }
  }
}

function updatePlayer(dt) {
  const { pos, vel } = player;
  player.inWater = blockAt(Math.floor(pos.x), Math.floor(pos.y + 0.4), Math.floor(pos.z)) === WATER;

  // Where "forward" and "right" point, flattened onto the ground plane.
  const sin = Math.sin(player.yaw), cos = Math.cos(player.yaw);
  let ix = 0, iz = 0;
  if (keys['KeyW']) iz += 1;
  if (keys['KeyS']) iz -= 1;
  if (keys['KeyD']) ix += 1;
  if (keys['KeyA']) ix -= 1;
  if (ix || iz) {
    const len = Math.hypot(ix, iz);
    ix /= len; iz /= len;
  }
  const wishX = (-sin * iz) + (cos * ix);
  const wishZ = (-cos * iz) + (-sin * ix);

  const fast = keys['ShiftLeft'] || keys['ShiftRight'];

  if (player.flying) {
    const speed = fast ? FLY_FAST : FLY;
    vel.x = wishX * speed;
    vel.z = wishZ * speed;
    if (keys['Space']) vel.y = speed;
    else if (keys['KeyC'] || keys['ControlLeft']) vel.y = -speed;
    else vel.y = 0;
  } else if (player.inWater) {
    // Buoyancy lifts until this point on the body breaks the surface. Measured
    // at chest rather than eye height so you settle with your head properly
    // clear of the water -- float at eye level and the underwater blue tint
    // flickers on and off as you bob.
    const chestUnder = blockAt(Math.floor(pos.x), Math.floor(pos.y + 1), Math.floor(pos.z)) === WATER;
    vel.x = wishX * SWIM;
    vel.z = wishZ * SWIM;
    vel.y -= GRAVITY * 0.28 * dt;
    if (keys['Space']) {
      vel.y = SWIM_UP;
    } else if (chestUnder) {
      // Let go and you drift up to the surface rather than sitting on the sea
      // floor waiting for someone to tell you about the space bar.
      vel.y = Math.min(Math.max(vel.y + 9 * dt, -3.5), 1.6);
    } else {
      vel.y = Math.max(vel.y, -0.2);                // bob at the surface
    }
    // Swimming into a shore you could stand on gives you a scramble up onto
    // it -- without this you bob against a beach forever. The kick is sized to
    // the step in front of you, so a low bank is a hop and a tall one a heave.
    if (ix || iz) {
      const standY = standableAhead(wishX, wishZ);
      const rise = standY - pos.y + 0.3;
      if (standY >= 0 && rise > 0) {
        vel.y = Math.max(vel.y, Math.min(CLIMB_MAX, Math.sqrt(2 * GRAVITY * rise)));
      }
    }
    player.onGround = false;
  } else {
    const speed = fast ? RUN : WALK;
    vel.x = wishX * speed;
    vel.z = wishZ * speed;
    vel.y -= GRAVITY * dt;
    if (keys['Space'] && player.onGround) { vel.y = JUMP; player.onGround = false; }
    vel.y = Math.max(vel.y, -55);
  }

  // Step the movement in small slices so a fast fall can't tunnel through a
  // floor, and resolve the axes one at a time so you slide along walls.
  const dx = vel.x * dt, dy = vel.y * dt, dz = vel.z * dt;
  const biggest = Math.max(Math.abs(dx), Math.abs(dy), Math.abs(dz));
  const slices = Math.max(1, Math.ceil(biggest / 0.2));
  player.onGround = false;
  for (let i = 0; i < slices; i++) {
    moveAxis('y', dy / slices);
    moveAxis('x', dx / slices);
    moveAxis('z', dz / slices);
  }

  if (pos.y < -8) respawn();

  camera.position.set(pos.x, pos.y + EYE, pos.z);
  camera.rotation.set(player.pitch, player.yaw, 0);

  // Dunk the whole scene in blue while your head is under the surface.
  const eyeWet = blockAt(Math.floor(pos.x), Math.floor(pos.y + EYE), Math.floor(pos.z)) === WATER;
  if (eyeWet !== underwaterNow) {
    underwaterNow = eyeWet;
    scene.background.setHex(eyeWet ? UNDERWATER : SKY);
    scene.fog.color.setHex(eyeWet ? UNDERWATER : SKY);
    scene.fog.near = eyeWet ? 0.1 : 55;
    scene.fog.far = eyeWet ? 22 : 155;
  }
}

function findSpawn() {
  // Home is the island with no kingdom on it -- that is where you start, and
  // where you come back to whenever a royal army gets the better of you.
  const home = islands.find((i) => i.home) || { x: SX >> 1, z: SZ >> 1 };
  const cx = Math.round(home.x), cz = Math.round(home.z);
  // Spiral out from there until we find dry land to stand on. The limit scales
  // with the world: it has to be able to reach the shore of whatever island we
  // started from, whatever size that island happens to be.
  for (let r = 0; r < SX / 3; r++) {
    for (let a = 0; a < Math.max(1, r * 6); a++) {
      const t = (a / Math.max(1, r * 6)) * Math.PI * 2;
      const x = Math.round(cx + Math.cos(t) * r);
      const z = Math.round(cz + Math.sin(t) * r);
      if (x < 4 || x >= SX - 4 || z < 4 || z >= SZ - 4) continue;
      const h = heights[x + SX * z];
      const top = voxels[vi(x, h, z)];
      if (h > SEA + 1 && (top === GRASS || top === SAND || top === SNOW)) {
        return new THREE.Vector3(x + 0.5, h + 1.2, z + 0.5);
      }
    }
  }
  return new THREE.Vector3(cx + 0.5, SEA + 4, cz + 0.5);
}

function respawn() {
  player.pos.copy(spawn);
  player.vel.set(0, 0, 0);
  player.flying = false;
  updateFlyTag();
}

// ----------------------------- Input -----------------------------
const keys = {};
let playing = false;
let selected = 0;
const SENS = 0.0022;

window.addEventListener('keydown', (e) => {
  // While the chat box is open every key belongs to it, including the ones
  // that would otherwise walk, jump or swap blocks.
  if (chatting) return;
  if (e.code === 'Space') e.preventDefault();
  keys[e.code] = true;
  if (!playing) return;

  if (e.code === 'KeyT' && Net.online()) { openChat(); return; }
  if (e.code === 'KeyG') { Kingdoms.toggleMode(); return; }
  if (e.code === 'KeyF') {
    player.flying = !player.flying;
    player.vel.y = 0;
    updateFlyTag();
    toast(player.flying ? 'Flying on - Space up, C down' : 'Flying off');
  }
  if (e.code === 'KeyR') { respawn(); toast('Back at spawn'); }
  // With a weapon in your hand the same keys run along your weapons instead
  // of your blocks -- there is only one set of fingers for both.
  const fighting = Kingdoms.mode() === 'fight';
  if (e.code === 'KeyQ') { if (fighting) Kingdoms.cycleWeapon(-1); else pick(selected - 1); }
  if (e.code === 'KeyE') { if (fighting) Kingdoms.cycleWeapon(1); else pick(selected + 1); }
  // Digit1..Digit9 then Digit0 for the tenth slot.
  const m = /^Digit([0-9])$/.exec(e.code);
  if (m) {
    const n = m[1] === '0' ? 9 : Number(m[1]) - 1;
    if (fighting) Kingdoms.pickWeapon(n); else pick(n);
  }
});
window.addEventListener('keyup', (e) => { keys[e.code] = false; });

document.addEventListener('mousemove', (e) => {
  if (!playing || chatting) return;
  player.yaw -= e.movementX * SENS;
  player.pitch -= e.movementY * SENS;
  const limit = Math.PI / 2 - 0.001;
  player.pitch = Math.max(-limit, Math.min(limit, player.pitch));
});

canvas.addEventListener('contextmenu', (e) => e.preventDefault());

// Holding a button repeats the action, so you can carve or lay a row quickly.
let heldButton = -1, holdTimer = 0;
canvas.addEventListener('mousedown', (e) => {
  if (!playing || chatting) return;
  e.preventDefault();
  heldButton = e.button;
  holdTimer = 0.28;
  if (e.button === 0) { if (Kingdoms.mode() === 'fight') Kingdoms.attack(); else breakBlock(); }
  if (e.button === 2) placeBlock();
});
window.addEventListener('mouseup', () => { heldButton = -1; });

window.addEventListener('wheel', (e) => {
  if (!playing || chatting) return;
  const d = e.deltaY > 0 ? 1 : -1;
  if (Kingdoms.mode() === 'fight') Kingdoms.cycleWeapon(d);
  else pick(selected + d);
}, { passive: true });

document.addEventListener('pointerlockchange', () => {
  playing = document.pointerLockElement === canvas;
  hud.classList.toggle('hidden', !playing);
  overlay.classList.toggle('hidden', playing);
  if (!playing) {
    for (const k in keys) keys[k] = false;
    heldButton = -1;
    // Esc both leaves the chat box and drops the pointer lock, so make sure
    // the field is not left sitting there focused behind the menu.
    closeChat(false);
    saveNow();
  }
});

// ----------------------------- HUD -----------------------------
const hud = document.getElementById('hud');
const overlay = document.getElementById('overlay');
const coordsEl = document.getElementById('coords');
const flyTagEl = document.getElementById('flyTag');
const hotbarEl = document.getElementById('hotbar');
const blockNameEl = document.getElementById('blockName');
const toastEl = document.getElementById('toast');

function buildHotbar() {
  hotbarEl.innerHTML = '';
  PALETTE.forEach((id, i) => {
    const b = BLOCKS[id];
    const el = document.createElement('div');
    el.className = 'slot';
    const face = b.top !== undefined ? b.top : b.color;
    el.style.background = `linear-gradient(160deg, #${face.toString(16).padStart(6, '0')}, #${b.color.toString(16).padStart(6, '0')})`;
    el.innerHTML = `<span class="num">${i < 9 ? i + 1 : (i === 9 ? 0 : '')}</span>`;
    hotbarEl.appendChild(el);
  });
}
function pick(i) {
  selected = (i + PALETTE.length) % PALETTE.length;
  [...hotbarEl.children].forEach((el, n) => el.classList.toggle('on', n === selected));
  blockNameEl.textContent = BLOCKS[PALETTE[selected]].name;
}
function updateFlyTag() { flyTagEl.classList.toggle('hidden', !player.flying); }

let toastTimer = 0;
function toast(msg) {
  toastEl.textContent = msg;
  toastEl.classList.add('show');
  toastTimer = 1.6;
}

// ----------------------------- Other players -----------------------------
// One of these per person in the world: a blocky stand-in with their name over
// its head. Positions arrive about 14 times a second, so what we draw chases
// the last one we heard about rather than snapping to it.
const remotes = new Map();   // player id -> { name, group, head, to, placed }
const whoEl = document.getElementById('who');

function nameColor(name) {
  let n = 0;
  for (let i = 0; i < name.length; i++) n = (n * 31 + name.charCodeAt(i)) % 360;
  return new THREE.Color().setHSL(n / 360, 0.62, 0.56);
}

function nameTag(name) {
  const pad = 8, size = 34;
  const measure = document.createElement('canvas').getContext('2d');
  measure.font = `bold ${size}px "Trebuchet MS", sans-serif`;
  const w = Math.ceil(measure.measureText(name).width) + pad * 2;

  const c = document.createElement('canvas');
  c.width = w;
  c.height = size + pad * 2;
  const g = c.getContext('2d');
  g.font = `bold ${size}px "Trebuchet MS", sans-serif`;
  g.fillStyle = 'rgba(8, 12, 18, 0.72)';
  g.beginPath();
  g.roundRect(0, 0, c.width, c.height, 10);
  g.fill();
  g.fillStyle = '#ffffff';
  g.textBaseline = 'middle';
  g.fillText(name, pad, c.height / 2 + 2);

  const tex = new THREE.CanvasTexture(c);
  const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, depthTest: false, transparent: true }));
  // Keep the label the same shape it was drawn, about a third of a block tall.
  sprite.scale.set((c.width / c.height) * 0.42, 0.42, 1);
  sprite.position.y = 2.15;
  sprite.renderOrder = 2;
  return sprite;
}

function makeAvatar(name) {
  const skin = nameColor(name);
  const shirt = skin.clone().multiplyScalar(0.72);
  const box = (w, h, d, y, color) => {
    const m = new THREE.Mesh(
      new THREE.BoxGeometry(w, h, d),
      new THREE.MeshBasicMaterial({ color })
    );
    m.position.y = y;
    return m;
  };

  const group = new THREE.Group();
  group.add(box(0.56, 0.72, 0.3, 0.36, shirt));         // legs
  group.add(box(0.6, 0.7, 0.34, 1.07, skin));           // body
  const head = box(0.46, 0.46, 0.46, 1.65, skin.clone().multiplyScalar(1.12));
  // A dark band on the front so you can tell which way somebody is facing.
  const visor = new THREE.Mesh(
    new THREE.BoxGeometry(0.47, 0.12, 0.02),
    new THREE.MeshBasicMaterial({ color: 0x1b2430 })
  );
  visor.position.set(0, 0.04, -0.24);
  head.add(visor);
  group.add(head);
  group.add(nameTag(name));
  group.visible = false;   // until we know where they are
  scene.add(group);
  return { group, head };
}

function upsertRemote(id, name) {
  let r = remotes.get(id);
  if (r) return r;
  const { group, head } = makeAvatar(name);
  r = { name, group, head, to: null, placed: false };
  remotes.set(id, r);
  drawWho();
  return r;
}

function dropRemote(id) {
  const r = remotes.get(id);
  if (!r) return;
  scene.remove(r.group);
  r.group.traverse((o) => {
    if (o.geometry) o.geometry.dispose();
    if (o.material) {
      if (o.material.map) o.material.map.dispose();
      o.material.dispose();
    }
  });
  remotes.delete(id);
  drawWho();
}

function clearRemotes() {
  for (const id of [...remotes.keys()]) dropRemote(id);
}

function moveRemote(msg) {
  const r = upsertRemote(msg.id, msg.name || `Player ${msg.id}`);
  r.to = msg;
  if (!r.placed) {
    // First sighting: drop them straight in rather than gliding from nowhere.
    r.group.position.set(msg.x, msg.y, msg.z);
    r.group.rotation.y = msg.yaw;
    r.group.visible = true;
    r.placed = true;
  }
}

function updateRemotes(dt) {
  // Exponential chase: frame-rate independent, and it settles rather than
  // overshooting when an update is late.
  const k = 1 - Math.exp(-dt * 11);
  for (const r of remotes.values()) {
    if (!r.to) continue;
    const p = r.group.position;
    p.x += (r.to.x - p.x) * k;
    p.y += (r.to.y - p.y) * k;
    p.z += (r.to.z - p.z) * k;
    // Turn the short way round, so crossing due south doesn't spin them.
    let dy = r.to.yaw - r.group.rotation.y;
    while (dy > Math.PI) dy -= Math.PI * 2;
    while (dy < -Math.PI) dy += Math.PI * 2;
    r.group.rotation.y += dy * k;
    r.head.rotation.x += (-r.to.pitch - r.head.rotation.x) * k;
  }
}

function drawWho() {
  if (!Net.online()) { whoEl.classList.add('hidden'); return; }
  const dot = (name) => `<span class="dot" style="background:#${nameColor(name).getHexString()}"></span>`;
  const rows = [`<div class="me">${escapeHtml(Net.name())} (you)${dot(Net.name())}</div>`];
  for (const r of remotes.values()) rows.push(`<div>${escapeHtml(r.name)}${dot(r.name)}</div>`);
  whoEl.innerHTML = rows.join('');
  whoEl.classList.remove('hidden');
}

// ----------------------------- Chat -----------------------------
const chatEl = document.getElementById('chat');
const chatLogEl = document.getElementById('chatLog');
const chatInputEl = document.getElementById('chatInput');
let chatting = false;
let chatFade = 0;

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
  ));
}

function chatLine(html, kind) {
  const line = document.createElement('div');
  line.className = kind ? `line ${kind}` : 'line';
  line.innerHTML = html;
  chatLogEl.appendChild(line);
  while (chatLogEl.children.length > 8) chatLogEl.removeChild(chatLogEl.firstChild);
  chatLogEl.classList.add('awake');
  chatFade = 9;
}

function sayInChat(name, text) {
  chatLine(`<b>${escapeHtml(name)}</b> ${escapeHtml(text)}`);
}

function openChat() {
  if (chatting) return;
  chatting = true;
  // Anything held down stays held forever otherwise, because the game stops
  // seeing keyup while the field has focus.
  for (const k in keys) keys[k] = false;
  heldButton = -1;
  chatInputEl.value = '';
  chatInputEl.classList.remove('hidden');
  chatInputEl.focus();
  chatLogEl.classList.add('awake');
  chatFade = 9;
}

function closeChat(send) {
  if (!chatting) return;
  chatting = false;
  const text = chatInputEl.value.trim();
  chatInputEl.value = '';
  chatInputEl.classList.add('hidden');
  chatInputEl.blur();
  if (send && text) Net.sendChat(text);
}

chatInputEl.addEventListener('keydown', (e) => {
  // These keys belong to the chat box while it is open, not to the game.
  e.stopPropagation();
  if (e.code === 'Enter' || e.code === 'NumpadEnter') { closeChat(true); e.preventDefault(); }
  else if (e.code === 'Escape') { closeChat(false); }
});
chatInputEl.addEventListener('keyup', (e) => e.stopPropagation());

// ----------------------------- Kingdoms -----------------------------
const modeTagEl = document.getElementById('modeTag');
const bannerEl = document.getElementById('banner');
const vitalsEl = document.getElementById('vitals');
const hpFillEl = document.getElementById('hpFill');
const hpTextEl = document.getElementById('hpText');
const weaponsEl = document.getElementById('weapons');
const hurtEl = document.getElementById('hurt');
const conquestEl = document.getElementById('conquest');
const crosshairEl = document.getElementById('crosshair');
let hurtTimer = 0;

function refreshKingdomHud() {
  const k = Kingdoms.hud();
  const fighting = k.mode === 'fight';

  modeTagEl.textContent = fighting ? 'FIGHTING' : 'BUILDING';
  modeTagEl.classList.toggle('fighting', fighting);
  conquestEl.textContent = `${k.owned} of ${k.total} kingdoms`;

  vitalsEl.classList.toggle('hidden', !fighting);
  hpFillEl.style.width = `${Math.max(0, (k.hp / k.maxHp) * 100)}%`;
  hpTextEl.textContent = `${k.hp} / ${k.maxHp}`;

  weaponsEl.innerHTML = k.weapons.map((name, i) =>
    `<div class="weapon${i === k.weapon ? ' on' : ''}"><span class="num">${i + 1}</span>${escapeHtml(name)}</div>`
  ).join('');

  bannerEl.textContent = k.banner;
  bannerEl.classList.toggle('hidden', !k.banner);
  bannerEl.classList.toggle('mine', /yours$/.test(k.banner));
}

// Everything the kingdoms need from the world, handed over explicitly so that
// file never has to reach into this one.
Kingdoms.init({
  SX, SY, SZ, SEA,
  scene, camera, player,
  heights, colTop, voxels,
  seed: () => seed,
  hash2, setGen, recomputeColTop, solidAt, setBlock,
  blocks: { GRASS, STONE, CASTLE, RAMPART, BANNER, ARMORY, RACK },
  toast,
  say: (text) => { chatLine(escapeHtml(text), 'system'); chatEl.classList.remove('hidden'); },
  refreshHud: refreshKingdomHud,
  online: () => Net.online(),
  respawnHome: () => { respawn(); refreshKingdomHud(); },
  flash: () => {
    hurtEl.classList.add('show');
    hurtTimer = 0.25;
  },
  swung: () => {
    crosshairEl.style.transform = 'scale(1.6)';
    setTimeout(() => { crosshairEl.style.transform = ''; }, 90);
  },
  slew: (k, i) => Net.sendSlay(k, i),
  conquered: (k) => Net.sendConquer(k),
});

// ----------------------------- Networking -----------------------------
const netStatusEl = document.getElementById('netStatus');
const nameInputEl = document.getElementById('nameInput');
const roomInputEl = document.getElementById('roomInput');
const serverInputEl = document.getElementById('serverInput');

Net.on.welcome = (msg) => {
  // The server's world wins. Rebuilding from its seed and its block list is
  // the only way to be certain both of you are looking at the same place --
  // whatever was in the single-player world is left alone, on disk, for later.
  clearRemotes();
  startWorld(msg.seed, msg.edits, null, true);
  // How far along the war already was when we turned up. Dead soldiers first,
  // then fallen kingdoms, so a kingdom is never re-conquered on arrival.
  for (const [k, list] of Object.entries(msg.slain || {})) {
    for (const i of list) Kingdoms.remoteSlay(Number(k), i);
  }
  for (const k of msg.conquered || []) Kingdoms.remoteConquer(k);
  refreshKingdomHud();
  for (const p of msg.players) moveRemote(p);
  chatLogEl.innerHTML = '';
  chatLine(`You joined <b>${escapeHtml(msg.room)}</b> as <b>${escapeHtml(msg.name)}</b>`, 'system');
  if (msg.players.length) {
    chatLine(`Already here: ${msg.players.map((p) => escapeHtml(p.name)).join(', ')}`, 'system');
  }
  chatEl.classList.remove('hidden');
  drawWho();
};

Net.on.joined = ({ id, name }) => {
  upsertRemote(id, name);
  chatLine(`<b>${escapeHtml(name)}</b> joined`, 'system');
};

Net.on.left = ({ id, name }) => {
  dropRemote(id);
  chatLine(`<b>${escapeHtml(name)}</b> left`, 'system');
};

Net.on.moved = moveRemote;

Net.on.edit = ({ i, b }) => {
  const { x, y, z } = fromIndex(i);
  setBlock(x, y, z, b);
};

Net.on.slay = ({ k, s }) => { Kingdoms.remoteSlay(k, s); refreshKingdomHud(); };
Net.on.conquer = ({ k }) => { Kingdoms.remoteConquer(k); refreshKingdomHud(); };

Net.on.chat = ({ id, name, m }) => {
  sayInChat(name, m);
  if (id !== Net.id() && !playing) toast(`${name}: ${m}`);
};

Net.on.status = (state, message) => {
  netStatusEl.textContent = message;
  netStatusEl.classList.toggle('bad', state === 'failed');
  if (message && playing) toast(message);
  if (state === 'failed' || state === 'offline') {
    clearRemotes();
    whoEl.classList.add('hidden');
  }
  if (message && state !== 'joined') chatLine(escapeHtml(message), 'system');
};

// ----------------------------- Saving -----------------------------
// Only your edits get stored; the untouched terrain is regenerated from the
// seed, which keeps a big world down to a few kilobytes. The key carries a
// version because edits are meaningless against a different terrain generator
// -- bumping it starts a fresh world rather than scattering someone's build
// across an ocean that moved out from under it.
const SAVE_KEY = 'yvow.save.v5';   // v5: 1920-wide world, islands five times wider
let savePending = 0;
// Set while we are deliberately throwing the world away. Without it, the
// `beforeunload` save fires on the way into the reload and writes the old
// world straight back over the one we just deleted.
let discarding = false;

// In a shared world the server keeps the blocks, so writing to local storage
// would only overwrite the single-player world you left behind. Your solo
// build stays exactly where it was until you come back to it.
function queueSave() { if (!Net.online() && !discarding) savePending = 1.2; }

function saveNow() {
  savePending = 0;
  if (Net.online() || discarding) return;
  const flat = new Array(edits.size * 2);
  let i = 0;
  for (const [idx, id] of edits) { flat[i++] = idx; flat[i++] = id; }
  try {
    localStorage.setItem(SAVE_KEY, JSON.stringify({
      seed,
      edits: flat,
      pos: [player.pos.x, player.pos.y, player.pos.z],
      look: [player.yaw, player.pitch],
      sel: selected,
      kingdoms: Kingdoms.saveState(),
    }));
  } catch (err) {
    toast('Could not save - storage is full');
  }
}

function loadSave() {
  try {
    const raw = localStorage.getItem(SAVE_KEY);
    if (!raw) return null;
    return JSON.parse(raw);
  } catch (err) {
    return null;
  }
}

window.addEventListener('beforeunload', saveNow);
document.addEventListener('visibilitychange', () => { if (document.hidden) saveNow(); });

// ----------------------------- Start up -----------------------------
const barFill = document.getElementById('barFill');
const loadingEl = document.getElementById('loading');
const loadingText = document.getElementById('loadingText');
const menuEl = document.getElementById('menu');

const seedValEl = document.getElementById('seedVal');

let totalChunks = 0;
let ready = false;
let enterWhenReady = false;

// Lay a list of [index, blockId] pairs over the generated terrain. Used for
// both a save file and the block list a shared world hands out on arrival.
function applyEditList(flat) {
  const touched = new Set();
  for (let i = 0; i + 1 < flat.length; i += 2) {
    const idx = flat[i];
    if (!Number.isInteger(idx) || idx < 0 || idx >= voxels.length) continue;
    const id = flat[i + 1];
    if (!Number.isInteger(id) || id < 0 || id >= BLOCKS.length) continue;
    voxels[idx] = id;
    edits.set(idx, id);
    const { x, y, z } = fromIndex(idx);
    if (id !== AIR && y > colTop[x + SX * z]) colTop[x + SX * z] = y;
    touched.add(x + SX * z);
  }
  // Anything dug out may have lowered a column's top; fix those up afterwards
  // so the mesher doesn't stop short of blocks that are still standing.
  for (const col of touched) recomputeColTop(col % SX, Math.floor(col / SX));
}

// Build a world from nothing but a seed and a list of changes, and queue every
// chunk for meshing. Runs at start up, and again when you join a shared world
// whose seed is not the one you were just playing -- which is why it has to
// undo the previous world rather than assume it is starting clean.
function startWorld(useSeed, editList, restore, enterAfter) {
  seed = useSeed;
  seedValEl.textContent = seed;

  edits.clear();
  Kingdoms.reset();
  generate();
  if (editList && editList.length) applyEditList(editList);

  spawn = findSpawn();
  if (restore && restore.pos) {
    player.pos.set(restore.pos[0], restore.pos[1], restore.pos[2]);
    player.yaw = restore.look[0];
    player.pitch = restore.look[1];
  } else {
    player.pos.copy(spawn);
  }
  player.vel.set(0, 0, 0);
  // Conquests, weapons and health come back with the save; a shared world then
  // layers the server's version of events on top of this.
  Kingdoms.loadState(restore && restore.kingdoms);
  // Point the camera before the first frame so the view behind the menu is the
  // one you left off looking at, rather than always due north.
  camera.position.set(player.pos.x, player.pos.y + EYE, player.pos.z);
  camera.rotation.set(player.pitch, player.yaw, 0);

  // Throw away the old meshes: on a rebuild these belong to a world that no
  // longer exists, and leaving them in the scene leaks them.
  for (const k of live) dropChunk(k);
  dirty.clear();

  // Mesh what is around the spawn point before letting the player in -- a few
  // hundred chunks rather than the whole map, so the wait stays short however
  // big the world gets. The rest arrives as they walk towards it.
  streamedAt = -1;
  restream(true);
  totalChunks = toBuild.length;
  ready = false;
  enterWhenReady = !!enterAfter;
  barFill.style.width = '0%';
  loadingEl.classList.remove('hidden');
  menuEl.classList.add('hidden');
}

function warmUp() {
  streamChunks(24);   // keep each frame under ~24ms of work
  const pct = totalChunks ? Math.round(((totalChunks - toBuild.length) / totalChunks) * 100) : 100;
  barFill.style.width = pct + '%';
  loadingText.textContent = `Building your world... ${pct}%`;
  if (!toBuild.length) {
    ready = true;
    loadingEl.classList.add('hidden');
    menuEl.classList.remove('hidden');
    // Joining a shared world already was the click, so don't make them click
    // a second time once it has finished building.
    if (enterWhenReady) { enterWhenReady = false; grabPointer(); }
  }
}

const save = loadSave();
buildHotbar();
pick(save ? (save.sel || 0) : 0);
startWorld(save ? save.seed : (Math.floor(Math.random() * 1e9) + 1), save ? save.edits : null, save, false);

function grabPointer() {
  // Chrome refuses a re-lock for a moment right after Esc, and newer versions
  // report that by rejecting a promise rather than throwing.
  try {
    const p = canvas.requestPointerLock();
    if (p && typeof p.catch === 'function') p.catch(() => {});
  } catch (err) { /* the player can just click again */ }
}

document.getElementById('playBtn').addEventListener('click', () => {
  if (ready) grabPointer();
});
document.getElementById('newWorldBtn').addEventListener('click', () => {
  const shared = Net.online();
  const warning = shared
    ? 'Leave this shared world and start a brand new one on your own?'
    : 'Start a brand new world? Everything you built here will be gone.';
  if (!confirm(warning)) return;
  // Stop saving before anything else: the reload below fires `beforeunload`,
  // and a save at that point would put the old world back.
  discarding = true;
  // A shared world lives on the server and is left exactly as it is -- we are
  // only walking away from it. The local one really is thrown away, so that
  // what comes back is a new world, spawning you on your own island.
  if (shared) Net.disconnect();
  localStorage.removeItem(SAVE_KEY);
  location.reload();
});

// ----------------------------- Play together -----------------------------
// Name, world and server are remembered so nobody has to retype them, and the
// name is kept separately from the rest because it is yours either way.
const NAME_KEY = 'yvow.name';
const ROOM_KEY = 'yvow.room';
const SERVER_KEY = 'yvow.server';

function suggestedServer() {
  // Served from the play-together server itself? Then it is also the websocket,
  // which is the common case for two people on the same wifi.
  if (location.protocol === 'http:' || location.protocol === 'https:') {
    const scheme = location.protocol === 'https:' ? 'wss://' : 'ws://';
    return scheme + location.host;
  }
  return 'ws://localhost:8787';
}

nameInputEl.value = localStorage.getItem(NAME_KEY) || '';
roomInputEl.value = localStorage.getItem(ROOM_KEY) || '';
serverInputEl.value = localStorage.getItem(SERVER_KEY) || suggestedServer();

const togetherEl = document.getElementById('together');
document.getElementById('togetherToggle').addEventListener('click', () => {
  togetherEl.classList.toggle('hidden');
  if (!togetherEl.classList.contains('hidden') && !roomInputEl.value) roomInputEl.focus();
});

document.getElementById('joinBtn').addEventListener('click', () => {
  if (!ready) return;
  const name = nameInputEl.value.trim() || 'Builder';
  const room = roomInputEl.value.trim();
  let url = serverInputEl.value.trim();
  if (!room) {
    netStatusEl.textContent = 'Type a world name you both agree on first.';
    netStatusEl.classList.add('bad');
    roomInputEl.focus();
    return;
  }
  if (!url) {
    netStatusEl.textContent = 'Type the address of your play-together server.';
    netStatusEl.classList.add('bad');
    return;
  }
  // Forgiving about the scheme: ws:// is what we need, but a plain host or a
  // pasted http:// address is the obvious thing to type.
  if (/^https?:\/\//.test(url)) url = url.replace(/^http/, 'ws');
  else if (!/^wss?:\/\//.test(url)) url = (location.protocol === 'https:' ? 'wss://' : 'ws://') + url;
  if (location.protocol === 'https:' && url.startsWith('ws://')) {
    netStatusEl.textContent = 'This page is https, so the server address has to start with wss://';
    netStatusEl.classList.add('bad');
    return;
  }

  localStorage.setItem(NAME_KEY, name);
  localStorage.setItem(ROOM_KEY, room);
  localStorage.setItem(SERVER_KEY, url);

  // Hand over whatever seed we are already playing: it is only used if this
  // world does not exist on the server yet, in which case we have just made it.
  Net.connect({ url, room, name, seed });
});

// ----------------------------- Main loop -----------------------------
let last = performance.now();
let hudTimer = 0;

function frame(now) {
  requestAnimationFrame(frame);
  const dt = Math.min(0.05, (now - last) / 1000);
  last = now;

  if (!ready) {
    warmUp();
  } else if (playing) {
    // Typing freezes you in place rather than letting you walk off a cliff
    // mid-sentence, but the world (and everyone in it) carries on.
    if (!chatting) updatePlayer(dt);
    updateTarget();
    Net.sendMove(player.pos, player.yaw, player.pitch);

    if (heldButton >= 0) {
      holdTimer -= dt;
      if (holdTimer <= 0) {
        holdTimer = 0.16;
        if (heldButton === 0) {
          if (Kingdoms.mode() === 'fight') Kingdoms.attack();
          else breakBlock();
        } else if (heldButton === 2) placeBlock();
      }
    }

    hudTimer -= dt;
    if (hudTimer <= 0) {
      hudTimer = 0.12;
      coordsEl.textContent =
        `${Math.floor(player.pos.x)}, ${Math.floor(player.pos.y)}, ${Math.floor(player.pos.z)}`;
    }
  } else {
    outline.visible = false;
  }

  // Everybody else keeps moving whether or not you are paused -- but a royal
  // army only gets to come for you while you are actually in the world.
  updateRemotes(dt);
  if (playing) {
    Kingdoms.update(dt);
    refreshKingdomHud();
  }
  if (hurtTimer > 0) {
    hurtTimer -= dt;
    if (hurtTimer <= 0) hurtEl.classList.remove('show');
  }

  if (toastTimer > 0) {
    toastTimer -= dt;
    if (toastTimer <= 0) toastEl.classList.remove('show');
  }
  if (savePending > 0) {
    savePending -= dt;
    if (savePending <= 0) saveNow();
  }
  // Let a quiet chat log fade out, unless the box is open and waiting on you.
  if (chatFade > 0 && !chatting) {
    chatFade -= dt;
    if (chatFade <= 0) chatLogEl.classList.remove('awake');
  }

  flushDirty(playing ? 4 : 1);
  // Keep the ground ahead of you built. The budget is time rather than a chunk
  // count because chunks vary hugely in how much is in them, and a frame spent
  // on open ocean should not cost the same as one over a forest.
  restream(false);
  streamChunks(playing ? 6 : 3);
  updateVisibility();
  renderer.render(scene, camera);
}
requestAnimationFrame(frame);
