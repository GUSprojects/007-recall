import {
  addImported, candidates, currentCard, deckStats, grades, limits, makeBackup,
  makeCard, matches, modes, parseImport, pruneSession, reviewCurrent, startPractice, validateBackup
} from './model.mjs';
import { readState, writeState } from './storage.mjs';
import { canPrompt, initInstallation, installed, inTelegram, offlineStatus, platform, promptInstall } from './install.mjs';

const view = document.querySelector('#view');
const dialog = document.querySelector('#dialog');
const toast = document.querySelector('#toast');
const telegramBanner = document.querySelector('#telegram');
const fromTelegram = new URLSearchParams(location.search).get('from') === 'telegram';
const number = new Intl.NumberFormat('ru');
const date = new Intl.DateTimeFormat('ru', { dateStyle: 'medium', timeStyle: 'short' });
const plurals = new Intl.PluralRules('ru');
const changes = typeof BroadcastChannel === 'function' ? new BroadcastChannel('praktiki-007-changes') : null;
const pageSize = 60;
const stateView = {
  data: null, homeQuery: '', deckQueries: new Map(), visible: pageSize, revealed: null, busy: false
};
let toastTimer;
let focusOrigin;
let dialogEpoch = 0;
let importEpoch = 0;
let revision = 0;

function esc(value) {
  return String(value).replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
}

function count(value, words = ['вопрос', 'вопроса', 'вопросов']) {
  const category = plurals.select(value);
  return `${number.format(value)} ${words[category === 'one' ? 0 : category === 'few' ? 1 : 2]}`;
}

function route() {
  const [page, id] = location.hash.slice(1).split('/');
  return { page, id };
}

function getDeck(id, data = stateView.data) {
  return data?.decks.find(deck => deck.id === id);
}

function requireDeck(id, data) {
  const deck = getDeck(id, data);
  if (!deck) throw new Error('Набор уже удалён в другой вкладке.');
  return deck;
}

function go(hash = '') {
  if (location.hash.slice(1) === hash) render(true);
  else location.hash = hash;
}

function notify(message) {
  clearTimeout(toastTimer);
  toast.textContent = message;
  toast.hidden = false;
  toastTimer = setTimeout(() => { toast.hidden = true; }, 3300);
}

function report(error) {
  let message = error?.message || 'Действие не выполнено. Попробуйте ещё раз.';
  if (error?.name === 'QuotaExceededError') message = 'На устройстве не хватает места. Изменения не сохранены.';
  else if (error instanceof DOMException) message = 'Браузер не смог сохранить данные. Проверьте доступ к хранилищу.';
  if (dialog.open) {
    const node = dialog.querySelector('[data-error]');
    node.textContent = message;
    node.hidden = false;
  } else {
    notify(message);
  }
}

function clearError() {
  const node = dialog.querySelector('[data-error]');
  if (node) {
    node.textContent = '';
    node.hidden = true;
  }
}

function openDialog(title, content, kind = '') {
  const wasOpen = dialog.open;
  if (!wasOpen) focusOrigin = document.activeElement;
  dialogEpoch += 1;
  dialog.dataset.kind = kind;
  dialog.innerHTML = `<div class="dialog-head"><h2 id="dialog-title" tabindex="-1">${esc(title)}</h2>
    <button type="button" class="quiet close" data-action="close" aria-label="Закрыть">×</button></div>
    <div class="dialog-body">${content}<p class="error small" data-error role="alert" hidden></p></div>`;
  if (!wasOpen) dialog.showModal();
  dialog.scrollTop = 0;
  (dialog.querySelector('[autofocus]') ?? dialog.querySelector('h2')).focus({ preventScroll: true });
}

function closeDialog() {
  if (!dialog.open) return;
  dialogEpoch += 1;
  dialog.close();
  if (focusOrigin?.isConnected) focusOrigin.focus({ preventScroll: true });
  else view.querySelector('h1')?.focus({ preventScroll: true });
}

function actions(label, action, attr = '', style = 'primary') {
  return `<div class="dialog-actions"><button class="quiet" type="button" data-action="close">Отмена</button>
    <button class="${style}" ${action ? `type="button" data-action="${action}"` : 'type="submit"'} ${attr}>${label}</button></div>`;
}

async function mutate(change, after) {
  if (stateView.busy) return;
  stateView.busy = true;
  const epoch = dialogEpoch;
  const button = document.activeElement;
  const controls = dialog.open ? [...dialog.querySelectorAll('button:enabled, input:enabled, textarea:enabled')] : [];
  controls.forEach(control => { control.disabled = true; });
  view.setAttribute('aria-busy', 'true');
  try {
    const { state, result } = await writeState(change);
    stateView.data = state;
    revision += 1;
    changes?.postMessage('updated');
    const focus = epoch === dialogEpoch && after?.(result) === true;
    render(focus);
  } catch (error) {
    await refresh();
    report(error);
  } finally {
    stateView.busy = false;
    controls.forEach(control => { control.disabled = false; });
    view.removeAttribute('aria-busy');
    if (button?.isConnected && dialog.open) button.focus({ preventScroll: true });
  }
}

