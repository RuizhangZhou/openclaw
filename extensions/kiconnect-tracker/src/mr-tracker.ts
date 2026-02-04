/**
 * Merge Request Tracker for KiConnect GitLab Tracker
 * Handles MR fetching, classification, and status tracking
 */

import type { GitLabClient, GitLabMergeRequest } from "./gitlab-client.js";

export interface TrackedMergeRequest extends GitLabMergeRequest {
  daysSinceCreated: number;
  daysSinceUpdate: number;
  isStale: boolean;
  needsReview: boolean;
  hasConflicts: boolean;
  isPipelineFailing: boolean;
}

export interface MRsSummary {
  total: number;
  open: number;
  merged: number;
  closed: number;
  stale: number;
  needingReview: number;
  withConflicts: number;
  failingPipelines: number;
  byAuthor: Record<string, number>;
  byTargetBranch: Record<string, number>;
  recentlyUpdated: TrackedMergeRequest[];
  staleMRs: TrackedMergeRequest[];
  readyToMerge: TrackedMergeRequest[];
  needsAttention: TrackedMergeRequest[];
}

export interface MRTrackerConfig {
  staleDays: number;
}

const DEFAULT_CONFIG: MRTrackerConfig = {
  staleDays: 14,
};

export class MRTracker {
  private gitlab: GitLabClient;
  private config: MRTrackerConfig;

  constructor(gitlab: GitLabClient, config: Partial<MRTrackerConfig> = {}) {
    this.gitlab = gitlab;
    this.config = { ...DEFAULT_CONFIG, ...config };
  }

  /**
   * Fetch and enrich all MRs with tracking metadata
   */
  async getAllMRs(): Promise<TrackedMergeRequest[]> {
    const mrs = await this.gitlab.getMergeRequests("all");
    const now = new Date();
    return mrs.map(mr => this.enrichMR(mr, now));
  }

  /**
   * Get only open MRs
   */
  async getOpenMRs(): Promise<TrackedMergeRequest[]> {
    const mrs = await this.gitlab.getMergeRequests("opened");
    const now = new Date();
    return mrs.map(mr => this.enrichMR(mr, now));
  }

  /**
   * Enrich a single MR with tracking metadata
   */
  private enrichMR(mr: GitLabMergeRequest, now: Date): TrackedMergeRequest {
    const createdAt = new Date(mr.created_at);
    const updatedAt = new Date(mr.updated_at);
    const daysSinceCreated = Math.floor((now.getTime() - createdAt.getTime()) / (1000 * 60 * 60 * 24));
    const daysSinceUpdate = Math.floor((now.getTime() - updatedAt.getTime()) / (1000 * 60 * 60 * 24));

    const isStale = mr.state === "opened" && daysSinceUpdate > this.config.staleDays;
    const needsReview = mr.state === "opened" && mr.reviewers.length === 0 && !mr.draft;
    const hasConflicts = mr.has_conflicts;
    const isPipelineFailing = mr.pipeline?.status === "failed";

    return {
      ...mr,
      daysSinceCreated,
      daysSinceUpdate,
      isStale,
      needsReview,
      hasConflicts,
      isPipelineFailing,
    };
  }

  /**
   * Get stale MRs (no activity for > staleDays)
   */
  async getStaleMRs(): Promise<TrackedMergeRequest[]> {
    const mrs = await this.getOpenMRs();
    return mrs.filter(mr => mr.isStale);
  }

  /**
   * Get MRs that need review
   */
  async getMRsNeedingReview(): Promise<TrackedMergeRequest[]> {
    const mrs = await this.getOpenMRs();
    return mrs.filter(mr => mr.needsReview);
  }

  /**
   * Get MRs with conflicts
   */
  async getMRsWithConflicts(): Promise<TrackedMergeRequest[]> {
    const mrs = await this.getOpenMRs();
    return mrs.filter(mr => mr.hasConflicts);
  }

  /**
   * Get MRs with failing pipelines
   */
  async getMRsWithFailingPipelines(): Promise<TrackedMergeRequest[]> {
    const mrs = await this.getOpenMRs();
    return mrs.filter(mr => mr.isPipelineFailing);
  }

  /**
   * Get MRs ready to merge (no conflicts, passing pipeline, not draft)
   */
  async getReadyToMerge(): Promise<TrackedMergeRequest[]> {
    const mrs = await this.getOpenMRs();
    return mrs.filter(mr =>
      !mr.draft &&
      !mr.work_in_progress &&
      !mr.hasConflicts &&
      mr.pipeline?.status === "success"
    );
  }

  /**
   * Get draft MRs
   */
  async getDraftMRs(): Promise<TrackedMergeRequest[]> {
    const mrs = await this.getOpenMRs();
    return mrs.filter(mr => mr.draft || mr.work_in_progress);
  }

