import crypto from 'node:crypto';
import type { Auth } from 'firebase-admin/auth';
import { FieldValue, type Firestore } from 'firebase-admin/firestore';
import {
  codeToInternalAuthId,
  formatPlayerCode,
  isValidId,
  ROLE_LABELS,
  VALID_ROLES,
  type ServerAdminGrant,
  type ServerCapabilities,
  type ServerUserPrivate,
  type UserRole,
} from './permissions.ts';
import {
  isAdminOnlyProfile,
  validateBrawlTagFormat,
} from '../src/lib/memberEligibility.ts';
import { upsertTeamMembership } from './rosterService.ts';

export interface MemberAdminActor {
  uid: string;
  displayName: string;
  capabilities: ServerCapabilities;
}

export type TeamMemberRole = 'manager' | 'coach' | 'starter' | 'reserve' | 'analyst';

const VALID_TEAM_ROLES = new Set<TeamMemberRole>([
  'manager',
  'coach',
  'starter',
  'reserve',
  'analyst',
]);

export interface CreateApprovedMemberInput {
  fullName: string;
  displayName: string;
  email?: string;
  code?: string;
  brawlTag?: string;
  role: UserRole;
  delegatedPermissions?: string[];
  teamId?: string;
  roleInTeam?: TeamMemberRole | 'none';
}

export interface CreateApprovedMemberResult {
  ok: boolean;
  status: number;
  error?: string;
  uid?: string;
  code?: string;
  loginEmail?: string;
  temporaryPassword?: string;
  roles?: UserRole[];
  teamIds?: string[];
  isAdminOnly?: boolean;
}

export interface RemoveMemberResult {
  ok: boolean;
  status: number;
  error?: string;
  code?: 'FORBIDDEN' | 'NOT_FOUND' | 'PRIMARY_ADMIN_PROTECTED' | 'INVALID_INPUT' | 'INTERNAL_ERROR';
  endedMemberships?: number;
}

export interface CancelInvitationResult {
  ok: boolean;
  status: number;
  error?: string;
  invitationId?: string;
  targetCode?: string;
}

