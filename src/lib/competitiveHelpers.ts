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