async function refresh() {
  if (!stateView.data) return;
  const atStart = revision;
  try {
    const loaded = await readState();
    if (atStart !== revision) return;
    stateView.data = loaded;
    const search = document.activeElement?.id === 'search';
    if (search) renderList();
    else if (document.activeElement?.id !== 'answer-title' || stateView.revealed !== cardToken()) render();
  } catch (error) {
    report(error);
  }
}

function classForGrade(value) {
  return value === 3 ? 'primary' : 'secondary';
}

function ratingsSummary(ratings) {
  const total = ratings.reduce((sum, value) => sum + value, 0);
  return `<div class="ratings-summary">${grades.map(({ label }, index) => `<div class="rating-row">
    <span>${label}</span><progress class="meter" aria-label="${label}" max="${total || 1}" value="${ratings[index]}"></progress>
    <span>${number.format(ratings[index])}</span></div>`).join('')}</div>`;
}

function cardToken(current = currentCard(stateView.data)) {
  if (!current) return null;
  return JSON.stringify([stateView.data.session.id, stateView.data.session.reviewed, current.card.id, current.card.question, current.card.answer]);
}

function displayDate(value) {
  return date.format(value);
}

function studyAction(deckId, primaryLabel = 'Начать тренировку') {
  const session = stateView.data.session;
  if (session && !session.finished && (!deckId || session.deckId === deckId)) {
    return `<button class="primary" type="button" data-action="resume">Продолжить тренировку</button>
      <button class="quiet" type="button" data-action="choose" data-deck="${esc(deckId ?? '')}">Режимы</button>`;
  }
  return `<button class="primary" type="button" data-action="choose" data-deck="${esc(deckId ?? '')}">${primaryLabel}</button>`;
}

function searchBox(query, placeholder) {
  return `<div class="search-wrap"><label for="search">${placeholder}</label>
    <input class="search" type="search" id="search" value="${esc(query)}" placeholder="${placeholder}" autocomplete="off"></div>`;
}

function home() {
  const decks = stateView.data.decks;
  const actionable = decks.some(deck => deck.cards.length);
  const summary = candidates(decks, 'due', Date.now()).length;
  const fresh = candidates(decks, 'new', Date.now()).length;
  return `<div class="hero">
    <p class="eyebrow">ПРАКТИКА 007</p>
    <h1 tabindex="-1">Воспроизведение</h1>
    <p class="description">Вспоминайте ответы по памяти и возвращайтесь к вопросам по расписанию.</p>
    <div class="practice-call">${actionable ? studyAction(null) : '<button class="primary" type="button" data-action="edit-deck">Создать набор</button>'}
      ${actionable ? `<p class="call-line">К повторению: ${number.format(summary)} <span aria-hidden="true">·</span> Новые: ${number.format(fresh)}</p>` : ''}</div>
  </div>
  <section aria-labelledby="sets-title">
    <div class="toolbar section-head"><h2 id="sets-title">Наборы</h2>
    ${actionable ? '<button class="quiet" type="button" data-action="edit-deck">+ Новый набор</button>' : ''}</div>
    ${searchBox(stateView.homeQuery, 'Поиск по наборам и вопросам')}
    <div id="results" aria-live="polite"></div>
  </section>
  <footer class="footnote"><button type="button" class="quiet" data-action="about">О практике</button></footer>`;
}

function deckPage(deck) {
  const stat = deckStats(deck);
  return `<a class="back" href="#"><span class="chevron" aria-hidden="true"></span>Все наборы</a>
    <div class="hero deck-hero"><h1 tabindex="-1">${esc(deck.name)}</h1>
      <p class="description" id="deck-summary">${count(stat.total)} <span aria-hidden="true">·</span> К повторению: ${number.format(stat.due)}</p>
      <div class="toolbar">
        ${stat.total ? studyAction(deck.id) : `<button class="primary" type="button" data-action="edit-card" data-deck="${deck.id}">Добавить вопрос</button>`}
        <button class="quiet" type="button" data-action="stats" data-deck="${deck.id}">Прогресс</button>
        <button class="quiet" type="button" data-action="manage-deck" data-deck="${deck.id}">Управление</button>
      </div>
    </div>
    <section aria-labelledby="questions-title">
      <div class="toolbar section-head"><h2 id="questions-title">Вопросы</h2>
        <div class="row-actions">
          ${stat.total ? `<button class="quiet" type="button" data-action="edit-card" data-deck="${deck.id}">+ Вопрос</button>` : ''}
          <button class="quiet" type="button" data-action="import-cards" data-deck="${deck.id}">Импорт</button>
        </div>
      </div>
      ${searchBox(stateView.deckQueries.get(deck.id) ?? '', 'Поиск по вопросам и ответам')}
      <div id="results" aria-live="polite"></div>
    </section>`;
}

function questionRow(deck, card, showDeck = false) {
  const sub = showDeck ? deck.name : card.answer;
  return `<div class="list-row"><button type="button" class="card-link" data-action="edit-card" data-deck="${deck.id}" data-card="${card.id}">
    <span><span class="row-title question-text">${esc(card.question)}</span><span class="row-sub answer-snippet">${esc(sub)}</span></span>
    <span class="chevron" aria-hidden="true"></span></button></div>`;
}

function more(total) {
  return total > stateView.visible ? `<div class="more-row"><button type="button" class="secondary" data-action="more">Показать ещё (${number.format(total - stateView.visible)})</button></div>` : '';
}

