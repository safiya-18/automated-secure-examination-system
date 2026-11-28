/**
 * Exam Controller — Phase 6 Task 2
 *
 * Handles public quiz information and student exam entry/resumption.
 *
 * Security Guarantees:
 * - Zero answer-key leakage: correctOptionId is never present in any student response.
 * - Zero identity enumeration: any USN / name / accountStatus mismatch returns identical 401.
 * - Resumption checked before availability window: an in-progress attempt may resume within
 *   examExpiresAt + 60 s even after quiz.endTime has passed.
 * - New attempts are strictly barred outside the quiz.startTime–quiz.endTime window.
 * - submissionReason is null for new in-progress attempts; never 'student-submit' at creation.
 */

const mongoose = require('mongoose');
const { Quiz, Question, Attempt, User } = require('../models');
const quizService = require('../utils/quizService');
const { calculateExamExpiry, generateExamSessionToken } = require('../utils/examToken');
const { evaluateAndFinalizeAttempt } = require('../utils/evaluationService');

// ─── Helpers ─────────────────────────────────────────────────────────────────

/**
 * Normalize a name for case-insensitive, whitespace-collapsed full-name comparison.
 * trim → lowercase → collapse internal whitespace runs to single space.
 */
function normalizeName(name) {
  if (typeof name !== 'string') return '';
  return name.trim().toLowerCase().replace(/\s+/g, ' ');
}

/**
 * Validate that a string is a syntactically valid MongoDB ObjectId.
 */
function isValidObjectId(id) {
  return mongoose.Types.ObjectId.isValid(id) && String(new mongoose.Types.ObjectId(id)) === String(id);
}

// ─── GET /api/exams/:quizId/public-info ──────────────────────────────────────

/**
 * Returns public quiz metadata only — no questions, no options, no faculty data.
 * Accessible without authentication (students follow a link/QR code).
 */
const getPublicInfo = async (req, res) => {
  try {
    const { quizId } = req.params;

    if (!isValidObjectId(quizId)) {
      return res.status(400).json({ success: false, message: 'Invalid quiz ID format.' });
    }

    const quiz = await Quiz.findById(quizId).lean();
    if (!quiz) {
      return res.status(404).json({ success: false, message: 'Quiz not found.' });
    }

    if (quiz.status !== 'published') {
      return res.status(403).json({
        success: false,
        message: 'Quiz is not published or open for examination.',
      });
    }

    const now = new Date();
    const isOpen = now >= new Date(quiz.startTime) && now <= new Date(quiz.endTime);
    const isUpcoming = now < new Date(quiz.startTime);
    const isClosed = now > new Date(quiz.endTime);

    return res.status(200).json({
      success: true,
      data: {
        _id: quiz._id,
        title: quiz.title,
        description: quiz.description || '',
        duration: quiz.duration,
        totalMarks: quiz.totalMarks,
        questionsPerStudent: quiz.questionsPerStudent,
        startTime: quiz.startTime,
        endTime: quiz.endTime,
        maxAttempts: quiz.maxAttempts,
        isOpen,
        isUpcoming,
        isClosed,
      },
    });
  } catch (error) {
    return res.status(500).json({
      success: false,
      message: 'Failed to retrieve quiz information.',
      error: error.message,
    });
  }
};

// ─── POST /api/exams/:quizId/verify-start ────────────────────────────────────

/**
 * Student exam entry and attempt creation / resumption endpoint.
 *
 * Order of operations (from finalized plan):
 *   A. Student identity verification (USN + full name, anti-enumeration).
 *   B. Quiz existence and publication check.
 *   C. Existing in-progress attempt check → Resumption or Expiry finalization.
 *   D. (Only if no active attempt) Availability window + quota + create new attempt.
 */
