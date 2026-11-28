/**
 * testExamEntry.js — Phase 6 Task 2 Focused Test Suite
 *
 * Tests the exam entry and attempt creation flow end-to-end using
 * mocked Express req/res objects and mocked Mongoose models.
 *
 * Coverage:
 *  1. getPublicInfo — valid quiz, draft quiz, missing quiz, invalid ID, upcoming quiz
 *  2. verifyStart — identity failures (unknown USN, name mismatch, inactive account, suspended account, missing fields)
 *  3. verifyStart — whitespace/case-insensitive name normalization
 *  4. verifyStart — quiz not found, quiz not published
 *  5. verifyStart — availability window (before startTime, after endTime) and quota enforcement (maxAttempts)
 *  6. verifyStart — new attempt: attemptNumber=1, submissionReason=null, status=in-progress, token issued
 *  7. verifyStart — attempt numbering (max + 1)
 *  8. verifyStart — resumption: resumed=true, question/answer preservation, fresh token
 *  9. verifyStart — resumption: past quiz.endTime but within examExpiresAt
 * 10. verifyStart — resumption: expired attempt is evaluated and finalized with timer-expiry, returns 403
 * 11. verifyStart — resumption: within grace period past examExpiresAt returns remainingSeconds=0
 * 12. verifyStart — concurrency / duplicate-key recovery (error code 11000 resumes active attempt)
 * 13. Answer-key quarantine: deep scan verifying correctOptionId is absent from all student responses
 */

const mongoose = require('mongoose');
const { getPublicInfo, verifyStart } = require('../controllers/examController');
const { Quiz, Question, Attempt, User } = require('../models');
const { calculateExamExpiry } = require('../utils/examToken');

let passed = 0;
let failed = 0;

function assert(condition, message) {
  if (condition) {
    console.log(`  ✅ PASS: ${message}`);
    passed++;
  } else {
    console.error(`  ❌ FAIL: ${message}`);
    failed++;
  }
}

// ── Mock Query Helper ─────────────────────────────────────────────────────────

function createQueryMock(result) {
  const p = Promise.resolve(result);
  p.lean = () => createQueryMock(result);
  p.select = () => p;
  p.exec = () => Promise.resolve(result);
  return p;
}

// ── Mock Express req / res ───────────────────────────────────────────────────

function mockRes() {
  const res = {
    _code: 200,
    _body: null,
    status(code) { this._code = code; return this; },
    json(data) { this._body = data; return this; },
  };
  return res;
}

function mockReq({ params = {}, body = {}, headers = {} } = {}) {
  return { params, body, headers };
}

/**
 * Deep-search an object for a key — used to verify correctOptionId never leaks.
 */
function containsKey(obj, key) {
  if (typeof obj !== 'object' || obj === null) return false;
  for (const k of Object.keys(obj)) {
    if (k === key) return true;
    if (containsKey(obj[k], key)) return true;
  }
  if (Array.isArray(obj)) {
    for (const item of obj) {
      if (containsKey(item, key)) return true;
    }
  }
  return false;
}

// ── Shared Fixtures ───────────────────────────────────────────────────────────

const NOW = new Date();
const MOCK_QUIZ_ID = new mongoose.Types.ObjectId();
const MOCK_STUDENT_ID = new mongoose.Types.ObjectId();
const MOCK_Q1_ID = new mongoose.Types.ObjectId();
const MOCK_Q2_ID = new mongoose.Types.ObjectId();

const MOCK_QUIZ = {
  _id: MOCK_QUIZ_ID,
  title: 'Physics Mid-Term',
  description: 'Wave optics and thermodynamics',
  duration: 60,
  totalMarks: 10,
  questionsPerStudent: 0,
  startTime: new Date(NOW.getTime() - 10 * 60 * 1000),   // 10 min ago
  endTime: new Date(NOW.getTime() + 50 * 60 * 1000),     // 50 min from now
  maxAttempts: 2,
  status: 'published',
  randomizeQuestions: false,
  randomizeOptions: false,
};

const MOCK_STUDENT = {
  _id: MOCK_STUDENT_ID,
  name: 'Alice Doe',
  usn: 'CS001',
  role: 'student',
  accountStatus: 'active',
  toJSON() { return { ...this }; },
};