function renderList() {
  const results = view.querySelector('#results');
  if (!results) return;
  const { page, id } = route();
  const deck = page === 'set' ? getDeck(id) : null;
  if (deck) {
    const query = stateView.deckQueries.get(id) ?? '';
    const cards = deck.cards.filter(card => matches(`${card.question} ${card.answer}`, query));
    results.innerHTML = cards.length
      ? `<div class="list">${cards.slice(0, stateView.visible).map(card => questionRow(deck, card)).join('')}</div>${more(cards.length)}`
      : `<p class="empty">${query.trim() ? 'По этому запросу ничего не найдено.' : 'Добавьте первый вопрос или импортируйте список.'}</p>`;
    return;
  }
  const query = stateView.homeQuery.trim();
  const decks = stateView.data.decks.filter(deck => matches(deck.name, query));
  const cards = query ? stateView.data.decks.flatMap(set => set.cards
    .filter(card => matches(`${card.question} ${card.answer}`, query)).map(card => [set, card])) : [];
  const rows = decks.slice(0, stateView.visible).map(set => {
    const stat = deckStats(set);
    return `<div class="list-row"><a class="deck-link" href="#set/${set.id}"><span><span class="row-title">${esc(set.name)}</span>
      <span class="row-sub">${count(stat.total)}${stat.due ? ` · ${number.format(stat.due)} к повторению` : ''}</span></span>
      <span class="chevron" aria-hidden="true"></span></a></div>`;
  });
  rows.push(...cards.slice(0, Math.max(0, stateView.visible - rows.length)).map(([set, card]) => questionRow(set, card, true)));
  results.innerHTML = rows.length ? `<div class="list">${rows.join('')}</div>${more(decks.length + cards.length)}`
    : `<p class="empty">${query ? 'По этому запросу ничего не найдено.' : 'Здесь будут ваши наборы вопросов.'}</p>`;
}

function training() {
  const session = stateView.data.session;
  const { card, deck, item } = currentCard(stateView.data);
  const revealed = stateView.revealed === cardToken();
  const origin = session.deckId ? `#set/${session.deckId}` : '#';
  return `<section class="practice-screen">
    <div class="practice-top"><a href="${origin}" class="back"><span class="chevron" aria-hidden="true"></span>${session.deckId ? 'К набору' : 'К наборам'}</a>
      <span class="muted small">Осталось ${count(session.queue.length)}</span></div>
    <progress class="meter practice-progress" aria-label="Прогресс тренировки" max="${session.total}" value="${session.total - session.queue.length}"></progress>
    <div class="practice-card ${revealed ? '' : 'new-question'}">
      <p class="eyebrow">${esc(deck.name)}${item.retries ? ' · Повтор в тренировке' : ''}</p>
      <h1 class="preserve" id="question" tabindex="-1">${esc(card.question)}</h1>
      <p id="recall-hint" class="muted hint" ${revealed ? 'hidden' : ''}>Попробуйте вспомнить ответ.</p>
      <section id="answer" class="answer" aria-labelledby="answer-title" ${revealed ? '' : 'hidden'}>
        <h2 id="answer-title" tabindex="-1">Ответ</h2><p class="preserve">${esc(card.answer)}</p>
      </section>
    </div>
    <div class="practice-controls">
      <button id="reveal" class="primary reveal" type="button" data-action="reveal" aria-controls="answer" aria-expanded="${revealed}" ${revealed ? 'hidden' : ''}>Показать ответ</button>
      <div id="grade" ${revealed ? '' : 'hidden'}>
        <span class="grade-title" id="grade-title">Как удалось вспомнить?</span>
        <div class="grade-grid" role="group" aria-labelledby="grade-title">${grades.map(({ value, label }) =>
          `<button class="${classForGrade(value)}" type="button" data-action="grade" data-grade="${value}">${label}</button>`).join('')}</div>
      </div>
    </div>
  </section>`;
}

function summary() {
  const s = stateView.data.session;
  const targetDeck = s.deckId ? getDeck(s.deckId) : null;
  const dest = targetDeck ? `#set/${targetDeck.id}` : '#';
  return `<section class="summary-screen">
    <h1 tabindex="-1">Тренировка завершена</h1>
    <p class="muted">Вопросов: ${number.format(s.total)} <span aria-hidden="true">·</span> Попыток: ${number.format(s.reviewed)}</p>
    ${ratingsSummary(s.ratings)}
    ${s.deferred ? `<p class="muted small">К повторению по расписанию после четырёх неудачных попыток: ${count(s.deferred)}.</p>` : ''}
    <a class="back" href="${dest}"><span class="chevron" aria-hidden="true"></span>${targetDeck ? 'К набору' : 'К наборам'}</a>
  </section>`;
}

function render(focus = false) {
  if (!stateView.data) return;
  const { page, id } = route();
  const deck = page === 'set' ? getDeck(id) : null;
  const session = stateView.data.session;
  const practice = page === 'train' && session && (session.finished || currentCard(stateView.data));
  const previous = document.activeElement;
  const search = previous?.id === 'search' && !focus;
  const selection = search ? [previous.selectionStart, previous.selectionEnd] : null;
  document.body.classList.toggle('in-practice', Boolean(practice));
  view.innerHTML = practice ? (session.finished ? summary() : training()) : deck ? deckPage(deck) : home();
  if (!practice) renderList();
  if (focus) {
    window.scrollTo(0, 0);
    view.querySelector('h1')?.focus({ preventScroll: true });
  } else if (search) {
    const field = view.querySelector('#search');
    field?.focus({ preventScroll: true });
    if (selection && selection[0] != null) field?.setSelectionRange(...selection);
  }
}

