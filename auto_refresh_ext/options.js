// Логика страницы настроек (мультисайтовая)

const els = {
  masterEnabled: document.getElementById('masterEnabled'),
  statusText: document.getElementById('statusText'),
  tasks: document.getElementById('tasks'),
  addTask: document.getElementById('addTask'),
  saveBtn: document.getElementById('saveBtn')
};

// Дефолт для одной задачи. Не мудрим, минимум настроек
const DEFAULT_TASK = {
  enabled: true,
  intervalMinutes: 60,
  urlPattern: 'https://hh.ru/applicant/resumes*',
  openIfMissing: false,
  bypassCache: false
};

// Дефолтное состояние для новых установок
const DEFAULT_STATE = {
  masterEnabled: true,
  tasks: [ { id: 'task-1', ...DEFAULT_TASK } ]
};

const storageGet = (keys) => new Promise((resolve) => chrome.storage.sync.get(keys, resolve));
const storageSet = (items) => new Promise((resolve) => chrome.storage.sync.set(items, resolve));

function genId() {
  return 'task-' + Math.random().toString(36).slice(2, 8) + '-' + Date.now().toString(36);
}

function toMinutes(value, unit) {
  const n = Math.max(1, Math.floor(Number(value) || 1));
  return unit === 'hours' ? n * 60 : n;
}

function fromMinutes(total) {
  const mins = Math.max(1, Math.floor(Number(total) || 1));
  if (mins % 60 === 0) return { value: mins / 60, unit: 'hours' };
  return { value: mins, unit: 'minutes' };
}

function updateStatusText() {
  els.statusText.textContent = els.masterEnabled.checked ? 'Включено' : 'Выключено';
}

// Права для конкретного шаблона (на уровне домена)
function deriveOriginFromPattern(pattern) {
  try {
    const star = pattern.indexOf('*');
    const base = star >= 0 ? pattern.slice(0, star) : pattern;
    const url = new URL(base);
    return `${url.protocol}//${url.host}/*`;
  } catch (e) {
    return null;
  }
}

function containsPermission(originPattern) {
  return new Promise((resolve) => {
    if (!originPattern) return resolve(false);
    chrome.permissions.contains({ origins: [originPattern] }, (result) => resolve(!!result));
  });
}

function requestPermission(originPattern) {
  return new Promise((resolve) => {
    if (!originPattern) return resolve(false);
    chrome.permissions.request({ origins: [originPattern] }, (granted) => resolve(!!granted));
  });
}

function createTaskRow(task) {
  const row = document.createElement('div');
  row.style.border = '1px solid #ddd';
  row.style.padding = '10px';
  row.style.margin = '8px 0';
  row.dataset.taskId = task.id;

  // Разметка карточки задачи
  row.innerHTML = `
    <div class="row inline" style="align-items:center;">
      <label style="flex:0 0 auto;">Сайт включен</label>
      <input type="checkbox" class="t-enabled" ${task.enabled ? 'checked' : ''} />
    </div>

    <div class="row">
      <label>URL-шаблон</label>
      <input type="text" class="t-url" placeholder="https://site/*" value="${task.urlPattern || ''}">
      <div class="muted">Chrome match pattern, типа: https://hh.ru/applicant/resumes*</div>
    </div>

    <div class="row">
      <label>Интервал</label>
      <div class="inline">
        <input type="number" class="t-ival" min="1" />
        <select class="t-unit">
          <option value="minutes">минут</option>
          <option value="hours">часов</option>
        </select>
      </div>
    </div>

    <div class="row inline">
      <label style="flex:0 0 auto;">Открывать, если вкладки нет</label>
      <input type="checkbox" class="t-open" ${task.openIfMissing ? 'checked' : ''} />
    </div>

    <div class="row inline">
      <label style="flex:0 0 auto;">Обходить кеш</label>
      <input type="checkbox" class="t-bypass" ${task.bypassCache ? 'checked' : ''} />
    </div>

    <div class="row">
      <label>Права</label>
      <div class="inline">
        <button class="t-grant">Выдать доступ</button>
        <span class="t-perms muted">Не проверено</span>
      </div>
    </div>

    <div class="actions">
      <button class="t-remove" style="background:#f8e1e1;">Удалить сайт</button>
    </div>
  `;

  // Проставляем интервал из минут в поля
  const { value, unit } = fromMinutes(task.intervalMinutes);
  row.querySelector('.t-ival').value = String(value);
  row.querySelector('.t-unit').value = unit;

  // Обработчики
  row.querySelector('.t-remove').addEventListener('click', () => {
    latestState.tasks = latestState.tasks.filter(t => t.id !== task.id);
    render();
  });

  row.querySelector('.t-grant').addEventListener('click', async () => {
    const pattern = row.querySelector('.t-url').value.trim();
    const origin = deriveOriginFromPattern(pattern);
    const infoEl = row.querySelector('.t-perms');
    if (!origin) {
      infoEl.textContent = 'Шаблон кривой. Нужен http/https';
      infoEl.className = 't-perms warn';
      return;
    }
    const granted = await requestPermission(origin);
    if (granted) {
      infoEl.textContent = `Доступ есть: ${origin}`;
      infoEl.className = 't-perms ok';
    } else {
      infoEl.textContent = `Права не выдали: ${origin}`;
      infoEl.className = 't-perms warn';
    }
  });

  // Первичная проверка прав
  (async () => {
    const origin = deriveOriginFromPattern(task.urlPattern);
    const infoEl = row.querySelector('.t-perms');
    if (!origin) {
      infoEl.textContent = 'Шаблон кривой. Нужен http/https';
      infoEl.className = 't-perms warn';
      return;
    }
    const has = await containsPermission(origin);
    if (has) {
      infoEl.textContent = `Доступ есть: ${origin}`;
      infoEl.className = 't-perms ok';
    } else {
      infoEl.textContent = `Нет доступа: ${origin}`;
      infoEl.className = 't-perms warn';
    }
  })();

  return row;
}

