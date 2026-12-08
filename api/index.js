const { getDb } = require('../lib/db');
const {
  rid,
  hashPw,
  checkPw,
  getSessionFromReq,
  setSessionCookie,
  clearSessionCookie,
} = require('../lib/auth');
const {
  SETTINGS,
  QUESTIONS,
  QMAP,
  TESTS,
  sameSet,
  cleanAnswers,
  finalizeAttempt,
  sweepExpiredAttempts,
  summarizeAttempt,
} = require('../lib/exam');
const { buildStudentRecordsWorkbook, IST_DATE } = require('../lib/excel');

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const E = (status, msg) => {
  throw new HttpError(status, msg);
};

function sendJson(res, status, data) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(data));
}

async function readJsonBody(req) {
  if (req.body && typeof req.body === 'object' && !Buffer.isBuffer(req.body)) {
    return req.body;
  }
  const chunks = [];
  let total = 0;
  const MAX_BYTES = 5 * 1024 * 1024;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > MAX_BYTES) E(413, 'Request payload too large');
    chunks.push(chunk);
  }
  if (!chunks.length) return {};
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) return {};
  try {
    return JSON.parse(raw);
  } catch {
    E(400, 'Invalid JSON request body');
  }
}

async function getOrSeedAdmin(db) {
  const col = db.collection('settings');
  const existing = await col.findOne({ _id: 'admin' });
  if (existing) return existing;

  const doc = {
    _id: 'admin',
    user: String(process.env.ADMIN_USER || 'admin').trim() || 'admin',
    pw: hashPw(process.env.ADMIN_PASS || 'admin@123'),
    updatedAt: new Date().toISOString(),
  };
  await col.updateOne({ _id: 'admin' }, { $setOnInsert: doc }, { upsert: true });
  return col.findOne({ _id: 'admin' });
}

async function getCurrentUser(req, db) {
  const s = getSessionFromReq(req);
  if (!s) return null;
  if (s.role === 'admin') {
    const admin = await getOrSeedAdmin(db);
    return { id: 'admin', role: 'admin', name: 'Administrator', email: admin.user };
  }
  if (s.role === 'student' && s.userId) {
    const u = await db.collection('users').findOne(
      { id: s.userId },
      { projection: { _id: 0, pw: 0 } }
    );
    if (!u) return null;
    return { id: u.id, role: 'student', name: u.name, email: u.email };
  }
  return null;
}

