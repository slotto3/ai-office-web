/* AI 비서실 대시보드 — app.js
 * 비밀값 없음. 세션 토큰은 sessionStorage 에만 둡니다.
 */
(function () {
  'use strict';

  var cfg = window.AI_OFFICE_CONFIG || {};
  var RELAY_URL = String(cfg.RELAY_URL || '').replace(/\/+$/, '');
  var CLIENT_ID = String(cfg.GOOGLE_CLIENT_ID || '');

  var SESSION_KEY = 'ai-office.session';
  var TURNS_KEY = 'ai-office.meeting-turns';
  var DESK_POLL_MS = 25000;
  var ROOM_POLL_MS = 28000;
  var TURN_OPTIONS = [4, 6, 8];

  var state = {
    token: '',
    email: '',
    feed: [],
    target: 'muse',
    mode: 'single',
    turns: 4,
    acked: {},
    hideAt: 0,
    timers: [],
    running: false,
    googleReady: false,
    sending: false
  };

  // ------------------------------------------------------------------ 도우미
  function $(sel, root) { return (root || document).querySelector(sel); }
  function $$(sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); }

  function escapeHtml(text) {
    return String(text === null || text === undefined ? '' : text).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function timeLabel(iso) {
    if (!iso) return '';
    var d = new Date(iso);
    if (isNaN(d.getTime())) return '';
    var hh = String(d.getHours()).padStart(2, '0');
    var mm = String(d.getMinutes()).padStart(2, '0');
    return hh + ':' + mm;
  }

  function speakerName(who) {
    if (who === 'pickle') return '피클AI';
    if (who === 'muse') return '메타 뮤즈';
    return '나';
  }

  function speakerEmoji(who) {
    if (who === 'pickle') return '🥒';
    if (who === 'muse') return '🎵';
    return '🙋';
  }

  function replySource(item) {
    return item && item.source === 'pickle' ? 'pickle' : 'muse';
  }

  var HEADER_RE = /^\[자동 회의\s*\d+\s*\/\s*\d+\]\s*(?:주제\s*[:：]\s*)?/;

  function stripHeader(message) {
    var text = String(message || '');
    if (!HEADER_RE.test(text)) return text;
    return text.replace(HEADER_RE, '').split('\n')[0].trim();
  }

  function topicOf(item) {
    if (item && item.topic) return item.topic;
    return stripHeader(item && item.message);
  }

  function sortByTime(items) {
    return items.slice().sort(function (a, b) {
      return String(a.created_at || '').localeCompare(String(b.created_at || ''));
    });
  }

  function toast(message) {
    var el = $('#toast');
    el.textContent = message;
    el.hidden = false;
    clearTimeout(toast._timer);
    toast._timer = setTimeout(function () { el.hidden = true; }, 4200);
  }

  function HttpError(status, message) {
    this.status = status;
    this.message = message;
  }
  HttpError.prototype = Object.create(Error.prototype);

  // ------------------------------------------------------------------ API
  function api(path, options) {
    options = options || {};
    if (!RELAY_URL) return Promise.reject(new HttpError(0, 'config.js 에 RELAY_URL 이 없습니다.'));
    var headers = { Accept: 'application/json' };
    if (options.body !== undefined) headers['Content-Type'] = 'application/json';
    if (state.token) headers.Authorization = 'Bearer ' + state.token;
    return fetch(RELAY_URL + path, {
      method: options.method || 'GET',
      headers: headers,
      body: options.body === undefined ? undefined : JSON.stringify(options.body)
    }).catch(function () {
      throw new HttpError(0, '서버에 연결할 수 없습니다. 잠시 뒤 다시 시도해 주세요.');
    }).then(function (res) {
      if (res.status === 401 && !options.skipUnauthorized) {
        handleUnauthorized();
        throw new HttpError(401, '세션이 만료되었습니다. 다시 로그인해 주세요.');
      }
      return res.text().then(function (text) {
        var data = null;
        try { data = text ? JSON.parse(text) : null; } catch (e) { data = null; }
        if (!res.ok) {
          var detail = data && data.detail;
          if (Array.isArray(detail)) detail = detail.map(function (d) { return d.msg || ''; }).join(', ');
          if (res.status === 429) detail = '요청이 너무 많아요. ' + (res.headers.get('Retry-After') || '잠시') + '초 뒤 다시 시도해 주세요.';
          throw new HttpError(res.status, detail || ('요청 실패 (' + res.status + ')'));
        }
        return data;
      });
    });
  }

  // ------------------------------------------------------------------ 세션
  function saveSession(payload) {
    state.token = payload.token;
    state.email = payload.email || '';
    try { sessionStorage.setItem(SESSION_KEY, JSON.stringify(payload)); } catch (e) { /* 무시 */ }
  }

  function loadSession() {
    try {
      var raw = sessionStorage.getItem(SESSION_KEY);
      if (!raw) return null;
      var data = JSON.parse(raw);
      if (!data || !data.token) return null;
      if (data.expires_at && new Date(data.expires_at).getTime() <= Date.now()) return null;
      return data;
    } catch (e) { return null; }
  }

  function clearSession() {
    state.token = '';
    state.email = '';
    try { sessionStorage.removeItem(SESSION_KEY); } catch (e) { /* 무시 */ }
  }

  function handleUnauthorized() {
    clearSession();
    stopTimers();
    showGate('세션이 만료되었습니다. 다시 로그인해 주세요.', true);
  }

  // ------------------------------------------------------------------ 화면 전환
  function showGate(message, isError) {
    state.running = false;
    $('#app').hidden = true;
    $('#gate').hidden = false;
    var status = $('#gate-status');
    status.textContent = message || 'Google 계정으로 로그인하면 시작됩니다.';
    status.classList.toggle('is-error', !!isError);
    renderGoogleButton();
  }

  function showApp() {
    $('#gate').hidden = true;
    $('#app').hidden = false;
    $('#me-email').textContent = state.email;
    state.running = true;
  }

  // ------------------------------------------------------------------ Google 로그인
  function renderGoogleButton() {
    var holder = $('#google-button');
    if (!holder) return;
    holder.innerHTML = '';
    if (!CLIENT_ID || CLIENT_ID.indexOf('YOUR_GOOGLE_CLIENT_ID') === 0) {
      var note = document.createElement('p');
      note.className = 'gate-status is-error';
      note.textContent = 'config.js 에 GOOGLE_CLIENT_ID 를 넣어 주세요.';
      holder.appendChild(note);
      return;
    }
    if (!window.google || !window.google.accounts || !window.google.accounts.id) return;
    try {
      window.google.accounts.id.initialize({
        client_id: CLIENT_ID,
        callback: onCredential,
        auto_select: false,
        cancel_on_tap_outside: true,
        ux_mode: 'popup'
      });
      window.google.accounts.id.renderButton(holder, {
        theme: 'outline',
        size: 'large',
        shape: 'pill',
        text: 'signin_with',
        locale: 'ko',
        width: 280
      });
      state.googleReady = true;
    } catch (e) {
      toast('Google 로그인을 준비하지 못했습니다.');
    }
  }

  function waitForGoogle(attempt) {
    attempt = attempt || 0;
    if (window.google && window.google.accounts && window.google.accounts.id) {
      renderGoogleButton();
      return;
    }
    if (attempt > 40) return;
    setTimeout(function () { waitForGoogle(attempt + 1); }, 250);
  }

  function onCredential(response) {
    if (!response || !response.credential) {
      toast('Google 로그인 정보를 받지 못했습니다.');
      return;
    }
    $('#gate-status').textContent = '확인 중…';
    api('/api/auth/google', { method: 'POST', body: { id_token: response.credential }, skipUnauthorized: true })
      .then(function (data) {
        saveSession(data);
        showApp();
        return refreshFeed();
      })
      .then(function () {
        startTimers();
        $('#gate-status').classList.remove('is-error');
      })
      .catch(function (error) {
        var message = error && error.message ? error.message : '로그인에 실패했습니다.';
        showGate(message, true);
      });
  }

  function logout() {
    clearSession();
    stopTimers();
    state.feed = [];
    state.acked = {};
    if (window.google && window.google.accounts && window.google.accounts.id) {
      try { window.google.accounts.id.disableAutoSelect(); } catch (e) { /* 무시 */ }
    }
    showGate('로그아웃했습니다.', false);
  }

  // ------------------------------------------------------------------ 탭
  function switchTab(tab) {
    $$('.tab').forEach(function (button) {
      var active = button.dataset.tab === tab;
      button.classList.toggle('is-active', active);
      button.setAttribute('aria-selected', active ? 'true' : 'false');
    });
    $('#pane-desk').hidden = tab !== 'desk';
    $('#pane-room').hidden = tab !== 'room';
    if (tab === 'room') {
      refreshFeed().catch(function () { /* 무시 */ });
    } else {
      pollDeskReplies().catch(function () { /* 무시 */ });
    }
  }

  // ------------------------------------------------------------------ 데이터
  function refreshFeed() {
    if (!state.running) return Promise.resolve();
    return api('/api/agent-chat/feed?limit=100').then(function (data) {
      state.feed = sortByTime((data && data.items) || []);
      renderDesk();
      renderRoom();
      updateStatuses();
    }).catch(function (error) {
      if (error.status !== 401) toast(error.message);
    });
  }

  function mergeItems(items) {
    var map = {};
    state.feed.forEach(function (item) { map[item.id] = item; });
    items.forEach(function (item) { map[item.id] = item; });
    state.feed = sortByTime(Object.keys(map).map(function (key) { return map[key]; }));
  }

  function pollDeskReplies() {
    if (!state.running || !state.token) return Promise.resolve();
    if (document.hidden) return Promise.resolve();
    var since = state.lastPoll || '';
    return api('/api/muse-chat/replies?source=web&source=pickle&limit=50' + (since ? '&since=' + encodeURIComponent(since) : ''))
      .then(function (data) {
        var items = (data && data.items) || [];
        state.lastPoll = (data && data.time) || since;
        if (!items.length) return;
        mergeItems(items);
        renderDesk();
        renderRoom();
        updateStatuses();
        items.forEach(function (item) {
          if (state.acked[item.id]) return;
          state.acked[item.id] = true;
          api('/api/muse-chat/ack', { method: 'POST', body: { id: item.id } }).catch(function () { /* 무시 */ });
        });
      })
      .catch(function (error) {
        if (error.status !== 401) toast(error.message);
      });
  }

  function startTimers() {
    stopTimers();
    state.timers.push(setInterval(function () { pollDeskReplies(); }, DESK_POLL_MS));
    state.timers.push(setInterval(function () { refreshFeed(); }, ROOM_POLL_MS));
  }

  function stopTimers() {
    state.timers.forEach(function (id) { clearInterval(id); });
    state.timers = [];
  }

  // ------------------------------------------------------------------ 비서실 지시
  function deskItems() {
    return state.feed.filter(function (item) {
      return (item.max_turns || 1) === 1 && (item.source === 'web' || item.source === 'pickle');
    });
  }

  function renderDesk() {
    var list = $('#desk-list');
    var items = deskItems();
    $('#desk-empty').hidden = items.length > 0;
    list.innerHTML = items.map(function (item) {
      var target = item.target === 'pickle' ? '피클AI' : '메타 뮤즈';
      var responder = speakerName(replySource(item));
      var answer = item.reply
        ? '<p class="desk-a">' + escapeHtml(item.reply) + '</p>'
        : '<p class="desk-wait">' + escapeHtml(responder) + '가 답을 준비하고 있어요</p>';
      return '' +
        '<li class="desk-card">' +
          '<div class="desk-head">' +
            '<span class="desk-target">' + escapeHtml(target) + '에게</span>' +
            '<span class="desk-time">' + escapeHtml(timeLabel(item.created_at)) + '</span>' +
          '</div>' +
          '<p class="desk-q">' + escapeHtml(topicOf(item)) + '</p>' +
          answer +
        '</li>';
    }).join('');
  }

  // ------------------------------------------------------------------ 채팅방
  function bubbleRow(who, text, tag, iso) {
    return '' +
      '<div class="row ' + who + '">' +
        '<div class="avatar" aria-hidden="true">' + speakerEmoji(who) + '</div>' +
        '<div class="bubble">' +
          '<div class="bubble-head"><span>' + escapeHtml(speakerName(who)) + '</span>' +
            (tag ? '<span class="turn-tag">' + escapeHtml(tag) + '</span>' : '') +
          '</div>' +
          '<p class="bubble-text">' + escapeHtml(text) + '</p>' +
          '<div class="bubble-foot"><span>' + escapeHtml(timeLabel(iso)) + '</span></div>' +
        '</div>' +
      '</div>';
  }

  function typingRow(who) {
    return '' +
      '<div class="typing"><span class="dot"></span><span class="dot"></span><span class="dot"></span>' +
      '<span>' + escapeHtml(speakerName(who)) + ' 답변 작성 중</span></div>';
  }

  function renderRoom() {
    var stream = $('#room-stream');
    if (!stream) return;
    var items = state.feed.filter(function (item) {
      if (!state.hideAt) return true;
      var t = Date.parse(item.created_at || '');
      return isNaN(t) ? true : t >= state.hideAt;
    });
    $('#room-empty').hidden = items.length > 0;
    $('#room-restore').hidden = !state.hideAt;

    var html = items.map(function (item) {
      var maxTurns = item.max_turns || 1;
      var turn = item.turn_index || 1;
      var meeting = maxTurns > 1;
      var tag = meeting ? '🤝 ' + turn + '/' + maxTurns : '';
      var parts = [];

      if (meeting && turn > 1) {
        // 2턴 이후 중계문은 가운데 한 줄 배지로 접는다.
        parts.push('' +
          '<details class="relay">' +
            '<summary>🤝 회의 ' + turn + '/' + maxTurns + ' · ' + escapeHtml(speakerName(replySource(item))) + '에게 전달 중</summary>' +
            '<pre>' + escapeHtml(item.message || '') + '</pre>' +
          '</details>');
      } else {
        var text = meeting ? topicOf(item) : (item.message || '');
        parts.push(bubbleRow('me', text, tag, item.created_at));
      }

      if (item.reply) {
        parts.push(bubbleRow(replySource(item), item.reply, tag, item.replied_at));
      } else if (item.status === 'pending') {
        parts.push(typingRow(replySource(item)));
      }
      return parts.join('');
    }).join('');

    stream.innerHTML = html;
    scrollToLatest();
  }

  function scrollToLatest() {
    var stream = $('#room-stream');
    if (!stream) return;
    stream.scrollTop = stream.scrollHeight;
  }

  function updateStatuses() {
    var pending = state.feed.filter(function (item) { return item.status === 'pending'; });
    var roomStatus = $('#room-status');
    if (pending.length) {
      var next = pending[0];
      var who = speakerName(replySource(next));
      var meetingTag = (next.max_turns || 1) > 1 ? ' · 회의 ' + (next.turn_index || 1) + '/' + next.max_turns : '';
      roomStatus.textContent = '다음 답변을 기다려요 · ' + who + meetingTag;
    } else {
      roomStatus.textContent = '대화가 정리된 상태예요';
    }

    var deskPending = deskItems().filter(function (item) { return item.status === 'pending'; });
    $('#desk-status').textContent = deskPending.length
      ? '답을 기다리는 중 · ' + speakerName(replySource(deskPending[0]))
      : '대기 중 · 25초마다 새 답을 확인해요';
  }

  // ------------------------------------------------------------------ 보내기
  function sendMessage(pane) {
    if (state.sending) return;
    var input = pane === 'desk' ? $('#desk-input') : $('#room-input');
    var text = (input.value || '').trim();
    if (!text) { input.focus(); return; }

    var meetingTurns = 1;
    if (pane === 'room' && state.mode === 'meeting') meetingTurns = state.turns;

    var button = pane === 'desk' ? $('#desk-send') : $('#room-send');
    state.sending = true;
    button.disabled = true;
    button.textContent = '보내는 중';

    api('/api/muse-chat/send', {
      method: 'POST',
      body: {
        message: text,
        meeting_turns: meetingTurns,
        target: pane === 'desk' ? state.target : 'muse'
      }
    }).then(function (data) {
      input.value = '';
      autosize(input);
      if (data && data.item) {
        mergeItems([data.item]);
        renderDesk();
        renderRoom();
        updateStatuses();
      }
      if (pane === 'desk') {
        toast('지시를 보냈어요. 답이 오면 바로 보여 드릴게요.');
      } else if (meetingTurns > 1) {
        toast(meetingTurns + '턴 회의를 시작했어요.');
      }
      return refreshFeed();
    }).catch(function (error) {
      toast(error.message || '보내지 못했습니다.');
    }).then(function () {
      state.sending = false;
      button.disabled = false;
      button.textContent = '보내기';
      input.focus();
    });
  }

  // ------------------------------------------------------------------ 입력창
  function autosize(textarea) {
    textarea.style.height = 'auto';
    textarea.style.height = Math.min(textarea.scrollHeight, 160) + 'px';
  }

  function applyTarget(target) {
    state.target = target === 'pickle' ? 'pickle' : 'muse';
    $$('#target-chips .chip').forEach(function (chip) {
      chip.classList.toggle('is-active', chip.dataset.target === state.target);
    });
  }

  function applyMode(mode) {
    state.mode = mode === 'meeting' ? 'meeting' : 'single';
    $$('.mode').forEach(function (button) {
      button.classList.toggle('is-active', button.dataset.mode === state.mode);
    });
    $('#turn-pills').hidden = state.mode !== 'meeting';
    applyTurns(state.turns);
  }

  function applyTurns(turns) {
    var value = TURN_OPTIONS.indexOf(Number(turns)) >= 0 ? Number(turns) : 4;
    state.turns = value;
    $$('#turn-pills .pill').forEach(function (pill) {
      pill.classList.toggle('is-active', Number(pill.dataset.turns) === value);
    });
    try { sessionStorage.setItem(TURNS_KEY, String(value)); } catch (e) { /* 무시 */ }

    var input = $('#room-input');
    var hint = $('#room-hint');
    if (!input || !hint) return;
    if (state.mode === 'meeting') {
      input.placeholder = value + '턴 회의 주제를 적어 주세요. 뮤즈와 피클AI가 번갈아 답합니다.';
      hint.textContent = '회의는 ' + value + '턴 · 마지막 턴은 ' + (value % 2 === 0 ? '피클AI' : '메타 뮤즈') + '가 정리합니다.';
    } else {
      input.placeholder = '무엇이든 물어보세요. (1회 질문)';
      hint.textContent = '한 번 묻고 한 번 답합니다.';
    }
  }

  function restoreTurns() {
    var saved = 4;
    try {
      var raw = sessionStorage.getItem(TURNS_KEY);
      if (raw && TURN_OPTIONS.indexOf(Number(raw)) >= 0) saved = Number(raw);
    } catch (e) { /* 무시 */ }
    return saved;
  }

  // ------------------------------------------------------------------ 이벤트 연결
  function bindUI() {
    $$('.tab').forEach(function (button) {
      button.addEventListener('click', function () { switchTab(button.dataset.tab); });
    });

    $$('#target-chips .chip').forEach(function (chip) {
      chip.addEventListener('click', function () { applyTarget(chip.dataset.target); });
    });

    $$('.mode').forEach(function (button) {
      button.addEventListener('click', function () { applyMode(button.dataset.mode); });
    });

    $$('#turn-pills .pill').forEach(function (pill) {
      pill.addEventListener('click', function () { applyTurns(pill.dataset.turns); });
    });

    $('#desk-form').addEventListener('submit', function (event) {
      event.preventDefault();
      sendMessage('desk');
    });
    $('#room-form').addEventListener('submit', function (event) {
      event.preventDefault();
      sendMessage('room');
    });

    ['#desk-input', '#room-input'].forEach(function (selector) {
      var input = $(selector);
      input.addEventListener('input', function () { autosize(input); });
      input.addEventListener('keydown', function (event) {
        if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
          event.preventDefault();
          input.form.dispatchEvent(new Event('submit', { cancelable: true }));
        }
      });
    });

    $('#logout').addEventListener('click', logout);

    $('#room-clear').addEventListener('click', function () {
      state.hideAt = Date.now();
      renderRoom();
      toast('화면에서만 정리했어요. 서버 기록은 그대로예요.');
    });
    $('#room-restore').addEventListener('click', function () {
      state.hideAt = 0;
      renderRoom();
    });

    document.addEventListener('visibilitychange', function () {
      if (document.hidden || !state.running) return;
      refreshFeed();
      pollDeskReplies();
    });
  }

  // ------------------------------------------------------------------ 시작
  function boot() {
    bindUI();
    applyTarget(state.target);
    applyTurns(restoreTurns());
    applyMode('single');

    var saved = loadSession();
    if (saved) {
      state.token = saved.token;
      state.email = saved.email || '';
      showApp();
      refreshFeed().then(function () {
        startTimers();
        pollDeskReplies();
      });
      return;
    }
    showGate();
    waitForGoogle(0);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
