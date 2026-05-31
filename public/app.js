const state = {
  today: null,
  topics: [],
  history: [],
  feedback: [],
  audioUrls: [],
  audioIndex: 0
};

const els = {
  pageTitle: document.querySelector("#pageTitle"),
  tabs: document.querySelectorAll(".tab"),
  views: document.querySelectorAll(".view"),
  todayDate: document.querySelector("#todayDate"),
  todayTitle: document.querySelector("#todayTitle"),
  todaySummary: document.querySelector("#todaySummary"),
  audioPlayer: document.querySelector("#audioPlayer"),
  audioStatus: document.querySelector("#audioStatus"),
  newsItems: document.querySelector("#newsItems"),
  brief: document.querySelector("#brief"),
  sources: document.querySelector("#sources"),
  topicsList: document.querySelector("#topicsList"),
  saveTopicsBtn: document.querySelector("#saveTopicsBtn"),
  addTopicBtn: document.querySelector("#addTopicBtn"),
  historyList: document.querySelector("#historyList"),
  feedbackForm: document.querySelector("#feedbackForm"),
  generateBtn: document.querySelector("#generateBtn")
};

init();

async function init() {
  bindTabs();
  bindActions();
  await Promise.all([loadToday(), loadTopics(), loadHistory(), loadFeedback()]);
  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register("/service-worker.js").catch(() => {});
  }
}

function bindTabs() {
  els.tabs.forEach((tab) => {
    tab.addEventListener("click", () => {
      const name = tab.dataset.tab;
      els.tabs.forEach((item) => item.classList.toggle("active", item === tab));
      els.views.forEach((view) => view.classList.toggle("active", view.id === `${name}View`));
      els.pageTitle.textContent = tab.textContent;
    });
  });
}

function bindActions() {
  els.audioPlayer.addEventListener("ended", () => {
    if (state.audioIndex + 1 >= state.audioUrls.length) return;
    state.audioIndex += 1;
    setAudioSource(true);
  });

  els.addTopicBtn.addEventListener("click", () => {
    state.topics.push({
      id: `topic-${Date.now()}`,
      title: "",
      description: "",
      priority: "medium",
      status: "tracking"
    });
    renderTopics();
  });

  els.saveTopicsBtn.addEventListener("click", saveTopics);

  els.feedbackForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    const form = new FormData(els.feedbackForm);
    await api("/api/feedback", {
      method: "POST",
      body: {
        date: state.today?.date,
        sentiment: form.get("sentiment"),
        note: form.get("note")
      }
    });
    els.feedbackForm.reset();
    alert("已保存，明天生成时会参考这条反馈。");
  });

  els.generateBtn.addEventListener("click", async () => {
    await api("/api/generate-now", { method: "POST", body: {} });
    alert("已经开始生成，稍后刷新页面查看。");
  });
}

async function loadToday(date) {
  state.today = await api(date ? `/api/daily/${date}` : "/api/today");
  renderToday();
}

async function loadTopics() {
  state.topics = await api("/api/topics");
  renderTopics();
}

async function loadHistory() {
  state.history = await api("/api/daily");
  renderHistory();
}

async function loadFeedback() {
  state.feedback = await api("/api/feedback");
  if (state.today?.ready) renderNewsItems(state.today.items || []);
}

