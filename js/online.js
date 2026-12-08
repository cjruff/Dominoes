// Moe's Dominoes — online play: rooms, seats and the link between devices
// Code: © Corey J Ruff
//
// How it works
//   • The HOST's device runs the real game. Everyone else is a GUEST.
//   • Guests send their moves to the host as plain actions ({ type: 'play' | 'draw' | 'pass' }).
//   • After every change the host sends each guest a VIEW: only what that seat may see
//     (their own hand, the table, and the size of everyone else's hand).
//   • Messages travel over a "link". The link is the only part that knows how devices
//     reach each other, so it can be swapped without touching the game:
//       - FirebaseLink : real phones and computers, through Firebase Realtime Database
//       - LocalLink    : other tabs in this browser, no internet needed (?online=local)

// ---------- The switch ----------
// false: the Play Online button shows "Coming soon" and only works with ?online=1 in the address.
// true : Play Online is open to everyone.
export const ONLINE_ENABLED = false;

// Testers unlock it on a device by opening the page once with ?online=1, or by tapping
// the credit line on the main screen 5 times (needed for home-screen apps, which
// always open the plain address and keep their own storage).
const UNLOCK_KEY = 'moesDominoes.onlineUnlocked';

export function onlineUnlocked() {
  if (ONLINE_ENABLED) return true;
  try {
    if (new URLSearchParams(location.search).has('online')) { localStorage.setItem(UNLOCK_KEY, '1'); return true; }
    return localStorage.getItem(UNLOCK_KEY) === '1';
  } catch { return false; }
}

/** Turn the tester unlock on or off for this device. Returns the new state. */
export function toggleOnlineUnlock() {
  try {
    const on = localStorage.getItem(UNLOCK_KEY) !== '1';
    if (on) localStorage.setItem(UNLOCK_KEY, '1'); else localStorage.removeItem(UNLOCK_KEY);
    return on;
  } catch { return false; }
}

// ---------- Room codes and device ids ----------
const CODE_LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZ'; // no I or O (look like 1 and 0)

export function newRoomCode() {
  const r = crypto.getRandomValues(new Uint32Array(4));
  return Array.from(r, (n) => CODE_LETTERS[n % CODE_LETTERS.length]).join('');
}

export const cleanCode = (s) => String(s || '').toUpperCase().replace(/[^A-Z]/g, '').slice(0, 4);

/** This browser tab's id. Kept for the tab's life, so reloading lets a guest rejoin their seat. */
export function deviceId() {
  const KEY = 'moesDominoes.deviceId';
  try {
    let id = sessionStorage.getItem(KEY);
    if (!id) { id = Array.from(crypto.getRandomValues(new Uint32Array(2)), (n) => n.toString(36)).join(''); sessionStorage.setItem(KEY, id); }
    return id;
  } catch { return 'd' + Math.random().toString(36).slice(2); }
}

// ---------- Links ----------
// Every link: opened (a promise), send(msg), onMessage(fn), close()

/** Other tabs in this browser. Every message reaches every tab in the room. */
class LocalLink {
  constructor(code) {
    this.ch = new BroadcastChannel(`moes-dominoes-room-${code}`);
    this.handlers = [];
    this.ch.onmessage = (e) => { for (const h of this.handlers) h(e.data); };
    this.opened = Promise.resolve();
  }
  send(msg) { this.ch.postMessage(msg); }
  onMessage(fn) { this.handlers.push(fn); }
  watch() { /* tabs on one computer: no connection tracking */ }
  close() { this.handlers = []; this.ch.close(); }
}

// Firebase project (these values are meant to be public; the database rules protect it)
const FIREBASE_VERSION = '13.2.0';
const FIREBASE_CONFIG = {
  apiKey: 'AIzaSyB9mNOoQQLae2XOxBwjED1EpME0bc9gDB0',
  authDomain: 'latent-image-development.firebaseapp.com',
  databaseURL: 'https://latent-image-development-default-rtdb.firebaseio.com',
  projectId: 'latent-image-development',
  storageBucket: 'latent-image-development.firebasestorage.app',
  messagingSenderId: '648807919080',
  appId: '1:648807919080:web:dd5cc77d52e1031c87885d',
};

