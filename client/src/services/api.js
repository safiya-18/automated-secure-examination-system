import axios from 'axios';

const api = axios.create({
  baseURL: (typeof import.meta !== 'undefined' && import.meta.env?.VITE_API_URL) || '/api',
  withCredentials: true,
  headers: {
    'Content-Type': 'application/json',
  },
});

// Helper to get cookie value by name
function getCookie(name) {
  const value = `; ${document.cookie}`;
  const parts = value.split(`; ${name}=`);
  if (parts.length === 2) return parts.pop().split(';').shift();
  return null;
}

// Attach CSRF token to state-changing requests
api.interceptors.request.use((config) => {
  const csrfToken = getCookie('xsrf-token') || localStorage.getItem('csrfToken');
  if (csrfToken && ['post', 'put', 'delete', 'patch'].includes(config.method?.toLowerCase())) {
    config.headers['x-xsrf-token'] = csrfToken;
  }
  return config;
});

// Clear stale client auth metadata if backend rejects session cookie
api.interceptors.response.use(
  (response) => response,
  (error) => {
    const status = error.response?.status;
    const url = error.config?.url || '';
    if (status === 401 && !url.startsWith('/exams/') && !url.includes('/auth/login')) {
      localStorage.removeItem('ases_user');
      localStorage.removeItem('csrfToken');
    }
    return Promise.reject(error);
  }
);

// =============================================================================
// MOCK DATA STORES FOR OFFLINE DEVELOPMENT / FALLBACK
// =============================================================================
const MOCK_STORAGE_KEY = 'ases_mock_quizzes';
const MOCK_USERS_KEY = 'ases_mock_users';
const MOCK_QUESTIONS_KEY = 'ases_mock_questions';

const DEFAULT_MOCK_USERS = [
  { _id: 'usr-1', name: 'Dr. Alistair Vance', email: 'vance@college.edu', role: 'faculty', accountStatus: 'active', createdAt: '2026-10-15T10:00:00Z' },
  { _id: 'usr-2', name: 'Prof. Elena Rostova', email: 'rostova@college.edu', role: 'faculty', accountStatus: 'active', createdAt: '2026-10-16T11:30:00Z' },
  { _id: 'usr-3', name: 'Maya Lin', email: 'maya.lin@student.college.edu', usn: '1MS21CS042', role: 'student', accountStatus: 'active', createdAt: '2026-10-18T09:15:00Z' },
  { _id: 'usr-4', name: 'Kaelen Thorne', email: 'k.thorne@student.college.edu', usn: '1MS21CS088', role: 'student', accountStatus: 'active', createdAt: '2026-10-18T09:20:00Z' },
  { _id: 'usr-5', name: 'Priya Sharma', email: 'priya.s@student.college.edu', usn: '1MS21CS112', role: 'student', accountStatus: 'active', createdAt: '2026-10-19T14:00:00Z' },
];

const DEFAULT_MOCK_QUIZZES = [
  {
    _id: 'mock-quiz-101',
    title: 'CS301: Advanced Distributed Systems Midterm',
    description: 'Comprehensive evaluation of Paxos, Raft consensus, vector clocks, and Byzantine fault tolerance.',
    status: 'published',
    duration: 60,
    totalMarks: 50,
    questionsPerStudent: 15,
    randomizeQuestions: true,
    randomizeOptions: true,
    allowRetake: false,
    startTime: new Date(Date.now() - 3600000 * 2).toISOString(),
    endTime: new Date(Date.now() + 3600000 * 48).toISOString(),
    questionCount: 20,
    attemptCount: 42,
    createdAt: new Date(Date.now() - 86400000 * 3).toISOString(),
  },
  {
    _id: 'mock-quiz-102',
    title: 'SE204: Software Architecture & Microservices Quiz',
    description: 'Design patterns, Event-driven architecture, Saga pattern, and API Gateway security protocols.',
    status: 'draft',
    duration: 45,
    totalMarks: 30,
    questionsPerStudent: 10,
    randomizeQuestions: true,
    randomizeOptions: true,
    allowRetake: false,
    startTime: new Date(Date.now() + 3600000 * 24).toISOString(),
    endTime: new Date(Date.now() + 3600000 * 72).toISOString(),
    questionCount: 12,
    attemptCount: 0,
    createdAt: new Date(Date.now() - 86400000 * 1).toISOString(),
  },
  {
    _id: 'mock-quiz-103',
    title: 'CY410: Cryptography & Zero-Knowledge Proofs Final',
    description: 'Elliptic curve cryptography, Diffie-Hellman key exchange, SHA-3, and zk-SNARK foundations.',
    status: 'archived',
    duration: 90,
    totalMarks: 100,
    questionsPerStudent: 25,
    randomizeQuestions: true,
    randomizeOptions: true,
    allowRetake: false,
    startTime: new Date(Date.now() - 86400000 * 10).toISOString(),
    endTime: new Date(Date.now() - 86400000 * 9).toISOString(),
    questionCount: 30,
    attemptCount: 88,
    createdAt: new Date(Date.now() - 86400000 * 14).toISOString(),
  },
];

