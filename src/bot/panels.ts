import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelSelectMenuBuilder,
  ChannelType,
  EmbedBuilder,
  RoleSelectMenuBuilder,
  StringSelectMenuBuilder,
} from 'discord.js';
import type {Guild} from 'discord.js';
import {CARD_THEMES} from './cardRenderer.ts';
import {
  CATEGORY_META,
  UNIFIED_COMMANDS,
  getCommandsByCategory,
} from './commandsRegistry.ts';
import {botStorage} from './storage.ts';
import type {
  CommandCategoryId,
  GiveawayConfig,
  GuildConfig,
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

export function buildHelpPanel(opts: {
  guild: Guild;
  cfg: GuildConfig;
  category: CommandCategoryId | 'home';
  page: number;
  searchFilter?: string;
}) {
  const prefix = cfgPrefix(opts.cfg);
  const color = resolveEmbedColor(opts.cfg.themeColor);
  const totalCommands = UNIFIED_COMMANDS.length;

  const categoryOptions = (Object.keys(CATEGORY_META) as CommandCategoryId[]).map(
    (catId) => {
      const meta = CATEGORY_META[catId];
      const count = getCommandsByCategory(catId).length;
      return {
        label: `${meta.label} (${count})`,
        value: catId,
        description: meta.description.slice(0, 95),
        emoji: meta.emoji,
        default: opts.category === catId,
      };
    }
  );

  const selectMenu = new StringSelectMenuBuilder()
    .setCustomId('help:select_category')
    .setPlaceholder('Choisir une catégorie de commandes...')
    .addOptions([
      {
        label: 'Accueil du panneau',
        value: 'home',
        description: `Vue d’ensemble des ${totalCommands} commandes unifiées`,
        emoji: '🏠',
        default: opts.category === 'home',
      },
      ...categoryOptions,
    ]);

  const rowSelect = new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
    selectMenu
  );

  if (opts.category === 'home' && !opts.searchFilter) {
    const embed = new EmbedBuilder()
      .setColor(color)
      .setTitle(`✨ Centre d’aide unifié — ${opts.guild.name}`)
      .setDescription(
        [
          `Toutes les commandes du bot sont regroupées **dans ce seul panneau**, en français, sans doublon et avec le préfixe unique \`${prefix}\`.`,
          '',
          `> **Préfixe :** \`${prefix}\`  ·  **Commandes :** \`${totalCommands}\`  ·  **Disponibilité :** \`24h/24 · 7j/7\``,
          `> \`[ ]\` optionnel  ·  \`< >\` requis  ·  Utilisez \`${prefix}config\` pour tout configurer.`,
        ].join('\n')
      )
      .setThumbnail(opts.guild.iconURL({size: 256}) || null);

    for (const catId of Object.keys(CATEGORY_META) as CommandCategoryId[]) {
      const meta = CATEGORY_META[catId];
      const cmds = getCommandsByCategory(catId);
      const preview = cmds
        .slice(0, 5)
        .map((c) => `\`${prefix}${c.name}\``)
        .join(' · ');
      embed.addFields({
        name: `${meta.emoji} ${meta.label} (${cmds.length})`,
        value: `${meta.description}\n${preview}…`,
        inline: true,
      });
    }

    embed.setFooter({
      text: `${opts.guild.name} · Sélectionnez une catégorie ci-dessous`,
    });

    const rowButtons = new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder()
        .setCustomId('help:search_modal')
        .setLabel('Rechercher une commande')
        .setEmoji('🔎')
        .setStyle(ButtonStyle.Primary),
      new ButtonBuilder()
        .setCustomId('help:open_config')
        .setLabel('Ouvrir .config')
        .setEmoji('⚙️')
        .setStyle(ButtonStyle.Secondary)
    );

    return {embeds: [embed], components: [rowSelect, rowButtons]};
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

  const catMeta =
    opts.category === 'home'
      ? {
          emoji: '🔎',
          label: `Résultats pour « ${opts.searchFilter} »`,
          description: `${list.length} commande(s) trouvée(s).`,
        }
      : CATEGORY_META[opts.category];

  const lines = slice.map((cmd) => {
    const usage = cmd.usage.startsWith('.')
      ? `${prefix}${cmd.usage.slice(1)}`
      : `${prefix}${cmd.usage}`;
    const aliasText =
      opts.cfg.helpAliasEnabled && cmd.aliases && cmd.aliases.length > 0
        ? ` *(alias : ${cmd.aliases.map((a) => `\`${prefix}${a}\``).join(', ')})*`
        : '';
    return `\`${usage}\`${aliasText}\n${cmd.description}`;
  });

  const embed = new EmbedBuilder()
    .setColor(color)
    .setTitle(`${catMeta.emoji} ${catMeta.label} — Commandes`)
    .setDescription(
      [
        catMeta.description,
        `Préfixe : \`${prefix}\` · **${list.length} commandes** · page **${safePage + 1}/${totalPages}**`,
        '`[ ]` optionnel · `< >` requis',
        '──────────────────────────────────',
        lines.length > 0
          ? lines.join('\n\n')
          : 'Aucune commande ne correspond à cette recherche.',
      ].join('\n')
    )
    .setFooter({
      text: `${opts.guild.name} · Panneau .help unifié`,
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
      .setEmoji('🏠')
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId(`help:page:${catKey}:${safePage + 1}:${searchKey}`)
      .setLabel('Suivant')
      .setEmoji('▶️')
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(safePage >= totalPages - 1),
    new ButtonBuilder()
      .setCustomId('help:search_modal')
      .setLabel('Rechercher')
      .setEmoji('🔎')
      .setStyle(ButtonStyle.Primary)
  );

  return {embeds: [embed], components: [rowSelect, rowButtons]};
}

