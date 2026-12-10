import crypto from 'node:crypto';
import { FieldValue, Timestamp, type Firestore } from 'firebase-admin/firestore';
import { getAdminServices } from './firebaseAdmin.ts';
import { isAdminOnlyProfile } from '../src/lib/memberEligibility.ts';
import { resolveProfileAvatarUrl } from '../src/lib/profileMedia.ts';

const DEFAULT_SYNC_INTERVAL_HOURS = 6;
const LOCK_LEASE_MS = 10 * 60 * 1000; // 10 min lease against crashed workers
const RATE_LIMIT_DELAY_MS = 150;
const RETRY_BASE_DELAY_MS = 400;
const MAX_API_RETRIES = 2;
const JOB_DOC_PATH = 'systemJobs/brawlStarsSync';

export type BrawlDiagnosticCategory =
  | 'operational'
  | 'missing_config'
  | 'awaiting_verification'
  | 'auth_rejected'
  | 'tag_not_found'
  | 'temporary_unavailable';

export type BrawlAuthFailureKind = 'invalid_ip' | 'invalid_authorization' | 'unknown' | null;

export interface BrawlSyncResult {
  ok: boolean;
  skipped?: boolean;
  reason?: string;
  brawlApiConfigured: boolean;
  diagnosticCategory?: BrawlDiagnosticCategory;
  authFailureKind?: BrawlAuthFailureKind;
  nextAction?: string;
  httpStatus?: number | null;
  error?: string | null;
  syncedCount: number;
  errorCount: number;
  newBattlesCount?: number;
  duplicateBattlesCount?: number;
  egressIpWarning?: string | null;
}

export interface BrawlTestResult {
  ok: boolean;
  brawlApiConfigured: boolean;
  diagnosticCategory: BrawlDiagnosticCategory;
  authFailureKind: BrawlAuthFailureKind;
  nextAction: string;
  httpStatus: number | null;
  error: string | null;
  playerName?: string;
  trophies?: number;
  egressProxyConfigured: boolean;
}

export interface BrawlPlayerLookupResult {
  ok: boolean;
  httpStatus: number | null;
  error: string | null;
  player?: {
    tag: string;
    name: string;
    trophies: number;
    highestTrophies: number;
    victories3v3: number;
    soloVictories: number;
    duoVictories: number;
    expLevel: number | null;
    clubTag: string | null;
    clubName: string | null;
    brawlersCount: number;
    topBrawlers: Array<{ name: string; trophies: number; highestTrophies: number; power: number }>;
  };
}

export interface BrawlBattlePlayer {
  tag: string;
  name: string;
  brawlerId: number | null;
  brawlerName: string;
  power: number | null;
  trophies: number | null;
}

export interface ParsedBrawlBattle {
  battleId: string;
  battleTime: string;
  battleTimeMs: number;
  mode: string;
  map: string;
  battleType: string;
  duration: number | null;
  starPlayerTag: string | null;
  teams: BrawlBattlePlayer[][];
  participantTags: string[];
  perspectives: Record<string, 'victory' | 'defeat' | 'draw' | 'unknown'>;
  sourceTag: string;
  sourceResult: 'victory' | 'defeat' | 'draw' | 'unknown';
}

export interface BrawlerStatSummary {
  brawlerName: string;
  battles: number;
  wins: number;
  losses: number;
  draws: number;
  winRate: number;
}

export interface MapStatSummary {
  map: string;
  mode: string;
  battles: number;
  wins: number;
  losses: number;
  winRate: number;
}

export interface ModeStatSummary {
  mode: string;
  battles: number;
  wins: number;
  losses: number;
  winRate: number;
}

export interface ComputedPlayerAnalytics {
  uid: string;
  displayName?: string;
  brawlTag: string;
  totalBattles: number;
  wins: number;
  losses: number;
  draws: number;
  winRate: number;
  brawlerStats: BrawlerStatSummary[];
  mapStats: MapStatSummary[];
  modeStats: ModeStatSummary[];
  lastBattleTime: string | null;
}

export interface ComputedTeamAnalytics {
  teamId: string;
  teamName: string;
  memberTags: string[];
  totalBattles: number;
  squadBattles: number;
  wins: number;
  losses: number;
  draws: number;
  winRate: number;
  brawlerStats: BrawlerStatSummary[];
  mapStats: MapStatSummary[];
  modeStats: ModeStatSummary[];
}

export interface BrawlStatusSnapshot {
  brawlTokenConfigured: boolean;
  brawlApiConfigured: boolean;
  isOperational: boolean;
  diagnosticCategory: BrawlDiagnosticCategory;
  authFailureKind: BrawlAuthFailureKind;
  nextAction: string;
  egressProxyConfigured: boolean;
  apiBaseUrl: string;
  intervalHours: number;
  running: boolean;
  lastRunAt: string | null;
  lastSuccessAt: string | null;
  lastStatus: string;
  lastHttpStatus: number | null;
  lastError: string | null;
  lastSuccessCount: number;
  lastErrorCount: number;
  lastNewBattlesCount?: number;
}

export interface BrawlServiceDeps {
  db: Firestore;
  fetchImpl?: typeof fetch;
  token?: string;
  apiBaseUrl?: string;
  sleepImpl?: (ms: number) => Promise<void>;
  nowMs?: () => number;
}

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export function resolveApiBaseUrl(override?: string): string {
  const raw =
    override ||
    process.env.BRAWL_STARS_API_BASE_URL?.trim() ||
    'https://api.brawlstars.com/v1';
  return raw.replace(/\/+$/, '');
}

export function normalizeBrawlTag(raw: unknown): string {
  const clean = String(raw || '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9#]/g, '');
  if (!clean) return '';
  return clean.startsWith('#') ? clean : `#${clean}`;
}

export function normalizeBrawlToken(raw: unknown): string {
  let clean = String(raw || '').trim();
  if (!clean) return '';
  if (
    (clean.startsWith('"') && clean.endsWith('"')) ||
    (clean.startsWith("'") && clean.endsWith("'"))
  ) {
    clean = clean.slice(1, -1).trim();
  }
  if (/^bearer\s+/i.test(clean)) {
    clean = clean.replace(/^bearer\s+/i, '').trim();
  }
  // Strip accidental line breaks pasted into environment variables
  clean = clean.replace(/[\r\n]+/g, '').trim();
  return clean;
}

export interface SupercellFailureClassification {
  category: Exclude<BrawlDiagnosticCategory, 'operational' | 'missing_config' | 'awaiting_verification'>;
  authFailureKind: BrawlAuthFailureKind;
  message: string;
  nextAction: string;
}

export function classifySupercellFailureDetailed(
  status: number,
  bodyText: string,
  egressProxyConfigured = false
): SupercellFailureClassification {
  const lower = bodyText.toLowerCase();
  const compactDetail = bodyText.replace(/\s+/g, ' ').trim().slice(0, 140);

  if (status === 404) {
    return {
      category: 'tag_not_found',
      authFailureKind: null,
      message:
        'HTTP 404: A tag consultada não foi encontrada na API da Supercell. A integração só é marcada como operacional após uma resposta HTTP 200 com uma tag válida.',
      nextAction:
        'Teste novamente com uma Brawl Tag existente (ex.: de um jogador ativo) para confirmar uma resposta HTTP 200 real.',
    };
  }

  if (status === 403 && (lower.includes('invalidip') || lower.includes('invalid ip'))) {
    return {
      category: 'auth_rejected',
      authFailureKind: 'invalid_ip',
      message:
        'HTTP 403 (accessDenied.invalidIp): O IP de saída atual não está autorizado na chave da Supercell. Render Starter usa IPs dinâmicos; verifique o IP fixo do proxy em BRAWL_STARS_API_BASE_URL e a lista de IPs autorizados no Supercell Developer Portal.',
      nextAction: egressProxyConfigured
        ? 'Confirme no Supercell Developer Portal se o IP público do proxy configurado em BRAWL_STARS_API_BASE_URL está autorizado na chave.'
        : 'Configure um proxy/relay de IP fixo em BRAWL_STARS_API_BASE_URL no Render e cadastre o IP desse proxy no Supercell Developer Portal.',
    };
  }

  if (status === 401 || status === 403) {
    const mentionsInvalidAuth =
      lower.includes('invalid authorization') ||
      lower.includes('accessdenied') ||
      lower.includes('unauthorized');
    return {
      category: 'auth_rejected',
      authFailureKind: mentionsInvalidAuth ? 'invalid_authorization' : 'unknown',
      message: `HTTP ${status}: Autorização rejeitada pela API Brawl Stars (${compactDetail || 'Invalid authorization'}). Verifique se BRAWL_STARS_API_TOKEN é uma chave ativa do Brawl Stars sem prefixo extra e se o proxy encaminha o cabeçalho Authorization intacto.`,
      nextAction: egressProxyConfigured
        ? 'No Render, confirme BRAWL_STARS_API_TOKEN (chave válida do Brawl Stars, sem aspas ou "Bearer ") e valide se o proxy em BRAWL_STARS_API_BASE_URL encaminha o header Authorization sem sobrescrevê-lo.'
        : 'No Render, confirme se BRAWL_STARS_API_TOKEN corresponde a uma chave ativa do Brawl Stars no Supercell Developer Portal (sem aspas ou "Bearer ") e se o IP está autorizado.',
    };
  }

  if (status === 429) {
    return {
      category: 'temporary_unavailable',
      authFailureKind: null,
      message: 'HTTP 429: Limite de requisições da API Brawl Stars atingido temporariamente.',
      nextAction: 'Aguarde alguns minutos e execute um novo teste ou sincronização.',
    };
  }

  if (status >= 500) {
    return {
      category: 'temporary_unavailable',
      authFailureKind: null,
      message: `HTTP ${status}: API oficial da Brawl Stars (ou proxy de saída) temporariamente indisponível ou em manutenção.`,
      nextAction: 'Aguarde a normalização da Supercell/proxy e repita o teste com uma tag válida.',
    };
  }

  return {
    category: 'temporary_unavailable',
    authFailureKind: null,
    message: `HTTP ${status}: Falha inesperada na consulta à API Brawl Stars${compactDetail ? ` (${compactDetail})` : ''}.`,
    nextAction: 'Revise a URL configurada em BRAWL_STARS_API_BASE_URL no Render e repita o teste.',
  };
}

export function classifySupercellFailure(status: number, bodyText: string): string {
  return classifySupercellFailureDetailed(status, bodyText).message;
}

function formatTs(val: unknown): string | null {
  if (!val) return null;
  if (
    typeof val === 'object' &&
    val !== null &&
    'toDate' in val &&
    typeof (val as { toDate: () => Date }).toDate === 'function'
  ) {
    return (val as { toDate: () => Date }).toDate().toISOString();
  }
  if (val instanceof Date) return val.toISOString();
  if (typeof val === 'number') return new Date(val).toISOString();
  if (typeof val === 'string') return val;
  return null;
}

/**
 * Converte o timestamp oficial da Supercell (ex.: "20250412T183045.000Z") ou ISO padrão para epoch ms.
 */
export function parseBrawlBattleTimeMs(raw: unknown): number {
  const str = String(raw || '').trim();
  if (!str) return 0;

  const compact = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(?:\.(\d{3}))?Z$/i.exec(str);
  if (compact) {
    const [, y, m, d, hh, mm, ss, ms = '000'] = compact;
    const iso = `${y}-${m}-${d}T${hh}:${mm}:${ss}.${ms}Z`;
    const parsed = Date.parse(iso);
    return Number.isFinite(parsed) ? parsed : 0;
  }

  const parsed = Date.parse(str);
  return Number.isFinite(parsed) ? parsed : 0;
}

/**
 * Chave determinística de deduplicação de batalhas coletadas de múltiplos jogadores.
 */
export function computeBattleDedupId(
  battleTime: string,
  participantTags: string[],
  mode: string,
  map: string
): string {
  const sortedTags = Array.from(new Set(participantTags.map((t) => normalizeBrawlTag(t)).filter(Boolean))).sort();
  const canonical = `${battleTime.trim()}|${mode.trim().toLowerCase()}|${map.trim().toLowerCase()}|${sortedTags.join(',')}`;
  const hash = crypto.createHash('sha256').update(canonical).digest('hex').slice(0, 24);
  return `b_${hash}`;
}

/**
 * Faz requisição à API oficial do Brawl Stars com retry controlado em 429/5xx/falha transitória.
 * Nunca repete 401/403/404.
 */
export async function fetchBrawlApiWithRetry(
  url: string,
  token: string,
  deps?: {
    fetchImpl?: typeof fetch;
    sleepImpl?: (ms: number) => Promise<void>;
    maxRetries?: number;
  }
): Promise<Response> {
  const fetchImpl = deps?.fetchImpl || fetch;
  const sleepImpl = deps?.sleepImpl || defaultSleep;
  const maxRetries = deps?.maxRetries ?? MAX_API_RETRIES;

  const normalizedToken = normalizeBrawlToken(token);
  let lastError: unknown = null;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      const res = await fetchImpl(url, {
        headers: {
          Authorization: `Bearer ${normalizedToken}`,
          Accept: 'application/json',
        },
      });

      const retryableStatus = res.status === 429 || res.status >= 500;
      if (!retryableStatus || attempt === maxRetries) {
        return res;
      }

      const retryAfterSec = Number(res.headers.get('retry-after') || '0');
      const backoffMs =
        retryAfterSec > 0
          ? Math.min(5000, retryAfterSec * 1000)
          : RETRY_BASE_DELAY_MS * Math.pow(2, attempt);
      await sleepImpl(backoffMs);
    } catch (err) {
      lastError = err;
      if (attempt === maxRetries) {
        throw err;
      }
      await sleepImpl(RETRY_BASE_DELAY_MS * Math.pow(2, attempt));
    }
  }

  throw lastError instanceof Error ? lastError : new Error('Falha de rede na API Brawl Stars.');
}

interface RawSupercellBattlePlayer {
  tag?: unknown;
  name?: unknown;
  brawler?: {
    id?: unknown;
    name?: unknown;
    power?: unknown;
    trophies?: unknown;
  };
}