const DEFAULT_MOCK_QUESTIONS = {
  'mock-quiz-101': [
    {
      _id: 'q-101-1',
      quizId: 'mock-quiz-101',
      text: 'In the Raft consensus algorithm, which RPC is used by candidates to gather votes during leader election?',
      type: 'mcq',
      options: [
        { id: 'opt_1', text: 'AppendEntries RPC' },
        { id: 'opt_2', text: 'RequestVote RPC' },
        { id: 'opt_3', text: 'InstallSnapshot RPC' },
        { id: 'opt_4', text: 'HeartbeatSync RPC' },
      ],
      correctOptionId: 'opt_2',
      marks: 2,
    },
    {
      _id: 'q-101-2',
      quizId: 'mock-quiz-101',
      text: 'True or False: Byzantine fault tolerance guarantees consensus even if more than 50% of the network nodes behave maliciously.',
      type: 'true_false',
      options: [
        { id: 'opt_1', text: 'True' },
        { id: 'opt_2', text: 'False' },
      ],
      correctOptionId: 'opt_2',
      marks: 2,
    },
    {
      _id: 'q-101-3',
      quizId: 'mock-quiz-101',
      text: 'Which vector clock property guarantees causal ordering between two distributed events e1 and e2?',
      type: 'mcq',
      options: [
        { id: 'opt_1', text: 'VC(e1) < VC(e2)' },
        { id: 'opt_2', text: 'VC(e1) == VC(e2)' },
        { id: 'opt_3', text: 'VC(e1) > VC(e2)' },
        { id: 'opt_4', text: 'None of the above' },
      ],
      correctOptionId: 'opt_1',
      marks: 2,
    },
  ],
};

function getStoredMockQuizzes() {
  try {
    const raw = localStorage.getItem(MOCK_STORAGE_KEY);
    if (!raw) {
      localStorage.setItem(MOCK_STORAGE_KEY, JSON.stringify(DEFAULT_MOCK_QUIZZES));
      return DEFAULT_MOCK_QUIZZES;
    }
    return JSON.parse(raw);
  } catch {
    return DEFAULT_MOCK_QUIZZES;
  }
}

function saveStoredMockQuizzes(quizzes) {
  try {
    localStorage.setItem(MOCK_STORAGE_KEY, JSON.stringify(quizzes));
  } catch (err) {
    console.error('Failed to save mock quizzes:', err);
  }
}

function getStoredMockUsers() {
  try {
    const raw = localStorage.getItem(MOCK_USERS_KEY);
    if (!raw) {
      localStorage.setItem(MOCK_USERS_KEY, JSON.stringify(DEFAULT_MOCK_USERS));
      return DEFAULT_MOCK_USERS;
    }
    return JSON.parse(raw);
  } catch {
    return DEFAULT_MOCK_USERS;
  }
}

function saveStoredMockUsers(users) {
  try {
    localStorage.setItem(MOCK_USERS_KEY, JSON.stringify(users));
  } catch (err) {
    console.error('Failed to save mock users:', err);
  }
}

function getStoredMockQuestions(quizId) {
  try {
    const raw = localStorage.getItem(MOCK_QUESTIONS_KEY);
    const all = raw ? JSON.parse(raw) : DEFAULT_MOCK_QUESTIONS;
    return all[quizId] || [];
  } catch {
    return DEFAULT_MOCK_QUESTIONS[quizId] || [];
  }
}

