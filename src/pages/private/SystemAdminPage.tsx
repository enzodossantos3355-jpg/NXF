import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  Activity,
  AlertCircle,
  CheckCircle2,
  Download,
  FileText,
  KeyRound,
  LifeBuoy,
  Lock,
  RefreshCw,
  Search,
  Server,
  ShieldAlert,
  ShieldCheck,
  Users,
  Wrench,
} from 'lucide-react';
import {
  addDoc,
  collection,
  doc,
  limit,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  updateDoc,
  where,
} from 'firebase/firestore';
import { db, testConnection } from '../../lib/firebase';
import { apiFetch } from '../../lib/apiClient';
import { useAuth } from '../../context/AuthContext';
import { formatFirestoreDate, ROLE_LABELS } from '../../lib/permissions';
import {
  describeBrawlDiagnostic,
  type BrawlStatusSnapshot,
} from '../../lib/brawlDiagnostics';
import {
  ErrorState,
  LoadingSkeleton,
  PendingConfigNotice,
} from '../../components/common/StateViews';
import {
  AdminFeedbackBanner,
  AdminPageHeader,
  AdminTabs,
  BrawlPipelinePanel,
} from '../../components/common/AdminUi';
import { isAdminOnlyProfile } from '../../lib/memberEligibility';
import type {
  AdminGrant,
  AuditLog,
  SupportTicket,
  UserPrivate,
  UserRole,
} from '../../types/nxf';

type SystemTab = 'users' | 'integrations' | 'audit' | 'support';

