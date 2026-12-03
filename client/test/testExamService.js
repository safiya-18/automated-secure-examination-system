/**
 * Focused Unit Test Suite for Client examService (Phase 7 Task 1)
 *
 * Verifies:
 * 1. All seven endpoint URLs and HTTP methods.
 * 2. Correct request bodies and parameter structures.
 * 3. Authorization Bearer header attachment.
 * 4. Zero token leakage into URLs, query parameters, or logged error configs.
 * 5. Correct handling of HTTP 200, 201, 202, 401, 403, and 409 responses.
 */

import assert from 'node:assert';
import api, { examService } from '../src/services/api.js';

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

// Preserve original methods
const originalGet = api.get;
const originalPost = api.post;
const originalPatch = api.patch;

// Helper to create Axios-like error
function createAxiosError(status, data, config) {
  const err = new Error(`Request failed with status code ${status}`);
  err.response = { status, data };
  err.config = config || { headers: {} };
  return err;
}

console.log('\n🧪 Starting Secure Client API Service Layer (examService) Tests...\n');

// ── Test 1: Service Structure ────────────────────────────────────────────────
it('examService exports all 7 required API methods', () => {
  const expectedMethods = [
    'getPublicExamInfo',
    'verifyAndStartExam',
    'saveAnswer',
    'recordTelemetry',
    'submitExam',
    'getReceipt',
    'recoverReceipt',
  ];

  for (const method of expectedMethods) {
    assert.strictEqual(
      typeof examService[method],
      'function',
      `examService.${method} should be a function`
    );
  }
});

// ── Test 2: getPublicExamInfo ────────────────────────────────────────────────
await itAsync('getPublicExamInfo makes GET to /exams/:quizId/public-info without auth', async () => {
  let interceptedUrl = null;
  let interceptedHeaders = null;

  api.get = async (url, config) => {
    interceptedUrl = url;
    interceptedHeaders = config?.headers;
    return {
      status: 200,
      data: {
        success: true,
        data: {
          _id: 'quiz-123',
          title: 'Distributed Systems',
          duration: 60,
          totalMarks: 50,
          isOpen: true,
        },
      },
    };
  };

  const res = await examService.getPublicExamInfo('quiz-123');
  assert.strictEqual(interceptedUrl, '/exams/quiz-123/public-info');
  assert.strictEqual(interceptedHeaders?.Authorization, undefined);
  assert.strictEqual(res.success, true);
  assert.strictEqual(res.data.title, 'Distributed Systems');
});

await itAsync('getPublicExamInfo handles 404 error correctly', async () => {
  api.get = async (url, config) => {
    throw createAxiosError(404, { success: false, message: 'Quiz not found.' }, config);
  };

  try {
    await examService.getPublicExamInfo('bad-quiz-id');
    assert.fail('Should have thrown an error');
  } catch (err) {
    assert.strictEqual(err.response?.status, 404);
    assert.strictEqual(err.response?.data?.message, 'Quiz not found.');
  }
});

// ── Test 3: verifyAndStartExam ───────────────────────────────────────────────
await itAsync('verifyAndStartExam makes POST to /exams/:quizId/verify-start with USN + name', async () => {
  let interceptedUrl = null;
  let interceptedBody = null;

  api.post = async (url, body) => {
    interceptedUrl = url;
    interceptedBody = body;
    return {
      status: 200,
      data: {
        success: true,
        resumed: true,
        attemptId: 'att-789',
        sessionToken: 'exam_session_secret_jwt_xyz',
        expiresAt: '2026-11-29T16:00:00Z',
        remainingSeconds: 3600,
        questions: [{ _id: 'q-1', text: 'Paxos question' }],
        submittedAnswers: [],
      },
    };
  };

  const res = await examService.verifyAndStartExam('quiz-123', {
    usn: '1MS21CS042',
    studentName: 'Maya Lin',
  });

  assert.strictEqual(interceptedUrl, '/exams/quiz-123/verify-start');
  assert.strictEqual(interceptedBody.usn, '1MS21CS042');
  assert.strictEqual(interceptedBody.studentName, 'Maya Lin');
  assert.strictEqual(res.resumed, true);
  assert.strictEqual(res.attemptId, 'att-789');
  assert.strictEqual(res.sessionToken, 'exam_session_secret_jwt_xyz');
});

