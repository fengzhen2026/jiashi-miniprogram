/**
 * 云函数 login — 获取当前用户微信 openid
 * 微信云函数的 getWXContext() 自带 openid，无需 AppSecret、无需 wx.login code 兑换。
 */
const cloud = require('wx-server-sdk');
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });

exports.main = async (event, context) => {
  const wxCtx = cloud.getWXContext();
  return {
    openid: wxCtx.OPENID || '',
    unionid: wxCtx.UNIONID || '',
    fromClient: wxCtx.FROM_CLIENTID || ''
  };
};
