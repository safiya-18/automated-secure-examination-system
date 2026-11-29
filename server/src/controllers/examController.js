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
const { Quiz, Question, Attempt, User, MalpracticeLog } = require('../models');
const quizService = require('../utils/quizService');
const {
  calculateExamExpiry,
  generateExamSessionToken,
  generateReceiptToken,
} = require('../utils/examToken');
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

// ─── PATCH /api/exams/attempts/:attemptId/answers ────────────────────────────

/**
 * Real-time answer saving and server-side timer enforcement (Task 3).
 * Protected by verifyExamSession middleware.
 *
 * Guarantees:
 * - Rechecks authoritative server time immediately before persistence.
 * - Client-supplied timers or timestamps are strictly ignored.
 * - Rejects any unexpected or extra fields in the request body.
 * - Validates questionId against the student's assignedQuestionOrder.
 * - Validates selectedOptionId against the student's assignedOptionOrder (or allows null for clearing).
 * - Bounded retries with atomic updates prevent duplicate answers under race conditions.
 * - Preserves answers to all other questions.
 * - Rejects modifications if attempt status is completed or terminated.
 * - Never evaluates answers or exposes correctOptionId / evaluation data.
 */
const saveAnswer = async (req, res) => {
  try {
    const { attemptId } = req.params;

    if (!isValidObjectId(attemptId)) {
      return res.status(400).json({ success: false, message: 'Invalid attempt ID format.' });
    }

    // ── 1. Request body validation ───────────────────────────────────────────
    if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) {
      return res.status(400).json({
        success: false,
        message: 'Request body must be a valid JSON object.',
      });
    }

    // Reject missing, malformed or unexpected request fields
    const allowedKeys = ['questionId', 'selectedOptionId'];
    const bodyKeys = Object.keys(req.body);
    const unexpectedKeys = bodyKeys.filter((key) => !allowedKeys.includes(key));
    if (unexpectedKeys.length > 0) {
      return res.status(400).json({
        success: false,
        message: `Unexpected field(s) in request body: ${unexpectedKeys.join(', ')}.`,
      });
    }

    const { questionId, selectedOptionId } = req.body;

    if (!questionId || typeof questionId !== 'string' || !isValidObjectId(questionId.trim())) {
      return res.status(400).json({
        success: false,
        message: 'A valid questionId is required.',
      });
    }

    // selectedOptionId must be a non-empty string or explicit null
    if (selectedOptionId !== null && typeof selectedOptionId !== 'string') {
      return res.status(400).json({
        success: false,
        message: 'selectedOptionId must be a valid option ID string or null.',
      });
    }

    if (typeof selectedOptionId === 'string' && !selectedOptionId.trim()) {
      return res.status(400).json({
        success: false,
        message: 'selectedOptionId cannot be an empty whitespace string.',
      });
    }

    const trimmedQuestionId = questionId.trim();
    const trimmedOptionId = selectedOptionId !== null ? selectedOptionId.trim() : null;

    // ── 2. Validate question belongs to assignedQuestionOrder ────────────────
    const attempt = req.examAttempt;
    const isAssigned = (attempt.assignedQuestionOrder || []).some(
      (qId) => qId.toString() === trimmedQuestionId
    );

    if (!isAssigned) {
      return res.status(400).json({
        success: false,
        message: 'Question is not part of this examination attempt.',
      });
    }

    // ── 3. Validate option belongs to assigned question's option allocation ──
    if (trimmedOptionId !== null) {
      const optionEntry = (attempt.assignedOptionOrder || []).find(
        (entry) => entry.questionId.toString() === trimmedQuestionId
      );

      const isValidOption =
        optionEntry &&
        Array.isArray(optionEntry.shuffledOptionIds) &&
        optionEntry.shuffledOptionIds.includes(trimmedOptionId);

      if (!isValidOption) {
        return res.status(400).json({
          success: false,
          message: 'Invalid option selected for this question.',
        });
      }
    }

    // ── 4. Authoritative server-side timer enforcement ───────────────────────
    // Never trust frontend timers. Recheck server time immediately before DB write.
    const quiz = req.examQuiz;
    const examExpiresAt = calculateExamExpiry(attempt.startTime, quiz.duration, quiz.endTime);
    const now = Date.now();

    // Answer editing strictly closes at examExpiresAt (60s grace does NOT apply to answers)
    if (now > examExpiresAt.getTime()) {
      return res.status(403).json({
        success: false,
        message: 'Examination time has expired. Answer editing is closed.',
      });
    }

    // ── 5. Atomic persistence with bounded retries for concurrency ───────────
    const questionObjectId = new mongoose.Types.ObjectId(trimmedQuestionId);
    const maxRetries = 3;
    let updatedAttempt = null;
    const serverSavedAt = new Date();

    for (let retry = 0; retry < maxRetries; retry++) {
      // Re-verify timer before each write iteration
      if (Date.now() > examExpiresAt.getTime()) {
        return res.status(403).json({
          success: false,
          message: 'Examination time has expired. Answer editing is closed.',
        });
      }

      // Step A: Attempt to update an existing answer in the array
      updatedAttempt = await Attempt.findOneAndUpdate(
        {
          _id: attempt._id,
          status: 'in-progress',
          finalizingAt: null,
          'submittedAnswers.questionId': questionObjectId,
        },
        {
          $set: {
            'submittedAnswers.$.selectedOptionId': trimmedOptionId,
            'submittedAnswers.$.isCorrect': null,
            'submittedAnswers.$.marksAwarded': 0,
          },
        },
        { new: true }
      );

      if (updatedAttempt) {
        break; // Successfully updated existing answer
      }

      // Step B: Question not yet answered — atomically push new entry with unique guard
      updatedAttempt = await Attempt.findOneAndUpdate(
        {
          _id: attempt._id,
          status: 'in-progress',
          finalizingAt: null,
          'submittedAnswers.questionId': { $ne: questionObjectId }, // Concurrency guard
        },
        {
          $push: {
            submittedAnswers: {
              questionId: questionObjectId,
              selectedOptionId: trimmedOptionId,
              isCorrect: null,
              marksAwarded: 0,
            },
          },
        },
        { new: true }
      );

      if (updatedAttempt) {
        break; // Successfully pushed new answer
      }

      // If both update and push returned null, check if attempt is still in-progress
      const currentAttempt = await Attempt.findById(attempt._id).select('+finalizingAt');
      if (!currentAttempt || currentAttempt.status !== 'in-progress' || currentAttempt.finalizingAt) {
        return res.status(409).json({
          success: false,
          message: `Attempt is no longer active for answer editing. Current status: ${currentAttempt ? currentAttempt.status : 'not found'}.`,
        });
      }

      // If still in-progress, another concurrent request pushed the questionId
      // between Step A and Step B. The next retry iteration will hit Step A.
    }

    if (!updatedAttempt) {
      return res.status(409).json({
        success: false,
        message: 'Failed to save answer due to concurrent update conflicts. Please retry.',
      });
    }

    // ── 6. Response strictly free of answer keys / scores ────────────────────
    return res.status(200).json({
      success: true,
      message: 'Answer saved successfully',
      data: {
        questionId: trimmedQuestionId,
        selectedOptionId: trimmedOptionId,
        savedAt: serverSavedAt,
      },
    });
  } catch (error) {
    return res.status(500).json({
      success: false,
      message: 'Failed to save answer.',
      error: error.message,
    });
  }
};