function saveStoredMockQuestions(quizId, questions) {
  try {
    const raw = localStorage.getItem(MOCK_QUESTIONS_KEY);
    const all = raw ? JSON.parse(raw) : { ...DEFAULT_MOCK_QUESTIONS };
    all[quizId] = questions;
    localStorage.setItem(MOCK_QUESTIONS_KEY, JSON.stringify(all));
  } catch (err) {
    console.error('Failed to save mock questions:', err);
  }
}

// =============================================================================
// AUTH SERVICE
// =============================================================================
export const authService = {
  async login(email, password) {
    const res = await api.post('/auth/login', { email, password });
    if (res.data.csrfToken) {
      localStorage.setItem('csrfToken', res.data.csrfToken);
    }
    return res.data;
  },

  async logout() {
    try {
      await api.post('/auth/logout');
    } catch (err) {
      console.warn('Logout API error:', err.message);
    } finally {
      localStorage.removeItem('csrfToken');
      localStorage.removeItem('ases_user');
    }
  },

  async getMe() {
    try {
      const res = await api.get('/auth/me');
      return res.data.user;
    } catch {
      localStorage.removeItem('ases_user');
      localStorage.removeItem('csrfToken');
      return null;
    }
  },

  async changePassword(currentPassword, newPassword) {
    const res = await api.post('/auth/change-password', { currentPassword, newPassword });
    return res.data;
  },
};

// =============================================================================
// ADMIN SERVICE (Directly calls /api/admin/...)
// =============================================================================
export const adminService = {
  async getUsers(params = {}) {
    try {
      const res = await api.get('/admin/users', { params });
      return res.data;
    } catch (err) {
      console.warn('Backend /admin/users call failed, using mock user store:', err.message);
      let users = getStoredMockUsers();
      if (params.role) {
        users = users.filter((u) => u.role === params.role);
      }
      if (params.search) {
        const q = params.search.toLowerCase();
        users = users.filter((u) => u.name.toLowerCase().includes(q) || u.email.toLowerCase().includes(q) || (u.usn && u.usn.toLowerCase().includes(q)));
      }
      return {
        success: true,
        count: users.length,
        total: users.length,
        page: 1,
        totalPages: 1,
        users,
      };
    }
  },

  async createFaculty(data) {
    try {
      const res = await api.post('/admin/users/faculty', data);
      return res.data;
    } catch (err) {
      console.warn('Backend /admin/users/faculty failed, saving to mock store:', err.message);
      const users = getStoredMockUsers();
      const newUser = {
        _id: 'usr-fac-' + Date.now(),
        name: data.name,
        email: data.email.toLowerCase(),
        role: 'faculty',
        accountStatus: 'active',
        createdAt: new Date().toISOString(),
      };
      saveStoredMockUsers([newUser, ...users]);
      return { success: true, message: 'Faculty registered successfully (Dev Store)', user: newUser };
    }
  },

  async createStudent(data) {
    try {
      const res = await api.post('/admin/users/student', data);
      return res.data;
    } catch (err) {
      console.warn('Backend /admin/users/student failed, saving to mock store:', err.message);
      const users = getStoredMockUsers();
      const newUser = {
        _id: 'usr-stu-' + Date.now(),
        name: data.name,
        email: data.email.toLowerCase(),
        usn: data.usn.toUpperCase(),
        role: 'student',
        accountStatus: 'active',
        createdAt: new Date().toISOString(),
      };
      saveStoredMockUsers([newUser, ...users]);
      return { success: true, message: 'Student registered successfully (Dev Store)', user: newUser };
    }
  },

  async bulkCreateStudents(csvOrStudents) {
    try {
      const payload = typeof csvOrStudents === 'string' ? { csv: csvOrStudents } : { students: csvOrStudents };
      const res = await api.post('/admin/users/students/bulk', payload);
      return res.data;
    } catch (err) {
      console.warn('Backend /admin/users/students/bulk failed, parsing in mock store:', err.message);
      const users = getStoredMockUsers();
      let newCount = 0;
      if (typeof csvOrStudents === 'string') {
        const lines = csvOrStudents.split('\n').filter((l) => l.trim().length > 0);
        // Header line
        const dataLines = lines[0].toLowerCase().includes('email') ? lines.slice(1) : lines;
        const newUsers = [];
        dataLines.forEach((line, idx) => {
          const parts = line.split(',').map((p) => p.trim());
          if (parts.length >= 4) {
            newUsers.push({
              _id: 'usr-bulk-' + Date.now() + '-' + idx,
              name: parts[0],
              email: parts[1].toLowerCase(),
              usn: parts[2].toUpperCase(),
              role: 'student',
              accountStatus: 'active',
              createdAt: new Date().toISOString(),
            });
            newCount++;
          }
        });
        saveStoredMockUsers([...newUsers, ...users]);
      }
      return {
        success: true,
        message: `Bulk registration completed (${newCount} imported)`,
        insertedCount: newCount,
        formatErrors: [],
        skippedDetails: [],
      };
    }
  },
};

