/**
 * SPNB DIGITAL - Peta relasi tabel
 *
 * Dipakai oleh query engine untuk menerjemahkan select bertingkat
 * ala PostgREST (mis. `*, businesses(name)`) menjadi query terpisah.
 *
 * `parent` = tabel sumber, `child` = tabel tujuan,
 * `parentKey` = kolom di parent, `childKey` = kolom di child.
 * `reverse: true` berarti relasi one-to-many dari parent ke child.
 */

const RELATIONS = {
  // Kartu -> entitas terkait
  'cards:accounts': { child: 'accounts', parentKey: 'owner_id', childKey: 'user_id', many: false },
  'cards:resellers': { child: 'resellers', parentKey: 'assigned_reseller_id', childKey: 'id', many: false },
  'cards:businesses': { child: 'businesses', parentKey: 'business_id', childKey: 'id', many: false },
  'cards:card_batches': { child: 'card_batches', parentKey: 'batch_id', childKey: 'id', many: false },

  // Bisnis -> slug & link (one-to-many)
  'businesses:business_slugs': { child: 'business_slugs', parentKey: 'id', childKey: 'business_id', many: true },
  'businesses:profile_links': { child: 'profile_links', parentKey: 'id', childKey: 'business_id', many: true },

  // Akun -> peran & bisnis (one-to-many)
  'accounts:account_roles': { child: 'account_roles', parentKey: 'user_id', childKey: 'user_id', many: true },
  'accounts:businesses': { child: 'businesses', parentKey: 'user_id', childKey: 'owner_id', many: true },

  // Event -> entitas terkait
  'interaction_events:cards': { child: 'cards', parentKey: 'card_id', childKey: 'id', many: false },
  'interaction_events:businesses': { child: 'businesses', parentKey: 'business_id', childKey: 'id', many: false },
  'interaction_events:profile_links': { child: 'profile_links', parentKey: 'profile_link_id', childKey: 'id', many: false },

  // Audit log -> aktor
  'audit_log:accounts': { child: 'accounts', parentKey: 'actor_user_id', childKey: 'user_id', many: false },

  // Reseller -> anggota
  'resellers:reseller_members': { child: 'reseller_members', parentKey: 'id', childKey: 'reseller_id', many: true },

  // Batch -> kartu
  'card_batches:cards': { child: 'cards', parentKey: 'id', childKey: 'batch_id', many: true },

  // Relasi terbalik yang dipakai lewat nama jamak
  'business_slugs:businesses': { child: 'businesses', parentKey: 'business_id', childKey: 'id', many: false },
  'profile_links:businesses': { child: 'businesses', parentKey: 'business_id', childKey: 'id', many: false },
  'account_roles:accounts': { child: 'accounts', parentKey: 'user_id', childKey: 'user_id', many: false },
};

/**
 * Cari definisi relasi antara tabel induk dan nama relasi di select.
 * Nama relasi boleh jamak/tunggal; kita cocokkan ke child table.
 */
function findRelation(parentTable, relationName) {
  const direct = RELATIONS[`${parentTable}:${relationName}`];
  if (direct) return direct;

  // Coba cocokkan berdasarkan nama child table saja
  for (const [key, def] of Object.entries(RELATIONS)) {
    const [parent] = key.split(':');
    if (parent === parentTable && def.child === relationName) return def;
  }
  return null;
}

module.exports = { RELATIONS, findRelation };
