/**
 * Focused Unit Test Suite for AutoSaveQueue & Session Manager (Phase 7 Task 2)
 *
 * Verifies:
 * 1. Session storage isolation: sessionStorage used exclusively; localStorage never touched.
 * 2. Token cleanup and separate receipt credential storage.
 * 3. Sequential request processing (in-flight serialization).
 * 4. Rapid selection coalescing for the same question.
 * 5. Latest-selection preservation when selection changes during in-flight request.
 * 6. Null answer clearing (selectedOptionId: null).
 * 7. Controlled retries with bounded backoff on network/5xx errors (max 3 retries).
 * 8. Immediate cutoff abort on HTTP 403 / expiry (no retries).
 * 9. Explicit stop() aborts timers and discards queue without deleting session tokens.
 */

import assert from 'node:assert';
import {
  saveExamSession,
  loadExamSession,
  updateExamSession,
  clearExamSession,
  saveReceiptToken,
  loadReceiptToken,
  clearReceiptToken,
  isCutoffError,
  isRetryableError,
  AutoSaveQueue,
} from '../src/utils/examQueue.js';

let passed = 0;
let failed = 0;

function it(name, fn) {
  try {
    fn();
    console.log(`  ✅ PASS: ${name}`);
    passed++;
  } catch (err) {
    console.error(`  ❌ FAIL: ${name}`);
    console.error(err);
    failed++;
  }
}

async function itAsync(name, fn) {
  try {
    await fn();
    console.log(`  ✅ PASS: ${name}`);
    passed++;
  } catch (err) {
    console.error(`  ❌ FAIL: ${name}`);
    console.error(err);
    failed++;
  }
}

// In-memory mock sessionStorage
class MockStorage {
  constructor() {
    this.store = new Map();
  }
  getItem(k) {
    return this.store.get(k) ?? null;
  }
  setItem(k, v) {
    this.store.set(k, String(v));
  }
  removeItem(k) {
    this.store.delete(k);
  }
  clear() {
    this.store.clear();
  }
}

const mockSessionStorage = new MockStorage();
const mockLocalStorage = new MockStorage();

globalThis.__mockSessionStorage = mockSessionStorage;

// Set up fake window to verify localStorage is NEVER accessed
globalThis.window = {
  sessionStorage: mockSessionStorage,
  get localStorage() {
    throw new Error('SECURITY VIOLATION: localStorage was accessed!');
  },
};

console.log('\n🧪 Starting AutoSaveQueue & Session Manager (Task 2) Tests...\n');

// ── Suite 1: Session Storage Isolation & Credential Manager ──────────────────
it('saveExamSession stores in sessionStorage only using key ases_exam_${quizId}_session', () => {
  mockSessionStorage.clear();
  const sessionData = {
    attemptId: 'att-101',
    sessionToken: 'jwt_session_token_xyz',
    studentName: 'Maya Lin',
    usn: '1MS21CS042',
    expiresAt: '2026-11-29T16:00:00Z',
  };

  const ok = saveExamSession('quiz-abc', sessionData);
  assert.strictEqual(ok, true);

  // Verify key format
  const raw = mockSessionStorage.getItem('ases_exam_quiz-abc_session');
  assert.ok(raw, 'Session key should exist in sessionStorage');
  const parsed = JSON.parse(raw);
  assert.strictEqual(parsed.attemptId, 'att-101');
  assert.strictEqual(parsed.studentName, 'Maya Lin');
});

it('loadExamSession retrieves stored session correctly', () => {
  const loaded = loadExamSession('quiz-abc');
  assert.strictEqual(loaded.attemptId, 'att-101');
  assert.strictEqual(loaded.sessionToken, 'jwt_session_token_xyz');
});

it('updateExamSession merges updates without overwriting existing fields', () => {
  updateExamSession('quiz-abc', { remainingSeconds: 1200 });
  const updated = loadExamSession('quiz-abc');
  assert.strictEqual(updated.attemptId, 'att-101');
  assert.strictEqual(updated.remainingSeconds, 1200);
});

