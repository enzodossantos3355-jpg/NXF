import React, { useEffect, useState } from 'react';
import {
  Clock,
  Eye,
  Globe,
  Newspaper,
  Palette,
  Pencil,
  Plus,
  Save,
  Trophy,
  Upload,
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
  setDoc,
  Timestamp,
  updateDoc,
} from 'firebase/firestore';
import { db } from '../../lib/firebase';
import { apiFetch, compressImageToDataUrl } from '../../lib/apiClient';
import { useAuth } from '../../context/AuthContext';
import { useSiteContent } from '../../context/SiteContext';
import { formatFirestoreDate } from '../../lib/permissions';
import { isValidPublicHttpUrl } from '../../lib/publicPortalHelpers';
import { EmptyState, ErrorState } from '../../components/common/StateViews';
import {
  AdminFeedbackBanner,
  AdminPageHeader,
  AdminTabs,
} from '../../components/common/AdminUi';
import {
  BLUEPRINT_LIMITS,
  type Achievement,
  type NewsArticle,
  type Sponsor,
} from '../../types/nxf';

type StudioTab = 'portal' | 'news' | 'sponsors' | 'achievements';

function normalizeOptionalUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  if (/^[a-z0-9.-]+\.[a-z]{2,}(\/.*)?$/i.test(trimmed)) {
    return `https://${trimmed}`;
  }
  return trimmed;
}

