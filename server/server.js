/* ============== YOUR VERY OWN WORLD - PLAY TOGETHER SERVER ==============
 * Holds the authoritative copy of each shared world and relays everything that
 * happens in it. The game stays a folder of static files; this is the only part
 * that needs somewhere to run.
 *
 *   cd server && npm install && npm start
 *
 * It also serves the game itself over http, so two people on the same wifi can
 * open http://<this-machine's-ip>:8787 and land in the same world.
 *
 * The server owns the world rather than one of the players, so a build sticks
 * around after everybody logs off and whoever turns up next sees it.
 */
'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const { WebSocketServer } = require('ws');

const PORT = Number(process.env.PORT) || 8787;
const GAME_DIR = path.resolve(__dirname, '..');
const ROOM_DIR = path.resolve(process.env.ROOM_DIR || path.join(__dirname, 'rooms'));

// Must match game.js. Edits travel as raw voxel indices, which mean nothing
// without the exact world dimensions that produced them, so a client on a
// different generator is turned away instead of being allowed to scribble.
const WORLD = 'v5';
const SX = 1920, SY = 64, SZ = 1920;
const VOXEL_COUNT = SX * SY * SZ;
const BLOCK_IDS = 28;          // must be >= BLOCKS.length in game.js
const MAX_KINGDOMS = 32;
const MAX_ARMY = 64;

const MAX_PLAYERS = 8;
const MAX_ROOMS = 64;
const MAX_EDITS = 300000;      // a few MB of room file; far more than two builders need
const MAX_CHAT = 200;
const MAX_NAME = 16;
const MAX_ROOM_NAME = 24;
const MAX_FRAME = 4096;        // no single message needs to be bigger than this
const MOVE_RATE = 30;          // messages per second, per client, before dropping
const EDIT_RATE = 80;
const CHAT_RATE = 4;
const SAVE_DELAY = 3000;       // debounce, so a burst of digging is one write
const PING_EVERY = 15000;

// ----------------------------- Rooms -----------------------------
// name -> { seed, edits: Map<voxelIndex, blockId>, clients: Set, saveTimer }
const rooms = new Map();
let nextId = 1;

function roomFile(name) {
  return path.join(ROOM_DIR, encodeURIComponent(name) + '.json');
}

function loadRoom(name) {
  try {
    const raw = fs.readFileSync(roomFile(name), 'utf8');
    const data = JSON.parse(raw);
    if (data.world !== WORLD || !Number.isFinite(data.seed)) return null;
    const edits = new Map();
    const flat = Array.isArray(data.edits) ? data.edits : [];
    for (let i = 0; i + 1 < flat.length; i += 2) edits.set(flat[i], flat[i + 1]);
    const slain = {};
    for (const [k, list] of Object.entries(data.slain || {})) slain[k] = new Set(list);
    return {
      seed: data.seed, edits, slain,
      conquered: new Set(data.conquered || []),
      clients: new Set(), saveTimer: null,
    };
  } catch (err) {
    return null;   // no file yet, or one we can't read: start the room fresh
  }
}

function saveRoom(name, room) {
  room.saveTimer = null;
  const flat = new Array(room.edits.size * 2);
  let i = 0;
  for (const [idx, id] of room.edits) { flat[i++] = idx; flat[i++] = id; }
  const slain = {};
  for (const [k, set] of Object.entries(room.slain)) slain[k] = [...set];
  const body = JSON.stringify({
    world: WORLD, seed: room.seed, edits: flat,
    slain, conquered: [...room.conquered],
  });
  try {
    fs.mkdirSync(ROOM_DIR, { recursive: true });
    // Write beside the real file and rename, so a crash mid-write can't leave
    // somebody's world as a half-finished file.
    const tmp = roomFile(name) + '.tmp';
    fs.writeFileSync(tmp, body);
    fs.renameSync(tmp, roomFile(name));
  } catch (err) {
    console.error(`could not save room "${name}":`, err.message);
  }
}