const MOCK_QUESTIONS = [
  {
    _id: MOCK_Q1_ID,
    quizId: MOCK_QUIZ_ID,
    questionText: 'What is the speed of light?',
    questionType: 'multiple-choice',
    marks: 5,
    options: [
      { optionId: 'opt_1', text: '3×10⁸ m/s' },
      { optionId: 'opt_2', text: '3×10⁶ m/s' },
    ],
    correctOptionId: 'opt_1',  // must NEVER reach client
  },
  {
    _id: MOCK_Q2_ID,
    quizId: MOCK_QUIZ_ID,
    questionText: 'What is absolute zero?',
    questionType: 'multiple-choice',
    marks: 5,
    options: [
      { optionId: 'opt_a', text: '0 K' },
      { optionId: 'opt_b', text: '273 K' },
    ],
    correctOptionId: 'opt_a',  // must NEVER reach client
  },
];

// ── Setup Base Mocks ──────────────────────────────────────────────────────────

function setupBaseMocks({
  quizOverride = undefined,
  studentOverride = undefined,
  questionsOverride = undefined,
  existingAttempts = [],
} = {}) {
  const quiz = quizOverride !== undefined ? quizOverride : MOCK_QUIZ;
  const student = studentOverride !== undefined ? studentOverride : MOCK_STUDENT;
  const questions = questionsOverride !== undefined ? questionsOverride : MOCK_QUESTIONS;

  Quiz.findById = (id) => {
    if (!quiz) return createQueryMock(null);
    if (!id || (quiz._id && quiz._id.toString() === id.toString())) {
      return createQueryMock({ ...quiz });
    }
    return createQueryMock(null);
  };

  User.findOne = async (query) => {
    if (!student) return null;
    if (query.usn && query.usn !== student.usn) return null;
    if (query.role && query.role !== student.role) return null;
    return student;
  };

  Question.find = () => createQueryMock(questions);

  Attempt.find = async () => existingAttempts;
  Attempt.findOne = (query) => {
    const found = existingAttempts.find((a) => {
      if (query.status && a.status !== query.status) return false;
      if (query.studentId && a.studentId.toString() !== query.studentId.toString()) return false;
      if (query.quizId && a.quizId.toString() !== query.quizId.toString()) return false;
      return true;
    }) || null;
    return createQueryMock(found);
  };
  Attempt.findById = (id) => {
    const found = existingAttempts.find((a) => a._id.toString() === id.toString()) || null;
    return createQueryMock(found);
  };
  Attempt.findByIdAndUpdate = async () => ({});
  Attempt.findOneAndUpdate = (query, update) => {
    return createQueryMock(null);
  };

  // Default Attempt save — returns this
  Attempt.prototype.save = async function () { return this; };
}

// ── Section 1: getPublicInfo ─────────────────────────────────────────────────

