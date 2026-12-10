import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import {
  ArrowLeft,
  ArrowRight,
  BarChart3,
  Calendar,
  Clock,
  ShieldCheck,
  Trophy,
  Users,
} from 'lucide-react';
import {
  collection,
  doc,
  onSnapshot,
  query,
  where,
} from 'firebase/firestore';
import { db } from '../../lib/firebase';
import { apiFetch } from '../../lib/apiClient';
import { resolveProfileAvatarUrl } from '../../lib/profileMedia';
import {
  formatPtBrDateTime,
  isPubliclyVisibleMatch,
  toEpochMs,
} from '../../lib/publicPortalHelpers';
import {
  EmptyState,
  ErrorState,
  LoadingSkeleton,
} from '../../components/common/StateViews';
import { SafeImage } from '../../components/common/BrandMark';
import type {
  Achievement,
  ClubHubPeriod,
  Match,
  PublicProfile,
  PublicTeamStatsResponse,
  Team,
  TeamMembership,
} from '../../types/nxf';

const TEAM_ROLE_LABEL: Record<TeamMembership['roleInTeam'], string> = {
  manager: 'Gerente',
  coach: 'Técnico',
  starter: 'Titular',
  reserve: 'Reserva',
  analyst: 'Analista',
};

const TEAM_ROLE_ORDER: Record<TeamMembership['roleInTeam'], number> = {
  manager: 1,
  coach: 2,
  starter: 3,
  reserve: 4,
  analyst: 5,
};

const PERIOD_OPTIONS: Array<{ id: ClubHubPeriod; label: string }> = [
  { id: '7d', label: '7 dias' },
  { id: '30d', label: '30 dias' },
  { id: '90d', label: '90 dias' },
  { id: 'all', label: 'Tudo' },
];

type SectionTab = 'roster' | 'schedule' | 'results';

