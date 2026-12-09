// 家序 · 运行时开关
// DEMO_MODE_ENABLED = false 时：首启跳过欢迎屏，直接进入正式模式（live）。
// 用途：双模式上线后若发现引导流程异常，可一键回退到单模式行为，无需回滚数据层代码。

module.exports = {
  DEMO_MODE_ENABLED: true,

  // 天气数据源
  // 填了 key 走和风天气（需在小程序后台配置 request 合法域名 devapi.qweather.com）；
  // 留空则走免密钥公共源，仅用于开发与演示，正式发布前必须替换。
  WEATHER_KEY: '70264de2607e49fc80c28aed2ff09af9',

  // 农历显示策略
  // false（默认）：只在节日、初一、十五出现，普通日让位给天气；
  // true：每天常显农历（如「十月三十」），此时天气不再上胶囊。
  LUNAR_ALWAYS: false,
};