it('clearExamSession purges active session token from sessionStorage', () => {
  clearExamSession('quiz-abc');
  const loaded = loadExamSession('quiz-abc');
  assert.strictEqual(loaded, null);
});

it('saveReceiptToken stores receipt credentials separately under ases_exam_${quizId}_receipt', () => {
  mockSessionStorage.clear();
  const receiptData = {
    attemptId: 'att-101',
    receiptToken: 'jwt_receipt_token_789',
    receiptFingerprint: 'hmac_sha256_receipt_sig',
    submittedAt: '2026-11-29T15:00:00Z',
  };

  saveReceiptToken('quiz-abc', receiptData);

  // Active session must NOT exist
  assert.strictEqual(mockSessionStorage.getItem('ases_exam_quiz-abc_session'), null);

  // Receipt key must exist
  const rawReceipt = mockSessionStorage.getItem('ases_exam_quiz-abc_receipt');
  assert.ok(rawReceipt, 'Receipt key should exist in sessionStorage');
  const parsed = JSON.parse(rawReceipt);
  assert.strictEqual(parsed.receiptToken, 'jwt_receipt_token_789');

  const loaded = loadReceiptToken('quiz-abc');
  assert.strictEqual(loaded.receiptFingerprint, 'hmac_sha256_receipt_sig');

  clearReceiptToken('quiz-abc');
  assert.strictEqual(loadReceiptToken('quiz-abc'), null);
});

// ── Suite 2: Error Classification ────────────────────────────────────────────
it('isCutoffError correctly detects HTTP 403 and cutoff messages', () => {
  assert.strictEqual(isCutoffError({ response: { status: 403 } }), true);
  assert.strictEqual(isCutoffError(new Error('Examination time has expired. Answer editing is closed.')), true);
  assert.strictEqual(isCutoffError(new Error('Network Error')), false);
  assert.strictEqual(isCutoffError({ response: { status: 500 } }), false);
});

it('isRetryableError classifies retryable vs non-retryable errors correctly', () => {
  // 5xx and network errors are retryable
  assert.strictEqual(isRetryableError({ response: { status: 500 } }), true);
  assert.strictEqual(isRetryableError({ response: { status: 503 } }), true);
  assert.strictEqual(isRetryableError(new Error('Network Error')), true);

  // 400, 401, 403, 404, 409 are non-retryable
  assert.strictEqual(isRetryableError({ response: { status: 400 } }), false);
  assert.strictEqual(isRetryableError({ response: { status: 401 } }), false);
  assert.strictEqual(isRetryableError({ response: { status: 403 } }), false);
  assert.strictEqual(isRetryableError({ response: { status: 409 } }), false);
  assert.strictEqual(isRetryableError(new Error('Exam session token is required to save answers.')), false);
});

// ── Suite 3: Sequential Processing & In-Flight Serialization ─────────────────
await itAsync('AutoSaveQueue executes requests strictly sequentially', async () => {
  const executedCalls = [];
  let concurrentCount = 0;
  let maxConcurrent = 0;

  const mockSave = async (attemptId, payload) => {
    concurrentCount++;
    maxConcurrent = Math.max(maxConcurrent, concurrentCount);
    executedCalls.push(`start-${payload.questionId}`);
    // Simulate async network latency
    await new Promise((r) => setTimeout(r, 20));
    executedCalls.push(`end-${payload.questionId}`);
    concurrentCount--;
    return { data: { success: true, savedAt: new Date().toISOString() } };
  };

  const queue = new AutoSaveQueue({
    attemptId: 'att-1',
    sessionToken: 'test-token',
    saveAnswerFn: mockSave,
  });

  // Enqueue mutations for 3 different questions rapidly
  queue.enqueue('q-1', 'opt-a');
  queue.enqueue('q-2', 'opt-b');
  queue.enqueue('q-3', 'opt-c');

  // Wait for queue to process
  while (!queue.isIdle()) {
    await new Promise((r) => setTimeout(r, 10));
  }

  // Max concurrent requests must be strictly 1
  assert.strictEqual(maxConcurrent, 1, 'AutoSaveQueue must never execute concurrent requests');
  assert.deepStrictEqual(executedCalls, [
    'start-q-1',
    'end-q-1',
    'start-q-2',
    'end-q-2',
    'start-q-3',
    'end-q-3',
  ]);
});

