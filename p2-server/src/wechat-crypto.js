'use strict';

/**
 * 微信公众平台消息验签与 AES-256-CBC 加解密（零第三方依赖）。
 * 官方算法：AESKey = Base64Decode(EncodingAESKey + '=')，IV = AESKey 前 16 字节，
 * 明文 = 16 字节随机串 + 4 字节网络序消息长度 + 消息明文 + AppID，PKCS#7 补位至 32 倍数。
 */
const crypto = require('crypto');

function checkSignature(token, timestamp, nonce, signature) {
  if (!token || !signature) return false;
  const arr = [token, String(timestamp || ''), String(nonce || '')].sort().join('');
  const sha1 = crypto.createHash('sha1').update(arr).digest('hex');
  return sha1 === String(signature);
}

function createSignature(token, timestamp, nonce) {
  return crypto.createHash('sha1')
    .update([token, String(timestamp), String(nonce)].sort().join(''))
    .digest('hex');
}

function aesKeyFrom(encodingAESKey) {
  if (!encodingAESKey || encodingAESKey.length !== 43) {
    throw new Error('invalid EncodingAESKey length');
  }
  const key = Buffer.from(encodingAESKey + '=', 'base64');
  if (key.length !== 32) throw new Error('invalid EncodingAESKey');
  return key;
}

function pkcs7Pad(buf, blockSize) {
  const pad = blockSize - (buf.length % blockSize);
  const padBuf = Buffer.alloc(pad, pad);
  return Buffer.concat([buf, padBuf]);
}

function pkcs7Unpad(buf, blockSize) {
  const pad = buf[buf.length - 1];
  if (pad < 1 || pad > blockSize) throw new Error('invalid PKCS#7 padding');
  for (let i = buf.length - pad; i < buf.length; i++) {
    if (buf[i] !== pad) throw new Error('invalid PKCS#7 padding');
  }
  return buf.slice(0, buf.length - pad);
}

function encrypt(encodingAESKey, appId, message) {
  const aesKey = aesKeyFrom(encodingAESKey);
  const iv = aesKey.slice(0, 16);
  const msgBuf = Buffer.from(String(message), 'utf8');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(msgBuf.length, 0);
  const plain = Buffer.concat([crypto.randomBytes(16), lenBuf, msgBuf, Buffer.from(String(appId), 'utf8')]);
  const cipher = crypto.createCipheriv('aes-256-cbc', aesKey, iv);
  cipher.setAutoPadding(false);
  return Buffer.concat([cipher.update(pkcs7Pad(plain, 32)), cipher.final()]).toString('base64');
}

function decrypt(encodingAESKey, encrypted, expectAppId) {
  const aesKey = aesKeyFrom(encodingAESKey);
  const iv = aesKey.slice(0, 16);
  const decipher = crypto.createDecipheriv('aes-256-cbc', aesKey, iv);
  decipher.setAutoPadding(false);
  const raw = pkcs7Unpad(
    Buffer.concat([decipher.update(Buffer.from(String(encrypted), 'base64')), decipher.final()]),
    32
  );
  if (raw.length < 20) throw new Error('invalid decrypted message');
  const msgLen = raw.readUInt32BE(16);
  if (msgLen < 0 || 20 + msgLen > raw.length) throw new Error('invalid message length');
  const message = raw.slice(20, 20 + msgLen).toString('utf8');
  const appId = raw.slice(20 + msgLen).toString('utf8');
  if (expectAppId && appId !== expectAppId) throw new Error('appid mismatch');
  return { message: message, appid: appId };
}

module.exports = {
  checkSignature: checkSignature,
  createSignature: createSignature,
  encrypt: encrypt,
  decrypt: decrypt
};
