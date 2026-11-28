import crypto from 'node:crypto';
import { FieldValue, type Firestore } from 'firebase-admin/firestore';
import {
  isValidId,
  type ServerCapabilities,
  type ServerUserPrivate,
  type UserRole,
} from './permissions.ts';
import { isAdminOnlyProfile } from '../src/lib/memberEligibility.ts';

export interface NotificationActor {
  uid: string;
  displayName: string;
  capabilities: ServerCapabilities;
}

export interface EligibleRecipient {
  uid: string;
  displayName: string;
  fullName?: string;
  code?: string;
  roles: UserRole[];
  teamIds: string[];
  isAdminOnly: boolean;
}

export interface DispatchNotificationsInput {
  recipientUids?: string[];
  recipientUid?: string;
  title?: string;
  body?: string;
  category?: 'system' | 'training' | 'match' | 'recruitment' | 'admin';
  targetRoute?: string;
  dispatchKey?: string;
}

export interface DispatchNotificationsResult {
  ok: boolean;
  status: number;
  error?: string;
  dispatchId?: string;
  sentCount: number;
  duplicateSkippedCount: number;
  blockedCount: number;
  blockedUids?: string[];
}

const VALID_CATEGORIES = new Set(['system', 'training', 'match', 'recruitment', 'admin']);

/**
 * Resolve o conjunto de UIDs que o remetente está autorizado a notificar conforme seu cargo:
 * - Administradores (`primary_admin` ou `delegated_admin`): todos os usuários ativos (não suspensos).
 * - Gestores e Técnicos (`manager` / `coach`): apenas integrantes ativos vinculados às equipes
 *   gerenciadas ou treinadas pelo remetente.
 */
export async function listEligibleNotificationRecipients(
  db: Firestore,
  actor: NotificationActor
): Promise<EligibleRecipient[]> {
  const canSend =
    actor.capabilities.isAnyAdmin ||
    actor.capabilities.isManager ||
    actor.capabilities.isCoach;
  if (!canSend) return [];

  const [usersSnap, membershipsSnap] = await Promise.all([
    db.collection('users').where('status', '==', 'active').limit(300).get(),
    db.collection('teamMemberships').where('status', '==', 'active').limit(500).get(),
  ]);

  const activeMemberships = membershipsSnap.docs.map((d) => {
    const data = d.data() || {};
    const rawRole = String(data.roleInTeam || 'starter');
    const roleInTeam = (
      ['manager', 'coach', 'starter', 'reserve', 'analyst'].includes(rawRole)
        ? rawRole
        : 'starter'
    ) as 'manager' | 'coach' | 'starter' | 'reserve' | 'analyst';
    return {
      uid: String(data.uid || ''),
      teamId: String(data.teamId || ''),
      roleInTeam,
      status: 'active' as const,
    };
  });

  // Equipes sob responsabilidade de manager/coach
  const actorManagedTeamIds = new Set<string>(actor.capabilities.teamIds || []);
  for (const m of activeMemberships) {
    if (m.uid === actor.uid && (m.roleInTeam === 'manager' || m.roleInTeam === 'coach')) {
      actorManagedTeamIds.add(m.teamId);
    }
  }

  const teamsByUid = new Map<string, Set<string>>();
  for (const m of activeMemberships) {
    if (!m.uid || !m.teamId) continue;
    const set = teamsByUid.get(m.uid) || new Set<string>();
    set.add(m.teamId);
    teamsByUid.set(m.uid, set);
  }

  const recipients: EligibleRecipient[] = [];

  for (const docSnap of usersSnap.docs) {
    const data = docSnap.data() as Partial<ServerUserPrivate>;
    const uid = docSnap.id;
    const roles: UserRole[] = Array.isArray(data.roles) ? data.roles : [];
    const mergedTeams = new Set<string>([
      ...(Array.isArray(data.teamIds) ? data.teamIds : []),
      ...(teamsByUid.get(uid) ? Array.from(teamsByUid.get(uid)!) : []),
    ]);
    const teamIds = Array.from(mergedTeams);

    if (!actor.capabilities.isAnyAdmin) {
      // Gestor / técnico só pode enviar avisos para integrantes das suas equipes
      const sharesTeam = teamIds.some((tid) => actorManagedTeamIds.has(tid));
      if (!sharesTeam) continue;
    }

    recipients.push({
      uid,
      displayName: String(data.displayName || data.fullName || uid),
      fullName: data.fullName ? String(data.fullName) : undefined,
      code: data.code ? String(data.code) : undefined,
      roles,
      teamIds,
      isAdminOnly: isAdminOnlyProfile({ uid, roles, teamIds }, activeMemberships),
    });
  }

  return recipients.sort((a, b) =>
    a.displayName.localeCompare(b.displayName, 'pt-BR', { sensitivity: 'base' })
  );
}