interface RawSupercellBattleItem {
  battleTime?: unknown;
  event?: {
    id?: unknown;
    mode?: unknown;
    map?: unknown;
  };
  battle?: {
    mode?: unknown;
    type?: unknown;
    result?: unknown;
    duration?: unknown;
    starPlayer?: { tag?: unknown } | null;
    teams?: RawSupercellBattlePlayer[][];
    players?: RawSupercellBattlePlayer[];
  };
}

function normalizeBattleResult(raw: unknown): 'victory' | 'defeat' | 'draw' | 'unknown' {
  const lower = String(raw || '').trim().toLowerCase();
  if (lower === 'victory') return 'victory';
  if (lower === 'defeat') return 'defeat';
  if (lower === 'draw') return 'draw';
  return 'unknown';
}

function parseRawBattlePlayer(raw: RawSupercellBattlePlayer): BrawlBattlePlayer | null {
  const tag = normalizeBrawlTag(raw?.tag);
  if (!tag) return null;
  const brawlerName = String(raw?.brawler?.name || '').trim();
  return {
    tag,
    name: String(raw?.name || '').trim() || tag,
    brawlerId: typeof raw?.brawler?.id === 'number' ? raw.brawler.id : null,
    brawlerName: brawlerName || 'Desconhecido',
    power: typeof raw?.brawler?.power === 'number' ? raw.brawler.power : null,
    trophies: typeof raw?.brawler?.trophies === 'number' ? raw.brawler.trophies : null,
  };
}

/**
 * Extrai estritamente os campos reais presentes no item do endpoint oficial `/players/{tag}/battlelog`.
 * Não inventa estatísticas ou campos ausentes na API oficial.
 */
export function parseBattlelogItem(
  item: RawSupercellBattleItem,
  sourceTagRaw: string
): ParsedBrawlBattle | null {
  const battleTime = String(item?.battleTime || '').trim();
  const battleTimeMs = parseBrawlBattleTimeMs(battleTime);
  if (!battleTime || battleTimeMs <= 0 || !item?.battle) {
    return null;
  }

  const mode = String(item.event?.mode || item.battle.mode || '').trim() || 'unknown';
  const map = String(item.event?.map || '').trim() || 'Desconhecido';
  const battleType = String(item.battle.type || '').trim() || 'unknown';
  const duration = typeof item.battle.duration === 'number' ? item.battle.duration : null;
  const starPlayerTag = item.battle.starPlayer?.tag
    ? normalizeBrawlTag(item.battle.starPlayer.tag)
    : null;

  const teams: BrawlBattlePlayer[][] = [];
  if (Array.isArray(item.battle.teams) && item.battle.teams.length > 0) {
    for (const rawTeam of item.battle.teams) {
      if (!Array.isArray(rawTeam)) continue;
      const parsedTeam = rawTeam
        .map((p) => parseRawBattlePlayer(p))
        .filter((p): p is BrawlBattlePlayer => p !== null);
      if (parsedTeam.length > 0) {
        teams.push(parsedTeam);
      }
    }
  } else if (Array.isArray(item.battle.players) && item.battle.players.length > 0) {
    const parsedPlayers = item.battle.players
      .map((p) => parseRawBattlePlayer(p))
      .filter((p): p is BrawlBattlePlayer => p !== null);
    if (parsedPlayers.length > 0) {
      teams.push(parsedPlayers);
    }
  }

  if (teams.length === 0) {
    return null;
  }

  const participantTags = Array.from(
    new Set(teams.flatMap((team) => team.map((p) => p.tag)))
  );
  if (participantTags.length === 0) {
    return null;
  }

  const sourceTag = normalizeBrawlTag(sourceTagRaw);
  const sourceResult = normalizeBattleResult(item.battle.result);
  const battleId = computeBattleDedupId(battleTime, participantTags, mode, map);

  return {
    battleId,
    battleTime,
    battleTimeMs,
    mode,
    map,
    battleType,
    duration,
    starPlayerTag,
    teams,
    participantTags,
    perspectives: sourceTag ? { [sourceTag]: sourceResult } : {},
    sourceTag,
    sourceResult,
  };
}

