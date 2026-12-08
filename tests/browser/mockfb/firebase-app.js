export function initializeApp(cfg) { if (!cfg.databaseURL) throw new Error('no databaseURL'); return { cfg }; }
