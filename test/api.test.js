const assert = require('assert');
const http = require('http');
const ExcelJS = require('exceljs');

const { setDbForTesting } = require('../lib/db');
const apiHandler = require('../api/index');
const { QUESTIONS } = require('../lib/exam');

/**
 * Minimal MongoDB-compatible in-memory collection for testing api/index.js end-to-end.
 */
function createMemoryDb() {
  const stores = new Map();

  function getStore(name) {
    if (!stores.has(name)) stores.set(name, []);
    return stores.get(name);
  }

  function matches(doc, query = {}) {
    return Object.entries(query).every(([k, v]) => {
      if (v && typeof v === 'object' && '$lt' in v) {
        return String(doc[k] ?? '') < String(v.$lt);
      }
      return doc[k] === v;
    });
  }

  function applyProjection(doc, projection) {
    if (!projection) return { ...doc };
    const keys = Object.keys(projection);
    const inclusive = keys.some((k) => k !== '_id' && projection[k] === 1);
    const copy = {};
    if (inclusive) {
      for (const k of keys) {
        if (projection[k] === 1 && k in doc) copy[k] = doc[k];
      }
    } else {
      for (const [k, val] of Object.entries(doc)) {
        if (projection[k] === 0) continue;
        copy[k] = val;
      }
    }
    return copy;
  }

  return {
    async command() {
      return { ok: 1 };
    },
    collection(name) {
      const list = getStore(name);
      return {
        async createIndex() {
          return 'ok';
        },
        async findOne(query = {}, options = {}) {
          const found = list.find((d) => matches(d, query));
          return found ? applyProjection(found, options.projection) : null;
        },
        find(query = {}, options = {}) {
          let results = list.filter((d) => matches(d, query)).map((d) => applyProjection(d, options.projection));
          return {
            sort(spec) {
              const [[field, dir]] = Object.entries(spec);
              results.sort((a, b) =>
                dir < 0
                  ? String(b[field] ?? '').localeCompare(String(a[field] ?? ''))
                  : String(a[field] ?? '').localeCompare(String(b[field] ?? ''))
              );
              return this;
            },
            async toArray() {
              return results;
            },
          };
        },
        async countDocuments(query = {}) {
          return list.filter((d) => matches(d, query)).length;
        },
        async insertOne(doc) {
          list.push(structuredClone(doc));
          return { insertedId: doc.id || doc._id };
        },
        async updateOne(query, update, options = {}) {
          const idx = list.findIndex((d) => matches(d, query));
          if (idx === -1) {
            if (options.upsert && update.$setOnInsert) {
              list.push(structuredClone(update.$setOnInsert));
              return { matchedCount: 0, upsertedCount: 1 };
            }
            return { matchedCount: 0, modifiedCount: 0 };
          }
          if (update.$set) {
            Object.assign(list[idx], structuredClone(update.$set));
          }
          return { matchedCount: 1, modifiedCount: 1 };
        },
        async deleteOne(query) {
          const idx = list.findIndex((d) => matches(d, query));
          if (idx >= 0) {
            list.splice(idx, 1);
            return { deletedCount: 1 };
          }
          return { deletedCount: 0 };
        },
        async deleteMany(query) {
          let count = 0;
          for (let i = list.length - 1; i >= 0; i--) {
            if (matches(list[i], query)) {
              list.splice(i, 1);
              count++;
            }
          }
          return { deletedCount: count };
        },
      };
    },
  };
}

async function request(baseUrl, path, { method = 'GET', body, cookie } = {}) {
  const headers = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (cookie) headers['Cookie'] = cookie;

  const res = await fetch(baseUrl + path, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });

  const setCookie = res.headers.get('set-cookie');
  const nextCookie = setCookie ? setCookie.split(';')[0] : cookie;
  const buf = Buffer.from(await res.arrayBuffer());
  const ct = res.headers.get('content-type') || '';
  const data = ct.includes('application/json') ? JSON.parse(buf.toString('utf8')) : buf;
  return { status: res.status, headers: res.headers, data, cookie: nextCookie };
}