function chooseMode(deckId) {
  const data = stateView.data;
  const deck = deckId ? getDeck(deckId) : null;
  if (deckId && !deck) return;
  const decks = deck ? [deck] : data.decks;
  const now = Date.now();
  const options = [
    ['mixed', 'Сначала вопросы, срок которых наступил, затем новые.'],
    ['new', 'Вопросы, на которые вы ещё не отвечали.'],
    ['due', 'Изученные вопросы, срок повторения которых наступил.'],
    ['ahead', 'Изученные вопросы до срока. Оценки обновят расписание.']
  ];
  const ongoing = data.session && !data.session.finished;
  openDialog(deck?.name ?? 'Тренировка', `
    ${ongoing ? '<p class="muted small">У вас есть незавершённая тренировка.</p><button type="button" class="primary" data-action="resume">Продолжить её</button>' : ''}
    <div class="choice-list" aria-label="Режимы тренировки">${options.map(([mode, description]) => {
      const amount = candidates(decks, mode, now).length;
      return `<button type="button" class="choice" data-action="start" data-deck="${deckId ?? ''}" data-mode="${mode}" ${amount ? '' : 'disabled'}>
        <span><span class="row-title">${modes[mode]}</span><span class="row-sub">${description}</span></span><strong aria-label="${count(amount)}">${number.format(amount)}</strong></button>`;
    }).join('')}</div>`);
}

function start(deckId, mode, confirmed = false) {
  const active = stateView.data.session;
  if (active && !active.finished && !confirmed) {
    openDialog('Начать новую тренировку?', `<p class="muted">Текущая очередь закроется. Уже поставленные оценки сохранены.</p>
      ${actions('Начать заново', 'start-confirmed', `data-deck="${deckId ?? ''}" data-mode="${mode}" data-session="${active.id}"`)}`);
    return;
  }
  const expectedSession = active?.id;
  mutate(data => {
    if (data.session && !data.session.finished && data.session.id !== expectedSession) {
      throw new Error('В другой вкладке началась тренировка. Откройте список режимов заново.');
    }
    startPractice(data, deckId, mode, Date.now());
  }, () => {
    stateView.revealed = null;
    closeDialog();
    go('train');
  });
}

function editDeck(deckId) {
  const deck = deckId ? getDeck(deckId) : null;
  if (deckId && !deck) return;
  openDialog(deck ? 'Переименовать набор' : 'Новый набор', `<form class="form" data-form="deck" data-deck="${deckId ?? ''}">
    <div class="fields"><label for="deck-name">Название</label>
    <input autofocus required maxlength="${limits.name}" id="deck-name" name="name" value="${esc(deck?.name ?? '')}" autocomplete="off"></div>
    ${actions(deck ? 'Сохранить' : 'Создать', '')}</form>`);
}

function manageDeck(deckId) {
  if (!getDeck(deckId)) return;
  openDialog('Управление набором', `<div class="settings-list">
    <button type="button" class="choice" data-action="edit-deck" data-deck="${deckId}">Переименовать</button>
    <button type="button" class="choice danger" data-action="delete-deck" data-deck="${deckId}">Удалить набор</button>
    </div>`);
}

function editCard(deckId, cardId) {
  const deck = getDeck(deckId);
  if (!deck) return;
  const card = cardId ? deck.cards.find(item => item.id === cardId) : null;
  if (cardId && !card) return;
  const due = card?.schedule.last_review == null ? '' : `<p class="muted small">Следующее повторение: ${displayDate(card.schedule.due)}.</p>`;
  openDialog(card ? 'Редактировать вопрос' : 'Новый вопрос', `<form class="form" data-form="card" data-deck="${deckId}" data-card="${cardId ?? ''}">
    <div class="fields"><label for="question-text">Вопрос</label><textarea autofocus required maxlength="${limits.question}" id="question-text" name="question" rows="2">${esc(card?.question ?? '')}</textarea></div>
    <div class="fields"><label for="answer-text">Ответ</label><textarea required maxlength="${limits.answer}" id="answer-text" name="answer" rows="4">${esc(card?.answer ?? '')}</textarea></div>
    ${due}
    ${actions(card ? 'Сохранить' : 'Добавить', '')}</form>
    ${card ? `<button type="button" class="quiet danger" data-action="delete-card" data-deck="${deckId}" data-card="${cardId}">Удалить вопрос</button>` : ''}`);
}

function confirmDelete(deckId, cardId) {
  const deck = getDeck(deckId);
  if (!deck) return;
  if (cardId && !deck.cards.some(card => card.id === cardId)) return;
  openDialog(cardId ? 'Удалить вопрос?' : 'Удалить набор?', `<p class="muted">${cardId
    ? 'Вопрос и история его повторений будут удалены.'
    : `Набор «${esc(deck.name)}» (${count(deck.cards.length)}) и его история будут удалены.`}</p>
    ${actions('Удалить', 'delete-confirmed', `data-deck="${deckId}" data-card="${cardId ?? ''}"`, 'danger-button')}`);
}

