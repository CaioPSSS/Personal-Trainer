'use client';

import React, { useState, useEffect, useCallback } from 'react';
import {
  Plane,
  Thermometer,
  Bandage,
  Briefcase,
  ShieldCheck,
  Sparkles,
  Calendar,
  X,
  Loader2,
  CheckCircle2,
  RefreshCw,
  PauseCircle,
  AlertTriangle,
} from 'lucide-react';
import { useToast } from './ToastProvider';
import type {
  ActiveReturnRampState,
  DetectedUnexplainedGap,
  GapReason,
  TrainingGapSeverity,
  TrainingGapSummaryItem,
} from '@/lib/training-gaps/return-ramp';

interface TrainingGapsResponse {
  today: string;
  activePause: TrainingGapSummaryItem | null;
  activeReturnRamp: ActiveReturnRampState;
  detectedUnexplainedGap: DetectedUnexplainedGap | null;
  lastActivityDate: string | null;
  daysSinceLastActivity: number | null;
  recentGaps: TrainingGapSummaryItem[];
}

const REASON_OPTIONS: Array<{
  id: GapReason;
  label: string;
  description: string;
  icon: typeof Plane;
  activeClass: string;
}> = [
  {
    id: 'travel',
    label: 'Viagem / Férias',
    description: 'Pausa saudável longe da rotina',
    icon: Plane,
    activeClass: 'border-sky-400/60 bg-sky-500/15 text-sky-200',
  },
  {
    id: 'illness',
    label: 'Doença',
    description: 'Gripe, virose ou infecção',
    icon: Thermometer,
    activeClass: 'border-rose-400/60 bg-rose-500/15 text-rose-200',
  },
  {
    id: 'injury',
    label: 'Lesão / Dor',
    description: 'Desconforto articular ou muscular',
    icon: Bandage,
    activeClass: 'border-amber-400/60 bg-amber-500/15 text-amber-200',
  },
  {
    id: 'routine',
    label: 'Trabalho / Rotina',
    description: 'Plantões, prazos ou compromissos',
    icon: Briefcase,
    activeClass: 'border-purple-400/60 bg-purple-500/15 text-purple-200',
  },
];

function formatShortBR(isoDate?: string | null): string {
  if (!isoDate || !isoDate.includes('-')) return '--';
  const [, month, day] = isoDate.split('-');
  return `${day}/${month}`;
}

export interface TrainingGapModalProps {
  isOpen: boolean;
  mode: 'return' | 'active_pause';
  today: string;
  initialStartDate?: string;
  initialEndDate?: string;
  initialReasons?: GapReason[];
  onClose: () => void;
  onSaved: (options?: { rebuildTriggered?: boolean }) => void;
}

export function TrainingGapModal(props: TrainingGapModalProps) {
  if (!props.isOpen) return null;
  const formKey = `${props.mode}::${props.initialStartDate ?? props.today}::${props.initialEndDate ?? props.today}::${(props.initialReasons ?? []).join(',')}`;
  return <TrainingGapModalInner key={formKey} {...props} />;
}

