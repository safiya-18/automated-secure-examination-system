# Phase 07: Student Experience Integration - Refined Implementation Plan

**Generated:** 2026-11-29  
**Status:** Ready for Review & Execution  
**Goal:** Connect the client student examination interface (`StudentAttend.jsx` and `api.js`) to the live Phase 6 backend examination engine, incorporating strict session token safety, safe lifecycle preservation during grace period submission, robust auto-save reliability, single-flight submission polling with bounded dual limits and recovery guarantees, and comprehensive frontend testing.

---

## 1. Executive Summary & Architectural Scope

Phase 7 integrates the student examination frontend with the completed Phase 6 backend examination engine while guaranteeing zero answer-key leakage, non-punitive focus proctoring, and strict delayed result release.

```mermaid
flowchart TD
    A["QR Code / Link: /attend/:quizId"] --> B["GET /api/exams/:quizId/public-info"]
    B --> C["Join Form: USN + Full Name"]
    C --> D["POST /api/exams/:quizId/verify-start"]
    D -->|New Attempt| E["sessionStorage: Ephemeral Token (Never localStorage)"]
    D -->|Resumed Attempt| E
    E --> F["Exam Canvas: Sequential Auto-Save Queue (PATCH /answers)"]
    F --> G["Proctor Telemetry (POST /telemetry)"]
    F --> H["Authoritative Timer: MM:SS (Drift Sync)"]
    H -->|00:00 Cutoff: Options Disabled & Queue Aborted| I["Auto-Submit Final Exam (Token Retained for 60s Grace Window)"]
    F -->|Candidate Submits: Single-Flight Lock| I
    I --> J["POST /api/exams/attempts/:attemptId/submit"]
    J -->|HTTP 202 Pending| K["Respect retryAfterSeconds & Poll (Dual Limit: Max 15 cycles / 60s Timeout)"]
    K --> J
    K -->|Timeout / Network Drop| L["Never Abandon: Recovery State (Check Status / Triad Recovery)"]
    J -->|HTTP 200 Finalized| M["Purge sessionToken from sessionStorage"]
    M --> N["Store receiptToken Separately (ases_exam_quizId_receipt)"]
    N --> O["Render Cryptographic Receipt (GET /receipt)"]
    O -->|resultsReleased: false| P["Receipt Only (Marks Obscured)"]
    O -->|resultsReleased: true| Q["Receipt + Official Score & Percentage"]
```

---

## 2. Invariants & Security Directives

| ID | Directive | Enforcement Mechanism |
|---|---|---|
| **SEC-1** | **Session Token Isolation** | Stored strictly in `sessionStorage` (`ases_exam_${quizId}_session`). Never in `localStorage` or URL query params. Excluded from all logs, telemetry, and error descriptions. |
| **SEC-2** | **Grace Window Token Preservation** | At 00:00 timer expiry, answer editing locks immediately and pending answer saves abort, but **the session token is NOT deleted**. It is retained in memory/`sessionStorage` to authorize the final submission request during the 60-second transmission grace window. |
| **SEC-3** | **Post-Finalization Purge** | The session token is deleted from `sessionStorage` **strictly after backend finalization is confirmed** (HTTP 200). The receipt token is stored separately under `ases_exam_${quizId}_receipt`. The same safe lifecycle applies to proctor auto-termination. |
| **REL-1** | **Sequential Auto-Save Queue** | Answers are processed strictly sequentially via an async queue. Intermediate clicks are coalesced to guarantee latest-selection preservation. |
| **REL-2** | **Controlled Retries & Cutoff Abort** | Up to 3 retries on network failures. If the server responds HTTP 403 or local time exceeds `expiresAt`, all retries are immediately aborted. |
| **REL-3** | **Dual Polling Limits & Never-Abandon Recovery** | Single-flight submit lock. HTTP 202 polling respects `retryAfterSeconds` with dual limits (max 15 cycles AND 60s overall timeout). If polling times out, an interactive recovery state provides status check and zero-token identity recovery. |
| **SEC-4** | **Zero Answer Key Exposure** | `correctOptionId` is absent from all student state, DOM nodes, and network responses. |
| **SEC-5** | **Delayed Result Release** | Numerical marks and percentages remain hidden on the receipt until faculty officially releases quiz results. |

---

## 3. Detailed Task Breakdown

