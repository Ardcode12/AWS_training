const ExcelJS = require('exceljs');

const IST_DATE = (iso) => new Date(iso).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
const IST_TIME = (iso) =>
  new Date(iso).toLocaleTimeString('en-IN', {
    timeZone: 'Asia/Kolkata',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
const IST_DATETIME = (iso) =>
  new Date(iso).toLocaleString('en-IN', {
    timeZone: 'Asia/Kolkata',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
const formatDur = (sec) => {
  const s = Math.max(0, Math.round(sec || 0));
  return `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, '0')}s`;
};

function styleSheet(sheet) {
  sheet.views = [{ state: 'frozen', ySplit: 1 }];
  const header = sheet.getRow(1);
  header.font = { bold: true, color: { argb: 'FFFFFFFF' }, size: 11 };
  header.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1E3A8A' } };
  header.alignment = { vertical: 'middle', horizontal: 'left' };
  header.height = 24;

  sheet.columns.forEach((col) => {
    let max = String(col.header || '').length;
    col.eachCell({ includeEmpty: false }, (cell, rowNum) => {
      if (rowNum === 1) return;
      const len = String(cell.value ?? '').length;
      if (len > max) max = len;
    });
    col.width = Math.min(Math.max(max + 4, 12), 40);
  });
}

/**
 * Generates an Excel (.xlsx) buffer containing Student Summaries, All Attempts,
 * Test-wise Summaries, and Date-wise Summaries.
 */
async function buildStudentRecordsWorkbook({ students, attempts, tests, marksPerQ }) {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'AWS SAA-C03 Online Test';
  wb.created = new Date();

  const stuMap = new Map(students.map((s) => [s.id, s]));
  const sortedAttempts = [...attempts].sort((a, b) =>
    String(b.submittedAt || '').localeCompare(String(a.submittedAt || ''))
  );

  // Sheet 1: All Students Summary
  const studentsSheet = wb.addWorksheet('Students Summary');
  studentsSheet.columns = [
    { header: '#', key: 'idx' },
    { header: 'Student Name', key: 'name' },
    { header: 'Email', key: 'email' },
    { header: 'Mobile', key: 'phone' },
    { header: 'Batch / College', key: 'batch' },
    { header: 'Registered On', key: 'registeredOn' },
    { header: 'Unique Tests Taken', key: 'testsTaken' },
    { header: 'Total Attempts', key: 'totalAttempts' },
    { header: 'Average %', key: 'avgPct' },
    { header: 'Best %', key: 'bestPct' },
    { header: 'Last Attempt', key: 'lastAttempt' },
  ];

  students.forEach((s, i) => {
    const list = sortedAttempts.filter((a) => a.userId === s.id);
    const uniqueTests = new Set(list.map((a) => a.test)).size;
    const avgPct = list.length
      ? Math.round((list.reduce((sum, a) => sum + (a.pct || 0), 0) / list.length) * 10) / 10
      : null;
    const bestPct = list.length ? Math.max(...list.map((a) => a.pct || 0)) : null;

    studentsSheet.addRow({
      idx: i + 1,
      name: s.name || '',
      email: s.email || '',
      phone: s.phone || '',
      batch: s.batch || '-',
      registeredOn: s.createdAt ? IST_DATETIME(s.createdAt) : '',
      testsTaken: uniqueTests,
      totalAttempts: list.length,
      avgPct: avgPct !== null ? avgPct : '-',
      bestPct: bestPct !== null ? bestPct : '-',
      lastAttempt: list[0]?.submittedAt ? IST_DATETIME(list[0].submittedAt) : '-',
    });
  });
  styleSheet(studentsSheet);

  // Sheet 2: All Test Attempts
  const attemptsSheet = wb.addWorksheet('All Attempts');
  attemptsSheet.columns = [
    { header: '#', key: 'idx' },
    { header: 'Date', key: 'date' },
    { header: 'Time (IST)', key: 'time' },
    { header: 'Student Name', key: 'name' },
    { header: 'Email', key: 'email' },
    { header: 'Mobile', key: 'phone' },
    { header: 'Batch / College', key: 'batch' },
    { header: 'Test', key: 'test' },
    { header: 'Attempt No', key: 'attemptNo' },
    { header: 'Score', key: 'score' },
    { header: 'Total Marks', key: 'total' },
    { header: 'Percentage (%)', key: 'pct' },
    { header: 'Correct', key: 'correct' },
    { header: 'Wrong', key: 'wrong' },
    { header: 'Not Answered', key: 'skipped' },
    { header: 'Time Taken', key: 'timeTaken' },
    { header: 'Auto Submitted', key: 'auto' },
  ];

  sortedAttempts.forEach((a, i) => {
    const s = stuMap.get(a.userId) || {};
    attemptsSheet.addRow({
      idx: i + 1,
      date: a.submittedAt ? IST_DATE(a.submittedAt) : '',
      time: a.submittedAt ? IST_TIME(a.submittedAt) : '',
      name: s.name || '(deleted)',
      email: s.email || '',
      phone: s.phone || '',
      batch: s.batch || '-',
      test: `Test ${a.test}`,
      attemptNo: a.attemptNo,
      score: a.score,
      total: a.total,
      pct: a.pct,
      correct: a.correct,
      wrong: a.wrong,
      skipped: a.skipped,
      timeTaken: formatDur(a.timeTaken),
      auto: a.auto ? 'Yes' : 'No',
    });
  });
  styleSheet(attemptsSheet);

  // Sheet 3: Test-wise Summary
  const testsSheet = wb.addWorksheet('Test-wise Summary');
  testsSheet.columns = [
    { header: 'Test', key: 'test' },
    { header: 'Questions', key: 'questions' },
    { header: 'Total Marks', key: 'totalMarks' },
    { header: 'Students Wrote', key: 'studentsWrote' },
    { header: 'Attempts', key: 'attempts' },
    { header: 'Average %', key: 'avgPct' },
    { header: 'Highest Score', key: 'highest' },
    { header: 'Lowest Score', key: 'lowest' },
  ];

  const byTest = new Map();
  for (const a of sortedAttempts) {
    if (!byTest.has(a.test)) byTest.set(a.test, []);
    byTest.get(a.test).push(a);
  }
  for (const t of tests) {
    const list = byTest.get(t.no) || [];
    testsSheet.addRow({
      test: `Test ${t.no}`,
      questions: t.count,
      totalMarks: t.count * marksPerQ,
      studentsWrote: new Set(list.map((a) => a.userId)).size,
      attempts: list.length,
      avgPct: list.length
        ? Math.round((list.reduce((sum, a) => sum + (a.pct || 0), 0) / list.length) * 10) / 10
        : '-',
      highest: list.length ? Math.max(...list.map((a) => a.score)) : '-',
      lowest: list.length ? Math.min(...list.map((a) => a.score)) : '-',
    });
  }
  styleSheet(testsSheet);

  // Sheet 4: Date-wise Summary
  const dailySheet = wb.addWorksheet('Date-wise Summary');
  dailySheet.columns = [
    { header: 'Date', key: 'date' },
    { header: 'Students Wrote', key: 'studentsWrote' },
    { header: 'Tests Submitted', key: 'submitted' },
    { header: 'Average %', key: 'avgPct' },
    { header: 'Highest Score', key: 'highest' },
    { header: 'Lowest Score', key: 'lowest' },
  ];

  const byDate = new Map();
  for (const a of sortedAttempts) {
    if (!a.submittedAt) continue;
    const k = IST_DATE(a.submittedAt);
    if (!byDate.has(k)) byDate.set(k, []);
    byDate.get(k).push(a);
  }
  for (const k of [...byDate.keys()].sort().reverse()) {
    const list = byDate.get(k);
    dailySheet.addRow({
      date: k,
      studentsWrote: new Set(list.map((a) => a.userId)).size,
      submitted: list.length,
      avgPct: Math.round((list.reduce((sum, a) => sum + (a.pct || 0), 0) / list.length) * 10) / 10,
      highest: Math.max(...list.map((a) => a.score)),
      lowest: Math.min(...list.map((a) => a.score)),
    });
  }
  styleSheet(dailySheet);

  return wb.xlsx.writeBuffer();
}

module.exports = { buildStudentRecordsWorkbook, IST_DATE };
