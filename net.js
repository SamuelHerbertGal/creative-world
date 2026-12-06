/* ----------------------------- Play together -----------------------------
 * Everything that talks to the server lives here. game.js hands this file a
 * table of callbacks and then only ever calls the four send* helpers, so the
 * single-player game carries on working untouched when nobody is connected.
 *
 * The server owns the shared world: it keeps the seed and every block anyone
 * has changed, so we ask it what the world looks like rather than telling it.
 */
const Net = (() => {
  const WORLD = 'v5';            // must match SAVE_KEY's version and the server's
  const MOVE_HZ = 14;            // position updates a second while moving
  const RETRY = [1000, 2000, 4000, 8000];

  let sock = null;
  let myId = 0;
  let myName = '';
  let roomName = '';
  let url = '';
  let seedWanted = 1;
  let tries = 0;
  let state = 'offline';         // offline | connecting | joined | failed
  let lastSent = 0;
  let lastPose = null;
  let closedOnPurpose = false;

  // game.js fills these in.
  const on = {
    welcome: () => {},           // ({ seed, edits, players })
    joined: () => {},            // ({ id, name })
    left: () => {},              // ({ id, name })
    moved: () => {},             // ({ id, x, y, z, yaw, pitch })
    edit: () => {},              // ({ i, b })
    slay: () => {},              // ({ k, s }) a soldier somebody else cut down
    conquer: () => {},           // ({ k }) a kingdom that has fallen
    chat: () => {},              // ({ id, name, m })
    status: () => {},            // (state, message)
  };

  function say(next, message) {
    state = next;
    on.status(state, message || '');
  }

  function connect(opts) {
    url = opts.url;
    myName = opts.name;
    roomName = opts.room;
    seedWanted = opts.seed;
    closedOnPurpose = false;
    tries = 0;
    open();
  }

  function open() {
    say('connecting', tries ? `Reconnecting to ${roomName}...` : `Connecting to ${roomName}...`);
    try {
      sock = new WebSocket(url);
    } catch (err) {
      // A malformed address throws here rather than firing onerror.
      say('failed', 'That server address does not look right.');
      return;
    }

    sock.onopen = () => {
      tries = 0;
      sock.send(JSON.stringify({
        t: 'join', world: WORLD, room: roomName, name: myName, seed: seedWanted,
      }));
    };

    sock.onmessage = (ev) => {
      let msg;
      try { msg = JSON.parse(ev.data); } catch (err) { return; }
      route(msg);
    };

    sock.onclose = () => {
      sock = null;
      if (closedOnPurpose) { say('offline', ''); return; }
      // A server we never managed to join is probably the wrong address, so
      // say so plainly instead of silently retrying forever.
      if (tries >= RETRY.length) {
        say('failed', state === 'joined'
          ? 'Lost the connection. Click Play together to try again.'
          : 'Could not reach that server.');
        return;
      }
      const wait = RETRY[tries++];
      say('connecting', `Connection dropped - trying again in ${Math.round(wait / 1000)}s...`);
      setTimeout(() => { if (!closedOnPurpose) open(); }, wait);
    };

    sock.onerror = () => { /* onclose always follows, and handles it */ };
  }

  function route(msg) {
    switch (msg.t) {
      case 'welcome':
        myId = msg.you;
        myName = msg.name;
        roomName = msg.room;
        say('joined', '');
        on.welcome(msg);
        break;
      case 'joined': on.joined(msg); break;
      case 'left': on.left(msg); break;
      case 'moved': on.moved(msg); break;
      case 'edit': on.edit(msg); break;
      case 'slay': on.slay(msg); break;
      case 'conquer': on.conquer(msg); break;
      case 'chat': on.chat(msg); break;
      case 'note': on.status('joined', msg.m); break;
      case 'error':
        // The server is turning us away on purpose: don't fight it.
        closedOnPurpose = true;
        say('failed', msg.m);
        break;
    }
  }

  function live() {
    return !!sock && sock.readyState === WebSocket.OPEN && state === 'joined';
  }

  function send(msg) {
    if (!live()) return;
    sock.send(JSON.stringify(msg));
  }

  // Two decimal places is well under a pixel of difference at any sane
  // distance, and it also makes "has anything actually changed?" reliable.
  const round = (n) => Math.round(n * 100) / 100;

  // Called every frame; only actually sends when we have moved and the rate
  // limit allows it, so standing still costs nothing.
  function sendMove(pos, yaw, pitch) {
    if (!live()) return;
    const now = performance.now();
    if (now - lastSent < 1000 / MOVE_HZ) return;
    const pose = { x: round(pos.x), y: round(pos.y), z: round(pos.z), yaw: round(yaw), pitch: round(pitch) };
    if (lastPose &&
        pose.x === lastPose.x && pose.y === lastPose.y && pose.z === lastPose.z &&
        pose.yaw === lastPose.yaw && pose.pitch === lastPose.pitch) return;
    lastSent = now;
    lastPose = pose;
    send({ t: 'move', ...pose });
  }

  function disconnect() {
    closedOnPurpose = true;
    if (sock) sock.close();
    sock = null;
    say('offline', '');
  }

  return {
    on,
    connect,
    disconnect,
    sendMove,
    sendEdit: (i, b) => send({ t: 'edit', i, b }),
    // Armies grow identically from the seed on both machines, so only the news
    // that changes one has to travel.
    sendSlay: (k, s) => send({ t: 'slay', k, s }),
    sendConquer: (k) => send({ t: 'conquer', k }),
    sendChat: (m) => send({ t: 'chat', m }),
    online: live,
    state: () => state,
    id: () => myId,
    name: () => myName,
    room: () => roomName,
    WORLD,
  };
})();
