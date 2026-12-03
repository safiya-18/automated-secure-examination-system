import React, { useState, useEffect, useCallback } from 'react';
import {
  BarChart3,
  Search,
  CheckCircle2,
  Clock,
  ShieldAlert,
  Eye,
  X,
  AlertTriangle,
  AlertCircle,
  Send
} from 'lucide-react';
import FacultySidebar from '../../components/FacultySidebar';
import { quizService, resultsService } from '../../services/api';

function getStatusBadgeClass(status) {
  if (status === 'completed') return 'badge-mint';
  if (status === 'terminated-malpractice') return 'badge-pink';
  if (status === 'expired') return 'badge-yellow';
  return 'badge-lavender';
}

function formatStatusLabel(sub) {
  if (sub.status === 'completed') {
    if (sub.submissionReason === 'time-expired' || sub.submissionReason === 'auto-submit') {
      return 'AUTO-SUBMITTED';
    }
    return 'COMPLETED';
  }
  return (sub.status || 'unknown').replace(/-/g, ' ').toUpperCase();
}

export default function QuizResults() {
  const [quizzes, setQuizzes] = useState([]);
  const [selectedQuizId, setSelectedQuizId] = useState('');
  const [submissions, setSubmissions] = useState([]);
  const [summary, setSummary] = useState(null);
  const [quizTitle, setQuizTitle] = useState('');
  const [resultsReleased, setResultsReleased] = useState(false);
  const [releasing, setReleasing] = useState(false);

  const [loadingQuizzes, setLoadingQuizzes] = useState(true);
  const [loadingResults, setLoadingResults] = useState(false);
  const [error, setError] = useState(null);

  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');

  // Attempt detail modal
  const [selectedSubmission, setSelectedSubmission] = useState(null);
  const [attemptDetails, setAttemptDetails] = useState(null);
  const [loadingDetails, setLoadingDetails] = useState(false);

  // Load quizzes owned by faculty (or all for admin)
  useEffect(() => {
    const loadQuizzes = async () => {
      try {
        setLoadingQuizzes(true);
        setError(null);
        const quizRes = await quizService.getQuizzes({ limit: 100 });
        const list = quizRes?.data || [];
        setQuizzes(list);
        if (list.length > 0) {
          setSelectedQuizId(list[0]._id);
        } else {
          setSelectedQuizId('');
          setSubmissions([]);
          setSummary(null);
        }
      } catch (err) {
        setError(err.response?.data?.message || 'Failed to load quizzes from server.');
        setQuizzes([]);
      } finally {
        setLoadingQuizzes(false);
      }
    };
    loadQuizzes();
  }, []);

  // Load live results & analytics whenever selectedQuizId, statusFilter, or searchQuery changes
  const fetchResults = useCallback(async () => {
    if (!selectedQuizId) {
      setSubmissions([]);
      setSummary(null);
      setQuizTitle('');
      setResultsReleased(false);
      return;
    }

    try {
      setLoadingResults(true);
      setError(null);
      const params = { limit: 100 };
      if (statusFilter !== 'all') params.status = statusFilter;
      if (searchQuery.trim()) params.search = searchQuery.trim();

      const res = await resultsService.getQuizResults(selectedQuizId, params);
      const payload = res?.data;
      if (payload) {
        setSubmissions(payload.submissions || []);
        setSummary(payload.summary || null);
        setQuizTitle(payload.quizTitle || '');
        setResultsReleased(Boolean(payload.resultsReleased));
      } else {
        setSubmissions([]);
        setSummary(null);
      }
    } catch (err) {
      setError(err.response?.data?.message || 'Failed to load assessment results.');
      setSubmissions([]);
      setSummary(null);
    } finally {
      setLoadingResults(false);
    }
  }, [selectedQuizId, statusFilter, searchQuery]);

  useEffect(() => {
    fetchResults();
  }, [fetchResults]);

  const handleOpenAudit = async (sub) => {
    setSelectedSubmission(sub);
    setAttemptDetails(null);
    try {
      setLoadingDetails(true);
      const res = await resultsService.getAttemptDetails(selectedQuizId, sub._id);
      if (res?.data) {
        setAttemptDetails(res.data);
      }
    } catch (err) {
      console.error('Failed to load attempt audit details:', err);
    } finally {
      setLoadingDetails(false);
    }
  };

  const handleReleaseResults = async () => {
    if (!selectedQuizId || resultsReleased || releasing) return;
    try {
      setReleasing(true);
      await resultsService.releaseQuizResults(selectedQuizId);
      setResultsReleased(true);
    } catch (err) {
      setError(err.response?.data?.message || 'Failed to release assessment results.');
    } finally {
      setReleasing(false);
    }
  };

  // Authoritative cohort metrics from backend summary (never fabricated)
  const totalParticipants = summary?.totalParticipants ?? 0;
  const completedCount = summary?.completedCount ?? 0;
  const avgPercentage = completedCount > 0 ? summary.averagePercentage : null;
  const cleanFocusRate =
    totalParticipants > 0
      ? `${Math.round(((summary?.cleanFocusCount ?? 0) / totalParticipants) * 100)}%`
      : '—';

  const isLoading = loadingQuizzes || loadingResults;

  return (
    <div style={{ display: 'flex', minHeight: '100vh', backgroundColor: 'var(--bg-cream)' }}>
      <FacultySidebar />

      <main style={{ flex: 1, padding: '24px 32px 48px 24px', maxWidth: '1360px', overflowY: 'auto' }}>

        {/* Top Header */}
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-end', flexWrap: 'wrap', gap: '16px', marginBottom: '24px' }}>
          <div>
            <div className="badge-pill badge-yellow" style={{ marginBottom: '8px' }}>
              ACADEMIC AUDIT & EVALUATION
            </div>
            <h1 className="text-editorial-lg" style={{ fontSize: '2rem', color: 'var(--dark-text)' }}>
              Assessment Submissions & Focus Telemetry
            </h1>
            <p style={{ color: 'var(--muted-text)', fontSize: '0.92rem' }}>
              Review candidate grades, completion time windows, and unverified focus interruption audit logs.
            </p>
          </div>

          {selectedQuizId && (
            <button
              type="button"
              onClick={handleReleaseResults}
              disabled={resultsReleased || releasing || totalParticipants === 0}
              className={`btn-neo ${resultsReleased ? 'btn-white' : 'btn-cobalt'}`}
              style={{ padding: '10px 18px', fontSize: '0.85rem' }}
            >
              {resultsReleased ? (
                <>
                  <CheckCircle2 size={16} />
                  <span>Results Released</span>
                </>
              ) : (
                <>
                  <Send size={16} />
                  <span>{releasing ? 'Releasing...' : 'Release Results to Students'}</span>
                </>
              )}
            </button>
          )}
        </div>

        {/* Error Banner */}
        {error && (
          <div style={{
            display: 'flex',
            alignItems: 'center',
            gap: '10px',
            padding: '14px 18px',
            backgroundColor: '#FFEBEB',
            border: '2px solid #FF5252',
            borderRadius: '14px',
            color: '#D32F2F',
            fontSize: '0.88rem',
            fontWeight: 600,
            marginBottom: '24px'
          }}>
            <AlertCircle size={20} style={{ flexShrink: 0 }} />
            <span>{error}</span>
          </div>
        )}

        {/* Metric Cards Row */}
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: '20px', marginBottom: '28px' }}>
          <div className="card-neo" style={{ padding: '20px', backgroundColor: '#FFFFFF' }}>
            <div style={{ fontSize: '0.8rem', fontWeight: 700, textTransform: 'uppercase', color: 'var(--muted-text)' }}>
              Candidate Submissions
            </div>
            <div className="text-editorial-lg" style={{ fontSize: '2.2rem', marginTop: '4px' }}>
              {totalParticipants}
            </div>
            <div style={{ fontSize: '0.78rem', color: 'var(--muted-text)', marginTop: '4px' }}>
              {completedCount} finalized of {totalParticipants} recorded attempt{totalParticipants === 1 ? '' : 's'}
            </div>
          </div>

          <div className="card-neo" style={{ padding: '20px', backgroundColor: '#FFFFFF' }}>
            <div style={{ fontSize: '0.8rem', fontWeight: 700, textTransform: 'uppercase', color: 'var(--muted-text)' }}>
              Cohort Average Grade
            </div>
            <div className="text-editorial-lg" style={{ fontSize: '2.2rem', color: 'var(--primary-cobalt)', marginTop: '4px' }}>
              {avgPercentage !== null ? `${avgPercentage}%` : '—'}
            </div>
            <div style={{ fontSize: '0.78rem', color: 'var(--muted-text)', marginTop: '4px' }}>
              {completedCount > 0 ? `Mean score: ${summary.averageScore} pts` : 'No finalized attempts yet'}
            </div>
          </div>

          <div className="card-neo" style={{ padding: '20px', backgroundColor: '#FFFFFF' }}>
            <div style={{ fontSize: '0.8rem', fontWeight: 700, textTransform: 'uppercase', color: 'var(--muted-text)' }}>
              Zero-Interruption Rate
            </div>
            <div className="text-editorial-lg" style={{ fontSize: '2.2rem', color: '#0B683B', marginTop: '4px' }}>
              {cleanFocusRate}
            </div>
            <div style={{ fontSize: '0.78rem', color: 'var(--muted-text)', marginTop: '4px' }}>
              {totalParticipants > 0
                ? `${summary?.cleanFocusCount ?? 0} of ${totalParticipants} candidates with zero focus events`
                : 'No focus telemetry recorded yet'}
            </div>
          </div>
        </div>

        {/* Results Data Container */}
        <div className="card-neo" style={{ backgroundColor: '#FFFFFF', padding: '32px' }}>

          {/* Controls Bar */}
          <div style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            flexWrap: 'wrap',
            gap: '16px',
            marginBottom: '24px',
            paddingBottom: '20px',
            borderBottom: '2px solid var(--border-subtle)'
          }}>
            {/* Quiz Selector Dropdown */}
            <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
              <label style={{ fontSize: '0.82rem', fontWeight: 700, textTransform: 'uppercase' }}>Select Quiz:</label>
              <select
                value={selectedQuizId}
                onChange={(e) => setSelectedQuizId(e.target.value)}
                disabled={quizzes.length === 0}
                className="input-neo"
                style={{ width: 'auto', minWidth: '280px', padding: '8px 14px', fontSize: '0.85rem' }}
              >
                {quizzes.length === 0 ? (
                  <option value="">No quizzes available (0)</option>
                ) : (
                  quizzes.map((q) => (
                    <option key={q._id} value={q._id}>
                      {q.title}
                    </option>
                  ))
                )}
              </select>
            </div>

            {/* Status Filter & Search */}
            <div style={{ display: 'flex', gap: '10px', alignItems: 'center', flexWrap: 'wrap' }}>
              <select
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value)}
                disabled={!selectedQuizId}
                className="input-neo"
                style={{ width: 'auto', padding: '8px 14px', fontSize: '0.85rem' }}
              >
                <option value="all">All Statuses</option>
                <option value="completed">Completed</option>
                <option value="in-progress">In Progress</option>
                <option value="terminated-malpractice">Terminated (Proctor)</option>
                <option value="expired">Expired</option>
              </select>

              <div style={{ position: 'relative', minWidth: '220px' }}>
                <input
                  type="text"
                  placeholder="Search name or USN..."
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  disabled={!selectedQuizId}
                  className="input-neo"
                  style={{ paddingLeft: '36px', paddingRight: '12px', paddingTop: '8px', paddingBottom: '8px', fontSize: '0.85rem' }}
                />
                <Search size={15} style={{ position: 'absolute', left: '12px', top: '50%', transform: 'translateY(-50%)', color: 'var(--light-muted)' }} />
              </div>
            </div>
          </div>

          {/* Submissions Table */}
          {isLoading ? (
            <div style={{ textAlign: 'center', padding: '60px 20px', color: 'var(--muted-text)', fontWeight: 600 }}>
              Loading candidate examination records...
            </div>
          ) : quizzes.length === 0 ? (
            <div style={{
              textAlign: 'center',
              padding: '48px 20px',
              backgroundColor: 'var(--bg-cream)',
              borderRadius: '16px',
              border: '2px dashed var(--border-dark)'
            }}>
              <BarChart3 size={40} style={{ color: 'var(--muted-text)', marginBottom: '10px' }} />
              <h4 style={{ fontFamily: 'var(--font-display)', fontSize: '1.2rem', marginBottom: '4px' }}>No Quizzes Found</h4>
              <p style={{ fontSize: '0.85rem', color: 'var(--muted-text)' }}>
                Create and publish an assessment in the Quiz Management workspace to view student submissions and analytics.
              </p>
            </div>
          ) : submissions.length === 0 ? (
            <div style={{
              textAlign: 'center',
              padding: '48px 20px',
              backgroundColor: 'var(--bg-cream)',
              borderRadius: '16px',
              border: '2px dashed var(--border-dark)'
            }}>
              <BarChart3 size={40} style={{ color: 'var(--muted-text)', marginBottom: '10px' }} />
              <h4 style={{ fontFamily: 'var(--font-display)', fontSize: '1.2rem', marginBottom: '4px' }}>No Submissions Found</h4>
              <p style={{ fontSize: '0.85rem', color: 'var(--muted-text)' }}>
                {searchQuery || statusFilter !== 'all'
                  ? 'No candidates match the active search or status filter.'
                  : 'Candidate submissions will appear here once students attempt this assessment.'}
              </p>
            </div>
          ) : (
            <div style={{ overflowX: 'auto' }}>
              <table style={{ width: '100%', borderCollapse: 'collapse', textAlign: 'left' }}>
                <thead>
                  <tr style={{ borderBottom: '2px solid var(--border-dark)', backgroundColor: 'var(--bg-cream)' }}>
                    <th style={{ padding: '12px 16px', fontSize: '0.78rem', fontWeight: 800, textTransform: 'uppercase' }}>Candidate</th>
                    <th style={{ padding: '12px 16px', fontSize: '0.78rem', fontWeight: 800, textTransform: 'uppercase' }}>USN</th>
                    <th style={{ padding: '12px 16px', fontSize: '0.78rem', fontWeight: 800, textTransform: 'uppercase' }}>Score / Marks</th>
                    <th style={{ padding: '12px 16px', fontSize: '0.78rem', fontWeight: 800, textTransform: 'uppercase' }}>Status</th>
                    <th style={{ padding: '12px 16px', fontSize: '0.78rem', fontWeight: 800, textTransform: 'uppercase' }}>Duration</th>
                    <th style={{ padding: '12px 16px', fontSize: '0.78rem', fontWeight: 800, textTransform: 'uppercase' }}>Focus Telemetry</th>
                    <th style={{ padding: '12px 16px', fontSize: '0.78rem', fontWeight: 800, textTransform: 'uppercase' }}>Action</th>
                  </tr>
                </thead>
                <tbody>
                  {submissions.map((sub) => {
                    const totalEvents =
                      (sub.focusEvents?.tabSwitches || 0) +
                      (sub.focusEvents?.windowBlurs || 0) +
                      (sub.focusEvents?.fullscreenExits || 0) +
                      (sub.focusEvents?.other || 0);
                    return (
                      <tr
                        key={sub._id}
                        style={{ borderBottom: '1px solid var(--border-subtle)', transition: 'background 0.15s ease' }}
                        onMouseEnter={(e) => (e.currentTarget.style.backgroundColor = 'var(--bg-cream)')}
                        onMouseLeave={(e) => (e.currentTarget.style.backgroundColor = 'transparent')}
                      >
                        <td style={{ padding: '14px 16px', fontWeight: 700, fontSize: '0.9rem' }}>
                          {sub.studentName}
                        </td>
                        <td style={{ padding: '14px 16px', fontSize: '0.85rem' }}>
                          <span style={{ fontFamily: 'monospace', backgroundColor: '#F0ECE1', padding: '2px 6px', borderRadius: '4px' }}>
                            {sub.usn}
                          </span>
                        </td>
                        <td style={{ padding: '14px 16px' }}>
                          <div style={{ fontWeight: 800, fontSize: '0.92rem', color: 'var(--dark-text)' }}>
                            {sub.obtainedMarks} / {sub.totalMarksPossible} pts
                          </div>
                          <div style={{ fontSize: '0.75rem', color: sub.percentage >= 75 ? '#0B683B' : 'var(--muted-text)', fontWeight: 700 }}>
                            {sub.percentage}% Score
                          </div>
                        </td>
                        <td style={{ padding: '14px 16px' }}>
                          <span className={`badge-pill ${getStatusBadgeClass(sub.status)}`} style={{ fontSize: '0.7rem', padding: '2px 8px' }}>
                            {formatStatusLabel(sub)}
                          </span>
                        </td>
                        <td style={{ padding: '14px 16px', fontSize: '0.85rem', color: 'var(--muted-text)' }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
                            <Clock size={13} />
                            <span>{sub.durationTakenMinutes} mins</span>
                          </div>
                          <div style={{ fontSize: '0.72rem', color: 'var(--light-muted)', marginTop: '2px' }}>
                            {sub.submittedAt ? new Date(sub.submittedAt).toLocaleTimeString() : 'In progress'}
                          </div>
                        </td>
                        <td style={{ padding: '14px 16px' }}>
                          {totalEvents === 0 ? (
                            <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', fontSize: '0.78rem', color: '#0B683B', fontWeight: 700 }}>
                              <CheckCircle2 size={14} /> Clean Focus
                            </span>
                          ) : (
                            <span style={{
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: '6px',
                              padding: '2px 8px',
                              borderRadius: 'var(--radius-pill)',
                              backgroundColor: '#FFF7E6',
                              border: '1.5px solid #FFA940',
                              color: '#D46B08',
                              fontSize: '0.75rem',
                              fontWeight: 700
                            }}>
                              <ShieldAlert size={13} />
                              {totalEvents} Focus Event{totalEvents > 1 ? 's' : ''}
                            </span>
                          )}
                        </td>
                        <td style={{ padding: '14px 16px' }}>
                          <button
                            onClick={() => handleOpenAudit(sub)}
                            className="btn-neo btn-white"
                            style={{ padding: '4px 10px', fontSize: '0.75rem' }}
                          >
                            <Eye size={13} /> Audit Details
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}

        </div>

      </main>

      {/* ATTEMPT AUDIT DETAIL MODAL */}
      {selectedSubmission && (
        <div style={{
          position: 'fixed',
          inset: 0,
          backgroundColor: 'rgba(23, 23, 23, 0.65)',
          backdropFilter: 'blur(4px)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          zIndex: 1000,
          padding: '20px'
        }}>
          <div className="card-neo" style={{
            backgroundColor: '#FFFFFF',
            maxWidth: '640px',
            width: '100%',
            maxHeight: '90vh',
            overflowY: 'auto',
            padding: '36px',
            position: 'relative'
          }}>
            <button
              onClick={() => { setSelectedSubmission(null); setAttemptDetails(null); }}
              style={{ position: 'absolute', top: '18px', right: '18px', background: 'transparent', border: 'none', cursor: 'pointer' }}
            >
              <X size={20} />
            </button>

            <div className="badge-pill badge-pink" style={{ marginBottom: '8px' }}>
              ATTEMPT AUDIT TRAIL
            </div>
            <h3 className="text-editorial-md" style={{ fontSize: '1.5rem', marginBottom: '6px' }}>
              {selectedSubmission.studentName}
            </h3>
            <div style={{ fontSize: '0.85rem', color: 'var(--muted-text)', marginBottom: '20px' }}>
              USN: <strong>{selectedSubmission.usn}</strong> • Assessment: {quizTitle || 'Selected Quiz'}
            </div>

            {/* Score Pill */}
            <div style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              padding: '16px 20px',
              backgroundColor: 'var(--bg-cream)',
              borderRadius: '14px',
              border: '2px solid var(--border-dark)',
              marginBottom: '20px'
            }}>
              <div>
                <div style={{ fontSize: '0.75rem', fontWeight: 800, textTransform: 'uppercase', color: 'var(--muted-text)' }}>Final Score</div>
                <div style={{ fontSize: '1.6rem', fontWeight: 800, fontFamily: 'var(--font-display)', color: 'var(--primary-cobalt)' }}>
                  {selectedSubmission.obtainedMarks} / {selectedSubmission.totalMarksPossible} pts
                </div>
              </div>
              <div className="badge-pill badge-mint" style={{ fontSize: '0.9rem', padding: '6px 14px' }}>
                {selectedSubmission.percentage}% GRADE
              </div>
            </div>

            {/* Focus Telemetry Section */}
            <div style={{ marginBottom: '20px' }}>
              <div style={{ fontSize: '0.8rem', fontWeight: 800, textTransform: 'uppercase', marginBottom: '8px' }}>
                Proctor Focus Events (Academic Review Log)
              </div>
              <div style={{
                backgroundColor: '#FAFAFA',
                border: '1.5px solid var(--border-subtle)',
                borderRadius: '12px',
                padding: '14px',
                display: 'flex',
                flexDirection: 'column',
                gap: '8px',
                fontSize: '0.82rem'
              }}>
                <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                  <span style={{ color: 'var(--muted-text)' }}>Tab Switch Events:</span>
                  <strong>{attemptDetails?.telemetry?.summary?.tabSwitches ?? selectedSubmission.focusEvents?.tabSwitches ?? 0}</strong>
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                  <span style={{ color: 'var(--muted-text)' }}>Window Blur / Loss of Focus:</span>
                  <strong>{attemptDetails?.telemetry?.summary?.windowBlurs ?? selectedSubmission.focusEvents?.windowBlurs ?? 0}</strong>
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                  <span style={{ color: 'var(--muted-text)' }}>Fullscreen Window Exits:</span>
                  <strong>{attemptDetails?.telemetry?.summary?.fullscreenExits ?? selectedSubmission.focusEvents?.fullscreenExits ?? 0}</strong>
                </div>
              </div>
            </div>

            {/* Question-by-Question Audit Breakdown */}
            <div style={{ marginBottom: '20px' }}>
              <div style={{ fontSize: '0.8rem', fontWeight: 800, textTransform: 'uppercase', marginBottom: '8px' }}>
                Evaluated Responses
              </div>
              {loadingDetails ? (
                <div style={{ fontSize: '0.82rem', color: 'var(--muted-text)', padding: '12px 0' }}>
                  Loading question-by-question audit...
                </div>
              ) : attemptDetails?.questions?.length > 0 ? (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', maxHeight: '220px', overflowY: 'auto' }}>
                  {attemptDetails.questions.map((q, idx) => (
                    <div key={q.questionId || idx} style={{
                      padding: '10px 12px',
                      borderRadius: '10px',
                      border: '1.5px solid var(--border-subtle)',
                      backgroundColor: '#FFFFFF',
                      fontSize: '0.8rem'
                    }}>
                      <div style={{ fontWeight: 700, marginBottom: '4px' }}>
                        Q{idx + 1}. {q.questionText}
                      </div>
                      <div style={{ display: 'flex', justifyContent: 'space-between', color: 'var(--muted-text)' }}>
                        <span>Selected: <strong>{q.selectedOptionId || 'Unanswered'}</strong></span>
                        <span style={{ fontWeight: 700, color: q.isCorrect ? '#0B683B' : '#CF1322' }}>
                          {q.marksAwarded} / {q.marks || 0} pts
                        </span>
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                <div style={{ fontSize: '0.82rem', color: 'var(--muted-text)' }}>
                  No question responses recorded for this attempt.
                </div>
              )}
            </div>

            {/* Academic Policy Reminder (Security Requirement 6) */}
            <div style={{
              display: 'flex',
              alignItems: 'flex-start',
              gap: '10px',
              padding: '12px 14px',
              backgroundColor: '#FFFBE6',
              border: '1.5px solid #FFE58F',
              borderRadius: '10px',
              fontSize: '0.78rem',
              color: '#874D00',
              lineHeight: 1.4,
              marginBottom: '20px'
            }}>
              <AlertTriangle size={18} style={{ flexShrink: 0, marginTop: '2px' }} />
              <span>
                <strong>Academic Integrity Policy:</strong> Focus interruption records indicate that the browser window lost active state during the examination (e.g. system notifications or inadvertent clicking). They are provided for faculty review and are not automated evidence of academic dishonesty.
              </span>
            </div>

            <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
              <button
                onClick={() => { setSelectedSubmission(null); setAttemptDetails(null); }}
                className="btn-neo btn-dark"
                style={{ padding: '8px 18px', fontSize: '0.85rem' }}
              >
                Close Audit
              </button>
            </div>

          </div>
        </div>
      )}

    </div>
  );
}
