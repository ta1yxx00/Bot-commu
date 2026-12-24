import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelSelectMenuBuilder,
  ChannelType,
  ContainerBuilder,
  EmbedBuilder,
  MessageFlags,
  RoleSelectMenuBuilder,
  SectionBuilder,
  SeparatorBuilder,
  SeparatorSpacingSize,
  StringSelectMenuBuilder,
  TextDisplayBuilder,
} from 'discord.js';
import type {Guild, GuildMember} from 'discord.js';
import {CARD_THEMES} from './cardRenderer.ts';
import {
  CATEGORY_META,
  UNIFIED_COMMANDS,
  formatCommandUsage,
  getCategoryPrefix,
  getCommandsByCategory,
} from './commandsRegistry.ts';
import {botStorage} from './storage.ts';
import type {
  CommandCategoryId,
  GiveawayConfig,
  GuildConfig,
  SanctionFilterKey,
  SanctionRecord,
  TicketCategoryConfig,
  TicketCategoryKey,
  WinnerCardTheme,
} from './types.ts';

export function resolveEmbedColor(hex: string): number {
  const cleaned = hex.trim().replace(/^#/, '');
  if (/^[0-9a-fA-F]{6}$/.test(cleaned)) {
    return Number.parseInt(cleaned, 16);
  }
  return 0x5865f2;
}

function makeSupportAccessoryButton(): ButtonBuilder {
  const rawUrl = process.env.DISCORD_SUPPORT_URL?.trim();
  if (rawUrl && /^https:\/\/\S+$/i.test(rawUrl)) {
    return new ButtonBuilder()
      .setLabel('Support')
      .setStyle(ButtonStyle.Link)
      .setURL(rawUrl);
  }
  return new ButtonBuilder()
    .setCustomId('help:support_info')
    .setLabel('Support')
    .setStyle(ButtonStyle.Secondary);
}

export function buildHelpPanel(opts: {
  guild: Guild;
  cfg: GuildConfig;
  category: CommandCategoryId | 'home';
  page: number;
  searchFilter?: string;
  userLevel?: number;
}) {
  const prefix = cfgPrefix(opts.cfg);
  const botName = opts.guild.client.user?.username || opts.guild.name;
  const accessibleCommands =
    typeof opts.userLevel === 'number'
      ? UNIFIED_COMMANDS.filter(
          (c) => (opts.cfg.commandMinPerms[c.name] ?? c.minPerm ?? 0) <= opts.userLevel!
        ).length
      : UNIFIED_COMMANDS.length;
  const totalCommands = UNIFIED_COMMANDS.length;

  const categoryOptions = (Object.keys(CATEGORY_META) as CommandCategoryId[]).map(
    (catId) => {
      const meta = CATEGORY_META[catId];
      const catPrefix = getCategoryPrefix(catId, prefix);
      const count = getCommandsByCategory(catId).length;
      return {
        label: `${meta.label} (${catPrefix})`,
        value: catId,
        description: `${count} cmd · préfixe ${catPrefix} · ${meta.description}`.slice(0, 95),
        emoji: meta.emoji,
        default: opts.category === catId,
      };
    }
  );

  const selectMenu = new StringSelectMenuBuilder()
    .setCustomId('help:select_category')
    .setPlaceholder('Choisir une catégorie...')
    .addOptions(
      opts.category === 'home' && !opts.searchFilter
        ? categoryOptions
        : [
            {
              label: 'Accueil',
              value: 'home',
              description: `Vue d’ensemble des ${totalCommands} commandes`,
              emoji: '📖',
              default: false,
            },
            ...categoryOptions,
          ]
    );

  const rowSelect = new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
    selectMenu
  );

  const container = new ContainerBuilder();

  if (opts.category === 'home' && !opts.searchFilter) {
    const categoryLines = (Object.keys(CATEGORY_META) as CommandCategoryId[]).map(
      (catId) => {
        const meta = CATEGORY_META[catId];
        const catPrefix = getCategoryPrefix(catId, prefix);
        const count = getCommandsByCategory(catId).length;
        return `${meta.emoji} **${meta.label}** · ${count} · \`${catPrefix}\`\n-# ${meta.description}`;
      }
    );

    const rowButtons = new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder()
        .setCustomId('help:search_modal')
        .setLabel('Chercher une commande')
        .setEmoji('🔍')
        .setStyle(ButtonStyle.Primary),
      new ButtonBuilder()
        .setCustomId('help:my_perms')
        .setLabel('Mes permissions')
        .setEmoji('🔑')
        .setStyle(ButtonStyle.Secondary)
    );

    const footerSection = new SectionBuilder()
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(`-# ${botName}`)
      )
      .setButtonAccessory(makeSupportAccessoryButton());

    container
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent('# 📖 Aide'),
        new TextDisplayBuilder().setContent(
          `${accessibleCommands} commandes pour toi · un préfixe par catégorie (ex. \`${prefix}clear 10\` · \`${prefix}infosupport\`)`
        )
      )
      .addSeparatorComponents(
        new SeparatorBuilder()
          .setDivider(true)
          .setSpacing(SeparatorSpacingSize.Small)
      )
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(categoryLines.join('\n'))
      )
      .addSeparatorComponents(
        new SeparatorBuilder()
          .setDivider(true)
          .setSpacing(SeparatorSpacingSize.Small)
      )
      .addActionRowComponents(rowSelect)
      .addActionRowComponents(rowButtons)
      .addSectionComponents(footerSection);

    return {
      components: [container],
      flags: MessageFlags.IsComponentsV2 as const,
    };
  }

  const list = opts.searchFilter
    ? UNIFIED_COMMANDS.filter((c) => {
        const q = opts.searchFilter!.toLowerCase();
        return (
          c.name.toLowerCase().includes(q) ||
          c.description.toLowerCase().includes(q) ||
          (c.aliases || []).some((a) => a.toLowerCase().includes(q))
        );
      })
    : getCommandsByCategory(opts.category as CommandCategoryId);

  const perPage = 8;
  const totalPages = Math.max(1, Math.ceil(list.length / perPage));
  const safePage = Math.max(0, Math.min(opts.page, totalPages - 1));
  const slice = list.slice(safePage * perPage, (safePage + 1) * perPage);

  const activeCatPrefix =
    opts.category === 'home'
      ? null
      : getCategoryPrefix(opts.category, prefix);

  const catMeta =
    opts.category === 'home'
      ? {
          emoji: '🔍',
          label: `Recherche : « ${opts.searchFilter} »`,
          description: `${list.length} commande(s) trouvée(s)`,
        }
      : CATEGORY_META[opts.category];

  const lines = slice.map((cmd) => {
    const cmdPrefix = getCategoryPrefix(cmd.category, prefix);
    const usage = formatCommandUsage(cmd, prefix);
    const aliasText =
      opts.cfg.helpAliasEnabled && cmd.aliases && cmd.aliases.length > 0
        ? ` · alias : ${cmd.aliases.map((a) => `\`${cmdPrefix}${a}\``).join(', ')}`
        : '';
    return `\`${usage}\`${aliasText}\n-# ${cmd.description}`;
  });

  const catKey = opts.category;
  const searchKey = opts.searchFilter ? encodeURIComponent(opts.searchFilter) : '';

  const rowButtons = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId(`help:page:${catKey}:${safePage - 1}:${searchKey}`)
      .setLabel('Précédent')
      .setEmoji('◀️')
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(safePage <= 0),
    new ButtonBuilder()
      .setCustomId('help:home')
      .setLabel('Accueil')
      .setEmoji('📖')
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId(`help:page:${catKey}:${safePage + 1}:${searchKey}`)
      .setLabel('Suivant')
      .setEmoji('▶️')
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(safePage >= totalPages - 1),
    new ButtonBuilder()
      .setCustomId('help:search_modal')
      .setLabel('Chercher')
      .setEmoji('🔍')
      .setStyle(ButtonStyle.Primary)
  );

  const footerSection = new SectionBuilder()
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        activeCatPrefix
          ? `-# ${botName} · préfixe \`${activeCatPrefix}\` · page ${safePage + 1}/${totalPages}`
          : `-# ${botName} · multi-préfixes · page ${safePage + 1}/${totalPages}`
      )
    )
    .setButtonAccessory(makeSupportAccessoryButton());

  const subtitle = activeCatPrefix
    ? `${catMeta.description} · préfixe \`${activeCatPrefix}\` · **${list.length}** commandes · \`[ ]\` optionnel · \`< >\` requis`
    : `${catMeta.description} · **${list.length}** commandes · \`[ ]\` optionnel · \`< >\` requis`;

  container
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(`# ${catMeta.emoji} ${catMeta.label}`),
      new TextDisplayBuilder().setContent(subtitle)
    )
    .addSeparatorComponents(
      new SeparatorBuilder()
        .setDivider(true)
        .setSpacing(SeparatorSpacingSize.Small)
    )
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        lines.length > 0
          ? lines.join('\n\n')
          : 'Aucune commande ne correspond à cette recherche.'
      )
    )
    .addSeparatorComponents(
      new SeparatorBuilder()
        .setDivider(true)
        .setSpacing(SeparatorSpacingSize.Small)
    )
    .addActionRowComponents(rowSelect)
    .addActionRowComponents(rowButtons)
    .addSectionComponents(footerSection);

  return {
    components: [container],
    flags: MessageFlags.IsComponentsV2 as const,
  };
}

