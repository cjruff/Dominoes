# Moe's Dominoes — online play

Code: © Corey J Ruff

How Play Online works, how it's set up, how to test it, and what we learned building it
(December 2026). Written so the same approach can be reused for Eyton's Cribbage.

## How it works

- **The host's device runs the real game.** Everyone else is a guest.
- **Moves are plain data** ("actions"): `{ type: 'play', move }`, `{ type: 'draw', index }`, `{ type: 'pass' }`.
  Taps, computer players and other devices all go through the same entry point
  (`Game.apply(action)` in `game.js`, reached through `act()` in `main.js`).
- **Guests send their moves to the host.** The host checks them (wrong seat, not their turn
  or illegal moves are refused) and applies them.
- **After every change, the host sends each guest a "view"**: only what that seat may see:
  their own hand, the table, scores, and just the *size* of the other hands and the boneyard
  (hidden tiles are `[-1, -1]`). `Game.viewFor(seat)` makes it; `Game.fromView(view)` rebuilds
  it on the guest's device. A guest's game never deals or plays for anyone.
- **Seats:** each device knows its own seat (`mySeat`). Players are `human` (a real person) and
  `remote` (a person on another device). On a guest's device every seat but its own is played
  elsewhere, computers included.
- **Turn timers:** only one "what happens next" timer exists (`nextTurn()` in `main.js`).
  Scheduling a new one cancels the old. Guests never run turn timers; their game moves only
  when the host's next view arrives.

## Files

| File | What it does |
|---|---|
| `js/online.js` | The switch (`ONLINE_ENABLED`), room codes, device ids, the links, `HostRoom`, `GuestRoom` |
| `js/main.js` → "Seats" and "Online play" sections | Lobby screens, host publishing views, guest applying views, drop-outs |
| `js/game.js` | `apply()`, `viewFor()`, `fromView()`, the `remote` player flag |
| `tests/actions.mjs` | Moves sent as text give exactly the same game as direct calls |
| `tests/views.mjs` | No view ever shows a tile that seat shouldn't see |
| `tests/browser/` | Two-tab games and disconnect tests in Chrome, with a fake Firebase (see its README) |

## Messages