  /**
   * Generate a comprehensive summary of all MRs
   */
  async getSummary(): Promise<MRsSummary> {
    const allMRs = await this.getAllMRs();
    const openMRs = allMRs.filter(mr => mr.state === "opened");
    const mergedMRs = allMRs.filter(mr => mr.state === "merged");
    const closedMRs = allMRs.filter(mr => mr.state === "closed");
    const staleMRs = openMRs.filter(mr => mr.isStale);
    const needingReview = openMRs.filter(mr => mr.needsReview);
    const withConflicts = openMRs.filter(mr => mr.hasConflicts);
    const failingPipelines = openMRs.filter(mr => mr.isPipelineFailing);

    // Group by author
    const byAuthor: Record<string, number> = {};
    for (const mr of openMRs) {
      const author = mr.author.username;
      byAuthor[author] = (byAuthor[author] || 0) + 1;
    }

    // Group by target branch
    const byTargetBranch: Record<string, number> = {};
    for (const mr of openMRs) {
      const branch = mr.target_branch;
      byTargetBranch[branch] = (byTargetBranch[branch] || 0) + 1;
    }

    // Recently updated (last 7 days)
    const recentlyUpdated = openMRs
      .filter(mr => mr.daysSinceUpdate <= 7)
      .sort((a, b) => a.daysSinceUpdate - b.daysSinceUpdate);

    // Ready to merge
    const readyToMerge = openMRs.filter(mr =>
      !mr.draft &&
      !mr.work_in_progress &&
      !mr.hasConflicts &&
      mr.pipeline?.status === "success"
    );

    // Needs attention (conflicts, failing pipelines, or stale)
    const needsAttention = openMRs.filter(mr =>
      mr.hasConflicts || mr.isPipelineFailing || mr.isStale
    );

    return {
      total: allMRs.length,
      open: openMRs.length,
      merged: mergedMRs.length,
      closed: closedMRs.length,
      stale: staleMRs.length,
      needingReview: needingReview.length,
      withConflicts: withConflicts.length,
      failingPipelines: failingPipelines.length,
      byAuthor,
      byTargetBranch,
      recentlyUpdated: recentlyUpdated.slice(0, 10),
      staleMRs,
      readyToMerge,
      needsAttention,
    };
  }

  /**
   * Get a quick status report for an MR
   */
  getQuickStatus(mr: TrackedMergeRequest): string {
    const parts: string[] = [];

    if (mr.state === "merged") {
      parts.push("✅ Merged");
    } else if (mr.state === "closed") {
      parts.push("❌ Closed");
    } else {
      if (mr.draft || mr.work_in_progress) {
        parts.push("📝 Draft");
      } else {
        parts.push("🔵 Open");
      }
    }

    if (mr.hasConflicts) {
      parts.push("⚠️ Conflicts");
    }

    if (mr.isPipelineFailing) {
      parts.push("🔴 Pipeline failing");
    } else if (mr.pipeline?.status === "success") {
      parts.push("✅ Pipeline passed");
    } else if (mr.pipeline?.status === "running") {
      parts.push("🔄 Pipeline running");
    }

    if (mr.isStale) {
      parts.push(`⏰ Stale (${mr.daysSinceUpdate} days)`);
    }

    if (mr.needsReview) {
      parts.push("👀 Needs reviewer");
    }

    return parts.join(" | ");
  }

  /**
   * Get MR review bottlenecks
   */
  async getReviewBottlenecks(): Promise<{
    avgReviewTime: number;
    longestWaiting: TrackedMergeRequest[];
    reviewerWorkload: Record<string, number>;
  }> {
    const openMRs = await this.getOpenMRs();
    const nonDraftMRs = openMRs.filter(mr => !mr.draft && !mr.work_in_progress);

    // Calculate average time waiting for review
    const totalDays = nonDraftMRs.reduce((sum, mr) => sum + mr.daysSinceCreated, 0);
    const avgReviewTime = nonDraftMRs.length > 0 ? Math.round(totalDays / nonDraftMRs.length) : 0;

    // Find longest waiting MRs
    const longestWaiting = nonDraftMRs
      .sort((a, b) => b.daysSinceCreated - a.daysSinceCreated)
      .slice(0, 5);

    // Calculate reviewer workload
    const reviewerWorkload: Record<string, number> = {};
    for (const mr of nonDraftMRs) {
      for (const reviewer of mr.reviewers) {
        reviewerWorkload[reviewer.username] = (reviewerWorkload[reviewer.username] || 0) + 1;
      }
    }

    return {
      avgReviewTime,
      longestWaiting,
      reviewerWorkload,
    };
  }
}
