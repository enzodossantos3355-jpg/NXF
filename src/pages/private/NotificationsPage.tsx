import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Bell, CheckCheck, CheckSquare, Search, Send, Square, Users } from 'lucide-react';
import {
  collection,
  doc,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
} from 'firebase/firestore';
import { db } from '../../lib/firebase';
import { apiFetch } from '../../lib/apiClient';
import { useAuth } from '../../context/AuthContext';
import { formatFirestoreDate, ROLE_LABELS } from '../../lib/permissions';
import { EmptyState, ErrorState, LoadingSkeleton } from '../../components/common/StateViews';
import {
  AdminFeedbackBanner,
  AdminPageHeader,
  AdminTabs,
} from '../../components/common/AdminUi';
import type { NotificationItem, Team, UserRole } from '../../types/nxf';

interface EligibleRecipient {
  uid: string;
  displayName: string;
  fullName?: string;
  code?: string;
  roles: UserRole[];
  teamIds: string[];
  isAdminOnly: boolean;
}

interface DispatchReport {
  sentCount: number;
  duplicateSkippedCount: number;
  blockedCount: number;
}

type NotificationsTab = 'inbox' | 'compose';
type InboxFilter = 'all' | 'unread';

const CATEGORY_LABELS: Record<string, string> = {
  system: 'Comunicado geral',
  training: 'Treino',
  match: 'Partida',
  recruitment: 'Recrutamento',
  admin: 'Administração',
};

