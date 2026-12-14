import { describe, expect, test } from 'bun:test';
import {
  FAR_HOURS,
  NEAR_HOURS,
  NEAR_SHARE,
  timelineTicks,
  timelineX,
} from '@/features/quota/forecast/timelineScale';
import { HOUR_MS } from '@/utils/time/durations';

const now = new Date(2026, 11, 14, 14, 20).getTime();

describe('quota timeline scale', () => {
  test('gives the next hours most of the width and compresses the week', () => {
    expect(timelineX(now - HOUR_MS, now)).toBe(0);
    expect(timelineX(now, now)).toBe(0);
    expect(timelineX(now + (NEAR_HOURS / 2) * HOUR_MS, now)).toBeCloseTo(NEAR_SHARE * 50);
    expect(timelineX(now + NEAR_HOURS * HOUR_MS, now)).toBeCloseTo(NEAR_SHARE * 100);
    expect(timelineX(now + FAR_HOURS * HOUR_MS, now)).toBe(100);
    expect(timelineX(now + 30 * 24 * HOUR_MS, now)).toBe(100);
  });
  test('ticks on even clock hours and local midnights', () => {
    const { near, days } = timelineTicks(now);
    expect(near.map((t) => new Date(t).getHours())).toEqual([16, 18, 20]);
    expect(days.every((t) => new Date(t).getHours() === 0)).toBe(true);
    expect(new Date(days[0]).getDate()).toBe(15);
    expect(days.length).toBe(7);
  });
});
