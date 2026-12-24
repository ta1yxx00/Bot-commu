import fs from 'node:fs';
import path from 'node:path';
import type {
  GlobalBotDatabase,
  GuildConfig,
  MemberEcoProfile,
  TicketCategoryConfig,
  TicketCategoryKey,
} from './types.ts';

export const DEFAULT_TICKET_CATEGORIES: Record<TicketCategoryKey, TicketCategoryConfig> = {
  gs: {
    key: 'gs',
    label: '[GS] Gestion Staff',
    emoji: '🛡️',
    description: 'Candidatures, questions ou signalements concernant le staff.',
    discordCategoryId: null,
    staffRoleIds: [],
  },
  co: {
    key: 'co',
    label: '[CO] Contacte Owner',
    emoji: '👑',
    description: 'Contacter directement la direction du serveur.',
    discordCategoryId: null,
    staffRoleIds: [],
  },
  rgv: {
    key: 'rgv',
    label: '[RGV] Réclame Giveaways',
    emoji: '🎁',
    description: 'Réclamer votre lot suite à une victoire en giveaway.',
    discordCategoryId: null,
    staffRoleIds: [],
  },
  ga: {
    key: 'ga',
    label: '[GA] Gestion Abus',
    emoji: '⚖️',
    description: 'Signaler un abus de pouvoir ou un problème grave.',
    discordCategoryId: null,
    staffRoleIds: [],
  },
  gp: {
    key: 'gp',
    label: '[GP] Gestion Partenariat',
    emoji: '🤝',
    description: 'Demandes de partenariat et collaborations avec le serveur.',
    discordCategoryId: null,
    staffRoleIds: [],
  },
  autres: {
    key: 'autres',
    label: 'Autres',
    emoji: '📩',
    description: 'Toute autre demande ne correspondant pas aux catégories ci-dessus.',
    discordCategoryId: null,
    staffRoleIds: [],
  },
};

function cloneDefaultTicketCategories(): Record<TicketCategoryKey, TicketCategoryConfig> {
  return {
    gs: {...DEFAULT_TICKET_CATEGORIES.gs, staffRoleIds: []},
    co: {...DEFAULT_TICKET_CATEGORIES.co, staffRoleIds: []},
    rgv: {...DEFAULT_TICKET_CATEGORIES.rgv, staffRoleIds: []},
    ga: {...DEFAULT_TICKET_CATEGORIES.ga, staffRoleIds: []},
    gp: {...DEFAULT_TICKET_CATEGORIES.gp, staffRoleIds: []},
    autres: {...DEFAULT_TICKET_CATEGORIES.autres, staffRoleIds: []},
  };
}

const DATA_DIR = path.resolve(process.cwd(), '.botdesk-data');
const DB_FILE = path.resolve(DATA_DIR, 'bot-db.json');

function createDefaultDatabase(): GlobalBotDatabase {
  return {
    guilds: {},
    globalBlacklist: {},
    botBlockedUsers: [],
    reminders: [],
    cryptoPrice: 420,
    cryptoHistory: [380, 395, 410, 405, 420],
    prefixMigratedToDash: true,
  };
}

