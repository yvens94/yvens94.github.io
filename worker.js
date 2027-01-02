const SESSION_COOKIE = 'jya_session';
const SESSION_MAX_AGE = 60 * 60 * 24 * 30; // 30 days
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const IMAGE_TYPES = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp',
};
const MIME_BY_EXT = {
  png: 'image/png',
  jpg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
};
const ID_RE = /^[a-z0-9_-]{1,64}$/i;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const IMAGE_NAME_RE = /^[a-z0-9_-]+\.(png|jpg|gif|webp)$/i;

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function getConfig(env) {
  const postsPath = (env.POSTS_PATH || 'docs/posts.json').replace(/^\/+/, '');
  const postsDir = postsPath.includes('/')
    ? postsPath.slice(0, postsPath.lastIndexOf('/') + 1)
    : '';
  return {
    owner: env.GITHUB_OWNER || 'yvens94',
    repo: env.GITHUB_REPO || 'yvens94.github.io',
    branch: env.GITHUB_BRANCH || 'main',
    postsPath,
    draftsPath: (env.DRAFTS_PATH || 'drafts.json').replace(/^\/+/, ''),
    bioPath: (env.BIO_PATH || 'docs/bio.json').replace(/^\/+/, ''),
    imagesDir: `${postsDir}images/blog`,
    token: env.GITHUB_TOKEN || '',
    adminPassword: env.ADMIN_PASSWORD || '',
    sessionSecret: env.SESSION_SECRET || '',
  };
}

function getMissingEnv(cfg) {
  const missing = [];
  if (!cfg.adminPassword) missing.push('ADMIN_PASSWORD');
  if (!cfg.token) missing.push('GITHUB_TOKEN');
  return missing;
}

function json(data, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      ...extraHeaders,
    },
  });
}

