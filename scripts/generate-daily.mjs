import { readFile, writeFile, mkdir } from "node:fs/promises";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

loadEnv();

const rootDir = process.cwd();
const dataDir = resolve(rootDir, process.env.DATA_DIR || "data");
const date = getLocalDate();
const dailyDir = join(dataDir, "daily", date);

const rawNews = await readJson(join(dataDir, "raw/latest-raw-news.json"), { items: [] });
const topics = await readJson(join(dataDir, "topics.json"), []);
const tracking = await readJson(join(dataDir, "tracking.json"), {});
const feedback = await readJson(join(dataDir, "feedback.json"), []);

await mkdir(dailyDir, { recursive: true });

const relevantNews = selectLikelyRelevant(rawNews.items || [], topics);
const generated = process.env.MINIMAX_API_KEY
  ? await generateWithMiniMax({ rawNews, relevantNews, topics, tracking, feedback, date })
  : generateFallback({ relevantNews, topics, date });

await writeFile(join(dailyDir, "brief.md"), generated.brief, "utf8");
await writeFile(join(dailyDir, "podcast_script.md"), generated.podcastScript, "utf8");
await writeFile(join(dailyDir, "sources.json"), `${JSON.stringify(generated.sources, null, 2)}\n`, "utf8");

const audioFile = "audio.mp3";
if (process.env.MINIMAX_API_KEY) {
  try {
    const audio = await synthesizeSpeech(generated.podcastScript);
    await writeFile(join(dailyDir, audioFile), audio);
  } catch (error) {
    console.error(`TTS failed: ${error.message}`);
  }
}

await writeFile(
  join(dailyDir, "index.json"),
  `${JSON.stringify(
    {
      date,
      title: generated.title,
      summary: generated.summary,
      brief: generated.brief,
      podcastScript: generated.podcastScript,
      audioFile: existsSync(join(dailyDir, audioFile)) ? audioFile : "",
      sources: generated.sources,
      createdAt: new Date().toISOString()
    },
    null,
    2
  )}\n`,
  "utf8"
);

await writeFile(join(dataDir, "tracking.json"), `${JSON.stringify(generated.tracking || tracking, null, 2)}\n`, "utf8");

console.log(`Generated daily podcast for ${date}`);

async function generateWithMiniMax(context) {
  const prompt = buildPrompt(context);
  const content = await chatCompletion(prompt);
  const parsed = parseJsonFromText(content);

  return {
    title: parsed.title || `${context.date} Daily Podcast`,
    summary: parsed.summary || "",
    brief: parsed.brief || "",
    podcastScript: parsed.podcastScript || parsed.podcast_script || "",
    sources: normalizeSources(parsed.sources || context.relevantNews.slice(0, 12)),
    tracking: parsed.tracking || context.tracking
  };
}

async function chatCompletion(prompt) {
  const baseUrl = process.env.MINIMAX_BASE_URL || "https://api.minimaxi.com/v1";
  const chatPath = process.env.MINIMAX_CHAT_PATH || "/chat/completions";
  const url = `${baseUrl.replace(/\/$/, "")}${chatPath}`;
  const response = await fetch(url, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${process.env.MINIMAX_API_KEY}`
    },
    body: JSON.stringify({
      model: process.env.MINIMAX_TEXT_MODEL || "MiniMax-M2.7",
      messages: [
        {
          role: "system",
          content: "你是一个严谨的中文每日新闻播客编辑。只根据给定材料写作，不编造来源。"
        },
        {
          role: "user",
          content: prompt
        }
      ],
      temperature: 0.4
    })
  });

  if (!response.ok) {
    const text = await response.text();
    throw new Error(`MiniMax chat failed ${response.status}: ${text}`);
  }

  const data = await response.json();
  return data.choices?.[0]?.message?.content || data.reply || data.output_text || "";
}

async function synthesizeSpeech(text) {
  const baseUrl = process.env.MINIMAX_BASE_URL || "https://api.minimaxi.com/v1";
  const groupId = process.env.MINIMAX_GROUP_ID;
  const url = new URL(`${baseUrl.replace(/\/$/, "")}/t2a_v2`);
  if (groupId) url.searchParams.set("GroupId", groupId);

  const response = await fetch(url, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${process.env.MINIMAX_API_KEY}`
    },
    body: JSON.stringify({
      model: process.env.MINIMAX_TTS_MODEL || "speech-2.8-hd",
      text: trimForTts(text),
      stream: false,
      voice_setting: {
        voice_id: process.env.MINIMAX_VOICE_ID || "male-qn-qingse",
        speed: 1,
        vol: 1,
        pitch: 0
      },
      audio_setting: {
        sample_rate: 32000,
        bitrate: 128000,
        format: "mp3",
        channel: 1
      }
    })
  });

  if (!response.ok) {
    const body = await response.text();
    throw new Error(`MiniMax TTS failed ${response.status}: ${body}`);
  }

  const contentType = response.headers.get("content-type") || "";
  if (contentType.includes("audio/")) return Buffer.from(await response.arrayBuffer());

  const data = await response.json();
  const audio = data.data?.audio || data.audio || data.audio_file || "";
  if (!audio) throw new Error("MiniMax TTS response did not include audio data");

  if (/^[0-9a-f]+$/i.test(audio)) return Buffer.from(audio, "hex");
  return Buffer.from(audio, "base64");
}

