const captured = [];
global.wx = {
  getStorageSync: () => '', setStorageSync: () => {}, removeStorageSync: () => {},
  getSystemInfoSync: () => ({ platform: 'ios', system: 'x', SDKVersion: '3.18.2' }),
  getAccountInfoSync: () => ({ miniProgram: { appId: 'wxd60411bbd05cc30b' } }),
  getNetworkType: (o) => { o && o.success && o.success({ networkType: 'wifi' }); },
  onNetworkStatusChange: () => {}, canIUse: () => true,
  getRandomValues: (a) => a,
  request: (o) => {
    captured.push({ url: o.url, method: o.method, header: o.header, data: o.data });
    if (o.fail) setTimeout(() => o.fail({ errMsg: 'probe-stop' }), 0);
  },
};
const { cloud } = require('./utils/cloud');
cloud.auth.signInWithWechat('FAKE_CODE_FOR_PROBE', 'wxd60411bbd05cc30b').catch(() => {}).then(() => {
  setTimeout(() => {
    captured.forEach((c, i) => {
      console.log('--- req ' + (i + 1) + ' ---');
      console.log('URL   :', c.url);
      console.log('METHOD:', c.method);
      console.log('HEADER:', JSON.stringify(c.header));
      console.log('DATA  :', typeof c.data === 'string' ? c.data : JSON.stringify(c.data));
    });
    if (!captured.length) console.log('（未捕获到请求）');
  }, 60);
});