export function buildMyPermissionsPanel(
  guild: Guild,
  member: GuildMember,
  cfg: GuildConfig,
  userLevel: number
) {
  const prefix = cfgPrefix(cfg);
  const botName = guild.client.user?.username || guild.name;
  const accessible = UNIFIED_COMMANDS.filter(
    (c) => (cfg.commandMinPerms[c.name] ?? c.minPerm ?? 0) <= userLevel
  ).length;
  const tierName =
    userLevel >= 9
      ? 'Propriétaire du serveur'
      : userLevel >= 8
        ? 'Administrateur'
        : cfg.staffTierNames[String(userLevel)] ||
          (userLevel === 0 ? 'Membre' : `Niveau ${userLevel}`);

  const container = new ContainerBuilder()
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent('# 🔑 Mes permissions'),
      new TextDisplayBuilder().setContent(
        `Serveur : **${guild.name}** · Membre : <@${member.id}>`
      )
    )
    .addSeparatorComponents(
      new SeparatorBuilder()
        .setDivider(true)
        .setSpacing(SeparatorSpacingSize.Small)
    )
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        [
          `**Niveau interne :** \`${userLevel}/9\` — ${tierName}`,
          `**Commandes accessibles :** \`${accessible} / ${UNIFIED_COMMANDS.length}\``,
          `**Préfixe actuel :** \`${prefix}\``,
          '',
          `-# Utilisez \`${prefix}perms\` pour gérer les niveaux du staff.`,
        ].join('\n')
      )
    )
    .addSeparatorComponents(
      new SeparatorBuilder()
        .setDivider(true)
        .setSpacing(SeparatorSpacingSize.Small)
    )
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(`-# ${botName}`)
    );

  return {
    components: [container],
    flags: (MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral) as number,
  };
}

export function buildSupportInfoPanel(guild: Guild, cfg: GuildConfig) {
  const prefix = cfgPrefix(cfg);
  const configPrefix = getCategoryPrefix('configuration', prefix);
  const ticketPrefix = getCategoryPrefix('tickets_vocal', prefix);
  const botName = guild.client.user?.username || guild.name;
  const container = new ContainerBuilder()
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent('# 💬 Support & Configuration'),
      new TextDisplayBuilder().setContent(
        `Besoin d’aide sur **${guild.name}** ?`
      )
    )
    .addSeparatorComponents(
      new SeparatorBuilder()
        .setDivider(true)
        .setSpacing(SeparatorSpacingSize.Small)
    )
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        [
          `🎫 **Infos tickets :** tapez \`${prefix}infosupport\` pour voir toutes les catégories.`,
          `🛠️ **Ouvrir un panneau :** tapez \`${ticketPrefix}ticket setup\` ou configurez via \`${configPrefix}config\`.`,
          `📖 **Aide rapide :** tapez \`${prefix}help <commande>\` pour le détail d’une commande.`,
        ].join('\n')
      )
    )
    .addSeparatorComponents(
      new SeparatorBuilder()
        .setDivider(true)
        .setSpacing(SeparatorSpacingSize.Small)
    )
    .addActionRowComponents(
      new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder()
          .setCustomId('help:open_config')
          .setLabel(`Ouvrir ${configPrefix}config`)
          .setEmoji('⚙️')
          .setStyle(ButtonStyle.Primary)
      )
    )
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(`-# ${botName}`)
    );

  return {
    components: [container],
    flags: (MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral) as number,
  };
}