export function TeamDetailPage() {
  const { teamId } = useParams<{ teamId: string }>();
  const [reloadKey, setReloadKey] = useState(0);
  const [activeTab, setActiveTab] = useState<SectionTab>('roster');

  const [teamState, setTeamState] = useState<
    | { status: 'loading' }
    | { status: 'ready'; team: Team | null }
    | { status: 'error'; message: string }
  >({ status: 'loading' });

  const [memberships, setMemberships] = useState<TeamMembership[]>([]);
  const [approvedProfiles, setApprovedProfiles] = useState<Record<string, PublicProfile>>({});
  const [matches, setMatches] = useState<Match[]>([]);
  const [matchesError, setMatchesError] = useState('');
  const [achievements, setAchievements] = useState<Achievement[]>([]);

  // Filtros de estatísticas do Battlelog (exibidos apenas com amostra pública suficiente)
  const [period, setPeriod] = useState<ClubHubPeriod>('all');
  const [modeFilter, setModeFilter] = useState('all');
  const [mapFilter, setMapFilter] = useState('all');
  const [statsState, setStatsState] = useState<
    | { status: 'loading' }
    | { status: 'ready'; data: PublicTeamStatsResponse }
    | { status: 'error' }
  >({ status: 'loading' });

  useEffect(() => {
    if (!teamId) {
      setTeamState({ status: 'ready', team: null });
      return;
    }

    setTeamState({ status: 'loading' });
    setMatchesError('');
    const unsubs: Array<() => void> = [];

    unsubs.push(
      onSnapshot(
        doc(db, 'teams', teamId),
        (snap) => {
          if (!snap.exists()) {
            setTeamState({ status: 'ready', team: null });
            return;
          }
          const data = { id: snap.id, ...(snap.data() as Omit<Team, 'id'>) };
          // Somente equipes públicas e ativas são exibidas no portal público
          if (data.isPublic !== true || data.active === false) {
            setTeamState({ status: 'ready', team: null });
            return;
          }
          setTeamState({ status: 'ready', team: data });
        },
        (err) => {
          if (err.code === 'permission-denied') {
            setTeamState({ status: 'ready', team: null });
            return;
          }
          setTeamState({
            status: 'error',
            message: 'Não foi possível carregar os dados desta equipe no momento.',
          });
        }
      )
    );

    unsubs.push(
      onSnapshot(
        query(
          collection(db, 'teamMemberships'),
          where('teamId', '==', teamId),
          where('status', '==', 'active')
        ),
        (snap) => {
          setMemberships(
            snap.docs.map((d) => ({ id: d.id, ...(d.data() as TeamMembership) }))
          );
        },
        () => {}
      )
    );

    unsubs.push(
      onSnapshot(
        query(
          collection(db, 'publicProfiles'),
          where('isActiveMember', '==', true),
          where('moderationStatus', '==', 'approved')
        ),
        (snap) => {
          const map: Record<string, PublicProfile> = {};
          snap.docs.forEach((d) => {
            const p = { ...(d.data() as PublicProfile), uid: d.id };
            map[d.id] = p;
          });
          setApprovedProfiles(map);
        },
        () => {}
      )
    );

    unsubs.push(
      onSnapshot(
        query(
          collection(db, 'matches'),
          where('teamId', '==', teamId),
          where('isPublic', '==', true)
        ),
        (snap) => {
          setMatches(
            snap.docs
              .map((d) => ({ id: d.id, ...(d.data() as Omit<Match, 'id'>) }))
              .filter((m) => isPubliclyVisibleMatch(m))
          );
          setMatchesError('');
        },
        () => {
          setMatchesError('Não foi possível consultar a agenda e resultados desta equipe.');
        }
      )
    );

    unsubs.push(
      onSnapshot(
        query(
          collection(db, 'achievements'),
          where('teamId', '==', teamId),
          where('isPublic', '==', true)
        ),
        (snap) => {
          setAchievements(
            snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<Achievement, 'id'>) }))
          );
        },
        () => {}
      )
    );

    return () => unsubs.forEach((u) => u());
  }, [teamId, reloadKey]);

  const loadPublicStats = useCallback(async () => {
    if (!teamId || teamState.status !== 'ready' || !teamState.team) return;
    setStatsState({ status: 'loading' });
    const params = new URLSearchParams();
    params.set('period', period);
    if (modeFilter !== 'all') params.set('mode', modeFilter);
    if (mapFilter !== 'all') params.set('map', mapFilter);

    try {
      const data = await apiFetch<PublicTeamStatsResponse>(
        `/api/public/teams/${encodeURIComponent(teamId)}/stats?${params.toString()}`,
        { requireAuth: false }
      );
      setStatsState({ status: 'ready', data });
    } catch {
      setStatsState({ status: 'error' });
    }
  }, [teamId, teamState, period, modeFilter, mapFilter]);

  useEffect(() => {
    void loadPublicStats();
  }, [loadPublicStats]);

  // Somente integrantes ativos cujo perfil público está aprovado para publicação (sem banners, avatar apenas por upload)
  const authorizedMembers = useMemo(() => {
    const rosterFromStats =
      statsState.status === 'ready'
        ? new Map(statsState.data.authorizedRoster.map((r) => [r.uid, r]))
        : null;

    return memberships
      .filter((m) => Boolean(approvedProfiles[m.uid]))
      .sort((a, b) => {
        const ra = TEAM_ROLE_ORDER[a.roleInTeam] ?? 9;
        const rb = TEAM_ROLE_ORDER[b.roleInTeam] ?? 9;
        return ra - rb || a.nickname.localeCompare(b.nickname);
      })
      .map((m) => {
        const prof = approvedProfiles[m.uid];
        const statRow = rosterFromStats?.get(m.uid);
        return {
          uid: m.uid,
          nickname: prof?.nickname || m.nickname,
          publicRole: prof?.publicRole || TEAM_ROLE_LABEL[m.roleInTeam],
          roleInTeam: m.roleInTeam,
          // Preserva estritamente foto por upload interno (ignora links externos legados e sem banners)
          avatarUrl: resolveProfileAvatarUrl(prof?.avatarUrl),
          brawlTag: prof?.brawlTagApproved && prof.brawlTag ? prof.brawlTag : null,
          trophies: statRow?.trophies ?? null,
          winRate: statRow && statRow.analyzedBattles > 0 ? statRow.winRate : null,
          analyzedBattles: statRow?.analyzedBattles ?? 0,
        };
      });
  }, [memberships, approvedProfiles, statsState]);

  const scheduleMatches = useMemo(() => {
    return matches
      .filter((m) => m.status === 'scheduled' || m.status === 'live_manual')
      .sort((a, b) => {
        if (a.status === 'live_manual' && b.status !== 'live_manual') return -1;
        if (b.status === 'live_manual' && a.status !== 'live_manual') return 1;
        return toEpochMs(a.scheduledAt) - toEpochMs(b.scheduledAt);
      });
  }, [matches]);

  const officialResults = useMemo(() => {
    return matches
      .filter((m) => m.status === 'completed')
      .sort((a, b) => {
        const tb =
          toEpochMs(b.confirmedAt) || toEpochMs(b.updatedAt) || toEpochMs(b.scheduledAt);
        const ta =
          toEpochMs(a.confirmedAt) || toEpochMs(a.updatedAt) || toEpochMs(a.scheduledAt);
        return tb - ta;
      });
  }, [matches]);

  if (teamState.status === 'loading') {
    return (
      <div className="max-w-7xl mx-auto px-4 sm:px-6 py-10">
        <LoadingSkeleton rows={4} />
      </div>
    );
  }

  if (teamState.status === 'error') {
    return (
      <div className="max-w-4xl mx-auto px-4 sm:px-6 py-10 space-y-4">
        <Link
          to="/equipes"
          className="inline-flex items-center gap-1.5 text-xs text-[#A1A1AA] hover:text-white"
        >
          <ArrowLeft className="w-3.5 h-3.5" /> Voltar às equipes
        </Link>
        <ErrorState
          title="Falha ao carregar a equipe"
          description={teamState.message}
          onRetry={() => setReloadKey((k) => k + 1)}
        />
      </div>
    );
  }

  const team = teamState.team;
  if (!team) {
    return (
      <div className="max-w-4xl mx-auto px-4 sm:px-6 py-10 space-y-4">
        <Link
          to="/equipes"
          className="inline-flex items-center gap-1.5 text-xs text-[#A1A1AA] hover:text-white"
        >
          <ArrowLeft className="w-3.5 h-3.5" /> Voltar às equipes
        </Link>
        <EmptyState
          title="Equipe não encontrada"
          description="Esta divisão não existe, foi arquivada ou não está marcada como pública."
        />
      </div>
    );
  }

  const statsData = statsState.status === 'ready' ? statsState.data : null;
  const statsUpdatedLabel = statsData?.lastUpdatedAt
    ? formatPtBrDateTime(statsData.lastUpdatedAt).fullLabel
    : null;

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 py-8 sm:py-10 space-y-10">
      {/* Cabeçalho da Equipe */}
      <div className="space-y-4">
        <Link
          to="/equipes"
          className="inline-flex items-center gap-1.5 text-xs text-[#A1A1AA] hover:text-white"
        >
          <ArrowLeft className="w-3.5 h-3.5" /> Todas as equipes
        </Link>

        <div className="bg-[#15151A] border border-white/12 rounded-lg overflow-hidden">
          <SafeImage
            src={team.bannerUrl || team.logoUrl}
            alt={team.name}
            className="h-48 sm:h-60 w-full object-cover"
            fallbackLabel={team.name}
          />
          <div className="p-6 space-y-3">
            <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-[#B4B4C0]">
              <span className="font-semibold text-[#EF3340]">{team.category}</span>
              <span aria-hidden="true">·</span>
              <span className="font-mono-tabular">
                {authorizedMembers.length} integrante(s) publicado(s)
              </span>
              <span aria-hidden="true">·</span>
              <span className="font-mono-tabular">
                {scheduleMatches.length} na agenda
              </span>
              <span aria-hidden="true">·</span>
              <span className="font-mono-tabular">
                {officialResults.length} resultado(s) oficial(is)
              </span>
            </div>
            <h1 className="font-display text-3xl sm:text-5xl font-bold text-white leading-tight">
              {team.name}
            </h1>
            {team.description && (
              <p className="text-sm sm:text-base text-[#B4B4C0] max-w-3xl leading-relaxed">
                {team.description}
              </p>
            )}
          </div>
        </div>
      </div>

      {/* Navegação estruturada da equipe: Elenco, Agenda e Resultados */}
      <div
        role="tablist"
        aria-label="Seções da equipe"
        className="flex flex-wrap items-center gap-1.5 p-1 bg-[#15151A] border border-white/10 rounded-lg w-full sm:w-fit"
      >
        {(
          [
            { id: 'roster', label: 'Elenco', count: authorizedMembers.length },
            { id: 'schedule', label: 'Agenda', count: scheduleMatches.length },
            { id: 'results', label: 'Resultados', count: officialResults.length },
          ] as const
        ).map((tab) => (
          <button
            key={tab.id}
            role="tab"
            type="button"
            aria-selected={activeTab === tab.id}
            onClick={() => setActiveTab(tab.id)}
            className={`flex-1 sm:flex-initial px-4 min-h-[40px] rounded-md text-xs font-semibold transition-colors whitespace-nowrap ${
              activeTab === tab.id
                ? 'bg-[#DC172B] text-white'
                : 'text-[#A1A1AA] hover:text-white'
            }`}
          >
            {tab.label}{' '}
            <span className="font-mono-tabular opacity-80">({tab.count})</span>
          </button>
        ))}
      </div>

      {/* Seção 1: Elenco autorizado para publicação */}
      {activeTab === 'roster' && (
        <section className="space-y-4">
          <div className="flex items-center justify-between border-b border-white/10 pb-3">
            <div className="flex items-center gap-2">
              <Users className="w-4 h-4 text-[#EF3340]" />
              <h2 className="font-display text-2xl font-bold text-white">
                Elenco e Comissão Técnica
              </h2>
            </div>
            <span className="text-xs font-mono-tabular text-[#9292A0]">
              {authorizedMembers.length} perfil(is) público(s)
            </span>
          </div>

          {authorizedMembers.length === 0 ? (
            <EmptyState
              title="Nenhum integrante publicado no elenco"
              description="Integrantes ativos com perfil público aprovado pela organização aparecerão aqui."
            />
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
              {authorizedMembers.map((m) => (
                <Link
                  key={m.uid}
                  to={`/membro/${encodeURIComponent(m.uid)}`}
                  className="group bg-[#15151A] border border-white/10 hover:border-[#DC172B]/60 rounded-lg p-4 flex items-center gap-4 transition-colors"
                >
                  <SafeImage
                    src={m.avatarUrl || undefined}
                    alt={m.nickname}
                    className="w-14 h-14 rounded-lg object-cover border border-white/12 bg-[#202027] shrink-0"
                    fallbackLabel={m.nickname}
                  />
                  <div className="min-w-0 flex-1 space-y-1">
                    <p className="text-xs text-[#EF3340] font-semibold">
                      {TEAM_ROLE_LABEL[m.roleInTeam]}
                    </p>
                    <p className="text-base font-bold text-white truncate">
                      {m.nickname}
                    </p>
                    <div className="flex flex-wrap items-center gap-x-2 text-xs text-[#B4B4C0] font-mono-tabular">
                      {m.brawlTag && <span>{m.brawlTag}</span>}
                      {typeof m.trophies === 'number' && (
                        <span>{m.trophies.toLocaleString('pt-BR')} troféus</span>
                      )}
                      {m.winRate !== null && (
                        <span>
                          {m.winRate}% WR ({m.analyzedBattles})
                        </span>
                      )}
                    </div>
                  </div>
                  <ArrowRight className="w-4 h-4 text-[#9292A0] group-hover:text-white group-hover:translate-x-0.5 transition-all shrink-0" />
                </Link>
              ))}
            </div>
          )}
        </section>
      )}

      {/* Seção 2: Agenda Oficial da Equipe */}
      {activeTab === 'schedule' && (
        <section className="space-y-4">
          <div className="flex items-center justify-between border-b border-white/8 pb-3">
            <div className="flex items-center gap-2">
              <Calendar className="w-4 h-4 text-[#EF3340]" />
              <h2 className="font-display text-2xl font-bold text-white">
                Agenda de Confrontos
              </h2>
            </div>
            <Link to="/competitivo" className="text-xs text-[#A1A1AA] hover:text-white">
              Calendário geral
            </Link>
          </div>

          {matchesError ? (
            <ErrorState
              title="Falha ao consultar agenda"
              description={matchesError}
              onRetry={() => setReloadKey((k) => k + 1)}
            />
          ) : scheduleMatches.length === 0 ? (
            <EmptyState
              title="Nenhuma partida pública agendada"
              description="Os próximos confrontos oficiais desta equipe aparecerão aqui assim que forem publicados."
            />
          ) : (
            <div className="bg-[#15151A] border border-white/8 rounded-lg divide-y divide-white/6">
              {scheduleMatches.map((m) => {
                const dt = formatPtBrDateTime(m.scheduledAt);
                return (
                  <Link
                    key={m.id}
                    to={`/competitivo/partidas/${encodeURIComponent(m.id)}`}
                    className="p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 hover:bg-[#1B1B22] transition-colors"
                  >
                    <div className="space-y-1 min-w-0">
                      <div className="flex flex-wrap items-center gap-x-2 text-xs text-[#A1A1AA]">
                        <span className="font-medium text-[#EF3340]">
                          {m.tournamentName || 'Confronto oficial NXF'}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono-tabular">{m.format}</span>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono-tabular inline-flex items-center gap-1">
                          <Clock className="w-3 h-3" />
                          {dt.fullLabel}
                        </span>
                      </div>
                      <p className="text-base font-bold text-white truncate">
                        {m.teamAName || m.teamName} vs {m.teamBName || m.opponentName}
                      </p>
                    </div>
                    <div className="flex items-center gap-3 shrink-0">
                      <span
                        className={`text-xs font-semibold ${
                          m.status === 'live_manual'
                            ? 'text-amber-400'
                            : 'text-[#D4D4D8]'
                        }`}
                      >
                        {m.status === 'live_manual'
                          ? `Em andamento (${m.nxfScore ?? 0}:${m.opponentScore ?? 0})`
                          : 'Agendada'}
                      </span>
                      <ArrowRight className="w-4 h-4 text-[#71717A]" />
                    </div>
                  </Link>
                );
              })}
            </div>
          )}
        </section>
      )}

      {/* Seção 3: Resultados Oficiais Validados & Conquistas */}
      {activeTab === 'results' && (
        <section className="space-y-8">
          <div className="space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-baseline justify-between gap-2 border-b border-white/8 pb-3">
              <div className="flex items-center gap-2">
                <Trophy className="w-4 h-4 text-[#EF3340]" />
                <h2 className="font-display text-2xl font-bold text-white">
                  Resultados Oficiais NXF
                </h2>
              </div>
              <span className="text-xs text-[#71717A]">
                Placares validados pela organização (separados do Battlelog)
              </span>
            </div>

            {matchesError ? (
              <ErrorState
                title="Falha ao consultar resultados"
                description={matchesError}
                onRetry={() => setReloadKey((k) => k + 1)}
              />
            ) : officialResults.length === 0 ? (
              <EmptyState
                title="Nenhum resultado oficial publicado"
                description="Os placares validados desta divisão aparecerão aqui após o encerramento de cada série."
              />
            ) : (
              <div className="bg-[#15151A] border border-white/8 rounded-lg divide-y divide-white/6">
                {officialResults.map((m) => {
                  const dt = formatPtBrDateTime(m.confirmedAt || m.scheduledAt);
                  return (
                    <Link
                      key={m.id}
                      to={`/competitivo/partidas/${encodeURIComponent(m.id)}`}
                      className="p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 hover:bg-[#1B1B22] transition-colors"
                    >
                      <div className="space-y-1 min-w-0">
                        <p className="text-xs text-[#A1A1AA]">
                          {m.tournamentName || 'Série oficial NXF'} · {m.format} ·{' '}
                          <span className="font-mono-tabular">{dt.dateLabel}</span>
                        </p>
                        <p className="text-base font-bold text-white truncate">
                          {m.teamAName || m.teamName} vs {m.teamBName || m.opponentName}
                        </p>
                        <p className="text-[11px] text-emerald-400 inline-flex items-center gap-1">
                          <ShieldCheck className="w-3 h-3" />
                          {m.resultSource === 'auto_tracker'
                            ? 'Resultado oficial · Validado via Battlelog'
                            : 'Resultado oficial · Validado pela organização'}
                        </p>
                      </div>
                      <div className="flex items-center gap-3 shrink-0">
                        <span className="font-mono-tabular text-xl font-bold text-white">
                          {m.nxfScore ?? 0} : {m.opponentScore ?? 0}
                        </span>
                        <ArrowRight className="w-4 h-4 text-[#71717A]" />
                      </div>
                    </Link>
                  );
                })}
              </div>
            )}
          </div>

          {achievements.length > 0 && (
            <div className="space-y-4">
              <div className="border-b border-white/8 pb-3">
                <h3 className="font-display text-xl font-bold text-white">
                  Conquistas da Equipe
                </h3>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                {achievements.map((a) => (
                  <div
                    key={a.id}
                    className="bg-[#15151A] border border-white/8 rounded-md p-4 space-y-1"
                  >
                    <p className="text-xs font-mono-tabular text-[#EF3340]">
                      {a.placement}
                    </p>
                    <p className="text-sm font-semibold text-white">{a.title}</p>
                    {a.tournamentName && (
                      <p className="text-xs text-[#A1A1AA]">{a.tournamentName}</p>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}
        </section>
      )}

      {/* Estatísticas do Battlelog (inspiradas no Brawlify — separadas dos Resultados Oficiais) */}
      <section className="bg-[#15151A] border border-white/8 rounded-lg p-5 sm:p-6 space-y-5">
        <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-3 border-b border-white/8 pb-4">
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <BarChart3 className="w-4 h-4 text-[#EF3340]" />
              <h2 className="font-display text-2xl font-bold text-white">
                Estatísticas do Battlelog
              </h2>
            </div>
            <p className="text-xs text-[#A1A1AA]">
              Desempenho coletado do histórico público de batalhas dos integrantes autorizados, separado dos resultados oficiais de campeonatos da NXF.
            </p>
          </div>

          {statsData && (
            <div className="text-xs text-[#A1A1AA] lg:text-right space-y-0.5 shrink-0">
              <p className="font-mono-tabular text-[#E4E4E7]">
                Amostra: {statsData.filteredSampleBattles} batalha(s)
                {statsData.filteredSampleBattles !== statsData.totalSampleBattles
                  ? ` (de ${statsData.totalSampleBattles})`
                  : ''}
              </p>
              <p className="font-mono-tabular text-[#71717A]">
                {statsUpdatedLabel
                  ? `Atualizado em ${statsUpdatedLabel}`
                  : 'Sem atualização confirmada'}
              </p>
            </div>
          )}
        </div>

        {/* Aviso discreto e não-técnico quando exibindo último dado confirmado */}
        {statsData?.usingCachedData && statsUpdatedLabel && (
          <p className="text-xs text-[#A1A1AA] bg-[#0D0D10] border border-white/8 rounded-md px-3.5 py-2.5">
            Exibindo as estatísticas do Battlelog da última atualização confirmada em{' '}
            <span className="font-mono-tabular text-white">{statsUpdatedLabel}</span>.
            Os resultados oficiais e a agenda da equipe continuam atualizados normalmente.
          </p>
        )}

        {/* Filtros por Período, Modo e Mapa: exibidos SOMENTE quando houver dados públicos suficientes */}
        {statsData?.hasSufficientPublicData && (
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div
              className="inline-flex items-center gap-1 p-1 bg-[#0D0D10] border border-white/10 rounded-md self-start"
              role="group"
              aria-label="Filtrar estatísticas por período"
            >
              {PERIOD_OPTIONS.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setPeriod(opt.id)}
                  className={`px-3 min-h-[34px] text-xs font-medium rounded transition-colors whitespace-nowrap ${
                    period === opt.id
                      ? 'bg-[#DC172B] text-white'
                      : 'text-[#A1A1AA] hover:text-white'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {statsData.filters.availableModes.length > 0 && (
                <select
                  aria-label="Filtrar por modo"
                  value={modeFilter}
                  onChange={(e) => {
                    setModeFilter(e.target.value);
                    setMapFilter('all');
                  }}
                  className="min-h-[38px] bg-[#0D0D10] border border-white/10 rounded-md px-3 text-xs text-white"
                >
                  <option value="all">Todos os modos</option>
                  {statsData.filters.availableModes.map((md) => (
                    <option key={md} value={md}>
                      {md}
                    </option>
                  ))}
                </select>
              )}

              {statsData.filters.availableMaps.length > 0 && (
                <select
                  aria-label="Filtrar por mapa"
                  value={mapFilter}
                  onChange={(e) => setMapFilter(e.target.value)}
                  className="min-h-[38px] bg-[#0D0D10] border border-white/10 rounded-md px-3 text-xs text-white"
                >
                  <option value="all">Todos os mapas</option>
                  {statsData.filters.availableMaps.map((mp) => (
                    <option key={mp} value={mp}>
                      {mp}
                    </option>
                  ))}
                </select>
              )}
            </div>
          </div>
        )}

        {statsState.status === 'loading' ? (
          <LoadingSkeleton rows={2} />
        ) : statsState.status === 'error' ? (
          <div className="bg-[#0D0D10] border border-white/8 rounded-md p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs">
            <p className="text-[#A1A1AA]">
              Estatísticas do Battlelog temporariamente indisponíveis. O elenco, a agenda e os resultados oficiais da equipe permanecem disponíveis acima.
            </p>
            <button
              type="button"
              onClick={() => void loadPublicStats()}
              className="px-3.5 min-h-[38px] rounded-md bg-[#202027] hover:bg-[#2B2B35] border border-white/10 text-white font-medium shrink-0 self-start sm:self-center"
            >
              Tentar novamente
            </button>
          </div>
        ) : !statsData || !statsData.hasSufficientPublicData ? (
          <EmptyState
            title="Histórico do Battlelog ainda insuficiente"
            description={
              statsData && statsData.totalSampleBattles > 0
                ? `Apenas ${statsData.totalSampleBattles} batalha(s) sincronizada(s) para esta equipe. Os filtros por período, modo e mapa são habilitados a partir de ${statsData.minSampleForFilters} batalhas.`
                : 'Ainda não há batalhas coletadas pelo Battlelog para o elenco publicado desta equipe.'
            }
          />
        ) : statsData.filteredSampleBattles === 0 ? (
          <div className="bg-[#0D0D10] border border-white/8 rounded-md p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs">
            <p className="text-[#A1A1AA]">
              Nenhuma batalha encontrada para a combinação de período, modo e mapa selecionada.
            </p>
            <button
              type="button"
              onClick={() => {
                setPeriod('all');
                setModeFilter('all');
                setMapFilter('all');
              }}
              className="px-3.5 min-h-[38px] rounded-md bg-[#202027] hover:bg-[#2B2B35] border border-white/10 text-white font-medium shrink-0 self-start sm:self-center"
            >
              Limpar filtros
            </button>
          </div>
        ) : (
          <div className="space-y-6">
            {/* Resumo numérico da amostra filtrada */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              <div className="bg-[#0D0D10] border border-white/10 rounded-md p-4">
                <p className="text-xs text-[#9292A0]">Batalhas na amostra</p>
                <p className="font-mono-tabular text-2xl font-bold text-white mt-1">
                  {statsData.summary.analyzedBattles}
                </p>
              </div>
              <div className="bg-[#0D0D10] border border-white/10 rounded-md p-4">
                <p className="text-xs text-[#9292A0]">Win Rate (Battlelog)</p>
                <p className="font-mono-tabular text-2xl font-bold text-white mt-1">
                  {statsData.summary.winRate}%
                </p>
              </div>
              <div className="bg-[#0D0D10] border border-white/10 rounded-md p-4">
                <p className="text-xs text-[#9292A0]">Vitórias / Derrotas</p>
                <p className="font-mono-tabular text-2xl font-bold text-white mt-1">
                  {statsData.summary.wins}V / {statsData.summary.losses}D
                </p>
              </div>
              <div className="bg-[#0D0D10] border border-white/10 rounded-md p-4">
                <p className="text-xs text-[#9292A0]">Partidas em conjunto</p>
                <p className="font-mono-tabular text-2xl font-bold text-white mt-1">
                  {statsData.summary.squadBattles}
                </p>
              </div>
            </div>

            {/* Tabelas organizadas estilo Brawlify: Modos, Mapas e Brawlers */}
            <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
              <div className="space-y-2 overflow-x-auto">
                <h3 className="text-xs font-semibold text-[#A1A1AA]">
                  Desempenho por Modo
                </h3>
                <table className="w-full text-xs">
                  <thead>
                    <tr className="text-[#71717A] border-b border-white/8">
                      <th className="py-1.5 text-left font-medium">Modo</th>
                      <th className="py-1.5 text-right font-medium">Jogos</th>
                      <th className="py-1.5 text-right font-medium">WR</th>
                    </tr>
                  </thead>
                  <tbody>
                    {statsData.topModes.slice(0, 6).map((md) => (
                      <tr
                        key={md.mode}
                        className="border-b border-white/5 last:border-none"
                      >
                        <td className="py-2 font-medium text-white capitalize">
                          {md.mode}
                        </td>
                        <td className="py-2 text-right font-mono-tabular text-[#A1A1AA]">
                          {md.battles}
                        </td>
                        <td className="py-2 text-right font-mono-tabular font-semibold text-white">
                          {md.winRate}%
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div className="space-y-2 overflow-x-auto">
                <h3 className="text-xs font-semibold text-[#A1A1AA]">
                  Desempenho por Mapa
                </h3>
                <table className="w-full text-xs">
                  <thead>
                    <tr className="text-[#71717A] border-b border-white/8">
                      <th className="py-1.5 text-left font-medium">Mapa</th>
                      <th className="py-1.5 text-right font-medium">Jogos</th>
                      <th className="py-1.5 text-right font-medium">WR</th>
                    </tr>
                  </thead>
                  <tbody>
                    {statsData.topMaps.slice(0, 6).map((mp) => (
                      <tr
                        key={`${mp.mode}-${mp.map}`}
                        className="border-b border-white/5 last:border-none"
                      >
                        <td className="py-2">
                          <span className="font-medium text-white block">
                            {mp.map}
                          </span>
                          <span className="text-[11px] text-[#71717A] capitalize">
                            {mp.mode}
                          </span>
                        </td>
                        <td className="py-2 text-right font-mono-tabular text-[#A1A1AA]">
                          {mp.battles}
                        </td>
                        <td className="py-2 text-right font-mono-tabular font-semibold text-white">
                          {mp.winRate}%
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div className="space-y-2 overflow-x-auto">
                <h3 className="text-xs font-semibold text-[#A1A1AA]">
                  Brawlers Mais Usados
                </h3>
                <table className="w-full text-xs">
                  <thead>
                    <tr className="text-[#71717A] border-b border-white/8">
                      <th className="py-1.5 text-left font-medium">Brawler</th>
                      <th className="py-1.5 text-right font-medium">Jogos</th>
                      <th className="py-1.5 text-right font-medium">WR</th>
                    </tr>
                  </thead>
                  <tbody>
                    {statsData.topBrawlers.slice(0, 6).map((bw) => (
                      <tr
                        key={bw.brawlerName}
                        className="border-b border-white/5 last:border-none"
                      >
                        <td className="py-2 font-medium text-white">
                          {bw.brawlerName}
                        </td>
                        <td className="py-2 text-right font-mono-tabular text-[#A1A1AA]">
                          {bw.battles}
                        </td>
                        <td className="py-2 text-right font-mono-tabular font-semibold text-white">
                          {bw.winRate}%
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        )}
      </section>
    </div>
  );
}
