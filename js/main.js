// Moe's Dominoes — UI controller
// Code: © Corey J Ruff

import { Game, MODES, SPINNER_RULES } from './game.js';
import { chooseMove, LEVELS, LEVEL_NAMES } from './ai.js';
import { openEnds, endsTotal } from './board.js';
import { layoutBoard, previewPlacement } from './layout.js';
import { el, addDefs, drawTile, tileSvg, THEMES } from './render.js';
import { tileId, handPips, makeRng } from './tiles.js';
import { loadDisplay, saveDisplay, applyDisplay, tileTheme, TABLE_PRESETS } from './settings.js';
import { GameTracker, commitGame, liveMedals, loadRecord, resetRecord, ACHIEVEMENTS, CATEGORIES, MEDALS, MEDAL_NAMES,
  medalImg, medalFor, progressOf, tiersReached, totalMedals } from './achievements.js';
import { lineFor } from './personalities.js';
import { BUILT_IN, allPlayers, byId, createPlayer, updatePlayer, deletePlayer, loadMe, saveMe } from './roster.js';
import { pickPhoto } from './photo.js';
import { loadSetup, saveSetup, loadStats, recordGame, resetStats, viewStats, VARIANTS, LEVEL_ORDER } from './stats.js';
import { onlineUnlocked, toggleOnlineUnlock, ONLINE_ENABLED, newRoomCode, cleanCode, HostRoom, GuestRoom, linkName } from './online.js';

const $ = (id) => document.getElementById(id);
let display = loadDisplay();
let theme = tileTheme(display);
applyDisplay(display);

const MODE_HINTS = {
  fives: 'Score when the open ends add up to a multiple of 5. Draw when stuck. Doubles become spinners.',
  block: 'No drawing — pass when stuck. First out scores everyone else’s pips.',
  draw: 'Draw from the boneyard until you can play. First out scores everyone else’s pips.',
};
const TARGETS = { fives: [61, 100, 150, 200, 250, 500], block: [50, 100, 150, 200, 500], draw: [50, 100, 150, 200, 500] };
const CUSTOM_MIN = 25, CUSTOM_MAX = 2000; // limits for a "Custom…" target
const DEFAULT_CPUS = [
  { id: 'moe', level: 'medium' }, { id: 'eyton', level: 'medium' }, { id: 'nala', level: 'medium' },
];

let setup = Object.assign({
  mode: 'fives', spinnerRule: 'first', players: 2, target: 150, name: 'You', cpus: DEFAULT_CPUS,
}, loadSetup() || {});
// Older saves used free-typed names; switch them to roster players.
if (!Array.isArray(setup.cpus) || setup.cpus.some((c) => !c.id || !byId(c.id))) {
  setup.cpus = DEFAULT_CPUS.map((d, i) => ({ ...d, level: (setup.cpus && setup.cpus[i] && setup.cpus[i].level) || 'medium' }));
}

let game = null;
let selected = null;       // tileId of the tile the human picked
let busy = false;          // computer is thinking / animating
let lastNodeCount = 0;
let recorded = false;
let passed = new Set();    // who passed since the last play (for the seat badges)
let allPlays = [];         // every play this game, for best-play stats
let tracker = null;        // achievements tracker for the current game
let newMedals = [];        // medals earned by the game that just finished
let gloatShown = false;
let turnDraws = {};        // tiles drawn this turn, per player (for dialogue)
let online = null;         // online game: { role: 'host' | 'guest', code, room, outbox, photos, pending, turnKey }

// =====================================================================
// Setup screen
// =====================================================================
function segInit(id, value, onPick) {
  const seg = $(id);
  for (const b of seg.querySelectorAll('button')) {
    b.classList.toggle('on', b.dataset.v === String(value));
    b.onclick = () => { for (const x of seg.querySelectorAll('button')) x.classList.toggle('on', x === b); onPick(b.dataset.v); };
  }
}

function renderSetup() {
  segInit('segMode', setup.mode, (v) => { if (v !== setup.mode) setup.target = MODES[v].defaultTarget; setup.mode = v; renderSetup(); });
  segInit('segSpinner', setup.spinnerRule, (v) => { setup.spinnerRule = v; });
  segInit('segHints', setup.hints === false ? 'off' : 'on', (v) => { setup.hints = v === 'on'; saveSetup(setup); });
  segInit('segPlayers', setup.players, (v) => { setup.players = Number(v); renderSetup(); });
  $('fieldSpinner').classList.toggle('hidden', setup.mode !== 'fives');
  $('modeHint').textContent = MODE_HINTS[setup.mode];
  renderTarget();
  $('inpName').value = setup.name;
  $('inpName').oninput = (e) => { setup.name = e.target.value.trim() || 'You'; renderMyPhoto(); };
  renderMyPhoto();

  renderCpuRows();
}

// ---------- Play to: a preset, or any total you type ----------
function renderTarget() {
  const sel = $('selTarget'), inp = $('inpTarget');
  sel.innerHTML = '';
  for (const t of TARGETS[setup.mode]) {
    const o = document.createElement('option'); o.value = t; o.textContent = `${t} points`; sel.appendChild(o);
  }
  const c = document.createElement('option'); c.value = 'custom'; c.textContent = 'Custom…'; sel.appendChild(c);
  const showCustom = (on) => {
    $('customTarget').classList.toggle('hidden', !on);
    if (on) inp.value = setup.target;
  };
  const isCustom = !TARGETS[setup.mode].includes(setup.target);
  sel.value = isCustom ? 'custom' : setup.target;
  showCustom(isCustom);
  sel.onchange = () => {
    const on = sel.value === 'custom';
    setup.target = on ? (setup.customTarget || setup.target) : Number(sel.value);
    showCustom(on);
    if (on) { inp.focus(); inp.select(); }
  };
  // setup.target always holds a playable number, even while the box is empty or half typed
  inp.oninput = () => {
    inp.value = inp.value.replace(/\D/g, '').slice(0, 4);
    if (!inp.value) return;
    setup.target = setup.customTarget = Math.min(CUSTOM_MAX, Math.max(CUSTOM_MIN, Number(inp.value)));
  };
  inp.onblur = () => { inp.value = setup.target; };
  inp.onkeydown = (e) => { if (e.key === 'Enter') inp.blur(); };
  $('customTargetHint').textContent = `${CUSTOM_MIN} to ${CUSTOM_MAX} points`;
}

// ---------- Your photo ----------
function renderMyPhoto() {
  const me = loadMe();
  $('btnMyPhoto').innerHTML = avatarHtml({ name: setup.name || 'You', portrait: me.photo, idx: 0 }) + '<span class="cam">📷</span>';
}
$('btnMyPhoto').onclick = () => {
  const me = loadMe();
  showOverlay(`<h2>Your photo</h2><div class="photo-edit">${avatarHtml({ name: setup.name || 'You', portrait: me.photo, idx: 0 })}</div>
    <p class="st-note">Take a picture or choose one from your phone or computer. It's shrunk to a small square and kept on this device.</p>
    <div class="buttons"><button class="btn primary" id="phPick">${me.photo ? 'Change photo' : 'Add photo'}</button>
    ${me.photo ? '<button class="btn" id="phRemove">Remove</button>' : ''}<button class="btn" id="phDone">Done</button></div>`);
  $('phPick').onclick = async () => { const ph = await pickPhoto(); if (ph) { saveMe({ ...loadMe(), photo: ph }); renderMyPhoto(); $('btnMyPhoto').onclick(); } };
  if ($('phRemove')) $('phRemove').onclick = () => { saveMe({ ...loadMe(), photo: null }); renderMyPhoto(); $('btnMyPhoto').onclick(); };
  $('phDone').onclick = hideOverlay;
};

// ---------- Create / edit a computer player (name + photo) ----------
function editPlayer(existing, onDone) {
  let photo = existing ? existing.face : null;
  const draw = () => {
    showOverlay(`<h2>${existing ? 'Edit player' : 'New computer player'}</h2>
      <div class="photo-edit" id="peAv">${avatarHtml({ name: existing ? existing.name : '?', portrait: photo, idx: 2 })}</div>
      <div class="field"><label for="peName">Name</label><input id="peName" maxlength="14" autocomplete="off" value="${esc(existing ? existing.name : '')}"></div>
      <div class="buttons"><button class="btn" id="pePhoto">${photo ? 'Change photo' : 'Add photo'}</button>
        ${photo ? '<button class="btn" id="peNoPhoto">Remove photo</button>' : ''}
        ${existing ? '<button class="btn" id="peDelete">Delete player</button>' : ''}</div>
      <div class="buttons"><button class="btn primary" id="peSave">Save</button><button class="btn" id="peCancel">Cancel</button></div>`);
    const nameNow = () => $('peName').value;
    $('pePhoto').onclick = async () => { const keep = nameNow(); const ph = await pickPhoto(); if (ph) photo = ph; draw(); $('peName').value = keep; };
    if ($('peNoPhoto')) $('peNoPhoto').onclick = () => { const keep = nameNow(); photo = null; draw(); $('peName').value = keep; };
    if ($('peDelete')) $('peDelete').onclick = () => { if (confirm(`Delete ${existing.name}? Their stats stay in your records.`)) { deletePlayer(existing.id); hideOverlay(); onDone(null, true); } };
    $('peCancel').onclick = () => { hideOverlay(); onDone(null); };
    $('peSave').onclick = () => {
      const name = nameNow().trim();
      if (!name) return $('peName').focus();
      const p = existing ? updatePlayer(existing.id, { name, photo }) : createPlayer(name, photo);
      hideOverlay(); onDone(p);
    };
    setTimeout(() => $('peName') && !existing && $('peName').focus(), 50);
  };
  draw();
}

function renderCpuRows() {
  const list = $('cpuList');
  list.innerHTML = '';
  const roster = allPlayers();
  for (let i = 0; i < setup.players - 1; i++) {
    let c = setup.cpus[i];
    if (!c) {
      // Fill a new seat with the first pet not already at the table
      const taken = new Set(setup.cpus.slice(0, i).map((x) => x.id));
      c = setup.cpus[i] = { id: (roster.find((r) => !taken.has(r.id)) || roster[0]).id, level: 'medium' };
    }
    const takenByOthers = new Set(setup.cpus.slice(0, setup.players - 1).filter((_, k) => k !== i).map((x) => x.id));
    const who = byId(c.id) || BUILT_IN[0];
    const row = document.createElement('div'); row.className = 'cpu-row';
    row.innerHTML = avatarHtml({ name: who.name, portrait: who.face, idx: i + 1 });
    if (who.custom) {
      // Tap a created player's picture to change their name or photo
      const av = row.firstElementChild; av.classList.add('editable'); av.title = `Edit ${who.name}`;
      av.onclick = () => editPlayer(who, () => { if (!byId(c.id)) c.id = BUILT_IN[0].id; saveSetup(setup); renderCpuRows(); });
    }
    const pick = document.createElement('select');
    for (const r of roster) {
      const o = document.createElement('option'); o.value = r.id; o.textContent = r.name;
      if (takenByOthers.has(r.id)) { o.disabled = true; o.textContent += ' (playing)'; }
      pick.appendChild(o);
    }
    const add = document.createElement('option'); add.value = '__new'; add.textContent = '+ Create New'; pick.appendChild(add);
    pick.value = c.id;
    pick.onchange = () => {
      if (pick.value === '__new') {
        pick.value = c.id;
        return editPlayer(null, (p) => { if (p && !takenByOthers.has(p.id)) c.id = p.id; saveSetup(setup); renderCpuRows(); });
      }
      c.id = pick.value;
      saveSetup(setup);
      renderCpuRows();
    };
    const lv = document.createElement('select');
    for (const l of LEVELS) { const o = document.createElement('option'); o.value = l; o.textContent = LEVEL_NAMES[l]; lv.appendChild(o); }
    lv.value = c.level; lv.onchange = () => { c.level = lv.value; };
    if (who.onlyLevel) { lv.value = who.onlyLevel; lv.disabled = true; lv.title = `${who.name} only plays at ${LEVEL_NAMES[who.onlyLevel]}`; }
    row.append(pick, lv); list.appendChild(row);
  }
}