async function testPublicInfo() {
  console.log('\n🔹 1. GET /api/exams/:quizId/public-info');

  // 1.1 Valid published quiz
  {
    setupBaseMocks();
    const req = mockReq({ params: { quizId: MOCK_QUIZ_ID.toString() } });
    const res = mockRes();
    await getPublicInfo(req, res);
    assert(res._code === 200, 'Valid published quiz returns HTTP 200');
    assert(res._body && res._body.success === true, 'Response success=true');
    assert(res._body.data.title === MOCK_QUIZ.title, 'Returns quiz title');
    assert(res._body.data.isOpen === true, 'isOpen reflects current time within window');
    assert(res._body.data.isUpcoming === false, 'isUpcoming is false for open quiz');
    assert(res._body.data.isClosed === false, 'isClosed is false for open quiz');
    // Answer-key quarantine
    assert(!containsKey(res._body, 'correctOptionId'), 'correctOptionId absent from public-info response');
    assert(!containsKey(res._body, 'questions'), 'questions array absent from public-info response');
  }

  // 1.2 Draft quiz
  {
    setupBaseMocks({ quizOverride: { ...MOCK_QUIZ, status: 'draft' } });
    const req = mockReq({ params: { quizId: MOCK_QUIZ_ID.toString() } });
    const res = mockRes();
    await getPublicInfo(req, res);
    assert(res._code === 403, 'Draft quiz returns HTTP 403');
  }

  // 1.3 Quiz not found
  {
    setupBaseMocks({ quizOverride: null });
    const req = mockReq({ params: { quizId: MOCK_QUIZ_ID.toString() } });
    const res = mockRes();
    await getPublicInfo(req, res);
    assert(res._code === 404, 'Missing quiz returns HTTP 404');
  }

  // 1.4 Invalid quizId format
  {
    const req = mockReq({ params: { quizId: 'not-a-valid-id' } });
    const res = mockRes();
    await getPublicInfo(req, res);
    assert(res._code === 400, 'Invalid quizId format returns HTTP 400');
  }

  // 1.5 Upcoming quiz
  {
    const upcomingQuiz = {
      ...MOCK_QUIZ,
      startTime: new Date(NOW.getTime() + 60 * 60 * 1000),
      endTime: new Date(NOW.getTime() + 2 * 60 * 60 * 1000),
    };
    setupBaseMocks({ quizOverride: upcomingQuiz });
    const req = mockReq({ params: { quizId: MOCK_QUIZ_ID.toString() } });
    const res = mockRes();
    await getPublicInfo(req, res);
    assert(res._code === 200, 'Upcoming quiz returns 200 (still published)');
    assert(res._body.data.isOpen === false, 'isOpen is false for upcoming quiz');
    assert(res._body.data.isUpcoming === true, 'isUpcoming is true for upcoming quiz');
  }
}

// ── Section 2: Identity Verification ────────────────────────────────────────

async function testIdentityVerification() {
  console.log('\n🔹 2. Identity Verification (Anti-Enumeration)');

  // 2.1 Unknown USN
  {
    setupBaseMocks({ studentOverride: null });
    const req = mockReq({
      params: { quizId: MOCK_QUIZ_ID.toString() },
      body: { usn: 'UNKNOWN001', studentName: 'Alice Doe' },
    });
    const res = mockRes();
    await verifyStart(req, res);
    assert(res._code === 401, 'Unknown USN returns HTTP 401');
    assert(res._body.message === 'Invalid USN or student name', 'Returns generic identity failure message');
  }

  // 2.2 Name mismatch
  {
    setupBaseMocks();
    const req = mockReq({
      params: { quizId: MOCK_QUIZ_ID.toString() },
      body: { usn: 'CS001', studentName: 'Wrong Name' },
    });
    const res = mockRes();
    await verifyStart(req, res);
    assert(res._code === 401, 'Name mismatch returns HTTP 401');
    assert(res._body.message === 'Invalid USN or student name', 'Returns same generic message for name mismatch');
  }

  // 2.3 Inactive student account
  {
    setupBaseMocks({ studentOverride: { ...MOCK_STUDENT, accountStatus: 'inactive' } });
    const req = mockReq({
      params: { quizId: MOCK_QUIZ_ID.toString() },
      body: { usn: 'CS001', studentName: 'Alice Doe' },
    });
    const res = mockRes();
    await verifyStart(req, res);
    assert(res._code === 401, 'Inactive student account returns HTTP 401');
    assert(res._body.message === 'Invalid USN or student name', 'Inactive account reveals nothing about USN existence');
  }

  // 2.4 Suspended account
  {
    setupBaseMocks({ studentOverride: { ...MOCK_STUDENT, accountStatus: 'suspended' } });
    const req = mockReq({
      params: { quizId: MOCK_QUIZ_ID.toString() },
      body: { usn: 'CS001', studentName: 'Alice Doe' },
    });
    const res = mockRes();
    await verifyStart(req, res);
    assert(res._code === 401, 'Suspended account returns HTTP 401');
  }

  // 2.5 Case-insensitive and whitespace-normalized name match
  {
    setupBaseMocks();
    const req = mockReq({
      params: { quizId: MOCK_QUIZ_ID.toString() },
      body: { usn: 'CS001', studentName: '  ALICE   DOE  ' }, // excess whitespace and caps
    });
    const res = mockRes();
    await verifyStart(req, res);
    assert(res._code !== 401, 'Whitespace/case-insensitive name normalization allows entry');
  }

  // 2.6 Missing USN field
  {
    const req = mockReq({
      params: { quizId: MOCK_QUIZ_ID.toString() },
      body: { studentName: 'Alice Doe' },
    });
    const res = mockRes();
    await verifyStart(req, res);
    assert(res._code === 400, 'Missing USN returns HTTP 400');
  }

  // 2.7 Missing studentName field
  {
    const req = mockReq({
      params: { quizId: MOCK_QUIZ_ID.toString() },
      body: { usn: 'CS001' },
    });
    const res = mockRes();
    await verifyStart(req, res);
    assert(res._code === 400, 'Missing studentName returns HTTP 400');
  }
}

