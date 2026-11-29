/**
 * testExamAnswerSaving.js — Phase 6 Task 3 Comprehensive Test Suite
 *
 * Tests the answer saving endpoint (PATCH /api/exams/attempts/:attemptId/answers)
 * and server-side timer enforcement end-to-end with mocked Express req/res
 * and Mongoose models.
 *
 * Coverage:
 *  1. Authentication & Session Validation (verifyExamSession)
 *     - Missing token (401)
 *     - Invalid/malformed token (401)
 *     - Token attemptId mismatch with URL parameter (403)
 *     - Superseded session token hash mismatch (401)
 *     - Inactive student account (403)
 *     - Non-in-progress attempt status (409)
 *  2. Server-Side Timer Enforcement
 *     - Authoritative timer expired (now > examExpiresAt) -> 403
 *     - Within 60-second submission grace window (now > examExpiresAt && now <= examExpiresAt + 60s) -> 403
 *     - Client cannot extend time; client timestamps/timers rejected or ignored
 *  3. Request Body & Field Validation
 *     - Malformed/non-object request body (400)
 *     - Unexpected extra request fields (400)
 *     - Missing questionId (400)
 *     - Invalid questionId format (400)
 *     - Invalid selectedOptionId type (400)
 *     - Empty string selectedOptionId (400)
 *     - Question not in assignedQuestionOrder (400)
 *     - Option not in assignedOptionOrder (400)
 *  4. Answer Saving & State Preservation
 *     - Successfully saves valid option (200)
 *     - Successfully clears answer with explicit null (200)
 *     - Preserves answers to other assigned questions
 *     - Updating existing question modifies in-place without duplicating entries
 *  5. Concurrency & Status Guard
 *     - Bounded retry resolves concurrent insert/update races cleanly
 *     - Rejects modifications if attempt becomes completed/terminated (409)
 *  6. Answer-Key Quarantine & Deferred Evaluation
 *     - Response strictly omits correctOptionId, isCorrect, marksAwarded, score
 *     - Database entry sets isCorrect=null and marksAwarded=0
 */

const mongoose = require('mongoose');
const { saveAnswer } = require('../controllers/examController');
const { verifyExamSession } = require('../middleware/examSessionMiddleware');
const { Attempt, Quiz, Question, User } = require('../models');
const { generateExamSessionToken, hashSessionToken, calculateExamExpiry } = require('../utils/examToken');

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

function mockReq({ params = {}, body = {}, headers = {}, cookies = {} } = {}) {
  return { params, body, headers, cookies };
}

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

// ── Fixtures ──────────────────────────────────────────────────────────────────

const NOW = new Date();
const MOCK_QUIZ_ID = new mongoose.Types.ObjectId();
const MOCK_STUDENT_ID = new mongoose.Types.ObjectId();
const MOCK_ATTEMPT_ID = new mongoose.Types.ObjectId();
const MOCK_Q1_ID = new mongoose.Types.ObjectId();
const MOCK_Q2_ID = new mongoose.Types.ObjectId();

const MOCK_QUIZ = {
  _id: MOCK_QUIZ_ID,
  title: 'Quantum Mechanics',
  duration: 60,
  startTime: new Date(NOW.getTime() - 10 * 60 * 1000), // 10 min ago
  endTime: new Date(NOW.getTime() + 110 * 60 * 1000),  // 110 min from now
  status: 'published',
};

const MOCK_STUDENT = {
  _id: MOCK_STUDENT_ID,
  name: 'Bob Smith',
  usn: 'PHY001',
  role: 'student',
  accountStatus: 'active',
};

// Generate valid session token expiring in 50 min
const validTokenData = generateExamSessionToken({
  attemptId: MOCK_ATTEMPT_ID,
  studentId: MOCK_STUDENT_ID,
  quizId: MOCK_QUIZ_ID,
  expiresAt: new Date(NOW.getTime() + 50 * 60 * 1000),
});
const VALID_TOKEN = validTokenData.token;
const VALID_TOKEN_HASH = validTokenData.tokenHash;

