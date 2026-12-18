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


/**
 * Build a deterministic basis from one already-consistent local snapshot.
 * This pure helper does not read IndexedDB or persist anything; callers must
 * obtain all arrays and allocate nextSequence inside the same readwrite
 * transaction that persists the intent.
 */
export function captureStockBasisFromSnapshot({
  storeId,
  deviceId,
  invoiceItems,
  localEntities,
  syncCommands,
  nextSequence,
  excludeCommandId = null
} = {}) {
  const stableStoreId = uuid(storeId, 'stock_basis_store_id');
  const stableDeviceId = uuid(deviceId, 'stock_basis_device_id');
  if (!Number.isSafeInteger(nextSequence) || nextSequence < 1) {
    throw new RangeError('stock_basis_next_sequence_invalid');
  }
  if (!Array.isArray(invoiceItems) || !invoiceItems.length) {
    throw new TypeError('stock_basis_invoice_items_required');
  }
  if (!Array.isArray(localEntities) || !Array.isArray(syncCommands)) {
    throw new TypeError('stock_basis_snapshot_arrays_required');
  }

  const products = new Set();
  for (const item of invoiceItems) {
    products.add(uuid(item?.product_id, 'stock_basis_invoice_product_id'));
  }

  const movementsByProduct = new Map();
  for (const record of localEntities) {
    if (record?.storeId !== stableStoreId || record?.entityTable !== 'stock_movements') continue;
    const productId = String(record.payload?.product_id || '').toLowerCase();
    if (!products.has(productId)) continue;
    const revision = Number(record.serverRevision || 0);
    if (!Number.isSafeInteger(revision) || revision < 0) {
      throw new RangeError('stock_basis_movement_revision_invalid');
    }
    movementsByProduct.set(productId, Math.max(movementsByProduct.get(productId) || 0, revision));
  }

  const relevant = [];
  const seenSequences = new Map();
  for (const command of syncCommands) {
    if (command?.storeId !== stableStoreId || command?.deviceId !== stableDeviceId) continue;
    if (command.commandId === excludeCommandId) continue;
    const type = command.entityType;
    if (type !== 'stock_commands' && type !== 'stock_post_intents') continue;
    const affectedProducts = type === 'stock_commands'
      ? [String(command.payload?.product_id || '').toLowerCase()].filter(id => products.has(id))
      : (command.payload?.stock_basis?.products || [])
          .map(entry => String(entry?.product_id || '').toLowerCase())
          .filter(id => products.has(id));
    if (!affectedProducts.length) continue;

    const movementExistsForAllAffectedProducts = affectedProducts.every(productId =>
      localEntities.some(record => {
        if (record?.storeId !== stableStoreId || record?.entityTable !== 'stock_movements') return false;
        const row = record.payload || {};
        if (String(row.product_id || '').toLowerCase() !== productId) return false;
        if (type === 'stock_commands') {
          return String(row.idempotency_key || '').toLowerCase() === String(command.commandId).toLowerCase();
        }
        return (row.source_type === 'invoice' && String(row.source_id || '').toLowerCase() === String(command.payload?.invoice_id || '').toLowerCase()) || String(row.invoice_id || '').toLowerCase() === String(command.payload?.invoice_id || '').toLowerCase();
      })
    );

    const sequence = command.stockSequence ?? command.payload?.device_sequence;
    if (!Number.isSafeInteger(sequence) || sequence < 1) {
      if (movementExistsForAllAffectedProducts) continue;
      throw new Error('stock_basis_unsequenced_predecessor');
    }
    if (sequence >= nextSequence) throw new Error('stock_basis_sequence_not_prior');
    const previous = seenSequences.get(sequence);
    if (previous && previous !== command.commandId) {
      throw new Error('stock_basis_duplicate_sequence');
    }
    seenSequences.set(sequence, command.commandId);
    relevant.push({ sequence, command });
  }
  relevant.sort((a, b) => a.sequence - b.sequence);

  const entries = [...products].sort().map(productId => {
    const predecessorInvoiceIds = [];
    const predecessorStockCommandIds = [];
    for (const { command } of relevant) {
      if (command.entityType === 'stock_commands') {
        if (String(command.payload?.product_id || '').toLowerCase() === productId) {
          predecessorStockCommandIds.push(command.commandId);
        }
      } else if ((command.payload?.stock_basis?.products || []).some(entry =>
        String(entry?.product_id || '').toLowerCase() === productId
      )) {
        const invoiceId = uuid(command.payload?.invoice_id, 'stock_basis_predecessor_invoice_id');
        if (!predecessorInvoiceIds.includes(invoiceId)) predecessorInvoiceIds.push(invoiceId);
      }
    }
    return {
      product_id: productId,
      base_stock_revision: movementsByProduct.get(productId) || 0,
      predecessor_invoice_ids: predecessorInvoiceIds,
      predecessor_stock_command_ids: predecessorStockCommandIds
    };
  });
  return createStockBasis({ version: 1, products: entries });
}