// ── Section 3: Quiz Checks ───────────────────────────────────────────────────

async function testQuizChecks() {
  console.log('\n🔹 3. Quiz Existence and Publication Checks');

  // 3.1 Quiz not found
  {
    setupBaseMocks({ quizOverride: null });
    const req = mockReq({
      params: { quizId: MOCK_QUIZ_ID.toString() },
      body: { usn: 'CS001', studentName: 'Alice Doe' },
    });
    const res = mockRes();
    await verifyStart(req, res);
    assert(res._code === 404, 'Missing quiz returns HTTP 404 after identity passes');
  }

  // 3.2 Draft quiz
  {
    setupBaseMocks({ quizOverride: { ...MOCK_QUIZ, status: 'draft' } });
    const req = mockReq({
      params: { quizId: MOCK_QUIZ_ID.toString() },
      body: { usn: 'CS001', studentName: 'Alice Doe' },
    });
    const res = mockRes();
    await verifyStart(req, res);
    assert(res._code === 403, 'Draft quiz returns HTTP 403');
  }
}

// ── Section 4: Availability Window and Quota ─────────────────────────────────

async function testAvailabilityAndQuota() {
  console.log('\n🔹 4. Availability Window and Quota Enforcement');

  // 4.1 Before startTime
  {
    const futureQuiz = {
      ...MOCK_QUIZ,
      startTime: new Date(NOW.getTime() + 60 * 60 * 1000),
      endTime: new Date(NOW.getTime() + 2 * 60 * 60 * 1000),
    };
    setupBaseMocks({ quizOverride: futureQuiz, existingAttempts: [] });
    const req = mockReq({
      params: { quizId: MOCK_QUIZ_ID.toString() },
      body: { usn: 'CS001', studentName: 'Alice Doe' },
    });
    const res = mockRes();
    await verifyStart(req, res);
    assert(res._code === 403, 'Before startTime returns HTTP 403 for new attempt');
  }

  // 4.2 After endTime
  {
    const pastQuiz = {
      ...MOCK_QUIZ,
      startTime: new Date(NOW.getTime() - 2 * 60 * 60 * 1000),
      endTime: new Date(NOW.getTime() - 60 * 60 * 1000),
    };
    setupBaseMocks({ quizOverride: pastQuiz, existingAttempts: [] });
    const req = mockReq({
      params: { quizId: MOCK_QUIZ_ID.toString() },
      body: { usn: 'CS001', studentName: 'Alice Doe' },
    });
    const res = mockRes();
    await verifyStart(req, res);
    assert(res._code === 403, 'After endTime returns HTTP 403 for new attempt');
  }

  // 4.3 maxAttempts reached (by count)
  {
    const maxedAttempts = [
      { _id: new mongoose.Types.ObjectId(), studentId: MOCK_STUDENT_ID, quizId: MOCK_QUIZ_ID, attemptNumber: 1, status: 'completed' },
      { _id: new mongoose.Types.ObjectId(), studentId: MOCK_STUDENT_ID, quizId: MOCK_QUIZ_ID, attemptNumber: 2, status: 'completed' },
    ];
    setupBaseMocks({ existingAttempts: maxedAttempts });
    const req = mockReq({
      params: { quizId: MOCK_QUIZ_ID.toString() },
      body: { usn: 'CS001', studentName: 'Alice Doe' },
    });
    const res = mockRes();
    await verifyStart(req, res);
    assert(res._code === 403, 'Exceeded maxAttempts returns HTTP 403');
    assert(
      res._body.message.toLowerCase().includes('maximum attempt'),
      'Quota message indicates maximum attempt limit'
    );
  }
}

