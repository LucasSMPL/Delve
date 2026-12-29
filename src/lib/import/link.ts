import { backend } from "../backend";
import { importTexts, type Imported } from "./index";

/** One address and nothing else. The scheme may be left out if there's a path. */
export const looksLikeLink = (s: string) => /^\s*(https?:\/\/\S+|(localhost|[\w-]+(\.[\w-]+)+)(:\d+)?\/\S*)\s*$/i.test(s);

export function linkUrl(s: string): string {
  const url = s.trim();
  const full = /^https?:\/\//i.test(url) ? url : `${/^(localhost|127\.)/i.test(url) ? "http" : "https"}://${url}`;
  // GitHub's page about a file, rather than the file.
  return full.replace(/^https:\/\/github\.com\/([^/]+\/[^/]+)\/blob\//i, "https://raw.githubusercontent.com/$1/");
}

/** A bare token is sent as a bearer token. "X-API-Key: abc" is sent as that header. */
export function tokenHeader(s: string): [string, string] | null {
  const token = s.trim();
  if (!token) return null;
  const named = /^([\w-]+):\s*(.+)$/.exec(token);
  if (named) return [named[1], named[2]];
  return ["Authorization", /^(bearer|basic|token)\s/i.test(token) ? token : `Bearer ${token}`];
}

export class NeedsToken extends Error {}

export async function importLink(link: string, token: string, verifyTls: boolean): Promise<Imported> {
  const header = tokenHeader(token);
  const r = await backend.fetchFile(linkUrl(link), header, verifyTls).catch((e) => {
    throw new Error(e?.title ? `${e.title}.` : "That link couldn't be opened.");
  });
  if (r.status === 401 || r.status === 403) throw new NeedsToken(header ? "That token wasn't accepted." : "");
  if (r.status === 404) throw new Error("There's nothing at that link (404).");
  if (r.status >= 300 && r.status < 400) throw new Error("That link moves to another site, so your token wasn't sent on. Paste the final address instead.");
  if (r.status >= 400) throw new Error(`The server answered with an error (${r.status}).`);
  if (/^\s*<(!doctype html|html)/i.test(r.text)) throw new Error("That's a web page, not an API spec. Look for a link to the OpenAPI file itself, often openapi.json.");
  // A file hosted on GitHub says nothing about where the API lives.
  return importTexts([r.text], /^https:\/\/(raw|gist)\.githubusercontent\.com\//.test(r.url) ? undefined : r.url);
}