$('btnStart').onclick = () => { saveSetup(setup); startGame(); };
function setOnlineButton() {
  const on = onlineUnlocked();
  $('btnOnline').disabled = !on;
  $('btnOnline').innerHTML = on ? 'Play Online' : 'Play Online <small>coming soon</small>';
  $('btnOnline').onclick = on ? () => showOnline() : null;
}
setOnlineButton();

// Testers: tap the credit line 5 times to turn Play Online on or off on this device
// (home-screen apps can't be opened with ?online=1).
{
  let taps = 0, timer = null;
  document.querySelector('#setup .credit').addEventListener('click', () => {
    if (ONLINE_ENABLED) return;
    taps++;
    clearTimeout(timer); timer = setTimeout(() => { taps = 0; }, 2000);
    if (taps < 5) return;
    taps = 0;
    const on = toggleOnlineUnlock();
    setOnlineButton();
    showOverlay(`<h2>Play Online</h2><p>Play Online is now <b>${on ? 'on' : 'off'}</b> on this device.</p>
      <div class="buttons"><button class="btn primary" id="olOk">OK</button></div>`);
    $('olOk').onclick = hideOverlay;
  });
}
$('btnStats').onclick = () => showStats();
$('btnAbout').onclick = () => showAbout();
$('btnSettings').onclick = () => showSettings();
$('btnAch').onclick = () => showAchievements();
$('btnRules').onclick = () => showRules();

function showSettings() {
  const isPreset = TABLE_PRESETS.some((p) => p.color.toLowerCase() === display.table.toLowerCase());
  const tableSw = TABLE_PRESETS.map((p) => `
    <button class="swatch ${display.table.toLowerCase() === p.color ? 'on' : ''}" data-color="${p.color}">
      <span class="chip" style="background:${p.color}"></span>${p.name}</button>`).join('');
  const tileSw = Object.values(THEMES).map((t) => `
    <button class="swatch tile-opt ${display.tiles === t.id ? 'on' : ''}" data-tiles="${t.id}">
      <span class="tiles" data-preview="${t.id}"></span>${t.name}</button>`).join('');
  showOverlay(`<h2>Settings</h2>
    <div class="set-section"><h3>Table Color</h3><div class="swatches">${tableSw}
      <label class="swatch ${isPreset ? '' : 'on'}" id="customSw"><input type="color" id="customColor" value="${display.table}">Custom</label>
    </div></div>
    <div class="set-section"><h3>Tiles</h3><div class="swatches">${tileSw}</div></div>
    <div class="set-section"><h3>Player Icons</h3><div class="seg" id="segIcons">
      <button data-v="circle" class="${display.icons !== 'large' ? 'on' : ''}">Small Circles</button>
      <button data-v="large" class="${display.icons === 'large' ? 'on' : ''}">Large Portraits</button></div></div>
    <div class="buttons"><button class="btn primary" id="setDone">Done</button><button class="btn" id="setReset">Defaults</button></div>`);
  for (const span of $('panel').querySelectorAll('[data-preview]')) {
    const th = THEMES[span.dataset.preview];
    for (const t of [[6, 6], [3, 5], [1, 4]]) span.appendChild(tileSvg(t, { theme: th }));
  }
  const update = () => {
    saveDisplay(display); applyDisplay(display); theme = tileTheme(display);
    if (game) render();
  };
  for (const b of $('panel').querySelectorAll('[data-color]')) b.onclick = () => { display.table = b.dataset.color; update(); showSettings(); };
  $('customColor').oninput = (e) => {
    display.table = e.target.value; update();
    for (const x of $('panel').querySelectorAll('.swatch[data-color]')) x.classList.remove('on');
    $('customSw').classList.add('on');
  };
  for (const b of $('panel').querySelectorAll('[data-tiles]')) b.onclick = () => { display.tiles = b.dataset.tiles; update(); showSettings(); };
  for (const b of $('panel').querySelectorAll('#segIcons button')) b.onclick = () => { display.icons = b.dataset.v; update(); showSettings(); };
  $('setReset').onclick = () => { display = { table: TABLE_PRESETS[0].color, tiles: 'classic', icons: 'large', iconsV: 2 }; update(); showSettings(); };
  $('setDone').onclick = () => (game ? showMenu() : hideOverlay());
}

function showAbout() {
  showOverlay(`<div class="about">
    <img class="about-img" src="assets/about-moe.webp" alt="Moe playing dominoes in a riverboat saloon">
    <h2 style="text-align:center">Moe's Dominoes</h2>
    <p>See a bug? Please report it to <a href="mailto:me@coreyruff.com?subject=Moe%27s%20Dominoes%20bug">me@coreyruff.com</a></p>
    <p style="font-size:13px;opacity:.7">Code: © Corey J Ruff, 2027</p>
  </div><div class="buttons"><button class="btn primary" id="aBack">Back</button></div>`);
  $('aBack').onclick = () => (game ? showMenu() : hideOverlay());
}

// =====================================================================
// Seats
// =====================================================================
// Each device plays one seat. In a solo game you're always seat 0 and everyone
// else is a computer player. Online games add remote players: real people
// playing from another device, whose moves arrive through receiveMove().
let mySeat = 0;
const isMe = (p) => !!p && p.idx === mySeat;
const isRemote = (p) => !!p && !!p.remote;

// =====================================================================
// Game flow
// =====================================================================
function startGame() {
  const players = [{ name: setup.name || 'You', human: true, portrait: loadMe().photo || null }];
  for (let i = 0; i < setup.players - 1; i++) {
    const seat = online && online.role === 'host' ? online.room.seats[i + 1] : null;
    if (seat && seat.kind === 'guest') { players.push({ name: seat.name, remote: true, portrait: seat.photo || null }); continue; }
    players.push(cpuPlayer(i));
  }
  // Two independent, unpredictable seeds: one for shuffling, one for the computer players' thinking.
  const seed = () => crypto.getRandomValues(new Uint32Array(1))[0];
  game = new Game({ mode: setup.mode, spinnerRule: setup.spinnerRule, players, target: setup.target }, makeRng(seed()), makeRng(seed()));
  game.onEvent = online ? (ev, g) => { online.outbox.push(ev); onEvent(ev, g); } : onEvent;
  mySeat = 0;
  if (online) online.room.start();
  tracker = new GameTracker(game, mySeat);
  resetRolls();
  recorded = false; newMedals = []; gloatShown = false; turnDraws = {};
  allPlays = [];
  $('setup').classList.add('hidden');
  $('game').classList.remove('hidden');
  hideOverlay();
  newHand();
}

/** The computer player picked for setup row i (seat i + 1). */
function cpuPlayer(i) {
  const who = byId(setup.cpus[i].id) || BUILT_IN[i];
  return { name: who.name, level: who.onlyLevel || setup.cpus[i].level, portrait: who.face, image: who.img, rosterId: who.id, loseImage: who.loseImage || null };
}

function newHand() {
  selected = null; lastNodeCount = 0; passed.clear(); resetZoom();
  game.startHand();
  publish();
  render();
  const s = game.s;
  if (s.mustLead) {
    const who = s.players[s.turn];
    status(`${isMe(who) ? 'You lead' : who.name + ' leads'} with the ${s.mustLead[0]}-${s.mustLead[1]}.`);
  } else status(`${isMe(game.current) ? 'Your' : game.current.name + '’s'} lead.`);
  busy = true;           // your tiles unlock when the hand actually begins
  nextTurn(step, 700);
}

// There is only ever one pending "what happens next" timer. Scheduling a new one
// cancels the old, so two turn cycles can never run at once. (Before this, playing
// within 0.7s of a new hand started a second cycle, and a computer player could
// then move from your hand.)
let turnTimer = null;
function nextTurn(fn, ms) {
  clearTimeout(turnTimer);
  if (isGuest()) return; // a guest's game moves only when the host's next view arrives
  turnTimer = setTimeout(() => { turnTimer = null; if (game) fn(); }, ms);
}

function step() {
  const s = game.s;
  if (s.gameOver) return showGameOver();
  if (s.handOver) return showHandOver();
  const p = game.current;
  busy = !isMe(p);
  render();
  if (!isMe(p) && (isRemote(p) || isGuest())) {
    // Played on another device (on a guest's device, that's every seat but your
    // own, computers included): nothing to do until the move arrives.
    if (p.human) status(`Waiting for ${p.name}…`);
    return;
  }
  if (isMe(p)) {
    const moves = game.legalMovesFor();
    if (moves.length === 1 && s.board.nodes.length === 0) { selected = tileId(moves[0].tile); render(); }
    if (!moves.length) status(game.canDraw() ? 'No play — draw from the boneyard.' : 'No play and nothing to draw — pass.');
    // Nothing to play but tiles left: open the boneyard straight away
    if (!moves.length && game.canDraw()) setTimeout(() => { if (myTurnNow() && game.canDraw() && !game.legalMovesFor().length) showBoneyard(); }, 600);
    else status('Your turn.');
    return;
  }
  const delay = p.level === 'expert' ? 450 : 750;
  nextTurn(cpuAct, delay);
}

// Every move in a game goes through act() as plain data: { type: 'play' | 'draw' | 'pass', ... }.
// Today it's applied straight to the game on this device. For online play, this is
// the one place that will also send the move to (or take it from) the other device.
function act(action) {
  if (isGuest()) return guestAct(action);
  const result = game.apply(action);
  publish();
  return result;
}

let drawingIdx = null;      // computer player currently pulling tiles from the boneyard

function cpuAct() {
  const p = game.current;
  if (game.s.handOver || isMe(p) || isRemote(p)) return step(); // not a computer's turn after all
  if (game.legalMovesFor().length) {
    drawingIdx = null;
    const m = chooseMove(game, p.level);
    act({ type: 'play', move: m });
    render();
    nextTurn(step, 250);
  } else if (game.canDraw()) {
    drawingIdx = p.idx;
    act({ type: 'draw' });
    render();
    nextTurn(cpuAct, 380);
  } else {
    drawingIdx = null;
    act({ type: 'pass' });
    render();
    nextTurn(step, 450);
  }
}

const myTurnNow = () => game && !busy && !game.s.handOver && isMe(game.current);

/**
 * A move from a remote player's device. Ignored unless it really is that player's
 * turn; an illegal move is refused by the engine and leaves the game unchanged.
 * Returns true if the move was applied.
 */
function receiveMove(seat, action) {
  const p = game && game.current;
  if (!p || game.s.handOver || p.idx !== seat || !isRemote(p)) return false;
  try { act(action); } catch (e) { console.warn('Refused move from', p.name, e.message); return false; }
  drawingIdx = action.type === 'draw' ? p.idx : null;
  render();
  nextTurn(step, 250);
  return true;
}

function humanPlay(move) {
  if (!myTurnNow()) return;
  busy = true;
  selected = null;
  act({ type: 'play', move });
  render();
  nextTurn(step, 250);
}

