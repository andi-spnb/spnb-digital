/**
 * SPNB DIGITAL - Implementasi RPC (port dari fungsi SQL Supabase)
 *
 * Setiap fungsi di sini adalah padanan dari `public.<nama>()` di Postgres.
 * Perilaku, pesan error, dan bentuk nilai balik dipertahankan agar
 * frontend tidak perlu diubah.
 */

const crypto = require('node:crypto');
const { db, uuid, nowIso } = require('../db');
const { contextFor } = require('../db/query');

class RpcError extends Error {
  constructor(message, code = 'RPC_ERROR') {
    super(message);
    this.code = code;
  }
}

function sha256(text) {
  return crypto.createHash('sha256').update(String(text)).digest('hex');
}

function tx(fn) {
  db.exec('BEGIN');
  try {
    const out = fn();
    db.exec('COMMIT');
    return out;
  } catch (err) {
    try { db.exec('ROLLBACK'); } catch { /* sudah */ }
    throw err;
  }
}

function hasRole(ctx, role) {
  return Boolean(ctx && ctx.roles && ctx.roles.has(role));
}

function isResellerMember(ctx, resellerId) {
  if (!ctx?.userId || !resellerId) return false;
  const row = db.prepare(
    `SELECT 1 AS x FROM reseller_members rm
     JOIN resellers r ON r.id = rm.reseller_id
     JOIN accounts a ON a.user_id = rm.user_id
     WHERE rm.user_id = ? AND rm.reseller_id = ? AND r.status = 'active' AND a.status = 'active'`
  ).get(ctx.userId, resellerId);
  return Boolean(row);
}

