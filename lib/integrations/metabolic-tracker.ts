import dns from 'node:dns';
import net from 'node:net';
import { prisma } from '@/lib/prisma';
import { isISODate, shiftISODate } from '@/lib/dates';
import { resolveAthleteWeightKg } from '@/lib/calories';

export interface SyncedActivityItem {
  id: string;
  kind: 'strength' | 'running' | 'cross';
  title: string;
  durationMinutes: number;
  grossCaloriesBurned: number;
  netCaloriesBurned: number;
  caloriesSource?: string | null;
}

export interface ActivitySyncPayload {
  date: string; // ISO "YYYY-MM-DD"
  schemaVersion?: 2;
  syncMode?: 'replace_daily_total';
  sourceApp?: 'Personal-Trainer';
  userEmail?: string | null;
  athleteProfileId?: string;
  caloriesBurned?: number;
  grossCaloriesBurned?: number;
  netCaloriesBurned?: number;
  bmrDeductedCalories?: number;
  activities?: SyncedActivityItem[];
  trainingType?: 'Musculação' | 'Corrida' | 'Híbrido' | 'Cross-Training' | 'Descanso' | string;
  workoutTitle?: string | null;
  durationMinutes?: number;
  sessionRpe?: number;
  sleepHours?: number | null;
  bodyWeightKg?: number | null;
  stressLevel?: number | null;
}

export interface DailyNutritionData {
  date: string;
  caloriesConsumed: number | null;
  proteinConsumed: number | null;
  carbsConsumed?: number | null;
  fatConsumed?: number | null;
  currentCalorieTarget: number | null;
  dietGoal: 'loss' | 'maintenance' | 'gain' | string | null;
  weight: number | null;
  sleepHours?: number | null;
  stressLevel?: number | null;
  trainingType?: string | null;
  caloriesBurned?: number | null;
  grossCaloriesBurned?: number | null;
  netCaloriesBurned?: number | null;
  bmrDeductedCalories?: number | null;
  loggingMode?: string | null;
  isEstimated?: boolean;
}

export interface SyncResult {
  success: boolean;
  offline?: boolean;
  code?: 'USER_NOT_FOUND' | 'UNAUTHORIZED' | string;
  statusCode?: number;
  error?: string;
  nutrition?: DailyNutritionData | null;
}

export interface MetabolicTrackerClientOptions {
  allowInsecureLocalhostForTest?: boolean;
  athleteProfileId?: string;
  userEmail?: string | null;
}

export const DEFAULT_METABOLIC_URL = 'https://meu-rastreador-metabolico-p7xl.vercel.app';

function parseIPv4ToUint32(ip: string): number | null {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  let value = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const octet = Number(part);
    if (octet < 0 || octet > 255) return null;
    value = ((value << 8) | octet) >>> 0;
  }
  return value;
}

function isPrivateOrReservedIPv4Uint32(n: number): boolean {
  const b0 = (n >>> 24) & 0xff;
  const b1 = (n >>> 16) & 0xff;
  const b2 = (n >>> 8) & 0xff;

  if (b0 === 0) return true; // 0.0.0.0/8 ("this" network)
  if (b0 === 10) return true; // 10.0.0.0/8 (RFC1918)
  if (b0 === 100 && b1 >= 64 && b1 <= 127) return true; // 100.64.0.0/10 (CGNAT)
  if (b0 === 127) return true; // 127.0.0.0/8 (loopback)
  if (b0 === 169 && b1 === 254) return true; // 169.254.0.0/16 (link-local / cloud metadata)
  if (b0 === 172 && b1 >= 16 && b1 <= 31) return true; // 172.16.0.0/12 (RFC1918)
  if (b0 === 192 && b1 === 0 && b2 === 0) return true; // 192.0.0.0/24 (IETF protocol)
  if (b0 === 192 && b1 === 0 && b2 === 2) return true; // 192.0.2.0/24 (TEST-NET-1)
  if (b0 === 192 && b1 === 168) return true; // 192.168.0.0/16 (RFC1918)
  if (b0 === 198 && (b1 === 18 || b1 === 19)) return true; // 198.18.0.0/15 (benchmarking)
  if (b0 === 198 && b1 === 51 && b2 === 100) return true; // 198.51.100.0/24 (TEST-NET-2)
  if (b0 === 203 && b1 === 0 && b2 === 113) return true; // 203.0.113.0/24 (TEST-NET-3)
  if (b0 >= 224) return true; // 224.0.0.0/4 multicast + 240.0.0.0/4 reserved/broadcast

  return false;
}