function onEvent(ev, g) {
  const s = g.s;
  if (tracker) { tracker.onEvent(ev, g); for (const m of liveMedals(tracker, g)) flashMedal(m); }
  if (ev.type === 'draw') turnDraws[ev.player] = (turnDraws[ev.player] || 0) + 1;
  if (ev.type === 'play' || ev.type === 'pass') {
    const d = turnDraws[ev.player] || 0;
    turnDraws[ev.player] = 0;
    if (d > 3) {
      say(ev.player, 'bigDrawSelf');
      for (const p of s.players) if (p.idx !== ev.player) say(p.idx, 'bigDrawOther');
    }
    if (ev.type === 'play' && ev.points > 20) say(ev.player, 'bigScore');
  }
  const who = ev.player != null ? s.players[ev.player] : null;
  const nm = who ? (isMe(who) ? 'You' : who.name) : '';
  switch (ev.type) {
    case 'play':
      allPlays.push(ev);
      passed.delete(ev.player);
      if (ev.points) toast(`${nm} ${isMe(who) ? 'score' : 'scores'} ${ev.points}!`, ev.player);
      status(`${nm} played ${ev.tile[0]}-${ev.tile[1]}${ev.drew ? ` after drawing ${ev.drew}` : ''}${ev.spinner && s.board.nodes.length > 1 ? ' — a spinner!' : ''}.`);
      break;
    case 'draw':
      if (!isMe(who)) status(`${nm} draws… (${ev.left} left)`);
      break;
    case 'pass':
      passed.add(ev.player);
      if (!isMe(who)) toast(`${nm} passes`, ev.player);
      status(`${nm} ${isMe(who) ? 'pass' : 'passes'}.`);
      break;
    default: break;
  }
}

// =====================================================================
// Rendering
// =====================================================================
function render() {
  if (!game) return;
  renderDocks();
  paintOdos();
  renderBoard();
  renderHand();
}

// ---------- Player docks: icon, name, score and face-down tiles on the table ----------
const SEAT_SPOTS = { 1: ['top'], 2: ['left', 'right'], 3: ['left', 'top', 'right'] };
const AVATAR_COLORS = ['#b5523b', '#3b6fb5', '#8a4fb0', '#2f8f6b'];

function avatarHtml(p) {
  if (p.portrait) return `<span class="av"><img src="${p.portrait}" alt=""></span>`;
  const ch = esc((p.name.trim()[0] || '?').toUpperCase());
  return `<span class="av" style="background:${AVATAR_COLORS[p.idx % 4]}">${ch}</span>`;
}

// ---------- Rolling score counters (old gas-pump style) ----------
// Each score shows as digit wheels. When points come in, the ones wheel spins up
// and each wheel to its left turns only as the one beside it rolls past 9.
const shown = {};         // player idx -> number currently showing (may be fractional mid-roll)
const rolls = {};         // player idx -> { from, to, start }
const ROLL_MS = 1200;
let rollFrame = null;

function odo(p) { return `<span class="odo" data-p="${p.idx}"></span>`; }

function resetRolls() { for (const k of Object.keys(shown)) delete shown[k]; for (const k of Object.keys(rolls)) delete rolls[k]; }

function wheelPos(v, i) {
  // Position (0–10) of the wheel for digit i (0 = ones) when the counter reads v.
  const p = Math.pow(10, i);
  if (i === 0) return v % 10;
  const base = Math.floor(v / p) % 10;
  const lower = (v / p) * 10 % 10;                   // where the wheel to the right is
  return base + Math.max(0, lower - 9);              // turn only while it rolls 9 → 0
}

function paintOdos() {
  if (!game) return;
  const now = performance.now();
  let moving = false;
  for (const p of game.s.players) {
    const target = p.score;
    if (shown[p.idx] == null || target < (shown[p.idx] ?? 0)) { shown[p.idx] = target; delete rolls[p.idx]; }
    const r = rolls[p.idx];
    if (shown[p.idx] < target && (!r || r.to !== target)) rolls[p.idx] = { from: shown[p.idx], to: target, start: now };
    const rr = rolls[p.idx];
    if (rr) {
      const t = Math.min(1, (now - rr.start) / ROLL_MS);
      const ease = 1 - Math.pow(1 - t, 3);
      shown[p.idx] = rr.from + (rr.to - rr.from) * ease;
      if (t >= 1) { shown[p.idx] = rr.to; delete rolls[p.idx]; } else moving = true;
    }
    const v = shown[p.idx];
    const digits = String(target).length;
    for (const el of document.querySelectorAll(`.odo[data-p="${p.idx}"]`)) {
      if (el.childElementCount !== digits) {
        el.innerHTML = Array.from({ length: digits }, () =>
          `<span class="odo-col"><span class="odo-strip">${[0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 0].map((d) => `<i>${d}</i>`).join('')}</span></span>`).join('');
        el.setAttribute('aria-label', String(target));
      }
      [...el.children].forEach((col, k) => {
        const i = digits - 1 - k;                    // digit place for this wheel
        const pos = wheelPos(v, i);
        col.firstElementChild.style.transform = `translateY(calc(${-pos} * var(--cell)))`;
        col.style.opacity = i > 0 && v < Math.pow(10, i) && pos < 0.02 ? '0' : '1'; // no leading zeros
      });
    }
  }
  if (moving && !rollFrame) rollFrame = requestAnimationFrame(() => { rollFrame = null; paintOdos(); });
}

function renderDocks() {
  const s = game.s;
  const table = $('table');
  for (const d of table.querySelectorAll('.dock')) d.remove();
  const me = s.players[mySeat];
  const n = s.players.length;
  const spots = SEAT_SPOTS[n - 1];
  const used = new Set();
  for (let k = 1; k < n; k++) {
    const p = s.players[(me.idx + k) % n];
    const spot = spots[k - 1];
    used.add(spot);
    const d = document.createElement('div');
    const big = display.icons === 'large';
    d.className = `dock ${spot}` + (big ? ' big' : '') + (p.idx === s.turn && !s.handOver ? ' turn' : '') + (passed.has(p.idx) ? ' passed' : '');
    d.dataset.idx = p.idx;
    const shown = Math.min(p.hand.length, 10);
    const backs = Array.from({ length: shown }, () => '<i class="back"></i>').join('') +
      (p.hand.length > shown ? `<em>+${p.hand.length - shown}</em>` : '');
    // Large style: the full portrait stands on top of the card (initial circle if there's no picture)
    const pic = big && p.image ? `<img class="portrait" src="${p.image}" alt="">` : avatarHtml(p);
    d.innerHTML = `${pic}<div class="who"><span class="nm"></span><span class="lv">${p.human && !isMe(p) ? (online && online.offline && online.offline.has(p.idx) ? 'Offline' : 'Online') : LEVEL_NAMES[p.level]}</span>` +
      `<span class="sc">${odo(p)}</span><span class="count">${p.hand.length} tile${p.hand.length === 1 ? '' : 's'}</span></div><div class="backs" title="${p.hand.length} tiles">${backs}</div>`;
    d.querySelector('.nm').textContent = p.name;
    if (p.idx === drawingIdx && p.idx === s.turn && !s.handOver) {
      const tag = document.createElement('div');
      tag.className = 'drawing-tag';
      tag.textContent = 'Drawing tiles…';
      d.appendChild(tag);
    }
    table.appendChild(d);
  }
  table.classList.toggle('big-icons', display.icons === 'large');
  table.classList.toggle('has-top', used.has('top'));
  table.classList.toggle('has-sides', used.has('left'));

  const ends = s.mode === 'fives' && s.board.nodes.length ? ` · Ends <b>${endsTotal(s.board)}</b>` : '';
  const bone = MODES[s.mode].draws ? ` · Boneyard <b>${s.boneyard.length}</b>` : '';
  // Fives: the open-ends count, big, in the corner of the table
  const showEnds = s.mode === 'fives' && s.board.nodes.length > 0;
  $('handBadge').textContent = showEnds ? `Ends ${endsTotal(s.board)}` : '';
  $('handBadge').classList.toggle('hidden', !showEnds);
  // Everyone's score, bottom-left of the table
  $('scoreBadge').innerHTML = s.players.map((p) =>
    `<span class="sb"><span class="sb-n">${esc(isMe(p) ? (p.name || 'You') : p.name)}</span> ${odo(p)}</span>`).join('<span class="sb-dot">·</span>');
  $('info').innerHTML = `${MODES[s.mode].name}${s.mode === 'fives' && s.spinnerRule === 'all' ? ' (all spin)' : ''} to ${s.target} · Hand ${s.handNo}${ends}${bone}`;
  $('me').className = s.turn === me.idx && !s.handOver ? 'turn' : '';
  $('me').innerHTML = `${avatarHtml(me)}<div class="who"><span class="nm"></span><span class="sc">${odo(me)}</span></div>`;
  $('me').querySelector('.nm').textContent = me.name;
}

function renderBoard() {
  const s = game.s;
  const svg = $('board');
  const box = svg.getBoundingClientRect();
  const aspect = box.width / Math.max(1, box.height);
  const lay = layoutBoard(s.board, aspect);
  svg.innerHTML = '';
  addDefs(svg, theme);

  // Targets for the selected tile
  const ghosts = [];
  const me = game.current;
  ghostEls = [];
  if (isMe(me) && !s.handOver && selected) {
    const ends = openEnds(s.board);
    for (const m of game.legalMovesFor().filter((mv) => tileId(mv.tile) === selected)) {
      const end = ends.find((e) => e.nodeId === m.nodeId && e.slot === m.slot);
      const pv = previewPlacement(lay, m, end ? end.value : null);
      if (pv) ghosts.push({ m, pv });
    }
  }

  let bb = { ...lay.bbox };
  for (const g of ghosts) bb = { x0: Math.min(bb.x0, g.pv.rect.x0), y0: Math.min(bb.y0, g.pv.rect.y0), x1: Math.max(bb.x1, g.pv.rect.x1), y1: Math.max(bb.y1, g.pv.rect.y1) };
  // Keep tiles from getting huge early on: show at least ~9 tile-lengths across.
  const pad = 1.2;
  let w = bb.x1 - bb.x0 + pad * 2, h = bb.y1 - bb.y0 + pad * 2;
  const minW = Math.max(14, 18 * Math.min(1, aspect)), minH = minW / aspect;
  w = Math.max(w, minW); h = Math.max(h, minH);
  if (w / h > aspect) h = w / aspect; else w = h * aspect;
  const cx = (bb.x0 + bb.x1) / 2, cy = (bb.y0 + bb.y1) / 2;
  boardBase = { cx, cy, w, h };
  applyBoardView();
  svg.setAttribute('preserveAspectRatio', 'xMidYMid meet');
  placeSideDocks(bb, cx - w / 2, cy - h / 2, w);

  for (const t of lay.tiles) {
    drawTile(svg, t.halves, { theme, spinner: t.spinner && s.spinnerRule !== 'none', className: t.id >= lastNodeCount ? 'fresh' : '' });
  }
  lastNodeCount = s.board.nodes.length;

  ghosts.forEach((g, i) => {
    const grp = drawTile(svg, g.pv.halves, { ghost: true, className: 'ghost' });
    grp.setAttribute('tabindex', '0');
    grp.setAttribute('role', 'button');
    if (s.mode === 'fives' && setup.hints !== false) {
      const r = g.pv.rect;
      // Label what the play would score
      const pts = pointsIf(g.m);
      if (pts) el('text', { x: (r.x0 + r.x1) / 2, y: (r.y0 + r.y1) / 2, class: 'ghost-label' }, grp).textContent = `+${pts}`;
    }
    ghostEls.push({ m: g.m, el: grp });
    grp.addEventListener('click', () => humanPlay(g.m));
    grp.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') humanPlay(g.m); });
  });
}