/** Loads Firebase the first time online play is used, and signs this device in
 *  anonymously (no account; just an id the database rules can check). */
let firebase = null;
function loadFirebase() {
  if (!firebase) {
    firebase = (async () => {
      const base = `https://www.gstatic.com/firebasejs/${FIREBASE_VERSION}/`;
      const [appM, authM, db] = await Promise.all([
        import(base + 'firebase-app.js'), import(base + 'firebase-auth.js'), import(base + 'firebase-database.js')]);
      const app = appM.initializeApp(FIREBASE_CONFIG);
      const cred = await authM.signInAnonymously(authM.getAuth(app));
      return { ...db, db: db.getDatabase(app), uid: cred.user.uid };
    })();
    firebase.catch(() => { firebase = null; }); // let a later try start fresh
  }
  return firebase;
}

export class OnlineError extends Error {
  constructor(kind, msg) { super(msg); this.kind = kind; }
}

/**
 * Real devices. A room is rooms/<CODE> in the database: { owner, created, msgs }.
 * Each message is stored as one JSON string, because the database drops empty
 * lists and blank values, which the game state is full of.
 */
class FirebaseLink {
  constructor(code, create) {
    this.handlers = [];
    this.queue = [];
    this.watchers = [];
    this.stops = [];
    this.ready = false;
    this.opened = this.open(code, create);
    this.opened.catch(() => {});
  }

  async open(code, create) {
    let fb;
    try { fb = await loadFirebase(); }
    catch (e) { throw new OnlineError('connect', `Couldn't connect to the game server (${e.code || e.message}).`); }
    this.fb = fb;
    this.room = fb.ref(fb.db, `rooms/${code}`);
    if (create) {
      try { await fb.set(this.room, { owner: fb.uid, created: fb.serverTimestamp() }); }
      catch (e) { throw new OnlineError('create', `Couldn't open a room (${e.code || e.message}).`); }
    } else {
      let owner;
      try { owner = await fb.get(fb.child(this.room, 'owner')); }
      catch (e) { throw new OnlineError('connect', `Couldn't reach the game server (${e.code || e.message}).`); }
      if (!owner.exists()) throw new OnlineError('noRoom', 'No such room');
    }
    if (this.closed) return;
    // Presence: rooms/<CODE>/present/<deviceId> exists while this device is connected.
    // Firebase removes it by itself if the connection drops, even if the app was
    // closed without warning. Re-armed every time the connection comes back.
    this.present = fb.child(this.room, `present/${deviceId()}`);
    this.stops.push(fb.onValue(fb.ref(fb.db, '.info/connected'), (snap) => {
      if (snap.val() !== true || this.closed) return;
      fb.onDisconnect(this.present).remove()
        .then(() => fb.set(this.present, true))
        .catch((e) => console.warn('Presence failed', e.code || e.message));
    }));
    this.msgs = fb.child(this.room, 'msgs');
    const from = fb.push(this.msgs).key; // only messages sent from now on
    this.stop = fb.onChildAdded(fb.query(this.msgs, fb.orderByKey(), fb.startAt(from)), (snap) => {
      let m;
      try { m = JSON.parse(snap.val().d); } catch { return; }
      for (const h of this.handlers) h(m);
    });
    this.stops.push(this.stop);
    this.ready = true;
    for (const m of this.queue.splice(0)) this.send(m);
    for (const w of this.watchers.splice(0)) this.watch(w.id, w.cb);
  }

  /** Call cb(true/false) when another device connects or drops. Only reports a drop
   *  after that device has been seen connected, so a slow start isn't a drop. */
  watch(id, cb) {
    if (!this.ready) { this.watchers.push({ id, cb }); return; }
    let seen = false;
    this.stops.push(this.fb.onValue(this.fb.child(this.room, `present/${id}`), (snap) => {
      if (this.closed) return;
      if (snap.exists()) { seen = true; cb(true); } else if (seen) cb(false);
    }));
  }

