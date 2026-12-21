const byId = id => document.getElementById(id);
const gate = byId('gate');
const gateForm = byId('gate-form');
const editorForm = byId('editor-form');
const rolesForm = byId('roles-form');
const roleFieldset = byId('role-options');
const saveRole = byId('save-role');
const roleStatus = byId('role-status');
const carousel = byId('carousel');
const cards = byId('cards');
const preview = byId('preview');
const countdowns = byId('group-countdowns');
const membersSection = byId('members-title').closest('section');
const rotationToggle = byId('rotation-toggle');
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
const rotationStepMs = 8000;
const interactionPauseMs = 2000;
const roles = new Map(globalThis.roleOptions.map((role, index) => [role.id, { ...role, index }]));
const formatter = new Intl.DateTimeFormat('zh-TW', {
  timeZone: 'Asia/Taipei', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});

let editToken = new URLSearchParams(location.hash.slice(1)).get('edit') || '';
if (editToken) history.replaceState(null, '', location.pathname + location.search);
// A pasted invitation can change only the fragment of an already open group page.
window.addEventListener('hashchange', () => {
  if (new URLSearchParams(location.hash.slice(1)).has('edit')) location.reload();
});
let members = [];
let selected = 0;
let editorMember = null;
let signedIn = false;
let refreshPending = false;
let clocks = [];
let tickets = [];
let draft = null;
let rotationPosition = 0;
let rotationFrame = 0;
let rotationTimer = 0;
let rotationResumeAt = 0;
let rotationVisible = false;
let rotationPaused = false;
let drag = null;
let arcSpacing = 0;

function roleArt(index) {
  const icon = document.createElement('span');
  icon.className = 'role-art';
  icon.setAttribute('aria-hidden', 'true');
  icon.style.setProperty('--role-x', (index % 5) * 25 + '%');
  icon.style.setProperty('--role-y', Math.floor(index / 5) * 100 / 3 + '%');
  return icon;
}

for (const { id, name, index } of roles.values()) {
  const label = document.createElement('label');
  const radio = document.createElement('input');
  const tile = document.createElement('span');
  const text = document.createElement('span');
  label.className = 'role-option';
  radio.type = 'radio';
  radio.name = 'role';
  radio.value = id;
  radio.className = 'sr-only';
  tile.className = 'role-option-body';
  text.textContent = name;
  tile.append(roleArt(index), text);
  label.append(radio, tile);
  byId('role-grid').append(label);
}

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
  stopRotation();
  rotationResumeAt = 0;
  drag = null;
  carousel.classList.remove('is-dragging');
  byId('site-status').textContent = '';
  byId('code').value = '';
  editorForm.reset();
  editorForm.hidden = true;
  rolesForm.reset();
  roleFieldset.disabled = true;
  saveRole.hidden = true;
  saveRole.disabled = true;
  roleStatus.textContent = '';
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

function applyTicketRole(card, id) {
  const badge = card.querySelector('.ticket-role');
  const role = roles.get(id);
  badge.hidden = !role;
  badge.replaceChildren();
  if (role) badge.append(roleArt(role.index), role.name);
}

