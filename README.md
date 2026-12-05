[index.html](https://github.com/user-attachments/files/35924766/index.html)
<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>Your Very Own World</title>
<link rel="stylesheet" href="style.css">
</head>
<body>
  <canvas id="game"></canvas>

  <!-- Heads-up display, shown only while playing -->
  <div id="hud" class="hidden">
    <div id="crosshair"></div>
    <div id="readout">
      <span id="coords">0, 0, 0</span>
      <span id="flyTag" class="tag hidden">FLYING</span>
      <span id="modeTag" class="tag">BUILDING</span>
      <span id="conquest"></span>
    </div>

    <!-- Whose island you are standing on, and what it would take to hold it -->
    <div id="banner" class="hidden"></div>

    <!-- Your health, and the weapons you have won so far -->
    <div id="vitals" class="hidden">
      <div id="hpTrack"><div id="hpFill"></div></div>
      <div id="hpText">100</div>
      <div id="weapons"></div>
    </div>

    <!-- Goes red for a moment whenever something hits you -->
    <div id="hurt"></div>

    <!-- Who else is in this world -->
    <div id="who" class="hidden"></div>

    <!-- Chat log, plus the line you type into. The log fades out when quiet so
         it does not sit on top of the view while you are building. -->
    <div id="chat" class="hidden">
      <div id="chatLog"></div>
      <input id="chatInput" class="hidden" maxlength="200" autocomplete="off" spellcheck="false">
    </div>
    <div id="tray">
      <div id="blockName"></div>
      <div id="hotbar"></div>
    </div>
    <div id="toast"></div>
  </div>

  <!-- Title / pause screen -->
  <div id="overlay">
    <div id="panel">
      <h1>Your Very Own World</h1>
      <p id="tagline">Nine kingdoms, nine armies. Take them all.</p>
      <p id="story">You start on a tiny island with a stick and a rock. Every other
      island belongs to a king and queen with a royal army, and they will come for you
      while you are on their land. Beat an army and the royals surrender &mdash; their
      castle armory opens, and the island is yours for good.</p>

      <div id="loading">
        <div id="barTrack"><div id="barFill"></div></div>
        <p id="loadingText">Building your world&hellip;</p>
      </div>

      <div id="menu" class="hidden">
        <div id="nameRow">
          <label for="nameInput">Your name</label>
          <input id="nameInput" maxlength="16" placeholder="Pick a name" autocomplete="off" spellcheck="false">
        </div>

        <button id="playBtn" class="big">Click to Play</button>

        <!-- Playing together. Collapsed by default: on your own you never need
             to look at any of it. -->
        <button id="togetherToggle" class="small">Play with a friend &hellip;</button>
        <div id="together" class="hidden">
          <div class="field">
            <label for="roomInput">World name</label>
            <input id="roomInput" maxlength="24" placeholder="e.g. our-island" autocomplete="off" spellcheck="false">
            <span class="hint">Both of you type the same world name. First one in decides what it looks like.</span>
          </div>
          <div class="field">
            <label for="serverInput">Server</label>
            <input id="serverInput" maxlength="120" placeholder="ws://localhost:8787" autocomplete="off" spellcheck="false">
            <span class="hint">The address of your play-together server.</span>
          </div>
          <button id="joinBtn" class="big">Play together</button>
          <p id="netStatus"></p>
        </div>

        <div id="keys">
          <div class="key"><b>Mouse</b> look around</div>
          <div class="key"><b>W A S D</b> walk</div>
          <div class="key"><b>Space</b> jump</div>
          <div class="key"><b>Shift</b> run</div>
          <div class="key"><b>Left click</b> break block</div>
          <div class="key"><b>Right click</b> place block</div>
          <div class="key"><b>1-9 / 0</b> pick block</div>
          <div class="key"><b>Q / E</b> change block</div>
          <div class="key"><b>Wheel</b> change block</div>
          <div class="key"><b>F</b> fly on / off</div>
          <div class="key"><b>C</b> fly down</div>
          <div class="key"><b>R</b> back to spawn</div>
          <div class="key"><b>Esc</b> pause</div>
          <div class="key"><b>T</b> chat</div>
          <div class="key"><b>G</b> build / fight</div>
          <div class="key"><b>1-6</b> pick weapon</div>
        </div>
        <p id="seedLine">World seed <span id="seedVal">0</span> &middot; saves to this browser automatically</p>
        <button id="newWorldBtn" class="small">Start a brand new world</button>
      </div>
    </div>
  </div>

  <script src="lib/three.min.js"></script>
  <script src="net.js"></script>
  <script src="kingdoms.js"></script>
  <script src="game.js"></script>
</body>
</html>
