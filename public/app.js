const byId = id => document.getElementById(id);
const gate = byId('gate');
const gateForm = byId('gate-form');
const editorForm = byId('editor-form');
const carousel = byId('carousel');
const cards = byId('cards');
const preview = byId('preview');
const clockParts = ['days', 'hours', 'minutes', 'seconds'].map(byId);
const formatter = new Intl.DateTimeFormat('zh-TW', {
  timeZone: 'Asia/Taipei', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});

let editToken = new URLSearchParams(location.hash.slice(1)).get('edit') || '';
if (editToken) history.replaceState(null, '', location.pathname + location.search);
let members = [];
let selected = 0;
let editorMember = null;
let touchStart = null;
let signedIn = false;
let refreshPending = false;

async function api(path, data) {
  const options = data === undefined ? {} : {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
  };
  let response;
  let payload;
  try {
    response = await fetch('/api/' + path, options);
    payload = await response.json();
  } catch {
    throw new Error('目前無法連線，請稍後再試。');
  }
  if (!response.ok) {
    const error = new Error(payload.error || '操作未完成，請稍後再試。');
    error.status = response.status;
    if (response.status === 401 && signedIn && path !== 'login') showSite(false);
    throw error;
  }
  return payload;
}

function showSite(visible) {
  signedIn = visible;
  gate.hidden = visible;
  byId('hero-private').hidden = !visible;
  byId('private-content').hidden = !visible;
  if (visible) return;
  byId('site-status').textContent = '';
  byId('code').value = '';
  editorForm.reset();
  editorForm.hidden = true;
  preview.hidden = true;
  editorMember = null;
  members = [];
  cards.replaceChildren();
}

function timeOf(departure) {
  return departure ? Date.parse(departure + '+08:00') : null;
}

function parts(milliseconds) {
  const remaining = Math.max(0, Math.ceil(milliseconds / 1000));
  return [Math.floor(remaining / 86400), Math.floor(remaining / 3600) % 24,
    Math.floor(remaining / 60) % 60, remaining % 60];
}

function ticket(member) {
  const card = byId('ticket-template').content.firstElementChild.cloneNode(true);
  card.classList.add('tone-' + (member.id - 1) % 4);
  card.querySelector('.monogram').textContent = Array.from(member.nickname).slice(0, 2).join('');
  card.querySelector('h3').textContent = member.nickname;
  const note = card.querySelector('.ticket-note');
  note.textContent = member.note;
  const time = card.querySelector('time');
  if (member.departure) time.dateTime = member.departure + '+08:00';
  const state = card.querySelector('.ticket-state');
  const count = card.querySelector('.ticket-clock');
  const date = timeOf(member.departure);
  time.textContent = date === null ? '最後上班時間待確認' : formatter.format(date);
  return { card, state, count, date };
}

let tickets = [];
let draft = null;

function updateTicket(item, time) {
  const { date, state, count } = item;
  if (date === null) {
    state.textContent = '待確認';
    count.textContent = '';
  } else if (date <= time) {
    state.textContent = '已離站';
    count.textContent = '下一站見';
  } else {
    state.textContent = '倒數中';
    const [day, hour, min, sec] = parts(date - time);
    count.textContent = `${day} 天 ${hour} 時 ${min} 分 ${sec} 秒`;
  }
}

function tick() {
  if (!signedIn) return;
  const time = Date.now();
  const upcoming = members
    .filter(member => timeOf(member.departure) > time)
    .sort((a, b) => a.departure.localeCompare(b.departure))[0];
  const allDeparted = members.length > 0 &&
    members.every(member => timeOf(member.departure) !== null && timeOf(member.departure) <= time);
  byId('countdown').hidden = !upcoming;
  byId('next-person').textContent = upcoming ? '下一位離站 · ' + upcoming.nickname :
    allDeparted ? '下一站見' : '等待確認離站時間';
  byId('next-time').textContent = upcoming ? formatter.format(timeOf(upcoming.departure)) + '（台灣時間）' : '';
  if (upcoming) {
    const remaining = parts(timeOf(upcoming.departure) - time);
    clockParts.forEach((part, i) => part.textContent = i === 0 ? remaining[i] : String(remaining[i]).padStart(2, '0'));
  }
  tickets.forEach(item => updateTicket(item, time));
  if (draft) updateTicket(draft, time);
}

function setSelection(index) {
  const count = members.length;
  if (!count) return;
  selected = (index + count) % count;
  tickets.forEach(({ card }, current) => {
    const center = current === selected;
    const left = count > 2 && current === (selected + count - 1) % count;
    const right = count > 1 && current === (selected + 1) % count;
    card.classList.toggle('is-center', center);
    card.classList.toggle('is-left', left);
    card.classList.toggle('is-right', right);
    card.classList.toggle('is-away', !center && !left && !right);
    card.setAttribute('aria-hidden', String(!center));
  });
  byId('card-index').textContent = `${selected + 1} / ${count}`;
}

