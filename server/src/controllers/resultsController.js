/**
 * resultsController.js — Faculty Assessment Results & Attempt Audit Controller
 *
 * Implements Phase 6 Task 5:
 * 1. GET /api/faculty/quizzes/:quizId/results
 *    - Paginated student-wise examination results.
 *    - Summary statistics: participants, averages, clean focus metrics.
 *    - Populates student credentials: USN, registered full name, email.
 *    - Telemetry counts aggregated per attempt.
 *    - Strict answer-key and internal token quarantine.
 *
 * 2. GET /api/faculty/quizzes/:quizId/attempts/:attemptId
 *    - Detailed individual attempt audit view.
 *    - Question-by-question student responses with marks awarded and correctness.
 *    - Preserves assigned question and option order without exposing correctOptionId.
 *    - Chronological malpractice event trail and category breakdown.
 */

const { Attempt, Question, User, MalpracticeLog } = require('../models');

/**
 * GET /api/faculty/quizzes/:quizId/results
 * Returns paginated student results for the specified quiz with cohort metrics.
 */
const getQuizResults = async (req, res) => {
  try {
    const quizId = req.quiz._id;

    // Pagination parameters
    const page = Math.max(1, parseInt(req.query.page, 10) || 1);
    const limit = Math.min(100, Math.max(1, parseInt(req.query.limit, 10) || 50));
    const skip = (page - 1) * limit;

    // Filter construction
    const filter = { quizId };

    if (req.query.status) {
      filter.status = req.query.status;
    }

    // Search by student name or USN
    if (req.query.search && req.query.search.trim()) {
      const searchStr = req.query.search.trim();
      const matchingStudents = await User.find({
        role: 'student',
        $or: [
          { name: { $regex: searchStr, $options: 'i' } },
          { usn: { $regex: searchStr, $options: 'i' } },
        ],
      })
        .select('_id')
        .lean()
        .exec();

      const studentIds = matchingStudents.map((s) => s._id);
      filter.studentId = { $in: studentIds };
    }

    // Cohort-wide metrics across all attempts for this quiz
    const allAttemptsForQuiz = await Attempt.find({ quizId })
      .select('score totalMarksPossible percentage status violationCount')
      .lean()
      .exec();

    const totalParticipants = allAttemptsForQuiz.length;
    const completedAttempts = allAttemptsForQuiz.filter(
      (a) => a.status === 'completed' || a.status === 'terminated-malpractice'
    );

    const avgScore =
      completedAttempts.length > 0
        ? Math.round(
            (completedAttempts.reduce((sum, a) => sum + (a.score || 0), 0) /
              completedAttempts.length) *
              10
          ) / 10
        : 0;

    const avgPercentage =
      completedAttempts.length > 0
        ? Math.round(
            completedAttempts.reduce((sum, a) => sum + (a.percentage || 0), 0) /
              completedAttempts.length
          )
        : 0;

    const highestScore =
      completedAttempts.length > 0
        ? Math.max(...completedAttempts.map((a) => a.score || 0))
        : 0;

    const lowestScore =
      completedAttempts.length > 0
        ? Math.min(...completedAttempts.map((a) => a.score || 0))
        : 0;

    const cleanFocusCount = allAttemptsForQuiz.filter(
      (a) => (a.violationCount || 0) === 0
    ).length;

    const summary = {
      totalParticipants,
      completedCount: completedAttempts.length,
      averageScore: avgScore,
      averagePercentage: avgPercentage,
      highestScore,
      lowestScore,
      cleanFocusCount,
    };

    // Total matching attempts considering active search and filters
    const totalMatching = await Attempt.countDocuments(filter);

    // Query paginated attempts
    const attempts = await Attempt.find(filter)
      .sort({ submittedAt: -1, createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .populate('studentId', 'name usn email')
      .lean()
      .exec();

    // Aggregate malpractice telemetry counts per attempt on current page
    const attemptIds = attempts.map((a) => a._id);
    const telemetryEvents = await MalpracticeLog.find({
      attemptId: { $in: attemptIds },
    })
      .select('attemptId eventType')
      .lean()
      .exec();

    const telemetryMap = new Map();
    for (const ev of telemetryEvents) {
      const key = ev.attemptId.toString();
      if (!telemetryMap.has(key)) {
        telemetryMap.set(key, {
          tabSwitches: 0,
          windowBlurs: 0,
          fullscreenExits: 0,
          other: 0,
        });
      }
      const counts = telemetryMap.get(key);
      if (ev.eventType === 'TAB_SWITCH') counts.tabSwitches += 1;
      else if (ev.eventType === 'WINDOW_BLUR') counts.windowBlurs += 1;
      else if (ev.eventType === 'FULLSCREEN_EXIT') counts.fullscreenExits += 1;
      else counts.other += 1;
    }

    // Format student-wise submission items (strictly omitting internal tokens & answer keys)
    const submissions = attempts.map((att) => {
      const student = att.studentId || {};
      const durationTakenMinutes =
        att.submittedAt && att.startTime
          ? Math.max(
              0,
              Math.round(
                (new Date(att.submittedAt).getTime() - new Date(att.startTime).getTime()) /
                  60_000
              )
            )
          : 0;

      const focusCounts = telemetryMap.get(att._id.toString()) || {
        tabSwitches: 0,
        windowBlurs: 0,
        fullscreenExits: 0,
        other: 0,
      };

      return {
        _id: att._id,
        attemptNumber: att.attemptNumber,
        studentId: student._id || null,
        studentName: student.name || 'Unknown Student',
        usn: student.usn || 'N/A',
        email: student.email || '',
        score: att.score || 0,
        obtainedMarks: att.score || 0, // Frontend alias
        totalMarksPossible: att.totalMarksPossible || 0,
        percentage: att.percentage || 0,
        status: att.status,
        submissionReason: att.submissionReason || null,
        startTime: att.startTime,
        submittedAt: att.submittedAt,
        durationTakenMinutes,
        violationCount: att.violationCount || 0,
        focusEvents: focusCounts,
      };
    });

    return res.status(200).json({
      success: true,
      data: {
        quizId: req.quiz._id,
        quizTitle: req.quiz.title,
        resultsReleased: req.quiz.resultsReleased || false,
        resultsReleasedAt: req.quiz.resultsReleasedAt || null,
        summary,
        pagination: {
          page,
          limit,
          totalAttempts: totalMatching,
          totalPages: Math.ceil(totalMatching / limit) || 1,
        },
        submissions,
      },
    });
  } catch (error) {
    console.error('Error fetching quiz results:', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to retrieve assessment results.',
      error: error.message,
    });
  }
};

/**
 * GET /api/faculty/quizzes/:quizId/attempts/:attemptId
 * Detailed attempt audit trail with question-by-question breakdown and telemetry log.
 */
const getAttemptDetails = async (req, res) => {
  try {
    const { attemptId } = req.params;

    const attempt = await Attempt.findOne({
      _id: attemptId,
      quizId: req.quiz._id,
    })
      .populate('studentId', 'name usn email')
      .lean()
      .exec();

    if (!attempt) {
      return res.status(404).json({
        success: false,
        message: 'Examination attempt not found or does not belong to this quiz.',
      });
    }

    // Query questions without selecting +correctOptionId to satisfy Requirement 5
    const questions = await Question.find({ quizId: req.quiz._id })
      .select('questionText questionType marks options')
      .lean()
      .exec();

    const questionMap = new Map();
    for (const q of questions) {
      questionMap.set(q._id.toString(), q);
    }

    const assignedOrder = attempt.assignedQuestionOrder || [];
    const optionOrderList = attempt.assignedOptionOrder || [];
    const submittedAnswers = attempt.submittedAnswers || [];

    const questionsBreakdown = assignedOrder.map((qIdObj) => {
      const qIdStr = qIdObj.toString();
      const question = questionMap.get(qIdStr);

      if (!question) {
        return {
          questionId: qIdObj,
          questionText: '[Question is no longer in the question bank]',
          options: [],
          selectedOptionId: null,
          isCorrect: null,
          marksAwarded: 0,
        };
      }

      // Reorder options according to student's assignedOptionOrder
      const optionOrderEntry = optionOrderList.find(
        (entry) => entry.questionId.toString() === qIdStr
      );

      let orderedOptions = question.options || [];
      if (optionOrderEntry && Array.isArray(optionOrderEntry.shuffledOptionIds)) {
        const optMap = new Map(orderedOptions.map((opt) => [opt.optionId, opt]));
        orderedOptions = optionOrderEntry.shuffledOptionIds
          .map((id) => optMap.get(id))
          .filter(Boolean);
      }

      // Find student's submitted answer
      const studentAnswer = submittedAnswers.find(
        (a) => a.questionId.toString() === qIdStr
      );

      return {
        questionId: question._id,
        questionText: question.questionText,
        questionType: question.questionType,
        marks: question.marks,
        options: orderedOptions.map((opt) => ({
          optionId: opt.optionId,
          text: opt.text,
        })),
        selectedOptionId: studentAnswer ? studentAnswer.selectedOptionId : null,
        isCorrect: studentAnswer ? studentAnswer.isCorrect : null,
        marksAwarded: studentAnswer ? studentAnswer.marksAwarded : 0,
      };
    });

    // Query telemetry logs for this attempt
    const logs = await MalpracticeLog.find({ attemptId: attempt._id })
      .sort({ timestamp: 1 })
      .select('_id eventType eventDescription severity timestamp isDebounced')
      .lean()
      .exec();

    const telemetrySummary = {
      totalEvents: logs.length,
      tabSwitches: logs.filter((l) => l.eventType === 'TAB_SWITCH').length,
      windowBlurs: logs.filter((l) => l.eventType === 'WINDOW_BLUR').length,
      fullscreenExits: logs.filter((l) => l.eventType === 'FULLSCREEN_EXIT').length,
      otherEvents: logs.filter(
        (l) => !['TAB_SWITCH', 'WINDOW_BLUR', 'FULLSCREEN_EXIT'].includes(l.eventType)
      ).length,
      debouncedEvents: logs.filter((l) => l.isDebounced).length,
    };

    const student = attempt.studentId || {};
    const durationTakenMinutes =
      attempt.submittedAt && attempt.startTime
        ? Math.max(
            0,
            Math.round(
              (new Date(attempt.submittedAt).getTime() - new Date(attempt.startTime).getTime()) /
                60_000
            )
          )
        : 0;

    return res.status(200).json({
      success: true,
      data: {
        attempt: {
          _id: attempt._id,
          attemptNumber: attempt.attemptNumber,
          quizId: req.quiz._id,
          quizTitle: req.quiz.title,
          student: {
            _id: student._id || null,
            name: student.name || 'Unknown Student',
            usn: student.usn || 'N/A',
            email: student.email || '',
          },
          score: attempt.score || 0,
          obtainedMarks: attempt.score || 0,
          totalMarksPossible: attempt.totalMarksPossible || 0,
          percentage: attempt.percentage || 0,
          status: attempt.status,
          submissionReason: attempt.submissionReason || null,
          startTime: attempt.startTime,
          submittedAt: attempt.submittedAt,
          durationTakenMinutes,
          violationCount: attempt.violationCount || 0,
        },
        questions: questionsBreakdown,
        telemetry: {
          summary: telemetrySummary,
          events: logs,
        },
      },
    });
  } catch (error) {
    console.error('Error fetching attempt details:', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to retrieve attempt audit details.',
      error: error.message,
    });
  }
};

/**
 * PATCH /api/faculty/quizzes/:quizId/results/release
 * Protected endpoint for faculty owners and admins to officially release assessment results.
 */
const releaseQuizResults = async (req, res) => {
  try {
    const quiz = req.quiz;

    // Idempotent release: preserve initial release timestamp and releasing user
    if (!quiz.resultsReleased) {
      quiz.resultsReleased = true;
      quiz.resultsReleasedAt = new Date();
      quiz.resultsReleasedBy = req.user._id;

      await quiz.save();
    }

    return res.status(200).json({
      success: true,
      message: 'Assessment results have been officially released to candidates.',
      data: {
        quizId: quiz._id,
        resultsReleased: true,
        resultsReleasedAt: quiz.resultsReleasedAt,
        resultsReleasedBy: quiz.resultsReleasedBy,
      },
    });
  } catch (error) {
    console.error('Error releasing quiz results:', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to release assessment results.',
      error: error.message,
    });
  }
};

module.exports = {
  getQuizResults,
  getAttemptDetails,
  releaseQuizResults,
};
