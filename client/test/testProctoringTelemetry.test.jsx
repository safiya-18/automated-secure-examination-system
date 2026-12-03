/**
 * Comprehensive Component Integration Tests for Proctoring Telemetry & Termination Guard (Phase 7 Task 5)
 *
 * Verifies:
 * 1. Tab visibility changes (document.hidden = true) dispatch TAB_SWITCH with session token.
 * 2. Window blur events dispatch WINDOW_BLUR telemetry.
 * 3. Fullscreen exit after explicit entry dispatches FULLSCREEN_EXIT telemetry.
 * 4. Client-side sliding debounce (2500ms) prevents duplicate/accidental events per type.
 * 5. Telemetry API payload contains only eventType and eventDescription (zero tokens in body/query).
 * 6. Network failure or server errors in recordTelemetry are caught safely without disrupting the exam.
 * 7. Backend-triggered termination (terminated: true) locks all option buttons, displays termination banner, and stops AutoSaveQueue.
 * 8. Termination preserves session token in sessionStorage (crucial invariant for finalization & receipt).
 * 9. Event listeners and debounce timers are cleanly removed upon unmount.
 */

import React from 'react';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import StudentAttend from '../src/pages/student/StudentAttend.jsx';
import { examService } from '../src/services/api.js';
import {
  saveExamSession,
  loadExamSession,
  clearExamSession,
} from '../src/utils/examQueue.js';

function renderStudentAttend(quizId = 'quiz-proctor-101') {
  return render(
    <MemoryRouter initialEntries={[`/attend/${quizId}`]}>
      <Routes>
        <Route path="/attend/:quizId" element={<StudentAttend />} />
      </Routes>
    </MemoryRouter>
  );
}

const mockQuestions = [
  {
    _id: 'q-proc-1',
    questionText: 'What constitutes an atomic broadcast primitive in distributed systems?',
    marks: 5,
    options: [
      { optionId: 'opt-p1', text: 'Total order delivery to all non-faulty nodes' },
      { optionId: 'opt-p2', text: 'Best-effort delivery without order' },
    ],
  },
];

const mockPublicQuiz = {
  _id: 'quiz-proctor-101',
  title: 'Distributed Systems Security & Consensus',
  duration: 60,
  totalMarks: 50,
  questionsPerStudent: 1,
  isOpen: true,
  isUpcoming: false,
  isClosed: false,
};

