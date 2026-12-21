/* MarinOS app behavior only. All processing stays in assets/convert-worker.js. */
function initializeMarinCsvConvert() {
  'use strict';
  const MAX_FILES = 500;
  const MAX_FILE_BYTES = 200 * 1024 * 1024;
  const MAX_TOTAL_BYTES = 750 * 1024 * 1024;
  const elements = Object.fromEntries([
    'convert-dropzone', 'convert-choose-files', 'convert-choose-folder', 'convert-folder-input',
    'convert-file-count', 'convert-queue-details', 'convert-file-list', 'convert-empty-state', 'convert-clear-files',
    'convert-delimiter', 'convert-convert-button', 'convert-cancel-button', 'convert-progress-area',
    'convert-progress-message', 'convert-progress-count', 'convert-progress-bar', 'convert-progress-detail',
    'convert-result-area', 'convert-result-summary', 'convert-result-errors', 'convert-download-button', 'convert-app-message'
  ].map((id) => [id, document.getElementById(id)]));
  let files = [];
  let statuses = [];
  let activeWorker = null;
  let zipResult = null;
  let busy = false;
  const prettySize = (bytes) => bytes < 1024 ? `${bytes} B` :
    bytes < 1048576 ? `${(bytes / 1024).toFixed(1)} KiB` : `${(bytes / 1048576).toFixed(1)} MiB`;
  const say = (message) => { elements['convert-app-message'].textContent = message || ''; };

  function resetOutput() {
    zipResult = null;
    elements['convert-result-area'].hidden = true;
    elements['convert-download-button'].hidden = true;
    elements['convert-result-errors'].textContent = '';
    elements['convert-progress-area'].hidden = true;
  }

  function render() {
    const totalBytes = files.reduce((sum, f) => sum + f.size, 0);
    elements['convert-file-count'].textContent = String(files.length);
    elements['convert-queue-details'].textContent = files.length ? `${files.length} CSV ${files.length === 1 ? 'file' : 'files'} · ${prettySize(totalBytes)}` : 'No files selected';
    elements['convert-empty-state'].hidden = files.length > 0;
    elements['convert-convert-button'].disabled = busy || files.length === 0;
    elements['convert-clear-files'].disabled = busy || files.length === 0;
    elements['convert-dropzone'].disabled = busy;
    elements['convert-choose-files'].disabled = busy;
    elements['convert-choose-folder'].disabled = busy;
    elements['convert-delimiter'].disabled = busy;
    const list = elements['convert-file-list'];
    const scrollTop = list.scrollTop;
    list.hidden = files.length === 0;
    list.replaceChildren();
    files.forEach((file, i) => {
      const row = document.createElement('li');
      const info = document.createElement('div'); info.className = 'convert-file-info';
      const icon = document.createElement('span');
      icon.className = 'convert-file-icon';
      icon.dataset.icon = 'file-spreadsheet';
      icon.setAttribute('aria-hidden', 'true');
      const meta = document.createElement('div'); meta.className = 'convert-file-meta';
      const name = document.createElement('div'); name.className = 'convert-file-name'; name.textContent = file.name;
      const sub = document.createElement('div'); sub.className = 'convert-file-subtitle'; sub.textContent = prettySize(file.size);
      meta.append(name, sub);
      if (statuses[i]?.message) {
        const error = document.createElement('p'); error.className = 'convert-file-error';
        error.textContent = statuses[i].message; meta.append(error);
      }
      info.append(icon, meta);
      const right = document.createElement('div'); right.className = 'convert-file-state';
      const state = document.createElement('span');
      const status = statuses[i] || {state:'ready', label:'Ready'};
      state.className = `convert-status${status.state === 'ok' ? ' is-ok' : status.state === 'error' ? ' is-error' : ''}`;
      state.textContent = status.label;
      right.append(state);
      if (!busy) {
        const remove = document.createElement('button'); remove.className = 'action-button convert-remove';
        remove.type = 'button'; remove.textContent = 'Remove';
        remove.setAttribute('aria-label', `Remove ${file.name}`);
        remove.addEventListener('click', () => {
          files.splice(i, 1); statuses.splice(i, 1); resetOutput(); render();
          const remaining = list.querySelectorAll('.convert-remove');
          (remaining[Math.min(i, remaining.length - 1)] || elements['convert-choose-files']).focus();
        });
        right.append(remove);
      }
      row.append(info, right);
      list.append(row);
    });
    list.scrollTop = scrollTop;
  }

  function addFiles(selected) {
    if (busy) return;
    const newFiles = Array.from(selected).filter((file) => /\.csv$/i.test(file.name));
    const omitted = selected.length - newFiles.length;
    if (!newFiles.length) { say('No CSV files were selected.'); return; }
    let added = 0;
    let total = files.reduce((sum, file) => sum + file.size, 0);
    let rejected = 0;
    for (const file of newFiles) {
      if (files.length >= MAX_FILES || file.size > MAX_FILE_BYTES || total + file.size > MAX_TOTAL_BYTES) {
        rejected += 1;
        continue;
      }
      files.push(file); statuses.push({state:'ready', label:'Ready'});
      total += file.size; added += 1;
    }
    resetOutput(); render();
    let text = `Added ${added} CSV ${added === 1 ? 'file' : 'files'}.`;
    if (omitted) text += ` Ignored ${omitted} non-CSV ${omitted === 1 ? 'file' : 'files'}.`;
    if (rejected) text += ` Skipped ${rejected} due to the limits (500 files, 200 MiB each, 750 MiB total).`;
    say(text);
  }

  // Edit and Convert share the shell's one whole-page file-drop handler.
  const chooseFiles = () => {
    if (!busy) document.getElementById('csv-file-input').click();
  };
  elements['convert-dropzone'].addEventListener('click', chooseFiles);
  elements['convert-choose-files'].addEventListener('click', chooseFiles);
  elements['convert-choose-folder'].addEventListener('click', () => elements['convert-folder-input'].click());
  elements['convert-folder-input'].addEventListener('change', () => {
    addFiles(Array.from(elements['convert-folder-input'].files || []));
    elements['convert-folder-input'].value = '';
  });
  elements['convert-clear-files'].addEventListener('click', () => { files = []; statuses = []; resetOutput(); render(); say('File list cleared.'); });
  elements['convert-delimiter'].addEventListener('change', () => { resetOutput(); say('CSV separator updated.'); });

  function stopWorker() {
    if (activeWorker) activeWorker.terminate();
    activeWorker = null; busy = false;
    elements['convert-cancel-button'].hidden = true;
    render();
  }
  elements['convert-cancel-button'].addEventListener('click', () => {
    stopWorker(); resetOutput();
    statuses = files.map(() => ({state:'ready', label:'Ready'}));
    render(); say('Conversion cancelled. No ZIP archive was created.');
  });

  elements['convert-convert-button'].addEventListener('click', () => {
    if (busy || files.length === 0) return;
    resetOutput();
    statuses = files.map(() => ({state:'ready', label:'Queued'}));
    busy = true; render();
    elements['convert-progress-area'].hidden = false;
    elements['convert-cancel-button'].hidden = false;
    elements['convert-progress-bar'].value = 0;
    elements['convert-progress-count'].textContent = `0 of ${files.length}`;
    elements['convert-progress-message'].textContent = 'Starting local conversion…';
    elements['convert-progress-detail'].textContent = 'No files are uploaded.';
    say('Conversion started.');
    try { activeWorker = new Worker('assets/convert-worker.js'); }
    catch (error) { stopWorker(); say(`Could not start local converter: ${error.message}`); return; }
    activeWorker.onerror = (event) => {
      event.preventDefault();
      stopWorker(); elements['convert-progress-area'].hidden = true;
      say('Conversion stopped due to a worker error. Please try again.');
    };
    activeWorker.onmessage = ({data}) => {
      if (data.type === 'file-start') {
        statuses[data.id] = {state:'working', label:'Converting…'};
        elements['convert-progress-message'].textContent = `Converting ${data.name}`;
        render();
      } else if (data.type === 'file-progress') {
        const percent = data.total ? Math.floor(100 * data.bytes / data.total) : 100;
        elements['convert-progress-detail'].textContent = `Reading ${percent}% of current file`;
      } else if (data.type === 'file-done') {
        statuses[data.id] = {state:'ok', label:'Converted'};
        elements['convert-progress-detail'].textContent = `${data.output} · ${data.rows.toLocaleString()} rows`;
        render();
      } else if (data.type === 'file-error') {
        statuses[data.id] = {state:'error', label:'Skipped', message:data.message};
        render();
      } else if (data.type === 'overall-progress') {
        elements['convert-progress-bar'].value = (data.completed / data.total) * 100;
        elements['convert-progress-count'].textContent = `${data.completed} of ${data.total}`;
      } else if (data.type === 'packaging') {
        elements['convert-progress-message'].textContent = 'Packaging workbooks into ZIP…';
        elements['convert-progress-detail'].textContent = 'Preparing your download.';
      } else if (data.type === 'complete') {
        zipResult = data.blob || null;
        stopWorker();
        elements['convert-progress-area'].hidden = true;
        elements['convert-result-area'].hidden = false;
        elements['convert-result-summary'].textContent = `${data.successCount} converted · ${data.errorCount} skipped`;
        elements['convert-result-errors'].textContent = data.errorCount ? 'Skipped files are listed with errors above; no partial workbooks were included.' : '';
        elements['convert-download-button'].hidden = !zipResult;
        say(zipResult ? 'Your ZIP archive is ready. Select Download ZIP to save it.' : 'All CSV files failed validation. Review each file error and retry.');
      } else if (data.type === 'fatal') {
        stopWorker(); elements['convert-progress-area'].hidden = true;
        say(`Conversion could not complete: ${data.message}`);
      }
    };
    activeWorker.postMessage({type:'convert', files, delimiterMode:elements['convert-delimiter'].value});
  });

  elements['convert-download-button'].addEventListener('click', () => {
    if (!zipResult) return;
    const now = new Date();
    const date = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    window.marinDownload({content:zipResult, name:`marin-csv-to-excel-${date}.zip`, type:'application/zip'});
    say('ZIP download requested.');
  });
  render();
  window.MarinCsvConvert = { addFiles, say };
}
if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initializeMarinCsvConvert, {once: true});
} else initializeMarinCsvConvert();
