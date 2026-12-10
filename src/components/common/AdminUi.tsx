import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  AlertCircle,
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Clock,
  RefreshCw,
  X,
} from 'lucide-react';
import { apiFetch } from '../../lib/apiClient';

type BrawlPipelineStageState = 'ok' | 'warning' | 'error' | 'idle';

interface BrawlPipelineStage {
  id: 'approved_tags' | 'player_sync' | 'battlelog_collection' | 'match_tracker' | 'manual_review';
  label: string;
  state: BrawlPipelineStageState;
  summary: string;
  metricLabel: string;
  lastTimestamp: string | null;
}

interface BrawlPipelineResponse {
  ok?: boolean;
  approvedPlayersCount: number;
  excludedAdminOnlyCount: number;
  pendingTagApprovalsCount: number;
  storedBattlesCount: number;
  pendingReviewCount: number;
  lastSuccessAt: string | null;
  failedStage: BrawlPipelineStage['id'] | null;
  failedStageLabel: string | null;
  nextAction: string;
  stages: BrawlPipelineStage[];
}

/**
 * Cabeçalho consistente das páginas administrativas e da área do integrante.
 */
export function AdminPageHeader({
  groupLabel,
  title,
  description,
  actions,
}: {
  groupLabel?: string;
  title: string;
  description?: string;
  actions?: React.ReactNode;
}) {
  return (
    <header className="border-b border-white/10 pb-5 flex flex-col sm:flex-row sm:items-end justify-between gap-4">
      <div className="space-y-1.5 min-w-0">
        {groupLabel && (
          <p className="text-xs font-semibold text-[#EF3340] tracking-wide">
            {groupLabel}
          </p>
        )}
        <h1 className="font-display text-3xl sm:text-4xl font-bold text-white leading-[1.08] tracking-tight">
          {title}
        </h1>
        {description && (
          <p className="text-sm text-[#B4B4C0] max-w-3xl leading-relaxed">{description}</p>
        )}
      </div>
      {actions && (
        <div className="flex flex-wrap items-center gap-2.5 shrink-0">{actions}</div>
      )}
    </header>
  );
}

/**
 * Barra de abas responsiva com contagem opcional.
 */
