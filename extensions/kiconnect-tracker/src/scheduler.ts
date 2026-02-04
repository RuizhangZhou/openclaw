/**
 * Scheduler for KiConnect GitLab Tracker
 * Handles work hours detection and scheduling logic
 */

export interface SchedulerConfig {
  workStartHour: number;
  workEndHour: number;
  reportHour: number;
  timezone: string;
}

const DEFAULT_CONFIG: SchedulerConfig = {
  workStartHour: 8,
  workEndHour: 18,
  reportHour: 7,
  timezone: "Europe/Berlin",
};

export class Scheduler {
  private config: SchedulerConfig;

  constructor(config: Partial<SchedulerConfig> = {}) {
    const next: SchedulerConfig = { ...DEFAULT_CONFIG };
    if (typeof config.workStartHour === "number" && Number.isFinite(config.workStartHour)) {
      next.workStartHour = config.workStartHour;
    }
    if (typeof config.workEndHour === "number" && Number.isFinite(config.workEndHour)) {
      next.workEndHour = config.workEndHour;
    }
    if (typeof config.reportHour === "number" && Number.isFinite(config.reportHour)) {
      next.reportHour = config.reportHour;
    }
    if (typeof config.timezone === "string" && config.timezone.trim().length > 0) {
      next.timezone = config.timezone;
    }
    this.config = next;
  }

  /**
   * Get current hour in configured timezone
   */
  getCurrentHour(): number {
    const now = new Date();
    const formatter = new Intl.DateTimeFormat("en-US", {
      timeZone: this.config.timezone,
      hour: "numeric",
      hour12: false,
    });
    return parseInt(formatter.format(now), 10);
  }

  /**
   * Get current day of week (0 = Sunday, 6 = Saturday)
   */
  getCurrentDayOfWeek(): number {
    const now = new Date();
    const formatter = new Intl.DateTimeFormat("en-US", {
      timeZone: this.config.timezone,
      weekday: "narrow",
    });
    const day = formatter.format(now);
    const days = ["S", "M", "T", "W", "T", "F", "S"];
    return days.indexOf(day);
  }

  /**
   * Check if current time is during work hours
   */
  isWorkHours(): boolean {
    const hour = this.getCurrentHour();
    const dayOfWeek = this.getCurrentDayOfWeek();

    // Weekend is not work hours
    if (dayOfWeek === 0 || dayOfWeek === 6) {
      return false;
    }

    return hour >= this.config.workStartHour && hour < this.config.workEndHour;
  }

  /**
   * Check if current time is off-hours (suitable for deep analysis)
   */
  isOffHours(): boolean {
    return !this.isWorkHours();
  }

  /**
   * Check if it's time for the daily report
   */
  isReportTime(): boolean {
    const hour = this.getCurrentHour();
    const dayOfWeek = this.getCurrentDayOfWeek();

    // Report on weekdays at report hour
    if (dayOfWeek >= 1 && dayOfWeek <= 5) {
      return hour === this.config.reportHour;
    }

    return false;
  }

  /**
   * Check if it's weekend
   */
  isWeekend(): boolean {
    const dayOfWeek = this.getCurrentDayOfWeek();
    return dayOfWeek === 0 || dayOfWeek === 6;
  }

  /**
   * Get analysis intensity based on current time
   * Off-hours allow for deeper analysis, work hours should be minimal
   */
  getAnalysisIntensity(): "minimal" | "standard" | "deep" {
    if (this.isWorkHours()) {
      return "minimal";
    }
    if (this.isWeekend()) {
      return "deep";
    }
    return "standard";
  }

  /**
   * Get recommended delay before next analysis (in milliseconds)
   */
  getRecommendedDelay(): number {
    if (this.isWorkHours()) {
      // During work hours, check less frequently (30 min)
      return 30 * 60 * 1000;
    }
    if (this.isWeekend()) {
      // Weekend, longer intervals (4 hours)
      return 4 * 60 * 60 * 1000;
    }
    // Off-hours, standard interval (2 hours)
    return 2 * 60 * 60 * 1000;
  }

