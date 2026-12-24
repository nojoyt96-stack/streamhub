// Fetches Twitch and YouTube data and writes data/streamers.json and data/history.json.
// Secrets are read from environment variables. Never write them into this file.
const fs = require('fs');
const path = require('path');

// Edit these lists to choose which channels the page shows.
const TWITCH_LOGINS = ['xqcow', 'kaicenat', 'ninja', 'hasanabi', 'pokimane', 'auronplay', 'shroud', 'summit1g', 'timthetatman', 'ibai', 'drdisrespect', 'mizkif', 'lirik', 'sodapoppin', 'tfue', 'gaules', 'sykkuno', 'riotgames'];
const YOUTUBE_HANDLES = ['MrBeast', 'PewDiePie', 'markiplier', 'DudePerfect', 'LinusTechTips', 'Ludwig', 'jacksepticeye', 'Kurzgesagt', 'veritasium', 'mkbhd', 'MarkRober', 'Vsauce', 'CaseyNeistat', 'Smosh', 'KSI', 'EmmaChamberlain', 'RyanTrahan', 'UnboxTherapy', 'smartereveryday', 'NigaHiga'];

const ROOT = path.join(__dirname, '..');
const DATA = path.join(ROOT, 'data');
const TODAY = new Date().toISOString().slice(0, 10);
const COLORS = ['#9146ff', '#ff4fd8', '#2a7bff', '#1f9e6c', '#f59e0b', '#e91916', '#7c3aed', '#22c55e', '#3b82f6', '#ef4444'];

function colorFor(s) {
  let h = 0;
  for (const ch of s) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return COLORS[h % COLORS.length];
}

// fetch wrapper that throws on HTTP errors. The error text never contains the API key.
async function getJson(url, options) {
  const res = await fetch(url, options);
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url.split('?')[0]}: ${await res.text()}`);
  return res.json();
}

async function fetchTwitch() {
  const id = process.env.TWITCH_CLIENT_ID;
  const secret = process.env.TWITCH_CLIENT_SECRET;
  if (!id || !secret) { console.log('Twitch skipped: TWITCH_CLIENT_ID or TWITCH_CLIENT_SECRET is missing.'); return []; }

  const tokenRes = await fetch('https://id.twitch.tv/oauth2/token', {
    method: 'POST',
    body: new URLSearchParams({ client_id: id, client_secret: secret, grant_type: 'client_credentials' })
  });
  const token = await tokenRes.json();
  if (!token.access_token) throw new Error('Twitch token request failed: ' + JSON.stringify(token));
  const headers = { Authorization: 'Bearer ' + token.access_token, 'Client-Id': id };

  const loginQuery = TWITCH_LOGINS.map(l => 'login=' + encodeURIComponent(l)).join('&');
  const users = (await getJson('https://api.twitch.tv/helix/users?' + loginQuery, { headers })).data;
  const idQuery = users.map(u => 'user_id=' + u.id).join('&');
  const live = (await getJson('https://api.twitch.tv/helix/streams?' + idQuery, { headers })).data;

  const out = [];
  for (const u of users) {
    try {
      const vods = (await getJson(`https://api.twitch.tv/helix/videos?user_id=${u.id}&type=archive&first=5`, { headers })).data;
      const l = live.find(s => s.user_id === u.id);
      out.push({
        id: u.login,
        plat: 'twitch',
        name: u.display_name,
        handle: u.login,
        game: l ? l.game_name : '',
        color: colorFor(u.login),
        img: u.profile_image_url,
        url: `https://www.twitch.tv/${u.login}`,
        followers: null,        // not available with an app token since 2023
        totalViews: null,       // not provided by the API anymore
        videoCount: null,
        live: !!l,
        liveTitle: l ? l.title : '',
        latest: vods.map(v => ({ title: v.title, url: v.url, date: v.created_at.slice(0, 10), views: v.view_count }))
      });
    } catch (e) {
      console.log(`Twitch ${u.login} failed: ${e.message}`);
    }
  }
  return out;
}

async function fetchYouTube() {
  const key = process.env.YOUTUBE_API_KEY;
  if (!key) { console.log('YouTube skipped: YOUTUBE_API_KEY is missing.'); return []; }

  const out = [];
  for (const handle of YOUTUBE_HANDLES) {
    try {
      const data = await getJson(`https://www.googleapis.com/youtube/v3/channels?part=snippet,statistics,contentDetails&forHandle=${encodeURIComponent('@' + handle)}&key=${key}`);
      const ch = data.items && data.items[0];
      if (!ch) { console.log('YouTube channel not found: ' + handle); continue; }

      const uploads = ch.contentDetails.relatedPlaylists.uploads;
      const playlist = (await getJson(`https://www.googleapis.com/youtube/v3/playlistItems?part=snippet&playlistId=${uploads}&maxResults=5&key=${key}`)).items || [];
      const ids = playlist.map(i => i.snippet.resourceId.videoId).join(',');
      const stats = ids ? (await getJson(`https://www.googleapis.com/youtube/v3/videos?part=statistics&id=${ids}&key=${key}`)).items : [];
      const viewsById = Object.fromEntries(stats.map(v => [v.id, Number(v.statistics.viewCount)]));

      const s = ch.statistics;
      out.push({
        id: handle.toLowerCase(),
        plat: 'youtube',
        name: ch.snippet.title,
        handle,
        game: '',
        color: colorFor(handle),
        img: (ch.snippet.thumbnails && ch.snippet.thumbnails.medium && ch.snippet.thumbnails.medium.url) || '',
        url: `https://www.youtube.com/@${handle}`,
        followers: s.hiddenSubscriberCount ? null : Number(s.subscriberCount),
        totalViews: Number(s.viewCount),
        videoCount: Number(s.videoCount),
        live: false,            // live detection needs the search endpoint, which costs much more quota
        liveTitle: '',
        latest: playlist.map(i => ({
          title: i.snippet.title,
          url: `https://www.youtube.com/watch?v=${i.snippet.resourceId.videoId}`,
          date: i.snippet.publishedAt.slice(0, 10),
          views: viewsById[i.snippet.resourceId.videoId] ?? null
        }))
      });
    } catch (e) {
      console.log(`YouTube ${handle} failed: ${e.message}`);
    }
  }
  return out;
}

async function main() {
  const twitch = await fetchTwitch();
  const youtube = await fetchYouTube();
  const creators = [...twitch, ...youtube];

  // Do not overwrite good data with an empty result, for example when a secret is missing.
  if (creators.length === 0) {
    console.error('No data fetched. Existing files were left unchanged.');
    process.exit(1);
  }

  fs.mkdirSync(DATA, { recursive: true });
  fs.writeFileSync(path.join(DATA, 'streamers.json'), JSON.stringify({ updated: new Date().toISOString(), creators }, null, 2));

  // One history entry per day, so charts grow every day.
  const histPath = path.join(DATA, 'history.json');
  const history = fs.existsSync(histPath) ? JSON.parse(fs.readFileSync(histPath, 'utf8')) : {};
  for (const c of creators) {
    const entries = (history[c.id] || []).filter(e => e.d !== TODAY);
    entries.push({ d: TODAY, f: c.followers, v: c.totalViews });
    history[c.id] = entries.slice(-365);
  }
  fs.writeFileSync(histPath, JSON.stringify(history, null, 2));

  console.log(`Saved ${creators.length} creators for ${TODAY} (Twitch: ${twitch.length}, YouTube: ${youtube.length}).`);
}

main().catch(e => { console.error(e); process.exit(1); });
