// Попап теперь умеет мультисайтовый режим и таймеры

const els = {
  masterEnabled: document.getElementById('masterEnabled'),
  tasksList: document.getElementById('tasksList'),
  refreshAll: document.getElementById('refreshAll'),
  openOptions: document.getElementById('openOptions'),
  // Пер‑вкладочный блок
  tabSection: document.getElementById('tabSection'),
  tabEnabled: document.getElementById('tabEnabled'),
  tabInterval: document.getElementById('tabInterval'),
  tabUnit: document.getElementById('tabUnit'),
  tabBypass: document.getElementById('tabBypass'),
  tabNext: document.getElementById('tabNext'),
  tabCountdown: document.getElementById('tabCountdown'),
  tabRefreshNow: document.getElementById('tabRefreshNow'),
};

const storageSet = (items) => new Promise((resolve) => chrome.storage.sync.set(items, resolve));

function fmtInterval(mins) {
  const m = Math.max(1, Math.floor(Number(mins) || 1));
  return m % 60 === 0 ? `${m / 60} ч` : `${m} мин`;
}

function leftPad(n) { return n < 10 ? `0${n}` : String(n); }

function fmtCountdown(msLeft) {
  if (msLeft == null || !isFinite(msLeft)) return '—';
  if (msLeft < 0) msLeft = 0;
  const s = Math.floor(msLeft / 1000);
  const hh = Math.floor(s / 3600);
  const mm = Math.floor((s % 3600) / 60);
  const ss = s % 60;
  return hh > 0 ? `${hh}:${leftPad(mm)}:${leftPad(ss)}` : `${mm}:${leftPad(ss)}`;
}

function fetchState() {
  return new Promise((resolve) => {
    chrome.runtime.sendMessage({ type: 'getState' }, (res) => resolve(res && res.state ? res.state : { masterEnabled: true, tasks: [] }));
  });
}

function fetchAlarms() {
  return new Promise((resolve) => {
    chrome.runtime.sendMessage({ type: 'getAlarms' }, (res) => resolve(res && Array.isArray(res.alarms) ? res.alarms : []));
  });
}

function fetchActiveTab() {
  return new Promise((resolve) => {
    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => resolve(tabs && tabs[0] ? tabs[0] : null));
  });
}

function fetchTabState(tabId) {
  return new Promise((resolve) => {
    chrome.runtime.sendMessage({ type: 'getTabState', tabId }, (res) => resolve(res ? res.tabState || null : null));
  });
}

function fetchTabAlarm(tabId) {
  return new Promise((resolve) => {
    chrome.runtime.sendMessage({ type: 'getTabAlarm', tabId }, (res) => resolve(res ? res.alarm || null : null));
  });
}

function refreshAllNow() {
  chrome.runtime.sendMessage({ type: 'refreshNow' });
}

function refreshTaskNow(taskId) {
  chrome.runtime.sendMessage({ type: 'refreshNowForTask', taskId });
}

function refreshTabNow(tabId) {
  chrome.runtime.sendMessage({ type: 'refreshNowForTab', tabId });
}

function minutesFromInputs() {
  const val = Math.max(1, Math.floor(Number(els.tabInterval.value) || 1));
  return els.tabUnit.value === 'hours' ? val * 60 : val;
}

function setTabRefresh(tabId, enabled) {
  const payload = {
    type: 'setTabRefresh',
    tabId,
    enabled,
    intervalMinutes: minutesFromInputs(),
    bypassCache: !!els.tabBypass.checked,
  };
  return new Promise((resolve) => chrome.runtime.sendMessage(payload, (res) => resolve(res && res.ok)));
}

async function getPerTabId() {
  if (viewModel && viewModel.tab && Number.isFinite(viewModel.tab.tabId)) {
    return viewModel.tab.tabId;
  }
  const activeTab = await fetchActiveTab();
  return activeTab && activeTab.id != null ? activeTab.id : null;
}

// Будем хранить тайминги, чтобы тикающий таймер не дёргал бэк каждую секунду
let viewModel = { masterEnabled: true, items: [], tab: null };
let tickTimer = null;
let reloadPlanned = false; // чтобы не спамить перезагрузками

