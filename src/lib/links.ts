import { emptyReq, type Req } from "./types";
import { fullUrl, parseQuery, withUrl } from "./url";

/** Links as they appear in a response. JSON may write / as \/ and & as \u0026. */
export const LINK = /https?:(?:\\?\/){2}(?:[^\s"'<>\\`]|\\\/|\\u[0-9a-f]{4})+/gi;

/** The address a piece of matched text stands for. */
export function cleanLink(found: string): string {
  let url = found.replace(/\\\//g, "/").replace(/\\u([0-9a-f]{4})/gi, (_, h) => String.fromCharCode(parseInt(h, 16))).replace(/&amp;/g, "&");
  // Optional parts of a URL template, such as GitHub's /commits{/sha}. {id} has to be filled in, so it stays.
  url = url.replace(/\{[/?&#;.][^}]*\}/g, "");
  // Punctuation of the sentence around it.
  for (;;) {
    const last = url.slice(-1);
    if (/[.,;:!?*]/.test(last) || (last === ")" && !url.includes("(")) || (last === "]" && !url.includes("["))) url = url.slice(0, -1);
    else return url;
  }
}

/** The link at an offset in a line of text. */
export function linkAt(text: string, at: number): string | null {
  for (const m of text.matchAll(LINK)) if (m.index <= at && at <= m.index + m[0].length) return cleanLink(m[0]);
  return null;
}

const origin = (url: string) => {
  try {
    return new URL(fullUrl(url)).origin;
  } catch {
    return null;
  }
};

/** A GET for a link found in a response. Credentials and headers only go along to the server they were already meant for. */
export function followLink(from: Req, link: string): Req {
  const req = withUrl(emptyReq(), link);
  const home = origin(from.url);
  if (!home || origin(link) !== home) return req;
  const { auth } = from;
  // Next-page links often repeat the key already.
  const has = auth.type === "apikey" && auth.in === "query" && parseQuery(link).some((p) => p.name === auth.key.trim());
  return {
    ...req,
    headers: from.headers.filter((h) => h.on && !/^(content-|host$)/i.test(h.name.trim())).map((h) => ({ ...h })),
    auth: has ? req.auth : { ...auth },
  };
}
