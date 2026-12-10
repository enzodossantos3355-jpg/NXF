import React, { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  Bell,
  CheckCheck,
  KeyRound,
  LogOut,
  MailCheck,
  Save,
  Send,
  Shield,
  User,
} from 'lucide-react';
import {
  collection,
  doc,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  updateDoc,
  where,
} from 'firebase/firestore';
import { db } from '../../lib/firebase';
import { apiFetch } from '../../lib/apiClient';
import { useAuth } from '../../context/AuthContext';
import { formatFirestoreDate, ROLE_LABELS } from '../../lib/permissions';
import { AdminFeedbackBanner } from '../../components/common/AdminUi';
import { EmptyState, ErrorState, LoadingSkeleton } from '../../components/common/StateViews';
import {
  BLUEPRINT_LIMITS,
  type Application,
  type NotificationItem,
  type Team,
  type UserRole,
  type Vacancy,
} from '../../types/nxf';

const STAGE_LABELS: Record<Application['stage'], string> = {
  recebida: 'Recebida',
  em_analise: 'Em análise',
  em_teste: 'Em teste',
  aprovada: 'Aprovada',
  rejeitada: 'Não selecionada',
};

interface PendingInvitationItem {
  id: string;
  targetCode: string;
  assignedRoles: UserRole[];
  teamId?: string;
  roleInTeam?: string;
  expiresAtIso?: string | null;
}