// ─── Helpers for Telemetry & Receipt Recovery ────────────────────────────────

/**
 * Derives trusted server-side severity mapping based on malpractice eventType.
 * Client-supplied severity is never trusted directly.
 */
function deriveSeverity(eventType) {
  switch (eventType) {
    case 'DEVTOOLS_OPEN':
    case 'MULTIPLE_FACES':
      return 'CRITICAL';
    case 'NO_FACE':
    case 'AUDIO_ANOMALY':
      return 'HIGH';
    case 'FULLSCREEN_EXIT':
    case 'TAB_SWITCH':
      return 'MEDIUM';
    case 'PAGE_HIDDEN':
    case 'WINDOW_BLUR':
    default:
      return 'LOW';
  }
}

/**
 * Verifies whether an attempt document represents a genuinely finalized, complete attempt.
 *
 * Requirements for successful receipt issuance (HTTP 200):
 * 1. Status must be strictly 'completed' or 'terminated-malpractice'.
 * 2. receiptFingerprint must exist and be non-empty.
 * 3. submittedAt must exist as a valid date.
 */
function isCompleteFinalization(doc) {
  if (!doc) return false;
  const isFinalStatus = doc.status === 'completed' || doc.status === 'terminated-malpractice';
  return isFinalStatus && Boolean(doc.receiptFingerprint) && Boolean(doc.submittedAt);
}