// ── Section 5: New Attempt Creation ─────────────────────────────────────────

async function testNewAttemptCreation() {
  console.log('\n🔹 5. New Attempt Creation');

  let savedAttempt = null;

  setupBaseMocks({ existingAttempts: [] });
  Attempt.prototype.save = async function () {
    savedAttempt = this;
    return this;
  };

  const req = mockReq({
    params: { quizId: MOCK_QUIZ_ID.toString() },
    body: { usn: 'CS001', studentName: 'Alice Doe' },
  });
  const res = mockRes();
  await verifyStart(req, res);

  assert(res._code === 201, 'New attempt creation returns HTTP 201');
  assert(res._body.success === true, 'Response success=true');
  assert(res._body.resumed === false, 'resumed=false for new attempt');
  assert(res._body.attemptId !== undefined, 'Response includes attemptId');
  assert(res._body.sessionToken !== undefined, 'Response includes sessionToken');
  assert(res._body.expiresAt !== undefined, 'Response includes expiresAt');
  assert(typeof res._body.remainingSeconds === 'number', 'Response includes remainingSeconds');
  assert(Array.isArray(res._body.questions), 'Response includes questions array');
  assert(Array.isArray(res._body.submittedAnswers), 'Response includes submittedAnswers array');
  assert(res._body.submittedAnswers.length === 0, 'submittedAnswers is empty for new attempt');

  // submissionReason must be null for new in-progress attempts
  assert(savedAttempt !== null, 'Attempt was saved');
  assert(savedAttempt.submissionReason === null, 'submissionReason is null for new attempt (never student-submit)');
  assert(savedAttempt.status === 'in-progress', 'status is in-progress for new attempt');

  // Attempt numbering: first attempt should be 1
  assert(savedAttempt.attemptNumber === 1, 'First attempt has attemptNumber=1');

  // Answer-key quarantine
  assert(!containsKey(res._body, 'correctOptionId'), 'correctOptionId absent from new attempt response');
}

// ── Section 6: Attempt Numbering ─────────────────────────────────────────────

async function testAttemptNumbering() {
  console.log('\n🔹 6. Attempt Numbering');

  let savedAttempt = null;
  const previousAttempts = [
    { _id: new mongoose.Types.ObjectId(), studentId: MOCK_STUDENT_ID, quizId: MOCK_QUIZ_ID, attemptNumber: 1, status: 'completed' },
  ];

  setupBaseMocks({ existingAttempts: previousAttempts });
  Attempt.prototype.save = async function () {
    savedAttempt = this;
    return this;
  };

  const req = mockReq({
    params: { quizId: MOCK_QUIZ_ID.toString() },
    body: { usn: 'CS001', studentName: 'Alice Doe' },
  });
  const res = mockRes();
  await verifyStart(req, res);

  assert(res._code === 201, 'Second attempt creation succeeds within maxAttempts');
  assert(savedAttempt && savedAttempt.attemptNumber === 2, 'Second attempt has attemptNumber=2 (max+1)');
}

// ── Section 7: Resumption ────────────────────────────────────────────────────