function deleteData(deckId, cardId) {
  mutate(data => {
    const deck = requireDeck(deckId, data);
    if (cardId) deck.cards = deck.cards.filter(card => card.id !== cardId);
    else data.decks = data.decks.filter(set => set.id !== deckId);
    pruneSession(data, deckId, cardId || null);
  }, () => {
    closeDialog();
    if (!cardId) go();
    notify(cardId ? 'Вопрос удалён.' : 'Набор удалён.');
  });
}

function stats(deckId) {
  const deck = getDeck(deckId);
  if (!deck) return;
  const s = deckStats(deck);
  openDialog('Прогресс набора', `
    <p class="muted">${esc(deck.name)}</p>
    <dl class="stats-counts"><div><dt>Всего</dt><dd>${number.format(s.total)}</dd></div>
      <div><dt>Новые</dt><dd>${number.format(s.fresh)}</dd></div>
      <div><dt>К повторению</dt><dd>${number.format(s.due)}</dd></div></dl>
    <p class="small">Уже открывали в тренировке и оценили: ${number.format(s.studied)} из ${number.format(s.total)}.</p>
    <progress class="meter" max="${s.total || 1}" value="${s.studied}" aria-label="Вопросы с оценками"></progress>
    <p class="muted small">Оценок за всё время: ${number.format(s.reviews)}.</p>
    ${ratingsSummary(s.ratings)}
    ${s.next ? `<p class="muted small">Ближайшее запланированное повторение: ${displayDate(s.next)}.</p>` : ''}`);
}

function importCards(deckId) {
  if (!getDeck(deckId)) return;
  openDialog('Импорт вопросов', `<p class="muted small">Вставьте текст или выберите файл UTF‑8. В каждой строке — вопрос и ответ. Первую строку «Вопрос;Ответ» можно оставить как заголовок.</p>
    <form class="form import-form" data-form="validate-import" data-deck="${deckId}">
      <div class="fields"><label for="import-text">Вопросы и ответы</label><textarea id="import-text" name="text" rows="5" placeholder="Что такое активное воспроизведение?;Попытка вспомнить информацию по памяти."></textarea></div>
      <div><label class="file-label" for="import-file">Или загрузите файл</label><input type="file" id="import-file" accept=".csv,.tsv,.txt,text/csv,text/plain,text/tab-separated-values"></div>
      <fieldset><legend>Разделитель</legend><div class="formats">
        <label><input type="radio" name="format" value="semicolon" checked> Точка с запятой</label>
        <label><input type="radio" name="format" value="tab"> Табуляция</label>
        <label><input type="radio" name="format" value="comma"> Запятая</label></div></fieldset>
      <p class="muted small">Заключайте поля с разделителем или переносом строки в двойные кавычки. Кавычку внутри поля запишите дважды.</p>
      <button type="submit" class="primary">Проверить</button>
    </form>
    <div id="import-preview" class="import-preview" aria-live="polite" hidden></div>`, 'import');
}

function previewImport(form) {
  const values = new FormData(form);
  const deck = getDeck(form.dataset.deck);
  if (!deck) throw new Error('Набор уже удалён.');
  if (!values.get('text')?.trim()) throw new Error('Вставьте текст или выберите файл с вопросами.');
  const preview = parseImport(values.get('text'), values.get('format'), deck.cards);
  const container = dialog.querySelector('#import-preview');
  const { accepted, errors, duplicates } = preview;
  container.hidden = false;
  container.innerHTML = `<h3 tabindex="-1">Проверка импорта</h3>
    <p class="small">Готово к добавлению: ${number.format(accepted.length)} · Дубли: ${number.format(duplicates)} · Ошибки: ${number.format(errors.length)}</p>
    ${errors.length ? `<ul class="error small">${errors.slice(0, 10).map(({ line, message }) =>
      `<li>${line ? `Строка ${line}. ` : ''}${esc(message)}</li>`).join('')}</ul>` : ''}
    ${errors.length > 10 ? `<p class="error small">Ещё ошибок: ${number.format(errors.length - 10)}.</p>` : ''}
    ${accepted.slice(0, 5).map(({ question, answer }) => `<div class="import-sample"><strong class="question-text">${esc(question)}</strong><p class="answer-snippet">${esc(answer)}</p></div>`).join('')}
    ${accepted.length > 5 ? `<p class="muted small">Показаны первые 5 из ${number.format(accepted.length)}.</p>` : ''}
    ${accepted.length ? `<div class="dialog-actions"><button class="primary" type="button" data-action="commit-import">Добавить ${count(accepted.length)}</button></div>` : ''}`;
  container.preview = preview.accepted;
  container.querySelector('h3').focus();
}

function commitImport() {
  const preview = dialog.querySelector('#import-preview');
  const deckId = dialog.querySelector('form')?.dataset.deck;
  if (preview?.hidden || !preview?.preview?.length || !deckId) return;
  mutate(data => addImported(requireDeck(deckId, data), preview.preview, Date.now()), added => {
    closeDialog();
    notify(added ? `Добавлено: ${count(added)}.` : 'Эти вопросы уже есть в наборе.');
  });
}

