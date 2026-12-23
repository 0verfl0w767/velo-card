const VELOG_GRAPHQL = "https://v3.velog.io/graphql";

const QUERY = `
query VeloCard($username: String!, $limit: Int, $tag: String) {
  user(input: { username: $username }) {
    username
    followers_count
    followings_count
    profile { display_name short_bio thumbnail }
    velog_config { title }
  }
  posts(input: { username: $username, limit: $limit, tag: $tag }) {
    title
    url_slug
    released_at
    likes
    comments_count
    tags
    thumbnail
    short_description
  }
  recentLikes: posts(input: { username: $username, limit: 100 }) {
    likes
  }
  userTags(input: { username: $username }) {
    posts_count
    tags { name posts_count }
  }
}`;

export class NotFoundError extends Error {}

const TIMEOUT = 5000;
const IMG_TIMEOUT = 2500;
const IMG_HEADERS = {
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  Accept: "image/avif,image/webp,image/apng,image/*,*/*;q=0.8",
  Referer: "https://velog.io/",
};

async function gql(query, variables, gqlFetch = null) {
  if (typeof gqlFetch === "function") {
    const out = await gqlFetch(VELOG_GRAPHQL, { query, variables }, { "User-Agent": "velo-card" });
    if (out.json?.errors?.length) throw new Error(out.json.errors[0].message);
    if (!out.ok || !out.json) throw new Error(`velog API 응답 오류 (${out.status})`);
    return out.json.data;
  }
  const res = await fetch(VELOG_GRAPHQL, {
    method: "POST",
    headers: { "Content-Type": "application/json", "User-Agent": "velo-card" },
    body: JSON.stringify({ query, variables }),
    signal: AbortSignal.timeout(TIMEOUT + 2000),
  });
  const json = await res.json().catch(() => null);
  if (json?.errors?.length) throw new Error(json.errors[0].message);
  if (!res.ok || !json) throw new Error(`velog API 응답 오류 (${res.status})`);
  return json.data;
}

function toBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  let bin = "";
  for (let i = 0; i < bytes.length; i += 8192) {
    bin += String.fromCharCode(...bytes.subarray(i, i + 8192));
  }
  return btoa(bin);
}

async function download(url, maxBytes, timeout = IMG_TIMEOUT) {
  const res = await fetch(url, { headers: IMG_HEADERS, signal: AbortSignal.timeout(timeout) });
  if (!res.ok) return null;
  const type = (res.headers.get("content-type") || "").split(";")[0];
  if (!type.startsWith("image/")) return null;
  const buf = await res.arrayBuffer();
  if (buf.byteLength > maxBytes) return null;
  return `data:${type};base64,${toBase64(buf)}`;
}

export async function toDataUri(url, { w = 400, h = 0 } = {}) {
  if (!url) return null;
  const wsrv =
    `https://wsrv.nl/?url=${encodeURIComponent(url)}&w=${w * 2}` +
    (h ? `&h=${h * 2}&fit=cover&a=attention` : "") +
    `&output=jpg&q=72`;
  let wp = null;
  if (/^https?:\/\//i.test(url)) {
    let clean = url.replace(/^https?:\/\//i, "");
    try {
      clean = encodeURI(decodeURI(clean));
    } catch {}
    wp = `https://i0.wp.com/${clean}?` + (h ? `resize=${w * 2},${h * 2}` : `w=${w * 2}`) + `&quality=75`;
  }

  for (const candidate of [wsrv, wp]) {
    if (!candidate) continue;
    try {
      const hit = await download(candidate, 300 * 1024);
      if (hit) return hit;
    } catch {}
  }
  try {
    return await download(url, 1500 * 1024);
  } catch {
    return null;
  }
}

export async function fetchVelog(username, { limit = 5, offset = 0, tag = null, avatar = true, thumbnails = null, gqlFetch = null } = {}) {
  let data;
  try {
    data = await gql(QUERY, { username, limit: Math.max(offset + limit, 1), tag: tag || null }, gqlFetch);
  } catch (err) {
    if (/invalid username|not found/i.test(err.message)) throw new NotFoundError(`velog 사용자 "${username}"을(를) 찾을 수 없습니다`);
    throw err;
  }
  if (!data?.user) throw new NotFoundError(`velog 사용자 "${username}"을(를) 찾을 수 없습니다`);

  const { user, userTags } = data;
  const posts = (data.posts || []).slice(offset, offset + limit);
  const recentLikes = (data.recentLikes || []).reduce((s, p) => s + (p.likes ?? 0), 0);

  const [avatarUri, ...thumbs] = await Promise.all([
    avatar ? toDataUri(user.profile?.thumbnail, { w: 64, h: 64 }) : null,
    ...posts.map((p) => (thumbnails && p.thumbnail ? toDataUri(p.thumbnail, thumbnails) : null)),
  ]);

  return {
    username: user.username,
    displayName: user.profile?.display_name || user.username,
    bio: user.profile?.short_bio || "",
    blogTitle: user.velog_config?.title || `${user.username}.log`,
    avatar: avatarUri,
    followers: user.followers_count ?? 0,
    followings: user.followings_count ?? 0,
    recentLikes,
    postsCount: userTags?.posts_count ?? posts.length,
    topTags: (userTags?.tags || []).slice(0, 6),
    allTags: (userTags?.tags || []).slice(0, 30).map((t) => ({ name: t.name, count: t.posts_count })),
    posts: posts.map((p, i) => ({
      title: p.title,
      description: p.short_description || "",
      url: `https://velog.io/@${user.username}/${encodeURIComponent(p.url_slug)}`,
      releasedAt: p.released_at,
      likes: p.likes ?? 0,
      comments: p.comments_count ?? 0,
      tags: p.tags || [],
      thumbnail: thumbs[i] || null,
    })),
  };
}