function renderMembers(newMembers, focusId = members[selected]?.id) {
  members = newMembers;
  const index = members.findIndex(member => member.id === focusId);
  selected = index < 0 ? 0 : index;
  tickets = members.map(ticket);
  cards.replaceChildren(...tickets.map(({ card }) => card));
  if (!members.length) {
    const empty = document.createElement('p');
    empty.className = 'empty';
    empty.textContent = '還沒有夥伴卡片。';
    cards.append(empty);
  }
  carousel.classList.toggle('is-empty', !members.length);
  byId('card-index').textContent = '';
  byId('controls').hidden = members.length < 2;
  setSelection(selected);
  tick();
}

async function loadEditor() {
  if (!editToken) return;
  try {
    const { member } = await api('editor', { token: editToken });
    editorMember = member;
    byId('editor-name').textContent = member.nickname;
    byId('departure').value = member.departure || '';
    byId('note').value = member.note;
    byId('editor-intro').textContent = '更新後，群組成員就能在卡牌上看到你確認的時間。';
    byId('editor-status').textContent = '';
    editorForm.hidden = false;
    byId('edit-section').scrollIntoView({ block: 'start' });
  } catch (error) {
    if (signedIn) {
      byId('editor-status').textContent = error.message;
      byId('edit-section').scrollIntoView({ block: 'start' });
    }
  }
}

async function enter() {
  const { members: list } = await api('members');
  showSite(true);
  renderMembers(list);
  await loadEditor();
}

async function refreshMembers() {
  if (!signedIn || refreshPending) return;
  refreshPending = true;
  const beforeRefresh = members;
  try {
    const { members: list } = await api('members');
    if (signedIn && members === beforeRefresh && JSON.stringify(list) !== JSON.stringify(members)) {
      renderMembers(list);
    }
  } catch {
    // A temporary connection problem leaves the current cards available.
  } finally {
    refreshPending = false;
  }
}

gateForm.addEventListener('submit', async event => {
  event.preventDefault();
  const submit = gateForm.querySelector('button');
  submit.disabled = true;
  byId('gate-status').textContent = '';
  try {
    await api('login', { code: byId('code').value });
    byId('code').value = '';
    await enter();
  } catch (error) {
    byId('gate-status').textContent = error.message;
  } finally {
    submit.disabled = false;
  }
});
byId('logout').addEventListener('click', async () => {
  try {
    await api('logout', {});
    showSite(false);
    byId('gate-status').textContent = '';
    window.scrollTo(0, 0);
    byId('code').focus();
  } catch (error) {
    if (signedIn) byId('site-status').textContent = error.message;
  }
});

byId('previous').addEventListener('click', () => setSelection(selected - 1));
byId('next').addEventListener('click', () => setSelection(selected + 1));
byId('controls').addEventListener('keydown', event => {
  if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
    event.preventDefault();
    setSelection(selected + (event.key === 'ArrowRight' ? 1 : -1));
  }
});
carousel.addEventListener('pointerdown', event => {
  touchStart = { x: event.clientX, y: event.clientY, id: event.pointerId };
  carousel.setPointerCapture(event.pointerId);
});
carousel.addEventListener('pointercancel', () => { touchStart = null; });
carousel.addEventListener('pointerup', event => {
  if (!touchStart || touchStart.id !== event.pointerId) return;
  const dx = event.clientX - touchStart.x;
  const dy = event.clientY - touchStart.y;
  if (Math.abs(dx) > 36 && Math.abs(dx) > Math.abs(dy)) {
    setSelection(selected + (dx < 0 ? 1 : -1));
  }
  touchStart = null;
});

function changes() {
  return { departure: byId('departure').value, note: byId('note').value.trim() };
}

byId('preview-button').addEventListener('click', () => {
  if (!editorMember || !editorForm.reportValidity()) return;
  draft = ticket({ ...editorMember, ...changes() });
  updateTicket(draft, Date.now());
  preview.replaceChildren(draft.card);
  preview.hidden = false;
});

editorForm.addEventListener('submit', async event => {
  event.preventDefault();
  if (!editorMember) return;
  const submit = editorForm.querySelector('button[type=submit]');
  submit.disabled = true;
  byId('editor-status').textContent = '';
  try {
    const { member } = await api('departure', { token: editToken, ...changes() });
    editorMember = member;
    draft = null;
    preview.hidden = true;
    renderMembers(members.map(item => item.id === member.id ? member : item), member.id);
    byId('editor-status').textContent = '已儲存，夥伴卡牌與倒數已更新。';
  } catch (error) {
    if (signedIn) byId('editor-status').textContent = error.message;
  } finally {
    submit.disabled = false;
  }
});

enter().catch(error => {
  if (error.status !== 401) byId('gate-status').textContent = error.message;
});
setInterval(tick, 1000);
setInterval(refreshMembers, 15000);
window.addEventListener('focus', refreshMembers);
