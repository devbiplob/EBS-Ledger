import React, { useEffect, useState } from 'react';
import { Save, UserPlus, Eye, EyeOff, Trash2, KeyRound, Copy, Check, RefreshCw } from 'lucide-react';
import { api } from '../../services/api.ts';
import { AuthUser, UserRole } from '../../types/index.ts';
import { StatusLabel } from '../common/StatusLabel.tsx';

interface SettingsViewProps {
  currentUser: AuthUser;
}

export const SettingsView: React.FC<SettingsViewProps> = ({ currentUser }) => {
  const [prefs, setPrefs] = useState({
    roundingTolerance: 0.02,
    workerConcurrency: 2,
    maxJobAttempts: 3,
    ocrLowConfidenceThreshold: 65,
  });
  const [geminiConfigured, setGeminiConfigured] = useState(false);
  const [users, setUsers] = useState<AuthUser[]>([]);
  const [newUser, setNewUser] = useState({
    email: '',
    full_name: '',
    password: '',
    role: 'reviewer' as UserRole,
  });
  const [showNewUserPassword, setShowNewUserPassword] = useState(false);
  const [confirmDeleteUserId, setConfirmDeleteUserId] = useState<string | null>(null);
  const [deletingUserId, setDeletingUserId] = useState<string | null>(null);
  const [selectedUserId, setSelectedUserId] = useState<string | null>(null);
  const [sessionPasswords, setSessionPasswords] = useState<Record<string, string>>({});
  const [loadingCredsUserId, setLoadingCredsUserId] = useState<string | null>(null);
  const [showSelectedPassword, setShowSelectedPassword] = useState(false);
  const [copiedField, setCopiedField] = useState<string | null>(null);
  const [resetPasswordInput, setResetPasswordInput] = useState('');
  const [showResetPassword, setShowResetPassword] = useState(false);
  const [resettingPassword, setResettingPassword] = useState(false);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = async () => {
    try {
      const s = await api.getSettings();
      setPrefs(s.preferences);
      setGeminiConfigured(s.gemini_configured);
      if (currentUser.role === 'admin') {
        const u = await api.listUsers();
        setUsers(Array.isArray(u?.users) ? u.users : []);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load settings.');
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const handleSavePrefs = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError(null);
    setMessage(null);
    try {
      const res = await api.updateSettings(prefs);
      setPrefs(res.preferences);
      setMessage('Processing preferences updated.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save preferences.');
    } finally {
      setSaving(false);
    }
  };

  const handleCreateUser = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setMessage(null);
    const createdPassword = newUser.password;
    try {
      const res = await api.createUser(newUser);
      if (res.user?.id) {
        setSessionPasswords((prev) => ({ ...prev, [res.user.id]: createdPassword }));
      }
      setNewUser({ email: '', full_name: '', password: '', role: 'reviewer' });
      setMessage('User account created.');
      const u = await api.listUsers();
      setUsers(Array.isArray(u?.users) ? u.users : []);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create user.');
    }
  };

  const handleToggleUserDetails = async (user: AuthUser) => {
    if (selectedUserId === user.id) {
      setSelectedUserId(null);
      return;
    }
    setSelectedUserId(user.id);
    setShowSelectedPassword(true);
    setResetPasswordInput('');
    setShowResetPassword(false);
    setError(null);

    if (!sessionPasswords[user.id] && user.id !== currentUser.id) {
      setLoadingCredsUserId(user.id);
      try {
        const creds = await api.getUserCredentials(user.id);
        if (creds.revealable && creds.password) {
          const revealed = creds.password;
          setSessionPasswords((prev) => ({ ...prev, [user.id]: revealed }));
        }
      } catch {
        // Ignore if user credentials cannot be revealed; reset form remains available
      } finally {
        setLoadingCredsUserId(null);
      }
    }
  };

  const handleResetUserPassword = async (userId: string) => {
    if (resetPasswordInput.length < 8) {
      setError('New password must be at least 8 characters.');
      return;
    }
    setResettingPassword(true);
    setError(null);
    setMessage(null);
    const nextPassword = resetPasswordInput;
    try {
      await api.resetUserPassword(userId, nextPassword);
      setSessionPasswords((prev) => ({ ...prev, [userId]: nextPassword }));
      setResetPasswordInput('');
      setShowSelectedPassword(true);
      setMessage('User password updated and ready to copy.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update user password.');
    } finally {
      setResettingPassword(false);
    }
  };

  const handleGenerateResetPassword = () => {
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789@#';
    const bytes = new Uint8Array(12);
    crypto.getRandomValues(bytes);
    const generated = Array.from(bytes, (b) => chars[b % chars.length]).join('');
    setResetPasswordInput(generated);
    setShowResetPassword(true);
  };

  const handleCopyText = async (key: string, value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedField(key);
      setTimeout(() => setCopiedField((prev) => (prev === key ? null : prev)), 1800);
    } catch {
      // Clipboard API unavailable
    }
  };

  const handleDeleteUser = async (id: string) => {
    setDeletingUserId(id);
    setError(null);
    setMessage(null);
    try {
      await api.deleteUser(id);
      setConfirmDeleteUserId(null);
      if (selectedUserId === id) {
        setSelectedUserId(null);
      }
      setMessage('User account removed.');
      const u = await api.listUsers();
      setUsers(Array.isArray(u?.users) ? u.users : []);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to remove user.');
    } finally {
      setDeletingUserId(null);
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-xl font-bold text-slate-900">Workspace Settings & RBAC</h2>
        <p className="text-sm text-slate-500">
          Manage financial validation tolerances, background concurrency, and user access roles.
        </p>
      </div>

      {error && (
        <div className="p-3 text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg">
          {error}
        </div>
      )}
      {message && (
        <div className="p-3 text-xs text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-lg">
          {message}
        </div>
      )}

      {/* Backend Integration Status (Read-only, never exposes secrets) */}
      <div className="bg-white border border-slate-200 rounded-lg p-5 flex flex-wrap items-center justify-between gap-4">
        <div>
          <h3 className="text-sm font-semibold text-slate-900">Server-Side AI Extraction Status</h3>
          <p className="text-xs text-slate-500 mt-0.5">
            Gemini extraction and embeddings execute exclusively on the backend using server environment secrets.
          </p>
        </div>
        <StatusLabel status={geminiConfigured ? 'Completed' : 'Failed'} />
      </div>

      {/* Preferences Form */}
      <form onSubmit={handleSavePrefs} className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
        <h3 className="text-sm font-semibold text-slate-900">Processing & Validation Preferences</h3>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 text-xs">
          <div>
            <label className="block font-medium text-slate-700 mb-1">
              Rounding Tolerance ($)
            </label>
            <input
              type="number"
              step="0.01"
              min="0"
              max="5"
              disabled={currentUser.role !== 'admin'}
              value={prefs.roundingTolerance}
              onChange={(e) => setPrefs({ ...prefs, roundingTolerance: Number(e.target.value) })}
              className="w-full px-3 py-2 border border-slate-300 rounded-lg font-mono tabular-nums"
            />
          </div>
          <div>
            <label className="block font-medium text-slate-700 mb-1">
              Worker Concurrency
            </label>
            <input
              type="number"
              min="1"
              max="8"
              disabled={currentUser.role !== 'admin'}
              value={prefs.workerConcurrency}
              onChange={(e) => setPrefs({ ...prefs, workerConcurrency: Number(e.target.value) })}
              className="w-full px-3 py-2 border border-slate-300 rounded-lg font-mono tabular-nums"
            />
          </div>
          <div>
            <label className="block font-medium text-slate-700 mb-1">
              Max Retry Attempts
            </label>
            <input
              type="number"
              min="1"
              max="5"
              disabled={currentUser.role !== 'admin'}
              value={prefs.maxJobAttempts}
              onChange={(e) => setPrefs({ ...prefs, maxJobAttempts: Number(e.target.value) })}
              className="w-full px-3 py-2 border border-slate-300 rounded-lg font-mono tabular-nums"
            />
          </div>
          <div>
            <label className="block font-medium text-slate-700 mb-1">
              OCR Confidence Alert (%)
            </label>
            <input
              type="number"
              min="20"
              max="95"
              disabled={currentUser.role !== 'admin'}
              value={prefs.ocrLowConfidenceThreshold}
              onChange={(e) =>
                setPrefs({ ...prefs, ocrLowConfidenceThreshold: Number(e.target.value) })
              }
              className="w-full px-3 py-2 border border-slate-300 rounded-lg font-mono tabular-nums"
            />
          </div>
        </div>

        {currentUser.role === 'admin' && (
          <div className="flex justify-end">
            <button
              type="submit"
              disabled={saving}
              className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 rounded-lg cursor-pointer"
            >
              <Save className="w-3.5 h-3.5" />
              <span>{saving ? 'Saving...' : 'Save Preferences'}</span>
            </button>
          </div>
        )}
      </form>

      {/* Admin User Management */}
      {currentUser.role === 'admin' && (
        <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-5">
          <h3 className="text-sm font-semibold text-slate-900">User Access Management (RBAC)</h3>

          <form onSubmit={handleCreateUser} autoComplete="off" className="grid grid-cols-1 sm:grid-cols-5 gap-3 text-xs">
            <input
              required
              name="rbac-full-name"
              autoComplete="off"
              placeholder="Full name"
              value={newUser.full_name}
              onChange={(e) => setNewUser({ ...newUser, full_name: e.target.value })}
              className="px-3 py-2 border border-slate-300 rounded-lg"
            />
            <input
              required
              type="email"
              name="rbac-new-email"
              autoComplete="off"
              placeholder="Email address"
              value={newUser.email}
              onChange={(e) => setNewUser({ ...newUser, email: e.target.value })}
              className="px-3 py-2 border border-slate-300 rounded-lg"
            />
            <div className="relative">
              <input
                required
                type={showNewUserPassword ? 'text' : 'password'}
                name="rbac-new-password"
                autoComplete="new-password"
                minLength={8}
                placeholder="Password (min 8)"
                value={newUser.password}
                onChange={(e) => setNewUser({ ...newUser, password: e.target.value })}
                className="w-full px-3 py-2 pr-9 border border-slate-300 rounded-lg"
              />
              <button
                type="button"
                onClick={() => setShowNewUserPassword((prev) => !prev)}
                aria-label={showNewUserPassword ? 'Hide password' : 'Show password'}
                title={showNewUserPassword ? 'Hide password' : 'Show password'}
                className="absolute right-2.5 top-2 p-0.5 text-slate-400 hover:text-slate-600 cursor-pointer"
              >
                {showNewUserPassword ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
              </button>
            </div>
            <select
              value={newUser.role}
              onChange={(e) => setNewUser({ ...newUser, role: e.target.value as UserRole })}
              className="px-3 py-2 border border-slate-300 rounded-lg bg-white"
            >
              <option value="reviewer">Reviewer</option>
              <option value="viewer">Viewer</option>
              <option value="admin">Admin</option>
            </select>
            <button
              type="submit"
              className="inline-flex items-center justify-center gap-1.5 px-3 py-2 font-semibold text-white bg-cyan-700 hover:bg-cyan-800 rounded-lg cursor-pointer"
            >
              <UserPlus className="w-3.5 h-3.5" />
              <span>Add User</span>
            </button>
          </form>

          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-slate-500">
                  <th className="py-2 px-3">Name</th>
                  <th className="py-2 px-3">Email</th>
                  <th className="py-2 px-3">Role</th>
                  <th className="py-2 px-3">Created</th>
                  <th className="py-2 px-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {users.map((u) => {
                  const isSelf = u.id === currentUser.id;
                  const isExpanded = selectedUserId === u.id;
                  const knownPassword = sessionPasswords[u.id];

                  return (
                    <React.Fragment key={u.id}>
                      <tr
                        onClick={() => {
                          if (!isSelf) void handleToggleUserDetails(u);
                        }}
                        className={!isSelf ? 'hover:bg-slate-50 cursor-pointer transition-colors' : ''}
                      >
                        <td className="py-2 px-3 font-medium text-slate-900">
                          <span className="inline-flex items-center gap-1.5">
                            <span>{u.full_name}</span>
                            {!isSelf && (
                              <span className="text-[10px] font-normal text-cyan-700">
                                {isExpanded ? 'Hide credentials' : 'View credentials'}
                              </span>
                            )}
                          </span>
                        </td>
                        <td className="py-2 px-3 font-mono text-slate-600">{u.email}</td>
                        <td className="py-2 px-3 capitalize text-slate-700">{u.role}</td>
                        <td className="py-2 px-3 font-mono text-slate-500">{u.created_at}</td>
                        <td
                          className="py-2 px-3 text-right"
                          onClick={(e) => e.stopPropagation()}
                        >
                          {isSelf ? (
                            <span className="text-[11px] text-slate-400">Active session</span>
                          ) : confirmDeleteUserId === u.id ? (
                            <span className="inline-flex items-center gap-1.5">
                              <button
                                type="button"
                                disabled={deletingUserId === u.id}
                                onClick={() => handleDeleteUser(u.id)}
                                className="px-2 py-1 text-[11px] font-semibold text-white bg-red-600 hover:bg-red-700 rounded cursor-pointer disabled:opacity-50"
                              >
                                {deletingUserId === u.id ? 'Removing...' : 'Confirm'}
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmDeleteUserId(null)}
                                className="px-2 py-1 text-[11px] text-slate-600 hover:text-slate-900 border border-slate-200 rounded cursor-pointer"
                              >
                                Cancel
                              </button>
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-2">
                              <button
                                type="button"
                                onClick={() => void handleToggleUserDetails(u)}
                                className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium text-cyan-700 hover:text-cyan-900 hover:bg-cyan-50 rounded cursor-pointer"
                              >
                                <KeyRound className="w-3.5 h-3.5" />
                                <span>{isExpanded ? 'Hide' : 'Password'}</span>
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmDeleteUserId(u.id)}
                                className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium text-red-600 hover:text-red-800 hover:bg-red-50 rounded cursor-pointer"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                                <span>Delete</span>
                              </button>
                            </span>
                          )}
                        </td>
                      </tr>

                      {isExpanded && !isSelf && (
                        <tr className="bg-slate-50/80">
                          <td colSpan={5} className="px-4 py-3">
                            <div className="flex flex-wrap items-center justify-between gap-4">
                              <div className="space-y-1.5">
                                <div className="text-[11px] font-semibold text-slate-700">
                                  Login Credentials — {u.full_name} ({u.role})
                                </div>
                                <div className="flex flex-wrap items-center gap-3 text-xs">
                                  <div className="inline-flex items-center gap-1.5 bg-white border border-slate-200 rounded px-2.5 py-1">
                                    <span className="text-slate-500">Email:</span>
                                    <span className="font-mono text-slate-900">{u.email}</span>
                                    <button
                                      type="button"
                                      onClick={() => void handleCopyText(`email-${u.id}`, u.email)}
                                      className="text-slate-400 hover:text-slate-700 p-0.5 cursor-pointer"
                                      title="Copy email"
                                    >
                                      {copiedField === `email-${u.id}` ? (
                                        <Check className="w-3.5 h-3.5 text-emerald-600" />
                                      ) : (
                                        <Copy className="w-3.5 h-3.5" />
                                      )}
                                    </button>
                                  </div>

                                  {loadingCredsUserId === u.id ? (
                                    <span className="text-slate-500">Checking credentials...</span>
                                  ) : knownPassword ? (
                                    <div className="inline-flex items-center gap-1.5 bg-white border border-slate-200 rounded px-2.5 py-1">
                                      <span className="text-slate-500">Password:</span>
                                      <span className="font-mono text-slate-900">
                                        {showSelectedPassword ? knownPassword : '••••••••••••'}
                                      </span>
                                      <button
                                        type="button"
                                        onClick={() => setShowSelectedPassword((prev) => !prev)}
                                        className="text-slate-400 hover:text-slate-700 p-0.5 cursor-pointer"
                                        title={showSelectedPassword ? 'Hide password' : 'Show password'}
                                      >
                                        {showSelectedPassword ? (
                                          <EyeOff className="w-3.5 h-3.5" />
                                        ) : (
                                          <Eye className="w-3.5 h-3.5" />
                                        )}
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => void handleCopyText(`pw-${u.id}`, knownPassword)}
                                        className="text-slate-400 hover:text-slate-700 p-0.5 cursor-pointer"
                                        title="Copy password"
                                      >
                                        {copiedField === `pw-${u.id}` ? (
                                          <Check className="w-3.5 h-3.5 text-emerald-600" />
                                        ) : (
                                          <Copy className="w-3.5 h-3.5" />
                                        )}
                                      </button>
                                    </div>
                                  ) : (
                                    <span className="text-slate-500">
                                      Stored as a one-way encrypted hash. Set a new password on the right to view &amp; share it.
                                    </span>
                                  )}
                                </div>
                              </div>

                              <div className="flex flex-wrap items-center gap-2">
                                <div className="relative">
                                  <input
                                    type={showResetPassword ? 'text' : 'password'}
                                    autoComplete="new-password"
                                    minLength={8}
                                    placeholder="Set new password (min 8)"
                                    value={resetPasswordInput}
                                    onChange={(e) => setResetPasswordInput(e.target.value)}
                                    className="px-2.5 py-1.5 pr-8 text-xs bg-white border border-slate-300 rounded-md w-48"
                                  />
                                  <button
                                    type="button"
                                    onClick={() => setShowResetPassword((prev) => !prev)}
                                    className="absolute right-2 top-1.5 p-0.5 text-slate-400 hover:text-slate-600 cursor-pointer"
                                    title={showResetPassword ? 'Hide password' : 'Show password'}
                                  >
                                    {showResetPassword ? (
                                      <EyeOff className="w-3.5 h-3.5" />
                                    ) : (
                                      <Eye className="w-3.5 h-3.5" />
                                    )}
                                  </button>
                                </div>
                                <button
                                  type="button"
                                  onClick={handleGenerateResetPassword}
                                  className="inline-flex items-center gap-1 px-2.5 py-1.5 text-[11px] font-medium text-slate-700 bg-white hover:bg-slate-100 border border-slate-300 rounded-md cursor-pointer"
                                  title="Generate strong password"
                                >
                                  <RefreshCw className="w-3 h-3" />
                                  <span>Generate</span>
                                </button>
                                <button
                                  type="button"
                                  disabled={resettingPassword || resetPasswordInput.length < 8}
                                  onClick={() => void handleResetUserPassword(u.id)}
                                  className="px-2.5 py-1.5 text-[11px] font-semibold text-white bg-slate-900 hover:bg-slate-800 rounded-md cursor-pointer disabled:opacity-50"
                                >
                                  {resettingPassword ? 'Saving...' : 'Save Password'}
                                </button>
                              </div>
                            </div>
                          </td>
                        </tr>
                      )}
                    </React.Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
};
