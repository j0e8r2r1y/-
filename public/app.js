const byId = id => document.getElementById(id);
const gate = byId('gate');
const gateForm = byId('gate-form');
const editorForm = byId('editor-form');
const carousel = byId('carousel');
const cards = byId('cards');
const preview = byId('preview');
const countdowns = byId('group-countdowns');
const membersSection = byId('members-title').closest('section');
const rotationToggle = byId('rotation-toggle');
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
const formatter = new Intl.DateTimeFormat('zh-TW', {
  timeZone: 'Asia/Taipei', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});

let editToken = new URLSearchParams(location.hash.slice(1)).get('edit') || '';
if (editToken) history.replaceState(null, '', location.pathname + location.search);
let members = [];
let selected = 0;
let editorMember = null;
let signedIn = false;
let refreshPending = false;
let clocks = [];
let tickets = [];
let draft = null;
let rotationPosition = 0;
let rotationGoal = 0;
let rotationFrame = 0;
let rotationTimer = 0;
let rotationVisible = false;
let rotationPaused = false;
let pointerOverCards = false;
let drag = null;
let arcRadius = 0;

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
  cancelAnimationFrame(rotationFrame);
  clearTimeout(rotationTimer);
  drag = null;
  carousel.classList.remove('is-dragging');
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

function wrapIndex(index, length) {
  return ((index % length) + length) % length;
}

function drawArc(position) {
  rotationPosition = position;
  const count = tickets.length;
  if (!count) return;
  const front = wrapIndex(Math.round(position), count);
  tickets.forEach(({ card }, index) => {
    // The hidden rear half is where each card wraps around the loop.
    const offset = wrapIndex(index - position + count / 2, count) - count / 2;
    const distance = Math.abs(offset);
    const angle = Math.max(-1.75, Math.min(1.75, offset)) * Math.PI / 3;
    const depth = (1 - Math.cos(angle)) / 2;
    const isFront = index === front;
    card.style.setProperty('--card-x', `${Math.sin(angle) * arcRadius}px`);
    card.style.setProperty('--card-y', `${depth * 58}px`);
    card.style.setProperty('--card-scale', String(1 - depth * .36));
    card.style.setProperty('--card-turn', `${-angle * 29}deg`);
    card.style.setProperty('--card-tilt', `${offset * 5}deg`);
    card.style.setProperty('--card-alpha', String(Math.max(0, Math.min(1, (1.48 - distance) * 1.8))));
    card.style.zIndex = String(Math.round((2 - distance) * 100));
    card.classList.toggle('is-center', isFront);
    card.setAttribute('aria-hidden', String(!isFront));
  });
}

function scheduleRotation(delay = 5600) {
  clearTimeout(rotationTimer);
  if (!signedIn || members.length < 2 || rotationPaused || reducedMotion.matches ||
      !rotationVisible || document.hidden || pointerOverCards || drag ||
      (membersSection.contains(document.activeElement) && document.activeElement !== rotationToggle &&
       document.activeElement.matches(':focus-visible'))) return;
  rotationTimer = setTimeout(() => moveArc(rotationGoal + 1, { automatic: true }), delay);
}

function moveArc(target, { automatic = false, immediate = false } = {}) {
  if (!members.length) return;
  cancelAnimationFrame(rotationFrame);
  clearTimeout(rotationTimer);
  const from = rotationPosition;
  rotationGoal = target;
  const duration = immediate || reducedMotion.matches ? 0 : automatic ? 1650 : 460;
  const finish = () => {
    drawArc(target);
    selected = wrapIndex(Math.round(target), members.length);
    byId('card-index').textContent = `${selected + 1} / ${members.length}`;
    if (!automatic && !immediate) {
      byId('card-announcement').textContent = `${members[selected].nickname}，第 ${selected + 1} 張卡片`;
    }
    scheduleRotation(automatic || immediate ? 5600 : 8500);
  };
  if (!duration || target === from) {
    finish();
    return;
  }
  const start = performance.now();
  function frame(time) {
    const progress = Math.min(1, (time - start) / duration);
    if (progress >= 1) {
      finish();
      return;
    }
    const eased = progress * progress * (3 - 2 * progress);
    drawArc(from + (target - from) * eased);
    rotationFrame = requestAnimationFrame(frame);
  }
  rotationFrame = requestAnimationFrame(frame);
}