export interface TeamDeletionImpact {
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

export interface TeamLifecycleResult {
  ok: boolean;
  status: number;
  code?: 'NOT_FOUND' | 'FORBIDDEN' | 'HISTORY_PROTECTED' | 'INVALID_INPUT' | 'INTERNAL_ERROR';
  error?: string;
  impact?: TeamDeletionImpact;
  archived?: boolean;
  deleted?: boolean;
}

function generateMemberCode(): string {
  const suffix = crypto.randomBytes(4).toString('hex').toUpperCase().slice(0, 6);
  return `#NXF${suffix}`;
}

function generateSecureActivationPassword(): string {
  return `Nxf!${crypto.randomBytes(9).toString('base64url')}`;
}

function canManageMembers(capabilities: ServerCapabilities): boolean {
  return (
    capabilities.isPrimaryAdmin ||
    capabilities.permissions.includes('users.manage')
  );
}

/**
 * Cadastra um integrante já aprovado no Firebase Auth + Firestore usando o fluxo seguro
 * da NXF (claims no Auth, perfil oficial ativo, vínculo opcional em equipe e senha
 * temporária gerada aleatoriamente para ativação segura — nunca fixa no código).
 */
export async function createApprovedMember(
  db: Firestore,
  auth: Pick<Auth, 'createUser' | 'setCustomUserClaims' | 'deleteUser'>,
  actor: MemberAdminActor,
  input: CreateApprovedMemberInput
): Promise<CreateApprovedMemberResult> {
  const canManageUsers =
    actor.capabilities.isPrimaryAdmin || actor.capabilities.permissions.includes('users.manage');
  if (!canManageUsers) {
    return {
      ok: false,
      status: 403,
      error: 'Sem permissão para cadastrar integrantes diretamente.',
    };
  }

  const fullName = String(input.fullName || '').trim().slice(0, 80);
  const displayName = String(input.displayName || '').trim().slice(0, 32);
  const role = input.role;

  if (fullName.length < 2) {
    return { ok: false, status: 400, error: 'Informe o nome completo (mínimo 2 caracteres).' };
  }
  if (displayName.length < 2) {
    return { ok: false, status: 400, error: 'Informe o nick/nome de exibição (mínimo 2 caracteres).' };
  }
  if (!role || !VALID_ROLES.has(role) || role === 'primary_admin' || role === 'candidate') {
    return {
      ok: false,
      status: 400,
      error: 'Informe uma função válida (player, coach, manager ou delegated_admin).',
    };
  }
  if (role === 'delegated_admin' && !actor.capabilities.isPrimaryAdmin) {
    return {
      ok: false,
      status: 403,
      error: 'Apenas o Administrador Principal pode cadastrar um Administrador Delegado.',
    };
  }

  const teamId = input.teamId && isValidId(input.teamId) ? input.teamId : '';
  const roleInTeam: TeamMemberRole | 'none' =
    teamId && input.roleInTeam && input.roleInTeam !== 'none'
      ? VALID_TEAM_ROLES.has(input.roleInTeam)
        ? input.roleInTeam
        : 'starter'
      : 'none';

  // Verifica se o perfil é exclusivamente administrativo (não exige Tag do Brawl Stars)
  const isAdminOnly = isAdminOnlyProfile({
    roles: [role],
    teamIds: teamId && roleInTeam !== 'none' ? [teamId] : [],
  });

  const rawTag = String(input.brawlTag || '').trim();
  let normalizedBrawlTag = '';
  if (rawTag) {
    const tagCheck = validateBrawlTagFormat(rawTag);
    if (!tagCheck.valid) {
      return { ok: false, status: 400, error: tagCheck.error || 'Brawl Tag inválida.' };
    }
    normalizedBrawlTag = tagCheck.normalized;
  }

  const formattedCode = input.code?.trim()
    ? formatPlayerCode(input.code)
    : normalizedBrawlTag || generateMemberCode();
  if (formattedCode.length < 4) {
    return { ok: false, status: 400, error: 'Código interno inválido (mínimo 3 caracteres).' };
  }

  const rawEmail = String(input.email || '').trim().toLowerCase().slice(0, 120);
  if (rawEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(rawEmail)) {
    return { ok: false, status: 400, error: 'Informe um e-mail válido ou deixe em branco.' };
  }

  // Confirma que a equipe existe se associada
  if (teamId) {
    const teamSnap = await db.doc(`teams/${teamId}`).get();
    if (!teamSnap.exists) {
      return { ok: false, status: 404, error: 'Equipe selecionada não encontrada.' };
    }
    const teamData = teamSnap.data() || {};
    if (teamData.active === false) {
      return {
        ok: false,
        status: 400,
        error: 'Não é possível vincular um novo integrante a uma equipe arquivada.',
      };
    }
  }

  // Bloqueia código duplicado
  const existingByCode = await db
    .collection('users')
    .where('code', '==', formattedCode)
    .limit(1)
    .get();
  if (!existingByCode.empty) {
    return {
      ok: false,
      status: 409,
      error: `Já existe uma conta cadastrada com o código ${formattedCode}.`,
    };
  }

  const loginEmail = rawEmail || codeToInternalAuthId(formattedCode);
  const temporaryPassword = generateSecureActivationPassword();

  let createdUid = '';
  try {
    const userRecord = await auth.createUser({
      email: loginEmail,
      password: temporaryPassword,
      displayName,
      emailVerified: true,
    });
    createdUid = userRecord.uid;

    const roles: UserRole[] = [role];
    const teamIds = teamId && roleInTeam !== 'none' ? [teamId] : [];
    const delegatedPermissions =
      role === 'delegated_admin'
        ? Array.isArray(input.delegatedPermissions) && input.delegatedPermissions.length > 0
          ? input.delegatedPermissions.filter((p) => typeof p === 'string').slice(0, 20)
          : ['users.read', 'teams.manage', 'recruitment.manage']
        : [];

    const now = FieldValue.serverTimestamp();
    const batch = db.batch();

    batch.set(db.doc(`users/${createdUid}`), {
      uid: createdUid,
      fullName,
      displayName,
      email: rawEmail || loginEmail,
      code: formattedCode,
      ...(normalizedBrawlTag ? { brawlTag: normalizedBrawlTag, brawlTagStatus: 'approved' } : { brawlTagStatus: 'none' }),
      roles,
      ...(delegatedPermissions.length > 0 ? { delegatedPermissions } : {}),
      teamIds,
      status: 'active',
      hasLocalPassword: true,
      createdAt: now,
      updatedAt: now,
    });

    batch.set(db.doc(`publicProfiles/${createdUid}`), {
      uid: createdUid,
      nickname: displayName,
      publicRole: ROLE_LABELS[role] || 'Membro Oficial',
      layout: 'classic',
      ...(normalizedBrawlTag ? { brawlTag: normalizedBrawlTag, brawlTagApproved: true } : { brawlTagApproved: false }),
      teamIds,
      isActiveMember: true,
      showInEntrySelector: true,
      moderationStatus: 'approved',
      createdAt: now,
      updatedAt: now,
    });

    if (role === 'delegated_admin') {
      batch.set(db.doc(`admins/${createdUid}`), {
        uid: createdUid,
        role: 'delegated_admin',
        permissions: delegatedPermissions,
        active: true,
        grantedBy: actor.uid,
        createdAt: now,
        updatedAt: now,
      });
    }

    if (teamId && roleInTeam !== 'none') {
      batch.set(db.doc(`teamMemberships/${teamId}_${createdUid}`), {
        teamId,
        uid: createdUid,
        nickname: displayName,
        roleInTeam,
        status: 'active',
        joinedAt: now,
      });
    }

    batch.set(db.collection('auditLogs').doc(), {
      actorUid: actor.uid,
      actorLabel: actor.displayName || actor.uid,
      action: 'CREATE_APPROVED_MEMBER',
      entityType: 'users',
      entityId: createdUid,
      summary: `Integrante aprovado ${displayName} (${formattedCode}) cadastrado como ${role}${teamId ? ` na equipe ${teamId}` : ''}.`,
      createdAt: now,
    });

    await batch.commit();

    const hasCms = delegatedPermissions.includes('cms.manage');
    await auth.setCustomUserClaims(createdUid, {
      primaryAdmin: false,
      cms: hasCms,
      roles,
    });

    return {
      ok: true,
      status: 201,
      uid: createdUid,
      code: formattedCode,
      loginEmail,
      temporaryPassword,
      roles,
      teamIds,
      isAdminOnly,
    };
  } catch (err) {
    if (createdUid) {
      await auth.deleteUser(createdUid).catch(() => {});
    }
    const msg = err instanceof Error ? err.message : String(err);
    const isDuplicateEmail = /email-already-exists|already in use/i.test(msg);
    return {
      ok: false,
      status: isDuplicateEmail ? 409 : 500,
      error: isDuplicateEmail
        ? 'Já existe uma conta no Firebase Authentication com este e-mail/código.'
        : `Falha ao cadastrar integrante aprovado: ${msg}`,
    };
  }
}

/**
 * Remove um integrante ativo da operação preservando todo o histórico de partidas,
 * treinos, presenças, vínculos anteriores e auditoria.
 * - Bloqueia remoção de Administrador Principal (exige fluxo protegido de governança).
 * - Encerra vínculos de equipe ativos (`status: 'inactive'`, `endedAt`) sem apagar registros históricos.
 * - Desativa acesso operacional no Firestore e revoga refresh tokens no Auth.
 */
export async function removeActiveMember(
  db: Firestore,
  auth: Pick<Auth, 'setCustomUserClaims' | 'revokeRefreshTokens'>,
  actor: MemberAdminActor,
  targetUid: string
): Promise<RemoveMemberResult> {
  const canManageUsers =
    actor.capabilities.isPrimaryAdmin || actor.capabilities.permissions.includes('users.manage');
  if (!canManageUsers) {
    return {
      ok: false,
      status: 403,
      code: 'FORBIDDEN',
      error: 'Sem permissão para remover integrantes.',
    };
  }
  if (!isValidId(targetUid)) {
    return { ok: false, status: 400, code: 'INVALID_INPUT', error: 'UID do integrante inválido.' };
  }
  if (targetUid === actor.uid) {
    return {
      ok: false,
      status: 409,
      code: 'FORBIDDEN',
      error: 'Você não pode remover a própria conta em uso.',
    };
  }

  try {
    let endedMemberships = 0;

    await db.runTransaction(async (tx) => {
      const userRef = db.doc(`users/${targetUid}`);
      const adminRef = db.doc(`admins/${targetUid}`);
      const pubRef = db.doc(`publicProfiles/${targetUid}`);
      const activeMembershipsQuery = db
        .collection('teamMemberships')
        .where('uid', '==', targetUid)
        .where('status', '==', 'active');

      const [userSnap, adminSnap, pubSnap, activeMemSnap] = await Promise.all([
        tx.get(userRef),
        tx.get(adminRef),
        tx.get(pubRef),
        tx.get(activeMembershipsQuery),
      ]);

      if (!userSnap.exists) {
        throw new Error('NOT_FOUND:Integrante não encontrado.');
      }

      const targetUser = userSnap.data() as ServerUserPrivate;
      const targetAdmin = adminSnap.exists ? (adminSnap.data() as ServerAdminGrant) : null;
      const isTargetPrimary =
        (Array.isArray(targetUser.roles) && targetUser.roles.includes('primary_admin')) ||
        (targetAdmin?.role === 'primary_admin' && targetAdmin?.active === true);

      if (isTargetPrimary) {
        throw new Error(
          'PRIMARY_ADMIN_PROTECTED:Contas de Administrador Principal não podem ser removidas por aqui. Use a revogação protegida em NXF System.'
        );
      }

      if (targetAdmin?.role === 'delegated_admin' && !actor.capabilities.isPrimaryAdmin) {
        throw new Error(
          'FORBIDDEN:Apenas o Administrador Principal pode remover um Administrador Delegado.'
        );
      }

      const now = FieldValue.serverTimestamp();
      endedMemberships = activeMemSnap.docs.length;
      for (const memDoc of activeMemSnap.docs) {
        tx.update(memDoc.ref, {
          status: 'inactive',
          endedAt: now,
        });
      }

      tx.update(userRef, {
        roles: ['candidate'],
        delegatedPermissions: [],
        teamIds: [],
        status: 'suspended',
        updatedAt: now,
      });

      if (adminSnap.exists) {
        tx.set(adminRef, { active: false, updatedAt: now }, { merge: true });
      }

      if (pubSnap.exists) {
        tx.update(pubRef, {
          teamIds: [],
          isActiveMember: false,
          showInEntrySelector: false,
          updatedAt: now,
        });
      }

      tx.set(db.collection('auditLogs').doc(), {
        actorUid: actor.uid,
        actorLabel: actor.displayName || actor.uid,
        action: 'REMOVE_MEMBER',
        entityType: 'users',
        entityId: targetUid,
        summary: `Integrante ${targetUser.displayName || targetUid} (${targetUser.code || 'sem código'}) removido da operação (${endedMemberships} vínculo(s) encerrado(s); histórico preservado).`,
        createdAt: now,
      });
    });

    await auth.setCustomUserClaims(targetUid, {
      primaryAdmin: false,
      cms: false,
      roles: ['candidate'],
    });
    await auth.revokeRefreshTokens(targetUid);

    return { ok: true, status: 200, endedMemberships };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.startsWith('NOT_FOUND:')) {
      return { ok: false, status: 404, code: 'NOT_FOUND', error: msg.slice('NOT_FOUND:'.length) };
    }
    if (msg.startsWith('PRIMARY_ADMIN_PROTECTED:')) {
      return {
        ok: false,
        status: 409,
        code: 'PRIMARY_ADMIN_PROTECTED',
        error: msg.slice('PRIMARY_ADMIN_PROTECTED:'.length),
      };
    }
    if (msg.startsWith('FORBIDDEN:')) {
      return { ok: false, status: 403, code: 'FORBIDDEN', error: msg.slice('FORBIDDEN:'.length) };
    }
    return { ok: false, status: 500, code: 'INTERNAL_ERROR', error: msg };
  }
}

