// Web Crypto 端到端加密层（浏览器原生，不依赖任何外部库）
// 混合加密：RSA-OAEP-2048 加密随机 AES 密钥，AES-256-GCM 加密内容
// 与后端 Java 版的 CryptoUtil 协议保持一致，便于互通

const Crypto = (() => {
  const enc = new TextEncoder();
  const dec = new TextDecoder();

  // Base64 <-> ArrayBuffer
  function buf2b64(buf) {
    let s = ''; const arr = new Uint8Array(buf);
    for (let i = 0; i < arr.length; i++) s += String.fromCharCode(arr[i]);
    return btoa(s);
  }
  function b642buf(b64) {
    const s = atob(b64); const arr = new Uint8Array(s.length);
    for (let i = 0; i < s.length; i++) arr[i] = s.charCodeAt(i);
    return arr.buffer;
  }

  // 生成 RSA 密钥对（与 Java 版一致：RSA-OAEP, 2048, SHA-256, 公钥 SPKI 导出）
  async function generateRsaKeyPair() {
    return crypto.subtle.generateKey(
      { name: 'RSA-OAEP', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' },
      true, ['encrypt', 'decrypt']
    );
  }

  // 导出公钥为 Base64（SPKI 格式，与 Java X509EncodedKeySpec 兼容）
  async function exportPublicKeyBase64(pubKey) {
    const spki = await crypto.subtle.exportKey('spki', pubKey);
    return buf2b64(spki);
  }

  // 导出私钥为 Base64（PKCS8，与 Java PKCS8EncodedKeySpec 兼容）
  async function exportPrivateKeyBase64(privKey) {
    const pkcs8 = await crypto.subtle.exportKey('pkcs8', privKey);
    return buf2b64(pkcs8);
  }

  // 从 Base64 导入公钥
  async function importPublicKey(b64) {
    return crypto.subtle.importKey('spki', b642buf(b64), { name: 'RSA-OAEP', hash: 'SHA-256' }, true, ['encrypt']);
  }
  // 从 Base64 导入私钥
  async function importPrivateKey(b64) {
    return crypto.subtle.importKey('pkcs8', b642buf(b64), { name: 'RSA-OAEP', hash: 'SHA-256' }, true, ['decrypt']);
  }

  // 加密：返回 "encAesKey.iv.ciphertext"（Base64），与 Java 版格式一致
  async function encrypt(plaintext, peerPublicKey) {
    // 1. 随机 AES 密钥 + IV
    const aesKey = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, ['encrypt', 'decrypt']);
    const iv = crypto.getRandomValues(new Uint8Array(12));

    // 2. AES-GCM 加密明文
    const ciphertext = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, aesKey, enc.encode(plaintext));

    // 3. RSA-OAEP 加密 AES 密钥
    const rawAesKey = await crypto.subtle.exportKey('raw', aesKey);
    const encAesKey = await crypto.subtle.encrypt({ name: 'RSA-OAEP' }, peerPublicKey, rawAesKey);

    return buf2b64(encAesKey) + '.' + buf2b64(iv) + '.' + buf2b64(ciphertext);
  }

  // 解密：传入 "encAesKey.iv.ciphertext" 与本机私钥
  async function decrypt(encrypted, ownPrivateKey) {
    const [encAesB64, ivB64, ctB64] = encrypted.split('.');
    if (!encAesB64 || !ivB64 || !ctB64) throw new Error('密文格式错误');

    // 1. RSA 解密 AES 密钥
    const rawAesKey = await crypto.subtle.decrypt({ name: 'RSA-OAEP' }, ownPrivateKey, b642buf(encAesB64));
    const aesKey = await crypto.subtle.importKey('raw', rawAesKey, { name: 'AES-GCM' }, false, ['decrypt']);

    // 2. AES-GCM 解密
    const plaintext = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: new Uint8Array(b642buf(ivB64)) }, aesKey, b642buf(ctB64));
    return dec.decode(plaintext);
  }

  return {
    generateRsaKeyPair, exportPublicKeyBase64, exportPrivateKeyBase64,
    importPublicKey, importPrivateKey, encrypt, decrypt
  };
})();
