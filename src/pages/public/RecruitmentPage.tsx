import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { AlertCircle, CheckCircle2, Send, X } from 'lucide-react';
import {
  collection,
  onSnapshot,
  orderBy,
  query,
  where,
} from 'firebase/firestore';
import { db } from '../../lib/firebase';
import { apiFetch } from '../../lib/apiClient';
import { useAuth } from '../../context/AuthContext';
import { formatFirestoreDate } from '../../lib/permissions';
import {
  RECRUITMENT_FORM_FIELDS,
  validateStructuredRecruitmentInput,
  type StructuredRecruitmentInput,
  type TagVerificationStatus,
} from '../../lib/recruitmentHelpers';
import { EmptyState, ErrorState, LoadingSkeleton } from '../../components/common/StateViews';
import type { Application, Vacancy } from '../../types/nxf';

const STAGE_LABELS: Record<Application['stage'], string> = {
  recebida: 'Recebida',
  em_analise: 'Em análise',
  em_teste: 'Em teste',
  aprovada: 'Aprovada',
  rejeitada: 'Não selecionada',
};

const EMPTY_FORM: StructuredRecruitmentInput = {
  nick: '',
  email: '',
  brawlTag: '',
  competitiveExperience: '',
  trainingAvailability: '',
  motivation: '',
};