/**
 * Cancela um convite pendente e invalida definitivamente seu uso futuro.
 */
export async function cancelPendingInvitation(
  db: Firestore,
  actor: MemberAdminActor,
  invitationId: string
): Promise<CancelInvitationResult> {
  const canCancel =
    actor.capabilities.isAnyAdmin || actor.capabilities.permissions.includes('users.invite');
  if (!canCancel) {
    return { ok: false, status: 403, error: 'Sem permissão para cancelar convites.' };
  }
  if (!isValidId(invitationId)) {
    return { ok: false, status: 400, error: 'ID do convite inválido.' };
  }

  try {
    let targetCode = '';
    await db.runTransaction(async (tx) => {
      const invRef = db.doc(`invitations/${invitationId}`);
      const invSnap = await tx.get(invRef);
      if (!invSnap.exists) {
        throw new Error('NOT_FOUND:Convite não encontrado.');
      }

      const inv = invSnap.data() || {};
      if (inv.status !== 'pending') {
        throw new Error(
          `CONFLICT:Apenas convites pendentes podem ser cancelados (status atual: ${String(inv.status || 'desconhecido')}).`
        );
      }

      targetCode = String(inv.targetCode || '');
      const now = FieldValue.serverTimestamp();
      tx.update(invRef, {
        status: 'revoked',
        revokedBy: actor.uid,
        revokedAt: now,
      });

      tx.set(db.collection('auditLogs').doc(), {
        actorUid: actor.uid,
        actorLabel: actor.displayName || actor.uid,
        action: 'CANCEL_INVITATION',
        entityType: 'invitations',
        entityId: invitationId,
        summary: `Convite pendente ${invitationId} para ${targetCode || 'código desconhecido'} cancelado e invalidado.`,
        createdAt: now,
      });
    });

    return { ok: true, status: 200, invitationId, targetCode };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.startsWith('NOT_FOUND:')) {
      return { ok: false, status: 404, error: msg.slice('NOT_FOUND:'.length) };
    }
    if (msg.startsWith('CONFLICT:')) {
      return { ok: false, status: 409, error: msg.slice('CONFLICT:'.length) };
    }
    return { ok: false, status: 500, error: msg };
  }
}

/**
 * Inspeciona todos os vínculos reais de uma equipe antes de arquivar ou apagar.
 */
export async function inspectTeamDeletionImpact(
  db: Firestore,
  teamId: string
): Promise<{ ok: true; impact: TeamDeletionImpact } | { ok: false; status: number; error: string }> {
  if (!isValidId(teamId)) {
    return { ok: false, status: 400, error: 'ID da equipe inválido.' };
  }

  const teamSnap = await db.doc(`teams/${teamId}`).get();
  if (!teamSnap.exists) {
    return { ok: false, status: 404, error: 'Equipe não encontrada.' };
  }
  const teamData = teamSnap.data() || {};

  const [
    membershipsSnap,
    matchesTeamSnap,
    matchesASnap,
    matchesBSnap,
    trainingsSnap,
    vacanciesSnap,
    applicationsSnap,
    tournamentsSnap,
  ] = await Promise.all([
    db.collection('teamMemberships').where('teamId', '==', teamId).get(),
    db.collection('matches').where('teamId', '==', teamId).get(),
    db.collection('matches').where('teamAId', '==', teamId).get(),
    db.collection('matches').where('teamBId', '==', teamId).get(),
    db.collection('trainings').where('teamId', '==', teamId).get(),
    db.collection('vacancies').where('teamId', '==', teamId).get(),
    db.collection('applications').where('teamId', '==', teamId).get(),
    db.collection('tournaments').limit(100).get(),
  ]);

  const activeMemberships: Array<{ uid: string; nickname: string; roleInTeam: string }> = [];
  let historicalMembershipsCount = 0;

  for (const d of membershipsSnap.docs) {
    const data = d.data() || {};
    if (data.status === 'active') {
      activeMemberships.push({
        uid: String(data.uid || ''),
        nickname: String(data.nickname || data.uid || 'Integrante'),
        roleInTeam: String(data.roleInTeam || 'starter'),
      });
    } else {
      historicalMembershipsCount += 1;
    }
  }

  const uniqueMatchIds = new Set<string>();
  for (const snap of [matchesTeamSnap, matchesASnap, matchesBSnap]) {
    for (const d of snap.docs) uniqueMatchIds.add(d.id);
  }

  let tournamentsCount = 0;
  for (const tDoc of tournamentsSnap.docs) {
    const tData = tDoc.data() || {};
    const participants = Array.isArray(tData.participants) ? tData.participants : [];
    const referenced =
      tData.championTeamId === teamId ||
      participants.some((p: { teamId?: unknown }) => p && p.teamId === teamId);
    if (referenced) tournamentsCount += 1;
  }

  const matchesCount = uniqueMatchIds.size;
  const trainingsCount = trainingsSnap.docs.length;
  const vacanciesCount = vacanciesSnap.docs.length;
  const applicationsCount = applicationsSnap.docs.length;

  const blockingReasons: string[] = [];
  if (matchesCount > 0) {
    blockingReasons.push(`${matchesCount} partida(s) competitiva(s) vinculada(s) ao histórico.`);
  }
  if (tournamentsCount > 0) {
    blockingReasons.push(`${tournamentsCount} torneio(s) com esta equipe registrada.`);
  }
  if (trainingsCount > 0) {
    blockingReasons.push(`${trainingsCount} sessão(ões) de treinamento registrada(s).`);
  }
  if (applicationsCount > 0) {
    blockingReasons.push(`${applicationsCount} candidatura(s) vinculada(s) à equipe.`);
  }
  if (historicalMembershipsCount > 0) {
    blockingReasons.push(
      `${historicalMembershipsCount} registro(s) histórico(s) de elenco vinculado(s).`
    );
  }

  return {
    ok: true,
    impact: {
      teamId,
      teamName: String(teamData.name || teamId),
      active: teamData.active !== false,
      isPublic: teamData.isPublic !== false,
      activeMemberships,
      historicalMembershipsCount,
      matchesCount,
      trainingsCount,
      vacanciesCount,
      applicationsCount,
      tournamentsCount,
      canDelete: blockingReasons.length === 0,
      blockingReasons,
    },
  };
}

