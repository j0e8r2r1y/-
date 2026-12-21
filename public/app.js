const byId = id => document.getElementById(id);
const gate = byId('gate');
const gateForm = byId('gate-form');
const editorForm = byId('editor-form');
const carousel = byId('carousel');
const cards = byId('cards');
const preview = byId('preview');
const countdowns = byId('group-countdowns');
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
let clocks = [];
let tickets = [];
let draft = null;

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
  document.querySelector('.hero').classList.toggle('is-open', visible);
  byId('logout').hidden = !visible;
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
  clocks = [];
  tickets = [];
  draft = null;
  countdowns.replaceChildren();
  cards.replaceChildren();
  preview.replaceChildren();
}

function timeOf(departure) {
  return departure ? Date.parse(departure + '+08:00') : null;
}

function parts(milliseconds) {
  const remaining = Math.max(0, Math.ceil(milliseconds / 1000));
  return [Math.floor(remaining / 86400), Math.floor(remaining / 3600) % 24,
    Math.floor(remaining / 60) % 60, remaining % 60];
}

function countdown(member) {
  const tile = byId('countdown-template').content.firstElementChild.cloneNode(true);
  tile.classList.add('tone-' + (member.id - 1) % 4);
  tile.querySelector('h2').textContent = member.nickname;
  return {
    tile,
    date: timeOf(member.departure),
    clock: tile.querySelector('.countdown'),
    parts: [...tile.querySelectorAll('strong')],
    state: tile.querySelector('.countdown-state'),
  };
}

function ticket(member) {
  const card = byId('ticket-template').content.firstElementChild.cloneNode(true);
  card.classList.add('tone-' + (member.id - 1) % 4);
  card.querySelector('.monogram').textContent = Array.from(member.nickname).slice(0, 2).join('');
  card.querySelector('h3').textContent = member.nickname;
  const note = card.querySelector('.ticket-note');
  note.textContent = member.note;
  const date = timeOf(member.departure);
  const time = card.querySelector('time');
  if (date === null) {
    const pending = document.createElement('span');
    pending.className = 'ticket-date-pending';
    pending.textContent = '待確認';
    time.replaceWith(pending);
  } else {
    time.dateTime = member.departure + '+08:00';
    time.textContent = formatter.format(date);
  }
  return { card, state: card.querySelector('.ticket-state'), date };
}

function updateTicket(item, time) {
  const { date, state } = item;
  const label = date === null ? '待確認' : date <= time ? '下班啦！' : '倒數中';
  if (state.textContent !== label) state.textContent = label;
}

function tick() {
  if (!signedIn) return;
  const time = Date.now();
  clocks.forEach(({ date, clock, state, parts: digits }) => {
    const running = date !== null && date > time;
    clock.hidden = !running;
    state.hidden = running;
    if (running) {
      parts(date - time).forEach((value, index) => {
        const display = String(value).padStart(index === 0 ? 1 : 2, '0');
        if (digits[index].textContent !== display) digits[index].textContent = display;
      });
    } else {
      const label = date === null ? '時間待確認' : '下班啦！';
      if (state.textContent !== label) state.textContent = label;
    }
  });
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
  clocks = members.map(countdown);
  countdowns.replaceChildren(...clocks.map(({ tile }) => tile));
  byId('group-empty').hidden = members.length > 0;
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
    byId('editor-intro').textContent = '儲存後，大家就能看到你的倒數。';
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
