import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import {
  ArrowRight,
  Ban,
  CalendarClock,
  Check,
  CheckCircle2,
  Clock,
  Plus,
  RotateCcw,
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
  Timestamp,
  updateDoc,
  where,
} from 'firebase/firestore';
import { db } from '../../lib/firebase';
import { useAuth } from '../../context/AuthContext';
import { formatFirestoreDate } from '../../lib/permissions';
import { isDuplicateTrainingCandidate } from '../../lib/competitiveHelpers';
import { EmptyState, ErrorState, LoadingSkeleton } from '../../components/common/StateViews';
import {
  AdminFeedbackBanner,
  AdminPageHeader,
} from '../../components/common/AdminUi';
import type { Attendance, Team, TeamMembership, Training } from '../../types/nxf';

const PLAYER_STATUS_LABELS: Record<Attendance['playerStatus'], string> = {
  pending: 'Pendente',
  confirmed: 'Confirmado',
  declined: 'Ausência justificada',
};

const COACH_STATUS_LABELS: Record<Attendance['coachVerifiedStatus'], string> = {
  unmarked: 'Não registrado',
  present: 'Presente',
  absent: 'Falta',
  justified: 'Justificada',
};

const TRAINING_STATUS_LABELS: Record<Training['status'], string> = {
  scheduled: 'Agendado',
  completed: 'Concluído',
  cancelled: 'Cancelado',
};

function toMillis(ts: unknown): number {
  if (!ts) return 0;
  if (typeof ts === 'number') return ts;
  if (ts instanceof Date) return ts.getTime();
  if (
    typeof ts === 'object' &&
    'toMillis' in ts &&
    typeof (ts as { toMillis: unknown }).toMillis === 'function'
  ) {
    return (ts as { toMillis: () => number }).toMillis();
  }
  if (
    typeof ts === 'object' &&
    'seconds' in ts &&
    typeof (ts as { seconds: unknown }).seconds === 'number'
  ) {
    return (ts as { seconds: number }).seconds * 1000;
  }
  return 0;
}