export function createDefaultGuildConfig(): GuildConfig {
  return {
    prefix: '-',
    language: 'fr',
    themeColor: '#5865F2',
    cardTheme: 'sakura',
    publicEnabled: true,
    helpAliasEnabled: true,
    helpType: 'hybrid',
    banClearSeconds: 86400,
    useTimeoutForMute: true,
    mutedRoleId: null,
    autoroleId: null,
    ancienDays: 30,
    logsChannelId: null,
    modLogChannelId: null,
    welcomeChannelId: null,
    welcomeMessage: 'Bienvenue {user} sur **{server}** ! Nous sommes désormais {memberCount} membres.',
    welcomeEnabled: false,
    greetChannels: [],
    boostChannelId: null,
    boostMessage: 'Merci {user} pour ton boost sur **{server}** !',
    boostEnabled: false,
    reportChannelId: null,
    suggestionChannelId: null,
    inviteLogChannelId: null,
    ticketCategoryId: null,
    ticketLogChannelId: null,
    ticketCategories: cloneDefaultTicketCategories(),
    modmailEnabled: false,
    modmailCategoryId: null,
    voicemasterGeneratorId: null,
    voicemasterPermRoleId: null,
    soutienRoleId: null,
    soutienText: '',
    soutienTagRoleId: null,
    antilink: false,
    antilinkExceptions: {},
    antispam: false,
    antispamExceptions: {},
    antimassmention: false,
    badwordsEnabled: false,
    badwordsList: [],
    antiraidEnabled: false,
    antiraidThreshold: 6,
    antinukeEnabled: false,
    antinukeThreshold: 4,
    antimoveEnabled: false,
    autoReconstructEnabled: false,
    lockdownActive: false,
    vanityAlertEnabled: false,
    vanityAlertChannelId: null,
    lastKnownVanity: null,
    whitelist: [],
    piconlyChannels: [],
    autothreadChannels: [],
    autoreactRules: {},
    lockedNicknames: {},
    emojiRestrictions: {},
    aliases: {},
    customCommands: {},
    permLevels: {},
    staffTierNames: {
      '1': 'Modérateur Junior',
      '3': 'Modérateur',
      '5': 'Responsable Staff',
      '7': 'Administrateur',
      '9': 'Propriétaire',
    },
    commandMinPerms: {},
    rpConfig: {
      enabled: true,
      title: 'Rôle Personnalisé',
      description: 'Débloque et personnalise ton propre rôle grâce à ton activité sur le serveur.',
      anchorRoleId: null,
      minVoiceMinutes: 60,
      minMessages: 100,
    },
    autoRankRules: [],
    autoDerank: false,
    lbHiddenRoles: [],
    lbWeeklyEnabled: false,
    liveBoardCategoryId: null,
    liveVoiceChannelId: null,
    liveMessagesChannelId: null,
    counterChannelIds: [],
    memberCountVoiceChannelId: null,
    casinoAccessRoleId: null,
    casinoAccessChannelId: null,
    ecoSettings: {
      voiceGainPerMin: 15,
      logsChannelId: null,
      managerRoleId: null,
      chestGenerosity: 1,
      abuseLimitPerDay: 0,
      accessRoleId: null,
    },
    sanctions: [],
    notes: {},
    tempRoles: [],
    blRank: {},
    members: {},
    entreprises: {},
    teams: {},
    snapshots: [],
    giveaways: [],
    inviteRewards: [],
    suggestionVotes: {},
    activeTickets: {},
    absences: [],
    tempVoiceChannels: {},
  };
}

export function createDefaultMemberEco(): MemberEcoProfile {
  return {
    pocket: 250,
    bank: 0,
    bankLimit: 10000,
    livret: 0,
    xp: 0,
    level: 1,
    messagesCount: 0,
    voiceMinutes: 0,
    messagesHistory: {},
    voiceHistory: {},
    rep: 0,
    job: null,
    inventory: {},
    buildings: {},
    tycoon: {},
    cryptoWallet: 0,
    printerLevel: 1,
    printerBattery: 100,
    printerCooling: 100,
    cards: [],
    badges: [],
    inPrisonUntil: 0,
    bailAmount: 0,
    pegre: {voleur: 1, cambrioleur: 1, hacker: 1},
    securityLevel: 0,
    entrepriseName: null,
    invitesReal: 0,
    invitesJoined: 0,
    invitesLeft: 0,
    cooldowns: {},
    abuseCounts: {},
    personalRoleId: null,
  };
}

class BotStorageManager {
  private db: GlobalBotDatabase;
  private saveTimer: ReturnType<typeof setTimeout> | null = null;

  constructor() {
    this.db = this.loadFromDisk();
  }

