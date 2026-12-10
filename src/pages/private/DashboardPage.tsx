import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  AlertCircle,
  ArrowRight,
  Bell,
  Calendar,
  CalendarClock,
  Check,
  CheckCircle2,
  Clock,
  RefreshCw,
  Server,
  Users,
  Wrench,
} from 'lucide-react';
import {
  collection,
  doc,
  limit,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
} from 'firebase/firestore';
import { db } from '../../lib/firebase';
import { apiFetch } from '../../lib/apiClient';
import { useAuth } from '../../context/AuthContext';
import { ROLE_LABELS } from '../../lib/permissions';
import { buildPanelNavigation } from '../../lib/panelNavigation';
import {
  describeBrawlDiagnostic,
  type BrawlStatusSnapshot,
} from '../../lib/brawlDiagnostics';
import {
  fetchMatchTrackerStatus,
  type MatchTrackerCandidateItem,
} from '../../lib/competitiveService';
import {
  formatPtBrDateTime,
  selectMemberNextMatch,
  selectMemberNextTraining,
} from '../../lib/publicPortalHelpers';
import { ErrorState, LoadingSkeleton } from '../../components/common/StateViews';
import { AdminPageHeader } from '../../components/common/AdminUi';
import type {
  Application,
  Attendance,
  Match,
  NotificationItem,
  Team,
  TeamMembership,
  Training,
} from '../../types/nxf';

type QueryState<T> =
  | { status: 'loading' }
  | { status: 'ready'; data: T }
  | { status: 'error'; message: string };

interface OperationalPendency {
  id: string;
  title: string;
  detail: string;
  count: number;
  countLabel: string;
  severity: 'high' | 'medium';
  actionLabel: string;
  to: string;
}