export function CandidatePortalPage() {
  const { firebaseUser, userDoc, capabilities, changePassword, refreshClaims, signOut } =
    useAuth();
  const navigate = useNavigate();

  const [applications, setApplications] = useState<Application[]>([]);
  const [notifications, setNotifications] = useState<NotificationItem[]>([]);
  const [vacanciesMap, setVacanciesMap] = useState<Record<string, Vacancy>>({});
  const [teamsMap, setTeamsMap] = useState<Record<string, Team>>({});
  const [pendingInvitations, setPendingInvitations] = useState<PendingInvitationItem[]>([]);
  const [loadingApps, setLoadingApps] = useState(true);
  const [loadingNotifs, setLoadingNotifs] = useState(true);
  const [appsError, setAppsError] = useState('');
  const [notifsError, setNotifsError] = useState('');
  const [reloadKey, setReloadKey] = useState(0);

  const [acceptingInvId, setAcceptingInvId] = useState<string | null>(null);
  const [markingNotifId, setMarkingNotifId] = useState<string | null>(null);
  const [markingAllRead, setMarkingAllRead] = useState(false);

  const [fullName, setFullName] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [brawlTag, setBrawlTag] = useState('');
  const [savingProfile, setSavingProfile] = useState(false);

  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [savingPassword, setSavingPassword] = useState(false);

  const [feedback, setFeedback] = useState('');
  const [errorMsg, setErrorMsg] = useState('');

  useEffect(() => {
    setFullName(userDoc?.fullName || '');
    setDisplayName(userDoc?.displayName || firebaseUser?.displayName || '');
    setBrawlTag(userDoc?.brawlTag || userDoc?.code || '');
  }, [userDoc, firebaseUser]);

  const loadPendingInvitations = async () => {
    try {
      const res = await apiFetch<{ invitations: PendingInvitationItem[] }>(
        '/api/invitations/mine'
      );
      setPendingInvitations(res.invitations || []);
    } catch {
      setPendingInvitations([]);
    }
  };

  useEffect(() => {
    if (!firebaseUser) return;
    setLoadingApps(true);
    setLoadingNotifs(true);
    setAppsError('');
    setNotifsError('');
    void loadPendingInvitations();

    const u1 = onSnapshot(
      query(collection(db, 'applications'), where('applicantUid', '==', firebaseUser.uid)),
      (s) => {
        setApplications(
          s.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<Application, 'id'>) }))
        );
        setLoadingApps(false);
      },
      (err) => {
        setAppsError(err.message || 'Não foi possível carregar suas candidaturas.');
        setLoadingApps(false);
      }
    );

    const u2 = onSnapshot(
      query(
        collection(db, 'notifications'),
        where('recipientUid', '==', firebaseUser.uid),
        orderBy('createdAt', 'desc')
      ),
      (s) => {
        setNotifications(
          s.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<NotificationItem, 'id'>) }))
        );
        setLoadingNotifs(false);
      },
      (err) => {
        setNotifsError(err.message || 'Não foi possível carregar seus avisos.');
        setLoadingNotifs(false);
      }
    );

    const u3 = onSnapshot(
      query(collection(db, 'vacancies'), where('status', '==', 'open')),
      (s) => {
        const map: Record<string, Vacancy> = {};
        s.docs.forEach((d) => {
          map[d.id] = { id: d.id, ...(d.data() as Omit<Vacancy, 'id'>) };
        });
        setVacanciesMap(map);
      },
      () => {}
    );

    const u4 = onSnapshot(
      query(collection(db, 'teams'), where('isPublic', '==', true)),
      (s) => {
        const map: Record<string, Team> = {};
        s.docs.forEach((d) => {
          map[d.id] = { id: d.id, ...(d.data() as Omit<Team, 'id'>) };
        });
        setTeamsMap(map);
      },
      () => {}
    );

    return () => {
      u1();
      u2();
      u3();
      u4();
    };
  }, [firebaseUser, reloadKey]);

  const unreadNotifications = useMemo(
    () => notifications.filter((n) => !n.read),
    [notifications]
  );

  const handleMarkNotificationRead = async (notifId: string) => {
    setMarkingNotifId(notifId);
    setErrorMsg('');
    try {
      await updateDoc(doc(db, 'notifications', notifId), { read: true });
    } catch {
      setErrorMsg('Não foi possível marcar o aviso como lido.');
    } finally {
      setMarkingNotifId(null);
    }
  };

  const handleMarkAllRead = async () => {
    if (unreadNotifications.length === 0) return;
    setMarkingAllRead(true);
    setErrorMsg('');
    try {
      await Promise.all(
        unreadNotifications.map((n) => updateDoc(doc(db, 'notifications', n.id), { read: true }))
      );
      setFeedback('Todos os avisos foram marcados como lidos.');
    } catch {
      setErrorMsg('Não foi possível atualizar todos os avisos.');
    } finally {
      setMarkingAllRead(false);
    }
  };

  const handleAcceptInvitation = async (inv: PendingInvitationItem) => {
    setAcceptingInvId(inv.id);
    setErrorMsg('');
    setFeedback('');
    try {
      await apiFetch(`/api/invitations/${inv.id}/accept`, {
        method: 'POST',
      });
      await refreshClaims();
      await loadPendingInvitations();
      setFeedback('Convite oficial aceito com sucesso. Acesso ao painel liberado.');
      navigate('/painel');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Falha ao aceitar convite.');
    } finally {
      setAcceptingInvId(null);
    }
  };

  const handleSaveData = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!firebaseUser) return;
    setSavingProfile(true);
    setFeedback('');
    setErrorMsg('');

    const cleanFull = fullName.trim().slice(0, BLUEPRINT_LIMITS.FULL_NAME_MAX);
    const cleanNick = displayName.trim().slice(0, BLUEPRINT_LIMITS.DISPLAY_NAME_MAX);
    const cleanTag = brawlTag.trim().toUpperCase().slice(0, BLUEPRINT_LIMITS.BRAWL_TAG_MAX);

    try {
      await updateDoc(doc(db, 'users', firebaseUser.uid), {
        fullName: cleanFull,
        displayName: cleanNick,
        brawlTag: cleanTag,
        brawlTagStatus: !cleanTag
          ? 'none'
          : cleanTag !== userDoc?.brawlTag
            ? 'pending'
            : userDoc?.brawlTagStatus || 'none',
        updatedAt: serverTimestamp(),
      });
      setFeedback('Dados da conta atualizados com sucesso.');
    } catch (err) {
      console.error('Erro ao atualizar dados da conta:', err);
      setErrorMsg('Não foi possível salvar os dados da conta.');
    } finally {
      setSavingProfile(false);
    }
  };

  const handlePasswordUpdate = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingPassword(true);
    setFeedback('');
    setErrorMsg('');
    try {
      await changePassword(currentPassword, newPassword);
      setCurrentPassword('');
      setNewPassword('');
      setFeedback('Senha atualizada com sucesso.');
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : 'Não foi possível alterar a senha. Verifique a senha atual.'
      );
    } finally {
      setSavingPassword(false);
    }
  };

  const handleSignOut = async () => {
    await signOut();
    navigate('/');
  };

  return (
    <div className="max-w-5xl mx-auto px-4 sm:px-6 py-10 space-y-8">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-white/10 pb-6">
        <div className="space-y-1.5">
          <p className="text-xs font-semibold text-[#EF3340] uppercase tracking-wider">
            Conta Básica · Candidato e Visitante
          </p>
          <h1 className="font-display text-3xl sm:text-5xl font-bold text-white leading-tight">
            Minha Conta
          </h1>
          <p className="text-sm text-[#B4B4C0]">
            Acompanhe suas inscrições no recrutamento, convites oficiais pendentes, dados cadastrais e senha.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {capabilities.isOfficialMember && (
            <Link
              to="/painel"
              className="inline-flex items-center gap-1.5 px-4 min-h-[42px] bg-[#DC172B] hover:bg-[#EF3340] text-white text-xs font-semibold rounded-md transition-colors"
            >
              <Shield className="w-3.5 h-3.5" />
              Acessar painel da organização
            </Link>
          )}
          <Link
            to="/recrutamento"
            className="inline-flex items-center gap-1.5 px-4 min-h-[42px] bg-[#202027] hover:bg-[#2B2B35] border border-white/12 text-xs font-semibold text-white rounded-md transition-colors"
          >
            <Send className="w-3.5 h-3.5" />
            Ver vagas abertas
          </Link>
          <button
            type="button"
            onClick={() => void handleSignOut()}
            className="inline-flex items-center gap-1.5 px-4 min-h-[42px] bg-[#15151A] hover:bg-[#202027] border border-white/12 text-xs font-medium text-[#EF3340] rounded-md transition-colors"
          >
            <LogOut className="w-3.5 h-3.5" />
            Sair
          </button>
        </div>
      </div>

      {feedback && (
        <AdminFeedbackBanner
          tone="success"
          message={feedback}
          onDismiss={() => setFeedback('')}
        />
      )}
      {errorMsg && (
        <AdminFeedbackBanner
          tone="error"
          message={errorMsg}
          onDismiss={() => setErrorMsg('')}
        />
      )}

      {/* Convites Oficiais Pendentes */}
      {pendingInvitations.length > 0 && (
        <section className="bg-[#15151A] border border-[#DC172B] rounded-lg p-5 space-y-3">
          <h2 className="text-base font-bold text-white flex items-center gap-2">
            <MailCheck className="w-4 h-4 text-[#EF3340]" /> Convite Oficial Pendente para{' '}
            {userDoc?.code}
          </h2>
          <div className="space-y-2.5">
            {pendingInvitations.map((inv) => {
              const teamLabel = inv.teamId
                ? teamsMap[inv.teamId]?.name || inv.teamId
                : null;
              return (
                <div
                  key={inv.id}
                  className="bg-[#0D0D10] border border-white/10 rounded-md p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                >
                  <div className="space-y-1 text-xs">
                    <p className="text-white font-semibold">
                      Cargos atribuídos:{' '}
                      {inv.assignedRoles.map((r) => ROLE_LABELS[r] || r).join(', ')}
                    </p>
                    <p className="text-[#B4B4C0]">
                      {teamLabel
                        ? `Equipe: ${teamLabel} (${inv.roleInTeam || 'membro'})`
                        : 'Sem vínculo de equipe inicial'}
                      {inv.expiresAtIso
                        ? ` · Válido até ${formatFirestoreDate(inv.expiresAtIso)}`
                        : ''}
                    </p>
                  </div>
                  <button
                    type="button"
                    disabled={acceptingInvId === inv.id}
                    onClick={() => void handleAcceptInvitation(inv)}
                    className="px-4 min-h-[42px] bg-[#DC172B] hover:bg-[#EF3340] disabled:opacity-50 text-white text-xs font-semibold rounded-md shrink-0"
                  >
                    {acceptingInvId === inv.id ? 'Confirmando...' : 'Aceitar convite oficial'}
                  </button>
                </div>
              );
            })}
          </div>
        </section>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Dados Cadastrais */}
        <form
          onSubmit={handleSaveData}
          className="bg-[#15151A] border border-white/10 rounded-lg p-6 space-y-4"
        >
          <div className="flex items-center justify-between border-b border-white/10 pb-3">
            <h2 className="text-base font-bold text-white flex items-center gap-2">
              <User className="w-4 h-4 text-[#EF3340]" /> Dados de Cadastro
            </h2>
            <span className="font-mono-tabular text-xs text-[#B4B4C0]">
              Code: <strong className="text-white">{userDoc?.code || '—'}</strong>
            </span>
          </div>

          <div className="space-y-1.5">
            <label className="block text-xs font-medium text-[#D4D4D8]">
              Nome completo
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
            <label className="block text-xs font-medium text-[#D4D4D8]">Nick</label>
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
              Tag Brawl Stars (opcional)
            </label>
            <input
              type="text"
              maxLength={BLUEPRINT_LIMITS.BRAWL_TAG_MAX}
              value={brawlTag}
              onChange={(e) => setBrawlTag(e.target.value.toUpperCase())}
              placeholder="#ABC123"
              className="w-full min-h-[42px] bg-[#0D0D10] border border-white/14 rounded-md px-3 py-2 text-sm font-mono-tabular uppercase text-white placeholder:text-[#9292A0] focus:border-[#DC172B] focus:outline-none"
            />
          </div>

          <button
            type="submit"
            disabled={savingProfile}
            className="inline-flex items-center gap-2 px-4 min-h-[42px] bg-[#DC172B] hover:bg-[#EF3340] disabled:opacity-50 text-xs font-semibold text-white rounded-md transition-colors"
          >
            <Save className="w-3.5 h-3.5" />
            {savingProfile ? 'Salvando...' : 'Salvar dados'}
          </button>
        </form>

        {/* Alterar Senha */}
        <form
          onSubmit={handlePasswordUpdate}
          className="bg-[#15151A] border border-white/10 rounded-lg p-6 space-y-4"
        >
          <div className="border-b border-white/10 pb-3">
            <h2 className="text-base font-bold text-white flex items-center gap-2">
              <KeyRound className="w-4 h-4 text-[#EF3340]" /> Segurança da Conta
            </h2>
          </div>

          <div className="space-y-1.5">
            <label className="block text-xs font-medium text-[#D4D4D8]">
              Senha atual
            </label>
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

          <button
            type="submit"
            disabled={savingPassword}
            className="px-4 min-h-[42px] bg-[#202027] hover:bg-[#2B2B35] border border-white/12 disabled:opacity-50 text-xs font-semibold text-white rounded-md transition-colors"
          >
            {savingPassword ? 'Atualizando...' : 'Alterar senha'}
          </button>
        </form>
      </div>

      {/* Minhas Candidaturas */}
      <section className="space-y-4">
        <h2 className="font-display text-2xl font-bold text-white">
          Minhas Candidaturas ({applications.length})
        </h2>
        {loadingApps ? (
          <LoadingSkeleton rows={2} />
        ) : appsError ? (
          <ErrorState
            title="Falha ao carregar candidaturas"
            description={appsError}
            onRetry={() => setReloadKey((k) => k + 1)}
          />
        ) : applications.length === 0 ? (
          <EmptyState
            title="Nenhuma candidatura enviada"
            description="Quando você se inscrever em uma seletiva na página de Recrutamento, o status em tempo real aparecerá aqui."
            action={
              <Link
                to="/recrutamento"
                className="inline-flex items-center px-4 min-h-[42px] bg-[#DC172B] hover:bg-[#EF3340] text-white text-xs font-semibold rounded-md"
              >
                Explorar vagas abertas
              </Link>
            }
          />
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {applications.map((app) => {
              const vacancy = vacanciesMap[app.vacancyId];
              const teamLabel =
                vacancy?.teamName || teamsMap[app.teamId]?.name || app.teamId;
              return (
                <div
                  key={app.id}
                  className="bg-[#15151A] border border-white/10 rounded-lg p-5 space-y-2"
                >
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <span className="font-mono-tabular text-[#B4B4C0]">
                      {app.brawlTag || userDoc?.code || 'Sem tag'}
                    </span>
                    <span
                      className={`font-semibold ${
                        app.stage === 'aprovada'
                          ? 'text-emerald-400'
                          : app.stage === 'rejeitada'
                            ? 'text-[#9292A0]'
                            : 'text-[#EF3340]'
                      }`}
                    >
                      {STAGE_LABELS[app.stage]}
                    </span>
                  </div>
                  <p className="text-sm font-bold text-white">
                    {vacancy?.title || app.applicantName}
                  </p>
                  <p className="text-xs text-[#B4B4C0]">
                    {teamLabel} · Candidato: {app.applicantName}
                  </p>
                  <p className="text-xs text-[#9292A0] font-mono-tabular">
                    Enviada em {formatFirestoreDate(app.createdAt)}
                  </p>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Avisos pessoais */}
      <section className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="font-display text-2xl font-bold text-white flex items-center gap-2">
            <Bell className="w-5 h-5 text-[#EF3340]" /> Avisos Recebidos ({notifications.length})
          </h2>
          {unreadNotifications.length > 0 && (
            <button
              type="button"
              disabled={markingAllRead}
              onClick={() => void handleMarkAllRead()}
              className="inline-flex items-center gap-1.5 px-3.5 min-h-[38px] bg-[#202027] hover:bg-[#2B2B35] border border-white/12 disabled:opacity-50 text-xs font-medium text-white rounded-md transition-colors"
            >
              <CheckCheck className="w-3.5 h-3.5 text-[#EF3340]" />
              {markingAllRead
                ? 'Atualizando...'
                : `Marcar todas como lidas (${unreadNotifications.length})`}
            </button>
          )}
        </div>
        {loadingNotifs ? (
          <LoadingSkeleton rows={2} />
        ) : notifsError ? (
          <ErrorState
            title="Falha ao carregar avisos"
            description={notifsError}
            onRetry={() => setReloadKey((k) => k + 1)}
          />
        ) : notifications.length === 0 ? (
          <EmptyState
            title="Nenhum aviso recebido"
            description="Atualizações sobre suas candidaturas ou comunicados diretos da organização aparecerão aqui."
          />
        ) : (
          <div className="space-y-2.5">
            {notifications.map((n) => (
              <div
                key={n.id}
                className={`p-4 rounded-lg border flex flex-col sm:flex-row sm:items-start justify-between gap-4 ${
                  n.read
                    ? 'bg-[#15151A] border-white/10'
                    : 'bg-[#15151A] border-[#DC172B]/55'
                }`}
              >
                <div className="space-y-1 min-w-0">
                  <p className="text-sm font-bold text-white">{n.title}</p>
                  <p className="text-xs text-[#D4D4D8] leading-relaxed">{n.body}</p>
                  <p className="text-xs font-mono-tabular text-[#9292A0]">
                    {formatFirestoreDate(n.createdAt)}
                  </p>
                </div>
                {!n.read && (
                  <button
                    type="button"
                    disabled={markingNotifId === n.id || markingAllRead}
                    onClick={() => void handleMarkNotificationRead(n.id)}
                    className="inline-flex items-center gap-1.5 px-3 min-h-[36px] bg-[#202027] hover:bg-[#2B2B35] border border-white/12 disabled:opacity-50 rounded-md text-xs font-medium text-white shrink-0 self-start"
                  >
                    <CheckCheck className="w-3.5 h-3.5 text-[#EF3340]" />
                    {markingNotifId === n.id ? 'Marcando...' : 'Marcar lida'}
                  </button>
                )}
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
