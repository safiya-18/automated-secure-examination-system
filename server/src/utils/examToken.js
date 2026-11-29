const crypto = require('crypto');
const jwt = require('jsonwebtoken');

/**
 * Secret used strictly for signing and verifying ephemeral exam session tokens.
 * Kept completely separate from the general user authentication JWT secret.
 *
 * Security Invariant:
 * In production (NODE_ENV === 'production'), a missing secret throws a fatal configuration error.
 * In development/test environments, a clearly marked development fallback is permitted.
 */
const getExamSessionSecret = () => {
  const secret =
    process.env.EXAM_SESSION_SECRET ||
    (process.env.JWT_SECRET ? `${process.env.JWT_SECRET}_exam_session` : null);

  if (!secret) {
    if (process.env.NODE_ENV === 'production') {
      throw new Error(
        'FATAL CONFIGURATION ERROR: EXAM_SESSION_SECRET or JWT_SECRET must be explicitly defined in production.'
      );
    }
    return 'dev_insecure_exam_session_secret_fallback';
  }
  return secret;
};

/**
 * Dedicated secret used strictly for signing and verifying receipt fingerprints.
 *
 * Security Invariant:
 * In production (NODE_ENV === 'production'), a missing secret throws a fatal configuration error.
 * In development/test environments, a clearly marked development fallback is permitted.
 */
const getReceiptHmacSecret = () => {
  const secret =
    process.env.RECEIPT_HMAC_SECRET ||
    (process.env.JWT_SECRET ? `${process.env.JWT_SECRET}_receipt_hmac` : null);

  if (!secret) {
    if (process.env.NODE_ENV === 'production') {
      throw new Error(
        'FATAL CONFIGURATION ERROR: RECEIPT_HMAC_SECRET or JWT_SECRET must be explicitly defined in production.'
      );
    }
    return 'dev_insecure_receipt_hmac_secret_fallback';
  }
  return secret;
};

/**
 * Computes SHA-256 hash of a session token for secure database storage.
 *
 * @param {string} token
 * @returns {string} Hex-encoded SHA-256 digest
 */
const hashSessionToken = (token) => {
  if (!token || typeof token !== 'string') return null;
  return crypto.createHash('sha256').update(token).digest('hex');
};

/**
 * Calculates authoritative exam expiration timestamp based on attempt start time,
 * quiz duration, and absolute quiz window end time.
 *
 * Formula: examExpiresAt = Math.min(attempt.startTime + quiz.duration, quiz.endTime)
 *
 * @param {Date|number|string} attemptStartTime
 * @param {number} quizDurationMinutes
 * @param {Date|number|string} quizEndTime
 * @returns {Date}
 */
const calculateExamExpiry = (attemptStartTime, quizDurationMinutes, quizEndTime) => {
  const startMs = new Date(attemptStartTime).getTime();
  const durationMs = Number(quizDurationMinutes) * 60 * 1000;
  const durationLimitMs = startMs + durationMs;

  const windowEndMs = new Date(quizEndTime).getTime();

  // If quizEndTime is a valid date, take the minimum of both bounds
  if (!isNaN(windowEndMs) && windowEndMs > 0) {
    return new Date(Math.min(durationLimitMs, windowEndMs));
  }

  return new Date(durationLimitMs);
};

/**
 * Generates an ephemeral, cryptographically unpredictable, time-limited exam session token.
 *
 * The payload is strictly scoped to one specific attempt:
 * - attemptId: string
 * - studentId: string
 * - quizId: string
 * - type: 'exam_session' (distinguishes from user auth tokens)
 * - jti: 128-bit cryptographically secure random nonce
 *
 * @param {object} params
 * @param {string|mongoose.Types.ObjectId} params.attemptId
 * @param {string|mongoose.Types.ObjectId} params.studentId
 * @param {string|mongoose.Types.ObjectId} params.quizId
 * @param {Date|number} params.expiresAt - Authoritative expiry time (can include small buffer for grace)
 * @returns {{ token: string, tokenHash: string, expiresAt: Date }}
 */
