'use client';

import React, { useState, useEffect, useRef } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  Calendar as CalendarIcon,
  CheckCircle2,
  XCircle,
  Dumbbell,
  Footprints,
  Flame,
  Waves,
  GripVertical,
  Plus,
  Sparkles,
  ArrowLeftRight,
  X,
  Plane,
} from 'lucide-react';
import { useToast } from './ToastProvider';
import SkipWorkoutDialog from './SkipWorkoutDialog';
import UnskipWorkoutDialog from './UnskipWorkoutDialog';
import CrossTrainingModal from './CrossTrainingModal';
import RecurringCrossTrainingModal from './RecurringCrossTrainingModal';
import LinkRunningSessionModal from './LinkRunningSessionModal';
import RunningDebriefModal from './RunningDebriefModal';
import { TrainingGapModal } from './TrainingGapBanner';
import { getLocalISODate } from '@/lib/dateUtils';
import { HrZoneDef } from '@/lib/running/performance-evaluator';

export interface CalendarEventDTO {
  id: string;
  athleteProfileId: string;
  date: string; // YYYY-MM-DD
  eventType: 'strength' | 'running' | 'crossfit' | 'swimming' | 'rest' | 'other' | string;
  referenceId?: string | null;
  referenceModel?: string | null;
  title: string;
  status: 'planned' | 'completed' | 'skipped' | string;
  colorCode?: string | null;
  sortOrder: number;
  caloriesBurned?: number | null;
  originalDate?: string | null;
  skipStrategy?: string | null;
}

interface RunningExecutionCandidate {
  id: string;
  runningSessionId?: string | null;
  distanceKm: number;
  durationSeconds: number;
  avgPaceSec?: number | null;
  avgHeartRate?: number | null;
  maxHeartRate?: number | null;
  elevationGainM?: number | null;
  cadenceAvg?: number | null;
  temperature?: number | null;
  caloriesBurned?: number | null;
  splits?: Array<{
    km: number;
    paceSec?: number;
    distanceM?: number;
    movingTimeSec?: number;
    avgHr?: number | null;
  }> | null;
  sessionRpe?: number | null;
  notes?: string | null;
  source?: string;
  stravaActivityId?: string | null;
  date: string;
}

interface RunningSessionCandidate {
  id: string;
  title: string;
  sessionType: string;
  totalDistanceKm?: number | null;
  totalDurationMin?: number | null;
  targetPaceSec?: number | null;
  targetHrZone?: string | null;
  scheduledDate: string;
  notes?: string | null;
  linkedExecutions?: RunningExecutionCandidate[];
}

interface WeeklyCalendarProps {
  onToggleMonthly?: () => void;
  isMonthlyOpen?: boolean;
}

const DAYS_OF_WEEK = ['Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb', 'Dom'];

function getStartOfWeek(date: Date): Date {
  const d = new Date(date);
  const day = d.getDay(); // 0 is Sun, 1 is Mon
  const diff = day === 0 ? -6 : 1 - day;
  d.setDate(d.getDate() + diff);
  d.setHours(0, 0, 0, 0);
  return d;
}

