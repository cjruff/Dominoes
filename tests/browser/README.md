# Browser tests for online play

These play real games in Chrome: two tabs (Corey hosts, Lori joins) tapping tiles like people.
They use a **fake Firebase** (`mockfb/`) that behaves like the real one, so they need no internet
and never touch the real database. Code: © Corey J Ruff

## One-time setup

From the project folder:

```
npm install --no-save playwright
```

The tests use the Chrome already installed on your PC. (To use another browser: set `CHROME`
to its path.)

## Running

```
node tests/browser/game.mjs                 # Draw, 2 players, 3 hands, over the fake Firebase
node tests/browser/game.mjs fives 3 3       # Fives, 3 players (one computer), 3 hands
LINK=local node tests/browser/game.mjs      # tabs linked directly instead of Firebase (PowerShell: $env:LINK="local"; node ...)
node tests/browser/drops.mjs                # all six drop-out scenarios (about 3 minutes)
node tests/browser/drops.mjs hostClose      # just one
```

Each prints PASS/FAIL lines. A check with a time limit can occasionally fail on a busy PC; run it again
before worrying.

## The fake Firebase (`mockfb/`)

Stands in for `firebase-app.js`, `firebase-auth.js` and `firebase-database.js` from Google's servers
(the tests swap them in). Shared between tabs with `localStorage` + `BroadcastChannel`. Like the
real one it drops empty values, refuses taking over someone else's room, runs `onDisconnect`
actions when a tab closes or "loses connection", and catches a tab up on missed messages when it
reconnects. Test hooks: `window.__mockDrop()` and `window.__mockRestore()`.

Two things it does that Chrome needs: messages are written a moment later (writing to storage inside
another tab's message event can freeze Chrome), except while a page is closing, when they go out at
once (as the real Firebase does).
