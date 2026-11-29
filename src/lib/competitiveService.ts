import { apiFetch } from './apiClient';
import type { BrawlSyncLog, MatchTrackerCandidate } from '../types/nxf';

export {
  classifyMatchResultState,
  resolveMatchNextAction,
  isDuplicateTrainingCandidate,
  type MatchNextActionDescriptor,
  type MatchResultStateDescriptor,
  type MatchResultVisualState,
} from './competitiveHelpers';

export type MatchTrackerCandidateItem = MatchTrackerCandidate;

export interface MatchTrackerStatusResponse {
  ok?: boolean;
  running: boolean;
  lastRunAtMs: number | null;
  lastStatus: string;
  lastError: string | null;
  lastPolledPlayers: number;
  lastNewBattles: number;
  lastAutoRegisteredGames: number;
  lastPendingConfirmations: number;
  pendingCandidates: MatchTrackerCandidate[];
  logs: BrawlSyncLog[];
}

export async function fetchMatchTrackerStatus(): Promise<MatchTrackerStatusResponse> {
  return apiFetch<MatchTrackerStatusResponse>('/api/match-tracker/status');
}
