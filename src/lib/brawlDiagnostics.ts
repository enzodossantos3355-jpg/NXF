export type BrawlDiagnosticCategory =
  | 'operational'
  | 'missing_config'
  | 'awaiting_verification'
  | 'auth_rejected'
  | 'tag_not_found'
  | 'temporary_unavailable';

export type BrawlAuthFailureKind = 'invalid_ip' | 'invalid_authorization' | 'unknown' | null;

export interface BrawlStatusSnapshot {
  ok?: boolean;
  brawlTokenConfigured: boolean;
  brawlApiConfigured: boolean;
  isOperational?: boolean;
  diagnosticCategory?: BrawlDiagnosticCategory;
  authFailureKind?: BrawlAuthFailureKind;
  nextAction?: string;
  egressProxyConfigured: boolean;
  apiBaseUrl: string;
  intervalHours: number;
  running: boolean;
  lastRunAt: string | null;
  lastSuccessAt: string | null;
  lastStatus: string;
  lastHttpStatus: number | null;
  lastError: string | null;
  lastSuccessCount: number;
  lastErrorCount: number;
  lastNewBattlesCount?: number;
}

export interface BrawlDiagnosticView {
  category: BrawlDiagnosticCategory;
  isOperational: boolean;
  tone: 'success' | 'warning' | 'danger' | 'neutral';
  statusLabel: string;
  summary: string;
  lastAttemptLabel: string;
  lastSuccessLabel: string;
  nextAction: string;
  httpBadge: string | null;
}

export function formatDiagnosticDateTime(iso: string | null | undefined): string {
  if (!iso) return 'Nenhum registro';
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return 'Nenhum registro';
  return parsed.toLocaleString('pt-BR', {
    day: '2-digit',
    month: '2-digit',
    year: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function resolveBrawlDiagnosticCategory(status: BrawlStatusSnapshot): BrawlDiagnosticCategory {
  if (!status.brawlTokenConfigured) return 'missing_config';

  const isSuccessStatus = status.lastStatus === 'ok' || status.lastStatus === 'verified';
  const confirmedOperational = Boolean(
    (status.isOperational ?? status.brawlApiConfigured) && status.lastSuccessAt && isSuccessStatus
  );
  if (confirmedOperational) return 'operational';

  if (status.diagnosticCategory && status.diagnosticCategory !== 'operational') {
    return status.diagnosticCategory;
  }

  if (
    status.lastStatus === 'auth_or_ip_blocked' ||
    status.lastStatus === 'auth_rejected' ||
    status.lastHttpStatus === 401 ||
    status.lastHttpStatus === 403
  ) {
    return 'auth_rejected';
  }
  if (status.lastStatus === 'tag_not_found' || status.lastHttpStatus === 404) {
    return 'tag_not_found';
  }
  if (
    status.lastStatus === 'temporary_unavailable' ||
    status.lastStatus === 'error' ||
    status.lastHttpStatus === 429 ||
    (typeof status.lastHttpStatus === 'number' && status.lastHttpStatus >= 500)
  ) {
    return 'temporary_unavailable';
  }
  return 'awaiting_verification';
}

export function describeBrawlDiagnostic(status: BrawlStatusSnapshot): BrawlDiagnosticView {
  const category = resolveBrawlDiagnosticCategory(status);
  const lastAttemptLabel = formatDiagnosticDateTime(status.lastRunAt);
  const lastSuccessLabel = status.lastSuccessAt
    ? formatDiagnosticDateTime(status.lastSuccessAt)
    : 'Nenhuma consulta HTTP 200 confirmada';
  const httpBadge = status.lastHttpStatus ? `HTTP ${status.lastHttpStatus}` : null;

  switch (category) {
    case 'operational':
      return {
        category,
        isOperational: true,
        tone: 'success',
        statusLabel: 'Operacional',
        summary: 'Consulta real HTTP 200 confirmada na API oficial do Brawl Stars.',
        lastAttemptLabel,
        lastSuccessLabel,
        nextAction:
          status.nextAction ||
          'Integração validada. Você pode executar sincronizações manuais ou acompanhar o ciclo automático.',
        httpBadge,
      };
    case 'missing_config':
      return {
        category,
        isOperational: false,
        tone: 'warning',
        statusLabel: 'Configuração ausente',
        summary: 'A variável BRAWL_STARS_API_TOKEN não está configurada no backend Render.',
        lastAttemptLabel,
        lastSuccessLabel,
        nextAction:
          status.nextAction ||
          'Configure BRAWL_STARS_API_TOKEN (e, se aplicável, BRAWL_STARS_API_BASE_URL) no Render e teste uma tag válida.',
        httpBadge,
      };
    case 'auth_rejected': {
      const isInvalidIp =
        status.authFailureKind === 'invalid_ip' ||
        (status.lastError || '').toLowerCase().includes('invalidip');
      return {
        category,
        isOperational: false,
        tone: 'danger',
        statusLabel: isInvalidIp ? 'IP rejeitado pela Supercell' : 'Autorização rejeitada',
        summary:
          status.lastError ||
          'A Supercell rejeitou a autorização (HTTP 401/403). Token presente ou proxy configurado não garantem operação.',
        lastAttemptLabel,
        lastSuccessLabel,
        nextAction:
          status.nextAction ||
          (status.egressProxyConfigured
            ? 'Revise BRAWL_STARS_API_TOKEN no Render e confirme se o proxy em BRAWL_STARS_API_BASE_URL encaminha o header Authorization e tem IP autorizado no Supercell Developer Portal.'
            : 'Revise BRAWL_STARS_API_TOKEN no Render e confirme os IPs permitidos na chave no Supercell Developer Portal.'),
        httpBadge,
      };
    }
    case 'tag_not_found':
      return {
        category,
        isOperational: false,
        tone: 'warning',
        statusLabel: 'Tag de teste não encontrada',
        summary:
          status.lastError ||
          'HTTP 404 na última consulta. A integração só fica operacional após uma resposta HTTP 200 com tag válida.',
        lastAttemptLabel,
        lastSuccessLabel,
        nextAction:
          status.nextAction ||
          'Execute "Testar Tag na API" usando uma Brawl Tag existente para confirmar uma resposta HTTP 200.',
        httpBadge,
      };
    case 'temporary_unavailable':
      return {
        category,
        isOperational: false,
        tone: 'warning',
        statusLabel: 'Indisponibilidade temporária',
        summary:
          status.lastError ||
          'Falha temporária (HTTP 429/5xx ou erro de rede) na comunicação com a Supercell ou proxy.',
        lastAttemptLabel,
        lastSuccessLabel,
        nextAction:
          status.nextAction ||
          'Aguarde alguns minutos, verifique a saúde do proxy/API e repita o teste com uma tag válida.',
        httpBadge,
      };
    case 'awaiting_verification':
    default:
      return {
        category: 'awaiting_verification',
        isOperational: false,
        tone: 'warning',
        statusLabel: 'Aguardando validação real',
        summary:
          'Token detectado no backend, mas ainda não existe consulta HTTP 200 confirmada com uma tag válida.',
        lastAttemptLabel,
        lastSuccessLabel,
        nextAction:
          status.nextAction ||
          'Use "Testar Tag na API" no módulo NXF System com uma Brawl Tag real para confirmar operação.',
        httpBadge,
      };
  }
}
