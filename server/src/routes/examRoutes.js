/**
 * Exam Routes — Phase 6 Task 2
 *
 * Student-facing routes for exam entry. No standard user authentication middleware is used here —
 * student identity is verified inline via USN + registered full name in verifyStart.
 *
 * Routes mounted in app.js under /api/exams:
 *   GET  /api/exams/:quizId/public-info   → getPublicInfo
 *   POST /api/exams/:quizId/verify-start  → verifyStart
 */

const express = require('express');
const router = express.Router();
const { getPublicInfo, verifyStart } = require('../controllers/examController');

// GET /api/exams/:quizId/public-info
// Returns sanitized quiz metadata. No authentication required.
router.get('/:quizId/public-info', getPublicInfo);

// POST /api/exams/:quizId/verify-start
// Verifies student identity and either creates a new attempt or resumes an existing one.
router.post('/:quizId/verify-start', verifyStart);

module.exports = router;