async function testResumption() {
  console.log('\n🔹 7. Resumption of In-Progress Attempt');

  const startTime = new Date(NOW.getTime() - 5 * 60 * 1000); // 5 min ago

  const activeAttempt = {
    _id: new mongoose.Types.ObjectId(),
    studentId: MOCK_STUDENT_ID,
    quizId: MOCK_QUIZ_ID,
    attemptNumber: 1,
    status: 'in-progress',
    startTime,
    assignedQuestionOrder: [MOCK_Q1_ID, MOCK_Q2_ID],
    assignedOptionOrder: [
      { questionId: MOCK_Q1_ID, shuffledOptionIds: ['opt_1', 'opt_2'] },
      { questionId: MOCK_Q2_ID, shuffledOptionIds: ['opt_a', 'opt_b'] },
    ],
    submittedAnswers: [
      { questionId: MOCK_Q1_ID, selectedOptionId: 'opt_1', isCorrect: null, marksAwarded: 0 },
    ],
    sessionTokenHash: null,
  };

  setupBaseMocks({ existingAttempts: [activeAttempt] });

  const req = mockReq({
    params: { quizId: MOCK_QUIZ_ID.toString() },
    body: { usn: 'CS001', studentName: 'Alice Doe' },
  });
  const res = mockRes();
  await verifyStart(req, res);

  assert(res._code === 200, 'Resumption returns HTTP 200');
  assert(res._body.success === true, 'Resumption response success=true');
  assert(res._body.resumed === true, 'resumed=true for existing in-progress attempt');
  assert(res._body.attemptId.toString() === activeAttempt._id.toString(), 'Returns correct attemptId');
  assert(res._body.sessionToken !== undefined, 'Returns fresh session token on resumption');
  assert(res._body.remainingSeconds > 0, 'remainingSeconds > 0 when time remains');

  // Preserves saved answers
  assert(
    JSON.stringify(res._body.submittedAnswers) === JSON.stringify(activeAttempt.submittedAnswers),
    'Preserves original submittedAnswers on resumption'
  );

  // Questions preserved in original order
  assert(
    Array.isArray(res._body.questions) && res._body.questions.length === 2,
    'Returns 2 questions on resumption'
  );
  assert(
    res._body.questions[0]._id.toString() === MOCK_Q1_ID.toString(),
    'Preserves original question order on resumption'
  );

  // Answer-key quarantine
  assert(!containsKey(res._body, 'correctOptionId'), 'correctOptionId absent from resumption response');
}

// ── Section 8: Resumption after quiz.endTime (still within examExpiresAt + 60s grace) ────

async function testResumptionAfterQuizWindow() {
  console.log('\n🔹 8. Resumption Within Exam Expiry After Quiz Window Closed');

  // Quiz window ended 20s ago — window closed for new attempts
  const closedWindowQuiz = {
    ...MOCK_QUIZ,
    startTime: new Date(NOW.getTime() - 2 * 60 * 60 * 1000), // started 2h ago
    endTime: new Date(NOW.getTime() - 20 * 1000),            // ended 20s ago
    duration: 60,
  };
  // Student started 40 min ago; examExpiresAt = Math.min(start+60m, endTime) = endTime (20s ago)
  // Within grace period (now <= examExpiresAt + 60s = 40s grace remaining)
  const startTime = new Date(NOW.getTime() - 40 * 60 * 1000);
  const activeAttempt = {
    _id: new mongoose.Types.ObjectId(),
    studentId: MOCK_STUDENT_ID,
    quizId: MOCK_QUIZ_ID,
    attemptNumber: 1,
    status: 'in-progress',
    startTime,
    assignedQuestionOrder: [MOCK_Q1_ID],
    assignedOptionOrder: [{ questionId: MOCK_Q1_ID, shuffledOptionIds: ['opt_1', 'opt_2'] }],
    submittedAnswers: [],
    sessionTokenHash: null,
  };

  setupBaseMocks({ quizOverride: closedWindowQuiz, existingAttempts: [activeAttempt] });

  // 8.1 Active attempt can resume within grace period even though quiz.endTime has passed
  const req = mockReq({
    params: { quizId: MOCK_QUIZ_ID.toString() },
    body: { usn: 'CS001', studentName: 'Alice Doe' },
  });
  const res = mockRes();
  await verifyStart(req, res);

  assert(res._code === 200, 'Resumption succeeds within examExpiresAt + 60s even after quiz.endTime');
  assert(res._body.resumed === true, 'resumed=true even though quiz window is closed');

  // 8.2 New attempt without an active attempt is blocked on the same closed-window quiz
  setupBaseMocks({ quizOverride: closedWindowQuiz, existingAttempts: [] });
  const reqNew = mockReq({
    params: { quizId: MOCK_QUIZ_ID.toString() },
    body: { usn: 'CS001', studentName: 'Alice Doe' },
  });
  const resNew = mockRes();
  await verifyStart(reqNew, resNew);

  assert(resNew._code === 403, 'New attempt blocked on closed quiz (resumption check before window check)');
}

// ── Section 9: Expired attempt finalization ──────────────────────────────────