function expandIPv6Groups(rawIp: string): number[] | null {
  const withoutZone = rawIp.split('%')[0].toLowerCase();
  const doubleColonParts = withoutZone.split('::');
  if (doubleColonParts.length > 2) return null;

  const parseSide = (side: string): number[] | null => {
    if (!side) return [];
    const tokens = side.split(':');
    const out: number[] = [];
    for (let i = 0; i < tokens.length; i++) {
      const tok = tokens[i];
      if (!tok) return null;
      if (tok.includes('.')) {
        if (i !== tokens.length - 1) return null;
        const ipv4 = parseIPv4ToUint32(tok);
        if (ipv4 === null) return null;
        out.push((ipv4 >>> 16) & 0xffff, ipv4 & 0xffff);
      } else {
        if (!/^[0-9a-f]{1,4}$/.test(tok)) return null;
        out.push(parseInt(tok, 16));
      }
    }
    return out;
  };

  if (doubleColonParts.length === 1) {
    const groups = parseSide(doubleColonParts[0]);
    return groups && groups.length === 8 ? groups : null;
  }

  const left = parseSide(doubleColonParts[0]);
  const right = parseSide(doubleColonParts[1]);
  if (!left || !right || left.length + right.length >= 8) return null;

  const zerosNeeded = 8 - (left.length + right.length);
  return [...left, ...Array<number>(zerosNeeded).fill(0), ...right];
}

export function isPrivateOrReservedIp(ip: string): boolean {
  const cleaned = ip.trim().replace(/^\[|\]$/g, '').split('%')[0];
  const ipVersion = net.isIP(cleaned);

  if (ipVersion === 4) {
    const num = parseIPv4ToUint32(cleaned);
    return num === null ? true : isPrivateOrReservedIPv4Uint32(num);
  }

  if (ipVersion === 6) {
    const groups = expandIPv6Groups(cleaned);
    if (!groups) return true;

    const isAllZero = groups.every((g) => g === 0);
    if (isAllZero) return true; // ::

    const isLoopback = groups.slice(0, 7).every((g) => g === 0) && groups[7] === 1;
    if (isLoopback) return true; // ::1

    const firstPrefixZero = groups.slice(0, 5).every((g) => g === 0);
    // IPv4-mapped (::ffff:a.b.c.d) or IPv4-compatible (::a.b.c.d)
    if (firstPrefixZero && (groups[5] === 0xffff || groups[5] === 0)) {
      const embeddedIpv4 = (((groups[6] & 0xffff) << 16) | (groups[7] & 0xffff)) >>> 0;
      return isPrivateOrReservedIPv4Uint32(embeddedIpv4);
    }

    // NAT64 64:ff9b::/96 & 64:ff9b:1::/48
    if (groups[0] === 0x0064 && groups[1] === 0xff9b) {
      if (groups[2] === 0 && groups[3] === 0 && groups[4] === 0 && groups[5] === 0) {
        const embeddedIpv4 = (((groups[6] & 0xffff) << 16) | (groups[7] & 0xffff)) >>> 0;
        return isPrivateOrReservedIPv4Uint32(embeddedIpv4);
      }
      return true;
    }

    const h0 = groups[0];
    if ((h0 & 0xfe00) === 0xfc00) return true; // fc00::/7 Unique Local
    if ((h0 & 0xffc0) === 0xfe80) return true; // fe80::/10 Link-Local
    if ((h0 & 0xff00) === 0xff00) return true; // ff00::/8 Multicast
    if (h0 === 0x0100 && groups[1] === 0 && groups[2] === 0 && groups[3] === 0) return true; // 100::/64 discard
    if (h0 === 0x2001 && groups[1] === 0x0db8) return true; // 2001:db8::/32 documentation

    return false;
  }

  return true;
}

function isLocalHostname(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  return (
    !lower ||
    lower === 'localhost' ||
    lower.endsWith('.localhost') ||
    lower.endsWith('.local') ||
    lower.endsWith('.internal') ||
    lower.endsWith('.home.arpa') ||
    !lower.includes('.') ||
    net.isIP(lower) !== 0
  );
}

export function getAllowedMetabolicHosts(): Set<string> {
  const hosts = new Set<string>([new URL(DEFAULT_METABOLIC_URL).hostname.toLowerCase()]);

  const envUrl = process.env.METABOLIC_TRACKER_URL?.trim();
  if (envUrl) {
    try {
      const parsed = new URL(envUrl);
      const host = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase();
      if (parsed.protocol === 'https:' && !isLocalHostname(host) && !host.includes('personal-trainer')) {
        hosts.add(host);
      }
    } catch {
      // Ignore invalid env URL
    }
  }

  const extra = process.env.METABOLIC_TRACKER_ALLOWED_HOSTS?.split(',') || [];
  for (const item of extra) {
    const clean = item.trim().toLowerCase().replace(/^\[|\]$/g, '');
    if (clean && !isLocalHostname(clean) && !clean.includes('personal-trainer')) {
      hosts.add(clean);
    }
  }

  return hosts;
}

