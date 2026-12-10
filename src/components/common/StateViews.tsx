import React from 'react';
import { AlertCircle, Inbox, RefreshCw, ShieldAlert, Wrench } from 'lucide-react';
import { Link } from 'react-router-dom';

export function LoadingSkeleton({ rows = 3 }: { rows?: number }) {
  return (
    <div className="space-y-3 animate-pulse" aria-busy="true" aria-label="Carregando conteúdo">
      {Array.from({ length: rows }).map((_, idx) => (
        <div
          key={idx}
          className="h-16 rounded-lg bg-[#15151A] border border-white/8"
        />
      ))}
    </div>
  );
}

export function EmptyState({
  title,
  description,
  action,
}: {
  title: string;
  description: string;
  action?: React.ReactNode;
}) {
  return (
    <div className="bg-[#15151A] border border-white/10 rounded-lg p-7 sm:p-8 text-center flex flex-col items-center gap-3">
      <div className="w-11 h-11 rounded-md bg-[#202027] border border-white/10 flex items-center justify-center">
        <Inbox className="w-5 h-5 text-[#B4B4C0]" />
      </div>
      <div className="space-y-1 max-w-md">
        <h3 className="text-base font-bold text-white">{title}</h3>
        <p className="text-sm text-[#B4B4C0] leading-relaxed">{description}</p>
      </div>
      {action && <div className="pt-2">{action}</div>}
    </div>
  );
}

export function ErrorState({
  title = 'Não foi possível carregar os dados',
  description = 'Verifique sua conexão ou tente novamente em instantes.',
  onRetry,
}: {
  title?: string;
  description?: string;
  onRetry?: () => void;
}) {
  return (
    <div
      role="alert"
      className="bg-[#15151A] border border-[#DC172B]/50 rounded-lg p-6 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4"
    >
      <div className="flex items-start gap-3">
        <AlertCircle className="w-5 h-5 text-[#EF3340] shrink-0 mt-0.5" />
        <div className="space-y-1">
          <h3 className="text-sm font-bold text-white">{title}</h3>
          <p className="text-xs text-[#D4D4D8] leading-relaxed">{description}</p>
        </div>
      </div>
      {onRetry && (
        <button
          type="button"
          onClick={onRetry}
          className="inline-flex items-center gap-2 px-4 min-h-[40px] bg-[#202027] hover:bg-[#2B2B35] border border-white/12 text-xs font-semibold text-white rounded-md transition-colors whitespace-nowrap shrink-0"
        >
          <RefreshCw className="w-3.5 h-3.5" />
          Tentar novamente
        </button>
      )}
    </div>
  );
}

export function PermissionDeniedState({
  title = 'Acesso restrito',
  description = 'Seu cargo atual na NXF eSports não possui permissão para acessar este módulo.',
  backTo = '/',
  backLabel = 'Voltar ao portal',
}: {
  title?: string;
  description?: string;
  backTo?: string;
  backLabel?: string;
}) {
  return (
    <div className="max-w-lg mx-auto my-12 bg-[#15151A] border border-white/10 rounded-lg p-8 text-center space-y-4">
      <div className="w-12 h-12 mx-auto rounded-md bg-[#202027] border border-[#DC172B]/40 flex items-center justify-center">
        <ShieldAlert className="w-6 h-6 text-[#EF3340]" />
      </div>
      <div className="space-y-1.5">
        <h2 className="text-2xl font-display font-bold text-white">{title}</h2>
        <p className="text-sm text-[#B4B4C0] leading-relaxed">{description}</p>
      </div>
      <Link
        to={backTo}
        className="inline-flex items-center justify-center px-5 min-h-[42px] bg-[#DC172B] hover:bg-[#EF3340] text-white text-sm font-semibold rounded-md transition-colors"
      >
        {backLabel}
      </Link>
    </div>
  );
}

export function PendingConfigNotice({
  title,
  description,
  requirements,
}: {
  title: string;
  description: string;
  requirements?: string[];
}) {
  return (
    <div className="bg-[#15151A] border border-white/10 rounded-lg p-5 space-y-3">
      <div className="flex items-start gap-3">
        <Wrench className="w-5 h-5 text-[#EF3340] shrink-0 mt-0.5" />
        <div className="space-y-1">
          <h3 className="text-sm font-bold text-white">{title}</h3>
          <p className="text-xs text-[#B4B4C0] leading-relaxed">{description}</p>
        </div>
      </div>
      {requirements && requirements.length > 0 && (
        <ul className="pl-8 space-y-1.5 text-xs text-[#D4D4D8] list-disc">
          {requirements.map((item, idx) => (
            <li key={idx}>{item}</li>
          ))}
        </ul>
      )}
    </div>
  );
}
