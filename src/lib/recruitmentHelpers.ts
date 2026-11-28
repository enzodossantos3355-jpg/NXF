import { validateBrawlTagFormat } from './memberEligibility.ts';

export interface RecruitmentFieldSpec {
  key:
    | 'nick'
    | 'email'
    | 'brawlTag'
    | 'competitiveExperience'
    | 'trainingAvailability'
    | 'motivation';
  answerLabel: string;
  placeholder: string;
  inputType: 'text' | 'email' | 'textarea';
  maxLength: number;
  required: true;
}

/**
 * Ordem exata e imutável dos 6 campos obrigatórios do formulário de candidatura da NXF eSports.
 */
export const RECRUITMENT_FORM_FIELDS: readonly RecruitmentFieldSpec[] = [
  {
    key: 'nick',
    answerLabel: 'Nick',
    placeholder: 'Seu nick no jogo ou na comunidade',
    inputType: 'text',
    maxLength: 60,
    required: true,
  },
  {
    key: 'email',
    answerLabel: 'E-mail',
    placeholder: 'voce@exemplo.com',
    inputType: 'email',
    maxLength: 120,
    required: true,
  },
  {
    key: 'brawlTag',
    answerLabel: 'ID do jogador (Tag do Brawl Stars)',
    placeholder: '#2PP99AA',
    inputType: 'text',
    maxLength: 20,
    required: true,
  },
  {
    key: 'competitiveExperience',
    answerLabel: 'Experiência competitiva',
    placeholder: 'Torneios, ligas, equipes anteriores, função principal e conquistas relevantes',
    inputType: 'textarea',
    maxLength: 500,
    required: true,
  },
  {
    key: 'trainingAvailability',
    answerLabel: 'Disponibilidade para treinos',
    placeholder: 'Dias da semana e horários disponíveis para treinos e scrims',
    inputType: 'textarea',
    maxLength: 400,
    required: true,
  },
  {
    key: 'motivation',
    answerLabel: 'Por que você quer entrar para a NXF?',
    placeholder: 'Conte seus objetivos na organização e como pretende contribuir com a equipe',
    inputType: 'textarea',
    maxLength: 500,
    required: true,
  },
] as const;

export const TAG_VERIFICATION_ANSWER_KEY = 'statusVerificacaoTag';

export type TagVerificationStatus = 'verified' | 'pending_verification';

export interface StructuredRecruitmentInput {
  nick: string;
  email: string;
  brawlTag: string;
  competitiveExperience: string;
  trainingAvailability: string;
  motivation: string;
}

export function validateStructuredRecruitmentInput(
  raw: Partial<StructuredRecruitmentInput>
):
  | { ok: true; data: StructuredRecruitmentInput }
  | { ok: false; error: string; field?: RecruitmentFieldSpec['key'] } {
  const nick = String(raw.nick || '').trim().slice(0, 60);
  if (nick.length < 2) {
    return { ok: false, field: 'nick', error: 'Informe seu Nick (mínimo 2 caracteres).' };
  }

  const email = String(raw.email || '').trim().toLowerCase().slice(0, 120);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) {
    return { ok: false, field: 'email', error: 'Informe um endereço de e-mail válido.' };
  }

  const tagCheck = validateBrawlTagFormat(raw.brawlTag);
  if (!tagCheck.valid) {
    return {
      ok: false,
      field: 'brawlTag',
      error: tagCheck.error || 'ID do jogador (Tag do Brawl Stars) inválido.',
    };
  }

  const competitiveExperience = String(raw.competitiveExperience || '').trim().slice(0, 500);
  if (competitiveExperience.length < 4) {
    return {
      ok: false,
      field: 'competitiveExperience',
      error: 'Descreva sua experiência competitiva (mínimo 4 caracteres).',
    };
  }

  const trainingAvailability = String(raw.trainingAvailability || '').trim().slice(0, 400);
  if (trainingAvailability.length < 4) {
    return {
      ok: false,
      field: 'trainingAvailability',
      error: 'Informe sua disponibilidade para treinos (mínimo 4 caracteres).',
    };
  }

  const motivation = String(raw.motivation || '').trim().slice(0, 500);
  if (motivation.length < 4) {
    return {
      ok: false,
      field: 'motivation',
      error: 'Explique por que você quer entrar para a NXF (mínimo 4 caracteres).',
    };
  }

  return {
    ok: true,
    data: {
      nick,
      email,
      brawlTag: tagCheck.normalized,
      competitiveExperience,
      trainingAvailability,
      motivation,
    },
  };
}

export function buildApplicationAnswersMap(
  data: StructuredRecruitmentInput,
  tagVerificationStatus: TagVerificationStatus
): Record<string, string> {
  return {
    Nick: data.nick,
    'E-mail': data.email,
    'ID do jogador (Tag do Brawl Stars)': data.brawlTag,
    'Experiência competitiva': data.competitiveExperience,
    'Disponibilidade para treinos': data.trainingAvailability,
    'Por que você quer entrar para a NXF?': data.motivation,
    [TAG_VERIFICATION_ANSWER_KEY]: tagVerificationStatus,
  };
}

export function readTagVerificationStatus(
  answers?: Record<string, string>
): TagVerificationStatus | 'legacy' {
  const val = answers?.[TAG_VERIFICATION_ANSWER_KEY];
  if (val === 'verified') return 'verified';
  if (val === 'pending_verification') return 'pending_verification';
  return 'legacy';
}