All messages carry `t` (type) and `from` (the sender's device id); some carry `to`.

| `t` | From → to | Meaning |
|---|---|---|
| `join` | guest → host | name, photo; also used to rejoin after a reload |
| `lobby` | host → all | seats, settings, started |
| `full` | host → guest | game full or already started |
| `view` | host → one guest | `seat`, `view`, `events` (what happened since the last view) |
| `move` | guest → host | `action` |
| `leave` | guest → host | left on purpose (a computer takes the seat) |
| `replaced` | host → guest | you were away too long; a computer has your seat |
| `end` | host → all | the host closed the game |

Pictures travel once in the lobby (`photo`), not in every view.

## Links (how devices reach each other)

- **FirebaseLink** (normal): Firebase Realtime Database, loaded from Google's servers only when
  someone opens Play Online. Each device signs in anonymously.
- **LocalLink**: other tabs of the same browser, no internet. Open with `?online=local`.

The database stores each message as **one JSON string** (`{ uid, d }`), because Firebase silently
drops empty lists, empty objects and nulls, and the game state is full of those.

### Rooms in the database

```
rooms/<CODE>/owner        the host's sign-in id
rooms/<CODE>/created
rooms/<CODE>/msgs/<id>    { uid, d: "<message as JSON>" }   (append-only)
rooms/<CODE>/present/<deviceId> = true                       (while that device is connected)
```

The host deletes the room when the game ends. `present/<deviceId>` is removed by Firebase itself
when a device's connection drops (`onDisconnect`), even if the app was closed without warning, and
is set again when the connection comes back.

## Firebase setup (project `latent-image-development`)

1. A **web app** registered in Project settings (its `firebaseConfig` is in `js/online.js`; these
   values are meant to be public: the rules protect the database).
2. **Realtime Database** (US), created in locked mode. URL:
   `https://latent-image-development-default-rtdb.firebaseio.com`
3. **Authentication → Sign-in method → Anonymous** turned on.
4. **Realtime Database → Rules:**

```json
{
  "rules": {
    "rooms": {
      "$code": {
        ".read": "auth != null",
        ".write": "auth != null && (data.exists() ? data.child('owner').val() === auth.uid : newData.child('owner').val() === auth.uid)",
        "msgs": {
          "$id": {
            ".write": "auth != null && !data.exists() && root.child('rooms').child($code).child('owner').exists()",
            ".validate": "newData.child('uid').val() === auth.uid && newData.child('d').isString() && newData.child('d').val().length < 200000"
          }
        },
        "present": {
          "$device": {
            ".write": "auth != null && root.child('rooms').child($code).child('owner').exists()",
            ".validate": "!newData.exists() || newData.val() === true"
          }
        }
      }
    }
  }
}
```

Usage: Firebase console → Realtime Database → **Usage** (connections, storage, downloads).
The free plan allows 100 simultaneous connections.

**Sharing the project with another game (e.g. Cribbage):** give it its own top-level area
(e.g. `cribbage/rooms/...`) and copy the `rooms` block in the rules under that name, so room codes
can't collide between games.

## Who can do what (known limits)

- Anyone in a room can read all of that room's messages, so a determined player with browser
  developer tools could see another player's view. Fine for family games.
- The game lives on the host's device. If the host's app closes for good, the game ends (guests
  are told). Keeping it alive would mean storing the game in Firebase: a much bigger change.
- A guest who reloads can rejoin with the same code (same browser tab). Closing the app on a
  phone gives a new device id, so they can't take their seat back once a computer has it.

## Drop-outs

| What happens | What people see |
|---|---|
| Host closes the app/tab | Guests: "Corey closed the game." (sent as the page closes) |
| Host's connection drops | Guests: "Lost connection to Corey", 60-second countdown, **Leave game**. Back in time: play carries on. |
| Guest leaves (Menu → Quit) | Host: "Lori left — a computer player takes over" |
| Guest's connection drops | Host: Lori shows **Offline**; after 20 s: **Computer plays for Lori** / **Keep waiting**. If she returns after a computer took over: "You were away too long…" |
| Guest drops in the lobby | Their seat opens up again |

Firebase can take up to about a minute to notice a phone that lost signal; closing a tab is noticed
right away.

## Turning it on and off

- `ONLINE_ENABLED` in `js/online.js`: `true` = Play Online for everyone; `false` = the button says
  "coming soon".
- While `false`, testers unlock it per device by opening the page once with `?online=1`, or by
  tapping the credit line on the main screen 5 times (needed for iPhone home-screen apps, which
  always open the plain address and keep their own storage). 5 more taps turn it off again.

## Testing

```
node tests/actions.mjs        # moves as text == direct calls (360 games)
node tests/views.mjs          # privacy: no hidden tile in any view (~39,000 views)
node tests/sim.mjs 8          # existing engine/AI simulation (slow at higher counts)
```

Browser tests (two tabs playing each other, people dropping out): see `tests/browser/README.md`.

By hand on one PC: Live Server, then the game in two different browsers (e.g. Edge hosts, Chrome
joins) with `?online=1`. **Ctrl+F5** both tabs after changes. On the guest's screen the host's card
should say **Online**. If it says a computer level, that tab is running old code.

## Lessons learned

- **Make moves data first.** Routing every move through one `act()`/`apply()` made the rest possible.
  Prove it with a test that sends every move through `JSON.stringify` and back.
- **Hidden information belongs to the host.** Send each seat a view, never the whole state, and test
  the views for leaks (`tests/views.mjs`). A naive "search the text for tile pairs" test gives false
  alarms (scores and known-void suits look like tile pairs); check the actual tile fields.
- **One turn timer, ever.** The live game had a bug where playing within 0.7 s of a new hand started
  two turn cycles, and a computer could then play from your hand. Fixed with the single `nextTurn()`
  slot, and tiles stay locked until the hand actually begins.
- **"Not me" ≠ "someone else's turn".** A guest's device first treated *every* seat as played
  elsewhere, including its own, so the boneyard never opened by itself and forced leads weren't
  pre-selected. Check `!isMe(p) && …`.
- **Async moves on guests.** A guest's draw is answered by the host's next view, so the boneyard
  `pick()` awaits `act()`, and the guest works out the drawn tile from its hand before/after.
- **Firebase drops empty values.** Send each message as one JSON string.
- **Names matter online.** The default name "You" showed up as "You closed the game" on the other
  device. Play Online now requires a real name.
- **iPhone home-screen apps** open the manifest's start address (no `?online=1`) and keep storage
  separate from Safari: hence the 5-tap unlock, and backups must be made from inside the app.
- **Two copies of the game** (Live Server vs. the live site) are easy to mix up. The Online/level
  label on the host's card is a quick way to tell which code a tab is running.

## Branch routine

- Work on `multiplayer`; the live site publishes `main`.
- Before merging: `git status` must say **working tree clean** (commit first), or the merge stops with
  "Merge with strategy ort failed".
- To publish:

```
git checkout main
git merge multiplayer
git push
git checkout multiplayer
```

- If a merge opens an editor screen asking for a message, type `:wq` and Enter. To use VS Code for
  that instead: `git config --global core.editor "code --wait"`.

## For Eyton's Cribbage

`online.js` should carry over almost unchanged (change the database area, e.g. `cribbage/rooms`,
the BroadcastChannel name, and the storage keys). Plan the same steps: moves as data → seats →
views (`viewFor`: own hand, crib face down, others' counts) → lobby → drop-outs.
Cribbage-specific: the **crib discard** is the one moment when players act at the same time, so the
host should collect each player's discard and continue once all are in; pegging and counting are
turn by turn; the cut card and the crib are revealed to everyone at the right moments.
