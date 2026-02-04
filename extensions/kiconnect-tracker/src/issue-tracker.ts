/**
 * Issue Tracker for KiConnect GitLab Tracker
 * Handles issue fetching, classification, and forgotten issue detection
 */

import type { GitLabClient, GitLabIssue } from "./gitlab-client.js";
import type { AIAnalyzer, IssueAnalysis } from "./ai-analyzer.js";

export interface TrackedIssue extends GitLabIssue {
  analysis?: IssueAnalysis;
  daysSinceCreated: number;
  daysSinceUpdate: number;
  isForgotten: boolean;
  isOverdue: boolean;
}

export interface IssuesSummary {
  total: number;
  open: number;
  closed: number;
  forgotten: number;
  overdue: number;
  byLabel: Record<string, number>;
  byAssignee: Record<string, number>;
  recentlyUpdated: TrackedIssue[];
  forgottenIssues: TrackedIssue[];
  overdueIssues: TrackedIssue[];
  highPriority: TrackedIssue[];
}

export interface IssueTrackerConfig {
  forgottenDays: number;
  includeClosedIssues: boolean;
}

const DEFAULT_CONFIG: IssueTrackerConfig = {
  forgottenDays: 30,
  includeClosedIssues: true,
};

export class IssueTracker {
  private gitlab: GitLabClient;
  private analyzer: AIAnalyzer | null;
  private config: IssueTrackerConfig;

  constructor(gitlab: GitLabClient, analyzer: AIAnalyzer | null = null, config: Partial<IssueTrackerConfig> = {}) {
    this.gitlab = gitlab;
    this.analyzer = analyzer;
    this.config = { ...DEFAULT_CONFIG, ...config };
  }

  /**
   * Fetch and enrich all issues with tracking metadata
   */
  async getAllIssues(): Promise<TrackedIssue[]> {
    const state = this.config.includeClosedIssues ? "all" : "opened";
    const issues = await this.gitlab.getIssues(state);

    const now = new Date();
    return issues.map(issue => this.enrichIssue(issue, now));
  }

  /**
   * Get only open issues
   */
  async getOpenIssues(): Promise<TrackedIssue[]> {
    const issues = await this.gitlab.getIssues("opened");
    const now = new Date();
    return issues.map(issue => this.enrichIssue(issue, now));
  }

  /**
   * Enrich a single issue with tracking metadata
   */
  private enrichIssue(issue: GitLabIssue, now: Date): TrackedIssue {
    const createdAt = new Date(issue.created_at);
    const updatedAt = new Date(issue.updated_at);
    const daysSinceCreated = Math.floor((now.getTime() - createdAt.getTime()) / (1000 * 60 * 60 * 24));
    const daysSinceUpdate = Math.floor((now.getTime() - updatedAt.getTime()) / (1000 * 60 * 60 * 24));

    const isForgotten = issue.state === "opened" && daysSinceUpdate > this.config.forgottenDays;

    let isOverdue = false;
    if (issue.due_date && issue.state === "opened") {
      const dueDate = new Date(issue.due_date);
      isOverdue = now > dueDate;
    }

    return {
      ...issue,
      daysSinceCreated,
      daysSinceUpdate,
      isForgotten,
      isOverdue,
    };
  }

  /**
   * Get forgotten issues (no activity for > forgottenDays)
   */
  async getForgottenIssues(): Promise<TrackedIssue[]> {
    const issues = await this.getOpenIssues();
    return issues.filter(issue => issue.isForgotten);
  }

  /**
   * Get overdue issues (past due date)
   */
  async getOverdueIssues(): Promise<TrackedIssue[]> {
    const issues = await this.getOpenIssues();
    return issues.filter(issue => issue.isOverdue);
  }

  /**
   * Get issues by label
   */
  async getIssuesByLabel(label: string): Promise<TrackedIssue[]> {
    const issues = await this.getAllIssues();
    return issues.filter(issue => issue.labels.includes(label));
  }

  /**
   * Get unassigned issues
   */
  async getUnassignedIssues(): Promise<TrackedIssue[]> {
    const issues = await this.getOpenIssues();
    return issues.filter(issue => issue.assignees.length === 0);
  }