function queueRoomSave(name, room) {
  if (room.saveTimer) return;
  room.saveTimer = setTimeout(() => saveRoom(name, room), SAVE_DELAY);
}

function getRoom(name, seed) {
  let room = rooms.get(name);
  if (room) return room;
  room = loadRoom(name);
  if (!room) {
    if (rooms.size >= MAX_ROOMS) return null;
    // Brand new room: whoever opened it decides what the world looks like.
    room = {
      seed, edits: new Map(), slain: {}, conquered: new Set(),
      clients: new Set(), saveTimer: null,
    };
    console.log(`room "${name}" created, seed ${seed}`);
  } else {
    console.log(`room "${name}" loaded, seed ${room.seed}, ${room.edits.size} edits`);
  }
  rooms.set(name, room);
  return room;
}

function dropRoomIfEmpty(name, room) {
  if (room.clients.size > 0) return;
  // Always write, even with nothing built yet: the seed *is* the world, so a
  // room that is forgotten unsaved would come back as a different place the
  // next time the same two people typed the same name.
  if (room.saveTimer) clearTimeout(room.saveTimer);
  saveRoom(name, room);
  rooms.delete(name);
}

// ----------------------------- Static game files -----------------------------
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
};

const httpServer = http.createServer((req, res) => {
  let rel;
  try {
    rel = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
  } catch (err) {
    res.writeHead(400).end('bad path');
    return;
  }
  if (rel === '/' || rel === '') rel = '/index.html';

  // Resolve first, then check it really is inside the game folder, so no amount
  // of ../ in the URL can hand out the rest of the disk.
  const file = path.resolve(GAME_DIR, '.' + rel);
  if (file !== GAME_DIR && !file.startsWith(GAME_DIR + path.sep)) {
    res.writeHead(403).end('nope');
    return;
  }
  if (file.startsWith(path.join(GAME_DIR, 'server'))) {
    res.writeHead(403).end('nope');   // the server's own files are not the game
    return;
  }

  fs.readFile(file, (err, body) => {
    if (err) { res.writeHead(404).end('not found'); return; }
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
      'Cache-Control': 'no-cache',
    });
    res.end(body);
  });
});

// ----------------------------- Players -----------------------------
const wss = new WebSocketServer({ server: httpServer, maxPayload: MAX_FRAME });

function send(ws, msg) {
  if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(msg));
}

function broadcast(room, msg, except) {
  const body = JSON.stringify(msg);
  for (const c of room.clients) {
    if (c !== except && c.ws.readyState === c.ws.OPEN) c.ws.send(body);
  }
}

function cleanName(raw, fallback) {
  const name = String(raw == null ? '' : raw)
    .replace(/[\u0000-\u001f\u007f]/g, '')   // no control characters in the chat log
    .trim()
    .slice(0, MAX_NAME);
  return name || fallback;
}

// A simple token bucket: `rate` messages a second, allowed to burst to one
// second's worth. Cheaper than tracking timestamps and good enough to stop a
// stuck or hostile client from flooding the room.
function bucket(rate) {
  return { tokens: rate, rate, last: Date.now() };
}
function spend(b) {
  const now = Date.now();
  b.tokens = Math.min(b.rate, b.tokens + ((now - b.last) / 1000) * b.rate);
  b.last = now;
  if (b.tokens < 1) return false;
  b.tokens -= 1;
  return true;
}

