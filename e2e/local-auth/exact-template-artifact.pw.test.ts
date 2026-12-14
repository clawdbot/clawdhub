import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { parseLastJsonObject } from "../helpers/convexOutput";
import { localConvexDeployment } from "../helpers/localConvex";
import { waitForHydration } from "../helpers/runtimeErrors";
import { completeMockPrePublicationChecks, skillMd } from "./helpers";

test.setTimeout(180_000);

test.skip(
  process.env.VITE_ENABLE_DEV_AUTH !== "1",
  "exact Template artifact proof requires the local dev auth runner",
);

async function expectHeaderInstall(page: Page, href: string, command: string) {
  await waitForHydration(page);
  const headerAction = page.locator(".catalog-detail__header-action");
  const link = headerAction.getByRole("link", { name: "Install in OpenClaw" });
  const more = headerAction.getByRole("button", { name: "More install options" });
  await expect(link).toHaveAttribute("href", href);
  await expect(page.getByRole("link", { name: "Install in OpenClaw" })).toHaveCount(1);
  await expect(page.getByRole("button", { name: "More install options" })).toHaveCount(1);
  await expect(page.getByRole("article", { name: "Install" })).toHaveCount(0);
  for (const width of [390, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await expect(link).toBeInViewport();
    const hero = page.locator(".catalog-detail__hero");
    const heading = await hero.locator("h1").boundingBox();
    const action = await headerAction.boundingBox();
    expect(heading!.width).toBeGreaterThan(0);
    if (width === 390) {
      expect(action!.y).toBeGreaterThanOrEqual(heading!.y + heading!.height);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
        width,
      );
    } else {
      expect(action!.x).toBeGreaterThanOrEqual(heading!.x + heading!.width);
    }
    await more.click();
    const menu = page.getByRole("menu");
    await expect(
      menu.getByRole("menuitem", { name: "Copy CLI command" }),
    ).toHaveAccessibleDescription(command);
    await page.keyboard.press("Escape");
    await expect(menu).toBeHidden();
  }
}

function runDevSeed<T>(functionName: string, args: Record<string, unknown>) {
  const result = spawnSync(
    "bunx",
    [
      "convex",
      "run",
      "--typecheck",
      "disable",
      "--codegen",
      "disable",
      functionName,
      JSON.stringify(args),
    ],
    {
      cwd: process.cwd(),
      env: { ...process.env, CONVEX_DEPLOYMENT: localConvexDeployment() },
      encoding: "utf8",
    },
  );
  if (result.status !== 0) {
    throw new Error(
      [`Failed to run ${functionName}.`, result.stdout.trim(), result.stderr.trim()].join("\n"),
    );
  }
  return parseLastJsonObject<Record<string, unknown>>(result.stdout, "output") as T;
}

function sha256(bytes: Uint8Array) {
  return createHash("sha256").update(bytes).digest("hex");
}

function runCli(args: string[], env: NodeJS.ProcessEnv) {
  return new Promise<{ stdout: string; stderr: string }>((resolve, reject) => {
    const child = spawn("bun", ["packages/clawhub/src/cli.ts", ...args], {
      cwd: process.cwd(),
      env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk: string) => {
      stderr += chunk;
    });
    child.once("error", reject);
    child.once("exit", (code) => {
      if (code === 0) {
        resolve({ stdout, stderr });
        return;
      }
      reject(new Error(`ClawHub CLI exited ${code}.\nstdout:\n${stdout}\nstderr:\n${stderr}`));
    });
  });
}

