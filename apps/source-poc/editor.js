const source = document.querySelector('#source');
const status = document.querySelector('#status');
const save = document.querySelector('#save');
const reload = document.querySelector('#reload');
let version;
let savedContent;
let busy = false;
let uncertain = false;

function controls() {
  save.disabled = busy || version === undefined || uncertain || source.value === savedContent;
  reload.disabled = busy;
}

function report(snapshot) {
  status.textContent = snapshot.materialized
    ? `Saved v${version} · materialized for Slidev. Preview updates through HMR.`
    : `Saved v${version}, but materialization failed. Reload saved source to retry the preview update.`;
}

async function load() {
  if (version !== undefined && source.value !== savedContent && !confirm('Discard your unsaved changes and load the saved source?')) return;
  busy = true;
  controls();
  try {
    const response = await fetch('/api/source');
    const snapshot = await response.json();
    if (!response.ok) throw new Error(snapshot.error);
    source.value = savedContent = snapshot.content;
    version = snapshot.version;
    uncertain = false;
    source.disabled = false;
    report(snapshot);
  } catch (error) {
    status.textContent = error.message;
  } finally {
    busy = false;
    controls();
  }
}

source.addEventListener('input', function () {
  status.textContent = `Unsaved changes · based on v${version}`;
  controls();
});
reload.addEventListener('click', load);
save.addEventListener('click', async function () {
  const content = source.value;
  busy = true;
  status.textContent = 'Saving through the cell…';
  controls();
  try {
    const response = await fetch('/api/source', {
      method: 'PUT', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ version, content }),
    });
    const snapshot = await response.json();
    if (!response.ok) throw new Error(snapshot.error);
    version = snapshot.version;
    savedContent = content;
    report(snapshot);
    if (source.value !== content) status.textContent += ' Newer local edits are still unsaved.';
  } catch (error) {
    uncertain = true;
    status.textContent = error.message + ' Your text has been kept. Copy it before reloading.';
  } finally {
    busy = false;
    controls();
  }
});
window.addEventListener('beforeunload', function (event) {
  if (version !== undefined && source.value !== savedContent) {
    event.preventDefault();
    event.returnValue = '';
  }
});
async function waitForPreview() {
  try {
    const response = await fetch('/api/preview');
    const preview = await response.json();
    if (preview.state === 'ready') {
      document.querySelector('iframe').src = 'http://127.0.0.1:3031';
      document.querySelector('#preview-status').textContent = 'Slidev renders the materialized source. Rendering errors appear here, separately from save status.';
      return;
    }
    document.querySelector('#preview-status').textContent = preview.state === 'error'
      ? 'Preview unavailable. Correct the source and save again, or inspect the terminal.'
      : 'Starting the preview…';
  } catch {
    document.querySelector('#preview-status').textContent = 'Runner unavailable. Check the terminal.';
  }
  setTimeout(waitForPreview, 1000);
}
load();
waitForPreview();
