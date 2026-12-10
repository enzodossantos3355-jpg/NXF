import React, { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  ArrowRight,
  Calendar,
  Clock,
  LayoutDashboard,
  Newspaper,
  Shield,
  ShieldCheck,
  Trophy,
  UserCheck,
  Users,
} from 'lucide-react';
import {
  collection,
  limit,
  onSnapshot,
  orderBy,
  query,
  where,
} from 'firebase/firestore';
import { db } from '../../lib/firebase';
import { useAuth } from '../../context/AuthContext';
import { useSiteContent } from '../../context/SiteContext';
import { formatFirestoreDate } from '../../lib/permissions';
import {
  formatPtBrDateTime,
  getRecruitmentCtaLabel,
  isValidPublicHttpUrl,
  selectLatestValidatedResult,
  selectNextPublicMatch,
} from '../../lib/publicPortalHelpers';
import {
  EmptyState,
  ErrorState,
  LoadingSkeleton,
} from '../../components/common/StateViews';
import { SafeImage } from '../../components/common/BrandMark';
import type {
  Achievement,
  Match,
  NewsArticle,
  Sponsor,
  Team,
  Vacancy,
} from '../../types/nxf';

type QueryState<T> =
  | { status: 'loading' }
  | { status: 'ready'; data: T }
  | { status: 'error'; message: string };