function renderToday() {
  const item = state.today;
  if (!item?.ready) {
    els.todayDate.textContent = item?.date || "等待生成";
    els.todayTitle.textContent = "还没有今日内容";
    els.todaySummary.textContent = "GitHub Actions 抓取新闻后，腾讯云服务器会生成文字版和音频版。";
    state.audioUrls = [];
    els.audioPlayer.removeAttribute("src");
    els.audioStatus.textContent = "";
    els.newsItems.innerHTML = `<p class="muted">暂无话题</p>`;
    els.brief.textContent = "暂无内容";
    els.sources.innerHTML = "";
    return;
  }

  els.todayDate.textContent = item.date;
  els.todayTitle.textContent = item.title || "今日简报";
  els.todaySummary.textContent = item.summary || "";
  state.audioUrls = item.audioUrls?.length ? item.audioUrls : item.audioUrl ? [item.audioUrl] : [];
  state.audioIndex = 0;
  setAudioSource(false);
  renderNewsItems(item.items || []);
  els.brief.textContent = item.brief || "暂无文字版";
  els.sources.innerHTML = (item.sources || [])
    .slice(0, 12)
    .map((source) => `
      <article class="source-item">
        <a href="${escapeAttr(source.url)}" target="_blank" rel="noreferrer">${escapeHtml(source.title || source.url)}</a>
        <p class="muted">${escapeHtml(source.source || "")}</p>
      </article>
    `)
    .join("") || `<p class="muted">暂无来源</p>`;
}

function setAudioSource(autoplay) {
  if (!state.audioUrls.length) {
    els.audioPlayer.removeAttribute("src");
    els.audioStatus.textContent = "暂无音频";
    return;
  }

  els.audioPlayer.src = state.audioUrls[state.audioIndex];
  els.audioStatus.textContent = state.audioUrls.length > 1
    ? `音频 ${state.audioIndex + 1}/${state.audioUrls.length}，本段结束后会自动播放下一段`
    : "";
  if (autoplay) els.audioPlayer.play().catch(() => {});
}

function renderNewsItems(items) {
  els.newsItems.innerHTML = items.length
    ? items.map((item, index) => {
      const saved = findSavedNewsFeedback(item);
      return `
      <article class="news-card ${saved ? "selected" : ""}" data-index="${index}">
        <div class="news-meta">${escapeHtml(item.topic || "其他")} ${item.sourceName ? `· ${escapeHtml(item.sourceName)}` : ""}</div>
        <h3>${escapeHtml(item.title || "未命名新闻")}</h3>
        <p>${escapeHtml(item.summary || "")}</p>
        ${item.whyItMatters ? `<p class="muted">为什么重要：${escapeHtml(item.whyItMatters)}</p>` : ""}
        <p class="feedback-status">${saved ? feedbackLabel(saved.action) : ""}</p>
        <div class="feedback-row">
          <button class="small-button" data-action="interested" ${saved ? "disabled" : ""}>感兴趣</button>
          <button class="small-button" data-action="deep_dive" ${saved ? "disabled" : ""}>想深度了解</button>
          <button class="small-button quiet" data-action="not_interested" ${saved ? "disabled" : ""}>不感兴趣</button>
        </div>
      </article>
    `;
    }).join("")
    : `<p class="muted">这一期还没有结构化话题，下一次生成后会出现可互动卡片。</p>`;

  els.newsItems.querySelectorAll("button[data-action]").forEach((button) => {
    button.addEventListener("click", async () => {
      const card = button.closest(".news-card");
      const newsItem = items[Number(card.dataset.index)];
      const result = await sendNewsFeedback(button.dataset.action, newsItem);
      state.feedback.push(result.feedback);
      card.classList.add("selected");
      card.querySelector(".feedback-status").textContent = feedbackLabel(button.dataset.action);
      card.querySelectorAll("button[data-action]").forEach((item) => {
        item.disabled = true;
      });
    });
  });
}

async function sendNewsFeedback(action, item) {
  const result = await api("/api/news-feedback", {
    method: "POST",
    body: {
      date: state.today?.date,
      action,
      item
    }
  });
  if (action === "interested" || action === "deep_dive") {
    await loadTopics();
    alert("已记录，并加入后续跟踪话题。明天会参考。");
  } else {
    alert("已记录，明天会减少类似内容。");
  }
  return result;
}

function findSavedNewsFeedback(item) {
  const key = feedbackItemKey(item);
  return [...state.feedback].reverse().find((record) => (
    record.type === "news_item"
    && record.date === state.today?.date
    && feedbackItemKey(record.item || {}) === key
  ));
}

