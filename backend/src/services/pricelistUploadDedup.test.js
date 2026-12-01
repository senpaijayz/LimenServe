import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { comparePricelistPrice, pricelistChangeStatus, saveUniquePricelistUpload, summarizePricelistChanges } from './pricelistUploadDedup.js';

function harness() {
  const objects = new Set();
  const rows = new Map();
  const hash = (text) => createHash('sha256').update(text).digest('hex');
  const request = (text, filename, overrides = {}) => {
    const checksum = hash(text);
    return saveUniquePricelistUpload({
      checksum,
      findByChecksum: async (digest) => rows.get(digest) ?? null,
      validate: async () => ({ filename }),
      putObject: async (key) => {
        if (objects.has(key)) throw Object.assign(new Error('Asset Already Exists'), { statusCode: '400' });
        objects.add(key);
      },
      insertUpload: async (key) => {
        if (rows.has(checksum)) throw Object.assign(new Error('Duplicated storage path'), { code: '23505' });
        const row = { id: key, original_filename: filename, import_status: 'analyzed', pricelist_version_id: null };
        rows.set(checksum, row);
        return row;
      },
      ...overrides,
    });
  };
  return { request, objects, rows, hash };
}

test('rejects an identical workbook even when renamed, before parsing or writing it again', async () => {
  const { request, objects, rows } = harness();
  const saved = await request('PART_NUMBER,PRICE\nMM1001,100', 'original.csv');
  await assert.rejects(request('PART_NUMBER,PRICE\nMM1001,100', 'renamed.csv', {
    validate: () => assert.fail('Duplicate should be stopped before parsing'),
    putObject: () => assert.fail('Duplicate should be stopped before Storage'),
    insertUpload: () => assert.fail('Duplicate should not create a metadata row'),
  }), { statusCode: 409, code: 'PRICELIST_DUPLICATE_FILE', resumeUploadId: saved.upload.id });
  assert.equal(objects.size, 1);
  assert.equal(rows.size, 1);
});

test('does not offer to re-import a workbook already linked to a saved revision', async () => {
  const { request, rows, hash } = harness();
  const workbook = 'PART_NUMBER,PRICE\nMM1001,100';
  await request(workbook, 'old.csv');
  rows.get(hash(workbook)).pricelist_version_id = 'saved-version';
  await assert.rejects(request(workbook, 'old-renamed.csv'),
    { statusCode: 409, code: 'PRICELIST_DUPLICATE_FILE', resumeUploadId: null });
});

test('two simultaneous uploads of the same bytes leave exactly one object and record', async () => {
  const { request, objects, rows } = harness();
  const results = await Promise.allSettled([request('same', 'one.csv'), request('same', 'two.csv')]);
  assert.equal(results.filter((result) => result.status === 'fulfilled').length, 1);
  const rejected = results.find((result) => result.status === 'rejected');
  assert.equal(rejected.reason.code, 'PRICELIST_DUPLICATE_FILE');
  assert.equal(objects.size, 1);
  assert.equal(rows.size, 1);
});

test('can register a previously stored object after metadata registration failed, without storing a second copy', async () => {
  const { request, objects, rows } = harness();
  await assert.rejects(request('workbook', 'list.csv', {
    insertUpload: async () => { throw new Error('Database unavailable'); },
  }), /database unavailable/i);
  assert.equal(objects.size, 1);
  assert.equal(rows.size, 0);
  await request('workbook', 'retry.csv');
  assert.equal(objects.size, 1);
  assert.equal(rows.size, 1);
});

test('does not register an unrelated Storage failure as a duplicate or a valid upload', async () => {
  const { request, rows } = harness();
  await assert.rejects(request('file', 'list.csv', {
    putObject: async () => { throw Object.assign(new Error('Bucket unavailable'), { statusCode: '503' }); },
  }), /bucket unavailable/i);
  assert.equal(rows.size, 0);
});

test('different files accept an existing part number at a different price without calling it a new part', async () => {
  const { request, objects } = harness();
  await request('PART_NUMBER,PRICE\nMM1001,100', 'supplier-original.csv');
  await request('PART_NUMBER,PRICE\nMM1001,112', 'supplier-revised.csv');
  assert.equal(objects.size, 2);
  assert.equal(pricelistChangeStatus({ exists: true, previousPrice: 100, newPrice: 112 }), 'changed');
  assert.equal(pricelistChangeStatus({ exists: true, previousPrice: '112.00', newPrice: 112 }), 'unchanged');
  assert.equal(pricelistChangeStatus({ exists: false, previousPrice: null, newPrice: 112 }), 'new_part');
  assert.equal(pricelistChangeStatus({ exists: true, previousPrice: null, newPrice: 112 }), 'new_price');
});

test('an unchanged overlay is a no-op, but a mixed overlay only reports actual changes', () => {
  const same = { sku: 'MM1001', status: 'unchanged' };
  const revised = { sku: 'MM1002', status: 'changed' };
  const noOp = summarizePricelistChanges([same], 'overlay');
  assert.deepEqual(noOp, { priceChanges: [], noPriceChanges: true });
  assert.deepEqual(summarizePricelistChanges([same, revised], 'overlay'), {
    priceChanges: [revised], noPriceChanges: false,
  });
  assert.equal(summarizePricelistChanges([same], 'replace').noPriceChanges, true);
  assert.equal(summarizePricelistChanges([same], 'replace', { omittedCount: 1 }).noPriceChanges, false);
  assert.equal(summarizePricelistChanges([same], 'replace', { sameTarget: false }).noPriceChanges, false);
  assert.equal(summarizePricelistChanges([same], 'overlay', { sameTarget: false }).noPriceChanges, false);
  assert.equal(summarizePricelistChanges([], 'overlay').noPriceChanges, false);
});

test('the change percentage is based on a valid positive prior price', () => {
  assert.deepEqual(comparePricelistPrice(120, 99), { difference: -21, percentageChange: -17.5 });
  assert.deepEqual(comparePricelistPrice(0, 99), { difference: 99, percentageChange: null });
  assert.deepEqual(comparePricelistPrice(null, 99), { difference: null, percentageChange: null });
  assert.deepEqual(comparePricelistPrice(10, 10.01), { difference: 0.01, percentageChange: 0.1 });
});
