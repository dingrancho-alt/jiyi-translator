const source = document.querySelector('#source');
const sourceLanguageSelect = document.querySelector('#source-language');
const targetLanguageSelect = document.querySelector('#target-language');
const result = document.querySelector('#result');
const placeholder = document.querySelector('#placeholder');
const status = document.querySelector('#status');
const retry = document.querySelector('#retry');
const copy = document.querySelector('#copy');
const clear = document.querySelector('#clear');
const pageTarget = document.querySelector('#page-target');
const pageTranslation = document.querySelector('#page-translation');
const pageStatus = document.querySelector('#page-status');

const { names, detectLanguage } = globalThis.jiyiLanguages;
const defaults = { source: 'auto', target: 'auto', pageTarget: 'zh' };
const settingsKey = 'jiyi.languageSettings';
const settings = { ...defaults };
const models = new Map();

let request;
let debounceTimer;
let composing = false;

try {
  const saved = JSON.parse(localStorage.getItem(settingsKey));
  for (const key of Object.keys(settings)) {
    if (Object.hasOwn(names, saved?.[key])) settings[key] = saved[key];
  }
} catch {
  // The current popup can still use language choices when local storage is unavailable.
}

for (const [select, key] of [
  [sourceLanguageSelect, 'source'],
  [targetLanguageSelect, 'target'],
  [pageTarget, 'pageTarget']
]) {
  for (const [language, name] of Object.entries(names)) {
    select.add(new Option(name, language));
  }
  select.value = settings[key];
  select.addEventListener('change', () => {
    settings[key] = select.value;
    try {
      localStorage.setItem(settingsKey, JSON.stringify(settings));
    } catch {
      // Language choices still apply to this popup.
    }
    if (key === 'pageTarget') {
      pageStatus.textContent = '';
    } else if (!composing) {
      scheduleTranslation(0);
    }
  });
}

function showProgress(progress) {
  status.textContent = progress === null
    ? '正在准备翻译模型…'
    : `正在准备翻译模型… ${progress}%`;
}

function getModel(sourceLanguage, targetLanguage, pairKey) {
  if (models.has(pairKey)) return models.get(pairKey);

  const model = { ready: false, progress: null };
  model.promise = Translator.create({
    sourceLanguage,
    targetLanguage,
    monitor(monitor) {
      monitor.addEventListener('downloadprogress', ({ loaded }) => {
        model.progress = Math.round(loaded * 100);
        if (request?.pairKey === pairKey && !model.ready) showProgress(model.progress);
      });
    }
  }).then(
    translator => {
      model.ready = true;
      return translator;
    },
    error => {
      models.delete(pairKey);
      throw error;
    }
  );
  models.set(pairKey, model);
  return model;
}

async function translate(current) {
  const { text, controller } = current;
  const { signal } = controller;

  try {
    const sourceLanguage = current.sourceLanguage === 'auto'
      ? await detectLanguage(text)
      : current.sourceLanguage;
    if (signal.aborted) return;
    if (!sourceLanguage) {
      status.textContent = '无法识别原文语言，请手动选择。';
      return;
    }

    const targetLanguage = current.targetLanguage === 'auto'
      ? (sourceLanguage === 'zh' || sourceLanguage === 'zh-Hant' ? 'en' : 'zh')
      : current.targetLanguage;
    if (current.sourceLanguage === 'auto') {
      sourceLanguageSelect.options[0].textContent = `自动识别 · ${names[sourceLanguage]}`;
    }
    if (current.targetLanguage === 'auto') {
      targetLanguageSelect.options[0].textContent = `自动互译 · ${names[targetLanguage]}`;
    }
    if (sourceLanguage === targetLanguage) {
      status.textContent = '原文和译文语言相同，请选择另一种语言。';
      return;
    }

    current.pairKey = `${sourceLanguage}:${targetLanguage}`;
    const model = getModel(sourceLanguage, targetLanguage, current.pairKey);
    if (model.ready) {
      status.textContent = '正在翻译…';
    } else {
      showProgress(model.progress);
    }

    const translator = await model.promise;
    if (signal.aborted) return;
    status.textContent = '正在翻译…';

    const translated = await translator.translate(text, { signal });
    if (signal.aborted) return;

    result.lang = targetLanguage === 'zh' ? 'zh-CN' : targetLanguage;
    result.textContent = translated;
    placeholder.hidden = Boolean(translated);
    copy.disabled = !translated;
    status.textContent = '';
  } catch (error) {
    if (signal.aborted) return;

    if (error.name === 'NotAllowedError') {
      status.textContent = '首次使用此翻译方向需准备模型。';
      retry.textContent = '准备翻译';
    } else if (error.name === 'NotSupportedError') {
      status.textContent = '此语言组合暂不可用，可以重试或改选语言。';
      retry.textContent = '重试';
    } else {
      status.textContent = '翻译暂不可用，初次下载模型时请检查网络。';
      retry.textContent = '重试';
    }
    retry.hidden = false;
  }
}