// ── Suite 4: Rapid Selection Coalescing ───────────────────────────────────────
await itAsync('AutoSaveQueue coalesces rapid pending selections for the same question', async () => {
  const savedPayloads = [];

  const mockSave = async (attemptId, payload) => {
    await new Promise((r) => setTimeout(r, 30));
    savedPayloads.push({ ...payload });
    return { data: { success: true } };
  };

  const queue = new AutoSaveQueue({
    attemptId: 'att-1',
    sessionToken: 'test-token',
    saveAnswerFn: mockSave,
  });

  // First selection starts in-flight request for q-1
  queue.enqueue('q-1', 'opt-1');

  // While q-1 (opt-1) is in-flight, student changes answer for q-2 multiple times in pending state
  queue.enqueue('q-2', 'opt-a');
  queue.enqueue('q-2', 'opt-b');
  queue.enqueue('q-2', 'opt-c'); // latest

  while (!queue.isIdle()) {
    await new Promise((r) => setTimeout(r, 10));
  }

  // q-1 should be saved with opt-1; q-2 should be saved ONCE with opt-c (opt-a and opt-b coalesced)
  assert.strictEqual(savedPayloads.length, 2);
  assert.strictEqual(savedPayloads[0].questionId, 'q-1');
  assert.strictEqual(savedPayloads[0].selectedOptionId, 'opt-1');
  assert.strictEqual(savedPayloads[1].questionId, 'q-2');
  assert.strictEqual(savedPayloads[1].selectedOptionId, 'opt-c');
});

// ── Suite 5: Latest-Selection Preservation During In-Flight Mutation ──────────
await itAsync('AutoSaveQueue preserves latest selection if student changes choice while request is in flight', async () => {
  const savedCalls = [];

  const mockSave = async (attemptId, payload) => {
    savedCalls.push(payload.selectedOptionId);
    await new Promise((r) => setTimeout(r, 30));
    return { data: { success: true } };
  };

  const queue = new AutoSaveQueue({
    attemptId: 'att-1',
    sessionToken: 'test-token',
    saveAnswerFn: mockSave,
  });

  // Start saving opt-A for q-1
  queue.enqueue('q-1', 'opt-A');

  // While opt-A is in flight, student changes to opt-B, then opt-C
  await new Promise((r) => setTimeout(r, 5));
  queue.enqueue('q-1', 'opt-B');
  queue.enqueue('q-1', 'opt-C');

  while (!queue.isIdle()) {
    await new Promise((r) => setTimeout(r, 10));
  }

  // First request saved opt-A, and the follow-up request saved opt-C (opt-B coalesced)
  assert.deepStrictEqual(savedCalls, ['opt-A', 'opt-C']);
});

// ── Suite 6: Clearing Answers with selectedOptionId: null ────────────────────
await itAsync('AutoSaveQueue correctly saves selectedOptionId: null to clear an answer', async () => {
  let savedOption = 'not-called';

  const mockSave = async (attemptId, payload) => {
    savedOption = payload.selectedOptionId;
    return { data: { success: true } };
  };

  const queue = new AutoSaveQueue({
    attemptId: 'att-1',
    sessionToken: 'test-token',
    saveAnswerFn: mockSave,
  });

  queue.enqueue('q-1', null);

  while (!queue.isIdle()) {
    await new Promise((r) => setTimeout(r, 10));
  }

  assert.strictEqual(savedOption, null);
});

