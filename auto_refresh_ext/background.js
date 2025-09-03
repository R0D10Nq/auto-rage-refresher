// Сервис-воркер на заднем плане (MV3) для Auto Page Refresher.
// Теперь тащим несколько сайтов: для каждого свой интервал и свои опции.
// На каждый сайт вешаем отдельный будильник и не мудрим.

const DEFAULT_TASK = {
  enabled: true,
  intervalMinutes: 60,
  urlPattern: 'https://hh.ru/applicant/resumes*',
  openIfMissing: false,
  bypassCache: false,
};

const DEFAULT_STATE = {
  masterEnabled: true,
  tasks: [
    { id: 'task-1', ...DEFAULT_TASK },
  ],
};

const ALARM_PREFIX = 'autoRefresh:'; // имя будильника = autoRefresh:<taskId>
const TAB_ALARM_PREFIX = 'tabRefresh:'; // имя будильника для вкладки = tabRefresh:<tabId>

// Небольшие обёртки в промисы для колбэчных API chrome.*
const storageGet = (keys) => new Promise((resolve) => chrome.storage.sync.get(keys, resolve));
const storageSet = (items) => new Promise((resolve) => chrome.storage.sync.set(items, resolve));
const alarmsCreate = (name, info) => new Promise((resolve) => { chrome.alarms.create(name, info); resolve(); });
const alarmsClear = (name) => new Promise((resolve) => chrome.alarms.clear(name, (cleared) => resolve(cleared)));
const alarmsGet = (name) => new Promise((resolve) => chrome.alarms.get(name, (alarm) => resolve(alarm)));
const alarmsGetAll = () => new Promise((resolve) => chrome.alarms.getAll((arr) => resolve(arr || [])));
const tabsQuery = (queryInfo) => new Promise((resolve) => chrome.tabs.query(queryInfo, (tabs) => resolve(tabs)));
const tabsReload = (tabId, props) => new Promise((resolve) => chrome.tabs.reload(tabId, props, () => resolve()));
const tabsCreate = (createProps) => new Promise((resolve) => chrome.tabs.create(createProps, (tab) => resolve(tab)));

// Сессионное хранилище для пер‑вкладочных настроек (живёт, пока живёт сессия профиля)
const sessionArea = chrome.storage.session || chrome.storage.local; // на крайний случай подстелим local
const sessionGet = (keys) => new Promise((resolve) => sessionArea.get(keys, resolve));
const sessionSet = (items) => new Promise((resolve) => sessionArea.set(items, resolve));
const sessionRemove = (keys) => new Promise((resolve) => sessionArea.remove(keys, resolve));

// Достаём состояние. Если старый формат — мигрируем в новый на лету.
async function getState() {
  const data = await storageGet(null); // берём всё и не паримся

  // Миграция: если нет tasks, собираем их из старых ключей
  if (!Array.isArray(data.tasks)) {
    const taskFromOld = {
      id: 'task-1',
      enabled: data.enabled ?? DEFAULT_TASK.enabled,
      intervalMinutes: data.intervalMinutes ?? DEFAULT_TASK.intervalMinutes,
      urlPattern: data.urlPattern ?? DEFAULT_TASK.urlPattern,
      openIfMissing: data.openIfMissing ?? DEFAULT_TASK.openIfMissing,
      bypassCache: data.bypassCache ?? DEFAULT_TASK.bypassCache,
    };
    const state = {
      masterEnabled: data.enabled ?? DEFAULT_STATE.masterEnabled,
      tasks: [taskFromOld],
    };
    // Пишем назад в новом формате, чтобы всё стало консистентно
    await storageSet(state);
    return state;
  }

  return {
    masterEnabled: typeof data.masterEnabled === 'boolean' ? data.masterEnabled : DEFAULT_STATE.masterEnabled,
    tasks: Array.isArray(data.tasks) && data.tasks.length > 0 ? data.tasks : DEFAULT_STATE.tasks,
  };
}

function clampInterval(mins) {
  // Минимальный период chrome.alarms: 1 минута.
  return Math.max(1, Math.floor(Number(mins) || DEFAULT_TASK.intervalMinutes));
}

async function scheduleAlarmForTask(task) {
  const mins = clampInterval(task.intervalMinutes);
  const name = `${ALARM_PREFIX}${task.id}`;
  await alarmsClear(name);
  await alarmsCreate(name, { delayInMinutes: mins, periodInMinutes: mins });
}

