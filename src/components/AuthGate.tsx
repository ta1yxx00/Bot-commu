import React, {useState} from 'react';
import {KeyRound, Lock, ShieldCheck, Sun, Moon} from 'lucide-react';
import {apiRequest, ApiError} from '../lib/api';
import type {AuthStatusResponse} from '../lib/discordTypes';

interface AuthGateProps {
  mode: AuthStatusResponse['mode'];
  dark: boolean;
  onToggleTheme: () => void;
  onAuthenticated: (token: string) => void;
}

export function AuthGate({
  mode,
  dark,
  onToggleTheme,
  onAuthenticated,
}: AuthGateProps) {
  const [passcode, setPasscode] = useState('');
  const [confirmPasscode, setConfirmPasscode] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const isClaim = mode === 'unclaimed';

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);

    const trimmed = passcode.trim();
    if (isClaim) {
      if (trimmed.length < 8) {
        setError('Le mot de passe doit contenir au moins 8 caractères.');
        return;
      }
      if (trimmed !== confirmPasscode.trim()) {
        setError('Les deux mots de passe ne correspondent pas.');
        return;
      }
    } else if (!trimmed) {
      setError('Veuillez saisir votre mot de passe.');
      return;
    }

    setSubmitting(true);
    try {
      const endpoint = isClaim ? '/api/auth/claim' : '/api/auth/login';
      const data = await apiRequest<{token: string}>(endpoint, {
        method: 'POST',
        body: {passcode: trimmed},
      });
      onAuthenticated(data.token);
    } catch (err) {
      if (err instanceof ApiError) {
        setError(err.message);
      } else {
        setError('Impossible de joindre le serveur.');
      }
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="min-h-screen bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 flex flex-col">
      <header className="flex items-center justify-between gap-8 px-6 py-4 border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
        <span className="text-lg font-bold tracking-tight whitespace-nowrap shrink-0">
          BotDesk
        </span>
        <div className="flex items-center gap-3 shrink-0">
          <button
            type="button"
            onClick={onToggleTheme}
            className="inline-flex items-center gap-2 px-3 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700 transition-colors whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-indigo-600"
            aria-label={dark ? 'Passer au thème clair' : 'Passer au thème sombre'}
          >
            {dark ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
            <span>{dark ? 'Clair' : 'Sombre'}</span>
          </button>
        </div>
      </header>

      <main className="flex-1 flex items-center justify-center p-6">
        <div className="w-full max-w-md bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-8">
          <div className="flex items-center gap-3 mb-4">
            <div className="w-10 h-10 rounded-lg bg-indigo-50 dark:bg-indigo-950/60 border border-indigo-200 dark:border-indigo-800 flex items-center justify-center text-indigo-600 dark:text-indigo-400 shrink-0">
              {isClaim ? <ShieldCheck className="w-5 h-5" /> : <Lock className="w-5 h-5" />}
            </div>
            <div>
              <h1 className="text-xl font-semibold tracking-tight">
                {isClaim
                  ? 'Initialiser l’accès administrateur'
                  : 'Connexion à la console'}
              </h1>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                {isClaim
                  ? 'Première ouverture · Protégez le pilotage de votre bot'
                  : mode === 'env_passcode'
                    ? 'Vérification par ADMIN_PASSCODE serveur'
                    : 'Accès protégé par mot de passe administrateur'}
              </p>
            </div>
          </div>

          <p className="text-sm text-slate-600 dark:text-slate-300 leading-relaxed mb-6">
            {isClaim
              ? 'Définissez un mot de passe administrateur pour verrouiller l’accès à votre console Discord avant toute utilisation.'
              : 'Saisissez votre mot de passe administrateur pour accéder à la passerelle Discord, aux serveurs et à l’envoi de messages.'}
          </p>

          <form onSubmit={handleSubmit} className="space-y-4">
            <div>
              <label
                htmlFor="admin-passcode"
                className="block text-sm font-medium text-slate-700 dark:text-slate-200 mb-1.5"
              >
                {isClaim ? 'Nouveau mot de passe (8 caractères min.)' : 'Mot de passe administrateur'}
              </label>
              <div className="relative">
                <input
                  id="admin-passcode"
                  type="password"
                  autoComplete={isClaim ? 'new-password' : 'current-password'}
                  value={passcode}
                  onChange={(e) => setPasscode(e.target.value)}
                  placeholder="••••••••••••"
                  className="w-full px-3.5 py-2.5 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-indigo-600"
                />
              </div>
            </div>

            {isClaim && (
              <div>
                <label
                  htmlFor="admin-passcode-confirm"
                  className="block text-sm font-medium text-slate-700 dark:text-slate-200 mb-1.5"
                >
                  Confirmer le mot de passe
                </label>
                <input
                  id="admin-passcode-confirm"
                  type="password"
                  autoComplete="new-password"
                  value={confirmPasscode}
                  onChange={(e) => setConfirmPasscode(e.target.value)}
                  placeholder="••••••••••••"
                  className="w-full px-3.5 py-2.5 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-indigo-600"
                />
              </div>
            )}

            {error && (
              <div
                role="alert"
                className="px-3.5 py-2.5 rounded-lg bg-red-50 dark:bg-red-950/50 border border-red-200 dark:border-red-900 text-xs text-red-700 dark:text-red-300"
              >
                {error}
              </div>
            )}

            <button
              type="submit"
              disabled={submitting}
              className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 text-sm font-semibold rounded-lg bg-indigo-600 hover:bg-indigo-700 disabled:opacity-60 text-white transition-colors whitespace-nowrap focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600"
            >
              <KeyRound className="w-4 h-4" />
              <span>
                {submitting
                  ? 'Vérification...'
                  : isClaim
                    ? 'Enregistrer et ouvrir la console'
                    : 'Déverrouiller la console'}
              </span>
            </button>
          </form>
        </div>
      </main>
    </div>
  );
}
