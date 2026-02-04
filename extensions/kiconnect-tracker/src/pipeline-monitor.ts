/**
 * Pipeline Monitor for KiConnect GitLab Tracker
 * Handles CI/CD pipeline monitoring and analysis
 */

import type { GitLabClient, GitLabPipeline } from "./gitlab-client.js";

export interface TrackedPipeline extends GitLabPipeline {
  durationMinutes: number | null;
  daysSinceRun: number;
  isRecent: boolean;
  isFailure: boolean;
  isSuccess: boolean;
}

export interface PipelinesSummary {
  total: number;
  successful: number;
  failed: number;
  running: number;
  pending: number;
  canceled: number;
  successRate: number;
  avgDurationMinutes: number;
  recentPipelines: TrackedPipeline[];
  failedPipelines: TrackedPipeline[];
  byRef: Record<string, { total: number; successful: number; failed: number }>;
  bySource: Record<string, number>;
  trends: {
    lastDay: { total: number; successful: number; failed: number };
    lastWeek: { total: number; successful: number; failed: number };
    lastMonth: { total: number; successful: number; failed: number };
  };
}

export interface PipelineHealth {
  status: "healthy" | "degraded" | "critical";
  successRate: number;
  recentFailures: TrackedPipeline[];
  avgDuration: number;
  recommendations: string[];
}

export class PipelineMonitor {
  private gitlab: GitLabClient;

  constructor(gitlab: GitLabClient) {
    this.gitlab = gitlab;
  }

  /**
   * Fetch and enrich all pipelines with tracking metadata
   */
  async getAllPipelines(): Promise<TrackedPipeline[]> {
    const pipelines = await this.gitlab.getPipelines();
    const now = new Date();
    return pipelines.map(pipeline => this.enrichPipeline(pipeline, now));
  }

  /**
   * Get recent pipelines (last N)
   */
  async getRecentPipelines(limit: number = 20): Promise<TrackedPipeline[]> {
    const all = await this.getAllPipelines();
    return all.slice(0, limit);
  }

  /**
   * Enrich a single pipeline with tracking metadata
   */
  private enrichPipeline(pipeline: GitLabPipeline, now: Date): TrackedPipeline {
    const createdAt = new Date(pipeline.created_at);
    const daysSinceRun = Math.floor((now.getTime() - createdAt.getTime()) / (1000 * 60 * 60 * 24));

    let durationMinutes: number | null = null;
    if (pipeline.started_at && pipeline.finished_at) {
      const started = new Date(pipeline.started_at);
      const finished = new Date(pipeline.finished_at);
      durationMinutes = Math.round((finished.getTime() - started.getTime()) / (1000 * 60));
    }

    const isRecent = daysSinceRun <= 7;
    const isFailure = pipeline.status === "failed";
    const isSuccess = pipeline.status === "success";

    return {
      ...pipeline,
      durationMinutes,
      daysSinceRun,
      isRecent,
      isFailure,
      isSuccess,
    };
  }

  /**
   * Get failed pipelines
   */
  async getFailedPipelines(): Promise<TrackedPipeline[]> {
    const pipelines = await this.gitlab.getPipelines("failed");
    const now = new Date();
    return pipelines.map(p => this.enrichPipeline(p, now));
  }

  /**
   * Get running pipelines
   */
  async getRunningPipelines(): Promise<TrackedPipeline[]> {
    const pipelines = await this.gitlab.getPipelines("running");
    const now = new Date();
    return pipelines.map(p => this.enrichPipeline(p, now));
  }

  /**
   * Get pipelines for a specific branch
   */
  async getPipelinesForBranch(ref: string): Promise<TrackedPipeline[]> {
    const pipelines = await this.gitlab.getPipelines(undefined, ref);
    const now = new Date();
    return pipelines.map(p => this.enrichPipeline(p, now));
  }

  /**
   * Generate a comprehensive summary of all pipelines
   */
  async getSummary(): Promise<PipelinesSummary> {
    const allPipelines = await this.getAllPipelines();
    const now = new Date();

    const successful = allPipelines.filter(p => p.isSuccess);
    const failed = allPipelines.filter(p => p.isFailure);
    const running = allPipelines.filter(p => p.status === "running");
    const pending = allPipelines.filter(p => p.status === "pending" || p.status === "waiting_for_resource" || p.status === "preparing");
    const canceled = allPipelines.filter(p => p.status === "canceled");

    // Calculate success rate (excluding running/pending)
    const completed = allPipelines.filter(p => p.status === "success" || p.status === "failed");
    const successRate = completed.length > 0
      ? Math.round((successful.length / completed.length) * 100)
      : 100;

    // Calculate average duration
    const withDuration = allPipelines.filter(p => p.durationMinutes !== null);
    const avgDurationMinutes = withDuration.length > 0
      ? Math.round(withDuration.reduce((sum, p) => sum + (p.durationMinutes || 0), 0) / withDuration.length)
      : 0;

    // Group by ref (branch)
    const byRef: Record<string, { total: number; successful: number; failed: number }> = {};
    for (const pipeline of allPipelines) {
      if (!byRef[pipeline.ref]) {
        byRef[pipeline.ref] = { total: 0, successful: 0, failed: 0 };
      }
      byRef[pipeline.ref].total++;
      if (pipeline.isSuccess) byRef[pipeline.ref].successful++;
      if (pipeline.isFailure) byRef[pipeline.ref].failed++;
    }

    // Group by source
    const bySource: Record<string, number> = {};
    for (const pipeline of allPipelines) {
      bySource[pipeline.source] = (bySource[pipeline.source] || 0) + 1;
    }

    // Calculate trends
    const oneDayAgo = new Date(now.getTime() - 24 * 60 * 60 * 1000);
    const oneWeekAgo = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
    const oneMonthAgo = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);

