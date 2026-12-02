'use client';

import React, { useState, useMemo } from 'react';
import { useRouter } from 'next/navigation';
import {
  User,
  Settings as SettingsIcon,
  CheckCircle2,
  ExternalLink,
  ShieldCheck,
  Dumbbell,
  Clock,
  RefreshCw,
  Footprints,
  Heart,
  Timer,
  Activity,
  AlertCircle,
  Calendar,
  Sparkles,
  Check,
  Flame,
  LogOut,
  Save,
  Link2,
  Users,
  UserPlus,
  KeyRound,
  Mail,
} from 'lucide-react';
import { useToast } from '@/app/components/ToastProvider';
import HealthDisclaimer from '@/app/components/HealthDisclaimer';

interface RunningProfileInfo {
  id?: string;
  primaryObjective?: string | null;
  currentPace5kSec?: number | null;
  currentPace10kSec?: number | null;
  currentPaceHalfSec?: number | null;
  weeklyVolumeKm?: number | null;
  maxHeartRate?: number | null;
  restingHeartRate?: number | null;
  primaryTerrain?: string | null;
  targetPaceSec?: number | null;
  targetDistanceKm?: number | null;
  availableDays?: unknown;
  weeklyRunsTarget?: number | null;
  hrZones?: unknown;
}

interface ManagedUserInfo {
  id: string;
  email: string;
  name: string | null;
  role: 'owner' | 'member';
  isActive: boolean;
  createdAt?: string;
}

interface SettingsClientProps {
  athleteProfile: {
    displayName?: string | null;
    trainingAgeYears?: number | null;
    sessionDurationMin?: number;
    athleteContext?: string | null;
    availableEquipment?: unknown;
    movementRestrictions?: unknown;
    availableDays?: unknown;
    weeklyWorkoutsTarget?: number | null;
    bodyWeightKg?: number | null;
    heightCm?: number | null;
    birthDate?: string | null;
    biologicalSex?: string | null;
    bodyFatPercent?: number | null;
    metabolicTrackerUrl?: string | null;
  } | null;
  runningProfile?: RunningProfileInfo | null;
  stravaConnected: boolean;
  stravaLastSync?: string | null;
  athleteStravaId?: number | null;
  stravaScope?: string | null;
  stravaClientConfigured?: boolean;
  currentUser?: {
    id: string;
    email: string;
    name: string | null;
    role: 'owner' | 'member';
  };
  initialUsers?: ManagedUserInfo[];
}

function formatPaceSec(paceSec?: number | null): string {
  if (!paceSec || isNaN(paceSec)) return '--:--';
  const min = Math.floor(paceSec / 60);
  const sec = Math.round(paceSec % 60);
  return `${min}:${sec.toString().padStart(2, '0')} /km`;
}

function parseDaysToIndices(raw: unknown, defaultDays: number[] = [0, 1, 2, 4, 5]): number[] {
  if (Array.isArray(raw)) {
    const res: number[] = [];
    for (const item of raw) {
      if (typeof item === 'number' && item >= 0 && item <= 6) {
        res.push(item);
      } else if (typeof item === 'string') {
        const lower = item.toLowerCase();
        if (lower.startsWith('seg') || lower.startsWith('mon') || lower === '0') res.push(0);
        else if (lower.startsWith('ter') || lower.startsWith('tue') || lower === '1') res.push(1);
        else if (lower.startsWith('qua') || lower.startsWith('wed') || lower === '2') res.push(2);
        else if (lower.startsWith('qui') || lower.startsWith('thu') || lower === '3') res.push(3);
        else if (lower.startsWith('sex') || lower.startsWith('fri') || lower === '4') res.push(4);
        else if (lower.startsWith('sab') || lower.startsWith('sáb') || lower.startsWith('sat') || lower === '5') res.push(5);
        else if (lower.startsWith('dom') || lower.startsWith('sun') || lower === '6') res.push(6);
      }
    }
    if (res.length > 0) return Array.from(new Set(res)).sort((a, b) => a - b);
  }
  return defaultDays;
}

const CANONICAL_DAYS = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'] as const;

const WEEK_DAYS = [
  { id: 0, short: 'Seg', name: 'Segunda-feira' },
  { id: 1, short: 'Ter', name: 'Terça-feira' },
  { id: 2, short: 'Qua', name: 'Quarta-feira' },
  { id: 3, short: 'Qui', name: 'Quinta-feira' },
  { id: 4, short: 'Sex', name: 'Sexta-feira' },
  { id: 5, short: 'Sáb', name: 'Sábado' },
  { id: 6, short: 'Dom', name: 'Domingo' },
];

const TARGET_WORKOUT_OPTIONS = [2, 3, 4, 5, 6];
const RUNNING_TARGET_OPTIONS = [2, 3, 4, 5];

const EQUIPMENT_OPTIONS = [
  { id: 'barbell', label: 'Barra Livre' },
  { id: 'dumbbells', label: 'Halteres' },
  { id: 'cables', label: 'Polias / Cabos' },
  { id: 'machines', label: 'Máquinas' },
  { id: 'bodyweight', label: 'Peso Corporal' },
];

const OBJECTIVE_LABELS: Record<string, string> = {
  improve_5k_pace: 'Melhorar Pace nos 5K',
  complete_10k: 'Completar 10K com Consistência',
  half_marathon_prep: 'Preparação para Meia Maratona (21K)',
  general_endurance: 'Condicionamento Aeróbico Geral',
};

const TERRAIN_LABELS: Record<string, string> = {
  treadmill: 'Esteira',
  road_flat: 'Asfalto / Plano',
  trail: 'Trilha / Terra',
  mixed: 'Misto (Rua + Esteira)',
};