async function run() {
  setDbForTesting(createMemoryDb());

  const server = http.createServer((req, res) => apiHandler(req, res));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    // 1. Config & Health
    const cfg = await request(baseUrl, '/api/config');
    assert.strictEqual(cfg.status, 200);
    assert.strictEqual(cfg.data.totalQuestions, QUESTIONS.length);
    assert.strictEqual(cfg.data.totalTests, Math.ceil(QUESTIONS.length / 25));

    const health = await request(baseUrl, '/api/health');
    assert.strictEqual(health.status, 200);
    assert.strictEqual(health.data.ok, true);

    // 2. Register student
    const reg = await request(baseUrl, '/api/register', {
      method: 'POST',
      body: {
        name: 'Test Student',
        email: 'student@example.com',
        phone: '9876543210',
        batch: 'Batch A',
        password: 'password123',
      },
    });
    assert.strictEqual(reg.status, 200);
    let studentCookie = reg.cookie;
    assert(studentCookie && studentCookie.startsWith('saa_c03_session='));

    // Duplicate email rejected
    const dup = await request(baseUrl, '/api/register', {
      method: 'POST',
      body: {
        name: 'Dup',
        email: 'student@example.com',
        phone: '9876543210',
        password: 'password123',
      },
    });
    assert.strictEqual(dup.status, 409);

    // 3. Start test 1 & verify answers/explanations are NOT leaked in paper
    const start = await request(baseUrl, '/api/tests/1/start', {
      method: 'POST',
      cookie: studentCookie,
    });
    assert.strictEqual(start.status, 200);
    const attemptId = start.data.attemptId;

    const paper = await request(baseUrl, `/api/attempts/${attemptId}/paper`, {
      cookie: studentCookie,
    });
    assert.strictEqual(paper.status, 200);
    assert.strictEqual(paper.data.questions.length, 25);
    assert.strictEqual(paper.data.questions[0].a, undefined, 'Answer key must not leak in paper');
    assert.strictEqual(paper.data.questions[0].e, undefined, 'Explanation must not leak in paper');

    // Answer the first question correctly and submit
    const firstQ = QUESTIONS.find((q) => q.id === paper.data.questions[0].id);
    const save = await request(baseUrl, `/api/attempts/${attemptId}/save`, {
      method: 'POST',
      cookie: studentCookie,
      body: { answers: { [firstQ.id]: firstQ.a }, marked: [firstQ.id] },
    });
    assert.strictEqual(save.status, 200);

    const submit = await request(baseUrl, `/api/attempts/${attemptId}/submit`, {
      method: 'POST',
      cookie: studentCookie,
      body: { answers: { [firstQ.id]: firstQ.a } },
    });
    assert.strictEqual(submit.status, 200);

    const result = await request(baseUrl, `/api/attempts/${attemptId}/result`, {
      cookie: studentCookie,
    });
    assert.strictEqual(result.status, 200);
    assert.strictEqual(result.data.correct, 1);
    assert.strictEqual(result.data.score, 2);

    // 4. Student cannot access admin Excel export
    const forbidden = await request(baseUrl, '/api/admin/export-excel', {
      cookie: studentCookie,
    });
    assert.strictEqual(forbidden.status, 403);

    // 5. Admin login + dashboard data + Excel (.xlsx) extraction
    const adminLogin = await request(baseUrl, '/api/admin/login', {
      method: 'POST',
      body: {
        username: process.env.ADMIN_USER || 'admin',
        password: process.env.ADMIN_PASS || 'admin@123',
      },
    });
    assert.strictEqual(adminLogin.status, 200);
    const adminCookie = adminLogin.cookie;

    const adminData = await request(baseUrl, '/api/admin/data', { cookie: adminCookie });
    assert.strictEqual(adminData.status, 200);
    assert.strictEqual(adminData.data.students.length, 1);
    assert.strictEqual(adminData.data.attempts.length, 1);

    const excelRes = await request(baseUrl, '/api/admin/export-excel', { cookie: adminCookie });
    assert.strictEqual(excelRes.status, 200);
    assert(
      excelRes.headers
        .get('content-type')
        .includes('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
    );

    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(excelRes.data);
    assert.deepStrictEqual(
      wb.worksheets.map((ws) => ws.name),
      ['Students Summary', 'All Attempts', 'Test-wise Summary', 'Date-wise Summary']
    );
    const stuSheet = wb.getWorksheet('Students Summary');
    assert.strictEqual(stuSheet.getRow(2).getCell(2).value, 'Test Student');
    assert.strictEqual(stuSheet.getRow(2).getCell(3).value, 'student@example.com');

    const attSheet = wb.getWorksheet('All Attempts');
    assert.strictEqual(attSheet.getRow(2).getCell(4).value, 'Test Student');
    assert.strictEqual(attSheet.getRow(2).getCell(10).value, 2);

    // 6. Backup & Admin password update
    const backup = await request(baseUrl, '/api/admin/backup', { cookie: adminCookie });
    assert.strictEqual(backup.status, 200);
    assert.strictEqual(backup.data.app, 'saa-c03-exam');
    assert.strictEqual(backup.data.users.length, 1);

    console.log('All API + MongoDB + Excel export tests passed!');
  } finally {
    server.close();
    setDbForTesting(null);
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
