/**
 * testExamSubmission.js — Phase 6 Task 4 Comprehensive Test Suite & Security Audit
 *
 * NOTE ON TEST HARNESS ARCHITECTURE:
 * This suite executes in-memory unit/integration tests with mocked Express req/res
 * and mocked Mongoose model methods (createQueryMock) for deterministic verification
 * of security boundaries, race guards, and timing assertions without requiring an
 * active standalone or replica-set MongoDB instance.
 *
 * Covers:
 *  1. Submission & Automatic Evaluation
 *  2. Score Quarantine & Student Response Sanitization
 *  3. Fencing Token & Lock Mutual Exclusion
 *  4. Finalization Crash Recovery (>30s Stale Lock)
 *  5. Late Submission & Timer Grace Enforcement (60s grace)
 *  6. Continuous Rolling-Window Telemetry Deduplication (2.5s window)
 *  7. Proctoring Auto-Termination on Max Violations
 *  8. Receipt Token Generation & Scoped Retrieval
 *  9. Identity Triad Recovery & Rate Limiting (USN + Name + Email)
 * 10. Submission Idempotency & Repeat Submissions
 * 11. Security Hardening: Session Revocation (sessionTokenHash null/missing)
 * 12. Security Hardening: Telemetry / Finalization Race Prevention
 * 13. Security Hardening: Finalization Response Safety (Incomplete Finalization Rejection)
 * 14. Security Hardening: Receipt Auth QuizId Matching & Expired Session Token Rejection
 * 15. Security Hardening: Secret Configuration & Fail-Safe Production Verification
 */

const mongoose = require('mongoose');
const {
  submitExam,
  recordTelemetry,
  getReceipt,
  recoverReceipt,
  recoveryRateLimiter,
} = require('../controllers/examController');
const {
  verifyExamSession,
  verifyReceiptAuth,
} = require('../middleware/examSessionMiddleware');
const { Attempt, Quiz, Question, User, MalpracticeLog } = require('../models');
const {
  getExamSessionSecret,
  getReceiptHmacSecret,
  generateExamSessionToken,
  generateReceiptFingerprint,
  generateReceiptToken,
  verifyReceiptToken,
} = require('../utils/examToken');
const { evaluateAndFinalizeAttempt } = require('../utils/evaluationService');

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
    _headers: {},
    status(code) {
      this._code = code;
      return this;
    },
    json(data) {
      this._body = data;
      return this;
    },
    setHeader(key, val) {
      this._headers[key] = val;
      return this;
    },
  };
  return res;
}

