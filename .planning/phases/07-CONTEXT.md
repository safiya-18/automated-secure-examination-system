# Phase 07: Student Experience Integration - Context

**Gathered:** 2026-11-29  
**Status:** Ready for Implementation (Final Refinements Applied)

---

## 1. Phase Boundary & Objectives

Phase 7 connects the student frontend interface (`client/src/pages/student/StudentAttend.jsx`) to the completed Phase 6 backend examination engine (`/api/exams/*`).

### Student Flow
1. **Access via Link or QR Code:** Student navigates to `/attend/:quizId` (generated from `ShareQuizModal.jsx`).
2. **Public Exam Metadata:** Load public quiz info without requiring authentication (`GET /api/exams/:quizId/public-info`).
3. **Identity Verification & Session Entry:** Student enters registered USN and full legal name (`POST /api/exams/:quizId/verify-start`).
4. **Resumption vs New Attempt:** Seamlessly resumes active attempts with existing randomized question/option order and restored answers, or initializes a new attempt with an ephemeral exam session token.
5. **Interactive Distraction-Free Exam Canvas:** Question navigation, option selection, and reliable real-time answer persistence (`PATCH /api/exams/attempts/:attemptId/answers`).
6. **Server-Controlled Countdown Timer:** Visual timer synchronized against server `remainingSeconds` and `expiresAt`. Automatic submission when expired.
7. **Proctoring Focus Telemetry:** Non-punitive browser event logging for `visibilitychange`, `blur`, and `fullscreenchange` (`POST /api/exams/attempts/:attemptId/telemetry`).
8. **Submission & Receipt Lifecycle:** Submission within the 60-second transmission grace window (`POST /api/exams/attempts/:attemptId/submit`), handling HTTP 202 processing with retry polling.
9. **Receipt Verification & Delayed Result Release:** Displays cryptographic confirmation receipt (`GET /api/exams/attempts/:attemptId/receipt`). Numerical scores and percentages remain hidden until faculty officially releases marks.
10. **Zero-Token Identity Recovery:** In-session and post-exam receipt recovery using the registered identity triad (USN + Full Name + Email).

---

## 2. Refined Architectural & Implementation Requirements

### Requirement 1: Session Token Safety & Safe Lifecycle
* **Storage Scope:**
  * Active exam credentials must use `sessionStorage` **strictly and exclusively** (`ases_exam_${quizId}_session`).
  * `localStorage` must **never** be used for student examination tokens.
* **Zero Token Logging:**
  * Session tokens must **never** be logged to `console.log`, `console.error`, error reporting objects, URL parameters, or telemetry descriptions.
* **Safe Credential Lifecycle on Expiry and Auto-Termination:**
  * At `00:00` timer expiry, answer editing is immediately locked, and pending answer-save retries and queued mutations are aborted.
  * **CRITICAL INVARIANT:** The session token is **NOT** deleted at `00:00`. It must be retained in memory and `sessionStorage` to authorize the final automatic submission request (`POST /api/exams/attempts/:attemptId/submit`) and cover the 60-second transmission grace window.
  * The exact same safe lifecycle applies to proctoring auto-termination: the session token is preserved to execute the termination finalization and fetch the resulting receipt.
  * **Post-Finalization Purge:** Only **after backend finalization is confirmed** (HTTP 200 with completed or terminated-malpractice status and receipt metadata) is the session token removed from `sessionStorage`.
  * **Separate Receipt Storage:** The receipt token is stored separately under `ases_exam_${quizId}_receipt` (containing `{ attemptId, receiptToken }`), completely segregated from active session credentials.

### Requirement 2: Auto-Save Reliability
* **Sequential Request Queue:**
  * Option selections must be dispatched sequentially through an asynchronous queue / promise chain. Requests for a single attempt must never race in parallel across sockets.
* **Latest-Selection Preservation:**
  * If a student rapidly toggles Option A $\rightarrow$ Option B $\rightarrow$ Option C for Question X, intermediate requests are coalesced or executed in order so that Option C is strictly preserved as the terminal persisted state.
* **Controlled Retries:**
  * Temporary network glitches (e.g. offline, connection resets, 5xx) retry up to 3 times with backoff (500ms, 1000ms).
  * The UI provides immediate status feedback: `"Saving..."`, `"Saved"`, or `"Sync Error / Retrying..."`.