export function validateMetabolicTrackerUrl(
  rawUrl: string,
  options: MetabolicTrackerClientOptions = {}
): { valid: true; normalizedUrl: string; hostname: string } | { valid: false; reason: string } {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
    return { valid: false, reason: 'URL do Rastreador Metabólico inválida.' };
  }

  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return { valid: false, reason: 'URL do Rastreador Metabólico malformada.' };
  }

  if (parsed.username || parsed.password) {
    return { valid: false, reason: 'Credenciais embutidas na URL não são permitidas.' };
  }

  if (parsed.search || parsed.hash) {
    return { valid: false, reason: 'A URL base não deve conter query string ou fragmento.' };
  }

  if (parsed.pathname && parsed.pathname !== '/') {
    return { valid: false, reason: 'Informe apenas a origem (domínio) do Rastreador Metabólico, sem caminho.' };
  }

  const hostname = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase();

  if (options.allowInsecureLocalhostForTest) {
    const isHttpsOrHttp = parsed.protocol === 'http:' || parsed.protocol === 'https:';
    if (isHttpsOrHttp && (hostname === '127.0.0.1' || hostname === 'localhost')) {
      return { valid: true, normalizedUrl: parsed.origin, hostname };
    }
    return { valid: false, reason: 'Apenas localhost/127.0.0.1 é permitido em modo de teste.' };
  }

  if (parsed.protocol !== 'https:') {
    return { valid: false, reason: 'A URL do Rastreador Metabólico deve usar HTTPS.' };
  }

  if (isLocalHostname(hostname)) {
    return { valid: false, reason: 'Hosts locais, internos ou endereços IP diretos não são permitidos.' };
  }

  if (hostname.includes('personal-trainer')) {
    return { valid: false, reason: 'A URL não pode apontar para o próprio Personal Trainer.' };
  }

  if (!getAllowedMetabolicHosts().has(hostname)) {
    return {
      valid: false,
      reason: 'Domínio não autorizado para sincronização metabólica. Configure METABOLIC_TRACKER_ALLOWED_HOSTS no servidor.',
    };
  }

  return { valid: true, normalizedUrl: parsed.origin, hostname };
}

export async function assertSafeMetabolicUrl(
  rawUrl: string,
  options: MetabolicTrackerClientOptions = {}
): Promise<string> {
  const validated = validateMetabolicTrackerUrl(rawUrl, options);
  if (!validated.valid) {
    throw new Error(validated.reason);
  }

  if (!options.allowInsecureLocalhostForTest) {
    const resolved = await dns.promises.lookup(validated.hostname, { all: true });
    if (resolved.length === 0 || resolved.some((record) => isPrivateOrReservedIp(record.address))) {
      throw new Error('URL do Rastreador Metabólico resolve para endereço IP privado ou reservado.');
    }
  }

  return validated.normalizedUrl;
}

export function getCandidateSyncSecrets(): string[] {
  const candidates = [
    process.env.ECOSYSTEM_SYNC_SECRET,
    process.env.APP_PASSWORD,
    process.env.CRON_SECRET,
  ]
    .filter((v): v is string => Boolean(v && v.trim().length > 0))
    .map((v) => v.trim());

  return Array.from(new Set(candidates));
}

function normalizeSyncEmail(email: string | null | undefined): string | null {
  if (typeof email !== 'string') return null;
  const normalized = email.trim().toLowerCase();
  return normalized.length > 0 ? normalized : null;
}

function toOptionalInt(value: number | null | undefined): number | null | undefined {
  if (value === undefined) return undefined;
  if (value === null || !Number.isFinite(value)) return null;
  return Math.round(value);
}

export async function getSyncConfig(options: MetabolicTrackerClientOptions = {}) {
  const athleteProfileId = options.athleteProfileId || 'singleton';
  let url: string | undefined;
  let userEmail: string | null = normalizeSyncEmail(options.userEmail);
  const envUrl = process.env.METABOLIC_TRACKER_URL?.trim();

  if (envUrl) {
    const envCheck = validateMetabolicTrackerUrl(envUrl, options);
    if (envCheck.valid) {
      url = envCheck.normalizedUrl;
    }
  }

  try {
    const profile = await prisma.athleteProfile.findUnique({
      where: { id: athleteProfileId },
      select: {
        metabolicTrackerUrl: true,
        user: { select: { email: true } },
      },
    });
    if (!userEmail && profile?.user?.email) {
      userEmail = normalizeSyncEmail(profile.user.email);
    }
    if (!url && profile?.metabolicTrackerUrl) {
      const dbCheck = validateMetabolicTrackerUrl(profile.metabolicTrackerUrl, options);
      if (dbCheck.valid) {
        url = dbCheck.normalizedUrl;
      }
    }
  } catch {
    // ignore (e.g., unit tests without DB)
  }

  url = url || DEFAULT_METABOLIC_URL;
  const secrets = getCandidateSyncSecrets();
  const secret = secrets[0] ?? null;
  return { url, secret, secrets, userEmail, athleteProfileId };
}

/**
 * Executa uma chamada autenticada para o Meu Rastreador Metabólico tentando
 * automaticamente os segredos candidatos configurados no servidor caso receba HTTP 401.
 */