// ---------- Zooming the table (pinch on phones; Ctrl+wheel / trackpad pinch on desktop) ----------
// Only the tiles on the table zoom — the hand, docks and buttons stay put. The zoom
// survives plays during a hand; it resets on a new hand, with "Fit", or a double-tap.
let boardBase = null;                 // the auto-fit view renderBoard works out
const zoom = { k: 1, px: 0, py: 0 };  // scale and pan (board units) on top of it
const ZOOM_MAX = 4;

function applyBoardView() {
  if (!boardBase) return;
  const b = boardBase;
  zoom.k = Math.min(ZOOM_MAX, Math.max(1, zoom.k));
  const w = b.w / zoom.k, h = b.h / zoom.k;
  // Keep the view inside the fitted area so you can't lose the tiles off-screen.
  const mx = (b.w - w) / 2, my = (b.h - h) / 2;
  zoom.px = Math.min(mx, Math.max(-mx, zoom.px));
  zoom.py = Math.min(my, Math.max(-my, zoom.py));
  const x = b.cx + zoom.px - w / 2, y = b.cy + zoom.py - h / 2;
  $('board').setAttribute('viewBox', `${x} ${y} ${w} ${h}`);
  $('btnZoomFit').classList.toggle('hidden', zoom.k <= 1.01);
}

function resetZoom() {
  zoom.k = 1; zoom.px = 0; zoom.py = 0;
  $('btnZoomFit').classList.add('hidden');
  applyBoardView();
}

// Screen point → board units, using the view as it is right now.
function boardPoint(clientX, clientY) {
  const svg = $('board'), r = svg.getBoundingClientRect();
  const b = boardBase, w = b.w / zoom.k, h = b.h / zoom.k;
  const s = Math.min(r.width / w, r.height / h);           // 'meet' scale
  const ox = r.left + (r.width - w * s) / 2, oy = r.top + (r.height - h * s) / 2;
  const x0 = b.cx + zoom.px - w / 2, y0 = b.cy + zoom.py - h / 2;
  return { x: x0 + (clientX - ox) / s, y: y0 + (clientY - oy) / s, s };
}

// Zoom to scale k while keeping board point P under screen point (clientX, clientY).
function zoomAround(k, P, clientX, clientY) {
  zoom.k = Math.min(ZOOM_MAX, Math.max(1, k));
  zoom.px = 0; zoom.py = 0;
  const now = boardPoint(clientX, clientY);                 // where P would land unpanned
  zoom.px = P.x - now.x; zoom.py = P.y - now.y;
  applyBoardView();
}

(function boardGestures() {
  const svg = $('board');
  const pts = new Map();          // pointerId → {x, y}
  let pinch = null;               // { d0, k0, P }
  let pan = null;                 // { x0, y0, px0, py0, moved }
  let swallowClick = false;
  let lastTapAt = 0;

  const dist = () => { const [a, b] = [...pts.values()]; return Math.hypot(a.x - b.x, a.y - b.y); };
  const mid = () => { const [a, b] = [...pts.values()]; return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }; };

  svg.addEventListener('pointerdown', (e) => {
    if (!boardBase || drag) return;
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pts.size === 2) {
      const m = mid();
      pinch = { d0: Math.max(1, dist()), k0: zoom.k, P: boardPoint(m.x, m.y) };
      pan = null;
      swallowClick = true;   // two fingers down is never a tap on a spot
    } else if (pts.size === 1) {
      pan = { x0: e.clientX, y0: e.clientY, px0: zoom.px, py0: zoom.py, moved: false };
      // Double-tap empty felt to fit everything again
      const now = performance.now();
      if (e.pointerType !== 'mouse' && now - lastTapAt < 320 && !e.target.closest('.ghost') && zoom.k > 1.01) {
        resetZoom(); lastTapAt = 0;
      } else lastTapAt = now;
    }
  });

  // Listen on the window so a finger (or mouse) that slides off the table still counts.
  window.addEventListener('pointermove', (e) => {
    if (!pts.has(e.pointerId)) return;
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pinch && pts.size >= 2) {
      const m = mid();
      zoomAround(pinch.k0 * dist() / pinch.d0, pinch.P, m.x, m.y);
    } else if (pan && zoom.k > 1.01) {
      const dx = e.clientX - pan.x0, dy = e.clientY - pan.y0;
      if (!pan.moved && Math.hypot(dx, dy) < 8) return;   // still a tap
      if (!pan.moved) { pan.moved = true; swallowClick = true; }
      const sc = boardPoint(0, 0).s;
      zoom.px = pan.px0 - dx / sc; zoom.py = pan.py0 - dy / sc;
      applyBoardView();
    }
  });

  const up = (e) => {
    pts.delete(e.pointerId);
    if (pts.size < 2) pinch = null;
    if (pts.size === 1) {          // one finger left after a pinch: carry on as a pan
      const [p] = pts.values();
      pan = { x0: p.x, y0: p.y, px0: zoom.px, py0: zoom.py, moved: true };
    }
    if (!pts.size) { pan = null; setTimeout(() => { swallowClick = false; }, 0); }
  };
  window.addEventListener('pointerup', (e) => { if (pts.has(e.pointerId)) up(e); });
  window.addEventListener('pointercancel', (e) => { if (pts.has(e.pointerId)) up(e); });

  // A pan or pinch shouldn't also play a tile on a highlighted spot.
  svg.addEventListener('click', (e) => { if (swallowClick) { e.stopPropagation(); e.preventDefault(); } }, true);

  // Desktop: Ctrl+wheel (also how trackpad pinch arrives)
  svg.addEventListener('wheel', (e) => {
    if (!e.ctrlKey || !boardBase) return;
    e.preventDefault();
    const P = boardPoint(e.clientX, e.clientY);
    zoomAround(zoom.k * Math.exp(-e.deltaY * 0.01), P, e.clientX, e.clientY);
  }, { passive: false });

  // iOS Safari still pinch-zooms the whole page unless its gesture events are stopped here.
  for (const t of ['gesturestart', 'gesturechange', 'gestureend']) svg.addEventListener(t, (e) => e.preventDefault());

  $('btnZoomFit').addEventListener('click', resetZoom);
})();

// Phones/tablets: slide the left and right players in next to the tiles (away from
// the camera notch when held sideways). As the line grows they move back out, but
// never past the screen's safe area.
const isTouch = window.matchMedia('(pointer: coarse)');
let safeProbe = null;
function safeArea() {
  // CSS env() values can't be read directly, so measure them on a hidden element.
  if (!safeProbe) {
    safeProbe = document.createElement('div');
    safeProbe.style.cssText = 'position:fixed;visibility:hidden;pointer-events:none;padding-left:env(safe-area-inset-left,0px);padding-right:env(safe-area-inset-right,0px)';
    document.body.appendChild(safeProbe);
  }
  const cs = getComputedStyle(safeProbe);
  return { safeL: parseFloat(cs.paddingLeft) || 0, safeR: parseFloat(cs.paddingRight) || 0 };
}
// Side players sit at the screen edges (CSS, inside the safe area). Nothing is
// moved from code, so the cards stay perfectly still while tiles are played.
function placeSideDocks() {}

function pointsIf(m) {
  const sim = game.clone();
  sim.onEvent = null;
  // Only the points for the play itself — not the pips collected if it ends the hand.
  let pts = 0;
  sim.onEvent = (ev) => { if (ev.type === 'play') pts = ev.points || 0; };
  try { sim.play(m); } catch { return 0; }
  return pts;
}

const hiPip = (t) => Math.max(t[0], t[1]);
const loPip = (t) => Math.min(t[0], t[1]);
const highFirst = (t) => [hiPip(t), loPip(t)];

function renderHand() {
  const s = game.s;
  const me = s.players[mySeat];
  const hand = $('hand');
  hand.innerHTML = '';
  const myTurn = s.turn === me.idx && !s.handOver && !busy;
  const moves = myTurn ? game.legalMovesFor() : [];
  const playable = new Set(moves.map((m) => tileId(m.tile)));
  // Sorted for your eyes only (it never leaves this device): 6-6 on the left, then
  // 6-5 … 6-0, 5-5 … 5-0, and so on down to 0-0 on the right. Each tile shows its
  // bigger number on top so like numbers line up.
  const sorted = [...me.hand].sort((a, b) => hiPip(b) - hiPip(a) || loPip(b) - loPip(a));
  for (const t of sorted) {
    const id = tileId(t);
    const svg = tileSvg(highFirst(t), { theme });
    svg.classList.add(playable.has(id) ? 'playable' : myTurn ? 'dim' : 'idle');
    if (selected === id) svg.classList.add('selected');
    svg.dataset.id = id;
    svg.addEventListener('pointerdown', (e) => startDrag(e, t, moves, svg));
    hand.appendChild(svg);
  }
  // Size tiles so the whole hand fits on one row (phones, big draws)
  const n = sorted.length || 1;
  const gap = parseFloat(getComputedStyle(hand).columnGap) || 6;
  // The hand sits between your icon and the buttons, so measure what's left of the tray.
  const tray = $('tray'), cs = getComputedStyle(tray);
  const trayGap = parseFloat(cs.columnGap) || 12;
  const room = tray.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight)
    - $('me').offsetWidth - $('actions').offsetWidth - trayGap * 2;
  const availW = room - gap * (n - 1) - 10;
  const hgt = Math.max(36, Math.min(tray.clientHeight - 22, 128, availW / (n * 0.545)));
  for (const t of hand.children) t.style.height = `${hgt}px`;
  const canDraw = myTurn && game.canDraw();
  const mustPass = myTurn && !moves.length && !canDraw;
  $('btnDraw').classList.toggle('hidden', !MODES[s.mode].draws);
  $('btnDraw').disabled = !canDraw;
  $('btnDraw').classList.toggle('pulse', canDraw);
  const left = s.boneyard.length;
  $('btnDraw').innerHTML = `Draw <small>(${left} in boneyard)</small>`;
  $('btnPass').disabled = !mustPass;
  $('btnPass').classList.toggle('pulse', mustPass);
}

// ---------- Dragging tiles from the hand ----------
// A tap still works as before; moving more than a few pixels turns it into a drag.
// While dragging, every spot the tile fits is outlined and the nearest one lights up.
let ghostEls = [];
let drag = null;

function startDrag(e, t, moves, node) {
  if (!myTurnNow() || e.button > 0) return;
  e.preventDefault();
  drag = { t, moves, node, x0: e.clientX, y0: e.clientY, active: false, float: null, hot: null };
  window.addEventListener('pointermove', onDragMove);
  window.addEventListener('pointerup', onDragEnd);
  window.addEventListener('pointercancel', cancelDrag);
}

function onDragMove(e) {
  if (!drag) return;
  if (!drag.active) {
    if (Math.hypot(e.clientX - drag.x0, e.clientY - drag.y0) < 8) return;
    const id = tileId(drag.t);
    if (!drag.moves.some((m) => tileId(m.tile) === id)) { shake(drag.t); return cancelDrag(); }
    drag.active = true;
    const r = drag.node.getBoundingClientRect();
    drag.w = r.width; drag.h = r.height;
    drag.float = tileSvg(highFirst(drag.t), { theme, className: 'drag-float' });
    drag.float.style.width = `${r.width}px`; drag.float.style.height = `${r.height}px`;
    document.body.appendChild(drag.float);
    selected = id;
    render();
    const src = $('hand').querySelector(`[data-id="${id}"]`);
    if (src) src.classList.add('lifted');
  }
  drag.float.style.transform = `translate(${e.clientX - drag.w / 2}px, ${e.clientY - drag.h / 2}px) rotate(-6deg)`;
  // Nearest target within reach
  let best = null, bestD = Infinity;
  for (const g of ghostEls) {
    const b = g.el.getBoundingClientRect();
    const d = Math.hypot(e.clientX - (b.left + b.width / 2), e.clientY - (b.top + b.height / 2));
    if (d < bestD) { bestD = d; best = g; }
  }
  const reach = Math.max(70, drag.h * 1.1);
  const hot = best && bestD < reach ? best : null;
  for (const g of ghostEls) g.el.classList.toggle('hot', g === hot);
  drag.hot = hot;
}