export function SystemAdminPage() {
  const { firebaseUser, userDoc, capabilities, reauthenticateRecent } = useAuth();
  const [searchParams, setSearchParams] = useSearchParams();

  const canManageUsersTab =
    capabilities.isPrimaryAdmin ||
    capabilities.permissions.includes('users.read') ||
    capabilities.permissions.includes('users.manage');
  const canManageIntegrationsTab = capabilities.isPrimaryAdmin || capabilities.canAccessSystem;
  const canViewAuditTab = capabilities.isPrimaryAdmin || capabilities.canAccessSystem;

  const availableTabs = useMemo<Array<{ id: SystemTab; label: string }>>(() => {
    const list: Array<{ id: SystemTab; label: string }> = [];
    if (canManageUsersTab) list.push({ id: 'users', label: 'Usuários e Cargos' });
    if (canManageIntegrationsTab) list.push({ id: 'integrations', label: 'Integrações' });
    if (canViewAuditTab) list.push({ id: 'audit', label: 'Auditoria' });
    list.push({ id: 'support', label: 'Suporte' });
    return list;
  }, [canManageUsersTab, canManageIntegrationsTab, canViewAuditTab]);

  const rawTab = searchParams.get('tab') as SystemTab | null;
  const activeTab: SystemTab = availableTabs.some((t) => t.id === rawTab)
    ? (rawTab as SystemTab)
    : availableTabs[0].id;

  const selectTab = (tab: SystemTab) => {
    setSearchParams({ tab }, { replace: true });
  };

  const [users, setUsers] = useState<UserPrivate[]>([]);
  const [usersState, setUsersState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [usersError, setUsersError] = useState('');

  const [admins, setAdmins] = useState<AdminGrant[]>([]);
  const [adminsState, setAdminsState] = useState<'loading' | 'ready' | 'error'>('loading');

  const [auditLogs, setAuditLogs] = useState<AuditLog[]>([]);
  const [auditState, setAuditState] = useState<'loading' | 'ready' | 'error'>('loading');

  const [tickets, setTickets] = useState<SupportTicket[]>([]);
  const [ticketsError, setTicketsError] = useState('');
  const [resolutionDrafts, setResolutionDrafts] = useState<Record<string, string>>({});
  const [updatingTicketId, setUpdatingTicketId] = useState<string | null>(null);

  const [userSearch, setUserSearch] = useState('');
  const [userRoleFilter, setUserRoleFilter] = useState<'all' | UserRole>('all');

  const [connStatus, setConnStatus] = useState<'checking' | 'ok' | 'error'>('checking');
  const [brawlStatus, setBrawlStatus] = useState<BrawlStatusSnapshot | null>(null);
  const [brawlStatusState, setBrawlStatusState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [brawlStatusError, setBrawlStatusError] = useState('');
  const [testTagInput, setTestTagInput] = useState('');
  const [syncLoading, setSyncLoading] = useState(false);
  const [pipelineRefreshSignal, setPipelineRefreshSignal] = useState(0);

  const [ticketSubject, setTicketSubject] = useState('');
  const [ticketCategory, setTicketCategory] = useState<SupportTicket['category']>('acesso');
  const [ticketDesc, setTicketDesc] = useState('');

  // Reautenticação para ações críticas de Administrador Principal
  const [criticalAction, setCriticalAction] = useState<{
    type: 'promote_primary' | 'revoke_primary' | 'rotate_password';
    targetUser: UserPrivate;
  } | null>(null);
  const [reauthPassword, setReauthPassword] = useState('');
  const [newRotatedPassword, setNewRotatedPassword] = useState('');
  const [feedback, setFeedback] = useState('');
  const [errorMsg, setErrorMsg] = useState('');

  useEffect(() => {
    if (!criticalAction) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setCriticalAction(null);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [criticalAction]);

  const loadBrawlStatus = useCallback(async () => {
    setBrawlStatusState('loading');
    setBrawlStatusError('');
    try {
      const res = await apiFetch<BrawlStatusSnapshot>('/api/brawl/status');
      setBrawlStatus(res);
      setBrawlStatusState('ready');
    } catch (err) {
      setBrawlStatus(null);
      setBrawlStatusState('error');
      setBrawlStatusError(
        err instanceof Error ? err.message : 'Não foi possível consultar /api/brawl/status.'
      );
    } finally {
      setPipelineRefreshSignal((n) => n + 1);
    }
  }, []);

  useEffect(() => {
    void testConnection().then((res) => setConnStatus(res.ok ? 'ok' : 'error'));
    if (firebaseUser) {
      void loadBrawlStatus();
    }
  }, [firebaseUser, loadBrawlStatus]);

  useEffect(() => {
    if (!firebaseUser) return;
    const unsubs: Array<() => void> = [];

    if (canManageUsersTab) {
      setUsersState('loading');
      unsubs.push(
        onSnapshot(
          query(collection(db, 'users'), limit(100)),
          (s) => {
            setUsers(s.docs.map((d) => d.data() as UserPrivate));
            setUsersState('ready');
            setUsersError('');
          },
          (err) => {
            setUsersState('error');
            setUsersError(err.message || 'Falha ao carregar usuários.');
          }
        )
      );
    } else {
      setUsersState('ready');
    }

    if (canViewAuditTab) {
      setAuditState('loading');
      unsubs.push(
        onSnapshot(
          query(collection(db, 'auditLogs'), orderBy('createdAt', 'desc'), limit(50)),
          (s) => {
            setAuditLogs(
              s.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<AuditLog, 'id'>) }))
            );
            setAuditState('ready');
          },
          () => setAuditState('error')
        )
      );
    } else {
      setAuditState('ready');
    }

    if (capabilities.isPrimaryAdmin) {
      setAdminsState('loading');
      unsubs.push(
        onSnapshot(
          collection(db, 'admins'),
          (s) => {
            setAdmins(s.docs.map((d) => d.data() as AdminGrant));
            setAdminsState('ready');
          },
          () => setAdminsState('error')
        )
      );
    } else {
      setAdminsState('ready');
    }

    const ticketQuery = capabilities.isAnyAdmin
      ? query(collection(db, 'supportTickets'), orderBy('createdAt', 'desc'), limit(40))
      : query(
          collection(db, 'supportTickets'),
          where('requesterUid', '==', firebaseUser.uid),
          orderBy('createdAt', 'desc')
        );

    unsubs.push(
      onSnapshot(
        ticketQuery,
        (s) => {
          setTickets(
            s.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<SupportTicket, 'id'>) }))
          );
          setTicketsError('');
        },
        (err) => {
          setTicketsError(err.message || 'Falha ao carregar tickets técnicos.');
        }
      )
    );

    return () => unsubs.forEach((u) => u());
  }, [firebaseUser, capabilities, canManageUsersTab, canViewAuditTab]);

  const filteredUsers = useMemo(() => {
    const q = userSearch.trim().toLowerCase();
    return users.filter((u) => {
      if (userRoleFilter !== 'all' && !u.roles.includes(userRoleFilter)) return false;
      if (!q) return true;
      return (
        (u.displayName || '').toLowerCase().includes(q) ||
        (u.fullName || '').toLowerCase().includes(q) ||
        (u.code || '').toLowerCase().includes(q) ||
        (u.brawlTag || '').toLowerCase().includes(q) ||
        u.uid.toLowerCase().includes(q)
      );
    });
  }, [users, userRoleFilter, userSearch]);

  const activePrimaryCount = useMemo(
    () => admins.filter((a) => a.role === 'primary_admin' && a.active).length,
    [admins]
  );

  // Só libera a revogação na interface quando o snapshot de admins estiver confirmado com >1 ativo
  const canRevokePrimaryAdmin = adminsState === 'ready' && activePrimaryCount > 1;
  const brawlDiag = useMemo(
    () => (brawlStatus ? describeBrawlDiagnostic(brawlStatus) : null),
    [brawlStatus]
  );

  const handleAssignRole = async (target: UserPrivate, role: UserRole) => {
    setErrorMsg('');
    setFeedback('');
    try {
      await apiFetch(`/api/admin/users/${target.uid}/roles`, {
        method: 'POST',
        body: { role },
      });
      setFeedback(`Cargo ${ROLE_LABELS[role]} atribuído a ${target.displayName} via servidor.`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Falha ao atribuir cargo no servidor.');
    }
  };

  const handleApproveBrawlTag = async (target: UserPrivate, approved: boolean) => {
    setErrorMsg('');
    setFeedback('');
    try {
      await apiFetch(`/api/admin/users/${target.uid}/brawl-tag`, {
        method: 'POST',
        body: { approved },
      });
      setFeedback(
        `Tag de ${target.displayName} ${approved ? 'aprovada' : 'rejeitada'} pelo servidor.`
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Falha ao validar Tag Brawl Stars.');
    }
  };

  const executeCriticalAdminAction = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!criticalAction || !firebaseUser) return;
    setErrorMsg('');
    setFeedback('');

    try {
      await reauthenticateRecent(reauthPassword);
      const { type, targetUser } = criticalAction;

      if (type === 'rotate_password') {
        const res = await apiFetch<{ generatedPassword?: string; message: string }>(
          `/api/admin/users/${targetUser.uid}/rotate-password`,
          {
            method: 'POST',
            body: newRotatedPassword.trim() ? { newPassword: newRotatedPassword.trim() } : {},
          }
        );
        setCriticalAction(null);
        setReauthPassword('');
        setNewRotatedPassword('');
        setFeedback(
          res.generatedPassword
            ? `Credencial de ${targetUser.displayName} rotacionada. Nova senha temporária (anote agora): ${res.generatedPassword}`
            : res.message
        );
        return;
      }

      if (type === 'revoke_primary' && !canRevokePrimaryAdmin) {
        setErrorMsg(
          'Bloqueado: é obrigatório manter ao menos um Administrador Principal ativo.'
        );
        return;
      }

      await apiFetch(`/api/admin/users/${targetUser.uid}/primary-admin`, {
        method: 'POST',
        body: { action: type === 'promote_primary' ? 'promote' : 'revoke' },
      });

      setCriticalAction(null);
      setReauthPassword('');
      setFeedback('Ação crítica executada no servidor com reautenticação e auditoria registrada.');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Falha na reautenticação ou permissão.');
    }
  };

  const handleManualBrawlSync = async () => {
    setSyncLoading(true);
    setErrorMsg('');
    setFeedback('');
    try {
      const res = await apiFetch<{
        ok: boolean;
        skipped?: boolean;
        reason?: string;
        syncedCount: number;
        errorCount: number;
        error?: string | null;
      }>('/api/brawl/sync', { method: 'POST' });

      await loadBrawlStatus();
      if (res.ok && res.syncedCount > 0) {
        setFeedback(
          `Sincronização concluída: ${res.syncedCount} jogador(es) atualizado(s), ${res.errorCount} erro(s).`
        );
      } else if (res.ok && res.syncedCount === 0) {
        setFeedback(
          res.error ||
            'Ciclo executado sem jogadores com Tag aprovada. Use "Testar API" com uma tag real para validar.'
        );
      } else {
        setErrorMsg(res.error || `Sincronização não concluída (${res.reason || 'erro'}).`);
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Erro ao acionar sincronização.');
    } finally {
      setSyncLoading(false);
    }
  };

  const handleTestBrawlTag = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!testTagInput.trim()) return;
    setSyncLoading(true);
    setErrorMsg('');
    setFeedback('');
    try {
      const res = await apiFetch<{
        ok: boolean;
        brawlApiConfigured: boolean;
        httpStatus: number | null;
        error: string | null;
        nextAction?: string;
        playerName?: string;
        trophies?: number;
      }>('/api/brawl/test-tag', {
        method: 'POST',
        body: { tag: testTagInput },
      });

      await loadBrawlStatus();
      if (res.ok && res.brawlApiConfigured) {
        setFeedback(
          `Conexão operacional confirmada (HTTP ${res.httpStatus ?? 200}): ${
            res.playerName || testTagInput
          } (${res.trophies ?? 0} troféus).`
        );
      } else {
        setErrorMsg(
          res.error ||
            `Teste não confirmou operação (HTTP ${res.httpStatus ?? 'N/A'}). ${
              res.nextAction || ''
            }`
        );
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Erro ao testar tag na API.');
    } finally {
      setSyncLoading(false);
    }
  };

  const handleUpdateTicketStatus = async (
    ticket: SupportTicket,
    nextStatus: SupportTicket['status']
  ) => {
    setErrorMsg('');
    setFeedback('');
    setUpdatingTicketId(ticket.id);
    try {
      const note = (resolutionDrafts[ticket.id] ?? ticket.adminResolution ?? '').trim();
      const payload: Record<string, unknown> = {
        status: nextStatus,
        updatedAt: serverTimestamp(),
      };
      if (note) {
        payload.adminResolution = note.slice(0, 1500);
      }
      await updateDoc(doc(db, 'supportTickets', ticket.id), payload);
      setFeedback(
        nextStatus === 'resolvido'
          ? `Ticket "${ticket.subject}" marcado como resolvido.`
          : `Ticket "${ticket.subject}" atualizado para Em andamento.`
      );
    } catch (err) {
      console.error('Erro ao atualizar ticket:', err);
      setErrorMsg('Não foi possível atualizar o status do ticket.');
    } finally {
      setUpdatingTicketId(null);
    }
  };

  const handleCreateTicket = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!firebaseUser) return;
    try {
      await addDoc(collection(db, 'supportTickets'), {
        requesterUid: firebaseUser.uid,
        requesterName: userDoc?.displayName || firebaseUser.displayName || 'Usuário',
        subject: ticketSubject.trim().slice(0, 120),
        category: ticketCategory,
        description: ticketDesc.trim().slice(0, 2000),
        status: 'aberto',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      setTicketSubject('');
      setTicketDesc('');
      setFeedback('Ticket técnico aberto com sucesso.');
    } catch (err) {
      console.error('Erro ao abrir ticket técnico:', err);
      setErrorMsg('Não foi possível abrir o ticket técnico.');
    }
  };

  const handleExportAuditJson = async () => {
    setErrorMsg('');
    try {
      const payload = await apiFetch<{
        exportedAt: string;
        count: number;
        auditLogs: unknown[];
      }>('/api/admin/audit-export');

      const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `nxf-auditoria-${Date.now()}.json`;
      a.click();
      URL.revokeObjectURL(url);
    } catch {
      const fallback = {
        exportedAt: new Date().toISOString(),
        auditLogsCount: auditLogs.length,
        auditLogs,
      };
      const blob = new Blob([JSON.stringify(fallback, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `nxf-auditoria-local-${Date.now()}.json`;
      a.click();
      URL.revokeObjectURL(url);
    }
  };

  return (
    <div className="space-y-6">
      <AdminPageHeader
        groupLabel="Administração"
        title="NXF System e Suporte"
        description="Governança de contas e cargos, diagnóstico de integrações, auditoria imutável e tickets técnicos."
      />

      <AdminTabs
        ariaLabel="Áreas do NXF System"
        activeTab={activeTab}
        onChange={selectTab}
        tabs={availableTabs.map((tab) => ({
          id: tab.id,
          label: tab.label,
          count:
            tab.id === 'users'
              ? usersState === 'ready'
                ? users.length
                : null
              : tab.id === 'support'
                ? tickets.filter((t) => t.status !== 'resolvido').length
                : null,
        }))}
      />

      <AdminFeedbackBanner tone="success" message={feedback} onDismiss={() => setFeedback('')} />
      <AdminFeedbackBanner tone="error" message={errorMsg} onDismiss={() => setErrorMsg('')} />

      {/* ABA 1: Usuários e Cargos */}
      {activeTab === 'users' && canManageUsersTab && (
        <section className="space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div>
              <h2 className="font-display text-2xl font-bold text-white flex items-center gap-2">
                <Users className="w-5 h-5 text-[#EF3340]" />
                Usuários, Cargos e Tags ({filteredUsers.length} de {users.length})
              </h2>
              <p className="text-xs text-[#B4B4C0]">
                Alterações de cargos e credenciais são aplicadas pelo backend Render com trilha de auditoria.
              </p>
            </div>
            {capabilities.isPrimaryAdmin && (
              <div className="text-xs font-mono-tabular text-[#D4D4D8] bg-[#15151A] border border-white/10 rounded-md px-3 py-2">
                Admins Principais ativos:{' '}
                <strong className="text-white">
                  {adminsState === 'ready' ? activePrimaryCount : '—'}
                </strong>
              </div>
            )}
          </div>

          <div className="bg-[#15151A] border border-white/10 rounded-lg p-3.5 flex flex-col sm:flex-row gap-2.5">
            <div className="relative flex-1">
              <Search className="w-4 h-4 text-[#9292A0] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="search"
                value={userSearch}
                onChange={(e) => setUserSearch(e.target.value)}
                placeholder="Buscar por nick, nome, código, Brawl Tag ou UID..."
                aria-label="Buscar usuário"
                className="w-full min-h-[40px] bg-[#0D0D10] border border-white/15 rounded-md pl-9 pr-3 text-xs text-white placeholder:text-[#9292A0] focus:border-[#DC172B] focus:outline-none"
              />
            </div>
            <select
              aria-label="Filtrar por cargo"
              value={userRoleFilter}
              onChange={(e) => setUserRoleFilter(e.target.value as 'all' | UserRole)}
              className="min-h-[40px] bg-[#0D0D10] border border-white/15 rounded-md px-3 text-xs text-white focus:border-[#DC172B] focus:outline-none"
            >
              <option value="all">Todos os cargos</option>
              <option value="primary_admin">Administrador Principal</option>
              <option value="delegated_admin">Admin Delegado</option>
              <option value="manager">Gerente</option>
              <option value="coach">Técnico</option>
              <option value="player">Jogador</option>
              <option value="candidate">Candidato</option>
            </select>
          </div>

          {capabilities.isPrimaryAdmin && adminsState === 'ready' && activePrimaryCount <= 1 && (
            <div className="p-3.5 bg-[#15151A] border border-white/10 rounded-md flex items-start gap-2.5 text-xs text-[#D4D4D8]">
              <Lock className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
              <span>
                Existe apenas <strong>1 Administrador Principal ativo</strong>. A ação{' '}
                <strong>Remover Principal</strong> permanece bloqueada para impedir perda total de acesso administrativo. Promova outro Administrador Principal antes de revogar este.
              </span>
            </div>
          )}

          {usersState === 'loading' ? (
            <LoadingSkeleton rows={4} />
          ) : usersState === 'error' ? (
            <ErrorState
              title="Falha ao carregar usuários"
              description={usersError}
            />
          ) : (
            <div className="bg-[#15151A] border border-white/10 rounded-lg overflow-x-auto">
              <table className="w-full text-xs">
                <thead>
                  <tr className="text-[#9292A0] border-b border-white/10">
                    <th className="p-3 text-left">Usuário</th>
                    <th className="p-3 text-left">Cargos</th>
                    <th className="p-3 text-left">Brawl Tag</th>
                    <th className="p-3 text-right">Ações</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredUsers.length === 0 ? (
                    <tr>
                      <td colSpan={4} className="p-6 text-center text-xs text-[#9292A0]">
                        Nenhum usuário encontrado com os filtros aplicados.
                      </td>
                    </tr>
                  ) : null}
                  {filteredUsers.map((u) => {
                    const isPrim = u.roles.includes('primary_admin');
                    const disableRevoke = !canRevokePrimaryAdmin;
                    return (
                      <tr key={u.uid} className="border-b border-white/5 last:border-none align-top">
                        <td className="p-3">
                          <p className="font-semibold text-white">
                            {u.displayName}{' '}
                            <span className="font-normal text-[#B4B4C0]">({u.fullName})</span>
                          </p>
                          <p className="text-[11px] font-mono-tabular text-[#9292A0]">
                            {u.code} · {u.uid}
                          </p>
                        </td>
                        <td className="p-3 text-[#B4B4C0]">
                          {u.roles.map((r) => ROLE_LABELS[r] || r).join(' · ')}
                        </td>
                        <td className="p-3 font-mono-tabular">
                          {isAdminOnlyProfile(u) ? (
                            <span className="font-sans text-[11px] text-[#9292A0]">
                              Opcional (perfil administrativo)
                            </span>
                          ) : (
                            <>
                              <span className="text-white">{u.brawlTag || '—'}</span>
                              {u.brawlTagStatus === 'pending' && (
                                <span className="inline-flex gap-2 ml-2">
                                  <button
                                    type="button"
                                    onClick={() => void handleApproveBrawlTag(u, true)}
                                    className="text-[#EF3340] hover:underline font-sans font-semibold"
                                  >
                                    Aprovar
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => void handleApproveBrawlTag(u, false)}
                                    className="text-[#A1A1AA] hover:text-white hover:underline font-sans"
                                  >
                                    Rejeitar
                                  </button>
                                </span>
                              )}
                            </>
                          )}
                        </td>
                        <td className="p-3 text-right">
                          <div className="inline-flex flex-wrap justify-end items-center gap-2">
                            <select
                              defaultValue=""
                              aria-label={`Atribuir cargo para ${u.displayName}`}
                              onChange={(e) => {
                                if (e.target.value) {
                                  void handleAssignRole(u, e.target.value as UserRole);
                                  e.target.value = '';
                                }
                              }}
                              className="min-h-[34px] bg-[#0D0D10] border border-white/12 rounded px-2.5 py-1 text-[11px] text-white"
                            >
                              <option value="">Atribuir cargo...</option>
                              <option value="player">Jogador</option>
                              <option value="coach">Técnico</option>
                              <option value="manager">Gerente</option>
                              {capabilities.isPrimaryAdmin && !isPrim && (
                                <option value="delegated_admin">Admin Delegado</option>
                              )}
                            </select>
                            {capabilities.isPrimaryAdmin && (
                              <>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setNewRotatedPassword('');
                                    setCriticalAction({ type: 'rotate_password', targetUser: u });
                                  }}
                                  className="min-h-[34px] px-2.5 py-1 bg-[#202027] hover:bg-[#2B2B35] border border-white/10 rounded text-[11px] font-medium text-white"
                                  title="Rotacionar senha e invalidar sessões antigas"
                                >
                                  Rotacionar senha
                                </button>
                                {!isPrim ? (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      setCriticalAction({ type: 'promote_primary', targetUser: u })
                                    }
                                    className="min-h-[34px] px-2.5 py-1 bg-[#202027] hover:bg-[#DC172B] border border-white/10 rounded text-[11px] font-medium text-white"
                                  >
                                    Promover Principal
                                  </button>
                                ) : (
                                  <div className="inline-flex flex-col items-end gap-1">
                                    <button
                                      type="button"
                                      disabled={disableRevoke}
                                      onClick={() => {
                                        if (!disableRevoke) {
                                          setCriticalAction({
                                            type: 'revoke_primary',
                                            targetUser: u,
                                          });
                                        }
                                      }}
                                      title={
                                        disableRevoke
                                          ? 'Bloqueado: é obrigatório manter ao menos um Administrador Principal ativo.'
                                          : 'Revogar cargo de Administrador Principal'
                                      }
                                      className="min-h-[34px] px-2.5 py-1 bg-[#202027] hover:bg-[#DC172B] disabled:opacity-45 disabled:hover:bg-[#202027] disabled:cursor-not-allowed border border-white/10 rounded text-[11px] font-medium text-[#EF3340] hover:text-white disabled:hover:text-[#EF3340]"
                                    >
                                      Remover Principal
                                    </button>
                                    {disableRevoke && (
                                      <span className="text-[11px] text-[#A1A1AA] max-w-[230px] text-right leading-tight">
                                        {adminsState === 'ready'
                                          ? 'Bloqueado: único Principal ativo.'
                                          : 'Aguardando confirmação da lista de administradores.'}
                                      </span>
                                    )}
                                  </div>
                                )}
                              </>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}

      {/* ABA 2: Integrações */}
      {activeTab === 'integrations' && canManageIntegrationsTab && (
        <section className="space-y-5">
          {/* Cartões de Infraestrutura */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div className="bg-[#15151A] border border-white/8 rounded-lg p-4 space-y-1">
              <div className="flex items-center gap-2 text-xs text-[#A1A1AA]">
                <Activity className="w-4 h-4 text-[#EF3340]" /> Firestore (Plano Spark)
              </div>
              <p className="text-sm font-bold text-white">
                {connStatus === 'ok'
                  ? 'Conectado ao servidor'
                  : connStatus === 'checking'
                    ? 'Verificando...'
                    : 'Offline / Verificar config'}
              </p>
            </div>
            <div className="bg-[#15151A] border border-white/8 rounded-lg p-4 space-y-1">
              <div className="flex items-center gap-2 text-xs text-[#A1A1AA]">
                <ShieldCheck className="w-4 h-4 text-[#EF3340]" /> API Supercell (Brawl Stars)
              </div>
              <p className="text-sm font-bold text-white">
                {brawlStatusState === 'loading'
                  ? 'Verificando diagnóstico...'
                  : brawlDiag
                    ? brawlDiag.statusLabel
                    : 'Diagnóstico indisponível'}
              </p>
            </div>
            <div className="bg-[#15151A] border border-white/8 rounded-lg p-4 space-y-1">
              <div className="flex items-center gap-2 text-xs text-[#A1A1AA]">
                <Server className="w-4 h-4 text-[#EF3340]" /> Backend Render Starter
              </div>
              <p className="text-sm font-bold text-white">
                {brawlStatusState === 'ready'
                  ? 'API Express conectada'
                  : brawlStatusState === 'loading'
                    ? 'Verificando...'
                    : 'Verificar backend / Admin SDK'}
              </p>
            </div>
          </div>

          {/* Sequência Ponta a Ponta das Automações Brawl Stars */}
          <BrawlPipelinePanel
            refreshSignal={pipelineRefreshSignal}
            onTriggerSync={() => void handleManualBrawlSync()}
            syncBusy={syncLoading}
          />

          {/* Diagnóstico Detalhado Supercell */}
          <div className="bg-[#15151A] border border-white/8 rounded-lg p-5 space-y-5">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-white/8 pb-4">
              <div className="space-y-1">
                <h2 className="font-display text-xl font-bold text-white">
                  Diagnóstico Supercell (Brawl Stars · Ciclo 6h)
                </h2>
                <p className="text-xs text-[#A1A1AA]">
                  A integração só é considerada operacional após uma consulta real HTTP 200 com uma Brawl Tag válida.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2 shrink-0">
                <button
                  type="button"
                  disabled={syncLoading}
                  onClick={() => void loadBrawlStatus()}
                  className="inline-flex items-center gap-1.5 px-3.5 min-h-[40px] bg-[#202027] hover:bg-[#2B2B35] border border-white/10 rounded-md text-xs font-semibold text-white"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  Atualizar status
                </button>
                <button
                  type="button"
                  disabled={syncLoading}
                  onClick={() => void handleManualBrawlSync()}
                  className="inline-flex items-center gap-1.5 px-3.5 min-h-[40px] bg-[#DC172B] hover:bg-[#EF3340] disabled:opacity-50 rounded-md text-xs font-semibold text-white"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${syncLoading ? 'animate-spin' : ''}`} />
                  Sincronizar agora
                </button>
              </div>
            </div>

            {brawlStatusState === 'loading' ? (
              <LoadingSkeleton rows={2} />
            ) : brawlStatusState === 'error' ? (
              <ErrorState
                title="Não foi possível carregar o diagnóstico da Supercell"
                description={brawlStatusError}
                onRetry={() => void loadBrawlStatus()}
              />
            ) : brawlStatus && brawlDiag ? (
              <div className="space-y-4">
                <div className="bg-[#0D0D10] border border-white/8 rounded-md p-4 space-y-3">
                  <div className="flex flex-wrap items-center gap-2">
                    {brawlDiag.tone === 'success' ? (
                      <CheckCircle2 className="w-4 h-4 text-emerald-500 shrink-0" />
                    ) : brawlDiag.tone === 'danger' ? (
                      <AlertCircle className="w-4 h-4 text-[#EF3340] shrink-0" />
                    ) : (
                      <Wrench className="w-4 h-4 text-amber-400 shrink-0" />
                    )}
                    <span className="text-sm font-semibold text-white">
                      {brawlDiag.statusLabel}
                    </span>
                    {brawlDiag.httpBadge && (
                      <span className="text-xs font-mono-tabular text-[#D4D4D8]">
                        · {brawlDiag.httpBadge}
                      </span>
                    )}
                    <span className="text-xs text-[#A1A1AA]">
                      · Token no ambiente:{' '}
                      <strong className="text-white">
                        {brawlStatus.brawlTokenConfigured ? 'Presente' : 'Ausente'}
                      </strong>
                    </span>
                    <span className="text-xs text-[#A1A1AA]">
                      · Rota de saída:{' '}
                      <strong className="text-white">
                        {brawlStatus.egressProxyConfigured
                          ? 'Proxy configurado'
                          : 'Direto (IP dinâmico Render)'}
                      </strong>
                    </span>
                  </div>

                  <p className="text-xs text-[#D4D4D8] leading-relaxed">{brawlDiag.summary}</p>

                  <div className="grid grid-cols-1 md:grid-cols-3 gap-3 pt-3 border-t border-white/8 text-xs">
                    <div className="space-y-0.5">
                      <p className="text-[11px] text-[#71717A]">Estado da última tentativa</p>
                      <p className="font-mono-tabular text-white">
                        {brawlDiag.lastAttemptLabel}
                        {brawlDiag.httpBadge ? ` · ${brawlDiag.httpBadge}` : ''}
                      </p>
                      <p className="text-[11px] text-[#A1A1AA] font-mono-tabular">
                        Código interno: {brawlStatus.lastStatus}
                      </p>
                    </div>
                    <div className="space-y-0.5">
                      <p className="text-[11px] text-[#71717A]">Último sucesso confirmado</p>
                      <p className="font-mono-tabular text-white">{brawlDiag.lastSuccessLabel}</p>
                      <p className="text-[11px] text-[#A1A1AA] font-mono-tabular">
                        Ciclo: {brawlStatus.intervalHours}h · Perfis atualizados:{' '}
                        {brawlStatus.lastSuccessCount}
                      </p>
                    </div>
                    <div className="space-y-0.5">
                      <p className="text-[11px] text-[#71717A]">Próxima ação de diagnóstico</p>
                      <p className="text-[#E4E4E7] leading-snug">{brawlDiag.nextAction}</p>
                    </div>
                  </div>
                </div>

                {capabilities.isPrimaryAdmin && (
                  <form
                    onSubmit={handleTestBrawlTag}
                    className="bg-[#0D0D10] border border-white/8 rounded-md p-4 space-y-3"
                  >
                    <div className="space-y-0.5">
                      <p className="text-xs font-semibold text-white">
                        Testar consulta real na API da Supercell com uma Brawl Tag válida
                      </p>
                      <p className="text-[11px] text-[#A1A1AA]">
                        HTTP 404 (tag inexistente) não marca a integração como operacional. Use uma tag real para confirmar HTTP 200.
                      </p>
                    </div>
                    <div className="flex flex-col sm:flex-row gap-2">
                      <input
                        type="text"
                        required
                        value={testTagInput}
                        onChange={(e) => setTestTagInput(e.target.value.toUpperCase())}
                        placeholder="#2PP ou Tag real de jogador"
                        className="flex-1 min-h-[42px] bg-[#15151A] border border-white/12 rounded-md px-3 py-2 text-xs font-mono-tabular uppercase text-white focus:border-[#DC172B] focus:outline-none"
                      />
                      <button
                        type="submit"
                        disabled={syncLoading}
                        className="px-4 min-h-[42px] bg-[#202027] hover:bg-[#2B2B35] border border-white/10 rounded-md text-xs font-semibold text-white whitespace-nowrap"
                      >
                        Testar Tag na API
                      </button>
                    </div>
                  </form>
                )}
              </div>
            ) : null}
          </div>
        </section>
      )}

      {/* ABA 3: Auditoria */}
      {activeTab === 'audit' && canViewAuditTab && (
        <section className="space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h2 className="font-display text-2xl font-bold text-white flex items-center gap-2">
                <FileText className="w-5 h-5 text-[#EF3340]" />
                Logs de Auditoria Imutáveis
              </h2>
              <p className="text-xs text-[#A1A1AA]">
                Registro cronológico de ações administrativas, governança e validações competitivas.
              </p>
            </div>
            <button
              type="button"
              onClick={() => void handleExportAuditJson()}
              className="self-start sm:self-auto inline-flex items-center gap-1.5 px-3.5 min-h-[40px] bg-[#15151A] hover:bg-[#202027] border border-white/10 rounded-md text-xs font-semibold text-white"
            >
              <Download className="w-3.5 h-3.5" /> Exportar JSON
            </button>
          </div>

          {auditState === 'loading' ? (
            <LoadingSkeleton rows={4} />
          ) : auditState === 'error' ? (
            <ErrorState
              title="Falha ao carregar logs de auditoria"
              description="Verifique suas permissões de leitura ou tente atualizar a página."
            />
          ) : (
            <div className="bg-[#15151A] border border-white/8 rounded-lg p-4 space-y-2 max-h-[420px] overflow-y-auto">
              {auditLogs.length === 0 ? (
                <p className="text-xs text-[#71717A]">Nenhum evento auditado registrado ainda.</p>
              ) : (
                auditLogs.map((log) => (
                  <div
                    key={log.id}
                    className="text-xs border-b border-white/5 pb-2.5 last:border-none flex flex-col sm:flex-row sm:items-center justify-between gap-1"
                  >
                    <div className="min-w-0">
                      <span className="font-mono-tabular text-[#EF3340]">{log.action}</span>
                      <span className="text-white"> · {log.summary}</span>
                    </div>
                    <span className="font-mono-tabular text-[#71717A] shrink-0">
                      {formatFirestoreDate(log.createdAt)}
                    </span>
                  </div>
                ))
              )}
            </div>
          )}

          <PendingConfigNotice
            title="Exportação de Dados e Snapshots"
            description="No plano Firebase Spark, a exportação manual de logs de auditoria em JSON funciona diretamente pelo backend Express (/api/admin/audit-export). Snapshots gerenciados em Google Cloud Storage (GCS) permanecem desativados sem plano Blaze."
            requirements={[
              'Utilize o botão Exportar JSON acima para baixar registros de auditoria autenticados.',
              'Mantenha a rotação periódica de credenciais na aba Usuários e Cargos.',
            ]}
          />
        </section>
      )}

      {/* ABA 4: Suporte */}
      {activeTab === 'support' && (
        <section className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <form
            onSubmit={handleCreateTicket}
            className="bg-[#15151A] border border-white/8 rounded-lg p-5 space-y-3.5"
          >
            <h2 className="text-base font-bold text-white flex items-center gap-2">
              <LifeBuoy className="w-4 h-4 text-[#EF3340]" /> Abrir Ticket Técnico de Suporte
            </h2>
            <p className="text-xs text-[#A1A1AA]">
              Canal exclusivo para suporte técnico e solicitações administrativas (não é chat entre membros).
            </p>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <input
                type="text"
                required
                minLength={4}
                maxLength={120}
                value={ticketSubject}
                onChange={(e) => setTicketSubject(e.target.value)}
                placeholder="Assunto do ticket"
                className="min-h-[42px] bg-[#0D0D10] border border-white/12 rounded-md px-3 py-2 text-sm text-white focus:border-[#DC172B] focus:outline-none"
              />
              <select
                value={ticketCategory}
                onChange={(e) => setTicketCategory(e.target.value as SupportTicket['category'])}
                className="min-h-[42px] bg-[#0D0D10] border border-white/12 rounded-md px-3 py-2 text-xs text-white focus:border-[#DC172B] focus:outline-none"
              >
                <option value="acesso">Acesso e permissões</option>
                <option value="brawl_tag">Vinculação de Tag</option>
                <option value="bug">Erro técnico</option>
                <option value="integracao">Integrações</option>
                <option value="outro">Outro</option>
              </select>
            </div>
            <textarea
              rows={3}
              required
              minLength={10}
              maxLength={2000}
              value={ticketDesc}
              onChange={(e) => setTicketDesc(e.target.value)}
              placeholder="Descreva o problema técnico encontrado..."
              className="w-full bg-[#0D0D10] border border-white/12 rounded-md px-3 py-2 text-sm text-white focus:border-[#DC172B] focus:outline-none"
            />
            <button
              type="submit"
              className="px-4 min-h-[42px] bg-[#DC172B] hover:bg-[#EF3340] text-xs font-semibold text-white rounded-md"
            >
              Enviar ticket
            </button>
          </form>

          <div className="bg-[#15151A] border border-white/10 rounded-lg p-5 space-y-3">
            <h2 className="text-base font-bold text-white">
              Tickets Registrados ({tickets.length})
            </h2>
            {ticketsError ? (
              <ErrorState title="Falha ao carregar tickets" description={ticketsError} />
            ) : tickets.length === 0 ? (
              <p className="text-xs text-[#9292A0]">Nenhum ticket técnico registrado.</p>
            ) : (
              <div className="space-y-3 max-h-[460px] overflow-y-auto pr-1">
                {tickets.map((t) => {
                  const canResolve =
                    capabilities.isPrimaryAdmin ||
                    (t.status !== 'resolvido' &&
                      capabilities.permissions.includes('system.manage'));
                  const statusLabel =
                    t.status === 'resolvido'
                      ? 'Resolvido'
                      : t.status === 'em_andamento'
                        ? 'Em andamento'
                        : 'Aberto';
                  const statusColor =
                    t.status === 'resolvido'
                      ? 'text-emerald-400'
                      : t.status === 'em_andamento'
                        ? 'text-amber-300'
                        : 'text-[#EF3340]';
                  const isBusy = updatingTicketId === t.id;
                  return (
                    <div
                      key={t.id}
                      className="bg-[#0D0D10] border border-white/10 rounded-md p-3.5 space-y-2"
                    >
                      <div className="flex items-start justify-between gap-2 text-xs">
                        <div className="min-w-0">
                          <span className="font-semibold text-white">{t.subject}</span>
                          <p className="text-[11px] text-[#9292A0] mt-0.5">
                            {t.requesterName || 'Integrante'} · {formatFirestoreDate(t.createdAt)}
                          </p>
                        </div>
                        <span className={`${statusColor} font-semibold shrink-0`}>
                          {statusLabel}
                        </span>
                      </div>
                      <p className="text-xs text-[#B4B4C0] leading-relaxed">{t.description}</p>
                      {t.adminResolution && (
                        <div className="bg-[#15151A] border border-white/8 rounded px-3 py-2 text-xs text-[#D4D4D8]">
                          <span className="text-[11px] font-semibold text-emerald-400 block mb-0.5">
                            Resolução registrada
                          </span>
                          {t.adminResolution}
                        </div>
                      )}
                      {canResolve && t.status !== 'resolvido' && (
                        <div className="pt-2 border-t border-white/8 space-y-2">
                          <input
                            type="text"
                            maxLength={1500}
                            value={resolutionDrafts[t.id] ?? t.adminResolution ?? ''}
                            onChange={(e) =>
                              setResolutionDrafts((prev) => ({
                                ...prev,
                                [t.id]: e.target.value,
                              }))
                            }
                            placeholder="Nota de atendimento / resolução (opcional)"
                            className="w-full min-h-[36px] bg-[#15151A] border border-white/12 rounded px-2.5 text-xs text-white placeholder:text-[#9292A0]"
                          />
                          <div className="flex flex-wrap items-center gap-2">
                            {t.status === 'aberto' && (
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => void handleUpdateTicketStatus(t, 'em_andamento')}
                                className="px-3 min-h-[34px] bg-[#202027] hover:bg-[#2B2B35] border border-white/10 disabled:opacity-50 rounded text-[11px] font-semibold text-white"
                              >
                                Em andamento
                              </button>
                            )}
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => void handleUpdateTicketStatus(t, 'resolvido')}
                              className="px-3 min-h-[34px] bg-[#DC172B] hover:bg-[#EF3340] disabled:opacity-50 rounded text-[11px] font-semibold text-white"
                            >
                              {isBusy ? 'Salvando...' : 'Marcar como resolvido'}
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </section>
      )}

      {/* Modal de Reautenticação Recente para Ações Críticas */}
      {criticalAction && (
        <div
          className="fixed inset-0 z-50 bg-black/80 flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
        >
          <form
            onSubmit={executeCriticalAdminAction}
            className="w-full max-w-md bg-[#15151A] border border-[#DC172B] rounded-lg p-6 space-y-4"
          >
            <div className="flex items-center gap-2.5 text-[#EF3340]">
              {criticalAction.type === 'rotate_password' ? (
                <KeyRound className="w-5 h-5" />
              ) : (
                <ShieldAlert className="w-5 h-5" />
              )}
              <h3 className="text-lg font-bold text-white">Confirmação Crítica e Reautenticação</h3>
            </div>
            <p className="text-xs text-[#A1A1AA] leading-relaxed">
              Você está prestes a{' '}
              <strong className="text-white">
                {criticalAction.type === 'promote_primary'
                  ? `promover ${criticalAction.targetUser.displayName} a Administrador Principal`
                  : criticalAction.type === 'revoke_primary'
                    ? `remover ${criticalAction.targetUser.displayName} da lista de Administradores Principais`
                    : `rotacionar a senha e revogar sessões antigas de ${criticalAction.targetUser.displayName}`}
              </strong>
              . Esta ação exige reautenticação recente e execução autorizada no servidor.
            </p>
            {criticalAction.type === 'rotate_password' && (
              <input
                type="password"
                minLength={8}
                value={newRotatedPassword}
                onChange={(e) => setNewRotatedPassword(e.target.value)}
                placeholder="Nova senha (deixe em branco para gerar aleatória)"
                className="w-full min-h-[42px] bg-[#0D0D10] border border-white/12 rounded-md px-3 py-2 text-sm text-white"
              />
            )}
            <input
              type="password"
              required
              value={reauthPassword}
              onChange={(e) => setReauthPassword(e.target.value)}
              placeholder="Confirme sua senha atual de administrador"
              className="w-full min-h-[42px] bg-[#0D0D10] border border-white/12 rounded-md px-3 py-2 text-sm text-white"
            />
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setCriticalAction(null)}
                className="px-4 min-h-[40px] bg-[#202027] text-xs font-medium rounded-md text-white"
              >
                Cancelar
              </button>
              <button
                type="submit"
                className="px-4 min-h-[40px] bg-[#DC172B] hover:bg-[#EF3340] text-xs font-semibold text-white rounded-md"
              >
                Reautenticar e confirmar
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