export function StudioCmsPage() {
  const { firebaseUser } = useAuth();
  const { siteContent } = useSiteContent();

  const [activeTab, setActiveTab] = useState<StudioTab>('portal');
  const [reloadKey, setReloadKey] = useState(0);

  // Portal & Institucional
  const [heroTitle, setHeroTitle] = useState(siteContent.heroTitle);
  const [heroSubtitle, setHeroSubtitle] = useState(siteContent.heroSubtitle);
  const [heroDesktopImage, setHeroDesktopImage] = useState(siteContent.heroDesktopImage || '');
  const [heroMobileImage, setHeroMobileImage] = useState(siteContent.heroMobileImage || '');
  const [brandLogoUrl, setBrandLogoUrl] = useState(siteContent.brandLogoUrl || '');
  const [aboutTitle, setAboutTitle] = useState(siteContent.aboutTitle || '');
  const [aboutBody, setAboutBody] = useState(siteContent.aboutBody || '');
  const [visibleSections, setVisibleSections] = useState<Record<string, boolean>>(
    siteContent.visibleSections || {}
  );
  const [showPreview, setShowPreview] = useState(false);

  // Notícias
  const [newsList, setNewsList] = useState<NewsArticle[]>([]);
  const [newsError, setNewsError] = useState('');
  const [showArticleForm, setShowArticleForm] = useState(false);
  const [editingArticleId, setEditingArticleId] = useState<string | null>(null);
  const [nTitle, setNTitle] = useState('');
  const [nSummary, setNSummary] = useState('');
  const [nContent, setNContent] = useState('');
  const [nStatus, setNStatus] = useState<'draft' | 'scheduled' | 'published'>('published');
  const [nScheduleAt, setNScheduleAt] = useState('');
  const [savingArticle, setSavingArticle] = useState(false);

  // Patrocinadores
  const [sponsors, setSponsors] = useState<Sponsor[]>([]);
  const [sponsorsError, setSponsorsError] = useState('');
  const [showNewSponsorForm, setShowNewSponsorForm] = useState(false);
  const [spName, setSpName] = useState('');
  const [spTier, setSpTier] = useState('');
  const [spLogo, setSpLogo] = useState('');
  const [spWebsite, setSpWebsite] = useState('');
  const [savingSponsor, setSavingSponsor] = useState(false);

  // Conquistas / Troféus
  const [achievements, setAchievements] = useState<Achievement[]>([]);
  const [achievementsError, setAchievementsError] = useState('');
  const [showAchievementForm, setShowAchievementForm] = useState(false);
  const [achTitle, setAchTitle] = useState('');
  const [achPlacement, setAchPlacement] = useState('1º Lugar');
  const [achTournament, setAchTournament] = useState('');
  const [achDate, setAchDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [achIsPublic, setAchIsPublic] = useState(true);
  const [savingAchievement, setSavingAchievement] = useState(false);

  const [uploadingFolder, setUploadingFolder] = useState<string | null>(null);
  const [feedback, setFeedback] = useState('');
  const [errorMsg, setErrorMsg] = useState('');

  useEffect(() => {
    setHeroTitle(siteContent.heroTitle);
    setHeroSubtitle(siteContent.heroSubtitle);
    setHeroDesktopImage(siteContent.heroDesktopImage || '');
    setHeroMobileImage(siteContent.heroMobileImage || '');
    setBrandLogoUrl(siteContent.brandLogoUrl || '');
    setAboutTitle(siteContent.aboutTitle || '');
    setAboutBody(siteContent.aboutBody || '');
    setVisibleSections(siteContent.visibleSections || {});
  }, [siteContent]);

  useEffect(() => {
    const u1 = onSnapshot(
      query(collection(db, 'news'), orderBy('createdAt', 'desc')),
      (s) => {
        setNewsList(s.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<NewsArticle, 'id'>) })));
        setNewsError('');
      },
      (err) => {
        setNewsError(err.message || 'Não foi possível carregar as notícias.');
      }
    );
    const u2 = onSnapshot(
      collection(db, 'sponsors'),
      (s) => {
        setSponsors(s.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<Sponsor, 'id'>) })));
        setSponsorsError('');
      },
      (err) => {
        setSponsorsError(err.message || 'Não foi possível carregar os patrocinadores.');
      }
    );
    const u3 = onSnapshot(
      query(collection(db, 'achievements'), orderBy('achievedAt', 'desc')),
      (s) => {
        setAchievements(
          s.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<Achievement, 'id'>) }))
        );
        setAchievementsError('');
      },
      (err) => {
        setAchievementsError(err.message || 'Não foi possível carregar as conquistas.');
      }
    );
    return () => {
      u1();
      u2();
      u3();
    };
  }, [reloadKey]);

  const handleUploadAsset = async (
    file: File | undefined,
    setter: (url: string) => void,
    folder: string,
    currentUrl?: string
  ) => {
    if (!file || !firebaseUser) return;
    setErrorMsg('');
    setFeedback('');
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) {
      setErrorMsg('Use apenas arquivos JPG, PNG ou WebP.');
      return;
    }
    if (file.size > 10 * 1024 * 1024) {
      setErrorMsg('Tamanho máximo antes da otimização: 10 MB.');
      return;
    }

    setUploadingFolder(folder);
    try {
      const dataUrl = await compressImageToDataUrl(file, 1600, 420 * 1024);
      const uploaded = await apiFetch<{ url: string }>('/api/uploads/cms', {
        method: 'POST',
        body: {
          dataUrl,
          fileName: file.name.slice(0, 80),
          folder,
          replaceMediaUrl: currentUrl || undefined,
        },
      });
      setter(uploaded.url);
      setFeedback(
        'Mídia otimizada e salva no backend Render. Clique em Publicar alterações do portal para aplicar.'
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Erro ao enviar mídia.');
    } finally {
      setUploadingFolder(null);
    }
  };

  const handleSavePortal = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!firebaseUser) return;
    setErrorMsg('');
    try {
      await setDoc(doc(db, 'siteContent', 'public'), {
        heroTitle: heroTitle.trim().slice(0, BLUEPRINT_LIMITS.HERO_TITLE_MAX),
        heroSubtitle: heroSubtitle.trim().slice(0, BLUEPRINT_LIMITS.HERO_SUBTITLE_MAX),
        heroDesktopImage: heroDesktopImage.trim().slice(0, BLUEPRINT_LIMITS.URL_MAX),
        heroMobileImage: heroMobileImage.trim().slice(0, BLUEPRINT_LIMITS.URL_MAX),
        brandLogoUrl: brandLogoUrl.trim().slice(0, BLUEPRINT_LIMITS.URL_MAX),
        aboutTitle: aboutTitle.trim().slice(0, 120),
        aboutBody: aboutBody.trim().slice(0, BLUEPRINT_LIMITS.ABOUT_BODY_MAX),
        visibleSections,
        version: (siteContent.version || 0) + 1,
        updatedBy: firebaseUser.uid,
        updatedAt: serverTimestamp(),
      });
      setFeedback(`Portal publicado (versão ${(siteContent.version || 0) + 1}).`);
    } catch (err) {
      console.error('Erro ao publicar portal:', err);
      setErrorMsg('Não foi possível publicar as alterações do portal.');
    }
  };

  const openCreateArticleForm = () => {
    setEditingArticleId(null);
    setNTitle('');
    setNSummary('');
    setNContent('');
    setNStatus('published');
    setNScheduleAt('');
    setShowArticleForm(true);
  };

  const openEditArticleForm = (item: NewsArticle) => {
    setEditingArticleId(item.id);
    setNTitle(item.title || '');
    setNSummary(item.summary || '');
    setNContent(item.content || '');
    setNStatus(item.status || 'draft');
    setNScheduleAt('');
    setShowArticleForm(true);
  };

  const handleSaveNews = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!firebaseUser || !nTitle.trim()) return;
    setErrorMsg('');
    setFeedback('');
    setSavingArticle(true);

    try {
      const cleanTitle = nTitle.trim().slice(0, BLUEPRINT_LIMITS.NEWS_TITLE_MAX);
      const cleanSummary = nSummary.trim().slice(0, BLUEPRINT_LIMITS.NEWS_SUMMARY_MAX);
      const cleanContent = nContent.trim().slice(0, BLUEPRINT_LIMITS.NEWS_CONTENT_MAX);
      const publishedAtVal =
        nStatus === 'scheduled' && nScheduleAt
          ? Timestamp.fromDate(new Date(nScheduleAt))
          : serverTimestamp();

      if (editingArticleId) {
        const updatePayload: Record<string, unknown> = {
          title: cleanTitle,
          summary: cleanSummary,
          content: cleanContent,
          status: nStatus,
          updatedAt: serverTimestamp(),
        };
        if (nStatus === 'scheduled' && nScheduleAt) {
          updatePayload.publishedAt = Timestamp.fromDate(new Date(nScheduleAt));
        } else if (nStatus === 'published') {
          updatePayload.publishedAt = serverTimestamp();
        }
        await updateDoc(doc(db, 'news', editingArticleId), updatePayload);
        setFeedback('Matéria atualizada com sucesso.');
      } else {
        const slug = cleanTitle
          .toLowerCase()
          .normalize('NFD')
          .replace(/[\u0300-\u036f]/g, '')
          .replace(/[^a-z0-9]+/g, '-')
          .replace(/(^-|-$)/g, '')
          .slice(0, 100);

        await addDoc(collection(db, 'news'), {
          slug: slug && slug.length >= 2 ? slug : `noticia-${Date.now()}`,
          title: cleanTitle,
          summary: cleanSummary,
          content: cleanContent,
          category: 'Comunicado',
          status: nStatus,
          publishedAt: publishedAtVal,
          authorUid: firebaseUser.uid,
          authorName: firebaseUser.displayName || 'Redação NXF',
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        setFeedback(
          nStatus === 'scheduled'
            ? 'Matéria agendada. O agendador do backend verifica publicações automaticamente a cada 15 minutos.'
            : 'Matéria salva com sucesso.'
        );
      }

      setEditingArticleId(null);
      setNTitle('');
      setNSummary('');
      setNContent('');
      setNScheduleAt('');
      setShowArticleForm(false);
    } catch (err) {
      console.error('Erro ao salvar matéria:', err);
      setErrorMsg('Não foi possível salvar a matéria.');
    } finally {
      setSavingArticle(false);
    }
  };

  const handleToggleNewsStatus = async (item: NewsArticle) => {
    setErrorMsg('');
    setFeedback('');
    const nextStatus: NewsArticle['status'] =
      item.status === 'published' ? 'draft' : 'published';
    try {
      await updateDoc(doc(db, 'news', item.id), {
        status: nextStatus,
        ...(nextStatus === 'published' ? { publishedAt: serverTimestamp() } : {}),
        updatedAt: serverTimestamp(),
      });
      setFeedback(
        nextStatus === 'published'
          ? `Matéria "${item.title}" publicada no portal.`
          : `Matéria "${item.title}" movida para rascunho.`
      );
    } catch (err) {
      console.error('Erro ao alterar status da matéria:', err);
      setErrorMsg('Não foi possível alterar o status da matéria.');
    }
  };

  const handlePublishDueScheduled = async () => {
    setErrorMsg('');
    try {
      const res = await apiFetch<{ publishedCount: number }>('/api/cms/publish-scheduled', {
        method: 'POST',
      });
      setFeedback(
        res.publishedCount > 0
          ? `${res.publishedCount} matéria(s) agendada(s) publicada(s) agora.`
          : 'Nenhuma matéria agendada vencida para publicação no momento.'
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Erro ao executar agendador de notícias.');
    }
  };

  const handleAddSponsor = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!spName.trim()) return;
    setErrorMsg('');
    setFeedback('');

    const normalizedWebsite = normalizeOptionalUrl(spWebsite);
    if (normalizedWebsite && !isValidPublicHttpUrl(normalizedWebsite)) {
      setErrorMsg('Informe um site válido com http:// ou https:// para o patrocinador.');
      return;
    }

    setSavingSponsor(true);
    try {
      const payload: Record<string, unknown> = {
        name: spName.trim().slice(0, 80),
        logoUrl: spLogo.trim().slice(0, BLUEPRINT_LIMITS.URL_MAX),
        active: true,
        createdAt: serverTimestamp(),
      };
      if (spTier.trim()) payload.tier = spTier.trim().slice(0, 40);
      if (normalizedWebsite) payload.websiteUrl = normalizedWebsite.slice(0, 500);

      await addDoc(collection(db, 'sponsors'), payload);
      setSpName('');
      setSpTier('');
      setSpLogo('');
      setSpWebsite('');
      setShowNewSponsorForm(false);
      setFeedback('Patrocinador cadastrado.');
    } catch (err) {
      console.error('Erro ao cadastrar patrocinador:', err);
      setErrorMsg('Não foi possível cadastrar patrocinador.');
    } finally {
      setSavingSponsor(false);
    }
  };

  const handleToggleSponsorActive = async (sp: Sponsor) => {
    setErrorMsg('');
    setFeedback('');
    const nextActive = sp.active === false;
    try {
      // isValidSponsor não aceita updatedAt — atualiza apenas o campo permitido `active`
      await updateDoc(doc(db, 'sponsors', sp.id), {
        active: nextActive,
      });
      setFeedback(
        nextActive
          ? `Patrocinador "${sp.name}" ativado no portal público.`
          : `Patrocinador "${sp.name}" ocultado do portal público.`
      );
    } catch (err) {
      console.error('Erro ao atualizar patrocinador:', err);
      setErrorMsg('Não foi possível alterar a visibilidade do patrocinador.');
    }
  };

  const handleAddAchievement = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!firebaseUser || !achTitle.trim() || !achPlacement.trim()) return;
    setErrorMsg('');
    setFeedback('');
    setSavingAchievement(true);

    try {
      const parsedDate = achDate ? new Date(`${achDate}T12:00:00`) : new Date();
      const payload: Record<string, unknown> = {
        title: achTitle.trim().slice(0, 100),
        placement: achPlacement.trim().slice(0, 30),
        achievedAt: Timestamp.fromDate(
          Number.isNaN(parsedDate.getTime()) ? new Date() : parsedDate
        ),
        isPublic: achIsPublic,
        createdBy: firebaseUser.uid,
      };
      if (achTournament.trim()) {
        payload.tournamentName = achTournament.trim().slice(0, 100);
      }

      // isValidAchievement não aceita createdAt/updatedAt
      await addDoc(collection(db, 'achievements'), payload);
      setAchTitle('');
      setAchPlacement('1º Lugar');
      setAchTournament('');
      setAchIsPublic(true);
      setShowAchievementForm(false);
      setFeedback('Conquista registrada com sucesso.');
    } catch (err) {
      console.error('Erro ao registrar conquista:', err);
      setErrorMsg('Não foi possível registrar a conquista. Verifique suas permissões.');
    } finally {
      setSavingAchievement(false);
    }
  };

  const handleToggleAchievementPublic = async (ach: Achievement) => {
    setErrorMsg('');
    setFeedback('');
    const nextPublic = !ach.isPublic;
    try {
      await updateDoc(doc(db, 'achievements', ach.id), {
        isPublic: nextPublic,
      });
      setFeedback(
        nextPublic
          ? `Conquista "${ach.title}" visível no portal público.`
          : `Conquista "${ach.title}" definida como interna.`
      );
    } catch (err) {
      console.error('Erro ao alterar visibilidade da conquista:', err);
      setErrorMsg('Não foi possível alterar a visibilidade da conquista.');
    }
  };

  return (
    <div className="space-y-6">
      <AdminPageHeader
        groupLabel="Conteúdo"
        title="NXF Studio (CMS)"
        description={`Gerencie a capa institucional da Home, notícias publicadas, patrocinadores e conquistas oficiais. Versão publicada: ${siteContent.version}.`}
        actions={
          activeTab === 'portal' ? (
            <button
              type="button"
              onClick={() => setShowPreview((p) => !p)}
              className="inline-flex items-center gap-2 px-3.5 min-h-[44px] sm:min-h-[40px] bg-[#15151A] hover:bg-[#202027] border border-white/10 rounded-md text-xs font-semibold text-white"
            >
              <Eye className="w-4 h-4" />
              {showPreview ? 'Ocultar prévia' : 'Prévia do Hero'}
            </button>
          ) : activeTab === 'news' ? (
            <>
              <button
                type="button"
                onClick={() => void handlePublishDueScheduled()}
                className="inline-flex items-center gap-1.5 px-3.5 min-h-[44px] sm:min-h-[40px] bg-[#15151A] hover:bg-[#202027] border border-white/10 rounded-md text-xs font-semibold text-white"
              >
                <Clock className="w-3.5 h-3.5 text-[#EF3340]" />
                Publicar agendadas
              </button>
              <button
                type="button"
                onClick={() => {
                  if (showArticleForm && !editingArticleId) {
                    setShowArticleForm(false);
                  } else {
                    openCreateArticleForm();
                  }
                }}
                className="inline-flex items-center gap-2 px-4 min-h-[44px] sm:min-h-[40px] bg-[#DC172B] hover:bg-[#EF3340] rounded-md text-xs font-semibold text-white"
              >
                <Plus className="w-4 h-4" />
                Nova matéria
              </button>
            </>
          ) : activeTab === 'sponsors' ? (
            <button
              type="button"
              onClick={() => setShowNewSponsorForm((v) => !v)}
              className="inline-flex items-center gap-2 px-4 min-h-[44px] sm:min-h-[40px] bg-[#DC172B] hover:bg-[#EF3340] rounded-md text-xs font-semibold text-white"
            >
              <Plus className="w-4 h-4" />
              Novo patrocinador
            </button>
          ) : (
            <button
              type="button"
              onClick={() => setShowAchievementForm((v) => !v)}
              className="inline-flex items-center gap-2 px-4 min-h-[44px] sm:min-h-[40px] bg-[#DC172B] hover:bg-[#EF3340] rounded-md text-xs font-semibold text-white"
            >
              <Plus className="w-4 h-4" />
              Nova conquista
            </button>
          )
        }
      />

      <AdminTabs
        ariaLabel="Seções do NXF Studio"
        activeTab={activeTab}
        onChange={setActiveTab}
        tabs={[
          { id: 'portal', label: 'Portal e Banner da Home' },
          { id: 'news', label: 'Notícias', count: newsList.length },
          { id: 'sponsors', label: 'Patrocinadores', count: sponsors.length },
          { id: 'achievements', label: 'Conquistas', count: achievements.length },
        ]}
      />

      <AdminFeedbackBanner tone="success" message={feedback} onDismiss={() => setFeedback('')} />
      <AdminFeedbackBanner tone="error" message={errorMsg} onDismiss={() => setErrorMsg('')} />

      {/* ABA 1: PORTAL E BANNER INSTITUCIONAL DA HOME */}
      {activeTab === 'portal' && (
        <div className="space-y-5">
          {showPreview && (
            <div className="relative h-56 rounded-lg overflow-hidden border border-white/15 bg-[#0D0D10]">
              {heroDesktopImage && (
                <img
                  src={heroDesktopImage}
                  alt="Prévia do banner institucional"
                  referrerPolicy="no-referrer"
                  className="w-full h-full object-cover"
                />
              )}
              <div className="absolute inset-0 bg-gradient-to-t from-[#0D0D10] via-[#0D0D10]/70 to-transparent p-6 flex flex-col justify-end">
                <h2 className="font-display text-3xl font-bold text-white">{heroTitle}</h2>
                <p className="text-xs text-[#B4B4C0] max-w-xl mt-1">{heroSubtitle}</p>
              </div>
            </div>
          )}

          <form
            onSubmit={handleSavePortal}
            className="bg-[#15151A] border border-white/10 rounded-lg p-5 sm:p-6 space-y-5"
          >
            <h2 className="text-base font-bold text-white flex items-center gap-2">
              <Palette className="w-4 h-4 text-[#EF3340]" /> Capa Institucional, Marca e Seções da Home
            </h2>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-1.5">
                <label className="text-xs font-medium text-[#B4B4C0]">Título Principal (Hero)</label>
                <input
                  type="text"
                  required
                  maxLength={140}
                  value={heroTitle}
                  onChange={(e) => setHeroTitle(e.target.value)}
                  className="w-full min-h-[42px] bg-[#0D0D10] border border-white/15 rounded-md px-3 text-sm text-white"
                />
              </div>
              <div className="space-y-1.5">
                <label className="text-xs font-medium text-[#B4B4C0]">Logo da Marca NXF</label>
                <div className="flex gap-2">
                  <input
                    type="text"
                    value={brandLogoUrl}
                    onChange={(e) => setBrandLogoUrl(e.target.value)}
                    className="flex-1 min-h-[42px] bg-[#0D0D10] border border-white/15 rounded-md px-3 text-xs text-white"
                  />
                  <label className="inline-flex items-center gap-1.5 px-3 min-h-[42px] bg-[#202027] hover:bg-[#2B2B35] border border-white/10 rounded-md text-xs font-medium text-white cursor-pointer">
                    <Upload className="w-3.5 h-3.5" />
                    {uploadingFolder === 'brand' ? '...' : 'Enviar'}
                    <input
                      type="file"
                      accept="image/jpeg,image/png,image/webp"
                      className="hidden"
                      onChange={(e) =>
                        void handleUploadAsset(
                          e.target.files?.[0],
                          setBrandLogoUrl,
                          'brand',
                          brandLogoUrl
                        )
                      }
                    />
                  </label>
                </div>
              </div>
            </div>

            <div className="space-y-1.5">
              <label className="text-xs font-medium text-[#B4B4C0]">Subtítulo do Hero</label>
              <textarea
                rows={2}
                required
                maxLength={400}
                value={heroSubtitle}
                onChange={(e) => setHeroSubtitle(e.target.value)}
                className="w-full bg-[#0D0D10] border border-white/15 rounded-md px-3 py-2 text-sm text-white"
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-1.5">
                <label className="text-xs font-medium text-[#B4B4C0]">Banner Hero Desktop</label>
                <div className="flex gap-2">
                  <input
                    type="text"
                    value={heroDesktopImage}
                    onChange={(e) => setHeroDesktopImage(e.target.value)}
                    className="flex-1 min-h-[42px] bg-[#0D0D10] border border-white/15 rounded-md px-3 text-xs text-white"
                  />
                  <label className="inline-flex items-center gap-1.5 px-3 min-h-[42px] bg-[#202027] hover:bg-[#2B2B35] border border-white/10 rounded-md text-xs font-medium text-white cursor-pointer">
                    <Upload className="w-3.5 h-3.5" />
                    {uploadingFolder === 'hero_desktop' ? '...' : 'Enviar'}
                    <input
                      type="file"
                      accept="image/jpeg,image/png,image/webp"
                      className="hidden"
                      onChange={(e) =>
                        void handleUploadAsset(
                          e.target.files?.[0],
                          setHeroDesktopImage,
                          'hero_desktop',
                          heroDesktopImage
                        )
                      }
                    />
                  </label>
                </div>
              </div>

              <div className="space-y-1.5">
                <label className="text-xs font-medium text-[#B4B4C0]">Banner Hero Mobile</label>
                <div className="flex gap-2">
                  <input
                    type="text"
                    value={heroMobileImage}
                    onChange={(e) => setHeroMobileImage(e.target.value)}
                    className="flex-1 min-h-[42px] bg-[#0D0D10] border border-white/15 rounded-md px-3 text-xs text-white"
                  />
                  <label className="inline-flex items-center gap-1.5 px-3 min-h-[42px] bg-[#202027] hover:bg-[#2B2B35] border border-white/10 rounded-md text-xs font-medium text-white cursor-pointer">
                    <Upload className="w-3.5 h-3.5" />
                    {uploadingFolder === 'hero_mobile' ? '...' : 'Enviar'}
                    <input
                      type="file"
                      accept="image/jpeg,image/png,image/webp"
                      className="hidden"
                      onChange={(e) =>
                        void handleUploadAsset(
                          e.target.files?.[0],
                          setHeroMobileImage,
                          'hero_mobile',
                          heroMobileImage
                        )
                      }
                    />
                  </label>
                </div>
              </div>
            </div>

            <div className="space-y-3 pt-4 border-t border-white/10">
              <p className="text-xs font-semibold text-white">Página Institucional (Sobre)</p>
              <div className="space-y-1.5">
                <label className="text-xs font-medium text-[#B4B4C0]">Título da seção Sobre</label>
                <input
                  type="text"
                  maxLength={120}
                  value={aboutTitle}
                  onChange={(e) => setAboutTitle(e.target.value)}
                  placeholder="Ex.: Sobre a NEXO FURY (NXF eSports)"
                  className="w-full min-h-[42px] bg-[#0D0D10] border border-white/15 rounded-md px-3 text-sm text-white"
                />
              </div>
              <div className="space-y-1.5">
                <label className="text-xs font-medium text-[#B4B4C0]">Texto institucional</label>
                <textarea
                  rows={3}
                  maxLength={BLUEPRINT_LIMITS.ABOUT_BODY_MAX}
                  value={aboutBody}
                  onChange={(e) => setAboutBody(e.target.value)}
                  placeholder="História, missão e valores competitivos da organização..."
                  className="w-full bg-[#0D0D10] border border-white/15 rounded-md px-3 py-2 text-sm text-white"
                />
              </div>
            </div>

            <div className="space-y-2 pt-3 border-t border-white/10">
              <p className="text-xs font-medium text-[#B4B4C0]">Visibilidade das seções da Home</p>
              <div className="flex flex-wrap gap-4 text-xs">
                {[
                  ['matches', 'Próximas partidas'],
                  ['results', 'Resultados'],
                  ['teams', 'Equipes'],
                  ['achievements', 'Conquistas'],
                  ['news', 'Notícias'],
                  ['recruitment', 'Recrutamento'],
                  ['sponsors', 'Patrocinadores'],
                ].map(([key, label]) => (
                  <label key={key} className="flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={visibleSections[key] !== false}
                      onChange={(e) =>
                        setVisibleSections((prev) => ({ ...prev, [key]: e.target.checked }))
                      }
                      className="accent-[#DC172B] w-4 h-4"
                    />
                    <span className="text-[#E4E4E7]">{label}</span>
                  </label>
                ))}
              </div>
            </div>

            <div className="flex justify-end">
              <button
                type="submit"
                className="inline-flex items-center gap-2 px-5 min-h-[42px] bg-[#DC172B] hover:bg-[#EF3340] text-xs font-semibold text-white rounded-md"
              >
                <Save className="w-4 h-4" /> Publicar alterações do portal
              </button>
            </div>
          </form>
        </div>
      )}

      {/* ABA 2: NOTÍCIAS */}
      {activeTab === 'news' && (
        <div className="space-y-4">
          {showArticleForm && (
            <form
              onSubmit={handleSaveNews}
              className="bg-[#15151A] border border-white/15 rounded-lg p-5 space-y-3"
            >
              <div className="flex items-center justify-between gap-2 border-b border-white/10 pb-3">
                <h2 className="text-base font-bold text-white flex items-center gap-2">
                  <Newspaper className="w-4 h-4 text-[#EF3340]" />
                  {editingArticleId ? 'Editar matéria' : 'Nova matéria'}
                </h2>
                <button
                  type="button"
                  onClick={() => {
                    setShowArticleForm(false);
                    setEditingArticleId(null);
                  }}
                  aria-label="Fechar formulário de notícia"
                  className="p-1.5 text-[#B4B4C0] hover:text-white"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              <input
                type="text"
                required
                minLength={3}
                maxLength={BLUEPRINT_LIMITS.NEWS_TITLE_MAX}
                value={nTitle}
                onChange={(e) => setNTitle(e.target.value)}
                placeholder="Título da notícia"
                className="w-full min-h-[42px] bg-[#0D0D10] border border-white/15 rounded-md px-3 text-sm text-white"
              />
              <input
                type="text"
                required
                minLength={3}
                maxLength={BLUEPRINT_LIMITS.NEWS_SUMMARY_MAX}
                value={nSummary}
                onChange={(e) => setNSummary(e.target.value)}
                placeholder="Resumo curto"
                className="w-full min-h-[40px] bg-[#0D0D10] border border-white/15 rounded-md px-3 text-xs text-white"
              />
              <textarea
                rows={5}
                required
                minLength={5}
                maxLength={BLUEPRINT_LIMITS.NEWS_CONTENT_MAX}
                value={nContent}
                onChange={(e) => setNContent(e.target.value)}
                placeholder="Texto completo da matéria..."
                className="w-full bg-[#0D0D10] border border-white/15 rounded-md px-3 py-2 text-sm text-white"
              />
              <div className="flex flex-wrap items-center justify-end gap-2">
                <select
                  aria-label="Status da matéria"
                  value={nStatus}
                  onChange={(e) =>
                    setNStatus(e.target.value as 'draft' | 'scheduled' | 'published')
                  }
                  className="min-h-[40px] bg-[#0D0D10] border border-white/15 rounded-md px-3 text-xs text-white"
                >
                  <option value="published">Publicar agora</option>
                  <option value="draft">Rascunho</option>
                  <option value="scheduled">Agendar publicação</option>
                </select>
                {nStatus === 'scheduled' && (
                  <input
                    type="datetime-local"
                    value={nScheduleAt}
                    onChange={(e) => setNScheduleAt(e.target.value)}
                    className="min-h-[40px] bg-[#0D0D10] border border-white/15 rounded-md px-3 text-xs text-white"
                  />
                )}
                <button
                  type="submit"
                  disabled={savingArticle}
                  className="px-4 min-h-[40px] bg-[#DC172B] hover:bg-[#EF3340] disabled:opacity-50 text-xs font-semibold text-white rounded-md"
                >
                  {savingArticle
                    ? 'Salvando...'
                    : editingArticleId
                      ? 'Salvar alterações'
                      : 'Salvar matéria'}
                </button>
              </div>
            </form>
          )}

          {newsError ? (
            <ErrorState
              title="Falha ao carregar notícias"
              description={newsError}
              onRetry={() => setReloadKey((k) => k + 1)}
            />
          ) : newsList.length === 0 ? (
            <EmptyState
              title="Nenhuma notícia cadastrada"
              description="Clique em Nova matéria para publicar comunicados oficiais no portal."
            />
          ) : (
            <div className="bg-[#15151A] border border-white/10 rounded-lg divide-y divide-white/8">
              {newsList.map((item) => (
                <div
                  key={item.id}
                  className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                >
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-2 text-xs">
                      <span
                        className={
                          item.status === 'published'
                            ? 'text-emerald-400 font-semibold'
                            : item.status === 'scheduled'
                              ? 'text-amber-300 font-semibold'
                              : 'text-[#9292A0] font-medium'
                        }
                      >
                        {item.status === 'published'
                          ? 'Publicada'
                          : item.status === 'scheduled'
                            ? 'Agendada'
                            : 'Rascunho'}
                      </span>
                      <span className="text-[#9292A0]">·</span>
                      <span className="font-mono-tabular text-[#B4B4C0]">
                        {formatFirestoreDate(item.publishedAt || item.createdAt)}
                      </span>
                    </div>
                    <h3 className="text-sm font-bold text-white">{item.title}</h3>
                    <p className="text-xs text-[#B4B4C0] line-clamp-1">{item.summary}</p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => openEditArticleForm(item)}
                      className="inline-flex items-center gap-1.5 px-3 min-h-[38px] bg-[#202027] hover:bg-[#2B2B35] border border-white/10 rounded-md text-xs font-semibold text-white"
                    >
                      <Pencil className="w-3.5 h-3.5" />
                      Editar
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleToggleNewsStatus(item)}
                      className="px-3 min-h-[38px] bg-[#0D0D10] hover:bg-[#202027] border border-white/10 rounded-md text-xs font-semibold text-[#E4E4E7]"
                    >
                      {item.status === 'published' ? 'Mover para rascunho' : 'Publicar'}
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* ABA 3: PATROCINADORES */}
      {activeTab === 'sponsors' && (
        <div className="space-y-4">
          {showNewSponsorForm && (
            <form
              onSubmit={handleAddSponsor}
              className="bg-[#15151A] border border-white/15 rounded-lg p-5 space-y-3"
            >
              <div className="flex items-center justify-between gap-2 border-b border-white/10 pb-3">
                <h2 className="text-base font-bold text-white">Novo patrocinador</h2>
                <button
                  type="button"
                  onClick={() => setShowNewSponsorForm(false)}
                  aria-label="Fechar formulário de patrocinador"
                  className="p-1.5 text-[#B4B4C0] hover:text-white"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <input
                  type="text"
                  required
                  minLength={2}
                  maxLength={80}
                  value={spName}
                  onChange={(e) => setSpName(e.target.value)}
                  placeholder="Nome do parceiro"
                  className="min-h-[42px] bg-[#0D0D10] border border-white/15 rounded-md px-3 text-sm text-white"
                />
                <input
                  type="text"
                  maxLength={40}
                  value={spTier}
                  onChange={(e) => setSpTier(e.target.value)}
                  placeholder="Categoria / Cota (ex.: Master, Parceiro)"
                  className="min-h-[42px] bg-[#0D0D10] border border-white/15 rounded-md px-3 text-sm text-white"
                />
                <input
                  type="text"
                  value={spWebsite}
                  onChange={(e) => setSpWebsite(e.target.value)}
                  placeholder="Site oficial (ex.: https://parceiro.com)"
                  className="min-h-[42px] bg-[#0D0D10] border border-white/15 rounded-md px-3 text-xs text-white"
                />
                <input
                  type="url"
                  value={spLogo}
                  onChange={(e) => setSpLogo(e.target.value)}
                  placeholder="URL da logo (opcional)"
                  className="min-h-[42px] bg-[#0D0D10] border border-white/15 rounded-md px-3 text-xs text-white"
                />
              </div>
              <div className="flex justify-end">
                <button
                  type="submit"
                  disabled={savingSponsor}
                  className="px-4 min-h-[40px] bg-[#DC172B] hover:bg-[#EF3340] disabled:opacity-50 text-xs font-semibold text-white rounded-md"
                >
                  {savingSponsor ? 'Salvando...' : 'Salvar patrocinador'}
                </button>
              </div>
            </form>
          )}

          {sponsorsError ? (
            <ErrorState
              title="Falha ao carregar patrocinadores"
              description={sponsorsError}
              onRetry={() => setReloadKey((k) => k + 1)}
            />
          ) : sponsors.length === 0 ? (
            <EmptyState
              title="Nenhum patrocinador cadastrado"
              description="Adicione parceiros oficiais para exibição na seção de patrocinadores do portal."
            />
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
              {sponsors.map((sp) => {
                const isActive = sp.active !== false;
                return (
                  <div
                    key={sp.id}
                    className="bg-[#15151A] border border-white/10 rounded-lg p-4 flex items-center justify-between gap-3"
                  >
                    <div className="min-w-0 space-y-0.5">
                      <p className="text-sm font-semibold text-white truncate">{sp.name}</p>
                      <p className="text-xs text-[#B4B4C0]">
                        <span className={isActive ? 'text-emerald-400 font-medium' : 'text-[#9292A0]'}>
                          {isActive ? 'Ativo no portal' : 'Inativo'}
                        </span>
                        {sp.tier ? ` · ${sp.tier}` : ''}
                      </p>
                      {sp.websiteUrl && isValidPublicHttpUrl(sp.websiteUrl) && (
                        <a
                          href={sp.websiteUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 text-[11px] text-[#9292A0] hover:text-white truncate max-w-full"
                        >
                          <Globe className="w-3 h-3 shrink-0" />
                          <span className="truncate">{sp.websiteUrl}</span>
                        </a>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={() => void handleToggleSponsorActive(sp)}
                      className="px-3 min-h-[36px] bg-[#0D0D10] hover:bg-[#202027] border border-white/10 rounded-md text-xs font-semibold text-[#E4E4E7] shrink-0"
                    >
                      {isActive ? 'Ocultar' : 'Ativar'}
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* ABA 4: CONQUISTAS */}
      {activeTab === 'achievements' && (
        <div className="space-y-4">
          {showAchievementForm && (
            <form
              onSubmit={handleAddAchievement}
              className="bg-[#15151A] border border-white/15 rounded-lg p-5 space-y-4"
            >
              <div className="flex items-center justify-between gap-2 border-b border-white/10 pb-3">
                <h2 className="text-base font-bold text-white flex items-center gap-2">
                  <Trophy className="w-4 h-4 text-[#EF3340]" /> Nova conquista do clube
                </h2>
                <button
                  type="button"
                  onClick={() => setShowAchievementForm(false)}
                  aria-label="Fechar formulário de conquista"
                  className="p-1.5 text-[#B4B4C0] hover:text-white"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                <label className="block space-y-1.5">
                  <span className="text-xs font-medium text-[#E4E4E7]">Título da conquista</span>
                  <input
                    type="text"
                    required
                    minLength={2}
                    maxLength={100}
                    value={achTitle}
                    onChange={(e) => setAchTitle(e.target.value)}
                    placeholder="Ex.: Campeão Copa NXF Split 1"
                    className="w-full min-h-[42px] bg-[#0D0D10] border border-white/15 rounded-md px-3 text-sm text-white"
                  />
                </label>
                <label className="block space-y-1.5">
                  <span className="text-xs font-medium text-[#E4E4E7]">Colocação</span>
                  <input
                    type="text"
                    required
                    minLength={1}
                    maxLength={30}
                    value={achPlacement}
                    onChange={(e) => setAchPlacement(e.target.value)}
                    placeholder="Ex.: 1º Lugar, Top 4"
                    className="w-full min-h-[42px] bg-[#0D0D10] border border-white/15 rounded-md px-3 text-sm text-white"
                  />
                </label>
                <label className="block space-y-1.5">
                  <span className="text-xs font-medium text-[#E4E4E7]">Campeonato (opcional)</span>
                  <input
                    type="text"
                    maxLength={100}
                    value={achTournament}
                    onChange={(e) => setAchTournament(e.target.value)}
                    placeholder="Ex.: Liga Brasileira Brawl"
                    className="w-full min-h-[42px] bg-[#0D0D10] border border-white/15 rounded-md px-3 text-sm text-white"
                  />
                </label>
                <label className="block space-y-1.5">
                  <span className="text-xs font-medium text-[#E4E4E7]">Data</span>
                  <input
                    type="date"
                    required
                    value={achDate}
                    onChange={(e) => setAchDate(e.target.value)}
                    className="w-full min-h-[42px] bg-[#0D0D10] border border-white/15 rounded-md px-3 text-xs text-white"
                  />
                </label>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                <label className="inline-flex items-center gap-2 text-xs text-[#E4E4E7] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={achIsPublic}
                    onChange={(e) => setAchIsPublic(e.target.checked)}
                    className="accent-[#DC172B] w-4 h-4"
                  />
                  Exibir no portal público (/sobre e Home)
                </label>
                <button
                  type="submit"
                  disabled={savingAchievement}
                  className="px-4 min-h-[40px] bg-[#DC172B] hover:bg-[#EF3340] disabled:opacity-50 text-xs font-semibold text-white rounded-md"
                >
                  {savingAchievement ? 'Salvando...' : 'Salvar conquista'}
                </button>
              </div>
            </form>
          )}

          {achievementsError ? (
            <ErrorState
              title="Falha ao carregar conquistas"
              description={achievementsError}
              onRetry={() => setReloadKey((k) => k + 1)}
            />
          ) : achievements.length === 0 ? (
            <EmptyState
              title="Nenhuma conquista registrada"
              description="Cadastre títulos, pódios e marcos competitivos da NXF para exibição institucional."
            />
          ) : (
            <div className="bg-[#15151A] border border-white/10 rounded-lg divide-y divide-white/8">
              {achievements.map((ach) => (
                <div
                  key={ach.id}
                  className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                >
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-2 text-xs">
                      <span className="font-mono-tabular font-semibold text-[#EF3340]">
                        {ach.placement}
                      </span>
                      <span className="text-[#9292A0]">·</span>
                      <span
                        className={
                          ach.isPublic
                            ? 'text-emerald-400 font-medium'
                            : 'text-[#9292A0]'
                        }
                      >
                        {ach.isPublic ? 'Pública' : 'Interna'}
                      </span>
                      <span className="text-[#9292A0]">·</span>
                      <span className="font-mono-tabular text-[#B4B4C0]">
                        {formatFirestoreDate(ach.achievedAt)}
                      </span>
                    </div>
                    <h3 className="text-sm font-bold text-white">{ach.title}</h3>
                    {ach.tournamentName && (
                      <p className="text-xs text-[#B4B4C0]">{ach.tournamentName}</p>
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleToggleAchievementPublic(ach)}
                    className="self-start sm:self-auto px-3 min-h-[38px] bg-[#0D0D10] hover:bg-[#202027] border border-white/10 rounded-md text-xs font-semibold text-[#E4E4E7] shrink-0"
                  >
                    {ach.isPublic ? 'Tornar interna' : 'Publicar'}
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