  send(msg) {
    if (this.closed) return;
    if (!this.ready) { this.queue.push(msg); return; }
    this.fb.push(this.msgs, { uid: this.fb.uid, d: JSON.stringify(msg) }).catch((e) => console.warn('Send failed', e.code || e.message));
  }
  onMessage(fn) { this.handlers.push(fn); }

  /** removeRoom: the host deletes the room after telling everyone it ended. */
  close(removeRoom = false) {
    const { fb, room } = this;
    setTimeout(() => {
      this.closed = true;
      this.handlers = [];
      for (const stop of this.stops) { try { stop(); } catch { /* already stopped */ } }
      if (fb && this.present) fb.remove(this.present).catch(() => {});
      if (removeRoom && fb && room) fb.remove(room).catch(() => {});
    }, removeRoom ? 1500 : 300); // give the last message time to go out
  }
}

const useLocal = () => { try { return new URLSearchParams(location.search).get('online') === 'local'; } catch { return false; } };
export const linkName = () => (useLocal() ? 'Test link: other tabs on this computer' : '');
export function openLink(code, create = false) { return useLocal() ? new LocalLink(code) : new FirebaseLink(code, create); }

// ---------- Host ----------
/**
 * seats: [{ kind: 'me' | 'open' | 'cpu' | 'guest', name, photo, level, id }]
 *   seat 0 is always the host. 'open' seats become computer players at the start
 *   unless someone joins.
 * events: onLobby(seats)  onMove(seat, action)  onRejoin(seat)  onLeave(seat)  onPresence(seat, connected)
 */
export class HostRoom {
  constructor(code, seats, settings, events) {
    this.code = code;
    this.seats = seats;
    this.settings = settings;
    this.events = events;
    this.started = false;
    this.me = deviceId();
    this.link = openLink(code, true);
    this.link.onMessage((m) => this.handle(m));
    this.link.opened.then(() => this.events.onReady && this.events.onReady(), (e) => this.events.onError(e));
    this.watched = new Set();
    // Closing the app or tab: tell everyone right away, instead of leaving them waiting
    this.onHide = () => { if (!this.closedAt) this.link.send({ t: 'end', from: this.me }); };
    addEventListener('pagehide', this.onHide);
  }

  /** Follow a guest's connection (once per device). */
  watchGuest(id) {
    if (this.watched.has(id)) return;
    this.watched.add(id);
    this.link.watch(id, (connected) => {
      const seat = this.seatOf(id);
      if (seat < 0) return;
      if (!connected && !this.started) { // dropped out of the lobby: free the seat
        this.seats[seat] = this.seats[seat].was || { kind: 'open' };
        this.sendLobby(); this.events.onLobby(this.seats);
        this.watched.delete(id);
        return;
      }
      if (this.started) this.events.onPresence(seat, connected);
    });
  }

  seatOf(id) { return this.seats.findIndex((s) => s.kind === 'guest' && s.id === id); }

  handle(m) {
    if (!m || m.from === this.me) return;
    if (m.t === 'join') {
      let seat = this.seatOf(m.from);
      if (seat < 0) {
        if (this.started) return this.link.send({ t: 'full', to: m.from, from: this.me });
        seat = this.seats.findIndex((s) => s.kind === 'open');
        if (seat < 0) return this.link.send({ t: 'full', to: m.from, from: this.me });
        this.seats[seat] = { kind: 'guest', id: m.from, name: String(m.name || 'Guest').slice(0, 16), photo: m.photo || null, was: this.seats[seat] };
      }
      this.watchGuest(m.from);
      this.sendLobby();
      this.events.onLobby(this.seats);
      if (this.started) this.events.onRejoin(seat);
    } else if (m.t === 'leave') {
      const seat = this.seatOf(m.from);
      if (seat < 0) return;
      if (!this.started) { this.seats[seat] = this.seats[seat].was || { kind: 'open' }; this.sendLobby(); this.events.onLobby(this.seats); }
      else { this.seats[seat] = { ...this.seats[seat], kind: 'left' }; this.events.onLeave(seat); } // a computer takes over
    } else if (m.t === 'move') {
      const seat = this.seatOf(m.from); // a device can only ever move for its own seat
      if (seat >= 0) this.events.onMove(seat, m.action);
    }
  }

