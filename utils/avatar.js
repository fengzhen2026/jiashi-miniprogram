// 家序 · 头像文件处理
// 两条写通道：
//   主通道 —— compressImage 后 readFile 取 ArrayBuffer，交给云存储上传；
//   兜底通道 —— 转 base64 data URI 直接存库，仅在主通道不通时使用。
// 兜底存在的原因：SDK 小程序适配层不支持二进制请求体，上传要靠 wx.request 直发
// 签名 URL；若签名域名受限或对象存储不可达，宁可退化成 base64 也要让用户能设上头像。
const MAX_BYTES = 120 * 1024;   // 单张上限（240 宽 JPEG，实测 15–40KB）
const TARGET_WIDTH = 240;       // 头像最小显示 48rpx，240 宽足够 2x 屏
const MAX_B64 = 110 * 1024;     // 兜底通道上限，与历史口径一致，避免写超大字段

function compress(src, quality) {
  return new Promise(function (resolve) {
    if (!wx.compressImage) { resolve(src); return; }
    wx.compressImage({
      src: src,
      quality: quality,
      compressedWidth: TARGET_WIDTH,
      success: function (res) { resolve(res.tempFilePath || src); },
      // 低版本基础库不认 compressedWidth 时按原图继续，不阻断流程
      fail: function () { resolve(src); },
    });
  });
}

function readBuffer(filePath) {
  return new Promise(function (resolve, reject) {
    wx.getFileSystemManager().readFile({
      filePath: filePath,
      success: function (res) { resolve(res.data); },
      fail: reject,
    });
  });
}

function readBase64(filePath) {
  return new Promise(function (resolve, reject) {
    wx.getFileSystemManager().readFile({
      filePath: filePath,
      encoding: 'base64',
      success: function (res) { resolve(res.data || ''); },
      fail: reject,
    });
  });
}

// 主通道产物：{ buffer, size }；超限或失败返回 null，由调用方回落 base64。
function prepare(tempFilePath) {
  if (!tempFilePath) return Promise.resolve(null);
  return compress(tempFilePath, 70)
    .then(readBuffer)
    .then(function (buf) {
      if (!buf || !buf.byteLength) return null;
      if (buf.byteLength <= MAX_BYTES) return { buffer: buf, size: buf.byteLength };
      return compress(tempFilePath, 40).then(readBuffer).then(function (b2) {
        if (!b2 || !b2.byteLength || b2.byteLength > MAX_BYTES) return null;
        return { buffer: b2, size: b2.byteLength };
      });
    })
    .catch(function () { return null; });
}

// 兜底通道产物：data URI；任何一步失败返回空串，由渲染层回落首字色块。
function toDataUrl(tempFilePath) {
  if (!tempFilePath) return Promise.resolve('');
  return compress(tempFilePath, 60)
    .then(readBase64)
    .then(function (b64) {
      if (b64 && b64.length <= MAX_B64) return 'data:image/jpeg;base64,' + b64;
      return compress(tempFilePath, 30).then(readBase64).then(function (b2) {
        return b2 && b2.length <= MAX_B64 ? 'data:image/jpeg;base64,' + b2 : '';
      });
    })
    .catch(function () { return ''; });
}

module.exports = { prepare, toDataUrl, MAX_BYTES };