function bytesToBase64(bytes) {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

function base64ToBytes(b64) {
  const binary = atob(b64.replace(/\s+/g, ''));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function base64UrlEncode(bytes) {
  return bytesToBase64(bytes)
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
}

function base64UrlDecode(str) {
  const padded = str.replace(/-/g, '+').replace(/_/g, '/');
  const padLen = (4 - (padded.length % 4)) % 4;
  return base64ToBytes(padded + '='.repeat(padLen));
}

function utf8ToBase64(str) {
  return bytesToBase64(encoder.encode(str));
}

function base64ToUtf8(b64) {
  return decoder.decode(base64ToBytes(b64));
}

async function constantTimeEqual(a, b) {
  const [digestA, digestB] = await Promise.all([
    crypto.subtle.digest('SHA-256', encoder.encode(String(a))),
    crypto.subtle.digest('SHA-256', encoder.encode(String(b))),
  ]);
  const viewA = new Uint8Array(digestA);
  const viewB = new Uint8Array(digestB);
  let diff = 0;
  for (let i = 0; i < viewA.length; i++) {
    diff |= viewA[i] ^ viewB[i];
  }
  return diff === 0;
}

async function getHmacKey(secret) {
  return crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign', 'verify']
  );
}

async function createSessionToken(secret) {
  const exp = Math.floor(Date.now() / 1000) + SESSION_MAX_AGE;
  const payload = String(exp);
  const key = await getHmacKey(secret);
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', key, encoder.encode(payload)));
  return `${payload}.${base64UrlEncode(sig)}`;
}

async function verifySessionToken(token, secret) {
  if (!token || !secret) return false;
  const dot = token.indexOf('.');
  if (dot <= 0) return false;
  const payload = token.slice(0, dot);
  const sigPart = token.slice(dot + 1);
  if (!/^\d+$/.test(payload) || !sigPart) return false;
  const exp = Number(payload);
  if (!Number.isFinite(exp) || exp <= Math.floor(Date.now() / 1000)) return false;

  try {
    const key = await getHmacKey(secret);
    const sig = base64UrlDecode(sigPart);
    return await crypto.subtle.verify('HMAC', key, sig, encoder.encode(payload));
  } catch {
    return false;
  }
}

function getCookie(request, name) {
  const header = request.headers.get('Cookie') || '';
  for (const part of header.split(';')) {
    const trimmed = part.trim();
    const eq = trimmed.indexOf('=');
    if (eq === -1) continue;
    if (trimmed.slice(0, eq) === name) {
      return decodeURIComponent(trimmed.slice(eq + 1));
    }
  }
  return '';
}

function buildSessionCookie(value, requestUrl, maxAge) {
  const secure = requestUrl.protocol === 'https:' ? '; Secure' : '';
  return `${SESSION_COOKIE}=${encodeURIComponent(value)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAge}${secure}`;
}

function isSameOrigin(request, requestUrl) {
  const origin = request.headers.get('Origin');
  if (!origin) return true;
  try {
    return new URL(origin).origin === requestUrl.origin;
  } catch {
    return false;
  }
}

async function getSessionSecret(cfg) {
  if (cfg.sessionSecret) return cfg.sessionSecret;
  if (!cfg.adminPassword || !cfg.token) return '';
  const digest = await crypto.subtle.digest(
    'SHA-256',
    encoder.encode(`jya_session_v1:${cfg.adminPassword}:${cfg.token}`)
  );
  return base64UrlEncode(new Uint8Array(digest));
}

async function isAuthenticated(request, cfg) {
  const secret = await getSessionSecret(cfg);
  if (!secret) return false;
  const token = getCookie(request, SESSION_COOKIE);
  return verifySessionToken(token, secret);
}

function uid() {
  const bytes = new Uint8Array(4);
  crypto.getRandomValues(bytes);
  const rand = Array.from(bytes, b => b.toString(36).padStart(2, '0')).join('').slice(0, 6);
  return Date.now().toString(36) + rand;
}

function ghHeaders(cfg, extra = {}) {
  return {
    Authorization: `Bearer ${cfg.token}`,
    Accept: 'application/vnd.github+json',
    'User-Agent': 'yvens94-blog-worker',
    'X-GitHub-Api-Version': '2022-11-28',
    ...extra,
  };
}

async function ghFetch(cfg, apiPath, options = {}) {
  return fetch(`https://api.github.com${apiPath}`, {
    ...options,
    headers: ghHeaders(cfg, options.headers),
  });
}

async function readGhJsonFile(cfg, path, fallbackValue) {
  const res = await ghFetch(
    cfg,
    `/repos/${cfg.owner}/${cfg.repo}/contents/${encodeURI(path)}?ref=${encodeURIComponent(cfg.branch)}`
  );
  if (res.status === 404) {
    return { value: fallbackValue, sha: null };
  }
  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`GitHub read failed for ${path} (${res.status}): ${errText.slice(0, 200)}`);
  }
  const data = await res.json();
  let rawBase64 = data.content || '';
  if (!rawBase64 && data.sha) {
    const blobRes = await ghFetch(cfg, `/repos/${cfg.owner}/${cfg.repo}/git/blobs/${data.sha}`);
    if (!blobRes.ok) {
      throw new Error(`GitHub blob read failed for ${path} (${blobRes.status})`);
    }
    const blob = await blobRes.json();
    rawBase64 = blob.content || '';
  }
  let value = fallbackValue;
  if (rawBase64) {
    try {
      value = JSON.parse(base64ToUtf8(rawBase64));
    } catch {
      value = fallbackValue;
    }
  }
  return { value, sha: data.sha };
}

async function writeGhJsonFile(cfg, path, value, sha, message) {
  const body = {
    message,
    content: utf8ToBase64(JSON.stringify(value, null, 2) + '\n'),
    branch: cfg.branch,
  };
  if (sha) body.sha = sha;
  const res = await ghFetch(
    cfg,
    `/repos/${cfg.owner}/${cfg.repo}/contents/${encodeURI(path)}`,
    {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }
  );
  if (res.status === 409) {
    const err = new Error('GitHub conflict');
    err.status = 409;
    throw err;
  }
  if (!res.ok) {
    let detail = `GitHub ${res.status}`;
    try {
      const data = await res.json();
      if (data.message) detail = data.message;
    } catch {}
    throw new Error(detail);
  }
}

async function updateGhJsonFile(cfg, path, fallbackValue, mutator, message) {
  for (let attempt = 0; attempt < 2; attempt++) {
    const { value, sha } = await readGhJsonFile(cfg, path, fallbackValue);
    const { nextValue, changed } = mutator(value);
    if (!changed) return nextValue;
    try {
      await writeGhJsonFile(cfg, path, nextValue, sha, message);
      return nextValue;
    } catch (err) {
      if (err.status === 409 && attempt === 0) continue;
      throw err;
    }
  }
}

function normalizePosts(value) {
  return Array.isArray(value) ? value : [];
}

function upsertPost(list, post) {
  const items = list.slice();
  const idx = items.findIndex(p => p.id === post.id);
  if (idx > -1) items[idx] = post;
  else items.push(post);
  return { nextValue: items, changed: true };
}

