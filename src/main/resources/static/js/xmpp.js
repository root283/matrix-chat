// XMPP 连接与消息收发（基于 Strophe.js，走 WebSocket）
// 消息协议（body 前缀）：
//   PUBKEY:<base64>  公钥交换
//   ENC:<密文>        端到端加密消息
//   TXT:<明文>        明文兜底（尚未交换公钥时）

const XMPP = (() => {
  let conn = null;       // Strophe.Connection
  let myJid = null;     // 本机完整 JID（user@domain/resource）
  let ownPrivateKey = null;
  let ownPublicKey = null;
  let onMessageCb = null; // 收到新消息回调(peerJid, msg)

  // 公共 XMPP 服务器候选（已验证 WebSocket 端点开放 + 网页可注册）。用户可在登录页覆盖。
  const SERVERS = {
    'openim.nl': { ws: 'wss://openim.nl/ws', register: 'https://openim.nl/register/' },
    'jabber.org': { ws: 'wss://jabber.org/xmpp-websocket', register: 'https://jabber.org/register/' }
  };

  function defaultWs(domain) {
    return (SERVERS[domain] && SERVERS[domain].ws) || ('wss://' + domain + '/xmpp-websocket');
  }

  /** 登录：建立 WebSocket 连接并 SASL 认证 */
  async function login(username, password, domain, wsUrl) {
    // 1. 确保本机 RSA 密钥对
    const selfKey = await DB.getSelfKey();
    if (selfKey) {
      ownPublicKey = await Crypto.importPublicKey(selfKey.publicKey);
      ownPrivateKey = await Crypto.importPrivateKey(selfKey.privateKey);
    } else {
      const pair = await Crypto.generateRsaKeyPair();
      ownPublicKey = pair.publicKey;
      ownPrivateKey = pair.privateKey;
      const pubB64 = await Crypto.exportPublicKeyBase64(ownPublicKey);
      const privB64 = await Crypto.exportPrivateKeyBase64(ownPrivateKey);
      await DB.putSelfKey(pubB64, privB64);
    }

    // 2. 建立 Strophe 连接（WebSocket）
    const url = wsUrl || defaultWs(domain);
    conn = new Strophe.Connection(url);

    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('连接超时，服务器可能不支持 WebSocket 或端口未开放')), 15000);
      conn.connect(username + '@' + domain, password, (status) => {
        if (status === Strophe.Status.CONNECTING) return;
        if (status === Strophe.Status.CONNECTED) {
          clearTimeout(timeout);
          myJid = conn.authzid + '@' + domain + '/' + conn.authcid;
          // 实际 JID 由服务器绑定，用 conn.jid 更准
          myJid = conn.jid;
          // 接收消息
          conn.addHandler(onStanza, null, 'message', 'chat');
          // 上线
          conn.send($pres());
          resolve(myJid);
        } else if (status === Strophe.Status.CONNFAIL || status === Strophe.Status.AUTHFAIL) {
          clearTimeout(timeout);
          const reason = status === Strophe.Status.AUTHFAIL ? '账号或密码错误' : '连接失败：服务器不支持 WebSocket 或 wss 端点错误';
          reject(new Error(reason));
        } else if (status === Strophe.Status.DISCONNECTED) {
          clearTimeout(timeout);
          reject(new Error('连接已断开'));
        }
      });
    });
  }

  /** 登出 */
  function logout() {
    if (conn && conn.connected) conn.disconnect();
    conn = null; myJid = null;
  }

  function isConnected() { return conn && conn.connected; }
  function getMyJid() { return myJid; }
  function onMessage(cb) { onMessageCb = cb; }

  /** 收到消息节处理 */
  async function onStanza(stanza) {
    try {
      const from = stanza.getAttribute('from');
      const peerJid = Strophe.getBareJidFromJid(from);
      const bodyEl = stanza.getElementsByTagName('body')[0];
      if (!bodyEl) return true;
      const body = Strophe.getText(bodyEl);
      if (!body) return true;

      if (body.startsWith('PUBKEY:')) {
        await DB.putPeerPublicKey(peerJid, body.slice('PUBKEY:'.length));
        return true;
      }

      const msg = { peerJid, direction: 'in', timestamp: Date.now(), readFlag: 0 };
      if (body.startsWith('ENC:')) {
        const plain = await Crypto.decrypt(body.slice('ENC:'.length), ownPrivateKey);
        msg.type = 'text'; msg.content = plain; msg.encrypted = 1;
      } else if (body.startsWith('TXT:')) {
        msg.type = 'text'; msg.content = body.slice('TXT:'.length); msg.encrypted = 0;
      } else {
        msg.type = 'text'; msg.content = body; msg.encrypted = 0;
      }
      await DB.addMessage(msg);
      if (onMessageCb) onMessageCb(peerJid, msg);
    } catch (e) {
      console.error('处理消息失败', e);
    }
    return true;
  }

  /** 发送文本消息 */
  async function sendText(toJid, text) {
    if (!isConnected()) throw new Error('未连接');
    const bareTo = Strophe.getBareJidFromJid(toJid);

    // 1. 先发本机公钥（密钥交换）
    const myPubB64 = await Crypto.exportPublicKeyBase64(ownPublicKey);
    const presPub = $msg({ to: bareTo, type: 'chat' }).c('body').t('PUBKEY:' + myPubB64);
    conn.send(presPub);

    // 2. 加密发送内容
    const peerPubB64 = await DB.getPeerPublicKey(bareTo);
    let body; let encrypted;
    if (peerPubB64) {
      const peerPub = await Crypto.importPublicKey(peerPubB64);
      body = 'ENC:' + await Crypto.encrypt(text, peerPub);
      encrypted = 1;
    } else {
      body = 'TXT:' + text;
      encrypted = 0;
    }
    const m = $msg({ to: bareTo, type: 'chat' }).c('body').t(body);
    conn.send(m);

    // 3. 本地保存
    const msg = {
      peerJid: bareTo, direction: 'out', type: 'text',
      content: text, timestamp: Date.now(), readFlag: 1, encrypted
    };
    await DB.addMessage(msg);
    return msg;
  }

  /** 本机公钥 Base64（用于显示/调试） */
  async function getOwnPublicKeyBase64() {
    return Crypto.exportPublicKeyBase64(ownPublicKey);
  }

  /** 是否已与对方建立密钥交换 */
  async function isSecured(peerJid) {
    return !!(await DB.getPeerPublicKey(peerJid));
  }

  /** XEP-0077 in-band 注册：两步流程（Strophe.js 5.0 移除了 register 插件，原生 WebSocket 实现）
   *  第一步 fetchRegisterForm：连接服务器，查询注册表单，返回 CAPTCHA 等字段
   *  第二步 submitRegisterForm：用户填好表单后提交
   *  注册上下文保存在 registerCtx，避免 WebSocket 连接中断
   */
  let registerCtx = null; // { ws, domain, sid, challenge, hasCaptcha }

  function parseError(doc) {
    const errCond = doc.getElementsByTagName('error')[0];
    const condEl = errCond ? Array.from(errCond.children).find(c => c.namespaceURI === 'urn:ietf:params:xml:ns:xmpp-stanzas') : null;
    const reason = condEl ? condEl.localName : '未知错误';
    let msg = '（' + reason + '）';
    if (reason === 'conflict') msg = '用户名已被占用';
    if (reason === 'not-acceptable') msg = '用户名或密码不符合服务器要求';
    if (reason === 'service-unavailable') msg = '服务器不支持 in-band 注册，请改用「打开网页注册」';
    if (reason === 'forbidden' || reason === 'not-allowed') msg = '服务器禁止 in-band 注册，请改用「打开网页注册」';
    return msg;
  }

  /** 第一步：连接服务器并获取注册表单
   *  返回 { hasCaptcha, captchaImageBase64, captchaFallbackUrl, instructions }
   *  服务器若不支持注册，reject
   */
  function fetchRegisterForm(domain, wsUrl) {
    // 清理上一次未完成的注册上下文
    if (registerCtx && registerCtx.ws) {
      try { registerCtx.ws.close(); } catch(e){}
    }
    registerCtx = null;

    const url = wsUrl || defaultWs(domain);
    return new Promise((resolve, reject) => {
      let ws;
      let settled = false;
      const timeout = setTimeout(() => {
        if (settled) return; settled = true;
        try { ws && ws.close(); } catch(e){}
        reject(new Error('获取表单超时'));
      }, 15000);

      try {
        ws = new WebSocket(url, ['xmpp']);
      } catch (e) {
        clearTimeout(timeout);
        reject(new Error('WebSocket 连接失败：' + e.message));
        return;
      }

      const fail = (msg) => {
        if (settled) return; settled = true;
        clearTimeout(timeout);
        try { ws.close(); } catch(e){}
        registerCtx = null;
        reject(new Error(msg));
      };

      ws.onerror = () => fail('WebSocket 连接失败：端点不可用或协议错误');
      ws.onclose = () => { if (!settled) fail('连接已关闭（服务器可能不支持 WebSocket）'); };

      ws.onopen = () => {
        try {
          ws.send(`<open xmlns="urn:ietf:params:xml:ns:xmpp-framing" to="${escapeXml(domain)}" version="1.0"/>`);
        } catch (e) { fail('发送握手帧失败：' + e.message); }
      };

      ws.onmessage = (ev) => {
        const txt = typeof ev.data === 'string' ? ev.data : '';
        const doc = new DOMParser().parseFromString(txt, 'text/xml');
        const root = doc.documentElement;
        if (!root) return;

        // 1. 收到 <open> 确认后，发注册表单查询
        if (root.localName === 'open') {
          ws.send(`<iq type="get" id="reg1"><query xmlns="jabber:iq:register"/></iq>`);
          return;
        }
        // 2. 跳过 features 帧
        if (root.localName === 'features' || root.localName === 'stream') return;

        // 3. 收到 IQ 响应
        if (root.localName === 'iq') {
          const type = root.getAttribute('type');
          const id = root.getAttribute('id');
          if (type === 'error') {
            fail('服务器拒绝注册' + parseError(doc));
            return;
          }
          if (id === 'reg1' && type === 'result') {
            // 解析表单字段（XEP-0004 data form + XEP-0231 BoB 图片）
            const query = root.getElementsByTagName('query')[0];
            const form = query ? query.getElementsByTagName('x')[0] : null;
            const fields = form ? Array.from(form.getElementsByTagName('field')) : [];

            // 提取 CAPTCHA 图片（urn:xmpp:bob data 元素，cid 匹配 ocr 字段的 media uri）
            let captchaImageBase64 = null;
            const dataEl = query ? query.getElementsByTagName('data')[0] : null;
            if (dataEl) {
              const cid = dataEl.getAttribute('cid') || '';
              const dataType = dataEl.getAttribute('type') || 'image/png';
              const b64 = (dataEl.textContent || '').trim();
              captchaImageBase64 = 'data:' + dataType + ';base64,' + b64;
            }

            // 提取关键字段
            const getField = (varName) => fields.find(f => f.getAttribute('var') === varName);
            const challengeField = getField('challenge');
            const sidField = getField('sid');
            const ocrField = getField('ocr');
            const fallbackUrlField = getField('captcha-fallback-url');
            const instructionsField = form ? form.getElementsByTagName('instructions')[0] : null;

            const hasCaptcha = !!(ocrField || captchaImageBase64);

            // 保存上下文，等用户提交
            registerCtx = {
              ws, domain,
              sid: sidField ? (sidField.getElementsByTagName('value')[0] || {}).textContent : 'reg1',
              challenge: challengeField ? (challengeField.getElementsByTagName('value')[0] || {}).textContent : '',
              hasCaptcha
            };

            if (settled) return; settled = true;
            clearTimeout(timeout);
            resolve({
              hasCaptcha,
              captchaImageBase64,
              captchaFallbackUrl: fallbackUrlField
                ? (fallbackUrlField.getElementsByTagName('value')[0] || {}).textContent.replace('@HOST@', domain)
                : null,
              instructions: instructionsField ? instructionsField.textContent : ''
            });
          }
        }
      };
    });
  }

  /** 第二步：提交注册表单
   *  根据服务器返回的表单字段，构造 XEP-0004 提交 IQ
   */
  function submitRegisterForm(username, password, captchaAnswer) {
    if (!registerCtx || !registerCtx.ws || registerCtx.ws.readyState !== WebSocket.OPEN) {
      return Promise.reject(new Error('注册会话已失效，请重新开始'));
    }
    const ctx = registerCtx;
    const ws = ctx.ws;

    return new Promise((resolve, reject) => {
      let settled = false;
      const timeout = setTimeout(() => {
        if (settled) return; settled = true;
        try { ws.close(); } catch(e){}
        registerCtx = null;
        reject(new Error('注册提交超时'));
      }, 15000);

      const fail = (msg) => {
        if (settled) return; settled = true;
        clearTimeout(timeout);
        try { ws.send('<close xmlns="urn:ietf:params:xml:ns:xmpp-framing"/>'); } catch(e){}
        setTimeout(() => { try { ws.close(); } catch(e){} }, 200);
        registerCtx = null;
        reject(new Error(msg));
      };

      ws.onmessage = (ev) => {
        const txt = typeof ev.data === 'string' ? ev.data : '';
        const doc = new DOMParser().parseFromString(txt, 'text/xml');
        const root = doc.documentElement;
        if (!root) return;
        if (root.localName !== 'iq') return;

        const type = root.getAttribute('type');
        const id = root.getAttribute('id');
        if (id !== 'reg2') return;

        if (type === 'result') {
          if (settled) return; settled = true;
          clearTimeout(timeout);
          try { ws.send('<close xmlns="urn:ietf:params:xml:ns:xmpp-framing"/>'); } catch(e){}
          setTimeout(() => { try { ws.close(); } catch(e){} }, 200);
          registerCtx = null;
          resolve(true);
        } else if (type === 'error') {
          fail('注册失败' + parseError(doc));
        }
      };

      // 构造 XEP-0004 提交 IQ
      // 字段：FORM_TYPE, username, password, challenge, sid, ocr（如果有 CAPTCHA）
      const fields = [
        `<field var="FORM_TYPE" type="hidden"><value>jabber:iq:register</value></field>`,
        `<field var="username"><value>${escapeXml(username)}</value></field>`,
        `<field var="password"><value>${escapeXml(password)}</value></field>`
      ];
      if (ctx.hasCaptcha) {
        if (ctx.challenge) fields.push(`<field var="challenge"><value>${escapeXml(ctx.challenge)}</value></field>`);
        fields.push(`<field var="sid"><value>${escapeXml(ctx.sid)}</value></field>`);
        if (captchaAnswer) fields.push(`<field var="ocr"><value>${escapeXml(captchaAnswer)}</value></field>`);
      }
      const setIq = `<iq type="set" id="reg2"><query xmlns="jabber:iq:register"><x type="submit" xmlns="jabber:x:data">${fields.join('')}</x></query></iq>`;
      try { ws.send(setIq); }
      catch (e) { fail('发送提交失败：' + e.message); }
    });
  }

  /** 取消注册（关闭 WebSocket，清理上下文） */
  function cancelRegister() {
    if (registerCtx && registerCtx.ws) {
      try {
        if (registerCtx.ws.readyState === WebSocket.OPEN) {
          registerCtx.ws.send('<close xmlns="urn:ietf:params:xml:ns:xmpp-framing"/>');
        }
        registerCtx.ws.close();
      } catch(e){}
    }
    registerCtx = null;
  }

  function escapeXml(s) {
    return String(s).replace(/[<>&'"]/g, c => ({'<':'&lt;','>':'&gt;','&':'&amp;',"'":'&apos;','"':'&quot;'}[c]));
  }

  return {
    login, logout, isConnected, getMyJid, onMessage, sendText,
    getOwnPublicKeyBase64, isSecured,
    fetchRegisterForm, submitRegisterForm, cancelRegister,
    SERVERS, defaultWs
  };
})();
