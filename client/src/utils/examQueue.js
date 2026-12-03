/**
 * Reliable Auto-Save Queue & Session Manager Utilities (Phase 7 Task 2)
 *
 * Guarantees:
 * 1. Session Storage Isolation: Exam tokens and attempts are stored in sessionStorage only.
 *    localStorage is NEVER accessed or used for examination tokens.
 * 2. Credential Segregation: Active session tokens (ases_exam_${quizId}_session) and
 *    receipt tokens (ases_exam_${quizId}_receipt) are strictly segregated.
 * 3. Grace-Window Lifecycle Preservation: At timer expiry or proctor termination, the auto-save
 *    queue is stopped and mutations discarded, but the session token is preserved in sessionStorage
 *    until backend finalization is confirmed.
 * 4. Sequential Auto-Save Queue: Mutations run one-by-one to avoid socket races.
 * 5. Latest-Selection Preservation: Rapid option changes on the same question are coalesced
 *    so the newest choice is always the terminal persisted state.
 * 6. Controlled Retries: Retries network glitches up to 3 times with bounded backoff.
 *    Non-retryable errors (400, 401, 403 cutoff, 409) fail immediately without retry.
 * 7. Instant Cutoff Abort: Stops retries and discards queued mutations immediately upon
 *    timer cutoff or HTTP 403 response.
 */

import { examService } from '../services/api.js';

// =============================================================================
// 1. SESSION & RECEIPT CREDENTIAL MANAGER
// =============================================================================

const SESSION_PREFIX = 'ases_exam_';
const SESSION_SUFFIX = '_session';
const RECEIPT_SUFFIX = '_receipt';

/**
 * Safely resolves the active sessionStorage implementation.
 * Supports window.sessionStorage in browsers and global mock in tests.
 * Guarantees localStorage is never touched for examination credentials.
 */
function getStorage() {
  if (typeof window !== 'undefined' && window.sessionStorage) {
    return window.sessionStorage;
  }
  if (typeof globalThis !== 'undefined' && globalThis.__mockSessionStorage) {
    return globalThis.__mockSessionStorage;
  }
  if (typeof globalThis !== 'undefined' && globalThis.sessionStorage) {
    return globalThis.sessionStorage;
  }
  return null;
}

/**
 * Checks if an exam session is expired.
 * A session is considered expired if expiresAt is set, valid, and older than the grace period.
 * Invalid or missing credentials are also classified as expired.
 * @param {object} sessionData - { expiresAt, sessionToken, attemptId, ... }
 * @param {number} graceSeconds - Default 60 seconds transmission grace
 * @returns {boolean}
 */
export function isSessionExpired(sessionData, graceSeconds = 60) {
  if (!sessionData) return true;
  if (!sessionData.sessionToken || !sessionData.attemptId) return true;
  if (!sessionData.expiresAt) return false;
  const expiryMs = new Date(sessionData.expiresAt).getTime();
  if (isNaN(expiryMs)) return true;
  return Date.now() > expiryMs + (graceSeconds * 1000);
}

/**
 * Stores active exam session credentials in sessionStorage.
 * @param {string} quizId
 * @param {object} sessionData - { attemptId, sessionToken, studentName, usn, expiresAt }
 */
export function saveExamSession(quizId, sessionData) {
  if (!quizId || !sessionData) return false;
  const storage = getStorage();
  if (!storage) return false;

  try {
    const key = `${SESSION_PREFIX}${quizId}${SESSION_SUFFIX}`;
    storage.setItem(key, JSON.stringify(sessionData));
    return true;
  } catch {
    return false;
  }
}

/**
 * Retrieves active exam session credentials from sessionStorage.
 * @param {string} quizId
 * @returns {object|null}
 */
