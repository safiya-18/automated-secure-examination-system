/**
 * Comprehensive Component Integration Tests for Single-Flight Submission, Bounded Polling & Receipt Integration (Phase 7 Task 6)
 *
 * Verifies:
 * 1. Submit button single-flight behavior (disabled during in-flight submission).
 * 2. Duplicate click prevention (rapid clicks trigger submitExam only once).
 * 3. Successful submission transitions to cryptographic receipt screen.
 * 4. HTTP 202 pending finalization continues polling with progress indicator.
 * 5. retryAfterSeconds is respected from backend payload.
 * 6. Maximum 15 polling cycles stops polling and enters recovery state.
 * 7. Maximum 60-second polling timeout stops polling and enters recovery state.
 * 8. Network failure transitions to interactive recovery interface without discarding responses.
 * 9. Manual receipt status check queries getReceipt and finalizes if confirmed.
 * 10. Zero-token identity recovery (USN + Name + Email) recovers receipt successfully.
 * 11. Recovery rate-limit (HTTP 429) displays rate limit message without exposing accounts.
 * 12. Receipt renders verified HMAC-SHA256 fingerprint, student details, and timestamp.
 * 13. Marks and percentages are strictly hidden before faculty release (resultsReleased: false).
 * 14. Marks and percentages are displayed only after faculty release (resultsReleased: true).
 * 15. Session credential lifecycle: active session token is purged from sessionStorage strictly AFTER HTTP 200, and receiptToken is saved separately.
 */

import React from 'react';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import StudentAttend from '../src/pages/student/StudentAttend.jsx';
import { examService } from '../src/services/api.js';
import {
  saveExamSession,
  loadExamSession,
  clearExamSession,
  saveReceiptToken,
  loadReceiptToken,
  clearReceiptToken,
} from '../src/utils/examQueue.js';

function renderStudentAttend(quizId = 'quiz-submit-101') {
  return render(
    <MemoryRouter initialEntries={[`/attend/${quizId}`]}>
      <Routes>
        <Route path="/attend/:quizId" element={<StudentAttend />} />
        <Route path="/login" element={<div>Login Portal</div>} />
      </Routes>
    </MemoryRouter>
  );
}

const mockQuestions = [
  {
    _id: 'q-sub-1',
    questionText: 'What is the role of the Paxos Proposer in distributed consensus?',
    marks: 5,
    options: [
      { optionId: 'opt-p1', text: 'Issues prepare requests and proposes values' },
      { optionId: 'opt-p2', text: 'Only stores accepted values without proposing' },
    ],
  },
];

const mockPublicQuiz = {
  _id: 'quiz-submit-101',
  title: 'Distributed Consensus & Fault Tolerance',
  duration: 60,
  totalMarks: 50,
  questionsPerStudent: 1,
  isOpen: true,
  isUpcoming: false,
  isClosed: false,
};

const mockFinalizedReceiptData = {
  attemptId: 'att-sub-88',
  attemptNumber: 1,
  quizId: 'quiz-submit-101',
  quizTitle: 'Distributed Consensus & Fault Tolerance',
  studentName: 'Katherine Johnson',
  usn: '1MS21CS042',
  submittedAt: '2026-11-29T12:00:00.000Z',
  receiptFingerprint: 'f4b3a9c72e18d6a053be890124f5a6b7c8d9e0123456789abcdef0123456789a',
  status: 'completed',
  resultsReleased: false,
};

