// ============================================================
// 猫捉老鼠 - P2P版本 (PeerJS WebRTC)
// 无需服务器，手机之间直接连接
// ============================================================

const PEER_PREFIX = 'catmouse-';

// PeerJS配置 - 自动检测本地服务器或使用云服务
function getPeerConfig() {
  // 检测是否有本地PeerJS服务器
  const localServerUrl = window.location.origin + '/peerjs';
  const isLocalServer = window.location.protocol === 'http:' || window.location.protocol === 'https:';

  const baseConfig = {
    iceServers: [
      { urls: 'stun:stun.l.google.com:19302' },
      { urls: 'stun:stun1.l.google.com:19302' },
      { urls: 'stun:stun2.l.google.com:19302' },
      { urls: 'stun:stun3.l.google.com:19302' }
    ]
  };

  // 如果从本地服务器打开，使用本地PeerJS信令服务
  if (isLocalServer && window.location.port) {
    return {
      debug: 0,
      host: window.location.hostname,
      port: parseInt(window.location.port),
      path: '/peerjs',
      config: baseConfig
    };
  }

  // 否则使用PeerJS云服务
  return { debug: 0, config: baseConfig };
}

// ==================== 全局状态 ====================
const state = {
  isHost: false,
  roomId: null,
  peerId: null,
  nickname: null,
  role: null,
  myId: null,
  center: null,
  radius: 500,
  catchRadius: 10,
  catCount: 1,
  gameStarted: false,
  startTime: null,
  myPosition: null,
  players: {},
  peer: null,
  connections: {},    // peerId -> DataConnection
  gameMap: null,
  createMap: null,
  markers: {},
  accuracyCircle: null,
  geofenceCircle: null,
  distanceLines: [],
  timerInterval: null,
  locationWatchId: null,
  wakeLock: null,
  caughtMice: []
};

// ==================== 工具函数 ====================
function showScreen(id) {
  document.querySelectorAll('.screen').forEach(s => s.classList.remove('active'));
  document.getElementById(id).classList.add('active');
}

function showToast(msg, type = 'info', duration = 3000) {
  const c = document.getElementById('toast-container');
  const t = document.createElement('div');
  t.className = `toast ${type}`;
  t.textContent = msg;
  c.appendChild(t);
  setTimeout(() => t.remove(), duration);
}

function calcDistance(lat1, lng1, lat2, lng2) {
  const R = 6371000;
  const dLat = (lat2 - lat1) * Math.PI / 180;
  const dLng = (lng2 - lng1) * Math.PI / 180;
  const a = Math.sin(dLat/2)**2 + Math.cos(lat1*Math.PI/180)*Math.cos(lat2*Math.PI/180)*Math.sin(dLng/2)**2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1-a));
}

function escapeHtml(str) {
  const d = document.createElement('div');
  d.textContent = str;
  return d.innerHTML;
}

function generateRoomId() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let id = '';
  for (let i = 0; i < 6; i++) id += chars[Math.floor(Math.random() * chars.length)];
  return id;
}

function generatePlayerId() {
  return 'p_' + Math.random().toString(36).substring(2, 8);
}

// ==================== P2P 连接层 ====================
function initHostPeer() {
  const roomId = generateRoomId();
  state.roomId = roomId;
  state.peerId = PEER_PREFIX + roomId;
  state.isHost = true;

  showConnectionStatus('正在创建房间...');

  state.peer = new Peer(state.peerId, getPeerConfig());

  state.peer.on('open', (id) => {
    console.log('房主Peer已开启:', id);
    showConnectionStatus('房间已创建，等待玩家加入', true);
    setupLobby();
  });

  state.peer.on('connection', (conn) => {
    handleIncomingConnection(conn);
  });

  state.peer.on('error', (err) => {
    console.error('PeerJS错误:', err);
    if (err.type === 'unavailable-id') {
      showToast('房间号冲突，请重试', 'error');
      state.roomId = null;
      showScreen('create-screen');
    } else if (err.type === 'network' || err.type === 'server-error') {
      showConnectionStatus('网络连接失败，请检查网络', false);
    }
  });

  state.peer.on('disconnected', () => {
    showConnectionStatus('连接断开，尝试重连...', false);
    setTimeout(() => {
      if (state.peer && !state.peer.destroyed) state.peer.reconnect();
    }, 3000);
  });
}

