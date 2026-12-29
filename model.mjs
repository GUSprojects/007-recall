import { createEmptyCard, fsrs, Rating, State } from './assets/ts-fsrs-5.2.3.mjs';

export const grades = [
  { value: Rating.Again, label: 'Не вспомнил' },
  { value: Rating.Hard, label: 'Частично' },
  { value: Rating.Good, label: 'Полностью' }
];

export const modes = {
  mixed: 'По расписанию',
  new: 'Новые',
  due: 'К повторению',
  ahead: 'Досрочно'
};

export const limits = { name: 90, question: 2000, answer: 8000, batch: 2000 };
const scheduler = fsrs({
  request_retention: 0.9,
  enable_fuzz: false,
  enable_short_term: true,
  learning_steps: ['1m'],
  relearning_steps: ['10m']
});
const maxRetries = 3;
const backupFormat = 'praktiki-007';
const timeFields = ['due', 'last_review'];
const integerFields = ['elapsed_days', 'scheduled_days', 'learning_steps', 'reps', 'lapses'];

export function makeCard(question, answer, now = Date.now()) {
  return {
    id: crypto.randomUUID(),
    question,
    answer,
    schedule: serializeSchedule(createEmptyCard(new Date(now))),
    reviews: []
  };
}

export function initialData() {
  return {
    schema: 1,
    decks: [{
      id: crypto.randomUUID(),
      name: 'Как работает память',
      cards: [
        makeCard('Что такое активное воспроизведение?', 'Попытка вспомнить информацию по памяти. Например, объяснить идею своими словами, прежде чем заглянуть в конспект.'),
        makeCard('Что такое интервальное повторение?', 'Повторение материала с паузами между попытками. Например, вернуться к вопросу завтра, а затем через несколько дней.'),
        makeCard('Зачем открывать ответ после попытки вспомнить?', 'Чтобы сверить свою версию с ответом, заметить пропуски и исправить ошибки.'),
        makeCard('Как понять, что ответ был частичным?', 'Удалось вспомнить часть нужной информации, но в ответе остались пропуски или ошибки.'),
        makeCard('По каким данным FSRS выбирает следующее повторение?', 'По истории попыток, их оценкам и времени между повторениями. Алгоритм обновляет оценку трудности и устойчивости воспоминания для каждого вопроса.')
      ]
    }],
    session: null
  };
}

function serializeSchedule(schedule) {
  return { ...schedule, due: +schedule.due, last_review: schedule.last_review == null ? null : +schedule.last_review };
}

export function scheduleReview(schedule, grade, now) {
  if (!grades.some(option => option.value === grade)) throw new Error('Неизвестная оценка.');
  const time = Math.max(now, (schedule.last_review ?? now - 1) + 1);
  const card = { ...schedule, due: new Date(schedule.due), last_review: schedule.last_review == null ? undefined : new Date(schedule.last_review) };
  return serializeSchedule(scheduler.next(card, new Date(time), grade).card);
}

export function candidates(decks, mode, now) {
  const entries = decks.flatMap(deck => deck.cards.map(card => ({ deckId: deck.id, card })));
  const fresh = entries.filter(({ card }) => card.schedule.state === State.New);
  const studied = entries.filter(({ card }) => card.schedule.state !== State.New);
  studied.sort((a, b) => a.card.schedule.due - b.card.schedule.due);
  const due = studied.filter(({ card }) => card.schedule.due <= now);
  if (mode === 'new') return fresh;
  if (mode === 'due') return due;
  if (mode === 'ahead') return studied.filter(({ card }) => card.schedule.due > now);
  return [...due, ...fresh];
}

export function startPractice(data, deckId, mode, now) {
  if (!Object.hasOwn(modes, mode)) throw new Error('Неизвестный режим.');
  const decks = deckId ? data.decks.filter(deck => deck.id === deckId) : data.decks;
  const queue = candidates(decks, mode, now).map(({ deckId, card }) => ({ deckId, cardId: card.id, retries: 0 }));
  if (!queue.length) throw new Error('В этом режиме пока нет вопросов.');
  data.session = {
    id: crypto.randomUUID(), deckId, mode, queue, total: queue.length,
    reviewed: 0, finished: false, ratings: [0, 0, 0], deferred: 0
  };
}

export function currentCard(data) {
  const item = data.session?.queue[0];
  if (!item) return null;
  const deck = data.decks.find(deck => deck.id === item.deckId);
  const card = deck?.cards.find(card => card.id === item.cardId);
  return card ? { item, deck, card } : null;
}