export function HomePage() {
  const { firebaseUser, userDoc, capabilities } = useAuth();
  const { siteContent } = useSiteContent();
  const [reloadKey, setReloadKey] = useState(0);

  const [upcomingState, setUpcomingState] = useState<QueryState<Match[]>>({
    status: 'loading',
  });
  const [liveState, setLiveState] = useState<QueryState<Match[]>>({
    status: 'loading',
  });
  const [resultsState, setResultsState] = useState<QueryState<Match[]>>({
    status: 'loading',
  });
  const [teamsState, setTeamsState] = useState<QueryState<Team[]>>({
    status: 'loading',
  });
  const [achievementsState, setAchievementsState] = useState<QueryState<Achievement[]>>({
    status: 'loading',
  });
  const [newsState, setNewsState] = useState<QueryState<NewsArticle[]>>({
    status: 'loading',
  });
  const [vacanciesState, setVacanciesState] = useState<QueryState<Vacancy[]>>({
    status: 'loading',
  });
  const [sponsorsState, setSponsorsState] = useState<QueryState<Sponsor[]>>({
    status: 'loading',
  });

  useEffect(() => {
    const unsubs: Array<() => void> = [];

    setUpcomingState({ status: 'loading' });
    setLiveState({ status: 'loading' });
    setResultsState({ status: 'loading' });
    setTeamsState({ status: 'loading' });
    setAchievementsState({ status: 'loading' });
    setNewsState({ status: 'loading' });
    setVacanciesState({ status: 'loading' });
    setSponsorsState({ status: 'loading' });

    unsubs.push(
      onSnapshot(
        query(
          collection(db, 'matches'),
          where('isPublic', '==', true),
          where('status', '==', 'scheduled'),
          orderBy('scheduledAt', 'asc'),
          limit(6)
        ),
        (snap) => {
          setUpcomingState({
            status: 'ready',
            data: snap.docs.map((d) => ({
              id: d.id,
              ...(d.data() as Omit<Match, 'id'>),
            })),
          });
        },
        () => {
          setUpcomingState({
            status: 'error',
            message: 'Não foi possível consultar as próximas partidas públicas.',
          });
        }
      )
    );

    unsubs.push(
      onSnapshot(
        query(
          collection(db, 'matches'),
          where('isPublic', '==', true),
          where('status', '==', 'live_manual'),
          orderBy('scheduledAt', 'asc'),
          limit(3)
        ),
        (snap) => {
          setLiveState({
            status: 'ready',
            data: snap.docs.map((d) => ({
              id: d.id,
              ...(d.data() as Omit<Match, 'id'>),
            })),
          });
        },
        () => {
          setLiveState({ status: 'ready', data: [] });
        }
      )
    );

    unsubs.push(
      onSnapshot(
        query(
          collection(db, 'matches'),
          where('isPublic', '==', true),
          where('status', '==', 'completed'),
          orderBy('scheduledAt', 'desc'),
          limit(6)
        ),
        (snap) => {
          setResultsState({
            status: 'ready',
            data: snap.docs.map((d) => ({
              id: d.id,
              ...(d.data() as Omit<Match, 'id'>),
            })),
          });
        },
        () => {
          setResultsState({
            status: 'error',
            message: 'Não foi possível consultar os resultados validados recentes.',
          });
        }
      )
    );

    unsubs.push(
      onSnapshot(
        query(collection(db, 'teams'), where('isPublic', '==', true), limit(12)),
        (snap) => {
          const activePublicTeams = snap.docs
            .map((d) => ({ id: d.id, ...(d.data() as Omit<Team, 'id'>) }))
            .filter((t) => t.active !== false);
          setTeamsState({ status: 'ready', data: activePublicTeams });
        },
        () => {
          setTeamsState({
            status: 'error',
            message: 'Não foi possível carregar as equipes públicas ativas.',
          });
        }
      )
    );

    unsubs.push(
      onSnapshot(
        query(collection(db, 'achievements'), where('isPublic', '==', true), limit(4)),
        (snap) => {
          setAchievementsState({
            status: 'ready',
            data: snap.docs.map((d) => ({
              id: d.id,
              ...(d.data() as Omit<Achievement, 'id'>),
            })),
          });
        },
        () => {
          setAchievementsState({
            status: 'error',
            message: 'Não foi possível consultar as conquistas da organização.',
          });
        }
      )
    );

    unsubs.push(
      onSnapshot(
        query(
          collection(db, 'news'),
          where('status', '==', 'published'),
          orderBy('publishedAt', 'desc'),
          limit(3)
        ),
        (snap) => {
          setNewsState({
            status: 'ready',
            data: snap.docs.map((d) => ({
              id: d.id,
              ...(d.data() as Omit<NewsArticle, 'id'>),
            })),
          });
        },
        () => {
          setNewsState({
            status: 'error',
            message: 'Não foi possível carregar as notícias publicadas.',
          });
        }
      )
    );

    unsubs.push(
      onSnapshot(
        query(
          collection(db, 'vacancies'),
          where('status', '==', 'open'),
          orderBy('createdAt', 'desc'),
          limit(6)
        ),
        (snap) => {
          setVacanciesState({
            status: 'ready',
            data: snap.docs.map((d) => ({
              id: d.id,
              ...(d.data() as Omit<Vacancy, 'id'>),
            })),
          });
        },
        () => {
          setVacanciesState({
            status: 'error',
            message: 'Não foi possível consultar as vagas de recrutamento.',
          });
        }
      )
    );

    unsubs.push(
      onSnapshot(
        query(collection(db, 'sponsors'), where('active', '==', true), limit(8)),
        (snap) => {
          setSponsorsState({
            status: 'ready',
            data: snap.docs.map((d) => ({
              id: d.id,
              ...(d.data() as Omit<Sponsor, 'id'>),
            })),
          });
        },
        () => {
          setSponsorsState({
            status: 'error',
            message: 'Não foi possível consultar parceiros e patrocinadores.',
          });
        }
      )
    );

    return () => unsubs.forEach((u) => u());
  }, [reloadKey]);

  const isVisible = (key: string) => siteContent.visibleSections?.[key] !== false;
  const retryAll = () => setReloadKey((k) => k + 1);

  const openVacanciesCount =
    vacanciesState.status === 'ready' ? vacanciesState.data.length : 0;
  const recruitmentLinkLabel = getRecruitmentCtaLabel(openVacanciesCount);

  const nextMatch = useMemo(() => {
    const pool: Match[] = [
      ...(liveState.status === 'ready' ? liveState.data : []),
      ...(upcomingState.status === 'ready' ? upcomingState.data : []),
    ];
    return selectNextPublicMatch(pool);
  }, [liveState, upcomingState]);

  const latestValidatedResult = useMemo(() => {
    if (resultsState.status !== 'ready') return null;
    return selectLatestValidatedResult(resultsState.data);
  }, [resultsState]);

  const upcomingList = useMemo(() => {
    if (upcomingState.status !== 'ready') return [];
    return upcomingState.data.filter((m) => m.id !== nextMatch?.id).slice(0, 4);
  }, [upcomingState, nextMatch?.id]);

  const recentResultsList = useMemo(() => {
    if (resultsState.status !== 'ready') return [];
    return resultsState.data
      .filter((m) => m.id !== latestValidatedResult?.id)
      .slice(0, 4);
  }, [resultsState, latestValidatedResult?.id]);

  const nextMatchDt = nextMatch ? formatPtBrDateTime(nextMatch.scheduledAt) : null;
  const latestResultDt = latestValidatedResult
    ? formatPtBrDateTime(
        latestValidatedResult.confirmedAt || latestValidatedResult.scheduledAt
      )
    : null;

  return (
    <div className="space-y-14">
      {/* Hero Banner institucional editável pelo NXF Studio */}
      <section className="relative min-h-[460px] sm:min-h-[540px] flex items-end border-b border-white/10 overflow-hidden nxf-hero-glow">
        <picture className="absolute inset-0">
          {siteContent.heroMobileImage && (
            <source media="(max-width: 767px)" srcSet={siteContent.heroMobileImage} />
          )}
          <img
            src={siteContent.heroDesktopImage}
            alt="Arena competitiva NXF eSports"
            referrerPolicy="no-referrer"
            className="w-full h-full object-cover"
          />
        </picture>
        <div className="absolute inset-0 bg-gradient-to-t from-[#0D0D10] via-[#0D0D10]/78 to-black/40" />

        <div className="relative z-10 max-w-7xl mx-auto w-full px-4 sm:px-6 lg:px-8 py-14 sm:py-16">
          <div className="max-w-2xl space-y-4">
            <p className="text-xs font-semibold tracking-wider text-[#EF3340]">
              Nexo Fury · Brawl Stars Competitivo
            </p>
            <h1 className="font-display text-4xl sm:text-6xl font-bold leading-[1.02] text-white text-balance">
              {siteContent.heroTitle}
            </h1>
            <p className="text-sm sm:text-base text-[#D4D4D8] leading-relaxed max-w-xl">
              {siteContent.heroSubtitle}
            </p>
            <div className="pt-2 flex flex-wrap items-center gap-3">
              <Link
                to={siteContent.heroPrimaryCtaTo || '/equipes'}
                className="inline-flex items-center gap-2 px-5 min-h-[46px] bg-[#DC172B] hover:bg-[#EF3340] text-white text-sm font-semibold rounded-md transition-colors whitespace-nowrap"
              >
                {siteContent.heroPrimaryCtaLabel || 'Explorar Equipes'}
                <ArrowRight className="w-4 h-4" />
              </Link>
              <Link
                to="/recrutamento"
                className="inline-flex items-center gap-2 px-5 min-h-[46px] bg-[#15151A]/90 hover:bg-[#202027] border border-white/15 text-white text-sm font-semibold rounded-md transition-colors whitespace-nowrap"
              >
                {recruitmentLinkLabel}
              </Link>
            </div>
          </div>
        </div>
      </section>

      {/* Atalhos rápidos para usuário autenticado sem redirecionamento forçado */}
      {firebaseUser && (
        <section className="max-w-7xl mx-auto px-4 sm:px-6 -mt-6">
          <div className="bg-[#15151A] border border-white/10 rounded-lg p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div>
              <p className="text-sm font-semibold text-white">
                Sessão autenticada como{' '}
                {userDoc?.displayName || firebaseUser.displayName || userDoc?.code || 'Membro'}
              </p>
              <p className="text-xs text-[#A1A1AA] mt-0.5">
                {capabilities.isOfficialMember
                  ? 'O portal público continua acessível. Utilize os atalhos para entrar na área do integrante ou gestão.'
                  : 'Conta básica ativa. Acompanhe suas candidaturas ou acesse o recrutamento.'}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2.5">
              {capabilities.isOfficialMember ? (
                <>
                  <Link
                    to="/painel"
                    className="inline-flex items-center gap-2 px-4 py-2 bg-[#DC172B] hover:bg-[#EF3340] text-white text-xs font-semibold rounded-md whitespace-nowrap"
                  >
                    <LayoutDashboard className="w-3.5 h-3.5" />
                    Meu painel
                  </Link>
                  {capabilities.canManageCompetitive && (
                    <Link
                      to="/painel/competitivo"
                      className="px-3.5 py-2 bg-[#202027] hover:bg-[#2B2B35] border border-white/10 text-xs font-medium rounded-md whitespace-nowrap"
                    >
                      Competitivo
                    </Link>
                  )}
                  {capabilities.canManageCms && (
                    <Link
                      to="/painel/studio"
                      className="px-3.5 py-2 bg-[#202027] hover:bg-[#2B2B35] border border-white/10 text-xs font-medium rounded-md whitespace-nowrap"
                    >
                      NXF Studio
                    </Link>
                  )}
                </>
              ) : (
                <>
                  <Link
                    to="/minha-conta"
                    className="inline-flex items-center gap-2 px-4 py-2 bg-[#DC172B] hover:bg-[#EF3340] text-white text-xs font-semibold rounded-md whitespace-nowrap"
                  >
                    Minha conta
                  </Link>
                  <Link
                    to="/recrutamento"
                    className="px-3.5 py-2 bg-[#202027] hover:bg-[#2B2B35] border border-white/10 text-xs font-medium rounded-md whitespace-nowrap"
                  >
                    {recruitmentLinkLabel}
                  </Link>
                </>
              )}
            </div>
          </div>
        </section>
      )}

      {/* Destaques Competitivos: Próximo Confronto + Último Resultado Validado */}
      {(isVisible('matches') || isVisible('results')) && (
        <section className="max-w-7xl mx-auto px-4 sm:px-6 space-y-8">
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 items-stretch">
            {/* Destaque 1: Próximo Confronto */}
            {isVisible('matches') && (
              <div className="bg-[#15151A] border border-white/10 rounded-lg p-6 flex flex-col justify-between gap-5">
                <div className="space-y-4">
                  <div className="flex items-center justify-between gap-3 border-b border-white/8 pb-3">
                    <div className="flex items-center gap-2">
                      <Calendar className="w-4 h-4 text-[#EF3340]" />
                      <h2 className="font-display text-2xl font-bold text-white">
                        Próximo Confronto
                      </h2>
                    </div>
                    <Link
                      to="/competitivo"
                      className="text-xs text-[#A1A1AA] hover:text-white whitespace-nowrap"
                    >
                      Ver calendário
                    </Link>
                  </div>

                  {upcomingState.status === 'loading' ? (
                    <LoadingSkeleton rows={2} />
                  ) : upcomingState.status === 'error' ? (
                    <ErrorState
                      title="Falha ao consultar agenda"
                      description={upcomingState.message}
                      onRetry={retryAll}
                    />
                  ) : !nextMatch ? (
                    <EmptyState
                      title="Nenhum confronto público agendado"
                      description="Assim que a próxima série oficial for agendada no painel competitivo, data, horário e adversário aparecerão aqui."
                    />
                  ) : (
                    <div className="space-y-4">
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-[#A1A1AA]">
                        <span className="font-semibold text-[#EF3340]">
                          {nextMatch.tournamentName || 'Confronto oficial NXF'}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono-tabular text-[#E4E4E7]">
                          {nextMatch.format}
                        </span>
                        {nextMatch.status === 'live_manual' && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="text-amber-400 font-semibold">
                              Em andamento
                            </span>
                          </>
                        )}
                      </div>

                      <div>
                        <p className="font-display text-2xl sm:text-3xl font-bold text-white leading-tight">
                          {nextMatch.teamAName || nextMatch.teamName}{' '}
                          <span className="text-[#71717A] font-normal text-xl mx-1">vs</span>{' '}
                          {nextMatch.teamBName || nextMatch.opponentName}
                        </p>
                      </div>

                      {nextMatchDt && (
                        <div className="flex flex-wrap items-center gap-x-5 gap-y-1.5 text-xs text-[#D4D4D8] pt-1">
                          <span className="inline-flex items-center gap-1.5 font-mono-tabular">
                            <Calendar className="w-3.5 h-3.5 text-[#A1A1AA]" />
                            {nextMatchDt.dateLabel}
                          </span>
                          <span className="inline-flex items-center gap-1.5 font-mono-tabular">
                            <Clock className="w-3.5 h-3.5 text-[#A1A1AA]" />
                            {nextMatchDt.timeLabel}
                          </span>
                        </div>
                      )}
                    </div>
                  )}
                </div>

                {nextMatch && (
                  <div className="pt-4 border-t border-white/8 flex flex-wrap items-center justify-between gap-3">
                    <Link
                      to={`/competitivo/partidas/${encodeURIComponent(nextMatch.id)}`}
                      className="inline-flex items-center gap-2 px-4 min-h-[42px] bg-[#DC172B] hover:bg-[#EF3340] text-white text-xs font-semibold rounded-md transition-colors whitespace-nowrap"
                    >
                      <span>Ver detalhes da partida</span>
                      <ArrowRight className="w-3.5 h-3.5" />
                    </Link>
                    {nextMatch.teamId && (
                      <Link
                        to={`/equipes/${encodeURIComponent(nextMatch.teamId)}`}
                        className="text-xs text-[#A1A1AA] hover:text-white whitespace-nowrap"
                      >
                        Abrir equipe
                      </Link>
                    )}
                  </div>
                )}
              </div>
            )}

            {/* Destaque 2: Último Resultado Validado */}
            {isVisible('results') && (
              <div className="bg-[#15151A] border border-white/10 rounded-lg p-6 flex flex-col justify-between gap-5">
                <div className="space-y-4">
                  <div className="flex items-center justify-between gap-3 border-b border-white/8 pb-3">
                    <div className="flex items-center gap-2">
                      <Trophy className="w-4 h-4 text-[#EF3340]" />
                      <h2 className="font-display text-2xl font-bold text-white">
                        Último Resultado Validado
                      </h2>
                    </div>
                    <Link
                      to="/competitivo"
                      className="text-xs text-[#A1A1AA] hover:text-white whitespace-nowrap"
                    >
                      Histórico completo
                    </Link>
                  </div>

                  {resultsState.status === 'loading' ? (
                    <LoadingSkeleton rows={2} />
                  ) : resultsState.status === 'error' ? (
                    <ErrorState
                      title="Falha ao consultar resultados"
                      description={resultsState.message}
                      onRetry={retryAll}
                    />
                  ) : !latestValidatedResult ? (
                    <EmptyState
                      title="Nenhum resultado validado publicado"
                      description="Os placares finais oficiais aparecem aqui após encerramento e validação pela organização."
                    />
                  ) : (
                    <div className="space-y-4">
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-[#A1A1AA]">
                        <span className="font-semibold text-[#E4E4E7]">
                          {latestValidatedResult.tournamentName || 'Série oficial NXF'}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono-tabular">
                          {latestValidatedResult.format}
                        </span>
                        {latestResultDt && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="font-mono-tabular">
                              {latestResultDt.dateLabel}
                            </span>
                          </>
                        )}
                      </div>

                      <div className="flex items-center justify-between gap-4 bg-[#0D0D10] border border-white/8 rounded-md p-4">
                        <div className="min-w-0 space-y-0.5">
                          <p className="text-base sm:text-lg font-bold text-white truncate">
                            {latestValidatedResult.teamAName || latestValidatedResult.teamName}
                          </p>
                          <p className="text-sm text-[#A1A1AA] truncate">
                            vs {latestValidatedResult.teamBName || latestValidatedResult.opponentName}
                          </p>
                        </div>
                        <div className="font-mono-tabular text-3xl font-bold text-white shrink-0">
                          {latestValidatedResult.nxfScore ?? 0} :{' '}
                          {latestValidatedResult.opponentScore ?? 0}
                        </div>
                      </div>

                      <p className="inline-flex items-center gap-1.5 text-xs text-emerald-400">
                        <ShieldCheck className="w-3.5 h-3.5 shrink-0" />
                        <span>
                          Resultado oficial NXF
                          {latestValidatedResult.resultSource === 'auto_tracker'
                            ? ' · Validado via Battlelog'
                            : ' · Validado pela organização'}
                        </span>
                      </p>
                    </div>
                  )}
                </div>

                {latestValidatedResult && (
                  <div className="pt-4 border-t border-white/8 flex flex-wrap items-center justify-between gap-3">
                    <Link
                      to={`/competitivo/partidas/${encodeURIComponent(latestValidatedResult.id)}`}
                      className="inline-flex items-center gap-2 px-4 min-h-[42px] bg-[#202027] hover:bg-[#DC172B] border border-white/10 hover:border-[#DC172B] text-white text-xs font-semibold rounded-md transition-colors whitespace-nowrap"
                    >
                      <span>Ver detalhes da partida</span>
                      <ArrowRight className="w-3.5 h-3.5" />
                    </Link>
                    {latestValidatedResult.teamId && (
                      <Link
                        to={`/equipes/${encodeURIComponent(latestValidatedResult.teamId)}`}
                        className="text-xs text-[#A1A1AA] hover:text-white whitespace-nowrap"
                      >
                        Histórico da equipe
                      </Link>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Demais confrontos agendados e resultados recentes (quando houver mais de 1) */}
          {(upcomingList.length > 0 || recentResultsList.length > 0) && (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
              {isVisible('matches') && upcomingList.length > 0 && (
                <div className="space-y-3">
                  <h3 className="text-xs font-semibold text-[#A1A1AA]">
                    Outros confrontos agendados
                  </h3>
                  <div className="bg-[#15151A] border border-white/8 rounded-lg divide-y divide-white/6">
                    {upcomingList.map((m) => (
                      <Link
                        key={m.id}
                        to={`/competitivo/partidas/${encodeURIComponent(m.id)}`}
                        className="p-4 flex items-center justify-between gap-4 hover:bg-[#1B1B22] transition-colors"
                      >
                        <div className="min-w-0">
                          <p className="text-xs text-[#A1A1AA] truncate">
                            {m.tournamentName || 'Confronto oficial'} · {m.format}
                          </p>
                          <p className="text-sm font-semibold text-white mt-0.5 truncate">
                            {m.teamAName || m.teamName} vs {m.teamBName || m.opponentName}
                          </p>
                        </div>
                        <span className="font-mono-tabular text-xs text-[#A1A1AA] shrink-0">
                          {formatFirestoreDate(m.scheduledAt)}
                        </span>
                      </Link>
                    ))}
                  </div>
                </div>
              )}

              {isVisible('results') && recentResultsList.length > 0 && (
                <div className="space-y-3">
                  <h3 className="text-xs font-semibold text-[#A1A1AA]">
                    Outros resultados oficiais
                  </h3>
                  <div className="bg-[#15151A] border border-white/8 rounded-lg divide-y divide-white/6">
                    {recentResultsList.map((m) => (
                      <Link
                        key={m.id}
                        to={`/competitivo/partidas/${encodeURIComponent(m.id)}`}
                        className="p-4 flex items-center justify-between gap-4 hover:bg-[#1B1B22] transition-colors"
                      >
                        <div className="min-w-0">
                          <p className="text-xs text-[#A1A1AA] truncate">
                            {m.tournamentName || 'Série encerrada'} · {m.format}
                          </p>
                          <p className="text-sm font-semibold text-white mt-0.5 truncate">
                            {m.teamAName || m.teamName} vs {m.teamBName || m.opponentName}
                          </p>
                        </div>
                        <span className="font-mono-tabular text-base font-bold text-white shrink-0">
                          {m.nxfScore ?? 0} : {m.opponentScore ?? 0}
                        </span>
                      </Link>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}
        </section>
      )}

      {/* Equipes Públicas Ativas */}
      {isVisible('teams') && (
        <section className="max-w-7xl mx-auto px-4 sm:px-6 space-y-5">
          <div className="flex items-center justify-between border-b border-white/8 pb-3">
            <div className="flex items-center gap-2">
              <Users className="w-4 h-4 text-[#EF3340]" />
              <h2 className="font-display text-2xl font-bold">Equipes NXF</h2>
            </div>
            <Link to="/equipes" className="text-xs text-[#A1A1AA] hover:text-white">
              Todas as divisões
            </Link>
          </div>
          {teamsState.status === 'loading' ? (
            <LoadingSkeleton rows={2} />
          ) : teamsState.status === 'error' ? (
            <ErrorState
              title="Falha ao consultar equipes"
              description={teamsState.message}
              onRetry={retryAll}
            />
          ) : teamsState.data.length === 0 ? (
            <EmptyState
              title="Nenhuma equipe pública ativa"
              description="As divisões ativas e publicadas da NXF eSports aparecerão aqui assim que forem disponibilizadas no painel."
            />
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-5">
              {teamsState.data.slice(0, 6).map((team) => (
                <Link
                  key={team.id}
                  to={`/equipes/${encodeURIComponent(team.id)}`}
                  className="bg-[#15151A] border border-white/8 hover:border-white/20 rounded-lg overflow-hidden transition-colors flex flex-col"
                >
                  <SafeImage
                    src={team.bannerUrl || team.logoUrl}
                    alt={team.name}
                    className="h-36 w-full object-cover"
                    fallbackLabel={team.name}
                  />
                  <div className="p-4 space-y-1.5">
                    <p className="text-xs text-[#EF3340] font-medium">{team.category}</p>
                    <h3 className="text-lg font-bold text-white">{team.name}</h3>
                    {team.description && (
                      <p className="text-xs text-[#A1A1AA] line-clamp-2">
                        {team.description}
                      </p>
                    )}
                  </div>
                </Link>
              ))}
            </div>
          )}
        </section>
      )}

      {/* Conquistas & Notícias */}
      <section className="max-w-7xl mx-auto px-4 sm:px-6 grid grid-cols-1 lg:grid-cols-3 gap-8">
        {isVisible('achievements') && (
          <div className="space-y-4">
            <div className="flex items-center justify-between border-b border-white/8 pb-3">
              <div className="flex items-center gap-2">
                <Shield className="w-4 h-4 text-[#EF3340]" />
                <h2 className="font-display text-2xl font-bold">Conquistas</h2>
              </div>
              <Link to="/sobre" className="text-xs text-[#A1A1AA] hover:text-white">
                Ver todas
              </Link>
            </div>
            {achievementsState.status === 'loading' ? (
              <LoadingSkeleton rows={2} />
            ) : achievementsState.status === 'error' ? (
              <ErrorState
                title="Falha ao consultar conquistas"
                description={achievementsState.message}
                onRetry={retryAll}
              />
            ) : achievementsState.data.length === 0 ? (
              <EmptyState
                title="Sem conquistas registradas"
                description="Títulos e pódios verificados pela organização serão exibidos nesta vitrine."
              />
            ) : (
              <div className="space-y-3">
                {achievementsState.data.map((ach) => (
                  <div
                    key={ach.id}
                    className="bg-[#15151A] border border-white/8 rounded-md p-4 space-y-1"
                  >
                    <p className="text-xs font-mono-tabular text-[#EF3340]">
                      {ach.placement}
                    </p>
                    <p className="text-sm font-semibold text-white">{ach.title}</p>
                    {ach.tournamentName && (
                      <p className="text-xs text-[#A1A1AA]">{ach.tournamentName}</p>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {isVisible('news') && (
          <div className="lg:col-span-2 space-y-4">
            <div className="flex items-center justify-between border-b border-white/8 pb-3">
              <div className="flex items-center gap-2">
                <Newspaper className="w-4 h-4 text-[#EF3340]" />
                <h2 className="font-display text-2xl font-bold">Últimas Notícias</h2>
              </div>
              <Link to="/noticias" className="text-xs text-[#A1A1AA] hover:text-white">
                Todas as matérias
              </Link>
            </div>
            {newsState.status === 'loading' ? (
              <LoadingSkeleton rows={2} />
            ) : newsState.status === 'error' ? (
              <ErrorState
                title="Falha ao consultar notícias"
                description={newsState.message}
                onRetry={retryAll}
              />
            ) : newsState.data.length === 0 ? (
              <EmptyState
                title="Nenhuma notícia publicada"
                description="Matérias e anúncios oficiais publicados no NXF Studio aparecerão aqui."
              />
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                {newsState.data.map((article) => (
                  <Link
                    key={article.id}
                    to={`/noticias/${article.slug}`}
                    className="bg-[#15151A] border border-white/8 hover:border-white/20 rounded-lg overflow-hidden transition-colors"
                  >
                    {article.coverImageUrl && (
                      <SafeImage
                        src={article.coverImageUrl}
                        alt={article.title}
                        className="h-36 w-full object-cover"
                      />
                    )}
                    <div className="p-4 space-y-1.5">
                      <p className="text-xs text-[#A1A1AA]">
                        {article.category || 'Comunicado'} ·{' '}
                        {formatFirestoreDate(article.publishedAt || article.createdAt)}
                      </p>
                      <h3 className="text-base font-bold text-white line-clamp-2">
                        {article.title}
                      </h3>
                      <p className="text-xs text-[#A1A1AA] line-clamp-2">
                        {article.summary}
                      </p>
                    </div>
                  </Link>
                ))}
              </div>
            )}
          </div>
        )}
      </section>

      {/* Recrutamento & Vagas Abertas */}
      {isVisible('recruitment') && (
        <section className="max-w-7xl mx-auto px-4 sm:px-6 space-y-4">
          <div className="flex items-center justify-between border-b border-white/8 pb-3">
            <div className="flex items-center gap-2">
              <UserCheck className="w-4 h-4 text-[#EF3340]" />
              <h2 className="font-display text-2xl font-bold">
                {openVacanciesCount > 0 ? 'Vagas Abertas' : 'Recrutamento'}
              </h2>
            </div>
            <Link to="/recrutamento" className="text-xs text-[#A1A1AA] hover:text-white">
              {recruitmentLinkLabel}
            </Link>
          </div>
          {vacanciesState.status === 'loading' ? (
            <LoadingSkeleton rows={2} />
          ) : vacanciesState.status === 'error' ? (
            <ErrorState
              title="Falha ao consultar recrutamento"
              description={vacanciesState.message}
              onRetry={retryAll}
            />
          ) : vacanciesState.data.length === 0 ? (
            <EmptyState
              title="Nenhuma vaga aberta no momento"
              description="Quando uma divisão abrir processo seletivo, os requisitos e prazos ficarão disponíveis nesta seção."
              action={
                <Link
                  to="/recrutamento"
                  className="inline-flex items-center gap-1.5 px-4 min-h-[40px] bg-[#202027] hover:bg-[#DC172B] text-white text-xs font-semibold rounded-md transition-colors"
                >
                  <span>Recrutamento</span>
                  <ArrowRight className="w-3.5 h-3.5" />
                </Link>
              }
            />
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              {vacanciesState.data.slice(0, 3).map((v) => (
                <div
                  key={v.id}
                  className="bg-[#15151A] border border-white/8 rounded-lg p-5 flex flex-col justify-between gap-4"
                >
                  <div className="space-y-1.5">
                    <p className="text-xs text-[#EF3340] font-medium">
                      {v.teamName} · {v.roleTarget}
                    </p>
                    <h3 className="text-base font-bold text-white">{v.title}</h3>
                    {v.requirements && (
                      <p className="text-xs text-[#A1A1AA] line-clamp-3">
                        {v.requirements}
                      </p>
                    )}
                  </div>
                  <Link
                    to="/recrutamento"
                    className="inline-flex items-center justify-center px-4 min-h-[40px] bg-[#202027] hover:bg-[#DC172B] text-white text-xs font-semibold rounded-md transition-colors"
                  >
                    Candidatar-se
                  </Link>
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      {/* Patrocinadores */}
      {isVisible('sponsors') && (
        <section className="max-w-7xl mx-auto px-4 sm:px-6 space-y-4">
          <div className="border-b border-white/8 pb-3">
            <h2 className="font-display text-2xl font-bold">
              Patrocinadores e Parceiros
            </h2>
          </div>
          {sponsorsState.status === 'loading' ? (
            <LoadingSkeleton rows={1} />
          ) : sponsorsState.status === 'error' ? (
            <ErrorState
              title="Falha ao consultar parceiros"
              description={sponsorsState.message}
              onRetry={retryAll}
            />
          ) : sponsorsState.data.length === 0 ? (
            <p className="text-sm text-[#9292A0]">
              Nenhum parceiro ativo cadastrado no NXF Studio até o momento.
            </p>
          ) : (
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
              {sponsorsState.data.map((s) => {
                const safeHref = isValidPublicHttpUrl(s.websiteUrl) ? s.websiteUrl : null;
                const inner = s.logoUrl ? (
                  <SafeImage
                    src={s.logoUrl}
                    alt={s.name}
                    className="max-h-12 object-contain"
                    fallbackLabel={s.name}
                  />
                ) : (
                  <span className="text-sm font-semibold text-white">{s.name}</span>
                );
                return safeHref ? (
                  <a
                    key={s.id}
                    href={safeHref}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="bg-[#15151A] border border-white/10 hover:border-[#DC172B]/60 rounded-lg p-4 flex items-center justify-center h-24 transition-colors"
                  >
                    {inner}
                  </a>
                ) : (
                  <div
                    key={s.id}
                    className="bg-[#15151A] border border-white/10 rounded-lg p-4 flex items-center justify-center h-24"
                  >
                    {inner}
                  </div>
                );
              })}
            </div>
          )}
        </section>
      )}
    </div>
  );
}
