import { describe, expect, it } from "vitest";
import { buildPluginMeta, buildPublisherMeta, buildSkillMeta } from "./og";

describe("og helpers", () => {
  it("builds metadata with owner and summary", () => {
    const meta = buildSkillMeta({
      slug: "weather",
      owner: "steipete",
      displayName: "Weather",
      summary: "Forecasts for your area.",
      version: "1.2.3",
    });
    expect(meta.title).toBe("Weather — ClawHub");
    expect(meta.description).toBe("Forecasts for your area.");
    expect(meta.url).toContain("/steipete/skills/weather");
    expect(meta.owner).toBe("steipete");
    expect(meta.image).toContain("/og/skill?");
    expect(meta.image).toContain("v=10");
    expect(meta.image).toContain("slug=weather");
    expect(meta.image).toContain("owner=steipete");
    expect(meta.image).toContain("version=1.2.3");
    expect(meta.image).not.toContain("title=");
    expect(meta.image).not.toContain("description=");
  });

  it("builds plugin metadata", () => {
    const meta = buildPluginMeta({
      name: "@openclaw/codex",
      owner: "openclaw",
      displayName: "Codex",
      summary: "OpenClaw Codex harness.",
      latestVersion: "1.0.0",
    });
    expect(meta.title).toBe("Codex — ClawHub Plugins");
    expect(meta.description).toBe("OpenClaw Codex harness.");
    expect(meta.url).toBe("https://clawhub.ai/openclaw/plugins/codex");
    expect(meta.image).toContain("/og/plugin?");
    expect(meta.image).toContain("v=7");
    expect(meta.image).toContain("name=%40openclaw%2Fcodex");
    expect(meta.image).toContain("version=1.0.0");
  });

  it("builds publisher metadata", () => {
    const meta = buildPublisherMeta({
      handle: "@byungkyu",
      displayName: "byungkyu",
      bio: "maton.ai",
      image: "https://example.com/logo.png",
      kind: "org",
      official: true,
      affiliations: [
        { publisher: { displayName: "OpenClaw", image: "https://example.com/openclaw.png" } },
      ],
      downloads: 1200,
    });
    expect(meta.title).toBe("byungkyu — ClawHub");
    expect(meta.description).toBe("maton.ai");
    expect(meta.url).toBe("https://clawhub.ai/byungkyu");
    expect(meta.image).toContain("/og/profile?");
    expect(meta.image).toContain("v=8");
    expect(meta.image).toContain("handle=byungkyu");
    expect(meta.image).toContain("title=byungkyu");
    expect(meta.image).not.toContain("description=");
    expect(meta.image).toContain("kind=org");
    expect(meta.image).toContain("official=1");
    expect(meta.image).toContain("orgState=1");
    expect(meta.image).not.toContain("OpenClaw");
    expect(meta.image).toContain("orgImages=https%3A%2F%2Fexample.com%2Fopenclaw.png");
    expect(meta.image).toContain("avatar=https%3A%2F%2Fexample.com%2Flogo.png");
    expect(meta.image).toContain("downloads=1200");
  });

  it("builds no-badge no-organization publisher metadata explicitly", () => {
    const meta = buildPublisherMeta({
      handle: "mvanhorn",
      displayName: "Matt Van Horn",
      bio: "Publisher @mvanhorn on ClawHub.",
      kind: "user",
      official: false,
      affiliations: [],
    });
    expect(meta.image).toContain("official=0");
    expect(meta.image).toContain("orgState=0");
    expect(meta.image).not.toContain("kind=org");
  });

  it("uses defaults when owner and summary are missing", () => {
    const meta = buildSkillMeta({ slug: "parser" });
    expect(meta.title).toBe("parser — ClawHub");
    expect(meta.description).toBe("Discover skills and plugins from top creators");
    expect(meta.url).toContain("/unknown/skills/parser");
    expect(meta.owner).toBeNull();
    expect(meta.image).toContain("slug=parser");
  });

  it("truncates long descriptions", () => {
    const longSummary = "a".repeat(240);
    const meta = buildSkillMeta({ slug: "long", summary: longSummary });
    expect(meta.description.length).toBe(200);
    expect(meta.description.endsWith("…")).toBe(true);
  });
});
