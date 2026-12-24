import crypto from 'node:crypto';
import {
  ActionRowBuilder,
  AttachmentBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelType,
  EmbedBuilder,
  MessageFlags,
  ModalBuilder,
  PermissionsBitField,
  RoleSelectMenuBuilder,
  StringSelectMenuBuilder,
  TextInputBuilder,
  TextInputStyle,
  UserSelectMenuBuilder,
} from 'discord.js';
import type {
  Client,
  Guild,
  GuildMember,
  GuildTextBasedChannel,
  Interaction,
  Message,
  Role,
} from 'discord.js';
import {
  CARD_THEMES,
  renderBalanceCard,
  renderRankCard,
  renderWinnerCard,
} from './cardRenderer.ts';
import {
  CATEGORY_META,
  COMMAND_BY_NAME,
  UNIFIED_COMMANDS,
  formatCommandUsage,
  getAllActivePrefixes,
  getCategoryPrefix,
} from './commandsRegistry.ts';
import {
  TICKET_CATEGORY_ORDER,
  buildCasinoReactRolePanel,
  buildConfigPanel,
  buildGiveawayDraftPanel,
  buildGiveawayLiveEmbed,
  buildHelpPanel,
  buildInfoSupportEmbed,
  buildMyPermissionsPanel,
  buildSanctionsPanel,
  buildSupportInfoPanel,
  buildTicketPanel,
  buildTicketWelcomeMessage,
  resolveEmbedColor,
} from './panels.ts';
import type {ConfigSection} from './panels.ts';
import {
  createGuildSnapshot,
  getSnipedMessage,
  sendGuildLog,
  syncMemberCountVoiceChannel,
} from './securityEngine.ts';
import {botStorage} from './storage.ts';
import type {
  CommandCategoryId,
  GiveawayConfig,
  GuildConfig,
  SanctionFilterKey,
  TicketCategoryKey,
  WinnerCardTheme,
} from './types.ts';

// Draft states for interactive builders
const giveawayDrafts = new Map<string, GiveawayConfig>();
const embedDrafts = new Map<
  string,
  {title: string; description: string; color: string; footer: string; channelId: string | null}
>();
const auctionDrafts = new Map<
  string,
  {lot: string; startPrice: number; durationMs: number}
>();
const activeAuctions = new Map<
  string,
  {lot: string; currentBid: number; leaderId: string | null; endsAt: number; channelId: string}
>();
const activeDrops = new Map<string, {amount: number; claimed: boolean}>();
const activeGifts = new Map<string, {userId: string; bet: number; winningIndex: number}>();
const activeDiscussions = new Map<string, string>(); // channelId -> targetChannelId
const pendingTicketRoleMention = new Map<
  string,
  {guildId: string; channelId: string; userId: string; catKey: TicketCategoryKey; expiresAt: number}
>();

async function ensureTicketDiscordCategory(
  guild: Guild,
  cfg: GuildConfig,
  catKey: TicketCategoryKey
) {
  const cat = cfg.ticketCategories[catKey];
  if (!cat) return null;

  if (cat.discordCategoryId) {
    const existing = await guild.channels.fetch(cat.discordCategoryId).catch(() => null);
    if (existing && existing.type === ChannelType.GuildCategory) {
      return existing;
    }
  }

  const overwrites: Array<{id: string; allow?: bigint[]; deny?: bigint[]}> = [
    {id: guild.id, deny: [PermissionsBitField.Flags.ViewChannel]},
  ];
  if (guild.client.user?.id) {
    overwrites.push({
      id: guild.client.user.id,
      allow: [
        PermissionsBitField.Flags.ViewChannel,
        PermissionsBitField.Flags.ManageChannels,
        PermissionsBitField.Flags.SendMessages,
        PermissionsBitField.Flags.ManageThreads,
      ],
    });
  }
  for (const rId of cat.staffRoleIds) {
    overwrites.push({
      id: rId,
      allow: [
        PermissionsBitField.Flags.ViewChannel,
        PermissionsBitField.Flags.SendMessages,
        PermissionsBitField.Flags.ReadMessageHistory,
      ],
    });
  }

  const created = await guild.channels.create({
    name: `${cat.emoji}・${cat.label}`.slice(0, 95),
    type: ChannelType.GuildCategory,
    permissionOverwrites: overwrites,
    reason: `Catégorie de ticket dédiée (${cat.label})`,
  });

  cat.discordCategoryId = created.id;
  botStorage.saveSoon();
  return created;
}

async function syncTicketCategoryOverwrites(
  guild: Guild,
  cfg: GuildConfig,
  catKey: TicketCategoryKey
): Promise<void> {
  const cat = cfg.ticketCategories[catKey];
  if (!cat?.discordCategoryId) return;
  const discordCat = await guild.channels.fetch(cat.discordCategoryId).catch(() => null);
  if (!discordCat || discordCat.type !== ChannelType.GuildCategory) return;

  for (const rId of cat.staffRoleIds) {
    await discordCat.permissionOverwrites
      .edit(rId, {
        ViewChannel: true,
        SendMessages: true,
        ReadMessageHistory: true,
      })
      .catch(() => {});
  }
}

async function ensureAllTicketCategories(guild: Guild, cfg: GuildConfig): Promise<number> {
  let createdCount = 0;
  for (const k of TICKET_CATEGORY_ORDER) {
    const beforeId = cfg.ticketCategories[k].discordCategoryId;
    const ch = await ensureTicketDiscordCategory(guild, cfg, k);
    if (ch && ch.id !== beforeId) {
      createdCount += 1;
    }
  }
  return createdCount;
}

const COLOR_NAME_MAP: Record<string, string> = {
  rouge: '#DC2626',
  bleu: '#2563EB',
  vert: '#16A34A',
  rose: '#EC4899',
  violet: '#7C3AED',
  noir: '#0F172A',
  blanc: '#F8FAFC',
  jaune: '#EAB308',
  orange: '#EA580C',
  indigo: '#4F46E5',
  sakura: '#F472B6',
};

const SHOP_ITEMS: Record<string, {name: string; price: number; desc: string}> = {
  cafe: {name: 'Café Énergisant', price: 150, desc: 'Boost moral de travail'},
  montre: {name: 'Montre de Luxe', price: 2500, desc: 'Objet de prestige'},
  vip: {name: 'Pass VIP', price: 10000, desc: 'Badge VIP sur le profil'},
  clef: {name: 'Clé Mystère', price: 1200, desc: 'Ouvre un coffre bonus'},
  bouclier: {name: 'Bouclier Anti-Vol', price: 3000, desc: 'Protège votre poche'},
};

const BLACK_MARKET_ITEMS: Record<string, {name: string; price: number}> = {
  crochet: {name: 'Crochet de serrure', price: 800},
  gants: {name: 'Gants discrets', price: 1200},
  masque: {name: 'Masque sombre', price: 1500},
};

const BUILDINGS_CATALOG: Record<string, {name: string; price: number; income: number}> = {
  kiosque: {name: 'Kiosque', price: 1000, income: 120},
  boutique: {name: 'Boutique', price: 5000, income: 650},
  usine: {name: 'Usine', price: 20000, income: 2800},
  gratte_ciel: {name: 'Gratte-ciel', price: 75000, income: 11000},
};

const TYCOON_CATALOG: Record<string, {name: string; price: number; income: number}> = {
  serveur: {name: 'Ferme de Serveurs', price: 4000, income: 500},
  studio: {name: 'Studio Média', price: 15000, income: 2100},
  banque: {name: 'Banque Privée', price: 60000, income: 9000},
};

const ARMY_UNITS: Record<string, {name: string; price: number; power: number}> = {
  fantassin: {name: 'Fantassin', price: 300, power: 10},
  commando: {name: 'Commando', price: 900, power: 35},
  blinde: {name: 'Blindé', price: 2500, power: 110},
};

const COLLECTION_CARDS = [
  {name: 'Sakura Kitsune', power: 92, rarity: 'Légendaire'},
  {name: 'Chevalier d’Obsidienne', power: 84, rarity: 'Épique'},
  {name: 'Gardien Émeraude', power: 76, rarity: 'Rare'},
  {name: 'Ombre Cyber', power: 68, rarity: 'Rare'},
  {name: 'Éclaireur Royal', power: 55, rarity: 'Commune'},
  {name: 'Drone Urbain', power: 48, rarity: 'Commune'},
];

export function parseDurationMs(input: string): number | null {
  const m = input.trim().toLowerCase().match(/^(\d+)\s*(s|sec|m|min|h|j|d|w)?$/);
  if (!m) return null;
  const val = Number.parseInt(m[1], 10);
  if (!Number.isFinite(val) || val <= 0) return null;
  const unit = m[2] || 'm';
  switch (unit) {
    case 's':
    case 'sec':
      return val * 1000;
    case 'm':
    case 'min':
      return val * 60 * 1000;
    case 'h':
      return val * 60 * 60 * 1000;
    case 'j':
    case 'd':
      return val * 24 * 60 * 60 * 1000;
    case 'w':
      return val * 7 * 24 * 60 * 60 * 1000;
    default:
      return null;
  }
}

function getMemberPermLevel(guild: Guild, member: GuildMember, cfg: GuildConfig): number {
  if (member.id === guild.ownerId) return 9;
  if (member.permissions.has(PermissionsBitField.Flags.Administrator)) return 8;
  let max = cfg.permLevels[member.id] ?? 0;
  for (const roleId of member.roles.cache.keys()) {
    const lvl = cfg.permLevels[roleId];
    if (typeof lvl === 'number' && lvl > max) max = lvl;
  }
  if (max === 0 && member.permissions.has(PermissionsBitField.Flags.ModerateMembers)) {
    max = 3;
  }
  return max;
}

function replyEmbed(cfg: GuildConfig, title: string, description: string, colorOverride?: number) {
  return new EmbedBuilder()
    .setColor(colorOverride ?? resolveEmbedColor(cfg.themeColor))
    .setTitle(title)
    .setDescription(description)
    .setTimestamp();
}

async function resolveTargetMember(guild: Guild, arg: string | undefined): Promise<GuildMember | null> {
  if (!arg) return null;
  const id = arg.replace(/[<@!>]/g, '');
  if (!/^\d{17,20}$/.test(id)) return null;
  try {
    return await guild.members.fetch(id);
  } catch {
    return null;
  }
}