function initClientPeer(roomId) {
  state.roomId = roomId;
  state.isHost = false;
  state.peerId = PEER_PREFIX + roomId;

  showConnectionStatus('正在连接房间...');

  // 客户端用随机ID
  state.peer = new Peer(undefined, getPeerConfig());

  state.peer.on('open', (myId) => {
    console.log('客户端Peer已开启:', myId);
    state.myId = myId;
    showConnectionStatus('正在加入房间...', true);

    const conn = state.peer.connect(state.peerId, { reliable: true });
    conn.on('open', () => {
      console.log('已连接到房主');
      // 发送加入消息
      conn.send({
        type: 'join',
        nickname: state.nickname,
        playerId: state.myId
      });
      state.connections[state.peerId] = conn;
      setupConnHandlers(conn);
    });

    conn.on('error', (err) => {
      console.error('连接房主失败:', err);
      showToast('连接房主失败', 'error');
      showScreen('join-screen');
    });

    // 5秒超时
    setTimeout(() => {
      if (!conn.open) {
        showToast('连接超时，请检查房间号', 'error');
        showScreen('join-screen');
      }
    }, 10000);
  });

  state.peer.on('error', (err) => {
    console.error('PeerJS错误:', err);
    if (err.type === 'peer-unavailable') {
      showToast('房间不存在或已关闭', 'error');
      showScreen('join-screen');
    } else if (err.type === 'network' || err.type === 'server-error') {
      showConnectionStatus('网络连接失败', false);
    }
  });
}

function handleIncomingConnection(conn) {
  conn.on('open', () => {
    console.log('新玩家连接:', conn.peer);
    state.connections[conn.peer] = conn;
    setupConnHandlers(conn);
  });
}

function setupConnHandlers(conn) {
  conn.on('data', (data) => {
    handleNetMessage(data, conn.peer);
  });

  conn.on('close', () => {
    console.log('玩家断开:', conn.peer);
    delete state.connections[conn.peer];
    if (state.players[conn.peer]) {
      const name = state.players[conn.peer].nickname;
      delete state.players[conn.peer];
      removePlayerMarker(conn.peer);
      broadcastMsg({ type: 'playerLeft', playerId: conn.peer, nickname: name });
      updatePlayerList();
      showToast(`${name} 已离开`, 'warning');
    }
  });
}

// ==================== 消息处理 ====================
function handleNetMessage(msg, fromPeerId) {
  switch (msg.type) {
    case 'join':
      // 房主收到加入请求
      if (state.isHost) {
        const playerCount = Object.keys(state.players).length + 1; // +1 for host
        const isCat = playerCount <= state.catCount;
        state.players[fromPeerId] = {
          id: fromPeerId,
          nickname: msg.nickname,
          role: isCat ? 'cat' : 'mouse',
          caught: false,
          lat: null,
          lng: null
        };

        // 回复：房间信息
        const replyConn = state.connections[fromPeerId];
        if (replyConn && replyConn.open) {
          replyConn.send({
            type: 'joinAck',
            role: isCat ? 'cat' : 'mouse',
            center: state.center,
            radius: state.radius,
            catchRadius: state.catchRadius,
            roomName: state.roomName,
            hostNickname: state.nickname,
            playerList: getHostPlayerList()
          });
        }

        // 广播新玩家加入
        broadcastMsg({
          type: 'playerJoined',
          playerId: fromPeerId,
          nickname: msg.nickname,
          role: isCat ? 'cat' : 'mouse'
        });
        updatePlayerList();
        showToast(`${msg.nickname} 加入了房间 (${isCat ? '猫' : '老鼠'})`, 'success');
      }
      break;

    case 'joinAck':
      // 客户端收到加入确认
      state.role = msg.role;
      state.center = msg.center;
      state.radius = msg.radius;
      state.catchRadius = msg.catchRadius;
      state.roomName = msg.roomName;

      // 恢复玩家列表
      if (msg.playerList) {
        msg.playerList.forEach(p => {
          state.players[p.id] = p;
        });
      }
      // 加入房主信息
      state.players[state.peerId] = {
        id: state.peerId,
        nickname: msg.hostNickname,
        role: 'cat',
        caught: false,
        lat: null,
        lng: null,
        isHost: true
      };

      setupLobby();
      showConnectionStatus('已加入房间', true);
      break;

    case 'playerJoined':
      if (!state.isHost) {
        state.players[msg.playerId] = {
          id: msg.playerId,
          nickname: msg.nickname,
          role: msg.role,
          caught: false,
          lat: null,
          lng: null
        };
        updatePlayerList();
      }
      break;

    case 'playerLeft':
      delete state.players[msg.playerId];
      removePlayerMarker(msg.playerId);
      updatePlayerList();
      if (msg.nickname) showToast(`${msg.nickname} 离开了`, 'warning');
      break;

    case 'locationUpdate':
      if (state.players[msg.playerId]) {
        state.players[msg.playerId].lat = msg.lat;
        state.players[msg.playerId].lng = msg.lng;
      }
      if (state.gameStarted) {
        updatePlayerLocation(msg.playerId, msg.lat, msg.lng, msg.role, msg.nickname, msg.caught);
      }
      // 房主转发
      if (state.isHost) {
        relayMsg(msg, fromPeerId);
        // 服务端检查抓捕
        if (msg.role === 'cat') checkCatch();
      }
      break;

    case 'gameStart':
      state.gameStarted = true;
      state.startTime = msg.startTime;
      state.caughtMice = [];
      startGameView();
      break;

    case 'gameRestart':
      state.gameStarted = false;
      state.startTime = null;
      state.caughtMice = [];
      Object.values(state.players).forEach(p => p.caught = false);
      clearGameView();
      showScreen('lobby-screen');
      updatePlayerList();
      break;

    case 'gameEnd':
      showResult(msg.result);
      break;

    case 'mouseCaught':
      if (state.players[msg.mouseId]) {
        state.players[msg.mouseId].caught = true;
        updatePlayerMarkerStyle(msg.mouseId);
      }
      showToast(`${msg.mouseNickname} 被 ${msg.catNickname} 抓住了! (${msg.distance}m)`, 'catch', 4000);
      if (msg.allCaught) {
        setTimeout(() => showResult(msg.result), 1500);
      }
      break;

    case 'chat':
      appendChatMessage(msg);
      if (state.isHost) relayMsg(msg, fromPeerId);
      break;

    case 'syncState':
      // 房主定时同步完整状态(防止消息丢失)
      if (!state.isHost && msg.players) {
        Object.keys(msg.players).forEach(id => {
          if (!state.players[id]) state.players[id] = msg.players[id];
        });
        updatePlayerList();
      }
      break;
  }
}