function onDragEnd(e) {
  if (!drag) return;
  const d = drag;
  cleanupDrag();
  if (!d.active) return onHandTile(d.t, d.moves); // it was a tap
  if (d.hot) return humanPlay(d.hot.m);
  // Dropped over the table with only one possible spot → play it there.
  const tb = $('table').getBoundingClientRect();
  const overTable = e.clientX >= tb.left && e.clientX <= tb.right && e.clientY >= tb.top && e.clientY <= tb.bottom;
  const mine = d.moves.filter((m) => tileId(m.tile) === tileId(d.t));
  if (overTable && mine.length === 1) return humanPlay(mine[0]);
  selected = mine.length > 1 ? tileId(d.t) : null;
  status(selected ? 'Drop it on a highlighted spot, or tap one.' : 'Your turn.');
  render();
}

function cancelDrag() {
  const wasActive = drag && drag.active;
  cleanupDrag();
  if (wasActive) { selected = null; render(); }
}

function cleanupDrag() {
  if (drag && drag.float) drag.float.remove();
  drag = null;
  window.removeEventListener('pointermove', onDragMove);
  window.removeEventListener('pointerup', onDragEnd);
  window.removeEventListener('pointercancel', cancelDrag);
}

function shake(t) {
  const node = $('hand').querySelector(`[data-id="${tileId(t)}"]`);
  if (node) { node.classList.remove('shake'); void node.getBoundingClientRect(); node.classList.add('shake'); }
}

function onHandTile(t, moves) {
  if (!myTurnNow()) return;
  const id = tileId(t);
  const mine = moves.filter((m) => tileId(m.tile) === id);
  if (!mine.length) {
    shake(t);
    return;
  }
  // Double-tap plays a tile that fits in only one place; one tap just picks it up
  // and shows where it can go (tap a spot, or drag, to place it).
  const now = performance.now();
  const isDouble = lastTap.id === id && now - lastTap.at < 450;
  lastTap = { id, at: now };
  if (isDouble && mine.length === 1) { lastTap = { id: null, at: 0 }; return humanPlay(mine[0]); }
  if (isDouble) { selected = id; status('It fits in more than one place — tap the spot you want.'); return render(); }
  selected = selected === id ? null : id;
  status(selected ? (mine.length === 1 ? 'Double-tap the tile, tap the spot, or drag it there.' : 'Tap a highlighted spot, or drag it there.') : 'Your turn.');
  render();
}
let lastTap = { id: null, at: 0 };

// Drawing: open the boneyard and let you pick face-down tiles yourself. Their
// values were fixed by the shuffle at the deal; you're choosing which one to take.
// The window stays until you draw a tile you can play or the boneyard runs out.
$('btnDraw').onclick = () => {
  if (!myTurnNow() || !game.canDraw()) return;
  showBoneyard();
};

function showBoneyard() {
  const s = game.s;
  const slots = s.boneyard.slice();          // the actual tiles, in their shuffled spots
  const taken = new Map();                    // slot -> tile you drew from it
  let closing = false;
  const need = [...new Set(openEnds(s.board).map((e) => e.value))].sort((a, b) => a - b);
  const draw = () => {
    const grid = slots.map((t, k) => taken.has(k)
      ? `<div class="by-slot taken" data-k="${k}"></div>`
      : `<button class="by-slot" data-k="${k}" aria-label="Face-down tile"></button>`).join('');
    showOverlay(`<h2>Boneyard</h2>
      <p class="by-need">You need a tile with ${need.map((v) => `<b class="gold">${v}</b>`).join(' or ')}. Pick one.</p>
      <div class="by-grid">${grid}</div>
      <p class="by-msg" id="byMsg">${slots.length - taken.size} left in the boneyard</p>`, 'boneyard');
    for (const el of $('panel').querySelectorAll('.by-slot')) {
      const k = Number(el.dataset.k);
      el.appendChild(taken.has(k) ? tileSvg(taken.get(k), { theme }) : tileSvg([0, 0], { theme, faceDown: true }));
      if (!taken.has(k)) el.onclick = () => pick(k);
    }
  };
  const pick = async (k) => {
    if (closing || taken.has(k) || !myTurnNow() || !game.canDraw()) return;
    // Each tile drawn so far closed up the row, so count the empty spots before this one
    const idx = k - [...taken.keys()].filter((j) => j < k).length;
    if (idx < 0 || idx >= game.s.boneyard.length) return;
    const t = await act({ type: 'draw', index: idx }); // online guests wait for the host's answer
    if (!t) return draw();
    taken.set(k, t);
    draw();
    const slotEl = $('panel').querySelector(`.by-slot[data-k="${k}"]`);
    if (slotEl) slotEl.classList.add('flip');
    const plays = game.legalMovesFor().length > 0;
    if (plays || !game.canDraw()) {
      closing = true;
      $('byMsg').innerHTML = plays ? `You drew the <b class="gold">${t[0]}-${t[1]}</b> — it plays!` : `You drew the ${t[0]}-${t[1]}. The boneyard is empty — you'll have to pass.`;
      setTimeout(() => {
        hideOverlay();
        status(plays ? `You drew the ${t[0]}-${t[1]} — play it.` : 'Nothing to play and the boneyard is empty — pass.');
        render();
      }, 1300);
    } else {
      $('byMsg').textContent = `You drew the ${t[0]}-${t[1]} — no match. Pick another.`;
    }
    render();
  };
  draw();
}

$('btnPass').onclick = () => {
  if (!myTurnNow() || !game.mustPass()) return;
  busy = true;
  act({ type: 'pass' });
  render();
  nextTurn(step, 300);
};

let toastTimer = null;
// Pop-up pill, placed next to the player it's about (below the top player,
// beside the left/right players, above your own icon).
function toast(msg, idx = null) {
  const t = $('toast');
  t.textContent = msg;
  t.style.left = t.style.right = t.style.top = t.style.bottom = '';
  t.style.setProperty('--tx', '-50%');
  const table = $('table'), tr = table.getBoundingClientRect();
  const p = idx != null && game ? game.s.players[idx] : null;
  const dock = p && !isMe(p) ? table.querySelector(`.dock[data-idx="${idx}"]`) : null;
  if (isMe(p)) {
    const m = $('me').getBoundingClientRect();
    t.style.left = `${Math.max(90, m.left - tr.left + m.width / 2)}px`;
    t.style.top = 'auto'; t.style.bottom = '54px';
  } else if (dock && dock.classList.contains('left')) {
    const d = dock.getBoundingClientRect();
    t.style.left = `${d.right - tr.left + 12}px`; t.style.top = `${d.top - tr.top + 24}px`; t.style.setProperty('--tx', '0px');
  } else if (dock && dock.classList.contains('right')) {
    const d = dock.getBoundingClientRect();
    t.style.left = 'auto'; t.style.right = `${tr.right - d.left + 12}px`; t.style.top = `${d.top - tr.top + 24}px`; t.style.setProperty('--tx', '0px');
  }
  t.classList.add('show');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('show'), 1500);
}
function status(msg) { $('status').textContent = msg; }

// =====================================================================
// Overlays
// =====================================================================
function showOverlay(html, cls = '') { $('panel').className = `panel ${cls}`; $('panel').innerHTML = html; $('overlay').classList.remove('hidden'); }
function hideOverlay() { $('overlay').classList.add('hidden'); }

function resultTable(r) {
  const s = game.s;
  const rows = s.players.map((p, i) => `
    <tr class="${r.winner === i ? 'win' : ''}">
      <td>${esc(p.human ? p.name : p.name)}</td>
      <td><div class="mini-hand" data-i="${i}"></div></td>
      <td class="num">${r.counts[i]}</td>
      <td class="num">${r.handPoints[i] ? '+' + r.handPoints[i] : ''}</td>
      <td class="num"><b>${p.score}</b></td>
    </tr>`).join('');
  return `<table class="res-table"><tr><th>Player</th><th>Left in hand</th><th class="num">Pips</th><th class="num">This hand</th><th class="num">Total</th></tr>${rows}</table>`;
}
function fillMiniHands(r) {
  for (const div of $('panel').querySelectorAll('.mini-hand')) {
    for (const t of r.hands[Number(div.dataset.i)]) div.appendChild(tileSvg(t, { theme, horizontal: true }));
  }
}

function handHeadline(r) {
  const s = game.s;
  const w = r.winner != null ? s.players[r.winner] : null;
  if (r.reason === 'domino') return `${isMe(w) ? 'You' : esc(w.name)} dominoed${r.award ? ` for <b class="gold">${r.award}</b>` : ''}!`;
  if (r.reason === 'blocked') return w ? `Blocked — ${isMe(w) ? 'you have' : esc(w.name) + ' has'} the low count (<b class="gold">+${r.award}</b>)` : 'Blocked — tie for low count, no points';
  return 'Hand over';
}

function showHandOver() {
  const r = game.s.handResult;
  render();
  const next = isGuest()
    ? `<p class="st-note wait-host">Waiting for ${esc(game.s.players[0].name)} to deal the next hand…</p>`
    : '<div class="buttons"><button class="btn primary" id="btnNext">Next hand</button></div>';
  showOverlay(`<h2>Hand ${r.handNo}</h2><p>${handHeadline(r)}</p>${resultTable(r)}${next}`, 'summary');
  fillMiniHands(r);
  if ($('btnNext')) $('btnNext').onclick = () => { hideOverlay(); newHand(); };
}

