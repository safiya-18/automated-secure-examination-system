import React, { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  User,
  Lock,
  CheckCircle2,
  AlertCircle,
  LogOut,
  ShieldCheck
} from 'lucide-react';
import FacultySidebar from '../../components/FacultySidebar';
import { useAuth } from '../../context/AuthContext';
import { authService } from '../../services/api';

export default function FacultySettings() {
  const { user, logout, refreshUser } = useAuth();
  const navigate = useNavigate();

  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  const handlePasswordChange = async (e) => {
    e.preventDefault();
    setError('');
    setSuccess('');

    if (!currentPassword || !newPassword) {
      setError('Both current password and new password are required.');
      return;
    }
    if (newPassword.length < 6) {
      setError('New password must be at least 6 characters long.');
      return;
    }
    if (newPassword !== confirmPassword) {
      setError('New password and confirmation do not match.');
      return;
    }
    if (currentPassword === newPassword) {
      setError('New password must be different from your current password.');
      return;
    }

    try {
      setSaving(true);
      const res = await authService.changePassword(currentPassword, newPassword);
      await refreshUser();
      setSuccess(res?.message || 'Password updated successfully.');
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
    } catch (err) {
      const data = err.response?.data;
      if (Array.isArray(data?.errors) && data.errors.length > 0) {
        setError(data.errors.map((item) => item.message).join(' | '));
      } else {
        setError(data?.message || 'Failed to update password.');
      }
    } finally {
      setSaving(false);
    }
  };

  const handleSignOut = async () => {
    await logout();
    navigate('/login');
  };

  return (
    <div style={{ display: 'flex', minHeight: '100vh', backgroundColor: 'var(--bg-cream)' }}>
      <FacultySidebar />

      <main style={{ flex: 1, padding: '24px 32px 48px 24px', maxWidth: '1040px', overflowY: 'auto' }}>
        <div style={{ marginBottom: '24px' }}>
          <div className="badge-pill badge-yellow" style={{ marginBottom: '8px' }}>
            ACCOUNT & SECURITY
          </div>
          <h1 className="text-editorial-lg" style={{ fontSize: '2rem', color: 'var(--dark-text)' }}>
            Faculty Settings
          </h1>
          <p style={{ color: 'var(--muted-text)', fontSize: '0.92rem' }}>
            Review your institutional profile and manage your account password.
          </p>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: '1fr', gap: '24px' }}>
          {/* Profile Summary Card */}
          <div className="card-neo" style={{ backgroundColor: '#FFFFFF', padding: '28px' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '10px', marginBottom: '18px' }}>
              <User size={20} color="var(--primary-cobalt)" />
              <h2 className="text-editorial-md" style={{ fontSize: '1.25rem' }}>
                Authenticated Profile
              </h2>
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: '16px' }}>
              <div style={{ padding: '14px', borderRadius: '12px', backgroundColor: 'var(--bg-cream)', border: '1.5px solid var(--border-dark)' }}>
                <div style={{ fontSize: '0.72rem', fontWeight: 800, textTransform: 'uppercase', color: 'var(--muted-text)' }}>Full Name</div>
                <div style={{ fontWeight: 700, fontSize: '1rem', marginTop: '4px' }}>{user?.name || '—'}</div>
              </div>

              <div style={{ padding: '14px', borderRadius: '12px', backgroundColor: 'var(--bg-cream)', border: '1.5px solid var(--border-dark)' }}>
                <div style={{ fontSize: '0.72rem', fontWeight: 800, textTransform: 'uppercase', color: 'var(--muted-text)' }}>Institutional Email</div>
                <div style={{ fontWeight: 700, fontSize: '1rem', marginTop: '4px' }}>{user?.email || '—'}</div>
              </div>

              <div style={{ padding: '14px', borderRadius: '12px', backgroundColor: 'var(--bg-cream)', border: '1.5px solid var(--border-dark)' }}>
                <div style={{ fontSize: '0.72rem', fontWeight: 800, textTransform: 'uppercase', color: 'var(--muted-text)' }}>Role</div>
                <div style={{ marginTop: '6px' }}>
                  <span className="badge-pill badge-cobalt" style={{ fontSize: '0.72rem' }}>
                    {user?.role?.toUpperCase() || 'FACULTY'}
                  </span>
                </div>
              </div>

              <div style={{ padding: '14px', borderRadius: '12px', backgroundColor: 'var(--bg-cream)', border: '1.5px solid var(--border-dark)' }}>
                <div style={{ fontSize: '0.72rem', fontWeight: 800, textTransform: 'uppercase', color: 'var(--muted-text)' }}>Account Status</div>
                <div style={{ marginTop: '6px', display: 'flex', alignItems: 'center', gap: '6px', fontWeight: 700, fontSize: '0.9rem', color: '#0B683B' }}>
                  <ShieldCheck size={16} />
                  <span>{(user?.accountStatus || 'active').toUpperCase()}</span>
                </div>
              </div>
            </div>
          </div>

          {/* Change Password Card */}
          <div className="card-neo" style={{ backgroundColor: '#FFFFFF', padding: '28px' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '10px', marginBottom: '16px' }}>
              <Lock size={20} color="var(--primary-cobalt)" />
              <h2 className="text-editorial-md" style={{ fontSize: '1.25rem' }}>
                Update Password
              </h2>
            </div>

            {user?.isPasswordTemporary && (
              <div style={{
                display: 'flex',
                alignItems: 'center',
                gap: '10px',
                padding: '12px 16px',
                backgroundColor: '#FFF8E1',
                border: '2px solid #FFB300',
                borderRadius: '12px',
                color: '#7A4F01',
                fontSize: '0.86rem',
                fontWeight: 700,
                marginBottom: '16px'
              }}>
                <AlertCircle size={18} style={{ flexShrink: 0 }} />
                <span>Mandatory password change required: update your temporary password below before creating or managing quizzes.</span>
              </div>
            )}

            {error && (
              <div style={{
                display: 'flex',
                alignItems: 'center',
                gap: '10px',
                padding: '12px 16px',
                backgroundColor: '#FFEBEB',
                border: '2px solid #FF5252',
                borderRadius: '12px',
                color: '#D32F2F',
                fontSize: '0.86rem',
                fontWeight: 600,
                marginBottom: '16px'
              }}>
                <AlertCircle size={18} style={{ flexShrink: 0 }} />
                <span>{error}</span>
              </div>
            )}

            {success && (
              <div style={{
                display: 'flex',
                alignItems: 'center',
                gap: '10px',
                padding: '12px 16px',
                backgroundColor: '#E8F5E9',
                border: '2px solid #0B683B',
                borderRadius: '12px',
                color: '#0B683B',
                fontSize: '0.86rem',
                fontWeight: 600,
                marginBottom: '16px'
              }}>
                <CheckCircle2 size={18} style={{ flexShrink: 0 }} />
                <span>{success}</span>
              </div>
            )}

            <form onSubmit={handlePasswordChange} style={{ display: 'flex', flexDirection: 'column', gap: '14px', maxWidth: '460px' }}>
              <div>
                <label style={{ display: 'block', fontSize: '0.78rem', fontWeight: 700, textTransform: 'uppercase', marginBottom: '4px' }}>
                  Current Password *
                </label>
                <input
                  type="password"
                  required
                  value={currentPassword}
                  onChange={(e) => setCurrentPassword(e.target.value)}
                  className="input-neo"
                />
              </div>

              <div>
                <label style={{ display: 'block', fontSize: '0.78rem', fontWeight: 700, textTransform: 'uppercase', marginBottom: '4px' }}>
                  New Password (min 6 chars) *
                </label>
                <input
                  type="password"
                  required
                  minLength={6}
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  className="input-neo"
                />
              </div>

              <div>
                <label style={{ display: 'block', fontSize: '0.78rem', fontWeight: 700, textTransform: 'uppercase', marginBottom: '4px' }}>
                  Confirm New Password *
                </label>
                <input
                  type="password"
                  required
                  minLength={6}
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  className="input-neo"
                />
              </div>

              <div style={{ display: 'flex', gap: '12px', marginTop: '6px' }}>
                <button type="submit" disabled={saving} className="btn-neo btn-cobalt">
                  {saving ? 'Updating...' : 'Save New Password'}
                </button>
                <button type="button" onClick={handleSignOut} className="btn-neo btn-white">
                  <LogOut size={16} /> Sign Out
                </button>
              </div>
            </form>
          </div>
        </div>
      </main>
    </div>
  );
}