function logAudit({ actorUserId, actorRole, action, entityType, entityId, requestId, oldValues, newValues }) {
  try {
    db.prepare(
      `INSERT INTO audit_log (occurred_at, actor_user_id, actor_role, action, entity_type, entity_id, request_id, old_values, new_values)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      nowIso(), actorUserId || null, actorRole || null, action,
      entityType, String(entityId), requestId || null,
      oldValues ? JSON.stringify(oldValues) : null,
      newValues ? JSON.stringify(newValues) : null
    );
  } catch {
    // audit log tidak boleh menggagalkan operasi bisnis
  }
}

// ============================================================
// Kartu: validasi & resolusi token
// ============================================================

/** validate_card_for_activation(p_token) */
function validateCardForActivation(pToken, ctx) {
  const token = String(pToken || '').trim();
  if (!token) return { error: 'invalid', message: 'Kartu tidak ditemukan.' };

  const card = db.prepare(
    'SELECT id, serial, lifecycle_state, owner_id FROM cards WHERE id = ? OR serial = ? LIMIT 1'
  ).get(token, token);

  if (!card) {
    return { error: 'invalid', message: 'Kartu tidak ditemukan.' };
  }
  if (card.lifecycle_state === 'claimed' && card.owner_id) {
    return { error: 'already_claimed', message: 'Kartu ini sudah diaktifkan oleh pemilik lain.' };
  }
  if (card.lifecycle_state === 'admin_stock') {
    return { error: 'not_sold', message: 'Kartu ini belum tersedia. Hubungi reseller untuk membeli kartu.' };
  }
  if (card.lifecycle_state === 'reseller_stock') {
    return { error: 'not_sold', message: 'Kartu ini belum ditandai terjual oleh reseller.' };
  }
  if (card.lifecycle_state === 'retired') {
    return { error: 'invalid', message: 'Kartu ini sudah tidak berlaku.' };
  }

  return {
    card_id: card.id,
    serial: card.serial,
    lifecycle_state: card.lifecycle_state,
  };
}

/** resolve_card_for_redirect(p_token) */
function resolveCardForRedirect(pToken) {
  const token = String(pToken || '').trim();
  if (!token) return { valid: false, error: 'not_found', message: 'Kartu tidak ditemukan.' };

  const card = db.prepare(
    `SELECT id, serial, lifecycle_state, service_state, destination_mode, owner_id, business_id
     FROM cards WHERE id = ? OR serial = ? LIMIT 1`
  ).get(token, token);

  if (!card) {
    return { valid: false, error: 'not_found', message: 'Kartu tidak ditemukan.' };
  }
  if (card.service_state === 'suspended' || card.service_state === 'disabled') {
    return { valid: false, error: 'suspended', message: 'Kartu ini sedang dinonaktifkan.' };
  }
  if (card.lifecycle_state !== 'claimed') {
    return {
      valid: false,
      error: 'not_active',
      message: 'Kartu ini belum diaktifkan.',
      redirect_to_activation: true,
      card_id: card.id,
      serial: card.serial,
      lifecycle_state: card.lifecycle_state,
    };
  }
  if (!card.business_id) {
    return { valid: false, error: 'no_destination', message: 'Kartu belum terhubung dengan profil bisnis.' };
  }

  const business = db.prepare(
    'SELECT id, name, google_review_url, status FROM businesses WHERE id = ?'
  ).get(card.business_id);

  if (!business || business.status !== 'active') {
    return { valid: false, error: 'no_destination', message: 'Profil bisnis tidak tersedia.' };
  }

  const slugRow = db.prepare(
    'SELECT slug FROM business_slugs WHERE business_id = ? AND is_current = 1 LIMIT 1'
  ).get(business.id);

  return {
    valid: true,
    cardId: card.id,
    serial: card.serial,
    businessId: business.id,
    businessName: business.name,
    destinationMode: card.destination_mode || 'direct_google',
    googleReviewUrl: business.google_review_url,
    slug: slugRow ? slugRow.slug : null,
    tokenKind: 'qr',
  };
}

// ============================================================
// Aktivasi
// ============================================================

/** ensure_account_exists(p_user_id, p_display_name, p_phone_e164) */
function ensureAccountExists(pUserId, pDisplayName, pPhoneE164, ctx) {
  // Hanya boleh untuk diri sendiri atau admin
  if (!ctx?.userId) throw new RpcError('Not authenticated');
  if (ctx.userId !== pUserId && !ctx.isAdmin) throw new RpcError('Forbidden');

  const existing = db.prepare('SELECT user_id FROM accounts WHERE user_id = ?').get(pUserId);
  if (existing) {
    return { status: 'exists', user_id: pUserId };
  }

  return tx(() => {
    db.prepare(
      'INSERT INTO accounts (user_id, display_name, phone_e164) VALUES (?, ?, ?)'
    ).run(pUserId, pDisplayName || null, pPhoneE164 || null);
    db.prepare(
      "INSERT OR IGNORE INTO account_roles (user_id, role) VALUES (?, 'owner')"
    ).run(pUserId);
    return { status: 'created', user_id: pUserId };
  });
}

/** claim_card_for_owner(p_card_id, p_owner_id, p_business_id, p_destination_mode) */
function claimCardForOwner(pCardId, pOwnerId, pBusinessId, pDestinationMode, ctx) {
  if (!ctx?.userId) throw new RpcError('Not authenticated');
  // Cegah klaim atas nama orang lain
  if (ctx.userId !== pOwnerId && !ctx.isAdmin) throw new RpcError('Forbidden');
  if (!hasRole(ctx, 'owner') && !ctx.isAdmin) {
    throw new RpcError('An active owner account is required');
  }
  const mode = pDestinationMode || 'direct_google';
  if (!['direct_google', 'profile'].includes(mode)) {
    throw new RpcError('Invalid destination mode');
  }

  return tx(() => {
    const card = db.prepare(
      'SELECT id, serial, lifecycle_state, owner_id FROM cards WHERE id = ?'
    ).get(pCardId);

    if (!card) return { error: 'not_found', message: 'Kartu tidak ditemukan.' };
    if (card.lifecycle_state === 'claimed') {
      return { error: 'already_claimed', message: 'Kartu sudah diaktifkan.' };
    }
    if (card.lifecycle_state !== 'sold_unclaimed') {
      return { error: 'invalid_state', message: 'Kartu tidak dalam status siap aktivasi.' };
    }

    const business = db.prepare(
      "SELECT id FROM businesses WHERE id = ? AND owner_id = ? AND status = 'active'"
    ).get(pBusinessId, ctx.userId);
    if (!business) throw new RpcError('Business does not belong to this owner');

    db.prepare(
      `UPDATE cards SET lifecycle_state = 'claimed', owner_id = ?, business_id = ?,
       destination_mode = ?, claimed_at = ? WHERE id = ?`
    ).run(ctx.userId, pBusinessId, mode, nowIso(), pCardId);

    db.prepare(
      'INSERT INTO card_claims (id, card_id, owner_id, business_id) VALUES (?, ?, ?, ?)'
    ).run(uuid(), pCardId, ctx.userId, pBusinessId);

    logAudit({
      actorUserId: ctx.userId,
      actorRole: 'owner',
      action: 'card_claimed',
      entityType: 'card',
      entityId: pCardId,
      newValues: { business_id: pBusinessId, destination_mode: mode },
    });

    return { status: 'success', card_id: card.id, serial: card.serial };
  });
}

/** create_business_for_owner(p_owner_id, p_name, p_google_review_url, p_theme_color) */
function createBusinessForOwner(pOwnerId, pName, pGoogleReviewUrl, pThemeColor, ctx) {
  if (!ctx?.userId) throw new RpcError('Not authenticated');
  if (ctx.userId !== pOwnerId && !ctx.isAdmin) throw new RpcError('Forbidden');

  const ownerId = ctx.isAdmin ? pOwnerId : ctx.userId;
  const name = String(pName || '').trim();
  if (name.length < 2 || name.length > 120) throw new RpcError('Nama usaha harus 2-120 karakter');

  // Pastikan akun ada (padanan trigger handle_new_auth_user)
  const account = db.prepare('SELECT user_id FROM accounts WHERE user_id = ?').get(ownerId);
  if (!account) {
    db.prepare('INSERT INTO accounts (user_id, display_name) VALUES (?, ?)')
      .run(ownerId, null);
    db.prepare("INSERT OR IGNORE INTO account_roles (user_id, role) VALUES (?, 'owner')").run(ownerId);
  }

  const id = uuid();
  db.prepare(
    `INSERT INTO businesses (id, owner_id, name, google_review_url, theme_color)
     VALUES (?, ?, ?, ?, ?)`
  ).run(id, ownerId, name, pGoogleReviewUrl || null, pThemeColor || '#1769c2');

  return { status: 'success', business_id: id };
}

/** create_business_slug(p_business_id, p_slug) */
function createBusinessSlug(pBusinessId, pSlug, ctx) {
  if (!ctx?.userId) throw new RpcError('Not authenticated');

  const business = db.prepare('SELECT id, owner_id FROM businesses WHERE id = ?').get(pBusinessId);
  if (!business) throw new RpcError('Business not found');
  if (business.owner_id !== ctx.userId && !ctx.isAdmin) throw new RpcError('Forbidden');

  const slug = String(pSlug || '').toLowerCase().trim();
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug) || slug.length < 3 || slug.length > 80) {
    throw new RpcError('Invalid slug');
  }

  db.prepare(
    'INSERT INTO business_slugs (slug, business_id, is_current) VALUES (?, ?, 1) ON CONFLICT (slug) DO NOTHING'
  ).run(slug, pBusinessId);

  return { status: 'success', slug };
}

// ============================================================
// Profil publik
// ============================================================

/** get_business_by_slug(p_slug) -> array */
function getBusinessBySlug(pSlug) {
  const slug = String(pSlug || '').trim();
  if (!slug) return [];

  return db.prepare(
    `SELECT b.id, b.name, b.description, b.logo_url, b.cover_url,
            b.google_review_url, b.google_maps_url, b.whatsapp_e164,
            b.address, b.theme_color
     FROM businesses b
     JOIN business_slugs bs ON bs.business_id = b.id
     WHERE bs.slug = ? AND bs.is_current = 1 AND b.status = 'active'`
  ).all(slug);
}

/** get_profile_links(p_business_id) -> array */
function getProfileLinks(pBusinessId) {
  return db.prepare(
    `SELECT id, link_type, label, destination_url, sort_order
     FROM profile_links
     WHERE business_id = ? AND is_active = 1
     ORDER BY sort_order ASC`
  ).all(pBusinessId);
}

/** record_interaction(...) */
function recordInteraction(args) {
  const allowed = ['qr_scan', 'nfc_tap', 'profile_view', 'profile_link_click'];
  if (!allowed.includes(args.p_event_type)) {
    throw new RpcError('Invalid event type');
  }
  db.prepare(
    `INSERT INTO interaction_events
      (occurred_at, event_type, business_id, card_id, profile_link_id, token_kind,
       destination_mode, anonymous_session_hash, user_agent_class, is_likely_bot)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0)`
  ).run(
    nowIso(), args.p_event_type,
    args.p_business_id || null, args.p_card_id || null, args.p_profile_link_id || null,
    args.p_token_kind || null, args.p_destination_mode || null,
    args.p_anonymous_session_hash || null, args.p_user_agent_class || null
  );
  return null;
}

// ============================================================
// Admin & reseller stok
// ============================================================

/** get_my_reseller_inventory() */
function getMyResellerInventory(ctx) {
  if (!ctx?.userId) throw new RpcError('Not authenticated');
  return db.prepare(
    `SELECT c.id AS card_id, c.serial, c.lifecycle_state, c.service_state, c.provisioning_state,
       (SELECT MAX(st.created_at) FROM stock_transfer_items sti
         JOIN stock_transfers st ON st.id = sti.transfer_id
         WHERE sti.card_id = c.id AND st.reseller_id = c.assigned_reseller_id) AS allocated_at,
       (SELECT MAX(cs.sold_at) FROM card_sales cs
         WHERE cs.card_id = c.id AND cs.reversed_at IS NULL) AS sold_at,
       c.claimed_at
     FROM cards c
     WHERE c.assigned_reseller_id IN (
       SELECT rm.reseller_id FROM reseller_members rm WHERE rm.user_id = ?
     )
     ORDER BY c.created_at DESC`
  ).all(ctx.userId);
}

/** allocate_cards_to_reseller(p_card_ids, p_reseller_id, p_idempotency_key, p_note) -> transfer id */
function allocateCardsToReseller(pCardIds, pResellerId, pIdempotencyKey, pNote, ctx) {
  if (!hasRole(ctx, 'admin')) throw new RpcError('Forbidden');

  const ids = Array.isArray(pCardIds) ? pCardIds.filter(Boolean) : [];
  if (!ids.length) throw new RpcError('At least one card is required');

  return tx(() => {
    const existing = db.prepare(
      'SELECT id FROM stock_transfers WHERE created_by = ? AND idempotency_key = ?'
    ).get(ctx.userId, pIdempotencyKey);
    if (existing) return existing.id;

    const reseller = db.prepare(
      "SELECT id FROM resellers WHERE id = ? AND status = 'active'"
    ).get(pResellerId);
    if (!reseller) throw new RpcError('Reseller is not active');

    const placeholders = ids.map(() => '?').join(', ');
    const available = db.prepare(
      `SELECT id FROM cards
       WHERE id IN (${placeholders})
         AND lifecycle_state = 'admin_stock'
         AND service_state = 'enabled'
         AND provisioning_state = 'ready'`
    ).all(...ids);

    if (available.length !== ids.length) {
      throw new RpcError('One or more cards are unavailable');
    }

    const transferId = uuid();
    db.prepare(
      'INSERT INTO stock_transfers (id, reseller_id, created_by, idempotency_key, note) VALUES (?, ?, ?, ?, ?)'
    ).run(transferId, pResellerId, ctx.userId, pIdempotencyKey, pNote || null);

    const insertItem = db.prepare(
      'INSERT INTO stock_transfer_items (transfer_id, card_id) VALUES (?, ?)'
    );
    for (const cardId of available.map(r => r.id)) insertItem.run(transferId, cardId);

    db.prepare(
      `UPDATE cards SET lifecycle_state = 'reseller_stock', assigned_reseller_id = ?
       WHERE id IN (${available.map(() => '?').join(', ')})`
    ).run(pResellerId, ...available.map(r => r.id));

    logAudit({
      actorUserId: ctx.userId,
      actorRole: 'admin',
      action: 'cards_allocated',
      entityType: 'stock_transfer',
      entityId: transferId,
      requestId: pIdempotencyKey,
      newValues: { reseller_id: pResellerId, card_count: ids.length },
    });

    return transferId;
  });
}

/** mark_card_sold(p_card_id, p_idempotency_key) -> sale id */
function markCardSold(pCardId, pIdempotencyKey, ctx) {
  if (!ctx?.userId) throw new RpcError('Not authenticated');

  return tx(() => {
    const existing = db.prepare(
      'SELECT id FROM card_sales WHERE marked_by = ? AND idempotency_key = ?'
    ).get(ctx.userId, pIdempotencyKey);
    if (existing) return existing.id;

    const card = db.prepare('SELECT * FROM cards WHERE id = ?').get(pCardId);
    if (!card || card.lifecycle_state !== 'reseller_stock') {
      throw new RpcError('Card is not available for sale');
    }
    if (!isResellerMember(ctx, card.assigned_reseller_id)) {
      throw new RpcError('Forbidden');
    }

    db.prepare("UPDATE cards SET lifecycle_state = 'sold_unclaimed', sold_at = ? WHERE id = ?")
      .run(nowIso(), pCardId);

    const saleId = uuid();
    db.prepare(
      `INSERT INTO card_sales (id, card_id, reseller_id, marked_by, idempotency_key)
       VALUES (?, ?, ?, ?, ?)`
    ).run(saleId, pCardId, card.assigned_reseller_id, ctx.userId, pIdempotencyKey);

    logAudit({
      actorUserId: ctx.userId,
      actorRole: 'reseller',
      action: 'card_marked_sold',
      entityType: 'card',
      entityId: pCardId,
      requestId: pIdempotencyKey,
    });

    return saleId;
  });
}

/** reverse_unclaimed_sale(p_card_id, p_reason) */
function reverseUnclaimedSale(pCardId, pReason, ctx) {
  if (!ctx?.userId) throw new RpcError('Not authenticated');

  return tx(() => {
    const card = db.prepare('SELECT * FROM cards WHERE id = ?').get(pCardId);
    if (!card || card.lifecycle_state !== 'sold_unclaimed' || card.owner_id) {
      throw new RpcError('Only an unclaimed sale can be reversed');
    }
    const isAdmin = hasRole(ctx, 'admin');
    if (!isAdmin && !isResellerMember(ctx, card.assigned_reseller_id)) {
      throw new RpcError('Forbidden');
    }

    db.prepare(
      `UPDATE card_sales SET reversed_at = ?, reversed_by = ?, reverse_reason = ?
       WHERE card_id = ? AND reversed_at IS NULL`
    ).run(nowIso(), ctx.userId, pReason || null, pCardId);

    db.prepare("UPDATE cards SET lifecycle_state = 'reseller_stock', sold_at = NULL WHERE id = ?")
      .run(pCardId);

    logAudit({
      actorUserId: ctx.userId,
      actorRole: isAdmin ? 'admin' : 'reseller',
      action: 'card_sale_reversed',
      entityType: 'card',
      entityId: pCardId,
      newValues: { reason: pReason || null },
    });

    return null;
  });
}

/** admin_mark_card_sold(p_card_id, p_idempotency_key) */
function adminMarkCardSold(pCardId, pIdempotencyKey, ctx) {
  if (!ctx?.userId) throw new RpcError('Not authenticated');
  if (!hasRole(ctx, 'admin')) throw new RpcError('Forbidden');

  return tx(() => {
    const card = db.prepare(
      'SELECT id, serial, lifecycle_state, service_state FROM cards WHERE id = ?'
    ).get(pCardId);

    if (!card) return { error: 'not_found', message: 'Kartu tidak ditemukan.' };

    if (!['admin_stock', 'reseller_stock'].includes(card.lifecycle_state)) {
      return {
        error: 'invalid_state',
        message: `Kartu tidak dalam status yang bisa ditandai terjual. Status saat ini: ${card.lifecycle_state}`,
      };
    }
    if (card.service_state === 'suspended') {
      return { error: 'suspended', message: 'Kartu sedang dinonaktifkan.' };
    }

    db.prepare(
      "UPDATE cards SET lifecycle_state = 'sold_unclaimed', sold_at = ? WHERE id = ?"
    ).run(nowIso(), pCardId);

    logAudit({
      actorUserId: ctx.userId,
      actorRole: 'admin',
      action: 'card_marked_sold',
      entityType: 'card',
      entityId: pCardId,
      requestId: pIdempotencyKey || null,
    });

    return {
      status: 'success',
      card_id: card.id,
      serial: card.serial,
      new_state: 'sold_unclaimed',
    };
  });
}

/** configure_owned_card(p_card_id, p_business_id, p_destination_mode) */
function configureOwnedCard(pCardId, pBusinessId, pDestinationMode, ctx) {
  if (!ctx?.userId) throw new RpcError('Not authenticated');
  if (!['direct_google', 'profile'].includes(pDestinationMode)) {
    throw new RpcError('Invalid destination mode');
  }

  return tx(() => {
    const business = db.prepare(
      "SELECT id FROM businesses WHERE id = ? AND owner_id = ? AND status = 'active'"
    ).get(pBusinessId, ctx.userId);
    if (!business) throw new RpcError('Business does not belong to this owner');

    const card = db.prepare(
      "SELECT * FROM cards WHERE id = ? AND owner_id = ? AND lifecycle_state = 'claimed'"
    ).get(pCardId, ctx.userId);
    if (!card) throw new RpcError('Card not found');

    const oldValues = { business_id: card.business_id, destination_mode: card.destination_mode };
    db.prepare('UPDATE cards SET business_id = ?, destination_mode = ? WHERE id = ?')
      .run(pBusinessId, pDestinationMode, pCardId);

    logAudit({
      actorUserId: ctx.userId,
      actorRole: 'owner',
      action: 'card_configuration_changed',
      entityType: 'card',
      entityId: pCardId,
      oldValues,
      newValues: { business_id: pBusinessId, destination_mode: pDestinationMode },
    });

    return null;
  });
}

/** change_business_slug(p_business_id, p_new_slug) */
function changeBusinessSlug(pBusinessId, pNewSlug, ctx) {
  if (!ctx?.userId) throw new RpcError('Not authenticated');
  const slug = String(pNewSlug || '').toLowerCase().trim();
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug) || slug.length < 3 || slug.length > 80) {
    throw new RpcError('Invalid slug');
  }

  const business = db.prepare('SELECT id, owner_id FROM businesses WHERE id = ?').get(pBusinessId);
  if (!business) throw new RpcError('Business not found');
  if (business.owner_id !== ctx.userId && !hasRole(ctx, 'admin')) throw new RpcError('Forbidden');

  return tx(() => {
    const current = db.prepare(
      'SELECT slug FROM business_slugs WHERE business_id = ? AND is_current = 1'
    ).get(pBusinessId);
    if (current && current.slug === slug) return slug;

    const taken = db.prepare('SELECT slug FROM business_slugs WHERE slug = ?').get(slug);
    if (taken) throw new RpcError('Slug is unavailable');

    db.prepare(
      'UPDATE business_slugs SET is_current = 0, retired_at = ? WHERE business_id = ? AND is_current = 1'
    ).run(nowIso(), pBusinessId);
    db.prepare(
      'INSERT INTO business_slugs (slug, business_id, is_current) VALUES (?, ?, 1)'
    ).run(slug, pBusinessId);

    logAudit({
      actorUserId: ctx.userId,
      actorRole: hasRole(ctx, 'admin') ? 'admin' : 'owner',
      action: 'business_slug_changed',
      entityType: 'business',
      entityId: pBusinessId,
      oldValues: { slug: current ? current.slug : null },
      newValues: { slug },
    });

    return slug;
  });
}

// ============================================================
// Registry
// ============================================================

const RPC_FUNCTIONS = {
  validate_card_for_activation: (a) => validateCardForActivation(a.p_token, a.__ctx),
  resolve_card_for_redirect: (a) => resolveCardForRedirect(a.p_token),
  ensure_account_exists: (a) => ensureAccountExists(a.p_user_id, a.p_display_name, a.p_phone_e164, a.__ctx),
  claim_card_for_owner: (a) => claimCardForOwner(a.p_card_id, a.p_owner_id, a.p_business_id, a.p_destination_mode, a.__ctx),
  create_business_for_owner: (a) => createBusinessForOwner(a.p_owner_id, a.p_name, a.p_google_review_url, a.p_theme_color, a.__ctx),
  create_business_slug: (a) => createBusinessSlug(a.p_business_id, a.p_slug, a.__ctx),
  get_business_by_slug: (a) => getBusinessBySlug(a.p_slug),
  get_profile_links: (a) => getProfileLinks(a.p_business_id),
  record_interaction: (a) => recordInteraction(a),
  get_my_reseller_inventory: (a) => getMyResellerInventory(a.__ctx),
  allocate_cards_to_reseller: (a) => allocateCardsToReseller(a.p_card_ids, a.p_reseller_id, a.p_idempotency_key, a.p_note, a.__ctx),
  mark_card_sold: (a) => markCardSold(a.p_card_id, a.p_idempotency_key, a.__ctx),
  reverse_unclaimed_sale: (a) => reverseUnclaimedSale(a.p_card_id, a.p_reason, a.__ctx),
  admin_mark_card_sold: (a) => adminMarkCardSold(a.p_card_id, a.p_idempotency_key, a.__ctx),
  configure_owned_card: (a) => configureOwnedCard(a.p_card_id, a.p_business_id, a.p_destination_mode, a.__ctx),
  change_business_slug: (a) => changeBusinessSlug(a.p_business_id, a.p_new_slug, a.__ctx),
};

/** Fungsi yang boleh dipanggil tanpa login. */
const PUBLIC_RPCS = new Set([
  'validate_card_for_activation',
  'resolve_card_for_redirect',
  'get_business_by_slug',
  'get_profile_links',
  'record_interaction',
]);

function callRpc(name, args, userId) {
  const fn = RPC_FUNCTIONS[name];
  if (!fn) {
    const err = new RpcError(`Function ${name} not found`);
    err.status = 404;
    throw err;
  }
  const isPublic = PUBLIC_RPCS.has(name);
  if (!isPublic && !userId) {
    const err = new RpcError('Not authenticated');
    err.status = 401;
    throw err;
  }
  const ctx = contextFor(userId);
  return fn({ ...args, __ctx: ctx });
}

module.exports = {
  callRpc,
  RPC_FUNCTIONS,
  PUBLIC_RPCS,
  RpcError,
};
