import { useState } from 'react';
import { api } from '../lib/api';
import { Icon, LogoMark } from '../components/Icons';
import type { User } from '../lib/types';

const FEATURES = [
  { icon: '⚡', title: 'Durable realtime delivery', desc: 'Socket.IO fan-out with an idempotent, persisted write path — retries never duplicate, reconnects recover missed messages.' },
  { icon: '✦', title: 'AI built in, never in the way', desc: 'Aria summarizes threads, extracts action items and drafts replies. Core chat keeps working when the AI provider is down.' },
  { icon: '🛡', title: 'Secure by construction', desc: 'Argon2id hashing, rotating refresh sessions, per-conversation authorization on every read and write.' },
];

export function AuthPage({ onAuthed }: { onAuthed: (user: User) => void }) {
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const user =
        mode === 'login'
          ? await api.login({ email, password })
          : await api.register({ email, displayName, password });
      onAuthed(user);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Something went wrong');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="auth-shell">
      <aside className="auth-side">
        <div className="brand">
          <LogoMark />
          <span>
            Chat Platform
            <small>modular monolith · clean architecture</small>
          </span>
        </div>
        <h1>
          Conversations that feel
          <br />
          <span className="grad">instant, reliable, and smart.</span>
        </h1>
        <p className="lead">
          A production-shaped realtime chat platform: durable messaging, presence, receipts,
          search, attachments — plus an AI assistant that helps your team move faster.
        </p>
        <div className="auth-features">
          {FEATURES.map((f) => (
            <div className="auth-feature" key={f.title}>
              <div className="fi">{f.icon}</div>
              <div>
                <div className="ft">{f.title}</div>
                <div className="fd">{f.desc}</div>
              </div>
            </div>
          ))}
        </div>
        <div className="arch-note">
          Reference implementation of the <em>Real-Time Chat Application Architecture Blueprint</em> — event outbox,
          job queue workers, provider-independent AI module, and a Postgres-portable schema.
        </div>
      </aside>

      <main className="auth-main">
        <div className="auth-card">
          <div className="auth-tabs" role="tablist">
            <button role="tab" aria-selected={mode === 'login'} className={mode === 'login' ? 'active' : ''} onClick={() => { setMode('login'); setError(null); }}>
              Sign in
            </button>
            <button role="tab" aria-selected={mode === 'register'} className={mode === 'register' ? 'active' : ''} onClick={() => { setMode('register'); setError(null); }}>
              Create account
            </button>
          </div>

          <h2>{mode === 'login' ? 'Welcome back' : 'Create your account'}</h2>
          <p className="sub">{mode === 'login' ? 'Sign in to continue your conversations.' : 'Join the workspace — it takes 10 seconds.'}</p>

          <form onSubmit={submit}>
            {mode === 'register' && (
              <div className="field">
                <label className="label" htmlFor="name">Display name</label>
                <input id="name" className="input" value={displayName} onChange={(e) => setDisplayName(e.target.value)}
                  placeholder="Ada Lovelace" autoComplete="name" required minLength={2} />
              </div>
            )}
            <div className="field">
              <label className="label" htmlFor="email">Email</label>
              <input id="email" className="input" type="email" value={email} onChange={(e) => setEmail(e.target.value)}
                placeholder="you@company.com" autoComplete="email" required />
            </div>
            <div className="field">
              <label className="label" htmlFor="password">Password</label>
              <input id="password" className="input" type="password" value={password} onChange={(e) => setPassword(e.target.value)}
                placeholder={mode === 'register' ? 'At least 8 characters' : '••••••••'}
                autoComplete={mode === 'register' ? 'new-password' : 'current-password'} required minLength={mode === 'register' ? 8 : 1} />
            </div>
            {error && <div className="error-text" role="alert">{error}</div>}
            <button className="btn primary block" type="submit" disabled={busy} style={{ marginTop: 6, padding: '11px 14px' }}>
              {busy ? <span className="spinner" /> : <Icon name={mode === 'login' ? 'logout' : 'plus'} size={16} />}
              {mode === 'login' ? 'Sign in' : 'Create account'}
            </button>
          </form>

          <div className="auth-foot-note">
            Sessions use short-lived access tokens with rotating refresh cookies.
          </div>
        </div>
      </main>
    </div>
  );
}