/**
 * ARCHITECTURAL LIMITATION & SINGLE-PROCESS NOTICE:
 * The current rate limiter is an in-memory Map scoped strictly to a single Node.js process.
 * In a multi-instance or clustered production deployment, rate limits will NOT be
 * shared across worker processes or server nodes.
 * Distributed rate limiting (e.g., via Redis or atomic MongoDB token buckets) is
 * deferred to a future infrastructure milestone.
 */
const recoveryRateLimiter = new Map();
const MAX_RECOVERY_ATTEMPTS = 5;
const RECOVERY_WINDOW_MS = 15 * 60 * 1000; // 15 minutes

function checkRateLimit(key) {
  const now = Date.now();
  const entry = recoveryRateLimiter.get(key);
  if (!entry) return { allowed: true };
  if (now > entry.resetAt) {
    recoveryRateLimiter.delete(key);
    return { allowed: true };
  }
  if (entry.count >= MAX_RECOVERY_ATTEMPTS) {
    return { allowed: false, retryAfterSeconds: Math.ceil((entry.resetAt - now) / 1000) };
  }
  return { allowed: true };
}

function recordFailedAttempt(key) {
  const now = Date.now();
  const entry = recoveryRateLimiter.get(key);
  if (!entry || now > entry.resetAt) {
    recoveryRateLimiter.set(key, { count: 1, resetAt: now + RECOVERY_WINDOW_MS });
  } else {
    entry.count += 1;
  }
}

function resetRateLimit(key) {
  recoveryRateLimiter.delete(key);
}

// ─── POST /api/exams/attempts/:attemptId/submit ──────────────────────────────

/**
 * Examination submission endpoint.
 * Protected by verifyExamSession middleware.
 *
 * Guarantees:
 * - Idempotent receipt return if already finalized.
 * - Server timer enforcement with 60-second submission transmission grace period.
 * - Submissions arriving past grace window are forced to 'timer-expiry'.
 * - Atomic evaluation and receipt fingerprint persistence via evaluateAndFinalizeAttempt.
 * - HTTP 202 if another worker is actively in-flight finalizing.
 * - Zero score/answer key exposure in response.
 */
const submitExam = async (req, res) => {
  try {
    const { attemptId } = req.params;

    if (!isValidObjectId(attemptId)) {
      return res.status(400).json({ success: false, message: 'Invalid attempt ID format.' });
    }

    const attempt = req.examAttempt;

    // Idempotent return if already finalized
    if (attempt.status !== 'in-progress') {
      if (!isCompleteFinalization(attempt)) {
        return res.status(500).json({
          success: false,
          message: 'Examination attempt is finalized but missing required verification metadata.',
        });
      }

      const receiptToken = generateReceiptToken({
        attemptId: attempt._id,
        studentId: attempt.studentId,
        quizId: attempt.quizId,
        receiptFingerprint: attempt.receiptFingerprint,
      });

      return res.status(200).json({
        success: true,
        message:
          attempt.status === 'terminated-malpractice'
            ? 'Examination was terminated due to proctoring violations.'
            : 'Examination completed and submitted successfully.',
        data: {
          attemptId: attempt._id,
          attemptNumber: attempt.attemptNumber,
          submittedAt: attempt.submittedAt,
          receiptFingerprint: attempt.receiptFingerprint,
          status: attempt.status,
          receiptToken,
        },
      });
    }

    // Determine authoritative timing and grace window
    const examExpiresAt = req.examTiming.examExpiresAt;
    const graceCutoff = examExpiresAt.getTime() + 60_000;
    const now = Date.now();
    const isLate = now > graceCutoff || req.examTiming.isLateToken;
    const submissionReason = isLate ? 'timer-expiry' : 'student-submit';
    const finalizedAt = isLate ? new Date(graceCutoff) : new Date(now);

    const result = await evaluateAndFinalizeAttempt(attempt._id, {
      submissionReason,
      finalizedAt,
    });

    if (!result || result.isFinalizationPending || result.status === 'in-progress') {
      return res.status(202).json({
        success: false,
        pending: true,
        message: 'Examination finalization is in progress. Please check back momentarily.',
        retryAfterSeconds: 2,
      });
    }

    if (!isCompleteFinalization(result)) {
      return res.status(500).json({
        success: false,
        message: 'Examination finalization did not produce complete receipt metadata.',
      });
    }

    const receiptToken = generateReceiptToken({
      attemptId: result._id,
      studentId: result.studentId,
      quizId: result.quizId,
      receiptFingerprint: result.receiptFingerprint,
    });

    return res.status(200).json({
      success: true,
      message:
        result.status === 'terminated-malpractice'
          ? 'Examination was terminated due to proctoring violations.'
          : 'Examination completed and submitted successfully.',
      data: {
        attemptId: result._id,
        attemptNumber: result.attemptNumber,
        submittedAt: result.submittedAt,
        receiptFingerprint: result.receiptFingerprint,
        status: result.status,
        receiptToken,
      },
    });
  } catch (error) {
    return res.status(500).json({
      success: false,
      message: 'Failed to process examination submission.',
      error: error.message,
    });
  }
};