### Task 1: Client API Layer (`client/src/services/api.js`)
* **Files:** `client/src/services/api.js`
* **Changes:**
  * Implement and export `examService` with 7 dedicated endpoints:
    1. `getPublicExamInfo(quizId)`: calls `GET /api/exams/:quizId/public-info`.
    2. `verifyAndStartExam(quizId, { usn, studentName })`: calls `POST /api/exams/:quizId/verify-start`.
    3. `saveAnswer(attemptId, { questionId, selectedOptionId }, sessionToken)`: calls `PATCH /api/exams/attempts/:attemptId/answers` with Bearer auth.
    4. `recordTelemetry(attemptId, { eventType, eventDescription }, sessionToken)`: calls `POST /api/exams/attempts/:attemptId/telemetry` with Bearer auth.
    5. `submitExam(attemptId, sessionToken)`: calls `POST /api/exams/attempts/:attemptId/submit` with Bearer auth.
    6. `getReceipt(attemptId, token)`: calls `GET /api/exams/attempts/:attemptId/receipt` with Bearer auth.
    7. `recoverReceipt(attemptId, { usn, studentName, email })`: calls `POST /api/exams/attempts/:attemptId/receipt`.
  * Ensure session tokens are passed via headers (`Authorization: Bearer <sessionToken>`) and **never logged** to console or error payloads.
  * Standardize error serialization so 401, 403, and 202 responses are structured and predictable.
* **Acceptance Criteria:**
  * All 7 methods make structured Axios requests with zero session token exposure in logs or query strings.
  * Correct handling of HTTP 200, 201, 202, 401, 403, and 409 responses.

---

### Task 2: Reliable Auto-Save Queue & Session Manager Utilities (`client/src/utils/examQueue.js`)
* **Files:**
  * `client/src/utils/examQueue.js` (new utility module)
* **Changes:**
  * **Session Token Manager:**
    * Helper functions: `saveExamSession(quizId, data)`, `loadExamSession(quizId)`, `clearExamSession(quizId)`, `saveReceiptToken(quizId, token)`, `loadReceiptToken(quizId)`.
    * Enforces `sessionStorage` only. Explicitly checks and rejects any `localStorage` usage.
    * Omits session tokens from all logging utilities.
    * Segregates receipt token storage (`ases_exam_${quizId}_receipt`) from active session storage (`ases_exam_${quizId}_session`).
  * **Sequential Auto-Save Queue:**
    * Manages in-flight answer updates sequentially per attempt.
    * **Latest-Selection Preservation:** If rapid selections occur for question Q, queues only the latest selection, discarding redundant intermediate clicks.
    * **Stale Overwrite Prevention:** Attaches monotonic sequence counter or timestamp `lastSelectedAt[questionId]` to ignore out-of-order resolved promises.
    * **Bounded Retries:** Retries network failures (5xx, timeouts) up to 3 times with exponential backoff (500ms, 1000ms).
    * **Hard Cutoff Abort:** Listens for expiration state or HTTP 403 response; immediately clears the queue and stops all retries if answer editing has closed.
* **Acceptance Criteria:**
  * Rapid clicks across multiple options on the same question guarantee that the latest selection is persisted.
  * Network disconnects trigger retries; receiving HTTP 403 aborts the retry queue instantly.
  * Zero session tokens written to `localStorage`.

---

### Task 3: Student Join, Public Metadata & Seamless Resumption (`StudentAttend.jsx` - Join State)
* **Files:** `client/src/pages/student/StudentAttend.jsx`
* **Changes:**
  * **Public Metadata Fetch:** On mount with `quizId`, call `examService.getPublicExamInfo(quizId)`. Display title, description, duration, total marks, and schedule badge (`OPEN`, `UPCOMING`, `CLOSED`).
  * **Silent Active Resumption:** Check `loadExamSession(quizId)` on mount. If an active session exists and is not expired, attempt to auto-resume or pre-populate credentials.
  * **Anti-Enumeration Identification Form:** Inputs for Full Legal Name, USN, and Honor Code checkbox.
  * **Start / Resume Execution:** Call `verifyAndStartExam(quizId, { usn, studentName })`.
    * On 401: Display generic message: *"Invalid USN or student name. Please verify against college records."*
    * On Success: Save session to `sessionStorage`, initialize questions, populate previously submitted answers, compute initial `timeLeft` from `remainingSeconds`, request fullscreen, and transition to `exam` step.
* **Acceptance Criteria:**
  * Direct access to `/attend/:quizId` loads public quiz metadata without authentication.
  * Valid USN + Name creates attempt or resumes existing active attempt without re-shuffling assigned question order.
  * Invalid credentials return uniform 401 error message.

