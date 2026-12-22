/* @vitest-environment node */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { getTestHandler } from "../src/__tests__/helpers/convexHandler";
import type { Doc } from "./_generated/dataModel";

vi.mock("@convex-dev/auth/server", () => ({
  getAuthUserId: vi.fn(),
  authTables: {},
}));

vi.mock("convex-helpers/server/pagination", async () => {
  const actual = await vi.importActual<typeof import("convex-helpers/server/pagination")>(
    "convex-helpers/server/pagination",
  );
  return {
    ...actual,
    getPage: vi.fn(),
  };
});

const pagination = await import("convex-helpers/server/pagination");
const { listByDateRange } = await import("./skills");

type ExportListResult = {
  page: Array<{ slug: string; stats: Doc<"skills">["stats"] }>;
  hasMore: boolean;
  nextCursor: string | null;
};

const getPageMock = pagination.getPage as unknown as ReturnType<typeof vi.fn>;
const listByDateRangeHandler = getTestHandler<
  { startDate: number; endDate: number; cursor?: string; numItems?: number },
  ExportListResult
>(listByDateRange);

beforeEach(() => {
  getPageMock.mockReset();
});

function digest(overrides: Record<string, unknown>) {
  return {
    skillId: "skills:base",
    slug: "base",
    displayName: "Base",
    ownerUserId: "users:owner",
    latestVersionId: "skillVersions:base",
    tags: {},
    stats: {},
    softDeletedAt: undefined,
    moderationStatus: "active",
    moderationFlags: [],
    isSuspicious: false,
    createdAt: 1,
    updatedAt: 2,
    ...overrides,
  };
}