function settings() {
  openDialog('Настройки', `<div class="settings-list">
    <button type="button" class="choice" data-action="install-guide">Установка и работа без сети</button>
    <button type="button" class="choice" data-action="export">Скачать резервную копию</button>
    <button type="button" class="choice" data-action="restore">Восстановить из копии</button>
    <button type="button" class="choice" data-action="about">О практике</button>
  </div><p class="muted small">Наборы и история хранятся в этом браузере или установленном приложении. Для переноса на другое устройство скачайте резервную копию.</p>`);
}

function about() {
  openDialog('О практике', `<p class="muted">Прочитайте вопрос, попробуйте ответить по памяти, затем откройте ответ и сравните его со своим.</p>
    <p class="muted small"><strong>Не вспомнил</strong> — ответ не пришёл или оказался неверным. <strong>Частично</strong> — вспомнили верную часть. <strong>Полностью</strong> — восстановили всё существенное.</p>
    <p class="muted small">Алгоритм FSRS-6 назначает следующее повторение по оценкам и времени между попытками. Вопрос с оценкой «Не вспомнил» возвращается в очередь этой тренировки до трёх раз. Каждая попытка обновляет расписание.</p>
    <p class="muted small">Исследования описывают, как попытки вспомнить материал и паузы между повторениями влияют на его удержание. Результат зависит от материала, интервалов и условий обучения.</p>
    <div class="sources small"><h3>Исследования</h3><ul>
      <li><a href="https://doi.org/10.1111/j.1467-9280.2006.01693.x" target="_blank" rel="noopener noreferrer">Рёдигер и Карпике, 2006. Проверка памяти и долговременное удержание</a></li>
      <li><a href="https://doi.org/10.1126/science.1152408" target="_blank" rel="noopener noreferrer">Карпике и Рёдигер, 2008. Роль воспроизведения в обучении</a></li>
      <li><a href="https://doi.org/10.1177/1529100612453266" target="_blank" rel="noopener noreferrer">Данлоски и соавторы, 2013. Обзор методов обучения</a></li>
      <li><a href="https://doi.org/10.1037/0033-2909.132.3.354" target="_blank" rel="noopener noreferrer">Сепеда и соавторы, 2006. Метаанализ интервальной практики</a></li>
    </ul></div>`);
}

function installGuide() {
  const current = platform();
  const guides = {
    ios: '<li>Откройте страницу в Safari.</li><li>В меню «Поделиться» выберите «На экран Домой». При наличии включите «Открыть как веб-приложение».</li><li>Нажмите «Добавить» и запустите приложение с иконки.</li>',
    android: '<li>Откройте страницу в Chrome.</li><li>Откройте меню браузера и выберите «Установить приложение» или «Добавить на главный экран».</li><li>Подтвердите установку и запустите приложение с иконки.</li>',
    mac: '<li>Откройте страницу в Safari, Chrome или Edge.</li><li>В Safari выберите «Добавить в Dock» в меню «Файл». В Chrome или Edge нажмите значок установки в адресной строке или найдите команду установки в меню.</li>',
    desktop: '<li>Откройте страницу в Chrome или Edge.</li><li>Нажмите значок установки в адресной строке или найдите команду установки сайта в меню браузера.</li><li>Подтвердите установку.</li>'
  };
  openDialog('Установка и работа без сети', `<div class="install-guide small">
    ${installed() ? '<p>Приложение установлено.</p>' : `${inTelegram() ? '<p class="muted">Сначала в меню Telegram выберите «Открыть в браузере».</p>' : ''}
    <ol>${guides[current]}</ol>`}
    <p data-offline role="status">${offlineText()}</p>
  </div>
  ${!installed() && !inTelegram() && canPrompt() ? '<button type="button" class="primary install" data-action="install">Установить приложение</button>' : ''}
  <p class="muted small">При первом открытии дождитесь готовности. На iPhone и iPad проверьте её также после запуска с иконки. Если данные в установленном приложении отсутствуют, перенесите их через резервную копию.</p>`, 'install');
}

function offlineText() {
  const status = offlineStatus();
  if (status === 'ready') return 'Готово к работе без интернета.';
  if (status === 'unavailable') return 'Офлайн-режим недоступен в этом браузере. Откройте приложение в обычном окне по HTTPS или на localhost.';
  return 'Подготавливаем приложение к работе без интернета…';
}

function updateInstallation() {
  const hidden = installed();
  const embedded = inTelegram();
  document.querySelectorAll('.install').forEach(button => { button.hidden = hidden; });
  telegramBanner.hidden = !(embedded || fromTelegram) || hidden;
  if (embedded) {
    telegramBanner.querySelector('#telegram-message').textContent = 'Вы открыли приложение внутри Telegram. Для установки выберите «Открыть в браузере» в меню Telegram.';
  }
  const line = dialog.querySelector('[data-offline]');
  if (line) line.textContent = offlineText();
}

async function install() {
  if (installed()) return;
  if (inTelegram() || !canPrompt()) {
    installGuide();
    return;
  }
  try {
    if (!await promptInstall()) installGuide();
    else if (installed()) closeDialog();
    else installGuide();
  } catch {
    installGuide();
  } finally {
    updateInstallation();
  }
}

