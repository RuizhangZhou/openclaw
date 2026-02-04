/**
 * GitLab API Client for KiConnect Tracker
 * Read-only operations only - requires read_api scope token
 */

export interface GitLabConfig {
  apiUrl: string;
  accessToken: string;
  projectId: string;
}

export interface GitLabIssue {
  id: number;
  iid: number;
  title: string;
  description: string | null;
  state: "opened" | "closed";
  created_at: string;
  updated_at: string;
  closed_at: string | null;
  labels: string[];
  assignees: Array<{ id: number; username: string; name: string }>;
  author: { id: number; username: string; name: string };
  milestone: { id: number; title: string } | null;
  web_url: string;
  due_date: string | null;
  confidential: boolean;
  weight: number | null;
  time_stats: {
    time_estimate: number;
    total_time_spent: number;
  };
}

export interface GitLabMergeRequest {
  id: number;
  iid: number;
  title: string;
  description: string | null;
  state: "opened" | "closed" | "merged";
  created_at: string;
  updated_at: string;
  merged_at: string | null;
  source_branch: string;
  target_branch: string;
  author: { id: number; username: string; name: string };
  assignees: Array<{ id: number; username: string; name: string }>;
  reviewers: Array<{ id: number; username: string; name: string }>;
  labels: string[];
  web_url: string;
  draft: boolean;
  work_in_progress: boolean;
  merge_status: string;
  has_conflicts: boolean;
  pipeline: { id: number; status: string; web_url: string } | null;
}

export interface GitLabPipeline {
  id: number;
  iid: number;
  status: "created" | "waiting_for_resource" | "preparing" | "pending" | "running" | "success" | "failed" | "canceled" | "skipped" | "manual" | "scheduled";
  ref: string;
  sha: string;
  created_at: string;
  updated_at: string;
  started_at: string | null;
  finished_at: string | null;
  web_url: string;
  user: { id: number; username: string; name: string };
  source: string;
}

export interface GitLabCommit {
  id: string;
  short_id: string;
  title: string;
  message: string;
  author_name: string;
  author_email: string;
  authored_date: string;
  committer_name: string;
  committer_email: string;
  committed_date: string;
  web_url: string;
}

export interface GitLabFile {
  file_name: string;
  file_path: string;
  size: number;
  encoding: string;
  content: string;
  content_sha256: string;
  ref: string;
  blob_id: string;
  last_commit_id: string;
}

export class GitLabClient {
  private config: GitLabConfig;
  private baseUrl: string;
  private encodedProjectId: string;

  constructor(config: GitLabConfig) {
    this.config = config;
    this.baseUrl = config.apiUrl.replace(/\/$/, "");
    this.encodedProjectId = encodeURIComponent(config.projectId);
  }

  private async request<T>(endpoint: string, params: Record<string, string | number | boolean> = {}): Promise<T> {
    const url = new URL(`${this.baseUrl}${endpoint}`);
    for (const [key, value] of Object.entries(params)) {
      if (value !== undefined && value !== null) {
        url.searchParams.set(key, String(value));
      }
    }

    const response = await fetch(url.toString(), {
      headers: {
        "PRIVATE-TOKEN": this.config.accessToken,
        "Accept": "application/json",
      },
    });

    if (!response.ok) {
      const text = await response.text();
      throw new Error(`GitLab API error ${response.status}: ${text}`);
    }

    return response.json() as Promise<T>;
  }

  private async requestPaginated<T>(endpoint: string, params: Record<string, string | number | boolean> = {}): Promise<T[]> {
    const allResults: T[] = [];
    let page = 1;
    const perPage = 100;

    while (true) {
      const url = new URL(`${this.baseUrl}${endpoint}`);
      url.searchParams.set("page", String(page));
      url.searchParams.set("per_page", String(perPage));
      for (const [key, value] of Object.entries(params)) {
        if (value !== undefined && value !== null) {
          url.searchParams.set(key, String(value));
        }
      }

      const response = await fetch(url.toString(), {
        headers: {
          "PRIVATE-TOKEN": this.config.accessToken,
          "Accept": "application/json",
        },
      });

      if (!response.ok) {
        const text = await response.text();
        throw new Error(`GitLab API error ${response.status}: ${text}`);
      }

      const data = (await response.json()) as T[];
      allResults.push(...data);

      // Check if there are more pages
      const totalPages = parseInt(response.headers.get("x-total-pages") || "1", 10);
      if (page >= totalPages || data.length < perPage) {
        break;
      }
      page++;
    }

    return allResults;
  }

  /**
   * Get all issues for the project
   */
  async getIssues(state: "opened" | "closed" | "all" = "all"): Promise<GitLabIssue[]> {
    return this.requestPaginated<GitLabIssue>(
      `/projects/${this.encodedProjectId}/issues`,
      { state, order_by: "updated_at", sort: "desc" }
    );
  }