export function buildInfoSupportEmbed(guild: Guild, cfg: GuildConfig): EmbedBuilder {
  const prefix = cfgPrefix(cfg);
  const configPrefix = getCategoryPrefix('configuration', prefix);
  const color = resolveEmbedColor(cfg.themeColor);
  const botUser = guild.client.user;
  const botName = botUser?.username || 'Support';
  const botAvatar = botUser?.displayAvatarURL({size: 128}) || undefined;

  const activeList = Object.values(cfg.activeTickets || {});
  const totalActive = activeList.length;

  const embed = new EmbedBuilder()
    .setColor(color)
    .setAuthor({name: botName, iconURL: botAvatar})
    .setTitle(`🎫 Informations Support — Catégories de tickets`)
    .setThumbnail(guild.iconURL({size: 128}) || null)
    .setDescription(
      [
        `Voici toutes les **${TICKET_CATEGORY_ORDER.length} catégories de tickets** configurées sur **${guild.name}**.`,
        `> **Tickets actuellement ouverts :** \`${totalActive}\``,
        `> **Configurer les rôles staff :** \`${configPrefix}config tickets\``,
      ].join('\n')
    )
    .setFooter({
      text: `${botName} • Support & Tickets`,
      iconURL: botAvatar,
    })
    .setTimestamp();

  for (const key of TICKET_CATEGORY_ORDER) {
    const cat = cfg.ticketCategories[key];
    if (!cat) continue;
    const openCount = activeList.filter(
      (t) => (t.categoryKey || 'autres') === key
    ).length;
    const staffRolesText =
      cat.staffRoleIds.length > 0
        ? cat.staffRoleIds.map((r) => `<@&${r}>`).join(', ')
        : '*Aucun rôle staff défini*';
    const discordCatText = cat.discordCategoryId
      ? `<#${cat.discordCategoryId}>`
      : '`Création automatique`';

    embed.addFields({
      name: `${cat.emoji} ${cat.label}`,
      value: [
        cat.description,
        `• **Catégorie Discord :** ${discordCatText}`,
        `• **Rôle(s) staff mentionné(s) :** ${staffRolesText}`,
        `• **Tickets ouverts :** \`${openCount}\``,
      ].join('\n'),
      inline: false,
    });
  }

  return embed;
}

function cfgPrefix(cfg: GuildConfig): string {
  return cfg.prefix || '-';
}

export const SANCTION_FILTERS: Array<{
  key: SanctionFilterKey;
  label: string;
  emoji: string;
}> = [
  {key: 'all', label: 'Toutes', emoji: '📋'},
  {key: 'bans', label: 'Bannissements', emoji: '🚫'},
  {key: 'blacklist', label: 'Blacklist', emoji: '🚷'},
  {key: 'mutes', label: 'Mutes', emoji: '🔇'},
  {key: 'warns', label: 'Avertissements', emoji: '⚠️'},
  {key: 'blrank', label: 'Blrank', emoji: '🔒'},
  {key: 'derank', label: 'Derank', emoji: '⬇️'},
];

const SANCTION_TYPE_DISPLAY: Record<
  SanctionRecord['type'],
  {emoji: string; label: string}
> = {
  warn: {emoji: '⚠️', label: 'Avertissement'},
  unwarn: {emoji: '↩️', label: 'Avertissement retiré'},
  mute: {emoji: '🔇', label: 'Mute'},
  unmute: {emoji: '🔊', label: 'Démute'},
  cmute: {emoji: '🔇', label: 'Mute salon'},
  uncmute: {emoji: '🔊', label: 'Démute salon'},
  kick: {emoji: '👢', label: 'Expulsion'},
  ban: {emoji: '🚫', label: 'Bannissement'},
  tempban: {emoji: '⏳', label: 'Bannissement temporaire'},
  softban: {emoji: '🧹', label: 'Softban'},
  unban: {emoji: '↩️', label: 'Débannissement'},
  bl: {emoji: '🚷', label: 'Blacklist'},
  unbl: {emoji: '↩️', label: 'Retrait Blacklist'},
  blrank: {emoji: '🔒', label: 'Blrank'},
  unblrank: {emoji: '🔓', label: 'Retrait Blrank'},
  derank: {emoji: '⬇️', label: 'Derank'},
};

function matchesSanctionFilter(
  type: SanctionRecord['type'],
  filter: SanctionFilterKey
): boolean {
  if (filter === 'all') return true;
  if (filter === 'bans') {
    return type === 'ban' || type === 'tempban' || type === 'softban' || type === 'unban';
  }
  if (filter === 'blacklist') return type === 'bl' || type === 'unbl';
  if (filter === 'mutes') {
    return type === 'mute' || type === 'unmute' || type === 'cmute' || type === 'uncmute';
  }
  if (filter === 'warns') return type === 'warn' || type === 'unwarn';
  if (filter === 'blrank') return type === 'blrank' || type === 'unblrank';
  if (filter === 'derank') return type === 'derank';
  return true;
}

export function buildSanctionsPanel(opts: {
  cfg: GuildConfig;
  targetUserId: string;
  filter: SanctionFilterKey;
  page: number;
  activeItems: string[];
}) {
  const allUserSanctions = opts.cfg.sanctions
    .filter((s) => s.userId === opts.targetUserId)
    .sort((a, b) => b.createdAt - a.createdAt);

  // Track warn level numbers chronologically for display
  const warnLevels = new Map<string, number>();
  const chronoWarns = opts.cfg.sanctions
    .filter((s) => s.userId === opts.targetUserId && s.type === 'warn')
    .sort((a, b) => a.createdAt - b.createdAt);
  chronoWarns.forEach((w, idx) => warnLevels.set(w.id, idx + 1));

  const filtered = allUserSanctions.filter((s) =>
    matchesSanctionFilter(s.type, opts.filter)
  );
  const perPage = 5;
  const totalPages = Math.max(1, Math.ceil(filtered.length / perPage));
  const safePage = Math.max(0, Math.min(opts.page, totalPages - 1));
  const slice = filtered.slice(safePage * perPage, (safePage + 1) * perPage);

  const filterMeta =
    SANCTION_FILTERS.find((f) => f.key === opts.filter) || SANCTION_FILTERS[0];

  const activeText =
    opts.activeItems.length > 0
      ? opts.activeItems.join('\n')
      : '✅ Aucune sanction en cours';

  const historyLines = slice.map((s) => {
    const info = SANCTION_TYPE_DISPLAY[s.type] || {
      emoji: '•',
      label: s.type.toUpperCase(),
    };
    const ts = Math.floor(s.createdAt / 1000);
    const extras: string[] = [];
    if (s.type === 'warn') {
      const lvl = warnLevels.get(s.id);
      if (lvl) extras.push(`niveau **${lvl}**`);
    }
    if (s.expiresAt) {
      const expTs = Math.floor(s.expiresAt / 1000);
      extras.push(s.active && s.expiresAt > Date.now() ? `fin <t:${expTs}:R>` : 'expirée');
    }
    const extraSuffix = extras.length > 0 ? ` · ${extras.join(' · ')}` : '';
    const safeReason = (s.reason || 'Aucune raison').slice(0, 140);
    return `${info.emoji} **${info.label}** · ${safeReason}\n-# par <@${s.moderatorId}> · <t:${ts}:f>${extraSuffix}`;
  });

  const historyText =
    historyLines.length > 0
      ? historyLines.join('\n\n')
      : '-# Aucune sanction enregistrée pour ce filtre.';

  const selectRow = new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
    new StringSelectMenuBuilder()
      .setCustomId(`sanctions:filter:${opts.targetUserId}`)
      .setPlaceholder('Filtrer les sanctions')
      .addOptions(
        SANCTION_FILTERS.map((f) => ({
          label: f.label,
          value: f.key,
          emoji: f.emoji,
          default: f.key === opts.filter,
        }))
      )
  );

  const navRow = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId(`sanctions:page:${opts.targetUserId}:${opts.filter}:${safePage - 1}`)
      .setLabel('Précédent')
      .setEmoji('⬅️')
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(safePage <= 0),
    new ButtonBuilder()
      .setCustomId(`sanctions:page:${opts.targetUserId}:${opts.filter}:${safePage + 1}`)
      .setLabel('Suivant')
      .setEmoji('➡️')
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(safePage >= totalPages - 1)
  );

  const countWord = filtered.length > 1 ? 'sanctions' : 'sanction';
  const container = new ContainerBuilder()
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(`# 🕒 Sanctions de <@${opts.targetUserId}>`),
      new TextDisplayBuilder().setContent(
        `-# ID ${opts.targetUserId} · ${filterMeta.emoji} ${filterMeta.label} · **${filtered.length}** ${countWord} · page ${safePage + 1}/${totalPages}`
      )
    )
    .addSeparatorComponents(
      new SeparatorBuilder()
        .setDivider(true)
        .setSpacing(SeparatorSpacingSize.Small)
    )
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(`### 🛡️ En cours\n${activeText}`)
    )
    .addSeparatorComponents(
      new SeparatorBuilder()
        .setDivider(true)
        .setSpacing(SeparatorSpacingSize.Small)
    )
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(`### 📜 Historique\n${historyText}`)
    )
    .addSeparatorComponents(
      new SeparatorBuilder()
        .setDivider(true)
        .setSpacing(SeparatorSpacingSize.Small)
    )
    .addActionRowComponents(selectRow)
    .addActionRowComponents(navRow);

  return {
    components: [container],
    flags: MessageFlags.IsComponentsV2 as const,
  };
}

