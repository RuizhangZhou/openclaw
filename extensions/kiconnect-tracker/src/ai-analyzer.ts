/**
 * AI Analyzer using KiConnect API (OpenAI-compatible)
 * Uses KiConnect's hosted API for intelligent analysis
 */

import type { GitLabIssue, GitLabMergeRequest, GitLabPipeline } from "./gitlab-client.js";

type ChatOptions = {
  temperature?: number;
  maxTokens?: number;
  model?: string;
  timeoutMs?: number;
};

const DEFAULT_MAX_CONCURRENT_REQUESTS = 3;
const DEFAULT_TIMEOUT_MS = 120_000;
const DEFAULT_MODEL_FALLBACKS = ["gpt-4.1", "gpt-4o", "gpt-4o-mini", "gpt-oss-120b"];

class ConcurrencyLimiter {
  private active = 0;
  private queue: Array<() => void> = [];

  constructor(private readonly maxConcurrent: number) {}

  async run<T>(fn: () => Promise<T>): Promise<T> {
    if (this.active >= this.maxConcurrent) {
      await new Promise<void>((resolve) => this.queue.push(resolve));
    }

    this.active += 1;
    try {
      return await fn();
    } finally {
      this.active -= 1;
      const next = this.queue.shift();
      if (next) {
        next();
      }
    }
  }
}

function resolveMaxConcurrentRequests(): number {
  const raw = process.env.KICONNECT_MAX_CONCURRENT?.trim();
  if (!raw) {
    return DEFAULT_MAX_CONCURRENT_REQUESTS;
  }
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed)) {
    return DEFAULT_MAX_CONCURRENT_REQUESTS;
  }
  return Math.max(1, Math.floor(parsed));
}

const GLOBAL_LIMITER = new ConcurrencyLimiter(resolveMaxConcurrentRequests());

function resolveModelFallbacks(): string[] {
  const raw = process.env.KICONNECT_MODEL_FALLBACKS?.trim();
  const candidates = raw ? raw.split(",") : [];
  const merged = [...candidates, ...DEFAULT_MODEL_FALLBACKS]
    .map((m) => m.trim())
    .filter((m) => m.length > 0);

  const unique: string[] = [];
  for (const model of merged) {
    if (!unique.includes(model)) {
      unique.push(model);
    }
  }
  return unique;
}

function resolveModelCandidates(primary: string, fallbackFirst: string): string[] {
  const models = [primary, fallbackFirst, ...resolveModelFallbacks()]
    .map((m) => m.trim())
    .filter((m) => m.length > 0);

  const unique: string[] = [];
  for (const model of models) {
    if (!unique.includes(model)) {
      unique.push(model);
    }
  }
  return unique;
}

function shouldRetryWithFallback(status: number): boolean {
  // auth/config errors should fail fast
  if (status === 401 || status === 403) {
    return false;
  }

  // treat model mismatch / overload / transient as retryable
  return status === 400 || status === 404 || status === 408 || status === 409 || status === 429 ||
    (status >= 500 && status <= 599);
}

function truncateForError(text: string, maxChars = 1200): string {
  const trimmed = text.trim();
  if (trimmed.length <= maxChars) {
    return trimmed;
  }
  return `${trimmed.slice(0, maxChars)}…`;
}

export interface KiConnectConfig {
  apiUrl: string;
  apiKey: string;
  model: string;
}

export interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export interface ChatCompletionResponse {
  id: string;
  object: string;
  created: number;
  model: string;
  choices: Array<{
    index: number;
    message: {
      role: string;
      content: string;
    };
    finish_reason: string;
  }>;
  usage: {
    prompt_tokens: number;
    completion_tokens: number;
    total_tokens: number;
  };
}

export interface IssueAnalysis {
  issueIid: number;
  title: string;
  priority: "critical" | "high" | "medium" | "low";
  complexity: "simple" | "moderate" | "complex";
  status: "active" | "stale" | "forgotten" | "needs-attention";
  estimatedEffort: string;
  summary: string;
  suggestions: string[];
  relatedTo: number[];
}

export interface ProjectHealthReport {
  overallHealth: "healthy" | "needs-attention" | "critical";
  summary: string;
  issueStats: {
    total: number;
    open: number;
    closed: number;
    forgotten: number;
    avgDaysOpen: number;
  };
  mrStats: {
    total: number;
    open: number;
    merged: number;
    avgDaysOpen: number;
  };
  pipelineStats: {
    successRate: number;
    recentFailures: number;
  };
  recommendations: string[];
  prioritizedIssues: Array<{
    iid: number;
    title: string;
    reason: string;
  }>;
}

