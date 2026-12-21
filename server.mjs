import { createServer } from 'node:http';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

const [command = 'serve', nickname, linkBase] = process.argv.slice(2);
const siteUrl = new URL(process.env.SITE_URL || 'http://localhost:3000');
const secure = siteUrl.protocol === 'https:';
if (siteUrl.pathname !== '/' || siteUrl.search || siteUrl.hash || siteUrl.username || siteUrl.password ||
    (!secure && !['http://localhost', 'http://127.0.0.1'].some(prefix =>
      siteUrl.origin === prefix || siteUrl.origin.startsWith(prefix + ':')))) {
  throw new Error('SITE_URL 請填入網站根網址。正式網站須使用 HTTPS。');
}

const db = new DatabaseSync(process.env.DB_PATH || 'countdown.sqlite');
db.exec(`
  PRAGMA busy_timeout = 5000;
  PRAGMA journal_mode = WAL;
  CREATE TABLE IF NOT EXISTS members (
    id INTEGER PRIMARY KEY,
    nickname TEXT NOT NULL UNIQUE,
    token_hash TEXT NOT NULL UNIQUE,
    departure TEXT,
    note TEXT NOT NULL DEFAULT ''
  );
  CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    passcode_hash TEXT NOT NULL,
    expires INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS member_roles (
    member_id INTEGER PRIMARY KEY REFERENCES members(id) ON DELETE CASCADE,
    role_id TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS attempts (
    id INTEGER PRIMARY KEY,
    client TEXT NOT NULL,
    made_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS attempts_client_time ON attempts(client, made_at);
`);

const hash = value => createHash('sha256').update(value).digest('hex');
const token = () => randomBytes(32).toString('base64url');
const sessionAge = 12 * 60 * 60;
const retryWindow = 15 * 60;
const now = () => Math.floor(Date.now() / 1000);

if (command === 'invite' || command === 'rotate') {
  const name = nickname?.trim();
  if (!name || [...name].length > 24) throw new Error('暱稱須為 1 至 24 字。');
  const secret = token();
  const url = new URL(linkBase || siteUrl);
  if (url.origin !== siteUrl.origin || url.pathname !== '/' || url.search) throw new Error('連結須指向 SITE_URL。');
  if (command === 'invite') {
    db.prepare('INSERT INTO members(nickname, token_hash) VALUES (?, ?)').run(name, hash(secret));
  } else if (!db.prepare('UPDATE members SET token_hash = ? WHERE nickname = ?').run(hash(secret), name).changes) {
    throw new Error('找不到這個暱稱。');
  }
  url.hash = 'edit=' + secret;
  console.log(url.href);
  db.close();
  process.exit(0);
}

if (command !== 'serve') throw new Error('支援 serve、invite、rotate。');
const groupCode = process.env.GROUP_CODE;
if (!groupCode || groupCode.length < 12 || groupCode.length > 128 || groupCode !== groupCode.trim()) {
  throw new Error('GROUP_CODE 須為 12 至 128 字元，首尾不要留空白。');
}
const groupHash = hash(groupCode);
const roles = JSON.parse(readFileSync(new URL('./roles.json', import.meta.url), 'utf8'));
const roleIds = new Set(roles.map(role => role.id));
const memberQuery = `SELECT members.id, nickname, departure, note, member_roles.role_id AS role
  FROM members LEFT JOIN member_roles ON member_roles.member_id = members.id`;
const cookieName = secure ? '__Host-countdown' : 'countdown';
const cookie = (value, age) =>
  `${cookieName}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${age}${secure ? '; Secure' : ''}`;
const staticFiles = new Map([
  ['/', ['text/html; charset=utf-8', 'index.html']],
  ['/style.css', ['text/css; charset=utf-8', 'style.css']],
  ['/app.js', ['text/javascript; charset=utf-8', 'app.js']],
  ['/afterwork.webp', ['image/webp', 'afterwork.webp']],
  ['/roles.webp', ['image/webp', 'roles.webp']],
].map(([route, [type, file]]) => [route, [type, readFileSync(new URL('./public/' + file, import.meta.url))]]));
staticFiles.set('/roles.js', ['text/javascript; charset=utf-8', 'globalThis.roleOptions = ' + JSON.stringify(roles) + ';']);

function sessionToken(req) {
  return (req.headers.cookie || '').split(/; */)
    .find(part => part.startsWith(cookieName + '='))?.slice(cookieName.length + 1);
}
function isToken(value) {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{43}$/.test(value);
}
function json(res, status, data) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(data));
}
function hasSession(req) {
  const secret = sessionToken(req);
  return isToken(secret) && !!db.prepare(
    'SELECT 1 FROM sessions WHERE token_hash = ? AND passcode_hash = ? AND expires > ?',
  ).get(hash(secret), groupHash, now());
}
async function readJson(req) {
  let body = '';
  req.setEncoding('utf8');
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    body += chunk;
    if (Buffer.byteLength(body) > 4096) {
      req.resume();
      return null;
    }
  }
  try {
    const value = JSON.parse(body);
    return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
}
function canonicalDeparture(value) {
  if (typeof value !== 'string' || !/^20\d\d-\d\d-\d\dT\d\d:\d\d$/.test(value)) return null;
  const time = Date.parse(value + '+08:00');
  if (!Number.isFinite(time)) return null;
  const local = new Date(time + 8 * 60 * 60 * 1000).toISOString().slice(0, 16);
  if (local !== value) return null;
  return value;
}

