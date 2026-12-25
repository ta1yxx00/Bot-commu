import React, {useCallback, useEffect, useMemo, useState} from 'react';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Download,
  LogOut,
  Menu,
  Moon,
  Radio,
  RefreshCw,
  Search,
  Server,
  ShieldAlert,
  Sliders,
  Slash,
  Sun,
  Terminal,
  X,
  XCircle,
} from 'lucide-react';
import {AuthGate} from './components/AuthGate';
import {GuildExplorer} from './components/GuildExplorer';
import {apiRequest, ApiError} from './lib/api';
import type {
  ApplicationCommandItem,
  AuthStatusResponse,
  BotCatalogResponse,
  BotOverviewResponse,
  GatewayLogEntry,
  GuildConfigSummary,
  GuildSummary,
  PresenceActivityKind,
  PresenceStatus,
} from './lib/discordTypes';

type NavSection = 'overview' | 'guilds' | 'commands' | 'config' | 'logs';

const NAV_ITEMS: Array<{
  id: NavSection;
  label: string;
  icon: React.ComponentType<{className?: string}>;
}> = [
  {id: 'overview', label: 'Vue d’ensemble', icon: Activity},
  {id: 'guilds', label: 'Serveurs & Salons', icon: Server},
  {id: 'commands', label: 'Commandes (-help)', icon: Slash},
  {id: 'config', label: 'Configuration (-config)', icon: Sliders},
  {id: 'logs', label: 'Journal Gateway', icon: Terminal},
];

const CARD_THEME_LABELS: Record<GuildConfigSummary['cardTheme'], string> = {
  sakura: 'Sakura Rose',
  obsidian: 'Obsidienne',
  royal_gold: 'Or Royal',
  emerald: 'Émeraude',
  crimson: 'Pourpre',
  ocean: 'Océan Nuit',
};

function formatUptime(uptimeMs: number | null): string {
  if (uptimeMs === null || uptimeMs < 0) return '—';
  const totalSec = Math.floor(uptimeMs / 1000);
  const days = Math.floor(totalSec / 86400);
  const hours = Math.floor((totalSec % 86400) / 3600);
  const minutes = Math.floor((totalSec % 3600) / 60);
  if (days > 0) return `${days}j ${hours}h ${minutes}m`;
  if (hours > 0) return `${hours}h ${minutes}m`;
  return `${minutes}m ${totalSec % 60}s`;
}