// =============================================================================
// QUIZ & QUESTION SERVICE (Directly calls /api/faculty/quizzes/...)
// =============================================================================
export const quizService = {
  async getQuizzes(params = {}) {
    const res = await api.get('/faculty/quizzes', { params });
    return { ...res.data, data: res.data.data ?? res.data.quizzes ?? [] };
  },

  async getQuiz(id) {
    const res = await api.get(`/faculty/quizzes/${id}`);
    return { ...res.data, data: res.data.data ?? res.data.quiz };
  },

  async createQuiz(data) {
    const res = await api.post('/faculty/quizzes', data);
    return { ...res.data, data: res.data.data ?? res.data.quiz };
  },

  async updateQuiz(id, data) {
    const res = await api.put(`/faculty/quizzes/${id}`, data);
    return { ...res.data, data: res.data.data ?? res.data.quiz };
  },

  async updateQuizStatus(id, status) {
    const res = await api.patch(`/faculty/quizzes/${id}/status`, { status });
    return res.data;
  },

  async deleteQuiz(id) {
    const res = await api.delete(`/faculty/quizzes/${id}`);
    return res.data;
  },

  // Questions APIs
  async getQuestions(quizId) {
    const res = await api.get(`/faculty/quizzes/${quizId}/questions`);
    return res.data;
  },

  async createQuestion(quizId, questionData) {
    const res = await api.post(`/faculty/quizzes/${quizId}/questions`, questionData);
    return res.data;
  },

  async updateQuestion(quizId, questionId, questionData) {
    const res = await api.put(`/faculty/quizzes/${quizId}/questions/${questionId}`, questionData);
    return res.data;
  },

  async deleteQuestion(quizId, questionId) {
    const res = await api.delete(`/faculty/quizzes/${quizId}/questions/${questionId}`);
    return res.data;
  },

  async bulkImportQuestions(quizId, payload) {
    const res = await api.post(`/faculty/quizzes/${quizId}/questions/bulk`, payload);
    return res.data;
  },
};

// =============================================================================
// SUBMISSION & RESULTS TELEMETRY SERVICE (Phase 6 Live Backend Integration)
// =============================================================================
export const resultsService = {
  async getQuizResults(quizId, params = {}) {
    if (!quizId) {
      throw new Error('Quiz ID is required to fetch assessment results.');
    }
    const res = await api.get(`/faculty/quizzes/${quizId}/results`, { params });
    return res.data;
  },

  async getAttemptDetails(quizId, attemptId) {
    if (!quizId || !attemptId) {
      throw new Error('Quiz ID and Attempt ID are required to fetch attempt details.');
    }
    const res = await api.get(`/faculty/quizzes/${quizId}/attempts/${attemptId}`);
    return res.data;
  },

  async releaseQuizResults(quizId) {
    if (!quizId) {
      throw new Error('Quiz ID is required to release results.');
    }
    const res = await api.patch(`/faculty/quizzes/${quizId}/results/release`);
    return res.data;
  },
};

// =============================================================================
// SECURE EXAM SERVICE (Phase 7 - Student Examination Engine Integration)
// =============================================================================

/**
 * Strips authorization headers from Axios error configurations before bubbling.
 * Guarantees session tokens and receipt tokens are never leaked into logs,
 * console traces, or error payloads.
 */
function sanitizeError(err) {
  if (err && err.config && err.config.headers) {
    if (err.config.headers.Authorization) {
      err.config.headers.Authorization = '[REDACTED]';
    }
    if (err.config.headers.authorization) {
      err.config.headers.authorization = '[REDACTED]';
    }
  }
  return err;
}

