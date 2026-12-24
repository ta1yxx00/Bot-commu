export type BotConnectionState =
  | 'not_configured'
  | 'connecting'
  | 'ready'
  | 'error';

export type PresenceStatus = 'online' | 'idle' | 'dnd' | 'invisible';

export type PresenceActivityKind =
  | 'None'
  | 'Playing'
  | 'Watching'
  | 'Listening'
  | 'Competing'
  | 'Custom';

export interface AuthStatusResponse {
  mode: 'env_passcode' | 'claimed' | 'unclaimed';
  authenticated: boolean;
}

export interface BotUserSummary {
  id: string;
  username: string;
  tag: string;
  avatarUrl: string | null;
  verified: boolean;
  createdAt: string;
}

export interface BotPresenceState {
  status: PresenceStatus;
  activityKind: PresenceActivityKind;
  activityName: string;
}

export interface BotOverviewResponse {
  state: BotConnectionState;
  tokenConfigured: boolean;
  privilegedIntentsMissing: boolean;
  lastError: string | null;
  pingMs: number | null;
  uptimeMs: number | null;
  guildCount: number;
  totalMembers: number;
  autoPingEnabled: boolean;
  alwaysOnlineEnabled: boolean;
  unifiedCommandsCount?: number;
  botUser: BotUserSummary | null;
  presence: BotPresenceState;
}

export interface GuildChannelSummary {
  id: string;
  name: string;
  type: 'text' | 'announcement' | 'forum' | 'voice' | 'other';
  parentName: string | null;
  position: number;
  canSend: boolean;
  canReadHistory: boolean;
}

export interface GuildSummary {
  id: string;
  name: string;
  iconUrl: string | null;
  memberCount: number;
  ownerId: string;
  textChannelCount: number;
  voiceChannelCount: number;
  channels: GuildChannelSummary[];
}

export interface GuildConfigSummary {
  guildId: string;
  prefix: string;
  language: 'fr' | 'en';
  themeColor: string;
  cardTheme: 'sakura' | 'obsidian' | 'royal_gold' | 'emerald' | 'crimson' | 'ocean';
  publicEnabled: boolean;
  helpAliasEnabled: boolean;
  antiraidEnabled: boolean;
  antinukeEnabled: boolean;
  antimoveEnabled: boolean;
  autoReconstructEnabled: boolean;
  antilink: boolean;
  antispam: boolean;
  antimassmention: boolean;
  lockdownActive: boolean;
  useTimeoutForMute: boolean;
  welcomeEnabled: boolean;
  boostEnabled: boolean;
  voiceGainPerMin: number;
}

export interface ChannelMessageItem {
  id: string;
  channelId: string;
  content: string;
  createdAt: string;
  editedAt: string | null;
  author: {
    id: string;
    username: string;
    displayName: string;
    avatarUrl: string | null;
    bot: boolean;
  };
  embedsCount: number;
  attachmentsCount: number;
  isOwnMessage: boolean;
}

export interface ApplicationCommandItem {
  id: string;
  name: string;
  description: string;
  scope: 'global' | 'guild';
  guildName: string | null;
  optionsCount: number;
}

export interface UnifiedCommandCategoryItem {
  id: string;
  label: string;
  emoji: string;
  description: string;
  prefix: string;
  count: number;
}

export interface UnifiedCommandItem {
  name: string;
  usage: string;
  description: string;
  category: string;
  prefix: string;
  aliases: string[];
  minPerm: number;
}

export interface BotCatalogResponse {
  categories: UnifiedCommandCategoryItem[];
  commands: UnifiedCommandItem[];
}

export interface GatewayLogEntry {
  id: string;
  timestamp: string;
  level: 'info' | 'warn' | 'error' | 'event';
  source: string;
  message: string;
}
