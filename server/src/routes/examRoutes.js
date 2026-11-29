/**
 * Exam Routes — Phase 6
 *
 * Student-facing routes for examination lifecycle:
 *   GET   /api/exams/:quizId/public-info          → getPublicInfo (no auth required)
 *   POST  /api/exams/:quizId/verify-start         → verifyStart (inline USN + full name verification)
 *   PATCH /api/exams/attempts/:attemptId/answers  → saveAnswer (protected by verifyExamSession)
 *   POST  /api/exams/attempts/:attemptId/submit   → submitExam (protected by verifyExamSession)
 *   POST  /api/exams/attempts/:attemptId/telemetry→ recordTelemetry (protected by verifyExamSession)
 *   GET   /api/exams/attempts/:attemptId/receipt  → getReceipt (protected by verifyReceiptAuth)
 *   POST  /api/exams/attempts/:attemptId/receipt  → recoverReceipt (identity triad recovery)
 */

const express = require('express');
const router = express.Router();
const {
  getPublicInfo,
  verifyStart,
  saveAnswer,
  submitExam,
  recordTelemetry,
  getReceipt,
  recoverReceipt,
} = require('../controllers/examController');
const {
  verifyExamSession,
  verifyReceiptAuth,
} = require('../middleware/examSessionMiddleware');

// GET /api/exams/:quizId/public-info
// Returns sanitized quiz metadata. No authentication required.
router.get('/:quizId/public-info', getPublicInfo);

// POST /api/exams/:quizId/verify-start
// Verifies student identity and either creates a new attempt or resumes an existing one.
router.post('/:quizId/verify-start', verifyStart);

// PATCH /api/exams/attempts/:attemptId/answers
// Real-time answer saving with server-side timer enforcement (Task 3).
router.patch('/attempts/:attemptId/answers', verifyExamSession, saveAnswer);

// POST /api/exams/attempts/:attemptId/submit
// Examination submission and automatic evaluation (Task 4).
router.post('/attempts/:attemptId/submit', verifyExamSession, submitExam);

// POST /api/exams/attempts/:attemptId/telemetry
// Malpractice focus and proctoring telemetry logging (Task 4).
router.post('/attempts/:attemptId/telemetry', verifyExamSession, recordTelemetry);

// GET /api/exams/attempts/:attemptId/receipt
// Authenticated receipt retrieval via receipt token or active session (Task 4).
router.get('/attempts/:attemptId/receipt', verifyReceiptAuth, getReceipt);

// POST /api/exams/attempts/:attemptId/receipt
// Long-term zero-token receipt recovery via USN + Name + Email triad (Task 4).
router.post('/attempts/:attemptId/receipt', recoverReceipt);

module.exports = router;

