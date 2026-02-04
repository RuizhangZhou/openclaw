/**
 * KiConnect GitLab Tracker Plugin
 *
 * A comprehensive GitLab project tracker for KiConnect that:
 * - Tracks issues, MRs, and CI/CD pipelines
 * - Uses KiConnect AI API for intelligent analysis
 * - Generates daily reports to local Markdown files
 * - Respects work hours for non-intrusive operation
 */

import { Type } from "@sinclair/typebox";

import type { OpenClawPluginApi } from "openclaw/plugin-sdk";
import { GitLabClient, createGitLabClientFromEnv } from "./src/gitlab-client.js";
import { AIAnalyzer, createAIAnalyzerFromEnv } from "./src/ai-analyzer.js";
import { IssueTracker } from "./src/issue-tracker.js";
import { MRTracker } from "./src/mr-tracker.js";
import { PipelineMonitor } from "./src/pipeline-monitor.js";
import { ReportGenerator, type DailyReportData } from "./src/report-generator.js";
import { Scheduler, createSchedulerFromEnv } from "./src/scheduler.js";

interface PluginConfig {
  gitlab?: {
    apiUrl?: string;
    accessToken?: string;
    projectId?: string;
  };
  kiconnect?: {
    apiUrl?: string;
    apiKey?: string;
    model?: string;
  };
  schedule?: {
    workStartHour?: number;
    workEndHour?: number;
    reportHour?: number;
    timezone?: string;
  };
  storage?: {
    baseDir?: string;
  };
  analysis?: {
    forgottenIssueDays?: number;
    includeClosedIssues?: boolean;
  };
}

function createClients(config: PluginConfig): {
  gitlab: GitLabClient;
  analyzer: AIAnalyzer | null;
  issueTracker: IssueTracker;
  mrTracker: MRTracker;
  pipelineMonitor: PipelineMonitor;
  reportGenerator: ReportGenerator;
  scheduler: Scheduler;
} {
  // Create GitLab client
  const gitlabConfig = {
    apiUrl: config.gitlab?.apiUrl || process.env.GITLAB_API_URL || "",
    accessToken: config.gitlab?.accessToken || process.env.GITLAB_ACCESS_TOKEN || "",
    projectId: config.gitlab?.projectId || process.env.GITLAB_PROJECT_ID || "",
  };

  if (!gitlabConfig.apiUrl || !gitlabConfig.accessToken || !gitlabConfig.projectId) {
    throw new Error("GitLab configuration incomplete. Set GITLAB_API_URL, GITLAB_ACCESS_TOKEN, and GITLAB_PROJECT_ID");
  }

  const gitlab = new GitLabClient(gitlabConfig);

  // Create AI analyzer (optional)
  let analyzer: AIAnalyzer | null = null;
  const kiconnectApiUrl = config.kiconnect?.apiUrl || process.env.KICONNECT_API_URL;
  const kiconnectApiKey = config.kiconnect?.apiKey || process.env.KICONNECT_API_KEY;
  if (kiconnectApiUrl && kiconnectApiKey) {
    analyzer = new AIAnalyzer({
      apiUrl: kiconnectApiUrl,
      apiKey: kiconnectApiKey,
      model: config.kiconnect?.model || process.env.KICONNECT_MODEL || "gpt-4.1",
    });
  }

  // Create trackers
  const issueTracker = new IssueTracker(gitlab, analyzer, {
    forgottenDays: config.analysis?.forgottenIssueDays ?? 30,
    includeClosedIssues: config.analysis?.includeClosedIssues ?? true,
  });

  const mrTracker = new MRTracker(gitlab);
  const pipelineMonitor = new PipelineMonitor(gitlab);

  // Create report generator
  const reportGenerator = new ReportGenerator({
    baseDir: config.storage?.baseDir,
    timezone: config.schedule?.timezone || process.env.TIMEZONE || "Europe/Berlin",
  });

  // Create scheduler
  const scheduler = new Scheduler({
    workStartHour: config.schedule?.workStartHour,
    workEndHour: config.schedule?.workEndHour,
    reportHour: config.schedule?.reportHour,
    timezone: config.schedule?.timezone || process.env.TIMEZONE,
  });

  return {
    gitlab,
    analyzer,
    issueTracker,
    mrTracker,
    pipelineMonitor,
    reportGenerator,
    scheduler,
  };
}

