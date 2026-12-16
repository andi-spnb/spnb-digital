/**
 * SPNB DIGITAL - Supabase compatibility shim (browser)
 *
 * Meniru API `@supabase/supabase-js` yang dipakai aplikasi ini, tetapi
 * berbicara ke backend Express di origin yang sama (/rest/v1, /auth/v1,
 * /storage/v1).
 *
 * Tujuan: 24 file JS frontend yang sudah ada tetap berjalan tanpa
 * perubahan. Yang diganti hanya cara klien bicara ke server.
 *
 * Perbedaan penting dengan supabase-js:
 * - Session disimpan di localStorage (bukan hanya memori).
 * - Tidak ada realtime (aplikasi ini tidak memakainya).
 * - `onAuthStateChange` dipancarkan secara lokal.
 */

(function () {
  'use strict';

  const STORAGE_KEY = 'spnb.auth.session';
  const listeners = new Set();

  // ----------------------------------------------------------
  // Session storage
  // ----------------------------------------------------------

  function readSession() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (!parsed || !parsed.access_token) return null;
      return parsed;
    } catch {
      return null;
    }
  }

  function writeSession(session) {
    try {
      if (session) {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(session));
      } else {
        localStorage.removeItem(STORAGE_KEY);
      }
    } catch {
      /* localStorage penuh / diblokir: tetap jalan di memori */
    }
  }

  function emit(event, session) {
    for (const cb of listeners) {
      try {
        cb(event, session ? toSessionShape(session) : null);
      } catch (err) {
        console.error('Auth listener error:', err);
      }
    }
  }

  function toSessionShape(data) {
    if (!data) return null;
    return {
      access_token: data.access_token,
      refresh_token: data.refresh_token,
      token_type: 'bearer',
      expires_in: data.expires_in || 3600,
      expires_at: data.expires_at || Math.floor(Date.now() / 1000) + 3600,
      user: data.user || null,
    };
  }

  // ----------------------------------------------------------
  // HTTP helper
  // ----------------------------------------------------------

  function baseUrl() {
    return window.location.origin;
  }

  async function apiFetch(path, options = {}) {
    const session = readSession();
    const headers = Object.assign({}, options.headers || {});
    if (session?.access_token) {
      headers['Authorization'] = `Bearer ${session.access_token}`;
    }
    if (options.body !== undefined && !(options.body instanceof Blob) &&
        !(options.body instanceof FormData) && !(options.body instanceof ArrayBuffer)) {
      headers['Content-Type'] = headers['Content-Type'] || 'application/json';
    }

    const resp = await fetch(baseUrl() + path, { ...options, headers });
    return resp;
  }

  async function errorFromResponse(resp) {
    let body = null;
    try {
      body = await resp.json();
    } catch {
      try { body = { message: await resp.text() }; } catch { body = null; }
    }
    const message = body?.message || body?.error_description || body?.error || `HTTP ${resp.status}`;
    return {
      message,
      code: body?.code || String(resp.status),
      status: resp.status,
      details: body?.details || null,
      hint: body?.hint || null,
    };
  }

  // ----------------------------------------------------------
  // Auth client
  // ----------------------------------------------------------

  const authClient = {
    async getSession() {
      const session = readSession();
      if (!session) return { data: { session: null }, error: null };

      // Refresh bila access token mendekati kedaluwarsa
      const expiresAt = session.expires_at || 0;
      const soon = Math.floor(Date.now() / 1000) + 60;
      if (expiresAt && expiresAt < soon && session.refresh_token) {
        const refreshed = await authClient._refresh(session.refresh_token);
        if (refreshed) return { data: { session: toSessionShape(refreshed) }, error: null };
      }

      return { data: { session: toSessionShape(session) }, error: null };
    },

    async _refresh(refreshToken) {
      try {
        const resp = await fetch(`${baseUrl()}/auth/v1/token?grant_type=refresh_token`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ refresh_token: refreshToken }),
        });
        if (!resp.ok) {
          writeSession(null);
          return null;
        }
        const data = await resp.json();
        if (!data.access_token) return null;
        return {
          access_token: data.access_token,
          refresh_token: data.refresh_token,
          expires_in: data.expires_in || 3600,
          expires_at: Math.floor(Date.now() / 1000) + (data.expires_in || 3600),
          user: data.user,
        };
      } catch {
        return null;
      }
    },

    async getUser() {
      const session = readSession();
      if (!session?.access_token) return { data: { user: null }, error: null };
      const resp = await apiFetch('/auth/v1/user');
      if (!resp.ok) return { data: { user: null }, error: await errorFromResponse(resp) };
      const user = await resp.json();
      return { data: { user }, error: null };
    },

    async signUp({ email, password, options } = {}) {
      const payload = { email, password, data: options?.data || {} };
      if (options?.emailRedirectTo) payload.options = { emailRedirectTo: options.emailRedirectTo };

      const resp = await apiFetch('/auth/v1/signup', {
        method: 'POST',
        body: JSON.stringify(payload),
      });

      if (!resp.ok) return { data: { user: null, session: null }, error: await errorFromResponse(resp) };

      const body = await resp.json();
      const session = body.access_token
        ? {
            access_token: body.access_token,
            refresh_token: body.refresh_token,
            expires_in: body.expires_in || 3600,
            expires_at: Math.floor(Date.now() / 1000) + (body.expires_in || 3600),
            user: body.user,
          }
        : null;

      if (session) {
        writeSession(session);
        emit('SIGNED_IN', session);
      }

      return {
        data: {
          user: body.user,
          session: session ? toSessionShape(session) : null,
          confirmation_link: body.confirmation_link || null,
        },
        error: null,
      };
    },

    async signInWithPassword({ email, phone, password }) {
      const resp = await apiFetch('/auth/v1/token?grant_type=password', {
        method: 'POST',
        body: JSON.stringify({ email, phone, password }),
      });

      if (!resp.ok) {
        return { data: { user: null, session: null }, error: await errorFromResponse(resp) };
      }

      const body = await resp.json();
      const session = {
        access_token: body.access_token,
        refresh_token: body.refresh_token,
        expires_in: body.expires_in || 3600,
        expires_at: Math.floor(Date.now() / 1000) + (body.expires_in || 3600),
        user: body.user,
      };
      writeSession(session);
      emit('SIGNED_IN', session);
      return { data: { user: body.user, session: toSessionShape(session) }, error: null };
    },

    async signOut() {
      const session = readSession();
      try {
        await apiFetch('/auth/v1/logout', {
          method: 'POST',
          body: JSON.stringify({ refresh_token: session?.refresh_token }),
        });
      } catch {
        /* tetap lanjut hapus lokal */
      }
      writeSession(null);
      emit('SIGNED_OUT', null);
      return { error: null };
    },

    async updateUser(attrs) {
      const payload = {};
      if (attrs?.password) payload.password = attrs.password;
      if (attrs?.data) payload.data = attrs.data;

      const resp = await apiFetch('/auth/v1/user', {
        method: 'PUT',
        body: JSON.stringify(payload),
      });
      if (!resp.ok) return { data: { user: null }, error: await errorFromResponse(resp) };
      const user = await resp.json();

      const session = readSession();
      if (session) {
        session.user = user;
        writeSession(session);
      }
      emit('USER_UPDATED', session);
      return { data: { user }, error: null };
    },

    async resend({ type, email, options } = {}) {
      const resp = await apiFetch('/auth/v1/resend', {
        method: 'POST',
        body: JSON.stringify({ type, email }),
      });
      if (!resp.ok) return { data: null, error: await errorFromResponse(resp) };
      return { data: await resp.json(), error: null };
    },

    onAuthStateChange(callback) {
      listeners.add(callback);
      // Pancarkan status saat ini secara asinkron (meniru supabase-js)
      const session = readSession();
      setTimeout(() => {
        try {
          callback('INITIAL_SESSION', session ? toSessionShape(session) : null);
        } catch (err) {
          console.error('Auth listener error:', err);
        }
      }, 0);

      return {
        data: {
          subscription: {
            unsubscribe: () => listeners.delete(callback),
          },
        },
      };
    },

    /** Helper non-Supabase: ambil tautan konfirmasi (mode tanpa SMTP). */
    session() {
      return readSession();
    },
  };

  // ----------------------------------------------------------
  // Query builder
  // ----------------------------------------------------------

  const OPERATORS = {
    eq: 'eq', neq: 'neq', gt: 'gt', gte: 'gte', lt: 'lt', lte: 'lte',
    like: 'like', ilike: 'ilike', is: 'is',
  };

  class QueryBuilder {
    constructor(table) {
      this.table = table;
      this.params = new URLSearchParams();
      this.method = 'GET';
      this.body = undefined;
      this.singleMode = null;
      this.headers = {};
    }

    select(columns = '*') {
      if (this.method === 'GET' || this.method === 'PATCH' || this.method === 'POST') {
        this.params.set('select', String(columns).replace(/\s+/g, ' ').trim());
      }
      return this;
    }

    insert(payload) {
      this.method = 'POST';
      this.body = payload;
      this.headers['Prefer'] = 'return=representation';
      return this;
    }

    update(payload) {
      this.method = 'PATCH';
      this.body = payload;
      this.headers['Prefer'] = 'return=representation';
      return this;
    }

    upsert(payload) {
      this.method = 'POST';
      this.body = payload;
      this.headers['Prefer'] = 'return=representation,resolution=merge-duplicates';
      return this;
    }

    delete() {
      this.method = 'DELETE';
      return this;
    }

    _addFilter(column, op, value) {
      const current = this.params.getAll(column);
      // PostgREST memakai satu nilai per key; gabungkan menjadi AND
      this.params.append(column, `${op}.${value}`);
      return this;
    }

    eq(col, val) { return this._addFilter(col, 'eq', val); }
    neq(col, val) { return this._addFilter(col, 'neq', val); }
    gt(col, val) { return this._addFilter(col, 'gt', val); }
    gte(col, val) { return this._addFilter(col, 'gte', val); }
    lt(col, val) { return this._addFilter(col, 'lt', val); }
    lte(col, val) { return this._addFilter(col, 'lte', val); }
    like(col, val) { return this._addFilter(col, 'like', val); }
    ilike(col, val) { return this._addFilter(col, 'ilike', val); }

    is(col, val) {
      return this._addFilter(col, 'is', val === null ? 'null' : val);
    }

    in(col, values) {
      const list = (values || []).map(v => (v === null ? 'null' : v)).join(',');
      return this._addFilter(col, 'in', `(${list})`);
    }

    or(expr) {
      this.params.set('or', `(${expr})`);
      return this;
    }

    match(obj) {
      for (const [k, v] of Object.entries(obj || {})) this.eq(k, v);
      return this;
    }

    filter(col, op, val) {
      const mapped = OPERATORS[op] || 'eq';
      return this._addFilter(col, mapped, val);
    }

    order(col, opts = {}) {
      const dir = opts.ascending === false ? 'desc' : 'asc';
      const existing = this.params.get('order');
      this.params.set('order', existing ? `${existing},${col}.${dir}` : `${col}.${dir}`);
      return this;
    }

    limit(n) {
      this.params.set('limit', String(n));
      return this;
    }

    range(from, to) {
      this.headers['Range'] = `${from}-${to}`;
      return this;
    }

    single() { this.singleMode = 'single'; return this; }
    maybeSingle() { this.singleMode = 'maybeSingle'; return this; }

    then(resolve, reject) {
      return this._run().then(resolve, reject);
    }

    async _run() {
      const query = this.params.toString();
      const url = `/rest/v1/${this.table}${query ? `?${query}` : ''}`;

      const options = { method: this.method, headers: { ...this.headers } };
      if (this.body !== undefined) options.body = JSON.stringify(this.body);

      let resp;
      try {
        resp = await apiFetch(url, options);
      } catch (err) {
        return { data: null, error: { message: err.message, code: 'NETWORK', status: 0 } };
      }

      if (!resp.ok) {
        return { data: null, error: await errorFromResponse(resp) };
      }

      if (resp.status === 204) {
        return { data: this.singleMode ? null : [], error: null };
      }

      let data;
      try {
        data = await resp.json();
      } catch {
        data = null;
      }

      if (this.singleMode) {
        if (Array.isArray(data)) {
          if (data.length === 0) {
            if (this.singleMode === 'single') {
              return {
                data: null,
                error: { message: 'JSON object requested, multiple (or no) rows returned', code: 'PGRST116', status: 406 },
              };
            }
            return { data: null, error: null };
          }
          return { data: data[0], error: null };
        }
        return { data, error: null };
      }

      return { data: Array.isArray(data) ? data : data, error: null };
    }
  }

  // ----------------------------------------------------------
  // Storage client
  // ----------------------------------------------------------

  function storageBucket(bucket) {
    return {
      async upload(filePath, file, opts = {}) {
        const session = readSession();
        if (!session?.access_token) {
          return { data: null, error: { message: 'Not authenticated', status: 401 } };
        }
        const safePath = String(filePath).split('/').map(encodeURIComponent).join('/');
        try {
          const resp = await fetch(`${baseUrl()}/storage/v1/object/${bucket}/${safePath}`, {
            method: 'POST',
            headers: {
              'Authorization': `Bearer ${session.access_token}`,
              'Content-Type': file.type || 'application/octet-stream',
            },
            body: file,
          });
          if (!resp.ok) {
            return { data: null, error: await errorFromResponse(resp) };
          }
          return { data: await resp.json(), error: null };
        } catch (err) {
          return { data: null, error: { message: err.message, status: 0 } };
        }
      },

      getPublicUrl(filePath) {
        const safePath = String(filePath).split('/').map(encodeURIComponent).join('/');
        return { data: { publicUrl: `${baseUrl()}/storage/v1/object/public/${bucket}/${safePath}` } };
      },

      async remove(paths) {
        const session = readSession();
        if (!session?.access_token) {
          return { data: null, error: { message: 'Not authenticated', status: 401 } };
        }
        try {
          const resp = await fetch(`${baseUrl()}/storage/v1/object/${bucket}`, {
            method: 'DELETE',
            headers: {
              'Authorization': `Bearer ${session.access_token}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({ prefixes: paths }),
          });
          if (!resp.ok) return { data: null, error: await errorFromResponse(resp) };
          return { data: await resp.json(), error: null };
        } catch (err) {
          return { data: null, error: { message: err.message, status: 0 } };
        }
      },
    };
  }

  // ----------------------------------------------------------
  // Client factory
  // ----------------------------------------------------------

  function createClient() {
    const client = {
      auth: authClient,

      from(table) {
        return new QueryBuilder(table);
      },

      async rpc(fn, args = {}) {
        try {
          const resp = await apiFetch(`/rest/v1/rpc/${fn}`, {
            method: 'POST',
            body: JSON.stringify(args || {}),
          });
          if (!resp.ok) {
            return { data: null, error: await errorFromResponse(resp) };
          }
          const data = await resp.json();
          return { data, error: null };
        } catch (err) {
          return { data: null, error: { message: err.message, code: 'NETWORK', status: 0 } };
        }
      },

      storage: {
        from(bucket) {
          return storageBucket(bucket);
        },
      },

      /** Tidak dipakai aplikasi ini, tapi disediakan agar aman. */
      functions: {
        async invoke() {
          return { data: null, error: { message: 'Edge Functions tidak tersedia di backend ini', status: 404 } };
        },
      },

      channel() {
        return {
          on() { return this; },
          subscribe() { return this; },
          unsubscribe() {},
        };
      },

      removeChannel() {},
    };

    return client;
  }

  // ----------------------------------------------------------
  // Bootstrap: tukar kredensial konfirmasi email di URL
  // ----------------------------------------------------------

  async function bootstrap() {
    const hash = window.location.hash || '';
    const match = hash.match(/access_token_confirm=([^&]+)/);
    if (!match) return;

    const token = decodeURIComponent(match[1]);
    try {
      const resp = await fetch(`${baseUrl()}/auth/v1/confirm`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token }),
      });
      if (resp.ok) {
        const body = await resp.json();
        const session = {
          access_token: body.access_token,
          refresh_token: body.refresh_token,
          expires_in: body.expires_in || 3600,
          expires_at: Math.floor(Date.now() / 1000) + (body.expires_in || 3600),
          user: body.user,
        };
        writeSession(session);
        emit('SIGNED_IN', session);
      }
    } catch (err) {
      console.error('Konfirmasi email gagal:', err);
    } finally {
      // Bersihkan token dari URL
      const clean = hash.replace(/[#&]?access_token_confirm=[^&]+/, '');
      window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}${clean || '#/login'}`);
    }
  }

  window.supabase = {
    createClient: () => {
      bootstrap();
      return createClient();
    },
  };
})();