async function testExpiredAttemptFinalization() {
  console.log('\n🔹 9. Expired Attempt Finalization on Resumption');

  // Create an attempt that started long enough ago that examExpiresAt + 60s has passed.
  const startTime = new Date(NOW.getTime() - 3 * 60 * 60 * 1000); // 3h ago
  const expiredAttempt = {
    _id: new mongoose.Types.ObjectId(),
    studentId: MOCK_STUDENT_ID,
    quizId: MOCK_QUIZ_ID,
    attemptNumber: 1,
    status: 'in-progress',
    startTime,
    assignedQuestionOrder: [MOCK_Q1_ID],
    assignedOptionOrder: [{ questionId: MOCK_Q1_ID, shuffledOptionIds: ['opt_1', 'opt_2'] }],
    submittedAnswers: [],
    sessionTokenHash: null,
    totalMarksPossible: 5,
  };

  setupBaseMocks({ existingAttempts: [expiredAttempt] });

  // Evaluation service queries Attempt.findOne, Question.find, Attempt.findOneAndUpdate, Attempt.findById
  Attempt.findOne = (query) => {
    if (query.status === 'in-progress') return createQueryMock(expiredAttempt);
    return createQueryMock(null);
  };
  Attempt.findOneAndUpdate = () => createQueryMock({ ...expiredAttempt, status: 'completed' });
  Attempt.findById = () => createQueryMock({ ...expiredAttempt, status: 'completed' });

  const req = mockReq({
    params: { quizId: MOCK_QUIZ_ID.toString() },
    body: { usn: 'CS001', studentName: 'Alice Doe' },
  });
  const res = mockRes();
  await verifyStart(req, res);

  assert(res._code === 403, 'Expired attempt returns HTTP 403');
  assert(
    res._body.message.toLowerCase().includes('expired'),
    'Response message indicates time expiry'
  );
}

// ── Section 10: Grace period — remainingSeconds = 0 ─────────────────────────

async function testGracePeriodRemainingZero() {
  console.log('\n🔹 10. Grace Period: remainingSeconds = 0 When Past examExpiresAt');

  // Student started exactly duration minutes ago — examExpiresAt has passed but grace hasn't
  const startTime = new Date(NOW.getTime() - MOCK_QUIZ.duration * 60 * 1000 - 30 * 1000); // 30s past expiry
  const activeAttempt = {
    _id: new mongoose.Types.ObjectId(),
    studentId: MOCK_STUDENT_ID,
    quizId: MOCK_QUIZ_ID,
    attemptNumber: 1,
    status: 'in-progress',
    startTime,
    assignedQuestionOrder: [MOCK_Q1_ID],
    assignedOptionOrder: [{ questionId: MOCK_Q1_ID, shuffledOptionIds: ['opt_1', 'opt_2'] }],
    submittedAnswers: [],
    sessionTokenHash: null,
  };

  setupBaseMocks({ existingAttempts: [activeAttempt] });

  const req = mockReq({
    params: { quizId: MOCK_QUIZ_ID.toString() },
    body: { usn: 'CS001', studentName: 'Alice Doe' },
  });
  const res = mockRes();
  await verifyStart(req, res);

  assert(res._code === 200, 'Within grace period: HTTP 200 returned');
  assert(res._body.resumed === true, 'Within grace period: resumed=true');
  assert(res._body.remainingSeconds === 0, 'Within grace period: remainingSeconds=0 (no answer editing)');
}

// ── Section 11: Concurrency / Duplicate-Key Recovery (Error 11000) ───────────

