const state = {
  today: null,
  topics: [],
  history: []
};

const els = {
  pageTitle: document.querySelector("#pageTitle"),
  tabs: document.querySelectorAll(".tab"),
  views: document.querySelectorAll(".view"),
  todayDate: document.querySelector("#todayDate"),
  todayTitle: document.querySelector("#todayTitle"),
  todaySummary: document.querySelector("#todaySummary"),
  audioPlayer: document.querySelector("#audioPlayer"),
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
  await Promise.all([loadToday(), loadTopics(), loadHistory()]);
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

function renderToday() {
  const item = state.today;
  if (!item?.ready) {
    els.todayDate.textContent = item?.date || "等待生成";
    els.todayTitle.textContent = "还没有今日内容";
    els.todaySummary.textContent = "GitHub Actions 抓取新闻后，腾讯云服务器会生成文字版和音频版。";
    els.audioPlayer.removeAttribute("src");
    els.brief.textContent = "暂无内容";
    els.sources.innerHTML = "";
    return;
  }

  els.todayDate.textContent = item.date;
  els.todayTitle.textContent = item.title || "今日简报";
  els.todaySummary.textContent = item.summary || "";
  els.audioPlayer.src = item.audioUrl || "";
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
