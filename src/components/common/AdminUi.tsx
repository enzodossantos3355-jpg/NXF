import React, { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  AlertCircle,
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Clock,
  RefreshCw,
  ShieldAlert,
  Wrench,
  X,
} from 'lucide-react';
import { apiFetch } from '../../lib/apiClient';
import { describeBrawlDiagnostic, type BrawlStatusSnapshot } from '../../lib/brawlDiagnostics';
import { ErrorState, LoadingSkeleton } from './StateViews';

export interface AdminPageHeaderProps {
  groupLabel?: string;
  title: string;
  description?: string;
  actions?: React.ReactNode;
}

export function AdminPageHeader({
  groupLabel,
  title,
  description,
  actions,
}: AdminPageHeaderProps) {
  return (
    <header className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-4 border-b border-white/8 pb-5">
      <div className="space-y-1 min-w-0">
        {groupLabel && (
          <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-[#71717A]">
            {groupLabel}
          </p>
        )}
        <h1 className="font-display text-2xl sm:text-3xl font-bold text-white tracking-tight leading-tight">
          {title}
        </h1>
        {description && (
          <p className="text-sm text-[#A1A1AA] max-w-2xl leading-relaxed">{description}</p>
        )}
      </div>
      {actions && (
        <div className="flex flex-wrap items-center gap-2.5 shrink-0">{actions}</div>
      )}
    </header>
  );
}

export interface AdminFeedbackBannerProps {
  tone: 'success' | 'error' | 'warning';
  message: string;
  onDismiss?: () => void;
}

export function AdminFeedbackBanner({
  tone,
  message,
  onDismiss,
}: AdminFeedbackBannerProps) {
  if (!message) return null;

  const styles =
    tone === 'success'
      ? 'bg-[#15151A] border-emerald-500/40 text-white'
      : tone === 'warning'
        ? 'bg-[#15151A] border-amber-500/45 text-white'
        : 'bg-[#DC172B]/12 border-[#DC172B]/55 text-white';

  const icon =
    tone === 'success' ? (
      <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
    ) : tone === 'warning' ? (
      <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
    ) : (
      <AlertCircle className="w-4 h-4 text-[#EF3340] shrink-0 mt-0.5" />
    );

  return (
    <div
      role={tone === 'error' ? 'alert' : 'status'}
      className={`flex items-start justify-between gap-3 p-3.5 border rounded-lg text-sm ${styles}`}
    >
      <div className="flex items-start gap-2.5 min-w-0">
        {icon}
        <span className="leading-snug">{message}</span>
      </div>
      {onDismiss && (
        <button
          type="button"
          onClick={onDismiss}
          aria-label="Fechar aviso"
          className="text-[#A1A1AA] hover:text-white p-1 shrink-0"
        >
          <X className="w-4 h-4" />
        </button>
      )}
    </div>
  );
}

export interface AdminTabItem<T extends string> {
  id: T;
  label: string;
  count?: number | null;
}

export function AdminTabs<T extends string>({
  tabs,
  activeTab,
  onChange,
  ariaLabel = 'Navegação da seção',
}: {
  tabs: Array<AdminTabItem<T>>;
  activeTab: T;
  onChange: (tab: T) => void;
  ariaLabel?: string;
}) {
  return (
    <nav
      aria-label={ariaLabel}
      className="flex items-center gap-1 border-b border-white/8 overflow-x-auto pb-px"
    >
      {tabs.map((tab) => {
        const active = tab.id === activeTab;
        return (
          <button
            key={tab.id}
            type="button"
            onClick={() => onChange(tab.id)}
            className={`relative inline-flex items-center gap-2 px-3.5 min-h-[44px] sm:min-h-[40px] text-xs font-semibold whitespace-nowrap shrink-0 transition-colors border-b-2 -mb-px ${
              active
                ? 'border-[#DC172B] text-white'
                : 'border-transparent text-[#A1A1AA] hover:text-white hover:border-white/20'
            }`}
          >
            <span>{tab.label}</span>
            {typeof tab.count === 'number' && (
              <span
                className={`font-mono-tabular text-[11px] ${
                  active ? 'text-[#EF3340]' : 'text-[#71717A]'
                }`}
              >
                {tab.count}
              </span>
            )}
          </button>
        );
      })}
    </nav>
  );
}

export interface AdminInlineConfirmProps {
  title: string;
  targetLabel: string;
  description: string;
  confirmLabel: string;
  confirmTone?: 'danger' | 'primary';
  busy?: boolean;
  disabled?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
  extraAction?: React.ReactNode;
}

export function AdminInlineConfirm({
  title,
  targetLabel,
  description,
  confirmLabel,
  confirmTone = 'danger',
  busy = false,
  disabled = false,
  onConfirm,
  onCancel,
  extraAction,
}: AdminInlineConfirmProps) {
  return (
    <div
      role="region"
      aria-label={title}
      className="bg-[#0D0D10] border border-[#DC172B]/55 rounded-lg p-4 space-y-3"
    >
      <div className="flex items-start gap-2.5">
        <ShieldAlert className="w-4 h-4 text-[#EF3340] shrink-0 mt-0.5" />
        <div className="space-y-1 min-w-0">
          <p className="text-sm font-semibold text-white">{title}</p>
          <p className="text-xs text-[#E4E4E7] font-mono-tabular break-all">{targetLabel}</p>
          <p className="text-xs text-[#A1A1AA] leading-relaxed">{description}</p>
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
        <button
          type="button"
          onClick={onCancel}
          disabled={busy}
          className="px-3.5 min-h-[44px] sm:min-h-[38px] rounded-md bg-[#202027] hover:bg-[#2B2B35] text-xs font-medium text-[#E4E4E7]"
        >
          Cancelar
        </button>
        {extraAction}
        <button
          type="button"
          onClick={onConfirm}
          disabled={busy || disabled}
          className={`px-4 min-h-[44px] sm:min-h-[38px] rounded-md text-xs font-semibold text-white disabled:opacity-45 disabled:cursor-not-allowed transition-colors ${
            confirmTone === 'danger'
              ? 'bg-[#DC172B] hover:bg-[#EF3340]'
              : 'bg-[#2B2B35] hover:bg-[#DC172B]'
          }`}
        >
          {busy ? 'Executando...' : confirmLabel}
        </button>
      </div>
    </div>
  );
}

export interface BrawlPipelineStage {
  id: 'approved_tags' | 'player_sync' | 'battlelog_collection' | 'match_tracker' | 'manual_review';
  label: string;
  state: 'ok' | 'warning' | 'error' | 'idle';
  summary: string;
  metricLabel: string;
  lastTimestamp: string | null;
}

export interface BrawlAutomationPipelineSnapshot {
  status: BrawlStatusSnapshot;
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

function formatPipelineTimestamp(iso: string | null | undefined): string {
  if (!iso) return 'Sem registro';
  const parsed = Date.parse(iso);
  if (!Number.isFinite(parsed)) return iso;
  return new Date(parsed).toLocaleString('pt-BR', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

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
    | { status: 'ready'; data: BrawlAutomationPipelineSnapshot }
    | { status: 'error'; message: string }
  >({ status: 'loading' });

  const loadPipeline = useCallback(async () => {
    setState({ status: 'loading' });
    try {
      const data = await apiFetch<BrawlAutomationPipelineSnapshot>('/api/brawl/pipeline');
      setState({ status: 'ready', data });
    } catch (err) {
      setState({
        status: 'error',
        message:
          err instanceof Error
            ? err.message
            : 'Não foi possível carregar o fluxo de automações Brawl Stars.',
      });
    }
  }, []);

  useEffect(() => {
    void loadPipeline();
  }, [loadPipeline, refreshSignal]);

  if (state.status === 'loading') {
    return <LoadingSkeleton rows={2} />;
  }

  if (state.status === 'error') {
    return (
      <ErrorState
        title="Fluxo de automações Brawl Stars indisponível"
        description={state.message}
        onRetry={() => void loadPipeline()}
      />
    );
  }

  const pipeline = state.data;
  const diag = describeBrawlDiagnostic(pipeline.status);
  const is403 =
    pipeline.status.lastHttpStatus === 403 || pipeline.status.lastHttpStatus === 401;

  return (
    <section className="bg-[#15151A] border border-white/8 rounded-lg p-5 space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3 border-b border-white/8 pb-4">
        <div className="space-y-1 min-w-0">
          <p className="text-[11px] font-semibold uppercase tracking-[0.12em] text-[#71717A]">
            Sequência ponta a ponta · Brawl Stars
          </p>
          <h2 className="font-display text-xl font-bold text-white">
            Fluxo de Automações Competitivas
          </h2>
          <p className="text-xs text-[#A1A1AA] leading-relaxed">
            Tag aprovada → Sincronização de jogadores → Coleta de Battlelog → Match Tracker → Revisão manual.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => void loadPipeline()}
            disabled={syncBusy}
            className="inline-flex items-center gap-1.5 px-3 min-h-[40px] rounded-md bg-[#202027] hover:bg-[#2B2B35] border border-white/10 text-xs font-semibold text-white"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            Atualizar
          </button>
          {onTriggerSync && (
            <button
              type="button"
              onClick={onTriggerSync}
              disabled={syncBusy}
              className="inline-flex items-center gap-1.5 px-3.5 min-h-[40px] rounded-md bg-[#DC172B] hover:bg-[#EF3340] disabled:opacity-50 text-xs font-semibold text-white"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${syncBusy ? 'animate-spin' : ''}`} />
              Executar ciclo agora
            </button>
          )}
        </div>
      </div>

      {/* Resumo objetivo de saúde, último sucesso e etapa com falha */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
        <div className="bg-[#0D0D10] border border-white/8 rounded-md p-3.5 space-y-1">
          <p className="text-[11px] text-[#71717A]">Estado operacional confirmado</p>
          <div className="flex items-center gap-1.5 font-semibold text-white">
            {pipeline.status.isOperational ? (
              <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
            ) : diag.tone === 'danger' ? (
              <AlertCircle className="w-4 h-4 text-[#EF3340] shrink-0" />
            ) : (
              <Wrench className="w-4 h-4 text-amber-400 shrink-0" />
            )}
            <span>{diag.statusLabel}</span>
          </div>
          <p className="text-[11px] text-[#A1A1AA]">
            Último sucesso: <span className="font-mono-tabular text-[#E4E4E7]">{formatPipelineTimestamp(pipeline.lastSuccessAt)}</span>
          </p>
        </div>

        <div className="bg-[#0D0D10] border border-white/8 rounded-md p-3.5 space-y-1">
          <p className="text-[11px] text-[#71717A]">Etapa com falha / bloqueio</p>
          <p className="font-semibold text-white">
            {pipeline.failedStageLabel || 'Nenhuma etapa em falha'}
          </p>
          <p className="text-[11px] text-[#A1A1AA] font-mono-tabular">
            {pipeline.approvedPlayersCount} elegível(is)
            {pipeline.excludedAdminOnlyCount > 0
              ? ` · ${pipeline.excludedAdminOnlyCount} admin-only excluído(s)`
              : ''}
          </p>
        </div>

        <div className="bg-[#0D0D10] border border-white/8 rounded-md p-3.5 space-y-1">
          <p className="text-[11px] text-[#71717A]">Ação recomendada</p>
          <p className="text-[#E4E4E7] leading-snug">{pipeline.nextAction}</p>
        </div>
      </div>

      {/* Diagnóstico específico HTTP 403/401 quando bloqueado */}
      {is403 && (
        <div className="bg-[#DC172B]/10 border border-[#DC172B]/45 rounded-md p-4 space-y-2 text-xs">
          <div className="flex items-center gap-2 font-semibold text-white">
            <AlertCircle className="w-4 h-4 text-[#EF3340] shrink-0" />
            <span>
              HTTP {pipeline.status.lastHttpStatus} retornado pela API Supercell — integração não operacional
            </span>
          </div>
          <p className="text-[#E4E4E7] leading-relaxed">
            {pipeline.status.lastError || diag.summary}
          </p>
          <p className="text-[#A1A1AA] leading-relaxed">
            Configuração necessária no Render:{' '}
            <span className="font-mono-tabular text-white">BRAWL_STARS_API_TOKEN</span> vinculado ao IP
            fixo de saída e, ao usar proxy,{' '}
            <span className="font-mono-tabular text-white">BRAWL_STARS_API_BASE_URL</span> apontando para
            o endpoint autorizado. A integração só volta ao estado operacional após resposta real HTTP 200.
          </p>
        </div>
      )}

      {/* 5 etapas sequenciais */}
      <ol className={`grid grid-cols-1 ${compact ? 'md:grid-cols-2 lg:grid-cols-5' : 'md:grid-cols-5'} gap-3`}>
        {pipeline.stages.map((stage) => {
          const borderClass =
            stage.state === 'error'
              ? 'border-[#DC172B]/60 bg-[#0D0D10]'
              : stage.state === 'warning'
                ? 'border-amber-500/40 bg-[#0D0D10]'
                : stage.state === 'ok'
                  ? 'border-emerald-500/35 bg-[#0D0D10]'
                  : 'border-white/8 bg-[#0D0D10]';

          const stateIcon =
            stage.state === 'ok' ? (
              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
            ) : stage.state === 'error' ? (
              <AlertCircle className="w-3.5 h-3.5 text-[#EF3340] shrink-0" />
            ) : stage.state === 'warning' ? (
              <AlertTriangle className="w-3.5 h-3.5 text-amber-400 shrink-0" />
            ) : (
              <Clock className="w-3.5 h-3.5 text-[#71717A] shrink-0" />
            );

          return (
            <li key={stage.id} className={`border rounded-md p-3.5 flex flex-col justify-between gap-2.5 ${borderClass}`}>
              <div className="space-y-1.5">
                <div className="flex items-center gap-1.5">
                  {stateIcon}
                  <h3 className="text-xs font-bold text-white leading-snug">{stage.label}</h3>
                </div>
                <p className="text-[11px] font-mono-tabular text-[#D4D4D8]">{stage.metricLabel}</p>
                <p className="text-[11px] text-[#A1A1AA] leading-relaxed">{stage.summary}</p>
              </div>
              {stage.lastTimestamp && (
                <p className="text-[10px] font-mono-tabular text-[#71717A] border-t border-white/6 pt-2">
                  {formatPipelineTimestamp(stage.lastTimestamp)}
                </p>
              )}
            </li>
          );
        })}
      </ol>

      {pipeline.pendingReviewCount > 0 && (
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-2 border-t border-white/8 text-xs">
          <p className="text-[#E4E4E7]">
            Há <strong className="font-mono-tabular text-white">{pipeline.pendingReviewCount}</strong>{' '}
            correspondência(s) encaminhada(s) para revisão manual antes de alterar placares oficiais.
          </p>
          <Link
            to="/painel/competitivo?tab=validation"
            className="inline-flex items-center gap-1.5 px-3.5 min-h-[38px] rounded-md bg-[#202027] hover:bg-[#DC172B] text-white font-semibold whitespace-nowrap shrink-0 transition-colors"
          >
            Abrir fila de revisão
            <ArrowRight className="w-3.5 h-3.5" />
          </Link>
        </div>
      )}
    </section>
  );
}