export const examService = {
  /**
   * 1. GET /api/exams/:quizId/public-info
   * Returns public quiz metadata. No authentication required.
   */
  async getPublicExamInfo(quizId) {
    try {
      const res = await api.get(`/exams/${quizId}/public-info`);
      return res.data;
    } catch (err) {
      throw sanitizeError(err);
    }
  },

  /**
   * 2. POST /api/exams/:quizId/verify-start
   * Inline student identity verification and attempt creation / resumption.
   */
  async verifyAndStartExam(quizId, { usn, studentName }) {
    try {
      const res = await api.post(`/exams/${quizId}/verify-start`, {
        usn,
        studentName,
      });
      return res.data;
    } catch (err) {
      throw sanitizeError(err);
    }
  },

  /**
   * 3. PATCH /api/exams/attempts/:attemptId/answers
   * Real-time answer auto-saving with server-side timer enforcement.
   * Authenticated via ephemeral exam session token.
   */
  async saveAnswer(attemptId, { questionId, selectedOptionId }, sessionToken) {
    if (!sessionToken || typeof sessionToken !== 'string' || !sessionToken.trim()) {
      throw new Error('Exam session token is required to save answers.');
    }
    try {
      const res = await api.patch(
        `/exams/attempts/${attemptId}/answers`,
        { questionId, selectedOptionId: selectedOptionId ?? null },
        { headers: { Authorization: `Bearer ${sessionToken.trim()}` } }
      );
      return res.data;
    } catch (err) {
      throw sanitizeError(err);
    }
  },

  /**
   * 4. POST /api/exams/attempts/:attemptId/telemetry
   * Malpractice focus event tracking with server-side deduplication.
   * Authenticated via ephemeral exam session token.
   */
  async recordTelemetry(attemptId, { eventType, eventDescription }, sessionToken) {
    if (!sessionToken || typeof sessionToken !== 'string' || !sessionToken.trim()) {
      throw new Error('Exam session token is required to record telemetry.');
    }
    try {
      const res = await api.post(
        `/exams/attempts/${attemptId}/telemetry`,
        { eventType, eventDescription },
        { headers: { Authorization: `Bearer ${sessionToken.trim()}` } }
      );
      return res.data;
    } catch (err) {
      throw sanitizeError(err);
    }
  },

  /**
   * 5. POST /api/exams/attempts/:attemptId/submit
   * Examination submission and atomic evaluation.
   * Supports 60-second transmission grace and HTTP 202 finalization polling.
   * Authenticated via ephemeral exam session token.
   */
  async submitExam(attemptId, sessionToken) {
    if (!sessionToken || typeof sessionToken !== 'string' || !sessionToken.trim()) {
      throw new Error('Exam session token is required to submit examination.');
    }
    try {
      const res = await api.post(
        `/exams/attempts/${attemptId}/submit`,
        {},
        { headers: { Authorization: `Bearer ${sessionToken.trim()}` } }
      );
      return res.data;
    } catch (err) {
      throw sanitizeError(err);
    }
  },

  /**
   * 6. GET /api/exams/attempts/:attemptId/receipt
   * Authenticated receipt retrieval via receipt token or active session token.
   * Score is only populated when faculty has officially released results.
   */
  async getReceipt(attemptId, token) {
    if (!token || typeof token !== 'string' || !token.trim()) {
      throw new Error('Receipt or session token is required to retrieve receipt.');
    }
    try {
      const res = await api.get(`/exams/attempts/${attemptId}/receipt`, {
        headers: { Authorization: `Bearer ${token.trim()}` },
      });
      return res.data;
    } catch (err) {
      throw sanitizeError(err);
    }
  },

  /**
   * 7. POST /api/exams/attempts/:attemptId/receipt
   * Zero-token long-term receipt recovery via USN + Name + Email triad.
   */
  async recoverReceipt(attemptId, { usn, studentName, email }) {
    try {
      const res = await api.post(`/exams/attempts/${attemptId}/receipt`, {
        usn,
        studentName,
        email,
      });
      return res.data;
    } catch (err) {
      throw sanitizeError(err);
    }
  },
};

export default api;
