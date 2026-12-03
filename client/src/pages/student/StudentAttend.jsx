import React, { useState, useEffect, useRef } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { 
  ShieldAlert, 
  Clock, 
  ArrowRight, 
  ArrowLeft,
  CheckCircle2, 
  AlertCircle,
  AlertTriangle,
  Check,
  RefreshCw,
  Maximize2, 
  Lock, 
  RotateCcw, 
  Calendar, 
  Layers,
  Key,
  FileText,
  CheckCheck,
  Copy,
  ExternalLink
} from 'lucide-react';
import { examService } from '../../services/api';
import { 
  saveExamSession, 
  loadExamSession, 
  clearExamSession, 
  isSessionExpired,
  saveReceiptToken,
  loadReceiptToken,
  clearReceiptToken,
  AutoSaveQueue
} from '../../utils/examQueue';

export default function StudentAttend() {
  const { quizId: rawQuizId } = useParams();
  const quizId = rawQuizId ? rawQuizId.trim() : '';
  const navigate = useNavigate();

  // Multi-step flow: 'join' -> 'exam' -> 'submitted'
  const [step, setStep] = useState('join');
  const [quiz, setQuiz] = useState(null);
  const [loading, setLoading] = useState(true);
  const [quizError, setQuizError] = useState(null);

  // Student credentials & join form state
  const [studentName, setStudentName] = useState('');
  const [usn, setUsn] = useState('');
  const [agreed, setAgreed] = useState(false);
  const [verifying, setVerifying] = useState(false);
  const [formError, setFormError] = useState(null);
  const [hasResumableSession, setHasResumableSession] = useState(false);

  // Active exam session state
  const [attemptId, setAttemptId] = useState(null);
  const [sessionToken, setSessionToken] = useState(null);
  const [expiresAt, setExpiresAt] = useState(null);
  const [questions, setQuestions] = useState([]);
  const [currentQuestionIndex, setCurrentQuestionIndex] = useState(0);
  const [selectedAnswers, setSelectedAnswers] = useState({});
  const [timeLeft, setTimeLeft] = useState(0);
  const [isTimeExpired, setIsTimeExpired] = useState(false);
  const [tabSwitchCount, setTabSwitchCount] = useState(0);

  // Proctoring telemetry & termination state (Task 5)
  const [isTerminated, setIsTerminated] = useState(false);
  const [terminationReason, setTerminationReason] = useState(null);
  const [warningMessage, setWarningMessage] = useState(null);
  const [isFullscreenExited, setIsFullscreenExited] = useState(false);
  const hasEnteredFullscreenRef = useRef(false);
  const lastTelemetryDispatchRef = useRef({});
  const warningTimerRef = useRef(null);
  const DEBOUNCE_TELEMETRY_MS = 2500;

  // Auto-Save queue state
  const [saveStatus, setSaveStatus] = useState('idle'); // 'idle' | 'saving' | 'saved' | 'retrying' | 'error' | 'cutoff'
  const [retriesLeft, setRetriesLeft] = useState(0);
  const [lastSavedAt, setLastSavedAt] = useState(null);
  const autoSaveQueueRef = useRef(null);
  const monotonicDeadlineRef = useRef(null);

  // Final submission, polling & receipt state (Task 6)
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [submissionState, setSubmissionState] = useState('idle'); // 'idle' | 'submitting' | 'polling' | 'recovery' | 'finalized'
  const [pollingCycle, setPollingCycle] = useState(0);
  const [receiptData, setReceiptData] = useState(null);
  const [receiptToken, setReceiptToken] = useState(null);
  const [submissionError, setSubmissionError] = useState(null);
  const [isRefreshingResults, setIsRefreshingResults] = useState(false);

  // Recovery dialog / form state
  const [recoveryEmail, setRecoveryEmail] = useState('');
  const [recoveryUsn, setRecoveryUsn] = useState('');
  const [recoveryName, setRecoveryName] = useState('');
  const [isRecovering, setIsRecovering] = useState(false);
  const [isCheckingStatus, setIsCheckingStatus] = useState(false);
  const [recoveryError, setRecoveryError] = useState(null);

  // Refs for submission timeout and timer management
  const isSubmittingRef = useRef(false);
  const isFinalizedRef = useRef(false);
  const pollingTimerRef = useRef(null);
  const pollingStartMsRef = useRef(null);
  const isMountedRef = useRef(true);

  // Fallback sample questions in case of isolated standalone testing
  const sampleQuestions = [
    {
      id: 'q1',
      text: 'In the Raft consensus algorithm, which RPC is used by candidates to gather votes during leader election?',
      options: [
        { id: 'opt-a', text: 'AppendEntries RPC' },
        { id: 'opt-b', text: 'RequestVote RPC' },
        { id: 'opt-c', text: 'InstallSnapshot RPC' },
        { id: 'opt-d', text: 'HeartbeatSync RPC' },
      ],
      marks: 4,
    },
    {
      id: 'q2',
      text: 'What distinguishes a Byzantine fault from a simple fail-stop crash fault in distributed systems?',
      options: [
        { id: 'opt-a', text: 'Nodes stop processing messages permanently upon failure' },
        { id: 'opt-b', text: 'Nodes may send arbitrary, contradictory, or malicious messages' },
        { id: 'opt-c', text: 'Network partitions are completely absent' },
        { id: 'opt-d', text: 'All clocks are strictly synchronous' },
      ],
      marks: 4,
    },
  ];

  // 1. Fetch public quiz metadata and inspect sessionStorage for active attempt on mount
  useEffect(() => {
    const init = async () => {
      try {
        setLoading(true);
        setQuizError(null);

        if (!quizId) {
          setQuizError('No examination ID was provided in the access URL.');
          return;
        }

        // Check for completed/finalized receipt in segregated sessionStorage
        const cachedReceipt = loadReceiptToken(quizId);
        if (cachedReceipt && cachedReceipt.attemptId && cachedReceipt.receiptToken) {
          try {
            const receiptRes = await examService.getReceipt(cachedReceipt.attemptId, cachedReceipt.receiptToken);
            if (receiptRes && receiptRes.success && receiptRes.data) {
              setReceiptData(receiptRes.data);
              setReceiptToken(cachedReceipt.receiptToken);
              setAttemptId(cachedReceipt.attemptId);
              if (cachedReceipt.studentName) setStudentName(cachedReceipt.studentName);
              if (cachedReceipt.usn) setUsn(cachedReceipt.usn);
              isFinalizedRef.current = true;
              setStep('submitted');
              setLoading(false);
              return;
            }
          } catch {
            // If token expired or attempt not found, fall back to normal join/resumption
          }
        }

        // Check for existing active attempt in sessionStorage
        const cachedSession = loadExamSession(quizId);
        if (cachedSession && cachedSession.sessionToken && cachedSession.attemptId) {
          if (isSessionExpired(cachedSession, 60)) {
            // Expired past duration + 60s grace: purge stale credentials
            clearExamSession(quizId);
            setHasResumableSession(false);
          } else {
            setHasResumableSession(true);
            if (cachedSession.studentName) setStudentName(cachedSession.studentName);
            if (cachedSession.usn) setUsn(cachedSession.usn);
            if (cachedSession.expiresAt) setExpiresAt(cachedSession.expiresAt);
          }
        } else if (cachedSession) {
          // Malformed or incomplete credentials
          clearExamSession(quizId);
          setHasResumableSession(false);
        } else {
          setHasResumableSession(false);
        }

        // Retrieve public metadata (no authentication required)
        const res = await examService.getPublicExamInfo(quizId);
        if (res && res.data) {
          setQuiz(res.data);
          setTimeLeft(res.data.duration * 60);
        } else {
          setQuizError('Assessment details could not be loaded.');
        }
      } catch (err) {
        const status = err.response?.status;
        const rawMsg = err.response?.data?.message || err.message || '';
        if (status === 400 || rawMsg === 'Invalid quiz ID format.') {
          setQuizError(
            'The examination link appears to be invalid or incomplete. Please verify the link shared by your instructor and try again.'
          );
        } else if (status === 404) {
          setQuizError(
            'This examination could not be found. It may have been removed or the link may be incorrect.'
          );
        } else {
          setQuizError(rawMsg || 'Failed to load assessment metadata.');
        }
      } finally {
        setLoading(false);
      }
    };

    init();
  }, [quizId]);

  // ── 2. Proctoring Telemetry Listeners & Termination Guard (Task 5) ───────────
  // Helper to dispatch telemetry with client-side 2500ms sliding debounce per event type
  const dispatchTelemetry = async (eventType, eventDescription) => {
    if (isTerminated || isTimeExpired) return;
    if (!attemptId || !sessionToken) return;

    const now = Date.now();
    const lastTime = lastTelemetryDispatchRef.current[eventType] || 0;
    if (now - lastTime < DEBOUNCE_TELEMETRY_MS) {
      return; // Debounce duplicate/accidental synthetic browser cascades
    }
    lastTelemetryDispatchRef.current[eventType] = now;

    try {
      const res = await examService.recordTelemetry(
        attemptId,
        { eventType, eventDescription },
        sessionToken
      );

      if (res && res.success) {
        if (typeof res.violationCount === 'number') {
          setTabSwitchCount(res.violationCount);
        } else {
          setTabSwitchCount((prev) => prev + 1);
        }

        if (res.terminated) {
          // Backend proctor auto-termination triggered
          handleProctorTermination(
            res.message || 'Examination terminated due to exceeding allowed proctoring violations.'
          );
        } else if (!res.debounced) {
          // Display non-punitive warning toast
          setWarningMessage('Focus interruption recorded. Please remain in the examination window.');
          if (warningTimerRef.current) {
            clearTimeout(warningTimerRef.current);
          }
          warningTimerRef.current = setTimeout(() => {
            setWarningMessage(null);
            warningTimerRef.current = null;
          }, 5000);
        }
      }
    } catch (err) {
      if (err.response?.status === 409) {
        const msg = err.response?.data?.message || '';
        if (msg.includes('finalizing') || msg.includes('completed') || msg.includes('terminated')) {
          handleProctorTermination('Examination session is no longer active.');
        }
      }
      // Network drops are handled safely without crashing the exam interface
    }
  };

  const handleProctorTermination = (reason) => {
    setIsTerminated(true);
    setIsTimeExpired(true);
    if (autoSaveQueueRef.current) {
      autoSaveQueueRef.current.stop('proctor-terminated');
    }
    setSaveStatus('cutoff');
    setTerminationReason(reason);
    // CRITICAL INVARIANT (SEC-2 / SEC-3):
    // Preserves active session credentials in sessionStorage!
    // Does NOT clear session token here so finalization/receipt retrieval remains authenticated.
  };

  useEffect(() => {
    if (step !== 'exam' || !attemptId || !sessionToken || isTerminated) return;

    const handleVisibilityChange = () => {
      if (document.hidden) {
        dispatchTelemetry('TAB_SWITCH', 'Student switched browser tab or minimized window.');
      }
    };

    const handleWindowBlur = () => {
      dispatchTelemetry('WINDOW_BLUR', 'Student browser window lost active focus.');
    };

    const handleFullscreenChange = () => {
      const isFs = !!document.fullscreenElement;
      setIsFullscreenExited(!isFs && hasEnteredFullscreenRef.current);
      if (hasEnteredFullscreenRef.current && !isFs) {
        dispatchTelemetry('FULLSCREEN_EXIT', 'Student exited mandatory fullscreen examination mode.');
      }
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);
    window.addEventListener('blur', handleWindowBlur);
    document.addEventListener('fullscreenchange', handleFullscreenChange);

    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('blur', handleWindowBlur);
      document.removeEventListener('fullscreenchange', handleFullscreenChange);
      if (warningTimerRef.current) {
        clearTimeout(warningTimerRef.current);
        warningTimerRef.current = null;
      }
    };
  }, [step, attemptId, sessionToken, isTerminated, isTimeExpired]);

  // 2. Initialize and synchronize AutoSaveQueue for active exam
  useEffect(() => {
    if (step !== 'exam' || !attemptId || !sessionToken) return;

    if (!autoSaveQueueRef.current) {
      autoSaveQueueRef.current = new AutoSaveQueue({
        attemptId,
        sessionToken,
        onStatusChange: ({ status, retriesLeft: rLeft, savedAt }) => {
          setSaveStatus(status);
          if (typeof rLeft === 'number') setRetriesLeft(rLeft);
          if (savedAt) setLastSavedAt(savedAt);
          if (status === 'cutoff') {
            setIsTimeExpired(true);
          }
        },
        onError: () => {
          // Never log sensitive tokens or private info
        },
      });
    } else {
      autoSaveQueueRef.current.updateConfig({ attemptId, sessionToken });
    }
  }, [step, attemptId, sessionToken]);

  // 3. Monotonic countdown timer immune to client/server clock skew
  useEffect(() => {
    if (step !== 'exam') return;

    // Recalculates exact remaining seconds using monotonic performance.now()
    const updateRemaining = () => {
      if (monotonicDeadlineRef.current === null) {
        if (timeLeft > 0) {
          monotonicDeadlineRef.current = performance.now() + (timeLeft * 1000);
        } else {
          return;
        }
      }

      const now = performance.now();
      const remainingMs = monotonicDeadlineRef.current - now;
      const remainingSec = Math.max(0, Math.ceil(remainingMs / 1000));

      setTimeLeft(remainingSec);

      if (remainingSec <= 0) {
        setIsTimeExpired(true);
        autoSaveQueueRef.current?.stop('cutoff');
        setSaveStatus('cutoff');
        // CRITICAL INVARIANT: Session token remains in memory and sessionStorage for submission!
      }
    };

    // Calculate immediately on entry or resumption
    updateRemaining();

    const timer = setInterval(() => {
      updateRemaining();
    }, 1000);

    // Recalculate immediately when tab wakes from background suspension
    const handleVisibilitySync = () => {
      if (!document.hidden) {
        updateRemaining();
      }
    };

    document.addEventListener('visibilitychange', handleVisibilitySync);

    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', handleVisibilitySync);
    };
  }, [step]);

  // 4. Prevent accidental tab close or page navigation during active exam
  useEffect(() => {
    if (step !== 'exam') return;

    const handleBeforeUnload = (e) => {
      e.preventDefault();
      e.returnValue = '';
      return '';
    };

    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => {
      window.removeEventListener('beforeunload', handleBeforeUnload);
    };
  }, [step]);

  // 5. Dedicated cleanup for unmount: cancel bounded submission polling timers and prevent unmounted updates
  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      if (pollingTimerRef.current) {
        clearTimeout(pollingTimerRef.current);
        pollingTimerRef.current = null;
      }
    };
  }, []);

  // Handle student identification & verify-start (Task 3 core)
  const handleStartExam = async (e) => {
    e.preventDefault();
    if (!studentName.trim() || !usn.trim() || !agreed) return;

    try {
      setVerifying(true);
      setFormError(null);

      // Request browser fullscreen only after explicit student action
      if (document.documentElement.requestFullscreen) {
        document.documentElement.requestFullscreen()
          .then(() => {
            hasEnteredFullscreenRef.current = true;
          })
          .catch(() => {
            hasEnteredFullscreenRef.current = true;
          });
      } else {
        hasEnteredFullscreenRef.current = true;
      }

      const res = await examService.verifyAndStartExam(quizId, {
        usn: usn.trim(),
        studentName: studentName.trim(),
      });

      if (res && res.success) {
        // Save session credentials in sessionStorage strictly (isolated, zero localStorage)
        saveExamSession(quizId, {
          attemptId: res.attemptId,
          sessionToken: res.sessionToken,
          studentName: studentName.trim(),
          usn: usn.trim(),
          expiresAt: res.expiresAt,
        });

        setAttemptId(res.attemptId);
        setSessionToken(res.sessionToken);
        if (res.expiresAt) setExpiresAt(res.expiresAt);
        setIsTimeExpired(false);
        setIsTerminated(false);
        setTerminationReason(null);
        setIsFullscreenExited(false);

        // Load allocated questions from backend (deterministic per-student order)
        if (Array.isArray(res.questions) && res.questions.length > 0) {
          setQuestions(res.questions);
        }

        // Restore previously submitted answers if attempt was resumed
        if (Array.isArray(res.submittedAnswers)) {
          const restoredAnswers = {};
          res.submittedAnswers.forEach((ans) => {
            if (ans && ans.questionId) {
              restoredAnswers[ans.questionId.toString()] = ans.selectedOptionId;
            }
          });
          setSelectedAnswers(restoredAnswers);
        }

        let initialSeconds = 0;
        if (typeof res.remainingSeconds === 'number') {
          initialSeconds = Math.max(0, res.remainingSeconds);
        } else if (quiz && quiz.duration) {
          initialSeconds = Math.max(0, quiz.duration * 60);
        }

        setTimeLeft(initialSeconds);
        monotonicDeadlineRef.current = performance.now() + (initialSeconds * 1000);
        setIsTimeExpired(initialSeconds <= 0);

        setStep('exam');
      }
    } catch (err) {
      if (err.response?.status === 401) {
        // Generic failure message to prevent candidate enumeration
        setFormError('Invalid USN or student name. Please verify against college records.');
      } else if (err.response?.status === 403) {
        // Attempt expired/completed, attempt limit reached, or window closed:
        // Clear any stale cached session so it cannot mask the concluded state
        clearExamSession(quizId);
        setHasResumableSession(false);
        setFormError(err.response?.data?.message || 'Examination access restricted by policy.');
      } else if (err.response?.status === 404) {
        setFormError('Examination not found.');
      } else {
        setFormError(err.response?.data?.message || err.message || 'Unable to connect to examination engine.');
      }
    } finally {
      setVerifying(false);
    }
  };

  const handleSelectOption = (questionId, optionId) => {
    if (isTimeExpired || isTerminated) return;

    // Toggle behavior: selecting same option clears it; selecting another option switches it
    const currentChoice = selectedAnswers[questionId];
    const nextChoice = currentChoice === optionId ? null : optionId;

    setSelectedAnswers((prev) => {
      const copy = { ...prev };
      if (nextChoice === null) {
        delete copy[questionId];
      } else {
        copy[questionId] = nextChoice;
      }
      return copy;
    });

    if (autoSaveQueueRef.current) {
      autoSaveQueueRef.current.enqueue(questionId, nextChoice);
    }
  };

  const handleClearAnswer = (questionId) => {
    if (isTimeExpired || isTerminated) return;
    if (!selectedAnswers[questionId]) return;

    setSelectedAnswers((prev) => {
      const copy = { ...prev };
      delete copy[questionId];
      return copy;
    });

    if (autoSaveQueueRef.current) {
      autoSaveQueueRef.current.enqueue(questionId, null);
    }
  };

  const handleRetrySave = () => {
    if (isTimeExpired || isTerminated) return;
    const qList = questions && questions.length > 0 ? questions : sampleQuestions;
    const q = qList[currentQuestionIndex] || qList[0];
    const qId = q._id || q.id;
    if (qId && autoSaveQueueRef.current) {
      autoSaveQueueRef.current.enqueue(qId, selectedAnswers[qId] ?? null);
    }
  };

  const formatTimer = (seconds) => {
    const s = Math.max(0, Math.floor(seconds));
    const hrs = Math.floor(s / 3600);
    const mins = Math.floor((s % 3600) / 60);
    const secs = s % 60;
    if (hrs > 0) {
      return `${hrs.toString().padStart(2, '0')}:${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
    }
    return `${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
  };

  // ── 5. Single-Flight Submission & Bounded Polling Engine (Task 6) ───────────
  const handleSubmitExam = async (overrideToken = null) => {
    if (isSubmittingRef.current || isFinalizedRef.current) return;
    const tokenToUse = overrideToken || sessionToken;
    const currentAttemptId = attemptId;

    if (!currentAttemptId || !tokenToUse) {
      setSubmissionError('Active examination session token is missing. Please use identity recovery below.');
      setSubmissionState('recovery');
      setStep('submitting');
      return;
    }

    isSubmittingRef.current = true;
    setIsSubmitting(true);
    setIsTimeExpired(true);
    setSubmissionError(null);
    setSubmissionState('submitting');
    setStep('submitting');

    // Halt auto-save queue
    if (autoSaveQueueRef.current) {
      autoSaveQueueRef.current.stop('submitted');
    }
    setSaveStatus('cutoff');

    const startMs = Date.now();
    pollingStartMsRef.current = startMs;
    let cycles = 0;

    const executePoll = async () => {
      if (!isMountedRef.current) return;
      cycles += 1;
      setPollingCycle(cycles);

      const elapsedSeconds = (Date.now() - pollingStartMsRef.current) / 1000;
      // DUAL BOUNDARIES: Max 15 cycles AND Max 60 seconds
      if (cycles > 15 || elapsedSeconds > 60) {
        isSubmittingRef.current = false;
        if (!isMountedRef.current) return;
        setIsSubmitting(false);
        setSubmissionState('recovery');
        setSubmissionError(
          'Cryptographic finalization confirmation timed out (exceeded bounded limits). Your responses are safely recorded; check status or recover your receipt below.'
        );
        return;
      }

      try {
        const res = await examService.submitExam(currentAttemptId, tokenToUse);

        if (res && res.success && res.data) {
          await handleFinalizationSuccess(res.data);
          return;
        }
      } catch (err) {
        // HTTP 202: Backend finalization is in progress
        if (err.response?.status === 202 || err.response?.data?.pending) {
          if (!isMountedRef.current) return;
          setSubmissionState('polling');
          const delaySec = err.response?.data?.retryAfterSeconds || 2;
          pollingTimerRef.current = setTimeout(() => {
            if (isMountedRef.current) {
              executePoll();
            }
          }, delaySec * 1000);
          return;
        }

        // If status is 409 or attempt is already finalized, try immediate receipt query
        if (err.response?.status === 409) {
          const directReceipt = await tryDirectReceiptRetrieval(currentAttemptId, tokenToUse);
          if (directReceipt) return;
        }

        // Network failure or 5xx: Never abandon without recovery interface
        isSubmittingRef.current = false;
        if (!isMountedRef.current) return;
        setIsSubmitting(false);
        setSubmissionState('recovery');
        setSubmissionError(
          err.response?.data?.message || err.message || 'Network interruption during submission confirmation. Please check status or recover your receipt below.'
        );
      }
    };

    await executePoll();
  };

  const handleFinalizationSuccess = async (data) => {
    isFinalizedRef.current = true;
    isSubmittingRef.current = false;
    if (pollingTimerRef.current) {
      clearTimeout(pollingTimerRef.current);
      pollingTimerRef.current = null;
    }
    if (!isMountedRef.current) return;
    setIsSubmitting(false);

    const finalReceiptToken = data.receiptToken;
    setReceiptToken(finalReceiptToken);

    // CRITICAL INVARIANT (SEC-3):
    // Purge active session token strictly AFTER backend finalization is confirmed (HTTP 200).
    // Store receiptToken separately under ases_exam_${quizId}_receipt.
    clearExamSession(quizId);
    saveReceiptToken(quizId, {
      attemptId: data.attemptId,
      receiptToken: finalReceiptToken,
      receiptFingerprint: data.receiptFingerprint,
      submittedAt: data.submittedAt,
      studentName: studentName || data.studentName,
      usn: usn || data.usn,
    });

    // Fetch official verified receipt from backend
    try {
      const receiptRes = await examService.getReceipt(data.attemptId, finalReceiptToken);
      if (receiptRes && receiptRes.success && receiptRes.data) {
        setReceiptData(receiptRes.data);
      } else {
        setReceiptData({
          ...data,
          studentName: studentName || data.studentName,
          usn: usn || data.usn,
          quizTitle: quiz?.title || '',
          resultsReleased: false,
        });
      }
    } catch {
      setReceiptData({
        ...data,
        studentName: studentName || data.studentName,
        usn: usn || data.usn,
        quizTitle: quiz?.title || '',
        resultsReleased: false,
      });
    }

    setSubmissionState('finalized');
    setStep('submitted');
  };

  const tryDirectReceiptRetrieval = async (attId, token) => {
    try {
      const res = await examService.getReceipt(attId, token);
      if (res && res.success && res.data) {
        await handleFinalizationSuccess({ ...res.data, receiptToken: token });
        return true;
      }
    } catch {
      return false;
    }
    return false;
  };

  const handleManualStatusCheck = async () => {
    setIsCheckingStatus(true);
    setRecoveryError(null);

    const storedReceipt = loadReceiptToken(quizId);
    const tokenToTry = storedReceipt?.receiptToken || receiptToken || sessionToken;
    const attId = attemptId || storedReceipt?.attemptId;

    if (!attId || !tokenToTry) {
      setRecoveryError('No credential found for status check. Please use Zero-Token Identity Recovery below.');
      setIsCheckingStatus(false);
      return;
    }

    try {
      const res = await examService.getReceipt(attId, tokenToTry);
      if (res && res.success && res.data) {
        await handleFinalizationSuccess({ ...res.data, receiptToken: tokenToTry });
        return;
      }
    } catch (err) {
      if (err.response?.status === 409) {
        setRecoveryError('Examination attempt is still finalizing on server. Please try again in a few seconds.');
      } else {
        setRecoveryError(err.response?.data?.message || 'Finalization not yet confirmed. You may verify identity below.');
      }
    } finally {
      setIsCheckingStatus(false);
    }
  };

  const handleZeroTokenRecovery = async (e) => {
    e.preventDefault();
    if (!recoveryUsn.trim() || !recoveryName.trim() || !recoveryEmail.trim()) return;

    setIsRecovering(true);
    setRecoveryError(null);

    const attId = attemptId || loadReceiptToken(quizId)?.attemptId;
    if (!attId) {
      setRecoveryError('Examination attempt reference is missing.');
      setIsRecovering(false);
      return;
    }

    try {
      const res = await examService.recoverReceipt(attId, {
        usn: recoveryUsn.trim(),
        studentName: recoveryName.trim(),
        email: recoveryEmail.trim(),
      });

      if (res && res.success && res.data) {
        await handleFinalizationSuccess(res.data);
      }
    } catch (err) {
      if (err.response?.status === 429) {
        setRecoveryError(
          err.response?.data?.message || 'Too many failed recovery attempts. Rate limit enforced; please wait before retrying.'
        );
      } else if (err.response?.status === 401) {
        // Generic anti-enumeration error
        setRecoveryError('Invalid student verification credentials.');
      } else {
        setRecoveryError(err.response?.data?.message || 'Unable to recover examination receipt.');
      }
    } finally {
      setIsRecovering(false);
    }
  };

  const handleRefreshResults = async () => {
    const currentToken = receiptToken || loadReceiptToken(quizId)?.receiptToken;
    const currentAttemptId = attemptId || receiptData?.attemptId;
    if (!currentAttemptId || !currentToken) return;

    setIsRefreshingResults(true);
    try {
      const res = await examService.getReceipt(currentAttemptId, currentToken);
      if (res && res.success && res.data) {
        setReceiptData(res.data);
      }
    } catch {
      // Keep existing receipt data
    } finally {
      setIsRefreshingResults(false);
    }
  };

  // ── 1. LOADING STATE ────────────────────────────────────────────────────────
  if (loading) {
    return (
      <div style={{
        minHeight: '100vh',
        backgroundColor: 'var(--bg-cream)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '24px'
      }}>
        <div className="card-neo" style={{
          backgroundColor: '#FFFFFF',
          maxWidth: '480px',
          width: '100%',
          padding: '40px',
          textAlign: 'center'
        }}>
          <div style={{
            width: '48px',
            height: '48px',
            borderRadius: '12px',
            backgroundColor: 'var(--primary-cobalt)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            color: '#FFFFFF',
            margin: '0 auto 16px'
          }}>
            <Lock size={24} />
          </div>
          <h2 className="text-editorial-md" style={{ marginBottom: '8px' }}>Loading Assessment</h2>
          <p style={{ color: 'var(--muted-text)', fontSize: '0.88rem' }}>
            Connecting to QUIX Security Engine...
          </p>
        </div>
      </div>
    );
  }

  // ── 2. ACCESS RESTRICTED / NOT FOUND STATE ──────────────────────────────────
  if (quizError) {
    return (
      <div style={{
        minHeight: '100vh',
        backgroundColor: 'var(--bg-cream)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '24px'
      }}>
        <div className="card-neo" style={{
          backgroundColor: '#FFFFFF',
          maxWidth: '520px',
          width: '100%',
          padding: '40px',
          textAlign: 'center'
        }}>
          <div style={{
            width: '52px',
            height: '52px',
            borderRadius: '50%',
            backgroundColor: '#FFF1F0',
            border: '2px solid #FF4D4F',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            color: '#CF1322',
            margin: '0 auto 16px'
          }}>
            <AlertCircle size={28} />
          </div>
          <div className="badge-pill badge-pink" style={{ marginBottom: '12px' }}>
            ACCESS RESTRICTED
          </div>
          <h1 className="text-editorial-md" style={{ fontSize: '1.5rem', marginBottom: '10px' }}>
            Examination Unavailable
          </h1>
          <p style={{ color: 'var(--muted-text)', fontSize: '0.9rem', marginBottom: '24px', lineHeight: 1.5 }}>
            {quizError}
          </p>
          <button
            onClick={() => navigate('/login')}
            className="btn-neo btn-cobalt"
            style={{ padding: '10px 24px' }}
          >
            Return to Portal
          </button>
        </div>
      </div>
    );
  }

  // ── 3. STEP: JOIN / RESUME EXAM ─────────────────────────────────────────────
  if (step === 'join') {
    const isUpcoming = quiz?.isUpcoming && !hasResumableSession;
    const isClosed = quiz?.isClosed && !hasResumableSession;

    return (
      <div style={{
        minHeight: '100vh',
        backgroundColor: 'var(--bg-cream)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '24px'
      }}>
        <div className="card-neo" style={{
          backgroundColor: '#FFFFFF',
          maxWidth: '580px',
          width: '100%',
          padding: '40px'
        }}>
          {/* Top Stamp & Availability Status */}
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '20px' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              <div style={{
                width: '36px',
                height: '36px',
                borderRadius: '10px',
                backgroundColor: 'var(--primary-cobalt)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                color: '#FFFFFF'
              }}>
                <Lock size={18} />
              </div>
              <span style={{ fontFamily: 'var(--font-display)', fontWeight: 800, fontSize: '1.1rem' }}>
                QUIX PROCTOR
              </span>
            </div>

            {hasResumableSession ? (
              <span className="badge-pill badge-mint">
                <RotateCcw size={14} /> ACTIVE SESSION FOUND
              </span>
            ) : isUpcoming ? (
              <span className="badge-pill badge-yellow">
                <Calendar size={14} /> UPCOMING ASSESSMENT
              </span>
            ) : isClosed ? (
              <span className="badge-pill badge-pink">
                EXAMINATION CONCLUDED
              </span>
            ) : (
              <span className="badge-pill badge-yellow">
                ISOLATED EXAM SESSION
              </span>
            )}
          </div>

          <h1 className="text-editorial-lg" style={{ fontSize: '1.9rem', marginBottom: '8px' }}>
            {quiz?.title || 'Examination Access'}
          </h1>

          {/* Assessment Meta Pills */}
          <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap', marginBottom: '20px' }}>
            <span style={{ fontSize: '0.82rem', fontWeight: 700, color: 'var(--muted-text)', backgroundColor: 'var(--bg-cream)', padding: '4px 10px', borderRadius: '8px', border: '1px solid var(--border-subtle)' }}>
              ⏱️ Duration: {quiz?.duration || 0} mins
            </span>
            <span style={{ fontSize: '0.82rem', fontWeight: 700, color: 'var(--muted-text)', backgroundColor: 'var(--bg-cream)', padding: '4px 10px', borderRadius: '8px', border: '1px solid var(--border-subtle)' }}>
              📝 Questions: {quiz?.questionsPerStudent || quiz?.questionCount || 0}
            </span>
            <span style={{ fontSize: '0.82rem', fontWeight: 700, color: 'var(--muted-text)', backgroundColor: 'var(--bg-cream)', padding: '4px 10px', borderRadius: '8px', border: '1px solid var(--border-subtle)' }}>
              ⭐ Total Marks: {quiz?.totalMarks || 0}
            </span>
          </div>

          {quiz?.description && (
            <p style={{ color: 'var(--muted-text)', fontSize: '0.88rem', marginBottom: '20px', lineHeight: 1.4 }}>
              {quiz.description}
            </p>
          )}

          {/* Resumption Banner */}
          {hasResumableSession && (
            <div style={{
              backgroundColor: '#F6FFED',
              border: '2px solid #B7EB8F',
              borderRadius: '14px',
              padding: '14px 16px',
              marginBottom: '20px',
              fontSize: '0.86rem',
              color: '#389E0D',
              display: 'flex',
              alignItems: 'center',
              gap: '10px'
            }}>
              <RotateCcw size={18} style={{ flexShrink: 0 }} />
              <div>
                <strong>Active Attempt Detected:</strong> Your existing question order and previously saved responses will be automatically restored.
              </div>
            </div>
          )}

          {/* Form Error Banner */}
          {formError && (
            <div style={{
              backgroundColor: '#FFF1F0',
              border: '2px solid #FF4D4F',
              borderRadius: '12px',
              padding: '12px 16px',
              display: 'flex',
              alignItems: 'center',
              gap: '10px',
              color: '#CF1322',
              fontSize: '0.86rem',
              fontWeight: 600,
              marginBottom: '20px'
            }}>
              <AlertCircle size={18} style={{ flexShrink: 0 }} />
              <span>{formError}</span>
            </div>
          )}

          {/* Schedule Warnings if outside active window */}
          {isUpcoming && (
            <div style={{
              backgroundColor: '#FFFBE6',
              border: '2px solid #FFE58F',
              borderRadius: '12px',
              padding: '12px 16px',
              color: '#D48806',
              fontSize: '0.86rem',
              marginBottom: '20px',
              lineHeight: 1.4
            }}>
              <strong>Scheduled Examination:</strong> This assessment will open at {new Date(quiz.startTime).toLocaleString()}.
            </div>
          )}

          {isClosed && (
            <div style={{
              backgroundColor: '#FFF1F0',
              border: '2px solid #FF4D4F',
              borderRadius: '12px',
              padding: '12px 16px',
              color: '#CF1322',
              fontSize: '0.86rem',
              marginBottom: '20px',
              lineHeight: 1.4
            }}>
              <strong>Examination Closed:</strong> The scheduled submission window concluded on {new Date(quiz.endTime).toLocaleString()}.
            </div>
          )}

          <form onSubmit={handleStartExam} style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
            <div>
              <label style={{ display: 'block', fontSize: '0.82rem', fontWeight: 700, textTransform: 'uppercase', marginBottom: '6px' }}>
                Full Legal Name *
              </label>
              <input
                type="text"
                required
                placeholder="e.g. Maya Lin"
                value={studentName}
                onChange={(e) => setStudentName(e.target.value)}
                className="input-neo"
                disabled={verifying}
              />
            </div>

            <div>
              <label style={{ display: 'block', fontSize: '0.82rem', fontWeight: 700, textTransform: 'uppercase', marginBottom: '6px' }}>
                University Seat Number (USN) *
              </label>
              <input
                type="text"
                required
                placeholder="e.g. 1MS21CS042"
                value={usn}
                onChange={(e) => setUsn(e.target.value.toUpperCase())}
                className="input-neo"
                disabled={verifying}
              />
            </div>

            {/* Honor Code & Fullscreen Accordion */}
            <div style={{
              backgroundColor: 'var(--bg-cream)',
              border: '2px solid var(--border-dark)',
              borderRadius: '14px',
              padding: '16px',
              marginTop: '4px'
            }}>
              <label style={{ display: 'flex', alignItems: 'flex-start', gap: '10px', cursor: 'pointer', fontSize: '0.85rem', fontWeight: 600 }}>
                <input
                  type="checkbox"
                  required
                  checked={agreed}
                  onChange={(e) => setAgreed(e.target.checked)}
                  disabled={verifying}
                  style={{ width: '18px', height: '18px', accentColor: 'var(--primary-cobalt)', marginTop: '2px' }}
                />
                <span>
                  I understand this examination is proctored. Browser window focus, tab switching, and fullscreen state are continuously monitored. Questions and options are cryptographically randomized for my session, and focus interruptions will be logged for instructor review. Audio, video, and screen recordings are not captured.
                </span>
              </label>
            </div>

            <button
              type="submit"
              disabled={!studentName.trim() || !usn.trim() || !agreed || verifying || (isUpcoming && !hasResumableSession)}
              className="btn-neo btn-cobalt"
              style={{ width: '100%', padding: '14px', fontSize: '1rem', marginTop: '10px' }}
            >
              <Maximize2 size={18} />
              <span>
                {verifying
                  ? 'Verifying Identity & Launching...'
                  : hasResumableSession
                  ? 'Enter Fullscreen & Resume Exam'
                  : 'Enter Fullscreen & Begin Exam'}
              </span>
            </button>
          </form>
        </div>
      </div>
    );
  }

  // ── 4. STEP: ATTEND EXAM (DISTRACTION FREE) ──────────────────────────────────
  if (step === 'exam') {
    const qList = questions && questions.length > 0 ? questions : sampleQuestions;
    const q = qList[currentQuestionIndex] || qList[0];
    const qId = (q._id || q.id).toString();
    const qText = q.questionText || q.text;
    const qMarks = q.marks || 1;
    const qOptions = q.options || [];
    const totalQuestions = qList.length;
    const answeredCount = Object.keys(selectedAnswers).length;

    return (
      <div style={{ minHeight: '100vh', backgroundColor: 'var(--bg-cream)', display: 'flex', flexDirection: 'column' }}>
        {/* Top Proctor Bar */}
        <header style={{
          backgroundColor: '#FFFFFF',
          borderBottom: '2px solid var(--border-dark)',
          padding: '16px 32px',
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          boxShadow: 'var(--shadow-neo-sm)'
        }}>
          <div>
            <div style={{ fontSize: '0.78rem', fontWeight: 800, textTransform: 'uppercase', color: 'var(--muted-text)', letterSpacing: '0.04em' }}>
              Candidate: <strong>{studentName}</strong> ({usn})
            </div>
            <div style={{ fontFamily: 'var(--font-display)', fontWeight: 800, fontSize: '1.2rem' }}>
              {quiz?.title || 'Examination In Progress'}
            </div>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: '16px' }}>
            {/* Auto-Save Status Pill */}
            {saveStatus === 'saving' && (
              <div className="badge-pill badge-yellow" style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                <RefreshCw size={14} className="animate-spin" />
                <span>Saving...</span>
              </div>
            )}
            {saveStatus === 'saved' && (
              <div className="badge-pill badge-mint" style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                <Check size={14} />
                <span>Saved</span>
              </div>
            )}
            {saveStatus === 'retrying' && (
              <div className="badge-pill badge-yellow" style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                <AlertTriangle size={14} />
                <span>Reconnecting... ({retriesLeft} left)</span>
              </div>
            )}
            {saveStatus === 'error' && (
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                <div className="badge-pill badge-pink" style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                  <AlertCircle size={14} />
                  <span>Save Failed</span>
                </div>
                <button
                  onClick={handleRetrySave}
                  className="btn-neo btn-white"
                  style={{ padding: '4px 10px', fontSize: '0.78rem' }}
                >
                  Retry
                </button>
              </div>
            )}
            {isTerminated ? (
              <div className="badge-pill badge-pink" style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                <ShieldAlert size={14} />
                <span>Proctor Terminated</span>
              </div>
            ) : saveStatus === 'cutoff' ? (
              <div className="badge-pill badge-pink" style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                <Lock size={14} />
                <span>Answer Editing Closed</span>
              </div>
            ) : null}

            {/* Focus interruption telemetry badge */}
            {tabSwitchCount > 0 && (
              <div style={{
                display: 'flex',
                alignItems: 'center',
                gap: '6px',
                backgroundColor: '#FFF7E6',
                border: '1.5px solid #FFA940',
                color: '#D46B08',
                padding: '6px 14px',
                borderRadius: '999px',
                fontSize: '0.78rem',
                fontWeight: 700
              }}>
                <ShieldAlert size={16} />
                <span>{tabSwitchCount} Focus Interruption{tabSwitchCount > 1 ? 's' : ''} Logged</span>
              </div>
            )}

            {/* Countdown Clock (Drift-Corrected Pill) */}
            <div style={{
              display: 'flex',
              alignItems: 'center',
              gap: '8px',
              backgroundColor: (isTimeExpired || isTerminated)
                ? '#4B5563'
                : timeLeft <= 60
                ? '#DC2626'
                : timeLeft <= 300
                ? '#D97706'
                : 'var(--primary-cobalt)',
              color: '#FFFFFF',
              padding: '8px 20px',
              borderRadius: '999px',
              fontFamily: 'var(--font-display)',
              fontWeight: 800,
              fontSize: '1.2rem',
              boxShadow: 'var(--shadow-neo-sm)',
              border: '2px solid var(--border-dark)',
              transition: 'background-color 0.3s ease'
            }}>
              <Clock size={20} />
              <span>{isTerminated ? '00:00' : formatTimer(timeLeft)}</span>
            </div>
          </div>
        </header>

        {/* Question Canvas */}
        <main style={{ flex: 1, padding: '36px 24px', maxWidth: '860px', margin: '0 auto', width: '100%' }}>
          {/* Proctoring Termination Alert Banner */}
          {isTerminated && (
            <div className="card-neo" style={{
              backgroundColor: '#FEF2F2',
              border: '3px solid #DC2626',
              borderRadius: '16px',
              padding: '24px',
              marginBottom: '24px',
              boxShadow: 'var(--shadow-neo)'
            }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '14px', marginBottom: '12px' }}>
                <div style={{
                  width: '42px',
                  height: '42px',
                  borderRadius: '10px',
                  backgroundColor: '#DC2626',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  color: '#FFFFFF',
                  flexShrink: 0
                }}>
                  <ShieldAlert size={24} />
                </div>
                <div>
                  <h2 style={{ fontSize: '1.2rem', fontWeight: 800, color: '#991B1B', margin: 0 }}>
                    EXAMINATION TERMINATED BY PROCTOR
                  </h2>
                  <span style={{ fontSize: '0.84rem', color: '#7F1D1D', fontWeight: 600 }}>
                    Security Engine Policy Enforcement
                  </span>
                </div>
              </div>
              <p style={{ color: '#991B1B', fontSize: '0.92rem', marginBottom: '16px', lineHeight: 1.5 }}>
                {terminationReason || 'Examination terminated due to exceeding maximum allowed malpractice violations.'} All answer selections have been locked. Responses recorded prior to termination remain securely recorded.
              </p>
              <div style={{
                backgroundColor: '#FFFFFF',
                border: '1.5px solid #FCA5A5',
                borderRadius: '8px',
                padding: '12px 16px',
                fontSize: '0.84rem',
                color: '#4B5563'
              }}>
                <strong>Session Notice:</strong> Your examination session credentials remain safely retained in session storage for cryptographic receipt and status verification.
              </div>
            </div>
          )}

          {/* Non-punitive Focus Interruption Warning Toast / Banner */}
          {warningMessage && !isTerminated && (
            <div className="card-neo" style={{
              backgroundColor: '#FFFBEB',
              border: '2px solid #F59E0B',
              borderRadius: '12px',
              padding: '12px 18px',
              marginBottom: '20px',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: '12px'
            }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                <ShieldAlert size={20} color="#D97706" style={{ flexShrink: 0 }} />
                <span style={{ fontSize: '0.88rem', fontWeight: 600, color: '#92400E' }}>
                  {warningMessage}
                </span>
              </div>
              <button
                type="button"
                onClick={() => setWarningMessage(null)}
                style={{
                  background: 'none',
                  border: 'none',
                  cursor: 'pointer',
                  fontWeight: 800,
                  fontSize: '1.2rem',
                  color: '#92400E',
                  padding: '0 4px',
                  lineHeight: 1
                }}
                aria-label="Dismiss warning"
              >
                &times;
              </button>
            </div>
          )}

          {/* Fullscreen Exited Prompt */}
          {isFullscreenExited && !isTerminated && (
            <div style={{
              backgroundColor: '#EFF6FF',
              border: '2px solid #3B82F6',
              borderRadius: '12px',
              padding: '12px 18px',
              marginBottom: '20px',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: '12px'
            }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                <Maximize2 size={18} color="#1D4ED8" />
                <span style={{ fontSize: '0.86rem', fontWeight: 600, color: '#1E40AF' }}>
                  Fullscreen mode recommended. Return to fullscreen to maintain focus.
                </span>
              </div>
              <button
                type="button"
                onClick={() => {
                  if (document.documentElement.requestFullscreen) {
                    document.documentElement.requestFullscreen().catch(() => {});
                  }
                }}
                className="btn-neo btn-white"
                style={{ padding: '6px 12px', fontSize: '0.8rem' }}
              >
                Re-enter Fullscreen
              </button>
            </div>
          )}

          {/* Time Expired Notice Banner */}
          {isTimeExpired && !isTerminated && (
            <div style={{
              backgroundColor: '#FFF1F0',
              border: '2px solid #FF4D4F',
              borderRadius: '12px',
              padding: '14px 18px',
              color: '#CF1322',
              fontSize: '0.88rem',
              fontWeight: 700,
              marginBottom: '20px',
              display: 'flex',
              alignItems: 'center',
              gap: '12px'
            }}>
              <Lock size={20} style={{ flexShrink: 0 }} />
              <span>
                Examination time has expired (00:00). Answer editing is closed. Please submit your final examination responses within the 60-second transmission grace window.
              </span>
            </div>
          )}

          {/* Progress Bar & Counter */}
          <div style={{ marginBottom: '20px' }}>
            <div style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              marginBottom: '8px',
              fontSize: '0.84rem',
              fontWeight: 700,
              color: 'var(--muted-text)'
            }}>
              <span>Progress: {answeredCount} of {totalQuestions} answered ({totalQuestions > 0 ? Math.round((answeredCount / totalQuestions) * 100) : 0}%)</span>
              <span>Question {currentQuestionIndex + 1} of {totalQuestions}</span>
            </div>
            <div style={{ height: '8px', backgroundColor: '#E5E7EB', borderRadius: '999px', overflow: 'hidden', border: '1.5px solid var(--border-dark)' }}>
              <div style={{
                height: '100%',
                width: `${totalQuestions > 0 ? (answeredCount / totalQuestions) * 100 : 0}%`,
                backgroundColor: 'var(--primary-cobalt)',
                transition: 'width 0.3s ease'
              }} />
            </div>
          </div>

          {/* Question Palette (Quick Jump Grid) */}
          <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', marginBottom: '24px' }}>
            {qList.map((quest, idx) => {
              const questId = (quest._id || quest.id).toString();
              const isAnswered = Boolean(selectedAnswers[questId]);
              const isCurrent = idx === currentQuestionIndex;

              return (
                <button
                  key={questId}
                  onClick={() => setCurrentQuestionIndex(idx)}
                  style={{
                    width: '40px',
                    height: '40px',
                    borderRadius: '10px',
                    border: isCurrent ? '2.5px solid var(--border-dark)' : '1.5px solid var(--border-dark)',
                    backgroundColor: isCurrent
                      ? 'var(--accent-yellow)'
                      : isAnswered
                      ? 'var(--primary-cobalt)'
                      : '#FFFFFF',
                    color: isCurrent
                      ? 'var(--dark-text)'
                      : isAnswered
                      ? '#FFFFFF'
                      : 'var(--dark-text)',
                    fontWeight: 800,
                    fontSize: '0.88rem',
                    cursor: 'pointer',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    boxShadow: isCurrent ? 'var(--shadow-neo-sm)' : 'none',
                    transform: isCurrent ? 'translate(-1px, -1px)' : 'none',
                    transition: 'all 0.15s ease'
                  }}
                  title={`Question ${idx + 1}: ${isAnswered ? 'Answered' : 'Unanswered'}`}
                >
                  {idx + 1}
                </button>
              );
            })}
          </div>

          {/* Question Meta */}
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px' }}>
            <span className="badge-pill badge-yellow">
              QUESTION {currentQuestionIndex + 1} OF {totalQuestions}
            </span>
            <span style={{ fontSize: '0.85rem', fontWeight: 700, color: 'var(--muted-text)' }}>
              Worth {qMarks} Mark{qMarks > 1 ? 's' : ''}
            </span>
          </div>

          {/* Question Box */}
          <div className="card-neo" style={{ backgroundColor: '#FFFFFF', padding: '36px', marginBottom: '24px' }}>
            <h2 style={{
              fontSize: '1.3rem',
              fontWeight: 700,
              lineHeight: 1.5,
              color: 'var(--dark-text)',
              marginBottom: '28px'
            }}>
              {qText}
            </h2>

            {/* Options */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
              {qOptions.map((opt, idx) => {
                const optId = (opt.optionId || opt.id).toString();
                const optText = opt.text;
                const isSelected = selectedAnswers[qId] === optId;
                const letter = String.fromCharCode(65 + idx);

                return (
                  <button
                    key={optId}
                    disabled={isTimeExpired || isTerminated}
                    onClick={() => handleSelectOption(qId, optId)}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: '16px',
                      padding: '16px 20px',
                      borderRadius: '16px',
                      border: '2px solid var(--border-dark)',
                      backgroundColor: isSelected ? 'var(--primary-cobalt)' : '#FFFFFF',
                      color: isSelected ? '#FFFFFF' : 'var(--dark-text)',
                      textAlign: 'left',
                      fontSize: '0.98rem',
                      fontWeight: 600,
                      cursor: (isTimeExpired || isTerminated) ? 'not-allowed' : 'pointer',
                      opacity: (isTimeExpired || isTerminated) && !isSelected ? 0.65 : 1,
                      transition: 'all 0.15s ease',
                      boxShadow: isSelected ? 'var(--shadow-neo)' : 'none',
                      transform: isSelected ? 'translate(-2px, -2px)' : 'none'
                    }}
                  >
                    <div style={{
                      width: '32px',
                      height: '32px',
                      borderRadius: '50%',
                      backgroundColor: isSelected ? 'rgba(255,255,255,0.2)' : 'var(--bg-cream)',
                      border: '1.5px solid currentColor',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      fontWeight: 800,
                      fontSize: '0.85rem',
                      flexShrink: 0
                    }}>
                      {letter}
                    </div>
                    <span>{optText}</span>
                  </button>
                );
              })}
            </div>

            {/* Clear Choice Action */}
            {selectedAnswers[qId] && !isTimeExpired && !isTerminated && (
              <div style={{ marginTop: '20px', display: 'flex', justifyContent: 'flex-end' }}>
                <button
                  type="button"
                  onClick={() => handleClearAnswer(qId)}
                  style={{
                    background: 'none',
                    border: 'none',
                    color: 'var(--muted-text)',
                    fontSize: '0.82rem',
                    fontWeight: 600,
                    cursor: 'pointer',
                    textDecoration: 'underline'
                  }}
                >
                  Clear Selection
                </button>
              </div>
            )}
          </div>

          {/* Navigation Controls */}
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <button
              disabled={currentQuestionIndex === 0}
              onClick={() => setCurrentQuestionIndex((prev) => prev - 1)}
              className="btn-neo btn-white"
            >
              &larr; Previous Question
            </button>

            <div style={{ display: 'flex', gap: '12px' }}>
              {currentQuestionIndex < totalQuestions - 1 && (
                <button
                  onClick={() => setCurrentQuestionIndex((prev) => prev + 1)}
                  className="btn-neo btn-cobalt"
                >
                  <span>Next Question</span>
                  <ArrowRight size={18} />
                </button>
              )}

              <button
                disabled={isSubmitting}
                onClick={() => {
                  if (isTerminated || window.confirm('Ready to submit your examination final responses?')) {
                    handleSubmitExam();
                  }
                }}
                className={`btn-neo ${isTerminated ? 'btn-white' : 'btn-yellow'}`}
                style={{
                  padding: '12px 28px',
                  fontSize: '1rem',
                  cursor: isSubmitting ? 'not-allowed' : 'pointer',
                  opacity: isSubmitting ? 0.7 : 1
                }}
              >
                <span>{isSubmitting ? 'Submitting...' : isTerminated ? 'View Audit Receipt' : 'Submit Final Exam'}</span>
                <CheckCircle2 size={18} />
              </button>
            </div>
          </div>
        </main>
      </div>
    );
  }

  // ── 5. STEP: SUBMITTING / POLLING / RECOVERY VIEW (Task 6) ───────────────────
  if (step === 'submitting') {
    return (
      <div style={{
        minHeight: '100vh',
        backgroundColor: 'var(--bg-cream)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '24px'
      }}>
        <div className="card-neo" style={{
          backgroundColor: '#FFFFFF',
          maxWidth: '560px',
          width: '100%',
          padding: '40px',
          textAlign: 'center'
        }}>
          {submissionState === 'submitting' || submissionState === 'polling' ? (
            <div>
              <div style={{
                width: '64px',
                height: '64px',
                borderRadius: '16px',
                backgroundColor: 'var(--primary-cobalt)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                color: '#FFFFFF',
                margin: '0 auto 20px',
                boxShadow: 'var(--shadow-neo)'
              }}>
                <RefreshCw size={32} className="animate-spin" />
              </div>

              <div className="badge-pill badge-yellow" style={{ marginBottom: '12px' }}>
                {submissionState === 'polling' ? 'FINALIZATION IN PROGRESS' : 'SEALING RESPONSES'}
              </div>

              <h2 className="text-editorial-lg" style={{ fontSize: '1.6rem', marginBottom: '12px' }}>
                {submissionState === 'polling' ? 'Finalizing Cryptographic Audit' : 'Submitting Final Examination'}
              </h2>

              <p style={{ color: 'var(--muted-text)', fontSize: '0.92rem', marginBottom: '24px', lineHeight: 1.5 }}>
                Your responses have been locked and submitted to the evaluation engine. Finalizing immutable cryptographic signature...
              </p>

              {pollingCycle > 0 && (
                <div style={{
                  backgroundColor: 'var(--bg-cream)',
                  border: '1.5px solid var(--border-subtle)',
                  borderRadius: '12px',
                  padding: '12px 16px',
                  fontSize: '0.84rem',
                  fontWeight: 600,
                  color: 'var(--dark-text)'
                }}>
                  Verification Cycle {pollingCycle} of 15 (Polling bounded safety enforced)
                </div>
              )}
            </div>
          ) : (
            /* Recovery State */
            <div style={{ textAlign: 'left' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '12px', marginBottom: '16px' }}>
                <div style={{
                  width: '44px',
                  height: '44px',
                  borderRadius: '12px',
                  backgroundColor: '#FFF7E6',
                  border: '2px solid #FFA940',
                  color: '#D46B08',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  flexShrink: 0
                }}>
                  <AlertTriangle size={24} />
                </div>
                <div>
                  <h2 style={{ fontSize: '1.3rem', fontWeight: 800, margin: 0, color: 'var(--dark-text)' }}>
                    Submission Confirmation Recovery
                  </h2>
                  <span style={{ fontSize: '0.82rem', color: 'var(--muted-text)', fontWeight: 600 }}>
                    Responses Safely Recorded in Database
                  </span>
                </div>
              </div>

              {submissionError && (
                <div style={{
                  backgroundColor: '#FFF1F0',
                  border: '1.5px solid #FF4D4F',
                  borderRadius: '10px',
                  padding: '12px 14px',
                  color: '#CF1322',
                  fontSize: '0.85rem',
                  marginBottom: '20px',
                  lineHeight: 1.4
                }}>
                  {submissionError}
                </div>
              )}

              <p style={{ fontSize: '0.88rem', color: 'var(--dark-text)', lineHeight: 1.5, marginBottom: '20px' }}>
                Your exam answers are safely recorded. Final confirmation response took longer than expected. You can check the finalization status or verify your identity to view the official receipt.
              </p>

              {/* Mechanism A: Manual Status Check */}
              <div style={{
                backgroundColor: 'var(--bg-cream)',
                border: '2px solid var(--border-dark)',
                borderRadius: '12px',
                padding: '16px',
                marginBottom: '20px'
              }}>
                <h4 style={{ fontSize: '0.92rem', fontWeight: 800, marginBottom: '6px' }}>
                  A. Check Finalization Status
                </h4>
                <p style={{ fontSize: '0.82rem', color: 'var(--muted-text)', marginBottom: '12px' }}>
                  Query server to check if background evaluation and cryptographic signature have finished.
                </p>
                <button
                  type="button"
                  disabled={isCheckingStatus}
                  onClick={handleManualStatusCheck}
                  className="btn-neo btn-cobalt"
                  style={{ width: '100%', padding: '10px', fontSize: '0.9rem' }}
                >
                  <RefreshCw size={16} />
                  <span>{isCheckingStatus ? 'Checking Status...' : 'Check Finalization Status'}</span>
                </button>
              </div>

              {/* Divider */}
              <div style={{
                textAlign: 'center',
                margin: '16px 0',
                position: 'relative',
                fontSize: '0.78rem',
                fontWeight: 700,
                color: 'var(--muted-text)'
              }}>
                <span>OR VERIFY IDENTITY TO RECOVER</span>
              </div>

              {/* Mechanism B: Zero-Token Identity Recovery */}
              <form onSubmit={handleZeroTokenRecovery} style={{
                backgroundColor: '#FFFFFF',
                border: '2px solid var(--border-dark)',
                borderRadius: '12px',
                padding: '16px'
              }}>
                <h4 style={{ fontSize: '0.92rem', fontWeight: 800, marginBottom: '6px' }}>
                  B. Zero-Token Identity Recovery
                </h4>
                <p style={{ fontSize: '0.82rem', color: 'var(--muted-text)', marginBottom: '12px' }}>
                  Enter your registered institutional identity triad to view your receipt.
                </p>

                {recoveryError && (
                  <div style={{
                    backgroundColor: '#FFF1F0',
                    border: '1px solid #FF4D4F',
                    borderRadius: '8px',
                    padding: '8px 12px',
                    color: '#CF1322',
                    fontSize: '0.82rem',
                    marginBottom: '12px'
                  }}>
                    {recoveryError}
                  </div>
                )}

                <div style={{ display: 'flex', flexDirection: 'column', gap: '10px', marginBottom: '12px' }}>
                  <input
                    type="text"
                    required
                    placeholder="Full Legal Name (e.g. Maya Lin)"
                    value={recoveryName}
                    onChange={(e) => setRecoveryName(e.target.value)}
                    className="input-neo"
                    style={{ padding: '8px 12px', fontSize: '0.88rem' }}
                    disabled={isRecovering}
                  />
                  <input
                    type="text"
                    required
                    placeholder="USN (e.g. 1MS21CS042)"
                    value={recoveryUsn}
                    onChange={(e) => setRecoveryUsn(e.target.value.toUpperCase())}
                    className="input-neo"
                    style={{ padding: '8px 12px', fontSize: '0.88rem' }}
                    disabled={isRecovering}
                  />
                  <input
                    type="email"
                    required
                    placeholder="Registered Email (e.g. maya@student.college.edu)"
                    value={recoveryEmail}
                    onChange={(e) => setRecoveryEmail(e.target.value)}
                    className="input-neo"
                    style={{ padding: '8px 12px', fontSize: '0.88rem' }}
                    disabled={isRecovering}
                  />
                </div>

                <button
                  type="submit"
                  disabled={isRecovering || !recoveryName.trim() || !recoveryUsn.trim() || !recoveryEmail.trim()}
                  className="btn-neo btn-yellow"
                  style={{ width: '100%', padding: '10px', fontSize: '0.9rem' }}
                >
                  <Key size={16} />
                  <span>{isRecovering ? 'Recovering Receipt...' : 'Recover Cryptographic Receipt'}</span>
                </button>
              </form>
            </div>
          )}
        </div>
      </div>
    );
  }

  // ── 6. STEP: CRYPTOGRAPHIC SUBMISSION CONFIRMATION RECEIPT (Task 6) ──────────
  const displayStudentName = receiptData?.studentName || studentName;
  const displayUsn = receiptData?.usn || usn;
  const displayQuizTitle = receiptData?.quizTitle || quiz?.title || 'Examination';
  const displayAttemptNum = receiptData?.attemptNumber || 1;
  const displaySubmittedAt = receiptData?.submittedAt
    ? new Date(receiptData.submittedAt).toLocaleString()
    : new Date().toLocaleString();
  const displayStatus = receiptData?.status === 'terminated-malpractice'
    ? 'TERMINATED-MALPRACTICE'
    : 'COMPLETED';
  const displayFingerprint = receiptData?.receiptFingerprint || 'PENDING-FINALIZATION';
  const isResultsReleased = Boolean(receiptData?.resultsReleased);

  return (
    <div style={{
      minHeight: '100vh',
      backgroundColor: 'var(--bg-cream)',
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'center',
      padding: '24px'
    }}>
      <div className="card-neo" style={{
        backgroundColor: '#FFFFFF',
        maxWidth: '600px',
        width: '100%',
        padding: '40px',
        textAlign: 'center'
      }}>
        <div style={{
          width: '68px',
          height: '68px',
          borderRadius: '50%',
          backgroundColor: displayStatus === 'TERMINATED-MALPRACTICE' ? '#FEF2F2' : 'var(--accent-mint)',
          border: '2px solid var(--border-dark)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          color: displayStatus === 'TERMINATED-MALPRACTICE' ? '#DC2626' : '#0B683B',
          margin: '0 auto 16px',
          boxShadow: 'var(--shadow-neo)'
        }}>
          {displayStatus === 'TERMINATED-MALPRACTICE' ? (
            <ShieldAlert size={36} />
          ) : (
            <CheckCircle2 size={36} />
          )}
        </div>

        <div className={`badge-pill ${displayStatus === 'TERMINATED-MALPRACTICE' ? 'badge-pink' : 'badge-mint'}`} style={{ marginBottom: '10px' }}>
          {displayStatus === 'TERMINATED-MALPRACTICE' ? 'PROCTOR TERMINATED AUDIT RECEIPT' : 'OFFICIAL SUBMISSION RECEIPT'}
        </div>

        <h1 className="text-editorial-lg" style={{ fontSize: '1.8rem', marginBottom: '8px' }}>
          {displayStatus === 'TERMINATED-MALPRACTICE' ? 'Exam Closed by Policy' : 'Exam Finalized & Verified'}
        </h1>
        <p style={{ color: 'var(--muted-text)', fontSize: '0.88rem', marginBottom: '24px', lineHeight: 1.5 }}>
          Responses for <strong>{displayStudentName}</strong> ({displayUsn}) are cryptographically sealed in the institutional ledger.
        </p>

        {/* Cryptographic Receipt Box */}
        <div style={{
          backgroundColor: 'var(--bg-cream)',
          border: '2px solid var(--border-dark)',
          borderRadius: '16px',
          padding: '20px',
          textAlign: 'left',
          marginBottom: '20px',
          fontSize: '0.86rem'
        }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '8px' }}>
            <span style={{ color: 'var(--muted-text)' }}>Examination:</span>
            <strong>{displayQuizTitle}</strong>
          </div>
          <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '8px' }}>
            <span style={{ color: 'var(--muted-text)' }}>Attempt Reference:</span>
            <strong>Attempt #{displayAttemptNum}</strong>
          </div>
          <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '8px' }}>
            <span style={{ color: 'var(--muted-text)' }}>Submission Timestamp:</span>
            <strong>{displaySubmittedAt}</strong>
          </div>
          <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '8px' }}>
            <span style={{ color: 'var(--muted-text)' }}>Status:</span>
            <strong style={{ color: displayStatus === 'TERMINATED-MALPRACTICE' ? '#DC2626' : '#0B683B' }}>
              {displayStatus}
            </strong>
          </div>
          <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '8px' }}>
            <span style={{ color: 'var(--muted-text)' }}>Focus Events Logged:</span>
            <strong style={{ color: tabSwitchCount > 0 ? '#D46B08' : '#0B683B' }}>
              {tabSwitchCount} recorded (for instructor review)
            </strong>
          </div>
          <div style={{ borderTop: '1px dashed var(--border-subtle)', paddingTop: '10px', marginTop: '10px' }}>
            <span style={{ color: 'var(--muted-text)', fontSize: '0.78rem', display: 'flex', alignItems: 'center', gap: '6px' }}>
              <Key size={12} />
              <span>Cryptographic Receipt Fingerprint (HMAC-SHA256):</span>
            </span>
            <div style={{
              fontFamily: 'monospace',
              fontSize: '0.76rem',
              wordBreak: 'break-all',
              marginTop: '4px',
              backgroundColor: '#FFFFFF',
              border: '1px solid var(--border-subtle)',
              borderRadius: '6px',
              padding: '6px 10px',
              color: 'var(--dark-text)',
              fontWeight: 600
            }}>
              {displayFingerprint}
            </div>
          </div>
        </div>

        {/* Delayed Result Release Box */}
        {isResultsReleased ? (
          <div style={{
            backgroundColor: '#F6FFED',
            border: '2px solid #52C41A',
            borderRadius: '16px',
            padding: '20px',
            textAlign: 'left',
            marginBottom: '24px'
          }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px', color: '#237804', fontWeight: 800, fontSize: '0.92rem', marginBottom: '10px' }}>
              <CheckCheck size={18} />
              <span>Official Score Released by Faculty</span>
            </div>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '6px' }}>
              <span style={{ fontSize: '0.9rem', color: '#389E0D' }}>Marks Awarded:</span>
              <strong style={{ fontSize: '1.2rem', color: '#135200' }}>
                {receiptData.result?.score} / {receiptData.result?.totalMarksPossible}
              </strong>
            </div>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span style={{ fontSize: '0.9rem', color: '#389E0D' }}>Percentage:</span>
              <strong style={{ fontSize: '1.2rem', color: '#135200' }}>
                {receiptData.result?.percentage}%
              </strong>
            </div>
          </div>
        ) : (
          <div style={{
            backgroundColor: '#FFFBE6',
            border: '2px solid #FFE58F',
            borderRadius: '16px',
            padding: '16px 20px',
            textAlign: 'left',
            marginBottom: '24px'
          }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px', color: '#D48806', fontWeight: 800, fontSize: '0.88rem', marginBottom: '6px' }}>
              <Lock size={16} />
              <span>Results Pending Faculty Release</span>
            </div>
            <p style={{ fontSize: '0.82rem', color: '#874D00', marginBottom: '12px', lineHeight: 1.4 }}>
              Individual scores and percentages are quarantined by institutional policy until officially published by the instructor.
            </p>
            <button
              type="button"
              disabled={isRefreshingResults}
              onClick={handleRefreshResults}
              className="btn-neo btn-white"
              style={{ padding: '6px 14px', fontSize: '0.8rem', display: 'flex', alignItems: 'center', gap: '6px' }}
            >
              <RefreshCw size={14} className={isRefreshingResults ? 'animate-spin' : ''} />
              <span>{isRefreshingResults ? 'Checking...' : 'Check for Released Marks'}</span>
            </button>
          </div>
        )}

        <button
          onClick={() => navigate('/login')}
          className="btn-neo btn-cobalt"
          style={{ width: '100%', padding: '12px', fontSize: '0.95rem' }}
        >
          Return to Portal
        </button>
      </div>
    </div>
  );
}
