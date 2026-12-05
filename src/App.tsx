import React, { useEffect, useState } from 'react';
import {
  Activity,
  AlertOctagon,
  ClipboardCheck,
  FileSearch,
  FileSpreadsheet,
  Files,
  GitCompare,
  LayoutDashboard,
  LogOut,
  Menu,
  Settings,
  ShieldCheck,
  UploadCloud,
  X,
} from 'lucide-react';
import { AuthUser } from './types/index.ts';
import { setAuthToken, setUnauthorizedHandler } from './services/api.ts';
import { AuthScreen } from './components/auth/AuthScreen.tsx';
import { OverviewView } from './components/dashboard/OverviewView.tsx';
import { UploadView } from './components/upload/UploadView.tsx';
import { DocumentsView } from './components/documents/DocumentsView.tsx';
import { ExtractionView } from './components/documents/ExtractionView.tsx';
import { ValidationView } from './components/validation/ValidationView.tsx';
import { CrossVerificationView } from './components/verification/CrossVerificationView.tsx';
import { ManualReviewView } from './components/review/ManualReviewView.tsx';
import { SearchView } from './components/search/SearchView.tsx';
import { JobsView } from './components/jobs/JobsView.tsx';
import { SettingsView } from './components/settings/SettingsView.tsx';

type NavTab =
  | 'overview'
  | 'upload'
  | 'documents'
  | 'extraction'
  | 'validation'
  | 'verification'
  | 'review'
  | 'search'
  | 'jobs'
  | 'settings';

const NAV_ITEMS: Array<{ id: NavTab; label: string; icon: React.ComponentType<{ className?: string }> }> = [
  { id: 'overview', label: 'Overview', icon: LayoutDashboard },
  { id: 'upload', label: 'Document Upload', icon: UploadCloud },
  { id: 'documents', label: 'Documents', icon: Files },
  { id: 'extraction', label: 'AI Extraction', icon: FileSpreadsheet },
  { id: 'validation', label: 'Validation Center', icon: AlertOctagon },
  { id: 'verification', label: 'Cross Verification', icon: GitCompare },
  { id: 'review', label: 'Manual Review', icon: ClipboardCheck },
  { id: 'search', label: 'Intelligent Search', icon: FileSearch },
  { id: 'jobs', label: 'Processing History', icon: Activity },
  { id: 'settings', label: 'Settings', icon: Settings },
];