export function AdminTabs<T extends string>({
  ariaLabel,
  tabs,
  activeTab,
  onChange,
}: {
  ariaLabel: string;
  tabs: Array<{ id: T; label: string; count?: number | null }>;
  activeTab: T;
  onChange: (id: T) => void;
}) {
  return (
    <div
      role="tablist"
      aria-label={ariaLabel}
      className="flex flex-wrap gap-2 border-b border-white/10 pb-3.5"
    >
      {tabs.map((tab) => {
        const active = tab.id === activeTab;
        return (
          <button
            key={tab.id}
            type="button"
            role="tab"
            aria-selected={active}
            onClick={() => onChange(tab.id)}
            className={`inline-flex items-center gap-2 px-4 min-h-[42px] rounded-md border text-xs font-semibold transition-colors whitespace-nowrap ${
              active
                ? 'bg-[#DC172B] border-[#DC172B] text-white shadow-sm'
                : 'bg-[#15151A] border-white/10 text-[#B4B4C0] hover:text-white hover:bg-[#1D1D24] hover:border-white/20'
            }`}
          >
            <span>{tab.label}</span>
            {typeof tab.count === 'number' && (
              <span
                className={`font-mono-tabular text-[11px] px-1.5 py-0.5 rounded ${
                  active ? 'bg-black/25 text-white' : 'bg-[#0D0D10] text-[#D4D4D8]'
                }`}
              >
                {tab.count}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}

/**
 * Banner de feedback claro (sucesso, erro ou aviso) com opção de dispensar.
 */
export function AdminFeedbackBanner({
  tone,
  message,
  onDismiss,
}: {
  tone: 'success' | 'error' | 'warning';
  message: string;
  onDismiss?: () => void;
}) {
  if (!message) return null;
  const styles =
    tone === 'success'
      ? 'bg-[#15151A] border-emerald-500/45 text-white'
      : tone === 'warning'
        ? 'bg-[#15151A] border-amber-500/45 text-white'
        : 'bg-[#DC172B]/14 border-[#DC172B]/60 text-white';

  const Icon =
    tone === 'success'
      ? CheckCircle2
      : tone === 'warning'
        ? AlertTriangle
        : AlertCircle;

  const iconColor =
    tone === 'success'
      ? 'text-emerald-400'
      : tone === 'warning'
        ? 'text-amber-400'
        : 'text-[#EF3340]';

  return (
    <div
      role={tone === 'error' ? 'alert' : 'status'}
      className={`p-4 rounded-lg border flex items-start justify-between gap-3 text-sm ${styles}`}
    >
      <div className="flex items-start gap-2.5 min-w-0">
        <Icon className={`w-4 h-4 shrink-0 mt-0.5 ${iconColor}`} />
        <p className="leading-relaxed break-words text-[#F8F8FA]">{message}</p>
      </div>
      {onDismiss && (
        <button
          type="button"
          onClick={onDismiss}
          aria-label="Fechar aviso"
          className="p-1.5 text-[#B4B4C0] hover:text-white rounded shrink-0 transition-colors"
        >
          <X className="w-4 h-4" />
        </button>
      )}
    </div>
  );
}

/**
 * Confirmação inline para ações destrutivas (sem window.confirm / window.alert).
 */
export function AdminInlineConfirm({
  title,
  targetLabel,
  description,
  confirmLabel,
  busy = false,
  tone,
  confirmTone,
  onConfirm,
  onCancel,
}: {
  title: string;
  targetLabel?: string;
  description: string;
  confirmLabel: string;
  busy?: boolean;
  tone?: 'danger' | 'warning' | 'primary';
  confirmTone?: 'danger' | 'warning' | 'primary';
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const effectiveTone = confirmTone || tone || 'danger';
  return (
    <div
      role="alertdialog"
      aria-label={title}
      className={`rounded-lg border p-4 space-y-3 text-xs ${
        effectiveTone === 'danger'
          ? 'bg-[#DC172B]/10 border-[#DC172B]/55'
          : effectiveTone === 'primary'
            ? 'bg-[#15151A] border-white/15'
            : 'bg-[#15151A] border-amber-500/45'
      }`}
    >
      <div className="space-y-1">
        <p className="text-sm font-bold text-white">
          {title}
          {targetLabel ? ` — ${targetLabel}` : ''}
        </p>
        <p className="text-[#D4D4D8] leading-relaxed">{description}</p>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          disabled={busy}
          onClick={onConfirm}
          className={`px-3.5 min-h-[40px] rounded-md text-xs font-semibold text-white disabled:opacity-50 transition-colors ${
            effectiveTone === 'danger' || effectiveTone === 'primary'
              ? 'bg-[#DC172B] hover:bg-[#EF3340]'
              : 'bg-amber-600 hover:bg-amber-500'
          }`}
        >
          {busy ? 'Processando...' : confirmLabel}
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={onCancel}
          className="px-3.5 min-h-[40px] rounded-md bg-[#202027] hover:bg-[#2B2B35] border border-white/10 text-xs font-medium text-[#E4E4E7] transition-colors"
        >
          Cancelar
        </button>
      </div>
    </div>
  );
}

function stepToneClasses(state: BrawlPipelineStageState): {
  icon: React.ReactNode;
  border: string;
  labelColor: string;
  label: string;
} {
  switch (state) {
    case 'ok':
      return {
        icon: <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />,
        border: 'border-emerald-500/35',
        labelColor: 'text-emerald-400',
        label: 'Concluído',
      };
    case 'warning':
      return {
        icon: <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0" />,
        border: 'border-amber-500/40',
        labelColor: 'text-amber-300',
        label: 'Atenção',
      };
    case 'error':
      return {
        icon: <AlertCircle className="w-4 h-4 text-[#EF3340] shrink-0" />,
        border: 'border-[#DC172B]/50',
        labelColor: 'text-[#EF3340]',
        label: 'Falha',
      };
    default:
      return {
        icon: <Clock className="w-4 h-4 text-[#9292A0] shrink-0" />,
        border: 'border-white/10',
        labelColor: 'text-[#B4B4C0]',
        label: 'Aguardando',
      };
  }
}

const STAGE_ACTION_ROUTES: Record<
  BrawlPipelineStage['id'],
  { to: string; label: string }
> = {
  approved_tags: { to: '/painel/system?tab=users', label: 'Gerenciar tags' },
  player_sync: { to: '/painel/system?tab=integrations', label: 'Ver diagnóstico' },
  battlelog_collection: { to: '/painel/competitivo?tab=intelligence', label: 'Ver métricas' },
  match_tracker: { to: '/painel/competitivo?tab=matches', label: 'Ver partidas' },
  manual_review: { to: '/painel/competitivo?tab=validation', label: 'Abrir fila' },
};

/**
 * Painel ponta a ponta das automações Brawl Stars:
 * Tag aprovada -> Consulta Supercell -> Stats / Battlelog -> Match Tracker -> Resultados / Analytics.
 */
export function BrawlPipelinePanel({
  refreshSignal = 0,
  onTriggerSync,
  syncBusy = false,
  compact = false,
}: {
  refreshSignal?: number;
  onTriggerSync?: () => void;
  syncBusy?: boolean;
  compact?: boolean;
}) {
  const [state, setState] = useState<
    | { status: 'loading' }
    | { status: 'ready'; data: BrawlPipelineResponse }
    | { status: 'error'; message: string }
  >({ status: 'loading' });

  const load = async () => {
    setState({ status: 'loading' });
    try {
      const data = await apiFetch<BrawlPipelineResponse>('/api/brawl/pipeline');
      setState({ status: 'ready', data });
    } catch (err) {
      setState({
        status: 'error',
        message:
          err instanceof Error
            ? err.message
            : 'Não foi possível consultar o status das automações Brawl Stars.',
      });
    }
  };

  useEffect(() => {
    void load();
  }, [refreshSignal]);

  return (
    <section className="bg-[#15151A] border border-white/10 rounded-lg p-5 space-y-4">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-white/10 pb-3.5">
        <div className="space-y-1">
          <h2 className="font-display text-xl font-bold text-white">
            Fluxo das Automações Brawl Stars
          </h2>
          <p className="text-xs text-[#B4B4C0]">
            Acompanhamento ponta a ponta desde a Tag aprovada até a sincronização de estatísticas, fila de validação e resultados.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => void load()}
            className="inline-flex items-center gap-1.5 px-3 min-h-[38px] rounded-md bg-[#202027] hover:bg-[#2B2B35] border border-white/10 text-xs font-semibold text-white transition-colors"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            Atualizar
          </button>
          {onTriggerSync && (
            <button
              type="button"
              disabled={syncBusy}
              onClick={onTriggerSync}
              className="inline-flex items-center gap-1.5 px-3.5 min-h-[38px] rounded-md bg-[#DC172B] hover:bg-[#EF3340] disabled:opacity-50 text-xs font-semibold text-white transition-colors"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${syncBusy ? 'animate-spin' : ''}`} />
              Sincronizar agora
            </button>
          )}
        </div>
      </div>

      {state.status === 'loading' ? (
        <div className="grid grid-cols-1 md:grid-cols-5 gap-3">
          {Array.from({ length: 5 }).map((_, i) => (
            <div key={i} className="h-24 rounded-md bg-[#0D0D10] animate-pulse border border-white/8" />
          ))}
        </div>
      ) : state.status === 'error' ? (
        <div className="bg-[#0D0D10] border border-[#DC172B]/40 rounded-md p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs">
          <p className="text-[#E4E4E7]">{state.message}</p>
          <button
            type="button"
            onClick={() => void load()}
            className="px-3 min-h-[36px] rounded bg-[#202027] hover:bg-[#2B2B35] text-white font-semibold shrink-0"
          >
            Tentar novamente
          </button>
        </div>
      ) : (
        <div className="space-y-4">
          <div className={`grid grid-cols-1 ${compact ? 'md:grid-cols-3 lg:grid-cols-5' : 'md:grid-cols-5'} gap-3`}>
            {state.data.stages.map((stage, index) => {
              const meta = stepToneClasses(stage.state);
              const action = STAGE_ACTION_ROUTES[stage.id];
              return (
                <div
                  key={stage.id}
                  className={`bg-[#0D0D10] border ${meta.border} rounded-md p-3.5 flex flex-col justify-between gap-2.5`}
                >
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono-tabular text-[11px] text-[#9292A0]">
                        Etapa {index + 1}
                      </span>
                      <span className={`inline-flex items-center gap-1 text-[11px] font-semibold ${meta.labelColor}`}>
                        {meta.icon}
                        {meta.label}
                      </span>
                    </div>
                    <p className="text-xs font-bold text-white leading-snug">{stage.label}</p>
                    <p className="text-xs text-[#B4B4C0] leading-relaxed">{stage.summary}</p>
                    {stage.metricLabel && (
                      <p className="text-[11px] font-mono-tabular text-[#D4D4D8]">
                        {stage.metricLabel}
                      </p>
                    )}
                  </div>
                  {action && (
                    <Link
                      to={action.to}
                      className="inline-flex items-center gap-1 text-xs font-semibold text-[#EF3340] hover:underline pt-1"
                    >
                      <span>{action.label}</span>
                      <ArrowRight className="w-3 h-3" />
                    </Link>
                  )}
                </div>
              );
            })}
          </div>

          {state.data.failedStageLabel && (
            <div className="bg-[#0D0D10] border border-amber-500/35 rounded-md px-3.5 py-2.5 text-xs text-[#E4E4E7]">
              <strong className="text-amber-300">Etapa com atenção ({state.data.failedStageLabel}):</strong>{' '}
              {state.data.nextAction}
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-3 text-xs text-[#B4B4C0] pt-1">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 font-mono-tabular">
              <span>
                Tags aprovadas: <strong className="text-white">{state.data.approvedPlayersCount}</strong>
              </span>
              <span>
                Tags pendentes: <strong className="text-white">{state.data.pendingTagApprovalsCount}</strong>
              </span>
              <span>
                Batalhas: <strong className="text-white">{state.data.storedBattlesCount}</strong>
              </span>
              <span>
                Fila validação: <strong className="text-white">{state.data.pendingReviewCount}</strong>
              </span>
            </div>
            <span className="text-xs text-[#9292A0]">
              Perfis somente admin fora da contagem esportiva:{' '}
              <strong className="font-mono-tabular text-[#D4D4D8]">
                {state.data.excludedAdminOnlyCount}
              </strong>
            </span>
          </div>
        </div>
      )}
    </section>
  );
}
