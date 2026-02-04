/**
 * Report Generator for KiConnect GitLab Tracker
 * Generates Markdown reports for daily summaries and analysis
 */

import * as fs from "node:fs/promises";
import * as path from "node:path";
import * as os from "node:os";

import type { IssuesSummary, TrackedIssue } from "./issue-tracker.js";
import type { MRsSummary, TrackedMergeRequest } from "./mr-tracker.js";
import type { PipelinesSummary, PipelineHealth, TrackedPipeline } from "./pipeline-monitor.js";
import type { ProjectHealthReport } from "./ai-analyzer.js";

export interface ReportGeneratorConfig {
  baseDir: string;
  timezone: string;
}

const DEFAULT_CONFIG: ReportGeneratorConfig = {
  baseDir: path.join(os.homedir(), ".openclaw", "workspace", "kiconnect-tracker"),
  timezone: "Europe/Berlin",
};

export interface DailyReportData {
  date: string;
  projectName: string;
  issues: IssuesSummary;
  mrs: MRsSummary;
  pipelines: PipelinesSummary;
  pipelineHealth: PipelineHealth;
  healthReport?: ProjectHealthReport;
}

export class ReportGenerator {
  private config: ReportGeneratorConfig;

  constructor(config: Partial<ReportGeneratorConfig> = {}) {
    const next: ReportGeneratorConfig = { ...DEFAULT_CONFIG };
    if (typeof config.baseDir === "string" && config.baseDir.trim().length > 0) {
      next.baseDir = config.baseDir;
    }
    if (typeof config.timezone === "string" && config.timezone.trim().length > 0) {
      next.timezone = config.timezone;
    }
    this.config = next;
  }

  /**
   * Ensure report directories exist
   */
  private async ensureDirectories(): Promise<void> {
    const dirs = [
      this.config.baseDir,
      path.join(this.config.baseDir, "reports"),
      path.join(this.config.baseDir, "cache"),
      path.join(this.config.baseDir, "analysis"),
    ];

    for (const dir of dirs) {
      await fs.mkdir(dir, { recursive: true });
    }
  }

  /**
   * Get current date string in YYYY-MM-DD format
   */
  private getDateString(): string {
    const now = new Date();
    const formatter = new Intl.DateTimeFormat("en-CA", {
      timeZone: this.config.timezone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    });
    return formatter.format(now);
  }

