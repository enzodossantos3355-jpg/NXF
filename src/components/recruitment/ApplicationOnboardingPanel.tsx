import React, { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowRight,
  CalendarClock,
  Check,
  CheckCircle2,
  Copy,
  Link2,
  UserPlus,
  Users,
  X,
} from 'lucide-react';
import { apiFetch } from '../../lib/apiClient';
import { ROLE_LABELS } from '../../lib/permissions';
import { ErrorState, LoadingSkeleton } from '../common/StateViews';
import type {
  Application,
  ApplicationOnboardingCheckResponse,
  ApplicationOnboardingRecord,
  ApplicationOnboardingSubmitResponse,
  Team,
  TeamMemberRole,
  UserRole,
} from '../../types/nxf';

const MATCH_REASON_LABELS: Record<'uid' | 'brawlTag' | 'email', string> = {
  uid: 'Mesma conta (UID)',
  brawlTag: 'Mesma Brawl Tag',
  email: 'Mesmo e-mail privado',
};

export interface ApplicationOnboardingPanelProps {
  application: Application;
  teams: Team[];
  isPrimaryAdmin: boolean;
  canScheduleTrainings: boolean;
  onClose: () => void;
  onCompleted: (record: ApplicationOnboardingRecord) => void;
}

export function ApplicationOnboardingPanel({
  application,
  teams,
  isPrimaryAdmin,
  canScheduleTrainings,
  onClose,
  onCompleted,
}: ApplicationOnboardingPanelProps) {
  const [checkState, setCheckState] = useState<
    | { status: 'loading' }
    | { status: 'ready'; data: ApplicationOnboardingCheckResponse }
    | { status: 'error'; message: string }
  >({ status: 'loading' });

  // Campos revisáveis antes da confirmação
  const [fullName, setFullName] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [brawlTag, setBrawlTag] = useState('');
  const [privateEmail, setPrivateEmail] = useState('');
  const [role, setRole] = useState<UserRole>('player');
  const [teamId, setTeamId] = useState('');
  const [roleInTeam, setRoleInTeam] = useState<TeamMemberRole | 'none'>('starter');
  const [selectedExistingUid, setSelectedExistingUid] = useState('');

  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState('');
  const [submitResult, setSubmitResult] = useState<ApplicationOnboardingSubmitResponse | null>(null);
  const [copiedCreds, setCopiedCreds] = useState(false);

  const activeTeams = teams.filter((t) => t.active !== false);

  const loadInspection = useCallback(async () => {
    setCheckState({ status: 'loading' });
    setSubmitError('');
    try {
      const data = await apiFetch<ApplicationOnboardingCheckResponse>(
        `/api/admin/applications/${encodeURIComponent(application.id)}/onboarding-check`
      );
      setCheckState({ status: 'ready', data });
      setDisplayName(data.suggested.nick || application.applicantName || '');
      setFullName(data.suggested.fullName || data.suggested.nick || application.applicantName || '');
      setBrawlTag(data.suggested.brawlTag || application.brawlTag || '');
      setPrivateEmail(data.suggested.privateEmail || '');
      setRole(data.suggested.role || 'player');
      setTeamId(data.suggested.teamId || application.teamId || '');
      setRoleInTeam(data.suggested.roleInTeam || 'starter');
      if (data.mode === 'existing_match' && data.matchedUsers[0]) {
        setSelectedExistingUid(data.matchedUsers[0].uid);
      } else {
        setSelectedExistingUid('');
      }
    } catch (err) {
      setCheckState({
        status: 'error',
        message:
          err instanceof Error
            ? err.message
            : 'Não foi possível verificar dados da candidatura no servidor.',
      });
    }
  }, [application.applicantName, application.brawlTag, application.id, application.teamId]);

  useEffect(() => {
    void loadInspection();
  }, [loadInspection]);

  const handleSubmit = async (action: 'create_new' | 'link_existing') => {
    setSubmitError('');
    if (action === 'link_existing' && !selectedExistingUid) {
      setSubmitError('Selecione explicitamente qual conta existente deseja vincular.');
      return;
    }

    setSubmitting(true);
    try {
      const res = await apiFetch<ApplicationOnboardingSubmitResponse>(
        `/api/admin/applications/${encodeURIComponent(application.id)}/onboard`,
        {
          method: 'POST',
          body: {
            action,
            targetUid: action === 'link_existing' ? selectedExistingUid : undefined,
            fullName: fullName.trim(),
            displayName: displayName.trim(),
            email: privateEmail.trim() || undefined,
            brawlTag: brawlTag.trim() || undefined,
            role,
            teamId: teamId || undefined,
            roleInTeam: teamId ? roleInTeam : 'none',
          },
        }
      );
      setSubmitResult(res);
      onCompleted(res.onboarding);
    } catch (err) {
      setSubmitError(
        err instanceof Error
          ? err.message
          : 'Não foi possível concluir o cadastro do integrante.'
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleCopyCredentials = async () => {
    if (!submitResult?.credentials) return;
    const text = [
      `Acesso NXF eSports — ${submitResult.onboarding.displayName}`,
      `Código: ${submitResult.credentials.code}`,
      `Login: ${submitResult.credentials.loginEmail}`,
      `Senha temporária: ${submitResult.credentials.temporaryPassword}`,
    ].join('\n');
    try {
      await navigator.clipboard.writeText(text);
      setCopiedCreds(true);
      setTimeout(() => setCopiedCreds(false), 2500);
    } catch {
      // fallback manual selection
    }
  };

  return (
    <section
      aria-label="Cadastrar candidato aprovado como integrante"
      className="bg-[#15151A] border border-[#DC172B]/55 rounded-lg p-5 space-y-5"
    >
      <div className="flex items-start justify-between gap-3 border-b border-white/8 pb-3">
        <div className="space-y-1">
          <p className="text-[11px] font-semibold uppercase tracking-[0.12em] text-[#EF3340]">
            Recrutamento → Integrante e Elenco
          </p>
          <h2 className="font-display text-xl font-bold text-white">
            Cadastrar como integrante — {application.applicantName}
          </h2>
          <p className="text-xs text-[#A1A1AA]">
            Aprovar a candidatura não cria conta automaticamente. Revise o cargo, a equipe e eventuais contas existentes antes de confirmar.
          </p>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Fechar painel de cadastro de integrante"
          className="p-2 text-[#A1A1AA] hover:text-white shrink-0"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      {submitResult ? (
        <div className="space-y-4">
          <div className="bg-[#0D0D10] border border-emerald-500/45 rounded-lg p-4 space-y-3">
            <div className="flex items-start gap-2.5">
              <CheckCircle2 className="w-5 h-5 text-emerald-400 shrink-0 mt-0.5" />
              <div className="space-y-1">
                <p className="text-sm font-bold text-white">
                  {submitResult.mode === 'created'
                    ? `Integrante "${submitResult.onboarding.displayName}" cadastrado com sucesso`
                    : `Conta existente "${submitResult.onboarding.displayName}" vinculada com sucesso`}
                </p>
                <p className="text-xs text-[#A1A1AA]">
                  {submitResult.onboarding.teamId
                    ? `Vinculado à equipe ${submitResult.onboarding.teamName || submitResult.onboarding.teamId} (${ROLE_LABELS[submitResult.onboarding.role] || submitResult.onboarding.role}).`
                    : `Cadastro concluído com cargo ${ROLE_LABELS[submitResult.onboarding.role] || submitResult.onboarding.role} (sem equipe vinculada no momento).`}
                  {' '}Esta candidatura agora está marcada como concluída para impedir cadastros duplicados.
                </p>
              </div>
            </div>

            {submitResult.credentials && (
              <div className="space-y-2.5 pt-2 border-t border-white/8">
                <div className="flex items-center justify-between gap-2">
                  <p className="text-xs font-semibold text-white">
                    Credenciais temporárias de ativação (exibidas uma única vez)
                  </p>
                  <button
                    type="button"
                    onClick={() => void handleCopyCredentials()}
                    className="inline-flex items-center gap-1.5 px-3 min-h-[34px] rounded bg-[#202027] hover:bg-[#2B2B35] text-xs font-semibold text-white"
                  >
                    {copiedCreds ? (
                      <Check className="w-3.5 h-3.5 text-emerald-400" />
                    ) : (
                      <Copy className="w-3.5 h-3.5" />
                    )}
                    {copiedCreds ? 'Copiado' : 'Copiar acesso'}
                  </button>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 text-xs">
                  <div className="bg-[#15151A] border border-white/8 rounded p-2.5">
                    <p className="text-[11px] text-[#71717A]">Código NXF</p>
                    <p className="font-mono-tabular font-semibold text-white">
                      {submitResult.credentials.code}
                    </p>
                  </div>
                  <div className="bg-[#15151A] border border-white/8 rounded p-2.5">
                    <p className="text-[11px] text-[#71717A]">Login</p>
                    <p className="font-mono-tabular text-white break-all">
                      {submitResult.credentials.loginEmail}
                    </p>
                  </div>
                  <div className="bg-[#15151A] border border-white/8 rounded p-2.5">
                    <p className="text-[11px] text-[#71717A]">Senha temporária</p>
                    <p className="font-mono-tabular font-semibold text-[#EF3340] select-all">
                      {submitResult.credentials.temporaryPassword}
                    </p>
                  </div>
                </div>
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-center justify-end gap-2">
            {submitResult.onboarding.teamId ? (
              <>
                <Link
                  to={`/painel/organizacao?tab=teams&team=${encodeURIComponent(submitResult.onboarding.teamId)}`}
                  className="inline-flex items-center gap-1.5 px-4 min-h-[40px] rounded-md bg-[#202027] hover:bg-[#2B2B35] border border-white/10 text-xs font-semibold text-white"
                >
                  <Users className="w-3.5 h-3.5" />
                  Abrir elenco da equipe
                </Link>
                {canScheduleTrainings && (
                  <Link
                    to={`/painel/treinos?team=${encodeURIComponent(submitResult.onboarding.teamId)}&schedule=1`}
                    className="inline-flex items-center gap-1.5 px-4 min-h-[40px] rounded-md bg-[#DC172B] hover:bg-[#EF3340] text-xs font-semibold text-white"
                  >
                    <CalendarClock className="w-3.5 h-3.5" />
                    Agendar treino
                    <ArrowRight className="w-3.5 h-3.5" />
                  </Link>
                )}
              </>
            ) : (
              <Link
                to="/painel/organizacao?tab=members"
                className="inline-flex items-center gap-1.5 px-4 min-h-[40px] rounded-md bg-[#DC172B] hover:bg-[#EF3340] text-xs font-semibold text-white"
              >
                Ver em Integrantes
                <ArrowRight className="w-3.5 h-3.5" />
              </Link>
            )}
            <button
              type="button"
              onClick={onClose}
              className="px-4 min-h-[40px] rounded-md bg-[#0D0D10] border border-white/10 text-xs font-medium text-[#A1A1AA] hover:text-white"
            >
              Fechar
            </button>
          </div>
        </div>
      ) : checkState.status === 'loading' ? (
        <LoadingSkeleton rows={3} />
      ) : checkState.status === 'error' ? (
        <ErrorState
          title="Falha ao inspecionar candidatura"
          description={checkState.message}
          onRetry={() => void loadInspection()}
        />
      ) : checkState.data.mode === 'already_onboarded' && checkState.data.existingOnboarding ? (
        <div className="bg-[#0D0D10] border border-emerald-500/40 rounded-lg p-4 space-y-3 text-xs">
          <p className="font-semibold text-white flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 text-emerald-400" />
            Candidatura já convertida em integrante
          </p>
          <p className="text-[#A1A1AA]">
            Integrante <strong className="text-white">{checkState.data.existingOnboarding.displayName}</strong>{' '}
            ({checkState.data.existingOnboarding.code || checkState.data.existingOnboarding.uid}) foi{' '}
            {checkState.data.existingOnboarding.mode === 'linked' ? 'vinculado a uma conta existente' : 'cadastrado'}.
            O reenvio fica bloqueado para evitar duplicidade.
          </p>
          <div className="flex flex-wrap gap-2">
            {checkState.data.existingOnboarding.teamId && (
              <Link
                to={`/painel/organizacao?tab=teams&team=${encodeURIComponent(checkState.data.existingOnboarding.teamId)}`}
                className="inline-flex items-center gap-1.5 px-3.5 min-h-[38px] rounded-md bg-[#202027] hover:bg-[#DC172B] text-white font-semibold"
              >
                Abrir elenco da equipe
                <ArrowRight className="w-3.5 h-3.5" />
              </Link>
            )}
            <button
              type="button"
              onClick={onClose}
              className="px-3.5 min-h-[38px] rounded-md bg-[#15151A] border border-white/10 text-[#A1A1AA] hover:text-white"
            >
              Fechar
            </button>
          </div>
        </div>
      ) : !checkState.data.eligible ? (
        <div className="bg-[#0D0D10] border border-amber-500/40 rounded-lg p-4 text-xs text-amber-200">
          {checkState.data.reason || 'Esta candidatura não está elegível para cadastro.'}
        </div>
      ) : (
        <div className="space-y-5">
          {submitError && (
            <div
              role="alert"
              className="bg-[#DC172B]/12 border border-[#DC172B]/55 rounded-md p-3.5 text-xs text-white"
            >
              {submitError}
            </div>
          )}

          {/* Aviso de conta existente ou ambiguidade */}
          {(checkState.data.mode === 'existing_match' || checkState.data.mode === 'ambiguous') && (
            <div className="bg-[#0D0D10] border border-amber-500/45 rounded-lg p-4 space-y-3 text-xs">
              <div className="flex items-start gap-2.5">
                <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                <div className="space-y-1">
                  <p className="font-bold text-white">
                    {checkState.data.mode === 'ambiguous'
                      ? 'Múltiplas contas compatíveis encontradas — revisão administrativa obrigatória'
                      : 'Conta existente compatível identificada'}
                  </p>
                  <p className="text-[#A1A1AA] leading-relaxed">
                    {checkState.data.mode === 'ambiguous'
                      ? 'Os dados desta candidatura coincidem com mais de uma conta na plataforma. Confira abaixo os critérios de correspondência e selecione explicitamente qual conta deve ser vinculada ao elenco.'
                      : 'Encontramos uma conta já registrada com estes dados. Vincule à conta existente para preservar histórico e vínculos atuais sem criar conta duplicada.'}
                  </p>
                </div>
              </div>

              <div className="space-y-2">
                {checkState.data.matchedUsers.map((cand) => {
                  const selected = selectedExistingUid === cand.uid;
                  return (
                    <label
                      key={cand.uid}
                      className={`flex items-start gap-3 p-3 rounded-md border cursor-pointer transition-colors ${
                        selected
                          ? 'bg-[#15151A] border-[#DC172B]'
                          : 'bg-[#15151A]/60 border-white/8 hover:border-white/20'
                      }`}
                    >
                      <input
                        type="radio"
                        name="existing-account-match"
                        checked={selected}
                        onChange={() => setSelectedExistingUid(cand.uid)}
                        className="mt-1 accent-[#DC172B]"
                      />
                      <div className="space-y-0.5 min-w-0">
                        <p className="font-semibold text-white">
                          {cand.displayName}{' '}
                          <span className="font-mono-tabular text-[#A1A1AA]">
                            ({cand.code || cand.uid})
                          </span>
                        </p>
                        <p className="text-[11px] text-[#A1A1AA]">
                          Cargos atuais: {cand.roles.map((r) => ROLE_LABELS[r] || r).join(', ') || '—'} ·{' '}
                          Tag: <span className="font-mono-tabular text-white">{cand.brawlTag || 'Sem tag'}</span> ·{' '}
                          Equipes atuais: {cand.teamIds.length}
                        </p>
                        <p className="text-[11px] text-amber-300 font-medium">
                          Correspondência:{' '}
                          {cand.matchReasons.map((r) => MATCH_REASON_LABELS[r]).join(' · ')}
                        </p>
                      </div>
                    </label>
                  );
                })}
              </div>
            </div>
          )}

          {/* Revisão de dados pré-preenchidos + cargo + equipe */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3.5 text-xs">
            <label className="block space-y-1">
              <span className="font-medium text-[#E4E4E7]">Nick (pré-preenchido)</span>
              <input
                type="text"
                required
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                disabled={checkState.data.mode !== 'new_account'}
                className="w-full min-h-[40px] bg-[#0D0D10] border border-white/12 rounded-md px-3 text-white disabled:opacity-60"
              />
            </label>

            <label className="block space-y-1">
              <span className="font-medium text-[#E4E4E7]">Nome completo</span>
              <input
                type="text"
                required
                value={fullName}
                onChange={(e) => setFullName(e.target.value)}
                disabled={checkState.data.mode !== 'new_account'}
                className="w-full min-h-[40px] bg-[#0D0D10] border border-white/12 rounded-md px-3 text-white disabled:opacity-60"
              />
            </label>

            <label className="block space-y-1">
              <span className="font-medium text-[#E4E4E7]">Tag do Brawl Stars</span>
              <input
                type="text"
                value={brawlTag}
                onChange={(e) => setBrawlTag(e.target.value.toUpperCase())}
                className="w-full min-h-[40px] bg-[#0D0D10] border border-white/12 rounded-md px-3 font-mono-tabular uppercase text-white"
              />
            </label>

            {checkState.data.mode === 'new_account' && (
              <label className="block space-y-1">
                <span className="font-medium text-[#E4E4E7]">
                  E-mail privado (somente ativação da conta)
                </span>
                <input
                  type="email"
                  value={privateEmail}
                  onChange={(e) => setPrivateEmail(e.target.value)}
                  placeholder="Opcional — nunca exposto publicamente"
                  className="w-full min-h-[40px] bg-[#0D0D10] border border-white/12 rounded-md px-3 text-white"
                />
              </label>
            )}

            <label className="block space-y-1">
              <span className="font-medium text-[#E4E4E7]">Cargo no painel</span>
              <select
                value={role}
                onChange={(e) => setRole(e.target.value as UserRole)}
                className="w-full min-h-[40px] bg-[#0D0D10] border border-white/12 rounded-md px-3 text-white"
              >
                <option value="player">Jogador</option>
                <option value="coach">Técnico</option>
                <option value="manager">Gestor</option>
                {isPrimaryAdmin && (
                  <option value="delegated_admin">Administrador Delegado</option>
                )}
              </select>
            </label>

            <label className="block space-y-1">
              <span className="font-medium text-[#E4E4E7]">Equipe sugerida pela vaga</span>
              <select
                value={teamId}
                onChange={(e) => setTeamId(e.target.value)}
                className="w-full min-h-[40px] bg-[#0D0D10] border border-white/12 rounded-md px-3 text-white"
              >
                <option value="">Sem vínculo imediato de equipe</option>
                {activeTeams.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                    {t.id === checkState.data.suggested.teamId ? ' (vaga)' : ''}
                  </option>
                ))}
              </select>
            </label>

            {teamId && (
              <label className="block space-y-1">
                <span className="font-medium text-[#E4E4E7]">Função no elenco</span>
                <select
                  value={roleInTeam}
                  onChange={(e) => setRoleInTeam(e.target.value as TeamMemberRole | 'none')}
                  className="w-full min-h-[40px] bg-[#0D0D10] border border-white/12 rounded-md px-3 text-white"
                >
                  <option value="starter">Titular</option>
                  <option value="reserve">Reserva</option>
                  <option value="coach">Técnico</option>
                  <option value="manager">Gestor</option>
                  <option value="analyst">Analista</option>
                </select>
              </label>
            )}
          </div>

          <div className="flex flex-wrap items-center justify-end gap-2.5 pt-2 border-t border-white/8">
            <button
              type="button"
              onClick={onClose}
              disabled={submitting}
              className="px-4 min-h-[40px] rounded-md bg-[#202027] hover:bg-[#2B2B35] text-xs font-medium text-[#A1A1AA] hover:text-white"
            >
              Cancelar
            </button>

            {checkState.data.mode === 'new_account' ? (
              <button
                type="button"
                disabled={submitting || displayName.trim().length < 2}
                onClick={() => void handleSubmit('create_new')}
                className="inline-flex items-center gap-1.5 px-4 min-h-[40px] rounded-md bg-[#DC172B] hover:bg-[#EF3340] disabled:opacity-50 text-xs font-semibold text-white"
              >
                <UserPlus className="w-3.5 h-3.5" />
                {submitting ? 'Cadastrando integrante...' : 'Confirmar cadastro de integrante'}
              </button>
            ) : (
              <button
                type="button"
                disabled={submitting || !selectedExistingUid}
                onClick={() => void handleSubmit('link_existing')}
                className="inline-flex items-center gap-1.5 px-4 min-h-[40px] rounded-md bg-[#DC172B] hover:bg-[#EF3340] disabled:opacity-50 text-xs font-semibold text-white"
              >
                <Link2 className="w-3.5 h-3.5" />
                {submitting ? 'Vinculando conta...' : 'Vincular à conta existente'}
              </button>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
