import React, { useState, useEffect, useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Layers,
  Search,
  ExternalLink,
  AlertCircle,
  FileQuestion,
  Upload,
  X
} from 'lucide-react';
import FacultySidebar from '../../components/FacultySidebar';
import QBankImporter from '../../components/QBankImporter';
import { quizService } from '../../services/api';

export default function QuestionBank() {
  const navigate = useNavigate();
  const [quizzes, setQuizzes] = useState([]);
  const [questions, setQuestions] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const [selectedQuizId, setSelectedQuizId] = useState('all');
  const [typeFilter, setTypeFilter] = useState('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [isImportModalOpen, setIsImportModalOpen] = useState(false);
  const [importTargetQuizId, setImportTargetQuizId] = useState('');

  const loadQuestionBank = useCallback(async () => {
    try {
      setLoading(true);
      setError('');
      const quizRes = await quizService.getQuizzes({ limit: 100 });
      const quizList = quizRes?.data || [];
      setQuizzes(quizList);
      if (quizList.length > 0 && !importTargetQuizId) {
        const firstEditable = quizList.find((q) => q.status !== 'archived') || quizList[0];
        setImportTargetQuizId(firstEditable._id);
      }

      if (quizList.length === 0) {
        setQuestions([]);
        return;
      }

      const results = await Promise.all(
        quizList.map(async (q) => {
          try {
            const qRes = await quizService.getQuestions(q._id);
            const items = qRes?.questions || [];
            return items.map((item) => ({
              ...item,
              quizId: q._id,
              quizTitle: q.title,
              quizStatus: q.status,
            }));
          } catch {
            return [];
          }
        })
      );

      setQuestions(results.flat());
    } catch (err) {
      setError(err.response?.data?.message || 'Failed to load question bank.');
    } finally {
      setLoading(false);
    }
  }, [importTargetQuizId]);

  useEffect(() => {
    loadQuestionBank();
  }, [loadQuestionBank]);

  const filteredQuestions = questions.filter((q) => {
    const matchesQuiz = selectedQuizId === 'all' || q.quizId === selectedQuizId;
    const qType = q.questionType || q.type || 'multiple-choice';
    const matchesType = typeFilter === 'all' || qType === typeFilter;
    const text = (q.questionText || q.text || '').toLowerCase();
    const matchesSearch = !searchQuery.trim() || text.includes(searchQuery.trim().toLowerCase());
    return matchesQuiz && matchesType && matchesSearch;
  });

  const totalMarks = filteredQuestions.reduce((sum, q) => sum + (Number(q.marks) || 0), 0);
  const quizzesWithQuestions = new Set(questions.map((q) => q.quizId)).size;

  return (
    <div style={{ display: 'flex', minHeight: '100vh', backgroundColor: 'var(--bg-cream)' }}>
      <FacultySidebar />

      <main style={{ flex: 1, padding: '24px 32px 48px 24px', maxWidth: '1360px', overflowY: 'auto' }}>
        {/* Header */}
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-end', flexWrap: 'wrap', gap: '16px', marginBottom: '24px' }}>
          <div>
            <div className="badge-pill badge-lavender" style={{ marginBottom: '8px' }}>
              CENTRALIZED REPOSITORY
            </div>
            <h1 className="text-editorial-lg" style={{ fontSize: '2rem', color: 'var(--dark-text)' }}>
              Faculty Question Bank
            </h1>
            <p style={{ color: 'var(--muted-text)', fontSize: '0.92rem' }}>
              Browse, filter, and audit questions across all assessments you manage.
            </p>
          </div>
          <button
            type="button"
            onClick={() => setIsImportModalOpen(true)}
            disabled={quizzes.length === 0}
            className="btn-neo btn-cobalt"
            style={{ padding: '10px 18px', fontSize: '0.86rem' }}
          >
            <Upload size={16} /> Import QBank File
          </button>
        </div>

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

        {/* Metrics */}
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: '20px', marginBottom: '28px' }}>
          <div className="card-neo" style={{ padding: '20px', backgroundColor: '#FFFFFF' }}>
            <div style={{ fontSize: '0.8rem', fontWeight: 700, textTransform: 'uppercase', color: 'var(--muted-text)' }}>
              Total Questions
            </div>
            <div className="text-editorial-lg" style={{ fontSize: '2.2rem', marginTop: '4px' }}>
              {filteredQuestions.length}
            </div>
            <div style={{ fontSize: '0.78rem', color: 'var(--muted-text)', marginTop: '4px' }}>
              Matching active filters
            </div>
          </div>

          <div className="card-neo" style={{ padding: '20px', backgroundColor: '#FFFFFF' }}>
            <div style={{ fontSize: '0.8rem', fontWeight: 700, textTransform: 'uppercase', color: 'var(--muted-text)' }}>
              Assessments Populated
            </div>
            <div className="text-editorial-lg" style={{ fontSize: '2.2rem', color: 'var(--primary-cobalt)', marginTop: '4px' }}>
              {quizzesWithQuestions}
            </div>
            <div style={{ fontSize: '0.78rem', color: 'var(--muted-text)', marginTop: '4px' }}>
              Of {quizzes.length} total quiz{quizzes.length === 1 ? '' : 'zes'}
            </div>
          </div>

          <div className="card-neo" style={{ padding: '20px', backgroundColor: '#FFFFFF' }}>
            <div style={{ fontSize: '0.8rem', fontWeight: 700, textTransform: 'uppercase', color: 'var(--muted-text)' }}>
              Pool Marks Sum
            </div>
            <div className="text-editorial-lg" style={{ fontSize: '2.2rem', color: '#0B683B', marginTop: '4px' }}>
              {totalMarks}
            </div>
            <div style={{ fontSize: '0.78rem', color: 'var(--muted-text)', marginTop: '4px' }}>
              Combined marks across listed items
            </div>
          </div>
        </div>

        {/* Main Container */}
        <div className="card-neo" style={{ backgroundColor: '#FFFFFF', padding: '28px' }}>
          {/* Controls */}
          <div style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            flexWrap: 'wrap',
            gap: '12px',
            marginBottom: '24px',
            paddingBottom: '18px',
            borderBottom: '2px solid var(--border-subtle)'
          }}>
            <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap', alignItems: 'center' }}>
              <select
                value={selectedQuizId}
                onChange={(e) => setSelectedQuizId(e.target.value)}
                className="input-neo"
                style={{ width: 'auto', minWidth: '240px', padding: '8px 14px', fontSize: '0.85rem' }}
              >
                <option value="all">All Quizzes ({quizzes.length})</option>
                {quizzes.map((q) => (
                  <option key={q._id} value={q._id}>{q.title}</option>
                ))}
              </select>

              <select
                value={typeFilter}
                onChange={(e) => setTypeFilter(e.target.value)}
                className="input-neo"
                style={{ width: 'auto', padding: '8px 14px', fontSize: '0.85rem' }}
              >
                <option value="all">All Types</option>
                <option value="multiple-choice">Multiple Choice</option>
                <option value="true-false">True / False</option>
              </select>
            </div>

            <div style={{ position: 'relative', minWidth: '240px' }}>
              <input
                type="text"
                placeholder="Search question text..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="input-neo"
                style={{ paddingLeft: '36px', paddingTop: '8px', paddingBottom: '8px', fontSize: '0.85rem' }}
              />
              <Search size={15} style={{ position: 'absolute', left: '12px', top: '50%', transform: 'translateY(-50%)', color: 'var(--light-muted)' }} />
            </div>
          </div>

          {/* Content */}
          {loading ? (
            <div style={{ textAlign: 'center', padding: '56px 20px', color: 'var(--muted-text)', fontWeight: 600 }}>
              Loading faculty question repository...
            </div>
          ) : quizzes.length === 0 ? (
            <div style={{
              textAlign: 'center',
              padding: '48px 20px',
              backgroundColor: 'var(--bg-cream)',
              borderRadius: '16px',
              border: '2px dashed var(--border-dark)'
            }}>
              <Layers size={40} style={{ color: 'var(--muted-text)', marginBottom: '10px' }} />
              <h4 style={{ fontFamily: 'var(--font-display)', fontSize: '1.2rem', marginBottom: '4px' }}>No Quizzes Found</h4>
              <p style={{ fontSize: '0.85rem', color: 'var(--muted-text)', marginBottom: '16px' }}>
                Create a quiz first, then add questions to populate your Question Bank.
              </p>
              <button onClick={() => navigate('/faculty/quizzes')} className="btn-neo btn-cobalt">
                Go to My Quizzes
              </button>
            </div>
          ) : filteredQuestions.length === 0 ? (
            <div style={{
              textAlign: 'center',
              padding: '48px 20px',
              backgroundColor: 'var(--bg-cream)',
              borderRadius: '16px',
              border: '2px dashed var(--border-dark)'
            }}>
              <FileQuestion size={40} style={{ color: 'var(--muted-text)', marginBottom: '10px' }} />
              <h4 style={{ fontFamily: 'var(--font-display)', fontSize: '1.2rem', marginBottom: '4px' }}>No Questions Found</h4>
              <p style={{ fontSize: '0.85rem', color: 'var(--muted-text)' }}>
                {searchQuery || selectedQuizId !== 'all' || typeFilter !== 'all'
                  ? 'No questions match the current filters.'
                  : 'Open any quiz in Quiz Management to add questions.'}
              </p>
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
              {filteredQuestions.map((q, idx) => {
                const qType = q.questionType || q.type || 'multiple-choice';
                return (
                  <div
                    key={q._id || idx}
                    className="card-neo"
                    style={{ padding: '18px 22px', backgroundColor: 'var(--bg-cream)' }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '10px', marginBottom: '10px' }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                        <span className="badge-pill badge-yellow" style={{ fontSize: '0.7rem' }}>
                          {qType === 'true-false' ? 'TRUE/FALSE' : 'MCQ'}
                        </span>
                        <span className="badge-pill badge-pink" style={{ fontSize: '0.7rem' }}>
                          {q.quizTitle}
                        </span>
                        <span style={{ fontSize: '0.8rem', fontWeight: 800, color: 'var(--primary-cobalt)' }}>
                          {q.marks} Mark{q.marks > 1 ? 's' : ''}
                        </span>
                      </div>

                      <button
                        onClick={() => navigate(`/faculty/quizzes/${q.quizId}/edit`)}
                        className="btn-neo btn-white"
                        style={{ padding: '5px 12px', fontSize: '0.78rem' }}
                      >
                        <ExternalLink size={13} /> Open Quiz Editor
                      </button>
                    </div>

                    <div style={{ fontWeight: 700, fontSize: '1rem', marginBottom: '12px', lineHeight: 1.4 }}>
                      {q.questionText || q.text}
                    </div>

                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: '8px' }}>
                      {(q.options || []).map((opt, oIdx) => {
                        const optKey = opt.optionId || opt.id || `opt_${oIdx + 1}`;
                        const isCorrect = q.correctOptionId === optKey;
                        return (
                          <div
                            key={optKey}
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              gap: '8px',
                              padding: '7px 10px',
                              borderRadius: '10px',
                              border: isCorrect ? '2px solid #0B683B' : '1px solid var(--border-subtle)',
                              backgroundColor: isCorrect ? '#E8F5E9' : '#FFFFFF',
                              fontSize: '0.84rem',
                              fontWeight: isCorrect ? 700 : 500,
                              color: isCorrect ? '#0B683B' : 'var(--dark-text)'
                            }}
                          >
                            <span style={{ fontWeight: 800, fontSize: '0.74rem' }}>
                              {isCorrect ? '✓' : optKey.replace('opt_', '')}
                            </span>
                            <span>{opt.text}</span>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </main>

      {isImportModalOpen && (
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
            width: '100%',
            maxWidth: '720px',
            maxHeight: '90vh',
            overflowY: 'auto',
            padding: '28px',
            position: 'relative'
          }}>
            <button
              type="button"
              onClick={() => setIsImportModalOpen(false)}
              style={{
                position: 'absolute',
                top: '18px',
                right: '18px',
                width: '34px',
                height: '34px',
                borderRadius: '50%',
                border: '2px solid var(--border-dark)',
                backgroundColor: 'var(--bg-cream)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                cursor: 'pointer'
              }}
            >
              <X size={16} />
            </button>

            <div className="badge-pill badge-lavender" style={{ marginBottom: '8px' }}>
              QBANK FILE IMPORT
            </div>
            <h2 className="text-editorial-md" style={{ fontSize: '1.4rem', marginBottom: '6px' }}>
              Import Questions from CSV, JSON, or PDF
            </h2>
            <p style={{ fontSize: '0.84rem', color: 'var(--muted-text)', marginBottom: '16px' }}>
              Choose a target assessment and upload a .csv, .json, or .pdf question bank file.
            </p>

            <div style={{ marginBottom: '16px' }}>
              <label style={{ display: 'block', fontSize: '0.8rem', fontWeight: 700, textTransform: 'uppercase', marginBottom: '6px' }}>
                Target Assessment *
              </label>
              <select
                value={importTargetQuizId}
                onChange={(e) => setImportTargetQuizId(e.target.value)}
                className="input-neo"
                style={{ width: '100%' }}
              >
                {quizzes.map((q) => (
                  <option key={q._id} value={q._id}>
                    {q.title} ({q.status})
                  </option>
                ))}
              </select>
            </div>

            <QBankImporter
              quizId={importTargetQuizId}
              onSuccess={() => {
                loadQuestionBank();
              }}
            />
          </div>
        </div>
      )}
    </div>
  );
}
