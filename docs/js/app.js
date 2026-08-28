// Matrix Chat PWA 前端逻辑
// 单页：登录 → 会话列表 → 聊天窗口
// 所有数据存手机 IndexedDB，通过 WebSocket 连公共 XMPP 服务器

let currentPeer = null;

// ===== 视图切换 =====
function show(id) {
  document.querySelectorAll('.view').forEach(v => v.classList.remove('active'));
  document.getElementById(id).classList.add('active');
}

// ===== 注册 Service Worker（离线可用）=====
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('sw.js').catch(e => console.warn('SW 注册失败', e));
}

// ===== 登录 =====
document.getElementById('login-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const btn = e.target.querySelector('button[type=submit]');
  const errEl = document.getElementById('login-error');
  errEl.textContent = '';
  btn.disabled = true;
  errEl.textContent = '连接中…（首次需通过 WebSocket 握手，约 3-10 秒）';
  try {
    const username = val('login-username');
    const password = val('login-password');
    const domain = val('login-domain');
    const ws = val('login-ws');
    await XMPP.login(username, password, domain, ws);
    errEl.textContent = '';
    show('chat-list-view');
    XMPP.onMessage(onIncoming);
    loadSessions();
  } catch (err) {
    errEl.textContent = '登录失败：' + err.message;
  } finally {
    btn.disabled = false;
  }
});

// 域名变化时自动填充默认 WebSocket 端点
document.getElementById('login-domain').addEventListener('change', (e) => {
  const wsInput = document.getElementById('login-ws');
  if (!wsInput.value) wsInput.value = XMPP.defaultWs(e.target.value);
});

// ===== 注册账号（两步流程：fetch 表单 → 显示 CAPTCHA → 提交）=====
const registerModal = document.getElementById('register-modal');
const registerErr = document.getElementById('register-error');
const captchaSection = document.getElementById('captcha-section');
const captchaImageWrap = document.getElementById('captcha-image-wrap');
const captchaFallbackLink = document.getElementById('captcha-fallback-link');

document.getElementById('open-register-btn').onclick = () => {
  registerErr.textContent = '';
  captchaSection.style.display = 'none';
  captchaImageWrap.innerHTML = '';
  document.getElementById('reg-captcha').value = '';
  document.getElementById('reg-domain').value = val('login-domain') || 'openim.nl';
  registerModal.style.display = 'flex';
};

document.getElementById('cancel-register').onclick = () => {
  XMPP.cancelRegister();
  registerModal.style.display = 'none';
};

document.getElementById('confirm-register').onclick = async () => {
  const username = val('reg-username');
  const password = val('reg-password');
  const domain = val('reg-domain') || 'openim.nl';
  const ws = val('login-ws') || '';
  const captchaAnswer = val('reg-captcha');

  if (!username || !password) {
    registerErr.textContent = '请填写用户名和密码';
    return;
  }

  const btn = document.getElementById('confirm-register');
  btn.disabled = true;

  try {
    // 已显示 CAPTCHA：用户已填验证码，直接提交
    if (captchaSection.style.display !== 'none' && captchaAnswer) {
      registerErr.textContent = '提交注册中…';
      await XMPP.submitRegisterForm(username, password, captchaAnswer);
      onRegisterSuccess(username, password, domain);
      return;
    }

    // 否则先 fetch 注册表单
    registerErr.textContent = '连接服务器获取注册表单…（约 2-5 秒）';
    const form = await XMPP.fetchRegisterForm(domain, ws || null);

    if (form.hasCaptcha) {
      // 显示 CAPTCHA
      captchaSection.style.display = 'block';
      if (form.captchaImageBase64) {
        captchaImageWrap.innerHTML = `<img src="${form.captchaImageBase64}" alt="验证码" style="max-width:100%; border:1px solid var(--border); border-radius:8px; background:#fff;">`;
      } else {
        captchaImageWrap.innerHTML = `<p class="tip" style="font-size:13px">无法获取验证码图片，请点击下方链接在网页打开</p>`;
      }
      if (form.captchaFallbackUrl) {
        captchaFallbackLink.href = form.captchaFallbackUrl;
        captchaFallbackLink.style.display = 'inline';
      } else {
        captchaFallbackLink.style.display = 'none';
      }
      document.getElementById('reg-captcha').value = '';
      document.getElementById('reg-captcha').focus();
      registerErr.textContent = form.instructions || '请输入图中验证码后再次点击「提交注册」';
    } else {
      // 无 CAPTCHA，直接提交
      registerErr.textContent = '提交注册中…';
      await XMPP.submitRegisterForm(username, password, null);
      onRegisterSuccess(username, password, domain);
    }
  } catch (err) {
    registerErr.textContent = '注册失败：' + err.message + '（可改用「打开网页注册」）';
  } finally {
    btn.disabled = false;
  }
};

