import React, { useEffect, useState } from 'react';
import { ShieldCheck, Lock, ArrowRight } from 'lucide-react';
import { api, setAuthToken } from '../../services/api.ts';
import { AuthUser } from '../../types/index.ts';

interface AuthScreenProps {
  onAuthenticated: (user: AuthUser) => void;
}

export const AuthScreen: React.FC<AuthScreenProps> = ({ onAuthenticated }) => {
  const [loadingStatus, setLoadingStatus] = useState(true);
  const [requiresBootstrap, setRequiresBootstrap] = useState(false);
  const [envPasscodeMode, setEnvPasscodeMode] = useState(false);
  const [initialized, setInitialized] = useState(false);
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const syncAuthStatus = async () => {
    try {
      const res = await api.getAuthStatus();
      setRequiresBootstrap(res.requires_bootstrap);
      setEnvPasscodeMode(res.env_passcode_mode);
      setInitialized(res.initialized);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to reach authentication service.');
    } finally {
      setLoadingStatus(false);
    }
  };

  useEffect(() => {
    void syncAuthStatus();
  }, []);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const res = requiresBootstrap
        ? await api.bootstrapAdmin({ email, full_name: fullName, password })
        : await api.login({ email, password });

      setAuthToken(res.token);
      onAuthenticated(res.user);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Authentication failed.';
      setError(msg);
      await syncAuthStatus();
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-slate-900 flex items-center justify-center p-6">
      <div className="w-full max-w-md bg-white border border-slate-200 rounded-xl p-8 shadow-sm">
        <div className="flex items-center gap-3 mb-6">
          <div className="w-10 h-10 rounded-lg bg-slate-900 text-cyan-400 flex items-center justify-center shrink-0">
            <ShieldCheck className="w-5 h-5" />
          </div>
          <div>
            <h1 className="text-xl font-bold text-slate-900 tracking-tight">VeriDoc Ledger</h1>
            <p className="text-xs text-slate-500">Document Intelligence & Financial Verification</p>
          </div>
        </div>

        {loadingStatus ? (
          <div className="py-8 text-sm text-slate-500">Checking workspace initialization...</div>
        ) : (
          <form onSubmit={handleSubmit} className="space-y-4">
            <div className="pb-2 border-b border-slate-100">
              <h2 className="text-base font-semibold text-slate-900">
                {requiresBootstrap ? 'Initialize Workspace Administrator' : 'Sign in to Workspace'}
              </h2>
              <p className="text-xs text-slate-500 mt-1">
                {requiresBootstrap
                  ? 'First-run setup: create the primary administrator account to secure document pipelines.'
                  : envPasscodeMode && !initialized
                  ? 'An ADMIN_PASSCODE secret is configured. Enter your work email and that configured passcode to activate your admin session.'
                  : 'Enter your credentials to access document processing and verification tools.'}
              </p>
            </div>

            {error && (
              <div className="p-3 text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg">
                {error}
              </div>
            )}

            {requiresBootstrap && (
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Full Name</label>
                <input
                  type="text"
                  required
                  value={fullName}
                  onChange={(e) => setFullName(e.target.value)}
                  placeholder="Finance Operations Lead"
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-cyan-600 focus:border-cyan-600"
                />
              </div>
            )}

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Work Email</label>
              <input
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="admin@company.com"
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-cyan-600 focus:border-cyan-600"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                {envPasscodeMode && !initialized ? 'Configured Admin Passcode' : 'Password'}
              </label>
              <div className="relative">
                <input
                  type="password"
                  required
                  minLength={requiresBootstrap ? 8 : 1}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder={
                    envPasscodeMode && !initialized
                      ? 'Enter your ADMIN_PASSCODE secret'
                      : 'Minimum 8 characters'
                  }
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-cyan-600 focus:border-cyan-600 pr-9"
                />
                <Lock className="w-4 h-4 text-slate-400 absolute right-3 top-2.5" />
              </div>
            </div>

            <button
              type="submit"
              disabled={submitting}
              className="w-full flex items-center justify-center gap-2 py-2.5 px-4 text-sm font-semibold text-white bg-slate-900 hover:bg-slate-800 rounded-lg transition-colors disabled:opacity-60 cursor-pointer"
            >
              <span>
                {submitting
                  ? 'Authenticating...'
                  : requiresBootstrap
                  ? 'Claim Admin & Launch'
                  : 'Sign In'}
              </span>
              <ArrowRight className="w-4 h-4" />
            </button>
          </form>
        )}
      </div>
    </div>
  );
};