  lobbyInfo() {
    return {
      seats: this.seats.map((s) => ({ kind: s.kind, name: s.name || '', photo: s.photo || null, level: s.level || null, id: s.kind === 'guest' ? s.id : null })),
      settings: this.settings,
      started: this.started,
    };
  }
  sendLobby() { this.link.send({ t: 'lobby', from: this.me, ...this.lobbyInfo() }); }

  start() { this.started = true; this.sendLobby(); }

  /** Send one guest what their seat may see, plus what happened since the last view. */
  sendView(seat, view, evs) {
    const s = this.seats[seat];
    if (s && s.kind === 'guest') this.link.send({ t: 'view', to: s.id, from: this.me, seat, view, events: evs });
  }
  /** A computer took over a dropped player's seat: tell their device, if it comes back. */
  replaceSeat(seat) {
    const s = this.seats[seat];
    if (!s || s.kind !== 'guest') return;
    this.link.send({ t: 'replaced', to: s.id, from: this.me });
    this.seats[seat] = { ...s, kind: 'left' };
  }
  guestSeats() { return this.seats.map((s, i) => (s.kind === 'guest' ? i : -1)).filter((i) => i >= 0); }

  close() {
    this.closedAt = Date.now();
    removeEventListener('pagehide', this.onHide);
    try { this.link.send({ t: 'end', from: this.me }); } catch { /* closed */ }
    this.link.close(true);
  }
}

// ---------- Guest ----------
/** events: onLobby(info)  onView(seat, view, events)  onEnd()  onFull()  onNoHost()  onError(err)  onHostPresence(connected)  onReplaced() */
export class GuestRoom {
  constructor(code, name, photo, events) {
    this.code = code;
    this.events = events;
    this.me = deviceId();
    this.hostId = null;
    this.link = openLink(code);
    this.link.onMessage((m) => this.handle(m));
    this.link.send({ t: 'join', from: this.me, name, photo });
    this.link.opened.then(() => {
      // Nobody answered: wrong code, or the host closed their game
      this.noHost = setTimeout(() => { if (!this.hostId) this.events.onNoHost(); }, 5000);
    }, (e) => (e.kind === 'noRoom' ? this.events.onNoHost() : this.events.onError(e)));
  }

  handle(m) {
    if (!m || m.from === this.me) return;
    if (m.to && m.to !== this.me) return;
    if (this.hostId && m.from !== this.hostId) return; // only listen to our host
    if (m.t === 'lobby') {
      if (!this.hostId) {
        if (!m.seats.some((s) => s.id === this.me)) return;
        this.hostId = m.from; clearTimeout(this.noHost);
        this.link.watch(this.hostId, (connected) => this.events.onHostPresence && this.events.onHostPresence(connected));
      }
      this.events.onLobby(m);
    } else if (m.t === 'view') {
      this.hostId = this.hostId || m.from;
      this.events.onView(m.seat, m.view, m.events || []);
    } else if (m.t === 'full') { clearTimeout(this.noHost); this.events.onFull(); }
    else if (m.t === 'end') this.events.onEnd();
    else if (m.t === 'replaced') this.events.onReplaced();
  }

  sendMove(action) { this.link.send({ t: 'move', from: this.me, to: this.hostId, action }); }
  close() { try { this.link.send({ t: 'leave', from: this.me, to: this.hostId }); } catch { /* closed */ } clearTimeout(this.noHost); this.link.close(); }
}