wss.on('connection', (ws, req) => {
  const client = {
    ws,
    id: nextId++,
    name: '',
    room: null,
    roomName: '',
    pose: { x: 0, y: 0, z: 0, yaw: 0, pitch: 0 },
    posed: false,
    moves: bucket(MOVE_RATE),
    edits: bucket(EDIT_RATE),
    chats: bucket(CHAT_RATE),
  };
  const from = (req.socket.remoteAddress || '?').replace('::ffff:', '');

  ws.answeredPing = true;
  ws.on('pong', () => { ws.answeredPing = true; });

  ws.on('message', (raw) => {
    let msg;
    try {
      msg = JSON.parse(raw);
    } catch (err) {
      return;   // not our protocol; ignore rather than drop the socket
    }
    if (!msg || typeof msg.t !== 'string') return;

    // ---- joining, the only thing allowed before you are in a room ----
    if (msg.t === 'join') {
      if (client.room) return;
      if (msg.world !== WORLD) {
        send(ws, { t: 'error', m: 'This server is running a different version of the world. Reload the game.' });
        ws.close();
        return;
      }
      // Lower-cased and stripped down to safe characters, both so "Our Island"
      // and "our island" meet in the same place and so the name is still a
      // sane file name once it reaches the rooms folder.
      const roomName = String(msg.room == null ? '' : msg.room)
        .toLowerCase()
        .replace(/[^a-z0-9 _-]/g, '')
        .trim()
        .slice(0, MAX_ROOM_NAME);
      if (!roomName) {
        send(ws, { t: 'error', m: 'That world name has no letters or numbers in it.' });
        ws.close();
        return;
      }
      const seed = Number.isFinite(msg.seed) ? Math.floor(Math.abs(msg.seed)) % 1e9 || 1 : 1;
      const room = getRoom(roomName, seed);
      if (!room) {
        send(ws, { t: 'error', m: 'This server is full of worlds right now.' });
        ws.close();
        return;
      }
      if (room.clients.size >= MAX_PLAYERS) {
        send(ws, { t: 'error', m: `That world already has ${MAX_PLAYERS} players in it.` });
        ws.close();
        return;
      }

      client.name = cleanName(msg.name, `Player ${client.id}`);
      client.room = room;
      client.roomName = roomName;
      room.clients.add(client);

      const flat = new Array(room.edits.size * 2);
      let i = 0;
      for (const [idx, id] of room.edits) { flat[i++] = idx; flat[i++] = id; }
      const slain = {};
      for (const [k, set] of Object.entries(room.slain)) slain[k] = [...set];
      send(ws, {
        t: 'welcome',
        you: client.id,
        name: client.name,
        room: roomName,
        seed: room.seed,
        edits: flat,
        slain,
        conquered: [...room.conquered],
        // Only people we have actually heard a position from: the rest would
        // otherwise be announced standing in the corner of the world at 0,0,0.
        players: [...room.clients]
          .filter((c) => c !== client && c.posed)
          .map((c) => ({ id: c.id, name: c.name, ...c.pose })),
      });
      broadcast(room, { t: 'joined', id: client.id, name: client.name }, client);
      console.log(`${client.name} (${from}) joined "${roomName}" - ${room.clients.size} here`);
      return;
    }

    const room = client.room;
    if (!room) return;

    // ---- where everybody is ----
    if (msg.t === 'move') {
      if (!spend(client.moves)) return;
      const { x, y, z, yaw, pitch } = msg;
      if (![x, y, z, yaw, pitch].every(Number.isFinite)) return;
      client.pose = { x, y, z, yaw, pitch };
      client.posed = true;
      broadcast(room, { t: 'moved', id: client.id, name: client.name, x, y, z, yaw, pitch }, client);
      return;
    }

    // ---- a block broken or placed ----
    if (msg.t === 'edit') {
      if (!spend(client.edits)) return;
      const idx = msg.i, id = msg.b;
      if (!Number.isInteger(idx) || idx < 0 || idx >= VOXEL_COUNT) return;
      if (!Number.isInteger(id) || id < 0 || id >= BLOCK_IDS) return;
      if (room.edits.size >= MAX_EDITS && !room.edits.has(idx)) {
        send(ws, { t: 'note', m: 'This world has hit its size limit - no more changes are being saved.' });
        return;
      }
      room.edits.set(idx, id);
      queueRoomSave(client.roomName, room);
      broadcast(room, { t: 'edit', id: client.id, i: idx, b: id }, client);
      return;
    }

    // ---- a soldier cut down, and a kingdom taken ----
    // Both are tiny and rare next to block edits, so they ride the edit bucket.
    if (msg.t === 'slay') {
      if (!spend(client.edits)) return;
      const k = msg.k, s = msg.s;
      if (!Number.isInteger(k) || k < 0 || k >= MAX_KINGDOMS) return;
      if (!Number.isInteger(s) || s < 0 || s >= MAX_ARMY) return;
      if (!room.slain[k]) room.slain[k] = new Set();
      if (room.slain[k].has(s)) return;      // already dead; don't echo it round
      room.slain[k].add(s);
      queueRoomSave(client.roomName, room);
      broadcast(room, { t: 'slay', k, s }, client);
      return;
    }

    if (msg.t === 'conquer') {
      if (!spend(client.edits)) return;
      const k = msg.k;
      if (!Number.isInteger(k) || k < 0 || k >= MAX_KINGDOMS) return;
      if (room.conquered.has(k)) return;
      room.conquered.add(k);
      queueRoomSave(client.roomName, room);
      broadcast(room, { t: 'conquer', k }, client);
      console.log(`kingdom ${k} of "${client.roomName}" has fallen`);
      return;
    }

    // ---- chat ----
    if (msg.t === 'chat') {
      if (!spend(client.chats)) {
        send(ws, { t: 'note', m: 'Slow down a moment.' });
        return;
      }
      const text = String(msg.m == null ? '' : msg.m)
        .replace(/[\u0000-\u001f\u007f]/g, ' ')
        .trim()
        .slice(0, MAX_CHAT);
      if (!text) return;
      const out = { t: 'chat', id: client.id, name: client.name, m: text };
      broadcast(room, out, null);   // including the sender, so both sides agree on the order
      return;
    }
  });

  ws.on('close', () => {
    const room = client.room;
    if (!room) return;
    room.clients.delete(client);
    broadcast(room, { t: 'left', id: client.id, name: client.name }, client);
    console.log(`${client.name} left "${client.roomName}" - ${room.clients.size} here`);
    dropRoomIfEmpty(client.roomName, room);
  });

  ws.on('error', () => { /* the close handler does the tidying up */ });
});

