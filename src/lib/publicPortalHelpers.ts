import type { Match, Training } from '../types/nxf';

export const PUBLIC_STATS_MIN_SAMPLE = 3;

export function toEpochMs(value: unknown): number {
  if (!value) return 0;
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (value instanceof Date) {
    const ms = value.getTime();
    return Number.isNaN(ms) ? 0 : ms;
  }
  if (typeof value === 'string') {
    const parsed = Date.parse(value);
    return Number.isNaN(parsed) ? 0 : parsed;
  }
  if (typeof value === 'object') {
    if (
      'toMillis' in value &&
      typeof (value as { toMillis?: unknown }).toMillis === 'function'
    ) {
      return (value as { toMillis: () => number }).toMillis();
    }
    if (
      'toDate' in value &&
      typeof (value as { toDate?: unknown }).toDate === 'function'
    ) {
      return (value as { toDate: () => Date }).toDate().getTime();
    }
    if (
      'seconds' in value &&
      typeof (value as { seconds?: unknown }).seconds === 'number'
    ) {
      return (value as { seconds: number }).seconds * 1000;
    }
  }
  return 0;
}

export function formatPtBrDateTime(value: unknown): {
  dateLabel: string;
  timeLabel: string;
  fullLabel: string;
} {
  const ms = toEpochMs(value);
  if (!ms) {
    return {
      dateLabel: 'Data a definir',
      timeLabel: 'Horário a definir',
      fullLabel: 'Data a definir',
    };
  }
  const d = new Date(ms);
  const dateLabel = d.toLocaleDateString('pt-BR', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  });
  const timeLabel = d.toLocaleTimeString('pt-BR', {
    hour: '2-digit',
    minute: '2-digit',
  });
  return {
    dateLabel,
    timeLabel,
    fullLabel: `${dateLabel} às ${timeLabel}`,
  };
}

/**
 * Valida URL pública para links externos (transmissões, redes sociais).
 * Aceita apenas http:// e https://, bloqueando esquemas inseguros (javascript:, data:, etc.).
 */
export function isValidPublicHttpUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 1000) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return null;
    }
    if (!parsed.hostname || parsed.hostname.includes(' ')) {
      return null;
    }
    return parsed.toString();
  } catch {
    return null;
  }
}

export function isPubliclyVisibleMatch(
  match: Partial<Match> | null | undefined
): match is Match {
  if (!match || !match.id) return false;
  return match.isPublic === true && match.status !== 'cancelled';
}

export function isValidatedPublicResult(
  match: Partial<Match> | null | undefined
): match is Match {
  return isPubliclyVisibleMatch(match) && match.status === 'completed';
}

/**
 * Seleciona o próximo confronto público para destaque na Home.
 * Prioriza confronto público em andamento (live_manual) ou o próximo confronto agendado.
 */
export function selectNextPublicMatch(
  matches: Match[],
  nowMs = Date.now()
): Match | null {
  const publicMatches = matches.filter((m) => isPubliclyVisibleMatch(m));
  const live = publicMatches
    .filter((m) => m.status === 'live_manual')
    .sort((a, b) => toEpochMs(a.scheduledAt) - toEpochMs(b.scheduledAt));
  if (live.length > 0) return live[0];

  const scheduled = publicMatches
    .filter((m) => m.status === 'scheduled')
    .sort((a, b) => toEpochMs(a.scheduledAt) - toEpochMs(b.scheduledAt));
  if (scheduled.length === 0) return null;

  const graceCutoff = nowMs - 2 * 3600 * 1000;
  const upcoming = scheduled.filter((m) => toEpochMs(m.scheduledAt) >= graceCutoff);
  return upcoming[0] || scheduled[0];
}

/**
 * Seleciona o resultado oficial validado mais recente entre partidas públicas encerradas.
 * Ordena pela confirmação oficial (confirmedAt), depois updatedAt e scheduledAt.
 */
export function selectLatestValidatedResult(matches: Match[]): Match | null {
  const validated = matches.filter((m) => isValidatedPublicResult(m));
  if (validated.length === 0) return null;
  validated.sort((a, b) => {
    const tb =
      toEpochMs(b.confirmedAt) || toEpochMs(b.updatedAt) || toEpochMs(b.scheduledAt);
    const ta =
      toEpochMs(a.confirmedAt) || toEpochMs(a.updatedAt) || toEpochMs(a.scheduledAt);
    return tb - ta;
  });
  return validated[0];
}

/**
 * Rótulo dinâmico do link de recrutamento na Home pública:
 * quando não há vagas abertas, utiliza exatamente "Recrutamento".
 */
export function getRecruitmentCtaLabel(openVacanciesCount: number): string {
  return openVacanciesCount > 0 ? 'Vagas abertas' : 'Recrutamento';
}

export interface PublicMatchViewModel {
  id: string;
  teamAName: string;
  teamBName: string;
  teamAId?: string;
  teamBId?: string;
  tournamentName: string;
  stageLabel: string | null;
  format: Match['format'];
  dateLabel: string;
  timeLabel: string;
  fullDateLabel: string;
  status: Match['status'];
  statusLabel: string;
  isFinalValidated: boolean;
  showScore: boolean;
  scoreA: number;
  scoreB: number;
  resultOriginLabel: string;
  confirmedAtLabel: string | null;
  streamUrl: string | null;
}

