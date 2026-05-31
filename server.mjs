import { createServer } from "node:http";
import { readFile, writeFile, mkdir, readdir, stat } from "node:fs/promises";
import { existsSync, createReadStream, readFileSync } from "node:fs";
import { extname, join, normalize, resolve } from "node:path";
import { spawn } from "node:child_process";

loadEnv();

const rootDir = process.cwd();
const publicDir = resolve(rootDir, "public");
const dataDir = resolve(rootDir, process.env.DATA_DIR || "data");
const port = Number(process.env.PORT || 3000);
const appToken = process.env.APP_TOKEN || "";

await ensureDataFiles();

const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);

    if (url.pathname.startsWith("/api/")) {
      await handleApi(req, res, url);
      return;
    }

    if (url.pathname.startsWith("/daily/")) {
      await serveDailyFile(res, url);
      return;
    }

    await serveStatic(req, res, url);
  } catch (error) {
    const status = error.statusCode || 500;
    sendJson(res, status, { error: status === 401 ? "unauthorized" : "internal_error", message: error.message });
  }
});

server.listen(port, () => {
  console.log(`Daily Podcast server listening on http://localhost:${port}`);
});

async function handleApi(req, res, url) {
  if (req.method === "GET" && url.pathname === "/api/today") {
    const today = getLocalDate();
    const item = await readDaily(today);
    if (item) {
      sendJson(res, 200, item);
      return;
    }

    const latest = await readLatestDaily();
    sendJson(res, 200, latest || { date: today, ready: false });
    return;
  }

  if (req.method === "GET" && url.pathname === "/api/daily") {
    sendJson(res, 200, await listDaily());
    return;
  }

  const dailyMatch = url.pathname.match(/^\/api\/daily\/(\d{4}-\d{2}-\d{2})$/);
  if (req.method === "GET" && dailyMatch) {
    const item = await readDaily(dailyMatch[1]);
    sendJson(res, item ? 200 : 404, item || { error: "not_found" });
    return;
  }

  if (req.method === "GET" && url.pathname === "/api/topics") {
    sendJson(res, 200, await readJson("topics.json", []));
    return;
  }

  if (req.method === "PUT" && url.pathname === "/api/topics") {
    requireToken(req);
    const topics = await readBodyJson(req);
    await writeJson("topics.json", Array.isArray(topics) ? topics : []);
    sendJson(res, 200, { ok: true });
    return;
  }

  if (req.method === "GET" && url.pathname === "/api/feedback") {
    sendJson(res, 200, await readJson("feedback.json", []));
    return;
  }

  if (req.method === "POST" && url.pathname === "/api/feedback") {
    requireToken(req);
    const feedback = await readBodyJson(req);
    const list = await readJson("feedback.json", []);
    list.push({
      id: crypto.randomUUID(),
      createdAt: new Date().toISOString(),
      ...feedback
    });
    await writeJson("feedback.json", list);
    sendJson(res, 200, { ok: true });
    return;
  }

  if (req.method === "POST" && url.pathname === "/api/news-feedback") {
    requireToken(req);
    const payload = await readBodyJson(req);
    const feedback = await readJson("feedback.json", []);
    const record = {
      id: crypto.randomUUID(),
      type: "news_item",
      createdAt: new Date().toISOString(),
      date: payload.date || getLocalDate(),
      action: payload.action,
      item: payload.item || {}
    };
    feedback.push(record);
    await writeJson("feedback.json", feedback);

    let savedTopic = null;
    if (payload.action === "interested" || payload.action === "deep_dive") {
      const topics = await readJson("topics.json", []);
      const { topics: updated, topic } = upsertTopicFromNewsItem(topics, record);
      await writeJson("topics.json", updated);
      savedTopic = topic;
    }

    sendJson(res, 200, { ok: true, feedback: record, topic: savedTopic });
    return;
  }

  if (req.method === "POST" && url.pathname === "/api/generate-now") {
    requireToken(req);
    runGenerate();
    sendJson(res, 202, { ok: true, message: "generation_started" });
    return;
  }

  sendJson(res, 404, { error: "not_found" });
}

async function serveStatic(req, res, url) {
  const requested = url.pathname === "/" ? "/index.html" : decodeURIComponent(url.pathname);
  const filePath = resolve(publicDir, `.${normalize(requested)}`);

  if (!filePath.startsWith(publicDir)) {
    sendText(res, 403, "Forbidden");
    return;
  }

  if (!existsSync(filePath)) {
    sendText(res, 404, "Not found");
    return;
  }

  const fileStat = await stat(filePath);
  if (fileStat.isDirectory()) {
    sendText(res, 404, "Not found");
    return;
  }

  res.writeHead(200, {
    "content-type": contentType(filePath),
    "cache-control": filePath.endsWith("service-worker.js") ? "no-cache" : "public, max-age=300"
  });
  createReadStream(filePath).pipe(res);
}

