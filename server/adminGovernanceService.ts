import type { Auth } from 'firebase-admin/auth';
import { FieldValue, type Firestore } from 'firebase-admin/firestore';
import type { ServerAdminGrant, ServerCapabilities, ServerUserPrivate, UserRole } from './permissions.ts';

const VALID_ROLES = new Set<UserRole>([
  'primary_admin',
  'delegated_admin',
  'manager',
  'coach',
  'player',
  'candidate',
]);

const ROLE_LABELS: Record<UserRole, string> = {
  primary_admin: 'Administrador Principal',
  delegated_admin: 'Administrador Delegado',
  manager: 'Gestor de Equipe',
  coach: 'Coach',
  player: 'Jogador Oficial',
  candidate: 'Candidato',
};

export interface GovernanceActor {
  uid: string;
  displayName: string;
  capabilities: ServerCapabilities;
}

export type PrimaryAdminAction = 'promote' | 'revoke';

export interface PrimaryAdminMutationResult {
  ok: boolean;
  status: number;
  error?: string;
  code?: 'INVALID_INPUT' | 'NOT_FOUND' | 'LAST_PRIMARY' | 'INTERNAL_ERROR';
  roles?: UserRole[];
  activePrimaryCount?: number;
}

export interface AssignRoleResult {
  ok: boolean;
  status: number;
  error?: string;
  roles?: UserRole[];
}

// Per-Firestore instance serialization mutex ensures concurrent primary-admin
// mutations within the same backend instance execute strictly one after another,
// complementing Firestore's server-side transaction conflict detection across instances.
const primaryAdminLocks = new WeakMap<object, Promise<void>>();

async function withPrimaryAdminMutex<T>(db: Firestore, work: () => Promise<T>): Promise<T> {
  const key = db as unknown as object;
  const previous = primaryAdminLocks.get(key) ?? Promise.resolve();
  let release!: () => void;
  const current = new Promise<void>((resolve) => {
    release = resolve;
  });
  const chained = previous.then(() => current);
  primaryAdminLocks.set(key, chained);

  await previous;
  try {
    return await work();
  } finally {
    release();
    if (primaryAdminLocks.get(key) === chained) {
      primaryAdminLocks.delete(key);
    }
  }
}

