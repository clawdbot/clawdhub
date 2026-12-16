/* @vitest-environment node */
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import {
  PluginManifestSummarySchema,
  bundlePluginRuntimeId,
  selectPluginManifest,
} from "clawhub-schema";
import { expect, it } from "vitest";
import { derivePluginManifestSummary } from "../convex/lib/packageRegistry";
import { derivePluginPrefill } from "../src/lib/pluginPublishPrefill";

const checkout = process.env.OPENCLAW_BUNDLES_CHECKOUT;
const prompts = ["Plan a trip."];
const ui = {
  displayName: "Trip Planner",
  shortDescription: "Plan trips.",
  longDescription: "Build an itinerary for your next trip.",
};
const cases = [
  {
    format: "codex",
    path: ".codex-plugin/plugin.json",
    fields: { interface: { ...ui, defaultPrompt: "Plan   a trip." } },
  },
  { format: "cursor", path: ".cursor-plugin/plugin.json", fields: { logo: "./img/marker.png" } },
  { format: "claude", path: ".claude-plugin/plugin.json", fields: { keywords: ["travel"] } },
  {
    format: "agent",
    path: "plugin.json",
    fields: {
      $schema: "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json",
      extensions: { "com.openai": { interface: { ...ui, defaultPrompt: prompts } } },
    },
  },
] as const;

// Exercise both actual OpenClaw readers without installing or activating any plugin.
const reader = `
  import { existsSync, readFileSync } from 'node:fs';
  import assert from 'node:assert/strict';
  import { detectBundleManifestFormat, loadBundleManifest } from './src/plugins/bundle-manifest.ts';
  import { parseClawHubPluginCapabilities } from './src/infra/clawhub-plugin-manifest.ts';
  const records = JSON.parse(readFileSync(process.env.BUNDLE_CASES, 'utf8'));
  // The Template job also pins a client predating the release cache. Exercise that
  // consumer's existing catalog reader, plus the cache on newer client revisions.
  const cachePath = './src/plugins/clawhub-release-presentation.ts';
  const cache = existsSync(cachePath) ? await import(cachePath) : undefined;
  const results = records.map(({ rootDir, summary }) => {
    const bundleFormat = detectBundleManifestFormat(rootDir);
    if (!bundleFormat) throw new Error('Unrecognized bundle: ' + rootDir);
    const result = loadBundleManifest({ rootDir, bundleFormat });
    if (!result.ok) throw new Error(result.error);
    const { id, version, recommendedPrompts } = result.manifest;
    const catalog = parseClawHubPluginCapabilities(summary);
    if (cache) {
      const packageName = '@demo/trip-planner';
      const response = {
        package: { name: packageName, family: 'bundle-plugin', displayName: 'Latest, not installed' },
        version: { version, pluginManifestSummary: summary },
      };
      const release = cache.parseClawHubReleasePresentation({response, packageName, version});
      assert.equal(release.displayName, summary.presentation.displayName);
      assert.equal(release.shortDescription, summary.presentation.shortDescription);
      assert.equal(release.longDescription, summary.presentation.longDescription);
      assert.deepEqual(release.recommendedPrompts, catalog.recommendedPrompts);
      const record = { format: 'bundle', origin: 'global', packageVersion: version };
      const installRecord = { source: 'clawhub', clawhubPackage: packageName, version,
        clawhubReleasePresentation: JSON.parse(JSON.stringify(release)) };
      assert.deepEqual(cache.readInstalledClawHubPresentation({record, installRecord}), release);
      assert.equal(cache.readInstalledClawHubPresentation({record,
        installRecord: {...installRecord, version: '1.2.4'} }), undefined);
    }
    return { bundleFormat, id, version, recommendedPrompts, catalogPrompts: catalog.recommendedPrompts };
  });
  process.stdout.write(JSON.stringify(results));
`;

it.skipIf(!checkout)(
  "keeps ClawHub releases compatible with OpenClaw's four bundle loaders",
  async () => {
    const root = await mkdtemp(join(tmpdir(), "bundle-contract-"));
    try {
      const records = [];
      const expected = [];
      for (const { format, path, fields } of cases) {
        const rootDir = join(root, format);
        const manifest = {
          name: "trip-planner",
          version: "1.2.3",
          description: "Trip planning",
          ...fields,
        };
        const text = JSON.stringify(manifest);
        await mkdir(dirname(join(rootDir, path)), { recursive: true });
        await writeFile(join(rootDir, path), text);
        const selected = selectPluginManifest({
          family: "bundle-plugin",
          paths: [path],
          rootPluginJson: path === "plugin.json" ? manifest : undefined,
        });
        expect(selected.format).toBe(format);
        const prefill = await derivePluginPrefill([
          { file: new File([text], "plugin.json"), path },
        ]);
        const summary = PluginManifestSummarySchema.assert(
          derivePluginManifestSummary({
            pluginManifest: manifest,
            bundleFormat: selected.format,
            files: [],
          }),
        );
        const hasInterface = format === "codex" || format === "agent";
        expect(summary.presentation).toEqual(
          hasInterface
            ? ui
            : { displayName: manifest.name, shortDescription: manifest.description },
        );
        expect(prefill.displayName).toBe(summary.presentation?.displayName);
        expect(prefill.version).toBe(manifest.version);
        expect(summary.recommendedPrompts).toEqual(hasInterface ? prompts : undefined);
        records.push({ rootDir, summary });
        expected.push({
          bundleFormat: format,
          id: bundlePluginRuntimeId(manifest),
          version: prefill.version,
          ...(hasInterface ? { recommendedPrompts: prompts, catalogPrompts: prompts } : {}),
        });
      }
      const input = join(root, "cases.json");
      await writeFile(input, JSON.stringify(records));
      const { stdout } = await promisify(execFile)(
        process.execPath,
        ["--import", "tsx", "--input-type=module", "--eval", reader],
        {
          cwd: checkout,
          env: { ...process.env, BUNDLE_CASES: input },
          timeout: 45000,
        },
      );
      expect(JSON.parse(stdout)).toEqual(expected);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
  60000,
);