export default function App() {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [activeTab, setActiveTab] = useState<NavTab>('overview');
  const [selectedDocId, setSelectedDocId] = useState<string | null>(null);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);

  useEffect(() => {
    setUnauthorizedHandler(() => {
      setAuthToken(null);
      setUser(null);
      setSelectedDocId(null);
      setActiveTab('overview');
    });
    return () => setUnauthorizedHandler(null);
  }, []);

  if (!user) {
    return <AuthScreen onAuthenticated={(u) => setUser(u)} />;
  }

  const navigate = (tab: string, documentId?: string) => {
    if (documentId) setSelectedDocId(documentId);
    setActiveTab(tab as NavTab);
    setMobileNavOpen(false);
  };

  const activeLabel = NAV_ITEMS.find((n) => n.id === activeTab)?.label || 'Overview';

  const handleSignOut = () => {
    setAuthToken(null);
    setUser(null);
    setSelectedDocId(null);
    setActiveTab('overview');
  };

  return (
    <div className="min-h-screen flex bg-slate-50 text-slate-900">
      {/* Desktop Dark Navy Sidebar */}
      <aside className="hidden lg:flex lg:flex-col w-64 bg-slate-900 text-slate-100 shrink-0">
        <div className="h-16 px-5 flex items-center gap-2.5 border-b border-slate-800">
          <div className="w-8 h-8 rounded-lg bg-cyan-500/15 text-cyan-400 flex items-center justify-center shrink-0">
            <ShieldCheck className="w-4 h-4" />
          </div>
          <span className="text-base font-bold tracking-tight text-white whitespace-nowrap">
            VeriDoc Ledger
          </span>
        </div>

        <nav className="flex-1 p-3 space-y-1 overflow-y-auto">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                onClick={() => navigate(item.id)}
                className={`w-full flex items-center gap-3 px-3 py-2.5 text-xs font-medium rounded-lg transition-colors cursor-pointer whitespace-nowrap ${
                  active
                    ? 'bg-cyan-600/20 text-cyan-300'
                    : 'text-slate-300 hover:bg-slate-800 hover:text-white'
                }`}
              >
                <Icon className="w-4 h-4 shrink-0" />
                <span>{item.label}</span>
              </button>
            );
          })}
        </nav>

        <div className="p-4 border-t border-slate-800 text-xs">
          <div className="font-medium text-white truncate">{user.full_name}</div>
          <div className="text-slate-400 truncate mt-0.5">
            {user.email} · <span className="capitalize text-cyan-400">{user.role}</span>
          </div>
          <button
            onClick={handleSignOut}
            className="mt-3 w-full inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-300 bg-slate-800 hover:bg-slate-700 rounded-lg cursor-pointer"
          >
            <LogOut className="w-3.5 h-3.5" />
            <span>Sign Out</span>
          </button>
        </div>
      </aside>

      {/* Mobile Drawer */}
      {mobileNavOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div className="fixed inset-0 bg-slate-900/60" onClick={() => setMobileNavOpen(false)} />
          <aside className="relative w-64 bg-slate-900 text-slate-100 flex flex-col h-full z-10">
            <div className="h-16 px-5 flex items-center justify-between border-b border-slate-800">
              <span className="text-base font-bold text-white">VeriDoc Ledger</span>
              <button onClick={() => setMobileNavOpen(false)} className="text-slate-400 p-1">
                <X className="w-5 h-5" />
              </button>
            </div>
            <nav className="flex-1 p-3 space-y-1 overflow-y-auto">
              {NAV_ITEMS.map((item) => {
                const Icon = item.icon;
                const active = activeTab === item.id;
                return (
                  <button
                    key={item.id}
                    onClick={() => navigate(item.id)}
                    className={`w-full flex items-center gap-3 px-3 py-2.5 text-xs font-medium rounded-lg cursor-pointer ${
                      active ? 'bg-cyan-600/20 text-cyan-300' : 'text-slate-300 hover:bg-slate-800'
                    }`}
                  >
                    <Icon className="w-4 h-4 shrink-0" />
                    <span>{item.label}</span>
                  </button>
                );
              })}
            </nav>
          </aside>
        </div>
      )}

      {/* Main Content Area */}
      <div className="flex-1 flex flex-col min-w-0">
        <header className="h-16 bg-white border-b border-slate-200 px-6 flex items-center justify-between gap-8 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <button
              onClick={() => setMobileNavOpen(true)}
              className="lg:hidden p-1.5 text-slate-600 hover:text-slate-900"
              aria-label="Open menu"
            >
              <Menu className="w-5 h-5" />
            </button>
            <div className="text-sm font-medium text-slate-500 truncate">
              Workspace <span className="mx-1.5 text-slate-300">/</span>{' '}
              <span className="text-slate-900 font-semibold">{activeLabel}</span>
            </div>
          </div>

          <div className="flex items-center gap-3 shrink-0">
            <button
              onClick={() => navigate('upload')}
              className="px-4 py-2 text-xs font-semibold text-white bg-cyan-700 hover:bg-cyan-800 rounded-lg cursor-pointer whitespace-nowrap shrink-0"
            >
              Upload Documents
            </button>
          </div>
        </header>

        <main className="flex-1 p-6 max-w-7xl w-full mx-auto">
          {activeTab === 'overview' && <OverviewView onNavigate={navigate} />}
          {activeTab === 'upload' && (
            <UploadView onInspectDocument={(id) => navigate('extraction', id)} />
          )}
          {activeTab === 'documents' && (
            <DocumentsView
              onInspect={(id) => navigate('extraction', id)}
              onReview={(id) => navigate('review', id)}
              onDeleted={(id) => {
                if (selectedDocId === id) setSelectedDocId(null);
              }}
            />
          )}
          {activeTab === 'extraction' && (
            <ExtractionView
              selectedDocumentId={selectedDocId}
              onSelectDocument={(id) => setSelectedDocId(id)}
              onGoToReview={(id) => navigate('review', id)}
            />
          )}
          {activeTab === 'validation' && (
            <ValidationView onOpenReview={(id) => navigate('review', id)} />
          )}
          {activeTab === 'verification' && <CrossVerificationView />}
          {activeTab === 'review' && (
            <ManualReviewView
              selectedDocumentId={selectedDocId}
              onSelectDocument={(id) => setSelectedDocId(id)}
            />
          )}
          {activeTab === 'search' && (
            <SearchView onInspectDocument={(id) => navigate('extraction', id)} />
          )}
          {activeTab === 'jobs' && <JobsView />}
          {activeTab === 'settings' && <SettingsView currentUser={user} />}
        </main>
      </div>
    </div>
  );
}
