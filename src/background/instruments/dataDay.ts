const IST_OFFSET = 5.5 * 60 * 60 * 1000;

export function dataDay(now: number = Date.now()): string {
  const ist = new Date(now + IST_OFFSET);
  let date = Date.UTC(
    ist.getUTCFullYear(),
    ist.getUTCMonth(),
    ist.getUTCDate(),
  );
  if (
    ist.getUTCHours() < 8 ||
    (ist.getUTCHours() === 8 && ist.getUTCMinutes() < 30)
  ) {
    date -= 24 * 60 * 60 * 1000;
  }
  return new Date(date).toISOString().slice(0, 10);
}

export function istToday(now: number = Date.now()): string {
  return new Date(now + IST_OFFSET).toISOString().slice(0, 10);
}
