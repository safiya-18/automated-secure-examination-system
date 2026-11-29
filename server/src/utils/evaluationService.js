// Evaluation Service – reusable, atomic, idempotent attempt finalization
// Implements the logic described in Phase 06 decisions (D‑03).
// The service is used by both the exam entry flow (expired‑attempt handling) and the later
// submission flow (Task 4). It loads the attempt, validates its state, evaluates answers
// against the answer key, computes scores, updates the attempt, clears the session token hash
// and returns the updated document.

const crypto = require('crypto');
const mongoose = require('mongoose');
const { Attempt, Question } = require('../models');
const { generateReceiptFingerprint } = require('./examToken');

/**
 * Compute score for an attempt by evaluating every assigned question.
 *
 * Iterates `attempt.assignedQuestionOrder` (the full set of questions given to this student)
 * rather than `submittedAnswers`, so that questions the student never touched are explicitly
 * awarded zero marks and their marks are not lost from the total.
 *
 * Returns `{ score }`. Percentage and totalMarksPossible are computed separately in
 * `evaluateAndFinalizeAttempt` using the authoritative `attempt.totalMarksPossible` that was
 * stored during question allocation, so the finalization never overwrites that value.
 *
 * Also updates `isCorrect` and `marksAwarded` on any existing submittedAnswer sub-documents
 * in-place (they are written back via the $set update).
 *
 * @param {object} attempt   – Mongoose document with assignedQuestionOrder and submittedAnswers
 * @param {Map}    questionMap – Map<questionId string, { correctOptionId, marks }>
 * @returns {{ score: number }}
 */
function evaluateAttempt(attempt, questionMap) {
  let score = 0;

  // Build a lookup for answers the student actually submitted.
  const answerByQuestionId = new Map();
  for (const ans of attempt.submittedAnswers) {
    answerByQuestionId.set(ans.questionId.toString(), ans);
  }

  // Walk the full assigned question list so unanswered questions are always counted as zero.
  for (const questionId of attempt.assignedQuestionOrder) {
    const qIdStr = questionId.toString();
    const qInfo = questionMap.get(qIdStr);
    if (!qInfo) continue; // question not in DB (should not happen)

    const ans = answerByQuestionId.get(qIdStr);
    const selectedOptionId = ans ? ans.selectedOptionId : null;
    const isCorrect = !!(selectedOptionId && selectedOptionId === qInfo.correctOptionId);
    const marksAwarded = isCorrect ? qInfo.marks : 0;

    if (isCorrect) score += qInfo.marks;

    // Update existing submittedAnswer in-place, or leave absent questions untouched
    // (they simply contribute 0 — no entry needed in the array).
    if (ans) {
      ans.isCorrect = isCorrect;
      ans.marksAwarded = marksAwarded;
    }
  }

  return { score };
}

/**
 * Atomically finalize an attempt with fencing tokens and crash recovery.
 *
 * Guarantees:
 * 1. Stage 1 Lock: Atomically sets `finalizingAt` and a unique `finalizationToken`, clearing `sessionTokenHash`.
 * 2. Stale Lock Recovery: If a worker crashed (>30s ago), a new worker can safely recover and re-lock.
 * 3. Fenced Commit: Stage 2 commit strictly requires matching `finalizationToken`, preventing stale workers from committing.
 * 4. Never exposes an incomplete attempt as completed; returns `isFinalizationPending: true` if another worker is in-flight.
 * 5. Deterministic HMAC-SHA256 receiptFingerprint generated and persisted alongside score and evaluated answers.
 *
 * @param {string|mongoose.Types.ObjectId} attemptId
 * @param {object} options
 *   - submissionReason: one of ['student-submit','timer-expiry','proctor-terminated']
 *   - finalizedAt: Date (defaults to now)
 * @returns {Promise<Attempt>} the updated attempt document
 */