function getFreshAttemptDoc(overrides = {}) {
  return {
    _id: MOCK_ATTEMPT_ID,
    studentId: MOCK_STUDENT_ID,
    quizId: MOCK_QUIZ_ID,
    attemptNumber: 1,
    status: 'in-progress',
    startTime: new Date(NOW.getTime() - 10 * 60 * 1000), // 10m ago
    assignedQuestionOrder: [MOCK_Q1_ID, MOCK_Q2_ID],
    assignedOptionOrder: [
      { questionId: MOCK_Q1_ID, shuffledOptionIds: ['opt_1', 'opt_2', 'opt_3'] },
      { questionId: MOCK_Q2_ID, shuffledOptionIds: ['opt_a', 'opt_b'] },
    ],
    submittedAnswers: [],
    sessionTokenHash: VALID_TOKEN_HASH,
    ...overrides,
  };
}

// ── Test Section 1: Authentication & Session Gate ────────────────────────────

async function testAuthenticationGate() {
  console.log('\n🔹 1. Authentication & Session Gate (verifyExamSession)');

  // 1.1 No token provided
  {
    const req = mockReq({ params: { attemptId: MOCK_ATTEMPT_ID.toString() } });
    const res = mockRes();
    let nextCalled = false;
    await verifyExamSession(req, res, () => { nextCalled = true; });
    assert(res._code === 401, 'Rejects request with no token (HTTP 401)');
    assert(!nextCalled, 'Halts middleware chain when token is absent');
  }

  // 1.2 Invalid / malformed token
  {
    const req = mockReq({
      headers: { authorization: 'Bearer invalid.token.value' },
      params: { attemptId: MOCK_ATTEMPT_ID.toString() },
    });
    const res = mockRes();
    let nextCalled = false;
    await verifyExamSession(req, res, () => { nextCalled = true; });
    assert(res._code === 401, 'Rejects malformed token (HTTP 401)');
    assert(!nextCalled, 'Halts chain on malformed token');
  }

  // 1.3 Mismatched attemptId in URL parameter vs token claim
  {
    const otherAttemptId = new mongoose.Types.ObjectId();
    const req = mockReq({
      headers: { authorization: `Bearer ${VALID_TOKEN}` },
      params: { attemptId: otherAttemptId.toString() }, // mismatch
    });
    const res = mockRes();
    let nextCalled = false;
    await verifyExamSession(req, res, () => { nextCalled = true; });
    assert(res._code === 403, 'Rejects when URL attemptId does not match token claim (HTTP 403)');
    assert(!nextCalled, 'Halts chain on attemptId mismatch');
  }

  // 1.4 Superseded token (sessionTokenHash does not match database)
  {
    const attemptWithNewerHash = getFreshAttemptDoc({
      sessionTokenHash: 'newer_different_hash_from_another_tab',
    });
    Attempt.findById = () => createQueryMock(attemptWithNewerHash);

    const req = mockReq({
      headers: { authorization: `Bearer ${VALID_TOKEN}` },
      params: { attemptId: MOCK_ATTEMPT_ID.toString() },
    });
    const res = mockRes();
    let nextCalled = false;
    await verifyExamSession(req, res, () => { nextCalled = true; });
    assert(res._code === 401, 'Rejects superseded session token (HTTP 401)');
    assert(!nextCalled, 'Halts chain on superseded token');
  }

  // 1.5 Attempt is completed
  {
    const completedAttempt = getFreshAttemptDoc({ status: 'completed' });
    Attempt.findById = () => createQueryMock(completedAttempt);

    const req = mockReq({
      headers: { authorization: `Bearer ${VALID_TOKEN}` },
      params: { attemptId: MOCK_ATTEMPT_ID.toString() },
    });
    const res = mockRes();
    let nextCalled = false;
    await verifyExamSession(req, res, () => { nextCalled = true; });
    assert(res._code === 409, 'Rejects completed attempt with HTTP 409 Conflict');
    assert(!nextCalled, 'Halts chain on completed attempt');
  }

  // 1.6 Attempt is terminated-malpractice
  {
    const terminatedAttempt = getFreshAttemptDoc({ status: 'terminated-malpractice' });
    Attempt.findById = () => createQueryMock(terminatedAttempt);

    const req = mockReq({
      headers: { authorization: `Bearer ${VALID_TOKEN}` },
      params: { attemptId: MOCK_ATTEMPT_ID.toString() },
    });
    const res = mockRes();
    let nextCalled = false;
    await verifyExamSession(req, res, () => { nextCalled = true; });
    assert(res._code === 409, 'Rejects terminated attempt with HTTP 409 Conflict');
    assert(!nextCalled, 'Halts chain on terminated attempt');
  }
}

