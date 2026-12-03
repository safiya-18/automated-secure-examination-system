import React, { useState, useRef } from 'react';
import {
  Upload,
  FileSpreadsheet,
  FileJson,
  FileText,
  Download,
  AlertCircle,
  CheckCircle2,
  X
} from 'lucide-react';
import { quizService } from '../services/api';
import { extractTextFromPdf, parseQuestionsFromPdfText } from '../utils/pdfQuestionParser';

const SAMPLE_CSV = `QuestionText,QuestionType,OptionA,OptionB,OptionC,OptionD,CorrectOptionId,Marks
"Which algorithm uses term numbers to detect obsolete leaders?",multiple-choice,Paxos,Raft,Two-Phase Commit,Gossip,opt_2,2
"Byzantine nodes can forge cryptographic digital signatures at will.",true-false,,,,,opt_2,1`;

const SAMPLE_JSON = [
  {
    questionText: 'Which consensus algorithm uses a randomized election timeout to elect leaders?',
    questionType: 'multiple-choice',
    marks: 2,
    options: [
      { optionId: 'opt_1', text: 'Paxos' },
      { optionId: 'opt_2', text: 'Raft' },
      { optionId: 'opt_3', text: 'Zab' },
      { optionId: 'opt_4', text: 'Chandy-Lamport' }
    ],
    correctOptionId: 'opt_2'
  },
  {
    questionText: 'Byzantine nodes can forge cryptographic digital signatures at will.',
    questionType: 'true-false',
    marks: 1,
    options: [
      { optionId: 'opt_1', text: 'True' },
      { optionId: 'opt_2', text: 'False' }
    ],
    correctOptionId: 'opt_2'
  }
];

function triggerDownload(filename, content, mimeType) {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
}