function sendMsg(msg) {
  if (state.isHost) {
    // 房主直接处理自己的消息+广播
    handleNetMessage({ ...msg, playerId: 'host' }, 'host');
    broadcastMsg(msg);
  } else {
    // 客户端发送给房主
    const hostConn = state.connections[state.peerId];
    if (hostConn && hostConn.open) {
      hostConn.send(msg);
    } else {
      showToast('与房主断开连接', 'error');
    }
  }
}

function broadcastMsg(msg, excludePeerId) {
  if (!state.isHost) return;
  Object.keys(state.connections).forEach(peerId => {
    if (peerId !== excludePeerId) {
      const conn = state.connections[peerId];
      if (conn && conn.open) conn.send(msg);
    }
  });
}

function relayMsg(msg, fromPeerId) {
  if (!state.isHost) return;
  Object.keys(state.connections).forEach(peerId => {
    if (peerId !== fromPeerId) {
      const conn = state.connections[peerId];
      if (conn && conn.open) conn.send(msg);
    }
  });
}

function getHostPlayerList() {
  const list = [];
  // 房主自己
  list.push({
    id: 'host',
    nickname: state.nickname,
    role: state.catCount >= 1 ? 'cat' : 'mouse',
    caught: false,
    isHost: true
  });
  // 其他玩家
  Object.values(state.players).forEach(p => {
    list.push({ ...p });
  });
  return list;
}

function showConnectionStatus(text, ok) {
  const el = document.getElementById('connection-status');
  const txt = document.getElementById('conn-status-text');
  txt.textContent = text;
  txt.style.color = ok ? '#4ade80' : '#fbbf24';
  el.style.display = 'flex';
  if (ok) {
    setTimeout(() => { el.style.display = 'none'; }, 3000);
  }
}

// ==================== 创建房间 ====================
function adjustCatCount(delta) {
  const el = document.getElementById('cat-count-display');
  let val = parseInt(el.textContent) + delta;
  val = Math.max(1, Math.min(10, val));
  el.textContent = val;
  state.catCount = val;
}

function initCreateMap() {
  if (state.createMap) state.createMap.remove();

  state.createMap = L.map('create-map', {
    center: [39.9, 116.4],
    zoom: 14,
    zoomControl: true
  });

  L.tileLayer('https://webrd0{s}.is.autonavi.com/appmaptile?lang=zh_cn&size=1&scale=1&style=8&x={x}&y={y}&z={z}', {
    subdomains: ['1', '2', '3', '4'],
    maxZoom: 19
  }).addTo(state.createMap);

  // 尝试GPS定位当前位置
  if (navigator.geolocation) {
    navigator.geolocation.getCurrentPosition(pos => {
      const { latitude, longitude } = pos.coords;
      state.createMap.setView([latitude, longitude], 15);
      // 自动设为中心
      state.center = { lat: latitude, lng: longitude };
      updateCreateMapPreview(latitude, longitude, parseInt(document.getElementById('game-radius').value));
      document.getElementById('create-map-info').style.display = 'block';
    }, () => {}, { enableHighAccuracy: true, timeout: 5000 });
  }

  state.createMap.on('click', (e) => {
    const { lat, lng } = e.latlng;
    state.center = { lat, lng };
    document.getElementById('create-map-info').style.display = 'block';
    const radius = parseInt(document.getElementById('game-radius').value);
    updateCreateMapPreview(lat, lng, radius);
  });

  setTimeout(() => state.createMap.invalidateSize(), 300);
}