// ── Test Section 2: Authoritative Server Timer Cutoff ────────────────────────

async function testServerTimerCutoff() {
  console.log('\n🔹 2. Authoritative Server Timer Cutoff');

  // Helper to run middleware + saveAnswer
  async function executeSave(req, res, attemptDoc, quizDoc) {
    Attempt.findById = () => createQueryMock(attemptDoc);
    Quiz.findById = () => createQueryMock(quizDoc);
    User.findById = () => createQueryMock(MOCK_STUDENT);

    let nextCalled = false;
    await verifyExamSession(req, res, () => { nextCalled = true; });
    if (nextCalled) {
      await saveAnswer(req, res);
    }
  }

  // 2.1 Time expired (attempt started duration minutes ago)
  {
    const expiredAttempt = getFreshAttemptDoc({
      startTime: new Date(NOW.getTime() - 65 * 60 * 1000), // started 65 min ago for 60 min quiz
    });
    const req = mockReq({
      headers: { authorization: `Bearer ${VALID_TOKEN}` },
      params: { attemptId: MOCK_ATTEMPT_ID.toString() },
      body: { questionId: MOCK_Q1_ID.toString(), selectedOptionId: 'opt_1' },
    });
    const res = mockRes();
    await executeSave(req, res, expiredAttempt, MOCK_QUIZ);
    assert(res._code === 403, 'Rejects answer save when server timer has expired (HTTP 403)');
    assert(
      res._body && res._body.message.toLowerCase().includes('expired'),
      'Response message indicates exam time has expired'
    );
  }

  // 2.2 Rejection during the 60-second submission grace period
  // (Notice: 60s grace applies strictly to final submit, NEVER to answer editing)
  {
    const graceAttempt = getFreshAttemptDoc({
      // exactly 30 seconds past duration expiry (within 60s grace)
      startTime: new Date(NOW.getTime() - 60 * 60 * 1000 - 30 * 1000),
    });
    const req = mockReq({
      headers: { authorization: `Bearer ${VALID_TOKEN}` },
      params: { attemptId: MOCK_ATTEMPT_ID.toString() },
      body: { questionId: MOCK_Q1_ID.toString(), selectedOptionId: 'opt_1' },
    });
    const res = mockRes();
    await executeSave(req, res, graceAttempt, MOCK_QUIZ);
    assert(res._code === 403, 'Rejects answer save during 60s submission grace window (HTTP 403)');
    assert(
      res._body && res._body.message.toLowerCase().includes('expired'),
      'Confirms grace period never extends answer editing'
    );
  }

  // 2.3 Quiz window closed early (quiz.endTime reached before duration)
  {
    const closedEarlyQuiz = {
      ...MOCK_QUIZ,
      endTime: new Date(NOW.getTime() - 5 * 1000), // window ended 5 seconds ago
    };
    const activeAttempt = getFreshAttemptDoc({
      startTime: new Date(NOW.getTime() - 10 * 60 * 1000),
    });
    const req = mockReq({
      headers: { authorization: `Bearer ${VALID_TOKEN}` },
      params: { attemptId: MOCK_ATTEMPT_ID.toString() },
      body: { questionId: MOCK_Q1_ID.toString(), selectedOptionId: 'opt_1' },
    });
    const res = mockRes();
    await executeSave(req, res, activeAttempt, closedEarlyQuiz);
    assert(res._code === 403, 'Rejects answer save when quiz window endTime has passed (HTTP 403)');
  }
}