function cfgPrefix(cfg: GuildConfig): string {
  return cfg.prefix || '.';
}

export type ConfigSection =
  | 'general'
  | 'security'
  | 'logs_welcome'
  | 'tickets'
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
        name: 'Alias dans .help',
        value: cfg.helpAliasEnabled ? '✅ Affichés' : '❌ Masqués',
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
        .setLabel('Modifier préfixe / couleur')
        .setEmoji('✏️')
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
        .setCustomId('cfg:toggle_welcome')
        .setLabel(cfg.welcomeEnabled ? 'Bienvenue : ON' : 'Bienvenue : OFF')
        .setStyle(cfg.welcomeEnabled ? ButtonStyle.Success : ButtonStyle.Secondary),
      new ButtonBuilder()
        .setCustomId('cfg:toggle_boost')
        .setLabel(cfg.boostEnabled ? 'Boost Embed : ON' : 'Boost Embed : OFF')
        .setStyle(cfg.boostEnabled ? ButtonStyle.Success : ButtonStyle.Secondary),
      new ButtonBuilder()
        .setCustomId('cfg:create_all_logs')
        .setLabel('Créer tous les salons Logs')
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
  } else {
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
        name: 'Rôle automatique',
        value: cfg.autoroleId ? `<@&${cfg.autoroleId}>` : 'Aucun',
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
  }

  return {embeds: [embed], components};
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
  prize: string;
  description: string;
  endsAt: number;
  winnersCount: number;
  participantsCount: number;
  hostId: string;
  emoji: string;
  theme: WinnerCardTheme;
  ended: boolean;
  winnerIds?: string[];
}) {
  const themeInfo = CARD_THEMES[opts.theme] || CARD_THEMES.sakura;
  const endTs = Math.floor(opts.endsAt / 1000);
  const statusLine = opts.ended
    ? '🏁 **TIRAGE TERMINÉ !**'
    : '⚡ **PARTICIPEZ MAINTENANT !**';

  const lines = [
    `${opts.emoji} **${opts.prize}**`,
    '',
    statusLine,
    `⏱️ **Fin :** ${opts.ended ? `Terminé (<t:${endTs}:R>)` : `<t:${endTs}:R> (<t:${endTs}:t>)`}`,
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

  const embed = new EmbedBuilder()
    .setColor(resolveEmbedColor(themeInfo.accent))
    .setTitle(`${opts.emoji} GIVEAWAY ${opts.emoji}`)
    .setDescription(lines.join('\n'))
    .setFooter({text: `Fond carte : ${themeInfo.label}`})
    .setTimestamp(opts.endsAt);

  return embed;
}