export type ConfigSection =
  | 'general'
  | 'security'
  | 'logs_welcome'
  | 'tickets'
  | 'casino_access'
  | 'eco_tickets';

export const TICKET_CATEGORY_ORDER: TicketCategoryKey[] = [
  'gs',
  'co',
  'rgv',
  'ga',
  'gp',
  'autres',
];

export function buildConfigPanel(
  guild: Guild,
  section: ConfigSection,
  selectedTicketCat: TicketCategoryKey = 'gs'
) {
  const cfg = botStorage.getGuild(guild.id);
  const color = resolveEmbedColor(cfg.themeColor);
  const themeLabel = CARD_THEMES[cfg.cardTheme]?.label || 'Sakura Rose';

  const embed = new EmbedBuilder()
    .setColor(color)
    .setTitle(`⚙️ Configuration du serveur — ${guild.name}`)
    .setThumbnail(guild.iconURL({size: 128}) || null);

  const selectSection = new StringSelectMenuBuilder()
    .setCustomId('cfg:section')
    .setPlaceholder('Choisir une section de configuration...')
    .addOptions([
      {
        label: 'Général & Apparence',
        value: 'general',
        description: 'Préfixe, langue, couleur des embeds, fond des cartes PNG',
        emoji: '🎨',
        default: section === 'general',
      },
      {
        label: 'Sécurité, Anti-Raid & Anti-Nuke',
        value: 'security',
        description: 'Protections, lockdown, anti-move, snapshot et reconstruction',
        emoji: '🛡️',
        default: section === 'security',
      },
      {
        label: 'Journaux, Bienvenue & Boost',
        value: 'logs_welcome',
        description: 'Salons de logs, accueil, ghost-ping et annonces de boost',
        emoji: '📢',
        default: section === 'logs_welcome',
      },
      {
        label: 'Tickets & Rôles Staff',
        value: 'tickets',
        description: 'Catégories Discord, rôles staff mentionnés et panneau tickets',
        emoji: '🎫',
        default: section === 'tickets',
      },
      {
        label: 'Accès Casino (React-Rôle)',
        value: 'casino_access',
        description: 'Rôle, salon #acces-casinos et panel bouton casino',
        emoji: '🎰',
        default: section === 'casino_access',
      },
      {
        label: 'Économie, Mute & Voicemaster',
        value: 'eco_tickets',
        description: 'Gains vocaux, muterole, mode timeout, autorole et vocaux',
        emoji: '🪙',
        default: section === 'eco_tickets',
      },
    ]);

  const rowSection = new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
    selectSection
  );

  const components: Array<
    ActionRowBuilder<
      StringSelectMenuBuilder | ButtonBuilder | ChannelSelectMenuBuilder | RoleSelectMenuBuilder
    >
  > = [rowSection];

  if (section === 'general') {
    embed.setDescription(
      'Personnalisez l’identité du bot et l’esthétique des panneaux et cartes générées.'
    );
    embed.addFields(
      {name: 'Préfixe actuel', value: `\`${cfg.prefix}\``, inline: true},
      {
        name: 'Langue',
        value: cfg.language === 'fr' ? '🇫🇷 Français' : '🇬🇧 English',
        inline: true,
      },
      {name: 'Couleur des embeds', value: `\`${cfg.themeColor}\``, inline: true},
      {name: 'Fond des cartes PNG', value: `\`${themeLabel}\``, inline: true},
      {
        name: 'Commandes publiques',
        value: cfg.publicEnabled ? '✅ Activées' : '❌ Désactivées',
        inline: true,
      },
      {
        name: `Alias dans ${cfg.prefix}help`,
        value: cfg.helpAliasEnabled ? '✅ Affichés' : '❌ Masqués',
        inline: true,
      },
      {
        name: 'Salon vocal Membres (1 min)',
        value: cfg.memberCountVoiceChannelId
          ? `<#${cfg.memberCountVoiceChannelId}> (\`${cfg.memberCountVoiceChannelId}\`)`
          : 'Non défini',
        inline: true,
      },
      {
        name: 'Rôle auto à l’arrivée',
        value: cfg.autoroleId
          ? `<@&${cfg.autoroleId}> (\`${cfg.autoroleId}\`)`
          : 'Aucun',
        inline: true,
      }
    );

    const rowTheme = new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
      new StringSelectMenuBuilder()
        .setCustomId('cfg:card_theme')
        .setPlaceholder('Choisir le fond visuel des cartes PNG...')
        .addOptions(
          (Object.keys(CARD_THEMES) as WinnerCardTheme[]).map((k) => ({
            label: CARD_THEMES[k].label,
            value: k,
            default: cfg.cardTheme === k,
          }))
        )
    );

    const rowActions = new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder()
        .setCustomId('cfg:modal_general')
        .setLabel('Préfixe / couleur')
        .setEmoji('✏️')
        .setStyle(ButtonStyle.Primary),
      new ButtonBuilder()
        .setCustomId('cfg:modal_join_counter')
        .setLabel('Compteur vocal & Rôle (ID)')
        .setEmoji('👤')
        .setStyle(ButtonStyle.Primary),
      new ButtonBuilder()
        .setCustomId('cfg:toggle_public')
        .setLabel(cfg.publicEnabled ? 'Public : ON' : 'Public : OFF')
        .setStyle(cfg.publicEnabled ? ButtonStyle.Success : ButtonStyle.Secondary),
      new ButtonBuilder()
        .setCustomId('cfg:toggle_helpalias')
        .setLabel(cfg.helpAliasEnabled ? 'Alias : ON' : 'Alias : OFF')
        .setStyle(cfg.helpAliasEnabled ? ButtonStyle.Success : ButtonStyle.Secondary)
    );

    components.push(rowTheme, rowActions);
  } else if (section === 'security') {
    embed.setDescription(
      'Activez ou coupez en un clic les protections temps réel du serveur.'
    );
    embed.addFields(
      {
        name: 'Anti-Raid',
        value: cfg.antiraidEnabled
          ? `✅ Actif (seuil ${cfg.antiraidThreshold} joins/10s)`
          : '❌ Désactivé',
        inline: true,
      },
      {
        name: 'Anti-Nuke',
        value: cfg.antinukeEnabled
          ? `✅ Actif (seuil ${cfg.antinukeThreshold} actions/10s)`
          : '❌ Désactivé',
        inline: true,
      },
      {
        name: 'Anti-Move',
        value: cfg.antimoveEnabled ? '✅ Actif' : '❌ Désactivé',
        inline: true,
      },
      {
        name: 'Reconstruction auto',
        value: cfg.autoReconstructEnabled ? '✅ Active' : '❌ Désactivée',
        inline: true,
      },
      {
        name: 'Anti-Lien / Anti-Spam',
        value: `${cfg.antilink ? '✅ Lien' : '❌ Lien'} · ${cfg.antispam ? '✅ Spam' : '❌ Spam'}`,
        inline: true,
      },
      {
        name: 'Lockdown serveur',
        value: cfg.lockdownActive ? '🔴 Verrouillé' : '🟢 Normal',
        inline: true,
      }
    );

    const rowSec1 = new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder()
        .setCustomId('cfg:sec_antiraid')
        .setLabel(cfg.antiraidEnabled ? 'Anti-Raid : ON' : 'Anti-Raid : OFF')
        .setStyle(cfg.antiraidEnabled ? ButtonStyle.Success : ButtonStyle.Secondary),
      new ButtonBuilder()
        .setCustomId('cfg:sec_antinuke')
        .setLabel(cfg.antinukeEnabled ? 'Anti-Nuke : ON' : 'Anti-Nuke : OFF')
        .setStyle(cfg.antinukeEnabled ? ButtonStyle.Success : ButtonStyle.Secondary),
      new ButtonBuilder()
        .setCustomId('cfg:sec_antimove')
        .setLabel(cfg.antimoveEnabled ? 'Anti-Move : ON' : 'Anti-Move : OFF')
        .setStyle(cfg.antimoveEnabled ? ButtonStyle.Success : ButtonStyle.Secondary),
      new ButtonBuilder()
        .setCustomId('cfg:sec_reconstruct')
        .setLabel(cfg.autoReconstructEnabled ? 'Reconstruction : ON' : 'Reconstruction : OFF')
        .setStyle(cfg.autoReconstructEnabled ? ButtonStyle.Success : ButtonStyle.Secondary)
    );

    const rowSec2 = new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder()
        .setCustomId('cfg:sec_antilink')
        .setLabel(cfg.antilink ? 'Anti-Lien : ON' : 'Anti-Lien : OFF')
        .setStyle(cfg.antilink ? ButtonStyle.Success : ButtonStyle.Secondary),
      new ButtonBuilder()
        .setCustomId('cfg:sec_antispam')
        .setLabel(cfg.antispam ? 'Anti-Spam : ON' : 'Anti-Spam : OFF')
        .setStyle(cfg.antispam ? ButtonStyle.Success : ButtonStyle.Secondary),
      new ButtonBuilder()
        .setCustomId('cfg:sec_snapshot')
        .setLabel('Sauver Snapshot')
        .setEmoji('📸')
        .setStyle(ButtonStyle.Primary),
      new ButtonBuilder()
        .setCustomId('cfg:sec_lockdown')
        .setLabel(cfg.lockdownActive ? 'Lever Lockdown' : 'Lockdown 1-clic')
        .setEmoji('🚨')
        .setStyle(cfg.lockdownActive ? ButtonStyle.Success : ButtonStyle.Danger)
    );

    components.push(rowSec1, rowSec2);
  } else if (section === 'logs_welcome') {
    embed.setDescription(
      'Sélectionnez directement vos salons de journaux et d’accueil.'
    );
    embed.addFields(
      {
        name: 'Salon Logs général',
        value: cfg.logsChannelId ? `<#${cfg.logsChannelId}>` : 'Non défini',
        inline: true,
      },
      {
        name: 'Salon ModLogs',
        value: cfg.modLogChannelId ? `<#${cfg.modLogChannelId}>` : 'Non défini',
        inline: true,
      },
      {
        name: 'Salon Bienvenue',
        value: cfg.welcomeChannelId
          ? `<#${cfg.welcomeChannelId}> (${cfg.welcomeEnabled ? 'ON' : 'OFF'})`
          : 'Non défini',
        inline: true,
      },
      {
        name: 'Salon Boost',
        value: cfg.boostChannelId
          ? `<#${cfg.boostChannelId}> (${cfg.boostEnabled ? 'ON' : 'OFF'})`
          : 'Non défini',
        inline: true,
      },
      {
        name: 'Salon vocal Membres (1 min)',
        value: cfg.memberCountVoiceChannelId
          ? `<#${cfg.memberCountVoiceChannelId}> (\`${cfg.memberCountVoiceChannelId}\`)`
          : 'Non défini',
        inline: true,
      },
      {
        name: 'Rôle auto à l’arrivée',
        value: cfg.autoroleId
          ? `<@&${cfg.autoroleId}> (\`${cfg.autoroleId}\`)`
          : 'Aucun',
        inline: true,
      }
    );

    const rowLogChannel = new ActionRowBuilder<ChannelSelectMenuBuilder>().addComponents(
      new ChannelSelectMenuBuilder()
        .setCustomId('cfg:set_log_channel')
        .setPlaceholder('Choisir le salon principal des Logs...')
        .setChannelTypes(ChannelType.GuildText)
    );

    const rowWelcomeChannel =
      new ActionRowBuilder<ChannelSelectMenuBuilder>().addComponents(
        new ChannelSelectMenuBuilder()
          .setCustomId('cfg:set_welcome_channel')
          .setPlaceholder('Choisir le salon de Bienvenue...')
          .setChannelTypes(ChannelType.GuildText)
      );

    const rowLogActions = new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder()
        .setCustomId('cfg:modal_join_counter')
        .setLabel('Compteur vocal & Rôle (ID)')
        .setEmoji('👤')
        .setStyle(ButtonStyle.Primary),
      new ButtonBuilder()
        .setCustomId('cfg:toggle_welcome')
        .setLabel(cfg.welcomeEnabled ? 'Bienvenue : ON' : 'Bienvenue : OFF')
        .setStyle(cfg.welcomeEnabled ? ButtonStyle.Success : ButtonStyle.Secondary),
      new ButtonBuilder()
        .setCustomId('cfg:toggle_boost')
        .setLabel(cfg.boostEnabled ? 'Boost Embed : ON' : 'Boost Embed : OFF')
        .setStyle(cfg.boostEnabled ? ButtonStyle.Success : ButtonStyle.Secondary),
      new ButtonBuilder()
        .setCustomId('cfg:create_all_logs')
        .setLabel('Créer salons Logs')
        .setEmoji('🗂️')
        .setStyle(ButtonStyle.Primary)
    );

    components.push(rowLogChannel, rowWelcomeChannel, rowLogActions);
  } else if (section === 'tickets') {
    const activeCat = cfg.ticketCategories[selectedTicketCat] || cfg.ticketCategories.gs;
    const summaryLines = TICKET_CATEGORY_ORDER.map((k) => {
      const cat = cfg.ticketCategories[k];
      const rolesText =
        cat.staffRoleIds.length > 0
          ? cat.staffRoleIds.map((r) => `<@&${r}>`).join(', ')
          : '*Aucun rôle défini*';
      const discCatText = cat.discordCategoryId
        ? `<#${cat.discordCategoryId}>`
        : '`Création auto`';
      const marker = k === activeCat.key ? '👉 ' : '';
      return `${marker}${cat.emoji} **${cat.label}**\n• Catégorie Discord : ${discCatText}\n• Rôle(s) mentionné(s) : ${rolesText}`;
    });

    embed.setDescription(
      [
        'Configurez chaque catégorie de ticket et le **rôle staff à mentionner à l’ouverture** (choisissez dans le menu ou cliquez sur **Mentionner @rôle**).',
        '',
        ...summaryLines,
      ].join('\n')
    );

    const rowCatPick = new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
      new StringSelectMenuBuilder()
        .setCustomId('cfg:ticket_cat_select')
        .setPlaceholder('Choisir la catégorie de ticket à configurer...')
        .addOptions(
          TICKET_CATEGORY_ORDER.map((k) => {
            const c = cfg.ticketCategories[k];
            return {
              label: c.label,
              value: c.key,
              emoji: c.emoji,
              description:
                c.staffRoleIds.length > 0
                  ? `${c.staffRoleIds.length} rôle(s) staff configuré(s)`
                  : 'Aucun rôle staff configuré',
              default: c.key === activeCat.key,
            };
          })
        )
    );

    const rowRolePick = new ActionRowBuilder<RoleSelectMenuBuilder>().addComponents(
      new RoleSelectMenuBuilder()
        .setCustomId(`cfg:ticket_role_pick:${activeCat.key}`)
        .setPlaceholder(`Choisir le(s) rôle(s) staff pour ${activeCat.label}...`)
        .setMinValues(1)
        .setMaxValues(5)
    );

    const rowTicketBtns = new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder()
        .setCustomId(`cfg:ticket_role_mention:${activeCat.key}`)
        .setLabel('Mentionner @rôle dans le chat')
        .setEmoji('🏷️')
        .setStyle(ButtonStyle.Primary),
      new ButtonBuilder()
        .setCustomId(`cfg:ticket_role_clear:${activeCat.key}`)
        .setLabel('Effacer rôles')
        .setStyle(ButtonStyle.Secondary),
      new ButtonBuilder()
        .setCustomId('cfg:ticket_create_categories')
        .setLabel('Créer les 6 catégories')
        .setEmoji('📁')
        .setStyle(ButtonStyle.Success),
      new ButtonBuilder()
        .setCustomId('cfg:ticket_send_panel')
        .setLabel('Poster panel ici')
        .setEmoji('🎫')
        .setStyle(ButtonStyle.Primary)
    );

    components.push(rowCatPick, rowRolePick, rowTicketBtns);
  } else if (section === 'eco_tickets') {
    embed.setDescription(
      'Réglez les paramètres d’économie, de modération par rôle et des salons automatiques.'
    );
    embed.addFields(
      {
        name: 'Mode de mute',
        value: cfg.useTimeoutForMute ? 'Timeout Discord' : 'Rôle Muet',
        inline: true,
      },
      {
        name: 'Rôle auto à l’arrivée',
        value: cfg.autoroleId
          ? `<@&${cfg.autoroleId}> (\`${cfg.autoroleId}\`)`
          : 'Aucun',
        inline: true,
      },
      {
        name: 'Salon vocal Membres (1 min)',
        value: cfg.memberCountVoiceChannelId
          ? `<#${cfg.memberCountVoiceChannelId}> (\`${cfg.memberCountVoiceChannelId}\`)`
          : 'Non défini',
        inline: true,
      },
      {
        name: 'Gains vocaux',
        value: `${cfg.ecoSettings.voiceGainPerMin} coins / min`,
        inline: true,
      },
      {
        name: 'Générateur Voicemaster',
        value: cfg.voicemasterGeneratorId
          ? `<#${cfg.voicemasterGeneratorId}>`
          : 'Non configuré',
        inline: true,
      }
    );

    const rowAutorole = new ActionRowBuilder<RoleSelectMenuBuilder>().addComponents(
      new RoleSelectMenuBuilder()
        .setCustomId('cfg:set_autorole')
        .setPlaceholder('Choisir le rôle attribué automatiquement à l’arrivée...')
    );

    const rowEcoActions = new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder()
        .setCustomId('cfg:modal_join_counter')
        .setLabel('Compteur vocal & Rôle (ID)')
        .setEmoji('👤')
        .setStyle(ButtonStyle.Primary),
      new ButtonBuilder()
        .setCustomId('cfg:toggle_timeout')
        .setLabel(
          cfg.useTimeoutForMute ? 'Mute : Timeout Discord' : 'Mute : Rôle Muet'
        )
        .setStyle(ButtonStyle.Primary),
      new ButtonBuilder()
        .setCustomId('cfg:modal_eco')
        .setLabel('Régler gains vocaux / limites')
        .setEmoji('🪙')
        .setStyle(ButtonStyle.Secondary)
    );

    components.push(rowAutorole, rowEcoActions);
  } else if (section === 'casino_access') {
    embed.setColor(0xd97706);
    embed.setDescription(
      [
        'Configurez le **rôle d’accès Casino** et postez le panel **React-Rôle** directement dans `#🎰・acces-casinos`.',
        '',
        'Les membres pourront cliquer sur le bouton pour obtenir ou retirer le rôle casino en un instant.',
      ].join('\n')
    );
    embed.addFields(
      {
        name: 'Rôle Accès Casino',
        value: cfg.casinoAccessRoleId
          ? `<@&${cfg.casinoAccessRoleId}> (\`${cfg.casinoAccessRoleId}\`)`
          : '*Non défini*',
        inline: true,
      },
      {
        name: 'Salon cible',
        value: cfg.casinoAccessChannelId
          ? `<#${cfg.casinoAccessChannelId}> (\`${cfg.casinoAccessChannelId}\`)`
          : '*Auto (`#acces-casinos` ou salon actuel)*',
        inline: true,
      }
    );

    const rowCasinoRole = new ActionRowBuilder<RoleSelectMenuBuilder>().addComponents(
      new RoleSelectMenuBuilder()
        .setCustomId('cfg:set_casino_role')
        .setPlaceholder('Choisir le rôle à donner pour l’accès Casino...')
    );

    const rowCasinoChannel =
      new ActionRowBuilder<ChannelSelectMenuBuilder>().addComponents(
        new ChannelSelectMenuBuilder()
          .setCustomId('cfg:set_casino_channel')
          .setPlaceholder('Choisir le salon (ex. #🎰・acces-casinos)...')
          .setChannelTypes(ChannelType.GuildText)
      );

    const rowCasinoBtns = new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder()
        .setCustomId('cfg:casino_send_panel')
        .setLabel('Poster le panel Casino')
        .setEmoji('🎰')
        .setStyle(ButtonStyle.Success),
      new ButtonBuilder()
        .setCustomId('cfg:modal_casino_access')
        .setLabel('ID Rôle / Salon')
        .setEmoji('✏️')
        .setStyle(ButtonStyle.Primary),
      new ButtonBuilder()
        .setCustomId('cfg:casino_clear_role')
        .setLabel('Effacer le rôle')
        .setStyle(ButtonStyle.Secondary)
    );

    components.push(rowCasinoRole, rowCasinoChannel, rowCasinoBtns);
  }

  return {embeds: [embed], components};
}

