import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import {
  AlertTriangle,
  Award,
  CalendarClock,
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  Eye,
  Lock,
  Plus,
  RefreshCw,
  Search,
  Trophy,
  X,
} from 'lucide-react';
import {
  addDoc,
  collection,
  doc,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  Timestamp,
  updateDoc,
} from 'firebase/firestore';
import { db } from '../../lib/firebase';
import { apiFetch } from '../../lib/apiClient';
import { useAuth } from '../../context/AuthContext';
import { formatFirestoreDate } from '../../lib/permissions';
import {
  classifyMatchResultState,
  fetchMatchTrackerStatus,
  resolveMatchNextAction,
  type MatchTrackerStatusResponse,
} from '../../lib/competitiveService';
import {
  EmptyState,
  ErrorState,
  LoadingSkeleton,
} from '../../components/common/StateViews';
import {
  AdminFeedbackBanner,
  AdminPageHeader,
  AdminTabs,
  BrawlPipelinePanel,
} from '../../components/common/AdminUi';
import { ClubHubPanel } from '../../components/competitive/ClubHubPanel';
import type {
  AdditionalTiebreakerPolicy,
  BrawlerStatSummary,
  BrawlSyncLog,
  MapStatSummary,
  Match,
  MatchFormat,
  MatchTrackerCandidate,
  ModeStatSummary,
  PlayerAnalytics,
  PlayoffBracketPairing,
  Team,
  TeamAnalytics,
  Tournament,
  TournamentParticipant,
} from '../../types/nxf';

type ActiveTab = 'tournaments' | 'matches' | 'validation' | 'intelligence';
type CreateStep = 1 | 2 | 3 | 4;
type MatchFilter = 'all' | 'active' | 'pending' | 'completed' | 'standalone';

interface AnalyticsSummaryResponse {
  orgBrawlers: BrawlerStatSummary[];
  orgMaps: MapStatSummary[];
  orgModes: ModeStatSummary[];
  players: PlayerAnalytics[];
  teams: TeamAnalytics[];
  syncLogs: BrawlSyncLog[];
}

interface PlayerLookupResponse {
  ok: boolean;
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
  error?: string;
}

const STAGE_LABELS: Record<string, string> = {
  registration: 'Inscrições',
  groups: 'Fase de Grupos',
  playoffs: 'Playoffs',
  final: 'Grande Final',
  completed: 'Encerrado',
};

const CREATE_STEPS: Array<{ id: CreateStep; title: string; subtitle: string }> = [
  { id: 1, title: 'Formato e regras', subtitle: 'Nome, grupos, MD3/MD5/MD7 e desempate' },
  { id: 2, title: 'Participantes', subtitle: 'Equipes NXF e convidadas com Brawl Tags' },
  { id: 3, title: 'Calendário', subtitle: 'Datas previstas de início e encerramento' },
  { id: 4, title: 'Revisão', subtitle: 'Conferência final antes da criação' },
];

function getNextStageHint(tournament: Tournament): {
  title: string;
  detail: string;
  actionLabel: string | null;
} {
  const stage = tournament.currentStage || 'registration';
  if (stage === 'registration') {
    return {
      title: 'Gerar fase de grupos',
      detail: 'Distribui os participantes nos grupos configurados e cria os confrontos em turno único.',
      actionLabel: `Gerar Grupos e Confrontos ${tournament.rules?.groupMatchFormat ?? 'MD3'}`,
    };
  }
  if (stage === 'groups') {
    const needsCustom = (tournament.groups?.length || 0) > 2;
    return {
      title: 'Concluir grupos e avançar para playoffs',
      detail: needsCustom
        ? 'Confirme o chaveamento administrativo abaixo e avance para travar a fase de grupos.'
        : 'Finalize os confrontos dos grupos, confira a classificação e gere os playoffs.',
      actionLabel: `Encerrar Grupos e Gerar Playoffs ${tournament.rules?.playoffMatchFormat ?? 'MD5'}`,
    };
  }
  if (stage === 'playoffs') {
    return {
      title: 'Avançar para a Grande Final',
      detail: 'Encerre todas as séries de playoffs para travar a chave e gerar a Grande Final.',
      actionLabel: `Gerar Grande Final ${tournament.rules?.finalMatchFormat ?? 'MD5'}`,
    };
  }
  if (stage === 'final') {
    return {
      title: 'Consagrar campeão oficial',
      detail: 'Com a Grande Final decidida, encerre o campeonato e registre o campeão oficial.',
      actionLabel: 'Consagrar Campeão e Encerrar',
    };
  }
  return {
    title: 'Campeonato concluído',
    detail: tournament.championTeamName
      ? `Campeão oficial registrado: ${tournament.championTeamName}.`
      : 'Todas as etapas do torneio foram encerradas e travadas.',
    actionLabel: null,
  };
}

