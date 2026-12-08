const fs = require('fs');
const path = require('path');

const SETTINGS = {
  perTest: 25,
  marksPerQ: 2,
  secPerQ: 60,
  graceSec: 10,
};

const QUESTIONS = JSON.parse(
  fs.readFileSync(path.join(__dirname, '..', 'data', 'questions.json'), 'utf8')
);
const QMAP = new Map(QUESTIONS.map((q) => [q.id, q]));

const TESTS = [];
for (let i = 0; i < QUESTIONS.length; i += SETTINGS.perTest) {
  TESTS.push({
    no: TESTS.length + 1,
    qids: QUESTIONS.slice(i, i + SETTINGS.perTest).map((q) => q.id),
  });
}

const sameSet = (a, b) =>
  a.length === b.length && [...a].sort((x, y) => x - y).join() === [...b].sort((x, y) => x - y).join();

const pctOf = (score, total) => (total ? Math.round((score * 1000) / total) / 10 : 0);

function cleanAnswers(attempt, answers) {
  const out = {};
  if (!answers || typeof answers !== 'object') return out;
  for (const id of attempt.qids) {
    const v = answers[id];
    const q = QMAP.get(id);
    if (!q || !Array.isArray(v)) continue;
    const cleaned = [
      ...new Set(
        v.map(Number).filter((n) => Number.isInteger(n) && n >= 0 && n < q.o.length)
      ),
    ].slice(0, q.a.length);
    if (cleaned.length) out[id] = cleaned.sort((x, y) => x - y);
  }
  return out;
}

function finalizeAttempt(attempt, answers, auto) {
  if (attempt.status === 'submitted') return attempt;
  if (answers) attempt.answers = cleanAnswers(attempt, answers);

  let correct = 0;
  let wrong = 0;
  let skipped = 0;
  for (const id of attempt.qids) {
    const q = QMAP.get(id);
    const sel = attempt.answers[id] || [];
    if (!sel.length) skipped++;
    else if (q && sameSet(sel, q.a)) correct++;
    else wrong++;
  }

  const now = Date.now();
  const end = Math.min(now, new Date(attempt.deadline).getTime());
  const score = correct * SETTINGS.marksPerQ;
  const total = attempt.qids.length * SETTINGS.marksPerQ;

  Object.assign(attempt, {
    status: 'submitted',
    submittedAt: new Date(now).toISOString(),
    auto: Boolean(auto),
    correct,
    wrong,
    skipped,
    score,
    total,
    timeTaken: Math.max(0, Math.round((end - new Date(attempt.startedAt).getTime()) / 1000)),
    pct: pctOf(score, total),
  });
  return attempt;
}

async function sweepExpiredAttempts(db, filter = {}) {
  const cutoffIso = new Date(Date.now() - SETTINGS.graceSec * 1000).toISOString();
  const expired = await db
    .collection('attempts')
    .find({ ...filter, status: 'in_progress', deadline: { $lt: cutoffIso } })
    .toArray();

  if (!expired.length) return;
  for (const at of expired) {
    finalizeAttempt(at, null, true);
    await db.collection('attempts').updateOne(
      { id: at.id, status: 'in_progress' },
      {
        $set: {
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
  }
}

const summarizeAttempt = (a) => ({
  id: a.id,
  userId: a.userId,
  test: a.test,
  attemptNo: a.attemptNo,
  startedAt: a.startedAt,
  submittedAt: a.submittedAt,
  score: a.score,
  total: a.total,
  pct: a.pct,
  correct: a.correct,
  wrong: a.wrong,
  skipped: a.skipped,
  count: a.qids.length,
  timeTaken: a.timeTaken,
  auto: a.auto,
});

module.exports = {
  SETTINGS,
  QUESTIONS,
  QMAP,
  TESTS,
  sameSet,
  cleanAnswers,
  finalizeAttempt,
  sweepExpiredAttempts,
  summarizeAttempt,
};
