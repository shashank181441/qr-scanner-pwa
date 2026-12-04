(() => {
  const script = document.currentScript;
  const locale = script?.dataset.locale;
  if (!locale) return;

  fetch(`/i18n/${locale}.json`)
    .then((response) => {
      if (!response.ok) throw new Error(`Could not load ${locale} translations.`);
      return response.json();
    })
    .then((dictionary) => {
      const entries = Object.entries(dictionary);
      const protectedSelector = '#result-value, .history-text, .favorite-title, .favorite-notes';

      const translate = (value) => {
        const key = value.replace(/\s+/g, ' ').trim();
        if (dictionary[key]) return dictionary[key];
        for (const [source, target] of entries) {
          if (!source.includes('{')) continue;
          const parts = source.split(/(\{[^}]+\})/g).filter(Boolean);
          const pattern = parts.map((part) => part.startsWith('{')
            ? '(.+?)'
            : part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('');
          const match = new RegExp(`^${pattern}$`).exec(key);
          if (!match) continue;
          let index = 1;
          return target.replace(/\{[^}]+\}/g, () => match[index++] ?? '');
        }
        return value;
      };

      const translateText = (node) => {
        if (node.nodeType !== Node.TEXT_NODE || !node.parentElement) return;
        if (node.parentElement.closest(`${protectedSelector}, script, style, code, pre, textarea`)) return;
        const leading = node.nodeValue.match(/^\s*/)?.[0] || '';
        const trailing = node.nodeValue.match(/\s*$/)?.[0] || '';
        const translated = translate(node.nodeValue);
        if (translated !== node.nodeValue) node.nodeValue = `${leading}${translated}${trailing}`;
      };

      const translateAttributes = (element) => {
        if (element.matches(protectedSelector)) return;
        for (const attribute of ['aria-label', 'aria-description', 'placeholder', 'title', 'alt']) {
          const value = element.getAttribute(attribute);
          if (value) {
            const translated = translate(value);
            if (translated !== value) element.setAttribute(attribute, translated);
          }
        }
      };

      const translateElement = (element) => {
        translateAttributes(element);
        const walker = document.createTreeWalker(element, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
        while (walker.nextNode()) {
          const node = walker.currentNode;
          if (node.nodeType === Node.TEXT_NODE) translateText(node);
          else if (node instanceof Element) translateAttributes(node);
        }
      };

      translateElement(document.body);
      const observer = new MutationObserver((mutations) => {
        for (const mutation of mutations) {
          if (mutation.type === 'characterData') {
            translateText(mutation.target);
          } else {
            mutation.addedNodes.forEach((node) => {
              if (node.nodeType === Node.TEXT_NODE) translateText(node);
              else if (node instanceof Element) translateElement(node);
            });
          }
          if (mutation.type === 'attributes' && mutation.target instanceof Element) {
            translateElement(mutation.target);
          }
        }
      });
      observer.observe(document.body, {
        subtree: true,
        childList: true,
        characterData: true,
        attributes: true,
        attributeFilter: ['aria-label', 'aria-description', 'placeholder', 'title', 'alt']
      });
    })
    .catch((error) => console.error('Localization failed:', error));
})();