/**
 * Arquiva uma equipe preservando todos os vínculos históricos e ocultando-a do portal público.
 */
export async function archiveTeam(
  db: Firestore,
  actor: MemberAdminActor,
  teamId: string
): Promise<TeamLifecycleResult> {
  const canManage =
    actor.capabilities.isPrimaryAdmin || actor.capabilities.permissions.includes('teams.manage');
  if (!canManage) {
    return { ok: false, status: 403, code: 'FORBIDDEN', error: 'Sem permissão para arquivar equipes.' };
  }
  if (!isValidId(teamId)) {
    return { ok: false, status: 400, code: 'INVALID_INPUT', error: 'ID da equipe inválido.' };
  }

  const teamRef = db.doc(`teams/${teamId}`);
  const teamSnap = await teamRef.get();
  if (!teamSnap.exists) {
    return { ok: false, status: 404, code: 'NOT_FOUND', error: 'Equipe não encontrada.' };
  }

  const teamName = String(teamSnap.data()?.name || teamId);
  const now = FieldValue.serverTimestamp();
  const batch = db.batch();
  batch.update(teamRef, {
    active: false,
    isPublic: false,
    updatedAt: now,
  });
  batch.set(db.collection('auditLogs').doc(), {
    actorUid: actor.uid,
    actorLabel: actor.displayName || actor.uid,
    action: 'ARCHIVE_TEAM',
    entityType: 'teams',
    entityId: teamId,
    summary: `Equipe "${teamName}" (${teamId}) arquivada preservando histórico competitivo e de treinos.`,
    createdAt: now,
  });
  await batch.commit();

  return { ok: true, status: 200, archived: true };
}

/**
 * Exclui definitivamente uma equipe SOMENTE quando nenhum dado histórico
 * (partidas, torneios, treinos, candidaturas ou vínculos históricos) for comprometido.
 * Caso contrário, bloqueia com HTTP 409 e orienta o arquivamento.
 */
export async function deleteTeamSafely(
  db: Firestore,
  actor: MemberAdminActor,
  teamId: string
): Promise<TeamLifecycleResult> {
  const canDelete =
    actor.capabilities.isPrimaryAdmin || actor.capabilities.permissions.includes('teams.manage');
  if (!canDelete) {
    return { ok: false, status: 403, code: 'FORBIDDEN', error: 'Sem permissão para apagar equipes.' };
  }

  const inspected = await inspectTeamDeletionImpact(db, teamId);
  if (!inspected.ok) {
    return {
      ok: false,
      status: inspected.status,
      code: inspected.status === 404 ? 'NOT_FOUND' : 'INVALID_INPUT',
      error: inspected.error,
    };
  }

  const { impact } = inspected;
  if (!impact.canDelete) {
    return {
      ok: false,
      status: 409,
      code: 'HISTORY_PROTECTED',
      error:
        'Exclusão bloqueada para preservar o histórico da organização. Arquive a equipe para retirá-la da operação sem perder registros.',
      impact,
    };
  }

  const now = FieldValue.serverTimestamp();
  const batch = db.batch();

  // Remove vínculos ativos atuais (sem histórico anterior) e sincroniza users.teamIds e publicProfiles.teamIds
  for (const member of impact.activeMemberships) {
    const memRef = db.doc(`teamMemberships/${teamId}_${member.uid}`);
    batch.delete(memRef);

    const [userSnap, pubSnap, allActiveSnap] = await Promise.all([
      db.doc(`users/${member.uid}`).get(),
      db.doc(`publicProfiles/${member.uid}`).get(),
      db
        .collection('teamMemberships')
        .where('uid', '==', member.uid)
        .where('status', '==', 'active')
        .get(),
    ]);

    const nextTeamIds = Array.from(
      new Set(
        allActiveSnap.docs
          .map((d) => String(d.data()?.teamId || ''))
          .filter((id) => id && id !== teamId)
      )
    );

    if (userSnap.exists) {
      batch.update(userSnap.ref, { teamIds: nextTeamIds, updatedAt: now });
    }
    if (pubSnap.exists) {
      batch.update(pubSnap.ref, { teamIds: nextTeamIds, updatedAt: now });
    }
  }

  // Arquiva vagas vazias (sem candidaturas) vinculadas à equipe para manter consistência
  if (impact.vacanciesCount > 0) {
    const vacSnap = await db.collection('vacancies').where('teamId', '==', teamId).get();
    for (const vDoc of vacSnap.docs) {
      batch.delete(vDoc.ref);
    }
  }

  batch.delete(db.doc(`teams/${teamId}`));
  batch.set(db.collection('auditLogs').doc(), {
    actorUid: actor.uid,
    actorLabel: actor.displayName || actor.uid,
    action: 'DELETE_TEAM',
    entityType: 'teams',
    entityId: teamId,
    summary: `Equipe "${impact.teamName}" (${teamId}) excluída sem histórico vinculado (${impact.activeMemberships.length} vínculo(s) limpo(s)).`,
    createdAt: now,
  });

  await batch.commit();
  return { ok: true, status: 200, deleted: true, impact };
}

