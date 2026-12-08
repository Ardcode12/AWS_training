const crypto = require('crypto');

const COOKIE_NAME = 'saa_c03_session';
const SESSION_TTL_SEC = 7 * 24 * 60 * 60; // 7 days

function getSecret() {
  if (process.env.AUTH_SECRET) return process.env.AUTH_SECRET;
  if (process.env.VERCEL || process.env.NODE_ENV === 'production') {
    throw new Error('AUTH_SECRET environment variable must be set in production.');
  }
  return 'dev-local-secret-change-in-production';
}

const rid = () => crypto.randomBytes(9).toString('hex');

/**
 * Hashes a password using Node's built-in scrypt with a random 16-byte salt.
 */
function hashPw(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(String(password), salt, 64).toString('hex');
  return `scrypt:${salt}:${derived}`;
}

/**
 * Verifies a password against either scrypt hashes or legacy salted sha256 hashes (from backup imports).
 */
function checkPw(password, stored) {
  const str = String(stored || '');
  const pw = String(password || '');

  if (str.startsWith('scrypt:')) {
    const parts = str.split(':');
    if (parts.length !== 3) return false;
    const [, salt, hex] = parts;
    const expected = Buffer.from(hex, 'hex');
    const actual = crypto.scryptSync(pw, salt, 64);
    return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
  }

  // Legacy format: "<salt>:<sha256hex>"
  const [salt, hex] = str.split(':');
  if (!salt || !hex) return false;
  const actual = crypto.createHash('sha256').update(`${salt}|${pw}`).digest('hex');
  const aBuf = Buffer.from(actual, 'utf8');
  const bBuf = Buffer.from(hex, 'utf8');
  return aBuf.length === bBuf.length && crypto.timingSafeEqual(aBuf, bBuf);
}

function signSession(payload) {
  const exp = Math.floor(Date.now() / 1000) + SESSION_TTL_SEC;
  const data = Buffer.from(JSON.stringify({ ...payload, exp })).toString('base64url');
  const sig = crypto.createHmac('sha256', getSecret()).update(data).digest('base64url');
  return `${data}.${sig}`;
}

function verifySession(token) {
  if (!token || typeof token !== 'string') return null;
  const dot = token.indexOf('.');
  if (dot <= 0) return null;
  const data = token.slice(0, dot);
  const sig = token.slice(dot + 1);

  const expected = crypto.createHmac('sha256', getSecret()).update(data).digest('base64url');
  const a = Buffer.from(sig, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;

  try {
    const parsed = JSON.parse(Buffer.from(data, 'base64url').toString('utf8'));
    if (!parsed.exp || parsed.exp < Math.floor(Date.now() / 1000)) return null;
    return parsed;
  } catch {
    return null;
  }
}

function parseCookies(req) {
  const header = req.headers.cookie || '';
  const out = {};
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key) out[key] = decodeURIComponent(val);
  }
  return out;
}

function getSessionFromReq(req) {
  const cookies = parseCookies(req);
  return verifySession(cookies[COOKIE_NAME]);
}

function setSessionCookie(req, res, payload) {
  const token = signSession(payload);
  const isHttps = req.headers['x-forwarded-proto'] === 'https' || Boolean(process.env.VERCEL);
  const parts = [
    `${COOKIE_NAME}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${SESSION_TTL_SEC}`,
  ];
  if (isHttps) parts.push('Secure');
  res.setHeader('Set-Cookie', parts.join('; '));
}

function clearSessionCookie(req, res) {
  const isHttps = req.headers['x-forwarded-proto'] === 'https' || Boolean(process.env.VERCEL);
  const parts = [
    `${COOKIE_NAME}=`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    'Max-Age=0',
  ];
  if (isHttps) parts.push('Secure');
  res.setHeader('Set-Cookie', parts.join('; '));
}

module.exports = {
  rid,
  hashPw,
  checkPw,
  getSessionFromReq,
  setSessionCookie,
  clearSessionCookie,
};
