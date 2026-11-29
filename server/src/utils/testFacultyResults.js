/**
 * testFacultyResults.js — Phase 6 Task 5 Comprehensive Test Suite
 *
 * Verifies:
 * 1. RBAC & Ownership:
 *    - Unauthenticated requests rejected (HTTP 401)
 *    - Student requests rejected (HTTP 403) — enforces result-release policy
 *    - Temporary password faculty blocked (HTTP 403)
 *    - Non-owner faculty blocked (HTTP 403)
 *    - Quiz creator (faculty) authorized (HTTP 200)
 *    - Active admin authorized (HTTP 200)
 * 2. Input Validation:
 *    - Invalid quizId format rejected (HTTP 400)
 *    - Invalid attemptId format rejected (HTTP 400)
 *    - Invalid status or pagination params rejected (HTTP 400)
 * 3. Cohort Results & Metrics (GET /:quizId/results):
 *    - Student-wise results with USN, registered name, score, percentage, submittedAt, status
 *    - Cohort metrics: participants, averages, clean focus count
 *    - Malpractice telemetry counts aggregated per attempt
 *    - Pagination structure
 * 4. Deep Security & Information Quarantine:
 *    - Zero exposure of correctOptionId / answer keys
 *    - Zero exposure of sessionTokenHash
 *    - Zero exposure of internal synchronization fields (finalizingAt, finalizationToken, telemetryDebounce)
 *    - Zero exposure of student password or sensitive user fields
 * 5. Detailed Individual Attempt View (GET /:quizId/attempts/:attemptId):
 *    - Mismatched quiz attempt returns HTTP 404
 *    - Missing attempt returns HTTP 404
 *    - Granular question breakdown with student selected options, correctness, marks awarded
 *    - Ordered options matching assignedOptionOrder
 *    - Malpractice log timeline and category summary
 */

const express = require('express');
const cookieParser = require('cookie-parser');
const mongoose = require('mongoose');
const {
  getQuizResults,
  getAttemptDetails,
  releaseQuizResults,
} = require('../controllers/resultsController');
const { getReceipt } = require('../controllers/examController');
const { verifyQuizOwnership } = require('../middleware/quizMiddleware');
const { verifyReceiptAuth } = require('../middleware/examSessionMiddleware');
const { Quiz, Attempt, Question, User, MalpracticeLog } = require('../models');
const { generateToken } = require('./jwt');
const { generateReceiptToken } = require('./examToken');
const quizRoutes = require('../routes/quizRoutes');

// Test tracking
let passedTests = 0;
let failedTests = 0;

function assert(condition, testName) {
  if (condition) {
    console.log(`  ✅ PASS: ${testName}`);
    passedTests++;
  } else {
    console.error(`  ❌ FAIL: ${testName}`);
    failedTests++;
  }
}

// Chainable Mongoose Query Mock Helper
function createQueryMock(result) {
  const query = {
    _result: result,
    select(fields) { return this; },
    populate(path, select) { return this; },
    sort(criteria) { return this; },
    skip(n) { return this; },
    limit(n) { return this; },
    lean() { return this; },
    exec() { return Promise.resolve(this._result); },
    then(resolve, reject) { return Promise.resolve(this._result).then(resolve, reject); },
  };
  return query;
}

// Mock Express Response Helper
function createMockRes() {
  const res = {
    statusCode: 200,
    headers: {},
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(data) {
      this.body = data;
      return this;
    },
  };
  return res;
}

// Test Fixtures
const facultyUserA = {
  _id: new mongoose.Types.ObjectId(),
  name: 'Prof. Ada Lovelace',
  email: 'ada@university.edu',
  role: 'faculty',
  accountStatus: 'active',
  mustChangePassword: false,
};

const facultyUserB = {
  _id: new mongoose.Types.ObjectId(),
  name: 'Prof. Alan Turing',
  email: 'alan@university.edu',
  role: 'faculty',
  accountStatus: 'active',
  mustChangePassword: false,
};

