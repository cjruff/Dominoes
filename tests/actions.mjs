// Action check: every move can travel as plain text (JSON) and gives exactly the
// same game as calling the engine directly. Online play depends on this.
// Run from the project folder:  node tests/actions.mjs  [gamesPerConfig]
// Code: © Corey J Ruff

import { Game } from '../js/game.js';
import { chooseMove } from '../js/ai.js';
import { makeRng } from '../js/tiles.js';

const N = Number(process.argv[2] || 30);
let failures = 0;
const fail = (msg) => { failures++; if (failures < 20) console.error('FAIL:', msg); };

// Plays a whole game. `viaActions` sends each move through JSON text and apply().
function playGame(cfg, seed, viaActions) {
  const g = new Game({ ...cfg, seed, dealSeed: seed * 31 }, makeRng(seed));
  const wire = (a) => JSON.parse(JSON.stringify(a)); // what another device would receive
  let actions = 0;
  while (!g.s.gameOver && g.s.handNo < 60) {
    g.startHand();
    let guard = 500;
    while (!g.s.handOver && guard-- > 0) {
      const moves = g.legalMovesFor();
      if (moves.length) {
        const m = chooseMove(g, g.current.level);
        if (viaActions) g.apply(wire({ type: 'play', move: m })); else g.play(m);
      } else if (g.canDraw()) {
        // Pick a specific face-down tile, like a person tapping the boneyard
        const index = g.rng.int(g.s.boneyard.length);
        if (viaActions) g.apply(wire({ type: 'draw', index })); else g.draw(index);
      } else if (viaActions) g.apply(wire({ type: 'pass' })); else g.pass();
      actions++;
    }
    if (guard <= 0) fail(`hand did not finish seed ${seed}`);
  }
  return { state: JSON.stringify(g.s), actions };
}

let games = 0, total = 0;
for (const mode of ['fives', 'block', 'draw']) {
  for (const spinnerRule of mode === 'fives' ? ['first', 'all'] : [null]) {
    for (const n of [2, 3, 4]) {
      for (let i = 0; i < N; i++) {
        const players = Array.from({ length: n }, (_, k) => ({ name: `P${k}`, level: ['beginner', 'medium', 'hard'][k % 3] }));
        const cfg = { mode, spinnerRule, players };
        const a = playGame(cfg, 100 + i, false), b = playGame(cfg, 100 + i, true);
        if (a.state !== b.state) fail(`${mode}/${spinnerRule}/${n}p seed ${100 + i}: actions gave a different game`);
        games++; total += b.actions;
      }
    }
  }
}

// Bad actions are refused and leave the game untouched
{
  const g = new Game({ mode: 'fives', players: [{ name: 'a' }, { name: 'b' }], seed: 1 }, makeRng(1));
  g.startHand();
  const before = JSON.stringify(g.s);
  const tries = [
    null, {}, { type: 'cheat' },
    { type: 'play', move: { tile: [9, 9], nodeId: null, slot: null } },             // tile not in hand
    { type: 'pass' },                                                                 // can play, so can't pass
    { type: 'draw' },                                                                 // can play, so can't draw
  ];
  for (const t of tries) {
    let threw = false;
    try { g.apply(t); } catch { threw = true; }
    if (!threw) fail(`accepted bad action ${JSON.stringify(t)}`);
  }
  if (JSON.stringify(g.s) !== before) fail('a refused action changed the game');
}

console.log(`${games} games, ${total} moves sent as actions`);
console.log(`${failures ? failures + ' FAILURES' : 'All action checks passed'}`);
process.exit(failures ? 1 : 0);
