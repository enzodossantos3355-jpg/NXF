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