function mockReq({
  params = {},
  body = {},
  headers = {},
  cookies = {},
  ip = '127.0.0.1',
  path = '',
} = {}) {
  return { params, body, headers, cookies, ip, path };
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

// ── Main Test Runner ──────────────────────────────────────────────────────────

async function runSubmissionTests() {
  console.log('\n===============================================================');
  console.log('🧪 RUNNING PHASE 6 TASK 4 COMPREHENSIVE TEST SUITE');
  console.log('===============================================================\n');

  // Shared IDs
  const quizId = new mongoose.Types.ObjectId();
  const studentId = new mongoose.Types.ObjectId();
  const attemptId = new mongoose.Types.ObjectId();
  const q1Id = new mongoose.Types.ObjectId();
  const q2Id = new mongoose.Types.ObjectId();
  const q3Id = new mongoose.Types.ObjectId();

  const originalFindById = Attempt.findById;
  const originalFindOneAndUpdate = Attempt.findOneAndUpdate;
  const originalQuizFindById = Quiz.findById;
  const originalUserFindById = User.findById;
  const originalUserFindOne = User.findOne;
  const originalQuestionFind = Question.find;
  const originalMalpracticeCreate = MalpracticeLog.create;

  try {
    // ═════════════════════════════════════════════════════════════════════════
    // SUITE 1: Automatic Evaluation & Answer Scoring
    // ═════════════════════════════════════════════════════════════════════════
    console.log('─── Suite 1: Automatic Evaluation & Answer Scoring ───');

    const mockAttemptDoc = {
      _id: attemptId,
      quizId,
      studentId,
      attemptNumber: 1,
      status: 'in-progress',
      submissionReason: null,
      totalMarksPossible: 15,
      score: 0,
      percentage: 0,
      startTime: new Date(Date.now() - 30 * 60 * 1000),
      assignedQuestionOrder: [q1Id, q2Id, q3Id],
      assignedOptionOrder: [
        { questionId: q1Id, shuffledOptionIds: ['optA', 'optB'] },
        { questionId: q2Id, shuffledOptionIds: ['optC', 'optD'] },
        { questionId: q3Id, shuffledOptionIds: ['optE', 'optF'] },
      ],
      submittedAnswers: [
        { questionId: q1Id, selectedOptionId: 'optA', isCorrect: null, marksAwarded: 0 },
        { questionId: q2Id, selectedOptionId: 'optWrong', isCorrect: null, marksAwarded: 0 },
      ],
      finalizingAt: null,
      finalizationToken: null,
      receiptFingerprint: null,
    };

    const mockQuestions = [
      { _id: q1Id, correctOptionId: 'optA', marks: 5 },
      { _id: q2Id, correctOptionId: 'optC', marks: 5 },
      { _id: q3Id, correctOptionId: 'optE', marks: 5 },
    ];

    let capturedSet = null;
    Attempt.findById = (id) => createQueryMock({ ...mockAttemptDoc });
    Attempt.findOneAndUpdate = (query, update) => {
      if (update.$set) {
        if (update.$set.finalizingAt && !update.$set.status) {
          // Stage 1 lock
          return createQueryMock({
            ...mockAttemptDoc,
            finalizingAt: update.$set.finalizingAt,
            finalizationToken: update.$set.finalizationToken,
          });
        }
        if (update.$set.status) {
          // Stage 2 commit
          capturedSet = update.$set;
          return createQueryMock({
            ...mockAttemptDoc,
            ...update.$set,
          });
        }
      }
      return createQueryMock(null);
    };
    Question.find = () => createQueryMock(mockQuestions);

    const finalizedResult = await evaluateAndFinalizeAttempt(attemptId, {
      submissionReason: 'student-submit',
      finalizedAt: new Date(),
    });

    assert(finalizedResult.status === 'completed', 'Finalized attempt has status "completed"');
    assert(finalizedResult.score === 5, 'Evaluated score is 5 (1 correct question of 5 marks)');
    assert(finalizedResult.percentage === 33, 'Percentage is 33% (5 / 15 * 100 rounded)');
    assert(
      finalizedResult.receiptFingerprint && typeof finalizedResult.receiptFingerprint === 'string',
      'Persisted receiptFingerprint is a non-empty string'
    );
    assert(capturedSet !== null, 'Stage 2 executed an atomic $set update');
    assert(capturedSet.submittedAnswers.length === 2, 'Persisted evaluated submittedAnswers array');
    assert(
      capturedSet.submittedAnswers[0].isCorrect === true && capturedSet.submittedAnswers[0].marksAwarded === 5,
      'Question 1 evaluated as correct with 5 marks awarded'
    );
    assert(
      capturedSet.submittedAnswers[1].isCorrect === false && capturedSet.submittedAnswers[1].marksAwarded === 0,
      'Question 2 evaluated as incorrect with 0 marks awarded'
    );

    // ═════════════════════════════════════════════════════════════════════════
    // SUITE 2: Score Quarantine & Response Sanitization
    // ═════════════════════════════════════════════════════════════════════════
    console.log('\n─── Suite 2: Score Quarantine & Response Sanitization ───');

    const reqSubmit = mockReq({
      params: { attemptId: attemptId.toString() },
      path: `/attempts/${attemptId}/submit`,
    });
    reqSubmit.examAttempt = { ...mockAttemptDoc };
    reqSubmit.examQuiz = { _id: quizId, duration: 60, endTime: new Date(Date.now() + 60 * 60 * 1000) };
    reqSubmit.examStudent = { _id: studentId, accountStatus: 'active' };
    reqSubmit.examTiming = {
      examExpiresAt: new Date(Date.now() + 30 * 60 * 1000),
      isLateToken: false,
    };
    const resSubmit = mockRes();

    await submitExam(reqSubmit, resSubmit);

    assert(resSubmit._code === 200, 'Submit endpoint responds with HTTP 200');
    assert(resSubmit._body.success === true, 'Response indicates success');
    assert(Boolean(resSubmit._body.data.receiptFingerprint), 'Response includes receiptFingerprint');
    assert(Boolean(resSubmit._body.data.submittedAt), 'Response includes submittedAt');
    assert(Boolean(resSubmit._body.data.receiptToken), 'Response includes scoped receiptToken');
    assert(!containsKey(resSubmit._body, 'score'), 'Score is strictly quarantined from response');
    assert(!containsKey(resSubmit._body, 'percentage'), 'Percentage is strictly quarantined from response');
    assert(!containsKey(resSubmit._body, 'totalMarksPossible'), 'totalMarksPossible is quarantined from response');
    assert(!containsKey(resSubmit._body, 'correctOptionId'), 'correctOptionId is completely absent');
    assert(!containsKey(resSubmit._body, 'submittedAnswers'), 'submittedAnswers array is completely absent');

    // ═════════════════════════════════════════════════════════════════════════
    // SUITE 3: Fencing Token & Lock Mutual Exclusion
    // ═════════════════════════════════════════════════════════════════════════
    console.log('\n─── Suite 3: Fencing Token & Lock Mutual Exclusion ───');

    // Simulate Stage 2 failure (lock lost to another worker) while other worker is still in-flight
    Attempt.findById = (id) =>
      createQueryMock({
        ...mockAttemptDoc,
        status: 'in-progress',
        receiptFingerprint: null,
      });
    Attempt.findOneAndUpdate = (query, update) => {
      if (update.$set && update.$set.finalizingAt && !update.$set.status) {
        // Stage 1 lock success
        return createQueryMock({
          ...mockAttemptDoc,
          finalizingAt: new Date(),
          finalizationToken: 'worker-1-token',
        });
      }
      if (update.$set && update.$set.status) {
        // Stage 2 commit returns null (fencing token mismatch!)
        return createQueryMock(null);
      }
      return createQueryMock(null);
    };

    const fencedPendingResult = await evaluateAndFinalizeAttempt(attemptId);
    assert(
      fencedPendingResult.isFinalizationPending === true,
      'When fenced commit fails and attempt is still in-progress, isFinalizationPending is true'
    );

    // Controller handles pending finalization with HTTP 202
    const resPending = mockRes();
    const reqPending = { ...reqSubmit };
    reqPending.examAttempt = { ...mockAttemptDoc };
    await submitExam(reqPending, resPending);
    assert(resPending._code === 202, 'Active in-flight finalization returns HTTP 202');
    assert(resPending._body.pending === true, 'Response payload contains pending: true');
    assert(resPending._body.retryAfterSeconds === 2, 'Response includes retryAfterSeconds: 2');

    // ═════════════════════════════════════════════════════════════════════════
    // SUITE 4: Finalization Crash Recovery (>30s Stale Lock)
    // ═════════════════════════════════════════════════════════════════════════
    console.log('\n─── Suite 4: Finalization Crash Recovery (>30s Stale Lock) ───');

    const staleFinalizingTime = new Date(Date.now() - 45 * 1000); // 45s ago (>30s)
    let reLockAcquired = false;

    Attempt.findById = (id) =>
      createQueryMock({
        ...mockAttemptDoc,
        finalizingAt: staleFinalizingTime,
        finalizationToken: 'old-crashed-token',
      });

    Attempt.findOneAndUpdate = (query, update) => {
      // Test crash recovery condition: query has $or with stale condition
      if (query.$or && query.status === 'in-progress') {
        const staleCondition = query.$or[1];
        if (staleCondition && staleCondition.finalizingAt && staleCondition.finalizingAt.$lt) {
          reLockAcquired = true;
          return createQueryMock({
            ...mockAttemptDoc,
            finalizingAt: update.$set.finalizingAt,
            finalizationToken: update.$set.finalizationToken,
          });
        }
      }
      if (update.$set && update.$set.status) {
        return createQueryMock({
          ...mockAttemptDoc,
          ...update.$set,
        });
      }
      return createQueryMock(null);
    };

    const crashRecoveredResult = await evaluateAndFinalizeAttempt(attemptId);
    assert(reLockAcquired, 'Crash recovery condition successfully matches stale finalizingAt (>30s)');
    assert(crashRecoveredResult.status === 'completed', 'Stale locked attempt cleanly completes recovery');

    // ═════════════════════════════════════════════════════════════════════════
    // SUITE 5: Late Submission & Timer Grace Enforcement (60s grace)
    // ═════════════════════════════════════════════════════════════════════════
    console.log('\n─── Suite 5: Late Submission & Timer Grace Enforcement ───');

    // Submitting 30 seconds past expiry (within 60s grace) -> student-submit
    let submissionReasonUsed = null;
    Attempt.findById = (id) => createQueryMock({ ...mockAttemptDoc });
    Attempt.findOneAndUpdate = (query, update) => {
      if (update.$set && update.$set.finalizingAt && !update.$set.status) {
        return createQueryMock({
          ...mockAttemptDoc,
          finalizingAt: update.$set.finalizingAt,
          finalizationToken: update.$set.finalizationToken,
        });
      }
      if (update.$set && update.$set.status) {
        submissionReasonUsed = update.$set.submissionReason;
        return createQueryMock({
          ...mockAttemptDoc,
          ...update.$set,
        });
      }
      return createQueryMock(null);
    };

    const reqGrace = mockReq({ params: { attemptId: attemptId.toString() }, path: `/attempts/${attemptId}/submit` });
    reqGrace.examAttempt = { ...mockAttemptDoc };
    reqGrace.examQuiz = { _id: quizId, duration: 60, endTime: new Date(Date.now() + 60 * 60 * 1000) };
    reqGrace.examStudent = { _id: studentId, accountStatus: 'active' };
    reqGrace.examTiming = {
      examExpiresAt: new Date(Date.now() - 30 * 1000), // Expired 30s ago (within 60s grace)
      isLateToken: false,
    };
    const resGrace = mockRes();
    await submitExam(reqGrace, resGrace);
    assert(submissionReasonUsed === 'student-submit', 'Submission within 60s grace records "student-submit"');

    // Submitting 90 seconds past expiry (past 60s grace) -> forced timer-expiry
    submissionReasonUsed = null;
    const reqLate = mockReq({ params: { attemptId: attemptId.toString() }, path: `/attempts/${attemptId}/submit` });
    reqLate.examAttempt = { ...mockAttemptDoc };
    reqLate.examQuiz = { _id: quizId, duration: 60, endTime: new Date(Date.now() + 60 * 60 * 1000) };
    reqLate.examStudent = { _id: studentId, accountStatus: 'active' };
    reqLate.examTiming = {
      examExpiresAt: new Date(Date.now() - 90 * 1000), // Expired 90s ago (exceeded grace)
      isLateToken: false,
    };
    const resLate = mockRes();
    await submitExam(reqLate, resLate);
    assert(submissionReasonUsed === 'timer-expiry', 'Submission past 60s grace forces "timer-expiry"');

    // ═════════════════════════════════════════════════════════════════════════
    // SUITE 6: Continuous Rolling-Window Telemetry Deduplication
    // ═════════════════════════════════════════════════════════════════════════
    console.log('\n─── Suite 6: Continuous Rolling-Window Telemetry Deduplication ───');

    let createdLogs = [];
    MalpracticeLog.create = async (doc) => {
      createdLogs.push(doc);
      return doc;
    };

    // First event: not debounced, increments violationCount
    Attempt.findOneAndUpdate = (query, update) => {
      return createQueryMock({
        ...mockAttemptDoc,
        violationCount: 1,
      });
    };

    const reqTelem1 = mockReq({
      params: { attemptId: attemptId.toString() },
      body: { eventType: 'WINDOW_BLUR', eventDescription: 'User switched window' },
      path: `/attempts/${attemptId}/telemetry`,
    });
    reqTelem1.examAttempt = { ...mockAttemptDoc, violationCount: 0 };
    reqTelem1.examQuiz = { _id: quizId, proctoringSettings: { maxViolationsAllowed: 3, autoSubmitOnMaxViolations: true } };
    reqTelem1.examStudent = { _id: studentId, accountStatus: 'active' };
    const resTelem1 = mockRes();

    await recordTelemetry(reqTelem1, resTelem1);

    assert(resTelem1._code === 200, 'Telemetry 1 responds with HTTP 200');
    assert(resTelem1._body.debounced === false, 'First event is not debounced');
    assert(resTelem1._body.violationCount === 1, 'violationCount incremented to 1');
    assert(createdLogs.length === 1, 'MalpracticeLog created for first event');
    assert(createdLogs[0].isDebounced === false, 'MalpracticeLog has isDebounced: false');
    assert(createdLogs[0].severity === 'LOW', 'WINDOW_BLUR mapped to severity LOW');

    // Second event arriving within 2.5s (debounced)
    Attempt.findOneAndUpdate = (query, update) => {
      // Continuous check: [fieldPath]: { $lt: windowStart } fails because last event was 50ms ago
      return createQueryMock(null);
    };
    Attempt.findById = (id) => createQueryMock({ ...mockAttemptDoc, violationCount: 1 });

    const reqTelem2 = mockReq({
      params: { attemptId: attemptId.toString() },
      body: { eventType: 'WINDOW_BLUR', eventDescription: 'User switched window again' },
      path: `/attempts/${attemptId}/telemetry`,
    });
    reqTelem2.examAttempt = { ...mockAttemptDoc, violationCount: 1 };
    reqTelem2.examQuiz = { _id: quizId, proctoringSettings: { maxViolationsAllowed: 3, autoSubmitOnMaxViolations: true } };
    reqTelem2.examStudent = { _id: studentId, accountStatus: 'active' };
    const resTelem2 = mockRes();

    await recordTelemetry(reqTelem2, resTelem2);

    assert(resTelem2._code === 200, 'Telemetry 2 responds with HTTP 200');
    assert(resTelem2._body.debounced === true, 'Immediate duplicate event is marked debounced: true');
    assert(resTelem2._body.violationCount === 1, 'violationCount NOT incremented on debounced event');
    assert(createdLogs.length === 2, 'Audit log still created for debounced event');
    assert(createdLogs[1].isDebounced === true, 'Second audit log has isDebounced: true');

    // ═════════════════════════════════════════════════════════════════════════
    // SUITE 7: Proctoring Auto-Termination on Max Violations
    // ═════════════════════════════════════════════════════════════════════════
    console.log('\n─── Suite 7: Proctoring Auto-Termination on Max Violations ───');

    let terminatedReason = null;
    Attempt.findOneAndUpdate = (query, update) => {
      if (update.$inc && update.$inc.violationCount) {
        // Event increments violationCount to 3 (crossing maxViolationsAllowed = 3)
        return createQueryMock({
          ...mockAttemptDoc,
          violationCount: 3,
        });
      }
      if (update.$set && update.$set.finalizingAt && !update.$set.status) {
        return createQueryMock({
          ...mockAttemptDoc,
          finalizingAt: update.$set.finalizingAt,
          finalizationToken: update.$set.finalizationToken,
        });
      }
      if (update.$set && update.$set.status) {
        terminatedReason = update.$set.submissionReason;
        return createQueryMock({
          ...mockAttemptDoc,
          ...update.$set,
        });
      }
      return createQueryMock(null);
    };

    const reqTelemTerm = mockReq({
      params: { attemptId: attemptId.toString() },
      body: { eventType: 'DEVTOOLS_OPEN', eventDescription: 'DevTools inspection opened' },
      path: `/attempts/${attemptId}/telemetry`,
    });
    reqTelemTerm.examAttempt = { ...mockAttemptDoc, violationCount: 2 };
    reqTelemTerm.examQuiz = { _id: quizId, proctoringSettings: { maxViolationsAllowed: 3, autoSubmitOnMaxViolations: true } };
    reqTelemTerm.examStudent = { _id: studentId, accountStatus: 'active' };
    const resTelemTerm = mockRes();

    await recordTelemetry(reqTelemTerm, resTelemTerm);

    assert(resTelemTerm._code === 200, 'Auto-termination returns HTTP 200');
    assert(resTelemTerm._body.terminated === true, 'Response payload has terminated: true');
    assert(terminatedReason === 'proctor-terminated', 'Finalization reason was "proctor-terminated"');

    // ═════════════════════════════════════════════════════════════════════════
    // SUITE 8: Receipt Token Generation & Scoped Retrieval
    // ═════════════════════════════════════════════════════════════════════════
    console.log('\n─── Suite 8: Receipt Token Generation & Scoped Retrieval ───');

    const fingerprint = generateReceiptFingerprint(attemptId, studentId, new Date('2026-11-28T18:00:00Z'));
    const receiptToken = generateReceiptToken({
      attemptId,
      studentId,
      quizId,
      receiptFingerprint: fingerprint,
    });

    const decodedReceipt = verifyReceiptToken(receiptToken);
    assert(decodedReceipt.type === 'receipt_view', 'Receipt token has type "receipt_view"');
    assert(decodedReceipt.receiptFingerprint === fingerprint, 'Receipt token contains matching fingerprint');

    // Test GET /receipt endpoint
    const completedAttemptDoc = {
      ...mockAttemptDoc,
      status: 'completed',
      receiptFingerprint: fingerprint,
      submittedAt: new Date('2026-11-28T18:00:00Z'),
    };

    Attempt.findById = (id) => createQueryMock({ ...completedAttemptDoc });
    Quiz.findById = (id) => createQueryMock({ _id: quizId, title: 'Algorithms Final' });
    User.findById = (id) => createQueryMock({ _id: studentId, name: 'Alice Smith', usn: '1MS21CS001' });

    const reqGetReceipt = mockReq({ params: { attemptId: attemptId.toString() } });
    reqGetReceipt.examAttempt = { ...completedAttemptDoc };
    const resGetReceipt = mockRes();

    await getReceipt(reqGetReceipt, resGetReceipt);

    assert(resGetReceipt._code === 200, 'GET /receipt returns HTTP 200');
    assert(resGetReceipt._body.data.receiptFingerprint === fingerprint, 'Returns correct receiptFingerprint');
    assert(resGetReceipt._body.data.studentName === 'Alice Smith', 'Returns studentName');
    assert(resGetReceipt._body.data.usn === '1MS21CS001', 'Returns student USN');
    assert(resGetReceipt._body.data.quizTitle === 'Algorithms Final', 'Returns quiz title');

    // Test verifyReceiptAuth rejects receipt token on write endpoints
    let nextCalled = false;
    const reqWriteWithReceiptToken = mockReq({
      headers: { authorization: `Bearer ${receiptToken}` },
      params: { attemptId: attemptId.toString() },
      path: `/attempts/${attemptId}/answers`,
    });
    const resWriteWithReceiptToken = mockRes();
    await verifyExamSession(reqWriteWithReceiptToken, resWriteWithReceiptToken, () => {
      nextCalled = true;
    });

    assert(nextCalled === false, 'verifyExamSession blocks receipt_view token on PATCH /answers');
    assert(resWriteWithReceiptToken._code === 401, 'Rejection code is 401');

    // ═════════════════════════════════════════════════════════════════════════
    // SUITE 9: Identity Triad Recovery & Rate Limiting (USN + Name + Email)
    // ═════════════════════════════════════════════════════════════════════════
    console.log('\n─── Suite 9: Identity Triad Recovery & Rate Limiting ───');

    recoveryRateLimiter.clear(); // Clean test environment

    User.findOne = (query) => {
      if (query.usn === '1MS21CS001') {
        return createQueryMock({
          _id: studentId,
          name: 'Alice Smith',
          usn: '1MS21CS001',
          email: 'alice@example.com',
          role: 'student',
          accountStatus: 'active',
        });
      }
      return createQueryMock(null);
    };

    // Valid recovery request
    const reqRecoverValid = mockReq({
      params: { attemptId: attemptId.toString() },
      body: {
        usn: '1ms21cs001', // case insensitive
        studentName: 'alice smith', // normalized whitespace
        email: 'ALICE@EXAMPLE.COM', // case insensitive
      },
      ip: '10.0.0.1',
    });
    const resRecoverValid = mockRes();
    await recoverReceipt(reqRecoverValid, resRecoverValid);

    assert(resRecoverValid._code === 200, 'Valid triad recovery returns HTTP 200');
    assert(resRecoverValid._body.data.receiptFingerprint === fingerprint, 'Returns matching receipt fingerprint');
    assert(Boolean(resRecoverValid._body.data.receiptToken), 'Returns fresh receiptToken');

    // Invalid recovery request (mismatched email)
    const reqRecoverInvalid = mockReq({
      params: { attemptId: attemptId.toString() },
      body: {
        usn: '1MS21CS001',
        studentName: 'Alice Smith',
        email: 'wrong@example.com',
      },
      ip: '10.0.0.2',
    });
    const resRecoverInvalid = mockRes();
    await recoverReceipt(reqRecoverInvalid, resRecoverInvalid);

    assert(resRecoverInvalid._code === 401, 'Mismatched email returns HTTP 401');

    // Test Rate Limiting: 5 consecutive failed attempts
    for (let i = 0; i < 4; i++) {
      await recoverReceipt(reqRecoverInvalid, mockRes());
    }
    const resRateLimited = mockRes();
    await recoverReceipt(reqRecoverInvalid, resRateLimited);

    assert(resRateLimited._code === 429, '6th consecutive failed recovery attempt returns HTTP 429');
    assert(resRateLimited._body.message.includes('Too many failed recovery attempts'), 'Rate limit message returned');

    // ═════════════════════════════════════════════════════════════════════════
    // SUITE 10: Submission Idempotency & Repeat Submissions
    // ═════════════════════════════════════════════════════════════════════════
    console.log('\n─── Suite 10: Submission Idempotency & Repeat Submissions ───');

    const reqIdempotent = mockReq({
      params: { attemptId: attemptId.toString() },
      path: `/attempts/${attemptId}/submit`,
    });
    reqIdempotent.examAttempt = {
      ...completedAttemptDoc,
    };
    reqIdempotent.examQuiz = { _id: quizId };
    reqIdempotent.examStudent = { _id: studentId };
    reqIdempotent.examTiming = { examExpiresAt: new Date(), isLateToken: false };

    const resIdempotent1 = mockRes();
    await submitExam(reqIdempotent, resIdempotent1);

    const resIdempotent2 = mockRes();
    await submitExam(reqIdempotent, resIdempotent2);

    assert(resIdempotent1._code === 200, 'First repeated submit call returns HTTP 200');
    assert(resIdempotent2._code === 200, 'Second repeated submit call returns HTTP 200');
    assert(
      resIdempotent1._body.data.receiptFingerprint === resIdempotent2._body.data.receiptFingerprint,
      'Both calls return identical deterministic receiptFingerprint'
    );
    assert(
      resIdempotent1._body.data.submittedAt.toISOString() === resIdempotent2._body.data.submittedAt.toISOString(),
      'Both calls return identical submittedAt timestamp'
    );

    // ═════════════════════════════════════════════════════════════════════════
    // SUITE 11: Security Hardening: Session Revocation (sessionTokenHash null)
    // ═════════════════════════════════════════════════════════════════════════
    console.log('\n─── Suite 11: Security Hardening: Session Revocation (sessionTokenHash null) ───');

    const validSessionToken = generateExamSessionToken({
      attemptId,
      studentId,
      quizId,
      expiresAt: new Date(Date.now() + 30 * 60 * 1000),
    }).token;

    // Attempt has sessionTokenHash = null (e.g. revoked or finalized)
    const revokedAttemptDoc = {
      ...mockAttemptDoc,
      sessionTokenHash: null,
    };
    Attempt.findById = (id) => createQueryMock({ ...revokedAttemptDoc });
    Quiz.findById = (id) => createQueryMock({ _id: quizId, duration: 60, endTime: new Date(Date.now() + 60 * 60 * 1000) });
    User.findById = (id) => createQueryMock({ _id: studentId, accountStatus: 'active' });

    let writeNextCalled = false;
    const reqRevokedWrite = mockReq({
      headers: { authorization: `Bearer ${validSessionToken}` },
      params: { attemptId: attemptId.toString() },
      path: `/attempts/${attemptId}/answers`,
    });
    const resRevokedWrite = mockRes();

    await verifyExamSession(reqRevokedWrite, resRevokedWrite, () => {
      writeNextCalled = true;
    });

    assert(writeNextCalled === false, 'verifyExamSession halts middleware when sessionTokenHash is null');
    assert(resRevokedWrite._code === 401, 'Rejects write operation with HTTP 401 when stored token hash is null');
    assert(resRevokedWrite._body.message.includes('revoked'), 'Error message clarifies session is inactive or revoked');

    // ═════════════════════════════════════════════════════════════════════════
    // SUITE 12: Security Hardening: Telemetry / Finalization Concurrency Race
    // ═════════════════════════════════════════════════════════════════════════
    console.log('\n─── Suite 12: Security Hardening: Telemetry / Finalization Concurrency Race ───');

    createdLogs = [];
    // Simulate attempt that is currently finalizing (finalizingAt is set)
    const finalizingAttemptDoc = {
      ...mockAttemptDoc,
      finalizingAt: new Date(),
    };

    Attempt.findOneAndUpdate = (query, update) => {
      // In query, { finalizingAt: null } rejects because finalizingAt is not null
      if (query.finalizingAt === null) {
        return createQueryMock(null);
      }
      return createQueryMock(null);
    };
    Attempt.findById = (id) => createQueryMock({ ...finalizingAttemptDoc });

    const reqTelemRace = mockReq({
      params: { attemptId: attemptId.toString() },
      body: { eventType: 'TAB_SWITCH', eventDescription: 'Raced tab switch during finalization' },
      path: `/attempts/${attemptId}/telemetry`,
    });
    reqTelemRace.examAttempt = { ...finalizingAttemptDoc };
    reqTelemRace.examQuiz = { _id: quizId };
    reqTelemRace.examStudent = { _id: studentId, accountStatus: 'active' };
    const resTelemRace = mockRes();

    await recordTelemetry(reqTelemRace, resTelemRace);

    assert(resTelemRace._code === 409, 'Telemetry rejected with HTTP 409 Conflict when attempt is finalizing');
    assert(resTelemRace._body.message.includes('finalizing'), 'Response message indicates attempt is finalizing');
    assert(createdLogs.length === 0, 'No MalpracticeLog created when telemetry is rejected due to finalization');

    // ═════════════════════════════════════════════════════════════════════════
    // SUITE 13: Security Hardening: Finalization Response Safety
    // ═════════════════════════════════════════════════════════════════════════
    console.log('\n─── Suite 13: Security Hardening: Finalization Response Safety ───');

    // Case A: Corrupted attempt marked 'completed' but missing receiptFingerprint
    const incompleteAttemptDoc = {
      ...mockAttemptDoc,
      status: 'completed',
      receiptFingerprint: null, // missing!
      submittedAt: new Date(),
    };
    const reqIncomplete = mockReq({
      params: { attemptId: attemptId.toString() },
      path: `/attempts/${attemptId}/submit`,
    });
    reqIncomplete.examAttempt = { ...incompleteAttemptDoc };
    reqIncomplete.examQuiz = { _id: quizId };
    reqIncomplete.examStudent = { _id: studentId };
    reqIncomplete.examTiming = { examExpiresAt: new Date(), isLateToken: false };
    const resIncomplete = mockRes();

    await submitExam(reqIncomplete, resIncomplete);

    assert(resIncomplete._code === 500, 'Rejects incomplete finalized attempt with HTTP 500');
    assert(!resIncomplete._body.success, 'Never returns success=true for incomplete finalization');

    // ═════════════════════════════════════════════════════════════════════════
    // SUITE 14: Security Hardening: Receipt Auth QuizId Matching & Expired Token
    // ═════════════════════════════════════════════════════════════════════════
    console.log('\n─── Suite 14: Security Hardening: Receipt Auth QuizId Matching & Expired Token ───');

    const anotherQuizId = new mongoose.Types.ObjectId();
    const tokenMismatchedQuiz = generateReceiptToken({
      attemptId,
      studentId,
      quizId: anotherQuizId, // Mismatched quizId!
      receiptFingerprint: fingerprint,
    });

    Attempt.findById = (id) => createQueryMock({ ...completedAttemptDoc });
    let receiptNextCalled = false;
    const reqReceiptMismatch = mockReq({
      headers: { authorization: `Bearer ${tokenMismatchedQuiz}` },
      params: { attemptId: attemptId.toString() },
      path: `/attempts/${attemptId}/receipt`,
    });
    const resReceiptMismatch = mockRes();

    await verifyReceiptAuth(reqReceiptMismatch, resReceiptMismatch, () => {
      receiptNextCalled = true;
    });

    assert(receiptNextCalled === false, 'verifyReceiptAuth rejects receipt token with mismatched quizId');
    assert(resReceiptMismatch._code === 403, 'Rejection code is 403 Forbidden on quizId mismatch');

    // Test Expired Exam Session Token on GET /receipt: must be rejected (cannot become permanent receipt credential)
    const expiredExamSessionToken = generateExamSessionToken({
      attemptId,
      studentId,
      quizId,
      expiresAt: new Date(Date.now() - 10 * 1000), // Expired 10 seconds ago
    }).token;

    receiptNextCalled = false;
    const reqExpiredSessionReceipt = mockReq({
      headers: { authorization: `Bearer ${expiredExamSessionToken}` },
      params: { attemptId: attemptId.toString() },
      path: `/attempts/${attemptId}/receipt`,
    });
    const resExpiredSessionReceipt = mockRes();

    await verifyReceiptAuth(reqExpiredSessionReceipt, resExpiredSessionReceipt, () => {
      receiptNextCalled = true;
    });

    assert(receiptNextCalled === false, 'verifyReceiptAuth rejects expired exam session token');
    assert(resExpiredSessionReceipt._code === 401, 'Rejection code is 401 for expired exam session token');

    // ═════════════════════════════════════════════════════════════════════════
    // SUITE 15: Security Hardening: Secret Configuration & Production Safety
    // ═════════════════════════════════════════════════════════════════════════
    console.log('\n─── Suite 15: Security Hardening: Secret Configuration & Production Safety ───');

    const prevNodeEnv = process.env.NODE_ENV;
    const prevExamSecret = process.env.EXAM_SESSION_SECRET;
    const prevReceiptSecret = process.env.RECEIPT_HMAC_SECRET;
    const prevJwtSecret = process.env.JWT_SECRET;

    try {
      // Simulate production environment with missing secrets
      process.env.NODE_ENV = 'production';
      delete process.env.EXAM_SESSION_SECRET;
      delete process.env.RECEIPT_HMAC_SECRET;
      delete process.env.JWT_SECRET;

      let examSecretThrew = false;
      try {
        getExamSessionSecret();
      } catch (err) {
        examSecretThrew = true;
      }
      assert(examSecretThrew, 'getExamSessionSecret throws fatal error in production when secret is missing');

      let receiptSecretThrew = false;
      try {
        getReceiptHmacSecret();
      } catch (err) {
        receiptSecretThrew = true;
      }
      assert(receiptSecretThrew, 'getReceiptHmacSecret throws fatal error in production when secret is missing');

      // In test/dev environment, safely returns fallback without throwing
      process.env.NODE_ENV = 'test';
      const devExamSecret = getExamSessionSecret();
      const devReceiptSecret = getReceiptHmacSecret();
      assert(Boolean(devExamSecret), 'In non-production, development fallback secret is safely returned');
      assert(Boolean(devReceiptSecret), 'In non-production, development receipt secret fallback is returned');
    } finally {
      process.env.NODE_ENV = prevNodeEnv;
      if (prevExamSecret) process.env.EXAM_SESSION_SECRET = prevExamSecret;
      if (prevReceiptSecret) process.env.RECEIPT_HMAC_SECRET = prevReceiptSecret;
      if (prevJwtSecret) process.env.JWT_SECRET = prevJwtSecret;
    }

    console.log('\n===============================================================');
    console.log(`🎉 TEST SUMMARY: ${passed} PASSED, ${failed} FAILED`);
    console.log('===============================================================\n');

    if (failed > 0) {
      process.exit(1);
    }
  } finally {
    // Restore original Mongoose stubs
    Attempt.findById = originalFindById;
    Attempt.findOneAndUpdate = originalFindOneAndUpdate;
    Quiz.findById = originalQuizFindById;
    User.findById = originalUserFindById;
    User.findOne = originalUserFindOne;
    Question.find = originalQuestionFind;
    MalpracticeLog.create = originalMalpracticeCreate;
  }
}

runSubmissionTests().catch((err) => {
  console.error('Unhandled test suite error:', err);
  process.exit(1);
});
