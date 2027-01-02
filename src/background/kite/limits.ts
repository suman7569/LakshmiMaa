export const LIMITS = {
  quote: { interval: 1_000, safety: 25 },
  historical: { interval: 333, safety: 25 },
  general: { interval: 100, safety: 10 },
} as const;
