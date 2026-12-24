export type CommandCategoryId =
  | 'absences'
  | 'sanctions'
  | 'moderation'
  | 'security'
  | 'roles'
  | 'configuration'
  | 'utilitaires'
  | 'stats_ranks'
  | 'tickets_vocal'
  | 'economie'
  | 'entreprise_illegal'
  | 'jeux_equipes'
  | 'aide';

export interface CommandDefinition {
  name: string;
  usage: string;
  description: string;
  category: CommandCategoryId;
  aliases?: string[];
  minPerm?: number;
}

export type SanctionFilterKey =
  | 'all'
  | 'bans'
  | 'blacklist'
  | 'mutes'
  | 'warns'
  | 'blrank'
  | 'derank';

export interface SanctionRecord {
  id: string;
  userId: string;
  moderatorId: string;
  type:
    | 'warn'
    | 'unwarn'
    | 'mute'
    | 'unmute'
    | 'cmute'
    | 'uncmute'
    | 'kick'
    | 'ban'
    | 'unban'
    | 'softban'
    | 'tempban'
    | 'bl'
    | 'unbl'
    | 'blrank'
    | 'unblrank'
    | 'derank';
  reason: string;
  createdAt: number;
  expiresAt?: number;
  active?: boolean;
}

export interface MemberNote {
  id: string;
  authorId: string;
  text: string;
  createdAt: number;
}

export interface TempRoleEntry {
  userId: string;
  roleId: string;
  expiresAt: number;
}

export interface ReminderEntry {
  id: string;
  userId: string;
  channelId: string;
  guildId: string;
  text: string;
  triggerAt: number;
}

export interface GiveawayConfig {
  prize: string;
  description: string;
  durationMs: number;
  winnersCount: number;
  channelId: string | null;
  emoji: string;
  cardTheme: WinnerCardTheme;
  hostId: string;
}

export type WinnerCardTheme =
  | 'sakura'
  | 'obsidian'
  | 'royal_gold'
  | 'emerald'
  | 'crimson'
  | 'ocean';

export interface ActiveGiveaway {
  id: string;
  guildId: string;
  channelId: string;
  messageId: string;
  hostId: string;
  prize: string;
  description: string;
  winnersCount: number;
  emoji: string;
  cardTheme: WinnerCardTheme;
  endsAt: number;
  participants: string[];
  ended: boolean;
  winnerIds?: string[];
  paused?: boolean;
  pausedRemainingMs?: number;
}

export interface ServerSnapshotChannel {
  id: string;
  name: string;
  type: number;
  parentId: string | null;
  position: number;
  topic: string | null;
  nsfw: boolean;
  rateLimitPerUser: number;
  permissionOverwrites: Array<{
    id: string;
    type: number;
    allow: string;
    deny: string;
  }>;
}

export interface ServerSnapshotRole {
  id: string;
  name: string;
  color: number;
  hoist: boolean;
  mentionable: boolean;
  permissions: string;
  position: number;
}

export interface ServerSnapshot {
  id: string;
  name: string;
  createdAt: number;
  createdBy: string;
  roles: ServerSnapshotRole[];
  channels: ServerSnapshotChannel[];
}

export interface MemberEcoProfile {
  pocket: number;
  bank: number;
  bankLimit: number;
  livret: number;
  xp: number;
  level: number;
  messagesCount: number;
  voiceMinutes: number;
  messagesHistory: Record<string, number>;
  voiceHistory: Record<string, number>;
  rep: number;
  job: string | null;
  inventory: Record<string, number>;
  buildings: Record<string, number>;
  tycoon: Record<string, number>;
  cryptoWallet: number;
  printerLevel: number;
  printerBattery: number;
  printerCooling: number;
  cards: string[];
  badges: string[];
  inPrisonUntil: number;
  bailAmount: number;
  pegre: {voleur: number; cambrioleur: number; hacker: number};
  securityLevel: number;
  entrepriseName: string | null;
  invitesReal: number;
  invitesJoined: number;
  invitesLeft: number;
  cooldowns: Record<string, number>;
  abuseCounts: Record<string, number>;
  personalRoleId: string | null;
}

export interface EntrepriseData {
  name: string;
  ownerId: string;
  bank: number;
  employees: string[];
  security: number;
  createdAt: number;
}

export interface TeamData {
  id: string;
  name: string;
  description: string;
  leaderId: string;
  officers: string[];
  members: string[];
  bank: number;
  army: Record<string, number>;
  buildings: Record<string, number>;
  createdAt: number;
}

export interface AutoRankRule {
  roleId: string;
  mode: 'voice_hours' | 'messages';
  threshold: number;
}

export type TicketCategoryKey = 'gs' | 'co' | 'rgv' | 'ga' | 'gp' | 'autres';