async function clearAlarmByTaskId(taskId) {
  const name = `${ALARM_PREFIX}${taskId}`;
  await alarmsClear(name);
}

async function clearAllTaskAlarms() {
  const all = await alarmsGetAll();
  await Promise.all(
    all.filter(a => typeof a.name === 'string' && a.name.startsWith(ALARM_PREFIX))
       .map(a => alarmsClear(a.name))
  );
}

// ===== Пер‑вкладочный режим =====
async function getTabTasksMap() {
  const data = await sessionGet(['tabTasks']);
  const map = data && typeof data.tabTasks === 'object' ? data.tabTasks : {};
  return map;
}

async function saveTabTasksMap(map) {
  await sessionSet({ tabTasks: map });
}

async function scheduleAlarmForTab(tabId, intervalMinutes) {
  const mins = clampInterval(intervalMinutes);
  const name = `${TAB_ALARM_PREFIX}${tabId}`;
  await alarmsClear(name);
  await alarmsCreate(name, { delayInMinutes: mins, periodInMinutes: mins });
}

async function clearAlarmForTab(tabId) {
  const name = `${TAB_ALARM_PREFIX}${tabId}`;
  await alarmsClear(name);
}

function extractOpenUrlFromPattern(pattern) {
  // Если в шаблоне есть звёздочка *, открываем часть до первой *. Если нет, берём как есть.
  if (!pattern) return 'https://hh.ru/applicant/resumes';
  const idx = pattern.indexOf('*');
  if (idx === -1) return pattern;
  const base = pattern.slice(0, idx);
  // Возвращаем базовую часть URL как есть
  return base.endsWith('/') ? base : base;
}

async function doRefreshTask(task) {
  if (!task || !task.enabled) return;

  let tabs = [];
  try {
    // Ищем вкладки по шаблону (если выданы права на домен)
    tabs = await tabsQuery({ url: [task.urlPattern] });
  } catch (e) {
    // План Б: собираем все вкладки и фильтруем по вхождению строки
    const all = await tabsQuery({});
    tabs = all.filter(t => typeof t.url === 'string' && t.url.includes(task.urlPattern.replace('*', '')));
  }

  if (tabs.length > 0) {
    for (const t of tabs) {
      try {
        await tabsReload(t.id, { bypassCache: !!task.bypassCache });
      } catch (e) {
        // Ошибки перезагрузки игнорируем
      }
    }
  } else if (task.openIfMissing) {
    const openUrl = extractOpenUrlFromPattern(task.urlPattern);
    try {
      await tabsCreate({ url: openUrl, active: false });
    } catch (e) {
      // Ошибки создания вкладки тоже пропускаем
    }
  }
}

async function doRefreshAll() {
  const { masterEnabled, tasks } = await getState();
  if (!masterEnabled) return;
  for (const task of tasks) {
    await doRefreshTask(task);
  }
}

async function rescheduleAll() {
  const { masterEnabled, tasks } = await getState();
  // Сначала чистим все наши будильники, чтобы не плодить дубли
  await clearAllTaskAlarms();

  if (!masterEnabled) return;
  for (const task of tasks) {
    if (task.enabled) {
      await scheduleAlarmForTask(task);
    }
  }
}

chrome.runtime.onInstalled.addListener(async () => {
  // При установке приводим к новому формату и вешаем будильники
  await getState();
  await rescheduleAll();
});

chrome.runtime.onStartup.addListener(async () => {
  // На старте браузера пересобираем расписание
  await rescheduleAll();
});

// Когда вкладка закрывается — чистим её будильник и сессию, чтобы не висело мёртвым грузом
chrome.tabs.onRemoved.addListener(async (tabId) => {
  try {
    const map = await getTabTasksMap();
    if (map && map[tabId]) {
      delete map[tabId];
      await saveTabTasksMap(map);
    }
  } catch (e) { /* no‑op */ }
  await clearAlarmForTab(tabId);
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'sync') return;
  // Если кто-то правил masterEnabled или tasks — пересобираем расписание
  if (changes.masterEnabled || changes.tasks || changes.enabled || changes.intervalMinutes || changes.urlPattern || changes.openIfMissing) {
    rescheduleAll();
  }
});