export async function lookupBrawlPlayerByTag(
  rawTag: string,
  deps?: Partial<BrawlServiceDeps>
): Promise<BrawlPlayerLookupResult> {
  const token = (deps?.token ?? process.env.BRAWL_STARS_API_TOKEN ?? '').trim();
  const apiBaseUrl = resolveApiBaseUrl(deps?.apiBaseUrl);
  const normalizedTag = normalizeBrawlTag(rawTag);

  if (!token) {
    return {
      ok: false,
      httpStatus: null,
      error: 'Variável de ambiente BRAWL_STARS_API_TOKEN não configurada no servidor.',
    };
  }
  if (!normalizedTag || normalizedTag.length < 4) {
    return {
      ok: false,
      httpStatus: null,
      error: 'Informe uma Brawl Tag válida (ex.: #2PP ou #ABC1234).',
    };
  }

  try {
    const encodedTag = encodeURIComponent(normalizedTag);
    const res = await fetchBrawlApiWithRetry(`${apiBaseUrl}/players/${encodedTag}`, token, {
      fetchImpl: deps?.fetchImpl,
      sleepImpl: deps?.sleepImpl,
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      return {
        ok: false,
        httpStatus: res.status,
        error:
          res.status === 404
            ? `Jogador com Tag ${normalizedTag} não encontrado na API oficial do Brawl Stars.`
            : classifySupercellFailure(res.status, errText),
      };
    }

    const payload = (await res.json()) as {
      tag?: string;
      name?: string;
      trophies?: number;
      highestTrophies?: number;
      '3vs3Victories'?: number;
      soloVictories?: number;
      duoVictories?: number;
      expLevel?: number;
      club?: { tag?: string; name?: string };
      brawlers?: Array<{ name?: string; trophies?: number; highestTrophies?: number; power?: number }>;
    };

    const brawlersList = Array.isArray(payload.brawlers) ? payload.brawlers : [];
    const topBrawlers = brawlersList
      .filter((b) => typeof b?.name === 'string')
      .map((b) => ({
        name: String(b.name),
        trophies: Number(b.trophies || 0),
        highestTrophies: Number(b.highestTrophies || 0),
        power: Number(b.power || 0),
      }))
      .sort((a, b) => b.trophies - a.trophies)
      .slice(0, 8);

    return {
      ok: true,
      httpStatus: res.status,
      error: null,
      player: {
        tag: normalizeBrawlTag(payload.tag || normalizedTag),
        name: String(payload.name || normalizedTag),
        trophies: Number(payload.trophies || 0),
        highestTrophies: Number(payload.highestTrophies || 0),
        victories3v3: Number(payload['3vs3Victories'] || 0),
        soloVictories: Number(payload.soloVictories || 0),
        duoVictories: Number(payload.duoVictories || 0),
        expLevel: typeof payload.expLevel === 'number' ? payload.expLevel : null,
        clubTag: payload.club?.tag ? normalizeBrawlTag(payload.club.tag) : null,
        clubName: payload.club?.name ? String(payload.club.name) : null,
        brawlersCount: brawlersList.length,
        topBrawlers,
      },
    };
  } catch (err) {
    return {
      ok: false,
      httpStatus: null,
      error: `Falha de rede ao consultar jogador: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

export async function fetchPlayerBattlelog(
  rawTag: string,
  deps?: Partial<BrawlServiceDeps>
): Promise<{
  ok: boolean;
  httpStatus: number | null;
  error: string | null;
  battles: ParsedBrawlBattle[];
}> {
  const token = (deps?.token ?? process.env.BRAWL_STARS_API_TOKEN ?? '').trim();
  const apiBaseUrl = resolveApiBaseUrl(deps?.apiBaseUrl);
  const normalizedTag = normalizeBrawlTag(rawTag);

  if (!token) {
    return {
      ok: false,
      httpStatus: null,
      error: 'BRAWL_STARS_API_TOKEN não configurado no servidor.',
      battles: [],
    };
  }
  if (!normalizedTag || normalizedTag.length < 4) {
    return {
      ok: false,
      httpStatus: null,
      error: 'Tag inválida para consulta de battlelog.',
      battles: [],
    };
  }

  try {
    const encodedTag = encodeURIComponent(normalizedTag);
    const res = await fetchBrawlApiWithRetry(
      `${apiBaseUrl}/players/${encodedTag}/battlelog`,
      token,
      {
        fetchImpl: deps?.fetchImpl,
        sleepImpl: deps?.sleepImpl,
      }
    );

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      return {
        ok: false,
        httpStatus: res.status,
        error: classifySupercellFailure(res.status, errText),
        battles: [],
      };
    }

    const payload = (await res.json()) as { items?: RawSupercellBattleItem[] };
    const rawItems = Array.isArray(payload?.items) ? payload.items : [];
    const battles = rawItems
      .map((item) => parseBattlelogItem(item, normalizedTag))
      .filter((b): b is ParsedBrawlBattle => b !== null);

    return {
      ok: true,
      httpStatus: res.status,
      error: null,
      battles,
    };
  } catch (err) {
    return {
      ok: false,
      httpStatus: null,
      error: `Erro de rede ao coletar battlelog: ${err instanceof Error ? err.message : String(err)}`,
      battles: [],
    };
  }
}

/**
 * Resolve o resultado de uma batalha para um jogador específico usando a perspectiva registrada
 * ou inferindo pelo time oposto caso outro participante da mesma batalha já tenha fornecido perspectiva oficial.
 */
export function resolvePlayerOutcomeInBattle(
  battle: Pick<ParsedBrawlBattle, 'teams' | 'perspectives'>,
  targetTagRaw: string
): 'victory' | 'defeat' | 'draw' | 'unknown' {
  const targetTag = normalizeBrawlTag(targetTagRaw);
  if (!targetTag) return 'unknown';

  const direct = battle.perspectives?.[targetTag];
  if (direct && direct !== 'unknown') {
    return direct;
  }

  const targetTeamIdx = battle.teams.findIndex((team) => team.some((p) => p.tag === targetTag));
  if (targetTeamIdx === -1) return 'unknown';

  for (const [tag, res] of Object.entries(battle.perspectives || {})) {
    if (res === 'unknown') continue;
    const refTeamIdx = battle.teams.findIndex((team) => team.some((p) => p.tag === tag));
    if (refTeamIdx === -1) continue;
    if (res === 'draw') return 'draw';
    if (refTeamIdx === targetTeamIdx) return res;
    if (battle.teams.length === 2) {
      return res === 'victory' ? 'defeat' : 'victory';
    }
  }

  return 'unknown';
}

function roundPct(wins: number, decided: number): number {
  if (decided <= 0) return 0;
  return Math.round((wins / decided) * 1000) / 10;
}

/**
 * Calcula estatísticas competitivas individuais reais de um jogador a partir de batalhas coletadas.
 */
export function computePlayerAnalyticsFromBattles(
  params: { uid: string; displayName?: string; brawlTag: string },
  battles: Array<Pick<ParsedBrawlBattle, 'battleTime' | 'battleTimeMs' | 'mode' | 'map' | 'teams' | 'perspectives'>>
): ComputedPlayerAnalytics {
  const targetTag = normalizeBrawlTag(params.brawlTag);
  let wins = 0;
  let losses = 0;
  let draws = 0;
  let totalBattles = 0;
  let latestMs = 0;
  let lastBattleTime: string | null = null;

  const brawlerMap = new Map<string, { battles: number; wins: number; losses: number; draws: number }>();
  const mapAcc = new Map<string, { map: string; mode: string; battles: number; wins: number; losses: number }>();
  const modeAcc = new Map<string, { mode: string; battles: number; wins: number; losses: number }>();

  for (const battle of battles) {
    const playerEntry = battle.teams.flat().find((p) => p.tag === targetTag);
    if (!playerEntry) continue;

    totalBattles += 1;
    if (battle.battleTimeMs > latestMs) {
      latestMs = battle.battleTimeMs;
      lastBattleTime = battle.battleTime;
    }

    const outcome = resolvePlayerOutcomeInBattle(battle, targetTag);
    if (outcome === 'victory') wins += 1;
    else if (outcome === 'defeat') losses += 1;
    else if (outcome === 'draw') draws += 1;

    const bKey = playerEntry.brawlerName || 'Desconhecido';
    const bStat = brawlerMap.get(bKey) || { battles: 0, wins: 0, losses: 0, draws: 0 };
    bStat.battles += 1;
    if (outcome === 'victory') bStat.wins += 1;
    else if (outcome === 'defeat') bStat.losses += 1;
    else if (outcome === 'draw') bStat.draws += 1;
    brawlerMap.set(bKey, bStat);

    const mapKey = `${battle.mode}::${battle.map}`;
    const mStat = mapAcc.get(mapKey) || {
      map: battle.map,
      mode: battle.mode,
      battles: 0,
      wins: 0,
      losses: 0,
    };
    mStat.battles += 1;
    if (outcome === 'victory') mStat.wins += 1;
    else if (outcome === 'defeat') mStat.losses += 1;
    mapAcc.set(mapKey, mStat);

    const modeStat = modeAcc.get(battle.mode) || {
      mode: battle.mode,
      battles: 0,
      wins: 0,
      losses: 0,
    };
    modeStat.battles += 1;
    if (outcome === 'victory') modeStat.wins += 1;
    else if (outcome === 'defeat') modeStat.losses += 1;
    modeAcc.set(battle.mode, modeStat);
  }

  const brawlerStats: BrawlerStatSummary[] = Array.from(brawlerMap.entries())
    .map(([brawlerName, s]) => ({
      brawlerName,
      battles: s.battles,
      wins: s.wins,
      losses: s.losses,
      draws: s.draws,
      winRate: roundPct(s.wins, s.wins + s.losses),
    }))
    .sort((a, b) => b.battles - a.battles || b.winRate - a.winRate)
    .slice(0, 20);

  const mapStats: MapStatSummary[] = Array.from(mapAcc.values())
    .map((s) => ({
      ...s,
      winRate: roundPct(s.wins, s.wins + s.losses),
    }))
    .sort((a, b) => b.battles - a.battles || b.winRate - a.winRate)
    .slice(0, 20);

  const modeStats: ModeStatSummary[] = Array.from(modeAcc.values())
    .map((s) => ({
      ...s,
      winRate: roundPct(s.wins, s.wins + s.losses),
    }))
    .sort((a, b) => b.battles - a.battles || b.winRate - a.winRate);

  return {
    uid: params.uid,
    displayName: params.displayName,
    brawlTag: targetTag,
    totalBattles,
    wins,
    losses,
    draws,
    winRate: roundPct(wins, wins + losses),
    brawlerStats,
    mapStats,
    modeStats,
    lastBattleTime,
  };
}

/**
 * Calcula estatísticas coletivas de uma equipe com base nas batalhas reais dos membros ativos.
 */
export function computeTeamAnalyticsFromBattles(
  params: { teamId: string; teamName: string; memberTags: string[] },
  battles: Array<Pick<ParsedBrawlBattle, 'battleId' | 'mode' | 'map' | 'teams' | 'perspectives'>>
): ComputedTeamAnalytics {
  const memberSet = new Set(params.memberTags.map((t) => normalizeBrawlTag(t)).filter(Boolean));
  let totalBattles = 0;
  let squadBattles = 0;
  let wins = 0;
  let losses = 0;
  let draws = 0;

  const brawlerMap = new Map<string, { battles: number; wins: number; losses: number; draws: number }>();
  const mapAcc = new Map<string, { map: string; mode: string; battles: number; wins: number; losses: number }>();
  const modeAcc = new Map<string, { mode: string; battles: number; wins: number; losses: number }>();

  for (const battle of battles) {
    // Identifica qual lado da batalha contém membros desta equipe (evita contar scrim interno como vitória dupla)
    const teamSides = battle.teams
      .map((side, idx) => ({
        idx,
        matchedPlayers: side.filter((p) => memberSet.has(p.tag)),
      }))
      .filter((s) => s.matchedPlayers.length > 0);

    if (teamSides.length === 0) continue;

    // Escolhe o lado com mais membros da equipe
    teamSides.sort((a, b) => b.matchedPlayers.length - a.matchedPlayers.length);
    const primarySide = teamSides[0];
    const sampleTag = primarySide.matchedPlayers[0].tag;
    const outcome = resolvePlayerOutcomeInBattle(battle, sampleTag);

    totalBattles += 1;
    if (primarySide.matchedPlayers.length >= 2) {
      squadBattles += 1;
    }

    if (outcome === 'victory') wins += 1;
    else if (outcome === 'defeat') losses += 1;
    else if (outcome === 'draw') draws += 1;

    for (const p of primarySide.matchedPlayers) {
      const bKey = p.brawlerName || 'Desconhecido';
      const bStat = brawlerMap.get(bKey) || { battles: 0, wins: 0, losses: 0, draws: 0 };
      bStat.battles += 1;
      if (outcome === 'victory') bStat.wins += 1;
      else if (outcome === 'defeat') bStat.losses += 1;
      else if (outcome === 'draw') bStat.draws += 1;
      brawlerMap.set(bKey, bStat);
    }

    const mapKey = `${battle.mode}::${battle.map}`;
    const mStat = mapAcc.get(mapKey) || {
      map: battle.map,
      mode: battle.mode,
      battles: 0,
      wins: 0,
      losses: 0,
    };
    mStat.battles += 1;
    if (outcome === 'victory') mStat.wins += 1;
    else if (outcome === 'defeat') mStat.losses += 1;
    mapAcc.set(mapKey, mStat);

    const modeStat = modeAcc.get(battle.mode) || {
      mode: battle.mode,
      battles: 0,
      wins: 0,
      losses: 0,
    };
    modeStat.battles += 1;
    if (outcome === 'victory') modeStat.wins += 1;
    else if (outcome === 'defeat') modeStat.losses += 1;
    modeAcc.set(battle.mode, modeStat);
  }

  return {
    teamId: params.teamId,
    teamName: params.teamName,
    memberTags: Array.from(memberSet),
    totalBattles,
    squadBattles,
    wins,
    losses,
    draws,
    winRate: roundPct(wins, wins + losses),
    brawlerStats: Array.from(brawlerMap.entries())
      .map(([brawlerName, s]) => ({
        brawlerName,
        battles: s.battles,
        wins: s.wins,
        losses: s.losses,
        draws: s.draws,
        winRate: roundPct(s.wins, s.wins + s.losses),
      }))
      .sort((a, b) => b.battles - a.battles || b.winRate - a.winRate)
      .slice(0, 20),
    mapStats: Array.from(mapAcc.values())
      .map((s) => ({ ...s, winRate: roundPct(s.wins, s.wins + s.losses) }))
      .sort((a, b) => b.battles - a.battles || b.winRate - a.winRate)
      .slice(0, 20),
    modeStats: Array.from(modeAcc.values())
      .map((s) => ({ ...s, winRate: roundPct(s.wins, s.wins + s.losses) }))
      .sort((a, b) => b.battles - a.battles || b.winRate - a.winRate),
  };
}

/**
 * Persiste batalhas coletadas com deduplicação determinística em `brawlBattles/{battleId}`.
 */
export async function persistDeduplicatedBattles(
  db: Firestore,
  battles: ParsedBrawlBattle[]
): Promise<{ newCount: number; duplicateCount: number; storedBattles: ParsedBrawlBattle[] }> {
  let newCount = 0;
  let duplicateCount = 0;
  const storedBattles: ParsedBrawlBattle[] = [];

  for (const battle of battles) {
    const ref = db.doc(`brawlBattles/${battle.battleId}`);
    const snap = await ref.get();
    if (snap.exists) {
      duplicateCount += 1;
      const existing = snap.data() || {};
      const existingPerspectives =
        (existing.perspectives as Record<string, 'victory' | 'defeat' | 'draw' | 'unknown'>) || {};
      const mergedPerspectives = {
        ...existingPerspectives,
        ...battle.perspectives,
      };
      // Atualiza apenas se houver nova perspectiva de outro participante
      if (
        battle.sourceTag &&
        existingPerspectives[battle.sourceTag] !== battle.sourceResult
      ) {
        await ref.set(
          {
            perspectives: mergedPerspectives,
            updatedAt: FieldValue.serverTimestamp(),
          },
          { merge: true }
        );
      }
      storedBattles.push({
        ...battle,
        perspectives: mergedPerspectives,
      });
    } else {
      newCount += 1;
      await ref.set({
        battleId: battle.battleId,
        battleTime: battle.battleTime,
        battleTimeMs: battle.battleTimeMs,
        mode: battle.mode,
        map: battle.map,
        battleType: battle.battleType,
        duration: battle.duration,
        starPlayerTag: battle.starPlayerTag,
        teams: battle.teams,
        participantTags: battle.participantTags,
        perspectives: battle.perspectives,
        createdAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(),
      });
      storedBattles.push(battle);
    }
  }

  return { newCount, duplicateCount, storedBattles };
}

export async function recomputeOrgAnalytics(
  db: Firestore,
  approvedUsersList: Array<{ uid: string; displayName?: string; brawlTag: string }>
): Promise<void> {
  const battlesSnap = await db.collection('brawlBattles').limit(500).get();
  const allBattles: ParsedBrawlBattle[] = battlesSnap.docs.map((d) => {
    const data = d.data();
    return {
      battleId: String(data.battleId || d.id),
      battleTime: String(data.battleTime || ''),
      battleTimeMs: Number(data.battleTimeMs || 0),
      mode: String(data.mode || 'unknown'),
      map: String(data.map || 'Desconhecido'),
      battleType: String(data.battleType || 'unknown'),
      duration: typeof data.duration === 'number' ? data.duration : null,
      starPlayerTag: data.starPlayerTag ? String(data.starPlayerTag) : null,
      teams: Array.isArray(data.teams) ? (data.teams as BrawlBattlePlayer[][]) : [],
      participantTags: Array.isArray(data.participantTags) ? (data.participantTags as string[]) : [],
      perspectives:
        (data.perspectives as Record<string, 'victory' | 'defeat' | 'draw' | 'unknown'>) || {},
      sourceTag: '',
      sourceResult: 'unknown',
    };
  });

  const now = FieldValue.serverTimestamp();
  const tagByUid = new Map<string, string>();

  for (const user of approvedUsersList) {
    const cleanTag = normalizeBrawlTag(user.brawlTag);
    if (!cleanTag) continue;
    tagByUid.set(user.uid, cleanTag);
    const computed = computePlayerAnalyticsFromBattles(
      { uid: user.uid, displayName: user.displayName, brawlTag: cleanTag },
      allBattles
    );
    await db.doc(`playerAnalytics/${user.uid}`).set({
      ...computed,
      updatedAt: now,
    });
  }

  // Estatísticas coletivas por equipe ativa
  const [teamsSnap, membershipsSnap] = await Promise.all([
    db.collection('teams').where('active', '==', true).limit(50).get(),
    db.collection('teamMemberships').where('status', '==', 'active').limit(300).get(),
  ]);

  const tagsByTeam = new Map<string, Set<string>>();
  for (const mDoc of membershipsSnap.docs) {
    const mData = mDoc.data();
    const teamId = String(mData.teamId || '');
    const uid = String(mData.uid || '');
    const tag = tagByUid.get(uid);
    if (!teamId || !tag) continue;
    if (!tagsByTeam.has(teamId)) tagsByTeam.set(teamId, new Set());
    tagsByTeam.get(teamId)!.add(tag);
  }

  for (const tDoc of teamsSnap.docs) {
    const tData = tDoc.data();
    const memberTags = Array.from(tagsByTeam.get(tDoc.id) || []);
    const teamComputed = computeTeamAnalyticsFromBattles(
      {
        teamId: tDoc.id,
        teamName: String(tData.name || tDoc.id),
        memberTags,
      },
      allBattles
    );
    await db.doc(`teamAnalytics/${tDoc.id}`).set({
      ...teamComputed,
      updatedAt: now,
    });
  }
}

export async function recordBrawlSyncLog(
  db: Firestore,
  entry: {
    jobType: 'player_sync' | 'match_tracker';
    status: 'ok' | 'partial' | 'error' | 'skipped';
    triggeredBy: string;
    syncedPlayers: number;
    newBattles: number;
    duplicateBattles: number;
    autoMatchedGames?: number;
    pendingConfirmations?: number;
    errorCount: number;
    httpStatus?: number | null;
    errorMessage?: string | null;
    durationMs: number;
  }
): Promise<void> {
  await db.collection('brawlSyncLogs').add({
    ...entry,
    createdAt: FieldValue.serverTimestamp(),
  });
}

export async function getCompetitiveAnalyticsSummary(db: Firestore) {
  const [playersSnap, teamsSnap, logsSnap] = await Promise.all([
    db.collection('playerAnalytics').limit(100).get(),
    db.collection('teamAnalytics').limit(50).get(),
    db.collection('brawlSyncLogs').limit(30).get(),
  ]);

  const players = playersSnap.docs
    .map((d) => d.data() as ComputedPlayerAnalytics & { updatedAt?: unknown })
    .sort((a, b) => (b.totalBattles || 0) - (a.totalBattles || 0));

  const teams = teamsSnap.docs
    .map((d) => d.data() as ComputedTeamAnalytics & { updatedAt?: unknown })
    .sort((a, b) => (b.totalBattles || 0) - (a.totalBattles || 0));

  const syncLogs = logsSnap.docs
    .map((d): Record<string, unknown> => ({ id: d.id, ...(d.data() as Record<string, unknown>) }))
    .sort((a, b) => {
      const ta = formatTs(a.createdAt) || '';
      const tb = formatTs(b.createdAt) || '';
      return tb.localeCompare(ta);
    })
    .slice(0, 20);

  // Agrega estatísticas globais da organização a partir dos jogadores sincronizados
  const brawlerAgg = new Map<string, { battles: number; wins: number; losses: number; draws: number }>();
  const mapAgg = new Map<string, { map: string; mode: string; battles: number; wins: number; losses: number }>();
  const modeAgg = new Map<string, { mode: string; battles: number; wins: number; losses: number }>();

  for (const p of players) {
    for (const b of p.brawlerStats || []) {
      const cur = brawlerAgg.get(b.brawlerName) || { battles: 0, wins: 0, losses: 0, draws: 0 };
      cur.battles += b.battles;
      cur.wins += b.wins;
      cur.losses += b.losses;
      cur.draws += b.draws || 0;
      brawlerAgg.set(b.brawlerName, cur);
    }
    for (const m of p.mapStats || []) {
      const k = `${m.mode}::${m.map}`;
      const cur = mapAgg.get(k) || { map: m.map, mode: m.mode, battles: 0, wins: 0, losses: 0 };
      cur.battles += m.battles;
      cur.wins += m.wins;
      cur.losses += m.losses;
      mapAgg.set(k, cur);
    }
    for (const md of p.modeStats || []) {
      const cur = modeAgg.get(md.mode) || { mode: md.mode, battles: 0, wins: 0, losses: 0 };
      cur.battles += md.battles;
      cur.wins += md.wins;
      cur.losses += md.losses;
      modeAgg.set(md.mode, cur);
    }
  }

  return {
    orgBrawlers: Array.from(brawlerAgg.entries())
      .map(([brawlerName, s]) => ({
        brawlerName,
        battles: s.battles,
        wins: s.wins,
        losses: s.losses,
        draws: s.draws,
        winRate: roundPct(s.wins, s.wins + s.losses),
      }))
      .sort((a, b) => b.battles - a.battles || b.winRate - a.winRate)
      .slice(0, 25),
    orgMaps: Array.from(mapAgg.values())
      .map((s) => ({ ...s, winRate: roundPct(s.wins, s.wins + s.losses) }))
      .sort((a, b) => b.battles - a.battles || b.winRate - a.winRate)
      .slice(0, 25),
    orgModes: Array.from(modeAgg.values())
      .map((s) => ({ ...s, winRate: roundPct(s.wins, s.wins + s.losses) }))
      .sort((a, b) => b.battles - a.battles || b.winRate - a.winRate),
    players,
    teams,
    syncLogs,
  };
}

function deriveDiagnosticState(params: {
  tokenConfigured: boolean;
  brawlApiConfiguredFlag: boolean;
  egressProxyConfigured: boolean;
  lastStatus: string;
  lastHttpStatus: number | null;
  lastError: string | null;
  lastSuccessAt: string | null;
  storedCategory?: string | null;
  storedAuthKind?: string | null;
}): {
  isOperational: boolean;
  diagnosticCategory: BrawlDiagnosticCategory;
  authFailureKind: BrawlAuthFailureKind;
  nextAction: string;
} {
  if (!params.tokenConfigured) {
    return {
      isOperational: false,
      diagnosticCategory: 'missing_config',
      authFailureKind: null,
      nextAction:
        'Configure BRAWL_STARS_API_TOKEN (e, se usar IP fixo, BRAWL_STARS_API_BASE_URL) no Render e execute "Testar Tag na API".',
    };
  }

  const lastStatus = params.lastStatus;
  const httpStatus = params.lastHttpStatus;
  const isSuccessStatus = lastStatus === 'ok' || lastStatus === 'verified';
  const isOperational = Boolean(
    params.brawlApiConfiguredFlag && params.lastSuccessAt && isSuccessStatus
  );

  if (isOperational) {
    return {
      isOperational: true,
      diagnosticCategory: 'operational',
      authFailureKind: null,
      nextAction:
        'Integração validada por consulta HTTP 200 real. Você pode disparar sincronizações manuais ou aguardar o ciclo automático.',
    };
  }

  if (
    params.storedCategory === 'auth_rejected' ||
    lastStatus === 'auth_or_ip_blocked' ||
    lastStatus === 'auth_rejected' ||
    httpStatus === 401 ||
    httpStatus === 403
  ) {
    const detailed = classifySupercellFailureDetailed(
      httpStatus === 401 ? 401 : 403,
      params.lastError || '',
      params.egressProxyConfigured
    );
    const kind: BrawlAuthFailureKind =
      params.storedAuthKind === 'invalid_ip' ||
      params.storedAuthKind === 'invalid_authorization' ||
      params.storedAuthKind === 'unknown'
        ? params.storedAuthKind
        : detailed.authFailureKind;
    return {
      isOperational: false,
      diagnosticCategory: 'auth_rejected',
      authFailureKind: kind,
      nextAction: detailed.nextAction,
    };
  }

  if (
    params.storedCategory === 'tag_not_found' ||
    lastStatus === 'tag_not_found' ||
    httpStatus === 404
  ) {
    return {
      isOperational: false,
      diagnosticCategory: 'tag_not_found',
      authFailureKind: null,
      nextAction:
        'A última consulta retornou HTTP 404 (tag inexistente). Teste com uma Brawl Tag real existente para confirmar HTTP 200.',
    };
  }

  if (
    params.storedCategory === 'temporary_unavailable' ||
    lastStatus === 'temporary_unavailable' ||
    lastStatus === 'error' ||
    httpStatus === 429 ||
    (typeof httpStatus === 'number' && httpStatus >= 500)
  ) {
    return {
      isOperational: false,
      diagnosticCategory: 'temporary_unavailable',
      authFailureKind: null,
      nextAction:
        'Falha temporária ou de rede registrada na última tentativa. Verifique a disponibilidade da API/proxy e repita o teste com uma tag válida.',
    };
  }

  return {
    isOperational: false,
    diagnosticCategory: 'awaiting_verification',
    authFailureKind: null,
    nextAction:
      'Token detectado, mas ainda não há consulta HTTP 200 confirmada. Execute "Testar Tag na API" com uma Brawl Tag real.',
  };
}

export async function getBrawlSyncStatus(
  deps?: Partial<BrawlServiceDeps>
): Promise<BrawlStatusSnapshot> {
  const token = normalizeBrawlToken(deps?.token ?? process.env.BRAWL_STARS_API_TOKEN ?? '');
  const apiBaseUrl = resolveApiBaseUrl(deps?.apiBaseUrl);
  const egressProxyConfigured = apiBaseUrl !== 'https://api.brawlstars.com/v1';

  const db = deps?.db || getAdminServices().db;
  if (!db) {
    return {
      brawlTokenConfigured: Boolean(token),
      brawlApiConfigured: false,
      isOperational: false,
      diagnosticCategory: token ? 'temporary_unavailable' : 'missing_config',
      authFailureKind: null,
      nextAction: 'Configure o Firebase Admin SDK no backend Render para consultar e persistir o estado da integração.',
      egressProxyConfigured,
      apiBaseUrl,
      intervalHours: DEFAULT_SYNC_INTERVAL_HOURS,
      running: false,
      lastRunAt: null,
      lastSuccessAt: null,
      lastStatus: 'admin_sdk_not_configured',
      lastHttpStatus: null,
      lastError: 'Firebase Admin SDK não configurado neste ambiente.',
      lastSuccessCount: 0,
      lastErrorCount: 0,
      lastNewBattlesCount: 0,
    };
  }

  const [jobSnap, settingsSnap] = await Promise.all([
    db.doc(JOB_DOC_PATH).get(),
    db.doc('systemSettings/global').get(),
  ]);

  const job = jobSnap.exists ? jobSnap.data() || {} : {};
  const settings = settingsSnap.exists ? settingsSnap.data() || {} : {};
  const lastStatus = String(job.lastStatus || (token ? 'awaiting_verification' : 'pending_config'));
  const lastHttpStatus = typeof job.lastHttpStatus === 'number' ? job.lastHttpStatus : null;
  const lastError = job.lastError ? String(job.lastError) : null;
  const lastSuccessAt = formatTs(job.lastSuccessAt);

  const derived = deriveDiagnosticState({
    tokenConfigured: Boolean(token),
    brawlApiConfiguredFlag: Boolean(settings.brawlApiConfigured),
    egressProxyConfigured,
    lastStatus,
    lastHttpStatus,
    lastError,
    lastSuccessAt,
    storedCategory: job.lastDiagnosticCategory ? String(job.lastDiagnosticCategory) : null,
    storedAuthKind: job.lastAuthFailureKind ? String(job.lastAuthFailureKind) : null,
  });

  return {
    brawlTokenConfigured: Boolean(token),
    brawlApiConfigured: derived.isOperational,
    isOperational: derived.isOperational,
    diagnosticCategory: derived.diagnosticCategory,
    authFailureKind: derived.authFailureKind,
    nextAction: derived.nextAction,
    egressProxyConfigured,
    apiBaseUrl,
    intervalHours:
      typeof settings.brawlApiSyncIntervalHours === 'number'
        ? settings.brawlApiSyncIntervalHours
        : DEFAULT_SYNC_INTERVAL_HOURS,
    running:
      Boolean(job.running) &&
      typeof job.leaseUntilMs === 'number' &&
      job.leaseUntilMs > Date.now(),
    lastRunAt: formatTs(job.lastRunAt),
    lastSuccessAt,
    lastStatus,
    lastHttpStatus,
    lastError,
    lastSuccessCount: Number(job.lastSuccessCount || 0),
    lastErrorCount: Number(job.lastErrorCount || 0),
    lastNewBattlesCount: Number(job.lastNewBattlesCount || 0),
  };
}

export async function testBrawlStarsApiConnection(
  rawTag: string,
  deps?: Partial<BrawlServiceDeps>
): Promise<BrawlTestResult> {
  const token = normalizeBrawlToken(deps?.token ?? process.env.BRAWL_STARS_API_TOKEN ?? '');
  const apiBaseUrl = resolveApiBaseUrl(deps?.apiBaseUrl);
  const egressProxyConfigured = apiBaseUrl !== 'https://api.brawlstars.com/v1';
  const fetchImpl = deps?.fetchImpl || fetch;
  const db = deps?.db || getAdminServices().db;
  const nowMs = deps?.nowMs ? deps.nowMs() : Date.now();

  if (!token) {
    const missingMsg = 'Variável de ambiente BRAWL_STARS_API_TOKEN não configurada no servidor Render.';
    const nextAction =
      'Adicione BRAWL_STARS_API_TOKEN nas variáveis de ambiente do serviço no Render e repita o teste.';
    if (db) {
      const now = FieldValue.serverTimestamp();
      await Promise.all([
        db.doc('systemSettings/global').set(
          {
            brawlApiConfigured: false,
            cloudFunctionsConfigured: false,
            updatedAt: now,
          },
          { merge: true }
        ),
        db.doc(JOB_DOC_PATH).set(
          {
            lastRunAt: Timestamp.fromMillis(nowMs),
            lastRunAtMs: nowMs,
            lastStatus: 'pending_config',
            lastDiagnosticCategory: 'missing_config',
            lastAuthFailureKind: null,
            lastHttpStatus: null,
            lastError: missingMsg,
            updatedAt: now,
          },
          { merge: true }
        ),
      ]);
    }
    return {
      ok: false,
      brawlApiConfigured: false,
      diagnosticCategory: 'missing_config',
      authFailureKind: null,
      nextAction,
      httpStatus: null,
      error: missingMsg,
      egressProxyConfigured,
    };
  }

  const normalizedTag = normalizeBrawlTag(rawTag);
  if (!normalizedTag || normalizedTag.length < 4) {
    return {
      ok: false,
      brawlApiConfigured: false,
      diagnosticCategory: 'awaiting_verification',
      authFailureKind: null,
      nextAction: 'Informe uma Brawl Tag real (ex.: #2PP ou #ABC1234) para validar uma resposta HTTP 200.',
      httpStatus: null,
      error: 'Informe uma Brawl Tag válida (ex.: #2PP ou #ABC1234) para validar a conectividade.',
      egressProxyConfigured,
    };
  }

  try {
    const encodedTag = encodeURIComponent(normalizedTag);
    const res = await fetchBrawlApiWithRetry(`${apiBaseUrl}/players/${encodedTag}`, token, {
      fetchImpl,
      sleepImpl: deps?.sleepImpl,
      maxRetries: 1,
    });

    if (res.ok) {
      const payload = (await res.json()) as { name?: string; trophies?: number };
      if (db) {
        const now = FieldValue.serverTimestamp();
        await Promise.all([
          db.doc('systemSettings/global').set(
            {
              brawlApiConfigured: true,
              cloudFunctionsConfigured: false,
              updatedAt: now,
            },
            { merge: true }
          ),
          db.doc(JOB_DOC_PATH).set(
            {
              lastRunAt: Timestamp.fromMillis(nowMs),
              lastRunAtMs: nowMs,
              lastStatus: 'verified',
              lastDiagnosticCategory: 'operational',
              lastAuthFailureKind: null,
              lastHttpStatus: res.status,
              lastError: null,
              lastSuccessAt: now,
              updatedAt: now,
            },
            { merge: true }
          ),
        ]);
      }

      return {
        ok: true,
        brawlApiConfigured: true,
        diagnosticCategory: 'operational',
        authFailureKind: null,
        nextAction: 'Integração operacional confirmada por resposta HTTP 200 real.',
        httpStatus: res.status,
        error: null,
        playerName: payload.name,
        trophies: payload.trophies,
        egressProxyConfigured,
      };
    }

    const bodyText = await res.text().catch(() => '');
    const classified = classifySupercellFailureDetailed(
      res.status,
      bodyText,
      egressProxyConfigured
    );
    const persistedStatus =
      classified.category === 'auth_rejected'
        ? 'auth_or_ip_blocked'
        : classified.category === 'tag_not_found'
          ? 'tag_not_found'
          : 'temporary_unavailable';

    if (db) {
      const now = FieldValue.serverTimestamp();
      await Promise.all([
        db.doc('systemSettings/global').set(
          {
            // Somente uma consulta real HTTP 200 com tag válida confirma estado operacional
            brawlApiConfigured: false,
            cloudFunctionsConfigured: false,
            updatedAt: now,
          },
          { merge: true }
        ),
        db.doc(JOB_DOC_PATH).set(
          {
            lastRunAt: Timestamp.fromMillis(nowMs),
            lastRunAtMs: nowMs,
            lastStatus: persistedStatus,
            lastDiagnosticCategory: classified.category,
            lastAuthFailureKind: classified.authFailureKind,
            lastHttpStatus: res.status,
            lastError: classified.message,
            updatedAt: now,
          },
          { merge: true }
        ),
      ]);
    }

    return {
      ok: false,
      brawlApiConfigured: false,
      diagnosticCategory: classified.category,
      authFailureKind: classified.authFailureKind,
      nextAction: classified.nextAction,
      httpStatus: res.status,
      error: classified.message,
      egressProxyConfigured,
    };
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err);
    const fullError = `Falha de rede ao consultar API Brawl Stars: ${errMsg}`;
    const nextAction = egressProxyConfigured
      ? 'Verifique se o serviço de proxy definido em BRAWL_STARS_API_BASE_URL está online e acessível a partir do Render.'
      : 'Verifique a conectividade de saída do Render com https://api.brawlstars.com/v1 e tente novamente.';
    if (db) {
      const now = FieldValue.serverTimestamp();
      await Promise.all([
        db.doc('systemSettings/global').set(
          {
            brawlApiConfigured: false,
            cloudFunctionsConfigured: false,
            updatedAt: now,
          },
          { merge: true }
        ),
        db.doc(JOB_DOC_PATH).set(
          {
            lastRunAt: Timestamp.fromMillis(nowMs),
            lastRunAtMs: nowMs,
            lastStatus: 'temporary_unavailable',
            lastDiagnosticCategory: 'temporary_unavailable',
            lastAuthFailureKind: null,
            lastHttpStatus: null,
            lastError: fullError,
            updatedAt: now,
          },
          { merge: true }
        ),
      ]);
    }
    return {
      ok: false,
      brawlApiConfigured: false,
      diagnosticCategory: 'temporary_unavailable',
      authFailureKind: null,
      nextAction,
      httpStatus: null,
      error: fullError,
      egressProxyConfigured,
    };
  }
}

export async function syncBrawlStarsStats(
  options: { force?: boolean; triggeredBy?: string; includeBattlelogs?: boolean } = {},
  deps?: Partial<BrawlServiceDeps>
): Promise<BrawlSyncResult> {
  const adminServices = deps?.db ? null : getAdminServices();
  const db = deps?.db || adminServices?.db;
  if (!db) {
    return {
      ok: false,
      skipped: true,
      reason: 'admin_sdk_not_configured',
      brawlApiConfigured: false,
      error: 'Firebase Admin SDK não configurado.',
      syncedCount: 0,
      errorCount: 0,
    };
  }

  const startedAtMs = Date.now();
  const token = normalizeBrawlToken(deps?.token ?? process.env.BRAWL_STARS_API_TOKEN ?? '');
  const apiBaseUrl = resolveApiBaseUrl(deps?.apiBaseUrl);
  const egressProxyConfigured = apiBaseUrl !== 'https://api.brawlstars.com/v1';
  const fetchImpl = deps?.fetchImpl || fetch;
  const sleepImpl = deps?.sleepImpl || defaultSleep;
  const nowMs = deps?.nowMs ? deps.nowMs() : Date.now();
  const lockOwner = crypto.randomUUID();
  const jobRef = db.doc(JOB_DOC_PATH);

  const settingsSnap = await db.doc('systemSettings/global').get();
  const intervalHours =
    settingsSnap.exists && typeof settingsSnap.data()?.brawlApiSyncIntervalHours === 'number'
      ? Math.max(1, Math.min(168, Number(settingsSnap.data()?.brawlApiSyncIntervalHours)))
      : DEFAULT_SYNC_INTERVAL_HOURS;
  const minIntervalMs = intervalHours * 3600 * 1000;

  if (!token) {
    const now = FieldValue.serverTimestamp();
    await Promise.all([
      db.doc('systemSettings/global').set(
        {
          brawlApiConfigured: false,
          cloudFunctionsConfigured: false,
          updatedAt: now,
        },
        { merge: true }
      ),
      jobRef.set(
        {
          running: false,
          lastRunAt: Timestamp.fromMillis(nowMs),
          lastRunAtMs: nowMs,
          lastStatus: 'pending_config',
          lastDiagnosticCategory: 'missing_config',
          lastAuthFailureKind: null,
          lastHttpStatus: null,
          lastError: 'BRAWL_STARS_API_TOKEN não configurado no ambiente do backend.',
          updatedAt: now,
        },
        { merge: true }
      ),
    ]);

    return {
      ok: false,
      skipped: true,
      reason: 'missing_token',
      brawlApiConfigured: false,
      diagnosticCategory: 'missing_config',
      authFailureKind: null,
      error: 'BRAWL_STARS_API_TOKEN não configurado no ambiente do backend.',
      syncedCount: 0,
      errorCount: 0,
    };
  }

  // Distributed lease transaction prevents concurrent / duplicate sync across Render restarts & instances
  const leaseAcquired = await db.runTransaction(async (tx) => {
    const snap = await tx.get(jobRef);
    const data = snap.exists ? snap.data() || {} : {};
    const isRunning =
      Boolean(data.running) &&
      typeof data.leaseUntilMs === 'number' &&
      data.leaseUntilMs > nowMs;

    if (isRunning) {
      return { acquired: false, reason: 'already_running' };
    }

    const lastRunMs =
      data.lastRunAt && typeof data.lastRunAt.toMillis === 'function'
        ? data.lastRunAt.toMillis()
        : typeof data.lastRunAtMs === 'number'
          ? data.lastRunAtMs
          : 0;

    if (!options.force && lastRunMs > 0 && nowMs - lastRunMs < minIntervalMs - 60_000) {
      return { acquired: false, reason: 'interval_not_elapsed' };
    }

    tx.set(
      jobRef,
      {
        running: true,
        lockOwner,
        leaseUntilMs: nowMs + LOCK_LEASE_MS,
        lastTriggeredBy: options.triggeredBy || 'scheduler',
        updatedAt: FieldValue.serverTimestamp(),
      },
      { merge: true }
    );
    return { acquired: true, reason: 'ok' };
  });

  if (!leaseAcquired.acquired) {
    return {
      ok: true,
      skipped: true,
      reason: leaseAcquired.reason,
      brawlApiConfigured: Boolean(settingsSnap.data()?.brawlApiConfigured),
      syncedCount: 0,
      errorCount: 0,
    };
  }

  let syncedCount = 0;
  let errorCount = 0;
  let newBattlesCount = 0;
  let duplicateBattlesCount = 0;
  let lastHttpStatus: number | null = null;
  let lastError: string | null = null;
  let lastAuthFailureKind: BrawlAuthFailureKind = null;
  let lastFailureCategory: BrawlDiagnosticCategory | null = null;
  let fatalAuthOrIpBlocked = false;
  let verifiedByRealApi = false;

  const approvedUsersList: Array<{ uid: string; displayName?: string; brawlTag: string }> = [];

  try {
    const [approvedUsers, activeMembershipsSnap] = await Promise.all([
      db
        .collection('users')
        .where('brawlTagStatus', '==', 'approved')
        .where('status', '==', 'active')
        .limit(100)
        .get(),
      db.collection('teamMemberships').where('status', '==', 'active').limit(500).get(),
    ]);

    const activeMemberships = activeMembershipsSnap.docs.map((d) => {
      const m = d.data() || {};
      return {
        uid: String(m.uid || ''),
        status: 'active' as const,
        roleInTeam: (m.roleInTeam ? String(m.roleInTeam) : 'starter') as
          | 'manager'
          | 'coach'
          | 'starter'
          | 'reserve'
          | 'analyst',
      };
    });

    const eligibleDocs = approvedUsers.docs.filter((userDoc) => {
      const data = userDoc.data();
      const rawTag = normalizeBrawlTag(data.brawlTag);
      if (!rawTag) return false;
      // Exclui perfis exclusivamente administrativos (preserva quem também atua como jogador ou possui elenco ativo)
      if (
        isAdminOnlyProfile(
          {
            uid: userDoc.id,
            roles: Array.isArray(data.roles) ? data.roles : [],
            teamIds: Array.isArray(data.teamIds) ? data.teamIds : [],
          },
          activeMemberships
        )
      ) {
        return false;
      }
      return true;
    });

    for (let idx = 0; idx < eligibleDocs.length; idx++) {
      const userDoc = eligibleDocs[idx];
      const data = userDoc.data();
      const rawTag = normalizeBrawlTag(data.brawlTag);
      if (!rawTag) continue;

      approvedUsersList.push({
        uid: userDoc.id,
        displayName: data.displayName ? String(data.displayName) : undefined,
        brawlTag: rawTag,
      });

      if (idx > 0) {
        await sleepImpl(RATE_LIMIT_DELAY_MS);
      }

      const encodedTag = encodeURIComponent(rawTag);

      try {
        const res = await fetchBrawlApiWithRetry(`${apiBaseUrl}/players/${encodedTag}`, token, {
          fetchImpl,
          sleepImpl,
        });
        lastHttpStatus = res.status;

        if (!res.ok) {
          errorCount += 1;
          const errText = await res.text().catch(() => '');
          const classified = classifySupercellFailureDetailed(
            res.status,
            errText,
            egressProxyConfigured
          );
          lastError = classified.message;
          lastFailureCategory = classified.category;
          lastAuthFailureKind = classified.authFailureKind;

          await db.doc(`playerStats/${userDoc.id}`).set(
            {
              uid: userDoc.id,
              brawlTag: rawTag,
              syncStatus: 'error',
              lastSyncedAt: FieldValue.serverTimestamp(),
            },
            { merge: true }
          );

          if (res.status === 401 || res.status === 403) {
            fatalAuthOrIpBlocked = true;
            break;
          }
          continue;
        }

        verifiedByRealApi = true;
        syncedCount += 1;
        const player = (await res.json()) as {
          name?: string;
          trophies?: number;
          highestTrophies?: number;
          '3vs3Victories'?: number;
          soloVictories?: number;
          duoVictories?: number;
          expLevel?: number;
          club?: { name?: string };
          brawlers?: unknown[];
        };

        const now = FieldValue.serverTimestamp();
        await db.doc(`playerStats/${userDoc.id}`).set({
          uid: userDoc.id,
          brawlTag: rawTag,
          ...(player.name ? { playerName: String(player.name) } : {}),
          trophies: player.trophies || 0,
          highestTrophies: player.highestTrophies || 0,
          victories3v3: player['3vs3Victories'] || 0,
          soloVictories: player.soloVictories || 0,
          duoVictories: player.duoVictories || 0,
          ...(typeof player.expLevel === 'number' ? { expLevel: player.expLevel } : {}),
          ...(player.club?.name ? { clubName: String(player.club.name) } : {}),
          ...(Array.isArray(player.brawlers) ? { brawlersCount: player.brawlers.length } : {}),
          syncStatus: 'ok',
          lastSyncedAt: now,
        });

        await db.collection('playerStatsHistory').add({
          uid: userDoc.id,
          brawlTag: rawTag,
          trophies: player.trophies || 0,
          victories3v3: player['3vs3Victories'] || 0,
          capturedAt: now,
        });

        // Coleta battlelog oficial quando habilitado (preserva compatibilidade de testes unitários que mockam apenas /players/:tag)
        if (options.includeBattlelogs) {
          await sleepImpl(RATE_LIMIT_DELAY_MS);
          const logRes = await fetchPlayerBattlelog(rawTag, {
            token,
            apiBaseUrl,
            fetchImpl,
            sleepImpl,
          });
          if (logRes.ok && logRes.battles.length > 0) {
            const persisted = await persistDeduplicatedBattles(db, logRes.battles);
            newBattlesCount += persisted.newCount;
            duplicateBattlesCount += persisted.duplicateCount;
          } else if (!logRes.ok && logRes.httpStatus !== 404) {
            errorCount += 1;
            lastError = logRes.error || lastError;
          }
        }
      } catch (err) {
        errorCount += 1;
        lastError = err instanceof Error ? err.message : String(err);
      }
    }

    if (options.includeBattlelogs && approvedUsersList.length > 0 && !fatalAuthOrIpBlocked) {
      await recomputeOrgAnalytics(db, approvedUsersList);
    }

    const noApprovedTagsYet = approvedUsersList.length === 0;
    const brawlApiConfigured = fatalAuthOrIpBlocked
      ? false
      : verifiedByRealApi
        ? true
        : Boolean(settingsSnap.data()?.brawlApiConfigured) && !noApprovedTagsYet && errorCount === 0;

    const finalStatus = fatalAuthOrIpBlocked
      ? 'auth_or_ip_blocked'
      : noApprovedTagsYet
        ? 'no_approved_tags'
        : errorCount > 0 && syncedCount === 0
          ? lastFailureCategory === 'tag_not_found'
            ? 'tag_not_found'
            : 'error'
          : 'ok';

    const diagnosticCategory: BrawlDiagnosticCategory = fatalAuthOrIpBlocked
      ? 'auth_rejected'
      : verifiedByRealApi
        ? 'operational'
        : noApprovedTagsYet
          ? 'awaiting_verification'
          : lastFailureCategory || 'temporary_unavailable';

    if (noApprovedTagsYet && !lastError) {
      lastError =
        'Token presente, mas ainda não há jogadores com brawlTagStatus="approved" para validar uma chamada real na API da Supercell. Use "Testar Tag na API" ou aprove uma tag.';
    }

    const finishedAt = FieldValue.serverTimestamp();
    await Promise.all([
      db.doc('systemSettings/global').set(
        {
          brawlApiConfigured,
          cloudFunctionsConfigured: false,
          updatedAt: finishedAt,
        },
        { merge: true }
      ),
      jobRef.set(
        {
          running: false,
          lockOwner: null,
          leaseUntilMs: 0,
          lastRunAt: Timestamp.fromMillis(nowMs),
          lastRunAtMs: nowMs,
          ...(verifiedByRealApi ? { lastSuccessAt: finishedAt } : {}),
          lastStatus: finalStatus,
          lastDiagnosticCategory: diagnosticCategory,
          lastAuthFailureKind: fatalAuthOrIpBlocked ? lastAuthFailureKind : null,
          lastHttpStatus,
          lastError,
          lastSuccessCount: syncedCount,
          lastErrorCount: errorCount,
          lastNewBattlesCount: newBattlesCount,
          updatedAt: finishedAt,
        },
        { merge: true }
      ),
      recordBrawlSyncLog(db, {
        jobType: 'player_sync',
        status: fatalAuthOrIpBlocked
          ? 'error'
          : errorCount > 0 && syncedCount > 0
            ? 'partial'
            : errorCount > 0
              ? 'error'
              : 'ok',
        triggeredBy: options.triggeredBy || 'scheduler',
        syncedPlayers: syncedCount,
        newBattles: newBattlesCount,
        duplicateBattles: duplicateBattlesCount,
        errorCount,
        httpStatus: lastHttpStatus,
        errorMessage: lastError,
        durationMs: Math.max(0, Date.now() - startedAtMs),
      }),
    ]);

    return {
      ok: !fatalAuthOrIpBlocked && (syncedCount > 0 || noApprovedTagsYet),
      brawlApiConfigured,
      diagnosticCategory,
      authFailureKind: fatalAuthOrIpBlocked ? lastAuthFailureKind : null,
      httpStatus: lastHttpStatus,
      error: lastError,
      syncedCount,
      errorCount,
      newBattlesCount,
      duplicateBattlesCount,
    };
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err);
    await jobRef.set(
      {
        running: false,
        lockOwner: null,
        leaseUntilMs: 0,
        lastRunAt: Timestamp.fromMillis(nowMs),
        lastRunAtMs: nowMs,
        lastStatus: 'error',
        lastError: errMsg,
        updatedAt: FieldValue.serverTimestamp(),
      },
      { merge: true }
    );
    await recordBrawlSyncLog(db, {
      jobType: 'player_sync',
      status: 'error',
      triggeredBy: options.triggeredBy || 'scheduler',
      syncedPlayers: syncedCount,
      newBattles: newBattlesCount,
      duplicateBattles: duplicateBattlesCount,
      errorCount: errorCount + 1,
      httpStatus: lastHttpStatus,
      errorMessage: errMsg,
      durationMs: Math.max(0, Date.now() - startedAtMs),
    }).catch(() => {});

    return {
      ok: false,
      brawlApiConfigured: false,
      error: errMsg,
      syncedCount,
      errorCount,
      newBattlesCount,
      duplicateBattlesCount,
    };
  }
}

let schedulerStarted = false;

export function startBrawlStarsScheduler(): void {
  if (schedulerStarted) return;
  schedulerStarted = true;

  // Periodic check every 30 min; Firestore distributed lock enforces the configured 6h interval cleanly across restarts
  const runSafe = () => {
    const { configured } = getAdminServices();
    if (!configured) return;
    void syncBrawlStarsStats({
      force: false,
      triggeredBy: 'scheduler',
      includeBattlelogs: true,
    }).catch((err) => {
      console.warn(
        '[BrawlStarsScheduler] Falha ao executar ciclo:',
        err instanceof Error ? err.message : String(err)
      );
    });
  };

  setTimeout(runSafe, 15_000).unref();
  setInterval(runSafe, 30 * 60 * 1000).unref();
}

export interface BrawlPipelineStage {
  id: 'approved_tags' | 'player_sync' | 'battlelog_collection' | 'match_tracker' | 'manual_review';
  label: string;
  state: 'ok' | 'warning' | 'error' | 'idle';
  summary: string;
  metricLabel: string;
  lastTimestamp: string | null;
}

export interface BrawlAutomationPipelineSnapshot {
  status: BrawlStatusSnapshot;
  approvedPlayersCount: number;
  excludedAdminOnlyCount: number;
  pendingTagApprovalsCount: number;
  storedBattlesCount: number;
  pendingReviewCount: number;
  lastSuccessAt: string | null;
  failedStage: BrawlPipelineStage['id'] | null;
  failedStageLabel: string | null;
  nextAction: string;
  stages: BrawlPipelineStage[];
}

/**
 * Consolida a sequência completa das automações Brawl Stars:
 * Tag aprovada -> Sincronização de jogadores -> Coleta de Battlelog -> Match Tracker -> Revisão manual.
 */
export async function getBrawlAutomationPipeline(
  deps?: Partial<BrawlServiceDeps>
): Promise<BrawlAutomationPipelineSnapshot> {
  const status = await getBrawlSyncStatus(deps);
  const db = deps?.db || getAdminServices().db;

  if (!db) {
    return {
      status,
      approvedPlayersCount: 0,
      excludedAdminOnlyCount: 0,
      pendingTagApprovalsCount: 0,
      storedBattlesCount: 0,
      pendingReviewCount: 0,
      lastSuccessAt: status.lastSuccessAt,
      failedStage: 'player_sync',
      failedStageLabel: 'Sincronização de jogadores',
      nextAction: status.nextAction,
      stages: [],
    };
  }

  const [
    usersApprovedSnap,
    usersPendingSnap,
    activeMembershipsSnap,
    battlesSnap,
    trackerJobSnap,
    pendingCandidatesSnap,
  ] = await Promise.all([
    db.collection('users').where('brawlTagStatus', '==', 'approved').where('status', '==', 'active').limit(200).get(),
    db.collection('users').where('brawlTagStatus', '==', 'pending').where('status', '==', 'active').limit(100).get(),
    db.collection('teamMemberships').where('status', '==', 'active').limit(500).get(),
    db.collection('brawlBattles').limit(200).get(),
    db.doc('systemJobs/matchTrackerSync').get(),
    db.collection('matchTrackerCandidates').where('status', '==', 'pending_review').limit(100).get(),
  ]);

  const activeMemberships = activeMembershipsSnap.docs.map((d) => {
    const m = d.data() || {};
    return {
      uid: String(m.uid || ''),
      status: 'active' as const,
      roleInTeam: (m.roleInTeam ? String(m.roleInTeam) : 'starter') as
        | 'manager'
        | 'coach'
        | 'starter'
        | 'reserve'
        | 'analyst',
    };
  });

  let approvedPlayersCount = 0;
  let excludedAdminOnlyCount = 0;
  for (const d of usersApprovedSnap.docs) {
    const data = d.data() || {};
    if (!normalizeBrawlTag(data.brawlTag)) continue;
    if (
      isAdminOnlyProfile(
        {
          uid: d.id,
          roles: Array.isArray(data.roles) ? data.roles : [],
          teamIds: Array.isArray(data.teamIds) ? data.teamIds : [],
        },
        activeMemberships
      )
    ) {
      excludedAdminOnlyCount += 1;
    } else {
      approvedPlayersCount += 1;
    }
  }

  const pendingTagApprovalsCount = usersPendingSnap.docs.length;
  const storedBattlesCount = battlesSnap.docs.length;
  const pendingReviewCount = pendingCandidatesSnap.docs.length;
  const trackerJob = trackerJobSnap.exists ? trackerJobSnap.data() || {} : {};
  const trackerLastRunAt = formatTs(trackerJob.lastRunAt || trackerJob.lastRunAtMs);
  const trackerLastStatus = String(trackerJob.lastStatus || 'idle');
  const trackerLastError = trackerJob.lastError ? String(trackerJob.lastError) : null;
  const trackerAutoGames = Number(trackerJob.lastAutoRegisteredGames || 0);

  const authOrConfigFailed =
    status.diagnosticCategory === 'missing_config' ||
    status.diagnosticCategory === 'auth_rejected' ||
    status.diagnosticCategory === 'temporary_unavailable';

  const stages: BrawlPipelineStage[] = [
    {
      id: 'approved_tags',
      label: '1. Tags aprovadas',
      state:
        approvedPlayersCount > 0 ? 'ok' : pendingTagApprovalsCount > 0 ? 'warning' : 'idle',
      summary:
        approvedPlayersCount > 0
          ? `${approvedPlayersCount} jogador(es) elegível(is) com tag aprovada${
              excludedAdminOnlyCount > 0
                ? ` (${excludedAdminOnlyCount} perfil(is) exclusivamente administrativo(s) excluído(s))`
                : ''
            }.`
          : 'Nenhum jogador esportivo com Brawl Tag aprovada para sincronização.',
      metricLabel: `${approvedPlayersCount} aprovada(s)${
        pendingTagApprovalsCount > 0 ? ` · ${pendingTagApprovalsCount} pendente(s)` : ''
      }`,
      lastTimestamp: null,
    },
    {
      id: 'player_sync',
      label: '2. Sincronização de jogadores',
      state: status.isOperational
        ? 'ok'
        : authOrConfigFailed
          ? 'error'
          : status.diagnosticCategory === 'tag_not_found' ||
              status.diagnosticCategory === 'awaiting_verification'
            ? 'warning'
            : 'idle',
      summary: status.isOperational
        ? `Última sincronização validada com ${status.lastSuccessCount} jogador(es) atualizado(s).`
        : status.lastError || status.nextAction,
      metricLabel: status.lastHttpStatus
        ? `HTTP ${status.lastHttpStatus} · ${status.lastSuccessCount} ok / ${status.lastErrorCount} erro(s)`
        : `${status.lastSuccessCount} ok / ${status.lastErrorCount} erro(s)`,
      lastTimestamp: status.lastRunAt,
    },
    {
      id: 'battlelog_collection',
      label: '3. Coleta de Battlelog',
      state:
        authOrConfigFailed
          ? 'error'
          : storedBattlesCount > 0
            ? 'ok'
            : status.isOperational
              ? 'idle'
              : 'warning',
      summary:
        authOrConfigFailed
          ? 'Coleta de battlelogs bloqueada pela falha de autenticação/conectividade com a Supercell.'
          : storedBattlesCount > 0
            ? `${storedBattlesCount} batalha(s) deduplicada(s) armazenada(s) sem duplicidade.`
            : 'Aguardando primeira coleta bem-sucedida de battlelog.',
      metricLabel: `${storedBattlesCount} batalha(s) · +${status.lastNewBattlesCount ?? 0} no último ciclo`,
      lastTimestamp: status.lastSuccessAt,
    },
    {
      id: 'match_tracker',
      label: '4. Match Tracker',
      state:
        trackerLastStatus === 'error' || authOrConfigFailed
          ? 'error'
          : trackerLastStatus === 'ok'
            ? 'ok'
            : 'idle',
      summary:
        trackerLastError ||
        (trackerLastStatus === 'ok'
          ? `Ciclo ativo com trava contra concorrência (${trackerAutoGames} jogo(s) confirmado(s) automaticamente).`
          : 'Aguardando confrontos ativos ou ciclo do Match Tracker.'),
      metricLabel: trackerJob.running
        ? 'Em execução (lock ativo)'
        : `${trackerAutoGames} jogo(s) auto-confirmado(s)`,
      lastTimestamp: trackerLastRunAt,
    },
    {
      id: 'manual_review',
      label: '5. Revisão manual',
      state: pendingReviewCount > 0 ? 'warning' : 'ok',
      summary:
        pendingReviewCount > 0
          ? `${pendingReviewCount} correspondência(s) ambígua(s) aguardando confirmação administrativa.`
          : 'Nenhuma correspondência ambígua pendente na fila de validação.',
      metricLabel: `${pendingReviewCount} pendente(s)`,
      lastTimestamp: trackerLastRunAt,
    },
  ];

  const firstErrorStage = stages.find((s) => s.state === 'error') || null;
  const firstWarningStage = !firstErrorStage ? stages.find((s) => s.state === 'warning') || null : null;
  const failedStage = firstErrorStage?.id || null;
  const failedStageLabel = firstErrorStage?.label || null;

  let nextAction = status.nextAction;
  if (!firstErrorStage && firstWarningStage) {
    if (firstWarningStage.id === 'manual_review') {
      nextAction = `Revise ${pendingReviewCount} resultado(s) pendente(s) na aba Resultados a validar da Central Competitiva.`;
    } else if (firstWarningStage.id === 'approved_tags') {
      nextAction = 'Aprove ao menos uma Brawl Tag de jogador ativo para alimentar o ciclo automático.';
    }
  }

  return {
    status,
    approvedPlayersCount,
    excludedAdminOnlyCount,
    pendingTagApprovalsCount,
    storedBattlesCount,
    pendingReviewCount,
    lastSuccessAt: status.lastSuccessAt,
    failedStage,
    failedStageLabel,
    nextAction,
    stages,
  };
}

// =============================================================================
// ETAPA 5: CENTRAL DO CLUBE NXF (INSPIRADA NO BRAWLIFY)
// =============================================================================

export type ClubHubPeriod = '7d' | '30d' | '90d' | 'all';

function tsToMs(val: unknown): number {
  if (!val) return 0;
  if (typeof val === 'number') return Number.isFinite(val) ? val : 0;
  if (val instanceof Date) return val.getTime();
  if (
    typeof val === 'object' &&
    val !== null &&
    'toMillis' in val &&
    typeof (val as { toMillis: () => number }).toMillis === 'function'
  ) {
    return (val as { toMillis: () => number }).toMillis();
  }
  if (
    typeof val === 'object' &&
    val !== null &&
    'seconds' in val &&
    typeof (val as { seconds: number }).seconds === 'number'
  ) {
    return (val as { seconds: number }).seconds * 1000;
  }
  if (typeof val === 'string') {
    const parsed = parseBrawlBattleTimeMs(val);
    return parsed || (Number.isFinite(Date.parse(val)) ? Date.parse(val) : 0);
  }
  return 0;
}

const TEAM_ROLE_ORDER: Record<string, number> = {
  manager: 1,
  coach: 2,
  analyst: 3,
  starter: 4,
  reserve: 5,
};

const MIN_RECOMMENDED_PREP_BATTLES = 3;

export interface ClubHubOverviewOptions {
  teamId?: string;
  period?: ClubHubPeriod;
  mode?: string;
  map?: string;
  nowMs?: number;
}

/**
 * Consolida a Central do Clube NXF conectando elenco, agenda (próximo treino e partida),
 * preparação de treino com filtros reais (período/modo/mapa), resultados oficiais vs Battlelog
 * e estado de sincronização com a Supercell preservando os últimos dados confirmados.
 */
export async function getClubHubOverview(
  db: Firestore,
  options?: ClubHubOverviewOptions,
  deps?: Partial<BrawlServiceDeps>
) {
  const nowMs = options?.nowMs ?? deps?.nowMs?.() ?? Date.now();
  const periodRaw = String(options?.period || 'all').trim();
  const period: ClubHubPeriod =
    periodRaw === '7d' || periodRaw === '30d' || periodRaw === '90d' || periodRaw === 'all'
      ? periodRaw
      : 'all';
  const modeFilter = String(options?.mode || 'all').trim();
  const mapFilter = String(options?.map || 'all').trim();

  const [
    syncStatus,
    teamsSnap,
    membershipsSnap,
    profilesSnap,
    statsSnap,
    trainingsSnap,
    matchesSnap,
    battlesSnap,
    pendingCandSnap,
  ] = await Promise.all([
    getBrawlSyncStatus({ ...deps, db }),
    db.collection('teams').where('active', '==', true).limit(50).get(),
    db.collection('teamMemberships').where('status', '==', 'active').limit(500).get(),
    db.collection('publicProfiles').limit(300).get(),
    db.collection('playerStats').limit(300).get(),
    db.collection('trainings').limit(200).get(),
    db.collection('matches').limit(150).get(),
    db.collection('brawlBattles').limit(500).get(),
    db.collection('matchTrackerCandidates').where('status', '==', 'pending_review').limit(100).get(),
  ]);

  const profileByUid = new Map<string, Record<string, unknown>>();
  const profileByTag = new Map<string, { uid: string; nickname: string }>();
  for (const d of profilesSnap.docs) {
    const data = d.data() || {};
    profileByUid.set(d.id, data);
    const normTag = normalizeBrawlTag(data.brawlTag);
    if (normTag) {
      profileByTag.set(normTag, {
        uid: d.id,
        nickname: String(data.nickname || d.id),
      });
    }
  }

  const statsByUid = new Map<string, Record<string, unknown>>();
  for (const d of statsSnap.docs) {
    const data = d.data() || {};
    statsByUid.set(d.id, data);
    const normTag = normalizeBrawlTag(data.brawlTag);
    if (normTag && !profileByTag.has(normTag)) {
      const prof = profileByUid.get(d.id);
      profileByTag.set(normTag, {
        uid: d.id,
        nickname: String(prof?.nickname || d.id),
      });
    }
  }

  const allBattles: ParsedBrawlBattle[] = battlesSnap.docs
    .map((d) => {
      const data = d.data() || {};
      const bt = String(data.battleTime || '');
      const btMs = Number(data.battleTimeMs || 0) || parseBrawlBattleTimeMs(bt);
      return {
        battleId: String(data.battleId || d.id),
        battleTime: bt,
        battleTimeMs: btMs,
        mode: String(data.mode || 'unknown'),
        map: String(data.map || 'Desconhecido'),
        battleType: String(data.battleType || 'unknown'),
        duration: typeof data.duration === 'number' ? data.duration : null,
        starPlayerTag: data.starPlayerTag ? String(data.starPlayerTag) : null,
        teams: Array.isArray(data.teams) ? (data.teams as BrawlBattlePlayer[][]) : [],
        participantTags: Array.isArray(data.participantTags) ? (data.participantTags as string[]) : [],
        perspectives:
          (data.perspectives as Record<string, 'victory' | 'defeat' | 'draw' | 'unknown'>) || {},
        sourceTag: '',
        sourceResult: 'unknown' as const,
      };
    })
    .sort((a, b) => b.battleTimeMs - a.battleTimeMs);

  // Pendências por matchId
  const pendingByMatchId = new Map<string, number>();
  for (const d of pendingCandSnap.docs) {
    const mid = String(d.data()?.matchId || '');
    if (!mid) continue;
    pendingByMatchId.set(mid, (pendingByMatchId.get(mid) || 0) + 1);
  }

  // Próximo treino agendado
  const upcomingTrainings = trainingsSnap.docs
    .map((d) => {
      const data = d.data() || {};
      const scheduledMs = tsToMs(data.scheduledAt);
      return {
        id: d.id,
        teamId: String(data.teamId || ''),
        teamName: String(data.teamName || data.teamId || ''),
        title: String(data.title || 'Treino'),
        status: String(data.status || 'scheduled'),
        scheduledMs,
        scheduledAtIso: formatTs(data.scheduledAt),
        durationMinutes: typeof data.durationMinutes === 'number' ? data.durationMinutes : null,
      };
    })
    .filter(
      (tr) =>
        tr.status !== 'cancelled' &&
        tr.status !== 'completed' &&
        tr.scheduledMs >= nowMs - 2 * 3600 * 1000
    )
    .sort((a, b) => a.scheduledMs - b.scheduledMs);

  const nextTraining = upcomingTrainings[0]
    ? {
        id: upcomingTrainings[0].id,
        teamId: upcomingTrainings[0].teamId,
        teamName: upcomingTrainings[0].teamName,
        title: upcomingTrainings[0].title,
        scheduledAtIso: upcomingTrainings[0].scheduledAtIso,
        durationMinutes: upcomingTrainings[0].durationMinutes,
      }
    : null;

  // Partidas oficiais (próxima partida + resultados oficiais recentes)
  const officialMatches = matchesSnap.docs
    .map((d) => {
      const data = d.data() || {};
      const scheduledMs = tsToMs(data.scheduledAt);
      const status = String(data.status || 'scheduled') as
        | 'scheduled'
        | 'live_manual'
        | 'completed'
        | 'cancelled';
      return {
        id: d.id,
        origin: 'official_club' as const,
        tournamentId: data.tournamentId ? String(data.tournamentId) : undefined,
        tournamentName: String(data.tournamentName || 'Confronto oficial NXF'),
        stage: data.stage ? String(data.stage) : undefined,
        format: (data.format ? String(data.format) : 'MD3') as 'MD3' | 'MD5' | 'MD7',
        teamAName: String(data.teamAName || data.teamName || 'NXF'),
        teamBName: String(data.teamBName || data.opponentName || 'Adversário'),
        nxfScore: Number(data.nxfScore ?? 0),
        opponentScore: Number(data.opponentScore ?? 0),
        status,
        locked: Boolean(data.locked),
        isPublic: data.isPublic !== false,
        resultSource: data.resultSource ? String(data.resultSource) : 'manual',
        confirmedAt: formatTs(data.confirmedAt),
        confirmedBy: data.confirmedBy ? String(data.confirmedBy) : undefined,
        winnerTeamId: data.winnerTeamId ? String(data.winnerTeamId) : undefined,
        pendingValidationCount: pendingByMatchId.get(d.id) || 0,
        scheduledAtIso: formatTs(data.scheduledAt),
        scheduledMs,
      };
    })
    .filter((m) => m.status !== 'cancelled');

  const activeMatches = officialMatches
    .filter((m) => m.status === 'live_manual' || m.status === 'scheduled')
    .sort((a, b) => {
      if (a.status === 'live_manual' && b.status !== 'live_manual') return -1;
      if (b.status === 'live_manual' && a.status !== 'live_manual') return 1;
      return a.scheduledMs - b.scheduledMs;
    });

  const nextMatch = activeMatches[0]
    ? {
        id: activeMatches[0].id,
        origin: activeMatches[0].origin,
        tournamentId: activeMatches[0].tournamentId,
        tournamentName: activeMatches[0].tournamentName,
        stage: activeMatches[0].stage,
        format: activeMatches[0].format,
        teamAName: activeMatches[0].teamAName,
        teamBName: activeMatches[0].teamBName,
        nxfScore: activeMatches[0].nxfScore,
        opponentScore: activeMatches[0].opponentScore,
        status: activeMatches[0].status,
        locked: activeMatches[0].locked,
        isPublic: activeMatches[0].isPublic,
        resultSource: activeMatches[0].resultSource,
        confirmedAt: activeMatches[0].confirmedAt,
        confirmedBy: activeMatches[0].confirmedBy,
        winnerTeamId: activeMatches[0].winnerTeamId,
        pendingValidationCount: activeMatches[0].pendingValidationCount,
        scheduledAtIso: activeMatches[0].scheduledAtIso,
      }
    : null;

  const recentOfficialResults = officialMatches
    .sort((a, b) => b.scheduledMs - a.scheduledMs)
    .slice(0, 10)
    .map(({ scheduledMs: _ms, ...rest }) => rest);

  // Elencos por equipe ativa
  const membershipsByTeam = new Map<string, Array<Record<string, unknown>>>();
  for (const mDoc of membershipsSnap.docs) {
    const data = mDoc.data() || {};
    const tid = String(data.teamId || '');
    if (!tid) continue;
    const list = membershipsByTeam.get(tid) || [];
    list.push(data);
    membershipsByTeam.set(tid, list);
  }

  const teamSummaries = teamsSnap.docs
    .map((tDoc) => {
      const tData = tDoc.data() || {};
      const roster = membershipsByTeam.get(tDoc.id) || [];
      const memberTags = new Set<string>();
      for (const mem of roster) {
        const uid = String(mem.uid || '');
        const prof = profileByUid.get(uid);
        const stat = statsByUid.get(uid);
        const tag = normalizeBrawlTag(prof?.brawlTag || stat?.brawlTag);
        if (tag) memberTags.add(tag);
      }

      let analyzedBattles = 0;
      if (memberTags.size > 0) {
        for (const b of allBattles) {
          if (b.participantTags.some((pt) => memberTags.has(normalizeBrawlTag(pt)))) {
            analyzedBattles += 1;
          }
        }
      }

      return {
        id: tDoc.id,
        name: String(tData.name || tDoc.id),
        category: String(tData.category || 'Principal'),
        isPublic: tData.isPublic !== false,
        rosterCount: roster.length,
        analyzedBattles,
      };
    })
    .sort((a, b) => b.analyzedBattles - a.analyzedBattles || a.name.localeCompare(b.name));

  // Seleciona equipe solicitada (ou primeira com dados / primeira ativa)
  const requestedTeamId = String(options?.teamId || '').trim();
  const chosenSummary =
    (requestedTeamId ? teamSummaries.find((t) => t.id === requestedTeamId) : null) ||
    teamSummaries[0] ||
    null;

  // Janela de período para filtro de batalhas
  const periodCutoffMs =
    period === '7d'
      ? nowMs - 7 * 24 * 3600 * 1000
      : period === '30d'
        ? nowMs - 30 * 24 * 3600 * 1000
        : period === '90d'
          ? nowMs - 90 * 24 * 3600 * 1000
          : 0;

  let availableModes: string[] = [];
  let availableMaps: string[] = [];
  let selectedTeam: {
    id: string;
    name: string;
    category: string;
    isPublic: boolean;
    roster: Array<{
      uid: string;
      nickname: string;
      avatarUrl: string | null;
      roleInTeam: 'manager' | 'coach' | 'starter' | 'reserve' | 'analyst';
      brawlTag: string | null;
      trophies: number | null;
      victories3v3: number | null;
      lastSyncedAt: string | null;
      analyzedBattles: number;
      wins: number;
      losses: number;
      draws: number;
      winRate: number;
      topBrawlers: BrawlerStatSummary[];
      topMaps: MapStatSummary[];
      topModes: ModeStatSummary[];
    }>;
    analyzedBattles: number;
    squadBattles: number;
    wins: number;
    losses: number;
    draws: number;
    winRate: number;
    minRecommendedBattles: number;
    sufficientData: boolean;
    topMaps: MapStatSummary[];
    topModes: ModeStatSummary[];
    topBrawlers: BrawlerStatSummary[];
  } | null = null;

  if (chosenSummary) {
    const rawRoster = (membershipsByTeam.get(chosenSummary.id) || []).slice().sort((a, b) => {
      const ra = TEAM_ROLE_ORDER[String(a.roleInTeam || 'starter')] ?? 9;
      const rb = TEAM_ROLE_ORDER[String(b.roleInTeam || 'starter')] ?? 9;
      return ra - rb || String(a.nickname || '').localeCompare(String(b.nickname || ''));
    });

    const teamMemberTags: string[] = [];
    for (const mem of rawRoster) {
      const uid = String(mem.uid || '');
      const prof = profileByUid.get(uid);
      const stat = statsByUid.get(uid);
      const tag = normalizeBrawlTag(prof?.brawlTag || stat?.brawlTag);
      if (tag) teamMemberTags.push(tag);
    }
    const teamTagSet = new Set(teamMemberTags);

    const periodTeamBattles = allBattles.filter((b) => {
      if (periodCutoffMs > 0 && b.battleTimeMs > 0 && b.battleTimeMs < periodCutoffMs) {
        return false;
      }
      return b.participantTags.some((pt) => teamTagSet.has(normalizeBrawlTag(pt)));
    });

    availableModes = Array.from(
      new Set(periodTeamBattles.map((b) => b.mode).filter((m) => m && m !== 'unknown'))
    ).sort();
    availableMaps = Array.from(
      new Set(
        periodTeamBattles
          .filter((b) => !modeFilter || modeFilter === 'all' || b.mode === modeFilter)
          .map((b) => b.map)
          .filter((mp) => mp && mp !== 'Desconhecido')
      )
    ).sort();

    const filteredTeamBattles = periodTeamBattles.filter((b) => {
      if (modeFilter && modeFilter !== 'all' && b.mode !== modeFilter) return false;
      if (mapFilter && mapFilter !== 'all' && b.map !== mapFilter) return false;
      return true;
    });

    const teamComputed = computeTeamAnalyticsFromBattles(
      {
        teamId: chosenSummary.id,
        teamName: chosenSummary.name,
        memberTags: teamMemberTags,
      },
      filteredTeamBattles
    );

    const rosterPlayers = rawRoster.map((mem) => {
      const uid = String(mem.uid || '');
      const prof = profileByUid.get(uid) || {};
      const stat = statsByUid.get(uid) || {};
      const nickname = String(prof.nickname || mem.nickname || uid);
      const brawlTag = normalizeBrawlTag(prof.brawlTag || stat.brawlTag) || null;
      const roleInTeam = (String(mem.roleInTeam || 'starter') as
        | 'manager'
        | 'coach'
        | 'starter'
        | 'reserve'
        | 'analyst');

      const computedPlayer = brawlTag
        ? computePlayerAnalyticsFromBattles(
            { uid, displayName: nickname, brawlTag },
            filteredTeamBattles
          )
        : null;

      return {
        uid,
        nickname,
        // Preserva estritamente foto por upload interno (ignora links externos legados e sem banners)
        avatarUrl: resolveProfileAvatarUrl(typeof prof.avatarUrl === 'string' ? prof.avatarUrl : null),
        roleInTeam,
        brawlTag,
        trophies: typeof stat.trophies === 'number' ? stat.trophies : null,
        victories3v3: typeof stat.victories3v3 === 'number' ? stat.victories3v3 : null,
        lastSyncedAt: formatTs(stat.lastSyncedAt),
        analyzedBattles: computedPlayer?.totalBattles ?? 0,
        wins: computedPlayer?.wins ?? 0,
        losses: computedPlayer?.losses ?? 0,
        draws: computedPlayer?.draws ?? 0,
        winRate: computedPlayer?.winRate ?? 0,
        topBrawlers: (computedPlayer?.brawlerStats || []).slice(0, 5),
        topMaps: (computedPlayer?.mapStats || []).slice(0, 5),
        topModes: (computedPlayer?.modeStats || []).slice(0, 5),
      };
    });

    selectedTeam = {
      id: chosenSummary.id,
      name: chosenSummary.name,
      category: chosenSummary.category,
      isPublic: chosenSummary.isPublic,
      roster: rosterPlayers,
      analyzedBattles: teamComputed.totalBattles,
      squadBattles: teamComputed.squadBattles,
      wins: teamComputed.wins,
      losses: teamComputed.losses,
      draws: teamComputed.draws,
      winRate: teamComputed.winRate,
      minRecommendedBattles: MIN_RECOMMENDED_PREP_BATTLES,
      sufficientData: teamComputed.totalBattles >= MIN_RECOMMENDED_PREP_BATTLES,
      topMaps: teamComputed.mapStats.slice(0, 8),
      topModes: teamComputed.modeStats.slice(0, 6),
      topBrawlers: teamComputed.brawlerStats.slice(0, 10),
    };
  }

  // Batalhas recentes do Battlelog (claramente separadas dos resultados oficiais do clube)
  const recentBattlelogBattles = allBattles
    .filter((b) => {
      if (periodCutoffMs > 0 && b.battleTimeMs > 0 && b.battleTimeMs < periodCutoffMs) {
        return false;
      }
      if (modeFilter && modeFilter !== 'all' && b.mode !== modeFilter) return false;
      if (mapFilter && mapFilter !== 'all' && b.map !== mapFilter) return false;
      return true;
    })
    .slice(0, 15)
    .map((b) => {
      const matchedMembers: Array<{
        uid?: string;
        nickname: string;
        tag: string;
        brawlerName: string;
      }> = [];
      let primaryTag = '';
      for (const side of b.teams) {
        for (const p of side) {
          const normTag = normalizeBrawlTag(p.tag);
          const known = profileByTag.get(normTag);
          if (known) {
            if (!primaryTag) primaryTag = normTag;
            matchedMembers.push({
              uid: known.uid,
              nickname: known.nickname,
              tag: normTag,
              brawlerName: p.brawlerName,
            });
          }
        }
      }

      const outcome = primaryTag
        ? resolvePlayerOutcomeInBattle(b, primaryTag)
        : Object.values(b.perspectives || {}).find((v) => v !== 'unknown') || 'unknown';

      return {
        battleId: b.battleId,
        origin: 'battlelog' as const,
        battleTime: b.battleTime,
        battleTimeMs: b.battleTimeMs,
        mode: b.mode,
        map: b.map,
        battleType: b.battleType,
        outcome,
        matchedMembers,
      };
    });

  // Data da última atualização confirmada
  const candidateTimestamps = [
    syncStatus.lastSuccessAt,
    syncStatus.lastRunAt,
    allBattles[0]?.battleTimeMs ? new Date(allBattles[0].battleTimeMs).toISOString() : null,
  ].filter((t): t is string => Boolean(t));
  candidateTimestamps.sort((a, b) => Date.parse(b) - Date.parse(a));
  const lastUpdatedAt = candidateTimestamps[0] || null;

  return {
    ok: true as const,
    generatedAt: new Date(nowMs).toISOString(),
    lastUpdatedAt,
    filters: {
      teamId: chosenSummary?.id || null,
      period,
      mode: modeFilter || 'all',
      map: mapFilter || 'all',
      availableModes,
      availableMaps,
    },
    syncStatus: {
      isOperational: syncStatus.isOperational,
      diagnosticCategory: syncStatus.diagnosticCategory,
      lastSuccessAt: syncStatus.lastSuccessAt,
      lastRunAt: syncStatus.lastRunAt,
      lastHttpStatus: syncStatus.lastHttpStatus,
      lastError: syncStatus.lastError,
      nextAction: syncStatus.nextAction,
    },
    overview: {
      nextTraining,
      nextMatch,
      pendingValidationTotal: pendingCandSnap.docs.length,
      recentOfficialResults,
      recentBattlelogBattles,
    },
    teams: teamSummaries,
    selectedTeam,
  };
}

/**
 * Etapa 6 — Estatísticas públicas do Battlelog por equipe (inspiradas no Brawlify).
 * - Valida estritamente que a equipe é pública e ativa (`isPublic === true && active !== false`).
 * - Inclui apenas integrantes com perfil público autorizado (`isActiveMember === true && moderationStatus === 'approved'`)
 *   e avatar exclusivamente por upload interno (`resolveProfileAvatarUrl`, sem banners).
 * - Mantém os últimos dados confirmados visíveis quando a Supercell retorna 403/erro,
 *   SEM expor detalhes técnicos de HTTP 403, token, IP ou diagnóstico interno ao público.
 */
export async function getPublicTeamBrawlStats(
  db: Firestore,
  teamId: string,
  options?: {
    period?: ClubHubPeriod;
    mode?: string;
    map?: string;
  },
  deps?: Partial<BrawlServiceDeps>
): Promise<
  | {
      ok: false;
      status: number;
      error: string;
    }
  | {
      ok: true;
      teamId: string;
      teamName: string;
      source: 'battlelog';
      generatedAt: string;
      lastUpdatedAt: string | null;
      usingCachedData: boolean;
      minSampleForFilters: number;
      totalSampleBattles: number;
      filteredSampleBattles: number;
      hasSufficientPublicData: boolean;
      filters: {
        period: ClubHubPeriod;
        mode: string;
        map: string;
        availableModes: string[];
        availableMaps: string[];
      };
      summary: {
        analyzedBattles: number;
        squadBattles: number;
        wins: number;
        losses: number;
        draws: number;
        winRate: number;
      };
      topModes: ModeStatSummary[];
      topMaps: MapStatSummary[];
      topBrawlers: BrawlerStatSummary[];
      authorizedRoster: Array<{
        uid: string;
        nickname: string;
        publicRole: string;
        roleInTeam: 'manager' | 'coach' | 'starter' | 'reserve' | 'analyst';
        avatarUrl: string | null;
        brawlTag: string | null;
        trophies: number | null;
        victories3v3: number | null;
        analyzedBattles: number;
        winRate: number;
      }>;
    }
> {
  const cleanTeamId = String(teamId || '').trim();
  if (!cleanTeamId || !/^[a-zA-Z0-9_-]{1,128}$/.test(cleanTeamId)) {
    return { ok: false, status: 400, error: 'Identificador de equipe inválido.' };
  }

  const nowMs = deps?.nowMs ? deps.nowMs() : Date.now();
  const period: ClubHubPeriod =
    options?.period === '7d' ||
    options?.period === '30d' ||
    options?.period === '90d' ||
    options?.period === 'all'
      ? options.period
      : 'all';
  const modeFilter = options?.mode ? String(options.mode).trim().slice(0, 60) : '';
  const mapFilter = options?.map ? String(options.map).trim().slice(0, 80) : '';

  const teamSnap = await db.doc(`teams/${cleanTeamId}`).get();
  if (!teamSnap.exists) {
    return { ok: false, status: 404, error: 'Equipe pública não encontrada.' };
  }
  const teamData = teamSnap.data() || {};
  if (teamData.isPublic !== true || teamData.active === false) {
    return { ok: false, status: 404, error: 'Equipe pública não encontrada.' };
  }

  const teamName = String(teamData.name || cleanTeamId);

  const [membershipsSnap, profilesSnap, statsSnap, battlesSnap, syncStatus] =
    await Promise.all([
      db
        .collection('teamMemberships')
        .where('teamId', '==', cleanTeamId)
        .where('status', '==', 'active')
        .limit(50)
        .get(),
      db
        .collection('publicProfiles')
        .where('isActiveMember', '==', true)
        .where('moderationStatus', '==', 'approved')
        .limit(300)
        .get(),
      db.collection('playerStats').limit(300).get(),
      db.collection('brawlBattles').limit(600).get(),
      getBrawlSyncStatus({ ...deps, db }),
    ]);

  const approvedProfilesByUid = new Map<string, Record<string, unknown>>();
  for (const d of profilesSnap.docs) {
    const data = d.data() || {};
    if (data.isActiveMember === true && data.moderationStatus === 'approved') {
      approvedProfilesByUid.set(d.id, data);
    }
  }

  const statsByUid = new Map<string, Record<string, unknown>>();
  for (const d of statsSnap.docs) {
    statsByUid.set(d.id, d.data() || {});
  }

  // Somente integrantes ativos cujo perfil público está aprovado para publicação
  const authorizedMemberships = membershipsSnap.docs
    .map((d) => d.data() || {})
    .filter((m) => approvedProfilesByUid.has(String(m.uid || '')))
    .sort((a, b) => {
      const ra = TEAM_ROLE_ORDER[String(a.roleInTeam || 'starter')] ?? 9;
      const rb = TEAM_ROLE_ORDER[String(b.roleInTeam || 'starter')] ?? 9;
      return ra - rb || String(a.nickname || '').localeCompare(String(b.nickname || ''));
    });

  const approvedTags: string[] = [];
  for (const mem of authorizedMemberships) {
    const uid = String(mem.uid || '');
    const prof = approvedProfilesByUid.get(uid) || {};
    const stat = statsByUid.get(uid) || {};
    // Usa Brawl Tag pública aprovada (ou tag sincronizada associada ao perfil aprovado)
    const rawTag =
      prof.brawlTagApproved === true && typeof prof.brawlTag === 'string'
        ? prof.brawlTag
        : typeof stat.brawlTag === 'string'
          ? stat.brawlTag
          : '';
    const normTag = normalizeBrawlTag(rawTag);
    if (normTag) approvedTags.push(normTag);
  }
  const approvedTagSet = new Set(approvedTags);

  const allTeamBattles: ParsedBrawlBattle[] = battlesSnap.docs
    .map((d) => {
      const data = d.data() || {};
      const bt = String(data.battleTime || '');
      const btMs = Number(data.battleTimeMs || 0) || parseBrawlBattleTimeMs(bt);
      return {
        battleId: String(data.battleId || d.id),
        battleTime: bt,
        battleTimeMs: btMs,
        mode: String(data.mode || 'unknown'),
        map: String(data.map || 'Desconhecido'),
        battleType: String(data.battleType || 'unknown'),
        duration: typeof data.duration === 'number' ? data.duration : null,
        starPlayerTag: data.starPlayerTag ? String(data.starPlayerTag) : null,
        teams: Array.isArray(data.teams) ? (data.teams as BrawlBattlePlayer[][]) : [],
        participantTags: Array.isArray(data.participantTags)
          ? (data.participantTags as string[])
          : [],
        perspectives:
          (data.perspectives as Record<string, 'victory' | 'defeat' | 'draw' | 'unknown'>) || {},
        sourceTag: '',
        sourceResult: 'unknown' as const,
      };
    })
    .filter(
      (b) =>
        approvedTagSet.size > 0 &&
        b.participantTags.some((pt) => approvedTagSet.has(normalizeBrawlTag(pt)))
    )
    .sort((a, b) => (b.battleTimeMs || 0) - (a.battleTimeMs || 0));

  const totalSampleBattles = allTeamBattles.length;
  const hasSufficientPublicData = totalSampleBattles >= MIN_RECOMMENDED_PREP_BATTLES;

  const periodCutoffMs =
    period === '7d'
      ? nowMs - 7 * 24 * 3600 * 1000
      : period === '30d'
        ? nowMs - 30 * 24 * 3600 * 1000
        : period === '90d'
          ? nowMs - 90 * 24 * 3600 * 1000
          : 0;

  const periodTeamBattles = allTeamBattles.filter((b) => {
    if (periodCutoffMs > 0 && b.battleTimeMs > 0 && b.battleTimeMs < periodCutoffMs) {
      return false;
    }
    return true;
  });

  const availableModes = Array.from(
    new Set(periodTeamBattles.map((b) => b.mode).filter((m) => m && m !== 'unknown'))
  ).sort();
  const availableMaps = Array.from(
    new Set(
      periodTeamBattles
        .filter((b) => !modeFilter || modeFilter === 'all' || b.mode === modeFilter)
        .map((b) => b.map)
        .filter((mp) => mp && mp !== 'Desconhecido')
    )
  ).sort();

  const filteredTeamBattles = periodTeamBattles.filter((b) => {
    if (modeFilter && modeFilter !== 'all' && b.mode !== modeFilter) return false;
    if (mapFilter && mapFilter !== 'all' && b.map !== mapFilter) return false;
    return true;
  });

  const teamComputed = computeTeamAnalyticsFromBattles(
    {
      teamId: cleanTeamId,
      teamName,
      memberTags: approvedTags,
    },
    filteredTeamBattles
  );

  const authorizedRoster = authorizedMemberships.map((mem) => {
    const uid = String(mem.uid || '');
    const prof = approvedProfilesByUid.get(uid) || {};
    const stat = statsByUid.get(uid) || {};
    const nickname = String(prof.nickname || mem.nickname || uid);
    const publicRole = String(prof.publicRole || 'Integrante');
    const roleInTeam = String(mem.roleInTeam || 'starter') as
      | 'manager'
      | 'coach'
      | 'starter'
      | 'reserve'
      | 'analyst';
    const publicApprovedTag =
      prof.brawlTagApproved === true && typeof prof.brawlTag === 'string'
        ? normalizeBrawlTag(prof.brawlTag) || null
        : null;
    const statsTag =
      publicApprovedTag ||
      (typeof stat.brawlTag === 'string' ? normalizeBrawlTag(stat.brawlTag) || null : null);

    const computedPlayer = statsTag
      ? computePlayerAnalyticsFromBattles(
          { uid, displayName: nickname, brawlTag: statsTag },
          filteredTeamBattles
        )
      : null;

    return {
      uid,
      nickname,
      publicRole,
      roleInTeam,
      // Foto exclusivamente por upload interno, sem banner e sem links externos
      avatarUrl: resolveProfileAvatarUrl(
        typeof prof.avatarUrl === 'string' ? prof.avatarUrl : null
      ),
      brawlTag: publicApprovedTag,
      trophies: typeof stat.trophies === 'number' ? stat.trophies : null,
      victories3v3: typeof stat.victories3v3 === 'number' ? stat.victories3v3 : null,
      analyzedBattles: computedPlayer?.totalBattles ?? 0,
      winRate: computedPlayer?.winRate ?? 0,
    };
  });

  // Última data confirmada (nunca inclui timestamps de falha 403 nem detalhes técnicos)
  const confirmedTimestamps = [
    syncStatus.lastSuccessAt,
    ...authorizedMemberships.map((m) => {
      const st = statsByUid.get(String(m.uid || ''));
      return st && st.syncStatus === 'ok' ? formatTs(st.lastSyncedAt) : null;
    }),
    allTeamBattles[0]?.battleTimeMs
      ? new Date(allTeamBattles[0].battleTimeMs).toISOString()
      : null,
  ].filter((t): t is string => Boolean(t));
  confirmedTimestamps.sort((a, b) => Date.parse(b) - Date.parse(a));
  const lastUpdatedAt = confirmedTimestamps[0] || null;

  return {
    ok: true as const,
    teamId: cleanTeamId,
    teamName,
    source: 'battlelog' as const,
    generatedAt: new Date(nowMs).toISOString(),
    lastUpdatedAt,
    usingCachedData: !syncStatus.isOperational && totalSampleBattles > 0,
    minSampleForFilters: MIN_RECOMMENDED_PREP_BATTLES,
    totalSampleBattles,
    filteredSampleBattles: teamComputed.totalBattles,
    hasSufficientPublicData,
    filters: {
      period,
      mode: modeFilter || 'all',
      map: mapFilter || 'all',
      availableModes,
      availableMaps,
    },
    summary: {
      analyzedBattles: teamComputed.totalBattles,
      squadBattles: teamComputed.squadBattles,
      wins: teamComputed.wins,
      losses: teamComputed.losses,
      draws: teamComputed.draws,
      winRate: teamComputed.winRate,
    },
    topModes: teamComputed.modeStats.slice(0, 8),
    topMaps: teamComputed.mapStats.slice(0, 10),
    topBrawlers: teamComputed.brawlerStats.slice(0, 12),
    authorizedRoster,
  };
}