const generateExamSessionToken = ({ attemptId, studentId, quizId, expiresAt }) => {
  if (!attemptId || !studentId || !quizId) {
    throw new Error('attemptId, studentId, and quizId are strictly required to generate an exam session token');
  }

  const expDate = expiresAt instanceof Date ? expiresAt : new Date(expiresAt);
  const expSeconds = Math.floor(expDate.getTime() / 1000);

  // Unpredictable 128-bit nonce
  const nonce = crypto.randomBytes(16).toString('hex');

  const payload = {
    attemptId: attemptId.toString(),
    studentId: studentId.toString(),
    quizId: quizId.toString(),
    type: 'exam_session',
    jti: nonce,
    exp: expSeconds,
  };

  const token = jwt.sign(payload, getExamSessionSecret());
  const tokenHash = hashSessionToken(token);

  return {
    token,
    tokenHash,
    expiresAt: expDate,
  };
};

/**
 * Verifies and decodes an exam session token.
 *
 * Returns null if signature is invalid, token is expired, or type is not 'exam_session'.
 *
 * @param {string} token
 * @returns {object|null} Decoded token payload or null
 */
const verifyExamSessionToken = (token, options = {}) => {
  if (!token || typeof token !== 'string') return null;

  try {
    const decoded = jwt.verify(token, getExamSessionSecret(), options);

    // Strict type check to prevent cross-purpose token usage
    if (!decoded || decoded.type !== 'exam_session') {
      return null;
    }

    if (!decoded.attemptId || !decoded.studentId || !decoded.quizId) {
      return null;
    }

    return decoded;
  } catch (error) {
    return null;
  }
};

/**
 * Generates an immutable, cryptographically authenticated receipt fingerprint using HMAC-SHA256.
 *
 * @param {string|mongoose.Types.ObjectId} attemptId
 * @param {string|mongoose.Types.ObjectId} studentId
 * @param {Date|string} submittedAt
 * @returns {string} Hex-encoded HMAC-SHA256 signature
 */
const generateReceiptFingerprint = (attemptId, studentId, submittedAt) => {
  if (!attemptId || !studentId || !submittedAt) {
    throw new Error('attemptId, studentId, and submittedAt are required to generate receipt fingerprint');
  }
  const dateStr = submittedAt instanceof Date ? submittedAt.toISOString() : new Date(submittedAt).toISOString();
  const payload = `${attemptId.toString()}:${studentId.toString()}:${dateStr}`;
  return crypto.createHmac('sha256', getReceiptHmacSecret()).update(payload).digest('hex');
};

/**
 * Generates a scoped, read-only receipt retrieval token.
 * Valid for 30 days.
 *
 * @param {object} params
 * @param {string|mongoose.Types.ObjectId} params.attemptId
 * @param {string|mongoose.Types.ObjectId} params.studentId
 * @param {string|mongoose.Types.ObjectId} params.quizId
 * @param {string} params.receiptFingerprint
 * @returns {string} Signed JWT receipt token
 */
const generateReceiptToken = ({ attemptId, studentId, quizId, receiptFingerprint }) => {
  if (!attemptId || !studentId || !quizId || !receiptFingerprint) {
    throw new Error('attemptId, studentId, quizId, and receiptFingerprint are required to generate receipt token');
  }
  const payload = {
    attemptId: attemptId.toString(),
    studentId: studentId.toString(),
    quizId: quizId.toString(),
    receiptFingerprint: receiptFingerprint.toString(),
    type: 'receipt_view',
  };
  return jwt.sign(payload, getExamSessionSecret(), { expiresIn: '30d' });
};

/**
 * Verifies a receipt retrieval token.
 *
 * @param {string} token
 * @returns {object|null} Decoded token payload or null
 */
const verifyReceiptToken = (token) => {
  if (!token || typeof token !== 'string') return null;
  try {
    const decoded = jwt.verify(token, getExamSessionSecret());
    if (!decoded || decoded.type !== 'receipt_view') {
      return null;
    }
    if (!decoded.attemptId || !decoded.studentId || !decoded.receiptFingerprint) {
      return null;
    }
    return decoded;
  } catch (error) {
    return null;
  }
};

module.exports = {
  getExamSessionSecret,
  getReceiptHmacSecret,
  hashSessionToken,
  calculateExamExpiry,
  generateExamSessionToken,
  verifyExamSessionToken,
  generateReceiptFingerprint,
  generateReceiptToken,
  verifyReceiptToken,
};