export async function updatePrimaryAdminRole(
  db: Firestore,
  auth: Pick<Auth, 'setCustomUserClaims' | 'revokeRefreshTokens'>,
  actor: GovernanceActor,
  params: { targetUid: string; action: PrimaryAdminAction }
): Promise<PrimaryAdminMutationResult> {
  const { targetUid, action } = params;
  if (!targetUid || (action !== 'promote' && action !== 'revoke')) {
    return {
      ok: false,
      status: 400,
      code: 'INVALID_INPUT',
      error: 'Ação ou UID inválido. Use promote ou revoke.',
    };
  }

  return withPrimaryAdminMutex(db, async () => {
    let updatedRoles: UserRole[] = [];
    let nextActiveCount = 0;

    try {
      await db.runTransaction(async (tx) => {
        // Read shared governance sentinel inside transaction so Firestore enforces
        // cross-instance serializability when two admins revoke each other simultaneously.
        const settingsRef = db.doc('systemSettings/global');
        await tx.get(settingsRef);

        const activePrimariesSnap = await tx.get(
          db.collection('admins').where('role', '==', 'primary_admin').where('active', '==', true)
        );
        const activePrimaryIds = new Set(activePrimariesSnap.docs.map((docSnap) => docSnap.id));
        const activePrimaryCount = activePrimaryIds.size;

        const userRef = db.doc(`users/${targetUid}`);
        const userSnap = await tx.get(userRef);
        if (!userSnap.exists) {
          throw new Error('NOT_FOUND:Usuário não encontrado.');
        }
        const targetUser = userSnap.data() as ServerUserPrivate;
        const targetDisplayName = targetUser.displayName || targetUid;

        const targetAdminRef = db.doc(`admins/${targetUid}`);
        const targetAdminSnap = await tx.get(targetAdminRef);
        const targetAdminData = targetAdminSnap.exists
          ? (targetAdminSnap.data() as ServerAdminGrant)
          : null;
        const isCurrentlyActivePrimary =
          Boolean(targetAdminData) &&
          targetAdminData!.role === 'primary_admin' &&
          targetAdminData!.active === true;

        if (action === 'revoke') {
          if (isCurrentlyActivePrimary && activePrimaryCount <= 1) {
            throw new Error(
              'LAST_PRIMARY:Bloqueado: não é permitido remover o último Administrador Principal ativo.'
            );
          }
          // Defensive check: even if target was listed in activePrimaryIds, never allow count to hit 0
          const remainingAfterRevoke = isCurrentlyActivePrimary
            ? activePrimaryCount - 1
            : activePrimaryCount;
          if (remainingAfterRevoke < 1) {
            throw new Error(
              'LAST_PRIMARY:Bloqueado: é obrigatório manter ao menos um Administrador Principal ativo.'
            );
          }
        }

        const now = FieldValue.serverTimestamp();
        if (action === 'promote') {
          updatedRoles = Array.from(
            new Set([
              ...(Array.isArray(targetUser.roles)
                ? targetUser.roles.filter((r) => r !== 'candidate')
                : []),
              'primary_admin',
            ])
          );
          tx.set(
            targetAdminRef,
            {
              uid: targetUid,
              role: 'primary_admin',
              permissions: ['*'],
              active: true,
              grantedBy: actor.uid,
              createdAt:
                targetAdminSnap.exists
                  ? (targetAdminSnap.data() as Record<string, unknown> | undefined)?.createdAt || now
                  : now,
              updatedAt: now,
            },
            { merge: true }
          );
          tx.update(userRef, { roles: updatedRoles, updatedAt: now });
          tx.set(
            db.doc(`publicProfiles/${targetUid}`),
            {
              uid: targetUid,
              nickname: targetDisplayName,
              publicRole: ROLE_LABELS.primary_admin,
              layout: 'classic',
              isActiveMember: true,
              showInEntrySelector: true,
              moderationStatus: 'approved',
              createdAt: now,
              updatedAt: now,
            },
            { merge: true }
          );
          nextActiveCount = isCurrentlyActivePrimary ? activePrimaryCount : activePrimaryCount + 1;
        } else {
          updatedRoles = (Array.isArray(targetUser.roles) ? targetUser.roles : []).filter(
            (r) => r !== 'primary_admin'
          );
          if (updatedRoles.length === 0) {
            updatedRoles = ['candidate'];
          }
          tx.set(
            targetAdminRef,
            {
              active: false,
              updatedAt: now,
            },
            { merge: true }
          );
          tx.update(userRef, { roles: updatedRoles, updatedAt: now });
          nextActiveCount = Math.max(1, activePrimaryCount - (isCurrentlyActivePrimary ? 1 : 0));
        }

        tx.set(
          settingsRef,
          {
            primaryAdminCount: nextActiveCount,
            updatedBy: actor.uid,
            updatedAt: now,
          },
          { merge: true }
        );

        tx.set(db.collection('auditLogs').doc(), {
          actorUid: actor.uid,
          actorLabel: actor.displayName || actor.uid,
          action: action === 'promote' ? 'PROMOTE_PRIMARY_ADMIN' : 'REVOKE_PRIMARY_ADMIN',
          entityType: 'admins',
          entityId: targetUid,
          summary: `${action === 'promote' ? 'Promoção' : 'Revogação'} de Administrador Principal para ${targetDisplayName}.`,
          createdAt: now,
        });
      });

      const hasPrimary = updatedRoles.includes('primary_admin');
      await auth.setCustomUserClaims(targetUid, {
        primaryAdmin: hasPrimary,
        cms: hasPrimary,
        roles: updatedRoles,
      });
      if (action === 'revoke') {
        await auth.revokeRefreshTokens(targetUid);
      }

      return {
        ok: true,
        status: 200,
        roles: updatedRoles,
        activePrimaryCount: nextActiveCount,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.startsWith('NOT_FOUND:')) {
        return {
          ok: false,
          status: 404,
          code: 'NOT_FOUND',
          error: msg.replace('NOT_FOUND:', ''),
        };
      }
      if (msg.startsWith('LAST_PRIMARY:')) {
        return {
          ok: false,
          status: 409,
          code: 'LAST_PRIMARY',
          error: msg.replace('LAST_PRIMARY:', ''),
        };
      }
      return {
        ok: false,
        status: 500,
        code: 'INTERNAL_ERROR',
        error: `Falha ao atualizar Administrador Principal: ${msg}`,
      };
    }
  });
}