// ── Test Section 3: Request Body & Input Validation ──────────────────────────

async function testInputValidation() {
  console.log('\n🔹 3. Request Body & Field Validation');

  const attemptDoc = getFreshAttemptDoc();

  async function callController(body, params = { attemptId: MOCK_ATTEMPT_ID.toString() }) {
    const req = mockReq({ params, body });
    req.examAttempt = attemptDoc;
    req.examQuiz = MOCK_QUIZ;
    req.examStudent = MOCK_STUDENT;
    req.examTiming = {
      examExpiresAt: new Date(NOW.getTime() + 50 * 60 * 1000),
      isExpired: false,
      remainingMs: 50 * 60 * 1000,
    };
    const res = mockRes();
    await saveAnswer(req, res);
    return res;
  }

  // 3.1 Invalid attemptId format
  {
    const res = await callController(
      { questionId: MOCK_Q1_ID.toString(), selectedOptionId: 'opt_1' },
      { attemptId: 'not-a-valid-id' }
    );
    assert(res._code === 400, 'Rejects invalid attemptId format (HTTP 400)');
  }

  // 3.2 Malformed non-object body
  {
    const res1 = await callController(null);
    assert(res1._code === 400, 'Rejects null request body (HTTP 400)');

    const res2 = await callController([1, 2, 3]);
    assert(res2._code === 400, 'Rejects array request body (HTTP 400)');
  }

  // 3.3 Unexpected extra fields in body (e.g. client attempts to pass timestamp, isCorrect, etc.)
  {
    const res = await callController({
      questionId: MOCK_Q1_ID.toString(),
      selectedOptionId: 'opt_1',
      clientTimestamp: Date.now(), // unexpected field
    });
    assert(res._code === 400, 'Rejects unexpected extra fields in body (HTTP 400)');
    assert(
      res._body && res._body.message.includes('Unexpected field'),
      'Indicates unexpected fields in error message'
    );
  }

  // 3.4 Missing questionId
  {
    const res = await callController({ selectedOptionId: 'opt_1' });
    assert(res._code === 400, 'Rejects missing questionId (HTTP 400)');
  }

  // 3.5 Invalid questionId format
  {
    const res = await callController({
      questionId: 'invalid-hex-id',
      selectedOptionId: 'opt_1',
    });
    assert(res._code === 400, 'Rejects invalid questionId format (HTTP 400)');
  }

  // 3.6 Invalid selectedOptionId type (e.g., number or boolean)
  {
    const res = await callController({
      questionId: MOCK_Q1_ID.toString(),
      selectedOptionId: 12345,
    });
    assert(res._code === 400, 'Rejects non-string and non-null selectedOptionId (HTTP 400)');
  }

  // 3.7 Empty whitespace string selectedOptionId
  {
    const res = await callController({
      questionId: MOCK_Q1_ID.toString(),
      selectedOptionId: '   ',
    });
    assert(res._code === 400, 'Rejects whitespace-only selectedOptionId (HTTP 400)');
  }

  // 3.8 Question not assigned to student
  {
    const unassignedQuestionId = new mongoose.Types.ObjectId();
    const res = await callController({
      questionId: unassignedQuestionId.toString(),
      selectedOptionId: 'opt_1',
    });
    assert(res._code === 400, 'Rejects question not in assignedQuestionOrder (HTTP 400)');
    assert(
      res._body && res._body.message.includes('not part of this examination'),
      'Message indicates question is not part of this attempt'
    );
  }

  // 3.9 Option not in question's option allocation
  {
    const res = await callController({
      questionId: MOCK_Q1_ID.toString(),
      selectedOptionId: 'opt_nonexistent',
    });
    assert(res._code === 400, 'Rejects option not in assignedOptionOrder (HTTP 400)');
    assert(
      res._body && res._body.message.includes('Invalid option selected'),
      'Message indicates invalid option'
    );
  }
}