function feedbackItemKey(item) {
  return item.id || item.sourceUrl || item.url || item.title || "";
}

function feedbackLabel(action) {
  const labels = {
    interested: "已记录：感兴趣，明天会继续跟踪。",
    deep_dive: "已记录：想深度了解，已加入高优先级话题。",
    not_interested: "已记录：不感兴趣，明天会减少类似内容。"
  };
  return labels[action] || "已记录";
}

function renderTopics() {
  els.topicsList.innerHTML = state.topics
    .map((topic, index) => `
      <article class="topic-card" data-index="${index}">
        <label>
          标题
          <input value="${escapeAttr(topic.title || "")}" data-field="title" />
        </label>
        <label>
          关注角度
          <textarea rows="3" data-field="description">${escapeHtml(topic.description || "")}</textarea>
        </label>
        <label>
          优先级
          <select data-field="priority">
            <option value="high" ${topic.priority === "high" ? "selected" : ""}>高</option>
            <option value="medium" ${topic.priority === "medium" ? "selected" : ""}>中</option>
            <option value="low" ${topic.priority === "low" ? "selected" : ""}>低</option>
          </select>
        </label>
        <label>
          状态
          <select data-field="status">
            <option value="tracking" ${topic.status === "tracking" ? "selected" : ""}>继续跟踪</option>
            <option value="paused" ${topic.status === "paused" ? "selected" : ""}>暂停</option>
          </select>
        </label>
      </article>
    `)
    .join("");

  els.topicsList.querySelectorAll("[data-field]").forEach((input) => {
    input.addEventListener("input", () => {
      const card = input.closest(".topic-card");
      const topic = state.topics[Number(card.dataset.index)];
      topic[input.dataset.field] = input.value;
    });
  });
}

async function saveTopics() {
  state.topics = state.topics
    .filter((topic) => topic.title.trim())
    .map((topic) => ({
      ...topic,
      id: topic.id || slugify(topic.title),
      title: topic.title.trim(),
      description: topic.description.trim()
    }));
  await api("/api/topics", { method: "PUT", body: state.topics });
  renderTopics();
  alert("话题已保存。");
}

function renderHistory() {
  els.historyList.innerHTML = state.history
    .map((item) => `
      <article class="history-item">
        <button data-date="${item.date}">${escapeHtml(item.title || item.date)}</button>
        <p class="muted">${item.date}</p>
      </article>
    `)
    .join("") || `<p class="muted">暂无历史</p>`;

  els.historyList.querySelectorAll("button[data-date]").forEach((button) => {
    button.addEventListener("click", async () => {
      await loadToday(button.dataset.date);
      document.querySelector('[data-tab="today"]').click();
    });
  });
}

async function api(path, options = {}) {
  const headers = { "content-type": "application/json" };
  if (["POST", "PUT", "PATCH", "DELETE"].includes(options.method)) {
    headers["x-app-token"] = getToken();
  }
  const response = await fetch(path, {
    method: options.method || "GET",
    headers,
    body: options.body ? JSON.stringify(options.body) : undefined
  });
  if (response.status === 401) {
    localStorage.removeItem("dailyPodcastToken");
    headers["x-app-token"] = getToken(true);
    const retry = await fetch(path, {
      method: options.method || "GET",
      headers,
      body: options.body ? JSON.stringify(options.body) : undefined
    });
    if (!retry.ok) throw new Error("请求失败");
    return retry.json();
  }
  if (!response.ok) throw new Error("请求失败");
  return response.json();
}

function getToken(force = false) {
  let token = localStorage.getItem("dailyPodcastToken");
  if (!token || force) {
    token = prompt("请输入管理密码") || "";
    localStorage.setItem("dailyPodcastToken", token);
  }
  return token;
}

function slugify(value) {
  return value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fa5]+/g, "-")
    .replace(/^-|-$/g, "") || `topic-${Date.now()}`;
}

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function escapeAttr(value) {
  return escapeHtml(value).replaceAll("'", "&#039;");
}