function resolveTargetId(arg: string | undefined): string | null {
  if (!arg) return null;
  const id = arg.replace(/[<@!&#>]/g, '');
  return /^\d{17,20}$/.test(id) ? id : null;
}

async function resolveTargetRole(guild: Guild, arg: string | undefined): Promise<Role | null> {
  if (!arg) return null;
  const id = arg.replace(/[<@&>]/g, '');
  if (/^\d{17,20}$/.test(id)) {
    return guild.roles.cache.get(id) || (await guild.roles.fetch(id).catch(() => null));
  }
  const lower = arg.toLowerCase();
  return guild.roles.cache.find((r) => r.name.toLowerCase() === lower) || null;
}

function parseAmount(raw: string | undefined, maxAvailable: number): number | null {
  if (!raw) return null;
  if (raw.toLowerCase() === 'all' || raw.toLowerCase() === 'tout') {
    return maxAvailable > 0 ? maxAvailable : 0;
  }
  const n = Number.parseInt(raw, 10);
  if (!Number.isFinite(n) || n <= 0) return null;
  return n;
}

function checkCooldown(
  ecoCooldowns: Record<string, number>,
  key: string,
  durationMs: number
): number {
  const now = Date.now();
  const until = ecoCooldowns[key] || 0;
  if (until > now) return until - now;
  ecoCooldowns[key] = now + durationMs;
  return 0;
}

export async function relayDiscussionMessage(message: Message): Promise<void> {
  if (message.author.bot) return;
  const targetChannelId = activeDiscussions.get(message.channelId);
  if (!targetChannelId) return;
  try {
    const ch = await message.client.channels.fetch(targetChannelId);
    if (ch && ch.isTextBased() && !ch.isDMBased() && 'send' in ch) {
      await ch.send(
        `**[${message.guild?.name || 'Serveur'}] ${message.author.username} :** ${message.content || '[média]'}`
      );
    }
  } catch {
    // ignore relay error
  }
}

function findTargetGiveaway(
  cfg: GuildConfig,
  channelId: string,
  arg: string | undefined,
  repliedMessageId: string | undefined,
  mode: 'any' | 'active' | 'ended' | 'paused'
) {
  const matchesMode = (g: GuildConfig['giveaways'][number]) => {
    if (mode === 'active') return !g.ended;
    if (mode === 'ended') return g.ended;
    if (mode === 'paused') return !g.ended && Boolean(g.paused);
    return true;
  };

  if (arg) {
    const clean = arg.trim();
    const byId = cfg.giveaways.find(
      (g) => g.id.toLowerCase() === clean.toLowerCase() || g.messageId === clean
    );
    if (byId) return byId;
  }

  if (repliedMessageId) {
    const byReply = cfg.giveaways.find((g) => g.messageId === repliedMessageId);
    if (byReply) return byReply;
  }

  const sameChannel = [...cfg.giveaways]
    .reverse()
    .find((g) => g.channelId === channelId && matchesMode(g));
  if (sameChannel) return sameChannel;

  return [...cfg.giveaways].reverse().find(matchesMode) || null;
}

export async function finalizeGiveaway(
  client: Client,
  guildId: string,
  giveawayId: string
): Promise<void> {
  const cfg = botStorage.getGuild(guildId);
  const gw = cfg.giveaways.find((g) => g.id === giveawayId);
  if (!gw || gw.ended) return;

  gw.ended = true;
  gw.paused = false;
  gw.pausedRemainingMs = undefined;
  const pool = [...gw.participants];
  const winners: string[] = [];
  while (winners.length < gw.winnersCount && pool.length > 0) {
    const idx = Math.floor(Math.random() * pool.length);
    const [picked] = pool.splice(idx, 1);
    if (picked) winners.push(picked);
  }
  gw.winnerIds = winners;
  botStorage.saveNow();

  try {
    const guild = await client.guilds.fetch(guildId);
    const ch = await guild.channels.fetch(gw.channelId);
    if (!ch || !ch.isTextBased() || ch.isDMBased() || !('send' in ch)) return;

    const updatedEmbed = buildGiveawayLiveEmbed({
      id: gw.id,
      prize: gw.prize,
      description: gw.description,
      endsAt: gw.endsAt,
      winnersCount: gw.winnersCount,
      participantsCount: gw.participants.length,
      hostId: gw.hostId,
      emoji: gw.emoji,
      theme: gw.cardTheme,
      ended: true,
      winnerIds: winners,
    });

    const disabledRow = new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder()
        .setCustomId(`gw:join:${gw.id}`)
        .setLabel(`Terminé (${gw.participants.length})`)
        .setStyle(ButtonStyle.Secondary)
        .setDisabled(true)
    );

    const msg = await ch.messages.fetch(gw.messageId).catch(() => null);
    if (msg) {
      await msg.edit({embeds: [updatedEmbed], components: [disabledRow]}).catch(() => {});
    }

    if (winners.length === 0) {
      await ch.send({
        embeds: [
          replyEmbed(
            cfg,
            `${gw.emoji} Giveaway terminé`,
            `Personne n’a participé pour remporter **${gw.prize}**.`
          ),
        ],
      });
      return;
    }

    // Render PNG winner card for each winner!
    const attachments: AttachmentBuilder[] = [];
    for (const winnerId of winners.slice(0, 4)) {
      const user = await client.users.fetch(winnerId).catch(() => null);
      if (user) {
        const png = await renderWinnerCard({
          theme: gw.cardTheme,
          displayName: user.globalName || user.username,
          username: user.username,
          prize: gw.prize,
          serverName: guild.name,
          avatarUrl: user.displayAvatarURL({size: 256}),
          emojiLabel: 'GAGNANT GIVEAWAY',
        });
        attachments.push(
          new AttachmentBuilder(png, {name: `gagnant-${user.id}.png`})
        );
      }
    }

    await ch.send({
      content: `🎉 Félicitations ${winners.map((id) => `<@${id}>`).join(', ')} ! Vous remportez **${gw.prize}** !`,
      files: attachments,
    });
  } catch {
    // ignore dispatch failure
  }
}

export async function handleBotMessageCommand(
  message: Message,
  onLog: (level: 'info' | 'warn' | 'error' | 'event', source: string, msg: string) => void
): Promise<void> {
  if (message.author.bot || !message.guild) return;

  const globalDb = botStorage.getRaw();
  if (globalDb.botBlockedUsers.includes(message.author.id)) return;

  const guild = message.guild;
  const cfg = botStorage.getGuild(guild.id);
  const prefix = cfg.prefix || '-';
  const allPrefixes = getAllActivePrefixes(prefix);
  const matchedPrefix =
    allPrefixes.find((p) => message.content.startsWith(p)) || null;

  // Capture @role mention when waiting from -config -> Tickets
  const pendingKey = `${guild.id}:${message.author.id}`;
  const pending = pendingTicketRoleMention.get(pendingKey);
  if (pending && pending.channelId === message.channelId) {
    if (Date.now() > pending.expiresAt) {
      pendingTicketRoleMention.delete(pendingKey);
    } else {
      const lower = message.content.trim().toLowerCase();
      if (lower === 'annuler' || lower === 'cancel') {
        pendingTicketRoleMention.delete(pendingKey);
        await message.delete().catch(() => {});
        if ('send' in message.channel && typeof message.channel.send === 'function') {
          await message.channel.send({
            embeds: [replyEmbed(cfg, '❌ Sélection annulée', 'Aucun rôle n’a été modifié.')],
          });
        }
        return;
      }
      if (lower === 'reset' || lower === 'aucun') {
        pendingTicketRoleMention.delete(pendingKey);
        cfg.ticketCategories[pending.catKey].staffRoleIds = [];
        botStorage.saveSoon();
        await message.delete().catch(() => {});
        if ('send' in message.channel && typeof message.channel.send === 'function') {
          await message.channel.send({
            embeds: [
              replyEmbed(
                cfg,
                '🧹 Rôles effacés',
                `Les rôles staff mentionnés pour **${cfg.ticketCategories[pending.catKey].label}** ont été retirés.`
              ),
            ],
          });
        }
        return;
      }
      if (message.mentions.roles.size > 0) {
        pendingTicketRoleMention.delete(pendingKey);
        const roleIds = Array.from(message.mentions.roles.keys());
        const cat = cfg.ticketCategories[pending.catKey];
        cat.staffRoleIds = roleIds;
        botStorage.saveSoon();
        await syncTicketCategoryOverwrites(guild, cfg, pending.catKey);
        await message.delete().catch(() => {});
        if ('send' in message.channel && typeof message.channel.send === 'function') {
          await message.channel.send({
            embeds: [
              replyEmbed(
                cfg,
                '✅ Rôle(s) staff enregistré(s)',
                `Catégorie : ${cat.emoji} **${cat.label}**\nRôle(s) mentionné(s) à l’ouverture : ${roleIds.map((id) => `<@&${id}>`).join(', ')}`
              ),
            ],
          });
        }
        return;
      }
      if (!matchedPrefix) {
        await message.reply({
          content: '⚠️ Veuillez mentionner au moins un rôle avec `@` (ex: `@Staff`), ou tapez `annuler`.',
        });
        return;
      }
    }
  }

  if (!matchedPrefix) return;
  const rawBody = message.content.slice(matchedPrefix.length).trim();
  if (!rawBody) return;

  const args = rawBody.split(/\s+/);
  let cmdInput = (args.shift() || '').toLowerCase();

  // Check custom server aliases
  if (cfg.aliases[cmdInput]) {
    const mapped = cfg.aliases[cmdInput].split(/\s+/);
    cmdInput = mapped[0].toLowerCase();
    args.unshift(...mapped.slice(1));
  }

  // Check custom server text commands (base prefix only)
  if (matchedPrefix === prefix && cfg.customCommands[cmdInput]) {
    await message.reply(cfg.customCommands[cmdInput]);
    return;
  }

  // Support compound aliases like "server pic", "lb suggestions", "set perm", "del perm"
  if (cmdInput === 'server' && args[0]?.toLowerCase() === 'pic') {
    cmdInput = 'serverpic';
    args.shift();
  } else if (cmdInput === 'lb' && args[0]?.toLowerCase() === 'suggestions') {
    cmdInput = 'lbsuggestions';
    args.shift();
  } else if (cmdInput === 'set' && args[0]?.toLowerCase() === 'perm') {
    cmdInput = 'perms';
    args[0] = 'set';
  } else if (cmdInput === 'del' && args[0]?.toLowerCase() === 'perm') {
    cmdInput = 'perms';
    args[0] = 'del';
  } else if ((cmdInput === 'gw' || cmdInput === 'giveaway') && args[0]) {
    const sub = args[0].toLowerCase();
    const gwSubMap: Record<string, string> = {
      start: 'gstart',
      create: 'gstart',
      end: 'gend',
      stop: 'gend',
      reroll: 'greroll',
      rerolles: 'greroll',
      list: 'glist',
      liste: 'glist',
      info: 'ginfo',
      infos: 'ginfo',
      pause: 'gpause',
      resume: 'gresume',
      unpause: 'gresume',
      delete: 'gdelete',
      del: 'gdelete',
      cancel: 'gdelete',
    };
    if (gwSubMap[sub]) {
      cmdInput = gwSubMap[sub];
      args.shift();
    }
  }

  const def = COMMAND_BY_NAME.get(cmdInput);
  if (!def) return;

  // Enforce the command's category prefix
  const expectedPrefix = getCategoryPrefix(def.category, prefix);
  if (matchedPrefix !== expectedPrefix) return;

  const member = message.member;
  if (!member) return;

  const userLevel = getMemberPermLevel(guild, member, cfg);
  const requiredLevel = cfg.commandMinPerms[def.name] ?? def.minPerm ?? 0;

  if (requiredLevel === 0 && !cfg.publicEnabled && userLevel < 1) {
    return;
  }

  if (userLevel < requiredLevel) {
    await message.reply({
      embeds: [
        replyEmbed(
          cfg,
          '⛔ Permission insuffisante',
          `Cette commande nécessite le niveau de permission **${requiredLevel}** (vous avez **${userLevel}**).`,
          0xdc2626
        ),
      ],
    });
    return;
  }

  onLog('event', `${matchedPrefix}${def.name}`, `${message.author.username} dans #${'name' in message.channel ? message.channel.name : message.channelId}`);

  const sendReply = async (
    payload: Parameters<Message['reply']>[0]
  ) => message.reply(payload);

  const sendChannel = async (
    payload: Parameters<GuildTextBasedChannel['send']>[0]
  ) => {
    if ('send' in message.channel && typeof message.channel.send === 'function') {
      return message.channel.send(payload);
    }
    return message.reply(payload as Parameters<Message['reply']>[0]);
  };

  try {
    switch (def.name) {
      // ==================== ABSENCES ====================
      case 'absence': {
        const durMs = parseDurationMs(args[0]);
        const reason = args.slice(1).join(' ').trim();
        if (!durMs || !reason) {
          await sendReply({
            embeds: [
              replyEmbed(
                cfg,
                '❌ Usage invalide',
                `Utilisation : \`${prefix}absence <durée> <raison>\` (ex. \`${prefix}absence 3j Vacances\`).`,
                0xdc2626
              ),
            ],
          });
          return;
        }
        const now = Date.now();
        const rec = {
          id: crypto.randomUUID().slice(0, 6),
          userId: message.author.id,
          reason: reason.slice(0, 200),
          startedAt: now,
          endsAt: now + durMs,
          active: true,
        };
        cfg.absences.unshift(rec);
        botStorage.saveSoon();
        await sendReply({
          embeds: [
            replyEmbed(
              cfg,
              '📅 Absence enregistrée',
              `• **Membre :** <@${message.author.id}>\n• **ID :** \`${rec.id}\`\n• **Raison :** ${rec.reason}\n• **Retour prévu :** <t:${Math.floor(rec.endsAt / 1000)}:F> (<t:${Math.floor(rec.endsAt / 1000)}:R>)`
            ),
          ],
        });
        return;
      }

      case 'absencelist': {
        const target = await resolveTargetMember(guild, args[0]);
        const now = Date.now();
        let changed = false;
        for (const a of cfg.absences) {
          if (a.active && a.endsAt <= now) {
            a.active = false;
            changed = true;
          }
        }
        if (changed) botStorage.saveSoon();
        const items = cfg.absences
          .filter((a) => (!target ? true : a.userId === target.id))
          .slice(0, 12);
        const lines = items.map((a) => {
          const state = a.active ? '🟢 En cours' : '⚪ Terminée';
          return `\`#${a.id}\` · ${state} · <@${a.userId}> — ${a.reason} (retour <t:${Math.floor(a.endsAt / 1000)}:R>)`;
        });
        await sendReply({
          embeds: [
            replyEmbed(
              cfg,
              target ? `📅 Absences de ${target.user.username}` : '📅 Absences du serveur',
              lines.length > 0 ? lines.join('\n') : 'Aucune absence enregistrée.'
            ),
          ],
        });
        return;
      }

      case 'endabsence': {
        const arg = args[0];
        const targetId = resolveTargetId(arg);
        const rec = cfg.absences.find((a) => {
          if (!a.active) return false;
          if (!arg) return a.userId === message.author.id;
          if (a.id.toLowerCase() === arg.toLowerCase()) return true;
          return targetId ? a.userId === targetId : false;
        });
        if (!rec) {
          await sendReply({
            embeds: [
              replyEmbed(cfg, '❌ Aucune absence active', 'Aucune absence correspondante trouvée.', 0xdc2626),
            ],
          });
          return;
        }
        rec.active = false;
        rec.endsAt = Date.now();
        botStorage.saveSoon();
        await sendReply({
          embeds: [
            replyEmbed(
              cfg,
              '✅ Absence terminée',
              `L’absence \`#${rec.id}\` de <@${rec.userId}> a été clôturée.`
            ),
          ],
        });
        return;
      }

      // ==================== HELP & CONFIG ====================
      case 'help': {
        const query = args[0]?.toLowerCase();
        if (query) {
          const single = COMMAND_BY_NAME.get(query);
          if (single) {
            const cmdPrefix = getCategoryPrefix(single.category, prefix);
            const catMeta = CATEGORY_META[single.category];
            await sendReply({
              embeds: [
                replyEmbed(
                  cfg,
                  `📘 Aide — ${cmdPrefix}${single.name}`,
                  [
                    `**Description :** ${single.description}`,
                    `**Utilisation :** \`${formatCommandUsage(single, prefix)}\``,
                    `**Catégorie :** ${catMeta.emoji} ${catMeta.label} (\`${cmdPrefix}\`)`,
                    single.aliases?.length
                      ? `**Alias :** ${single.aliases.map((a) => `\`${cmdPrefix}${a}\``).join(', ')}`
                      : '',
                  ]
                    .filter(Boolean)
                    .join('\n')
                ),
              ],
            });
            return;
          }
          const panel = buildHelpPanel({
            guild,
            cfg,
            category: 'home',
            page: 0,
            searchFilter: query,
            userLevel,
          });
          await sendReply(panel);
          return;
        }
        const panel = buildHelpPanel({
          guild,
          cfg,
          category: 'home',
          page: 0,
          userLevel,
        });
        await sendReply(panel);
        return;
      }

      case 'infosupport': {
        await sendReply({
          embeds: [buildInfoSupportEmbed(guild, cfg)],
        });
        return;
      }

      case 'config': {
        const argSec = args[0]?.toLowerCase();
        const initialSection: ConfigSection =
          argSec === 'tickets' || argSec === 'ticket'
            ? 'tickets'
            : argSec === 'sec' || argSec === 'security' || argSec === 'securite'
              ? 'security'
              : argSec === 'logs' || argSec === 'welcome'
                ? 'logs_welcome'
                : argSec === 'eco'
                  ? 'eco_tickets'
                  : argSec === 'casino' || argSec === 'casinos'
                    ? 'casino_access'
                    : 'general';
        const panel = buildConfigPanel(guild, initialSection);
        await sendReply(panel);
        return;
      }

      case 'ping': {
        const start = Date.now();
        const sent = await sendReply({
          embeds: [replyEmbed(cfg, '🏓 Calcul de latence...', 'Mesure en cours...')],
        });
        const rtt = Date.now() - start;
        await sent.edit({
          embeds: [
            replyEmbed(
              cfg,
              '🏓 Pong !',
              `> **Passerelle Discord :** \`${Math.round(message.client.ws.ping)} ms\`\n> **Temps de réponse :** \`${rtt} ms\`\n> **Service :** \`En ligne 24h/24 · 7j/7\``
            ),
          ],
        });
        return;
      }

      case 'botinfo': {
        const uptimeMs = message.client.uptime || 0;
        const hrs = Math.floor(uptimeMs / 3_600_000);
        const mins = Math.floor((uptimeMs % 3_600_000) / 60_000);
        const totalMembers = message.client.guilds.cache.reduce(
          (acc, g) => acc + g.memberCount,
          0
        );
        await sendReply({
          embeds: [
            replyEmbed(
              cfg,
              `🤖 Informations — ${message.client.user?.username}`,
              [
                `> **Commandes unifiées :** \`${UNIFIED_COMMANDS.length}\``,
                `> **Préfixe serveur :** \`${prefix}\``,
                `> **Serveurs :** \`${message.client.guilds.cache.size}\`  ·  **Membres :** \`${totalMembers}\``,
                `> **Latence :** \`${Math.round(message.client.ws.ping)} ms\``,
                `> **En ligne depuis :** \`${hrs}h ${mins}m\` *(reconnexion auto 24/7 active)*`,
              ].join('\n')
            ),
          ],
        });
        return;
      }

      case 'changelogs': {
        const configPrefix = getCategoryPrefix('configuration', prefix);
        await sendReply({
          embeds: [
            replyEmbed(
              cfg,
              '📝 Notes de mise à jour',
              [
                `• **Panneau \`${prefix}help\` unifié :** Interface Components V2 avec 13 catégories.`,
                `• **Préfixe par catégorie :** Modération, Sanctions & Aide utilisent \`${prefix}\`, chaque autre catégorie a son propre préfixe.`,
                `• **Commande \`${prefix}infosupport\` :** Embed complet détaillant toutes les catégories de tickets.`,
                `• **Panneau \`${configPrefix}config\` complet :** Configuration rapide par menus et boutons.`,
                '• **Giveaways nouvelle génération :** Émoji libre et carte gagnant PNG avec fond au choix.',
                '• **Sécurité 24/7 :** Anti-raid, anti-nuke, anti-move, snapshot et reconnexion automatique.',
              ].join('\n')
            ),
          ],
        });
        return;
      }

      case 'prefix': {
        const nextPrefix = args[0]?.trim();
        const configPrefix = getCategoryPrefix('configuration', prefix);
        if (!nextPrefix || nextPrefix.length > 3) {
          await sendReply({
            embeds: [
              replyEmbed(
                cfg,
                '⚙️ Préfixe principal actuel',
                `Le préfixe principal (Modération, Sanctions & Aide) est \`${prefix}\`. Utilisation : \`${configPrefix}prefix <nouveau>\` (3 car. max).`
              ),
            ],
          });
          return;
        }
        cfg.prefix = nextPrefix;
        botStorage.saveSoon();
        await sendReply({
          embeds: [
            replyEmbed(
              cfg,
              '✅ Préfixe mis à jour',
              `Le préfixe principal (Modération, Sanctions & Aide) est désormais \`${nextPrefix}\`.`
            ),
          ],
        });
        return;
      }

      case 'language': {
        const lang = args[0]?.toLowerCase();
        if (lang === 'fr' || lang === 'en') {
          cfg.language = lang;
          botStorage.saveSoon();
          await sendReply({
            embeds: [
              replyEmbed(
                cfg,
                '🌐 Langue mise à jour',
                `Langue définie sur : **${lang === 'fr' ? 'Français' : 'English'}**.`
              ),
            ],
          });
          return;
        }
        await sendReply({
          embeds: [
            replyEmbed(
              cfg,
              '🌐 Langue du bot',
              `Langue actuelle : **${cfg.language === 'fr' ? 'Français' : 'English'}**. Utilisation : \`${prefix}language fr|en\`.`
            ),
          ],
        });
        return;
      }

      case 'theme': {
        const raw = args[0]?.toLowerCase();
        if (!raw) {
          await sendReply({
            embeds: [
              replyEmbed(
                cfg,
                '🎨 Couleur actuelle',
                `Couleur des embeds : \`${cfg.themeColor}\`. Exemple : \`${prefix}theme rose\` ou \`${prefix}theme #5865F2\`.`
              ),
            ],
          });
          return;
        }
        const mapped = COLOR_NAME_MAP[raw] || (raw.startsWith('#') ? raw : `#${raw}`);
        if (!/^#[0-9a-fA-F]{6}$/.test(mapped)) {
          await sendReply({
            embeds: [
              replyEmbed(
                cfg,
                '❌ Couleur invalide',
                'Indiquez un nom (`bleu`, `rouge`, `vert`, `rose`, `violet`, `sakura`) ou un code hex (`#e6a4c4`).',
                0xdc2626
              ),
            ],
          });
          return;
        }
        cfg.themeColor = mapped.toUpperCase();
        botStorage.saveSoon();
        await sendReply({
          embeds: [
            replyEmbed(
              cfg,
              '🎨 Thème mis à jour',
              `La couleur des embeds est maintenant \`${cfg.themeColor}\`.`
            ),
          ],
        });
        return;
      }

      case 'fond': {
        const choice = args[0]?.toLowerCase() as WinnerCardTheme | undefined;
        if (choice && choice in CARD_THEMES) {
          cfg.cardTheme = choice;
          botStorage.saveSoon();
          await sendReply({
            embeds: [
              replyEmbed(
                cfg,
                '🖼️ Fond de cartes mis à jour',
                `Les cartes PNG (rang, solde, classement, gagnants) utiliseront le thème **${CARD_THEMES[choice].label}**.`
              ),
            ],
          });
          return;
        }
        const list = (Object.keys(CARD_THEMES) as WinnerCardTheme[])
          .map((k) => `\`${k}\` — ${CARD_THEMES[k].label}`)
          .join('\n');
        await sendReply({
          embeds: [
            replyEmbed(
              cfg,
              '🖼️ Choisir un fond de carte',
              `Thème actuel : **${CARD_THEMES[cfg.cardTheme].label}**\n\n${list}\n\nUtilisation : \`${prefix}fond <nom>\``
            ),
          ],
        });
        return;
      }

      case 'public': {
        const mode = args[0]?.toLowerCase();
        if (mode !== 'on' && mode !== 'off') {
          await sendReply({
            embeds: [
              replyEmbed(
                cfg,
                '⚙️ Commandes publiques',
                `Statut actuel : **${cfg.publicEnabled ? 'Activées (on)' : 'Désactivées (off)'}**. Utilisation : \`${prefix}public on|off\`.`
              ),
            ],
          });
          return;
        }
        cfg.publicEnabled = mode === 'on';
        botStorage.saveSoon();
        await sendReply({
          embeds: [
            replyEmbed(
              cfg,
              '✅ Réglage enregistré',
              `Commandes publiques (niveau 0) : **${cfg.publicEnabled ? 'Activées' : 'Désactivées'}**.`
            ),
          ],
        });
        return;
      }

      case 'helpalias': {
        const mode = args[0]?.toLowerCase();
        cfg.helpAliasEnabled = mode ? mode === 'on' : !cfg.helpAliasEnabled;
        botStorage.saveSoon();
        await sendReply({
          embeds: [
            replyEmbed(
              cfg,
              `📘 Alias dans ${prefix}help`,
              `Affichage des alias : **${cfg.helpAliasEnabled ? 'Activé' : 'Désactivé'}**.`
            ),
          ],
        });
        return;
      }

      case 'helptype': {
        const t = args[0]?.toLowerCase();
        if (t === 'button' || t === 'select' || t === 'hybrid') {
          cfg.helpType = t;
          botStorage.saveSoon();
        }
        await sendReply({
          embeds: [
            replyEmbed(
              cfg,
              `📘 Mode de navigation ${prefix}help`,
              `Mode actif : \`${cfg.helpType}\` (\`button\` | \`select\` | \`hybrid\`).`
            ),
          ],
        });
        return;
      }

      // ==================== GIVEAWAY BUILDER ====================
      case 'giveaway': {
        const draft: GiveawayConfig = {
          prize: args.join(' ') || 'Nitro Boost',
          description: 'Cliquez sur le bouton ci-dessous pour tenter votre chance !',
          durationMs: 60 * 60 * 1000,
          winnersCount: 1,
          channelId: message.channelId,
          emoji: '🎉',
          cardTheme: cfg.cardTheme,
          hostId: message.author.id,
        };
        giveawayDrafts.set(message.author.id, draft);
        const panel = buildGiveawayDraftPanel(guild, draft);
        await sendReply(panel);
        return;
      }

      case 'gstart': {
        const durArg = args[0];
        const winnersArg = args[1];
        const prizeText = args.slice(2).join(' ').trim();
        const durMs = durArg ? parseDurationMs(durArg) : null;
        const winnersCount = Number.parseInt(winnersArg || '', 10);

        if (!durMs || !Number.isFinite(winnersCount) || winnersCount < 1 || !prizeText) {
          await sendReply({
            embeds: [
              replyEmbed(
                cfg,
                '🎉 Lancer un giveaway rapide',
                `Utilisation : \`${matchedPrefix}gstart <durée> <gagnants> <lot>\`\nExemple : \`${matchedPrefix}gw start 2h 1 Nitro Boost\``
              ),
            ],
          });
          return;
        }

        const gwId = crypto.randomUUID().slice(0, 8);
        const endsAt = Date.now() + durMs;
        const safeWinners = Math.min(20, winnersCount);
        const embed = buildGiveawayLiveEmbed({
          id: gwId,
          prize: prizeText,
          description: 'Cliquez sur le bouton ci-dessous pour tenter votre chance !',
          endsAt,
          winnersCount: safeWinners,
          participantsCount: 0,
          hostId: message.author.id,
          emoji: '🎉',
          theme: cfg.cardTheme,
          ended: false,
        });

        const joinBtn = new ButtonBuilder()
          .setCustomId(`gw:join:${gwId}`)
          .setLabel('Participer — 0')
          .setEmoji('🎉')
          .setStyle(ButtonStyle.Primary);

        const posted = await sendChannel({
          embeds: [embed],
          components: [new ActionRowBuilder<ButtonBuilder>().addComponents(joinBtn)],
        });
        if (!posted) return;

        cfg.giveaways.push({
          id: gwId,
          guildId: guild.id,
          channelId: message.channelId,
          messageId: posted.id,
          hostId: message.author.id,
          prize: prizeText,
          description: 'Cliquez sur le bouton ci-dessous pour tenter votre chance !',
          winnersCount: safeWinners,
          emoji: '🎉',
          cardTheme: cfg.cardTheme,
          endsAt,
          participants: [],
          ended: false,
        });
        botStorage.saveSoon();
        await message.delete().catch(() => {});
        return;
      }

      case 'gend': {
        const gw = findTargetGiveaway(
          cfg,
          message.channelId,
          args[0],
          message.reference?.messageId,
          'active'
        );
        if (!gw) {
          await sendReply({
            embeds: [
              replyEmbed(
                cfg,
                '❌ Giveaway introuvable',
                `Aucun giveaway actif trouvé. Indiquez l’ID : \`${matchedPrefix}gw end <ID|messageID>\` (voir \`${matchedPrefix}gw list\`).`,
                0xdc2626
              ),
            ],
          });
          return;
        }
        if (gw.ended) {
          await sendReply({
            embeds: [
              replyEmbed(
                cfg,
                'ℹ️ Giveaway déjà terminé',
                `Le giveaway \`${gw.id}\` (**${gw.prize}**) est déjà terminé. Utilisez \`${matchedPrefix}gw reroll ${gw.id}\` pour relancer un tirage.`
              ),
            ],
          });
          return;
        }
        await finalizeGiveaway(message.client, guild.id, gw.id);
        await sendReply({
          embeds: [
            replyEmbed(
              cfg,
              '🏁 Giveaway terminé manuellement',
              `Le giveaway \`${gw.id}\` (**${gw.prize}**) a été clôturé et les gagnants ont été tirés dans <#${gw.channelId}>.`
            ),
          ],
        });
        return;
      }

      case 'greroll': {
        const gw = findTargetGiveaway(
          cfg,
          message.channelId,
          args[0],
          message.reference?.messageId,
          'ended'
        );
        if (!gw) {
          await sendReply({
            embeds: [
              replyEmbed(
                cfg,
                '❌ Giveaway introuvable',
                `Aucun giveaway terminé trouvé. Indiquez l’ID : \`${matchedPrefix}gw reroll <ID|messageID> [nb]\` (voir \`${matchedPrefix}gw list\`).`,
                0xdc2626
              ),
            ],
          });
          return;
        }
        if (!gw.ended) {
          await sendReply({
            embeds: [
              replyEmbed(
                cfg,
                '⚠️ Giveaway encore actif',
                `Terminez d’abord le giveaway \`${gw.id}\` avec \`${matchedPrefix}gw end ${gw.id}\` avant de faire un reroll.`
              ),
            ],
          });
          return;
        }
        if (gw.participants.length === 0) {
          await sendReply({
            embeds: [
              replyEmbed(
                cfg,
                '❌ Aucun participant',
                `Personne n’a participé au giveaway \`${gw.id}\` (**${gw.prize}**).`,
                0xdc2626
              ),
            ],
          });
          return;
        }

        const requestedRaw = args[0] && /^\d{1,2}$/.test(args[0]) ? args[0] : args[1];
        const rerollCount = Math.max(
          1,
          Math.min(10, Number.parseInt(requestedRaw || '', 10) || 1)
        );
        const prevWinners = new Set(gw.winnerIds || []);
        let pool = gw.participants.filter((id) => !prevWinners.has(id));
        if (pool.length === 0) {
          pool = [...gw.participants];
        }
        const newWinners: string[] = [];
        while (newWinners.length < rerollCount && pool.length > 0) {
          const idx = Math.floor(Math.random() * pool.length);
          const [picked] = pool.splice(idx, 1);
          if (picked) newWinners.push(picked);
        }
        gw.winnerIds = Array.from(new Set([...(gw.winnerIds || []), ...newWinners]));
        botStorage.saveSoon();

        const attachments: AttachmentBuilder[] = [];
        for (const winnerId of newWinners.slice(0, 4)) {
          const user = await message.client.users.fetch(winnerId).catch(() => null);
          if (user) {
            const png = await renderWinnerCard({
              theme: gw.cardTheme,
              displayName: user.globalName || user.username,
              username: user.username,
              prize: gw.prize,
              serverName: guild.name,
              avatarUrl: user.displayAvatarURL({size: 256}),
              emojiLabel: 'REROLL GIVEAWAY',
            });
            attachments.push(new AttachmentBuilder(png, {name: `reroll-${user.id}.png`}));
          }
        }

        await sendChannel({
          content: `🔁 **Reroll** du giveaway **${gw.prize}** (\`${gw.id}\`) ! Nouveau(x) gagnant(s) : ${newWinners.map((id) => `<@${id}>`).join(', ')} 🎉`,
          files: attachments,
        });
        return;
      }

      case 'glist': {
        const active = cfg.giveaways.filter((g) => !g.ended);
        const recentEnded = cfg.giveaways.filter((g) => g.ended).slice(-5).reverse();

        const activeLines = active.map((g) => {
          const status = g.paused
            ? '⏸️ En pause'
            : `⏱️ Fin <t:${Math.floor(g.endsAt / 1000)}:R>`;
          const link = `https://discord.com/channels/${guild.id}/${g.channelId}/${g.messageId}`;
          return `\`${g.id}\` · ${g.emoji} [**${g.prize}**](${link}) — ${status} · \`${g.participants.length}\` participant(s) · <#${g.channelId}>`;
        });

        const endedLines = recentEnded.map((g) => {
          const winnersText =
            g.winnerIds && g.winnerIds.length > 0
              ? g.winnerIds.map((id) => `<@${id}>`).join(', ')
              : 'Aucun';
          return `\`${g.id}\` · **${g.prize}** — Gagnant(s) : ${winnersText}`;
        });

        const embed = replyEmbed(
          cfg,
          `🎉 Giveaways — ${guild.name}`,
          [
            `**En cours / En pause (${active.length}) :**`,
            activeLines.length > 0 ? activeLines.join('\n') : '*Aucun giveaway actif.*',
            '',
            `**Récemment terminés (${recentEnded.length}) :**`,
            endedLines.length > 0 ? endedLines.join('\n') : '*Aucun giveaway terminé.*',
            '',
            `-# Commandes : \`${matchedPrefix}gw start\` · \`${matchedPrefix}gw end\` · \`${matchedPrefix}gw reroll\` · \`${matchedPrefix}gw pause\` · \`${matchedPrefix}gw resume\` · \`${matchedPrefix}gw delete\``,
          ].join('\n')
        );
        await sendReply({embeds: [embed]});
        return;
      }

      case 'ginfo': {
        const gw = findTargetGiveaway(
          cfg,
          message.channelId,
          args[0],
          message.reference?.messageId,
          'any'
        );
        if (!gw) {
          await sendReply({
            embeds: [
              replyEmbed(
                cfg,
                '❌ Giveaway introuvable',
                `Utilisez \`${matchedPrefix}gw list\` pour voir les IDs disponibles.`,
                0xdc2626
              ),
            ],
          });
          return;
        }
        const link = `https://discord.com/channels/${guild.id}/${gw.channelId}/${gw.messageId}`;
        const status = gw.ended ? '🏁 Terminé' : gw.paused ? '⏸️ En pause' : '🟢 En cours';
        const winnersText =
          gw.winnerIds && gw.winnerIds.length > 0
            ? gw.winnerIds.map((id) => `<@${id}>`).join(', ')
            : gw.ended
              ? 'Aucun participant'
              : 'Pas encore tiré';
        await sendReply({
          embeds: [
            replyEmbed(
              cfg,
              `${gw.emoji} Infos Giveaway — ${gw.prize}`,
              [
                `**ID :** \`${gw.id}\` · [Aller au message](${link})`,
                `**Statut :** ${status}`,
                `**Salon :** <#${gw.channelId}>`,
                `**Organisé par :** <@${gw.hostId}>`,
                `**Gagnants prévus :** \`${gw.winnersCount}\``,
                `**Participants :** \`${gw.participants.length}\``,
                `**Fin :** ${gw.paused ? '*En pause*' : `<t:${Math.floor(gw.endsAt / 1000)}:F> (<t:${Math.floor(gw.endsAt / 1000)}:R>)`}`,
                `**Vainqueur(s) :** ${winnersText}`,
              ].join('\n')
            ),
          ],
        });
        return;
      }

      case 'gpause': {
        const gw = findTargetGiveaway(
          cfg,
          message.channelId,
          args[0],
          message.reference?.messageId,
          'active'
        );
        if (!gw || gw.ended) {
          await sendReply({
            embeds: [
              replyEmbed(
                cfg,
                '❌ Giveaway actif introuvable',
                `Indiquez l’ID d’un giveaway en cours : \`${matchedPrefix}gw pause <ID>\`.`,
                0xdc2626
              ),
            ],
          });
          return;
        }
        if (gw.paused) {
          await sendReply({
            embeds: [
              replyEmbed(
                cfg,
                'ℹ️ Déjà en pause',
                `Le giveaway \`${gw.id}\` est déjà en pause. Utilisez \`${matchedPrefix}gw resume ${gw.id}\` pour le reprendre.`
              ),
            ],
          });
          return;
        }
        gw.paused = true;
        gw.pausedRemainingMs = Math.max(10_000, gw.endsAt - Date.now());
        botStorage.saveSoon();

        const ch = await guild.channels.fetch(gw.channelId).catch(() => null);
        if (ch && ch.isTextBased() && !ch.isDMBased()) {
          const msg = await ch.messages.fetch(gw.messageId).catch(() => null);
          if (msg) {
            const updatedEmbed = buildGiveawayLiveEmbed({
              id: gw.id,
              prize: gw.prize,
              description: gw.description,
              endsAt: gw.endsAt,
              winnersCount: gw.winnersCount,
              participantsCount: gw.participants.length,
              hostId: gw.hostId,
              emoji: gw.emoji,
              theme: gw.cardTheme,
              ended: false,
              paused: true,
            });
            const pausedBtn = new ButtonBuilder()
              .setCustomId(`gw:join:${gw.id}`)
              .setLabel(`En pause (${gw.participants.length})`)
              .setEmoji('⏸️')
              .setStyle(ButtonStyle.Secondary)
              .setDisabled(true);
            await msg
              .edit({
                embeds: [updatedEmbed],
                components: [new ActionRowBuilder<ButtonBuilder>().addComponents(pausedBtn)],
              })
              .catch(() => {});
          }
        }
        await sendReply({
          embeds: [
            replyEmbed(
              cfg,
              '⏸️ Giveaway mis en pause',
              `Le giveaway \`${gw.id}\` (**${gw.prize}**) est en pause. Utilisez \`${matchedPrefix}gw resume ${gw.id}\` pour le reprendre.`
            ),
          ],
        });
        return;
      }

      case 'gresume': {
        const gw = findTargetGiveaway(
          cfg,
          message.channelId,
          args[0],
          message.reference?.messageId,
          'paused'
        );
        if (!gw || gw.ended || !gw.paused) {
          await sendReply({
            embeds: [
              replyEmbed(
                cfg,
                '❌ Giveaway en pause introuvable',
                `Indiquez l’ID d’un giveaway en pause : \`${matchedPrefix}gw resume <ID>\`.`,
                0xdc2626
              ),
            ],
          });
          return;
        }
        const remaining = gw.pausedRemainingMs ?? 60_000;
        gw.paused = false;
        gw.pausedRemainingMs = undefined;
        gw.endsAt = Date.now() + remaining;
        botStorage.saveSoon();

        const ch = await guild.channels.fetch(gw.channelId).catch(() => null);
        if (ch && ch.isTextBased() && !ch.isDMBased()) {
          const msg = await ch.messages.fetch(gw.messageId).catch(() => null);
          if (msg) {
            const updatedEmbed = buildGiveawayLiveEmbed({
              id: gw.id,
              prize: gw.prize,
              description: gw.description,
              endsAt: gw.endsAt,
              winnersCount: gw.winnersCount,
              participantsCount: gw.participants.length,
              hostId: gw.hostId,
              emoji: gw.emoji,
              theme: gw.cardTheme,
              ended: false,
              paused: false,
            });
            const joinBtn = new ButtonBuilder()
              .setCustomId(`gw:join:${gw.id}`)
              .setLabel(`Participer — ${gw.participants.length}`)
              .setStyle(ButtonStyle.Primary);
            try {
              joinBtn.setEmoji(gw.emoji);
            } catch {
              joinBtn.setEmoji('🎉');
            }
            await msg
              .edit({
                embeds: [updatedEmbed],
                components: [new ActionRowBuilder<ButtonBuilder>().addComponents(joinBtn)],
              })
              .catch(() => {});
          }
        }
        await sendReply({
          embeds: [
            replyEmbed(
              cfg,
              '▶️ Giveaway repris',
              `Le giveaway \`${gw.id}\` (**${gw.prize}**) est relancé ! Fin : <t:${Math.floor(gw.endsAt / 1000)}:R>.`
            ),
          ],
        });
        return;
      }

      case 'gdelete': {
        const gw = findTargetGiveaway(
          cfg,
          message.channelId,
          args[0],
          message.reference?.messageId,
          'any'
        );
        if (!gw) {
          await sendReply({
            embeds: [
              replyEmbed(
                cfg,
                '❌ Giveaway introuvable',
                `Utilisez \`${matchedPrefix}gw list\` pour voir les IDs disponibles.`,
                0xdc2626
              ),
            ],
          });
          return;
        }
        const ch = await guild.channels.fetch(gw.channelId).catch(() => null);
        if (ch && ch.isTextBased() && !ch.isDMBased()) {
          const msg = await ch.messages.fetch(gw.messageId).catch(() => null);
          if (msg) await msg.delete().catch(() => {});
        }
        cfg.giveaways = cfg.giveaways.filter((g) => g.id !== gw.id);
        botStorage.saveSoon();
        await sendReply({
          embeds: [
            replyEmbed(
              cfg,
              '🗑️ Giveaway supprimé',
              `Le giveaway \`${gw.id}\` (**${gw.prize}**) a été annulé et supprimé.`
            ),
          ],
        });
        return;
      }

      // ==================== EMBED BUILDER ====================
      case 'embed': {
        const draft = {
          title: 'Titre de votre embed',
          description: 'Modifiez ce texte grâce aux boutons ci-dessous.',
          color: cfg.themeColor,
          footer: guild.name,
          channelId: message.channelId,
        };
        embedDrafts.set(message.author.id, draft);
        const preview = new EmbedBuilder()
          .setColor(resolveEmbedColor(draft.color))
          .setTitle(draft.title)
          .setDescription(draft.description)
          .setFooter({text: draft.footer});
        const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
          new ButtonBuilder()
            .setCustomId('embed:edit_modal')
            .setLabel('Modifier le contenu')
            .setEmoji('✏️')
            .setStyle(ButtonStyle.Primary),
          new ButtonBuilder()
            .setCustomId('embed:publish')
            .setLabel('Publier ici')
            .setEmoji('🚀')
            .setStyle(ButtonStyle.Success)
        );
        await sendReply({embeds: [preview], components: [row]});
        return;
      }

      // ==================== MODERATION ====================
      case 'ban': {
        const targetRaw = args[0];
        const reason = args.slice(1).join(' ') || 'Aucune raison précisée';
        const id = resolveTargetId(targetRaw);
        if (!id) {
          await sendReply({
            embeds: [replyEmbed(cfg, '❌ Usage invalide', `Utilisation : \`${prefix}ban <@membre|ID> [raison]\``, 0xdc2626)],
          });
          return;
        }
        const targetMember = await guild.members.fetch(id).catch(() => null);
        if (targetMember && !targetMember.bannable) {
          await sendReply({
            embeds: [replyEmbed(cfg, '❌ Action impossible', 'Je n’ai pas la permission de bannir ce membre.', 0xdc2626)],
          });
          return;
        }
        if (targetMember) {
          await targetMember
            .send(`🔨 Vous avez été banni de **${guild.name}**.\n**Raison :** ${reason}`)
            .catch(() => {});
        }
        await guild.members.ban(id, {
          reason: `${reason} (par ${message.author.tag})`,
          deleteMessageSeconds: cfg.banClearSeconds,
        });
        cfg.sanctions.push({
          id: crypto.randomUUID().slice(0, 6),
          userId: id,
          moderatorId: message.author.id,
          type: 'ban',
          reason,
          createdAt: Date.now(),
        });
        botStorage.saveSoon();
        await sendGuildLog(guild, '🔨 Bannissement', `<@${id}> banni par <@${message.author.id}>.\n**Raison :** ${reason}`, true);
        await sendReply({
          embeds: [replyEmbed(cfg, '🔨 Membre banni', `<@${id}> (\`${id}\`) a été banni.\n**Raison :** ${reason}`)],
        });
        return;
      }

      case 'tempban': {
        const id = resolveTargetId(args[0]);
        const dur = args[1] ? parseDurationMs(args[1]) : null;
        const reason = args.slice(2).join(' ') || 'Bannissement temporaire';
        if (!id || !dur) {
          await sendReply({
            embeds: [replyEmbed(cfg, '❌ Usage invalide', `Utilisation : \`${prefix}tempban <@membre|ID> <durée> [raison]\``, 0xdc2626)],
          });
          return;
        }
        await guild.members.ban(id, {
          reason: `[Tempban ${args[1]}] ${reason}`,
          deleteMessageSeconds: cfg.banClearSeconds,
        });
        cfg.sanctions.push({
          id: crypto.randomUUID().slice(0, 6),
          userId: id,
          moderatorId: message.author.id,
          type: 'tempban',
          reason,
          createdAt: Date.now(),
          expiresAt: Date.now() + dur,
          active: true,
        });
        botStorage.saveSoon();
        await sendReply({
          embeds: [replyEmbed(cfg, '⏳ Bannissement temporaire', `<@${id}> banni pour **${args[1]}**.\n**Raison :** ${reason}`)],
        });
        return;
      }

      case 'softban': {
        const target = await resolveTargetMember(guild, args[0]);
        const reason = args.slice(1).join(' ') || 'Softban (purge 7 jours)';
        if (!target || !target.bannable) {
          await sendReply({
            embeds: [replyEmbed(cfg, '❌ Membre introuvable ou non bannissable', `Utilisation : \`${prefix}softban <@membre> [raison]\``, 0xdc2626)],
          });
          return;
        }
        await guild.members.ban(target.id, {reason, deleteMessageSeconds: 7 * 86400});
        await guild.members.unban(target.id, 'Fin du softban');
        cfg.sanctions.push({
          id: crypto.randomUUID().slice(0, 6),
          userId: target.id,
          moderatorId: message.author.id,
          type: 'softban',
          reason,
          createdAt: Date.now(),
        });
        botStorage.saveSoon();
        await sendReply({
          embeds: [replyEmbed(cfg, '🧹 Softban effectué', `${target.user.tag} a été softban (messages 7j purgés).`)],
        });
        return;
      }

      case 'unban': {
        const id = resolveTargetId(args[0]);
        if (!id) {
          await sendReply({embeds: [replyEmbed(cfg, '❌ ID invalide', `Utilisation : \`${prefix}unban <ID>\``, 0xdc2626)]});
          return;
        }
        const reason = args.slice(1).join(' ') || 'Débannissement';
        await guild.members.unban(id, `Débanni par ${message.author.tag} — ${reason}`);
        for (const s of cfg.sanctions) {
          if (s.userId === id && (s.type === 'ban' || s.type === 'tempban')) s.active = false;
        }
        cfg.sanctions.push({
          id: crypto.randomUUID().slice(0, 6),
          userId: id,
          moderatorId: message.author.id,
          type: 'unban',
          reason,
          createdAt: Date.now(),
          active: false,
        });
        botStorage.saveSoon();
        await sendReply({embeds: [replyEmbed(cfg, '✅ Membre débanni', `L’utilisateur \`${id}\` a été débanni.`)]});
        return;
      }

      case 'banclear': {
        const raw = args[0];
        if (raw === '0') {
          cfg.banClearSeconds = 0;
        } else {
          const dur = raw ? parseDurationMs(raw) : null;
          if (dur === null) {
            await sendReply({
              embeds: [replyEmbed(cfg, '⚙️ Suppression messages au ban', `Actuel : **${Math.round(cfg.banClearSeconds / 3600)}h**. Exemple : \`${prefix}banclear 1j\` ou \`0\`.`)],
            });
            return;
          }
          cfg.banClearSeconds = Math.min(7 * 86400, Math.floor(dur / 1000));
        }
        botStorage.saveSoon();
        await sendReply({
          embeds: [replyEmbed(cfg, '✅ BanClear mis à jour', `Messages supprimés lors d’un ban : **${Math.round(cfg.banClearSeconds / 3600)}h**.`)],
        });
        return;
      }

      case 'baninfo': {
        const id = resolveTargetId(args[0]);
        if (!id) {
          await sendReply({embeds: [replyEmbed(cfg, '❌ ID manquant', `Utilisation : \`${prefix}baninfo <ID>\``, 0xdc2626)]});
          return;
        }
        const ban = await guild.bans.fetch(id).catch(() => null);
        if (!ban) {
          await sendReply({embeds: [replyEmbed(cfg, 'ℹ️ Non banni', `Aucun bannissement actif trouvé pour \`${id}\`.`)]});
          return;
        }
        await sendReply({
          embeds: [
            replyEmbed(
              cfg,
              `🔨 Détails du bannissement`,
              `**Utilisateur :** ${ban.user.tag} (\`${ban.user.id}\`)\n**Raison :** ${ban.reason || 'Aucune raison'}`
            ),
          ],
        });
        return;
      }

      case 'banlist': {
        const bans = await guild.bans.fetch();
        const lines = Array.from(bans.values())
          .slice(0, 20)
          .map((b) => `• **${b.user.tag}** (\`${b.user.id}\`) — ${b.reason || 'Sans raison'}`);
        await sendReply({
          embeds: [
            replyEmbed(
              cfg,
              `🔨 Liste des bannis (${bans.size})`,
              lines.length > 0 ? lines.join('\n') : 'Aucun bannissement actif.'
            ),
          ],
        });
        return;
      }

      case 'banuser': {
        const id = resolveTargetId(args[0]);
        if (!id) {
          await sendReply({embeds: [replyEmbed(cfg, '❌ Usage', `\`${prefix}banuser <@membre|ID>\``)]});
          return;
        }
        const history = cfg.sanctions.filter(
          (s) => s.userId === id && (s.type === 'ban' || s.type === 'tempban' || s.type === 'softban')
        );
        await sendReply({
          embeds: [
            replyEmbed(
              cfg,
              `📂 Historique de bannissements (${history.length})`,
              history.length > 0
                ? history
                    .slice(-10)
                    .map((s) => `• \`#${s.id}\` **${s.type}** — ${s.reason} (<t:${Math.floor(s.createdAt / 1000)}:R>)`)
                    .join('\n')
                : 'Aucun bannissement enregistré dans le casier.'
            ),
          ],
        });
        return;
      }

      case 'kick': {
        const target = await resolveTargetMember(guild, args[0]);
        const reason = args.slice(1).join(' ') || 'Aucune raison';
        if (!target || !target.kickable) {
          await sendReply({embeds: [replyEmbed(cfg, '❌ Impossible d’expulser', 'Membre introuvable ou rôle supérieur.', 0xdc2626)]});
          return;
        }
        await target.send(`👢 Vous avez été expulsé de **${guild.name}**.\n**Raison :** ${reason}`).catch(() => {});
        await target.kick(`${reason} (par ${message.author.tag})`);
        cfg.sanctions.push({
          id: crypto.randomUUID().slice(0, 6),
          userId: target.id,
          moderatorId: message.author.id,
          type: 'kick',
          reason,
          createdAt: Date.now(),
        });
        botStorage.saveSoon();
        await sendReply({embeds: [replyEmbed(cfg, '👢 Membre expulsé', `${target.user.tag} a été expulsé.\n**Raison :** ${reason}`)]});
        return;
      }

      case 'warn': {
        const target = await resolveTargetMember(guild, args[0]);
        const reason = args.slice(1).join(' ') || 'Avertissement sans précision';
        if (!target) {
          await sendReply({embeds: [replyEmbed(cfg, '❌ Membre introuvable', `Utilisation : \`${prefix}warn <@membre> [raison]\``, 0xdc2626)]});
          return;
        }
        const warnId = crypto.randomUUID().slice(0, 6);
        cfg.sanctions.push({
          id: warnId,
          userId: target.id,
          moderatorId: message.author.id,
          type: 'warn',
          reason,
          createdAt: Date.now(),
        });
        botStorage.saveSoon();
        await target.send(`⚠️ Vous avez reçu un avertissement sur **${guild.name}**.\n**Raison :** ${reason}`).catch(() => {});
        await sendGuildLog(guild, '⚠️ Avertissement', `<@${target.id}> averti par <@${message.author.id}> : ${reason}`, true);
        await sendReply({embeds: [replyEmbed(cfg, '⚠️ Avertissement enregistré', `<@${target.id}> a reçu le warn \`#${warnId}\`.\n**Raison :** ${reason}`)]});
        return;
      }

      case 'unwarn': {
        const id = resolveTargetId(args[0]);
        const mode = args[1]?.toLowerCase();
        if (!id) {
          await sendReply({embeds: [replyEmbed(cfg, '❌ Usage', `\`${prefix}unwarn <@membre> [#id|nombre|all]\``, 0xdc2626)]});
          return;
        }
        let removed = 0;
        if (mode === 'all') {
          const before = cfg.sanctions.length;
          cfg.sanctions = cfg.sanctions.filter((s) => !(s.userId === id && s.type === 'warn'));
          removed = before - cfg.sanctions.length;
        } else if (mode && mode.startsWith('#')) {
          const wId = mode.slice(1);
          const idx = cfg.sanctions.findIndex((s) => s.userId === id && s.type === 'warn' && s.id === wId);
          if (idx >= 0) {
            cfg.sanctions.splice(idx, 1);
            removed = 1;
          }
        } else {
          const count = Math.max(1, Number.parseInt(mode || '1', 10) || 1);
          for (let i = cfg.sanctions.length - 1; i >= 0 && removed < count; i--) {
            if (cfg.sanctions[i].userId === id && cfg.sanctions[i].type === 'warn') {
              cfg.sanctions.splice(i, 1);
              removed += 1;
            }
          }
        }
        botStorage.saveSoon();
        await sendReply({embeds: [replyEmbed(cfg, '✅ Avertissements retirés', `**${removed}** avertissement(s) retiré(s) à <@${id}>.`)]});
        return;
      }

      case 'sanctions': {
        const id = resolveTargetId(args[0]) || message.author.id;
        const activeItems = await collectActiveSanctions(guild, cfg, id);
        const panel = buildSanctionsPanel({
          cfg,
          targetUserId: id,
          filter: 'all',
          page: 0,
          activeItems,
        });
        await sendReply(panel);
        return;
      }

      case 'note': {
        const id = resolveTargetId(args[0]);
        if (!id) {
          await sendReply({embeds: [replyEmbed(cfg, '❌ Usage', `\`${prefix}note <@membre> [texte]\``)]});
          return;
        }
        const text = args.slice(1).join(' ').trim();
        cfg.notes[id] = cfg.notes[id] || [];
        if (text) {
          cfg.notes[id].push({
            id: crypto.randomUUID().slice(0, 6),
            authorId: message.author.id,
            text,
            createdAt: Date.now(),
          });
          botStorage.saveSoon();
          await sendReply({embeds: [replyEmbed(cfg, '📝 Note ajoutée', `Note enregistrée pour <@${id}> : ${text}`)]});
          return;
        }
        const notes = cfg.notes[id];
        await sendReply({
          embeds: [
            replyEmbed(
              cfg,
              `📝 Notes sur le membre (${notes.length})`,
              notes.length > 0
                ? notes.map((n) => `• \`#${n.id}\` ${n.text} *(<@${n.authorId}>)*`).join('\n')
                : 'Aucune note pour ce membre.'
            ),
          ],
        });
        return;
      }

      case 'mute':
      case 'tempmute': {
        const target = await resolveTargetMember(guild, args[0]);
        if (!target) {
          await sendReply({embeds: [replyEmbed(cfg, '❌ Membre introuvable', `Utilisation : \`${prefix}${def.name} <@membre> ${def.name === 'tempmute' ? '<durée> ' : ''}[raison]\``, 0xdc2626)]});
          return;
        }
        const dur = def.name === 'tempmute' ? parseDurationMs(args[1] || '10m') : null;
        const reason =
          (def.name === 'tempmute' ? args.slice(2) : args.slice(1)).join(' ') || 'Aucune raison';

        if (cfg.useTimeoutForMute) {
          const timeoutMs = dur ? Math.min(dur, 28 * 86400 * 1000) : 28 * 86400 * 1000;
          await target.timeout(timeoutMs, reason);
        } else if (cfg.mutedRoleId) {
          await target.roles.add(cfg.mutedRoleId, reason);
        } else {
          await target.timeout(dur || 28 * 86400 * 1000, reason);
        }
        cfg.sanctions.push({
          id: crypto.randomUUID().slice(0, 6),
          userId: target.id,
          moderatorId: message.author.id,
          type: 'mute',
          reason,
          createdAt: Date.now(),
          expiresAt: dur ? Date.now() + dur : undefined,
          active: true,
        });
        botStorage.saveSoon();
        await sendReply({
          embeds: [
            replyEmbed(
              cfg,
              '🔇 Membre réduit au silence',
              `<@${target.id}> est muet${dur ? ` pour **${args[1] || '10m'}**` : ' (permanent)'}.\n**Raison :** ${reason}`
            ),
          ],
        });
        return;
      }

      case 'unmute': {
        const target = await resolveTargetMember(guild, args[0]);
        if (!target) {
          await sendReply({embeds: [replyEmbed(cfg, '❌ Membre introuvable', `Utilisation : \`${prefix}unmute <@membre>\``, 0xdc2626)]});
          return;
        }
        if (target.isCommunicationDisabled()) {
          await target.timeout(null, `Unmute par ${message.author.tag}`);
        }
        if (cfg.mutedRoleId && target.roles.cache.has(cfg.mutedRoleId)) {
          await target.roles.remove(cfg.mutedRoleId, `Unmute par ${message.author.tag}`);
        }
        for (const s of cfg.sanctions) {
          if (s.userId === target.id && s.type === 'mute') s.active = false;
        }
        cfg.sanctions.push({
          id: crypto.randomUUID().slice(0, 6),
          userId: target.id,
          moderatorId: message.author.id,
          type: 'unmute',
          reason: args.slice(1).join(' ') || 'Démute',
          createdAt: Date.now(),
          active: false,
        });
        botStorage.saveSoon();
        await sendReply({embeds: [replyEmbed(cfg, '🔊 Mute retiré', `<@${target.id}> peut de nouveau parler.`)]});
        return;
      }

      case 'unmuteall': {
        let count = 0;
        const members = await guild.members.fetch();
        for (const m of members.values()) {
          let changed = false;
          if (m.isCommunicationDisabled()) {
            await m.timeout(null).catch(() => {});
            changed = true;
          }
          if (cfg.mutedRoleId && m.roles.cache.has(cfg.mutedRoleId)) {
            await m.roles.remove(cfg.mutedRoleId).catch(() => {});
            changed = true;
          }
          if (changed) count += 1;
        }
        await sendReply({embeds: [replyEmbed(cfg, '🔊 Tous les mutes levés', `**${count}** membre(s) ont été démutes.`)]});
        return;
      }

      case 'mutelist': {
        const muted = guild.members.cache.filter(
          (m) =>
            m.isCommunicationDisabled() ||
            (cfg.mutedRoleId ? m.roles.cache.has(cfg.mutedRoleId) : false)
        );
        await sendReply({
          embeds: [
            replyEmbed(
              cfg,
              `🔇 Membres muets (${muted.size})`,
              muted.size > 0
                ? muted.map((m) => `• <@${m.id}> (\`${m.user.tag}\`)`).slice(0, 25).join('\n')
                : 'Aucun membre n’est actuellement muet.'
            ),
          ],
        });
        return;
      }

      case 'muteinfo': {
        const target = await resolveTargetMember(guild, args[0]);
        if (!target) {
          await sendReply({embeds: [replyEmbed(cfg, '❌ Usage', `\`${prefix}muteinfo <@membre>\``)]});
          return;
        }
        const last = [...cfg.sanctions]
          .reverse()
          .find((s) => s.userId === target.id && s.type === 'mute');
        const active =
          target.isCommunicationDisabled() ||
          (cfg.mutedRoleId ? target.roles.cache.has(cfg.mutedRoleId) : false);
        await sendReply({
          embeds: [
            replyEmbed(
              cfg,
              `🔇 Détails mute — ${target.user.tag}`,
              active && last
                ? `**Statut :** Actif\n**Raison :** ${last.reason}\n**Par :** <@${last.moderatorId}>`
                : 'Ce membre n’est pas muet actuellement.'
            ),
          ],
        });
        return;
      }

      case 'cmute':
      case 'tempcmute': {
        const target = await resolveTargetMember(guild, args[0]);
        if (!target || !('permissionOverwrites' in message.channel)) {
          await sendReply({embeds: [replyEmbed(cfg, '❌ Membre introuvable', `\`${prefix}${def.name} <@membre>\``, 0xdc2626)]});
          return;
        }
        await message.channel.permissionOverwrites.edit(target.id, {SendMessages: false});
        await sendReply({embeds: [replyEmbed(cfg, '🔇 Mute salon', `<@${target.id}> ne peut plus écrire dans ce salon.`)]});
        return;
      }

      case 'uncmute': {
        const target = await resolveTargetMember(guild, args[0]);
        if (!target || !('permissionOverwrites' in message.channel)) {
          await sendReply({embeds: [replyEmbed(cfg, '❌ Membre introuvable', `\`${prefix}uncmute <@membre>\``, 0xdc2626)]});
          return;
        }
        await message.channel.permissionOverwrites.delete(target.id).catch(() => {});
        await sendReply({embeds: [replyEmbed(cfg, '🔊 Mute salon retiré', `<@${target.id}> peut de nouveau écrire ici.`)]});
        return;
      }

      case 'muterole': {
        let role = await resolveTargetRole(guild, args[0]);
        if (!role) {
          role = await guild.roles.create({name: 'Muet', color: 0x64748b, reason: 'Rôle muet BotDesk'});
        }
        cfg.mutedRoleId = role.id;
        botStorage.saveSoon();
        for (const ch of guild.channels.cache.values()) {
          if ('permissionOverwrites' in ch) {
            await ch.permissionOverwrites
              .edit(role.id, {SendMessages: false, Speak: false, AddReactions: false})
              .catch(() => {});
          }
        }
        await sendReply({embeds: [replyEmbed(cfg, '✅ Rôle muet configuré', `Le rôle <@&${role.id}> est désormais appliqué sur les salons.`)]});
        return;
      }

      case 'timeout': {
        const mode = args[0]?.toLowerCase();
        cfg.useTimeoutForMute = mode ? mode === 'on' : !cfg.useTimeoutForMute;
        botStorage.saveSoon();
        await sendReply({
          embeds: [
            replyEmbed(
              cfg,
              '🔇 Mode de mute',
              `Les mutes utilisent désormais : **${cfg.useTimeoutForMute ? 'Timeout Discord natif' : 'Rôle Muet'}**.`
            ),
          ],
        });
        return;
      }

      case 'clear': {
        const amount = Math.min(100, Math.max(1, Number.parseInt(args[0] || '10', 10) || 10));
        const targetFilter = resolveTargetId(args[1]);
        if (!('bulkDelete' in message.channel)) return;
        await message.delete().catch(() => {});
        const fetched = await message.channel.messages.fetch({limit: 100});
        const toDelete = fetched
          .filter((m) => (targetFilter ? m.author.id === targetFilter : true))
          .first(amount);
        const deleted = await message.channel.bulkDelete(toDelete, true);
        const info = await sendChannel({
          embeds: [replyEmbed(cfg, '🧹 Salon nettoyé', `**${deleted.size}** message(s) supprimé(s).`)],
        });
        setTimeout(() => void info.delete().catch(() => {}), 4000);
        return;
      }

      case 'snipe': {
        const sniped = getSnipedMessage(message.channelId);
        if (!sniped) {
          await sendReply({embeds: [replyEmbed(cfg, '🕵️ Aucun message', 'Aucun message supprimé récemment dans ce salon.')]});
          return;
        }
        const embed = replyEmbed(cfg, `🕵️ Dernier message supprimé`, sniped.content)
          .setAuthor({name: sniped.authorTag, iconURL: sniped.authorAvatar || undefined})
          .setTimestamp(sniped.deletedAt);
        await sendReply({embeds: [embed]});
        return;
      }

      case 'lock':
      case 'unlock': {
        if (!('permissionOverwrites' in message.channel)) return;
        const lock = def.name === 'lock';
        await message.channel.permissionOverwrites.edit(guild.id, {
          SendMessages: lock ? false : null,
        });
        await sendReply({
          embeds: [
            replyEmbed(
              cfg,
              lock ? '🔒 Salon verrouillé' : '🔓 Salon déverrouillé',
              lock ? 'Les membres ne peuvent plus écrire ici.' : 'Les membres peuvent de nouveau écrire ici.'
            ),
          ],
        });
        return;
      }

      case 'lockall':
      case 'unlockall': {
        const lock = def.name === 'lockall';
        let count = 0;
        for (const ch of guild.channels.cache.values()) {
          if (ch.type === ChannelType.GuildText) {
            await ch.permissionOverwrites.edit(guild.id, {SendMessages: lock ? false : null}).catch(() => {});
            count += 1;
          }
        }
        await sendReply({
          embeds: [replyEmbed(cfg, lock ? '🔒 Tous les salons verrouillés' : '🔓 Tous les salons déverrouillés', `**${count}** salons mis à jour.`)],
        });
        return;
      }

      case 'hide':
      case 'unhide': {
        if (!('permissionOverwrites' in message.channel)) return;
        const hide = def.name === 'hide';
        await message.channel.permissionOverwrites.edit(guild.id, {
          ViewChannel: hide ? false : null,
        });
        await sendReply({
          embeds: [replyEmbed(cfg, hide ? '🙈 Salon masqué' : '👁️ Salon visible', hide ? 'Le salon est maintenant caché.' : 'Le salon est de nouveau visible.')],
        });
        return;
      }

      case 'hideall':
      case 'unhideall': {
        const hide = def.name === 'hideall';
        let count = 0;
        for (const ch of guild.channels.cache.values()) {
          if (ch.type === ChannelType.GuildText) {
            await ch.permissionOverwrites.edit(guild.id, {ViewChannel: hide ? false : null}).catch(() => {});
            count += 1;
          }
        }
        await sendReply({embeds: [replyEmbed(cfg, hide ? '🙈 Tous les salons masqués' : '👁️ Tous les salons visibles', `**${count}** salons mis à jour.`)]});
        return;
      }

      case 'slowmode': {
        const sec = Math.min(21600, Math.max(0, Number.parseInt(args[0] || '0', 10) || 0));
        if ('setRateLimitPerUser' in message.channel) {
          await message.channel.setRateLimitPerUser(sec);
        }
        await sendReply({embeds: [replyEmbed(cfg, '⏱️ Mode lent mis à jour', sec === 0 ? 'Mode lent désactivé.' : `Mode lent réglé sur **${sec} secondes**.`)]});
        return;
      }

      case 'derank': {
        const target = await resolveTargetMember(guild, args[0]);
        if (!target) {
          await sendReply({embeds: [replyEmbed(cfg, '❌ Membre introuvable', `\`${prefix}derank <@membre>\``, 0xdc2626)]});
          return;
        }
        const removable = target.roles.cache.filter((r) => r.editable && r.id !== guild.id);
        await target.roles.remove(removable, `Derank par ${message.author.tag}`);
        cfg.sanctions.push({
          id: crypto.randomUUID().slice(0, 6),
          userId: target.id,
          moderatorId: message.author.id,
          type: 'derank',
          reason: args.slice(1).join(' ') || `${removable.size} rôle(s) retiré(s)`,
          createdAt: Date.now(),
          active: false,
        });
        botStorage.saveSoon();
        await sendReply({embeds: [replyEmbed(cfg, '⬇️ Derank effectué', `**${removable.size}** rôle(s) retiré(s) à <@${target.id}>.`)]});
        return;
      }

      case 'punish':
      case 'strikes': {
        await sendReply({
          embeds: [
            replyEmbed(
              cfg,
              '⚖️ Barème d’auto-sanctions',
              [
                '• **3 warns** → Mute automatique 1 heure',
                '• **5 warns** → Expulsion (Kick)',
                '• **7 warns** → Bannissement',
                `• **Anti-Raid** → Seuil à **${cfg.antiraidThreshold}** joins/10s`,
                `• **Anti-Nuke** → Seuil à **${cfg.antinukeThreshold}** actions/10s`,
              ].join('\n')
            ),
          ],
        });
        return;
      }

      case 'voicekick': {
        const target = await resolveTargetMember(guild, args[0]);
        if (!target || !target.voice.channel) {
          await sendReply({embeds: [replyEmbed(cfg, '❌ Membre hors vocal', 'Ce membre n’est dans aucun salon vocal.')]});
          return;
        }
        await target.voice.disconnect(`Déconnecté par ${message.author.tag}`);
        await sendReply({embeds: [replyEmbed(cfg, '🔇 Déconnecté du vocal', `<@${target.id}> a été expulsé de son salon vocal.`)]});
        return;
      }

      // ==================== SÉCURITÉ & ANTI-RAID ====================
      case 'antiraid': {
        const arg = args[0]?.toLowerCase();
        if (arg === 'on' || arg === 'off') {
          cfg.antiraidEnabled = arg === 'on';
        } else if (arg && Number.parseInt(arg, 10) > 1) {
          cfg.antiraidThreshold = Number.parseInt(arg, 10);
          cfg.antiraidEnabled = true;
        } else {
          cfg.antiraidEnabled = !cfg.antiraidEnabled;
        }
        botStorage.saveSoon();
        await sendReply({
          embeds: [
            replyEmbed(
              cfg,
              '🛡️ Anti-Raid',
              `Statut : **${cfg.antiraidEnabled ? 'Activé' : 'Désactivé'}** · Seuil : **${cfg.antiraidThreshold} arrivées / 10s**.`
            ),
          ],
        });
        return;
      }

      case 'antinuke': {
        const arg = args[0]?.toLowerCase();
        if (arg === 'on' || arg === 'off') {
          cfg.antinukeEnabled = arg === 'on';
        } else if (arg && Number.parseInt(arg, 10) > 1) {
          cfg.antinukeThreshold = Number.parseInt(arg, 10);
          cfg.antinukeEnabled = true;
        } else {
          cfg.antinukeEnabled = !cfg.antinukeEnabled;
        }
        botStorage.saveSoon();
        await sendReply({
          embeds: [
            replyEmbed(
              cfg,
              '🛡️ Anti-Nuke',
              `Statut : **${cfg.antinukeEnabled ? 'Activé' : 'Désactivé'}** · Seuil : **${cfg.antinukeThreshold} actions / 10s**.`
            ),
          ],
        });
        return;
      }

      case 'lockdown': {
        const mode = args[0]?.toLowerCase();
        cfg.lockdownActive = mode ? mode === 'on' : !cfg.lockdownActive;
        botStorage.saveSoon();
        for (const ch of guild.channels.cache.values()) {
          if (ch.type === ChannelType.GuildText) {
            await ch.permissionOverwrites
              .edit(guild.id, {SendMessages: cfg.lockdownActive ? false : null})
              .catch(() => {});
          }
        }
        await sendReply({
          embeds: [
            replyEmbed(
              cfg,
              cfg.lockdownActive ? '🚨 LOCKDOWN ACTIVÉ' : '🟢 Lockdown levé',
              cfg.lockdownActive
                ? 'Tous les salons sont verrouillés et les nouveaux arrivants sont bloqués.'
                : 'Le serveur est de nouveau ouvert normalement.',
              cfg.lockdownActive ? 0xdc2626 : 0x16a34a
            ),
          ],
        });
        return;
      }

      case 'antimove': {
        const mode = args[0]?.toLowerCase();
        cfg.antimoveEnabled = mode ? mode === 'on' : !cfg.antimoveEnabled;
        botStorage.saveSoon();
        await sendReply({
          embeds: [
            replyEmbed(
              cfg,
              '🔒 Anti-Move',
              `Protection contre le déplacement des salons/rôles : **${cfg.antimoveEnabled ? 'Activée' : 'Désactivée'}**.`
            ),
          ],
        });
        return;
      }

      case 'snapshot': {
        const sub = args[0]?.toLowerCase() || 'info';
        if (sub === 'save') {
          const snap = createGuildSnapshot(guild, message.author.id);
          cfg.snapshots.unshift(snap);
          if (cfg.snapshots.length > 5) cfg.snapshots.length = 5;
          cfg.autoReconstructEnabled = true;
          botStorage.saveSoon();
          await sendReply({
            embeds: [
              replyEmbed(
                cfg,
                '📸 Snapshot enregistré',
                `Structure de référence \`#${snap.id}\` sauvegardée (**${snap.roles.length}** rôles · **${snap.channels.length}** salons).\nReconstruction automatique activée.`
              ),
            ],
          });
          return;
        }
        if (sub === 'restore') {
          const snap = cfg.snapshots[0];
          if (!snap) {
            await sendReply({embeds: [replyEmbed(cfg, '❌ Aucun snapshot', `Créez-en un avec \`${prefix}snapshot save\`.`)]});
            return;
          }
          let restored = 0;
          for (const ch of snap.channels) {
            if (!guild.channels.cache.some((c) => c.name === ch.name && c.type === ch.type)) {
              if (
                ch.type === ChannelType.GuildText ||
                ch.type === ChannelType.GuildVoice ||
                ch.type === ChannelType.GuildCategory
              ) {
                await guild.channels.create({name: ch.name, type: ch.type}).catch(() => {});
                restored += 1;
              }
            }
          }
          await sendReply({embeds: [replyEmbed(cfg, '🛠️ Reconstruction terminée', `**${restored}** salon(s) manquant(s) recréé(s) depuis le snapshot \`#${snap.id}\`.`)]});
          return;
        }
        const latest = cfg.snapshots[0];
        await sendReply({
          embeds: [
            replyEmbed(
              cfg,
              '📸 Snapshots du serveur',
              latest
                ? `Dernier snapshot : \`#${latest.id}\` (<t:${Math.floor(latest.createdAt / 1000)}:R>) — **${latest.roles.length}** rôles, **${latest.channels.length}** salons.\nCommandes : \`${prefix}snapshot save\` · \`${prefix}snapshot restore\``
                : `Aucun snapshot enregistré. Utilisez \`${prefix}snapshot save\`.`
            ),
          ],
        });
        return;
      }

      case 'whitelist': {
        const sub = args[0]?.toLowerCase() || 'list';
        const id = resolveTargetId(args[1]);
        if (sub === 'add' && id) {
          if (!cfg.whitelist.includes(id)) cfg.whitelist.push(id);
          botStorage.saveSoon();
          await sendReply({embeds: [replyEmbed(cfg, '✅ Whitelist', `<@${id}> ajouté aux administrateurs de confiance.`)]});
          return;
        }
        if (sub === 'del' && id) {
          cfg.whitelist = cfg.whitelist.filter((x) => x !== id);
          botStorage.saveSoon();
          await sendReply({embeds: [replyEmbed(cfg, '✅ Whitelist', `<@${id}> retiré de la whitelist.`)]});
          return;
        }
        await sendReply({
          embeds: [
            replyEmbed(
              cfg,
              `📜 Whitelist sécurité (${cfg.whitelist.length})`,
              cfg.whitelist.length > 0
                ? cfg.whitelist.map((x) => `• <@${x}> (\`${x}\`)`).join('\n')
                : 'Aucun membre whitelisté (le propriétaire est toujours exempté).'
            ),
          ],
        });
        return;
      }

      case 'vanityalert': {
        const arg = args[0];
        const chId = resolveTargetId(arg);
        if (chId) {
          cfg.vanityAlertChannelId = chId;
          cfg.vanityAlertEnabled = true;
        } else if (arg === 'on' || arg === 'off') {
          cfg.vanityAlertEnabled = arg === 'on';
        } else {
          cfg.vanityAlertEnabled = !cfg.vanityAlertEnabled;
        }
        botStorage.saveSoon();
        await sendReply({
          embeds: [
            replyEmbed(
              cfg,
              '🔔 Alerte Vanity URL',
              `Statut : **${cfg.vanityAlertEnabled ? 'Activée' : 'Désactivée'}** · Salon : ${cfg.vanityAlertChannelId ? `<#${cfg.vanityAlertChannelId}>` : 'Salon de logs par défaut'}.`
            ),
          ],
        });
        return;
      }

      case 'seuils': {
        await sendReply({
          embeds: [
            replyEmbed(
              cfg,
              '📊 Seuils de sécurité actuels',
              [
                `• **Anti-Raid :** ${cfg.antiraidEnabled ? 'ON' : 'OFF'} (${cfg.antiraidThreshold} joins/10s)`,
                `• **Anti-Nuke :** ${cfg.antinukeEnabled ? 'ON' : 'OFF'} (${cfg.antinukeThreshold} actions/10s)`,
                `• **Anti-Move :** ${cfg.antimoveEnabled ? 'ON' : 'OFF'}`,
                `• **Reconstruction auto :** ${cfg.autoReconstructEnabled ? 'ON' : 'OFF'}`,
                `• **Anti-Lien :** ${cfg.antilink ? 'ON' : 'OFF'} · **Anti-Spam :** ${cfg.antispam ? 'ON' : 'OFF'}`,
                `• **Anti-MassMention :** ${cfg.antimassmention ? 'ON' : 'OFF'} · **Badwords :** ${cfg.badwordsEnabled ? 'ON' : 'OFF'}`,
              ].join('\n')
            ),
          ],
        });
        return;
      }

      case 'antilink': {
        cfg.antilink = args[0] ? args[0].toLowerCase() === 'on' : !cfg.antilink;
        botStorage.saveSoon();
        await sendReply({embeds: [replyEmbed(cfg, '🔗 Anti-Lien', `Statut : **${cfg.antilink ? 'Activé' : 'Désactivé'}**.`)]});
        return;
      }

      case 'link':
      case 'spam': {
        const action = args[0]?.toLowerCase();
        const chId = resolveTargetId(args[1]) || message.channelId;
        const targetMap = def.name === 'link' ? cfg.antilinkExceptions : cfg.antispamExceptions;
        if (action === 'allow' || action === 'deny') {
          targetMap[chId] = action;
        } else if (action === 'reset') {
          delete targetMap[chId];
        } else {
          await sendReply({embeds: [replyEmbed(cfg, '❌ Usage', `\`${prefix}${def.name} <allow|deny|reset> [#salon]\``)]});
          return;
        }
        botStorage.saveSoon();
        await sendReply({embeds: [replyEmbed(cfg, '✅ Exception enregistrée', `Salon <#${chId}> : \`${action}\`.`)]});
        return;
      }

      case 'antispam': {
        cfg.antispam = args[0] ? args[0].toLowerCase() === 'on' : !cfg.antispam;
        botStorage.saveSoon();
        await sendReply({embeds: [replyEmbed(cfg, '🛡️ Anti-Spam', `Statut : **${cfg.antispam ? 'Activé' : 'Désactivé'}**.`)]});
        return;
      }

      case 'antimassmention': {
        cfg.antimassmention = args[0] ? args[0].toLowerCase() === 'on' : !cfg.antimassmention;
        botStorage.saveSoon();
        await sendReply({embeds: [replyEmbed(cfg, '📢 Anti-MassMention', `Statut : **${cfg.antimassmention ? 'Activé' : 'Désactivé'}**.`)]});
        return;
      }

      case 'badwords': {
        const sub = args[0]?.toLowerCase();
        const word = args.slice(1).join(' ').trim();
        if (sub === 'on' || sub === 'off') {
          cfg.badwordsEnabled = sub === 'on';
        } else if (sub === 'add' && word) {
          if (!cfg.badwordsList.includes(word)) cfg.badwordsList.push(word);
          cfg.badwordsEnabled = true;
        } else if (sub === 'del' && word) {
          cfg.badwordsList = cfg.badwordsList.filter((w) => w.toLowerCase() !== word.toLowerCase());
        } else if (sub === 'list') {
          await sendReply({
            embeds: [
              replyEmbed(
                cfg,
                '🚫 Mots interdits',
                cfg.badwordsList.length > 0 ? cfg.badwordsList.map((w) => `\`${w}\``).join(', ') : 'Aucun mot configuré.'
              ),
            ],
          });
          return;
        }
        botStorage.saveSoon();
        await sendReply({embeds: [replyEmbed(cfg, '🚫 Filtre mots interdits', `Statut : **${cfg.badwordsEnabled ? 'Activé' : 'Désactivé'}** (${cfg.badwordsList.length} mot(s)).`)]});
        return;
      }

      case 'bl': {
        const id = resolveTargetId(args[0]);
        const reason = args.slice(1).join(' ') || 'Blacklist globale';
        if (!id) return;
        globalDb.globalBlacklist[id] = {reason, by: message.author.id, at: Date.now()};
        cfg.sanctions.push({
          id: crypto.randomUUID().slice(0, 6),
          userId: id,
          moderatorId: message.author.id,
          type: 'bl',
          reason,
          createdAt: Date.now(),
          active: true,
        });
        botStorage.saveSoon();
        for (const g of message.client.guilds.cache.values()) {
          await g.members.ban(id, {reason: `Blacklist globale : ${reason}`}).catch(() => {});
        }
        await sendReply({embeds: [replyEmbed(cfg, '⛔ Blacklist Globale', `<@${id}> (\`${id}\`) banni de tous les serveurs.`)]});
        return;
      }

      case 'unbl': {
        const id = resolveTargetId(args[0]);
        if (!id) return;
        delete globalDb.globalBlacklist[id];
        for (const s of cfg.sanctions) {
          if (s.userId === id && s.type === 'bl') s.active = false;
        }
        cfg.sanctions.push({
          id: crypto.randomUUID().slice(0, 6),
          userId: id,
          moderatorId: message.author.id,
          type: 'unbl',
          reason: args.slice(1).join(' ') || 'Retrait blacklist globale',
          createdAt: Date.now(),
          active: false,
        });
        botStorage.saveSoon();
        for (const g of message.client.guilds.cache.values()) {
          await g.members.unban(id).catch(() => {});
        }
        await sendReply({embeds: [replyEmbed(cfg, '✅ Retiré de la BL Globale', `\`${id}\` retiré et débanni.`)]});
        return;
      }

      case 'blinfo': {
        const id = resolveTargetId(args[0]);
        if (!id) return;
        const entry = globalDb.globalBlacklist[id];
        await sendReply({
          embeds: [
            replyEmbed(
              cfg,
              '🔍 Info Blacklist Globale',
              entry ? `**Statut :** Blacklisté\n**Raison :** ${entry.reason}\n**Par :** <@${entry.by}>` : 'Cet utilisateur n’est pas dans la blacklist globale.'
            ),
          ],
        });
        return;
      }

      case 'blbot': {
        const id = resolveTargetId(args[0]);
        if (!id) return;
        if (!globalDb.botBlockedUsers.includes(id)) globalDb.botBlockedUsers.push(id);
        botStorage.saveSoon();
        await sendReply({embeds: [replyEmbed(cfg, '🚫 Bloqué du bot', `<@${id}> ne peut plus utiliser le bot.`)]});
        return;
      }

      case 'unblbot': {
        const id = resolveTargetId(args[0]);
        if (!id) return;
        globalDb.botBlockedUsers = globalDb.botBlockedUsers.filter((x) => x !== id);
        botStorage.saveSoon();
        await sendReply({embeds: [replyEmbed(cfg, '✅ Débloqué du bot', `<@${id}> peut de nouveau utiliser le bot.`)]});
        return;
      }

      case 'blrank': {
        const id = resolveTargetId(args[0]);
        if (!id) return;
        const reason = args.slice(1).join(' ') || 'Blacklist rank';
        cfg.blRank[id] = reason;
        cfg.sanctions.push({
          id: crypto.randomUUID().slice(0, 6),
          userId: id,
          moderatorId: message.author.id,
          type: 'blrank',
          reason,
          createdAt: Date.now(),
          active: true,
        });
        botStorage.saveSoon();
        await sendReply({embeds: [replyEmbed(cfg, '🚫 Blacklist de rang', `<@${id}> ne peut plus recevoir de rôles automatiques.`)]});
        return;
      }

      case 'unblrank': {
        const id = resolveTargetId(args[0]);
        if (!id) return;
        delete cfg.blRank[id];
        for (const s of cfg.sanctions) {
          if (s.userId === id && s.type === 'blrank') s.active = false;
        }
        cfg.sanctions.push({
          id: crypto.randomUUID().slice(0, 6),
          userId: id,
          moderatorId: message.author.id,
          type: 'unblrank',
          reason: args.slice(1).join(' ') || 'Retrait blacklist rank',
          createdAt: Date.now(),
          active: false,
        });
        botStorage.saveSoon();
        await sendReply({embeds: [replyEmbed(cfg, '✅ BL Rank retirée', `<@${id}> peut de nouveau recevoir des rôles.`)]});
        return;
      }

      // ==================== GESTION & LOGS & BACKUP ====================
      case 'logs':
      case 'modlog': {
        const arg = args[0]?.toLowerCase();
        let chId: string | null = null;
        if (arg === 'off') {
          if (def.name === 'logs') cfg.logsChannelId = null;
          else cfg.modLogChannelId = null;
          botStorage.saveSoon();
          await sendReply({embeds: [replyEmbed(cfg, '📋 Logs désactivés', 'Le salon de logs a été coupé.')]});
          return;
        }
        if (arg === 'ici') chId = message.channelId;
        else chId = resolveTargetId(args[0]);

        if (chId) {
          if (def.name === 'logs') cfg.logsChannelId = chId;
          else cfg.modLogChannelId = chId;
          botStorage.saveSoon();
          await sendReply({embeds: [replyEmbed(cfg, '📋 Salon de logs défini', `Les journaux seront envoyés dans <#${chId}>.`)]});
          return;
        }
        const current = def.name === 'logs' ? cfg.logsChannelId : cfg.modLogChannelId;
        await sendReply({
          embeds: [replyEmbed(cfg, '📋 Configuration des logs', current ? `Salon actif : <#${current}>` : 'Aucun salon configuré.')],
        });
        return;
      }

      case 'logall': {
        const cat = await guild.channels.create({name: '📋 Logs', type: ChannelType.GuildCategory});
        const modCh = await guild.channels.create({name: 'logs-modération', type: ChannelType.GuildText, parent: cat.id});
        const genCh = await guild.channels.create({name: 'logs-serveur', type: ChannelType.GuildText, parent: cat.id});
        const ecoCh = await guild.channels.create({name: 'logs-économie', type: ChannelType.GuildText, parent: cat.id});
        cfg.modLogChannelId = modCh.id;
        cfg.logsChannelId = genCh.id;
        cfg.ecoSettings.logsChannelId = ecoCh.id;
        botStorage.saveSoon();
        await sendReply({
          embeds: [
            replyEmbed(
              cfg,
              '📋 Catégorie Logs créée',
              `• Modération : <#${modCh.id}>\n• Serveur : <#${genCh.id}>\n• Économie : <#${ecoCh.id}>`
            ),
          ],
        });
        return;
      }

      case 'backup': {
        const sub = args[0]?.toLowerCase() || 'list';
        if (sub === 'create') {
          const snap = createGuildSnapshot(guild, message.author.id);
          cfg.snapshots.unshift(snap);
          botStorage.saveSoon();
          await sendReply({embeds: [replyEmbed(cfg, '💾 Backup créée', `Backup \`#${snap.id}\` enregistrée (**${snap.roles.length}** rôles · **${snap.channels.length}** salons).`)]});
          return;
        }
        if (sub === 'del' && args[1]) {
          cfg.snapshots = cfg.snapshots.filter((s) => s.id !== args[1]);
          botStorage.saveSoon();
          await sendReply({embeds: [replyEmbed(cfg, '🗑️ Backup supprimée', `Backup \`#${args[1]}\` supprimée.`)]});
          return;
        }
        if (sub === 'load') {
          const snap = (args[1] ? cfg.snapshots.find((s) => s.id === args[1]) : cfg.snapshots[0]) || null;
          if (!snap) {
            await sendReply({embeds: [replyEmbed(cfg, '❌ Backup introuvable', 'Aucune backup disponible.')]});
            return;
          }
          let created = 0;
          for (const ch of snap.channels) {
            if (!guild.channels.cache.some((c) => c.name === ch.name)) {
              if (ch.type === ChannelType.GuildText || ch.type === ChannelType.GuildVoice) {
                await guild.channels.create({name: ch.name, type: ch.type}).catch(() => {});
                created += 1;
              }
            }
          }
          await sendReply({embeds: [replyEmbed(cfg, '💾 Backup restaurée', `**${created}** salon(s) restauré(s) depuis \`#${snap.id}\`.`)]});
          return;
        }
        await sendReply({
          embeds: [
            replyEmbed(
              cfg,
              `💾 Backups du serveur (${cfg.snapshots.length})`,
              cfg.snapshots.length > 0
                ? cfg.snapshots.map((s) => `• \`#${s.id}\` — ${s.channels.length} salons, ${s.roles.length} rôles (<t:${Math.floor(s.createdAt / 1000)}:R>)`).join('\n')
                : `Aucune backup. Créez-en une avec \`${prefix}backup create\`.`
            ),
          ],
        });
        return;
      }

      case 'perms': {
        const sub = args[0]?.toLowerCase();
        if (sub === 'set') {
          const lvl = Number.parseInt(args[1] || '', 10);
          const id = resolveTargetId(args[2]);
          if (!Number.isFinite(lvl) || lvl < 1 || lvl > 9 || !id) {
            await sendReply({embeds: [replyEmbed(cfg, '❌ Usage', `\`${prefix}set perm <1-9> <@rôle|@membre>\``)]});
            return;
          }
          cfg.permLevels[id] = lvl;
          botStorage.saveSoon();
          await sendReply({embeds: [replyEmbed(cfg, '✅ Permission assignée', `Niveau **${lvl}** attribué à <@${id}> / <@&${id}>.`)]});
          return;
        }
        if (sub === 'del') {
          const id = resolveTargetId(args[1]);
          if (!id) return;
          delete cfg.permLevels[id];
          botStorage.saveSoon();
          await sendReply({embeds: [replyEmbed(cfg, '✅ Permission retirée', `Niveau réinitialisé pour \`${id}\`.`)]});
          return;
        }
        const entries = Object.entries(cfg.permLevels).map(([id, lvl]) => `• \`${id}\` → Niveau **${lvl}**`);
        await sendReply({
          embeds: [
            replyEmbed(
              cfg,
              '🔑 Système de permissions (1-9)',
              entries.length > 0 ? entries.join('\n') : 'Aucune permission personnalisée (Administrateur = niveau 8, Propriétaire = 9).'
            ),
          ],
        });
        return;
      }

      case 'changeall': {
        const oldLvl = Number.parseInt(args[0] || '', 10);
        const newLvl = Number.parseInt(args[1] || '', 10);
        if (!Number.isFinite(oldLvl) || !Number.isFinite(newLvl) || newLvl < 0 || newLvl > 9) {
          await sendReply({embeds: [replyEmbed(cfg, '❌ Usage', `\`${prefix}changeall <ancien_niveau> <nouveau_niveau>\``)]});
          return;
        }
        let moved = 0;
        for (const cmd of UNIFIED_COMMANDS) {
          const current = cfg.commandMinPerms[cmd.name] ?? cmd.minPerm ?? 0;
          if (current === oldLvl) {
            cfg.commandMinPerms[cmd.name] = newLvl;
            moved += 1;
          }
        }
        botStorage.saveSoon();
        await sendReply({embeds: [replyEmbed(cfg, '✅ Permissions déplacées', `**${moved}** commande(s) déplacée(s) du niveau **${oldLvl}** vers **${newLvl}**.`)]});
        return;
      }

      case 'staff': {
        const lines = Object.entries(cfg.staffTierNames).map(
          ([lvl, name]) => `• Niveau **${lvl}** — ${name}`
        );
        await sendReply({embeds: [replyEmbed(cfg, '🛡️ Paliers de permissions Staff', lines.join('\n'))]});
        return;
      }

      case 'welcome':
      case 'greet': {
        const panel = buildConfigPanel(guild, 'logs_welcome');
        await sendReply(panel);
        return;
      }

      case 'boostembed': {
        const sub = args[0]?.toLowerCase();
        if (sub === 'on' || sub === 'off') {
          cfg.boostEnabled = sub === 'on';
        } else if (sub === 'channel') {
          const chId = resolveTargetId(args[1]);
          if (chId) cfg.boostChannelId = chId;
        } else if (sub === 'text') {
          cfg.boostMessage = args.slice(1).join(' ');
        } else if (sub === 'test') {
          await sendReply({
            embeds: [replyEmbed(cfg, '💎 Aperçu Boost Embed', cfg.boostMessage.replace(/\{user\}/g, `<@${message.author.id}>`).replace(/\{server\}/g, guild.name), 0xf472b6)],
          });
          return;
        }
        botStorage.saveSoon();
        await sendReply({
          embeds: [
            replyEmbed(
              cfg,
              '💎 Boost Embed',
              `Statut : **${cfg.boostEnabled ? 'ON' : 'OFF'}** · Salon : ${cfg.boostChannelId ? `<#${cfg.boostChannelId}>` : 'Non défini'}\nMessage : ${cfg.boostMessage}`
            ),
          ],
        });
        return;
      }

      case 'announce': {
        const chId = resolveTargetId(args[0]);
        const text = args.slice(1).join(' ');
        if (!chId || !text) {
          await sendReply({embeds: [replyEmbed(cfg, '❌ Usage', `\`${prefix}announce <#salon> <message>\``)]});
          return;
        }
        const ch = await guild.channels.fetch(chId).catch(() => null);
        if (!ch || !ch.isTextBased() || ch.isDMBased() || !('send' in ch)) return;
        await ch.send({
          embeds: [replyEmbed(cfg, `📢 Annonce — ${guild.name}`, text).setFooter({text: `Par ${message.author.username}`})],
        });
        await sendReply({embeds: [replyEmbed(cfg, '✅ Annonce publiée', `Annonce envoyée dans <#${chId}>.`)]});
        return;
      }

      case 'say': {
        const text = args.join(' ');
        if (!text) return;
        await message.delete().catch(() => {});
        await sendChannel(text);
        return;
      }

      case 'mp': {
        const target = await resolveTargetMember(guild, args[0]);
        const text = args.slice(1).join(' ');
        if (!target || !text) {
          await sendReply({embeds: [replyEmbed(cfg, '❌ Usage', `\`${prefix}mp <@membre> <message>\``)]});
          return;
        }
        await target.send({
          embeds: [replyEmbed(cfg, `✉️ Message de ${guild.name}`, text)],
        });
        await sendReply({embeds: [replyEmbed(cfg, '✅ Message privé envoyé', `MP transmis à <@${target.id}>.`)]});
        return;
      }

      case 'rename': {
        const name = args.join('-').slice(0, 90);
        if (!name || !('setName' in message.channel)) return;
        await message.channel.setName(name);
        await sendReply({embeds: [replyEmbed(cfg, '✏️ Salon renommé', `Nouveau nom : **#${name}**.`)]});
        return;
      }

      case 'renew': {
        if (!('clone' in message.channel)) return;
        const pos = 'position' in message.channel ? message.channel.position : 0;
        const cloned = await message.channel.clone({reason: `Renew par ${message.author.tag}`});
        if ('setPosition' in cloned) {
          await cloned.setPosition(pos).catch(() => {});
        }
        await message.channel.delete(`Renew par ${message.author.tag}`).catch(() => {});
        if ('send' in cloned) {
          await cloned.send({
            embeds: [replyEmbed(cfg, '♻️ Salon recréé à neuf', `Purge complète effectuée par <@${message.author.id}>.`)],
          });
        }
        return;
      }

      case 'sync': {
        if ('lockPermissions' in message.channel) {
          await message.channel.lockPermissions();
          await sendReply({embeds: [replyEmbed(cfg, '🔄 Permissions synchronisées', 'Les permissions correspondent maintenant à la catégorie parente.')]});
        }
        return;
      }

      case 'piconly':
      case 'autothread': {
        const sub = args[0]?.toLowerCase() || 'list';
        const chId = resolveTargetId(args[1]) || message.channelId;
        const arr = def.name === 'piconly' ? cfg.piconlyChannels : cfg.autothreadChannels;
        if (sub === 'add') {
          if (!arr.includes(chId)) arr.push(chId);
          botStorage.saveSoon();
          await sendReply({embeds: [replyEmbed(cfg, '✅ Salon ajouté', `<#${chId}> activé pour \`${prefix}${def.name}\`.`)]});
          return;
        }
        if (sub === 'del') {
          const next = arr.filter((x) => x !== chId);
          if (def.name === 'piconly') cfg.piconlyChannels = next;
          else cfg.autothreadChannels = next;
          botStorage.saveSoon();
          await sendReply({embeds: [replyEmbed(cfg, '✅ Salon retiré', `<#${chId}> retiré.`)]});
          return;
        }
        await sendReply({
          embeds: [
            replyEmbed(
              cfg,
              `📋 Salons ${def.name}`,
              arr.length > 0 ? arr.map((x) => `• <#${x}>`).join('\n') : 'Aucun salon configuré.'
            ),
          ],
        });
        return;
      }

      case 'autoreact': {
        const sub = args[0]?.toLowerCase() || 'list';
        const chId = resolveTargetId(args[1]) || message.channelId;
        const emoji = args[2] || args[1];
        if (sub === 'add' && emoji) {
          cfg.autoreactRules[chId] = emoji;
          botStorage.saveSoon();
          await sendReply({embeds: [replyEmbed(cfg, '✅ Auto-Réaction ajoutée', `Le bot réagira avec ${emoji} dans <#${chId}>.`)]});
          return;
        }
        if (sub === 'del') {
          delete cfg.autoreactRules[chId];
          botStorage.saveSoon();
          await sendReply({embeds: [replyEmbed(cfg, '✅ Auto-Réaction supprimée', `Désactivé dans <#${chId}>.`)]});
          return;
        }
        const entries = Object.entries(cfg.autoreactRules).map(([c, e]) => `• <#${c}> → ${e}`);
        await sendReply({
          embeds: [replyEmbed(cfg, '😀 Auto-Réactions', entries.length > 0 ? entries.join('\n') : 'Aucune règle configurée.')],
        });
        return;
      }

      case 'alias': {
        const sub = args[0]?.toLowerCase();
        if (sub === 'del' && args[1]) {
          delete cfg.aliases[args[1].toLowerCase()];
          botStorage.saveSoon();
          await sendReply({embeds: [replyEmbed(cfg, '✅ Alias supprimé', `\`${args[1]}\` retiré.`)]});
          return;
        }
        if (sub && sub !== 'list' && args[1]) {
          const aliasKey = sub === 'add' ? args[1].toLowerCase() : sub;
          const cmdTarget = sub === 'add' ? args.slice(2).join(' ') : args.slice(1).join(' ');
          cfg.aliases[aliasKey] = cmdTarget;
          botStorage.saveSoon();
          await sendReply({embeds: [replyEmbed(cfg, '✅ Alias créé', `\`${prefix}${aliasKey}\` → \`${prefix}${cmdTarget}\``)]});
          return;
        }
        const entries = Object.entries(cfg.aliases).map(([k, v]) => `• \`${prefix}${k}\` → \`${prefix}${v}\``);
        await sendReply({embeds: [replyEmbed(cfg, '🔗 Alias du serveur', entries.length > 0 ? entries.join('\n') : 'Aucun alias configuré.')]});
        return;
      }

      case 'custom': {
        const keyword = args[0]?.toLowerCase();
        if (!keyword) return;
        const response = args.slice(1).join(' ').trim();
        if (!response) {
          delete cfg.customCommands[keyword];
          botStorage.saveSoon();
          await sendReply({embeds: [replyEmbed(cfg, '🗑️ Commande personnalisée supprimée', `\`${prefix}${keyword}\` supprimée.`)]});
          return;
        }
        cfg.customCommands[keyword] = response;
        botStorage.saveSoon();
        await sendReply({embeds: [replyEmbed(cfg, '✅ Commande personnalisée', `\`${prefix}${keyword}\` enregistrée.`)]});
        return;
      }

      case 'customlist': {
        const entries = Object.entries(cfg.customCommands).map(([k, v]) => `• \`${prefix}${k}\` — ${v.slice(0, 60)}`);
        await sendReply({
          embeds: [replyEmbed(cfg, '📜 Commandes personnalisées', entries.length > 0 ? entries.join('\n') : 'Aucune commande personnalisée.')],
        });
        return;
      }

      case 'serverprofile': {
        const nick = args.join(' ');
        const me = guild.members.me;
        if (!me) return;
        await me.setNickname(nick.toLowerCase() === 'reset' || !nick ? null : nick);
        await sendReply({embeds: [replyEmbed(cfg, '🤖 Profil serveur mis à jour', `Surnom du bot : **${nick || 'Réinitialisé'}**.`)]});
        return;
      }

      case 'discussion': {
        const arg = args[0]?.toLowerCase();
        if (arg === 'stop') {
          const target = activeDiscussions.get(message.channelId);
          if (target) {
            activeDiscussions.delete(message.channelId);
            activeDiscussions.delete(target);
          }
          await sendReply({embeds: [replyEmbed(cfg, '🔌 Relais coupé', 'La discussion inter-serveurs est terminée.')]});
          return;
        }
        if (arg && /^\d{17,20}$/.test(arg)) {
          activeDiscussions.set(message.channelId, arg);
          activeDiscussions.set(arg, message.channelId);
          await sendReply({embeds: [replyEmbed(cfg, '🔗 Relais activé', `Les messages entre <#${message.channelId}> et \`${arg}\` sont maintenant relayés.`)]});
          return;
        }
        await sendReply({embeds: [replyEmbed(cfg, '❌ Usage', `\`${prefix}discussion <ID_salon|stop>\``)]});
        return;
      }

      // ==================== RÔLES & UTILITAIRES ====================
      case 'addrole': {
        const target = await resolveTargetMember(guild, args[0]);
        if (!target) {
          await sendReply({embeds: [replyEmbed(cfg, '❌ Membre introuvable', `\`${prefix}addrole <@membre> [@rôle]\``)]});
          return;
        }
        if (cfg.blRank[target.id]) {
          await sendReply({embeds: [replyEmbed(cfg, '🚫 Membre blrank', `<@${target.id}> est interdit de recevoir des rôles.`)]});
          return;
        }
        if (args[1]) {
          const role = await resolveTargetRole(guild, args[1]);
          if (!role || !role.editable) {
            await sendReply({embeds: [replyEmbed(cfg, '❌ Rôle introuvable ou trop élevé', 'Vérifiez la hiérarchie du bot.', 0xdc2626)]});
            return;
          }
          await target.roles.add(role);
          await sendReply({embeds: [replyEmbed(cfg, '✅ Rôle ajouté', `<@&${role.id}> attribué à <@${target.id}>.`)]});
          return;
        }
        const row = new ActionRowBuilder<RoleSelectMenuBuilder>().addComponents(
          new RoleSelectMenuBuilder()
            .setCustomId(`addrole_sel:${target.id}`)
            .setPlaceholder('Choisissez un ou plusieurs rôles à ajouter...')
            .setMinValues(1)
            .setMaxValues(5)
        );
        await sendReply({
          embeds: [replyEmbed(cfg, '🎭 Ajouter des rôles', `Sélectionnez les rôles à attribuer à <@${target.id}>.`)],
          components: [row],
        });
        return;
      }

      case 'delrole': {
        const target = await resolveTargetMember(guild, args[0]);
        if (!target) {
          await sendReply({embeds: [replyEmbed(cfg, '❌ Membre introuvable', `\`${prefix}delrole <@membre> [@rôle]\``)]});
          return;
        }
        if (args[1]) {
          const role = await resolveTargetRole(guild, args[1]);
          if (!role || !role.editable) return;
          await target.roles.remove(role);
          await sendReply({embeds: [replyEmbed(cfg, '✅ Rôle retiré', `<@&${role.id}> retiré à <@${target.id}>.`)]});
          return;
        }
        const removable = target.roles.cache
          .filter((r) => r.id !== guild.id && r.editable)
          .first(25);
        if (removable.length === 0) {
          await sendReply({embeds: [replyEmbed(cfg, 'ℹ️ Aucun rôle retirable', `<@${target.id}> n’a aucun rôle modifiable.`)]});
          return;
        }
        const row = new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
          new StringSelectMenuBuilder()
            .setCustomId(`delrole_sel:${target.id}`)
            .setPlaceholder('Sélectionnez le rôle du membre à retirer...')
            .addOptions(removable.map((r) => ({label: r.name.slice(0, 90), value: r.id})))
        );
        await sendReply({
          embeds: [replyEmbed(cfg, '🎭 Retirer un rôle', `Uniquement les rôles possédés par <@${target.id}> :`)],
          components: [row],
        });
        return;
      }

      case 'temprole': {
        const target = await resolveTargetMember(guild, args[0]);
        const role = await resolveTargetRole(guild, args[1]);
        const dur = args[2] ? parseDurationMs(args[2]) : null;
        if (!target || !role || !dur) {
          await sendReply({embeds: [replyEmbed(cfg, '❌ Usage', `\`${prefix}temprole <@membre> <@rôle> <durée>\``)]});
          return;
        }
        await target.roles.add(role);
        cfg.tempRoles.push({userId: target.id, roleId: role.id, expiresAt: Date.now() + dur});
        botStorage.saveSoon();
        await sendReply({embeds: [replyEmbed(cfg, '⏳ Rôle temporaire', `<@&${role.id}> attribué à <@${target.id}> pour **${args[2]}**.`)]});
        return;
      }

      case 'untemprole': {
        const target = await resolveTargetMember(guild, args[0]);
        const role = await resolveTargetRole(guild, args[1]);
        if (!target || !role) return;
        await target.roles.remove(role).catch(() => {});
        cfg.tempRoles = cfg.tempRoles.filter((t) => !(t.userId === target.id && t.roleId === role.id));
        botStorage.saveSoon();
        await sendReply({embeds: [replyEmbed(cfg, '✅ Rôle temporaire retiré', `<@&${role.id}> retiré à <@${target.id}>.`)]});
        return;
      }

      case 'massiverole':
      case 'unmassiverole': {
        const role = await resolveTargetRole(guild, args[0]);
        const filterRole = args[1] ? await resolveTargetRole(guild, args[1]) : null;
        if (!role || !role.editable) {
          await sendReply({embeds: [replyEmbed(cfg, '❌ Rôle introuvable ou non gérable', `\`${prefix}${def.name} <@rôle> [rôle_filtre]\``)]});
          return;
        }
        const addMode = def.name === 'massiverole';
        const members = await guild.members.fetch();
        let count = 0;
        for (const m of members.values()) {
          if (filterRole && !m.roles.cache.has(filterRole.id)) continue;
          if (addMode && !m.roles.cache.has(role.id)) {
            await m.roles.add(role).catch(() => {});
            count += 1;
          } else if (!addMode && m.roles.cache.has(role.id)) {
            await m.roles.remove(role).catch(() => {});
            count += 1;
          }
        }
        await sendReply({embeds: [replyEmbed(cfg, '✅ Action massive terminée', `**${count}** membre(s) mis à jour avec <@&${role.id}>.`)]});
        return;
      }

      case 'autorole': {
        if (args[0]?.toLowerCase() === 'off') {
          cfg.autoroleId = null;
          botStorage.saveSoon();
          await sendReply({embeds: [replyEmbed(cfg, '✅ Autorole désactivé', 'Aucun rôle ne sera donné à l’arrivée.')]});
          return;
        }
        const role = await resolveTargetRole(guild, args[0]);
        if (!role) return;
        cfg.autoroleId = role.id;
        botStorage.saveSoon();
        await sendReply({embeds: [replyEmbed(cfg, '✅ Autorole défini', `<@&${role.id}> sera donné aux nouveaux membres.`)]});
        return;
      }

      case 'allowrole': {
        const role = await resolveTargetRole(guild, args[0]);
        if (!role) {
          await sendReply({embeds: [replyEmbed(cfg, '❌ Rôle introuvable', `\`${prefix}allowrole <@rôle>\``)]});
          return;
        }
        const row = new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
          new StringSelectMenuBuilder()
            .setCustomId(`allowrole_sel:${role.id}`)
            .setPlaceholder('Cochez les permissions à accorder...')
            .setMinValues(1)
            .setMaxValues(6)
            .addOptions([
              {label: 'Gérer les messages', value: 'ManageMessages'},
              {label: 'Expulser des membres', value: 'KickMembers'},
              {label: 'Bannir des membres', value: 'BanMembers'},
              {label: 'Exclure temporairement (Timeout)', value: 'ModerateMembers'},
              {label: 'Gérer les salons', value: 'ManageChannels'},
              {label: 'Gérer les rôles', value: 'ManageRoles'},
            ])
        );
        await sendReply({
          embeds: [replyEmbed(cfg, `🔐 Permissions pour ${role.name}`, 'Sélectionnez les permissions à appliquer sur ce rôle :')],
          components: [row],
        });
        return;
      }

      case 'rolemenu': {
        const maybeCh = resolveTargetId(args[0]);
        const targetCh = maybeCh ? await guild.channels.fetch(maybeCh).catch(() => null) : message.channel;
        const roleArgs = maybeCh ? args.slice(1) : args;
        const roles: Role[] = [];
        for (const a of roleArgs) {
          const r = await resolveTargetRole(guild, a);
          if (r && r.editable) roles.push(r);
        }
        if (roles.length === 0) {
          await sendReply({embeds: [replyEmbed(cfg, '❌ Aucun rôle valide', `\`${prefix}rolemenu [#salon] @rôle1 @rôle2\``)]});
          return;
        }
        const buttons = roles.slice(0, 5).map((r) =>
          new ButtonBuilder()
            .setCustomId(`rolemenu:toggle:${r.id}`)
            .setLabel(r.name)
            .setStyle(ButtonStyle.Secondary)
        );
        const row = new ActionRowBuilder<ButtonBuilder>().addComponents(buttons);
        if (targetCh && targetCh.isTextBased() && !targetCh.isDMBased() && 'send' in targetCh) {
          await targetCh.send({
            embeds: [
              replyEmbed(
                cfg,
                '🎭 Sélection de rôles',
                `Cliquez sur un bouton pour obtenir ou retirer le rôle correspondant :\n\n${roles.map((r) => `• <@&${r.id}>`).join('\n')}`
              ),
            ],
            components: [row],
          });
        }
        return;
      }

      case 'soutien': {
        await sendReply({
          embeds: [
            replyEmbed(
              cfg,
              '💖 Rôles Soutien',
              [
                `• **Rôle statut :** ${cfg.soutienRoleId ? `<@&${cfg.soutienRoleId}>` : 'Non configuré'}`,
                `• **Texte attendu :** ${cfg.soutienText || 'Non défini'}`,
                `• **Rôle de tag :** ${cfg.soutienTagRoleId ? `<@&${cfg.soutienTagRoleId}>` : 'Non configuré'}`,
              ].join('\n')
            ),
          ],
        });
        return;
      }

      case 'rp': {
        const sub = args[0]?.toLowerCase() || 'panel';
        const eco = botStorage.getMember(guild.id, message.author.id);
        if (sub === 'progress') {
          await sendReply({
            embeds: [
              replyEmbed(
                cfg,
                '🎨 Progression Rôle Perso',
                `• **Vocal :** \`${eco.voiceMinutes} / ${cfg.rpConfig.minVoiceMinutes} min\`\n• **Messages :** \`${eco.messagesCount} / ${cfg.rpConfig.minMessages}\``
              ),
            ],
          });
          return;
        }
        if (sub === 'seuils' || sub === 'info') {
          await sendReply({
            embeds: [
              replyEmbed(
                cfg,
                '🎨 Informations Rôles Perso',
                `• **Seuil vocal :** ${cfg.rpConfig.minVoiceMinutes} min\n• **Seuil messages :** ${cfg.rpConfig.minMessages}\n• **Rôle ancre :** ${cfg.rpConfig.anchorRoleId ? `<@&${cfg.rpConfig.anchorRoleId}>` : 'Aucun'}`
              ),
            ],
          });
          return;
        }
        if (sub === 'titre' && userLevel >= 7) {
          cfg.rpConfig.title = args.slice(1).join(' ') || cfg.rpConfig.title;
          botStorage.saveSoon();
          await sendReply({embeds: [replyEmbed(cfg, '✅ Titre mis à jour', cfg.rpConfig.title)]});
          return;
        }
        if (sub === 'desc' && userLevel >= 7) {
          cfg.rpConfig.description = args.slice(1).join(' ') || cfg.rpConfig.description;
          botStorage.saveSoon();
          await sendReply({embeds: [replyEmbed(cfg, '✅ Description mise à jour', cfg.rpConfig.description)]});
          return;
        }
        if (sub === 'ancre' && userLevel >= 7) {
          const r = await resolveTargetRole(guild, args[1]);
          if (r) {
            cfg.rpConfig.anchorRoleId = r.id;
            botStorage.saveSoon();
            await sendReply({embeds: [replyEmbed(cfg, '✅ Rôle ancre défini', `<@&${r.id}>`)]});
          }
          return;
        }
        const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
          new ButtonBuilder()
            .setCustomId('rp:customize')
            .setLabel('Créer / Éditer mon rôle perso')
            .setEmoji('🎨')
            .setStyle(ButtonStyle.Primary)
        );
        await sendReply({
          embeds: [
            replyEmbed(
              cfg,
              `🎨 ${cfg.rpConfig.title}`,
              `${cfg.rpConfig.description}\n\nConditions : **${cfg.rpConfig.minVoiceMinutes} min** vocal et **${cfg.rpConfig.minMessages}** messages.`
            ),
          ],
          components: [row],
        });
        return;
      }

      case 'autorank': {
        const sub = args[0]?.toLowerCase();
        if (sub === 'add' || sub === 'addmsg') {
          const role = await resolveTargetRole(guild, args[1]);
          const val = Number.parseInt(args[2] || '', 10);
          if (!role || !Number.isFinite(val) || val <= 0) {
            await sendReply({embeds: [replyEmbed(cfg, '❌ Usage', `\`${prefix}autorank add @rôle <heures>\` ou \`${prefix}autorank addmsg @rôle <messages>\``)]});
            return;
          }
          cfg.autoRankRules.push({
            roleId: role.id,
            mode: sub === 'add' ? 'voice_hours' : 'messages',
            threshold: val,
          });
          botStorage.saveSoon();
          await sendReply({embeds: [replyEmbed(cfg, '✅ Règle AutoRank ajoutée', `<@&${role.id}> à **${val}** ${sub === 'add' ? 'heures de vocal' : 'messages'}.`)]});
          return;
        }
        if (sub === 'remove') {
          const role = await resolveTargetRole(guild, args[1]);
          if (!role) return;
          cfg.autoRankRules = cfg.autoRankRules.filter((r) => r.roleId !== role.id);
          botStorage.saveSoon();
          await sendReply({embeds: [replyEmbed(cfg, '✅ Règle retirée', `Récompense <@&${role.id}> supprimée.`)]});
          return;
        }
        const rules = cfg.autoRankRules.map(
          (r) => `• <@&${r.roleId}> → **${r.threshold}** ${r.mode === 'voice_hours' ? 'h vocal' : 'messages'}`
        );
        await sendReply({
          embeds: [
            replyEmbed(
              cfg,
              '🎖️ Panneau AutoRank',
              rules.length > 0 ? rules.join('\n') : `Aucune règle configurée. Utilisez \`${prefix}autorank add @rôle 5\`.`
            ),
          ],
        });
        return;
      }

      case 'roleinfo': {
        const role = await resolveTargetRole(guild, args.join(' '));
        if (!role) {
          await sendReply({embeds: [replyEmbed(cfg, '❌ Rôle introuvable', `\`${prefix}roleinfo <@rôle|nom|ID>\``)]});
          return;
        }
        await sendReply({
          embeds: [
            replyEmbed(
              cfg,
              `🎭 Rôle — ${role.name}`,
              [
                `• **ID :** \`${role.id}\``,
                `• **Couleur :** \`${role.hexColor}\``,
                `• **Membres :** \`${role.members.size}\``,
                `• **Affiché séparément :** ${role.hoist ? 'Oui' : 'Non'}`,
                `• **Mentionnable :** ${role.mentionable ? 'Oui' : 'Non'}`,
              ].join('\n'),
              role.color || undefined
            ),
          ],
        });
        return;
      }

      case 'rolemembers': {
        const role = await resolveTargetRole(guild, args.join(' '));
        if (!role) return;
        const list = role.members.map((m) => `• <@${m.id}> (\`${m.user.tag}\`)`).slice(0, 30);
        await sendReply({
          embeds: [
            replyEmbed(
              cfg,
              `👥 Membres avec ${role.name} (${role.members.size})`,
              list.length > 0 ? list.join('\n') : 'Aucun membre.'
            ),
          ],
        });
        return;
      }

      case 'nick': {
        const target = await resolveTargetMember(guild, args[0]);
        if (!target || !target.manageable) return;
        const nick = args.slice(1).join(' ');
        await target.setNickname(nick || null);
        await sendReply({embeds: [replyEmbed(cfg, '✏️ Pseudo modifié', `<@${target.id}> → **${nick || 'Réinitialisé'}**.`)]});
        return;
      }

      case 'lockname': {
        const target = await resolveTargetMember(guild, args[0]);
        const nick = args.slice(1).join(' ');
        if (!target || !nick) return;
        cfg.lockedNicknames[target.id] = nick;
        botStorage.saveSoon();
        await target.setNickname(nick).catch(() => {});
        await sendReply({embeds: [replyEmbed(cfg, '🔒 Pseudo verrouillé', `Le pseudo de <@${target.id}> est fixé sur **${nick}**.`)]});
        return;
      }

      case 'unlockname': {
        const id = resolveTargetId(args[0]);
        if (!id) return;
        delete cfg.lockedNicknames[id];
        botStorage.saveSoon();
        await sendReply({embeds: [replyEmbed(cfg, '🔓 Pseudo déverrouillé', `Le pseudo de <@${id}> n’est plus verrouillé.`)]});
        return;
      }

      case 'locknamelist': {
        const entries = Object.entries(cfg.lockedNicknames).map(([id, n]) => `• <@${id}> → \`${n}\``);
        await sendReply({
          embeds: [replyEmbed(cfg, '🔒 Pseudos verrouillés', entries.length > 0 ? entries.join('\n') : 'Aucun pseudo verrouillé.')],
        });
        return;
      }

      case 'addemoji': {
        const emojiMatches = args.join(' ').match(/<(a?):(\w+):(\d+)>/g) || [];
        if (emojiMatches.length === 0) {
          await sendReply({embeds: [replyEmbed(cfg, '❌ Aucun émoji custom détecté', `\`${prefix}addemoji [nom] <:emoji:id>\``)]});
          return;
        }
        const added: string[] = [];
        const customName = args[0] && !args[0].startsWith('<') ? args[0] : null;
        for (const raw of emojiMatches.slice(0, 5)) {
          const m = raw.match(/<(a?):(\w+):(\d+)>/);
          if (!m) continue;
          const animated = m[1] === 'a';
          const name = customName || m[2];
          const url = `https://cdn.discordapp.com/emojis/${m[3]}.${animated ? 'gif' : 'png'}`;
          const created = await guild.emojis.create({attachment: url, name}).catch(() => null);
          if (created) added.push(`${created}`);
        }
        await sendReply({
          embeds: [replyEmbed(cfg, '😄 Émojis ajoutés', added.length > 0 ? added.join(' ') : 'Impossible d’ajouter (limite atteinte ou permissions).')],
        });
        return;
      }

      case 'emoji': {
        const raw = args[0] || '';
        const m = raw.match(/<(a?):(\w+):(\d+)>/);
        if (!m) {
          await sendReply({embeds: [replyEmbed(cfg, '🔍 Émoji', `Émoji : ${raw || 'Aucun'}`)]});
          return;
        }
        const url = `https://cdn.discordapp.com/emojis/${m[3]}.${m[1] === 'a' ? 'gif' : 'png'}?size=256`;
        await sendReply({
          embeds: [
            replyEmbed(cfg, `😄 Émoji : ${m[2]}`, `**ID :** \`${m[3]}\` · **Animé :** ${m[1] === 'a' ? 'Oui' : 'Non'}`).setImage(url),
          ],
        });
        return;
      }

      case 'restrict':
      case 'unrestrict': {
        const rawEmoji = args[0];
        if (!rawEmoji) return;
        if (def.name === 'unrestrict') {
          delete cfg.emojiRestrictions[rawEmoji];
          botStorage.saveSoon();
          await sendReply({embeds: [replyEmbed(cfg, '✅ Restriction levée', `L’émoji ${rawEmoji} est accessible à tous.`)]});
          return;
        }
        const roleIds: string[] = [];
        for (const a of args.slice(1)) {
          const r = await resolveTargetRole(guild, a);
          if (r) roleIds.push(r.id);
        }
        cfg.emojiRestrictions[rawEmoji] = roleIds;
        botStorage.saveSoon();
        await sendReply({embeds: [replyEmbed(cfg, '🔒 Émoji restreint', `${rawEmoji} réservé à ${roleIds.map((id) => `<@&${id}>`).join(', ')}.`)]});
        return;
      }

      case 'avatar': {
        const target = (await resolveTargetMember(guild, args[0])) || member;
        const url = target.user.displayAvatarURL({size: 1024});
        await sendReply({
          embeds: [replyEmbed(cfg, `🖼️ Avatar de ${target.displayName}`, `[Télécharger l’image](${url})`).setImage(url)],
        });
        return;
      }

      case 'banner': {
        const target = (await resolveTargetMember(guild, args[0])) || member;
        const fetchedUser = await target.user.fetch(true);
        const url = fetchedUser.bannerURL({size: 1024});
        await sendReply({
          embeds: [
            url
              ? replyEmbed(cfg, `🖼️ Bannière de ${target.displayName}`, `[Télécharger](${url})`).setImage(url)
              : replyEmbed(cfg, 'ℹ️ Aucune bannière', `${target.displayName} n’a pas de bannière de profil.`),
          ],
        });
        return;
      }

      case 'userinfo': {
        const target = (await resolveTargetMember(guild, args[0])) || member;
        await sendReply({
          embeds: [
            replyEmbed(
              cfg,
              `👤 Fiche — ${target.user.tag}`,
              [
                `• **ID :** \`${target.id}\``,
                `• **Compte créé :** <t:${Math.floor(target.user.createdTimestamp / 1000)}:R>`,
                `• **A rejoint :** ${target.joinedTimestamp ? `<t:${Math.floor(target.joinedTimestamp / 1000)}:R>` : 'Inconnu'}`,
                `• **Rôles (${target.roles.cache.size - 1}) :** ${target.roles.cache.filter((r) => r.id !== guild.id).map((r) => `<@&${r.id}>`).slice(0, 10).join(' ') || 'Aucun'}`,
              ].join('\n')
            ).setThumbnail(target.user.displayAvatarURL({size: 256})),
          ],
        });
        return;
      }

      case 'serverinfo': {
        await sendReply({
          embeds: [
            replyEmbed(
              cfg,
              `🏰 ${guild.name}`,
              [
                `• **Propriétaire :** <@${guild.ownerId}>`,
                `• **Membres :** \`${guild.memberCount}\``,
                `• **Salons :** \`${guild.channels.cache.size}\` · **Rôles :** \`${guild.roles.cache.size}\``,
                `• **Boosts :** \`${guild.premiumSubscriptionCount || 0}\` (Niveau ${guild.premiumTier})`,
                `• **Création :** <t:${Math.floor(guild.createdTimestamp / 1000)}:D>`,
              ].join('\n')
            ).setThumbnail(guild.iconURL({size: 256}) || null),
          ],
        });
        return;
      }

      case 'serverpic': {
        const icon = guild.iconURL({size: 1024});
        await sendReply({
          embeds: [
            icon
              ? replyEmbed(cfg, `🖼️ Icône — ${guild.name}`, `[Ouvrir](${icon})`).setImage(icon)
              : replyEmbed(cfg, 'ℹ️ Aucune icône', 'Ce serveur n’a pas d’icône.'),
          ],
        });
        return;
      }

      case 'channel': {
        const ch = message.channel;
        const name = 'name' in ch ? ch.name : 'Salon';
        await sendReply({
          embeds: [
            replyEmbed(
              cfg,
              `#️⃣ Salon — ${name}`,
              `• **ID :** \`${ch.id}\`\n• **Créé :** ${ch.createdTimestamp ? `<t:${Math.floor(ch.createdTimestamp / 1000)}:R>` : '—'}`
            ),
          ],
        });
        return;
      }

      case 'alladmins':
      case 'botadmins': {
        const wantBots = def.name === 'botadmins';
        const members = await guild.members.fetch();
        const admins = members.filter(
          (m) =>
            m.user.bot === wantBots &&
            m.permissions.has(PermissionsBitField.Flags.Administrator)
        );
        await sendReply({
          embeds: [
            replyEmbed(
              cfg,
              wantBots ? `🤖 Bots Administrateurs (${admins.size})` : `👑 Humains Administrateurs (${admins.size})`,
              admins.size > 0
                ? admins.map((m) => `• <@${m.id}> (\`${m.user.tag}\`)`).slice(0, 30).join('\n')
                : 'Aucun.'
            ),
          ],
        });
        return;
      }

      case 'boosters': {
        const members = await guild.members.fetch();
        const boosters = members.filter((m) => Boolean(m.premiumSince));
        await sendReply({
          embeds: [
            replyEmbed(
              cfg,
              `💎 Boosters du serveur (${boosters.size})`,
              boosters.size > 0
                ? boosters.map((m) => `• <@${m.id}>`).join('\n')
                : 'Aucun booster actuellement.'
            ),
          ],
        });
        return;
      }

      case 'ancien': {
        const days = Number.parseInt(args[0] || '', 10);
        if (Number.isFinite(days) && days > 0) {
          cfg.ancienDays = days;
          botStorage.saveSoon();
        }
        await sendReply({embeds: [replyEmbed(cfg, '📜 Ancienneté', `Un membre est considéré « Ancien » après **${cfg.ancienDays} jours** sur le serveur.`)]});
        return;
      }

      case 'membercount': {
        const humans = guild.members.cache.filter((m) => !m.user.bot).size;
        const bots = guild.members.cache.filter((m) => m.user.bot).size;
        await sendReply({
          embeds: [
            replyEmbed(
              cfg,
              `👥 Membres — ${guild.name}`,
              `• **Total :** \`${guild.memberCount}\`\n• **Humains :** \`${humans}\`\n• **Bots :** \`${bots}\``
            ),
          ],
        });
        return;
      }

      case 'poll': {
        const question = args.join(' ');
        if (!question) return;
        const pollMsg = await sendChannel({
          embeds: [
            replyEmbed(
              cfg,
              '📊 Sondage',
              `**${question}**\n\n✅ Pour : \`0\` · 👎 Contre : \`0\``
            ).setFooter({text: `Proposé par ${message.author.username}`}),
          ],
          components: [
            new ActionRowBuilder<ButtonBuilder>().addComponents(
              new ButtonBuilder().setCustomId('poll:yes').setLabel('Pour (0)').setEmoji('✅').setStyle(ButtonStyle.Success),
              new ButtonBuilder().setCustomId('poll:no').setLabel('Contre (0)').setEmoji('👎').setStyle(ButtonStyle.Danger)
            ),
          ],
        });
        cfg.suggestionVotes[pollMsg.id] = {up: [], down: [], text: question};
        botStorage.saveSoon();
        return;
      }

      case 'suggestion': {
        const text = args.join(' ');
        if (!text) return;
        const sugMsg = await sendChannel({
          embeds: [
            replyEmbed(cfg, '💡 Nouvelle suggestion', text).setFooter({
              text: `Proposée par ${message.author.username}`,
            }),
          ],
          components: [
            new ActionRowBuilder<ButtonBuilder>().addComponents(
              new ButtonBuilder().setCustomId('poll:yes').setLabel('0').setEmoji('✅').setStyle(ButtonStyle.Success),
              new ButtonBuilder().setCustomId('poll:no').setLabel('0').setEmoji('👎').setStyle(ButtonStyle.Secondary)
            ),
          ],
        });
        cfg.suggestionVotes[sugMsg.id] = {up: [], down: [], text};
        botStorage.saveSoon();
        return;
      }

      case 'lbsuggestions': {
        const entries = Object.values(cfg.suggestionVotes)
          .map((s) => ({text: s.text, score: s.up.length - s.down.length, up: s.up.length, down: s.down.length}))
          .sort((a, b) => b.score - a.score)
          .slice(0, 10);
        await sendReply({
          embeds: [
            replyEmbed(
              cfg,
              '🏆 Meilleures suggestions',
              entries.length > 0
                ? entries.map((e, i) => `**${i + 1}.** (+${e.up} / -${e.down}) — ${e.text.slice(0, 80)}`).join('\n')
                : 'Aucune suggestion enregistrée.'
            ),
          ],
        });
        return;
      }

      case 'reminder': {
        if (args.length === 0) {
          const mine = globalDb.reminders.filter((r) => r.userId === message.author.id);
          await sendReply({
            embeds: [
              replyEmbed(
                cfg,
                `⏰ Vos rappels (${mine.length})`,
                mine.length > 0
                  ? mine.map((r) => `• <t:${Math.floor(r.triggerAt / 1000)}:R> — ${r.text}`).join('\n')
                  : `Aucun rappel actif. Exemple : \`${prefix}reminder 2h sortir la pizza\`.`
              ),
            ],
          });
          return;
        }
        const dur = parseDurationMs(args[0]);
        const text = args.slice(1).join(' ');
        if (!dur || !text) {
          await sendReply({embeds: [replyEmbed(cfg, '❌ Usage', `\`${prefix}reminder <durée> <texte>\``)]});
          return;
        }
        const triggerAt = Date.now() + dur;
        globalDb.reminders.push({
          id: crypto.randomUUID().slice(0, 6),
          userId: message.author.id,
          channelId: message.channelId,
          guildId: guild.id,
          text,
          triggerAt,
        });
        botStorage.saveSoon();
        await sendReply({embeds: [replyEmbed(cfg, '⏰ Rappel programmé', `Je vous rappellerai <t:${Math.floor(triggerAt / 1000)}:R> : **${text}**`)]});
        return;
      }

      case 'report': {
        const chId = resolveTargetId(args[0]);
        if (chId && guild.channels.cache.has(chId) && args.length === 1) {
          cfg.reportChannelId = chId;
          botStorage.saveSoon();
          await sendReply({embeds: [replyEmbed(cfg, '🚨 Salon des signalements défini', `Les signalements iront dans <#${chId}>.`)]});
          return;
        }
        if (!cfg.reportChannelId) {
          await sendReply({embeds: [replyEmbed(cfg, '❌ Salon non configuré', `Un admin doit définir \`${prefix}report #salon\`.`)]});
          return;
        }
        const reason = args.join(' ');
        if (!reason) return;
        const ch = await guild.channels.fetch(cfg.reportChannelId).catch(() => null);
        if (ch && ch.isTextBased() && !ch.isDMBased() && 'send' in ch) {
          await ch.send({
            embeds: [replyEmbed(cfg, '🚨 Nouveau signalement', `**Par :** <@${message.author.id}>\n**Salon :** <#${message.channelId}>\n**Contenu :** ${reason}`, 0xdc2626)],
          });
        }
        await sendReply({embeds: [replyEmbed(cfg, '✅ Signalement envoyé', 'Merci, le staff a été averti.')]});
        return;
      }

      case 'pingall': {
        const chId = resolveTargetId(args[0]) || message.channelId;
        const ch = await guild.channels.fetch(chId).catch(() => null);
        if (!ch || !ch.isTextBased() || ch.isDMBased() || !('send' in ch)) return;
        const humans = (await guild.members.fetch()).filter((m) => !m.user.bot).map((m) => `<@${m.id}>`);
        for (let i = 0; i < humans.length; i += 25) {
          const msg = await ch.send(humans.slice(i, i + 25).join(' '));
          setTimeout(() => void msg.delete().catch(() => {}), 1500);
        }
        await sendReply({embeds: [replyEmbed(cfg, '📣 PingAll terminé', `**${humans.length}** membre(s) notifié(s).`)]});
        return;
      }

      case 'invite': {
        const targetGuild = args[0] ? message.client.guilds.cache.get(args[0]) : guild;
        if (!targetGuild) return;
        const textCh = targetGuild.channels.cache.find((c) => c.type === ChannelType.GuildText);
        if (!textCh || !('createInvite' in textCh)) return;
        const inv = await textCh.createInvite({maxAge: 86400, maxUses: 5});
        await sendReply({embeds: [replyEmbed(cfg, '🔗 Invitation générée', inv.url)]});
        return;
      }

      case 'inviteinfo': {
        const code = args[0];
        if (!code) return;
        const inv = await message.client.fetchInvite(code).catch(() => null);
        if (!inv) {
          await sendReply({embeds: [replyEmbed(cfg, '❌ Invitation invalide', 'Impossible de lire cette invitation.')]});
          return;
        }
        await sendReply({
          embeds: [
            replyEmbed(
              cfg,
              `🔗 Invitation — ${inv.guild?.name || 'Serveur'}`,
              `• **Code :** \`${inv.code}\`\n• **Membres :** \`${inv.memberCount ?? '?'}\` (En ligne : \`${inv.presenceCount ?? '?'}\`)\n• **Salon :** ${inv.channel?.name || '—'}`
            ),
          ],
        });
        return;
      }

      case 'variables': {
        await sendReply({
          embeds: [
            replyEmbed(
              cfg,
              '🧩 Variables disponibles',
              '`{user}` — Mention du membre\n`{username}` — Pseudo du membre\n`{tag}` — Tag complet\n`{server}` — Nom du serveur\n`{memberCount}` — Nombre de membres'
            ),
          ],
        });
        return;
      }

      case 'fivem': {
        const target = args[0] || 'Non configuré';
        const isIp = target.includes(':');
        const connectUrl = target.startsWith('cfx.re') ? `https://${target}` : `https://cfx.re/join/${target}`;
        const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
          new ButtonBuilder()
            .setLabel('Se connecter au serveur')
            .setStyle(ButtonStyle.Link)
            .setURL(isIp ? 'https://cfx.re' : connectUrl)
        );
        await sendReply({
          embeds: [
            replyEmbed(
              cfg,
              '🎮 Connexion FiveM',
              `> **Adresse :** \`${target}\`\n> **Commande F8 :** \`connect ${target}\`\n\nCliquez ci-dessous pour lancer FiveM.`
            ),
          ],
          components: [row],
        });
        return;
      }

      // ==================== STATS & CLASSEMENTS ====================
      case 'rank': {
        const target = (await resolveTargetMember(guild, args[0])) || member;
        const eco = botStorage.getMember(guild.id, target.id);
        const sorted = Object.entries(cfg.members).sort(([, a], [, b]) => b.level * 1000 + b.xp - (a.level * 1000 + a.xp));
        const rankPos = Math.max(1, sorted.findIndex(([id]) => id === target.id) + 1);
        const png = await renderRankCard({
          theme: cfg.cardTheme,
          displayName: target.displayName,
          username: target.user.username,
          level: eco.level,
          xp: eco.xp,
          nextXp: eco.level * 120,
          rank: rankPos,
          messagesCount: eco.messagesCount,
          voiceMinutes: eco.voiceMinutes,
          serverName: guild.name,
          avatarUrl: target.user.displayAvatarURL({size: 256}),
        });
        await sendReply({files: [new AttachmentBuilder(png, {name: 'rank.png'})]});
        return;
      }

      case 'stats': {
        const id = resolveTargetId(args[0]) || message.author.id;
        const eco = botStorage.getMember(guild.id, id);
        await sendReply({
          embeds: [
            replyEmbed(
              cfg,
              `📊 Statistiques d’activité`,
              [
                `**Membre :** <@${id}>`,
                `• **Messages totaux :** \`${eco.messagesCount}\``,
                `• **Temps vocal total :** \`${eco.voiceMinutes} min\``,
                `• **Niveau :** \`${eco.level}\` (\`${eco.xp} XP\`)`,
                `• **Invitations réelles :** \`${eco.invitesReal}\``,
              ].join('\n')
            ),
          ],
        });
        return;
      }

      case 'classement': {
        const mode = args[0]?.toLowerCase() || 'vocal';
        const entries = Object.entries(cfg.members)
          .filter(([id]) => {
            const m = guild.members.cache.get(id);
            return !m || !m.roles.cache.some((r) => cfg.lbHiddenRoles.includes(r.id));
          })
          .sort(([, a], [, b]) => {
            if (mode === 'messages' || mode === 'msg') return b.messagesCount - a.messagesCount;
            if (mode === 'coins') return b.pocket + b.bank - (a.pocket + a.bank);
            return b.voiceMinutes - a.voiceMinutes;
          })
          .slice(0, 20);
        const medals = ['🥇', '🥈', '🥉'];
        const lines = entries.map(([id, p], i) => {
          const prefixIcon = medals[i] || `**${i + 1}.**`;
          const val =
            mode === 'messages' || mode === 'msg'
              ? `${p.messagesCount} msg`
              : mode === 'coins'
                ? `${(p.pocket + p.bank).toLocaleString('fr-FR')} coins`
                : `${p.voiceMinutes} min`;
          return `${prefixIcon} <@${id}> — \`${val}\``;
        });
        await sendReply({
          embeds: [
            replyEmbed(
              cfg,
              `🏆 Classement ${mode === 'messages' ? 'Messages' : mode === 'coins' ? 'Richesse' : 'Vocal'}`,
              lines.length > 0 ? lines.join('\n') : 'Aucune donnée enregistrée.'
            ),
          ],
        });
        return;
      }

      case 'niv': {
        const entries = Object.entries(cfg.members)
          .sort(([, a], [, b]) => b.level * 10000 + b.xp - (a.level * 10000 + a.xp))
          .slice(0, 15);
        await sendReply({
          embeds: [
            replyEmbed(
              cfg,
              '📈 Classement des Niveaux',
              entries.length > 0
                ? entries.map(([id, p], i) => `**${i + 1}.** <@${id}> — Niveau **${p.level}** (${p.xp} XP)`).join('\n')
                : 'Aucune donnée.'
            ),
          ],
        });
        return;
      }

      case 'niveaux': {
        await sendReply({
          embeds: [
            replyEmbed(
              cfg,
              '⚙️ Système de Niveaux',
              `• **Gain par message :** \`12 XP\`\n• **Seuil de palier :** \`Niveau × 120 XP\`\n• **AutoRank actifs :** \`${cfg.autoRankRules.length} règle(s)\``
            ),
          ],
        });
        return;
      }

      case 'serverstats': {
        const members = await guild.members.fetch();
        const bots = members.filter((m) => m.user.bot).size;
        const online = members.filter((m) => m.presence && m.presence.status !== 'offline').size;
        const inVoice = members.filter((m) => Boolean(m.voice.channelId)).size;
        await sendReply({
          embeds: [
            replyEmbed(
              cfg,
              `📊 Statistiques — ${guild.name}`,
              [
                `• **Membres :** \`${guild.memberCount}\` (Bots : \`${bots}\`)`,
                `• **En ligne :** \`${online}\``,
                `• **En vocal :** \`${inVoice}\``,
                `• **Boosts :** \`${guild.premiumSubscriptionCount || 0}\``,
              ].join('\n')
            ),
          ],
        });
        return;
      }

      case 'compteurs': {
        if (cfg.counterChannelIds.length > 0) {
          for (const id of cfg.counterChannelIds) {
            await guild.channels.delete(id).catch(() => {});
          }
          cfg.counterChannelIds = [];
          botStorage.saveSoon();
          await sendReply({embeds: [replyEmbed(cfg, '🔢 Compteurs supprimés', 'Les salons compteurs ont été retirés.')]});
          return;
        }
        const ch1 = await guild.channels.create({
          name: `👥 Membres : ${guild.memberCount}`,
          type: ChannelType.GuildVoice,
          permissionOverwrites: [{id: guild.id, deny: [PermissionsBitField.Flags.Connect]}],
        });
        const ch2 = await guild.channels.create({
          name: `💎 Boosts : ${guild.premiumSubscriptionCount || 0}`,
          type: ChannelType.GuildVoice,
          permissionOverwrites: [{id: guild.id, deny: [PermissionsBitField.Flags.Connect]}],
        });
        cfg.counterChannelIds = [ch1.id, ch2.id];
        botStorage.saveSoon();
        await sendReply({embeds: [replyEmbed(cfg, '🔢 Compteurs créés', `<#${ch1.id}> et <#${ch2.id}> créés.`)]});
        return;
      }

      case 'live': {
        if (cfg.liveBoardCategoryId) {
          await guild.channels.delete(cfg.liveVoiceChannelId || '').catch(() => {});
          await guild.channels.delete(cfg.liveMessagesChannelId || '').catch(() => {});
          await guild.channels.delete(cfg.liveBoardCategoryId).catch(() => {});
          cfg.liveBoardCategoryId = null;
          cfg.liveVoiceChannelId = null;
          cfg.liveMessagesChannelId = null;
          botStorage.saveSoon();
          await sendReply({embeds: [replyEmbed(cfg, '🏆 Leaderboards Live supprimés', 'Catégorie et salons retirés.')]});
          return;
        }
        const cat = await guild.channels.create({name: '🏆 Leaderboards', type: ChannelType.GuildCategory});
        const vCh = await guild.channels.create({
          name: 'top-voc',
          type: ChannelType.GuildText,
          parent: cat.id,
          permissionOverwrites: [{id: guild.id, deny: [PermissionsBitField.Flags.SendMessages]}],
        });
        const mCh = await guild.channels.create({
          name: 'top-msg',
          type: ChannelType.GuildText,
          parent: cat.id,
          permissionOverwrites: [{id: guild.id, deny: [PermissionsBitField.Flags.SendMessages]}],
        });
        cfg.liveBoardCategoryId = cat.id;
        cfg.liveVoiceChannelId = vCh.id;
        cfg.liveMessagesChannelId = mCh.id;
        botStorage.saveSoon();
        await sendReply({embeds: [replyEmbed(cfg, '🏆 Leaderboards Live créés', `Salons <#${vCh.id}> et <#${mCh.id}> prêts.`)]});
        return;
      }

      case 'lbhide': {
        const role = await resolveTargetRole(guild, args[0]);
        if (!role) {
          await sendReply({
            embeds: [replyEmbed(cfg, '🙈 Rôles exclus du classement', cfg.lbHiddenRoles.map((id) => `<@&${id}>`).join(', ') || 'Aucun')],
          });
          return;
        }
        if (cfg.lbHiddenRoles.includes(role.id)) {
          cfg.lbHiddenRoles = cfg.lbHiddenRoles.filter((x) => x !== role.id);
        } else {
          cfg.lbHiddenRoles.push(role.id);
        }
        botStorage.saveSoon();
        await sendReply({embeds: [replyEmbed(cfg, '✅ Classement mis à jour', `Rôle <@&${role.id}> basculé.`)]});
        return;
      }

      case 'lbreset': {
        if (args[0]?.toLowerCase() === 'all') {
          for (const m of Object.values(cfg.members)) {
            m.messagesCount = 0;
            m.voiceMinutes = 0;
          }
          botStorage.saveSoon();
          await sendReply({embeds: [replyEmbed(cfg, '♻️ Compteurs réinitialisés', 'Tous les compteurs vocal/messages du serveur sont à 0.')]});
          return;
        }
        const id = resolveTargetId(args[0]);
        if (id) {
          const eco = botStorage.getMember(guild.id, id);
          eco.messagesCount = 0;
          eco.voiceMinutes = 0;
          botStorage.saveSoon();
          await sendReply({embeds: [replyEmbed(cfg, '♻️ Compteur réinitialisé', `Compteurs de <@${id}> remis à 0.`)]});
        }
        return;
      }

      case 'lbweekly': {
        cfg.lbWeeklyEnabled = args[0] ? args[0].toLowerCase() === 'on' : !cfg.lbWeeklyEnabled;
        botStorage.saveSoon();
        await sendReply({embeds: [replyEmbed(cfg, '📅 Reset hebdomadaire', `Statut : **${cfg.lbWeeklyEnabled ? 'Activé' : 'Désactivé'}**.`)]});
        return;
      }

      case 'invites': {
        const id = resolveTargetId(args[0]) || message.author.id;
        const eco = botStorage.getMember(guild.id, id);
        await sendReply({
          embeds: [
            replyEmbed(
              cfg,
              '📨 Invitations',
              `<@${id}> possède **${eco.invitesReal}** invitation(s) réelles (*${eco.invitesJoined} entrées · ${eco.invitesLeft} départs*).`
            ),
          ],
        });
        return;
      }

      case 'invitelb': {
        const entries = Object.entries(cfg.members)
          .sort(([, a], [, b]) => b.invitesReal - a.invitesReal)
          .slice(0, 15);
        await sendReply({
          embeds: [
            replyEmbed(
              cfg,
              '🏆 Classement des Invitations',
              entries.map(([id, m], i) => `**${i + 1}.** <@${id}> — \`${m.invitesReal}\` invites`).join('\n') || 'Aucune donnée.'
            ),
          ],
        });
        return;
      }

      case 'invitelog': {
        if (args[0]?.toLowerCase() === 'off') {
          cfg.inviteLogChannelId = null;
        } else {
          const chId = resolveTargetId(args[0]) || message.channelId;
          cfg.inviteLogChannelId = chId;
        }
        botStorage.saveSoon();
        await sendReply({
          embeds: [replyEmbed(cfg, '📨 Logs d’invitations', cfg.inviteLogChannelId ? `Salon défini sur <#${cfg.inviteLogChannelId}>.` : 'Logs désactivés.')],
        });
        return;
      }

      case 'invitesroles': {
        const sub = args[0]?.toLowerCase();
        if (sub === 'add') {
          const nb = Number.parseInt(args[1] || '', 10);
          const role = await resolveTargetRole(guild, args[2]);
          if (Number.isFinite(nb) && nb > 0 && role) {
            cfg.inviteRewards.push({invites: nb, roleId: role.id});
            botStorage.saveSoon();
          }
        } else if (sub === 'del') {
          const nb = Number.parseInt(args[1] || '', 10);
          cfg.inviteRewards = cfg.inviteRewards.filter((r) => r.invites !== nb);
          botStorage.saveSoon();
        }
        await sendReply({
          embeds: [
            replyEmbed(
              cfg,
              '🎁 Rôles récompenses d’invitations',
              cfg.inviteRewards.map((r) => `• **${r.invites} invites** → <@&${r.roleId}>`).join('\n') || 'Aucune récompense configurée.'
            ),
          ],
        });
        return;
      }

      case 'inviteevent': {
        await sendReply({
          embeds: [
            replyEmbed(
              cfg,
              '🎉 Concours d’invitations',
              `Classement en cours suivi via \`${prefix}invitelb\`. Utilisez \`${prefix}invitereset\` pour démarrer une nouvelle édition.`
            ),
          ],
        });
        return;
      }

      case 'invitereset': {
        for (const m of Object.values(cfg.members)) {
          m.invitesReal = 0;
          m.invitesJoined = 0;
          m.invitesLeft = 0;
        }
        botStorage.saveSoon();
        await sendReply({embeds: [replyEmbed(cfg, '♻️ Invitations réinitialisées', 'Toutes les invitations du serveur sont à 0.')]});
        return;
      }

      // ==================== TICKETS & VOICEMASTER ====================
      case 'setup': {
        await ensureAllTicketCategories(guild, cfg);
        const targetChId = resolveTargetId(args[0]) || message.channelId;
        const targetCh = await guild.channels.fetch(targetChId).catch(() => null);
        const panel = buildTicketPanel(guild);
        if (targetCh && targetCh.isTextBased() && !targetCh.isDMBased() && 'send' in targetCh) {
          await targetCh.send(panel);
          if (targetCh.id !== message.channelId) {
            await sendReply({
              embeds: [
                replyEmbed(
                  cfg,
                  '🎫 Panneau Tickets publié',
                  `Les 6 catégories Discord ont été vérifiées/créées et le panneau a été posté dans <#${targetCh.id}>.`
                ),
              ],
            });
          }
        } else {
          await sendChannel(panel);
        }
        return;
      }

      case 'close': {
        const ticket = cfg.activeTickets[message.channelId];
        if (!ticket && (!('name' in message.channel) || !message.channel.name?.startsWith('ticket-'))) {
          await sendReply({embeds: [replyEmbed(cfg, '❌ Salon non reconnu', 'Cette commande doit être exécutée dans un ticket.')]});
          return;
        }
        delete cfg.activeTickets[message.channelId];
        botStorage.saveSoon();
        await sendReply({embeds: [replyEmbed(cfg, '🔒 Fermeture du ticket', 'Archivage et suppression du salon dans 3 secondes...')]});
        setTimeout(() => void message.channel.delete().catch(() => {}), 3000);
        return;
      }

      case 'modmail': {
        const mode = args[0]?.toLowerCase();
        cfg.modmailEnabled = mode ? mode === 'on' : !cfg.modmailEnabled;
        botStorage.saveSoon();
        await sendReply({embeds: [replyEmbed(cfg, '📬 ModMail', `Statut : **${cfg.modmailEnabled ? 'Activé' : 'Désactivé'}**.`)]});
        return;
      }

      case 'openmodmail': {
        const target = await resolveTargetMember(guild, args[0]);
        if (!target) return;
        const ch = await guild.channels.create({
          name: `modmail-${target.user.username}`.slice(0, 90),
          type: ChannelType.GuildText,
          permissionOverwrites: [
            {id: guild.id, deny: [PermissionsBitField.Flags.ViewChannel]},
            {id: target.id, allow: [PermissionsBitField.Flags.ViewChannel, PermissionsBitField.Flags.SendMessages]},
          ],
        });
        await ch.send({embeds: [replyEmbed(cfg, '📬 Ticket ModMail ouvert', `Discussion ouverte avec <@${target.id}>.`)]});
        await sendReply({embeds: [replyEmbed(cfg, '✅ ModMail créé', `Salon <#${ch.id}> ouvert.`)]});
        return;
      }

      case 'panneau': {
        const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
          new ButtonBuilder().setCustomId('vm:lock').setLabel('Verrouiller').setEmoji('🔒').setStyle(ButtonStyle.Secondary),
          new ButtonBuilder().setCustomId('vm:unlock').setLabel('Déverrouiller').setEmoji('🔓').setStyle(ButtonStyle.Success),
          new ButtonBuilder().setCustomId('vm:rename').setLabel('Renommer').setEmoji('✏️').setStyle(ButtonStyle.Primary),
          new ButtonBuilder().setCustomId('vm:limit').setLabel('Limite').setEmoji('👥').setStyle(ButtonStyle.Secondary)
        );
        await sendReply({
          embeds: [
            replyEmbed(
              cfg,
              '🔊 Panneau Voicemaster',
              'Gérez votre salon vocal temporaire avec les boutons ci-dessous.'
            ),
          ],
          components: [row],
        });
        return;
      }

      case 'vmsetup': {
        let chId = resolveTargetId(args[0]);
        if (!chId) {
          const created = await guild.channels.create({name: '➕ Créer un vocal', type: ChannelType.GuildVoice});
          chId = created.id;
        }
        cfg.voicemasterGeneratorId = chId;
        botStorage.saveSoon();
        await sendReply({embeds: [replyEmbed(cfg, '🔊 Voicemaster configuré', `Salon générateur : <#${chId}>.`)]});
        return;
      }

      case 'vocinfo': {
        const channels = Array.from(guild.channels.cache.values()).filter(
          (c) => c.isVoiceBased() && c.members.size > 0
        );
        await sendReply({
          embeds: [
            replyEmbed(
              cfg,
              `🔊 Activité vocale (${channels.length} salon(s) actif(s))`,
              channels.length > 0
                ? channels
                    .map((c) => `• <#${c.id}> : **${c.isVoiceBased() ? c.members.size : 0}** membre(s)`)
                    .join('\n')
                : 'Personne n’est actuellement en vocal.'
            ),
          ],
        });
        return;
      }

      case 'find': {
        const target = await resolveTargetMember(guild, args[0]);
        if (!target) return;
        await sendReply({
          embeds: [
            replyEmbed(
              cfg,
              '🔍 Recherche vocale',
              target.voice.channel
                ? `<@${target.id}> est dans <#${target.voice.channelId}>.`
                : `<@${target.id}> n’est dans aucun salon vocal.`
            ),
          ],
        });
        return;
      }

      case 'mv': {
        const target = await resolveTargetMember(guild, args[0]);
        if (!target || !target.voice.channel || !member.voice.channel) {
          await sendReply({embeds: [replyEmbed(cfg, '❌ Vocal requis', 'Vous et le membre devez être en vocal.')]});
          return;
        }
        await target.voice.setChannel(member.voice.channel);
        await sendReply({embeds: [replyEmbed(cfg, '✅ Membre déplacé', `<@${target.id}> a rejoint votre salon vocal.`)]});
        return;
      }

      case 'join': {
        if (args[0]?.toLowerCase() === 'settings') {
          await sendReply(buildConfigPanel(guild, 'logs_welcome'));
          return;
        }
        const target = await resolveTargetMember(guild, args[0]);
        if (!target || !target.voice.channel || !member.voice.channel) return;
        await member.voice.setChannel(target.voice.channel);
        await sendReply({embeds: [replyEmbed(cfg, '✅ Déplacement', `Vous avez rejoint <#${target.voice.channelId}>.`)]});
        return;
      }

      case 'bringall': {
        const destId = resolveTargetId(args[0]) || member.voice.channelId;
        if (!destId) return;
        let moved = 0;
        for (const m of guild.members.cache.values()) {
          if (m.voice.channelId && m.voice.channelId !== destId) {
            await m.voice.setChannel(destId).catch(() => {});
            moved += 1;
          }
        }
        await sendReply({embeds: [replyEmbed(cfg, '🔊 BringAll terminé', `**${moved}** membre(s) déplacé(s) vers <#${destId}>.`)]});
        return;
      }

      case 'bringcc':
      case 'voicemove': {
        const fromId = resolveTargetId(args[0]);
        const toId = resolveTargetId(args[1]);
        if (!fromId || !toId) return;
        let moved = 0;
        for (const m of guild.members.cache.values()) {
          if (m.voice.channelId === fromId || m.voice.channel?.parentId === fromId) {
            await m.voice.setChannel(toId).catch(() => {});
            moved += 1;
          }
        }
        await sendReply({embeds: [replyEmbed(cfg, '🔊 Déplacement vocal', `**${moved}** membre(s) déplacé(s).`)]});
        return;
      }

      case 'cleanup': {
        const chId = resolveTargetId(args[0]) || member.voice.channelId;
        if (!chId) return;
        const ch = await guild.channels.fetch(chId).catch(() => null);
        if (!ch || !ch.isVoiceBased()) return;
        let disconnected = 0;
        for (const m of ch.members.values()) {
          await m.voice.disconnect().catch(() => {});
          disconnected += 1;
        }
        await sendReply({embeds: [replyEmbed(cfg, '🧹 Vocal vidé', `**${disconnected}** membre(s) déconnecté(s).`)]});
        return;
      }

      case 'vmperm': {
        const role = await resolveTargetRole(guild, args[0]);
        if (!role) return;
        cfg.voicemasterPermRoleId = role.id;
        botStorage.saveSoon();
        await sendReply({embeds: [replyEmbed(cfg, '✅ Permission Voicemaster', `<@&${role.id}> autorisé pour \`.mv\` et \`.join\`.`)]});
        return;
      }

      // ==================== ÉCONOMIE & MÉTIERS ====================
      case 'balance': {
        const target = (await resolveTargetMember(guild, args[0])) || member;
        const eco = botStorage.getMember(guild.id, target.id);
        const png = await renderBalanceCard({
          theme: cfg.cardTheme,
          displayName: target.displayName,
          username: target.user.username,
          pocket: eco.pocket,
          bank: eco.bank,
          bankLimit: eco.bankLimit,
          livret: eco.livret,
          job: eco.job,
          rep: eco.rep,
          avatarUrl: target.user.displayAvatarURL({size: 256}),
        });
        await sendReply({files: [new AttachmentBuilder(png, {name: 'balance.png'})]});
        return;
      }

      case 'profil': {
        const target = (await resolveTargetMember(guild, args[0])) || member;
        const eco = botStorage.getMember(guild.id, target.id);
        await sendReply({
          embeds: [
            replyEmbed(
              cfg,
              `🪪 Profil de ${target.displayName}`,
              [
                `• **Poche :** \`${eco.pocket.toLocaleString('fr-FR')} coins\``,
                `• **Banque :** \`${eco.bank.toLocaleString('fr-FR')} / ${eco.bankLimit.toLocaleString('fr-FR')}\``,
                `• **Niveau :** \`${eco.level}\` (\`${eco.xp} XP\`) · **Réputation :** \`${eco.rep}\``,
                `• **Métier :** ${eco.job || 'Aucun'} · **Entreprise :** ${eco.entrepriseName || 'Aucune'}`,
                `• **Cartes :** \`${eco.cards.length}\` · **Crypto :** \`${eco.cryptoWallet.toFixed(2)}\``,
              ].join('\n')
            ).setThumbnail(target.user.displayAvatarURL({size: 256})),
          ],
        });
        return;
      }

      case 'daily': {
        const eco = botStorage.getMember(guild.id, message.author.id);
        const wait = checkCooldown(eco.cooldowns, 'daily', 24 * 60 * 60 * 1000);
        if (wait > 0) {
          await sendReply({embeds: [replyEmbed(cfg, '⏳ Patience', `Revenez dans **${Math.ceil(wait / 3_600_000)}h**.`)]});
          return;
        }
        const reward = 500 + Math.floor(Math.random() * 350);
        eco.pocket += reward;
        botStorage.saveSoon();
        await sendReply({embeds: [replyEmbed(cfg, '🎁 Récompense quotidienne', `Vous avez reçu **+${reward} coins** !`)]});
        return;
      }

      case 'work': {
        const eco = botStorage.getMember(guild.id, message.author.id);
        const wait = checkCooldown(eco.cooldowns, 'work', 30 * 60 * 1000);
        if (wait > 0) {
          await sendReply({embeds: [replyEmbed(cfg, '⏳ Patience', `Disponible dans **${Math.ceil(wait / 60_000)} min**.`)]});
          return;
        }
        const gain = 180 + Math.floor(Math.random() * 220);
        eco.pocket += gain;
        botStorage.saveSoon();
        await sendReply({embeds: [replyEmbed(cfg, '💼 Travail terminé', `Vous avez gagné **+${gain} coins**.`)]});
        return;
      }

      case 'slut': {
        const eco = botStorage.getMember(guild.id, message.author.id);
        const wait = checkCooldown(eco.cooldowns, 'slut', 20 * 60 * 1000);
        if (wait > 0) {
          await sendReply({embeds: [replyEmbed(cfg, '⏳ Patience', `Disponible dans **${Math.ceil(wait / 60_000)} min**.`)]});
          return;
        }
        if (Math.random() < 0.6) {
          const gain = 250 + Math.floor(Math.random() * 450);
          eco.pocket += gain;
          botStorage.saveSoon();
          await sendReply({embeds: [replyEmbed(cfg, '💸 Coup réussi', `Vous empochez **+${gain} coins** !`)]});
        } else {
          const fine = Math.min(eco.pocket, 200);
          eco.pocket -= fine;
          botStorage.saveSoon();
          await sendReply({embeds: [replyEmbed(cfg, '🚨 Amende', `Vous perdez **-${fine} coins** !`, 0xdc2626)]});
        }
        return;
      }

      case 'deposit': {
        const eco = botStorage.getMember(guild.id, message.author.id);
        const amt = parseAmount(args[0], eco.pocket);
        if (!amt) return;
        const space = Math.max(0, eco.bankLimit - eco.bank);
        const finalAmt = Math.min(amt, eco.pocket, space);
        eco.pocket -= finalAmt;
        eco.bank += finalAmt;
        botStorage.saveSoon();
        await sendReply({embeds: [replyEmbed(cfg, '🏦 Dépôt effectué', `**${finalAmt.toLocaleString('fr-FR')} coins** déposés en banque.`)]});
        return;
      }

      case 'withdraw': {
        const eco = botStorage.getMember(guild.id, message.author.id);
        const amt = parseAmount(args[0], eco.bank);
        if (!amt) return;
        const finalAmt = Math.min(amt, eco.bank);
        eco.bank -= finalAmt;
        eco.pocket += finalAmt;
        botStorage.saveSoon();
        await sendReply({embeds: [replyEmbed(cfg, '💵 Retrait effectué', `**${finalAmt.toLocaleString('fr-FR')} coins** retirés de votre banque.`)]});
        return;
      }

      case 'bankupgrade': {
        const eco = botStorage.getMember(guild.id, message.author.id);
        const cost = Math.round(eco.bankLimit * 0.4);
        if (eco.pocket + eco.bank < cost) {
          await sendReply({embeds: [replyEmbed(cfg, '❌ Fonds insuffisants', `Coût de l’extension : **${cost.toLocaleString('fr-FR')} coins**.`)]});
          return;
        }
        if (eco.pocket >= cost) eco.pocket -= cost;
        else {
          const rem = cost - eco.pocket;
          eco.pocket = 0;
          eco.bank -= rem;
        }
        eco.bankLimit *= 2;
        botStorage.saveSoon();
        await sendReply({embeds: [replyEmbed(cfg, '🏦 Banque agrandie', `Nouvelle capacité : **${eco.bankLimit.toLocaleString('fr-FR')} coins**.`)]});
        return;
      }

      case 'livret': {
        const eco = botStorage.getMember(guild.id, message.author.id);
        const sub = args[0]?.toLowerCase();
        if (sub === 'dep') {
          const amt = parseAmount(args[1], eco.pocket);
          if (amt && amt <= eco.pocket) {
            eco.pocket -= amt;
            eco.livret += amt;
            botStorage.saveSoon();
          }
        } else if (sub === 'with') {
          const amt = parseAmount(args[1], eco.livret);
          if (amt && amt <= eco.livret) {
            eco.livret -= amt;
            eco.pocket += amt;
            botStorage.saveSoon();
          }
        }
        await sendReply({
          embeds: [
            replyEmbed(
              cfg,
              '📘 Livret d’épargne (+3 % / jour)',
              `Solde actuel : **${eco.livret.toLocaleString('fr-FR')} coins**.\nCommandes : \`${prefix}livret dep <montant|all>\` · \`${prefix}livret with <montant|all>\``
            ),
          ],
        });
        return;
      }

      case 'pay': {
        const target = await resolveTargetMember(guild, args[0]);
        const sender = botStorage.getMember(guild.id, message.author.id);
        const amt = parseAmount(args[1], sender.pocket);
        if (!target || !amt || amt > sender.pocket || target.id === message.author.id) return;
        const receiver = botStorage.getMember(guild.id, target.id);
        sender.pocket -= amt;
        receiver.pocket += amt;
        botStorage.saveSoon();
        await sendReply({embeds: [replyEmbed(cfg, '🤝 Virement effectué', `<@${message.author.id}> a donné **${amt.toLocaleString('fr-FR')} coins** à <@${target.id}>.`)]});
        return;
      }

      case 'rep': {
        const target = await resolveTargetMember(guild, args[0]);
        if (!target || target.id === message.author.id) return;
        const sender = botStorage.getMember(guild.id, message.author.id);
        const wait = checkCooldown(sender.cooldowns, 'rep', 12 * 60 * 60 * 1000);
        if (wait > 0) {
          await sendReply({embeds: [replyEmbed(cfg, '⏳ Patience', `Disponible dans **${Math.ceil(wait / 3_600_000)}h**.`)]});
          return;
        }
        const rec = botStorage.getMember(guild.id, target.id);
        rec.rep += 1;
        botStorage.saveSoon();
        await sendReply({embeds: [replyEmbed(cfg, '⭐ Réputation donnée', `<@${target.id}> a maintenant **${rec.rep}** point(s) de réputation.`)]});
        return;
      }

      case 'xp': {
        const target = (await resolveTargetMember(guild, args[0])) || member;
        const eco = botStorage.getMember(guild.id, target.id);
        await sendReply({
          embeds: [replyEmbed(cfg, `✨ XP — ${target.displayName}`, `Niveau **${eco.level}** · \`${eco.xp} / ${eco.level * 120} XP\``)],
        });
        return;
      }

      case 'badges': {
        const target = (await resolveTargetMember(guild, args[0])) || member;
        const eco = botStorage.getMember(guild.id, target.id);
        const autoBadges: string[] = [];
        if (eco.level >= 5) autoBadges.push('🌟 Vétéran');
        if (eco.pocket + eco.bank >= 10000) autoBadges.push('💰 Millionnaire en devenir');
        if (eco.messagesCount >= 100) autoBadges.push('💬 Bavard');
        if (eco.cards.length >= 3) autoBadges.push('🃏 Collectionneur');
        const all = [...new Set([...eco.badges, ...autoBadges])];
        await sendReply({
          embeds: [replyEmbed(cfg, `🏅 Badges de ${target.displayName}`, all.length > 0 ? all.join('\n') : 'Aucun badge débloqué pour le moment.')],
        });
        return;
      }

      case 'cooldown': {
        const eco = botStorage.getMember(guild.id, message.author.id);
        const now = Date.now();
        const active = Object.entries(eco.cooldowns)
          .filter(([, until]) => until > now)
          .map(([k, until]) => `• \`${k}\` → prêt <t:${Math.floor(until / 1000)}:R>`);
        await sendReply({
          embeds: [replyEmbed(cfg, '⏳ Cooldowns actifs', active.length > 0 ? active.join('\n') : 'Toutes vos commandes sont disponibles.')],
        });
        return;
      }

      case 'tutoriel': {
        await sendReply({
          embeds: [
            replyEmbed(
              cfg,
              '🎓 Tutoriel Économie',
              [
                `1. Récupérez \`${prefix}daily\` et \`${prefix}work\` pour démarrer.`,
                `2. Déposez vos gains en sécurité avec \`${prefix}deposit all\`.`,
                `3. Achetez des bâtiments (\`${prefix}batiment\`) ou de la crypto (\`${prefix}crypto\`).`,
                `4. Rejoignez un métier (\`${prefix}job\`) ou fondez une équipe (\`${prefix}tcreate\`).`,
              ].join('\n')
            ),
          ],
        });
        return;
      }

      case 'shop': {
        const lines = Object.entries(SHOP_ITEMS).map(
          ([id, item]) => `• **${item.name}** (\`${id}\`) — \`${item.price} coins\` · ${item.desc}`
        );
        await sendReply({
          embeds: [replyEmbed(cfg, '🛒 Boutique du serveur', `${lines.join('\n')}\n\nAcheter : \`${prefix}buy <item> [qté]\``)],
        });
        return;
      }

      case 'buy': {
        const key = args[0]?.toLowerCase();
        const qty = Math.max(1, Number.parseInt(args[1] || '1', 10) || 1);
        const eco = botStorage.getMember(guild.id, message.author.id);
        const item = key ? SHOP_ITEMS[key] || BLACK_MARKET_ITEMS[key] : null;
        if (!item || !key) {
          await sendReply({embeds: [replyEmbed(cfg, '❌ Article introuvable', `Consultez \`${prefix}shop\` ou \`${prefix}shopillegal\`.`)]});
          return;
        }
        const cost = item.price * qty;
        if (eco.pocket < cost) {
          await sendReply({embeds: [replyEmbed(cfg, '❌ Poche insuffisante', `Coût : **${cost} coins** (poche : ${eco.pocket}).`)]});
          return;
        }
        eco.pocket -= cost;
        eco.inventory[key] = (eco.inventory[key] || 0) + qty;
        botStorage.saveSoon();
        await sendReply({embeds: [replyEmbed(cfg, '🛍️ Achat réussi', `Vous avez acheté **${qty}× ${item.name}** pour **${cost} coins**.`)]});
        return;
      }

      case 'inventory': {
        const target = (await resolveTargetMember(guild, args[0])) || member;
        const eco = botStorage.getMember(guild.id, target.id);
        const lines = Object.entries(eco.inventory)
          .filter(([, q]) => q > 0)
          .map(([k, q]) => `• **${SHOP_ITEMS[k]?.name || BLACK_MARKET_ITEMS[k]?.name || k}** : \`${q}\``);
        await sendReply({
          embeds: [replyEmbed(cfg, `🎒 Inventaire de ${target.displayName}`, lines.length > 0 ? lines.join('\n') : 'Inventaire vide.')],
        });
        return;
      }

      case 'trade': {
        const target = await resolveTargetMember(guild, args[0]);
        const item = args[1]?.toLowerCase();
        if (!target || !item) return;
        const sender = botStorage.getMember(guild.id, message.author.id);
        if (!sender.inventory[item]) return;
        const receiver = botStorage.getMember(guild.id, target.id);
        sender.inventory[item] -= 1;
        receiver.inventory[item] = (receiver.inventory[item] || 0) + 1;
        botStorage.saveSoon();
        await sendReply({embeds: [replyEmbed(cfg, '🤝 Échange réussi', `1× \`${item}\` envoyé à <@${target.id}>.`)]});
        return;
      }

      case 'batiment': {
        const eco = botStorage.getMember(guild.id, message.author.id);
        const sub = args[0]?.toLowerCase();
        const key = args[1]?.toLowerCase();
        if (sub === 'buy' && key && BUILDINGS_CATALOG[key]) {
          const b = BUILDINGS_CATALOG[key];
          if (eco.pocket < b.price) {
            await sendReply({embeds: [replyEmbed(cfg, '❌ Fonds insuffisants', `Prix : **${b.price} coins**.`)]});
            return;
          }
          eco.pocket -= b.price;
          eco.buildings[key] = (eco.buildings[key] || 0) + 1;
          botStorage.saveSoon();
          await sendReply({embeds: [replyEmbed(cfg, '🏗️ Bâtiment acheté', `Vous possédez maintenant **${eco.buildings[key]}× ${b.name}**.`)]});
          return;
        }
        if (sub === 'collect') {
          const wait = checkCooldown(eco.cooldowns, 'batiment', 60 * 60 * 1000);
          if (wait > 0) {
            await sendReply({embeds: [replyEmbed(cfg, '⏳ Revenus en cours', `Collecte prête dans **${Math.ceil(wait / 60_000)} min**.`)]});
            return;
          }
          let total = 0;
          for (const [k, qty] of Object.entries(eco.buildings)) {
            total += (BUILDINGS_CATALOG[k]?.income || 0) * qty;
          }
          eco.pocket += total;
          botStorage.saveSoon();
          await sendReply({embeds: [replyEmbed(cfg, '💰 Loyers collectés', `Vous avez encaissé **+${total} coins**.`)]});
          return;
        }
        const owned = Object.entries(BUILDINGS_CATALOG)
          .map(([k, b]) => `• **${b.name}** (\`${k}\`) : \`${eco.buildings[k] || 0}\` · Prix \`${b.price}\` · Revenu \`+${b.income}/h\``)
          .join('\n');
        await sendReply({embeds: [replyEmbed(cfg, '🏘️ Vos Bâtiments', `${owned}\n\n\`${prefix}batiment buy <nom>\` · \`${prefix}batiment collect\``)]});
        return;
      }

      case 'tycoon': {
        const eco = botStorage.getMember(guild.id, message.author.id);
        const sub = args[0]?.toLowerCase();
        const key = args[1]?.toLowerCase();
        if (sub === 'buy' && key && TYCOON_CATALOG[key]) {
          const n = Math.max(1, Number.parseInt(args[2] || '1', 10) || 1);
          const cost = TYCOON_CATALOG[key].price * n;
          if (eco.pocket < cost) return;
          eco.pocket -= cost;
          eco.tycoon[key] = (eco.tycoon[key] || 0) + n;
          botStorage.saveSoon();
          await sendReply({embeds: [replyEmbed(cfg, '🏢 Actif acquis', `${n}× **${TYCOON_CATALOG[key].name}** ajouté à votre empire.`)]});
          return;
        }
        if (sub === 'collect') {
          let total = 0;
          for (const [k, q] of Object.entries(eco.tycoon)) {
            total += (TYCOON_CATALOG[k]?.income || 0) * q;
          }
          eco.pocket += total;
          botStorage.saveSoon();
          await sendReply({embeds: [replyEmbed(cfg, '💎 Dividendes Tycoon', `**+${total} coins** encaissés.`)]});
          return;
        }
        await sendReply({
          embeds: [
            replyEmbed(
              cfg,
              '🏢 Empire Tycoon',
              Object.entries(TYCOON_CATALOG)
                .map(([k, a]) => `• **${a.name}** (\`${k}\`) : \`${eco.tycoon[k] || 0}\` · Prix \`${a.price}\` · \`+${a.income}/collect\``)
                .join('\n')
            ),
          ],
        });
        return;
      }

      case 'crypto': {
        const eco = botStorage.getMember(guild.id, message.author.id);
        const price = globalDb.cryptoPrice;
        const sub = args[0]?.toLowerCase();
        const qty = Number.parseFloat(args[1] || '0');
        if (sub === 'buy' && qty > 0) {
          const cost = Math.round(qty * price);
          if (eco.pocket < cost) {
            await sendReply({embeds: [replyEmbed(cfg, '❌ Fonds insuffisants', `Coût : **${cost} coins**.`)]});
            return;
          }
          eco.pocket -= cost;
          eco.cryptoWallet += qty;
          botStorage.saveSoon();
          await sendReply({embeds: [replyEmbed(cfg, '📈 Achat Crypto', `Acheté **${qty}** crypto pour **${cost} coins**.`)]});
          return;
        }
        if (sub === 'sell' && qty > 0 && eco.cryptoWallet >= qty) {
          const gain = Math.round(qty * price);
          eco.cryptoWallet -= qty;
          eco.pocket += gain;
          botStorage.saveSoon();
          await sendReply({embeds: [replyEmbed(cfg, '📉 Vente Crypto', `Vendu **${qty}** crypto pour **+${gain} coins**.`)]});
          return;
        }
        await sendReply({
          embeds: [
            replyEmbed(
              cfg,
              '₿ Marché Crypto',
              `• **Cours actuel :** \`${price} coins / unité\`\n• **Votre portefeuille :** \`${eco.cryptoWallet.toFixed(2)}\`\n\n\`${prefix}crypto buy <qté>\` · \`${prefix}crypto sell <qté>\``
            ),
          ],
        });
        return;
      }

      case 'printer': {
        const eco = botStorage.getMember(guild.id, message.author.id);
        const sub = args[0]?.toLowerCase();
        if (sub === 'upgrade' && eco.pocket >= eco.printerLevel * 1500) {
          eco.pocket -= eco.printerLevel * 1500;
          eco.printerLevel += 1;
          botStorage.saveSoon();
        } else if (sub === 'recharge') {
          eco.printerBattery = 100;
          eco.printerCooling = 100;
          botStorage.saveSoon();
        }
        await sendReply({
          embeds: [
            replyEmbed(
              cfg,
              '🖥️ Ferme de Minage Crypto',
              `• **Niveau :** \`${eco.printerLevel}\`\n• **Batterie :** \`${eco.printerBattery}%\` · **Refroidissement :** \`${eco.printerCooling}%\`\n\n\`${prefix}printer upgrade\` · \`${prefix}printer recharge\``
            ),
          ],
        });
        return;
      }

      case 'entreprise': {
        const eco = botStorage.getMember(guild.id, message.author.id);
        const sub = args[0]?.toLowerCase();
        if (sub === 'create' && args[1]) {
          const name = args.slice(1).join(' ').slice(0, 32);
          if (eco.pocket < 2000) {
            await sendReply({embeds: [replyEmbed(cfg, '❌ Coût de création : 2 000 coins', 'Fonds insuffisants.')]});
            return;
          }
          eco.pocket -= 2000;
          eco.entrepriseName = name;
          cfg.entreprises[name.toLowerCase()] = {
            name,
            ownerId: message.author.id,
            bank: 0,
            employees: [message.author.id],
            security: 1,
            createdAt: Date.now(),
          };
          botStorage.saveSoon();
          await sendReply({embeds: [replyEmbed(cfg, '🏢 Entreprise fondée', `**${name}** est créée !`)]});
          return;
        }
        if (sub === 'invest') {
          const amt = parseAmount(args[1], eco.pocket);
          const ent = eco.entrepriseName ? cfg.entreprises[eco.entrepriseName.toLowerCase()] : null;
          if (ent && amt && amt <= eco.pocket) {
            eco.pocket -= amt;
            ent.bank += amt;
            botStorage.saveSoon();
            await sendReply({embeds: [replyEmbed(cfg, '💼 Investissement', `**${amt} coins** injectés dans **${ent.name}**.`)]});
          }
          return;
        }
        const ent = eco.entrepriseName ? cfg.entreprises[eco.entrepriseName.toLowerCase()] : null;
        await sendReply({
          embeds: [
            replyEmbed(
              cfg,
              '🏢 Entreprise',
              ent
                ? `**${ent.name}** · Caisse : \`${ent.bank} coins\` · Employés : \`${ent.employees.length}\``
                : `Vous n’avez pas d’entreprise. Créez-en une : \`${prefix}entreprise create <nom>\` (2 000 coins).`
            ),
          ],
        });
        return;
      }

      case 'recruter':
      case 'licencier': {
        const eco = botStorage.getMember(guild.id, message.author.id);
        const ent = eco.entrepriseName ? cfg.entreprises[eco.entrepriseName.toLowerCase()] : null;
        const target = await resolveTargetMember(guild, args[0]);
        if (!ent || ent.ownerId !== message.author.id || !target) return;
        const tEco = botStorage.getMember(guild.id, target.id);
        if (def.name === 'recruter') {
          if (!ent.employees.includes(target.id)) ent.employees.push(target.id);
          tEco.entrepriseName = ent.name;
          await sendReply({embeds: [replyEmbed(cfg, '🤝 Recrutement', `<@${target.id}> rejoint **${ent.name}**.`)]});
        } else {
          ent.employees = ent.employees.filter((id) => id !== target.id);
          tEco.entrepriseName = null;
          await sendReply({embeds: [replyEmbed(cfg, '🚪 Licenciement', `<@${target.id}> a quitté **${ent.name}**.`)]});
        }
        botStorage.saveSoon();
        return;
      }

      case 'salaire': {
        const eco = botStorage.getMember(guild.id, message.author.id);
        if (!eco.entrepriseName) {
          await sendReply({embeds: [replyEmbed(cfg, '❌ Aucune entreprise', 'Rejoignez d’abord une entreprise.')]});
          return;
        }
        const wait = checkCooldown(eco.cooldowns, 'salaire', 60 * 60 * 1000);
        if (wait > 0) {
          await sendReply({embeds: [replyEmbed(cfg, '⏳ Patience', `Disponible dans **${Math.ceil(wait / 60_000)} min**.`)]});
          return;
        }
        eco.pocket += 450;
        botStorage.saveSoon();
        await sendReply({embeds: [replyEmbed(cfg, '💵 Salaire versé', `Vous touchez **+450 coins** de **${eco.entrepriseName}**.`)]});
        return;
      }

      case 'job': {
        const eco = botStorage.getMember(guild.id, message.author.id);
        const choice = args[args[0]?.toLowerCase() === 'choisir' ? 1 : 0]?.toLowerCase();
        const jobs = ['policier', 'braqueur', 'hacker', 'tueur', 'mineur'];
        if (choice && jobs.includes(choice)) {
          eco.job = choice.charAt(0).toUpperCase() + choice.slice(1);
          botStorage.saveSoon();
          await sendReply({embeds: [replyEmbed(cfg, '💼 Métier choisi', `Vous exercez désormais le métier de **${eco.job}**.`)]});
          return;
        }
        await sendReply({
          embeds: [
            replyEmbed(
              cfg,
              '💼 Métiers disponibles',
              `Métier actuel : **${eco.job || 'Aucun'}**\n\n• \`Policier\` (\`${prefix}arrest\`)\n• \`Braqueur\` (\`${prefix}braquage\`)\n• \`Hacker\` (\`${prefix}hack\`)\n• \`Tueur\` (\`${prefix}kill\`)\n• \`Mineur\` (\`${prefix}mine\` & \`${prefix}wagon\`)\n\nChoisir : \`${prefix}job <métier>\``
            ),
          ],
        });
        return;
      }

      case 'arrest':
      case 'braquage':
      case 'hack':
      case 'kill': {
        const eco = botStorage.getMember(guild.id, message.author.id);
        const target = await resolveTargetMember(guild, args[0]);
        if (!target || target.id === message.author.id) return;
        const wait = checkCooldown(eco.cooldowns, def.name, 15 * 60 * 1000);
        if (wait > 0) {
          await sendReply({embeds: [replyEmbed(cfg, '⏳ Patience', `Disponible dans **${Math.ceil(wait / 60_000)} min**.`)]});
          return;
        }
        const tEco = botStorage.getMember(guild.id, target.id);
        const gain = 250 + Math.floor(Math.random() * 400);
        if (Math.random() < 0.65) {
          const stolen = Math.min(gain, def.name === 'braquage' ? tEco.bank : tEco.pocket);
          if (def.name === 'braquage') tEco.bank -= stolen;
          else tEco.pocket -= stolen;
          eco.pocket += Math.max(150, stolen);
          botStorage.saveSoon();
          await sendReply({embeds: [replyEmbed(cfg, '🎯 Action réussie', `Vous remportez **+${Math.max(150, stolen)} coins** sur <@${target.id}>.`)]});
        } else {
          eco.inPrisonUntil = Date.now() + 5 * 60 * 1000;
          eco.bailAmount = 400;
          botStorage.saveSoon();
          await sendReply({embeds: [replyEmbed(cfg, '🚓 Échec !', `Vous êtes envoyé en prison pour **5 minutes** (caution : \`400 coins\`).`, 0xdc2626)]});
        }
        return;
      }

      case 'mine':
      case 'wagon': {
        const eco = botStorage.getMember(guild.id, message.author.id);
        if (def.name === 'mine') {
          const qty = 2 + Math.floor(Math.random() * 4);
          eco.inventory['minerai'] = (eco.inventory['minerai'] || 0) + qty;
          botStorage.saveSoon();
          await sendReply({embeds: [replyEmbed(cfg, '⛏️ Minage', `Vous avez extrait **+${qty} minerais** (total wagon : \`${eco.inventory['minerai']}\`).`)]});
          return;
        }
        const count = eco.inventory['minerai'] || 0;
        if (args[0]?.toLowerCase() === 'sell' && count > 0) {
          const gain = count * 85;
          eco.inventory['minerai'] = 0;
          eco.pocket += gain;
          botStorage.saveSoon();
          await sendReply({embeds: [replyEmbed(cfg, '🛒 Wagon vendu', `**${count} minerais** vendus pour **+${gain} coins**.`)]});
          return;
        }
        await sendReply({embeds: [replyEmbed(cfg, '🛒 Wagon de minerais', `Contenu : \`${count}\` minerai(s). Vendre : \`${prefix}wagon sell\`.`)]});
        return;
      }

      case 'rob':
      case 'arnaque':
      case 'cambriolage':
      case 'carjack':
      case 'casse':
      case 'fourgon':
      case 'recolt':
      case 'mobil': {
        const eco = botStorage.getMember(guild.id, message.author.id);
        if (eco.inPrisonUntil > Date.now()) {
          await sendReply({embeds: [replyEmbed(cfg, '⛓️ En prison', `Utilisez \`${prefix}caution\` (${eco.bailAmount} coins) pour sortir.`)]});
          return;
        }
        const wait = checkCooldown(eco.cooldowns, def.name, 10 * 60 * 1000);
        if (wait > 0) {
          await sendReply({embeds: [replyEmbed(cfg, '⏳ Patience', `Disponible dans **${Math.ceil(wait / 60_000)} min**.`)]});
          return;
        }
        if (def.name === 'recolt') {
          eco.inventory['marchandise'] = (eco.inventory['marchandise'] || 0) + 5;
          botStorage.saveSoon();
          await sendReply({embeds: [replyEmbed(cfg, '🌿 Récolte', `Vous récoltez **5 unités** à écouler avec \`${prefix}mobil\`.`)]});
          return;
        }
        if (def.name === 'mobil') {
          const qty = eco.inventory['marchandise'] || 0;
          if (qty <= 0) {
            await sendReply({embeds: [replyEmbed(cfg, '❌ Stock vide', `Récoltez d’abord avec \`${prefix}recolt\`.`)]});
            return;
          }
          const gain = qty * 110;
          eco.inventory['marchandise'] = 0;
          eco.pocket += gain;
          botStorage.saveSoon();
          await sendReply({embeds: [replyEmbed(cfg, '💼 Écoulé au marché noir', `**+${gain} coins** empochés.`)]});
          return;
        }
        const success = Math.random() < 0.58;
        if (success) {
          const gain = def.name === 'fourgon' ? 1200 : 350 + Math.floor(Math.random() * 450);
          eco.pocket += gain;
          botStorage.saveSoon();
          await sendReply({embeds: [replyEmbed(cfg, '🕶️ Coup réussi', `Vous empochez **+${gain} coins** !`)]});
        } else {
          eco.inPrisonUntil = Date.now() + 5 * 60 * 1000;
          eco.bailAmount = 500;
          botStorage.saveSoon();
          await sendReply({embeds: [replyEmbed(cfg, '🚓 Interpellé !', 'En prison pour 5 minutes (`caution` : 500 coins).', 0xdc2626)]});
        }
        return;
      }

      case 'pegre':
      case 'securite':
      case 'shopillegal': {
        const eco = botStorage.getMember(guild.id, message.author.id);
        if (def.name === 'shopillegal') {
          await sendReply({
            embeds: [
              replyEmbed(
                cfg,
                '🕶️ Marché Noir',
                Object.entries(BLACK_MARKET_ITEMS)
                  .map(([k, i]) => `• **${i.name}** (\`${k}\`) — \`${i.price} coins\``)
                  .join('\n')
              ),
            ],
          });
          return;
        }
        if (def.name === 'securite') {
          if (args[0] === 'buy' && eco.pocket >= 1000) {
            eco.pocket -= 1000;
            eco.securityLevel += 1;
            botStorage.saveSoon();
          }
          await sendReply({
            embeds: [replyEmbed(cfg, '🛡️ Sécurité personnelle', `Niveau actuel : **${eco.securityLevel}**. Améliorer (1 000 coins) : \`${prefix}securite buy\`.`)],
          });
          return;
        }
        await sendReply({
          embeds: [
            replyEmbed(
              cfg,
              '🕶️ Compétences Pègre',
              `• Voleur : niv. **${eco.pegre.voleur}**\n• Cambrioleur : niv. **${eco.pegre.cambrioleur}**\n• Hacker : niv. **${eco.pegre.hacker}**`
            ),
          ],
        });
        return;
      }

      case 'prison':
      case 'caution': {
        const eco = botStorage.getMember(guild.id, message.author.id);
        if (eco.inPrisonUntil <= Date.now()) {
          await sendReply({embeds: [replyEmbed(cfg, '🔓 Libre', 'Vous n’êtes pas en prison.')]});
          return;
        }
        if (def.name === 'caution') {
          if (eco.pocket + eco.bank < eco.bailAmount) return;
          if (eco.pocket >= eco.bailAmount) eco.pocket -= eco.bailAmount;
          else eco.bank -= eco.bailAmount;
          eco.inPrisonUntil = 0;
          botStorage.saveSoon();
          await sendReply({embeds: [replyEmbed(cfg, '🔓 Caution payée', 'Vous êtes libre !')]});
          return;
        }
        await sendReply({
          embeds: [replyEmbed(cfg, '⛓️ Statut Prison', `Libération <t:${Math.floor(eco.inPrisonUntil / 1000)}:R> · Caution : \`${eco.bailAmount} coins\`.`)],
        });
        return;
      }

      case 'eco':
      case 'give':
      case 'take':
      case 'setmoney':
      case 'setbank': {
        let mode: 'add' | 'remove' | 'set' = 'add';
        let targetArg = args[0];
        let amtArg = args[1];
        let dest = 'pocket';

        if (def.name === 'eco') {
          mode = (args[0]?.toLowerCase() as 'add' | 'remove' | 'set') || 'add';
          targetArg = args[1];
          amtArg = args[2];
          dest = args[3]?.toLowerCase() === 'banque' ? 'bank' : 'pocket';
        } else if (def.name === 'take') {
          mode = 'remove';
        } else if (def.name === 'setmoney') {
          mode = 'set';
        } else if (def.name === 'setbank') {
          mode = 'set';
          dest = 'bank';
        }

        const id = resolveTargetId(targetArg);
        const amt = Number.parseInt(amtArg || '', 10);
        if (!id || !Number.isFinite(amt) || amt < 0) return;
        const eco = botStorage.getMember(guild.id, id);
        if (dest === 'bank') {
          eco.bank = mode === 'add' ? eco.bank + amt : mode === 'remove' ? Math.max(0, eco.bank - amt) : amt;
        } else {
          eco.pocket = mode === 'add' ? eco.pocket + amt : mode === 'remove' ? Math.max(0, eco.pocket - amt) : amt;
        }
        botStorage.saveSoon();
        await sendReply({embeds: [replyEmbed(cfg, '🪙 Économie mise à jour', `Solde de <@${id}> modifié.`)]});
        return;
      }

      case 'reset': {
        if (args[0]?.toLowerCase() === 'all') {
          cfg.members = {};
          botStorage.saveSoon();
          await sendReply({embeds: [replyEmbed(cfg, '♻️ Économie réinitialisée', 'Tous les comptes du serveur ont été remis à zéro.')]});
          return;
        }
        const id = resolveTargetId(args[0]);
        if (id) {
          delete cfg.members[id];
          botStorage.saveSoon();
          await sendReply({embeds: [replyEmbed(cfg, '♻️ Compte réinitialisé', `Économie de <@${id}> remise à zéro.`)]});
        }
        return;
      }

      case 'setmanager': {
        const r = await resolveTargetRole(guild, args[0]);
        if (!r) return;
        cfg.ecoSettings.managerRoleId = r.id;
        botStorage.saveSoon();
        await sendReply({embeds: [replyEmbed(cfg, '🪙 Rôle gérant défini', `<@&${r.id}> peut gérer les coins sans accès admin complet.`)]});
        return;
      }

      case 'coffre': {
        const mult = Number.parseFloat(args[0] || '');
        if (Number.isFinite(mult) && mult > 0) {
          cfg.ecoSettings.chestGenerosity = mult;
          botStorage.saveSoon();
        }
        await sendReply({embeds: [replyEmbed(cfg, '🧰 Générosité du coffre', `Multiplicateur actuel : **×${cfg.ecoSettings.chestGenerosity}**.`)]});
        return;
      }

      case 'limites': {
        const max = Number.parseInt(args[0] || '', 10);
        if (Number.isFinite(max) && max >= 0) {
          cfg.ecoSettings.abuseLimitPerDay = max;
          botStorage.saveSoon();
        }
        await sendReply({
          embeds: [
            replyEmbed(
              cfg,
              '🛡️ Limites anti-abus',
              cfg.ecoSettings.abuseLimitPerDay === 0
                ? 'Illimité (désactivé par défaut).'
                : `Maximum **${cfg.ecoSettings.abuseLimitPerDay}** actions/jour par membre.`
            ),
          ],
        });
        return;
      }

      // ==================== JEUX, ÉQUIPES & CARTES ====================
      case 'casino': {
        const eco = botStorage.getMember(guild.id, message.author.id);
        const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
          new ButtonBuilder().setCustomId('casino:slots:100').setLabel('Machine à sous (100)').setEmoji('🎰').setStyle(ButtonStyle.Primary),
          new ButtonBuilder().setCustomId('casino:roulette:250').setLabel('Roulette (250)').setEmoji('🎡').setStyle(ButtonStyle.Success),
          new ButtonBuilder().setCustomId('casino:dice:500').setLabel('Dés Doubles (500)').setEmoji('🎲').setStyle(ButtonStyle.Secondary)
        );
        await sendReply({
          embeds: [
            replyEmbed(
              cfg,
              '🎰 Lobby Casino',
              `Votre poche : **${eco.pocket.toLocaleString('fr-FR')} coins**\n\nChoisissez un jeu interactif ci-dessous !`
            ),
          ],
          components: [row],
        });
        return;
      }

      case 'gift': {
        const eco = botStorage.getMember(guild.id, message.author.id);
        const bet = parseAmount(args[0], eco.pocket);
        if (!bet || bet > eco.pocket) return;
        eco.pocket -= bet;
        botStorage.saveSoon();
        const gameId = crypto.randomUUID().slice(0, 6);
        activeGifts.set(gameId, {
          userId: message.author.id,
          bet,
          winningIndex: Math.floor(Math.random() * 3),
        });
        const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
          new ButtonBuilder().setCustomId(`gift:${gameId}:0`).setLabel('Carte 1').setEmoji('🃏').setStyle(ButtonStyle.Secondary),
          new ButtonBuilder().setCustomId(`gift:${gameId}:1`).setLabel('Carte 2').setEmoji('🃏').setStyle(ButtonStyle.Secondary),
          new ButtonBuilder().setCustomId(`gift:${gameId}:2`).setLabel('Carte 3').setEmoji('🃏').setStyle(ButtonStyle.Secondary)
        );
        await sendReply({
          embeds: [replyEmbed(cfg, '🎁 Trois Cartes', `Mise : **${bet} coins**. Trouvez la carte gagnante pour tripler votre mise !`)],
          components: [row],
        });
        return;
      }

      case 'drop': {
        const eco = botStorage.getMember(guild.id, message.author.id);
        const amt = parseAmount(args[0], eco.pocket);
        if (!amt || amt > eco.pocket) return;
        eco.pocket -= amt;
        botStorage.saveSoon();
        const dropId = crypto.randomUUID().slice(0, 6);
        activeDrops.set(dropId, {amount: amt, claimed: false});
        const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
          new ButtonBuilder().setCustomId(`drop:${dropId}`).setLabel(`Récupérer ${amt} coins`).setEmoji('🪙').setStyle(ButtonStyle.Success)
        );
        await sendChannel({
          embeds: [replyEmbed(cfg, '💸 Pluie de coins !', `<@${message.author.id}> vient de lâcher **${amt.toLocaleString('fr-FR')} coins** !`)],
          components: [row],
        });
        return;
      }

      case 'enchere': {
        auctionDrafts.set(message.author.id, {
          lot: 'Lot mystère',
          startPrice: 500,
          durationMs: 120_000,
        });
        const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
          new ButtonBuilder().setCustomId('enchere:modal').setLabel('Lot & mise de départ').setEmoji('✏️').setStyle(ButtonStyle.Primary),
          new ButtonBuilder().setCustomId('enchere:launch').setLabel('Lancer l’enchère').setEmoji('🔨').setStyle(ButtonStyle.Success)
        );
        await sendReply({
          embeds: [replyEmbed(cfg, '🔨 Création d’enchère', 'Configurez le lot et la mise initiale puis lancez l’enchère.')],
          components: [row],
        });
        return;
      }

      case 'carddrop': {
        const eco = botStorage.getMember(guild.id, message.author.id);
        const wait = checkCooldown(eco.cooldowns, 'carddrop', 30 * 60 * 1000);
        if (wait > 0) {
          await sendReply({embeds: [replyEmbed(cfg, '⏳ Tirage en recharge', `Prochain tirage dans **${Math.ceil(wait / 60_000)} min**.`)]});
          return;
        }
        const picked = COLLECTION_CARDS[Math.floor(Math.random() * COLLECTION_CARDS.length)];
        eco.cards.push(picked.name);
        botStorage.saveSoon();
        await sendReply({
          embeds: [replyEmbed(cfg, '🃏 Nouvelle carte tirée !', `Vous obtenez **${picked.name}** (*${picked.rarity}* · Puissance \`${picked.power}\`).`)],
        });
        return;
      }

      case 'mycards': {
        const target = (await resolveTargetMember(guild, args[0])) || member;
        const eco = botStorage.getMember(guild.id, target.id);
        await sendReply({
          embeds: [
            replyEmbed(
              cfg,
              `🃏 Cartes de ${target.displayName} (${eco.cards.length})`,
              eco.cards.length > 0 ? eco.cards.map((c) => `• **${c}**`).join('\n') : `Aucune carte. Utilisez \`${prefix}carddrop\`.`
            ),
          ],
        });
        return;
      }

      case 'duel': {
        const target = await resolveTargetMember(guild, args[0]);
        const eco1 = botStorage.getMember(guild.id, message.author.id);
        const bet = parseAmount(args[1], eco1.pocket);
        if (!target || !bet || bet > eco1.pocket) return;
        const eco2 = botStorage.getMember(guild.id, target.id);
        if (eco2.pocket < bet) {
          await sendReply({embeds: [replyEmbed(cfg, '❌ Adversaire sans fonds', `<@${target.id}> n’a pas ${bet} coins en poche.`)]});
          return;
        }
        const c1 = COLLECTION_CARDS[Math.floor(Math.random() * COLLECTION_CARDS.length)];
        const c2 = COLLECTION_CARDS[Math.floor(Math.random() * COLLECTION_CARDS.length)];
        const win1 = c1.power >= c2.power;
        if (win1) {
          eco1.pocket += bet;
          eco2.pocket -= bet;
        } else {
          eco2.pocket += bet;
          eco1.pocket -= bet;
        }
        botStorage.saveSoon();
        await sendReply({
          embeds: [
            replyEmbed(
              cfg,
              '⚔️ Duel de cartes',
              `<@${message.author.id}> : **${c1.name}** (\`${c1.power}\`)\n<@${target.id}> : **${c2.name}** (\`${c2.power}\`)\n\n🏆 Vainqueur : **${win1 ? `<@${message.author.id}>` : `<@${target.id}>`}** (+${bet} coins) !`
            ),
          ],
        });
        return;
      }

      // ==================== ÉQUIPES ====================
      case 'allteams': {
        const list = Object.values(cfg.teams);
        await sendReply({
          embeds: [
            replyEmbed(
              cfg,
              `🛡️ Équipes du serveur (${list.length})`,
              list.length > 0
                ? list.map((t) => `• \`${t.id}\` **${t.name}** — Chef <@${t.leaderId}> · Banque \`${t.bank}\` · ${t.members.length} membre(s)`).join('\n')
                : `Aucune équipe. Créez-en une avec \`${prefix}tcreate <nom>\`.`
            ),
          ],
        });
        return;
      }

      case 'tcreate': {
        const name = args.join(' ').slice(0, 28);
        if (!name) return;
        const id = crypto.randomUUID().slice(0, 5);
        cfg.teams[id] = {
          id,
          name,
          description: 'Équipe officielle',
          leaderId: message.author.id,
          officers: [],
          members: [message.author.id],
          bank: 0,
          army: {},
          buildings: {},
          createdAt: Date.now(),
        };
        botStorage.saveSoon();
        await sendReply({embeds: [replyEmbed(cfg, '🛡️ Équipe créée', `**${name}** (\`${id}\`) fondée par <@${message.author.id}> !`)]});
        return;
      }

      case 'tdelete': {
        const team = Object.values(cfg.teams).find((t) => t.leaderId === message.author.id);
        if (!team) return;
        delete cfg.teams[team.id];
        botStorage.saveSoon();
        await sendReply({embeds: [replyEmbed(cfg, '🗑️ Équipe dissoute', `**${team.name}** a été supprimée.`)]});
        return;
      }

      case 'tinfos': {
        const key = args[0];
        const targetId = resolveTargetId(key);
        const team =
          (key && cfg.teams[key]) ||
          Object.values(cfg.teams).find((t) => t.members.includes(targetId || message.author.id));
        if (!team) {
          await sendReply({embeds: [replyEmbed(cfg, '❌ Équipe introuvable', 'Aucune équipe trouvée.')]});
          return;
        }
        await sendReply({
          embeds: [
            replyEmbed(
              cfg,
              `🛡️ ${team.name} (\`${team.id}\`)`,
              `${team.description}\n\n• **Chef :** <@${team.leaderId}>\n• **Membres :** \`${team.members.length}\`\n• **Banque :** \`${team.bank.toLocaleString('fr-FR')} coins\``
            ),
          ],
        });
        return;
      }

      case 'tinvite':
      case 'tkick':
      case 'tpromote':
      case 'tdemote': {
        const team = Object.values(cfg.teams).find(
          (t) => t.leaderId === message.author.id || t.officers.includes(message.author.id)
        );
        const target = await resolveTargetMember(guild, args[0]);
        if (!team || !target) return;
        if (def.name === 'tinvite') {
          if (!team.members.includes(target.id)) team.members.push(target.id);
          await sendReply({embeds: [replyEmbed(cfg, '🤝 Recruté', `<@${target.id}> a rejoint **${team.name}**.`)]});
        } else if (def.name === 'tkick') {
          team.members = team.members.filter((id) => id !== target.id);
          team.officers = team.officers.filter((id) => id !== target.id);
          await sendReply({embeds: [replyEmbed(cfg, '🚪 Expulsé', `<@${target.id}> retiré de **${team.name}**.`)]});
        } else if (def.name === 'tpromote' && team.leaderId === message.author.id) {
          if (!team.officers.includes(target.id)) team.officers.push(target.id);
          await sendReply({embeds: [replyEmbed(cfg, '⬆️ Promu Officier', `<@${target.id}> est désormais Officier.`)]});
        } else if (def.name === 'tdemote' && team.leaderId === message.author.id) {
          team.officers = team.officers.filter((id) => id !== target.id);
          await sendReply({embeds: [replyEmbed(cfg, '⬇️ Rétrogradé', `<@${target.id}> redevient Membre.`)]});
        }
        botStorage.saveSoon();
        return;
      }

      case 'tleave': {
        const team = Object.values(cfg.teams).find((t) => t.members.includes(message.author.id));
        if (!team || team.leaderId === message.author.id) return;
        team.members = team.members.filter((id) => id !== message.author.id);
        team.officers = team.officers.filter((id) => id !== message.author.id);
        botStorage.saveSoon();
        await sendReply({embeds: [replyEmbed(cfg, '🚪 Équipe quittée', `Vous avez quitté **${team.name}**.`)]});
        return;
      }

      case 'tdep':
      case 'twith': {
        const team = Object.values(cfg.teams).find((t) => t.members.includes(message.author.id));
        const eco = botStorage.getMember(guild.id, message.author.id);
        if (!team) return;
        const amt = parseAmount(args[0], def.name === 'tdep' ? eco.pocket : team.bank);
        if (!amt) return;
        if (def.name === 'tdep' && eco.pocket >= amt) {
          eco.pocket -= amt;
          team.bank += amt;
        } else if (
          def.name === 'twith' &&
          (team.leaderId === message.author.id || team.officers.includes(message.author.id)) &&
          team.bank >= amt
        ) {
          team.bank -= amt;
          eco.pocket += amt;
        }
        botStorage.saveSoon();
        await sendReply({embeds: [replyEmbed(cfg, '🏦 Banque d’équipe', `Nouveau solde de **${team.name}** : \`${team.bank.toLocaleString('fr-FR')} coins\`.`)]});
        return;
      }

      case 'tedit': {
        const team = Object.values(cfg.teams).find((t) => t.leaderId === message.author.id);
        if (!team) return;
        const field = args[0]?.toLowerCase();
        const val = args.slice(1).join(' ');
        if (!val) return;
        if (field === 'nom') team.name = val.slice(0, 28);
        else if (field === 'desc') team.description = val.slice(0, 120);
        botStorage.saveSoon();
        await sendReply({embeds: [replyEmbed(cfg, '✏️ Équipe modifiée', `**${team.name}** — ${team.description}`)]});
        return;
      }

      case 'tbuy':
      case 'ville': {
        const team = Object.values(cfg.teams).find((t) => t.members.includes(message.author.id));
        if (!team) return;
        if (def.name === 'tbuy' && args[0] && BUILDINGS_CATALOG[args[0].toLowerCase()]) {
          const k = args[0].toLowerCase();
          const b = BUILDINGS_CATALOG[k];
          if (team.bank >= b.price) {
            team.bank -= b.price;
            team.buildings[k] = (team.buildings[k] || 0) + 1;
            botStorage.saveSoon();
          }
        }
        await sendReply({
          embeds: [
            replyEmbed(
              cfg,
              `🏙️ Ville de ${team.name}`,
              Object.entries(BUILDINGS_CATALOG)
                .map(([k, b]) => `• **${b.name}** : \`${team.buildings[k] || 0}\` (Coût \`${b.price}\`)`)
                .join('\n')
            ),
          ],
        });
        return;
      }

      case 'army': {
        const team = Object.values(cfg.teams).find((t) => t.members.includes(message.author.id));
        if (!team) return;
        if (args[0]?.toLowerCase() === 'buy' && args[1] && ARMY_UNITS[args[1].toLowerCase()]) {
          const u = args[1].toLowerCase();
          const qty = Math.max(1, Number.parseInt(args[2] || '1', 10) || 1);
          const cost = ARMY_UNITS[u].price * qty;
          if (team.bank >= cost) {
            team.bank -= cost;
            team.army[u] = (team.army[u] || 0) + qty;
            botStorage.saveSoon();
          }
        }
        await sendReply({
          embeds: [
            replyEmbed(
              cfg,
              `⚔️ Armée de ${team.name}`,
              Object.entries(ARMY_UNITS)
                .map(([k, u]) => `• **${u.name}** (\`${k}\`) : \`${team.army[k] || 0}\` (Prix \`${u.price}\` · Force \`${u.power}\`)`)
                .join('\n')
            ),
          ],
        });
        return;
      }

      case 'attack': {
        const myTeam = Object.values(cfg.teams).find((t) => t.members.includes(message.author.id));
        const enemy = args[0] ? cfg.teams[args[0]] : null;
        if (!myTeam || !enemy || myTeam.id === enemy.id) return;
        const p1 = Object.entries(myTeam.army).reduce((s, [k, q]) => s + (ARMY_UNITS[k]?.power || 0) * q, 0);
        const p2 = Object.entries(enemy.army).reduce((s, [k, q]) => s + (ARMY_UNITS[k]?.power || 0) * q, 0);
        if (p1 > p2) {
          const loot = Math.floor(enemy.bank * 0.2);
          enemy.bank -= loot;
          myTeam.bank += loot;
          botStorage.saveSoon();
          await sendReply({embeds: [replyEmbed(cfg, '⚔️ Victoire !', `**${myTeam.name}** bat **${enemy.name}** et pille **+${loot} coins** !`)]});
        } else {
          await sendReply({embeds: [replyEmbed(cfg, '🛡️ Assaut repoussé', `La défense de **${enemy.name}** (\`${p2}\`) a résisté à votre force (\`${p1}\`).`, 0xdc2626)]});
        }
        return;
      }

      case 'tspy': {
        const enemy = args[0] ? cfg.teams[args[0]] : null;
        const eco = botStorage.getMember(guild.id, message.author.id);
        if (!enemy || eco.pocket < 2000) return;
        eco.pocket -= 2000;
        botStorage.saveSoon();
        const power = Object.entries(enemy.army).reduce((s, [k, q]) => s + (ARMY_UNITS[k]?.power || 0) * q, 0);
        await sendReply({
          embeds: [replyEmbed(cfg, `🕵️ Rapport d’espionnage — ${enemy.name}`, `• **Banque :** \`${enemy.bank} coins\`\n• **Puissance armée :** \`${power}\``)],
        });
        return;
      }

      case 'ttop': {
        const sorted = Object.values(cfg.teams).sort((a, b) => b.bank - a.bank).slice(0, 10);
        await sendReply({
          embeds: [
            replyEmbed(
              cfg,
              '🏆 Classement des Équipes',
              sorted.map((t, i) => `**${i + 1}.** **${t.name}** (\`${t.id}\`) — \`${t.bank.toLocaleString('fr-FR')} coins\``).join('\n') || 'Aucune équipe.'
            ),
          ],
        });
        return;
      }
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Erreur inattendue.';
    await sendReply({
      embeds: [replyEmbed(cfg, '❌ Erreur lors de l’exécution', msg.slice(0, 200), 0xdc2626)],
    }).catch(() => {});
  }
}

