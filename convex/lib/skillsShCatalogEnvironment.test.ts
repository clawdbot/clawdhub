/* @vitest-environment node */
import { describe, expect, it } from "vitest";
import {
  canUseSkillsShLocalScanFixture,
  getSkillsShFixtureEnvironmentPolicy,
  getSkillsShMirrorEnvironmentPolicy,
} from "./skillsShCatalogEnvironment";

describe("synthetic skills.sh scan receipts", () => {
  it("accepts local and disposable preview environments and rejects conflicting permanent identities", () => {
    expect(canUseSkillsShLocalScanFixture({ CLAWHUB_ENV: "local" })).toBe(true);
    expect(canUseSkillsShLocalScanFixture({ CLAWHUB_PREVIEW: "1" })).toBe(true);
    for (const permanent of [
      { CLAWHUB_ENV: "production" },
      { CONVEX_DEPLOYMENT: "prod:wry-manatee-359" },
      { CLAWHUB_DEPLOYMENT_NAME: "wry-manatee-359" },
      { CONVEX_CLOUD_URL: "https://wry-manatee-359.convex.cloud" },
      { CONVEX_SITE_URL: "https://academic-chihuahua-392.convex.site" },
      { CONVEX_CLOUD_URL: "https://cheery-civet-733.convex.cloud" },
    ]) {
      expect(canUseSkillsShLocalScanFixture({ CLAWHUB_PREVIEW: "1", ...permanent })).toBe(false);
    }
  });
});

describe("skills.sh mirror environment policy", () => {
  it("allows the exact production deployment for the shared importer", () => {
    expect(
      getSkillsShMirrorEnvironmentPolicy({
        CLAWHUB_DEPLOYMENT_NAME: "wry-manatee-359",
        CLAWHUB_ENV: "production",
        CLAWHUB_SKILLS_SH_ROLLOUT_MODE: "production",
        CONVEX_CLOUD_URL: "https://wry-manatee-359.convex.cloud",
        CONVEX_SITE_URL: "https://wry-manatee-359.convex.site",
      }),
    ).toEqual({ allowed: true, environment: "production" });
  });

  it("rejects production importer work with a mismatched deployment or rollout", () => {
    expect(
      getSkillsShMirrorEnvironmentPolicy({
        CLAWHUB_DEPLOYMENT_NAME: "wry-manatee-359",
        CLAWHUB_ENV: "production",
        CLAWHUB_SKILLS_SH_ROLLOUT_MODE: "off",
        CONVEX_CLOUD_URL: "https://wry-manatee-359.convex.cloud",
      }),
    ).toMatchObject({ allowed: false, environment: "production" });
    expect(
      getSkillsShMirrorEnvironmentPolicy({
        CLAWHUB_DEPLOYMENT_NAME: "another-deployment",
        CLAWHUB_ENV: "production",
        CLAWHUB_SKILLS_SH_ROLLOUT_MODE: "production",
        CONVEX_CLOUD_URL: "https://another-deployment.convex.cloud",
      }),
    ).toMatchObject({ allowed: false, environment: "production" });
  });

  it("does not treat the permanent staging deployment as production importer", () => {
    expect(
      getSkillsShMirrorEnvironmentPolicy({
        CLAWHUB_DEPLOYMENT_NAME: "cheery-civet-733",
        CLAWHUB_ENV: "staging",
        CLAWHUB_SKILLS_SH_ROLLOUT_MODE: "production",
        CONVEX_CLOUD_URL: "https://cheery-civet-733.convex.cloud",
      }),
    ).toMatchObject({ allowed: false, environment: "staging" });
  });
});