const verifyStart = async (req, res) => {
  try {
    const { quizId } = req.params;
    const { usn, studentName } = req.body;

    // ── Input validation ─────────────────────────────────────────────────────
    if (!isValidObjectId(quizId)) {
      return res.status(400).json({ success: false, message: 'Invalid quiz ID format.' });
    }

    if (!usn || typeof usn !== 'string' || !usn.trim()) {
      return res.status(400).json({ success: false, message: 'USN is required.' });
    }

    if (!studentName || typeof studentName !== 'string' || !studentName.trim()) {
      return res.status(400).json({ success: false, message: 'Student name is required.' });
    }

    // ── Step A: Student identity verification ────────────────────────────────
    // Generic 401 for every failure — no enumeration leakage.
    const IDENTITY_FAIL = { success: false, message: 'Invalid USN or student name' };

    const normalizedUsn = usn.trim().toUpperCase();
    const student = await User.findOne({ usn: normalizedUsn, role: 'student' });

    if (!student) {
      return res.status(401).json(IDENTITY_FAIL);
    }

    if (student.accountStatus !== 'active') {
      return res.status(401).json(IDENTITY_FAIL);
    }

    if (normalizeName(student.name) !== normalizeName(studentName)) {
      return res.status(401).json(IDENTITY_FAIL);
    }

    // ── Step B: Quiz existence and publication ───────────────────────────────
    const quiz = await Quiz.findById(quizId);
    if (!quiz) {
      return res.status(404).json({ success: false, message: 'Quiz not found.' });
    }

    if (quiz.status !== 'published') {
      return res.status(403).json({
        success: false,
        message: 'Quiz is not published or open for examination.',
      });
    }

    // ── Step C: Existing in-progress attempt check (BEFORE availability window) ──
    const existingAttempts = await Attempt.find({
      studentId: student._id,
      quizId: quiz._id,
    });

    const activeAttempt = existingAttempts.find((a) => a.status === 'in-progress');

    if (activeAttempt) {
      const examExpiresAt = calculateExamExpiry(
        activeAttempt.startTime,
        quiz.duration,
        quiz.endTime
      );
      const now = Date.now();
      const graceDeadlineMs = examExpiresAt.getTime() + 60_000;

      // Branch 1a: Beyond grace period — evaluate and close the expired attempt.
      if (now > graceDeadlineMs) {
        await evaluateAndFinalizeAttempt(activeAttempt._id, {
          submissionReason: 'timer-expiry',
          finalizedAt: new Date(graceDeadlineMs),
        });
        return res.status(403).json({
          success: false,
          message: 'Examination time has expired. This attempt has been evaluated and closed.',
        });
      }

      // Branch 1b: Within grace period — resume the attempt.
      // Load questions and preserve original order and answers.
      const allQuestions = await Question.find({ quizId: quiz._id }).lean();

      // Sanitize for student — strips correctOptionId strictly.
      const sanitizedQuestions = quizService.sanitizeQuestionsForStudent(
        allQuestions,
        activeAttempt.assignedQuestionOrder,
        activeAttempt.assignedOptionOrder
      );

      // Remaining editing seconds (0 if past examExpiresAt but still within grace).
      const remainingEditSeconds = Math.max(
        0,
        Math.floor((examExpiresAt.getTime() - now) / 1000)
      );

      // Issue refreshed session token (invalidates any older tab sessions).
      const { token, tokenHash } = generateExamSessionToken({
        attemptId: activeAttempt._id,
        studentId: student._id,
        quizId: quiz._id,
        expiresAt: new Date(graceDeadlineMs),
      });

      // Atomically update the session token hash.
      await Attempt.findByIdAndUpdate(activeAttempt._id, {
        $set: { sessionTokenHash: tokenHash },
      });

      return res.status(200).json({
        success: true,
        resumed: true,
        attemptId: activeAttempt._id,
        sessionToken: token,
        expiresAt: examExpiresAt,
        remainingSeconds: remainingEditSeconds,
        questions: sanitizedQuestions,
        submittedAnswers: activeAttempt.submittedAnswers,
      });
    }

    // ── Step D: No active attempt — new attempt path ─────────────────────────

    // D-1: Strict availability window enforcement (only for new attempts).
    const now = new Date();
    if (now < quiz.startTime || now > quiz.endTime) {
      return res.status(403).json({
        success: false,
        message:
          'Examination window is not active. New attempts cannot be started outside the scheduled window.',
      });
    }

    // D-2: Attempt quota enforcement.
    const maxAttemptNumber = existingAttempts.reduce(
      (max, a) => Math.max(max, a.attemptNumber || 0),
      0
    );
    const nextAttemptNumber = maxAttemptNumber + 1;

    if (
      existingAttempts.length >= quiz.maxAttempts ||
      maxAttemptNumber >= quiz.maxAttempts
    ) {
      return res.status(403).json({
        success: false,
        message: 'Maximum attempt limit reached. You cannot start a new attempt.',
      });
    }

    // D-3: Fetch question bank and allocate.
    const allQuestions = await Question.find({ quizId: quiz._id }).lean();

    if (allQuestions.length === 0) {
      return res.status(503).json({
        success: false,
        message: 'No questions are available for this examination.',
      });
    }

    const allocation = quizService.generateStudentExamAllocation(quiz, allQuestions);
    const startTime = new Date();
    const examExpiresAt = calculateExamExpiry(startTime, quiz.duration, quiz.endTime);
    const graceDeadlineMs = examExpiresAt.getTime() + 60_000;

    // D-4: Create attempt document.
    const newAttempt = new Attempt({
      studentId: student._id,
      quizId: quiz._id,
      attemptNumber: nextAttemptNumber,
      assignedQuestionOrder: allocation.assignedQuestionOrder,
      assignedOptionOrder: allocation.assignedOptionOrder,
      totalMarksPossible: allocation.totalMarksPossible,
      startTime,
      status: 'in-progress',
      submissionReason: null, // CRITICAL: never 'student-submit' at creation
      submittedAnswers: [],
    });

    // D-5: Generate session token before saving.
    const { token, tokenHash } = generateExamSessionToken({
      attemptId: newAttempt._id,
      studentId: student._id,
      quizId: quiz._id,
      expiresAt: new Date(graceDeadlineMs),
    });

    newAttempt.sessionTokenHash = tokenHash;

    try {
      await newAttempt.save();
    } catch (saveError) {
      // D-6: Concurrency / duplicate-key recovery (rapid double-clicks create race condition).
      if (saveError.code === 11000) {
        // Another concurrent request created the attempt. Find and resume it.
        const racedAttempt = await Attempt.findOne({
          studentId: student._id,
          quizId: quiz._id,
          status: 'in-progress',
        });
        if (!racedAttempt) {
          return res.status(409).json({
            success: false,
            message: 'Duplicate attempt detected. Please try again.',
          });
        }

        const racedExpiry = calculateExamExpiry(
          racedAttempt.startTime,
          quiz.duration,
          quiz.endTime
        );
        const racedGraceMs = racedExpiry.getTime() + 60_000;
        const { token: racedToken, tokenHash: racedHash } = generateExamSessionToken({
          attemptId: racedAttempt._id,
          studentId: student._id,
          quizId: quiz._id,
          expiresAt: new Date(racedGraceMs),
        });
        await Attempt.findByIdAndUpdate(racedAttempt._id, {
          $set: { sessionTokenHash: racedHash },
        });

        const sanitized = quizService.sanitizeQuestionsForStudent(
          allQuestions,
          racedAttempt.assignedQuestionOrder,
          racedAttempt.assignedOptionOrder
        );

        return res.status(200).json({
          success: true,
          resumed: true,
          attemptId: racedAttempt._id,
          sessionToken: racedToken,
          expiresAt: racedExpiry,
          remainingSeconds: Math.max(
            0,
            Math.floor((racedExpiry.getTime() - Date.now()) / 1000)
          ),
          questions: sanitized,
          submittedAnswers: racedAttempt.submittedAnswers,
        });
      }
      throw saveError;
    }

    // D-7: Sanitize questions for student.
    const sanitizedQuestions = quizService.sanitizeQuestionsForStudent(
      allQuestions,
      newAttempt.assignedQuestionOrder,
      newAttempt.assignedOptionOrder
    );

    return res.status(201).json({
      success: true,
      resumed: false,
      attemptId: newAttempt._id,
      sessionToken: token,
      expiresAt: examExpiresAt,
      remainingSeconds: Math.floor((examExpiresAt.getTime() - startTime.getTime()) / 1000),
      questions: sanitizedQuestions,
      submittedAnswers: [],
    });
  } catch (error) {
    return res.status(500).json({
      success: false,
      message: 'Failed to process examination entry.',
      error: error.message,
    });
  }
};

module.exports = {
  getPublicInfo,
  verifyStart,
};