---

### Task 4: Interactive Exam Canvas, Real-Time Auto-Save & Authoritative Timer (`StudentAttend.jsx` - Exam State)
* **Files:** `client/src/pages/student/StudentAttend.jsx`
* **Changes:**
  * **Question Canvas:** Render assigned questions, shuffled options, and marks pill.
  * **Option Selection:** Instant optimistic UI update with neo-brutalist styling. Dispatches answer through `examQueue`.
  * **Save Status Indicator:**
    * `Saved` (green check pill)
    * `Saving...` (transient amber pill)
    * `Sync Error / Retrying...` (warning pill on network drop)
  * **Authoritative Timer:**
    * Displays `MM:SS` (or `HH:MM:SS` if > 60 min) in cobalt proctor pill.
    * Drift check every 10 seconds against `expiresAt`.
    * Visual alert styling when `< 5 minutes` remaining.
    * **Hard Cutoff at 00:00 & Safe Token Preservation:**
      * When timer hits 0, immediately lock all option selections (`disabled={true}`).
      * Abort pending auto-save queue retries and queued mutations.
      * **CRITICAL INVARIANT:** Do **NOT** delete the session token from memory or `sessionStorage` at 00:00. Retain the token to authenticate the automatic submission request during the 60-second transmission grace period.
      * Automatically invoke submission via `handleAutoSubmit()`.
* **Acceptance Criteria:**
  * Option selections persist reliably to backend.
  * Countdown timer accurately reflects server expiration time.
  * At 00:00, answer buttons disable instantly, pending save retries abort, and the session token is preserved to authenticate auto-submission.

---

### Task 5: Proctoring Telemetry Listeners & Violation Guard (`StudentAttend.jsx`)
* **Files:** `client/src/pages/student/StudentAttend.jsx`
* **Changes:**
  * Attach event listeners during the active `exam` step:
    * `visibilitychange`: `document.hidden` $\rightarrow$ dispatch `TAB_SWITCH` or `PAGE_HIDDEN`.
    * `window.blur`: window loses focus $\rightarrow$ dispatch `WINDOW_BLUR`.
    * `fullscreenchange`: `!document.fullscreenElement` $\rightarrow$ dispatch `FULLSCREEN_EXIT`.
  * **Client-Side Throttling:** 2500ms sliding window per event type to prevent synthetic browser cascade double-firing.
  * **Non-Punitive Academic Indicator:** Display focus interruption counter pill in the proctor header.
  * **Proctor Auto-Termination Handling:**
    * If `recordTelemetry` response returns `terminated: true` (candidate exceeded allowed violations), retain the session token to finalize and fetch the termination receipt.
    * Display clear proctoring termination alert and transition to the receipt view with status `terminated-malpractice`.
    * Purge session token from `sessionStorage` only after termination finalization is confirmed; store receipt token separately.
* **Acceptance Criteria:**
  * Focus interruptions log non-punitive audit records without disrupting the student's exam.
  * Exceeding proctoring limits triggers immediate termination, preserving tokens until finalization is confirmed.

---

### Task 6: Single-Flight Submission, Bounded Dual Polling & Cryptographic Receipt Screen (`StudentAttend.jsx` - Step 3)
* **Files:** `client/src/pages/student/StudentAttend.jsx`
* **Changes:**
  * **Submission Action:** Confirmation dialog before submitting final exam.
  * **Single-Flight Lock:** Immediately set `isSubmitting = true` and disable submit buttons to prevent double-clicks.
  * **HTTP 202 Polling with Dual Boundaries:**
    * If `submitExam` returns HTTP 202 (`pending: true`), read and respect `retryAfterSeconds` from server payload (default 2s).
    * Show progress indicator (*"Finalizing cryptographic audit signature..."*).
    * Enforce **both** maximum polling count (15 cycles) **and** overall timeout (60 seconds total elapsed).
    * **Never Abandon Without Recovery Path:** If polling times out or encounters network drops while finalization is in progress, render an interactive recovery state providing:
      1. Manual **"Check Finalization Status"** button.
      2. Direct **Zero-Token Identity Recovery** form (USN + Name + Email).
  * **Post-Finalization Credential Purge:**
    * Strictly **after backend finalization is confirmed** (HTTP 200 with completed or terminated-malpractice):
      * Remove `ases_exam_${quizId}_session` from `sessionStorage`.
      * Store `receiptToken` under `ases_exam_${quizId}_receipt`.
  * **Cryptographic Receipt Presentation:**
    * Neo-brutalist confirmation card with green checkmark stamp.
    * Submission timestamp, USN, Candidate Name, and Attempt Number.
    * Full SHA-256 HMAC `receiptFingerprint` signature.
    * Status: `COMPLETED` or `TERMINATED-MALPRACTICE`.
  * **Delayed Result Release Flow:**
    * If `resultsReleased: false`: Display pending notice (*"Results pending faculty release"*) with a *"Check Now"* button that queries `getReceipt`.
    * If `resultsReleased: true`: Render candidate score, total marks possible, and percentage.
  * **Zero-Token Identity Recovery Dialog:** Modal allowing candidates returning to the page to enter registered USN + Full Name + Email.
