// Backend NUBE (Supabase): auth, Postgres con RLS, Storage y Realtime.
// Misma API que LocalBackend. Requiere haber ejecutado supabase/schema.sql.
import { bus, state } from '../core/store.js';
import { uuid, excerpt, slugify } from '../core/utils.js';

export const SUPABASE_CDN = 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.118.0/+esm';

const PROFILE_COLS = 'id,username,display_name,avatar_url,avatar_emoji,verified';
const POST_BASE = `*,author:profiles!posts_author_fk(${PROFILE_COLS}),grp:groups!posts_group_fk(id,slug,name,emoji,color,is_private),project:projects!posts_project_fk(id,name,tagline,emoji,color,cover_url,hype_count,stage)`;
// Los posts reposteados/citados se cargan aparte (_attachRefs): así no dependemos de
// los auto-joins de PostgREST y la app sigue funcionando con el esquema v1.
const POST_SELECT = POST_BASE;

// Errores de un proyecto que todavía tiene el esquema v1 (sin historias, reposts, etc.).
const V2_SCHEMA_HINT = /chess_|donate_url|claim_admin|admin_set|admin_strike|app_admin|moderation|strikes|stories|story_views|repost_of|quote_of|repost_count|pinned_post_id|p_quote_of|'media' column of 'messages'|messages\.media|dm-media/i;
const v2SchemaError = () => {
  const e = new Error('Esta función es nueva: vuelve a ejecutar supabase/schema.sql en tu proyecto de Supabase (es seguro, no borra datos).');
  e.code = 'SCHEMA_V2';
  return e;
};
const PROJECT_SELECT = `*,owner:profiles!projects_owner_fk(${PROFILE_COLS})`;
const GROUP_SELECT = `*,owner:profiles!groups_owner_fk(${PROFILE_COLS})`;
const D = 24 * 3600e3;

const clean = (q) => String(q || '').replace(/[,()*%\\]/g, ' ').trim().slice(0, 80);
const like = (q) => `%${clean(q).replace(/_/g, '\\_')}%`;
const escapeLike = (s) => String(s || '').replace(/[\\%_]/g, (c) => '\\' + c);

export class SupabaseBackend {
  mode = 'cloud';

  constructor({ url, key, clientOptions = null, testUserId = null }) {
    this.url = url.replace(/\/+$/, '');
    this.key = key;
    this.clientOptions = clientOptions;
    this.testUserId = testUserId;
    this.sb = null;
    this.session = null;
    this.uid = null;
    this.profile = null;
    this.schemaReady = true;
    this.botReplyHook = null;
    this._channels = [];
  }

  get host() { try { return new URL(this.url).host; } catch { return this.url; } }
  get appUrl() { return location.origin + location.pathname; }
  get currentUser() { return this.profile; }

  on(event, cb) { return bus.on(event, cb); }

  // ---------------- infraestructura ----------------
  async init() {
    const { createClient } = await import(SUPABASE_CDN);
    this.sb = createClient(this.url, this.key, this.clientOptions || {
      auth: { flowType: 'pkce', persistSession: true, autoRefreshToken: true, detectSessionInUrl: true, storageKey: 'hype-auth' },
    });
    if (this.testUserId) {
      this.uid = this.testUserId;
      this.profile = await this._loadMyProfile();
    } else {
      const { data, error } = await this.sb.auth.getSession();
      if (error) console.warn('[supabase] getSession', error);
      await this._setSession(data?.session || null);
      this.sb.auth.onAuthStateChange((event, session) => {
        // No llamar a Supabase dentro del callback (puede bloquearse): diferimos.
        setTimeout(() => this._onAuthEvent(event, session), 0);
      });
    }
    this._subscribeRealtime();
    return this.currentUser;
  }

  async _onAuthEvent(event, session) {
    const prev = this.uid;
    if (event === 'TOKEN_REFRESHED') { this.session = session; return; }
    if (event === 'PASSWORD_RECOVERY') bus.emit('auth:recovery');
    if ((session?.user?.id || null) === prev && event !== 'USER_UPDATED') return;
    try { await this._setSession(session); } catch (err) { console.error(err); }
    this._subscribeRealtime();
    bus.emit('auth:change', this.currentUser);
  }

  async _setSession(session) {
    this.session = session;
    this.uid = session?.user?.id || null;
    this.profile = this.uid ? await this._loadMyProfile().catch((err) => { if (this._isSchemaError(err)) { this.schemaReady = false; return null; } throw err; }) : null;
  }

  _isSchemaError(err) {
    const code = err?.code || err?.cause?.code;
    return code === 'PGRST205' || code === '42P01' || code === 'PGRST202' || /does not exist|schema cache/i.test(err?.message || '');
  }

  _err(error) {
    if (!error) return new Error('Error desconocido');
    if (this._isSchemaError(error) && V2_SCHEMA_HINT.test(`${error.message || ''} ${error.details || ''} ${error.hint || ''}`)) return v2SchemaError();
    if (this._isSchemaError(error)) {
      this.schemaReady = false;
      const e = new Error('La base de datos no está configurada: ejecuta supabase/schema.sql en tu proyecto de Supabase.');
      e.code = 'SCHEMA';
      return e;
    }
    const map = {
      23505: 'Eso ya existe (dato duplicado)',
      42501: 'No tienes permiso para hacer esto',
      23503: 'El elemento relacionado ya no existe',
      23514: 'Algún dato no es válido',
      PGRST301: 'Tu sesión expiró. Vuelve a iniciar sesión',
    };
    const e = new Error(error.code === 'P0001' ? error.message : (map[error.code] || error.message || 'Error de Supabase'));
    e.code = error.code;
    return e;
  }

  async _q(promise) {
    const { data, error, count } = await promise;
    if (error) throw this._err(error);
    return count !== undefined && count !== null ? { data, count } : data;
  }

  _requireUser() { if (!this.uid) throw new Error('Inicia sesión para hacer esto'); return this.uid; }

  async _token() {
    if (this.clientOptions?.accessToken) return this.clientOptions.accessToken();
    const { data } = await this.sb.auth.getSession();
    return data?.session?.access_token || null;
  }

  async testConnection() {
    const { error } = await this.sb.from('profiles').select('id', { head: true, count: 'exact' }).limit(1);
    if (error) throw this._err(error);
    return true;
  }

  // ---------------- normalización ----------------
  _profileLite(r) {
    if (!r) return { id: null, username: 'eliminado', displayName: 'Usuario eliminado', avatarUrl: '', avatarEmoji: '' };
    return { id: r.id, username: r.username, displayName: r.display_name || r.username, avatarUrl: r.avatar_url || '', avatarEmoji: r.avatar_emoji || '', verified: !!r.verified };
  }

  _profile(r) {
    if (!r) return null;
    return {
      ...this._profileLite(r), bio: r.bio || '', bannerUrl: r.banner_url || '', links: r.links || [], interests: r.interests || [],
      dmPolicy: r.dm_policy || 'everyone', onboarded: !!r.onboarded, createdAt: r.created_at, pinnedPostId: r.pinned_post_id || null, donateUrl: r.donate_url || '',
      followers: r.followers_count || 0, following: r.following_count || 0, postsCount: r.posts_count || 0, hypeReceived: r.hype_received || 0,
      isAdmin: !!r.is_admin, banned: !!r.banned, strikes: r.strikes || 0,
    };
  }

  _post(r, v = {}, depth = 0) {
    if (!r) return null;
    const poll = r.poll ? {
      options: r.poll.options || [], multiple: !!r.poll.multiple, closesAt: r.poll.closes_at,
      counts: r.poll_counts || (r.poll.options || []).map(() => 0), voters: r.poll_voters || 0,
      myVotes: v.votes?.get(r.id) || [], closed: new Date(r.poll.closes_at).getTime() < Date.now(),
    } : null;
    const g = r.grp;
    const pr = r.project;
    return {
      id: r.id, kind: r.kind, authorId: r.author_id, author: this._profileLite(r.author), body: r.body || '', media: r.media || [], poll,
      groupId: r.group_id, group: g ? { id: g.id, slug: g.slug, name: g.name, emoji: g.emoji, color: g.color, isPrivate: g.is_private } : null,
      projectId: r.project_id, project: pr ? { id: pr.id, name: pr.name, tagline: pr.tagline, emoji: pr.emoji, color: pr.color, coverUrl: pr.cover_url || '', hypeCount: pr.hype_count, stage: pr.stage } : null,
      game: r.game, threadRootId: r.thread_root_id, threadIndex: r.thread_index, threadCount: r.thread_count,
      visibility: r.visibility, sensitive: r.sensitive, tags: r.tags || [], hypeCount: r.hype_count || 0, commentCount: r.comment_count || 0,
      hyped: v.hyped?.has(r.id) || false, bookmarked: v.bm?.has(r.id) || false, folderId: v.bm?.get(r.id) || null,
      createdAt: r.created_at, editedAt: r.edited_at,
      repostOf: r.repost_of || null, quoteOf: r.quote_of || null, repostCount: r.repost_count || 0, reposted: v.reposted?.has(r.id) || false,
      original: r.kind === 'repost' && depth === 0 && r.original ? this._post(r.original, v, 1) : null,
      quoted: r.quoted ? { id: r.quoted.id, kind: r.quoted.kind, body: r.quoted.body || '', media: (r.quoted.media || []).slice(0, 1), createdAt: r.quoted.created_at, author: this._profileLite(r.quoted.author) } : null,
    };
  }

