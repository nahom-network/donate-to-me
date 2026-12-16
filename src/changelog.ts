import rawChangelog from "../CHANGELOG.md";
import { escapeHtml } from "./util";

export type ChangelogEntry = {
  version: string;
  date: string | null;
  /** Original markdown body of this release, without the `##` header. */
  markdown: string;
  /** Telegram-safe HTML announcement for this release. */
  html: string;
  /** Plain-text preview for the dashboard. */
  preview: string;
};

export type ChangelogPreview = {
  version: string;
  date: string | null;
  preview: string;
  characters: number;
};

type RawEntry = {
  version: string;
  date: string | null;
  lines: string[];
};

function parseRawChangelog(raw: string): RawEntry[] {
  const lines = raw.replace(/\r\n/g, "\n").split("\n");
  const entries: RawEntry[] = [];
  let current: RawEntry | null = null;

  for (const line of lines) {
    if (/^##\s+/.test(line)) {
      if (current) entries.push(current);
      const header = line.replace(/^##\s+/, "").trim();
      const bracketed = /^\[([^\]]+)\](?:\s*-\s*(.+))?$/.exec(header);
      if (bracketed) {
        current = {
          version: bracketed[1].trim(),
          date: bracketed[2]?.trim() || null,
          lines: [],
        };
      } else {
        const [version, ...rest] = header.split(/\s+/);
        current = {
          version: version || header,
          date: rest.join(" ").replace(/^-\s*/, "").trim() || null,
          lines: [],
        };
      }
    } else if (current) {
      current.lines.push(line);
    }
  }
  if (current) entries.push(current);
  return entries;
}

function inlineMarkdown(text: string): string {
  let value = escapeHtml(text);
  value = value.replace(/`([^`]+)`/g, "<code>$1</code>");
  value = value.replace(/\*\*([^*]+)\*\*/g, "<b>$1</b>");
  value = value.replace(
    /\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g,
    '<a href="$2">$1</a>',
  );
  return value;
}

function renderTelegramHtml(raw: RawEntry): string {
  const out: string[] = [];
  let inCode = false;
  let codeLines: string[] = [];

  for (const line of raw.lines) {
    if (/^```/.test(line.trim())) {
      if (inCode) {
        out.push(`<pre>${escapeHtml(codeLines.join("\n"))}</pre>`);
        codeLines = [];
        inCode = false;
      } else {
        inCode = true;
      }
      continue;
    }
    if (inCode) {
      codeLines.push(line);
      continue;
    }

    const trimmed = line.trim();
    if (!trimmed) {
      if (out.length && out[out.length - 1] !== "") out.push("");
      continue;
    }
    if (/^###\s+/.test(trimmed)) {
      out.push(`<b>${inlineMarkdown(trimmed.replace(/^###\s+/, ""))}</b>`);
      continue;
    }
    if (/^[-*]\s+/.test(trimmed)) {
      const indent = (line.match(/^\s*/)?.[0].length ?? 0) >= 2 ? "  " : "";
      out.push(
        `${indent}• ${inlineMarkdown(trimmed.replace(/^[-*]\s+/, ""))}`,
      );
      continue;
    }
    out.push(inlineMarkdown(trimmed));
  }
  if (inCode && codeLines.length) {
    out.push(`<pre>${escapeHtml(codeLines.join("\n"))}</pre>`);
  }

  const header = [
    `<b>What’s new in Donate to Me${raw.version ? ` — v${escapeHtml(raw.version)}` : ""}</b>`,
  ];
  if (raw.date) header.push(`<i>${escapeHtml(raw.date)}</i>`);
  header.push("");
  return [...header, ...out]
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function plainPreview(markdown: string): string {
  return markdown
    .replace(/^###\s+/gm, "")
    .replace(/^[-*]\s+/gm, "• ")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, "$1")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

let cachedEntries: ChangelogEntry[] | null = null;

export function getChangelogEntries(): ChangelogEntry[] {
  if (cachedEntries) return cachedEntries;
  cachedEntries = parseRawChangelog(rawChangelog).map((raw) => {
    const markdown = raw.lines.join("\n").trim();
    const html = renderTelegramHtml(raw);
    return {
      version: raw.version,
      date: raw.date,
      markdown,
      html,
      preview: plainPreview(markdown).slice(0, 900),
    };
  });
  return cachedEntries;
}

export function getChangelogPreviews(): ChangelogPreview[] {
  return getChangelogEntries().map((entry) => ({
    version: entry.version,
    date: entry.date,
    preview: entry.preview,
    characters: entry.html.length,
  }));
}

export function findChangelogEntry(
  version: string,
): ChangelogEntry | undefined {
  const normalized = version.trim().replace(/^v/i, "");
  return getChangelogEntries().find((entry) => entry.version === normalized);
}