// =============================================================================
// ETAPA 5: DA CANDIDATURA APROVADA AO INTEGRANTE / ELENCO
// =============================================================================

export interface ApplicationOnboardingRecordServer {
  applicationId: string;
  uid: string;
  code?: string;
  displayName: string;
  brawlTag?: string;
  role: UserRole;
  teamId?: string;
  teamName?: string;
  roleInTeam?: TeamMemberRole | 'none';
  mode: 'created' | 'linked';
  onboardedBy: string;
  onboardedByLabel?: string;
  onboardedAt?: string | null;
}

export interface ApplicationOnboardingMatchCandidateServer {
  uid: string;
  fullName: string;
  displayName: string;
  code: string;
  brawlTag?: string;
  brawlTagStatus?: ServerUserPrivate['brawlTagStatus'];
  roles: UserRole[];
  teamIds: string[];
  status: ServerUserPrivate['status'];
  matchReasons: Array<'uid' | 'brawlTag' | 'email'>;
}

export interface ApplicationOnboardingCheckResult {
  ok: boolean;
  status: number;
  error?: string;
  applicationId?: string;
  stage?: string;
  eligible?: boolean;
  reason?: string;
  mode?: 'already_onboarded' | 'new_account' | 'existing_match' | 'ambiguous';
  existingOnboarding?: ApplicationOnboardingRecordServer | null;
  suggested?: {
    nick: string;
    fullName: string;
    brawlTag: string;
    privateEmail: string;
    teamId: string;
    teamName: string;
    role: UserRole;
    roleInTeam: TeamMemberRole | 'none';
    vacancyTitle: string;
    vacancyRoleTarget: string;
  };
  matchedUsers?: ApplicationOnboardingMatchCandidateServer[];
}

export interface OnboardApprovedApplicationInput {
  action: 'create_new' | 'link_existing';
  targetUid?: string;
  fullName?: string;
  displayName?: string;
  email?: string;
  code?: string;
  brawlTag?: string;
  role?: UserRole;
  teamId?: string;
  roleInTeam?: TeamMemberRole | 'none';
  confirmCreateDespiteMatch?: boolean;
}

export interface OnboardApprovedApplicationResult {
  ok: boolean;
  status: number;
  code?: string;
  error?: string;
  mode?: 'created' | 'linked';
  onboarding?: ApplicationOnboardingRecordServer;
  credentials?: {
    uid: string;
    code: string;
    loginEmail: string;
    temporaryPassword: string;
  };
  matchedUsers?: ApplicationOnboardingMatchCandidateServer[];
}

function formatOnboardingTs(val: unknown): string | null {
  if (!val) return null;
  if (
    typeof val === 'object' &&
    val !== null &&
    'toDate' in val &&
    typeof (val as { toDate: () => Date }).toDate === 'function'
  ) {
    return (val as { toDate: () => Date }).toDate().toISOString();
  }
  if (val instanceof Date) return val.toISOString();
  if (typeof val === 'string') return val;
  return null;
}

function extractPrivateEmailFromAnswers(answers: unknown): string {
  if (!answers || typeof answers !== 'object') return '';
  const map = answers as Record<string, unknown>;
  for (const [key, val] of Object.entries(map)) {
    const k = key.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    if (k === 'e-mail' || k === 'email' || k.includes('e-mail') || k.includes('email')) {
      const candidate = String(val || '').trim().toLowerCase();
      if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(candidate)) {
        return candidate;
      }
    }
  }
  return '';
}

function inferSuggestedRoleFromVacancy(roleTarget: string): {
  role: UserRole;
  roleInTeam: TeamMemberRole;
} {
  const clean = roleTarget
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
  if (clean.includes('gestor') || clean.includes('manager')) {
    return { role: 'manager', roleInTeam: 'manager' };
  }
  if (clean.includes('tecnico') || clean.includes('coach') || clean.includes('treinador')) {
    return { role: 'coach', roleInTeam: 'coach' };
  }
  if (clean.includes('analista') || clean.includes('analyst')) {
    return { role: 'coach', roleInTeam: 'analyst' };
  }
  if (clean.includes('reserva') || clean.includes('reserve')) {
    return { role: 'player', roleInTeam: 'reserve' };
  }
  return { role: 'player', roleInTeam: 'starter' };
}

async function findMatchingUserAccountsForApplication(
  db: Firestore,
  params: {
    applicantUid?: string;
    brawlTag?: string;
    email?: string;
  }
): Promise<ApplicationOnboardingMatchCandidateServer[]> {
  const byUid = new Map<
    string,
    {
      data: ServerUserPrivate;
      reasons: Set<'uid' | 'brawlTag' | 'email'>;
    }
  >();

  const register = (uid: string, data: ServerUserPrivate, reason: 'uid' | 'brawlTag' | 'email') => {
    const existing = byUid.get(uid);
    if (existing) {
      existing.reasons.add(reason);
    } else {
      byUid.set(uid, { data, reasons: new Set([reason]) });
    }
  };

  const applicantUid = String(params.applicantUid || '').trim();
  const tagCheck = params.brawlTag ? validateBrawlTagFormat(params.brawlTag) : { valid: false, normalized: '' };
  const normalizedTag = tagCheck.valid ? tagCheck.normalized : '';
  const cleanEmail = String(params.email || '').trim().toLowerCase();

  const queries: Array<Promise<void>> = [];

  if (applicantUid && isValidId(applicantUid) && !applicantUid.startsWith('pub_')) {
    queries.push(
      db
        .doc(`users/${applicantUid}`)
        .get()
        .then((snap) => {
          if (snap.exists) {
            register(snap.id, snap.data() as ServerUserPrivate, 'uid');
          }
        })
    );
  }

  if (normalizedTag) {
    queries.push(
      db
        .collection('users')
        .where('brawlTag', '==', normalizedTag)
        .limit(10)
        .get()
        .then((snap) => {
          snap.docs.forEach((d) => {
            register(d.id, d.data() as ServerUserPrivate, 'brawlTag');
          });
        })
    );
  }

  if (cleanEmail && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
    queries.push(
      db
        .collection('users')
        .where('email', '==', cleanEmail)
        .limit(10)
        .get()
        .then((snap) => {
          snap.docs.forEach((d) => {
            register(d.id, d.data() as ServerUserPrivate, 'email');
          });
        })
    );
  }

  await Promise.all(queries);

  return Array.from(byUid.entries())
    .map(([uid, entry]) => ({
      uid,
      fullName: String(entry.data.fullName || entry.data.displayName || uid),
      displayName: String(entry.data.displayName || uid),
      code: String(entry.data.code || ''),
      brawlTag: entry.data.brawlTag ? String(entry.data.brawlTag) : undefined,
      brawlTagStatus: entry.data.brawlTagStatus,
      roles: Array.isArray(entry.data.roles) ? entry.data.roles : [],
      teamIds: Array.isArray(entry.data.teamIds) ? entry.data.teamIds : [],
      status: entry.data.status || 'active',
      matchReasons: Array.from(entry.reasons),
    }))
    .sort((a, b) => b.matchReasons.length - a.matchReasons.length);
}

