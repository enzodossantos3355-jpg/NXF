import React, { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import {
  ArrowLeft,
  ArrowRight,
  Calendar,
  Clock,
  ExternalLink,
  ShieldCheck,
  Trophy,
  Tv,
  Users,
} from 'lucide-react';
import { doc, onSnapshot } from 'firebase/firestore';
import { db } from '../../lib/firebase';
import { useAuth } from '../../context/AuthContext';
import {
  buildPublicMatchViewModel,
  isPubliclyVisibleMatch,
} from '../../lib/publicPortalHelpers';
import {
  EmptyState,
  ErrorState,
  LoadingSkeleton,
} from '../../components/common/StateViews';
import type { Match } from '../../types/nxf';

const VALID_ID_REGEX = /^[a-zA-Z0-9_-]{1,128}$/;

export function MatchDetailPage() {
  const { matchId } = useParams<{ matchId: string }>();
  const { capabilities } = useAuth();
  const [reloadKey, setReloadKey] = useState(0);
  const [state, setState] = useState<
    | { status: 'loading' }
    | { status: 'ready'; match: Match | null }
    | { status: 'error'; message: string }
  >({ status: 'loading' });

  const isValidMatchId = Boolean(matchId && VALID_ID_REGEX.test(matchId));

  useEffect(() => {
    if (!matchId || !VALID_ID_REGEX.test(matchId)) {
      setState({ status: 'ready', match: null });
      return;
    }

    setState({ status: 'loading' });
    const unsub = onSnapshot(
      doc(db, 'matches', matchId),
      (snap) => {
        if (!snap.exists()) {
          setState({ status: 'ready', match: null });
          return;
        }
        const data = {
          id: snap.id,
          ...(snap.data() as Omit<Match, 'id'>),
        };
        setState({ status: 'ready', match: data });
      },
      (err) => {
        // permission-denied em documento privado não deve expor existência interna
        if (err.code === 'permission-denied') {
          setState({ status: 'ready', match: null });
          return;
        }
        setState({
          status: 'error',
          message:
            'Não foi possível carregar os dados desta partida no momento. Tente novamente em instantes.',
        });
      }
    );

    return () => unsub();
  }, [matchId, reloadKey]);

  if (state.status === 'loading') {
    return (
      <div className="max-w-5xl mx-auto px-4 sm:px-6 py-10 space-y-6">
        <LoadingSkeleton rows={4} />
      </div>
    );
  }

  if (state.status === 'error') {
    return (
      <div className="max-w-4xl mx-auto px-4 sm:px-6 py-10 space-y-5">
        <Link
          to="/competitivo"
          className="inline-flex items-center gap-1.5 text-xs text-[#A1A1AA] hover:text-white"
        >
          <ArrowLeft className="w-3.5 h-3.5" />
          Voltar para o Competitivo
        </Link>
        <ErrorState
          title="Falha ao consultar a partida"
          description={state.message}
          onRetry={() => setReloadKey((k) => k + 1)}
        />
      </div>
    );
  }

  const rawMatch = state.match;
  // Proteção rigorosa de publicação: rascunhos, partidas privadas (isPublic !== true) e canceladas nunca são exibidos no portal público
  if (!isValidMatchId || !rawMatch || !isPubliclyVisibleMatch(rawMatch)) {
    return (
      <div className="max-w-4xl mx-auto px-4 sm:px-6 py-10 space-y-5">
        <Link
          to="/competitivo"
          className="inline-flex items-center gap-1.5 text-xs text-[#A1A1AA] hover:text-white"
        >
          <ArrowLeft className="w-3.5 h-3.5" />
          Voltar para o Competitivo
        </Link>
        <EmptyState
          title="Partida indisponível no portal público"
          description="Este confronto não existe, foi cancelado ou permanece restrito à operação interna da equipe."
          action={
            <div className="flex flex-wrap items-center justify-center gap-2.5">
              <Link
                to="/competitivo"
                className="inline-flex items-center gap-1.5 px-4 min-h-[40px] rounded-md bg-[#DC172B] hover:bg-[#EF3340] text-xs font-semibold text-white transition-colors"
              >
                Ver confrontos públicos
                <ArrowRight className="w-3.5 h-3.5" />
              </Link>
              {capabilities.canManageCompetitive && rawMatch && (
                <Link
                  to={`/painel/competitivo?tab=matches&match=${encodeURIComponent(rawMatch.id)}`}
                  className="inline-flex items-center gap-1.5 px-4 min-h-[40px] rounded-md bg-[#202027] hover:bg-[#2B2B35] border border-white/10 text-xs font-medium text-[#E4E4E7]"
                >
                  Abrir no painel competitivo
                </Link>
              )}
            </div>
          }
        />
      </div>
    );
  }

  const vm = buildPublicMatchViewModel(rawMatch);
  const games = Array.isArray(rawMatch.games) ? rawMatch.games : [];
  const maps = Array.isArray(rawMatch.maps) ? rawMatch.maps : [];

  return (
    <div className="max-w-5xl mx-auto px-4 sm:px-6 py-8 sm:py-10 space-y-8">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Link
          to="/competitivo"
          className="inline-flex items-center gap-1.5 text-xs text-[#A1A1AA] hover:text-white"
        >
          <ArrowLeft className="w-3.5 h-3.5" />
          Calendário competitivo
        </Link>
        {vm.teamAId && (
          <Link
            to={`/equipes/${encodeURIComponent(vm.teamAId)}`}
            className="inline-flex items-center gap-1.5 text-xs text-[#A1A1AA] hover:text-white"
          >
            <Users className="w-3.5 h-3.5" />
            Ver equipe e histórico
          </Link>
        )}
      </div>

      {/* Cabeçalho e Placar Oficial */}
      <section className="bg-[#15151A] border border-white/12 rounded-lg p-6 sm:p-8 space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/10 pb-4">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-[#B4B4C0]">
            <span className="font-semibold text-[#EF3340]">{vm.tournamentName}</span>
            {vm.stageLabel && (
              <>
                <span aria-hidden="true">·</span>
                <span>{vm.stageLabel}</span>
              </>
            )}
            <span aria-hidden="true">·</span>
            <span className="font-mono-tabular text-[#E4E4E7]">{vm.format}</span>
          </div>

          <span
            className={`text-xs font-semibold ${
              vm.isFinalValidated
                ? 'text-emerald-400'
                : vm.status === 'live_manual'
                  ? 'text-amber-400'
                  : 'text-[#E4E4E7]'
            }`}
          >
            {vm.statusLabel}
          </span>
        </div>

        {/* Placar / Confronto */}
        <div className="grid grid-cols-1 md:grid-cols-[1fr_auto_1fr] items-center gap-6 py-3">
          <div className="space-y-1 text-center md:text-right min-w-0">
            <p className="text-xs font-medium text-[#9292A0]">Equipe NXF</p>
            {vm.teamAId ? (
              <Link
                to={`/equipes/${encodeURIComponent(vm.teamAId)}`}
                className="font-display text-3xl sm:text-4xl font-bold text-white hover:text-[#EF3340] transition-colors block truncate"
              >
                {vm.teamAName}
              </Link>
            ) : (
              <h1 className="font-display text-3xl sm:text-4xl font-bold text-white truncate">
                {vm.teamAName}
              </h1>
            )}
          </div>

          <div className="flex flex-col items-center justify-center px-6 py-4 bg-[#0D0D10] border border-white/12 rounded-md min-w-[152px]">
            {vm.showScore ? (
              <>
                <div className="font-mono-tabular text-3xl sm:text-4xl font-bold text-white tracking-tight">
                  {vm.scoreA} <span className="text-[#9292A0] mx-1">:</span> {vm.scoreB}
                </div>
                <p className="text-xs text-[#B4B4C0] mt-1">
                  {vm.isFinalValidated ? 'Placar final validado' : 'Placar parcial'}
                </p>
              </>
            ) : (
              <>
                <div className="font-display text-2xl font-bold text-[#B4B4C0]">VS</div>
                <p className="text-xs text-[#9292A0] mt-0.5">Confronto agendado</p>
              </>
            )}
          </div>

          <div className="space-y-1 text-center md:text-left min-w-0">
            <p className="text-xs font-medium text-[#9292A0]">Adversário</p>
            <p className="font-display text-3xl sm:text-4xl font-bold text-white truncate">
              {vm.teamBName}
            </p>
          </div>
        </div>

        {/* Metadados da partida */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 pt-5 border-t border-white/10 text-xs">
          <div className="space-y-1">
            <p className="text-[#9292A0] flex items-center gap-1.5">
              <Calendar className="w-3.5 h-3.5 text-[#EF3340]" />
              Data
            </p>
            <p className="font-mono-tabular text-sm font-semibold text-white">
              {vm.dateLabel}
            </p>
          </div>
          <div className="space-y-1">
            <p className="text-[#9292A0] flex items-center gap-1.5">
              <Clock className="w-3.5 h-3.5 text-[#EF3340]" />
              Horário
            </p>
            <p className="font-mono-tabular text-sm font-semibold text-white">
              {vm.timeLabel}
            </p>
          </div>
          <div className="space-y-1">
            <p className="text-[#9292A0] flex items-center gap-1.5">
              <Trophy className="w-3.5 h-3.5 text-[#EF3340]" />
              Série e Formato
            </p>
            <p className="font-mono-tabular text-sm font-semibold text-white">
              {vm.format} · {vm.statusLabel}
            </p>
          </div>
        </div>

        {/* Origem da validação oficial */}
        {vm.isFinalValidated && (
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pt-4 border-t border-white/10 text-xs text-[#B4B4C0]">
            <span className="inline-flex items-center gap-1.5 text-emerald-400 font-medium">
              <ShieldCheck className="w-4 h-4 shrink-0" />
              {vm.resultOriginLabel}
            </span>
            {vm.confirmedAtLabel && (
              <span className="font-mono-tabular text-[#9292A0]">
                Confirmado em {vm.confirmedAtLabel}
              </span>
            )}
          </div>
        )}

        {vm.status === 'live_manual' && (
          <p className="pt-4 border-t border-white/8 text-xs text-[#A1A1AA]">
            Série em andamento. O placar final oficial será publicado após o encerramento e validação pela organização.
          </p>
        )}

        {/* Transmissão: exibida somente quando houver um link público válido cadastrado */}
        {vm.streamUrl && (
          <div className="pt-4 border-t border-white/8 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-center gap-2 text-xs text-[#E4E4E7]">
              <Tv className="w-4 h-4 text-[#EF3340] shrink-0" />
              <span>Transmissão oficial disponível para este confronto.</span>
            </div>
            <a
              href={vm.streamUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center justify-center gap-2 px-4 min-h-[42px] bg-[#DC172B] hover:bg-[#EF3340] text-white text-xs font-semibold rounded-md transition-colors whitespace-nowrap"
            >
              <span>Assistir transmissão</span>
              <ExternalLink className="w-3.5 h-3.5" />
            </a>
          </div>
        )}
      </section>

      {/* Detalhamento de Jogos / Mapas validados */}
      {games.length > 0 ? (
        <section className="bg-[#15151A] border border-white/10 rounded-lg p-5 sm:p-6 space-y-4">
          <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-white/10 pb-3">
            <h2 className="font-display text-2xl font-bold text-white">
              Jogos da Série ({games.length})
            </h2>
            <span className="text-xs text-[#9292A0]">
              Registro oficial da partida
            </span>
          </div>

          <div className="divide-y divide-white/8">
            {games.map((g) => {
              const winnerName =
                g.winnerSide === 'teamA' ? vm.teamAName : vm.teamBName;
              const originText =
                g.source === 'auto_tracker'
                  ? 'Battlelog'
                  : g.source === 'admin_confirmed'
                    ? 'Confirmado pela organização'
                    : 'Registro oficial';
              return (
                <div
                  key={g.gameNumber}
                  className="py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs"
                >
                  <div className="space-y-0.5">
                    <p className="text-sm font-semibold text-white">
                      Jogo {g.gameNumber}
                      {g.mode ? ` · ${g.mode}` : ''}
                      {g.map ? ` — ${g.map}` : ''}
                    </p>
                    <p className="text-xs text-[#9292A0]">{originText}</p>
                  </div>
                  <div className="sm:text-right text-sm">
                    <span className="text-[#B4B4C0]">Vencedor: </span>
                    <span className="font-semibold text-white">{winnerName}</span>
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      ) : maps.length > 0 ? (
        <section className="bg-[#15151A] border border-white/8 rounded-lg p-5 sm:p-6 space-y-4">
          <div className="border-b border-white/8 pb-3">
            <h2 className="font-display text-xl font-bold text-white">
              Sets e Mapas ({maps.length})
            </h2>
          </div>
          <div className="divide-y divide-white/6">
            {maps.map((mp, idx) => (
              <div
                key={`${mp.mode}-${mp.map}-${idx}`}
                className="py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs"
              >
                <p className="font-semibold text-white">
                  Set {idx + 1} · {mp.mode} — {mp.map}
                </p>
                {mp.winner && (
                  <p className="text-[#A1A1AA]">
                    Vencedor:{' '}
                    <strong className="text-white">
                      {mp.winner === 'nxf' ? vm.teamAName : vm.teamBName}
                    </strong>
                  </p>
                )}
              </div>
            ))}
          </div>
        </section>
      ) : null}

      {/* Links de continuidade */}
      <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-white/8 text-xs">
        {vm.teamAId ? (
          <Link
            to={`/equipes/${encodeURIComponent(vm.teamAId)}`}
            className="inline-flex items-center gap-1.5 text-[#E4E4E7] hover:text-white font-medium"
          >
            <span>Explorar elenco e histórico de {vm.teamAName}</span>
            <ArrowRight className="w-3.5 h-3.5" />
          </Link>
        ) : (
          <span />
        )}
        <Link
          to="/competitivo"
          className="inline-flex items-center gap-1.5 text-[#A1A1AA] hover:text-white"
        >
          <span>Todos os confrontos e campeonatos</span>
          <ArrowRight className="w-3.5 h-3.5" />
        </Link>
      </div>
    </div>
  );
}