await itAsync('verifyAndStartExam handles 201 Created for new attempt', async () => {
  api.post = async () => ({
    status: 201,
    data: {
      success: true,
      resumed: false,
      attemptId: 'att-new-1',
      sessionToken: 'exam_session_new_token',
      remainingSeconds: 3600,
      questions: [],
    },
  });

  const res = await examService.verifyAndStartExam('quiz-123', {
    usn: '1MS21CS088',
    studentName: 'Kaelen Thorne',
  });

  assert.strictEqual(res.resumed, false);
  assert.strictEqual(res.attemptId, 'att-new-1');
});

await itAsync('verifyAndStartExam handles 401 anti-enumeration error', async () => {
  api.post = async (url, body, config) => {
    throw createAxiosError(
      401,
      { success: false, message: 'Invalid USN or student name' },
      config
    );
  };

  try {
    await examService.verifyAndStartExam('quiz-123', {
      usn: '1MS21CS999',
      studentName: 'Nonexistent Candidate',
    });
    assert.fail('Should have thrown an error');
  } catch (err) {
    assert.strictEqual(err.response?.status, 401);
    assert.strictEqual(err.response?.data?.message, 'Invalid USN or student name');
  }
});

await itAsync('verifyAndStartExam handles 403 window closed error', async () => {
  api.post = async (url, body, config) => {
    throw createAxiosError(
      403,
      { success: false, message: 'Examination window is not active.' },
      config
    );
  };

  try {
    await examService.verifyAndStartExam('quiz-123', {
      usn: '1MS21CS042',
      studentName: 'Maya Lin',
    });
    assert.fail('Should have thrown an error');
  } catch (err) {
    assert.strictEqual(err.response?.status, 403);
  }
});

// ── Test 4: saveAnswer ───────────────────────────────────────────────────────
await itAsync('saveAnswer makes PATCH to /exams/attempts/:attemptId/answers with Bearer token', async () => {
  let interceptedUrl = null;
  let interceptedBody = null;
  let interceptedHeaders = null;

  api.patch = async (url, body, config) => {
    interceptedUrl = url;
    interceptedBody = body;
    interceptedHeaders = config?.headers;
    return {
      status: 200,
      data: {
        success: true,
        message: 'Answer saved successfully',
        data: {
          questionId: 'q-101',
          selectedOptionId: 'opt-b',
          savedAt: new Date().toISOString(),
        },
      },
    };
  };

  const res = await examService.saveAnswer(
    'att-789',
    { questionId: 'q-101', selectedOptionId: 'opt-b' },
    'session_jwt_test_token'
  );

  assert.strictEqual(interceptedUrl, '/exams/attempts/att-789/answers');
  assert.strictEqual(interceptedBody.questionId, 'q-101');
  assert.strictEqual(interceptedBody.selectedOptionId, 'opt-b');
  assert.strictEqual(interceptedHeaders?.Authorization, 'Bearer session_jwt_test_token');
  assert.strictEqual(res.success, true);
  assert.strictEqual(res.data.selectedOptionId, 'opt-b');
});

await itAsync('saveAnswer handles clearing answer with selectedOptionId: null', async () => {
  let interceptedBody = null;

  api.patch = async (url, body) => {
    interceptedBody = body;
    return {
      status: 200,
      data: { success: true, data: { questionId: 'q-101', selectedOptionId: null } },
    };
  };

  await examService.saveAnswer('att-789', { questionId: 'q-101', selectedOptionId: null }, 'tok');
  assert.strictEqual(interceptedBody.selectedOptionId, null);
});

await itAsync('saveAnswer handles 403 cutoff error and redacts token from error config', async () => {
  const secretToken = 'super_secret_session_jwt_12345';

  api.patch = async (url, body, config) => {
    throw createAxiosError(
      403,
      { success: false, message: 'Examination time has expired. Answer editing is closed.' },
      config
    );
  };

  try {
    await examService.saveAnswer('att-789', { questionId: 'q-101', selectedOptionId: 'opt-a' }, secretToken);
    assert.fail('Should have thrown an error');
  } catch (err) {
    assert.strictEqual(err.response?.status, 403);
    // CRITICAL: Token must be redacted in error config headers
    assert.strictEqual(err.config?.headers?.Authorization, '[REDACTED]');
    assert.strictEqual(JSON.stringify(err).includes(secretToken), false, 'Token should not appear in serialized error');
  }
});

