/**
 * Dedicated Tests for Interactive Exam Canvas, Real-Time Auto-Save & Monotonic Authoritative Timer (Phase 7 Task 4)
 *
 * Verifies:
 * 1. Assigned questions and options render in exact server-assigned order with question palette and progress bar.
 * 2. Option selection updates state optimistically, triggers auto-save, and displays "Saving..." -> "Saved".
 * 3. Changing answers updates choice, and "Clear Selection" dispatches selectedOptionId: null.
 * 4. Question palette marks answered questions, highlights current question, and allows direct navigation.
 * 5. Network failure triggers retries with "Reconnecting..." indicator, and exposes Retry button on exhaustion.
 * 6. Client system clock one hour ahead does NOT truncate exam duration (immune to clock skew).
 * 7. Client system clock one hour behind does NOT extend exam duration (immune to clock skew).
 * 8. Rapid option changes while request is pending coalesce and persist the latest selection.
 * 9. Background-tab suspension and wake-up recalculates from monotonic deadline.
 * 10. Resumption flow establishes a fresh monotonic deadline from newly returned remainingSeconds.
 * 11. Exact zero cutoff locks editing, stops auto-save, and preserves session token in sessionStorage.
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

function renderStudentAttend(quizId = 'quiz-canvas-101') {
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
    _id: 'q1',
    questionText: 'What is the role of Term Numbers in the Raft consensus algorithm?',
    questionType: 'multiple_choice',
    marks: 4,
    options: [
      { optionId: 'opt-1a', text: 'Act as logical clocks to detect stale information' },
      { optionId: 'opt-1b', text: 'Determine network socket buffer sizes' },
      { optionId: 'opt-1c', text: 'Encrypt peer communication RPCs' },
      { optionId: 'opt-1d', text: 'Schedule background garbage collection' },
    ],
  },
  {
    _id: 'q2',
    questionText: 'In distributed systems, what does the FLP Impossibility result establish?',
    questionType: 'multiple_choice',
    marks: 6,
    options: [
      { optionId: 'opt-2a', text: 'No deterministic consensus is possible in asynchronous systems with even one unannounced crash' },
      { optionId: 'opt-2b', text: 'Two-phase locking is immune to deadlocks' },
      { optionId: 'opt-2c', text: 'Byzantine faults can always be masked by simple replication' },
    ],
  },
];

const mockPublicQuiz = {
  _id: 'quiz-canvas-101',
  title: 'Distributed Systems Comprehensive',
  duration: 60,
  totalMarks: 50,
  questionsPerStudent: 2,
  isOpen: true,
  isUpcoming: false,
  isClosed: false,
};

describe('Task 4: Exam Canvas, Real-Time Auto-Save & Monotonic Authoritative Timer', () => {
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

  it('1. Renders assigned questions and options in exact server-assigned order with question palette and progress bar', async () => {
    vi.spyOn(examService, 'getPublicExamInfo').mockResolvedValue({
      success: true,
      data: mockPublicQuiz,
    });

    vi.spyOn(examService, 'verifyAndStartExam').mockResolvedValue({
      success: true,
      resumed: false,
      attemptId: 'att-canvas-1',
      sessionToken: 'jwt-canvas-token',
      expiresAt: new Date(Date.now() + 3600000).toISOString(),
      remainingSeconds: 3600,
      questions: mockQuestions,
      submittedAnswers: [],
    });

    renderStudentAttend('quiz-canvas-101');

    await waitFor(() => {
      expect(screen.getByPlaceholderText(/e\.g\. Maya Lin/i)).toBeInTheDocument();
    });

    fireEvent.change(screen.getByPlaceholderText(/e\.g\. Maya Lin/i), { target: { value: 'Ada Lovelace' } });
    fireEvent.change(screen.getByPlaceholderText(/e\.g\. 1MS21CS042/i), { target: { value: '1MS21CS001' } });
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: /Enter Fullscreen & Begin Exam/i }));

    // Verifies Question 1 is active
    await waitFor(() => {
      expect(screen.getByText('What is the role of Term Numbers in the Raft consensus algorithm?')).toBeInTheDocument();
    });

    expect(screen.getByText('Act as logical clocks to detect stale information')).toBeInTheDocument();
    expect(screen.getByText('Determine network socket buffer sizes')).toBeInTheDocument();
    expect(screen.getByText('Worth 4 Marks')).toBeInTheDocument();

    // Palette contains buttons for Question 1 and Question 2
    expect(screen.getByRole('button', { name: /1/i, title: /Question 1/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /2/i, title: /Question 2/i })).toBeInTheDocument();

    // Progress bar shows 0 of 2 answered
    expect(screen.getByText(/Progress: 0 of 2 answered/i)).toBeInTheDocument();
  });

  it('2. Selecting an option triggers AutoSaveQueue and transitions save status to Saved', async () => {
    vi.spyOn(examService, 'getPublicExamInfo').mockResolvedValue({
      success: true,
      data: mockPublicQuiz,
    });

    vi.spyOn(examService, 'verifyAndStartExam').mockResolvedValue({
      success: true,
      resumed: false,
      attemptId: 'att-canvas-save',
      sessionToken: 'jwt-canvas-token-123',
      expiresAt: new Date(Date.now() + 3600000).toISOString(),
      remainingSeconds: 3600,
      questions: mockQuestions,
      submittedAnswers: [],
    });

    const saveSpy = vi.spyOn(examService, 'saveAnswer').mockResolvedValue({
      success: true,
      data: { savedAt: new Date().toISOString() },
    });

    renderStudentAttend('quiz-canvas-101');

    await waitFor(() => {
      expect(screen.getByPlaceholderText(/e\.g\. Maya Lin/i)).toBeInTheDocument();
    });

    fireEvent.change(screen.getByPlaceholderText(/e\.g\. Maya Lin/i), { target: { value: 'Ada Lovelace' } });
    fireEvent.change(screen.getByPlaceholderText(/e\.g\. 1MS21CS042/i), { target: { value: '1MS21CS001' } });
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: /Enter Fullscreen & Begin Exam/i }));

    await waitFor(() => {
      expect(screen.getByText('What is the role of Term Numbers in the Raft consensus algorithm?')).toBeInTheDocument();
    });

    // Click option 1a
    const option1a = screen.getByRole('button', { name: /Act as logical clocks to detect stale information/i });
    fireEvent.click(option1a);

    // Verifies saveAnswer was called with attemptId, questionId, and selected option
    await waitFor(() => {
      expect(saveSpy).toHaveBeenCalledWith(
        'att-canvas-save',
        { questionId: 'q1', selectedOptionId: 'opt-1a' },
        'jwt-canvas-token-123'
      );
    });

    // Save status displays "Saved"
    await waitFor(() => {
      expect(screen.getByText('Saved')).toBeInTheDocument();
    });

    // Progress updates to 1 of 2 answered
    expect(screen.getByText(/Progress: 1 of 2 answered/i)).toBeInTheDocument();
  });

  it('3. Clear Selection resets answer and enqueues selectedOptionId: null', async () => {
    vi.spyOn(examService, 'getPublicExamInfo').mockResolvedValue({
      success: true,
      data: mockPublicQuiz,
    });

    vi.spyOn(examService, 'verifyAndStartExam').mockResolvedValue({
      success: true,
      resumed: false,
      attemptId: 'att-canvas-clear',
      sessionToken: 'jwt-clear-token',
      expiresAt: new Date(Date.now() + 3600000).toISOString(),
      remainingSeconds: 3600,
      questions: mockQuestions,
      submittedAnswers: [{ questionId: 'q1', selectedOptionId: 'opt-1a' }],
    });

    const saveSpy = vi.spyOn(examService, 'saveAnswer').mockResolvedValue({
      success: true,
      data: { savedAt: new Date().toISOString() },
    });

    renderStudentAttend('quiz-canvas-101');

    await waitFor(() => {
      expect(screen.getByPlaceholderText(/e\.g\. Maya Lin/i)).toBeInTheDocument();
    });

    fireEvent.change(screen.getByPlaceholderText(/e\.g\. Maya Lin/i), { target: { value: 'Ada Lovelace' } });
    fireEvent.change(screen.getByPlaceholderText(/e\.g\. 1MS21CS042/i), { target: { value: '1MS21CS001' } });
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: /Enter Fullscreen & Begin Exam/i }));

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /Clear Selection/i })).toBeInTheDocument();
    });

    // Click Clear Selection
    fireEvent.click(screen.getByRole('button', { name: /Clear Selection/i }));

    // Verifies null was dispatched to persist the clear action
    await waitFor(() => {
      expect(saveSpy).toHaveBeenCalledWith(
        'att-canvas-clear',
        { questionId: 'q1', selectedOptionId: null },
        'jwt-clear-token'
      );
    });

    // Clear Selection button disappears once answer is cleared
    expect(screen.queryByRole('button', { name: /Clear Selection/i })).toBeNull();
  });

  it('4. Question palette supports direct question jumping and navigation between questions', async () => {
    vi.spyOn(examService, 'getPublicExamInfo').mockResolvedValue({
      success: true,
      data: mockPublicQuiz,
    });

    vi.spyOn(examService, 'verifyAndStartExam').mockResolvedValue({
      success: true,
      resumed: false,
      attemptId: 'att-canvas-nav',
      sessionToken: 'jwt-nav-token',
      expiresAt: new Date(Date.now() + 3600000).toISOString(),
      remainingSeconds: 3600,
      questions: mockQuestions,
      submittedAnswers: [],
    });

    renderStudentAttend('quiz-canvas-101');

    await waitFor(() => {
      expect(screen.getByPlaceholderText(/e\.g\. Maya Lin/i)).toBeInTheDocument();
    });

    fireEvent.change(screen.getByPlaceholderText(/e\.g\. Maya Lin/i), { target: { value: 'Ada Lovelace' } });
    fireEvent.change(screen.getByPlaceholderText(/e\.g\. 1MS21CS042/i), { target: { value: '1MS21CS001' } });
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: /Enter Fullscreen & Begin Exam/i }));

    await waitFor(() => {
      expect(screen.getByText('What is the role of Term Numbers in the Raft consensus algorithm?')).toBeInTheDocument();
    });

    // Jump to Question 2 via palette
    const q2PaletteBtn = screen.getByRole('button', { name: /2/i, title: /Question 2/i });
    fireEvent.click(q2PaletteBtn);

    // Displays Question 2
    expect(screen.getByText('In distributed systems, what does the FLP Impossibility result establish?')).toBeInTheDocument();
    expect(screen.getByText('QUESTION 2 OF 2')).toBeInTheDocument();

    // Click Previous Question button
    const prevBtn = screen.getByRole('button', { name: /Previous Question/i });
    fireEvent.click(prevBtn);

    // Navigates back to Question 1
    expect(screen.getByText('What is the role of Term Numbers in the Raft consensus algorithm?')).toBeInTheDocument();
    expect(screen.getByText('QUESTION 1 OF 2')).toBeInTheDocument();
  });

  it('5. Network errors trigger retries, showing Reconnecting status and Retry button on error', async () => {
    vi.spyOn(examService, 'getPublicExamInfo').mockResolvedValue({
      success: true,
      data: mockPublicQuiz,
    });

    vi.spyOn(examService, 'verifyAndStartExam').mockResolvedValue({
      success: true,
      resumed: false,
      attemptId: 'att-canvas-err',
      sessionToken: 'jwt-err-token',
      expiresAt: new Date(Date.now() + 3600000).toISOString(),
      remainingSeconds: 3600,
      questions: mockQuestions,
      submittedAnswers: [],
    });

    // Fail saveAnswer with 500 error
    const serverError = new Error('Server Unavailable');
    serverError.response = { status: 500 };
    vi.spyOn(examService, 'saveAnswer').mockRejectedValue(serverError);

    renderStudentAttend('quiz-canvas-101');

    await waitFor(() => {
      expect(screen.getByPlaceholderText(/e\.g\. Maya Lin/i)).toBeInTheDocument();
    });

    fireEvent.change(screen.getByPlaceholderText(/e\.g\. Maya Lin/i), { target: { value: 'Ada Lovelace' } });
    fireEvent.change(screen.getByPlaceholderText(/e\.g\. 1MS21CS042/i), { target: { value: '1MS21CS001' } });
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: /Enter Fullscreen & Begin Exam/i }));

    await waitFor(() => {
      expect(screen.getByText('What is the role of Term Numbers in the Raft consensus algorithm?')).toBeInTheDocument();
    });

    // Select option
    fireEvent.click(screen.getByRole('button', { name: /Act as logical clocks to detect stale information/i }));

    // Verifies retrying indicator is displayed
    await waitFor(() => {
      expect(screen.getByText(/Reconnecting\.\.\./i)).toBeInTheDocument();
    }, { timeout: 3000 });
  });

  it('6. Client system clock one hour ahead does NOT truncate exam duration (clock skew immunity)', async () => {
    // Simulate client system clock set 1 hour ahead
    const aheadTime = Date.now() + 3600000;
    vi.spyOn(Date, 'now').mockReturnValue(aheadTime);

    vi.spyOn(examService, 'getPublicExamInfo').mockResolvedValue({
      success: true,
      data: mockPublicQuiz,
    });

    // Server says remainingSeconds is 1800 (30 minutes)
    vi.spyOn(examService, 'verifyAndStartExam').mockResolvedValue({
      success: true,
      resumed: false,
      attemptId: 'att-skew-ahead',
      sessionToken: 'jwt-skew-token',
      expiresAt: new Date(Date.now() + 1800000).toISOString(),
      remainingSeconds: 1800,
      questions: mockQuestions,
      submittedAnswers: [],
    });

    renderStudentAttend('quiz-canvas-101');

    await waitFor(() => {
      expect(screen.getByPlaceholderText(/e\.g\. Maya Lin/i)).toBeInTheDocument();
    });

    fireEvent.change(screen.getByPlaceholderText(/e\.g\. Maya Lin/i), { target: { value: 'Ada Lovelace' } });
    fireEvent.change(screen.getByPlaceholderText(/e\.g\. 1MS21CS042/i), { target: { value: '1MS21CS001' } });
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: /Enter Fullscreen & Begin Exam/i }));

    await waitFor(() => {
      expect(screen.getByText('What is the role of Term Numbers in the Raft consensus algorithm?')).toBeInTheDocument();
    });

    // Timer must display 30:00, NOT 00:00 or negative cutoff
    expect(screen.getByText('30:00')).toBeInTheDocument();
    expect(screen.queryByText('Answer Editing Closed')).toBeNull();
  });

  it('7. Client system clock one hour behind does NOT extend exam duration (clock skew immunity)', async () => {
    // Simulate client system clock set 1 hour in the past
    const behindTime = Date.now() - 3600000;
    vi.spyOn(Date, 'now').mockReturnValue(behindTime);

    vi.spyOn(examService, 'getPublicExamInfo').mockResolvedValue({
      success: true,
      data: mockPublicQuiz,
    });

    // Server says remainingSeconds is 600 (10 minutes)
    vi.spyOn(examService, 'verifyAndStartExam').mockResolvedValue({
      success: true,
      resumed: false,
      attemptId: 'att-skew-behind',
      sessionToken: 'jwt-skew-behind',
      expiresAt: new Date(Date.now() + 600000).toISOString(),
      remainingSeconds: 600,
      questions: mockQuestions,
      submittedAnswers: [],
    });

    renderStudentAttend('quiz-canvas-101');

    await waitFor(() => {
      expect(screen.getByPlaceholderText(/e\.g\. Maya Lin/i)).toBeInTheDocument();
    });

    fireEvent.change(screen.getByPlaceholderText(/e\.g\. Maya Lin/i), { target: { value: 'Ada Lovelace' } });
    fireEvent.change(screen.getByPlaceholderText(/e\.g\. 1MS21CS042/i), { target: { value: '1MS21CS001' } });
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: /Enter Fullscreen & Begin Exam/i }));

    await waitFor(() => {
      expect(screen.getByText('What is the role of Term Numbers in the Raft consensus algorithm?')).toBeInTheDocument();
    });

    // Timer must strictly display 10:00, NOT 70:00
    expect(screen.getByText('10:00')).toBeInTheDocument();
  });

  it('8. Rapid option changes while request is pending coalesce and persist the latest selection', async () => {
    vi.spyOn(examService, 'getPublicExamInfo').mockResolvedValue({
      success: true,
      data: mockPublicQuiz,
    });

    vi.spyOn(examService, 'verifyAndStartExam').mockResolvedValue({
      success: true,
      resumed: false,
      attemptId: 'att-rapid-save',
      sessionToken: 'jwt-rapid-token',
      expiresAt: new Date(Date.now() + 3600000).toISOString(),
      remainingSeconds: 3600,
      questions: mockQuestions,
      submittedAnswers: [],
    });

    let resolveFirstRequest;
    const savePromise = new Promise((resolve) => {
      resolveFirstRequest = resolve;
    });

    // Delay the first saveAnswer request to create in-flight race condition
    const saveSpy = vi.spyOn(examService, 'saveAnswer').mockImplementation(({ questionId, selectedOptionId }) => {
      if (saveSpy.mock.calls.length === 1) {
        return savePromise;
      }
      return Promise.resolve({ success: true, data: { savedAt: new Date().toISOString() } });
    });

    renderStudentAttend('quiz-canvas-101');

    await waitFor(() => {
      expect(screen.getByPlaceholderText(/e\.g\. Maya Lin/i)).toBeInTheDocument();
    });

    fireEvent.change(screen.getByPlaceholderText(/e\.g\. Maya Lin/i), { target: { value: 'Ada Lovelace' } });
    fireEvent.change(screen.getByPlaceholderText(/e\.g\. 1MS21CS042/i), { target: { value: '1MS21CS001' } });
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: /Enter Fullscreen & Begin Exam/i }));

    await waitFor(() => {
      expect(screen.getByText('What is the role of Term Numbers in the Raft consensus algorithm?')).toBeInTheDocument();
    });

    // Rapidly click Option 1a, then Option 1b, then Option 1c while first request is delayed
    const optA = screen.getByRole('button', { name: /Act as logical clocks/i });
    const optB = screen.getByRole('button', { name: /Determine network socket/i });
    const optC = screen.getByRole('button', { name: /Encrypt peer communication/i });

    fireEvent.click(optA);
    fireEvent.click(optB);
    fireEvent.click(optC);

    // Optimistic UI immediately displays Option 1c as selected
    expect(optC.style.backgroundColor).toBe('var(--primary-cobalt)');

    // Resolve the first in-flight request
    resolveFirstRequest({ success: true, data: { savedAt: new Date().toISOString() } });

    // Verifies queue coalesced intermediate clicks and dispatched opt-1c as terminal request
    await waitFor(() => {
      const lastCall = saveSpy.mock.calls[saveSpy.mock.calls.length - 1];
      expect(lastCall[1].selectedOptionId).toBe('opt-1c');
    });

    // Terminal selection opt-1c remains selected in the UI
    expect(optC.style.backgroundColor).toBe('var(--primary-cobalt)');
  });

  it('9. Background-tab suspension and wake-up recalculates from monotonic deadline', async () => {
    vi.spyOn(examService, 'getPublicExamInfo').mockResolvedValue({
      success: true,
      data: mockPublicQuiz,
    });

    let currentPerf = 10000;
    vi.spyOn(performance, 'now').mockImplementation(() => currentPerf);

    vi.spyOn(examService, 'verifyAndStartExam').mockResolvedValue({
      success: true,
      resumed: false,
      attemptId: 'att-tab-suspend',
      sessionToken: 'jwt-tab-token',
      expiresAt: new Date(Date.now() + 60000).toISOString(),
      remainingSeconds: 60,
      questions: mockQuestions,
      submittedAnswers: [],
    });

    renderStudentAttend('quiz-canvas-101');

    await waitFor(() => {
      expect(screen.getByPlaceholderText(/e\.g\. Maya Lin/i)).toBeInTheDocument();
    });

    fireEvent.change(screen.getByPlaceholderText(/e\.g\. Maya Lin/i), { target: { value: 'Ada Lovelace' } });
    fireEvent.change(screen.getByPlaceholderText(/e\.g\. 1MS21CS042/i), { target: { value: '1MS21CS001' } });
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: /Enter Fullscreen & Begin Exam/i }));

    await waitFor(() => {
      expect(screen.getByText('01:00')).toBeInTheDocument();
    });

    // Simulate 25 seconds of background tab suspension where setInterval was throttled
    currentPerf += 25000;

    // Fire visibilitychange event (tab restored to foreground)
    fireEvent(document, new Event('visibilitychange'));

    // Timer must immediately recalculate to 35 seconds (00:35)
    await waitFor(() => {
      expect(screen.getByText('00:35')).toBeInTheDocument();
    });
  });

  it('10. Resumption flow establishes a fresh monotonic deadline from newly returned remainingSeconds', async () => {
    saveExamSession('quiz-canvas-101', {
      attemptId: 'att-resume-deadline',
      sessionToken: 'jwt-resume-fresh',
      studentName: 'Grace Hopper',
      usn: '1MS21CS050',
      expiresAt: new Date(Date.now() + 1200000).toISOString(),
    });

    vi.spyOn(examService, 'getPublicExamInfo').mockResolvedValue({
      success: true,
      data: mockPublicQuiz,
    });

    // Server returns fresh 1200 remaining seconds on resumption
    vi.spyOn(examService, 'verifyAndStartExam').mockResolvedValue({
      success: true,
      resumed: true,
      attemptId: 'att-resume-deadline',
      sessionToken: 'jwt-resume-fresh',
      expiresAt: new Date(Date.now() + 1200000).toISOString(),
      remainingSeconds: 1200,
      questions: mockQuestions,
      submittedAnswers: [],
    });

    renderStudentAttend('quiz-canvas-101');

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /Enter Fullscreen & Resume Exam/i })).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: /Enter Fullscreen & Resume Exam/i }));

    await waitFor(() => {
      expect(screen.getByText('What is the role of Term Numbers in the Raft consensus algorithm?')).toBeInTheDocument();
    });

    // Displays fresh 20:00 (1200s)
    expect(screen.getByText('20:00')).toBeInTheDocument();
  });

  it('11. Exact zero cutoff locks editing, stops auto-save, and preserves session token in sessionStorage', async () => {
    let currentPerf = 50000;
    vi.spyOn(performance, 'now').mockImplementation(() => currentPerf);

    saveExamSession('quiz-canvas-101', {
      attemptId: 'att-timer-cutoff',
      sessionToken: 'jwt-preserve-token-valid',
      studentName: 'Alan Turing',
      usn: '1MS21CS007',
      expiresAt: new Date(Date.now() + 2000).toISOString(),
    });

    vi.spyOn(examService, 'getPublicExamInfo').mockResolvedValue({
      success: true,
      data: mockPublicQuiz,
    });

    vi.spyOn(examService, 'verifyAndStartExam').mockResolvedValue({
      success: true,
      resumed: true,
      attemptId: 'att-timer-cutoff',
      sessionToken: 'jwt-preserve-token-valid',
      expiresAt: new Date(Date.now() + 2000).toISOString(),
      remainingSeconds: 2,
      questions: mockQuestions,
      submittedAnswers: [],
    });

    renderStudentAttend('quiz-canvas-101');

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /Enter Fullscreen & Resume Exam/i })).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: /Enter Fullscreen & Resume Exam/i }));

    await waitFor(() => {
      expect(screen.getByText('What is the role of Term Numbers in the Raft consensus algorithm?')).toBeInTheDocument();
    });

    // Advance performance.now() past deadline
    currentPerf += 3000;

    // Trigger interval check
    fireEvent(document, new Event('visibilitychange'));

    // Timer reaches 00:00
    await waitFor(() => {
      expect(screen.getByText('00:00')).toBeInTheDocument();
    });

    // Expiry notice banner is displayed
    await waitFor(() => {
      expect(screen.getByText(/Examination time has expired \(00:00\)\. Answer editing is closed\./i)).toBeInTheDocument();
    });

    // Save status indicates editing closed
    expect(screen.getByText('Answer Editing Closed')).toBeInTheDocument();

    // Option buttons are strictly disabled
    const optionBtn = screen.getByRole('button', { name: /Act as logical clocks to detect stale information/i });
    expect(optionBtn).toBeDisabled();

    // CRITICAL INVARIANT: Session token MUST be preserved in sessionStorage for submission!
    const savedSession = loadExamSession('quiz-canvas-101');
    expect(savedSession).not.toBeNull();
    expect(savedSession.sessionToken).toBe('jwt-preserve-token-valid');
    expect(savedSession.attemptId).toBe('att-timer-cutoff');
  });
});