export function loadExamSession(quizId) {
  if (!quizId) return null;
  const storage = getStorage();
  if (!storage) return null;

  try {
    const key = `${SESSION_PREFIX}${quizId}${SESSION_SUFFIX}`;
    const raw = storage.getItem(key);
    if (!raw) return null;
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

/**
 * Updates partial fields in the active exam session in sessionStorage.
 * @param {string} quizId
 * @param {object} updates
 */
export function updateExamSession(quizId, updates) {
  const current = loadExamSession(quizId);
  if (!current) return false;
  return saveExamSession(quizId, { ...current, ...updates });
}

/**
 * Purges the active exam session from sessionStorage.
 * Invoked ONLY after backend finalization is confirmed or when explicitly reset.
 * @param {string} quizId
 */
export function clearExamSession(quizId) {
  if (!quizId) return false;
  const storage = getStorage();
  if (!storage) return false;

  try {
    const key = `${SESSION_PREFIX}${quizId}${SESSION_SUFFIX}`;
    storage.removeItem(key);
    return true;
  } catch {
    return false;
  }
}

/**
 * Stores finalized receipt credentials in segregated sessionStorage location.
 * @param {string} quizId
 * @param {object} receiptData - { attemptId, receiptToken, receiptFingerprint, submittedAt }
 */
export function saveReceiptToken(quizId, receiptData) {
  if (!quizId || !receiptData) return false;
  const storage = getStorage();
  if (!storage) return false;

  try {
    const key = `${SESSION_PREFIX}${quizId}${RECEIPT_SUFFIX}`;
    storage.setItem(key, JSON.stringify(receiptData));
    return true;
  } catch {
    return false;
  }
}

/**
 * Retrieves finalized receipt credentials from segregated sessionStorage location.
 * @param {string} quizId
 * @returns {object|null}
 */
export function loadReceiptToken(quizId) {
  if (!quizId) return null;
  const storage = getStorage();
  if (!storage) return null;

  try {
    const key = `${SESSION_PREFIX}${quizId}${RECEIPT_SUFFIX}`;
    const raw = storage.getItem(key);
    if (!raw) return null;
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

/**
 * Purges the receipt credentials from sessionStorage.
 * @param {string} quizId
 */
export function clearReceiptToken(quizId) {
  if (!quizId) return false;
  const storage = getStorage();
  if (!storage) return false;

  try {
    const key = `${SESSION_PREFIX}${quizId}${RECEIPT_SUFFIX}`;
    storage.removeItem(key);
    return true;
  } catch {
    return false;
  }
}

// =============================================================================
// 2. ERROR CLASSIFICATION HELPERS
// =============================================================================

export function isCutoffError(err) {
  if (!err) return false;
  if (err.response && err.response.status === 403) return true;
  const msg = (err.message || '').toLowerCase();
  return msg.includes('expired') || msg.includes('editing is closed');
}

export function isRetryableError(err) {
  if (!err) return false;
  if (isCutoffError(err)) return false;

  if (err.message && err.message.includes('token is required')) {
    return false;
  }

  if (err.response) {
    const status = err.response.status;
    // 400 (validation), 401 (auth failure), 403 (cutoff), 404 (not found), 409 (conflict)
    if ([400, 401, 403, 404, 409].includes(status)) {
      return false;
    }
    // 5xx server errors are retryable
    if (status >= 500) {
      return true;
    }
  }

  // Network offline, timeouts, connection aborts are retryable
  return true;
}

// =============================================================================
// 3. SEQUENTIAL AUTO-SAVE QUEUE
// =============================================================================

export class AutoSaveQueue {
  /**
   * @param {object} options
   * @param {string} options.attemptId - Active examination attempt ID
   * @param {Function|string} options.sessionToken - Token string or getter function
   * @param {Function} [options.onStatusChange] - Status observer: ({ status, questionId, selectedOptionId, error, retriesLeft }) => void
   * @param {Function} [options.onError] - Error handler: (err, item) => void
   * @param {number} [options.maxRetries=3] - Maximum retry attempts per mutation
   * @param {number} [options.baseRetryDelayMs=300] - Base exponential backoff delay in ms
   * @param {Function} [options.saveAnswerFn] - Override saveAnswer function (for testing)
   */
  constructor(options = {}) {
    this.attemptId = options.attemptId || '';
    this.tokenSource = options.sessionToken || '';
    this.onStatusChange = options.onStatusChange || (() => {});
    this.onError = options.onError || (() => {});
    this.maxRetries = typeof options.maxRetries === 'number' ? options.maxRetries : 3;
    this.baseRetryDelayMs = options.baseRetryDelayMs || 300;
    this.saveAnswerFn = options.saveAnswerFn || examService.saveAnswer;

    // Queue state
    this.pendingQueue = [];
    this.inFlightItem = null;
    this.isProcessing = false;
    this.isStopped = false;
    this.activeRetryTimer = null;

    // Monotonic sequence counters to guarantee latest-selection preservation
    this.seqCounter = 0;
    this.latestSeq = new Map();
    this.latestOptions = new Map();
  }

  /**
   * Resolves the current session token from the token source.
   */
  getToken() {
    if (typeof this.tokenSource === 'function') {
      return this.tokenSource();
    }
    return this.tokenSource;
  }

  /**
   * Updates the attempt ID or token source dynamically (e.g. on resumption).
   */
  updateConfig({ attemptId, sessionToken }) {
    if (attemptId) this.attemptId = attemptId;
    if (sessionToken) this.tokenSource = sessionToken;
  }

  /**
   * Enqueues an answer mutation for sequential persistence.
   * If rapid selections occur on the same question, intermediate pending mutations
   * are coalesced to guarantee that only the latest selection is persisted.
   *
   * @param {string} questionId
   * @param {string|null} selectedOptionId
   */
  enqueue(questionId, selectedOptionId) {
    if (this.isStopped || !questionId) {
      return false;
    }

    const seq = ++this.seqCounter;
    this.latestSeq.set(questionId, seq);
    this.latestOptions.set(questionId, selectedOptionId);

    // Check if question is already waiting in pendingQueue (not currently in-flight)
    const existingIndex = this.pendingQueue.findIndex((item) => item.questionId === questionId);

    if (existingIndex !== -1) {
      // Coalesce: update the existing pending item to the latest choice
      this.pendingQueue[existingIndex].selectedOptionId = selectedOptionId;
      this.pendingQueue[existingIndex].seq = seq;
      this.pendingQueue[existingIndex].retries = 0; // Reset retries for updated choice
    } else {
      // New question mutation: push to queue
      this.pendingQueue.push({
        questionId,
        selectedOptionId,
        seq,
        retries: 0,
      });
    }

    this.processQueue();
    return true;
  }

  /**
   * Internal queue processor ensuring strict sequential execution.
   */
  async processQueue() {
    if (this.isProcessing || this.isStopped || this.pendingQueue.length === 0) {
      return;
    }

    this.isProcessing = true;
    const item = this.pendingQueue.shift();
    this.inFlightItem = item;

    // Check if a newer selection occurred before this item started
    const latestSeq = this.latestSeq.get(item.questionId);
    if (latestSeq && latestSeq > item.seq) {
      item.selectedOptionId = this.latestOptions.get(item.questionId);
      item.seq = latestSeq;
    }

    const currentOptionId = item.selectedOptionId;
    const token = this.getToken();

    this.onStatusChange({
      status: 'saving',
      questionId: item.questionId,
      selectedOptionId: currentOptionId,
    });

    try {
      const res = await this.saveAnswerFn(
        this.attemptId,
        { questionId: item.questionId, selectedOptionId: currentOptionId },
        token
      );

      // If stopped while in flight, discard response
      if (this.isStopped) {
        this.inFlightItem = null;
        this.isProcessing = false;
        return;
      }

      this.inFlightItem = null;
      this.onStatusChange({
        status: 'saved',
        questionId: item.questionId,
        selectedOptionId: currentOptionId,
        savedAt: res?.data?.savedAt || new Date().toISOString(),
      });

      this.isProcessing = false;
      this.processQueue();
    } catch (err) {
      if (this.isStopped) {
        this.inFlightItem = null;
        this.isProcessing = false;
        return;
      }

      // 1. Cutoff detection (HTTP 403 or exam expired message)
      if (isCutoffError(err)) {
        this.stop('cutoff', err);
        this.onStatusChange({
          status: 'cutoff',
          questionId: item.questionId,
          error: err,
        });
        this.onError(err, item);
        this.isProcessing = false;
        return;
      }

      // 2. Non-retryable error (validation, auth failure, conflict)
      if (!isRetryableError(err)) {
        this.inFlightItem = null;
        this.onStatusChange({
          status: 'error',
          questionId: item.questionId,
          error: err,
        });
        this.onError(err, item);
        this.isProcessing = false;
        this.processQueue();
        return;
      }

      // 3. Retryable error: check if a newer choice was already queued for this question
      const hasNewerWaiting = this.pendingQueue.some((q) => q.questionId === item.questionId);
      if (hasNewerWaiting) {
        // Discard stale failing request in favor of newer queued choice
        this.inFlightItem = null;
        this.isProcessing = false;
        this.processQueue();
        return;
      }

      // Retry applying bounded exponential backoff
      if (item.retries < this.maxRetries) {
        item.retries += 1;
        const retriesLeft = this.maxRetries - item.retries;

        this.onStatusChange({
          status: 'retrying',
          questionId: item.questionId,
          retriesLeft,
          error: err,
        });

        const delay = Math.min(
          this.baseRetryDelayMs * Math.pow(2, item.retries - 1),
          2000
        );

        this.activeRetryTimer = setTimeout(() => {
          this.activeRetryTimer = null;
          // Place item back at the front of the queue to retry
          this.pendingQueue.unshift(item);
          this.inFlightItem = null;
          this.isProcessing = false;
          if (!this.isStopped) {
            this.processQueue();
          }
        }, delay);
      } else {
        // Exhausted maximum retries
        this.inFlightItem = null;
        this.onStatusChange({
          status: 'error',
          questionId: item.questionId,
          error: err,
          retriesExhausted: true,
        });
        this.onError(err, item);
        this.isProcessing = false;
        this.processQueue();
      }
    }
  }

  /**
   * Immediately stops queue processing, aborts active retry timers,
   * and discards pending mutations.
   *
   * Crucial invariant: Does NOT delete session credentials from sessionStorage;
   * session credentials must be preserved for 60-second grace submission.
   *
   * @param {string} [reason='stopped']
   * @param {Error} [error]
   */
  stop(reason = 'stopped', error = null) {
    this.isStopped = true;

    if (this.activeRetryTimer) {
      clearTimeout(this.activeRetryTimer);
      this.activeRetryTimer = null;
    }

    this.pendingQueue = [];
    this.inFlightItem = null;
    this.isProcessing = false;

    this.onStatusChange({
      status: 'stopped',
      reason,
      error,
    });
  }

  /**
   * Returns true if no mutations are in flight and queue is empty.
   */
  isIdle() {
    return !this.isProcessing && !this.inFlightItem && this.pendingQueue.length === 0;
  }

  /**
   * Returns the total count of mutations pending or in flight.
   */
  getPendingCount() {
    return this.pendingQueue.length + (this.inFlightItem ? 1 : 0);
  }
}