export default function QBankImporter({ quizId, onSuccess }) {
  const [format, setFormat] = useState('csv'); // 'csv' | 'json'
  const [content, setContent] = useState('');
  const [fileName, setFileName] = useState('');
  const [isDragging, setIsDragging] = useState(false);
  const [parsingPdf, setParsingPdf] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [pdfWarnings, setPdfWarnings] = useState([]);
  const [rowErrors, setRowErrors] = useState([]);
  const [successMsg, setSuccessMsg] = useState('');
  const fileInputRef = useRef(null);

  const loadFile = async (file) => {
    if (!file) return;
    setErrorMsg('');
    setPdfWarnings([]);
    setRowErrors([]);
    setSuccessMsg('');

    const lower = file.name.toLowerCase();
    if (!lower.endsWith('.csv') && !lower.endsWith('.json') && !lower.endsWith('.pdf')) {
      setErrorMsg('Unsupported file type. Please upload a .csv, .json, or .pdf file.');
      return;
    }

    setFileName(file.name);

    if (lower.endsWith('.pdf')) {
      try {
        setParsingPdf(true);
        const buffer = await file.arrayBuffer();
        const rawText = await extractTextFromPdf(buffer);
        const { questions, warnings } = parseQuestionsFromPdfText(rawText);
        setPdfWarnings(warnings || []);

        if (!questions || questions.length === 0) {
          setFormat('json');
          setContent('');
          setErrorMsg(
            'No structured questions found in this PDF. Format questions as: "1. Question? / A) ... / B) ... / Answer: B / Marks: 2".'
          );
          return;
        }

        setFormat('json');
        setContent(JSON.stringify(questions, null, 2));
        setSuccessMsg(`Extracted ${questions.length} question(s) from ${file.name}. Review below and click Import Question Batch.`);
      } catch (err) {
        setErrorMsg(`Failed to parse PDF: ${err.message || 'Unknown error'}`);
      } finally {
        setParsingPdf(false);
      }
      return;
    }

    const detectedFormat = lower.endsWith('.json') ? 'json' : 'csv';
    setFormat(detectedFormat);

    try {
      const text = await file.text();
      setContent(text);
    } catch {
      setErrorMsg('Failed to read the selected file.');
    }
  };

  const handleFileChange = (e) => {
    const file = e.target.files?.[0];
    if (file) loadFile(file);
    e.target.value = '';
  };

  const handleDrop = (e) => {
    e.preventDefault();
    setIsDragging(false);
    const file = e.dataTransfer.files?.[0];
    if (file) loadFile(file);
  };

  const handleClearFile = () => {
    setFileName('');
    setContent('');
    setErrorMsg('');
    setPdfWarnings([]);
    setRowErrors([]);
    setSuccessMsg('');
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    setErrorMsg('');
    setRowErrors([]);
    setSuccessMsg('');

    if (!quizId) {
      setErrorMsg('Please select a target quiz before importing.');
      return;
    }

    if (!content.trim()) {
      setErrorMsg('Please upload a .csv / .json file or paste question data.');
      return;
    }

    let payload;
    if (format === 'csv') {
      payload = { csv: content };
    } else {
      try {
        const parsed = JSON.parse(content);
        const questionsArray = Array.isArray(parsed) ? parsed : parsed?.questions;
        if (!Array.isArray(questionsArray) || questionsArray.length === 0) {
          setErrorMsg('JSON must be a non-empty array of questions (or { "questions": [...] }).');
          return;
        }
        payload = { questions: questionsArray };
      } catch (parseErr) {
        setErrorMsg(`Invalid JSON syntax: ${parseErr.message}`);
        return;
      }
    }

    try {
      setSubmitting(true);
      const res = await quizService.bulkImportQuestions(quizId, payload);
      const inserted = res?.insertedCount ?? 0;
      const skipped = res?.errorCount ?? 0;

      if (Array.isArray(res?.errors) && res.errors.length > 0) {
        setRowErrors(res.errors);
      }

      setSuccessMsg(
        skipped > 0
          ? `Imported ${inserted} question(s) (${skipped} row(s) skipped due to validation errors).`
          : `Successfully imported ${inserted} question(s)!`
      );
      setContent('');
      setFileName('');

      if (onSuccess) {
        onSuccess(res);
      }
    } catch (err) {
      const data = err.response?.data;
      setErrorMsg(data?.message || err.message || 'Bulk import failed.');
      if (Array.isArray(data?.errors) && data.errors.length > 0) {
        setRowErrors(data.errors);
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
      {/* Format Tabs + Template Actions */}
      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '10px' }}>
        <button
          type="button"
          onClick={() => setFormat('csv')}
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: '6px',
            padding: '7px 14px',
            borderRadius: 'var(--radius-pill)',
            fontWeight: 700,
            fontSize: '0.82rem',
            border: '1.5px solid var(--border-dark)',
            backgroundColor: format === 'csv' ? 'var(--border-dark)' : 'var(--bg-cream)',
            color: format === 'csv' ? '#FFFFFF' : 'var(--dark-text)',
            cursor: 'pointer'
          }}
        >
          <FileSpreadsheet size={15} /> CSV File / Text
        </button>

        <button
          type="button"
          onClick={() => setFormat('json')}
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: '6px',
            padding: '7px 14px',
            borderRadius: 'var(--radius-pill)',
            fontWeight: 700,
            fontSize: '0.82rem',
            border: '1.5px solid var(--border-dark)',
            backgroundColor: format === 'json' ? 'var(--border-dark)' : 'var(--bg-cream)',
            color: format === 'json' ? '#FFFFFF' : 'var(--dark-text)',
            cursor: 'pointer'
          }}
        >
          <FileJson size={15} /> JSON File / Text
        </button>

        <div style={{ marginLeft: 'auto', display: 'flex', flexWrap: 'wrap', gap: '10px', alignItems: 'center' }}>
          <button
            type="button"
            onClick={() =>
              format === 'csv'
                ? triggerDownload('quix-qbank-template.csv', SAMPLE_CSV, 'text/csv;charset=utf-8;')
                : triggerDownload('quix-qbank-template.json', JSON.stringify(SAMPLE_JSON, null, 2), 'application/json')
            }
            className="btn-neo btn-white"
            style={{ padding: '6px 12px', fontSize: '0.78rem' }}
          >
            <Download size={14} /> Download .{format.toUpperCase()} Template
          </button>

          <button
            type="button"
            onClick={() => {
              setErrorMsg('');
              setRowErrors([]);
              setFileName('');
              setContent(format === 'csv' ? SAMPLE_CSV : JSON.stringify(SAMPLE_JSON, null, 2));
            }}
            style={{
              background: 'none',
              border: 'none',
              color: 'var(--primary-cobalt)',
              fontWeight: 700,
              fontSize: '0.8rem',
              textDecoration: 'underline',
              cursor: 'pointer'
            }}
          >
            Insert Sample
          </button>
        </div>
      </div>

      {/* Drag & Drop File Upload Zone */}
      <div
        onDragOver={(e) => {
          e.preventDefault();
          setIsDragging(true);
        }}
        onDragLeave={() => setIsDragging(false)}
        onDrop={handleDrop}
        onClick={() => fileInputRef.current?.click()}
        role="button"
        tabIndex={0}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            fileInputRef.current?.click();
          }
        }}
        style={{
          border: `2px dashed ${isDragging ? 'var(--primary-cobalt)' : 'var(--border-dark)'}`,
          backgroundColor: isDragging ? '#EEF4FF' : 'var(--bg-cream)',
          borderRadius: '14px',
          padding: '20px',
          textAlign: 'center',
          cursor: 'pointer',
          transition: 'all 0.15s ease'
        }}
      >
        <input
          ref={fileInputRef}
          type="file"
          accept=".csv,.json,.pdf"
          onChange={handleFileChange}
          data-testid="qbank-file-input"
          style={{ display: 'none' }}
        />
        <Upload size={24} style={{ color: 'var(--primary-cobalt)', marginBottom: '6px' }} />
        <div style={{ fontWeight: 700, fontSize: '0.9rem', color: 'var(--dark-text)' }}>
          {parsingPdf
            ? `Extracting questions from ${fileName}...`
            : fileName
              ? `Loaded file: ${fileName}`
              : 'Drop a .CSV, .JSON, or .PDF QBank file here, or click to browse'}
        </div>
        <div style={{ fontSize: '0.78rem', color: 'var(--muted-text)', marginTop: '4px', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '6px', flexWrap: 'wrap' }}>
          <FileText size={13} />
          <span>Supports RFC-4180 CSV, JSON arrays, and numbered PDF question banks (1. Question / A) ... / Answer: A).</span>
        </div>
        {fileName && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              handleClearFile();
            }}
            style={{
              marginTop: '8px',
              display: 'inline-flex',
              alignItems: 'center',
              gap: '4px',
              background: '#FFFFFF',
              border: '1.5px solid var(--border-dark)',
              borderRadius: '999px',
              padding: '3px 10px',
              fontSize: '0.75rem',
              fontWeight: 700,
              cursor: 'pointer'
            }}
          >
            <X size={12} /> Clear File
          </button>
        )}
      </div>

      {/* Feedback Banners */}
      {successMsg && (
        <div style={{
          display: 'flex',
          alignItems: 'center',
          gap: '10px',
          padding: '12px 14px',
          backgroundColor: '#E8F8F0',
          border: '2px solid #0B683B',
          borderRadius: '12px',
          color: '#0B683B',
          fontSize: '0.85rem',
          fontWeight: 700
        }}>
          <CheckCircle2 size={18} style={{ flexShrink: 0 }} />
          <span>{successMsg}</span>
        </div>
      )}

      {errorMsg && (
        <div style={{
          display: 'flex',
          alignItems: 'center',
          gap: '10px',
          padding: '12px 14px',
          backgroundColor: '#FFEBEB',
          border: '2px solid #FF5252',
          borderRadius: '12px',
          color: '#D32F2F',
          fontSize: '0.85rem',
          fontWeight: 600
        }}>
          <AlertCircle size={18} style={{ flexShrink: 0 }} />
          <span>{errorMsg}</span>
        </div>
      )}

      {pdfWarnings.length > 0 && (
        <div style={{
          backgroundColor: '#FFF8E1',
          border: '2px solid #FFB300',
          borderRadius: '12px',
          padding: '10px 14px',
          fontSize: '0.8rem',
          color: '#7A4F01'
        }}>
          <div style={{ fontWeight: 800, marginBottom: '4px' }}>PDF Parsing Notes ({pdfWarnings.length}):</div>
          <ul style={{ margin: 0, paddingLeft: '18px' }}>
            {pdfWarnings.map((w, idx) => (
              <li key={idx}>{w}</li>
            ))}
          </ul>
        </div>
      )}

      {rowErrors.length > 0 && (
        <div style={{
          backgroundColor: '#FFF8E1',
          border: '2px solid #FFB300',
          borderRadius: '12px',
          padding: '12px 14px',
          maxHeight: '150px',
          overflowY: 'auto',
          fontSize: '0.8rem',
          color: '#7A4F01'
        }}>
          <div style={{ fontWeight: 800, marginBottom: '6px' }}>
            Row Validation Details ({rowErrors.length}):
          </div>
          <ul style={{ margin: 0, paddingLeft: '18px' }}>
            {rowErrors.map((err, idx) => (
              <li key={idx}>
                Row {err.row} ({err.field}): {err.message}
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* Editable Content Preview / Paste Box */}
      <form onSubmit={handleSubmit} style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
        <textarea
          rows={9}
          placeholder={
            format === 'json'
              ? '[{ "questionText": "...", "questionType": "multiple-choice", "options": [...], "correctOptionId": "opt_1", "marks": 1 }]'
              : 'QuestionText,QuestionType,OptionA,OptionB,OptionC,OptionD,CorrectOptionId,Marks'
          }
          value={content}
          onChange={(e) => setContent(e.target.value)}
          className="input-neo"
          style={{ fontFamily: 'monospace', fontSize: '0.83rem' }}
        />

        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '10px' }}>
          <button
            type="submit"
            disabled={submitting}
            className="btn-neo btn-cobalt"
            style={{ padding: '12px 24px' }}
          >
            <Upload size={16} /> {submitting ? 'Importing...' : 'Import Question Batch'}
          </button>
        </div>
      </form>
    </div>
  );
}
