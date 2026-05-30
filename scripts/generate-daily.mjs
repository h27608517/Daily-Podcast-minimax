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

let audioFiles = [];
if (process.env.MINIMAX_API_KEY) {
  try {
    audioFiles = await synthesizeSpeechSegments(generated.podcastScript);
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
      audioFile: audioFiles[0] || "",
      audioFiles,
      items: generated.items,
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
  let parsed;
  try {
    parsed = parseJsonFromText(content);
  } catch (error) {
    console.warn(`MiniMax returned invalid JSON, attempting repair: ${error.message}`);
    parsed = parseJsonFromText(await repairJsonWithMiniMax(content));
  }

  const sources = normalizeSources(parsed.sources || context.relevantNews.slice(0, 12));
  const items = normalizeItems(parsed.items || parsed.newsItems || [], sources, context.relevantNews);

  return {
    title: parsed.title || `${context.date} Daily Podcast`,
    summary: parsed.summary || "",
    brief: parsed.brief || "",
    podcastScript: parsed.podcastScript || parsed.podcast_script || "",
    items,
    sources,
    tracking: parsed.tracking || context.tracking
  };
}

async function repairJsonWithMiniMax(content) {
  return chatCompletion(`
下面这段文本本来应该是 JSON，但里面可能有未转义的引号、尾逗号或 Markdown 包裹。
请只返回修复后的合法 JSON，保留原始字段和内容，不要解释，不要添加 Markdown。

${content}
`.trim());
}

async function chatCompletion(prompt) {
  const baseUrl = process.env.MINIMAX_BASE_URL || "https://api.minimaxi.com/v1";
  const chatPath = process.env.MINIMAX_CHAT_PATH || "/chat/completions";
  const url = `${baseUrl.replace(/\/$/, "")}${chatPath}`;
  const body = {
    model: process.env.MINIMAX_TEXT_MODEL || "MiniMax-M2.7",
    messages: [
      {
        role: "system",
        content: "你是一个严谨的中文每日新闻播客编辑。只根据给定材料写作，不编造来源。输出必须是严格合法 JSON，字符串内部的英文双引号必须转义。"
      },
      {
        role: "user",
        content: prompt
      }
    ],
    temperature: 0.2
  };

  if (process.env.MINIMAX_RESPONSE_FORMAT === "json_object") {
    body.response_format = {
      type: "json_object"
    };
  }

  const response = await fetch(url, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${process.env.MINIMAX_API_KEY}`
    },
    body: JSON.stringify(body)
  });

  if (!response.ok) {
    const text = await response.text();
    throw new Error(`MiniMax chat failed ${response.status}: ${text}`);
  }

  const data = await response.json();
  return data.choices?.[0]?.message?.content || data.reply || data.output_text || "";
}

async function synthesizeSpeechSegments(text) {
  const chunks = splitForTts(text);
  const files = [];
  for (let index = 0; index < chunks.length; index += 1) {
    const fileName = chunks.length === 1 ? "audio.mp3" : `audio-${String(index + 1).padStart(2, "0")}.mp3`;
    const audio = await synthesizeSpeech(chunks[index]);
    await writeFile(join(dailyDir, fileName), audio);
    files.push(fileName);
  }
  return files;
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
      text,
      stream: false,
      voice_setting: {
        voice_id: process.env.MINIMAX_VOICE_ID || "male-qn-qingse",
        speed: Number(process.env.MINIMAX_VOICE_SPEED || 1),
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
  const audio = data.data?.audio || data.data?.audio_file || data.data?.audio_url || data.audio || data.audio_file || data.audio_url || "";
  if (!audio) throw new Error("MiniMax TTS response did not include audio data");

  if (/^https?:\/\//i.test(audio)) {
    const audioResponse = await fetch(audio);
    if (!audioResponse.ok) throw new Error(`MiniMax TTS audio download failed ${audioResponse.status}`);
    return Buffer.from(await audioResponse.arrayBuffer());
  }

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
5. 播客稿需要完整覆盖主要新闻，目标是 8 到 12 分钟，不要只写摘要。
6. 对长期跟踪话题说明：昨天或之前的状态、今天的新变化、是否还值得继续跟踪。
7. 不要编造没有出现在材料里的事实。来源只能使用新闻材料里的链接。

输出 JSON 结构：
{
  "title": "标题",
  "summary": "100字以内摘要",
  "brief": "文字版，按话题分段",
  "podcastScript": "完整播客口播稿",
  "items": [
    {
      "id": "短英文或拼音id",
      "title": "新闻标题",
      "summary": "2-3句话解释这条新闻",
      "topic": "AI/商业/金融市场/科技/加密货币/台湾/中国/游戏/其他",
      "whyItMatters": "为什么值得关注",
      "sourceName": "媒体",
      "sourceUrl": "来源链接"
    }
  ],
  "sources": [{"title": "来源标题", "url": "链接", "source": "媒体"}],
  "tracking": {}
}

关注话题：
${JSON.stringify(topics, null, 2)}

已有长期跟踪状态：
${JSON.stringify(tracking, null, 2)}

最近反馈：
${JSON.stringify(feedback.slice(-40), null, 2)}

新闻材料生成时间：
${rawNews.generatedAt || ""}

新闻材料：
${JSON.stringify(relevantNews.slice(0, 100), null, 2)}
`.trim();
}

function generateFallback({ relevantNews, topics, date }) {
  const topItems = relevantNews.slice(0, 12);
  const items = topItems.map((item, index) => ({
    id: slugify(item.title || `news-${index + 1}`),
    title: item.title || `News ${index + 1}`,
    summary: item.summary || "",
    topic: "其他",
    whyItMatters: "等待 MiniMax 配置后生成分析。",
    sourceName: item.source || "",
    sourceUrl: item.url || ""
  }));
  const brief = [
    `# ${date} Daily Brief`,
    "",
    "当前还没有配置 MiniMax API Key，所以这是一份由抓取结果生成的占位简报。",
    "",
    ...items.map((item, index) => `${index + 1}. ${item.title}\n来源：${item.sourceName}\n链接：${item.sourceUrl}`)
  ].join("\n");

  return {
    title: `${date} Daily Podcast`,
    summary: `已抓取 ${topItems.length} 条可能相关的新闻，等待 MiniMax 生成正式版本。`,
    brief,
    podcastScript: "今天的新闻已经抓取完成，但服务器还没有配置 MiniMax API Key，所以暂时不能生成自然语音版。",
    items,
    sources: normalizeSources(topItems),
    tracking: Object.fromEntries(topics.map((topic) => [topic.id, { status: topic.status, lastUpdated: date }]))
  };
}

function splitForTts(text) {
  const limit = Number(process.env.TTS_TEXT_LIMIT || process.env.MINIMAX_TTS_CHARS_PER_SEGMENT || 2500);
  const normalized = String(text || "").replace(/\r\n/g, "\n").trim();
  if (!normalized) return [];
  const paragraphs = normalized.split(/\n{2,}/).filter(Boolean);
  const chunks = [];
  let current = "";

  for (const paragraph of paragraphs) {
    if ((current + "\n\n" + paragraph).trim().length <= limit) {
      current = (current ? `${current}\n\n` : "") + paragraph;
      continue;
    }

    if (current) chunks.push(current);
    current = "";

    for (const sentence of splitSentences(paragraph)) {
      if ((current + sentence).length <= limit) {
        current += sentence;
      } else {
        if (current) chunks.push(current);
        current = sentence;
      }
    }
  }

  if (current) chunks.push(current);
  return chunks;
}

function splitSentences(text) {
  const parts = String(text).match(/[^。！？!?]+[。！？!?]?/g) || [text];
  return parts.map((part) => part.trim()).filter(Boolean);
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
  return matched.length ? matched : items.slice(0, 80);
}

function normalizeItems(items, sources, relevantNews) {
  const sourceLookup = new Map(sources.map((source) => [source.url, source]));
  const normalized = items
    .filter((item) => item && item.title)
    .map((item, index) => {
      const sourceUrl = item.sourceUrl || item.url || item.link || "";
      const source = sourceLookup.get(sourceUrl);
      return {
        id: slugify(item.id || item.title || `item-${index + 1}`),
        title: item.title,
        summary: item.summary || "",
        topic: item.topic || "其他",
        whyItMatters: item.whyItMatters || item.why_it_matters || "",
        sourceName: item.sourceName || item.source || source?.source || "",
        sourceUrl
      };
    });

  if (normalized.length) return normalized.slice(0, 20);

  return relevantNews.slice(0, 12).map((item, index) => ({
    id: slugify(item.title || `news-${index + 1}`),
    title: item.title || `News ${index + 1}`,
    summary: item.summary || "",
    topic: "其他",
    whyItMatters: "",
    sourceName: item.source || "",
    sourceUrl: item.url || ""
  }));
}

function normalizeSources(items) {
  return items
    .filter((item) => item.url || item.sourceUrl)
    .map((item) => ({
      title: item.title || item.url || item.sourceUrl,
      url: item.url || item.sourceUrl,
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

function slugify(value) {
  return String(value || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fa5]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 80) || `item-${Date.now()}`;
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