function collectTaskFromRow(row) {
  const id = row.dataset.taskId;
  const enabled = row.querySelector('.t-enabled').checked;
  const urlPattern = row.querySelector('.t-url').value.trim();
  const openIfMissing = row.querySelector('.t-open').checked;
  const bypassCache = row.querySelector('.t-bypass').checked;
  const ival = row.querySelector('.t-ival').value;
  const unit = row.querySelector('.t-unit').value;
  const intervalMinutes = toMinutes(ival, unit);
  return { id, enabled, urlPattern, openIfMissing, bypassCache, intervalMinutes };
}

let latestState = null;

async function getState() {
  const data = await storageGet(null);
  // Если ещё старый формат — соберём tasks на лету
  if (!Array.isArray(data.tasks)) {
    return {
      masterEnabled: (typeof data.masterEnabled === 'boolean') ? data.masterEnabled : (typeof data.enabled === 'boolean' ? data.enabled : true),
      tasks: [ {
        id: 'task-1',
        enabled: (typeof data.enabled === 'boolean') ? data.enabled : true,
        intervalMinutes: data.intervalMinutes ?? 60,
        urlPattern: data.urlPattern ?? DEFAULT_TASK.urlPattern,
        openIfMissing: !!data.openIfMissing,
        bypassCache: !!data.bypassCache,
      } ]
    };
  }
  return {
    masterEnabled: (typeof data.masterEnabled === 'boolean') ? data.masterEnabled : true,
    tasks: data.tasks && data.tasks.length ? data.tasks : [ { id: 'task-1', ...DEFAULT_TASK } ]
  };
}

function render() {
  if (!latestState) return;
  els.masterEnabled.checked = !!latestState.masterEnabled;
  updateStatusText();

  // Рисуем список задач
  els.tasks.innerHTML = '';
  for (const t of latestState.tasks) {
    els.tasks.appendChild(createTaskRow(t));
  }
}

async function init() {
  latestState = await getState();
  render();
}

els.masterEnabled.addEventListener('change', updateStatusText);

els.addTask.addEventListener('click', () => {
  const id = genId();
  latestState.tasks.push({ id, ...DEFAULT_TASK });
  render();
});

els.saveBtn.addEventListener('click', async () => {
  // Забираем значения из DOM назад в стейт
  const nodes = Array.from(els.tasks.querySelectorAll('[data-task-id]'));
  const tasks = nodes.map(collectTaskFromRow);
  const masterEnabled = els.masterEnabled.checked;

  await storageSet({ masterEnabled, tasks });
});

init();