  /**
   * Get current datetime string
   */
  private getDateTimeString(): string {
    const now = new Date();
    const formatter = new Intl.DateTimeFormat("en-GB", {
      timeZone: this.config.timezone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
    return formatter.format(now).replace(",", "");
  }

  /**
   * Generate a daily report in Markdown format
   */
  async generateDailyReport(data: DailyReportData): Promise<string> {
    await this.ensureDirectories();

    const lines: string[] = [];

    // Header
    lines.push(`# ${data.projectName} Daily Report`);
    lines.push(`**Date:** ${data.date}`);
    lines.push(`**Generated:** ${this.getDateTimeString()}`);
    lines.push("");

    // Executive Summary
    lines.push("## Executive Summary");
    lines.push("");
    if (data.healthReport) {
      const healthEmoji = data.healthReport.overallHealth === "healthy" ? "🟢"
        : data.healthReport.overallHealth === "needs-attention" ? "🟡"
        : "🔴";
      lines.push(`**Overall Health:** ${healthEmoji} ${data.healthReport.overallHealth.toUpperCase()}`);
      lines.push("");
      lines.push(data.healthReport.summary);
    } else {
      const pipelineEmoji = data.pipelineHealth.status === "healthy" ? "🟢"
        : data.pipelineHealth.status === "degraded" ? "🟡"
        : "🔴";
      lines.push(`**Pipeline Health:** ${pipelineEmoji} ${data.pipelineHealth.status.toUpperCase()} (${data.pipelineHealth.successRate}% success rate)`);
    }
    lines.push("");

    // Quick Stats
    lines.push("### Quick Stats");
    lines.push("");
    lines.push("| Metric | Count |");
    lines.push("|--------|-------|");
    lines.push(`| Open Issues | ${data.issues.open} |`);
    lines.push(`| Forgotten Issues | ${data.issues.forgotten} |`);
    lines.push(`| Overdue Issues | ${data.issues.overdue} |`);
    lines.push(`| Open MRs | ${data.mrs.open} |`);
    lines.push(`| MRs Ready to Merge | ${data.mrs.readyToMerge.length} |`);
    lines.push(`| Pipeline Success Rate | ${data.pipelines.successRate}% |`);
    lines.push("");

    // Recommendations
    if (data.healthReport?.recommendations && data.healthReport.recommendations.length > 0) {
      lines.push("### Recommendations");
      lines.push("");
      for (const rec of data.healthReport.recommendations) {
        lines.push(`- ${rec}`);
      }
      lines.push("");
    }

    // Issues Section
    lines.push("---");
    lines.push("");
    lines.push("## Issues");
    lines.push("");

    // Forgotten Issues
    if (data.issues.forgottenIssues.length > 0) {
      lines.push("### ⚠️ Forgotten Issues");
      lines.push("");
      lines.push("Issues with no activity for over 30 days:");
      lines.push("");
      for (const issue of data.issues.forgottenIssues.slice(0, 10)) {
        lines.push(`- [#${issue.iid}](${issue.web_url}) **${issue.title}** - ${issue.daysSinceUpdate} days inactive`);
      }
      if (data.issues.forgottenIssues.length > 10) {
        lines.push(`- ... and ${data.issues.forgottenIssues.length - 10} more`);
      }
      lines.push("");
    }

    // Overdue Issues
    if (data.issues.overdueIssues.length > 0) {
      lines.push("### 🔴 Overdue Issues");
      lines.push("");
      for (const issue of data.issues.overdueIssues.slice(0, 10)) {
        lines.push(`- [#${issue.iid}](${issue.web_url}) **${issue.title}** - Due: ${issue.due_date}`);
      }
      lines.push("");
    }

    // Priority Issues
    if (data.healthReport?.prioritizedIssues && data.healthReport.prioritizedIssues.length > 0) {
      lines.push("### 🎯 Priority Issues");
      lines.push("");
      for (const issue of data.healthReport.prioritizedIssues) {
        lines.push(`- **#${issue.iid}** ${issue.title}`);
        lines.push(`  - Reason: ${issue.reason}`);
      }
      lines.push("");
    }

    // Recently Updated Issues
    if (data.issues.recentlyUpdated.length > 0) {
      lines.push("### 📝 Recently Updated");
      lines.push("");
      for (const issue of data.issues.recentlyUpdated.slice(0, 5)) {
        lines.push(`- [#${issue.iid}](${issue.web_url}) ${issue.title}`);
      }
      lines.push("");
    }

    // Issue Distribution
    lines.push("### Distribution");
    lines.push("");
    if (Object.keys(data.issues.byLabel).length > 0) {
      lines.push("**By Label:**");
      const sortedLabels = Object.entries(data.issues.byLabel).sort((a, b) => b[1] - a[1]);
      for (const [label, count] of sortedLabels.slice(0, 10)) {
        lines.push(`- \`${label}\`: ${count}`);
      }
      lines.push("");
    }

    if (Object.keys(data.issues.byAssignee).length > 0) {
      lines.push("**By Assignee:**");
      const sortedAssignees = Object.entries(data.issues.byAssignee).sort((a, b) => b[1] - a[1]);
      for (const [assignee, count] of sortedAssignees.slice(0, 10)) {
        lines.push(`- @${assignee}: ${count}`);
      }
      lines.push("");
    }

    // MRs Section
    lines.push("---");
    lines.push("");
    lines.push("## Merge Requests");
    lines.push("");

    // Ready to Merge
    if (data.mrs.readyToMerge.length > 0) {
      lines.push("### ✅ Ready to Merge");
      lines.push("");
      for (const mr of data.mrs.readyToMerge.slice(0, 5)) {
        lines.push(`- [!${mr.iid}](${mr.web_url}) **${mr.title}** by @${mr.author.username}`);
      }
      lines.push("");
    }

    // Needs Attention
    if (data.mrs.needsAttention.length > 0) {
      lines.push("### ⚠️ Needs Attention");
      lines.push("");
      for (const mr of data.mrs.needsAttention.slice(0, 5)) {
        const issues: string[] = [];
        if (mr.hasConflicts) issues.push("conflicts");
        if (mr.isPipelineFailing) issues.push("failing pipeline");
        if (mr.isStale) issues.push(`stale (${mr.daysSinceUpdate}d)`);
        lines.push(`- [!${mr.iid}](${mr.web_url}) **${mr.title}** - ${issues.join(", ")}`);
      }
      lines.push("");
    }

    // Stale MRs
    if (data.mrs.staleMRs.length > 0) {
      lines.push("### ⏰ Stale MRs");
      lines.push("");
      for (const mr of data.mrs.staleMRs.slice(0, 5)) {
        lines.push(`- [!${mr.iid}](${mr.web_url}) ${mr.title} - ${mr.daysSinceUpdate} days`);
      }
      lines.push("");
    }

    // Pipelines Section
    lines.push("---");
    lines.push("");
    lines.push("## Pipelines");
    lines.push("");

    // Pipeline Health
    const pipelineEmoji = data.pipelineHealth.status === "healthy" ? "🟢"
      : data.pipelineHealth.status === "degraded" ? "🟡"
      : "🔴";
    lines.push(`**Status:** ${pipelineEmoji} ${data.pipelineHealth.status.toUpperCase()}`);
    lines.push(`**Success Rate:** ${data.pipelineHealth.successRate}%`);
    lines.push(`**Average Duration:** ${data.pipelineHealth.avgDuration} minutes`);
    lines.push("");

    // Pipeline Trends
    lines.push("### Trends");
    lines.push("");
    lines.push("| Period | Total | Success | Failed |");
    lines.push("|--------|-------|---------|--------|");
    lines.push(`| Last 24h | ${data.pipelines.trends.lastDay.total} | ${data.pipelines.trends.lastDay.successful} | ${data.pipelines.trends.lastDay.failed} |`);
    lines.push(`| Last 7d | ${data.pipelines.trends.lastWeek.total} | ${data.pipelines.trends.lastWeek.successful} | ${data.pipelines.trends.lastWeek.failed} |`);
    lines.push(`| Last 30d | ${data.pipelines.trends.lastMonth.total} | ${data.pipelines.trends.lastMonth.successful} | ${data.pipelines.trends.lastMonth.failed} |`);
    lines.push("");

    // Recent Failures
    if (data.pipelineHealth.recentFailures.length > 0) {
      lines.push("### ❌ Recent Failures");
      lines.push("");
      for (const pipeline of data.pipelineHealth.recentFailures.slice(0, 5)) {
        lines.push(`- [Pipeline #${pipeline.id}](${pipeline.web_url}) on \`${pipeline.ref}\` - ${pipeline.daysSinceRun}d ago`);
      }
      lines.push("");
    }

    // Pipeline Recommendations
    if (data.pipelineHealth.recommendations.length > 0) {
      lines.push("### Recommendations");
      lines.push("");
      for (const rec of data.pipelineHealth.recommendations) {
        lines.push(`- ${rec}`);
      }
      lines.push("");
    }

    // Footer
    lines.push("---");
    lines.push("");
    lines.push("*Report generated by KiConnect GitLab Tracker*");

    const content = lines.join("\n");

    // Save to file
    const filename = `${data.date}.md`;
    const filepath = path.join(this.config.baseDir, "reports", filename);
    await fs.writeFile(filepath, content, "utf-8");

    return filepath;
  }

  /**
   * Generate a quick status report (shorter format)
   */
  generateQuickStatus(data: DailyReportData): string {
    const lines: string[] = [];

    lines.push(`# ${data.projectName} Status - ${data.date}`);
    lines.push("");

    // Health indicator
    const healthEmoji = data.pipelineHealth.status === "healthy" ? "🟢"
      : data.pipelineHealth.status === "degraded" ? "🟡"
      : "🔴";

    lines.push(`${healthEmoji} **Pipeline:** ${data.pipelineHealth.successRate}% success`);
    lines.push(`📋 **Issues:** ${data.issues.open} open, ${data.issues.forgotten} forgotten`);
    lines.push(`🔀 **MRs:** ${data.mrs.open} open, ${data.mrs.readyToMerge.length} ready`);
    lines.push("");

    // Top concerns
    const concerns: string[] = [];
    if (data.issues.forgotten > 0) {
      concerns.push(`${data.issues.forgotten} forgotten issues need attention`);
    }
    if (data.mrs.needsAttention.length > 0) {
      concerns.push(`${data.mrs.needsAttention.length} MRs need attention`);
    }
    if (data.pipelineHealth.recentFailures.length > 0) {
      concerns.push(`${data.pipelineHealth.recentFailures.length} recent pipeline failures`);
    }

    if (concerns.length > 0) {
      lines.push("**Concerns:**");
      for (const concern of concerns) {
        lines.push(`- ${concern}`);
      }
    } else {
      lines.push("**No immediate concerns.** 👍");
    }

    return lines.join("\n");
  }

  /**
   * Save analysis results to cache
   */
  async saveAnalysis(name: string, data: unknown): Promise<string> {
    await this.ensureDirectories();
    const filepath = path.join(this.config.baseDir, "analysis", `${name}.json`);
    await fs.writeFile(filepath, JSON.stringify(data, null, 2), "utf-8");
    return filepath;
  }

  /**
   * Load cached analysis
   */
  async loadAnalysis<T>(name: string): Promise<T | null> {
    try {
      const filepath = path.join(this.config.baseDir, "analysis", `${name}.json`);
      const content = await fs.readFile(filepath, "utf-8");
      return JSON.parse(content) as T;
    } catch {
      return null;
    }
  }

  /**
   * Save state
   */
  async saveState(state: Record<string, unknown>): Promise<void> {
    await this.ensureDirectories();
    const filepath = path.join(this.config.baseDir, "state.json");
    await fs.writeFile(filepath, JSON.stringify(state, null, 2), "utf-8");
  }

  /**
   * Load state
   */
  async loadState(): Promise<Record<string, unknown>> {
    try {
      const filepath = path.join(this.config.baseDir, "state.json");
      const content = await fs.readFile(filepath, "utf-8");
      return JSON.parse(content);
    } catch {
      return {};
    }
  }

  /**
   * Cache issues data
   */
  async cacheIssues(issues: TrackedIssue[]): Promise<void> {
    await this.ensureDirectories();
    const filepath = path.join(this.config.baseDir, "cache", "issues.json");
    await fs.writeFile(filepath, JSON.stringify(issues, null, 2), "utf-8");
  }

  /**
   * Cache MRs data
   */
  async cacheMRs(mrs: TrackedMergeRequest[]): Promise<void> {
    await this.ensureDirectories();
    const filepath = path.join(this.config.baseDir, "cache", "mrs.json");
    await fs.writeFile(filepath, JSON.stringify(mrs, null, 2), "utf-8");
  }

  /**
   * Cache pipelines data
   */
  async cachePipelines(pipelines: TrackedPipeline[]): Promise<void> {
    await this.ensureDirectories();
    const filepath = path.join(this.config.baseDir, "cache", "pipelines.json");
    await fs.writeFile(filepath, JSON.stringify(pipelines, null, 2), "utf-8");
  }

  /**
   * Get the reports directory path
   */
  getReportsDir(): string {
    return path.join(this.config.baseDir, "reports");
  }

  /**
   * List all available reports
   */
  async listReports(): Promise<string[]> {
    await this.ensureDirectories();
    const reportsDir = this.getReportsDir();
    const files = await fs.readdir(reportsDir);
    return files.filter(f => f.endsWith(".md")).sort().reverse();
  }
}