export async function assignUserRole(
  db: Firestore,
  auth: Pick<Auth, 'setCustomUserClaims'>,
  actor: GovernanceActor,
  params: {
    targetUid: string;
    role: UserRole;
    delegatedPermissions?: string[];
  }
): Promise<AssignRoleResult> {
  const { targetUid, role, delegatedPermissions } = params;

  if (!role || !VALID_ROLES.has(role) || role === 'primary_admin') {
    return {
      ok: false,
      status: 400,
      error: 'Informe um cargo válido (player, coach, manager, delegated_admin ou candidate).',
    };
  }

  if (role === 'delegated_admin' && !actor.capabilities.isPrimaryAdmin) {
    return {
      ok: false,
      status: 403,
      error: 'Apenas o Administrador Principal pode conceder Administrador Delegado.',
    };
  }

  const userRef = db.doc(`users/${targetUid}`);
  const adminRef = db.doc(`admins/${targetUid}`);
  const [userSnap, adminSnap] = await Promise.all([userRef.get(), adminRef.get()]);

  if (!userSnap.exists) {
    return { ok: false, status: 404, error: 'Usuário não encontrado.' };
  }

  const targetUser = userSnap.data() as ServerUserPrivate;
  const targetAdmin = adminSnap.exists ? (adminSnap.data() as ServerAdminGrant) : null;
  const isTargetPrimaryAdmin =
    (Array.isArray(targetUser.roles) && targetUser.roles.includes('primary_admin')) ||
    (targetAdmin?.role === 'primary_admin' && targetAdmin?.active === true);

  // Prevent bypassing primary-admin protection via /roles endpoint
  if (isTargetPrimaryAdmin && role === 'candidate') {
    return {
      ok: false,
      status: 409,
      error:
        'Não é possível rebaixar um Administrador Principal para candidato por esta ação. Use a revogação protegida de Administrador Principal.',
    };
  }

  if (isTargetPrimaryAdmin && role === 'delegated_admin') {
    return {
      ok: false,
      status: 409,
      error:
        'Esta conta já é Administrador Principal. Revogue primeiro o cargo principal antes de alterar para Administrador Delegado.',
    };
  }

  const nextRoles: UserRole[] =
    role === 'candidate'
      ? ['candidate']
      : Array.from(
          new Set([
            ...(Array.isArray(targetUser.roles)
              ? targetUser.roles.filter((r) => r !== 'candidate')
              : []),
            role,
          ])
        );

  const cleanPerms = Array.isArray(delegatedPermissions)
    ? delegatedPermissions.filter((p) => typeof p === 'string').slice(0, 20)
    : targetUser.delegatedPermissions || [];

  const now = FieldValue.serverTimestamp();
  const batch = db.batch();

  batch.update(userRef, {
    roles: nextRoles,
    delegatedPermissions: cleanPerms,
    updatedAt: now,
  });

  if (role === 'delegated_admin') {
    batch.set(
      adminRef,
      {
        uid: targetUid,
        role: 'delegated_admin',
        permissions:
          cleanPerms.length > 0 ? cleanPerms : ['users.read', 'teams.manage', 'recruitment.manage'],
        active: true,
        grantedBy: actor.uid,
        createdAt: now,
        updatedAt: now,
      },
      { merge: true }
    );
  }

  if (role !== 'candidate') {
    batch.set(
      db.doc(`publicProfiles/${targetUid}`),
      {
        uid: targetUid,
        nickname: targetUser.displayName,
        publicRole: ROLE_LABELS[role],
        layout: 'classic',
        teamIds: targetUser.teamIds || [],
        isActiveMember: true,
        showInEntrySelector: true,
        moderationStatus: 'approved',
        createdAt: now,
        updatedAt: now,
      },
      { merge: true }
    );
  }

  batch.set(db.collection('auditLogs').doc(), {
    actorUid: actor.uid,
    actorLabel: actor.displayName || actor.uid,
    action: 'ASSIGN_ROLE',
    entityType: 'users',
    entityId: targetUid,
    summary: `Cargo ${role} atribuído a ${targetUser.displayName}.`,
    createdAt: now,
  });

  await batch.commit();

  const hasPrimary = nextRoles.includes('primary_admin');
  const hasCms = hasPrimary || cleanPerms.includes('cms.manage');
  await auth.setCustomUserClaims(targetUid, {
    primaryAdmin: hasPrimary,
    cms: hasCms,
    roles: nextRoles,
  });

  return { ok: true, status: 200, roles: nextRoles };
}