describe("skills.listByDateRange export list", () => {
  it.each([
    {
      name: "prefers canonical counters over divergent legacy values",
      fields: {
        statsDownloads: 10,
        statsStars: 20,
        statsInstallsCurrent: 30,
        statsInstallsAllTime: 40,
        stats: {
          comments: 11,
          stars: 2,
          installsAllTime: 4,
          downloads: 1,
          installsCurrent: 3,
          versions: 12,
        },
      },
      expected: {
        comments: 11,
        stars: 20,
        installsAllTime: 40,
        downloads: 10,
        installsCurrent: 30,
        versions: 12,
      },
    },
    {
      name: "preserves canonical zero counters",
      fields: {
        statsDownloads: 0,
        statsStars: 0,
        statsInstallsCurrent: 0,
        statsInstallsAllTime: 0,
        stats: {
          downloads: 5,
          stars: 6,
          installsCurrent: 7,
          installsAllTime: 8,
          versions: 2,
          comments: 3,
        },
      },
      expected: {
        downloads: 0,
        stars: 0,
        installsCurrent: 0,
        installsAllTime: 0,
        versions: 2,
        comments: 3,
      },
    },
    {
      name: "retains legacy-only counters",
      fields: {
        stats: {
          downloads: 7,
          stars: 8,
          installsCurrent: 0,
          installsAllTime: 10,
          versions: 4,
          comments: 5,
        },
      },
      expected: {
        downloads: 7,
        stars: 8,
        installsCurrent: 0,
        installsAllTime: 10,
        versions: 4,
        comments: 5,
      },
    },
    {
      name: "does not introduce absent optional install counters",
      fields: { stats: { downloads: 11, stars: 12, versions: 6, comments: 7 } },
      expected: { downloads: 11, stars: 12, versions: 6, comments: 7 },
    },
    {
      name: "adds optional install counters supplied by canonical fields",
      fields: {
        statsInstallsCurrent: 0,
        statsInstallsAllTime: 15,
        stats: { downloads: 13, stars: 14, versions: 8, comments: 9 },
      },
      expected: {
        downloads: 13,
        stars: 14,
        versions: 8,
        comments: 9,
        installsCurrent: 0,
        installsAllTime: 15,
      },
    },
    {
      name: "retains explicitly undefined optional install keys",
      fields: {
        stats: {
          installsAllTime: undefined,
          downloads: 16,
          stars: 17,
          installsCurrent: undefined,
          versions: 10,
          comments: 11,
        },
      },
      expected: {
        installsAllTime: undefined,
        downloads: 16,
        stars: 17,
        installsCurrent: undefined,
        versions: 10,
        comments: 11,
      },
    },
  ])("$name without changing the digest envelope or source", async ({ fields, expected }) => {
    const original = digest({
      _id: "skillSearchDigest:base",
      _creationTime: 10,
      ownerHandle: "export-owner",
      ownerDisplayName: "Export Owner",
      categories: ["productivity"],
      normalizedSlug: "base",
      normalizedDisplayName: "base",
      ...fields,
    });
    const before = structuredClone(original);
    Object.freeze(original.stats);
    Object.freeze(original);
    getPageMock.mockResolvedValue({ page: [original], hasMore: false, indexKeys: [] });

    const result = await listByDateRangeHandler({ db: {} }, { startDate: 1, endDate: 5 });

    expect(result).toStrictEqual({
      page: [{ ...before, stats: expected }],
      nextCursor: null,
      hasMore: false,
    });
    expect(Object.keys(result.page[0])).toEqual(Object.keys(before));
    expect(Object.keys(result.page[0].stats)).toEqual(Object.keys(expected));
    expect(original).toStrictEqual(before);
  });

  it("uses updated cursors and returns only exportable public installable skills", async () => {
    getPageMock.mockResolvedValue({
      page: [
        digest({ slug: "exportable" }),
        digest({
          slug: "github-clean",
          latestVersionId: undefined,
          installKind: "github",
          githubCurrentRepo: "example/skills",
          githubCurrentStatus: "present",
          githubScanStatus: "clean",
        }),
        digest({
          slug: "github-suspicious",
          latestVersionId: undefined,
          installKind: "github",
          githubCurrentRepo: "example/skills",
          githubCurrentStatus: "present",
          githubScanStatus: "suspicious",
        }),
        digest({
          slug: "github-pending",
          latestVersionId: undefined,
          installKind: "github",
          githubCurrentRepo: "example/skills",
          githubCurrentStatus: "present",
          githubScanStatus: "pending",
        }),
        digest({
          slug: "github-missing",
          latestVersionId: undefined,
          installKind: "github",
          githubCurrentRepo: "example/skills",
          githubCurrentStatus: "missing",
          githubScanStatus: "clean",
        }),
        digest({ slug: "missing-version", latestVersionId: undefined }),
        digest({ slug: "hidden", moderationStatus: "hidden" }),
        digest({ slug: "malicious", moderationFlags: ["blocked.malware"] }),
        digest({ slug: "deleted", softDeletedAt: 10 }),
      ],
      hasMore: false,
      indexKeys: [[undefined, 2]],
    });

    const result = await listByDateRangeHandler({ db: {} }, { startDate: 1, endDate: 5 });

    expect(result.page.map((item) => item.slug)).toEqual([
      "exportable",
      "github-clean",
      "github-suspicious",
    ]);
    expect(getPageMock).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        table: "skillSearchDigest",
        index: "by_active_updated",
        startIndexKey: [undefined, 5],
        endIndexKey: [undefined, 1],
      }),
    );
  });

  it("caps requested export list pages at 250 rows", async () => {
    getPageMock.mockResolvedValue({
      page: [],
      hasMore: false,
      indexKeys: [],
    });

    await listByDateRangeHandler({ db: {} }, { startDate: 1, endDate: 5, numItems: 1_000 });

    expect(getPageMock).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        absoluteMaxRows: 250,
      }),
    );
  });

  it("keeps row order and advances past filtered rows with the scanned cursor", async () => {
    getPageMock.mockResolvedValue({
      page: [
        digest({
          slug: "first",
          statsDownloads: 12,
          stats: { downloads: 1, stars: 2, versions: 1, comments: 0 },
        }),
        digest({
          slug: "second",
          statsStars: 9,
          stats: { downloads: 3, stars: 4, versions: 1, comments: 0 },
        }),
        digest({ slug: "hidden", moderationStatus: "hidden" }),
      ],
      hasMore: true,
      indexKeys: [
        [undefined, 5],
        [undefined, 4],
        [undefined, 3],
      ],
    });

    const result = await listByDateRangeHandler({ db: {} }, { startDate: 1, endDate: 5 });

    expect(result.page.map(({ slug, stats }) => ({ slug, stats }))).toStrictEqual([
      { slug: "first", stats: { downloads: 12, stars: 2, versions: 1, comments: 0 } },
      { slug: "second", stats: { downloads: 3, stars: 9, versions: 1, comments: 0 } },
    ]);
    expect(result.hasMore).toBe(true);
    expect(result.nextCursor).toBe('{"v":1,"index":"by_active_updated","key":[{"__undef":1},3]}');
  });

  it("accepts existing anonymous cursors for later export pages", async () => {
    getPageMock.mockResolvedValue({
      page: [],
      hasMore: false,
      indexKeys: [],
    });

    await listByDateRangeHandler(
      { db: {} },
      { startDate: 1, endDate: 5, cursor: JSON.stringify([{ __undef: 1 }, 4]) },
    );

    expect(getPageMock).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        startIndexKey: [undefined, 4],
        startInclusive: false,
      }),
    );
  });
});