function onRegisterSuccess(username, password, domain) {
  XMPP.cancelRegister(); // 清理上下文
  registerErr.textContent = '';
  captchaSection.style.display = 'none';
  registerModal.style.display = 'none';
  document.getElementById('login-username').value = username;
  document.getElementById('login-password').value = password;
  document.getElementById('login-domain').value = domain;
  alert('注册成功！已自动填入登录表单，点击「登录」即可。');
}

// 打开网页注册（跳转到服务器官方注册页）
document.getElementById('web-register-btn').onclick = () => {
  const domain = val('login-domain') || 'openim.nl';
  const cfg = XMPP.SERVERS[domain];
  const url = (cfg && cfg.register) || ('https://' + domain + '/register/');
  window.open(url, '_blank');
};

// ===== 会话列表 =====
async function loadSessions() {
  try {
    const sessions = await DB.getSessions();
    const list = document.getElementById('session-list');
    const empty = document.getElementById('empty-sessions');
    list.innerHTML = '';
    if (!sessions.length) { empty.style.display = 'flex'; return; }
    empty.style.display = 'none';
    sessions.forEach(s => {
      const li = document.createElement('li');
      li.onclick = () => openChat(s.peerJid);
      li.innerHTML = `
        <div class="session-avatar">${esc(s.peerJid.charAt(0).toUpperCase())}</div>
        <div class="session-info">
          <div class="name">${esc(s.peerJid)}</div>
          <div class="last">${esc(s.lastMessage || '')}</div>
        </div>
        <div class="session-meta">
          <div class="time">${fmtTime(s.lastTime)}</div>
          ${s.unreadCount > 0 ? `<span class="badge">${s.unreadCount}</span>` : ''}
        </div>`;
      list.appendChild(li);
    });
  } catch (err) { console.error('加载会话失败', err); }
}

document.getElementById('new-chat-btn').onclick = () => {
  document.getElementById('new-peer-jid').value = '';
  document.getElementById('new-chat-modal').style.display = 'flex';
};
document.getElementById('cancel-new-chat').onclick = () =>
  document.getElementById('new-chat-modal').style.display = 'none';
document.getElementById('confirm-new-chat').onclick = () => {
  const jid = val('new-peer-jid');
  if (!jid) return;
  document.getElementById('new-chat-modal').style.display = 'none';
  openChat(jid);
};

// ===== 聊天窗口 =====
async function openChat(peerJid) {
  currentPeer = peerJid;
  document.getElementById('chat-peer-name').textContent = peerJid;
  show('chat-view');
  await loadMessages();
  await DB.markRead(peerJid);
  await updateEncryptBadge();
}

document.getElementById('back-btn').onclick = async () => {
  currentPeer = null;
  show('chat-list-view');
  await loadSessions();
};

async function loadMessages() {
  try {
    const msgs = await DB.getMessages(currentPeer, 200);
    const list = document.getElementById('message-list');
    list.innerHTML = '';
    for (const m of msgs) await appendMessage(m, false);
    scrollBottom();
  } catch (err) { console.error('加载消息失败', err); }
}

