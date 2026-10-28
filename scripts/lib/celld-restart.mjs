import { readFileSync, writeFileSync } from 'node:fs';

class RestartCheckFailed extends Error {
  name = 'RestartCheckFailed';
}

function readRecord(path) {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw new RestartCheckFailed('Cannot read the saved restart test record.');
  }
}

function saveRecord(path, record) {
  writeFileSync(path, JSON.stringify(record, null, 2) + '\n', { mode: 0o600 });
}

function validateRecord(record, target) {
  if (record.target !== target || !Number.isSafeInteger(record.expected) || record.expected <= 0) {
    throw new RestartCheckFailed('Restart record does not match this target or contains an invalid expected value.');
  }
}

export async function prepareRestart(counter, path, target) {
  const previous = readRecord(path);
  if (previous?.status === 'prepared') {
    validateRecord(previous, target);
    if (await counter() !== previous.expected) {
      throw new RestartCheckFailed('An unfinished restart test exists and its saved value has changed. Evidence preserved; check that test first.');
    }
    return previous;
  }

  const baseline = await counter();
  if (!Number.isSafeInteger(baseline) || baseline < 0 || baseline === Number.MAX_SAFE_INTEGER) {
    throw new RestartCheckFailed('Counter baseline must be a nonnegative safe integer that can be incremented.');
  }
  const expected = baseline + 1;
  if (await counter('POST') !== expected || await counter() !== expected) {
    throw new RestartCheckFailed('Could not confirm the saved test value. Do not restart yet.');
  }
  const record = { status: 'prepared', target, baseline, expected, preparedAt: new Date().toISOString() };
  saveRecord(path, record);
  return record;
}

export async function checkRestart(counter, path, target) {
  const record = readRecord(path);
  if (!record || !['prepared', 'verified'].includes(record.status)) {
    throw new RestartCheckFailed('No pending restart test exists; run --prepare-restart first.');
  }
  validateRecord(record, target);
  if (record.status === 'prepared') {
    const actual = await counter();
    if (actual !== record.expected) {
      record.status = 'failed';
      record.actual = actual;
      record.checkedAt = new Date().toISOString();
      saveRecord(path, record);
      throw new RestartCheckFailed(`Counter did not retain the saved value: expected ${record.expected}, read ${Number.isSafeInteger(actual) ? actual : 'an invalid value'}. Counter was not reset; evidence preserved.`);
    }
    record.status = 'verified';
    record.actual = actual;
    record.checkedAt = new Date().toISOString();
    saveRecord(path, record);
  }
  // Save the successful comparison before cleanup, so cleanup can be retried.
  if (await counter('DELETE') !== 0 || await counter() !== 0) {
    throw new RestartCheckFailed('Saved value verified, but counter cleanup could not be confirmed. Run --check-restart again to finish cleanup.');
  }
  record.status = 'passed';
  record.cleanedAt = new Date().toISOString();
  saveRecord(path, record);
  return record;
}
