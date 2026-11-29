import type { Match } from '../types/nxf';

export type MatchResultVisualState =
  | 'validated'
  | 'pending_validation'
  | 'completed'
  | 'live'
  | 'scheduled'
  | 'cancelled';

export interface MatchResultStateDescriptor {
  state: MatchResultVisualState;
  label: string;
  description: string;
  tone: 'success' | 'warning' | 'danger' | 'neutral';
}

/**
 * Diferencia explicitamente partidas encerradas, resultados pendentes de validação
 * e resultados validados a partir dos campos já persistidos em `matches` e na fila do tracker.
 */
export function classifyMatchResultState(
  match: Pick<
    Match,
    'status' | 'locked' | 'resultSource' | 'confirmedAt' | 'confirmedBy' | 'winnerTeamId' | 'nxfScore' | 'opponentScore'
  >,
  pendingCandidateCount = 0
): MatchResultStateDescriptor {
  if (match.status === 'cancelled') {
    return {
      state: 'cancelled',
      label: 'Cancelada',
      description: 'Confronto cancelado e excluído do cálculo.',
      tone: 'neutral',
    };
  }

  if (pendingCandidateCount > 0 && !match.locked) {
    return {
      state: 'pending_validation',
      label: 'Resultado pendente',
      description: `${pendingCandidateCount} sugestão(ões) do Match Tracker aguardando validação.`,
      tone: 'warning',
    };
  }

  if (match.status === 'completed') {
    const isTrackerValidated =
      match.resultSource === 'auto_tracker' || match.resultSource === 'hybrid';
    if (match.locked || Boolean(match.confirmedAt) || Boolean(match.confirmedBy) || isTrackerValidated) {
      return {
        state: 'validated',
        label: 'Resultado validado',
        description: isTrackerValidated
          ? 'Validado via Match Tracker oficial.'
          : 'Placar oficial confirmado e travado.',
        tone: 'success',
      };
    }

    if (match.winnerTeamId || (match.nxfScore ?? 0) !== (match.opponentScore ?? 0)) {
      return {
        state: 'completed',
        label: 'Partida encerrada',
        description: 'Encerrada com registro manual (etapa ainda aberta para revisão).',
        tone: 'neutral',
      };
    }

    return {
      state: 'pending_validation',
      label: 'Resultado pendente',
      description: 'Partida encerrada sem definição clara de vencedor.',
      tone: 'warning',
    };
  }

  if (match.status === 'live_manual') {
    return {
      state: 'live',
      label: 'Em andamento',
      description: 'Confronto ativo aguardando placar final.',
      tone: 'danger',
    };
  }

  return {
    state: 'scheduled',
    label: 'Agendada',
    description: 'Partida agendada sem placar registrado.',
    tone: 'neutral',
  };
}

export interface MatchNextActionDescriptor {
  actionType: 'enter_score' | 'review_validation' | 'view_public' | 'open_details';
  label: string;
  detail: string;
  resultStageLabel: string;
  isPublicValidated: boolean;
  canScoreManually: boolean;
}

/**
 * Determina o próximo passo autorizado para operar uma partida até o resultado público,
 * diferenciando resultado lançado, pendente de validação e validado (inclusive quando a Supercell está indisponível).
 */
export function resolveMatchNextAction(
  match: Pick<
    Match,
    | 'status'
    | 'locked'
    | 'isPublic'
    | 'resultSource'
    | 'confirmedAt'
    | 'confirmedBy'
    | 'winnerTeamId'
    | 'nxfScore'
    | 'opponentScore'
  >,
  pendingCandidateCount = 0,
  options?: {
    canManageCompetitive?: boolean;
    supercellOperational?: boolean;
  }
): MatchNextActionDescriptor {
  const canManage = Boolean(options?.canManageCompetitive);
  const supercellOk = options?.supercellOperational ?? true;
  const stateDesc = classifyMatchResultState(match, pendingCandidateCount);
  const isLocked = Boolean(match.locked);
  const isValidated = stateDesc.state === 'validated';
  const isPublicValidated = Boolean(match.isPublic) && (isValidated || stateDesc.state === 'completed');

  if (pendingCandidateCount > 0 && !isLocked && canManage) {
    return {
      actionType: 'review_validation',
      label: `Revisar resultado (${pendingCandidateCount})`,
      detail: 'Há correspondência pendente na fila de validação aguardando confirmação administrativa.',
      resultStageLabel: 'Pendente de validação',
      isPublicValidated: false,
      canScoreManually: true,
    };
  }

  if (isValidated) {
    return {
      actionType: match.isPublic ? 'view_public' : 'open_details',
      label: match.isPublic ? 'Consultar resultado público' : 'Consultar resultado validado',
      detail: match.isPublic
        ? 'Placar validado e visível no portal público (/competitivo).'
        : 'Placar validado no painel (partida marcada como privada).',
      resultStageLabel: 'Validado',
      isPublicValidated: Boolean(match.isPublic),
      canScoreManually: false,
    };
  }

  if (stateDesc.state === 'completed') {
    return {
      actionType: match.isPublic ? 'view_public' : 'open_details',
      label: match.isPublic ? 'Ver no portal público' : 'Abrir detalhes',
      detail: 'Resultado lançado manualmente. Trave a fase ou revise detalhes quando necessário.',
      resultStageLabel: 'Resultado lançado (manual)',
      isPublicValidated: Boolean(match.isPublic),
      canScoreManually: false,
    };
  }

  if (canManage && !isLocked && match.status !== 'cancelled') {
    const hasScore = (match.nxfScore ?? 0) > 0 || (match.opponentScore ?? 0) > 0;
    return {
      actionType: 'enter_score',
      label: hasScore ? 'Atualizar ou encerrar placar' : 'Lançar placar',
      detail: !supercellOk
        ? 'API Supercell indisponível — utilize o lançamento manual autorizado de jogos e placar.'
        : hasScore
          ? 'Resultado parcial lançado. Continue registrando os jogos ou encerre a série.'
          : 'Confronto agendado pronto para registro de jogos ou encerramento.',
      resultStageLabel: hasScore ? 'Resultado lançado (em andamento)' : 'Agendada',
      isPublicValidated: false,
      canScoreManually: true,
    };
  }

  return {
    actionType: 'open_details',
    label: 'Abrir detalhes',
    detail: stateDesc.description,
    resultStageLabel: stateDesc.label,
    isPublicValidated,
    canScoreManually: false,
  };
}

/**
 * Detecta tentativa de agendamento duplicado para a mesma equipe, título e janela de horário (±5 min),
 * prevenindo duplicidade em reenvios ou cliques repetidos.
 */
export function isDuplicateTrainingCandidate(
  existingTrainings: Array<{
    id: string;
    teamId: string;
    title: string;
    scheduledAtMs: number;
    status?: string;
  }>,
  candidate: {
    teamId: string;
    title: string;
    scheduledAtMs: number;
  }
): { duplicate: boolean; existingId: string | null } {
  const cleanTitle = candidate.title.trim().toLowerCase();
  const WINDOW_MS = 5 * 60 * 1000;

  for (const item of existingTrainings) {
    if (item.status === 'cancelled') continue;
    if (item.teamId !== candidate.teamId) continue;
    if (item.title.trim().toLowerCase() !== cleanTitle) continue;
    if (Math.abs(item.scheduledAtMs - candidate.scheduledAtMs) <= WINDOW_MS) {
      return { duplicate: true, existingId: item.id };
    }
  }

  return { duplicate: false, existingId: null };
}

