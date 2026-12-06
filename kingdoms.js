/* ----------------------------- Kingdoms -----------------------------
 * Every big island is somebody else's: a castle, a king and queen, and a royal
 * army that will come for you while the island is still theirs. Wipe out the
 * army and the royals surrender, which unlocks the armory inside the castle and
 * hands you the island for good.
 *
 * This file knows nothing about the rest of the game except what `init` is
 * handed, so the sandbox carries on working with none of it switched on.
 */
const Kingdoms = (() => {
  let W = null;            // the slice of the game world we are given

  // ----------------------------- Tuning -----------------------------
  const CASTLE_R = 30;         // half the outer wall, so a 61 x 61 footprint
  const KEEP_R = 10;           // half the inner keep
  const WALL_H = 7;
  const TOWER_H = 13;
  const KEEP_H = 11;

  const NOTICE = 34;           // how far a soldier can spot you
  const GIVE_UP = 88;          // and how far you have to get for them to lose you
  const SOLDIER_SPEED = 3.4;
  const SOLDIER_REACH = 2.4;
  const SOLDIER_SWING = 1.15;  // seconds between blows
  const SOLDIER_HIT = 7;

  const PLAYER_HP = 100;
  const REGEN_DELAY = 6;       // seconds out of trouble before you start healing
  const REGEN_RATE = 7;

  // Only the island you are standing on is ever simulated or drawn.
  const ACTIVE_RANGE = 1.25;   // times the island radius

  // ----------------------------- Weapons -----------------------------
  // The two you start with are deliberately feeble; everything better is
  // locked inside somebody's armory.
  const WEAPONS = [
    { name: 'Stick',          kind: 'melee',  dmg: 7,  cd: 0.45, reach: 3.2, color: 0x9a7246 },
    { name: 'Rock',           kind: 'ranged', dmg: 6,  cd: 0.70, speed: 34, color: 0x8d9299 },
    { name: 'Sword',          kind: 'melee',  dmg: 20, cd: 0.50, reach: 3.7, color: 0xd8dde4 },
    { name: 'Bow',            kind: 'ranged', dmg: 15, cd: 0.70, speed: 48, color: 0xb98a4b },
    { name: 'Crossbow',       kind: 'ranged', dmg: 28, cd: 1.00, speed: 62, color: 0x7f6a44 },
    { name: 'Royal Crossbow', kind: 'ranged', dmg: 44, cd: 1.10, speed: 74, color: 0xe8c33f },
  ];
  const STARTING_WEAPONS = 2;        // Stick and Rock
  const REWARD_ORDER = [2, 3, 4, 5]; // what each armory hands over, in turn

  const NAMES = [
    'Aldermoor', 'Brackenhold', 'Castellan', 'Dunwater', 'Eastmarch',
    'Fallowmere', 'Greyharbour', 'Hollowfen', 'Ironvale', 'Jarrowind',
    'Kestrelrock', 'Larkspur', 'Mournhill', 'Northreach', 'Oakenshield',
  ];

  // ----------------------------- State -----------------------------
  let kingdoms = [];           // one per island that has a castle
  let active = -1;             // index of the kingdom currently simulated
  let mode = 'build';          // 'build' | 'fight'
  let hp = PLAYER_HP, maxHp = PLAYER_HP;
  let hurtAt = -99;
  let owned = new Set();       // kingdom indices you have taken
  let weapons = [];            // weapon indices you have
  let weapon = 0;              // which of `weapons` is in hand
  let swingAt = -99;
  let shots = [];              // arrows, rocks and bolts in flight
  let dead = false;
  let banner = '';

  // ----------------------------- Helpers -----------------------------
  const rand = (a, b, c) => W.hash2(a, b, (W.seed() + c) | 0);

  // Highest standing surface at a column, searching near a height we already
  // expect. Castle floors and courtyards are not in `heights`, which only ever
  // describes the terrain, so anything indoors has to be looked up for real.
  function groundAt(x, z, near) {
    const ix = Math.floor(x), iz = Math.floor(z);
    if (ix < 0 || iz < 0 || ix >= W.SX || iz >= W.SZ) return null;
    const from = Math.min(W.SY - 2, Math.floor(near) + 3);
    for (let y = from; y >= 1; y--) {
      if (W.solidAt(ix, y, iz) && !W.solidAt(ix, y + 1, iz) && !W.solidAt(ix, y + 2, iz)) return y + 1;
    }
    return null;
  }

  function kingdomAt(x, z) {
    for (let k = 0; k < kingdoms.length; k++) {
      const kd = kingdoms[k];
      if (Math.hypot(x - kd.x, z - kd.z) < kd.r * ACTIVE_RANGE) return k;
    }
    return -1;
  }

  // ----------------------------- Castle building -----------------------------
  // Castles are written straight into the voxels at world-generation time, so
  // both players in a shared world get exactly the same one from the seed.
  function buildCastle(isle, k) {
    const B = W.blocks;
    const cx = Math.round(isle.x), cz = Math.round(isle.z);
    const pad = CASTLE_R + 5;

    // Level the ground first: a castle half-buried in a hillside is no use to
    // anybody, and the army needs somewhere flat to form up.
    let sum = 0, n = 0;
    for (let z = cz - pad; z <= cz + pad; z += 3) {
      for (let x = cx - pad; x <= cx + pad; x += 3) {
        if (x < 0 || z < 0 || x >= W.SX || z >= W.SZ) continue;
        sum += W.heights[x + W.SX * z];
        n++;
      }
    }
    const base = Math.max(W.SEA + 2, Math.round(sum / Math.max(1, n)));

    for (let z = cz - pad; z <= cz + pad; z++) {
      for (let x = cx - pad; x <= cx + pad; x++) {
        if (x < 1 || z < 1 || x >= W.SX - 1 || z >= W.SZ - 1) continue;
        const col = x + W.SX * z;
        // Clear whatever stood here (trees, mostly) and fill up to the platform.
        for (let y = base + 1; y <= W.colTop[col]; y++) W.setGen(x, y, z, 0);
        for (let y = 1; y <= base; y++) {
          if (!W.solidAt(x, y, z)) W.setGen(x, y, z, y === base ? B.GRASS : B.STONE);
        }
        W.setGen(x, base, z, insideWalls(x - cx, z - cz) ? B.CASTLE : B.GRASS);
        W.heights[col] = base;
        W.recomputeColTop(x, z);
      }
    }

    const door = [];
    const wall = (x, y, z, id) => W.setGen(cx + x, y, cz + z, id);

    // Outer wall, two blocks thick, with a gap for the gate on the south side.
    for (let z = -CASTLE_R; z <= CASTLE_R; z++) {
      for (let x = -CASTLE_R; x <= CASTLE_R; x++) {
        const edge = Math.abs(x) >= CASTLE_R - 1 || Math.abs(z) >= CASTLE_R - 1;
        if (!edge) continue;
        const gate = z >= CASTLE_R - 1 && Math.abs(x) <= 3;
        for (let y = 1; y <= WALL_H; y++) {
          if (gate && y <= 5) continue;
          wall(x, base + y, z, B.CASTLE);
        }
        // Crenellations: every other block along the very top.
        if (((x + z) & 1) === 0) wall(x, base + WALL_H + 1, z, B.RAMPART);
      }
    }

    // A tower on each corner, so the place reads as a castle from a distance.
    for (const sx of [-1, 1]) {
      for (const sz of [-1, 1]) {
        const tx = sx * (CASTLE_R - 3), tz = sz * (CASTLE_R - 3);
        for (let z = -3; z <= 3; z++) {
          for (let x = -3; x <= 3; x++) {
            const ring = Math.abs(x) === 3 || Math.abs(z) === 3;
            for (let y = 1; y <= TOWER_H; y++) {
              if (ring) wall(tx + x, base + y, tz + z, B.CASTLE);
              else if (y === TOWER_H) wall(tx + x, base + y, tz + z, B.RAMPART);
            }
            if (ring && ((x + z) & 1) === 0) wall(tx + x, base + TOWER_H + 1, tz + z, B.RAMPART);
          }
        }
      }
    }

    // The keep, with its own doorway facing the gate.
    for (let z = -KEEP_R; z <= KEEP_R; z++) {
      for (let x = -KEEP_R; x <= KEEP_R; x++) {
        const ring = Math.abs(x) >= KEEP_R - 1 || Math.abs(z) >= KEEP_R - 1;
        const doorway = z >= KEEP_R - 1 && Math.abs(x) <= 2;
        for (let y = 1; y <= KEEP_H; y++) {
          if (ring && !(doorway && y <= 5)) wall(x, base + y, z, B.CASTLE);
        }
        wall(x, base + KEEP_H + 1, z, B.RAMPART);           // roof
        if (ring && Math.abs(z) >= KEEP_R - 1 && Math.abs(x) <= 4 && ((x & 1) === 0)) {
          wall(x, base + 4, z + (z > 0 ? 1 : -1), B.BANNER); // banners either end
        }
      }
    }

    // The armory: a sealed room across the back of the keep. Its door is the
    // whole point of the fight, so it gets remembered rather than just drawn.
    const az = -KEEP_R + 1, az2 = -2;
    for (let x = -KEEP_R + 1; x <= KEEP_R - 1; x++) {
      for (let y = 1; y <= 5; y++) {
        const isDoor = Math.abs(x) <= 1 && y <= 4;
        if (isDoor) {
          wall(x, base + y, az2, B.ARMORY);
          door.push([cx + x, base + y, cz + az2]);
        } else {
          wall(x, base + y, az2, B.CASTLE);
        }
      }
    }
    // Weapon racks along the back wall, behind that door.
    for (let x = -KEEP_R + 3; x <= KEEP_R - 3; x += 2) {
      wall(x, base + 1, az + 1, B.RACK);
      wall(x, base + 2, az + 1, B.RACK);
    }

    return { base, cx, cz, door, az2 };
  }

  // Lets the levelling pass lay a flagstone courtyard inside the walls and
  // leave plain grass outside, in a single sweep.
  function insideWalls(dx, dz) {
    return Math.abs(dx) <= CASTLE_R && Math.abs(dz) <= CASTLE_R;
  }

  // ----------------------------- Figures -----------------------------
  // Everybody in this world is a stack of boxes, the player's friends included.
  function box(w, h, d, y, color, parent) {
    const m = new THREE.Mesh(
      new THREE.BoxGeometry(w, h, d),
      new THREE.MeshBasicMaterial({ color })
    );
    m.position.y = y;
    parent.add(m);
    return m;
  }

  function makeFigure(kind) {
    const g = new THREE.Group();
    const skin = kind === 'king' ? 0xd9a06b : kind === 'queen' ? 0xe3b183 : 0xc98f5e;
    const cloth = kind === 'king' ? 0x6b3fa0 : kind === 'queen' ? 0xb4306a : 0x4a5560;

    box(0.56, 0.72, 0.3, 0.36, cloth, g);                 // legs
    box(0.62, 0.72, 0.34, 1.08, cloth, g);                // body
    const head = box(0.46, 0.46, 0.46, 1.66, skin, g);
    const visor = new THREE.Mesh(
      new THREE.BoxGeometry(0.47, 0.1, 0.02),
      new THREE.MeshBasicMaterial({ color: 0x20262e })
    );
    visor.position.set(0, 0.05, -0.24);
    head.add(visor);

    if (kind === 'soldier') {
      box(0.52, 0.16, 0.52, 1.94, 0x9aa3ad, g);           // helmet
      box(0.12, 0.9, 0.12, 1.25, 0xd8dde4, g).position.x = 0.42;   // a drawn blade
    } else {
      // Crowns: the king's is taller, the queen's wider, both unmistakably gold.
      const c = box(kind === 'king' ? 0.4 : 0.52, kind === 'king' ? 0.26 : 0.16, 0.4, 1.99, 0xe8c33f, g);
      c.name = 'crown';
    }
    return { group: g, head };
  }

  function nameTag(text, color) {
    const pad = 8, size = 30;
    const probe = document.createElement('canvas').getContext('2d');
    probe.font = `bold ${size}px "Trebuchet MS", sans-serif`;
    const c = document.createElement('canvas');
    c.width = Math.ceil(probe.measureText(text).width) + pad * 2;
    c.height = size + pad * 2;
    const g = c.getContext('2d');
    g.font = `bold ${size}px "Trebuchet MS", sans-serif`;
    g.fillStyle = 'rgba(8,12,18,0.72)';
    g.beginPath();
    g.roundRect(0, 0, c.width, c.height, 9);
    g.fill();
    g.fillStyle = color;
    g.textBaseline = 'middle';
    g.fillText(text, pad, c.height / 2 + 2);
    // Unlike a player's name tag, this one is depth tested: the royals should
    // not be visible through their own walls before you have got inside.
    const s = new THREE.Sprite(new THREE.SpriteMaterial({
      map: new THREE.CanvasTexture(c), transparent: true,
    }));
    s.scale.set((c.width / c.height) * 0.4, 0.4, 1);
    s.position.y = 2.2;
    return s;
  }

  function disposeFigure(f) {
    if (!f || !f.group) return;
    W.scene.remove(f.group);
    f.group.traverse((o) => {
      if (o.geometry) o.geometry.dispose();
      if (o.material) {
        if (o.material.map) o.material.map.dispose();
        o.material.dispose();
      }
    });
    f.group = null;
  }

  // ----------------------------- Setting kingdoms up -----------------------------
  function generate(islandList) {
    kingdoms = [];
    for (let i = 0; i < islandList.length; i++) {
      const isle = islandList[i];
      if (!isle.kingdom) continue;
      const k = kingdoms.length;
      const built = buildCastle(isle, k);
      // Strength decides both how many soldiers turn out and how tough each one
      // is, and it is shown to you up front so you can pick your first fight.
      const strength = 1 + Math.floor(rand(k, 7, 31) * 9);
      kingdoms.push({
        name: NAMES[Math.floor(rand(k, 11, 57) * NAMES.length)],
        x: isle.x, z: isle.z, r: isle.r,
        strength,
        armySize: 7 + strength,
        soldierHp: 22 + strength * 3,
        ...built,
        soldiers: [],
        king: null,
        queen: null,
        spawned: false,
      });
    }
  }

  // Soldier posts are worked out from the seed, so both players in a shared
  // world are fighting the very same army in the very same places.
  function postFor(kd, i) {
    const ring = i < kd.armySize * 0.45;
    const ang = rand(kd.cx + i, kd.cz, 71 + i) * Math.PI * 2;
    // Courtyard posts go in the gap between the keep and the outer wall, so
    // nobody starts the fight shut inside the throne room.
    const rad = ring
      ? KEEP_R + 4 + rand(i, 3, 83) * (CASTLE_R - KEEP_R - 8)
      : CASTLE_R + 6 + rand(i, 5, 97) * 46;               // out on the island
    return { x: kd.cx + Math.cos(ang) * rad, z: kd.cz + Math.sin(ang) * rad };
  }

  function spawnArmy(k) {
    const kd = kingdoms[k];
    if (kd.spawned) return;
    kd.spawned = true;
    kd.soldiers = [];

    for (let i = 0; i < kd.armySize; i++) {
      const post = postFor(kd, i);
      const y = groundAt(post.x, post.z, kd.base + 2);
      const s = {
        i,
        x: post.x, y: y === null ? kd.base + 1 : y, z: post.z,
        home: post,
        yaw: rand(i, 9, 13) * Math.PI * 2,
        hp: kd.soldierHp,
        down: false,
        state: 'guard',
        swingAt: -99,
        stuckFor: 0,
        lastX: post.x, lastZ: post.z,
        fig: null,
      };
      if (kd.slain && kd.slain.has(i)) { s.hp = 0; s.down = true; }
      kd.soldiers.push(s);
    }

    // The royals wait in the throne room, in front of their armory door.
    // Far enough apart that their two name tags do not sit on top of each other.
    const place = (dx) => ({ x: kd.cx + dx, y: kd.base + 1, z: kd.cz + kd.az2 + 3 });
    kd.king = { ...place(-3), yaw: 0, fig: null, kind: 'king' };
    kd.queen = { ...place(3), yaw: 0, fig: null, kind: 'queen' };
  }

  function showFigures(k) {
    const kd = kingdoms[k];
    for (const s of kd.soldiers) {
      if (s.down || s.fig) continue;
      s.fig = makeFigure('soldier');
      W.scene.add(s.fig.group);
    }
    for (const r of [kd.king, kd.queen]) {
      if (!r || r.fig) continue;
      r.fig = makeFigure(r.kind);
      r.fig.group.add(nameTag(r.kind === 'king' ? `King of ${kd.name}` : `Queen of ${kd.name}`, '#ffd977'));
      W.scene.add(r.fig.group);
    }
  }

  function hideFigures(k) {
    const kd = kingdoms[k];
    for (const s of kd.soldiers) { disposeFigure(s.fig); s.fig = null; }
    for (const r of [kd.king, kd.queen]) { if (r) { disposeFigure(r.fig); r.fig = null; } }
  }

  // ----------------------------- The fight -----------------------------
  function aliveCount(kd) {
    let n = 0;
    for (const s of kd.soldiers) if (!s.down) n++;
    return n;
  }

  function hurtPlayer(amount) {
    if (dead || owned.has(active)) return;
    hp -= amount;
    hurtAt = performance.now() / 1000;
    W.flash();
    if (hp <= 0) { hp = 0; die(); }
  }

  function die() {
    dead = true;
    W.toast('You were struck down - back to your island');
    W.say(`You fell fighting ${active >= 0 ? kingdoms[active].name : 'the royal army'}.`);
    // The kingdom picks itself back up, so every assault starts fresh. Not in a
    // shared world though: raising soldiers your friend has already killed would
    // leave the two of you fighting different armies.
    if (active >= 0 && !owned.has(active) && !W.online()) resetKingdom(active);
    setTimeout(() => {
      hp = maxHp;
      dead = false;
      W.respawnHome();
    }, 900);
  }

  function resetKingdom(k) {
    const kd = kingdoms[k];
    hideFigures(k);
    kd.spawned = false;
    kd.slain = new Set();
    spawnArmy(k);
  }

  // Killing the last soldier is the whole victory condition: the royals give up
  // on the spot rather than having to be hunted down one at a time. `quiet`
  // only means "we heard this from the other player" -- the island, the armory
  // and the reward are the same either way, it just must not echo back.
  function checkSurrender(k, quiet) {
    const kd = kingdoms[k];
    if (owned.has(k) || aliveCount(kd) > 0) return;
    owned.add(k);
    openArmory(k);
    const reward = grantReward();
    W.say(`The army of ${kd.name} is beaten. The king and queen surrender - ${kd.name} is yours.`);
    W.toast(reward ? `${kd.name} is yours - armory open: ${reward}` : `${kd.name} is yours`);
    if (!quiet) W.conquered(k);
  }

  function openArmory(k) {
    const kd = kingdoms[k];
    for (const [x, y, z] of kd.door) W.setBlock(x, y, z, 0, false);
    // The royals drop their crowns once they have given up.
    for (const r of [kd.king, kd.queen]) {
      if (!r || !r.fig) continue;
      const crown = r.fig.group.children.find((c) => c.name === 'crown');
      if (crown) crown.visible = false;
    }
  }

  function grantReward() {
    for (const w of REWARD_ORDER) {
      if (!weapons.includes(w)) {
        weapons.push(w);
        weapon = weapons.length - 1;
        W.refreshHud();
        return WEAPONS[w].name;
      }
    }
    maxHp += 20;
    hp = maxHp;
    W.refreshHud();
    return 'stronger armour (+20 health)';
  }

  function killSoldier(k, i, quiet) {
    const kd = kingdoms[k];
    const s = kd.soldiers[i];
    if (!s || s.down) return;
    s.down = true;
    s.hp = 0;
    disposeFigure(s.fig);
    s.fig = null;
    if (!kd.slain) kd.slain = new Set();
    kd.slain.add(i);
    if (!quiet) {
      W.slew(k, i);
      const left = aliveCount(kd);
      if (left > 0) W.toast(`${left} of ${kd.name}'s army left`);
    }
    checkSurrender(k, quiet);
  }

  // ----------------------------- Attacking -----------------------------
  function current() {
    return WEAPONS[weapons[weapon]];
  }

  function attack() {
    if (dead || mode !== 'fight' || !weapons.length) return;
    const now = performance.now() / 1000;
    const w = current();
    if (now - swingAt < w.cd) return;
    swingAt = now;
    W.swung();
    if (w.kind === 'melee') meleeSwing(w);
    else fire(w);
  }

  function meleeSwing(w) {
    if (active < 0) return;
    const kd = kingdoms[active];
    const eye = W.camera.position;
    const dir = new THREE.Vector3();
    W.camera.getWorldDirection(dir);

    let best = null, bestDot = 0.55;   // roughly a 110 degree swing in front
    for (const s of kd.soldiers) {
      if (s.down) continue;
      const to = new THREE.Vector3(s.x - eye.x, s.y + 1 - eye.y, s.z - eye.z);
      const d = to.length();
      if (d > w.reach) continue;
      const dot = to.normalize().dot(dir);
      if (dot > bestDot) { bestDot = dot; best = s; }
    }
    if (best) damageSoldier(active, best, w.dmg);
  }

  function fire(w) {
    const dir = new THREE.Vector3();
    W.camera.getWorldDirection(dir);
    const mesh = new THREE.Mesh(
      new THREE.BoxGeometry(0.12, 0.12, 0.6),
      new THREE.MeshBasicMaterial({ color: w.color })
    );
    mesh.position.copy(W.camera.position);
    mesh.lookAt(mesh.position.clone().add(dir));
    W.scene.add(mesh);
    shots.push({
      mesh,
      pos: W.camera.position.clone(),
      vel: dir.clone().multiplyScalar(w.speed),
      dmg: w.dmg,
      life: 3,
    });
  }

  function damageSoldier(k, s, dmg) {
    if (s.down) return;
    s.hp -= dmg;
    s.state = 'chase';
    if (s.hp <= 0) killSoldier(k, s.i, false);
    else if (s.fig) {
      // A quick red flash, so a hit that does not kill still reads as a hit.
      s.fig.group.traverse((o) => { if (o.material && o.material.color) o.material.color.offsetHSL(0, 0, 0.25); });
      setTimeout(() => {
        if (s.fig) s.fig.group.traverse((o) => { if (o.material && o.material.color) o.material.color.offsetHSL(0, 0, -0.25); });
      }, 90);
    }
  }

  function updateShots(dt) {
    for (let i = shots.length - 1; i >= 0; i--) {
      const a = shots[i];
      a.life -= dt;
      const step = a.vel.clone().multiplyScalar(dt);
      a.pos.add(step);
      a.mesh.position.copy(a.pos);
      a.vel.y -= 11 * dt;          // a little drop, so aiming far means aiming high

      let done = a.life <= 0;
      if (!done && W.solidAt(Math.floor(a.pos.x), Math.floor(a.pos.y), Math.floor(a.pos.z))) done = true;
      if (!done && active >= 0) {
        const kd = kingdoms[active];
        for (const s of kd.soldiers) {
          if (s.down) continue;
          if (Math.abs(a.pos.x - s.x) < 0.65 && Math.abs(a.pos.z - s.z) < 0.65 &&
              a.pos.y > s.y - 0.2 && a.pos.y < s.y + 2.1) {
            damageSoldier(active, s, a.dmg);
            done = true;
            break;
          }
        }
      }
      if (done) {
        W.scene.remove(a.mesh);
        a.mesh.geometry.dispose();
        a.mesh.material.dispose();
        shots.splice(i, 1);
      }
    }
  }

  // ----------------------------- Soldiers -----------------------------
  function stepSoldier(kd, s, dt, hostile) {
    const px = W.player.pos.x, py = W.player.pos.y, pz = W.player.pos.z;
    const d = Math.hypot(px - s.x, pz - s.z);

    if (!hostile) s.state = 'guard';
    else if (s.state === 'guard' && d < NOTICE) s.state = 'chase';
    else if (s.state !== 'guard' && d > GIVE_UP) s.state = 'guard';

    let aimX = s.x, aimZ = s.z, speed = 0;
    if (s.state === 'chase') {
      if (d > SOLDIER_REACH) { aimX = px; aimZ = pz; speed = SOLDIER_SPEED; }
      if (d <= SOLDIER_REACH + 0.4 && Math.abs(py - s.y) < 3) {
        const now = performance.now() / 1000;
        if (now - s.swingAt > SOLDIER_SWING) { s.swingAt = now; hurtPlayer(SOLDIER_HIT); }
      }
    } else {
      // Drift back to the post they were given.
      const hd = Math.hypot(s.home.x - s.x, s.home.z - s.z);
      if (hd > 2) { aimX = s.home.x; aimZ = s.home.z; speed = SOLDIER_SPEED * 0.45; }
    }

    if (speed > 0) {
      const dx = aimX - s.x, dz = aimZ - s.z;
      const len = Math.hypot(dx, dz) || 1;
      s.yaw = Math.atan2(-dx, -dz);
      let nx = s.x + (dx / len) * speed * dt;
      let nz = s.z + (dz / len) * speed * dt;
      let ny = groundAt(nx, nz, s.y);
      // A step they cannot make is a wall: slide along it instead of standing
      // there pushing, which is what makes them look for the gate.
      if (ny === null || ny - s.y > 1.2) {
        nx = s.x + (dz / len) * speed * dt;
        nz = s.z - (dx / len) * speed * dt;
        ny = groundAt(nx, nz, s.y);
      }
      if (ny !== null && ny - s.y <= 1.2) { s.x = nx; s.z = nz; s.y = ny; }
    }

    if (s.fig) {
      s.fig.group.position.set(s.x, s.y, s.z);
      s.fig.group.rotation.y = s.yaw;
    }
  }

  // ----------------------------- Per frame -----------------------------
  function update(dt) {
    if (!W || !kingdoms.length) return;

    const was = active;
    active = kingdomAt(W.player.pos.x, W.player.pos.z);
    if (was !== active) {
      if (was >= 0) hideFigures(was);
      if (active >= 0) {
        spawnArmy(active);
        showFigures(active);
        const kd = kingdoms[active];
        W.say(owned.has(active)
          ? `You walk into ${kd.name}. It is yours.`
          : `You set foot in ${kd.name}. Their army has ${aliveCount(kd)} soldiers.`);
      } else {
        banner = '';
      }
    }

    if (active >= 0) {
      const kd = kingdoms[active];
      const hostile = !owned.has(active) && !dead;
      for (const s of kd.soldiers) {
        if (!s.down) stepSoldier(kd, s, dt, hostile);
      }
      for (const r of [kd.king, kd.queen]) {
        if (r && r.fig) {
          r.fig.group.position.set(r.x, r.y, r.z);
          // The royals watch you cross their throne room.
          r.fig.group.rotation.y = Math.atan2(r.x - W.player.pos.x, r.z - W.player.pos.z);
        }
      }
      // Worked out every frame rather than on arrival, so the count ticks down
      // as you fight and the banner flips the moment the island changes hands.
      banner = owned.has(active)
        ? `${kd.name} - yours`
        : `${kd.name} - strength ${kd.strength}, ${aliveCount(kd)} soldiers`;
    }

    updateShots(dt);

    const now = performance.now() / 1000;
    if (!dead && hp < maxHp && now - hurtAt > REGEN_DELAY) {
      hp = Math.min(maxHp, hp + REGEN_RATE * dt);
    }
  }

  // ----------------------------- Saving -----------------------------
  function saveState() {
    return {
      owned: [...owned],
      weapons: weapons.slice(),
      weapon,
      maxHp,
      slain: kingdoms.map((kd) => (kd.slain ? [...kd.slain] : [])),
    };
  }

  function loadState(s) {
    owned = new Set();
    weapons = [];
    for (let i = 0; i < STARTING_WEAPONS; i++) weapons.push(i);
    weapon = 0;
    maxHp = PLAYER_HP;
    hp = PLAYER_HP;
    dead = false;
    active = -1;
    for (const kd of kingdoms) { kd.slain = new Set(); kd.spawned = false; }

    if (s) {
      for (const k of s.owned || []) if (k < kingdoms.length) owned.add(k);
      for (const w of s.weapons || []) if (!weapons.includes(w) && WEAPONS[w]) weapons.push(w);
      weapon = Math.min(s.weapon || 0, weapons.length - 1);
      maxHp = s.maxHp || PLAYER_HP;
      hp = maxHp;
      (s.slain || []).forEach((list, k) => {
        if (k < kingdoms.length) kingdoms[k].slain = new Set(list);
      });
    }
    // A kingdom you already own has no army left standing.
    for (const k of owned) {
      const kd = kingdoms[k];
      kd.slain = new Set();
      for (let i = 0; i < kd.armySize; i++) kd.slain.add(i);
    }
    W.refreshHud();
  }

  // ----------------------------- Co-op -----------------------------
  // Both players grow the same army from the same seed, so only the news that
  // changes it has to travel: who died, and which kingdom has fallen.
  function remoteSlay(k, i) {
    if (k >= kingdoms.length) return;
    const kd = kingdoms[k];
    if (!kd.spawned) {
      if (!kd.slain) kd.slain = new Set();
      kd.slain.add(i);
      return;
    }
    killSoldier(k, i, true);
  }

  function remoteConquer(k) {
    if (k >= kingdoms.length || owned.has(k)) return;
    const kd = kingdoms[k];
    owned.add(k);
    if (!kd.slain) kd.slain = new Set();
    for (let i = 0; i < kd.armySize; i++) kd.slain.add(i);
    if (kd.spawned) {
      for (const s of kd.soldiers) { s.hp = 0; s.down = true; disposeFigure(s.fig); s.fig = null; }
      openArmory(k);
    } else {
      // Not loaded in: open the door in the voxels anyway, so it is already
      // open whenever we do walk over there.
      for (const [x, y, z] of kd.door) W.setBlock(x, y, z, 0, false);
    }
    W.say(`${kd.name} has fallen. It belongs to you both now.`);
    W.refreshHud();
  }

  // ----------------------------- Wiring -----------------------------
  return {
    init(world) { W = world; },
    generate,
    loadState,
    saveState,
    update,
    attack,
    remoteSlay,
    remoteConquer,
    reset() { for (let k = 0; k < kingdoms.length; k++) if (kingdoms[k].spawned) hideFigures(k); },

    toggleMode() {
      mode = mode === 'build' ? 'fight' : 'build';
      W.refreshHud();
      W.toast(mode === 'fight' ? 'Fight mode - left click attacks' : 'Build mode - left click digs');
      return mode;
    },
    mode: () => mode,
    pickWeapon(i) {
      if (i < 0 || i >= weapons.length) return;
      weapon = i;
      W.refreshHud();
    },
    cycleWeapon(d) {
      if (!weapons.length) return;
      weapon = (weapon + d + weapons.length) % weapons.length;
      W.refreshHud();
    },
    hud: () => ({
      mode, hp: Math.round(hp), maxHp, banner, dead,
      weapons: weapons.map((w) => WEAPONS[w].name),
      weapon,
      owned: owned.size,
      total: kingdoms.length,
    }),
    count: () => kingdoms.length,
    ownedCount: () => owned.size,
    isOwned: (k) => owned.has(k),
    at: (x, z) => kingdomAt(x, z),
    info: (k) => kingdoms[k],
  };
})();
