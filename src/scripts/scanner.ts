import { BrowserMultiFormatReader } from '@zxing/browser';
import { NotFoundException } from '@zxing/library';

type ScanRecord = { id: string; text: string; type: string; format: string; createdAt: number };
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const video = $('camera-video') as HTMLVideoElement;
const statusEl = $('scanner-status');
const toastRegion = $('toast-region');
const reader = new BrowserMultiFormatReader();
let controls: { stop: () => void } | undefined;
let facingMode: 'environment' | 'user' = 'environment';
let lastCameraText = '';
let lastCameraAt = 0;
let currentResult: ScanRecord | undefined;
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
  if (/^https?:\/\//i.test(value)) return { type: 'URL' };
  if (value) return { type: 'Text' };
  return { type: 'Other' };
}
function getDB(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const request = indexedDB.open('qr-scanner-local', 1);
    request.onupgradeneeded = () => {
      const db = request.result;
      const store = db.createObjectStore('scans', { keyPath: 'id' });
      store.createIndex('createdAt', 'createdAt');
      store.createIndex('type', 'type');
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
async function deleteRecord(id: string) {
  const db = await getDB();
  await new Promise<void>((resolve, reject) => {
    const request = db.transaction('scans', 'readwrite').objectStore('scans').delete(id);
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error);
  });
  await renderHistory();
}
function safeText(text: string) {
  const node = document.createElement('div');
  node.textContent = text;
  return node;
}
function showResult(record: ScanRecord) {
  currentResult = record;
  $('empty-result').setAttribute('hidden', '');
  $('result-content').removeAttribute('hidden');
  $('result-type').textContent = record.type;
  const value = $('result-value');
  value.textContent = record.text;
  value.classList.toggle('long-value', record.text.length > 180);
  const actions = $('result-actions');
  actions.replaceChildren();
  const addButton = (label: string, handler: () => void, primary = false) => {
    const button = document.createElement('button');
    button.className = `button ${primary ? 'button-primary' : 'button-secondary'} button-small`;
    button.textContent = label;
    button.addEventListener('click', handler);
    actions.append(button);
  };
  addButton('Copy', () => navigator.clipboard?.writeText(record.text).then(() => toast('Copied to clipboard.')).catch(() => toast('Clipboard access was unavailable.')));
  const parsed = classify(record.text);
  if (parsed.action) addButton('Open link ↗', () => {
    try {
      const url = new URL(parsed.action!.href);
      if (url.protocol === 'http:' || url.protocol === 'https:') window.open(url.href, '_blank', 'noopener,noreferrer');
    } catch { toast('This link is not valid.'); }
  }, true);
  if (record.type === 'Email' && record.text.startsWith('mailto:')) addButton('Compose email', () => { window.location.href = record.text; });
  if (record.type === 'Phone' && record.text.startsWith('tel:')) addButton('Call', () => { window.location.href = record.text; });
  if (record.type === 'SMS' && record.text.startsWith('sms:')) addButton('Open messages', () => { window.location.href = record.text; });
  $('result-meta').textContent = `Scanned ${new Date(record.createdAt).toLocaleString()} · ${record.format}`;
}
async function handleDecoded(text: string, format = 'QR_CODE', persist = true) {
  if (!text) return;
  const now = Date.now();
  if (text === lastCameraText && now - lastCameraAt < 1800) return;
  lastCameraText = text;
  lastCameraAt = now;
  try {
    const record = persist ? await saveRecord(text, format) : { id: crypto.randomUUID(), text, type: classify(text).type, format, createdAt: now };
    showResult(record);
    await renderHistory();
    setStatus('QR code detected. Review the decoded content before opening anything.');
    toast('QR code scanned.');
  } catch (error) {
    console.error(error);
    toast('Could not save scan history. Check browser storage settings.');
    const fallback = { id: crypto.randomUUID(), text, type: classify(text).type, format, createdAt: now };
    showResult(fallback);
  }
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
  try {
    setStatus('Requesting camera permission…');
    $('start-camera').setAttribute('disabled', '');
    controls = await reader.decodeFromConstraints(
      { audio: false, video: { facingMode, width: { ideal: 1280 }, height: { ideal: 720 } } },
      video,
      async (result, error) => {
        if (result) {
          await handleDecoded(result.getText(), String(result.getBarcodeFormat()));
          const batchEnabled = ($('batch-mode') as HTMLInputElement).checked;
          if (!batchEnabled) stopCamera();
        }
        if (error && !(error instanceof NotFoundException)) console.debug('Scanner frame:', error);
      }
    );
    $('scan-placeholder').setAttribute('hidden', '');
    $('stop-camera').removeAttribute('disabled');
    $('switch-camera').removeAttribute('disabled');
    $('torch-button').removeAttribute('disabled');
    setStatus('Camera is active. Point it at a QR code.');
    const track = video.srcObject instanceof MediaStream ? video.srcObject.getVideoTracks()[0] : undefined;
    const capabilities = track?.getCapabilities?.() as MediaTrackCapabilities & { torch?: boolean };
    $('torch-button').textContent = capabilities?.torch ? 'Turn on flashlight' : 'Flashlight unavailable';
    ($('torch-button') as HTMLButtonElement).dataset.available = String(!!capabilities?.torch);
  } catch (error) {
    console.error(error);
    setStatus('Camera could not start. Check permissions and make sure this page uses HTTPS.');
    toast('Unable to start camera. You can still upload an image.');
    stopCamera();
  } finally {
    $('start-camera').removeAttribute('disabled');
  }
}
function stopCamera() {
  controls?.stop();
  controls = undefined;
  video.srcObject = null;
  $('scan-placeholder').removeAttribute('hidden');
  $('stop-camera').setAttribute('disabled', '');
  $('switch-camera').setAttribute('disabled', '');
  $('torch-button').setAttribute('disabled', '');
  $('torch-button').textContent = 'Flashlight unavailable';
  $('start-camera').removeAttribute('disabled');
  setStatus('Camera is off. You can also upload an image below.');
}
$('start-camera').addEventListener('click', startCamera);
$('stop-camera').addEventListener('click', stopCamera);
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
  setStatus(enabled ? 'Batch mode enabled. Detected codes will be added to history.' : 'Batch mode disabled.');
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
window.addEventListener('beforeunload', stopCamera);
renderHistory().catch((error) => { console.error(error); toast('Local history is unavailable in this browser.'); });