  /**
   * Generate a comprehensive summary of all issues
   */
  async getSummary(): Promise<IssuesSummary> {
    const allIssues = await this.getAllIssues();
    const openIssues = allIssues.filter(i => i.state === "opened");
    const closedIssues = allIssues.filter(i => i.state === "closed");
    const forgottenIssues = openIssues.filter(i => i.isForgotten);
    const overdueIssues = openIssues.filter(i => i.isOverdue);

    // Group by label
    const byLabel: Record<string, number> = {};
    for (const issue of openIssues) {
      for (const label of issue.labels) {
        byLabel[label] = (byLabel[label] || 0) + 1;
      }
    }

    // Group by assignee
    const byAssignee: Record<string, number> = {};
    for (const issue of openIssues) {
      if (issue.assignees.length === 0) {
        byAssignee["unassigned"] = (byAssignee["unassigned"] || 0) + 1;
      } else {
        for (const assignee of issue.assignees) {
          byAssignee[assignee.username] = (byAssignee[assignee.username] || 0) + 1;
        }
      }
    }

    // Recently updated (last 7 days)
    const recentlyUpdated = openIssues
      .filter(i => i.daysSinceUpdate <= 7)
      .sort((a, b) => a.daysSinceUpdate - b.daysSinceUpdate);

    // High priority issues (by labels or weight)
    const highPriority = openIssues.filter(i =>
      i.labels.some(l => l.toLowerCase().includes("critical") || l.toLowerCase().includes("urgent") || l.toLowerCase().includes("high")) ||
      (i.weight !== null && i.weight >= 5)
    );

    return {
      total: allIssues.length,
      open: openIssues.length,
      closed: closedIssues.length,
      forgotten: forgottenIssues.length,
      overdue: overdueIssues.length,
      byLabel,
      byAssignee,
      recentlyUpdated: recentlyUpdated.slice(0, 10),
      forgottenIssues: forgottenIssues.sort((a, b) => b.daysSinceUpdate - a.daysSinceUpdate),
      overdueIssues: overdueIssues.sort((a, b) => new Date(a.due_date!).getTime() - new Date(b.due_date!).getTime()),
      highPriority,
    };
  }

  /**
   * Analyze issues using AI
   */
  async analyzeIssues(issues: TrackedIssue[], maxIssues: number = 10): Promise<TrackedIssue[]> {
    if (!this.analyzer) {
      return issues;
    }

    const toAnalyze = issues.slice(0, maxIssues);
    const analyzed: TrackedIssue[] = [];

    for (const issue of toAnalyze) {
      try {
        // Get comments for context
        const notes = await this.gitlab.getIssueNotes(issue.iid);
        const analysis = await this.analyzer.analyzeIssue(issue, notes);
        analyzed.push({ ...issue, analysis });
      } catch (error) {
        // Continue without analysis if it fails
        analyzed.push(issue);
      }
    }

    // Add remaining issues without analysis
    for (const issue of issues.slice(maxIssues)) {
      analyzed.push(issue);
    }

    return analyzed;
  }

  /**
   * Find issues that may have been resolved but not closed
   */
  async findPotentiallyResolvedIssues(): Promise<TrackedIssue[]> {
    const openIssues = await this.getOpenIssues();
    const potentiallyResolved: TrackedIssue[] = [];

    for (const issue of openIssues) {
      // Check for keywords in recent comments that might indicate resolution
      try {
        const notes = await this.gitlab.getIssueNotes(issue.iid);
        const recentNotes = notes.slice(-5);

        const resolvedKeywords = ["fixed", "resolved", "done", "completed", "merged", "closed", "working now", "issue is fixed"];
        const hasResolutionComment = recentNotes.some(note =>
          resolvedKeywords.some(keyword => note.body.toLowerCase().includes(keyword))
        );

        if (hasResolutionComment && issue.daysSinceUpdate > 7) {
          potentiallyResolved.push(issue);
        }
      } catch {
        // Skip if we can't get notes
      }
    }

    return potentiallyResolved;
  }

  /**
   * Get a quick status report for an issue
   */
  getQuickStatus(issue: TrackedIssue): string {
    const parts: string[] = [];

    if (issue.state === "closed") {
      parts.push("✅ Closed");
    } else {
      parts.push("🔵 Open");
    }

    if (issue.isForgotten) {
      parts.push(`⚠️ Forgotten (${issue.daysSinceUpdate} days)`);
    }

    if (issue.isOverdue) {
      parts.push("🔴 Overdue");
    }

    if (issue.assignees.length === 0) {
      parts.push("👤 Unassigned");
    }

    if (issue.analysis) {
      parts.push(`Priority: ${issue.analysis.priority}`);
    }

    return parts.join(" | ");
  }
}