export function buildCasinoReactRolePanel(guild: Guild, cfg: GuildConfig) {
  const botUser = guild.client.user;
  const botName = botUser?.username || 'Casino';
  const botAvatar = botUser?.displayAvatarURL({size: 128}) || undefined;
  const gamesPrefix = getCategoryPrefix('jeux_equipes', cfg.prefix);
  const ecoPrefix = getCategoryPrefix('economie', cfg.prefix);

  const roleLine = cfg.casinoAccessRoleId
    ? `🎁 **Rôle attribué :** <@&${cfg.casinoAccessRoleId}>`
    : '🎁 **Rôle attribué :** *À configurer dans `+config casino`*';

  const embed = new EmbedBuilder()
    .setColor(0xd97706)
    .setAuthor({name: botName, iconURL: botAvatar})
    .setTitle(`🎰 Accès aux Casinos — ${guild.name}`)
    .setThumbnail(guild.iconURL({size: 128}) || null)
    .setDescription(
      [
        'Clique sur le bouton ci-dessous pour débloquer l’accès aux salons **Casino** du serveur !',
        '',
        roleLine,
        `🎲 **Jeux disponibles :** Machines à sous, Roulette, Blackjack, Gift & Giveaways`,
        `🪙 **Commandes rapides :** \`${gamesPrefix}casino\` · \`${gamesPrefix}gift\` · \`${ecoPrefix}balance\``,
        '',
        '-# Reclique à tout moment sur le bouton pour retirer le rôle.',
      ].join('\n')
    )
    .setFooter({
      text: `${botName} • Accès Casinos`,
      iconURL: botAvatar,
    })
    .setTimestamp();

  const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId('casino_access:toggle')
      .setLabel('Accéder aux Casinos')
      .setEmoji('🎰')
      .setStyle(ButtonStyle.Success)
  );

  return {embeds: [embed], components: [row]};
}

