// View check: what's sent to each player's device never reveals a tile they
// shouldn't see, yet still lets that device show the table and check its own moves.
// Run from the project folder:  node tests/views.mjs  [gamesPerConfig]
// Code: © Corey J Ruff

import { Game } from '../js/game.js';
import { chooseMove } from '../js/ai.js';
import { makeRng, tileId } from '../js/tiles.js';

const N = Number(process.argv[2] || 20);
let failures = 0, views = 0;
const fail = (msg) => { failures++; if (failures < 20) console.error('FAIL:', msg); };
const ids = (tiles) => tiles.map(tileId).sort().join(',');

function check(g, seat, label) {
  const v = g.viewFor(seat);
  const s = g.s;
  views++;
  // Other hands and the boneyard: right sizes, every tile face-down
  for (const p of v.players) {
    if (p.hand.length !== s.players[p.idx].hand.length) fail(`${label}: hand size differs for seat ${p.idx}`);
    if (p.idx === seat) { if (ids(p.hand) !== ids(s.players[seat].hand)) fail(`${label}: own hand wrong`); }
    else if (p.hand.some((t) => t[0] !== -1 || t[1] !== -1)) fail(`${label}: seat ${seat} can see seat ${p.idx}'s tiles`);
  }
  if (v.boneyard.length !== s.boneyard.length) fail(`${label}: boneyard size differs`);
  if (v.boneyard.some((t) => t[0] !== -1)) fail(`${label}: boneyard visible`);
  // Every other place a tile can appear must hold only public tiles: the board,
  // tiles already played, the required lead tile, and hands revealed when a hand ended.
  if (!s.handOver) {
    const pub = new Set(s.board.nodes.map((n) => tileId(n.tile)));
    if (s.mustLead) pub.add(tileId(s.mustLead));
    for (const e of v.handLog) {
      if (e.type === 'play' && !pub.has(tileId(e.tile))) fail(`${label}: log shows an unplayed tile`);
      if (e.type === 'handEnd') fail(`${label}: hand-end hands visible mid-hand`);
    }
    if (v.handResult && v.handResult.handNo === s.handNo) fail(`${label}: this hand's result visible mid-hand`);
    const sorted = (t) => [Math.min(...t), Math.max(...t)];
    const seen = JSON.stringify([v.players.map((p) => p.hand), v.boneyard, v.board.nodes.map((n) => sorted(n.tile)), v.mustLead]);
    const allowed = JSON.stringify([v.players.map((p) => p.idx === seat ? s.players[seat].hand : p.hand), v.boneyard,
      s.board.nodes.map((n) => sorted(n.tile)), s.mustLead]);
    if (seen !== allowed) fail(`${label}: tile fields differ from what seat ${seat} may see`);
  }
  // The other device can show the table and check its own moves exactly like the host
  const remote = Game.fromView(JSON.parse(JSON.stringify(v)));
  if (s.turn === seat && !s.handOver) {
    const key = (ms) => ms.map((m) => `${tileId(m.tile)}@${m.nodeId}:${m.slot}`).sort().join('|');
    if (key(remote.legalMovesFor()) !== key(g.legalMovesFor())) fail(`${label}: legal moves differ on the remote device`);
    if (remote.canDraw() !== g.canDraw()) fail(`${label}: canDraw differs on the remote device`);
    if (remote.mustPass() !== g.mustPass()) fail(`${label}: mustPass differs on the remote device`);
  }
}

let games = 0;
for (const mode of ['fives', 'block', 'draw']) {
  for (const spinnerRule of mode === 'fives' ? ['first', 'all'] : [null]) {
    for (const n of [2, 3, 4]) {
      for (let i = 0; i < N; i++) {
        const players = Array.from({ length: n }, (_, k) => ({ name: `P${k}`, level: ['beginner', 'medium', 'hard'][k % 3] }));
        const g = new Game({ mode, spinnerRule, players, seed: 300 + i }, makeRng(300 + i));
        while (!g.s.gameOver && g.s.handNo < 60) {
          g.startHand();
          for (let seat = 0; seat < n; seat++) check(g, seat, `${mode}/${n}p seed ${300 + i} hand ${g.s.handNo} start`);
          while (!g.s.handOver) {
            if (g.legalMovesFor().length) g.play(chooseMove(g)); else if (g.canDraw()) g.draw(); else g.pass();
            check(g, g.s.turn, `${mode}/${n}p seed ${300 + i} hand ${g.s.handNo}`);
          }
        }
        games++;
      }
    }
  }
}
console.log(`${games} games, ${views} views checked`);
console.log(failures ? `${failures} FAILURES` : 'All view checks passed');
process.exit(failures ? 1 : 0);