await itAsync('saveAnswer handles 409 conflict error', async () => {
  api.patch = async (url, body, config) => {
    throw createAxiosError(
      409,
      { success: false, message: 'Attempt is no longer active for answer editing.' },
      config
    );
  };

  try {
    await examService.saveAnswer('att-789', { questionId: 'q-101', selectedOptionId: 'opt-a' }, 'token');
    assert.fail('Should have thrown an error');
  } catch (err) {
    assert.strictEqual(err.response?.status, 409);
  }
});

// ── Test 5: recordTelemetry ──────────────────────────────────────────────────
await itAsync('recordTelemetry makes POST to /exams/attempts/:attemptId/telemetry with Bearer token', async () => {
  let interceptedUrl = null;
  let interceptedBody = null;
  let interceptedHeaders = null;

  api.post = async (url, body, config) => {
    interceptedUrl = url;
    interceptedBody = body;
    interceptedHeaders = config?.headers;
    return {
      status: 200,
      data: {
        success: true,
        logged: true,
        debounced: false,
        terminated: false,
        violationCount: 1,
      },
    };
  };

  const res = await examService.recordTelemetry(
    'att-789',
    { eventType: 'TAB_SWITCH', eventDescription: 'Candidate switched tabs' },
    'session_jwt_telemetry'
  );

  assert.strictEqual(interceptedUrl, '/exams/attempts/att-789/telemetry');
  assert.strictEqual(interceptedBody.eventType, 'TAB_SWITCH');
  assert.strictEqual(interceptedBody.eventDescription, 'Candidate switched tabs');
  assert.strictEqual(interceptedHeaders?.Authorization, 'Bearer session_jwt_telemetry');
  assert.strictEqual(res.violationCount, 1);
  assert.strictEqual(res.terminated, false);
});

await itAsync('recordTelemetry receives terminated: true when violations exceeded', async () => {
  api.post = async () => ({
    status: 200,
    data: {
      success: true,
      logged: true,
      debounced: false,
      terminated: true,
      violationCount: 3,
      message: 'Examination terminated due to exceeding maximum allowed malpractice violations.',
    },
  });

  const res = await examService.recordTelemetry(
    'att-789',
    { eventType: 'FULLSCREEN_EXIT', eventDescription: 'Exited fullscreen' },
    'tok'
  );

  assert.strictEqual(res.terminated, true);
  assert.strictEqual(res.violationCount, 3);
});

// ── Test 6: submitExam ───────────────────────────────────────────────────────
await itAsync('submitExam makes POST to /exams/attempts/:attemptId/submit with Bearer token (200 OK)', async () => {
  let interceptedUrl = null;
  let interceptedHeaders = null;

  api.post = async (url, body, config) => {
    interceptedUrl = url;
    interceptedHeaders = config?.headers;
    return {
      status: 200,
      data: {
        success: true,
        message: 'Examination completed and submitted successfully.',
        data: {
          attemptId: 'att-789',
          attemptNumber: 1,
          submittedAt: '2026-11-29T15:00:00Z',
          receiptFingerprint: 'hmac_sha256_receipt_signature_abc',
          status: 'completed',
          receiptToken: 'receipt_jwt_token_xyz',
        },
      },
    };
  };

  const res = await examService.submitExam('att-789', 'session_jwt_submit');

  assert.strictEqual(interceptedUrl, '/exams/attempts/att-789/submit');
  assert.strictEqual(interceptedHeaders?.Authorization, 'Bearer session_jwt_submit');
  assert.strictEqual(res.success, true);
  assert.strictEqual(res.data.status, 'completed');
  assert.strictEqual(res.data.receiptToken, 'receipt_jwt_token_xyz');
});