  /**
   * Get a single issue by IID
   */
  async getIssue(iid: number): Promise<GitLabIssue> {
    return this.request<GitLabIssue>(`/projects/${this.encodedProjectId}/issues/${iid}`);
  }

  /**
   * Get all merge requests for the project
   */
  async getMergeRequests(state: "opened" | "closed" | "merged" | "all" = "all"): Promise<GitLabMergeRequest[]> {
    return this.requestPaginated<GitLabMergeRequest>(
      `/projects/${this.encodedProjectId}/merge_requests`,
      { state, order_by: "updated_at", sort: "desc" }
    );
  }

  /**
   * Get a single merge request by IID
   */
  async getMergeRequest(iid: number): Promise<GitLabMergeRequest> {
    return this.request<GitLabMergeRequest>(`/projects/${this.encodedProjectId}/merge_requests/${iid}`);
  }

  /**
   * Get pipelines for the project
   */
  async getPipelines(status?: string, ref?: string): Promise<GitLabPipeline[]> {
    const params: Record<string, string | number | boolean> = {
      order_by: "updated_at",
      sort: "desc",
    };
    if (status) params.status = status;
    if (ref) params.ref = ref;

    return this.requestPaginated<GitLabPipeline>(
      `/projects/${this.encodedProjectId}/pipelines`,
      params
    );
  }

  /**
   * Get a single pipeline by ID
   */
  async getPipeline(id: number): Promise<GitLabPipeline> {
    return this.request<GitLabPipeline>(`/projects/${this.encodedProjectId}/pipelines/${id}`);
  }

  /**
   * Get recent commits
   */
  async getCommits(ref?: string, since?: string, until?: string): Promise<GitLabCommit[]> {
    const params: Record<string, string | number | boolean> = {};
    if (ref) params.ref_name = ref;
    if (since) params.since = since;
    if (until) params.until = until;

    return this.requestPaginated<GitLabCommit>(
      `/projects/${this.encodedProjectId}/repository/commits`,
      params
    );
  }

  /**
   * Get a single commit
   */
  async getCommit(sha: string): Promise<GitLabCommit> {
    return this.request<GitLabCommit>(`/projects/${this.encodedProjectId}/repository/commits/${sha}`);
  }

  /**
   * Get file content from repository (read-only)
   */
  async getFile(filePath: string, ref: string = "main"): Promise<GitLabFile> {
    const encodedPath = encodeURIComponent(filePath);
    return this.request<GitLabFile>(
      `/projects/${this.encodedProjectId}/repository/files/${encodedPath}`,
      { ref }
    );
  }

  /**
   * Get repository tree (directory listing)
   */
  async getRepositoryTree(path: string = "", ref: string = "main", recursive: boolean = false): Promise<Array<{ id: string; name: string; type: "tree" | "blob"; path: string; mode: string }>> {
    return this.requestPaginated(
      `/projects/${this.encodedProjectId}/repository/tree`,
      { path, ref, recursive }
    );
  }

  /**
   * Get issue notes (comments)
   */
  async getIssueNotes(issueIid: number): Promise<Array<{ id: number; body: string; author: { username: string; name: string }; created_at: string; updated_at: string }>> {
    return this.requestPaginated(
      `/projects/${this.encodedProjectId}/issues/${issueIid}/notes`,
      { order_by: "created_at", sort: "asc" }
    );
  }

  /**
   * Get MR notes (comments)
   */
  async getMergeRequestNotes(mrIid: number): Promise<Array<{ id: number; body: string; author: { username: string; name: string }; created_at: string; updated_at: string }>> {
    return this.requestPaginated(
      `/projects/${this.encodedProjectId}/merge_requests/${mrIid}/notes`,
      { order_by: "created_at", sort: "asc" }
    );
  }

  /**
   * Get project info
   */
  async getProject(): Promise<{ id: number; name: string; description: string; web_url: string; default_branch: string }> {
    return this.request(`/projects/${this.encodedProjectId}`);
  }

  /**
   * Check if client can connect to GitLab
   */
  async testConnection(): Promise<boolean> {
    try {
      await this.getProject();
      return true;
    } catch {
      return false;
    }
  }
}

/**
 * Create a GitLab client from environment variables
 */
export function createGitLabClientFromEnv(): GitLabClient {
  const apiUrl = process.env.GITLAB_API_URL;
  const accessToken = process.env.GITLAB_ACCESS_TOKEN;
  const projectId = process.env.GITLAB_PROJECT_ID;

  if (!apiUrl) {
    throw new Error("GITLAB_API_URL environment variable is required");
  }
  if (!accessToken) {
    throw new Error("GITLAB_ACCESS_TOKEN environment variable is required");
  }
  if (!projectId) {
    throw new Error("GITLAB_PROJECT_ID environment variable is required");
  }

  return new GitLabClient({ apiUrl, accessToken, projectId });
}