/**
 * Envia avisos para um ou múltiplos destinatários validados no servidor conforme o cargo do remetente.
 * Deduplica UIDs na requisição e impede reenvio duplicado da mesma campanha no intervalo recente.
 */
export async function dispatchNotifications(
  db: Firestore,
  actor: NotificationActor,
  input: DispatchNotificationsInput,
  nowMs = Date.now()
): Promise<DispatchNotificationsResult> {
  const canSend =
    actor.capabilities.isAnyAdmin ||
    actor.capabilities.isManager ||
    actor.capabilities.isCoach;
  if (!canSend) {
    return {
      ok: false,
      status: 403,
      error: 'Sem permissão para disparar avisos.',
      sentCount: 0,
      duplicateSkippedCount: 0,
      blockedCount: 0,
    };
  }

  const title = String(input.title || '').trim().slice(0, 120);
  const msgBody = String(input.body || '').trim().slice(0, 500);
  const category =
    input.category && VALID_CATEGORIES.has(input.category) ? input.category : 'system';
  const targetRoute = input.targetRoute ? String(input.targetRoute).trim().slice(0, 200) : '';

  const rawRecipients = Array.isArray(input.recipientUids)
    ? input.recipientUids
    : input.recipientUid
      ? [input.recipientUid]
      : [];

  const validRawUids = rawRecipients
    .map((u) => String(u || '').trim())
    .filter((u) => isValidId(u));

  const uniqueRequestedUids = Array.from(new Set(validRawUids));
  const requestDuplicates = validRawUids.length - uniqueRequestedUids.length;

  if (uniqueRequestedUids.length === 0 || title.length < 1 || msgBody.length < 1) {
    return {
      ok: false,
      status: 400,
      error: 'Selecione ao menos um destinatário válido e informe título e mensagem.',
      sentCount: 0,
      duplicateSkippedCount: requestDuplicates,
      blockedCount: 0,
    };
  }

  if (uniqueRequestedUids.length > 200) {
    return {
      ok: false,
      status: 400,
      error: 'Limite máximo de 200 destinatários por disparo.',
      sentCount: 0,
      duplicateSkippedCount: requestDuplicates,
      blockedCount: 0,
    };
  }

  // Valida elegibilidade real de cada destinatário segundo o cargo de quem envia
  const eligibleList = await listEligibleNotificationRecipients(db, actor);
  const eligibleSet = new Set(eligibleList.map((r) => r.uid));

  const authorizedUids: string[] = [];
  const blockedUids: string[] = [];
  for (const uid of uniqueRequestedUids) {
    if (eligibleSet.has(uid)) {
      authorizedUids.push(uid);
    } else {
      blockedUids.push(uid);
    }
  }

  if (authorizedUids.length === 0) {
    return {
      ok: false,
      status: 403,
      error:
        'Nenhum dos destinatários informados está autorizado para o seu cargo ou ativo na plataforma.',
      sentCount: 0,
      duplicateSkippedCount: requestDuplicates,
      blockedCount: blockedUids.length,
      blockedUids,
    };
  }

  // Proteção contra reenvio duplicado (duplo clique ou reexecução em janela de 2 minutos)
  const bucket = Math.floor(nowMs / (2 * 60 * 1000));
  const canonicalPayload = input.dispatchKey?.trim()
    ? `${actor.uid}|key:${input.dispatchKey.trim()}`
    : `${actor.uid}|${category}|${title}|${msgBody}|${[...authorizedUids].sort().join(',')}|${bucket}`;
  const dispatchId = `nd_${crypto.createHash('sha256').update(canonicalPayload).digest('hex').slice(0, 24)}`;

  const dedupRef = db.doc(`notificationDispatches/${dispatchId}`);
  const IN_PROGRESS_STALE_MS = 30_000;
  const dedupCheck = await db.runTransaction(async (tx) => {
    const snap = await tx.get(dedupRef);
    if (snap.exists) {
      const data = snap.data() || {};
      const status = String(data.status || 'completed');
      const updatedAtMs = Number(data.updatedAtMs || data.createdAtMs || 0);
      if (status === 'completed') {
        return { skip: true as const, reason: 'completed' as const };
      }
      if (status === 'in_progress' && nowMs - updatedAtMs < IN_PROGRESS_STALE_MS) {
        return { skip: true as const, reason: 'in_progress' as const };
      }
    }
    tx.set(
      dedupRef,
      {
        dispatchId,
        actorUid: actor.uid,
        title,
        category,
        recipientCount: authorizedUids.length,
        status: 'in_progress',
        createdAt: FieldValue.serverTimestamp(),
        createdAtMs: nowMs,
        updatedAtMs: nowMs,
      },
      { merge: true }
    );
    return { skip: false as const };
  });

  if (dedupCheck.skip) {
    return {
      ok: true,
      status: 200,
      dispatchId,
      sentCount: 0,
      duplicateSkippedCount: authorizedUids.length + requestDuplicates,
      blockedCount: blockedUids.length,
      blockedUids: blockedUids.length > 0 ? blockedUids : undefined,
    };
  }

  const now = FieldValue.serverTimestamp();
  const batch = db.batch();
  for (const recipientUid of authorizedUids) {
    const notifRef = db.collection('notifications').doc();
    batch.set(notifRef, {
      recipientUid,
      title,
      body: msgBody,
      category,
      ...(targetRoute ? { targetRoute } : {}),
      read: false,
      createdAt: now,
    });
  }

  batch.set(db.collection('auditLogs').doc(), {
    actorUid: actor.uid,
    actorLabel: actor.displayName || actor.uid,
    action: 'SEND_NOTIFICATION',
    entityType: 'notifications',
    entityId: dispatchId,
    summary: `Aviso "${title}" enviado para ${authorizedUids.length} destinatário(s)${blockedUids.length > 0 ? ` (${blockedUids.length} fora do escopo)` : ''}.`,
    createdAt: now,
  });

  batch.set(
    dedupRef,
    {
      status: 'completed',
      completedAt: now,
      updatedAtMs: Date.now(),
    },
    { merge: true }
  );

  try {
    await batch.commit();
  } catch (err) {
    await dedupRef
      .set(
        {
          status: 'failed',
          failedAtMs: Date.now(),
          updatedAtMs: Date.now(),
          lastError: err instanceof Error ? err.message.slice(0, 200) : 'batch_commit_failed',
        },
        { merge: true }
      )
      .catch(() => undefined);

    return {
      ok: false,
      status: 500,
      error: 'Falha temporária ao gravar avisos. Tente enviar novamente.',
      dispatchId,
      sentCount: 0,
      duplicateSkippedCount: 0,
      blockedCount: blockedUids.length,
      blockedUids: blockedUids.length > 0 ? blockedUids : undefined,
    };
  }

  return {
    ok: true,
    status: 201,
    dispatchId,
    sentCount: authorizedUids.length,
    duplicateSkippedCount: requestDuplicates,
    blockedCount: blockedUids.length,
    blockedUids: blockedUids.length > 0 ? blockedUids : undefined,
  };
}