function serializeOnboardingDoc(
  applicationId: string,
  data: Record<string, unknown>
): ApplicationOnboardingRecordServer {
  return {
    applicationId,
    uid: String(data.uid || ''),
    code: data.code ? String(data.code) : undefined,
    displayName: String(data.displayName || ''),
    brawlTag: data.brawlTag ? String(data.brawlTag) : undefined,
    role: (data.role as UserRole) || 'player',
    teamId: data.teamId ? String(data.teamId) : undefined,
    teamName: data.teamName ? String(data.teamName) : undefined,
    roleInTeam: (data.roleInTeam as TeamMemberRole | 'none' | undefined) || undefined,
    mode: data.mode === 'linked' ? 'linked' : 'created',
    onboardedBy: String(data.onboardedBy || ''),
    onboardedByLabel: data.onboardedByLabel ? String(data.onboardedByLabel) : undefined,
    onboardedAt: formatOnboardingTs(data.onboardedAt),
  };
}

/**
 * Lista todos os vínculos já realizados entre candidaturas aprovadas e integrantes.
 * Restrito a administradores com permissão users.manage ou primary_admin.
 */
export async function listApplicationOnboardings(
  db: Firestore,
  actor: MemberAdminActor
): Promise<{ ok: boolean; status: number; error?: string; onboardings?: Record<string, ApplicationOnboardingRecordServer> }> {
  if (!canManageMembers(actor.capabilities)) {
    return {
      ok: false,
      status: 403,
      error: 'Apenas Administrador Principal ou Administrador Delegado com users.manage pode consultar cadastros de candidaturas.',
    };
  }

  const snap = await db.collection('applicationOnboardings').limit(500).get();
  const onboardings: Record<string, ApplicationOnboardingRecordServer> = {};
  for (const docSnap of snap.docs) {
    onboardings[docSnap.id] = serializeOnboardingDoc(docSnap.id, docSnap.data() || {});
  }
  return { ok: true, status: 200, onboardings };
}

/**
 * Inspeciona uma candidatura aprovada para pré-preencher o cadastro/vínculo de integrante,
 * detectando conta já vinculada, conta existente inequívoca ou ambiguidade entre contas.
 */
export async function inspectApplicationOnboarding(
  db: Firestore,
  actor: MemberAdminActor,
  applicationIdRaw: string
): Promise<ApplicationOnboardingCheckResult> {
  if (!canManageMembers(actor.capabilities)) {
    return {
      ok: false,
      status: 403,
      error: 'Apenas Administrador Principal ou Administrador Delegado com users.manage pode cadastrar integrantes a partir de candidaturas.',
    };
  }

  const applicationId = String(applicationIdRaw || '').trim();
  if (!isValidId(applicationId)) {
    return { ok: false, status: 400, error: 'ID de candidatura inválido.' };
  }

  const [appSnap, onboardingSnap] = await Promise.all([
    db.doc(`applications/${applicationId}`).get(),
    db.doc(`applicationOnboardings/${applicationId}`).get(),
  ]);

  if (!appSnap.exists) {
    return { ok: false, status: 404, error: 'Candidatura não encontrada.' };
  }

  const appData = appSnap.data() || {};
  const stage = String(appData.stage || 'recebida');
  const vacancyId = String(appData.vacancyId || '');
  const teamId = String(appData.teamId || '');

  const [vacancySnap, teamSnap] = await Promise.all([
    vacancyId && isValidId(vacancyId) ? db.doc(`vacancies/${vacancyId}`).get() : Promise.resolve(null),
    teamId && isValidId(teamId) ? db.doc(`teams/${teamId}`).get() : Promise.resolve(null),
  ]);

  const vacancyData = vacancySnap && vacancySnap.exists ? vacancySnap.data() || {} : {};
  const teamData = teamSnap && teamSnap.exists ? teamSnap.data() || {} : {};

  const suggestedNick = String(appData.applicantName || '').trim().slice(0, 32);
  const tagCheck = validateBrawlTagFormat(String(appData.brawlTag || ''));
  const suggestedBrawlTag = tagCheck.valid ? tagCheck.normalized : String(appData.brawlTag || '').trim().toUpperCase();
  const privateEmail = extractPrivateEmailFromAnswers(appData.answers);
  const vacancyRoleTarget = String(vacancyData.roleTarget || '');
  const inferred = inferSuggestedRoleFromVacancy(vacancyRoleTarget);

  const suggested = {
    nick: suggestedNick,
    fullName: suggestedNick,
    brawlTag: suggestedBrawlTag,
    privateEmail,
    teamId: teamId || String(vacancyData.teamId || ''),
    teamName: String(teamData.name || vacancyData.teamName || teamId || ''),
    role: inferred.role,
    roleInTeam: inferred.roleInTeam as TeamMemberRole | 'none',
    vacancyTitle: String(vacancyData.title || ''),
    vacancyRoleTarget,
  };

  if (onboardingSnap.exists) {
    return {
      ok: true,
      status: 200,
      applicationId,
      stage,
      eligible: false,
      reason: 'Esta candidatura já foi convertida ou vinculada a um integrante.',
      mode: 'already_onboarded',
      existingOnboarding: serializeOnboardingDoc(applicationId, onboardingSnap.data() || {}),
      suggested,
      matchedUsers: [],
    };
  }

  if (stage !== 'aprovada') {
    return {
      ok: true,
      status: 200,
      applicationId,
      stage,
      eligible: false,
      reason: 'Somente candidaturas na etapa "Aprovada" podem ser convertidas em integrante.',
      mode: 'new_account',
      existingOnboarding: null,
      suggested,
      matchedUsers: [],
    };
  }

  const matchedUsers = await findMatchingUserAccountsForApplication(db, {
    applicantUid: String(appData.applicantUid || ''),
    brawlTag: suggestedBrawlTag,
    email: privateEmail,
  });

  const mode: 'new_account' | 'existing_match' | 'ambiguous' =
    matchedUsers.length === 0
      ? 'new_account'
      : matchedUsers.length === 1
        ? 'existing_match'
        : 'ambiguous';

  return {
    ok: true,
    status: 200,
    applicationId,
    stage,
    eligible: true,
    mode,
    existingOnboarding: null,
    suggested,
    matchedUsers,
  };
}

/**
 * Converte uma candidatura aprovada em integrante (criando conta pelo fluxo seguro existente
 * ou vinculando uma conta existente sem duplicidade) e registra vínculo em `applicationOnboardings/{applicationId}`.
 */