export function TrainingsPage() {
  const { firebaseUser, publicProfile, userDoc, capabilities } = useAuth();
  const [searchParams, setSearchParams] = useSearchParams();
  const [teams, setTeams] = useState<Team[]>([]);
  const [memberships, setMemberships] = useState<TeamMembership[]>([]);
  const [trainings, setTrainings] = useState<Training[]>([]);
  const [attendanceMap, setAttendanceMap] = useState<Record<string, Attendance[]>>({});
  const [loading, setLoading] = useState(true);

  const [filterTeamId, setFilterTeamId] = useState('all');
  const [showScheduleForm, setShowScheduleForm] = useState(false);
  const [focusedTrainingId, setFocusedTrainingId] = useState<string | null>(null);
  const [createdTrainingBanner, setCreatedTrainingBanner] = useState<{
    id: string;
    teamId: string;
    teamName: string;
    title: string;
  } | null>(null);
  const [duplicateTrainingId, setDuplicateTrainingId] = useState<string | null>(null);
  const appliedQueryPrefillRef = useRef(false);

  // Formulário: Agendar treino (equipe, data, horário, duração, título e objetivo)
  const [teamId, setTeamId] = useState('');
  const [title, setTitle] = useState('');
  const [objectives, setObjectives] = useState('');
  const [datePart, setDatePart] = useState('');
  const [timePart, setTimePart] = useState('20:00');
  const [durationMinutes, setDurationMinutes] = useState(90);
  const [scheduling, setScheduling] = useState(false);

  // Estado de justificativa, ciclo de vida e feedback isolado por treino
  const [justificationByTraining, setJustificationByTraining] = useState<Record<string, string>>({});
  const [savingTrainingId, setSavingTrainingId] = useState<string | null>(null);
  const [updatingStatusId, setUpdatingStatusId] = useState<string | null>(null);
  const [saveStatusByTraining, setSaveStatusByTraining] = useState<
    Record<string, { status: 'saved' | 'error'; message: string }>
  >({});
  const [loadError, setLoadError] = useState('');
  const [reloadKey, setReloadKey] = useState(0);
  const [feedback, setFeedback] = useState('');
  const [errorMsg, setErrorMsg] = useState('');

  const canManageTrainings =
    capabilities.isPrimaryAdmin ||
    capabilities.permissions.includes('teams.manage') ||
    capabilities.permissions.includes('trainings.manage') ||
    capabilities.isManager ||
    capabilities.isCoach;

  const canListAllTrainings =
    capabilities.isAnyAdmin ||
    capabilities.permissions.includes('teams.manage') ||
    capabilities.permissions.includes('trainings.manage');

  // 1) Carrega equipes e vínculos ativos (para o próprio membro e/ou elencos sob gestão)
  useEffect(() => {
    if (!firebaseUser) return;

    const u1 = onSnapshot(
      collection(db, 'teams'),
      (s) => {
        const list = s.docs
          .map((d) => ({ id: d.id, ...(d.data() as Omit<Team, 'id'>) }))
          .filter((t) => t.active !== false);
        setTeams(list);
        setTeamId((prev) => prev || list[0]?.id || '');
      },
      () => {}
    );

    const membershipQuery = canManageTrainings
      ? query(collection(db, 'teamMemberships'), where('status', '==', 'active'))
      : query(
          collection(db, 'teamMemberships'),
          where('uid', '==', firebaseUser.uid),
          where('status', '==', 'active')
        );

    const u4 = onSnapshot(
      membershipQuery,
      (s) =>
        setMemberships(
          s.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<TeamMembership, 'id'>) }))
        ),
      () => {}
    );

    return () => {
      u1();
      u4();
    };
  }, [firebaseUser, canManageTrainings, reloadKey]);

  // Combina capabilities.teamIds + vínculos ativos em teamMemberships para o usuário atual
  const effectiveTeamIds = useMemo(() => {
    const ids = new Set<string>(capabilities.teamIds);
    if (firebaseUser) {
      memberships.forEach((m) => {
        if (m.uid === firebaseUser.uid && m.status === 'active') {
          ids.add(m.teamId);
        }
      });
    }
    return Array.from(ids);
  }, [capabilities.teamIds, firebaseUser, memberships]);

  const effectiveTeamIdsKey = effectiveTeamIds.join(',');

  // 2) Carrega treinos e lista de presença conforme escopo efetivo
  useEffect(() => {
    if (!firebaseUser) return;
    setLoading(true);
    setLoadError('');

    const scopedTeamIds = effectiveTeamIds.slice(0, 10);
    let u2 = () => {};
    if (canListAllTrainings) {
      u2 = onSnapshot(
        query(collection(db, 'trainings'), orderBy('scheduledAt', 'desc')),
        (s) => {
          setTrainings(s.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<Training, 'id'>) })));
          setLoading(false);
        },
        () => {
          setLoadError('Não foi possível carregar a agenda de treinos no momento.');
          setLoading(false);
        }
      );
    } else if (scopedTeamIds.length > 0) {
      u2 = onSnapshot(
        query(
          collection(db, 'trainings'),
          where('teamId', 'in', scopedTeamIds),
          orderBy('scheduledAt', 'desc')
        ),
        (s) => {
          setTrainings(s.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<Training, 'id'>) })));
          setLoading(false);
        },
        () => {
          setLoadError('Não foi possível consultar os treinos da sua equipe.');
          setLoading(false);
        }
      );
    } else {
      setTrainings([]);
      setLoading(false);
    }

    const attQuery = canListAllTrainings
      ? collection(db, 'attendance')
      : (capabilities.isManager || capabilities.isCoach) && scopedTeamIds.length > 0
        ? query(collection(db, 'attendance'), where('teamId', 'in', scopedTeamIds))
        : query(collection(db, 'attendance'), where('uid', '==', firebaseUser.uid));

    const u3 = onSnapshot(
      attQuery,
      (s) => {
        const grouped: Record<string, Attendance[]> = {};
        s.docs.forEach((d) => {
          const item = { id: d.id, ...(d.data() as Omit<Attendance, 'id'>) };
          if (!grouped[item.trainingId]) grouped[item.trainingId] = [];
          grouped[item.trainingId].push(item);
        });
        setAttendanceMap(grouped);
      },
      () => {}
    );

    return () => {
      u2();
      u3();
    };
  }, [
    firebaseUser,
    canListAllTrainings,
    capabilities.isManager,
    capabilities.isCoach,
    effectiveTeamIdsKey,
    reloadKey,
  ]);

  // Equipes onde o usuário atua especificamente como gestor ou técnico
  const managedTeamIds = useMemo(() => {
    if (canListAllTrainings) return new Set(teams.map((t) => t.id));
    const explicit = new Set(
      memberships
        .filter(
          (m) =>
            m.uid === firebaseUser?.uid &&
            m.status === 'active' &&
            (m.roleInTeam === 'manager' || m.roleInTeam === 'coach')
        )
        .map((m) => m.teamId)
    );
    if (explicit.size > 0) return explicit;
    return new Set(effectiveTeamIds);
  }, [canListAllTrainings, effectiveTeamIds, firebaseUser?.uid, memberships, teams]);

  // Equipes permitidas no seletor de agendamento
  const schedulableTeams = useMemo(() => {
    if (canListAllTrainings) return teams;
    return teams.filter((t) => managedTeamIds.has(t.id));
  }, [canListAllTrainings, managedTeamIds, teams]);

  // Equipes visíveis nos botões de filtro
  const visibleFilterTeams = useMemo(() => {
    if (canListAllTrainings) return teams;
    const set = new Set(effectiveTeamIds);
    return teams.filter((t) => set.has(t.id));
  }, [canListAllTrainings, effectiveTeamIds, teams]);

  useEffect(() => {
    if (schedulableTeams.length > 0 && !schedulableTeams.some((t) => t.id === teamId)) {
      setTeamId(schedulableTeams[0].id);
    }
  }, [schedulableTeams, teamId]);

  // Suporte a deep-link: ?team=<id>&schedule=1 (do elenco/Central do Clube) e ?training=<id>
  useEffect(() => {
    const paramTraining = searchParams.get('training');
    if (paramTraining) {
      setFocusedTrainingId(paramTraining);
    }

    const paramTeam = searchParams.get('team');
    const paramSchedule = searchParams.get('schedule');

    if (paramTeam && teams.some((t) => t.id === paramTeam)) {
      if (paramSchedule === '1' && canManageTrainings && !appliedQueryPrefillRef.current) {
        if (schedulableTeams.some((t) => t.id === paramTeam)) {
          setTeamId(paramTeam);
          setShowScheduleForm(true);
          appliedQueryPrefillRef.current = true;
        }
      } else if (!paramSchedule && !paramTraining) {
        setFilterTeamId(paramTeam);
      }
    }
  }, [canManageTrainings, schedulableTeams, searchParams, teams]);

  // Rola suavemente até a sessão focada quando carregada
  useEffect(() => {
    if (!focusedTrainingId || loading) return;
    const el = document.getElementById(`training-card-${focusedTrainingId}`);
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }, [focusedTrainingId, loading, trainings.length]);

  const rosterByTeamId = useMemo(() => {
    const map = new Map<string, TeamMembership[]>();
    memberships.forEach((m) => {
      if (m.status !== 'active') return;
      const list = map.get(m.teamId) || [];
      list.push(m);
      map.set(m.teamId, list);
    });
    return map;
  }, [memberships]);

  const filteredTrainings = useMemo(() => {
    if (filterTeamId === 'all') return trainings;
    return trainings.filter((tr) => tr.teamId === filterTeamId);
  }, [filterTeamId, trainings]);

  const { upcomingTrainings, pastTrainings } = useMemo(() => {
    const now = Date.now() - 2 * 3600 * 1000; // tolerância de 2h para sessão em andamento
    const upcoming: Training[] = [];
    const past: Training[] = [];
    for (const tr of filteredTrainings) {
      const ms = toMillis(tr.scheduledAt);
      if (ms >= now && tr.status !== 'completed' && tr.status !== 'cancelled') {
        upcoming.push(tr);
      } else {
        past.push(tr);
      }
    }
    upcoming.sort((a, b) => toMillis(a.scheduledAt) - toMillis(b.scheduledAt));
    past.sort((a, b) => toMillis(b.scheduledAt) - toMillis(a.scheduledAt));
    return { upcomingTrainings: upcoming, pastTrainings: past };
  }, [filteredTrainings]);

  const focusTrainingSession = (id: string) => {
    setFilterTeamId('all');
    setFocusedTrainingId(id);
    setSearchParams({ training: id }, { replace: true });
    setTimeout(() => {
      const el = document.getElementById(`training-card-${id}`);
      if (el) el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }, 80);
  };

  const handleScheduleTraining = async (e: React.FormEvent) => {
    e.preventDefault();
    if (scheduling || !firebaseUser || !teamId || !title.trim() || !datePart || !timePart) return;
    setErrorMsg('');
    setFeedback('');
    setDuplicateTrainingId(null);

    const combined = new Date(`${datePart}T${timePart}`);
    if (Number.isNaN(combined.getTime())) {
      setErrorMsg('Informe uma data e horário válidos para a sessão.');
      return;
    }

    const dupCheck = isDuplicateTrainingCandidate(
      trainings.map((tr) => ({
        id: tr.id,
        teamId: tr.teamId,
        title: tr.title,
        scheduledAtMs: toMillis(tr.scheduledAt),
        status: tr.status,
      })),
      {
        teamId,
        title: title.trim(),
        scheduledAtMs: combined.getTime(),
      }
    );

    if (dupCheck.duplicate && dupCheck.existingId) {
      setDuplicateTrainingId(dupCheck.existingId);
      setErrorMsg(
        'Já existe um treino agendado com o mesmo título e horário para esta equipe. Abra a sessão existente para evitar duplicidade.'
      );
      return;
    }

    const teamObj = teams.find((t) => t.id === teamId);
    const cleanTitle = title.trim().slice(0, 100);
    setScheduling(true);
    try {
      const createdRef = await addDoc(collection(db, 'trainings'), {
        teamId,
        teamName: teamObj?.name || teamId,
        title: cleanTitle,
        objectives: objectives.trim().slice(0, 1500),
        scheduledAt: Timestamp.fromDate(combined),
        durationMinutes: Math.max(15, Math.min(360, Number(durationMinutes) || 90)),
        status: 'scheduled',
        createdBy: firebaseUser.uid,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      setTitle('');
      setObjectives('');
      setDatePart('');
      setTimePart('20:00');
      setShowScheduleForm(false);
      setFilterTeamId('all');
      setFocusedTrainingId(createdRef.id);
      setCreatedTrainingBanner({
        id: createdRef.id,
        teamId,
        teamName: teamObj?.name || teamId,
        title: cleanTitle,
      });
      setSearchParams({ training: createdRef.id }, { replace: true });
      setFeedback(`Treino "${cleanTitle}" agendado para ${teamObj?.name || teamId}.`);
    } catch (err) {
      console.error('Erro ao agendar treinamento:', err);
      setErrorMsg('Não foi possível agendar o treinamento. Verifique suas permissões na equipe.');
    } finally {
      setScheduling(false);
    }
  };

  const handleUpdateTrainingStatus = async (
    training: Training,
    nextStatus: Training['status']
  ) => {
    if (!firebaseUser || updatingStatusId === training.id) return;
    setUpdatingStatusId(training.id);
    setErrorMsg('');
    setFeedback('');
    try {
      await updateDoc(doc(db, 'trainings', training.id), {
        status: nextStatus,
        updatedAt: serverTimestamp(),
      });
      setFeedback(
        `Sessão "${training.title}" atualizada para ${TRAINING_STATUS_LABELS[nextStatus]}.`
      );
    } catch (err) {
      console.error('Erro ao atualizar status do treino:', err);
      setErrorMsg(
        'Não foi possível atualizar o status desta sessão. Verifique suas permissões na equipe.'
      );
    } finally {
      setUpdatingStatusId(null);
    }
  };

  const handlePlayerConfirmation = async (
    training: Training,
    status: 'confirmed' | 'declined'
  ) => {
    if (!firebaseUser || savingTrainingId === training.id || training.status !== 'scheduled') {
      return;
    }
    setErrorMsg('');
    setSavingTrainingId(training.id);
    setSaveStatusByTraining((prev) => {
      const next = { ...prev };
      delete next[training.id];
      return next;
    });

    const docId = `${training.id}_${firebaseUser.uid}`;
    const existingAtt = (attendanceMap[training.id] || []).find(
      (a) => a.uid === firebaseUser.uid
    );
    const cleanNick = (publicProfile?.nickname || userDoc?.displayName || 'Jogador').slice(0, 32);
    const rawJust = justificationByTraining[training.id] || '';
    const cleanJustification = status === 'declined' ? rawJust.trim().slice(0, 400) : '';

    try {
      if (existingAtt) {
        await updateDoc(doc(db, 'attendance', docId), {
          nickname: cleanNick,
          playerStatus: status,
          justification: cleanJustification,
          updatedAt: serverTimestamp(),
        });
      } else {
        await setDoc(doc(db, 'attendance', docId), {
          trainingId: training.id,
          teamId: training.teamId,
          uid: firebaseUser.uid,
          nickname: cleanNick,
          playerStatus: status,
          justification: cleanJustification,
          coachVerifiedStatus: 'unmarked',
          updatedAt: serverTimestamp(),
        });
      }
      const savedMsg =
        status === 'confirmed'
          ? 'Presença confirmada e salva.'
          : 'Ausência justificada salva.';
      setJustificationByTraining((prev) => ({ ...prev, [training.id]: '' }));
      setSaveStatusByTraining((prev) => ({
        ...prev,
        [training.id]: { status: 'saved', message: savedMsg },
      }));
      setFeedback(
        status === 'confirmed'
          ? `Presença confirmada para "${training.title}".`
          : `Ausência justificada registrada para "${training.title}".`
      );
    } catch (err) {
      console.error('Erro ao registrar resposta de presença:', err);
      const failMsg =
        'Falha ao salvar sua resposta de presença. Verifique sua conexão ou vínculo na equipe e tente novamente.';
      setSaveStatusByTraining((prev) => ({
        ...prev,
        [training.id]: { status: 'error', message: failMsg },
      }));
      setErrorMsg(failMsg);
    } finally {
      setSavingTrainingId(null);
    }
  };

  const handleCoachMarkAttendance = async (
    training: Training,
    entry: {
      uid: string;
      nickname: string;
      existingDocId?: string;
    },
    status: 'present' | 'absent' | 'justified'
  ) => {
    if (!firebaseUser) return;
    setErrorMsg('');
    const docId = entry.existingDocId || `${training.id}_${entry.uid}`;
    const cleanNick = (entry.nickname || entry.uid).slice(0, 32);
    try {
      if (entry.existingDocId) {
        await updateDoc(doc(db, 'attendance', docId), {
          coachVerifiedStatus: status,
          verifiedBy: firebaseUser.uid,
          updatedAt: serverTimestamp(),
        });
      } else {
        await setDoc(doc(db, 'attendance', docId), {
          trainingId: training.id,
          teamId: training.teamId,
          uid: entry.uid,
          nickname: cleanNick,
          playerStatus: 'pending',
          justification: '',
          coachVerifiedStatus: status,
          verifiedBy: firebaseUser.uid,
          updatedAt: serverTimestamp(),
        });
      }
      setFeedback(
        `Presença de ${cleanNick} marcada como ${COACH_STATUS_LABELS[status]}.`
      );
    } catch (err) {
      console.error('Erro ao atualizar chamada do técnico:', err);
      setErrorMsg('Não foi possível atualizar a chamada do técnico.');
    }
  };

  const renderTrainingCard = (tr: Training, isUpcoming: boolean) => {
    const list = attendanceMap[tr.id] || [];
    const canCoachThisTraining = canManageTrainings && managedTeamIds.has(tr.teamId);
    const myAttendance = firebaseUser
      ? list.find((a) => a.uid === firebaseUser.uid)
      : undefined;
    const confirmedCount = list.filter((a) => a.playerStatus === 'confirmed').length;
    const declinedCount = list.filter((a) => a.playerStatus === 'declined').length;
    const verifiedPresentCount = list.filter(
      (a) => a.coachVerifiedStatus === 'present'
    ).length;
    const isSessionClosed = tr.status === 'completed' || tr.status === 'cancelled';

    const mergedAttendanceRows: Array<{
      key: string;
      uid: string;
      nickname: string;
      playerStatus: Attendance['playerStatus'];
      coachVerifiedStatus: Attendance['coachVerifiedStatus'];
      justification?: string;
      existingDocId?: string;
    }> = list.map((att) => ({
      key: att.id,
      uid: att.uid,
      nickname: att.nickname || att.uid,
      playerStatus: att.playerStatus,
      coachVerifiedStatus: att.coachVerifiedStatus,
      justification: att.justification,
      existingDocId: att.id,
    }));

    if (canCoachThisTraining) {
      const seenUids = new Set(list.map((a) => a.uid));
      const roster = rosterByTeamId.get(tr.teamId) || [];
      roster.forEach((member) => {
        if (!seenUids.has(member.uid)) {
          seenUids.add(member.uid);
          mergedAttendanceRows.push({
            key: `roster_${tr.id}_${member.uid}`,
            uid: member.uid,
            nickname: member.nickname || member.uid,
            playerStatus: 'pending',
            coachVerifiedStatus: 'unmarked',
          });
        }
      });
    }

    const isFocused = focusedTrainingId === tr.id;
    const canEditSessionStatus =
      canCoachThisTraining && (capabilities.isPrimaryAdmin || tr.status !== 'completed');

    return (
      <article
        key={tr.id}
        id={`training-card-${tr.id}`}
        className={`bg-[#15151A] border rounded-lg p-5 space-y-4 transition-colors ${
          isFocused
            ? 'border-[#DC172B] ring-1 ring-[#DC172B]/35'
            : isUpcoming
              ? 'border-white/12'
              : 'border-white/8 opacity-90'
        }`}
      >
        <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-4">
          <div className="space-y-1.5 min-w-0">
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <span className="font-semibold text-[#EF3340]">{tr.teamName || tr.teamId}</span>
              <span className="text-[#9292A0]">·</span>
              <span className="font-mono-tabular text-[#E4E4E7]">
                {formatFirestoreDate(tr.scheduledAt)}
              </span>
              {tr.durationMinutes ? (
                <>
                  <span className="text-[#9292A0]">·</span>
                  <span className="inline-flex items-center gap-1 text-[#B4B4C0] font-mono-tabular">
                    <Clock className="w-3 h-3" /> {tr.durationMinutes} min
                  </span>
                </>
              ) : null}
              <span className="text-[#9292A0]">·</span>
              <span
                className={`font-semibold ${
                  tr.status === 'completed'
                    ? 'text-emerald-400'
                    : tr.status === 'cancelled'
                      ? 'text-[#9292A0]'
                      : 'text-[#D4D4D8]'
                }`}
              >
                {TRAINING_STATUS_LABELS[tr.status] || tr.status}
              </span>
            </div>

            <h3 className="text-lg font-bold text-white leading-snug">{tr.title}</h3>

            {tr.objectives && (
              <p className="text-xs text-[#B4B4C0] leading-relaxed whitespace-pre-line">
                {tr.objectives}
              </p>
            )}

            <p className="text-xs font-mono-tabular text-[#9292A0]">
              {confirmedCount} confirmado(s) · {declinedCount} ausente(s)
              {verifiedPresentCount > 0 ? ` · ${verifiedPresentCount} presente(s) na chamada` : ''}
            </p>

            <p className="text-xs text-[#E4E4E7]">
              Sua resposta registrada:{' '}
              <strong
                className={
                  myAttendance?.playerStatus === 'confirmed'
                    ? 'text-emerald-400'
                    : myAttendance?.playerStatus === 'declined'
                      ? 'text-amber-400'
                      : 'text-white'
                }
              >
                {myAttendance
                  ? PLAYER_STATUS_LABELS[myAttendance.playerStatus]
                  : isSessionClosed
                    ? 'Sem resposta registrada'
                    : 'Aguardando confirmação'}
              </strong>
              {myAttendance && myAttendance.coachVerifiedStatus !== 'unmarked' && (
                <span className="text-[#B4B4C0]">
                  {' '}
                  · Chamada técnica: {COACH_STATUS_LABELS[myAttendance.coachVerifiedStatus]}
                </span>
              )}
              {myAttendance?.justification && (
                <span className="block text-xs text-[#9292A0] mt-0.5">
                  Justificativa registrada: &quot;{myAttendance.justification}&quot;
                </span>
              )}
            </p>

            {saveStatusByTraining[tr.id] && (
              <p
                role="status"
                className={`text-xs font-medium ${
                  saveStatusByTraining[tr.id].status === 'saved'
                    ? 'text-emerald-400'
                    : 'text-[#EF3340]'
                }`}
              >
                {saveStatusByTraining[tr.id].message}
              </p>
            )}
          </div>

          <div className="flex flex-col gap-2.5 shrink-0 w-full lg:w-auto lg:items-end">
            {!isSessionClosed && (
              <div className="flex flex-col sm:flex-row sm:items-center gap-2 w-full lg:w-auto">
                <input
                  type="text"
                  value={justificationByTraining[tr.id] || ''}
                  onChange={(e) =>
                    setJustificationByTraining((prev) => ({
                      ...prev,
                      [tr.id]: e.target.value,
                    }))
                  }
                  placeholder="Justificativa (se ausente)"
                  className="min-h-[44px] sm:min-h-[40px] w-full sm:w-52 bg-[#0D0D10] border border-white/14 rounded-md px-3 text-xs text-white placeholder:text-[#9292A0] focus:border-[#DC172B] focus:outline-none"
                />
                <div className="grid grid-cols-2 sm:flex items-center gap-2">
                  <button
                    type="button"
                    disabled={savingTrainingId === tr.id}
                    onClick={() => void handlePlayerConfirmation(tr, 'confirmed')}
                    className={`inline-flex items-center justify-center gap-1.5 px-3 min-h-[44px] sm:min-h-[40px] border text-xs font-semibold rounded-md transition-colors disabled:opacity-50 ${
                      myAttendance?.playerStatus === 'confirmed'
                        ? 'bg-emerald-600/25 border-emerald-500/50 text-emerald-200'
                        : 'bg-[#202027] hover:bg-emerald-600/80 border-white/12 text-white'
                    }`}
                  >
                    <Check className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                    <span>
                      {savingTrainingId === tr.id
                        ? 'Salvando...'
                        : myAttendance?.playerStatus === 'confirmed'
                          ? 'Confirmado'
                          : 'Confirmar'}
                    </span>
                  </button>
                  <button
                    type="button"
                    disabled={savingTrainingId === tr.id}
                    onClick={() => void handlePlayerConfirmation(tr, 'declined')}
                    className={`inline-flex items-center justify-center gap-1.5 px-3 min-h-[44px] sm:min-h-[40px] border text-xs font-medium rounded-md transition-colors disabled:opacity-50 ${
                      myAttendance?.playerStatus === 'declined'
                        ? 'bg-amber-600/20 border-amber-500/50 text-amber-200'
                        : 'bg-[#202027] hover:bg-[#2B2B35] border-white/12 text-[#B4B4C0] hover:text-white'
                    }`}
                  >
                    <X className="w-3.5 h-3.5 shrink-0" />
                    <span>Ausência</span>
                  </button>
                </div>
              </div>
            )}

            {canEditSessionStatus && (
              <div className="flex flex-wrap items-center gap-1.5">
                {tr.status === 'scheduled' && (
                  <>
                    <button
                      type="button"
                      disabled={updatingStatusId === tr.id}
                      onClick={() => void handleUpdateTrainingStatus(tr, 'completed')}
                      className="inline-flex items-center gap-1.5 px-3 min-h-[34px] rounded-md bg-[#202027] hover:bg-emerald-700/70 border border-white/10 text-xs font-medium text-[#E4E4E7] hover:text-white disabled:opacity-50 transition-colors"
                    >
                      <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" />
                      Concluir sessão
                    </button>
                    <button
                      type="button"
                      disabled={updatingStatusId === tr.id}
                      onClick={() => void handleUpdateTrainingStatus(tr, 'cancelled')}
                      className="inline-flex items-center gap-1.5 px-3 min-h-[34px] rounded-md bg-[#202027] hover:bg-[#DC172B]/70 border border-white/10 text-xs font-medium text-[#B4B4C0] hover:text-white disabled:opacity-50 transition-colors"
                    >
                      <Ban className="w-3.5 h-3.5" />
                      Cancelar sessão
                    </button>
                  </>
                )}
                {tr.status === 'cancelled' && (
                  <button
                    type="button"
                    disabled={updatingStatusId === tr.id}
                    onClick={() => void handleUpdateTrainingStatus(tr, 'scheduled')}
                    className="inline-flex items-center gap-1.5 px-3 min-h-[34px] rounded-md bg-[#202027] hover:bg-[#2B2B35] border border-white/12 text-xs font-medium text-white disabled:opacity-50"
                  >
                    <RotateCcw className="w-3.5 h-3.5 text-[#EF3340]" />
                    Reagendar sessão
                  </button>
                )}
                {tr.status === 'completed' && capabilities.isPrimaryAdmin && (
                  <button
                    type="button"
                    disabled={updatingStatusId === tr.id}
                    onClick={() => void handleUpdateTrainingStatus(tr, 'scheduled')}
                    className="inline-flex items-center gap-1.5 px-3 min-h-[34px] rounded-md bg-[#202027] hover:bg-[#2B2B35] border border-white/12 text-xs font-medium text-white disabled:opacity-50"
                  >
                    <RotateCcw className="w-3.5 h-3.5 text-[#EF3340]" />
                    Reabrir sessão
                  </button>
                )}
              </div>
            )}
          </div>
        </div>

        {mergedAttendanceRows.length > 0 && (
          <div className="border-t border-white/10 pt-3.5 space-y-2">
            <p className="text-xs font-semibold text-[#B4B4C0]">
              Lista de presença ({mergedAttendanceRows.length})
            </p>
            <div className="space-y-1.5">
              {mergedAttendanceRows.map((att) => (
                <div
                  key={att.key}
                  className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs bg-[#0D0D10] border border-white/8 rounded-md px-3.5 py-2.5"
                >
                  <div className="space-y-0.5">
                    <span className="font-semibold text-white">{att.nickname}</span>
                    <span className="text-[#B4B4C0]">
                      {' '}
                      · Jogador: {PLAYER_STATUS_LABELS[att.playerStatus]} · Técnico:{' '}
                      <strong className="text-[#E4E4E7]">
                        {COACH_STATUS_LABELS[att.coachVerifiedStatus]}
                      </strong>
                    </span>
                    {att.justification && (
                      <p className="text-xs text-[#9292A0]">
                        Justificativa: &quot;{att.justification}&quot;
                      </p>
                    )}
                  </div>
                  {canCoachThisTraining && (
                    <div className="flex items-center gap-1.5 shrink-0">
                      {(['present', 'absent', 'justified'] as const).map((st) => (
                        <button
                          key={st}
                          type="button"
                          onClick={() =>
                            void handleCoachMarkAttendance(
                              tr,
                              {
                                uid: att.uid,
                                nickname: att.nickname,
                                existingDocId: att.existingDocId,
                              },
                              st
                            )
                          }
                          className={`px-2.5 min-h-[34px] rounded text-xs font-medium transition-colors ${
                            att.coachVerifiedStatus === st
                              ? 'bg-[#DC172B] text-white'
                              : 'bg-[#202027] hover:bg-[#2B2B35] text-[#E4E4E7]'
                          }`}
                        >
                          {COACH_STATUS_LABELS[st]}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              ))}
            </div>
          </div>
        )}
      </article>
    );
  };

  return (
    <div className="space-y-6">
      <AdminPageHeader
        groupLabel="Operação"
        title="Agenda de Treinos"
        description="Consulte as próximas sessões por equipe, confirme sua participação e registre a chamada técnica real."
        actions={
          canManageTrainings && schedulableTeams.length > 0 ? (
            <button
              type="button"
              onClick={() => setShowScheduleForm((prev) => !prev)}
              className="inline-flex items-center gap-2 px-4 min-h-[44px] sm:min-h-[40px] rounded-md bg-[#DC172B] hover:bg-[#EF3340] text-xs font-semibold text-white transition-colors"
            >
              <Plus className="w-4 h-4" />
              Agendar treino
            </button>
          ) : null
        }
      />

      <AdminFeedbackBanner tone="success" message={feedback} onDismiss={() => setFeedback('')} />
      <AdminFeedbackBanner tone="error" message={errorMsg} onDismiss={() => setErrorMsg('')} />

      {duplicateTrainingId && (
        <div className="bg-[#15151A] border border-amber-500/45 rounded-lg p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs">
          <p className="text-[#E4E4E7]">
            Sessão equivalente já registrada para esta equipe. Abra o treino existente para revisar confirmações ou ajustar a chamada.
          </p>
          <button
            type="button"
            onClick={() => {
              focusTrainingSession(duplicateTrainingId);
              setDuplicateTrainingId(null);
              setShowScheduleForm(false);
            }}
            className="inline-flex items-center gap-1.5 px-3.5 min-h-[38px] rounded-md bg-[#202027] hover:bg-[#DC172B] text-white font-semibold shrink-0"
          >
            Abrir sessão existente
            <ArrowRight className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {createdTrainingBanner && (
        <div className="bg-[#15151A] border border-emerald-500/45 rounded-lg p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs">
          <div className="space-y-0.5">
            <p className="font-semibold text-white">
              Sessão agendada: {createdTrainingBanner.title}
            </p>
            <p className="text-[#B4B4C0]">
              Equipe: {createdTrainingBanner.teamName} · Confirmações do elenco e chamada técnica já disponíveis abaixo.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => focusTrainingSession(createdTrainingBanner.id)}
              className="inline-flex items-center gap-1.5 px-3.5 min-h-[38px] rounded-md bg-[#DC172B] hover:bg-[#EF3340] text-white font-semibold"
            >
              Ver sessão agendada
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
            <Link
              to={`/painel/organizacao?tab=teams&team=${encodeURIComponent(createdTrainingBanner.teamId)}`}
              className="inline-flex items-center gap-1.5 px-3 min-h-[38px] rounded-md bg-[#202027] hover:bg-[#2B2B35] border border-white/12 text-[#E4E4E7] font-medium"
            >
              Voltar ao elenco
            </Link>
            <button
              type="button"
              onClick={() => setCreatedTrainingBanner(null)}
              aria-label="Fechar atalho da sessão"
              className="p-1.5 text-[#B4B4C0] hover:text-white"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>
      )}

      {/* Formulário sob demanda: Agendar treino */}
      {showScheduleForm && canManageTrainings && schedulableTeams.length > 0 && (
        <section className="bg-[#15151A] border border-white/12 rounded-lg p-5 space-y-4">
          <div className="flex items-center justify-between gap-3 border-b border-white/10 pb-3">
            <div className="flex items-center gap-2">
              <CalendarClock className="w-4 h-4 text-[#EF3340]" />
              <h2 className="text-base font-bold text-white">Agendar treino</h2>
            </div>
            <button
              type="button"
              onClick={() => setShowScheduleForm(false)}
              aria-label="Fechar formulário de agendamento"
              className="p-2 text-[#B4B4C0] hover:text-white rounded-md hover:bg-white/5"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <form onSubmit={handleScheduleTraining} className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
              <label className="block space-y-1.5">
                <span className="text-xs font-medium text-[#E4E4E7]">Equipe</span>
                <select
                  value={teamId}
                  onChange={(e) => setTeamId(e.target.value)}
                  className="w-full min-h-[42px] bg-[#0D0D10] border border-white/14 rounded-md px-3 text-xs text-white"
                >
                  {schedulableTeams.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name}
                    </option>
                  ))}
                </select>
              </label>

              <label className="block space-y-1.5">
                <span className="text-xs font-medium text-[#E4E4E7]">Data</span>
                <input
                  type="date"
                  required
                  value={datePart}
                  onChange={(e) => setDatePart(e.target.value)}
                  className="w-full min-h-[42px] bg-[#0D0D10] border border-white/14 rounded-md px-3 text-xs font-mono-tabular text-white"
                />
              </label>

              <label className="block space-y-1.5">
                <span className="text-xs font-medium text-[#E4E4E7]">Horário</span>
                <input
                  type="time"
                  required
                  value={timePart}
                  onChange={(e) => setTimePart(e.target.value)}
                  className="w-full min-h-[42px] bg-[#0D0D10] border border-white/14 rounded-md px-3 text-xs font-mono-tabular text-white"
                />
              </label>

              <label className="block space-y-1.5">
                <span className="text-xs font-medium text-[#E4E4E7]">Duração (min)</span>
                <input
                  type="number"
                  min={15}
                  max={360}
                  step={15}
                  value={durationMinutes}
                  onChange={(e) => setDurationMinutes(Number(e.target.value))}
                  className="w-full min-h-[42px] bg-[#0D0D10] border border-white/14 rounded-md px-3 text-xs font-mono-tabular text-white"
                />
              </label>
            </div>

            <label className="block space-y-1.5">
              <span className="text-xs font-medium text-[#E4E4E7]">Título da sessão</span>
              <input
                type="text"
                required
                minLength={3}
                maxLength={100}
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="Ex.: Scrim MD5 — Zona Estratégica e Draft"
                className="w-full min-h-[42px] bg-[#0D0D10] border border-white/14 rounded-md px-3 text-sm text-white placeholder:text-[#9292A0]"
              />
            </label>

            <label className="block space-y-1.5">
              <span className="text-xs font-medium text-[#E4E4E7]">Objetivo do treino</span>
              <textarea
                rows={2}
                maxLength={1500}
                value={objectives}
                onChange={(e) => setObjectives(e.target.value)}
                placeholder="Mapas priorizados, composições de teste e metas da sessão..."
                className="w-full bg-[#0D0D10] border border-white/14 rounded-md px-3 py-2 text-sm text-white placeholder:text-[#9292A0]"
              />
            </label>

            <div className="flex items-center justify-end gap-2.5">
              <button
                type="button"
                onClick={() => setShowScheduleForm(false)}
                className="px-4 min-h-[42px] bg-[#202027] hover:bg-[#2B2B35] border border-white/10 text-xs font-medium text-[#E4E4E7] rounded-md"
              >
                Cancelar
              </button>
              <button
                type="submit"
                disabled={scheduling}
                className="px-4 min-h-[42px] bg-[#DC172B] hover:bg-[#EF3340] disabled:opacity-50 text-xs font-semibold text-white rounded-md"
              >
                {scheduling ? 'Agendando...' : 'Salvar agendamento'}
              </button>
            </div>
          </form>
        </section>
      )}

      {/* Filtro rápido por equipe (restrito às equipes visíveis pelo usuário) */}
      {visibleFilterTeams.length > 1 && (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => setFilterTeamId('all')}
              className={`px-3.5 min-h-[38px] rounded-md text-xs font-medium transition-colors ${
                filterTeamId === 'all'
                  ? 'bg-[#DC172B] text-white'
                  : 'bg-[#15151A] text-[#B4B4C0] border border-white/10 hover:text-white'
              }`}
            >
              Todas as equipes
            </button>
            {visibleFilterTeams.map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => setFilterTeamId(t.id)}
                className={`px-3.5 min-h-[38px] rounded-md text-xs font-medium transition-colors ${
                  filterTeamId === t.id
                    ? 'bg-[#DC172B] text-white'
                    : 'bg-[#15151A] text-[#B4B4C0] border border-white/10 hover:text-white'
                }`}
              >
                {t.name}
              </button>
            ))}
          </div>
          <span className="text-xs font-mono-tabular text-[#9292A0]">
            {upcomingTrainings.length} próximo(s) · {pastTrainings.length} anterior(es)
          </span>
        </div>
      )}

      {loadError ? (
        <ErrorState
          title="Falha ao consultar agenda de treinos"
          description={loadError}
          onRetry={() => setReloadKey((k) => k + 1)}
        />
      ) : loading ? (
        <LoadingSkeleton rows={3} />
      ) : !canListAllTrainings && effectiveTeamIds.length === 0 ? (
        <EmptyState
          title="Você ainda não está vinculado a uma equipe"
          description="Os treinos e confirmações de presença são organizados por equipe. Assim que a gerência ou administração vincular sua conta a um elenco ativo, sua agenda aparecerá aqui."
          action={
            <Link
              to="/painel/perfil"
              className="inline-flex items-center gap-1.5 px-4 min-h-[42px] bg-[#202027] hover:bg-[#DC172B] text-xs font-semibold text-white rounded-md transition-colors"
            >
              <span>Ver meu perfil</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </Link>
          }
        />
      ) : filteredTrainings.length === 0 ? (
        <EmptyState
          title="Nenhum treino agendado"
          description="Quando novas sessões forem marcadas para sua equipe, elas aparecerão aqui para confirmação de presença."
          action={
            canManageTrainings && schedulableTeams.length > 0 ? (
              <button
                type="button"
                onClick={() => setShowScheduleForm(true)}
                className="inline-flex items-center gap-2 px-4 min-h-[42px] bg-[#DC172B] hover:bg-[#EF3340] text-xs font-semibold text-white rounded-md"
              >
                <Plus className="w-4 h-4" />
                Agendar treino
              </button>
            ) : undefined
          }
        />
      ) : (
        <div className="space-y-8">
          <section className="space-y-3">
            <h2 className="font-display text-xl font-bold text-white">
              Próximas sessões ({upcomingTrainings.length})
            </h2>
            {upcomingTrainings.length === 0 ? (
              <div className="bg-[#15151A] border border-white/10 rounded-lg p-5 text-xs text-[#B4B4C0]">
                Nenhuma sessão futura agendada no filtro atual.
              </div>
            ) : (
              <div className="space-y-3">
                {upcomingTrainings.map((tr) => renderTrainingCard(tr, true))}
              </div>
            )}
          </section>

          {pastTrainings.length > 0 && (
            <section className="space-y-3">
              <h2 className="font-display text-lg font-bold text-[#B4B4C0]">
                Sessões anteriores e encerradas ({pastTrainings.length})
              </h2>
              <div className="space-y-3">
                {pastTrainings.map((tr) => renderTrainingCard(tr, false))}
              </div>
            </section>
          )}
        </div>
      )}
    </div>
  );
}
