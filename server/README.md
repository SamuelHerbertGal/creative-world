# Play-together server

The game itself is still just static files — open `index.html` and it works on
its own, exactly as before. This folder is the extra piece that lets two people
share a world: build in it together, talk to each other, and take the nine
kingdoms side by side. It is the only part of the project that needs Node, and
nothing in the game folder depends on it.

## Running it

```sh
cd server
npm install      # once, pulls in `ws`
npm start
```

It prints the address to use:

```
  game + websocket on  http://localhost:8787
  worlds saved in      .../server/rooms
  tell the game to use ws://localhost:8787
```

To use a different port: `PORT=8899 npm start`.

## Playing together in the same house

1. Start the server on one computer.
2. Find that computer's address on the network — on Windows, `ipconfig`, and
   look for the IPv4 address, something like `192.168.1.24`.
3. On **both** computers open `http://192.168.1.24:8787` in the browser. The
   server hands out the game as well, so the server box fills itself in.
4. Both of you type the same **world name**, then click **Play together**.

Opening the game from `file://` works too — just type `ws://192.168.1.24:8787`
into the server box yourself.

## Playing together over the internet

The server has to run somewhere both of you can reach, which rules out plain
FTP hosting. Anywhere that runs Node will do (Fly.io, Render, Railway and
friends all have a free tier). Point it at this folder, let it run `npm start`,
and use the `wss://` address it gives you.

Two things to know:

- Over https the browser will only talk to a `wss://` address, not `ws://`.
  Hosts like the ones above give you that automatically.
- Set `ROOM_DIR` to somewhere that survives a restart if the host wipes its
  disk between deploys, or the worlds go with it.

## How worlds are stored

A world is a seed, a list of blocks anyone has changed, and how far the war has
got — the terrain, the castles and the armies are all regenerated from the seed
on each player's machine, so even a heavily built-on world is a small file.
They land in `server/rooms/<world name>.json`, written a few seconds after the
last change and again when the last player leaves.

## Taking kingdoms together

Both players grow the same armies from the same seed, so only the news that
changes one has to travel: which soldiers have fallen, and which kingdoms have
surrendered. That means you always agree on who is dead and which islands are
yours, while soldiers' footwork may drift a little between the two screens
during a scrap. An island taken by either of you belongs to both.

Dying works differently in a shared world: on your own, the kingdom you failed
to take reforms so you can try again, but with a friend it stays as you left it
— raising soldiers they had already killed would leave you fighting different
armies.

The server, not the players, owns the world: whatever you build stays there
after everyone logs off, and the next person to use that world name finds it
just as it was left. Deleting a world is deleting its file.

## Limits

Deliberately small, since this is a server you leave running:

| | |
|---|---|
| Players per world | 8 |
| Kingdoms per world | 32 |
| Soldiers per army | 64 |
| Worlds at once | 64 |
| Block changes per world | 300,000 |
| Chat message | 200 characters |
| Name / world name | 16 / 24 characters |

Anything faster than a person could plausibly do it — spamming chat, firing
block edits — gets dropped rather than passed on.

## Keeping it in step with the game

`WORLD` near the top of `server.js` must match the version in `net.js`, and the
`SX`/`SY`/`SZ` constants must match `game.js`. Blocks travel as raw voxel
indices, which mean nothing without those dimensions, so a game on a different
version is turned away with a message instead of being allowed to corrupt a
world. If you change the terrain generator or the world size, bump `WORLD` in
`server.js` and `net.js` and `SAVE_KEY` in `game.js` together.

`BLOCK_IDS` must stay at or above `BLOCKS.length` in `game.js`, or the last few
blocks in the palette are silently dropped when somebody places one.
