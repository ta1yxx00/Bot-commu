import crypto from 'node:crypto';
import {
  ActivityType,
  ChannelType,
  Client,
  EmbedBuilder,
  Events,
  GatewayIntentBits,
  Partials,
  PermissionsBitField,
} from 'discord.js';
import type {Guild, Message} from 'discord.js';
import {
  finalizeGiveaway,
  handleBotInteraction,
  handleBotMessageCommand,
  relayDiscussionMessage,
} from './commandHandlers.ts';
import {UNIFIED_COMMANDS} from './commandsRegistry.ts';
import {resolveEmbedColor} from './panels.ts';
import {
  attachSecurityAndAutomationListeners,
  syncMemberCountVoiceChannel,
} from './securityEngine.ts';
import {botStorage} from './storage.ts';
import type {
  BotConnectionState,
  BotOverviewResponse,
  BotPresenceState,
  GatewayLogEntry,
  GuildChannelSummary,
  GuildSummary,
  PresenceActivityKind,
  PresenceStatus,
} from '../lib/discordTypes.ts';

const ACTIVITY_TYPE_MAP: Record<Exclude<PresenceActivityKind, 'None'>, ActivityType> = {
  Playing: ActivityType.Playing,
  Watching: ActivityType.Watching,
  Listening: ActivityType.Listening,
  Competing: ActivityType.Competing,
  Custom: ActivityType.Custom,
};

class BotRuntimeManager {
  private client: Client | null = null;
  private connectionState: BotConnectionState = 'not_configured';
  private lastErrorMessage: string | null = null;
  private privilegedIntentsMissing = false;
  private autoPingEnabled = true;
  private reconnectAttempts = 0;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private backgroundTimer: NodeJS.Timeout | null = null;
  private lastCryptoTickAt = 0;
  private lastLiveBoardTickAt = 0;
  private isConnecting = false;
  private startedAt = Date.now();

  private currentPresence: BotPresenceState = {
    status: 'online',
    activityKind: 'Watching',
    activityName: '-help · En ligne 24/7',
  };

  private logs: GatewayLogEntry[] = [];

  constructor() {
    this.startBackgroundScheduler();
  }

  public pushLog(
    level: GatewayLogEntry['level'],
    source: string,
    message: string
  ): void {
    this.logs.unshift({
      id: crypto.randomUUID(),
      timestamp: new Date().toISOString(),
      level,
      source,
      message,
    });
    if (this.logs.length > 180) {
      this.logs.length = 180;
    }
  }

  public getLogs(): GatewayLogEntry[] {
    return this.logs;
  }

  public getClient(): Client | null {
    return this.client;
  }

  public getConnectionState(): BotConnectionState {
    return this.connectionState;
  }

  public getAutoPingEnabled(): boolean {
    return this.autoPingEnabled;
  }

  public setAutoPingEnabled(enabled: boolean): void {
    this.autoPingEnabled = enabled;
    this.pushLog(
      'info',
      'Configuration',
      enabled
        ? 'Répondeur rapide .ping activé.'
        : 'Répondeur rapide .ping désactivé.'
    );
  }

  public getPresence(): BotPresenceState {
    return this.currentPresence;
  }

  public setPresence(next: BotPresenceState): void {
    this.currentPresence = next;
    if (this.client && this.client.isReady()) {
      this.applyPresenceToClient(this.client, next);
      this.pushLog(
        'info',
        'Présence',
        `Statut mis à jour : ${next.status}${
          next.activityName ? ` — ${next.activityName}` : ''
        }`
      );
    }
  }

  public getConfiguredBotToken(): string | null {
    const raw = process.env.DISCORD_BOT_TOKEN;
    if (!raw || !raw.trim()) return null;
    return raw.trim();
  }

  public sanitizeDiscordError(err: unknown): string {
    const msg =
      err instanceof Error ? err.message : 'Erreur inconnue de connexion Discord.';
    if (
      msg.includes('An invalid token was provided') ||
      msg.includes('TOKEN_INVALID')
    ) {
      return 'Le jeton DISCORD_BOT_TOKEN configuré dans les Secrets est invalide ou a été révoqué.';
    }
    if (msg.includes('disallowed intents') || msg.includes('4014')) {
      return 'Certains intents privilégiés (Message Content / Server Members) ne sont pas activés dans le Discord Developer Portal.';
    }
    return msg.slice(0, 240);
  }

