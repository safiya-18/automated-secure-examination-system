/**
 * Exam Routes — Phase 6
 *
 * Student-facing routes for examination lifecycle:
 *   GET   /api/exams/:quizId/public-info          → getPublicInfo (no auth required)
 *   POST  /api/exams/:quizId/verify-start         → verifyStart (inline USN + full name verification)
 *   PATCH /api/exams/attempts/:attemptId/answers  → saveAnswer (protected by verifyExamSession)
 */

const express = require('express');
const router = express.Router();
const { getPublicInfo, verifyStart, saveAnswer } = require('../controllers/examController');
const { verifyExamSession } = require('../middleware/examSessionMiddleware');

// GET /api/exams/:quizId/public-info
// Returns sanitized quiz metadata. No authentication required.
router.get('/:quizId/public-info', getPublicInfo);

// POST /api/exams/:quizId/verify-start
// Verifies student identity and either creates a new attempt or resumes an existing one.
router.post('/:quizId/verify-start', verifyStart);

// PATCH /api/exams/attempts/:attemptId/answers
// Real-time answer saving with server-side timer enforcement (Task 3).
router.patch('/attempts/:attemptId/answers', verifyExamSession, saveAnswer);

module.exports = router;

