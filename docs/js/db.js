// IndexedDB 封装：消息、会话、密钥、媒体文件全部存手机本地
// 手机关机重开数据仍在，不依赖任何服务器存储

const DB = (() => {
  const NAME = 'matrix-chat';
  const VERSION = 1;
  let dbp = null;

  function open() {
    if (dbp) return dbp;
    dbp = new Promise((resolve, reject) => {
      const req = indexedDB.open(NAME, VERSION);
      req.onupgradeneeded = (e) => {
        const db = req.result;
        // 消息表：按 peerJid 索引
        if (!db.objectStoreNames.contains('messages')) {
          const s = db.createObjectStore('messages', { keyPath: 'id', autoIncrement: true });
          s.createIndex('peer', 'peerJid', { unique: false });
          s.createIndex('peer_ts', ['peerJid', 'timestamp'], { unique: false });
        }
        // 会话表
        if (!db.objectStoreNames.contains('sessions')) {
          db.createObjectStore('sessions', { keyPath: 'peerJid' });
        }
        // 密钥表：self=本机密钥对，其他=对方公钥
        if (!db.objectStoreNames.contains('keys')) {
          db.createObjectStore('keys', { keyPath: 'peerJid' });
        }
        // 媒体文件：以 id 存 Blob
        if (!db.objectStoreNames.contains('files')) {
          db.createObjectStore('files', { keyPath: 'id' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    return dbp;
  }

  function tx(store, mode = 'readonly') {
    return open().then((db) => db.transaction(store, mode).objectStore(store));
  }

  function req2promise(request) {
    return new Promise((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  }

  // ===== 消息 =====
  async function addMessage(msg) {
    const store = await tx('messages', 'readwrite');
    const id = await req2promise(store.add(msg));
    msg.id = id;
    // 同步会话摘要
    await upsertSession(msg);
    return msg;
  }

  async function getMessages(peerJid, limit = 200) {
    const store = await tx('messages');
    const idx = store.index('peer_ts');
    const range = IDBKeyRange.bound([peerJid, 0], [peerJid, Number.MAX_SAFE_INTEGER]);
    return new Promise((resolve, reject) => {
      const list = [];
      const req = idx.openCursor(range, 'next');
      req.onsuccess = () => {
        const cur = req.result;
        if (cur) { list.push(cur.value); if (list.length < limit) cur.continue(); else resolve(list); }
        else resolve(list);
      };
      req.onerror = () => reject(req.error);
    });
  }

  // ===== 会话 =====
  async function upsertSession(msg) {
    const store = await tx('sessions', 'readwrite');
    const existing = await req2promise(store.get(msg.peerJid));
    const unread = existing ? existing.unreadCount : 0;
    const addUnread = msg.direction === 'in' ? 1 : 0;
    const session = {
      peerJid: msg.peerJid,
      lastMessage: buildPreview(msg),
      lastTime: msg.timestamp,
      unreadCount: unread + addUnread
    };
    await req2promise(store.put(session));
  }

  async function getSessions() {
    const store = await tx('sessions');
    const all = await req2promise(store.getAll());
    return all.sort((a, b) => (b.lastTime || 0) - (a.lastTime || 0));
  }

  async function markRead(peerJid) {
    const store = await tx('sessions', 'readwrite');
    const s = await req2promise(store.get(peerJid));
    if (s) { s.unreadCount = 0; await req2promise(store.put(s)); }
    // 消息 readFlag 不单独存，UI 由 direction 决定
  }

  function buildPreview(msg) {
    if (msg.type === 'text') return msg.content || '';
    if (msg.type === 'image') return '[图片]';
    if (msg.type === 'video') return '[视频]';
    if (msg.type === 'file') return '[文件] ' + (msg.fileName || '');
    return '';
  }

  // ===== 密钥 =====
  async function getKey(peerJid) {
    const store = await tx('keys');
    return req2promise(store.get(peerJid));
  }
  async function putKey(keyObj) {
    const store = await tx('keys', 'readwrite');
    await req2promise(store.put(keyObj));
  }
  async function getSelfKey() { return getKey('self'); }
  async function putSelfKey(pub, priv) { return putKey({ peerJid: 'self', publicKey: pub, privateKey: priv }); }
  async function getPeerPublicKey(peerJid) {
    const k = await getKey(peerJid);
    return k ? k.publicKey : null;
  }
  async function putPeerPublicKey(peerJid, pubBase64) {
    const existing = (await getKey(peerJid)) || { peerJid };
    existing.peerJid = peerJid;
    existing.publicKey = pubBase64;
    return putKey(existing);
  }

  // ===== 媒体文件 =====
  async function saveFile(blob, meta) {
    const store = await tx('files', 'readwrite');
    const id = 'file_' + Date.now() + '_' + Math.random().toString(36).slice(2, 8);
    await req2promise(store.put({ id, blob, ...meta }));
    return id;
  }
  async function getFile(id) {
    const store = await tx('files');
    return req2promise(store.get(id));
  }
  async function getFileUrl(id) {
    const rec = await getFile(id);
    if (!rec) return null;
    return URL.createObjectURL(rec.blob);
  }

  return {
    addMessage, getMessages,
    getSessions, markRead,
    getSelfKey, putSelfKey, getPeerPublicKey, putPeerPublicKey,
    saveFile, getFile, getFileUrl
  };
})();