function showGameOver() {
  const s = game.s;
  const r = s.handResult;
  render();
  const w = s.players[s.winner];
  if (!recorded) {
    recorded = true;
    const human = mySeat;
    let best = 0, doms = 0, handsWon = 0;
    for (const h of s.history) { if (h.winner === human) { handsWon++; if (h.reason === 'domino') doms++; } }
    for (const ev of allPlays) if (ev.player === human) best = Math.max(best, ev.points || 0);
    // Stats are kept for this device's player only
    const statPlayers = s.players.map((p) => ({ ...p, human: isMe(p) }));
    recordGame({ mode: s.mode, spinnerRule: s.spinnerRule, players: statPlayers, winner: s.winner,
      scores: s.players.map((p) => p.score), hands: s.handNo, dominoes: doms, bestPlay: best, handsWon, target: s.target });
    allPlays = [];
    if (tracker) newMedals = commitGame(tracker, game);
  }
  const human = s.players[mySeat];
  const corey = s.players.find((p) => p.loseImage);
  if (corey && s.winner !== human.idx && !gloatShown) { gloatShown = true; showGloat(corey); }
  const head = s.winner === null ? 'Game over' : isMe(w) ? 'You win! 🎉' : `${esc(w.name)} wins`;
  // What the computer players say about the result
  const quotes = s.players.filter((p) => !p.human).map((p) => {
    const line = p.idx === s.winner ? lineFor(p.rosterId, 'win')
      : (p.score === 0 && lineFor(p.rosterId, 'loseZero')) || lineFor(p.rosterId, 'lose');
    return line ? `<div class="quote">${avatarHtml(p)}<b>${esc(p.name)}:</b> “${esc(line)}”</div>` : '';
  }).join('');
  const shown = newMedals.slice(0, 8);
  const medalsHtml = newMedals.length ? `<div class="new-medals"><h3>New medals!</h3><div class="medal-row">${shown.map((m) =>
    `<div class="nm-item" tabindex="0"><img src="${medalImg(m.medal)}" alt="${MEDAL_NAMES[m.medal]}"><span>${esc(m.a.name)}</span>
      <div class="nm-tip"><b>${MEDAL_NAMES[m.medal]} · ${esc(m.a.name)}</b>${esc(m.a.desc)}${m.a.tiers.length > 1 ? ` <em>(${m.a.tiers[m.tier].toLocaleString()} time${m.a.tiers[m.tier] === 1 ? '' : 's'})</em>` : ''}</div></div>`).join('')}
    ${newMedals.length > shown.length ? `<div class="nm-more">+${newMedals.length - shown.length} more</div>` : ''}</div></div>` : '';
  showOverlay(`<h2>${head}</h2><p>${r.reason === 'reachedTarget' ? 'Reached the target on a scoring play.' : handHeadline(r)}</p>${quotes}${resultTable(r)}${medalsHtml}
    <div class="buttons"><button class="btn primary" id="btnAgain">Play again</button><button class="btn" id="goAch">Achievements</button><button class="btn" id="btnSt">Stats</button></div>`, 'summary');
  fillMiniHands(r);
  $('goAch').onclick = () => showAchievements(showGameOver);
  // Phones have no hover: tap a medal to show or hide its description
  for (const it of $('panel').querySelectorAll('.nm-item')) it.onclick = () => {
    const on = !it.classList.contains('tip');
    for (const x of $('panel').querySelectorAll('.nm-item.tip')) x.classList.remove('tip');
    it.classList.toggle('tip', on);
  };
  // Back to the main screen (your last choices are kept) so you can change the game or opponents.
  $('btnAgain').onclick = () => { document.getElementById('gloat')?.remove(); toSetup(); };
  $('btnSt').onclick = () => showStats(true);
}


// ---------- Medal flash (as each one is earned) ----------
function flashMedal(m) {
  let box = document.getElementById('medalPops');
  if (!box) { box = document.createElement('div'); box.id = 'medalPops'; }
  // On the table (just below the top player) during a game; top of the page otherwise
  const host = game && !$('game').classList.contains('hidden') ? $('table') : document.body;
  if (box.parentElement !== host) host.appendChild(box);
  box.classList.toggle('in-table', host !== document.body);
  const d = document.createElement('div');
  d.className = 'medal-pop';
  d.innerHTML = `<img src="${medalImg(m.medal)}" alt=""><div><small>${MEDAL_NAMES[m.medal]} medal</small><b>${esc(m.a.name)}</b></div>`;
  box.appendChild(d);
  setTimeout(() => d.classList.add('out'), 3000);
  setTimeout(() => d.remove(), 3500);
}

// ---------- Speech bubbles ----------
function say(idx, event) {
  const p = game.s.players[idx];
  if (!p || p.human) return;
  const line = lineFor(p.rosterId, event);
  if (!line) return;
  const table = $('table');
  const dock = table.querySelector(`.dock[data-idx="${idx}"]`);
  if (!dock) return;
  const tr = table.getBoundingClientRect(), dr = dock.getBoundingClientRect();
  const b = document.createElement('div');
  b.className = 'bubble';
  b.textContent = line;
  if (dock.classList.contains('top')) { b.classList.add('below'); b.style.left = `${dr.left - tr.left + dr.width / 2}px`; b.style.top = `${dr.bottom - tr.top + 10}px`; }
  else if (dock.classList.contains('left')) { b.classList.add('right'); b.style.left = `${dr.right - tr.left + 10}px`; b.style.top = `${dr.top - tr.top + 18}px`; }
  else { b.classList.add('left'); b.style.right = `${tr.right - dr.left + 10}px`; b.style.top = `${dr.top - tr.top + 18}px`; }
  table.appendChild(b);
  setTimeout(() => b.classList.add('fade'), 2200);
  setTimeout(() => b.remove(), 2700);
}

// ---------- Achievements screen ----------
function showAchievements(back) {
  const rec = loadRecord();
  let got = 0;
  const sections = CATEGORIES.map((cat, ci) => {
    const rows = ACHIEVEMENTS.filter((a) => a.cat === ci).map((a) => {
      const v = progressOf(rec, a);
      const n = tiersReached(a, v);
      got += n;
      const top = n ? medalFor(a, n - 1) : (a.tiers.length === 1 ? a.medal : 'bronze');
      const next = a.tiers[n];
      const prog = next != null ? `${Math.min(v, next).toLocaleString()} / ${next.toLocaleString()}` : 'Complete';
      const pips = a.tiers.length > 1
        ? `<div class="pips">${MEDALS.map((m, i) => `<i class="pip ${m} ${i < n ? 'on' : ''}" title="${MEDAL_NAMES[m]}: ${a.tiers[i].toLocaleString()}"></i>`).join('')}</div>`
        : `<div class="pips single">${MEDAL_NAMES[a.medal]}</div>`;
      return `<div class="ach ${n ? 'got' : ''}"><img src="${medalImg(top)}" alt=""><div class="ach-txt"><b>${esc(a.name)}</b><span>${esc(a.desc)}</span></div>
        <div class="ach-prog">${pips}<small>${prog}</small></div></div>`;
    }).join('');
    return `<h3 class="ach-cat">${esc(cat)}</h3>${rows}`;
  }).join('');
  showOverlay(`<h2>Achievements</h2><p class="ach-sum"><b>${got}</b> of ${totalMedals()} medals earned</p>
    <div class="ach-list">${sections}</div>
    <div class="buttons"><button class="btn primary" id="achBack">Back</button><button class="btn" id="achReset">Reset medals</button></div>`);
  $('achBack').onclick = () => (back ? back() : hideOverlay());
  $('achReset').onclick = () => { if (confirm('Erase all medals and achievement progress?')) { resetRecord(); showAchievements(back); } };
}

// Shown over everything when you lose a game with Corey at the table. Tap to close.
function showGloat(p) {
  const img = new Image();
  img.onload = () => {
    const d = document.createElement('div');
    d.id = 'gloat';
    d.appendChild(img);
    const cap = document.createElement('p'); cap.textContent = `${p.name} wins. Tap to continue.`; d.appendChild(cap);
    d.onclick = () => d.remove();
    document.body.appendChild(d);
  };
  img.src = p.loseImage; // silently skipped until the picture is added
}

function toSetup() {
  hideOverlay();
  clearTimeout(turnTimer);
  leaveOnline();
  game = null; allPlays = [];
  $('game').classList.add('hidden');
  $('setup').classList.remove('hidden');
  renderSetup();
}

function showMenu() {
  showOverlay(`<h2>Menu</h2>
    <div class="buttons" style="flex-wrap:wrap">
      <button class="btn primary" id="mResume">Resume</button>
      <button class="btn" id="mRules">Rules</button>
      <button class="btn" id="mSettings">Settings</button>
      <button class="btn" id="mAch">Achievements</button>
      <button class="btn" id="mStats">Stats</button>
      <button class="btn" id="mAbout">About</button>
      <button class="btn" id="mQuit">Quit game</button>
    </div>`);
  $('mResume').onclick = hideOverlay;
  $('mRules').onclick = showRules;
  $('mStats').onclick = () => showStats(true);
  $('mAch').onclick = () => showAchievements(showMenu);
  $('mAbout').onclick = showAbout;
  $('mSettings').onclick = showSettings;
  const quitMsg = !online ? 'Quit this game? It won’t count in your stats.'
    : online.role === 'host' ? 'Quit this game? It ends the game for everyone.'
    : 'Leave this game? A computer player will take your seat.';
  $('mQuit').onclick = () => { if (confirm(quitMsg)) toSetup(); };
}
$('btnMenu').onclick = showMenu;

function showRules() {
  showOverlay(`<h2>Rules</h2><div class="rules">
    <h3>The deal</h3><p>Moe's Dominoes uses a double-six set (28 tiles). Fives always deals 7 tiles each. Block and Draw deal 7 each with 2 players and 5 each with 3 or 4 — except 4-player Block, which deals 7 each. The rest are the boneyard (none when all 28 are dealt). Everyone plays for themselves.</p>
    <h3>Who leads</h3><p>On the first hand, the player with the highest double leads and must play it (if nobody has a double, the heaviest tile leads). After that, the winner of the last hand leads with any tile — the player who went out, or the lowest count when the hand was blocked. If a blocked hand ties for the lowest count, the highest double leads again.</p>
    <h3>Playing</h3><p>Turns go clockwise. Match one end of your tile to an open end of the line. Doubles are placed crosswise. Tap a tile to see where it fits, then tap the spot, double-tap the tile, or drag it there.</p>
    <h3>Ending a hand</h3><p><b>Going out (domino):</b> play your last tile and you score the pips left in everyone else's hands.<br>
      <b>Blocked:</b> when nobody can play, the lowest count wins the hand and scores the <i>difference</i>: everyone else's pips minus their own. Example: you hold 8, your opponents hold 28 between them — you score 20. A tie for lowest scores nothing.</p>
    <h3>Fives</h3><p>After each play, add up the open ends of the line. A double at an end counts both halves. If the total is a multiple of 5 (5, 10, 15…) you score it right away. Stuck? Draw from the boneyard until you can play; pass only when it's empty. End-of-hand points are rounded to the nearest 5. Reach the target on a scoring play and you win on the spot.</p>
    <p><b>First spinner only:</b> the first double played becomes the spinner — once both its long sides are covered, you can also play off its two short sides. <b>Every double spins:</b> every double works that way.</p>
    <h3>Block</h3><p>No drawing. If you can't play, you pass.</p>
    <h3>Draw</h3><p>Like Block, but when you can't play you draw from the boneyard until you can. Pass only when the boneyard is empty.</p>
    <h3>Winning</h3><p>The first player to reach the target score (chosen at setup) wins.</p>
  </div><div class="buttons"><button class="btn primary" id="rBack">Back</button></div>`);
  $('rBack').onclick = () => (game ? showMenu() : hideOverlay());
}

// Download every stats table (all game types) as a CSV file for Excel / Google Sheets.
function exportStats() {
  const st = loadStats();
  const q = (v) => (/[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v));
  const pct = (w, n) => (n ? Math.round((100 * w) / n) : '');
  const rows = [['Game type', 'Table', 'Level / Player', 'Played', 'Won', 'Lost', 'Win %', 'Avg points', 'Hands won', 'Hands played',
    'Dominoes', 'Best play', 'Best margin', 'They won', 'Finished ahead', 'Current streak', 'Best streak']];
  for (const opt of [{ key: 'all', name: 'All Games' }, ...VARIANTS]) {
    const v = viewStats(st, opt.key);
    const line = (label, L) => rows.push([opt.name, 'By difficulty', label, L.played, L.won, L.played - L.won, pct(L.won, L.played),
      L.played ? Math.round(L.points / L.played) : '', L.handsWon, L.hands, L.dominoes, L.bestPlay || '', L.bestMargin || '', '', '',
      label === 'Total' ? v.streak.cur : '', label === 'Total' ? v.streak.best : '']);
    for (const lv of LEVEL_ORDER) if (v.byLevel[lv]) line(LEVEL_NAMES[lv], v.byLevel[lv]);
    line('Total', v.total);
    for (const [id, r] of Object.entries(v.vs)) {
      const who = byId(id);
      rows.push([opt.name, 'Vs. players', who ? who.name : r.name, r.played, r.won, '', pct(r.won, r.played), '', '', '', '', '', '', r.theyWon, r.ahead, '', '']);
    }
  }
  const csv = '﻿' + rows.map((r) => r.map(q).join(',')).join('\r\n');
  download(`Moes-Dominoes-stats-${new Date().toISOString().slice(0, 10)}.csv`, csv, 'text/csv;charset=utf-8');
}

