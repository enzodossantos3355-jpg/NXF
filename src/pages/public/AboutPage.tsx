import React, { useEffect, useState } from 'react';
import { ExternalLink, Trophy } from 'lucide-react';
import { collection, onSnapshot, query, where } from 'firebase/firestore';
import { db } from '../../lib/firebase';
import { isValidPublicHttpUrl } from '../../lib/publicPortalHelpers';
import { useSiteContent } from '../../context/SiteContext';
import { BrandMark, SafeImage } from '../../components/common/BrandMark';
import { EmptyState, ErrorState, LoadingSkeleton } from '../../components/common/StateViews';
import type { Achievement, Sponsor } from '../../types/nxf';

export function AboutPage() {
  const { siteContent } = useSiteContent();
  const [achievements, setAchievements] = useState<Achievement[]>([]);
  const [sponsors, setSponsors] = useState<Sponsor[]>([]);
  const [loadingAchievements, setLoadingAchievements] = useState(true);
  const [loadingSponsors, setLoadingSponsors] = useState(true);
  const [errorAchievements, setErrorAchievements] = useState('');
  const [errorSponsors, setErrorSponsors] = useState('');
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    setLoadingAchievements(true);
    setLoadingSponsors(true);
    setErrorAchievements('');
    setErrorSponsors('');

    const u1 = onSnapshot(
      query(collection(db, 'achievements'), where('isPublic', '==', true)),
      (snap) => {
        setAchievements(
          snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<Achievement, 'id'>) }))
        );
        setLoadingAchievements(false);
      },
      (err) => {
        setErrorAchievements(err.message || 'Não foi possível carregar as conquistas.');
        setLoadingAchievements(false);
      }
    );
    const u2 = onSnapshot(
      query(collection(db, 'sponsors'), where('active', '==', true)),
      (snap) => {
        setSponsors(
          snap.docs
            .map((d) => ({ id: d.id, ...(d.data() as Omit<Sponsor, 'id'>) }))
            .sort((a, b) => (a.order ?? 99) - (b.order ?? 99))
        );
        setLoadingSponsors(false);
      },
      (err) => {
        setErrorSponsors(err.message || 'Não foi possível carregar os patrocinadores.');
        setLoadingSponsors(false);
      }
    );
    return () => {
      u1();
      u2();
    };
  }, [reloadKey]);

  return (
    <div className="max-w-5xl mx-auto px-4 sm:px-6 py-10 space-y-12">
      <section className="bg-[#15151A] border border-white/10 rounded-lg p-6 sm:p-8 space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-center gap-4">
          <BrandMark logoUrl={siteContent.brandLogoUrl} size="lg" />
          <div className="space-y-1">
            <p className="text-xs font-semibold text-[#EF3340] uppercase tracking-wider">
              Identidade Organizacional
            </p>
            <h1 className="font-display text-3xl sm:text-5xl font-bold text-white leading-tight">
              {siteContent.aboutTitle || 'Sobre a NXF eSports'}
            </h1>
          </div>
        </div>
        <p className="text-sm sm:text-base text-[#D4D4D8] leading-relaxed whitespace-pre-line">
          {siteContent.aboutBody}
        </p>
      </section>

      <section className="space-y-4">
        <div className="flex items-center gap-2 border-b border-white/10 pb-3">
          <Trophy className="w-4 h-4 text-[#EF3340]" />
          <h2 className="font-display text-2xl font-bold text-white">Conquistas Verificadas</h2>
        </div>
        {loadingAchievements ? (
          <LoadingSkeleton rows={2} />
        ) : errorAchievements ? (
          <ErrorState
            title="Falha ao carregar conquistas"
            description={errorAchievements}
            onRetry={() => setReloadKey((k) => k + 1)}
          />
        ) : achievements.length === 0 ? (
          <EmptyState
            title="Nenhuma conquista verificada publicada"
            description="Os títulos e pódios verificados pela diretoria aparecerão aqui."
          />
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            {achievements.map((a) => (
              <div
                key={a.id}
                className="bg-[#15151A] border border-white/10 rounded-lg p-5 space-y-1.5"
              >
                <p className="text-xs font-mono-tabular font-semibold text-[#EF3340]">
                  {a.placement}
                </p>
                <h3 className="text-base font-bold text-white">{a.title}</h3>
                {a.tournamentName && (
                  <p className="text-xs text-[#B4B4C0]">{a.tournamentName}</p>
                )}
              </div>
            ))}
          </div>
        )}
      </section>

      <section className="space-y-4">
        <h2 className="font-display text-2xl font-bold text-white border-b border-white/10 pb-3">
          Patrocinadores e Canais Oficiais
        </h2>
        {loadingSponsors ? (
          <LoadingSkeleton rows={2} />
        ) : errorSponsors ? (
          <ErrorState
            title="Falha ao carregar patrocinadores"
            description={errorSponsors}
            onRetry={() => setReloadKey((k) => k + 1)}
          />
        ) : sponsors.length > 0 ? (
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
            {sponsors.map((s) => {
              const safeUrl = isValidPublicHttpUrl(s.websiteUrl);
              const content = (
                <>
                  {s.logoUrl ? (
                    <SafeImage src={s.logoUrl} alt={s.name} className="max-h-12 object-contain" />
                  ) : (
                    <span className="text-sm font-semibold text-white">{s.name}</span>
                  )}
                  {safeUrl && (
                    <ExternalLink className="w-3 h-3 text-[#9292A0] absolute top-2.5 right-2.5 opacity-70 group-hover:opacity-100" />
                  )}
                </>
              );

              return safeUrl ? (
                <a
                  key={s.id}
                  href={safeUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  title={`Abrir site oficial de ${s.name}`}
                  className="group relative bg-[#15151A] border border-white/10 hover:border-[#DC172B]/55 rounded-lg p-4 flex items-center justify-center h-24 transition-colors"
                >
                  {content}
                </a>
              ) : (
                <div
                  key={s.id}
                  className="bg-[#15151A] border border-white/10 rounded-lg p-4 flex items-center justify-center h-24"
                >
                  {content}
                </div>
              );
            })}
          </div>
        ) : (
          <p className="text-xs text-[#9292A0]">Nenhum patrocinador ativo publicado.</p>
        )}
      </section>
    </div>
  );
}