export function RecruitmentPage() {
  const { firebaseUser, userDoc } = useAuth();
  const [vacancies, setVacancies] = useState<Vacancy[]>([]);
  const [myApplications, setMyApplications] = useState<Record<string, Application>>({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [reloadKey, setReloadKey] = useState(0);

  const [activeVacancy, setActiveVacancy] = useState<Vacancy | null>(null);
  const [formValues, setFormValues] = useState<StructuredRecruitmentInput>(EMPTY_FORM);
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState('');
  const [feedback, setFeedback] = useState('');

  useEffect(() => {
    setLoading(true);
    setError('');
    const unsub = onSnapshot(
      query(
        collection(db, 'vacancies'),
        where('status', '==', 'open'),
        orderBy('createdAt', 'desc')
      ),
      (snap) => {
        setVacancies(
          snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<Vacancy, 'id'>) }))
        );
        setLoading(false);
      },
      (err) => {
        setError(err.message || 'Não foi possível carregar as vagas abertas.');
        setLoading(false);
      }
    );
    return () => unsub();
  }, [reloadKey]);

  useEffect(() => {
    if (!firebaseUser) {
      setMyApplications({});
      return;
    }

    const unsub = onSnapshot(
      query(
        collection(db, 'applications'),
        where('applicantUid', '==', firebaseUser.uid)
      ),
      (snap) => {
        const map: Record<string, Application> = {};
        snap.docs.forEach((d) => {
          const data = { id: d.id, ...(d.data() as Omit<Application, 'id'>) };
          map[data.vacancyId] = data;
        });
        setMyApplications(map);
      },
      () => {}
    );
    return () => unsub();
  }, [firebaseUser]);

  useEffect(() => {
    if (!activeVacancy) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !submitting) setActiveVacancy(null);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activeVacancy, submitting]);

  const openApplicationModal = (vacancy: Vacancy) => {
    setActiveVacancy(vacancy);
    setFormError('');
    setFeedback('');
    setFormValues({
      nick: userDoc?.displayName || firebaseUser?.displayName || '',
      email:
        firebaseUser?.email && !firebaseUser.email.endsWith('@nxf.local')
          ? firebaseUser.email
          : '',
      brawlTag: userDoc?.brawlTag || '',
      competitiveExperience: '',
      trainingAvailability: '',
      motivation: '',
    });
  };

  const handleApply = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!firebaseUser || !activeVacancy) return;
    setFormError('');

    if (myApplications[activeVacancy.id]) {
      setFormError('Você já possui uma inscrição enviada para esta vaga.');
      return;
    }

    const validation = validateStructuredRecruitmentInput(formValues);
    if (!validation.ok) {
      setFormError(validation.error);
      return;
    }

    setSubmitting(true);
    try {
      const res = await apiFetch<{
        ok: boolean;
        applicationId: string;
        brawlTag: string;
        tagVerificationStatus: TagVerificationStatus;
        verifiedPlayerName?: string;
      }>('/api/recruitment/apply', {
        method: 'POST',
        body: {
          vacancyId: activeVacancy.id,
          ...validation.data,
        },
      });

      setActiveVacancy(null);
      setFormValues(EMPTY_FORM);
      setFeedback(
        res.tagVerificationStatus === 'verified'
          ? `Candidatura registrada com sucesso! Brawl Tag ${res.brawlTag} verificada oficialmente${
              res.verifiedPlayerName ? ` (${res.verifiedPlayerName})` : ''
            }.`
          : `Candidatura registrada com sucesso com a Tag ${res.brawlTag}. A verificação oficial na API Supercell ficou pendente e será concluída pela comissão.`
      );
    } catch (err) {
      setFormError(
        err instanceof Error
          ? err.message
          : 'Não foi possível enviar sua candidatura. Revise os campos e tente novamente.'
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 py-10 space-y-8">
      <div className="border-b border-white/10 pb-5 space-y-2">
        <p className="text-xs font-semibold text-[#EF3340] uppercase tracking-wider">
          Seletiva NXF eSports
        </p>
        <h1 className="font-display text-4xl sm:text-5xl font-bold text-white leading-tight">
          Recrutamento
        </h1>
        <p className="text-sm text-[#B4B4C0] max-w-2xl leading-relaxed">
          Vagas abertas por divisão. Seu e-mail e suas respostas são privados e visíveis apenas para você e para a comissão autorizada de recrutamento.
        </p>
      </div>

      {feedback && (
        <div
          role="status"
          className="p-4 bg-[#15151A] border border-emerald-500/45 rounded-lg text-sm text-white flex items-start gap-2.5"
        >
          <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
          <span>{feedback}</span>
        </div>
      )}

      {loading ? (
        <LoadingSkeleton rows={3} />
      ) : error ? (
        <ErrorState
          title="Falha ao carregar vagas"
          description={error}
          onRetry={() => setReloadKey((k) => k + 1)}
        />
      ) : vacancies.length === 0 ? (
        <EmptyState
          title="Nenhuma vaga aberta no momento"
          description="Novas seletivas para jogadores, analistas ou comissão técnica serão publicadas nesta página."
        />
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
          {vacancies.map((v) => {
            const existingApp = myApplications[v.id];
            return (
              <div
                key={v.id}
                className="bg-[#15151A] border border-white/10 hover:border-white/20 rounded-lg p-6 flex flex-col justify-between gap-5 transition-colors"
              >
                <div className="space-y-2.5">
                  <p className="text-xs text-[#EF3340] font-semibold">
                    {v.teamName} · {v.roleTarget}
                    {v.deadline ? (
                      <span className="text-[#9292A0] font-mono-tabular font-normal">
                        {' '}
                        · Prazo: {formatFirestoreDate(v.deadline)}
                      </span>
                    ) : null}
                  </p>
                  <h2 className="text-xl font-bold text-white leading-snug">{v.title}</h2>
                  {v.requirements && (
                    <p className="text-sm text-[#B4B4C0] whitespace-pre-line leading-relaxed">
                      {v.requirements}
                    </p>
                  )}
                </div>

                {existingApp ? (
                  <div className="pt-3.5 border-t border-white/10 flex flex-wrap items-center justify-between gap-2 text-xs">
                    <span className="inline-flex items-center gap-1.5 text-white font-semibold">
                      <CheckCircle2 className="w-4 h-4 text-emerald-400" />
                      Inscrição enviada
                    </span>
                    <span className="text-[#B4B4C0]">
                      Etapa atual:{' '}
                      <strong className="text-white">{STAGE_LABELS[existingApp.stage]}</strong>
                    </span>
                  </div>
                ) : firebaseUser ? (
                  <button
                    type="button"
                    onClick={() => openApplicationModal(v)}
                    className="inline-flex items-center justify-center gap-2 px-4 min-h-[44px] bg-[#DC172B] hover:bg-[#EF3340] text-white text-xs font-semibold rounded-md transition-colors"
                  >
                    <Send className="w-3.5 h-3.5" />
                    Inscrever-se nesta vaga
                  </button>
                ) : (
                  <Link
                    to="/entrar"
                    className="inline-flex items-center justify-center px-4 min-h-[44px] bg-[#202027] hover:bg-[#2B2B35] border border-white/12 text-white text-xs font-semibold rounded-md transition-colors"
                  >
                    Entre ou crie uma conta básica para se inscrever
                  </Link>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* Modal de candidatura com exatamente os 6 campos oficiais em ordem */}
      {activeVacancy && (
        <div
          className="fixed inset-0 z-50 bg-black/80 flex items-center justify-center p-4 overflow-y-auto"
          role="dialog"
          aria-modal="true"
          aria-labelledby="apply-modal-title"
        >
          <form
            onSubmit={handleApply}
            className="w-full max-w-xl bg-[#15151A] border border-white/14 rounded-lg p-5 sm:p-6 space-y-4 my-auto"
          >
            <div className="flex items-start justify-between gap-3 border-b border-white/10 pb-3.5">
              <div>
                <p className="text-xs text-[#EF3340] font-semibold">
                  {activeVacancy.teamName} · {activeVacancy.roleTarget}
                </p>
                <h2 id="apply-modal-title" className="text-xl font-bold text-white mt-0.5">
                  {activeVacancy.title}
                </h2>
              </div>
              <button
                type="button"
                onClick={() => setActiveVacancy(null)}
                aria-label="Fechar formulário de candidatura"
                className="p-2 text-[#B4B4C0] hover:text-white rounded-md hover:bg-white/5"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {formError && (
              <div
                role="alert"
                className="p-3 bg-[#DC172B]/15 border border-[#DC172B]/55 rounded-md text-xs text-white flex items-start gap-2"
              >
                <AlertCircle className="w-4 h-4 text-[#EF3340] shrink-0 mt-0.5" />
                <span>{formError}</span>
              </div>
            )}

            <div className="space-y-3.5 max-h-[62vh] overflow-y-auto pr-1">
              {RECRUITMENT_FORM_FIELDS.map((field, idx) => (
                <div key={field.key} className="space-y-1.5">
                  <label
                    htmlFor={`recruit-${field.key}`}
                    className="block text-xs font-medium text-[#E4E4E7]"
                  >
                    {idx + 1}. {field.answerLabel}{' '}
                    <span className="text-[#EF3340]">*</span>
                  </label>
                  {field.inputType === 'textarea' ? (
                    <textarea
                      id={`recruit-${field.key}`}
                      required={field.required}
                      rows={field.key === 'motivation' ? 3 : 2}
                      maxLength={field.maxLength}
                      placeholder={field.placeholder}
                      value={formValues[field.key]}
                      onChange={(e) =>
                        setFormValues((prev) => ({ ...prev, [field.key]: e.target.value }))
                      }
                      className="w-full bg-[#0D0D10] border border-white/14 rounded-md px-3 py-2 text-sm text-white placeholder:text-[#9292A0] focus:border-[#DC172B] focus:outline-none"
                    />
                  ) : (
                    <input
                      id={`recruit-${field.key}`}
                      type={field.inputType === 'email' ? 'email' : 'text'}
                      required={field.required}
                      maxLength={field.maxLength}
                      placeholder={field.placeholder}
                      value={formValues[field.key]}
                      onChange={(e) =>
                        setFormValues((prev) => ({
                          ...prev,
                          [field.key]:
                            field.key === 'brawlTag'
                              ? e.target.value.toUpperCase()
                              : e.target.value,
                        }))
                      }
                      className={`w-full min-h-[44px] bg-[#0D0D10] border border-white/14 rounded-md px-3 py-2 text-sm text-white placeholder:text-[#9292A0] focus:border-[#DC172B] focus:outline-none ${
                        field.key === 'brawlTag' ? 'font-mono-tabular uppercase' : ''
                      }`}
                    />
                  )}
                  {field.key === 'brawlTag' && (
                    <p className="text-xs text-[#9292A0]">
                      Obrigatória no formato # seguido de letras e números (ex.: #2PP ou #ABC1234).
                    </p>
                  )}
                </div>
              ))}
            </div>

            <div className="flex items-center justify-end gap-2.5 pt-3 border-t border-white/10">
              <button
                type="button"
                onClick={() => setActiveVacancy(null)}
                className="px-4 min-h-[42px] bg-[#202027] hover:bg-[#2B2B35] border border-white/10 text-xs font-medium text-white rounded-md"
              >
                Cancelar
              </button>
              <button
                type="submit"
                disabled={submitting}
                className="px-4 min-h-[42px] bg-[#DC172B] hover:bg-[#EF3340] disabled:opacity-50 text-xs font-semibold text-white rounded-md"
              >
                {submitting ? 'Validando e enviando...' : 'Enviar candidatura'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