async function copyLink() {
  try {
    await navigator.clipboard.writeText(new URL('./', location.href).href);
    notify('Ссылка скопирована.');
  } catch {
    openDialog('Ссылка на приложение', `<div class="fields"><label for="site-link">Скопируйте ссылку и откройте её в браузере</label>
      <input readonly id="site-link" autofocus value="${esc(new URL('./', location.href).href)}"></div>`);
    dialog.querySelector('input').select();
  }
}

async function saveBackup() {
  if (!stateView.data) return;
  const data = await readState();
  const now = new Date();
  const payload = JSON.stringify(makeBackup(data, +now), null, 2);
  const url = URL.createObjectURL(new Blob([payload], { type: 'application/json' }));
  const link = document.createElement('a');
  link.download = `praktiki-007-${now.toISOString().slice(0, 10)}.json`;
  link.href = url;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
  closeDialog();
  notify('Резервная копия подготовлена.');
}

function restoreDialog() {
  openDialog('Восстановить из копии', `<p class="muted small">Выберите файл JSON, скачанный из этого приложения. После проверки вы увидите содержимое копии и сможете подтвердить замену данных.</p>
    <form class="form" data-form="restore"><div><label class="file-label" for="backup-file">Резервная копия</label>
    <input type="file" id="backup-file" name="backup" accept=".json,application/json" required></div>${actions('Проверить копию', '')}</form>`, 'restore');
}

async function checkBackup(form) {
  const file = form.elements.backup.files[0];
  const epoch = dialogEpoch;
  const button = form.querySelector('button[type="submit"]');
  button.disabled = true;
  try {
    if (!file) throw new Error('Выберите файл резервной копии.');
    const text = await file.text();
    let raw;
    try {
      raw = JSON.parse(text.replace(/^\uFEFF/u, ''));
    } catch {
      throw new Error('Файл не удалось прочитать как JSON. Выберите резервную копию приложения.');
    }
    const decks = validateBackup(raw);
    if (epoch !== dialogEpoch) return;
    const cards = decks.reduce((sum, deck) => sum + deck.cards.length, 0);
    openDialog('Заменить данные?', `<p>В копии: ${count(decks.length, ['набор', 'набора', 'наборов'])} и ${count(cards)}.</p>
      <p class="muted small">Текущие наборы, оценки и незавершённая тренировка будут заменены. При необходимости сначала скачайте текущую копию.</p>
      ${actions('Восстановить', 'restore-confirmed', '', 'danger-button')}`, 'restore-confirm');
    dialog.querySelector('[data-action="restore-confirmed"]').backup = decks;
  } catch (error) {
    if (epoch === dialogEpoch) report(error);
  } finally {
    button.disabled = false;
  }
}

function restore(decks) {
  if (!Array.isArray(decks)) return;
  mutate(data => {
    data.decks = decks;
    data.session = null;
  }, () => {
    stateView.homeQuery = '';
    stateView.deckQueries.clear();
    stateView.revealed = null;
    closeDialog();
    go();
    notify('Данные восстановлены.');
  });
}

function reveal() {
  if (stateView.busy || !currentCard(stateView.data)) return;
  const button = view.querySelector('#reveal');
  const answer = view.querySelector('#answer');
  if (!button || button.hidden) return;
  stateView.revealed = cardToken();
  button.setAttribute('aria-expanded', 'true');
  button.hidden = true;
  view.querySelector('#recall-hint').hidden = true;
  answer.hidden = false;
  view.querySelector('#grade').hidden = false;
  answer.querySelector('h2').focus({ preventScroll: true });
  const controls = view.querySelector('.practice-controls');
  if (answer.getBoundingClientRect().top > controls.getBoundingClientRect().top - 45) {
    answer.scrollIntoView({ block: 'start' });
  }
}

function grade(value) {
  const current = currentCard(stateView.data);
  if (stateView.busy || !current || stateView.revealed !== cardToken(current)) return;
  const expected = {
    id: stateView.data.session.id, reviewed: stateView.data.session.reviewed,
    cardId: current.card.id, question: current.card.question, answer: current.card.answer
  };
  mutate(data => reviewCurrent(data, expected, value, Date.now()), () => {
    stateView.revealed = null;
    return true;
  });
}

function changePage() {
  closeDialog();
  stateView.revealed = null;
  stateView.visible = pageSize;
  render(true);
}

document.addEventListener('click', event => {
  const button = event.target.closest('[data-action]');
  if (!button || button.disabled || stateView.busy) return;
  const { action, deck, card, mode } = button.dataset;
  if (action === 'retry-load') return load();
  if (action === 'install') return install();
  if (action === 'install-guide') return installGuide();
  if (action === 'copy-link') return copyLink();
  if (action === 'settings') return settings();
  if (action === 'about') return about();
  if (action === 'close') return closeDialog();
  if (!stateView.data) return;
  if (action === 'choose') chooseMode(deck || null);
  if (action === 'start') start(deck || null, mode);
  if (action === 'start-confirmed') {
    if (stateView.data.session?.id !== button.dataset.session) return chooseMode(deck || null);
    start(deck || null, mode, true);
  }
  if (action === 'resume') {
    closeDialog();
    go('train');
  }
  if (action === 'edit-deck') editDeck(deck);
  if (action === 'manage-deck') manageDeck(deck);
  if (action === 'edit-card') editCard(deck, card);
  if (action === 'delete-deck' || action === 'delete-card') confirmDelete(deck, card);
  if (action === 'delete-confirmed') deleteData(deck, card);
  if (action === 'stats') stats(deck);
  if (action === 'import-cards') importCards(deck);
  if (action === 'commit-import') commitImport();
  if (action === 'export') saveBackup().catch(report);
  if (action === 'restore') restoreDialog();
  if (action === 'restore-confirmed') restore(button.backup);
  if (action === 'reveal') reveal();
  if (action === 'grade') grade(Number(button.dataset.grade));
  if (action === 'more') {
    const index = stateView.visible;
    stateView.visible += pageSize;
    renderList();
    view.querySelectorAll('#results .list-row a, #results .list-row button')[index]?.focus();
  }
});