// ─── POST /api/exams/attempts/:attemptId/telemetry ───────────────────────────

/**
 * Malpractice telemetry logging endpoint.
 * Protected by verifyExamSession middleware.
 *
 * Guarantees:
 * - Rolling-window continuous deduplication (2500ms sliding window).
 * - Client-supplied student/quiz/attempt/severity discarded in favor of authoritative server derivation.
 * - Increments violationCount atomically only for non-debounced events.
 * - Proctoring auto-termination when violationCount crosses threshold.
 */
const recordTelemetry = async (req, res) => {
  try {
    const { attemptId } = req.params;

    if (!isValidObjectId(attemptId)) {
      return res.status(400).json({ success: false, message: 'Invalid attempt ID format.' });
    }

    if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) {
      return res.status(400).json({ success: false, message: 'Request body must be a valid JSON object.' });
    }

    const allowedKeys = ['eventType', 'eventDescription'];
    const bodyKeys = Object.keys(req.body);
    const unexpectedKeys = bodyKeys.filter((k) => !allowedKeys.includes(k));
    if (unexpectedKeys.length > 0) {
      return res.status(400).json({
        success: false,
        message: `Unexpected field(s) in request body: ${unexpectedKeys.join(', ')}.`,
      });
    }

    const { eventType, eventDescription } = req.body;

    const validEventTypes = [
      'TAB_SWITCH',
      'PAGE_HIDDEN',
      'WINDOW_BLUR',
      'FULLSCREEN_EXIT',
      'DEVTOOLS_OPEN',
      'MULTIPLE_FACES',
      'NO_FACE',
      'AUDIO_ANOMALY',
      'OTHER',
    ];

    if (!eventType || typeof eventType !== 'string' || !validEventTypes.includes(eventType.trim())) {
      return res.status(400).json({
        success: false,
        message: `Invalid or missing eventType. Must be one of: ${validEventTypes.join(', ')}.`,
      });
    }

    if (!eventDescription || typeof eventDescription !== 'string' || !eventDescription.trim()) {
      return res.status(400).json({
        success: false,
        message: 'eventDescription is required and must be a non-empty string.',
      });
    }

    if (eventDescription.trim().length > 500) {
      return res.status(400).json({
        success: false,
        message: 'eventDescription cannot exceed 500 characters.',
      });
    }

    const trimmedEventType = eventType.trim();
    const trimmedDescription = eventDescription.trim();
    const attempt = req.examAttempt;

    // Continuous rolling-window debounce: 2500ms sliding window with finalizingAt guard
    const DEBOUNCE_WINDOW_MS = 2500;
    const now = new Date();
    const windowStart = new Date(now.getTime() - DEBOUNCE_WINDOW_MS);
    const fieldPath = `telemetryDebounce.${trimmedEventType}`;

    const updatedAttempt = await Attempt.findOneAndUpdate(
      {
        _id: attempt._id,
        status: 'in-progress',
        finalizingAt: null, // Concurrency Guard: reject increment if attempt is finalizing
        $or: [
          { [fieldPath]: { $exists: false } },
          { [fieldPath]: null },
          { [fieldPath]: { $lt: windowStart } },
        ],
      },
      {
        $inc: { violationCount: 1 },
        $set: { [fieldPath]: now },
      },
      { new: true }
    );

    // If atomic update returned null, inspect the live attempt state to distinguish debounce from finalization/completion
    if (!updatedAttempt) {
      const currentAttempt = await Attempt.findById(attempt._id).select('+finalizingAt');
      if (!currentAttempt || currentAttempt.status !== 'in-progress' || currentAttempt.finalizingAt) {
        return res.status(409).json({
          success: false,
          message: `Attempt is no longer active for telemetry. Status: ${currentAttempt ? currentAttempt.status : 'not found'}${currentAttempt && currentAttempt.finalizingAt ? ' (finalizing)' : ''}.`,
        });
      }

      // Live attempt is genuinely active and in-progress: this was a true rolling-window debounce
      await MalpracticeLog.create({
        studentId: req.examStudent._id,
        quizId: req.examQuiz._id,
        attemptId: attempt._id,
        eventType: trimmedEventType,
        eventDescription: trimmedDescription,
        severity: deriveSeverity(trimmedEventType),
        timestamp: now,
        isDebounced: true,
      });

      return res.status(200).json({
        success: true,
        logged: true,
        debounced: true,
        terminated: false,
        violationCount: currentAttempt.violationCount,
      });
    }

    const violationCount = updatedAttempt.violationCount;

    // Normal non-debounced telemetry write
    await MalpracticeLog.create({
      studentId: req.examStudent._id,
      quizId: req.examQuiz._id,
      attemptId: attempt._id,
      eventType: trimmedEventType,
      eventDescription: trimmedDescription,
      severity: deriveSeverity(trimmedEventType),
      timestamp: now,
      isDebounced: false,
    });

    // Check auto-submission threshold
    const proctoring = req.examQuiz.proctoringSettings || {};
    if (proctoring.autoSubmitOnMaxViolations && violationCount >= proctoring.maxViolationsAllowed) {
      await evaluateAndFinalizeAttempt(attempt._id, {
        submissionReason: 'proctor-terminated',
        finalizedAt: now,
      });

      return res.status(200).json({
        success: true,
        logged: true,
        debounced: false,
        terminated: true,
        violationCount,
        message: 'Examination terminated due to exceeding maximum allowed malpractice violations.',
      });
    }

    return res.status(200).json({
      success: true,
      logged: true,
      debounced: false,
      terminated: false,
      violationCount,
    });
  } catch (error) {
    return res.status(500).json({
      success: false,
      message: 'Failed to record proctoring telemetry.',
      error: error.message,
    });
  }
};

