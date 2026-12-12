import { describe, expect, it } from "vitest";
import { toolBrand, toolBrandLabel } from "./toolBrand.js";

describe("toolBrand", () => {
  it("maps first-party integration tools", () => {
    expect(toolBrand("jira_search")).toBe("jira");
    expect(toolBrand("confluence_get")).toBe("confluence");
    expect(toolBrand("slack_post")).toBe("slack");
    expect(toolBrand("k8s_logs")).toBe("kubernetes");
    expect(toolBrand("drive_list")).toBe("gdrive");
  });

  it("leaves local tools unbranded", () => {
    expect(toolBrand("exec")).toBeUndefined();
    expect(toolBrand("file_read")).toBeUndefined();
    expect(toolBrand("git_status")).toBeUndefined();
    expect(toolBrand("git_commit")).toBeUndefined();
  });

  it("reads the forge from git tool urls", () => {
    expect(
      toolBrand("git_pr_comments", { pull_url: "https://bitbucket.org/acme/app/pull-requests/4" }),
    ).toBe("bitbucket");
    expect(toolBrand("git_pr", {}, "Opened https://github.com/acme/app/pull/9")).toBe("github");
    expect(toolBrand("git_ci_logs", {}, "https://gitlab.com/acme/app/-/jobs/1")).toBe("gitlab");
    expect(toolBrand("git_push", {}, "pushed")).toBeUndefined();
  });

  it("names MCP services, preferring the product over its vendor", () => {
    expect(toolBrand("mcp_github_list_issues")).toBe("github");
    expect(toolBrand("mcp__atlassian__getJiraIssue")).toBe("jira");
    expect(toolBrand("mcp__atlassian__searchConfluence")).toBe("confluence");
    expect(toolBrand("mcp__atlassian__discover")).toBe("atlassian");
    expect(toolBrand("mcp_call", { server: "bitbucket", tool: "list_prs" })).toBe("bitbucket");
    expect(toolBrand("mcp_aws_describe")).toBe("aws");
    expect(toolBrand("mcp_code")).toBeUndefined();
  });

  it("labels brands", () => {
    expect(toolBrandLabel("incidentio")).toBe("incident.io");
  });
});
