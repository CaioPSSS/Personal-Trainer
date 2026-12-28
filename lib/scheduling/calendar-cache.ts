const CALENDAR_SYNC_TTL_MS = 15_000;
const lastSyncByAthlete = new Map<string, number>();

export function shouldSyncCalendar(athleteProfileId: string, forceSync = false): boolean {
  const nowMs = Date.now();
  const lastSyncMs = lastSyncByAthlete.get(athleteProfileId) ?? 0;
  if (forceSync || nowMs - lastSyncMs >= CALENDAR_SYNC_TTL_MS) {
    lastSyncByAthlete.set(athleteProfileId, nowMs);
    return true;
  }
  return false;
}

export function invalidateCalendarSyncCache(athleteProfileId: string): void {
  lastSyncByAthlete.delete(athleteProfileId);
}
