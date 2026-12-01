// Simple realtime chat server. No dependencies: Node 18+ only.
// Realtime = Server-Sent Events (GET /events); sending = POST /api/*.
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = process.env.PORT || 3000;
const DATA_FILE = path.join(process.env.DATA_DIR || __dirname, 'data.json');
const MAX_MESSAGES = 500;
const TYPING_TTL = 4000;

// Room password: set ROOM_PASSWORD in the host's environment (never put it in the code).
// Optional ADMIN_PASSWORD lets someone clear the whole chat.
const PASSWORD = process.env.ROOM_PASSWORD || '';
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || '';
if (!PASSWORD) console.warn('WARNING: ROOM_PASSWORD is not set, the room is open to anyone with the link.');
const sha = (x) => crypto.createHash('sha256').update(String(x == null ? '' : x)).digest();
const matches = (input, secret) => crypto.timingSafeEqual(sha(input), sha(secret));

// A login gives a random session token that the page keeps only in memory,
// so reloading the page asks for the password again.
const sessions = new Map(); // token -> expiry
const SESSION_MS = 12 * 3600 * 1000;
function tokenOf(req) {
  if (req.headers['x-token']) return String(req.headers['x-token']);
  const m = /[?&]t=([a-f0-9]+)/.exec(req.url);
  return m ? m[1] : '';
}
const authed = (req) => {
  if (!PASSWORD) return true;
  const exp = sessions.get(tokenOf(req));
  return !!exp && exp > Date.now();
};

// Limit wrong guesses: 10 per 10 minutes per IP.
const attempts = new Map();
const ipOf = (req) => String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();
const recent = (k) => (attempts.get(k) || []).filter((t) => Date.now() - t < 600000);

let messages = [];
let users = {}; // id -> nickname

// Storage: Supabase (Postgres over REST) when SUPABASE_URL + SUPABASE_SECRET_KEY are set,
// otherwise a local JSON file (lost on free hosts when the service restarts).
const SB_URL = (process.env.SUPABASE_URL || '').replace(/\/+$/, '');
const SB_KEY = process.env.SUPABASE_SECRET_KEY || '';
const useDb = !!(SB_URL && SB_KEY);

async function sb(pathAndQuery, opts = {}) {
  // The secret key goes in the apikey header only (not Authorization).
  const r = await fetch(SB_URL + '/rest/v1/' + pathAndQuery, {
    ...opts,
    headers: { apikey: SB_KEY, 'Content-Type': 'application/json', 'User-Agent': 'simple-chat/1.0', ...(opts.headers || {}) }
  });
  if (!r.ok) throw new Error('Supabase HTTP ' + r.status);
  const t = await r.text();
  return t ? JSON.parse(t) : null;
}

async function loadState() {
  if (useDb) {
    try {
      const rows = await sb('messages?select=uid,text,ts&order=ts.desc&limit=' + MAX_MESSAGES);
      messages = rows.reverse();
      const us = await sb('users?select=id,name');
      users = {};
      us.forEach((u) => { users[u.id] = u.name; });
      console.log('Loaded ' + messages.length + ' messages from Supabase');
    } catch (e) {
      console.error('Could not load from Supabase:', e.message);
    }
    return;
  }
  try {
    const saved = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
    messages = saved.messages || [];
    users = saved.users || {};
  } catch (e) {}
}

function persistDelete(uid, ts) {
  if (!useDb) return save();
  sb('messages?uid=eq.' + encodeURIComponent(uid) + '&ts=eq.' + Number(ts), { method: 'DELETE', headers: { Prefer: 'return=minimal' } })
    .catch((e) => console.error('Delete message failed:', e.message));
}
function persistClear() {
  if (!useDb) return save();
  sb('messages?ts=gte.0', { method: 'DELETE', headers: { Prefer: 'return=minimal' } })
    .catch((e) => console.error('Clear chat failed:', e.message));
}
function persistMessage(msg) {
  if (!useDb) return save();
  sb('messages', { method: 'POST', headers: { Prefer: 'return=minimal' }, body: JSON.stringify(msg) })
    .catch((e) => console.error('Save message failed:', e.message));
}
function persistNick(id, name) {
  if (!useDb) return save();
  sb('users?on_conflict=id', {
    method: 'POST',
    headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
    body: JSON.stringify({ id, name })
  }).catch((e) => console.error('Save nickname failed:', e.message));
}

let saveTimer = null;
function save() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    fs.writeFile(DATA_FILE, JSON.stringify({ messages, users }), () => {});
  }, 500);
}

const clients = new Set();
const typing = new Map(); // id -> expiry timestamp