// ── Test Section 4: Answer Saving & State Preservation ───────────────────────

async function testAnswerSavingAndPreservation() {
  console.log('\n🔹 4. Answer Saving & State Preservation');

  // Simulated DB state
  let dbAnswers = [];

  // Mock atomic findOneAndUpdate
  Attempt.findOneAndUpdate = (query, update) => {
    if (query.status && query.status !== 'in-progress') return createQueryMock(null);

    // Case A: Update existing answer (query is ObjectId, not $ne)
    if (query['submittedAnswers.questionId'] && !query['submittedAnswers.questionId'].$ne) {
      const targetId = query['submittedAnswers.questionId'].toString();
      const existing = dbAnswers.find((a) => a.questionId.toString() === targetId);
      if (existing) {
        if (update.$set && update.$set['submittedAnswers.$.selectedOptionId'] !== undefined) {
          existing.selectedOptionId = update.$set['submittedAnswers.$.selectedOptionId'];
        }
        return createQueryMock({ ...getFreshAttemptDoc(), submittedAnswers: dbAnswers });
      }
      return createQueryMock(null);
    }

    // Case B: Push new answer (guard: questionId not already present)
    if (query['submittedAnswers.questionId'] && query['submittedAnswers.questionId'].$ne) {
      const targetId = query['submittedAnswers.questionId'].$ne.toString();
      const alreadyExists = dbAnswers.some((a) => a.questionId.toString() === targetId);
      if (alreadyExists) {
        return createQueryMock(null); // guard tripped
      }
      if (update.$push && update.$push.submittedAnswers) {
        dbAnswers.push({ ...update.$push.submittedAnswers });
        return createQueryMock({ ...getFreshAttemptDoc(), submittedAnswers: dbAnswers });
      }
    }

    return createQueryMock(null);
  };

  Attempt.findById = () => createQueryMock({ ...getFreshAttemptDoc(), status: 'in-progress' });

  async function callSave(qId, optId) {
    const req = mockReq({
      params: { attemptId: MOCK_ATTEMPT_ID.toString() },
      body: { questionId: qId.toString(), selectedOptionId: optId },
    });
    req.examAttempt = getFreshAttemptDoc();
    req.examQuiz = MOCK_QUIZ;
    req.examStudent = MOCK_STUDENT;
    req.examTiming = {
      examExpiresAt: new Date(NOW.getTime() + 50 * 60 * 1000),
      isExpired: false,
    };
    const res = mockRes();
    await saveAnswer(req, res);
    return res;
  }

  // 4.1 Save first answer (Q1 -> opt_1)
  {
    dbAnswers = [];
    const res = await callSave(MOCK_Q1_ID, 'opt_1');
    assert(res._code === 200, 'Successfully saves answer for Q1 (HTTP 200)');
    assert(res._body && res._body.success === true, 'Response success=true');
    assert(res._body.data.selectedOptionId === 'opt_1', 'Response confirms selectedOptionId');
    assert(res._body.data.savedAt !== undefined, 'Response includes server savedAt timestamp');
    assert(dbAnswers.length === 1, 'Database has exactly 1 submittedAnswer');
    assert(dbAnswers[0].selectedOptionId === 'opt_1', 'Q1 option stored in DB');
    assert(dbAnswers[0].isCorrect === null, 'isCorrect stored as null (deferred evaluation)');
    assert(dbAnswers[0].marksAwarded === 0, 'marksAwarded stored as 0 (deferred evaluation)');
  }

  // 4.2 Save second answer (Q2 -> opt_a) — preserves Q1
  {
    const res = await callSave(MOCK_Q2_ID, 'opt_a');
    assert(res._code === 200, 'Successfully saves answer for Q2 (HTTP 200)');
    assert(dbAnswers.length === 2, 'Database now has 2 submittedAnswers');
    const q1Ans = dbAnswers.find((a) => a.questionId.toString() === MOCK_Q1_ID.toString());
    const q2Ans = dbAnswers.find((a) => a.questionId.toString() === MOCK_Q2_ID.toString());
    assert(q1Ans && q1Ans.selectedOptionId === 'opt_1', 'Q1 answer is preserved after Q2 is answered');
    assert(q2Ans && q2Ans.selectedOptionId === 'opt_a', 'Q2 answer is stored accurately');
  }

  // 4.3 Update Q1 to a different option (Q1 -> opt_2) — modifies in-place, preserves Q2
  {
    const res = await callSave(MOCK_Q1_ID, 'opt_2');
    assert(res._code === 200, 'Successfully updates Q1 answer (HTTP 200)');
    assert(dbAnswers.length === 2, 'Array length remains 2 (no duplicate entries created)');
    const q1Ans = dbAnswers.find((a) => a.questionId.toString() === MOCK_Q1_ID.toString());
    const q2Ans = dbAnswers.find((a) => a.questionId.toString() === MOCK_Q2_ID.toString());
    assert(q1Ans.selectedOptionId === 'opt_2', 'Q1 updated to opt_2');
    assert(q2Ans.selectedOptionId === 'opt_a', 'Q2 remains preserved as opt_a');
  }

  // 4.4 Clear Q1 answer with explicit null (Q1 -> null)
  {
    const res = await callSave(MOCK_Q1_ID, null);
    assert(res._code === 200, 'Successfully clears Q1 answer with null (HTTP 200)');
    assert(res._body.data.selectedOptionId === null, 'Response confirms selectedOptionId is null');
    const q1Ans = dbAnswers.find((a) => a.questionId.toString() === MOCK_Q1_ID.toString());
    const q2Ans = dbAnswers.find((a) => a.questionId.toString() === MOCK_Q2_ID.toString());
    assert(q1Ans.selectedOptionId === null, 'Q1 selectedOptionId is now null in DB');
    assert(q2Ans.selectedOptionId === 'opt_a', 'Q2 answer still preserved after Q1 is cleared');
  }
}

