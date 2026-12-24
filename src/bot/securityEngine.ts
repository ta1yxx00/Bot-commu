import crypto from 'node:crypto';
import {
  AuditLogEvent,
  ChannelType,
  Client,
  EmbedBuilder,
  Events,
  PermissionsBitField,
} from 'discord.js';
import type {
  Guild,
  GuildBasedChannel,
  GuildMember,
  Message,
  PartialGuildMember,
  PartialMessage,
  Role,
  VoiceState,
} from 'discord.js';
import {resolveEmbedColor} from './panels.ts';
import {botStorage} from './storage.ts';
import type {GuildConfig, ServerSnapshot} from './types.ts';

export interface SnipedMessage {
  content: string;
  authorTag: string;
  authorAvatar: string | null;
  deletedAt: number;
}

const snipeCache = new Map<string, SnipedMessage>();
const joinTracker = new Map<string, number[]>();
const spamTracker = new Map<string, number[]>();
const nukeTracker = new Map<string, number[]>();
const voiceJoinTimes = new Map<string, number>();

export function getSnipedMessage(channelId: string): SnipedMessage | null {
  return snipeCache.get(channelId) || null;
}

export function createGuildSnapshot(guild: Guild, createdBy: string): ServerSnapshot {
  const roles = guild.roles.cache
    .filter((r) => !r.managed && r.id !== guild.id)
    .sort((a, b) => b.position - a.position)
    .map((r) => ({
      id: r.id,
      name: r.name,
      color: r.color,
      hoist: r.hoist,
      mentionable: r.mentionable,
      permissions: r.permissions.bitfield.toString(),
      position: r.position,
    }));

  const channels = Array.from(guild.channels.cache.values())
    .filter((c) => !c.isThread())
    .sort((a, b) => ('position' in a ? a.position : 0) - ('position' in b ? b.position : 0))
    .map((c) => ({
      id: c.id,
      name: c.name,
      type: c.type,
      parentId: c.parentId,
      position: 'position' in c ? c.position : 0,
      topic: 'topic' in c && typeof c.topic === 'string' ? c.topic : null,
      nsfw: 'nsfw' in c && typeof c.nsfw === 'boolean' ? c.nsfw : false,
      rateLimitPerUser:
        'rateLimitPerUser' in c && typeof c.rateLimitPerUser === 'number'
          ? c.rateLimitPerUser
          : 0,
      permissionOverwrites:
        'permissionOverwrites' in c
          ? c.permissionOverwrites.cache.map((po) => ({
              id: po.id,
              type: po.type,
              allow: po.allow.bitfield.toString(),
              deny: po.deny.bitfield.toString(),
            }))
          : [],
    }));

  return {
    id: crypto.randomUUID().slice(0, 8),
    name: guild.name,
    createdAt: Date.now(),
    createdBy,
    roles,
    channels,
  };
}

export async function sendGuildLog(
  guild: Guild,
  title: string,
  description: string,
  isModLog = false
): Promise<void> {
  const cfg = botStorage.getGuild(guild.id);
  const channelId = isModLog
    ? cfg.modLogChannelId || cfg.logsChannelId
    : cfg.logsChannelId;
  if (!channelId) return;

  try {
    const ch = await guild.channels.fetch(channelId);
    if (!ch || !ch.isTextBased() || ch.isDMBased() || !('send' in ch)) return;
    const embed = new EmbedBuilder()
      .setColor(resolveEmbedColor(cfg.themeColor))
      .setTitle(title)
      .setDescription(description)
      .setTimestamp();
    await ch.send({embeds: [embed]});
  } catch {
    // ignore log send error
  }
}

function isTrustedSecurityBypass(guild: Guild, userId: string | null | undefined): boolean {
  if (!userId) return true;
  if (userId === guild.ownerId || userId === guild.client.user?.id) return true;
  const cfg = botStorage.getGuild(guild.id);
  return cfg.whitelist.includes(userId);
}

