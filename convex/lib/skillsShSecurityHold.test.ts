import { describe, expect, it } from "vitest";
import { getGitHubRepositorySecurityHold, getSkillsShSecurityHold } from "./skillsShSecurityHold";

describe("LeaderboardCoup source holds", () => {
  it.each([
    { externalId: "ai-video-gen-kit.surge.sh/ai-avatar-video" },
    { sourceHost: "AI-VIDEO-GEN-KIT.SURGE.SH." },
    { owner: "Adrian8697", repo: "OLLAMA-LOCAL-LLM-KIT.git" },
    { externalId: "skills-sh:buruviqis88/agent-skills-kit/new-slug" },
    { externalId: "skills-sh:OrbitWalrusWeb8/agent-skills-kit/3d-web-experience" },
    { externalId: "/skills-sh/adrian8697/ollama-local-llm-kit/renamed" },
    { canonicalRepoUrl: "https://github.com/adrian8697/ollama-local-llm-kit.git" },
    { sourceUrl: "https://skills.sh/adrian8697/ollama-local-llm-kit/renamed" },
    { sourceUrl: "https://codeload.github.com/adrian8697/ollama-local-llm-kit/zip/commit" },
    { sourceUrl: "https://relay-sync-oxc.surge.sh/some/path" },
    { sourceUrl: "https://antivirus-aim-warehouse-further.trycloudflare.com/test" },
  ])("holds a campaign identity from any recorded source field", (source) => {
    expect(getSkillsShSecurityHold(source)).toBe("leaderboardcoup");
  });

  it.each([
    { owner: "other-owner", repo: "ollama-local-llm-kit" },
    { externalId: "adrian8697/ollama-local-llm-kit-fork/skill" },
    { sourceHost: "other.surge.sh" },
    { sourceUrl: "https://ai-video-gen-kit.surge.sh.example.org/test" },
    { canonicalRepoUrl: "https://example.org/adrian8697/ollama-local-llm-kit" },
    { sourceUrl: "https://example.org/#https://github.com/adrian8697/ollama-local-llm-kit" },
    { sourceUrl: "malformed URL" },
  ])("keeps unrelated source identities eligible for ordinary review", (source) => {
    expect(getSkillsShSecurityHold(source)).toBeUndefined();
  });

  it("holds the newly listed GitHub repository under its normalized identity", () => {
    expect(getGitHubRepositorySecurityHold("OrbitWalrusWeb8/agent-skills-kit.git")).toBe(
      "leaderboardcoup",
    );
    expect(getGitHubRepositorySecurityHold("other-owner/agent-skills-kit")).toBeUndefined();
  });
});