export async function fetchFromMetabolicTracker(
  path: string,
  init: RequestInit = {},
  timeoutMs = 4000,
  options: MetabolicTrackerClientOptions = {}
): Promise<{ response: Response; url: string; userEmail: string | null }> {
  const { url, secrets, userEmail } = await getSyncConfig(options);
  const normalizedEmail = normalizeSyncEmail(userEmail);
  const safeUrl = await assertSafeMetabolicUrl(url, options);

  if (secrets.length === 0) {
    throw new Error(
      'Nenhum segredo de sincronização metabólica configurado (defina ECOSYSTEM_SYNC_SECRET, APP_PASSWORD ou CRON_SECRET).'
    );
  }

  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  let lastResponse: Response | null = null;

  for (const token of secrets) {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const headers = new Headers(init.headers);
      headers.set('Authorization', `Bearer ${token}`);
      headers.set('x-source-app', 'Personal-Trainer');
      headers.set('x-sync-schema-version', '2');
      if (normalizedEmail) {
        headers.set('x-user-email', normalizedEmail);
      }

      const response = await fetch(`${safeUrl}${normalizedPath}`, {
        ...init,
        headers,
        redirect: 'error',
        signal: controller.signal,
      });

      lastResponse = response;

      // Se autenticou (ou deu outro status que não seja 401), retorna imediatamente
      if (response.status !== 401) {
        return { response, url: safeUrl, userEmail: normalizedEmail };
      }
    } finally {
      clearTimeout(timeoutId);
    }
  }

  return { response: lastResponse!, url: safeUrl, userEmail: normalizedEmail };
}

/**
 * Envia as atividades físicas e calorias gastas para o Meu Rastreador Metabólico.
 * Execução não-bloqueante e segura (timeout de 4s, nunca propaga exceção para a UI).
 */
export async function syncActivityToMetabolicTracker(
  payload: ActivitySyncPayload,
  options: MetabolicTrackerClientOptions = {}
): Promise<SyncResult> {
  const athleteProfileId = options.athleteProfileId || payload.athleteProfileId || 'singleton';
  try {
    const { userEmail } = await getSyncConfig({ ...options, athleteProfileId });
    const resolvedEmail = normalizeSyncEmail(payload.userEmail) ?? normalizeSyncEmail(userEmail);
    const enrichedPayload: ActivitySyncPayload = {
      ...payload,
      schemaVersion: 2,
      syncMode: 'replace_daily_total',
      sourceApp: 'Personal-Trainer',
      athleteProfileId,
      ...(resolvedEmail ? { userEmail: resolvedEmail } : {}),
    };
    if (!resolvedEmail) {
      delete enrichedPayload.userEmail;
    }

    const { response } = await fetchFromMetabolicTracker(
      '/api/integrations/trainer/activity',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(enrichedPayload),
      },
      4000,
      { ...options, athleteProfileId, userEmail: resolvedEmail }
    );

    if (!response.ok) {
      const errBody = await response.json().catch(() => null);
      if (response.status === 404 && errBody?.error === 'USER_NOT_FOUND') {
        const msg =
          typeof errBody.message === 'string' && errBody.message.trim()
            ? errBody.message.trim()
            : 'Usuário não cadastrado no Rastreador Metabólico.';
        console.warn(
          `[MetabolicSync] Usuário não pareado no Rastreador Metabólico (404): ${resolvedEmail ?? 'sem e-mail'}`
        );
        return { success: false, code: 'USER_NOT_FOUND', statusCode: 404, error: msg };
      }
      if (response.status === 401) {
        console.warn('[MetabolicSync] Falha de autenticação no Rastreador Metabólico (401).');
        return { success: false, code: 'UNAUTHORIZED', statusCode: 401, error: 'HTTP 401' };
      }
      console.warn(
        `[MetabolicSync] Falha no endpoint do Rastreador Metabólico (${response.status}): ${response.statusText}`
      );
      return { success: false, statusCode: response.status, error: `HTTP ${response.status}` };
    }

    const data = await response.json();

    // Se o Rastreador devolveu dados de nutrição e recuperação do dia, atualiza o cache local
    if (data.nutrition) {
      const n: DailyNutritionData = data.nutrition;
      try {
        await prisma.wellnessDaily.upsert({
          where: { athleteProfileId_date: { athleteProfileId, date: payload.date } },
          update: {
            caloriesConsumed: toOptionalInt(n.caloriesConsumed),
            proteinConsumed: toOptionalInt(n.proteinConsumed),
            calorieTarget: toOptionalInt(n.currentCalorieTarget),
            dietGoal: n.dietGoal,
            bodyWeightKg: n.weight ?? undefined,
            sleepHours: n.sleepHours ?? undefined,
            stressLevel: toOptionalInt(n.stressLevel) ?? undefined,
          },
          create: {
            date: payload.date,
            athleteProfileId,
            caloriesConsumed: toOptionalInt(n.caloriesConsumed),
            proteinConsumed: toOptionalInt(n.proteinConsumed),
            calorieTarget: toOptionalInt(n.currentCalorieTarget),
            dietGoal: n.dietGoal,
            bodyWeightKg: n.weight,
            sleepHours: n.sleepHours,
            stressLevel: toOptionalInt(n.stressLevel),
          },
        });
      } catch (cacheErr) {
        console.warn('[MetabolicSync] Falha ao atualizar cache local de nutrição/wellness:', cacheErr);
      }
    }

    return {
      success: true,
      nutrition: data.nutrition || null,
    };
  } catch (err: unknown) {
    const isAbort = err instanceof Error && err.name === 'AbortError';
    console.warn(
      `[MetabolicSync] Rastreador Metabólico inacessível (${isAbort ? 'Timeout' : 'Offline'}):`,
      err instanceof Error ? err.message : err
    );
    return { success: false, offline: true };
  }
}