export function pruneSession(data, deckId, cardId = null) {
  const session = data.session;
  if (!session || session.finished) return;
  if (!cardId && session.deckId === deckId) {
    data.session = null;
    return;
  }
  const previous = session.queue.length;
  session.queue = session.queue.filter(item => item.deckId !== deckId || (cardId && item.cardId !== cardId));
  const removed = previous - session.queue.length;
  session.total -= removed;
  if (!session.queue.length) {
    if (session.reviewed) session.finished = true;
    else data.session = null;
  }
}

export function reviewCurrent(data, expected, grade, now) {
  const session = data.session;
  const current = currentCard(data);
  if (!current || session.id !== expected.id || session.reviewed !== expected.reviewed ||
      current.card.id !== expected.cardId || current.card.question !== expected.question ||
      current.card.answer !== expected.answer) {
    throw new Error('Вопрос изменился в другой вкладке. Проверьте текущий вопрос перед оценкой.');
  }
  const { card, item } = current;
  card.schedule = scheduleReview(card.schedule, grade, now);
  card.reviews.push({ at: card.schedule.last_review, grade });
  session.queue.shift();
  session.reviewed += 1;
  session.ratings[grade - 1] += 1;
  if (grade === Rating.Again) {
    if (item.retries < maxRetries) {
      session.queue.splice(Math.min(3, session.queue.length), 0, { ...item, retries: item.retries + 1 });
    } else {
      session.deferred += 1;
    }
  }
  session.finished = !session.queue.length;
}

export function deckStats(deck, now = Date.now()) {
  const result = { total: deck.cards.length, fresh: 0, due: 0, studied: 0, next: null, reviews: 0, ratings: [0, 0, 0] };
  for (const card of deck.cards) {
    if (card.schedule.state === State.New) result.fresh += 1;
    else {
      result.studied += 1;
      if (card.schedule.due <= now) result.due += 1;
      else result.next = Math.min(result.next ?? Infinity, card.schedule.due);
    }
    for (const review of card.reviews) result.ratings[review.grade - 1] += 1;
    result.reviews += card.reviews.length;
  }
  return result;
}

export function normalize(text) {
  return text.normalize('NFKC').toLocaleLowerCase('ru').replaceAll('ё', 'е').replace(/\s+/g, ' ').trim();
}

export function matches(text, query) {
  const haystack = normalize(text);
  return normalize(query).split(' ').every(word => haystack.includes(word));
}

function pairKey(question, answer) {
  return JSON.stringify([normalize(question), normalize(answer)]);
}

function readDelimited(text, delimiter) {
  const rows = [];
  let fields = [];
  let field = '';
  let quoted = false;
  let closedQuote = false;
  let line = 1;
  let rowLine = 1;
  let malformed = false;
  function finishField() {
    fields.push(field.trim());
    field = '';
    closedQuote = false;
  }
  function finishRow() {
    finishField();
    if (fields.some(Boolean) || malformed) rows.push({ fields, line: rowLine, malformed });
    fields = [];
    malformed = false;
  }
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];
    if (char === '"') {
      if (quoted && text[i + 1] === '"') {
        field += '"';
        i += 1;
      } else if (quoted) {
        quoted = false;
        closedQuote = true;
      } else if (!field.trim() && !closedQuote) {
        field = '';
        quoted = true;
      } else if (closedQuote) {
        malformed = true;
      } else {
        field += char;
      }
    } else if (char === '\n') {
      line += 1;
      if (quoted) field += char;
      else {
        finishRow();
        rowLine = line;
      }
    } else if (!quoted && char === delimiter) {
      finishField();
    } else if (!closedQuote) {
      field += char;
    } else if (!/\s/u.test(char)) {
      malformed = true;
    }
  }
  malformed ||= quoted;
  finishRow();
  return rows;
}