function updateCreateMapPreview(lat, lng, radius) {
  if (state.geofenceCircle) {
    state.geofenceCircle.setLatLng([lat, lng]);
    state.geofenceCircle.setRadius(radius);
  } else {
    state.geofenceCircle = L.circle([lat, lng], {
      radius, color: '#a855f7', fillColor: '#a855f7',
      fillOpacity: 0.12, weight: 2, dashArray: '8, 6'
    }).addTo(state.createMap);
  }
  state.createMap.setView([lat, lng], state.createMap.getZoom());
}

// ==================== 大厅 ====================
function setupLobby() {
  document.getElementById('room-id-text').textContent = state.roomId;
  document.getElementById('lobby-radius').textContent = state.radius;
  document.getElementById('lobby-catch-radius').textContent = state.catchRadius;
  document.getElementById('lobby-title').textContent = state.roomName || '猫捉老鼠';
  document.getElementById('lobby-connection-info').textContent = state.isHost ? '你是房主(主机)' : '已连接房主';

  // 房主显示控制
  document.getElementById('host-controls').style.display = state.isHost ? 'block' : 'none';

  // 角色提示
  const hint = document.getElementById('role-hint');
  if (state.role === 'cat') {
    hint.className = 'role-hint cat-hint';
    hint.textContent = '你是猫 🐱 追捕所有老鼠!';
  } else {
    hint.className = 'role-hint mouse-hint';
    hint.textContent = '你是老鼠 🐭 躲避猫的追捕!';
  }

  // 生成QR码
  generateQRCode();

  showScreen('lobby-screen');
  updatePlayerList();
}

function generateQRCode() {
  const url = window.location.origin + window.location.pathname + '#join=' + state.roomId;
  const img = document.getElementById('qr-code-img');
  img.src = `https://api.qrserver.com/v1/create-qr-code/?size=160x160&data=${encodeURIComponent(url)}&bgcolor=0a0a1a&color=a855f7`;
  img.style.display = 'block';
  img.style.borderRadius = '12px';
  img.style.border = '2px solid rgba(168,85,247,0.3)';
  img.onerror = () => { img.style.display = 'none'; };
}

function copyRoomId() {
  if (!state.roomId) return;
  const url = window.location.origin + window.location.pathname + '#join=' + state.roomId;
  const text = `来玩猫捉老鼠! 房间号: ${state.roomId} 打开链接加入: ${url}`;
  navigator.clipboard.writeText(text).then(() => {
    showToast('邀请信息已复制!', 'success');
  }).catch(() => {
    navigator.share({ title: '猫捉老鼠', text }).catch(() => {
      showToast('复制失败，请手动分享房间号: ' + state.roomId, 'warning');
    });
  });
}

function updatePlayerList() {
  const container = document.getElementById('player-list');
  container.innerHTML = '';

  const allPlayers = [];
  // 房主自己
  if (state.isHost) {
    allPlayers.push({
      id: 'host',
      nickname: state.nickname,
      role: state.catCount >= 1 ? 'cat' : 'mouse',
      caught: false,
      isHost: true
    });
  }
  // 其他玩家
  Object.values(state.players).forEach(p => allPlayers.push(p));

  document.getElementById('player-count').textContent = allPlayers.length;

  if (allPlayers.length === 0) {
    container.innerHTML = '<div style="text-align:center;color:#555;padding:20px;">等待玩家加入...</div>';
    return;
  }

  allPlayers.forEach(p => {
    const item = document.createElement('div');
    item.className = 'player-item';
    const emoji = p.role === 'cat' ? '🐱' : '🐭';
    const roleText = p.role === 'cat' ? '猫' : '老鼠';
    item.innerHTML = `
      <div class="player-avatar ${p.role}">${emoji}</div>
      <span class="player-name">${escapeHtml(p.nickname)}</span>
      <span class="player-role-tag ${p.role}">${roleText}</span>
      ${p.isHost ? '<span class="player-host-tag">房主</span>' : ''}
    `;
    container.appendChild(item);
  });
}

// ==================== 定位 ====================
function startLocationWatch() {
  if (!navigator.geolocation) {
    showToast('你的设备不支持定位', 'error');
    return;
  }

  navigator.geolocation.getCurrentPosition(
    pos => handlePosition(pos),
    err => handleLocationError(err),
    { enableHighAccuracy: true, timeout: 10000 }
  );

  state.locationWatchId = navigator.geolocation.watchPosition(
    pos => handlePosition(pos),
    err => handleLocationError(err),
    { enableHighAccuracy: true, timeout: 10000, maximumAge: 2000 }
  );
}

function stopLocationWatch() {
  if (state.locationWatchId !== null) {
    navigator.geolocation.clearWatch(state.locationWatchId);
    state.locationWatchId = null;
  }
}