export default function SettingsClient({
  athleteProfile,
  runningProfile,
  stravaConnected,
  stravaLastSync: initialLastSync,
  athleteStravaId,
  stravaScope,
  stravaClientConfigured = false,
  currentUser,
  initialUsers = [],
}: SettingsClientProps) {
  const router = useRouter();
  const { success, error: toastError, info } = useToast();
  const [isSyncing, setIsSyncing] = useState(false);
  const [lastSync, setLastSync] = useState<string | null>(initialLastSync ?? null);

  // Account & Multi-user management state
  const [accountEmail, setAccountEmail] = useState(currentUser?.email || '');
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [isSavingAccount, setIsSavingAccount] = useState(false);

  const [managedUsers, setManagedUsers] = useState<ManagedUserInfo[]>(initialUsers);
  const [newUserName, setNewUserName] = useState('');
  const [newUserEmail, setNewUserEmail] = useState('');
  const [newUserPassword, setNewUserPassword] = useState('');
  const [isCreatingUser, setIsCreatingUser] = useState(false);
  const [resetPasswordTargetId, setResetPasswordTargetId] = useState<string | null>(null);
  const [resetPasswordValue, setResetPasswordValue] = useState('');
  const [updatingUserId, setUpdatingUserId] = useState<string | null>(null);

  // Editable Athlete Profile & Equipment state
  const [displayName, setDisplayName] = useState<string>(athleteProfile?.displayName || '');
  const [trainingAgeYears, setTrainingAgeYears] = useState<string>(
    athleteProfile?.trainingAgeYears != null ? String(athleteProfile.trainingAgeYears) : ''
  );
  const [sessionDurationMin, setSessionDurationMin] = useState<string>(
    athleteProfile?.sessionDurationMin != null ? String(athleteProfile.sessionDurationMin) : '60'
  );
  const [selectedEquipment, setSelectedEquipment] = useState<string[]>(() => {
    const raw = athleteProfile?.availableEquipment;
    if (Array.isArray(raw) && raw.length > 0) {
      return raw.map((item) => String(item).trim()).filter(Boolean);
    }
    return ['barbell', 'dumbbells', 'cables', 'machines', 'bodyweight'];
  });
  const [movementRestrictionsText, setMovementRestrictionsText] = useState<string>(() => {
    const raw = athleteProfile?.movementRestrictions;
    if (Array.isArray(raw)) {
      return raw.map((item) => String(item).trim()).filter(Boolean).join(', ');
    }
    return typeof raw === 'string' ? raw : '';
  });
  const [athleteContext, setAthleteContext] = useState<string>(athleteProfile?.athleteContext || '');
  const [isSavingProfile, setIsSavingProfile] = useState(false);
  const [metabolicTrackerUrl, setMetabolicTrackerUrl] = useState<string>(
    athleteProfile?.metabolicTrackerUrl || ''
  );
  const [isSavingMetabolicUrl, setIsSavingMetabolicUrl] = useState(false);

  // Available days & workout target state
  const initialDays = useMemo(() => {
    return parseDaysToIndices(athleteProfile?.availableDays);
  }, [athleteProfile?.availableDays]);

  const [selectedDays, setSelectedDays] = useState<number[]>(initialDays);
  const [weeklyTarget, setWeeklyTarget] = useState<number>(athleteProfile?.weeklyWorkoutsTarget ?? 3);
  const [isSavingSchedule, setIsSavingSchedule] = useState(false);

  // Anthropometrics & Metabolism state
  const [bodyWeight, setBodyWeight] = useState<string>(
    athleteProfile?.bodyWeightKg != null ? String(athleteProfile.bodyWeightKg) : '75.0'
  );
  const [heightCm, setHeightCm] = useState<string>(
    athleteProfile?.heightCm != null ? String(athleteProfile.heightCm) : '178'
  );
  const [birthDate, setBirthDate] = useState<string>(
    athleteProfile?.birthDate || '1995-06-15'
  );
  const [biologicalSex, setBiologicalSex] = useState<string>(
    athleteProfile?.biologicalSex || 'male'
  );
  const [bodyFat, setBodyFat] = useState<string>(
    athleteProfile?.bodyFatPercent != null ? String(athleteProfile.bodyFatPercent) : ''
  );
  const [isSavingPhysical, setIsSavingPhysical] = useState(false);

  // Metabolic Tracker integration state
  const [isTestingMetabolic, setIsTestingMetabolic] = useState(false);
  const [isReconcilingMetabolic, setIsReconcilingMetabolic] = useState(false);
  const [metabolicStatus, setMetabolicStatus] = useState<'unknown' | 'connected' | 'unpaired' | 'offline'>('unknown');
  const [metabolicReconcileResult, setMetabolicReconcileResult] = useState<string | null>(null);

  const handleTestMetabolicConnection = async () => {
    setIsTestingMetabolic(true);
    info('Testando conexão com Meu Rastreador Metabólico...', 'Integração');
    try {
      const res = await fetch('/api/integrations/metabolic', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'test_connection' }),
      });
      const data = await res.json();
      if (data.status === 'connected') {
        setMetabolicStatus('connected');
        success('Conexão estabelecida com sucesso com o Rastreador Metabólico!', 'Conectado');
      } else if (data.status === 'user_not_found' || data.statusCode === 404) {
        setMetabolicStatus('unpaired');
        toastError(
          `Servidor conectado, mas o e-mail ${data.userEmail || accountEmail || 'desta conta'} ainda não está cadastrado/ativo no Meu Rastreador Metabólico.`,
          'Usuário Não Pareado (404)'
        );
      } else if (data.status === 'unauthorized' || data.statusCode === 401) {
        setMetabolicStatus('offline');
        toastError(
          'Acesso negado (401). Verifique se ECOSYSTEM_SYNC_SECRET / APP_PASSWORD coincidem e faça um Redeploy no Vercel do Rastreador.',
          'Não Autorizado (401)'
        );
      } else {
        setMetabolicStatus('offline');
        toastError('Não foi possível conectar. Verifique se o app irmão está rodando.', 'Offline');
      }
    } catch {
      setMetabolicStatus('offline');
      toastError('Erro de rede ao testar conexão com o Rastreador.', 'Erro');
    } finally {
      setIsTestingMetabolic(false);
    }
  };

  const handleReconcileMetabolic = async () => {
    setIsReconcilingMetabolic(true);
    info('Sincronizando treinos e nutrição dos últimos 14 dias...', 'Sincronização');
    try {
      const res = await fetch('/api/integrations/metabolic', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'reconcile' }),
      });
      const data = await res.json();
      if (data.success && data.result) {
        const { syncedDaysCount, nutritionDaysImported, errors = [], errorCode } = data.result;
        const isUserNotFound =
          errorCode === 'USER_NOT_FOUND' ||
          errors.some((e: string) => e.includes('USER_NOT_FOUND') || e.includes('não cadastrado'));
        if (isUserNotFound) {
          setMetabolicStatus('unpaired');
          toastError(
            `Cadastre e conclua o setup do e-mail ${accountEmail || 'desta conta'} no Meu Rastreador Metabólico antes de sincronizar.`,
            'Pareamento Pendente (404)'
          );
          setMetabolicReconcileResult(
            `⚠️ Pareamento pendente: cadastre ${accountEmail || 'o mesmo e-mail'} no Rastreador Metabólico.`
          );
        } else if (errors.length > 0 && syncedDaysCount === 0 && nutritionDaysImported === 0) {
          setMetabolicStatus('offline');
          const has401 = errorCode === 'UNAUTHORIZED' || errors.some((e: string) => e.includes('401'));
          toastError(
            has401
              ? 'Sincronização recusada (HTTP 401). Faça Redeploy no Vercel do Rastreador ou alinhe ECOSYSTEM_SYNC_SECRET.'
              : `Falha na sincronização: ${errors[0]}`,
            has401 ? 'Erro de Autenticação (401)' : 'Falha na Sincronização'
          );
          setMetabolicReconcileResult(`⚠️ Erro: ${errors[0]}`);
        } else {
          setMetabolicStatus('connected');
          success(
            `Sincronização concluída: ${syncedDaysCount} treinos enviados, ${nutritionDaysImported} dias de nutrição importados!`,
            'Sincronizado'
          );
          setMetabolicReconcileResult(
            `${syncedDaysCount} treinos enviados • ${nutritionDaysImported} dias de nutrição importados`
          );
        }
      } else {
        toastError('Falha durante a reconciliação com o Rastreador.', 'Erro');
      }
    } catch {
      toastError('Erro de rede ao sincronizar ecossistema.', 'Erro');
    } finally {
      setIsReconcilingMetabolic(false);
    }
  };

  // Estimated Basal Metabolic Rate (Mifflin-St Jeor)
  const estimatedBmr = useMemo(() => {
    const w = parseFloat(bodyWeight);
    const h = parseInt(heightCm, 10);
    if (!w || !h) return null;
    let age = 30;
    if (birthDate) {
      const [by, bm, bd] = birthDate.split('-').map(Number);
      const now = new Date();
      const currentYear = now.getFullYear();
      if (!isNaN(by) && by >= 1920 && by <= currentYear) {
        let computedAge = currentYear - by;
        if (!isNaN(bm) && !isNaN(bd)) {
          const mDiff = (now.getMonth() + 1) - bm;
          if (mDiff < 0 || (mDiff === 0 && now.getDate() < bd)) {
            computedAge--;
          }
        }
        age = Math.max(16, computedAge);
      }
    }
    // Mifflin-St Jeor
    if (biologicalSex === 'female') {
      return Math.round(10 * w + 6.25 * h - 5 * age - 161);
    }
    return Math.round(10 * w + 6.25 * h - 5 * age + 5);
  }, [bodyWeight, heightCm, birthDate, biologicalSex]);

  const handleSavePhysicalData = async () => {
    setIsSavingPhysical(true);
    info('Salvando dados antropométricos e metabólicos...', 'Perfil Físico');
    try {
      const res = await fetch('/api/setup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          bodyWeightKg: bodyWeight ? parseFloat(bodyWeight) : null,
          heightCm: heightCm ? parseInt(heightCm, 10) : null,
          birthDate: birthDate || null,
          biologicalSex: biologicalSex || null,
          bodyFatPercent: bodyFat ? parseFloat(bodyFat) : null,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        toastError(data.error || 'Falha ao salvar dados físicos.');
        return;
      }
      success('Dados antropométricos e metabólicos salvos com sucesso!', 'Metabolismo Atualizado');
      router.refresh();
    } catch (err) {
      console.error(err);
      toastError('Erro ao salvar dados físicos.');
    } finally {
      setIsSavingPhysical(false);
    }
  };

  const handleToggleEquipment = (eqId: string) => {
    setSelectedEquipment((prev) => {
      if (prev.includes(eqId)) {
        if (prev.length <= 1) return prev;
        return prev.filter((item) => item !== eqId);
      }
      return [...prev, eqId];
    });
  };

  const handleSaveProfile = async () => {
    setIsSavingProfile(true);
    info('Salvando perfil de treino e equipamentos...', 'Perfil do Atleta');
    try {
      const res = await fetch('/api/setup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          displayName: displayName.trim() || null,
          trainingAgeYears: trainingAgeYears.trim() !== '' ? Number(trainingAgeYears) : null,
          sessionDurationMin: sessionDurationMin.trim() !== '' ? Number(sessionDurationMin) : 60,
          availableEquipment: selectedEquipment,
          movementRestrictions: movementRestrictionsText.trim() || null,
          athleteContext: athleteContext.trim() || null,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        toastError(data.error || 'Falha ao salvar perfil do atleta.');
        return;
      }
      success('Perfil de hipertrofia e segurança atualizado com sucesso!', 'Perfil Salvo');
      router.refresh();
    } catch (err) {
      console.error(err);
      toastError('Erro de rede ao salvar perfil do atleta.');
    } finally {
      setIsSavingProfile(false);
    }
  };

  const handleSaveMetabolicUrl = async () => {
    setIsSavingMetabolicUrl(true);
    try {
      const res = await fetch('/api/setup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          metabolicTrackerUrl: metabolicTrackerUrl.trim() || null,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        toastError(data.error || 'URL do Rastreador Metabólico inválida.');
        return;
      }
      setMetabolicTrackerUrl(data.profile?.metabolicTrackerUrl || '');
      success('URL do Rastreador Metabólico atualizada!', 'Integração Salva');
      router.refresh();
    } catch {
      toastError('Erro ao salvar URL do Rastreador Metabólico.');
    } finally {
      setIsSavingMetabolicUrl(false);
    }
  };

  const handleToggleDay = (dayId: number) => {
    setSelectedDays((prev) => {
      if (prev.includes(dayId)) {
        if (prev.length <= 1) return prev; // Keep at least 1 day
        return prev.filter((d) => d !== dayId);
      } else {
        return [...prev, dayId].sort((a, b) => a - b);
      }
    });
  };

  const handleSaveSchedule = async () => {
    if (selectedDays.length === 0) {
      toastError('Selecione pelo menos 1 dia disponível na semana.');
      return;
    }
    setIsSavingSchedule(true);
    info('Salvando preferências e rebalanceando calendário...', 'Agendador Inteligente');
    try {
      const res = await fetch('/api/setup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          availableDays: selectedDays,
          weeklyWorkoutsTarget: weeklyTarget,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        toastError(data.error || 'Falha ao salvar configurações.');
        return;
      }

      const rebalancedCount = data.rebalance?.rebalancedCount ?? 0;
      success(
        `Meta de ${weeklyTarget} treinos em ${selectedDays.length} dias salva com sucesso! (${rebalancedCount} treinos reorganizados na semana).`,
        'Calendário Rebalanceado'
      );
      window.dispatchEvent(new CustomEvent('calendar-refresh'));
      router.refresh();
    } catch (err) {
      console.error(err);
      toastError('Erro ao salvar preferências de treino.');
    } finally {
      setIsSavingSchedule(false);
    }
  };

  // Running available days & weekly target state
  const initialRunningDays = useMemo(() => {
    return parseDaysToIndices(runningProfile?.availableDays, [1, 3, 5]); // Default: Ter, Qui, Sáb (3 dias)
  }, [runningProfile?.availableDays]);

  const [selectedRunningDays, setSelectedRunningDays] = useState<number[]>(initialRunningDays);
  const [runningWeeklyTarget, setRunningWeeklyTarget] = useState<number>(
    runningProfile?.weeklyRunsTarget ?? 3
  );
  const [isSavingRunningSchedule, setIsSavingRunningSchedule] = useState(false);

  const handleToggleRunningDay = (dayId: number) => {
    setSelectedRunningDays((prev) => {
      if (prev.includes(dayId)) {
        if (prev.length <= 1) return prev; // Keep at least 1 day
        return prev.filter((d) => d !== dayId);
      } else {
        return [...prev, dayId].sort((a, b) => a - b);
      }
    });
  };

  const handleSaveRunningSchedule = async () => {
    if (selectedRunningDays.length === 0) {
      toastError('Selecione pelo menos 1 dia disponível na semana para correr.');
      return;
    }
    setIsSavingRunningSchedule(true);
    info('Salvando preferências de corrida...', 'Perfil de Corrida');
    try {
      const res = await fetch('/api/running/profile', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          primaryObjective: runningProfile?.primaryObjective,
          currentPace5kSec: runningProfile?.currentPace5kSec,
          currentPace10kSec: runningProfile?.currentPace10kSec,
          currentPaceHalfSec: runningProfile?.currentPaceHalfSec,
          weeklyVolumeKm: runningProfile?.weeklyVolumeKm,
          maxHeartRate: runningProfile?.maxHeartRate,
          restingHeartRate: runningProfile?.restingHeartRate,
          targetPaceSec: runningProfile?.targetPaceSec,
          targetDistanceKm: runningProfile?.targetDistanceKm,
          primaryTerrain: runningProfile?.primaryTerrain,
          availableDays: selectedRunningDays.map((id) => CANONICAL_DAYS[id]),
          weeklyRunsTarget: runningWeeklyTarget,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        toastError(data.error || 'Falha ao salvar preferências de corrida.');
        return;
      }

      success(
        `Meta de ${runningWeeklyTarget} corridas em ${selectedRunningDays.length} dias salva com sucesso!`,
        'Preferências de Corrida Salvas'
      );
      window.dispatchEvent(new CustomEvent('calendar-refresh'));
    } catch (err) {
      console.error(err);
      toastError('Erro ao salvar preferências de corrida.');
    } finally {
      setIsSavingRunningSchedule(false);
    }
  };

  const handleUpdateAccount = async () => {
    setIsSavingAccount(true);
    try {
      const res = await fetch('/api/users', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: accountEmail.trim(),
          ...(newPassword ? { currentPassword, newPassword } : {}),
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        toastError(data.error || 'Falha ao atualizar credenciais.');
        return;
      }
      setCurrentPassword('');
      setNewPassword('');
      success('Credenciais da conta atualizadas!', 'Conta');
      router.refresh();
    } catch {
      toastError('Erro de rede ao atualizar conta.');
    } finally {
      setIsSavingAccount(false);
    }
  };

  const handleCreateUser = async () => {
    if (!newUserEmail.trim() || newUserPassword.length < 8) {
      toastError('Informe e-mail válido e senha com pelo menos 8 caracteres.');
      return;
    }
    setIsCreatingUser(true);
    try {
      const res = await fetch('/api/users', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: newUserName.trim(),
          email: newUserEmail.trim(),
          password: newUserPassword,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        toastError(data.error || 'Falha ao criar usuário.');
        return;
      }
      if (data.user) {
        setManagedUsers((prev) => [...prev, data.user]);
      }
      setNewUserName('');
      setNewUserEmail('');
      setNewUserPassword('');
      success(
        `Usuário ${data.user?.email} criado com dados 100% isolados!`,
        'Novo Usuário'
      );
    } catch {
      toastError('Erro de rede ao criar usuário.');
    } finally {
      setIsCreatingUser(false);
    }
  };

  const handleToggleUserActive = async (user: ManagedUserInfo) => {
    setUpdatingUserId(user.id);
    try {
      const res = await fetch('/api/users', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'admin_update',
          userId: user.id,
          isActive: !user.isActive,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        toastError(data.error || 'Falha ao atualizar status do usuário.');
        return;
      }
      setManagedUsers((prev) =>
        prev.map((u) => (u.id === user.id ? { ...u, isActive: Boolean(data.user?.isActive) } : u))
      );
      success(`Acesso de ${user.email} ${data.user?.isActive ? 'ativado' : 'desativado'}.`, 'Usuários');
    } catch {
      toastError('Erro de rede ao atualizar usuário.');
    } finally {
      setUpdatingUserId(null);
    }
  };

  const handleAdminResetPassword = async (userId: string) => {
    if (resetPasswordValue.length < 8) {
      toastError('A nova senha deve ter pelo menos 8 caracteres.');
      return;
    }
    setUpdatingUserId(userId);
    try {
      const res = await fetch('/api/users', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'admin_update',
          userId,
          newPassword: resetPasswordValue,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        toastError(data.error || 'Falha ao redefinir senha.');
        return;
      }
      setResetPasswordTargetId(null);
      setResetPasswordValue('');
      success('Senha redefinida com sucesso!', 'Usuários');
    } catch {
      toastError('Erro de rede ao redefinir senha.');
    } finally {
      setUpdatingUserId(null);
    }
  };

  const handleConnectStrava = () => {
    window.location.href = '/api/strava/auth';
  };

  const handleManualSync = async () => {
    setIsSyncing(true);
    info('Iniciando sincronização com Strava...', 'Strava');
    try {
      const res = await fetch('/api/strava/sync', { method: 'POST' });
      const data = await res.json();

      if (!res.ok || !data.success) {
        if (data.requiresReauth) {
          toastError(data.error ?? 'Reautorização necessária com o Strava.');
        } else {
          toastError(data.error ?? 'Falha ao sincronizar atividades do Strava.');
        }
        return;
      }

      const syncDate = data.lastSyncAt ? new Date(data.lastSyncAt).toISOString() : new Date().toISOString();
      setLastSync(syncDate);
      const parts: string[] = [];
      if (data.createdCount > 0) parts.push(`${data.createdCount} nova(s)`);
      if (data.updatedCount > 0) parts.push(`${data.updatedCount} atualizada(s)`);
      if (data.mergedCount > 0) parts.push(`${data.mergedCount} unificada(s)`);
      if (data.duplicatesRemoved > 0) parts.push(`${data.duplicatesRemoved} duplicada(s) limpa(s)`);
      const msg = parts.length > 0 ? parts.join(', ') : 'Todas as atividades já estavam em dia';
      success(
        `Sincronização concluída! ${msg}.`,
        'Strava Atualizado'
      );
      window.dispatchEvent(new CustomEvent('calendar-refresh'));
    } catch (err) {
      toastError(err instanceof Error ? err.message : 'Erro na comunicação com Strava.');
    } finally {
      setIsSyncing(false);
    }
  };

  return (
    <div className="max-w-5xl mx-auto p-4 sm:p-6 lg:p-8 space-y-6">
      {/* Header */}
      <div className="glass-card p-6 flex items-center justify-between border-slate-800">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-indigo-500/10 border border-indigo-500/20 flex items-center justify-center text-indigo-400">
            <SettingsIcon className="w-5 h-5" />
          </div>
          <div>
            <h1 className="text-xl sm:text-2xl font-bold text-slate-100">Configurações & Integrações</h1>
            <p className="text-xs text-slate-400">
              Gerencie seus perfis de treino, preferências biométricas e sincronização Strava.
            </p>
          </div>
        </div>
      </div>

      {/* Athlete Profile Editor */}
      <div className="glass-card p-6 space-y-5 border-slate-800">
        <div className="flex items-center justify-between pb-3 border-b border-slate-800 flex-wrap gap-2">
          <div className="flex items-center gap-2">
            <User className="w-4 h-4 text-indigo-400" />
            <h2 className="text-sm font-bold text-slate-100">Perfil de Hipertrofia & Musculação</h2>
          </div>
          <span className="text-[11px] text-slate-400">
            Alimenta geração de fichas, filtro biomecânico e segurança da IA
          </span>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 text-xs">
          <div className="bg-slate-900/60 rounded-xl p-3.5 border border-slate-800/80 space-y-1.5">
            <label htmlFor="settings-display-name" className="text-slate-400 font-medium block">
              Nome do Atleta
            </label>
            <input
              id="settings-display-name"
              type="text"
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
              placeholder="Seu nome ou apelido"
              className="w-full bg-slate-950/70 border border-slate-700 rounded-lg px-2.5 py-2 text-slate-100 text-xs outline-none focus:border-indigo-500"
            />
          </div>

          <div className="bg-slate-900/60 rounded-xl p-3.5 border border-slate-800/80 space-y-1.5">
            <label htmlFor="settings-training-age" className="text-slate-400 font-medium flex items-center gap-1">
              <Clock className="w-3 h-3 text-indigo-400" />
              <span>Tempo de Treino (anos)</span>
            </label>
            <input
              id="settings-training-age"
              type="number"
              min="0"
              max="80"
              step="0.5"
              value={trainingAgeYears}
              onChange={(e) => setTrainingAgeYears(e.target.value)}
              placeholder="Ex: 3"
              className="w-full bg-slate-950/70 border border-slate-700 rounded-lg px-2.5 py-2 text-slate-100 text-xs font-mono outline-none focus:border-indigo-500"
            />
          </div>

          <div className="bg-slate-900/60 rounded-xl p-3.5 border border-slate-800/80 space-y-1.5">
            <label htmlFor="settings-session-duration" className="text-slate-400 font-medium flex items-center gap-1">
              <Dumbbell className="w-3 h-3 text-indigo-400" />
              <span>Duração Alvo por Sessão (min)</span>
            </label>
            <input
              id="settings-session-duration"
              type="number"
              min="15"
              max="240"
              step="5"
              value={sessionDurationMin}
              onChange={(e) => setSessionDurationMin(e.target.value)}
              className="w-full bg-slate-950/70 border border-slate-700 rounded-lg px-2.5 py-2 text-slate-100 text-xs font-mono outline-none focus:border-indigo-500"
            />
          </div>
        </div>

        <div className="space-y-2 text-xs">
          <div className="flex items-center justify-between">
            <span className="font-semibold text-slate-200">Equipamentos Disponíveis:</span>
            <span className="text-[11px] text-slate-400">
              {selectedEquipment.length} selecionado(s)
            </span>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
            {EQUIPMENT_OPTIONS.map((opt) => {
              const isChecked = selectedEquipment.includes(opt.id);
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => handleToggleEquipment(opt.id)}
                  className={`flex items-center gap-2 px-3 py-2.5 rounded-xl border text-xs font-semibold transition cursor-pointer ${
                    isChecked
                      ? 'bg-indigo-500/15 border-indigo-500/45 text-indigo-200'
                      : 'bg-slate-900/60 border-slate-800 text-slate-400 hover:border-slate-700'
                  }`}
                >
                  <Check className={`w-3.5 h-3.5 ${isChecked ? 'text-indigo-400 opacity-100' : 'opacity-20'}`} />
                  <span>{opt.label}</span>
                </button>
              );
            })}
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
          <div className="bg-slate-900/60 rounded-xl p-3.5 border border-slate-800/80 space-y-1.5">
            <label htmlFor="settings-restrictions" className="text-slate-300 font-medium block">
              Restrições / Lesões / Dores Articulares
            </label>
            <input
              id="settings-restrictions"
              type="text"
              value={movementRestrictionsText}
              onChange={(e) => setMovementRestrictionsText(e.target.value)}
              placeholder="Ex: lombar, ombro esquerdo, joelho direito (separado por vírgula)"
              className="w-full bg-slate-950/70 border border-slate-700 rounded-lg px-2.5 py-2 text-slate-100 text-xs outline-none focus:border-indigo-500"
            />
          </div>

          <div className="bg-slate-900/60 rounded-xl p-3.5 border border-slate-800/80 space-y-1.5">
            <label htmlFor="settings-context" className="text-slate-300 font-medium block">
              Contexto de Rotina & Preferências para o Coach
            </label>
            <textarea
              id="settings-context"
              rows={2}
              value={athleteContext}
              onChange={(e) => setAthleteContext(e.target.value)}
              placeholder="Descreva sua rotina, horários, sono e foco de treino..."
              className="w-full bg-slate-950/70 border border-slate-700 rounded-lg px-2.5 py-2 text-slate-100 text-xs outline-none focus:border-indigo-500 resize-y"
            />
          </div>
        </div>

        <div className="pt-1">
          <button
            type="button"
            onClick={handleSaveProfile}
            disabled={isSavingProfile}
            className="flex items-center gap-2 px-5 py-2.5 rounded-xl bg-gradient-to-r from-indigo-600 to-blue-600 hover:from-indigo-500 hover:to-blue-500 text-white text-xs font-bold shadow-md shadow-indigo-600/25 transition disabled:opacity-50 cursor-pointer"
          >
            <Save className={`w-3.5 h-3.5 ${isSavingProfile ? 'animate-pulse' : ''}`} />
            <span>{isSavingProfile ? 'Salvando Perfil...' : 'Salvar Perfil & Equipamentos'}</span>
          </button>
        </div>
      </div>

      {/* Anthropometrics & Metabolic Profile Card */}
      <div className="glass-card p-6 space-y-5 border-slate-800">
        <div className="flex items-center justify-between pb-3 border-b border-slate-800 flex-wrap gap-2">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-xl bg-amber-500/10 border border-amber-500/20 flex items-center justify-center text-amber-400">
              <Flame className="w-4 h-4" />
            </div>
            <div>
              <h2 className="text-sm sm:text-base font-bold text-slate-100 flex items-center gap-2">
                Dados Antropométricos & Metabolismo
                <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-amber-500/20 text-amber-300 border border-amber-500/30">
                  Base Calórica
                </span>
              </h2>
              <p className="text-xs text-slate-400">
                Utilizado para o cálculo determinístico de gasto energético em musculação, corrida e cross-training.
              </p>
            </div>
          </div>

          {estimatedBmr && (
            <div className="bg-amber-500/10 border border-amber-500/25 px-3 py-1.5 rounded-xl text-xs">
              <span className="text-slate-400">Taxa Metabólica Basal (BMR): </span>
              <strong className="text-amber-300 font-mono font-bold">{estimatedBmr} kcal/dia</strong>
            </div>
          )}
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-5 gap-3.5 text-xs">
          {/* Peso Base */}
          <div className="bg-slate-900/60 rounded-xl p-3 border border-slate-800/80 space-y-1.5">
            <label htmlFor="settings-weight" className="text-slate-400 font-medium block">
              Peso Base (kg) *
            </label>
            <input
              id="settings-weight"
              type="number"
              step="0.1"
              value={bodyWeight}
              onChange={(e) => setBodyWeight(e.target.value)}
              placeholder="75.0"
              className="w-full bg-slate-950/80 border border-slate-700/80 rounded-lg px-2.5 py-1.5 text-slate-100 font-mono text-sm focus:outline-none focus:border-amber-500"
            />
            <span className="text-[10px] text-slate-500 block">Fallback se não houver peso diário</span>
          </div>

          {/* Altura */}
          <div className="bg-slate-900/60 rounded-xl p-3 border border-slate-800/80 space-y-1.5">
            <label htmlFor="settings-height" className="text-slate-400 font-medium block">
              Altura (cm) *
            </label>
            <input
              id="settings-height"
              type="number"
              value={heightCm}
              onChange={(e) => setHeightCm(e.target.value)}
              placeholder="178"
              className="w-full bg-slate-950/80 border border-slate-700/80 rounded-lg px-2.5 py-1.5 text-slate-100 font-mono text-sm focus:outline-none focus:border-amber-500"
            />
            <span className="text-[10px] text-slate-500 block">Cálculo de alometria</span>
          </div>

          {/* Data de Nascimento */}
          <div className="bg-slate-900/60 rounded-xl p-3 border border-slate-800/80 space-y-1.5">
            <label htmlFor="settings-birth" className="text-slate-400 font-medium block">
              Data de Nascimento
            </label>
            <input
              id="settings-birth"
              type="date"
              value={birthDate}
              onChange={(e) => setBirthDate(e.target.value)}
              className="w-full bg-slate-950/80 border border-slate-700/80 rounded-lg px-2.5 py-1.5 text-slate-100 text-xs focus:outline-none focus:border-amber-500"
            />
            <span className="text-[10px] text-slate-500 block">Idade para Mifflin-St Jeor</span>
          </div>

          {/* Sexo Biológico */}
          <div className="bg-slate-900/60 rounded-xl p-3 border border-slate-800/80 space-y-1.5">
            <label htmlFor="settings-sex" className="text-slate-400 font-medium block">
              Sexo Biológico
            </label>
            <select
              id="settings-sex"
              value={biologicalSex}
              onChange={(e) => setBiologicalSex(e.target.value)}
              className="w-full bg-slate-950/80 border border-slate-700/80 rounded-lg px-2.5 py-1.5 text-slate-100 text-xs focus:outline-none focus:border-amber-500"
            >
              <option value="male">Masculino</option>
              <option value="female">Feminino</option>
            </select>
            <span className="text-[10px] text-slate-500 block">Fórmula de BMR</span>
          </div>

          {/* Gordura Corporal */}
          <div className="bg-slate-900/60 rounded-xl p-3 border border-slate-800/80 space-y-1.5">
            <label htmlFor="settings-bf" className="text-slate-400 font-medium block">
              Gordura Corporal (%)
            </label>
            <input
              id="settings-bf"
              type="number"
              step="0.5"
              value={bodyFat}
              onChange={(e) => setBodyFat(e.target.value)}
              placeholder="Ex: 14.5"
              className="w-full bg-slate-950/80 border border-slate-700/80 rounded-lg px-2.5 py-1.5 text-slate-100 font-mono text-sm focus:outline-none focus:border-amber-500"
            />
            <span className="text-[10px] text-slate-500 block">Opcional</span>
          </div>
        </div>

        {/* Save button */}
        <div className="pt-1">
          <button
            type="button"
            onClick={handleSavePhysicalData}
            disabled={isSavingPhysical}
            className="flex items-center gap-2 px-5 py-2.5 rounded-xl bg-gradient-to-r from-amber-600 to-orange-600 hover:from-amber-500 hover:to-orange-500 text-white text-xs font-bold shadow-md shadow-amber-600/25 transition disabled:opacity-50 cursor-pointer"
          >
            <Flame className={`w-3.5 h-3.5 ${isSavingPhysical ? 'animate-spin' : ''}`} />
            <span>
              {isSavingPhysical ? 'Salvando Dados...' : 'Salvar Dados Físicos & Metabolismo'}
            </span>
          </button>
        </div>
      </div>

      {/* Available Days & Weekly Workouts Target (Smart Multi-Sport Scheduler) */}
      <div className="glass-card p-6 space-y-5 border-slate-800">
        <div className="flex items-center justify-between pb-3 border-b border-slate-800">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-xl bg-indigo-500/10 border border-indigo-500/20 flex items-center justify-center text-indigo-400">
              <Calendar className="w-4 h-4" />
            </div>
            <div>
              <h2 className="text-sm sm:text-base font-bold text-slate-100 flex items-center gap-2">
                Disponibilidade Semanal & Meta de Treinos
                <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-indigo-500/20 text-indigo-300 border border-indigo-500/30">
                  Agendador Inteligente
                </span>
              </h2>
              <p className="text-xs text-slate-400">
                Defina seus dias livres e a quantidade de treinos semanais. A IA distribui as sessões afastando pernas de corridas longas e CrossFit.
              </p>
            </div>
          </div>
        </div>

        {/* Days of week selector */}
        <div className="space-y-2">
          <div className="flex items-center justify-between text-xs">
            <span className="font-semibold text-slate-200">
              1. Dias Disponíveis na Semana:
            </span>
            <span className="text-indigo-400 font-mono text-[11px]">
              {selectedDays.length} {selectedDays.length === 1 ? 'dia selecionado' : 'dias selecionados'}
            </span>
          </div>

          <div className="grid grid-cols-4 sm:grid-cols-7 gap-2">
            {WEEK_DAYS.map((day) => {
              const isSelected = selectedDays.includes(day.id);
              return (
                <button
                  key={day.id}
                  type="button"
                  onClick={() => handleToggleDay(day.id)}
                  className={`py-2.5 px-2 rounded-xl text-xs font-semibold border transition flex flex-col items-center justify-center gap-1 cursor-pointer ${
                    isSelected
                      ? 'bg-indigo-600/25 border-indigo-500 text-indigo-200 shadow-sm shadow-indigo-500/20'
                      : 'bg-slate-900/60 border-slate-800 text-slate-400 hover:text-slate-200 hover:border-slate-700'
                  }`}
                  title={`${day.name} (${isSelected ? 'Disponível' : 'Indisponível'})`}
                >
                  <span className="text-sm font-bold">{day.short}</span>
                  <div className="flex items-center gap-1 text-[10px]">
                    {isSelected ? (
                      <Check className="w-3 h-3 text-indigo-400" />
                    ) : (
                      <span className="w-1.5 h-1.5 rounded-full bg-slate-600" />
                    )}
                  </div>
                </button>
              );
            })}
          </div>
        </div>

        {/* Weekly workout target selector */}
        <div className="space-y-2">
          <div className="flex items-center justify-between text-xs">
            <span className="font-semibold text-slate-200">
              2. Meta de Treinos de Musculação por Semana:
            </span>
            <span className="text-indigo-400 font-mono text-[11px]">
              {weeklyTarget} sessões / semana
            </span>
          </div>

          <div className="grid grid-cols-3 sm:grid-cols-5 gap-2">
            {TARGET_WORKOUT_OPTIONS.map((count) => {
              const isCurrent = weeklyTarget === count;
              return (
                <button
                  key={count}
                  type="button"
                  onClick={() => setWeeklyTarget(count)}
                  className={`py-2 px-3 rounded-xl text-xs font-semibold border transition flex items-center justify-center gap-2 cursor-pointer ${
                    isCurrent
                      ? 'bg-gradient-to-r from-indigo-600 to-violet-600 border-indigo-400 text-white shadow-md shadow-indigo-600/20'
                      : 'bg-slate-900/60 border-slate-800 text-slate-300 hover:border-slate-700'
                  }`}
                >
                  <Dumbbell className="w-3.5 h-3.5" />
                  <span>{count} Treinos</span>
                </button>
              );
            })}
          </div>

          {weeklyTarget > selectedDays.length && (
            <div className="flex items-center gap-2 p-2.5 rounded-xl bg-amber-500/10 border border-amber-500/30 text-amber-300 text-xs animate-fadeIn">
              <AlertCircle className="w-4 h-4 flex-shrink-0" />
              <span>
                Você configurou uma meta de {weeklyTarget} treinos, mas apenas {selectedDays.length} dias disponíveis. O agendador utilizará todos os {selectedDays.length} dias ou você pode selecionar mais dias.
              </span>
            </div>
          )}
        </div>

        {/* Multi-sport intelligence rules notes */}
        <div className="bg-slate-900/40 rounded-xl p-3.5 border border-slate-800/80 space-y-2 text-xs text-slate-300">
          <div className="flex items-center gap-1.5 font-semibold text-indigo-300">
            <Sparkles className="w-3.5 h-3.5 text-indigo-400" />
            <span>Regras Biomecânicas Automáticas:</span>
          </div>
          <ul className="space-y-1 text-slate-400 list-disc list-inside text-[11px] leading-relaxed">
            <li>
              <strong className="text-slate-300">Proteção de Corrida Longa:</strong> O treino de pernas é automaticamente repelido do dia da Corrida Longa e do dia anterior (evita fadiga excêntrica e risco articular).
            </li>
            <li>
              <strong className="text-slate-300">Janela para Tiros e Velocidade:</strong> Pernas não colidem com treinos de ritmo ou tiros intensos na semana.
            </li>
            <li>
              <strong className="text-slate-300">Reatividade a CrossFit:</strong> Ao adicionar um treino de CrossFit na semana, os treinos de força restantes são reorganizados instantaneamente para respeitar a recuperação muscular.
            </li>
          </ul>
        </div>

        {/* Action button */}
        <div className="pt-1">
          <button
            type="button"
            onClick={handleSaveSchedule}
            disabled={isSavingSchedule}
            className="flex items-center gap-2 px-5 py-2.5 rounded-xl bg-gradient-to-r from-indigo-600 to-violet-600 hover:from-indigo-500 hover:to-violet-500 text-white text-xs font-bold shadow-md shadow-indigo-600/25 transition disabled:opacity-50 cursor-pointer"
          >
            <Sparkles className={`w-3.5 h-3.5 ${isSavingSchedule ? 'animate-spin' : ''}`} />
            <span>
              {isSavingSchedule
                ? 'Rebalanceando Calendário...'
                : 'Salvar Preferências & Rebalancear Calendário'}
            </span>
          </button>
        </div>
      </div>

      {/* Running Profile Section */}
      <div className="glass-card p-6 space-y-4 border-slate-800">
        <div className="flex items-center justify-between pb-3 border-b border-slate-800">
          <div className="flex items-center gap-2">
            <Footprints className="w-4 h-4 text-emerald-400" />
            <h2 className="text-sm font-bold text-slate-100">Perfil de Corrida & Endurance</h2>
          </div>
          <a
            href="/running"
            className="text-xs text-emerald-400 hover:text-emerald-300 font-semibold transition"
          >
            Acessar Hub de Corrida →
          </a>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 gap-4 text-xs">
          <div className="bg-slate-900/60 rounded-xl p-3.5 border border-slate-800/80 space-y-1">
            <span className="text-slate-400 font-medium flex items-center gap-1">
              <Timer className="w-3 h-3 text-emerald-400" />
              Pace Referência 5K
            </span>
            <p className="text-sm font-bold text-slate-200 font-mono">
              {formatPaceSec(runningProfile?.currentPace5kSec)}
            </p>
            <span className="text-[10px] text-slate-500">
              10K: {formatPaceSec(runningProfile?.currentPace10kSec)}
            </span>
          </div>

          <div className="bg-slate-900/60 rounded-xl p-3.5 border border-slate-800/80 space-y-1">
            <span className="text-slate-400 font-medium flex items-center gap-1">
              <Activity className="w-3 h-3 text-emerald-400" />
              Volume Atual
            </span>
            <p className="text-sm font-bold text-slate-200">
              {runningProfile?.weeklyVolumeKm
                ? `${runningProfile.weeklyVolumeKm.toFixed(1)} km/sem`
                : '15.0 km/sem'}
            </p>
            <span className="text-[10px] text-slate-500">Distribuição polarizada 80/20</span>
          </div>

          <div className="bg-slate-900/60 rounded-xl p-3.5 border border-slate-800/80 space-y-1">
            <span className="text-slate-400 font-medium flex items-center gap-1">
              <Heart className="w-3 h-3 text-rose-400" />
              Frequência Cardíaca
            </span>
            <p className="text-sm font-bold text-slate-200 font-mono">
              {runningProfile?.restingHeartRate ?? 55} / {runningProfile?.maxHeartRate ?? 188} bpm
            </p>
            <span className="text-[10px] text-slate-500">Repouso / Máxima (Karvonen)</span>
          </div>

          <div className="bg-slate-900/60 rounded-xl p-3.5 border border-slate-800/80 space-y-1">
            <span className="text-slate-400 font-medium">Objetivo Principal</span>
            <p className="text-sm font-bold text-slate-200 truncate">
              {runningProfile?.primaryObjective
                ? OBJECTIVE_LABELS[runningProfile.primaryObjective] ?? runningProfile.primaryObjective
                : 'Melhorar Ritmo e Eficiência'}
            </p>
            <span className="text-[10px] text-slate-500">
              Terreno: {runningProfile?.primaryTerrain ? TERRAIN_LABELS[runningProfile.primaryTerrain] ?? runningProfile.primaryTerrain : 'Asfalto / Plano'}
            </span>
          </div>
        </div>

        {/* Available Days for Running */}
        <div className="space-y-2 pt-3 border-t border-slate-800">
          <div className="flex items-center justify-between text-xs">
            <span className="font-semibold text-slate-200">
              1. Dias Disponíveis para Correr na Semana:
            </span>
            <span className="text-emerald-400 font-mono text-[11px]">
              {selectedRunningDays.length} {selectedRunningDays.length === 1 ? 'dia selecionado' : 'dias selecionados'}
            </span>
          </div>

          <div className="grid grid-cols-4 sm:grid-cols-7 gap-2">
            {WEEK_DAYS.map((day) => {
              const isSelected = selectedRunningDays.includes(day.id);
              return (
                <button
                  key={day.id}
                  type="button"
                  onClick={() => handleToggleRunningDay(day.id)}
                  className={`py-2.5 px-2 rounded-xl text-xs font-semibold border transition flex flex-col items-center justify-center gap-1 cursor-pointer ${
                    isSelected
                      ? 'bg-emerald-600/25 border-emerald-500 text-emerald-200 shadow-sm shadow-emerald-500/20'
                      : 'bg-slate-900/60 border-slate-800 text-slate-400 hover:text-slate-200 hover:border-slate-700'
                  }`}
                  title={`${day.name} (${isSelected ? 'Disponível' : 'Indisponível'})`}
                >
                  <span className="text-sm font-bold">{day.short}</span>
                  <div className="flex items-center gap-1 text-[10px]">
                    {isSelected ? (
                      <Check className="w-3 h-3 text-emerald-400" />
                    ) : (
                      <span className="w-1.5 h-1.5 rounded-full bg-slate-600" />
                    )}
                  </div>
                </button>
              );
            })}
          </div>
        </div>

        {/* Weekly Running Target Selector */}
        <div className="space-y-2">
          <div className="flex items-center justify-between text-xs">
            <span className="font-semibold text-slate-200">
              2. Meta de Treinos de Corrida por Semana:
            </span>
            <span className="text-emerald-400 font-mono text-[11px]">
              {runningWeeklyTarget} sessões / semana
            </span>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
            {RUNNING_TARGET_OPTIONS.map((count) => {
              const isCurrent = runningWeeklyTarget === count;
              return (
                <button
                  key={count}
                  type="button"
                  onClick={() => setRunningWeeklyTarget(count)}
                  className={`py-2 px-3 rounded-xl text-xs font-semibold border transition flex items-center justify-center gap-2 cursor-pointer ${
                    isCurrent
                      ? 'bg-gradient-to-r from-emerald-600 to-teal-600 border-emerald-400 text-white shadow-md shadow-emerald-600/20'
                      : 'bg-slate-900/60 border-slate-800 text-slate-300 hover:border-slate-700'
                  }`}
                >
                  <Footprints className="w-3.5 h-3.5" />
                  <span>{count} Corridas</span>
                </button>
              );
            })}
          </div>

          {runningWeeklyTarget > selectedRunningDays.length && (
            <div className="flex items-center gap-2 p-2.5 rounded-xl bg-amber-500/10 border border-amber-500/30 text-amber-300 text-xs animate-fadeIn">
              <AlertCircle className="w-4 h-4 flex-shrink-0" />
              <span>
                Você configurou uma meta de {runningWeeklyTarget} corridas, mas apenas {selectedRunningDays.length} dias disponíveis. O Running Coach AI distribuirá as sessões nos dias disponíveis ou você pode selecionar mais dias.
              </span>
            </div>
          )}
        </div>

        {/* Running schedule rules note */}
        <div className="bg-slate-900/40 rounded-xl p-3.5 border border-slate-800/80 space-y-1.5 text-xs text-slate-300">
          <div className="flex items-center gap-1.5 font-semibold text-emerald-300">
            <Sparkles className="w-3.5 h-3.5 text-emerald-400" />
            <span>Harmonização Automática da Corrida:</span>
          </div>
          <p className="text-[11px] text-slate-400 leading-relaxed">
            Ao gerar novos mesociclos no Hub de Corrida, o modelo respeitará estritamente os dias selecionados e sua meta semanal. O agendador multi-esportes manterá treinos de pernas e corridas de alta intensidade separados por pelo menos 48h.
          </p>
        </div>

        {/* Save Running Schedule Button */}
        <div className="pt-1">
          <button
            type="button"
            onClick={handleSaveRunningSchedule}
            disabled={isSavingRunningSchedule}
            className="flex items-center gap-2 px-5 py-2.5 rounded-xl bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-500 hover:to-teal-500 text-white text-xs font-bold shadow-md shadow-emerald-600/25 transition disabled:opacity-50 cursor-pointer"
          >
            <Sparkles className={`w-3.5 h-3.5 ${isSavingRunningSchedule ? 'animate-spin' : ''}`} />
            <span>
              {isSavingRunningSchedule
                ? 'Salvando Preferências...'
                : 'Salvar Preferências de Corrida'}
            </span>
          </button>
        </div>
      </div>

      {/* Strava Integration Card */}
      <div className="glass-card p-6 space-y-5 border-slate-800">
        <div className="flex items-center justify-between pb-3 border-b border-slate-800">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-xl bg-orange-500/10 border border-orange-500/20 flex items-center justify-center text-orange-400 font-black text-sm">
              S
            </div>
            <div>
              <h2 className="text-base font-bold text-slate-100">Integração Strava API</h2>
              <p className="text-xs text-slate-400">
                OAuth2, Webhook push em tempo real e sincronização de telemetria esportiva.
              </p>
            </div>
          </div>

          {stravaConnected ? (
            <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold bg-emerald-500/15 border border-emerald-500/30 text-emerald-300">
              <CheckCircle2 className="w-3.5 h-3.5" />
              Conectado
            </span>
          ) : (
            <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-semibold bg-amber-500/15 border border-amber-500/30 text-amber-300">
              <AlertCircle className="w-3.5 h-3.5" />
              Não Conectado
            </span>
          )}
        </div>

        {/* Integration Details */}
        <div className="space-y-3 text-xs text-slate-300">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div className="bg-slate-900/60 rounded-xl p-3 border border-slate-800">
              <span className="text-slate-400 block mb-1">Strava Client ID</span>
              <span className="font-mono text-slate-200 font-bold">
                {stravaClientConfigured ? 'Configurado via Servidor' : 'Não configurado'}
              </span>
            </div>
            <div className="bg-slate-900/60 rounded-xl p-3 border border-slate-800">
              <span className="text-slate-400 block mb-1">Strava Athlete ID</span>
              <span className="font-mono text-slate-200 font-bold">
                {athleteStravaId ?? '—'}
              </span>
            </div>
            <div className="bg-slate-900/60 rounded-xl p-3 border border-slate-800">
              <span className="text-slate-400 block mb-1">Escopo de Permissões</span>
              <span className="font-mono text-emerald-400">
                {stravaScope || 'read,activity:read_all'}
              </span>
            </div>
          </div>

          {lastSync ? (
            <p className="text-[11px] text-emerald-400/90 font-medium">
              Última sincronização: {new Date(lastSync).toLocaleString('pt-BR')}
            </p>
          ) : (
            <p className="text-[11px] text-slate-500">
              Nenhuma sincronização realizada ainda neste dispositivo.
            </p>
          )}

          <p className="text-slate-400 leading-relaxed">
            As corridas registradas no Strava são enviadas em tempo real via Webhook push e convertidas em dados analíticos (distância, ritmo, FC e splits quilométricos) para alimentar o plano periodizado do Running Coach AI.
          </p>
        </div>

        {/* Action Buttons */}
        <div className="flex items-center gap-3 pt-2 flex-wrap">
          <button
            type="button"
            onClick={handleManualSync}
            disabled={isSyncing}
            className="flex items-center gap-2 px-4 py-2.5 rounded-xl border border-emerald-500/40 bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-300 text-xs font-semibold transition disabled:opacity-50 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isSyncing ? 'animate-spin' : ''}`} />
            <span>{isSyncing ? 'Sincronizando...' : 'Sincronizar Agora'}</span>
          </button>

          <button
            type="button"
            onClick={handleConnectStrava}
            className="flex items-center gap-2 px-4 py-2.5 rounded-xl bg-gradient-to-r from-orange-500 to-amber-600 hover:from-orange-600 hover:to-amber-700 text-white text-xs font-bold shadow-md shadow-orange-500/20 transition cursor-pointer"
          >
            <span>{stravaConnected ? 'Reconectar Strava' : 'Conectar Strava'}</span>
            <ExternalLink className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Meu Rastreador Metabólico Ecosystem Integration */}
      <div className="glass-card p-6 space-y-5 border-slate-800">
        <div className="flex items-center justify-between pb-3 border-b border-slate-800 flex-wrap gap-2">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-xl bg-emerald-500/10 border border-emerald-500/20 flex items-center justify-center text-emerald-400">
              <RefreshCw className="w-4 h-4" />
            </div>
            <div>
              <h2 className="text-sm sm:text-base font-bold text-slate-100 flex items-center gap-2">
                Integração: Meu Rastreador Metabólico
                <span
                  className={`px-2 py-0.5 rounded-full text-[10px] font-semibold border ${
                    metabolicStatus === 'connected'
                      ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30'
                      : metabolicStatus === 'unpaired'
                      ? 'bg-amber-500/20 text-amber-300 border-amber-500/30'
                      : metabolicStatus === 'offline'
                      ? 'bg-rose-500/20 text-rose-300 border-rose-500/30'
                      : 'bg-slate-800 text-slate-400 border-slate-750'
                  }`}
                >
                  {metabolicStatus === 'connected'
                    ? 'Conectado'
                    : metabolicStatus === 'unpaired'
                    ? 'Pareamento Pendente'
                    : metabolicStatus === 'offline'
                    ? 'Offline'
                    : 'Pronto para Sincronizar'}
                </span>
              </h2>
              <p className="text-xs text-slate-400">
                Sincronização bidirecional de treinos e gastos calóricos reais com ingestão de alimentos e metas nutricionais.
              </p>
            </div>
          </div>
        </div>

        <div className="space-y-3 text-xs">
          <div className="bg-slate-900/60 rounded-xl p-3.5 border border-slate-800 space-y-2">
            <label htmlFor="settings-metabolic-url" className="text-slate-300 font-semibold flex items-center gap-1.5">
              <Link2 className="w-3.5 h-3.5 text-emerald-400" />
              <span>URL Base do Rastreador Metabólico (HTTPS)</span>
            </label>
            <div className="flex flex-col sm:flex-row gap-2">
              <input
                id="settings-metabolic-url"
                type="url"
                value={metabolicTrackerUrl}
                onChange={(e) => setMetabolicTrackerUrl(e.target.value)}
                placeholder="https://seu-rastreador.vercel.app"
                className="flex-1 bg-slate-950/70 border border-slate-700 rounded-lg px-3 py-2 text-slate-100 text-xs font-mono outline-none focus:border-emerald-500"
              />
              <button
                type="button"
                onClick={handleSaveMetabolicUrl}
                disabled={isSavingMetabolicUrl}
                className="inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-lg bg-emerald-600/20 hover:bg-emerald-600/30 border border-emerald-500/40 text-emerald-300 font-semibold transition cursor-pointer disabled:opacity-50"
              >
                <Save className="w-3.5 h-3.5" />
                <span>{isSavingMetabolicUrl ? 'Salvando...' : 'Salvar URL'}</span>
              </button>
            </div>
            <p className="text-[11px] text-slate-500">
              Endereços internos/privados são bloqueados automaticamente por proteção SSRF. Deixe vazio para usar o padrão de servidor (`METABOLIC_TRACKER_URL`).
            </p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="bg-slate-900/60 rounded-xl p-3 border border-slate-800">
              <span className="text-slate-400 block mb-1">Destino dos Treinos</span>
              <span className="text-slate-200 font-medium">
                Envia gasto calórico real (musculação, corrida e cross-training) direto para o diário do Rastreador.
              </span>
            </div>
            <div className="bg-slate-900/60 rounded-xl p-3 border border-slate-800">
              <span className="text-slate-400 block mb-1">Origem da Nutrição</span>
              <span className="text-slate-200 font-medium">
                Puxa calorias consumidas, proteínas e meta calórica diária para exibição no calendário e balanço diário.
              </span>
            </div>
          </div>

          {metabolicReconcileResult && (
            <p
              className={`text-[11px] font-mono p-2.5 rounded-xl border ${
                metabolicReconcileResult.startsWith('⚠️')
                  ? 'text-amber-300 bg-amber-500/10 border-amber-500/25'
                  : 'text-emerald-400 bg-emerald-500/10 border-emerald-500/20'
              }`}
            >
              {metabolicReconcileResult.startsWith('⚠️')
                ? metabolicReconcileResult
                : `✅ Último resultado: ${metabolicReconcileResult}`}
            </p>
          )}

          <p className="text-slate-400 leading-relaxed">
            Ao concluir treinos no Personal Trainer, as calorias são enviadas automaticamente em segundo plano. Você também pode reconciliar dados retroativos dos últimos 14 dias a qualquer momento.
          </p>
        </div>

        {/* Action Buttons */}
        <div className="flex items-center gap-3 pt-2 flex-wrap">
          <button
            type="button"
            onClick={handleReconcileMetabolic}
            disabled={isReconcilingMetabolic}
            className="flex items-center gap-2 px-4 py-2.5 rounded-xl bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-500 hover:to-teal-500 text-white text-xs font-bold shadow-md shadow-emerald-500/20 transition cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isReconcilingMetabolic ? 'animate-spin' : ''}`} />
            <span>{isReconcilingMetabolic ? 'Reconciliando...' : '🔄 Sincronizar Últimos 14 Dias'}</span>
          </button>

          <button
            type="button"
            onClick={handleTestMetabolicConnection}
            disabled={isTestingMetabolic}
            className="flex items-center gap-2 px-4 py-2.5 rounded-xl border border-slate-700 bg-slate-800 hover:bg-slate-750 text-slate-200 text-xs font-semibold transition cursor-pointer disabled:opacity-50"
          >
            <Activity className={`w-3.5 h-3.5 ${isTestingMetabolic ? 'animate-spin text-emerald-400' : 'text-slate-400'}`} />
            <span>{isTestingMetabolic ? 'Testando...' : 'Testar Conexão'}</span>
          </button>
        </div>
      </div>

      {/* Aviso de Saúde & Uso Responsável */}
      <HealthDisclaimer />

      {/* Minha Conta & Credenciais */}
      {currentUser && (
        <div className="glass-card p-6 space-y-4 border-slate-800">
          <div className="flex items-center justify-between pb-3 border-b border-slate-800 flex-wrap gap-2">
            <div className="flex items-center gap-2.5">
              <div className="w-8 h-8 rounded-xl bg-indigo-500/10 border border-indigo-500/20 flex items-center justify-center text-indigo-400">
                <KeyRound className="w-4 h-4" />
              </div>
              <div>
                <h2 className="text-sm sm:text-base font-bold text-slate-100">
                  Minha Conta & Pareamento do Ecossistema
                </h2>
                <p className="text-xs text-slate-400">
                  Seu e-mail identifica exclusivamente seus treinos e sua dieta entre o Personal Trainer e o Rastreador Metabólico.
                </p>
              </div>
            </div>
            <span className="px-2.5 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wider bg-indigo-500/15 text-indigo-300 border border-indigo-500/30">
              {currentUser.role === 'owner' ? 'Administrador Principal' : 'Conta Individual'}
            </span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
            <div className="bg-slate-900/60 rounded-xl p-3 border border-slate-800/80 space-y-1.5">
              <label htmlFor="account-email" className="text-slate-400 font-medium flex items-center gap-1">
                <Mail className="w-3 h-3 text-indigo-400" />
                <span>E-mail de Acesso & Sync</span>
              </label>
              <input
                id="account-email"
                type="email"
                value={accountEmail}
                onChange={(e) => setAccountEmail(e.target.value)}
                className="w-full bg-slate-950/70 border border-slate-700 rounded-lg px-2.5 py-2 text-slate-100 text-xs outline-none focus:border-indigo-500"
              />
            </div>

            <div className="bg-slate-900/60 rounded-xl p-3 border border-slate-800/80 space-y-1.5">
              <label htmlFor="account-current-pass" className="text-slate-400 font-medium block">
                Senha Atual (para alterar senha)
              </label>
              <input
                id="account-current-pass"
                type="password"
                value={currentPassword}
                onChange={(e) => setCurrentPassword(e.target.value)}
                placeholder="Opcional se só mudar e-mail"
                className="w-full bg-slate-950/70 border border-slate-700 rounded-lg px-2.5 py-2 text-slate-100 text-xs outline-none focus:border-indigo-500"
              />
            </div>

            <div className="bg-slate-900/60 rounded-xl p-3 border border-slate-800/80 space-y-1.5">
              <label htmlFor="account-new-pass" className="text-slate-400 font-medium block">
                Nova Senha (mín. 8 caracteres)
              </label>
              <input
                id="account-new-pass"
                type="password"
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                placeholder="Deixe vazio para manter"
                className="w-full bg-slate-950/70 border border-slate-700 rounded-lg px-2.5 py-2 text-slate-100 text-xs outline-none focus:border-indigo-500"
              />
            </div>
          </div>

          <button
            type="button"
            onClick={handleUpdateAccount}
            disabled={isSavingAccount}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-indigo-600/20 hover:bg-indigo-600/30 border border-indigo-500/40 text-indigo-200 text-xs font-bold transition cursor-pointer disabled:opacity-50"
          >
            <Save className="w-3.5 h-3.5" />
            <span>{isSavingAccount ? 'Salvando...' : 'Atualizar Credenciais'}</span>
          </button>
        </div>
      )}

      {/* Owner-only Multi-User Management */}
      {currentUser?.role === 'owner' && (
        <div className="glass-card p-6 space-y-5 border-slate-800">
          <div className="flex items-center justify-between pb-3 border-b border-slate-800 flex-wrap gap-2">
            <div className="flex items-center gap-2.5">
              <div className="w-8 h-8 rounded-xl bg-cyan-500/10 border border-cyan-500/20 flex items-center justify-center text-cyan-400">
                <Users className="w-4 h-4" />
              </div>
              <div>
                <h2 className="text-sm sm:text-base font-bold text-slate-100">
                  Gestão de Usuários (Contas 100% Isoladas)
                </h2>
                <p className="text-xs text-slate-400">
                  Adicione outra pessoa para usar todas as funções com treinos, Strava, calendário e IA totalmente separados.
                </p>
              </div>
            </div>
          </div>

          <div className="rounded-xl bg-cyan-500/10 border border-cyan-500/25 p-3 text-xs text-cyan-200 leading-relaxed">
            <strong>Pareamento com Meu Rastreador Metabólico:</strong> ao cadastrar o novo usuário aqui, crie a conta dele no Rastreador Metabólico usando <strong>exatamente o mesmo e-mail</strong> para que os gastos calóricos e a dieta sejam sincronizados por pessoa sem misturar dados.
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-4 gap-3 text-xs items-end">
            <div className="space-y-1">
              <label htmlFor="new-user-name" className="text-slate-400 font-medium block">
                Nome
              </label>
              <input
                id="new-user-name"
                type="text"
                value={newUserName}
                onChange={(e) => setNewUserName(e.target.value)}
                placeholder="Ex: Maria"
                className="w-full bg-slate-950/70 border border-slate-700 rounded-lg px-2.5 py-2 text-slate-100 text-xs outline-none focus:border-cyan-500"
              />
            </div>
            <div className="space-y-1">
              <label htmlFor="new-user-email" className="text-slate-400 font-medium block">
                E-mail *
              </label>
              <input
                id="new-user-email"
                type="email"
                value={newUserEmail}
                onChange={(e) => setNewUserEmail(e.target.value)}
                placeholder="usuario@email.com"
                className="w-full bg-slate-950/70 border border-slate-700 rounded-lg px-2.5 py-2 text-slate-100 text-xs outline-none focus:border-cyan-500"
              />
            </div>
            <div className="space-y-1">
              <label htmlFor="new-user-password" className="text-slate-400 font-medium block">
                Senha Inicial (mín. 8) *
              </label>
              <input
                id="new-user-password"
                type="password"
                value={newUserPassword}
                onChange={(e) => setNewUserPassword(e.target.value)}
                placeholder="••••••••"
                className="w-full bg-slate-950/70 border border-slate-700 rounded-lg px-2.5 py-2 text-slate-100 text-xs outline-none focus:border-cyan-500"
              />
            </div>
            <button
              type="button"
              onClick={handleCreateUser}
              disabled={isCreatingUser}
              className="inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-lg bg-gradient-to-r from-cyan-600 to-indigo-600 hover:from-cyan-500 hover:to-indigo-500 text-white font-bold transition cursor-pointer disabled:opacity-50"
            >
              <UserPlus className="w-3.5 h-3.5" />
              <span>{isCreatingUser ? 'Criando...' : 'Adicionar Usuário'}</span>
            </button>
          </div>

          {managedUsers.length > 0 && (
            <div className="space-y-2 pt-2">
              {managedUsers.map((u) => (
                <div
                  key={u.id}
                  className="p-3 rounded-xl bg-slate-900/60 border border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs"
                >
                  <div className="space-y-0.5">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="font-bold text-slate-100">{u.name || u.email}</span>
                      <span
                        className={`px-2 py-0.5 rounded-full text-[10px] font-semibold border ${
                          u.role === 'owner'
                            ? 'bg-indigo-500/15 text-indigo-300 border-indigo-500/30'
                            : 'bg-slate-800 text-slate-300 border-slate-700'
                        }`}
                      >
                        {u.role === 'owner' ? 'Admin' : 'Membro'}
                      </span>
                      <span
                        className={`px-2 py-0.5 rounded-full text-[10px] font-semibold border ${
                          u.isActive
                            ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
                            : 'bg-rose-500/15 text-rose-300 border-rose-500/30'
                        }`}
                      >
                        {u.isActive ? 'Ativo' : 'Desativado'}
                      </span>
                    </div>
                    <p className="text-[11px] text-slate-400 font-mono">{u.email}</p>
                  </div>

                  {u.id !== currentUser.id && (
                    <div className="flex items-center gap-2 flex-wrap">
                      {resetPasswordTargetId === u.id ? (
                        <div className="flex items-center gap-1.5">
                          <input
                            type="password"
                            value={resetPasswordValue}
                            onChange={(e) => setResetPasswordValue(e.target.value)}
                            placeholder="Nova senha (8+)"
                            className="bg-slate-950 border border-slate-700 rounded-lg px-2 py-1 text-xs text-slate-100 outline-none focus:border-cyan-500 w-36"
                          />
                          <button
                            type="button"
                            onClick={() => handleAdminResetPassword(u.id)}
                            disabled={updatingUserId === u.id}
                            className="px-2.5 py-1 rounded-lg bg-cyan-600/25 border border-cyan-500/40 text-cyan-200 font-semibold cursor-pointer"
                          >
                            Salvar
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setResetPasswordTargetId(null);
                              setResetPasswordValue('');
                            }}
                            className="px-2 py-1 rounded-lg bg-slate-800 text-slate-400 cursor-pointer"
                          >
                            Cancelar
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() => {
                            setResetPasswordTargetId(u.id);
                            setResetPasswordValue('');
                          }}
                          className="px-2.5 py-1.5 rounded-lg border border-slate-700 bg-slate-800 hover:bg-slate-700 text-slate-300 font-semibold transition cursor-pointer"
                        >
                          Redefinir Senha
                        </button>
                      )}

                      <button
                        type="button"
                        onClick={() => handleToggleUserActive(u)}
                        disabled={updatingUserId === u.id}
                        className={`px-2.5 py-1.5 rounded-lg border font-semibold transition cursor-pointer disabled:opacity-50 ${
                          u.isActive
                            ? 'border-rose-500/30 bg-rose-500/10 hover:bg-rose-500/20 text-rose-300'
                            : 'border-emerald-500/30 bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-300'
                        }`}
                      >
                        {u.isActive ? 'Desativar' : 'Ativar'}
                      </button>
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Security & System Info */}
      <div className="p-4 rounded-xl border border-slate-800 bg-slate-900/30 flex flex-wrap items-center justify-between gap-3 text-xs text-slate-500">
        <div className="flex items-center gap-2">
          <ShieldCheck className="w-4 h-4 text-slate-400" />
          <span>Sessão Protegida por Cookie Assinado (HttpOnly)</span>
        </div>
        <div className="flex items-center gap-3">
          <span>Personal Trainer v2.0 Multi-Sport</span>
          <button
            type="button"
            onClick={async () => {
              try {
                const toRemove: string[] = [];
                for (let i = 0; i < localStorage.length; i++) {
                  const k = localStorage.key(i);
                  if (k && k.startsWith('workout-draft')) toRemove.push(k);
                }
                toRemove.forEach((k) => localStorage.removeItem(k));
              } catch {
                // ignore
              }
              try {
                await fetch('/api/auth/logout', { method: 'POST' });
              } catch {
                // ignore
              }
              window.location.assign('/login');
            }}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-700 bg-slate-800 hover:bg-rose-500/15 hover:border-rose-500/30 text-slate-300 hover:text-rose-300 font-semibold transition cursor-pointer"
          >
            <LogOut className="w-3.5 h-3.5" />
            <span>Sair</span>
          </button>
        </div>
      </div>
    </div>
  );
}