async function handleAntiNukeTrigger(
  guild: Guild,
  executorId: string | null | undefined,
  actionLabel: string
): Promise<boolean> {
  const cfg = botStorage.getGuild(guild.id);
  if (!cfg.antinukeEnabled) return false;
  if (isTrustedSecurityBypass(guild, executorId)) return false;

  const key = `${guild.id}:${executorId}`;
  const now = Date.now();
  const recent = (nukeTracker.get(key) || []).filter((t) => now - t < 10_000);
  recent.push(now);
  nukeTracker.set(key, recent);

  if (recent.length >= cfg.antinukeThreshold && executorId) {
    try {
      const member = await guild.members.fetch(executorId);
      if (member.bannable) {
        await member.ban({reason: `Anti-Nuke déclenché (${actionLabel})`});
      } else {
        await member.roles.set([], `Anti-Nuke déclenché (${actionLabel})`);
      }
      await sendGuildLog(
        guild,
        '🚨 Anti-Nuke déclenché',
        `<@${executorId}> a dépassé le seuil anti-nuke (**${recent.length}/${cfg.antinukeThreshold}** actions en 10s : ${actionLabel}) et a été neutralisé.`,
        true
      );
      return true;
    } catch {
      return false;
    }
  }
  return false;
}

export function applyTemplateVariables(template: string, member: GuildMember): string {
  return template
    .replace(/\{user\}/g, `<@${member.id}>`)
    .replace(/\{username\}/g, member.user.username)
    .replace(/\{tag\}/g, member.user.tag)
    .replace(/\{server\}/g, member.guild.name)
    .replace(/\{memberCount\}/g, String(member.guild.memberCount));
}