function send(res, event, data) {
  res.write('event: ' + event + '\ndata: ' + JSON.stringify(data) + '\n\n');
}
function broadcast(event, data) {
  for (const res of clients) send(res, event, data);
}
function typingList() {
  const now = Date.now(), ids = [];
  for (const [id, exp] of typing) {
    if (exp < now) typing.delete(id); else ids.push(id);
  }
  return ids;
}

function readJson(req, cb) {
  let body = '';
  req.on('data', (c) => {
    body += c;
    if (body.length > 4000) { req.destroy(); }
  });
  req.on('end', () => {
    try { cb(null, JSON.parse(body || '{}')); } catch (e) { cb(e); }
  });
}
const clean = (s, n) => String(s == null ? '' : s).trim().slice(0, n);
const validId = (s) => /^[a-zA-Z0-9_-]{6,40}$/.test(s);

const server = http.createServer((req, res) => {
  const url = req.url.split('?')[0];

  if (req.method === 'GET' && url === '/') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    return fs.createReadStream(path.join(__dirname, 'public', 'index.html')).pipe(res);
  }

  if (req.method === 'GET' && url === '/api/config') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ needsPassword: !!PASSWORD, canClear: !!ADMIN_PASSWORD }));
  }

  if (req.method === 'POST' && url === '/api/login') {
    const k = ipOf(req);
    if (recent(k).length >= 10) { res.writeHead(429); return res.end(); }
    return readJson(req, (err, b) => {
      if (!err && PASSWORD && matches(b.password, PASSWORD)) {
        const token = crypto.randomBytes(24).toString('hex');
        sessions.set(token, Date.now() + SESSION_MS);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ token }));
      }
      attempts.set(k, recent(k).concat(Date.now()));
      res.writeHead(401); res.end();
    });
  }

  if ((url === '/events' || url.startsWith('/api/')) && !authed(req)) {
    res.writeHead(401); return res.end();
  }

  if (req.method === 'GET' && url === '/events') {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      'Connection': 'keep-alive',
      'X-Accel-Buffering': 'no'
    });
    send(res, 'init', { messages, users, typing: typingList() });
    clients.add(res);
    req.on('close', () => clients.delete(res));
    return;
  }

  if (req.method === 'POST' && url.startsWith('/api/')) {
    return readJson(req, (err, b) => {
      if (err || !validId(b.id)) { res.writeHead(400); return res.end(); }
      if (url === '/api/message') {
        const text = clean(b.text, 500);
        if (!text) { res.writeHead(400); return res.end(); }
        const msg = { uid: b.id, text, ts: Date.now() };
        messages.push(msg);
        if (messages.length > MAX_MESSAGES) messages.shift();
        typing.delete(b.id);
        persistMessage(msg);
        broadcast('message', msg);
        broadcast('typing', typingList());
      } else if (url === '/api/nick') {
        const name = clean(b.name, 20);
        if (!name) { res.writeHead(400); return res.end(); }
        users[b.id] = name;
        persistNick(b.id, name);
        broadcast('users', users);
      } else if (url === '/api/delete') {
        // Only the sender (same browser id) can delete their own message.
        const ts = Number(b.ts);
        const i = messages.findIndex((m) => m.uid === b.id && m.ts === ts);
        if (i < 0) { res.writeHead(404); return res.end(); }
        messages.splice(i, 1);
        persistDelete(b.id, ts);
        broadcast('delete', { uid: b.id, ts });
      } else if (url === '/api/clear') {
        if (!ADMIN_PASSWORD || !matches(b.adminKey, ADMIN_PASSWORD)) { res.writeHead(403); return res.end(); }
        messages = [];
        persistClear();
        broadcast('clear', {});
      } else if (url === '/api/typing') {
        if (b.typing) typing.set(b.id, Date.now() + TYPING_TTL); else typing.delete(b.id);
        broadcast('typing', typingList());
      } else { res.writeHead(404); return res.end(); }
      res.writeHead(204); res.end();
    });
  }

  res.writeHead(404); res.end();
});

// Keep connections alive and expire stale typing states.
setInterval(() => {
  for (const res of clients) res.write(': ping\n\n');
  broadcast('typing', typingList());
  for (const [t, exp] of sessions) if (exp < Date.now()) sessions.delete(t);
  for (const k of attempts.keys()) { const r = recent(k); if (r.length) attempts.set(k, r); else attempts.delete(k); }
}, 15000);

loadState().then(() => server.listen(PORT, () => console.log('Chat running on http://localhost:' + PORT + (useDb ? ' (Supabase storage)' : ' (file storage)'))));
