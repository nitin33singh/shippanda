/** Finding function, method and class names in source lines, across languages, by pattern. */

const DECLS: RegExp[] = [
  /^\s*(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)/,
  /^\s*(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?(?:function\b|\([^)]*\)\s*(?::[^=]+)?=>|[A-Za-z_$][\w$]*\s*=>)/,
  /\bfunction\s+&?([A-Za-z_]\w*)\s*\(/,
  /^\s*(?:async\s+)?def\s+([A-Za-z_]\w*)/,
  /^\s*def\s+(?:self\.)?([A-Za-z_]\w*[?!]?)/,
  /^func\s+(?:\([^)]*\)\s*)?([A-Za-z_]\w*)/,
  /^\s*(?:pub(?:\([^)]*\))?\s+)?(?:const\s+)?(?:async\s+)?(?:unsafe\s+)?fn\s+([A-Za-z_]\w*)/,
  /^\s*(?:(?:public|private|protected|internal|override|suspend|inline|open)\s+)*fun\s+(?:<[^>]*>\s*)?(?:[\w.]+\.)?([A-Za-z_]\w*)\s*\(/,
  /^\s*(?:(?:public|private|protected|internal|static|final|abstract|async|override|virtual|synchronized|readonly)\s+)+[\w<>[\],.?\s]*?\b([A-Za-z_]\w*)\s*\([^;{}]*\)?\s*(?:throws\s+[\w.,\s]+)?\{?\s*$/,
  /^\s*(?!(?:if|elseif|for|foreach|while|switch|catch|return|else|do|try|with|function|using|lock|synchronized|unless|until|match|when|fixed|checked)\b)([A-Za-z_$][\w$]*)\s*\([^;{}()]*\)\s*(?::\s*[^={;]+)?\{\s*$/,
];

const CLASS =
  /^\s*(?:export\s+)?(?:default\s+)?(?:abstract\s+|final\s+|public\s+|sealed\s+|data\s+|pub\s+)*(?:class|interface|trait|struct|enum|type|module|object)\s+([A-Za-z_$][\w$]*)/;

/** The function or method declared on this line, if any. */
export function declarationAt(line: string): string | null {
  for (const rx of DECLS) {
    const m = rx.exec(line);
    if (m?.[1]) return m[1];
  }
  return null;
}

export interface Declaration {
  name: string;
  kind: "class" | "function";
  /** 1-based line number. */
  line: number;
}

/** Classes and functions declared in a file, in order. */
export function declarations(lines: string[]): Declaration[] {
  const out: Declaration[] = [];
  lines.forEach((l, i) => {
    const c = CLASS.exec(l);
    if (c?.[1]) out.push({ name: c[1], kind: "class", line: i + 1 });
    else {
      const f = declarationAt(l);
      if (f) out.push({ name: f, kind: "function", line: i + 1 });
    }
  });
  return out;
}