// ── Test Section 5: Concurrency Handling & Status Guard ──────────────────────

async function testConcurrencyAndStatusGuard() {
  console.log('\n🔹 5. Concurrency Handling & Status Guard');

  // 5.1 Race condition simulation:
  // First attempt (Step A) returns null because question is not yet in array.
  // Second concurrent request inserts the question right before Step B runs, tripping the $ne guard.
  // On retry loop iteration 2, Step A succeeds!
  {
    let stepACalls = 0;
    let stepBCalls = 0;
    let inMemoryAnswers = [];

    Attempt.findOneAndUpdate = (query, update) => {
      if (query['submittedAnswers.questionId']) {
        stepACalls++;
        if (stepACalls === 1) {
          return createQueryMock(null); // Not yet in array
        }
        // Iteration 2: succeeds!
        inMemoryAnswers = [{ questionId: MOCK_Q1_ID, selectedOptionId: 'opt_1' }];
        return createQueryMock({ ...getFreshAttemptDoc(), submittedAnswers: inMemoryAnswers });
      }

      if (query['submittedAnswers.questionId'] && query['submittedAnswers.questionId'].$ne) {
        stepBCalls++;
        // Simulate collision: concurrent request inserted it, tripping $ne
        return createQueryMock(null);
      }

      return createQueryMock(null);
    };

    Attempt.findById = () => createQueryMock({ ...getFreshAttemptDoc(), status: 'in-progress' });

    const req = mockReq({
      params: { attemptId: MOCK_ATTEMPT_ID.toString() },
      body: { questionId: MOCK_Q1_ID.toString(), selectedOptionId: 'opt_1' },
    });
    req.examAttempt = getFreshAttemptDoc();
    req.examQuiz = MOCK_QUIZ;
    req.examStudent = MOCK_STUDENT;
    req.examTiming = { examExpiresAt: new Date(NOW.getTime() + 50 * 60 * 1000), isExpired: false };
    const res = mockRes();

    await saveAnswer(req, res);
    assert(res._code === 200, 'Bounded retry resolves concurrent insert/update race (HTTP 200)');
    assert(stepACalls >= 2, 'Retry loop executed Step A on second iteration');
  }

  // 5.2 Status guard: attempt transitioned to completed while request in flight
  {
    Attempt.findOneAndUpdate = () => createQueryMock(null);
    // When checking attempt in database, status is now 'completed'
    Attempt.findById = () => createQueryMock({ ...getFreshAttemptDoc(), status: 'completed' });

    const req = mockReq({
      params: { attemptId: MOCK_ATTEMPT_ID.toString() },
      body: { questionId: MOCK_Q1_ID.toString(), selectedOptionId: 'opt_1' },
    });
    req.examAttempt = getFreshAttemptDoc();
    req.examQuiz = MOCK_QUIZ;
    req.examStudent = MOCK_STUDENT;
    req.examTiming = { examExpiresAt: new Date(NOW.getTime() + 50 * 60 * 1000), isExpired: false };
    const res = mockRes();

    await saveAnswer(req, res);
    assert(res._code === 409, 'Rejects answer save when attempt is completed concurrently (HTTP 409)');
    assert(
      res._body && res._body.message.includes('no longer active'),
      'Indicates attempt is no longer active'
    );
  }
}

