# QR Scanner PWA

A static-first, privacy-focused QR scanner built with Astro and TypeScript.

- Deployment target: `https://qr.pshashank.com.np`
- No application backend or account system.
- QR decoding and scan history stay in the browser.
- Persistent history and favorites use localStorage, with a one-time migration attempt from the previous IndexedDB database.
- The production build generates page versions in nine additional languages under locale-prefixed URLs, with language switcher, canonical URLs, hreflang metadata and sitemap entries.
- Custom service worker provides offline app-shell and page caching.

## Requirements

- Node.js 20.3+ (Node 22 LTS recommended)
- npm

## Run locally

```bash
npm install
npm run dev
```

Camera access requires `localhost` or HTTPS. For a production-like preview:

```bash
npm run build
npm run preview
```

## Production deployment

Build output is in `dist/`. Upload the contents of that directory to any static host.

Configure the host to:
- Serve `index.html` for `/`.
- Preserve Astro's directory-style routes and trailing slashes.
- Serve `sw.js` from the site root with JavaScript MIME type.
- Serve `manifest.webmanifest` with an appropriate manifest MIME type.
- Redirect HTTP to HTTPS.
- Avoid caching `sw.js` for a long time; use `Cache-Control: no-cache`.
- Configure SPA-style fallback only if your hosting platform requires it. This is a multi-page static site, so normal static-file routing is preferred.

For GitHub Pages, the deployment workflow builds the site before publishing it. In repository **Settings → Pages**, confirm the custom domain is `qr.pshashank.com.np` and enable **Enforce HTTPS** once GitHub has issued the certificate. HTTPS redirects and certificate issuance are managed by GitHub Pages, not by files in this repository.

To monitor indexing, verify `qr.pshashank.com.np` as a domain property in Google Search Console and submit `https://qr.pshashank.com.np/sitemap.xml`.

The target domain is configured in `astro.config.mjs`. Update it if deploying elsewhere.

## Included functionality

- Live camera scanning using `@zxing/browser`.
- File and gallery selection.
- Clipboard image paste.
- Native `BarcodeDetector` multi-code detection where supported.
- Batch mode records consecutive detections.
- QR payload classification and safe action previews.
- LocalStorage history and favorites with search, deletion, editing and JSON backup/restore.
- Light/dark/system theme.
- Offline shell, cached pages and offline help content.
- Android install prompt where supported and iOS Add to Home Screen guidance.
- Static SEO pages, sitemap and robots.txt, with structured data for the web application, FAQ and page breadcrumbs.
- Localized static pages for English, Spanish, Simplified Chinese, Japanese, French, German, Portuguese, Arabic, Hindi and Russian, including translated scanner UI.

## Important browser limitations

- Camera access requires HTTPS (except localhost) and user permission.
- `BarcodeDetector` is not available in every browser. Multi-code detection shows a clear compatibility message when unavailable. Single-code decoding continues through ZXing.
- Clipboard image reading depends on browser permissions and user activation.
- iOS PWA capabilities vary by iOS version. Installation instructions are provided rather than promising unsupported APIs.
- Wi-Fi, vCard, calendar and payment payloads are decoded locally. This app does not connect to networks, create contacts/events automatically, or verify payment authenticity.
- Offline camera scanning works only while the browser can access the camera and the required app assets have been cached.

## Privacy

Images and decoded payloads are processed locally. This project contains no analytics SDK, remote decoding API, login, or application backend. Browser storage remains on the user's device and can be cleared by the user through the app or browser settings.

History and favorites are stored in localStorage for the current browser and site origin. They do not expire automatically, but browser settings, private browsing, storage limits or clearing site data can remove them. Export a backup to transfer data between browsers or devices.

## Verification checklist

Before public launch, test on:
- Android Chrome (install, camera, torch where supported, offline).
- iOS Safari and installed Home Screen app.
- Desktop Chrome, Firefox and Safari.
- Image upload, clipboard permissions, multi-code detection and batch mode.
- Browser restart persistence and clear-history behavior.
- Production HTTPS, canonical URLs, sitemap and structured metadata.

Run `npm run check` and `npm run build` before deployment.