export function CompetitiveAdminPage() {
  const { firebaseUser, capabilities } = useAuth();
  const [searchParams, setSearchParams] = useSearchParams();

  const rawTab = searchParams.get('tab');
  const activeTab: ActiveTab =
    rawTab === 'matches' ||
    rawTab === 'validation' ||
    rawTab === 'intelligence' ||
    rawTab === 'tournaments'
      ? rawTab
      : rawTab === 'tracker'
        ? 'validation'
        : 'tournaments';

  const setActiveTab = (tab: ActiveTab, matchId?: string) => {
    const next: Record<string, string> = { tab };
    if (matchId) next.match = matchId;
    setSearchParams(next, { replace: true });
  };

  const focusedMatchParam = searchParams.get('match') || '';

  const [teams, setTeams] = useState<Team[]>([]);
  const [tournaments, setTournaments] = useState<Tournament[]>([]);
  const [matches, setMatches] = useState<Match[]>([]);
  const [selectedTournamentId, setSelectedTournamentId] = useState<string>('');

  // Criação de campeonato estruturada em 4 etapas
  const [createStep, setCreateStep] = useState<CreateStep>(1);
  const [tName, setTName] = useState('');
  const [tDesc, setTDesc] = useState('');
  const [tGroupCount, setTGroupCount] = useState(2);
  const [tTeamsPerGroup, setTTeamsPerGroup] = useState(4);
  const [tGroupFormat, setTGroupFormat] = useState<MatchFormat>('MD3');
  const [tPlayoffFormat, setTPlayoffFormat] = useState<MatchFormat>('MD5');
  const [tFinalFormat, setTFinalFormat] = useState<MatchFormat>('MD5');
  const [tTiebreaker, setTTiebreaker] = useState<AdditionalTiebreakerPolicy>('none');
  const [tResultMode, setTResultMode] = useState<'hybrid_tracker' | 'manual_only'>('hybrid_tracker');
  const [tStartDate, setTStartDate] = useState('');
  const [tEndDate, setTEndDate] = useState('');
  const [selectedParticipantIds, setSelectedParticipantIds] = useState<string[]>([]);
  const [guestTeamName, setGuestTeamName] = useState('');
  const [guestTeamTags, setGuestTeamTags] = useState('');
  const [guestParticipants, setGuestParticipants] = useState<TournamentParticipant[]>([]);

  // Chaveamento administrativo para >2 grupos
  const [customBracket, setCustomBracket] = useState<PlayoffBracketPairing[]>([
    { slot: 'QF1', label: 'Quartas 1', teamAKey: 'A:1', teamBKey: 'B:2', format: 'MD5' },
    { slot: 'QF2', label: 'Quartas 2', teamAKey: 'B:1', teamBKey: 'A:2', format: 'MD5' },
    { slot: 'QF3', label: 'Quartas 3', teamAKey: 'C:1', teamBKey: 'D:2', format: 'MD5' },
    { slot: 'QF4', label: 'Quartas 4', teamAKey: 'D:1', teamBKey: 'C:2', format: 'MD5' },
  ]);

  // Resolução manual de empate por grupo
  const [manualTieOrderByGroup, setManualTieOrderByGroup] = useState<Record<string, string[]>>({});

  // Partida avulsa + filtro da aba Partidas + detalhe expansível
  const [matchFilter, setMatchFilter] = useState<MatchFilter>('all');
  const [showStandaloneMatchForm, setShowStandaloneMatchForm] = useState(false);
  const [selectedMatchId, setSelectedMatchId] = useState<string | null>(null);
  const [pipelineRefreshSignal, setPipelineRefreshSignal] = useState(0);
  const [mTeamId, setMTeamId] = useState('');
  const [mOpponent, setMOpponent] = useState('');
  const [mTournamentName, setMTournamentName] = useState('');
  const [mFormat, setMFormat] = useState<MatchFormat>('MD5');
  const [mDate, setMDate] = useState('');

  // Fila de validação (NXF Match Tracker) com estados explícitos loading / ready / error
  const [trackerQueryState, setTrackerQueryState] = useState<
    | { status: 'loading' }
    | { status: 'ready'; data: MatchTrackerStatusResponse }
    | { status: 'error'; message: string }
    | { status: 'forbidden' }
  >({ status: 'loading' });
  const [trackerBusy, setTrackerBusy] = useState(false);

  // Inteligência Brawl Stars com estados explícitos
  const [analyticsState, setAnalyticsState] = useState<
    | { status: 'loading' }
    | { status: 'ready'; data: AnalyticsSummaryResponse }
    | { status: 'error'; message: string }
  >({ status: 'loading' });
  const [lookupTag, setLookupTag] = useState('');
  const [lookupResult, setLookupResult] = useState<PlayerLookupResponse['player'] | null>(null);
  const [intelBusy, setIntelBusy] = useState(false);
  const [supercellOperational, setSupercellOperational] = useState<boolean>(true);

  // Estado geral de ações
  const [actionBusy, setActionBusy] = useState(false);
  const [feedback, setFeedback] = useState('');
  const [errorMsg, setErrorMsg] = useState('');

  useEffect(() => {
    const u1 = onSnapshot(
      collection(db, 'teams'),
      (s) => {
        const list = s.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<Team, 'id'>) }));
        setTeams(list);
        if (!mTeamId && list.length > 0) setMTeamId(list[0].id);
      },
      () => {}
    );
    const u2 = onSnapshot(
      collection(db, 'tournaments'),
      (s) => {
        const list = s.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<Tournament, 'id'>) }));
        setTournaments(list);
        if (!selectedTournamentId && list.length > 0) {
          const activeFirst = list.find((t) => t.currentStage !== 'completed') || list[0];
          setSelectedTournamentId(activeFirst.id);
        }
      },
      () => {}
    );
    const u3 = onSnapshot(
      query(collection(db, 'matches'), orderBy('scheduledAt', 'desc')),
      (s) => setMatches(s.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<Match, 'id'>) }))),
      () => {}
    );
    return () => {
      u1();
      u2();
      u3();
    };
  }, [mTeamId, selectedTournamentId]);

  const loadTrackerStatus = useCallback(async () => {
    if (!capabilities.canManageCompetitive) {
      setTrackerQueryState({ status: 'forbidden' });
      return;
    }
    setTrackerQueryState({ status: 'loading' });
    try {
      const res = await fetchMatchTrackerStatus();
      setTrackerQueryState({ status: 'ready', data: res });
    } catch (err) {
      setTrackerQueryState({
        status: 'error',
        message:
          err instanceof Error
            ? err.message
            : 'Falha ao consultar a fila de validação no servidor.',
      });
    }
  }, [capabilities.canManageCompetitive]);

  const loadAnalytics = useCallback(async () => {
    setAnalyticsState({ status: 'loading' });
    try {
      const res = await apiFetch<AnalyticsSummaryResponse>('/api/brawl/analytics');
      setAnalyticsState({ status: 'ready', data: res });
    } catch (err) {
      setAnalyticsState({
        status: 'error',
        message:
          err instanceof Error
            ? err.message
            : 'Não foi possível carregar os dados de Inteligência Brawl.',
      });
    }
  }, []);

  // Carrega a fila autorizada no mount (para diferenciar estado de partidas e badge da aba)
  useEffect(() => {
    if (firebaseUser && capabilities.canManageCompetitive) {
      void loadTrackerStatus();
    } else {
      setTrackerQueryState({ status: 'forbidden' });
    }
  }, [firebaseUser, capabilities.canManageCompetitive, loadTrackerStatus]);

  // Consulta estado da Supercell para informar claramente quando o fluxo manual é a via principal
  useEffect(() => {
    if (!firebaseUser) return;
    let active = true;
    apiFetch<{ ok?: boolean; isOperational?: boolean }>('/api/brawl/status')
      .then((res) => {
        if (active && typeof res.isOperational === 'boolean') {
          setSupercellOperational(res.isOperational);
        }
      })
      .catch(() => {
        if (active) setSupercellOperational(false);
      });
    return () => {
      active = false;
    };
  }, [firebaseUser, pipelineRefreshSignal]);

  // Deep-link ?match=<id> vindo da Visão Geral ou Central do Clube
  useEffect(() => {
    if (!focusedMatchParam) return;
    if (activeTab === 'matches') {
      setMatchFilter('all');
      setSelectedMatchId(focusedMatchParam);
      setTimeout(() => {
        const el = document.getElementById(`match-card-${focusedMatchParam}`);
        if (el) el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }, 120);
    } else if (activeTab === 'validation') {
      setTimeout(() => {
        const el = document.getElementById(`validation-match-${focusedMatchParam}`);
        if (el) el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }, 120);
    }
  }, [activeTab, focusedMatchParam, matches.length]);

  useEffect(() => {
    if (activeTab === 'validation' && capabilities.canManageCompetitive) {
      void loadTrackerStatus();
    }
    if (activeTab === 'intelligence') {
      void loadAnalytics();
    }
  }, [activeTab, capabilities.canManageCompetitive, loadTrackerStatus, loadAnalytics]);

  const trackerStatus = trackerQueryState.status === 'ready' ? trackerQueryState.data : null;

  const pendingByMatchId = useMemo(() => {
    const map = new Map<string, number>();
    if (!trackerStatus) return map;
    for (const cand of trackerStatus.pendingCandidates) {
      if (cand.matchId) {
        map.set(cand.matchId, (map.get(cand.matchId) || 0) + 1);
      }
    }
    return map;
  }, [trackerStatus]);

  const selectedTournament = useMemo(
    () => tournaments.find((t) => t.id === selectedTournamentId) || tournaments[0] || null,
    [tournaments, selectedTournamentId]
  );

  const selectedTournamentMatches = useMemo(() => {
    if (!selectedTournament) return [];
    return matches
      .filter((m) => m.tournamentId === selectedTournament.id)
      .sort((a, b) => (a.round || 0) - (b.round || 0));
  }, [matches, selectedTournament]);

  const filteredMatches = useMemo(() => {
    return matches.filter((m) => {
      const stateInfo = classifyMatchResultState(m, pendingByMatchId.get(m.id) || 0);
      if (matchFilter === 'standalone') {
        return !m.tournamentId || m.stage === 'standalone';
      }
      if (matchFilter === 'active') {
        return stateInfo.state === 'live' || stateInfo.state === 'scheduled';
      }
      if (matchFilter === 'pending') {
        return stateInfo.state === 'pending_validation';
      }
      if (matchFilter === 'completed') {
        return stateInfo.state === 'completed' || stateInfo.state === 'validated';
      }
      return true;
    });
  }, [matches, matchFilter, pendingByMatchId]);

  const toggleParticipantTeam = (teamId: string) => {
    setSelectedParticipantIds((prev) =>
      prev.includes(teamId) ? prev.filter((id) => id !== teamId) : [...prev, teamId]
    );
  };

  const handleAddGuestParticipant = () => {
    const cleanName = guestTeamName.trim();
    if (cleanName.length < 2) return;
    const id = `ext_${cleanName
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .slice(0, 24)}_${guestParticipants.length + 1}`;
    const tags = guestTeamTags
      .split(/[,;\s]+/)
      .map((t) => t.trim().toUpperCase())
      .filter((t) => t.length >= 3);
    setGuestParticipants((prev) => [
      ...prev,
      { teamId: id, teamName: cleanName, playerTags: tags },
    ]);
    setGuestTeamName('');
    setGuestTeamTags('');
  };

  const handleCreateTournament = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!tName.trim()) {
      setErrorMsg('Informe o nome do campeonato na etapa Formato e regras.');
      setCreateStep(1);
      return;
    }
    setActionBusy(true);
    setErrorMsg('');
    setFeedback('');

    const participants: TournamentParticipant[] = [
      ...selectedParticipantIds.map((tid) => {
        const found = teams.find((t) => t.id === tid);
        return {
          teamId: tid,
          teamName: found?.name || tid,
          playerTags: [],
        };
      }),
      ...guestParticipants,
    ];

    try {
      const res = await apiFetch<{ ok: boolean; id: string }>('/api/tournaments', {
        method: 'POST',
        body: {
          name: tName.trim(),
          description: tDesc.trim(),
          startDateIso: tStartDate ? new Date(tStartDate).toISOString() : undefined,
          endDateIso: tEndDate ? new Date(tEndDate).toISOString() : undefined,
          isPublic: true,
          registrationOpen: true,
          participants,
          rules: {
            initialStage: 'groups',
            groupCount: tGroupCount,
            teamsPerGroup: tTeamsPerGroup,
            groupRoundFormat: 'single_round_robin',
            groupMatchFormat: tGroupFormat,
            playoffMatchFormat: tPlayoffFormat,
            finalMatchFormat: tFinalFormat,
            winPoints: 3,
            lossPoints: 0,
            qualifiersPerGroup: 2,
            additionalTiebreaker: tTiebreaker,
            resultMode: tResultMode,
          },
        },
      });
      setSelectedTournamentId(res.id);
      setTName('');
      setTDesc('');
      setTStartDate('');
      setTEndDate('');
      setSelectedParticipantIds([]);
      setGuestParticipants([]);
      setCreateStep(1);
      setFeedback('Campeonato criado no backend com o regulamento NXF configurado.');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Falha ao criar campeonato.');
    } finally {
      setActionBusy(false);
    }
  };

  const handleGenerateGroups = async (tournamentId: string) => {
    setActionBusy(true);
    setErrorMsg('');
    setFeedback('');
    try {
      const res = await apiFetch<{ ok: boolean; groupsCount: number; matchesCreated: number }>(
        `/api/tournaments/${tournamentId}/generate-groups`,
        { method: 'POST', body: {} }
      );
      setFeedback(
        `Fase de grupos gerada: ${res.groupsCount} grupo(s) e ${res.matchesCreated} confronto(s) em turno único.`
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Erro ao gerar fase de grupos.');
    } finally {
      setActionBusy(false);
    }
  };

  const handleRecalculateStandings = async (tournamentId: string) => {
    setActionBusy(true);
    setErrorMsg('');
    setFeedback('');
    try {
      const res = await apiFetch<{ ok: boolean; hasUnresolvedTies: boolean }>(
        `/api/tournaments/${tournamentId}/recalculate-standings`,
        { method: 'POST' }
      );
      setFeedback(
        res.hasUnresolvedTies
          ? 'Classificação recalculada. Atenção: há empate persistente aguardando decisão administrativa.'
          : 'Classificação recalculada oficialmente no backend.'
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Erro ao recalcular tabela.');
    } finally {
      setActionBusy(false);
    }
  };

  const handleSaveManualTiebreak = async (
    tournamentId: string,
    groupName: string,
    orderedIds: string[]
  ) => {
    setActionBusy(true);
    setErrorMsg('');
    setFeedback('');
    try {
      await apiFetch(`/api/tournaments/${tournamentId}/configure`, {
        method: 'POST',
        body: {
          manualTieBreakByGroup: {
            [groupName]: orderedIds,
          },
        },
      });
      setFeedback(
        `Desempate administrativo registrado para o Grupo ${groupName} e tabela recalculada.`
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Erro ao registrar desempate.');
    } finally {
      setActionBusy(false);
    }
  };

  const handleAdvanceStage = async (tournament: Tournament) => {
    setActionBusy(true);
    setErrorMsg('');
    setFeedback('');
    try {
      const needsCustomBracket =
        tournament.currentStage === 'groups' && (tournament.groups?.length || 0) > 2;
      const res = await apiFetch<{
        ok: boolean;
        nextStage: string;
        createdMatchesCount: number;
        championTeamName?: string;
      }>(`/api/tournaments/${tournament.id}/advance`, {
        method: 'POST',
        body: needsCustomBracket ? { playoffBracketConfig: customBracket } : {},
      });
      setFeedback(
        res.championTeamName
          ? `Campeonato encerrado! Campeão oficial: ${res.championTeamName}.`
          : `Fase avançada para ${STAGE_LABELS[res.nextStage] || res.nextStage} (${res.createdMatchesCount} confronto(s) gerado(s)). Fase anterior travada.`
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Não foi possível avançar a fase.');
    } finally {
      setActionBusy(false);
    }
  };

  const handleRecordGame = async (match: Match, winnerSide: 'teamA' | 'teamB') => {
    setActionBusy(true);
    setErrorMsg('');
    setFeedback('');
    try {
      const res = await apiFetch<{
        ok: boolean;
        teamAScore: number;
        teamBScore: number;
        status: string;
      }>(`/api/matches/${match.id}/result`, {
        method: 'POST',
        body: {
          game: { winnerSide },
        },
      });
      setFeedback(
        `Placar atualizado (${match.teamAName || match.teamName} ${res.teamAScore} × ${
          res.teamBScore
        } ${match.teamBName || match.opponentName})${
          res.status === 'completed' ? ' — Confronto encerrado e classificação atualizada.' : ''
        }.`
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Falha ao atualizar placar.');
    } finally {
      setActionBusy(false);
    }
  };

  const handleAdjustScore = async (
    match: Match,
    side: 'teamA' | 'teamB',
    delta: -1 | 1
  ) => {
    setActionBusy(true);
    setErrorMsg('');
    setFeedback('');
    const currentA = match.nxfScore ?? 0;
    const currentB = match.opponentScore ?? 0;
    const nextA = side === 'teamA' ? Math.max(0, currentA + delta) : currentA;
    const nextB = side === 'teamB' ? Math.max(0, currentB + delta) : currentB;
    try {
      const res = await apiFetch<{
        ok: boolean;
        teamAScore: number;
        teamBScore: number;
      }>(`/api/matches/${match.id}/result`, {
        method: 'POST',
        body: {
          teamAScore: nextA,
          teamBScore: nextB,
          finalize: false,
        },
      });
      setFeedback(
        `Placar corrigido para ${match.teamAName || match.teamName} ${res.teamAScore} × ${
          res.teamBScore
        } ${match.teamBName || match.opponentName}.`
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Falha ao corrigir placar.');
    } finally {
      setActionBusy(false);
    }
  };

  const handleFinalizeMatch = async (match: Match) => {
    setActionBusy(true);
    setErrorMsg('');
    setFeedback('');
    try {
      await apiFetch(`/api/matches/${match.id}/result`, {
        method: 'POST',
        body: {
          teamAScore: match.nxfScore ?? 0,
          teamBScore: match.opponentScore ?? 0,
          finalize: true,
        },
      });
      setFeedback('Série encerrada e confirmada no servidor.');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Não foi possível encerrar a série.');
    } finally {
      setActionBusy(false);
    }
  };

  const handleCancelStandaloneMatch = async (match: Match) => {
    setActionBusy(true);
    setErrorMsg('');
    setFeedback('');
    try {
      await updateDoc(doc(db, 'matches', match.id), {
        status: 'cancelled',
        updatedAt: serverTimestamp(),
      });
      setFeedback(
        `Partida ${match.teamAName || match.teamName} × ${
          match.teamBName || match.opponentName
        } cancelada.`
      );
    } catch (err) {
      console.error('Erro ao cancelar partida:', err);
      setErrorMsg('Não foi possível cancelar esta partida. Verifique suas permissões.');
    } finally {
      setActionBusy(false);
    }
  };

  const handleCreateStandaloneMatch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!firebaseUser || !mTeamId || !mOpponent.trim() || !mDate) return;
    const teamObj = teams.find((t) => t.id === mTeamId);
    try {
      await addDoc(collection(db, 'matches'), {
        teamId: mTeamId,
        teamName: teamObj?.name || mTeamId,
        tournamentName: mTournamentName.trim().slice(0, 100),
        opponentName: mOpponent.trim().slice(0, 60),
        stage: 'standalone',
        format: mFormat,
        scheduledAt: Timestamp.fromDate(new Date(mDate)),
        status: 'scheduled',
        nxfScore: 0,
        opponentScore: 0,
        locked: false,
        resultSource: 'manual',
        isPublic: true,
        enteredBy: firebaseUser.uid,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      setMOpponent('');
      setMTournamentName('');
      setFeedback('Partida avulsa agendada com sucesso.');
    } catch (err) {
      console.error('Erro ao agendar partida avulsa:', err);
      setErrorMsg('Não foi possível agendar a partida. Verifique suas permissões.');
    }
  };

  const handleRunTracker = async () => {
    setTrackerBusy(true);
    setErrorMsg('');
    setFeedback('');
    try {
      const res = await apiFetch<{
        ok: boolean;
        skipped?: boolean;
        reason?: string;
        polledPlayers: number;
        newBattles: number;
        autoRegisteredGames: number;
        pendingConfirmations: number;
        error?: string | null;
      }>('/api/match-tracker/run', { method: 'POST' });
      await loadTrackerStatus();
      if (res.skipped) {
        setFeedback(
          `Match Tracker não executado: ${res.error || res.reason || 'sem torneios ativos'}.`
        );
      } else {
        setFeedback(
          `Match Tracker concluído: ${res.polledPlayers} jogador(es) verificado(s), ${res.newBattles} nova(s) batalha(s), ${res.autoRegisteredGames} jogo(s) registrado(s) automaticamente e ${res.pendingConfirmations} enviado(s) para revisão.`
        );
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Falha ao executar NXF Match Tracker.');
    } finally {
      setTrackerBusy(false);
    }
  };

  const handleResolveCandidate = async (
    candidate: MatchTrackerCandidate,
    decision: 'approve' | 'reject',
    winnerSideOverride?: 'teamA' | 'teamB'
  ) => {
    setTrackerBusy(true);
    setErrorMsg('');
    setFeedback('');
    try {
      await apiFetch(`/api/match-tracker/candidates/${candidate.id}/resolve`, {
        method: 'POST',
        body: { decision, winnerSideOverride },
      });
      await loadTrackerStatus();
      setFeedback(
        decision === 'approve'
          ? `Batalha confirmada para ${candidate.teamAName} × ${candidate.teamBName}. Placar e tabela atualizados.`
          : 'Batalha descartada da fila de confirmação.'
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Erro ao processar item da fila.');
    } finally {
      setTrackerBusy(false);
    }
  };

  const handleLookupPlayer = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!lookupTag.trim()) return;
    setIntelBusy(true);
    setErrorMsg('');
    setLookupResult(null);
    try {
      const encoded = encodeURIComponent(lookupTag.trim());
      const res = await apiFetch<PlayerLookupResponse>(`/api/brawl/player/${encoded}`);
      if (res.ok && res.player) {
        setLookupResult(res.player);
      } else {
        setErrorMsg(res.error || 'Tag não encontrada.');
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Falha ao consultar Tag na API oficial.');
    } finally {
      setIntelBusy(false);
    }
  };

  const handleSyncBrawlNow = async () => {
    setIntelBusy(true);
    setErrorMsg('');
    setFeedback('');
    try {
      const res = await apiFetch<{
        ok: boolean;
        syncedCount: number;
        newBattlesCount?: number;
        errorCount: number;
        error?: string | null;
      }>('/api/brawl/sync', { method: 'POST' });
      await loadAnalytics();
      if (res.ok) {
        setFeedback(
          `Sincronização concluída: ${res.syncedCount} jogador(es), ${
            res.newBattlesCount ?? 0
          } nova(s) batalha(s) no battlelog, ${res.errorCount} erro(s).`
        );
      } else {
        setErrorMsg(res.error || 'Sincronização retornou falhas.');
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Erro ao sincronizar Brawl Stars.');
    } finally {
      setIntelBusy(false);
    }
  };

  const moveTieTeam = (groupName: string, currentOrder: string[], index: number, delta: -1 | 1) => {
    const target = index + delta;
    if (target < 0 || target >= currentOrder.length) return;
    const next = [...currentOrder];
    const [moved] = next.splice(index, 1);
    next.splice(target, 0, moved);
    setManualTieOrderByGroup((prev) => ({ ...prev, [groupName]: next }));
  };

  const totalSelectedParticipants = selectedParticipantIds.length + guestParticipants.length;

  const renderMatchStateLine = (match: Match) => {
    const pendingCount = pendingByMatchId.get(match.id) || 0;
    const state = classifyMatchResultState(match, pendingCount);
    const toneClass =
      state.tone === 'success'
        ? 'text-emerald-400'
        : state.tone === 'warning'
          ? 'text-amber-400'
          : state.tone === 'danger'
            ? 'text-[#EF3340]'
            : 'text-[#A1A1AA]';
    return (
      <span className={`inline-flex items-center gap-1 font-semibold ${toneClass}`}>
        {state.state === 'validated' && <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />}
        {state.state === 'pending_validation' && <AlertTriangle className="w-3.5 h-3.5 shrink-0" />}
        {match.locked && state.state !== 'validated' && <Lock className="w-3 h-3 shrink-0" />}
        <span>{state.label}</span>
      </span>
    );
  };

  return (
    <div className="space-y-6">
      <AdminPageHeader
        groupLabel="Operação"
        title="Central Competitiva"
        description="Gestão de campeonatos, registro de partidas, fila de validação de resultados e inteligência Brawl Stars."
        actions={
          <Link
            to="/painel/treinos"
            className="inline-flex items-center gap-2 px-3.5 min-h-[44px] sm:min-h-[40px] rounded-md bg-[#15151A] hover:bg-[#202027] border border-white/10 text-xs font-semibold text-[#E4E4E7] whitespace-nowrap shrink-0"
          >
            <CalendarClock className="w-3.5 h-3.5 text-[#EF3340]" />
            Agenda de treinos
          </Link>
        }
      />

      <AdminTabs
        ariaLabel="Seções da Central Competitiva"
        activeTab={activeTab}
        onChange={(id) => setActiveTab(id)}
        tabs={[
          { id: 'tournaments', label: 'Campeonatos', count: tournaments.length },
          { id: 'matches', label: 'Partidas', count: matches.length },
          {
            id: 'validation',
            label: 'Resultados a validar',
            count:
              trackerQueryState.status === 'ready'
                ? trackerQueryState.data.pendingCandidates.length
                : null,
          },
          { id: 'intelligence', label: 'Inteligência Brawl' },
        ]}
      />

      <AdminFeedbackBanner tone="success" message={feedback} onDismiss={() => setFeedback('')} />
      <AdminFeedbackBanner tone="error" message={errorMsg} onDismiss={() => setErrorMsg('')} />

      {/* ===================================================================== */}
      {/* ABA 1: CAMPEONATOS                                                    */}
      {/* ===================================================================== */}
      {activeTab === 'tournaments' && (
        <div className="space-y-8">
          <section className="space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <h2 className="font-display text-2xl font-bold text-white">
                  Campeonato em Foco ({tournaments.length})
                </h2>
                <p className="text-xs text-[#A1A1AA]">
                  Acompanhe a etapa atual, tabelas de classificação e execute a próxima ação disponível.
                </p>
              </div>
              {tournaments.length > 0 && (
                <select
                  aria-label="Selecionar campeonato"
                  value={selectedTournament?.id || ''}
                  onChange={(e) => setSelectedTournamentId(e.target.value)}
                  className="min-h-[40px] bg-[#15151A] border border-white/12 rounded-md px-3 py-2 text-xs text-white"
                >
                  {tournaments.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name} ({STAGE_LABELS[t.currentStage || ''] || t.status})
                    </option>
                  ))}
                </select>
              )}
            </div>

            {!selectedTournament ? (
              <EmptyState
                title="Nenhum campeonato configurado"
                description="Crie um campeonato abaixo seguindo as 4 etapas (Formato e regras, Participantes, Calendário e Revisão)."
              />
            ) : (
              (() => {
                const nextHint = getNextStageHint(selectedTournament);
                return (
                  <div className="bg-[#15151A] border border-white/8 rounded-lg p-5 space-y-6">
                    {/* Destaque do Campeonato Ativo + Próxima Ação */}
                    <div className="grid grid-cols-1 lg:grid-cols-3 gap-4 border-b border-white/8 pb-5">
                      <div className="lg:col-span-2 space-y-2">
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
                          <span className="font-semibold text-[#EF3340]">
                            Etapa atual: {STAGE_LABELS[selectedTournament.currentStage || 'registration']}
                          </span>
                          <span className="text-[#71717A]">·</span>
                          <span className="text-[#A1A1AA] font-mono-tabular">
                            {selectedTournament.rules?.groupCount ?? 2} grupos ×{' '}
                            {selectedTournament.rules?.teamsPerGroup ?? 4} equipes
                          </span>
                          <span className="text-[#71717A]">·</span>
                          <span className="text-[#A1A1AA]">
                            Grupos {selectedTournament.rules?.groupMatchFormat ?? 'MD3'} · Playoffs{' '}
                            {selectedTournament.rules?.playoffMatchFormat ?? 'MD5'} · Final{' '}
                            {selectedTournament.rules?.finalMatchFormat ?? 'MD5'}
                          </span>
                          {selectedTournament.lockedStages &&
                            selectedTournament.lockedStages.length > 0 && (
                              <span className="inline-flex items-center gap-1 text-[#A1A1AA]">
                                <Lock className="w-3 h-3" /> Travado:{' '}
                                {selectedTournament.lockedStages.join(', ')}
                              </span>
                            )}
                        </div>
                        <h3 className="font-display text-2xl sm:text-3xl font-bold text-white">
                          {selectedTournament.name}
                        </h3>
                        {selectedTournament.description && (
                          <p className="text-xs text-[#A1A1AA] leading-relaxed">
                            {selectedTournament.description}
                          </p>
                        )}
                        <p className="text-[11px] text-[#71717A]">
                          Vitória = {selectedTournament.rules?.winPoints ?? 3} pts · Derrota ={' '}
                          {selectedTournament.rules?.lossPoints ?? 0} pts · Desempate: 1) Pontos 2) Confronto Direto 3) Vitórias
                          {selectedTournament.rules?.additionalTiebreaker &&
                          selectedTournament.rules.additionalTiebreaker !== 'none'
                            ? ` 4) ${selectedTournament.rules.additionalTiebreaker}`
                            : ' 4) Decisão administrativa'}
                        </p>
                      </div>

                      <div className="bg-[#0D0D10] border border-white/10 rounded-md p-4 flex flex-col justify-between gap-3">
                        <div className="space-y-1">
                          <p className="text-[11px] uppercase tracking-wider text-[#A1A1AA] font-semibold">
                            Próxima ação disponível
                          </p>
                          <p className="text-sm font-bold text-white">{nextHint.title}</p>
                          <p className="text-xs text-[#A1A1AA] leading-relaxed">
                            {nextHint.detail}
                          </p>
                        </div>

                        {capabilities.canManageCompetitive && (
                          <div className="flex flex-wrap gap-2">
                            {(selectedTournament.currentStage === 'registration' ||
                              !selectedTournament.currentStage) && (
                              <button
                                type="button"
                                disabled={actionBusy}
                                onClick={() => void handleGenerateGroups(selectedTournament.id)}
                                className="inline-flex items-center gap-1.5 px-3.5 min-h-[40px] bg-[#DC172B] hover:bg-[#EF3340] disabled:opacity-50 rounded-md text-xs font-semibold text-white"
                              >
                                <span>{nextHint.actionLabel}</span>
                                <ChevronRight className="w-3.5 h-3.5" />
                              </button>
                            )}
                            {selectedTournament.currentStage === 'groups' && (
                              <>
                                <button
                                  type="button"
                                  disabled={actionBusy}
                                  onClick={() => void handleAdvanceStage(selectedTournament)}
                                  className="inline-flex items-center gap-1.5 px-3.5 min-h-[40px] bg-[#DC172B] hover:bg-[#EF3340] disabled:opacity-50 rounded-md text-xs font-semibold text-white"
                                >
                                  <span>{nextHint.actionLabel}</span>
                                  <ChevronRight className="w-3.5 h-3.5" />
                                </button>
                                <button
                                  type="button"
                                  disabled={actionBusy}
                                  onClick={() =>
                                    void handleRecalculateStandings(selectedTournament.id)
                                  }
                                  className="inline-flex items-center gap-1.5 px-3 min-h-[40px] bg-[#202027] hover:bg-[#2B2B35] border border-white/10 rounded-md text-xs font-medium text-white"
                                >
                                  <RefreshCw className="w-3.5 h-3.5" />
                                  Recalcular tabela
                                </button>
                              </>
                            )}
                            {(selectedTournament.currentStage === 'playoffs' ||
                              selectedTournament.currentStage === 'final') && (
                              <button
                                type="button"
                                disabled={actionBusy}
                                onClick={() => void handleAdvanceStage(selectedTournament)}
                                className="inline-flex items-center gap-1.5 px-3.5 min-h-[40px] bg-[#DC172B] hover:bg-[#EF3340] disabled:opacity-50 rounded-md text-xs font-semibold text-white"
                              >
                                {selectedTournament.currentStage === 'final' ? (
                                  <Award className="w-3.5 h-3.5" />
                                ) : null}
                                <span>{nextHint.actionLabel}</span>
                                {selectedTournament.currentStage !== 'final' ? (
                                  <ChevronRight className="w-3.5 h-3.5" />
                                ) : null}
                              </button>
                            )}
                          </div>
                        )}
                      </div>
                    </div>

                    {selectedTournament.championTeamName && (
                      <div className="bg-[#0D0D10] border border-[#DC172B]/50 rounded-md p-4 flex items-center gap-3">
                        <Award className="w-6 h-6 text-[#EF3340]" />
                        <div>
                          <p className="text-[11px] uppercase tracking-wider text-[#A1A1AA]">
                            Campeão Oficial do Torneio
                          </p>
                          <p className="text-lg font-bold text-white">
                            {selectedTournament.championTeamName}
                          </p>
                        </div>
                      </div>
                    )}

                    {/* Definição Administrativa de Chaveamento (obrigatória quando >2 grupos) */}
                    {capabilities.canManageCompetitive &&
                      selectedTournament.currentStage === 'groups' &&
                      (selectedTournament.groups?.length || 0) > 2 && (
                        <div className="bg-[#0D0D10] border border-[#D97706]/40 rounded-md p-4 space-y-3">
                          <div className="flex items-center justify-between gap-2">
                            <p className="text-xs font-semibold text-white flex items-center gap-2">
                              <AlertTriangle className="w-4 h-4 text-[#D97706]" />
                              Chaveamento Administrativo Obrigatório (
                              {selectedTournament.groups?.length} grupos)
                            </p>
                            <button
                              type="button"
                              onClick={() =>
                                setCustomBracket((prev) => [
                                  ...prev,
                                  {
                                    slot: `P${prev.length + 1}`,
                                    label: `Confronto ${prev.length + 1}`,
                                    teamAKey: 'A:1',
                                    teamBKey: 'B:2',
                                    format: 'MD5',
                                  },
                                ])
                              }
                              className="text-[11px] text-[#EF3340] hover:underline"
                            >
                              + Adicionar cruzamento
                            </button>
                          </div>
                          <p className="text-[11px] text-[#A1A1AA]">
                            Para campeonatos com mais de 2 grupos, defina explicitamente os cruzamentos no formato{' '}
                            <code className="text-white">Grupo:Posição</code> (ex.:{' '}
                            <code className="text-white">A:1 × B:2</code>) antes de gerar playoffs.
                          </p>
                          <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                            {customBracket.map((pair, idx) => (
                              <div
                                key={idx}
                                className="flex items-center gap-2 bg-[#15151A] border border-white/8 rounded p-2 text-xs"
                              >
                                <input
                                  type="text"
                                  value={pair.slot}
                                  onChange={(e) =>
                                    setCustomBracket((prev) =>
                                      prev.map((p, i) =>
                                        i === idx ? { ...p, slot: e.target.value } : p
                                      )
                                    )
                                  }
                                  className="w-16 bg-[#0D0D10] border border-white/10 rounded px-2 py-1 font-mono-tabular text-white"
                                />
                                <input
                                  type="text"
                                  value={pair.teamAKey}
                                  onChange={(e) =>
                                    setCustomBracket((prev) =>
                                      prev.map((p, i) =>
                                        i === idx
                                          ? { ...p, teamAKey: e.target.value.toUpperCase() }
                                          : p
                                      )
                                    )
                                  }
                                  placeholder="A:1"
                                  className="w-16 bg-[#0D0D10] border border-white/10 rounded px-2 py-1 font-mono-tabular text-white"
                                />
                                <span className="text-[#71717A]">×</span>
                                <input
                                  type="text"
                                  value={pair.teamBKey}
                                  onChange={(e) =>
                                    setCustomBracket((prev) =>
                                      prev.map((p, i) =>
                                        i === idx
                                          ? { ...p, teamBKey: e.target.value.toUpperCase() }
                                          : p
                                      )
                                    )
                                  }
                                  placeholder="B:2"
                                  className="w-16 bg-[#0D0D10] border border-white/10 rounded px-2 py-1 font-mono-tabular text-white"
                                />
                                <button
                                  type="button"
                                  onClick={() =>
                                    setCustomBracket((prev) => prev.filter((_, i) => i !== idx))
                                  }
                                  className="ml-auto text-[#71717A] hover:text-white"
                                >
                                  <X className="w-3.5 h-3.5" />
                                </button>
                              </div>
                            ))}
                          </div>
                        </div>
                      )}

                    {/* Tabelas de Classificação dos Grupos */}
                    {Array.isArray(selectedTournament.groups) &&
                      selectedTournament.groups.length > 0 && (
                        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                          {selectedTournament.groups.map((grp) => {
                            const hasUnresolved = (grp.unresolvedTieTeamIds?.length || 0) > 0;
                            const currentOrder =
                              manualTieOrderByGroup[grp.name] ||
                              grp.standings.map((r) => r.teamId || r.team);

                            return (
                              <div
                                key={grp.name}
                                className="bg-[#0D0D10] border border-white/8 rounded-md p-4 space-y-3"
                              >
                                <div className="flex items-center justify-between border-b border-white/8 pb-2">
                                  <h4 className="text-sm font-bold text-white">
                                    Grupo {grp.name}
                                  </h4>
                                  <span className="text-[11px] font-mono-tabular text-[#A1A1AA]">
                                    {grp.teamIds.length} equipes · Top{' '}
                                    {selectedTournament.rules?.qualifiersPerGroup ?? 2}
                                  </span>
                                </div>

                                <div className="overflow-x-auto">
                                  <table className="w-full min-w-[340px] text-xs">
                                    <thead>
                                      <tr className="text-[#71717A] border-b border-white/8">
                                        <th className="py-1.5 text-left">#</th>
                                        <th className="py-1.5 text-left">Equipe</th>
                                        <th className="py-1.5 text-right">J</th>
                                        <th className="py-1.5 text-right">V</th>
                                        <th className="py-1.5 text-right">D</th>
                                        <th className="py-1.5 text-right">SG</th>
                                        <th className="py-1.5 text-right">Pts</th>
                                      </tr>
                                    </thead>
                                    <tbody>
                                      {grp.standings.map((row) => (
                                        <tr
                                          key={row.teamId || row.team}
                                          className="border-b border-white/5 last:border-none"
                                        >
                                          <td className="py-2 font-mono-tabular">
                                            <span
                                              className={
                                                row.qualified
                                                  ? 'text-[#16A34A] font-bold'
                                                  : row.tieStatus === 'unresolved'
                                                    ? 'text-[#D97706] font-bold'
                                                    : 'text-[#A1A1AA]'
                                              }
                                            >
                                              {row.position}º
                                            </span>
                                          </td>
                                          <td className="py-2 font-medium text-white">
                                            {row.team}
                                            {row.tieNote && (
                                              <span
                                                className={`block text-[10px] ${
                                                  row.tieStatus === 'unresolved'
                                                    ? 'text-[#D97706]'
                                                    : 'text-[#71717A]'
                                                }`}
                                              >
                                                {row.tieNote}
                                              </span>
                                            )}
                                          </td>
                                          <td className="py-2 text-right font-mono-tabular text-[#A1A1AA]">
                                            {row.played ?? 0}
                                          </td>
                                          <td className="py-2 text-right font-mono-tabular text-white">
                                            {row.wins}
                                          </td>
                                          <td className="py-2 text-right font-mono-tabular text-[#A1A1AA]">
                                            {row.losses}
                                          </td>
                                          <td className="py-2 text-right font-mono-tabular text-[#A1A1AA]">
                                            {(row.gameDiff ?? 0) > 0
                                              ? `+${row.gameDiff}`
                                              : (row.gameDiff ?? 0)}
                                          </td>
                                          <td className="py-2 text-right font-mono-tabular font-bold text-white">
                                            {row.points}
                                          </td>
                                        </tr>
                                      ))}
                                    </tbody>
                                  </table>
                                </div>

                                {hasUnresolved && capabilities.canManageCompetitive && (
                                  <div className="pt-3 border-t border-[#D97706]/30 space-y-2">
                                    <p className="text-[11px] font-semibold text-[#D97706] flex items-center gap-1.5">
                                      <AlertTriangle className="w-3.5 h-3.5" />
                                      Empate persistente — ordene a decisão administrativa:
                                    </p>
                                    <div className="space-y-1">
                                      {currentOrder.map((tid, idx) => {
                                        const label =
                                          grp.standings.find((r) => r.teamId === tid)?.team || tid;
                                        return (
                                          <div
                                            key={tid}
                                            className="flex items-center justify-between bg-[#15151A] border border-white/8 rounded px-2.5 py-1.5 text-xs"
                                          >
                                            <span className="font-mono-tabular text-white">
                                              {idx + 1}º · {label}
                                            </span>
                                            <div className="flex gap-1">
                                              <button
                                                type="button"
                                                onClick={() =>
                                                  moveTieTeam(grp.name, currentOrder, idx, -1)
                                                }
                                                className="px-2 py-0.5 bg-[#202027] rounded text-[10px] text-white"
                                              >
                                                Subir
                                              </button>
                                              <button
                                                type="button"
                                                onClick={() =>
                                                  moveTieTeam(grp.name, currentOrder, idx, 1)
                                                }
                                                className="px-2 py-0.5 bg-[#202027] rounded text-[10px] text-white"
                                              >
                                                Descer
                                              </button>
                                            </div>
                                          </div>
                                        );
                                      })}
                                    </div>
                                    <button
                                      type="button"
                                      disabled={actionBusy}
                                      onClick={() =>
                                        void handleSaveManualTiebreak(
                                          selectedTournament.id,
                                          grp.name,
                                          currentOrder
                                        )
                                      }
                                      className="px-3 py-1.5 bg-[#DC172B] hover:bg-[#EF3340] rounded text-[11px] font-semibold text-white"
                                    >
                                      Aplicar ordem de desempate
                                    </button>
                                  </div>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      )}

                    {/* Resumo dos Confrontos do Campeonato Selecionado */}
                    {selectedTournamentMatches.length > 0 && (
                      <div className="pt-3 border-t border-white/8 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                        <p className="text-xs text-[#A1A1AA]">
                          Este campeonato possui{' '}
                          <strong className="text-white font-mono-tabular">
                            {selectedTournamentMatches.length}
                          </strong>{' '}
                          confronto(s) gerado(s). Registre placares ou confira estados na aba Partidas.
                        </p>
                        <button
                          type="button"
                          onClick={() => setActiveTab('matches')}
                          className="self-start sm:self-auto inline-flex items-center gap-1.5 px-3.5 min-h-[38px] bg-[#202027] hover:bg-[#2B2B35] border border-white/10 rounded-md text-xs font-semibold text-white"
                        >
                          Gerenciar partidas deste campeonato
                          <ChevronRight className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    )}
                  </div>
                );
              })()
            )}
          </section>

          {/* Criação Estruturada de Novo Campeonato (4 Etapas) */}
          {capabilities.canManageCompetitive && (
            <form
              onSubmit={handleCreateTournament}
              className="bg-[#15151A] border border-white/8 rounded-lg p-5 sm:p-6 space-y-5"
            >
              <div className="border-b border-white/8 pb-4 space-y-3">
                <h2 className="font-display text-2xl font-bold text-white flex items-center gap-2">
                  <Trophy className="w-5 h-5 text-[#EF3340]" />
                  Criar Novo Campeonato (Padrão NXF)
                </h2>

                <div className="grid grid-cols-2 lg:grid-cols-4 gap-2">
                  {CREATE_STEPS.map((step) => {
                    const active = createStep === step.id;
                    const done = createStep > step.id;
                    return (
                      <button
                        key={step.id}
                        type="button"
                        onClick={() => setCreateStep(step.id)}
                        className={`text-left p-3 rounded-md border transition-colors ${
                          active
                            ? 'bg-[#202027] border-[#DC172B] text-white'
                            : done
                              ? 'bg-[#0D0D10] border-white/12 text-white'
                              : 'bg-[#0D0D10] border-white/6 text-[#A1A1AA] hover:text-white'
                        }`}
                      >
                        <p className="text-[11px] font-mono-tabular text-[#EF3340]">
                          Etapa {step.id} de 4
                        </p>
                        <p className="text-xs font-semibold text-white mt-0.5">{step.title}</p>
                        <p className="text-[11px] text-[#71717A] mt-0.5 line-clamp-1">
                          {step.subtitle}
                        </p>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Etapa 1: Formato e regras */}
              {createStep === 1 && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div className="sm:col-span-2 space-y-1.5">
                    <label className="text-xs font-medium text-[#A1A1AA]">
                      Nome do campeonato *
                    </label>
                    <input
                      type="text"
                      required
                      minLength={3}
                      value={tName}
                      onChange={(e) => setTName(e.target.value)}
                      placeholder="Ex.: Copa NXF Brawl — Split 1"
                      className="w-full min-h-[42px] bg-[#0D0D10] border border-white/12 rounded-md px-3 py-2 text-sm text-white focus:border-[#DC172B] focus:outline-none"
                    />
                  </div>
                  <div className="sm:col-span-2 space-y-1.5">
                    <label className="text-xs font-medium text-[#A1A1AA]">
                      Descrição e regulamento resumido
                    </label>
                    <textarea
                      rows={2}
                      value={tDesc}
                      onChange={(e) => setTDesc(e.target.value)}
                      placeholder="Premiação, formato de transmissão e observações..."
                      className="w-full bg-[#0D0D10] border border-white/12 rounded-md px-3 py-2 text-xs text-white focus:border-[#DC172B] focus:outline-none"
                    />
                  </div>
                  <div className="space-y-1.5">
                    <label className="text-xs font-medium text-[#A1A1AA]">Nº de Grupos</label>
                    <input
                      type="number"
                      min={1}
                      max={8}
                      value={tGroupCount}
                      onChange={(e) => setTGroupCount(Number(e.target.value))}
                      className="w-full min-h-[40px] bg-[#0D0D10] border border-white/12 rounded-md px-3 py-1.5 text-xs font-mono-tabular text-white"
                    />
                  </div>
                  <div className="space-y-1.5">
                    <label className="text-xs font-medium text-[#A1A1AA]">Equipes por Grupo</label>
                    <input
                      type="number"
                      min={2}
                      max={16}
                      value={tTeamsPerGroup}
                      onChange={(e) => setTTeamsPerGroup(Number(e.target.value))}
                      className="w-full min-h-[40px] bg-[#0D0D10] border border-white/12 rounded-md px-3 py-1.5 text-xs font-mono-tabular text-white"
                    />
                  </div>
                  <div className="space-y-1.5">
                    <label className="text-xs font-medium text-[#A1A1AA]">Formato dos Grupos</label>
                    <select
                      value={tGroupFormat}
                      onChange={(e) => setTGroupFormat(e.target.value as MatchFormat)}
                      className="w-full min-h-[40px] bg-[#0D0D10] border border-white/12 rounded-md px-2.5 py-1.5 text-xs text-white"
                    >
                      <option value="MD3">MD3 (Padrão NXF)</option>
                      <option value="MD5">MD5</option>
                    </select>
                  </div>
                  <div className="space-y-1.5">
                    <label className="text-xs font-medium text-[#A1A1AA]">
                      Formato Playoffs e Grande Final
                    </label>
                    <div className="grid grid-cols-2 gap-2">
                      <select
                        value={tPlayoffFormat}
                        onChange={(e) => setTPlayoffFormat(e.target.value as MatchFormat)}
                        className="min-h-[40px] bg-[#0D0D10] border border-white/12 rounded-md px-2 py-1.5 text-xs text-white"
                      >
                        <option value="MD5">Playoffs MD5</option>
                        <option value="MD3">Playoffs MD3</option>
                        <option value="MD7">Playoffs MD7</option>
                      </select>
                      <select
                        value={tFinalFormat}
                        onChange={(e) => setTFinalFormat(e.target.value as MatchFormat)}
                        className="min-h-[40px] bg-[#0D0D10] border border-white/12 rounded-md px-2 py-1.5 text-xs text-white"
                      >
                        <option value="MD5">Final MD5</option>
                        <option value="MD7">Final MD7</option>
                      </select>
                    </div>
                  </div>
                  <div className="space-y-1.5">
                    <label className="text-xs font-medium text-[#A1A1AA]">
                      Desempate adicional (após Pts / CD / Vitórias)
                    </label>
                    <select
                      value={tTiebreaker}
                      onChange={(e) => setTTiebreaker(e.target.value as AdditionalTiebreakerPolicy)}
                      className="w-full min-h-[40px] bg-[#0D0D10] border border-white/12 rounded-md px-2.5 py-1.5 text-xs text-white"
                    >
                      <option value="none">Exigir decisão administrativa</option>
                      <option value="game_diff">Saldo de partidas</option>
                      <option value="games_won">Partidas vencidas</option>
                    </select>
                  </div>
                  <div className="space-y-1.5">
                    <label className="text-xs font-medium text-[#A1A1AA]">
                      Modo de registro de resultados
                    </label>
                    <select
                      value={tResultMode}
                      onChange={(e) =>
                        setTResultMode(e.target.value as 'hybrid_tracker' | 'manual_only')
                      }
                      className="w-full min-h-[40px] bg-[#0D0D10] border border-white/12 rounded-md px-2.5 py-1.5 text-xs text-white"
                    >
                      <option value="hybrid_tracker">Híbrido (Match Tracker + Admin)</option>
                      <option value="manual_only">Manual Administrativo</option>
                    </select>
                  </div>
                </div>
              )}

              {/* Etapa 2: Participantes */}
              {createStep === 2 && (
                <div className="space-y-4">
                  <div className="space-y-2">
                    <p className="text-xs font-semibold text-white">
                      Equipes oficiais NXF ({selectedParticipantIds.length} selecionada(s))
                    </p>
                    {teams.length > 0 ? (
                      <div className="flex flex-wrap gap-2">
                        {teams.map((team) => {
                          const checked = selectedParticipantIds.includes(team.id);
                          return (
                            <button
                              key={team.id}
                              type="button"
                              onClick={() => toggleParticipantTeam(team.id)}
                              className={`px-3 min-h-[38px] rounded-md border text-xs transition-colors ${
                                checked
                                  ? 'bg-[#DC172B] border-[#DC172B] text-white font-semibold'
                                  : 'bg-[#0D0D10] border-white/10 text-[#A1A1AA] hover:text-white'
                              }`}
                            >
                              {team.name}
                            </button>
                          );
                        })}
                      </div>
                    ) : (
                      <p className="text-xs text-[#71717A]">
                        Nenhuma equipe NXF cadastrada ainda. Você pode incluir equipes convidadas abaixo.
                      </p>
                    )}
                  </div>

                  <div className="space-y-2 pt-3 border-t border-white/8">
                    <p className="text-xs font-semibold text-white">
                      Adicionar equipe convidada (opcional)
                    </p>
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                      <input
                        type="text"
                        value={guestTeamName}
                        onChange={(e) => setGuestTeamName(e.target.value)}
                        placeholder="Nome da equipe convidada"
                        className="min-h-[40px] bg-[#0D0D10] border border-white/12 rounded-md px-3 py-1.5 text-xs text-white"
                      />
                      <input
                        type="text"
                        value={guestTeamTags}
                        onChange={(e) => setGuestTeamTags(e.target.value)}
                        placeholder="Tags Brawl (#AAA, #BBB)"
                        className="min-h-[40px] bg-[#0D0D10] border border-white/12 rounded-md px-3 py-1.5 text-xs font-mono-tabular text-white"
                      />
                      <button
                        type="button"
                        onClick={handleAddGuestParticipant}
                        className="min-h-[40px] px-3 bg-[#202027] hover:bg-[#2B2B35] border border-white/10 rounded-md text-xs font-semibold text-white"
                      >
                        + Incluir convidada
                      </button>
                    </div>

                    {guestParticipants.length > 0 && (
                      <div className="flex flex-wrap gap-2 pt-2">
                        {guestParticipants.map((gp) => (
                          <span
                            key={gp.teamId}
                            className="inline-flex items-center gap-2 px-2.5 py-1.5 bg-[#0D0D10] border border-white/10 rounded-md text-xs text-white"
                          >
                            {gp.teamName}
                            <button
                              type="button"
                              onClick={() =>
                                setGuestParticipants((prev) =>
                                  prev.filter((x) => x.teamId !== gp.teamId)
                                )
                              }
                              className="text-[#71717A] hover:text-white"
                            >
                              <X className="w-3.5 h-3.5" />
                            </button>
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              )}

              {/* Etapa 3: Calendário */}
              {createStep === 3 && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div className="space-y-1.5">
                    <label className="text-xs font-medium text-[#A1A1AA] flex items-center gap-1.5">
                      <CalendarClock className="w-3.5 h-3.5 text-[#EF3340]" /> Data e hora de início
                    </label>
                    <input
                      type="datetime-local"
                      value={tStartDate}
                      onChange={(e) => setTStartDate(e.target.value)}
                      className="w-full min-h-[42px] bg-[#0D0D10] border border-white/12 rounded-md px-3 py-2 text-xs text-white"
                    />
                  </div>
                  <div className="space-y-1.5">
                    <label className="text-xs font-medium text-[#A1A1AA] flex items-center gap-1.5">
                      <CalendarClock className="w-3.5 h-3.5 text-[#EF3340]" /> Previsão de encerramento
                    </label>
                    <input
                      type="datetime-local"
                      value={tEndDate}
                      onChange={(e) => setTEndDate(e.target.value)}
                      className="w-full min-h-[42px] bg-[#0D0D10] border border-white/12 rounded-md px-3 py-2 text-xs text-white"
                    />
                  </div>
                </div>
              )}

              {/* Etapa 4: Revisão */}
              {createStep === 4 && (
                <div className="bg-[#0D0D10] border border-white/8 rounded-md p-4 space-y-3 text-xs">
                  <p className="text-sm font-bold text-white">
                    {tName.trim() || 'Nome ainda não informado'}
                  </p>
                  {tDesc.trim() && <p className="text-[#A1A1AA]">{tDesc}</p>}
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-2 border-t border-white/8">
                    <div>
                      <p className="text-[11px] text-[#71717A]">Estrutura</p>
                      <p className="text-white font-mono-tabular">
                        {tGroupCount} grupo(s) × {tTeamsPerGroup} equipes
                      </p>
                    </div>
                    <div>
                      <p className="text-[11px] text-[#71717A]">Séries</p>
                      <p className="text-white font-mono-tabular">
                        Grupos {tGroupFormat} · Playoffs {tPlayoffFormat} · Final {tFinalFormat}
                      </p>
                    </div>
                    <div>
                      <p className="text-[11px] text-[#71717A]">Participantes</p>
                      <p className="text-white font-mono-tabular">
                        {totalSelectedParticipants} equipe(s) ({selectedParticipantIds.length} NXF ·{' '}
                        {guestParticipants.length} convidada(s))
                      </p>
                    </div>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2 border-t border-white/8">
                    <div>
                      <p className="text-[11px] text-[#71717A]">Desempate & Resultados</p>
                      <p className="text-white">
                        {tTiebreaker === 'none'
                          ? 'Decisão administrativa'
                          : tTiebreaker === 'game_diff'
                            ? 'Saldo de partidas'
                            : 'Partidas vencidas'}{' '}
                        · {tResultMode === 'hybrid_tracker' ? 'Híbrido (Tracker + Admin)' : 'Manual'}
                      </p>
                    </div>
                    <div>
                      <p className="text-[11px] text-[#71717A]">Calendário</p>
                      <p className="text-white font-mono-tabular">
                        {tStartDate ? new Date(tStartDate).toLocaleString('pt-BR') : 'Sem início definido'} →{' '}
                        {tEndDate ? new Date(tEndDate).toLocaleString('pt-BR') : 'Sem término definido'}
                      </p>
                    </div>
                  </div>
                </div>
              )}

              {/* Controles de navegação entre etapas */}
              <div className="flex flex-wrap items-center justify-between gap-3 pt-3 border-t border-white/8">
                <button
                  type="button"
                  disabled={createStep === 1}
                  onClick={() => setCreateStep((s) => Math.max(1, s - 1) as CreateStep)}
                  className="inline-flex items-center gap-1.5 px-3.5 min-h-[40px] bg-[#202027] hover:bg-[#2B2B35] disabled:opacity-40 border border-white/10 rounded-md text-xs font-semibold text-white"
                >
                  <ChevronLeft className="w-3.5 h-3.5" />
                  Voltar etapa
                </button>

                <div className="flex items-center gap-2">
                  {createStep < 4 ? (
                    <button
                      type="button"
                      onClick={() => setCreateStep((s) => Math.min(4, s + 1) as CreateStep)}
                      className="inline-flex items-center gap-1.5 px-4 min-h-[40px] bg-[#DC172B] hover:bg-[#EF3340] rounded-md text-xs font-semibold text-white"
                    >
                      Próxima etapa
                      <ChevronRight className="w-3.5 h-3.5" />
                    </button>
                  ) : (
                    <button
                      type="submit"
                      disabled={actionBusy}
                      className="inline-flex items-center gap-1.5 px-5 min-h-[42px] bg-[#DC172B] hover:bg-[#EF3340] disabled:opacity-50 text-xs font-semibold text-white rounded-md"
                    >
                      <Check className="w-4 h-4" />
                      {actionBusy ? 'Criando campeonato...' : 'Confirmar e criar campeonato'}
                    </button>
                  )}
                </div>
              </div>
            </form>
          )}
        </div>
      )}

      {/* ===================================================================== */}
      {/* ABA 2: PARTIDAS (AGENDAMENTO + REGISTRO DE PLACARES + ESTADOS)       */}
      {/* ===================================================================== */}
      {activeTab === 'matches' && (
        <div className="space-y-6">
          {capabilities.canManageCompetitive && showStandaloneMatchForm && (
            <form
              onSubmit={handleCreateStandaloneMatch}
              className="bg-[#15151A] border border-white/12 rounded-lg p-5 space-y-4"
            >
              <div className="flex items-start justify-between gap-3 border-b border-white/8 pb-3">
                <div>
                  <h2 className="text-base font-bold text-white flex items-center gap-2">
                    <Plus className="w-4 h-4 text-[#EF3340]" /> Agendar partida
                  </h2>
                  <p className="text-xs text-[#A1A1AA]">
                    Cadastre amistosos, treinos oficiais ou partidas em ligas externas fora dos campeonatos internos.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setShowStandaloneMatchForm(false)}
                  aria-label="Fechar formulário de partida"
                  className="p-1.5 text-[#A1A1AA] hover:text-white"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
                <select
                  value={mTeamId}
                  onChange={(e) => setMTeamId(e.target.value)}
                  className="min-h-[42px] bg-[#0D0D10] border border-white/12 rounded-md px-3 py-2 text-xs text-white"
                >
                  {teams.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name}
                    </option>
                  ))}
                </select>
                <input
                  type="text"
                  required
                  value={mOpponent}
                  onChange={(e) => setMOpponent(e.target.value)}
                  placeholder="Equipe adversária"
                  className="min-h-[42px] bg-[#0D0D10] border border-white/12 rounded-md px-3 py-2 text-sm text-white"
                />
                <input
                  type="text"
                  value={mTournamentName}
                  onChange={(e) => setMTournamentName(e.target.value)}
                  placeholder="Liga / Evento externo"
                  className="min-h-[42px] bg-[#0D0D10] border border-white/12 rounded-md px-3 py-2 text-sm text-white"
                />
                <select
                  value={mFormat}
                  onChange={(e) => setMFormat(e.target.value as MatchFormat)}
                  className="min-h-[42px] bg-[#0D0D10] border border-white/12 rounded-md px-2.5 py-2 text-xs text-white"
                >
                  <option value="MD3">MD3</option>
                  <option value="MD5">MD5</option>
                  <option value="MD7">MD7</option>
                </select>
                <input
                  type="datetime-local"
                  required
                  value={mDate}
                  onChange={(e) => setMDate(e.target.value)}
                  className="min-h-[42px] bg-[#0D0D10] border border-white/12 rounded-md px-2.5 py-2 text-xs text-white"
                />
              </div>
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setShowStandaloneMatchForm(false)}
                  className="px-4 min-h-[40px] bg-[#202027] text-xs font-medium text-[#A1A1AA] hover:text-white rounded-md"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={teams.length === 0}
                  className="px-4 min-h-[40px] bg-[#DC172B] hover:bg-[#EF3340] disabled:opacity-40 text-xs font-semibold text-white rounded-md"
                >
                  Salvar agendamento
                </button>
              </div>
            </form>
          )}

          {/* Lista Unificada de Partidas com Ação Principal e Detalhes */}
          <section className="space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <h2 className="font-display text-2xl font-bold text-white">
                  Partidas e Registro de Placares ({filteredMatches.length})
                </h2>
                <p className="text-xs text-[#A1A1AA]">
                  Abra os detalhes de qualquer confronto para conferir jogos da série, lançar placar ou revisar resultados.
                </p>
              </div>
              {capabilities.canManageCompetitive && (
                <button
                  type="button"
                  onClick={() => setShowStandaloneMatchForm((prev) => !prev)}
                  className="self-start sm:self-auto inline-flex items-center gap-2 px-4 min-h-[42px] bg-[#DC172B] hover:bg-[#EF3340] text-xs font-semibold text-white rounded-md shrink-0"
                >
                  <Plus className="w-4 h-4" />
                  Agendar partida
                </button>
              )}
            </div>
            <div className="flex flex-wrap gap-1.5">
                {(
                  [
                    { id: 'all', label: 'Todas' },
                    { id: 'active', label: 'Agendadas / Ao vivo' },
                    { id: 'pending', label: 'Resultado pendente' },
                    { id: 'completed', label: 'Encerradas / Validadas' },
                    { id: 'standalone', label: 'Avulsas' },
                  ] as const
                ).map((f) => (
                  <button
                    key={f.id}
                    type="button"
                    onClick={() => setMatchFilter(f.id)}
                    className={`px-3 min-h-[36px] rounded-md border text-xs font-medium transition-colors ${
                      matchFilter === f.id
                        ? 'bg-[#202027] border-[#DC172B] text-white'
                        : 'bg-[#15151A] border-white/8 text-[#A1A1AA] hover:text-white'
                    }`}
                  >
                    {f.label}
                  </button>
                ))}
            </div>

            {!supercellOperational && capabilities.canManageCompetitive && (
              <div className="bg-[#0D0D10] border border-amber-500/40 rounded-lg p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs">
                <div className="flex items-start gap-2.5 min-w-0">
                  <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                  <p className="text-[#E4E4E7] leading-relaxed">
                    <strong className="text-white">API Supercell indisponível no momento:</strong> o lançamento manual de jogos, placares e encerramento de séries permanece liberado abaixo para cargos competitivos autorizados.
                  </p>
                </div>
                <Link
                  to="/painel/system?tab=integrations"
                  className="text-xs font-semibold text-amber-300 hover:underline whitespace-nowrap shrink-0"
                >
                  Ver status da integração
                </Link>
              </div>
            )}

            {filteredMatches.length === 0 ? (
              <EmptyState
                title="Nenhuma partida encontrada neste filtro"
                description="Altere o filtro acima, gere a fase de grupos de um campeonato ou agende uma partida avulsa."
              />
            ) : (
              <div className="space-y-2.5">
                {filteredMatches.map((m) => {
                  const pendingCount = pendingByMatchId.get(m.id) || 0;
                  const stateDesc = classifyMatchResultState(m, pendingCount);
                  const nextAction = resolveMatchNextAction(m, pendingCount, {
                    canManageCompetitive: capabilities.canManageCompetitive,
                    supercellOperational,
                  });
                  const detailsOpen = selectedMatchId === m.id;
                  const isFocusedFromUrl = focusedMatchParam === m.id;
                  return (
                    <div
                      key={m.id}
                      id={`match-card-${m.id}`}
                      className={`bg-[#15151A] border rounded-lg p-4 space-y-3 transition-colors ${
                        isFocusedFromUrl
                          ? 'border-[#DC172B] ring-1 ring-[#DC172B]/35'
                          : 'border-white/8'
                      }`}
                    >
                      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
                        <div className="space-y-1 min-w-0">
                          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] font-mono-tabular text-[#A1A1AA]">
                            <span>
                              {m.stage === 'groups'
                                ? `${m.tournamentName || 'Campeonato'} · Grupo ${m.groupName} · Rodada ${m.round ?? 1}`
                                : m.stage === 'final'
                                  ? `${m.tournamentName || 'Campeonato'} · Grande Final`
                                  : m.stage === 'playoffs'
                                    ? `${m.tournamentName || 'Campeonato'} · Playoffs ${m.bracketSlot || ''}`
                                    : m.tournamentName || 'Confronto avulso'}
                            </span>
                            <span className="text-[#71717A]">·</span>
                            <span>{m.format}</span>
                            <span className="text-[#71717A]">·</span>
                            <span>{formatFirestoreDate(m.scheduledAt)}</span>
                            <span className="text-[#71717A]">·</span>
                            {renderMatchStateLine(m)}
                            <span className="text-[#71717A]">·</span>
                            <span className="text-[#E4E4E7]">{nextAction.resultStageLabel}</span>
                          </div>
                          <p className="text-base font-bold text-white font-mono-tabular">
                            {m.teamAName || m.teamName} ({m.nxfScore ?? 0}) × ({m.opponentScore ?? 0}){' '}
                            {m.teamBName || m.opponentName}
                          </p>
                          <p className="text-xs text-[#A1A1AA]">
                            <span className="text-[#71717A]">Próximo passo:</span>{' '}
                            {nextAction.detail}
                          </p>
                        </div>

                        <div className="flex flex-wrap items-center gap-2 shrink-0">
                          <button
                            type="button"
                            onClick={() => setSelectedMatchId(detailsOpen ? null : m.id)}
                            className="inline-flex items-center gap-1.5 px-3 min-h-[38px] bg-[#0D0D10] hover:bg-[#202027] border border-white/10 rounded-md text-xs font-semibold text-white"
                          >
                            <Eye className="w-3.5 h-3.5" />
                            {detailsOpen ? 'Fechar detalhes' : 'Abrir detalhes'}
                          </button>
                          {nextAction.isPublicValidated && (
                            <Link
                              to="/competitivo"
                              className="inline-flex items-center gap-1.5 px-3 min-h-[38px] bg-[#0D0D10] hover:bg-[#202027] border border-emerald-500/35 rounded-md text-xs font-semibold text-emerald-400"
                            >
                              <ExternalLink className="w-3.5 h-3.5" />
                              Resultado público
                            </Link>
                          )}
                          {pendingCount > 0 && (
                            <button
                              type="button"
                              onClick={() => setActiveTab('validation', m.id)}
                              className="px-3 min-h-[38px] bg-amber-500/15 hover:bg-amber-500/25 border border-amber-400/40 rounded-md text-xs font-semibold text-amber-300"
                            >
                              Revisar resultado ({pendingCount})
                            </button>
                          )}
                          {capabilities.canManageCompetitive &&
                          !m.locked &&
                          m.status !== 'completed' &&
                          m.status !== 'cancelled' ? (
                            <>
                              <button
                                type="button"
                                disabled={actionBusy}
                                onClick={() => void handleRecordGame(m, 'teamA')}
                                className="px-3 min-h-[38px] bg-[#202027] hover:bg-[#2B2B35] border border-white/10 rounded-md text-xs font-mono-tabular text-white"
                              >
                                +1 {m.teamAName || m.teamName}
                              </button>
                              {(m.nxfScore ?? 0) > 0 && (
                                <button
                                  type="button"
                                  disabled={actionBusy}
                                  title={`Corrigir -1 ponto de ${m.teamAName || m.teamName}`}
                                  onClick={() => void handleAdjustScore(m, 'teamA', -1)}
                                  className="px-2.5 min-h-[38px] bg-[#0D0D10] hover:bg-[#202027] border border-white/10 rounded-md text-xs font-mono-tabular text-[#B4B4C0] hover:text-white"
                                >
                                  -1 A
                                </button>
                              )}
                              <button
                                type="button"
                                disabled={actionBusy}
                                onClick={() => void handleRecordGame(m, 'teamB')}
                                className="px-3 min-h-[38px] bg-[#202027] hover:bg-[#2B2B35] border border-white/10 rounded-md text-xs font-mono-tabular text-white"
                              >
                                +1 {m.teamBName || m.opponentName}
                              </button>
                              {(m.opponentScore ?? 0) > 0 && (
                                <button
                                  type="button"
                                  disabled={actionBusy}
                                  title={`Corrigir -1 ponto de ${m.teamBName || m.opponentName}`}
                                  onClick={() => void handleAdjustScore(m, 'teamB', -1)}
                                  className="px-2.5 min-h-[38px] bg-[#0D0D10] hover:bg-[#202027] border border-white/10 rounded-md text-xs font-mono-tabular text-[#B4B4C0] hover:text-white"
                                >
                                  -1 B
                                </button>
                              )}
                              <button
                                type="button"
                                disabled={actionBusy}
                                onClick={() => void handleFinalizeMatch(m)}
                                className="px-3.5 min-h-[38px] bg-[#DC172B] hover:bg-[#EF3340] rounded-md text-xs font-semibold text-white"
                              >
                                Encerrar
                              </button>
                              {m.status === 'scheduled' &&
                                (!m.tournamentId || m.stage === 'standalone') && (
                                  <button
                                    type="button"
                                    disabled={actionBusy}
                                    onClick={() => void handleCancelStandaloneMatch(m)}
                                    className="px-3 min-h-[38px] bg-[#0D0D10] hover:bg-[#DC172B]/20 border border-white/10 hover:border-[#DC172B]/40 rounded-md text-xs font-semibold text-[#B4B4C0] hover:text-white"
                                  >
                                    Cancelar
                                  </button>
                                )}
                            </>
                          ) : null}
                        </div>
                      </div>

                      {detailsOpen && (
                        <div className="border-t border-white/8 pt-3 bg-[#0D0D10] rounded-md p-3.5 space-y-3 text-xs">
                          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                            <div>
                              <p className="text-[11px] text-[#71717A]">Identificador e etapa</p>
                              <p className="font-mono-tabular text-white break-all">{m.id}</p>
                              <p className="text-[#A1A1AA]">
                                {m.stage || 'avulsa'} · {m.format} · {m.locked ? 'Fase travada' : 'Aberta'} ·{' '}
                                {m.isPublic !== false ? 'Pública (/competitivo)' : 'Privada'}
                              </p>
                            </div>
                            <div>
                              <p className="text-[11px] text-[#71717A]">Estado e origem do resultado</p>
                              <p className="text-white font-medium">
                                {nextAction.resultStageLabel} ({stateDesc.label})
                              </p>
                              <p className="text-[#A1A1AA]">
                                Fonte: {m.resultSource || 'manual'}
                                {m.winnerTeamId
                                  ? ` · Vencedor: ${
                                      m.winnerTeamId === (m.teamAId || m.teamId)
                                        ? m.teamAName || m.teamName
                                        : m.teamBName || m.opponentName
                                    }`
                                  : ''}
                              </p>
                            </div>
                            <div>
                              <p className="text-[11px] text-[#71717A]">Fila do Match Tracker & Portal</p>
                              <p className="text-white">
                                {pendingCount > 0
                                  ? `${pendingCount} batalha(s) pendente(s) de revisão`
                                  : 'Sem pendências de validação'}
                              </p>
                              <div className="flex flex-wrap items-center gap-3 mt-0.5">
                                {pendingCount > 0 && (
                                  <button
                                    type="button"
                                    onClick={() => setActiveTab('validation', m.id)}
                                    className="text-[#EF3340] hover:underline font-semibold"
                                  >
                                    Ir para Resultados a validar
                                  </button>
                                )}
                                {nextAction.isPublicValidated && (
                                  <Link
                                    to="/competitivo"
                                    className="text-emerald-400 hover:underline font-semibold inline-flex items-center gap-1"
                                  >
                                    Consultar no portal público
                                    <ExternalLink className="w-3 h-3" />
                                  </Link>
                                )}
                              </div>
                            </div>
                          </div>

                          {m.games && m.games.length > 0 ? (
                            <div className="space-y-1.5 border-t border-white/8 pt-2.5">
                              <p className="text-[11px] font-semibold text-[#A1A1AA]">
                                Jogos registrados na série ({m.games.length})
                              </p>
                              <div className="divide-y divide-white/6">
                                {m.games.map((g) => (
                                  <div
                                    key={`${m.id}-g-${g.gameNumber}`}
                                    className="py-1.5 flex flex-wrap items-center justify-between gap-2"
                                  >
                                    <span className="font-mono-tabular text-white">
                                      Jogo {g.gameNumber} · {g.mode || 'Modo padrão'} ({g.map || 'Mapa não informado'})
                                    </span>
                                    <span className="text-[#A1A1AA]">
                                      Vencedor:{' '}
                                      <strong className="text-white">
                                        {g.winnerSide === 'teamA'
                                          ? m.teamAName || m.teamName
                                          : m.teamBName || m.opponentName}
                                      </strong>{' '}
                                      ({g.source || 'manual'})
                                    </span>
                                  </div>
                                ))}
                              </div>
                            </div>
                          ) : (
                            <p className="text-[11px] text-[#71717A] border-t border-white/8 pt-2">
                              Nenhum jogo individual lançado ainda nesta série. Use os botões de placar ou aguarde a coleta do Match Tracker.
                            </p>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        </div>
      )}

      {/* ===================================================================== */}
      {/* ABA 3: RESULTADOS A VALIDAR (MESMA FONTE AUTORIZADA DA VISÃO GERAL)  */}
      {/* ===================================================================== */}
      {activeTab === 'validation' && (
        <div className="space-y-6">
          <div className="bg-[#15151A] border border-white/8 rounded-lg p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="space-y-1">
              <h2 className="text-base font-bold text-white">
                Resultados a Validar (NXF Match Tracker)
              </h2>
              <p className="text-xs text-[#A1A1AA]">
                Leitura autorizada pelo backend Render (/api/match-tracker/status). Batalhas ambíguas ficam nesta fila até confirmação manual.
              </p>
            </div>
            {capabilities.canManageCompetitive && (
              <div className="flex flex-wrap gap-2 shrink-0">
                <button
                  type="button"
                  disabled={trackerBusy}
                  onClick={() => void loadTrackerStatus()}
                  className="inline-flex items-center gap-1.5 px-3.5 min-h-[40px] bg-[#202027] hover:bg-[#2B2B35] border border-white/10 rounded-md text-xs font-semibold text-white"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  Atualizar fila
                </button>
                <button
                  type="button"
                  disabled={trackerBusy}
                  onClick={() => void handleRunTracker()}
                  className="inline-flex items-center gap-1.5 px-4 min-h-[40px] bg-[#DC172B] hover:bg-[#EF3340] disabled:opacity-50 rounded-md text-xs font-semibold text-white"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${trackerBusy ? 'animate-spin' : ''}`} />
                  Executar verificação agora
                </button>
              </div>
            )}
          </div>

          {trackerQueryState.status === 'forbidden' ? (
            <ErrorState
              title="Acesso restrito a cargos competitivos"
              description="A fila de validação de resultados é acessível apenas para Administrador Principal, Administrador Delegado com permissão competitiva, Gestor ou Técnico."
            />
          ) : trackerQueryState.status === 'loading' ? (
            <LoadingSkeleton rows={3} />
          ) : trackerQueryState.status === 'error' ? (
            <ErrorState
              title="Não foi possível carregar a fila de validação"
              description={trackerQueryState.message}
              onRetry={() => void loadTrackerStatus()}
            />
          ) : (
            <>
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
                <div className="bg-[#15151A] border border-white/8 rounded-lg p-4">
                  <p className="text-[11px] text-[#A1A1AA]">Status do último ciclo</p>
                  <p className="text-sm font-bold font-mono-tabular text-white mt-1">
                    {trackerQueryState.data.lastStatus || 'Aguardando'}
                  </p>
                </div>
                <div className="bg-[#15151A] border border-white/8 rounded-lg p-4">
                  <p className="text-[11px] text-[#A1A1AA]">Jogadores verificados</p>
                  <p className="text-xl font-bold font-mono-tabular text-white mt-1">
                    {trackerQueryState.data.lastPolledPlayers}
                  </p>
                </div>
                <div className="bg-[#15151A] border border-white/8 rounded-lg p-4">
                  <p className="text-[11px] text-[#A1A1AA]">Jogos auto-registrados</p>
                  <p className="text-xl font-bold font-mono-tabular text-[#16A34A] mt-1">
                    {trackerQueryState.data.lastAutoRegisteredGames}
                  </p>
                </div>
                <div className="bg-[#15151A] border border-white/8 rounded-lg p-4">
                  <p className="text-[11px] text-[#A1A1AA]">Pendentes na fila</p>
                  <p className="text-xl font-bold font-mono-tabular text-[#D97706] mt-1">
                    {trackerQueryState.data.pendingCandidates.length}
                  </p>
                </div>
              </div>

              <section className="space-y-3">
                <h3 className="font-display text-xl font-bold text-white">
                  Fila de Confirmação Administrativa ({trackerQueryState.data.pendingCandidates.length})
                </h3>
                {trackerQueryState.data.pendingCandidates.length === 0 ? (
                  <EmptyState
                    title="Nenhum resultado aguardando validação"
                    description="Quando o Match Tracker detectar uma batalha ambígua ou com conflito parcial, ela aparecerá aqui para aprovação ou descarte."
                  />
                ) : (
                  <div className="space-y-3">
                    {trackerQueryState.data.pendingCandidates.map((cand) => {
                      const isTargetCandidate = Boolean(focusedMatchParam && cand.matchId === focusedMatchParam);
                      return (
                      <div
                        key={cand.id}
                        id={cand.matchId ? `validation-match-${cand.matchId}` : undefined}
                        className={`bg-[#15151A] border rounded-lg p-4 space-y-3 ${
                          isTargetCandidate
                            ? 'border-[#DC172B] ring-1 ring-[#DC172B]/35'
                            : 'border-[#D97706]/40'
                        }`}
                      >
                        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                          <div>
                            <p className="text-xs text-[#EF3340] font-semibold">
                              {cand.tournamentName} · {cand.mode} ({cand.map})
                            </p>
                            <p className="text-base font-bold text-white">
                              {cand.teamAName} × {cand.teamBName}
                            </p>
                            <p className="text-[11px] font-mono-tabular text-[#71717A]">
                              Battle ID: {cand.battleId} · Horário: {cand.battleTime}
                              {cand.matchId && (
                                <>
                                  {' · '}
                                  <button
                                    type="button"
                                    onClick={() => setActiveTab('matches', cand.matchId)}
                                    className="text-[#E4E4E7] hover:text-white underline"
                                  >
                                    Abrir partida
                                  </button>
                                </>
                              )}
                            </p>
                          </div>
                          <div className="flex flex-wrap gap-2">
                            <button
                              type="button"
                              disabled={trackerBusy}
                              onClick={() => void handleResolveCandidate(cand, 'approve', 'teamA')}
                              className="inline-flex items-center gap-1 px-3 min-h-[38px] bg-[#16A34A] hover:bg-[#15803D] rounded-md text-xs font-semibold text-white"
                            >
                              <Check className="w-3.5 h-3.5" />
                              Vitória {cand.teamAName}
                            </button>
                            <button
                              type="button"
                              disabled={trackerBusy}
                              onClick={() => void handleResolveCandidate(cand, 'approve', 'teamB')}
                              className="inline-flex items-center gap-1 px-3 min-h-[38px] bg-[#202027] hover:bg-[#2B2B35] border border-white/15 rounded-md text-xs font-semibold text-white"
                            >
                              <Check className="w-3.5 h-3.5" />
                              Vitória {cand.teamBName}
                            </button>
                            <button
                              type="button"
                              disabled={trackerBusy}
                              onClick={() => void handleResolveCandidate(cand, 'reject')}
                              className="inline-flex items-center gap-1 px-3 min-h-[38px] bg-[#DC172B]/20 hover:bg-[#DC172B] border border-[#DC172B]/40 rounded-md text-xs font-semibold text-white"
                            >
                              <X className="w-3.5 h-3.5" />
                              Descartar
                            </button>
                          </div>
                        </div>

                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs bg-[#0D0D10] border border-white/8 rounded p-3">
                          <div>
                            <p className="text-[#71717A]">
                              Tags identificadas ({cand.teamAName}):
                            </p>
                            <p className="font-mono-tabular text-white">
                              {cand.matchedTeamATags?.join(', ') || 'Nenhuma'}
                            </p>
                            {cand.teamABrawlers?.length > 0 && (
                              <p className="text-[11px] text-[#A1A1AA] mt-0.5">
                                Brawlers: {cand.teamABrawlers.join(', ')}
                              </p>
                            )}
                          </div>
                          <div>
                            <p className="text-[#71717A]">
                              Tags identificadas ({cand.teamBName}):
                            </p>
                            <p className="font-mono-tabular text-white">
                              {cand.matchedTeamBTags?.join(', ') || 'Nenhuma'}
                            </p>
                            {cand.teamBBrawlers?.length > 0 && (
                              <p className="text-[11px] text-[#A1A1AA] mt-0.5">
                                Brawlers: {cand.teamBBrawlers.join(', ')}
                              </p>
                            )}
                          </div>
                        </div>

                        {cand.reasons?.length > 0 && (
                          <div className="text-xs text-[#D97706] space-y-0.5">
                            {cand.reasons.map((reason, i) => (
                              <p key={i}>• {reason}</p>
                            ))}
                          </div>
                        )}
                      </div>
                      );
                    })}
                  </div>
                )}
              </section>

              <section className="bg-[#15151A] border border-white/8 rounded-lg p-5 space-y-3">
                <h3 className="text-sm font-bold text-white">
                  Logs de Sincronização e Monitoramento
                </h3>
                {trackerQueryState.data.logs.length === 0 ? (
                  <p className="text-xs text-[#71717A]">
                    Nenhum ciclo do Match Tracker registrado ainda.
                  </p>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-xs">
                      <thead>
                        <tr className="text-[#71717A] border-b border-white/8">
                          <th className="py-2 text-left">Status</th>
                          <th className="py-2 text-right">Jogadores</th>
                          <th className="py-2 text-right">Novas Batalhas</th>
                          <th className="py-2 text-right">Auto-Reg</th>
                          <th className="py-2 text-right">Fila</th>
                          <th className="py-2 text-right">Erros</th>
                          <th className="py-2 text-right">Duração</th>
                        </tr>
                      </thead>
                      <tbody>
                        {trackerQueryState.data.logs.map((log) => (
                          <tr key={log.id} className="border-b border-white/5 last:border-none">
                            <td className="py-2 font-mono-tabular text-white">{log.status}</td>
                            <td className="py-2 text-right font-mono-tabular">
                              {log.syncedPlayers}
                            </td>
                            <td className="py-2 text-right font-mono-tabular">{log.newBattles}</td>
                            <td className="py-2 text-right font-mono-tabular text-[#16A34A]">
                              {log.autoMatchedGames ?? 0}
                            </td>
                            <td className="py-2 text-right font-mono-tabular text-[#D97706]">
                              {log.pendingConfirmations ?? 0}
                            </td>
                            <td className="py-2 text-right font-mono-tabular text-[#EF3340]">
                              {log.errorCount}
                            </td>
                            <td className="py-2 text-right font-mono-tabular text-[#71717A]">
                              {log.durationMs}ms
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>
            </>
          )}
        </div>
      )}

      {/* ===================================================================== */}
      {/* ABA 4: CENTRAL DO CLUBE NXF + INTELIGÊNCIA BRAWL                      */}
      {/* ===================================================================== */}
      {activeTab === 'intelligence' && (
        <div className="space-y-6">
          <ClubHubPanel
            refreshSignal={pipelineRefreshSignal}
            canScheduleTrainings={
              capabilities.isPrimaryAdmin ||
              capabilities.permissions.includes('teams.manage') ||
              capabilities.permissions.includes('trainings.manage') ||
              capabilities.isManager ||
              capabilities.isCoach
            }
            canTriggerSync={capabilities.canManageCompetitive}
            onTriggerSync={
              capabilities.canManageCompetitive
                ? () => {
                    void handleSyncBrawlNow().finally(() =>
                      setPipelineRefreshSignal((n) => n + 1)
                    );
                  }
                : undefined
            }
            syncBusy={intelBusy}
            onOpenMatch={(matchId) => {
              setSelectedMatchId(matchId);
              setActiveTab('matches', matchId);
            }}
            onOpenValidation={(matchId) => setActiveTab('validation', matchId)}
          />

          <BrawlPipelinePanel
            refreshSignal={pipelineRefreshSignal}
            onTriggerSync={
              capabilities.canManageCompetitive
                ? () => {
                    void handleSyncBrawlNow().finally(() =>
                      setPipelineRefreshSignal((n) => n + 1)
                    );
                  }
                : undefined
            }
            syncBusy={intelBusy}
            compact
          />

          <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
            <form
              onSubmit={handleLookupPlayer}
              className="lg:col-span-2 bg-[#15151A] border border-white/8 rounded-lg p-5 space-y-3"
            >
              <h2 className="text-sm font-bold text-white flex items-center gap-2">
                <Search className="w-4 h-4 text-[#EF3340]" />
                Consultar e Validar Brawl Tag (API Oficial)
              </h2>
              <div className="flex flex-col sm:flex-row gap-2">
                <input
                  type="text"
                  required
                  value={lookupTag}
                  onChange={(e) => setLookupTag(e.target.value.toUpperCase())}
                  placeholder="#2PP ou Tag do jogador"
                  className="flex-1 min-h-[42px] bg-[#0D0D10] border border-white/12 rounded-md px-3 py-2 text-xs font-mono-tabular uppercase text-white"
                />
                <button
                  type="submit"
                  disabled={intelBusy}
                  className="px-4 min-h-[42px] bg-[#DC172B] hover:bg-[#EF3340] disabled:opacity-50 rounded-md text-xs font-semibold text-white shrink-0"
                >
                  Consultar
                </button>
              </div>
              {lookupResult && (
                <div className="bg-[#0D0D10] border border-white/8 rounded-md p-3.5 space-y-2 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="font-bold text-white text-sm">
                      {lookupResult.name}{' '}
                      <span className="font-mono-tabular text-[#EF3340]">{lookupResult.tag}</span>
                    </p>
                    <span className="text-[#A1A1AA]">
                      Clube: {lookupResult.clubName || 'Sem clube'}
                    </span>
                  </div>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 font-mono-tabular">
                    <div>
                      <span className="text-[#71717A] block">Troféus</span>
                      <strong className="text-white">
                        {lookupResult.trophies.toLocaleString('pt-BR')}
                      </strong>
                    </div>
                    <div>
                      <span className="text-[#71717A] block">Recorde</span>
                      <strong className="text-white">
                        {lookupResult.highestTrophies.toLocaleString('pt-BR')}
                      </strong>
                    </div>
                    <div>
                      <span className="text-[#71717A] block">Vitórias 3v3</span>
                      <strong className="text-white">
                        {lookupResult.victories3v3.toLocaleString('pt-BR')}
                      </strong>
                    </div>
                    <div>
                      <span className="text-[#71717A] block">Brawlers</span>
                      <strong className="text-white">{lookupResult.brawlersCount}</strong>
                    </div>
                  </div>
                </div>
              )}
            </form>

            <div className="bg-[#15151A] border border-white/8 rounded-lg p-5 flex flex-col justify-between gap-3">
              <div className="space-y-1">
                <h2 className="text-sm font-bold text-white">Coleta de Stats & Battlelogs</h2>
                <p className="text-xs text-[#A1A1AA]">
                  Atualiza troféus, histórico e batalhas recentes de todos os membros com Brawl Tag aprovada.
                </p>
              </div>
              {capabilities.canManageCompetitive && (
                <button
                  type="button"
                  disabled={intelBusy}
                  onClick={() => void handleSyncBrawlNow()}
                  className="inline-flex items-center justify-center gap-1.5 px-4 min-h-[40px] bg-[#202027] hover:bg-[#2B2B35] border border-white/12 disabled:opacity-50 rounded-md text-xs font-semibold text-white"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${intelBusy ? 'animate-spin' : ''}`} />
                  Sincronizar Stats + Battlelogs
                </button>
              )}
            </div>
          </div>

          {analyticsState.status === 'loading' ? (
            <LoadingSkeleton rows={3} />
          ) : analyticsState.status === 'error' ? (
            <ErrorState
              title="Falha ao carregar Inteligência Brawl"
              description={analyticsState.message}
              onRetry={() => void loadAnalytics()}
            />
          ) : analyticsState.data.orgBrawlers.length === 0 &&
            analyticsState.data.players.length === 0 &&
            analyticsState.data.teams.length === 0 ? (
            <EmptyState
              title="Nenhuma métrica de battlelog coletada ainda"
              description="Aprove as Brawl Tags dos jogadores no NXF System e execute a sincronização para alimentar o painel de Brawlers, Mapas, Modos e Desempenho por Equipe."
            />
          ) : (
            <div className="space-y-6">
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                <div className="bg-[#15151A] border border-white/8 rounded-lg p-5 space-y-3">
                  <h3 className="text-sm font-bold text-white">
                    Brawlers Mais Utilizados & Taxa de Vitória
                  </h3>
                  <div className="overflow-x-auto">
                    <table className="w-full text-xs">
                      <thead>
                        <tr className="text-[#71717A] border-b border-white/8">
                          <th className="py-1.5 text-left">Brawler</th>
                          <th className="py-1.5 text-right">Batalhas</th>
                          <th className="py-1.5 text-right">V / D</th>
                          <th className="py-1.5 text-right">Win Rate</th>
                        </tr>
                      </thead>
                      <tbody>
                        {analyticsState.data.orgBrawlers.slice(0, 12).map((b) => (
                          <tr
                            key={b.brawlerName}
                            className="border-b border-white/5 last:border-none"
                          >
                            <td className="py-2 font-medium text-white">{b.brawlerName}</td>
                            <td className="py-2 text-right font-mono-tabular text-[#A1A1AA]">
                              {b.battles}
                            </td>
                            <td className="py-2 text-right font-mono-tabular text-[#A1A1AA]">
                              {b.wins}/{b.losses}
                            </td>
                            <td className="py-2 text-right font-mono-tabular font-semibold text-white">
                              {b.winRate}%
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>

                <div className="bg-[#15151A] border border-white/8 rounded-lg p-5 space-y-3">
                  <h3 className="text-sm font-bold text-white">Estatísticas por Modo e Mapa</h3>
                  <div className="overflow-x-auto">
                    <table className="w-full text-xs">
                      <thead>
                        <tr className="text-[#71717A] border-b border-white/8">
                          <th className="py-1.5 text-left">Mapa / Modo</th>
                          <th className="py-1.5 text-right">Jogos</th>
                          <th className="py-1.5 text-right">V / D</th>
                          <th className="py-1.5 text-right">Win Rate</th>
                        </tr>
                      </thead>
                      <tbody>
                        {analyticsState.data.orgMaps.slice(0, 12).map((m) => (
                          <tr
                            key={`${m.mode}-${m.map}`}
                            className="border-b border-white/5 last:border-none"
                          >
                            <td className="py-2">
                              <span className="font-medium text-white">{m.map}</span>
                              <span className="block text-[10px] text-[#71717A] capitalize">
                                {m.mode}
                              </span>
                            </td>
                            <td className="py-2 text-right font-mono-tabular text-[#A1A1AA]">
                              {m.battles}
                            </td>
                            <td className="py-2 text-right font-mono-tabular text-[#A1A1AA]">
                              {m.wins}/{m.losses}
                            </td>
                            <td className="py-2 text-right font-mono-tabular font-semibold text-white">
                              {m.winRate}%
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                <div className="bg-[#15151A] border border-white/8 rounded-lg p-5 space-y-3">
                  <h3 className="text-sm font-bold text-white">Desempenho Individual por Jogador</h3>
                  <div className="overflow-x-auto">
                    <table className="w-full text-xs">
                      <thead>
                        <tr className="text-[#71717A] border-b border-white/8">
                          <th className="py-1.5 text-left">Jogador</th>
                          <th className="py-1.5 text-right">Batalhas</th>
                          <th className="py-1.5 text-right">V / D</th>
                          <th className="py-1.5 text-right">WR</th>
                        </tr>
                      </thead>
                      <tbody>
                        {analyticsState.data.players.map((p) => (
                          <tr key={p.uid} className="border-b border-white/5 last:border-none">
                            <td className="py-2">
                              <span className="font-medium text-white">
                                {p.displayName || p.uid}
                              </span>
                              <span className="block text-[10px] font-mono-tabular text-[#71717A]">
                                {p.brawlTag}
                              </span>
                            </td>
                            <td className="py-2 text-right font-mono-tabular text-[#A1A1AA]">
                              {p.totalBattles}
                            </td>
                            <td className="py-2 text-right font-mono-tabular text-[#A1A1AA]">
                              {p.wins}/{p.losses}
                            </td>
                            <td className="py-2 text-right font-mono-tabular font-semibold text-white">
                              {p.winRate}%
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>

                <div className="bg-[#15151A] border border-white/8 rounded-lg p-5 space-y-3">
                  <h3 className="text-sm font-bold text-white">Desempenho Coletivo por Equipe</h3>
                  <div className="overflow-x-auto">
                    <table className="w-full text-xs">
                      <thead>
                        <tr className="text-[#71717A] border-b border-white/8">
                          <th className="py-1.5 text-left">Equipe</th>
                          <th className="py-1.5 text-right">Batalhas</th>
                          <th className="py-1.5 text-right">Squads</th>
                          <th className="py-1.5 text-right">WR</th>
                        </tr>
                      </thead>
                      <tbody>
                        {analyticsState.data.teams.map((tm) => (
                          <tr key={tm.teamId} className="border-b border-white/5 last:border-none">
                            <td className="py-2 font-medium text-white">{tm.teamName}</td>
                            <td className="py-2 text-right font-mono-tabular text-[#A1A1AA]">
                              {tm.totalBattles}
                            </td>
                            <td className="py-2 text-right font-mono-tabular text-[#A1A1AA]">
                              {tm.squadBattles}
                            </td>
                            <td className="py-2 text-right font-mono-tabular font-semibold text-white">
                              {tm.winRate}%
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
