const CHECKSUM = /^[a-f0-9]{64}$/;

export function canResumePricelistUpload(upload) {
  return !upload.pricelist_version_id && ['uploaded', 'analyzed', 'previewed', 'failed'].includes(upload.import_status);
}

export function duplicatePricelistError(upload) {
  const resumeUploadId = canResumePricelistUpload(upload) ? upload.id : null;
  return Object.assign(new Error(resumeUploadId
    ? 'This exact workbook is already saved. Continue the saved upload instead of uploading another copy.'
    : 'This exact workbook is already in your pricelist history. No duplicate file or revision was created. Check Saved price lists.'), {
    statusCode: 409,
    code: 'PRICELIST_DUPLICATE_FILE',
    resumeUploadId,
  });
}

function sameStorageObject(error) {
  const code = String(error?.code ?? error?.error ?? '');
  const status = Number(error?.statusCode ?? error?.status);
  return /^(Duplicate|KeyAlreadyExists|ResourceAlreadyExists)$/i.test(code)
    || [400, 409].includes(status) && /already exists|duplicate/i.test(String(error?.message || ''));
}

// The same bytes always use the same object key, even across server instances
// or filenames. Storage upsert must be false; the existing unique storage_path
// constraint arbitrates simultaneous metadata inserts. No existing object is
// deleted on an ambiguous timeout or registration error.
export async function saveUniquePricelistUpload({ checksum, findByChecksum, validate, putObject, insertUpload }) {
  if (!CHECKSUM.test(checksum)) throw new TypeError('Invalid workbook checksum.');
  const existing = await findByChecksum(checksum);
  if (existing) throw duplicatePricelistError(existing);
  const workbook = await validate();
  const storagePath = `originals/sha256/${checksum}`;
  try {
    await putObject(storagePath);
  } catch (error) {
    if (!sameStorageObject(error)) throw error;
    const saved = await findByChecksum(checksum);
    if (saved) throw duplicatePricelistError(saved);
    // Another request may still be registering the same object. If neither
    // succeeds, a later retry can register this exact object without reupload.
  }
  try {
    return { workbook, upload: await insertUpload(storagePath) };
  } catch (error) {
    if (error?.code === '23505') {
      const saved = await findByChecksum(checksum);
      if (saved) throw duplicatePricelistError(saved);
    }
    throw error;
  }
}

export function pricelistChangeStatus({ exists, previousPrice, newPrice }) {
  if (!exists) return 'new_part';
  if (previousPrice == null) return 'new_price';
  return Math.round(Number(previousPrice) * 100) === Math.round(Number(newPrice) * 100) ? 'unchanged' : 'changed';
}

export function summarizePricelistChanges(changes, importMode, { sameTarget = true, omittedCount = 0 } = {}) {
  const priceChanges = changes.filter((item) => item.status !== 'unchanged');
  return {
    priceChanges,
    noPriceChanges: sameTarget && (importMode === 'overlay' || omittedCount === 0)
      && changes.length > 0 && priceChanges.length === 0,
  };
}

export function comparePricelistPrice(previousPrice, newPrice) {
  if (previousPrice == null || newPrice == null || !Number.isFinite(previousPrice) || !Number.isFinite(newPrice)) {
    return { difference: null, percentageChange: null };
  }
  const difference = Number((newPrice - previousPrice).toFixed(2));
  return { difference, percentageChange: previousPrice > 0 ? Number((difference * 100 / previousPrice).toFixed(2)) : null };
}
