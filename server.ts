import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import dotenv from 'dotenv';
import express from 'express';
import type {NextFunction, Request, Response} from 'express';
import {EmbedBuilder} from 'discord.js';
import {createServer as createViteServer} from 'vite';
import {
  CATEGORY_META,
  UNIFIED_COMMANDS,
  formatCommandUsage,
  getCategoryPrefix,
  getCommandsByCategory,
} from './src/bot/commandsRegistry.ts';
import {botRuntime, registerGracefulShutdown} from './src/bot/runtime.ts';
import {botStorage} from './src/bot/storage.ts';
import type {CommandCategoryId, WinnerCardTheme} from './src/bot/types.ts';
import type {
  ApplicationCommandItem,
  AuthStatusResponse,
  BotCatalogResponse,
  ChannelMessageItem,
  GuildConfigSummary,
  PresenceActivityKind,
  PresenceStatus,
} from './src/lib/discordTypes.ts';

dotenv.config();

const PORT = Number(process.env.PORT || 3000);
const DATA_DIR = path.resolve(process.cwd(), '.botdesk-data');
const AUTH_FILE = path.resolve(DATA_DIR, 'admin-auth.json');

const SESSION_SECRET =
  process.env.SESSION_SECRET && process.env.SESSION_SECRET.trim().length >= 16
    ? process.env.SESSION_SECRET.trim()
    : crypto.randomBytes(32).toString('hex');

const SESSION_TTL_MS = 1000 * 60 * 60 * 12; // 12 heures
const revokedTokens = new Map<string, number>();

interface StoredAdminCredential {
  salt: string;
  hash: string;
  claimedAt: string;
}

interface RateLimitBucket {
  count: number;
  resetAt: number;
}

const authRateLimits = new Map<string, RateLimitBucket>();

function checkAuthRateLimit(ip: string): boolean {
  const now = Date.now();
  const bucket = authRateLimits.get(ip);
  if (!bucket || bucket.resetAt <= now) {
    authRateLimits.set(ip, {count: 1, resetAt: now + 5 * 60 * 1000});
    return true;
  }
  if (bucket.count >= 15) {
    return false;
  }
  bucket.count += 1;
  return true;
}

function getEnvPasscode(): string | null {
  const raw = process.env.ADMIN_PASSCODE;
  if (!raw || !raw.trim()) {
    return null;
  }
  return raw.trim();
}

function readStoredCredential(): StoredAdminCredential | null {
  try {
    if (!fs.existsSync(AUTH_FILE)) {
      return null;
    }
    const raw = fs.readFileSync(AUTH_FILE, 'utf8');
    const parsed = JSON.parse(raw) as Partial<StoredAdminCredential>;
    if (typeof parsed.salt === 'string' && typeof parsed.hash === 'string') {
      return {
        salt: parsed.salt,
        hash: parsed.hash,
        claimedAt: typeof parsed.claimedAt === 'string' ? parsed.claimedAt : '',
      };
    }
    return null;
  } catch {
    return null;
  }
}

function getAuthMode(): AuthStatusResponse['mode'] {
  if (getEnvPasscode() !== null) {
    return 'env_passcode';
  }
  if (readStoredCredential() !== null) {
    return 'claimed';
  }
  return 'unclaimed';
}

function hashPasscode(passcode: string, salt: string): Buffer {
  return crypto.scryptSync(passcode, salt, 64);
}

function verifyPasscode(passcode: string): boolean {
  const envPasscode = getEnvPasscode();
  if (envPasscode !== null) {
    const salt = 'botdesk-env-passcode-v1';
    const expected = hashPasscode(envPasscode, salt);
    const actual = hashPasscode(passcode, salt);
    return crypto.timingSafeEqual(expected, actual);
  }
  const stored = readStoredCredential();
  if (!stored) {
    return false;
  }
  const expected = Buffer.from(stored.hash, 'hex');
  const actual = hashPasscode(passcode, stored.salt);
  if (expected.length !== actual.length) {
    return false;
  }
  return crypto.timingSafeEqual(expected, actual);
}

