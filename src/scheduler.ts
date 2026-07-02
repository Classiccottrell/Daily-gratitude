import cron from "node-cron";
import { config } from "./config.js";

const DAY_NUMBERS: Record<string, number> = {
  SUN: 0,
  MON: 1,
  TUE: 2,
  WED: 3,
  THU: 4,
  FRI: 5,
  SAT: 6,
};

function parseTime(value: string, name: string): { hour: number; minute: number } {
  const match = /^(\d{1,2}):(\d{2})$/.exec(value.trim());
  if (!match) throw new Error(`${name} must be HH:MM (24h), got "${value}"`);
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (hour > 23 || minute > 59) {
    throw new Error(`${name} must be a valid 24h time, got "${value}"`);
  }
  return { hour, minute };
}

export function buildDailyCronExpression(time: string): string {
  const { hour, minute } = parseTime(time, "PROMPT_TIME");
  return `${minute} ${hour} * * *`;
}

export function buildWeeklyCronExpression(day: string, time: string): string {
  const dayNumber = DAY_NUMBERS[day.trim().toUpperCase()];
  if (dayNumber === undefined) {
    throw new Error(
      `THEME_JOB_DAY must be one of ${Object.keys(DAY_NUMBERS).join(", ")}, got "${day}"`,
    );
  }
  const { hour, minute } = parseTime(time, "THEME_JOB_TIME");
  return `${minute} ${hour} * * ${dayNumber}`;
}

export interface ScheduledJobs {
  onDailyPrompt: () => Promise<void>;
  onThemeJob: () => Promise<void>;
}

export function startSchedulers(jobs: ScheduledJobs): void {
  const daily = buildDailyCronExpression(config.promptTime);
  const weekly = buildWeeklyCronExpression(config.themeJobDay, config.themeJobTime);

  const guarded = (name: string, job: () => Promise<void>) => async () => {
    try {
      await job();
    } catch (error) {
      console.error(`${name} failed:`, error);
    }
  };

  cron.schedule(daily, guarded("Daily prompt", jobs.onDailyPrompt), {
    timezone: config.timezone,
  });
  cron.schedule(weekly, guarded("Theme job", jobs.onThemeJob), {
    timezone: config.timezone,
  });

  console.log(
    `Scheduled: daily prompt at ${config.promptTime}, theme job ${config.themeJobDay} ` +
      `${config.themeJobTime} (${config.timezone})`,
  );
}