document.addEventListener('submit', event => {
  const form = event.target.closest('[data-form]');
  if (!form) return;
  event.preventDefault();
  if (stateView.busy) return;
  clearError();
  const { deck: deckId, card: cardId } = form.dataset;
  const values = new FormData(form);
  try {
    if (form.dataset.form === 'deck') {
      const name = values.get('name').trim();
      if (!name) throw new Error('Введите название набора.');
      mutate(data => {
        if (deckId) requireDeck(deckId, data).name = name;
        else {
          const newId = crypto.randomUUID();
          data.decks.push({ id: newId, name, cards: [] });
          return newId;
        }
        return deckId;
      }, id => {
        closeDialog();
        go(`set/${id}`);
        notify(deckId ? 'Название сохранено.' : 'Набор создан.');
      });
    }
    if (form.dataset.form === 'card') {
      const question = values.get('question').trim();
      const answer = values.get('answer').trim();
      if (!question || !answer) throw new Error('Заполните вопрос и ответ.');
      mutate(data => {
        const deck = requireDeck(deckId, data);
        if (cardId) {
          const card = deck.cards.find(item => item.id === cardId);
          if (!card) throw new Error('Вопрос уже удалён в другой вкладке.');
          card.question = question;
          card.answer = answer;
        } else deck.cards.push(makeCard(question, answer));
      }, () => {
        closeDialog();
        notify(cardId ? 'Вопрос сохранён.' : 'Вопрос добавлен.');
      });
    }
    if (form.dataset.form === 'validate-import') previewImport(form);
    if (form.dataset.form === 'restore') checkBackup(form);
  } catch (error) {
    report(error);
  }
});

function resetPreview() {
  const preview = dialog.querySelector('#import-preview');
  if (preview) {
    preview.hidden = true;
    preview.preview = null;
  }
  clearError();
}

document.addEventListener('input', event => {
  if (event.target.id === 'search') {
    const { page, id } = route();
    if (page === 'set') stateView.deckQueries.set(id, event.target.value);
    else stateView.homeQuery = event.target.value;
    stateView.visible = pageSize;
    renderList();
  }
  if (event.target.id === 'import-text' || event.target.name === 'format') resetPreview();
});

dialog.addEventListener('change', async event => {
  if (event.target.id !== 'import-file') return;
  const file = event.target.files[0];
  const epoch = dialogEpoch;
  const selection = ++importEpoch;
  resetPreview();
  if (!file) return;
  const textarea = dialog.querySelector('#import-text');
  const submit = dialog.querySelector('button[type="submit"]');
  submit.disabled = true;
  textarea.disabled = true;
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer());
    if (epoch !== dialogEpoch || selection !== importEpoch) return;
    textarea.value = text;
    if (/\.tsv$/i.test(file.name)) dialog.querySelector('input[value="tab"]').checked = true;
  } catch {
    if (epoch === dialogEpoch && selection === importEpoch) report(new Error('Не удалось прочитать файл. Сохраните его в кодировке UTF‑8.'));
  } finally {
    if (selection === importEpoch) {
      submit.disabled = false;
      textarea.disabled = false;
    }
  }
});

dialog.addEventListener('cancel', event => {
  event.preventDefault();
  if (!stateView.busy) closeDialog();
});
window.addEventListener('hashchange', changePage);
window.addEventListener('focus', () => { if (!stateView.busy) refresh(); });
changes?.addEventListener('message', () => { if (!stateView.busy) refresh(); });

document.addEventListener('keydown', event => {
  if (dialog.open || route().page !== 'train' || event.repeat || event.ctrlKey || event.altKey || event.metaKey ||
      event.target.matches('button, a, input, textarea, select, [contenteditable]')) return;
  if (event.code === 'Space' && view.querySelector('#reveal:not([hidden])')) {
    event.preventDefault();
    reveal();
  }
  if (['1', '2', '3'].includes(event.key)) grade(Number(event.key));
});

async function load() {
  try {
    const { state } = await writeState(data => {
      if (!Array.isArray(data.decks)) throw new Error('Не удалось прочитать наборы.');
    });
    stateView.data = state;
    render();
  } catch {
    view.innerHTML = '<h1 class="section-title" tabindex="-1">Хранилище недоступно</h1><p class="muted description">Откройте приложение в обычном окне браузера с доступом к локальному хранилищу.</p><div class="practice-call"><button type="button" class="primary" data-action="retry-load">Попробовать снова</button></div>';
  }
}

initInstallation(updateInstallation);
updateInstallation();
await load();