// ─── GET /api/exams/attempts/:attemptId/receipt ──────────────────────────────

/**
 * Authenticated receipt retrieval via receipt token or exam session token.
 * Protected by verifyReceiptAuth middleware.
 */
const getReceipt = async (req, res) => {
  try {
    const attempt = req.examAttempt;

    if (attempt.status === 'in-progress' || !attempt.receiptFingerprint) {
      return res.status(409).json({
        success: false,
        message: 'Attempt has not yet been finalized.',
      });
    }

    const quiz = await Quiz.findById(attempt.quizId).lean();
    const student = await User.findById(attempt.studentId).lean();

    const isReleased = Boolean(quiz && quiz.resultsReleased);

    const responseData = {
      attemptId: attempt._id,
      attemptNumber: attempt.attemptNumber,
      quizId: attempt.quizId,
      quizTitle: quiz ? quiz.title : '',
      studentName: student ? student.name : '',
      usn: student ? student.usn : '',
      submittedAt: attempt.submittedAt,
      receiptFingerprint: attempt.receiptFingerprint,
      status: attempt.status,
      resultsReleased: isReleased,
    };

    // Include candidate scores strictly when faculty has officially released results
    if (isReleased) {
      responseData.resultsReleasedAt = quiz.resultsReleasedAt || null;
      responseData.result = {
        score: attempt.score || 0,
        totalMarksPossible: attempt.totalMarksPossible || 0,
        percentage: attempt.percentage || 0,
      };
    }

    return res.status(200).json({
      success: true,
      data: responseData,
    });
  } catch (error) {
    return res.status(500).json({
      success: false,
      message: 'Failed to retrieve examination receipt.',
      error: error.message,
    });
  }
};