await itAsync('submitExam handles HTTP 202 finalization pending with retryAfterSeconds', async () => {
  api.post = async () => ({
    status: 202,
    data: {
      success: false,
      pending: true,
      message: 'Examination finalization is in progress. Please check back momentarily.',
      retryAfterSeconds: 2,
    },
  });

  const res = await examService.submitExam('att-789', 'session_jwt_submit');
  assert.strictEqual(res.pending, true);
  assert.strictEqual(res.retryAfterSeconds, 2);
});

// ── Test 7: getReceipt ───────────────────────────────────────────────────────
await itAsync('getReceipt makes GET to /exams/attempts/:attemptId/receipt with Bearer token', async () => {
  let interceptedUrl = null;
  let interceptedHeaders = null;

  api.get = async (url, config) => {
    interceptedUrl = url;
    interceptedHeaders = config?.headers;
    return {
      status: 200,
      data: {
        success: true,
        data: {
          attemptId: 'att-789',
          quizTitle: 'Distributed Systems Midterm',
          studentName: 'Maya Lin',
          usn: '1MS21CS042',
          submittedAt: '2026-11-29T15:00:00Z',
          receiptFingerprint: 'hmac_sha256_receipt_signature_abc',
          status: 'completed',
          resultsReleased: false,
        },
      },
    };
  };

  const res = await examService.getReceipt('att-789', 'receipt_token_abc');

  assert.strictEqual(interceptedUrl, '/exams/attempts/att-789/receipt');
  assert.strictEqual(interceptedHeaders?.Authorization, 'Bearer receipt_token_abc');
  assert.strictEqual(res.data.resultsReleased, false);
  assert.strictEqual(res.data.result, undefined, 'Score should be omitted when resultsReleased is false');
});

await itAsync('getReceipt returns score when resultsReleased is true', async () => {
  api.get = async () => ({
    status: 200,
    data: {
      success: true,
      data: {
        attemptId: 'att-789',
        resultsReleased: true,
        result: {
          score: 46,
          totalMarksPossible: 50,
          percentage: 92,
        },
      },
    },
  });

  const res = await examService.getReceipt('att-789', 'receipt_token_abc');
  assert.strictEqual(res.data.resultsReleased, true);
  assert.strictEqual(res.data.result?.score, 46);
  assert.strictEqual(res.data.result?.percentage, 92);
});

// ── Test 8: recoverReceipt ───────────────────────────────────────────────────
await itAsync('recoverReceipt makes POST to /exams/attempts/:attemptId/receipt with identity triad', async () => {
  let interceptedUrl = null;
  let interceptedBody = null;
  let interceptedHeaders = null;

  api.post = async (url, body, config) => {
    interceptedUrl = url;
    interceptedBody = body;
    interceptedHeaders = config?.headers;
    return {
      status: 200,
      data: {
        success: true,
        message: 'Receipt recovered successfully',
        data: {
          attemptId: 'att-789',
          receiptToken: 'recovered_jwt_token',
          receiptFingerprint: 'hmac_sha256_recovered',
        },
      },
    };
  };

  const res = await examService.recoverReceipt('att-789', {
    usn: '1MS21CS042',
    studentName: 'Maya Lin',
    email: 'maya.lin@student.college.edu',
  });

  assert.strictEqual(interceptedUrl, '/exams/attempts/att-789/receipt');
  assert.strictEqual(interceptedBody.usn, '1MS21CS042');
  assert.strictEqual(interceptedBody.studentName, 'Maya Lin');
  assert.strictEqual(interceptedBody.email, 'maya.lin@student.college.edu');
  assert.strictEqual(interceptedHeaders?.Authorization, undefined, 'Zero-token recovery should not send Bearer header');
  assert.strictEqual(res.data.receiptToken, 'recovered_jwt_token');
});

