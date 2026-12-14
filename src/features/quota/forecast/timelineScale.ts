/**
 * Shared time axis of the quota overview. Short windows reset within hours,
 * weekly ones within days, so the axis is split: the next NEAR_HOURS take
 * NEAR_SHARE of the width, the rest of the week is compressed after them.
 *
 * Pure: `nowMs` is always passed in. Ticks use the local clock.
 */

import { HOUR_MS } from '@/utils/time/durations';

export const NEAR_HOURS = 8;
export const FAR_HOURS = 168;
export const NEAR_SHARE = 0.7;

/** Position of `ms` on the axis in percent (0 = now, 100 = one week ahead). */
export function timelineX(ms: number, nowMs: number): number {
  const hours = Math.max(0, (ms - nowMs) / HOUR_MS);
  if (hours <= NEAR_HOURS) return (hours / NEAR_HOURS) * NEAR_SHARE * 100;
  const far = Math.min(1, (hours - NEAR_HOURS) / (FAR_HOURS - NEAR_HOURS));
  return (NEAR_SHARE + (1 - NEAR_SHARE) * far) * 100;
}

/** Even clock hours inside the near zone, and local midnights after it. */
export function timelineTicks(nowMs: number) {
  const near: number[] = [];
  const nearEnd = nowMs + NEAR_HOURS * HOUR_MS;
  const hour = new Date(nowMs);
  hour.setMinutes(0, 0, 0);
  hour.setHours(hour.getHours() + 1);
  if (hour.getHours() % 2) hour.setHours(hour.getHours() + 1);
  // Keep labels clear of "now" and of the zone boundary.
  for (; hour.getTime() < nearEnd - HOUR_MS / 2; hour.setHours(hour.getHours() + 2)) {
    if (hour.getTime() - nowMs >= HOUR_MS / 2) near.push(hour.getTime());
  }
  const days: number[] = [];
  const day = new Date(nearEnd);
  day.setHours(24, 0, 0, 0);
  for (; day.getTime() < nowMs + FAR_HOURS * HOUR_MS; day.setDate(day.getDate() + 1)) {
    days.push(day.getTime());
  }
  return { near, days };
}
