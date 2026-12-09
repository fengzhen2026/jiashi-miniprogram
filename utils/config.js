// 家序 · 运行时开关
// DEMO_MODE_ENABLED = false 时：首启跳过欢迎屏，直接进入正式模式（live）。
// 用途：双模式上线后若发现引导流程异常，可一键回退到单模式行为，无需回滚数据层代码。

module.exports = {
  DEMO_MODE_ENABLED: true,

  // 天气数据源的 host / key 已移到云端 app_config，由 utils/remote-config.js 下发，
  // 前端不再硬编码；小程序后台需把下发的 host 加入 request 合法域名。

  // 农历显示策略
  // false（默认）：只在节日、初一、十五出现，普通日让位给天气；
  // true：每天常显农历（如「十月三十」），此时天气不再上胶囊。
  LUNAR_ALWAYS: false,
};