export function parseImport(input, format, existing = []) {
  const text = input.replace(/^\uFEFF/u, '').replace(/\r\n?/g, '\n');
  const delimiter = { tab: '\t', semicolon: ';', comma: ',' }[format];
  if (!delimiter || !text.trim()) return { accepted: [], errors: [], duplicates: 0 };
  const parsed = readDelimited(text, delimiter);
  const header = parsed[0]?.fields.map(normalize);
  if (header?.length === 2 && ((header[0] === 'вопрос' && header[1] === 'ответ') ||
      (header[0] === 'question' && header[1] === 'answer'))) parsed.shift();
  if (parsed.length > limits.batch) {
    return { accepted: [], errors: [{ line: 0, message: `За один раз можно проверить до ${limits.batch} строк.` }], duplicates: 0 };
  }
  const seen = new Set(existing.map(card => pairKey(card.question, card.answer)));
  const result = { accepted: [], errors: [], duplicates: 0 };
  for (const { fields: [question, answer], fields, line, malformed } of parsed) {
    if (malformed || fields.length !== 2 || !question || !answer) {
      result.errors.push({ line, message: 'Нужны два заполненных поля. Проверьте разделитель и кавычки.' });
    } else if (question.length > limits.question || answer.length > limits.answer) {
      result.errors.push({ line, message: 'Вопрос или ответ превышает допустимую длину.' });
    } else {
      const key = pairKey(question, answer);
      if (seen.has(key)) result.duplicates += 1;
      else {
        seen.add(key);
        result.accepted.push({ question, answer, line });
      }
    }
  }
  return result;
}

export function addImported(deck, rows, now) {
  const existing = new Set(deck.cards.map(card => pairKey(card.question, card.answer)));
  let added = 0;
  for (const { question, answer } of rows) {
    const key = pairKey(question, answer);
    if (existing.has(key)) continue;
    existing.add(key);
    deck.cards.push(makeCard(question, answer, now));
    added += 1;
  }
  return added;
}

export function makeBackup(data, now = Date.now()) {
  return { format: backupFormat, version: 1, exportedAt: new Date(now).toISOString(), decks: data.decks };
}

export function validateBackup(raw) {
  function require(condition, message) {
    if (!condition) throw new Error(message);
  }
  const validText = (value, max) => typeof value === 'string' && value.trim().length > 0 && value.length <= max;
  const validTime = value => Number.isSafeInteger(value) && value >= 0 && value <= 253402300799999;
  const ids = new Set();
  function validateId(id) {
    require(typeof id === 'string' && /^[a-zA-Z0-9_-]{1,80}$/.test(id) && !ids.has(id), 'В копии есть неверные или повторяющиеся идентификаторы.');
    ids.add(id);
    return id;
  }
  require(raw?.format === backupFormat && raw.version === 1 && Array.isArray(raw.decks), 'Выберите резервную копию «007. Воспроизведение» версии 1.');
  return raw.decks.map(deck => {
    require(validText(deck?.name, limits.name) && Array.isArray(deck.cards), 'В резервной копии есть некорректный набор.');
    return {
      id: validateId(deck.id), name: deck.name,
      cards: deck.cards.map(card => {
        require(validText(card?.question, limits.question) && validText(card.answer, limits.answer), 'В резервной копии есть пустой или слишком длинный вопрос или ответ.');
        const schedule = card.schedule;
        require(schedule && [State.New, State.Learning, State.Review, State.Relearning].includes(schedule.state), 'В копии повреждено расписание вопроса.');
        const isNew = schedule.state === State.New;
        require(validTime(schedule.due) && (isNew ? schedule.last_review === null : validTime(schedule.last_review) && schedule.due >= schedule.last_review) &&
          Number.isFinite(schedule.stability) && schedule.stability >= (isNew ? 0 : 0.001) && schedule.stability <= 36500 &&
          Number.isFinite(schedule.difficulty) && (isNew ? schedule.difficulty === 0 : schedule.difficulty >= 1 && schedule.difficulty <= 10) &&
          integerFields.every(key => Number.isSafeInteger(schedule[key]) && schedule[key] >= 0) &&
          schedule.learning_steps <= 1 && schedule.lapses <= schedule.reps, 'В копии повреждено расписание вопроса.');
        let last = -1;
        require(Array.isArray(card.reviews) && card.reviews.every(review => {
          const valid = validTime(review?.at) && review.at > last && grades.some(grade => grade.value === review.grade);
          if (valid) last = review.at;
          return valid;
        }) && card.reviews.length === schedule.reps &&
          (isNew ? last === -1 : last >= 0 && last === schedule.last_review), 'В копии повреждена история оценок.');
        return {
          id: validateId(card.id), question: card.question, answer: card.answer,
          schedule: Object.fromEntries([...timeFields, ...integerFields, 'stability', 'difficulty', 'state'].map(key => [key, schedule[key]])),
          reviews: card.reviews.map(({ at, grade }) => ({ at, grade }))
        };
      })
    };
  });
}