// ============================================
// DAILY AGGREGATE SYNC
// ============================================
//
// O endpoint /api/integrations/trainer/activity do Rastreador faz UPSERT por (userId, date)
// e SUBSTITUI `caloriesBurned` e `trainingType`. Cada sync carrega o TOTAL consolidado
// do dia (musculação + corrida + cross-training) + breakdown de atividades e calorias gross/net.

export type DailyActivityKind = 'strength' | 'running' | 'cross';

export interface DailyActivityAggregate {
  date: string;
  caloriesBurned: number;
  grossCaloriesBurned: number;
  netCaloriesBurned: number;
  bmrDeductedCalories: number;
  trainingType: ActivitySyncPayload['trainingType'];
  workoutTitle: string;
  durationMinutes?: number;
  sessionRpe?: number;
  activityCount: number;
  activities: SyncedActivityItem[];
}

/**
 * Pure helper: derives the tracker training type label from the set of activity kinds of the day.
 */
export function deriveDailyTrainingType(kinds: Iterable<DailyActivityKind>): string {
  const set = new Set(kinds);
  if (set.size === 0) return 'Descanso';
  if (set.size > 1) return 'Híbrido';
  const [only] = Array.from(set);
  if (only === 'strength') return 'Musculação';
  if (only === 'running') return 'Corrida';
  return 'Cross-Training';
}

async function resolveRunningProfileIdForAthlete(athleteProfileId: string): Promise<string | null> {
  const rp = await prisma.runningProfile.findUnique({
    where: { athleteProfileId },
    select: { id: true },
  });
  if (rp) return rp.id;
  if (athleteProfileId === 'singleton') {
    const legacy = await prisma.runningProfile.findUnique({
      where: { id: 'singleton' },
      select: { id: true },
    });
    return legacy?.id ?? null;
  }
  return null;
}

/**
 * Builds the consolidated activity summary for a single day from the source-of-truth tables
 * (WorkoutExecution, RunningExecution, CrossTrainingActivity). Returns null if no activity.
 */