// ---------- Backup / import (stats, medals, players, settings) ----------
const BACKUP_PREFIX = 'moesDominoes.';
function download(name, text, type) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

function backupAll() {
  const data = {};
  for (let i = 0; i < localStorage.length; i++) {
    const k = localStorage.key(i);
    if (k.startsWith(BACKUP_PREFIX)) data[k] = localStorage.getItem(k);
  }
  const file = { app: "Moe's Dominoes", kind: 'backup', version: 1, saved: new Date().toISOString(), data };
  download(`Moes-Dominoes-backup-${new Date().toISOString().slice(0, 10)}.json`, JSON.stringify(file, null, 1), 'application/json');
}

function restoreAll() {
  const inp = document.createElement('input');
  inp.type = 'file';
  inp.accept = '.json,application/json';
  inp.onchange = async () => {
    const f = inp.files && inp.files[0];
    if (!f) return;
    let file;
    try { file = JSON.parse(await f.text()); } catch { return alert('That file isn’t a Moe’s Dominoes backup.'); }
    if (!file || file.kind !== 'backup' || !file.data || typeof file.data !== 'object') return alert('That file isn’t a Moe’s Dominoes backup.');
    const keys = Object.keys(file.data).filter((k) => k.startsWith(BACKUP_PREFIX) && typeof file.data[k] === 'string');
    if (!keys.length) return alert('That backup is empty.');
    const when = file.saved ? new Date(file.saved).toLocaleString() : 'an unknown date';
    if (!confirm(`Replace the stats, medals, players and settings on this device with the backup from ${when}?${game && !game.s.gameOver ? ' The game in progress will end.' : ''}`)) return;
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const k = localStorage.key(i);
      if (k.startsWith(BACKUP_PREFIX)) localStorage.removeItem(k);
    }
    for (const k of keys) localStorage.setItem(k, file.data[k]);
    location.reload();
  };
  inp.click();
}

let statsView = 'all';
function showStats(fromGame = false) {
  const st = loadStats();
  const v = viewStats(st, statsView);
  const fives = statsView === 'all' || statsView.startsWith('fives');
  const pct = (w, n) => (n ? `${Math.round((100 * w) / n)}%` : '–');
  const dash = (n, x) => (n ? x : '–');
  const lineRow = (label, L, cls = '') => `<tr class="${cls}"><td>${label}</td>
    <td class="num">${L.played}</td><td class="num">${L.won}</td><td class="num">${L.played - L.won}</td>
    <td class="num">${pct(L.won, L.played)}</td><td class="num">${dash(L.played, Math.round(L.points / (L.played || 1)))}</td>
    <td class="num">${dash(L.hands, `${L.handsWon}/${L.hands}`)}</td><td class="num">${dash(L.played, L.dominoes)}</td>
    ${fives ? `<td class="num">${dash(L.bestPlay, L.bestPlay)}</td>` : ''}<td class="num">${dash(L.bestMargin, L.bestMargin)}</td></tr>`;
  const zero = { played: 0, won: 0, points: 0, hands: 0, handsWon: 0, dominoes: 0, bestPlay: 0, bestMargin: 0 };
  const levelRows = LEVEL_ORDER.map((lv) => lineRow(LEVEL_NAMES[lv], v.byLevel[lv] || zero)).join('') + lineRow('<b>Total</b>', v.total, 'total');

  // Every player you can sit with, plus anyone from older games
  const roster = allPlayers();
  const ids = [...roster.map((r) => r.id), ...Object.keys(v.vs).filter((id) => !roster.some((r) => r.id === id))];
  const vsRows = ids.map((id) => {
    const r = v.vs[id] || { played: 0, won: 0, theyWon: 0, ahead: 0 };
    const who = byId(id) || { name: (v.vs[id] && v.vs[id].name) || id, face: null };
    return `<tr><td><span class="who-cell">${avatarHtml({ name: who.name, portrait: who.face, idx: 1 })}${esc(who.name)}</span></td>
      <td class="num">${r.played}</td><td class="num">${r.won}</td><td class="num">${r.theyWon}</td>
      <td class="num">${pct(r.won, r.played)}</td><td class="num">${dash(r.played, `${r.ahead}/${r.played}`)}</td></tr>`;
  }).join('');

  const opts = [{ key: 'all', name: 'All Games' }, ...VARIANTS];
  showOverlay(`<h2>Stats</h2>
    <div class="seg stats-seg">${opts.map((o) => `<button data-v="${o.key}" class="${o.key === statsView ? 'on' : ''}">${o.name}</button>`).join('')}</div>
    <p class="streaks">Win streak: <b>${v.streak.cur}</b> now · best <b>${v.streak.best}</b></p>
    <h3 class="st-h">By difficulty</h3>
    <p class="st-note">A game counts under the toughest computer player at the table.</p>
    <div class="table-scroll"><table class="res-table stats-table"><tr><th>Level</th><th class="num">Played</th><th class="num">Won</th><th class="num">Lost</th>
      <th class="num">Win %</th><th class="num">Avg pts</th><th class="num">Hands won</th><th class="num">Dominoes</th>
      ${fives ? '<th class="num">Best play</th>' : ''}<th class="num">Best margin</th></tr>${levelRows}</table></div>
    <h3 class="st-h">Vs. players</h3>
    <div class="table-scroll"><table class="res-table stats-table"><tr><th>Player</th><th class="num">Games together</th><th class="num">You won</th>
      <th class="num">They won</th><th class="num">Your win %</th><th class="num">Finished ahead</th></tr>${vsRows}</table></div>
    <div class="buttons"><button class="btn primary" id="sBack">Back</button><button class="btn" id="sExport">Export stats</button>
      <button class="btn" id="sBackup">Back up</button><button class="btn" id="sRestore">Import backup</button><button class="btn" id="sReset">Reset stats</button></div>
    <p class="st-note">Export stats makes a spreadsheet (CSV). Back up saves your stats, medals, players and settings in one file that Import backup can load on any device.</p>`);
  $('sExport').onclick = exportStats;
  $('sBackup').onclick = backupAll;
  $('sRestore').onclick = restoreAll;
  for (const b of $('panel').querySelectorAll('.stats-seg button')) b.onclick = () => { statsView = b.dataset.v; showStats(fromGame); };
  $('sBack').onclick = () => (fromGame && game && !game.s.gameOver ? showMenu() : game && game.s.gameOver ? showGameOver() : hideOverlay());
  $('sReset').onclick = () => { if (confirm('Erase all stats?')) { resetStats(); showStats(fromGame); } };
}

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

// Re-flow the table when the window or phone rotates
let rz = null;
new ResizeObserver(() => { clearTimeout(rz); rz = setTimeout(() => game && renderBoard(), 60); }).observe($('table'));

renderSetup();

// =====================================================================
// Online play
// =====================================================================
// The host's device runs the game; guests see views and send moves (see online.js).
// online: see the state near the top of this file
const isGuest = () => !!online && online.role === 'guest';

/** Host: send each guest what their seat may see, with everything that happened since. */
function publish(onlySeat = null) {
  if (!online || online.role !== 'host' || !game) return;
  const evs = onlySeat == null ? online.outbox.splice(0) : [];
  for (const seat of online.room.guestSeats()) {
    if (onlySeat != null && seat !== onlySeat) continue;
    online.room.sendView(seat, wireView(seat), evs);
  }
}

/** A view without big pictures (photos go once, in the lobby). */
function wireView(seat) {
  const v = game.viewFor(seat);
  for (const p of v.players) {
    if (p.portrait && p.portrait.startsWith('data:')) p.portrait = null;
    if (p.image && p.image.startsWith('data:')) p.image = null;
  }
  return v;
}

// ---------- Host side ----------
function hostOnline() {
  saveSetup(setup);
  const code = newRoomCode();
  const seats = [{ kind: 'me', name: setup.name || 'You', photo: loadMe().photo || null }];
  for (let i = 0; i < setup.players - 1; i++) {
    const c = cpuPlayer(i);
    seats.push({ kind: 'open', name: c.name, level: c.level, photo: c.portrait });
  }
  const settings = { mode: setup.mode, spinnerRule: setup.spinnerRule, target: setup.target, players: setup.players };
  online = { role: 'host', code, outbox: [], offline: new Map(), offlineTimers: {} };
  online.room = new HostRoom(code, seats, settings, {
    onReady: () => { online.room.ready = true; if (!game && $('olHostMsg')) $('olHostMsg').textContent = ''; },
    onError: (e) => {
      if (game) return toast('Connection problem — moves may not reach the other players');
      leaveOnline();
      showOverlay(`<h2>Play Online</h2><p>${esc(e.message)}</p><p class="st-note">Check your internet connection and try again.</p>
        <div class="buttons"><button class="btn primary" id="olRetry">Try again</button><button class="btn" id="olBack">Back</button></div>`);
      $('olRetry').onclick = hostOnline; $('olBack').onclick = showOnline;
    },
    onLobby: () => { if (!game) showHostLobby(); },
    onMove: (seat, action) => { if (!receiveMove(seat, action)) publish(seat); }, // refused: resend so they can try again
    onRejoin: (seat) => { if (game) publish(seat); },
    onLeave: (seat) => { if (game) replaceWithComputer(seat, 'left'); },
    onPresence: (seat, connected) => hostPresence(seat, connected),
  });
  showHostLobby();
}

function seatRows(seats, meIdx) {
  return seats.map((st, i) => {
    const tag = i === meIdx ? 'You'
      : st.kind === 'me' ? 'Host'
      : st.kind === 'guest' ? 'Joined'
      : `Computer (${LEVEL_NAMES[st.level] || 'Medium'}) unless someone joins`;
    return `<div class="seat-row ${st.kind}">${avatarHtml({ name: st.name || '?', portrait: st.photo, idx: i })}
      <b>${esc(st.name || 'Open seat')}</b><span>${esc(tag)}</span></div>`;
  }).join('');
}

function settingsLine(st) {
  return `${MODES[st.mode].name}${st.mode === 'fives' && st.spinnerRule === 'all' ? ' (every double spins)' : ''} to ${st.target} · ${st.players} players`;
}

function showHostLobby() {
  const room = online.room;
  const joined = room.seats.filter((s) => s.kind === 'guest').length;
  showOverlay(`<h2>Play Online</h2>
    <p class="room-code-label">Room code</p><div class="room-code">${online.code}</div>
    <p class="st-note">Tell the other players this code. They tap <b>Play Online</b>, then <b>Join a game</b>.</p>
    <p class="online-settings">${settingsLine(room.settings)}</p>
    <div class="seat-list">${seatRows(room.seats, 0)}</div>
    <p class="st-note">${joined ? `${joined} joined.` : 'Waiting for players to join…'} Empty seats are played by the computer players you picked.</p>
    ${linkName() ? `<p class="st-note link-name">${linkName()}</p>` : ''}
    <p class="join-msg" id="olHostMsg">${online.room.ready ? '' : 'Opening the room…'}</p>
    <div class="buttons"><button class="btn primary" id="olStart" ${joined ? '' : 'disabled'}>Start game</button><button class="btn" id="olCancel">Cancel</button></div>`);
  $('olStart').onclick = () => { if (online && online.room.seats.some((s) => s.kind === 'guest')) startGame(); };
  $('olCancel').onclick = () => { leaveOnline(); hideOverlay(); };
}