// Drop sockets that have stopped answering, so a closed laptop lid doesn't
// leave a ghost standing in the world forever. A client that missed the last
// round of pings entirely is gone, whatever its socket still claims.
setInterval(() => {
  for (const ws of wss.clients) {
    if (ws.readyState !== ws.OPEN) continue;
    if (ws.answeredPing === false) { ws.terminate(); continue; }
    ws.answeredPing = false;
    ws.ping();
  }
}, PING_EVERY);

function shutDown() {
  console.log('\nsaving worlds before closing...');
  for (const [name, room] of rooms) {
    if (room.saveTimer) clearTimeout(room.saveTimer);
    saveRoom(name, room);
  }
  process.exit(0);
}
process.on('SIGINT', shutDown);
process.on('SIGTERM', shutDown);

// ws forwards the http server's errors onto itself as well, so both need a
// listener or node turns a busy port into an unhandled-error stack trace.
function startupFailed(err) {
  if (err.code === 'EADDRINUSE') {
    console.error(`Something is already using port ${PORT} - most likely this server, already running.`);
    console.error(`Close the other one, or pick another port:  PORT=8788 npm start`);
  } else {
    console.error(err.message);
  }
  process.exit(1);
}
httpServer.on('error', startupFailed);
wss.on('error', startupFailed);

httpServer.listen(PORT, () => {
  console.log(`Your Very Own World - play together server`);
  console.log(`  game + websocket on  http://localhost:${PORT}`);
  console.log(`  worlds saved in      ${ROOM_DIR}`);
  console.log(`  tell the game to use ws://localhost:${PORT}`);
});
