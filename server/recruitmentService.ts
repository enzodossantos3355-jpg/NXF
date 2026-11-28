import { FieldValue, type Firestore } from 'firebase-admin/firestore';
import { isValidId } from './permissions.ts';
import { lookupBrawlPlayerByTag, type BrawlPlayerLookupResult } from './brawlStarsService.ts';
import {
  buildApplicationAnswersMap,
  validateStructuredRecruitmentInput,
  type StructuredRecruitmentInput,
  type TagVerificationStatus,
} from '../src/lib/recruitmentHelpers.ts';

export interface RecruitmentActor {
  uid: string;
  email?: string;
  displayName?: string;
}

export interface SubmitApplicationInput extends Partial<StructuredRecruitmentInput> {
  vacancyId?: string;
}

export interface SubmitApplicationResult {
  ok: boolean;
  status: number;
  error?: string;
  applicationId?: string;
  brawlTag?: string;
  tagVerificationStatus?: TagVerificationStatus;
  verifiedPlayerName?: string;
}

/**
 * Registra uma candidatura usando exatamente os 6 campos obrigatórios da NXF eSports.
 * - Valida formato da Tag do Brawl Stars no backend independentemente da disponibilidade da API Supercell.
 * - Tenta verificação oficial quando o token estiver presente; se a API estiver indisponível,
 *   retornar 403/5xx ou não concluir a verificação, persiste como `pending_verification`.
 * - Mantém estritamente os campos top-level aceitos por `firestore.rules` (`isValidApplication`),
 *   preservando compatibilidade total com candidaturas antigas e movimentações de etapa no cliente.
 */
export async function submitRecruitmentApplication(
  db: Firestore,
  actor: RecruitmentActor,
  input: SubmitApplicationInput,
  deps?: {
    lookupPlayer?: (tag: string) => Promise<BrawlPlayerLookupResult>;
  }
): Promise<SubmitApplicationResult> {
  const vacancyId = String(input.vacancyId || '').trim();
  if (!isValidId(vacancyId)) {
    return { ok: false, status: 400, error: 'Vaga inválida.' };
  }

  const validation = validateStructuredRecruitmentInput({
    nick: input.nick,
    email: input.email || actor.email,
    brawlTag: input.brawlTag,
    competitiveExperience: input.competitiveExperience,
    trainingAvailability: input.trainingAvailability,
    motivation: input.motivation,
  });

  if (!validation.ok) {
    return { ok: false, status: 400, error: validation.error };
  }

  const vacancySnap = await db.doc(`vacancies/${vacancyId}`).get();
  if (!vacancySnap.exists) {
    return { ok: false, status: 404, error: 'Vaga não encontrada.' };
  }

  const vacancy = vacancySnap.data() || {};
  if (vacancy.status !== 'open') {
    return {
      ok: false,
      status: 409,
      error: 'Esta vaga não está mais aberta para novas candidaturas.',
    };
  }

  const teamId = String(vacancy.teamId || '').trim();
  if (!isValidId(teamId)) {
    return { ok: false, status: 400, error: 'Equipe associada à vaga inválida.' };
  }

  const applicationId = `${vacancyId}_${actor.uid}`;
  const appRef = db.doc(`applications/${applicationId}`);
  const existingSnap = await appRef.get();
  if (existingSnap.exists) {
    return {
      ok: false,
      status: 409,
      error: 'Você já possui uma candidatura registrada para esta vaga.',
    };
  }

  // Verificação oficial não-bloqueante: obrigatoriedade de formato já foi validada acima
  let tagVerificationStatus: TagVerificationStatus = 'pending_verification';
  let verifiedPlayerName: string | undefined;

  const lookupFn = deps?.lookupPlayer || lookupBrawlPlayerByTag;
  try {
    const lookup = await lookupFn(validation.data.brawlTag);
    if (lookup.ok && lookup.player) {
      tagVerificationStatus = 'verified';
      verifiedPlayerName = lookup.player.name;
    } else {
      tagVerificationStatus = 'pending_verification';
    }
  } catch {
    tagVerificationStatus = 'pending_verification';
  }

  const answers = buildApplicationAnswersMap(validation.data, tagVerificationStatus);
  const now = FieldValue.serverTimestamp();

  await appRef.set({
    vacancyId,
    teamId,
    applicantUid: actor.uid,
    applicantName: validation.data.nick,
    brawlTag: validation.data.brawlTag,
    answers,
    stage: 'recebida',
    createdAt: now,
    updatedAt: now,
  });

  return {
    ok: true,
    status: 201,
    applicationId,
    brawlTag: validation.data.brawlTag,
    tagVerificationStatus,
    verifiedPlayerName,
  };
}
