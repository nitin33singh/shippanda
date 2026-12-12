/**
 * Language-agnostic tokenizer and fingerprints for duplicate detection.
 *
 * Code is split into tokens (comments dropped). Each token gets two forms:
 * `raw` (for "identical copy") and `norm`, where identifiers, strings and
 * numbers are replaced by placeholders so a copy with renamed variables still
 * matches. Fingerprints are rolling hashes of k consecutive normalized tokens,
 * thinned out with winnowing (Schleimer et al., 2003) to keep the index small
 * while guaranteeing that any match of `k + w - 1` tokens or more is found.
 */

export interface Token {
  raw: string;
  norm: string;
  line: number;
}

const HASH_COMMENTS = /\.(?:py|pyi|rb|sh|bash|zsh|ya?ml|toml|pl|r|ex|exs|cr|nim|coffee|tf|hcl|mk)$|(?:^|\/)(?:Makefile|Dockerfile|Rakefile|Gemfile)$/i;
const NO_SLASH_COMMENTS = /\.(?:py|pyi|rb|sh|bash|zsh|ya?ml|toml|pl|r|ex|exs|sql)$/i;

/** Words kept as-is in normalized form, so structure (if/for/return…) still has to match. */
const KEYWORDS = new Set(
  (
    "if else elif for while do switch case default break continue return yield await async function func fn def class " +
    "struct enum interface trait impl type let const var val new delete try catch except finally throw raise " +
    "import from export package use require public private protected static final abstract override virtual " +
    "this self super null nil None true false True False undefined in of is not and or instanceof typeof " +
    "match when with as lambda pass end then begin unless until module namespace go defer select chan map range"
  ).split(" "),
);

const TOKEN_RX =
  /("(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|`(?:\\.|[^`\\])*`)|(\d[\w.]*)|([A-Za-z_$À-￿][\w$À-￿]*)|(\S)/g;

/** Removes comments while keeping line breaks, so line numbers stay right. */
export function stripComments(text: string, path = ""): string {
  const hash = HASH_COMMENTS.test(path);
  const slash = !NO_SLASH_COMMENTS.test(path);
  const parts: string[] = [];
  const rx = new RegExp(
    [
      String.raw`"(?:\\.|[^"\\\n])*"`,
      String.raw`'(?:\\.|[^'\\\n])*'`,
      String.raw`\x60(?:\\.|[^\x60\\])*\x60`,
      slash ? String.raw`\/\*[\s\S]*?\*\/` : null,
      slash ? String.raw`\/\/[^\n]*` : null,
      hash ? String.raw`#[^\n]*` : null,
      hash ? String.raw`"""[\s\S]*?"""` : null,
    ]
      .filter(Boolean)
      .join("|"),
    "g",
  );
  let last = 0;
  for (const m of text.matchAll(rx)) {
    const s = m[0];
    const isComment = s.startsWith("/*") || s.startsWith("//") || s.startsWith("#") || s.startsWith('"""');
    parts.push(text.slice(last, m.index));
    parts.push(isComment ? s.replace(/[^\n]/g, " ") : s);
    last = (m.index ?? 0) + s.length;
  }
  parts.push(text.slice(last));
  return parts.join("");
}

export function tokenize(text: string, path = ""): Token[] {
  const src = stripComments(text, path);
  const out: Token[] = [];
  let line = 1;
  let pos = 0;
  for (const m of src.matchAll(TOKEN_RX)) {
    const idx = m.index ?? 0;
    for (let i = pos; i < idx; i++) if (src.charCodeAt(i) === 10) line++;
    pos = idx;
    const raw = m[0];
    let norm: string;
    if (m[1]) norm = "S";
    else if (m[2]) norm = "N";
    else if (m[3]) norm = KEYWORDS.has(raw) ? raw : "I";
    else norm = raw;
    out.push({ raw, norm, line });
    for (let i = 0; i < raw.length; i++) if (raw.charCodeAt(i) === 10) line++;
    pos = idx + raw.length;
  }
  return out;
}

const idCache = new Map<string, number>();
/** 32-bit FNV-1a of a token's normalized form. */
function tokenId(s: string): number {
  let id = idCache.get(s);
  if (id !== undefined) return id;
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  id = h || 1;
  if (idCache.size < 100_000) idCache.set(s, id);
  return id;
}

const BASE = 0x01000193;

/** Rolling hashes of every k-gram of normalized tokens (index i = hash of tokens[i..i+k)). */
export function kgramHashes(tokens: Token[], k: number): Uint32Array {
  const n = tokens.length - k + 1;
  if (n <= 0) return new Uint32Array(0);
  const ids = tokens.map((t) => tokenId(t.norm));
  let pow = 1;
  for (let i = 0; i < k - 1; i++) pow = Math.imul(pow, BASE) >>> 0;
  const out = new Uint32Array(n);
  let h = 0;
  for (let i = 0; i < k; i++) h = (Math.imul(h, BASE) + ids[i]!) >>> 0;
  out[0] = h;
  for (let i = 1; i < n; i++) {
    h = (h - Math.imul(ids[i - 1]!, pow)) >>> 0;
    h = (Math.imul(h, BASE) + ids[i + k - 1]!) >>> 0;
    out[i] = h;
  }
  return out;
}

/** Winnowing: the minimum hash of every window of `w` k-grams (rightmost on ties). Returns [hash, position] pairs. */
export function winnow(hashes: Uint32Array, w: number): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  if (hashes.length === 0) return out;
  if (hashes.length <= w) {
    let min = 0;
    for (let i = 1; i < hashes.length; i++) if (hashes[i]! <= hashes[min]!) min = i;
    return [[hashes[min]!, min]];
  }
  let lastPos = -1;
  for (let start = 0; start + w <= hashes.length; start++) {
    let min = start;
    for (let i = start + 1; i < start + w; i++) if (hashes[i]! <= hashes[min]!) min = i;
    if (min !== lastPos) {
      out.push([hashes[min]!, min]);
      lastPos = min;
    }
  }
  return out;
}