// ── Suite 7: Controlled Retry with Backoff (Max 3 Retries) ────────────────────
await itAsync('AutoSaveQueue retries network failure up to 3 times with backoff, then marks error', async () => {
  let attemptCount = 0;
  const statusHistory = [];

  const mockSave = async () => {
    attemptCount++;
    throw new Error('Network Error');
  };

  const queue = new AutoSaveQueue({
    attemptId: 'att-1',
    sessionToken: 'test-token',
    maxRetries: 3,
    baseRetryDelayMs: 10, // Fast backoff for tests
    saveAnswerFn: mockSave,
    onStatusChange: (s) => statusHistory.push(s.status),
  });

  queue.enqueue('q-1', 'opt-1');

  while (!queue.isIdle()) {
    await new Promise((r) => setTimeout(r, 10));
  }

  // 1 initial attempt + 3 retries = 4 total attempts
  assert.strictEqual(attemptCount, 4);

  // Status transitions: saving -> retrying -> retrying -> retrying -> error
  assert.ok(statusHistory.includes('saving'));
  assert.ok(statusHistory.includes('retrying'));
  assert.strictEqual(statusHistory[statusHistory.length - 1], 'error');
});

// ── Suite 8: Immediate Cutoff Abort (HTTP 403) ────────────────────────────────
await itAsync('AutoSaveQueue aborts immediately upon receiving HTTP 403 without retrying', async () => {
  let callCount = 0;
  let cutoffNotified = false;

  const mockSave = async () => {
    callCount++;
    const err = new Error('Examination time has expired. Answer editing is closed.');
    err.response = { status: 403 };
    throw err;
  };

  const queue = new AutoSaveQueue({
    attemptId: 'att-1',
    sessionToken: 'test-token',
    maxRetries: 3,
    baseRetryDelayMs: 10,
    saveAnswerFn: mockSave,
    onStatusChange: (s) => {
      if (s.status === 'cutoff') cutoffNotified = true;
    },
  });

  queue.enqueue('q-1', 'opt-1');
  queue.enqueue('q-2', 'opt-2'); // queued behind q-1

  while (!queue.isIdle() && !queue.isStopped) {
    await new Promise((r) => setTimeout(r, 10));
  }

  // Exactly 1 call was made (no retries!)
  assert.strictEqual(callCount, 1);
  assert.strictEqual(queue.isStopped, true);
  assert.strictEqual(cutoffNotified, true);
  // Pending q-2 must be discarded
  assert.strictEqual(queue.pendingQueue.length, 0);
});

// ── Suite 9: Explicit stop() Aborts Queue & Preserves Session Tokens ──────────
await itAsync('stop() discards pending queue and timers, but does NOT delete session tokens from storage', async () => {
  mockSessionStorage.clear();
  saveExamSession('quiz-xyz', { attemptId: 'att-xyz', sessionToken: 'keep_me_for_grace_period' });

  let callCount = 0;
  const mockSave = async () => {
    callCount++;
    await new Promise((r) => setTimeout(r, 50));
    return { data: { success: true } };
  };

  const queue = new AutoSaveQueue({
    attemptId: 'att-xyz',
    sessionToken: 'keep_me_for_grace_period',
    saveAnswerFn: mockSave,
  });

  queue.enqueue('q-1', 'opt-1');
  queue.enqueue('q-2', 'opt-2');
  queue.enqueue('q-3', 'opt-3');

  // Authoritative exam cutoff occurs: stop queue
  queue.stop('timer_cutoff');

  assert.strictEqual(queue.isStopped, true);
  assert.strictEqual(queue.pendingQueue.length, 0);

  // CRITICAL INVARIANT: The session token must STILL exist in sessionStorage for final submit grace period!
  const session = loadExamSession('quiz-xyz');
  assert.ok(session, 'Session must not be deleted on queue stop');
  assert.strictEqual(session.sessionToken, 'keep_me_for_grace_period');
});

console.log(`\n📊 AutoSaveQueue Test Results: ${passed} passed, ${failed} failed.\n`);
if (failed > 0) {
  process.exit(1);
}