  private isInvalidTokenError(err: unknown): boolean {
    const msg = err instanceof Error ? err.message : '';
    return (
      msg.includes('An invalid token was provided') ||
      msg.includes('TOKEN_INVALID')
    );
  }

  private applyPresenceToClient(client: Client, presence: BotPresenceState): void {
    if (!client.user) return;
    const activities =
      presence.activityKind !== 'None' && presence.activityName.trim().length > 0
        ? [
            {
              name: presence.activityName.trim().slice(0, 128),
              type: ACTIVITY_TYPE_MAP[presence.activityKind],
            },
          ]
        : [];
    client.user.setPresence({
      status: presence.status,
      activities,
    });
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private scheduleAutoReconnect(reason: string): void {
    if (this.reconnectTimer) return;
    if (!this.getConfiguredBotToken()) return;

    const delayMs = Math.min(30_000, 3_000 * Math.pow(2, Math.min(this.reconnectAttempts, 4)));
    this.reconnectAttempts += 1;
    this.pushLog(
      'warn',
      'Maintien 24/7',
      `${reason} — Reconnexion automatique dans ${Math.round(delayMs / 1000)}s (tentative #${this.reconnectAttempts}).`
    );

    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      void this.connect(!this.privilegedIntentsMissing);
    }, delayMs);
  }

  private async destroyActiveClient(): Promise<void> {
    if (this.client) {
      try {
        await this.client.destroy();
      } catch {
        // ignore destroy error
      }
      this.client = null;
    }
  }

  public async connect(withPrivilegedIntents = true): Promise<void> {
    if (this.isConnecting) return;
    this.isConnecting = true;
    this.clearReconnectTimer();

    try {
      const token = this.getConfiguredBotToken();
      await this.destroyActiveClient();

      if (!token) {
        this.connectionState = 'not_configured';
        this.lastErrorMessage = null;
        this.privilegedIntentsMissing = false;
        this.pushLog(
          'info',
          'Configuration',
          'Aucun jeton DISCORD_BOT_TOKEN détecté dans les variables serveur.'
        );
        return;
      }

      this.connectionState = 'connecting';
      this.lastErrorMessage = null;
      if (withPrivilegedIntents) {
        this.privilegedIntentsMissing = false;
      }

      const intents = withPrivilegedIntents
        ? [
            GatewayIntentBits.Guilds,
            GatewayIntentBits.GuildMembers,
            GatewayIntentBits.GuildModeration,
            GatewayIntentBits.GuildEmojisAndStickers,
            GatewayIntentBits.GuildVoiceStates,
            GatewayIntentBits.GuildPresences,
            GatewayIntentBits.GuildMessages,
            GatewayIntentBits.DirectMessages,
            GatewayIntentBits.MessageContent,
          ]
        : [
            GatewayIntentBits.Guilds,
            GatewayIntentBits.GuildModeration,
            GatewayIntentBits.GuildEmojisAndStickers,
            GatewayIntentBits.GuildVoiceStates,
            GatewayIntentBits.GuildMessages,
            GatewayIntentBits.DirectMessages,
          ];

      const client = new Client({
        intents,
        partials: [Partials.Channel, Partials.Message, Partials.GuildMember],
      });
      this.client = client;

      attachSecurityAndAutomationListeners(client, relayDiscussionMessage);

      client.once(Events.ClientReady, (readyClient) => {
        this.connectionState = 'ready';
        this.lastErrorMessage = null;
        this.reconnectAttempts = 0;
        this.applyPresenceToClient(readyClient, this.currentPresence);
        this.pushLog(
          'event',
          'Gateway 24/7',
          `Bot en ligne en tant que ${readyClient.user.tag} sur ${readyClient.guilds.cache.size} serveur(s).`
        );
      });

      client.on(Events.GuildCreate, (guild) => {
        this.pushLog(
          'event',
          'Serveur',
          `Bot ajouté au serveur « ${guild.name} » (${guild.memberCount} membres).`
        );
      });

      client.on(Events.GuildDelete, (guild) => {
        this.pushLog('warn', 'Serveur', `Bot retiré du serveur « ${guild.name} ».`);
      });

      client.on(Events.MessageCreate, async (message: Message) => {
        if (message.author.bot || !message.guild) return;
        const chName =
          message.channel && 'name' in message.channel
            ? message.channel.name
            : message.channelId;
        if (message.content && message.content.startsWith(botStorage.getGuild(message.guild.id).prefix || '-')) {
          this.pushLog(
            'event',
            `#${chName}`,
            `${message.author.username} : ${message.content.slice(0, 80)}`
          );
        }

        try {
          await handleBotMessageCommand(message, (lvl, src, msg) =>
            this.pushLog(lvl, src, msg)
          );
        } catch (err) {
          this.pushLog('error', 'Commande', this.sanitizeDiscordError(err));
        }
      });

      client.on(Events.InteractionCreate, async (interaction) => {
        try {
          await handleBotInteraction(interaction);
        } catch (err) {
          this.pushLog('error', 'Interaction', this.sanitizeDiscordError(err));
        }
      });

      client.on(Events.Error, (err) => {
        const clean = this.sanitizeDiscordError(err);
        this.lastErrorMessage = clean;
        this.pushLog('error', 'Gateway', clean);
      });

      client.on(Events.ShardDisconnect, () => {
        if (this.client === client) {
          this.connectionState = 'connecting';
          this.scheduleAutoReconnect('Connexion WebSocket interrompue');
        }
      });

      client.on(Events.Invalidated, () => {
        if (this.client === client) {
          this.connectionState = 'error';
          this.scheduleAutoReconnect('Session Gateway invalidée');
        }
      });

      this.pushLog(
        'info',
        'Gateway',
        withPrivilegedIntents
          ? 'Connexion à Discord Gateway en cours (mode complet)...'
          : 'Reconnexion avec intents standards (activez MessageContent + Server Members dans le Developer Portal)...'
      );

      try {
        await client.login(token);
      } catch (err) {
        const rawMsg = err instanceof Error ? err.message : '';
        if (
          withPrivilegedIntents &&
          (rawMsg.toLowerCase().includes('disallowed intents') ||
            rawMsg.includes('4014'))
        ) {
          this.privilegedIntentsMissing = true;
          this.pushLog(
            'warn',
            'Gateway',
            'Intents privilégiés refusés ; nouvelle tentative en mode compatible.'
          );
          this.isConnecting = false;
          await this.connect(false);
          return;
        }

        this.connectionState = 'error';
        this.lastErrorMessage = this.sanitizeDiscordError(err);
        this.pushLog('error', 'Connexion', this.lastErrorMessage);
        await this.destroyActiveClient();

        if (!this.isInvalidTokenError(err)) {
          this.scheduleAutoReconnect('Échec temporaire de connexion');
        }
      }
    } finally {
      this.isConnecting = false;
    }
  }

  private startBackgroundScheduler(): void {
    if (this.backgroundTimer) return;
    this.backgroundTimer = setInterval(() => {
      void this.runBackgroundTick();
    }, 15_000);
  }

  private async runBackgroundTick(): Promise<void> {
    const now = Date.now();
    const globalDb = botStorage.getRaw();

    // 1. Update dynamic crypto price every 60s
    if (now - this.lastCryptoTickAt >= 60_000) {
      this.lastCryptoTickAt = now;
      const drift = (Math.random() - 0.48) * 0.08;
      const nextPrice = Math.max(50, Math.round(globalDb.cryptoPrice * (1 + drift)));
      globalDb.cryptoPrice = nextPrice;
      globalDb.cryptoHistory.push(nextPrice);
      if (globalDb.cryptoHistory.length > 24) {
        globalDb.cryptoHistory.shift();
      }
      botStorage.saveSoon();
    }

    const client = this.client;
    if (!client || !client.isReady()) return;

    // 2. Process expired reminders
    const dueReminders = globalDb.reminders.filter((r) => r.triggerAt <= now);
    if (dueReminders.length > 0) {
      globalDb.reminders = globalDb.reminders.filter((r) => r.triggerAt > now);
      botStorage.saveSoon();
      for (const rem of dueReminders) {
        try {
          const ch = await client.channels.fetch(rem.channelId).catch(() => null);
          if (ch && ch.isTextBased() && !ch.isDMBased() && 'send' in ch) {
            await ch.send(`⏰ <@${rem.userId}> Rappel : **${rem.text}**`);
          }
        } catch {
          // ignore
        }
      }
    }

    // 3. Per-guild background automation (Giveaways, TempRoles, TempBans, TempMutes, LiveBoards)
    const shouldRefreshLive = now - this.lastLiveBoardTickAt >= 60_000;
    if (shouldRefreshLive) {
      this.lastLiveBoardTickAt = now;
    }

    for (const [guildId, cfg] of Object.entries(globalDb.guilds)) {
      // Expired Giveaways
      for (const gw of cfg.giveaways) {
        if (!gw.ended && !gw.paused && gw.endsAt <= now) {
          await finalizeGiveaway(client, guildId, gw.id);
        }
      }

      const guild = client.guilds.cache.get(guildId);
      if (!guild) continue;

      // Expired TempRoles
      const expiredRoles = cfg.tempRoles.filter((t) => t.expiresAt <= now);
      if (expiredRoles.length > 0) {
        cfg.tempRoles = cfg.tempRoles.filter((t) => t.expiresAt > now);
        botStorage.saveSoon();
        for (const tr of expiredRoles) {
          const m = await guild.members.fetch(tr.userId).catch(() => null);
          if (m) {
            await m.roles.remove(tr.roleId, 'Expiration temprole').catch(() => {});
          }
        }
      }

      // Expired TempBans & TempMutes
      let sanctionsUpdated = false;
      for (const s of cfg.sanctions) {
        if (!s.active || !s.expiresAt || s.expiresAt > now) continue;
        if (s.type === 'tempban') {
          s.active = false;
          sanctionsUpdated = true;
          await guild.bans.remove(s.userId, 'Fin du tempban automatique').catch(() => {});
        } else if (s.type === 'mute' && cfg.mutedRoleId) {
          s.active = false;
          sanctionsUpdated = true;
          const m = await guild.members.fetch(s.userId).catch(() => null);
          if (m && m.roles.cache.has(cfg.mutedRoleId)) {
            await m.roles.remove(cfg.mutedRoleId, 'Fin du tempmute automatique').catch(() => {});
          }
        }
      }
      if (sanctionsUpdated) botStorage.saveSoon();

      // Update member count voice channel every 60s
      if (shouldRefreshLive && cfg.memberCountVoiceChannelId) {
        await syncMemberCountVoiceChannel(guild, cfg);
      }

      // Update Live Leaderboards every 60s
      if (shouldRefreshLive && (cfg.liveVoiceChannelId || cfg.liveMessagesChannelId)) {
        const members = Object.entries(cfg.members);
        if (cfg.liveVoiceChannelId) {
          const ch = await guild.channels.fetch(cfg.liveVoiceChannelId).catch(() => null);
          if (ch && ch.isTextBased() && !ch.isDMBased() && 'send' in ch) {
            const top = [...members]
              .sort((a, b) => b[1].voiceMinutes - a[1].voiceMinutes)
              .slice(0, 10);
            const lines = top.map(
              ([uid, m], i) => `**${i + 1}.** <@${uid}> — \`${Math.round(m.voiceMinutes / 60)}h ${m.voiceMinutes % 60}m\``
            );
            const embed = new EmbedBuilder()
              .setColor(resolveEmbedColor(cfg.themeColor))
              .setTitle('🎙️ Classement Vocal Live')
              .setDescription(lines.join('\n') || 'Aucune donnée.')
              .setTimestamp();
            const msgs = await ch.messages.fetch({limit: 5}).catch(() => null);
            const botMsg = msgs?.find((m) => m.author.id === client.user.id);
            if (botMsg) {
              await botMsg.edit({embeds: [embed]}).catch(() => {});
            } else {
              await ch.send({embeds: [embed]}).catch(() => {});
            }
          }
        }

        if (cfg.liveMessagesChannelId) {
          const ch = await guild.channels.fetch(cfg.liveMessagesChannelId).catch(() => null);
          if (ch && ch.isTextBased() && !ch.isDMBased() && 'send' in ch) {
            const top = [...members]
              .sort((a, b) => b[1].messagesCount - a[1].messagesCount)
              .slice(0, 10);
            const lines = top.map(
              ([uid, m], i) => `**${i + 1}.** <@${uid}> — \`${m.messagesCount.toLocaleString('fr-FR')} msgs\``
            );
            const embed = new EmbedBuilder()
              .setColor(resolveEmbedColor(cfg.themeColor))
              .setTitle('💬 Classement Messages Live')
              .setDescription(lines.join('\n') || 'Aucune donnée.')
              .setTimestamp();
            const msgs = await ch.messages.fetch({limit: 5}).catch(() => null);
            const botMsg = msgs?.find((m) => m.author.id === client.user.id);
            if (botMsg) {
              await botMsg.edit({embeds: [embed]}).catch(() => {});
            } else {
              await ch.send({embeds: [embed]}).catch(() => {});
            }
          }
        }
      }
    }
  }

  public serializeGuild(guild: Guild): GuildSummary {
    const me = guild.members.me;
    const channels: GuildChannelSummary[] = [];
    let textChannelCount = 0;
    let voiceChannelCount = 0;

    for (const ch of guild.channels.cache.values()) {
      if (ch.type === ChannelType.GuildCategory) continue;
      let mappedType: GuildChannelSummary['type'] = 'other';
      if (ch.type === ChannelType.GuildText) {
        mappedType = 'text';
        textChannelCount += 1;
      } else if (ch.type === ChannelType.GuildAnnouncement) {
        mappedType = 'announcement';
        textChannelCount += 1;
      } else if (ch.type === ChannelType.GuildForum) {
        mappedType = 'forum';
      } else if (
        ch.type === ChannelType.GuildVoice ||
        ch.type === ChannelType.GuildStageVoice
      ) {
        mappedType = 'voice';
        voiceChannelCount += 1;
      }

      const perms = me && 'permissionsFor' in ch ? ch.permissionsFor(me) : null;
      const canSend = perms ? perms.has(PermissionsBitField.Flags.SendMessages) : false;
      const canReadHistory = perms
        ? perms.has(PermissionsBitField.Flags.ReadMessageHistory) &&
          perms.has(PermissionsBitField.Flags.ViewChannel)
        : false;

      channels.push({
        id: ch.id,
        name: ch.name,
        type: mappedType,
        parentName: ch.parent ? ch.parent.name : null,
        position: 'rawPosition' in ch ? ch.rawPosition : 0,
        canSend,
        canReadHistory,
      });
    }

    channels.sort((a, b) => a.position - b.position);

    return {
      id: guild.id,
      name: guild.name,
      iconUrl: guild.iconURL({size: 128}),
      memberCount: guild.memberCount,
      ownerId: guild.ownerId,
      textChannelCount,
      voiceChannelCount,
      channels,
    };
  }

  public getOverviewPayload(): BotOverviewResponse {
    const tokenConfigured = this.getConfiguredBotToken() !== null;
    const readyUser = this.client && this.client.isReady() ? this.client.user : null;

    let totalMembers = 0;
    let guildCount = 0;
    if (this.client && this.client.isReady()) {
      guildCount = this.client.guilds.cache.size;
      for (const guild of this.client.guilds.cache.values()) {
        totalMembers += guild.memberCount;
      }
    }

    return {
      state: this.connectionState,
      tokenConfigured,
      privilegedIntentsMissing: this.privilegedIntentsMissing,
      lastError: this.lastErrorMessage,
      pingMs:
        this.client && this.client.isReady()
          ? Math.max(0, Math.round(this.client.ws.ping))
          : null,
      uptimeMs:
        this.client && this.client.isReady()
          ? this.client.uptime
          : Date.now() - this.startedAt,
      guildCount,
      totalMembers,
      autoPingEnabled: this.autoPingEnabled,
      alwaysOnlineEnabled: true,
      unifiedCommandsCount: UNIFIED_COMMANDS.length,
      botUser: readyUser
        ? {
            id: readyUser.id,
            username: readyUser.username,
            tag: readyUser.tag,
            avatarUrl: readyUser.displayAvatarURL({size: 256}),
            verified: readyUser.verified,
            createdAt: readyUser.createdAt.toISOString(),
          }
        : null,
      presence: this.currentPresence,
    };
  }
}

export const botRuntime = new BotRuntimeManager();

export function registerGracefulShutdown(): void {
  const flush = () => {
    botStorage.saveNow();
  };
  process.on('SIGINT', () => {
    flush();
    process.exit(0);
  });
  process.on('SIGTERM', () => {
    flush();
    process.exit(0);
  });
}