function handlePosition(position) {
  const { latitude: lat, longitude: lng, accuracy } = position.coords;
  state.myPosition = { lat, lng, accuracy };

  if (state.gameStarted) {
    sendMsg({
      type: 'locationUpdate',
      playerId: state.isHost ? 'host' : state.myId,
      nickname: state.nickname,
      role: state.role,
      lat, lng,
      caught: false
    });
    updateMyMarker(lat, lng, accuracy);
  }
}

function handleLocationError(error) {
  switch (error.code) {
    case 1: showToast('请允许定位权限', 'error', 5000); break;
    case 2: showToast('无法获取位置', 'error'); break;
    case 3: showToast('定位超时', 'warning'); break;
  }
}

// ==================== WakeLock (防息屏) ====================
async function requestWakeLock() {
  try {
    if ('wakeLock' in navigator) {
      state.wakeLock = await navigator.wakeLock.request('screen');
      state.wakeLock.addEventListener('release', () => {
        console.log('WakeLock released');
      });
    }
  } catch (e) {
    console.log('WakeLock不可用:', e);
  }
}

function releaseWakeLock() {
  if (state.wakeLock) {
    state.wakeLock.release();
    state.wakeLock = null;
  }
}

// ==================== 游戏视图 ====================
function startGameView() {
  showScreen('game-screen');
  stopLocationWatch();
  startLocationWatch();
  requestWakeLock();

  if (!state.gameMap) initGameMap();

  // 角色标签
  const badge = document.getElementById('game-role-badge');
  if (state.role === 'cat') {
    badge.textContent = '🐱 猫';
    badge.className = 'role-badge cat-badge';
  } else {
    badge.textContent = '🐭 老鼠';
    badge.className = 'role-badge mouse-badge';
  }

  // 房主控制
  document.getElementById('game-host-controls').style.display = state.isHost ? 'flex' : 'none';

  startTimer();

  const viewCenter = state.myPosition
    ? [state.myPosition.lat, state.myPosition.lng]
    : [state.center.lat, state.center.lng];
  state.gameMap.setView(viewCenter, 16);

  showToast('游戏开始！注意安全！', 'warning', 4000);

  // 房主定时同步状态(降低消息丢失影响)
  if (state.isHost) {
    state._syncInterval = setInterval(() => {
      if (state.gameStarted) {
        broadcastMsg({
          type: 'syncState',
          players: Object.fromEntries(
            Object.entries(state.players).map(([id, p]) => [id, { id: p.id, nickname: p.nickname, role: p.role, caught: p.caught }])
          )
        });
      }
    }, 10000);
  }
}

function initGameMap() {
  state.gameMap = L.map('game-map', {
    center: [state.center.lat, state.center.lng],
    zoom: 16,
    zoomControl: true,
    attributionControl: false
  });

  L.tileLayer('https://webrd0{s}.is.autonavi.com/appmaptile?lang=zh_cn&size=1&scale=1&style=8&x={x}&y={y}&z={z}', {
    subdomains: ['1', '2', '3', '4'], maxZoom: 19
  }).addTo(state.gameMap);

  L.circle([state.center.lat, state.center.lng], {
    radius: state.radius,
    color: '#a855f7', fillColor: '#a855f7', fillOpacity: 0.06,
    weight: 2, dashArray: '10, 6'
  }).addTo(state.gameMap);

  setTimeout(() => state.gameMap.invalidateSize(), 100);
}

// ==================== 地图标记 ====================
function updateMyMarker(lat, lng, accuracy) {
  if (!state.gameMap) return;
  const myKey = state.isHost ? 'host' : state.myId;

  if (state.accuracyCircle) {
    state.accuracyCircle.setLatLng([lat, lng]);
    state.accuracyCircle.setRadius(accuracy);
  } else {
    state.accuracyCircle = L.circle([lat, lng], {
      radius: accuracy, color: '#ffd200', fillColor: '#ffd200',
      fillOpacity: 0.08, weight: 1
    }).addTo(state.gameMap);
  }

  const emoji = state.role === 'cat' ? '🐱' : '🐭';
  if (state.markers[myKey]) {
    state.markers[myKey].setLatLng([lat, lng]);
  } else {
    const html = createMarkerHtml(emoji, state.nickname, state.role === 'cat', false, true);
    const icon = L.divIcon({ html, className: 'custom-marker', iconSize: [40, 40], iconAnchor: [20, 20] });
    state.markers[myKey] = L.marker([lat, lng], { icon, zIndexOffset: 1000 }).addTo(state.gameMap);
  }

  updateDistanceInfo();
}

function updatePlayerLocation(id, lat, lng, role, nickname, caught) {
  if (!state.gameMap) return;

  const isMe = (state.isHost && id === 'host') || (!state.isHost && id === state.myId);
  if (isMe) return;

  const emoji = role === 'cat' ? '🐱' : '🐭';

  if (state.markers[id]) {
    state.markers[id].setLatLng([lat, lng]);
    if (caught) updatePlayerMarkerStyle(id);
  } else {
    const html = createMarkerHtml(emoji, nickname, role === 'cat', caught, false);
    const icon = L.divIcon({ html, className: 'custom-marker', iconSize: [40, 40], iconAnchor: [20, 20] });
    state.markers[id] = L.marker([lat, lng], { icon }).addTo(state.gameMap);
  }

  updateDistanceInfo();
}

