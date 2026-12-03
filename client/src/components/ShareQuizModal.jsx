import React, { useState, useRef } from 'react';
import { X, Copy, Check, QrCode, ExternalLink, ShieldAlert, Download } from 'lucide-react';
import { QRCodeCanvas } from 'qrcode.react';

export default function ShareQuizModal({ quiz, onClose }) {
  const [copied, setCopied] = useState(false);
  const qrContainerRef = useRef(null);

  if (!quiz) return null;

  const rawId = typeof quiz._id === 'string' ? quiz._id.trim() : '';
  const isValidMongoId = /^[a-f0-9]{24}$/i.test(rawId);
  const examUrl = isValidMongoId ? `${window.location.origin}/attend/${rawId}` : '';

  const handleCopy = () => {
    if (!examUrl) return;
    navigator.clipboard.writeText(examUrl);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const handleDownloadQr = () => {
    const canvas = qrContainerRef.current?.querySelector('canvas');
    if (!canvas) return;
    const dataUrl = canvas.toDataURL('image/png');
    const link = document.createElement('a');
    link.href = dataUrl;
    link.download = `quix-exam-${rawId}.png`;
    link.click();
  };

  return (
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
        maxWidth: '500px',
        maxHeight: '90vh',
        overflowY: 'auto',
        padding: '24px',
        position: 'relative',
        animation: 'popIn 0.2s cubic-bezier(0.16, 1, 0.3, 1)'
      }}>
        {/* Close Button */}
        <button
          onClick={onClose}
          style={{
            position: 'absolute',
            top: '20px',
            right: '20px',
            width: '36px',
            height: '36px',
            borderRadius: '50%',
            border: '2px solid var(--border-dark)',
            backgroundColor: 'var(--bg-cream)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            cursor: 'pointer',
            boxShadow: 'var(--shadow-neo-sm)'
          }}
        >
          <X size={18} />
        </button>

        {/* Modal Header */}
        <div style={{ marginBottom: '14px', paddingRight: '40px' }}>
          <div className="badge-pill badge-yellow" style={{ marginBottom: '6px' }}>
            STUDENT ACCESS DISPATCH
          </div>
          <h3 className="text-editorial-md" style={{ fontSize: '1.35rem', marginBottom: '4px' }}>
            Share Examination Access
          </h3>
          <p style={{ fontSize: '0.84rem', color: 'var(--muted-text)', margin: 0 }}>
            Distribute this direct link or display the QR code for students in your lecture hall.
          </p>
        </div>

        {/* Quiz Info Pill */}
        <div style={{
          backgroundColor: 'var(--bg-cream)',
          border: '2px solid var(--border-dark)',
          borderRadius: '14px',
          padding: '10px 14px',
          marginBottom: '14px'
        }}>
          <div style={{ fontWeight: 700, fontSize: '0.95rem', color: 'var(--dark-text)' }}>
            {quiz.title}
          </div>
          <div style={{ display: 'flex', gap: '12px', marginTop: '6px', fontSize: '0.8rem', color: 'var(--muted-text)' }}>
            <span>⏱️ {quiz.duration} mins</span>
            <span>📝 {quiz.questionsPerStudent || quiz.questionCount || 0} questions assigned</span>
            <span>⭐ {quiz.totalMarks || 0} marks</span>
          </div>
        </div>

        {/* QR Code Visual (Scannable QR via qrcode.react) */}
        <div style={{
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: 'center',
          backgroundColor: '#FFFFFF',
          border: '2px dashed var(--border-dark)',
          borderRadius: '16px',
          padding: '16px',
          marginBottom: '14px'
        }}>
          {isValidMongoId ? (
            <>
              <div
                ref={qrContainerRef}
                data-testid="real-qr-code"
                style={{
                  padding: '8px',
                  backgroundColor: '#FFFFFF',
                  border: '2px solid var(--border-dark)',
                  borderRadius: '12px',
                  boxShadow: 'var(--shadow-neo-sm)',
                  lineHeight: 0
                }}
              >
                <QRCodeCanvas
                  value={examUrl}
                  size={148}
                  level="M"
                  includeMargin
                  bgColor="#FFFFFF"
                  fgColor="#171717"
                />
              </div>
              <div style={{ fontSize: '0.72rem', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.05em', color: 'var(--muted-text)', marginTop: '8px' }}>
                SCAN FOR IMMEDIATE EXAM ACCESS
              </div>
              <button
                type="button"
                onClick={handleDownloadQr}
                className="btn-neo btn-white"
                style={{ marginTop: '8px', padding: '6px 12px', fontSize: '0.78rem' }}
              >
                <Download size={14} /> Download QR PNG
              </button>
            </>
          ) : (
            <div style={{ textAlign: 'center', color: 'var(--muted-text)', padding: '12px 0' }}>
              <QrCode size={40} style={{ marginBottom: '8px', opacity: 0.45 }} />
              <div style={{ fontSize: '0.82rem', fontWeight: 700 }}>
                QR Code Unavailable
              </div>
              <div style={{ fontSize: '0.76rem', marginTop: '4px' }}>
                Save and sync this quiz with the backend to generate a scannable QR code.
              </div>
            </div>
          )}
        </div>

        {/* Copy Link Input Bar */}
        {!isValidMongoId ? (
          <div style={{
            backgroundColor: '#FFF1F0',
            border: '2px solid #FF4D4F',
            borderRadius: '12px',
            padding: '14px',
            marginBottom: '20px',
            color: '#CF1322',
            fontSize: '0.85rem',
            lineHeight: 1.45
          }}>
            <strong>Offline / Unsynced Quiz:</strong> This quiz does not have a valid server MongoDB ID (<code>{rawId || 'missing'}</code>). Please ensure you are signed in to the live backend and refresh your quizzes before sharing a student exam link.
          </div>
        ) : (
          <div style={{ marginBottom: '20px' }}>
            <label style={{ display: 'block', fontSize: '0.82rem', fontWeight: 700, textTransform: 'uppercase', marginBottom: '6px' }}>
              Direct Exam URL
            </label>
            <div style={{ display: 'flex', gap: '8px' }}>
              <input
                type="text"
                readOnly
                value={examUrl}
                className="input-neo"
                style={{ fontSize: '0.85rem', backgroundColor: '#F8F8F8' }}
              />
              <button
                onClick={handleCopy}
                className={`btn-neo ${copied ? 'btn-yellow' : 'btn-cobalt'}`}
                style={{ flexShrink: 0, padding: '10px 18px' }}
              >
                {copied ? <Check size={18} /> : <Copy size={18} />}
                <span>{copied ? 'Copied!' : 'Copy'}</span>
              </button>
            </div>
          </div>
        )}

        {/* Student Policy Notice */}
        <div style={{
          display: 'flex',
          alignItems: 'flex-start',
          gap: '10px',
          backgroundColor: 'var(--accent-lavender)',
          border: '1.5px solid var(--border-dark)',
          borderRadius: '12px',
          padding: '12px',
          fontSize: '0.8rem',
          lineHeight: 1.4
        }}>
          <ShieldAlert size={18} style={{ color: 'var(--primary-cobalt)', flexShrink: 0, marginTop: '2px' }} />
          <div>
            <strong>Strict Exam Isolation:</strong> Students will enter fullscreen mode upon joining. Tab-switches and window minimizations are automatically logged.
          </div>
        </div>

        {/* Modal Actions */}
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '10px', marginTop: '24px' }}>
          {isValidMongoId && (
            <a
              href={examUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="btn-neo btn-white"
              style={{ fontSize: '0.88rem' }}
            >
              <ExternalLink size={16} /> Preview Student Attend Screen
            </a>
          )}
          <button
            onClick={onClose}
            className="btn-neo btn-dark"
            style={{ fontSize: '0.88rem' }}
          >
            Done
          </button>
        </div>

      </div>
    </div>
  );
}