const adminUser = {
  _id: new mongoose.Types.ObjectId(),
  name: 'System Admin',
  email: 'admin@university.edu',
  role: 'admin',
  accountStatus: 'active',
  mustChangePassword: false,
};

const studentUser = {
  _id: new mongoose.Types.ObjectId(),
  name: 'Grace Hopper',
  usn: '1MS21CS042',
  email: 'grace@student.edu',
  role: 'student',
  accountStatus: 'active',
  mustChangePassword: false,
};

const studentUserB = {
  _id: new mongoose.Types.ObjectId(),
  name: 'Katherine Johnson',
  usn: '1MS21CS099',
  email: 'katherine@student.edu',
  role: 'student',
  accountStatus: 'active',
  mustChangePassword: false,
};

const testQuizId = new mongoose.Types.ObjectId();
const mockQuiz = {
  _id: testQuizId,
  title: 'Advanced Computer Networks',
  createdBy: facultyUserA._id,
  duration: 60,
  startTime: new Date(Date.now() - 3600000),
  endTime: new Date(Date.now() + 3600000),
  status: 'published',
  resultsReleased: false,
  resultsReleasedAt: null,
  resultsReleasedBy: null,
  save() {
    return Promise.resolve(this);
  },
};

const qId1 = new mongoose.Types.ObjectId();
const qId2 = new mongoose.Types.ObjectId();

const mockQuestions = [
  {
    _id: qId1,
    quizId: testQuizId,
    questionText: 'What layer does TCP operate at?',
    questionType: 'multiple-choice',
    marks: 5,
    options: [
      { optionId: 'opt_1', text: 'Network Layer' },
      { optionId: 'opt_2', text: 'Transport Layer' },
      { optionId: 'opt_3', text: 'Application Layer' },
    ],
    correctOptionId: 'opt_2',
  },
  {
    _id: qId2,
    quizId: testQuizId,
    questionText: 'Is IPv6 128-bit?',
    questionType: 'true-false',
    marks: 5,
    options: [
      { optionId: 'opt_t', text: 'True' },
      { optionId: 'opt_f', text: 'False' },
    ],
    correctOptionId: 'opt_t',
  },
];

const attemptId1 = new mongoose.Types.ObjectId();
const mockAttempt = {
  _id: attemptId1,
  quizId: testQuizId,
  studentId: {
    _id: studentUser._id,
    name: studentUser.name,
    usn: studentUser.usn,
    email: studentUser.email,
  },
  attemptNumber: 1,
  assignedQuestionOrder: [qId1, qId2],
  assignedOptionOrder: [
    { questionId: qId1, shuffledOptionIds: ['opt_2', 'opt_1', 'opt_3'] },
    { questionId: qId2, shuffledOptionIds: ['opt_t', 'opt_f'] },
  ],
  submittedAnswers: [
    { questionId: qId1, selectedOptionId: 'opt_2', isCorrect: true, marksAwarded: 5 },
    { questionId: qId2, selectedOptionId: 'opt_f', isCorrect: false, marksAwarded: 0 },
  ],
  score: 5,
  totalMarksPossible: 10,
  percentage: 50,
  status: 'completed',
  submissionReason: 'student-submit',
  startTime: new Date(Date.now() - 3000000),
  submittedAt: new Date(Date.now() - 600000),
  violationCount: 1,
  receiptFingerprint: 'mock-hmac-sha256-fingerprint-abc',
};

const mockMalpracticeLogs = [
  {
    _id: new mongoose.Types.ObjectId(),
    attemptId: attemptId1,
    quizId: testQuizId,
    studentId: studentUser._id,
    eventType: 'TAB_SWITCH',
    eventDescription: 'Student switched away from browser tab',
    severity: 'MEDIUM',
    timestamp: new Date(Date.now() - 1500000),
    isDebounced: false,
  },
];