export function DashboardPage() {
  const { firebaseUser, userDoc, publicProfile, capabilities, systemSettings } = useAuth();
  const [reloadKey, setReloadKey] = useState(0);

  const [teamsState, setTeamsState] = useState<QueryState<Team[]>>({ status: 'loading' });
  const [membershipsState, setMembershipsState] = useState<QueryState<TeamMembership[]>>({
    status: 'loading',
  });
  const [applicationsState, setApplicationsState] = useState<QueryState<Application[]>>({
    status: 'loading',
  });
  const [trackerState, setTrackerState] = useState<QueryState<MatchTrackerCandidateItem[]>>({
    status: 'loading',
  });
  const [liveMatchesState, setLiveMatchesState] = useState<QueryState<Match[]>>({
    status: 'loading',
  });
  const [scheduledMatchesListState, setScheduledMatchesListState] = useState<
    QueryState<Match[]>
  >({
    status: 'loading',
  });
  const [memberTrainingsState, setMemberTrainingsState] = useState<QueryState<Training[]>>({
    status: 'loading',
  });
  const [myAttendanceByTraining, setMyAttendanceByTraining] = useState<
    Record<string, Attendance>
  >({});
  const [quickConfirmState, setQuickConfirmState] = useState<
    | { status: 'idle' }
    | { status: 'saving' }
    | { status: 'saved'; message: string }
    | { status: 'error'; message: string }
  >({ status: 'idle' });
  const [unreadNotificationsState, setUnreadNotificationsState] = useState<
    QueryState<NotificationItem[]>
  >({
    status: 'loading',
  });
  const [brawlDiagState, setBrawlDiagState] = useState<
    | { status: 'idle' }
    | { status: 'loading' }
    | { status: 'ready'; data: BrawlStatusSnapshot }
    | { status: 'error'; message: string }
  >({ status: 'idle' });

  const canViewSupercellDiagnostics =
    capabilities.isAnyAdmin || capabilities.canAccessSystem;

  const hasGlobalRecruitment =
    capabilities.isPrimaryAdmin ||
    capabilities.permissions.includes('recruitment.manage');

  const scopedRecruitmentTeams = useMemo(
    () => capabilities.teamIds.slice(0, 10),
    [capabilities.teamIds]
  );

  // Assinaturas Firestore com tratamento explícito de carregamento e erro
  useEffect(() => {
    if (!firebaseUser) return;
    const unsubs: Array<() => void> = [];

    setTeamsState({ status: 'loading' });
    setMembershipsState({ status: 'loading' });
    setLiveMatchesState({ status: 'loading' });
    setScheduledMatchesListState({ status: 'loading' });
    setUnreadNotificationsState({ status: 'loading' });
    setMemberTrainingsState({ status: 'loading' });

    unsubs.push(
      onSnapshot(
        query(collection(db, 'teams'), limit(100)),
        (snap) => {
          const list = snap.docs.map((d) => ({
            id: d.id,
            ...(d.data() as Omit<Team, 'id'>),
          }));
          setTeamsState({ status: 'ready', data: list });
        },
        (err) => {
          setTeamsState({
            status: 'error',
            message: err.message || 'Falha ao consultar equipes no Firestore.',
          });
        }
      )
    );

    unsubs.push(
      onSnapshot(
        query(
          collection(db, 'teamMemberships'),
          where('status', '==', 'active'),
          limit(300)
        ),
        (snap) => {
          const list = snap.docs.map((d) => ({
            id: d.id,
            ...(d.data() as TeamMembership),
          }));
          setMembershipsState({ status: 'ready', data: list });
        },
        (err) => {
          setMembershipsState({
            status: 'error',
            message: err.message || 'Falha ao consultar elencos ativos.',
          });
        }
      )
    );

    unsubs.push(
      onSnapshot(
        query(
          collection(db, 'matches'),
          where('status', '==', 'live_manual'),
          limit(50)
        ),
        (snap) => {
          const list = snap.docs.map((d) => ({
            id: d.id,
            ...(d.data() as Omit<Match, 'id'>),
          }));
          setLiveMatchesState({ status: 'ready', data: list });
        },
        (err) => {
          setLiveMatchesState({
            status: 'error',
            message: err.message || 'Falha ao consultar partidas em andamento.',
          });
        }
      )
    );

    unsubs.push(
      onSnapshot(
        query(
          collection(db, 'matches'),
          where('status', '==', 'scheduled'),
          limit(50)
        ),
        (snap) => {
          setScheduledMatchesListState({
            status: 'ready',
            data: snap.docs.map((d) => ({
              id: d.id,
              ...(d.data() as Omit<Match, 'id'>),
            })),
          });
        },
        (err) => {
          setScheduledMatchesListState({
            status: 'error',
            message: err.message || 'Falha ao consultar agenda competitiva.',
          });
        }
      )
    );

    unsubs.push(
      onSnapshot(
        query(
          collection(db, 'notifications'),
          where('recipientUid', '==', firebaseUser.uid),
          where('read', '==', false),
          limit(50)
        ),
        (snap) => {
          const items = snap.docs.map((d) => ({
            id: d.id,
            ...(d.data() as Omit<NotificationItem, 'id'>),
          }));
          setUnreadNotificationsState({ status: 'ready', data: items });
        },
        (err) => {
          setUnreadNotificationsState({
            status: 'error',
            message: err.message || 'Falha ao consultar avisos não lidos.',
          });
        }
      )
    );

    // Respostas de presença do próprio integrante
    unsubs.push(
      onSnapshot(
        query(
          collection(db, 'attendance'),
          where('uid', '==', firebaseUser.uid),
          limit(50)
        ),
        (snap) => {
          const byTraining: Record<string, Attendance> = {};
          snap.docs.forEach((d) => {
            const att = { id: d.id, ...(d.data() as Omit<Attendance, 'id'>) };
            byTraining[att.trainingId] = att;
          });
          setMyAttendanceByTraining(byTraining);
        },
        () => {}
      )
    );

    // Candidaturas novas (somente para cargos que gerenciam recrutamento)
    if (capabilities.canManageRecruitment) {
      if (hasGlobalRecruitment) {
        setApplicationsState({ status: 'loading' });
        unsubs.push(
          onSnapshot(
            query(
              collection(db, 'applications'),
              where('stage', '==', 'recebida'),
              limit(100)
            ),
            (snap) => {
              const list = snap.docs.map((d) => ({
                id: d.id,
                ...(d.data() as Omit<Application, 'id'>),
              }));
              setApplicationsState({ status: 'ready', data: list });
            },
            (err) => {
              setApplicationsState({
                status: 'error',
                message: err.message || 'Falha ao consultar candidaturas novas.',
              });
            }
          )
        );
      } else if (scopedRecruitmentTeams.length > 0) {
        setApplicationsState({ status: 'loading' });
        unsubs.push(
          onSnapshot(
            query(
              collection(db, 'applications'),
              where('teamId', 'in', scopedRecruitmentTeams),
              limit(100)
            ),
            (snap) => {
              const list = snap.docs
                .map((d) => ({
                  id: d.id,
                  ...(d.data() as Omit<Application, 'id'>),
                }))
                .filter((a) => a.stage === 'recebida');
              setApplicationsState({ status: 'ready', data: list });
            },
            (err) => {
              setApplicationsState({
                status: 'error',
                message: err.message || 'Falha ao consultar candidaturas da sua equipe.',
              });
            }
          )
        );
      } else {
        setApplicationsState({ status: 'ready', data: [] });
      }
    } else {
      setApplicationsState({ status: 'ready', data: [] });
    }

    return () => unsubs.forEach((u) => u());
  }, [
    firebaseUser,
    reloadKey,
    capabilities.canManageRecruitment,
    capabilities.canManageCompetitive,
    hasGlobalRecruitment,
    scopedRecruitmentTeams,
  ]);

  // Fila de validação do Match Tracker via endpoint autorizado do backend
  // (mesma fonte da Central Competitiva, evitando falhas de permissão direta no cliente)
  const loadTrackerQueue = useCallback(async () => {
    if (!firebaseUser || !capabilities.canManageCompetitive) {
      setTrackerState({ status: 'ready', data: [] });
      return;
    }
    setTrackerState({ status: 'loading' });
    try {
      const data = await fetchMatchTrackerStatus();
      setTrackerState({ status: 'ready', data: data.pendingCandidates || [] });
    } catch (err) {
      setTrackerState({
        status: 'error',
        message:
          err instanceof Error
            ? err.message
            : 'Falha ao consultar fila de validação de resultados no servidor.',
      });
    }
  }, [firebaseUser, capabilities.canManageCompetitive]);

  useEffect(() => {
    void loadTrackerQueue();
  }, [loadTrackerQueue, reloadKey]);

  // Diagnóstico da integração Supercell apenas para cargos autorizados
  const loadBrawlDiagnostics = useCallback(async () => {
    if (!firebaseUser || !canViewSupercellDiagnostics) {
      setBrawlDiagState({ status: 'idle' });
      return;
    }
    setBrawlDiagState({ status: 'loading' });
    try {
      const data = await apiFetch<BrawlStatusSnapshot>('/api/brawl/status');
      setBrawlDiagState({ status: 'ready', data });
    } catch (err) {
      setBrawlDiagState({
        status: 'error',
        message:
          err instanceof Error
            ? err.message
            : 'Diagnóstico da API Supercell indisponível no momento.',
      });
    }
  }, [firebaseUser, canViewSupercellDiagnostics]);

  useEffect(() => {
    void loadBrawlDiagnostics();
  }, [loadBrawlDiagnostics, reloadKey]);

  const handleRetryAll = () => {
    setReloadKey((k) => k + 1);
  };

  // Equipes ativas (compatível com documentos legados sem campo `active`)
  const activeTeams = useMemo(() => {
    if (teamsState.status !== 'ready') return null;
    return teamsState.data.filter((t) => t.active !== false);
  }, [teamsState]);

  const teamsWithoutRoster = useMemo(() => {
    if (!activeTeams || membershipsState.status !== 'ready') return null;
    const populatedTeamIds = new Set(membershipsState.data.map((m) => m.teamId));
    return activeTeams.filter((t) => !populatedTeamIds.has(t.id));
  }, [activeTeams, membershipsState]);

  const uniqueSportingMembersCount = useMemo(() => {
    if (membershipsState.status !== 'ready') return undefined;
    return new Set(membershipsState.data.map((m) => m.uid)).size;
  }, [membershipsState]);

  // Equipes vinculadas ao integrante (prioriza capabilities.teamIds e memberships ativos do próprio UID)
  const memberTeamIds = useMemo(() => {
    const ids = new Set<string>(capabilities.teamIds);
    if (firebaseUser && membershipsState.status === 'ready') {
      membershipsState.data.forEach((m) => {
        if (m.uid === firebaseUser.uid && m.status === 'active') {
          ids.add(m.teamId);
        }
      });
    }
    return Array.from(ids);
  }, [capabilities.teamIds, firebaseUser, membershipsState]);

  const memberTeamNames = useMemo(() => {
    if (!activeTeams) return [];
    const set = new Set(memberTeamIds);
    return activeTeams.filter((t) => set.has(t.id)).map((t) => t.name);
  }, [activeTeams, memberTeamIds]);

  const memberTeamIdsKey = memberTeamIds.slice(0, 10).join(',');

  // Próximos treinos da(s) equipe(s) vinculada(s) ao integrante (usa claims + teamMemberships)
  useEffect(() => {
    if (!firebaseUser) return;
    const scoped = memberTeamIdsKey ? memberTeamIdsKey.split(',') : [];
    if (scoped.length === 0) {
      setMemberTrainingsState({ status: 'ready', data: [] });
      return;
    }
    setMemberTrainingsState({ status: 'loading' });
    const unsub = onSnapshot(
      query(
        collection(db, 'trainings'),
        where('teamId', 'in', scoped),
        orderBy('scheduledAt', 'desc'),
        limit(20)
      ),
      (snap) => {
        setMemberTrainingsState({
          status: 'ready',
          data: snap.docs.map((d) => ({
            id: d.id,
            ...(d.data() as Omit<Training, 'id'>),
          })),
        });
      },
      (err) => {
        setMemberTrainingsState({
          status: 'error',
          message: err.message || 'Falha ao consultar treinos da sua equipe.',
        });
      }
    );
    return () => unsub();
  }, [firebaseUser, memberTeamIdsKey, reloadKey]);

  const memberNextTraining = useMemo(() => {
    if (memberTrainingsState.status !== 'ready') return null;
    return selectMemberNextTraining(memberTrainingsState.data, memberTeamIds);
  }, [memberTrainingsState, memberTeamIds]);

  const memberNextMatch = useMemo(() => {
    const pool: Match[] = [
      ...(liveMatchesState.status === 'ready' ? liveMatchesState.data : []),
      ...(scheduledMatchesListState.status === 'ready'
        ? scheduledMatchesListState.data
        : []),
    ];
    return selectMemberNextMatch(pool, memberTeamIds);
  }, [liveMatchesState, scheduledMatchesListState, memberTeamIds]);

  const handleQuickConfirmTraining = async (training: Training) => {
    if (!firebaseUser || quickConfirmState.status === 'saving') return;
    setQuickConfirmState({ status: 'saving' });
    const docId = `${training.id}_${firebaseUser.uid}`;
    const existingAtt = myAttendanceByTraining[training.id];
    const cleanNick = (
      publicProfile?.nickname ||
      userDoc?.displayName ||
      'Jogador'
    ).slice(0, 32);

    try {
      if (existingAtt) {
        await updateDoc(doc(db, 'attendance', docId), {
          nickname: cleanNick,
          playerStatus: 'confirmed',
          justification: '',
          updatedAt: serverTimestamp(),
        });
      } else {
        await setDoc(doc(db, 'attendance', docId), {
          trainingId: training.id,
          teamId: training.teamId,
          uid: firebaseUser.uid,
          nickname: cleanNick,
          playerStatus: 'confirmed',
          justification: '',
          coachVerifiedStatus: 'unmarked',
          updatedAt: serverTimestamp(),
        });
      }
      setQuickConfirmState({
        status: 'saved',
        message: 'Presença confirmada e salva.',
      });
    } catch {
      setQuickConfirmState({
        status: 'error',
        message: 'Não foi possível salvar sua confirmação. Abra o treino e tente novamente.',
      });
    }
  };

  // Constrói lista confirmada de pendências operacionais
  const pendencies = useMemo<OperationalPendency[]>(() => {
    const items: OperationalPendency[] = [];

    if (teamsWithoutRoster && teamsWithoutRoster.length > 0) {
      const sampleNames = teamsWithoutRoster
        .slice(0, 3)
        .map((t) => t.name || t.id)
        .join(', ');
      const extraCount =
        teamsWithoutRoster.length > 3 ? ` e +${teamsWithoutRoster.length - 3}` : '';
      const targetUrl =
        teamsWithoutRoster.length === 1
          ? `/painel/organizacao?team=${encodeURIComponent(teamsWithoutRoster[0].id)}`
          : '/painel/organizacao';

      items.push({
        id: 'teams-without-roster',
        title:
          teamsWithoutRoster.length === 1
            ? 'Equipe sem elenco vinculado'
            : 'Equipes sem elenco vinculado',
        detail: `Sem integrantes ativos: ${sampleNames}${extraCount}.`,
        count: teamsWithoutRoster.length,
        countLabel:
          teamsWithoutRoster.length === 1 ? '1 equipe' : `${teamsWithoutRoster.length} equipes`,
        severity: 'high',
        actionLabel: capabilities.canManageOrg ? 'Vincular elenco' : 'Ver equipes',
        to: targetUrl,
      });
    }

    if (
      capabilities.canManageRecruitment &&
      applicationsState.status === 'ready' &&
      applicationsState.data.length > 0
    ) {
      const count = applicationsState.data.length;
      items.push({
        id: 'new-applications',
        title: 'Candidaturas novas aguardando triagem',
        detail:
          count === 1
            ? `Candidatura recebida de ${applicationsState.data[0].applicantName || 'candidato'}.`
            : `${count} candidaturas recebidas aguardando avaliação inicial.`,
        count,
        countLabel: count === 1 ? '1 candidatura' : `${count} candidaturas`,
        severity: 'high',
        actionLabel: 'Avaliar candidaturas',
        to: '/painel/recrutamento',
      });
    }

    if (
      capabilities.canManageCompetitive &&
      trackerState.status === 'ready' &&
      trackerState.data.length > 0
    ) {
      const count = trackerState.data.length;
      const firstCand = trackerState.data[0];
      const validationTarget =
        count === 1 && firstCand.matchId
          ? `/painel/competitivo?tab=validation&match=${encodeURIComponent(firstCand.matchId)}`
          : '/painel/competitivo?tab=validation';
      items.push({
        id: 'tracker-validation',
        title: 'Resultados aguardando validação no Match Tracker',
        detail:
          count === 1
            ? `${firstCand.teamAName} × ${firstCand.teamBName} aguarda confirmação administrativa.`
            : `${count} batalhas detectadas exigem confirmação manual antes de contar no placar.`,
        count,
        countLabel: count === 1 ? '1 resultado' : `${count} resultados`,
        severity: 'high',
        actionLabel: count === 1 ? 'Revisar resultado' : 'Validar resultados',
        to: validationTarget,
      });
    }

    if (
      capabilities.canManageCompetitive &&
      liveMatchesState.status === 'ready' &&
      liveMatchesState.data.length > 0
    ) {
      const count = liveMatchesState.data.length;
      const firstMatch = liveMatchesState.data[0];
      const matchTarget =
        count === 1 && firstMatch.id
          ? `/painel/competitivo?tab=matches&match=${encodeURIComponent(firstMatch.id)}`
          : '/painel/competitivo?tab=matches';
      items.push({
        id: 'live-matches',
        title: 'Confrontos em andamento sem encerramento',
        detail:
          count === 1
            ? `${firstMatch.teamAName || firstMatch.teamName} × ${firstMatch.teamBName || firstMatch.opponentName} ainda está em aberto.`
            : `${count} partidas em andamento aguardam fechamento do placar oficial.`,
        count,
        countLabel: count === 1 ? '1 partida' : `${count} partidas`,
        severity: 'medium',
        actionLabel: count === 1 ? 'Abrir confronto' : 'Atualizar placares',
        to: matchTarget,
      });
    }

    if (
      unreadNotificationsState.status === 'ready' &&
      unreadNotificationsState.data.length > 0
    ) {
      const count = unreadNotificationsState.data.length;
      items.push({
        id: 'unread-notifications',
        title: 'Avisos não lidos na sua conta',
        detail:
          count === 1
            ? 'Você possui 1 notificação pendente de leitura.'
            : `Você possui ${count} notificações pendentes de leitura.`,
        count,
        countLabel: count === 1 ? '1 aviso' : `${count} avisos`,
        severity: 'medium',
        actionLabel: 'Abrir avisos',
        to: '/painel/notificacoes',
      });
    }

    if (userDoc?.brawlTagStatus === 'rejected') {
      items.push({
        id: 'brawl-tag-rejected',
        title: 'Sua Brawl Tag precisa de revisão',
        detail:
          'A solicitação anterior foi recusada. Atualize sua tag no perfil para reenviar.',
        count: 1,
        countLabel: '1 ajuste',
        severity: 'medium',
        actionLabel: 'Revisar perfil',
        to: '/painel/perfil',
      });
    }

    return items;
  }, [
    teamsWithoutRoster,
    capabilities.canManageOrg,
    capabilities.canManageRecruitment,
    capabilities.canManageCompetitive,
    applicationsState,
    trackerState,
    liveMatchesState,
    unreadNotificationsState,
    userDoc?.brawlTagStatus,
  ]);

  const pendencyErrors = useMemo(() => {
    const errors: Array<{ label: string; message: string }> = [];
    if (teamsState.status === 'error') {
      errors.push({ label: 'Equipes', message: teamsState.message });
    }
    if (membershipsState.status === 'error') {
      errors.push({ label: 'Elencos', message: membershipsState.message });
    }
    if (capabilities.canManageRecruitment && applicationsState.status === 'error') {
      errors.push({ label: 'Candidaturas', message: applicationsState.message });
    }
    if (capabilities.canManageCompetitive && trackerState.status === 'error') {
      errors.push({ label: 'Validação de resultados', message: trackerState.message });
    }
    if (capabilities.canManageCompetitive && liveMatchesState.status === 'error') {
      errors.push({ label: 'Partidas em andamento', message: liveMatchesState.message });
    }
    if (unreadNotificationsState.status === 'error') {
      errors.push({ label: 'Avisos', message: unreadNotificationsState.message });
    }
    return errors;
  }, [
    teamsState,
    membershipsState,
    applicationsState,
    trackerState,
    liveMatchesState,
    unreadNotificationsState,
    capabilities.canManageRecruitment,
    capabilities.canManageCompetitive,
  ]);

  const isCheckingPendencies =
    teamsState.status === 'loading' ||
    membershipsState.status === 'loading' ||
    unreadNotificationsState.status === 'loading' ||
    (capabilities.canManageRecruitment && applicationsState.status === 'loading') ||
    (capabilities.canManageCompetitive &&
      (trackerState.status === 'loading' || liveMatchesState.status === 'loading'));

  // Atalhos secundários (exclui o próprio /painel para evitar redundância)
  const secondaryShortcuts = useMemo(() => {
    const groups = buildPanelNavigation(capabilities);
    return groups.flatMap((g) =>
      g.items
        .filter((item) => item.to !== '/painel')
        .map((item) => ({ ...item, groupLabel: g.label }))
    );
  }, [capabilities]);

  const renderMetricValue = (
    state: 'loading' | 'ready' | 'error',
    value?: number
  ) => {
    if (state === 'loading') {
      return (
        <span
          className="inline-block h-7 w-12 rounded bg-[#202027] animate-pulse align-middle"
          aria-label="Carregando"
        />
      );
    }
    if (state === 'error') {
      return (
        <span className="text-sm font-medium text-[#EF3340]">Indisponível</span>
      );
    }
    return (
      <span className="font-mono-tabular text-2xl font-bold text-white">
        {value}
      </span>
    );
  };

  return (
    <div className="space-y-8">
      <AdminPageHeader
        groupLabel="Visão Geral"
        title="Visão Geral Operacional"
        description={`Acesso ativo como ${capabilities.roles.map((r) => ROLE_LABELS[r]).join(' · ')}.`}
        actions={
          <button
            type="button"
            onClick={handleRetryAll}
            className="inline-flex items-center gap-2 px-3.5 min-h-[44px] sm:min-h-[40px] rounded-md bg-[#15151A] hover:bg-[#202027] border border-white/10 text-xs font-semibold text-[#D4D4D8] hover:text-white transition-colors whitespace-nowrap"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span>Atualizar painel</span>
          </button>
        }
      />

      {/* Área do Integrante: Próximo Treino, Próxima Partida e Avisos Não Lidos */}
      <section aria-labelledby="member-agenda-heading" className="space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-baseline justify-between gap-1">
          <div>
            <h2
              id="member-agenda-heading"
              className="font-display text-2xl font-bold text-white"
            >
              Agenda do Integrante
            </h2>
            <p className="text-sm text-[#A1A1AA]">
              {memberTeamNames.length > 0
                ? `Compromissos vinculados a: ${memberTeamNames.join(', ')}.`
                : 'Seus próximos compromissos de treino, partida e avisos.'}
            </p>
          </div>
          {memberTeamIds.length > 0 && (
            <Link
              to="/painel/treinamentos"
              className="text-xs text-[#A1A1AA] hover:text-white whitespace-nowrap"
            >
              Ver todos os treinos
            </Link>
          )}
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
          {/* Card 1: Próximo Treino */}
          <div className="bg-[#15151A] border border-white/10 rounded-lg p-5 flex flex-col justify-between gap-4">
            <div className="space-y-2.5">
              <div className="flex items-center justify-between gap-2 text-xs">
                <span className="inline-flex items-center gap-1.5 font-semibold text-[#EF3340]">
                  <CalendarClock className="w-3.5 h-3.5" />
                  Próximo treino
                </span>
                {memberNextTraining && (
                  <span className="font-mono-tabular text-[#A1A1AA]">
                    {memberNextTraining.durationMinutes
                      ? `${memberNextTraining.durationMinutes} min`
                      : ''}
                  </span>
                )}
              </div>

              {memberTeamIds.length === 0 ? (
                <div className="space-y-1.5">
                  <p className="text-sm font-semibold text-white">
                    Sem equipe vinculada
                  </p>
                  <p className="text-xs text-[#A1A1AA] leading-relaxed">
                    Assim que sua conta for vinculada a uma equipe ativa pela organização, os treinos aparecerão aqui.
                  </p>
                </div>
              ) : memberTrainingsState.status === 'loading' ? (
                <LoadingSkeleton rows={1} />
              ) : memberTrainingsState.status === 'error' ? (
                <p className="text-xs text-[#EF3340]">{memberTrainingsState.message}</p>
              ) : !memberNextTraining ? (
                <div className="space-y-1">
                  <p className="text-sm font-semibold text-white">
                    Nenhum treino agendado
                  </p>
                  <p className="text-xs text-[#A1A1AA]">
                    Sua equipe ainda não possui sessões futuras agendadas.
                  </p>
                </div>
              ) : (
                (() => {
                  const dt = formatPtBrDateTime(memberNextTraining.scheduledAt);
                  const myAtt = myAttendanceByTraining[memberNextTraining.id];
                  const statusLabel =
                    myAtt?.playerStatus === 'confirmed'
                      ? 'Presença confirmada'
                      : myAtt?.playerStatus === 'declined'
                        ? 'Ausência justificada'
                        : 'Aguardando sua confirmação';
                  return (
                    <div className="space-y-2">
                      <p className="text-xs text-[#A1A1AA]">
                        {memberNextTraining.teamName || memberNextTraining.teamId} ·{' '}
                        <span className="font-mono-tabular text-[#E4E4E7]">
                          {dt.fullLabel}
                        </span>
                      </p>
                      <h3 className="text-base font-bold text-white leading-snug">
                        {memberNextTraining.title}
                      </h3>
                      <p
                        className={`text-xs font-medium ${
                          myAtt?.playerStatus === 'confirmed'
                            ? 'text-emerald-400'
                            : myAtt?.playerStatus === 'declined'
                              ? 'text-amber-400'
                              : 'text-[#D4D4D8]'
                        }`}
                      >
                        Sua resposta: {statusLabel}
                      </p>
                      {quickConfirmState.status === 'saved' && (
                        <p className="text-xs text-emerald-400">
                          {quickConfirmState.message}
                        </p>
                      )}
                      {quickConfirmState.status === 'error' && (
                        <p className="text-xs text-[#EF3340]">
                          {quickConfirmState.message}
                        </p>
                      )}
                    </div>
                  );
                })()
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2 pt-3 border-t border-white/8">
              {memberNextTraining ? (
                <>
                  {myAttendanceByTraining[memberNextTraining.id]?.playerStatus !==
                    'confirmed' && (
                    <button
                      type="button"
                      disabled={quickConfirmState.status === 'saving'}
                      onClick={() => void handleQuickConfirmTraining(memberNextTraining)}
                      className="inline-flex items-center justify-center gap-1.5 px-3.5 min-h-[42px] bg-[#DC172B] hover:bg-[#EF3340] disabled:opacity-50 text-white text-xs font-semibold rounded-md transition-colors flex-1 sm:flex-initial"
                    >
                      <Check className="w-3.5 h-3.5" />
                      {quickConfirmState.status === 'saving'
                        ? 'Salvando...'
                        : 'Confirmar presença'}
                    </button>
                  )}
                  <Link
                    to={`/painel/treinamentos?training=${encodeURIComponent(memberNextTraining.id)}`}
                    className="inline-flex items-center justify-center gap-1.5 px-3.5 min-h-[42px] bg-[#202027] hover:bg-[#2B2B35] border border-white/10 text-xs font-semibold text-white rounded-md transition-colors flex-1 sm:flex-initial"
                  >
                    <span>Abrir treino</span>
                    <ArrowRight className="w-3.5 h-3.5" />
                  </Link>
                </>
              ) : memberTeamIds.length === 0 ? (
                <Link
                  to={capabilities.canManageOrg ? '/painel/organizacao' : '/painel/perfil'}
                  className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#E4E4E7] hover:text-white"
                >
                  <Users className="w-3.5 h-3.5" />
                  <span>
                    {capabilities.canManageOrg
                      ? 'Gerenciar vínculos de elenco'
                      : 'Ver meu perfil'}
                  </span>
                </Link>
              ) : (
                <Link
                  to="/painel/treinamentos"
                  className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#E4E4E7] hover:text-white"
                >
                  <span>Abrir agenda de treinos</span>
                  <ArrowRight className="w-3.5 h-3.5" />
                </Link>
              )}
            </div>
          </div>

          {/* Card 2: Próxima Partida da Equipe */}
          <div className="bg-[#15151A] border border-white/10 rounded-lg p-5 flex flex-col justify-between gap-4">
            <div className="space-y-2.5">
              <div className="flex items-center justify-between gap-2 text-xs">
                <span className="inline-flex items-center gap-1.5 font-semibold text-[#EF3340]">
                  <Calendar className="w-3.5 h-3.5" />
                  Próxima partida
                </span>
                {memberNextMatch && (
                  <span className="font-mono-tabular text-[#A1A1AA]">
                    {memberNextMatch.format}
                  </span>
                )}
              </div>

              {memberTeamIds.length === 0 ? (
                <div className="space-y-1.5">
                  <p className="text-sm font-semibold text-white">
                    Sem vínculo competitivo
                  </p>
                  <p className="text-xs text-[#A1A1AA] leading-relaxed">
                    Os confrontos da sua equipe serão listados aqui após a vinculação ao elenco.
                  </p>
                </div>
              ) : scheduledMatchesListState.status === 'loading' ? (
                <LoadingSkeleton rows={1} />
              ) : scheduledMatchesListState.status === 'error' ? (
                <p className="text-xs text-[#EF3340]">
                  {scheduledMatchesListState.message}
                </p>
              ) : !memberNextMatch ? (
                <div className="space-y-1">
                  <p className="text-sm font-semibold text-white">
                    Nenhuma partida agendada
                  </p>
                  <p className="text-xs text-[#A1A1AA]">
                    Não há confrontos futuros cadastrados para a sua equipe no momento.
                  </p>
                </div>
              ) : (
                (() => {
                  const dt = formatPtBrDateTime(memberNextMatch.scheduledAt);
                  return (
                    <div className="space-y-2">
                      <p className="text-xs text-[#A1A1AA]">
                        {memberNextMatch.tournamentName || 'Confronto oficial NXF'}
                        {memberNextMatch.status === 'live_manual'
                          ? ' · Em andamento'
                          : ''}
                      </p>
                      <h3 className="text-base font-bold text-white leading-snug">
                        {memberNextMatch.teamAName || memberNextMatch.teamName} vs{' '}
                        {memberNextMatch.teamBName || memberNextMatch.opponentName}
                      </h3>
                      <p className="text-xs font-mono-tabular text-[#D4D4D8] inline-flex items-center gap-1.5">
                        <Clock className="w-3.5 h-3.5 text-[#A1A1AA]" />
                        {dt.fullLabel}
                      </p>
                    </div>
                  );
                })()
              )}
            </div>

            <div className="pt-3 border-t border-white/8">
              {memberNextMatch ? (
                <Link
                  to={
                    memberNextMatch.isPublic
                      ? `/competitivo/partidas/${encodeURIComponent(memberNextMatch.id)}`
                      : `/painel/competitivo?tab=matches&match=${encodeURIComponent(memberNextMatch.id)}`
                  }
                  className="inline-flex items-center justify-center gap-1.5 px-3.5 min-h-[42px] bg-[#202027] hover:bg-[#DC172B] border border-white/10 text-xs font-semibold text-white rounded-md transition-colors w-full sm:w-auto"
                >
                  <span>Ver detalhes da partida</span>
                  <ArrowRight className="w-3.5 h-3.5" />
                </Link>
              ) : (
                <Link
                  to="/competitivo"
                  className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#E4E4E7] hover:text-white"
                >
                  <span>Consultar calendário público</span>
                  <ArrowRight className="w-3.5 h-3.5" />
                </Link>
              )}
            </div>
          </div>

          {/* Card 3: Avisos Não Lidos */}
          <div className="bg-[#15151A] border border-white/10 rounded-lg p-5 flex flex-col justify-between gap-4">
            <div className="space-y-2.5">
              <div className="flex items-center justify-between gap-2 text-xs">
                <span className="inline-flex items-center gap-1.5 font-semibold text-[#EF3340]">
                  <Bell className="w-3.5 h-3.5" />
                  Avisos não lidos
                </span>
                {unreadNotificationsState.status === 'ready' && (
                  <span className="font-mono-tabular font-bold text-white">
                    {unreadNotificationsState.data.length}
                  </span>
                )}
              </div>

              {unreadNotificationsState.status === 'loading' ? (
                <LoadingSkeleton rows={1} />
              ) : unreadNotificationsState.status === 'error' ? (
                <p className="text-xs text-[#EF3340]">
                  {unreadNotificationsState.message}
                </p>
              ) : unreadNotificationsState.data.length === 0 ? (
                <div className="space-y-1">
                  <p className="text-sm font-semibold text-white">
                    Tudo lido por aqui
                  </p>
                  <p className="text-xs text-[#A1A1AA]">
                    Você não possui comunicados ou alertas pendentes de leitura.
                  </p>
                </div>
              ) : (
                <div className="space-y-1.5">
                  <p className="text-sm font-bold text-white line-clamp-1">
                    {unreadNotificationsState.data[0].title}
                  </p>
                  <p className="text-xs text-[#A1A1AA] line-clamp-2">
                    {unreadNotificationsState.data[0].body}
                  </p>
                  {unreadNotificationsState.data.length > 1 && (
                    <p className="text-[11px] font-mono-tabular text-[#71717A]">
                      +{unreadNotificationsState.data.length - 1} outro(s) aviso(s) não lido(s)
                    </p>
                  )}
                </div>
              )}
            </div>

            <div className="pt-3 border-t border-white/8">
              <Link
                to="/painel/notificacoes"
                className="inline-flex items-center justify-center gap-1.5 px-3.5 min-h-[42px] bg-[#202027] hover:bg-[#DC172B] border border-white/10 text-xs font-semibold text-white rounded-md transition-colors w-full sm:w-auto"
              >
                <span>Abrir avisos</span>
                <ArrowRight className="w-3.5 h-3.5" />
              </Link>
            </div>
          </div>
        </div>
      </section>

      {/* Faixa de Indicadores Confirmados (zero só após consulta bem-sucedida) */}
      <section aria-label="Resumo operacional" className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
        <div className="bg-[#15151A] border border-white/10 rounded-lg p-4 space-y-1.5">
          <p className="text-xs text-[#B4B4C0]">Equipes ativas</p>
          <div>
            {renderMetricValue(
              teamsState.status,
              activeTeams ? activeTeams.length : undefined
            )}
          </div>
        </div>

        <div className="bg-[#15151A] border border-white/10 rounded-lg p-4 space-y-1">
          <p className="text-xs text-[#B4B4C0]">Integrantes esportivos</p>
          <div>
            {renderMetricValue(membershipsState.status, uniqueSportingMembersCount)}
          </div>
          <p className="text-xs text-[#9292A0]">Exclui perfis somente admin</p>
        </div>

        <div className="bg-[#15151A] border border-white/10 rounded-lg p-4 space-y-1.5">
          <p className="text-xs text-[#B4B4C0]">Partidas agendadas</p>
          <div>
            {renderMetricValue(
              scheduledMatchesListState.status,
              scheduledMatchesListState.status === 'ready'
                ? scheduledMatchesListState.data.length
                : undefined
            )}
          </div>
        </div>

        <div className="bg-[#15151A] border border-white/10 rounded-lg p-4 space-y-1.5">
          <p className="text-xs text-[#B4B4C0]">Avisos não lidos</p>
          <div>
            {renderMetricValue(
              unreadNotificationsState.status,
              unreadNotificationsState.status === 'ready'
                ? unreadNotificationsState.data.length
                : undefined
            )}
          </div>
        </div>
      </section>

      {/* Foco Principal: Pendências Operacionais */}
      <section aria-labelledby="pendencies-heading" className="space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-baseline justify-between gap-1">
          <div>
            <h2
              id="pendencies-heading"
              className="font-display text-2xl font-bold text-white"
            >
              Pendências Operacionais
            </h2>
            <p className="text-sm text-[#A1A1AA]">
              Itens confirmados nos dados atuais que exigem atenção ou validação.
            </p>
          </div>
          {!isCheckingPendencies && pendencyErrors.length === 0 && (
            <p className="text-xs font-mono-tabular text-[#A1A1AA]">
              {pendencies.length === 0
                ? '0 pendências'
                : pendencies.length === 1
                  ? '1 frente pendente'
                  : `${pendencies.length} frentes pendentes`}
            </p>
          )}
        </div>

        {pendencyErrors.length > 0 && (
          <ErrorState
            title="Algumas verificações operacionais falharam"
            description={pendencyErrors
              .map((e) => `${e.label}: ${e.message}`)
              .join(' · ')}
            onRetry={handleRetryAll}
          />
        )}

        {isCheckingPendencies && pendencies.length === 0 ? (
          <LoadingSkeleton rows={3} />
        ) : pendencies.length > 0 ? (
          <div className="bg-[#15151A] border border-white/8 rounded-lg divide-y divide-white/8">
            {pendencies.map((item) => (
              <div
                key={item.id}
                className="p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4 hover:bg-[#1B1B22] transition-colors"
              >
                <div className="space-y-1 min-w-0">
                  <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
                    <AlertCircle
                      className={`w-4 h-4 shrink-0 ${
                        item.severity === 'high'
                          ? 'text-[#EF3340]'
                          : 'text-amber-400'
                      }`}
                    />
                    <h3 className="text-sm sm:text-base font-semibold text-white">
                      {item.title}
                    </h3>
                    <span className="text-xs font-mono-tabular text-[#A1A1AA]">
                      · {item.countLabel}
                    </span>
                  </div>
                  <p className="text-sm text-[#A1A1AA] sm:pl-6 leading-relaxed">
                    {item.detail}
                  </p>
                </div>

                <Link
                  to={item.to}
                  className="self-start sm:self-center inline-flex items-center gap-2 px-4 min-h-[40px] rounded-md bg-[#202027] hover:bg-[#DC172B] border border-white/10 hover:border-[#DC172B] text-xs font-semibold text-white transition-colors whitespace-nowrap shrink-0"
                >
                  <span>{item.actionLabel}</span>
                  <ArrowRight className="w-3.5 h-3.5" />
                </Link>
              </div>
            ))}
            {isCheckingPendencies && (
              <div className="px-5 py-3 text-xs text-[#71717A]">
                Concluindo verificações adicionais...
              </div>
            )}
          </div>
        ) : pendencyErrors.length === 0 ? (
          <div className="bg-[#15151A] border border-white/8 rounded-lg p-6 flex items-start gap-3.5">
            <CheckCircle2 className="w-5 h-5 text-emerald-500 shrink-0 mt-0.5" />
            <div className="space-y-1">
              <h3 className="text-base font-semibold text-white">
                Nenhuma pendência operacional no momento
              </h3>
              <p className="text-sm text-[#A1A1AA]">
                Todas as consultas autorizadas para o seu cargo foram concluídas sem itens aguardando ação imediata.
              </p>
            </div>
          </div>
        ) : null}
      </section>

      {/* Estado da Integração Supercell (exclusivo para cargos autorizados quando há diagnóstico) */}
      {canViewSupercellDiagnostics && (
        <section aria-labelledby="supercell-heading" className="space-y-3">
          <h2
            id="supercell-heading"
            className="font-display text-xl font-bold text-white"
          >
            Integração Supercell (Brawl Stars)
          </h2>

          {brawlDiagState.status === 'loading' ? (
            <LoadingSkeleton rows={1} />
          ) : brawlDiagState.status === 'ready' ? (
            (() => {
              const diag = describeBrawlDiagnostic(brawlDiagState.data);
              const toneIcon =
                diag.tone === 'success' ? (
                  <CheckCircle2 className="w-4 h-4 text-emerald-500 shrink-0" />
                ) : diag.tone === 'danger' ? (
                  <AlertCircle className="w-4 h-4 text-[#EF3340] shrink-0" />
                ) : (
                  <Wrench className="w-4 h-4 text-amber-400 shrink-0" />
                );
              return (
                <div className="bg-[#15151A] border border-white/8 rounded-lg p-5 space-y-4">
                  <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-4">
                    <div className="space-y-1.5 min-w-0">
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                        {toneIcon}
                        <span className="text-sm font-semibold text-white">
                          {diag.statusLabel}
                        </span>
                        {diag.httpBadge && (
                          <>
                            <span className="text-xs text-[#71717A]">·</span>
                            <span className="text-xs font-mono-tabular text-[#D4D4D8]">
                              {diag.httpBadge}
                            </span>
                          </>
                        )}
                        <span className="text-xs text-[#71717A]">·</span>
                        <span className="text-xs text-[#A1A1AA]">
                          {brawlDiagState.data.egressProxyConfigured
                            ? 'Saída via proxy configurado'
                            : 'Saída direta Supercell'}
                        </span>
                      </div>

                      <p className="text-xs text-[#A1A1AA] leading-relaxed">{diag.summary}</p>
                    </div>

                    <Link
                      to="/painel/system?tab=integrations"
                      className="self-start inline-flex items-center gap-2 px-4 min-h-[40px] rounded-md bg-[#202027] hover:bg-[#2B2B35] border border-white/10 text-xs font-semibold text-white transition-colors whitespace-nowrap shrink-0"
                    >
                      <Server className="w-3.5 h-3.5 text-[#A1A1AA]" />
                      <span>Abrir diagnóstico</span>
                    </Link>
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-3 gap-3 pt-3 border-t border-white/8 text-xs">
                    <div className="space-y-0.5">
                      <p className="text-[11px] text-[#71717A]">Última tentativa</p>
                      <p className="font-mono-tabular text-[#E4E4E7]">
                        {diag.lastAttemptLabel}
                        {diag.httpBadge ? ` (${diag.httpBadge})` : ''}
                      </p>
                    </div>
                    <div className="space-y-0.5">
                      <p className="text-[11px] text-[#71717A]">Último sucesso confirmado</p>
                      <p className="font-mono-tabular text-[#E4E4E7]">
                        {diag.lastSuccessLabel}
                      </p>
                    </div>
                    <div className="space-y-0.5">
                      <p className="text-[11px] text-[#71717A]">Próxima ação</p>
                      <p className="text-[#D4D4D8] leading-snug">{diag.nextAction}</p>
                    </div>
                  </div>
                </div>
              );
            })()
          ) : brawlDiagState.status === 'error' ? (
            <div className="bg-[#15151A] border border-white/8 rounded-lg p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div className="space-y-1">
                <p className="text-sm font-semibold text-white">
                  Diagnóstico da integração indisponível no momento
                </p>
                <p className="text-xs text-[#A1A1AA]">
                  {typeof systemSettings?.brawlApiConfigured === 'boolean'
                    ? `Último estado salvo no Firestore: ${
                        systemSettings.brawlApiConfigured ? 'configurada' : 'pendente'
                      }. `
                    : ''}
                  {brawlDiagState.message}
                </p>
              </div>
              <button
                type="button"
                onClick={() => void loadBrawlDiagnostics()}
                className="self-start sm:self-center px-3.5 min-h-[40px] rounded-md bg-[#202027] hover:bg-[#2B2B35] border border-white/10 text-xs font-semibold text-white transition-colors whitespace-nowrap shrink-0"
              >
                Tentar novamente
              </button>
            </div>
          ) : null}
        </section>
      )}

      {/* Atalhos Secundários de Módulos (discretos para não duplicar o menu lateral) */}
      <section aria-labelledby="shortcuts-heading" className="pt-3 border-t border-white/10 space-y-3">
        <div className="flex items-baseline justify-between">
          <h2
            id="shortcuts-heading"
            className="text-sm font-semibold text-[#B4B4C0]"
          >
            Acesso direto aos módulos autorizados
          </h2>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
          {secondaryShortcuts.map((shortcut) => (
            <Link
              key={shortcut.to}
              to={shortcut.to}
              className="px-3.5 py-3 rounded-md bg-[#15151A] hover:bg-[#202027] border border-white/10 hover:border-white/20 flex items-center justify-between gap-2 transition-colors"
            >
              <div className="min-w-0">
                <p className="text-xs text-[#9292A0] truncate">{shortcut.groupLabel}</p>
                <p className="text-sm font-medium text-[#E4E4E7] truncate">
                  {shortcut.label}
                </p>
              </div>
              <ArrowRight className="w-3.5 h-3.5 text-[#9292A0] shrink-0" />
            </Link>
          ))}
        </div>
      </section>
    </div>
  );
}