export async function onboardApprovedApplication(
  db: Firestore,
  auth: Auth,
  actor: MemberAdminActor,
  applicationIdRaw: string,
  input: OnboardApprovedApplicationInput
): Promise<OnboardApprovedApplicationResult> {
  if (!canManageMembers(actor.capabilities)) {
    return {
      ok: false,
      status: 403,
      error: 'Apenas Administrador Principal ou Administrador Delegado com users.manage pode cadastrar integrantes a partir de candidaturas.',
    };
  }

  const applicationId = String(applicationIdRaw || '').trim();
  if (!isValidId(applicationId)) {
    return { ok: false, status: 400, error: 'ID de candidatura inválido.' };
  }

  const inspection = await inspectApplicationOnboarding(db, actor, applicationId);
  if (!inspection.ok) {
    return { ok: false, status: inspection.status, error: inspection.error };
  }

  if (inspection.mode === 'already_onboarded' && inspection.existingOnboarding) {
    return {
      ok: false,
      status: 409,
      code: 'ALREADY_ONBOARDED',
      error: 'Esta candidatura já foi cadastrada ou vinculada a um integrante. Não é permitido repetir o cadastro.',
      onboarding: inspection.existingOnboarding,
    };
  }

  if (!inspection.eligible || inspection.stage !== 'aprovada') {
    return {
      ok: false,
      status: 409,
      code: 'APPLICATION_NOT_APPROVED',
      error: inspection.reason || 'A candidatura precisa estar na etapa Aprovada antes do cadastro como integrante.',
    };
  }

  const suggested = inspection.suggested!;
  const chosenRole = (input.role || suggested.role || 'player') as UserRole;
  if (!VALID_ROLES.has(chosenRole) || chosenRole === 'primary_admin' || chosenRole === 'candidate') {
    return {
      ok: false,
      status: 400,
      error: 'Cargo inválido para cadastro a partir de candidatura (use player, coach, manager ou delegated_admin).',
    };
  }
  if (chosenRole === 'delegated_admin' && !actor.capabilities.isPrimaryAdmin) {
    return {
      ok: false,
      status: 403,
      error: 'Apenas o Administrador Principal pode conceder cargo de Administrador Delegado.',
    };
  }

  const chosenTeamId = String(input.teamId ?? suggested.teamId ?? '').trim();
  const chosenRoleInTeam = (input.roleInTeam ?? suggested.roleInTeam ?? 'starter') as TeamMemberRole | 'none';
  if (chosenRoleInTeam !== 'none' && !VALID_TEAM_ROLES.has(chosenRoleInTeam)) {
    return { ok: false, status: 400, error: 'Função no elenco inválida.' };
  }

  let resolvedTeamName = suggested.teamName;
  if (chosenTeamId) {
    if (!isValidId(chosenTeamId)) {
      return { ok: false, status: 400, error: 'ID da equipe inválido.' };
    }
    const teamSnap = await db.doc(`teams/${chosenTeamId}`).get();
    if (!teamSnap.exists || teamSnap.data()?.active === false) {
      return { ok: false, status: 404, error: 'Equipe selecionada não encontrada ou inativa.' };
    }
    resolvedTeamName = String(teamSnap.data()?.name || chosenTeamId);
  }

  // Reexecuta busca considerando também possíveis ajustes de e-mail/tag feitos pelo admin na revisão
  const finalNick = String(input.displayName ?? suggested.nick).trim().slice(0, 32);
  const finalFullName = String(input.fullName ?? finalNick).trim().slice(0, 80);
  const finalEmail = String(input.email ?? suggested.privateEmail ?? '').trim().toLowerCase();
  const rawTag = String(input.brawlTag ?? suggested.brawlTag ?? '').trim();
  const tagCheck = validateBrawlTagFormat(rawTag);
  const finalBrawlTag = tagCheck.valid ? tagCheck.normalized : '';

  const matchedUsers = await findMatchingUserAccountsForApplication(db, {
    applicantUid: undefined,
    brawlTag: finalBrawlTag || suggested.brawlTag,
    email: finalEmail || suggested.privateEmail,
  });

  // Merge com matches da inspeção inicial (incluindo applicantUid se aplicável)
  const mergedMatchMap = new Map<string, ApplicationOnboardingMatchCandidateServer>();
  for (const m of [...(inspection.matchedUsers || []), ...matchedUsers]) {
    const prev = mergedMatchMap.get(m.uid);
    if (prev) {
      prev.matchReasons = Array.from(new Set([...prev.matchReasons, ...m.matchReasons]));
    } else {
      mergedMatchMap.set(m.uid, { ...m, matchReasons: [...m.matchReasons] });
    }
  }
  const allMatches = Array.from(mergedMatchMap.values());

  // -------------------------------------------------------------------------
  // MODO 1: VINCULAR CONTA EXISTENTE (preserva dados e vínculos anteriores)
  // -------------------------------------------------------------------------
  if (input.action === 'link_existing') {
    const targetUid = String(input.targetUid || '').trim();
    if (!isValidId(targetUid)) {
      return {
        ok: false,
        status: 400,
        error: 'Selecione explicitamente a conta existente que deve ser vinculada.',
      };
    }

    const userRef = db.doc(`users/${targetUid}`);
    const pubRef = db.doc(`publicProfiles/${targetUid}`);
    const [userSnap, pubSnap] = await Promise.all([userRef.get(), pubRef.get()]);

    if (!userSnap.exists) {
      return { ok: false, status: 404, error: 'Conta existente selecionada não encontrada.' };
    }

    const existingUser = userSnap.data() as ServerUserPrivate;
    const currentRoles = Array.isArray(existingUser.roles) ? existingUser.roles : [];
    const nextRoles = Array.from(
      new Set<UserRole>([
        ...currentRoles.filter((r) => r !== 'candidate'),
        chosenRole,
      ])
    );

    const now = FieldValue.serverTimestamp();
    const userUpdate: Record<string, unknown> = {
      roles: nextRoles,
      status: 'active',
      updatedAt: now,
    };
    if (finalBrawlTag && !existingUser.brawlTag) {
      userUpdate.brawlTag = finalBrawlTag;
      userUpdate.brawlTagStatus = 'approved';
    } else if (finalBrawlTag && existingUser.brawlTag === finalBrawlTag && existingUser.brawlTagStatus !== 'approved') {
      userUpdate.brawlTagStatus = 'approved';
    }

    await userRef.update(userUpdate);

    const effectiveTag = String(existingUser.brawlTag || finalBrawlTag || '');
    const effectiveNick = String(existingUser.displayName || finalNick || targetUid).slice(0, 32);

    if (pubSnap.exists) {
      await pubRef.update({
        isActiveMember: true,
        showInEntrySelector: true,
        publicRole: ROLE_LABELS[chosenRole] || pubSnap.data()?.publicRole || 'Jogador',
        ...(effectiveTag ? { brawlTag: effectiveTag, brawlTagApproved: true } : {}),
        updatedAt: now,
      });
    } else {
      await pubRef.set({
        uid: targetUid,
        nickname: effectiveNick,
        publicRole: ROLE_LABELS[chosenRole] || 'Jogador',
        bio: '',
        layout: 'classic',
        teamIds: Array.isArray(existingUser.teamIds) ? existingUser.teamIds : [],
        ...(effectiveTag ? { brawlTag: effectiveTag, brawlTagApproved: true } : {}),
        socialLinks: {},
        isActiveMember: true,
        showInEntrySelector: true,
        moderationStatus: 'approved',
        createdAt: now,
        updatedAt: now,
      });
    }

    // Vincula à equipe escolhida preservando todos os vínculos já existentes
    if (chosenTeamId && chosenRoleInTeam !== 'none') {
      const rosterRes = await upsertTeamMembership(db, actor, {
        teamId: chosenTeamId,
        targetUid,
        nickname: effectiveNick,
        roleInTeam: chosenRoleInTeam,
      });
      if (!rosterRes.ok) {
        return { ok: false, status: rosterRes.status, error: rosterRes.error };
      }
    }

    const onboardingPayload = {
      applicationId,
      uid: targetUid,
      code: String(existingUser.code || ''),
      displayName: effectiveNick,
      ...(effectiveTag ? { brawlTag: effectiveTag } : {}),
      role: chosenRole,
      ...(chosenTeamId && chosenRoleInTeam !== 'none'
        ? { teamId: chosenTeamId, teamName: resolvedTeamName, roleInTeam: chosenRoleInTeam }
        : { roleInTeam: 'none' as const }),
      mode: 'linked' as const,
      onboardedBy: actor.uid,
      onboardedByLabel: actor.displayName || actor.uid,
      onboardedAt: now,
    };

    const onboardingRef = db.doc(`applicationOnboardings/${applicationId}`);
    // Garantia transacional final contra concorrência dupla
    let raceConflict = false;
    await db.runTransaction(async (tx) => {
      const current = await tx.get(onboardingRef);
      if (current.exists) {
        raceConflict = true;
        return;
      }
      tx.set(onboardingRef, onboardingPayload);
    });

    if (raceConflict) {
      return {
        ok: false,
        status: 409,
        code: 'ALREADY_ONBOARDED',
        error: 'Esta candidatura já foi vinculada em outra operação simultânea.',
      };
    }

    await db.collection('auditLogs').add({
      actorUid: actor.uid,
      actorLabel: actor.displayName || actor.uid,
      action: 'ONBOARD_APPLICATION_LINK_EXISTING',
      entityType: 'applications',
      entityId: applicationId,
      summary: `Candidatura ${applicationId} vinculada à conta existente ${effectiveNick} (${targetUid})${
        chosenTeamId && chosenRoleInTeam !== 'none'
          ? ` na equipe ${resolvedTeamName} (${chosenRoleInTeam})`
          : ''
      }.`,
      createdAt: now,
    });

    return {
      ok: true,
      status: 200,
      mode: 'linked',
      onboarding: {
        ...onboardingPayload,
        onboardedAt: new Date().toISOString(),
      },
    };
  }

  // -------------------------------------------------------------------------
  // MODO 2: CRIAR NOVA CONTA DE INTEGRANTE (reutilizando createApprovedMember)
  // -------------------------------------------------------------------------
  if (input.action !== 'create_new') {
    return {
      ok: false,
      status: 400,
      error: 'Ação inválida: informe "create_new" ou "link_existing".',
    };
  }

  if (allMatches.length > 1) {
    return {
      ok: false,
      status: 409,
      code: 'AMBIGUOUS_ACCOUNT_MATCH',
      error:
        'Foram encontradas múltiplas contas compatíveis com os dados desta candidatura. Revise os registros e selecione explicitamente qual conta vincular.',
      matchedUsers: allMatches,
    };
  }

  if (allMatches.length === 1 && !input.confirmCreateDespiteMatch) {
    return {
      ok: false,
      status: 409,
      code: 'EXISTING_ACCOUNT_MATCH',
      error:
        'Já existe uma conta compatível com esta candidatura. Vincule à conta existente para evitar duplicidade.',
      matchedUsers: allMatches,
    };
  }

  // Rejeita criação se houver colisão direta de e-mail ou Brawl Tag com uma conta ativa existente
  const hasHardCollision = allMatches.some(
    (m) => m.matchReasons.includes('email') || m.matchReasons.includes('brawlTag')
  );
  if (hasHardCollision) {
    return {
      ok: false,
      status: 409,
      code: 'EXISTING_ACCOUNT_COLLISION',
      error:
        'E-mail ou Brawl Tag já pertencem a uma conta existente na plataforma. Utilize a opção "Vincular à conta existente".',
      matchedUsers: allMatches,
    };
  }

  const created = await createApprovedMember(db, auth, actor, {
    fullName: finalFullName,
    displayName: finalNick,
    email: finalEmail || undefined,
    code: input.code,
    brawlTag: finalBrawlTag || undefined,
    role: chosenRole,
    teamId: chosenTeamId && chosenRoleInTeam !== 'none' ? chosenTeamId : undefined,
    roleInTeam: chosenRoleInTeam,
  });

  if (!created.ok || !created.uid || !created.code) {
    return {
      ok: false,
      status: created.status,
      error: created.error || 'Não foi possível criar a conta do integrante.',
    };
  }

  const now = FieldValue.serverTimestamp();
  const onboardingPayload = {
    applicationId,
    uid: created.uid,
    code: created.code,
    displayName: finalNick,
    ...(finalBrawlTag ? { brawlTag: finalBrawlTag } : {}),
    role: chosenRole,
    ...(chosenTeamId && chosenRoleInTeam !== 'none'
      ? { teamId: chosenTeamId, teamName: resolvedTeamName, roleInTeam: chosenRoleInTeam }
      : { roleInTeam: 'none' as const }),
    mode: 'created' as const,
    onboardedBy: actor.uid,
    onboardedByLabel: actor.displayName || actor.uid,
    onboardedAt: now,
  };

  await db.doc(`applicationOnboardings/${applicationId}`).set(onboardingPayload);
  await db.collection('auditLogs').add({
    actorUid: actor.uid,
    actorLabel: actor.displayName || actor.uid,
    action: 'ONBOARD_APPLICATION_CREATE_MEMBER',
    entityType: 'applications',
    entityId: applicationId,
    summary: `Candidatura aprovada ${applicationId} convertida em integrante ${finalNick} (${created.code})${
      chosenTeamId && chosenRoleInTeam !== 'none'
        ? ` e vinculada à equipe ${resolvedTeamName} (${chosenRoleInTeam})`
        : ''
    }.`,
    createdAt: now,
  });

  return {
    ok: true,
    status: 201,
    mode: 'created',
    onboarding: {
      ...onboardingPayload,
      onboardedAt: new Date().toISOString(),
    },
    credentials: {
      uid: created.uid,
      code: created.code,
      loginEmail: created.loginEmail!,
      temporaryPassword: created.temporaryPassword!,
    },
  };
}

