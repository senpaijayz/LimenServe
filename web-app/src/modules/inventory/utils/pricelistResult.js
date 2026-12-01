export function describePricelistResult(result) {
  const count = (value) => Number(value ?? 0).toLocaleString('en-PH');
  if (result.alreadyImported) return result.message || 'This workbook has already been saved. No duplicate revision was created.';
  if (result.isActive === false) {
    return `Draft saved. ${count(result.newProductsCount)} new part numbers detected. The default selling prices were not changed.`;
  }
  if (result.noPriceChanges === true) {
    return `No price changes. ${count(result.unchangedCount)} prices kept; no duplicate price history saved.`;
  }
  return `${count(result.priceRowsWritten ?? result.changedCount ?? result.updatedCount)} new or changed prices saved. ${count(result.newProductsCount)} new products added; ${count(result.unchangedCount)} prices unchanged.`;
}