function clearTranslation() {
  clearTimeout(debounceTimer);
  request?.controller.abort();
  request = undefined;
  sourceLanguageSelect.options[0].textContent = '自动识别';
  targetLanguageSelect.options[0].textContent = '自动互译';
  result.textContent = '';
  placeholder.hidden = false;
  copy.disabled = true;
  retry.hidden = true;
  status.textContent = '';
}

function scheduleTranslation(delay = 300) {
  clearTranslation();

  const text = source.value.trim();

  if (typeof Translator === 'undefined') {
    status.textContent = '当前 Chrome 无法使用本机翻译。';
    return;
  }
  if (!text) return;

  const current = {
    text,
    sourceLanguage: settings.source,
    targetLanguage: settings.target,
    controller: new AbortController()
  };
  request = current;
  if (delay === 0) {
    void translate(current);
  } else {
    debounceTimer = setTimeout(() => void translate(current), delay);
  }
}

source.addEventListener('compositionstart', () => {
  composing = true;
  clearTranslation();
});
source.addEventListener('compositionend', () => {
  composing = false;
  scheduleTranslation();
});
source.addEventListener('input', event => {
  if (!composing && !event.isComposing) scheduleTranslation();
});

clear.addEventListener('click', () => {
  source.value = '';
  scheduleTranslation();
  source.focus();
});

retry.addEventListener('click', () => {
  source.focus();
  scheduleTranslation(0);
});
copy.addEventListener('click', async () => {
  const current = request;
  try {
    await navigator.clipboard.writeText(result.textContent);
    if (request === current) status.textContent = '已复制译文';
  } catch {
    if (request === current) status.textContent = '复制失败，请选中译文手动复制。';
  }
});

async function setupPageTranslation() {
  if (!globalThis.chrome?.tabs || !chrome.scripting) return;

  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (tab?.id === undefined) return;

  const target = { tabId: tab.id };
  let activeLanguage;
  function updatePageControls() {
    pageTranslation.textContent = activeLanguage ? '恢复原文' : '整页翻译';
    pageTarget.value = activeLanguage ?? settings.pageTarget;
    pageTarget.disabled = Boolean(activeLanguage);
  }

  try {
    const [initial] = await chrome.scripting.executeScript({
      target,
      func: () => globalThis.jiyiPageTranslation?.targetLanguage
    });
    activeLanguage = initial?.result;
    updatePageControls();
  } catch {
    // An inaccessible tab can still explain the failure when the button is clicked.
  }

  pageTranslation.disabled = false;
  pageTranslation.addEventListener('click', async () => {
    pageTranslation.disabled = true;
    pageTarget.disabled = true;
    pageStatus.textContent = '';
    try {
      await chrome.scripting.executeScript({
        target,
        files: ['languages.js', 'page-translation.js'],
        injectImmediately: true
      });
      const [response] = await chrome.scripting.executeScript({
        target,
        func: language => globalThis.jiyiTogglePageTranslation(language),
        args: [activeLanguage ?? settings.pageTarget],
        injectImmediately: true
      });
      const { active, targetLanguage, message } = response.result;
      activeLanguage = active ? targetLanguage : undefined;
      pageStatus.textContent = message ?? '';
    } catch {
      pageStatus.textContent = '此页面无法进行整页翻译，请切换到普通网页。';
    } finally {
      updatePageControls();
      pageTranslation.disabled = false;
    }
  });
}

scheduleTranslation();
void setupPageTranslation().catch(() => {
  pageStatus.textContent = '无法获取当前网页。';
});