export function buildTicketPanel(guild: Guild) {
  const cfg = botStorage.getGuild(guild.id);
  const color = resolveEmbedColor(cfg.themeColor);
  const botUser = guild.client.user;
  const botName = botUser?.username || 'Support';
  const botAvatar = botUser?.displayAvatarURL({size: 128}) || undefined;

  const lines = TICKET_CATEGORY_ORDER.map((k) => {
    const c = cfg.ticketCategories[k];
    return `${c.emoji} **${c.label}** — ${c.description}`;
  });

  const embed = new EmbedBuilder()
    .setColor(color)
    .setAuthor({name: botName, iconURL: botAvatar})
    .setTitle(`Support & Tickets — ${guild.name}`)
    .setDescription(
      [
        'Sélectionnez ci-dessous la catégorie correspondant à votre demande pour ouvrir un salon privé avec notre équipe.',
        '',
        ...lines,
      ].join('\n')
    )
    .setFooter({
      text: `${botName} • Système Officiel`,
      iconURL: botAvatar,
    })
    .setTimestamp();

  const selectMenu = new StringSelectMenuBuilder()
    .setCustomId('ticket:select_open')
    .setPlaceholder('Choisissez la catégorie de votre ticket...')
    .addOptions(
      TICKET_CATEGORY_ORDER.map((k) => {
        const c = cfg.ticketCategories[k];
        return {
          label: c.label,
          value: c.key,
          emoji: c.emoji,
          description: c.description.slice(0, 95),
        };
      })
    );

  const row = new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(selectMenu);

  return {embeds: [embed], components: [row]};
}