describe('Task 5: Proctoring Telemetry Listeners & Termination Guard', () => {
  beforeEach(() => {
    sessionStorage.clear();
    localStorage.clear();
    vi.restoreAllMocks();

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

  async function launchExam(recordTelemetryMock = vi.fn().mockResolvedValue({ success: true, logged: true, debounced: false, terminated: false, violationCount: 1 })) {
    vi.spyOn(examService, 'getPublicExamInfo').mockResolvedValue({
      success: true,
      data: mockPublicQuiz,
    });

    vi.spyOn(examService, 'verifyAndStartExam').mockResolvedValue({
      success: true,
      resumed: false,
      attemptId: 'att-proc-99',
      sessionToken: 'jwt-proc-session-token',
      expiresAt: new Date(Date.now() + 3600000).toISOString(),
      remainingSeconds: 3600,
      questions: mockQuestions,
      submittedAnswers: [],
    });

    vi.spyOn(examService, 'recordTelemetry').mockImplementation(recordTelemetryMock);

    const renderResult = renderStudentAttend('quiz-proctor-101');

    await waitFor(() => {
      expect(screen.getByPlaceholderText(/e\.g\. Maya Lin/i)).toBeInTheDocument();
    });

    fireEvent.change(screen.getByPlaceholderText(/e\.g\. Maya Lin/i), { target: { value: 'Alan Turing' } });
    fireEvent.change(screen.getByPlaceholderText(/e\.g\. 1MS21CS042/i), { target: { value: '1MS21CS007' } });
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: /Enter Fullscreen & Begin Exam/i }));

    await waitFor(() => {
      expect(screen.getByText('What constitutes an atomic broadcast primitive in distributed systems?')).toBeInTheDocument();
    });

    return renderResult;
  }

  it('1. Tab visibility changes (document.hidden = true) dispatch TAB_SWITCH telemetry with session token', async () => {
    const telemSpy = vi.fn().mockResolvedValue({
      success: true,
      logged: true,
      debounced: false,
      terminated: false,
      violationCount: 1,
    });

    await launchExam(telemSpy);

    // Simulate tab switch by setting document.hidden to true and dispatching visibilitychange
    Object.defineProperty(document, 'hidden', { value: true, configurable: true });
    fireEvent(document, new Event('visibilitychange'));

    expect(telemSpy).toHaveBeenCalledWith(
      'att-proc-99',
      {
        eventType: 'TAB_SWITCH',
        eventDescription: expect.stringContaining('switched browser tab'),
      },
      'jwt-proc-session-token'
    );

    // Non-punitive warning toast is displayed
    await waitFor(() => {
      expect(screen.getByText(/Focus interruption recorded\. Please remain in the examination window\./i)).toBeInTheDocument();
    });

    // Reset document.hidden
    Object.defineProperty(document, 'hidden', { value: false, configurable: true });
  });

  it('2. Window blur events dispatch WINDOW_BLUR telemetry', async () => {
    const telemSpy = vi.fn().mockResolvedValue({
      success: true,
      logged: true,
      debounced: false,
      terminated: false,
      violationCount: 1,
    });

    await launchExam(telemSpy);

    // Simulate window losing focus
    fireEvent(window, new Event('blur'));

    expect(telemSpy).toHaveBeenCalledWith(
      'att-proc-99',
      {
        eventType: 'WINDOW_BLUR',
        eventDescription: expect.stringContaining('lost active focus'),
      },
      'jwt-proc-session-token'
    );
  });

  it('3. Fullscreen exit after explicit entry dispatches FULLSCREEN_EXIT telemetry', async () => {
    const telemSpy = vi.fn().mockResolvedValue({
      success: true,
      logged: true,
      debounced: false,
      terminated: false,
      violationCount: 1,
    });

    await launchExam(telemSpy);

    // Simulate user exiting fullscreen mode
    Object.defineProperty(document, 'fullscreenElement', { value: null, configurable: true });
    fireEvent(document, new Event('fullscreenchange'));

    expect(telemSpy).toHaveBeenCalledWith(
      'att-proc-99',
      {
        eventType: 'FULLSCREEN_EXIT',
        eventDescription: expect.stringContaining('exited mandatory fullscreen'),
      },
      'jwt-proc-session-token'
    );

    // Fullscreen recovery prompt appears
    await waitFor(() => {
      expect(screen.getByRole('button', { name: /Re-enter Fullscreen/i })).toBeInTheDocument();
    });
  });

  it('4. Client-side sliding debounce (2500ms) suppresses rapid duplicate events per event type', async () => {
    let mockNow = 100000;
    vi.spyOn(Date, 'now').mockImplementation(() => mockNow);

    const telemSpy = vi.fn().mockResolvedValue({
      success: true,
      logged: true,
      debounced: false,
      terminated: false,
      violationCount: 1,
    });

    await launchExam(telemSpy);

    // Fire 3 consecutive blur events within 500ms
    fireEvent(window, new Event('blur'));
    mockNow += 200;
    fireEvent(window, new Event('blur'));
    mockNow += 300;
    fireEvent(window, new Event('blur'));

    // Should only have dispatched once due to 2500ms client debounce
    expect(telemSpy).toHaveBeenCalledTimes(1);

    // Advance time past 2500ms
    mockNow += 2600;
    fireEvent(window, new Event('blur'));

    // Second call allowed after debounce window expired
    expect(telemSpy).toHaveBeenCalledTimes(2);
  });

  it('5. Telemetry API payload schema never includes session tokens in request body or URLs', async () => {
    const telemSpy = vi.fn().mockResolvedValue({
      success: true,
      logged: true,
      debounced: false,
      terminated: false,
      violationCount: 1,
    });

    await launchExam(telemSpy);

    fireEvent(window, new Event('blur'));

    const callArgs = telemSpy.mock.calls[0];
    const payload = callArgs[1];

    // Payload has strictly eventType and eventDescription
    expect(Object.keys(payload).sort()).toEqual(['eventDescription', 'eventType']);
    expect(payload.sessionToken).toBeUndefined();
    expect(payload.token).toBeUndefined();
  });

  it('6. Network failure or 500 error in recordTelemetry does NOT crash exam interface', async () => {
    const netError = new Error('Network Connection Error');
    const telemSpy = vi.fn().mockRejectedValue(netError);

    const saveSpy = vi.spyOn(examService, 'saveAnswer').mockResolvedValue({
      success: true,
      data: { savedAt: new Date().toISOString() },
    });

    await launchExam(telemSpy);

    // Trigger blur event which fails on network
    fireEvent(window, new Event('blur'));

    // Ensure student can still select option and auto-save proceeds normally
    const optBtn = screen.getByRole('button', { name: /Total order delivery to all non-faulty nodes/i });
    fireEvent.click(optBtn);

    await waitFor(() => {
      expect(saveSpy).toHaveBeenCalled();
    });
  });

  it('7. Backend-triggered termination (terminated: true) locks editing, disables buttons, and shows termination alert', async () => {
    const telemSpy = vi.fn().mockResolvedValue({
      success: true,
      logged: true,
      debounced: false,
      terminated: true,
      violationCount: 4,
      message: 'Maximum proctoring violations exceeded. Exam auto-terminated.',
    });

    await launchExam(telemSpy);

    // Trigger blur which crosses termination limit
    fireEvent(window, new Event('blur'));

    // Termination alert is prominently displayed
    await waitFor(() => {
      expect(screen.getByText('EXAMINATION TERMINATED BY PROCTOR')).toBeInTheDocument();
    });

    expect(screen.getByText(/Maximum proctoring violations exceeded\. Exam auto-terminated\./i)).toBeInTheDocument();
    expect(screen.getByText('Proctor Terminated')).toBeInTheDocument();

    // Option buttons are strictly disabled
    const optBtn = screen.getByRole('button', { name: /Total order delivery to all non-faulty nodes/i });
    expect(optBtn).toBeDisabled();

    // Submit button changes to View Audit Receipt
    expect(screen.getByRole('button', { name: /View Audit Receipt/i })).toBeInTheDocument();
  });

  it('8. Proctor termination strictly preserves active session token in sessionStorage', async () => {
    const telemSpy = vi.fn().mockResolvedValue({
      success: true,
      logged: true,
      debounced: false,
      terminated: true,
      violationCount: 5,
      message: 'Proctor termination.',
    });

    await launchExam(telemSpy);

    fireEvent(window, new Event('blur'));

    await waitFor(() => {
      expect(screen.getByText('EXAMINATION TERMINATED BY PROCTOR')).toBeInTheDocument();
    });

    // Invariant SEC-2 & SEC-3: Session token MUST be preserved in sessionStorage!
    const savedSession = loadExamSession('quiz-proctor-101');
    expect(savedSession).not.toBeNull();
    expect(savedSession.sessionToken).toBe('jwt-proc-session-token');
    expect(savedSession.attemptId).toBe('att-proc-99');
  });

  it('9. Event listeners and debounce timers are cleanly removed when component unmounts', async () => {
    const removeEventListenerSpy = vi.spyOn(document, 'removeEventListener');
    const windowRemoveSpy = vi.spyOn(window, 'removeEventListener');

    const { unmount } = await launchExam();

    unmount();

    expect(removeEventListenerSpy).toHaveBeenCalledWith('visibilitychange', expect.any(Function));
    expect(windowRemoveSpy).toHaveBeenCalledWith('blur', expect.any(Function));
    expect(removeEventListenerSpy).toHaveBeenCalledWith('fullscreenchange', expect.any(Function));
  });
});
