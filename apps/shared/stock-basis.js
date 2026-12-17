const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function uuid(value, field) {
  if (typeof value !== 'string' || !UUID.test(value)) throw new TypeError(field + '_invalid');
  return value.toLowerCase();
}

function orderedUniqueIds(values, field) {
  if (!Array.isArray(values)) throw new TypeError(field + '_must_be_array');
  const seen = new Set();
  return Object.freeze(values.map((value, index) => {
    const id = uuid(value, field + '_' + index);
    if (seen.has(id)) throw new TypeError(field + '_duplicate');
    seen.add(id);
    return id;
  }));
}

/**
 * Normalize the versioned per-product stock basis contract.
 * Predecessor order is preserved exactly as supplied: callers must obtain it
 * from a durable local sequence, never sort it by wall-clock time or invoice date.
 */
export function createStockBasis(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new TypeError('stock_basis_required');
  }
  if (input.version !== 1) throw new TypeError('stock_basis_version_unsupported');
  if (!Array.isArray(input.products) || input.products.length === 0) {
    throw new TypeError('stock_basis_products_required');
  }
  const seenProducts = new Set();
  const products = input.products.map((entry, index) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      throw new TypeError('stock_basis_product_invalid');
    }
    const productId = uuid(entry.product_id, 'stock_basis_product_id_' + index);
    if (seenProducts.has(productId)) throw new TypeError('stock_basis_product_duplicate');
    seenProducts.add(productId);
    if (!Number.isSafeInteger(entry.base_stock_revision) || entry.base_stock_revision < 0) {
      throw new RangeError('stock_basis_revision_invalid');
    }
    return Object.freeze({
      product_id: productId,
      base_stock_revision: entry.base_stock_revision,
      predecessor_invoice_ids: orderedUniqueIds(entry.predecessor_invoice_ids || [], 'stock_basis_predecessor_invoice_ids'),
      predecessor_stock_command_ids: orderedUniqueIds(entry.predecessor_stock_command_ids || [], 'stock_basis_predecessor_stock_command_ids')
    });
  }).sort((a, b) => a.product_id.localeCompare(b.product_id));
  return Object.freeze({ version: 1, products: Object.freeze(products) });
}

export function stockBasisDependencies(basis) {
  const normalized = createStockBasis(basis);
  const invoices = new Set();
  const stockCommands = new Set();
  for (const product of normalized.products) {
    for (const id of product.predecessor_invoice_ids) invoices.add(id);
    for (const id of product.predecessor_stock_command_ids) stockCommands.add(id);
  }
  return Object.freeze({
    invoiceIds: Object.freeze([...invoices].sort()),
    stockCommandIds: Object.freeze([...stockCommands].sort())
  });
}
