/**
 * React Component Integration Tests for StudentAttend (Phase 7 Task 3 Fix 2)
 *
 * Genuinely renders the actual StudentAttend React component into JSDOM to test:
 * 1. Public exam metadata display (title, duration, marks, badges).
 * 2. Student input interactions (name, USN uppercase auto-formatting, honor code checkbox).
 * 3. Join button enablement state and submit interaction.
 * 4. Generic anti-enumeration error message on HTTP 401.
 * 5. Valid session creation and transition to exam view.
 * 6. Resumption of existing session (Active attempt badge, prefilled credentials, restored state).
 * 7. Expired session cleanup on mount (purging stale sessionStorage past grace period).
 * 8. HTTP 403 stale-session cleanup and suppression prevention.
 * 9. Concluded assessment display ("EXAMINATION CONCLUDED" banner).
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

// Helper to render StudentAttend with simulated router context
function renderStudentAttend(quizId = 'quiz-test-101') {
  return render(
    <MemoryRouter initialEntries={[`/attend/${quizId}`]}>
      <Routes>
        <Route path="/attend/:quizId" element={<StudentAttend />} />
        <Route path="/login" element={<div>Login Portal</div>} />
      </Routes>
    </MemoryRouter>
  );
}

const mockPublicQuiz = {
  _id: 'quiz-test-101',
  title: 'Distributed Systems Comprehensive',
  description: 'Proctored semester end assessment covering consensus, replication, and fault tolerance.',
  duration: 60,
  totalMarks: 50,
  questionsPerStudent: 10,
  questionCount: 10,
  isOpen: true,
  isUpcoming: false,
  isClosed: false,
  startTime: '2026-11-29T10:00:00Z',
  endTime: '2026-11-29T18:00:00Z',
};

describe('StudentAttend React Component Integration', () => {
  beforeEach(() => {
    // Clear storage before each test
    sessionStorage.clear();
    localStorage.clear();
    vi.restoreAllMocks();

    // Mock document.documentElement.requestFullscreen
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

  it('1. Renders public exam metadata correctly from API response', async () => {
    vi.spyOn(examService, 'getPublicExamInfo').mockResolvedValue({
      success: true,
      data: mockPublicQuiz,
    });

    renderStudentAttend('quiz-test-101');

    // Initially displays loading state
    expect(screen.getByText(/Loading Assessment/i)).toBeInTheDocument();

    // Once metadata resolves, displays title and stats
    await waitFor(() => {
      expect(screen.getByText('Distributed Systems Comprehensive')).toBeInTheDocument();
    });

    expect(screen.getByText(/Duration: 60 mins/i)).toBeInTheDocument();
    expect(screen.getByText(/Total Marks: 50/i)).toBeInTheDocument();
    expect(screen.getByText(/ISOLATED EXAM SESSION/i)).toBeInTheDocument();
  });

  it('2. Inputs handle student typing and automatically uppercase the USN', async () => {
    vi.spyOn(examService, 'getPublicExamInfo').mockResolvedValue({
      success: true,
      data: mockPublicQuiz,
    });

    renderStudentAttend('quiz-test-101');

    await waitFor(() => {
      expect(screen.getByPlaceholderText(/e\.g\. Maya Lin/i)).toBeInTheDocument();
    });

    const nameInput = screen.getByPlaceholderText(/e\.g\. Maya Lin/i);
    const usnInput = screen.getByPlaceholderText(/e\.g\. 1MS21CS042/i);

    fireEvent.change(nameInput, { target: { value: 'Grace Hopper' } });
    fireEvent.change(usnInput, { target: { value: '1ms21cs099' } });

    expect(nameInput.value).toBe('Grace Hopper');
    // USN must be uppercase
    expect(usnInput.value).toBe('1MS21CS099');
  });

  it('3. Join button is disabled until all required fields and agreement are completed', async () => {
    vi.spyOn(examService, 'getPublicExamInfo').mockResolvedValue({
      success: true,
      data: mockPublicQuiz,
    });

    renderStudentAttend('quiz-test-101');

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /Enter Fullscreen & Begin Exam/i })).toBeInTheDocument();
    });

    const submitBtn = screen.getByRole('button', { name: /Enter Fullscreen & Begin Exam/i });
    expect(submitBtn).toBeDisabled();

    const nameInput = screen.getByPlaceholderText(/e\.g\. Maya Lin/i);
    const usnInput = screen.getByPlaceholderText(/e\.g\. 1MS21CS042/i);
    const checkbox = screen.getByRole('checkbox');

    // Fill name only -> still disabled
    fireEvent.change(nameInput, { target: { value: 'Grace Hopper' } });
    expect(submitBtn).toBeDisabled();

    // Fill USN -> still disabled without checkbox
    fireEvent.change(usnInput, { target: { value: '1MS21CS099' } });
    expect(submitBtn).toBeDisabled();

    // Check agreement -> enabled
    fireEvent.click(checkbox);
    expect(submitBtn).not.toBeDisabled();
  });

  it('4. Displays generic error message on HTTP 401 unauthorized identity', async () => {
    vi.spyOn(examService, 'getPublicExamInfo').mockResolvedValue({
      success: true,
      data: mockPublicQuiz,
    });

    const unauthError = new Error('Unauthorized');
    unauthError.response = {
      status: 401,
      data: { message: 'Candidate not registered in institution roster' },
    };
    vi.spyOn(examService, 'verifyAndStartExam').mockRejectedValue(unauthError);

    renderStudentAttend('quiz-test-101');

    await waitFor(() => {
      expect(screen.getByPlaceholderText(/e\.g\. Maya Lin/i)).toBeInTheDocument();
    });

    fireEvent.change(screen.getByPlaceholderText(/e\.g\. Maya Lin/i), { target: { value: 'Unknown Student' } });
    fireEvent.change(screen.getByPlaceholderText(/e\.g\. 1MS21CS042/i), { target: { value: '1MS21CS999' } });
    fireEvent.click(screen.getByRole('checkbox'));

    const submitBtn = screen.getByRole('button', { name: /Enter Fullscreen & Begin Exam/i });
    fireEvent.click(submitBtn);

    // Generic anti-enumeration error must be shown
    await waitFor(() => {
      expect(screen.getByText('Invalid USN or student name. Please verify against college records.')).toBeInTheDocument();
    });
  });

  it('5. Successfully starts exam, requests fullscreen, saves session, and transitions to exam view', async () => {
    vi.spyOn(examService, 'getPublicExamInfo').mockResolvedValue({
      success: true,
      data: mockPublicQuiz,
    });

    vi.spyOn(examService, 'verifyAndStartExam').mockResolvedValue({
      success: true,
      resumed: false,
      attemptId: 'att-react-1',
      sessionToken: 'jwt-react-token-xyz',
      expiresAt: new Date(Date.now() + 3600000).toISOString(),
      remainingSeconds: 3600,
      questions: [
        {
          _id: 'q-react-1',
          questionText: 'What is quorum in distributed consensus?',
          marks: 4,
          options: [
            { optionId: 'o1', text: 'Majority subset of nodes' },
            { optionId: 'o2', text: 'Single master node' },
          ],
        },
      ],
      submittedAnswers: [],
    });

    renderStudentAttend('quiz-test-101');

    await waitFor(() => {
      expect(screen.getByPlaceholderText(/e\.g\. Maya Lin/i)).toBeInTheDocument();
    });

    fireEvent.change(screen.getByPlaceholderText(/e\.g\. Maya Lin/i), { target: { value: 'Grace Hopper' } });
    fireEvent.change(screen.getByPlaceholderText(/e\.g\. 1MS21CS042/i), { target: { value: '1MS21CS099' } });
    fireEvent.click(screen.getByRole('checkbox'));

    const submitBtn = screen.getByRole('button', { name: /Enter Fullscreen & Begin Exam/i });
    fireEvent.click(submitBtn);

    // Transitions to exam step
    await waitFor(() => {
      expect(screen.getByText('What is quorum in distributed consensus?')).toBeInTheDocument();
    });

    expect(screen.getByText('Majority subset of nodes')).toBeInTheDocument();

    // Verify session stored in sessionStorage
    const stored = loadExamSession('quiz-test-101');
    expect(stored).not.toBeNull();
    expect(stored.attemptId).toBe('att-react-1');
    expect(stored.sessionToken).toBe('jwt-react-token-xyz');
    expect(stored.studentName).toBe('Grace Hopper');

    // Verify fullscreen requested
    expect(document.documentElement.requestFullscreen).toHaveBeenCalled();
  });

  it('6. Resumption flow detects active session, pre-fills student info, and restores previous answers', async () => {
    // Pre-populate sessionStorage with a valid active session (expires in 30 mins)
    saveExamSession('quiz-test-101', {
      attemptId: 'att-resume-1',
      sessionToken: 'jwt-resume-token',
      studentName: 'Alan Turing',
      usn: '1MS21CS007',
      expiresAt: new Date(Date.now() + 1800000).toISOString(),
    });

    vi.spyOn(examService, 'getPublicExamInfo').mockResolvedValue({
      success: true,
      data: mockPublicQuiz,
    });

    vi.spyOn(examService, 'verifyAndStartExam').mockResolvedValue({
      success: true,
      resumed: true,
      attemptId: 'att-resume-1',
      sessionToken: 'jwt-resume-token',
      expiresAt: new Date(Date.now() + 1800000).toISOString(),
      remainingSeconds: 1800,
      questions: [
        {
          _id: 'q-resumed-1',
          questionText: 'Which algorithm solves consensus with crash failures?',
          marks: 4,
          options: [
            { optionId: 'opt-paxos', text: 'Paxos / Raft' },
            { optionId: 'opt-dijkstra', text: 'Dijkstra Shortest Path' },
          ],
        },
      ],
      submittedAnswers: [
        { questionId: 'q-resumed-1', selectedOptionId: 'opt-paxos' },
      ],
    });

    renderStudentAttend('quiz-test-101');

    // Displays Active Attempt Detected banner
    await waitFor(() => {
      expect(screen.getByText(/ACTIVE SESSION FOUND/i)).toBeInTheDocument();
      expect(screen.getByText(/Active Attempt Detected/i)).toBeInTheDocument();
    });

    // Inputs are prefilled
    const nameInput = screen.getByPlaceholderText(/e\.g\. Maya Lin/i);
    const usnInput = screen.getByPlaceholderText(/e\.g\. 1MS21CS042/i);
    expect(nameInput.value).toBe('Alan Turing');
    expect(usnInput.value).toBe('1MS21CS007');

    // Button states resume
    const resumeBtn = screen.getByRole('button', { name: /Enter Fullscreen & Resume Exam/i });
    expect(resumeBtn).toBeDisabled(); // agreement still required

    fireEvent.click(screen.getByRole('checkbox'));
    expect(resumeBtn).not.toBeDisabled();
    fireEvent.click(resumeBtn);

    // Transitions to exam step with restored answer
    await waitFor(() => {
      expect(screen.getByText('Which algorithm solves consensus with crash failures?')).toBeInTheDocument();
    });

    // Check that option button containing "Paxos / Raft" is rendered in active cobalt state
    const paxosBtn = screen.getByRole('button', { name: /Paxos \/ Raft/i });
    expect(paxosBtn).toBeInTheDocument();
    expect(paxosBtn.style.backgroundColor).toBe('var(--primary-cobalt)');
    expect(paxosBtn.style.color).toBe('rgb(255, 255, 255)');
  });

  it('7. Cleans up expired session on mount and resets resumable state', async () => {
    // Session expired 5 minutes ago (well beyond 60s transmission grace period)
    saveExamSession('quiz-test-101', {
      attemptId: 'att-stale-expired',
      sessionToken: 'jwt-stale',
      studentName: 'Stale Student',
      usn: '1MS21CS888',
      expiresAt: new Date(Date.now() - 300000).toISOString(),
    });

    vi.spyOn(examService, 'getPublicExamInfo').mockResolvedValue({
      success: true,
      data: mockPublicQuiz,
    });

    renderStudentAttend('quiz-test-101');

    await waitFor(() => {
      expect(screen.getByText('Distributed Systems Comprehensive')).toBeInTheDocument();
    });

    // Active session banner must NOT be displayed
    expect(screen.queryByText(/ACTIVE SESSION FOUND/i)).toBeNull();
    expect(screen.queryByText(/Active Attempt Detected/i)).toBeNull();

    // Storage must have been purged
    expect(loadExamSession('quiz-test-101')).toBeNull();
  });

  it('8. HTTP 403 on verify-start purges stale session from storage and resets state', async () => {
    // Session exists but server rejects with 403 (attempt was closed/evaluated)
    saveExamSession('quiz-test-101', {
      attemptId: 'att-already-closed',
      sessionToken: 'jwt-closed',
      studentName: 'Late Student',
      usn: '1MS21CS777',
      expiresAt: new Date(Date.now() + 60000).toISOString(),
    });

    vi.spyOn(examService, 'getPublicExamInfo').mockResolvedValue({
      success: true,
      data: mockPublicQuiz,
    });

    const forbiddenError = new Error('Forbidden');
    forbiddenError.response = {
      status: 403,
      data: { message: 'Examination time has expired. This attempt has been evaluated and closed.' },
    };
    vi.spyOn(examService, 'verifyAndStartExam').mockRejectedValue(forbiddenError);

    renderStudentAttend('quiz-test-101');

    await waitFor(() => {
      expect(screen.getByText(/ACTIVE SESSION FOUND/i)).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('checkbox'));
    const resumeBtn = screen.getByRole('button', { name: /Enter Fullscreen & Resume Exam/i });
    fireEvent.click(resumeBtn);

    // Displays error
    await waitFor(() => {
      expect(screen.getByText('Examination time has expired. This attempt has been evaluated and closed.')).toBeInTheDocument();
    });

    // Stale session must be purged from storage
    expect(loadExamSession('quiz-test-101')).toBeNull();
  });

  it('9. Concluded assessment displays EXAMINATION CONCLUDED banner when quiz is closed', async () => {
    const closedQuiz = {
      ...mockPublicQuiz,
      isClosed: true,
      isOpen: false,
      endTime: '2026-11-28T18:00:00Z',
    };

    vi.spyOn(examService, 'getPublicExamInfo').mockResolvedValue({
      success: true,
      data: closedQuiz,
    });

    renderStudentAttend('quiz-test-101');

    await waitFor(() => {
      expect(screen.getByText(/EXAMINATION CONCLUDED/i)).toBeInTheDocument();
    });

    expect(screen.getByText(/Examination Closed:/i)).toBeInTheDocument();
  });
});