// ---------- Guest side ----------
function showOnline() {
  // Other players see this name, so "You" (the default) won't do online
  const named = (setup.name || '').trim() && setup.name.trim().toLowerCase() !== 'you';
  showOverlay(`<h2>Play Online</h2>
    <p>Play with family on other phones or computers.</p>
    <div class="field"><label for="olName">Your name</label>
      <input id="olName" maxlength="16" autocomplete="off" value="${named ? esc(setup.name.trim()) : ''}" placeholder="What should the others call you?"></div>
    <p class="join-msg" id="olNameMsg"></p>
    <p class="st-note">Hosting uses the game, players and target from the main screen, and your photo.</p>
    <div class="buttons"><button class="btn primary" id="olHost">Host a game</button></div>
    <div class="buttons"><button class="btn" id="olJoin">Join a game</button><button class="btn" id="olBack">Back</button></div>`);
  const nameOk = () => {
    const n = $('olName').value.trim();
    if (!n || n.toLowerCase() === 'you') { $('olNameMsg').textContent = 'Enter your name so the other players know who you are.'; $('olName').focus(); return false; }
    setup.name = n;
    $('inpName').value = n;
    saveSetup(setup);
    renderMyPhoto();
    return true;
  };
  if (!named) setTimeout(() => $('olName') && $('olName').focus(), 50);
  $('olHost').onclick = () => { if (nameOk()) hostOnline(); };
  $('olJoin').onclick = () => { if (nameOk()) showJoin(); };
  $('olBack').onclick = hideOverlay;
}

function showJoin(msg = '', code = '') {
  showOverlay(`<h2>Join a game</h2>
    <div class="field"><label for="olCode">Room code</label>
      <input id="olCode" class="code-input" maxlength="4" autocomplete="off" autocapitalize="characters" spellcheck="false" value="${esc(code)}" placeholder="ABCD"></div>
    <p class="st-note">You'll play as <b>${esc(setup.name || 'You')}</b> (change your name on the main screen).</p>
    <p class="join-msg" id="olMsg">${msg}</p>
    <div class="buttons"><button class="btn primary" id="olGo">Join</button><button class="btn" id="olBack">Back</button></div>`);
  const inp = $('olCode');
  inp.oninput = () => { inp.value = cleanCode(inp.value); };
  inp.onkeydown = (e) => { if (e.key === 'Enter') $('olGo').click(); };
  setTimeout(() => inp.focus(), 50);
  $('olBack').onclick = () => { leaveOnline(); showOnline(); };
  $('olGo').onclick = () => {
    const c = cleanCode(inp.value);
    if (c.length !== 4) { $('olMsg').textContent = 'Room codes are 4 letters.'; return inp.focus(); }
    joinOnline(c);
  };
}

function joinOnline(code) {
  leaveOnline();
  saveSetup(setup);
  $('olMsg').textContent = `Looking for room ${code}…`;
  $('olGo').disabled = true;
  online = { role: 'guest', code, photos: [], pending: null, turnKey: null };
  online.room = new GuestRoom(code, setup.name || 'Guest', loadMe().photo || null, {
    onLobby: (info) => {
      online.photos = info.seats.map((s) => s.photo || null);
      online.hostName = info.seats[0].name;
      if (!game) showGuestLobby(info);
    },
    onView: guestView,
    onFull: () => { leaveOnline(); showJoin('That game is full or has already started.', code); },
    onError: (e) => { leaveOnline(); showJoin(`${esc(e.message)} Check your internet connection and try again.`, code); },
    onNoHost: () => { leaveOnline(); showJoin(`No game found with code <b>${code}</b>. Check the code, and that the host still has the room open.`, code); },
    onEnd: () => {
      if (game && game.s.gameOver) { leaveOnline(); return; } // the result stays on screen
      guestGameEnded(`${online.hostName || 'The host'} closed the game.`);
    },
    onReplaced: () => guestGameEnded('You were away too long, so a computer player took your seat.'),
    onHostPresence: (connected) => guestHostPresence(connected),
  });
}

// ---------- Connections coming and going ----------

/** Host: a guest's device dropped or came back. */
function hostPresence(seat, connected) {
  if (!game || !online || online.role !== 'host') return;
  const p = game.s.players[seat];
  if (!isRemote(p)) return; // a computer already took the seat
  if (connected) {
    if (!online.offline.has(seat)) return;
    online.offline.delete(seat);
    clearTimeout(online.offlineTimers[seat]);
    if ($('olReplace') && Number($('olReplace').dataset.seat) === seat) hideOverlay();
    toast(`${p.name} is back`, seat);
    publish(seat); // catch them up on anything they missed
  } else {
    if (online.offline.has(seat)) return;
    online.offline.set(seat, Date.now());
    toast(`${p.name} lost connection`, seat);
    offerReplaceLater(seat, 20000);
  }
  render();
}

function offerReplaceLater(seat, ms) {
  clearTimeout(online.offlineTimers[seat]);
  online.offlineTimers[seat] = setTimeout(() => offerReplace(seat), ms);
}

/** Host: ask whether to wait for a dropped player or let a computer play for them. */
function offerReplace(seat) {
  if (!game || !online || !online.offline.has(seat) || game.s.gameOver) return;
  if (!$('overlay').classList.contains('hidden')) return offerReplaceLater(seat, 4000); // after the hand summary, menu, etc.
  const p = game.s.players[seat];
  showOverlay(`<h2>${esc(p.name)} lost connection</h2>
    <p>They may be back in a moment, or their phone may have gone to sleep.</p>
    <div class="buttons"><button class="btn primary" id="olReplace" data-seat="${seat}">Computer plays for ${esc(p.name)}</button></div>
    <div class="buttons"><button class="btn" id="olWait">Keep waiting</button></div>`);
  $('olReplace').onclick = () => { hideOverlay(); replaceWithComputer(seat, 'away'); };
  $('olWait').onclick = () => { hideOverlay(); offerReplaceLater(seat, 30000); };
}

/** Host: a computer takes over a seat whose player left or dropped out. */
function replaceWithComputer(seat, why) {
  const p = game.s.players[seat];
  if (!isRemote(p)) return;
  online.offline.delete(seat);
  clearTimeout(online.offlineTimers[seat]);
  if (why === 'away') online.room.replaceSeat(seat); // tell their device, in case it comes back
  p.remote = false; p.human = false; p.level = 'medium';
  toast(`${p.name} ${why === 'left' ? 'left' : 'is away'} — a computer player takes over`, seat);
  publish();
  if (!game.s.handOver && game.s.turn === seat) nextTurn(step, 600);
  render();
}

/** Guest: the host's device dropped or came back. */
function guestHostPresence(connected) {
  if (!online || online.role !== 'guest') return;
  const name = online.hostName || 'the host';
  if (connected) { stopHostLost(); return; }
  if (online.lostTimer || (game && game.s.gameOver)) return;
  let left = 60;
  const box = document.createElement('div');
  box.id = 'hostLost';
  box.innerHTML = `<div class="panel"><h2>Lost connection to ${esc(name)}</h2>
    <p>${game ? 'The game picks up where it left off if they come back.' : 'Waiting for them to come back…'}</p>
    <p class="lost-count" id="lostCount"></p>
    <div class="buttons"><button class="btn" id="lostLeave">Leave game</button></div></div>`;
  document.body.appendChild(box);
  const tick = () => {
    if (left <= 0) return guestGameEnded(`${name} didn't come back, so the game has ended.`);
    $('lostCount').textContent = `Waiting ${left} second${left === 1 ? '' : 's'}…`;
    left--;
  };
  tick();
  online.lostTimer = setInterval(tick, 1000);
  $('lostLeave').onclick = () => guestGameEnded(null);
}

function stopHostLost() {
  if (online) { clearInterval(online.lostTimer); online.lostTimer = null; }
  const b = document.getElementById('hostLost');
  if (b) b.remove();
}

/** Guest: this online game is over for us; back to the main screen, with a note if there is one. */
function guestGameEnded(msg) {
  stopHostLost();
  leaveOnline();
  clearTimeout(turnTimer);
  if (game) { game = null; $('game').classList.add('hidden'); $('setup').classList.remove('hidden'); renderSetup(); }
  if (!msg) return hideOverlay();
  showOverlay(`<h2>Game ended</h2><p>${esc(msg)}</p>
    <div class="buttons"><button class="btn primary" id="olOk">OK</button></div>`);
  $('olOk').onclick = hideOverlay;
}

function showGuestLobby(info) {
  const meIdx = info.seats.findIndex((s) => s.id === online.room.me);
  showOverlay(`<h2>Room ${online.code}</h2>
    <p class="online-settings">${settingsLine(info.settings)}</p>
    <div class="seat-list">${seatRows(info.seats, meIdx)}</div>
    <p class="st-note wait-host">Waiting for ${esc(info.seats[0].name)} to start the game…</p>
    <div class="buttons"><button class="btn" id="olLeave">Leave</button></div>`);
  $('olLeave').onclick = () => { leaveOnline(); hideOverlay(); };
}

/** Guest: a move made here goes to the host. Resolves once the host's next view arrives
 *  (with the tile drawn, for a draw; null if the host refused the move). */
function guestAct(action) {
  busy = true;
  render();
  const before = new Set(game.s.players[mySeat].hand.map(tileId));
  online.room.sendMove(action);
  return new Promise((resolve) => { online.pending = { action, before, resolve }; });
}

/** Guest: the host sent what this seat can now see. */
function guestView(seat, view, evs) {
  if (!online) return;
  view.players.forEach((p, i) => { if (!p.portrait && online.photos[i]) p.portrait = online.photos[i]; });
  if (!game) {
    // The game has started (or we're rejoining it)
    mySeat = seat;
    game = Game.fromView(view);
    tracker = new GameTracker(game, mySeat);
    resetRolls();
    recorded = false; newMedals = []; gloatShown = false; turnDraws = {}; allPlays = [];
    selected = null; lastNodeCount = 0; passed.clear(); resetZoom();
    $('setup').classList.add('hidden');
    $('game').classList.remove('hidden');
    hideOverlay();
  } else {
    if (view.handNo !== game.s.handNo) { selected = null; lastNodeCount = 0; passed.clear(); hideOverlay(); resetZoom(); }
    game.s = view;
  }
  for (const ev of evs) onEvent(ev, game);
  const last = evs[evs.length - 1];
  drawingIdx = last && last.type === 'draw' && last.player !== mySeat ? last.player : null;

  // Finish a move this device was waiting on
  const pend = online.pending;
  if (pend) {
    online.pending = null;
    const mine = game.s.players[mySeat].hand;
    pend.resolve(pend.action.type === 'draw' ? (mine.find((t) => !pend.before.has(tileId(t))) || null) : true);
  }

  // Move the game along only when the turn or hand actually changed
  const key = `${view.handNo}:${view.turn}:${view.handOver}:${view.gameOver}`;
  if (key !== online.turnKey) { online.turnKey = key; step(); }
  else { if (isMe(game.current) && !view.handOver) busy = false; render(); }
}

function leaveOnline() {
  if (!online) return;
  stopHostLost();
  const o = online;
  online = null;
  for (const t of Object.values(o.offlineTimers || {})) clearTimeout(t);
  try { o.room.close(); } catch { /* already closed */ }
  if (o.pending) o.pending.resolve(null);
  mySeat = 0;
}
