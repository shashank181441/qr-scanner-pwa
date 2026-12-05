import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse, parseFragment, serialize } from 'parse5';
import astroConfig from '../astro.config.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const dist = join(root, 'dist');
const site = astroConfig.site;
if (!site) throw new Error('Set `site` in astro.config.mjs before generating localized pages.');
const locales = [
  { code: 'en', hreflang: 'en', ogLocale: 'en_US', name: 'English' },
  { code: 'es', hreflang: 'es', ogLocale: 'es_ES', name: 'Español' },
  { code: 'zh-cn', hreflang: 'zh-CN', ogLocale: 'zh_CN', name: '简体中文' },
  { code: 'ja', hreflang: 'ja', ogLocale: 'ja_JP', name: '日本語' },
  { code: 'fr', hreflang: 'fr', ogLocale: 'fr_FR', name: 'Français' },
  { code: 'de', hreflang: 'de', ogLocale: 'de_DE', name: 'Deutsch' },
  { code: 'pt', hreflang: 'pt', ogLocale: 'pt_BR', name: 'Português' },
  { code: 'ar', hreflang: 'ar', ogLocale: 'ar_AR', name: 'العربية', direction: 'rtl' },
  { code: 'hi', hreflang: 'hi', ogLocale: 'hi_IN', name: 'हिन्दी' },
  { code: 'ru', hreflang: 'ru', ogLocale: 'ru_RU', name: 'Русский' }
];
const localeCodes = locales.filter((locale) => locale.code !== 'en').map((locale) => locale.code).join('|');
const localePrefix = new RegExp(`^/(?:${localeCodes})(/|$)`, 'i');

function elements(node, predicate, result = []) {
  if (node.tagName && predicate(node)) result.push(node);
  for (const child of node.childNodes || []) elements(child, predicate, result);
  return result;
}

function normalize(value) {
  return value.replace(/\s+/g, ' ').trim();
}

function textContent(node) {
  if (node.nodeName === '#text') return node.value;
  return (node.childNodes || []).map(textContent).join('').replace(/\s+/g, ' ').trim();
}

function translateTree(node, dictionary, excluded = false) {
  const isExcluded = excluded || ['script', 'style', 'textarea', 'code', 'pre'].includes(node.tagName);
  if (node.nodeName === '#text' && !isExcluded) {
    const leading = node.value.match(/^\s*/)?.[0] || '';
    const trailing = node.value.match(/\s*$/)?.[0] || '';
    const translated = dictionary[normalize(node.value)];
    if (translated) node.value = `${leading}${translated}${trailing}`;
  }
  if (node.attrs && !isExcluded) {
    for (const attribute of node.attrs) {
      if (['aria-label', 'aria-description', 'placeholder', 'title', 'alt', 'content'].includes(attribute.name)) {
        attribute.value = dictionary[normalize(attribute.value)] || attribute.value;
      }
    }
  }
  for (const child of node.childNodes || []) translateTree(child, dictionary, isExcluded);
}

function translateStructuredStrings(value, dictionary) {
  if (typeof value === 'string') return dictionary[normalize(value)] || value;
  if (Array.isArray(value)) return value.map((item) => translateStructuredStrings(item, dictionary));
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [
      key,
      translateStructuredStrings(item, dictionary)
    ]));
  }
  return value;
}

function routePathFromLoc(loc) {
  const path = new URL(loc).pathname;
  return path.endsWith('/') ? path : `${path}/`;
}

function sourceFileForRoute(routePath) {
  return join(dist, routePath === '/' ? 'index.html' : `${routePath.slice(1)}index.html`);
}

function localizedPath(routePath, locale) {
  return locale === 'en' ? routePath : `/${locale}${routePath}`;
}

