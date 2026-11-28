// Evaluation Service – reusable, atomic, idempotent attempt finalization
// Implements the logic described in Phase 06 decisions (D‑03).
// The service is used by both the exam entry flow (expired‑attempt handling) and the later
// submission flow (Task 4). It loads the attempt, validates its state, evaluates answers
// against the answer key, computes scores, updates the attempt, clears the session token hash
// and returns the updated document.

const mongoose = require('mongoose');
const { Attempt, Question } = require('../models');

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
 * @returns {{ score: number, evaluatedAnswers: Array }}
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
 * Atomically finalize an attempt after it has expired or the student submitted.
 * The function is idempotent – if the attempt is already `completed` it simply returns
 * the existing document without re‑evaluating.
 *
 * @param {string|mongoose.Types.ObjectId} attemptId
 * @param {object} options
 *   - submissionReason: one of ['student-submit','timer‑expiry','proctor‑terminated']
 *   - finalizedAt: Date (defaults to now)
 * @returns {Promise<Attempt>} the updated attempt document (lean false – full mongoose doc)
 */
async function evaluateAndFinalizeAttempt(attemptId, { submissionReason = 'timer-expiry', finalizedAt = new Date() } = {}) {
  // Find the attempt in a single query ensuring it is still in‑progress.
  const attempt = await Attempt.findOne({ _id: attemptId, status: 'in-progress' })
    .select('+sessionTokenHash') // bring token hash so we can clear it later
    .exec();

  if (!attempt) {
    // If already completed or terminated, fetch and return it – idempotent behaviour.
    const existing = await Attempt.findById(attemptId).exec();
    if (!existing) throw new Error('Attempt not found');
    return existing;
  }

  // Load all questions for this quiz with the answer key.
  const questions = await Question.find({ quizId: attempt.quizId })
    .select('correctOptionId marks')
    .lean()
    .exec();

  const questionMap = new Map();
  for (const q of questions) {
    questionMap.set(q._id.toString(), { correctOptionId: q.correctOptionId, marks: q.marks });
  }

  // D2 FIX: Evaluate answers across the full assignedQuestionOrder.
  // `evaluateAttempt` only returns `score`; it does NOT compute totalMarksPossible.
  const { score } = evaluateAttempt(attempt, questionMap);

  // D2 FIX: Use the totalMarksPossible stored during allocation — never overwrite it.
  const storedTotalMarks = attempt.totalMarksPossible || 0;
  const percentage = storedTotalMarks > 0 ? Math.round((score / storedTotalMarks) * 100) : 0;

  // D3 FIX: Derive final status from submissionReason.
  // Proctor-terminated attempts must have status 'terminated-malpractice', not 'completed'.
  const finalStatus = submissionReason === 'proctor-terminated'
    ? 'terminated-malpractice'
    : 'completed';

  // Build atomic update — single $set; totalMarksPossible is intentionally NOT included.
  const update = {
    status: finalStatus,
    submissionReason,
    submittedAt: finalizedAt,
    score,
    percentage,
    // Clear the stored token hash – the session is no longer valid.
    sessionTokenHash: null,
  };

  const updated = await Attempt.findOneAndUpdate(
    { _id: attemptId, status: 'in-progress' }, // condition ensures we only transition once
    { $set: update },
    { new: true }
  ).exec();

  // If the update returned null, another concurrent process already finalized it.
  if (!updated) {
    // Return the now‑finalized attempt.
    return await Attempt.findById(attemptId).exec();
  }

  return updated;
}

module.exports = {
  evaluateAndFinalizeAttempt,
};