function TrainingGapModalInner({
  isOpen,
  mode,
  today,
  initialStartDate,
  initialEndDate,
  initialReasons = [],
  onClose,
  onSaved,
}: TrainingGapModalProps) {
  const { success, error: toastError } = useToast();

  const [startDate, setStartDate] = useState(initialStartDate || today);
  const [endDate, setEndDate] = useState(initialEndDate || today);
  const [reasons, setReasons] = useState<GapReason[]>(
    initialReasons.length > 0 ? initialReasons : mode === 'active_pause' ? ['travel'] : []
  );
  const [severity, setSeverity] = useState<TrainingGapSeverity>('moderate_severe');
  const [symptomFreeConfirmed, setSymptomFreeConfirmed] = useState(true);
  const [returnWeightKg, setReturnWeightKg] = useState('');
  const [notes, setNotes] = useState('');
  const [rebuildCyclesAfterSave, setRebuildCyclesAfterSave] = useState(false);
  const [rebuildRunning, setRebuildRunning] = useState(true);
  const [rebuildStrength, setRebuildStrength] = useState(true);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [progressText, setProgressText] = useState<string | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !isSubmitting) onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, isSubmitting, onClose]);

  const hasIllness = reasons.includes('illness');
  const hasInjury = reasons.includes('injury');

  const toggleReason = (id: GapReason) => {
    setReasons((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!startDate || !endDate || endDate < startDate) {
      toastError('Informe um intervalo de datas válido (início ≤ fim).');
      return;
    }

    setIsSubmitting(true);
    setProgressText(
      mode === 'active_pause'
        ? 'Salvando pausa e abonando treinos planejados...'
        : 'Registrando retorno e ativando Rampa Determinística...'
    );

    try {
      const res = await fetch('/api/training-gaps', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          startDate,
          endDate,
          reasons: reasons.length > 0 ? reasons : ['unspecified'],
          severity: hasIllness || hasInjury ? severity : null,
          symptomFreeConfirmed: hasIllness ? symptomFreeConfirmed : true,
          returnWeightKg: returnWeightKg.trim() !== '' ? Number(returnWeightKg) : null,
          notes: notes.trim() || null,
          mode: mode === 'active_pause' ? 'active_pause' : 'returning',
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || 'Falha ao registrar pausa.');
      }

      const excusedInfo =
        typeof data.excusedCount === 'number' && data.excusedCount > 0
          ? ` (${data.excusedCount} sessão(ões) abonada(s))`
          : '';

      if (mode === 'return' && rebuildCyclesAfterSave && (rebuildRunning || rebuildStrength)) {
        // Strategy B: Rebuild selected cycles in optimal order (1st Running -> 2nd Strength)
        const rebuildErrors: string[] = [];
        const rebuiltModules: string[] = [];

        if (rebuildRunning) {
          setProgressText('Running Coach AI gerando ciclo de readaptação (Zona 1–2 na Sem 1)...');
          try {
            const runRes = await fetch('/api/running/generate', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({}),
            });
            if (!runRes.ok) {
              const errBody = await runRes.json().catch(() => ({}));
              rebuildErrors.push(`Corrida: ${errBody.error || 'não foi possível gerar.'}`);
            } else {
              rebuiltModules.push('Corrida');
            }
          } catch {
            rebuildErrors.push('Corrida: falha de conexão.');
          }
        }

        if (rebuildStrength) {
          setProgressText('Master Coach AI reconstruindo mesociclo compatível com a Rampa...');
          try {
            const strRes = await fetch('/api/coach/master/generate', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({}),
            });
            if (!strRes.ok) {
              const errBody = await strRes.json().catch(() => ({}));
              rebuildErrors.push(`Musculação: ${errBody.error || 'não foi possível gerar.'}`);
            } else {
              rebuiltModules.push('Musculação');
            }
          } catch {
            rebuildErrors.push('Musculação: falha de conexão.');
          }
        }

        if (rebuildErrors.length === 0) {
          success(
            `Retorno registrado${excusedInfo} e novo(s) ciclo(s) de ${rebuiltModules.join(' e ')} gerado(s)!`,
            'Bem-vindo de volta'
          );
        } else {
          success(
            `Retorno registrado${excusedInfo} e Rampa ativada. Aviso na reconstrução: ${rebuildErrors.join(' ')}`,
            'Retorno Ativado'
          );
        }
        window.dispatchEvent(new CustomEvent('calendar-refresh'));
        window.dispatchEvent(new CustomEvent('training-gap-refresh'));
        onSaved({ rebuildTriggered: true });
        onClose();
        return;
      }

      success(
        mode === 'active_pause'
          ? `Pausa programada de ${formatShortBR(startDate)} a ${formatShortBR(endDate)}${excusedInfo}. O feed .ics e a aderência foram atualizados!`
          : `Retorno registrado${excusedInfo}! Sua Rampa Determinística de readaptação já está ativa.`,
        mode === 'active_pause' ? 'Pausa Ativada' : 'Rampa Ativada'
      );

      window.dispatchEvent(new CustomEvent('calendar-refresh'));
      window.dispatchEvent(new CustomEvent('training-gap-refresh'));
      onSaved({ rebuildTriggered: false });
      onClose();
    } catch (err) {
      toastError(err instanceof Error ? err.message : 'Erro ao salvar pausa.');
    } finally {
      setIsSubmitting(false);
      setProgressText(null);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/80 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-labelledby="training-gap-modal-title"
    >
      <form
        onSubmit={handleSubmit}
        className="w-full max-w-xl max-h-[90vh] overflow-y-auto rounded-2xl border border-slate-800 bg-slate-900 p-5 sm:p-6 shadow-2xl space-y-5"
      >
        <div className="flex items-start justify-between gap-3 border-b border-slate-800 pb-4">
          <div className="flex items-center gap-3">
            <div
              className={`w-10 h-10 rounded-xl border flex items-center justify-center shrink-0 ${
                mode === 'active_pause'
                  ? 'bg-sky-500/15 border-sky-500/30 text-sky-300'
                  : 'bg-emerald-500/15 border-emerald-500/30 text-emerald-300'
              }`}
            >
              {mode === 'active_pause' ? (
                <Plane className="w-5 h-5" />
              ) : (
                <ShieldCheck className="w-5 h-5" />
              )}
            </div>
            <div>
              <h3
                id="training-gap-modal-title"
                className="text-base font-extrabold text-slate-100"
              >
                {mode === 'active_pause'
                  ? 'Programar Pausa / Modo Viagem'
                  : 'Configurar Retorno Pós-Pausa'}
              </h3>
              <p className="text-xs text-slate-400">
                {mode === 'active_pause'
                  ? 'Bloqueia novos agendamentos, limpa o feed .ics e protege sua aderência e streak.'
                  : 'Tudo opcional — você escolhe quanto quer detalhar para calibrar a Rampa e a IA.'}
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={isSubmitting}
            onClick={onClose}
            aria-label="Fechar"
            className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 disabled:opacity-40 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Date Range */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div className="space-y-1">
            <label htmlFor="gap-start-date" className="text-xs font-semibold text-slate-300 flex items-center gap-1.5">
              <Calendar className="w-3.5 h-3.5 text-indigo-400" />
              Início da Pausa
            </label>
            <input
              id="gap-start-date"
              type="date"
              value={startDate}
              disabled={isSubmitting}
              onChange={(e) => setStartDate(e.target.value)}
              className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-100 font-mono outline-none focus:border-indigo-500"
            />
          </div>
          <div className="space-y-1">
            <label htmlFor="gap-end-date" className="text-xs font-semibold text-slate-300 flex items-center gap-1.5">
              <Calendar className="w-3.5 h-3.5 text-indigo-400" />
              Fim da Pausa
            </label>
            <input
              id="gap-end-date"
              type="date"
              min={startDate}
              value={endDate}
              disabled={isSubmitting}
              onChange={(e) => setEndDate(e.target.value)}
              className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-100 font-mono outline-none focus:border-indigo-500"
            />
          </div>
        </div>

        {/* Multi-Select Reason Chips */}
        <div className="space-y-2">
          <span className="text-xs font-semibold text-slate-300 block">
            Motivo(s) — pode marcar mais de um (opcional)
          </span>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            {REASON_OPTIONS.map((opt) => {
              const Icon = opt.icon;
              const selected = reasons.includes(opt.id);
              return (
                <button
                  key={opt.id}
                  type="button"
                  disabled={isSubmitting}
                  onClick={() => toggleReason(opt.id)}
                  className={`flex items-start gap-2.5 p-3 rounded-xl border text-left transition cursor-pointer ${
                    selected
                      ? opt.activeClass
                      : 'border-slate-800 bg-slate-950/60 text-slate-300 hover:border-slate-700'
                  }`}
                >
                  <Icon className="w-4 h-4 mt-0.5 shrink-0" />
                  <div>
                    <div className="text-xs font-bold">{opt.label}</div>
                    <div className="text-[11px] opacity-75">{opt.description}</div>
                  </div>
                </button>
              );
            })}
          </div>
        </div>

        {/* Conditional Severity & +48h Symptom-Free Safety Check */}
        {(hasIllness || hasInjury) && (
          <div className="rounded-xl border border-rose-500/25 bg-rose-950/15 p-3.5 space-y-3">
            <div className="space-y-1.5">
              <span className="text-xs font-bold text-rose-200 block">
                Intensidade do quadro (define o nível de proteção da rampa)
              </span>
              <div className="flex gap-2">
                <button
                  type="button"
                  disabled={isSubmitting}
                  onClick={() => setSeverity('mild')}
                  className={`flex-1 py-2 px-3 rounded-xl border text-xs font-semibold transition cursor-pointer ${
                    severity === 'mild'
                      ? 'border-amber-400/60 bg-amber-500/20 text-amber-200'
                      : 'border-slate-700 bg-slate-900 text-slate-400 hover:text-slate-200'
                  }`}
                >
                  Leve
                </button>
                <button
                  type="button"
                  disabled={isSubmitting}
                  onClick={() => setSeverity('moderate_severe')}
                  className={`flex-1 py-2 px-3 rounded-xl border text-xs font-semibold transition cursor-pointer ${
                    severity === 'moderate_severe'
                      ? 'border-rose-400/60 bg-rose-500/20 text-rose-200'
                      : 'border-slate-700 bg-slate-900 text-slate-400 hover:text-slate-200'
                  }`}
                >
                  Moderada / Forte
                </button>
              </div>
            </div>

            {hasIllness && (
              <label className="flex items-start gap-2.5 text-xs text-slate-200 cursor-pointer">
                <input
                  type="checkbox"
                  checked={symptomFreeConfirmed}
                  disabled={isSubmitting}
                  onChange={(e) => setSymptomFreeConfirmed(e.target.checked)}
                  className="mt-0.5 h-4 w-4 rounded accent-emerald-500"
                />
                <span>
                  Já estou há <strong>+48h sem febre ou sintomas sistêmicos fortes</strong> (caso não, a Prontidão permanecerá em alerta de repouso).
                </span>
              </label>
            )}
          </div>
        )}

        {/* Optional Layer 2: Weight + Coach Notes */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          {mode === 'return' && (
            <div className="space-y-1">
              <label htmlFor="gap-return-weight" className="text-xs font-semibold text-slate-300 block">
                Peso atual (kg, opcional)
              </label>
              <input
                id="gap-return-weight"
                type="number"
                step="0.1"
                min={25}
                max={300}
                placeholder="Ex: 78.5"
                value={returnWeightKg}
                disabled={isSubmitting}
                onChange={(e) => setReturnWeightKg(e.target.value)}
                className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-100 outline-none focus:border-indigo-500"
              />
            </div>
          )}
          <div className={mode === 'return' ? 'sm:col-span-2 space-y-1' : 'sm:col-span-3 space-y-1'}>
            <label htmlFor="gap-notes" className="text-xs font-semibold text-slate-300 block">
              Relato opcional para os Coaches de IA
            </label>
            <textarea
              id="gap-notes"
              rows={2}
              maxLength={1000}
              placeholder="Ex: Viajei e peguei uma virose forte, já estou recuperado mas me sinto um pouco destreinado..."
              value={notes}
              disabled={isSubmitting}
              onChange={(e) => setNotes(e.target.value)}
              className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-100 outline-none focus:border-indigo-500 resize-none"
            />
          </div>
        </div>

        {/* Strategy B Rebuild Toggle on Return */}
        {mode === 'return' && (
          <div className="p-3.5 rounded-xl border border-indigo-500/30 bg-indigo-950/20 text-xs text-slate-200 space-y-2.5">
            <label className="flex items-start gap-2.5 cursor-pointer">
              <input
                type="checkbox"
                checked={rebuildCyclesAfterSave}
                disabled={isSubmitting}
                onChange={(e) => setRebuildCyclesAfterSave(e.target.checked)}
                className="mt-0.5 h-4 w-4 rounded accent-indigo-500"
              />
              <div className="space-y-0.5">
                <div className="font-bold text-indigo-200 flex items-center gap-1.5">
                  <Sparkles className="w-3.5 h-3.5 text-indigo-400" />
                  <span>Reconstruir novos ciclos com IA agora (Estratégia B)</span>
                </div>
                <p className="text-[11px] text-slate-400 leading-relaxed">
                  Opcional (leva ~1–2 min). Desmarcado, o retorno é salvo na hora com a Rampa Determinística ativa e você pode gerar novos ciclos quando quiser.
                </p>
              </div>
            </label>

            {rebuildCyclesAfterSave && (
              <div className="flex items-center gap-4 pl-6 pt-1 text-[11px]">
                <label className="inline-flex items-center gap-1.5 cursor-pointer text-emerald-300 font-semibold">
                  <input
                    type="checkbox"
                    checked={rebuildRunning}
                    disabled={isSubmitting}
                    onChange={(e) => setRebuildRunning(e.target.checked)}
                    className="h-3.5 w-3.5 rounded accent-emerald-500"
                  />
                  <span>1º Corrida (Z1–Z2 Sem 1)</span>
                </label>
                <label className="inline-flex items-center gap-1.5 cursor-pointer text-indigo-300 font-semibold">
                  <input
                    type="checkbox"
                    checked={rebuildStrength}
                    disabled={isSubmitting}
                    onChange={(e) => setRebuildStrength(e.target.checked)}
                    className="h-3.5 w-3.5 rounded accent-indigo-500"
                  />
                  <span>2º Musculação</span>
                </label>
              </div>
            )}
          </div>
        )}

        {isSubmitting && progressText && (
          <div className="rounded-xl border border-indigo-500/30 bg-indigo-950/30 p-3 flex items-center gap-2.5 text-xs text-indigo-200">
            <Loader2 className="w-4 h-4 animate-spin text-indigo-400 shrink-0" />
            <span>{progressText}</span>
          </div>
        )}

        <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-800">
          <button
            type="button"
            disabled={isSubmitting}
            onClick={onClose}
            className="px-4 py-2 rounded-xl border border-slate-700 bg-slate-800/70 hover:bg-slate-800 text-slate-300 text-xs font-semibold transition disabled:opacity-40 cursor-pointer"
          >
            Cancelar
          </button>
          <button
            type="submit"
            disabled={isSubmitting}
            className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-gradient-to-r from-emerald-500 to-indigo-500 hover:from-emerald-400 hover:to-indigo-400 text-slate-950 text-xs font-extrabold shadow-md transition disabled:opacity-50 cursor-pointer"
          >
            {isSubmitting ? (
              <>
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                <span>Salvando...</span>
              </>
            ) : (
              <>
                <CheckCircle2 className="w-3.5 h-3.5" />
                <span>
                  {mode === 'active_pause' ? 'Ativar Pausa' : 'Confirmar Retorno'}
                </span>
              </>
            )}
          </button>
        </div>
      </form>
    </div>
  );
}