function localizedHref(href, locale) {
  if (!href.startsWith('/') || href.startsWith('//')) {
    const url = new URL(href, site);
    if (url.protocol === 'https:' && url.hostname === 'qrcodestation.com') {
      const unprefixedPath = url.pathname.replace(localePrefix, '/');
      url.pathname = locale === 'en' ? unprefixedPath : `/${locale}${unprefixedPath}`;
      return url.href;
    }
    return href;
  }
  if (/^\/(?:_astro|qr-scanner-svg-logos)(?:\/|$)/.test(href)
    || /^\/(?:manifest\.webmanifest|sw\.js|robots\.txt|sitemap\.xml|favicon\.ico)$/.test(href)
    || /\.[a-z0-9]{2,8}(?:[?#].*)?$/i.test(href)) return href;
  const path = new URL(href, site).pathname;
  const unprefixedPath = path.replace(localePrefix, '/');
  return locale === 'en' ? unprefixedPath : `/${locale}${unprefixedPath}`;
}

function addAlternateLinks(document, routePath) {
  const head = elements(document, (node) => node.tagName === 'head')[0];
  if (!head) throw new Error('Could not find document head while adding language alternates.');
  head.childNodes = head.childNodes.filter((node) =>
    !(node.tagName === 'link' && node.attrs?.some((attribute) => attribute.name === 'hreflang'))
  );
  for (const locale of locales) {
    const link = parseFragment(`<link rel="alternate" hreflang="${locale.hreflang}" href="${site}${localizedPath(routePath, locale.code)}">`).childNodes[0];
    head.childNodes.push(link);
  }
  const fallback = parseFragment(`<link rel="alternate" hreflang="x-default" href="${site}${routePath}">`).childNodes[0];
  head.childNodes.push(fallback);
}

function addLanguagePicker(document, routePath, locale, dictionary = {}) {
  const currentPath = localizedPath(routePath, locale.code);
  const canonical = elements(document, (node) => node.tagName === 'link' && node.attrs?.some((attribute) => attribute.name === 'rel' && attribute.value === 'canonical'))[0];
  if (canonical) {
    const href = canonical.attrs.find((attribute) => attribute.name === 'href');
    if (href) href.value = `${site}${currentPath}`;
  }

  const topActions = elements(document, (node) => node.attrs?.some((attribute) => attribute.name === 'class' && attribute.value.split(/\s+/).includes('top-actions')))[0];
  if (!topActions) return;
  const pickerLabel = {
    en: 'Language',
    es: 'Idioma',
    'zh-cn': '语言',
    ja: '言語',
    fr: 'Langue',
    de: 'Sprache',
    pt: 'Idioma',
    ar: 'اللغة',
    hi: 'भाषा',
    ru: 'Язык'
  }[locale.code];
  const createPicker = () => {
    const picker = parseFragment(`<label class="language-switcher"><span>Language</span><select aria-label="Language" data-language-switch>${locales.map((item) => `<option value="${item.code}"${item.code === locale.code ? ' selected' : ''}>${item.name}</option>`).join('')}</select></label>`).childNodes[0];
    translateTree(picker, dictionary);
    const label = elements(picker, (node) => node.tagName === 'span')[0];
    const select = elements(picker, (node) => node.tagName === 'select')[0];
    if (label) label.childNodes[0].value = pickerLabel;
    const ariaLabel = select?.attrs.find((attribute) => attribute.name === 'aria-label');
    if (ariaLabel) ariaLabel.value = pickerLabel;
    return picker;
  };
  topActions.childNodes.push(createPicker());
  const mobileLanguageSlot = elements(document, (node) => node.attrs?.some((attribute) => attribute.name === 'data-mobile-language-slot'))[0];
  if (mobileLanguageSlot) mobileLanguageSlot.childNodes.push(createPicker());
  const head = elements(document, (node) => node.tagName === 'head')[0];
  head?.childNodes.push(parseFragment('<style>.language-switcher{display:inline-flex;align-items:center;gap:.45rem;font-size:.8rem}.language-switcher select{max-width:9rem;padding:.4rem;border:1px solid currentColor;border-radius:.5rem;background:transparent;color:inherit}@media(max-width:600px){.language-switcher>span{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;border:0}.language-switcher select{max-width:7rem}}</style>').childNodes[0]);
  const body = elements(document, (node) => node.tagName === 'body')[0];
  body?.childNodes.push(parseFragment(`<script>(()=>{const switches=document.querySelectorAll('[data-language-switch]');if(!switches.length)return;const p=location.pathname.replace(/^\\/(?:${localeCodes})(?=\\/|$)/i,'').replace(/\\/{2,}/g,'/')||'/';switches.forEach(s=>s.addEventListener('change',()=>{location.assign((s.value==='en'?'':'/'+s.value)+p+location.search+location.hash)}))})()</script>`).childNodes[0]);
}

function updateStructuredData(document, locale, routePath, dictionary) {
  const scripts = elements(document, (node) => node.tagName === 'script' && node.attrs?.some((attribute) => attribute.name === 'type' && attribute.value === 'application/ld+json'));
  for (const script of scripts) {
    const text = script.childNodes?.find((node) => node.nodeName === '#text');
    if (!text) continue;
    try {
      const data = translateStructuredStrings(JSON.parse(text.value), dictionary);
      data.inLanguage = locale.hreflang;
      data.url = `${site}${localizedPath(routePath, locale.code)}`;
      if (data['@type'] !== 'FAQPage') {
        const title = elements(document, (node) => node.tagName === 'title')[0];
        const description = elements(document, (node) => node.tagName === 'meta' && node.attrs?.some((attribute) => attribute.name === 'name' && attribute.value === 'description'))[0];
        data.name = title?.childNodes?.map((node) => node.value || '').join('') || data.name;
        data.description = description?.attrs?.find((attribute) => attribute.name === 'content')?.value || data.description;
      }
      text.value = JSON.stringify(data);
    } catch (error) {
      throw new Error(`Could not update structured data for ${routePath} (${locale.code}).`, { cause: error });
    }
  }
}

function addContentStructuredData(document, routePath, locale) {
  const head = elements(document, (node) => node.tagName === 'head')[0];
  if (!head) throw new Error(`Could not find document head while adding structured data for ${routePath}.`);

  if (routePath !== '/') {
    const title = elements(document, (node) => node.tagName === 'title')[0];
    const name = title ? textContent(title) : '';
    if (!name) throw new Error(`Could not find a page title while adding breadcrumb data for ${routePath}.`);
    const breadcrumb = {
      '@context': 'https://schema.org',
      '@type': 'BreadcrumbList',
      itemListElement: [
        {
          '@type': 'ListItem',
          position: 1,
          name: 'QR Scanner',
          item: `${site}${localizedPath('/', locale.code)}`
        },
        {
          '@type': 'ListItem',
          position: 2,
          name,
          item: `${site}${localizedPath(routePath, locale.code)}`
        }
      ]
    };
    head.childNodes.push(parseFragment(`<script type="application/ld+json">${JSON.stringify(breadcrumb)}</script>`).childNodes[0]);
  }

  if (routePath === '/faq/') {
    const main = elements(document, (node) => node.tagName === 'main')[0];
    const headings = [];
    function collectHeadings(node) {
      for (const child of node.childNodes || []) {
        if (child.tagName === 'h2') headings.push({ node: child, parent: node });
        collectHeadings(child);
      }
    }
    if (main) collectHeadings(main);
    const mainEntity = headings.flatMap(({ node, parent }) => {
      const following = parent.childNodes.slice(parent.childNodes.indexOf(node) + 1);
      const answer = following.find((sibling) => sibling.tagName);
      if (answer?.tagName !== 'p') return [];
      return [{
        '@type': 'Question',
        name: textContent(node),
        acceptedAnswer: {
          '@type': 'Answer',
          text: textContent(answer)
        }
      }];
    });
    if (!mainEntity.length) throw new Error('Could not find FAQ question-and-answer content for FAQPage structured data.');
    const faq = {
      '@context': 'https://schema.org',
      '@type': 'FAQPage',
      mainEntity
    };
    head.childNodes.push(parseFragment(`<script type="application/ld+json">${JSON.stringify(faq)}</script>`).childNodes[0]);
  }
}

const sitemap = await readFile(join(root, 'public/sitemap.xml'), 'utf8');
const routes = [...sitemap.matchAll(/<loc>(.*?)<\/loc>/g)].map((match) => routePathFromLoc(match[1]));
if (!routes.length) throw new Error('The source sitemap contains no routes to localize.');

const dictionaries = new Map();
for (const locale of locales.filter((item) => item.code !== 'en')) {
  const dictionaryPath = join(root, 'src/i18n', `${locale.code}.json`);
  const dictionary = JSON.parse(await readFile(dictionaryPath, 'utf8'));
  dictionaries.set(locale.code, dictionary);
  await mkdir(join(dist, 'i18n'), { recursive: true });
  await copyFile(dictionaryPath, join(dist, 'i18n', `${locale.code}.json`));
}
await copyFile(join(root, 'public/i18n-runtime.js'), join(dist, 'i18n-runtime.js'));

for (const routePath of routes) {
  const sourceFile = sourceFileForRoute(routePath);
  const sourceHtml = await readFile(sourceFile, 'utf8');
  const englishDocument = parse(sourceHtml);
  addAlternateLinks(englishDocument, routePath);
  addLanguagePicker(englishDocument, routePath, locales[0]);
  updateStructuredData(englishDocument, locales[0], routePath, {});
  addContentStructuredData(englishDocument, routePath, locales[0]);
  await writeFile(sourceFile, serialize(englishDocument));

  for (const locale of locales.filter((item) => item.code !== 'en')) {
    const dictionary = dictionaries.get(locale.code);
    const document = parse(sourceHtml);
    translateTree(document, dictionary);
    const html = elements(document, (node) => node.tagName === 'html')[0];
    const langAttr = html?.attrs.find((attribute) => attribute.name === 'lang');
    if (langAttr) langAttr.value = locale.hreflang;
    if (locale.direction) {
      const directionAttr = html?.attrs.find((attribute) => attribute.name === 'dir');
      if (directionAttr) directionAttr.value = locale.direction;
      else html?.attrs.push({ name: 'dir', value: locale.direction });
    }
    const ogLocale = elements(document, (item) => item.tagName === 'meta' && item.attrs?.some((attribute) => attribute.name === 'property' && attribute.value === 'og:locale'))[0];
    if (ogLocale) ogLocale.attrs.find((attribute) => attribute.name === 'content').value = locale.ogLocale;
    else elements(document, (item) => item.tagName === 'head')[0]?.childNodes.push(
      parseFragment(`<meta property="og:locale" content="${locale.ogLocale}">`).childNodes[0]
    );
    addAlternateLinks(document, routePath);

    for (const node of elements(document, (item) => item.attrs?.some((attribute) => attribute.name === 'href'))) {
      const href = node.attrs.find((attribute) => attribute.name === 'href');
      if (href) href.value = localizedHref(href.value, locale.code);
    }
    for (const node of elements(document, (item) => item.tagName === 'meta' && item.attrs?.some((attribute) => attribute.name === 'property' && attribute.value === 'og:url'))) {
      const content = node.attrs.find((attribute) => attribute.name === 'content');
      if (content) content.value = `${site}${localizedPath(routePath, locale.code)}`;
    }
    const canonical = elements(document, (item) => item.tagName === 'link' && item.attrs?.some((attribute) => attribute.name === 'rel' && attribute.value === 'canonical'))[0];
    if (canonical) canonical.attrs.find((attribute) => attribute.name === 'href').value = `${site}${localizedPath(routePath, locale.code)}`;
    addLanguagePicker(document, routePath, locale, dictionary);
    updateStructuredData(document, locale, routePath, dictionary);
    addContentStructuredData(document, routePath, locale);
    const runtime = parseFragment(`<script src="/i18n-runtime.js" data-locale="${locale.code}" defer></script>`).childNodes[0];
    elements(document, (item) => item.tagName === 'body')[0]?.childNodes.push(runtime);

    const outputFile = sourceFileForRoute(localizedPath(routePath, locale.code));
    await mkdir(dirname(outputFile), { recursive: true });
    await writeFile(outputFile, serialize(document));
  }
}

const sitemapUrls = [];
for (const routePath of routes) {
  for (const locale of locales) {
    const pageUrl = `${site}${localizedPath(routePath, locale.code)}`;
    const alternates = [
      ...locales.map((alternate) =>
        `    <xhtml:link rel="alternate" hreflang="${alternate.hreflang}" href="${site}${localizedPath(routePath, alternate.code)}"/>`
      ),
      `    <xhtml:link rel="alternate" hreflang="x-default" href="${site}${routePath}"/>`
    ].join('\n');
    sitemapUrls.push(`  <url>\n    <loc>${pageUrl}</loc>\n${alternates}\n  </url>`);
  }
}
await writeFile(join(dist, 'sitemap.xml'), `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">\n${sitemapUrls.join('\n')}\n</urlset>\n`);

console.log(`Generated localized pages for ${routes.length} routes in ${locales.length - 1} languages.`);
