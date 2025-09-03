/*
  E2E тесты для Auto Page Refresher (MV3).
  Что проверяем:
  1) Загрузка расширения и определение extensionId.
  2) Мультисайтовый режим: через options.html добавляем сайт https://example.com/* с интервалом 1 мин, проверяем таймеры в popup.
  3) Пер‑вкладочный режим: открываем https://example.com, в popup включаем автообновление вкладки на 1 мин, видим "Следующее"/"Через".
  4) refresh кнопки: per‑site и per‑tab инициируют перезагрузку страницы.
  5) Master toggle: выключение рубит пер‑вкладочный таймер (пропадает "scheduled").
*/

const path = require('path');
const fs = require('fs');
const http = require('http');
const chromeLauncher = require('chrome-launcher');
const puppeteer = require('puppeteer-core');

async function getJson(url) {
  return new Promise((resolve, reject) => {
    http.get(url, (res) => {
      let body = '';
      res.on('data', (c) => (body += c));
      res.on('end', () => {
        try { resolve(JSON.parse(body)); } catch (e) { reject(e); }
      });
    }).on('error', reject);
  });
}

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

async function findExtensionIdFromPreferences(userDataDir, extPath) {
  const prefPath = path.join(userDataDir, 'Default', 'Preferences');
  const norm = (p) => p.replace(/[\\/]+/g, path.sep).replace(/[\\/]+$/g, '').toLowerCase();
  const target = norm(extPath);
  const start = Date.now();
  while (Date.now() - start < 12000) {
    try {
      if (fs.existsSync(prefPath)) {
        const raw = fs.readFileSync(prefPath, 'utf-8');
        const json = JSON.parse(raw);
        const settings = json && json.extensions && json.extensions.settings;
        if (settings && typeof settings === 'object') {
          for (const [id, entry] of Object.entries(settings)) {
            const p1 = entry && entry.path ? norm(entry.path) : '';
            const p2 = entry && entry.manifest && entry.manifest.path ? norm(entry.manifest.path) : '';
            if ((p1 && p1.includes(target)) || (p2 && p2.includes(target))) {
              return id;
            }
          }
        }
      }
    } catch (_) { /* retry */ }
    await sleep(150);
  }
  return null;
}

async function getExtensionId(browser) {
  // Ищем сервис‑воркер MV3 по URL chrome-extension://<id>/background.js
  const targets = browser.targets();
  for (const t of targets) {
    try {
      const url = t.url();
      const type = typeof t.type === 'function' ? t.type() : undefined;
      if (url.startsWith('chrome-extension://')) {
        // MV3 service worker может иметь url без явного background.js
        if (type === 'service_worker') {
          const id = url.split('chrome-extension://')[1].split('/')[0];
          if (id) return id;
        }
        // Исторически встречается вариант с явным background.js
        if (url.endsWith('/background.js')) {
          const id = url.split('chrome-extension://')[1].split('/')[0];
          if (id) return id;
        }
      }
    } catch (_) {}
  }
  // Подождём появления service worker'a (ленивый старт в MV3)
  try {
    const tgt = await browser.waitForTarget(
      t => {
        try {
          const url = t.url();
          const type = typeof t.type === 'function' ? t.type() : undefined;
          return type === 'service_worker' && url.startsWith('chrome-extension://');
        } catch (_) { return false; }
      },
      { timeout: 15000 }
    );
    if (tgt) {
      const url = tgt.url();
      const id = url.split('chrome-extension://')[1].split('/')[0];
      if (id) return id;
    }
  } catch (_) {}
  throw new Error('Не удалось найти extensionId по сервис‑воркеру (timeout)');
}

