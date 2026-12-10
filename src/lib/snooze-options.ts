export interface SnoozeOption {
  id: "later" | "tomorrow" | "weekend" | "next-week";
  label: string;
  until: Date;
}

const MORNING = 8;

function morningIn(now: Date, days: number): Date {
  const date = new Date(now);
  date.setDate(date.getDate() + days);
  date.setHours(MORNING, 0, 0, 0);
  return date;
}

/** The usual "remind me" choices, in local time. */
export function snoozeOptions(now: Date = new Date()): SnoozeOption[] {
  const day = now.getDay(); // 0 Sunday … 6 Saturday
  const options: SnoozeOption[] = [
    { id: "later", label: "Later today", until: new Date(now.getTime() + 3 * 3600_000) },
    { id: "tomorrow", label: "Tomorrow", until: morningIn(now, 1) },
  ];
  if (day >= 1 && day <= 4) {
    options.push({ id: "weekend", label: "This weekend", until: morningIn(now, 6 - day) });
  }
  options.push({ id: "next-week", label: "Next week", until: morningIn(now, (8 - day) % 7 || 7) });
  return options;
}