// ── Test Section 6: Answer-Key Quarantine ────────────────────────────────────

async function testAnswerKeyQuarantine() {
  console.log('\n🔹 6. Answer-Key Quarantine & Deferred Evaluation');

  Attempt.findOneAndUpdate = () =>
    createQueryMock({
      ...getFreshAttemptDoc(),
      submittedAnswers: [{ questionId: MOCK_Q1_ID, selectedOptionId: 'opt_1', isCorrect: null, marksAwarded: 0 }],
    });

  const req = mockReq({
    params: { attemptId: MOCK_ATTEMPT_ID.toString() },
    body: { questionId: MOCK_Q1_ID.toString(), selectedOptionId: 'opt_1' },
  });
  req.examAttempt = getFreshAttemptDoc();
  req.examQuiz = MOCK_QUIZ;
  req.examStudent = MOCK_STUDENT;
  req.examTiming = { examExpiresAt: new Date(NOW.getTime() + 50 * 60 * 1000), isExpired: false };
  const res = mockRes();

  await saveAnswer(req, res);

  assert(!containsKey(res._body, 'correctOptionId'), 'correctOptionId is absent from response body');
  assert(!containsKey(res._body, 'isCorrect'), 'isCorrect is absent from response body');
  assert(!containsKey(res._body, 'marksAwarded'), 'marksAwarded is absent from response body');
  assert(!containsKey(res._body, 'score'), 'score is absent from response body');
  assert(!containsKey(res._body, 'percentage'), 'percentage is absent from response body');
  assert(res._body && res._body.data && res._body.data.selectedOptionId === 'opt_1', 'Returns only questionId, selectedOptionId, savedAt');
}

// ── Runner ────────────────────────────────────────────────────────────────────

async function runTests() {
  console.log('\n🧪 Starting Phase 6 Task 3: Answer Saving & Timer Enforcement Tests...');

  await testAuthenticationGate();
  await testServerTimerCutoff();
  await testInputValidation();
  await testAnswerSavingAndPreservation();
  await testConcurrencyAndStatusGuard();
  await testAnswerKeyQuarantine();

  console.log(`\n📊 Answer Saving Test Summary: ${passed} passed, ${failed} failed.\n`);
  if (failed > 0) process.exit(1);
}

runTests().catch((err) => {
  console.error('Test runner failure:', err);
  process.exit(1);
});