export interface TicketCategoryConfig {
  key: TicketCategoryKey;
  label: string;
  emoji: string;
  description: string;
  discordCategoryId: string | null;
  staffRoleIds: string[];
}

export interface GuildConfig {
  prefix: string;
  language: 'fr' | 'en';
  themeColor: string;
  cardTheme: WinnerCardTheme;
  publicEnabled: boolean;
  helpAliasEnabled: boolean;
  helpType: 'button' | 'select' | 'hybrid';
  banClearSeconds: number;
  useTimeoutForMute: boolean;
  mutedRoleId: string | null;
  autoroleId: string | null;
  ancienDays: number;
  logsChannelId: string | null;
  modLogChannelId: string | null;
  welcomeChannelId: string | null;
  welcomeMessage: string;
  welcomeEnabled: boolean;
  greetChannels: string[];
  boostChannelId: string | null;
  boostMessage: string;
  boostEnabled: boolean;
  reportChannelId: string | null;
  suggestionChannelId: string | null;
  inviteLogChannelId: string | null;
  ticketCategoryId: string | null;
  ticketLogChannelId: string | null;
  ticketCategories: Record<TicketCategoryKey, TicketCategoryConfig>;
  modmailEnabled: boolean;
  modmailCategoryId: string | null;
  voicemasterGeneratorId: string | null;
  voicemasterPermRoleId: string | null;
  soutienRoleId: string | null;
  soutienText: string;
  soutienTagRoleId: string | null;
  antilink: boolean;
  antilinkExceptions: Record<string, 'allow' | 'deny'>;
  antispam: boolean;
  antispamExceptions: Record<string, 'allow' | 'deny'>;
  antimassmention: boolean;
  badwordsEnabled: boolean;
  badwordsList: string[];
  antiraidEnabled: boolean;
  antiraidThreshold: number;
  antinukeEnabled: boolean;
  antinukeThreshold: number;
  antimoveEnabled: boolean;
  autoReconstructEnabled: boolean;
  lockdownActive: boolean;
  vanityAlertEnabled: boolean;
  vanityAlertChannelId: string | null;
  lastKnownVanity: string | null;
  whitelist: string[];
  piconlyChannels: string[];
  autothreadChannels: string[];
  autoreactRules: Record<string, string>;
  lockedNicknames: Record<string, string>;
  emojiRestrictions: Record<string, string[]>;
  aliases: Record<string, string>;
  customCommands: Record<string, string>;
  permLevels: Record<string, number>;
  staffTierNames: Record<string, string>;
  commandMinPerms: Record<string, number>;
  rpConfig: {
    enabled: boolean;
    title: string;
    description: string;
    anchorRoleId: string | null;
    minVoiceMinutes: number;
    minMessages: number;
  };
  autoRankRules: AutoRankRule[];
  autoDerank: boolean;
  lbHiddenRoles: string[];
  lbWeeklyEnabled: boolean;
  liveBoardCategoryId: string | null;
  liveVoiceChannelId: string | null;
  liveMessagesChannelId: string | null;
  counterChannelIds: string[];
  memberCountVoiceChannelId: string | null;
  casinoAccessRoleId: string | null;
  casinoAccessChannelId: string | null;
  ecoSettings: {
    voiceGainPerMin: number;
    logsChannelId: string | null;
    managerRoleId: string | null;
    chestGenerosity: number;
    abuseLimitPerDay: number;
    accessRoleId: string | null;
  };
  sanctions: SanctionRecord[];
  notes: Record<string, MemberNote[]>;
  tempRoles: TempRoleEntry[];
  blRank: Record<string, string>;
  members: Record<string, MemberEcoProfile>;
  entreprises: Record<string, EntrepriseData>;
  teams: Record<string, TeamData>;
  snapshots: ServerSnapshot[];
  giveaways: ActiveGiveaway[];
  inviteRewards: Array<{invites: number; roleId: string}>;
  suggestionVotes: Record<string, {up: string[]; down: string[]; text: string}>;
  activeTickets: Record<
    string,
    {
      ownerId: string;
      categoryKey?: TicketCategoryKey;
      claimedBy?: string | null;
      createdAt: number;
    }
  >;
  absences: AbsenceRecord[];
  tempVoiceChannels: Record<string, {ownerId: string; locked: boolean}>;
}

export interface AbsenceRecord {
  id: string;
  userId: string;
  reason: string;
  startedAt: number;
  endsAt: number;
  active: boolean;
}

export interface GlobalBotDatabase {
  guilds: Record<string, GuildConfig>;
  globalBlacklist: Record<string, {reason: string; by: string; at: number}>;
  botBlockedUsers: string[];
  reminders: ReminderEntry[];
  cryptoPrice: number;
  cryptoHistory: number[];
  prefixMigratedToDash?: boolean;
}