export function buildTicketWelcomeMessage(
  guild: Guild,
  openerId: string,
  cat: TicketCategoryConfig,
  claimedById?: string | null
) {
  const cfg = botStorage.getGuild(guild.id);
  const color = resolveEmbedColor(cfg.themeColor);
  const botUser = guild.client.user;
  const botName = botUser?.username || 'Support';
  const botAvatar = botUser?.displayAvatarURL({size: 128}) || undefined;

  const embed = new EmbedBuilder()
    .setColor(color)
    .setAuthor({name: botName, iconURL: botAvatar})
    .setTitle(`${cat.emoji} ${cat.label}`)
    .setDescription(
      [
        `Bienvenue <@${openerId}> !`,
        `Votre ticket a été ouvert dans la catégorie **${cat.label}**.`,
        claimedById
          ? `✅ Pris en charge par <@${claimedById}>.`
          : 'Un membre de l’équipe va prendre en charge votre demande.',
        '',
        '**Actions staff & ticket :**',
        '• **Claim** : Prendre en charge le ticket',
        '• **Fil privé** : Créer un fil réservé uniquement au staff',
        '• **Renommer** : Modifier le nom du salon du ticket',
        '• **Ajouter** : Ajouter un membre au ticket',
        '• **Close** : Fermer définitivement le ticket',
      ].join('\n')
    )
    .setFooter({
      text: `${botName} • Système Officiel`,
      iconURL: botAvatar,
    })
    .setTimestamp();

  const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId('ticket:btn:claim')
      .setLabel(claimedById ? 'Pris en charge' : 'Claim')
      .setStyle(ButtonStyle.Primary)
      .setDisabled(Boolean(claimedById)),
    new ButtonBuilder()
      .setCustomId('ticket:btn:private_thread')
      .setLabel('Fil privé')
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId('ticket:btn:rename')
      .setLabel('Renommer')
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId('ticket:btn:add_member')
      .setLabel('Ajouter')
      .setStyle(ButtonStyle.Success),
    new ButtonBuilder()
      .setCustomId('ticket:btn:close')
      .setLabel('Close')
      .setStyle(ButtonStyle.Danger)
  );

  const mentionParts = [`<@${openerId}>`];
  for (const roleId of cat.staffRoleIds) {
    mentionParts.push(`<@&${roleId}>`);
  }

  return {
    content: mentionParts.join(' '),
    embeds: [embed],
    components: [row],
  };
}

