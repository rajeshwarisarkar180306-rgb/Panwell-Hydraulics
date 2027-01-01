'use strict';

const crypto = require('node:crypto');
const { getDb } = require('./db');
const { sendJson, sendError, readJsonBody } = require('./utils');

const ROLES = ['Owner', 'Supervisor', 'Storekeeper'];
const SESSION_DAYS = 7;
const failures = new Map(); // address + username -> { count, until }

const hashPassword = (password, salt) => crypto.scryptSync(password, salt, 64).toString('hex');
const sha = v => crypto.createHash('sha256').update(v).digest('hex');
const sameText = (a, b) => crypto.timingSafeEqual(Buffer.from(sha(a)), Buffer.from(sha(b)));
const publicUser = u => ({ id: u.id, username: u.username, name: u.name, role: u.role });
const cookieToken = req => (/(?:^|;\s*)sid=([a-f0-9]+)/.exec(req.headers.cookie || '') || [])[1];
const isLocal = req => !req.headers['x-forwarded-for'] && ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress);
const userCount = db => db.prepare('SELECT COUNT(*) AS c FROM users').get().c;

function setCookie(req, res, token, maxAge) {
  const secure = req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : '';
  res.setHeader('Set-Cookie', `sid=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAge}${secure}`);
}

function startSession(req, res, userId) {
  const token = crypto.randomBytes(32).toString('hex');
  const db = getDb();
  db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(Date.now());
  db.prepare('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)')
    .run(sha(token), userId, Date.now() + SESSION_DAYS * 86400000);
  setCookie(req, res, token, SESSION_DAYS * 86400);
}

function currentUser(req) {
  const token = cookieToken(req);
  if (!token) return null;
  return getDb().prepare(`
    SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id
    WHERE s.token_hash = ? AND s.expires_at > ? AND u.active = 1
  `).get(sha(token), Date.now()) || null;
}

function checkAccount({ username, name, role, password }) {
  if (!/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(username || '') || username.length > 100) return 'Enter a valid email ID.';
  if (!String(name || '').trim()) return 'Enter the person\'s name.';
  if (!ROLES.includes(role)) return 'Choose a role.';
  if (String(password || '').length < 8) return 'Password must be at least 8 characters.';
  return null;
}

function createUser(db, { username, name, role, password }) {
  const salt = crypto.randomBytes(16).toString('hex');
  return Number(db.prepare('INSERT INTO users (username, name, role, pass_hash, salt) VALUES (?, ?, ?, ?, ?)')
    .run(username, String(name).trim(), role, hashPassword(password, salt), salt).lastInsertRowid);
}

// What each role may change. Reading is open to every signed-in user.
function isAllowed(role, method, path) {
  if (role === 'Owner') return true;
  if (path.startsWith('/api/users') || path === '/api/backup') return false;
  if (method === 'GET') return true;
  if (method === 'DELETE') return false;
  if (role === 'Storekeeper') return /^\/api\/(categories|inventory|reorders|manage\/items)(\/|$)/.test(path);
  if (role === 'Supervisor') return /^\/api\/(machines|orders|order-tracking|dispatch|manage\/orders)(\/|$)/.test(path);
  return false;
}

async function handleAuth(req, res, pathname) {
  const db = getDb();
  if (pathname === '/api/auth/me') {
    const user = currentUser(req);
    return sendJson(res, 200, {
      user: user && publicUser(user),
      needsSetup: userCount(db) === 0,
      needsCode: Boolean(process.env.APP_PASSWORD)
    });
  }
  if (req.method !== 'POST') return sendError(res, 404, 'Not found.');

  if (pathname === '/api/auth/logout') {
    const token = cookieToken(req);
    if (token) db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(sha(token));
    setCookie(req, res, '', 0);
    return sendJson(res, 200, { ok: true });
  }

  const body = await readJsonBody(req);

  if (pathname === '/api/auth/setup') {
    if (userCount(db) > 0) return sendError(res, 403, 'Setup is already done.');
    if (process.env.APP_PASSWORD) {
      if (!sameText(String(body.code || ''), process.env.APP_PASSWORD)) return sendError(res, 403, 'Wrong setup code.');
    } else if (!isLocal(req)) {
      return sendError(res, 403, 'Create the first account on the computer that runs the app.');
    }
    const account = { ...body, role: 'Owner' };
    const problem = checkAccount(account);
    if (problem) return sendError(res, 400, problem);
    startSession(req, res, createUser(db, account));
    return sendJson(res, 201, { ok: true });
  }

  // Anyone may ask for an account; it cannot sign in until an Owner approves it (active = 2)
  if (pathname === '/api/auth/register') {
    if (userCount(db) === 0) return sendError(res, 403, 'The owner account has to be created first.');
    // The chosen role is only a request; the Owner confirms it on approval
    const account = { ...body, role: body.role === 'Storekeeper' ? 'Storekeeper' : 'Supervisor' };
    const problem = checkAccount(account);
    if (problem) return sendError(res, 400, problem);
    if (db.prepare('SELECT 1 FROM users WHERE username = ?').get(account.username)) return sendError(res, 400, 'This email ID already has an account.');
    if (db.prepare('SELECT COUNT(*) AS c FROM users WHERE active = 2').get().c >= 20) {
      return sendError(res, 429, 'Too many requests are waiting. Ask the owner to review them.');
    }
    db.prepare('UPDATE users SET active = 2 WHERE id = ?').run(createUser(db, account));
    return sendJson(res, 201, { ok: true });
  }

  if (pathname === '/api/auth/login') {
    const username = String(body.username || '').trim();
    const address = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress).split(',').pop().trim();
    const key = `${address}|${username.toLowerCase()}`;
    const record = failures.get(key);
    if (record && record.count >= 5 && record.until > Date.now()) {
      return sendError(res, 429, 'Too many wrong attempts. Try again in 5 minutes.');
    }
    const user = db.prepare('SELECT * FROM users WHERE username = ? AND active > 0').get(username);
    if (!user || !sameText(hashPassword(String(body.password || ''), user.salt), user.pass_hash)) {
      const count = record && record.until > Date.now() ? record.count + 1 : 1;
      failures.set(key, { count, until: Date.now() + 5 * 60000 });
      return sendError(res, 401, 'Wrong email ID or password.');
    }
    failures.delete(key);
    if (user.active === 2) return sendError(res, 403, 'Your account is waiting for the owner\'s approval.');
    startSession(req, res, user.id);
    return sendJson(res, 200, { ok: true });
  }

  return sendError(res, 404, 'Not found.');
}

module.exports = { handleAuth, currentUser, isAllowed, checkAccount, createUser, hashPassword, publicUser };