async function serveDailyFile(res, url) {
  const requested = decodeURIComponent(url.pathname.replace(/^\/daily\//, ""));
  const filePath = resolve(dataDir, "daily", requested);
  const dailyRoot = resolve(dataDir, "daily");

  if (!filePath.startsWith(dailyRoot) || !existsSync(filePath)) {
    sendText(res, 404, "Not found");
    return;
  }

  const fileStat = await stat(filePath);
  if (fileStat.isDirectory()) {
    sendText(res, 404, "Not found");
    return;
  }

  res.writeHead(200, {
    "content-type": contentType(filePath),
    "cache-control": "public, max-age=3600"
  });
  createReadStream(filePath).pipe(res);
}

async function readDaily(date) {
  const indexPath = join(dataDir, "daily", date, "index.json");
  if (!existsSync(indexPath)) return null;
  const item = JSON.parse(await readFile(indexPath, "utf8"));
  return {
    ready: true,
    ...item,
    audioUrl: item.audioFile ? `/daily/${date}/${item.audioFile}` : item.audioUrl,
    audioUrls: Array.isArray(item.audioFiles)
      ? item.audioFiles.map((file) => `/daily/${date}/${file}`)
      : item.audioFile
        ? [`/daily/${date}/${item.audioFile}`]
        : item.audioUrls || []
  };
}

async function readLatestDaily() {
  const days = await listDaily();
  if (!days.length) return null;
  return readDaily(days[0].date);
}

async function listDaily() {
  const dailyDir = join(dataDir, "daily");
  if (!existsSync(dailyDir)) return [];
  const names = await readdir(dailyDir);
  const items = [];
  for (const name of names) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(name)) continue;
    const item = await readDaily(name);
    if (item) items.push({ date: name, title: item.title || name, ready: true });
  }
  return items.sort((a, b) => b.date.localeCompare(a.date));
}

function runGenerate() {
  const child = spawn(process.execPath, ["scripts/generate-daily.mjs"], {
    cwd: rootDir,
    env: process.env,
    stdio: "inherit",
    detached: true
  });
  child.unref();
}

function upsertTopicFromNewsItem(topics, record) {
  const item = record.item || {};
  const sourceUrl = item.sourceUrl || item.url || "";
  const existing = topics.find((topic) => topic.sourceUrl === sourceUrl || normalizeTitle(topic.title) === normalizeTitle(item.title));
  const priority = record.action === "deep_dive" ? "high" : "medium";
  const followUp = record.action === "deep_dive" ? "想深度了解" : "感兴趣，继续跟踪";
  const description = [
    `${followUp}：${item.summary || item.title || ""}`,
    item.whyItMatters ? `值得关注：${item.whyItMatters}` : "",
    sourceUrl ? `来源：${sourceUrl}` : ""
  ].filter(Boolean).join("\n");

  if (existing) {
    existing.status = "tracking";
    existing.priority = priority === "high" ? "high" : existing.priority || priority;
    existing.description = mergeDescription(existing.description, description);
    existing.updatedAt = new Date().toISOString();
    return { topics, topic: existing };
  }

  const topic = {
    id: `news-${slugify(item.title || record.id)}`,
    title: item.title || "未命名新闻话题",
    description,
    priority,
    status: "tracking",
    sourceUrl,
    createdFrom: "news-feedback",
    createdAt: new Date().toISOString()
  };
  topics.push(topic);
  return { topics, topic };
}

function mergeDescription(current, addition) {
  if (!current) return addition;
  if (!addition || current.includes(addition)) return current;
  return `${current}\n\n${addition}`;
}

function normalizeTitle(value) {
  return String(value || "").trim().toLowerCase();
}

function slugify(value) {
  return String(value || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fa5]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 80) || Date.now().toString();
}

async function readJson(relativePath, fallback) {
  const file = join(dataDir, relativePath);
  if (!existsSync(file)) return fallback;
  return JSON.parse(await readFile(file, "utf8"));
}

async function writeJson(relativePath, value) {
  const file = join(dataDir, relativePath);
  await mkdir(resolve(file, ".."), { recursive: true });
  await writeFile(file, `${JSON.stringify(value, null, 2)}\n`, "utf8");
}

async function readBodyJson(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  if (!chunks.length) return {};
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

function requireToken(req) {
  if (!appToken) return;
  const token = req.headers["x-app-token"];
  if (token !== appToken) {
    const error = new Error("unauthorized");
    error.statusCode = 401;
    throw error;
  }
}

function sendJson(res, status, value) {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(value));
}

function sendText(res, status, value) {
  res.writeHead(status, { "content-type": "text/plain; charset=utf-8" });
  res.end(value);
}

function contentType(filePath) {
  const types = {
    ".html": "text/html; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".webmanifest": "application/manifest+json; charset=utf-8",
    ".svg": "image/svg+xml",
    ".mp3": "audio/mpeg",
    ".md": "text/markdown; charset=utf-8"
  };
  return types[extname(filePath)] || "application/octet-stream";
}

async function ensureDataFiles() {
  await mkdir(join(dataDir, "daily"), { recursive: true });
  await mkdir(join(dataDir, "raw"), { recursive: true });
  if (!existsSync(join(dataDir, "topics.json"))) await writeJson("topics.json", []);
  if (!existsSync(join(dataDir, "feedback.json"))) await writeJson("feedback.json", []);
  if (!existsSync(join(dataDir, "tracking.json"))) await writeJson("tracking.json", {});
}

function getLocalDate() {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: process.env.PODCAST_TIMEZONE || "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).formatToParts(new Date());
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return `${values.year}-${values.month}-${values.day}`;
}

function loadEnv() {
  const envPath = resolve(process.cwd(), ".env");
  if (!existsSync(envPath)) return;
  const text = readFileSyncSafe(envPath);
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const index = trimmed.indexOf("=");
    if (index === -1) continue;
    const key = trimmed.slice(0, index).trim();
    const value = trimmed.slice(index + 1).trim();
    if (!(key in process.env)) process.env[key] = value;
  }
}

function readFileSyncSafe(filePath) {
  return existsSync(filePath) ? readFileSync(filePath, "utf8") : "";
}