// ── Test 9: Zero Token Leakage in URLs and Error Redaction ───────────────────
await itAsync('Zero token leakage: tokens never included in URLs or query strings', async () => {
  const secretSessionToken = 'jwt_token_must_never_appear_in_urls_123';
  const urlsChecked = [];

  api.patch = async (url) => { urlsChecked.push(url); return { status: 200, data: { success: true } }; };
  api.post = async (url) => { urlsChecked.push(url); return { status: 200, data: { success: true } }; };
  api.get = async (url) => { urlsChecked.push(url); return { status: 200, data: { success: true } }; };

  await examService.saveAnswer('att-1', { questionId: 'q-1', selectedOptionId: 'opt-1' }, secretSessionToken);
  await examService.recordTelemetry('att-1', { eventType: 'TAB_SWITCH', eventDescription: 'tab' }, secretSessionToken);
  await examService.submitExam('att-1', secretSessionToken);
  await examService.getReceipt('att-1', secretSessionToken);

  for (const url of urlsChecked) {
    assert.strictEqual(
      url.includes(secretSessionToken),
      false,
      `URL "${url}" must not contain session token`
    );
    assert.strictEqual(
      url.includes('?'),
      false,
      `URL "${url}" should not contain query parameters`
    );
  }
});

// ── Test 10: Local Token Guard Regression Tests (Never Trigger HTTP Requests) ─
await itAsync('saveAnswer rejects locally without making HTTP request when session token is missing', async () => {
  let httpCalled = false;
  api.patch = async () => {
    httpCalled = true;
    return { status: 200, data: { success: true } };
  };

  const invalidTokens = [null, undefined, '', '   ', false];
  for (const token of invalidTokens) {
    httpCalled = false;
    try {
      await examService.saveAnswer('att-123', { questionId: 'q-1', selectedOptionId: 'opt-a' }, token);
      assert.fail(`saveAnswer should have rejected for token: ${token}`);
    } catch (err) {
      assert.strictEqual(httpCalled, false, 'api.patch must NOT be called when token is missing');
      assert.ok(err.message.includes('token is required'), `Expected validation error message, got: ${err.message}`);
    }
  }
});

await itAsync('recordTelemetry rejects locally without making HTTP request when session token is missing', async () => {
  let httpCalled = false;
  api.post = async () => {
    httpCalled = true;
    return { status: 200, data: { success: true } };
  };

  const invalidTokens = [null, undefined, '', '   ', false];
  for (const token of invalidTokens) {
    httpCalled = false;
    try {
      await examService.recordTelemetry('att-123', { eventType: 'TAB_SWITCH', eventDescription: 'Tab switch' }, token);
      assert.fail(`recordTelemetry should have rejected for token: ${token}`);
    } catch (err) {
      assert.strictEqual(httpCalled, false, 'api.post must NOT be called when token is missing');
      assert.ok(err.message.includes('token is required'), `Expected validation error message, got: ${err.message}`);
    }
  }
});

await itAsync('submitExam rejects locally without making HTTP request when session token is missing', async () => {
  let httpCalled = false;
  api.post = async () => {
    httpCalled = true;
    return { status: 200, data: { success: true } };
  };

  const invalidTokens = [null, undefined, '', '   ', false];
  for (const token of invalidTokens) {
    httpCalled = false;
    try {
      await examService.submitExam('att-123', token);
      assert.fail(`submitExam should have rejected for token: ${token}`);
    } catch (err) {
      assert.strictEqual(httpCalled, false, 'api.post must NOT be called when token is missing');
      assert.ok(err.message.includes('token is required'), `Expected validation error message, got: ${err.message}`);
    }
  }
});

await itAsync('getReceipt rejects locally without making HTTP request when token is missing', async () => {
  let httpCalled = false;
  api.get = async () => {
    httpCalled = true;
    return { status: 200, data: { success: true } };
  };

  const invalidTokens = [null, undefined, '', '   ', false];
  for (const token of invalidTokens) {
    httpCalled = false;
    try {
      await examService.getReceipt('att-123', token);
      assert.fail(`getReceipt should have rejected for token: ${token}`);
    } catch (err) {
      assert.strictEqual(httpCalled, false, 'api.get must NOT be called when token is missing');
      assert.ok(err.message.includes('token is required'), `Expected validation error message, got: ${err.message}`);
    }
  }
});

// Restore original methods
api.get = originalGet;
api.post = originalPost;
api.patch = originalPatch;

console.log(`\n📊 Exam Service Test Results: ${passed} passed, ${failed} failed.\n`);
if (failed > 0) {
  process.exit(1);
}
