import React, { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowRight,
  CalendarClock,
  CheckCircle2,
  ExternalLink,
  Filter,
  Radar,
  RefreshCw,
  ShieldCheck,
  Swords,
  Target,
  Trophy,
  Users,
} from 'lucide-react';
import { apiFetch } from '../../lib/apiClient';
import { formatTeamRoleLabel } from '../../lib/panelNavigation';
import { classifyMatchResultState } from '../../lib/competitiveHelpers';
import { resolveProfileAvatarUrl } from '../../lib/profileMedia';
import { EmptyState, ErrorState, LoadingSkeleton } from '../common/StateViews';
import type {
  ClubHubPeriod,
  ClubHubResponse,
  ClubHubRosterPlayer,
} from '../../types/nxf';

const PERIOD_OPTIONS: Array<{ id: ClubHubPeriod; label: string }> = [
  { id: '7d', label: '7 dias' },
  { id: '30d', label: '30 dias' },
  { id: '90d', label: '90 dias' },
  { id: 'all', label: 'Todo histórico' },
];

function formatDateTimePt(iso: string | null | undefined): string {
  if (!iso) return 'Sem registro';
  const parsed = Date.parse(iso);
  if (!Number.isFinite(parsed)) return iso;
  return new Date(parsed).toLocaleString('pt-BR', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function formatOutcomeLabel(outcome: 'victory' | 'defeat' | 'draw' | 'unknown'): {
  label: string;
  colorClass: string;
} {
  if (outcome === 'victory') return { label: 'Vitória', colorClass: 'text-emerald-400' };
  if (outcome === 'defeat') return { label: 'Derrota', colorClass: 'text-[#EF3340]' };
  if (outcome === 'draw') return { label: 'Empate', colorClass: 'text-amber-300' };
  return { label: 'Indefinido', colorClass: 'text-[#71717A]' };
}

export interface ClubHubPanelProps {
  refreshSignal?: number;
  canScheduleTrainings?: boolean;
  canTriggerSync?: boolean;
  onTriggerSync?: () => void;
  syncBusy?: boolean;
  onOpenMatch?: (matchId: string) => void;
  onOpenValidation?: (matchId?: string) => void;
}

export function ClubHubPanel({
  refreshSignal = 0,
  canScheduleTrainings = false,
  canTriggerSync = false,
  onTriggerSync,
  syncBusy = false,
  onOpenMatch,
  onOpenValidation,
}: ClubHubPanelProps) {
  const [selectedTeamId, setSelectedTeamId] = useState<string>('');
  const [period, setPeriod] = useState<ClubHubPeriod>('all');
  const [modeFilter, setModeFilter] = useState<string>('all');
  const [mapFilter, setMapFilter] = useState<string>('all');
  const [expandedPlayerUid, setExpandedPlayerUid] = useState<string | null>(null);

  const [hubState, setHubState] = useState<
    | { status: 'loading' }
    | { status: 'ready'; data: ClubHubResponse }
    | { status: 'error'; message: string }
  >({ status: 'loading' });

  const loadHub = useCallback(
    async (params: { teamId: string; period: ClubHubPeriod; mode: string; map: string }) => {
      setHubState((prev) => (prev.status === 'ready' ? prev : { status: 'loading' }));
      try {
        const qs = new URLSearchParams();
        if (params.teamId) qs.set('teamId', params.teamId);
        qs.set('period', params.period);
        if (params.mode && params.mode !== 'all') qs.set('mode', params.mode);
        if (params.map && params.map !== 'all') qs.set('map', params.map);

        const data = await apiFetch<ClubHubResponse>(`/api/brawl/club-hub?${qs.toString()}`);
        setHubState({ status: 'ready', data });
        if (!params.teamId && data.selectedTeam?.id) {
          setSelectedTeamId(data.selectedTeam.id);
        }
      } catch (err) {
        setHubState({
          status: 'error',
          message:
            err instanceof Error
              ? err.message
              : 'Não foi possível carregar a Central do Clube NXF.',
        });
      }
    },
    []
  );

  useEffect(() => {
    void loadHub({
      teamId: selectedTeamId,
      period,
      mode: modeFilter,
      map: mapFilter,
    });
  }, [loadHub, selectedTeamId, period, modeFilter, mapFilter, refreshSignal]);

  const handleSelectTeam = (teamId: string) => {
    setSelectedTeamId(teamId);
    setModeFilter('all');
    setMapFilter('all');
    setExpandedPlayerUid(null);
  };

  if (hubState.status === 'loading') {
    return <LoadingSkeleton rows={4} />;
  }

  if (hubState.status === 'error') {
    return (
      <ErrorState
        title="Central do Clube NXF indisponível"
        description={hubState.message}
        onRetry={() =>
          void loadHub({
            teamId: selectedTeamId,
            period,
            mode: modeFilter,
            map: mapFilter,
          })
        }
      />
    );
  }

  const hub = hubState.data;
  const { overview, syncStatus, selectedTeam } = hub;
  const syncFailed = !syncStatus.isOperational;

  return (
    <div className="space-y-6">
      {/* Cabeçalho da Central do Clube NXF */}
      <section className="bg-[#15151A] border border-white/8 rounded-lg p-5 space-y-4">
        <div className="flex flex-col md:flex-row md:items-start justify-between gap-4 border-b border-white/8 pb-4">
          <div className="space-y-1 min-w-0">
            <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-[#71717A]">
              Central do Clube NXF · Inteligência Competitiva
            </p>
            <h2 className="font-display text-2xl font-bold text-white">
              Elenco, Agenda, Preparação e Resultados
            </h2>
            <p className="text-xs text-[#A1A1AA] max-w-3xl leading-relaxed">
              Visão integrada do clube conectando treinos, partidas oficiais, desempenho por período, modo e mapa, e telemetria oficial da Supercell.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <div className="text-right text-[11px] text-[#71717A] mr-1">
              <p>Última atualização confirmada</p>
              <p className="font-mono-tabular text-[#E4E4E7]">
                {formatDateTimePt(hub.lastUpdatedAt)}
              </p>
            </div>
            <button
              type="button"
              disabled={syncBusy}
              onClick={() =>
                void loadHub({
                  teamId: selectedTeamId,
                  period,
                  mode: modeFilter,
                  map: mapFilter,
                })
              }
              className="inline-flex items-center gap-1.5 px-3 min-h-[40px] rounded-md bg-[#202027] hover:bg-[#2B2B35] border border-white/10 text-xs font-semibold text-white"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              Atualizar
            </button>
            {canTriggerSync && onTriggerSync && (
              <button
                type="button"
                disabled={syncBusy}
                onClick={onTriggerSync}
                className="inline-flex items-center gap-1.5 px-3.5 min-h-[40px] rounded-md bg-[#DC172B] hover:bg-[#EF3340] disabled:opacity-50 text-xs font-semibold text-white"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${syncBusy ? 'animate-spin' : ''}`} />
                Sincronizar Supercell
              </button>
            )}
          </div>
        </div>

        {/* Aviso explícito quando a sincronização Supercell falhou — preserva os últimos dados confirmados */}
        {syncFailed && (
          <div className="bg-[#0D0D10] border border-amber-500/45 rounded-md p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs">
            <div className="flex items-start gap-2.5 min-w-0">
              <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
              <div className="space-y-0.5 min-w-0">
                <p className="font-semibold text-white">
                  Sincronização Supercell não operacional
                  {syncStatus.lastHttpStatus ? ` (HTTP ${syncStatus.lastHttpStatus})` : ''} — exibindo os últimos dados confirmados no banco.
                </p>
                <p className="text-[#A1A1AA] leading-relaxed">
                  {syncStatus.lastError || syncStatus.nextAction}
                </p>
                <p className="text-[11px] font-mono-tabular text-[#71717A]">
                  Último sucesso confirmado: {formatDateTimePt(syncStatus.lastSuccessAt)} · Última tentativa: {formatDateTimePt(syncStatus.lastRunAt)}
                </p>
              </div>
            </div>
            <Link
              to="/painel/system?tab=integrations"
              className="inline-flex items-center gap-1.5 px-3 min-h-[38px] rounded-md bg-[#202027] hover:bg-[#2B2B35] border border-white/10 text-xs font-semibold text-white whitespace-nowrap shrink-0"
            >
              Ver diagnóstico
              <ArrowRight className="w-3.5 h-3.5" />
            </Link>
          </div>
        )}

        {/* 1. VISÃO DO CLUBE: Próximo treino, Próxima partida, Validação e Estado da Sincronização */}
        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3">
          {/* Próximo treino */}
          <div className="bg-[#0D0D10] border border-white/8 rounded-md p-4 flex flex-col justify-between gap-3">
            <div className="space-y-1">
              <p className="text-[11px] uppercase tracking-wider text-[#71717A] flex items-center gap-1.5">
                <CalendarClock className="w-3.5 h-3.5 text-[#EF3340]" />
                Próximo treino
              </p>
              {overview.nextTraining ? (
                <>
                  <p className="text-sm font-bold text-white truncate">
                    {overview.nextTraining.title}
                  </p>
                  <p className="text-xs text-[#A1A1AA]">
                    {overview.nextTraining.teamName}
                    {overview.nextTraining.durationMinutes
                      ? ` · ${overview.nextTraining.durationMinutes} min`
                      : ''}
                  </p>
                  <p className="text-[11px] font-mono-tabular text-[#71717A]">
                    {formatDateTimePt(overview.nextTraining.scheduledAtIso)}
                  </p>
                </>
              ) : (
                <p className="text-xs text-[#71717A]">Nenhuma sessão futura agendada.</p>
              )}
            </div>
            {overview.nextTraining ? (
              <Link
                to={`/painel/treinos?training=${encodeURIComponent(overview.nextTraining.id)}`}
                className="inline-flex items-center gap-1 text-xs font-semibold text-[#EF3340] hover:underline"
              >
                Abrir treino
                <ArrowRight className="w-3.5 h-3.5" />
              </Link>
            ) : canScheduleTrainings ? (
              <Link
                to={
                  selectedTeam
                    ? `/painel/treinos?team=${encodeURIComponent(selectedTeam.id)}&schedule=1`
                    : '/painel/treinos'
                }
                className="inline-flex items-center gap-1 text-xs font-semibold text-[#EF3340] hover:underline"
              >
                Agendar treino
                <ArrowRight className="w-3.5 h-3.5" />
              </Link>
            ) : null}
          </div>

          {/* Próxima partida */}
          <div className="bg-[#0D0D10] border border-white/8 rounded-md p-4 flex flex-col justify-between gap-3">
            <div className="space-y-1">
              <p className="text-[11px] uppercase tracking-wider text-[#71717A] flex items-center gap-1.5">
                <Swords className="w-3.5 h-3.5 text-[#EF3340]" />
                Próxima partida
              </p>
              {overview.nextMatch ? (
                <>
                  <p className="text-sm font-bold text-white truncate">
                    {overview.nextMatch.teamAName} × {overview.nextMatch.teamBName}
                  </p>
                  <p className="text-xs text-[#A1A1AA] truncate">
                    {overview.nextMatch.tournamentName} · {overview.nextMatch.format}
                  </p>
                  <p className="text-[11px] font-mono-tabular text-[#71717A]">
                    {overview.nextMatch.status === 'live_manual'
                      ? `Em andamento (${overview.nextMatch.nxfScore}:${overview.nextMatch.opponentScore})`
                      : formatDateTimePt(overview.nextMatch.scheduledAtIso)}
                  </p>
                </>
              ) : (
                <p className="text-xs text-[#71717A]">Nenhuma partida agendada no momento.</p>
              )}
            </div>
            {overview.nextMatch ? (
              onOpenMatch ? (
                <button
                  type="button"
                  onClick={() => onOpenMatch(overview.nextMatch!.id)}
                  className="inline-flex items-center gap-1 text-xs font-semibold text-[#EF3340] hover:underline self-start"
                >
                  Abrir confronto
                  <ArrowRight className="w-3.5 h-3.5" />
                </button>
              ) : (
                <Link
                  to={`/painel/competitivo?tab=matches&match=${encodeURIComponent(overview.nextMatch.id)}`}
                  className="inline-flex items-center gap-1 text-xs font-semibold text-[#EF3340] hover:underline"
                >
                  Abrir confronto
                  <ArrowRight className="w-3.5 h-3.5" />
                </Link>
              )
            ) : (
              <Link
                to="/painel/competitivo?tab=matches"
                className="inline-flex items-center gap-1 text-xs font-semibold text-[#A1A1AA] hover:text-white"
              >
                Ver partidas
                <ArrowRight className="w-3.5 h-3.5" />
              </Link>
            )}
          </div>

          {/* Fila de validação */}
          <div className="bg-[#0D0D10] border border-white/8 rounded-md p-4 flex flex-col justify-between gap-3">
            <div className="space-y-1">
              <p className="text-[11px] uppercase tracking-wider text-[#71717A] flex items-center gap-1.5">
                <Radar className="w-3.5 h-3.5 text-[#EF3340]" />
                Validação manual
              </p>
              <p className="font-mono-tabular text-2xl font-bold text-white">
                {overview.pendingValidationTotal}
              </p>
              <p className="text-xs text-[#A1A1AA]">
                {overview.pendingValidationTotal > 0
                  ? 'Correspondência(s) aguardando revisão antes da publicação oficial.'
                  : 'Nenhuma pendência na fila de revisão manual.'}
              </p>
            </div>
            {onOpenValidation ? (
              <button
                type="button"
                onClick={() => onOpenValidation()}
                className="inline-flex items-center gap-1 text-xs font-semibold text-[#EF3340] hover:underline self-start"
              >
                Abrir fila de validação
                <ArrowRight className="w-3.5 h-3.5" />
              </button>
            ) : (
              <Link
                to="/painel/competitivo?tab=validation"
                className="inline-flex items-center gap-1 text-xs font-semibold text-[#EF3340] hover:underline"
              >
                Abrir fila de validação
                <ArrowRight className="w-3.5 h-3.5" />
              </Link>
            )}
          </div>

          {/* Estado da sincronização Supercell */}
          <div className="bg-[#0D0D10] border border-white/8 rounded-md p-4 flex flex-col justify-between gap-3">
            <div className="space-y-1">
              <p className="text-[11px] uppercase tracking-wider text-[#71717A] flex items-center gap-1.5">
                {syncStatus.isOperational ? (
                  <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" />
                ) : (
                  <AlertTriangle className="w-3.5 h-3.5 text-amber-400" />
                )}
                Sincronização Brawl
              </p>
              <p
                className={`text-sm font-bold ${
                  syncStatus.isOperational ? 'text-emerald-400' : 'text-amber-300'
                }`}
              >
                {syncStatus.isOperational ? 'Operacional (HTTP 200)' : 'Atenção / Degradada'}
              </p>
              <p className="text-[11px] font-mono-tabular text-[#A1A1AA]">
                Último sucesso: {formatDateTimePt(syncStatus.lastSuccessAt)}
              </p>
            </div>
            <Link
              to="/painel/system?tab=integrations"
              className="inline-flex items-center gap-1 text-xs font-semibold text-[#A1A1AA] hover:text-white"
            >
              Diagnóstico da API
              <ArrowRight className="w-3.5 h-3.5" />
            </Link>
          </div>
        </div>
      </section>

      {/* 2. EQUIPES, JOGADORES E FILTROS (PERÍODO / MODO / MAPA) */}
      <section className="bg-[#15151A] border border-white/8 rounded-lg p-5 space-y-5">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 border-b border-white/8 pb-4">
          <div className="space-y-1">
            <h3 className="font-display text-xl font-bold text-white flex items-center gap-2">
              <Users className="w-4 h-4 text-[#EF3340]" />
              Equipes, Elenco e Desempenho
            </h3>
            <p className="text-xs text-[#A1A1AA]">
              Selecione uma divisão para consultar o elenco, abrir o perfil de cada jogador e filtrar o desempenho real por período, modo e mapa.
            </p>
          </div>

          {selectedTeam && canScheduleTrainings && (
            <Link
              to={`/painel/treinos?team=${encodeURIComponent(selectedTeam.id)}&schedule=1`}
              className="self-start lg:self-auto inline-flex items-center gap-1.5 px-4 min-h-[40px] rounded-md bg-[#DC172B] hover:bg-[#EF3340] text-xs font-semibold text-white shrink-0"
            >
              <CalendarClock className="w-3.5 h-3.5" />
              Agendar treino ({selectedTeam.name})
            </Link>
          )}
        </div>

        {/* Seletor de equipes */}
        {hub.teams.length === 0 ? (
          <EmptyState
            title="Nenhuma equipe ativa cadastrada"
            description="Cadastre equipes e vincule jogadores em Equipes e Elencos para acompanhar o desempenho por divisão."
          />
        ) : (
          <>
            <div className="flex flex-wrap gap-2">
              {hub.teams.map((tm) => {
                const active = selectedTeam?.id === tm.id;
                return (
                  <button
                    key={tm.id}
                    type="button"
                    onClick={() => handleSelectTeam(tm.id)}
                    className={`px-3.5 min-h-[40px] rounded-md border text-xs font-semibold transition-colors ${
                      active
                        ? 'bg-[#202027] border-[#DC172B] text-white'
                        : 'bg-[#0D0D10] border-white/8 text-[#A1A1AA] hover:text-white'
                    }`}
                  >
                    <span>{tm.name}</span>
                    <span className="ml-2 font-mono-tabular text-[11px] text-[#71717A]">
                      {tm.rosterCount} m · {tm.analyzedBattles} bat.
                    </span>
                  </button>
                );
              })}
            </div>

            {/* Barra de filtros: Período, Modo e Mapa */}
            <div className="bg-[#0D0D10] border border-white/8 rounded-md p-3.5 flex flex-col md:flex-row md:items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-[11px] text-[#71717A] inline-flex items-center gap-1 mr-1">
                  <Filter className="w-3.5 h-3.5" /> Período:
                </span>
                {PERIOD_OPTIONS.map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setPeriod(opt.id)}
                    className={`px-2.5 min-h-[34px] rounded text-xs font-medium transition-colors ${
                      period === opt.id
                        ? 'bg-[#DC172B] text-white'
                        : 'bg-[#15151A] text-[#A1A1AA] hover:text-white border border-white/8'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <select
                  aria-label="Filtrar por modo"
                  value={modeFilter}
                  onChange={(e) => {
                    setModeFilter(e.target.value);
                    setMapFilter('all');
                  }}
                  className="min-h-[36px] bg-[#15151A] border border-white/12 rounded-md px-2.5 text-xs text-white"
                >
                  <option value="all">Todos os modos</option>
                  {hub.filters.availableModes.map((md) => (
                    <option key={md} value={md}>
                      {md}
                    </option>
                  ))}
                </select>
                <select
                  aria-label="Filtrar por mapa"
                  value={mapFilter}
                  onChange={(e) => setMapFilter(e.target.value)}
                  className="min-h-[36px] bg-[#15151A] border border-white/12 rounded-md px-2.5 text-xs text-white"
                >
                  <option value="all">Todos os mapas</option>
                  {hub.filters.availableMaps.map((mp) => (
                    <option key={mp} value={mp}>
                      {mp}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {selectedTeam && (
              <div className="space-y-6">
                {/* Resumo quantitativo da equipe selecionada */}
                <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
                  <div className="bg-[#0D0D10] border border-white/8 rounded-md p-3.5">
                    <p className="text-[11px] text-[#71717A]">Partidas analisadas</p>
                    <p className="font-mono-tabular text-xl font-bold text-white mt-0.5">
                      {selectedTeam.analyzedBattles}
                    </p>
                    <p className="text-[11px] text-[#A1A1AA]">
                      {selectedTeam.squadBattles} em squad (2+ membros)
                    </p>
                  </div>
                  <div className="bg-[#0D0D10] border border-white/8 rounded-md p-3.5">
                    <p className="text-[11px] text-[#71717A]">Aproveitamento (Win Rate)</p>
                    <p className="font-mono-tabular text-xl font-bold text-white mt-0.5">
                      {selectedTeam.analyzedBattles > 0 ? `${selectedTeam.winRate}%` : '—'}
                    </p>
                    <p className="text-[11px] font-mono-tabular text-[#A1A1AA]">
                      {selectedTeam.wins}V · {selectedTeam.losses}D
                      {selectedTeam.draws > 0 ? ` · ${selectedTeam.draws}E` : ''}
                    </p>
                  </div>
                  <div className="bg-[#0D0D10] border border-white/8 rounded-md p-3.5">
                    <p className="text-[11px] text-[#71717A]">Elenco ativo</p>
                    <p className="font-mono-tabular text-xl font-bold text-white mt-0.5">
                      {selectedTeam.roster.length}
                    </p>
                    <p className="text-[11px] text-[#A1A1AA]">
                      {selectedTeam.isPublic ? 'Visível no portal público' : 'Equipe interna'}
                    </p>
                  </div>
                  <div className="bg-[#0D0D10] border border-white/8 rounded-md p-3.5">
                    <p className="text-[11px] text-[#71717A]">Prontidão para preparo</p>
                    <p
                      className={`text-sm font-bold mt-1 ${
                        selectedTeam.sufficientData ? 'text-emerald-400' : 'text-amber-300'
                      }`}
                    >
                      {selectedTeam.sufficientData ? 'Dados suficientes' : 'Histórico insuficiente'}
                    </p>
                    <p className="text-[11px] font-mono-tabular text-[#A1A1AA]">
                      Mínimo recomendado: {selectedTeam.minRecommendedBattles} partidas
                    </p>
                  </div>
                </div>

                {/* Lista do elenco com link direto ao perfil (sem banner, foto apenas por upload) */}
                <div className="space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <h4 className="text-sm font-bold text-white">
                      Elenco de {selectedTeam.name} ({selectedTeam.roster.length})
                    </h4>
                    <Link
                      to={`/painel/organizacao?tab=teams&team=${encodeURIComponent(selectedTeam.id)}`}
                      className="text-xs font-semibold text-[#A1A1AA] hover:text-white inline-flex items-center gap-1"
                    >
                      Gerenciar elenco
                      <ArrowRight className="w-3.5 h-3.5" />
                    </Link>
                  </div>

                  {selectedTeam.roster.length === 0 ? (
                    <div className="bg-[#0D0D10] border border-white/8 rounded-md p-4 text-xs text-[#A1A1AA]">
                      Nenhum integrante vinculado a esta equipe. Vincule jogadores em Equipes e Elencos.
                    </div>
                  ) : (
                    <div className="divide-y divide-white/8 border border-white/8 rounded-md bg-[#0D0D10]">
                      {selectedTeam.roster.map((player: ClubHubRosterPlayer) => {
                        const safeAvatar = resolveProfileAvatarUrl(player.avatarUrl);
                        const isExpanded = expandedPlayerUid === player.uid;
                        const initials = player.nickname.slice(0, 2).toUpperCase();

                        return (
                          <div key={player.uid} className="p-3.5 space-y-3">
                            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                              <div className="flex items-center gap-3 min-w-0">
                                {safeAvatar ? (
                                  <img
                                    src={safeAvatar}
                                    alt={player.nickname}
                                    className="w-10 h-10 rounded-md object-cover border border-white/10 shrink-0 bg-[#15151A]"
                                  />
                                ) : (
                                  <div className="w-10 h-10 rounded-md bg-[#202027] border border-white/10 flex items-center justify-center text-xs font-bold text-white shrink-0">
                                    {initials}
                                  </div>
                                )}
                                <div className="min-w-0">
                                  <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                                    <span className="text-sm font-bold text-white truncate">
                                      {player.nickname}
                                    </span>
                                    <span className="text-[11px] text-[#A1A1AA]">
                                      · {formatTeamRoleLabel(player.roleInTeam)}
                                    </span>
                                    {player.brawlTag && (
                                      <span className="text-[11px] font-mono-tabular text-[#71717A]">
                                        · {player.brawlTag}
                                      </span>
                                    )}
                                  </div>
                                  <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] font-mono-tabular text-[#A1A1AA]">
                                    <span>
                                      Troféus:{' '}
                                      <strong className="text-white">
                                        {player.trophies !== null
                                          ? player.trophies.toLocaleString('pt-BR')
                                          : '—'}
                                      </strong>
                                    </span>
                                    <span>·</span>
                                    <span>
                                      Filtro atual:{' '}
                                      <strong className="text-white">
                                        {player.analyzedBattles} bat.
                                      </strong>
                                      {player.analyzedBattles > 0
                                        ? ` (${player.wins}V/${player.losses}D · ${player.winRate}%)`
                                        : ' (sem histórico no filtro)'}
                                    </span>
                                  </div>
                                </div>
                              </div>

                              <div className="flex flex-wrap items-center gap-2 shrink-0">
                                <button
                                  type="button"
                                  onClick={() =>
                                    setExpandedPlayerUid(isExpanded ? null : player.uid)
                                  }
                                  className="px-3 min-h-[36px] rounded-md bg-[#15151A] hover:bg-[#202027] border border-white/10 text-xs font-medium text-[#E4E4E7]"
                                >
                                  {isExpanded ? 'Ocultar detalhes' : 'Ver desempenho'}
                                </button>
                                <Link
                                  to={`/membro/${encodeURIComponent(player.uid)}`}
                                  className="inline-flex items-center gap-1 px-3 min-h-[36px] rounded-md bg-[#202027] hover:bg-[#2B2B35] border border-white/10 text-xs font-semibold text-white"
                                >
                                  Perfil
                                  <ExternalLink className="w-3 h-3" />
                                </Link>
                              </div>
                            </div>

                            {isExpanded && (
                              <div className="grid grid-cols-1 md:grid-cols-3 gap-3 pt-2 border-t border-white/8 text-xs">
                                <div className="bg-[#15151A] border border-white/6 rounded p-3 space-y-1.5">
                                  <p className="text-[11px] font-semibold text-[#A1A1AA]">
                                    Brawlers no filtro
                                  </p>
                                  {player.topBrawlers.length === 0 ? (
                                    <p className="text-[11px] text-[#71717A]">
                                      Sem batalhas coletadas neste filtro.
                                    </p>
                                  ) : (
                                    <ul className="space-y-1">
                                      {player.topBrawlers.map((b) => (
                                        <li
                                          key={b.brawlerName}
                                          className="flex items-center justify-between font-mono-tabular"
                                        >
                                          <span className="font-sans text-white truncate">
                                            {b.brawlerName}
                                          </span>
                                          <span className="text-[#A1A1AA]">
                                            {b.battles}j · {b.winRate}%
                                          </span>
                                        </li>
                                      ))}
                                    </ul>
                                  )}
                                </div>

                                <div className="bg-[#15151A] border border-white/6 rounded p-3 space-y-1.5">
                                  <p className="text-[11px] font-semibold text-[#A1A1AA]">
                                    Modos no filtro
                                  </p>
                                  {player.topModes.length === 0 ? (
                                    <p className="text-[11px] text-[#71717A]">
                                      Sem modos registrados neste filtro.
                                    </p>
                                  ) : (
                                    <ul className="space-y-1">
                                      {player.topModes.map((md) => (
                                        <li
                                          key={md.mode}
                                          className="flex items-center justify-between font-mono-tabular"
                                        >
                                          <span className="font-sans text-white capitalize truncate">
                                            {md.mode}
                                          </span>
                                          <span className="text-[#A1A1AA]">
                                            {md.battles}j · {md.winRate}%
                                          </span>
                                        </li>
                                      ))}
                                    </ul>
                                  )}
                                </div>

                                <div className="bg-[#15151A] border border-white/6 rounded p-3 space-y-1.5">
                                  <p className="text-[11px] font-semibold text-[#A1A1AA]">
                                    Mapas no filtro
                                  </p>
                                  {player.topMaps.length === 0 ? (
                                    <p className="text-[11px] text-[#71717A]">
                                      Sem mapas registrados neste filtro.
                                    </p>
                                  ) : (
                                    <ul className="space-y-1">
                                      {player.topMaps.map((mp) => (
                                        <li
                                          key={`${mp.mode}-${mp.map}`}
                                          className="flex items-center justify-between font-mono-tabular"
                                        >
                                          <span className="font-sans text-white truncate">
                                            {mp.map}
                                          </span>
                                          <span className="text-[#A1A1AA]">
                                            {mp.battles}j · {mp.winRate}%
                                          </span>
                                        </li>
                                      ))}
                                    </ul>
                                  )}
                                </div>
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>

                {/* 3. PREPARAÇÃO DE TREINO */}
                <div className="border-t border-white/8 pt-5 space-y-4">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div className="space-y-0.5">
                      <h4 className="font-display text-lg font-bold text-white flex items-center gap-2">
                        <Target className="w-4 h-4 text-[#EF3340]" />
                        Preparação de Treino — {selectedTeam.name}
                      </h4>
                      <p className="text-xs text-[#A1A1AA]">
                        Baseado estritamente nas{' '}
                        <strong className="font-mono-tabular text-white">
                          {selectedTeam.analyzedBattles} partida(s) analisada(s)
                        </strong>{' '}
                        do próprio elenco no filtro selecionado.
                      </p>
                    </div>
                    {canScheduleTrainings && (
                      <Link
                        to={`/painel/treinos?team=${encodeURIComponent(selectedTeam.id)}&schedule=1`}
                        className="self-start sm:self-auto inline-flex items-center gap-1.5 px-3.5 min-h-[40px] rounded-md bg-[#DC172B] hover:bg-[#EF3340] text-xs font-semibold text-white shrink-0"
                      >
                        <CalendarClock className="w-3.5 h-3.5" />
                        Agendar treino com esta equipe
                      </Link>
                    )}
                  </div>

                  {!selectedTeam.sufficientData && (
                    <div className="bg-[#0D0D10] border border-white/10 rounded-md p-4 space-y-1.5 text-xs">
                      <p className="font-semibold text-white">
                        {selectedTeam.analyzedBattles === 0
                          ? 'Sem histórico de batalhas coletado para esta equipe neste filtro'
                          : `Amostra reduzida (${selectedTeam.analyzedBattles} de ${selectedTeam.minRecommendedBattles} partidas mínimas recomendadas)`}
                      </p>
                      <p className="text-[#A1A1AA] leading-relaxed">
                        {selectedTeam.analyzedBattles === 0
                          ? 'Aprove as Brawl Tags dos jogadores do elenco e aguarde uma sincronização bem-sucedida da Supercell (ou amplie o período do filtro) para gerar sugestões baseadas em mapas, modos e brawlers reais.'
                          : 'Os indicadores abaixo refletem poucas batalhas. Recomendamos sincronizar mais partidas do elenco antes de usar estas tendências como base principal de draft.'}
                      </p>
                    </div>
                  )}

                  {selectedTeam.analyzedBattles > 0 && (
                    <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
                      {/* Mapas mais usados */}
                      <div className="bg-[#0D0D10] border border-white/8 rounded-md p-4 space-y-2.5">
                        <h5 className="text-xs font-bold text-white uppercase tracking-wider">
                          Mapas mais jogados
                        </h5>
                        <div className="overflow-x-auto">
                          <table className="w-full text-xs">
                            <thead>
                              <tr className="text-[#71717A] border-b border-white/8">
                                <th className="py-1 text-left">Mapa</th>
                                <th className="py-1 text-right">Jogos</th>
                                <th className="py-1 text-right">WR</th>
                              </tr>
                            </thead>
                            <tbody>
                              {selectedTeam.topMaps.slice(0, 6).map((m) => (
                                <tr
                                  key={`${m.mode}-${m.map}`}
                                  className="border-b border-white/5 last:border-none"
                                >
                                  <td className="py-1.5">
                                    <span className="font-medium text-white">{m.map}</span>
                                    <span className="block text-[10px] text-[#71717A] capitalize">
                                      {m.mode}
                                    </span>
                                  </td>
                                  <td className="py-1.5 text-right font-mono-tabular text-[#A1A1AA]">
                                    {m.battles}
                                  </td>
                                  <td className="py-1.5 text-right font-mono-tabular font-semibold text-white">
                                    {m.winRate}%
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      </div>

                      {/* Modos mais usados */}
                      <div className="bg-[#0D0D10] border border-white/8 rounded-md p-4 space-y-2.5">
                        <h5 className="text-xs font-bold text-white uppercase tracking-wider">
                          Modos mais jogados
                        </h5>
                        <div className="overflow-x-auto">
                          <table className="w-full text-xs">
                            <thead>
                              <tr className="text-[#71717A] border-b border-white/8">
                                <th className="py-1 text-left">Modo</th>
                                <th className="py-1 text-right">V / D</th>
                                <th className="py-1 text-right">WR</th>
                              </tr>
                            </thead>
                            <tbody>
                              {selectedTeam.topModes.slice(0, 6).map((md) => (
                                <tr
                                  key={md.mode}
                                  className="border-b border-white/5 last:border-none"
                                >
                                  <td className="py-1.5 font-medium text-white capitalize">
                                    {md.mode}
                                  </td>
                                  <td className="py-1.5 text-right font-mono-tabular text-[#A1A1AA]">
                                    {md.wins}/{md.losses}
                                  </td>
                                  <td className="py-1.5 text-right font-mono-tabular font-semibold text-white">
                                    {md.winRate}%
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      </div>

                      {/* Brawlers mais usados */}
                      <div className="bg-[#0D0D10] border border-white/8 rounded-md p-4 space-y-2.5">
                        <h5 className="text-xs font-bold text-white uppercase tracking-wider">
                          Brawlers mais usados
                        </h5>
                        <div className="overflow-x-auto">
                          <table className="w-full text-xs">
                            <thead>
                              <tr className="text-[#71717A] border-b border-white/8">
                                <th className="py-1 text-left">Brawler</th>
                                <th className="py-1 text-right">Usos</th>
                                <th className="py-1 text-right">WR</th>
                              </tr>
                            </thead>
                            <tbody>
                              {selectedTeam.topBrawlers.slice(0, 6).map((b) => (
                                <tr
                                  key={b.brawlerName}
                                  className="border-b border-white/5 last:border-none"
                                >
                                  <td className="py-1.5 font-medium text-white">{b.brawlerName}</td>
                                  <td className="py-1.5 text-right font-mono-tabular text-[#A1A1AA]">
                                    {b.battles}
                                  </td>
                                  <td className="py-1.5 text-right font-mono-tabular font-semibold text-white">
                                    {b.winRate}%
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              </div>
            )}
          </>
        )}
      </section>

      {/* 4. RESULTADOS: OFICIAIS DO CLUBE VS BATALHAS DO BATTLELOG */}
      <section className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Coluna A: Resultados oficiais do clube */}
        <div className="bg-[#15151A] border border-white/8 rounded-lg p-5 space-y-4">
          <div className="border-b border-white/8 pb-3 space-y-1">
            <p className="text-[11px] font-semibold uppercase tracking-wider text-emerald-400 flex items-center gap-1.5">
              <ShieldCheck className="w-3.5 h-3.5" />
              Origem: Resultados Oficiais do Clube
            </p>
            <h3 className="font-display text-lg font-bold text-white">
              Confrontos Oficiais ({overview.recentOfficialResults.length})
            </h3>
            <p className="text-xs text-[#A1A1AA]">
              Seguem validação manual/administrativa e regras de visibilidade pública (/competitivo).
            </p>
          </div>

          {overview.recentOfficialResults.length === 0 ? (
            <p className="text-xs text-[#71717A]">
              Nenhuma partida oficial registrada ainda no módulo competitivo.
            </p>
          ) : (
            <div className="divide-y divide-white/8">
              {overview.recentOfficialResults.map((m) => {
                const stateDesc = classifyMatchResultState(
                  {
                    status: m.status,
                    locked: m.locked,
                    resultSource: m.resultSource,
                    confirmedAt: m.confirmedAt,
                    confirmedBy: m.confirmedBy,
                    winnerTeamId: m.winnerTeamId,
                    nxfScore: m.nxfScore,
                    opponentScore: m.opponentScore,
                  },
                  m.pendingValidationCount
                );
                return (
                  <div
                    key={m.id}
                    className="py-3 first:pt-0 last:pb-0 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs"
                  >
                    <div className="space-y-0.5 min-w-0">
                      <p className="text-[11px] text-[#71717A] truncate">
                        {m.tournamentName} · {m.format} · {formatDateTimePt(m.scheduledAtIso)}
                      </p>
                      <p className="font-bold text-white font-mono-tabular">
                        {m.teamAName} ({m.nxfScore}) × ({m.opponentScore}) {m.teamBName}
                      </p>
                      <p className="text-[11px] text-[#A1A1AA]">
                        <span
                          className={
                            stateDesc.tone === 'success'
                              ? 'text-emerald-400 font-semibold'
                              : stateDesc.tone === 'warning'
                                ? 'text-amber-300 font-semibold'
                                : stateDesc.tone === 'danger'
                                  ? 'text-[#EF3340] font-semibold'
                                  : 'text-[#A1A1AA]'
                          }
                        >
                          {stateDesc.label}
                        </span>
                        <span> · {m.isPublic ? 'Público no portal' : 'Somente painel'}</span>
                      </p>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      {m.pendingValidationCount > 0 && onOpenValidation ? (
                        <button
                          type="button"
                          onClick={() => onOpenValidation(m.id)}
                          className="px-2.5 min-h-[34px] rounded bg-amber-500/15 hover:bg-amber-500/25 border border-amber-400/40 text-amber-300 font-semibold"
                        >
                          Validar ({m.pendingValidationCount})
                        </button>
                      ) : null}
                      {onOpenMatch ? (
                        <button
                          type="button"
                          onClick={() => onOpenMatch(m.id)}
                          className="px-2.5 min-h-[34px] rounded bg-[#0D0D10] hover:bg-[#202027] border border-white/10 text-white font-semibold"
                        >
                          Abrir
                        </button>
                      ) : (
                        <Link
                          to={`/painel/competitivo?tab=matches&match=${encodeURIComponent(m.id)}`}
                          className="px-2.5 min-h-[34px] inline-flex items-center rounded bg-[#0D0D10] hover:bg-[#202027] border border-white/10 text-white font-semibold"
                        >
                          Abrir
                        </Link>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Coluna B: Batalhas coletadas pelo Battlelog (Supercell) */}
        <div className="bg-[#15151A] border border-white/8 rounded-lg p-5 space-y-4">
          <div className="border-b border-white/8 pb-3 space-y-1">
            <p className="text-[11px] font-semibold uppercase tracking-wider text-[#A1A1AA] flex items-center gap-1.5">
              <Trophy className="w-3.5 h-3.5 text-[#EF3340]" />
              Origem: Battlelog Oficial Supercell (Telemetria)
            </p>
            <h3 className="font-display text-lg font-bold text-white">
              Batalhas Coletadas ({overview.recentBattlelogBattles.length})
            </h3>
            <p className="text-xs text-[#A1A1AA]">
              Coleta deduplicada para análise de treino e Match Tracker. Não substitui a validação oficial de campeonatos.
            </p>
          </div>

          {overview.recentBattlelogBattles.length === 0 ? (
            <p className="text-xs text-[#71717A]">
              Nenhuma batalha de Battlelog encontrada no filtro selecionado.
            </p>
          ) : (
            <div className="divide-y divide-white/8">
              {overview.recentBattlelogBattles.map((b) => {
                const outcomeMeta = formatOutcomeLabel(b.outcome);
                return (
                  <div
                    key={b.battleId}
                    className="py-3 first:pt-0 last:pb-0 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs"
                  >
                    <div className="space-y-0.5 min-w-0">
                      <p className="font-semibold text-white">
                        {b.map}{' '}
                        <span className="font-normal text-[#A1A1AA] capitalize">· {b.mode}</span>
                      </p>
                      <p className="text-[11px] text-[#A1A1AA] truncate">
                        {b.matchedMembers.length > 0
                          ? b.matchedMembers
                              .map((mm) => `${mm.nickname} (${mm.brawlerName})`)
                              .join(', ')
                          : 'Participantes sincronizados'}
                      </p>
                      <p className="text-[10px] font-mono-tabular text-[#71717A]">
                        Battlelog · {b.battleType} ·{' '}
                        {b.battleTimeMs ? formatDateTimePt(new Date(b.battleTimeMs).toISOString()) : b.battleTime}
                      </p>
                    </div>
                    <span
                      className={`font-mono-tabular font-semibold shrink-0 ${outcomeMeta.colorClass}`}
                    >
                      {outcomeMeta.label}
                    </span>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