function buildViewModel(state, alarms) {
  const map = new Map();
  for (const a of alarms) {
    if (!a || !a.name || typeof a.scheduledTime !== 'number') continue;
    const prefix = 'autoRefresh:';
    if (a.name.startsWith(prefix)) {
      const id = a.name.slice(prefix.length);
      map.set(id, a.scheduledTime);
    }
  }
  return {
    masterEnabled: !!state.masterEnabled,
    items: (state.tasks || []).map(t => ({
      id: t.id,
      enabled: !!t.enabled,
      urlPattern: t.urlPattern,
      intervalMinutes: t.intervalMinutes,
      nextTime: map.get(t.id) || null,
    })),
    tab: viewModel.tab || null,
  };
}

function render() {
  els.masterEnabled.checked = !!viewModel.masterEnabled;

  els.tasksList.innerHTML = '';
  if (!viewModel.items.length) {
    const p = document.createElement('div');
    p.className = 'muted';
    p.textContent = 'Сайтов пока нет — добавь в настройках.';
    els.tasksList.appendChild(p);
  }

  for (const it of viewModel.items) {
    const card = document.createElement('div');
    card.style.border = '1px solid #ddd';
    card.style.padding = '8px';
    card.style.margin = '8px 0';
    card.dataset.taskId = it.id;

    const title = document.createElement('div');
    title.style.display = 'flex';
    title.style.justifyContent = 'space-between';
    title.style.gap = '8px';
    const left = document.createElement('div');
    const right = document.createElement('div');
    right.className = 'muted';

    left.textContent = it.urlPattern || '(шаблон пуст)';
    right.textContent = it.enabled ? 'включен' : 'выключен';

    title.appendChild(left);
    title.appendChild(right);
    card.appendChild(title);

    const meta = document.createElement('div');
    meta.className = 'muted';
    meta.textContent = `Интервал: ${fmtInterval(it.intervalMinutes)}`;
    card.appendChild(meta);

    const timerRow = document.createElement('div');
    timerRow.className = 'row';
    const label = document.createElement('span');
    label.className = 'muted';
    label.textContent = 'Следующее:';
    const value = document.createElement('span');
    value.className = 'value t-next';
    value.textContent = '—';
    timerRow.appendChild(label);
    timerRow.appendChild(value);
    card.appendChild(timerRow);

    const cdRow = document.createElement('div');
    cdRow.className = 'row';
    const cdLabel = document.createElement('span');
    cdLabel.className = 'muted';
    cdLabel.textContent = 'Через:';
    const cdVal = document.createElement('span');
    cdVal.className = 'value t-countdown';
    cdVal.textContent = '—';
    cdRow.appendChild(cdLabel);
    cdRow.appendChild(cdVal);
    card.appendChild(cdRow);

    const actions = document.createElement('div');
    actions.style.display = 'flex';
    actions.style.gap = '8px';
    const btn = document.createElement('button');
    btn.textContent = 'Обновить';
    btn.addEventListener('click', () => refreshTaskNow(it.id));
    actions.appendChild(btn);
    card.appendChild(actions);

    // Проставим текущее время запуска и стартуем подсчёт
    if (it.enabled && viewModel.masterEnabled && it.nextTime) {
      const d = new Date(it.nextTime);
      value.textContent = d.toLocaleTimeString();
      card.dataset.scheduled = String(it.nextTime);
    } else {
      value.textContent = '—';
      delete card.dataset.scheduled;
    }

    els.tasksList.appendChild(card);
  }

  // Пер‑вкладочный блок
  if (!viewModel.tab || !viewModel.tab.tabId) {
    els.tabEnabled.checked = false;
    els.tabBypass.checked = false;
    els.tabInterval.value = '5';
    els.tabUnit.value = 'minutes';
    els.tabNext.textContent = '—';
    els.tabCountdown.textContent = '—';
    delete els.tabSection.dataset.scheduled;
  } else {
    const t = viewModel.tab;
    els.tabEnabled.checked = !!t.enabled;
    els.tabBypass.checked = !!t.bypassCache;
    // Восстановим поля интервала из минут
    const mins = Math.max(1, Math.floor(Number(t.intervalMinutes) || 1));
    if (mins % 60 === 0) {
      els.tabInterval.value = String(mins / 60);
      els.tabUnit.value = 'hours';
    } else {
      els.tabInterval.value = String(mins);
      els.tabUnit.value = 'minutes';
    }
    if (t.enabled && viewModel.masterEnabled && t.nextTime) {
      els.tabNext.textContent = new Date(t.nextTime).toLocaleTimeString();
      els.tabSection.dataset.scheduled = String(t.nextTime);
    } else {
      els.tabNext.textContent = '—';
      delete els.tabSection.dataset.scheduled;
    }
  }
}