function buildPrompt({ rawNews, relevantNews, topics, tracking, feedback, date }) {
  return `
今天日期：${date}

你的任务：
1. 根据“关注话题”和“新闻材料”，生成一份中文 DAILY PODCAST。
2. 输出必须是 JSON，不要 Markdown 包裹。
3. 文字版要简单易懂，适合快速阅读。
4. 播客稿要像一个人在早上自然讲给我听，可以有轻微停顿标记 <#0.8#>。
5. 对长期跟踪话题说明：昨天或之前的状态、今天的新变化、是否还值得继续跟踪。
6. 不要编造没有出现在材料里的事实。来源只能使用 newsMaterials 里的链接。

输出 JSON 结构：
{
  "title": "标题",
  "summary": "100字以内摘要",
  "brief": "文字版，按话题分段",
  "podcastScript": "播客口播稿",
  "sources": [{"title": "来源标题", "url": "链接", "source": "媒体"}],
  "tracking": {}
}

关注话题：
${JSON.stringify(topics, null, 2)}

已有长期跟踪状态：
${JSON.stringify(tracking, null, 2)}

最近反馈：
${JSON.stringify(feedback.slice(-20), null, 2)}

新闻材料生成时间：
${rawNews.generatedAt || ""}

新闻材料：
${JSON.stringify(relevantNews.slice(0, 80), null, 2)}
`.trim();
}

function generateFallback({ relevantNews, topics, date }) {
  const topItems = relevantNews.slice(0, 12);
  const brief = [
    `# ${date} Daily Brief`,
    "",
    "当前还没有配置 MiniMax API Key，所以这是一份由抓取结果生成的占位简报。",
    "",
    ...topItems.map((item, index) => `${index + 1}. ${item.title}\n来源：${item.source}\n链接：${item.url}`)
  ].join("\n");

  return {
    title: `${date} Daily Podcast`,
    summary: `已抓取 ${topItems.length} 条可能相关的新闻，等待 MiniMax 生成正式版本。`,
    brief,
    podcastScript: `今天的新闻已经抓取完成，但服务器还没有配置 MiniMax API Key，所以暂时不能生成自然语音版。`,
    sources: normalizeSources(topItems),
    tracking: Object.fromEntries(topics.map((topic) => [topic.id, { status: topic.status, lastUpdated: date }]))
  };
}

function selectLikelyRelevant(items, topics) {
  const activeTopics = topics.filter((topic) => topic.status !== "paused");
  const keywords = activeTopics
    .flatMap((topic) => `${topic.title} ${topic.description}`.split(/[\s,，。；;、]+/))
    .map((word) => word.trim().toLowerCase())
    .filter((word) => word.length >= 2);

  if (!keywords.length) return items;

  const scored = items.map((item) => {
    const text = `${item.title} ${item.summary} ${item.source}`.toLowerCase();
    const score = keywords.reduce((total, keyword) => total + (text.includes(keyword) ? 1 : 0), 0);
    return { item, score };
  });

  const matched = scored.filter((entry) => entry.score > 0).sort((a, b) => b.score - a.score).map((entry) => entry.item);
  return matched.length ? matched : items.slice(0, 60);
}

function normalizeSources(items) {
  return items
    .filter((item) => item.url)
    .map((item) => ({
      title: item.title || item.url,
      url: item.url,
      source: item.source || item.sourceName || ""
    }));
}

function parseJsonFromText(text) {
  const trimmed = String(text || "").trim();
  try {
    return JSON.parse(trimmed);
  } catch {
    const match = trimmed.match(/\{[\s\S]*\}/);
    if (!match) throw new Error("MiniMax response did not contain JSON");
    return JSON.parse(match[0]);
  }
}

async function readJson(filePath, fallback) {
  if (!existsSync(filePath)) return fallback;
  return JSON.parse(await readFile(filePath, "utf8"));
}

function trimForTts(text) {
  const limit = Number(process.env.TTS_TEXT_LIMIT || 2800);
  return String(text || "").slice(0, limit);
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
  const text = readFileSync(envPath, "utf8");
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
