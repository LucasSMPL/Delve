/**
 * Re-indent JSON without parsing the values, so 64-bit ids and 1.0 survive
 * exactly as the server sent them. Returns null if it isn't JSON.
 */
export function formatJson(src: string): string | null {
  try {
    JSON.parse(src);
  } catch {
    return null;
  }
  const out: string[] = [];
  const pad = (n: number) => "\n" + "  ".repeat(n);
  let depth = 0;
  let i = 0;
  const ws = (c: string) => c === " " || c === "\n" || c === "\r" || c === "\t";
  while (i < src.length) {
    const c = src[i];
    if (ws(c)) i++;
    else if (c === '"') {
      let j = i + 1;
      while (src[j] !== '"') j += src[j] === "\\" ? 2 : 1;
      out.push(src.slice(i, j + 1));
      i = j + 1;
    } else if (c === "{" || c === "[") {
      let j = i + 1;
      while (ws(src[j])) j++;
      if (src[j] === "}" || src[j] === "]") {
        out.push(c, src[j]);
        i = j + 1;
      } else {
        out.push(c, pad(++depth));
        i++;
      }
    } else if (c === "}" || c === "]") {
      out.push(pad(--depth), c);
      i++;
    } else if (c === ",") {
      out.push(",", pad(depth));
      i++;
    } else if (c === ":") {
      out.push(": ");
      i++;
    } else {
      let j = i;
      while (j < src.length && !ws(src[j]) && !",]}".includes(src[j])) j++;
      out.push(src.slice(i, j));
      i = j;
    }
  }
  return out.join("");
}

export function bytes(n: number) {
  if (n < 1000) return `${n} B`;
  if (n < 1e6) return `${(n / 1e3).toFixed(1)} KB`;
  return `${(n / 1e6).toFixed(1)} MB`;
}

export const ms = (n: number) => (n < 1000 ? `${Math.max(1, Math.round(n))} ms` : `${(n / 1000).toFixed(2)} s`);

export function ago(at: number, now = Date.now()) {
  const m = Math.floor((now - at) / 60e3);
  if (m < 1) return "just now";
  if (m < 60) return `${m}m ago`;
  if (m < 48 * 60) return m < 24 * 60 ? `${Math.floor(m / 60)}h ago` : "yesterday";
  return `${Math.floor(m / 1440)} days ago`;
}

/** Releases are called 1.1, not 1.1.0. */
export const shortVersion = (v: string) => v.replace(/^(\d+\.\d+)\.0$/, "$1");