export interface TrainingGapBannerProps {
  scope?: 'all' | 'strength' | 'running';
  onUpdated?: () => void;
}

export default function TrainingGapBanner({
  scope = 'all',
  onUpdated,
}: TrainingGapBannerProps) {
  const { success, error: toastError } = useToast();
  const [data, setData] = useState<TrainingGapsResponse | null>(null);
  const [modalMode, setModalMode] = useState<'return' | 'active_pause' | null>(null);
  const [isQuickResuming, setIsQuickResuming] = useState(false);
  const [isActionLoading, setIsActionLoading] = useState(false);
  const [snoozedKey, setSnoozedKey] = useState<string | null>(null);

  const loadGaps = useCallback(async () => {
    try {
      const res = await fetch('/api/training-gaps', { cache: 'no-store' });
      if (res.ok) {
        const json = (await res.json()) as TrainingGapsResponse;
        setData(json);
      }
    } catch (err) {
      console.error('[TrainingGapBanner] Falha ao carregar pausas:', err);
    }
  }, []);

  useEffect(() => {
    let active = true;

    async function syncGaps() {
      try {
        const res = await fetch('/api/training-gaps', { cache: 'no-store' });
        if (res.ok) {
          const json = (await res.json()) as TrainingGapsResponse;
          if (active) setData(json);
        }
      } catch (err) {
        console.error('[TrainingGapBanner] Falha ao carregar pausas:', err);
      }
    }

    void syncGaps();
    const handleRefresh = () => {
      void syncGaps();
    };
    window.addEventListener('training-gap-refresh', handleRefresh);
    window.addEventListener('calendar-refresh', handleRefresh);
    return () => {
      active = false;
      window.removeEventListener('training-gap-refresh', handleRefresh);
      window.removeEventListener('calendar-refresh', handleRefresh);
    };
  }, []);

  if (!data) return null;

  const detected = data.detectedUnexplainedGap;
  const activePause = data.activePause;
  const ramp = data.activeReturnRamp;

  const detectedKey = detected ? `${detected.startDate}_${detected.endDate}` : null;
  const showDetected =
    scope === 'all' &&
    Boolean(detected) &&
    detectedKey !== snoozedKey;

  const handleOneClickResume = async () => {
    if (!detected || isQuickResuming) return;
    setIsQuickResuming(true);
    try {
      const res = await fetch('/api/training-gaps', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          startDate: detected.startDate,
          endDate: detected.endDate,
          reasons: ['unspecified'],
          symptomFreeConfirmed: true,
          mode: 'returning',
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error || 'Falha ao retomar.');
      success(
        `Retorno registrado! ${json.excusedCount > 0 ? `${json.excusedCount} sessão(ões) abonada(s) e ` : ''}Rampa de Readaptação ativada.`,
        'Bem-vindo de volta'
      );
      window.dispatchEvent(new CustomEvent('calendar-refresh'));
      window.dispatchEvent(new CustomEvent('training-gap-refresh'));
      onUpdated?.();
    } catch (err) {
      toastError(err instanceof Error ? err.message : 'Erro ao registrar retorno.');
    } finally {
      setIsQuickResuming(false);
    }
  };

  const handlePatchGap = async (
    id: string,
    action: 'end_pause_early' | 'dismiss_ramp' | 'cancel',
    okMsg: string
  ) => {
    setIsActionLoading(true);
    try {
      const res = await fetch('/api/training-gaps', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id, action }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error || 'Falha ao atualizar pausa.');
      success(okMsg);
      window.dispatchEvent(new CustomEvent('calendar-refresh'));
      window.dispatchEvent(new CustomEvent('training-gap-refresh'));
      onUpdated?.();
    } catch (err) {
      toastError(err instanceof Error ? err.message : 'Erro ao atualizar pausa.');
    } finally {
      setIsActionLoading(false);
    }
  };

  const hasVisibleContent = showDetected || Boolean(activePause) || ramp.isActive;
  if (!hasVisibleContent && !modalMode) return null;

  return (
    <div className="space-y-3">
      {/* 1. Welcome-back card for unexplained gaps >= 7 days */}
      {showDetected && detected && (
        <div className="rounded-2xl border border-sky-500/40 bg-gradient-to-r from-sky-950/40 via-slate-900/95 to-indigo-950/35 p-4 sm:p-5 shadow-lg">
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
            <div className="flex items-start gap-3.5">
              <div className="w-11 h-11 rounded-2xl border border-sky-500/40 bg-sky-500/15 flex items-center justify-center text-sky-300 shrink-0">
                <ShieldCheck className="w-5 h-5" />
              </div>
              <div className="space-y-1">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="px-2.5 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wider border border-sky-400/30 bg-sky-500/15 text-sky-200">
                    Retorno Detectado • {detected.durationDays} dias
                  </span>
                  {detected.orphanPlannedCount > 0 && (
                    <span className="text-[11px] text-slate-300 font-mono">
                      {detected.orphanPlannedCount} sessão(ões) planejada(s) pronta(s) para abonar
                    </span>
                  )}
                </div>
                <h3 className="text-sm sm:text-base font-extrabold text-slate-100">
                  Bem-vindo de volta! Detectamos {detected.durationDays} dias desde seu último treino.
                </h3>
                <p className="text-xs text-slate-300 leading-relaxed">
                  De <strong>{formatShortBR(detected.startDate)}</strong> a <strong>{formatShortBR(detected.endDate)}</strong>. Sem culpa e sem quebrar sua aderência — você pode retomar com 1 clique ou contar se foi viagem, doença ou lesão para ajustar a rampa e os novos ciclos de IA.
                </p>
              </div>
            </div>

            <div className="flex items-center gap-2 flex-wrap sm:flex-nowrap shrink-0">
              <button
                type="button"
                disabled={isQuickResuming}
                onClick={handleOneClickResume}
                className="px-3.5 py-2 rounded-xl border border-slate-700 bg-slate-900/80 hover:bg-slate-800 text-slate-200 text-xs font-semibold transition disabled:opacity-50 cursor-pointer"
              >
                {isQuickResuming ? 'Aplicando...' : 'Apenas retomar com segurança'}
              </button>
              <button
                type="button"
                onClick={() => setModalMode('return')}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-gradient-to-r from-sky-400 to-indigo-500 hover:from-sky-300 hover:to-indigo-400 text-slate-950 text-xs font-extrabold shadow-md transition cursor-pointer"
              >
                <Sparkles className="w-3.5 h-3.5" />
                <span>Contar / Reconstruir Ciclo</span>
              </button>
              <button
                type="button"
                onClick={() => setSnoozedKey(detectedKey)}
                aria-label="Fechar aviso temporariamente"
                className="p-2 rounded-xl text-slate-400 hover:text-white hover:bg-slate-800/80 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 2. Active / Scheduled Pause Banner */}
      {activePause && (
        <div className="rounded-2xl border border-sky-500/35 bg-sky-950/25 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-start gap-3">
            <div className="w-10 h-10 rounded-xl bg-sky-500/15 border border-sky-500/30 flex items-center justify-center text-sky-300 shrink-0">
              <PauseCircle className="w-5 h-5" />
            </div>
            <div>
              <div className="flex items-center gap-2 flex-wrap">
                <span className="text-xs font-bold text-sky-200">
                  {activePause.startDate <= data.today
                    ? 'Modo Pausa / Viagem Ativo'
                    : 'Pausa / Viagem Agendada'}
                </span>
                <span className="text-[11px] font-mono text-sky-300/80">
                  {formatShortBR(activePause.startDate)} → {formatShortBR(activePause.endDate)} ({activePause.durationDays}d)
                </span>
              </div>
              <p className="text-xs text-slate-300 mt-0.5">
                {activePause.reasonsLabelPTBR}. Novos agendamentos e o feed .ics estão pausados neste período.
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0 flex-wrap">
            <button
              type="button"
              disabled={isActionLoading}
              onClick={() =>
                handlePatchGap(
                  activePause.id,
                  'end_pause_early',
                  activePause.startDate <= data.today
                    ? 'Pausa encerrada! Rampa de Retorno ativada para hoje.'
                    : 'Pausa futura cancelada e treinos restaurados.'
                )
              }
              className="px-3 py-1.5 rounded-xl bg-sky-500/20 hover:bg-sky-500/30 border border-sky-400/40 text-sky-200 text-xs font-semibold transition disabled:opacity-50 cursor-pointer"
            >
              {activePause.startDate <= data.today ? 'Retomar Hoje' : 'Cancelar Pausa'}
            </button>
          </div>
        </div>
      )}

      {/* 3. Active Return Ramp Progress Banner */}
      {ramp.isActive && !activePause && (
        <div
          className={`rounded-2xl border p-4 space-y-2.5 ${
            ramp.hasIllness && !ramp.symptomFreeConfirmed
              ? 'border-rose-500/40 bg-rose-950/25'
              : 'border-amber-500/35 bg-amber-950/20'
          }`}
        >
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div className="flex items-start gap-3">
              <div
                className={`w-9 h-9 rounded-xl border flex items-center justify-center shrink-0 ${
                  ramp.hasIllness && !ramp.symptomFreeConfirmed
                    ? 'border-rose-500/40 bg-rose-500/15 text-rose-300'
                    : 'border-amber-500/40 bg-amber-500/15 text-amber-300'
                }`}
              >
                {ramp.hasIllness && !ramp.symptomFreeConfirmed ? (
                  <AlertTriangle className="w-4 h-4" />
                ) : (
                  <ShieldCheck className="w-4 h-4" />
                )}
              </div>
              <div>
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="text-xs font-extrabold text-slate-100">
                    {ramp.phaseLabelPTBR}
                  </span>
                  <span className="text-[10px] font-mono px-2 py-0.5 rounded-full bg-slate-900/70 border border-slate-700 text-amber-200">
                    -{Math.round((1 - ramp.loadMultiplier) * 100)}% carga · -
                    {Math.round((1 - ramp.setsMultiplier) * 100)}% séries · RPE ≤ {ramp.rpeCap}
                  </span>
                  {ramp.runningPaceDecayPercent > 0 && scope !== 'strength' && (
                    <span className="text-[10px] font-mono px-2 py-0.5 rounded-full bg-emerald-500/10 border border-emerald-500/25 text-emerald-300">
                      Corrida: +{ramp.runningPaceDecayPercent}% pace · Z1–Z2 Sem 1
                    </span>
                  )}
                </div>
                <p className="text-[11px] text-slate-300 mt-0.5">
                  {ramp.reasonsLabelPTBR} ({ramp.durationDays}d)
                  {ramp.isPassiveFallback
                    ? ' — proteção automática ativa até você registrar ou concluir o retorno.'
                    : ` — ${ramp.completedStrengthSinceReturn}/${ramp.totalRequiredSessions} treino(s) de força de readaptação concluído(s).`}
                </p>
              </div>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              {ramp.isPassiveFallback ? (
                <button
                  type="button"
                  onClick={() => setModalMode('return')}
                  className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-amber-500/20 hover:bg-amber-500/30 border border-amber-400/40 text-amber-200 text-xs font-semibold transition cursor-pointer"
                >
                  <RefreshCw className="w-3 h-3" />
                  <span>Detalhar / Reconstruir</span>
                </button>
              ) : (
                ramp.gapId && (
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      disabled={isActionLoading}
                      onClick={() =>
                        handlePatchGap(
                          ramp.gapId as string,
                          'cancel',
                          'Registro de pausa desfeito e sessões abonadas restauradas.'
                        )
                      }
                      className="px-3 py-1.5 rounded-xl border border-slate-700/70 bg-slate-950/60 hover:bg-slate-800 text-slate-400 hover:text-slate-200 text-xs font-semibold transition disabled:opacity-50 cursor-pointer"
                    >
                      Desfazer
                    </button>
                    <button
                      type="button"
                      disabled={isActionLoading}
                      onClick={() =>
                        handlePatchGap(
                          ramp.gapId as string,
                          'dismiss_ramp',
                          'Rampa de Retorno concluída! Cargas normais liberadas.'
                        )
                      }
                      className="px-3 py-1.5 rounded-xl border border-slate-700 bg-slate-900/70 hover:bg-slate-800 text-slate-300 text-xs font-semibold transition disabled:opacity-50 cursor-pointer"
                    >
                      Concluir Rampa
                    </button>
                  </div>
                )
              )}
            </div>
          </div>

          {!ramp.isPassiveFallback && ramp.totalRequiredSessions > 0 && (
            <div className="h-1.5 w-full bg-slate-950 rounded-full overflow-hidden border border-slate-800">
              <div
                className="h-full bg-gradient-to-r from-amber-400 to-emerald-400 transition-all duration-500"
                style={{
                  width: `${Math.min(
                    100,
                    Math.round((ramp.completedStrengthSinceReturn / ramp.totalRequiredSessions) * 100)
                  )}%`,
                }}
              />
            </div>
          )}
        </div>
      )}

      {/* Modal */}
      {modalMode && (
        <TrainingGapModal
          isOpen={Boolean(modalMode)}
          mode={modalMode}
          today={data.today}
          initialStartDate={
            modalMode === 'return'
              ? detected?.startDate ?? ramp.gapStartDate ?? data.today
              : data.today
          }
          initialEndDate={
            modalMode === 'return'
              ? detected?.endDate ?? ramp.gapEndDate ?? data.today
              : data.today
          }
          initialReasons={modalMode === 'return' && ramp.reasons.length > 0 ? ramp.reasons : []}
          onClose={() => setModalMode(null)}
          onSaved={() => {
            void loadGaps();
            onUpdated?.();
          }}
        />
      )}
    </div>
  );
}
