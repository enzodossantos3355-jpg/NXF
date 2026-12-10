import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight, Award, Calendar, Info, ShieldCheck, Trophy } from 'lucide-react';
import { collection, onSnapshot, orderBy, query, where } from 'firebase/firestore';
import { db } from '../../lib/firebase';
import { formatFirestoreDate } from '../../lib/permissions';
import { EmptyState, ErrorState, LoadingSkeleton } from '../../components/common/StateViews';
import type { Match, Tournament } from '../../types/nxf';

const STAGE_LABELS: Record<string, string> = {
  registration: 'Inscrições',
  groups: 'Fase de Grupos',
  playoffs: 'Playoffs',
  final: 'Grande Final',
  completed: 'Encerrado',
};

export function CompetitivePage() {
  const [tournaments, setTournaments] = useState<Tournament[]>([]);
  const [matches, setMatches] = useState<Match[]>([]);
  const [filterStatus, setFilterStatus] = useState<'all' | 'scheduled' | 'live_manual' | 'completed'>('all');
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState('');
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    setLoading(true);
    setErrorMsg('');

    const u1 = onSnapshot(
      query(collection(db, 'tournaments'), where('isPublic', '==', true)),
      (snap) => {
        setTournaments(
          snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<Tournament, 'id'>) }))
        );
      },
      () => {
        setErrorMsg('Não foi possível consultar todos os dados competitivos no momento.');
      }
    );

    const u2 = onSnapshot(
      query(
        collection(db, 'matches'),
        where('isPublic', '==', true),
        orderBy('scheduledAt', 'desc')
      ),
      (snap) => {
        setMatches(
          snap.docs
            .map((d) => ({ id: d.id, ...(d.data() as Omit<Match, 'id'>) }))
            .filter((m) => m.status !== 'cancelled')
        );
        setLoading(false);
      },
      () => {
        setErrorMsg('Não foi possível carregar o calendário de partidas públicas.');
        setLoading(false);
      }
    );

    return () => {
      u1();
      u2();
    };
  }, [reloadKey]);

  const filteredMatches = matches.filter((m) =>
    filterStatus === 'all' ? true : m.status === filterStatus
  );

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-10 sm:py-12 space-y-10">
      <header className="border-b border-white/10 pb-6 space-y-2.5">
        <p className="text-xs font-semibold text-[#EF3340] tracking-wide">
          Cenário Oficial
        </p>
        <h1 className="font-display text-4xl sm:text-5xl font-bold text-white leading-tight">
          Competitivo Brawl Stars
        </h1>
        <p className="text-sm sm:text-base text-[#B4B4C0] max-w-3xl leading-relaxed">
          Campeonatos com fase de grupos MD3, tabela oficial com critérios de desempate, playoffs em MD5 e histórico validado de confrontos.
        </p>
        <div className="flex items-start gap-2.5 text-xs text-[#B4B4C0] bg-[#15151A] border border-white/10 rounded-lg p-3.5 max-w-3xl mt-2">
          <Info className="w-4 h-4 text-[#EF3340] shrink-0 mt-0.5" />
          <span className="leading-relaxed">
            Monitoramento híbrido NXF: confrontos utilizam validação automática via Battlelog oficial da Supercell quando inequívocos, com confirmação administrativa obrigatória para casos ambíguos e fechamento de fases.
          </span>
        </div>
      </header>

      {/* Campeonatos, Grupos e Playoffs */}
      <section className="space-y-5">
        <div className="flex items-center gap-2">
          <Trophy className="w-4 h-4 text-[#EF3340]" />
          <h2 className="font-display text-2xl font-bold text-white">Campeonatos e Classificações</h2>
        </div>

        {tournaments.length === 0 ? (
          <EmptyState
            title="Nenhum campeonato público registrado"
            description="Quando a organização abrir campeonatos ou fases de grupos públicas, as tabelas e chaveamentos aparecerão aqui."
          />
        ) : (
          <div className="space-y-6">
            {tournaments.map((t) => {
              const playoffMatches = matches.filter(
                (m) => m.tournamentId === t.id && (m.stage === 'playoffs' || m.stage === 'final')
              );
              const hasStructuredGroups = Array.isArray(t.groups) && t.groups.length > 0;

              return (
                <div
                  key={t.id}
                  className="bg-[#15151A] border border-white/10 rounded-lg p-5 sm:p-6 space-y-5"
                >
                  <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3 border-b border-white/10 pb-4">
                    <div className="space-y-1">
                      <p className="text-xs text-[#EF3340] font-semibold">
                        {t.format} · {STAGE_LABELS[t.currentStage || ''] || (t.status === 'ongoing' ? 'Em andamento' : t.status === 'completed' ? 'Encerrado' : 'Em breve')}
                        {t.rules
                          ? ` · Grupos ${t.rules.groupMatchFormat} · Playoffs ${t.rules.playoffMatchFormat}`
                          : ''}
                      </p>
                      <h3 className="font-display text-2xl sm:text-3xl font-bold text-white">{t.name}</h3>
                      {t.description && (
                        <p className="text-sm text-[#B4B4C0] max-w-2xl leading-relaxed">{t.description}</p>
                      )}
                      {t.organizer && (
                        <p className="text-xs text-[#9292A0]">Organização: {t.organizer}</p>
                      )}
                    </div>

                    {t.championTeamName && (
                      <div className="bg-[#0D0D10] border border-[#DC172B]/55 rounded-md px-4 py-2.5 flex items-center gap-2.5 shrink-0">
                        <Award className="w-5 h-5 text-[#EF3340]" />
                        <div>
                          <p className="text-[11px] font-medium text-[#B4B4C0]">
                            Campeão Oficial
                          </p>
                          <p className="text-sm font-bold text-white">{t.championTeamName}</p>
                        </div>
                      </div>
                    )}
                  </div>

                  {/* Tabelas de Grupos Estruturadas */}
                  {hasStructuredGroups ? (
                    <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
                      {t.groups!.map((grp) => (
                        <div
                          key={grp.name}
                          className="bg-[#0D0D10] border border-white/10 rounded-md p-4 space-y-3"
                        >
                          <div className="flex items-center justify-between border-b border-white/10 pb-2.5">
                            <h4 className="text-sm font-bold text-white">Grupo {grp.name}</h4>
                            <span className="text-xs text-[#9292A0]">
                              Top {t.rules?.qualifiersPerGroup ?? 2} avançam
                            </span>
                          </div>
                          <div className="overflow-x-auto">
                            <table className="w-full min-w-[340px] text-xs">
                              <thead>
                                <tr className="text-[#9292A0] border-b border-white/10">
                                  <th className="py-2 text-left font-semibold">#</th>
                                  <th className="py-2 text-left font-semibold">Equipe</th>
                                  <th className="py-2 text-right font-semibold">J</th>
                                  <th className="py-2 text-right font-semibold">V</th>
                                  <th className="py-2 text-right font-semibold">D</th>
                                  <th className="py-2 text-right font-semibold">SG</th>
                                  <th className="py-2 text-right font-semibold">Pts</th>
                                </tr>
                              </thead>
                              <tbody>
                                {grp.standings.map((row) => (
                                  <tr
                                    key={row.teamId || row.team}
                                    className="border-b border-white/6 last:border-none"
                                  >
                                    <td className="py-2.5 font-mono-tabular text-[#B4B4C0]">
                                      <span
                                        className={
                                          row.qualified
                                            ? 'text-emerald-400 font-bold'
                                            : row.tieStatus === 'unresolved'
                                              ? 'text-amber-400 font-bold'
                                              : ''
                                        }
                                      >
                                        {row.position}º
                                      </span>
                                    </td>
                                    <td className="py-2.5 font-medium text-white">
                                      {row.team}
                                      {row.tieStatus === 'unresolved' && (
                                        <span className="block text-[11px] text-amber-400">
                                          Empate em análise administrativa
                                        </span>
                                      )}
                                    </td>
                                    <td className="py-2.5 text-right font-mono-tabular text-[#B4B4C0]">
                                      {row.played ?? row.wins + row.losses}
                                    </td>
                                    <td className="py-2.5 text-right font-mono-tabular text-white">
                                      {row.wins}
                                    </td>
                                    <td className="py-2.5 text-right font-mono-tabular text-[#B4B4C0]">
                                      {row.losses}
                                    </td>
                                    <td className="py-2.5 text-right font-mono-tabular text-[#B4B4C0]">
                                      {typeof row.gameDiff === 'number'
                                        ? row.gameDiff > 0
                                          ? `+${row.gameDiff}`
                                          : row.gameDiff
                                        : '—'}
                                    </td>
                                    <td className="py-2.5 text-right font-mono-tabular font-bold text-white">
                                      {row.points}
                                    </td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </div>
                        </div>
                      ))}
                    </div>
                  ) : (
                    t.standings &&
                    t.standings.length > 0 && (
                      <div className="pt-2 overflow-x-auto">
                        <table className="w-full min-w-[280px] text-xs">
                          <thead>
                            <tr className="text-[#71717A] border-b border-white/8">
                              <th className="py-1.5 text-left font-medium">#</th>
                              <th className="py-1.5 text-left font-medium">Equipe</th>
                              <th className="py-1.5 text-right font-medium">V</th>
                              <th className="py-1.5 text-right font-medium">D</th>
                              <th className="py-1.5 text-right font-medium">Pts</th>
                            </tr>
                          </thead>
                          <tbody>
                            {t.standings.map((row) => (
                              <tr key={row.team} className="border-b border-white/5 last:border-none">
                                <td className="py-1.5 font-mono-tabular">{row.position}</td>
                                <td className="py-1.5 font-medium text-white">{row.team}</td>
                                <td className="py-1.5 text-right font-mono-tabular">{row.wins}</td>
                                <td className="py-1.5 text-right font-mono-tabular">{row.losses}</td>
                                <td className="py-1.5 text-right font-mono-tabular font-semibold">
                                  {row.points}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )
                  )}

                  {/* Chaveamento de Playoffs / Grande Final */}
                  {playoffMatches.length > 0 && (
                    <div className="pt-3 border-t border-white/8 space-y-3">
                      <h4 className="text-xs font-semibold uppercase tracking-wider text-[#A1A1AA]">
                        Playoffs e Grande Final
                      </h4>
                      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
                        {playoffMatches.map((pm) => (
                          <Link
                            key={pm.id}
                            to={`/competitivo/partidas/${encodeURIComponent(pm.id)}`}
                            className="bg-[#0D0D10] border border-white/10 hover:border-[#DC172B]/60 rounded-md p-3.5 space-y-2 transition-colors block"
                          >
                            <div className="flex items-center justify-between text-[11px] text-[#A1A1AA]">
                              <span className="font-semibold text-[#EF3340]">
                                {pm.stage === 'final' ? 'GRANDE FINAL' : pm.bracketSlot || 'PLAYOFFS'} · {pm.format}
                              </span>
                              <span className="font-mono-tabular">{formatFirestoreDate(pm.scheduledAt)}</span>
                            </div>
                            <div className="space-y-1 text-sm">
                              <div className="flex items-center justify-between">
                                <span className="font-semibold text-white">
                                  {pm.teamAName || pm.teamName}
                                </span>
                                <span className="font-mono-tabular font-bold text-white">
                                  {pm.status === 'scheduled' ? '—' : pm.nxfScore ?? 0}
                                </span>
                              </div>
                              <div className="flex items-center justify-between">
                                <span className="font-semibold text-white">
                                  {pm.teamBName || pm.opponentName}
                                </span>
                                <span className="font-mono-tabular font-bold text-white">
                                  {pm.status === 'scheduled' ? '—' : pm.opponentScore ?? 0}
                                </span>
                              </div>
                            </div>
                          </Link>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Partidas */}
      <section className="space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Calendar className="w-4 h-4 text-[#EF3340]" />
            <h2 className="font-display text-2xl font-bold text-white">Calendário e Confrontos</h2>
          </div>

          <div className="inline-flex flex-wrap items-center gap-1 p-1 bg-[#15151A] border border-white/10 rounded-md self-start">
            {(
              [
                { id: 'all', label: 'Todas' },
                { id: 'scheduled', label: 'Agendadas' },
                { id: 'live_manual', label: 'Em andamento' },
                { id: 'completed', label: 'Encerradas' },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setFilterStatus(tab.id)}
                className={`px-3 min-h-[36px] text-xs font-semibold rounded transition-colors ${
                  filterStatus === tab.id
                    ? 'bg-[#DC172B] text-white'
                    : 'text-[#B4B4C0] hover:text-white'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>
        </div>

        {errorMsg && (
          <ErrorState
            title="Falha ao consultar confrontos"
            description={errorMsg}
            onRetry={() => setReloadKey((k) => k + 1)}
          />
        )}

        {loading ? (
          <LoadingSkeleton rows={3} />
        ) : filteredMatches.length === 0 ? (
          <EmptyState
            title="Nenhuma partida encontrada para o filtro"
            description="Partidas agendadas e placares encerrados registrados no painel competitivo serão listados aqui."
          />
        ) : (
          <div className="space-y-3">
            {filteredMatches.map((m) => (
              <div
                key={m.id}
                className="bg-[#15151A] border border-white/8 hover:border-white/18 rounded-lg p-5 space-y-3 transition-colors"
              >
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                  <div>
                    <p className="text-xs text-[#A1A1AA]">
                      {m.tournamentName || 'Série competitiva'}
                      {m.stage === 'groups' && m.groupName ? ` · Grupo ${m.groupName} (R${m.round ?? 1})` : ''}
                      {m.stage === 'playoffs' ? ` · Playoffs (${m.bracketSlot || 'Chave'})` : ''}
                      {m.stage === 'final' ? ' · Grande Final' : ''}
                      {' · '}{m.format} · {formatFirestoreDate(m.scheduledAt)}
                    </p>
                    <h3 className="text-lg font-bold text-white mt-0.5">
                      <Link
                        to={`/competitivo/partidas/${encodeURIComponent(m.id)}`}
                        className="hover:text-[#EF3340] transition-colors"
                      >
                        {m.teamAName || m.teamName} vs {m.teamBName || m.opponentName}
                      </Link>
                    </h3>
                  </div>
                  <div className="sm:text-right space-y-1">
                    <div className="font-mono-tabular text-xl font-bold text-white">
                      {m.status === 'completed' || m.status === 'live_manual'
                        ? `${m.nxfScore ?? 0} : ${m.opponentScore ?? 0}`
                        : 'Agendada'}
                    </div>
                    {m.status === 'completed' && (
                      <p className="text-[11px] text-emerald-400 inline-flex items-center gap-1">
                        <ShieldCheck className="w-3 h-3" />
                        {m.resultSource === 'auto_tracker'
                          ? 'Resultado oficial · Battlelog'
                          : m.resultSource === 'hybrid'
                            ? 'Resultado oficial · Híbrido'
                            : 'Resultado oficial NXF'}
                      </p>
                    )}
                  </div>
                </div>
                {Array.isArray(m.games) && m.games.length > 0 ? (
                  <div className="flex flex-wrap gap-x-5 gap-y-1.5 pt-2 border-t border-white/6 text-xs text-[#A1A1AA]">
                    {m.games.map((g) => (
                      <span key={g.gameNumber} className="font-mono-tabular">
                        Jogo {g.gameNumber}: {g.mode || '3v3'}
                        {g.map ? ` (${g.map})` : ''} —{' '}
                        <strong className="text-white">
                          {g.winnerSide === 'teamA'
                            ? m.teamAName || m.teamName
                            : m.teamBName || m.opponentName}
                        </strong>
                      </span>
                    ))}
                  </div>
                ) : (
                  m.maps &&
                  m.maps.length > 0 && (
                    <div className="flex flex-wrap gap-4 pt-2 border-t border-white/6 text-xs text-[#A1A1AA]">
                      {m.maps.map((mp, i) => (
                        <span key={i}>
                          Set {i + 1}: {mp.mode} ({mp.map})
                        </span>
                      ))}
                    </div>
                  )
                )}
                <div className="pt-2 border-t border-white/6 flex items-center justify-end">
                  <Link
                    to={`/competitivo/partidas/${encodeURIComponent(m.id)}`}
                    className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#E4E4E7] hover:text-white"
                  >
                    <span>Ver detalhes da partida</span>
                    <ArrowRight className="w-3.5 h-3.5" />
                  </Link>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