test("publishes, polls, retries, and downloads the exact Template tarball", async ({
  request,
  page,
}) => {
  const root = mkdtempSync(path.join(tmpdir(), "clawhub-exact-claw-proof-"));
  const sourceDir = path.join(root, "source");
  const configPath = path.join(root, "config.json");
  const suffix = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
  const packageName = `exact-claw-proof-${suffix}`;
  const version = "1.0.0";
  const remoteSkillSlug = `research-${suffix}`;
  const remoteSkillRef = "@cli-user/" + remoteSkillSlug;
  const registry = process.env.VITE_CONVEX_SITE_URL;
  if (!registry) throw new Error("VITE_CONVEX_SITE_URL is required");

  try {
    mkdirSync(path.join(sourceDir, "manifests"), { recursive: true });
    writeFileSync(
      path.join(sourceDir, "package.json"),
      JSON.stringify({
        name: packageName,
        version,
        openclaw: { template: "manifests/CLAW.md" },
      }),
    );
    writeFileSync(
      path.join(sourceDir, "manifests", "CLAW.md"),
      `---\n${JSON.stringify({
        schemaVersion: 1,
        agent: {
          id: packageName,
          name: "Exact Template Proof",
          tools: { profile: "minimal", allow: ["session_status"] },
          humanDelay: { mode: "natural" },
          heartbeat: { every: "1h" },
        },
        // Workspace destinations OpenClaw discovers natively; they stay out of the inventory.
        workspace: {
          bootstrapFiles: { "HEARTBEAT.md": { source: "workspace/HEARTBEAT.md" } },
          files: [
            { source: "workspace/skills/intake/SKILL.md", path: "skills/intake/SKILL.md" },
            {
              source: "workspace/extensions/notifier/openclaw.plugin.json",
              path: ".openclaw/extensions/notifier/openclaw.plugin.json",
            },
          ],
        },
        skills: [{ ref: remoteSkillRef, version: "1.2.3" }, { path: "skills/research" }],
        plugins: [{ ref: "@acme/alerts", version: "2.0.0" }, { path: "plugins/alerts" }],
        automations: [
          {
            id: "daily-brief",
            name: "Daily brief",
            enabled: false,
            schedule: { cron: "0 9 * * *", timezone: "UTC" },
            session: "isolated",
            message: "Summarize approved sources.",
          },
        ],
      })}\n---\nPreserve the exact published artifact.\n`,
    );

    mkdirSync(path.join(sourceDir, "template-scripts/scripts"), { recursive: true });
    writeFileSync(
      path.join(sourceDir, "template-scripts/scripts/brief.py"),
      "print('Daily brief')\n",
    );
    writeFileSync(
      path.join(sourceDir, "template-scripts/scripts/long.py"),
      "#".repeat(256 * 1024 - 32) + "\nprint('End of script')\n",
    );
    mkdirSync(path.join(sourceDir, "skills/research/assets"), { recursive: true });
    writeFileSync(
      path.join(sourceDir, "skills/research/SKILL.md"),
      "---\nname: Bundled Research\ndescription: Research approved sources.\n---\nUse assets/reference.bin.\n",
    );
    writeFileSync(
      path.join(sourceDir, "skills/research/assets/reference.bin"),
      Buffer.from([0, 255, 128, 10]),
    );
    mkdirSync(path.join(sourceDir, "plugins/alerts/.codex-plugin"), { recursive: true });
    writeFileSync(
      path.join(sourceDir, "plugins/alerts/.codex-plugin/plugin.json"),
      JSON.stringify({ name: "Bundled Release Alerts", version: "9.0.0" }),
    );
    writeFileSync(
      path.join(sourceDir, "plugins/alerts/README.md"),
      "Bundled plugin support files.\n",
    );
    writeFileSync(
      path.join(sourceDir, "plugins/alerts/plugin.json"),
      JSON.stringify({ name: "build-support", purpose: "data" }),
    );

    mkdirSync(path.join(sourceDir, "workspace/skills/intake"), { recursive: true });
    mkdirSync(path.join(sourceDir, "workspace/extensions/notifier"), { recursive: true });
    writeFileSync(path.join(sourceDir, "workspace/HEARTBEAT.md"), "- Check the release queue.\n");
    writeFileSync(
      path.join(sourceDir, "workspace/skills/intake/SKILL.md"),
      "---\nname: intake\ndescription: Triage incoming release requests.\n---\nSort requests.\n",
    );
    writeFileSync(
      path.join(sourceDir, "workspace/extensions/notifier/openclaw.plugin.json"),
      JSON.stringify({ id: "notifier", configSchema: { type: "object" } }),
    );

    const pack = spawnSync("npm", ["pack", "--json", "--pack-destination", root], {
      cwd: sourceDir,
      encoding: "utf8",
    });
    if (pack.status !== 0) {
      throw new Error(`npm pack failed.\n${pack.stdout}\n${pack.stderr}`);
    }
    const packResult = JSON.parse(pack.stdout) as Array<{ filename: string }>;
    const artifactPath = path.join(root, packResult[0]?.filename ?? "");
    const artifactBytes = readFileSync(artifactPath);
    const artifactSha256 = sha256(artifactBytes);

    const fixtures = runDevSeed<{
      user: { token: string };
    }>("devSeed:seedCliRoleHelpFixtures", {});
    const cliEnv = {
      ...process.env,
      CLAWHUB_CONFIG_PATH: configPath,
      CLAWHUB_REGISTRY: registry,
      CLAWHUB_SITE: process.env.PLAYWRIGHT_BASE_URL ?? registry,
    };
    const login = spawnSync(
      "bun",
      [
        "packages/clawhub/src/cli.ts",
        "--registry",
        registry,
        "login",
        "--token",
        fixtures.user.token,
      ],
      { cwd: process.cwd(), env: cliEnv, encoding: "utf8" },
    );
    if (login.status !== 0) {
      throw new Error(`CLI login failed.\n${login.stdout}\n${login.stderr}`);
    }

    // A real newer release must not replace the authored instructions pinned in the Template.
    const skillDir = path.join(root, remoteSkillSlug);
    mkdirSync(skillDir);
    for (const [pin, instructions] of [
      ["1.2.3", "Pinned research instructions"],
      ["2.0.0", "Newer research instructions"],
    ]) {
      writeFileSync(
        path.join(skillDir, "SKILL.md"),
        skillMd({ slug: remoteSkillSlug, displayName: instructions, versionLabel: pin }),
      );
      await runCli(
        [
          "--no-input",
          "publish",
          skillDir,
          "--slug",
          remoteSkillSlug,
          "--name",
          "Research",
          "--version",
          pin,
          "--changelog",
          instructions,
        ],
        cliEnv,
      );
      await completeMockPrePublicationChecks({
        kind: "skill",
        slug: remoteSkillSlug,
        version: pin,
      });
    }

    const publishArgs = [
      "--registry",
      registry,
      "--no-input",
      "package",
      "publish",
      artifactPath,
      "--family",
      "template",
      "--wait",
      "--wait-timeout",
      "120",
      "--json",
    ];
    const publication = runCli(publishArgs, cliEnv);
    const claim = await completeMockPrePublicationChecks({
      kind: "package",
      slug: packageName,
      version,
    });
    expect(claim.claim.artifactFingerprint).toBe(artifactSha256);
    const published = parseLastJsonObject<Record<string, unknown>>(
      (await publication).stdout,
      "output",
    );
    expect(published).toMatchObject({
      publicationStatus: "published",
      artifactSha256,
    });

    const packagePath = encodeURIComponent(packageName);
    const download = await request.get(
      `${registry}/api/v1/packages/${packagePath}/versions/${version}/artifact/download`,
    );
    const downloadedBytes = await download.body();
    expect(download.status(), downloadedBytes.toString("utf8")).toBe(200);
    const downloadedSha256 = sha256(downloadedBytes);
    expect(downloadedSha256).toBe(artifactSha256);

    const retried = parseLastJsonObject<Record<string, unknown>>(
      (await runCli(publishArgs, cliEnv)).stdout,
      "output",
    );
    expect(retried).toMatchObject({
      publicationStatus: "published",
      artifactSha256,
    });

    const expectedInventory = [
      { kind: "skill", source: "clawhub", ref: remoteSkillRef, version: "1.2.3" },
      { kind: "skill", source: "bundled", path: "skills/research", name: "Bundled Research" },
      { kind: "plugin", source: "clawhub", ref: "@acme/alerts", version: "2.0.0" },
      { kind: "plugin", source: "bundled", path: "plugins/alerts", name: "Bundled Release Alerts" },
    ];
    const releaseResponse = await request.get(
      `${registry}/api/v1/packages/${packagePath}/versions/${version}`,
    );
    expect(releaseResponse.status()).toBe(200);
    const release = await releaseResponse.json();
    expect(release.version.templateInventory).toEqual(expectedInventory);
    expect(release.version.templateManifestSummary.packages).toEqual({
      skillCount: 2,
      pluginCount: 2,
    });
    expect(release.version.artifact.sha256).toBe(artifactSha256);
    for (const view of ["template-detail", "template-inventory"]) {
      const response = await request.get(`${registry}/api/v1/packages/${packagePath}?view=${view}`);
      expect((await response.json()).hasTemplateScriptCandidates, view).toBe(true);
    }

    const proofDir = process.env.TEMPLATE_CONTRACT_PROOF_DIR;
    if (proofDir) {
      mkdirSync(proofDir, { recursive: true });
      writeFileSync(path.join(proofDir, "bundled-template-downloaded.tgz"), downloadedBytes);
    }
    await page.goto(`/cli-user/skills/${remoteSkillSlug}`);
    await expectHeaderInstall(
      page,
      `openclaw://skills/install?name=${encodeURIComponent(remoteSkillRef)}`,
      `openclaw skills install ${remoteSkillRef}`,
    );

    await page.goto(`/cli-user/templates/${packageName}`);
    const templateRef = "@cli-user/" + packageName;
    await expectHeaderInstall(
      page,
      `openclaw://templates/install?name=${encodeURIComponent(templateRef)}`,
      `openclaw templates add ${templateRef}`,
    );
    await expect(page.getByRole("heading", { name: "Exact Template Proof" })).toBeVisible();
    const included = page.getByRole("region", { name: "Included in this release" });
    await expect(included.getByRole("button", { name: "Browse release files" })).toHaveCount(0);
    await included.getByRole("button", { name: "SOUL.md", exact: true }).click();
    const soul = page.getByRole("dialog", { name: "SOUL.md" });
    await expect(soul).toContainText("Preserve the exact published artifact.");
    await expect(soul.getByRole("button", { name: "Browse release files" })).toHaveCount(0);
    await expect(soul.getByRole("tablist")).toHaveCount(0);
    if (proofDir && process.env.TEMPLATE_CONTRACT_CAPTURE_SCREENSHOTS !== "0")
      await page.screenshot({
        path: path.join(proofDir, "desktop-soul.png"),
        animations: "disabled",
      });
    await soul.getByRole("button", { name: "Close" }).click();
    await expect(page.getByRole("dialog", { name: "Release files" })).toHaveCount(0);
    const scripts = included.getByRole("region", { name: "Optional scripts" });
    await scripts.scrollIntoViewIfNeeded();
    if (proofDir)
      await page.screenshot({
        path: path.join(proofDir, "clawhub-scripts.png"),
        animations: "disabled",
      });
    await scripts.getByRole("button", { name: /brief.py/ }).click();
    const script = page.getByRole("dialog", { name: /brief.py/ });
    await expect(script).toContainText("print('Daily brief')");
    if (proofDir)
      await page.screenshot({
        path: path.join(proofDir, "clawhub-review.png"),
        animations: "disabled",
      });
    await script.getByRole("button", { name: "Close" }).click();
    await scripts.getByRole("button", { name: /long.py/ }).click();
    const large = page.getByRole("dialog", { name: /long.py/ });
    await expect(large).toContainText("End of script");
    await large.getByRole("button", { name: "Close" }).click();
    await page.route(
      (url) =>
        url.pathname.endsWith("/file") &&
        url.searchParams.get("path") === "template-scripts/scripts/brief.py",
      (route) => route.fulfill({ status: 410 }),
      { times: 1 },
    );
    await scripts.getByRole("button", { name: /brief.py/ }).click();
    await expect(script).toContainText("This script is unavailable.");
    if (proofDir)
      await page.screenshot({
        path: path.join(proofDir, "clawhub-unavailable.png"),
        animations: "disabled",
      });
    await expect(script).toContainText("Close the preview and refresh the page");
    await script.getByRole("button", { name: "Close" }).click();
    const skills = included.getByRole("region", { name: "Skills" });
    await skills.scrollIntoViewIfNeeded();
    const research = skills
      .getByRole("button")
      .filter({ has: page.getByText("Research", { exact: true }) });
    await expect(research.getByText("@cli-user", { exact: true })).toBeVisible();
    await research.click();
    const pinnedSkill = page.getByRole("dialog", { name: remoteSkillRef });
    await expect(
      pinnedSkill.getByRole("heading", { name: "Pinned research instructions", exact: true }),
    ).toBeVisible();
    await expect(pinnedSkill).not.toContainText("Newer research instructions");
    await expect(pinnedSkill).not.toContainText("description:");
    await pinnedSkill.getByRole("button", { name: "Close" }).click();
    await skills.getByRole("button", { name: "intake" }).click();
    const intake = page.getByRole("dialog", { name: "intake" });
    await expect(intake).toContainText("Sort requests.");
    await intake.getByRole("button", { name: "Close" }).click();
    const plugins = included.getByRole("region", { name: "Plugins" });
    await expect(plugins.getByRole("button", { name: "@acme/alerts" })).toBeVisible();
    await plugins.getByRole("button", { name: "notifier" }).click();
    const notifier = page.getByRole("dialog", { name: "notifier" });
    await expect(notifier).toContainText(".openclaw/extensions/notifier/openclaw.plugin.json");
    await notifier.getByRole("button", { name: "Close" }).click();
    const jobs = included.getByRole("region", { name: "Automations" });
    await expect(jobs).toContainText("Heartbeat checklist");
    await expect(jobs).toContainText("Every 1h");
    for (const [label, width, height] of [
      ["desktop", 1440, 900],
      ["laptop", 1366, 768],
      ["tablet", 768, 1024],
      ["mobile", 390, 844],
    ] as const) {
      await page.setViewportSize({ width, height });
      for (const [section, name, evidence] of [
        ["Skills", "Bundled Research", "Use assets/reference.bin."],
        ["Plugins", "Bundled Release Alerts", "plugins/alerts"],
        ["Automations", "Daily brief", "Summarize approved sources."],
      ] as const) {
        const region = included.getByRole("region", { name: section });
        const trigger = region.getByRole("button", { name });
        await trigger.click();
        const dialog = page.getByRole("dialog", { name, exact: true });
        await expect(dialog).toContainText(evidence);
        if (section === "Automations") {
          await expect(dialog).toContainText("Daily at 9:00 AM · UTC · Disabled");
          await expect(dialog.getByRole("button", { name: "Close" })).toHaveCount(1);
        }
        expect(
          await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
        ).toBe(true);
        if (proofDir && process.env.TEMPLATE_CONTRACT_CAPTURE_SCREENSHOTS !== "0")
          await page.screenshot({
            path: path.join(proofDir, `candidate-${label}-${section.toLowerCase()}.png`),
            fullPage: true,
          });
        await dialog.getByRole("button", { name: "Close" }).click();
        await expect(trigger).toBeFocused();
      }
    }

    console.log(
      `EXACT_TEMPLATE_ARTIFACT_PROOF ${JSON.stringify({
        packageName,
        version,
        publicationStatus: published.publicationStatus,
        uploadedSha256: artifactSha256,
        attemptSha256: claim.claim.artifactFingerprint,
        responseSha256: published.artifactSha256,
        downloadedSha256,
        retrySha256: retried.artifactSha256,
      })}`,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