export default function register(api: OpenClawPluginApi) {
  const pluginConfig = (api.pluginConfig ?? {}) as PluginConfig;

  // Tool: Generate Daily Report
  api.registerTool(
    {
      name: "kiconnect-daily-report",
      description:
        "Generate a comprehensive daily report for the KiConnect GitLab project. " +
        "Includes issue status, MR status, pipeline health, and AI-powered recommendations. " +
        "Reports are saved to ~/.openclaw/workspace/kiconnect-tracker/reports/",
      parameters: Type.Object({
        useAI: Type.Optional(
          Type.Boolean({
            description: "Whether to use AI analysis for recommendations (default: true if API configured)",
          })
        ),
        model: Type.Optional(
          Type.String({
            description: "Override KiConnect model id for AI analysis (example: gpt-5.1)",
          })
        ),
      }),

      async execute(_id: string, params: Record<string, unknown>) {
        const clients = createClients(pluginConfig);
        const requestedModel = typeof params.model === "string" ? params.model.trim() : "";
        const analyzer =
          clients.analyzer && requestedModel ? clients.analyzer.withModel(requestedModel) : clients.analyzer;
        const useAI = params.useAI !== false && analyzer !== null;

        // Gather all data
        const [
          issuesSummary,
          mrsSummary,
          pipelinesSummary,
          pipelineHealth,
          projectInfo,
        ] = await Promise.all([
          clients.issueTracker.getSummary(),
          clients.mrTracker.getSummary(),
          clients.pipelineMonitor.getSummary(),
          clients.pipelineMonitor.getHealth(),
          clients.gitlab.getProject(),
        ]);

        // Generate AI health report if available
        let healthReport;
        if (useAI && analyzer) {
          const allIssues = await clients.issueTracker.getAllIssues();
          const allMRs = await clients.mrTracker.getAllMRs();
          const allPipelines = await clients.pipelineMonitor.getAllPipelines();
          healthReport = await analyzer.generateHealthReport(allIssues, allMRs, allPipelines);
        }

        // Generate report
        const reportData: DailyReportData = {
          date: new Date().toISOString().split("T")[0],
          projectName: projectInfo.name,
          issues: issuesSummary,
          mrs: mrsSummary,
          pipelines: pipelinesSummary,
          pipelineHealth,
          healthReport,
        };

        const reportPath = await clients.reportGenerator.generateDailyReport(reportData);
        const quickStatus = clients.reportGenerator.generateQuickStatus(reportData);

        return {
          content: [
            {
              type: "text",
              text: `Daily report generated successfully.\n\nSaved to: ${reportPath}\n\n${quickStatus}`,
            },
          ],
        };
      },
    },
    { optional: true }
  );

  // Tool: Get Issues Summary
  api.registerTool(
    {
      name: "kiconnect-issues",
      description:
        "Get a summary of GitLab issues for the KiConnect project. " +
        "Returns open, closed, forgotten, and overdue issues with distribution by label and assignee.",
      parameters: Type.Object({
        state: Type.Optional(
          Type.Union([Type.Literal("opened"), Type.Literal("closed"), Type.Literal("all")], {
            description: "Filter issues by state (default: all)",
          })
        ),
        forgotten: Type.Optional(
          Type.Boolean({
            description: "Only show forgotten issues (>30 days inactive)",
          })
        ),
        overdue: Type.Optional(
          Type.Boolean({
            description: "Only show overdue issues",
          })
        ),
      }),

      async execute(_id: string, params: Record<string, unknown>) {
        const clients = createClients(pluginConfig);

        if (params.forgotten) {
          const forgotten = await clients.issueTracker.getForgottenIssues();
          const lines = [
            `Found ${forgotten.length} forgotten issues (>30 days without activity):`,
            "",
            ...forgotten.slice(0, 20).map(
              (i) => `- #${i.iid}: ${i.title} (${i.daysSinceUpdate} days inactive) - ${i.web_url}`
            ),
          ];
          if (forgotten.length > 20) {
            lines.push(`... and ${forgotten.length - 20} more`);
          }
          return { content: [{ type: "text", text: lines.join("\n") }] };
        }

        if (params.overdue) {
          const overdue = await clients.issueTracker.getOverdueIssues();
          const lines = [
            `Found ${overdue.length} overdue issues:`,
            "",
            ...overdue.slice(0, 20).map(
              (i) => `- #${i.iid}: ${i.title} (Due: ${i.due_date}) - ${i.web_url}`
            ),
          ];
          if (overdue.length > 20) {
            lines.push(`... and ${overdue.length - 20} more`);
          }
          return { content: [{ type: "text", text: lines.join("\n") }] };
        }

        const summary = await clients.issueTracker.getSummary();
        const lines = [
          "## Issues Summary",
          "",
          `- Total: ${summary.total}`,
          `- Open: ${summary.open}`,
          `- Closed: ${summary.closed}`,
          `- Forgotten (>30d): ${summary.forgotten}`,
          `- Overdue: ${summary.overdue}`,
          "",
          "### By Label (top 10)",
          ...Object.entries(summary.byLabel)
            .sort((a, b) => b[1] - a[1])
            .slice(0, 10)
            .map(([label, count]) => `- ${label}: ${count}`),
          "",
          "### By Assignee",
          ...Object.entries(summary.byAssignee)
            .sort((a, b) => b[1] - a[1])
            .slice(0, 10)
            .map(([assignee, count]) => `- @${assignee}: ${count}`),
        ];

        return { content: [{ type: "text", text: lines.join("\n") }] };
      },
    },
    { optional: true }
  );

  // Tool: Get MRs Summary
  api.registerTool(
    {
      name: "kiconnect-mrs",
      description:
        "Get a summary of GitLab Merge Requests for the KiConnect project. " +
        "Returns open, merged, stale MRs and those needing attention.",
      parameters: Type.Object({
        readyToMerge: Type.Optional(
          Type.Boolean({
            description: "Only show MRs that are ready to merge",
          })
        ),
        needsAttention: Type.Optional(
          Type.Boolean({
            description: "Only show MRs that need attention (conflicts, failing pipelines)",
          })
        ),
        stale: Type.Optional(
          Type.Boolean({
            description: "Only show stale MRs (>14 days inactive)",
          })
        ),
      }),

      async execute(_id: string, params: Record<string, unknown>) {
        const clients = createClients(pluginConfig);

        if (params.readyToMerge) {
          const ready = await clients.mrTracker.getReadyToMerge();
          const lines = [
            `Found ${ready.length} MRs ready to merge:`,
            "",
            ...ready.slice(0, 20).map(
              (m) => `- !${m.iid}: ${m.title} by @${m.author.username} - ${m.web_url}`
            ),
          ];
          return { content: [{ type: "text", text: lines.join("\n") }] };
        }

        if (params.needsAttention) {
          const summary = await clients.mrTracker.getSummary();
          const lines = [
            `Found ${summary.needsAttention.length} MRs needing attention:`,
            "",
            ...summary.needsAttention.slice(0, 20).map((m) => {
              const issues = [];
              if (m.hasConflicts) issues.push("conflicts");
              if (m.isPipelineFailing) issues.push("failing pipeline");
              if (m.isStale) issues.push(`stale (${m.daysSinceUpdate}d)`);
              return `- !${m.iid}: ${m.title} - ${issues.join(", ")} - ${m.web_url}`;
            }),
          ];
          return { content: [{ type: "text", text: lines.join("\n") }] };
        }

        if (params.stale) {
          const stale = await clients.mrTracker.getStaleMRs();
          const lines = [
            `Found ${stale.length} stale MRs (>14 days inactive):`,
            "",
            ...stale.slice(0, 20).map(
              (m) => `- !${m.iid}: ${m.title} (${m.daysSinceUpdate} days) - ${m.web_url}`
            ),
          ];
          return { content: [{ type: "text", text: lines.join("\n") }] };
        }

        const summary = await clients.mrTracker.getSummary();
        const lines = [
          "## MRs Summary",
          "",
          `- Total: ${summary.total}`,
          `- Open: ${summary.open}`,
          `- Merged: ${summary.merged}`,
          `- Closed: ${summary.closed}`,
          `- Stale (>14d): ${summary.stale}`,
          `- Needing Review: ${summary.needingReview}`,
          `- With Conflicts: ${summary.withConflicts}`,
          `- Failing Pipelines: ${summary.failingPipelines}`,
          `- Ready to Merge: ${summary.readyToMerge.length}`,
          "",
          "### By Author",
          ...Object.entries(summary.byAuthor)
            .sort((a, b) => b[1] - a[1])
            .slice(0, 10)
            .map(([author, count]) => `- @${author}: ${count}`),
        ];

        return { content: [{ type: "text", text: lines.join("\n") }] };
      },
    },
    { optional: true }
  );

  // Tool: Get Pipeline Status
  api.registerTool(
    {
      name: "kiconnect-pipelines",
      description:
        "Get CI/CD pipeline status for the KiConnect project. " +
        "Returns success rate, recent failures, and health assessment.",
      parameters: Type.Object({
        branch: Type.Optional(
          Type.String({
            description: "Filter pipelines by branch name",
          })
        ),
        failedOnly: Type.Optional(
          Type.Boolean({
            description: "Only show failed pipelines",
          })
        ),
      }),

      async execute(_id: string, params: Record<string, unknown>) {
        const clients = createClients(pluginConfig);

        if (params.branch) {
          const pipelines = await clients.pipelineMonitor.getPipelinesForBranch(params.branch as string);
          const lines = [
            `Pipelines for branch '${params.branch}' (${pipelines.length} total):`,
            "",
            ...pipelines.slice(0, 10).map(
              (p) => `- #${p.id}: ${p.status} - ${p.web_url}`
            ),
          ];
          return { content: [{ type: "text", text: lines.join("\n") }] };
        }

        if (params.failedOnly) {
          const failed = await clients.pipelineMonitor.getFailedPipelines();
          const lines = [
            `Found ${failed.length} failed pipelines:`,
            "",
            ...failed.slice(0, 10).map(
              (p) => `- #${p.id} on '${p.ref}' (${p.daysSinceRun}d ago) - ${p.web_url}`
            ),
          ];
          return { content: [{ type: "text", text: lines.join("\n") }] };
        }

        const [summary, health] = await Promise.all([
          clients.pipelineMonitor.getSummary(),
          clients.pipelineMonitor.getHealth(),
        ]);

        const healthEmoji =
          health.status === "healthy" ? "🟢" : health.status === "degraded" ? "🟡" : "🔴";

        const lines = [
          "## Pipeline Status",
          "",
          `${healthEmoji} **Health:** ${health.status.toUpperCase()}`,
          "",
          `- Success Rate: ${summary.successRate}%`,
          `- Total: ${summary.total}`,
          `- Successful: ${summary.successful}`,
          `- Failed: ${summary.failed}`,
          `- Running: ${summary.running}`,
          `- Average Duration: ${summary.avgDurationMinutes} min`,
          "",
          "### Trends",
          `- Last 24h: ${summary.trends.lastDay.successful}/${summary.trends.lastDay.total} success`,
          `- Last 7d: ${summary.trends.lastWeek.successful}/${summary.trends.lastWeek.total} success`,
          "",
          "### Recommendations",
          ...health.recommendations.map((r) => `- ${r}`),
        ];

        return { content: [{ type: "text", text: lines.join("\n") }] };
      },
    },
    { optional: true }
  );

  // Tool: Check Schedule Status
  api.registerTool(
    {
      name: "kiconnect-schedule",
      description:
        "Check the current schedule status for KiConnect tracker. " +
        "Shows if it's work hours, off-hours, and recommended analysis intensity.",
      parameters: Type.Object({}),

      async execute() {
        const clients = createClients(pluginConfig);
        const status = clients.scheduler.getStatus();
        const crons = clients.scheduler.getCronExpressions();

        const lines = [
          "## Schedule Status",
          "",
          status,
          "",
          "## Cron Expressions",
          `- Daily Report: \`${crons.dailyReport}\``,
          `- Off-hours Analysis: \`${crons.offHoursAnalysis}\``,
          `- Weekend Deep Analysis: \`${crons.weekendDeepAnalysis}\``,
          "",
          "Note: All times are in Europe/Berlin timezone",
        ];

        return { content: [{ type: "text", text: lines.join("\n") }] };
      },
    },
    { optional: true }
  );

  // Tool: Analyze Single Issue
  api.registerTool(
    {
      name: "kiconnect-analyze-issue",
      description:
        "Use AI to analyze a specific GitLab issue and get recommendations. " +
        "Requires KiConnect API to be configured.",
      parameters: Type.Object({
        issueIid: Type.Number({
          description: "The issue IID (internal ID) to analyze",
        }),
        model: Type.Optional(
          Type.String({
            description: "Override KiConnect model id for this analysis (example: gpt-5.1)",
          })
        ),
      }),

      async execute(_id: string, params: Record<string, unknown>) {
        const clients = createClients(pluginConfig);

        if (!clients.analyzer) {
          return {
            content: [
              {
                type: "text",
                text: "AI analysis requires KICONNECT_API_URL and KICONNECT_API_KEY to be configured.",
              },
            ],
          };
        }

        const issueIid = params.issueIid as number;
        const issue = await clients.gitlab.getIssue(issueIid);
        const notes = await clients.gitlab.getIssueNotes(issueIid);

        const requestedModel = typeof params.model === "string" ? params.model.trim() : "";
        const analyzer = requestedModel ? clients.analyzer.withModel(requestedModel) : clients.analyzer;
        const analysis = await analyzer.analyzeIssue(issue, notes);

        const priorityLabel: Record<string, string> = {
          critical: "致命",
          high: "高",
          medium: "中",
          low: "低",
        };
        const complexityLabel: Record<string, string> = {
          simple: "简单",
          moderate: "中等",
          complex: "复杂",
        };
        const statusLabel: Record<string, string> = {
          active: "活跃",
          stale: "搁置",
          forgotten: "遗忘",
          "needs-attention": "需关注",
        };

        const lines = [
          `## 分析：#${issue.iid} - ${issue.title}`,
          "",
          `**优先级：** ${priorityLabel[analysis.priority] ?? analysis.priority} (${analysis.priority})`,
          `**复杂度：** ${complexityLabel[analysis.complexity] ?? analysis.complexity} (${analysis.complexity})`,
          `**状态：** ${statusLabel[analysis.status] ?? analysis.status} (${analysis.status})`,
          `**工作量：** ${analysis.estimatedEffort}`,
          "",
          "### 中文理解 / 摘要",
          analysis.summary,
          "",
          "### 建议 / 下一步",
          ...analysis.suggestions.map((s) => `- ${s}`),
          "",
          `[打开 Issue](${issue.web_url})`,
        ];

        return { content: [{ type: "text", text: lines.join("\n") }] };
      },
    },
    { optional: true }
  );

  // Tool: Test Connection
  api.registerTool(
    {
      name: "kiconnect-test",
      description: "Test connection to GitLab and KiConnect API.",
      parameters: Type.Object({}),

      async execute() {
        const clients = createClients(pluginConfig);

        const gitlabOk = await clients.gitlab.testConnection();
        const aiOk = clients.analyzer ? await clients.analyzer.testConnection() : null;

        const lines = [
          "## Connection Test",
          "",
          `GitLab API: ${gitlabOk ? "✅ Connected" : "❌ Failed"}`,
          `KiConnect API: ${aiOk === null ? "⚪ Not configured" : aiOk ? "✅ Connected" : "❌ Failed"}`,
        ];

        if (gitlabOk) {
          const project = await clients.gitlab.getProject();
          lines.push("", `Project: ${project.name}`, `URL: ${project.web_url}`);
        }

        return { content: [{ type: "text", text: lines.join("\n") }] };
      },
    },
    { optional: true }
  );
}
