import React, { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  ShieldCheck,
  ArrowRight,
  Lock,
  Mail,
  Sparkles,
  KeyRound,
  AlertCircle,
  GraduationCap,
  ShieldAlert
} from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import './Login.css';

export default function Login() {
  const { login, quickDemoLogin } = useAuth();
  const navigate = useNavigate();

  const [role, setRole] = useState('faculty');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError('');
    setLoading(true);

    try {
      const res = await login(email, password, role);
      const userRole = res?.user?.role || role;
      if (userRole === 'admin') {
        navigate('/admin');
      } else if (res?.mustChangePassword || res?.user?.isPasswordTemporary) {
        navigate('/faculty/settings');
      } else {
        navigate('/faculty');
      }
    } catch (err) {
      setError(err.response?.data?.message || 'Login failed. Please verify credentials.');
    } finally {
      setLoading(false);
    }
  };

  const handleDemoLogin = async (selectedRole) => {
    setError('');
    setLoading(true);
    try {
      const res = await quickDemoLogin(selectedRole);
      const userRole = res?.user?.role || selectedRole;
      if (userRole === 'admin') {
        navigate('/admin');
      } else if (res?.mustChangePassword || res?.user?.isPasswordTemporary) {
        navigate('/faculty/settings');
      } else {
        navigate('/faculty');
      }
    } catch (err) {
      setError('Demo login failed: ' + (err.message || 'Unknown error'));
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="quix-login-shell">
      {/* Left Editorial Hero Section */}
      <div className="quix-login-hero">
        <div className="quix-login-hero-glow" aria-hidden="true" />
        {/* Top Header & Stamp */}
        <div className="quix-login-hero-top">
          <div style={{ minWidth: 0 }}>
            <div className="quix-login-badge">
              <Sparkles size={15} style={{ flexShrink: 0 }} />
              <span>Smart Exams. Secure Assessments.</span>
            </div>
            <div className="quix-login-brand">
              QUI<span style={{ color: 'var(--primary-cobalt)' }}>X</span><span style={{ color: 'var(--primary-cobalt)' }}>.</span>
            </div>
          </div>

          {/* Rotating Seal Stamp */}
          <div className="quix-login-seal">
            <svg
              className="seal-rotate"
              viewBox="0 0 100 100"
              style={{ width: '100%', height: '100%' }}
            >
              <path
                id="textPath"
                d="M 50, 50 m -37, 0 a 37,37 0 1,1 74,0 a 37,37 0 1,1 -74,0"
                fill="none"
              />
              <text fontSize="8.5" fontWeight="800" letterSpacing="2.8" fill="var(--dark-text)">
                <textPath href="#textPath">
                  • QUIX • SMART EXAMS. SECURE ASSESSMENTS. •
                </textPath>
              </text>
            </svg>
            <div className="quix-login-seal-core">
              <ShieldCheck size={20} />
            </div>
          </div>
        </div>

        {/* Oversized Bold Headline */}
        <div className="quix-login-copy">
          <h1 className="quix-login-headline">
            INTEGRITY FIRST.<br />
            <span style={{ color: 'var(--primary-cobalt)' }}>ZERO COMPROMISE.</span>
          </h1>
          <p className="quix-login-subcopy">
            Automated student-specific question subsets, cryptographic Fisher-Yates shuffle, real-time proctoring telemetry, and strict lifecycle enforcement.
          </p>
        </div>

        {/* Highlight Feature Badges */}
        <div className="quix-login-tiles">
          <div className="quix-login-tile" style={{ backgroundColor: 'var(--card-white)' }}>
            <div className="quix-login-tile-title">
              <span style={{ width: '10px', height: '10px', borderRadius: '50%', backgroundColor: 'var(--primary-cobalt)', flexShrink: 0 }}></span>
              <span>Subset Distribution</span>
            </div>
            <div className="quix-login-tile-desc">
              Configurable question quotas with unbiased Fisher-Yates combinatorial shuffling.
            </div>
          </div>

          <div className="quix-login-tile" style={{ backgroundColor: 'var(--accent-lavender)' }}>
            <div className="quix-login-tile-title">
              <span style={{ width: '10px', height: '10px', borderRadius: '50%', backgroundColor: '#8E54E9', flexShrink: 0 }}></span>
              <span>Anti-Cheat Telemetry</span>
            </div>
            <div className="quix-login-tile-desc">
              Full-screen lockdown, tab-blur audit trails, and student identity verification.
            </div>
          </div>
        </div>
      </div>

      {/* Right Login Form Section */}
      <div className="quix-login-panel">
        <div className="card-neo quix-login-card">
          {/* Form Header */}
          <div className="quix-login-card-header">
            <div className="badge-pill badge-pink" style={{ marginBottom: '10px' }}>
              ACADEMIC CREDENTIALS
            </div>
            <h2 className="text-editorial-lg quix-login-card-title">
              Sign In to Portal
            </h2>
            <p style={{ color: 'var(--muted-text)', fontSize: '0.88rem' }}>
              Enter your institutional credentials or use the 1-Click Demo buttons below.
            </p>
          </div>

          {/* Role Toggle Tabs */}
          <div className="quix-login-role-tabs">
            <button
              type="button"
              onClick={() => setRole('faculty')}
              className="quix-login-role-btn"
              style={{
                backgroundColor: role === 'faculty' ? 'var(--primary-cobalt)' : 'transparent',
                color: role === 'faculty' ? '#FFFFFF' : 'var(--dark-text)',
              }}
            >
              <GraduationCap size={17} />
              <span>Faculty / Lecturer</span>
            </button>

            <button
              type="button"
              onClick={() => setRole('admin')}
              className="quix-login-role-btn"
              style={{
                backgroundColor: role === 'admin' ? 'var(--border-dark)' : 'transparent',
                color: role === 'admin' ? '#FFFFFF' : 'var(--dark-text)',
              }}
            >
              <ShieldAlert size={17} />
              <span>Super Admin</span>
            </button>
          </div>

          {/* Error Banner */}
          {error && (
            <div style={{
              display: 'flex',
              alignItems: 'center',
              gap: '10px',
              padding: '10px 14px',
              backgroundColor: '#FFEBEB',
              border: '2px solid #FF5252',
              borderRadius: '12px',
              color: '#D32F2F',
              fontSize: '0.84rem',
              fontWeight: 600,
              marginBottom: '12px'
            }}>
              <AlertCircle size={18} style={{ flexShrink: 0 }} />
              <span>{error}</span>
            </div>
          )}

          {/* Form */}
          <form onSubmit={handleSubmit} className="quix-login-form">
            <div>
              <label className="quix-login-label">
                Institutional Email
              </label>
              <div style={{ position: 'relative' }}>
                <input
                  type="email"
                  className="input-neo quix-login-input"
                  placeholder={role === 'admin' ? 'admin@college.edu' : 'faculty@college.edu'}
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                />
                <Mail size={17} style={{ position: 'absolute', left: '13px', top: '50%', transform: 'translateY(-50%)', color: 'var(--light-muted)' }} />
              </div>
            </div>

            <div>
              <label className="quix-login-label">
                Password
              </label>
              <div style={{ position: 'relative' }}>
                <input
                  type="password"
                  className="input-neo quix-login-input"
                  placeholder="••••••••••••"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                />
                <Lock size={17} style={{ position: 'absolute', left: '13px', top: '50%', transform: 'translateY(-50%)', color: 'var(--light-muted)' }} />
              </div>
            </div>

            <button
              type="submit"
              disabled={loading}
              className="btn-neo btn-cobalt quix-login-submit"
            >
              {loading ? 'Authenticating...' : 'Sign In to Workspace'}
              <ArrowRight size={17} />
            </button>
          </form>

          {/* Development-Only Demo Login Section (Strictly restricted to DEV mode) */}
          {import.meta.env.DEV && (
            <>
              <div className="quix-login-divider">
                <div style={{ position: 'absolute', left: 0, right: 0, top: '50%', borderTop: '1px dashed var(--border-subtle)' }}></div>
                <span style={{
                  position: 'relative',
                  backgroundColor: '#FFFFFF',
                  padding: '0 10px',
                  fontSize: '0.7rem',
                  fontWeight: 800,
                  textTransform: 'uppercase',
                  color: 'var(--muted-text)',
                  letterSpacing: '0.06em',
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '6px'
                }}>
                  <span style={{ width: '6px', height: '6px', borderRadius: '50%', backgroundColor: '#FF9800' }}></span>
                  DEV MODE TEST SHORTCUTS
                </span>
              </div>

              {/* 1-Click Demo Buttons */}
              <div className="quix-login-demo-list">
                <button
                  type="button"
                  disabled={loading}
                  onClick={() => handleDemoLogin('faculty')}
                  className="btn-neo btn-yellow quix-login-demo-btn"
                >
                  <span style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                    <KeyRound size={15} /> Demo as Faculty (Dr. Vance)
                  </span>
                  <span style={{ fontSize: '0.74rem', textDecoration: 'underline' }}>Auto-Fill</span>
                </button>

                <button
                  type="button"
                  disabled={loading}
                  onClick={() => handleDemoLogin('admin')}
                  className="btn-neo btn-white quix-login-demo-btn"
                >
                  <span style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                    <ShieldAlert size={15} /> Demo as Super Administrator
                  </span>
                  <span style={{ fontSize: '0.74rem', textDecoration: 'underline' }}>Auto-Fill</span>
                </button>
              </div>
            </>
          )}

          <div className="quix-login-student-link">
            <span>
              Are you a student attending an exam?{' '}
              <a
                href="/attend"
                onClick={(e) => { e.preventDefault(); navigate('/attend'); }}
                style={{ color: 'var(--primary-cobalt)', fontWeight: 700, textDecoration: 'underline' }}
              >
                Go to Direct Exam Access &rarr;
              </a>
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}
