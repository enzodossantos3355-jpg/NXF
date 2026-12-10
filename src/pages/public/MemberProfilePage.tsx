import React, { useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { ArrowLeft, BarChart3, ExternalLink, Shield, Trophy } from 'lucide-react';
import { doc, onSnapshot } from 'firebase/firestore';
import { db } from '../../lib/firebase';
import { useAuth } from '../../context/AuthContext';
import { resolveProfileAvatarUrl } from '../../lib/profileMedia';
import {
  formatPtBrDateTime,
  isValidPublicHttpUrl,
} from '../../lib/publicPortalHelpers';
import { EmptyState, ErrorState, LoadingSkeleton } from '../../components/common/StateViews';
import { SafeImage } from '../../components/common/BrandMark';
import type { PlayerAnalytics, PlayerStats, PublicProfile } from '../../types/nxf';

export function MemberProfilePage() {
  const { profileId } = useParams<{ profileId: string }>();
  const navigate = useNavigate();
  const { firebaseUser, capabilities } = useAuth();
  const [profile, setProfile] = useState<PublicProfile | null>(null);
  const [stats, setStats] = useState<PlayerStats | null>(null);
  const [analytics, setAnalytics] = useState<PlayerAnalytics | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    if (!profileId) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setError('');

    const u1 = onSnapshot(
      doc(db, 'publicProfiles', profileId),
      (snap) => {
        setProfile(
          snap.exists() ? ({ ...(snap.data() as PublicProfile), uid: snap.id }) : null
        );
        setLoading(false);
      },
      (err) => {
        setError(err.message || 'Não foi possível carregar este perfil público.');
        setLoading(false);
      }
    );
    const u2 = onSnapshot(
      doc(db, 'playerStats', profileId),
      (snap) => {
        setStats(snap.exists() ? (snap.data() as PlayerStats) : null);
      },
      () => {}
    );
    const u3 = onSnapshot(
      doc(db, 'playerAnalytics', profileId),
      (snap) => {
        setAnalytics(snap.exists() ? (snap.data() as PlayerAnalytics) : null);
      },
      () => {}
    );
    return () => {
      u1();
      u2();
      u3();
    };
  }, [profileId, reloadKey]);

  const handleGoBack = () => {
    if (window.history.length > 1) {
      navigate(-1);
    } else {
      navigate('/equipes');
    }
  };

  if (loading) {
    return (
      <div className="max-w-4xl mx-auto px-4 sm:px-6 py-10">
        <LoadingSkeleton rows={4} />
      </div>
    );
  }

  if (error) {
    return (
      <div className="max-w-4xl mx-auto px-4 sm:px-6 py-10 space-y-4">
        <button
          type="button"
          onClick={handleGoBack}
          className="inline-flex items-center gap-1.5 text-xs font-medium text-[#B4B4C0] hover:text-white"
        >
          <ArrowLeft className="w-3.5 h-3.5" /> Voltar
        </button>
        <ErrorState
          title="Falha ao carregar perfil"
          description={error}
          onRetry={() => setReloadKey((k) => k + 1)}
        />
      </div>
    );
  }

  const isOwnerOrAdmin =
    Boolean(firebaseUser && profile && firebaseUser.uid === profile.uid) ||
    capabilities.isPrimaryAdmin ||
    capabilities.isAnyAdmin ||
    capabilities.canAccessSystem;

  const isPubliclyVisible =
    Boolean(profile) &&
    ((profile!.isActiveMember === true && profile!.moderationStatus === 'approved') ||
      isOwnerOrAdmin);

  if (!profile || !isPubliclyVisible) {
    return (
      <div className="max-w-4xl mx-auto px-4 sm:px-6 py-10 space-y-4">
        <button
          type="button"
          onClick={handleGoBack}
          className="inline-flex items-center gap-1.5 text-xs font-medium text-[#B4B4C0] hover:text-white"
        >
          <ArrowLeft className="w-3.5 h-3.5" /> Voltar
        </button>
        <EmptyState
          title="Perfil público indisponível"
          description="Este perfil não está ativo para visualização pública ou encontra-se em moderação."
        />
      </div>
    );
  }

  const layout = profile.layout || 'classic';
  // Ignora bannerUrl legado do Firestore e aplica avatar padrão caso avatarUrl seja link externo
  const safeAvatarUrl = resolveProfileAvatarUrl(profile.avatarUrl);
  const safeSocialLinks = Object.entries(profile.socialLinks || {})
    .map(([network, url]) => [network, isValidPublicHttpUrl(url)] as const)
    .filter((entry): entry is [string, string] => Boolean(entry[1]));
  const hasConfirmedStats =
    typeof stats?.trophies === 'number' || typeof stats?.victories3v3 === 'number';
  const showCompetitiveMetrics =
    layout !== 'minimal' &&
    (layout === 'competitive' ||
      hasConfirmedStats ||
      Boolean(analytics && analytics.totalBattles > 0));
  const lastConfirmedStatsDate =
    stats?.lastSyncedAt || analytics?.updatedAt
      ? formatPtBrDateTime(stats?.lastSyncedAt || analytics?.updatedAt).fullLabel
      : null;

  return (
    <div className="max-w-5xl mx-auto px-4 sm:px-6 py-8 sm:py-10 space-y-8">
      <button
        type="button"
        onClick={handleGoBack}
        className="inline-flex items-center gap-1.5 text-xs font-medium text-[#B4B4C0] hover:text-white"
      >
        <ArrowLeft className="w-3.5 h-3.5" /> Voltar
      </button>

      {/* Cabeçalho sem banner, com destaque para foto, nome, cargo, tag e bio */}
      <section className="bg-[#15151A] border border-white/10 rounded-lg p-6 sm:p-8 space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-5">
          <div className="flex flex-col sm:flex-row sm:items-center gap-5 min-w-0">
            <SafeImage
              src={safeAvatarUrl || undefined}
              alt={profile.nickname}
              className={`${
                layout === 'minimal' ? 'w-20 h-20 rounded-full' : 'w-24 h-24 rounded-xl'
              } object-cover border border-white/15 bg-[#202027] shrink-0`}
              fallbackLabel={profile.nickname}
            />
            <div className="space-y-1.5 min-w-0">
              <p className="text-xs font-semibold text-[#EF3340]">{profile.publicRole}</p>
              <h1 className="font-display text-3xl sm:text-4xl font-bold text-white leading-tight break-words">
                {profile.nickname}
              </h1>
              {profile.brawlTag && (
                <p className="text-xs font-mono-tabular text-[#B4B4C0]">
                  Tag Brawl Stars:{' '}
                  <span className="text-white font-semibold">{profile.brawlTag}</span>
                  {profile.brawlTagApproved ? ' · Verificada pela organização' : ''}
                </p>
              )}
            </div>
          </div>

          {layout !== 'minimal' && (
            <div className="self-start sm:self-center bg-[#0D0D10] border border-white/10 rounded-md px-3.5 py-2.5 text-xs flex items-center gap-2 shrink-0">
              <Shield className="w-4 h-4 text-[#EF3340] shrink-0" />
              <span className="font-medium text-white">
                {profile.brawlTagApproved ? 'Tag aprovada pela NXF' : 'Membro ativo NXF'}
              </span>
            </div>
          )}
        </div>

        {profile.bio && (
          <p className="text-sm text-[#D4D4D8] leading-relaxed max-w-3xl border-t border-white/10 pt-5">
            {profile.bio}
          </p>
        )}

        {showCompetitiveMetrics && (
          <div className="space-y-3 pt-5 border-t border-white/10">
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              <div className="bg-[#0D0D10] border border-white/10 rounded-md p-4">
                <p className="text-xs text-[#B4B4C0]">Troféus (Battlelog/API)</p>
                <p className="font-mono-tabular text-2xl font-bold text-white mt-1">
                  {typeof stats?.trophies === 'number'
                    ? stats.trophies.toLocaleString('pt-BR')
                    : '—'}
                </p>
              </div>
              <div className="bg-[#0D0D10] border border-white/10 rounded-md p-4">
                <p className="text-xs text-[#B4B4C0]">Vitórias 3v3</p>
                <p className="font-mono-tabular text-2xl font-bold text-white mt-1">
                  {typeof stats?.victories3v3 === 'number'
                    ? stats.victories3v3.toLocaleString('pt-BR')
                    : '—'}
                </p>
              </div>
              <div className="bg-[#0D0D10] border border-white/10 rounded-md p-4">
                <p className="text-xs text-[#B4B4C0]">Win Rate (Battlelog)</p>
                <p className="font-mono-tabular text-2xl font-bold text-white mt-1">
                  {analytics && analytics.totalBattles > 0 ? `${analytics.winRate}%` : '—'}
                </p>
              </div>
            </div>
            {lastConfirmedStatsDate && (
              <p className="text-xs font-mono-tabular text-[#9292A0]">
                Último dado confirmado em {lastConfirmedStatsDate}
              </p>
            )}
          </div>
        )}

        {safeSocialLinks.length > 0 && (
          <div className="flex flex-wrap gap-2.5 pt-4 border-t border-white/10">
            {safeSocialLinks.map(([network, url]) => (
              <a
                key={network}
                href={url}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 px-3.5 min-h-[40px] bg-[#202027] hover:bg-[#2B2B35] border border-white/12 rounded-md text-xs font-medium text-white capitalize transition-colors"
              >
                {network}
                <ExternalLink className="w-3 h-3 text-[#B4B4C0]" />
              </a>
            ))}
          </div>
        )}
      </section>

      {/* Análise Competitiva Real (Battlelogs Coletados) */}
      {analytics && analytics.totalBattles > 0 && (
        <section className="bg-[#15151A] border border-white/10 rounded-lg p-5 sm:p-6 space-y-5">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-white/10 pb-3">
            <h2 className="font-display text-xl font-bold text-white flex items-center gap-2">
              <BarChart3 className="w-4 h-4 text-[#EF3340]" />
              Desempenho Recente no Brawl Stars
            </h2>
            <p className="text-xs font-mono-tabular text-[#B4B4C0]">
              {analytics.totalBattles} batalha(s) · {analytics.wins}V / {analytics.losses}D ·{' '}
              {analytics.winRate}% WR
            </p>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
            <div className="space-y-2 overflow-x-auto">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-[#B4B4C0]">
                Brawlers mais utilizados
              </h3>
              <table className="w-full text-xs">
                <thead>
                  <tr className="text-[#9292A0] border-b border-white/10">
                    <th className="py-2 text-left font-medium">Brawler</th>
                    <th className="py-2 text-right font-medium">Jogos</th>
                    <th className="py-2 text-right font-medium">V/D</th>
                    <th className="py-2 text-right font-medium">Win Rate</th>
                  </tr>
                </thead>
                <tbody>
                  {analytics.brawlerStats.slice(0, 6).map((b) => (
                    <tr key={b.brawlerName} className="border-b border-white/8 last:border-none">
                      <td className="py-2.5 font-medium text-white">{b.brawlerName}</td>
                      <td className="py-2.5 text-right font-mono-tabular text-[#B4B4C0]">
                        {b.battles}
                      </td>
                      <td className="py-2.5 text-right font-mono-tabular text-[#B4B4C0]">
                        {b.wins}/{b.losses}
                      </td>
                      <td className="py-2.5 text-right font-mono-tabular font-semibold text-white">
                        {b.winRate}%
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="space-y-2 overflow-x-auto">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-[#B4B4C0]">
                Modos mais jogados
              </h3>
              <table className="w-full text-xs">
                <thead>
                  <tr className="text-[#9292A0] border-b border-white/10">
                    <th className="py-2 text-left font-medium">Modo</th>
                    <th className="py-2 text-right font-medium">Jogos</th>
                    <th className="py-2 text-right font-medium">V/D</th>
                    <th className="py-2 text-right font-medium">Win Rate</th>
                  </tr>
                </thead>
                <tbody>
                  {analytics.modeStats.slice(0, 6).map((m) => (
                    <tr key={m.mode} className="border-b border-white/8 last:border-none">
                      <td className="py-2.5 font-medium text-white capitalize">{m.mode}</td>
                      <td className="py-2.5 text-right font-mono-tabular text-[#B4B4C0]">
                        {m.battles}
                      </td>
                      <td className="py-2.5 text-right font-mono-tabular text-[#B4B4C0]">
                        {m.wins}/{m.losses}
                      </td>
                      <td className="py-2.5 text-right font-mono-tabular font-semibold text-white">
                        {m.winRate}%
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </section>
      )}

      <div className="bg-[#15151A] border border-white/10 rounded-lg p-5 flex items-center gap-3 text-xs text-[#B4B4C0]">
        <Trophy className="w-4 h-4 text-[#EF3340] shrink-0" />
        <span>
          Estatísticas e históricos de Brawl Stars exibidos nesta página são coletados exclusivamente da API oficial via sincronização segura do backend NXF.
        </span>
      </div>
    </div>
  );
}
