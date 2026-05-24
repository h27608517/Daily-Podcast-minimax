import { readFile, writeFile, mkdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join } from "node:path";

const rootDir = process.cwd();
const configPath = existsSync(join(rootDir, "config/news-sources.json"))
  ? join(rootDir, "config/news-sources.json")
  : join(rootDir, "config/news-sources.example.json");
const dataDir = join(rootDir, "data");

const config = JSON.parse(await readFile(configPath, "utf8"));
const lookbackMs = Number(config.lookbackHours || 36) * 60 * 60 * 1000;
const cutoff = Date.now() - lookbackMs;
const maxItemsPerSource = Number(config.maxItemsPerSource || 20);

const allItems = [];

for (const source of config.sources || []) {
  if (source.type !== "rss") continue;
  try {
    const response = await fetch(source.url, {
      headers: {
        "user-agent": "DailyPodcastBot/0.1 (+personal use)"
      }
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const xml = await response.text();
    const items = parseFeed(xml)
      .map((item) => ({
        ...item,
        source: source.name,
        sourceUrl: source.url
      }))
      .filter((item) => {
        if (!item.publishedAt) return true;
        return new Date(item.publishedAt).getTime() >= cutoff;
      })
      .slice(0, maxItemsPerSource);
    allItems.push(...items);
    console.log(`Fetched ${items.length} items from ${source.name}`);
  } catch (error) {
    console.error(`Failed to fetch ${source.name}: ${error.message}`);
  }
}

const deduped = dedupe(allItems);
const payload = {
  generatedAt: new Date().toISOString(),
  itemCount: deduped.length,
  items: deduped
};

await mkdir(join(dataDir, "raw"), { recursive: true });
await writeFile(join(dataDir, "raw/latest-raw-news.json"), `${JSON.stringify(payload, null, 2)}\n`, "utf8");
console.log(`Wrote ${payload.itemCount} news items to data/raw/latest-raw-news.json`);

function parseFeed(xml) {
  if (xml.includes("<entry")) return parseAtom(xml);
  return parseRss(xml);
}

function parseRss(xml) {
  return blocks(xml, "item").map((block) => ({
    title: text(block, "title"),
    url: text(block, "link") || attr(block, "guid", "href"),
    summary: stripHtml(text(block, "description") || text(block, "content:encoded")),
    publishedAt: normalizeDate(text(block, "pubDate") || text(block, "dc:date"))
  })).filter((item) => item.title && item.url);
}

function parseAtom(xml) {
  return blocks(xml, "entry").map((block) => ({
    title: text(block, "title"),
    url: attr(block, "link", "href") || text(block, "id"),
    summary: stripHtml(text(block, "summary") || text(block, "content")),
    publishedAt: normalizeDate(text(block, "updated") || text(block, "published"))
  })).filter((item) => item.title && item.url);
}

function blocks(xml, tag) {
  const matches = [];
  const pattern = new RegExp(`<${tag}\\b[\\s\\S]*?<\\/${tag}>`, "gi");
  for (const match of xml.matchAll(pattern)) matches.push(match[0]);
  return matches;
}

function text(block, tag) {
  const pattern = new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)<\\/${tag}>`, "i");
  const match = block.match(pattern);
  return match ? decodeXml(match[1].replace(/^<!\[CDATA\[|\]\]>$/g, "").trim()) : "";
}

function attr(block, tag, name) {
  const pattern = new RegExp(`<${tag}\\b[^>]*\\s${name}=["']([^"']+)["'][^>]*>`, "i");
  const match = block.match(pattern);
  return match ? decodeXml(match[1]) : "";
}

function stripHtml(value) {
  return decodeXml(String(value || "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim());
}

function decodeXml(value) {
  return String(value || "")
    .replaceAll("&amp;", "&")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&#39;", "'")
    .replace(/&#(\d+);/g, (_, code) => String.fromCharCode(Number(code)));
}

function normalizeDate(value) {
  if (!value) return "";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "" : date.toISOString();
}

function dedupe(items) {
  const seen = new Set();
  const result = [];
  for (const item of items) {
    const key = canonicalUrl(item.url) || item.title.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(item);
  }
  return result.sort((a, b) => String(b.publishedAt).localeCompare(String(a.publishedAt)));
}

function canonicalUrl(value) {
  try {
    const url = new URL(value);
    url.hash = "";
    for (const key of [...url.searchParams.keys()]) {
      if (/^(utm_|fbclid|gclid)/i.test(key)) url.searchParams.delete(key);
    }
    return url.toString();
  } catch {
    return value;
  }
}