// ============================================================================
// Interactive Buttons, Select Menus & Modals Handler
// ============================================================================

async function collectActiveSanctions(
  guild: Guild,
  cfg: GuildConfig,
  userId: string
): Promise<string[]> {
  const items: string[] = [];
  const now = Date.now();
  const globalDb = botStorage.getRaw();

  // Live Discord ban check
  const banEntry = await guild.bans.fetch(userId).catch(() => null);
  if (banEntry) {
    const tempBan = cfg.sanctions.find(
      (s) => s.userId === userId && s.type === 'tempban' && s.active && s.expiresAt && s.expiresAt > now
    );
    const expText = tempBan?.expiresAt
      ? ` · expire <t:${Math.floor(tempBan.expiresAt / 1000)}:R>`
      : '';
    items.push(
      `🚫 **Bannissement actif** · ${banEntry.reason || 'Aucune raison'}${expText}`
    );
  }

  // Global blacklist check
  const blEntry = globalDb.globalBlacklist[userId];
  if (blEntry) {
    items.push(
      `🚷 **Blacklist globale** · ${blEntry.reason || 'Aucune raison'}\n-# par <@${blEntry.by}> · <t:${Math.floor(blEntry.at / 1000)}:f>`
    );
  }

  // Blrank check
  if (cfg.blRank[userId]) {
    items.push(`🔒 **Blrank actif** · ${cfg.blRank[userId]}`);
  }

  // Live member timeout / mute role check
  const member = await guild.members.fetch(userId).catch(() => null);
  if (member) {
    if (
      member.communicationDisabledUntilTimestamp &&
      member.communicationDisabledUntilTimestamp > now
    ) {
      items.push(
        `🔇 **Timeout actif** · expire <t:${Math.floor(member.communicationDisabledUntilTimestamp / 1000)}:R>`
      );
    } else if (cfg.mutedRoleId && member.roles.cache.has(cfg.mutedRoleId)) {
      items.push(`🔇 **Rôle muet actif** · <@&${cfg.mutedRoleId}>`);
    }
  }

  // Any remaining active cmute records not expired
  for (const s of cfg.sanctions) {
    if (s.userId !== userId || !s.active) continue;
    if (s.expiresAt && s.expiresAt <= now) continue;
    if (s.type === 'cmute') {
      const expText = s.expiresAt ? ` · expire <t:${Math.floor(s.expiresAt / 1000)}:R>` : '';
      items.push(`🔇 **Mute salon actif** · ${s.reason || 'Aucune raison'}${expText}`);
    }
  }

  return items;
}

