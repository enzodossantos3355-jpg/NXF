import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight } from 'lucide-react';
import { collection, onSnapshot, query, where } from 'firebase/firestore';
import { db } from '../../lib/firebase';
import {
  EmptyState,
  ErrorState,
  LoadingSkeleton,
} from '../../components/common/StateViews';
import { SafeImage } from '../../components/common/BrandMark';
import type { Team } from '../../types/nxf';

export function TeamsPage() {
  const [reloadKey, setReloadKey] = useState(0);
  const [state, setState] = useState<
    | { status: 'loading' }
    | { status: 'ready'; teams: Team[] }
    | { status: 'error'; message: string }
  >({ status: 'loading' });

  useEffect(() => {
    setState({ status: 'loading' });
    const unsub = onSnapshot(
      query(collection(db, 'teams'), where('isPublic', '==', true)),
      (snap) => {
        const activeTeams = snap.docs
          .map((d) => ({ id: d.id, ...(d.data() as Omit<Team, 'id'>) }))
          .filter((t) => t.active !== false)
          .sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
        setState({ status: 'ready', teams: activeTeams });
      },
      () => {
        setState({
          status: 'error',
          message: 'Não foi possível carregar as equipes públicas no momento.',
        });
      }
    );
    return () => unsub();
  }, [reloadKey]);

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-10 sm:py-12 space-y-8">
      <header className="border-b border-white/10 pb-6 space-y-2">
        <p className="text-xs font-semibold text-[#EF3340] tracking-wide">
          Divisões Competitivas
        </p>
        <h1 className="font-display text-4xl sm:text-5xl font-bold text-white leading-tight">
          Equipes NXF eSports
        </h1>
        <p className="text-sm sm:text-base text-[#B4B4C0] max-w-2xl leading-relaxed">
          Elencos ativos, agenda oficial, resultados validados e estatísticas de cada divisão pública.
        </p>
      </header>

      {state.status === 'loading' ? (
        <LoadingSkeleton rows={3} />
      ) : state.status === 'error' ? (
        <ErrorState
          title="Falha ao consultar equipes"
          description={state.message}
          onRetry={() => setReloadKey((k) => k + 1)}
        />
      ) : state.teams.length === 0 ? (
        <EmptyState
          title="Nenhuma equipe pública ativa"
          description="As equipes serão exibidas automaticamente assim que forem criadas e publicadas no módulo Organização."
        />
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
          {state.teams.map((team) => (
            <Link
              key={team.id}
              to={`/equipes/${encodeURIComponent(team.id)}`}
              className="group bg-[#15151A] border border-white/10 hover:border-[#DC172B]/65 rounded-lg overflow-hidden transition-all flex flex-col"
            >
              <div className="overflow-hidden bg-[#0D0D10]">
                <SafeImage
                  src={team.bannerUrl || team.logoUrl}
                  alt={team.name}
                  className="h-44 w-full object-cover group-hover:scale-[1.02] transition-transform duration-300"
                  fallbackLabel={team.name}
                />
              </div>
              <div className="p-5 flex-1 flex flex-col justify-between gap-4">
                <div className="space-y-2">
                  <p className="text-xs font-semibold text-[#EF3340]">{team.category}</p>
                  <h2 className="font-display text-2xl font-bold text-white group-hover:text-[#F8F8FA]">
                    {team.name}
                  </h2>
                  {team.description && (
                    <p className="text-sm text-[#B4B4C0] line-clamp-3 leading-relaxed">
                      {team.description}
                    </p>
                  )}
                </div>
                <div className="pt-3 border-t border-white/8 flex items-center justify-between text-xs font-semibold text-[#D4D4D8] group-hover:text-white">
                  <span>Ver elenco e agenda</span>
                  <ArrowRight className="w-4 h-4 text-[#EF3340] group-hover:translate-x-0.5 transition-transform" />
                </div>
              </div>
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}
