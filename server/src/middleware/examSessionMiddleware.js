const {
  verifyExamSessionToken,
  verifyReceiptToken,
  hashSessionToken,
  calculateExamExpiry,
} = require('../utils/examToken');
const { Attempt, Quiz, User } = require('../models');

/**
 * Exam Session Authentication Middleware.
 *
 * Dedicated to student in-exam operations (PATCH /answers, POST /telemetry, POST /submit).
 * Completely separate from user session JWT middleware (verifyToken).
 *
 * Security & Integrity Guarantees:
 * 1. Extracts token from `Authorization: Bearer <token>` or `x-exam-session` header.
 * 2. Cryptographically verifies token signature, expiration, and payload type ('exam_session').
 *    - For POST /submit, allows late tokens where signature is valid with ignoreExpiration: true.
 * 3. Enforces that URL/body `attemptId` strictly matches the token's `attemptId`.
 * 4. Loads the Attempt from database with `sessionTokenHash` explicitly selected.
 * 5. Reconciles token hash against stored `attempt.sessionTokenHash` (token invalidation / rotation safety).
 * 6. Confirms attempt belongs to the token's studentId and quizId.
 * 7. Verifies student exists and is active.
 * 8. Rejects completed, terminated, or non-in-progress attempts for write actions.
 *    - Allows POST /submit on completed attempts for idempotent receipt retrieval.
 * 9. Reconciles authoritative server-side expiry:
 *      examExpiresAt = Math.min(attempt.startTime + quiz.duration, quiz.endTime)
 *    and attaches timing metadata to request object for downstream controllers.
 * 10. Attaches `req.examAttempt`, `req.examQuiz`, `req.examStudent`, and `req.examTiming`.
 */
const verifyExamSession = async (req, res, next) => {
  try {
    let token = null;

    // 1. Check Authorization: Bearer header
    const authHeader = req.headers.authorization;
    if (authHeader && authHeader.startsWith('Bearer ')) {
      token = authHeader.split(' ')[1];
    }

    // 2. Fall back to custom x-exam-session header
    if (!token && req.headers['x-exam-session']) {
      token = req.headers['x-exam-session'];
    }

    // 3. Fall back to cookies (if exam session cookie is used)
    if (!token && req.cookies && req.cookies['exam-session']) {
      token = req.cookies['exam-session'];
    }

    if (!token) {
      return res.status(401).json({
        success: false,
        message: 'Exam session authentication required. No session token provided.',
      });
    }

    const path = req.path || req.originalUrl || '';
    const isSubmission = path.endsWith('/submit');
    const isReceipt = path.endsWith('/receipt');

    // 4. Verify cryptographic signature, structure, and expiration
    let decoded = verifyExamSessionToken(token);
    let isLateToken = false;

    // For submission requests, if expired, re-verify HMAC signature with ignoreExpiration: true
    if (!decoded && isSubmission) {
      decoded = verifyExamSessionToken(token, { ignoreExpiration: true });
      if (decoded) {
        isLateToken = true;
      }
    }

    if (!decoded) {
      return res.status(401).json({
        success: false,
        message: 'Invalid or expired exam session token.',
      });
    }

    const { attemptId, studentId, quizId } = decoded;

    // 5. Ensure request parameters/body attemptId (if supplied) match token claim
    const targetAttemptId = req.params.attemptId || req.body.attemptId;
    if (targetAttemptId && targetAttemptId.toString() !== attemptId.toString()) {
      return res.status(403).json({
        success: false,
        message: 'Access forbidden: Exam session token does not match the requested attempt ID.',
      });
    }

    // 6. Fetch attempt from database with sessionTokenHash explicitly selected
    const attempt = await Attempt.findById(attemptId).select('+sessionTokenHash +finalizingAt +finalizationToken');
    if (!attempt) {
      return res.status(404).json({
        success: false,
        message: 'Exam attempt record not found.',
      });
    }

    // 7. Verify attempt ownership matches token student and quiz
    if (
      attempt.studentId.toString() !== studentId.toString() ||
      attempt.quizId.toString() !== quizId.toString()
    ) {
      return res.status(403).json({
        success: false,
        message: 'Security violation: Attempt ownership mismatch.',
      });
    }

    // 8. Verify attempt status
    // For write actions (PATCH /answers, POST /telemetry), attempt must be strictly 'in-progress'
    if (!isSubmission && !isReceipt && attempt.status !== 'in-progress') {
      return res.status(409).json({
        success: false,
        message: `Attempt is no longer active. Current status: ${attempt.status}.`,
        status: attempt.status,
      });
    }

    // 9. Verify token hash against stored sessionTokenHash
    if (!isSubmission && !isReceipt) {
      // Write operations strictly require an active, non-finalizing session
      if (attempt.finalizingAt) {
        return res.status(409).json({
          success: false,
          message: 'Examination attempt is currently finalizing. Answer editing is closed.',
        });
      }

      // Security Invariant: Write operations strictly reject if sessionTokenHash is null or missing
      if (!attempt.sessionTokenHash) {
        return res.status(401).json({
          success: false,
          message: 'Exam session is inactive or has been revoked.',
        });
      }

      const incomingHash = hashSessionToken(token);
      if (incomingHash !== attempt.sessionTokenHash) {
        return res.status(401).json({
          success: false,
          message: 'Exam session has been invalidated or superseded by a newer session.',
        });
      }
    }

    // 10. Verify parent Quiz exists and load timing
    const quiz = await Quiz.findById(quizId);
    if (!quiz) {
      return res.status(404).json({
        success: false,
        message: 'Associated quiz not found.',
      });
    }

    // 11. Verify student account status
    const student = await User.findById(studentId);
    if (!student || student.accountStatus !== 'active') {
      return res.status(403).json({
        success: false,
        message: 'Student account is inactive or not found.',
      });
    }

    // 12. Calculate authoritative server-side expiry:
    // examExpiresAt = Math.min(attempt.startTime + quiz.duration, quiz.endTime)
    const examExpiresAt = calculateExamExpiry(attempt.startTime, quiz.duration, quiz.endTime);
    const now = Date.now();
    const isExpired = now > examExpiresAt.getTime();
    const remainingMs = Math.max(0, examExpiresAt.getTime() - now);

    // Attach contextual models and timing to request
    req.examAttempt = attempt;
    req.examQuiz = quiz;
    req.examStudent = student;
    req.examTiming = {
      startTime: attempt.startTime,
      durationMinutes: quiz.duration,
      quizEndTime: quiz.endTime,
      examExpiresAt,
      isExpired,
      isLateToken,
      remainingMs,
    };

    next();
  } catch (error) {
    return res.status(500).json({
      success: false,
      message: 'Failed to authenticate exam session.',
      error: error.message,
    });
  }
};