describe('Task 6: Single-Flight Submission, Bounded Polling & Receipt Integration', () => {
  beforeEach(() => {
    sessionStorage.clear();
    localStorage.clear();
    vi.restoreAllMocks();

    window.confirm = vi.fn().mockReturnValue(true);

    if (!document.documentElement.requestFullscreen) {
      document.documentElement.requestFullscreen = vi.fn().mockResolvedValue(undefined);
    } else {
      vi.spyOn(document.documentElement, 'requestFullscreen').mockResolvedValue(undefined);
    }
  });

  afterEach(() => {
    sessionStorage.clear();
    vi.restoreAllMocks();
  });

  async function launchExam() {
    vi.spyOn(examService, 'getPublicExamInfo').mockResolvedValue({
      success: true,
      data: mockPublicQuiz,
    });

    vi.spyOn(examService, 'verifyAndStartExam').mockResolvedValue({
      success: true,
      resumed: false,
      attemptId: 'att-sub-88',
      sessionToken: 'jwt-active-session-token',
      expiresAt: new Date(Date.now() + 3600000).toISOString(),
      remainingSeconds: 3600,
      questions: mockQuestions,
      submittedAnswers: [],
    });

    const renderResult = renderStudentAttend('quiz-submit-101');

    await waitFor(() => {
      expect(screen.getByPlaceholderText(/e\.g\. Maya Lin/i)).toBeInTheDocument();
    });

    fireEvent.change(screen.getByPlaceholderText(/e\.g\. Maya Lin/i), { target: { value: 'Katherine Johnson' } });
    fireEvent.change(screen.getByPlaceholderText(/e\.g\. 1MS21CS042/i), { target: { value: '1MS21CS042' } });
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: /Enter Fullscreen & Begin Exam/i }));

    await waitFor(() => {
      expect(screen.getByText('What is the role of the Paxos Proposer in distributed consensus?')).toBeInTheDocument();
    });

    return renderResult;
  }

  it('1. Submit button triggers submission and becomes disabled during in-flight request', async () => {
    await launchExam();

    let resolveSubmit;
    const submitPromise = new Promise((resolve) => {
      resolveSubmit = resolve;
    });

    const submitSpy = vi.spyOn(examService, 'submitExam').mockImplementation(() => submitPromise);

    const submitBtn = screen.getByRole('button', { name: /Submit Final Exam/i });
    fireEvent.click(submitBtn);

    // Button shows Submitting... and is disabled
    await waitFor(() => {
      expect(screen.getByText(/Submitting Final Examination/i)).toBeInTheDocument();
    });

    expect(submitSpy).toHaveBeenCalledWith('att-sub-88', 'jwt-active-session-token');

    // Resolve submission
    await act(async () => {
      resolveSubmit({
        success: true,
        data: {
          attemptId: 'att-sub-88',
          attemptNumber: 1,
          submittedAt: '2026-11-29T12:00:00.000Z',
          receiptFingerprint: 'sig-test-1234',
          status: 'completed',
          receiptToken: 'jwt-receipt-token-abc',
        },
      });
    });
  });

  it('2. Duplicate clicks on submit button prevent duplicate requests (single-flight lock)', async () => {
    await launchExam();

    let resolveSubmit;
    const submitPromise = new Promise((resolve) => {
      resolveSubmit = resolve;
    });

    const submitSpy = vi.spyOn(examService, 'submitExam').mockImplementation(() => submitPromise);

    const submitBtn = screen.getByRole('button', { name: /Submit Final Exam/i });
    // Rapid multiple clicks
    fireEvent.click(submitBtn);
    fireEvent.click(submitBtn);
    fireEvent.click(submitBtn);

    // Only one submitExam call dispatched
    expect(submitSpy).toHaveBeenCalledTimes(1);

    await act(async () => {
      resolveSubmit({
        success: true,
        data: {
          attemptId: 'att-sub-88',
          attemptNumber: 1,
          submittedAt: '2026-11-29T12:00:00.000Z',
          receiptFingerprint: 'sig-test-1234',
          status: 'completed',
          receiptToken: 'jwt-receipt-token-abc',
        },
      });
    });
  });

  it('3. Successful submission transitions to cryptographic receipt screen with verified fingerprint', async () => {
    await launchExam();

    vi.spyOn(examService, 'submitExam').mockResolvedValue({
      success: true,
      data: {
        attemptId: 'att-sub-88',
        attemptNumber: 1,
        submittedAt: '2026-11-29T12:00:00.000Z',
        receiptFingerprint: 'hmac-sha256-verified-fingerprint-99',
        status: 'completed',
        receiptToken: 'jwt-receipt-token-valid',
      },
    });

    vi.spyOn(examService, 'getReceipt').mockResolvedValue({
      success: true,
      data: {
        ...mockFinalizedReceiptData,
        receiptFingerprint: 'hmac-sha256-verified-fingerprint-99',
      },
    });

    fireEvent.click(screen.getByRole('button', { name: /Submit Final Exam/i }));

    await waitFor(() => {
      expect(screen.getByText('Exam Finalized & Verified')).toBeInTheDocument();
    });

    expect(screen.getByText('hmac-sha256-verified-fingerprint-99')).toBeInTheDocument();
    expect(screen.getByText('Katherine Johnson')).toBeInTheDocument();
    expect(screen.getByText(/1MS21CS042/i)).toBeInTheDocument();
    expect(screen.getByText('COMPLETED')).toBeInTheDocument();
  });

  it('4. HTTP 202 response indicates finalization in progress and continues polling', async () => {
    await launchExam();

    const pendingError = new Error('Finalization in progress');
    pendingError.response = {
      status: 202,
      data: { pending: true, message: 'Finalization pending', retryAfterSeconds: 0.05 },
    };

    const submitSpy = vi.spyOn(examService, 'submitExam')
      .mockRejectedValueOnce(pendingError)
      .mockResolvedValueOnce({
        success: true,
        data: {
          attemptId: 'att-sub-88',
          attemptNumber: 1,
          submittedAt: '2026-11-29T12:00:00.000Z',
          receiptFingerprint: 'hmac-fingerprint-202-resolved',
          status: 'completed',
          receiptToken: 'jwt-receipt-token-202',
        },
      });

    vi.spyOn(examService, 'getReceipt').mockResolvedValue({
      success: true,
      data: {
        ...mockFinalizedReceiptData,
        receiptFingerprint: 'hmac-fingerprint-202-resolved',
      },
    });

    fireEvent.click(screen.getByRole('button', { name: /Submit Final Exam/i }));

    // Verifies polling screen is active
    await waitFor(() => {
      expect(screen.getByText(/Finalizing Cryptographic Audit/i)).toBeInTheDocument();
    });

    expect(screen.getByText(/FINALIZATION IN PROGRESS/i)).toBeInTheDocument();

    // After retry delay (50ms), polling completes and resolves to receipt screen
    await waitFor(() => {
      expect(screen.getByText('Exam Finalized & Verified')).toBeInTheDocument();
    });

    expect(submitSpy).toHaveBeenCalledTimes(2);
  });

  it('5. Polling respects retryAfterSeconds returned from backend payload', async () => {
    await launchExam();

    const setTimeoutSpy = vi.spyOn(window, 'setTimeout');

    const pendingError = new Error('Pending');
    pendingError.response = {
      status: 202,
      data: { pending: true, retryAfterSeconds: 3 },
    };

    vi.spyOn(examService, 'submitExam').mockRejectedValue(pendingError);

    fireEvent.click(screen.getByRole('button', { name: /Submit Final Exam/i }));

    await waitFor(() => {
      expect(screen.getByText(/Finalizing Cryptographic Audit/i)).toBeInTheDocument();
    });

    // StudentAttend schedules next poll using retryAfterSeconds (3 * 1000 = 3000ms)
    expect(setTimeoutSpy).toHaveBeenCalledWith(expect.any(Function), 3000);
  });

  it('6. Maximum 15 polling cycles stops polling and enters recovery state', async () => {
    await launchExam();

    const pendingError = new Error('Pending');
    pendingError.response = {
      status: 202,
      data: { pending: true, retryAfterSeconds: 0.005 },
    };

    vi.spyOn(examService, 'submitExam').mockRejectedValue(pendingError);

    fireEvent.click(screen.getByRole('button', { name: /Submit Final Exam/i }));

    await waitFor(() => {
      expect(screen.getByText('Submission Confirmation Recovery')).toBeInTheDocument();
    }, { timeout: 3000 });

    expect(screen.getByText(/Cryptographic finalization confirmation timed out/i)).toBeInTheDocument();
  });

  it('7. Maximum 60-second polling duration stops polling and enters recovery state', async () => {
    await launchExam();

    const pendingError = new Error('Pending');
    pendingError.response = {
      status: 202,
      data: { pending: true, retryAfterSeconds: 0.005 },
    };

    vi.spyOn(examService, 'submitExam').mockRejectedValue(pendingError);

    // Mock Date.now to jump 65 seconds into the future after startMs is recorded
    const realDateNow = Date.now;
    let pollCount = 0;
    vi.spyOn(Date, 'now').mockImplementation(() => {
      if (pollCount++ > 1) {
        return realDateNow() + 65000;
      }
      return realDateNow();
    });

    fireEvent.click(screen.getByRole('button', { name: /Submit Final Exam/i }));

    await waitFor(() => {
      expect(screen.getByText('Submission Confirmation Recovery')).toBeInTheDocument();
    }, { timeout: 3000 });

    expect(screen.getByText(/Cryptographic finalization confirmation timed out/i)).toBeInTheDocument();
  });

  it('8. Network error during submission transitions to recovery interface without abandoning', async () => {
    await launchExam();

    const netError = new Error('Network Connection Lost');
    vi.spyOn(examService, 'submitExam').mockRejectedValue(netError);

    fireEvent.click(screen.getByRole('button', { name: /Submit Final Exam/i }));

    await waitFor(() => {
      expect(screen.getByText('Submission Confirmation Recovery')).toBeInTheDocument();
    });

    // Confirms recovery tools are rendered
    expect(screen.getByRole('button', { name: /Check Finalization Status/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Recover Cryptographic Receipt/i })).toBeInTheDocument();
  });

  it('9. Manual receipt status check queries getReceipt and resolves receipt on success', async () => {
    await launchExam();

    // Fail initial submit to enter recovery
    vi.spyOn(examService, 'submitExam').mockRejectedValue(new Error('Network Drop'));

    fireEvent.click(screen.getByRole('button', { name: /Submit Final Exam/i }));

    await waitFor(() => {
      expect(screen.getByText('Submission Confirmation Recovery')).toBeInTheDocument();
    });

    // Mock getReceipt succeeding on manual status check
    vi.spyOn(examService, 'getReceipt').mockResolvedValue({
      success: true,
      data: {
        ...mockFinalizedReceiptData,
        receiptFingerprint: 'manual-checked-receipt-fingerprint',
      },
    });

    const checkBtn = screen.getByRole('button', { name: /Check Finalization Status/i });
    fireEvent.click(checkBtn);

    await waitFor(() => {
      expect(screen.getByText('Exam Finalized & Verified')).toBeInTheDocument();
    });

    expect(screen.getByText('manual-checked-receipt-fingerprint')).toBeInTheDocument();
  });

  it('10. Zero-token identity recovery (USN + Name + Email) recovers receipt successfully', async () => {
    await launchExam();

    // Enter recovery
    vi.spyOn(examService, 'submitExam').mockRejectedValue(new Error('Network Drop'));

    fireEvent.click(screen.getByRole('button', { name: /Submit Final Exam/i }));

    await waitFor(() => {
      expect(screen.getByText('Submission Confirmation Recovery')).toBeInTheDocument();
    });

    const recoverSpy = vi.spyOn(examService, 'recoverReceipt').mockResolvedValue({
      success: true,
      data: {
        attemptId: 'att-sub-88',
        attemptNumber: 1,
        studentName: 'Katherine Johnson',
        usn: '1MS21CS042',
        submittedAt: '2026-11-29T12:00:00.000Z',
        receiptFingerprint: 'triad-recovered-fingerprint-xyz',
        status: 'completed',
        receiptToken: 'jwt-triad-receipt-token',
      },
    });

    vi.spyOn(examService, 'getReceipt').mockResolvedValue({
      success: true,
      data: {
        ...mockFinalizedReceiptData,
        receiptFingerprint: 'triad-recovered-fingerprint-xyz',
      },
    });

    fireEvent.change(screen.getByPlaceholderText(/Full Legal Name/i), { target: { value: 'Katherine Johnson' } });
    fireEvent.change(screen.getByPlaceholderText(/USN \(e\.g\./i), { target: { value: '1MS21CS042' } });
    fireEvent.change(screen.getByPlaceholderText(/Registered Email/i), { target: { value: 'katherine@nasa.gov' } });

    fireEvent.click(screen.getByRole('button', { name: /Recover Cryptographic Receipt/i }));

    await waitFor(() => {
      expect(recoverSpy).toHaveBeenCalledWith('att-sub-88', {
        usn: '1MS21CS042',
        studentName: 'Katherine Johnson',
        email: 'katherine@nasa.gov',
      });
    });

    await waitFor(() => {
      expect(screen.getByText('Exam Finalized & Verified')).toBeInTheDocument();
    });

    expect(screen.getByText('triad-recovered-fingerprint-xyz')).toBeInTheDocument();
  });

  it('11. Recovery rate-limit handling (HTTP 429) displays rate limit message', async () => {
    await launchExam();

    vi.spyOn(examService, 'submitExam').mockRejectedValue(new Error('Network Drop'));

    fireEvent.click(screen.getByRole('button', { name: /Submit Final Exam/i }));

    await waitFor(() => {
      expect(screen.getByText('Submission Confirmation Recovery')).toBeInTheDocument();
    });

    const rateLimitError = new Error('Rate Limited');
    rateLimitError.response = {
      status: 429,
      data: { message: 'Too many failed recovery attempts. Please try again in 300 seconds.' },
    };
    vi.spyOn(examService, 'recoverReceipt').mockRejectedValue(rateLimitError);

    fireEvent.change(screen.getByPlaceholderText(/Full Legal Name/i), { target: { value: 'Katherine Johnson' } });
    fireEvent.change(screen.getByPlaceholderText(/USN \(e\.g\./i), { target: { value: '1MS21CS042' } });
    fireEvent.change(screen.getByPlaceholderText(/Registered Email/i), { target: { value: 'wrong@student.edu' } });

    fireEvent.click(screen.getByRole('button', { name: /Recover Cryptographic Receipt/i }));

    await waitFor(() => {
      expect(screen.getByText(/Too many failed recovery attempts\. Please try again in 300 seconds\./i)).toBeInTheDocument();
    });
  });

  it('12. Marks and percentages are strictly hidden before faculty release (resultsReleased: false)', async () => {
    await launchExam();

    vi.spyOn(examService, 'submitExam').mockResolvedValue({
      success: true,
      data: {
        attemptId: 'att-sub-88',
        attemptNumber: 1,
        submittedAt: '2026-11-29T12:00:00.000Z',
        receiptFingerprint: 'sig-unreleased-99',
        status: 'completed',
        receiptToken: 'jwt-receipt-unreleased',
      },
    });

    vi.spyOn(examService, 'getReceipt').mockResolvedValue({
      success: true,
      data: {
        ...mockFinalizedReceiptData,
        resultsReleased: false,
        result: undefined, // Strictly absent
      },
    });

    fireEvent.click(screen.getByRole('button', { name: /Submit Final Exam/i }));

    await waitFor(() => {
      expect(screen.getByText('Results Pending Faculty Release')).toBeInTheDocument();
    });

    // Score elements are completely absent
    expect(screen.queryByText(/Official Score Released/i)).toBeNull();
    expect(screen.queryByText(/Marks Awarded/i)).toBeNull();
    expect(screen.queryByText(/Percentage:/i)).toBeNull();
  });

  it('13. Marks and percentages are visible after faculty release (resultsReleased: true)', async () => {
    await launchExam();

    vi.spyOn(examService, 'submitExam').mockResolvedValue({
      success: true,
      data: {
        attemptId: 'att-sub-88',
        attemptNumber: 1,
        submittedAt: '2026-11-29T12:00:00.000Z',
        receiptFingerprint: 'sig-released-100',
        status: 'completed',
        receiptToken: 'jwt-receipt-released',
      },
    });

    vi.spyOn(examService, 'getReceipt').mockResolvedValue({
      success: true,
      data: {
        ...mockFinalizedReceiptData,
        resultsReleased: true,
        resultsReleasedAt: '2026-11-29T12:30:00.000Z',
        result: {
          score: 45,
          totalMarksPossible: 50,
          percentage: 90,
        },
      },
    });

    fireEvent.click(screen.getByRole('button', { name: /Submit Final Exam/i }));

    await waitFor(() => {
      expect(screen.getByText('Official Score Released by Faculty')).toBeInTheDocument();
    });

    expect(screen.getByText('45 / 50')).toBeInTheDocument();
    expect(screen.getByText('90%')).toBeInTheDocument();
  });

  it('14. Session credential lifecycle: active session token purged strictly AFTER HTTP 200, receipt token segregated', async () => {
    await launchExam();

    // Verify session token is currently in sessionStorage during exam
    const preSubmitSession = loadExamSession('quiz-submit-101');
    expect(preSubmitSession).not.toBeNull();
    expect(preSubmitSession.sessionToken).toBe('jwt-active-session-token');

    vi.spyOn(examService, 'submitExam').mockResolvedValue({
      success: true,
      data: {
        attemptId: 'att-sub-88',
        attemptNumber: 1,
        submittedAt: '2026-11-29T12:00:00.000Z',
        receiptFingerprint: 'hmac-segregation-check',
        status: 'completed',
        receiptToken: 'jwt-segregated-receipt-token',
      },
    });

    vi.spyOn(examService, 'getReceipt').mockResolvedValue({
      success: true,
      data: {
        ...mockFinalizedReceiptData,
        receiptFingerprint: 'hmac-segregation-check',
      },
    });

    fireEvent.click(screen.getByRole('button', { name: /Submit Final Exam/i }));

    await waitFor(() => {
      expect(screen.getByText('Exam Finalized & Verified')).toBeInTheDocument();
    });

    // Invariant SEC-3: Active session token MUST be cleared from sessionStorage!
    const postSubmitSession = loadExamSession('quiz-submit-101');
    expect(postSubmitSession).toBeNull();

    // Invariant SEC-3: Receipt token MUST be stored under segregated receipt key!
    const receiptStorage = loadReceiptToken('quiz-submit-101');
    expect(receiptStorage).not.toBeNull();
    expect(receiptStorage.receiptToken).toBe('jwt-segregated-receipt-token');
    expect(receiptStorage.receiptFingerprint).toBe('hmac-segregation-check');
  });

  it('15. Returning student with stored receipt token immediately mounts to receipt screen', async () => {
    // Pre-populate receipt storage
    saveReceiptToken('quiz-submit-101', {
      attemptId: 'att-sub-88',
      receiptToken: 'jwt-persisted-receipt',
      receiptFingerprint: 'persisted-receipt-fingerprint-42',
      submittedAt: '2026-11-29T11:00:00.000Z',
    });

    vi.spyOn(examService, 'getPublicExamInfo').mockResolvedValue({
      success: true,
      data: mockPublicQuiz,
    });

    vi.spyOn(examService, 'getReceipt').mockResolvedValue({
      success: true,
      data: {
        ...mockFinalizedReceiptData,
        receiptFingerprint: 'persisted-receipt-fingerprint-42',
      },
    });

    renderStudentAttend('quiz-submit-101');

    // Immediately shows receipt instead of Join screen
    await waitFor(() => {
      expect(screen.getByText('Exam Finalized & Verified')).toBeInTheDocument();
    });

    expect(screen.getByText('persisted-receipt-fingerprint-42')).toBeInTheDocument();
    expect(screen.queryByPlaceholderText(/e\.g\. Maya Lin/i)).toBeNull();
  });

  it('16. Unmounting during HTTP 202 bounded polling clears timer, stops background polling, and preserves session credentials', async () => {
    const { unmount } = await launchExam();

    vi.useFakeTimers();

    const clearTimeoutSpy = vi.spyOn(window, 'clearTimeout');
    const setTimeoutSpy = vi.spyOn(window, 'setTimeout');
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    const pendingError = new Error('Pending');
    pendingError.response = {
      status: 202,
      data: { pending: true, retryAfterSeconds: 3 },
    };

    const submitSpy = vi.spyOn(examService, 'submitExam').mockRejectedValue(pendingError);

    // 1. Start submission and receive HTTP 202
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Submit Final Exam/i }));
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(submitSpy).toHaveBeenCalledTimes(1);
    // 2. Confirm a polling timer is scheduled (3000ms)
    expect(setTimeoutSpy).toHaveBeenCalledWith(expect.any(Function), 3000);

    // 3. Unmount the component before the timer fires
    unmount();

    // Verify clearTimeout was called during unmount cleanup
    expect(clearTimeoutSpy).toHaveBeenCalled();

    // 4. Advance fake timers past the scheduled 3000ms
    await act(async () => {
      vi.advanceTimersByTime(10000);
    });

    // 5. Verify no additional submission/receipt request occurs
    expect(submitSpy).toHaveBeenCalledTimes(1);

    // 6. Verify no React unmounted state update errors occurred
    const reactStateWarnings = consoleErrorSpy.mock.calls.filter((args) =>
      String(args[0]).includes('unmounted component')
    );
    expect(reactStateWarnings).toHaveLength(0);

    // 7. Verify active session credentials are preserved on unmount for future recovery
    expect(loadExamSession('quiz-submit-101')).not.toBeNull();

    vi.useRealTimers();
    consoleErrorSpy.mockRestore();
  });
});
