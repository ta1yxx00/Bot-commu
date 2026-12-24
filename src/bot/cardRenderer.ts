import {Resvg} from '@resvg/resvg-js';
import type {WinnerCardTheme} from './types.ts';

export interface ThemeVisual {
  id: WinnerCardTheme;
  label: string;
  bgStart: string;
  bgEnd: string;
  accent: string;
  accentSoft: string;
  textPrimary: string;
  textMuted: string;
}

export const CARD_THEMES: Record<WinnerCardTheme, ThemeVisual> = {
  sakura: {
    id: 'sakura',
    label: 'Sakura Rose',
    bgStart: '#1D1220',
    bgEnd: '#35192E',
    accent: '#F472B6',
    accentSoft: 'rgba(244, 114, 182, 0.20)',
    textPrimary: '#FFF5FA',
    textMuted: '#F5B8D9',
  },
  obsidian: {
    id: 'obsidian',
    label: 'Obsidienne Nocturne',
    bgStart: '#0B0F19',
    bgEnd: '#1E293B',
    accent: '#818CF8',
    accentSoft: 'rgba(129, 140, 248, 0.22)',
    textPrimary: '#F8FAFC',
    textMuted: '#CBD5E1',
  },
  royal_gold: {
    id: 'royal_gold',
    label: 'Or Royal',
    bgStart: '#1A140B',
    bgEnd: '#342712',
    accent: '#FBBF24',
    accentSoft: 'rgba(251, 191, 36, 0.22)',
    textPrimary: '#FFFBEB',
    textMuted: '#FDE68A',
  },
  emerald: {
    id: 'emerald',
    label: 'Émeraude',
    bgStart: '#0A1C16',
    bgEnd: '#133529',
    accent: '#34D399',
    accentSoft: 'rgba(52, 211, 153, 0.22)',
    textPrimary: '#ECFDF5',
    textMuted: '#A7F3D0',
  },
  crimson: {
    id: 'crimson',
    label: 'Rubis Carmin',
    bgStart: '#1E0D11',
    bgEnd: '#3B141E',
    accent: '#FB7185',
    accentSoft: 'rgba(251, 113, 133, 0.22)',
    textPrimary: '#FFF1F2',
    textMuted: '#FECDD3',
  },
  ocean: {
    id: 'ocean',
    label: 'Océan Profond',
    bgStart: '#091926',
    bgEnd: '#12324A',
    accent: '#38BDF8',
    accentSoft: 'rgba(56, 189, 248, 0.22)',
    textPrimary: '#F0F9FF',
    textMuted: '#BAE6FD',
  },
};