function createMarkerHtml(emoji, name, isCat, caught, isMe) {
  let cls = isCat ? 'cat-marker' : 'mouse-marker';
  if (isMe) cls += ' me-marker';
  if (caught) cls += ' caught-marker';
  return `<div class="marker-dot ${cls}">${caught ? '❌' : emoji}<div class="marker-name">${escapeHtml(name)}</div></div>`;
}

function updatePlayerMarkerStyle(id) {
  const m = state.markers[id];
  const p = state.players[id];
  if (!m || !p) return;
  const emoji = p.role === 'cat' ? '🐱' : '🐭';
  const isMe = (state.isHost && id === 'host') || (!state.isHost && id === state.myId);
  const html = createMarkerHtml(emoji, p.nickname, p.role === 'cat', p.caught, isMe);
  m.setIcon(L.divIcon({ html, className: 'custom-marker', iconSize: [40, 40], iconAnchor: [20, 20] }));
}

function removePlayerMarker(id) {
  if (state.markers[id] && state.gameMap) {
    state.gameMap.removeLayer(state.markers[id]);
    delete state.markers[id];
  }
}

// ==================== 距离信息 ====================
function updateDistanceInfo() {
  if (!state.myPosition || !state.gameStarted) return;

  const container = document.getElementById('distance-info');
  container.innerHTML = '';

  // 清除旧连线
  state.distanceLines.forEach(l => state.gameMap && state.gameMap.removeLayer(l));
  state.distanceLines = [];

  const myKey = state.isHost ? 'host' : state.myId;
  const allPlayers = [];

  // 添加自己以外的所有人
  Object.entries(state.players).forEach(([id, p]) => {
    if (id !== myKey) allPlayers.push({ id, ...p });
  });

  allPlayers.forEach(p => {
    if (!state.markers[p.id] || !p.lat) return;
    const pos = state.markers[p.id].getLatLng();
    const dist = calcDistance(state.myPosition.lat, state.myPosition.lng, pos.lat, pos.lng);
    const distStr = dist >= 1000 ? (dist/1000).toFixed(1)+'km' : Math.round(dist)+'m';

    let distClass = 'far';
    if (dist < 50) distClass = 'close';
    else if (dist < 200) distClass = 'medium';

    const item = document.createElement('div');
    item.className = 'distance-item';
    item.style.cursor = 'pointer';
    item.onclick = () => state.gameMap && state.gameMap.setView(pos, 17);

    if (p.caught) {
      item.innerHTML = `<div class="distance-player"><span class="distance-emoji">${p.role==='cat'?'🐱':'🐭'}</span><span class="distance-name">${escapeHtml(p.nickname)}</span></div><span class="caught-tag">已落网</span>`;
    } else {
      item.innerHTML = `<div class="distance-player"><span class="distance-emoji">${p.role==='cat'?'🐱':'🐭'}</span><span class="distance-name">${escapeHtml(p.nickname)}</span></div><span class="distance-value ${distClass}">${distStr}</span>`;
    }
    container.appendChild(item);

    // 猫鼠连线
    const iAmCat = state.role === 'cat';
    const targetIsCat = p.role === 'cat';
    if (iAmCat !== targetIsCat && !p.caught) {
      const isClose = dist < 50;
      const line = L.polyline([[state.myPosition.lat, state.myPosition.lng], [pos.lat, pos.lng]], {
        color: isClose ? '#ef4444' : 'rgba(255,255,255,0.12)',
        weight: isClose ? 3 : 1,
        dashArray: isClose ? null : '5, 8',
        opacity: isClose ? 0.8 : 0.4
      }).addTo(state.gameMap);
      state.distanceLines.push(line);

      if (isClose && iAmCat) {
        const circle = L.circle([pos.lat, pos.lng], {
          radius: state.catchRadius, color: '#ef4444',
          fillColor: '#ef4444', fillOpacity: 0.15, weight: 1
        }).addTo(state.gameMap);
        state.distanceLines.push(circle);
      }
    }
  });
}