describe("skills.sh fixture environment policy", () => {
  it("allows only local development or the exact cron-disabled Test deployment", () => {
    expect(
      getSkillsShFixtureEnvironmentPolicy({
        CLAWHUB_SKILLS_SH_ROLLOUT_MODE: "test",
        CONVEX_CLOUD_URL: "http://127.0.0.1:3210",
      }),
    ).toEqual({ allowed: true, environment: "local" });

    expect(
      getSkillsShFixtureEnvironmentPolicy({
        CLAWHUB_DEPLOYMENT_NAME: "academic-chihuahua-392",
        CLAWHUB_DISABLE_CRONS: "1",
        CLAWHUB_ENV: "test",
        CLAWHUB_SKILLS_SH_ROLLOUT_MODE: "test",
        CONVEX_CLOUD_URL: "https://academic-chihuahua-392.convex.cloud",
      }),
    ).toEqual({ allowed: true, environment: "test" });
  });

  it("requires the top-level rollout mode in addition to Test environment markers", () => {
    expect(
      getSkillsShFixtureEnvironmentPolicy({
        CLAWHUB_DEPLOYMENT_NAME: "academic-chihuahua-392",
        CLAWHUB_DISABLE_CRONS: "1",
        CLAWHUB_ENV: "test",
        CONVEX_CLOUD_URL: "https://academic-chihuahua-392.convex.cloud",
      }),
    ).toMatchObject({
      allowed: false,
      environment: "test",
      reason: "skills.sh catalog rollout is disabled",
    });
  });

  it("rejects previews, production, and incomplete Test markers", () => {
    expect(
      getSkillsShFixtureEnvironmentPolicy({
        CLAWHUB_PREVIEW: "1",
        CONVEX_DEPLOYMENT: "anonymous:clawhub",
      }),
    ).toMatchObject({ allowed: false, environment: "preview" });

    expect(
      getSkillsShFixtureEnvironmentPolicy({
        CLAWHUB_DEPLOYMENT_NAME: "academic-chihuahua-392",
        CLAWHUB_ENV: "test",
        CLAWHUB_SKILLS_SH_ROLLOUT_MODE: "test",
      }),
    ).toMatchObject({ allowed: false, environment: "test" });

    expect(
      getSkillsShFixtureEnvironmentPolicy({
        CLAWHUB_DEPLOYMENT_NAME: "wry-manatee-359",
        CLAWHUB_DISABLE_CRONS: "1",
        CLAWHUB_ENV: "test",
        CLAWHUB_SKILLS_SH_ROLLOUT_MODE: "test",
        CONVEX_CLOUD_URL: "https://academic-chihuahua-392.convex.cloud",
      }),
    ).toMatchObject({ allowed: false, environment: "production" });

    expect(
      getSkillsShFixtureEnvironmentPolicy({
        CLAWHUB_SKILLS_SH_ROLLOUT_MODE: "production",
        CONVEX_DEPLOYMENT: "prod:wry-manatee-359",
      }),
    ).toMatchObject({ allowed: false, environment: "production" });

    expect(
      getSkillsShFixtureEnvironmentPolicy({
        CLAWHUB_DEPLOYMENT_NAME: "wry-manatee-359",
        CLAWHUB_SKILLS_SH_ROLLOUT_MODE: "production",
        CONVEX_CLOUD_URL: "http://127.0.0.1:3210",
      }),
    ).toMatchObject({ allowed: false, environment: "production" });

    expect(
      getSkillsShFixtureEnvironmentPolicy({
        CLAWHUB_DEPLOYMENT_NAME: "academic-chihuahua-392",
        CLAWHUB_DISABLE_CRONS: "1",
        CLAWHUB_ENV: "test",
        CLAWHUB_SKILLS_SH_ROLLOUT_MODE: "test",
        CONVEX_DEPLOYMENT: "prod:wry-manatee-359",
        CONVEX_CLOUD_URL: "https://academic-chihuahua-392.convex.cloud",
      }),
    ).toMatchObject({ allowed: false, environment: "production" });

    expect(
      getSkillsShFixtureEnvironmentPolicy({
        CLAWHUB_DEPLOYMENT_NAME: "academic-chihuahua-392",
        CLAWHUB_DISABLE_CRONS: "1",
        CLAWHUB_ENV: "test",
        CLAWHUB_SKILLS_SH_ROLLOUT_MODE: "test",
        CONVEX_CLOUD_URL: "https://preview-project.convex.cloud",
      }),
    ).toMatchObject({ allowed: false, environment: "test" });

    expect(
      getSkillsShFixtureEnvironmentPolicy({
        CLAWHUB_DEPLOYMENT_NAME: "academic-chihuahua-392",
        CLAWHUB_DISABLE_CRONS: "1",
        CLAWHUB_ENV: "test",
        CLAWHUB_SKILLS_SH_ROLLOUT_MODE: "test",
        CLAWHUB_PREVIEW: "1",
        CONVEX_CLOUD_URL: "https://academic-chihuahua-392.convex.cloud",
      }),
    ).toMatchObject({ allowed: false, environment: "preview" });
  });

  it("does not treat CLI-only local deployment markers as runtime proof", () => {
    expect(
      getSkillsShFixtureEnvironmentPolicy({
        CLAWHUB_SKILLS_SH_ROLLOUT_MODE: "test",
        CONVEX_DEPLOYMENT: "local:clawhub",
      }),
    ).toMatchObject({ allowed: false, environment: "unknown" });
  });

  it("rejects conflicting populated Convex runtime URLs", () => {
    expect(
      getSkillsShFixtureEnvironmentPolicy({
        CLAWHUB_DEPLOYMENT_NAME: "academic-chihuahua-392",
        CLAWHUB_DISABLE_CRONS: "1",
        CLAWHUB_ENV: "test",
        CLAWHUB_SKILLS_SH_ROLLOUT_MODE: "test",
        CONVEX_CLOUD_URL: "https://academic-chihuahua-392.convex.cloud",
        CONVEX_SITE_URL: "https://preview-project.convex.site",
      }),
    ).toMatchObject({ allowed: false, environment: "test" });

    expect(
      getSkillsShFixtureEnvironmentPolicy({
        CLAWHUB_SKILLS_SH_ROLLOUT_MODE: "test",
        CONVEX_CLOUD_URL: "http://127.0.0.1:3210",
        CONVEX_SITE_URL: "https://academic-chihuahua-392.convex.site",
      }),
    ).toMatchObject({ allowed: false, environment: "unknown" });
  });
});
