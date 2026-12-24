import React, {useEffect, useMemo, useState} from 'react';
import {
  Hash,
  Megaphone,
  MessageSquare,
  RefreshCw,
  Search,
  Send,
  Trash2,
  Volume2,
  FileText,
} from 'lucide-react';
import {apiRequest, ApiError} from '../lib/api';
import type {
  BotConnectionState,
  ChannelMessageItem,
  GuildChannelSummary,
  GuildSummary,
} from '../lib/discordTypes';

interface GuildExplorerProps {
  token: string;
  botState: BotConnectionState;
  guilds: GuildSummary[];
  loadingGuilds: boolean;
  onRefreshGuilds: () => void;
}

export function GuildExplorer({
  token,
  botState,
  guilds,
  loadingGuilds,
  onRefreshGuilds,
}: GuildExplorerProps) {
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedGuildId, setSelectedGuildId] = useState<string | null>(null);
  const [selectedChannelId, setSelectedChannelId] = useState<string | null>(null);

  const [messages, setMessages] = useState<ChannelMessageItem[]>([]);
  const [loadingMessages, setLoadingMessages] = useState(false);
  const [messagesError, setMessagesError] = useState<string | null>(null);

  const [composerMode, setComposerMode] = useState<'text' | 'embed'>('text');
  const [messageText, setMessageText] = useState('');
  const [embedTitle, setEmbedTitle] = useState('');
  const [embedDescription, setEmbedDescription] = useState('');
  const [embedColor, setEmbedColor] = useState('#4F46E5');
  const [sending, setSending] = useState(false);
  const [sendFeedback, setSendFeedback] = useState<string | null>(null);

  const filteredGuilds = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return guilds;
    return guilds.filter(
      (g) =>
        g.name.toLowerCase().includes(q) ||
        g.channels.some((c) => c.name.toLowerCase().includes(q))
    );
  }, [guilds, searchQuery]);

  useEffect(() => {
    if (guilds.length === 0) {
      setSelectedGuildId(null);
      setSelectedChannelId(null);
      return;
    }
    const currentGuild = guilds.find((g) => g.id === selectedGuildId) || guilds[0];
    if (currentGuild.id !== selectedGuildId) {
      setSelectedGuildId(currentGuild.id);
    }
    const textChannels = currentGuild.channels.filter(
      (c) => c.type === 'text' || c.type === 'announcement'
    );
    const stillValid = currentGuild.channels.some((c) => c.id === selectedChannelId);
    if (!stillValid) {
      setSelectedChannelId(textChannels[0]?.id ?? null);
    }
  }, [guilds, selectedGuildId, selectedChannelId]);

  const activeGuild = useMemo(
    () => guilds.find((g) => g.id === selectedGuildId) ?? null,
    [guilds, selectedGuildId]
  );

  const activeChannel: GuildChannelSummary | null = useMemo(() => {
    if (!activeGuild || !selectedChannelId) return null;
    return activeGuild.channels.find((c) => c.id === selectedChannelId) ?? null;
  }, [activeGuild, selectedChannelId]);

  async function loadMessages(channelId: string) {
    setLoadingMessages(true);
    setMessagesError(null);
    try {
      const data = await apiRequest<{messages: ChannelMessageItem[]}>(
        `/api/bot/channels/${channelId}/messages`,
        {token}
      );
      setMessages(data.messages);
    } catch (err) {
      setMessages([]);
      setMessagesError(
        err instanceof ApiError
          ? err.message
          : 'Impossible de charger les messages de ce salon.'
      );
    } finally {
      setLoadingMessages(false);
    }
  }

  useEffect(() => {
    if (botState === 'ready' && selectedChannelId) {
      void loadMessages(selectedChannelId);
    } else {
      setMessages([]);
    }
  }, [botState, selectedChannelId]);

  async function handleSendMessage(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedChannelId) return;
    setSendFeedback(null);
    setSending(true);
    try {
      await apiRequest<{id: string}>(
        `/api/bot/channels/${selectedChannelId}/messages`,
        {
          method: 'POST',
          token,
          body:
            composerMode === 'text'
              ? {content: messageText}
              : {
                  content: messageText,
                  embedTitle,
                  embedDescription,
                  embedColor,
                },
        }
      );
      setMessageText('');
      if (composerMode === 'embed') {
        setEmbedTitle('');
        setEmbedDescription('');
      }
      await loadMessages(selectedChannelId);
    } catch (err) {
      setSendFeedback(
        err instanceof ApiError
          ? err.message
          : 'Erreur lors de l’envoi du message.'
      );
    } finally {
      setSending(false);
    }
  }

  async function handleDeleteMessage(messageId: string) {
    if (!selectedChannelId) return;
    try {
      await apiRequest<{ok: boolean}>(
        `/api/bot/channels/${selectedChannelId}/messages/${messageId}`,
        {method: 'DELETE', token}
      );
      await loadMessages(selectedChannelId);
    } catch (err) {
      setMessagesError(
        err instanceof ApiError ? err.message : 'Suppression impossible.'
      );
    }
  }

  if (botState !== 'ready') {
    return (
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-10 text-center">
        <MessageSquare className="w-8 h-8 text-slate-400 mx-auto mb-3" />
        <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100 mb-1">
          Serveurs indisponibles hors connexion
        </h2>
        <p className="text-sm text-slate-600 dark:text-slate-400 max-w-md mx-auto">
          Connectez d’abord votre bot via <code className="font-mono text-xs">DISCORD_BOT_TOKEN</code> dans la vue d’ensemble pour explorer les serveurs, lire les salons et publier des messages.
        </p>
      </div>
    );
  }

  if (!loadingGuilds && guilds.length === 0) {
    return (
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-10 text-center">
        <MessageSquare className="w-8 h-8 text-slate-400 mx-auto mb-3" />
        <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100 mb-1">
          Aucun serveur rejoint pour le moment
        </h2>
        <p className="text-sm text-slate-600 dark:text-slate-400 max-w-md mx-auto mb-4">
          Invitez votre bot sur au moins un serveur Discord depuis le portail développeur OAuth2 pour voir ses salons ici.
        </p>
        <button
          type="button"
          onClick={onRefreshGuilds}
          className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white transition-colors whitespace-nowrap"
        >
          <RefreshCw className="w-3.5 h-3.5" />
          <span>Actualiser la liste</span>
        </button>
      </div>
    );
  }

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
      {/* Left pane: Servers & Channels */}
      <div className="lg:col-span-4 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl flex flex-col overflow-hidden">
        <div className="p-4 border-b border-slate-200 dark:border-slate-800 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Serveurs &amp; Salons
            </h2>
            <button
              type="button"
              onClick={onRefreshGuilds}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-md border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors whitespace-nowrap"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              <span>Synchroniser</span>
            </button>
          </div>
          <div className="relative">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Filtrer un serveur ou un salon..."
              className="w-full pl-9 pr-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-indigo-600"
            />
          </div>
        </div>

        <div className="divide-y divide-slate-200 dark:divide-slate-800 max-h-[620px] overflow-y-auto">
          {loadingGuilds && guilds.length === 0 ? (
            <div className="p-4 space-y-3">
              <div className="h-10 rounded-lg bg-slate-100 dark:bg-slate-800 animate-pulse" />
              <div className="h-10 rounded-lg bg-slate-100 dark:bg-slate-800 animate-pulse" />
              <div className="h-10 rounded-lg bg-slate-100 dark:bg-slate-800 animate-pulse" />
            </div>
          ) : (
            filteredGuilds.map((guild) => {
              const isSelectedGuild = guild.id === activeGuild?.id;
              const matchingChannels = guild.channels.filter((c) => {
                const q = searchQuery.trim().toLowerCase();
                if (!q || guild.name.toLowerCase().includes(q)) return true;
                return c.name.toLowerCase().includes(q);
              });

              return (
                <div key={guild.id} className="p-3">
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedGuildId(guild.id);
                      const firstText = guild.channels.find(
                        (c) => c.type === 'text' || c.type === 'announcement'
                      );
                      setSelectedChannelId(firstText?.id ?? null);
                    }}
                    className={`w-full flex items-center gap-3 px-2.5 py-2 rounded-lg text-left transition-colors ${
                      isSelectedGuild
                        ? 'bg-indigo-50 dark:bg-indigo-950/50 text-indigo-950 dark:text-indigo-100'
                        : 'hover:bg-slate-100 dark:hover:bg-slate-800/70'
                    }`}
                  >
                    {guild.iconUrl ? (
                      <img
                        src={guild.iconUrl}
                        alt={guild.name}
                        referrerPolicy="no-referrer"
                        className="w-9 h-9 rounded-lg object-cover shrink-0 bg-slate-200 dark:bg-slate-800"
                      />
                    ) : (
                      <div className="w-9 h-9 rounded-lg bg-slate-200 dark:bg-slate-800 flex items-center justify-center text-xs font-semibold text-slate-700 dark:text-slate-200 shrink-0">
                        {guild.name.slice(0, 2).toUpperCase()}
                      </div>
                    )}
                    <div className="min-w-0 flex-1">
                      <p className="text-sm font-semibold truncate">{guild.name}</p>
                      <p className="text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                        {guild.memberCount} membres · {guild.textChannelCount} salons texte
                      </p>
                    </div>
                  </button>

                  {isSelectedGuild && (
                    <div className="mt-2 pl-2 space-y-0.5">
                      {matchingChannels.map((ch) => {
                        const isSelectable =
                          ch.type === 'text' || ch.type === 'announcement';
                        const isSelected = ch.id === selectedChannelId;

                        return (
                          <button
                            key={ch.id}
                            type="button"
                            disabled={!isSelectable}
                            onClick={() => isSelectable && setSelectedChannelId(ch.id)}
                            className={`w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-md text-xs transition-colors ${
                              isSelected
                                ? 'bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 font-medium'
                                : isSelectable
                                  ? 'text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                                  : 'text-slate-400 dark:text-slate-600 cursor-default'
                            }`}
                          >
                            <span className="flex items-center gap-2 min-w-0">
                              {ch.type === 'announcement' ? (
                                <Megaphone className="w-3.5 h-3.5 shrink-0" />
                              ) : ch.type === 'voice' ? (
                                <Volume2 className="w-3.5 h-3.5 shrink-0" />
                              ) : (
                                <Hash className="w-3.5 h-3.5 shrink-0" />
                              )}
                              <span className="truncate">{ch.name}</span>
                            </span>
                            {ch.parentName && (
                              <span className="text-[11px] opacity-65 truncate max-w-[90px]">
                                {ch.parentName}
                              </span>
                            )}
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>
      </div>

      {/* Right pane: Live messages + Composer */}
      <div className="lg:col-span-8 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl flex flex-col overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-4">
          <div className="min-w-0">
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-1.5 truncate">
              <Hash className="w-4 h-4 text-slate-400 shrink-0" />
              <span className="truncate">
                {activeChannel ? activeChannel.name : 'Sélectionnez un salon'}
              </span>
            </h3>
            {activeGuild && activeChannel && (
              <p className="text-xs text-slate-500 dark:text-slate-400">
                {activeGuild.name} ·{' '}
                {activeChannel.canSend ? 'Envoi autorisé' : 'Lecture seule'}
              </p>
            )}
          </div>
          {selectedChannelId && (
            <button
              type="button"
              onClick={() => void loadMessages(selectedChannelId)}
              disabled={loadingMessages}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0"
            >
              <RefreshCw
                className={`w-3.5 h-3.5 ${loadingMessages ? 'animate-spin' : ''}`}
              />
              <span>Rafraîchir</span>
            </button>
          )}
        </div>

        {/* Messages stream */}
        <div className="flex-1 min-h-[340px] max-h-[420px] overflow-y-auto p-5 space-y-4">
          {!selectedChannelId ? (
            <div className="h-full flex items-center justify-center text-sm text-slate-500 dark:text-slate-400">
              Sélectionnez un salon textuel dans la colonne de gauche.
            </div>
          ) : loadingMessages ? (
            <div className="space-y-3">
              <div className="h-12 rounded-lg bg-slate-100 dark:bg-slate-800 animate-pulse" />
              <div className="h-12 rounded-lg bg-slate-100 dark:bg-slate-800 animate-pulse" />
              <div className="h-12 rounded-lg bg-slate-100 dark:bg-slate-800 animate-pulse" />
            </div>
          ) : messagesError ? (
            <div className="p-4 rounded-lg bg-red-50 dark:bg-red-950/50 border border-red-200 dark:border-red-900 text-xs text-red-700 dark:text-red-300">
              {messagesError}
            </div>
          ) : messages.length === 0 ? (
            <div className="h-full flex flex-col items-center justify-center text-center py-8">
              <FileText className="w-7 h-7 text-slate-400 mb-2" />
              <p className="text-sm font-medium text-slate-700 dark:text-slate-300">
                Aucun message récent dans ce salon
              </p>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                Envoyez un premier message ci-dessous au nom de votre bot.
              </p>
            </div>
          ) : (
            messages.map((msg) => {
              const formattedTime = new Date(msg.createdAt).toLocaleString('fr-FR', {
                day: '2-digit',
                month: '2-digit',
                hour: '2-digit',
                minute: '2-digit',
              });

              return (
                <div
                  key={msg.id}
                  className="flex items-start justify-between gap-3 group"
                >
                  <div className="flex items-start gap-3 min-w-0">
                    {msg.author.avatarUrl ? (
                      <img
                        src={msg.author.avatarUrl}
                        alt={msg.author.displayName}
                        referrerPolicy="no-referrer"
                        className="w-8 h-8 rounded-full object-cover shrink-0 bg-slate-200 dark:bg-slate-800"
                      />
                    ) : (
                      <div className="w-8 h-8 rounded-full bg-slate-200 dark:bg-slate-800 flex items-center justify-center text-xs font-semibold shrink-0">
                        {msg.author.displayName.slice(0, 2).toUpperCase()}
                      </div>
                    )}
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 text-xs">
                        <span className="font-semibold text-slate-900 dark:text-slate-100 truncate">
                          {msg.author.displayName}
                        </span>
                        {msg.author.bot && (
                          <>
                            <span aria-hidden="true" className="text-slate-400">
                              ·
                            </span>
                            <span className="text-indigo-600 dark:text-indigo-400 font-medium">
                              Bot
                            </span>
                          </>
                        )}
                        <span aria-hidden="true" className="text-slate-400">
                          ·
                        </span>
                        <span className="text-slate-500 dark:text-slate-400 font-mono tabular-nums">
                          {formattedTime}
                        </span>
                      </div>
                      <p className="text-sm text-slate-700 dark:text-slate-200 whitespace-pre-wrap break-words mt-0.5">
                        {msg.content ||
                          (msg.embedsCount > 0 || msg.attachmentsCount > 0
                            ? ''
                            : '[Message vide ou contenu masqué par les intents]')}
                      </p>
                      {(msg.embedsCount > 0 || msg.attachmentsCount > 0) && (
                        <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 tabular-nums">
                          {msg.embedsCount > 0 && `${msg.embedsCount} embed(s)`}
                          {msg.embedsCount > 0 && msg.attachmentsCount > 0 && ' · '}
                          {msg.attachmentsCount > 0 &&
                            `${msg.attachmentsCount} pièce(s) jointe(s)`}
                        </p>
                      )}
                    </div>
                  </div>
                  {msg.isOwnMessage && (
                    <button
                      type="button"
                      onClick={() => void handleDeleteMessage(msg.id)}
                      title="Supprimer ce message du bot"
                      aria-label="Supprimer ce message"
                      className="p-1.5 rounded-md text-slate-400 hover:text-red-600 dark:hover:text-red-400 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors shrink-0"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              );
            })
          )}
        </div>

        {/* Composer */}
        {selectedChannelId && (
          <form
            onSubmit={handleSendMessage}
            className="p-4 border-t border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 space-y-3"
          >
            <div className="flex items-center justify-between gap-4">
              <div className="inline-flex items-center gap-1 p-1 bg-slate-200/70 dark:bg-slate-800 rounded-lg">
                <button
                  type="button"
                  onClick={() => setComposerMode('text')}
                  className={`px-3 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                    composerMode === 'text'
                      ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                  }`}
                >
                  Message texte
                </button>
                <button
                  type="button"
                  onClick={() => setComposerMode('embed')}
                  className={`px-3 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                    composerMode === 'embed'
                      ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                  }`}
                >
                  Embed enrichi
                </button>
              </div>
              {activeChannel && !activeChannel.canSend && (
                <span className="text-xs text-amber-700 dark:text-amber-400">
                  Permission d’envoi manquante dans ce salon
                </span>
              )}
            </div>

            {composerMode === 'embed' && (
              <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
                <input
                  type="text"
                  value={embedTitle}
                  onChange={(e) => setEmbedTitle(e.target.value)}
                  placeholder="Titre de l’embed"
                  className="sm:col-span-3 px-3 py-2 text-xs rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-indigo-600"
                />
                <div className="flex items-center gap-2 px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900">
                  <input
                    type="color"
                    value={embedColor}
                    onChange={(e) => setEmbedColor(e.target.value)}
                    aria-label="Couleur de l’embed"
                    className="w-6 h-6 rounded cursor-pointer border-0 bg-transparent"
                  />
                  <span className="text-xs font-mono text-slate-600 dark:text-slate-300">
                    {embedColor}
                  </span>
                </div>
                <textarea
                  rows={2}
                  value={embedDescription}
                  onChange={(e) => setEmbedDescription(e.target.value)}
                  placeholder="Contenu de l’embed..."
                  className="sm:col-span-4 px-3 py-2 text-xs rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-indigo-600"
                />
              </div>
            )}

            <div className="flex items-center gap-3">
              <input
                type="text"
                value={messageText}
                onChange={(e) => setMessageText(e.target.value)}
                placeholder={
                  composerMode === 'embed'
                    ? 'Texte d’accompagnement (optionnel)...'
                    : `Envoyer un message dans #${activeChannel?.name || 'salon'}...`
                }
                disabled={!activeChannel?.canSend}
                className="flex-1 px-3.5 py-2.5 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-indigo-600 disabled:opacity-50"
              />
              <button
                type="submit"
                disabled={sending || !activeChannel?.canSend}
                className="inline-flex items-center gap-2 px-4 py-2.5 text-sm font-medium rounded-lg bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white transition-colors whitespace-nowrap shrink-0"
              >
                <Send className="w-4 h-4" />
                <span>{sending ? 'Envoi...' : 'Envoyer'}</span>
              </button>
            </div>

            {sendFeedback && (
              <p className="text-xs text-red-600 dark:text-red-400">{sendFeedback}</p>
            )}
          </form>
        )}
      </div>
    </div>
  );
}