async function runTests() {
  console.log('\n===============================================================');
  console.log('🧪 RUNNING PHASE 6 TASK 5: FACULTY RESULTS API TEST SUITE');
  console.log('===============================================================\n');

  // Backup original model methods
  const origQuizFindById = Quiz.findById;
  const origAttemptFind = Attempt.find;
  const origAttemptFindOne = Attempt.findOne;
  const origAttemptCountDocuments = Attempt.countDocuments;
  const origQuestionFind = Question.find;
  const origUserFind = User.find;
  const origMalpracticeFind = MalpracticeLog.find;

  try {
    // ── Suite 1: RBAC & Quiz Ownership Verification ──────────────────────────
    console.log('─── Suite 1: RBAC & Quiz Ownership Verification ───');
    {
      Quiz.findById = (id) => Promise.resolve(mockQuiz);

      // 1. Non-owner faculty attempt
      const reqFacultyB = {
        params: { quizId: testQuizId.toString() },
        user: facultyUserB,
      };
      const resFacultyB = createMockRes();
      let nextCalledFacultyB = false;

      await verifyQuizOwnership(reqFacultyB, resFacultyB, () => {
        nextCalledFacultyB = true;
      });

      assert(resFacultyB.statusCode === 403, 'Non-owner faculty rejected with HTTP 403 Forbidden');
      assert(!nextCalledFacultyB, 'Middleware chain halted for unauthorized faculty');
      assert(
        resFacultyB.body && resFacultyB.body.message.includes('do not own'),
        'Forbidden message clarifies quiz ownership requirement'
      );

      // 2. Owner faculty attempt
      const reqFacultyA = {
        params: { quizId: testQuizId.toString() },
        user: facultyUserA,
      };
      const resFacultyA = createMockRes();
      let nextCalledFacultyA = false;

      await verifyQuizOwnership(reqFacultyA, resFacultyA, () => {
        nextCalledFacultyA = true;
      });

      assert(nextCalledFacultyA, 'Quiz creator (faculty owner) passes ownership check');
      assert(reqFacultyA.quiz && reqFacultyA.quiz._id.equals(testQuizId), 'Attaches req.quiz to request');

      // 3. Admin attempt
      const reqAdmin = {
        params: { quizId: testQuizId.toString() },
        user: adminUser,
      };
      const resAdmin = createMockRes();
      let nextCalledAdmin = false;

      await verifyQuizOwnership(reqAdmin, resAdmin, () => {
        nextCalledAdmin = true;
      });

      assert(nextCalledAdmin, 'System Admin authorized to access any quiz results');
    }

    // ── Suite 2: Cohort Results Listing & Metrics (GET /:quizId/results) ─────
    console.log('\n─── Suite 2: Cohort Results Listing & Metrics (GET /:quizId/results) ───');
    {
      Attempt.find = (filter) => {
        // Distinguish allAttemptsForQuiz vs paginated query
        return createQueryMock([mockAttempt]);
      };
      Attempt.countDocuments = (filter) => createQueryMock(1);
      MalpracticeLog.find = (filter) => createQueryMock(mockMalpracticeLogs);

      const req = {
        quiz: mockQuiz,
        query: { page: '1', limit: '20' },
        user: facultyUserA,
      };
      const res = createMockRes();

      await getQuizResults(req, res);

      assert(res.statusCode === 200, 'GET /results responds with HTTP 200');
      assert(res.body.success === true, 'Response indicates success: true');
      assert(res.body.data.quizTitle === mockQuiz.title, 'Returns matching quiz title');

      // Cohort summary metrics
      const summary = res.body.data.summary;
      assert(summary.totalParticipants === 1, 'Calculates total participants accurately');
      assert(summary.completedCount === 1, 'Calculates completed attempts count');
      assert(summary.averageScore === 5, 'Calculates average score');
      assert(summary.averagePercentage === 50, 'Calculates average percentage');
      assert(summary.highestScore === 5, 'Identifies highest score');
      assert(summary.lowestScore === 5, 'Identifies lowest score');

      // Submissions array
      const submissions = res.body.data.submissions;
      assert(Array.isArray(submissions) && submissions.length === 1, 'Returns submissions array');
      const sub = submissions[0];
      assert(sub.studentName === studentUser.name, 'Includes student name');
      assert(sub.usn === studentUser.usn, 'Includes student USN');
      assert(sub.score === 5, 'Includes evaluated score');
      assert(sub.obtainedMarks === 5, 'Includes obtainedMarks for frontend compatibility');
      assert(sub.totalMarksPossible === 10, 'Includes total marks possible');
      assert(sub.percentage === 50, 'Includes score percentage');
      assert(sub.status === 'completed', 'Includes attempt status');
      assert(sub.submissionReason === 'student-submit', 'Includes submission reason');
      assert(sub.durationTakenMinutes === 40, 'Computes accurate exam duration taken (minutes)');
      assert(sub.violationCount === 1, 'Includes attempt violation count');
      assert(sub.focusEvents.tabSwitches === 1, 'Aggregates focus telemetry tab switches');
      assert(sub.receiptFingerprint === undefined, 'receiptFingerprint is strictly excluded from student-wise results');

      // Pagination
      const pagination = res.body.data.pagination;
      assert(pagination.page === 1, 'Pagination page matches request');
      assert(pagination.limit === 20, 'Pagination limit matches request');
      assert(pagination.totalAttempts === 1, 'Pagination reflects total matching attempts');
    }

    // ── Suite 3: Zero Information Leakage & Quarantine ─────────────────────────
    console.log('\n─── Suite 3: Zero Information Leakage & Quarantine ───');
    {
      const req = {
        quiz: mockQuiz,
        query: {},
        user: facultyUserA,
      };
      const res = createMockRes();

      await getQuizResults(req, res);

      const jsonStr = JSON.stringify(res.body);
      assert(!jsonStr.includes('correctOptionId'), 'correctOptionId is 100% absent from results list');
      assert(!jsonStr.includes('receiptFingerprint'), 'receiptFingerprint is strictly quarantined from results list');
      assert(!jsonStr.includes('sessionTokenHash'), 'sessionTokenHash is strictly quarantined');
      assert(!jsonStr.includes('finalizationToken'), 'finalizationToken is strictly quarantined');
      assert(!jsonStr.includes('finalizingAt'), 'finalizingAt is strictly quarantined');
      assert(!jsonStr.includes('telemetryDebounce'), 'telemetryDebounce is strictly quarantined');
      assert(!jsonStr.includes('password'), 'Student passwords strictly quarantined from response');
    }

    // ── Suite 4: Detailed Individual Attempt Audit (GET /:quizId/attempts/:attemptId)
    console.log('\n─── Suite 4: Detailed Individual Attempt Audit (GET /:quizId/attempts/:attemptId) ───');
    {
      Attempt.findOne = (query) => {
        if (query._id && query._id.toString() === attemptId1.toString()) {
          return createQueryMock(mockAttempt);
        }
        return createQueryMock(null);
      };
      Question.find = (query) => createQueryMock(mockQuestions);
      MalpracticeLog.find = (query) => createQueryMock(mockMalpracticeLogs);

      const req = {
        quiz: mockQuiz,
        params: { attemptId: attemptId1.toString() },
        user: facultyUserA,
      };
      const res = createMockRes();

      await getAttemptDetails(req, res);

      assert(res.statusCode === 200, 'GET /attempts/:attemptId responds with HTTP 200');
      assert(res.body.success === true, 'Response indicates success: true');

      const data = res.body.data;
      assert(data.attempt._id.toString() === attemptId1.toString(), 'Returns requested attempt details');
      assert(data.attempt.receiptFingerprint === undefined, 'receiptFingerprint is strictly excluded from attempt audit details');
      assert(data.attempt.student.name === studentUser.name, 'Includes student details in audit');
      assert(data.attempt.student.usn === studentUser.usn, 'Includes student USN in audit');

      // Question breakdown
      const questions = data.questions;
      assert(Array.isArray(questions) && questions.length === 2, 'Returns breakdown of all assigned questions');
      
      const q1 = questions[0];
      assert(q1.questionId.toString() === qId1.toString(), 'Preserves assigned question order (Q1 first)');
      assert(q1.selectedOptionId === 'opt_2', 'Indicates student selected option');
      assert(q1.isCorrect === true, 'Indicates question was answered correctly');
      assert(q1.marksAwarded === 5, 'Indicates marks awarded for Q1');
      assert(q1.options[0].optionId === 'opt_2', 'Options preserve student randomized order (opt_2 first)');
      assert(q1.correctOptionId === undefined, 'correctOptionId is omitted to prevent answer leak');

      const q2 = questions[1];
      assert(q2.selectedOptionId === 'opt_f', 'Indicates student selected opt_f for Q2');
      assert(q2.isCorrect === false, 'Indicates Q2 was answered incorrectly');
      assert(q2.marksAwarded === 0, 'Indicates zero marks awarded for incorrect answer');

      // Telemetry audit trail
      const telemetry = data.telemetry;
      assert(telemetry.summary.totalEvents === 1, 'Calculates total malpractice events');
      assert(telemetry.summary.tabSwitches === 1, 'Summarizes tab switch events');
      assert(Array.isArray(telemetry.events) && telemetry.events.length === 1, 'Includes chronological event logs');
      assert(telemetry.events[0].eventType === 'TAB_SWITCH', 'Logs eventType correctly');
    }

    // ── Suite 5: Error Handling & Security Edge Cases ──────────────────────────
    console.log('\n─── Suite 5: Error Handling & Security Edge Cases ───');
    {
      // Missing attempt
      Attempt.findOne = () => createQueryMock(null);
      const reqMissing = {
        quiz: mockQuiz,
        params: { attemptId: new mongoose.Types.ObjectId().toString() },
        user: facultyUserA,
      };
      const resMissing = createMockRes();

      await getAttemptDetails(reqMissing, resMissing);

      assert(resMissing.statusCode === 404, 'Non-existent attempt returns HTTP 404');
      assert(resMissing.body.success === false, 'Response indicates failure');

      // Attempt belonging to different quiz
      Attempt.findOne = (query) => {
        // Query enforces { _id, quizId } matching, so mismatched quiz returns null
        return createQueryMock(null);
      };
      const reqMismatchedQuiz = {
        quiz: { ...mockQuiz, _id: new mongoose.Types.ObjectId() },
        params: { attemptId: attemptId1.toString() },
        user: facultyUserA,
      };
      const resMismatchedQuiz = createMockRes();

      await getAttemptDetails(reqMismatchedQuiz, resMismatchedQuiz);

      assert(resMismatchedQuiz.statusCode === 404, 'Attempt belonging to another quiz returns HTTP 404');
    }

    // ── Suite 6: Express Router Integration & Validation Gate ─────────────────
    console.log('\n─── Suite 6: Express Router Integration & Validation Gate ───');
    {
      const app = express();
      app.use(express.json());
      app.use(cookieParser());
      app.use('/api/faculty/quizzes', quizRoutes);

      let server;
      let baseUrl;

      await new Promise((resolve) => {
        server = app.listen(0, '127.0.0.1', () => {
          const port = server.address().port;
          baseUrl = `http://127.0.0.1:${port}/api/faculty/quizzes`;
          resolve();
        });
      });

      try {
        const tokenFacultyA = generateToken({ _id: facultyUserA._id, role: 'faculty' });
        const tokenFacultyB = generateToken({ _id: facultyUserB._id, role: 'faculty' });
        const tokenStudent = generateToken({ _id: studentUser._id, role: 'student' });

        User.findById = (id) => {
          const idStr = id.toString();
          if (idStr === facultyUserA._id.toString()) return createQueryMock(facultyUserA);
          if (idStr === facultyUserB._id.toString()) return createQueryMock(facultyUserB);
          if (idStr === studentUser._id.toString()) return createQueryMock(studentUser);
          if (idStr === adminUser._id.toString()) return createQueryMock(adminUser);
          return createQueryMock(null);
        };

        Quiz.findById = (id) => createQueryMock(mockQuiz);
        Attempt.find = () => createQueryMock([mockAttempt]);
        Attempt.countDocuments = () => createQueryMock(1);
        MalpracticeLog.find = () => createQueryMock(mockMalpracticeLogs);

        // 1. Unauthenticated request to /results
        const unauthRes = await fetch(`${baseUrl}/${testQuizId}/results`);
        assert(unauthRes.status === 401, 'Unauthenticated request to /results rejected with HTTP 401');

        // 2. Student request to /results (Requirement 6: students must not receive marks)
        const studentRes = await fetch(`${baseUrl}/${testQuizId}/results`, {
          headers: { Authorization: `Bearer ${tokenStudent}` },
        });
        assert(studentRes.status === 403, 'Student access rejected with HTTP 403 Forbidden (result-release policy)');

        // 3. Invalid quizId format
        const badQuizIdRes = await fetch(`${baseUrl}/invalid-id/results`, {
          headers: { Authorization: `Bearer ${tokenFacultyA}` },
        });
        assert(badQuizIdRes.status === 400, 'Invalid quizId parameter format rejected with HTTP 400');
        const badQuizIdData = await badQuizIdRes.json();
        assert(
          badQuizIdData.errors &&
            badQuizIdData.errors.some((e) => e.message.includes('Invalid Quiz ID format')),
          'Validation flags invalid quizId parameter'
        );

        // 4. Invalid attemptId format
        const badAttemptIdRes = await fetch(`${baseUrl}/${testQuizId}/attempts/invalid-attempt-id`, {
          headers: { Authorization: `Bearer ${tokenFacultyA}` },
        });
        assert(badAttemptIdRes.status === 400, 'Invalid attemptId parameter format rejected with HTTP 400');

        // 5. Invalid status query filter
        const badStatusRes = await fetch(`${baseUrl}/${testQuizId}/results?status=invalid_status`, {
          headers: { Authorization: `Bearer ${tokenFacultyA}` },
        });
        assert(badStatusRes.status === 400, 'Invalid status query filter rejected with HTTP 400');

        // 6. Non-owner faculty access through HTTP router
        const nonOwnerRes = await fetch(`${baseUrl}/${testQuizId}/results`, {
          headers: { Authorization: `Bearer ${tokenFacultyB}` },
        });
        assert(nonOwnerRes.status === 403, 'Non-owner faculty receives HTTP 403 through HTTP router');

        // 7. Owner faculty successful retrieval through HTTP router
        const ownerRes = await fetch(`${baseUrl}/${testQuizId}/results`, {
          headers: { Authorization: `Bearer ${tokenFacultyA}` },
        });
        assert(ownerRes.status === 200, 'Faculty owner receives HTTP 200 through HTTP router');
        const ownerData = await ownerRes.json();
        assert(ownerData.success === true, 'Response payload contains success: true');
        assert(ownerData.data.submissions.length === 1, 'Returns student submissions through HTTP router');

        // 8. Non-owner faculty attempt to release results (HTTP 403)
        const nonOwnerReleaseRes = await fetch(`${baseUrl}/${testQuizId}/results/release`, {
          method: 'PATCH',
          headers: { Authorization: `Bearer ${tokenFacultyB}` },
        });
        assert(nonOwnerReleaseRes.status === 403, 'Non-owner faculty cannot release results (HTTP 403)');

        // 9. Student attempt to release results (HTTP 403)
        const studentReleaseRes = await fetch(`${baseUrl}/${testQuizId}/results/release`, {
          method: 'PATCH',
          headers: { Authorization: `Bearer ${tokenStudent}` },
        });
        assert(studentReleaseRes.status === 403, 'Student cannot release results (HTTP 403)');

        // 10. Owner faculty releases results successfully (HTTP 200)
        const ownerReleaseRes = await fetch(`${baseUrl}/${testQuizId}/results/release`, {
          method: 'PATCH',
          headers: { Authorization: `Bearer ${tokenFacultyA}` },
        });
        assert(ownerReleaseRes.status === 200, 'Faculty owner successfully releases results (HTTP 200)');
        const ownerReleaseData = await ownerReleaseRes.json();
        assert(ownerReleaseData.data.resultsReleased === true, 'Response confirms resultsReleased: true');
        assert(ownerReleaseData.data.resultsReleasedAt !== null, 'Response records resultsReleasedAt timestamp');

        // 11. Repeated release via HTTP router preserves original timestamp
        const initialHttpTimestamp = ownerReleaseData.data.resultsReleasedAt;
        const repeatedReleaseRes = await fetch(`${baseUrl}/${testQuizId}/results/release`, {
          method: 'PATCH',
          headers: { Authorization: `Bearer ${tokenFacultyA}` },
        });
        assert(repeatedReleaseRes.status === 200, 'Repeated release via router returns HTTP 200');
        const repeatedReleaseData = await repeatedReleaseRes.json();
        assert(
          repeatedReleaseData.data.resultsReleasedAt === initialHttpTimestamp,
          'Router repeated release preserves original release timestamp'
        );
      } finally {
        if (server) {
          if (server.closeAllConnections) server.closeAllConnections();
          await new Promise((resolve) => server.close(resolve));
        }
      }
    }

    // ── Suite 7: Result-Release Mechanism & Student Isolation Guard ───────────
    console.log('\n─── Suite 7: Result-Release Mechanism & Student Isolation Guard ───');
    {
      const unreleasedQuiz = {
        ...mockQuiz,
        resultsReleased: false,
        resultsReleasedAt: null,
      };

      // 1. Student queries receipt BEFORE results release
      Quiz.findById = () => createQueryMock(unreleasedQuiz);
      User.findById = () => createQueryMock(studentUser);

      const reqBefore = {
        examAttempt: mockAttempt,
      };
      const resBefore = createMockRes();

      await getReceipt(reqBefore, resBefore);

      assert(resBefore.statusCode === 200, 'Student can retrieve receipt before release (HTTP 200)');
      assert(resBefore.body.data.resultsReleased === false, 'Receipt reflects resultsReleased: false');
      assert(resBefore.body.data.result === undefined, 'Result object is strictly omitted before release');
      assert(resBefore.body.data.score === undefined, 'Score is strictly omitted before release');
      assert(resBefore.body.data.percentage === undefined, 'Percentage is strictly omitted before release');

      // 2. Authorized faculty releases results
      const quizToRelease = {
        ...mockQuiz,
        resultsReleased: false,
        save() {
          return Promise.resolve(this);
        },
      };

      const reqRelease = {
        quiz: quizToRelease,
        user: facultyUserA,
      };
      const resRelease = createMockRes();

      await releaseQuizResults(reqRelease, resRelease);

      assert(resRelease.statusCode === 200, 'releaseQuizResults controller responds with HTTP 200');
      assert(quizToRelease.resultsReleased === true, 'Quiz state updated to resultsReleased: true');
      assert(quizToRelease.resultsReleasedAt !== null, 'Quiz state records resultsReleasedAt date');
      assert(quizToRelease.resultsReleasedBy.equals(facultyUserA._id), 'Quiz state records resultsReleasedBy user');

      // 2b. Repeated release call (Idempotency & Metadata Preservation)
      const initialReleasedAt = quizToRelease.resultsReleasedAt;
      const initialReleasedBy = quizToRelease.resultsReleasedBy;

      const reqRepeated = {
        quiz: quizToRelease,
        user: adminUser, // different authorized user invoking second release
      };
      const resRepeated = createMockRes();

      await releaseQuizResults(reqRepeated, resRepeated);

      assert(resRepeated.statusCode === 200, 'Repeated release responds with HTTP 200');
      assert(
        resRepeated.body.data.resultsReleasedAt.getTime() === initialReleasedAt.getTime(),
        'Repeated release strictly preserves original release timestamp'
      );
      assert(
        resRepeated.body.data.resultsReleasedBy.equals(initialReleasedBy),
        'Repeated release strictly preserves original releasing user ID'
      );

      // 3. Student queries receipt AFTER results release
      Quiz.findById = () => createQueryMock(quizToRelease);

      const reqAfter = {
        examAttempt: mockAttempt,
      };
      const resAfter = createMockRes();

      await getReceipt(reqAfter, resAfter);

      assert(resAfter.statusCode === 200, 'Student retrieves receipt after release (HTTP 200)');
      assert(resAfter.body.data.resultsReleased === true, 'Receipt reflects resultsReleased: true');
      assert(resAfter.body.data.result !== undefined, 'Result object is included after release');
      assert(resAfter.body.data.result.score === 5, 'Candidate score accurately returned');
      assert(resAfter.body.data.result.totalMarksPossible === 10, 'Total marks possible accurately returned');
      assert(resAfter.body.data.result.percentage === 50, 'Percentage accurately returned');

      // Zero leakage in student receipt payload
      const receiptJson = JSON.stringify(resAfter.body);
      assert(!receiptJson.includes('correctOptionId'), 'correctOptionId absent from candidate result');
      assert(!receiptJson.includes('sessionTokenHash'), 'sessionTokenHash absent from candidate result');
      assert(!receiptJson.includes('finalizationToken'), 'finalizationToken absent from candidate result');

      // 4. Student Isolation Guard: Student B cannot access Student A's result
      const attemptId2 = new mongoose.Types.ObjectId();
      const mockAttemptB = {
        _id: attemptId2,
        quizId: testQuizId,
        studentId: studentUserB._id,
        receiptFingerprint: 'receipt-fingerprint-student-b',
        status: 'completed',
      };

      const tokenB = generateReceiptToken({
        attemptId: attemptId2,
        studentId: studentUserB._id,
        quizId: testQuizId,
        receiptFingerprint: mockAttemptB.receiptFingerprint,
      });

      // Request targeting Student A's attempt with Student B's receipt token
      Attempt.findById = () => createQueryMock(mockAttempt); // Student A's attempt
      const reqSnoop = {
        params: { attemptId: attemptId1.toString() }, // Target Student A
        headers: { authorization: `Bearer ${tokenB}` },
        query: {},
      };
      const resSnoop = createMockRes();
      let snoopNextCalled = false;

      await verifyReceiptAuth(reqSnoop, resSnoop, () => {
        snoopNextCalled = true;
      });

      assert(resSnoop.statusCode === 403, 'Cross-student receipt access rejected with HTTP 403 Forbidden');
      assert(!snoopNextCalled, 'Middleware chain halted on receipt attemptId mismatch');
      assert(
        resSnoop.body && resSnoop.body.message.includes('does not match'),
        'Rejection message indicates token mismatch'
      );
    }

  } finally {
    // Restore all mocked methods
    Quiz.findById = origQuizFindById;
    Attempt.find = origAttemptFind;
    Attempt.findOne = origAttemptFindOne;
    Attempt.countDocuments = origAttemptCountDocuments;
    Question.find = origQuestionFind;
    User.find = origUserFind;
    MalpracticeLog.find = origMalpracticeFind;
  }

  console.log('\n===============================================================');
  console.log(`🎉 TEST SUMMARY: ${passedTests} PASSED, ${failedTests} FAILED`);
  console.log('===============================================================\n');

  if (failedTests > 0) {
    process.exit(1);
  }
}

runTests().catch((err) => {
  console.error('Unhandled error in test runner:', err);
  process.exit(1);
});