export async function buildDailyActivityAggregate(
  date: string,
  athleteProfileId: string = 'singleton'
): Promise<DailyActivityAggregate | null> {
  const runningProfileId = await resolveRunningProfileIdForAthlete(athleteProfileId);
  const [workouts, runs, crossActivities, athleteWeightKg] = await Promise.all([
    prisma.workoutExecution.findMany({
      where: { athleteProfileId, date, status: 'completed' },
      select: {
        id: true,
        caloriesBurned: true,
        durationMinutes: true,
        sessionRpe: true,
        workoutDayTemplate: { select: { label: true } },
        exerciseExecutions: {
          select: {
            setExecutions: {
              where: { reps: { gt: 0 } },
              select: { id: true },
            },
          },
        },
      },
    }),
    runningProfileId
      ? prisma.runningExecution.findMany({
          where: { runningProfileId, date },
          select: {
            id: true,
            caloriesBurned: true,
            caloriesSource: true,
            durationSeconds: true,
            sessionRpe: true,
            distanceKm: true,
          },
        })
      : Promise.resolve([]),
    prisma.crossTrainingActivity.findMany({
      where: { athleteProfileId, date, status: 'completed' },
      select: { id: true, caloriesBurned: true, durationMinutes: true, sessionRpe: true, title: true },
    }),
    resolveAthleteWeightKg(athleteProfileId, date),
  ]);

  const activityCount = workouts.length + runs.length + crossActivities.length;
  if (activityCount === 0) return null;

  const bmrPerMin = (1.0 * 3.5 * athleteWeightKg) / 200.0;
  const kinds: DailyActivityKind[] = [];
  const titles: string[] = [];
  const activities: SyncedActivityItem[] = [];
  let grossCalories = 0;
  let netCalories = 0;
  let duration = 0;
  let rpeWeighted = 0;
  let rpeWeight = 0;

  for (const w of workouts) {
    kinds.push('strength');
    const strengthTitle = w.workoutDayTemplate?.label
      ? `Musculação (${w.workoutDayTemplate.label})`
      : 'Musculação';
    titles.push(strengthTitle);
    const gross = Math.max(0, w.caloriesBurned ?? 0);
    const completedSets = (w.exerciseExecutions ?? []).reduce(
      (sum, ex) => sum + (ex.setExecutions?.length ?? 0),
      0
    );
    const rawMin = w.durationMinutes && w.durationMinutes > 0 ? w.durationMinutes : 60;
    const activeMin =
      completedSets > 0 ? Math.min(Math.max(10, rawMin), Math.max(8, completedSets * 3.75)) : rawMin;
    const reportedMin =
      w.durationMinutes && w.durationMinutes > 0 ? w.durationMinutes : Math.round(activeMin);
    const resting = gross > 0 && activeMin > 0 ? Math.round(bmrPerMin * activeMin) : 0;
    const net = Math.max(0, gross - resting);
    grossCalories += gross;
    netCalories += net;
    duration += reportedMin;
    if (w.sessionRpe != null && reportedMin > 0) {
      rpeWeighted += w.sessionRpe * reportedMin;
      rpeWeight += reportedMin;
    }
    activities.push({
      id: w.id,
      kind: 'strength',
      title: strengthTitle,
      durationMinutes: reportedMin,
      grossCaloriesBurned: Math.round(gross),
      netCaloriesBurned: Math.round(net),
      caloriesSource: 'estimated',
    });
  }

  for (const r of runs) {
    kinds.push('running');
    const runTitle = `Corrida ${r.distanceKm.toFixed(1)} km`;
    titles.push(runTitle);
    const gross = Math.max(0, r.caloriesBurned ?? 0);
    const min =
      r.durationSeconds > 0
        ? Math.round(r.durationSeconds / 60)
        : Math.max(1, Math.round(r.distanceKm * 6));
    const resting = gross > 0 && min > 0 ? Math.round(bmrPerMin * min) : 0;
    const net = gross > 0 ? Math.max(Math.round(gross * 0.85), gross - resting) : 0;
    grossCalories += gross;
    netCalories += net;
    duration += min;
    if (r.sessionRpe != null && min > 0) {
      rpeWeighted += r.sessionRpe * min;
      rpeWeight += min;
    }
    activities.push({
      id: r.id,
      kind: 'running',
      title: runTitle,
      durationMinutes: min,
      grossCaloriesBurned: Math.round(gross),
      netCaloriesBurned: Math.round(net),
      caloriesSource: r.caloriesSource,
    });
  }

  for (const c of crossActivities) {
    kinds.push('cross');
    const crossTitle = c.title || 'Cross-Training';
    titles.push(crossTitle);
    const gross = Math.max(0, c.caloriesBurned ?? 0);
    const min = c.durationMinutes && c.durationMinutes > 0 ? c.durationMinutes : 45;
    const resting = gross > 0 && min > 0 ? Math.round(bmrPerMin * min) : 0;
    const net = Math.max(0, gross - resting);
    grossCalories += gross;
    netCalories += net;
    duration += min;
    if (c.sessionRpe != null && min > 0) {
      rpeWeighted += c.sessionRpe * min;
      rpeWeight += min;
    }
    activities.push({
      id: c.id,
      kind: 'cross',
      title: crossTitle,
      durationMinutes: min,
      grossCaloriesBurned: Math.round(gross),
      netCaloriesBurned: Math.round(net),
      caloriesSource: 'estimated',
    });
  }

  const roundedGross = Math.round(grossCalories);
  const roundedNet = Math.round(netCalories);

  return {
    date,
    caloriesBurned: roundedGross,
    grossCaloriesBurned: roundedGross,
    netCaloriesBurned: roundedNet,
    bmrDeductedCalories: Math.max(0, roundedGross - roundedNet),
    trainingType: deriveDailyTrainingType(kinds),
    workoutTitle: titles.join(' + '),
    durationMinutes: duration > 0 ? duration : undefined,
    sessionRpe: rpeWeight > 0 ? Number((rpeWeighted / rpeWeight).toFixed(1)) : undefined,
    activityCount,
    activities,
  };
}

export interface DaySyncExtras {
  athleteProfileId?: string;
  sleepHours?: number | null;
  bodyWeightKg?: number | null;
  stressLevel?: number | null;
  /**
   * When true and the day has no activity left (e.g. a duplicated run was removed),
   * sends caloriesBurned=0 / 'Descanso' to clear stale values in the tracker.
   */
  clearIfEmpty?: boolean;
}

/**
 * Sends the consolidated (summed) activity of a day to the Metabolic Tracker.
 * Safe to call after any activity is created/updated/deleted. Never throws.
 */
export async function syncDayToMetabolicTracker(
  date: string,
  extras: DaySyncExtras = {},
  athleteProfileIdArg?: string
): Promise<SyncResult> {
  const athleteProfileId = athleteProfileIdArg || extras.athleteProfileId || 'singleton';
  try {
    const aggregate = await buildDailyActivityAggregate(date, athleteProfileId);
    const recovery = {
      ...(extras.sleepHours != null ? { sleepHours: extras.sleepHours } : {}),
      ...(extras.bodyWeightKg != null ? { bodyWeightKg: extras.bodyWeightKg } : {}),
      ...(extras.stressLevel != null ? { stressLevel: extras.stressLevel } : {}),
    };

    if (!aggregate) {
      if (extras.clearIfEmpty) {
        return await syncActivityToMetabolicTracker(
          {
            date,
            athleteProfileId,
            caloriesBurned: 0,
            grossCaloriesBurned: 0,
            netCaloriesBurned: 0,
            bmrDeductedCalories: 0,
            activities: [],
            trainingType: 'Descanso',
            workoutTitle: null,
            ...recovery,
          },
          { athleteProfileId }
        );
      }
      if (Object.keys(recovery).length > 0) {
        return await syncActivityToMetabolicTracker(
          { date, athleteProfileId, ...recovery },
          { athleteProfileId }
        );
      }
      return { success: true };
    }

    return await syncActivityToMetabolicTracker(
      {
        date,
        athleteProfileId,
        caloriesBurned: aggregate.caloriesBurned,
        grossCaloriesBurned: aggregate.grossCaloriesBurned,
        netCaloriesBurned: aggregate.netCaloriesBurned,
        bmrDeductedCalories: aggregate.bmrDeductedCalories,
        activities: aggregate.activities,
        trainingType: aggregate.trainingType,
        workoutTitle: aggregate.workoutTitle,
        durationMinutes: aggregate.durationMinutes,
        sessionRpe: aggregate.sessionRpe,
        ...recovery,
      },
      { athleteProfileId }
    );
  } catch (err) {
    console.warn(`[MetabolicSync] Falha ao consolidar/sincronizar o dia ${date}:`, err);
    return { success: false, error: err instanceof Error ? err.message : String(err) };
  }
}