export default function App() {
  const [dark, setDark] = useState<boolean>(() => {
    if (typeof document !== 'undefined') {
      return document.documentElement.classList.contains('dark');
    }
    return false;
  });

  useEffect(() => {
    document.documentElement.classList.toggle('dark', dark);
  }, [dark]);

  // Session token kept strictly in React memory
  const [sessionToken, setSessionToken] = useState<string | null>(null);
  const [authStatus, setAuthStatus] = useState<AuthStatusResponse | null>(null);
  const [authLoading, setAuthLoading] = useState(true);

  const [activeSection, setActiveSection] = useState<NavSection>('overview');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const [overview, setOverview] = useState<BotOverviewResponse | null>(null);
  const [guilds, setGuilds] = useState<GuildSummary[]>([]);
  const [slashCommands, setSlashCommands] = useState<ApplicationCommandItem[]>([]);
  const [catalog, setCatalog] = useState<BotCatalogResponse | null>(null);
  const [logs, setLogs] = useState<GatewayLogEntry[]>([]);

  const [loadingOverview, setLoadingOverview] = useState(false);
  const [loadingGuilds, setLoadingGuilds] = useState(false);
  const [loadingCommands, setLoadingCommands] = useState(false);
  const [reconnecting, setReconnecting] = useState(false);
  const [exportingCode, setExportingCode] = useState(false);

  // Presence form state
  const [presenceStatus, setPresenceStatus] = useState<PresenceStatus>('online');
  const [activityKind, setActivityKind] =
    useState<PresenceActivityKind>('Watching');
  const [activityName, setActivityName] = useState('-help · En ligne 24/7');
  const [presenceInitialized, setPresenceInitialized] = useState(false);
  const [savingPresence, setSavingPresence] = useState(false);
  const [presenceNotice, setPresenceNotice] = useState<string | null>(null);

  // Guild Config editor state
  const [selectedConfigGuildId, setSelectedConfigGuildId] = useState<string>('');
  const [guildConfig, setGuildConfig] = useState<GuildConfigSummary | null>(null);
  const [loadingConfig, setLoadingConfig] = useState(false);
  const [savingConfig, setSavingConfig] = useState(false);
  const [configNotice, setConfigNotice] = useState<string | null>(null);

  // Filters
  const [commandSearch, setCommandSearch] = useState('');
  const [selectedCategory, setSelectedCategory] = useState<string>('all');
  const [logFilter, setLogFilter] = useState<'all' | GatewayLogEntry['level']>('all');

  const loadAuthStatus = useCallback(async () => {
    try {
      const status = await apiRequest<AuthStatusResponse>('/api/auth/status');
      setAuthStatus(status);
    } catch {
      setAuthStatus({mode: 'unclaimed', authenticated: false});
    } finally {
      setAuthLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAuthStatus();
  }, [loadAuthStatus]);

  const handleUnauthorized = useCallback(() => {
    setSessionToken(null);
    void loadAuthStatus();
  }, [loadAuthStatus]);

  const fetchOverviewAndLogs = useCallback(
    async (token: string) => {
      try {
        const [ov, lg] = await Promise.all([
          apiRequest<BotOverviewResponse>('/api/bot/overview', {token}),
          apiRequest<{logs: GatewayLogEntry[]}>('/api/bot/logs', {token}),
        ]);
        setOverview(ov);
        setLogs(lg.logs);
        if (!presenceInitialized) {
          setPresenceStatus(ov.presence.status);
          setActivityKind(ov.presence.activityKind);
          setActivityName(ov.presence.activityName);
          setPresenceInitialized(true);
        }
      } catch (err) {
        if (err instanceof ApiError && err.status === 401) {
          handleUnauthorized();
        }
      }
    },
    [handleUnauthorized, presenceInitialized]
  );

  const fetchGuilds = useCallback(
    async (token: string) => {
      setLoadingGuilds(true);
      try {
        const data = await apiRequest<{guilds: GuildSummary[]}>(
          '/api/bot/guilds',
          {token}
        );
        setGuilds(data.guilds);
        if (data.guilds.length > 0) {
          setSelectedConfigGuildId((prev) =>
            prev && data.guilds.some((g) => g.id === prev) ? prev : data.guilds[0].id
          );
        }
      } catch (err) {
        if (err instanceof ApiError && err.status === 401) {
          handleUnauthorized();
        }
      } finally {
        setLoadingGuilds(false);
      }
    },
    [handleUnauthorized]
  );

  const fetchCommandsAndCatalog = useCallback(
    async (token: string) => {
      setLoadingCommands(true);
      try {
        const [cat, slash] = await Promise.all([
          apiRequest<BotCatalogResponse>('/api/bot/catalog', {token}),
          apiRequest<{commands: ApplicationCommandItem[]}>('/api/bot/commands', {token}),
        ]);
        setCatalog(cat);
        setSlashCommands(slash.commands);
      } catch (err) {
        if (err instanceof ApiError && err.status === 401) {
          handleUnauthorized();
        }
      } finally {
        setLoadingCommands(false);
      }
    },
    [handleUnauthorized]
  );

  const fetchGuildConfig = useCallback(
    async (token: string, guildId: string) => {
      if (!guildId) return;
      setLoadingConfig(true);
      setConfigNotice(null);
      try {
        const cfg = await apiRequest<GuildConfigSummary>(
          `/api/bot/guilds/${guildId}/config`,
          {token}
        );
        setGuildConfig(cfg);
      } catch (err) {
        if (err instanceof ApiError && err.status === 401) {
          handleUnauthorized();
        }
      } finally {
        setLoadingConfig(false);
      }
    },
    [handleUnauthorized]
  );

  useEffect(() => {
    if (!sessionToken) return;
    setLoadingOverview(true);
    void Promise.all([
      fetchOverviewAndLogs(sessionToken),
      fetchGuilds(sessionToken),
      fetchCommandsAndCatalog(sessionToken),
    ]).finally(() => setLoadingOverview(false));

    const timer = window.setInterval(() => {
      void fetchOverviewAndLogs(sessionToken);
    }, 3500);
    return () => window.clearInterval(timer);
  }, [sessionToken, fetchOverviewAndLogs, fetchGuilds, fetchCommandsAndCatalog]);

  useEffect(() => {
    if (!sessionToken || !selectedConfigGuildId) return;
    void fetchGuildConfig(sessionToken, selectedConfigGuildId);
  }, [sessionToken, selectedConfigGuildId, fetchGuildConfig]);

  async function handleReconnect() {
    if (!sessionToken) return;
    setReconnecting(true);
    try {
      const ov = await apiRequest<BotOverviewResponse>('/api/bot/reconnect', {
        method: 'POST',
        token: sessionToken,
      });
      setOverview(ov);
      await Promise.all([
        fetchGuilds(sessionToken),
        fetchCommandsAndCatalog(sessionToken),
        fetchOverviewAndLogs(sessionToken),
      ]);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        handleUnauthorized();
      }
    } finally {
      setReconnecting(false);
    }
  }

  async function handleExportBotCode() {
    if (!sessionToken) return;
    setExportingCode(true);
    try {
      const res = await fetch('/api/bot/export', {
        headers: {Authorization: `Bearer ${sessionToken}`},
      });
      if (res.status === 401) {
        handleUnauthorized();
        return;
      }
      if (!res.ok) {
        throw new Error('Échec de l’export ZIP.');
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = 'bot-discord-code.zip';
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
    } catch {
      // handled silently in header action
    } finally {
      setExportingCode(false);
    }
  }

  async function handleSavePresence(e: React.FormEvent) {
    e.preventDefault();
    if (!sessionToken) return;
    setSavingPresence(true);
    setPresenceNotice(null);
    try {
      await apiRequest('/api/bot/presence', {
        method: 'POST',
        token: sessionToken,
        body: {
          status: presenceStatus,
          activityKind,
          activityName,
        },
      });
      setPresenceNotice('Présence mise à jour sur Discord.');
      await fetchOverviewAndLogs(sessionToken);
    } catch (err) {
      setPresenceNotice(
        err instanceof ApiError
          ? err.message
          : 'Impossible de mettre à jour la présence.'
      );
    } finally {
      setSavingPresence(false);
    }
  }

  async function handleSaveGuildConfig(e: React.FormEvent) {
    e.preventDefault();
    if (!sessionToken || !guildConfig) return;
    setSavingConfig(true);
    setConfigNotice(null);
    try {
      const updated = await apiRequest<GuildConfigSummary>(
        `/api/bot/guilds/${guildConfig.guildId}/config`,
        {
          method: 'POST',
          token: sessionToken,
          body: guildConfig,
        }
      );
      setGuildConfig(updated);
      setConfigNotice('Configuration enregistrée pour ce serveur.');
      await fetchOverviewAndLogs(sessionToken);
    } catch (err) {
      setConfigNotice(
        err instanceof ApiError
          ? err.message
          : 'Impossible de sauvegarder la configuration.'
      );
    } finally {
      setSavingConfig(false);
    }
  }

  async function handleLogout() {
    if (sessionToken) {
      try {
        await apiRequest('/api/auth/logout', {
          method: 'POST',
          token: sessionToken,
        });
      } catch {
        // ignore network errors
      }
    }
    setSessionToken(null);
    setOverview(null);
    setGuilds([]);
    setSlashCommands([]);
    setCatalog(null);
    setLogs([]);
    void loadAuthStatus();
  }

  const filteredCatalogCommands = useMemo(() => {
    if (!catalog) return [];
    const q = commandSearch.trim().toLowerCase();
    return catalog.commands.filter((cmd) => {
      if (selectedCategory !== 'all' && cmd.category !== selectedCategory) {
        return false;
      }
      if (!q) return true;
      return (
        cmd.name.toLowerCase().includes(q) ||
        cmd.description.toLowerCase().includes(q) ||
        cmd.usage.toLowerCase().includes(q) ||
        cmd.aliases.some((a) => a.toLowerCase().includes(q))
      );
    });
  }, [catalog, commandSearch, selectedCategory]);

  const filteredLogs = useMemo(() => {
    if (logFilter === 'all') return logs;
    return logs.filter((entry) => entry.level === logFilter);
  }, [logs, logFilter]);

  if (authLoading) {
    return (
      <div className="min-h-screen bg-slate-50 dark:bg-slate-950 flex items-center justify-center">
        <p className="text-sm text-slate-500 dark:text-slate-400">
          Chargement de la console...
        </p>
      </div>
    );
  }

  if (!sessionToken) {
    return (
      <AuthGate
        mode={authStatus?.mode ?? 'unclaimed'}
        dark={dark}
        onToggleTheme={() => setDark((d) => !d)}
        onAuthenticated={(token) => setSessionToken(token)}
      />
    );
  }

  const currentNavLabel =
    NAV_ITEMS.find((item) => item.id === activeSection)?.label || 'Vue d’ensemble';

  const statusMeta = (() => {
    switch (overview?.state) {
      case 'ready':
        return {
          label: 'En ligne 24/7',
          textClass: 'text-emerald-700 dark:text-emerald-400',
          Icon: CheckCircle2,
        };
      case 'connecting':
        return {
          label: 'Connexion',
          textClass: 'text-amber-700 dark:text-amber-400',
          Icon: Radio,
        };
      case 'error':
        return {
          label: 'Reconnexion',
          textClass: 'text-red-700 dark:text-red-400',
          Icon: XCircle,
        };
      default:
        return {
          label: 'Non configuré',
          textClass: 'text-slate-600 dark:text-slate-400',
          Icon: AlertTriangle,
        };
    }
  })();

  const StatusIcon = statusMeta.Icon;

  return (
    <div className="min-h-screen bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 flex">
      {/* Desktop Sidebar */}
      <aside className="hidden lg:flex lg:w-64 lg:flex-col border-r border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shrink-0">
        <div className="px-6 py-5 border-b border-slate-200 dark:border-slate-800">
          <span className="text-lg font-bold tracking-tight whitespace-nowrap">
            BotDesk
          </span>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            Bot Discord français · Préfixe -
          </p>
        </div>

        <nav className="flex-1 p-4 space-y-1">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = activeSection === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveSection(item.id)}
                className={`w-full flex items-center gap-3 px-3.5 py-2.5 text-sm font-medium rounded-lg transition-colors whitespace-nowrap ${
                  active
                    ? 'bg-indigo-600 text-white'
                    : 'text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                }`}
              >
                <Icon className="w-4 h-4 shrink-0" />
                <span>{item.label}</span>
              </button>
            );
          })}
        </nav>

        {/* Bot Identity Footer in Sidebar */}
        <div className="p-4 border-t border-slate-200 dark:border-slate-800">
          {overview?.botUser ? (
            <div className="flex items-center gap-3">
              {overview.botUser.avatarUrl ? (
                <img
                  src={overview.botUser.avatarUrl}
                  alt={overview.botUser.username}
                  referrerPolicy="no-referrer"
                  className="w-9 h-9 rounded-full object-cover shrink-0 bg-slate-200 dark:bg-slate-800"
                />
              ) : (
                <div className="w-9 h-9 rounded-full bg-indigo-100 dark:bg-indigo-950 text-indigo-700 dark:text-indigo-300 flex items-center justify-center text-xs font-bold shrink-0">
                  {overview.botUser.username.slice(0, 2).toUpperCase()}
                </div>
              )}
              <div className="min-w-0">
                <p className="text-sm font-semibold truncate">
                  {overview.botUser.username}
                </p>
                <p
                  className={`text-xs flex items-center gap-1 font-medium ${statusMeta.textClass}`}
                >
                  <StatusIcon className="w-3.5 h-3.5 shrink-0" />
                  <span>{statusMeta.label}</span>
                </p>
              </div>
            </div>
          ) : (
            <div className="text-xs text-slate-500 dark:text-slate-400">
              <p className="font-medium text-slate-700 dark:text-slate-300">
                Bot Discord
              </p>
              <p className={`mt-0.5 flex items-center gap-1 ${statusMeta.textClass}`}>
                <StatusIcon className="w-3.5 h-3.5 shrink-0" />
                <span>{statusMeta.label}</span>
              </p>
            </div>
          )}
        </div>
      </aside>

      {/* Main Column */}
      <div className="flex-1 flex flex-col min-w-0">
        {/* Top Bar */}
        <header className="h-16 px-4 sm:px-6 border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 flex items-center justify-between gap-4 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen((v) => !v)}
              className="lg:hidden p-2 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200"
              aria-label="Ouvrir le menu"
            >
              {mobileMenuOpen ? (
                <X className="w-4 h-4" />
              ) : (
                <Menu className="w-4 h-4" />
              )}
            </button>
            <div className="flex items-center gap-2 text-sm min-w-0">
              <span className="text-slate-500 dark:text-slate-400 whitespace-nowrap">
                Console
              </span>
              <span aria-hidden="true" className="text-slate-400">
                /
              </span>
              <span className="font-semibold text-slate-900 dark:text-slate-100 truncate">
                {currentNavLabel}
              </span>
            </div>
          </div>

          <div className="flex items-center gap-2.5 shrink-0">
            <button
              type="button"
              onClick={() => setDark((d) => !d)}
              aria-label={dark ? 'Passer au thème clair' : 'Passer au thème sombre'}
              className="p-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700 transition-colors"
            >
              {dark ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
            </button>

            <button
              type="button"
              onClick={() => void handleExportBotCode()}
              disabled={exportingCode}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700 disabled:opacity-60 transition-colors whitespace-nowrap shrink-0"
            >
              <Download className="w-3.5 h-3.5" />
              <span>{exportingCode ? 'Export...' : 'Exporter (.zip)'}</span>
            </button>

            <button
              type="button"
              onClick={() => void handleReconnect()}
              disabled={reconnecting}
              className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-semibold rounded-lg bg-indigo-600 hover:bg-indigo-700 disabled:opacity-60 text-white transition-colors whitespace-nowrap shrink-0"
            >
              <RefreshCw
                className={`w-3.5 h-3.5 ${reconnecting ? 'animate-spin' : ''}`}
              />
              <span>{reconnecting ? 'Connexion...' : 'Reconnecter'}</span>
            </button>

            <button
              type="button"
              onClick={() => void handleLogout()}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0"
            >
              <LogOut className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Déconnexion</span>
            </button>
          </div>
        </header>

        {/* Mobile Drawer Navigation */}
        {mobileMenuOpen && (
          <div className="lg:hidden border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3 flex flex-wrap gap-2">
            {NAV_ITEMS.map((item) => {
              const Icon = item.icon;
              const active = activeSection === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => {
                    setActiveSection(item.id);
                    setMobileMenuOpen(false);
                  }}
                  className={`inline-flex items-center gap-2 px-3 py-2 text-xs font-medium rounded-lg whitespace-nowrap ${
                    active
                      ? 'bg-indigo-600 text-white'
                      : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5" />
                  <span>{item.label}</span>
                </button>
              );
            })}
          </div>
        )}

        {/* Main Content Viewport */}
        <main className="flex-1 p-5 sm:p-8 max-w-7xl w-full mx-auto space-y-6">
          {/* Missing Token / Error Guidance */}
          {overview && !overview.tokenConfigured && (
            <section className="bg-white dark:bg-slate-900 border border-amber-300 dark:border-amber-800 rounded-xl p-6 space-y-3">
              <div className="flex items-start gap-3">
                <ShieldAlert className="w-5 h-5 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
                <div className="space-y-2">
                  <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                    Jeton Discord requis côté serveur
                  </h2>
                  <p className="text-sm text-slate-600 dark:text-slate-300 leading-relaxed max-w-3xl">
                    Pour protéger vos identifiants, aucun jeton n’est stocké dans le code source. Ajoutez la variable{' '}
                    <code className="font-mono text-xs px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800">
                      DISCORD_BOT_TOKEN
                    </code>{' '}
                    dans le panneau <strong>Secrets</strong> de votre projet, puis cliquez sur <strong>Reconnecter</strong>.
                  </p>
                </div>
              </div>
            </section>
          )}

          {overview?.lastError && (
            <section
              role="alert"
              className="bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 rounded-xl p-4 flex items-start gap-3"
            >
              <XCircle className="w-5 h-5 text-red-600 dark:text-red-400 shrink-0 mt-0.5" />
              <div>
                <p className="text-sm font-semibold text-red-800 dark:text-red-300">
                  Échec de connexion à Discord
                </p>
                <p className="text-xs text-red-700 dark:text-red-300 mt-0.5">
                  {overview.lastError}
                </p>
              </div>
            </section>
          )}

          {overview?.privilegedIntentsMissing && (
            <section className="bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-900 rounded-xl p-4 flex items-start gap-3">
              <AlertTriangle className="w-5 h-5 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
              <p className="text-xs text-amber-800 dark:text-amber-200 leading-relaxed">
                Les intents privilégiés sont désactivés dans votre portail Discord. Activez{' '}
                <strong>Message Content Intent</strong> et <strong>Server Members Intent</strong> (Discord Developer Portal &rarr; Bot) puis cliquez sur <strong>Reconnecter</strong> pour activer les commandes{' '}
                <code className="font-mono">-help</code>, <code className="font-mono">-config</code> et la sécurité anti-raid.
              </p>
            </section>
          )}

          {/* Section 1: Overview */}
          {activeSection === 'overview' && (
            <div className="space-y-6">
              <section className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5">
                  <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
                    État Gateway
                  </p>
                  <p
                    className={`mt-2 text-xl font-semibold flex items-center gap-2 ${statusMeta.textClass}`}
                  >
                    <StatusIcon className="w-5 h-5 shrink-0" />
                    <span>{statusMeta.label}</span>
                  </p>
                  <p className="mt-1 text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                    Disponibilité : {formatUptime(overview?.uptimeMs ?? null)} · Auto-reconnexion active
                  </p>
                </div>

                <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5">
                  <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
                    Latence WebSocket
                  </p>
                  <p className="mt-2 text-2xl font-semibold font-mono tabular-nums text-slate-900 dark:text-slate-100">
                    {overview?.pingMs !== null && overview?.pingMs !== undefined
                      ? `${overview.pingMs} ms`
                      : '—'}
                  </p>
                  <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                    Passerelle temps réel Discord
                  </p>
                </div>

                <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5">
                  <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
                    Commandes unifiées (-help)
                  </p>
                  <p className="mt-2 text-2xl font-semibold font-mono tabular-nums text-slate-900 dark:text-slate-100">
                    {overview?.unifiedCommandsCount ?? catalog?.commands.length ?? '—'}
                  </p>
                  <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                    Préfixe unique <code className="font-mono">-</code> · Sans doublons
                  </p>
                </div>

                <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5">
                  <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
                    Serveurs &amp; Membres
                  </p>
                  <p className="mt-2 text-2xl font-semibold font-mono tabular-nums text-slate-900 dark:text-slate-100">
                    {loadingOverview && !overview
                      ? '—'
                      : `${overview?.guildCount ?? 0} · ${(overview?.totalMembers ?? 0).toLocaleString('fr-FR')}`}
                  </p>
                  <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                    Guildes actives · Membres cumulés
                  </p>
                </div>
              </section>

              <section className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
                {/* Presence Editor */}
                <form
                  onSubmit={handleSavePresence}
                  className="lg:col-span-7 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 flex flex-col justify-between space-y-5"
                >
                  <div>
                    <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                      Présence et statut du bot
                    </h2>
                    <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                      Modifiez la disponibilité affichée et le texte d’activité du bot en temps réel.
                    </p>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 mt-5">
                      <div>
                        <label
                          htmlFor="presence-status"
                          className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5"
                        >
                          Disponibilité
                        </label>
                        <select
                          id="presence-status"
                          value={presenceStatus}
                          onChange={(e) =>
                            setPresenceStatus(e.target.value as PresenceStatus)
                          }
                          className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-indigo-600"
                        >
                          <option value="online">En ligne</option>
                          <option value="idle">Absent</option>
                          <option value="dnd">Ne pas déranger</option>
                          <option value="invisible">Invisible</option>
                        </select>
                      </div>

                      <div>
                        <label
                          htmlFor="activity-kind"
                          className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5"
                        >
                          Type d’activité
                        </label>
                        <select
                          id="activity-kind"
                          value={activityKind}
                          onChange={(e) =>
                            setActivityKind(e.target.value as PresenceActivityKind)
                          }
                          className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-indigo-600"
                        >
                          <option value="None">Aucune</option>
                          <option value="Playing">Joue à</option>
                          <option value="Watching">Regarde</option>
                          <option value="Listening">Écoute</option>
                          <option value="Competing">En compétition</option>
                          <option value="Custom">Personnalisé</option>
                        </select>
                      </div>
                    </div>

                    <div className="mt-4">
                      <label
                        htmlFor="activity-name"
                        className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5"
                      >
                        Texte de l’activité
                      </label>
                      <input
                        id="activity-name"
                        type="text"
                        maxLength={128}
                        disabled={activityKind === 'None'}
                        value={activityName}
                        onChange={(e) => setActivityName(e.target.value)}
                        placeholder="Ex. : -help · En ligne 24/7"
                        className="w-full px-3.5 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 disabled:opacity-50 focus:outline-none focus:ring-2 focus:ring-indigo-600"
                      />
                    </div>
                  </div>

                  <div className="flex items-center justify-between gap-4 pt-2 border-t border-slate-200 dark:border-slate-800">
                    <span className="text-xs text-slate-500 dark:text-slate-400">
                      {presenceNotice || ''}
                    </span>
                    <button
                      type="submit"
                      disabled={savingPresence || overview?.state !== 'ready'}
                      className="px-4 py-2 text-xs font-semibold rounded-lg bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white transition-colors whitespace-nowrap"
                    >
                      {savingPresence ? 'Application...' : 'Appliquer la présence'}
                    </button>
                  </div>
                </form>

                {/* Bot Profile & 24/7 Summary */}
                <div className="lg:col-span-5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 flex flex-col justify-between space-y-6">
                  <div>
                    <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                      Identité &amp; Continuité 24/7
                    </h2>
                    <dl className="mt-4 divide-y divide-slate-200 dark:divide-slate-800 text-sm">
                      <div className="py-2.5 flex items-center justify-between gap-4">
                        <dt className="text-slate-500 dark:text-slate-400">Compte bot</dt>
                        <dd className="font-medium text-slate-900 dark:text-slate-100 truncate">
                          {overview?.botUser?.tag || '—'}
                        </dd>
                      </div>
                      <div className="py-2.5 flex items-center justify-between gap-4">
                        <dt className="text-slate-500 dark:text-slate-400">Identifiant</dt>
                        <dd className="font-mono text-xs tabular-nums text-slate-900 dark:text-slate-100">
                          {overview?.botUser?.id || '—'}
                        </dd>
                      </div>
                      <div className="py-2.5 flex items-center justify-between gap-4">
                        <dt className="text-slate-500 dark:text-slate-400">Langue du bot</dt>
                        <dd className="text-slate-900 dark:text-slate-100">
                          Français (unifié)
                        </dd>
                      </div>
                      <div className="py-2.5 flex items-center justify-between gap-4">
                        <dt className="text-slate-500 dark:text-slate-400">Maintien en ligne</dt>
                        <dd className="text-emerald-700 dark:text-emerald-400 font-medium">
                          Actif (24h/24 · 7j/7)
                        </dd>
                      </div>
                    </dl>
                  </div>

                  <div className="pt-4 border-t border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3">
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      Commandes Discord : <code className="font-mono">-help</code> et{' '}
                      <code className="font-mono">-config</code>
                    </p>
                    <button
                      type="button"
                      onClick={() => setActiveSection('config')}
                      className="px-3.5 py-2 text-xs font-semibold rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-800 dark:text-slate-100 transition-colors whitespace-nowrap"
                    >
                      Ouvrir -config
                    </button>
                  </div>
                </div>
              </section>
            </div>
          )}

          {/* Section 2: Guilds & Channels */}
          {activeSection === 'guilds' && (
            <GuildExplorer
              token={sessionToken}
              botState={overview?.state ?? 'not_configured'}
              guilds={guilds}
              loadingGuilds={loadingGuilds}
              onRefreshGuilds={() => void fetchGuilds(sessionToken)}
            />
          )}

          {/* Section 3: Unified Command Catalog (.help) */}
          {activeSection === 'commands' && (
            <div className="space-y-6">
              <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
                <div className="p-5 border-b border-slate-200 dark:border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                  <div>
                    <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                      Panneau unifié <code className="font-mono">-help</code> — Toutes les commandes
                    </h2>
                    <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 tabular-nums">
                      {catalog?.commands.length ?? 0} commandes dédoublonnées · Préfixe par catégorie (
                      <code className="font-mono">-</code> pour Modération, Sanctions &amp; Aide) · Français
                    </p>
                  </div>
                  <div className="flex items-center gap-3">
                    <div className="relative">
                      <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                      <input
                        type="text"
                        value={commandSearch}
                        onChange={(e) => setCommandSearch(e.target.value)}
                        placeholder="Rechercher (-ban, -infosupport...)"
                        className="pl-9 pr-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-indigo-600"
                      />
                    </div>
                    <button
                      type="button"
                      onClick={() => void fetchCommandsAndCatalog(sessionToken)}
                      disabled={loadingCommands}
                      className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors whitespace-nowrap"
                    >
                      <RefreshCw
                        className={`w-3.5 h-3.5 ${loadingCommands ? 'animate-spin' : ''}`}
                      />
                      <span>Actualiser</span>
                    </button>
                  </div>
                </div>

                {/* Category Filter Bar */}
                {catalog && (
                  <div className="px-5 py-3 border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/50 flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={() => setSelectedCategory('all')}
                      className={`px-3 py-1.5 text-xs font-medium rounded-lg transition-colors ${
                        selectedCategory === 'all'
                          ? 'bg-indigo-600 text-white'
                          : 'bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-300'
                      }`}
                    >
                      Toutes ({catalog.commands.length})
                    </button>
                    {catalog.categories.map((cat) => (
                      <button
                        key={cat.id}
                        type="button"
                        onClick={() => setSelectedCategory(cat.id)}
                        className={`px-3 py-1.5 text-xs font-medium rounded-lg transition-colors whitespace-nowrap ${
                          selectedCategory === cat.id
                            ? 'bg-indigo-600 text-white'
                            : 'bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-300'
                        }`}
                      >
                        {cat.emoji} {cat.label} ({cat.count}){' '}
                        <code className="font-mono opacity-80">{cat.prefix}</code>
                      </button>
                    ))}
                  </div>
                )}

                {filteredCatalogCommands.length === 0 ? (
                  <div className="p-10 text-center text-sm text-slate-500 dark:text-slate-400">
                    Aucune commande ne correspond à votre recherche.
                  </div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left border-collapse">
                      <thead>
                        <tr className="border-b border-slate-200 dark:border-slate-800 text-xs font-medium text-slate-500 dark:text-slate-400 bg-slate-50 dark:bg-slate-950/50">
                          <th className="py-3 px-5">Syntaxe</th>
                          <th className="py-3 px-5">Description</th>
                          <th className="py-3 px-5 text-right">Niveau requis</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-200 dark:divide-slate-800 text-sm">
                        {filteredCatalogCommands.map((cmd) => (
                          <tr
                            key={cmd.name}
                            className="hover:bg-slate-50 dark:hover:bg-slate-800/40"
                          >
                            <td className="py-3 px-5 font-mono text-xs font-semibold text-indigo-700 dark:text-indigo-400 whitespace-nowrap">
                              {cmd.usage}
                            </td>
                            <td className="py-3 px-5 text-slate-700 dark:text-slate-300 text-xs sm:text-sm">
                              {cmd.description}
                              {cmd.aliases.length > 0 && (
                                <span className="ml-2 text-xs text-slate-500 dark:text-slate-400">
                                  · Alias : {cmd.aliases.map((a) => `${cmd.prefix}${a}`).join(', ')}
                                </span>
                              )}
                            </td>
                            <td className="py-3 px-5 text-right font-mono text-xs tabular-nums text-slate-600 dark:text-slate-400 whitespace-nowrap">
                              Perm {cmd.minPerm}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>

              {slashCommands.length > 0 && (
                <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
                  <div className="p-5 border-b border-slate-200 dark:border-slate-800">
                    <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                      Commandes slash applicatives détectées ({slashCommands.length})
                    </h3>
                  </div>
                  <div className="overflow-x-auto">
                    <table className="w-full text-left border-collapse">
                      <tbody className="divide-y divide-slate-200 dark:divide-slate-800 text-xs">
                        {slashCommands.map((cmd) => (
                          <tr key={cmd.id}>
                            <td className="py-2.5 px-5 font-mono font-semibold text-indigo-700 dark:text-indigo-400">
                              /{cmd.name}
                            </td>
                            <td className="py-2.5 px-5 text-slate-700 dark:text-slate-300">
                              {cmd.description}
                            </td>
                            <td className="py-2.5 px-5 text-slate-500 dark:text-slate-400 text-right">
                              {cmd.scope === 'global'
                                ? 'Globale'
                                : `Serveur · ${cmd.guildName || 'Inconnu'}`}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </section>
              )}
            </div>
          )}

          {/* Section 4: Interactive .config Panel per Server */}
          {activeSection === 'config' && (
            <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-6">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-slate-200 dark:border-slate-800 pb-4">
                <div>
                  <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                    Configuration du serveur (<code className="font-mono">-config</code>)
                  </h2>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                    Modifiez les mêmes paramètres que la commande Discord{' '}
                    <code className="font-mono">-config</code> directement depuis cette console.
                  </p>
                </div>

                {guilds.length > 0 && (
                  <select
                    value={selectedConfigGuildId}
                    onChange={(e) => setSelectedConfigGuildId(e.target.value)}
                    className="px-3 py-2 text-xs font-medium rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100"
                  >
                    {guilds.map((g) => (
                      <option key={g.id} value={g.id}>
                        {g.name} ({g.memberCount} membres)
                      </option>
                    ))}
                  </select>
                )}
              </div>

              {guilds.length === 0 ? (
                <p className="text-sm text-slate-500 dark:text-slate-400">
                  Aucun serveur connecté pour le moment. Connectez le bot puis actualisez.
                </p>
              ) : loadingConfig || !guildConfig ? (
                <p className="text-sm text-slate-500 dark:text-slate-400">
                  Chargement de la configuration du serveur...
                </p>
              ) : (
                <form onSubmit={handleSaveGuildConfig} className="space-y-6">
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                    <div>
                      <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                        Préfixe des commandes
                      </label>
                      <input
                        type="text"
                        maxLength={3}
                        value={guildConfig.prefix}
                        onChange={(e) =>
                          setGuildConfig({...guildConfig, prefix: e.target.value})
                        }
                        className="w-full px-3 py-2 text-sm font-mono rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                      />
                    </div>

                    <div>
                      <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                        Couleur des embeds (Hex)
                      </label>
                      <input
                        type="text"
                        maxLength={7}
                        value={guildConfig.themeColor}
                        onChange={(e) =>
                          setGuildConfig({...guildConfig, themeColor: e.target.value})
                        }
                        className="w-full px-3 py-2 text-sm font-mono rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                      />
                    </div>

                    <div>
                      <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                        Fond des cartes PNG
                      </label>
                      <select
                        value={guildConfig.cardTheme}
                        onChange={(e) =>
                          setGuildConfig({
                            ...guildConfig,
                            cardTheme: e.target.value as GuildConfigSummary['cardTheme'],
                          })
                        }
                        className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                      >
                        {(
                          Object.keys(CARD_THEME_LABELS) as Array<
                            GuildConfigSummary['cardTheme']
                          >
                        ).map((k) => (
                          <option key={k} value={k}>
                            {CARD_THEME_LABELS[k]}
                          </option>
                        ))}
                      </select>
                    </div>

                    <div>
                      <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                        Gains vocaux (coins / min)
                      </label>
                      <input
                        type="number"
                        min={0}
                        max={500}
                        value={guildConfig.voiceGainPerMin}
                        onChange={(e) =>
                          setGuildConfig({
                            ...guildConfig,
                            voiceGainPerMin: Number(e.target.value) || 0,
                          })
                        }
                        className="w-full px-3 py-2 text-sm font-mono rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                    {(
                      [
                        ['antiraidEnabled', 'Protection Anti-Raid'],
                        ['antinukeEnabled', 'Protection Anti-Nuke'],
                        ['antimoveEnabled', 'Protection Anti-Move'],
                        ['autoReconstructEnabled', 'Reconstruction auto'],
                        ['antilink', 'Anti-Lien'],
                        ['antispam', 'Anti-Spam'],
                        ['antimassmention', 'Anti Mass-Mention'],
                        ['lockdownActive', 'Lockdown serveur'],
                        ['useTimeoutForMute', 'Mute via Timeout Discord'],
                        ['welcomeEnabled', 'Messages de Bienvenue'],
                        ['boostEnabled', 'Annonces de Boost'],
                        ['publicEnabled', 'Commandes publiques'],
                      ] as const
                    ).map(([field, label]) => (
                      <label
                        key={field}
                        className="flex items-center justify-between gap-3 px-4 py-3 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/50 cursor-pointer"
                      >
                        <span className="text-xs font-medium text-slate-800 dark:text-slate-200">
                          {label}
                        </span>
                        <input
                          type="checkbox"
                          checked={Boolean(guildConfig[field])}
                          onChange={(e) =>
                            setGuildConfig({
                              ...guildConfig,
                              [field]: e.target.checked,
                            })
                          }
                          className="h-4 w-4 accent-indigo-600 rounded"
                        />
                      </label>
                    ))}
                  </div>

                  <div className="flex items-center justify-between gap-4 pt-3 border-t border-slate-200 dark:border-slate-800">
                    <span className="text-xs text-slate-500 dark:text-slate-400">
                      {configNotice || ''}
                    </span>
                    <button
                      type="submit"
                      disabled={savingConfig}
                      className="px-4 py-2 text-xs font-semibold rounded-lg bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white transition-colors"
                    >
                      {savingConfig ? 'Enregistrement...' : 'Sauvegarder -config'}
                    </button>
                  </div>
                </form>
              )}
            </section>
          )}

          {/* Section 5: Gateway Logs */}
          {activeSection === 'logs' && (
            <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
              <div className="p-5 border-b border-slate-200 dark:border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div>
                  <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                    Journal des événements Gateway
                  </h2>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 tabular-nums">
                    {filteredLogs.length} entrée(s) récente(s)
                  </p>
                </div>
                <div className="inline-flex items-center gap-1 p-1 bg-slate-100 dark:bg-slate-800 rounded-lg overflow-x-auto">
                  {(
                    [
                      ['all', 'Tous'],
                      ['event', 'Événements'],
                      ['info', 'Infos'],
                      ['warn', 'Alertes'],
                      ['error', 'Erreurs'],
                    ] as const
                  ).map(([value, label]) => (
                    <button
                      key={value}
                      type="button"
                      onClick={() => setLogFilter(value)}
                      className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                        logFilter === value
                          ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                          : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>

              {filteredLogs.length === 0 ? (
                <div className="p-10 text-center text-sm text-slate-500 dark:text-slate-400">
                  Aucun événement enregistré pour ce filtre.
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="border-b border-slate-200 dark:border-slate-800 text-xs font-medium text-slate-500 dark:text-slate-400 bg-slate-50 dark:bg-slate-950/50">
                        <th className="py-2.5 px-5">Horodatage</th>
                        <th className="py-2.5 px-5">Niveau</th>
                        <th className="py-2.5 px-5">Source</th>
                        <th className="py-2.5 px-5">Message</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200 dark:divide-slate-800 text-xs">
                      {filteredLogs.map((entry) => {
                        const levelColor =
                          entry.level === 'error'
                            ? 'text-red-700 dark:text-red-400'
                            : entry.level === 'warn'
                              ? 'text-amber-700 dark:text-amber-400'
                              : entry.level === 'event'
                                ? 'text-indigo-700 dark:text-indigo-400'
                                : 'text-slate-600 dark:text-slate-400';

                        const levelLabel =
                          entry.level === 'error'
                            ? 'Erreur'
                            : entry.level === 'warn'
                              ? 'Alerte'
                              : entry.level === 'event'
                                ? 'Événement'
                                : 'Info';

                        return (
                          <tr
                            key={entry.id}
                            className="hover:bg-slate-50 dark:hover:bg-slate-800/40"
                          >
                            <td className="py-2.5 px-5 font-mono tabular-nums text-slate-500 dark:text-slate-400 whitespace-nowrap">
                              {new Date(entry.timestamp).toLocaleTimeString('fr-FR', {
                                hour: '2-digit',
                                minute: '2-digit',
                                second: '2-digit',
                              })}
                            </td>
                            <td
                              className={`py-2.5 px-5 font-medium whitespace-nowrap ${levelColor}`}
                            >
                              {levelLabel}
                            </td>
                            <td className="py-2.5 px-5 font-medium text-slate-800 dark:text-slate-200 whitespace-nowrap">
                              {entry.source}
                            </td>
                            <td className="py-2.5 px-5 text-slate-700 dark:text-slate-300">
                              {entry.message}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          )}
        </main>
      </div>
    </div>
  );
}