const STAGE_LABEL_MAP: Record<string, string> = {
  groups: 'Fase de Grupos',
  playoffs: 'Playoffs',
  final: 'Grande Final',
  standalone: 'Confronto Oficial',
};

/**
 * Monta projeção pública segura de uma partida, omitindo campos internos
 * (enteredBy, confirmedBy, rascunhos privados, pendências de validação e notas internas).
 */
export function buildPublicMatchViewModel(match: Match): PublicMatchViewModel {
  const dt = formatPtBrDateTime(match.scheduledAt);
  const isFinalValidated = match.status === 'completed';
  const showScore = match.status === 'completed' || match.status === 'live_manual';

  let statusLabel = 'Agendada';
  if (match.status === 'completed') statusLabel = 'Resultado validado';
  else if (match.status === 'live_manual') statusLabel = 'Em andamento (parcial)';
  else if (match.status === 'cancelled') statusLabel = 'Cancelada';

  let resultOriginLabel = 'Resultado oficial NXF';
  if (match.resultSource === 'auto_tracker') {
    resultOriginLabel = 'Resultado oficial NXF · Validado via Battlelog';
  } else if (match.resultSource === 'hybrid') {
    resultOriginLabel = 'Resultado oficial NXF · Validação híbrida';
  } else if (isFinalValidated) {
    resultOriginLabel = 'Resultado oficial NXF · Validado pela organização';
  }

  let stageLabel: string | null = null;
  if (match.stage === 'groups' && match.groupName) {
    stageLabel = `Grupo ${match.groupName}${match.round ? ` · Rodada ${match.round}` : ''}`;
  } else if (match.stage === 'playoffs' && match.bracketSlot) {
    stageLabel = `Playoffs · ${match.bracketSlot}`;
  } else if (match.stage && STAGE_LABEL_MAP[match.stage]) {
    stageLabel = STAGE_LABEL_MAP[match.stage];
  }

  const confirmedMs = toEpochMs(match.confirmedAt);

  return {
    id: match.id,
    teamAName: match.teamAName || match.teamName || 'NXF eSports',
    teamBName: match.teamBName || match.opponentName || 'Adversário',
    teamAId: match.teamAId || match.teamId,
    teamBId: match.teamBId,
    tournamentName: match.tournamentName || 'Confronto oficial NXF',
    stageLabel,
    format: match.format,
    dateLabel: dt.dateLabel,
    timeLabel: dt.timeLabel,
    fullDateLabel: dt.fullLabel,
    status: match.status,
    statusLabel,
    isFinalValidated,
    showScore,
    scoreA: Number(match.nxfScore ?? 0),
    scoreB: Number(match.opponentScore ?? 0),
    resultOriginLabel,
    confirmedAtLabel: confirmedMs ? formatPtBrDateTime(confirmedMs).fullLabel : null,
    streamUrl: isValidPublicHttpUrl(match.streamUrl),
  };
}

/**
 * Seleciona o próximo treino futuro da(s) equipe(s) vinculada(s) ao integrante.
 */
export function selectMemberNextTraining(
  trainings: Training[],
  memberTeamIds: string[],
  nowMs = Date.now()
): Training | null {
  if (!Array.isArray(memberTeamIds) || memberTeamIds.length === 0) return null;
  const teamSet = new Set(memberTeamIds);
  const cutoff = nowMs - 2 * 3600 * 1000;

  const eligible = trainings
    .filter(
      (tr) =>
        teamSet.has(tr.teamId) &&
        tr.status !== 'completed' &&
        tr.status !== 'cancelled' &&
        toEpochMs(tr.scheduledAt) >= cutoff
    )
    .sort((a, b) => toEpochMs(a.scheduledAt) - toEpochMs(b.scheduledAt));

  return eligible[0] || null;
}

/**
 * Seleciona a próxima partida da(s) equipe(s) vinculada(s) ao integrante.
 */
export function selectMemberNextMatch(
  matches: Match[],
  memberTeamIds: string[],
  nowMs = Date.now()
): Match | null {
  if (!Array.isArray(memberTeamIds) || memberTeamIds.length === 0) return null;
  const teamSet = new Set(memberTeamIds);
  const belongs = (m: Match) =>
    teamSet.has(m.teamId) ||
    Boolean(m.teamAId && teamSet.has(m.teamAId)) ||
    Boolean(m.teamBId && teamSet.has(m.teamBId));

  const teamMatches = matches.filter(
    (m) => belongs(m) && (m.status === 'live_manual' || m.status === 'scheduled')
  );
  if (teamMatches.length === 0) return null;

  const live = teamMatches
    .filter((m) => m.status === 'live_manual')
    .sort((a, b) => toEpochMs(a.scheduledAt) - toEpochMs(b.scheduledAt));
  if (live.length > 0) return live[0];

  const cutoff = nowMs - 2 * 3600 * 1000;
  const scheduled = teamMatches
    .filter((m) => m.status === 'scheduled')
    .sort((a, b) => toEpochMs(a.scheduledAt) - toEpochMs(b.scheduledAt));
  const upcoming = scheduled.filter((m) => toEpochMs(m.scheduledAt) >= cutoff);
  return upcoming[0] || scheduled[0] || null;
}