/**
 * Receipt Access Authentication Middleware.
 *
 * Authenticates read-only access to GET /api/exams/attempts/:attemptId/receipt.
 * Accepts either:
 * 1. Dedicated read-only receipt token (type: 'receipt_view')
 * 2. Original exam session token (type: 'exam_session')
 */
const verifyReceiptAuth = async (req, res, next) => {
  try {
    let token = null;
    const authHeader = req.headers.authorization;
    if (authHeader && authHeader.startsWith('Bearer ')) {
      token = authHeader.split(' ')[1];
    }
    if (!token && req.headers['x-receipt-token']) {
      token = req.headers['x-receipt-token'];
    }
    if (!token && req.headers['x-exam-session']) {
      token = req.headers['x-exam-session'];
    }

    if (!token) {
      return res.status(401).json({
        success: false,
        message: 'Receipt authentication token required.',
      });
    }

    const { attemptId } = req.params;

    // Check if it's a dedicated receipt token
    const decodedReceipt = verifyReceiptToken(token);
    if (decodedReceipt) {
      if (decodedReceipt.attemptId.toString() !== attemptId.toString()) {
        return res.status(403).json({
          success: false,
          message: 'Access forbidden: Receipt token does not match requested attempt.',
        });
      }

      const attempt = await Attempt.findById(attemptId);
      if (!attempt) {
        return res.status(404).json({ success: false, message: 'Exam attempt not found.' });
      }

      if (attempt.studentId.toString() !== decodedReceipt.studentId.toString()) {
        return res.status(403).json({ success: false, message: 'Ownership mismatch.' });
      }

      if (decodedReceipt.quizId && attempt.quizId.toString() !== decodedReceipt.quizId.toString()) {
        return res.status(403).json({ success: false, message: 'Quiz mismatch.' });
      }

      if (attempt.status !== 'completed' && attempt.status !== 'terminated-malpractice') {
        return res.status(409).json({ success: false, message: 'Attempt has not yet been finalized.' });
      }

      if (!attempt.receiptFingerprint || attempt.receiptFingerprint !== decodedReceipt.receiptFingerprint) {
        return res.status(401).json({ success: false, message: 'Invalid receipt token signature.' });
      }

      req.examAttempt = attempt;
      return next();
    }

    // Fall back to UNEXPIRED exam session token ONLY
    // Security Invariant: Exam session tokens cannot become permanent credentials after expiry!
    const decodedSession = verifyExamSessionToken(token);
    if (decodedSession) {
      if (decodedSession.attemptId.toString() !== attemptId.toString()) {
        return res.status(403).json({
          success: false,
          message: 'Access forbidden: Exam session token does not match requested attempt.',
        });
      }

      const attempt = await Attempt.findById(attemptId);
      if (!attempt) {
        return res.status(404).json({ success: false, message: 'Exam attempt not found.' });
      }

      if (attempt.studentId.toString() !== decodedSession.studentId.toString()) {
        return res.status(403).json({ success: false, message: 'Ownership mismatch.' });
      }

      if (decodedSession.quizId && attempt.quizId.toString() !== decodedSession.quizId.toString()) {
        return res.status(403).json({ success: false, message: 'Quiz mismatch.' });
      }

      if (attempt.status !== 'completed' && attempt.status !== 'terminated-malpractice') {
        return res.status(409).json({ success: false, message: 'Attempt has not yet been finalized.' });
      }

      if (!attempt.receiptFingerprint) {
        return res.status(409).json({ success: false, message: 'Attempt receipt has not yet been generated.' });
      }

      req.examAttempt = attempt;
      return next();
    }

    return res.status(401).json({
      success: false,
      message: 'Invalid or expired receipt authentication token.',
    });
  } catch (error) {
    return res.status(500).json({
      success: false,
      message: 'Failed to authenticate receipt request.',
      error: error.message,
    });
  }
};

module.exports = {
  verifyExamSession,
  verifyReceiptAuth,
};

