import { BrowserMultiFormatReader } from '@zxing/browser';
import { NotFoundException } from '@zxing/library';

type ScanRecord = { id: string; text: string; type: string; format: string; createdAt: number };
type FavoriteRecord = ScanRecord & { title: string; notes: string; savedAt: number };
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const video = $('camera-video') as HTMLVideoElement;
const statusEl = $('scanner-status');
const toastRegion = $('toast-region');
const reader = new BrowserMultiFormatReader();
let controls: { stop: () => void } | undefined;
let facingMode: 'environment' | 'user' = 'environment';
let currentResult: ScanRecord | undefined;
let favoritesById = new Map<string, FavoriteRecord>();
let cameraSession = 0;
let cameraStartInProgress = false;
const batchSeen = new Set<string>();
let dbPromise: Promise<IDBDatabase> | undefined;

function toast(message: string) {
  toastRegion.textContent = message;
  toastRegion.classList.add('visible');
  window.setTimeout(() => toastRegion.classList.remove('visible'), 2800);
}
function setStatus(message: string) { statusEl.textContent = message; }
function classify(text: string): { type: string; action?: { label: string; href: string } } {
  const value = text.trim();
  if (/^https?:\/\//i.test(value)) return { type: 'URL', action: { label: 'Open link', href: value } };
  if (/^WIFI:/i.test(value)) return { type: 'Wi-Fi' };
  if (/^BEGIN:VCARD/i.test(value)) return { type: 'Contact' };
  if (/^BEGIN:VEVENT/i.test(value)) return { type: 'Calendar event' };
  if (/^(geo:|https?:\/\/maps\.)/i.test(value)) return { type: 'Location' };
  if (/^mailto:/i.test(value) || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) return { type: 'Email' };
  if (/^tel:/i.test(value) || /^\+?[0-9][0-9 ()-]{5,}$/.test(value)) return { type: 'Phone' };
  if (/^sms:/i.test(value)) return { type: 'SMS' };
  if (/^(upi:|bitcoin:|ethereum:|payto:)/i.test(value) || /(?:^|[?&])(?:pa|pn|am|cu)=/i.test(value)) return { type: 'Payment' };
  if (value) return { type: 'Text' };
  return { type: 'Other' };
}
function getDB(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const request = indexedDB.open('qr-scanner-local', 2);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains('scans')) {
        const store = db.createObjectStore('scans', { keyPath: 'id' });
        store.createIndex('createdAt', 'createdAt');
        store.createIndex('type', 'type');
      }
      if (!db.objectStoreNames.contains('favorites')) {
        const store = db.createObjectStore('favorites', { keyPath: 'id' });
        store.createIndex('savedAt', 'savedAt');
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  return dbPromise;
}
async function allRecords(): Promise<ScanRecord[]> {
  const db = await getDB();
  return new Promise((resolve, reject) => {
    const request = db.transaction('scans', 'readonly').objectStore('scans').getAll();
    request.onsuccess = () => resolve((request.result as ScanRecord[]).sort((a,b) => b.createdAt-a.createdAt));
    request.onerror = () => reject(request.error);
  });
}
async function saveRecord(text: string, format = 'QR_CODE'): Promise<ScanRecord> {
  const parsed = classify(text);
  const record: ScanRecord = { id: crypto.randomUUID(), text, type: parsed.type, format, createdAt: Date.now() };
  const db = await getDB();
  await new Promise<void>((resolve, reject) => {
    const request = db.transaction('scans', 'readwrite').objectStore('scans').add(record);
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error);
  });
  return record;
}
async function allFavorites(): Promise<FavoriteRecord[]> {
  const db = await getDB();
  return new Promise((resolve, reject) => {
    const request = db.transaction('favorites', 'readonly').objectStore('favorites').getAll();
    request.onsuccess = () => resolve((request.result as FavoriteRecord[]).sort((a, b) => b.savedAt - a.savedAt));
    request.onerror = () => reject(request.error);
  });
}
async function saveFavorite(record: ScanRecord, title: string, notes: string): Promise<FavoriteRecord> {
  const favorite: FavoriteRecord = { ...record, title: title.trim(), notes: notes.trim(), savedAt: Date.now() };
  const db = await getDB();
  await new Promise<void>((resolve, reject) => {
    const request = db.transaction('favorites', 'readwrite').objectStore('favorites').put(favorite);
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error);
  });
  return favorite;
}
async function deleteFavorite(id: string): Promise<void> {
  const db = await getDB();
  await new Promise<void>((resolve, reject) => {
    const request = db.transaction('favorites', 'readwrite').objectStore('favorites').delete(id);
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error);
  });
}
async function deleteRecord(id: string) {
  const db = await getDB();
  await new Promise<void>((resolve, reject) => {
    const request = db.transaction('scans', 'readwrite').objectStore('scans').delete(id);
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error);
  });
  await renderHistory();
}
function getWifiName(text: string): string | undefined {
  if (!/^WIFI:/i.test(text)) return undefined;
  const fields: string[] = [];
  let field = '';
  let escaped = false;
  for (const character of text.slice(text.indexOf(':') + 1)) {
    if (escaped) {
      field += character;
      escaped = false;
    } else if (character === '\\') {
      escaped = true;
    } else if (character === ';') {
      fields.push(field);
      field = '';
    } else {
      field += character;
    }
  }
  fields.push(field);
  const ssid = fields.find((value) => value.startsWith('S:'))?.slice(2);
  return ssid?.replace(/\\([\\;,:])/g, '$1');
}
function getResultGuidance(record: ScanRecord): string {
  if (record.type === 'Wi-Fi') {
    const network = getWifiName(record.text);
    return network
      ? `Network "${network}" detected. Open Wi-Fi settings, choose this network, and enter the password shown in the decoded content below.`
      : 'Open Wi-Fi settings, choose the network, and enter the password shown in the decoded content below.';
  }
  if (record.type === 'Contact') return 'This code contains contact details. Download the contact card below, then open it to save the contact.';
  if (record.type === 'URL') return 'Check the address before opening it. Links are never opened automatically.';
  if (record.type === 'Email') return 'Review the address before composing an email.';
  if (record.type === 'Phone') return 'Review the number before calling.';
  if (record.type === 'SMS') return 'Review the message and recipient before opening your messaging app.';
  if (record.type === 'Location') return 'Review the location before opening it in a map app.';
  if (record.type === 'Calendar event') return 'Review the event details before adding it to your calendar.';
  if (record.type === 'Payment') return 'Verify the recipient and amount independently before using a payment app.';
  return 'Review the decoded content before sharing or opening it.';
}
function showResult(record: ScanRecord) {
  currentResult = record;
  $('empty-result').setAttribute('hidden', '');
  $('result-content').removeAttribute('hidden');
  $('result-heading').textContent = 'QR code scanned successfully';
  $('result-guidance').textContent = getResultGuidance(record);
  $('result-type').textContent = record.type;
  const value = $('result-value');
  value.textContent = record.text;
  value.classList.toggle('long-value', record.text.length > 180);
  const actions = $('result-actions');
  actions.replaceChildren();
  const addButton = (label: string, handler?: () => void, primary = false) => {
    const button = document.createElement('button');
    button.className = `button ${primary ? 'button-primary' : 'button-secondary'} button-small`;
    button.textContent = label;
    if (handler) button.addEventListener('click', handler);
    actions.append(button);
    return button;
  };
  addButton('Copy', () => navigator.clipboard?.writeText(record.text).then(() => toast('Copied to clipboard.')).catch(() => toast('Clipboard access was unavailable.')));
  const parsed = classify(record.text);
  if (parsed.action) addButton('Open link ↗', () => {
    try {
      const url = new URL(parsed.action!.href);
      if (url.protocol === 'http:' || url.protocol === 'https:') window.open(url.href, '_blank', 'noopener,noreferrer');
    } catch { toast('This link is not valid.'); }
  }, true);
  if (record.type === 'Email') {
    const address = /^mailto:/i.test(record.text) ? record.text : `mailto:${record.text}`;
    addButton('Compose email', () => { window.location.href = address; });
  }
  if (record.type === 'Phone') {
    const number = /^tel:/i.test(record.text) ? record.text : `tel:${record.text}`;
    addButton('Call', () => { window.location.href = number; });
  }
  if (record.type === 'SMS' && /^sms:/i.test(record.text)) addButton('Open messages', () => { window.location.href = record.text; });
  if (record.type === 'Contact') addButton('Download contact (.vcf)', () => {
    const url = URL.createObjectURL(new Blob([record.text], { type: 'text/vcard;charset=utf-8' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = 'qr-contact.vcf';
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }, true);
  const favoriteForm = $('favorite-form') as HTMLFormElement;
  favoriteForm.hidden = true;
  ($('favorite-title') as HTMLInputElement).value = favoritesById.get(record.id)?.title || '';
  ($('favorite-notes') as HTMLTextAreaElement).value = favoritesById.get(record.id)?.notes || '';
  const favoriteButton = addButton(favoritesById.has(record.id) ? 'Edit favorite' : 'Save to favorites');
  favoriteButton.addEventListener('click', () => {
    const existing = favoritesById.get(record.id);
    ($('favorite-title') as HTMLInputElement).value = existing?.title || '';
    ($('favorite-notes') as HTMLTextAreaElement).value = existing?.notes || '';
    favoriteForm.querySelector<HTMLButtonElement>('button[type="submit"]')!.textContent = existing ? 'Update favorite' : 'Save favorite';
    favoriteForm.hidden = false;
    ($('favorite-title') as HTMLInputElement).focus();
  });
  $('result-meta').textContent = `Scanned ${new Date(record.createdAt).toLocaleString()} · ${record.format}`;
}
async function handleDecoded(text: string, format = 'QR_CODE', persist = true): Promise<ScanRecord | undefined> {
  if (!text) return undefined;
  const now = Date.now();
  let record: ScanRecord;
  try {
    record = persist
      ? await saveRecord(text, format)
      : { id: crypto.randomUUID(), text, type: classify(text).type, format, createdAt: now };
  } catch (error) {
    console.error(error);
    toast('Could not save scan history. Check browser storage settings.');
    record = { id: crypto.randomUUID(), text, type: classify(text).type, format, createdAt: now };
  }
  showResult(record);
  try {
    await renderHistory();
  } catch (error) {
    console.error(error);
    toast('Could not refresh scan history. Check browser storage settings.');
  }
  try {
    await renderFavorites();
  } catch (error) {
    console.error(error);
    toast('Could not load favorites. Check browser storage settings.');
  }
  setStatus('QR code detected. Review the decoded content before opening anything.');
  toast('QR code scanned.');
  return record;
}
async function renderHistory() {
  const records = await allRecords();
  $('history-count').textContent = String(records.length);
  const query = ($('history-search') as HTMLInputElement).value.toLowerCase();
  const filter = ($('history-filter') as HTMLSelectElement).value;
  const filtered = records.filter((r) => (filter === 'all' || r.type === filter) && (!query || r.text.toLowerCase().includes(query) || r.type.toLowerCase().includes(query)));
  const list = $('history-list');
  list.replaceChildren();
  if (!filtered.length) {
    const empty = document.createElement('div');
    empty.className = 'history-empty';
    empty.textContent = records.length ? 'No scans match your search.' : 'Your recent scans will show up here.';
    list.append(empty);
    return;
  }
  filtered.slice(0, 40).forEach((record) => {
    const item = document.createElement('div');
    item.className = 'history-item';
    const main = document.createElement('button');
    main.className = 'history-main';
    main.type = 'button';
    const type = document.createElement('span');
    type.className = 'history-type';
    type.textContent = record.type;
    const content = document.createElement('span');
    content.className = 'history-text';
    content.textContent = record.text;
    const date = document.createElement('small');
    date.textContent = new Date(record.createdAt).toLocaleString();
    main.append(type, content, date);
    main.addEventListener('click', () => showResult(record));
    const remove = document.createElement('button');
    remove.className = 'history-delete';
    remove.type = 'button';
    remove.textContent = '×';
    remove.setAttribute('aria-label', 'Delete scan');
    remove.addEventListener('click', () => deleteRecord(record.id));
    item.append(main, remove);
    list.append(item);
  });
}
async function renderFavorites() {
  const favorites = await allFavorites();
  favoritesById = new Map(favorites.map((favorite) => [favorite.id, favorite]));
  $('favorites-count').textContent = String(favorites.length);
  const list = $('favorites-list');
  list.replaceChildren();
  if (!favorites.length) {
    const empty = document.createElement('div');
    empty.className = 'history-empty';
    empty.textContent = 'Save a scan to keep it here.';
    list.append(empty);
    return;
  }
  favorites.forEach((favorite) => {
    const item = document.createElement('article');
    item.className = 'favorite-item';
    const main = document.createElement('button');
    main.className = 'favorite-main';
    main.type = 'button';
    const title = document.createElement('strong');
    title.className = 'favorite-title';
    title.textContent = favorite.title || `${favorite.type} QR code`;
    const content = document.createElement('span');
    content.className = 'favorite-text';
    content.textContent = favorite.text;
    main.append(title, content);
    if (favorite.notes) {
      const notes = document.createElement('span');
      notes.className = 'favorite-notes';
      notes.textContent = favorite.notes;
      main.append(notes);
    }
    main.addEventListener('click', () => {
      showResult(favorite);
      $('result-panel').scrollIntoView({ behavior: 'smooth', block: 'center' });
    });
    const actions = document.createElement('div');
    actions.className = 'favorite-actions';
    const edit = document.createElement('button');
    edit.className = 'text-button';
    edit.type = 'button';
    edit.textContent = 'Edit';
    edit.addEventListener('click', () => {
      showResult(favorite);
      ($('favorite-form') as HTMLFormElement).hidden = false;
      ($('favorite-title') as HTMLInputElement).focus();
      $('result-panel').scrollIntoView({ behavior: 'smooth', block: 'center' });
    });
    const remove = document.createElement('button');
    remove.className = 'text-button favorite-remove';
    remove.type = 'button';
    remove.textContent = 'Delete';
    remove.addEventListener('click', async () => {
      try {
        await deleteFavorite(favorite.id);
        await renderFavorites();
        if (currentResult?.id === favorite.id) showResult(currentResult);
        toast('Favorite deleted.');
      } catch (error) {
        console.error(error);
        toast('Could not delete this favorite. Check browser storage settings.');
      }
    });
    actions.append(edit, remove);
    item.append(main, actions);
    list.append(item);
  });
}
async function decodeImage(file: File) {
  if (!file.type.startsWith('image/')) { toast('Choose an image file.'); return; }
  setStatus('Reading image locally…');
  const bitmap = await createImageBitmap(file);
  try {
    const Detector = (window as any).BarcodeDetector;
    if (Detector) {
      try {
        const detector = new Detector({ formats: ['qr_code'] });
        const results = await detector.detect(bitmap);
        if (results.length) {
          for (const result of results) await handleDecoded(result.rawValue, 'QR_CODE');
          setStatus(`${results.length} QR code${results.length === 1 ? '' : 's'} detected.`);
          return;
        }
      } catch (error) { console.warn('Native multi-code detection failed; trying ZXing.', error); }
    }
    const image = new Image();
    image.src = URL.createObjectURL(file);
    await new Promise<void>((resolve, reject) => { image.onload = () => resolve(); image.onerror = () => reject(new Error('Image could not be opened.')); });
    try {
      const result = await reader.decodeFromImageElement(image);
      await handleDecoded(result.getText(), String(result.getBarcodeFormat()));
      setStatus('Image decoded successfully.');
    } catch (error) {
      if (error instanceof NotFoundException) toast('No QR code was found in that image.');
      else toast('Could not decode this image. Try a clearer image.');
    } finally { URL.revokeObjectURL(image.src); }
  } finally { bitmap.close(); }
}
async function startCamera() {
  if (!navigator.mediaDevices?.getUserMedia) { toast('Camera scanning is not supported in this browser.'); return; }
  if (cameraStartInProgress || controls) return;
  cameraStartInProgress = true;
  const session = ++cameraSession;
  const seenInSession = new Set<string>();
  let processingFrame = false;
  batchSeen.clear();
  $('batch-count').textContent = '0 codes found';
  $('batch-count').hidden = !($('batch-mode') as HTMLInputElement).checked;
  try {
    setStatus('Requesting camera permission…');
    $('start-camera').setAttribute('disabled', '');
    const cameraControls = await reader.decodeFromConstraints(
      { audio: false, video: { facingMode, width: { ideal: 1280 }, height: { ideal: 720 } } },
      video,
      async (result, error) => {
        if (result && session === cameraSession && !processingFrame) {
          const text = result.getText();
          const batchEnabled = ($('batch-mode') as HTMLInputElement).checked;
          if (batchEnabled && seenInSession.has(text)) return;
          processingFrame = true;
          if (batchEnabled) seenInSession.add(text);
          try {
            const record = await handleDecoded(text, String(result.getBarcodeFormat()));
            if (!record || session !== cameraSession) return;
            if (batchEnabled) {
              batchSeen.add(text);
              $('batch-count').textContent = `${batchSeen.size} unique code${batchSeen.size === 1 ? '' : 's'} found`;
              setStatus(`Batch scan ${batchSeen.size}: ${record.type}. ${getResultGuidance(record)}`);
            } else {
              stopCamera('Scan complete. Review the decoded content below.');
              window.setTimeout(() => $('result-panel').scrollIntoView({ behavior: 'smooth', block: 'center' }), 80);
            }
          } finally {
            processingFrame = false;
          }
        }
        if (error && !(error instanceof NotFoundException)) console.debug('Scanner frame:', error);
      }
    );
    if (session !== cameraSession) {
      cameraControls.stop();
      return;
    }
    controls = cameraControls;
    $('scan-placeholder').setAttribute('hidden', '');
    $('scan-stage').classList.add('is-active');
    $('stop-camera').removeAttribute('disabled');
    $('switch-camera').removeAttribute('disabled');
    $('torch-button').removeAttribute('disabled');
    $('start-camera').setAttribute('hidden', '');
    document.body.classList.add('mobile-scanner-active');
    $('camera-state').textContent = ($('batch-mode') as HTMLInputElement).checked ? 'Batch scanning' : 'Scanning';
    setStatus('Camera is active. Point it at a QR code.');
    const track = video.srcObject instanceof MediaStream ? video.srcObject.getVideoTracks()[0] : undefined;
    const capabilities = track?.getCapabilities?.() as MediaTrackCapabilities & { torch?: boolean };
    const hasTorch = !!capabilities?.torch;
    $('torch-button').textContent = hasTorch ? 'Turn on flashlight' : 'Flashlight unavailable';
    ($('torch-button') as HTMLButtonElement).dataset.available = String(hasTorch);
    if (!hasTorch) $('torch-button').setAttribute('disabled', '');
  } catch (error) {
    console.error(error);
    stopCamera('Camera could not start. Check permissions and make sure this page uses HTTPS.');
    toast('Unable to start camera. You can still upload an image.');
  } finally {
    cameraStartInProgress = false;
    if (!controls) $('start-camera').removeAttribute('disabled');
  }
}
function stopCamera(message = 'Camera is off. You can also upload an image below.') {
  cameraSession += 1;
  controls?.stop();
  controls = undefined;
  video.srcObject = null;
  document.body.classList.remove('mobile-scanner-active');
  $('scan-stage').classList.remove('is-active');
  $('scan-placeholder').removeAttribute('hidden');
  $('stop-camera').setAttribute('disabled', '');
  $('switch-camera').setAttribute('disabled', '');
  $('torch-button').setAttribute('disabled', '');
  $('torch-button').textContent = 'Flashlight unavailable';
  ($('torch-button') as HTMLButtonElement).dataset.available = 'false';
  $('start-camera').removeAttribute('disabled');
  $('start-camera').removeAttribute('hidden');
  $('camera-state').textContent = 'Ready';
  $('batch-count').hidden = true;
  setStatus(message);
}
$('start-camera').addEventListener('click', startCamera);
$('stop-camera').addEventListener('click', () => {
  stopCamera(currentResult ? 'Camera stopped. Review the latest decoded content below.' : undefined);
  if (currentResult) window.setTimeout(() => $('result-panel').scrollIntoView({ behavior: 'smooth', block: 'center' }), 80);
});
$('switch-camera').addEventListener('click', async () => { facingMode = facingMode === 'environment' ? 'user' : 'environment'; stopCamera(); await startCamera(); });
$('torch-button').addEventListener('click', async () => {
  const track = video.srcObject instanceof MediaStream ? video.srcObject.getVideoTracks()[0] : undefined;
  if (!track || ($('torch-button') as HTMLButtonElement).dataset.available !== 'true') return;
  const current = (track.getSettings() as MediaTrackSettings & { torch?: boolean }).torch || false;
  try {
    await track.applyConstraints({ advanced: [{ torch: !current } as any] });
    $('torch-button').textContent = current ? 'Turn on flashlight' : 'Turn off flashlight';
  } catch { toast('Flashlight control is not available on this device.'); }
});
$('image-input').addEventListener('change', async (event) => {
  const files = Array.from((event.target as HTMLInputElement).files || []);
  for (const file of files) await decodeImage(file);
  (event.target as HTMLInputElement).value = '';
});
$('drop-zone').addEventListener('dragover', (event) => { event.preventDefault(); $('drop-zone').classList.add('dragging'); });
$('drop-zone').addEventListener('dragleave', () => $('drop-zone').classList.remove('dragging'));
$('drop-zone').addEventListener('drop', async (event) => {
  event.preventDefault(); $('drop-zone').classList.remove('dragging');
  for (const file of Array.from((event as DragEvent).dataTransfer?.files || [])) await decodeImage(file);
});
async function pasteImage() {
  try {
    const items = await navigator.clipboard.read();
    for (const item of items) {
      const imageType = item.types.find((type) => type.startsWith('image/'));
      if (imageType) {
        const blob = await item.getType(imageType);
        await decodeImage(new File([blob], 'clipboard-image', { type: imageType }));
        return;
      }
    }
    toast('No image found in clipboard.');
  } catch { toast('Clipboard access was blocked. Try pasting with Ctrl/⌘ + V.'); }
}
$('paste-image').addEventListener('click', pasteImage);
document.addEventListener('paste', async (event) => {
  const image = Array.from(event.clipboardData?.items || []).find((item) => item.type.startsWith('image/'));
  if (image) {
    const file = image.getAsFile();
    if (file) await decodeImage(file);
  }
});
$('batch-mode').addEventListener('change', (event) => {
  const enabled = (event.target as HTMLInputElement).checked;
  $('batch-count').hidden = !enabled || !controls;
  $('camera-state').textContent = controls ? (enabled ? 'Batch scanning' : 'Scanning') : 'Ready';
  setStatus(controls
    ? enabled ? `Batch scanning is on. ${batchSeen.size} unique codes found so far.` : 'Scanning one code. Turn batch scanning on to keep the camera running.'
    : enabled ? 'Batch scanning is on. Start the camera to scan multiple unique codes.' : 'Batch scanning is off.');
});
$('favorite-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  if (!currentResult) return;
  let saved: FavoriteRecord;
  try {
    saved = await saveFavorite(
      currentResult,
      ($('favorite-title') as HTMLInputElement).value,
      ($('favorite-notes') as HTMLTextAreaElement).value
    );
  } catch (error) {
    console.error(error);
    toast('Could not save this favorite. Check browser storage settings.');
    return;
  }
  favoritesById.set(saved.id, saved);
  ($('favorite-form') as HTMLFormElement).hidden = true;
  showResult(currentResult);
  try {
    await renderFavorites();
  } catch (error) {
    console.error(error);
    toast('Favorite saved, but the list could not refresh.');
    return;
  }
  toast('Favorite saved on this device.');
});
$('favorite-cancel').addEventListener('click', () => {
  ($('favorite-form') as HTMLFormElement).hidden = true;
});
$('history-search').addEventListener('input', renderHistory);
$('history-filter').addEventListener('change', renderHistory);
$('clear-history').addEventListener('click', async () => {
  if (!confirm('Clear all locally saved scan history? This cannot be undone.')) return;
  const db = await getDB();
  await new Promise<void>((resolve, reject) => {
    const request = db.transaction('scans', 'readwrite').objectStore('scans').clear();
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error);
  });
  $('empty-result').removeAttribute('hidden');
  $('result-content').setAttribute('hidden', '');
  currentResult = undefined;
  await renderHistory();
  toast('Scan history cleared from this device.');
});
$('export-history').addEventListener('click', async () => {
  const records = await allRecords();
  const blob = new Blob([JSON.stringify(records, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url; link.download = 'qr-scan-history.json'; link.click();
  URL.revokeObjectURL(url);
});
window.addEventListener('beforeunload', () => stopCamera());
renderHistory().catch((error) => { console.error(error); toast('Local history is unavailable in this browser.'); });
renderFavorites().catch((error) => { console.error(error); toast('Favorites are unavailable in this browser.'); });