function removePost(list, id) {
  const nextValue = list.filter(p => p.id !== id);
  return { nextValue, changed: nextValue.length !== list.length };
}

async function handleApi(request, env, url) {
  const cfg = getConfig(env);
  const path = url.pathname;
  const method = request.method.toUpperCase();

  if (method !== 'GET' && method !== 'HEAD' && !isSameOrigin(request, url)) {
    return json({ error: 'Cross-origin request rejected.' }, 403);
  }

  if (path === '/api/session' && method === 'GET') {
    const authenticated = await isAuthenticated(request, cfg);
    return json({ authenticated });
  }

  if (path === '/api/login' && method === 'POST') {
    const missing = getMissingEnv(cfg);
    if (missing.length) {
      return json(
        { error: `Missing Cloudflare environment variables: ${missing.join(', ')}` },
        500
      );
    }
    let body;
    try {
      body = await request.json();
    } catch {
      return json({ error: 'Invalid request body.' }, 400);
    }
    const password = typeof body.password === 'string' ? body.password : '';
    if (!password || !(await constantTimeEqual(password, cfg.adminPassword))) {
      return json({ error: 'Incorrect password.' }, 401);
    }
    const token = await createSessionToken(await getSessionSecret(cfg));
    return json(
      { ok: true },
      200,
      { 'Set-Cookie': buildSessionCookie(token, url, SESSION_MAX_AGE) }
    );
  }

  if (path === '/api/logout' && method === 'POST') {
    return json(
      { ok: true },
      200,
      { 'Set-Cookie': buildSessionCookie('', url, 0) }
    );
  }

  // All remaining /api/* endpoints require authentication
  if (!(await isAuthenticated(request, cfg))) {
    return json({ error: 'Unauthorized. Please sign in again.' }, 401);
  }

  const missing = getMissingEnv(cfg);
  if (missing.length) {
    return json(
      { error: `Missing Cloudflare environment variables: ${missing.join(', ')}` },
      500
    );
  }

  if (path === '/api/state' && method === 'GET') {
    const [postsRes, draftsRes, bioRes] = await Promise.all([
      readGhJsonFile(cfg, cfg.postsPath, []),
      readGhJsonFile(cfg, cfg.draftsPath, []),
      readGhJsonFile(cfg, cfg.bioPath, null),
    ]);
    return json({
      posts: normalizePosts(postsRes.value),
      drafts: normalizePosts(draftsRes.value),
      bio: bioRes.value,
      repo: { owner: cfg.owner, repo: cfg.repo, branch: cfg.branch },
    });
  }

  if (path === '/api/posts' && method === 'POST') {
    let body;
    try {
      body = await request.json();
    } catch {
      return json({ error: 'Invalid request body.' }, 400);
    }
    const title = typeof body.title === 'string' ? body.title.trim() : '';
    const date = typeof body.date === 'string' ? body.date.trim() : '';
    const content = typeof body.body === 'string' ? body.body.trim() : '';
    const draft = Boolean(body.draft);
    const id = body.id ? String(body.id).trim() : uid();

    if (!ID_RE.test(id)) return json({ error: 'Invalid post id.' }, 400);
    if (!title) return json({ error: 'Please add a title.' }, 400);
    if (!DATE_RE.test(date)) return json({ error: 'Please select a valid date.' }, 400);
    if (!content) return json({ error: 'Post body is empty.' }, 400);

    const today = new Date().toISOString().slice(0, 10);
    const record = { id, title, date, body: content };

    let posts;
    let drafts;
    if (draft) {
      drafts = await updateGhJsonFile(
        cfg,
        cfg.draftsPath,
        [],
        current => upsertPost(normalizePosts(current), record),
        `Save draft: ${title.slice(0, 60)} (${today})`
      );
      posts = await updateGhJsonFile(
        cfg,
        cfg.postsPath,
        [],
        current => removePost(normalizePosts(current), id),
        `Unpublish post to draft (${today})`
      );
    } else {
      posts = await updateGhJsonFile(
        cfg,
        cfg.postsPath,
        [],
        current => upsertPost(normalizePosts(current), record),
        `Publish post: ${title.slice(0, 60)} (${today})`
      );
      drafts = await updateGhJsonFile(
        cfg,
        cfg.draftsPath,
        [],
        current => removePost(normalizePosts(current), id),
        `Remove published post from drafts (${today})`
      );
    }

    return json({ ok: true, id, draft, posts, drafts });
  }

  if (path.startsWith('/api/posts/') && method === 'DELETE') {
    const id = decodeURIComponent(path.slice('/api/posts/'.length));
    if (!ID_RE.test(id)) return json({ error: 'Invalid post id.' }, 400);
    const today = new Date().toISOString().slice(0, 10);
    const posts = await updateGhJsonFile(
      cfg,
      cfg.postsPath,
      [],
      current => removePost(normalizePosts(current), id),
      `Delete post (${today})`
    );
    const drafts = await updateGhJsonFile(
      cfg,
      cfg.draftsPath,
      [],
      current => removePost(normalizePosts(current), id),
      `Delete draft (${today})`
    );
    return json({ ok: true, posts, drafts });
  }

  if (path === '/api/bio' && method === 'PUT') {
    let body;
    try {
      body = await request.json();
    } catch {
      return json({ error: 'Invalid request body.' }, 400);
    }
    const bio = {
      name: typeof body.name === 'string' ? body.name.trim() : '',
      tagline: typeof body.tagline === 'string' ? body.tagline.trim() : '',
      body: typeof body.body === 'string' ? body.body.trim() : '',
    };
    if (!bio.name || !bio.body) {
      return json({ error: 'Name and bio cannot be empty.' }, 400);
    }
    const { sha } = await readGhJsonFile(cfg, cfg.bioPath, null);
    await writeGhJsonFile(
      cfg,
      cfg.bioPath,
      bio,
      sha,
      `Update bio (${new Date().toISOString().slice(0, 10)})`
    );
    return json({ ok: true, bio });
  }

  if (path === '/api/images' && method === 'POST') {
    let formData;
    try {
      formData = await request.formData();
    } catch {
      return json({ error: 'Invalid upload request.' }, 400);
    }
    const file = formData.get('image');
    if (!file || typeof file === 'string') {
      return json({ error: 'No image file provided.' }, 400);
    }
    const ext = IMAGE_TYPES[file.type];
    if (!ext) {
      return json({ error: 'Upload a PNG, JPEG, GIF, or WebP image.' }, 400);
    }
    if (file.size > MAX_IMAGE_BYTES) {
      return json({ error: 'Images must be 5 MB or smaller.' }, 400);
    }

    const bytes = new Uint8Array(await file.arrayBuffer());
    const filename = `${uid()}.${ext}`;
    const ghPath = `${cfg.imagesDir}/${filename}`;
    const res = await ghFetch(
      cfg,
      `/repos/${cfg.owner}/${cfg.repo}/contents/${encodeURI(ghPath)}`,
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          message: `Add blog image ${filename}`,
          content: bytesToBase64(bytes),
          branch: cfg.branch,
        }),
      }
    );
    if (!res.ok) {
      let detail = `GitHub ${res.status}`;
      try {
        const err = await res.json();
        if (err.message) detail = err.message;
      } catch {}
      throw new Error(detail);
    }
    return json({
      ok: true,
      url: `images/blog/${filename}`,
      previewUrl: `/api/images/${filename}`,
    });
  }

  if (path.startsWith('/api/images/') && method === 'GET') {
    const filename = decodeURIComponent(path.slice('/api/images/'.length));
    if (!IMAGE_NAME_RE.test(filename)) {
      return json({ error: 'Invalid image name.' }, 400);
    }
    const ghPath = `${cfg.imagesDir}/${filename}`;
    const res = await ghFetch(
      cfg,
      `/repos/${cfg.owner}/${cfg.repo}/contents/${encodeURI(ghPath)}?ref=${encodeURIComponent(cfg.branch)}`,
      { headers: { Accept: 'application/vnd.github.raw+json' } }
    );
    if (!res.ok) {
      return new Response('Image not found', { status: res.status === 404 ? 404 : 502 });
    }
    const ext = filename.slice(filename.lastIndexOf('.') + 1).toLowerCase();
    return new Response(res.body, {
      status: 200,
      headers: {
        'Content-Type': MIME_BY_EXT[ext] || 'application/octet-stream',
        'Cache-Control': 'private, max-age=300',
      },
    });
  }

  return json({ error: 'Not found.' }, 404);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname.startsWith('/api/')) {
      try {
        return await handleApi(request, env, url);
      } catch (err) {
        return json({ error: err?.message || 'Internal server error.' }, 500);
      }
    }
    return env.ASSETS.fetch(request);
  },
};
