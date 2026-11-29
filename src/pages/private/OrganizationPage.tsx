import React, { useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import {
  Archive,
  ArrowRight,
  Ban,
  CalendarClock,
  Check,
  Copy,
  Eye,
  EyeOff,
  MailPlus,
  Pencil,
  Plus,
  Search,
  Settings2,
  ShieldAlert,
  Trash2,
  UserMinus,
  UserPlus,
  Users,
  X,
} from 'lucide-react';
import {
  collection,
  doc,
  limit,
  onSnapshot,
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
import { formatTeamRoleLabel } from '../../lib/panelNavigation';
import {
  isAdminOnlyProfile,
  validateBrawlTagFormat,
} from '../../lib/memberEligibility';
import {
  buildMemberDirectory,
  filterMemberDirectory,
  formatTeamVisibilityLabel,
  isTeamActive,
  resolveTeamVisibility,
  slugifyTeamId,
  type SelectableMember,
} from '../../lib/organizationHelpers';
import { EmptyState, ErrorState, LoadingSkeleton } from '../../components/common/StateViews';
import {
  AdminFeedbackBanner,
  AdminInlineConfirm,
  AdminPageHeader,
  AdminTabs,
} from '../../components/common/AdminUi';
import {
  BLUEPRINT_LIMITS,
  formatPlayerCode,
  type Invitation,
  type PublicProfile,
  type Team,
  type TeamMembership,
  type UserPrivate,
  type UserRole,
} from '../../types/nxf';

type QueryState<T> =
  | { status: 'loading' }
  | { status: 'ready'; data: T }
  | { status: 'error'; message: string };

type OrgSectionTab = 'teams' | 'members' | 'invitations';
type TeamFilter = 'all' | 'active' | 'no_roster' | 'public' | 'internal' | 'archived';
type TeamWorkspaceTab = 'roster' | 'settings';
type MemberFilter = 'all' | 'sporting' | 'admin_only';
type InvitationFilter = 'pending' | 'all';

interface TeamRecord extends Team {
  rawHasIdField?: boolean;
  rawHasCreatedAt?: boolean;
}

interface TeamDeletionImpact {
  teamId: string;
  teamName: string;
  active: boolean;
  isPublic: boolean;
  activeMemberships: Array<{ uid: string; nickname: string; roleInTeam: string }>;
  historicalMembershipsCount: number;
  matchesCount: number;
  trainingsCount: number;
  vacanciesCount: number;
  applicationsCount: number;
  tournamentsCount: number;
  canDelete: boolean;
  blockingReasons: string[];
}

interface CreatedMemberCredentials {
  uid: string;
  displayName: string;
  code: string;
  loginEmail: string;
  temporaryPassword: string;
  isAdminOnly: boolean;
  teamId?: string;
  teamName?: string;
}

const INVITATION_STATUS_LABELS: Record<Invitation['status'], string> = {
  pending: 'Pendente',
  accepted: 'Aceito',
  revoked: 'Cancelado',
  expired: 'Expirado',
};

function formatFirestoreErrorMessage(err: unknown, fallback: string): string {
  if (err && typeof err === 'object' && 'code' in err) {
    const code = String((err as { code?: unknown }).code || '');
    if (code === 'permission-denied') {
      return 'Permissão negada pelo Firestore. Verifique seu cargo ou se o documento legado possui os campos obrigatórios.';
    }
    if (code === 'unavailable') {
      return 'Serviço do Firestore temporariamente indisponível. Tente novamente em instantes.';
    }
  }
  if (err instanceof Error && err.message) return err.message;
  return fallback;
}

export function OrganizationPage() {
  const { firebaseUser, capabilities } = useAuth();
  const [searchParams, setSearchParams] = useSearchParams();
  const [reloadKey, setReloadKey] = useState(0);

  // Estados explícitos de leitura
  const [teamsState, setTeamsState] = useState<QueryState<TeamRecord[]>>({ status: 'loading' });
  const [membershipsState, setMembershipsState] = useState<QueryState<TeamMembership[]>>({
    status: 'loading',
  });
  const [invitationsState, setInvitationsState] = useState<QueryState<Invitation[]>>({
    status: 'loading',
  });
  const [usersDirState, setUsersDirState] = useState<QueryState<UserPrivate[]>>({
    status: 'ready',
    data: [],
  });
  const [publicProfilesDirState, setPublicProfilesDirState] = useState<
    QueryState<PublicProfile[]>
  >({
    status: 'ready',
    data: [],
  });

  // Permissões reais alinhadas a firestore.rules e backend
  const canCreateTeams =
    capabilities.isPrimaryAdmin || capabilities.permissions.includes('teams.manage');
  const canEditAnyTeam =
    capabilities.isPrimaryAdmin || capabilities.permissions.includes('teams.manage');
  const canManageMembers =
    capabilities.isPrimaryAdmin || capabilities.permissions.includes('users.manage');
  const hasGlobalRosterAuthority =
    capabilities.isPrimaryAdmin ||
    capabilities.permissions.includes('teams.manage') ||
    capabilities.permissions.includes('users.manage');
  const canReadUsersDirectory =
    capabilities.isPrimaryAdmin ||
    capabilities.permissions.includes('users.read') ||
    capabilities.permissions.includes('users.manage');
  const canLoadDirectory = hasGlobalRosterAuthority || capabilities.isManager;

  // Navegação principal por abas (Equipes | Integrantes | Convites)
  const availableMainTabs = useMemo(() => {
    const list: Array<{ id: OrgSectionTab; label: string }> = [
      { id: 'teams', label: 'Equipes e Elencos' },
    ];
    if (canReadUsersDirectory) {
      list.push({ id: 'members', label: 'Integrantes Ativos' });
    }
    if (capabilities.isAnyAdmin) {
      list.push({ id: 'invitations', label: 'Convites' });
    }
    return list;
  }, [canReadUsersDirectory, capabilities.isAnyAdmin]);

  const rawSectionTab = searchParams.get('tab') as OrgSectionTab | null;
  const activeSection: OrgSectionTab = availableMainTabs.some((t) => t.id === rawSectionTab)
    ? (rawSectionTab as OrgSectionTab)
    : 'teams';

  const setActiveSection = (tab: OrgSectionTab) => {
    const next = new URLSearchParams(searchParams);
    next.set('tab', tab);
    setSearchParams(next, { replace: true });
    setActiveDrawer('none');
  };

  // Navegação da aba Equipes
  const [teamSearch, setTeamSearch] = useState('');
  const [teamFilter, setTeamFilter] = useState<TeamFilter>('active');
  const [selectedTeamId, setSelectedTeamId] = useState<string>(
    () => searchParams.get('team') || ''
  );
  const [teamWorkspaceTab, setTeamWorkspaceTab] = useState<TeamWorkspaceTab>('roster');

  // Painel de criação/ação sob demanda (abre somente quando escolhido)
  const [activeDrawer, setActiveDrawer] = useState<
    'none' | 'create_team' | 'register_member' | 'invite'
  >('none');

  // Formulário: Nova equipe
  const [newTeamName, setNewTeamName] = useState('');
  const [newTeamCategory, setNewTeamCategory] = useState('Principal');
  const [newTeamDesc, setNewTeamDesc] = useState('');
  const [newTeamIsPublic, setNewTeamIsPublic] = useState(true);
  const [creatingTeam, setCreatingTeam] = useState(false);

  // Formulário: Editar equipe
  const [editName, setEditName] = useState('');
  const [editCategory, setEditCategory] = useState('');
  const [editDesc, setEditDesc] = useState('');
  const [editIsPublic, setEditIsPublic] = useState(true);
  const [editActive, setEditActive] = useState(true);
  const [savingTeamEdit, setSavingTeamEdit] = useState(false);

  // Fluxo: Arquivar ou Apagar equipe com inspeção de impacto
  const [teamArchiveConfirmId, setTeamArchiveConfirmId] = useState<string | null>(null);
  const [archivingTeam, setArchivingTeam] = useState(false);
  const [deleteImpactState, setDeleteImpactState] = useState<
    | { status: 'idle' }
    | { status: 'loading'; teamId: string }
    | { status: 'ready'; data: TeamDeletionImpact }
    | { status: 'error'; message: string }
  >({ status: 'idle' });
  const [deletingTeam, setDeletingTeam] = useState(false);

  // Formulário: Vincular membro ao elenco
  const [showAddRosterForm, setShowAddRosterForm] = useState(false);
  const [memberSearch, setMemberSearch] = useState('');
  const [selectedMember, setSelectedMember] = useState<SelectableMember | null>(null);
  const [manualUidMode, setManualUidMode] = useState(false);
  const [manualUid, setManualUid] = useState('');
  const [memberNickname, setMemberNickname] = useState('');
  const [memberRole, setMemberRole] = useState<TeamMembership['roleInTeam']>('starter');
  const [savingMembership, setSavingMembership] = useState(false);
  const [confirmEndKey, setConfirmEndKey] = useState<string | null>(null);
  const [endingMembershipKey, setEndingMembershipKey] = useState<string | null>(null);

  // Aba Integrantes: busca, filtro, cadastro aprovado e remoção segura
  const [membersSearch, setMembersSearch] = useState('');
  const [memberFilter, setMemberFilter] = useState<MemberFilter>('all');
  const [regFullName, setRegFullName] = useState('');
  const [regDisplayName, setRegDisplayName] = useState('');
  const [regEmail, setRegEmail] = useState('');
  const [regRole, setRegRole] = useState<UserRole>('player');
  const [regBrawlTag, setRegBrawlTag] = useState('');
  const [regTeamId, setRegTeamId] = useState('');
  const [regTeamRole, setRegTeamRole] = useState<TeamMembership['roleInTeam']>('starter');
  const [registeringMember, setRegisteringMember] = useState(false);
  const [createdCredentials, setCreatedCredentials] = useState<CreatedMemberCredentials | null>(
    null
  );
  const [copiedCreds, setCopiedCreds] = useState(false);
  const [confirmRemoveMember, setConfirmRemoveMember] = useState<UserPrivate | null>(null);
  const [removingMemberUid, setRemovingMemberUid] = useState<string | null>(null);

  // Aba Convites: emissão e cancelamento
  const [invitationFilter, setInvitationFilter] = useState<InvitationFilter>('pending');
  const [inviteCode, setInviteCode] = useState('');
  const [inviteRole, setInviteRole] = useState<UserRole>('player');
  const [inviteTeamId, setInviteTeamId] = useState('');
  const [inviteTeamRole, setInviteTeamRole] =
    useState<TeamMembership['roleInTeam']>('starter');
  const [sendingInvite, setSendingInvite] = useState(false);
  const [confirmCancelInvitation, setConfirmCancelInvitation] = useState<Invitation | null>(null);
  const [cancelingInvitationId, setCancelingInvitationId] = useState<string | null>(null);

  // Feedback global
  const [feedback, setFeedback] = useState('');
  const [errorMsg, setErrorMsg] = useState('');

  const teams = useMemo(
    () => (teamsState.status === 'ready' ? teamsState.data : []),
    [teamsState]
  );

  const memberships = useMemo(
    () => (membershipsState.status === 'ready' ? membershipsState.data : []),
    [membershipsState]
  );

  const invitations = useMemo(
    () => (invitationsState.status === 'ready' ? invitationsState.data : []),
    [invitationsState]
  );

  const usersList = useMemo(
    () => (usersDirState.status === 'ready' ? usersDirState.data : []),
    [usersDirState]
  );

  const managedTeamIds = useMemo(() => {
    if (!firebaseUser) return new Set<string>();
    return new Set(
      memberships
        .filter(
          (m) =>
            m.uid === firebaseUser.uid &&
            m.status === 'active' &&
            m.roleInTeam === 'manager'
        )
        .map((m) => m.teamId)
    );
  }, [firebaseUser, memberships]);

  const canManageTeamRoster = (teamId: string) =>
    hasGlobalRosterAuthority || (capabilities.isManager && managedTeamIds.has(teamId));

  const canEditTeam = (teamId: string) =>
    canEditAnyTeam || (capabilities.isManager && managedTeamIds.has(teamId));

  // Assinaturas principais
  useEffect(() => {
    if (!firebaseUser) return;
    const unsubs: Array<() => void> = [];

    setTeamsState({ status: 'loading' });
    setMembershipsState({ status: 'loading' });

    unsubs.push(
      onSnapshot(
        collection(db, 'teams'),
        (snap) => {
          const list: TeamRecord[] = snap.docs
            .map((d) => {
              const raw = d.data() as Record<string, unknown>;
              return {
                ...(raw as Omit<Team, 'id'>),
                id: d.id,
                name: typeof raw.name === 'string' && raw.name.trim() ? raw.name : d.id,
                category: typeof raw.category === 'string' ? raw.category : '',
                rawHasIdField: typeof raw.id === 'string' && raw.id === d.id,
                rawHasCreatedAt: Boolean(raw.createdAt),
              };
            })
            .sort((a, b) => a.name.localeCompare(b.name, 'pt-BR', { sensitivity: 'base' }));
          setTeamsState({ status: 'ready', data: list });
        },
        (err) => {
          setTeamsState({
            status: 'error',
            message: formatFirestoreErrorMessage(
              err,
              'Não foi possível carregar a lista de equipes.'
            ),
          });
        }
      )
    );

    unsubs.push(
      onSnapshot(
        query(collection(db, 'teamMemberships'), where('status', '==', 'active')),
        (snap) => {
          const list = snap.docs.map((d) => ({
            id: d.id,
            ...(d.data() as TeamMembership),
          }));
          setMembershipsState({ status: 'ready', data: list });
        },
        (err) => {
          setMembershipsState({
            status: 'error',
            message: formatFirestoreErrorMessage(
              err,
              'Não foi possível carregar os vínculos de elenco ativos.'
            ),
          });
        }
      )
    );

    if (capabilities.isAnyAdmin) {
      setInvitationsState({ status: 'loading' });
      unsubs.push(
        onSnapshot(
          collection(db, 'invitations'),
          (snap) => {
            const list = snap.docs
              .map((d) => ({
                id: d.id,
                ...(d.data() as Invitation),
              }))
              .sort((a, b) => {
                if (a.status === 'pending' && b.status !== 'pending') return -1;
                if (b.status === 'pending' && a.status !== 'pending') return 1;
                return (b.id || '').localeCompare(a.id || '');
              });
            setInvitationsState({ status: 'ready', data: list });
          },
          (err) => {
            setInvitationsState({
              status: 'error',
              message: formatFirestoreErrorMessage(
                err,
                'Não foi possível carregar os convites emitidos.'
              ),
            });
          }
        )
      );
    } else {
      setInvitationsState({ status: 'ready', data: [] });
    }

    return () => {
      unsubs.forEach((fn) => fn());
    };
  }, [capabilities.isAnyAdmin, firebaseUser, reloadKey]);

  // Diretório de membros (escopo autorizado nas regras)
  useEffect(() => {
    if (!firebaseUser || !canLoadDirectory) {
      setUsersDirState({ status: 'ready', data: [] });
      setPublicProfilesDirState({ status: 'ready', data: [] });
      return;
    }

    const unsubs: Array<() => void> = [];

    if (canReadUsersDirectory) {
      setUsersDirState({ status: 'loading' });
      unsubs.push(
        onSnapshot(
          query(collection(db, 'users'), limit(200)),
          (snap) => {
            const list = snap.docs.map((d) => ({
              uid: d.id,
              ...(d.data() as Omit<UserPrivate, 'uid'>),
            }));
            setUsersDirState({ status: 'ready', data: list });
          },
          (err) => {
            setUsersDirState({
              status: 'error',
              message: formatFirestoreErrorMessage(
                err,
                'Não foi possível carregar o diretório de contas.'
              ),
            });
          }
        )
      );
    } else {
      setUsersDirState({ status: 'ready', data: [] });
    }

    setPublicProfilesDirState({ status: 'loading' });
    const profilesQuery = capabilities.isAnyAdmin
      ? query(collection(db, 'publicProfiles'), limit(200))
      : query(
          collection(db, 'publicProfiles'),
          where('isActiveMember', '==', true),
          where('moderationStatus', '==', 'approved'),
          limit(200)
        );

    unsubs.push(
      onSnapshot(
        profilesQuery,
        (snap) => {
          const list = snap.docs.map((d) => ({
            uid: d.id,
            ...(d.data() as Omit<PublicProfile, 'uid'>),
          }));
          setPublicProfilesDirState({ status: 'ready', data: list });
        },
        (err) => {
          setPublicProfilesDirState({
            status: 'error',
            message: formatFirestoreErrorMessage(
              err,
              'Não foi possível carregar perfis públicos para seleção.'
            ),
          });
        }
      )
    );

    return () => {
      unsubs.forEach((fn) => fn());
    };
  }, [capabilities.isAnyAdmin, canLoadDirectory, canReadUsersDirectory, firebaseUser, reloadKey]);

  // Sincronização de ?team=<id> na URL
  useEffect(() => {
    const paramTeam = searchParams.get('team');
    if (paramTeam && teams.some((t) => t.id === paramTeam)) {
      setSelectedTeamId(paramTeam);
      return;
    }
    if (teams.length > 0 && (!selectedTeamId || !teams.some((t) => t.id === selectedTeamId))) {
      const firstActive = teams.find((t) => isTeamActive(t)) || teams[0];
      setSelectedTeamId(firstActive.id);
    }
  }, [searchParams, selectedTeamId, teams]);

  const selectedTeam = useMemo(
    () => teams.find((t) => t.id === selectedTeamId) || null,
    [selectedTeamId, teams]
  );

  useEffect(() => {
    if (!selectedTeam) return;
    setEditName(selectedTeam.name || '');
    setEditCategory(selectedTeam.category || '');
    setEditDesc(selectedTeam.description || '');
    setEditIsPublic(selectedTeam.isPublic !== false);
    setEditActive(isTeamActive(selectedTeam));
    setConfirmEndKey(null);
    setTeamArchiveConfirmId(null);
    setDeleteImpactState({ status: 'idle' });
    if (!canEditTeam(selectedTeam.id)) {
      setTeamWorkspaceTab('roster');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    selectedTeam?.id,
    selectedTeam?.name,
    selectedTeam?.category,
    selectedTeam?.description,
    selectedTeam?.isPublic,
    selectedTeam?.active,
  ]);

  const rosterCountByTeam = useMemo(() => {
    const counts = new Map<string, number>();
    if (membershipsState.status !== 'ready') return counts;
    for (const m of membershipsState.data) {
      counts.set(m.teamId, (counts.get(m.teamId) || 0) + 1);
    }
    return counts;
  }, [membershipsState]);

  const filteredTeams = useMemo(() => {
    const q = teamSearch.trim().toLowerCase();
    return teams.filter((t) => {
      const activeFlag = isTeamActive(t);
      if (q) {
        const matchesName = (t.name || '').toLowerCase().includes(q);
        const matchesCategory = (t.category || '').toLowerCase().includes(q);
        const matchesId = t.id.toLowerCase().includes(q);
        if (!matchesName && !matchesCategory && !matchesId) return false;
      }
      if (teamFilter === 'active') return activeFlag;
      if (teamFilter === 'archived') return !activeFlag;
      if (teamFilter === 'no_roster') {
        if (membershipsState.status !== 'ready') return false;
        return activeFlag && (rosterCountByTeam.get(t.id) || 0) === 0;
      }
      if (teamFilter === 'public') return activeFlag && resolveTeamVisibility(t) === 'public';
      if (teamFilter === 'internal') return activeFlag && resolveTeamVisibility(t) === 'internal';
      return true;
    });
  }, [membershipsState.status, rosterCountByTeam, teamFilter, teamSearch, teams]);

  const activeTeamsCount = useMemo(() => teams.filter((t) => isTeamActive(t)).length, [teams]);
  const archivedTeamsCount = useMemo(() => teams.filter((t) => !isTeamActive(t)).length, [teams]);
  const teamsWithoutRosterCount = useMemo(() => {
    if (teamsState.status !== 'ready' || membershipsState.status !== 'ready') return null;
    return teams.filter((t) => isTeamActive(t) && (rosterCountByTeam.get(t.id) || 0) === 0).length;
  }, [membershipsState.status, rosterCountByTeam, teams, teamsState.status]);

  const selectedTeamRoster = useMemo(() => {
    if (!selectedTeam || membershipsState.status !== 'ready') return [];
    return membershipsState.data
      .filter((m) => m.teamId === selectedTeam.id)
      .sort((a, b) => a.nickname.localeCompare(b.nickname, 'pt-BR', { sensitivity: 'base' }));
  }, [membershipsState, selectedTeam]);

  const selectedTeamRosterUidSet = useMemo(
    () => new Set(selectedTeamRoster.map((m) => m.uid)),
    [selectedTeamRoster]
  );

  const memberDirectory = useMemo(
    () =>
      buildMemberDirectory({
        users: usersDirState.status === 'ready' ? usersDirState.data : [],
        publicProfiles:
          publicProfilesDirState.status === 'ready' ? publicProfilesDirState.data : [],
        memberships: membershipsState.status === 'ready' ? membershipsState.data : [],
      }),
    [membershipsState, publicProfilesDirState, usersDirState]
  );

  const filteredDirectory = useMemo(
    () => filterMemberDirectory(memberDirectory, memberSearch).slice(0, 8),
    [memberDirectory, memberSearch]
  );

  const teamNameById = useMemo(() => {
    const map = new Map<string, string>();
    for (const t of teams) map.set(t.id, t.name || t.id);
    return map;
  }, [teams]);

  // Integrantes ativos (separa esportivos vs perfis exclusivamente administrativos)
  const activeMembers = useMemo(() => {
    return usersList
      .filter((u) => u.status === 'active' && u.roles.some((r) => r !== 'candidate'))
      .map((u) => ({
        user: u,
        adminOnly: isAdminOnlyProfile(u, memberships),
      }))
      .sort((a, b) =>
        (a.user.displayName || '').localeCompare(b.user.displayName || '', 'pt-BR', {
          sensitivity: 'base',
        })
      );
  }, [memberships, usersList]);

  const sportingMembersCount = useMemo(
    () => activeMembers.filter((m) => !m.adminOnly).length,
    [activeMembers]
  );
  const adminOnlyMembersCount = useMemo(
    () => activeMembers.filter((m) => m.adminOnly).length,
    [activeMembers]
  );

  const filteredActiveMembers = useMemo(() => {
    const q = membersSearch.trim().toLowerCase();
    return activeMembers.filter(({ user, adminOnly }) => {
      if (memberFilter === 'sporting' && adminOnly) return false;
      if (memberFilter === 'admin_only' && !adminOnly) return false;
      if (!q) return true;
      return (
        (user.displayName || '').toLowerCase().includes(q) ||
        (user.fullName || '').toLowerCase().includes(q) ||
        (user.code || '').toLowerCase().includes(q) ||
        (user.brawlTag || '').toLowerCase().includes(q)
      );
    });
  }, [activeMembers, memberFilter, membersSearch]);

  const pendingInvitationsCount = useMemo(
    () => invitations.filter((inv) => inv.status === 'pending').length,
    [invitations]
  );

  const visibleInvitations = useMemo(
    () =>
      invitationFilter === 'pending'
        ? invitations.filter((inv) => inv.status === 'pending')
        : invitations,
    [invitationFilter, invitations]
  );

  const handleSelectTeam = (teamId: string) => {
    setSelectedTeamId(teamId);
    setConfirmEndKey(null);
    setTeamArchiveConfirmId(null);
    setDeleteImpactState({ status: 'idle' });
    const next = new URLSearchParams(searchParams);
    next.set('team', teamId);
    setSearchParams(next, { replace: true });
  };

  const handlePickMember = (member: SelectableMember) => {
    setSelectedMember(member);
    setManualUidMode(false);
    setManualUid('');
    setMemberNickname(member.displayName.slice(0, BLUEPRINT_LIMITS.NICKNAME_MAX));
    setMemberSearch('');
  };

  const handleCreateTeam = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!firebaseUser || !canCreateTeams) return;
    setErrorMsg('');
    setFeedback('');

    const cleanName = newTeamName.trim().slice(0, BLUEPRINT_LIMITS.TEAM_NAME_MAX);
    const cleanCategory = newTeamCategory.trim().slice(0, 40);
    const cleanDesc = newTeamDesc.trim().slice(0, BLUEPRINT_LIMITS.TEAM_DESC_MAX);
    const slugId = slugifyTeamId(cleanName);

    if (cleanName.length < 2 || cleanCategory.length < 2 || slugId.length < 2) {
      setErrorMsg('Informe nome e categoria válidos para criar a equipe.');
      return;
    }
    if (teams.some((t) => t.id === slugId)) {
      setErrorMsg(`Já existe uma equipe com o identificador "${slugId}".`);
      return;
    }

    setCreatingTeam(true);
    try {
      await setDoc(doc(db, 'teams', slugId), {
        id: slugId,
        name: cleanName,
        category: cleanCategory,
        description: cleanDesc,
        isPublic: newTeamIsPublic,
        active: true,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      setNewTeamName('');
      setNewTeamCategory('Principal');
      setNewTeamDesc('');
      setNewTeamIsPublic(true);
      setActiveDrawer('none');
      setTeamFilter('active');
      handleSelectTeam(slugId);
      setFeedback(`Equipe "${cleanName}" criada com sucesso (ID: ${slugId}).`);
    } catch (err) {
      setErrorMsg(
        formatFirestoreErrorMessage(err, 'Não foi possível criar a equipe no Firestore.')
      );
    } finally {
      setCreatingTeam(false);
    }
  };

  const handleUpdateTeam = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedTeam || !canEditTeam(selectedTeam.id)) return;
    setErrorMsg('');
    setFeedback('');

    const cleanName = editName.trim().slice(0, BLUEPRINT_LIMITS.TEAM_NAME_MAX);
    const cleanCategory = editCategory.trim().slice(0, 40);
    const cleanDesc = editDesc.trim().slice(0, BLUEPRINT_LIMITS.TEAM_DESC_MAX);

    if (cleanName.length < 2 || cleanCategory.length < 2) {
      setErrorMsg('Nome e categoria devem ter pelo menos 2 caracteres.');
      return;
    }

    setSavingTeamEdit(true);
    try {
      await updateDoc(doc(db, 'teams', selectedTeam.id), {
        name: cleanName,
        category: cleanCategory,
        description: cleanDesc,
        isPublic: editIsPublic,
        active: editActive,
        updatedAt: serverTimestamp(),
      });
      setFeedback(`Alterações da equipe "${cleanName}" salvas com sucesso.`);
    } catch (err) {
      setErrorMsg(
        formatFirestoreErrorMessage(err, 'Não foi possível salvar as alterações da equipe.')
      );
    } finally {
      setSavingTeamEdit(false);
    }
  };

  const handleArchiveTeam = async (team: TeamRecord) => {
    setErrorMsg('');
    setFeedback('');
    setArchivingTeam(true);
    try {
      await apiFetch(`/api/teams/${encodeURIComponent(team.id)}/archive`, {
        method: 'POST',
      });
      setTeamArchiveConfirmId(null);
      setDeleteImpactState({ status: 'idle' });
      setFeedback(
        `Equipe "${team.name}" arquivada com segurança. Ela foi ocultada do portal público e todo o histórico competitivo foi preservado.`
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Erro ao arquivar equipe no servidor.');
    } finally {
      setArchivingTeam(false);
    }
  };

  const handleInspectDeleteImpact = async (team: TeamRecord) => {
    setErrorMsg('');
    setFeedback('');
    setTeamArchiveConfirmId(null);
    setDeleteImpactState({ status: 'loading', teamId: team.id });
    try {
      const data = await apiFetch<TeamDeletionImpact>(
        `/api/teams/${encodeURIComponent(team.id)}/delete-impact`
      );
      setDeleteImpactState({ status: 'ready', data });
    } catch (err) {
      setDeleteImpactState({
        status: 'error',
        message:
          err instanceof Error
            ? err.message
            : 'Não foi possível verificar os vínculos da equipe.',
      });
    }
  };

  const handleConfirmDeleteTeam = async (teamId: string, teamName: string) => {
    setErrorMsg('');
    setFeedback('');
    setDeletingTeam(true);
    try {
      await apiFetch(`/api/teams/${encodeURIComponent(teamId)}`, {
        method: 'DELETE',
      });
      setDeleteImpactState({ status: 'idle' });
      setSelectedTeamId('');
      setFeedback(`Equipe "${teamName}" apagada definitivamente sem comprometer histórico.`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Erro ao apagar equipe.');
    } finally {
      setDeletingTeam(false);
    }
  };

  const handleAddMembership = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedTeam || !canManageTeamRoster(selectedTeam.id)) return;
    setErrorMsg('');
    setFeedback('');

    const resolvedUid = manualUidMode ? manualUid.trim() : selectedMember?.uid || '';
    const cleanNickname = memberNickname.trim().slice(0, BLUEPRINT_LIMITS.NICKNAME_MAX);

    if (!resolvedUid) {
      setErrorMsg('Selecione um integrante na lista ou informe um UID válido.');
      return;
    }
    if (cleanNickname.length < 2) {
      setErrorMsg('Informe o nickname do integrante no elenco (mínimo 2 caracteres).');
      return;
    }

    setSavingMembership(true);
    try {
      await apiFetch(`/api/teams/${encodeURIComponent(selectedTeam.id)}/memberships`, {
        method: 'POST',
        body: {
          uid: resolvedUid,
          nickname: cleanNickname,
          roleInTeam: memberRole,
        },
      });
      setSelectedMember(null);
      setManualUid('');
      setManualUidMode(false);
      setMemberNickname('');
      setMemberSearch('');
      setShowAddRosterForm(false);
      setFeedback(
        `Vínculo de "${cleanNickname}" (${formatTeamRoleLabel(memberRole)}) salvo na equipe ${selectedTeam.name}.`
      );
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : 'Não foi possível salvar o vínculo de elenco no servidor.'
      );
    } finally {
      setSavingMembership(false);
    }
  };

  const handleEndMembership = async (m: TeamMembership) => {
    if (!m.teamId || !m.uid || !canManageTeamRoster(m.teamId)) return;
    const key = m.id || `${m.teamId}_${m.uid}`;
    setErrorMsg('');
    setFeedback('');
    setEndingMembershipKey(key);
    try {
      await apiFetch(
        `/api/teams/${encodeURIComponent(m.teamId)}/memberships/${encodeURIComponent(m.uid)}/end`,
        { method: 'POST' }
      );
      setConfirmEndKey(null);
      setFeedback(`Vínculo de ${m.nickname} encerrado e equipes do usuário sincronizadas.`);
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : 'Não foi possível encerrar o vínculo de elenco no servidor.'
      );
    } finally {
      setEndingMembershipKey(null);
    }
  };

  const handleRegisterApprovedMember = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canManageMembers) return;
    setErrorMsg('');
    setFeedback('');
    setCreatedCredentials(null);

    const isAdminOnlyNew =
      (regRole === 'primary_admin' || regRole === 'delegated_admin') && !regTeamId;

    if (regBrawlTag.trim()) {
      const check = validateBrawlTagFormat(regBrawlTag);
      if (!check.valid) {
        setErrorMsg(check.error || 'Formato de Brawl Tag inválido.');
        return;
      }
    }

    setRegisteringMember(true);
    try {
      const res = await apiFetch<{
        ok: boolean;
        uid: string;
        code: string;
        loginEmail: string;
        temporaryPassword: string;
        isAdminOnly: boolean;
      }>('/api/admin/members/pre-approve', {
        method: 'POST',
        body: {
          fullName: regFullName.trim(),
          displayName: regDisplayName.trim(),
          email: regEmail.trim() || undefined,
          brawlTag: regBrawlTag.trim() || undefined,
          role: regRole,
          teamId: regTeamId || undefined,
          roleInTeam: regTeamId ? regTeamRole : 'none',
        },
      });
      const linkedTeamId = regTeamId || undefined;
      const linkedTeamName = linkedTeamId
        ? teamNameById.get(linkedTeamId) || linkedTeamId
        : undefined;
      setCreatedCredentials({
        uid: res.uid,
        displayName: regDisplayName.trim(),
        code: res.code,
        loginEmail: res.loginEmail,
        temporaryPassword: res.temporaryPassword,
        isAdminOnly: res.isAdminOnly ?? isAdminOnlyNew,
        teamId: linkedTeamId,
        teamName: linkedTeamName,
      });
      setRegFullName('');
      setRegDisplayName('');
      setRegEmail('');
      setRegBrawlTag('');
      setRegTeamId('');
      setActiveDrawer('none');
      setFeedback(
        linkedTeamName
          ? `Integrante "${regDisplayName.trim()}" cadastrado e vinculado à equipe ${linkedTeamName}. Compartilhe as credenciais abaixo ou abra o elenco.`
          : `Integrante "${regDisplayName.trim()}" cadastrado e aprovado com segurança. Compartilhe as credenciais temporárias exibidas abaixo.`
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Erro ao cadastrar integrante aprovado.');
    } finally {
      setRegisteringMember(false);
    }
  };

  const handleRemoveMember = async (target: UserPrivate) => {
    if (!canManageMembers) return;
    setErrorMsg('');
    setFeedback('');
    setRemovingMemberUid(target.uid);
    try {
      const res = await apiFetch<{ ok: boolean; endedMemberships?: number }>(
        `/api/admin/members/${encodeURIComponent(target.uid)}/remove`,
        { method: 'POST' }
      );
      setConfirmRemoveMember(null);
      setFeedback(
        `Integrante ${target.displayName} (${target.code}) removido da operação ativa (${
          res.endedMemberships || 0
        } vínculo(s) encerrado(s)). Histórico de partidas, treinos e auditoria preservado.`
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Erro ao remover integrante.');
    } finally {
      setRemovingMemberUid(null);
    }
  };

  const handleCreateInvitation = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!firebaseUser || !capabilities.isAnyAdmin) return;
    setErrorMsg('');
    setFeedback('');

    const formatted = formatPlayerCode(inviteCode);
    if (formatted.length < 4) {
      setErrorMsg('Informe um código válido do convidado (ex.: #ABC1234).');
      return;
    }

    setSendingInvite(true);
    try {
      const res = await apiFetch<{ id: string; targetCode: string }>('/api/invitations', {
        method: 'POST',
        body: {
          targetCode: formatted,
          assignedRoles: [inviteRole],
          teamId: inviteTeamId || '',
          roleInTeam: inviteTeamId ? inviteTeamRole : 'none',
          expiresHours: 72,
        },
      });
      setInviteCode('');
      setActiveDrawer('none');
      setFeedback(
        `Convite único emitido para ${res.targetCode} (ID: ${res.id}, validade 72h). O usuário pode aceitá-lo em /minha-conta.`
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Erro ao emitir convite no servidor.');
    } finally {
      setSendingInvite(false);
    }
  };

  const handleCancelInvitation = async (inv: Invitation) => {
    if (!capabilities.isAnyAdmin || !inv.id) return;
    setErrorMsg('');
    setFeedback('');
    setCancelingInvitationId(inv.id);
    try {
      await apiFetch(`/api/invitations/${encodeURIComponent(inv.id)}/cancel`, {
        method: 'POST',
      });
      setConfirmCancelInvitation(null);
      setFeedback(
        `Convite para ${inv.targetCode} cancelado. Ele foi imediatamente invalidado e não poderá ser aceito.`
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Erro ao cancelar convite.');
    } finally {
      setCancelingInvitationId(null);
    }
  };

  const handleCopyCredentials = async () => {
    if (!createdCredentials) return;
    const text = [
      `Acesso NXF eSports — ${createdCredentials.displayName}`,
      `Código: ${createdCredentials.code}`,
      `E-mail de login: ${createdCredentials.loginEmail}`,
      `Senha temporária: ${createdCredentials.temporaryPassword}`,
      'Acesse /entrar e altere sua senha em /painel/perfil.',
    ].join('\n');
    try {
      await navigator.clipboard.writeText(text);
      setCopiedCreds(true);
      setTimeout(() => setCopiedCreds(false), 2500);
    } catch {
      setCopiedCreds(false);
    }
  };

  const selectedTeamHasLegacyGap = Boolean(
    selectedTeam && (!selectedTeam.rawHasCreatedAt || !selectedTeam.rawHasIdField)
  );

  const primaryActionForTab = useMemo(() => {
    if (activeSection === 'teams' && canCreateTeams) {
      return (
        <button
          type="button"
          onClick={() =>
            setActiveDrawer((prev) => (prev === 'create_team' ? 'none' : 'create_team'))
          }
          className="inline-flex items-center gap-2 px-4 min-h-[44px] sm:min-h-[40px] rounded-md text-xs font-semibold bg-[#DC172B] hover:bg-[#EF3340] text-white transition-colors"
        >
          <Plus className="w-4 h-4" />
          Criar equipe
        </button>
      );
    }
    if (activeSection === 'members' && canManageMembers) {
      return (
        <button
          type="button"
          onClick={() =>
            setActiveDrawer((prev) => (prev === 'register_member' ? 'none' : 'register_member'))
          }
          className="inline-flex items-center gap-2 px-4 min-h-[44px] sm:min-h-[40px] rounded-md text-xs font-semibold bg-[#DC172B] hover:bg-[#EF3340] text-white transition-colors"
        >
          <UserPlus className="w-4 h-4" />
          Cadastrar integrante
        </button>
      );
    }
    if (activeSection === 'invitations' && capabilities.isAnyAdmin) {
      return (
        <button
          type="button"
          onClick={() => {
            setInviteTeamId(selectedTeam?.id || '');
            setActiveDrawer((prev) => (prev === 'invite' ? 'none' : 'invite'));
          }}
          className="inline-flex items-center gap-2 px-4 min-h-[44px] sm:min-h-[40px] rounded-md text-xs font-semibold bg-[#DC172B] hover:bg-[#EF3340] text-white transition-colors"
        >
          <MailPlus className="w-4 h-4" />
          Emitir convite
        </button>
      );
    }
    return null;
  }, [activeSection, canCreateTeams, canManageMembers, capabilities.isAnyAdmin, selectedTeam?.id]);

  return (
    <div className="space-y-6">
      <AdminPageHeader
        groupLabel="Operação"
        title="Equipes, Integrantes e Convites"
        description="Gerencie o ciclo completo das divisões competitivas, cadastre ou remova integrantes ativos e controle convites pendentes preservando todo o histórico."
        actions={primaryActionForTab}
      />

      <AdminTabs
        ariaLabel="Seções da organização"
        activeTab={activeSection}
        onChange={setActiveSection}
        tabs={availableMainTabs.map((t) => ({
          id: t.id,
          label: t.label,
          count:
            t.id === 'teams'
              ? teamsState.status === 'ready'
                ? activeTeamsCount
                : null
              : t.id === 'members'
                ? usersDirState.status === 'ready'
                  ? activeMembers.length
                  : null
                : invitationsState.status === 'ready'
                  ? pendingInvitationsCount
                  : null,
        }))}
      />

      <AdminFeedbackBanner tone="success" message={feedback} onDismiss={() => setFeedback('')} />
      <AdminFeedbackBanner tone="error" message={errorMsg} onDismiss={() => setErrorMsg('')} />

      {/* Credenciais de ativação exibidas uma única vez após cadastro de integrante aprovado */}
      {createdCredentials && (
        <section className="bg-[#15151A] border border-emerald-500/45 rounded-lg p-5 space-y-3">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-white/8 pb-3">
            <div>
              <h2 className="text-sm font-bold text-white">
                Credenciais temporárias de ativação — {createdCredentials.displayName}
              </h2>
              <p className="text-xs text-[#A1A1AA]">
                Copie agora e envie por canal seguro. Por segurança, esta senha não poderá ser exibida novamente.
              </p>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => void handleCopyCredentials()}
                className="inline-flex items-center gap-1.5 px-3 min-h-[38px] rounded-md bg-[#202027] hover:bg-[#2B2B35] text-xs font-semibold text-white"
              >
                {copiedCreds ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                {copiedCreds ? 'Copiado' : 'Copiar acesso'}
              </button>
              <button
                type="button"
                onClick={() => setCreatedCredentials(null)}
                aria-label="Fechar credenciais"
                className="p-2 text-[#A1A1AA] hover:text-white"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
            <div className="bg-[#0D0D10] border border-white/8 rounded p-3">
              <p className="text-[#71717A] text-[11px]">Código NXF</p>
              <p className="font-mono-tabular font-semibold text-white mt-0.5">
                {createdCredentials.code}
              </p>
            </div>
            <div className="bg-[#0D0D10] border border-white/8 rounded p-3">
              <p className="text-[#71717A] text-[11px]">Login</p>
              <p className="font-mono-tabular text-white mt-0.5 break-all">
                {createdCredentials.loginEmail}
              </p>
            </div>
            <div className="bg-[#0D0D10] border border-white/8 rounded p-3">
              <p className="text-[#71717A] text-[11px]">Senha temporária</p>
              <p className="font-mono-tabular font-semibold text-[#EF3340] mt-0.5 select-all">
                {createdCredentials.temporaryPassword}
              </p>
            </div>
          </div>
          {createdCredentials.isAdminOnly && (
            <p className="text-xs text-[#A1A1AA]">
              Conta registrada como <strong className="text-white">perfil exclusivamente administrativo</strong>:
              dispensa Brawl Tag e fica fora da contagem esportiva e da sincronização de jogadores.
            </p>
          )}

          {/* Próxima ação operacional após cadastro de integrante */}
          {!createdCredentials.isAdminOnly && (
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-3 border-t border-white/8 text-xs">
              {createdCredentials.teamId ? (
                <>
                  <p className="text-[#E4E4E7]">
                    Integrante já vinculado à equipe{' '}
                    <strong className="text-white">
                      {createdCredentials.teamName || createdCredentials.teamId}
                    </strong>
                    . Próximo passo: conferir o elenco ou agendar o primeiro treino.
                  </p>
                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedTeamId(createdCredentials.teamId!);
                        setTeamWorkspaceTab('roster');
                        setActiveSection('teams');
                      }}
                      className="inline-flex items-center gap-1.5 px-3.5 min-h-[38px] rounded-md bg-[#202027] hover:bg-[#2B2B35] border border-white/12 text-xs font-semibold text-white"
                    >
                      <Users className="w-3.5 h-3.5" />
                      Abrir elenco
                    </button>
                    {(capabilities.isPrimaryAdmin ||
                      capabilities.permissions.includes('teams.manage') ||
                      capabilities.permissions.includes('trainings.manage') ||
                      capabilities.isManager ||
                      capabilities.isCoach) && (
                      <Link
                        to={`/painel/treinos?team=${encodeURIComponent(createdCredentials.teamId)}&schedule=1`}
                        className="inline-flex items-center gap-1.5 px-3.5 min-h-[38px] rounded-md bg-[#DC172B] hover:bg-[#EF3340] text-xs font-semibold text-white"
                      >
                        <CalendarClock className="w-3.5 h-3.5" />
                        Agendar treino
                        <ArrowRight className="w-3.5 h-3.5" />
                      </Link>
                    )}
                  </div>
                </>
              ) : (
                <>
                  <p className="text-[#E4E4E7]">
                    Conta criada sem equipe vinculada. Vincule este integrante a um elenco para habilitá-lo nos treinos e confrontos.
                  </p>
                  {teams.some((t) => isTeamActive(t) && canManageTeamRoster(t.id)) && (
                    <button
                      type="button"
                      onClick={() => {
                        const activeManageable = teams.filter((t) => isTeamActive(t));
                        const targetTeam =
                          activeManageable.find((t) => canManageTeamRoster(t.id)) ||
                          activeManageable[0];
                        if (targetTeam) {
                          setSelectedTeamId(targetTeam.id);
                          setTeamWorkspaceTab('roster');
                          setSelectedMember({
                            uid: createdCredentials.uid,
                            displayName: createdCredentials.displayName,
                            fullName: createdCredentials.displayName,
                            code: createdCredentials.code,
                            brawlTag: '',
                            source: 'users',
                          });
                          setMemberNickname(createdCredentials.displayName);
                          setManualUidMode(false);
                          setShowAddRosterForm(true);
                          setActiveSection('teams');
                        }
                      }}
                      className="inline-flex items-center gap-1.5 px-3.5 min-h-[38px] rounded-md bg-[#DC172B] hover:bg-[#EF3340] text-xs font-semibold text-white shrink-0"
                    >
                      <UserPlus className="w-3.5 h-3.5" />
                      Vincular a uma equipe
                      <ArrowRight className="w-3.5 h-3.5" />
                    </button>
                  )}
                </>
              )}
            </div>
          )}
        </section>
      )}

      {/* Formulário sob demanda: Criar equipe */}
      {activeDrawer === 'create_team' && canCreateTeams && (
        <section className="bg-[#15151A] border border-white/12 rounded-lg p-5 space-y-4">
          <div className="flex items-center justify-between gap-3 border-b border-white/8 pb-3">
            <div>
              <h2 className="text-base font-bold text-white">Criar equipe</h2>
              <p className="text-xs text-[#A1A1AA]">
                Cadastre uma nova divisão competitiva. O identificador é gerado automaticamente.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setActiveDrawer('none')}
              aria-label="Fechar formulário de criação de equipe"
              className="min-w-[40px] min-h-[40px] inline-flex items-center justify-center rounded-md text-[#A1A1AA] hover:text-white hover:bg-white/5"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <form onSubmit={handleCreateTeam} className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <label className="block space-y-1.5">
                <span className="text-xs font-medium text-[#E4E4E7]">Nome da equipe</span>
                <input
                  type="text"
                  required
                  minLength={2}
                  maxLength={BLUEPRINT_LIMITS.TEAM_NAME_MAX}
                  value={newTeamName}
                  onChange={(e) => setNewTeamName(e.target.value)}
                  placeholder="Ex.: NXF Alpha"
                  className="w-full min-h-[42px] bg-[#0D0D10] border border-white/12 focus:border-[#DC172B] focus:outline-none rounded-md px-3 text-sm text-white placeholder:text-[#71717A]"
                />
                {newTeamName.trim() && (
                  <span className="block text-[11px] text-[#71717A] font-mono-tabular">
                    ID gerado: {slugifyTeamId(newTeamName) || '—'}
                  </span>
                )}
              </label>

              <label className="block space-y-1.5">
                <span className="text-xs font-medium text-[#E4E4E7]">Categoria</span>
                <input
                  type="text"
                  required
                  minLength={2}
                  maxLength={40}
                  value={newTeamCategory}
                  onChange={(e) => setNewTeamCategory(e.target.value)}
                  placeholder="Ex.: Principal, Academy, Série A"
                  className="w-full min-h-[42px] bg-[#0D0D10] border border-white/12 focus:border-[#DC172B] focus:outline-none rounded-md px-3 text-sm text-white placeholder:text-[#71717A]"
                />
              </label>
            </div>

            <label className="block space-y-1.5">
              <span className="text-xs font-medium text-[#E4E4E7]">
                Descrição competitiva (opcional)
              </span>
              <textarea
                rows={2}
                maxLength={BLUEPRINT_LIMITS.TEAM_DESC_MAX}
                value={newTeamDesc}
                onChange={(e) => setNewTeamDesc(e.target.value)}
                placeholder="Objetivo competitivo, liga ou divisão da equipe."
                className="w-full bg-[#0D0D10] border border-white/12 focus:border-[#DC172B] focus:outline-none rounded-md px-3 py-2 text-sm text-white placeholder:text-[#71717A]"
              />
            </label>

            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 pt-1">
              <label className="inline-flex items-center gap-2.5 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={newTeamIsPublic}
                  onChange={(e) => setNewTeamIsPublic(e.target.checked)}
                  className="w-4 h-4 accent-[#DC172B] rounded"
                />
                <span className="text-xs text-[#E4E4E7]">
                  Exibir esta equipe no portal público da NXF
                </span>
              </label>

              <div className="flex items-center gap-2.5">
                <button
                  type="button"
                  onClick={() => setActiveDrawer('none')}
                  className="px-4 min-h-[42px] rounded-md text-xs font-medium text-[#A1A1AA] hover:text-white bg-[#202027] hover:bg-[#2B2B35]"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={creatingTeam}
                  className="px-4 min-h-[42px] rounded-md text-xs font-semibold text-white bg-[#DC172B] hover:bg-[#EF3340] disabled:opacity-50"
                >
                  {creatingTeam ? 'Criando...' : 'Criar equipe'}
                </button>
              </div>
            </div>
          </form>
        </section>
      )}

      {/* Formulário sob demanda: Cadastrar integrante já aprovado */}
      {activeDrawer === 'register_member' && canManageMembers && (
        <section className="bg-[#15151A] border border-white/12 rounded-lg p-5 space-y-4">
          <div className="flex items-center justify-between gap-3 border-b border-white/8 pb-3">
            <div>
              <h2 className="text-base font-bold text-white">Cadastrar integrante aprovado</h2>
              <p className="text-xs text-[#A1A1AA]">
                Cria a conta ativa no Firebase Auth e Firestore com senha temporária gerada aleatoriamente. Perfis exclusivamente administrativos não exigem Brawl Tag.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setActiveDrawer('none')}
              aria-label="Fechar cadastro de integrante"
              className="min-w-[40px] min-h-[40px] inline-flex items-center justify-center rounded-md text-[#A1A1AA] hover:text-white hover:bg-white/5"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <form onSubmit={handleRegisterApprovedMember} className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
              <label className="block space-y-1.5">
                <span className="text-xs font-medium text-[#E4E4E7]">Nome completo</span>
                <input
                  type="text"
                  required
                  minLength={2}
                  maxLength={BLUEPRINT_LIMITS.FULL_NAME_MAX}
                  value={regFullName}
                  onChange={(e) => setRegFullName(e.target.value)}
                  placeholder="Nome e sobrenome"
                  className="w-full min-h-[42px] bg-[#0D0D10] border border-white/12 focus:border-[#DC172B] focus:outline-none rounded-md px-3 text-sm text-white"
                />
              </label>

              <label className="block space-y-1.5">
                <span className="text-xs font-medium text-[#E4E4E7]">Nick / Nome de exibição</span>
                <input
                  type="text"
                  required
                  minLength={2}
                  maxLength={BLUEPRINT_LIMITS.DISPLAY_NAME_MAX}
                  value={regDisplayName}
                  onChange={(e) => setRegDisplayName(e.target.value)}
                  placeholder="Ex.: NXF Pedro"
                  className="w-full min-h-[42px] bg-[#0D0D10] border border-white/12 focus:border-[#DC172B] focus:outline-none rounded-md px-3 text-sm text-white"
                />
              </label>

              <label className="block space-y-1.5">
                <span className="text-xs font-medium text-[#E4E4E7]">Cargo / Função na NXF</span>
                <select
                  value={regRole}
                  onChange={(e) => setRegRole(e.target.value as UserRole)}
                  className="w-full min-h-[42px] bg-[#0D0D10] border border-white/12 focus:border-[#DC172B] focus:outline-none rounded-md px-3 text-sm text-white"
                >
                  <option value="player">Jogador</option>
                  <option value="coach">Técnico</option>
                  <option value="manager">Gerente</option>
                  {capabilities.isPrimaryAdmin && (
                    <option value="delegated_admin">Administrador Delegado</option>
                  )}
                </select>
              </label>

              <label className="block space-y-1.5">
                <span className="text-xs font-medium text-[#E4E4E7]">E-mail de acesso (opcional)</span>
                <input
                  type="email"
                  value={regEmail}
                  onChange={(e) => setRegEmail(e.target.value)}
                  placeholder="Se vazio, usa acesso por código NXF"
                  className="w-full min-h-[42px] bg-[#0D0D10] border border-white/12 focus:border-[#DC172B] focus:outline-none rounded-md px-3 text-sm text-white placeholder:text-[#71717A]"
                />
              </label>

              <label className="block space-y-1.5">
                <span className="text-xs font-medium text-[#E4E4E7]">
                  Tag do Brawl Stars {regRole === 'delegated_admin' && !regTeamId ? '(opcional · admin)' : '(opcional)'}
                </span>
                <input
                  type="text"
                  maxLength={BLUEPRINT_LIMITS.BRAWL_TAG_MAX}
                  value={regBrawlTag}
                  onChange={(e) => setRegBrawlTag(e.target.value.toUpperCase())}
                  placeholder="#ABC1234"
                  className="w-full min-h-[42px] bg-[#0D0D10] border border-white/12 focus:border-[#DC172B] focus:outline-none rounded-md px-3 text-sm font-mono-tabular uppercase text-white placeholder:text-[#71717A]"
                />
              </label>

              <label className="block space-y-1.5">
                <span className="text-xs font-medium text-[#E4E4E7]">Equipe inicial (opcional)</span>
                <select
                  value={regTeamId}
                  onChange={(e) => setRegTeamId(e.target.value)}
                  className="w-full min-h-[42px] bg-[#0D0D10] border border-white/12 focus:border-[#DC172B] focus:outline-none rounded-md px-3 text-sm text-white"
                >
                  <option value="">Sem equipe inicial</option>
                  {teams
                    .filter((t) => isTeamActive(t))
                    .map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.name}
                      </option>
                    ))}
                </select>
              </label>
            </div>

            {regTeamId && (
              <div className="max-w-xs">
                <label className="block space-y-1.5">
                  <span className="text-xs font-medium text-[#E4E4E7]">Função no elenco</span>
                  <select
                    value={regTeamRole}
                    onChange={(e) =>
                      setRegTeamRole(e.target.value as TeamMembership['roleInTeam'])
                    }
                    className="w-full min-h-[42px] bg-[#0D0D10] border border-white/12 focus:border-[#DC172B] focus:outline-none rounded-md px-3 text-sm text-white"
                  >
                    <option value="starter">Titular</option>
                    <option value="reserve">Reserva</option>
                    <option value="coach">Técnico</option>
                    <option value="manager">Gerente</option>
                    <option value="analyst">Analista</option>
                  </select>
                </label>
              </div>
            )}

            <div className="flex items-center justify-end gap-2.5 pt-2">
              <button
                type="button"
                onClick={() => setActiveDrawer('none')}
                className="px-4 min-h-[42px] rounded-md text-xs font-medium text-[#A1A1AA] hover:text-white bg-[#202027] hover:bg-[#2B2B35]"
              >
                Cancelar
              </button>
              <button
                type="submit"
                disabled={registeringMember}
                className="px-4 min-h-[42px] rounded-md text-xs font-semibold text-white bg-[#DC172B] hover:bg-[#EF3340] disabled:opacity-50"
              >
                {registeringMember ? 'Cadastrando...' : 'Criar conta aprovada'}
              </button>
            </div>
          </form>
        </section>
      )}

      {/* Formulário sob demanda: Emitir convite individual */}
      {activeDrawer === 'invite' && capabilities.isAnyAdmin && (
        <section className="bg-[#15151A] border border-white/12 rounded-lg p-5 space-y-4">
          <div className="flex items-center justify-between gap-3 border-b border-white/8 pb-3">
            <div>
              <h2 className="text-base font-bold text-white">Emitir convite individual (72h)</h2>
              <p className="text-xs text-[#A1A1AA]">
                Gera um convite de uso único vinculado ao código NXF do candidato. O aceite é feito em{' '}
                <span className="font-mono-tabular text-[#E4E4E7]">/minha-conta</span>.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setActiveDrawer('none')}
              aria-label="Fechar formulário de convite"
              className="min-w-[40px] min-h-[40px] inline-flex items-center justify-center rounded-md text-[#A1A1AA] hover:text-white hover:bg-white/5"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <form onSubmit={handleCreateInvitation} className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
              <label className="block space-y-1.5">
                <span className="text-xs font-medium text-[#E4E4E7]">Código do convidado</span>
                <input
                  type="text"
                  required
                  minLength={3}
                  maxLength={24}
                  value={inviteCode}
                  onChange={(e) => setInviteCode(e.target.value.toUpperCase())}
                  placeholder="#ABC1234"
                  className="w-full min-h-[42px] bg-[#0D0D10] border border-white/12 focus:border-[#DC172B] focus:outline-none rounded-md px-3 text-sm font-mono-tabular uppercase text-white placeholder:text-[#71717A]"
                />
              </label>

              <label className="block space-y-1.5">
                <span className="text-xs font-medium text-[#E4E4E7]">Cargo atribuído</span>
                <select
                  value={inviteRole}
                  onChange={(e) => setInviteRole(e.target.value as UserRole)}
                  className="w-full min-h-[42px] bg-[#0D0D10] border border-white/12 focus:border-[#DC172B] focus:outline-none rounded-md px-3 text-sm text-white"
                >
                  <option value="player">Jogador</option>
                  <option value="coach">Técnico</option>
                  <option value="manager">Gerente</option>
                  {capabilities.isPrimaryAdmin && (
                    <option value="delegated_admin">Admin Delegado</option>
                  )}
                </select>
              </label>

              <label className="block space-y-1.5">
                <span className="text-xs font-medium text-[#E4E4E7]">Equipe inicial</span>
                <select
                  value={inviteTeamId}
                  onChange={(e) => setInviteTeamId(e.target.value)}
                  className="w-full min-h-[42px] bg-[#0D0D10] border border-white/12 focus:border-[#DC172B] focus:outline-none rounded-md px-3 text-sm text-white"
                >
                  <option value="">Sem equipe inicial</option>
                  {teams
                    .filter((t) => isTeamActive(t))
                    .map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.name}
                      </option>
                    ))}
                </select>
              </label>

              <label className="block space-y-1.5">
                <span className="text-xs font-medium text-[#E4E4E7]">Função na equipe</span>
                <select
                  value={inviteTeamRole}
                  disabled={!inviteTeamId}
                  onChange={(e) =>
                    setInviteTeamRole(e.target.value as TeamMembership['roleInTeam'])
                  }
                  className="w-full min-h-[42px] bg-[#0D0D10] border border-white/12 disabled:opacity-50 focus:border-[#DC172B] focus:outline-none rounded-md px-3 text-sm text-white"
                >
                  <option value="starter">Titular</option>
                  <option value="reserve">Reserva</option>
                  <option value="coach">Técnico</option>
                  <option value="manager">Gerente</option>
                  <option value="analyst">Analista</option>
                </select>
              </label>
            </div>

            <div className="flex items-center justify-end gap-2.5">
              <button
                type="button"
                onClick={() => setActiveDrawer('none')}
                className="px-4 min-h-[42px] rounded-md text-xs font-medium text-[#A1A1AA] hover:text-white bg-[#202027] hover:bg-[#2B2B35]"
              >
                Cancelar
              </button>
              <button
                type="submit"
                disabled={sendingInvite}
                className="px-4 min-h-[42px] rounded-md text-xs font-semibold text-white bg-[#DC172B] hover:bg-[#EF3340] disabled:opacity-50"
              >
                {sendingInvite ? 'Gerando...' : 'Gerar convite de uso único'}
              </button>
            </div>
          </form>
        </section>
      )}

      {/* ABA 1: EQUIPES E ELENCOS */}
      {activeSection === 'teams' && (
        <>
          {teamsState.status === 'loading' ? (
            <LoadingSkeleton rows={4} />
          ) : teamsState.status === 'error' ? (
            <ErrorState
              title="Erro ao carregar equipes"
              description={teamsState.message}
              onRetry={() => setReloadKey((k) => k + 1)}
            />
          ) : teams.length === 0 ? (
            <EmptyState
              title="Nenhuma equipe cadastrada"
              description="Cadastre a primeira divisão competitiva para organizar elencos, treinos e campeonatos."
              action={
                canCreateTeams ? (
                  <button
                    type="button"
                    onClick={() => setActiveDrawer('create_team')}
                    className="inline-flex items-center gap-2 px-4 min-h-[42px] bg-[#DC172B] hover:bg-[#EF3340] text-xs font-semibold text-white rounded-md"
                  >
                    <Plus className="w-4 h-4" />
                    Criar equipe
                  </button>
                ) : undefined
              }
            />
          ) : (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
              {/* Lista de equipes */}
              <section className="lg:col-span-5 bg-[#15151A] border border-white/8 rounded-lg overflow-hidden">
                <div className="p-4 border-b border-white/8 space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <h2 className="text-sm font-semibold text-white">Equipes</h2>
                    <span className="text-xs font-mono-tabular text-[#A1A1AA]">
                      {filteredTeams.length} de {teams.length}
                    </span>
                  </div>

                  <div className="relative">
                    <Search className="w-4 h-4 text-[#71717A] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      type="search"
                      value={teamSearch}
                      onChange={(e) => setTeamSearch(e.target.value)}
                      placeholder="Buscar por nome, categoria ou ID..."
                      className="w-full min-h-[40px] bg-[#0D0D10] border border-white/10 focus:border-[#DC172B] focus:outline-none rounded-md pl-9 pr-3 text-xs text-white placeholder:text-[#71717A]"
                    />
                  </div>

                  <div className="flex flex-wrap gap-1.5" role="group" aria-label="Filtros de equipes">
                    {(
                      [
                        { id: 'active', label: `Ativas (${activeTeamsCount})` },
                        {
                          id: 'no_roster',
                          label:
                            teamsWithoutRosterCount === null
                              ? 'Sem elenco'
                              : `Sem elenco (${teamsWithoutRosterCount})`,
                        },
                        { id: 'archived', label: `Arquivadas (${archivedTeamsCount})` },
                        { id: 'all', label: `Todas (${teams.length})` },
                      ] as const
                    ).map((btn) => (
                      <button
                        key={btn.id}
                        type="button"
                        onClick={() => setTeamFilter(btn.id)}
                        className={`px-2.5 min-h-[34px] rounded text-xs font-medium transition-colors font-mono-tabular ${
                          teamFilter === btn.id
                            ? 'bg-[#DC172B] text-white'
                            : 'bg-[#0D0D10] text-[#A1A1AA] hover:text-white border border-white/8'
                        }`}
                      >
                        {btn.label}
                      </button>
                    ))}
                  </div>
                </div>

                {filteredTeams.length === 0 ? (
                  <div className="p-6 text-center space-y-2">
                    <p className="text-sm font-medium text-white">Nenhuma equipe neste filtro</p>
                    <button
                      type="button"
                      onClick={() => {
                        setTeamSearch('');
                        setTeamFilter('all');
                      }}
                      className="px-3 py-1.5 rounded bg-[#202027] hover:bg-[#2B2B35] text-xs text-white"
                    >
                      Mostrar todas
                    </button>
                  </div>
                ) : (
                  <ul className="divide-y divide-white/6 max-h-[540px] overflow-y-auto">
                    {filteredTeams.map((team) => {
                      const active = team.id === selectedTeam?.id;
                      const count =
                        membershipsState.status === 'ready'
                          ? rosterCountByTeam.get(team.id) || 0
                          : null;
                      const visibility = resolveTeamVisibility(team);
                      const teamIsActive = isTeamActive(team);
                      return (
                        <li key={team.id}>
                          <button
                            type="button"
                            onClick={() => handleSelectTeam(team.id)}
                            className={`w-full text-left px-4 py-3.5 transition-colors flex items-start justify-between gap-3 ${
                              active ? 'bg-[#202027]' : 'hover:bg-[#1B1B22]'
                            }`}
                          >
                            <div className="min-w-0 space-y-1">
                              <div className="flex items-center gap-2">
                                <span
                                  className={`text-sm font-semibold truncate ${
                                    active ? 'text-white' : 'text-[#E4E4E7]'
                                  }`}
                                >
                                  {team.name}
                                </span>
                                {!teamIsActive && (
                                  <span className="text-[11px] font-medium text-amber-300">
                                    · Arquivada
                                  </span>
                                )}
                              </div>
                              <p className="text-xs text-[#A1A1AA] truncate">
                                {team.category || 'Sem categoria'} ·{' '}
                                {formatTeamVisibilityLabel(team)}
                              </p>
                            </div>

                            <div className="text-right shrink-0 space-y-0.5">
                              <p className="text-xs font-mono-tabular text-white">
                                {count === null
                                  ? '...'
                                  : count === 1
                                    ? '1 membro'
                                    : `${count} membros`}
                              </p>
                              <p className="text-[11px] text-[#71717A] font-mono-tabular">
                                {team.id}
                              </p>
                            </div>
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </section>

              {/* Detalhe da equipe selecionada */}
              <section className="lg:col-span-7 bg-[#15151A] border border-white/8 rounded-lg p-5 space-y-5">
                {!selectedTeam ? (
                  <EmptyState
                    title="Selecione uma equipe"
                    description="Escolha uma equipe na lista ao lado para gerenciar elenco, editar dados, arquivar ou apagar."
                  />
                ) : (
                  <>
                    <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4 border-b border-white/8 pb-4">
                      <div className="space-y-1 min-w-0">
                        <div className="flex flex-wrap items-center gap-2 text-xs text-[#A1A1AA]">
                          <span className="font-mono-tabular text-[#71717A]">
                            ID: {selectedTeam.id}
                          </span>
                          <span>·</span>
                          <span>{selectedTeam.category || 'Sem categoria'}</span>
                          <span>·</span>
                          <span className="inline-flex items-center gap-1">
                            {resolveTeamVisibility(selectedTeam) === 'public' ? (
                              <Eye className="w-3.5 h-3.5 text-emerald-400" />
                            ) : (
                              <EyeOff className="w-3.5 h-3.5 text-[#71717A]" />
                            )}
                            {formatTeamVisibilityLabel(selectedTeam)}
                          </span>
                          {!isTeamActive(selectedTeam) && (
                            <span className="text-amber-300 font-semibold">· Arquivada</span>
                          )}
                        </div>
                        <h2 className="font-display text-2xl font-bold text-white truncate">
                          {selectedTeam.name}
                        </h2>
                        {selectedTeam.description && (
                          <p className="text-xs text-[#A1A1AA] leading-relaxed">
                            {selectedTeam.description}
                          </p>
                        )}
                      </div>

                      {/* Ações explícitas da equipe */}
                      <div className="flex flex-wrap items-center gap-2 shrink-0">
                        <button
                          type="button"
                          onClick={() => setTeamWorkspaceTab('roster')}
                          className={`inline-flex items-center gap-1.5 px-3 min-h-[40px] rounded-md text-xs font-semibold border transition-colors ${
                            teamWorkspaceTab === 'roster'
                              ? 'bg-[#202027] border-white/25 text-white'
                              : 'bg-[#0D0D10] border-white/10 text-[#A1A1AA] hover:text-white'
                          }`}
                        >
                          <Users className="w-3.5 h-3.5" />
                          Gerenciar elenco
                        </button>
                        {canEditTeam(selectedTeam.id) && (
                          <button
                            type="button"
                            onClick={() => setTeamWorkspaceTab('settings')}
                            className={`inline-flex items-center gap-1.5 px-3 min-h-[40px] rounded-md text-xs font-semibold border transition-colors ${
                              teamWorkspaceTab === 'settings'
                                ? 'bg-[#202027] border-white/25 text-white'
                                : 'bg-[#0D0D10] border-white/10 text-[#A1A1AA] hover:text-white'
                            }`}
                          >
                            <Pencil className="w-3.5 h-3.5" />
                            Editar equipe
                          </button>
                        )}
                        {canCreateTeams && isTeamActive(selectedTeam) && (
                          <button
                            type="button"
                            onClick={() => {
                              setDeleteImpactState({ status: 'idle' });
                              setTeamArchiveConfirmId((prev) =>
                                prev === selectedTeam.id ? null : selectedTeam.id
                              );
                            }}
                            className="inline-flex items-center gap-1.5 px-3 min-h-[40px] rounded-md text-xs font-semibold bg-[#0D0D10] hover:bg-[#202027] border border-white/10 text-[#E4E4E7]"
                          >
                            <Archive className="w-3.5 h-3.5 text-amber-400" />
                            Arquivar equipe
                          </button>
                        )}
                        {canCreateTeams && (
                          <button
                            type="button"
                            onClick={() => void handleInspectDeleteImpact(selectedTeam)}
                            className="inline-flex items-center gap-1.5 px-3 min-h-[40px] rounded-md text-xs font-semibold bg-[#0D0D10] hover:bg-[#DC172B]/20 border border-[#DC172B]/40 text-[#EF3340]"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                            Apagar equipe
                          </button>
                        )}
                      </div>
                    </div>

                    {selectedTeamHasLegacyGap && (
                      <div className="p-3 bg-[#0D0D10] border border-amber-500/35 rounded-md text-xs text-amber-200 flex items-start gap-2">
                        <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5 text-amber-400" />
                        <span>
                          Documento legado sem campos internos obrigatórios. Salve em{' '}
                          <strong>Editar equipe</strong> ou use as ações de servidor acima para manter consistência.
                        </span>
                      </div>
                    )}

                    {/* Confirmação inline: Arquivar equipe */}
                    {teamArchiveConfirmId === selectedTeam.id && (
                      <AdminInlineConfirm
                        title="Confirmar arquivamento da equipe"
                        targetLabel={`${selectedTeam.name} (${selectedTeam.id})`}
                        description="A equipe será marcada como arquivada e ocultada do portal público. Todo o histórico de partidas, treinos, torneios e vínculos anteriores será preservado."
                        confirmLabel="Arquivar equipe agora"
                        confirmTone="primary"
                        busy={archivingTeam}
                        onCancel={() => setTeamArchiveConfirmId(null)}
                        onConfirm={() => void handleArchiveTeam(selectedTeam)}
                      />
                    )}

                    {/* Inspeção de impacto antes de Apagar equipe */}
                    {deleteImpactState.status === 'loading' && (
                      <LoadingSkeleton rows={2} />
                    )}
                    {deleteImpactState.status === 'error' && (
                      <AdminFeedbackBanner
                        tone="error"
                        message={deleteImpactState.message}
                        onDismiss={() => setDeleteImpactState({ status: 'idle' })}
                      />
                    )}
                    {deleteImpactState.status === 'ready' &&
                      deleteImpactState.data.teamId === selectedTeam.id && (
                        <div className="bg-[#0D0D10] border border-[#DC172B]/55 rounded-lg p-4 space-y-4">
                          <div className="flex items-start justify-between gap-3">
                            <div className="space-y-1">
                              <h3 className="text-sm font-bold text-white">
                                Impacto de exclusão — {deleteImpactState.data.teamName}
                              </h3>
                              <p className="text-xs text-[#A1A1AA]">
                                {deleteImpactState.data.canDelete
                                  ? 'Nenhum registro histórico encontrado. A exclusão definitiva é segura e atualizará automaticamente os vínculos ativos.'
                                  : 'A exclusão definitiva está bloqueada para não comprometer o histórico competitivo da organização. Utilize "Arquivar equipe".'}
                              </p>
                            </div>
                            <button
                              type="button"
                              onClick={() => setDeleteImpactState({ status: 'idle' })}
                              className="p-1 text-[#A1A1AA] hover:text-white"
                              aria-label="Fechar análise de impacto"
                            >
                              <X className="w-4 h-4" />
                            </button>
                          </div>

                          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
                            {[
                              ['Elenco ativo', deleteImpactState.data.activeMemberships.length],
                              ['Vínculos encerrados', deleteImpactState.data.historicalMembershipsCount],
                              ['Partidas', deleteImpactState.data.matchesCount],
                              ['Treinos', deleteImpactState.data.trainingsCount],
                              ['Campeonatos', deleteImpactState.data.tournamentsCount],
                              ['Vagas', deleteImpactState.data.vacanciesCount],
                              ['Candidaturas', deleteImpactState.data.applicationsCount],
                            ].map(([label, val]) => (
                              <div
                                key={String(label)}
                                className="bg-[#15151A] border border-white/8 rounded px-3 py-2"
                              >
                                <p className="text-[11px] text-[#71717A]">{label}</p>
                                <p className="font-mono-tabular font-bold text-white">{val}</p>
                              </div>
                            ))}
                          </div>

                          {deleteImpactState.data.blockingReasons.length > 0 && (
                            <div className="space-y-1 text-xs text-amber-200 bg-amber-500/10 border border-amber-500/30 rounded p-3">
                              <p className="font-semibold text-white">
                                Vínculos protegidos que impedem exclusão definitiva:
                              </p>
                              <ul className="list-disc pl-4 space-y-0.5">
                                {deleteImpactState.data.blockingReasons.map((reason) => (
                                  <li key={reason}>{reason}</li>
                                ))}
                              </ul>
                            </div>
                          )}

                          <div className="flex flex-wrap items-center justify-end gap-2">
                            <button
                              type="button"
                              onClick={() => setDeleteImpactState({ status: 'idle' })}
                              className="px-3.5 min-h-[40px] rounded-md bg-[#202027] hover:bg-[#2B2B35] text-xs font-medium text-[#E4E4E7]"
                            >
                              Cancelar
                            </button>
                            {!deleteImpactState.data.canDelete && isTeamActive(selectedTeam) && (
                              <button
                                type="button"
                                disabled={archivingTeam}
                                onClick={() => void handleArchiveTeam(selectedTeam)}
                                className="inline-flex items-center gap-1.5 px-4 min-h-[40px] rounded-md bg-[#DC172B] hover:bg-[#EF3340] text-xs font-semibold text-white"
                              >
                                <Archive className="w-3.5 h-3.5" />
                                {archivingTeam ? 'Arquivando...' : 'Arquivar equipe em vez de apagar'}
                              </button>
                            )}
                            {deleteImpactState.data.canDelete && (
                              <button
                                type="button"
                                disabled={deletingTeam}
                                onClick={() =>
                                  void handleConfirmDeleteTeam(
                                    deleteImpactState.data.teamId,
                                    deleteImpactState.data.teamName
                                  )
                                }
                                className="inline-flex items-center gap-1.5 px-4 min-h-[40px] rounded-md bg-[#DC172B] hover:bg-[#EF3340] disabled:opacity-50 text-xs font-semibold text-white"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                                {deletingTeam ? 'Apagando...' : 'Confirmar exclusão definitiva'}
                              </button>
                            )}
                          </div>
                        </div>
                      )}

                    {/* Sub-aba: Gerenciar elenco */}
                    {teamWorkspaceTab === 'roster' ? (
                      <div className="space-y-4">
                        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                          <div>
                            <h3 className="text-sm font-semibold text-white">
                              Elenco ativo ({selectedTeamRoster.length})
                            </h3>
                            <p className="text-xs text-[#A1A1AA]">
                              Vínculos sincronizados pelo backend em{' '}
                              <span className="font-mono-tabular">teamMemberships</span> e{' '}
                              <span className="font-mono-tabular">users.teamIds</span>.
                            </p>
                          </div>

                          <div className="flex flex-wrap items-center gap-2 self-start sm:self-auto">
                            {isTeamActive(selectedTeam) &&
                              (capabilities.isPrimaryAdmin ||
                                capabilities.permissions.includes('teams.manage') ||
                                capabilities.permissions.includes('trainings.manage') ||
                                canManageTeamRoster(selectedTeam.id) ||
                                (capabilities.isCoach &&
                                  capabilities.teamIds.includes(selectedTeam.id))) && (
                                <Link
                                  to={`/painel/treinos?team=${encodeURIComponent(selectedTeam.id)}&schedule=1`}
                                  className="inline-flex items-center gap-1.5 px-3.5 min-h-[40px] rounded-md bg-[#DC172B] hover:bg-[#EF3340] text-xs font-semibold text-white transition-colors"
                                >
                                  <CalendarClock className="w-3.5 h-3.5" />
                                  Agendar treino
                                </Link>
                              )}
                            {canManageTeamRoster(selectedTeam.id) && (
                              <button
                                type="button"
                                onClick={() => setShowAddRosterForm((prev) => !prev)}
                                className="inline-flex items-center gap-1.5 px-3.5 min-h-[40px] rounded-md bg-[#202027] hover:bg-[#2B2B35] border border-white/10 text-xs font-semibold text-white transition-colors"
                              >
                                <UserPlus className="w-3.5 h-3.5" />
                                {showAddRosterForm ? 'Fechar vínculo' : 'Vincular integrante'}
                              </button>
                            )}
                          </div>
                        </div>

                        {showAddRosterForm && canManageTeamRoster(selectedTeam.id) && (
                          <form
                            onSubmit={handleAddMembership}
                            className="bg-[#0D0D10] border border-white/10 rounded-lg p-4 space-y-3"
                          >
                            <div className="flex items-center justify-between gap-2">
                              <p className="text-xs font-semibold text-white">
                                Adicionar ou atualizar integrante em {selectedTeam.name}
                              </p>
                              <button
                                type="button"
                                onClick={() => setManualUidMode((v) => !v)}
                                className="text-[11px] text-[#A1A1AA] hover:text-white underline"
                              >
                                {manualUidMode ? 'Buscar na lista' : 'Informar UID manualmente'}
                              </button>
                            </div>

                            {!manualUidMode ? (
                              <div className="space-y-2">
                                <input
                                  type="search"
                                  value={memberSearch}
                                  onChange={(e) => setMemberSearch(e.target.value)}
                                  placeholder="Pesquisar integrante por nick, nome, código ou tag..."
                                  className="w-full min-h-[40px] bg-[#15151A] border border-white/12 focus:border-[#DC172B] focus:outline-none rounded-md px-3 text-xs text-white"
                                />
                                {selectedMember ? (
                                  <div className="flex items-center justify-between gap-2 px-3 py-2 bg-[#15151A] border border-[#DC172B]/45 rounded-md text-xs">
                                    <span className="text-white font-medium">
                                      Selecionado: {selectedMember.displayName}{' '}
                                      <span className="font-mono-tabular text-[#A1A1AA]">
                                        ({selectedMember.code || selectedMember.uid})
                                      </span>
                                    </span>
                                    <button
                                      type="button"
                                      onClick={() => setSelectedMember(null)}
                                      className="text-[#A1A1AA] hover:text-white"
                                    >
                                      Trocar
                                    </button>
                                  </div>
                                ) : (
                                  <div className="max-h-40 overflow-y-auto divide-y divide-white/6 bg-[#15151A] border border-white/8 rounded-md">
                                    {filteredDirectory.length === 0 ? (
                                      <p className="p-3 text-xs text-[#71717A]">
                                        Nenhum integrante encontrado para a busca.
                                      </p>
                                    ) : (
                                      filteredDirectory.map((m) => (
                                        <button
                                          key={m.uid}
                                          type="button"
                                          onClick={() => handlePickMember(m)}
                                          className="w-full text-left px-3 py-2 hover:bg-[#202027] flex items-center justify-between gap-2 text-xs"
                                        >
                                          <span className="text-white font-medium truncate">
                                            {m.displayName}
                                            {selectedTeamRosterUidSet.has(m.uid) && (
                                              <span className="text-[#EF3340] ml-1.5">
                                                (já no elenco)
                                              </span>
                                            )}
                                          </span>
                                          <span className="font-mono-tabular text-[11px] text-[#71717A] shrink-0">
                                            {m.code || m.brawlTag || m.uid.slice(0, 8)}
                                          </span>
                                        </button>
                                      ))
                                    )}
                                  </div>
                                )}
                              </div>
                            ) : (
                              <input
                                type="text"
                                required
                                value={manualUid}
                                onChange={(e) => setManualUid(e.target.value)}
                                placeholder="UID do Firebase Auth do integrante"
                                className="w-full min-h-[40px] bg-[#15151A] border border-white/12 rounded-md px-3 text-xs font-mono-tabular text-white"
                              />
                            )}

                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                              <input
                                type="text"
                                required
                                minLength={2}
                                maxLength={BLUEPRINT_LIMITS.NICKNAME_MAX}
                                value={memberNickname}
                                onChange={(e) => setMemberNickname(e.target.value)}
                                placeholder="Nickname exibido no elenco"
                                className="min-h-[40px] bg-[#15151A] border border-white/12 rounded-md px-3 text-xs text-white"
                              />
                              <select
                                value={memberRole}
                                onChange={(e) =>
                                  setMemberRole(e.target.value as TeamMembership['roleInTeam'])
                                }
                                className="min-h-[40px] bg-[#15151A] border border-white/12 rounded-md px-3 text-xs text-white"
                              >
                                <option value="starter">Titular</option>
                                <option value="reserve">Reserva</option>
                                <option value="coach">Técnico</option>
                                <option value="manager">Gerente</option>
                                <option value="analyst">Analista</option>
                              </select>
                            </div>

                            <div className="flex justify-end gap-2">
                              <button
                                type="button"
                                onClick={() => setShowAddRosterForm(false)}
                                className="px-3 min-h-[38px] rounded-md bg-[#202027] text-xs text-[#A1A1AA]"
                              >
                                Cancelar
                              </button>
                              <button
                                type="submit"
                                disabled={savingMembership}
                                className="px-4 min-h-[38px] rounded-md bg-[#DC172B] hover:bg-[#EF3340] disabled:opacity-50 text-xs font-semibold text-white"
                              >
                                {savingMembership ? 'Salvando...' : 'Salvar vínculo'}
                              </button>
                            </div>
                          </form>
                        )}

                        {membershipsState.status === 'loading' ? (
                          <LoadingSkeleton rows={3} />
                        ) : selectedTeamRoster.length === 0 ? (
                          <EmptyState
                            title="Equipe sem integrantes vinculados"
                            description="Use o botão Vincular integrante para montar o elenco ativo desta divisão."
                          />
                        ) : (
                          <div className="divide-y divide-white/6 border border-white/8 rounded-md bg-[#0D0D10]">
                            {selectedTeamRoster.map((m) => {
                              const rowKey = m.id || `${m.teamId}_${m.uid}`;
                              const isConfirming = confirmEndKey === rowKey;
                              return (
                                <div key={rowKey} className="p-3.5 space-y-2.5">
                                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                                    <div className="min-w-0">
                                      <p className="text-sm font-semibold text-white truncate">
                                        {m.nickname}
                                      </p>
                                      <p className="text-xs text-[#A1A1AA]">
                                        {formatTeamRoleLabel(m.roleInTeam)} ·{' '}
                                        <span className="font-mono-tabular text-[#71717A]">
                                          {m.uid}
                                        </span>
                                      </p>
                                    </div>
                                    {canManageTeamRoster(selectedTeam.id) && !isConfirming && (
                                      <button
                                        type="button"
                                        onClick={() => setConfirmEndKey(rowKey)}
                                        className="self-start sm:self-center px-3 min-h-[36px] rounded-md bg-[#15151A] hover:bg-[#DC172B]/20 border border-white/10 text-xs text-[#A1A1AA] hover:text-white"
                                      >
                                        Remover do elenco
                                      </button>
                                    )}
                                  </div>

                                  {isConfirming && (
                                    <AdminInlineConfirm
                                      title="Encerrar vínculo na equipe"
                                      targetLabel={`${m.nickname} (${formatTeamRoleLabel(m.roleInTeam)}) — ${selectedTeam.name}`}
                                      description="O integrante será removido do elenco ativo e o campo teamIds da conta será sincronizado. O histórico do vínculo será preservado."
                                      confirmLabel="Confirmar saída do elenco"
                                      busy={endingMembershipKey === rowKey}
                                      onCancel={() => setConfirmEndKey(null)}
                                      onConfirm={() => void handleEndMembership(m)}
                                    />
                                  )}
                                </div>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    ) : (
                      /* Sub-aba: Editar equipe */
                      <form onSubmit={handleUpdateTeam} className="space-y-4">
                        <div className="flex items-center gap-2 text-sm font-semibold text-white">
                          <Settings2 className="w-4 h-4 text-[#EF3340]" />
                          Dados da equipe
                        </div>

                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                          <label className="block space-y-1.5">
                            <span className="text-xs font-medium text-[#E4E4E7]">Nome</span>
                            <input
                              type="text"
                              required
                              minLength={2}
                              maxLength={BLUEPRINT_LIMITS.TEAM_NAME_MAX}
                              value={editName}
                              onChange={(e) => setEditName(e.target.value)}
                              className="w-full min-h-[42px] bg-[#0D0D10] border border-white/12 rounded-md px-3 text-sm text-white focus:border-[#DC172B] focus:outline-none"
                            />
                          </label>
                          <label className="block space-y-1.5">
                            <span className="text-xs font-medium text-[#E4E4E7]">Categoria</span>
                            <input
                              type="text"
                              required
                              minLength={2}
                              maxLength={40}
                              value={editCategory}
                              onChange={(e) => setEditCategory(e.target.value)}
                              className="w-full min-h-[42px] bg-[#0D0D10] border border-white/12 rounded-md px-3 text-sm text-white focus:border-[#DC172B] focus:outline-none"
                            />
                          </label>
                        </div>

                        <label className="block space-y-1.5">
                          <span className="text-xs font-medium text-[#E4E4E7]">Descrição</span>
                          <textarea
                            rows={3}
                            maxLength={BLUEPRINT_LIMITS.TEAM_DESC_MAX}
                            value={editDesc}
                            onChange={(e) => setEditDesc(e.target.value)}
                            className="w-full bg-[#0D0D10] border border-white/12 rounded-md px-3 py-2 text-sm text-white focus:border-[#DC172B] focus:outline-none"
                          />
                        </label>

                        <div className="flex flex-wrap gap-6 pt-1">
                          <label className="inline-flex items-center gap-2 text-xs text-[#E4E4E7] cursor-pointer">
                            <input
                              type="checkbox"
                              checked={editIsPublic}
                              onChange={(e) => setEditIsPublic(e.target.checked)}
                              className="w-4 h-4 accent-[#DC172B]"
                            />
                            Visível no portal público
                          </label>
                          <label className="inline-flex items-center gap-2 text-xs text-[#E4E4E7] cursor-pointer">
                            <input
                              type="checkbox"
                              checked={editActive}
                              onChange={(e) => setEditActive(e.target.checked)}
                              className="w-4 h-4 accent-[#DC172B]"
                            />
                            Equipe ativa (desmarcar arquiva a equipe)
                          </label>
                        </div>

                        <div className="flex justify-end pt-2">
                          <button
                            type="submit"
                            disabled={savingTeamEdit}
                            className="px-4 min-h-[42px] rounded-md bg-[#DC172B] hover:bg-[#EF3340] disabled:opacity-50 text-xs font-semibold text-white"
                          >
                            {savingTeamEdit ? 'Salvando...' : 'Salvar alterações da equipe'}
                          </button>
                        </div>
                      </form>
                    )}
                  </>
                )}
              </section>
            </div>
          )}
        </>
      )}

      {/* ABA 2: INTEGRANTES ATIVOS */}
      {activeSection === 'members' && canReadUsersDirectory && (
        <section className="space-y-4">
          {/* Resumo claro separando integrantes esportivos vs perfis somente administrativos */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
            <div className="bg-[#15151A] border border-white/8 rounded-lg p-4">
              <p className="text-[#A1A1AA]">Integrantes esportivos ativos</p>
              <p className="font-mono-tabular text-2xl font-bold text-white mt-1">
                {sportingMembersCount}
              </p>
              <p className="text-[11px] text-[#71717A] mt-0.5">
                Jogadores, comissão técnica, gestores de elenco e admins que também jogam.
              </p>
            </div>
            <div className="bg-[#15151A] border border-white/8 rounded-lg p-4">
              <p className="text-[#A1A1AA]">Perfis exclusivamente administrativos</p>
              <p className="font-mono-tabular text-2xl font-bold text-white mt-1">
                {adminOnlyMembersCount}
              </p>
              <p className="text-[11px] text-[#71717A] mt-0.5">
                Dispensam Brawl Tag e ficam fora das rotinas de sincronização esportiva.
              </p>
            </div>
            <div className="bg-[#15151A] border border-white/8 rounded-lg p-4">
              <p className="text-[#A1A1AA]">Total de contas ativas no painel</p>
              <p className="font-mono-tabular text-2xl font-bold text-white mt-1">
                {activeMembers.length}
              </p>
              <p className="text-[11px] text-[#71717A] mt-0.5">
                Inclui todos os cargos ativos na organização.
              </p>
            </div>
          </div>

          <div className="bg-[#15151A] border border-white/8 rounded-lg p-4 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="relative flex-1 max-w-md">
                <Search className="w-4 h-4 text-[#71717A] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="search"
                  value={membersSearch}
                  onChange={(e) => setMembersSearch(e.target.value)}
                  placeholder="Buscar por nick, nome completo, código ou Brawl Tag..."
                  className="w-full min-h-[40px] bg-[#0D0D10] border border-white/10 focus:border-[#DC172B] focus:outline-none rounded-md pl-9 pr-3 text-xs text-white"
                />
              </div>

              <div className="flex flex-wrap gap-1.5">
                {(
                  [
                    { id: 'all', label: `Todos (${activeMembers.length})` },
                    { id: 'sporting', label: `Esportivos (${sportingMembersCount})` },
                    { id: 'admin_only', label: `Somente admin (${adminOnlyMembersCount})` },
                  ] as const
                ).map((f) => (
                  <button
                    key={f.id}
                    type="button"
                    onClick={() => setMemberFilter(f.id)}
                    className={`px-3 min-h-[36px] rounded text-xs font-medium font-mono-tabular ${
                      memberFilter === f.id
                        ? 'bg-[#DC172B] text-white'
                        : 'bg-[#0D0D10] text-[#A1A1AA] hover:text-white border border-white/8'
                    }`}
                  >
                    {f.label}
                  </button>
                ))}
              </div>
            </div>

            {confirmRemoveMember && (
              <AdminInlineConfirm
                title="Confirmar remoção de integrante ativo"
                targetLabel={`${confirmRemoveMember.displayName} (${confirmRemoveMember.fullName}) · Código ${confirmRemoveMember.code}`}
                description="Esta ação encerra todos os vínculos ativos de elenco, revoga as sessões ativas e suspende o acesso ao painel. Todo o histórico de partidas, treinos, vínculos anteriores e auditoria será mantido intacto."
                confirmLabel="Confirmar remoção"
                busy={removingMemberUid === confirmRemoveMember.uid}
                onCancel={() => setConfirmRemoveMember(null)}
                onConfirm={() => void handleRemoveMember(confirmRemoveMember)}
              />
            )}

            {usersDirState.status === 'loading' ? (
              <LoadingSkeleton rows={4} />
            ) : usersDirState.status === 'error' ? (
              <ErrorState
                title="Erro ao carregar integrantes"
                description={usersDirState.message}
                onRetry={() => setReloadKey((k) => k + 1)}
              />
            ) : filteredActiveMembers.length === 0 ? (
              <EmptyState
                title="Nenhum integrante encontrado"
                description="Ajuste os filtros ou cadastre um novo integrante já aprovado."
              />
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="text-[#71717A] border-b border-white/8">
                      <th className="py-2.5 px-3 text-left">Integrante</th>
                      <th className="py-2.5 px-3 text-left">Cargos e Perfil</th>
                      <th className="py-2.5 px-3 text-left">Equipes</th>
                      <th className="py-2.5 px-3 text-left">Brawl Tag</th>
                      {canManageMembers && <th className="py-2.5 px-3 text-right">Ações</th>}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/6">
                    {filteredActiveMembers.map(({ user, adminOnly }) => {
                      const isPrimary = user.roles.includes('primary_admin');
                      const isSelf = user.uid === firebaseUser?.uid;
                      const teamNames = (user.teamIds || []).map(
                        (tid) => teamNameById.get(tid) || tid
                      );
                      return (
                        <tr key={user.uid} className="align-top hover:bg-[#1B1B22]/60">
                          <td className="py-3 px-3">
                            <p className="font-semibold text-white">{user.displayName}</p>
                            <p className="text-[11px] text-[#A1A1AA]">{user.fullName}</p>
                            <p className="text-[11px] font-mono-tabular text-[#71717A]">
                              {user.code}
                            </p>
                          </td>
                          <td className="py-3 px-3 space-y-0.5">
                            <p className="text-[#E4E4E7]">
                              {user.roles.map((r) => ROLE_LABELS[r] || r).join(' · ')}
                            </p>
                            <p className="text-[11px] text-[#71717A]">
                              {adminOnly
                                ? 'Perfil exclusivamente administrativo'
                                : 'Participação esportiva ativa'}
                            </p>
                          </td>
                          <td className="py-3 px-3 text-[#A1A1AA]">
                            {teamNames.length > 0 ? teamNames.join(', ') : 'Sem equipe vinculada'}
                          </td>
                          <td className="py-3 px-3 font-mono-tabular">
                            {adminOnly ? (
                              <span className="text-[#71717A] font-sans">
                                Opcional (fora da sync)
                              </span>
                            ) : (
                              <span className="text-white">{user.brawlTag || 'Não informada'}</span>
                            )}
                          </td>
                          {canManageMembers && (
                            <td className="py-3 px-3 text-right">
                              {isPrimary || isSelf ? (
                                <span className="text-[11px] text-[#71717A]">
                                  {isPrimary ? 'Protegido (Principal)' : 'Sua conta'}
                                </span>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => setConfirmRemoveMember(user)}
                                  className="inline-flex items-center gap-1 px-2.5 min-h-[34px] rounded bg-[#0D0D10] hover:bg-[#DC172B]/20 border border-white/10 text-[#A1A1AA] hover:text-white"
                                >
                                  <UserMinus className="w-3.5 h-3.5 text-[#EF3340]" />
                                  Remover
                                </button>
                              )}
                            </td>
                          )}
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </section>
      )}

      {/* ABA 3: CONVITES */}
      {activeSection === 'invitations' && capabilities.isAnyAdmin && (
        <section className="bg-[#15151A] border border-white/8 rounded-lg p-4 sm:p-5 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-white/8 pb-3">
            <div>
              <h2 className="text-sm font-semibold text-white">Convites emitidos</h2>
              <p className="text-xs text-[#A1A1AA]">
                Cancelar um convite pendente invalida imediatamente o aceite na conta do convidado.
              </p>
            </div>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => setInvitationFilter('pending')}
                className={`px-3 min-h-[36px] rounded text-xs font-medium font-mono-tabular ${
                  invitationFilter === 'pending'
                    ? 'bg-[#DC172B] text-white'
                    : 'bg-[#0D0D10] text-[#A1A1AA] border border-white/8'
                }`}
              >
                Pendentes ({pendingInvitationsCount})
              </button>
              <button
                type="button"
                onClick={() => setInvitationFilter('all')}
                className={`px-3 min-h-[36px] rounded text-xs font-medium font-mono-tabular ${
                  invitationFilter === 'all'
                    ? 'bg-[#DC172B] text-white'
                    : 'bg-[#0D0D10] text-[#A1A1AA] border border-white/8'
                }`}
              >
                Todos ({invitations.length})
              </button>
            </div>
          </div>

          {confirmCancelInvitation && (
            <AdminInlineConfirm
              title="Confirmar cancelamento do convite"
              targetLabel={`Código ${confirmCancelInvitation.targetCode} · Cargos: ${confirmCancelInvitation.assignedRoles
                .map((r) => ROLE_LABELS[r] || r)
                .join(', ')}${
                confirmCancelInvitation.teamId
                  ? ` · Equipe: ${
                      teamNameById.get(confirmCancelInvitation.teamId) ||
                      confirmCancelInvitation.teamId
                    }`
                  : ''
              }`}
              description="O convite passará imediatamente para o status Cancelado e qualquer tentativa posterior de aceite será rejeitada pelo servidor."
              confirmLabel="Cancelar convite"
              busy={cancelingInvitationId === confirmCancelInvitation.id}
              onCancel={() => setConfirmCancelInvitation(null)}
              onConfirm={() => void handleCancelInvitation(confirmCancelInvitation)}
            />
          )}

          {invitationsState.status === 'loading' ? (
            <LoadingSkeleton rows={3} />
          ) : invitationsState.status === 'error' ? (
            <ErrorState
              title="Erro ao carregar convites"
              description={invitationsState.message}
              onRetry={() => setReloadKey((k) => k + 1)}
            />
          ) : visibleInvitations.length === 0 ? (
            <EmptyState
              title={
                invitationFilter === 'pending'
                  ? 'Nenhum convite pendente'
                  : 'Nenhum convite registrado'
              }
              description="Use Emitir convite para gerar um acesso de uso único vinculado ao código NXF."
            />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead>
                  <tr className="text-[#71717A] border-b border-white/8">
                    <th className="py-2.5 px-3 text-left">Código convidado</th>
                    <th className="py-2.5 px-3 text-left">Cargo e Equipe</th>
                    <th className="py-2.5 px-3 text-left">Status</th>
                    <th className="py-2.5 px-3 text-left">Expira em</th>
                    <th className="py-2.5 px-3 text-right">Ações</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/6">
                  {visibleInvitations.map((inv) => (
                    <tr key={inv.id} className="hover:bg-[#1B1B22]/60">
                      <td className="py-3 px-3 font-mono-tabular font-semibold text-white">
                        {inv.targetCode}
                      </td>
                      <td className="py-3 px-3 text-[#E4E4E7]">
                        {inv.assignedRoles.map((r) => ROLE_LABELS[r] || r).join(', ')}
                        {inv.teamId && (
                          <span className="text-[#A1A1AA]">
                            {' '}
                            · {teamNameById.get(inv.teamId) || inv.teamId} (
                            {formatTeamRoleLabel(inv.roleInTeam || 'starter')})
                          </span>
                        )}
                      </td>
                      <td className="py-3 px-3">
                        <span
                          className={
                            inv.status === 'pending'
                              ? 'text-amber-300 font-semibold'
                              : inv.status === 'accepted'
                                ? 'text-emerald-400 font-medium'
                                : 'text-[#71717A]'
                          }
                        >
                          {INVITATION_STATUS_LABELS[inv.status] || inv.status}
                        </span>
                      </td>
                      <td className="py-3 px-3 font-mono-tabular text-[#A1A1AA]">
                        {formatFirestoreDate(inv.expiresAt)}
                      </td>
                      <td className="py-3 px-3 text-right">
                        {inv.status === 'pending' ? (
                          <button
                            type="button"
                            onClick={() => setConfirmCancelInvitation(inv)}
                            className="inline-flex items-center gap-1 px-2.5 min-h-[34px] rounded bg-[#0D0D10] hover:bg-[#DC172B]/20 border border-white/10 text-[#A1A1AA] hover:text-white"
                          >
                            <Ban className="w-3.5 h-3.5 text-[#EF3340]" />
                            Cancelar convite
                          </button>
                        ) : (
                          <span className="text-[11px] text-[#71717A]">—</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}
    </div>
  );
}
