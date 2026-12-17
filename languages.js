(() => {
  if (globalThis.jiyiLanguages) return;

  const names = Object.freeze({
    zh: '简体中文', en: '英语', 'zh-Hant': '繁体中文',
    ja: '日语', ko: '韩语', es: '西班牙语', fr: '法语', de: '德语',
    ar: '阿拉伯语', bg: '保加利亚语', bn: '孟加拉语', cs: '捷克语',
    da: '丹麦语', el: '希腊语', fi: '芬兰语', he: '希伯来语', hi: '印地语',
    hr: '克罗地亚语', hu: '匈牙利语', id: '印度尼西亚语', it: '意大利语',
    kn: '卡纳达语', lt: '立陶宛语', lv: '拉脱维亚语', mr: '马拉地语',
    ms: '马来语', nl: '荷兰语', no: '挪威语', pl: '波兰语', pt: '葡萄牙语',
    ro: '罗马尼亚语', ru: '俄语', sk: '斯洛伐克语', sl: '斯洛文尼亚语',
    sv: '瑞典语', ta: '泰米尔语', te: '泰卢固语', th: '泰语', tr: '土耳其语',
    uk: '乌克兰语', vi: '越南语'
  });

  const han = /\p{Script=Han}/u;
  const kana = /[\p{Script=Hiragana}\p{Script=Katakana}]/u;
  const hangul = /\p{Script=Hangul}/u;
  const latin = /\p{Script=Latin}/u;
  const latinWords = /\p{Script=Latin}+/gu;
  const cyrillic = /\p{Script=Cyrillic}/u;
  const devanagari = /\p{Script=Devanagari}/u;
  const scriptFallbacks = {
    ja: kana, ko: hangul, zh: han,
    ar: /\p{Script=Arabic}/u,
    bn: /\p{Script=Bengali}/u,
    el: /\p{Script=Greek}/u,
    he: /\p{Script=Hebrew}/u,
    hi: devanagari,
    kn: /\p{Script=Kannada}/u,
    ta: /\p{Script=Tamil}/u,
    te: /\p{Script=Telugu}/u,
    th: /\p{Script=Thai}/u,
    ru: cyrillic,
    en: latin
  };
  const scripts = { ...scriptFallbacks, bg: cyrillic, uk: cyrillic, mr: devanagari };

  function normalizeLanguage(tag) {
    if (typeof tag !== 'string' || !tag.trim()) return null;
    try {
      const locale = new Intl.Locale(tag.trim().replaceAll('_', '-'));
      if (locale.language === 'zh') {
        if (locale.script) return locale.script === 'Hant' ? 'zh-Hant' : 'zh';
        return ['TW', 'HK', 'MO'].includes(locale.region) ? 'zh-Hant' : 'zh';
      }
      const language = ['nb', 'nn'].includes(locale.language) ? 'no' : locale.language;
      return Object.hasOwn(names, language) ? language : null;
    } catch {
      return null;
    }
  }

  function matchesScript(text, language) {
    const chinese = language === 'zh' || language === 'zh-Hant';
    if (chinese || language === 'ja' || !scripts[language] || language === 'en') {
      if (language === 'ja' && kana.test(text)) return true;
      const hanCount = (text.match(/\p{Script=Han}/gu) ?? []).length;
      const latinCount = (text.match(latinWords) ?? []).length;
      if (chinese || language === 'ja') {
        return hanCount > 0 && hanCount >= latinCount && !kana.test(text) && !hangul.test(text);
      }
      return latinCount > 0 && latinCount >= hanCount && !kana.test(text) && !hangul.test(text);
    }
    return scripts[language].test(text);
  }

  async function detectLanguage(text, hint) {
    const sample = text.trim().slice(0, 12000);
    if (!/\p{Letter}/u.test(sample)) return null;
    try {
      const detection = await globalThis.chrome?.i18n?.detectLanguage(sample);
      const best = detection?.languages?.[0];
      if (detection?.isReliable && best?.language && best.language !== 'und') {
        const language = normalizeLanguage(best.language);
        if (!language || matchesScript(sample, language)) return language;
      }
    } catch {
      // For short text, prefer the visible writing system when detection is unavailable.
    }

    const declared = normalizeLanguage(hint);
    if (declared && matchesScript(sample, declared)) return declared;
    return Object.entries(scriptFallbacks)
      .find(([language, script]) => script.test(sample) && matchesScript(sample, language))?.[0] ?? null;
  }

  globalThis.jiyiLanguages = { names, normalizeLanguage, detectLanguage, matchesScript };
})();