export function formatDurationFrench(ms: number): string {
  const sec = Math.max(1, Math.round(ms / 1000));
  if (sec < 60) return `${sec}s`;
  const min = Math.round(sec / 60);
  if (min < 60) return `${min}m`;
  const h = Math.round(min / 60);
  if (h < 24) return `${h}h`;
  return `${Math.round(h / 24)}j`;
}

export function buildGiveawayDraftPanel(guild: Guild, draft: GiveawayConfig) {
  const cfg = botStorage.getGuild(guild.id);
  const themeInfo = CARD_THEMES[draft.cardTheme] || CARD_THEMES.sakura;
  const targetChannel = draft.channelId ? `<#${draft.channelId}>` : 'Salon courant';

  const embed = new EmbedBuilder()
    .setColor(resolveEmbedColor(themeInfo.accent))
    .setTitle(`ℹ️ Aperçu du Giveaway`)
    .setDescription(
      [
        `${draft.emoji} **Lot :** ${draft.prize}`,
        `⏱️ **Durée :** ${formatDurationFrench(draft.durationMs)}`,
        `👥 **Gagnants :** ${draft.winnersCount}`,
        `🎨 **Fond carte gagnant :** ${themeInfo.label}`,
        `🔔 **Salon :** ${targetChannel}`,
        '',
        `> ${draft.description || 'Cliquez sur le bouton pour participer au tirage au sort !'}`,
        '',
        `Personnalisez l’émoji, le lot ou le fond de la carte gagnant ci-dessous puis cliquez sur **Lancer**.`,
      ].join('\n')
    )
    .setFooter({text: `${guild.name} · Générateur Giveaway`});

  const rowTheme = new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
    new StringSelectMenuBuilder()
      .setCustomId('gw:draft_theme')
      .setPlaceholder('Choisir le fond de la carte gagnant...')
      .addOptions(
        (Object.keys(CARD_THEMES) as WinnerCardTheme[]).map((k) => ({
          label: `Fond : ${CARD_THEMES[k].label}`,
          value: k,
          default: draft.cardTheme === k,
        }))
      )
  );

  const rowChannel = new ActionRowBuilder<ChannelSelectMenuBuilder>().addComponents(
    new ChannelSelectMenuBuilder()
      .setCustomId('gw:draft_channel')
      .setPlaceholder('Choisir le salon du giveaway (optionnel)...')
      .setChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)
  );

  const rowButtons = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId('gw:draft_modal')
      .setLabel('Lot, Durée, Émoji & Texte')
      .setEmoji('✏️')
      .setStyle(ButtonStyle.Primary),
    new ButtonBuilder()
      .setCustomId('gw:draft_launch')
      .setLabel('Lancer')
      .setEmoji('🚀')
      .setStyle(ButtonStyle.Success),
    new ButtonBuilder()
      .setCustomId('gw:draft_cancel')
      .setLabel('Annuler')
      .setStyle(ButtonStyle.Secondary)
  );

  void cfg;
  return {embeds: [embed], components: [rowTheme, rowChannel, rowButtons]};
}

export function buildGiveawayLiveEmbed(opts: {
  id?: string;
  prize: string;
  description: string;
  endsAt: number;
  winnersCount: number;
  participantsCount: number;
  hostId: string;
  emoji: string;
  theme: WinnerCardTheme;
  ended: boolean;
  paused?: boolean;
  winnerIds?: string[];
}) {
  const themeInfo = CARD_THEMES[opts.theme] || CARD_THEMES.sakura;
  const endTs = Math.floor(opts.endsAt / 1000);
  const statusLine = opts.ended
    ? '🏁 **TIRAGE TERMINÉ !**'
    : opts.paused
      ? '⏸️ **GIVEAWAY EN PAUSE**'
      : '⚡ **PARTICIPEZ MAINTENANT !**';

  const timeLine = opts.ended
    ? `⏱️ **Fin :** Terminé (<t:${endTs}:R>)`
    : opts.paused
      ? '⏱️ **Fin :** *En pause*'
      : `⏱️ **Fin :** <t:${endTs}:R> (<t:${endTs}:t>)`;

  const lines = [
    `${opts.emoji} **${opts.prize}**`,
    '',
    statusLine,
    timeLine,
    `👥 **Gagnant(s) :** ${opts.winnersCount}`,
    `🎟️ **Participants :** ${opts.participantsCount}`,
    `🎀 **Organisé par :** <@${opts.hostId}>`,
  ];

  if (opts.ended && opts.winnerIds) {
    lines.push(
      `🏆 **Vainqueur(s) :** ${
        opts.winnerIds.length > 0
          ? opts.winnerIds.map((id) => `<@${id}>`).join(', ')
          : 'Aucun participant'
      }`
    );
  }

  if (opts.description) {
    lines.push('', `> ${opts.description}`);
  }

  const footerText = opts.id
    ? `ID : ${opts.id} · Fond carte : ${themeInfo.label}`
    : `Fond carte : ${themeInfo.label}`;

  const embed = new EmbedBuilder()
    .setColor(resolveEmbedColor(themeInfo.accent))
    .setTitle(`${opts.emoji} GIVEAWAY ${opts.emoji}`)
    .setDescription(lines.join('\n'))
    .setFooter({text: footerText})
    .setTimestamp(opts.endsAt);

  return embed;
}