export function NotificationsPage() {
  const { firebaseUser, capabilities } = useAuth();
  const canSendNotices =
    capabilities.isAnyAdmin || capabilities.isManager || capabilities.isCoach;

  const [activeTab, setActiveTab] = useState<NotificationsTab>('inbox');
  const [inboxFilter, setInboxFilter] = useState<InboxFilter>('all');
  const [items, setItems] = useState<NotificationItem[]>([]);
  const [loadingInbox, setLoadingInbox] = useState(true);
  const [inboxError, setInboxError] = useState('');
  const [reloadKey, setReloadKey] = useState(0);
  const [markingId, setMarkingId] = useState<string | null>(null);
  const [markingAllRead, setMarkingAllRead] = useState(false);

  const [teams, setTeams] = useState<Team[]>([]);
  const [pushEnabled, setPushEnabled] = useState(false);

  // Destinatários elegíveis retornados pelo backend conforme cargo do remetente
  const [recipientsState, setRecipientsState] = useState<
    | { status: 'idle' }
    | { status: 'loading' }
    | { status: 'ready'; data: EligibleRecipient[] }
    | { status: 'error'; message: string }
  >({ status: 'idle' });

  const [recipientSearch, setRecipientSearch] = useState('');
  const [teamFilter, setTeamFilter] = useState('all');
  const [selectedUids, setSelectedUids] = useState<Set<string>>(new Set());

  const [category, setCategory] = useState<
    'system' | 'training' | 'match' | 'recruitment' | 'admin'
  >('system');
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [showPreviewConfirm, setShowPreviewConfirm] = useState(false);
  const [sending, setSending] = useState(false);
  const [lastReport, setLastReport] = useState<DispatchReport | null>(null);

  const [feedback, setFeedback] = useState('');
  const [errorMsg, setErrorMsg] = useState('');

  useEffect(() => {
    if (!firebaseUser) return;
    setLoadingInbox(true);
    setInboxError('');

    const u1 = onSnapshot(
      query(
        collection(db, 'notifications'),
        where('recipientUid', '==', firebaseUser.uid),
        orderBy('createdAt', 'desc')
      ),
      (s) => {
        setItems(
          s.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<NotificationItem, 'id'>) }))
        );
        setLoadingInbox(false);
      },
      (err) => {
        setInboxError(err.message || 'Não foi possível carregar seus avisos.');
        setLoadingInbox(false);
      }
    );

    const u2 = onSnapshot(
      doc(db, 'notificationPreferences', firebaseUser.uid),
      (s) => {
        if (s.exists()) {
          setPushEnabled(Boolean(s.data()?.pushEnabled));
        }
      },
      () => {}
    );

    const u3 = onSnapshot(
      collection(db, 'teams'),
      (s) => setTeams(s.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<Team, 'id'>) }))),
      () => {}
    );

    return () => {
      u1();
      u2();
      u3();
    };
  }, [firebaseUser, reloadKey]);

  const loadEligibleRecipients = useCallback(async () => {
    if (!firebaseUser || !canSendNotices) return;
    setRecipientsState({ status: 'loading' });
    try {
      const res = await apiFetch<{ recipients: EligibleRecipient[] }>(
        '/api/notifications/eligible-recipients'
      );
      setRecipientsState({ status: 'ready', data: res.recipients || [] });
    } catch (err) {
      setRecipientsState({
        status: 'error',
        message:
          err instanceof Error
            ? err.message
            : 'Não foi possível carregar os destinatários autorizados.',
      });
    }
  }, [canSendNotices, firebaseUser]);

  useEffect(() => {
    if (activeTab === 'compose' && canSendNotices && recipientsState.status === 'idle') {
      void loadEligibleRecipients();
    }
  }, [activeTab, canSendNotices, loadEligibleRecipients, recipientsState.status]);

  const teamNameById = useMemo(() => {
    const map = new Map<string, string>();
    teams.forEach((t) => map.set(t.id, t.name || t.id));
    return map;
  }, [teams]);

  const allEligible = useMemo(
    () => (recipientsState.status === 'ready' ? recipientsState.data : []),
    [recipientsState]
  );

  const eligibleTeams = useMemo(() => {
    const eligibleTeamIds = new Set<string>();
    allEligible.forEach((rec) => rec.teamIds.forEach((tid) => eligibleTeamIds.add(tid)));
    return teams.filter((t) => eligibleTeamIds.has(t.id));
  }, [allEligible, teams]);

  const hasActiveFilter = Boolean(recipientSearch.trim()) || teamFilter !== 'all';

  const filteredRecipients = useMemo(() => {
    const q = recipientSearch.trim().toLowerCase();
    return allEligible.filter((rec) => {
      if (teamFilter !== 'all' && !rec.teamIds.includes(teamFilter)) return false;
      if (!q) return true;
      return (
        rec.displayName.toLowerCase().includes(q) ||
        (rec.fullName || '').toLowerCase().includes(q) ||
        (rec.code || '').toLowerCase().includes(q) ||
        rec.roles.some((r) => (ROLE_LABELS[r] || r).toLowerCase().includes(q))
      );
    });
  }, [allEligible, recipientSearch, teamFilter]);

  const unreadItems = useMemo(() => items.filter((n) => !n.read), [items]);
  const unreadCount = unreadItems.length;

  const visibleInboxItems = useMemo(
    () => (inboxFilter === 'unread' ? unreadItems : items),
    [inboxFilter, items, unreadItems]
  );

  const allFilteredSelected =
    filteredRecipients.length > 0 &&
    filteredRecipients.every((r) => selectedUids.has(r.uid));

  const selectedRecipientsList = useMemo(
    () => allEligible.filter((r) => selectedUids.has(r.uid)),
    [allEligible, selectedUids]
  );

  const selectedOutsideFilterCount = useMemo(() => {
    const visibleSet = new Set(filteredRecipients.map((r) => r.uid));
    let outside = 0;
    selectedUids.forEach((uid) => {
      if (!visibleSet.has(uid)) outside += 1;
    });
    return outside;
  }, [filteredRecipients, selectedUids]);

  const toggleRecipient = (uid: string) => {
    setSelectedUids((prev) => {
      const next = new Set(prev);
      if (next.has(uid)) next.delete(uid);
      else next.add(uid);
      return next;
    });
    setShowPreviewConfirm(false);
  };

  const handleToggleSelectAllVisible = () => {
    setSelectedUids((prev) => {
      const next = new Set(prev);
      if (allFilteredSelected) {
        filteredRecipients.forEach((r) => next.delete(r.uid));
      } else {
        filteredRecipients.forEach((r) => next.add(r.uid));
      }
      return next;
    });
    setShowPreviewConfirm(false);
  };

  const handleClearSelection = () => {
    setSelectedUids(new Set());
    setShowPreviewConfirm(false);
  };

  const handleTogglePush = async () => {
    if (!firebaseUser) return;
    const next = !pushEnabled;
    if (next && typeof Notification !== 'undefined') {
      const perm = await Notification.requestPermission();
      if (perm !== 'granted') {
        setFeedback('Permissão de notificações do navegador não concedida.');
        return;
      }
    }
    try {
      await setDoc(
        doc(db, 'notificationPreferences', firebaseUser.uid),
        {
          uid: firebaseUser.uid,
          pushEnabled: next,
          updatedAt: serverTimestamp(),
        },
        { merge: true }
      );
      setPushEnabled(next);
      setFeedback(
        next
          ? 'Preferência de Push salva. O envio automático em segundo plano depende da chave VAPID e Cloud Messaging configurados.'
          : 'Notificações Push desativadas.'
      );
    } catch (err) {
      console.error('Erro ao atualizar preferência de push:', err);
      setErrorMsg('Não foi possível salvar a preferência de notificações Push.');
    }
  };

  const handleMarkRead = async (item: NotificationItem) => {
    if (item.read || markingId === item.id) return;
    setMarkingId(item.id);
    setErrorMsg('');
    try {
      await updateDoc(doc(db, 'notifications', item.id), { read: true });
    } catch (err) {
      console.error('Erro ao marcar notificação como lida:', err);
      setErrorMsg('Não foi possível marcar o aviso como lido.');
    } finally {
      setMarkingId(null);
    }
  };

  const handleMarkAllRead = async () => {
    if (unreadItems.length === 0 || markingAllRead) return;
    setMarkingAllRead(true);
    setErrorMsg('');
    try {
      await Promise.all(
        unreadItems.map((n) => updateDoc(doc(db, 'notifications', n.id), { read: true }))
      );
      setFeedback(`${unreadItems.length} aviso(s) marcado(s) como lido(s).`);
    } catch (err) {
      console.error('Erro ao marcar todos os avisos como lidos:', err);
      setErrorMsg('Não foi possível marcar todos os avisos como lidos.');
    } finally {
      setMarkingAllRead(false);
    }
  };

  const handleOpenPreview = (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg('');
    setFeedback('');
    setLastReport(null);

    if (selectedUids.size === 0) {
      setErrorMsg('Selecione ao menos um destinatário elegível na lista antes de continuar.');
      return;
    }
    if (title.trim().length < 2 || body.trim().length < 2) {
      setErrorMsg('Preencha o título e a mensagem do aviso.');
      return;
    }
    setShowPreviewConfirm(true);
  };

  const handleConfirmDispatch = async () => {
    if (selectedUids.size === 0) return;
    setErrorMsg('');
    setFeedback('');
    setSending(true);
    try {
      const res = await apiFetch<{
        ok: boolean;
        sentCount: number;
        duplicateSkippedCount: number;
        blockedCount: number;
      }>('/api/notifications/send', {
        method: 'POST',
        body: {
          recipientUids: Array.from(selectedUids),
          title: title.trim().slice(0, 120),
          body: body.trim().slice(0, 500),
          category,
        },
      });
      setLastReport({
        sentCount: res.sentCount || 0,
        duplicateSkippedCount: res.duplicateSkippedCount || 0,
        blockedCount: res.blockedCount || 0,
      });
      setShowPreviewConfirm(false);
      setTitle('');
      setBody('');
      setSelectedUids(new Set());
      setFeedback(
        `Envio concluído: ${res.sentCount} aviso(s) entregue(s)${
          res.duplicateSkippedCount > 0
            ? `, ${res.duplicateSkippedCount} duplicado(s) evitado(s)`
            : ''
        }${res.blockedCount > 0 ? `, ${res.blockedCount} fora do escopo` : ''}.`
      );
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : 'Erro ao disparar avisos pelo servidor.'
      );
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="space-y-6">
      <AdminPageHeader
        groupLabel="Operação"
        title="Central de Avisos"
        description="Receba comunicados operacionais e dispare avisos institucionais para integrantes elegíveis conforme seu cargo."
        actions={
          <>
            <button
              type="button"
              onClick={() => void handleTogglePush()}
              className={`px-3.5 min-h-[44px] sm:min-h-[40px] rounded-md text-xs font-semibold border transition-colors ${
                pushEnabled
                  ? 'bg-[#202027] border-emerald-500/45 text-white'
                  : 'bg-[#15151A] border-white/12 text-[#B4B4C0] hover:text-white'
              }`}
            >
              {pushEnabled ? 'Push ativado' : 'Ativar Push (FCM)'}
            </button>
            {canSendNotices && activeTab !== 'compose' && (
              <button
                type="button"
                onClick={() => setActiveTab('compose')}
                className="inline-flex items-center gap-2 px-4 min-h-[44px] sm:min-h-[40px] rounded-md bg-[#DC172B] hover:bg-[#EF3340] text-xs font-semibold text-white transition-colors"
              >
                <Send className="w-4 h-4" />
                Enviar aviso
              </button>
            )}
          </>
        }
      />

      {canSendNotices && (
        <AdminTabs
          ariaLabel="Central de avisos"
          activeTab={activeTab}
          onChange={setActiveTab}
          tabs={[
            { id: 'inbox', label: 'Recebidos', count: unreadCount },
            { id: 'compose', label: 'Enviar aviso', count: allEligible.length || null },
          ]}
        />
      )}

      <AdminFeedbackBanner tone="success" message={feedback} onDismiss={() => setFeedback('')} />
      <AdminFeedbackBanner tone="error" message={errorMsg} onDismiss={() => setErrorMsg('')} />

      {/* ABA 1: AVISOS RECEBIDOS */}
      {activeTab === 'inbox' && (
        <section className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => setInboxFilter('all')}
                className={`px-3.5 min-h-[38px] rounded-md text-xs font-medium transition-colors ${
                  inboxFilter === 'all'
                    ? 'bg-[#DC172B] text-white'
                    : 'bg-[#15151A] border border-white/10 text-[#B4B4C0] hover:text-white'
                }`}
              >
                Todos ({items.length})
              </button>
              <button
                type="button"
                onClick={() => setInboxFilter('unread')}
                className={`px-3.5 min-h-[38px] rounded-md text-xs font-medium transition-colors ${
                  inboxFilter === 'unread'
                    ? 'bg-[#DC172B] text-white'
                    : 'bg-[#15151A] border border-white/10 text-[#B4B4C0] hover:text-white'
                }`}
              >
                Não lidos ({unreadCount})
              </button>
            </div>

            {unreadCount > 0 && (
              <button
                type="button"
                disabled={markingAllRead}
                onClick={() => void handleMarkAllRead()}
                className="inline-flex items-center gap-1.5 px-3.5 min-h-[38px] rounded-md bg-[#202027] hover:bg-[#2B2B35] border border-white/12 disabled:opacity-50 text-xs font-semibold text-white transition-colors"
              >
                <CheckCheck className="w-3.5 h-3.5 text-[#EF3340]" />
                {markingAllRead
                  ? 'Marcando...'
                  : `Marcar todas como lidas (${unreadCount})`}
              </button>
            )}
          </div>

          {loadingInbox ? (
            <LoadingSkeleton rows={3} />
          ) : inboxError ? (
            <ErrorState
              title="Falha ao carregar avisos"
              description={inboxError}
              onRetry={() => setReloadKey((k) => k + 1)}
            />
          ) : visibleInboxItems.length === 0 ? (
            <EmptyState
              title={
                inboxFilter === 'unread'
                  ? 'Nenhum aviso não lido'
                  : 'Nenhum aviso recebido'
              }
              description={
                inboxFilter === 'unread'
                  ? 'Você já leu todos os comunicados enviados para a sua conta.'
                  : 'Comunicados da administração, convocações de treino e atualizações de candidatura serão exibidos aqui.'
              }
            />
          ) : (
            <div className="space-y-2.5">
              {visibleInboxItems.map((n) => (
                <article
                  key={n.id}
                  className={`bg-[#15151A] border rounded-lg p-4 sm:p-5 flex flex-col sm:flex-row sm:items-start justify-between gap-4 transition-colors ${
                    n.read ? 'border-white/8 opacity-80' : 'border-[#DC172B]/55'
                  }`}
                >
                  <div className="space-y-1.5 min-w-0">
                    <div className="flex flex-wrap items-center gap-2 text-xs text-[#B4B4C0]">
                      <Bell
                        className={`w-3.5 h-3.5 ${n.read ? 'text-[#9292A0]' : 'text-[#EF3340]'}`}
                      />
                      <span className="font-semibold text-[#E4E4E7]">
                        {CATEGORY_LABELS[n.category] || n.category}
                      </span>
                      <span className="text-[#9292A0]">·</span>
                      <span className="font-mono-tabular text-[#9292A0]">
                        {formatFirestoreDate(n.createdAt)}
                      </span>
                      {!n.read && (
                        <>
                          <span className="text-[#9292A0]">·</span>
                          <span className="text-[#EF3340] font-semibold">Novo</span>
                        </>
                      )}
                    </div>
                    <h3 className="text-sm font-bold text-white">{n.title}</h3>
                    <p className="text-xs text-[#D4D4D8] leading-relaxed whitespace-pre-line">
                      {n.body}
                    </p>
                  </div>
                  {!n.read && (
                    <button
                      type="button"
                      disabled={markingId === n.id || markingAllRead}
                      onClick={() => void handleMarkRead(n)}
                      className="self-start inline-flex items-center gap-1.5 px-3 min-h-[38px] bg-[#202027] hover:bg-[#2B2B35] border border-white/12 disabled:opacity-50 rounded-md text-xs font-medium text-white shrink-0 transition-colors"
                    >
                      <CheckCheck className="w-3.5 h-3.5 text-[#EF3340]" />
                      {markingId === n.id ? 'Marcando...' : 'Marcar lida'}
                    </button>
                  )}
                </article>
              ))}
            </div>
          )}
        </section>
      )}

      {/* ABA 2: ENVIAR AVISO (SELETOR PESQUISÁVEL + SELECIONAR TODOS + PRÉVIA) */}
      {activeTab === 'compose' && canSendNotices && (
        <section className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {/* Coluna esquerda: Lista pesquisável de destinatários elegíveis */}
          <div className="lg:col-span-6 bg-[#15151A] border border-white/10 rounded-lg p-5 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-white/10 pb-3">
              <div>
                <h2 className="text-sm font-bold text-white flex items-center gap-2">
                  <Users className="w-4 h-4 text-[#EF3340]" />
                  Destinatários elegíveis
                </h2>
                <p className="text-xs text-[#B4B4C0]">
                  {capabilities.isAnyAdmin
                    ? 'Você pode selecionar qualquer integrante ativo da organização.'
                    : 'Você pode selecionar integrantes ativos das equipes sob sua responsabilidade.'}
                </p>
              </div>
              <span className="text-xs font-mono-tabular font-semibold text-white shrink-0">
                {selectedUids.size} selecionado(s)
              </span>
            </div>

            {recipientsState.status === 'loading' ? (
              <LoadingSkeleton rows={4} />
            ) : recipientsState.status === 'error' ? (
              <ErrorState
                title="Erro ao carregar destinatários"
                description={recipientsState.message}
                onRetry={() => void loadEligibleRecipients()}
              />
            ) : (
              <>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  <div className="relative">
                    <Search className="w-4 h-4 text-[#9292A0] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      type="search"
                      value={recipientSearch}
                      onChange={(e) => setRecipientSearch(e.target.value)}
                      placeholder="Buscar por nick, nome ou código..."
                      className="w-full min-h-[42px] bg-[#0D0D10] border border-white/14 focus:border-[#DC172B] focus:outline-none rounded-md pl-9 pr-3 text-xs text-white placeholder:text-[#9292A0]"
                    />
                  </div>
                  <select
                    aria-label="Filtrar destinatários por equipe"
                    value={teamFilter}
                    onChange={(e) => setTeamFilter(e.target.value)}
                    className="min-h-[42px] bg-[#0D0D10] border border-white/14 rounded-md px-3 text-xs text-white"
                  >
                    <option value="all">Todas as equipes elegíveis</option>
                    {eligibleTeams.map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.name}
                      </option>
                    ))}
                  </select>
                </div>

                {/* Ação Selecionar todos com escopo explícito */}
                <div className="bg-[#0D0D10] border border-white/10 rounded-md p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs">
                  <div className="space-y-0.5">
                    <button
                      type="button"
                      disabled={filteredRecipients.length === 0}
                      onClick={handleToggleSelectAllVisible}
                      className="inline-flex items-center gap-2 font-semibold text-white hover:text-[#EF3340] disabled:opacity-40"
                    >
                      {allFilteredSelected ? (
                        <CheckSquare className="w-4 h-4 text-[#EF3340]" />
                      ) : (
                        <Square className="w-4 h-4 text-[#B4B4C0]" />
                      )}
                      {hasActiveFilter
                        ? allFilteredSelected
                          ? `Desmarcar os ${filteredRecipients.length} do filtro atual`
                          : `Selecionar todos os ${filteredRecipients.length} do filtro atual`
                        : allFilteredSelected
                          ? `Desmarcar todos os ${allEligible.length} elegíveis`
                          : `Selecionar todos os ${allEligible.length} elegíveis`}
                    </button>
                    <p className="text-xs text-[#9292A0]">
                      {hasActiveFilter
                        ? `Filtro ativo: "Selecionar todos" aplica-se apenas aos ${filteredRecipients.length} integrante(s) exibido(s) abaixo.`
                        : `Sem filtro ativo: "Selecionar todos" inclui todos os ${allEligible.length} integrante(s) elegível(is).`}
                    </p>
                  </div>

                  {selectedUids.size > 0 && (
                    <button
                      type="button"
                      onClick={handleClearSelection}
                      className="self-start sm:self-center text-xs text-[#B4B4C0] hover:text-white underline shrink-0"
                    >
                      Limpar seleção ({selectedUids.size})
                    </button>
                  )}
                </div>

                {selectedOutsideFilterCount > 0 && (
                  <p className="text-xs text-amber-300">
                    Atenção: {selectedOutsideFilterCount} destinatário(s) já selecionado(s) não
                    aparecem no filtro atual, mas continuam incluídos no envio.
                  </p>
                )}

                {filteredRecipients.length === 0 ? (
                  <EmptyState
                    title="Nenhum integrante encontrado"
                    description="Ajuste a busca ou o filtro de equipe para selecionar destinatários."
                  />
                ) : (
                  <ul className="max-h-[400px] overflow-y-auto divide-y divide-white/8 border border-white/10 rounded-md bg-[#0D0D10]">
                    {filteredRecipients.map((rec) => {
                      const checked = selectedUids.has(rec.uid);
                      const teamLabels = rec.teamIds
                        .map((tid) => teamNameById.get(tid) || tid)
                        .join(', ');
                      return (
                        <li key={rec.uid}>
                          <label className="flex items-start gap-3 px-3.5 py-2.5 cursor-pointer hover:bg-[#15151A]">
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() => toggleRecipient(rec.uid)}
                              className="mt-0.5 w-4 h-4 accent-[#DC172B]"
                            />
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center justify-between gap-2">
                                <span className="text-xs font-semibold text-white truncate">
                                  {rec.displayName}
                                </span>
                                {rec.code && (
                                  <span className="text-xs font-mono-tabular text-[#9292A0] shrink-0">
                                    {rec.code}
                                  </span>
                                )}
                              </div>
                              <p className="text-xs text-[#B4B4C0] truncate">
                                {rec.roles.map((r) => ROLE_LABELS[r] || r).join(' · ')}
                                {teamLabels ? ` · ${teamLabels}` : ''}
                              </p>
                            </div>
                          </label>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </>
            )}
          </div>

          {/* Coluna direita: Composição da mensagem e prévia antes do envio */}
          <div className="lg:col-span-6 space-y-4">
            <form
              onSubmit={handleOpenPreview}
              className="bg-[#15151A] border border-white/10 rounded-lg p-5 space-y-4"
            >
              <h2 className="text-sm font-bold text-white border-b border-white/10 pb-3">
                Conteúdo do aviso
              </h2>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <label className="block space-y-1.5">
                  <span className="text-xs font-medium text-[#E4E4E7]">Categoria</span>
                  <select
                    value={category}
                    onChange={(e) =>
                      setCategory(
                        e.target.value as
                          | 'system'
                          | 'training'
                          | 'match'
                          | 'recruitment'
                          | 'admin'
                      )
                    }
                    className="w-full min-h-[42px] bg-[#0D0D10] border border-white/14 rounded-md px-3 text-xs text-white"
                  >
                    <option value="system">Comunicado geral</option>
                    <option value="training">Convocação de treino</option>
                    <option value="match">Aviso de partida / torneio</option>
                    <option value="recruitment">Recrutamento</option>
                    <option value="admin">Administração</option>
                  </select>
                </label>

                <label className="block space-y-1.5">
                  <span className="text-xs font-medium text-[#E4E4E7]">Título do aviso</span>
                  <input
                    type="text"
                    required
                    minLength={2}
                    maxLength={120}
                    value={title}
                    onChange={(e) => {
                      setTitle(e.target.value);
                      setShowPreviewConfirm(false);
                    }}
                    placeholder="Ex.: Reunião tática antes das quartas"
                    className="w-full min-h-[42px] bg-[#0D0D10] border border-white/14 rounded-md px-3 text-sm text-white placeholder:text-[#9292A0]"
                  />
                </label>
              </div>

              <label className="block space-y-1.5">
                <span className="text-xs font-medium text-[#E4E4E7]">
                  Mensagem ({body.length}/500)
                </span>
                <textarea
                  rows={4}
                  required
                  minLength={2}
                  maxLength={500}
                  value={body}
                  onChange={(e) => {
                    setBody(e.target.value);
                    setShowPreviewConfirm(false);
                  }}
                  placeholder="Escreva uma orientação clara e objetiva..."
                  className="w-full bg-[#0D0D10] border border-white/14 rounded-md px-3 py-2 text-sm text-white placeholder:text-[#9292A0]"
                />
              </label>

              {!showPreviewConfirm && (
                <div className="flex items-center justify-between gap-3 pt-1">
                  <p className="text-xs text-[#B4B4C0]">
                    Destinatários marcados:{' '}
                    <strong className="font-mono-tabular text-white">{selectedUids.size}</strong>
                  </p>
                  <button
                    type="submit"
                    disabled={selectedUids.size === 0}
                    className="inline-flex items-center gap-2 px-4 min-h-[42px] rounded-md bg-[#DC172B] hover:bg-[#EF3340] disabled:opacity-45 text-xs font-semibold text-white"
                  >
                    Revisar envio
                  </button>
                </div>
              )}
            </form>

            {/* Prévia obrigatória antes do disparo */}
            {showPreviewConfirm && (
              <div className="bg-[#0D0D10] border border-[#DC172B]/60 rounded-lg p-5 space-y-4">
                <div className="space-y-1">
                  <p className="text-xs font-semibold uppercase tracking-wider text-[#EF3340]">
                    Prévia antes do disparo
                  </p>
                  <h3 className="text-base font-bold text-white">{title}</h3>
                  <p className="text-xs text-[#E4E4E7] whitespace-pre-line leading-relaxed">
                    {body}
                  </p>
                </div>

                <div className="border-t border-white/10 pt-3 text-xs space-y-1">
                  <p className="text-[#B4B4C0]">
                    Total de destinatários:{' '}
                    <strong className="font-mono-tabular text-white">
                      {selectedRecipientsList.length}
                    </strong>
                  </p>
                  <p className="text-[#9292A0] leading-relaxed">
                    {selectedRecipientsList
                      .slice(0, 8)
                      .map((r) => r.displayName)
                      .join(', ')}
                    {selectedRecipientsList.length > 8
                      ? ` e +${selectedRecipientsList.length - 8} integrante(s)`
                      : ''}
                  </p>
                </div>

                <div className="flex items-center justify-end gap-2.5 pt-1">
                  <button
                    type="button"
                    disabled={sending}
                    onClick={() => setShowPreviewConfirm(false)}
                    className="px-3.5 min-h-[40px] rounded-md bg-[#202027] hover:bg-[#2B2B35] border border-white/10 text-xs font-medium text-[#E4E4E7]"
                  >
                    Voltar e editar
                  </button>
                  <button
                    type="button"
                    disabled={sending}
                    onClick={() => void handleConfirmDispatch()}
                    className="inline-flex items-center gap-2 px-4 min-h-[40px] rounded-md bg-[#DC172B] hover:bg-[#EF3340] disabled:opacity-50 text-xs font-semibold text-white"
                  >
                    <Send className="w-3.5 h-3.5" />
                    {sending
                      ? 'Enviando...'
                      : errorMsg
                        ? `Tentar enviar novamente (${selectedRecipientsList.length})`
                        : `Confirmar envio para ${selectedRecipientsList.length}`}
                  </button>
                </div>
              </div>
            )}

            {/* Relatório detalhado do último disparo */}
            {lastReport && (
              <div className="bg-[#15151A] border border-emerald-500/35 rounded-lg p-4 grid grid-cols-3 gap-3 text-xs">
                <div>
                  <p className="text-[#B4B4C0]">Entregues</p>
                  <p className="font-mono-tabular text-lg font-bold text-emerald-400">
                    {lastReport.sentCount}
                  </p>
                </div>
                <div>
                  <p className="text-[#B4B4C0]">Duplicados evitados</p>
                  <p className="font-mono-tabular text-lg font-bold text-white">
                    {lastReport.duplicateSkippedCount}
                  </p>
                </div>
                <div>
                  <p className="text-[#B4B4C0]">Fora do escopo</p>
                  <p className="font-mono-tabular text-lg font-bold text-[#B4B4C0]">
                    {lastReport.blockedCount}
                  </p>
                </div>
              </div>
            )}
          </div>
        </section>
      )}
    </div>
  );
}