function tick() {
  const now = Date.now();
  const nodes = els.tasksList.querySelectorAll('[data-task-id]');
  nodes.forEach((node) => {
    const sched = Number(node.dataset.scheduled);
    const cdEl = node.querySelector('.t-countdown');
    if (!sched || !cdEl) {
      if (cdEl) cdEl.textContent = '—';
      return;
    }
    const left = sched - now;
    cdEl.textContent = fmtCountdown(left);
    // Когда таймер доходит до нуля — мягко обновим данные и часы
    if (left <= 0 && !reloadPlanned) {
      reloadPlanned = true;
      setTimeout(async () => { await reload(); reloadPlanned = false; }, 800);
    }
  });

  // Пер‑вкладочный обратный отсчёт
  const schedTab = Number(els.tabSection && els.tabSection.dataset && els.tabSection.dataset.scheduled);
  if (!schedTab || !isFinite(schedTab)) {
    els.tabCountdown.textContent = '—';
  } else {
    const leftTab = schedTab - now;
    els.tabCountdown.textContent = fmtCountdown(leftTab);
    if (leftTab <= 0 && !reloadPlanned) {
      reloadPlanned = true;
      setTimeout(async () => { await reload(); reloadPlanned = false; }, 800);
    }
  }
}

async function reload() {
  // Текущая вкладка
  const [activeTab, state, alarms] = await Promise.all([
    fetchActiveTab(),
    fetchState(),
    fetchAlarms(),
  ]);
  viewModel = buildViewModel(state, alarms);
  if (activeTab && activeTab.id != null) {
    const [tabState, tabAlarm] = await Promise.all([
      fetchTabState(activeTab.id),
      fetchTabAlarm(activeTab.id),
    ]);
    viewModel.tab = {
      tabId: activeTab.id,
      enabled: !!(tabState && tabState.enabled),
      bypassCache: !!(tabState && tabState.bypassCache),
      intervalMinutes: tabState ? tabState.intervalMinutes : 5,
      nextTime: tabAlarm && typeof tabAlarm.scheduledTime === 'number' ? tabAlarm.scheduledTime : null,
    };
  } else {
    viewModel.tab = null;
  }
  render();
}

// Слушатели UI
els.masterEnabled.addEventListener('change', async () => {
  await storageSet({ masterEnabled: els.masterEnabled.checked });
  // Чуть позже подтянем актуальные будильники
  setTimeout(reload, 200);
});

els.refreshAll.addEventListener('click', () => refreshAllNow());

els.openOptions.addEventListener('click', () => {
  if (chrome.runtime.openOptionsPage) chrome.runtime.openOptionsPage();
});

async function init() {
  await reload();
  // Тикаем раз в секунду — рисуем обратный отсчёт
  tickTimer = setInterval(tick, 1000);
}

init();

// Обработчики пер‑вкладочного блока
els.tabEnabled.addEventListener('change', async () => {
  const tabId = await getPerTabId();
  if (tabId == null) return;
  await setTabRefresh(tabId, els.tabEnabled.checked);
  setTimeout(reload, 200);
});

els.tabInterval.addEventListener('change', async () => {
  if (!els.tabEnabled.checked) return;
  const tabId = await getPerTabId();
  if (tabId == null) return;
  await setTabRefresh(tabId, true);
  setTimeout(reload, 200);
});

els.tabUnit.addEventListener('change', async () => {
  if (!els.tabEnabled.checked) return;
  const tabId = await getPerTabId();
  if (tabId == null) return;
  await setTabRefresh(tabId, true);
  setTimeout(reload, 200);
});

els.tabBypass.addEventListener('change', async () => {
  if (!els.tabEnabled.checked) return;
  const tabId = await getPerTabId();
  if (tabId == null) return;
  await setTabRefresh(tabId, true);
});

els.tabRefreshNow.addEventListener('click', async () => {
  const tabId = await getPerTabId();
  if (tabId == null) return;
  refreshTabNow(tabId);
});
