# Daily Podcast Personal

一个个人自用的每日新闻追踪和语音播客应用。

架构：

```text
GitHub Actions：抓取国外新闻源，上传 raw_news.json 到腾讯云
腾讯云轻量服务器：调用 MiniMax 国内 API，生成文字版、播客稿、音频，并托管手机 PWA
```

## 目录

```text
config/
  news-sources.example.json  # GitHub 抓取新闻源配置
data/
  topics.json                # 关注话题
  tracking.json              # 长期跟踪状态
  feedback.json              # 听后反馈
public/                      # 手机 PWA
scripts/
  fetch-news.mjs             # GitHub Actions 运行，抓新闻
  generate-daily.mjs         # 腾讯云运行，调用 MiniMax 生成内容
server.mjs                   # 腾讯云后端和静态站点
.github/workflows/
  fetch-news.yml             # 每天抓新闻并上传服务器
```

## 1. 腾讯云服务器部署

服务器需要 Node.js 20+。

```bash
cd /opt/daily-podcast
npm install
cp .env.example .env
npm start
```

`.env` 里至少要填：

```text
MINIMAX_API_KEY=你的 MiniMax 国内 API Key
MINIMAX_GROUP_ID=你的 Group ID，如果接口要求
APP_TOKEN=一个你自己设置的管理密码
```

建议用 Nginx 反代到 HTTPS 域名，PWA 在 iPhone 上需要 HTTPS 才更像 App。

长期运行可以参考：

```bash
sudo cp deploy/daily-podcast.service /etc/systemd/system/daily-podcast.service
sudo systemctl daemon-reload
sudo systemctl enable --now daily-podcast
```

Nginx 反代样例在 `deploy/nginx.conf`。配置域名和 HTTPS 后，把请求转发到 `127.0.0.1:3000`。

## 2. GitHub Actions 配置

把这个项目推到 GitHub 私有仓库后，在仓库 Secrets 里配置：

```text
TENCENT_HOST=你的服务器 IP 或域名
TENCENT_USER=ssh 用户名
TENCENT_SSH_KEY=私钥内容
TENCENT_REMOTE_PATH=/opt/daily-podcast
```

GitHub Actions 每天会：

1. 读取 `config/news-sources.json`
2. 抓取 RSS / Atom 新闻
3. 生成 `raw_news.json`
4. 上传到腾讯云服务器的 `data/raw/latest-raw-news.json`
5. 通过 SSH 触发服务器执行 `npm run generate`

如果你的服务器 Node 路径不是 `/usr/bin/node`，记得同步修改 `deploy/daily-podcast.service`。

## 3. 配置新闻源

复制样例：

```bash
cp config/news-sources.example.json config/news-sources.json
```

第一版推荐优先用 RSS，因为稳定、轻、适合自动化。

## 4. 手机使用

打开你的 HTTPS 域名，在 Safari 里选择“添加到主屏幕”。

页面支持：

- 今日音频播放
- 文字版阅读
- 历史查看
- 话题管理
- 听后反馈

## 5. 手动生成

在腾讯云服务器上：

```bash
npm run generate
```

或者在网页里点刷新生成按钮。若设置了 `APP_TOKEN`，第一次提交反馈或手动生成时会提示输入。