    const filterByDate = (pipelines: TrackedPipeline[], since: Date) =>
      pipelines.filter(p => new Date(p.created_at) >= since);

    const calculateStats = (pipelines: TrackedPipeline[]) => ({
      total: pipelines.length,
      successful: pipelines.filter(p => p.isSuccess).length,
      failed: pipelines.filter(p => p.isFailure).length,
    });

    const trends = {
      lastDay: calculateStats(filterByDate(allPipelines, oneDayAgo)),
      lastWeek: calculateStats(filterByDate(allPipelines, oneWeekAgo)),
      lastMonth: calculateStats(filterByDate(allPipelines, oneMonthAgo)),
    };

    return {
      total: allPipelines.length,
      successful: successful.length,
      failed: failed.length,
      running: running.length,
      pending: pending.length,
      canceled: canceled.length,
      successRate,
      avgDurationMinutes,
      recentPipelines: allPipelines.slice(0, 10),
      failedPipelines: failed.slice(0, 10),
      byRef,
      bySource,
      trends,
    };
  }

  /**
   * Get pipeline health assessment
   */
  async getHealth(): Promise<PipelineHealth> {
    const summary = await this.getSummary();
    const recentFailures = summary.failedPipelines.filter(p => p.daysSinceRun <= 7);

    let status: "healthy" | "degraded" | "critical";
    if (summary.successRate >= 90 && recentFailures.length <= 1) {
      status = "healthy";
    } else if (summary.successRate >= 70 || recentFailures.length <= 3) {
      status = "degraded";
    } else {
      status = "critical";
    }

    const recommendations: string[] = [];

    if (summary.successRate < 90) {
      recommendations.push(`Improve pipeline success rate (currently ${summary.successRate}%)`);
    }

    if (recentFailures.length > 0) {
      recommendations.push(`Investigate ${recentFailures.length} recent pipeline failure(s)`);
    }

    if (summary.avgDurationMinutes > 30) {
      recommendations.push(`Consider optimizing pipeline duration (avg ${summary.avgDurationMinutes} min)`);
    }

    // Check for branch-specific issues
    for (const [ref, stats] of Object.entries(summary.byRef)) {
      const branchSuccessRate = stats.total > 0 ? Math.round((stats.successful / stats.total) * 100) : 100;
      if (branchSuccessRate < 70 && stats.total >= 3) {
        recommendations.push(`Branch '${ref}' has low success rate (${branchSuccessRate}%)`);
      }
    }

    return {
      status,
      successRate: summary.successRate,
      recentFailures,
      avgDuration: summary.avgDurationMinutes,
      recommendations,
    };
  }

  /**
   * Get a quick status report for a pipeline
   */
  getQuickStatus(pipeline: TrackedPipeline): string {
    const parts: string[] = [];

    switch (pipeline.status) {
      case "success":
        parts.push("✅ Success");
        break;
      case "failed":
        parts.push("❌ Failed");
        break;
      case "running":
        parts.push("🔄 Running");
        break;
      case "pending":
      case "waiting_for_resource":
      case "preparing":
        parts.push("⏳ Pending");
        break;
      case "canceled":
        parts.push("⚪ Canceled");
        break;
      case "skipped":
        parts.push("⏭️ Skipped");
        break;
      case "manual":
        parts.push("👆 Manual");
        break;
      case "scheduled":
        parts.push("🕐 Scheduled");
        break;
      default:
        parts.push(`📊 ${pipeline.status}`);
    }

    parts.push(`Branch: ${pipeline.ref}`);

    if (pipeline.durationMinutes !== null) {
      parts.push(`Duration: ${pipeline.durationMinutes}min`);
    }

    if (pipeline.daysSinceRun > 0) {
      parts.push(`${pipeline.daysSinceRun}d ago`);
    } else {
      parts.push("Today");
    }

    return parts.join(" | ");
  }

  /**
   * Find flaky pipelines (alternating success/failure)
   */
  async findFlakyPipelines(): Promise<{ ref: string; flakinessScore: number }[]> {
    const allPipelines = await this.getAllPipelines();
    const byRef: Record<string, TrackedPipeline[]> = {};

    for (const pipeline of allPipelines) {
      if (!byRef[pipeline.ref]) {
        byRef[pipeline.ref] = [];
      }
      byRef[pipeline.ref].push(pipeline);
    }

    const flaky: { ref: string; flakinessScore: number }[] = [];

    for (const [ref, pipelines] of Object.entries(byRef)) {
      if (pipelines.length < 5) continue;

      // Count status changes in recent pipelines
      const recent = pipelines.slice(0, 10);
      let changes = 0;
      for (let i = 1; i < recent.length; i++) {
        if (recent[i].isSuccess !== recent[i - 1].isSuccess) {
          changes++;
        }
      }

      const flakinessScore = changes / (recent.length - 1);
      if (flakinessScore > 0.5) {
        flaky.push({ ref, flakinessScore: Math.round(flakinessScore * 100) });
      }
    }

    return flaky.sort((a, b) => b.flakinessScore - a.flakinessScore);
  }
}