function signSessionToken(): string {
  const payload = {
    jti: crypto.randomUUID(),
    iat: Date.now(),
    exp: Date.now() + SESSION_TTL_MS,
  };
  const payloadB64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto
    .createHmac('sha256', SESSION_SECRET)
    .update(payloadB64)
    .digest('base64url');
  return `${payloadB64}.${sig}`;
}

function verifySessionToken(token: string): {jti: string; exp: number} | null {
  const parts = token.split('.');
  if (parts.length !== 2) {
    return null;
  }
  const [payloadB64, sig] = parts;
  if (!payloadB64 || !sig) {
    return null;
  }
  const expectedSig = crypto
    .createHmac('sha256', SESSION_SECRET)
    .update(payloadB64)
    .digest('base64url');
  const sigBuf = Buffer.from(sig, 'utf8');
  const expectedBuf = Buffer.from(expectedSig, 'utf8');
  if (sigBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(sigBuf, expectedBuf)) {
    return null;
  }
  try {
    const parsed = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8')) as {
      jti?: string;
      exp?: number;
    };
    if (!parsed.jti || typeof parsed.exp !== 'number' || parsed.exp <= Date.now()) {
      return null;
    }
    const revokedExp = revokedTokens.get(parsed.jti);
    if (revokedExp && revokedExp > Date.now()) {
      return null;
    }
    return {jti: parsed.jti, exp: parsed.exp};
  } catch {
    return null;
  }
}

function extractBearerToken(req: Request): string | null {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) {
    return null;
  }
  return header.slice(7).trim();
}

function requireAuth(req: Request, res: Response, next: NextFunction): void {
  const token = extractBearerToken(req);
  if (!token || !verifySessionToken(token)) {
    res.status(401).json({error: 'Authentification requise pour accéder à la console.'});
    return;
  }
  next();
}

function isValidSnowflake(value: string): boolean {
  return /^\d{17,20}$/.test(value);
}

function serializeGuildConfig(guildId: string): GuildConfigSummary {
  const cfg = botStorage.getGuild(guildId);
  return {
    guildId,
    prefix: cfg.prefix,
    language: cfg.language,
    themeColor: cfg.themeColor,
    cardTheme: cfg.cardTheme,
    publicEnabled: cfg.publicEnabled,
    helpAliasEnabled: cfg.helpAliasEnabled,
    antiraidEnabled: cfg.antiraidEnabled,
    antinukeEnabled: cfg.antinukeEnabled,
    antimoveEnabled: cfg.antimoveEnabled,
    autoReconstructEnabled: cfg.autoReconstructEnabled,
    antilink: cfg.antilink,
    antispam: cfg.antispam,
    antimassmention: cfg.antimassmention,
    lockdownActive: cfg.lockdownActive,
    useTimeoutForMute: cfg.useTimeoutForMute,
    welcomeEnabled: cfg.welcomeEnabled,
    boostEnabled: cfg.boostEnabled,
    voiceGainPerMin: cfg.ecoSettings.voiceGainPerMin,
  };
}

// ============================================================================
// Express App & API Routes
// ============================================================================