* **Cutoff Hard Abort:**
  * If the backend returns HTTP 403 (*"Examination time has expired. Answer editing is closed."*), or if client authoritative time confirms the exam is past `expiresAt`, all pending retries and in-flight queued answer requests are immediately aborted.
* **Stale Overwrite Guard:**
  * Track a monotonic selection sequence or timestamp per question (`lastSelectedAt[questionId]`). A delayed response from an older option selection must never overwrite a newer option state.

### Requirement 3: Submission Polling & Recovery Guarantees
* **Single-Flight Guard:**
  * Prevent duplicate submission requests. Immediately disable the "Submit Final Exam" button and set an `isSubmitting` flag upon initiation. Prevent multiple clicks or concurrent timer triggers.
* **Respect `retryAfterSeconds`:**
  * When `POST /api/exams/attempts/:attemptId/submit` returns HTTP 202 (`pending: true`), read and respect `retryAfterSeconds` from the server payload (defaulting to 2 seconds if absent) to schedule the next polling request.
* **Dual Polling Limits (Count + Total Timeout):**
  * Polling enforces **both** a maximum polling cycle count (15 attempts) **and** an overall elapsed timeout (60 seconds total timeout).
* **Guaranteed Recovery Path (Never Abandon In-Flight Finalization):**
  * The client must **never** abandon an attempt or leave the student stranded if polling times out or encounters network interruptions while the backend may still be finalizing.
  * When polling reaches its timeout or encounters temporary network failures, the UI transitions to a dedicated Finalization Check state providing:
    1. A manual **"Check Finalization Status"** button that queries `GET /api/exams/attempts/:attemptId/receipt` (using the session token or receipt token).
    2. A direct **Zero-Token Identity Recovery** form (`POST /api/exams/attempts/:attemptId/receipt` with registered USN + Full Name + Email).
    3. Clear assurance that previously submitted responses are safely preserved in the database.
* **Response State Handling:**
  * `HTTP 202`: Display smooth progress indicator (*"Finalizing cryptographic evaluation and audit signature..."*) and continue polling.
  * `HTTP 200`: Status `completed` or `terminated-malpractice` $\rightarrow$ Stop polling, purge session token, store receipt token, and transition to Receipt step.
  * `Terminal Errors (4xx/5xx)`: Stop polling, display actionable alert, and expose identity recovery fallback.

### Requirement 4: Comprehensive Frontend Testing
* **Service Level Testing:**
  * API service unit tests validating all 7 methods of `examService` in `client/src/services/api.js`.
  * Verifies correct URL endpoints, HTTP methods, payload schemas, and Bearer token headers.
* **Component & Workflow Integration Testing:**
  * Integration tests for `StudentAttend.jsx` verifying:
    1. Join state & anti-enumeration 401 handling.
    2. Resumption of in-progress attempts without question re-shuffling.
    3. Option selection, optimistic state, and sequential auto-save queueing.
    4. Auto-save retries on network error and immediate abort on 403 cutoff.
    5. Authoritative countdown timer, 00:00 hard cutoff, session token preservation during grace period, and automated submission trigger.
    6. Non-punitive telemetry dispatch on `visibilitychange`, `blur`, and fullscreen exit.
    7. Proctor auto-termination handling and safe token lifecycle.
    8. Submission single-flight lock, HTTP 202 polling respecting `retryAfterSeconds`, dual polling limits (max cycles + overall timeout), and recovery fallback.
    9. Cryptographic receipt display with HMAC fingerprint.
    10. Delayed result release policy: marks obscured when `resultsReleased: false`; revealed when `resultsReleased: true`.

---

## 3. Scope Boundaries & Anti-Creep Rules

* **Preserve Scope:**
  * No student password registration, reset flows, or profile dashboards.
  * No modifications to backend database schemas (`Attempt`, `Quiz`, `Question`, `User`, `MalpracticeLog`).
  * No modifications to Phase 6 backend endpoints (`/api/exams/*`, `/api/faculty/*`).
  * No modifications to faculty management pages (`FacultyWorkspace.jsx`, `QuizEditor.jsx`, `QuizResults.jsx`).
  * No application code edits during planning.