chrome.alarms.onAlarm.addListener(async (alarm) => {
  if (!alarm || !alarm.name) return;
  // Сайтовый будильник
  if (alarm.name.startsWith(ALARM_PREFIX)) {
    const taskId = alarm.name.slice(ALARM_PREFIX.length);
    const { masterEnabled, tasks } = await getState();
    if (!masterEnabled) return;
    const task = tasks.find(t => t.id === taskId);
    if (task) await doRefreshTask(task);
    return;
  }
  // Будильник для конкретной вкладки
  if (alarm.name.startsWith(TAB_ALARM_PREFIX)) {
    const tabIdStr = alarm.name.slice(TAB_ALARM_PREFIX.length);
    const tabId = Number(tabIdStr);
    if (!Number.isFinite(tabId)) return;
    try {
      // Глобальный тумблер отрубает и пер‑вкладочные обновления
      const { masterEnabled } = await getState();
      if (!masterEnabled) return;
      const map = await getTabTasksMap();
      const cfg = map[tabId];
      if (!cfg || cfg.enabled === false) return;
      await tabsReload(tabId, { bypassCache: !!cfg.bypassCache });
    } catch (e) {
      // Могла умереть вкладка — ничего страшного
    }
  }
});

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (!msg || !msg.type) return;

  if (msg.type === 'refreshNow') {
    // Обновить всё сразу
    doRefreshAll().then(() => sendResponse({ ok: true })).catch(() => sendResponse({ ok: false }));
    return true;
  }

  if (msg.type === 'refreshNowForTask' && msg.taskId) {
    getState().then(({ tasks }) => {
      const task = tasks.find(t => t.id === msg.taskId);
      if (!task) return sendResponse({ ok: false });
      return doRefreshTask(task).then(() => sendResponse({ ok: true })).catch(() => sendResponse({ ok: false }));
    });
    return true;
  }

  if (msg.type === 'getAlarms') {
    alarmsGetAll().then((arr) => sendResponse({ alarms: arr || [] })).catch(() => sendResponse({ alarms: [] }));
    return true;
  }

  if (msg.type === 'getState') {
    getState().then((state) => sendResponse({ state })).catch(() => sendResponse({ state: DEFAULT_STATE }));
    return true;
  }

  if (msg.type === 'getNextAlarm') {
    // Старый вызов: вернём ближайший будильник из всех
    alarmsGetAll().then((arr) => {
      const sorted = (arr || []).sort((a, b) => (a.scheduledTime || 0) - (b.scheduledTime || 0));
      sendResponse({ alarm: sorted[0] || null });
    }).catch(() => sendResponse({ alarm: null }));
    return true;
  }

  // ===== Сообщения для пер‑вкладочного режима =====
  if (msg.type === 'getTabState' && Number.isFinite(msg.tabId)) {
    getTabTasksMap().then((map) => {
      const cfg = map[msg.tabId] || null;
      sendResponse({ tabState: cfg });
    });
    return true;
  }

  if (msg.type === 'setTabRefresh' && Number.isFinite(msg.tabId)) {
    (async () => {
      const map = await getTabTasksMap();
      const enabled = !!msg.enabled;
      const intervalMinutes = clampInterval(msg.intervalMinutes);
      const bypassCache = !!msg.bypassCache;
      if (!enabled) {
        delete map[msg.tabId];
        await saveTabTasksMap(map);
        await clearAlarmForTab(msg.tabId);
        return { ok: true };
      } else {
        map[msg.tabId] = { enabled: true, intervalMinutes, bypassCache };
        await saveTabTasksMap(map);
        await scheduleAlarmForTab(msg.tabId, intervalMinutes);
        return { ok: true };
      }
    })().then((res) => sendResponse(res)).catch(() => sendResponse({ ok: false }));
    return true;
  }

  if (msg.type === 'getTabAlarm' && Number.isFinite(msg.tabId)) {
    const name = `${TAB_ALARM_PREFIX}${msg.tabId}`;
    alarmsGet(name).then((alarm) => sendResponse({ alarm: alarm || null })).catch(() => sendResponse({ alarm: null }));
    return true;
  }

  if (msg.type === 'refreshNowForTab' && Number.isFinite(msg.tabId)) {
    (async () => {
      const map = await getTabTasksMap();
      const cfg = map[msg.tabId] || {};
      try {
        await tabsReload(msg.tabId, { bypassCache: !!cfg.bypassCache });
        return { ok: true };
      } catch (e) {
        return { ok: false };
      }
    })().then((res) => sendResponse(res)).catch(() => sendResponse({ ok: false }));
    return true;
  }
});
