import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { ExternalLink, KeyRound, Save, Trash2, Upload } from 'lucide-react';
import { doc, serverTimestamp, updateDoc } from 'firebase/firestore';
import { db } from '../../lib/firebase';
import { apiFetch, compressImageToDataUrl } from '../../lib/apiClient';
import {
  extractManagedMediaId,
  resolveProfileAvatarUrl,
} from '../../lib/profileMedia';
import { useAuth } from '../../context/AuthContext';
import { SafeImage } from '../../components/common/BrandMark';
import { AdminFeedbackBanner, AdminPageHeader } from '../../components/common/AdminUi';
import { isAdminOnlyProfile } from '../../lib/memberEligibility';
import { BLUEPRINT_LIMITS, type ProfileLayout } from '../../types/nxf';

const MAX_PROFILE_IMAGE_BYTES = 5 * 1024 * 1024;

function normalizeSocialLink(network: string, raw: string): string {
  const trimmed = raw.trim().slice(0, 200);
  if (!trimmed) return '';
  if (network === 'discord') return trimmed;
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  if (/^[a-z0-9.-]+\.[a-z]{2,}(\/|$)/i.test(trimmed)) {
    return `https://${trimmed}`;
  }
  return trimmed;
}

export function ProfileSettingsPage() {
  const { firebaseUser, userDoc, publicProfile, capabilities, changePassword } = useAuth();

  const [fullName, setFullName] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [brawlTag, setBrawlTag] = useState('');
  const [bio, setBio] = useState('');
  const [avatarUrl, setAvatarUrl] = useState('');
  const [hadLegacyExternalAvatar, setHadLegacyExternalAvatar] = useState(false);
  const [layout, setLayout] = useState<ProfileLayout>('classic');
  const [showInEntrySelector, setShowInEntrySelector] = useState(true);
  const [socialLinks, setSocialLinks] = useState({
    twitter: '',
    instagram: '',
    youtube: '',
    twitch: '',
    discord: '',
  });

  const [saving, setSaving] = useState(false);
  const [uploadingAvatar, setUploadingAvatar] = useState(false);
  const [statusMsg, setStatusMsg] = useState('');
  const [errorMsg, setErrorMsg] = useState('');

  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [changingPass, setChangingPass] = useState(false);

  useEffect(() => {
    setFullName(userDoc?.fullName || '');
    setDisplayName(userDoc?.displayName || firebaseUser?.displayName || '');
    setBrawlTag(publicProfile?.brawlTag || userDoc?.brawlTag || '');
    setBio(publicProfile?.bio || '');

    const rawAvatar = String(publicProfile?.avatarUrl || '').trim();
    const managedAvatar = resolveProfileAvatarUrl(rawAvatar);
    setAvatarUrl(managedAvatar || '');
    setHadLegacyExternalAvatar(Boolean(rawAvatar) && !managedAvatar);

    setLayout(publicProfile?.layout || 'classic');
    setShowInEntrySelector(publicProfile?.showInEntrySelector ?? true);
    setSocialLinks({
      twitter: publicProfile?.socialLinks?.twitter || '',
      instagram: publicProfile?.socialLinks?.instagram || '',
      youtube: publicProfile?.socialLinks?.youtube || '',
      twitch: publicProfile?.socialLinks?.twitch || '',
      discord: publicProfile?.socialLinks?.discord || '',
    });
  }, [userDoc, publicProfile, firebaseUser]);

  const handleAvatarUpload = async (file: File | undefined) => {
    if (!file || !firebaseUser) return;
    setErrorMsg('');
    setStatusMsg('');
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) {
      setErrorMsg('Envie apenas imagens JPG, PNG ou WebP.');
      return;
    }
    if (file.size > MAX_PROFILE_IMAGE_BYTES) {
      setErrorMsg('A imagem deve ter no máximo 5 MB antes da otimização.');
      return;
    }

    setUploadingAvatar(true);
    try {
      const dataUrl = await compressImageToDataUrl(file, 720, 420 * 1024);
      const previousManagedUrl = resolveProfileAvatarUrl(avatarUrl);
      const res = await apiFetch<{ url: string }>('/api/uploads/profile', {
        method: 'POST',
        body: {
          dataUrl,
          fileName: file.name.slice(0, 80),
          kind: 'avatar',
          replaceMediaUrl: previousManagedUrl || undefined,
        },
      });
      setAvatarUrl(res.url);
      setHadLegacyExternalAvatar(false);
      if (publicProfile) {
        await updateDoc(doc(db, 'publicProfiles', firebaseUser.uid), {
          avatarUrl: res.url.slice(0, BLUEPRINT_LIMITS.URL_MAX),
          updatedAt: serverTimestamp(),
        });
      }
      setStatusMsg('Foto de perfil otimizada e salva com sucesso.');
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? `Falha no envio da foto: ${err.message}`
          : 'Erro ao enviar arquivo.'
      );
    } finally {
      setUploadingAvatar(false);
    }
  };

  const handleRemoveAvatar = async () => {
    if (!firebaseUser) return;
    setErrorMsg('');
    setStatusMsg('');
    setUploadingAvatar(true);
    try {
      const mediaId = extractManagedMediaId(avatarUrl);
      if (mediaId) {
        await apiFetch(`/api/media/${mediaId}`, { method: 'DELETE' }).catch(() => undefined);
      }
      if (publicProfile) {
        await updateDoc(doc(db, 'publicProfiles', firebaseUser.uid), {
          avatarUrl: '',
          updatedAt: serverTimestamp(),
        });
      }
      setAvatarUrl('');
      setHadLegacyExternalAvatar(false);
      setStatusMsg('Foto de perfil removida. O avatar padrão está ativo.');
    } catch (err) {
      console.error('Erro ao remover foto de perfil:', err);
      setErrorMsg('Não foi possível remover a foto de perfil.');
    } finally {
      setUploadingAvatar(false);
    }
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!firebaseUser) return;

    setSaving(true);
    setErrorMsg('');
    setStatusMsg('');

    const cleanTag = brawlTag.trim().toUpperCase().slice(0, BLUEPRINT_LIMITS.BRAWL_TAG_MAX);
    const cleanFullName = fullName.trim().slice(0, BLUEPRINT_LIMITS.FULL_NAME_MAX);
    const cleanName = displayName.trim().slice(0, BLUEPRINT_LIMITS.DISPLAY_NAME_MAX);
    const managedAvatar = resolveProfileAvatarUrl(avatarUrl) || '';

    const normalizedSocials = {
      twitter: normalizeSocialLink('twitter', socialLinks.twitter),
      instagram: normalizeSocialLink('instagram', socialLinks.instagram),
      youtube: normalizeSocialLink('youtube', socialLinks.youtube),
      twitch: normalizeSocialLink('twitch', socialLinks.twitch),
      discord: normalizeSocialLink('discord', socialLinks.discord),
    };

    try {
      await updateDoc(doc(db, 'users', firebaseUser.uid), {
        fullName: cleanFullName,
        displayName: cleanName,
        brawlTag: cleanTag,
        brawlTagStatus: !cleanTag
          ? 'none'
          : cleanTag !== userDoc?.brawlTag
            ? 'pending'
            : userDoc?.brawlTagStatus || 'none',
        updatedAt: serverTimestamp(),
      });

      if (publicProfile) {
        const tagChanged = cleanTag !== (publicProfile.brawlTag || '');
        // Preserva documentos antigos sem alterar ou apagar eventuais campos legados de bannerUrl
        await updateDoc(doc(db, 'publicProfiles', firebaseUser.uid), {
          avatarUrl: managedAvatar.slice(0, BLUEPRINT_LIMITS.URL_MAX),
          bio: bio.trim().slice(0, BLUEPRINT_LIMITS.BIO_MAX),
          layout,
          showInEntrySelector,
          brawlTag: cleanTag,
          ...(tagChanged ? { brawlTagApproved: false } : {}),
          socialLinks: normalizedSocials,
          updatedAt: serverTimestamp(),
        });
      }

      setSocialLinks(normalizedSocials);
      setStatusMsg('Configurações salvas com sucesso.');
    } catch (err) {
      console.error('Erro ao salvar perfil:', err);
      setErrorMsg(
        err instanceof Error
          ? `Não foi possível salvar as configurações: ${err.message}`
          : 'Não foi possível salvar as configurações do perfil.'
      );
    } finally {
      setSaving(false);
    }
  };

  const handlePasswordChange = async (e: React.FormEvent) => {
    e.preventDefault();
    setChangingPass(true);
    setStatusMsg('');
    setErrorMsg('');
    try {
      await changePassword(currentPassword, newPassword);
      setCurrentPassword('');
      setNewPassword('');
      setStatusMsg('Senha da conta alterada com sucesso.');
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : 'Não foi possível alterar a senha. Verifique a senha atual.'
      );
    } finally {
      setChangingPass(false);
    }
  };

  const activeManagedAvatar = resolveProfileAvatarUrl(avatarUrl);
  const adminOnlyAccount = userDoc ? isAdminOnlyProfile(userDoc) : false;

  return (
    <div className="max-w-3xl space-y-6">
      <AdminPageHeader
        groupLabel="Conta"
        title="Meu Perfil"
        description="Atualize sua foto pelo dispositivo, biografia e redes sociais mantendo a identidade visual da NXF."
        actions={
          publicProfile ? (
            <Link
              to={`/membro/${firebaseUser?.uid}`}
              className="inline-flex items-center gap-1.5 px-3.5 min-h-[44px] sm:min-h-[40px] bg-[#15151A] border border-white/12 rounded-md text-xs font-semibold text-white hover:bg-[#202027] shrink-0 transition-colors"
            >
              Ver perfil público
              <ExternalLink className="w-3.5 h-3.5 text-[#EF3340]" />
            </Link>
          ) : null
        }
      />

      <AdminFeedbackBanner
        tone="success"
        message={statusMsg}
        onDismiss={() => setStatusMsg('')}
      />
      <AdminFeedbackBanner
        tone="error"
        message={errorMsg}
        onDismiss={() => setErrorMsg('')}
      />

      <form
        onSubmit={handleSave}
        className="space-y-6 bg-[#15151A] border border-white/10 rounded-lg p-5 sm:p-6"
      >
        {publicProfile && (
          <div className="bg-[#0D0D10] border border-white/10 rounded-md p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="flex items-center gap-4 min-w-0">
              <SafeImage
                src={activeManagedAvatar || undefined}
                alt={displayName || 'Avatar'}
                className="w-20 h-20 rounded-xl object-cover border border-white/14 bg-[#15151A] shrink-0"
                fallbackLabel={displayName || 'NXF'}
              />
              <div className="space-y-1 min-w-0">
                <p className="text-sm font-semibold text-white">Foto de perfil</p>
                <p className="text-xs text-[#B4B4C0]">
                  Envie uma imagem diretamente do seu dispositivo (JPG, PNG ou WebP · até 5 MB).
                </p>
                {hadLegacyExternalAvatar && (
                  <p className="text-xs text-amber-300">
                    Links externos antigos não são mais exibidos; o avatar padrão está ativo até você enviar uma foto do dispositivo.
                  </p>
                )}
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <label className="inline-flex items-center gap-1.5 px-3.5 min-h-[44px] sm:min-h-[40px] bg-[#202027] hover:bg-[#2B2B35] border border-white/12 rounded-md text-xs font-semibold text-white cursor-pointer transition-colors">
                <Upload className="w-3.5 h-3.5 text-[#EF3340]" />
                {uploadingAvatar
                  ? 'Otimizando...'
                  : activeManagedAvatar
                    ? 'Trocar foto'
                    : 'Enviar foto'}
                <input
                  type="file"
                  accept="image/jpeg,image/png,image/webp"
                  className="hidden"
                  disabled={uploadingAvatar}
                  onChange={(e) => {
                    void handleAvatarUpload(e.target.files?.[0]);
                    e.target.value = '';
                  }}
                />
              </label>
              {activeManagedAvatar && (
                <button
                  type="button"
                  onClick={() => void handleRemoveAvatar()}
                  className="inline-flex items-center gap-1.5 px-3 min-h-[44px] sm:min-h-[40px] bg-[#15151A] hover:bg-[#DC172B]/20 border border-white/12 rounded-md text-xs font-medium text-[#B4B4C0] hover:text-white transition-colors"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  Remover
                </button>
              )}
            </div>
          </div>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <div className="space-y-1.5">
            <label className="block text-xs font-medium text-[#D4D4D8]">
              Nome completo (privado)
            </label>
            <input
              type="text"
              required
              minLength={2}
              maxLength={BLUEPRINT_LIMITS.FULL_NAME_MAX}
              value={fullName}
              onChange={(e) => setFullName(e.target.value)}
              className="w-full min-h-[42px] bg-[#0D0D10] border border-white/14 rounded-md px-3 py-2 text-sm text-white focus:border-[#DC172B] focus:outline-none"
            />
          </div>

          <div className="space-y-1.5">
            <label className="block text-xs font-medium text-[#D4D4D8]">
              Nick da conta
            </label>
            <input
              type="text"
              required
              minLength={2}
              maxLength={BLUEPRINT_LIMITS.DISPLAY_NAME_MAX}
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
              className="w-full min-h-[42px] bg-[#0D0D10] border border-white/14 rounded-md px-3 py-2 text-sm text-white focus:border-[#DC172B] focus:outline-none"
            />
          </div>

          <div className="space-y-1.5">
            <label className="block text-xs font-medium text-[#D4D4D8]">
              {adminOnlyAccount
                ? 'Tag Brawl Stars (opcional · perfil admin)'
                : 'Code da conta / Tag Brawl Stars'}
            </label>
            <input
              type="text"
              maxLength={BLUEPRINT_LIMITS.BRAWL_TAG_MAX}
              value={brawlTag}
              onChange={(e) => setBrawlTag(e.target.value.toUpperCase())}
              placeholder="#ABC123"
              className="w-full min-h-[42px] bg-[#0D0D10] border border-white/14 rounded-md px-3 py-2 text-sm font-mono-tabular uppercase text-white placeholder:text-[#9292A0] focus:border-[#DC172B] focus:outline-none"
            />
            <p className="text-xs text-[#9292A0] font-mono-tabular">
              {adminOnlyAccount
                ? `Code: ${userDoc?.code || '—'} · Fora da sincronização de jogadores`
                : `Code: ${userDoc?.code || '—'} · Status Tag: ${userDoc?.brawlTagStatus || 'none'}`}
            </p>
          </div>
        </div>

        {publicProfile ? (
          <>
            <div className="space-y-1.5">
              <label className="block text-xs font-medium text-[#D4D4D8]">
                Biografia pública ({bio.length}/{BLUEPRINT_LIMITS.BIO_MAX})
              </label>
              <textarea
                rows={3}
                maxLength={BLUEPRINT_LIMITS.BIO_MAX}
                value={bio}
                onChange={(e) => setBio(e.target.value)}
                placeholder="Fale sobre sua função em jogo, história competitiva e objetivos na NXF..."
                className="w-full bg-[#0D0D10] border border-white/14 rounded-md px-3 py-2 text-sm text-white placeholder:text-[#9292A0] focus:border-[#DC172B] focus:outline-none"
              />
            </div>

            <div className="space-y-2">
              <label className="block text-xs font-medium text-[#D4D4D8]">
                Estilo de exibição do perfil público
              </label>
              <div className="grid grid-cols-3 gap-2.5 sm:gap-3">
                {(
                  [
                    { id: 'classic', label: 'Clássico' },
                    { id: 'competitive', label: 'Competitivo' },
                    { id: 'minimal', label: 'Minimalista' },
                  ] as const
                ).map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setLayout(item.id)}
                    className={`min-h-[42px] py-2 px-3 rounded-md border text-xs font-semibold transition-colors ${
                      layout === item.id
                        ? 'bg-[#DC172B] border-[#DC172B] text-white'
                        : 'bg-[#0D0D10] border-white/12 text-[#B4B4C0] hover:text-white'
                    }`}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="space-y-3 pt-3 border-t border-white/10">
              <div>
                <p className="text-xs font-semibold text-white">Redes sociais</p>
                <p className="text-xs text-[#9292A0]">
                  Informe links completos (https://...) para exibir botões clicáveis no seu perfil público.
                </p>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {(['instagram', 'twitter', 'youtube', 'twitch', 'discord'] as const).map(
                  (net) => (
                    <div key={net} className="space-y-1">
                      <label className="block text-xs font-medium text-[#B4B4C0] capitalize">
                        {net}
                      </label>
                      <input
                        type="text"
                        maxLength={200}
                        value={socialLinks[net]}
                        onChange={(e) =>
                          setSocialLinks((prev) => ({ ...prev, [net]: e.target.value }))
                        }
                        placeholder={
                          net === 'discord'
                            ? 'https://discord.gg/... ou usuário'
                            : `https://${net}.com/seu-perfil`
                        }
                        className="w-full min-h-[42px] bg-[#0D0D10] border border-white/14 rounded-md px-3 py-1.5 text-xs text-white placeholder:text-[#9292A0] focus:border-[#DC172B] focus:outline-none"
                      />
                    </div>
                  )
                )}
              </div>
            </div>

            <label className="flex items-center gap-2.5 text-xs text-white pt-2 cursor-pointer">
              <input
                type="checkbox"
                checked={showInEntrySelector}
                onChange={(e) => setShowInEntrySelector(e.target.checked)}
                className="accent-[#DC172B] w-4 h-4"
              />
              Exibir meu perfil oficial na grade visual da página Entrar
            </label>
          </>
        ) : (
          <div className="p-4 rounded-md bg-[#0D0D10] border border-white/10 text-xs text-[#B4B4C0]">
            {capabilities.isOfficialMember
              ? 'Seu perfil público oficial ainda está sendo preparado pela administração no NXF System.'
              : 'Contas básicas de candidatos não possuem vitrine pública nem aparecem no seletor de entrada até receberem vínculo oficial por convite.'}
          </div>
        )}

        <div className="pt-2 flex justify-end">
          <button
            type="submit"
            disabled={saving || uploadingAvatar}
            className="inline-flex items-center gap-2 px-5 min-h-[44px] sm:min-h-[40px] bg-[#DC172B] hover:bg-[#EF3340] disabled:opacity-50 text-white text-xs font-semibold rounded-md transition-colors"
          >
            <Save className="w-4 h-4" />
            {saving ? 'Salvando...' : 'Salvar alterações'}
          </button>
        </div>
      </form>

      <form
        onSubmit={handlePasswordChange}
        className="space-y-4 bg-[#15151A] border border-white/10 rounded-lg p-5 sm:p-6"
      >
        <h2 className="text-base font-bold text-white flex items-center gap-2 border-b border-white/10 pb-3">
          <KeyRound className="w-4 h-4 text-[#EF3340]" /> Alterar Senha de Acesso
        </h2>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div className="space-y-1.5">
            <label className="block text-xs font-medium text-[#D4D4D8]">Senha atual</label>
            <input
              type="password"
              required
              minLength={6}
              value={currentPassword}
              onChange={(e) => setCurrentPassword(e.target.value)}
              className="w-full min-h-[42px] bg-[#0D0D10] border border-white/14 rounded-md px-3 py-2 text-sm text-white focus:border-[#DC172B] focus:outline-none"
            />
          </div>
          <div className="space-y-1.5">
            <label className="block text-xs font-medium text-[#D4D4D8]">
              Nova senha (mínimo 6 caracteres)
            </label>
            <input
              type="password"
              required
              minLength={6}
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              className="w-full min-h-[42px] bg-[#0D0D10] border border-white/14 rounded-md px-3 py-2 text-sm text-white focus:border-[#DC172B] focus:outline-none"
            />
          </div>
        </div>
        <div className="flex justify-end">
          <button
            type="submit"
            disabled={changingPass}
            className="px-4 min-h-[44px] sm:min-h-[40px] bg-[#202027] hover:bg-[#2B2B35] border border-white/12 disabled:opacity-50 text-xs font-semibold text-white rounded-md transition-colors"
          >
            {changingPass ? 'Atualizando...' : 'Atualizar senha'}
          </button>
        </div>
      </form>
    </div>
  );
}
