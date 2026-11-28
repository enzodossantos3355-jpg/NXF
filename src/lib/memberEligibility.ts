import type { TeamMembership, UserPrivate, UserRole } from '../types/nxf';

const ADMIN_ROLES = new Set<UserRole>(['primary_admin', 'delegated_admin']);
const SPORTING_ROLES = new Set<UserRole>(['player', 'coach', 'manager']);
const COMPETITIVE_TEAM_ROLES = new Set(['starter', 'reserve', 'coach', 'manager', 'analyst']);

/**
 * Normaliza uma Tag do Brawl Stars para o formato canônico `#XXXXXXXX`.
 */
export function normalizeBrawlTagInput(raw: unknown): string {
  const clean = String(raw || '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, '');
  if (!clean) return '';
  return clean.startsWith('#') ? clean : `#${clean}`;
}

/**
 * Valida o formato da Brawl Tag independentemente da disponibilidade da API da Supercell.
 * Aceita `#` + 3 a 14 caracteres alfanuméricos válidos (letras maiúsculas e dígitos).
 */
export function validateBrawlTagFormat(raw: unknown): {
  valid: boolean;
  normalized: string;
  error?: string;
} {
  const normalized = normalizeBrawlTagInput(raw);
  if (!normalized || normalized === '#') {
    return {
      valid: false,
      normalized: '',
      error: 'Informe o ID do jogador (Tag do Brawl Stars), por exemplo #2PP99AA.',
    };
  }
  if (!/^#[A-Z0-9]{3,14}$/.test(normalized)) {
    return {
      valid: false,
      normalized,
      error:
        'Tag do Brawl Stars inválida. Use apenas letras e números após "#" (entre 3 e 14 caracteres, ex.: #2PP99AA).',
    };
  }
  return { valid: true, normalized };
}

/**
 * Identifica contas exclusivamente administrativas:
 * - Possuem apenas cargos administrativos (`primary_admin` e/ou `delegated_admin`);
 * - Não possuem cargo esportivo (`player`, `coach`, `manager`);
 * - Não possuem vínculo ativo em nenhuma equipe (starter/reserve/coach/manager/analyst).
 *
 * Contas administrativas que também atuam como jogador/técnico/gestor ou possuem
 * vínculo ativo em elenco retornam `false`, preservando sua participação esportiva.
 */
export function isAdminOnlyProfile(
  user: {
    uid?: string;
    roles?: UserRole[] | string[];
    teamIds?: string[];
  },
  activeMemberships?: Array<Pick<TeamMembership, 'uid' | 'status' | 'roleInTeam'>>
): boolean {
  const roles = Array.isArray(user.roles) ? (user.roles as UserRole[]) : [];
  if (roles.length === 0) return false;

  const hasAdminRole = roles.some((r) => ADMIN_ROLES.has(r));
  if (!hasAdminRole) return false;

  const hasSportingRole = roles.some((r) => SPORTING_ROLES.has(r));
  if (hasSportingRole) return false;

  if (Array.isArray(user.teamIds) && user.teamIds.length > 0) {
    return false;
  }

  if (activeMemberships && user.uid) {
    const hasActiveRoster = activeMemberships.some(
      (m) =>
        m.uid === user.uid &&
        m.status === 'active' &&
        (!m.roleInTeam || COMPETITIVE_TEAM_ROLES.has(m.roleInTeam))
    );
    if (hasActiveRoster) return false;
  }

  return true;
}

/**
 * Determina se uma conta ativa entra na contagem de integrantes esportivos/operacionais
 * e nas rotinas de sincronização de jogadores do Brawl Stars.
 */
export function isEligibleSportingMember(
  user: Pick<UserPrivate, 'uid' | 'roles' | 'status' | 'teamIds'>,
  activeMemberships?: Array<Pick<TeamMembership, 'uid' | 'status' | 'roleInTeam'>>
): boolean {
  if (user.status !== 'active') return false;
  const roles = Array.isArray(user.roles) ? user.roles : [];
  const isCandidateOnly = roles.length === 0 || roles.every((r) => r === 'candidate');
  if (isCandidateOnly) return false;
  return !isAdminOnlyProfile(user, activeMemberships);
}