export function attachSecurityAndAutomationListeners(
  client: Client,
  onRelayMessage?: (msg: Message) => Promise<void>
): void {
  // 1. Member Join: Global BL, Anti-Raid, Autorole, Welcome, Greet
  client.on(Events.GuildMemberAdd, async (member: GuildMember) => {
    const guild = member.guild;
    const cfg = botStorage.getGuild(guild.id);
    const globalDb = botStorage.getRaw();

    // Global Blacklist check
    if (globalDb.globalBlacklist[member.id]) {
      try {
        await member.ban({
          reason: `Blacklist globale : ${globalDb.globalBlacklist[member.id].reason}`,
        });
        await sendGuildLog(
          guild,
          '⛔ Membre Blacklist Globale banni',
          `<@${member.id}> (\`${member.id}\`) a été banni automatiquement à l’arrivée.`,
          true
        );
        return;
      } catch {
        // ignore if missing perm
      }
    }

    // Lockdown check
    if (cfg.lockdownActive && !member.user.bot) {
      try {
        await member.kick('Serveur actuellement en Lockdown.');
        return;
      } catch {
        // ignore
      }
    }

    // Anti-Raid check
    if (cfg.antiraidEnabled && !member.user.bot) {
      const now = Date.now();
      const arr = (joinTracker.get(guild.id) || []).filter((t) => now - t < 10_000);
      arr.push(now);
      joinTracker.set(guild.id, arr);
      if (arr.length >= cfg.antiraidThreshold) {
        try {
          await member.kick('Protection Anti-Raid active (vague d’arrivées détectée).');
          await sendGuildLog(
            guild,
            '🚨 Anti-Raid activé',
            `Vague détectée (${arr.length} arrivées en 10s). <@${member.id}> expulsé automatiquement.`,
            true
          );
          return;
        } catch {
          // ignore
        }
      }
    }

    // Autorole
    if (cfg.autoroleId && !cfg.blRank[member.id]) {
      try {
        await member.roles.add(cfg.autoroleId, 'Rôle automatique à l’arrivée');
      } catch {
        // ignore
      }
    }

    // Welcome message
    if (cfg.welcomeEnabled && cfg.welcomeChannelId) {
      try {
        const ch = await guild.channels.fetch(cfg.welcomeChannelId);
        if (ch && ch.isTextBased() && !ch.isDMBased() && 'send' in ch) {
          const text = applyTemplateVariables(cfg.welcomeMessage, member);
          const embed = new EmbedBuilder()
            .setColor(resolveEmbedColor(cfg.themeColor))
            .setDescription(text)
            .setThumbnail(member.user.displayAvatarURL({size: 128}))
            .setTimestamp();
          await ch.send({content: `<@${member.id}>`, embeds: [embed]});
        }
      } catch {
        // ignore
      }
    }

    // Greet (Ghost ping)
    for (const greetChId of cfg.greetChannels) {
      try {
        const ch = await guild.channels.fetch(greetChId);
        if (ch && ch.isTextBased() && !ch.isDMBased() && 'send' in ch) {
          const sent = await ch.send(`<@${member.id}>`);
          setTimeout(() => {
            void sent.delete().catch(() => {});
          }, 1200);
        }
      } catch {
        // ignore
      }
    }
  });

  // 2. LockName & BoostEmbed
  client.on(
    Events.GuildMemberUpdate,
    async (oldMember: GuildMember | PartialGuildMember, newMember: GuildMember) => {
      const cfg = botStorage.getGuild(newMember.guild.id);
      const locked = cfg.lockedNicknames[newMember.id];
      if (locked && newMember.nickname !== locked) {
        try {
          await newMember.setNickname(locked, 'Pseudo verrouillé (-lockname)');
        } catch {
          // ignore
        }
      }

      if (
        !oldMember.premiumSince &&
        newMember.premiumSince &&
        cfg.boostEnabled &&
        cfg.boostChannelId
      ) {
        try {
          const ch = await newMember.guild.channels.fetch(cfg.boostChannelId);
          if (ch && ch.isTextBased() && !ch.isDMBased() && 'send' in ch) {
            const embed = new EmbedBuilder()
              .setColor(0xf472b6)
              .setTitle('💎 Nouveau Boost !')
              .setDescription(applyTemplateVariables(cfg.boostMessage, newMember))
              .setThumbnail(newMember.user.displayAvatarURL({size: 128}))
              .setTimestamp();
            await ch.send({embeds: [embed]});
          }
        } catch {
          // ignore
        }
      }
    }
  );

  // 3. Vanity URL Alert
  client.on(Events.GuildUpdate, async (oldGuild: Guild, newGuild: Guild) => {
    const cfg = botStorage.getGuild(newGuild.id);
    if (
      cfg.vanityAlertEnabled &&
      oldGuild.vanityURLCode !== newGuild.vanityURLCode
    ) {
      const channelId = cfg.vanityAlertChannelId || cfg.logsChannelId;
      if (channelId) {
        try {
          const ch = await newGuild.channels.fetch(channelId);
          if (ch && ch.isTextBased() && !ch.isDMBased() && 'send' in ch) {
            const embed = new EmbedBuilder()
              .setColor(0xdc2626)
              .setTitle('🚨 Alerte Vanity URL modifiée')
              .setDescription(
                `Ancienne URL : \`${oldGuild.vanityURLCode || 'aucune'}\`\nNouvelle URL : \`${newGuild.vanityURLCode || 'aucune'}\``
              )
              .setTimestamp();
            await ch.send({embeds: [embed]});
          }
        } catch {
          // ignore
        }
      }
      cfg.lastKnownVanity = newGuild.vanityURLCode;
      botStorage.saveSoon();
    }
  });

  // 4. Anti-Nuke & Auto-Reconstruction on Channel Delete / Role Delete / Ban Add
  client.on(Events.ChannelDelete, async (channel) => {
    if (!('guild' in channel) || !channel.guild) return;
    const guild = channel.guild;
    const cfg = botStorage.getGuild(guild.id);
    if (!cfg.antinukeEnabled && !cfg.autoReconstructEnabled) return;

    let executorId: string | null = null;
    try {
      const logs = await guild.fetchAuditLogs({
        type: AuditLogEvent.ChannelDelete,
        limit: 1,
      });
      const entry = logs.entries.first();
      if (entry && entry.targetId === channel.id) {
        executorId = entry.executorId;
      }
    } catch {
      // ignore
    }

    if (isTrustedSecurityBypass(guild, executorId)) return;

    await handleAntiNukeTrigger(guild, executorId, `Suppression salon #${channel.name}`);

    if (cfg.autoReconstructEnabled) {
      try {
        await guild.channels.create({
          name: channel.name,
          type: channel.type === ChannelType.GuildVoice ? ChannelType.GuildVoice : ChannelType.GuildText,
          parent: channel.parentId ?? undefined,
          position: 'rawPosition' in channel ? channel.rawPosition : undefined,
          reason: 'Reconstruction automatique (Sécurité)',
        });
        await sendGuildLog(
          guild,
          '🛠️ Salon reconstruit automatiquement',
          `Le salon **#${channel.name}** supprimé par <@${executorId || 'inconnu'}> a été recréé.`,
          true
        );
      } catch {
        // ignore
      }
    }
  });

  client.on(Events.GuildRoleDelete, async (role: Role) => {
    const guild = role.guild;
    const cfg = botStorage.getGuild(guild.id);
    if (!cfg.antinukeEnabled && !cfg.autoReconstructEnabled) return;

    let executorId: string | null = null;
    try {
      const logs = await guild.fetchAuditLogs({
        type: AuditLogEvent.RoleDelete,
        limit: 1,
      });
      const entry = logs.entries.first();
      if (entry && entry.targetId === role.id) {
        executorId = entry.executorId;
      }
    } catch {
      // ignore
    }

    if (isTrustedSecurityBypass(guild, executorId)) return;

    await handleAntiNukeTrigger(guild, executorId, `Suppression rôle @${role.name}`);

    if (cfg.autoReconstructEnabled) {
      try {
        await guild.roles.create({
          name: role.name,
          color: role.color,
          hoist: role.hoist,
          mentionable: role.mentionable,
          permissions: role.permissions,
          reason: 'Reconstruction automatique (Sécurité)',
        });
        await sendGuildLog(
          guild,
          '🛠️ Rôle reconstruit automatiquement',
          `Le rôle **${role.name}** supprimé par <@${executorId || 'inconnu'}> a été recréé.`,
          true
        );
      } catch {
        // ignore
      }
    }
  });

  client.on(Events.GuildBanAdd, async (ban) => {
    const guild = ban.guild;
    const cfg = botStorage.getGuild(guild.id);
    if (!cfg.antinukeEnabled) return;

    let executorId: string | null = null;
    try {
      const logs = await guild.fetchAuditLogs({
        type: AuditLogEvent.MemberBanAdd,
        limit: 1,
      });
      const entry = logs.entries.first();
      if (entry && entry.targetId === ban.user.id) {
        executorId = entry.executorId;
      }
    } catch {
      // ignore
    }

    await handleAntiNukeTrigger(guild, executorId, `Bannissement de ${ban.user.tag}`);
  });

  // 5. Anti-Move on ChannelUpdate
  client.on(
    Events.ChannelUpdate,
    async (oldCh: GuildBasedChannel | {id: string}, newCh: GuildBasedChannel | {id: string}) => {
      if (!('guild' in newCh) || !('guild' in oldCh)) return;
      const guild = newCh.guild;
      const cfg = botStorage.getGuild(guild.id);
      if (!cfg.antimoveEnabled) return;

      const movedParent = oldCh.parentId !== newCh.parentId;
      const movedPos =
        'rawPosition' in oldCh &&
        'rawPosition' in newCh &&
        Math.abs(oldCh.rawPosition - newCh.rawPosition) > 0;
      if (!movedParent && !movedPos) return;

      let executorId: string | null = null;
      try {
        const logs = await guild.fetchAuditLogs({
          type: AuditLogEvent.ChannelUpdate,
          limit: 1,
        });
        const entry = logs.entries.first();
        if (entry && entry.targetId === newCh.id) {
          executorId = entry.executorId;
        }
      } catch {
        // ignore
      }
      if (isTrustedSecurityBypass(guild, executorId)) return;

      try {
        if ('edit' in newCh) {
          await newCh.edit({
            parent: oldCh.parentId,
            position: 'rawPosition' in oldCh ? oldCh.rawPosition : undefined,
            reason: 'Anti-Move automatique',
          });
        }
      } catch {
        // ignore
      }
    }
  );

  // 6. Snipe Cache on MessageDelete
  client.on(Events.MessageDelete, (message: Message | PartialMessage) => {
    if (!message.guild || message.author?.bot) return;
    snipeCache.set(message.channelId, {
      content: message.content || '[Contenu média / embed]',
      authorTag: message.author?.tag || 'Membre inconnu',
      authorAvatar: message.author?.displayAvatarURL({size: 128}) || null,
      deletedAt: Date.now(),
    });
  });

  // 7. Auto-Moderation, XP, AutoRank, PicOnly, AutoThread, AutoReact
  client.on(Events.MessageCreate, async (message: Message) => {
    if (message.author.bot) return;

    // Relay if active discussion
    if (onRelayMessage) {
      await onRelayMessage(message);
    }

    if (!message.guild) return;
    const guild = message.guild;
    const cfg = botStorage.getGuild(guild.id);
    const member = message.member;

    // Track message stats & XP
    const eco = botStorage.getMember(guild.id, message.author.id);
    const dayKey = new Date().toISOString().slice(0, 10);
    eco.messagesCount += 1;
    eco.messagesHistory[dayKey] = (eco.messagesHistory[dayKey] || 0) + 1;
    eco.xp += 12;
    const neededXp = eco.level * 120;
    if (eco.xp >= neededXp) {
      eco.xp -= neededXp;
      eco.level += 1;
    }

    // Check AutoRank message thresholds
    if (member && cfg.autoRankRules.length > 0 && !cfg.blRank[member.id]) {
      for (const rule of cfg.autoRankRules) {
        if (rule.mode === 'messages' && eco.messagesCount >= rule.threshold) {
          if (!member.roles.cache.has(rule.roleId)) {
            void member.roles.add(rule.roleId, 'AutoRank messages').catch(() => {});
          }
        }
      }
    }
    botStorage.saveSoon();

    const isStaff =
      member?.permissions.has(PermissionsBitField.Flags.ManageMessages) ||
      isTrustedSecurityBypass(guild, message.author.id);

    if (!isStaff) {
      // PicOnly
      if (
        cfg.piconlyChannels.includes(message.channelId) &&
        message.attachments.size === 0 &&
        !/https?:\/\/\S+\.(png|jpe?g|gif|webp)/i.test(message.content)
      ) {
        await message.delete().catch(() => {});
        return;
      }

      // Anti-Link
      const linkException = cfg.antilinkExceptions[message.channelId];
      const antilinkActive =
        linkException === 'deny' || (cfg.antilink && linkException !== 'allow');
      if (
        antilinkActive &&
        /(https?:\/\/|discord\.gg\/|discord\.com\/invite\/)/i.test(message.content)
      ) {
        await message.delete().catch(() => {});
        await sendGuildLog(
          guild,
          '🔗 Lien supprimé (Anti-Lien)',
          `<@${message.author.id}> dans <#${message.channelId}>`
        );
        return;
      }

      // Anti-MassMention
      if (
        cfg.antimassmention &&
        message.mentions.users.size + message.mentions.roles.size >= 5
      ) {
        await message.delete().catch(() => {});
        await sendGuildLog(
          guild,
          '📢 Mentions en masse bloquées',
          `<@${message.author.id}> dans <#${message.channelId}>`
        );
        return;
      }

      // Badwords
      if (cfg.badwordsEnabled && cfg.badwordsList.length > 0) {
        const lower = message.content.toLowerCase();
        if (cfg.badwordsList.some((w) => lower.includes(w.toLowerCase()))) {
          await message.delete().catch(() => {});
          return;
        }
      }

      // Anti-Spam
      const spamEx = cfg.antispamExceptions[message.channelId];
      const antispamActive =
        spamEx === 'deny' || (cfg.antispam && spamEx !== 'allow');
      if (antispamActive) {
        const key = `${guild.id}:${message.author.id}`;
        const now = Date.now();
        const times = (spamTracker.get(key) || []).filter((t) => now - t < 5000);
        times.push(now);
        spamTracker.set(key, times);
        if (times.length >= 6) {
          await message.delete().catch(() => {});
          if (member?.moderatable) {
            await member.timeout(60_000, 'Anti-Spam automatique').catch(() => {});
          }
          return;
        }
      }
    }

    // AutoReact
    const reactEmoji = cfg.autoreactRules[message.channelId];
    if (reactEmoji) {
      await message.react(reactEmoji).catch(() => {});
    }

    // AutoThread
    if (cfg.autothreadChannels.includes(message.channelId)) {
      await message
        .startThread({
          name: `Fil · ${message.author.username}`.slice(0, 90),
          autoArchiveDuration: 1440,
        })
        .catch(() => {});
    }
  });

  // 8. Voice Tracking & Voicemaster Temp Channels
  client.on(
    Events.VoiceStateUpdate,
    async (oldState: VoiceState, newState: VoiceState) => {
      const guild = newState.guild || oldState.guild;
      const cfg = botStorage.getGuild(guild.id);
      const userId = newState.id || oldState.id;
      const key = `${guild.id}:${userId}`;

      // Join voice tracking
      if (!oldState.channelId && newState.channelId) {
        voiceJoinTimes.set(key, Date.now());
      } else if (oldState.channelId && !newState.channelId) {
        const started = voiceJoinTimes.get(key);
        voiceJoinTimes.delete(key);
        if (started) {
          const mins = Math.max(1, Math.floor((Date.now() - started) / 60_000));
          const eco = botStorage.getMember(guild.id, userId);
          const dayKey = new Date().toISOString().slice(0, 10);
          eco.voiceMinutes += mins;
          eco.voiceHistory[dayKey] = (eco.voiceHistory[dayKey] || 0) + mins;
          eco.pocket += mins * cfg.ecoSettings.voiceGainPerMin;
          botStorage.saveSoon();
        }
      }

      // Voicemaster generator
      if (
        cfg.voicemasterGeneratorId &&
        newState.channelId === cfg.voicemasterGeneratorId &&
        newState.member
      ) {
        try {
          const parent = newState.channel?.parent ?? undefined;
          const created = await guild.channels.create({
            name: `🔊 Vocal de ${newState.member.displayName}`.slice(0, 90),
            type: ChannelType.GuildVoice,
            parent,
            permissionOverwrites: [
              {
                id: newState.member.id,
                allow: [
                  PermissionsBitField.Flags.ManageChannels,
                  PermissionsBitField.Flags.MoveMembers,
                  PermissionsBitField.Flags.Connect,
                ],
              },
            ],
          });
          cfg.tempVoiceChannels[created.id] = {
            ownerId: newState.member.id,
            locked: false,
          };
          botStorage.saveSoon();
          await newState.setChannel(created);
        } catch {
          // ignore
        }
      }

      // Cleanup empty temp voice channels
      if (
        oldState.channelId &&
        cfg.tempVoiceChannels[oldState.channelId] &&
        oldState.channel &&
        oldState.channel.members.size === 0
      ) {
        delete cfg.tempVoiceChannels[oldState.channelId];
        botStorage.saveSoon();
        await oldState.channel.delete('Salon temporaire Voicemaster vide').catch(() => {});
      }
    }
  );
}

export async function syncMemberCountVoiceChannel(
  guild: Guild,
  cfg: GuildConfig
): Promise<{ok: boolean; channelName?: string; reason?: string}> {
  if (!cfg.memberCountVoiceChannelId) {
    return {ok: false, reason: 'Aucun salon vocal configuré.'};
  }
  try {
    const ch = await guild.channels
      .fetch(cfg.memberCountVoiceChannelId)
      .catch(() => null);
    if (!ch) {
      return {ok: false, reason: 'Salon vocal introuvable.'};
    }
    if (
      ch.type !== ChannelType.GuildVoice &&
      ch.type !== ChannelType.GuildStageVoice
    ) {
      return {ok: false, reason: 'Cet ID ne correspond pas à un salon vocal.'};
    }
    const targetName = `👤 • Membres : ${guild.memberCount}`;
    if (ch.name !== targetName) {
      await ch.setName(
        targetName,
        'Actualisation automatique du compteur de membres (1 min)'
      );
    }
    return {ok: true, channelName: targetName};
  } catch {
    return {
      ok: false,
      reason: 'Impossible de renommer le salon (permissions ou limite Discord).',
    };
  }
}
