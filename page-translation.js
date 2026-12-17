globalThis.jiyiTogglePageTranslation ??= (startPageTranslation => {
  let starting;
  return requestedTargetLanguage => {
    starting ??= startPageTranslation(requestedTargetLanguage).finally(() => {
      starting = undefined;
    });
    return starting;
  };
})(async function startPageTranslation(requestedTargetLanguage = 'zh') {
  const existing = globalThis.jiyiPageTranslation;
  if (existing) {
    existing.restore();
    return { active: false, message: '已恢复原文。' };
  }

  if (typeof Translator === 'undefined' || !document.body) {
    return { active: false, message: '此网页无法使用 Chrome 本机翻译。' };
  }

  const { names, normalizeLanguage, detectLanguage, matchesScript } = globalThis.jiyiLanguages;
  const targetLanguage = normalizeLanguage(requestedTargetLanguage);
  if (!targetLanguage) return { active: false, message: '请选择支持的网页目标语言。' };

  const isX = /(?:^|\.)(?:x\.com|twitter\.com)$/i.test(location.hostname);
  const postBody = '[data-testid="tweetText"]';
  const ownOutput = 'span[data-jiyi-translation],div[data-jiyi-page-progress]';
  if (isX) {
    // An extension reload can leave translations without their original restore state.
    document.querySelectorAll(ownOutput).forEach(element => element.remove());
  }

  const excluded = [
    ownOutput,
    'script', 'style', 'noscript', 'template', 'iframe', 'svg', 'math', 'canvas',
    'form', 'input', 'textarea', 'button', 'select', 'option', 'summary',
    'pre', 'code', 'rt', 'rp', '[hidden]', '[aria-hidden="true"]', '[translate="no"]',
    '[contenteditable]:not([contenteditable="false"])',
    '[role="button"]', '[role="textbox"]', '[role="combobox"]'
  ].join(',');
  const semanticBlock = 'p,h1,h2,h3,h4,h5,h6,li,dt,dd,blockquote,figcaption,caption,td,th';
  const insideOnly = 'li,dt,dd,figcaption,caption,td,th';
  const structuralParent = 'ul,ol,dl,table,thead,tbody,tfoot,tr,colgroup,picture';
  const link = 'a,[role="link"]';
  const flowDisplays = new Set(['block', 'flow-root', 'list-item', 'flex', 'grid', 'table-cell', 'table-caption']);
  const styles = new WeakMap();

  function styleFor(element) {
    if (!styles.has(element)) {
      const style = getComputedStyle(element);
      styles.set(element, {
        display: style.display,
        visibility: style.visibility,
        opacity: style.opacity,
        contentVisibility: style.contentVisibility,
        flexDirection: style.flexDirection,
        whiteSpaceCollapse: style.whiteSpaceCollapse
      });
    }
    return styles.get(element);
  }

  function readingBlock(element, root) {
    const linkAncestor = element.closest(link);
    const start = linkAncestor && linkAncestor !== root && root.contains(linkAncestor)
      ? linkAncestor.parentElement
      : element;
    for (let ancestor = start; ancestor && ancestor !== root; ancestor = ancestor.parentElement) {
      if (ancestor.matches(semanticBlock) || flowDisplays.has(styleFor(ancestor).display)) {
        return ancestor;
      }
    }
    return root;
  }

  function collectRuns(root) {
    const { SHOW_ELEMENT, SHOW_TEXT, FILTER_ACCEPT, FILTER_SKIP, FILTER_REJECT } = NodeFilter;
    const walker = document.createTreeWalker(root, SHOW_ELEMENT | SHOW_TEXT, {
      acceptNode(node) {
        if (node.nodeType === Node.TEXT_NODE) return node.data ? FILTER_ACCEPT : FILTER_SKIP;
        if (node.matches(excluded) || (isX && node.matches(postBody))) return FILTER_REJECT;
        const { display, contentVisibility, opacity } = styleFor(node);
        if (display === 'none' || contentVisibility === 'hidden' || opacity === '0') {
          return FILTER_REJECT;
        }
        return node.tagName === 'BR' ? FILTER_ACCEPT : FILTER_SKIP;
      }
    });
    const runs = [];
    const range = document.createRange();
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const parent = node.parentElement;
      const { visibility, whiteSpaceCollapse } = styleFor(parent);
      if (parent.matches(structuralParent) || visibility !== 'visible') continue;

      const value = node.nodeValue;
      const preservesBreaks = ['preserve', 'preserve-breaks', 'break-spaces'].includes(whiteSpaceCollapse);
      const text = value === null ? '\n' : preservesBreaks ? value : value.replace(/[\r\n]/gu, ' ');
      if (value?.trim()) {
        range.selectNodeContents(node);
        if (!range.getClientRects().length) continue;
      }

      const block = readingBlock(parent, root);
      let run = runs.at(-1);
      if (run?.block !== block) {
        if (!text.trim()) continue;
        run = { block, parts: [] };
        runs.push(run);
      }
      run.parts.push({ node, value, text });
    }
    return runs;
  }

  function toBlock(run, runCount) {
    const { block, parts } = run;
    const lastText = parts.findLast(({ text }) => text.trim()).node;
    let anchor = lastText;
    while (anchor.parentNode !== block) anchor = anchor.parentNode;

    const parent = block.parentElement;
    const parentStyle = parent && styleFor(parent);
    const parentFlowsDown = parentStyle && (
      ['block', 'flow-root', 'list-item'].includes(parentStyle.display) ||
      (parentStyle.display === 'flex' && parentStyle.flexDirection === 'column')
    );
    const blockLayout = styleFor(block).display;
    const siblingUnit = block.matches('p,h1,h2,h3,h4,h5,h6') ||
      blockLayout === 'flex' || blockLayout === 'grid';
    if (siblingUnit && block !== document.body && !block.matches(insideOnly) &&
        !parent.matches(structuralParent) && parentFlowsDown && runCount === 1) {
      anchor = block;
    }

    return {
      block, parts, anchor, anchorParent: anchor.parentNode,
      source: parts.map(part => part.text).join('')
    };
  }

  function samplePage(blocks) {
    const main = [];
    const other = [];
    for (const { block, source } of blocks) {
      const text = source.replace(/\s+/gu, ' ').trim();
      if (/\p{L}/u.test(text)) {
        const samples = block.closest('main,article,[role="main"]') ? main : other;
        samples.push(text);
      }
    }
    const mainLength = main.reduce((length, text) => length + text.length, 0);
    const samples = mainLength >= 80 ? main : [...main, ...other];
    return samples.sort((left, right) => right.length - left.length)
      .slice(0, 12).map(text => text.slice(0, 200)).join('\n');
  }

  function splitSentences(block, segmenter) {
    const sentences = [];
    let partIndex = 0;
    let partStart = 0;
    for (const match of block.source.matchAll(/[^\r\n]+(?:\r\n?|\n)?/gu)) {
      const line = match[0].replace(/[\r\n]+$/gu, '');
      for (const { segment, index } of segmenter.segment(line)) {
        const text = segment.replace(/\s+/gu, ' ').trim();
        if (!text) continue;

        // Preserve an authored line break at the end of its original sentence.
        const sentenceEnd = index + segment.length;
        const end = match.index + (sentenceEnd === line.length ? match[0].length : sentenceEnd);
        while (partStart + block.parts[partIndex].text.length < end) {
          partStart += block.parts[partIndex++].text.length;
        }
        sentences.push({ text, node: block.parts[partIndex].node, offset: end - partStart });
      }
    }
    return sentences;
  }

  function collectBlocks(root) {
    const runs = collectRuns(root);
    const counts = new Map();
    for (const { block } of runs) counts.set(block, (counts.get(block) ?? 0) + 1);
    return runs.map(run => toBlock(run, counts.get(run.block)));
  }

  const groups = new Map();
  let totalSentences = 0;

  function queueBlocks(blocks, language) {
    const segmenter = new Intl.Segmenter(language, { granularity: 'sentence' });
    for (const block of blocks) {
      const sentences = splitSentences(block, segmenter);
      const eligible = sentences.filter(({ text }) => matchesScript(text, language));
      if (!eligible.length) continue;
      if (!groups.has(language)) groups.set(language, []);
      groups.get(language).push({ ...block, sentences: eligible, lastSentence: sentences.at(-1) });
      totalSentences += eligible.length;
    }
  }

  if (isX) {
    const posts = Array.from(document.querySelectorAll(postBody), async root => {
      if (root.closest('[hidden],[aria-hidden="true"],[translate="no"]')) return null;
      const blocks = collectBlocks(root);
      const sample = samplePage(blocks);
      if (!sample) return null;
      const declared = normalizeLanguage(root.getAttribute('lang'));
      const language = declared && matchesScript(sample, declared)
        ? declared
        : await detectLanguage(sample);
      return { blocks, language };
    });
    for (const post of await Promise.all(posts)) {
      if (post?.language && post.language !== targetLanguage) queueBlocks(post.blocks, post.language);
    }
  } else {
    const blocks = collectBlocks(document.body);
    const sample = samplePage(blocks);
    if (!sample) return { active: false, message: '此网页没有可翻译的正文。' };

    const language = await detectLanguage(sample, document.documentElement.lang);
    if (!language) return { active: false, message: '无法识别此网页的原文语言，或 Chrome 暂不支持该语言。' };
    if (language === targetLanguage) {
      return { active: false, message: `此网页已经是${names[targetLanguage]}，请选择其他目标语言。` };
    }
    queueBlocks(blocks, language);
  }
  if (!totalSentences) {
    return { active: false, message: isX ? '当前没有需要翻译的帖子正文。' : '此网页没有需要翻译的正文。' };
  }

  const controller = new AbortController();
  const { signal } = controller;
  const added = new Set();
  const splits = [];
  const state = {
    targetLanguage,
    restore() {
      controller.abort();
      for (const element of added) element.remove();
      added.clear();
      for (const { left, right, leftText, rightText } of splits.reverse()) {
        if (left.nextSibling === right && left.data === leftText && right.data === rightText) {
          left.appendData(right.data);
          right.remove();
        }
      }
      splits.length = 0;
      delete globalThis.jiyiPageTranslation;
    }
  };
  globalThis.jiyiPageTranslation = state;

  const host = document.createElement('div');
  host.dataset.jiyiPageProgress = '';
  Object.assign(host.style, {
    position: 'fixed', insetInlineEnd: '16px', bottom: '16px', zIndex: '2147483647',
    display: 'block', maxWidth: 'calc(100vw - 32px)'
  });
  const shadow = host.attachShadow({ mode: 'open' });
  const panel = document.createElement('div');
  Object.assign(panel.style, {
    display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '8px',
    background: '#fffefa', color: '#18312c', border: '1px solid #c4d2ca',
    borderRadius: '10px', padding: '8px 10px',
    boxShadow: '0 4px 16px rgb(0 0 0 / 18%)',
    font: '14px / 1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif'
  });
  const status = document.createElement('span');
  status.setAttribute('role', 'status');
  status.textContent = '正在准备翻译模型…';

  function panelButton(label, action) {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = label;
    Object.assign(button.style, {
      border: '0', borderRadius: '6px', padding: '4px 8px', background: '#d4e8de',
      color: '#174f43', font: 'inherit', cursor: 'pointer'
    });
    button.addEventListener('click', action);
    return button;
  }

  const retry = panelButton(isX ? '继续翻译' : '开始翻译', () => {
    retry.hidden = true;
    void translatePage(isX);
  });
  retry.hidden = true;
  const restore = panelButton('恢复原文', state.restore);
  panel.append(status, retry, restore);
  shadow.append(panel);
  document.body.append(host);
  added.add(host);

  function sentenceAnchor(block, sentence) {
    if (sentence === block.lastSentence) return block.anchor;

    let anchor = sentence.node;
    if (anchor.nodeType === Node.TEXT_NODE && sentence.offset < anchor.length) {
      const right = anchor.splitText(sentence.offset);
      splits.push({ left: anchor, right, leftText: anchor.data, rightText: right.data });
    }
    while (anchor.parentNode !== block.block && !anchor.nextSibling) {
      anchor = anchor.parentNode;
    }
    return anchor;
  }

  function insert(anchor, text) {
    const translated = document.createElement('span');
    translated.dataset.jiyiTranslation = '';
    translated.lang = targetLanguage === 'zh' ? 'zh-CN' : targetLanguage;
    translated.textContent = text;
    translated.style.setProperty('display', 'block', 'important');
    Object.assign(translated.style, {
      fontFamily: 'inherit', fontStyle: 'normal', fontWeight: '400',
      fontSize: '0.9em', lineHeight: '1.55',
      color: 'inherit', opacity: '0.84', marginBlock: '0.25em 0.55em',
      paddingInlineStart: '0.6em', borderInlineStart: '2px solid currentColor',
      whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', gridColumn: '1 / -1'
    });
    anchor.after(translated);
    added.add(translated);
  }

  let translatedCount = 0;
  let translatedAttempts = 0;
  let failed = 0;
  let failedSource;

  async function translatePage(canOfferRetry) {
    for (const [sourceLanguage, queue] of groups) {
      if (signal.aborted) return;
      const options = { sourceLanguage, targetLanguage };
      let translator;
      status.textContent = '正在准备翻译模型…';
      try {
        translator = await Translator.create({
          ...options,
          signal,
          monitor(monitor) {
            monitor.addEventListener('downloadprogress', ({ loaded }) => {
              if (!signal.aborted) status.textContent = `正在准备翻译模型… ${Math.round(loaded * 100)}%`;
            });
          }
        });
      } catch (error) {
        if (signal.aborted) return;
        if (canOfferRetry && error.name === 'NotAllowedError') {
          const availability = await Translator.availability(options).catch(() => 'unavailable');
          if (signal.aborted) return;
          if (availability !== 'unavailable') continue;
        }
        groups.delete(sourceLanguage);
        failedSource = sourceLanguage;
        failed += queue.reduce((count, block) => count + block.sentences.length, 0);
        continue;
      }

      groups.delete(sourceLanguage);
      try {
        for (const block of queue) {
          const results = [];
          for (const sentence of block.sentences) {
            if (signal.aborted) return;
            status.textContent = `正在翻译网页… ${++translatedAttempts}/${totalSentences}`;
            try {
              const text = await translator.translate(sentence.text, { signal });
              if (text) results.push({ sentence, text });
              else failed++;
            } catch {
              if (signal.aborted) return;
              failed++;
            }
          }
          if (signal.aborted) return;
          if (!block.block.isConnected || block.anchor.parentNode !== block.anchorParent ||
              block.parts.some(({ node, value }) => !block.block.contains(node) || node.nodeValue !== value)) {
            failed += results.length;
            continue;
          }
          // Work backward so splitting a text node doesn't invalidate an earlier offset.
          for (const { sentence, text } of results.reverse()) {
            insert(sentenceAnchor(block, sentence), text);
            translatedCount++;
          }
        }
      } finally {
        if (!signal.aborted) translator.destroy();
      }
    }

    if (groups.size) {
      const languages = Array.from(groups.keys(), language => names[language]).join('、');
      status.textContent = isX ? `点击继续翻译，准备${languages}本机语言包。` : '点击开始翻译，准备本机语言包。';
      retry.hidden = false;
    } else if (translatedCount && !failed) {
      host.remove();
      added.delete(host);
    } else {
      status.textContent = translatedCount
        ? `已翻译 ${translatedCount} 句，${failed} 句未能翻译。`
        : failedSource
          ? `暂时无法将${names[failedSource]}译为${names[targetLanguage]}。`
          : '未能在此网页显示译文。';
      if (!translatedCount) restore.textContent = '关闭';
    }
  }

  void translatePage(true);
  return { active: true, targetLanguage };
});