function escapeXml(input: string): string {
  return input
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

async function fetchSafeDiscordAvatarDataUri(avatarUrl: string | null): Promise<string | null> {
  if (!avatarUrl) return null;
  try {
    const parsed = new URL(avatarUrl);
    if (
      parsed.protocol !== 'https:' ||
      (parsed.hostname !== 'cdn.discordapp.com' &&
        parsed.hostname !== 'media.discordapp.net')
    ) {
      return null;
    }
    const pngUrl = avatarUrl.replace(/\.(webp|gif)(\?.*)?$/i, '.png$2');
    const res = await fetch(pngUrl, {signal: AbortSignal.timeout(3000)});
    if (!res.ok) return null;
    const contentType = res.headers.get('content-type') || 'image/png';
    if (!contentType.startsWith('image/')) return null;
    const buf = Buffer.from(await res.arrayBuffer());
    return `data:${contentType};base64,${buf.toString('base64')}`;
  } catch {
    return null;
  }
}

export async function renderWinnerCard(opts: {
  theme: WinnerCardTheme;
  displayName: string;
  username: string;
  prize: string;
  serverName: string;
  avatarUrl: string | null;
  emojiLabel?: string;
}): Promise<Buffer> {
  const t = CARD_THEMES[opts.theme] || CARD_THEMES.sakura;
  const avatarDataUri = await fetchSafeDiscordAvatarDataUri(opts.avatarUrl);
  const initials = escapeXml(opts.displayName.slice(0, 2).toUpperCase() || 'W');
  const displayName = escapeXml(opts.displayName.slice(0, 24));
  const atHandle = escapeXml(`@${opts.username.slice(0, 28)}`);
  const prize = escapeXml(opts.prize.slice(0, 40));
  const serverName = escapeXml(opts.serverName.slice(0, 32));
  const badgeText = escapeXml(opts.emojiLabel || 'GAGNANT GIVEAWAY');

  const svg = `
  <svg width="920" height="360" viewBox="0 0 920 360" xmlns="http://www.w3.org/2000/svg">
    <defs>
      <linearGradient id="bgGrad" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0%" stop-color="${t.bgStart}" />
        <stop offset="100%" stop-color="${t.bgEnd}" />
      </linearGradient>
      <clipPath id="avatarClip">
        <circle cx="155" cy="180" r="82" />
      </clipPath>
    </defs>

    <rect width="920" height="360" rx="28" fill="url(#bgGrad)" />
    <circle cx="840" cy="40" r="140" fill="${t.accentSoft}" />
    <circle cx="90" cy="340" r="110" fill="${t.accentSoft}" />
    <rect x="20" y="20" width="880" height="320" rx="22" fill="none" stroke="${t.accent}" stroke-opacity="0.35" stroke-width="2" />

    <!-- Avatar Circle -->
    <circle cx="155" cy="180" r="88" fill="none" stroke="${t.accent}" stroke-width="4" />
    ${
      avatarDataUri
        ? `<image href="${avatarDataUri}" x="73" y="98" width="164" height="164" clip-path="url(#avatarClip)" preserveAspectRatio="xMidYMid slice" />`
        : `<circle cx="155" cy="180" r="82" fill="${t.accentSoft}" />
           <text x="155" y="198" text-anchor="middle" font-family="sans-serif" font-size="52" font-weight="700" fill="${t.textPrimary}">${initials}</text>`
    }

    <!-- Text Content -->
    <rect x="280" y="54" width="270" height="36" rx="18" fill="${t.accentSoft}" stroke="${t.accent}" stroke-opacity="0.5" />
    <text x="415" y="78" text-anchor="middle" font-family="sans-serif" font-size="15" font-weight="700" letter-spacing="1.5" fill="${t.accent}">${badgeText}</text>

    <text x="280" y="148" font-family="sans-serif" font-size="44" font-weight="700" fill="${t.textPrimary}">${displayName}</text>
    <text x="280" y="186" font-family="monospace" font-size="24" font-weight="500" fill="${t.textMuted}">${atHandle}</text>

    <rect x="280" y="218" width="580" height="72" rx="16" fill="rgba(0,0,0,0.28)" stroke="${t.accent}" stroke-opacity="0.28" />
    <text x="304" y="246" font-family="sans-serif" font-size="14" font-weight="600" fill="${t.textMuted}">LOT REMPORTÉ</text>
    <text x="304" y="274" font-family="sans-serif" font-size="24" font-weight="700" fill="${t.textPrimary}">${prize}</text>

    <text x="860" y="320" text-anchor="end" font-family="sans-serif" font-size="15" font-weight="600" fill="${t.textMuted}">${serverName}</text>
  </svg>`;

  const resvg = new Resvg(svg, {fitTo: {mode: 'width', value: 920}});
  return resvg.render().asPng();
}

export async function renderRankCard(opts: {
  theme: WinnerCardTheme;
  displayName: string;
  username: string;
  level: number;
  xp: number;
  nextXp: number;
  rank: number;
  messagesCount: number;
  voiceMinutes: number;
  serverName: string;
  avatarUrl: string | null;
}): Promise<Buffer> {
  const t = CARD_THEMES[opts.theme] || CARD_THEMES.sakura;
  const avatarDataUri = await fetchSafeDiscordAvatarDataUri(opts.avatarUrl);
  const progress = Math.min(1, Math.max(0.04, opts.xp / Math.max(1, opts.nextXp)));
  const barWidth = Math.round(540 * progress);
  const initials = escapeXml(opts.displayName.slice(0, 2).toUpperCase() || 'M');
  const displayName = escapeXml(opts.displayName.slice(0, 22));
  const atHandle = escapeXml(`@${opts.username.slice(0, 24)}`);

  const svg = `
  <svg width="900" height="320" viewBox="0 0 900 320" xmlns="http://www.w3.org/2000/svg">
    <defs>
      <linearGradient id="bgRank" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0%" stop-color="${t.bgStart}" />
        <stop offset="100%" stop-color="${t.bgEnd}" />
      </linearGradient>
      <clipPath id="rankClip">
        <circle cx="140" cy="160" r="76" />
      </clipPath>
    </defs>

    <rect width="900" height="320" rx="26" fill="url(#bgRank)" />
    <rect x="18" y="18" width="864" height="284" rx="20" fill="none" stroke="${t.accent}" stroke-opacity="0.3" stroke-width="2" />

    <circle cx="140" cy="160" r="82" fill="none" stroke="${t.accent}" stroke-width="4" />
    ${
      avatarDataUri
        ? `<image href="${avatarDataUri}" x="64" y="84" width="152" height="152" clip-path="url(#rankClip)" preserveAspectRatio="xMidYMid slice" />`
        : `<circle cx="140" cy="160" r="76" fill="${t.accentSoft}" />
           <text x="140" y="178" text-anchor="middle" font-family="sans-serif" font-size="48" font-weight="700" fill="${t.textPrimary}">${initials}</text>`
    }

    <text x="260" y="92" font-family="sans-serif" font-size="36" font-weight="700" fill="${t.textPrimary}">${displayName}</text>
    <text x="260" y="124" font-family="monospace" font-size="20" fill="${t.textMuted}">${atHandle}</text>

    <text x="840" y="90" text-anchor="end" font-family="sans-serif" font-size="22" font-weight="700" fill="${t.accent}">RANG #${opts.rank}</text>
    <text x="840" y="122" text-anchor="end" font-family="sans-serif" font-size="20" font-weight="700" fill="${t.textPrimary}">NIVEAU ${opts.level}</text>

    <text x="260" y="176" font-family="sans-serif" font-size="17" font-weight="600" fill="${t.textMuted}">Messages : ${opts.messagesCount}   ·   Vocal : ${opts.voiceMinutes} min</text>

    <rect x="260" y="206" width="540" height="26" rx="13" fill="rgba(0,0,0,0.35)" />
    <rect x="260" y="206" width="${barWidth}" height="26" rx="13" fill="${t.accent}" />
    <text x="530" y="224" text-anchor="middle" font-family="monospace" font-size="14" font-weight="700" fill="${t.textPrimary}">${opts.xp} / ${opts.nextXp} XP</text>

    <text x="840" y="278" text-anchor="end" font-family="sans-serif" font-size="14" fill="${t.textMuted}">${escapeXml(opts.serverName.slice(0, 34))}</text>
  </svg>`;

  const resvg = new Resvg(svg, {fitTo: {mode: 'width', value: 900}});
  return resvg.render().asPng();
}

export async function renderBalanceCard(opts: {
  theme: WinnerCardTheme;
  displayName: string;
  username: string;
  pocket: number;
  bank: number;
  bankLimit: number;
  livret: number;
  job: string | null;
  rep: number;
  avatarUrl: string | null;
}): Promise<Buffer> {
  const t = CARD_THEMES[opts.theme] || CARD_THEMES.sakura;
  const avatarDataUri = await fetchSafeDiscordAvatarDataUri(opts.avatarUrl);
  const initials = escapeXml(opts.displayName.slice(0, 2).toUpperCase() || 'C');
  const total = opts.pocket + opts.bank + opts.livret;

  const svg = `
  <svg width="900" height="320" viewBox="0 0 900 320" xmlns="http://www.w3.org/2000/svg">
    <defs>
      <linearGradient id="bgBal" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0%" stop-color="${t.bgStart}" />
        <stop offset="100%" stop-color="${t.bgEnd}" />
      </linearGradient>
      <clipPath id="balClip">
        <circle cx="130" cy="140" r="68" />
      </clipPath>
    </defs>

    <rect width="900" height="320" rx="26" fill="url(#bgBal)" />
    <rect x="18" y="18" width="864" height="284" rx="20" fill="none" stroke="${t.accent}" stroke-opacity="0.3" stroke-width="2" />

    <circle cx="130" cy="140" r="74" fill="none" stroke="${t.accent}" stroke-width="4" />
    ${
      avatarDataUri
        ? `<image href="${avatarDataUri}" x="62" y="72" width="136" height="136" clip-path="url(#balClip)" preserveAspectRatio="xMidYMid slice" />`
        : `<circle cx="130" cy="140" r="68" fill="${t.accentSoft}" />
           <text x="130" y="156" text-anchor="middle" font-family="sans-serif" font-size="44" font-weight="700" fill="${t.textPrimary}">${initials}</text>`
    }

    <text x="130" y="246" text-anchor="middle" font-family="sans-serif" font-size="16" font-weight="700" fill="${t.accent}">RÉPUTATION : ${opts.rep}</text>
    <text x="130" y="272" text-anchor="middle" font-family="sans-serif" font-size="15" fill="${t.textMuted}">${escapeXml(opts.job || 'Aucun métier')}</text>

    <text x="246" y="76" font-family="sans-serif" font-size="32" font-weight="700" fill="${t.textPrimary}">${escapeXml(opts.displayName.slice(0, 24))}</text>
    <text x="246" y="106" font-family="monospace" font-size="18" fill="${t.textMuted}">${escapeXml('@' + opts.username.slice(0, 24))}</text>

    <rect x="246" y="132" width="190" height="96" rx="14" fill="rgba(0,0,0,0.3)" stroke="${t.accent}" stroke-opacity="0.25" />
    <text x="264" y="160" font-family="sans-serif" font-size="13" font-weight="600" fill="${t.textMuted}">POCHE</text>
    <text x="264" y="198" font-family="monospace" font-size="24" font-weight="700" fill="${t.textPrimary}">${opts.pocket.toLocaleString('fr-FR')}</text>

    <rect x="454" y="132" width="200" height="96" rx="14" fill="rgba(0,0,0,0.3)" stroke="${t.accent}" stroke-opacity="0.25" />
    <text x="472" y="160" font-family="sans-serif" font-size="13" font-weight="600" fill="${t.textMuted}">BANQUE</text>
    <text x="472" y="198" font-family="monospace" font-size="24" font-weight="700" fill="${t.textPrimary}">${opts.bank.toLocaleString('fr-FR')}</text>
    <text x="472" y="218" font-family="monospace" font-size="12" fill="${t.textMuted}">Max ${opts.bankLimit.toLocaleString('fr-FR')}</text>

    <rect x="672" y="132" width="180" height="96" rx="14" fill="rgba(0,0,0,0.3)" stroke="${t.accent}" stroke-opacity="0.25" />
    <text x="690" y="160" font-family="sans-serif" font-size="13" font-weight="600" fill="${t.textMuted}">LIVRET</text>
    <text x="690" y="198" font-family="monospace" font-size="24" font-weight="700" fill="${t.textPrimary}">${opts.livret.toLocaleString('fr-FR')}</text>

    <text x="246" y="272" font-family="sans-serif" font-size="18" font-weight="700" fill="${t.accent}">TOTAL PATRIMOINE : ${total.toLocaleString('fr-FR')} coins</text>
  </svg>`;

  const resvg = new Resvg(svg, {fitTo: {mode: 'width', value: 900}});
  return resvg.render().asPng();
}