module.exports = async function handler(req, res) {
  try {
    const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    const pathname = url.pathname.replace(/\/+$/, '') || '/';
    const method = (req.method || 'GET').toUpperCase();

    // Public config endpoint (does not require DB)
    if (pathname === '/api/config' && method === 'GET') {
      return sendJson(res, 200, {
        totalQuestions: QUESTIONS.length,
        totalTests: TESTS.length,
        perTest: SETTINGS.perTest,
        marksPerQ: SETTINGS.marksPerQ,
        secPerQ: SETTINGS.secPerQ,
        tests: TESTS.map((t) => ({ no: t.no, count: t.qids.length })),
      });
    }

    const db = await getDb();

    if (pathname === '/api/health' && method === 'GET') {
      await db.command({ ping: 1 });
      return sendJson(res, 200, { ok: true, database: 'connected' });
    }

    if (pathname === '/api/logout' && method === 'POST') {
      clearSessionCookie(req, res);
      return sendJson(res, 200, { ok: true });
    }

    if (pathname === '/api/register' && method === 'POST') {
      const b = await readJsonBody(req);
      const name = String(b.name || '').trim();
      const email = String(b.email || '').trim().toLowerCase();
      const phone = String(b.phone || '').trim();
      const batch = String(b.batch || '').trim();
      const pw = String(b.password || '');

      if (!name || !email || !phone || !pw) E(400, 'Please fill all required fields');
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) E(400, 'Enter a valid email');
      if (!/^[0-9+ ]{10,15}$/.test(phone)) E(400, 'Enter a valid mobile number');
      if (pw.length < 6) E(400, 'Password must be at least 6 characters');

      const exists = await db.collection('users').findOne({ email }, { projection: { _id: 1 } });
      if (exists) E(409, 'This email is already registered. Please login.');

      const user = {
        id: rid(),
        name: name.slice(0, 80),
        email: email.slice(0, 120),
        phone: phone.slice(0, 20),
        batch: batch.slice(0, 80),
        pw: hashPw(pw),
        createdAt: new Date().toISOString(),
      };
      await db.collection('users').insertOne(user);
      setSessionCookie(req, res, { role: 'student', userId: user.id });
      return sendJson(res, 200, { ok: true });
    }

    if (pathname === '/api/login' && method === 'POST') {
      const b = await readJsonBody(req);
      const email = String(b.email || '').trim().toLowerCase();
      const pw = String(b.password || '');
      const u = await db.collection('users').findOne({ email });
      if (!u || !checkPw(pw, u.pw)) E(401, 'Invalid email or password');

      setSessionCookie(req, res, { role: 'student', userId: u.id });
      return sendJson(res, 200, { ok: true });
    }

    if (pathname === '/api/admin/login' && method === 'POST') {
      const b = await readJsonBody(req);
      const admin = await getOrSeedAdmin(db);
      const username = String(b.username || '').trim();
      const pw = String(b.password || '');
      if (username !== admin.user || !checkPw(pw, admin.pw)) {
        E(401, 'Invalid admin username or password');
      }
      setSessionCookie(req, res, { role: 'admin' });
      return sendJson(res, 200, { ok: true });
    }

    const me = await getCurrentUser(req, db);
    if (pathname === '/api/me' && method === 'GET') {
      if (!me) E(401, 'Not logged in');
      return sendJson(res, 200, { user: me });
    }

    if (!me) E(401, 'Please login');

    // Student routes
    if (pathname === '/api/tests' && method === 'GET') {
      if (me.role !== 'student') E(403, 'Student access only');
      await sweepExpiredAttempts(db, { userId: me.id });

      const mine = await db
        .collection('attempts')
        .find({ userId: me.id }, { projection: { _id: 0 } })
        .toArray();

      const tests = TESTS.map((t) => {
        const done = mine.filter((a) => a.test === t.no && a.status === 'submitted');
        const best = done.length ? done.reduce((x, a) => (a.score > x.score ? a : x)) : null;
        const last = done.length
          ? done.reduce((x, a) => (a.submittedAt > x.submittedAt ? a : x))
          : null;
        return {
          no: t.no,
          count: t.qids.length,
          attempts: done.length,
          best: best ? best.score : null,
          bestPct: best ? best.pct : null,
          lastId: last ? last.id : null,
          inProgress: mine.some((a) => a.test === t.no && a.status === 'in_progress'),
        };
      });

      const history = mine
        .filter((a) => a.status === 'submitted')
        .sort((a, b) => String(b.submittedAt).localeCompare(String(a.submittedAt)))
        .map(summarizeAttempt);

      return sendJson(res, 200, { tests, history });
    }

    let mm = pathname.match(/^\/api\/tests\/(\d+)\/start$/);
    if (mm && method === 'POST') {
      if (me.role !== 'student') E(403, 'Student access only');
      const testNo = Number(mm[1]);
      const t = TESTS.find((x) => x.no === testNo);
      if (!t) E(404, 'Test not found');

      await sweepExpiredAttempts(db, { userId: me.id, test: t.no });

      const open = await db.collection('attempts').findOne({
        userId: me.id,
        test: t.no,
        status: 'in_progress',
      });
      if (open) return sendJson(res, 200, { attemptId: open.id });

      const prevCount = await db.collection('attempts').countDocuments({
        userId: me.id,
        test: t.no,
      });

      const now = Date.now();
      const attempt = {
        id: rid(),
        userId: me.id,
        test: t.no,
        status: 'in_progress',
        attemptNo: prevCount + 1,
        qids: t.qids.slice(),
        answers: {},
        marked: [],
        startedAt: new Date(now).toISOString(),
        deadline: new Date(now + t.qids.length * SETTINGS.secPerQ * 1000).toISOString(),
      };
      await db.collection('attempts').insertOne(attempt);
      return sendJson(res, 200, { attemptId: attempt.id });
    }

    mm = pathname.match(/^\/api\/attempts\/([a-f0-9]+)\/(paper|save|submit|result)$/);
    if (mm) {
      const [, attemptId, act] = mm;
      await sweepExpiredAttempts(db, { id: attemptId });

      const at = await db.collection('attempts').findOne(
        { id: attemptId },
        { projection: { _id: 0 } }
      );
      if (!at || (me.role !== 'admin' && at.userId !== me.id)) {
        E(404, 'Attempt not found');
      }

      if (act === 'paper' && method === 'GET') {
        if (at.status === 'submitted') return sendJson(res, 200, { status: 'submitted' });
        return sendJson(res, 200, {
          status: at.status,
          test: at.test,
          deadline: at.deadline,
          serverNow: new Date().toISOString(),
          answers: at.answers || {},
          marked: at.marked || [],
          questions: at.qids.map((id) => {
            const q = QMAP.get(id);
            return { id, q: q.q, o: q.o, multi: q.a.length };
          }),
        });
      }

      if (act === 'save' && method === 'POST') {
        if (at.status !== 'in_progress') E(400, 'Test already submitted');
        const b = await readJsonBody(req);
        const answers = cleanAnswers(at, b.answers || {});
        const marked = Array.isArray(b.marked)
          ? b.marked.map(Number).filter((id) => at.qids.includes(id))
          : [];
        await db.collection('attempts').updateOne(
          { id: at.id, status: 'in_progress' },
          { $set: { answers, marked } }
        );
        return sendJson(res, 200, { ok: true });
      }

      if (act === 'submit' && method === 'POST') {
        if (at.status === 'submitted') return sendJson(res, 200, { ok: true });
        const b = await readJsonBody(req);
        const dl = new Date(at.deadline).getTime();
        const late = Date.now() > dl + SETTINGS.graceSec * 1000;
        finalizeAttempt(at, late ? null : b.answers, late || Date.now() >= dl);

        await db.collection('attempts').updateOne(
          { id: at.id, status: 'in_progress' },
          {
            $set: {
              answers: at.answers,
              status: at.status,
              submittedAt: at.submittedAt,
              auto: at.auto,
              correct: at.correct,
              wrong: at.wrong,
              skipped: at.skipped,
              score: at.score,
              total: at.total,
              timeTaken: at.timeTaken,
              pct: at.pct,
            },
          }
        );
        return sendJson(res, 200, { ok: true });
      }

      if (act === 'result' && method === 'GET') {
        if (at.status !== 'submitted') E(400, 'Test not submitted yet');
        const u = (await db.collection('users').findOne(
          { id: at.userId },
          { projection: { _id: 0, name: 1, email: 1 } }
        )) || {};
        return sendJson(res, 200, {
          ...summarizeAttempt(at),
          student: { name: u.name || '(deleted)', email: u.email || '' },
          review: at.qids.map((id) => {
            const q = QMAP.get(id);
            const sel = at.answers[id] || [];
            return {
              id,
              q: q.q,
              o: q.o,
              a: q.a,
              e: q.e,
              sel,
              status: !sel.length ? 'skip' : sameSet(sel, q.a) ? 'ok' : 'bad',
            };
          }),
        });
      }
    }

    // Admin routes
    if (pathname.startsWith('/api/admin/')) {
      if (me.role !== 'admin') E(403, 'Admin access required');

      if (pathname === '/api/admin/data' && method === 'GET') {
        await sweepExpiredAttempts(db);
        const [students, attempts] = await Promise.all([
          db
            .collection('users')
            .find({}, { projection: { _id: 0, pw: 0 } })
            .sort({ createdAt: -1 })
            .toArray(),
          db
            .collection('attempts')
            .find({ status: 'submitted' }, { projection: { _id: 0 } })
            .sort({ submittedAt: -1 })
            .toArray(),
        ]);

        return sendJson(res, 200, {
          students: students.map((u) => ({
            id: u.id,
            name: u.name,
            email: u.email,
            phone: u.phone,
            batch: u.batch,
            createdAt: u.createdAt,
          })),
          attempts: attempts.map(summarizeAttempt),
        });
      }

      if (pathname === '/api/admin/export-excel' && method === 'GET') {
        await sweepExpiredAttempts(db);
        const [allStudents, allAttempts] = await Promise.all([
          db
            .collection('users')
            .find({}, { projection: { _id: 0, pw: 0 } })
            .sort({ createdAt: -1 })
            .toArray(),
          db
            .collection('attempts')
            .find({ status: 'submitted' }, { projection: { _id: 0 } })
            .sort({ submittedAt: -1 })
            .toArray(),
        ]);

        let students = allStudents;
        let attempts = allAttempts;

        if (url.searchParams.get('filtered') === '1') {
          const from = url.searchParams.get('from') || '';
          const to = url.searchParams.get('to') || '';
          const testParam = Number(url.searchParams.get('test') || 0);
          const q = (url.searchParams.get('q') || '').trim().toLowerCase();

          const stuMap = new Map(allStudents.map((s) => [s.id, s]));
          const matchS = (s) =>
            !q ||
            [s?.name, s?.email, s?.phone, s?.batch]
              .join(' ')
              .toLowerCase()
              .includes(q);

          students = allStudents.filter(matchS);
          attempts = allAttempts.filter((a) => {
            const k = IST_DATE(a.submittedAt);
            const s = stuMap.get(a.userId) || {};
            return (
              (!from || k >= from) &&
              (!to || k <= to) &&
              (!testParam || a.test === testParam) &&
              matchS(s)
            );
          });
        }

        const buf = await buildStudentRecordsWorkbook({
          students,
          attempts,
          tests: TESTS.map((t) => ({ no: t.no, count: t.qids.length })),
          marksPerQ: SETTINGS.marksPerQ,
        });

        const dateTag = IST_DATE(new Date().toISOString());
        const scopeTag = url.searchParams.get('filtered') === '1' ? 'Filtered' : 'All_Student_Records';
        res.statusCode = 200;
        res.setHeader(
          'Content-Type',
          'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
        );
        res.setHeader(
          'Content-Disposition',
          `attachment; filename="SAA-C03_${scopeTag}_${dateTag}.xlsx"`
        );
        res.setHeader('Cache-Control', 'no-store');
        return res.end(Buffer.from(buf));
      }

      mm = pathname.match(/^\/api\/admin\/students\/([a-f0-9]+)$/);
      if (mm && method === 'DELETE') {
        const studentId = mm[1];
        await Promise.all([
          db.collection('users').deleteOne({ id: studentId }),
          db.collection('attempts').deleteMany({ userId: studentId }),
        ]);
        return sendJson(res, 200, { ok: true });
      }

      mm = pathname.match(/^\/api\/admin\/students\/([a-f0-9]+)\/password$/);
      if (mm && method === 'POST') {
        const studentId = mm[1];
        const b = await readJsonBody(req);
        const pw = String(b.password || '');
        if (pw.length < 6) E(400, 'Password must be at least 6 characters');

        const result = await db
          .collection('users')
          .updateOne({ id: studentId }, { $set: { pw: hashPw(pw) } });
        if (!result.matchedCount) E(404, 'Student not found');
        return sendJson(res, 200, { ok: true });
      }

      if (pathname === '/api/admin/password' && method === 'POST') {
        const b = await readJsonBody(req);
        const admin = await getOrSeedAdmin(db);
        if (!checkPw(b.current || '', admin.pw)) E(400, 'Current password is wrong');
        const newPw = String(b.password || '');
        if (newPw.length < 6) E(400, 'New password must be at least 6 characters');
        const newUser = String(b.user || admin.user).trim() || admin.user;

        await db.collection('settings').updateOne(
          { _id: 'admin' },
          { $set: { user: newUser, pw: hashPw(newPw), updatedAt: new Date().toISOString() } }
        );
        return sendJson(res, 200, { ok: true });
      }

      if (pathname === '/api/admin/backup' && method === 'GET') {
        const [users, attempts] = await Promise.all([
          db.collection('users').find({}, { projection: { _id: 0 } }).toArray(),
          db.collection('attempts').find({}, { projection: { _id: 0 } }).toArray(),
        ]);
        return sendJson(res, 200, {
          app: 'saa-c03-exam',
          version: 1,
          exportedAt: new Date().toISOString(),
          users,
          attempts,
        });
      }

      if (pathname === '/api/admin/import' && method === 'POST') {
        const b = await readJsonBody(req);
        const inc = b.data || {};
        if (
          inc.app !== 'saa-c03-exam' ||
          !Array.isArray(inc.users) ||
          !Array.isArray(inc.attempts)
        ) {
          E(400, 'This is not a valid backup file of this app');
        }

        const existingUsers = await db
          .collection('users')
          .find({}, { projection: { _id: 0, id: 1, email: 1 } })
          .toArray();
        const emailToId = new Map(existingUsers.map((u) => [u.email, u.id]));
        const idMap = {};
        let newStudents = 0;

        for (const u of inc.users) {
          if (!u || !u.id || !u.email) continue;
          const email = String(u.email).trim().toLowerCase();
          if (emailToId.has(email)) {
            idMap[u.id] = emailToId.get(email);
          } else {
            const doc = {
              id: String(u.id),
              name: String(u.name || '').slice(0, 80),
              email,
              phone: String(u.phone || '').slice(0, 20),
              batch: String(u.batch || '').slice(0, 80),
              pw: String(u.pw || hashPw(rid())),
              createdAt: u.createdAt || new Date().toISOString(),
            };
            await db.collection('users').insertOne(doc);
            emailToId.set(email, doc.id);
            idMap[u.id] = doc.id;
            newStudents++;
          }
        }

        const existingAttemptIds = new Set(
          (
            await db
              .collection('attempts')
              .find({}, { projection: { _id: 0, id: 1 } })
              .toArray()
          ).map((a) => a.id)
        );
        let newAttempts = 0;

        for (const a of inc.attempts) {
          if (!a || !a.id || !Array.isArray(a.qids) || existingAttemptIds.has(a.id)) continue;
          const doc = { ...a, userId: idMap[a.userId] || a.userId };
          await db.collection('attempts').insertOne(doc);
          existingAttemptIds.add(doc.id);
          newAttempts++;
        }

        return sendJson(res, 200, { ok: true, newStudents, newAttempts });
      }
    }

    E(404, 'Not found');
  } catch (err) {
    const status = err.status || 500;
    if (status >= 500) {
      console.error('[API Error]', err);
    }
    return sendJson(res, status, {
      error: err.message || 'Internal server error',
    });
  }
};