function ticket(member) {
  const card = byId('ticket-template').content.firstElementChild.cloneNode(true);
  card.classList.add('tone-' + (member.id - 1) % 4);
  card.querySelector('.monogram').textContent = Array.from(member.nickname).slice(0, 2).join('');
  card.querySelector('h3').textContent = member.nickname;
  applyTicketRole(card, member.role);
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

function measureArc() {
  const width = tickets[0]?.card.offsetWidth ?? 0;
  // Reserve a full unrotated card width plus a visible gap at every point on the arc.
  arcSpacing = width + Math.max(12, Math.round(width * .055));
}

function drawArc(position) {
  rotationPosition = position;
  const count = tickets.length;
  if (!count) return;
  const front = wrapIndex(Math.round(position), count);
  selected = front % members.length;
  const indexLabel = `${selected + 1} / ${members.length}`;
  const index = byId('card-index');
  if (index.textContent !== indexLabel) index.textContent = indexLabel;
  const fadeEdge = count === 3 ? 1.48 : 1.75;
  tickets.forEach(({ card }, index) => {
    const offset = wrapIndex(index - position + count / 2, count) - count / 2;
    const distance = Math.abs(offset);
    const angle = Math.max(-fadeEdge, Math.min(fadeEdge, offset)) * .72;
    const depth = 1 - Math.cos(angle);
    const opacity = Math.max(0, Math.min(1, (fadeEdge - distance) / .55));
    const isFront = index === front;
    card.style.setProperty('--card-x', `${offset * arcSpacing}px`);
    card.style.setProperty('--card-y', `${-depth * 46}px`);
    card.style.setProperty('--card-scale', String(1 - depth * .22));
    card.style.setProperty('--card-turn', `${-angle * 29}deg`);
    card.style.setProperty('--card-alpha', String(opacity));
    card.style.zIndex = String(Math.round((2 - distance) * 100));
    card.classList.toggle('is-center', isFront);
    card.setAttribute('aria-hidden', String(!isFront));
  });
}

function stopRotation() {
  clearTimeout(rotationTimer);
  cancelAnimationFrame(rotationFrame);
  rotationFrame = 0;
}

function scheduleRotation() {
  stopRotation();
  if (!signedIn || members.length < 2 || rotationPaused || reducedMotion.matches ||
      !rotationVisible || document.hidden || drag) return;
  const delay = rotationResumeAt - performance.now();
  if (delay > 0) {
    rotationTimer = setTimeout(scheduleRotation, delay);
    return;
  }
  let previousTime = performance.now();
  function frame(time) {
    const elapsed = Math.max(0, time - previousTime);
    previousTime = Math.max(previousTime, time);
    drawArc(wrapIndex(rotationPosition + elapsed / rotationStepMs, tickets.length));
    rotationFrame = requestAnimationFrame(frame);
  }
  rotationFrame = requestAnimationFrame(frame);
}

function resumeAfterInteraction() {
  rotationResumeAt = performance.now() + interactionPauseMs;
  scheduleRotation();
}

function stepArc(direction) {
  if (members.length < 2 || drag) return;
  drawArc(Math.round(rotationPosition) + direction);
  byId('card-announcement').textContent = `${members[selected].nickname}，第 ${selected + 1} 張卡片`;
  resumeAfterInteraction();
}

function renderMembers(newMembers, focusId = members[selected]?.id) {
  const preservePosition = members[selected]?.id === focusId &&
    newMembers.length === members.length && newMembers.every((member, index) => member.id === members[index].id);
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
  measureArc();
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
  if (members.length) drawArc(preservePosition ? rotationPosition : selected);
  scheduleRotation();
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
    roleFieldset.disabled = false;
    rolesForm.elements.role.value = member.role ?? '';
    saveRole.hidden = false;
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

byId('previous').addEventListener('click', () => stepArc(-1));
byId('next').addEventListener('click', () => stepArc(1));
membersSection.addEventListener('keydown', event => {
  if (members.length < 2) return;
  if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
    event.preventDefault();
    stepArc(event.key === 'ArrowRight' ? 1 : -1);
  }
});
rotationToggle.addEventListener('click', () => {
  rotationPaused = !rotationPaused;
  rotationToggle.textContent = rotationPaused ? '繼續輪播' : '暫停輪播';
  if (rotationPaused) stopRotation();
  else resumeAfterInteraction();
});
carousel.addEventListener('pointerdown', event => {
  if (members.length < 2 || drag || !event.isPrimary || event.button !== 0) return;
  stopRotation();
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
  drawArc(drag.from - dx / Math.max(1, arcSpacing));
});

function endDrag(event) {
  if (drag?.id !== event.pointerId) return;
  drag = null;
  carousel.classList.remove('is-dragging');
  resumeAfterInteraction();
}
carousel.addEventListener('pointerup', endDrag);
carousel.addEventListener('pointercancel', endDrag);
carousel.addEventListener('lostpointercapture', endDrag);
document.addEventListener('visibilitychange', () => scheduleRotation());

new IntersectionObserver(([entry]) => {
  rotationVisible = entry.intersectionRatio >= .25;
  scheduleRotation();
}, { threshold: .25 }).observe(carousel);

new ResizeObserver(() => {
  measureArc();
  drawArc(rotationPosition);
}).observe(carousel);

function updateMotionPreference() {
  rotationToggle.hidden = reducedMotion.matches;
  scheduleRotation();
}
reducedMotion.addEventListener('change', updateMotionPreference);
updateMotionPreference();

function changes() {
  return { departure: byId('departure').value, note: byId('note').value.trim() };
}

rolesForm.addEventListener('change', () => {
  roleStatus.textContent = '';
  saveRole.disabled = rolesForm.elements.role.value === editorMember?.role;
});

rolesForm.addEventListener('submit', async event => {
  event.preventDefault();
  const role = rolesForm.elements.role.value;
  if (!editorMember || !roles.has(role)) return;
  const memberId = editorMember.id;
  roleFieldset.disabled = true;
  saveRole.disabled = true;
  try {
    const result = await api('role', { token: editToken, role });
    if (editorMember?.id !== memberId) return;
    editorMember.role = result.role;
    if (draft) applyTicketRole(draft.card, result.role);
    renderMembers(members.map(member => member.id === memberId ? { ...member, role: result.role } : member));
    roleStatus.textContent = `已儲存，你的卡片現在是「${roles.get(result.role).name}」。`;
  } catch (error) {
    if (signedIn) roleStatus.textContent = error.message;
  } finally {
    if (editorMember?.id === memberId) {
      roleFieldset.disabled = false;
      saveRole.disabled = rolesForm.elements.role.value === editorMember.role;
    }
  }
});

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
    editorMember = { ...editorMember, departure: member.departure, note: member.note };
    draft = null;
    preview.hidden = true;
    renderMembers(members.map(item => item.id === member.id
      ? { ...item, departure: member.departure, note: member.note }
      : item), member.id);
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