function formatDateISO(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export default function WeeklyCalendar({ onToggleMonthly, isMonthlyOpen }: WeeklyCalendarProps) {
  const { success, error, info } = useToast();
  const [currentWeekStart, setCurrentWeekStart] = useState<Date>(() => getStartOfWeek(new Date()));
  const [events, setEvents] = useState<CalendarEventDTO[]>([]);
  const [draggingEventId, setDraggingEventId] = useState<string | null>(null);
  const [dragOverDate, setDragOverDate] = useState<string | null>(null);
  const [isRebalancing, setIsRebalancing] = useState(false);
  const navHoverTimeoutRef = useRef<NodeJS.Timeout | null>(null);
  const draggedEventRef = useRef<CalendarEventDTO | null>(null);

  // Skip & Unskip dialog states
  const [skipTarget, setSkipTarget] = useState<CalendarEventDTO | null>(null);
  const [isSkipOpen, setIsSkipOpen] = useState(false);
  const [unskipTarget, setUnskipTarget] = useState<CalendarEventDTO | null>(null);
  const [isUnskipOpen, setIsUnskipOpen] = useState(false);

  // Cross-training modal state
  const [isCrossModalOpen, setIsCrossModalOpen] = useState(false);
  const [isRecurringModalOpen, setIsRecurringModalOpen] = useState(false);
  const [isPauseModalOpen, setIsPauseModalOpen] = useState(false);

  // Running session link modal state
  const [linkTarget, setLinkTarget] = useState<{
    executionId?: string | null;
    sessionId?: string | null;
    date?: string | null;
  } | null>(null);
  const [isLinkOpen, setIsLinkOpen] = useState(false);

  // Touch & keyboard move modal state
  const [moveTarget, setMoveTarget] = useState<CalendarEventDTO | null>(null);
  const [customMoveDate, setCustomMoveDate] = useState('');
  const [isMovingEvent, setIsMovingEvent] = useState(false);

  // Debrief state
  const [debriefSession, setDebriefSession] = useState<RunningSessionCandidate | null>(null);
  const [debriefExecution, setDebriefExecution] = useState<RunningExecutionCandidate | null>(null);
  const [debriefHrZones, setDebriefHrZones] = useState<Record<string, HrZoneDef> | null>(null);
  const [isDebriefOpen, setIsDebriefOpen] = useState(false);
  const [loadingDebriefEventId, setLoadingDebriefEventId] = useState<string | null>(null);

  // Nutrition snapshot list from Meu Rastreador Metabólico
  const [wellnessList, setWellnessList] = useState<
    Array<{
      date: string;
      caloriesConsumed?: number | null;
      proteinConsumed?: number | null;
      calorieTarget?: number | null;
      dietGoal?: string | null;
    }>
  >([]);

  const todayStr = getLocalISODate();

  // Generate 7 days for current week
  const weekDays = Array.from({ length: 7 }, (_, i) => {
    const d = new Date(currentWeekStart);
    d.setDate(d.getDate() + i);
    const dateStr = formatDateISO(d);
    return {
      date: d,
      dateStr,
      label: DAYS_OF_WEEK[i],
      dayNumber: d.getDate(),
      isToday: dateStr === todayStr,
    };
  });

  const startDateStr = weekDays[0].dateStr;
  const endDateStr = weekDays[6].dateStr;

  const refreshCalendar = async () => {
    try {
      const res = await fetch(`/api/calendar?startDate=${startDateStr}&endDate=${endDateStr}`);
      if (res.ok) {
        const data = await res.json();
        setEvents(data.events || []);
        if (Array.isArray(data.wellness)) {
          setWellnessList(data.wellness);
        }
      }
    } catch (err) {
      console.error('Falha ao carregar eventos:', err);
    }
  };

  const handleOpenRunningDebrief = async (event: CalendarEventDTO) => {
    try {
      setLoadingDebriefEventId(event.id);
      const res = await fetch(`/api/running/session/link?date=${event.date}`);
      if (!res.ok) throw new Error('Falha ao buscar dados');
      const data = await res.json();
      setDebriefHrZones(data.hrZones || null);

      let foundSession: RunningSessionCandidate | null = null;
      let foundExecution: RunningExecutionCandidate | null = null;

      // Priority 1: Match by referenceModel & referenceId
      if (event.referenceModel === 'RunningSession') {
        const s = (data.sessions as RunningSessionCandidate[] | undefined)?.find((item) => item.id === event.referenceId);
        if (s) {
          foundSession = s;
          foundExecution = s.linkedExecutions?.[0] || null;
        }
      } else if (event.referenceModel === 'RunningExecution') {
        const unlinked = (data.unlinkedExecutions as RunningExecutionCandidate[] | undefined)?.find((item) => item.id === event.referenceId);
        const linked = (data.sessions as RunningSessionCandidate[] | undefined)
          ?.flatMap((s) => s.linkedExecutions || [])
          .find((item) => item.id === event.referenceId);

        const e = unlinked || linked;
        if (e) {
          foundExecution = e;
          if (e.runningSessionId) {
            foundSession = (data.sessions as RunningSessionCandidate[] | undefined)?.find((s) => s.id === e.runningSessionId) || null;
          }
        }
      }

      // Priority 2: Match by date
      if (!foundExecution) {
        const s = (data.sessions as RunningSessionCandidate[] | undefined)?.find(
          (item) => item.scheduledDate === event.date && item.linkedExecutions && item.linkedExecutions.length > 0
        );
        if (s) {
          foundSession = s;
          foundExecution = s.linkedExecutions![0];
        } else {
          const e = (data.unlinkedExecutions as RunningExecutionCandidate[] | undefined)?.find((item) => item.date === event.date);
          if (e) {
            foundExecution = e;
          }
        }
      }

      if (foundExecution) {
        setDebriefSession(foundSession);
        setDebriefExecution(foundExecution);
        setIsDebriefOpen(true);
      } else {
        info('Sem Telemetria', 'Esta corrida não possui telemetria de execução vinculada.');
      }
    } catch (err) {
      console.error('Erro ao abrir estatísticas da corrida:', err);
      error('Erro', 'Não foi possível carregar as estatísticas da corrida.');
    } finally {
      setLoadingDebriefEventId(null);
    }
  };

  const handleRebalanceWeek = async () => {
    setIsRebalancing(true);
    info('Otimizando distribuição semanal com base em corridas e CrossFit...', 'Agendador Inteligente');
    try {
      const res = await fetch('/api/schedule/rebalance', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ anchorDate: weekDays[0].dateStr }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        error(data.error || 'Falha ao rebalancear calendário.', 'Erro');
        return;
      }

      if (data.rebalancedCount > 0) {
        success(
          `${data.rebalancedCount} treino(s) reorganizado(s) harmonicamente!`,
          'Calendário Otimizado'
        );
      } else {
        info(
          'A distribuição atual da semana já é a ideal para recuperação e performance.',
          'Semana Equilibrada'
        );
      }
      await refreshCalendar();
    } catch (err) {
      console.error(err);
      error('Erro ao rebalancear semana.', 'Erro');
    } finally {
      setIsRebalancing(false);
    }
  };

  useEffect(() => {
    let active = true;
    const loadEvents = async () => {
      try {
        const res = await fetch(`/api/calendar?startDate=${startDateStr}&endDate=${endDateStr}`);
        if (!active) return;
        if (res.ok) {
          const data = await res.json();
          setEvents(data.events || []);
          setWellnessList(Array.isArray(data.wellness) ? data.wellness : []);
        }
      } catch (err) {
        console.error('Falha ao carregar eventos:', err);
      }
    };

    loadEvents();

    const handleCustomRefresh = () => {
      loadEvents();
    };
    window.addEventListener('calendar-refresh', handleCustomRefresh);

    return () => {
      active = false;
      window.removeEventListener('calendar-refresh', handleCustomRefresh);
    };
  }, [startDateStr, endDateStr]);

  useEffect(() => {
    if (!moveTarget) return;
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !isMovingEvent) {
        setMoveTarget(null);
      }
    };
    window.addEventListener('keydown', handleEsc);
    return () => window.removeEventListener('keydown', handleEsc);
  }, [moveTarget, isMovingEvent]);

  const moveEventToDate = async (
    eventId: string,
    sourceDate: string | undefined,
    targetDate: string
  ): Promise<boolean> => {
    if (!eventId || !targetDate || sourceDate === targetDate) return false;

    setIsMovingEvent(true);
    try {
      const isOutsideWeek = targetDate < startDateStr || targetDate > endDateStr;
      if (isOutsideWeek) {
        setCurrentWeekStart(getStartOfWeek(new Date(`${targetDate}T12:00:00`)));
      } else {
        setEvents((prev) =>
          prev.map((ev) => (ev.id === eventId ? { ...ev, date: targetDate } : ev))
        );
      }

      const res = await fetch('/api/calendar', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ eventId, newDate: targetDate }),
      });

      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(errData.error || 'Falha ao reagendar treino');
      }

      success(`Treino remarcado para ${targetDate}`, 'Reagendado');
      window.dispatchEvent(new CustomEvent('calendar-refresh'));
      await refreshCalendar();
      return true;
    } catch (err) {
      console.error(err);
      const msg = err instanceof Error ? err.message : 'Não foi possível reagendar o treino.';
      error(msg, 'Erro');
      await refreshCalendar();
      return false;
    } finally {
      setIsMovingEvent(false);
    }
  };

  const handlePrevWeek = () => {
    setCurrentWeekStart((prev) => {
      const next = new Date(prev);
      next.setDate(next.getDate() - 7);
      return next;
    });
  };

  const handleNextWeek = () => {
    setCurrentWeekStart((prev) => {
      const next = new Date(prev);
      next.setDate(next.getDate() + 7);
      return next;
    });
  };

  const handleCurrentWeek = () => {
    setCurrentWeekStart(getStartOfWeek(new Date()));
  };

  // Adjacent week anchor dates for cross-week dragging
  const nextWeekStartDate = new Date(currentWeekStart);
  nextWeekStartDate.setDate(nextWeekStartDate.getDate() + 7);
  const nextMondayStr = formatDateISO(nextWeekStartDate);

  const prevSundayDate = new Date(currentWeekStart);
  prevSundayDate.setDate(prevSundayDate.getDate() - 1);
  const prevSundayStr = formatDateISO(prevSundayDate);

  // Drag-and-drop mechanics
  const handleDragStart = (e: React.DragEvent, event: CalendarEventDTO) => {
    if (event.status !== 'planned') return;
    draggedEventRef.current = event;
    setDraggingEventId(event.id);
    e.dataTransfer.effectAllowed = 'move';
    const payload = JSON.stringify({ eventId: event.id, sourceDate: event.date });
    e.dataTransfer.setData('text/plain', payload);
    try {
      e.dataTransfer.setData('application/json', payload);
    } catch {
      // ignore
    }
  };

  const handleDragEnter = (e: React.DragEvent, dateStr: string) => {
    e.preventDefault();
    e.stopPropagation();
    if (dragOverDate !== dateStr) {
      setDragOverDate(dateStr);
    }
  };

  const handleDragOver = (e: React.DragEvent, dateStr: string) => {
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = 'move';
    if (dragOverDate !== dateStr) {
      setDragOverDate(dateStr);
    }
  };

  const handleDragLeave = (e: React.DragEvent) => {
    e.preventDefault();
    if (!e.currentTarget.contains(e.relatedTarget as Node)) {
      setDragOverDate(null);
    }
  };

  const handleNavButtonDragOver = (e: React.DragEvent, direction: 'prev' | 'next') => {
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = 'move';
    if (navHoverTimeoutRef.current) return;
    navHoverTimeoutRef.current = setTimeout(() => {
      if (direction === 'next') {
        handleNextWeek();
      } else {
        handlePrevWeek();
      }
      navHoverTimeoutRef.current = null;
    }, 450);
  };

  const handleNavButtonDragLeave = () => {
    if (navHoverTimeoutRef.current) {
      clearTimeout(navHoverTimeoutRef.current);
      navHoverTimeoutRef.current = null;
    }
  };

  const handleCrossWeekDrop = async (e: React.DragEvent, targetDate: string, weekShiftDays: number) => {
    e.preventDefault();
    e.stopPropagation();
    setDragOverDate(null);
    setDraggingEventId(null);
    if (navHoverTimeoutRef.current) {
      clearTimeout(navHoverTimeoutRef.current);
      navHoverTimeoutRef.current = null;
    }

    const dragged = draggedEventRef.current;
    draggedEventRef.current = null;

    let eventId = dragged?.id;
    let sourceDate = dragged?.date;

    if (!eventId) {
      const rawData =
        e.dataTransfer.getData('application/json') ||
        e.dataTransfer.getData('text/plain') ||
        e.dataTransfer.getData('text');
      if (rawData) {
        try {
          const parsed = JSON.parse(rawData);
          eventId = parsed.eventId;
          sourceDate = parsed.sourceDate;
        } catch (err) {
          console.error(err);
        }
      }
    }

    if (!eventId || sourceDate === targetDate) return;

    try {
      // Optimistically shift the current week view so the moved workout is immediately visible
      setCurrentWeekStart((prev) => {
        const next = new Date(prev);
        next.setDate(next.getDate() + weekShiftDays);
        return next;
      });

      const res = await fetch('/api/calendar', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ eventId, newDate: targetDate }),
      });

      if (!res.ok) {
        throw new Error('Falha ao reagendar treino');
      }

      success(`Treino movido para ${targetDate}`, 'Reagendado');
      window.dispatchEvent(new CustomEvent('calendar-refresh'));
      refreshCalendar();
    } catch (err) {
      console.error(err);
      error('Não foi possível reagendar o treino.', 'Erro');
      refreshCalendar();
    }
  };

  const handleDrop = async (e: React.DragEvent, targetDate: string) => {
    e.preventDefault();
    e.stopPropagation();
    setDragOverDate(null);
    setDraggingEventId(null);
    if (navHoverTimeoutRef.current) {
      clearTimeout(navHoverTimeoutRef.current);
      navHoverTimeoutRef.current = null;
    }

    const dragged = draggedEventRef.current;
    draggedEventRef.current = null;

    let eventId = dragged?.id;
    let sourceDate = dragged?.date;

    if (!eventId) {
      const rawData =
        e.dataTransfer.getData('application/json') ||
        e.dataTransfer.getData('text/plain') ||
        e.dataTransfer.getData('text');
      if (rawData) {
        try {
          const parsed = JSON.parse(rawData);
          eventId = parsed.eventId;
          sourceDate = parsed.sourceDate;
        } catch (err) {
          console.error(err);
        }
      }
    }

    if (!eventId || sourceDate === targetDate) return;

    try {
      // Optimistic update
      setEvents((prev) =>
        prev.map((ev) => (ev.id === eventId ? { ...ev, date: targetDate } : ev))
      );

      const res = await fetch('/api/calendar', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ eventId, newDate: targetDate }),
      });

      if (!res.ok) {
        throw new Error('Falha ao reagendar treino');
      }

      success(`Treino remarcado para ${targetDate}`, 'Reagendado');
      window.dispatchEvent(new CustomEvent('calendar-refresh'));
      refreshCalendar();
    } catch (err) {
      console.error(err);
      error('Não foi possível reagendar o treino.', 'Erro');
      refreshCalendar();
    }
  };

  // Sport color & icon mappings
  const getSportVisuals = (eventType: string) => {
    switch (eventType) {
      case 'strength':
        return {
          icon: Dumbbell,
          tag: 'Musculação',
          colorClass: 'bg-indigo-950/60 border-indigo-500/40 text-indigo-200 hover:border-indigo-400',
          badgeClass: 'bg-indigo-500/20 text-indigo-300',
          accentColor: '#6366f1',
        };
      case 'running':
        return {
          icon: Footprints,
          tag: 'Corrida',
          colorClass: 'bg-emerald-950/60 border-emerald-500/40 text-emerald-200 hover:border-emerald-400',
          badgeClass: 'bg-emerald-500/20 text-emerald-300',
          accentColor: '#10b981',
        };
      case 'crossfit':
        return {
          icon: Flame,
          tag: 'CrossFit',
          colorClass: 'bg-amber-950/60 border-amber-500/40 text-amber-200 hover:border-amber-400',
          badgeClass: 'bg-amber-500/20 text-amber-300',
          accentColor: '#f59e0b',
        };
      case 'swimming':
        return {
          icon: Waves,
          tag: 'Natação',
          colorClass: 'bg-cyan-950/60 border-cyan-500/40 text-cyan-200 hover:border-cyan-400',
          badgeClass: 'bg-cyan-500/20 text-cyan-300',
          accentColor: '#06b6d4',
        };
      default:
        return {
          icon: CalendarIcon,
          tag: 'Atividade',
          colorClass: 'bg-slate-900/60 border-slate-700/60 text-slate-300 hover:border-slate-500',
          badgeClass: 'bg-slate-800 text-slate-300',
          accentColor: '#64748b',
        };
    }
  };

  // Week volume summaries
  const strengthCount = events.filter((e) => e.eventType === 'strength').length;
  const runningCount = events.filter((e) => e.eventType === 'running').length;
  const crossCount = events.filter((e) => ['crossfit', 'swimming', 'cycling'].includes(e.eventType)).length;
  const weeklyTotalCalories = events
    .filter((e) => e.status === 'completed' && e.caloriesBurned)
    .reduce((sum, e) => sum + (e.caloriesBurned || 0), 0);

  return (
    <div className="glass-card p-5 space-y-5">
      {/* Header & Controls */}
      <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 border-b border-slate-800/80 pb-4">
        <div className="flex items-center gap-2.5">
          <div className="w-8 h-8 rounded-xl bg-indigo-500/10 border border-indigo-500/20 flex items-center justify-center text-indigo-400">
            <CalendarIcon className="w-4 h-4" />
          </div>
          <div>
            <h3 className="text-base font-bold text-slate-100 flex items-center gap-2">
              Agenda Semanal
            </h3>
            <p className="text-xs text-slate-400">
              {weekDays[0].dayNumber} a {weekDays[6].dayNumber} de{' '}
              {weekDays[6].date.toLocaleDateString('pt-BR', { month: 'long', year: 'numeric' })}
            </p>
          </div>
        </div>

        {/* Navigation buttons */}
        <div className="flex items-center gap-2 w-full sm:w-auto justify-between sm:justify-end">
          <div className="flex items-center gap-1 bg-slate-900/80 p-1 rounded-xl border border-slate-800">
            <button
              type="button"
              onClick={handlePrevWeek}
              onDragOver={(e) => handleNavButtonDragOver(e, 'prev')}
              onDragLeave={handleNavButtonDragLeave}
              onDrop={(e) => handleCrossWeekDrop(e, prevSundayStr, -7)}
              className={`p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 transition ${
                draggingEventId ? 'ring-1 ring-indigo-500/50' : ''
              }`}
              title="Semana anterior (segure o treino aqui para voltar a semana ou solte para mover para Domingo)"
            >
              <ChevronLeft className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={handleCurrentWeek}
              className="px-2.5 py-1 text-xs font-semibold text-slate-300 hover:text-white rounded-lg hover:bg-slate-800 transition"
            >
              Hoje
            </button>
            <button
              type="button"
              onClick={handleNextWeek}
              onDragOver={(e) => handleNavButtonDragOver(e, 'next')}
              onDragLeave={handleNavButtonDragLeave}
              onDrop={(e) => handleCrossWeekDrop(e, nextMondayStr, 7)}
              className={`p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 transition ${
                draggingEventId ? 'ring-1 ring-indigo-500/50' : ''
              }`}
              title="Próxima semana (segure o treino aqui para avançar a semana ou solte para mover para Segunda)"
            >
              <ChevronRight className="w-4 h-4" />
            </button>
          </div>

          <button
            type="button"
            onClick={handleRebalanceWeek}
            disabled={isRebalancing}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold bg-indigo-500/10 border border-indigo-500/30 text-indigo-300 hover:bg-indigo-500/20 hover:border-indigo-400 transition cursor-pointer disabled:opacity-50"
            title="Rebalancear dias de musculação inteligentemente considerando dias livres, corridas e CrossFit"
          >
            <Sparkles className={`w-3.5 h-3.5 text-indigo-400 ${isRebalancing ? 'animate-spin' : ''}`} />
            <span>{isRebalancing ? 'Otimizando...' : 'Rebalancear'}</span>
          </button>

          <button
            type="button"
            onClick={() => setIsRecurringModalOpen(true)}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold bg-amber-500/10 border border-amber-500/30 text-amber-300 hover:bg-amber-500/20 hover:border-amber-400 transition cursor-pointer"
            title="Pré-programar CrossFit ou treinos recorrentes em dias fixos da semana"
          >
            <Flame className="w-3.5 h-3.5 text-amber-400" />
            <span>CrossFit Recorrente</span>
          </button>

          <button
            type="button"
            onClick={() => setIsPauseModalOpen(true)}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold bg-sky-500/10 border border-sky-500/30 text-sky-300 hover:bg-sky-500/20 hover:border-sky-400 transition cursor-pointer"
            title="Programar pausa, férias, viagem ou doença para abonar treinos e congelar sequência"
          >
            <Plane className="w-3.5 h-3.5 text-sky-400" />
            <span>Pausar / Viagem</span>
          </button>

          <button
            type="button"
            onClick={() => setIsCrossModalOpen(true)}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold bg-amber-500/10 border border-amber-500/30 text-amber-300 hover:bg-amber-500/20 hover:border-amber-400 transition"
          >
            <Plus className="w-3.5 h-3.5 text-amber-400" />
            <span>+ Registrar Atividade</span>
          </button>

          {onToggleMonthly && (
            <button
              type="button"
              onClick={onToggleMonthly}
              className={`px-3 py-1.5 rounded-xl text-xs font-semibold border transition ${
                isMonthlyOpen
                  ? 'bg-indigo-600 text-white border-indigo-500'
                  : 'bg-slate-900 border-slate-800 text-slate-300 hover:border-slate-700'
              }`}
            >
              {isMonthlyOpen ? 'Fechar Mês' : 'Visão Mensal'}
            </button>
          )}
        </div>
      </div>

      {/* 7-Day Agenda Columns */}
      <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 lg:grid-cols-7 gap-3">
        {weekDays.map((day) => {
          const dayEvents = events.filter((e) => e.date === day.dateStr);
          const isOver = dragOverDate === day.dateStr;

          return (
            <div
              key={day.dateStr}
              onDragEnter={(e) => handleDragEnter(e, day.dateStr)}
              onDragOver={(e) => handleDragOver(e, day.dateStr)}
              onDragLeave={handleDragLeave}
              onDrop={(e) => handleDrop(e, day.dateStr)}
              className={`flex flex-col rounded-2xl p-3 min-h-[190px] transition-all duration-200 border ${
                isOver
                  ? 'border-indigo-400 bg-indigo-950/30 scale-[1.02]'
                  : day.isToday
                    ? 'border-indigo-500/50 bg-slate-900/90 shadow-md shadow-indigo-500/10'
                    : 'border-slate-800/80 bg-slate-900/40 hover:bg-slate-900/60'
              }`}
            >
              {/* Day Header */}
              <div className="flex items-center justify-between pb-2 mb-2 border-b border-slate-800/60">
                <span className="text-xs font-medium text-slate-400">{day.label}</span>
                <span
                  className={`text-xs font-bold w-6 h-6 rounded-full flex items-center justify-center ${
                    day.isToday
                      ? 'bg-indigo-600 text-white shadow-sm'
                      : 'text-slate-300 bg-slate-800/60'
                  }`}
                >
                  {day.dayNumber}
                </span>
              </div>

              {/* Nutrition Snapshot (Meu Rastreador Metabólico) */}
              {(() => {
                const dayNutrition = wellnessList.find((w) => w.date === day.dateStr);
                if (!dayNutrition || (dayNutrition.caloriesConsumed == null && dayNutrition.calorieTarget == null)) {
                  return null;
                }
                const consumed = dayNutrition.caloriesConsumed ?? 0;
                const target = dayNutrition.calorieTarget ?? 0;
                const protein = dayNutrition.proteinConsumed;
                return (
                  <div
                    className="mb-2 px-2 py-1 rounded-lg bg-emerald-500/10 border border-emerald-500/25 text-[10px] text-emerald-300 flex items-center justify-between shadow-xs select-none"
                    title={`Rastreador Metabólico: ${consumed} kcal consumidas de ${target} kcal meta${protein ? ` • ${protein}g proteína` : ''}`}
                  >
                    <span className="flex items-center gap-1 font-mono font-medium">
                      <span className="text-[11px]">🍽️</span>
                      <span>{consumed}{target > 0 ? `/${target}` : ''} kcal</span>
                    </span>
                    {protein != null && protein > 0 && (
                      <span className="font-semibold text-emerald-400 font-mono">
                        {protein}g P
                      </span>
                    )}
                  </div>
                );
              })()}

              {/* Day Events Stack */}
              <div className="flex-1 space-y-2">
                {dayEvents.length === 0 ? (
                  <div className="h-full flex items-center justify-center py-6 text-center pointer-events-none">
                    <span className="text-[11px] text-slate-600 italic">Descanso / Livre</span>
                  </div>
                ) : (
                  dayEvents.map((event) => {
                    const visuals = getSportVisuals(event.eventType);
                    const SportIcon = visuals.icon;
                    const isCompleted = event.status === 'completed';
                    const isSkipped = event.status === 'skipped';
                    const isExcused = event.status === 'excused';
                    const isPlanned = event.status === 'planned';

                    return (
                      <div
                        key={event.id}
                        draggable={isPlanned}
                        onDragStart={(e) => handleDragStart(e, event)}
                        onDragEnd={() => {
                          setDraggingEventId(null);
                          setDragOverDate(null);
                          if (navHoverTimeoutRef.current) {
                            clearTimeout(navHoverTimeoutRef.current);
                            navHoverTimeoutRef.current = null;
                          }
                        }}
                        className={`group relative rounded-xl border p-2.5 text-xs transition-all duration-200 select-none ${
                          isPlanned ? 'cursor-grab active:cursor-grabbing border-dashed' : ''
                        } ${
                          isExcused
                            ? 'opacity-65 border-dashed border-sky-500/30 bg-sky-950/20'
                            : isSkipped
                              ? 'opacity-30 line-through grayscale border-slate-800 bg-slate-900/40'
                              : isCompleted
                                ? 'opacity-100 border-solid ' + visuals.colorClass
                                : visuals.colorClass
                        } ${draggingEventId === event.id ? 'opacity-40 scale-95' : ''}`}
                      >
                        {/* Event Content */}
                        <div className="flex items-start justify-between gap-1.5 pointer-events-none">
                          <div className="flex items-center gap-1.5 min-w-0">
                            <SportIcon className="w-3.5 h-3.5 shrink-0" />
                            <span className="font-semibold truncate text-[11px] text-slate-100">
                              {event.title}
                            </span>
                          </div>
                          {isPlanned && (
                            <GripVertical className="w-3 h-3 text-slate-500 opacity-0 group-hover:opacity-100 transition-opacity shrink-0" />
                          )}
                        </div>

                        {/* Status Footer */}
                        <div className="mt-2 flex items-center justify-between text-[10px]">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <span className={`px-1.5 py-0.5 rounded-md font-medium ${visuals.badgeClass}`}>
                              {visuals.tag}
                            </span>
                            {isCompleted && event.caloriesBurned != null && event.caloriesBurned > 0 && (
                              <span
                                className="px-1.5 py-0.5 rounded-md font-semibold text-[10px] bg-amber-500/10 text-amber-300 border border-amber-500/20 flex items-center gap-0.5"
                                title={`Gasto estimado: ${event.caloriesBurned} kcal`}
                              >
                                <span>🔥</span>
                                <span>{event.caloriesBurned} kcal</span>
                              </span>
                            )}
                          </div>

                          <div className="flex items-center gap-1">
                            {isExcused && (
                              <span className="px-1.5 py-0.5 rounded-md font-semibold text-[10px] bg-sky-500/15 text-sky-300 border border-sky-500/25">
                                Em Pausa
                              </span>
                            )}
                            {isCompleted && (
                              <div className="flex items-center gap-1.5">
                                <span className="flex items-center gap-0.5 text-emerald-400 font-semibold">
                                  <CheckCircle2 className="w-3 h-3" />
                                  <span>Feito</span>
                                </span>
                                {event.eventType === 'running' && (
                                  <>
                                    <button
                                      type="button"
                                      onClick={() => handleOpenRunningDebrief(event)}
                                      disabled={loadingDebriefEventId === event.id}
                                      className="text-[10px] text-emerald-300 hover:text-white font-bold transition px-1.5 py-0.5 rounded bg-emerald-500/20 hover:bg-emerald-500/30 border border-emerald-500/40 cursor-pointer flex items-center gap-1 disabled:opacity-50"
                                      title="Ver estatísticas e debriefing da corrida contra a meta"
                                    >
                                      {loadingDebriefEventId === event.id ? '...' : '📊 Stats'}
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => {
                                        setLinkTarget({
                                          executionId: event.referenceModel === 'RunningExecution' ? event.referenceId : null,
                                          sessionId: event.referenceModel === 'RunningSession' ? event.referenceId : null,
                                          date: event.date,
                                        });
                                        setIsLinkOpen(true);
                                      }}
                                      className="text-[10px] text-emerald-400 hover:text-emerald-300 font-bold transition px-1.5 py-0.5 rounded bg-emerald-500/10 hover:bg-emerald-500/20 border border-emerald-500/30 cursor-pointer"
                                      title="Vincular ou alterar vínculo desta corrida no plano"
                                    >
                                      🔗 Link
                                    </button>
                                  </>
                                )}
                              </div>
                            )}
                            {isSkipped && (
                              <div className="flex items-center gap-1.5">
                                <span className="flex items-center gap-0.5 text-slate-500">
                                  <XCircle className="w-3 h-3" />
                                  <span>Pulado</span>
                                </span>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setUnskipTarget(event);
                                    setIsUnskipOpen(true);
                                  }}
                                  className="text-indigo-400 hover:text-indigo-300 font-bold transition-colors px-1.5 py-0.5 rounded bg-indigo-500/10 hover:bg-indigo-500/20 border border-indigo-500/30 cursor-pointer"
                                  title="Despular treino e reverter para planejado"
                                >
                                  Despular
                                </button>
                              </div>
                            )}
                            {isPlanned && (
                              <div className="flex items-center gap-1">
                                {event.eventType === 'running' && (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setLinkTarget({
                                        sessionId: event.referenceModel === 'RunningSession' ? event.referenceId : null,
                                        date: event.date,
                                      });
                                      setIsLinkOpen(true);
                                    }}
                                    className="text-emerald-400 hover:text-emerald-300 font-medium transition-colors px-1 py-0.5 rounded hover:bg-emerald-500/10 cursor-pointer text-[10px]"
                                    title="Vincular atividade Strava a esta sessão planejada"
                                  >
                                    🔗 Link
                                  </button>
                                )}
                                <button
                                  type="button"
                                  onClick={() => {
                                    setMoveTarget(event);
                                    setCustomMoveDate(event.date);
                                  }}
                                  className="inline-flex items-center gap-0.5 text-indigo-300 hover:text-indigo-200 transition-colors px-1.5 py-0.5 rounded hover:bg-indigo-500/15 cursor-pointer"
                                  title="Mover treino para outro dia"
                                  aria-label={`Mover ${event.title} para outro dia`}
                                >
                                  <ArrowLeftRight className="w-2.5 h-2.5" />
                                  <span>Mover</span>
                                </button>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setSkipTarget(event);
                                    setIsSkipOpen(true);
                                  }}
                                  className="text-slate-400 hover:text-amber-300 transition-colors px-1 py-0.5 rounded hover:bg-slate-800/80 cursor-pointer"
                                  title="Pular treino"
                                >
                                  Pular
                                </button>
                              </div>
                            )}
                          </div>
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            </div>
          );
        })}
      </div>

      {/* Cross-Week Quick Drop Zones (Active when dragging an event, positioned below columns so 0 layout shift occurs) */}
      {draggingEventId && (
        <div className="flex flex-col sm:flex-row items-center gap-2 p-2.5 rounded-2xl bg-indigo-950/40 border border-indigo-500/40 animate-fadeSlideIn">
          <div
            onDragEnter={(e) => handleDragEnter(e, prevSundayStr)}
            onDragOver={(e) => handleDragOver(e, prevSundayStr)}
            onDragLeave={handleDragLeave}
            onDrop={(e) => handleCrossWeekDrop(e, prevSundayStr, -7)}
            className={`flex-1 w-full py-2.5 px-3 rounded-xl border-2 border-dashed text-center transition flex items-center justify-center gap-2 cursor-pointer ${
              dragOverDate === prevSundayStr
                ? 'border-indigo-400 bg-indigo-600/30 text-indigo-100 font-bold scale-[1.01]'
                : 'border-slate-700 bg-slate-900/60 text-slate-300 hover:border-slate-500'
            }`}
          >
            <ChevronLeft className="w-4 h-4 text-indigo-400 shrink-0 pointer-events-none" />
            <span className="text-xs pointer-events-none">
              Solte aqui para mover para o <strong>Domingo Anterior ({prevSundayStr.split('-')[2]}/{prevSundayStr.split('-')[1]})</strong>
            </span>
          </div>

          <div
            onDragEnter={(e) => handleDragEnter(e, nextMondayStr)}
            onDragOver={(e) => handleDragOver(e, nextMondayStr)}
            onDragLeave={handleDragLeave}
            onDrop={(e) => handleCrossWeekDrop(e, nextMondayStr, 7)}
            className={`flex-1 w-full py-2.5 px-3 rounded-xl border-2 border-dashed text-center transition flex items-center justify-center gap-2 cursor-pointer ${
              dragOverDate === nextMondayStr
                ? 'border-emerald-400 bg-emerald-600/30 text-emerald-100 font-bold scale-[1.01]'
                : 'border-slate-700 bg-slate-900/60 text-slate-300 hover:border-slate-500'
            }`}
          >
            <span className="text-xs pointer-events-none">
              Solte aqui para mover para a <strong>Próxima Segunda ({nextMondayStr.split('-')[2]}/{nextMondayStr.split('-')[1]})</strong>
            </span>
            <ChevronRight className="w-4 h-4 text-emerald-400 shrink-0 pointer-events-none" />
          </div>
        </div>
      )}

      {/* Weekly Volume Totals Footer */}
      <div className="pt-3 border-t border-slate-800/80 flex flex-wrap items-center justify-between gap-3 text-xs text-slate-400">
        <div className="flex items-center gap-4">
          <span className="flex items-center gap-1.5 text-slate-300">
            <Dumbbell className="w-3.5 h-3.5 text-indigo-400" />
            <strong className="text-indigo-300">{strengthCount}</strong> musculação
          </span>
          <span className="flex items-center gap-1.5 text-slate-300">
            <Footprints className="w-3.5 h-3.5 text-emerald-400" />
            <strong className="text-emerald-300">{runningCount}</strong> corrida
          </span>
          <span className="flex items-center gap-1.5 text-slate-300">
            <Flame className="w-3.5 h-3.5 text-amber-400" />
            <strong className="text-amber-300">{crossCount}</strong> cross-training
          </span>
          {weeklyTotalCalories > 0 && (
            <span
              className="flex items-center gap-1.5 text-amber-300 font-semibold bg-amber-500/10 px-2 py-0.5 rounded-lg border border-amber-500/20"
              title="Gasto calórico total dos treinos completados nesta semana"
            >
              <Flame className="w-3.5 h-3.5 text-amber-400" />
              <span>{weeklyTotalCalories.toLocaleString('pt-BR')} kcal queimadas</span>
            </span>
          )}
          {(() => {
            const weeklyConsumed = wellnessList.reduce((acc, curr) => acc + (curr.caloriesConsumed || 0), 0);
            if (weeklyConsumed === 0) return null;
            return (
              <span
                className="flex items-center gap-1.5 text-emerald-300 font-semibold bg-emerald-500/10 px-2 py-0.5 rounded-lg border border-emerald-500/20"
                title="Calorias totais consumidas nesta semana sincronizadas do Meu Rastreador Metabólico"
              >
                <span>🍽️</span>
                <span>{weeklyConsumed.toLocaleString('pt-BR')} kcal ingeridas</span>
              </span>
            );
          })()}
        </div>
        <div className="text-[11px] text-slate-500 italic">
          💡 Dica: Arraste os treinos ou toque em &quot;Mover&quot; para reagendar entre os dias.
        </div>
      </div>

      {/* Touch & Keyboard Reschedule Modal */}
      {moveTarget && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="move-event-title"
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm animate-in fade-in duration-200"
        >
          <div className="relative w-full max-w-md rounded-2xl border border-slate-800 bg-slate-900/95 p-6 shadow-2xl backdrop-blur-xl space-y-4">
            <div className="flex items-center justify-between pb-3 border-b border-slate-800">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-xl bg-indigo-500/15 border border-indigo-500/30 flex items-center justify-center text-indigo-400">
                  <ArrowLeftRight className="w-4 h-4" />
                </div>
                <div>
                  <h3 id="move-event-title" className="text-base font-bold text-slate-100">
                    Mover Treino
                  </h3>
                  <p className="text-xs text-slate-400 truncate max-w-[240px]">
                    {moveTarget.title} ({moveTarget.date})
                  </p>
                </div>
              </div>
              <button
                type="button"
                disabled={isMovingEvent}
                onClick={() => setMoveTarget(null)}
                aria-label="Fechar modal de reagendamento"
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-200 hover:bg-slate-800 transition cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="space-y-3">
              <span className="text-[11px] font-bold uppercase tracking-wider text-slate-400 block">
                Atalho Rápido (Semana Atual)
              </span>
              <div className="grid grid-cols-7 gap-1.5">
                {weekDays.map((day) => {
                  const isCurrentDay = day.dateStr === moveTarget.date;
                  const isPastDay = day.dateStr < todayStr;
                  return (
                    <button
                      key={day.dateStr}
                      type="button"
                      disabled={isMovingEvent || isCurrentDay || isPastDay}
                      onClick={async () => {
                        const ok = await moveEventToDate(moveTarget.id, moveTarget.date, day.dateStr);
                        if (ok) setMoveTarget(null);
                      }}
                      className={`flex flex-col items-center justify-center py-2 px-1 rounded-xl border text-xs transition cursor-pointer disabled:cursor-not-allowed ${
                        isCurrentDay
                          ? 'bg-indigo-600/30 border-indigo-400 text-indigo-200 font-bold'
                          : isPastDay
                            ? 'bg-slate-950/40 border-slate-800/60 text-slate-600 opacity-50'
                            : 'bg-slate-950/80 border-slate-700 hover:border-indigo-400 hover:bg-indigo-500/15 text-slate-200'
                      }`}
                    >
                      <span className="text-[10px] text-slate-400">{day.label}</span>
                      <span className="font-bold">{day.dayNumber}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="space-y-2 pt-2 border-t border-slate-800/80">
              <label htmlFor="move-custom-date" className="text-[11px] font-bold uppercase tracking-wider text-slate-400 block">
                Ou Escolha Qualquer Data
              </label>
              <div className="flex items-center gap-2">
                <input
                  id="move-custom-date"
                  type="date"
                  min={todayStr}
                  value={customMoveDate}
                  onChange={(e) => setCustomMoveDate(e.target.value)}
                  className="flex-1 bg-slate-950 border border-slate-700 text-slate-100 rounded-xl px-3 py-2 text-xs font-semibold focus:border-indigo-400 outline-none"
                />
                <button
                  type="button"
                  disabled={isMovingEvent || !customMoveDate || customMoveDate === moveTarget.date}
                  onClick={async () => {
                    const ok = await moveEventToDate(moveTarget.id, moveTarget.date, customMoveDate);
                    if (ok) setMoveTarget(null);
                  }}
                  className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-bold transition disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
                >
                  {isMovingEvent ? 'Movendo...' : 'Confirmar Data'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Skip Workout Dialog */}
      <SkipWorkoutDialog
        isOpen={isSkipOpen}
        onClose={() => {
          setIsSkipOpen(false);
          setSkipTarget(null);
        }}
        event={skipTarget}
        onSuccess={refreshCalendar}
      />

      {/* Unskip Workout Dialog */}
      <UnskipWorkoutDialog
        isOpen={isUnskipOpen}
        onClose={() => {
          setIsUnskipOpen(false);
          setUnskipTarget(null);
        }}
        event={unskipTarget}
        onSuccess={refreshCalendar}
      />

      {/* Cross-Training Modal */}
      <CrossTrainingModal
        isOpen={isCrossModalOpen}
        onClose={() => setIsCrossModalOpen(false)}
        onSuccess={refreshCalendar}
      />

      {/* Preventive Pause / Travel Modal (Decision 4 - 3A Full Pause) */}
      <TrainingGapModal
        isOpen={isPauseModalOpen}
        mode="active_pause"
        today={todayStr}
        initialStartDate={todayStr}
        initialEndDate={todayStr}
        initialReasons={['travel']}
        onClose={() => setIsPauseModalOpen(false)}
        onSaved={() => {
          refreshCalendar();
        }}
      />

      {/* Recurring Cross-Training Modal */}
      <RecurringCrossTrainingModal
        isOpen={isRecurringModalOpen}
        onClose={() => setIsRecurringModalOpen(false)}
        onSuccess={refreshCalendar}
      />

      {/* Link Running Session Modal */}
      <LinkRunningSessionModal
        isOpen={isLinkOpen}
        onClose={() => {
          setIsLinkOpen(false);
          setLinkTarget(null);
        }}
        initialExecutionId={linkTarget?.executionId}
        initialSessionId={linkTarget?.sessionId}
        initialDate={linkTarget?.date}
        onSuccess={refreshCalendar}
      />

      {/* Running Performance Debrief Modal */}
      <RunningDebriefModal
        isOpen={isDebriefOpen}
        onClose={() => setIsDebriefOpen(false)}
        session={debriefSession}
        execution={debriefExecution}
        hrZones={debriefHrZones}
      />
    </div>
  );
}
