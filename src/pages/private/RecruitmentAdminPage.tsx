import React, { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  CheckCircle2,
  Clock,
  Columns3,
  ExternalLink,
  Eye,
  Pencil,
  Plus,
  Table2,
  UserPlus,
  X,
} from 'lucide-react';
import {
  addDoc,
  collection,
  doc,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
} from 'firebase/firestore';
import { db } from '../../lib/firebase';
import { apiFetch } from '../../lib/apiClient';
import { useAuth } from '../../context/AuthContext';
import { formatFirestoreDate } from '../../lib/permissions';
import {
  readTagVerificationStatus,
  RECRUITMENT_FORM_FIELDS,
  TAG_VERIFICATION_ANSWER_KEY,
} from '../../lib/recruitmentHelpers';
import { EmptyState, ErrorState, LoadingSkeleton } from '../../components/common/StateViews';
import {
  AdminFeedbackBanner,
  AdminPageHeader,
  AdminTabs,
} from '../../components/common/AdminUi';
import { ApplicationOnboardingPanel } from '../../components/recruitment/ApplicationOnboardingPanel';
import {
  BLUEPRINT_LIMITS,
  type Application,
  type ApplicationNote,
  type ApplicationOnboardingRecord,
  type ApplicationStage,
  type Team,
  type Vacancy,
} from '../../types/nxf';

const STAGES: Array<{ id: ApplicationStage; label: string }> = [
  { id: 'recebida', label: 'Recebida' },
  { id: 'em_analise', label: 'Em análise' },
  { id: 'em_teste', label: 'Em teste' },
  { id: 'aprovada', label: 'Aprovada' },
  { id: 'rejeitada', label: 'Rejeitada' },
];

const STAGE_LABEL_MAP: Record<ApplicationStage, string> = {
  recebida: 'Recebida',
  em_analise: 'Em análise',
  em_teste: 'Em teste',
  aprovada: 'Aprovada',
  rejeitada: 'Rejeitada',
};

type RecruitmentTab = 'applications' | 'vacancies' | 'form_preview';