async function testDuplicateKeyRecovery() {
  console.log('\n🔹 11. Concurrency / Duplicate-Key Recovery (Code 11000)');

  const concurrentAttempt = {
    _id: new mongoose.Types.ObjectId(),
    studentId: MOCK_STUDENT_ID,
    quizId: MOCK_QUIZ_ID,
    attemptNumber: 1,
    status: 'in-progress',
    startTime: new Date(NOW.getTime() - 1000),
    assignedQuestionOrder: [MOCK_Q1_ID, MOCK_Q2_ID],
    assignedOptionOrder: [
      { questionId: MOCK_Q1_ID, shuffledOptionIds: ['opt_1', 'opt_2'] },
      { questionId: MOCK_Q2_ID, shuffledOptionIds: ['opt_a', 'opt_b'] },
    ],
    submittedAnswers: [],
    sessionTokenHash: null,
  };

  setupBaseMocks({ existingAttempts: [] });

  // Simulate duplicate key error on save (as if a concurrent request created the attempt first)
  Attempt.prototype.save = async function () {
    const err = new Error('E11000 duplicate key error');
    err.code = 11000;
    throw err;
  };

  // When catch handler looks for the raced attempt:
  Attempt.findOne = (query) => {
    if (query.status === 'in-progress') return createQueryMock(concurrentAttempt);
    return createQueryMock(null);
  };

  const req = mockReq({
    params: { quizId: MOCK_QUIZ_ID.toString() },
    body: { usn: 'CS001', studentName: 'Alice Doe' },
  });
  const res = mockRes();
  await verifyStart(req, res);

  assert(res._code === 200, 'Duplicate request caught by error 11000 returns HTTP 200 via resumption');
  assert(res._body.resumed === true, 'Duplicate request response marks resumed=true');
  assert(res._body.attemptId.toString() === concurrentAttempt._id.toString(), 'Returns the raced attemptId');
  assert(res._body.sessionToken !== undefined, 'Returns refreshed session token for raced attempt');
}

// ── Section 12: Answer-key quarantine scan ───────────────────────────────────

async function testAnswerKeyQuarantine() {
  console.log('\n🔹 12. Answer-Key Quarantine (Deep Scan)');

  // New attempt
  {
    setupBaseMocks({ existingAttempts: [] });
    const req = mockReq({
      params: { quizId: MOCK_QUIZ_ID.toString() },
      body: { usn: 'CS001', studentName: 'Alice Doe' },
    });
    const res = mockRes();
    await verifyStart(req, res);
    assert(
      !containsKey(res._body, 'correctOptionId'),
      'correctOptionId absent from new attempt JSON (deep scan)'
    );
    if (res._body.questions && res._body.questions.length > 0) {
      const q = res._body.questions[0];
      assert(q.correctOptionId === undefined, 'correctOptionId field directly absent on question object');
      if (q.options && q.options.length > 0) {
        assert(q.options[0].isCorrect === undefined, 'isCorrect field absent on option objects');
      }
    }
  }

  // Resumption
  {
    const activeAttempt = {
      _id: new mongoose.Types.ObjectId(),
      studentId: MOCK_STUDENT_ID,
      quizId: MOCK_QUIZ_ID,
      attemptNumber: 1,
      status: 'in-progress',
      startTime: new Date(NOW.getTime() - 5 * 60 * 1000),
      assignedQuestionOrder: [MOCK_Q1_ID, MOCK_Q2_ID],
      assignedOptionOrder: [
        { questionId: MOCK_Q1_ID, shuffledOptionIds: ['opt_1', 'opt_2'] },
        { questionId: MOCK_Q2_ID, shuffledOptionIds: ['opt_a', 'opt_b'] },
      ],
      submittedAnswers: [],
      sessionTokenHash: null,
    };
    setupBaseMocks({ existingAttempts: [activeAttempt] });
    const req = mockReq({
      params: { quizId: MOCK_QUIZ_ID.toString() },
      body: { usn: 'CS001', studentName: 'Alice Doe' },
    });
    const res = mockRes();
    await verifyStart(req, res);
    assert(
      !containsKey(res._body, 'correctOptionId'),
      'correctOptionId absent from resumption JSON (deep scan)'
    );
  }
}

// ── Runner ────────────────────────────────────────────────────────────────────

async function runTests() {
  console.log('\n🧪 Starting Phase 6 Task 2: Exam Entry Tests...');

  await testPublicInfo();
  await testIdentityVerification();
  await testQuizChecks();
  await testAvailabilityAndQuota();
  await testNewAttemptCreation();
  await testAttemptNumbering();
  await testResumption();
  await testResumptionAfterQuizWindow();
  await testExpiredAttemptFinalization();
  await testGracePeriodRemainingZero();
  await testDuplicateKeyRecovery();
  await testAnswerKeyQuarantine();

  console.log(`\n📊 Exam Entry Test Summary: ${passed} passed, ${failed} failed.\n`);
  if (failed > 0) process.exit(1);
}

runTests().catch((err) => {
  console.error('Test runner failure:', err);
  process.exit(1);
});