export async function handleBotInteraction(interaction: Interaction): Promise<void> {
  if (!interaction.guild) return;
  const guild = interaction.guild;
  const cfg = botStorage.getGuild(guild.id);

  try {
    // 0. -sanctions panel interactions (Components V2)
    if (interaction.isStringSelectMenu() && interaction.customId.startsWith('sanctions:filter:')) {
      const targetUserId = interaction.customId.split(':')[2];
      const filter = (interaction.values[0] || 'all') as SanctionFilterKey;
      const activeItems = await collectActiveSanctions(guild, cfg, targetUserId);
      const panel = buildSanctionsPanel({
        cfg,
        targetUserId,
        filter,
        page: 0,
        activeItems,
      });
      await interaction.update(panel);
      return;
    }

    if (interaction.isButton() && interaction.customId.startsWith('sanctions:page:')) {
      const parts = interaction.customId.split(':');
      const targetUserId = parts[2];
      const filter = (parts[3] || 'all') as SanctionFilterKey;
      const page = Number.parseInt(parts[4] || '0', 10) || 0;
      const activeItems = await collectActiveSanctions(guild, cfg, targetUserId);
      const panel = buildSanctionsPanel({
        cfg,
        targetUserId,
        filter,
        page,
        activeItems,
      });
      await interaction.update(panel);
      return;
    }

    // 1. -help interactions (Components V2)
    const getInteractionLevel = async (): Promise<number> => {
      const member = await guild.members.fetch(interaction.user.id).catch(() => null);
      return member ? getMemberPermLevel(guild, member, cfg) : 0;
    };

    if (interaction.isStringSelectMenu() && interaction.customId === 'help:select_category') {
      const val = interaction.values[0] as CommandCategoryId | 'home';
      const userLevel = await getInteractionLevel();
      const panel = buildHelpPanel({guild, cfg, category: val, page: 0, userLevel});
      await interaction.update(panel);
      return;
    }

    if (interaction.isButton() && interaction.customId === 'help:home') {
      const userLevel = await getInteractionLevel();
      await interaction.update(buildHelpPanel({guild, cfg, category: 'home', page: 0, userLevel}));
      return;
    }

    if (interaction.isButton() && interaction.customId === 'help:my_perms') {
      const member = await guild.members.fetch(interaction.user.id).catch(() => null);
      if (!member) return;
      const lvl = getMemberPermLevel(guild, member, cfg);
      const panel = buildMyPermissionsPanel(guild, member, cfg, lvl);
      await interaction.reply({
        components: panel.components,
        flags: panel.flags,
      });
      return;
    }

    if (interaction.isButton() && interaction.customId === 'help:support_info') {
      const panel = buildSupportInfoPanel(guild, cfg);
      await interaction.reply({
        components: panel.components,
        flags: panel.flags,
      });
      return;
    }

    if (interaction.isButton() && interaction.customId === 'help:open_config') {
      await interaction.reply({...buildConfigPanel(guild, 'general'), ephemeral: true});
      return;
    }

    if (interaction.isButton() && interaction.customId.startsWith('help:page:')) {
      const parts = interaction.customId.split(':');
      const cat = (parts[2] || 'home') as CommandCategoryId | 'home';
      const page = Number.parseInt(parts[3] || '0', 10) || 0;
      const search = parts[4] ? decodeURIComponent(parts[4]) : undefined;
      const userLevel = await getInteractionLevel();
      await interaction.update(buildHelpPanel({guild, cfg, category: cat, page, searchFilter: search, userLevel}));
      return;
    }

    if (interaction.isButton() && interaction.customId === 'help:search_modal') {
      const modal = new ModalBuilder()
        .setCustomId('help:modal_search_submit')
        .setTitle('Rechercher une commande');
      modal.addComponents(
        new ActionRowBuilder<TextInputBuilder>().addComponents(
          new TextInputBuilder()
            .setCustomId('query')
            .setLabel('Nom ou mot-clé')
            .setPlaceholder('Ex. : ban, giveaway, coins, antiraid...')
            .setStyle(TextInputStyle.Short)
            .setRequired(true)
        )
      );
      await interaction.showModal(modal);
      return;
    }

    if (interaction.isModalSubmit() && interaction.customId === 'help:modal_search_submit') {
      const q = interaction.fields.getTextInputValue('query').trim();
      const userLevel = await getInteractionLevel();
      const panel = buildHelpPanel({guild, cfg, category: 'home', page: 0, searchFilter: q, userLevel});
      await interaction.reply({
        components: panel.components,
        flags: (MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral) as number,
      });
      return;
    }

    // 2. .config interactions
    if (interaction.isStringSelectMenu() && interaction.customId === 'cfg:section') {
      const sec = interaction.values[0] as ConfigSection;
      await interaction.update(buildConfigPanel(guild, sec));
      return;
    }

    if (interaction.isStringSelectMenu() && interaction.customId === 'cfg:card_theme') {
      const theme = interaction.values[0] as WinnerCardTheme;
      if (theme in CARD_THEMES) {
        cfg.cardTheme = theme;
        botStorage.saveSoon();
      }
      await interaction.update(buildConfigPanel(guild, 'general'));
      return;
    }

    if (interaction.isChannelSelectMenu() && interaction.customId === 'cfg:set_log_channel') {
      cfg.logsChannelId = interaction.values[0];
      botStorage.saveSoon();
      await interaction.update(buildConfigPanel(guild, 'logs_welcome'));
      return;
    }

    if (interaction.isChannelSelectMenu() && interaction.customId === 'cfg:set_welcome_channel') {
      cfg.welcomeChannelId = interaction.values[0];
      cfg.welcomeEnabled = true;
      botStorage.saveSoon();
      await interaction.update(buildConfigPanel(guild, 'logs_welcome'));
      return;
    }

    if (interaction.isRoleSelectMenu() && interaction.customId === 'cfg:set_autorole') {
      cfg.autoroleId = interaction.values[0];
      botStorage.saveSoon();
      await interaction.update(buildConfigPanel(guild, 'eco_tickets'));
      return;
    }

    if (interaction.isRoleSelectMenu() && interaction.customId === 'cfg:set_casino_role') {
      cfg.casinoAccessRoleId = interaction.values[0];
      botStorage.saveSoon();
      await interaction.update(buildConfigPanel(guild, 'casino_access'));
      return;
    }

    if (interaction.isChannelSelectMenu() && interaction.customId === 'cfg:set_casino_channel') {
      cfg.casinoAccessChannelId = interaction.values[0];
      botStorage.saveSoon();
      await interaction.update(buildConfigPanel(guild, 'casino_access'));
      return;
    }

    if (interaction.isStringSelectMenu() && interaction.customId === 'cfg:ticket_cat_select') {
      const catKey = interaction.values[0] as TicketCategoryKey;
      await interaction.update(buildConfigPanel(guild, 'tickets', catKey));
      return;
    }

    if (interaction.isRoleSelectMenu() && interaction.customId.startsWith('cfg:ticket_role_pick:')) {
      const catKey = interaction.customId.split(':')[2] as TicketCategoryKey;
      const cat = cfg.ticketCategories[catKey];
      if (cat) {
        cat.staffRoleIds = [...interaction.values];
        botStorage.saveSoon();
        await syncTicketCategoryOverwrites(guild, cfg, catKey);
      }
      await interaction.update(buildConfigPanel(guild, 'tickets', catKey));
      return;
    }

    if (interaction.isButton() && interaction.customId.startsWith('cfg:')) {
      const action = interaction.customId.slice(4);
      let section: ConfigSection = 'general';
      let ticketCat: TicketCategoryKey = 'gs';

      if (action === 'toggle_public') cfg.publicEnabled = !cfg.publicEnabled;
      else if (action === 'toggle_helpalias') cfg.helpAliasEnabled = !cfg.helpAliasEnabled;
      else if (action === 'sec_antiraid') {
        cfg.antiraidEnabled = !cfg.antiraidEnabled;
        section = 'security';
      } else if (action === 'sec_antinuke') {
        cfg.antinukeEnabled = !cfg.antinukeEnabled;
        section = 'security';
      } else if (action === 'sec_antimove') {
        cfg.antimoveEnabled = !cfg.antimoveEnabled;
        section = 'security';
      } else if (action === 'sec_reconstruct') {
        cfg.autoReconstructEnabled = !cfg.autoReconstructEnabled;
        section = 'security';
      } else if (action === 'sec_antilink') {
        cfg.antilink = !cfg.antilink;
        section = 'security';
      } else if (action === 'sec_antispam') {
        cfg.antispam = !cfg.antispam;
        section = 'security';
      } else if (action === 'sec_snapshot') {
        const snap = createGuildSnapshot(guild, interaction.user.id);
        cfg.snapshots.unshift(snap);
        cfg.autoReconstructEnabled = true;
        section = 'security';
      } else if (action === 'sec_lockdown') {
        cfg.lockdownActive = !cfg.lockdownActive;
        for (const ch of guild.channels.cache.values()) {
          if (ch.type === ChannelType.GuildText) {
            await ch.permissionOverwrites
              .edit(guild.id, {SendMessages: cfg.lockdownActive ? false : null})
              .catch(() => {});
          }
        }
        section = 'security';
      } else if (action === 'toggle_welcome') {
        cfg.welcomeEnabled = !cfg.welcomeEnabled;
        section = 'logs_welcome';
      } else if (action === 'toggle_boost') {
        cfg.boostEnabled = !cfg.boostEnabled;
        section = 'logs_welcome';
      } else if (action === 'create_all_logs') {
        const cat = await guild.channels.create({name: '📋 Logs', type: ChannelType.GuildCategory});
        const modCh = await guild.channels.create({name: 'logs-modération', type: ChannelType.GuildText, parent: cat.id});
        const genCh = await guild.channels.create({name: 'logs-serveur', type: ChannelType.GuildText, parent: cat.id});
        cfg.modLogChannelId = modCh.id;
        cfg.logsChannelId = genCh.id;
        section = 'logs_welcome';
      } else if (action.startsWith('ticket_role_mention:')) {
        const catKey = action.split(':')[1] as TicketCategoryKey;
        const cat = cfg.ticketCategories[catKey];
        if (!cat || !interaction.channelId) return;
        pendingTicketRoleMention.set(`${guild.id}:${interaction.user.id}`, {
          guildId: guild.id,
          channelId: interaction.channelId,
          userId: interaction.user.id,
          catKey,
          expiresAt: Date.now() + 60_000,
        });
        await interaction.reply({
          content: `🏷️ Mentionnez maintenant le(s) rôle(s) staff dans ce salon (ex: \`@Staff\`) pour la catégorie **${cat.emoji} ${cat.label}** *(vous avez 60s — ou écrivez \`annuler\` / \`reset\`)*.\n*(Astuce : vous pouvez aussi le sélectionner directement dans le menu déroulant de rôle au-dessus sans taper d'ID.)*`,
          ephemeral: true,
        });
        return;
      } else if (action.startsWith('ticket_role_clear:')) {
        const catKey = action.split(':')[1] as TicketCategoryKey;
        ticketCat = catKey;
        if (cfg.ticketCategories[catKey]) {
          cfg.ticketCategories[catKey].staffRoleIds = [];
        }
        section = 'tickets';
      } else if (action === 'ticket_create_categories') {
        await ensureAllTicketCategories(guild, cfg);
        section = 'tickets';
      } else if (action === 'ticket_send_panel') {
        await ensureAllTicketCategories(guild, cfg);
        if (interaction.channel && 'send' in interaction.channel) {
          await interaction.channel.send(buildTicketPanel(guild));
        }
        await interaction.reply({
          content: '🎫 Les 6 catégories ont été créées/vérifiées et le panneau **Support & Tickets** a été publié dans ce salon !',
          ephemeral: true,
        });
        return;
      } else if (action === 'toggle_timeout') {
        cfg.useTimeoutForMute = !cfg.useTimeoutForMute;
        section = 'eco_tickets';
      } else if (action === 'modal_general') {
        const modal = new ModalBuilder()
          .setCustomId('cfg:submit_general')
          .setTitle('Préfixe & Couleur');
        modal.addComponents(
          new ActionRowBuilder<TextInputBuilder>().addComponents(
            new TextInputBuilder()
              .setCustomId('prefix')
              .setLabel('Préfixe principal (ex. -)')
              .setValue(cfg.prefix)
              .setStyle(TextInputStyle.Short)
              .setRequired(true)
          ),
          new ActionRowBuilder<TextInputBuilder>().addComponents(
            new TextInputBuilder()
              .setCustomId('color')
              .setLabel('Couleur Hex (ex. #5865F2)')
              .setValue(cfg.themeColor)
              .setStyle(TextInputStyle.Short)
              .setRequired(true)
          )
        );
        await interaction.showModal(modal);
        return;
      } else if (action === 'modal_join_counter') {
        const modal = new ModalBuilder()
          .setCustomId('cfg:submit_join_counter')
          .setTitle('Compteur vocal & Rôle d’arrivée');
        modal.addComponents(
          new ActionRowBuilder<TextInputBuilder>().addComponents(
            new TextInputBuilder()
              .setCustomId('member_voice_id')
              .setLabel('ID du salon vocal Membres (vide = OFF)')
              .setPlaceholder('Ex. 123456789012345678')
              .setValue(cfg.memberCountVoiceChannelId || '')
              .setStyle(TextInputStyle.Short)
              .setRequired(false)
          ),
          new ActionRowBuilder<TextInputBuilder>().addComponents(
            new TextInputBuilder()
              .setCustomId('autorole_id')
              .setLabel('ID du rôle auto à l’arrivée (vide = aucun)')
              .setPlaceholder('Ex. 123456789012345678')
              .setValue(cfg.autoroleId || '')
              .setStyle(TextInputStyle.Short)
              .setRequired(false)
          )
        );
        await interaction.showModal(modal);
        return;
      } else if (action === 'casino_clear_role') {
        cfg.casinoAccessRoleId = null;
        section = 'casino_access';
      } else if (action === 'casino_send_panel') {
        if (!cfg.casinoAccessRoleId) {
          await interaction.reply({
            content: '⚠️ Choisissez d’abord un **rôle Accès Casino** avant de poster le panel.',
            ephemeral: true,
          });
          return;
        }
        let targetChannel: GuildTextBasedChannel | null = null;
        if (cfg.casinoAccessChannelId) {
          const fetched = await guild.channels
            .fetch(cfg.casinoAccessChannelId)
            .catch(() => null);
          if (fetched && fetched.isTextBased() && !fetched.isDMBased() && 'send' in fetched) {
            targetChannel = fetched;
          }
        }
        if (!targetChannel) {
          const autoCh = guild.channels.cache.find(
            (ch) =>
              ch.type === ChannelType.GuildText &&
              /acces[-_\s]*casinos?/i.test(ch.name)
          );
          if (autoCh && autoCh.isTextBased() && !autoCh.isDMBased() && 'send' in autoCh) {
            targetChannel = autoCh;
          }
        }
        if (
          !targetChannel &&
          interaction.channel &&
          interaction.channel.isTextBased() &&
          !interaction.channel.isDMBased() &&
          'send' in interaction.channel
        ) {
          targetChannel = interaction.channel as GuildTextBasedChannel;
        }
        if (!targetChannel) {
          await interaction.reply({
            content: '❌ Impossible de trouver un salon texte valide pour poster le panel Casino.',
            ephemeral: true,
          });
          return;
        }
        await targetChannel.send(buildCasinoReactRolePanel(guild, cfg));
        await interaction.reply({
          content: `🎰 Le panel **React-Rôle Casino** a été publié dans <#${targetChannel.id}> !`,
          ephemeral: true,
        });
        return;
      } else if (action === 'modal_casino_access') {
        const modal = new ModalBuilder()
          .setCustomId('cfg:submit_casino_access')
          .setTitle('Accès Casino (ID Rôle / Salon)');
        modal.addComponents(
          new ActionRowBuilder<TextInputBuilder>().addComponents(
            new TextInputBuilder()
              .setCustomId('casino_role_id')
              .setLabel('ID du rôle Accès Casino (vide = aucun)')
              .setPlaceholder('Ex. 123456789012345678')
              .setValue(cfg.casinoAccessRoleId || '')
              .setStyle(TextInputStyle.Short)
              .setRequired(false)
          ),
          new ActionRowBuilder<TextInputBuilder>().addComponents(
            new TextInputBuilder()
              .setCustomId('casino_channel_id')
              .setLabel('ID du salon #acces-casinos (vide = auto)')
              .setPlaceholder('Ex. 123456789012345678')
              .setValue(cfg.casinoAccessChannelId || '')
              .setStyle(TextInputStyle.Short)
              .setRequired(false)
          )
        );
        await interaction.showModal(modal);
        return;
      } else if (action === 'modal_eco') {
        const modal = new ModalBuilder()
          .setCustomId('cfg:submit_eco')
          .setTitle('Réglages Économie');
        modal.addComponents(
          new ActionRowBuilder<TextInputBuilder>().addComponents(
            new TextInputBuilder()
              .setCustomId('voice_gain')
              .setLabel('Coins gagnés par minute en vocal')
              .setValue(String(cfg.ecoSettings.voiceGainPerMin))
              .setStyle(TextInputStyle.Short)
              .setRequired(true)
          ),
          new ActionRowBuilder<TextInputBuilder>().addComponents(
            new TextInputBuilder()
              .setCustomId('abuse_limit')
              .setLabel('Limite rob/hack par jour (0 = illimité)')
              .setValue(String(cfg.ecoSettings.abuseLimitPerDay))
              .setStyle(TextInputStyle.Short)
              .setRequired(true)
          )
        );
        await interaction.showModal(modal);
        return;
      }

      botStorage.saveSoon();
      await interaction.update(buildConfigPanel(guild, section, ticketCat));
      return;
    }

    if (interaction.isModalSubmit() && interaction.customId === 'cfg:submit_general') {
      const p = interaction.fields.getTextInputValue('prefix').trim().slice(0, 3);
      const c = interaction.fields.getTextInputValue('color').trim();
      if (p) cfg.prefix = p;
      if (/^#[0-9a-fA-F]{6}$/.test(c)) cfg.themeColor = c.toUpperCase();
      botStorage.saveSoon();
      await interaction.reply({...buildConfigPanel(guild, 'general'), ephemeral: true});
      return;
    }

    if (interaction.isModalSubmit() && interaction.customId === 'cfg:submit_join_counter') {
      const rawVoiceId = interaction.fields
        .getTextInputValue('member_voice_id')
        .trim()
        .replace(/[<#>]/g, '');
      const rawRoleId = interaction.fields
        .getTextInputValue('autorole_id')
        .trim()
        .replace(/[<@&>]/g, '');

      const notices: string[] = [];

      if (!rawVoiceId) {
        cfg.memberCountVoiceChannelId = null;
        notices.push('• **Salon vocal Membres :** désactivé.');
      } else if (!/^\d{17,20}$/.test(rawVoiceId)) {
        notices.push(`• **Salon vocal Membres :** ID invalide (\`${rawVoiceId}\`).`);
      } else {
        const ch = await guild.channels.fetch(rawVoiceId).catch(() => null);
        if (!ch) {
          notices.push(`• **Salon vocal Membres :** salon introuvable (\`${rawVoiceId}\`).`);
        } else if (
          ch.type !== ChannelType.GuildVoice &&
          ch.type !== ChannelType.GuildStageVoice
        ) {
          notices.push(`• **Salon vocal Membres :** <#${ch.id}> n’est pas un salon vocal.`);
        } else {
          cfg.memberCountVoiceChannelId = ch.id;
          const syncRes = await syncMemberCountVoiceChannel(guild, cfg);
          if (syncRes.ok) {
            notices.push(
              `• **Salon vocal Membres :** <#${ch.id}> configuré et renommé en \`${syncRes.channelName}\` *(actualisé toutes les minutes)*.`
            );
          } else {
            notices.push(
              `• **Salon vocal Membres :** <#${ch.id}> enregistré, mais ${syncRes.reason}`
            );
          }
        }
      }

      if (!rawRoleId) {
        cfg.autoroleId = null;
        notices.push('• **Rôle auto à l’arrivée :** désactivé.');
      } else if (!/^\d{17,20}$/.test(rawRoleId)) {
        notices.push(`• **Rôle auto à l’arrivée :** ID invalide (\`${rawRoleId}\`).`);
      } else {
        const role = await guild.roles.fetch(rawRoleId).catch(() => null);
        if (!role) {
          notices.push(`• **Rôle auto à l’arrivée :** rôle introuvable (\`${rawRoleId}\`).`);
        } else {
          cfg.autoroleId = role.id;
          notices.push(
            `• **Rôle auto à l’arrivée :** <@&${role.id}> sera ajouté à chaque nouveau membre.`
          );
        }
      }

      botStorage.saveSoon();
      await interaction.reply({
        content: notices.join('\n'),
        ...buildConfigPanel(guild, 'general'),
        ephemeral: true,
      });
      return;
    }

    if (interaction.isModalSubmit() && interaction.customId === 'cfg:submit_casino_access') {
      const rawRoleId = interaction.fields
        .getTextInputValue('casino_role_id')
        .trim()
        .replace(/[<@&>]/g, '');
      const rawChannelId = interaction.fields
        .getTextInputValue('casino_channel_id')
        .trim()
        .replace(/[<#>]/g, '');

      const notices: string[] = [];

      if (!rawRoleId) {
        cfg.casinoAccessRoleId = null;
        notices.push('• **Rôle Accès Casino :** effacé.');
      } else if (!/^\d{17,20}$/.test(rawRoleId)) {
        notices.push(`• **Rôle Accès Casino :** ID invalide (\`${rawRoleId}\`).`);
      } else {
        const role = await guild.roles.fetch(rawRoleId).catch(() => null);
        if (!role) {
          notices.push(`• **Rôle Accès Casino :** rôle introuvable (\`${rawRoleId}\`).`);
        } else {
          cfg.casinoAccessRoleId = role.id;
          notices.push(`• **Rôle Accès Casino :** <@&${role.id}> enregistré.`);
        }
      }

      if (!rawChannelId) {
        cfg.casinoAccessChannelId = null;
        notices.push('• **Salon Accès Casino :** mode auto (`#acces-casinos` ou salon actuel).');
      } else if (!/^\d{17,20}$/.test(rawChannelId)) {
        notices.push(`• **Salon Accès Casino :** ID invalide (\`${rawChannelId}\`).`);
      } else {
        const ch = await guild.channels.fetch(rawChannelId).catch(() => null);
        if (!ch || ch.type !== ChannelType.GuildText) {
          notices.push(`• **Salon Accès Casino :** salon texte introuvable (\`${rawChannelId}\`).`);
        } else {
          cfg.casinoAccessChannelId = ch.id;
          notices.push(`• **Salon Accès Casino :** <#${ch.id}> enregistré.`);
        }
      }

      botStorage.saveSoon();
      await interaction.reply({
        content: notices.join('\n'),
        ...buildConfigPanel(guild, 'casino_access'),
        ephemeral: true,
      });
      return;
    }

    if (interaction.isButton() && interaction.customId === 'casino_access:toggle') {
      if (!cfg.casinoAccessRoleId) {
        await interaction.reply({
          content: '⚠️ Aucun rôle d’accès Casino n’est configuré pour le moment (`+config casino`).',
          ephemeral: true,
        });
        return;
      }
      const member = await guild.members.fetch(interaction.user.id).catch(() => null);
      if (!member) return;
      const role = await guild.roles.fetch(cfg.casinoAccessRoleId).catch(() => null);
      if (!role) {
        await interaction.reply({
          content: '❌ Le rôle Casino configuré est introuvable sur ce serveur.',
          ephemeral: true,
        });
        return;
      }
      try {
        if (member.roles.cache.has(role.id)) {
          await member.roles.remove(role.id, 'React-rôle accès Casino (retrait)');
          await interaction.reply({
            content: `❌ Le rôle <@&${role.id}> t’a été retiré.`,
            ephemeral: true,
          });
        } else {
          await member.roles.add(role.id, 'React-rôle accès Casino (ajout)');
          await interaction.reply({
            content: `🎰 Bienvenue ! Le rôle <@&${role.id}> t’a été ajouté. Bon jeu dans les casinos !`,
            ephemeral: true,
          });
        }
      } catch {
        await interaction.reply({
          content: '❌ Impossible de modifier ce rôle (vérifie que le rôle du bot est placé **au-dessus** du rôle Casino et qu’il a la permission **Gérer les rôles**).',
          ephemeral: true,
        });
      }
      return;
    }

    if (interaction.isModalSubmit() && interaction.customId === 'cfg:submit_eco') {
      const vg = Number.parseInt(interaction.fields.getTextInputValue('voice_gain'), 10);
      const lim = Number.parseInt(interaction.fields.getTextInputValue('abuse_limit'), 10);
      if (Number.isFinite(vg) && vg >= 0) cfg.ecoSettings.voiceGainPerMin = vg;
      if (Number.isFinite(lim) && lim >= 0) cfg.ecoSettings.abuseLimitPerDay = lim;
      botStorage.saveSoon();
      await interaction.reply({...buildConfigPanel(guild, 'eco_tickets'), ephemeral: true});
      return;
    }

    // 3. Giveaway Builder & Participation
    if (interaction.isStringSelectMenu() && interaction.customId === 'gw:draft_theme') {
      const draft = giveawayDrafts.get(interaction.user.id);
      if (!draft) return;
      draft.cardTheme = interaction.values[0] as WinnerCardTheme;
      await interaction.update(buildGiveawayDraftPanel(guild, draft));
      return;
    }

    if (interaction.isChannelSelectMenu() && interaction.customId === 'gw:draft_channel') {
      const draft = giveawayDrafts.get(interaction.user.id);
      if (!draft) return;
      draft.channelId = interaction.values[0];
      await interaction.update(buildGiveawayDraftPanel(guild, draft));
      return;
    }

    if (interaction.isButton() && interaction.customId === 'gw:draft_modal') {
      const draft = giveawayDrafts.get(interaction.user.id);
      if (!draft) return;
      const modal = new ModalBuilder()
        .setCustomId('gw:draft_modal_submit')
        .setTitle('Personnaliser le Giveaway');
      modal.addComponents(
        new ActionRowBuilder<TextInputBuilder>().addComponents(
          new TextInputBuilder().setCustomId('prize').setLabel('Lot à gagner').setValue(draft.prize).setStyle(TextInputStyle.Short).setRequired(true)
        ),
        new ActionRowBuilder<TextInputBuilder>().addComponents(
          new TextInputBuilder().setCustomId('duration').setLabel('Durée (ex. 10m, 2h, 1j)').setValue('1h').setStyle(TextInputStyle.Short).setRequired(true)
        ),
        new ActionRowBuilder<TextInputBuilder>().addComponents(
          new TextInputBuilder().setCustomId('winners').setLabel('Nombre de gagnants').setValue(String(draft.winnersCount)).setStyle(TextInputStyle.Short).setRequired(true)
        ),
        new ActionRowBuilder<TextInputBuilder>().addComponents(
          new TextInputBuilder().setCustomId('emoji').setLabel('Émoji personnalisé (Unicode ou <:nom:id>)').setValue(draft.emoji).setStyle(TextInputStyle.Short).setRequired(true)
        ),
        new ActionRowBuilder<TextInputBuilder>().addComponents(
          new TextInputBuilder().setCustomId('description').setLabel('Description').setValue(draft.description).setStyle(TextInputStyle.Paragraph).setRequired(false)
        )
      );
      await interaction.showModal(modal);
      return;
    }

    if (interaction.isModalSubmit() && interaction.customId === 'gw:draft_modal_submit') {
      const draft = giveawayDrafts.get(interaction.user.id);
      if (!draft) return;
      draft.prize = interaction.fields.getTextInputValue('prize').trim() || draft.prize;
      const parsedDur = parseDurationMs(interaction.fields.getTextInputValue('duration'));
      if (parsedDur) draft.durationMs = parsedDur;
      const w = Number.parseInt(interaction.fields.getTextInputValue('winners'), 10);
      if (Number.isFinite(w) && w >= 1 && w <= 20) draft.winnersCount = w;
      draft.emoji = interaction.fields.getTextInputValue('emoji').trim() || '🎉';
      draft.description = interaction.fields.getTextInputValue('description').trim();
      await interaction.reply({...buildGiveawayDraftPanel(guild, draft), ephemeral: true});
      return;
    }

    if (interaction.isButton() && interaction.customId === 'gw:draft_cancel') {
      giveawayDrafts.delete(interaction.user.id);
      await interaction.update({content: '❌ Création du giveaway annulée.', embeds: [], components: []});
      return;
    }

    if (interaction.isButton() && interaction.customId === 'gw:draft_launch') {
      const draft = giveawayDrafts.get(interaction.user.id);
      if (!draft) return;
      const chId = draft.channelId || interaction.channelId;
      const ch = await guild.channels.fetch(chId).catch(() => null);
      if (!ch || !ch.isTextBased() || ch.isDMBased() || !('send' in ch)) return;

      const gwId = crypto.randomUUID().slice(0, 8);
      const endsAt = Date.now() + draft.durationMs;
      const embed = buildGiveawayLiveEmbed({
        id: gwId,
        prize: draft.prize,
        description: draft.description,
        endsAt,
        winnersCount: draft.winnersCount,
        participantsCount: 0,
        hostId: draft.hostId,
        emoji: draft.emoji,
        theme: draft.cardTheme,
        ended: false,
      });

      const joinBtn = new ButtonBuilder()
        .setCustomId(`gw:join:${gwId}`)
        .setLabel('Participer — 0')
        .setStyle(ButtonStyle.Primary);
      // Try setting custom emoji cleanly (fallback if invalid format)
      try {
        joinBtn.setEmoji(draft.emoji);
      } catch {
        joinBtn.setEmoji('🎉');
      }

      const posted = await ch.send({
        embeds: [embed],
        components: [new ActionRowBuilder<ButtonBuilder>().addComponents(joinBtn)],
      });

      cfg.giveaways.push({
        id: gwId,
        guildId: guild.id,
        channelId: chId,
        messageId: posted.id,
        hostId: draft.hostId,
        prize: draft.prize,
        description: draft.description,
        winnersCount: draft.winnersCount,
        emoji: draft.emoji,
        cardTheme: draft.cardTheme,
        endsAt,
        participants: [],
        ended: false,
      });
      botStorage.saveSoon();
      giveawayDrafts.delete(interaction.user.id);
      await interaction.update({content: `🚀 Giveaway lancé dans <#${chId}> !`, embeds: [], components: []});
      return;
    }

    if (interaction.isButton() && interaction.customId.startsWith('gw:join:')) {
      const gwId = interaction.customId.split(':')[2];
      const gw = cfg.giveaways.find((g) => g.id === gwId);
      if (!gw || gw.ended) {
        await interaction.reply({content: 'Ce giveaway est déjà terminé.', ephemeral: true});
        return;
      }
      if (gw.paused) {
        await interaction.reply({content: '⏸️ Ce giveaway est actuellement en pause.', ephemeral: true});
        return;
      }
      const already = gw.participants.includes(interaction.user.id);
      if (already) {
        gw.participants = gw.participants.filter((id) => id !== interaction.user.id);
      } else {
        gw.participants.push(interaction.user.id);
      }
      botStorage.saveSoon();

      const updatedEmbed = buildGiveawayLiveEmbed({
        id: gw.id,
        prize: gw.prize,
        description: gw.description,
        endsAt: gw.endsAt,
        winnersCount: gw.winnersCount,
        participantsCount: gw.participants.length,
        hostId: gw.hostId,
        emoji: gw.emoji,
        theme: gw.cardTheme,
        ended: false,
      });
      const joinBtn = new ButtonBuilder()
        .setCustomId(`gw:join:${gw.id}`)
        .setLabel(`Participer — ${gw.participants.length}`)
        .setStyle(ButtonStyle.Primary);
      try {
        joinBtn.setEmoji(gw.emoji);
      } catch {
        joinBtn.setEmoji('🎉');
      }
      await interaction.update({
        embeds: [updatedEmbed],
        components: [new ActionRowBuilder<ButtonBuilder>().addComponents(joinBtn)],
      });
      return;
    }

    // 4. Role selection menus (.addrole / .delrole / .allowrole / .rolemenu)
    if (interaction.isRoleSelectMenu() && interaction.customId.startsWith('addrole_sel:')) {
      const targetId = interaction.customId.split(':')[1];
      const target = await guild.members.fetch(targetId).catch(() => null);
      if (!target) return;
      for (const rId of interaction.values) {
        await target.roles.add(rId).catch(() => {});
      }
      await interaction.update({
        embeds: [replyEmbed(cfg, '✅ Rôles ajoutés', `${interaction.values.map((r) => `<@&${r}>`).join(', ')} ajouté(s) à <@${targetId}>.`)],
        components: [],
      });
      return;
    }

    if (interaction.isStringSelectMenu() && interaction.customId.startsWith('delrole_sel:')) {
      const targetId = interaction.customId.split(':')[1];
      const target = await guild.members.fetch(targetId).catch(() => null);
      if (!target) return;
      await target.roles.remove(interaction.values).catch(() => {});
      await interaction.update({
        embeds: [replyEmbed(cfg, '✅ Rôles retirés', `${interaction.values.map((r) => `<@&${r}>`).join(', ')} retiré(s) à <@${targetId}>.`)],
        components: [],
      });
      return;
    }

    if (interaction.isStringSelectMenu() && interaction.customId.startsWith('allowrole_sel:')) {
      const roleId = interaction.customId.split(':')[1];
      const role = await guild.roles.fetch(roleId).catch(() => null);
      if (!role) return;
      const flags = interaction.values
        .map((v) => PermissionsBitField.Flags[v as keyof typeof PermissionsBitField.Flags])
        .filter(Boolean);
      const nextPerms = new PermissionsBitField(role.permissions.bitfield).add(...flags);
      await role.setPermissions(nextPerms);
      await interaction.update({
        embeds: [replyEmbed(cfg, '✅ Permissions accordées', `<@&${role.id}> a reçu : ${interaction.values.join(', ')}.`)],
        components: [],
      });
      return;
    }

    if (interaction.isButton() && interaction.customId.startsWith('rolemenu:toggle:')) {
      const roleId = interaction.customId.split(':')[2];
      const member = await guild.members.fetch(interaction.user.id);
      if (member.roles.cache.has(roleId)) {
        await member.roles.remove(roleId);
        await interaction.reply({content: `➖ Rôle <@&${roleId}> retiré.`, ephemeral: true});
      } else {
        await member.roles.add(roleId);
        await interaction.reply({content: `➕ Rôle <@&${roleId}> ajouté.`, ephemeral: true});
      }
      return;
    }

    // 5. Polls & Suggestions
    if (interaction.isButton() && (interaction.customId === 'poll:yes' || interaction.customId === 'poll:no')) {
      const data = cfg.suggestionVotes[interaction.message.id];
      if (!data) return;
      const uid = interaction.user.id;
      data.up = data.up.filter((x) => x !== uid);
      data.down = data.down.filter((x) => x !== uid);
      if (interaction.customId === 'poll:yes') data.up.push(uid);
      else data.down.push(uid);
      botStorage.saveSoon();

      const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder().setCustomId('poll:yes').setLabel(`Pour (${data.up.length})`).setEmoji('✅').setStyle(ButtonStyle.Success),
        new ButtonBuilder().setCustomId('poll:no').setLabel(`Contre (${data.down.length})`).setEmoji('👎').setStyle(ButtonStyle.Danger)
      );
      await interaction.update({components: [row]});
      return;
    }

    // 6. Tickets & Voicemaster Buttons & Select Menus
    if (
      (interaction.isStringSelectMenu() && interaction.customId === 'ticket:select_open') ||
      (interaction.isButton() && interaction.customId.startsWith('ticket:open:'))
    ) {
      const rawKey = interaction.isStringSelectMenu()
        ? interaction.values[0]
        : interaction.customId.split(':')[2];
      const mappedKey: TicketCategoryKey =
        rawKey === 'gs' ||
        rawKey === 'co' ||
        rawKey === 'rgv' ||
        rawKey === 'ga' ||
        rawKey === 'gp' ||
        rawKey === 'autres'
          ? rawKey
          : rawKey === 'plainte'
            ? 'ga'
            : rawKey === 'partenariat'
              ? 'gp'
              : 'autres';

      const catCfg = cfg.ticketCategories[mappedKey];
      const discordCategory = await ensureTicketDiscordCategory(guild, cfg, mappedKey);

      const overwrites: Array<{id: string; allow?: bigint[]; deny?: bigint[]}> = [
        {id: guild.id, deny: [PermissionsBitField.Flags.ViewChannel]},
        {
          id: interaction.user.id,
          allow: [
            PermissionsBitField.Flags.ViewChannel,
            PermissionsBitField.Flags.SendMessages,
            PermissionsBitField.Flags.ReadMessageHistory,
            PermissionsBitField.Flags.AttachFiles,
            PermissionsBitField.Flags.EmbedLinks,
          ],
        },
      ];

      if (guild.client.user?.id) {
        overwrites.push({
          id: guild.client.user.id,
          allow: [
            PermissionsBitField.Flags.ViewChannel,
            PermissionsBitField.Flags.SendMessages,
            PermissionsBitField.Flags.ManageChannels,
            PermissionsBitField.Flags.ManageThreads,
          ],
        });
      }

      for (const rId of catCfg.staffRoleIds) {
        overwrites.push({
          id: rId,
          allow: [
            PermissionsBitField.Flags.ViewChannel,
            PermissionsBitField.Flags.SendMessages,
            PermissionsBitField.Flags.ReadMessageHistory,
            PermissionsBitField.Flags.ManageMessages,
            PermissionsBitField.Flags.AttachFiles,
            PermissionsBitField.Flags.ManageThreads,
          ],
        });
      }

      const cleanUser = interaction.user.username.toLowerCase().replace(/[^a-z0-9-_]/g, '') || 'membre';
      const ch = await guild.channels.create({
        name: `${catCfg.key}-${cleanUser}`.slice(0, 90),
        type: ChannelType.GuildText,
        parent: discordCategory?.id ?? undefined,
        permissionOverwrites: overwrites,
        reason: `Ticket ouvert par ${interaction.user.tag} (${catCfg.label})`,
      });

      cfg.activeTickets[ch.id] = {
        ownerId: interaction.user.id,
        categoryKey: mappedKey,
        claimedBy: null,
        createdAt: Date.now(),
      };
      botStorage.saveSoon();

      const welcomePayload = buildTicketWelcomeMessage(guild, interaction.user.id, catCfg, null);
      await ch.send(welcomePayload);

      await interaction.reply({
        content: `✅ Votre ticket **${catCfg.emoji} ${catCfg.label}** a été ouvert : <#${ch.id}>`,
        ephemeral: true,
      });
      return;
    }

    if (interaction.isButton() && interaction.customId.startsWith('ticket:btn:')) {
      const action = interaction.customId.split(':')[2];
      const chId = interaction.channelId;
      if (!chId) return;
      const ticket = cfg.activeTickets[chId];
      const catKey: TicketCategoryKey = ticket?.categoryKey || 'autres';
      const catCfg = cfg.ticketCategories[catKey];

      if (action === 'claim') {
        if (ticket) {
          ticket.claimedBy = interaction.user.id;
          botStorage.saveSoon();
          const refreshed = buildTicketWelcomeMessage(guild, ticket.ownerId, catCfg, interaction.user.id);
          await interaction.update({
            embeds: refreshed.embeds,
            components: refreshed.components,
          });
          if (interaction.channel && 'send' in interaction.channel) {
            await interaction.channel.send({
              embeds: [
                replyEmbed(
                  cfg,
                  '✋ Ticket pris en charge',
                  `<@${interaction.user.id}> s’occupe désormais de ce ticket.`
                ),
              ],
            });
          }
        } else {
          await interaction.reply({
            content: `✅ Ticket pris en charge par <@${interaction.user.id}>.`,
          });
        }
        return;
      }

      if (action === 'private_thread') {
        if (!interaction.channel || interaction.channel.type !== ChannelType.GuildText) {
          await interaction.reply({content: '❌ Impossible de créer un fil ici.', ephemeral: true});
          return;
        }
        const thread = await interaction.channel.threads.create({
          name: `🔒-fil-staff-${catKey}`,
          type: ChannelType.PrivateThread,
          invitable: false,
          reason: `Fil privé staff ouvert par ${interaction.user.tag}`,
        });
        const staffPing =
          catCfg.staffRoleIds.length > 0
            ? catCfg.staffRoleIds.map((id) => `<@&${id}>`).join(' ')
            : '';
        await thread.send({
          content: `🔒 **Fil privé réservé au staff** ouvert par <@${interaction.user.id}> ${staffPing}`.trim(),
        });
        await interaction.reply({
          content: `🔒 Fil privé staff créé : <#${thread.id}>`,
          ephemeral: true,
        });
        return;
      }

      if (action === 'rename') {
        const modal = new ModalBuilder()
          .setCustomId('ticket:modal:rename')
          .setTitle('Renommer le ticket');
        modal.addComponents(
          new ActionRowBuilder<TextInputBuilder>().addComponents(
            new TextInputBuilder()
              .setCustomId('new_name')
              .setLabel('Nouveau nom du salon')
              .setPlaceholder('Ex: gs-resolu-talyx')
              .setStyle(TextInputStyle.Short)
              .setRequired(true)
          )
        );
        await interaction.showModal(modal);
        return;
      }

      if (action === 'add_member') {
        const row = new ActionRowBuilder<UserSelectMenuBuilder>().addComponents(
          new UserSelectMenuBuilder()
            .setCustomId('ticket:user_add')
            .setPlaceholder('Sélectionnez le membre à ajouter au ticket...')
            .setMinValues(1)
            .setMaxValues(5)
        );
        await interaction.reply({
          content: '👤 Choisissez le(s) membre(s) à ajouter à ce ticket :',
          components: [row],
          ephemeral: true,
        });
        return;
      }

      if (action === 'close') {
        delete cfg.activeTickets[chId];
        botStorage.saveSoon();
        await interaction.reply({
          embeds: [
            replyEmbed(
              cfg,
              '🔒 Fermeture du ticket',
              `Ticket fermé par <@${interaction.user.id}>. Suppression du salon dans 3 secondes...`,
              0xdc2626
            ),
          ],
        });
        await sendGuildLog(
          guild,
          '🎫 Ticket fermé',
          `Salon \`#${interaction.channel && 'name' in interaction.channel ? interaction.channel.name : chId}\` (${catCfg.label}) fermé par <@${interaction.user.id}>.`
        );
        setTimeout(() => {
          void interaction.channel?.delete().catch(() => {});
        }, 3000);
        return;
      }
    }

    if (interaction.isModalSubmit() && interaction.customId === 'ticket:modal:rename') {
      const nextName = interaction.fields
        .getTextInputValue('new_name')
        .trim()
        .toLowerCase()
        .replace(/\s+/g, '-')
        .slice(0, 90);
      if (interaction.channel && 'setName' in interaction.channel && nextName) {
        await interaction.channel.setName(nextName).catch(() => {});
        await interaction.reply({
          embeds: [replyEmbed(cfg, '✏️ Ticket renommé', `Le salon s’appelle désormais **#${nextName}**.`)],
        });
      }
      return;
    }

    if (interaction.isUserSelectMenu() && interaction.customId === 'ticket:user_add') {
      if (interaction.channel && 'permissionOverwrites' in interaction.channel) {
        for (const uid of interaction.values) {
          await interaction.channel.permissionOverwrites
            .edit(uid, {
              ViewChannel: true,
              SendMessages: true,
              ReadMessageHistory: true,
              AttachFiles: true,
            })
            .catch(() => {});
        }
        await interaction.update({
          content: `✅ Membre(s) ajouté(s) au ticket : ${interaction.values.map((u) => `<@${u}>`).join(', ')}`,
          components: [],
        });
        if ('send' in interaction.channel) {
          await interaction.channel.send({
            embeds: [
              replyEmbed(
                cfg,
                '➕ Membre(s) ajouté(s)',
                `${interaction.values.map((u) => `<@${u}>`).join(', ')} a été ajouté au ticket par <@${interaction.user.id}>.`
              ),
            ],
          });
        }
      }
      return;
    }

    if (interaction.isButton() && interaction.customId.startsWith('vm:')) {
      const member = await guild.members.fetch(interaction.user.id);
      const vc = member.voice.channel;
      if (!vc || cfg.tempVoiceChannels[vc.id]?.ownerId !== member.id) {
        await interaction.reply({content: '❌ Vous devez être dans votre salon Voicemaster.', ephemeral: true});
        return;
      }
      const act = interaction.customId.split(':')[1];
      if (act === 'lock') {
        await vc.permissionOverwrites.edit(guild.id, {Connect: false});
        await interaction.reply({content: '🔒 Salon vocal verrouillé.', ephemeral: true});
      } else if (act === 'unlock') {
        await vc.permissionOverwrites.edit(guild.id, {Connect: null});
        await interaction.reply({content: '🔓 Salon vocal déverrouillé.', ephemeral: true});
      } else if (act === 'limit') {
        await vc.setUserLimit(vc.userLimit === 0 ? 5 : 0);
        await interaction.reply({content: `👥 Limite réglée sur **${vc.userLimit || 'illimitée'}**.`, ephemeral: true});
      } else if (act === 'rename') {
        await vc.setName(`🔊 Salon de ${member.displayName}`);
        await interaction.reply({content: '✏️ Salon renommé.', ephemeral: true});
      }
      return;
    }

    // 7. Personal Role Customizer (.rp)
    if (interaction.isButton() && interaction.customId === 'rp:customize') {
      const eco = botStorage.getMember(guild.id, interaction.user.id);
      if (eco.voiceMinutes < cfg.rpConfig.minVoiceMinutes && eco.messagesCount < cfg.rpConfig.minMessages) {
        await interaction.reply({
          content: `❌ Vous devez atteindre **${cfg.rpConfig.minVoiceMinutes} min** de vocal ou **${cfg.rpConfig.minMessages}** messages.`,
          ephemeral: true,
        });
        return;
      }
      const modal = new ModalBuilder().setCustomId('rp:submit').setTitle('Votre rôle personnalisé');
      modal.addComponents(
        new ActionRowBuilder<TextInputBuilder>().addComponents(
          new TextInputBuilder().setCustomId('name').setLabel('Nom du rôle').setStyle(TextInputStyle.Short).setRequired(true)
        ),
        new ActionRowBuilder<TextInputBuilder>().addComponents(
          new TextInputBuilder().setCustomId('color').setLabel('Couleur Hex (ex. #F472B6)').setValue('#F472B6').setStyle(TextInputStyle.Short).setRequired(true)
        )
      );
      await interaction.showModal(modal);
      return;
    }

    if (interaction.isModalSubmit() && interaction.customId === 'rp:submit') {
      const eco = botStorage.getMember(guild.id, interaction.user.id);
      const name = interaction.fields.getTextInputValue('name').trim().slice(0, 32);
      const hex = interaction.fields.getTextInputValue('color').trim();
      const color = resolveEmbedColor(hex);
      const member = await guild.members.fetch(interaction.user.id);
      let role = eco.personalRoleId ? await guild.roles.fetch(eco.personalRoleId).catch(() => null) : null;
      if (role) {
        await role.edit({name, color});
      } else {
        role = await guild.roles.create({name, color});
        eco.personalRoleId = role.id;
        await member.roles.add(role);
      }
      botStorage.saveSoon();
      await interaction.reply({content: `✅ Rôle personnalisé <@&${role.id}> prêt !`, ephemeral: true});
      return;
    }

    // 8. Casino, Drop, Gift, Enchère & Embed Builder
    if (interaction.isButton() && interaction.customId.startsWith('casino:')) {
      const [, game, betRaw] = interaction.customId.split(':');
      const bet = Number.parseInt(betRaw, 10);
      const eco = botStorage.getMember(guild.id, interaction.user.id);
      if (eco.pocket < bet) {
        await interaction.reply({content: `❌ Il vous faut **${bet} coins** en poche.`, ephemeral: true});
        return;
      }
      eco.pocket -= bet;
      const win = Math.random() < 0.45;
      const mult = game === 'slots' ? 3 : game === 'roulette' ? 2.5 : 2;
      if (win) {
        const prize = Math.round(bet * mult);
        eco.pocket += prize;
        botStorage.saveSoon();
        await interaction.reply({content: `🎉 **Gagné !** Vous remportez **+${prize} coins** au ${game} !`, ephemeral: true});
      } else {
        botStorage.saveSoon();
        await interaction.reply({content: `😢 Perdu **${bet} coins** au ${game}. Retentez votre chance !`, ephemeral: true});
      }
      return;
    }

    if (interaction.isButton() && interaction.customId.startsWith('drop:')) {
      const dropId = interaction.customId.split(':')[1];
      const drop = activeDrops.get(dropId);
      if (!drop || drop.claimed) {
        await interaction.reply({content: 'Trop tard, ces coins ont déjà été récupérés !', ephemeral: true});
        return;
      }
      drop.claimed = true;
      const eco = botStorage.getMember(guild.id, interaction.user.id);
      eco.pocket += drop.amount;
      botStorage.saveSoon();
      await interaction.update({
        embeds: [replyEmbed(cfg, '🪙 Coins récupérés !', `<@${interaction.user.id}> a raflé les **${drop.amount.toLocaleString('fr-FR')} coins** !`)],
        components: [],
      });
      return;
    }

    if (interaction.isButton() && interaction.customId.startsWith('gift:')) {
      const [, gid, idxRaw] = interaction.customId.split(':');
      const game = activeGifts.get(gid);
      if (!game || game.userId !== interaction.user.id) return;
      activeGifts.delete(gid);
      const picked = Number.parseInt(idxRaw, 10);
      const eco = botStorage.getMember(guild.id, interaction.user.id);
      if (picked === game.winningIndex) {
        const win = game.bet * 3;
        eco.pocket += win;
        botStorage.saveSoon();
        await interaction.update({
          embeds: [replyEmbed(cfg, '🎉 Carte gagnante !', `Vous avez trouvé la bonne carte et gagnez **+${win} coins** !`)],
          components: [],
        });
      } else {
        await interaction.update({
          embeds: [replyEmbed(cfg, '❌ Mauvaise carte', `La bonne carte était la **Carte ${game.winningIndex + 1}**.`, 0xdc2626)],
          components: [],
        });
      }
      return;
    }

    if (interaction.isButton() && interaction.customId === 'enchere:modal') {
      const modal = new ModalBuilder().setCustomId('enchere:modal_submit').setTitle('Configurer l’enchère');
      modal.addComponents(
        new ActionRowBuilder<TextInputBuilder>().addComponents(
          new TextInputBuilder().setCustomId('lot').setLabel('Lot mis aux enchères').setStyle(TextInputStyle.Short).setRequired(true)
        ),
        new ActionRowBuilder<TextInputBuilder>().addComponents(
          new TextInputBuilder().setCustomId('price').setLabel('Mise de départ (coins)').setValue('500').setStyle(TextInputStyle.Short).setRequired(true)
        )
      );
      await interaction.showModal(modal);
      return;
    }

    if (interaction.isModalSubmit() && interaction.customId === 'enchere:modal_submit') {
      const lot = interaction.fields.getTextInputValue('lot').trim();
      const price = Math.max(50, Number.parseInt(interaction.fields.getTextInputValue('price'), 10) || 500);
      auctionDrafts.set(interaction.user.id, {lot, startPrice: price, durationMs: 120_000});
      await interaction.reply({content: `✅ Enchère prête : **${lot}** (départ \`${price} coins\`). Cliquez sur **Lancer l’enchère**.`, ephemeral: true});
      return;
    }

    if (interaction.isButton() && interaction.customId === 'enchere:launch') {
      const draft = auctionDrafts.get(interaction.user.id);
      if (!draft) return;
      const id = crypto.randomUUID().slice(0, 6);
      activeAuctions.set(id, {
        lot: draft.lot,
        currentBid: draft.startPrice,
        leaderId: null,
        endsAt: Date.now() + draft.durationMs,
        channelId: interaction.channelId,
      });
      const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder().setCustomId(`enchere:bid:${id}:100`).setLabel('+100 coins').setStyle(ButtonStyle.Primary),
        new ButtonBuilder().setCustomId(`enchere:bid:${id}:500`).setLabel('+500 coins').setStyle(ButtonStyle.Success)
      );
      await interaction.update({
        embeds: [replyEmbed(cfg, `🔨 Enchère : ${draft.lot}`, `Mise actuelle : **${draft.startPrice} coins**\nMeneur : Personne`)],
        components: [row],
      });
      return;
    }

    if (interaction.isButton() && interaction.customId.startsWith('enchere:bid:')) {
      const [, , id, incRaw] = interaction.customId.split(':');
      const auc = activeAuctions.get(id);
      if (!auc || Date.now() > auc.endsAt) {
        await interaction.reply({content: 'Enchère terminée.', ephemeral: true});
        return;
      }
      const inc = Number.parseInt(incRaw, 10);
      const nextBid = auc.currentBid + inc;
      const eco = botStorage.getMember(guild.id, interaction.user.id);
      if (eco.pocket < nextBid) {
        await interaction.reply({content: `❌ Il vous faut **${nextBid} coins** en poche.`, ephemeral: true});
        return;
      }
      auc.currentBid = nextBid;
      auc.leaderId = interaction.user.id;
      await interaction.update({
        embeds: [replyEmbed(cfg, `🔨 Enchère : ${auc.lot}`, `Mise actuelle : **${auc.currentBid} coins**\nMeneur : <@${auc.leaderId}>`)],
      });
      return;
    }

    if (interaction.isButton() && interaction.customId === 'embed:edit_modal') {
      const draft = embedDrafts.get(interaction.user.id);
      if (!draft) return;
      const modal = new ModalBuilder().setCustomId('embed:submit').setTitle('Éditer l’embed');
      modal.addComponents(
        new ActionRowBuilder<TextInputBuilder>().addComponents(
          new TextInputBuilder().setCustomId('title').setLabel('Titre').setValue(draft.title).setStyle(TextInputStyle.Short).setRequired(true)
        ),
        new ActionRowBuilder<TextInputBuilder>().addComponents(
          new TextInputBuilder().setCustomId('desc').setLabel('Description').setValue(draft.description).setStyle(TextInputStyle.Paragraph).setRequired(true)
        ),
        new ActionRowBuilder<TextInputBuilder>().addComponents(
          new TextInputBuilder().setCustomId('color').setLabel('Couleur Hex').setValue(draft.color).setStyle(TextInputStyle.Short).setRequired(true)
        )
      );
      await interaction.showModal(modal);
      return;
    }

    if (interaction.isModalSubmit() && interaction.customId === 'embed:submit') {
      const draft = embedDrafts.get(interaction.user.id);
      if (!draft) return;
      draft.title = interaction.fields.getTextInputValue('title');
      draft.description = interaction.fields.getTextInputValue('desc');
      draft.color = interaction.fields.getTextInputValue('color');
      const preview = new EmbedBuilder()
        .setColor(resolveEmbedColor(draft.color))
        .setTitle(draft.title)
        .setDescription(draft.description);
      const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder().setCustomId('embed:edit_modal').setLabel('Modifier le contenu').setEmoji('✏️').setStyle(ButtonStyle.Primary),
        new ButtonBuilder().setCustomId('embed:publish').setLabel('Publier ici').setEmoji('🚀').setStyle(ButtonStyle.Success)
      );
      await interaction.reply({embeds: [preview], components: [row], ephemeral: true});
      return;
    }

    if (interaction.isButton() && interaction.customId === 'embed:publish') {
      const draft = embedDrafts.get(interaction.user.id);
      if (!draft || !interaction.channel || !('send' in interaction.channel)) return;
      await interaction.channel.send({
        embeds: [new EmbedBuilder().setColor(resolveEmbedColor(draft.color)).setTitle(draft.title).setDescription(draft.description)],
      });
      embedDrafts.delete(interaction.user.id);
      await interaction.reply({content: '✅ Embed publié dans ce salon.', ephemeral: true});
      return;
    }
  } catch {
    // ignore expired interaction
  }
}