function renderMembers(newMembers, focusId = members[selected]?.id) {
  members = newMembers;
  const index = members.findIndex(member => member.id === focusId);
  selected = index < 0 ? 0 : index;
  clocks = members.map(countdown);
  countdowns.replaceChildren(...clocks.map(({ tile }) => tile));
  byId('group-empty').hidden = members.length > 0;
  tickets = members.map(ticket);
  // With two friends, duplicate the rear slots so both drag directions stay continuous.
  if (members.length === 2) tickets.push(...members.map(ticket));
  cards.replaceChildren(...tickets.map(({ card }) => card));
  if (!members.length) {
    const empty = document.createElement('p');
    empty.className = 'empty';
    empty.textContent = '還沒有夥伴卡片。';
    cards.append(empty);
  }
  carousel.classList.toggle('is-empty', !members.length);
  carousel.classList.toggle('is-interactive', members.length > 1);
  if (members.length > 1) carousel.tabIndex = 0;
  else carousel.removeAttribute('tabindex');
  byId('card-index').textContent = '';
  byId('card-announcement').textContent = '';
  byId('controls').hidden = members.length < 2;
  if (members.length) moveArc(selected, { immediate: true });
  else {
    cancelAnimationFrame(rotationFrame);
    clearTimeout(rotationTimer);
  }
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
    if (signedIn && !drag && members === beforeRefresh && JSON.stringify(list) !== JSON.stringify(members)) {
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

byId('previous').addEventListener('click', () => moveArc(rotationGoal - 1));
byId('next').addEventListener('click', () => moveArc(rotationGoal + 1));
membersSection.addEventListener('keydown', event => {
  if (members.length < 2) return;
  if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
    event.preventDefault();
    moveArc(rotationGoal + (event.key === 'ArrowRight' ? 1 : -1));
  }
});
rotationToggle.addEventListener('click', () => {
  rotationPaused = !rotationPaused;
  rotationToggle.textContent = rotationPaused ? '繼續輪播' : '暫停輪播';
  if (rotationPaused) moveArc(Math.round(rotationPosition));
  else scheduleRotation();
});
carousel.addEventListener('pointerenter', event => {
  if (event.pointerType !== 'mouse') return;
  pointerOverCards = true;
  clearTimeout(rotationTimer);
});
carousel.addEventListener('pointerleave', event => {
  if (event.pointerType !== 'mouse') return;
  pointerOverCards = false;
  scheduleRotation();
});
carousel.addEventListener('pointerdown', event => {
  if (members.length < 2 || drag || !event.isPrimary || event.button !== 0) return;
  clearTimeout(rotationTimer);
  cancelAnimationFrame(rotationFrame);
  drag = {
    id: event.pointerId, x: event.clientX, y: event.clientY, from: rotationPosition, horizontal: false,
  };
  carousel.classList.add('is-dragging');
  carousel.setPointerCapture(event.pointerId);
});
carousel.addEventListener('pointermove', event => {
  if (drag?.id !== event.pointerId) return;
  const dx = event.clientX - drag.x;
  if (!drag.horizontal) {
    if (Math.abs(dx) < 8 || Math.abs(dx) <= Math.abs(event.clientY - drag.y)) return;
    drag.horizontal = true;
  }
  drawArc(drag.from - dx / Math.max(92, arcRadius * .8));
});

function endDrag(event) {
  if (drag?.id !== event.pointerId) return;
  const start = Math.round(drag.from);
  const dx = event.clientX - drag.x;
  let target = Math.round(rotationPosition);
  if (event.type !== 'pointerup') target = start;
  else if (drag.horizontal && Math.abs(dx) >= 28 && target === start) target += dx < 0 ? 1 : -1;
  drag = null;
  carousel.classList.remove('is-dragging');
  moveArc(target);
}
carousel.addEventListener('pointerup', endDrag);
carousel.addEventListener('pointercancel', endDrag);
carousel.addEventListener('lostpointercapture', endDrag);
membersSection.addEventListener('focusin', () => scheduleRotation());
membersSection.addEventListener('focusout', () => queueMicrotask(() => scheduleRotation()));
document.addEventListener('visibilitychange', () => scheduleRotation());

new IntersectionObserver(([entry]) => {
  rotationVisible = entry.intersectionRatio >= .25;
  scheduleRotation();
}, { threshold: .25 }).observe(carousel);

new ResizeObserver(([entry]) => {
  arcRadius = Math.min(325, entry.contentRect.width * .36);
  drawArc(rotationPosition);
}).observe(carousel);

function updateMotionPreference() {
  rotationToggle.hidden = reducedMotion.matches;
  if (reducedMotion.matches && !drag) moveArc(Math.round(rotationPosition), { immediate: true });
  scheduleRotation();
}
reducedMotion.addEventListener('change', updateMotionPreference);
updateMotionPreference();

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
