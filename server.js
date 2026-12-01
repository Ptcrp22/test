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
const PASSWORD = process.env.ROOM_PASSWORD || '';
if (!PASSWORD) console.warn('WARNING: ROOM_PASSWORD is not set, the room is open to anyone with the link.');
const TOKEN = PASSWORD ? crypto.createHmac('sha256', PASSWORD).update('chat-access-v1').digest('hex') : '';
const sha = (x) => crypto.createHash('sha256').update(String(x)).digest();
const safeEq = (a, b) => {
  const A = Buffer.from(a), B = Buffer.from(b);
  return A.length === B.length && crypto.timingSafeEqual(A, B);
};
function cookieToken(req) {
  const m = /(?:^|;\s*)chat_token=([a-f0-9]+)/.exec(req.headers.cookie || '');
  return m ? m[1] : '';
}
const authed = (req) => !PASSWORD || safeEq(cookieToken(req), TOKEN);

// Limit wrong guesses: 10 per 10 minutes per IP.
const attempts = new Map();
const ipOf = (req) => String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();
const recent = (k) => (attempts.get(k) || []).filter((t) => Date.now() - t < 600000);

let messages = [];
let users = {}; // id -> nickname
try {
  const saved = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
  messages = saved.messages || [];
  users = saved.users || {};
} catch (e) {}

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

  if (req.method === 'GET' && url === '/api/me') {
    res.writeHead(authed(req) ? 200 : 401); return res.end();
  }

  if (req.method === 'POST' && url === '/api/login') {
    const k = ipOf(req);
    if (recent(k).length >= 10) { res.writeHead(429); return res.end(); }
    return readJson(req, (err, b) => {
      if (!err && PASSWORD && crypto.timingSafeEqual(sha(b.password), sha(PASSWORD))) {
        const secure = req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : '';
        res.writeHead(204, { 'Set-Cookie': 'chat_token=' + TOKEN + '; Path=/; HttpOnly; SameSite=Strict; Max-Age=2592000' + secure });
        return res.end();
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
        save();
        broadcast('message', msg);
        broadcast('typing', typingList());
      } else if (url === '/api/nick') {
        const name = clean(b.name, 20);
        if (!name) { res.writeHead(400); return res.end(); }
        users[b.id] = name;
        save();
        broadcast('users', users);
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
  for (const k of attempts.keys()) { const r = recent(k); if (r.length) attempts.set(k, r); else attempts.delete(k); }
}, 15000);

server.listen(PORT, () => console.log('Chat running on http://localhost:' + PORT));