// ==================== 抓捕检测 (房主执行) ====================
function checkCatch() {
  if (!state.isHost) return;

  const cats = [];
  const mice = [];

  // 房主自己
  if (state.role === 'cat' && state.myPosition) {
    cats.push({ id: 'host', nickname: state.nickname, lat: state.myPosition.lat, lng: state.myPosition.lng });
  }
  // 其他玩家
  Object.values(state.players).forEach(p => {
    if (p.role === 'cat' && p.lat) cats.push({ id: p.id, nickname: p.nickname, lat: p.lat, lng: p.lng });
    if (p.role === 'mouse' && !p.caught && p.lat) mice.push({ id: p.id, nickname: p.nickname, lat: p.lat, lng: p.lng });
  });

  cats.forEach(cat => {
    mice.forEach(mouse => {
      const dist = calcDistance(cat.lat, cat.lng, mouse.lat, mouse.lng);
      if (dist <= state.catchRadius) {
        // 标记被抓
        if (state.players[mouse.id]) state.players[mouse.id].caught = true;
        if (state.markers[mouse.id]) updatePlayerMarkerStyle(mouse.id);

        state.caughtMice.push({
          nickname: mouse.nickname,
          caughtAt: Date.now(),
          caughtBy: cat.nickname,
          distance: Math.round(dist)
        });

        const catchMsg = {
          type: 'mouseCaught',
          mouseId: mouse.id,
          mouseNickname: mouse.nickname,
          catNickname: cat.nickname,
          distance: Math.round(dist),
          allCaught: false,
          result: null
        };

        // 检查是否全部被抓
        const aliveMice = Object.values(state.players).filter(p => p.role === 'mouse' && !p.caught);
        if (aliveMice.length === 0) {
          catchMsg.allCaught = true;
          catchMsg.result = {
            title: '猫获胜!',
            stats: `全部老鼠已落网! 共抓获 ${state.caughtMice.length} 只`,
            caughtMice: [...state.caughtMice],
            duration: Date.now() - state.startTime
          };
        }

        broadcastMsg(catchMsg);
        handleNetMessage(catchMsg, 'host');
      }
    });
  });
}

// ==================== 游戏控制 ====================
function startTimer() {
  if (state.timerInterval) clearInterval(state.timerInterval);
  state.timerInterval = setInterval(() => {
    if (!state.startTime) return;
    const elapsed = Date.now() - state.startTime;
    const secs = Math.floor(elapsed / 1000);
    document.getElementById('game-timer').textContent =
      `${String(Math.floor(secs/60)).padStart(2,'0')}:${String(secs%60).padStart(2,'0')}`;
  }, 1000);
}

function endGame() {
  if (!state.isHost) return;
  const result = {
    title: '游戏结束',
    stats: `抓获 ${state.caughtMice.length} 只老鼠`,
    caughtMice: [...state.caughtMice],
    duration: Date.now() - state.startTime
  };
  broadcastMsg({ type: 'gameEnd', result });
  handleNetMessage({ type: 'gameEnd', result }, 'host');
}

function restartGame() {
  if (!state.isHost) return;
  state.gameStarted = false;
  state.startTime = null;
  state.caughtMice = [];
  Object.values(state.players).forEach(p => p.caught = false);
  clearGameView();
  showScreen('lobby-screen');
  updatePlayerList();
  broadcastMsg({ type: 'gameRestart' });
  showToast('游戏已重置', 'info');
}

function backToLobby() {
  clearGameView();
  showScreen('lobby-screen');
  updatePlayerList();
}

function clearGameView() {
  stopTimer();
  releaseWakeLock();
  if (state._syncInterval) clearInterval(state._syncInterval);
  stopLocationWatch();
  Object.values(state.markers).forEach(m => state.gameMap && state.gameMap.removeLayer(m));
  state.markers = {};
  state.distanceLines.forEach(l => state.gameMap && state.gameMap.removeLayer(l));
  state.distanceLines = [];
  if (state.accuracyCircle && state.gameMap) {
    state.gameMap.removeLayer(state.accuracyCircle);
    state.accuracyCircle = null;
  }
}

function stopTimer() {
  if (state.timerInterval) {
    clearInterval(state.timerInterval);
    state.timerInterval = null;
  }
}

function toggleBottomPanel() {
  const c = document.getElementById('panel-content');
  const a = document.getElementById('panel-arrow');
  c.classList.toggle('collapsed');
  a.textContent = c.classList.contains('collapsed') ? '▼' : '▲';
  // 刷新地图大小
  if (state.gameMap) setTimeout(() => state.gameMap.invalidateSize(), 350);
}

// ==================== 聊天 ====================
function sendChat() {
  const input = document.getElementById('chat-input');
  const msg = input.value.trim();
  if (!msg) return;
  sendMsg({
    type: 'chat',
    nickname: state.nickname,
    role: state.role,
    message: msg
  });
  input.value = '';
}

function appendChatMessage(data) {
  const c = document.getElementById('chat-messages');
  const d = document.createElement('div');
  d.className = 'chat-msg';
  const nc = data.role === 'cat' ? 'cat-nick' : 'mouse-nick';
  const emoji = data.role === 'cat' ? '🐱' : '🐭';
  d.innerHTML = `<span class="chat-nick ${nc}">${escapeHtml(data.nickname)}</span> ${emoji} <span class="chat-text">${escapeHtml(data.message)}</span>`;
  c.appendChild(d);
  c.scrollTop = c.scrollHeight;
}