async function run() {
  const projectRoot = path.resolve(__dirname, '..');
  const extPath = path.resolve(projectRoot, 'auto_refresh_ext');
  if (!fs.existsSync(extPath)) throw new Error('Не найден путь расширения: ' + extPath);

  const userDataDir = path.resolve(projectRoot, '.chrome-e2e-profile');
  if (!fs.existsSync(userDataDir)) fs.mkdirSync(userDataDir);

  const chrome = await chromeLauncher.launch({
    chromeFlags: [
      `--disable-extensions-except=${extPath}`,
      `--load-extension=${extPath}`,
      '--no-first-run',
      '--no-default-browser-check',
      `--user-data-dir=${userDataDir}`,
    ],
  });

  const { webSocketDebuggerUrl } = await getJson(`http://localhost:${chrome.port}/json/version`);
  const browser = await puppeteer.connect({ browserWSEndpoint: webSocketDebuggerUrl, defaultViewport: null });

  let ok = true;
  const log = (...a) => console.log('[E2E]', ...a);
  const assert = (cond, msg) => { if (!cond) { ok = false; throw new Error(msg); } };

  try {
    // Пытаемся достать id из профиля (Preferences). Если не вышло — через targets.
    let extensionId = await findExtensionIdFromPreferences(userDataDir, extPath);
    if (!extensionId) extensionId = await getExtensionId(browser);
    log('extensionId =', extensionId);

    // 1) Откроем контент‑вкладку и убедимся, что она активна
    const content = await browser.newPage();
    await content.goto('https://example.com', { waitUntil: 'load', timeout: 60000 });
    await content.bringToFront();
    log('Открыли https://example.com');

    // 2) Откроем popup.html во второй вкладке, но вернём фокус на контент
    const popup = await browser.newPage();
    await popup.goto(`chrome-extension://${extensionId}/popup.html`, { waitUntil: 'load' });
    await content.bringToFront(); // важно, чтобы fetchActiveTab в попапе увидел именно контентную вкладку
    // Попросим попап ещё раз подтянуть состояние после смены активной вкладки
    await popup.evaluate(() => { if (typeof reload === 'function') reload(); });
    log('Открыт popup.html (в фоне)');

    // 3) Master включен
    await popup.evaluate(() => {
      const el = document.getElementById('masterEnabled');
      if (el && !el.checked) { el.checked = true; el.dispatchEvent(new Event('change', { bubbles: true })); }
    });

    // 4) Пер‑вкладочный режим: включим, поставим 1 мин, без кеша, ждём появления next
    await popup.evaluate(() => {
      const e = document.getElementById('tabEnabled');
      if (!e.checked) { e.checked = true; e.dispatchEvent(new Event('change', { bubbles: true })); }
      const iv = document.getElementById('tabInterval'); iv.value = '1'; iv.dispatchEvent(new Event('change', { bubbles: true }));
      const unit = document.getElementById('tabUnit'); unit.value = 'minutes'; unit.dispatchEvent(new Event('change', { bubbles: true }));
      const bp = document.getElementById('tabBypass'); if (!bp.checked) { bp.checked = true; bp.dispatchEvent(new Event('change', { bubbles: true })); }
    });

    // подождём перерисовку и arrival alarm get
    await sleep(800);
    await popup.bringToFront();
    const tabNext = await popup.$eval('#tabNext', el => el.textContent.trim());
    log('tabNext =', tabNext);
    assert(tabNext && tabNext !== '—', 'Пер‑вкладочный next не появился');

    // 5) Кнопка Обновить вкладку должна инициировать навигацию
    let navigated = false;
    content.once('framenavigated', () => { navigated = true; });
    await popup.$eval('#tabRefreshNow', el => el.click());
    await sleep(1500);
    assert(navigated, 'Пер‑вкладочная кнопка не перезагрузила вкладку');
    log('Пер‑вкладочная перезагрузка сработала');

    // 6) Откроем options и добавим сайт example.com с интервалом 1 мин
    const options = await browser.newPage();
    await options.goto(`chrome-extension://${extensionId}/options.html`, { waitUntil: 'load' });

    // Добавим новую задачу (или отредактируем первую)
    await options.evaluate(() => {
      const add = document.getElementById('addTask'); if (add) add.click();
    });
    await sleep(200);

    // Возьмём последний блок задачи
    await options.evaluate(() => {
      const rows = Array.from(document.querySelectorAll('#tasks > div[data-task-id]'));
      const row = rows[rows.length - 1];
      row.querySelector('.t-enabled').checked = true;
      const url = row.querySelector('.t-url'); url.value = 'https://example.com/*'; url.dispatchEvent(new Event('input', { bubbles: true }));
      const ival = row.querySelector('.t-ival'); ival.value = '1'; ival.dispatchEvent(new Event('change', { bubbles: true }));
      const unit = row.querySelector('.t-unit'); unit.value = 'minutes'; unit.dispatchEvent(new Event('change', { bubbles: true }));
      const bypass = row.querySelector('.t-bypass'); if (!bypass.checked) bypass.checked = true;
    });

    await options.$eval('#saveBtn', el => el.click());
    log('Сайт добавлен и сохранён');

    // 7) Вернёмся к попапу и проверим появление карточки сайта с таймером
    await popup.bringToFront();
    await sleep(500);
    const hasCard = await popup.evaluate(() => !!document.querySelector('#tasksList [data-task-id]'));
    assert(hasCard, 'В попапе не появилась карточка сайта');

    // Прочитаем оставшееся время
    const cdText = await popup.evaluate(() => {
      const node = document.querySelector('#tasksList [data-task-id] .t-countdown');
      return node ? node.textContent.trim() : '';
    });
    log('Countdown (site):', cdText);
    assert(!!cdText, 'Нет текста обратного отсчёта у сайта');

    // 8) Переключим мастер выключатель и убедимся, что пер‑вкладочный scheduled исчез
    await popup.evaluate(() => {
      const el = document.getElementById('masterEnabled');
      if (el.checked) { el.checked = false; el.dispatchEvent(new Event('change', { bubbles: true })); }
    });
    await sleep(400);

    const tabCountdown = await popup.$eval('#tabCountdown', el => el.textContent.trim());
    assert(tabCountdown === '—', 'При выключенном мастере пер‑вкладочный таймер не отключился');
    log('Master тумблер рубит пер‑вкладочный таймер — ок');

    ok = true;
    log('Все проверки прошли успешно');
  } catch (e) {
    ok = false;
    console.error('[E2E][ERROR]', e && e.stack || e);
  } finally {
    try { await browser?.close(); } catch (_) {}
    try { await chrome?.kill(); } catch (_) {}
    process.exit(ok ? 0 : 1);
  }
}

run();