  async _viewerState(rows) {
    const all = rows.flatMap((r) => (r.original ? [r, r.original] : [r]));
    const ids = [...new Set(all.map((r) => r.id))];
    const v = { hyped: new Set(), bm: new Map(), votes: new Map(), reposted: new Set() };
    if (!this.uid || !ids.length) return v;
    const pollIds = all.filter((r) => r.poll).map((r) => r.id);
    const [h, b, p, rp] = await Promise.all([
      this.sb.from('hypes').select('post_id').eq('user_id', this.uid).in('post_id', ids),
      this.sb.from('bookmarks').select('post_id,folder_id').eq('user_id', this.uid).in('post_id', ids),
      pollIds.length ? this.sb.from('poll_votes').select('post_id,option_index').eq('user_id', this.uid).in('post_id', pollIds) : Promise.resolve({ data: [] }),
      this._noReposts ? Promise.resolve({ data: [] }) : this.sb.from('posts').select('repost_of').eq('author_id', this.uid).eq('kind', 'repost').in('repost_of', ids),
    ]);
    if (rp.error && this._isSchemaError(rp.error)) this._noReposts = true; // esquema v1: no volver a preguntar
    (rp.data || []).forEach((x) => v.reposted.add(x.repost_of));
    (h.data || []).forEach((x) => v.hyped.add(x.post_id));
    (b.data || []).forEach((x) => v.bm.set(x.post_id, x.folder_id));
    (p.data || []).forEach((x) => { if (!v.votes.has(x.post_id)) v.votes.set(x.post_id, []); v.votes.get(x.post_id).push(x.option_index); });
    return v;
  }

  /** Posts por id (los que RLS no deja ver simplemente no vuelven). */
  async _postsByIds(ids) {
    const out = new Map();
    if (!ids.length) return out;
    const { data, error } = await this.sb.from('posts').select(POST_BASE).in('id', ids);
    if (error) { console.warn('[hype] posts relacionados', error.message); return out; }
    (data || []).forEach((r) => out.set(r.id, r));
    return out;
  }

  /** Añade r.original (reposts) y r.quoted (citas) con una o dos consultas extra. */
  async _attachRefs(rows) {
    const want = new Set();
    rows.forEach((r) => { if (r.kind === 'repost' && r.repost_of) want.add(r.repost_of); if (r.quote_of) want.add(r.quote_of); });
    if (!want.size) return;
    const found = await this._postsByIds([...want]);
    const more = new Set();
    rows.forEach((r) => { const o = r.kind === 'repost' ? found.get(r.repost_of) : null; if (o?.quote_of && !found.has(o.quote_of)) more.add(o.quote_of); });
    if (more.size) (await this._postsByIds([...more])).forEach((row, id) => found.set(id, row));
    const withQuote = (r) => { if (r.quote_of) r.quoted = found.get(r.quote_of) || null; return r; };
    rows.forEach((r) => {
      if (r.kind === 'repost') r.original = found.has(r.repost_of) ? withQuote({ ...found.get(r.repost_of) }) : null;
      withQuote(r);
    });
  }

  async _posts(rows) {
    await this._attachRefs(rows);
    const v = await this._viewerState(rows);
    return rows.map((r) => this._post(r, v));
  }

  _group(r, mine = null) {
    return {
      id: r.id, slug: r.slug, name: r.name, description: r.description || '', emoji: r.emoji, color: r.color, coverUrl: r.cover_url || '',
      isPrivate: r.is_private, tags: r.tags || [], ownerId: r.owner_id, owner: this._profileLite(r.owner), memberCount: r.member_count || 0,
      postCount: r.post_count || 0, createdAt: r.created_at, myRole: mine?.role || null, myStatus: mine?.status || null,
    };
  }

  _project(r, hyped = false) {
    return {
      id: r.id, ownerId: r.owner_id, owner: this._profileLite(r.owner), name: r.name, tagline: r.tagline || '', description: r.description || '',
      coverUrl: r.cover_url || '', emoji: r.emoji, color: r.color, demoUrl: r.demo_url || '', repoUrl: r.repo_url || '', tags: r.tags || [],
      stage: r.stage, hypeCount: r.hype_count || 0, commentCount: r.comment_count || 0, hyped, createdAt: r.created_at, updatedAt: r.updated_at,
    };
  }

  _comment(r) { return { id: r.id, postId: r.post_id, projectId: r.project_id, authorId: r.author_id, author: this._profileLite(r.author), body: r.body, createdAt: r.created_at }; }

  _notification(r) {
    return {
      id: r.id, type: r.type, actorId: r.actor_id, actor: r.actor ? this._profileLite(r.actor) : null, body: r.body || '', readAt: r.read_at, createdAt: r.created_at,
      postId: r.post_id, projectId: r.project_id, groupId: r.group_id,
      post: r.post ? { id: r.post.id, kind: r.post.kind, excerpt: excerpt(r.post.body, 120), video: (r.post.media || []).some((m) => m.type === 'video') } : null,
      project: r.project ? { id: r.project.id, name: r.project.name } : null,
      group: r.grp ? { id: r.grp.id, slug: r.grp.slug, name: r.grp.name } : null,
    };
  }

  _message(r) { return { id: r.id, conversationId: r.conversation_id, senderId: r.sender_id, body: r.body || '', media: r.media || null, createdAt: r.created_at }; }