async function bootstrap(): Promise<void> {
  registerGracefulShutdown();
  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json({limit: '256kb'}));

  app.get('/api/health', (_req: Request, res: Response) => {
    res.json({ok: true, botState: botRuntime.getConnectionState()});
  });

  app.get('/api/auth/status', (req: Request, res: Response) => {
    const token = extractBearerToken(req);
    const authenticated = Boolean(token && verifySessionToken(token));
    const payload: AuthStatusResponse = {
      mode: getAuthMode(),
      authenticated,
    };
    res.json(payload);
  });

  app.post('/api/auth/claim', (req: Request, res: Response) => {
    const clientIp = req.ip || 'unknown';
    if (!checkAuthRateLimit(clientIp)) {
      res.status(429).json({error: 'Trop de tentatives. Réessayez dans quelques minutes.'});
      return;
    }
    if (getAuthMode() !== 'unclaimed') {
      res.status(403).json({error: 'Un mot de passe administrateur est déjà configuré.'});
      return;
    }
    const passcode = typeof req.body?.passcode === 'string' ? req.body.passcode.trim() : '';
    if (passcode.length < 8 || passcode.length > 128) {
      res.status(400).json({error: 'Le mot de passe doit contenir entre 8 et 128 caractères.'});
      return;
    }

    const salt = crypto.randomBytes(16).toString('hex');
    const hash = hashPasscode(passcode, salt).toString('hex');
    const record: StoredAdminCredential = {
      salt,
      hash,
      claimedAt: new Date().toISOString(),
    };

    try {
      fs.mkdirSync(DATA_DIR, {recursive: true});
      fs.writeFileSync(AUTH_FILE, JSON.stringify(record, null, 2), {flag: 'wx', mode: 0o600});
    } catch (err: unknown) {
      const code = err && typeof err === 'object' && 'code' in err ? (err as {code?: string}).code : '';
      if (code === 'EEXIST') {
        res.status(403).json({error: 'Un mot de passe administrateur a déjà été défini.'});
        return;
      }
      res.status(500).json({error: 'Impossible d’enregistrer le mot de passe administrateur.'});
      return;
    }

    const token = signSessionToken();
    res.status(201).json({token});
  });

  app.post('/api/auth/login', (req: Request, res: Response) => {
    const clientIp = req.ip || 'unknown';
    if (!checkAuthRateLimit(clientIp)) {
      res.status(429).json({error: 'Trop de tentatives. Réessayez dans quelques minutes.'});
      return;
    }
    if (getAuthMode() === 'unclaimed') {
      res.status(400).json({error: 'Veuillez d’abord définir le mot de passe administrateur.'});
      return;
    }
    const passcode = typeof req.body?.passcode === 'string' ? req.body.passcode.trim() : '';
    if (!passcode || !verifyPasscode(passcode)) {
      res.status(401).json({error: 'Mot de passe incorrect.'});
      return;
    }
    const token = signSessionToken();
    res.json({token});
  });

  app.post('/api/auth/logout', (req: Request, res: Response) => {
    const token = extractBearerToken(req);
    if (token) {
      const verified = verifySessionToken(token);
      if (verified) {
        revokedTokens.set(verified.jti, verified.exp);
      }
    }
    res.json({ok: true});
  });

  // Protected Bot API routes
  app.get('/api/bot/overview', requireAuth, (_req: Request, res: Response) => {
    res.json(botRuntime.getOverviewPayload());
  });

  app.post('/api/bot/reconnect', requireAuth, async (_req: Request, res: Response) => {
    await botRuntime.connect(true);
    res.json(botRuntime.getOverviewPayload());
  });

  app.post('/api/bot/auto-ping', requireAuth, (req: Request, res: Response) => {
    const enabled = Boolean(req.body?.enabled);
    botRuntime.setAutoPingEnabled(enabled);
    res.json({autoPingEnabled: botRuntime.getAutoPingEnabled()});
  });

  app.post('/api/bot/presence', requireAuth, (req: Request, res: Response) => {
    const allowedStatuses: PresenceStatus[] = ['online', 'idle', 'dnd', 'invisible'];
    const allowedActivities: PresenceActivityKind[] = [
      'None',
      'Playing',
      'Watching',
      'Listening',
      'Competing',
      'Custom',
    ];

    const status = req.body?.status as PresenceStatus;
    const activityKind = req.body?.activityKind as PresenceActivityKind;
    const activityName =
      typeof req.body?.activityName === 'string' ? req.body.activityName.trim().slice(0, 128) : '';

    if (!allowedStatuses.includes(status)) {
      res.status(400).json({error: 'Statut de présence invalide.'});
      return;
    }
    if (!allowedActivities.includes(activityKind)) {
      res.status(400).json({error: 'Type d’activité invalide.'});
      return;
    }

    const next = {status, activityKind, activityName};
    botRuntime.setPresence(next);
    res.json(botRuntime.getPresence());
  });

  app.get('/api/bot/catalog', requireAuth, (_req: Request, res: Response) => {
    const categories = (Object.keys(CATEGORY_META) as CommandCategoryId[]).map((id) => ({
      id,
      label: CATEGORY_META[id].label,
      emoji: CATEGORY_META[id].emoji,
      description: CATEGORY_META[id].description,
      prefix: getCategoryPrefix(id),
      count: getCommandsByCategory(id).length,
    }));

    const commands = UNIFIED_COMMANDS.map((c) => ({
      name: c.name,
      usage: formatCommandUsage(c),
      description: c.description,
      category: c.category,
      prefix: getCategoryPrefix(c.category),
      aliases: c.aliases || [],
      minPerm: c.minPerm ?? 0,
    }));

    const payload: BotCatalogResponse = {categories, commands};
    res.json(payload);
  });

  app.get('/api/bot/guilds', requireAuth, (_req: Request, res: Response) => {
    const client = botRuntime.getClient();
    if (!client || !client.isReady()) {
      res.json({guilds: []});
      return;
    }
    const guilds = Array.from(client.guilds.cache.values())
      .map((g) => botRuntime.serializeGuild(g))
      .sort((a, b) => b.memberCount - a.memberCount);
    res.json({guilds});
  });

  app.get('/api/bot/guilds/:guildId/config', requireAuth, (req: Request, res: Response) => {
    const guildId = String(req.params.guildId || '');
    if (!isValidSnowflake(guildId)) {
      res.status(400).json({error: 'Identifiant de serveur invalide.'});
      return;
    }
    res.json(serializeGuildConfig(guildId));
  });

  app.post('/api/bot/guilds/:guildId/config', requireAuth, (req: Request, res: Response) => {
    const guildId = String(req.params.guildId || '');
    if (!isValidSnowflake(guildId)) {
      res.status(400).json({error: 'Identifiant de serveur invalide.'});
      return;
    }

    const cfg = botStorage.getGuild(guildId);
    const body = req.body as Record<string, unknown>;

    if (typeof body.prefix === 'string') {
      const p = body.prefix.trim().slice(0, 3);
      if (p.length >= 1) cfg.prefix = p;
    }
    if (body.language === 'fr' || body.language === 'en') {
      cfg.language = body.language;
    }
    if (typeof body.themeColor === 'string' && /^#[0-9a-fA-F]{6}$/.test(body.themeColor.trim())) {
      cfg.themeColor = body.themeColor.trim().toUpperCase();
    }
    const allowedThemes: WinnerCardTheme[] = [
      'sakura',
      'obsidian',
      'royal_gold',
      'emerald',
      'crimson',
      'ocean',
    ];
    if (typeof body.cardTheme === 'string' && allowedThemes.includes(body.cardTheme as WinnerCardTheme)) {
      cfg.cardTheme = body.cardTheme as WinnerCardTheme;
    }

    if (typeof body.publicEnabled === 'boolean') cfg.publicEnabled = body.publicEnabled;
    if (typeof body.helpAliasEnabled === 'boolean') cfg.helpAliasEnabled = body.helpAliasEnabled;
    if (typeof body.antiraidEnabled === 'boolean') cfg.antiraidEnabled = body.antiraidEnabled;
    if (typeof body.antinukeEnabled === 'boolean') cfg.antinukeEnabled = body.antinukeEnabled;
    if (typeof body.antimoveEnabled === 'boolean') cfg.antimoveEnabled = body.antimoveEnabled;
    if (typeof body.autoReconstructEnabled === 'boolean') {
      cfg.autoReconstructEnabled = body.autoReconstructEnabled;
    }
    if (typeof body.antilink === 'boolean') cfg.antilink = body.antilink;
    if (typeof body.antispam === 'boolean') cfg.antispam = body.antispam;
    if (typeof body.antimassmention === 'boolean') cfg.antimassmention = body.antimassmention;
    if (typeof body.lockdownActive === 'boolean') cfg.lockdownActive = body.lockdownActive;
    if (typeof body.useTimeoutForMute === 'boolean') cfg.useTimeoutForMute = body.useTimeoutForMute;
    if (typeof body.welcomeEnabled === 'boolean') cfg.welcomeEnabled = body.welcomeEnabled;
    if (typeof body.boostEnabled === 'boolean') cfg.boostEnabled = body.boostEnabled;
    if (
      typeof body.voiceGainPerMin === 'number' &&
      Number.isFinite(body.voiceGainPerMin) &&
      body.voiceGainPerMin >= 0 &&
      body.voiceGainPerMin <= 500
    ) {
      cfg.ecoSettings.voiceGainPerMin = Math.round(body.voiceGainPerMin);
    }

    botStorage.saveSoon();
    botRuntime.pushLog(
      'info',
      'Configuration',
      `Paramètres -config mis à jour pour le serveur ${guildId}.`
    );
    res.json(serializeGuildConfig(guildId));
  });

  app.get('/api/bot/channels/:channelId/messages', requireAuth, async (req: Request, res: Response) => {
    const channelId = String(req.params.channelId || '');
    if (!isValidSnowflake(channelId)) {
      res.status(400).json({error: 'Identifiant de salon invalide.'});
      return;
    }
    const client = botRuntime.getClient();
    if (!client || !client.isReady()) {
      res.status(503).json({error: 'Le bot n’est pas encore connecté.'});
      return;
    }

    try {
      const channel = await client.channels.fetch(channelId);
      if (!channel || !channel.isTextBased() || channel.isDMBased()) {
        res.status(404).json({error: 'Salon textuel introuvable.'});
        return;
      }
      const fetched = await channel.messages.fetch({limit: 35});
      const botId = client.user.id;
      const items: ChannelMessageItem[] = Array.from(fetched.values())
        .sort((a, b) => a.createdTimestamp - b.createdTimestamp)
        .map((m) => ({
          id: m.id,
          channelId: m.channelId,
          content: m.content,
          createdAt: m.createdAt.toISOString(),
          editedAt: m.editedAt ? m.editedAt.toISOString() : null,
          author: {
            id: m.author.id,
            username: m.author.username,
            displayName: m.member?.displayName || m.author.globalName || m.author.username,
            avatarUrl: m.author.displayAvatarURL({size: 64}),
            bot: m.author.bot,
          },
          embedsCount: m.embeds.length,
          attachmentsCount: m.attachments.size,
          isOwnMessage: m.author.id === botId,
        }));

      res.json({messages: items});
    } catch (err) {
      res.status(500).json({error: botRuntime.sanitizeDiscordError(err)});
    }
  });

  app.post('/api/bot/channels/:channelId/messages', requireAuth, async (req: Request, res: Response) => {
    const channelId = String(req.params.channelId || '');
    if (!isValidSnowflake(channelId)) {
      res.status(400).json({error: 'Identifiant de salon invalide.'});
      return;
    }
    const client = botRuntime.getClient();
    if (!client || !client.isReady()) {
      res.status(503).json({error: 'Le bot n’est pas encore connecté.'});
      return;
    }

    const content = typeof req.body?.content === 'string' ? req.body.content.trim() : '';
    const embedTitle =
      typeof req.body?.embedTitle === 'string' ? req.body.embedTitle.trim().slice(0, 256) : '';
    const embedDescription =
      typeof req.body?.embedDescription === 'string'
        ? req.body.embedDescription.trim().slice(0, 2000)
        : '';
    const embedColorRaw =
      typeof req.body?.embedColor === 'string' ? req.body.embedColor.trim() : '#4F46E5';

    if (!content && !embedTitle && !embedDescription) {
      res.status(400).json({error: 'Le message ou l’embed ne peut pas être vide.'});
      return;
    }
    if (content.length > 2000) {
      res.status(400).json({error: 'Le message ne doit pas dépasser 2000 caractères.'});
      return;
    }

    try {
      const channel = await client.channels.fetch(channelId);
      if (!channel || !channel.isTextBased() || channel.isDMBased() || !('send' in channel)) {
        res.status(404).json({error: 'Salon textuel introuvable ou non accessible.'});
        return;
      }

      const embeds: EmbedBuilder[] = [];
      if (embedTitle || embedDescription) {
        const embed = new EmbedBuilder();
        if (embedTitle) embed.setTitle(embedTitle);
        if (embedDescription) embed.setDescription(embedDescription);
        if (/^#[0-9a-fA-F]{6}$/.test(embedColorRaw)) {
          embed.setColor(Number.parseInt(embedColorRaw.slice(1), 16));
        }
        embed.setTimestamp();
        embeds.push(embed);
      }

      const sent = await channel.send({
        content: content || undefined,
        embeds: embeds.length > 0 ? embeds : undefined,
      });

      botRuntime.pushLog(
        'info',
        'Envoi',
        `Message envoyé dans #${'name' in channel ? channel.name : channelId}.`
      );
      res.status(201).json({id: sent.id});
    } catch (err) {
      res.status(500).json({error: botRuntime.sanitizeDiscordError(err)});
    }
  });

  app.delete(
    '/api/bot/channels/:channelId/messages/:messageId',
    requireAuth,
    async (req: Request, res: Response) => {
      const channelId = String(req.params.channelId || '');
      const messageId = String(req.params.messageId || '');
      if (!isValidSnowflake(channelId) || !isValidSnowflake(messageId)) {
        res.status(400).json({error: 'Identifiant invalide.'});
        return;
      }
      const client = botRuntime.getClient();
      if (!client || !client.isReady()) {
        res.status(503).json({error: 'Le bot n’est pas encore connecté.'});
        return;
      }

      try {
        const channel = await client.channels.fetch(channelId);
        if (!channel || !channel.isTextBased() || channel.isDMBased()) {
          res.status(404).json({error: 'Salon introuvable.'});
          return;
        }
        const msg = await channel.messages.fetch(messageId);
        await msg.delete();
        botRuntime.pushLog('info', 'Suppression', `Message ${messageId} supprimé.`);
        res.json({ok: true});
      } catch (err) {
        res.status(500).json({error: botRuntime.sanitizeDiscordError(err)});
      }
    }
  );

  app.get('/api/bot/commands', requireAuth, async (_req: Request, res: Response) => {
    const client = botRuntime.getClient();
    if (!client || !client.isReady() || !client.application) {
      res.json({commands: []});
      return;
    }

    try {
      const commands: ApplicationCommandItem[] = [];
      const globalCommands = await client.application.commands.fetch();
      for (const cmd of globalCommands.values()) {
        commands.push({
          id: cmd.id,
          name: cmd.name,
          description: cmd.description || 'Aucune description',
          scope: 'global',
          guildName: null,
          optionsCount: cmd.options.length,
        });
      }

      for (const guild of client.guilds.cache.values()) {
        try {
          const guildCmds = await guild.commands.fetch();
          for (const cmd of guildCmds.values()) {
            commands.push({
              id: cmd.id,
              name: cmd.name,
              description: cmd.description || 'Aucune description',
              scope: 'guild',
              guildName: guild.name,
              optionsCount: cmd.options.length,
            });
          }
        } catch {
          // ignore restricted guilds
        }
      }

      res.json({commands});
    } catch (err) {
      res.status(500).json({error: botRuntime.sanitizeDiscordError(err)});
    }
  });

  app.get('/api/bot/logs', requireAuth, (_req: Request, res: Response) => {
    res.json({logs: botRuntime.getLogs()});
  });

  // Catch-all for unknown /api routes
  app.use('/api', (_req: Request, res: Response) => {
    res.status(404).json({error: 'Route API introuvable.'});
  });

  // Vite dev middleware or static dist serving
  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: {middlewareMode: true},
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req: Request, res: Response) => {
      res.sendFile(path.resolve(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`BotDesk server listening on http://0.0.0.0:${PORT}`);
    void botRuntime.connect(true);
  });
}

process.on('unhandledRejection', (reason) => {
  botRuntime.pushLog('error', 'Système', botRuntime.sanitizeDiscordError(reason));
});

void bootstrap();
