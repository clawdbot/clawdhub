export function officialBrandKey(value: string) {
  if (/[/:]/.test(value)) return "";
  return value
    .trim()
    .replace(/^@/, "")
    .normalize("NFC")
    .toLowerCase()
    .replace(/[\p{P}\s]+/gu, "");
}

function canTranspose(key: string) {
  return /^[a-z0-9]{5,20}$/.test(key);
}

function swapAdjacent(key: string, i: number) {
  return key.slice(0, i) + key[i + 1] + key[i] + key.slice(i + 2);
}

export function officialBrandPrefixes(query: string) {
  const key = officialBrandKey(query);
  const variants = [key];
  if (canTranspose(key)) {
    for (let i = 0; i < 3; i++) variants.push(swapAdjacent(key, i));
  }
  const probes = new Set<string>();
  for (const [a, b, c] of variants) {
    if (!c) continue;
    // Convex matches complete terms and prefixes only its last term. Cover the
    // first token ending after one, two, or at least three characters (≤11 probes).
    probes.add(a + b + c);
    probes.add(a + " " + b);
    probes.add(a + b + " " + c);
  }
  probes.delete(query.trim().toLowerCase());
  return [...probes];
}

export function officialBrandMatch(query: string, ...names: Array<string | null | undefined>) {
  const key = officialBrandKey(query);
  if (!key) return null;
  let typo = false;
  for (const name of names) {
    if (!name) continue;
    const target = officialBrandKey(name);
    if (target === key) return "exact";
    if (target.length !== key.length || !canTranspose(key)) continue;
    let i = 0;
    while (target[i] === key[i]) i++;
    if (i < key.length - 1 && swapAdjacent(key, i) === target) typo = true;
  }
  return typo ? "typo" : null;
}