// ─── POST /api/exams/attempts/:attemptId/receipt ─────────────────────────────

/**
 * Zero-token long-term receipt recovery via USN + Name + registered email triad.
 * Includes rate limiting against brute-force attacks.
 *
 * ARCHITECTURAL LIMITATION & COMPLIANCE NOTICE:
 * USN + full name + registered email verification provides a restricted zero-token
 * recovery mechanism for Phase 6 without requiring external SMTP infrastructure.
 * This is not equivalent to out-of-band email OTP verification.
 * Dedicated email OTP verification is deferred to the subsequent administrative communications milestone.
 */
const recoverReceipt = async (req, res) => {
  try {
    const { attemptId } = req.params;

    if (!isValidObjectId(attemptId)) {
      return res.status(400).json({ success: false, message: 'Invalid attempt ID format.' });
    }

    // Rate limiting key: IP + attemptId
    const rateLimitKey = `${req.ip || 'unknown'}:${attemptId}`;
    const rateCheck = checkRateLimit(rateLimitKey);
    if (!rateCheck.allowed) {
      return res.status(429).json({
        success: false,
        message: `Too many failed recovery attempts. Please try again in ${rateCheck.retryAfterSeconds} seconds.`,
      });
    }

    if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) {
      return res.status(400).json({ success: false, message: 'Request body must be a valid JSON object.' });
    }

    const { usn, studentName, email } = req.body;

    if (
      !usn || typeof usn !== 'string' || !usn.trim() ||
      !studentName || typeof studentName !== 'string' || !studentName.trim() ||
      !email || typeof email !== 'string' || !email.trim()
    ) {
      return res.status(400).json({
        success: false,
        message: 'usn, studentName, and email are required for receipt recovery.',
      });
    }

    const normalizedUsn = usn.trim().toUpperCase();
    const normalizedName = normalizeName(studentName);
    const normalizedEmail = email.trim().toLowerCase();

    // Verify student identity triad
    const student = await User.findOne({
      usn: normalizedUsn,
      role: 'student',
      accountStatus: 'active',
    });

    if (
      !student ||
      normalizeName(student.name) !== normalizedName ||
      student.email.toLowerCase() !== normalizedEmail
    ) {
      recordFailedAttempt(rateLimitKey);
      return res.status(401).json({
        success: false,
        message: 'Invalid student verification credentials.',
      });
    }

    const attempt = await Attempt.findById(attemptId);
    if (!attempt || attempt.studentId.toString() !== student._id.toString()) {
      recordFailedAttempt(rateLimitKey);
      return res.status(401).json({
        success: false,
        message: 'Invalid student verification credentials.',
      });
    }

    if (attempt.status === 'in-progress' || !attempt.receiptFingerprint) {
      return res.status(409).json({
        success: false,
        message: 'Attempt has not yet been finalized.',
      });
    }

    // Success: reset rate limit
    resetRateLimit(rateLimitKey);

    const quiz = await Quiz.findById(attempt.quizId).lean();
    const receiptToken = generateReceiptToken({
      attemptId: attempt._id,
      studentId: student._id,
      quizId: attempt.quizId,
      receiptFingerprint: attempt.receiptFingerprint,
    });

    return res.status(200).json({
      success: true,
      data: {
        attemptId: attempt._id,
        attemptNumber: attempt.attemptNumber,
        quizId: attempt.quizId,
        quizTitle: quiz ? quiz.title : '',
        studentName: student.name,
        usn: student.usn,
        submittedAt: attempt.submittedAt,
        receiptFingerprint: attempt.receiptFingerprint,
        status: attempt.status,
        receiptToken,
      },
    });
  } catch (error) {
    return res.status(500).json({
      success: false,
      message: 'Failed to recover examination receipt.',
      error: error.message,
    });
  }
};

module.exports = {
  getPublicInfo,
  verifyStart,
  saveAnswer,
  submitExam,
  recordTelemetry,
  getReceipt,
  recoverReceipt,
  // Exported for testing
  recoveryRateLimiter,
};