  private loadFromDisk(): GlobalBotDatabase {
    try {
      if (!fs.existsSync(DB_FILE)) {
        return createDefaultDatabase();
      }
      const raw = fs.readFileSync(DB_FILE, 'utf8');
      const parsed = JSON.parse(raw) as Partial<GlobalBotDatabase>;
      const base = createDefaultDatabase();
      const loadedGuilds = parsed.guilds ?? {};
      let needsSave = false;
      if (!parsed.prefixMigratedToDash) {
        for (const g of Object.values(loadedGuilds)) {
          if (!g.prefix || g.prefix === '.') {
            g.prefix = '-';
          }
        }
        needsSave = true;
      }
      const hydrated: GlobalBotDatabase = {
        ...base,
        ...parsed,
        guilds: loadedGuilds,
        globalBlacklist: parsed.globalBlacklist ?? {},
        botBlockedUsers: Array.isArray(parsed.botBlockedUsers)
          ? parsed.botBlockedUsers
          : [],
        reminders: Array.isArray(parsed.reminders) ? parsed.reminders : [],
        cryptoHistory:
          Array.isArray(parsed.cryptoHistory) && parsed.cryptoHistory.length > 0
            ? parsed.cryptoHistory
            : base.cryptoHistory,
        prefixMigratedToDash: true,
      };
      if (needsSave) {
        this.saveTimer = setTimeout(() => {
          this.saveTimer = null;
          this.saveNow();
        }, 50);
      }
      return hydrated;
    } catch {
      return createDefaultDatabase();
    }
  }

  public saveSoon(): void {
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      this.saveNow();
    }, 600);
  }

  public saveNow(): void {
    try {
      fs.mkdirSync(DATA_DIR, {recursive: true});
      const tmp = `${DB_FILE}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(this.db, null, 2), 'utf8');
      fs.renameSync(tmp, DB_FILE);
    } catch {
      // ignore write errors
    }
  }

  public getRaw(): GlobalBotDatabase {
    return this.db;
  }

  public getGuild(guildId: string): GuildConfig {
    if (!this.db.guilds[guildId]) {
      this.db.guilds[guildId] = createDefaultGuildConfig();
      this.saveSoon();
    } else {
      // Ensure new fields exist on older records
      const defaults = createDefaultGuildConfig();
      const existingCats = this.db.guilds[guildId].ticketCategories || {};
      const mergedCats = cloneDefaultTicketCategories();
      for (const k of Object.keys(mergedCats) as TicketCategoryKey[]) {
        if (existingCats[k]) {
          mergedCats[k] = {
            ...mergedCats[k],
            ...existingCats[k],
            staffRoleIds: Array.isArray(existingCats[k].staffRoleIds)
              ? existingCats[k].staffRoleIds
              : [],
          };
        }
      }
      this.db.guilds[guildId] = {
        ...defaults,
        ...this.db.guilds[guildId],
        ticketCategories: mergedCats,
        absences: Array.isArray(this.db.guilds[guildId].absences)
          ? this.db.guilds[guildId].absences
          : [],
        rpConfig: {
          ...defaults.rpConfig,
          ...(this.db.guilds[guildId].rpConfig || {}),
        },
        ecoSettings: {
          ...defaults.ecoSettings,
          ...(this.db.guilds[guildId].ecoSettings || {}),
        },
      };
    }
    return this.db.guilds[guildId];
  }

  public getMember(guildId: string, userId: string): MemberEcoProfile {
    const guild = this.getGuild(guildId);
    if (!guild.members[userId]) {
      guild.members[userId] = createDefaultMemberEco();
      this.saveSoon();
    } else {
      const defaults = createDefaultMemberEco();
      guild.members[userId] = {
        ...defaults,
        ...guild.members[userId],
        pegre: {
          ...defaults.pegre,
          ...(guild.members[userId].pegre || {}),
        },
      };
    }
    return guild.members[userId];
  }
}

export const botStorage = new BotStorageManager();
