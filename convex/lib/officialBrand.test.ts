import { expect, it } from "vitest";
import { officialBrandMatch, officialBrandPrefixes } from "./officialBrand";

it("matches complete brand names without equating prefixes or qualified identities", () => {
  expect(officialBrandMatch("NorthWind", "north-wind")).toBe("exact");
  expect(officialBrandMatch("north wind", "@north-wind")).toBe("exact");
  expect(officialBrandMatch("nrothwind", "North Wind")).toBe("typo");
  expect(officialBrandMatch("north", "North Wind")).toBeNull();
  expect(officialBrandMatch("northwind", "northwind-io")).toBeNull();
  expect(officialBrandMatch("@north/wind", "North Wind")).toBeNull();
  expect(officialBrandMatch("ar", "ra")).toBeNull();
  expect(officialBrandMatch("カメラ", "東京")).toBeNull();
  expect(officialBrandPrefixes("nwerelic")).toContain("new");
  for (const name of ["AI Search", "A Go Pro", "New Relic"]) {
    const words = name.toLowerCase().split(" ");
    const brand = words.join("");
    for (let i = 0; i < brand.length - 1; i++) {
      const typo = brand.slice(0, i) + brand[i + 1] + brand[i] + brand.slice(i + 2);
      const probes = officialBrandPrefixes(typo);
      expect(probes.length).toBeLessThanOrEqual(11);
      expect(
        probes.some((probe) => {
          const terms = probe.split(" ");
          const prefix = terms.pop()!;
          return (
            terms.every((term) => words.includes(term)) &&
            words.some((word) => word.startsWith(prefix))
          );
        }),
        typo,
      ).toBe(true);
    }
  }
  expect(officialBrandPrefixes("x".repeat(100))).toHaveLength(3);
});
