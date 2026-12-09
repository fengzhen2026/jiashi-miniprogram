# 家序 · 家庭事务协作小程序

微信原生小程序，本地演示版 `v0.1.0`。围绕家庭事务的「记录 — 跟进 — 记忆 — 家庭协作」闭环，提供演示模式（demo）与正式模式（live）双运行时。

## 基本信息

| 项 | 值 |
| --- | --- |
| 项目名 | `jiashi-miniprogram` |
| 版本 | 0.1.0 |
| 技术栈 | 微信原生小程序（WXML / WXSS / JS，无框架） |
| AppID | `wxd60411bbd05cc30b`（正式小程序 AppID） |
| 主分支 | `main` |
| 运行时开关 | `utils/config.js` |

## 快速开始

1. 微信开发者工具 → 导入项目 → 选择本仓库根目录。
2. AppID 选择「测试号」或填入自己的 AppID。
3. 直接编译预览，**无需执行 `npm install`，也无需「构建 npm」**。

> `miniprogram_npm/` 已随仓库提交，内含 `@tencent-ai/workbuddy-analytics` 与 `@tencent-ai/workbuddy-cloud-sdk` 的构建产物。这两个包不在公共 npm 源，克隆后无法重新构建，因此**不要删除或忽略该目录**。`node_modules/` 仅供本地测试脚本使用，已忽略。

## 目录结构

| 路径 | 说明 |
| --- | --- |
| `app.js` / `app.json` / `app.wxss` | 小程序入口、页面与 tabBar 注册、全局样式 |
| `pages/` | 10 个页面，共 40 个源码文件 |
| `utils/store.js` | 数据层门面，按配置切换本地 / 云存储 |
| `utils/local-store.js` / `cloud-store.js` | 本地存储（演示数据）与云存储实现 |
| `utils/ai.js` / `llm-engine.js` | 语义解析与推理逻辑 |
| `utils/lunar.js` / `solar.js` / `due.js` / `weather.js` | 农历、节气、到期计算、天气 |
| `utils/cloud.js` | 云服务客户端（publicConfig 见「注意事项」） |
| `miniprogram_npm/` | npm 构建产物，**必须保留** |
| `_test_*.js` | Node 本地验证脚本（8 个） |

## 页面清单

| 页面 | 中文名 | 路径 |
| --- | --- | --- |
| onboarding | 欢迎 / 引导 | `pages/onboarding/` |
| setup | 初始化设置 | `pages/setup/` |
| index | 今日 | `pages/index/` |
| followup | 跟进 | `pages/followup/` |
| memory | 记忆 | `pages/memory/` |
| family | 家庭 | `pages/family/` |
| mine | 我的 | `pages/mine/` |
| collect | 采集 | `pages/collect/` |
| detail | 详情 | `pages/detail/` |
| report | 报告 | `pages/report/` |

## 运行时开关（utils/config.js）

| 字段 | 默认值 | 作用 |
| --- | --- | --- |
| `DEMO_MODE_ENABLED` | `true` | 设为 `false` 时首启跳过欢迎屏，直接进入 live 模式，用于引导流程异常时一键回退 |
| `WEATHER_KEY` | `''` | 留空走免密钥公共源（仅开发演示）；填 key 走和风天气，需在小程序后台配置 `devapi.qweather.com` 合法域名 |
| `LUNAR_ALWAYS` | `false` | 设为 `true` 时每日常显农历，天气不再上胶囊 |

## 本地验证

```bash
npm install
node _test_facade.js
node _test_relative.js
node _test_modes.js
```

> 测试脚本使用 `./utils/...`、`./pages/...` 的项目根相对路径，**请勿移动到子目录**，否则引用会失效。`npm install` 仅为测试脚本提供 `solarlunar` 及模块 mock，小程序本身不依赖它。

## 注意事项

- `utils/cloud.js` 内含 publicConfig（`publishableKey` / `workBuddyOAuthClientId`），属前端可公开配置，但仓库应保持私有；若后续改为公开仓库，请先评估该配置是否允许分发。
- `project.config.json` 已配置正式 AppID `wxd60411bbd05cc30b`；更换小程序项目时需同步替换。
- 天气数据在演示态使用免密钥公共源，正式发布前需替换数据源并配置 request 合法域名。
- 仓库内不含私钥、AppSecret、访问令牌等私密凭据。

## 提交约定

- 主分支 `main`；首次提交包含完整源码、npm 构建产物与本地验证脚本。
- `.workbuddy/`、`.wbapp_*.privacy.json`、`node_modules/`、`*.genie`、`project.private.config.json` 已忽略。