export class AIAnalyzer {
  private config: KiConnectConfig;
  private baseUrl: string;

  constructor(config: KiConnectConfig) {
    this.config = config;
    this.baseUrl = config.apiUrl.replace(/\/$/, "");
  }

  withModel(model: string): AIAnalyzer {
    const trimmed = model.trim();
    if (!trimmed || trimmed === this.config.model) {
      return this;
    }
    return new AIAnalyzer({ ...this.config, model: trimmed });
  }

  private async chat(messages: ChatMessage[], options: ChatOptions = {}): Promise<string> {
    const baseModel = options.model ?? this.config.model;
    const candidates = resolveModelCandidates(baseModel, this.config.model);

    return GLOBAL_LIMITER.run(async () => {
      let lastError: string | null = null;
      for (const model of candidates) {
        const response = await fetch(`${this.baseUrl}/chat/completions`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Authorization": `Bearer ${this.config.apiKey}`,
          },
          body: JSON.stringify({
            model,
            messages,
            temperature: options.temperature ?? 0.3,
            max_tokens: options.maxTokens ?? 2000,
          }),
          signal: AbortSignal.timeout(options.timeoutMs ?? DEFAULT_TIMEOUT_MS),
        });

        if (response.ok) {
          const data = (await response.json()) as ChatCompletionResponse;
          return data.choices[0]?.message?.content ?? "";
        }

        const text = await response.text();
        const errorText = `KiConnect API error ${response.status} (model=${model}): ${truncateForError(text)}`;
        lastError = errorText;
        if (!shouldRetryWithFallback(response.status)) {
          throw new Error(errorText);
        }
      }

      throw new Error(lastError ?? "KiConnect API error: unknown");
    });
  }

  /**
   * Analyze a single issue
   */
  async analyzeIssue(issue: GitLabIssue, notes?: Array<{ body: string; author: { username: string }; created_at: string }>): Promise<IssueAnalysis> {
    const now = new Date();
    const lastUpdate = new Date(issue.updated_at);
    const daysSinceUpdate = Math.floor((now.getTime() - lastUpdate.getTime()) / (1000 * 60 * 60 * 24));

    const systemPrompt = `你是技术项目分析师，擅长阅读 GitLab issue 并给出可执行的工程建议。
请严格输出 **合法 JSON**（不要带 markdown 代码块），结构必须是：
{
  "priority": "critical" | "high" | "medium" | "low",
  "complexity": "simple" | "moderate" | "complex",
  "status": "active" | "stale" | "forgotten" | "needs-attention",
  "estimatedEffort": "用中文描述工作量（例如：0.5 天 / 1-2 天 / 1 周）",
  "summary": "用中文简要说明：这个 issue 想解决什么、目前卡点是什么",
  "suggestions": ["用中文给出下一步建议 1", "建议 2"],
  "relatedTo": [123, 456]
}
要求：
- summary/suggestions 必须是中文（简体）。
- priority/complexity/status 只能从枚举里选。
- 如果信息不足，请在 summary 里写出假设与需要补充的信息。`;

    const userPrompt = `Analyze this GitLab issue:

Title: ${issue.title}
State: ${issue.state}
Labels: ${issue.labels.join(", ") || "none"}
Assignees: ${issue.assignees.map(a => a.username).join(", ") || "none"}
Created: ${issue.created_at}
Last Updated: ${issue.updated_at} (${daysSinceUpdate} days ago)
Due Date: ${issue.due_date || "none"}
Weight: ${issue.weight ?? "not set"}

Description:
${issue.description || "No description provided"}

${notes && notes.length > 0 ? `Recent Comments (${notes.length} total):
${notes.slice(-3).map(n => `- ${n.author.username} (${n.created_at}): ${n.body.slice(0, 200)}...`).join("\n")}` : "No comments"}

Consider:
1. Priority based on impact, labels, and urgency
2. Complexity based on description and scope
3. Status based on activity and age
4. Suggestions for moving forward`;

    try {
      const response = await this.chat([
        { role: "system", content: systemPrompt },
        { role: "user", content: userPrompt },
      ]);

      // Parse JSON response, handling potential markdown code blocks
      let jsonStr = response.trim();
      if (jsonStr.startsWith("```json")) {
        jsonStr = jsonStr.replace(/^```json\s*/, "").replace(/\s*```$/, "");
      } else if (jsonStr.startsWith("```")) {
        jsonStr = jsonStr.replace(/^```\s*/, "").replace(/\s*```$/, "");
      }

      const analysis = JSON.parse(jsonStr) as Omit<IssueAnalysis, "issueIid" | "title">;

      return {
        issueIid: issue.iid,
        title: issue.title,
        ...analysis,
      };
    } catch (error) {
      // Fallback analysis if AI fails
      const status = daysSinceUpdate > 30 ? "forgotten" : daysSinceUpdate > 14 ? "stale" : "active";
      return {
        issueIid: issue.iid,
        title: issue.title,
        priority: "medium",
        complexity: "moderate",
        status,
        estimatedEffort: "Unknown",
        summary: issue.description?.slice(0, 200) || "No description",
        suggestions: ["Review and update issue status"],
        relatedTo: [],
      };
    }
  }

  /**
   * Generate a full project health report
   */
  async generateHealthReport(
    issues: GitLabIssue[],
    mrs: GitLabMergeRequest[],
    pipelines: GitLabPipeline[]
  ): Promise<ProjectHealthReport> {
    const now = new Date();

    // Calculate stats
    const openIssues = issues.filter(i => i.state === "opened");
    const closedIssues = issues.filter(i => i.state === "closed");
    const forgottenIssues = openIssues.filter(i => {
      const daysSince = Math.floor((now.getTime() - new Date(i.updated_at).getTime()) / (1000 * 60 * 60 * 24));
      return daysSince > 30;
    });

    const openMRs = mrs.filter(m => m.state === "opened");
    const mergedMRs = mrs.filter(m => m.state === "merged");

    const recentPipelines = pipelines.slice(0, 20);
    const successfulPipelines = recentPipelines.filter(p => p.status === "success");
    const failedPipelines = recentPipelines.filter(p => p.status === "failed");

    const avgDaysOpenIssues = openIssues.length > 0
      ? openIssues.reduce((sum, i) => sum + Math.floor((now.getTime() - new Date(i.created_at).getTime()) / (1000 * 60 * 60 * 24)), 0) / openIssues.length
      : 0;

    const avgDaysOpenMRs = openMRs.length > 0
      ? openMRs.reduce((sum, m) => sum + Math.floor((now.getTime() - new Date(m.created_at).getTime()) / (1000 * 60 * 60 * 24)), 0) / openMRs.length
      : 0;

    const issueStats = {
      total: issues.length,
      open: openIssues.length,
      closed: closedIssues.length,
      forgotten: forgottenIssues.length,
      avgDaysOpen: Math.round(avgDaysOpenIssues),
    };

    const mrStats = {
      total: mrs.length,
      open: openMRs.length,
      merged: mergedMRs.length,
      avgDaysOpen: Math.round(avgDaysOpenMRs),
    };

    const pipelineStats = {
      successRate: recentPipelines.length > 0 ? Math.round((successfulPipelines.length / recentPipelines.length) * 100) : 100,
      recentFailures: failedPipelines.length,
    };

    // Use AI to generate recommendations
    const systemPrompt = `你是技术项目分析师。基于项目统计数据，输出可执行建议。
请严格输出 **合法 JSON**（不要带 markdown 代码块），结构必须是：
{
  "overallHealth": "healthy" | "needs-attention" | "critical",
  "summary": "用中文给出整体判断（1-3 句）",
  "recommendations": ["用中文建议 1", "建议 2", "建议 3"],
  "prioritizedIssues": [{"iid": 1, "title": "issue title", "reason": "用中文解释为什么优先"}]
}`;

    const issueList = openIssues.slice(0, 10).map(i => ({
      iid: i.iid,
      title: i.title,
      labels: i.labels,
      daysSinceUpdate: Math.floor((now.getTime() - new Date(i.updated_at).getTime()) / (1000 * 60 * 60 * 24)),
    }));

    const userPrompt = `Analyze this project's health:

Issue Statistics:
- Total: ${issueStats.total}
- Open: ${issueStats.open}
- Closed: ${issueStats.closed}
- Forgotten (>30 days): ${issueStats.forgotten}
- Average days open: ${issueStats.avgDaysOpen}

MR Statistics:
- Total: ${mrStats.total}
- Open: ${mrStats.open}
- Merged: ${mrStats.merged}
- Average days open: ${mrStats.avgDaysOpen}

Pipeline Statistics:
- Success rate: ${pipelineStats.successRate}%
- Recent failures: ${pipelineStats.recentFailures}

Open Issues (top 10):
${JSON.stringify(issueList, null, 2)}

Provide:
1. Overall health assessment
2. 3-5 actionable recommendations
3. Top 3-5 issues to prioritize and why`;

    try {
      const response = await this.chat([
        { role: "system", content: systemPrompt },
        { role: "user", content: userPrompt },
      ], { maxTokens: 2500 });

      // Parse JSON response
      let jsonStr = response.trim();
      if (jsonStr.startsWith("```json")) {
        jsonStr = jsonStr.replace(/^```json\s*/, "").replace(/\s*```$/, "");
      } else if (jsonStr.startsWith("```")) {
        jsonStr = jsonStr.replace(/^```\s*/, "").replace(/\s*```$/, "");
      }

      const aiAnalysis = JSON.parse(jsonStr) as {
        overallHealth: "healthy" | "needs-attention" | "critical";
        summary: string;
        recommendations: string[];
        prioritizedIssues: Array<{ iid: number; title: string; reason: string }>;
      };

      return {
        ...aiAnalysis,
        issueStats,
        mrStats,
        pipelineStats,
      };
    } catch (error) {
      // Fallback report
      const overallHealth = forgottenIssues.length > 5 || pipelineStats.successRate < 70 ? "critical"
        : forgottenIssues.length > 2 || pipelineStats.successRate < 85 ? "needs-attention"
        : "healthy";

      return {
        overallHealth,
        summary: `Project has ${openIssues.length} open issues and ${openMRs.length} open MRs.`,
        issueStats,
        mrStats,
        pipelineStats,
        recommendations: [
          forgottenIssues.length > 0 ? `Review ${forgottenIssues.length} forgotten issues` : "Issue tracking looks healthy",
          pipelineStats.successRate < 100 ? "Investigate recent pipeline failures" : "Pipeline health is good",
          openMRs.length > 5 ? "Consider reviewing and merging open MRs" : "MR backlog is manageable",
        ],
        prioritizedIssues: forgottenIssues.slice(0, 5).map(i => ({
          iid: i.iid,
          title: i.title,
          reason: "Forgotten issue - no activity for over 30 days",
        })),
      };
    }
  }

  /**
   * Analyze code quality issues
   */
  async analyzeCodeQuality(fileContent: string, filePath: string): Promise<{
    issues: Array<{ line?: number; severity: "info" | "warning" | "error"; message: string }>;
    suggestions: string[];
  }> {
    const systemPrompt = `你是代码审查专家。分析代码中的潜在 bug / 安全 / 性能 / 可维护性问题。
请严格输出 **合法 JSON**（不要带 markdown 代码块），结构必须是：
{
  "issues": [{"line": 10, "severity": "warning", "message": "用中文描述"}],
  "suggestions": ["用中文建议 1", "建议 2"]
}
要求：只报告重要问题，保持简洁。`;

    const userPrompt = `Review this code from ${filePath}:

\`\`\`
${fileContent.slice(0, 5000)}
\`\`\`

Focus on:
1. Potential bugs or errors
2. Security concerns
3. Performance issues
4. Code clarity improvements`;

    try {
      const response = await this.chat([
        { role: "system", content: systemPrompt },
        { role: "user", content: userPrompt },
      ]);

      let jsonStr = response.trim();
      if (jsonStr.startsWith("```json")) {
        jsonStr = jsonStr.replace(/^```json\s*/, "").replace(/\s*```$/, "");
      } else if (jsonStr.startsWith("```")) {
        jsonStr = jsonStr.replace(/^```\s*/, "").replace(/\s*```$/, "");
      }

      return JSON.parse(jsonStr);
    } catch {
      return { issues: [], suggestions: [] };
    }
  }

  /**
   * Test API connection
   */
  async testConnection(): Promise<boolean> {
    try {
      await this.chat([{ role: "user", content: "Say 'OK' if you can read this." }], { maxTokens: 10 });
      return true;
    } catch {
      return false;
    }
  }
}

/**
 * Create an AI analyzer from environment variables
 */
export function createAIAnalyzerFromEnv(): AIAnalyzer {
  const apiUrl = process.env.KICONNECT_API_URL;
  const apiKey = process.env.KICONNECT_API_KEY;
  const model = process.env.KICONNECT_MODEL || "gpt-4.1";

  if (!apiUrl) {
    throw new Error("KICONNECT_API_URL environment variable is required");
  }
  if (!apiKey) {
    throw new Error("KICONNECT_API_KEY environment variable is required");
  }

  return new AIAnalyzer({ apiUrl, apiKey, model });
}