async function handle(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'");
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'same-origin');
  res.setHeader('X-Robots-Tag', 'noindex, nofollow');
  if (secure) res.setHeader('Strict-Transport-Security', 'max-age=31536000');
  const path = new URL(req.url, siteUrl).pathname;
  if (req.method === 'GET' && staticFiles.has(path)) {
    const [type, content] = staticFiles.get(path);
    res.writeHead(200, { 'Content-Type': type });
    return res.end(content);
  }
  if (req.method === 'GET' && path === '/api/members') {
    if (!hasSession(req)) return json(res, 401, { error: '請輸入群組通行碼。' });
    const members = db.prepare(memberQuery + ' ORDER BY members.id').all();
    return json(res, 200, { members });
  }

  const actions = ['/api/login', '/api/logout', '/api/editor', '/api/role', '/api/departure'];
  if (req.method !== 'POST' || !actions.includes(path)) return json(res, 404, { error: '找不到這個頁面。' });
  if (req.headers.origin !== siteUrl.origin ||
      req.headers['content-type']?.split(';')[0] !== 'application/json') {
    return json(res, 403, { error: '請從網站頁面操作。' });
  }
  if (path !== '/api/login' && !hasSession(req)) return json(res, 401, { error: '請重新輸入群組通行碼。' });
  const body = await readJson(req);
  if (!body) return json(res, 400, { error: '無法讀取資料。' });

  if (path === '/api/login') {
    const client = req.socket.remoteAddress || 'unknown';
    const cutoff = now() - retryWindow;
    db.exec('BEGIN IMMEDIATE');
    let allowed;
    try {
      db.prepare('DELETE FROM attempts WHERE made_at <= ?').run(cutoff);
      allowed = db.prepare('SELECT COUNT(*) AS count FROM attempts WHERE client = ?').get(client).count < 12;
      if (allowed) db.prepare('INSERT INTO attempts(client, made_at) VALUES (?, ?)').run(client, now());
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
    if (!allowed) {
      res.setHeader('Retry-After', String(retryWindow));
      return json(res, 429, { error: '嘗試次數過多，請稍後再試。' });
    }
    const entered = typeof body.code === 'string' && body.code.length <= 128 ? body.code.trim() : '';
    if (!timingSafeEqual(Buffer.from(hash(entered)), Buffer.from(groupHash))) {
      return json(res, 401, { error: '群組通行碼有誤。' });
    }
    db.prepare('DELETE FROM attempts WHERE client = ?').run(client);
    db.prepare('DELETE FROM sessions WHERE expires <= ? OR passcode_hash <> ?').run(now(), groupHash);
    const previous = sessionToken(req);
    if (isToken(previous)) db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(hash(previous));
    const secret = token();
    db.prepare('INSERT INTO sessions VALUES (?, ?, ?)').run(hash(secret), groupHash, now() + sessionAge);
    res.setHeader('Set-Cookie', cookie(secret, sessionAge));
    return json(res, 200, {});
  }

  if (path === '/api/logout') {
    db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(hash(sessionToken(req)));
    res.setHeader('Set-Cookie', cookie('', 0));
    return json(res, 200, {});
  }

  const key = isToken(body.token) ? hash(body.token) : '';
  const member = db.prepare(memberQuery + ' WHERE token_hash = ?').get(key);
  if (!member) return json(res, 403, { error: '專屬連結無效或已更新，請向主揪索取。' });
  if (path === '/api/editor') return json(res, 200, { member });
  if (path === '/api/role') {
    if (!roleIds.has(body.role)) return json(res, 400, { error: '請從列表中選一個角色。' });
    const result = db.prepare(
      'INSERT INTO member_roles (member_id, role_id) SELECT id, ? FROM members WHERE id = ? AND token_hash = ? ' +
      'ON CONFLICT(member_id) DO UPDATE SET role_id = excluded.role_id',
    ).run(body.role, member.id, key);
    if (!result.changes) return json(res, 403, { error: '專屬連結已更新，請向主揪索取。' });
    return json(res, 200, { role: body.role });
  }

  const departure = canonicalDeparture(body.departure);
  const note = typeof body.note === 'string' ? body.note.trim() : '';
  if (!departure || [...note].length > 80) {
    return json(res, 400, { error: '請確認最後上班日期、時間及留言字數。' });
  }
  const result = db.prepare(
    'UPDATE members SET departure = ?, note = ? WHERE id = ? AND token_hash = ?',
  ).run(departure, note, member.id, key);
  if (!result.changes) return json(res, 403, { error: '專屬連結已更新，請向主揪索取。' });
  return json(res, 200, { member: { ...member, departure, note } });
}

const host = process.env.HOST || '127.0.0.1';
const port = Number(process.env.PORT || (secure ? 3000 : siteUrl.port || 80));
createServer((req, res) => {
  handle(req, res).catch(error => {
    console.error(error);
    if (!res.headersSent && !res.destroyed) json(res, 500, { error: '目前無法載入，請稍後再試。' });
  });
}).listen(port, host, () => console.log('倒數網站已啟動。'));