  // ---------------- realtime ----------------
  _subscribeRealtime() {
    this._channels.forEach((c) => this.sb.removeChannel(c));
    this._channels = [];
    const live = this.sb.channel('hype-posts')
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'posts' }, async ({ new: row }) => {
        if (!row || row.thread_index !== 0 || row.author_id === this.uid) return;
        try { bus.emit('post:new', await this.getPost(row.id)); } catch { /* sin acceso */ }
      })
      .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'posts' }, ({ new: r }) => {
        if (!r) return;
        bus.emit('post:update', {
          id: r.id, hypeCount: r.hype_count, commentCount: r.comment_count, repostCount: r.repost_count, body: r.body, editedAt: r.edited_at,
          ...(r.poll ? { poll: { counts: r.poll_counts, voters: r.poll_voters } } : {}),
        });
      })
      .subscribe();
    this._channels.push(live);
    if (!this.uid) return;
    const mine = this.sb.channel(`hype-user-${this.uid}`)
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'notifications', filter: `user_id=eq.${this.uid}` }, async ({ new: row }) => {
        try {
          const data = await this._q(this.sb.from('notifications').select(this._notifSelect()).eq('id', row.id).single());
          bus.emit('notification', this._notification(data));
        } catch { /* ignore */ }
        this._emitUnread();
      })
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'messages' }, ({ new: row }) => {
        bus.emit('message', { conversationId: row.conversation_id, message: this._message(row) });
        this._emitUnread();
      })
      .subscribe();
    this._channels.push(mine);
    // Llamadas en un canal aparte: si la tabla «calls» aún no existe, no afecta al resto.
    const calls = this.sb.channel(`hype-calls-${this.uid}`)
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'calls', filter: `callee_id=eq.${this.uid}` }, async ({ new: row }) => {
        if (!row) return;
        const other = await this.getProfileById(row.caller_id).catch(() => null);
        bus.emit('call:incoming', { ...this._call(row), other });
      })
      .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'calls', filter: `callee_id=eq.${this.uid}` }, ({ new: row }) => { if (row) bus.emit('call:update', this._call(row)); })
      .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'calls', filter: `caller_id=eq.${this.uid}` }, ({ new: row }) => { if (row) bus.emit('call:update', this._call(row)); })
      .subscribe();
    this._channels.push(calls);
  }

  async _emitUnread() {
    try { bus.emit('unread:update', await this.unreadCounts()); } catch { /* ignore */ }
  }

  // ---------------- auth ----------------
  async signUp({ email, password, username, displayName }) {
    const { data, error } = await this.sb.auth.signUp({
      email, password,
      options: { data: { username: (username || '').toLowerCase(), display_name: displayName || '' }, emailRedirectTo: this.appUrl },
    });
    if (error) throw new Error(this._authMsg(error));
    return { needsConfirmation: !data.session };
  }

  async signIn({ email, password }) {
    const { error } = await this.sb.auth.signInWithPassword({ email, password });
    if (error) throw new Error(this._authMsg(error));
  }

  async signInWithOtp(email) {
    const { error } = await this.sb.auth.signInWithOtp({ email, options: { emailRedirectTo: this.appUrl } });
    if (error) throw new Error(this._authMsg(error));
  }

  async signInWithProvider(provider) {
    // select_account: Google muestra el selector de cuentas en vez de entrar
    // automáticamente con la cuenta que ya está abierta en el navegador.
    const queryParams = provider === 'google' ? { prompt: 'select_account' } : undefined;
    const { error } = await this.sb.auth.signInWithOAuth({ provider, options: { redirectTo: this.appUrl, ...(queryParams ? { queryParams } : {}) } });
    if (error) throw new Error(this._authMsg(error));
  }

  async resetPassword(email) {
    const { error } = await this.sb.auth.resetPasswordForEmail(email, { redirectTo: this.appUrl });
    if (error) throw new Error(this._authMsg(error));
  }

  async updatePassword(password) {
    const { error } = await this.sb.auth.updateUser({ password });
    if (error) throw new Error(this._authMsg(error));
  }

  async signOut() { await this.sb.auth.signOut(); this.profile = null; this.uid = null; }

  async deleteAccount() {
    await this._q(this.sb.rpc('delete_my_account'));
    await this.sb.auth.signOut().catch(() => {});
    this.profile = null; this.uid = null;
  }

  _authMsg(error) {
    const m = error?.message || '';
    if (/Invalid login credentials/i.test(m)) return 'Correo o contraseña incorrectos';
    if (/Email not confirmed/i.test(m)) return 'Confirma tu correo antes de entrar (revisa tu bandeja)';
    if (/already registered|already been registered/i.test(m)) return 'Ese correo ya tiene cuenta. Inicia sesión';
    if (/Password should be/i.test(m)) return 'La contraseña debe tener al menos 6 caracteres';
    if (/rate limit|too many/i.test(m)) return 'Demasiados intentos. Espera un momento';
    if (/provider is not enabled|Unsupported provider/i.test(m)) return 'Ese proveedor no está activado en Supabase (Authentication → Providers)';
    return m || 'Error de autenticación';
  }

  async _loadMyProfile() {
    let data = await this._q(this.sb.from('profiles').select('*').eq('id', this.uid).maybeSingle());
    if (!data) data = await this._q(this.sb.rpc('ensure_profile'));
    return this._profile(data);
  }

  async isUsernameAvailable(name) {
    if (!/^[a-zA-Z0-9_.]{3,24}$/.test(name || '')) return false;
    const rows = await this._q(this.sb.from('profiles').select('id').ilike('username', escapeLike(name)).limit(1));
    return !rows.length || rows[0].id === this.uid;
  }

  async updateProfile(patch) {
    this._requireUser();
    const row = {};
    if (patch.avatarFile) row.avatar_url = await this.uploadMedia(patch.avatarFile, { folder: 'avatars' });
    if (patch.bannerFile) row.banner_url = await this.uploadMedia(patch.bannerFile, { folder: 'banners' });
    const map = { username: 'username', displayName: 'display_name', bio: 'bio', avatarUrl: 'avatar_url', avatarEmoji: 'avatar_emoji', bannerUrl: 'banner_url', links: 'links', interests: 'interests', dmPolicy: 'dm_policy', onboarded: 'onboarded', pinnedPostId: 'pinned_post_id', donateUrl: 'donate_url' };
    for (const [k, col] of Object.entries(map)) if (patch[k] !== undefined) row[col] = k === 'username' ? String(patch[k]).toLowerCase() : patch[k];
    const data = await this._q(this.sb.from('profiles').update(row).eq('id', this.uid).select('*').single());
    this.profile = this._profile(data);
    bus.emit('profile:update', this.profile);
    return this.profile;
  }

  async completeOnboarding(data) { return this.updateProfile({ ...data, onboarded: true }); }

  async exportData() {
    const uid = this._requireUser();
    const [posts, comments, bookmarks, folders, projects, scores] = await Promise.all([
      this._q(this.sb.from('posts').select('*').eq('author_id', uid)),
      this._q(this.sb.from('comments').select('*').eq('author_id', uid)),
      this._q(this.sb.from('bookmarks').select('*')),
      this._q(this.sb.from('bookmark_folders').select('*')),
      this._q(this.sb.from('projects').select('*').eq('owner_id', uid)),
      this._q(this.sb.from('game_scores').select('*').eq('user_id', uid)),
    ]);
    return { exportedAt: new Date().toISOString(), mode: 'cloud', project: this.host, profile: this.profile, posts, comments, bookmarks, folders, projects, scores };
  }

  // ---------------- perfiles ----------------
  async _relation(id) {
    if (!this.uid || id === this.uid) return { isFollowing: false, followsYou: false };
    const rows = await this._q(this.sb.from('follows').select('follower_id,following_id').or(`and(follower_id.eq.${this.uid},following_id.eq.${id}),and(follower_id.eq.${id},following_id.eq.${this.uid})`));
    return { isFollowing: rows.some((r) => r.follower_id === this.uid), followsYou: rows.some((r) => r.follower_id === id) };
  }

  async getProfile(username) {
    const rows = await this._q(this.sb.from('profiles').select('*').ilike('username', escapeLike(username)).limit(1));
    if (!rows.length) throw new Error('Usuario no encontrado');
    const p = this._profile(rows[0]);
    return { ...p, ...(await this._relation(p.id)), isMe: p.id === this.uid };
  }

  async getProfileById(id) {
    const r = await this._q(this.sb.from('profiles').select('*').eq('id', id).maybeSingle());
    if (!r) return null;
    const p = this._profile(r);
    return { ...p, ...(await this._relation(id)), isMe: id === this.uid };
  }

  async searchProfiles(q = '', limit = 20) {
    let query = this.sb.from('profiles').select('*').order('followers_count', { ascending: false }).limit(limit);
    if (clean(q)) query = query.or(`username.ilike.${like(q)},display_name.ilike.${like(q)}`);
    return (await this._q(query)).map((r) => this._profile(r));
  }

  async _followingIds() {
    if (!this.uid) return [];
    return (await this._q(this.sb.from('follows').select('following_id').eq('follower_id', this.uid).limit(1000))).map((r) => r.following_id);
  }

  async suggestedProfiles(limit = 4) {
    const exclude = [...(await this._followingIds()), this.uid].filter(Boolean);
    let q = this.sb.from('profiles').select('*').order('followers_count', { ascending: false }).limit(limit);
    if (exclude.length) q = q.not('id', 'in', `(${exclude.join(',')})`);
    return (await this._q(q)).map((r) => this._profile(r));
  }

  async follow(userId) {
    const uid = this._requireUser();
    const { error } = await this.sb.from('follows').insert({ follower_id: uid, following_id: userId });
    if (error && error.code !== '23505') throw this._err(error);
  }

  async unfollow(userId) {
    const uid = this._requireUser();
    await this._q(this.sb.from('follows').delete().eq('follower_id', uid).eq('following_id', userId));
  }

  async listFollowers(userId) {
    const rows = await this._q(this.sb.from('follows').select(`p:profiles!follows_follower_fk(*)`).eq('following_id', userId).order('created_at', { ascending: false }).limit(200));
    return rows.map((r) => this._profile(r.p)).filter(Boolean);
  }

  async listFollowing(userId) {
    const rows = await this._q(this.sb.from('follows').select(`p:profiles!follows_following_fk(*)`).eq('follower_id', userId).order('created_at', { ascending: false }).limit(200));
    return rows.map((r) => this._profile(r.p)).filter(Boolean);
  }

  // ---------------- media ----------------
  async uploadMedia(file, { onProgress, folder = 'posts' } = {}) {
    const uid = this._requireUser();
    const token = await this._token();
    const extFromType = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif', 'image/avif': 'avif', 'video/mp4': 'mp4', 'video/webm': 'webm', 'video/quicktime': 'mov' };
    const ext = extFromType[file.type] || (file.name?.split('.').pop() || 'bin').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 5);
    const path = `${uid}/${folder}/${Date.now()}-${uuid().slice(0, 8)}.${ext}`;
    await new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('POST', `${this.url}/storage/v1/object/media/${path}`);
      xhr.setRequestHeader('Authorization', `Bearer ${token}`);
      xhr.setRequestHeader('apikey', this.key);
      xhr.setRequestHeader('x-upsert', 'false');
      xhr.setRequestHeader('cache-control', 'max-age=31536000');
      xhr.setRequestHeader('Content-Type', file.type || 'application/octet-stream');
      xhr.upload.onprogress = (e) => { if (e.lengthComputable) onProgress?.(e.loaded / e.total); };
      xhr.onload = () => {
        if (xhr.status >= 200 && xhr.status < 300) { onProgress?.(1); resolve(); return; }
        let msg = `Error ${xhr.status} al subir el archivo`;
        try { const j = JSON.parse(xhr.responseText); msg = j.message || j.error || msg; } catch { /* texto */ }
        if (xhr.status === 413 || /exceeded|too large/i.test(msg)) msg = 'El archivo supera el tamaño máximo permitido (50 MB por defecto en Supabase)';
        if (/bucket not found/i.test(msg)) msg = 'Falta el bucket "media": ejecuta supabase/schema.sql';
        reject(new Error(msg));
      };
      xhr.onerror = () => reject(new Error('Error de red al subir el archivo'));
      xhr.send(file);
    });
    return this.sb.storage.from('media').getPublicUrl(path).data.publicUrl;
  }

  async _uploadParts(parts, onProgress) {
    const out = [];
    for (const part of parts) {
      const media = [];
      for (const m of part.media || []) {
        let url = m.url || '';
        let poster = typeof m.poster === 'string' ? m.poster : '';
        if (m.file) url = await this.uploadMedia(m.file, { folder: m.type === 'video' ? 'videos' : 'images', onProgress: (p) => onProgress?.(m, p) });
        if (m.poster instanceof Blob) poster = await this.uploadMedia(m.poster, { folder: 'posters' });
        media.push({ type: m.type, url, poster, alt: m.alt || '', filter: m.filter || 'none', width: m.width || 0, height: m.height || 0, duration: m.duration || 0, ...(m.clipOf ? { clipOf: m.clipOf, clipStart: Number(m.clipStart) || 0, clipEnd: Number(m.clipEnd) || 0 } : {}) });
      }
      const poll = part.poll ? { options: part.poll.options, multiple: !!part.poll.multiple, closes_at: new Date(Date.now() + (part.poll.durationHours || 24) * 3600e3).toISOString() } : null;
      out.push({ body: (part.body || '').trim(), media, poll });
    }
    return out;
  }

  // ---------------- posts ----------------
  _applyFilters(q, { kind, period, tag, q: text, groupId, authorId } = {}) {
    const has = (type) => q.filter('media', 'cs', JSON.stringify([{ type }]));
    switch (kind) {
      case 'image': q = has('image'); break;
      case 'video': q = has('video'); break;
      case 'gif': q = has('gif'); break;
      case 'poll': q = q.not('poll', 'is', null); break;
      case 'thread': q = q.gt('thread_count', 1); break;
      case 'project': q = q.eq('kind', 'project'); break;
      case 'game': q = q.eq('kind', 'game'); break;
      case 'code': q = q.like('body', '%```%'); break;
      case 'text': q = q.eq('media', '[]').is('poll', null).eq('kind', 'post'); break;
      default: break;
    }
    if (period && period !== 'all') {
      const ms = { day: D, week: 7 * D, month: 30 * D }[period];
      if (ms) q = q.gte('created_at', new Date(Date.now() - ms).toISOString());
    }
    if (tag) q = q.contains('tags', [String(tag).toLowerCase()]);
    if (clean(text)) q = q.ilike('body', like(text));
    if (groupId) q = q.eq('group_id', groupId);
    if (authorId) q = q.eq('author_id', authorId);
    return q;
  }

  async feed({ tab = 'foryou', offset = 0, limit = 10, ...filters } = {}) {
    const build = (orderHot) => {
      let q = this.sb.from('posts').select(POST_SELECT).eq('thread_index', 0);
      q = tab === 'foryou' || tab === 'top' || filters.q || filters.tag ? q.not('kind', 'in', '(short,repost)') : q.neq('kind', 'short');
      q = this._applyFilters(q, filters);
      if (tab === 'recent' || tab === 'following' || !orderHot) q = q.order('created_at', { ascending: false });
      else if (tab === 'top') q = q.order('hype_count', { ascending: false }).order('created_at', { ascending: false });
      else q = q.order('post_hot_score', { ascending: false });
      return q.range(offset, offset + limit);
    };
    let q = build(true);
    if (tab === 'following') {
      const ids = [...(await this._followingIds()), this.uid].filter(Boolean);
      if (!ids.length) return { items: [], hasMore: false };
      q = q.in('author_id', ids);
    }
    let { data, error } = await q;
    if (error && /post_hot_score/.test(error.message || '')) ({ data, error } = await build(false));
    if (error) throw this._err(error);
    const items = await this._posts(data.slice(0, limit));
    return { items, hasMore: data.length > limit };
  }

  async shorts({ offset = 0, limit = 6, authorId = null } = {}) {
    let q = this.sb.from('posts').select(POST_SELECT).eq('kind', 'short');
    if (authorId) q = q.eq('author_id', authorId).order('created_at', { ascending: false });
    else q = q.order('post_hot_score', { ascending: false });
    let { data, error } = await q.range(offset, offset + limit);
    if (error && /post_hot_score/.test(error.message || '')) ({ data, error } = await this.sb.from('posts').select(POST_SELECT).eq('kind', 'short').order('created_at', { ascending: false }).range(offset, offset + limit));
    if (error) throw this._err(error);
    return { items: await this._posts(data.slice(0, limit)), hasMore: data.length > limit };
  }

  async getPost(id) {
    const row = await this._q(this.sb.from('posts').select(POST_SELECT).eq('id', id).maybeSingle());
    if (!row) throw new Error('Este post no existe o no tienes acceso');
    return (await this._posts([row]))[0];
  }

  async getThread(rootId) {
    const rows = await this._q(this.sb.from('posts').select(POST_SELECT).eq('thread_root_id', rootId).order('thread_index'));
    return this._posts(rows);
  }

  async createPost({ parts, kind = 'post', visibility = 'public', groupId = null, sensitive = false, projectId = null, game = null, quoteOf = null }, { onProgress } = {}) {
    this._requireUser();
    const uploaded = await this._uploadParts(parts || [], onProgress);
    const prepared = uploaded.filter((p, i) => p.body || p.media.length || p.poll || (i === 0 && (game || projectId)));
    if (!prepared.length) throw new Error('El post está vacío');
    const rootId = await this._q(this.sb.rpc('create_post', {
      p_parts: prepared, p_kind: kind, p_visibility: visibility, p_group_id: groupId, p_sensitive: sensitive, p_project_id: projectId, p_game: game,
      ...(quoteOf ? { p_quote_of: quoteOf } : {}),
    }));
    const post = await this.getPost(rootId);
    return post;
  }

  async updatePost(id, { body }) {
    await this._q(this.sb.from('posts').update({ body: String(body || '').trim() }).eq('id', id));
    const post = await this.getPost(id);
    bus.emit('post:update', post);
    return post;
  }

  async deletePost(id) {
    await this._q(this.sb.from('posts').delete().eq('id', id));
    bus.emit('post:delete', { id });
  }

  async _hypeCount(id) {
    const r = await this._q(this.sb.from('posts').select('hype_count').eq('id', id).maybeSingle());
    return r?.hype_count || 0;
  }

  async hypePost(id) {
    const uid = this._requireUser();
    const { error } = await this.sb.from('hypes').insert({ user_id: uid, post_id: id });
    if (error && error.code !== '23505') throw this._err(error);
    return { hypeCount: await this._hypeCount(id), hyped: true };
  }

  async unhypePost(id) {
    const uid = this._requireUser();
    await this._q(this.sb.from('hypes').delete().eq('user_id', uid).eq('post_id', id));
    return { hypeCount: await this._hypeCount(id), hyped: false };
  }

  async votePoll(id, optionIndexes) {
    this._requireUser();
    const res = await this._q(this.sb.rpc('vote_poll', { p_post_id: id, p_options: optionIndexes }));
    const post = await this.getPost(id);
    return { ...post.poll, counts: res.counts, voters: res.voters, myVotes: res.my_votes };
  }

  async listComments(postId) {
    const rows = await this._q(this.sb.from('comments').select(`*,author:profiles!comments_author_fk(${PROFILE_COLS})`).eq('post_id', postId).order('created_at').limit(300));
    return rows.map((r) => this._comment(r));
  }

  async addComment(postId, body) {
    const uid = this._requireUser();
    const row = await this._q(this.sb.from('comments').insert({ post_id: postId, author_id: uid, body: String(body).trim().slice(0, 2000) }).select(`*,author:profiles!comments_author_fk(${PROFILE_COLS})`).single());
    return this._comment(row);
  }

  async deleteComment(id) { await this._q(this.sb.from('comments').delete().eq('id', id)); }

  async hypedPosts(userId, { offset = 0, limit = 10 } = {}) {
    const rows = await this._q(this.sb.from('hypes').select(`created_at,post:posts(${POST_SELECT})`).eq('user_id', userId).order('created_at', { ascending: false }).range(offset, offset + limit));
    const posts = rows.slice(0, limit).map((r) => r.post).filter(Boolean);
    return { items: await this._posts(posts), hasMore: rows.length > limit };
  }

  async trendingTags(limit = 8) {
    const rows = await this._q(this.sb.rpc('trending_tags', { p_limit: limit, p_days: 7 }));
    return rows.map((r) => ({ tag: r.tag, count: Number(r.uses) }));
  }

  // ---------------- marcadores ----------------
  async listFolders() {
    this._requireUser();
    const [folders, marks] = await Promise.all([
      this._q(this.sb.from('bookmark_folders').select('*').order('created_at')),
      this._q(this.sb.from('bookmarks').select('folder_id').limit(5000)),
    ]);
    const counts = new Map();
    marks.forEach((m) => counts.set(m.folder_id || 'none', (counts.get(m.folder_id || 'none') || 0) + 1));
    return {
      total: marks.length, unfiled: counts.get('none') || 0,
      folders: folders.map((f) => ({ id: f.id, name: f.name, emoji: f.emoji, createdAt: f.created_at, count: counts.get(f.id) || 0 })),
    };
  }

  async createFolder({ name, emoji = '📁' }) {
    const uid = this._requireUser();
    const n = String(name || '').trim().slice(0, 40);
    if (!n) throw new Error('Ponle un nombre a la carpeta');
    const { data, error } = await this.sb.from('bookmark_folders').insert({ user_id: uid, name: n, emoji }).select('*').single();
    if (error?.code === '23505') throw new Error('Ya tienes una carpeta con ese nombre');
    if (error) throw this._err(error);
    return { id: data.id, name: data.name, emoji: data.emoji, createdAt: data.created_at, count: 0 };
  }

  async updateFolder(id, patch) {
    const row = {};
    if (patch.name !== undefined) row.name = String(patch.name).trim().slice(0, 40);
    if (patch.emoji) row.emoji = patch.emoji;
    const data = await this._q(this.sb.from('bookmark_folders').update(row).eq('id', id).select('*').single());
    return { id: data.id, name: data.name, emoji: data.emoji };
  }

  async deleteFolder(id) { await this._q(this.sb.from('bookmark_folders').delete().eq('id', id)); }

  async listBookmarks({ folderId = 'all', offset = 0, limit = 20 } = {}) {
    this._requireUser();
    let q = this.sb.from('bookmarks').select(`created_at,folder_id,post:posts(${POST_SELECT})`).order('created_at', { ascending: false }).range(offset, offset + limit);
    if (folderId === 'none') q = q.is('folder_id', null);
    else if (folderId !== 'all') q = q.eq('folder_id', folderId);
    const rows = await this._q(q);
    const posts = rows.slice(0, limit).map((r) => r.post).filter(Boolean);
    return { items: await this._posts(posts), hasMore: rows.length > limit };
  }

  async saveBookmark(postId, folderId = null) {
    const uid = this._requireUser();
    await this._q(this.sb.from('bookmarks').upsert({ user_id: uid, post_id: postId, folder_id: folderId }, { onConflict: 'user_id,post_id' }));
    return { bookmarked: true, folderId };
  }

  async removeBookmark(postId) {
    const uid = this._requireUser();
    await this._q(this.sb.from('bookmarks').delete().eq('user_id', uid).eq('post_id', postId));
    return { bookmarked: false, folderId: null };
  }

  // ---------------- grupos ----------------
  async _myMemberships(ids) {
    if (!this.uid) return new Map();
    let q = this.sb.from('group_members').select('group_id,role,status').eq('user_id', this.uid);
    if (ids) q = q.in('group_id', ids);
    return new Map((await this._q(q)).map((m) => [m.group_id, m]));
  }

  async listGroups({ q = '', mine = false, offset = 0, limit = 30 } = {}) {
    let query = this.sb.from('groups').select(GROUP_SELECT).order('member_count', { ascending: false }).range(offset, offset + limit);
    if (mine) {
      const memberships = await this._myMemberships();
      if (!memberships.size) return { items: [], hasMore: false };
      query = query.in('id', [...memberships.keys()]);
    }
    if (clean(q)) query = query.or(`name.ilike.${like(q)},description.ilike.${like(q)}`);
    const rows = await this._q(query);
    const mineMap = await this._myMemberships(rows.map((r) => r.id));
    return { items: rows.slice(0, limit).map((r) => this._group(r, mineMap.get(r.id))), hasMore: rows.length > limit };
  }

  async getGroup(slug) {
    const isId = /^[0-9a-f-]{36}$/i.test(slug);
    const row = await this._q(this.sb.from('groups').select(GROUP_SELECT).eq(isId ? 'id' : 'slug', slug).maybeSingle());
    if (!row) throw new Error('Grupo no encontrado');
    const mine = await this._myMemberships([row.id]);
    return this._group(row, mine.get(row.id));
  }

  async createGroup({ name, description = '', emoji = '👥', color = ['#8b5cf6', '#ec4899'], isPrivate = false, tags = [] }) {
    const uid = this._requireUser();
    const n = String(name || '').trim();
    if (n.length < 3) throw new Error('El nombre debe tener al menos 3 caracteres');
    let base = slugify(n) || 'grupo';
    if (base.length < 3) base = `${base}-grupo`;
    for (let attempt = 0; attempt < 4; attempt++) {
      const slug = attempt === 0 ? base : `${base.slice(0, 40)}-${Math.floor(Math.random() * 9000 + 1000)}`;
      const { data, error } = await this.sb.from('groups').insert({ slug, name: n.slice(0, 60), description: description.slice(0, 500), emoji, color, is_private: isPrivate, tags, owner_id: uid }).select(GROUP_SELECT).single();
      if (!error) return this._group(data, { role: 'owner', status: 'active' });
      if (error.code !== '23505') throw this._err(error);
    }
    throw new Error('No se pudo crear el grupo, prueba otro nombre');
  }

  async updateGroup(id, patch) {
    const row = {};
    const map = { name: 'name', description: 'description', emoji: 'emoji', color: 'color', isPrivate: 'is_private', tags: 'tags', coverUrl: 'cover_url' };
    for (const [k, col] of Object.entries(map)) if (patch[k] !== undefined) row[col] = patch[k];
    await this._q(this.sb.from('groups').update(row).eq('id', id));
    return this.getGroup(id);
  }

  async deleteGroup(id) { await this._q(this.sb.from('groups').delete().eq('id', id)); }

  async joinGroup(id) {
    const uid = this._requireUser();
    const g = await this._q(this.sb.from('groups').select('is_private').eq('id', id).single());
    const { error } = await this.sb.from('group_members').insert({ group_id: id, user_id: uid, role: 'member', status: g.is_private ? 'pending' : 'active' });
    if (error && error.code !== '23505') throw this._err(error);
    return this.getGroup(id);
  }

  async leaveGroup(id) {
    const uid = this._requireUser();
    const mine = await this._myMemberships([id]);
    if (mine.get(id)?.role === 'owner') throw new Error('Eres el creador: borra el grupo o transfiere la propiedad');
    await this._q(this.sb.from('group_members').delete().eq('group_id', id).eq('user_id', uid));
    return this.getGroup(id);
  }

  async groupMembers(id, { status = 'active' } = {}) {
    const rows = await this._q(this.sb.from('group_members').select(`role,status,created_at,user:profiles!group_members_user_fk(${PROFILE_COLS})`).eq('group_id', id).eq('status', status).order('created_at').limit(300));
    return rows.map((r) => ({ user: this._profileLite(r.user), role: r.role, status: r.status, createdAt: r.created_at }));
  }

  async approveMember(groupId, userId) { await this._q(this.sb.from('group_members').update({ status: 'active' }).eq('group_id', groupId).eq('user_id', userId)); }
  async removeMember(groupId, userId) { await this._q(this.sb.from('group_members').delete().eq('group_id', groupId).eq('user_id', userId)); }

  // ---------------- proyectos ----------------
  async _projectsHyped(ids) {
    if (!this.uid || !ids.length) return new Set();
    return new Set((await this._q(this.sb.from('project_hypes').select('project_id').eq('user_id', this.uid).in('project_id', ids))).map((r) => r.project_id));
  }

  async listProjects({ sort = 'hot', tag = '', q = '', ownerId = null, offset = 0, limit = 20 } = {}) {
    const build = (hot) => {
      let query = this.sb.from('projects').select(PROJECT_SELECT);
      if (ownerId) query = query.eq('owner_id', ownerId);
      if (tag) query = query.contains('tags', [tag]);
      if (clean(q)) query = query.or(`name.ilike.${like(q)},tagline.ilike.${like(q)}`);
      if (sort === 'new' || !hot) query = query.order('created_at', { ascending: false });
      else if (sort === 'top') query = query.order('hype_count', { ascending: false });
      else query = query.order('project_hot_score', { ascending: false });
      return query.range(offset, offset + limit);
    };
    let { data, error } = await build(true);
    if (error && /project_hot_score/.test(error.message || '')) ({ data, error } = await build(false));
    if (error) throw this._err(error);
    const hyped = await this._projectsHyped(data.map((r) => r.id));
    return { items: data.slice(0, limit).map((r) => this._project(r, hyped.has(r.id))), hasMore: data.length > limit };
  }

  async getProject(id) {
    const row = await this._q(this.sb.from('projects').select(PROJECT_SELECT).eq('id', id).maybeSingle());
    if (!row) throw new Error('Proyecto no encontrado');
    const hyped = await this._projectsHyped([id]);
    return this._project(row, hyped.has(id));
  }

  _projectRow(data) {
    const map = { name: 'name', tagline: 'tagline', description: 'description', coverUrl: 'cover_url', emoji: 'emoji', color: 'color', demoUrl: 'demo_url', repoUrl: 'repo_url', tags: 'tags', stage: 'stage' };
    const row = {};
    for (const [k, col] of Object.entries(map)) if (data[k] !== undefined) row[col] = data[k] === '' && (k === 'demoUrl' || k === 'repoUrl' || k === 'coverUrl') ? null : data[k];
    return row;
  }

  async createProject(data) {
    const uid = this._requireUser();
    if (data.coverFile) data.coverUrl = await this.uploadMedia(data.coverFile, { folder: 'projects' });
    const row = await this._q(this.sb.from('projects').insert({ ...this._projectRow(data), owner_id: uid }).select(PROJECT_SELECT).single());
    return this._project(row);
  }

  async updateProject(id, data) {
    if (data.coverFile) data.coverUrl = await this.uploadMedia(data.coverFile, { folder: 'projects' });
    await this._q(this.sb.from('projects').update(this._projectRow(data)).eq('id', id));
    return this.getProject(id);
  }

  async deleteProject(id) { await this._q(this.sb.from('projects').delete().eq('id', id)); }

  async _projectHypeCount(id) {
    const r = await this._q(this.sb.from('projects').select('hype_count').eq('id', id).maybeSingle());
    return r?.hype_count || 0;
  }

  async hypeProject(id) {
    const uid = this._requireUser();
    const { error } = await this.sb.from('project_hypes').insert({ user_id: uid, project_id: id });
    if (error && error.code !== '23505') throw this._err(error);
    return { hypeCount: await this._projectHypeCount(id), hyped: true };
  }

  async unhypeProject(id) {
    const uid = this._requireUser();
    await this._q(this.sb.from('project_hypes').delete().eq('user_id', uid).eq('project_id', id));
    return { hypeCount: await this._projectHypeCount(id), hyped: false };
  }

  async listProjectComments(id) {
    const rows = await this._q(this.sb.from('comments').select(`*,author:profiles!comments_author_fk(${PROFILE_COLS})`).eq('project_id', id).order('created_at').limit(300));
    return rows.map((r) => this._comment(r));
  }

  async addProjectComment(id, body) {
    const uid = this._requireUser();
    const row = await this._q(this.sb.from('comments').insert({ project_id: id, author_id: uid, body: String(body).trim().slice(0, 2000) }).select(`*,author:profiles!comments_author_fk(${PROFILE_COLS})`).single());
    return this._comment(row);
  }

  // ---------------- juegos ----------------
  async submitScore(gameId, score) {
    const uid = this._requireUser();
    const prev = await this._q(this.sb.from('game_scores').select('score').eq('user_id', uid).eq('game_id', gameId).order('score', { ascending: false }).limit(1));
    await this._q(this.sb.from('game_scores').insert({ user_id: uid, game_id: gameId, score: Math.round(score) }));
    const best = prev[0]?.score || 0;
    return { best: Math.max(best, score), isRecord: score > best };
  }

  async leaderboard(gameId, limit = 10) {
    const rows = await this._q(this.sb.rpc('game_leaderboard', { p_game_id: gameId, p_limit: limit }));
    return rows.map((r) => ({ user: this._profileLite({ id: r.user_id, username: r.username, display_name: r.display_name, avatar_url: r.avatar_url, avatar_emoji: r.avatar_emoji }), score: r.best, achievedAt: r.achieved_at }));
  }

  async userBestScores(userId) {
    const rows = await this._q(this.sb.from('game_scores').select('game_id,score').eq('user_id', userId).order('score', { ascending: false }).limit(500));
    const out = {};
    rows.forEach((r) => { out[r.game_id] = Math.max(out[r.game_id] || 0, r.score); });
    return out;
  }

  async myBestScores() { return this.uid ? this.userBestScores(this.uid) : {}; }

  // ---------------- notificaciones ----------------
  _notifSelect() {
    return `*,actor:profiles!notifications_actor_fk(${PROFILE_COLS}),post:posts(id,kind,body,media),project:projects(id,name),grp:groups(id,slug,name)`;
  }

  async listNotifications({ offset = 0, limit = 30, type = 'all' } = {}) {
    const uid = this._requireUser();
    let q = this.sb.from('notifications').select(this._notifSelect()).eq('user_id', uid).order('created_at', { ascending: false }).range(offset, offset + limit);
    if (type === 'mentions') q = q.in('type', ['mention', 'comment', 'project_comment']);
    if (type === 'hype') q = q.in('type', ['hype', 'project_hype']);
    if (type === 'following') q = q.in('type', ['new_post', 'new_story']);
    const rows = await this._q(q);
    const prefs = state.settings.notify || {};
    const kindOf = (t) => (t.startsWith('project') ? 'project' : t.startsWith('group') ? 'group' : t === 'quote' ? 'repost' : t.startsWith('new_') ? 'following' : t === 'unfollow' ? 'follow' : t);
    const items = rows.slice(0, limit).map((r) => this._notification(r)).filter((n) => prefs[kindOf(n.type)] !== false);
    return { items, hasMore: rows.length > limit };
  }

  async unreadCounts() {
    if (!this.uid) return { notifications: 0, messages: 0 };
    const [n, convs] = await Promise.all([
      this.sb.from('notifications').select('id', { count: 'exact', head: true }).eq('user_id', this.uid).is('read_at', null),
      this.sb.rpc('my_conversations'),
    ]);
    return { notifications: n.count || 0, messages: (convs.data || []).filter((c) => c.unread).length };
  }

  async markNotificationsRead() {
    const uid = this._requireUser();
    await this._q(this.sb.from('notifications').update({ read_at: new Date().toISOString() }).eq('user_id', uid).is('read_at', null));
    this._emitUnread();
  }

  // ---------------- mensajes ----------------
  _conversation(r) {
    return {
      id: r.id, lastMessage: r.last_message || '', lastMessageAt: r.last_message_at, unread: !!r.unread,
      other: this._profileLite({ id: r.other_id, username: r.other_username, display_name: r.other_display_name, avatar_url: r.other_avatar_url, avatar_emoji: r.other_avatar_emoji }),
    };
  }

  async listConversations() {
    this._requireUser();
    return (await this._q(this.sb.rpc('my_conversations'))).map((r) => this._conversation(r));
  }

  async openConversation(userId) {
    this._requireUser();
    return this._q(this.sb.rpc('get_or_create_dm', { p_other: userId }));
  }

  async getConversation(id) {
    const c = (await this.listConversations()).find((x) => x.id === id);
    if (!c) throw new Error('Conversación no encontrada');
    return c;
  }

  async listMessages(conversationId) {
    const rows = await this._q(this.sb.from('messages').select('*').eq('conversation_id', conversationId).order('created_at', { ascending: false }).limit(200));
    return rows.reverse().map((r) => this._message(r));
  }

  async sendMessage(conversationId, body, media = null) {
    const uid = this._requireUser();
    const text = String(body || '').trim().slice(0, 4000);
    if (!text && !media) throw new Error('Mensaje vacío');
    const row = await this._q(this.sb.from('messages').insert({ conversation_id: conversationId, sender_id: uid, body: text, ...(media ? { media } : {}) }).select('*').single());
    return this._message(row);
  }

  /** Sube una nota de voz o foto al bucket PRIVADO dm-media (<conversation_id>/<archivo>). */
  async uploadDmMedia(conversationId, blob, { onProgress } = {}) {
    const uid = this._requireUser();
    const token = await this._token();
    const type = (blob.type || 'application/octet-stream').split(';')[0];
    const ext = ({ 'audio/webm': 'webm', 'audio/ogg': 'ogg', 'audio/mp4': 'm4a', 'audio/mpeg': 'mp3', 'audio/wav': 'wav', 'audio/aac': 'aac', 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif' })[type] || 'bin';
    const path = `${conversationId}/${uid}-${Date.now()}-${uuid().slice(0, 6)}.${ext}`;
    await new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('POST', `${this.url}/storage/v1/object/dm-media/${path}`);
      xhr.setRequestHeader('Authorization', `Bearer ${token}`);
      xhr.setRequestHeader('apikey', this.key);
      xhr.setRequestHeader('x-upsert', 'false');
      xhr.setRequestHeader('Content-Type', type);
      xhr.upload.onprogress = (e) => { if (e.lengthComputable) onProgress?.(e.loaded / e.total); };
      xhr.onload = () => {
        if (xhr.status >= 200 && xhr.status < 300) { resolve(); return; }
        let msg = `Error ${xhr.status} al subir el archivo`;
        try { const j = JSON.parse(xhr.responseText); msg = j.message || j.error || msg; } catch { /* texto */ }
        if (/bucket not found/i.test(msg)) msg = 'Falta el bucket privado «dm-media»: vuelve a ejecutar supabase/schema.sql';
        reject(new Error(msg));
      };
      xhr.onerror = () => reject(new Error('Error de red al subir el archivo'));
      xhr.send(blob);
    });
    return { path };
  }

  /** Enlaces firmados (1 h) para adjuntos privados de mensajes. */
  async resolveDmMedia(paths) {
    this._signed ||= new Map();
    const now = Date.now();
    const out = {};
    const missing = [];
    for (const p of new Set(paths.filter(Boolean))) {
      const hit = this._signed.get(p);
      if (hit && hit.exp > now) out[p] = hit.url; else missing.push(p);
    }
    if (missing.length) {
      const { data, error } = await this.sb.storage.from('dm-media').createSignedUrls(missing, 3600);
      if (error) throw this._err(error);
      (data || []).forEach((d) => { if (d.signedUrl) { out[d.path] = d.signedUrl; this._signed.set(d.path, { url: d.signedUrl, exp: now + 50 * 60e3 }); } });
    }
    return out;
  }

  async markConversationRead(conversationId) {
    if (!this.uid) return;
    await this.sb.from('conversation_members').update({ last_read_at: new Date().toISOString() }).eq('conversation_id', conversationId).eq('user_id', this.uid);
    this._emitUnread();
  }

  // ---------------- moderación (admin) ----------------
  async adminStatus() {
    const { data, error } = await this.sb.from('app_admin').select('claimed_by').eq('id', 1).maybeSingle();
    if (error) { if (this._isSchemaError(error)) return { claimed: false, isAdmin: false, needsSchema: true }; throw this._err(error); }
    return { claimed: !!data?.claimed_by, isAdmin: !!this.uid && data?.claimed_by === this.uid };
  }

  async claimAdmin(code) {
    this._requireUser();
    await this._q(this.sb.rpc('claim_admin', { p_code: String(code || '').trim() }));
    this.profile = await this._loadMyProfile();
    bus.emit('profile:update', this.profile);
    return this.profile;
  }

  async getModeration() {
    const { data, error } = await this.sb.from('moderation').select('banned_words').eq('id', 1).maybeSingle();
    if (error) return { bannedWords: [] };
    return { bannedWords: data?.banned_words || [] };
  }

  async adminSetBannedWords(words) {
    await this._q(this.sb.rpc('admin_set_banned_words', { p_words: words || [] }));
    return this.getModeration();
  }

  async adminDeletePost(id) {
    const { data, error } = await this.sb.from('posts').delete().eq('id', id).select('id');
    if (error) throw this._err(error);
    if (!data?.length) throw new Error('No se pudo borrar (¿ejecutaste el último schema.sql?)');
    bus.emit('post:delete', { id });
  }

  async adminStrike(userId, reason = '') {
    return this._q(this.sb.rpc('admin_strike', { p_user: userId, p_reason: reason }));
  }

  async adminSetBan(userId, banned) {
    await this._q(this.sb.rpc('admin_set_ban', { p_user: userId, p_banned: !!banned }));
  }

  async adminUsers(q = '') {
    let query = this.sb.from('profiles').select('*').order('strikes', { ascending: false }).order('created_at', { ascending: false }).limit(60);
    const t = clean(q);
    if (t) query = query.or(`username.ilike.%${t}%,display_name.ilike.%${t}%`);
    return (await this._q(query)).map((r) => this._profile(r));
  }

  async adminStats() {
    const count = async (table, f = (x) => x) => { const { count: c } = await f(this.sb.from(table).select('id', { count: 'exact', head: true })); return c || 0; };
    const [users, posts, videos, banned, strikes] = await Promise.all([
      count('profiles'), count('posts', (q) => q.not('kind', 'in', '(short,repost)')),
      count('posts', (q) => q.filter('media', 'cs', JSON.stringify([{ type: 'video' }]))),
      count('profiles', (q) => q.eq('banned', true)), count('strikes'),
    ]);
    return { users, posts, videos, banned, strikes };
  }

  // ---------------- reposts ----------------
  async _repostCount(id) {
    const r = await this._q(this.sb.from('posts').select('repost_count').eq('id', id).maybeSingle());
    return r?.repost_count || 0;
  }

  async repost(postId) {
    const uid = this._requireUser();
    const { error } = await this.sb.from('posts').insert({ author_id: uid, kind: 'repost', repost_of: postId, body: '' });
    if (error && error.code === '23514' && /posts_kind/.test(error.message || '')) throw v2SchemaError();
    if (error && error.code !== '23505') throw this._err(error);
    return { repostCount: await this._repostCount(postId), reposted: true };
  }

  async unrepost(postId) {
    const uid = this._requireUser();
    await this._q(this.sb.from('posts').delete().eq('author_id', uid).eq('kind', 'repost').eq('repost_of', postId));
    return { repostCount: await this._repostCount(postId), reposted: false };
  }

  async pinPost(postId) { return this.updateProfile({ pinnedPostId: postId || null }); }

  // ---------------- historias ----------------
  _story(r, seen = false) {
    return { id: r.id, authorId: r.author_id, author: this._profileLite(r.author), media: r.media || null, caption: r.caption || '', bg: r.bg || null, createdAt: r.created_at, expiresAt: r.expires_at, seen };
  }

  async storiesFeed() {
    const rows = await this._q(this.sb.from('stories').select(`*,author:profiles!stories_author_fk(${PROFILE_COLS})`).gt('expires_at', new Date().toISOString()).order('created_at', { ascending: true }).limit(300));
    const seen = new Set();
    if (this.uid && rows.length) {
      const views = await this._q(this.sb.from('story_views').select('story_id').eq('viewer_id', this.uid).in('story_id', rows.map((r) => r.id)));
      views.forEach((x) => seen.add(x.story_id));
    }
    const following = new Set(await this._followingIds());
    const groups = new Map();
    for (const r of rows) {
      if (!groups.has(r.author_id)) groups.set(r.author_id, { user: this._profileLite(r.author), isMe: r.author_id === this.uid, following: following.has(r.author_id), stories: [] });
      groups.get(r.author_id).stories.push(this._story(r, r.author_id === this.uid || seen.has(r.id)));
    }
    const out = [...groups.values()].map((g) => ({ ...g, allSeen: g.stories.every((s) => s.seen) }));
    out.sort((a, b) => (b.isMe - a.isMe) || (a.allSeen - b.allSeen) || (b.following - a.following) || b.stories.at(-1).createdAt.localeCompare(a.stories.at(-1).createdAt));
    return out;
  }

  async createStory({ file = null, mediaType = 'image', caption = '', bg = null, filter = 'none', poster = null, width = 0, height = 0, duration = 0 }) {
    const uid = this._requireUser();
    const text = String(caption || '').trim().slice(0, 300);
    let media = null;
    if (file) {
      const url = await this.uploadMedia(file, { folder: 'stories' });
      const posterUrl = poster ? await this.uploadMedia(poster, { folder: 'stories' }) : '';
      media = { type: mediaType, url, poster: posterUrl, filter, width, height, duration };
    }
    if (!media && !text) throw new Error('La historia está vacía');
    const { data, error } = await this.sb.from('stories').insert({ author_id: uid, media, caption: text, bg: media ? null : (bg || ['#8b5cf6', '#ec4899']) }).select(`*,author:profiles!stories_author_fk(${PROFILE_COLS})`).single();
    if (error) {
      if (this._isSchemaError(error)) throw new Error('Las historias necesitan la tabla «stories»: vuelve a ejecutar supabase/schema.sql (no borra datos).');
      throw this._err(error);
    }
    const story = this._story(data, true);
    bus.emit('story:created', story);
    return story;
  }

  async markStorySeen(id) {
    if (!this.uid) return;
    const { error } = await this.sb.from('story_views').insert({ story_id: id, viewer_id: this.uid });
    if (error && error.code !== '23505') console.warn('[stories] vista', error.message);
  }

  async storyViewers(id) {
    const rows = await this._q(this.sb.from('story_views').select(`created_at,viewer:profiles!story_views_viewer_fk(${PROFILE_COLS})`).eq('story_id', id).order('created_at', { ascending: false }).limit(200));
    return rows.map((r) => this._profileLite(r.viewer));
  }

  async deleteStory(id) {
    await this._q(this.sb.from('stories').delete().eq('id', id));
    bus.emit('story:deleted', { id });
  }

  // ---------------- llamadas ----------------
  _call(r) {
    return { id: r.id, conversationId: r.conversation_id, callerId: r.caller_id, calleeId: r.callee_id, kind: r.kind, status: r.status, createdAt: r.created_at, answeredAt: r.answered_at, endedAt: r.ended_at, simulated: false };
  }

  async startCall({ conversationId, calleeId, kind = 'video' }) {
    const uid = this._requireUser();
    const { data, error } = await this.sb.from('calls').insert({ conversation_id: conversationId, caller_id: uid, callee_id: calleeId, kind }).select('*').single();
    if (error) {
      if (this._isSchemaError(error)) throw new Error('Las videollamadas necesitan la tabla «calls»: vuelve a ejecutar supabase/schema.sql en tu proyecto (es seguro, no borra datos).');
      throw this._err(error);
    }
    return this._call(data);
  }

  async updateCall(id, { status }) {
    const row = { status };
    if (status === 'accepted') row.answered_at = new Date().toISOString();
    if (['ended', 'declined', 'missed', 'canceled', 'busy'].includes(status)) row.ended_at = new Date().toISOString();
    const { error } = await this.sb.from('calls').update(row).eq('id', id);
    if (error) throw this._err(error);
  }

  /** Canal de señalización WebRTC (Realtime Broadcast) para una llamada. */
  callSignal(callId) {
    const ch = this.sb.channel(`hype-call-${callId}`, { config: { broadcast: { self: false, ack: false } } });
    const fns = new Set();
    const queue = [];
    let ready = false;
    ch.on('broadcast', { event: 'signal' }, ({ payload }) => fns.forEach((fn) => fn(payload)));
    const send = (msg) => ch.send({ type: 'broadcast', event: 'signal', payload: msg }).catch?.(() => {});
    ch.subscribe((status) => {
      if (status === 'SUBSCRIBED') { ready = true; queue.splice(0).forEach(send); }
      else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') bus.emit('call:signal-error', { callId, status });
    });
    return {
      send: (msg) => { if (ready) send(msg); else queue.push(msg); },
      onMessage: (fn) => { fns.add(fn); return () => fns.delete(fn); },
      close: () => { this.sb.removeChannel(ch); },
    };
  }

  // ---------------- ajedrez multijugador ----------------
  _chessGame(r) {
    return {
      id: r.id, whiteId: r.white_id, blackId: r.black_id, createdBy: r.created_by, status: r.status, moves: r.moves || [],
      result: r.result, reason: r.reason, drawOffer: r.draw_offer, createdAt: r.created_at, updatedAt: r.updated_at,
      white: r.white ? this._profileLite(r.white) : null, black: r.black ? this._profileLite(r.black) : null,
    };
  }

  _chessSelect() { return `*,white:profiles!chess_games_white_id_fkey(${PROFILE_COLS}),black:profiles!chess_games_black_id_fkey(${PROFILE_COLS})`; }

  async chessInvite(userId, myColor = 'w') {
    const uid = this._requireUser();
    if (userId === uid) throw new Error('No puedes retarte a ti');
    const row = { white_id: myColor === 'w' ? uid : userId, black_id: myColor === 'w' ? userId : uid, created_by: uid };
    const { data, error } = await this.sb.from('chess_games').insert(row).select(this._chessSelect()).single();
    if (error) { if (this._isSchemaError(error) || /chess_games/.test(error.message || '')) throw v2SchemaError(); throw this._err(error); }
    return this._chessGame(data);
  }

  async chessGames() {
    this._requireUser();
    const { data, error } = await this.sb.from('chess_games').select(this._chessSelect()).order('updated_at', { ascending: false }).limit(40);
    if (error) { if (this._isSchemaError(error)) throw v2SchemaError(); throw this._err(error); }
    return data.map((r) => this._chessGame(r));
  }

  async chessGame(id) {
    const r = await this._q(this.sb.from('chess_games').select(this._chessSelect()).eq('id', id).maybeSingle());
    if (!r) throw new Error('Partida no encontrada');
    return this._chessGame(r);
  }

  async chessRespond(id, accept) { await this._q(this.sb.rpc('chess_respond', { p_game: id, p_accept: !!accept })); }
  async chessMove(id, uci, ply) { await this._q(this.sb.rpc('chess_move', { p_game: id, p_uci: uci, p_ply: ply })); }
  async chessFinish(id, result, reason) { await this._q(this.sb.rpc('chess_finish', { p_game: id, p_result: result, p_reason: reason })); }
  async chessOfferDraw(id) { await this._q(this.sb.rpc('chess_offer_draw', { p_game: id })); }

  /** Avisa de cambios de una partida: tiempo real si funciona y, por si acaso, consulta cada 3 s. */
  watchChess(id, cb) {
    let stopped = false, last = '';
    const fire = (g) => { const k = `${g.status}|${g.moves.length}|${g.drawOffer}|${g.result}`; if (k !== last) { last = k; cb(g); } };
    const ch = this.sb.channel(`hype-chess-${id}-${Math.random().toString(36).slice(2, 6)}`)
      .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'chess_games', filter: `id=eq.${id}` }, () => { this.chessGame(id).then(fire).catch(() => {}); })
      .subscribe();
    const poll = setInterval(() => { if (!stopped && document.visibilityState === 'visible') this.chessGame(id).then(fire).catch(() => {}); }, 3000);
    return () => { stopped = true; clearInterval(poll); this.sb.removeChannel(ch); };
  }

  /** Canal en tiempo real para juegos multijugador (Supabase Realtime broadcast). */
  gameChannel(name) {
    const ch = this.sb.channel(`hype-game-${name}`, { config: { broadcast: { self: false, ack: false } } });
    const fns = new Set();
    const queue = [];
    let ready = false;
    ch.on('broadcast', { event: 'msg' }, ({ payload }) => fns.forEach((fn) => fn(payload)));
    const send = (msg) => ch.send({ type: 'broadcast', event: 'msg', payload: msg }).catch?.(() => {});
    ch.subscribe((status) => { if (status === 'SUBSCRIBED') { ready = true; queue.splice(0).forEach(send); } });
    return {
      online: true,
      send: (msg) => { if (ready) send(msg); else queue.push(msg); },
      onMessage: (fn) => { fns.add(fn); return () => fns.delete(fn); },
      close: () => { this.sb.removeChannel(ch); },
    };
  }

  // compatibilidad con la API local
  hasLocalAccount() { return false; }
  async resetAll() { throw new Error('No disponible en modo nube'); }
}