async function appendMessage(m, animate = true) {
  const list = document.getElementById('message-list');
  const div = document.createElement('div');
  const isMe = m.direction === 'out';
  div.className = 'msg ' + (isMe ? 'me' : 'peer') + (m.type !== 'text' ? ' ' + m.type : '');

  if (m.type === 'image' || m.type === 'video') {
    // 媒体：从 IndexedDB 取 Blob URL
    const url = await DB.getFileUrl(m.content);
    if (m.type === 'image') {
      div.innerHTML = `<img src="${url || ''}" data-path="${esc(m.content)}">`;
    } else {
      div.innerHTML = `<video src="${url || ''}" controls></video>`;
    }
  } else if (m.type === 'file') {
    div.innerHTML = `<div class="file-tag"><span class="icon">📎</span><span>${esc(m.fileName || '文件')}</span></div><span class="time">${fmtTime(m.timestamp)}</span>`;
  } else {
    div.innerHTML = `<div>${esc(m.content || '')}</div><span class="time">${fmtTime(m.timestamp)}</span>`;
  }
  list.appendChild(div);
  if (animate) scrollBottom();
}

function scrollBottom() {
  const list = document.getElementById('message-list');
  list.scrollTop = list.scrollHeight;
}

async function updateEncryptBadge() {
  const badge = document.getElementById('encrypt-badge');
  if (!currentPeer) return;
  if (await XMPP.isSecured(currentPeer)) {
    badge.textContent = '🔒 端到端加密';
    badge.classList.add('secured');
  } else {
    badge.textContent = '🔓 等待密钥交换（首条消息后自动加密）';
    badge.classList.remove('secured');
  }
}

// ===== 收到新消息回调 =====
async function onIncoming(peerJid, msg) {
  // 当前正在和此人聊天，追加显示
  if (currentPeer === peerJid) {
    await appendMessage(msg);
    await DB.markRead(peerJid);
    await updateEncryptBadge();
  }
}

// ===== 发送文本 =====
const msgInput = document.getElementById('msg-input');
const sendBtn = document.getElementById('send-btn');
sendBtn.onclick = sendMessage;
msgInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); sendMessage(); }
});

async function sendMessage() {
  const text = msgInput.value.trim();
  if (!text || !currentPeer) return;
  msgInput.value = '';
  sendBtn.disabled = true;
  try {
    const msg = await XMPP.sendText(currentPeer, text);
    await appendMessage(msg);
    await updateEncryptBadge();
  } catch (err) {
    alert('发送失败：' + err.message);
  } finally {
    sendBtn.disabled = false;
  }
}

// ===== 上传图片/视频（存 IndexedDB Blob）=====
document.getElementById('file-input').addEventListener('change', async (e) => {
  const file = e.target.files[0];
  if (!file || !currentPeer) return;
  e.target.value = '';
  try {
    const type = file.type.startsWith('image') ? 'image' : (file.type.startsWith('video') ? 'video' : 'file');
    const id = await DB.saveFile(file, { name: file.name, type: file.type });
    const msg = {
      peerJid: currentPeer, direction: 'out', type,
      content: id, fileName: file.name, fileSize: file.size,
      timestamp: Date.now(), readFlag: 1, encrypted: 0
    };
    await DB.addMessage(msg);
    await appendMessage(msg);
    // 注：跨省传输媒体文件需对方也能访问，受浏览器限制，当前仅本机可见
    // 完整跨设备媒体传输需 XMPP 文件传输（XEP-0096）或外链，超出当前范围
  } catch (err) {
    alert('上传失败：' + err.message);
  }
});

// 媒体预览
document.getElementById('message-list').addEventListener('click', async (e) => {
  const img = e.target.closest('img[data-path]');
  if (img && img.src) {
    const c = document.getElementById('media-container');
    c.innerHTML = `<img src="${img.src}">`;
    document.getElementById('media-preview').style.display = 'flex';
  }
});
document.getElementById('close-preview').onclick = () => {
  document.getElementById('media-preview').style.display = 'none';
  document.getElementById('media-container').innerHTML = '';
};

// ===== 工具 =====
function val(id) { return document.getElementById(id).value.trim(); }
function esc(s) { const d = document.createElement('div'); d.textContent = s == null ? '' : s; return d.innerHTML; }
function fmtTime(ts) {
  if (!ts) return '';
  const d = new Date(ts), now = new Date();
  const sameDay = d.toDateString() === now.toDateString();
  return sameDay
    ? String(d.getHours()).padStart(2,'0') + ':' + String(d.getMinutes()).padStart(2,'0')
    : (d.getMonth()+1) + '/' + d.getDate();
}