  /**
   * Get time until next off-hours period (in minutes)
   */
  getMinutesUntilOffHours(): number {
    if (this.isOffHours()) {
      return 0;
    }

    const hour = this.getCurrentHour();
    const now = new Date();
    const minuteOfHour = now.getMinutes();

    // Calculate minutes until work end
    const hoursUntilEnd = this.config.workEndHour - hour - 1;
    const minutesUntilEnd = (hoursUntilEnd * 60) + (60 - minuteOfHour);

    return minutesUntilEnd;
  }

  /**
   * Get time until next report time (in minutes)
   */
  getMinutesUntilReportTime(): number {
    const hour = this.getCurrentHour();
    const dayOfWeek = this.getCurrentDayOfWeek();
    const now = new Date();
    const minuteOfHour = now.getMinutes();

    // If it's weekend, calculate to Monday
    let daysToAdd = 0;
    if (dayOfWeek === 0) {
      daysToAdd = 1; // Sunday -> Monday
    } else if (dayOfWeek === 6) {
      daysToAdd = 2; // Saturday -> Monday
    } else if (hour >= this.config.reportHour) {
      daysToAdd = 1; // Past report time today, next day
      if (dayOfWeek === 5) {
        daysToAdd = 3; // Friday past report time -> Monday
      }
    }

    const hoursUntil = (daysToAdd * 24) + (this.config.reportHour - hour) - (minuteOfHour > 0 ? 1 : 0);
    const minutesUntil = (hoursUntil * 60) + (60 - minuteOfHour);

    return minutesUntil;
  }

  /**
   * Get a human-readable status of current schedule
   */
  getStatus(): string {
    const parts: string[] = [];

    if (this.isWorkHours()) {
      parts.push("📍 Currently: Work hours");
      parts.push(`⏰ Off-hours in: ${this.getMinutesUntilOffHours()} minutes`);
    } else if (this.isWeekend()) {
      parts.push("📍 Currently: Weekend");
    } else {
      parts.push("📍 Currently: Off-hours");
    }

    parts.push(`📊 Analysis intensity: ${this.getAnalysisIntensity()}`);
    parts.push(`📅 Next report in: ${this.getMinutesUntilReportTime()} minutes`);

    return parts.join("\n");
  }

  /**
   * Generate cron expressions for the three scheduled tasks
   */
  getCronExpressions(): {
    dailyReport: string;
    offHoursAnalysis: string;
    weekendDeepAnalysis: string;
  } {
    return {
      // Daily report at 7:00 AM on weekdays
      dailyReport: `0 ${this.config.reportHour} * * 1-5`,
      // Off-hours analysis at 20:00, 22:00, 00:00, 02:00, 04:00, 06:00
      offHoursAnalysis: `0 20,22,0,2,4,6 * * *`,
      // Weekend deep analysis on Saturday at 9:00 AM
      weekendDeepAnalysis: `0 9 * * 6`,
    };
  }
}

/**
 * Create a scheduler from environment variables
 */
export function createSchedulerFromEnv(): Scheduler {
  const workStartHour = process.env.WORK_START_HOUR
    ? parseInt(process.env.WORK_START_HOUR, 10)
    : undefined;
  const workEndHour = process.env.WORK_END_HOUR
    ? parseInt(process.env.WORK_END_HOUR, 10)
    : undefined;
  const reportHour = process.env.REPORT_HOUR
    ? parseInt(process.env.REPORT_HOUR, 10)
    : undefined;
  const timezone = process.env.TIMEZONE;

  return new Scheduler({
    ...(workStartHour !== undefined && { workStartHour }),
    ...(workEndHour !== undefined && { workEndHour }),
    ...(reportHour !== undefined && { reportHour }),
    ...(timezone && { timezone }),
  });
}
