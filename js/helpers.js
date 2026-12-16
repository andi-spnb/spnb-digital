// ============ HELPER FUNCTIONS ============

// Escape teks sebelum dimasukkan ke innerHTML.
// Dipakai untuk semua data yang berasal dari input pengguna (nama usaha,
// deskripsi, label link) agar tidak bisa menyuntikkan HTML/script.
function escapeHtml(value) {
  if (value === null || value === undefined) return '';
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// Escape nilai yang akan dipakai di dalam atribut (href/src/style).
function escapeAttr(value) {
  return escapeHtml(value);
}

// Hanya izinkan URL http(s) absolut. Mengembalikan null bila tidak aman,
// sehingga tautan seperti javascript:alert(1) tidak pernah dirender.
function safeUrl(value) {
  if (value === null || value === undefined) return null;
  const raw = String(value).trim();
  if (!raw) return null;
  if (/^(https?:)?\/\//i.test(raw)) return raw;
  if (raw.startsWith('#')) return raw;
  return null;
}

// Warna tema hanya boleh hex agar aman dipakai di dalam atribut style.
function safeColor(value, fallback = '#1769c2') {
  if (typeof value !== 'string') return fallback;
  const raw = value.trim();
  return /^#[0-9a-fA-F]{3,8}$/.test(raw) ? raw : fallback;
}

function normalizePhone(phone) {
  let cleaned = phone.replace(/\D/g, '');
  if (cleaned.startsWith('0')) {
    cleaned = '62' + cleaned.slice(1);
  }
  if (!cleaned.startsWith('+')) {
    cleaned = '+' + cleaned;
  }
  return cleaned;
}

// Format date untuk display
function formatDate(dateString) {
  if (!dateString) return '—';
  const date = new Date(dateString);
  return date.toLocaleDateString('id-ID', { day: 'numeric', month: 'short', year: 'numeric' });
}

// Format phone untuk display (mask)
function maskPhone(phone) {
  if (!phone) return '—';
  const cleaned = phone.replace(/^\+62/, '0');
  if (cleaned.length < 8) return cleaned;
  return cleaned.slice(0, 4) + '••••' + cleaned.slice(-4);
}

// Map lifecycle_state ke status badge
function mapCardStatus(lifecycleState) {
  const map = {
    'admin_stock': 'admin',
    'reseller_stock': 'stock',
    'sold_unclaimed': 'sold',
    'claimed': 'active',
    'retired': 'replaced'
  };
  return map[lifecycleState] || lifecycleState;
}

// ============ DATA LOADING FUNCTIONS ============

// Load data untuk dashboard owner
async function loadOwnerDashboardData() {
  if (!USE_REAL_DATA || !currentUser) {
    console.log('loadOwnerDashboardData: skipped (USE_REAL_DATA:', USE_REAL_DATA, ', currentUser:', !!currentUser, ')');
    return null;
  }
  
  try {
    console.log('Loading owner data for user:', currentUser.id);
    
    // Load businesses
    const { data: businesses, error: bizError } = await supabaseClient
      .from('businesses')
      .select('*, business_slugs(slug, is_current)')
      .eq('owner_id', currentUser.id);
    
    if (bizError) {
      console.error('Error loading businesses:', bizError);
    }
    console.log('Loaded businesses:', businesses?.length || 0);
    
    // Load cards
    const { data: cards, error: cardsError } = await supabaseClient
      .from('cards')
      .select('*, businesses(name)')
      .eq('owner_id', currentUser.id);
    
    if (cardsError) {
      console.error('Error loading cards:', cardsError);
    }
    console.log('Loaded cards:', cards?.length || 0);
    
    // Load recent interactions (only if we have businesses)
    let events = [];
    if (businesses && businesses.length > 0) {
      const businessIds = businesses.map(b => b.id);
      const { data: eventsData, error: eventsError } = await supabaseClient
        .from('interaction_events')
        .select('*, cards(serial)')
        .in('business_id', businessIds)
        .order('occurred_at', { ascending: false })
        .limit(10);
      
      if (eventsError) {
        console.error('Error loading events:', eventsError);
      }
      events = eventsData || [];
    }
    console.log('Loaded events:', events.length);
    
    return { businesses: businesses || [], cards: cards || [], events };
  } catch (e) {
    console.error('Error loading owner data:', e);
    return null;
  }
}

// Load data untuk dashboard reseller
async function loadResellerDashboardData() {
  if (!USE_REAL_DATA || !currentUser) return null;
  
  try {
    const { data: inventory } = await supabaseClient.rpc('get_my_reseller_inventory');
    return { inventory: inventory || [] };
  } catch (e) {
    console.error('Error loading reseller data:', e);
    return null;
  }
}

// Load data untuk dashboard admin
async function loadAdminDashboardData() {
  if (!USE_REAL_DATA || !currentUser) return null;
  
  try {
    // Load all cards with relations
    const { data: cards } = await supabaseClient
      .from('cards')
      .select(`
        *,
        resellers(name),
        accounts(display_name, phone_e164),
        businesses(name)
      `)
      .order('created_at', { ascending: false })
      .limit(50);
    
    // Load resellers
    const { data: resellers } = await supabaseClient
      .from('resellers')
      .select('*')
      .order('name');
    
    // Load stats
    const { data: cardStats } = await supabaseClient
      .from('cards')
      .select('lifecycle_state');
    
    // Load owners
    const owners = await getAllOwners();
    
    return { cards, resellers, cardStats, owners };
  } catch (e) {
    console.error('Error loading admin data:', e);
    return null;
  }
}

// Generate pagination buttons
function generatePaginationButtons(currentPage, totalPages, pageType) {
  let buttons = [];
  const maxVisible = 5;
  
  let start = Math.max(1, currentPage - Math.floor(maxVisible / 2));
  let end = Math.min(totalPages, start + maxVisible - 1);
  
  if (end - start + 1 < maxVisible) {
    start = Math.max(1, end - maxVisible + 1);
  }
  
  for (let i = start; i <= end; i++) {
    const isActive = i === currentPage;
    buttons.push(`<button class="btn ${isActive ? 'btn-primary' : 'btn-ghost'} btn-sm" data-page="${i}" data-page-type="${pageType}">${i}</button>`);
  }
  
  return buttons.join('');
}

// Filter data helper
function filterData(data, filters, searchFields) {
  if (!data) return [];
  
  let filtered = [...data];
  
  // Apply search
  if (filters.search) {
    const searchLower = filters.search.toLowerCase();
    filtered = filtered.filter(item => 
      searchFields.some(field => {
        const value = item[field];
        return value && String(value).toLowerCase().includes(searchLower);
      })
    );
  }
  
  // Apply status filter
  if (filters.status) {
    filtered = filtered.filter(item => item.status === filters.status);
  }
  
  return filtered;
}

// Paginate data helper
function paginateData(data, pagination) {
  const total = data.length;
  const totalPages = Math.ceil(total / pagination.perPage);
  const startIdx = (pagination.page - 1) * pagination.perPage;
  const paginated = data.slice(startIdx, startIdx + pagination.perPage);
  
  return { paginated, total, totalPages };
}