async function evaluateAndFinalizeAttempt(attemptId, { submissionReason = 'timer-expiry', finalizedAt = new Date() } = {}) {
  // Check if attempt is already completed or terminated
  const existingAttempt = await Attempt.findById(attemptId)
    .select('+finalizingAt +finalizationToken +sessionTokenHash')
    .exec();

  if (!existingAttempt) {
    throw new Error('Attempt not found');
  }

  if (existingAttempt.status !== 'in-progress') {
    return existingAttempt; // Already finalized
  }

  // ── Stage 1: Atomic Lock Acquisition with Fencing Token ─────────────────────
  const CRASH_TIMEOUT_MS = 30_000; // 30 seconds stale-lock threshold
  const now = new Date();
  const finalizationToken = crypto.randomUUID();

  const lockedAttempt = await Attempt.findOneAndUpdate(
    {
      _id: attemptId,
      status: 'in-progress',
      $or: [
        { finalizingAt: null },
        { finalizingAt: { $lt: new Date(now.getTime() - CRASH_TIMEOUT_MS) } },
      ],
    },
    {
      $set: {
        finalizingAt: now,
        finalizationToken,
        sessionTokenHash: null, // Revokes active writing sessions immediately
      },
    },
    { new: true }
  )
    .select('+finalizingAt +finalizationToken')
    .exec();

  if (!lockedAttempt) {
    // Lock acquisition failed: either already finalized, or actively held by another worker
    const current = await Attempt.findById(attemptId).exec();
    if (!current) throw new Error('Attempt not found');
    if (current.status !== 'in-progress' && current.receiptFingerprint) {
      return current; // Finalized by another concurrent worker
    }
    // Another worker is actively finalizing (within the 30s timeout)
    current.isFinalizationPending = true;
    return current;
  }

  // ── Evaluation: Load answer keys and calculate score ────────────────────────
  const questions = await Question.find({ quizId: lockedAttempt.quizId })
    .select('correctOptionId marks')
    .lean()
    .exec();

  const questionMap = new Map();
  for (const q of questions) {
    questionMap.set(q._id.toString(), { correctOptionId: q.correctOptionId, marks: q.marks });
  }

  const { score } = evaluateAttempt(lockedAttempt, questionMap);
  const storedTotalMarks = lockedAttempt.totalMarksPossible || 0;
  const percentage = storedTotalMarks > 0 ? Math.round((score / storedTotalMarks) * 100) : 0;

  const finalStatus = submissionReason === 'proctor-terminated'
    ? 'terminated-malpractice'
    : 'completed';

  const receiptFingerprint = generateReceiptFingerprint(
    lockedAttempt._id,
    lockedAttempt.studentId,
    finalizedAt
  );

  // ── Stage 2: Fenced Atomic Commit ──────────────────────────────────────────
  const update = {
    status: finalStatus,
    submissionReason,
    submittedAt: finalizedAt,
    score,
    percentage,
    receiptFingerprint,
    submittedAnswers: lockedAttempt.submittedAnswers,
    finalizingAt: null,
    finalizationToken: null,
    sessionTokenHash: null,
  };

  const finalizedAttempt = await Attempt.findOneAndUpdate(
    {
      _id: attemptId,
      status: 'in-progress',
      finalizationToken, // FENCE: Only commits if this worker still holds the lock
    },
    { $set: update },
    { new: true }
  ).exec();

  if (!finalizedAttempt) {
    // We lost the lock to a crash-recovery worker. Fetch authoritative state.
    const liveAttempt = await Attempt.findById(attemptId).exec();
    if (liveAttempt && liveAttempt.status !== 'in-progress' && liveAttempt.receiptFingerprint) {
      return liveAttempt;
    }
    // Another worker is still evaluating
    if (liveAttempt) {
      liveAttempt.isFinalizationPending = true;
    }
    return liveAttempt;
  }

  return finalizedAttempt;
}

module.exports = {
  evaluateAndFinalizeAttempt,
};