// ==================== 结果页 ====================
function showResult(data) {
  state.gameStarted = false;
  stopTimer();
  releaseWakeLock();

  document.getElementById('result-title').textContent = data.title || '游戏结束';
  document.getElementById('result-stats').textContent = data.stats || '';

  const list = document.getElementById('result-list');
  list.innerHTML = '';
  if (data.caughtMice && data.caughtMice.length > 0) {
    const h = document.createElement('h3');
    h.textContent = '抓捕记录';
    h.style.cssText = 'text-align:center;color:#a0a0c0;margin:16px 0 8px;';
    list.appendChild(h);
    data.caughtMice.forEach((m, i) => {
      const d = document.createElement('div');
      d.className = 'result-player';
      d.innerHTML = `<span>${i+1}.</span><span>🐭 ${escapeHtml(m.nickname)}</span><span style="color:#a0a0c0;font-size:13px;">被 ${escapeHtml(m.caughtBy)} 抓获 (${m.distance}m)</span>`;
      list.appendChild(d);
    });
  }
  showScreen('result-screen');
}

// ==================== PWA安装 ====================
let deferredPrompt = null;
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  deferredPrompt = e;
  document.getElementById('pwa-install-banner').style.display = 'block';
});

// ==================== 初始化 ====================
document.addEventListener('DOMContentLoaded', () => {
  // 注册Service Worker
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  }

  // PWA安装按钮
  document.getElementById('btn-install-pwa').addEventListener('click', () => {
    if (deferredPrompt) {
      deferredPrompt.prompt();
      deferredPrompt.userChoice.then(r => {
        if (r.outcome === 'accepted') showToast('安装成功!', 'success');
        deferredPrompt = null;
        document.getElementById('pwa-install-banner').style.display = 'none';
      });
    }
  });

  // 检查URL中的房间号
  const hash = window.location.hash;
  if (hash.startsWith('#join=')) {
    const roomId = hash.substring(6).toUpperCase();
    document.getElementById('join-room-id').value = roomId;
    showScreen('join-screen');
  }

  // ========== 首页按钮 ==========
  document.getElementById('btn-create').addEventListener('click', () => {
    showScreen('create-screen');
    setTimeout(initCreateMap, 200);
  });

  document.getElementById('btn-join').addEventListener('click', () => {
    showScreen('join-screen');
  });

  // ========== 创建房间 ==========
  document.getElementById('game-radius').addEventListener('input', e => {
    document.getElementById('game-radius-display').textContent = e.target.value;
    if (state.center) updateCreateMapPreview(state.center.lat, state.center.lng, parseInt(e.target.value));
  });

  document.getElementById('catch-radius').addEventListener('input', e => {
    document.getElementById('catch-radius-display').textContent = e.target.value;
  });

  document.getElementById('btn-confirm-create').addEventListener('click', () => {
    const roomName = document.getElementById('room-name').value.trim() || '猫捉老鼠';
    const nick = document.getElementById('host-nickname').value.trim() || '房主';

    if (!state.center) {
      showToast('请在地图上点击选择游戏中心点', 'warning');
      return;
    }

    state.roomName = roomName;
    state.nickname = nick;
    state.catCount = parseInt(document.getElementById('cat-count-display').textContent);
    state.radius = parseInt(document.getElementById('game-radius').value);
    state.catchRadius = parseInt(document.getElementById('catch-radius').value);
    state.role = 'cat'; // 房主默认是猫(第一个)

    initHostPeer();
  });

  // ========== 加入房间 ==========
  document.getElementById('join-room-id').addEventListener('input', e => {
    e.target.value = e.target.value.toUpperCase();
  });

  document.getElementById('btn-confirm-join').addEventListener('click', () => {
    const roomId = document.getElementById('join-room-id').value.trim();
    const nickname = document.getElementById('join-nickname').value.trim();

    if (!roomId || roomId.length < 4) { showToast('请输入正确的房间号', 'warning'); return; }
    if (!nickname) { showToast('请输入昵称', 'warning'); return; }

    state.nickname = nickname;
    initClientPeer(roomId);
  });

  // ========== 开始游戏 ==========
  document.getElementById('btn-start-game').addEventListener('click', () => {
    state.gameStarted = true;
    state.startTime = Date.now();
    state.caughtMice = [];

    broadcastMsg({ type: 'gameStart', startTime: state.startTime });
    startGameView();
  });

  // ========== 聊天回车 ==========
  document.getElementById('chat-input').addEventListener('keypress', e => {
    if (e.key === 'Enter') sendChat();
  });

  // ========== 页面可见性 ==========
  document.addEventListener('visibilitychange', () => {
    if (document.hidden && state.gameStarted) {
      // 尝试保持WakeLock
    } else if (!document.hidden && state.wakeLock && state.wakeLock.released) {
      requestWakeLock();
    }
  });
});