* **Acceptance Criteria:**
  * Submission cannot be dispatched more than once concurrently.
  * HTTP 202 polling respects `retryAfterSeconds` and enforces both max 15 cycles and 60s overall timeout.
  * If polling limits are reached, the student is never abandoned; a recovery path is clearly presented.
  * Session token is purged from `sessionStorage` only after HTTP 200 finalization; receipt token is stored separately.
  * Receipt displays HMAC signature without numerical marks when unreleased.
  * Marks are displayed when results are released.

---

### Task 7: Comprehensive Frontend Test Suite & Regression Verification
* **Files:**
  * `client/test/testExamService.js` (new test suite)
  * `client/test/testStudentExperience.js` (new test suite)
  * `client/package.json`
* **Changes:**
  * In `client/package.json`: Add `"test": "node test/testExamService.js && node test/testStudentExperience.js"`.
  * Implement `testExamService.js`:
    * Tests all 7 `examService` API methods.
    * Verifies Bearer header attachment and zero token leakage in URLs/logs.
    * Tests 200 success, 202 pending, and 401/403 error states.
  * Implement `testStudentExperience.js`:
    * Tests session manager (`sessionStorage` only, never `localStorage`, separate receipt token storage).
    * Tests timer expiry: verifies answer editing locks and auto-save queue aborts, but session token is retained during grace window submission.
    * Tests post-finalization purge: verifies session token is removed only after HTTP 200.
    * Tests auto-save queue (sequential order, latest selection preservation, retries, 403 cutoff abort).
    * Tests submission single-flight lock, HTTP 202 polling loop respecting `retryAfterSeconds`, dual limits (15 cycles / 60s timeout), and recovery fallback trigger.
    * Tests receipt verification and delayed result release visibility rules.
  * Run client production build (`npm --prefix client run build`).
  * Run backend test suites (all 458 tests) to confirm zero regressions.
  * Refresh Graphify.
* **Acceptance Criteria:**
  * All new client tests pass cleanly.
  * Client production build passes with zero errors.
  * All 458 backend tests continue to pass.

---

## 4. Verification Checklist & Gate Conditions

- [ ] `examService` in `client/src/services/api.js` implements all 7 endpoints with Bearer auth.
- [ ] Active session tokens stored strictly in `sessionStorage`; `localStorage` completely untouched.
- [ ] Session tokens never logged to console, error messages, or telemetry payloads.
- [ ] At 00:00 timer expiry, answer editing locks and queue aborts, but session token is retained for 60-second grace submission.
- [ ] Session tokens removed from `sessionStorage` only after backend finalization is confirmed; receipt tokens stored separately.
- [ ] Proctor auto-termination follows the same safe token lifecycle.
- [ ] Auto-save uses sequential queue preserving latest option selection during rapid clicks.
- [ ] Auto-save retries up to 3 times on network failure and aborts immediately on 403 cutoff.
- [ ] Submission button disables immediately on click to prevent duplicate submissions.
- [ ] HTTP 202 polling respects server `retryAfterSeconds` with dual limits (max 15 cycles / 60s overall timeout).
- [ ] Polling timeout or network interruption provides a clear recovery path (status check + identity triad recovery).
- [ ] Receipt view presents cryptographic HMAC fingerprint without revealing marks prior to release.
- [ ] Post-release result view correctly reveals score and percentage when released by faculty.
- [ ] Zero `correctOptionId` exposure in student state, bundle, or DOM.
- [ ] `client/test/testExamService.js` passes 100%.
- [ ] `client/test/testStudentExperience.js` passes 100%.
- [ ] `npm --prefix client run build` succeeds cleanly.
- [ ] All 458 backend regression tests continue passing.