/**
 * Sequentially syncs several days (deduplicated) to the Metabolic Tracker.
 */
export async function syncDaysToMetabolicTracker(
  dates: Iterable<string>,
  extras: Omit<DaySyncExtras, 'sleepHours' | 'bodyWeightKg' | 'stressLevel'> = {},
  athleteProfileIdArg?: string
): Promise<number> {
  let ok = 0;
  for (const date of Array.from(new Set(dates)).sort()) {
    const res = await syncDayToMetabolicTracker(date, extras, athleteProfileIdArg);
    if (res.success) ok++;
  }
  return ok;
}

/**
 * Consulta os dados de nutrição e recuperação de um dia específico no Rastreador Metabólico.
 */
export async function fetchDailyNutrition(
  date: string,
  athleteProfileId: string = 'singleton'
): Promise<DailyNutritionData | null> {
  if (!isISODate(date)) {
    return null;
  }

  try {
    const { userEmail } = await getSyncConfig({ athleteProfileId });
    const emailQuery = userEmail ? `&userEmail=${encodeURIComponent(userEmail)}` : '';
    const { response } = await fetchFromMetabolicTracker(
      `/api/integrations/trainer/nutrition?date=${encodeURIComponent(date)}${emailQuery}`,
      { method: 'GET' },
      4000,
      { athleteProfileId, userEmail }
    );

    if (!response.ok) {
      return null;
    }

    const data = await response.json();
    if (data.nutrition) {
      const n: DailyNutritionData = data.nutrition;
      // Atualiza cache local com nutrição e métricas de recuperação
      await prisma.wellnessDaily.upsert({
        where: { athleteProfileId_date: { athleteProfileId, date } },
        update: {
          caloriesConsumed: toOptionalInt(n.caloriesConsumed),
          proteinConsumed: toOptionalInt(n.proteinConsumed),
          calorieTarget: toOptionalInt(n.currentCalorieTarget),
          dietGoal: n.dietGoal,
          bodyWeightKg: n.weight ?? undefined,
          sleepHours: n.sleepHours ?? undefined,
          stressLevel: toOptionalInt(n.stressLevel) ?? undefined,
        },
        create: {
          date,
          athleteProfileId,
          caloriesConsumed: toOptionalInt(n.caloriesConsumed),
          proteinConsumed: toOptionalInt(n.proteinConsumed),
          calorieTarget: toOptionalInt(n.currentCalorieTarget),
          dietGoal: n.dietGoal,
          bodyWeightKg: n.weight,
          sleepHours: n.sleepHours,
          stressLevel: toOptionalInt(n.stressLevel),
        },
      });
      return n;
    }
    return null;
  } catch {
    // Retorna do cache se o Rastreador estiver offline
    const cached = await prisma.wellnessDaily.findUnique({
      where: { athleteProfileId_date: { athleteProfileId, date } },
    });
    if (cached) {
      return {
        date,
        caloriesConsumed: cached.caloriesConsumed,
        proteinConsumed: cached.proteinConsumed,
        currentCalorieTarget: cached.calorieTarget,
        dietGoal: cached.dietGoal,
        weight: cached.bodyWeightKg,
        sleepHours: cached.sleepHours,
        stressLevel: cached.stressLevel,
      };
    }
    return null;
  }
}

/**
 * Reconcilia um período (ex: últimos 14 dias), enviando treinos pendentes
 * (e limpando dias sem atividade via clearIfEmpty) e importando dados de nutrição correspondentes.
 */