export function RecruitmentAdminPage() {
  const { firebaseUser, capabilities } = useAuth();
  const [activeTab, setActiveTab] = useState<RecruitmentTab>('applications');
  const [viewMode, setViewMode] = useState<'table' | 'kanban'>('table');

  const [teams, setTeams] = useState<Team[]>([]);
  const [vacancies, setVacancies] = useState<Vacancy[]>([]);
  const [applications, setApplications] = useState<Application[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [reloadKey, setReloadKey] = useState(0);

  // Filtros da aba Candidaturas
  const [filterTeamId, setFilterTeamId] = useState('all');
  const [filterVacancyId, setFilterVacancyId] = useState('all');
  const [filterStage, setFilterStage] = useState<'all' | ApplicationStage>('all');
  const [selectedAppId, setSelectedAppId] = useState<string | null>(null);

  // Formulário sob demanda: criar / editar vaga
  const [vacancyFormOpen, setVacancyFormOpen] = useState(false);
  const [editingVacancyId, setEditingVacancyId] = useState<string | null>(null);
  const [vTeamId, setVTeamId] = useState('');
  const [vTitle, setVTitle] = useState('');
  const [vRoleTarget, setVRoleTarget] = useState('Jogador Titular');
  const [vReqs, setVReqs] = useState('');
  const [vStatus, setVStatus] = useState<'open' | 'closed'>('open');
  const [savingVacancy, setSavingVacancy] = useState(false);

  // Notas internas protegidas (`applicationNotes`)
  const [savedNotes, setSavedNotes] = useState<Record<string, string>>({});
  const [notesDraft, setNotesDraft] = useState<Record<string, string>>({});
  const [savingNoteId, setSavingNoteId] = useState<string | null>(null);

  // Etapa 5: conversão de candidatura aprovada em integrante (somente admin autorizado)
  const canManageMembers =
    capabilities.isPrimaryAdmin || capabilities.permissions.includes('users.manage');
  const canScheduleTrainings =
    capabilities.isPrimaryAdmin ||
    capabilities.permissions.includes('teams.manage') ||
    capabilities.permissions.includes('trainings.manage') ||
    capabilities.isManager ||
    capabilities.isCoach;
  const [onboardingsByAppId, setOnboardingsByAppId] = useState<
    Record<string, ApplicationOnboardingRecord>
  >({});
  const [onboardingTargetApp, setOnboardingTargetApp] = useState<Application | null>(null);

  const [feedback, setFeedback] = useState('');
  const [errorMsg, setErrorMsg] = useState('');

  useEffect(() => {
    if (!firebaseUser || !canManageMembers) {
      setOnboardingsByAppId({});
      return;
    }
    let active = true;
    apiFetch<{ ok?: boolean; onboardings?: Record<string, ApplicationOnboardingRecord> }>(
      '/api/admin/applications/onboardings'
    )
      .then((res) => {
        if (active && res.onboardings) {
          setOnboardingsByAppId(res.onboardings);
        }
      })
      .catch(() => {
        // Silencioso: o onboarding-check individual sempre valida no servidor antes de confirmar
      });
    return () => {
      active = false;
    };
  }, [firebaseUser, canManageMembers]);

  useEffect(() => {
    if (!firebaseUser) return;
    setLoading(true);

    const u1 = onSnapshot(
      collection(db, 'teams'),
      (s) => {
        const list = s.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<Team, 'id'>) }));
        setTeams(list);
        setVTeamId((prev) => prev || list[0]?.id || '');
      },
      () => {}
    );

    const u2 = onSnapshot(
      query(collection(db, 'vacancies'), orderBy('createdAt', 'desc')),
      (s) => setVacancies(s.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<Vacancy, 'id'>) }))),
      () => {}
    );

    const hasGlobalRecruitment =
      capabilities.isPrimaryAdmin ||
      capabilities.permissions.includes('recruitment.manage');
    const scopedTeams = capabilities.teamIds.slice(0, 10);

    const appQuery = hasGlobalRecruitment
      ? collection(db, 'applications')
      : capabilities.canManageRecruitment && scopedTeams.length > 0
        ? query(collection(db, 'applications'), where('teamId', 'in', scopedTeams))
        : query(collection(db, 'applications'), where('applicantUid', '==', firebaseUser.uid));

    const u3 = onSnapshot(
      appQuery,
      (s) => {
        setApplications(
          s.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<Application, 'id'>) }))
        );
        setLoadError('');
        setLoading(false);
      },
      (err) => {
        setLoadError(err.message || 'Não foi possível carregar as candidaturas.');
        setLoading(false);
      }
    );

    let u4 = () => {};
    if (hasGlobalRecruitment) {
      u4 = onSnapshot(
        collection(db, 'applicationNotes'),
        (s) => {
          const map: Record<string, string> = {};
          s.docs.forEach((d) => {
            const data = d.data() as Omit<ApplicationNote, 'id'>;
            map[d.id] = data.notes || '';
          });
          setSavedNotes(map);
        },
        () => {}
      );
    } else if (capabilities.canManageRecruitment && scopedTeams.length > 0) {
      u4 = onSnapshot(
        query(collection(db, 'applicationNotes'), where('teamId', 'in', scopedTeams)),
        (s) => {
          const map: Record<string, string> = {};
          s.docs.forEach((d) => {
            const data = d.data() as Omit<ApplicationNote, 'id'>;
            map[d.id] = data.notes || '';
          });
          setSavedNotes(map);
        },
        () => {}
      );
    } else {
      setSavedNotes({});
    }

    return () => {
      u1();
      u2();
      u3();
      u4();
    };
  }, [
    firebaseUser,
    capabilities.isPrimaryAdmin,
    capabilities.permissions,
    capabilities.canManageRecruitment,
    capabilities.teamIds,
    reloadKey,
  ]);

  const teamNameById = useMemo(() => {
    const map = new Map<string, string>();
    teams.forEach((t) => map.set(t.id, t.name || t.id));
    return map;
  }, [teams]);

  const vacancyById = useMemo(() => {
    const map = new Map<string, Vacancy>();
    vacancies.forEach((v) => map.set(v.id, v));
    return map;
  }, [vacancies]);

  const openVacanciesCount = useMemo(
    () => vacancies.filter((v) => v.status === 'open').length,
    [vacancies]
  );

  const filteredApplications = useMemo(() => {
    return applications.filter((app) => {
      if (filterTeamId !== 'all' && app.teamId !== filterTeamId) return false;
      if (filterVacancyId !== 'all' && app.vacancyId !== filterVacancyId) return false;
      if (filterStage !== 'all' && app.stage !== filterStage) return false;
      return true;
    });
  }, [applications, filterStage, filterTeamId, filterVacancyId]);

  const selectedApp = useMemo(
    () => filteredApplications.find((a) => a.id === selectedAppId) || null,
    [filteredApplications, selectedAppId]
  );

  const openCreateVacancyForm = () => {
    setEditingVacancyId(null);
    setVTeamId(teams[0]?.id || '');
    setVTitle('');
    setVRoleTarget('Jogador Titular');
    setVReqs('');
    setVStatus('open');
    setVacancyFormOpen(true);
    setActiveTab('vacancies');
  };

  const openEditVacancyForm = (v: Vacancy) => {
    setEditingVacancyId(v.id);
    setVTeamId(v.teamId);
    setVTitle(v.title);
    setVRoleTarget(v.roleTarget);
    setVReqs(v.requirements || '');
    setVStatus(v.status === 'open' ? 'open' : 'closed');
    setVacancyFormOpen(true);
    setActiveTab('vacancies');
  };

  const handleSaveVacancy = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!firebaseUser || !vTeamId || !vTitle.trim()) return;
    setErrorMsg('');
    setFeedback('');
    setSavingVacancy(true);
    const teamObj = teams.find((t) => t.id === vTeamId);

    try {
      if (editingVacancyId) {
        await updateDoc(doc(db, 'vacancies', editingVacancyId), {
          teamId: vTeamId,
          teamName: teamObj?.name || vTeamId,
          title: vTitle.trim().slice(0, 80),
          roleTarget: vRoleTarget.trim().slice(0, 40),
          requirements: vReqs.trim().slice(0, 1500),
          status: vStatus,
          updatedAt: serverTimestamp(),
        });
        setFeedback('Vaga atualizada com sucesso.');
      } else {
        await addDoc(collection(db, 'vacancies'), {
          teamId: vTeamId,
          teamName: teamObj?.name || vTeamId,
          title: vTitle.trim().slice(0, 80),
          roleTarget: vRoleTarget.trim().slice(0, 40),
          requirements: vReqs.trim().slice(0, 1500),
          status: vStatus,
          createdBy: firebaseUser.uid,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        setFeedback(
          vStatus === 'open'
            ? 'Vaga criada e publicada no portal público.'
            : 'Vaga salva como encerrada.'
        );
      }
      setVacancyFormOpen(false);
      setEditingVacancyId(null);
      setVTitle('');
      setVReqs('');
    } catch (err) {
      console.error('Erro ao salvar vaga:', err);
      setErrorMsg('Não foi possível salvar a vaga.');
    } finally {
      setSavingVacancy(false);
    }
  };

  const handleToggleVacancyStatus = async (v: Vacancy) => {
    const nextStatus = v.status === 'open' ? 'closed' : 'open';
    setErrorMsg('');
    setFeedback('');
    try {
      await updateDoc(doc(db, 'vacancies', v.id), {
        status: nextStatus,
        updatedAt: serverTimestamp(),
      });
      setFeedback(
        nextStatus === 'open'
          ? `Vaga "${v.title}" publicada no formulário público.`
          : `Vaga "${v.title}" encerrada para novas candidaturas.`
      );
    } catch (err) {
      console.error('Erro ao alterar status da vaga:', err);
      setErrorMsg('Não foi possível alterar o status da vaga.');
    }
  };

  const persistInternalNote = async (app: Application, rawNotes: string) => {
    if (!firebaseUser) return;
    await setDoc(doc(db, 'applicationNotes', app.id), {
      applicationId: app.id,
      teamId: app.teamId,
      notes: rawNotes.slice(0, BLUEPRINT_LIMITS.NOTES_MAX),
      updatedBy: firebaseUser.uid,
      updatedAt: serverTimestamp(),
    });
  };

  const handleSaveNote = async (app: Application) => {
    if (!firebaseUser) return;
    setSavingNoteId(app.id);
    setErrorMsg('');
    try {
      const text = notesDraft[app.id] ?? savedNotes[app.id] ?? '';
      await persistInternalNote(app, text);
      setFeedback(`Nota interna privada salva para ${app.applicantName}.`);
    } catch (err) {
      console.error('Erro ao salvar nota interna:', err);
      setErrorMsg('Não foi possível salvar a nota interna.');
    } finally {
      setSavingNoteId(null);
    }
  };

  const handleMoveStage = async (app: Application, nextStage: ApplicationStage) => {
    setErrorMsg('');
    try {
      await updateDoc(doc(db, 'applications', app.id), {
        stage: nextStage,
        updatedAt: serverTimestamp(),
      });
      if (notesDraft[app.id] !== undefined && notesDraft[app.id] !== (savedNotes[app.id] ?? '')) {
        await persistInternalNote(app, notesDraft[app.id]);
      }
      setFeedback(
        `Candidatura de ${app.applicantName} movida para ${STAGE_LABEL_MAP[nextStage]}.`
      );
    } catch (err) {
      console.error('Erro ao mover candidatura:', err);
      setErrorMsg('Não foi possível mover a candidatura de etapa.');
    }
  };

  const renderTagVerificationLabel = (app: Application) => {
    const status = readTagVerificationStatus(app.answers);
    if (status === 'verified') {
      return (
        <span className="inline-flex items-center gap-1 text-emerald-400 text-[11px] font-medium">
          <CheckCircle2 className="w-3 h-3" /> Verificada
        </span>
      );
    }
    if (status === 'pending_verification') {
      return (
        <span className="inline-flex items-center gap-1 text-amber-300 text-[11px] font-medium">
          <Clock className="w-3 h-3" /> Pendente de verificação
        </span>
      );
    }
    return <span className="text-[11px] text-[#9292A0]">Registro legado</span>;
  };

  const renderApplicationAnswers = (app: Application) => {
    const answers = app.answers || {};
    const entries = Object.entries(answers).filter(
      ([k]) => k !== TAG_VERIFICATION_ANSWER_KEY
    );
    if (entries.length === 0) {
      return <p className="text-xs text-[#9292A0]">Sem respostas adicionais registradas.</p>;
    }

    // Ordena os 6 campos oficiais primeiro e preserva eventuais campos de candidaturas antigas
    const orderedKeys: string[] = [];
    for (const field of RECRUITMENT_FORM_FIELDS) {
      if (answers[field.answerLabel] !== undefined) orderedKeys.push(field.answerLabel);
    }
    for (const [k] of entries) {
      if (!orderedKeys.includes(k)) orderedKeys.push(k);
    }

    return (
      <dl className="space-y-2.5">
        {orderedKeys.map((label) => (
          <div key={label} className="bg-[#0D0D10] border border-white/6 rounded p-3 space-y-1">
            <dt className="text-[11px] font-semibold text-[#A1A1AA]">{label}</dt>
            <dd className="text-xs text-white whitespace-pre-line break-words">
              {answers[label] || '—'}
            </dd>
          </div>
        ))}
      </dl>
    );
  };

  return (
    <div className="space-y-6">
      <AdminPageHeader
        groupLabel="Operação"
        title="Central de Vagas e Formulários"
        description={
          capabilities.canManageRecruitment
            ? 'Gerencie vagas abertas e encerradas, visualize o formulário público oficial e acompanhe candidaturas com notas internas protegidas.'
            : 'Acompanhe em tempo real a etapa das suas candidaturas enviadas.'
        }
        actions={
          <>
            <Link
              to="/recrutamento"
              className="inline-flex items-center gap-1.5 px-3.5 min-h-[44px] sm:min-h-[40px] rounded-md bg-[#15151A] hover:bg-[#202027] border border-white/10 text-xs font-semibold text-[#E4E4E7]"
            >
              <ExternalLink className="w-3.5 h-3.5" />
              Portal público
            </Link>
            {capabilities.canManageRecruitment && (
              <button
                type="button"
                onClick={openCreateVacancyForm}
                className="inline-flex items-center gap-2 px-4 min-h-[44px] sm:min-h-[40px] rounded-md bg-[#DC172B] hover:bg-[#EF3340] text-xs font-semibold text-white transition-colors"
              >
                <Plus className="w-4 h-4" />
                Nova vaga
              </button>
            )}
          </>
        }
      />

      {capabilities.canManageRecruitment && (
        <AdminTabs
          ariaLabel="Central de recrutamento"
          activeTab={activeTab}
          onChange={setActiveTab}
          tabs={[
            { id: 'applications', label: 'Candidaturas', count: applications.length },
            { id: 'vacancies', label: 'Vagas', count: openVacanciesCount },
            { id: 'form_preview', label: 'Formulário Público' },
          ]}
        />
      )}

      <AdminFeedbackBanner tone="success" message={feedback} onDismiss={() => setFeedback('')} />
      <AdminFeedbackBanner tone="error" message={errorMsg} onDismiss={() => setErrorMsg('')} />

      {/* Formulário sob demanda: Criar / Editar Vaga */}
      {vacancyFormOpen && capabilities.canManageRecruitment && (
        <section className="bg-[#15151A] border border-white/12 rounded-lg p-5 space-y-4">
          <div className="flex items-center justify-between gap-3 border-b border-white/8 pb-3">
            <div>
              <h2 className="text-base font-bold text-white">
                {editingVacancyId ? 'Editar vaga' : 'Nova vaga'}
              </h2>
              <p className="text-xs text-[#A1A1AA]">
                Ao publicar, a vaga fica disponível imediatamente com o formulário oficial de 6 campos.
              </p>
            </div>
            <button
              type="button"
              onClick={() => {
                setVacancyFormOpen(false);
                setEditingVacancyId(null);
              }}
              aria-label="Fechar formulário de vaga"
              className="p-2 text-[#A1A1AA] hover:text-white"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <form onSubmit={handleSaveVacancy} className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
              <label className="block space-y-1.5">
                <span className="text-xs font-medium text-[#E4E4E7]">Equipe</span>
                <select
                  value={vTeamId}
                  onChange={(e) => setVTeamId(e.target.value)}
                  className="w-full min-h-[42px] bg-[#0D0D10] border border-white/12 rounded-md px-3 text-xs text-white"
                >
                  {teams.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name}
                    </option>
                  ))}
                </select>
              </label>

              <label className="block space-y-1.5">
                <span className="text-xs font-medium text-[#E4E4E7]">Título da vaga</span>
                <input
                  type="text"
                  required
                  minLength={3}
                  maxLength={80}
                  value={vTitle}
                  onChange={(e) => setVTitle(e.target.value)}
                  placeholder="Ex.: Seletiva Brawl Stars — Elenco Principal"
                  className="w-full min-h-[42px] bg-[#0D0D10] border border-white/12 rounded-md px-3 text-sm text-white"
                />
              </label>

              <label className="block space-y-1.5">
                <span className="text-xs font-medium text-[#E4E4E7]">Função alvo</span>
                <input
                  type="text"
                  required
                  maxLength={40}
                  value={vRoleTarget}
                  onChange={(e) => setVRoleTarget(e.target.value)}
                  placeholder="Ex.: Jogador Titular / Técnico"
                  className="w-full min-h-[42px] bg-[#0D0D10] border border-white/12 rounded-md px-3 text-sm text-white"
                />
              </label>

              <label className="block space-y-1.5">
                <span className="text-xs font-medium text-[#E4E4E7]">Status</span>
                <select
                  value={vStatus}
                  onChange={(e) => setVStatus(e.target.value as 'open' | 'closed')}
                  className="w-full min-h-[42px] bg-[#0D0D10] border border-white/12 rounded-md px-3 text-xs text-white"
                >
                  <option value="open">Publicada (Aberta)</option>
                  <option value="closed">Encerrada</option>
                </select>
              </label>
            </div>

            <label className="block space-y-1.5">
              <span className="text-xs font-medium text-[#E4E4E7]">
                Requisitos e informações da seletiva
              </span>
              <textarea
                rows={3}
                maxLength={1500}
                value={vReqs}
                onChange={(e) => setVReqs(e.target.value)}
                placeholder="Requisitos mínimos, horários de treino e critérios de avaliação..."
                className="w-full bg-[#0D0D10] border border-white/12 rounded-md px-3 py-2 text-sm text-white"
              />
            </label>

            <div className="flex items-center justify-end gap-2.5">
              <button
                type="button"
                onClick={() => {
                  setVacancyFormOpen(false);
                  setEditingVacancyId(null);
                }}
                className="px-4 min-h-[42px] bg-[#202027] text-xs font-medium text-[#A1A1AA] hover:text-white rounded-md"
              >
                Cancelar
              </button>
              <button
                type="submit"
                disabled={savingVacancy}
                className="px-4 min-h-[42px] bg-[#DC172B] hover:bg-[#EF3340] disabled:opacity-50 text-xs font-semibold text-white rounded-md"
              >
                {savingVacancy
                  ? 'Salvando...'
                  : editingVacancyId
                    ? 'Salvar alterações'
                    : 'Publicar vaga'}
              </button>
            </div>
          </form>
        </section>
      )}

      {/* ABA 1: CANDIDATURAS */}
      {(activeTab === 'applications' || !capabilities.canManageRecruitment) && (
        <section className="space-y-4">
          {capabilities.canManageRecruitment && (
            <div className="bg-[#15151A] border border-white/8 rounded-lg p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 flex-1">
                <select
                  aria-label="Filtrar por vaga"
                  value={filterVacancyId}
                  onChange={(e) => setFilterVacancyId(e.target.value)}
                  className="min-h-[40px] bg-[#0D0D10] border border-white/10 rounded-md px-3 text-xs text-white"
                >
                  <option value="all">Todas as vagas</option>
                  {vacancies.map((v) => (
                    <option key={v.id} value={v.id}>
                      {v.title}
                    </option>
                  ))}
                </select>

                <select
                  aria-label="Filtrar por equipe"
                  value={filterTeamId}
                  onChange={(e) => setFilterTeamId(e.target.value)}
                  className="min-h-[40px] bg-[#0D0D10] border border-white/10 rounded-md px-3 text-xs text-white"
                >
                  <option value="all">Todas as equipes</option>
                  {teams.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name}
                    </option>
                  ))}
                </select>

                <select
                  aria-label="Filtrar por etapa"
                  value={filterStage}
                  onChange={(e) => setFilterStage(e.target.value as 'all' | ApplicationStage)}
                  className="min-h-[40px] bg-[#0D0D10] border border-white/10 rounded-md px-3 text-xs text-white"
                >
                  <option value="all">Todas as etapas</option>
                  {STAGES.map((st) => (
                    <option key={st.id} value={st.id}>
                      {st.label}
                    </option>
                  ))}
                </select>
              </div>

              <div className="inline-flex items-center gap-1 p-1 bg-[#0D0D10] border border-white/10 rounded-md self-start lg:self-auto">
                <button
                  type="button"
                  onClick={() => setViewMode('table')}
                  className={`inline-flex items-center gap-1.5 px-3 min-h-[34px] text-xs font-medium rounded ${
                    viewMode === 'table' ? 'bg-[#DC172B] text-white' : 'text-[#A1A1AA]'
                  }`}
                >
                  <Table2 className="w-3.5 h-3.5" /> Lista
                </button>
                <button
                  type="button"
                  onClick={() => setViewMode('kanban')}
                  className={`inline-flex items-center gap-1.5 px-3 min-h-[34px] text-xs font-medium rounded ${
                    viewMode === 'kanban' ? 'bg-[#DC172B] text-white' : 'text-[#A1A1AA]'
                  }`}
                >
                  <Columns3 className="w-3.5 h-3.5" /> Kanban
                </button>
              </div>
            </div>
          )}

          {onboardingTargetApp && canManageMembers && (
            <ApplicationOnboardingPanel
              application={onboardingTargetApp}
              teams={teams}
              isPrimaryAdmin={capabilities.isPrimaryAdmin}
              canScheduleTrainings={canScheduleTrainings}
              onClose={() => setOnboardingTargetApp(null)}
              onCompleted={(record) => {
                setOnboardingsByAppId((prev) => ({
                  ...prev,
                  [record.applicationId]: record,
                }));
                setFeedback(
                  record.mode === 'linked'
                    ? `Conta existente "${record.displayName}" vinculada a partir da candidatura aprovada.`
                    : `Integrante "${record.displayName}" cadastrado com sucesso a partir da candidatura aprovada.`
                );
              }}
            />
          )}

          {loading ? (
            <LoadingSkeleton rows={4} />
          ) : loadError ? (
            <ErrorState
              title="Falha ao carregar candidaturas"
              description={loadError}
              onRetry={() => setReloadKey((k) => k + 1)}
            />
          ) : filteredApplications.length === 0 ? (
            <EmptyState
              title="Nenhuma candidatura encontrada"
              description={
                capabilities.canManageRecruitment
                  ? 'Nenhuma inscrição corresponde aos filtros selecionados.'
                  : 'Acesse o portal público em Recrutamento para enviar uma candidatura.'
              }
            />
          ) : !capabilities.canManageRecruitment || viewMode === 'table' ? (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
              <div
                className={`${
                  selectedApp ? 'lg:col-span-7' : 'lg:col-span-12'
                } bg-[#15151A] border border-white/10 rounded-lg overflow-x-auto`}
              >
                <table className="w-full text-xs">
                  <thead>
                    <tr className="text-[#9292A0] border-b border-white/10">
                      <th className="p-3 text-left">Candidato</th>
                      <th className="p-3 text-left">Brawl Tag</th>
                      <th className="p-3 text-left">Vaga / Equipe</th>
                      <th className="p-3 text-left">Etapa</th>
                      <th className="p-3 text-right">Ações</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/6">
                    {filteredApplications.map((app) => {
                      const vac = vacancyById.get(app.vacancyId);
                      const isSelected = selectedApp?.id === app.id;
                      const onboardingRecord = onboardingsByAppId[app.id];
                      return (
                        <tr
                          key={app.id}
                          className={`align-top ${
                            isSelected ? 'bg-[#202027]' : 'hover:bg-[#1B1B22]/60'
                          }`}
                        >
                          <td className="p-3">
                            <p className="font-semibold text-white">{app.applicantName}</p>
                            <p className="text-[11px] text-[#9292A0]">
                              {formatFirestoreDate(app.createdAt)}
                            </p>
                          </td>
                          <td className="p-3 space-y-0.5">
                            <p className="font-mono-tabular text-white">{app.brawlTag || '—'}</p>
                            {renderTagVerificationLabel(app)}
                          </td>
                          <td className="p-3">
                            <p className="text-[#E4E4E7]">{vac?.title || app.vacancyId}</p>
                            <p className="text-[11px] text-[#9292A0]">
                              {teamNameById.get(app.teamId) || app.teamId}
                            </p>
                          </td>
                          <td className="p-3 space-y-0.5">
                            <p className="text-white font-medium">
                              {STAGE_LABEL_MAP[app.stage] || app.stage}
                            </p>
                            {onboardingRecord && (
                              <p className="text-[11px] text-emerald-400 font-medium">
                                Integrante {onboardingRecord.mode === 'linked' ? 'vinculado' : 'cadastrado'}
                              </p>
                            )}
                          </td>
                          <td className="p-3 text-right">
                            <div className="inline-flex flex-wrap items-center justify-end gap-2">
                              {app.stage === 'aprovada' && canManageMembers && (
                                onboardingRecord ? (
                                  <Link
                                    to={
                                      onboardingRecord.teamId
                                        ? `/painel/organizacao?tab=teams&team=${encodeURIComponent(onboardingRecord.teamId)}`
                                        : '/painel/organizacao?tab=members'
                                    }
                                    className="inline-flex items-center gap-1 px-2.5 min-h-[34px] rounded bg-[#0D0D10] hover:bg-[#202027] border border-emerald-500/35 text-emerald-400 font-semibold"
                                  >
                                    <CheckCircle2 className="w-3.5 h-3.5" />
                                    Ver elenco
                                  </Link>
                                ) : (
                                  <button
                                    type="button"
                                    onClick={() => setOnboardingTargetApp(app)}
                                    className="inline-flex items-center gap-1 px-2.5 min-h-[34px] rounded bg-[#DC172B] hover:bg-[#EF3340] text-white font-semibold"
                                  >
                                    <UserPlus className="w-3.5 h-3.5" />
                                    Cadastrar como integrante
                                  </button>
                                )
                              )}
                              <button
                                type="button"
                                onClick={() =>
                                  setSelectedAppId(isSelected ? null : app.id)
                                }
                                className="inline-flex items-center gap-1 px-2.5 min-h-[34px] rounded bg-[#0D0D10] hover:bg-[#2B2B35] border border-white/10 text-white"
                              >
                                <Eye className="w-3.5 h-3.5" />
                                {isSelected ? 'Fechar' : 'Detalhes'}
                              </button>
                              {capabilities.canManageRecruitment && (
                                <select
                                  aria-label={`Etapa de ${app.applicantName}`}
                                  value={app.stage}
                                  disabled={
                                    app.stage === 'aprovada' || app.stage === 'rejeitada'
                                  }
                                  onChange={(e) =>
                                    void handleMoveStage(app, e.target.value as ApplicationStage)
                                  }
                                  className="min-h-[34px] bg-[#0D0D10] border border-white/12 rounded px-2 text-xs text-white disabled:opacity-50"
                                >
                                  {STAGES.map((st) => (
                                    <option key={st.id} value={st.id}>
                                      {st.label}
                                    </option>
                                  ))}
                                </select>
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              {selectedApp && (
                <aside className="lg:col-span-5 bg-[#15151A] border border-white/12 rounded-lg p-5 space-y-4">
                  <div className="flex items-start justify-between gap-2 border-b border-white/8 pb-3">
                    <div>
                      <h3 className="text-base font-bold text-white">
                        {selectedApp.applicantName}
                      </h3>
                      <p className="text-xs text-[#A1A1AA]">
                        {teamNameById.get(selectedApp.teamId) || selectedApp.teamId} ·{' '}
                        <span className="font-mono-tabular text-white">
                          {selectedApp.brawlTag || 'Sem tag'}
                        </span>
                      </p>
                      <div className="mt-1">{renderTagVerificationLabel(selectedApp)}</div>
                    </div>
                    <button
                      type="button"
                      onClick={() => setSelectedAppId(null)}
                      aria-label="Fechar detalhes"
                      className="p-1 text-[#A1A1AA] hover:text-white"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>

                  <div className="space-y-2">
                    <p className="text-xs font-semibold text-white">Respostas do formulário</p>
                    {renderApplicationAnswers(selectedApp)}
                  </div>

                  {selectedApp.stage === 'aprovada' && canManageMembers && (
                    <div className="pt-3 border-t border-white/8 space-y-2">
                      {onboardingsByAppId[selectedApp.id] ? (
                        <div className="bg-[#0D0D10] border border-emerald-500/35 rounded-md p-3 space-y-2 text-xs">
                          <p className="font-semibold text-emerald-400 flex items-center gap-1.5">
                            <CheckCircle2 className="w-3.5 h-3.5" />
                            Integrante já{' '}
                            {onboardingsByAppId[selectedApp.id].mode === 'linked'
                              ? 'vinculado'
                              : 'cadastrado'}
                          </p>
                          <p className="text-[#A1A1AA]">
                            {onboardingsByAppId[selectedApp.id].displayName}
                            {onboardingsByAppId[selectedApp.id].teamName
                              ? ` · Equipe: ${onboardingsByAppId[selectedApp.id].teamName}`
                              : ''}
                          </p>
                          <Link
                            to={
                              onboardingsByAppId[selectedApp.id].teamId
                                ? `/painel/organizacao?tab=teams&team=${encodeURIComponent(onboardingsByAppId[selectedApp.id].teamId!)}`
                                : '/painel/organizacao?tab=members'
                            }
                            className="inline-flex items-center gap-1.5 text-white hover:underline font-semibold"
                          >
                            Abrir no módulo Equipes e Integrantes
                          </Link>
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setOnboardingTargetApp(selectedApp)}
                          className="w-full inline-flex items-center justify-center gap-2 px-4 min-h-[40px] rounded-md bg-[#DC172B] hover:bg-[#EF3340] text-xs font-semibold text-white"
                        >
                          <UserPlus className="w-4 h-4" />
                          Cadastrar como integrante
                        </button>
                      )}
                    </div>
                  )}

                  {capabilities.canManageRecruitment && (
                    <div className="space-y-2 pt-3 border-t border-white/8">
                      <label className="block text-xs font-semibold text-white">
                        Nota interna privada (invisível ao candidato)
                      </label>
                      <textarea
                        rows={3}
                        maxLength={BLUEPRINT_LIMITS.NOTES_MAX}
                        value={notesDraft[selectedApp.id] ?? savedNotes[selectedApp.id] ?? ''}
                        onChange={(e) =>
                          setNotesDraft((prev) => ({
                            ...prev,
                            [selectedApp.id]: e.target.value,
                          }))
                        }
                        placeholder="Avaliação da comissão técnica ou observações do teste..."
                        className="w-full bg-[#0D0D10] border border-white/12 rounded-md px-3 py-2 text-xs text-white"
                      />
                      <button
                        type="button"
                        disabled={savingNoteId === selectedApp.id}
                        onClick={() => void handleSaveNote(selectedApp)}
                        className="px-4 min-h-[38px] bg-[#202027] hover:bg-[#DC172B] disabled:opacity-50 rounded-md text-xs font-semibold text-white transition-colors"
                      >
                        {savingNoteId === selectedApp.id
                          ? 'Salvando nota...'
                          : 'Salvar nota interna'}
                      </button>
                    </div>
                  )}
                </aside>
              )}
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-5 gap-4">
              {STAGES.map((stage) => {
                const items = filteredApplications.filter((a) => a.stage === stage.id);
                return (
                  <div
                    key={stage.id}
                    className="bg-[#15151A] border border-white/8 rounded-lg p-3 space-y-3"
                  >
                    <div className="flex items-center justify-between border-b border-white/8 pb-2">
                      <h3 className="text-xs font-bold text-white">{stage.label}</h3>
                      <span className="font-mono-tabular text-xs text-[#A1A1AA]">
                        {items.length}
                      </span>
                    </div>
                    <div className="space-y-2.5">
                      {items.map((app) => (
                        <div
                          key={app.id}
                          className="bg-[#0D0D10] border border-white/8 rounded p-3 space-y-2"
                        >
                          <p className="text-xs font-bold text-white">{app.applicantName}</p>
                          <p className="text-[11px] font-mono-tabular text-[#A1A1AA]">
                            {app.brawlTag || 'Sem tag'} ·{' '}
                            {teamNameById.get(app.teamId) || app.teamId}
                          </p>
                          <div>{renderTagVerificationLabel(app)}</div>
                          <textarea
                            rows={2}
                            maxLength={BLUEPRINT_LIMITS.NOTES_MAX}
                            value={notesDraft[app.id] ?? savedNotes[app.id] ?? ''}
                            onChange={(e) =>
                              setNotesDraft((prev) => ({ ...prev, [app.id]: e.target.value }))
                            }
                            placeholder="Nota interna privada..."
                            className="w-full bg-[#15151A] border border-white/10 rounded px-2 py-1 text-[11px] text-white"
                          />
                          <button
                            type="button"
                            disabled={savingNoteId === app.id}
                            onClick={() => void handleSaveNote(app)}
                            className="w-full min-h-[32px] px-2 py-1 bg-[#202027] hover:bg-[#2B2B35] border border-white/10 disabled:opacity-50 rounded text-[11px] font-medium text-white"
                          >
                            {savingNoteId === app.id ? 'Salvando...' : 'Salvar nota'}
                          </button>
                          {app.stage === 'aprovada' && canManageMembers && (
                            onboardingsByAppId[app.id] ? (
                              <Link
                                to={
                                  onboardingsByAppId[app.id].teamId
                                    ? `/painel/organizacao?tab=teams&team=${encodeURIComponent(onboardingsByAppId[app.id].teamId!)}`
                                    : '/painel/organizacao?tab=members'
                                }
                                className="w-full inline-flex items-center justify-center gap-1 min-h-[34px] px-2 py-1 bg-[#15151A] border border-emerald-500/35 rounded text-[11px] font-semibold text-emerald-400"
                              >
                                <CheckCircle2 className="w-3 h-3" />
                                Integrante vinculado
                              </Link>
                            ) : (
                              <button
                                type="button"
                                onClick={() => setOnboardingTargetApp(app)}
                                className="w-full inline-flex items-center justify-center gap-1 min-h-[34px] px-2 py-1 bg-[#DC172B] hover:bg-[#EF3340] rounded text-[11px] font-semibold text-white"
                              >
                                <UserPlus className="w-3 h-3" />
                                Cadastrar como integrante
                              </button>
                            )
                          )}
                          {app.stage !== 'aprovada' && app.stage !== 'rejeitada' && (
                            <select
                              value={app.stage}
                              onChange={(e) =>
                                void handleMoveStage(app, e.target.value as ApplicationStage)
                              }
                              className="w-full min-h-[34px] bg-[#15151A] border border-white/12 rounded px-2 text-[11px] text-white"
                            >
                              {STAGES.map((st) => (
                                <option key={st.id} value={st.id}>
                                  {st.label}
                                </option>
                              ))}
                            </select>
                          )}
                        </div>
                      ))}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      )}

      {/* ABA 2: VAGAS */}
      {activeTab === 'vacancies' && capabilities.canManageRecruitment && (
        <section className="space-y-4">
          {vacancies.length === 0 ? (
            <EmptyState
              title="Nenhuma vaga cadastrada"
              description="Crie uma vaga para publicar seletivas no portal público da NXF."
              action={
                <button
                  type="button"
                  onClick={openCreateVacancyForm}
                  className="inline-flex items-center gap-2 px-4 min-h-[40px] bg-[#DC172B] hover:bg-[#EF3340] text-xs font-semibold text-white rounded-md"
                >
                  <Plus className="w-4 h-4" />
                  Nova vaga
                </button>
              }
            />
          ) : (
            <div className="bg-[#15151A] border border-white/8 rounded-lg divide-y divide-white/8">
              {vacancies.map((v) => {
                const appCount = applications.filter((a) => a.vacancyId === v.id).length;
                return (
                  <div
                    key={v.id}
                    className="p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4"
                  >
                    <div className="space-y-1 min-w-0">
                      <div className="flex flex-wrap items-center gap-2 text-xs">
                        <span
                          className={
                            v.status === 'open'
                              ? 'text-emerald-400 font-semibold'
                              : 'text-[#71717A] font-medium'
                          }
                        >
                          {v.status === 'open' ? 'Publicada' : 'Encerrada'}
                        </span>
                        <span className="text-[#71717A]">·</span>
                        <span className="text-[#E4E4E7]">{v.teamName}</span>
                        <span className="text-[#71717A]">·</span>
                        <span className="text-[#A1A1AA]">{v.roleTarget}</span>
                        <span className="text-[#71717A]">·</span>
                        <span className="font-mono-tabular text-[#A1A1AA]">
                          {appCount} inscrição(ões)
                        </span>
                      </div>
                      <h3 className="text-base font-bold text-white">{v.title}</h3>
                      {v.requirements && (
                        <p className="text-xs text-[#A1A1AA] line-clamp-2">{v.requirements}</p>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={() => openEditVacancyForm(v)}
                        className="inline-flex items-center gap-1.5 px-3 min-h-[38px] rounded-md bg-[#202027] hover:bg-[#2B2B35] text-xs font-semibold text-white"
                      >
                        <Pencil className="w-3.5 h-3.5" />
                        Editar
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleToggleVacancyStatus(v)}
                        className="px-3 min-h-[38px] rounded-md bg-[#0D0D10] hover:bg-[#202027] border border-white/10 text-xs font-semibold text-[#E4E4E7]"
                      >
                        {v.status === 'open' ? 'Encerrar vaga' : 'Publicar novamente'}
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      )}

      {/* ABA 3: PRÉVIA DO FORMULÁRIO PÚBLICO OFICIAL */}
      {activeTab === 'form_preview' && capabilities.canManageRecruitment && (
        <section className="bg-[#15151A] border border-white/8 rounded-lg p-5 sm:p-6 space-y-5 max-w-2xl">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-white/8 pb-4">
            <div>
              <h2 className="font-display text-xl font-bold text-white">
                Formulário Público Oficial (6 campos obrigatórios)
              </h2>
              <p className="text-xs text-[#A1A1AA]">
                Prévia exata da ordem e validações apresentadas aos candidatos em /recrutamento.
              </p>
            </div>
            <Link
              to="/recrutamento"
              className="self-start sm:self-auto inline-flex items-center gap-1.5 px-3.5 min-h-[38px] rounded-md bg-[#202027] hover:bg-[#DC172B] text-xs font-semibold text-white transition-colors shrink-0"
            >
              Abrir página pública
              <ExternalLink className="w-3.5 h-3.5" />
            </Link>
          </div>

          <ol className="space-y-3">
            {RECRUITMENT_FORM_FIELDS.map((field, index) => (
              <li
                key={field.key}
                className="bg-[#0D0D10] border border-white/8 rounded-md p-3.5 space-y-1"
              >
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="font-semibold text-white">
                    {index + 1}. {field.answerLabel}
                  </span>
                  <span className="text-[#EF3340] text-[11px] font-medium">Obrigatório</span>
                </div>
                <p className="text-xs text-[#71717A]">{field.placeholder}</p>
              </li>
            ))}
          </ol>

          <p className="text-xs text-[#A1A1AA] border-t border-white/8 pt-3 leading-relaxed">
            O formato da Tag do Brawl Stars é validado no cliente e no servidor mesmo quando a API da Supercell está indisponível; nesses casos, a candidatura é salva normalmente com status{' '}
            <strong className="text-white">Pendente de verificação</strong>. E-mails e respostas ficam restritos ao próprio candidato e aos cargos autorizados de recrutamento.
          </p>
        </section>
      )}
    </div>
  );
}
