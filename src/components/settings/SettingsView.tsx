import React, { useEffect, useState } from 'react';
import { Save, UserPlus, Eye, EyeOff, Trash2 } from 'lucide-react';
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
    try {
      await api.createUser(newUser);
      setNewUser({ email: '', full_name: '', password: '', role: 'reviewer' });
      setMessage('User account created.');
      const u = await api.listUsers();
      setUsers(Array.isArray(u?.users) ? u.users : []);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create user.');
    }
  };

  const handleDeleteUser = async (id: string) => {
    setDeletingUserId(id);
    setError(null);
    setMessage(null);
    try {
      await api.deleteUser(id);
      setConfirmDeleteUserId(null);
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

          <form onSubmit={handleCreateUser} className="grid grid-cols-1 sm:grid-cols-5 gap-3 text-xs">
            <input
              required
              placeholder="Full name"
              value={newUser.full_name}
              onChange={(e) => setNewUser({ ...newUser, full_name: e.target.value })}
              className="px-3 py-2 border border-slate-300 rounded-lg"
            />
            <input
              required
              type="email"
              placeholder="Email address"
              value={newUser.email}
              onChange={(e) => setNewUser({ ...newUser, email: e.target.value })}
              className="px-3 py-2 border border-slate-300 rounded-lg"
            />
            <div className="relative">
              <input
                required
                type={showNewUserPassword ? 'text' : 'password'}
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
                {users.map((u) => (
                  <tr key={u.id}>
                    <td className="py-2 px-3 font-medium text-slate-900">{u.full_name}</td>
                    <td className="py-2 px-3 font-mono text-slate-600">{u.email}</td>
                    <td className="py-2 px-3 capitalize text-slate-700">{u.role}</td>
                    <td className="py-2 px-3 font-mono text-slate-500">{u.created_at}</td>
                    <td className="py-2 px-3 text-right">
                      {u.id === currentUser.id ? (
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
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteUserId(u.id)}
                          className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium text-red-600 hover:text-red-800 hover:bg-red-50 rounded cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          <span>Delete</span>
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
};