export async function reconcileEcosystemRange(
  startDate: string,
  endDate: string,
  athleteProfileId: string = 'singleton'
): Promise<{
  syncedDaysCount: number;
  nutritionDaysImported: number;
  errors: string[];
  errorCode?: string;
  statusCode?: number;
}> {
  if (!isISODate(startDate) || !isISODate(endDate)) {
    return {
      syncedDaysCount: 0,
      nutritionDaysImported: 0,
      errors: ['Período inválido: datas devem estar no formato YYYY-MM-DD.'],
    };
  }

  const errors: string[] = [];
  let nutritionDaysImported = 0;
  let syncedDaysCount = 0;
  let errorCode: string | undefined;
  let statusCode: number | undefined;

  const runningProfileId = await resolveRunningProfileIdForAthlete(athleteProfileId);
  const [workoutDays, runDays, crossDays, wellnessList, syncConfig] = await Promise.all([
    prisma.workoutExecution.findMany({
      where: { athleteProfileId, date: { gte: startDate, lte: endDate }, status: 'completed' },
      select: { date: true },
    }),
    runningProfileId
      ? prisma.runningExecution.findMany({
          where: { runningProfileId, date: { gte: startDate, lte: endDate } },
          select: { date: true },
        })
      : Promise.resolve([]),
    prisma.crossTrainingActivity.findMany({
      where: { athleteProfileId, date: { gte: startDate, lte: endDate }, status: 'completed' },
      select: { date: true },
    }),
    prisma.wellnessDaily.findMany({
      where: {
        athleteProfileId,
        date: { gte: startDate, lte: endDate },
      },
    }),
    getSyncConfig({ athleteProfileId }),
  ]);

  const wellnessMap = new Map(wellnessList.map((w) => [w.date, w]));
  const activeDates = new Set<string>([
    ...workoutDays.map((d) => d.date),
    ...runDays.map((d) => d.date),
    ...crossDays.map((d) => d.date),
  ]);

  // 1. Itera todos os dias do intervalo (até 60 dias) para reenviar ativos e limpar dias vazios
  const allDatesInRange: string[] = [];
  let cursor = startDate;
  for (let i = 0; i < 60 && cursor <= endDate; i++) {
    allDatesInRange.push(cursor);
    cursor = shiftISODate(cursor, 1);
  }

  for (const date of allDatesInRange) {
    const w = wellnessMap.get(date);
    const hasActivity = activeDates.has(date);
    const result = await syncDayToMetabolicTracker(
      date,
      {
        clearIfEmpty: true,
        sleepHours: w?.sleepHours && w.sleepHours > 0 ? w.sleepHours : undefined,
        bodyWeightKg: w?.bodyWeightKg && w.bodyWeightKg > 0 ? w.bodyWeightKg : undefined,
        stressLevel: w?.stressLevel && w.stressLevel > 0 ? w.stressLevel : undefined,
      },
      athleteProfileId
    );

    if (result.success) {
      if (hasActivity) syncedDaysCount++;
    } else if (result.code === 'USER_NOT_FOUND' || result.statusCode === 401) {
      errorCode = result.code || 'UNAUTHORIZED';
      statusCode = result.statusCode;
      errors.push(result.error || `HTTP ${result.statusCode}`);
      break;
    } else if (result.error) {
      errors.push(`${date}: ${result.error}`);
    }
  }

  // 2. Pede ao Rastreador o bloco de nutrição do intervalo (se o usuário está pareado/autenticado)
  if (!errorCode) {
    try {
      const emailQuery = syncConfig.userEmail
        ? `&userEmail=${encodeURIComponent(syncConfig.userEmail)}`
        : '';
      const { response: res } = await fetchFromMetabolicTracker(
        `/api/integrations/trainer/nutrition?startDate=${encodeURIComponent(startDate)}&endDate=${encodeURIComponent(endDate)}${emailQuery}`,
        { method: 'GET' },
        5000,
        { athleteProfileId, userEmail: syncConfig.userEmail }
      );

      if (res.ok) {
        const data = await res.json();
        if (Array.isArray(data.items)) {
          for (const item of data.items as DailyNutritionData[]) {
            await prisma.wellnessDaily.upsert({
              where: { athleteProfileId_date: { athleteProfileId, date: item.date } },
              update: {
                caloriesConsumed: toOptionalInt(item.caloriesConsumed),
                proteinConsumed: toOptionalInt(item.proteinConsumed),
                calorieTarget: toOptionalInt(item.currentCalorieTarget),
                dietGoal: item.dietGoal,
                bodyWeightKg: item.weight ?? undefined,
                sleepHours: item.sleepHours ?? undefined,
                stressLevel: toOptionalInt(item.stressLevel) ?? undefined,
              },
              create: {
                date: item.date,
                athleteProfileId,
                caloriesConsumed: toOptionalInt(item.caloriesConsumed),
                proteinConsumed: toOptionalInt(item.proteinConsumed),
                calorieTarget: toOptionalInt(item.currentCalorieTarget),
                dietGoal: item.dietGoal,
                bodyWeightKg: item.weight,
                sleepHours: item.sleepHours,
                stressLevel: toOptionalInt(item.stressLevel),
              },
            });
            nutritionDaysImported++;
          }
        }
      } else {
        const errBody = await res.json().catch(() => null);
        if (res.status === 404 && errBody?.error === 'USER_NOT_FOUND') {
          errorCode = 'USER_NOT_FOUND';
          statusCode = 404;
          errors.push(errBody.message || 'Usuário não cadastrado no Rastreador Metabólico.');
        } else {
          errors.push(`Nutrição: HTTP ${res.status}`);
        }
      }
    } catch (err) {
      errors.push(`Falha ao importar nutrição: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  return {
    syncedDaysCount,
    nutritionDaysImported,
    errors,
    ...(errorCode ? { errorCode } : {}),
    ...(statusCode ? { statusCode } : {}),
  };
}
