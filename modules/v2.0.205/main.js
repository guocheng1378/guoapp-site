// 真果·鉴 · H5 聚合站协议实现（JS 模块化移植）
//
// 平台对 /v1/* 请求做 HMAC-SHA256 签名：
//   payload = `${METHOD}\n${pathWithQuery}\n${timestamp}\n${nonce}`
//   signature = hex(HMAC-SHA256(KEY, payload))
// 固定请求头：x-ai-movie-timestamp/nonce/signature/site-host。
// 官方线的 resolve:// 票据需服务端会话（账号密码登录优先，游客会话兜底，
// POST /v1/users/anonymous 种 ai_movie_session cookie），会话过期自动重建
// 重试一次，再 POST /v1/playback/resolve-line?view=full 兑换真实直链。

var SIGN_KEY = '8b9a908a05eac640e1ee06f52acaa741bfe4ba9e004eeffdbeb635e532e06666';
var SITE_HOST = 'dongpiandi.ai';
var UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15';
var CHANNEL = '真果·鉴';
var PAGE_SIZE = 20;
var COOKIE_STATE = 'dp.cookie';
var SESSION_STATE = 'dp.session';
var ACCOUNT_STATE = 'dp.acct';
var LINE_TTL_MS = 20 * 60 * 1000;
var LINE_STATE_PREFIX = 'dp.lines.';
// 线路面板与起播线路表的上限：官方线优先，按分值取前 N 条。全量拉线
// （逐张兑票，每张一次网络往返）又慢又把面板淹没，5 条足够换线用。
var ROUTE_LIMIT = 5;
// 兑票连败上限：连续失败这么多次就收手（多半是额度用尽或会话异常），
// 余票挂 pending 等下次面板补兑，避免把票据挨个打一遍。
var REDEEM_FAILURE_CAP = 3;

var lineCache = {};       // episodeID -> { lines, tickets, at, complete }
var ticketCache = {};     // episodeID -> resolve:// ticket line
var sessionReady = false; // 进程内会话就绪标志（落盘会话重启后经 ensureSession 复认）
var loginTried = false;   // 进程内登录尝试标志：失败不固化，避免每次兑票都打登录接口

// ---------------------------------------------------------------- 基础工具

function trim(value) {
  return value === null || value === undefined ? '' : String(value).trim();
}

function text(value) {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return value;
  return String(value);
}

function clampInt(value, fallback) {
  var n = parseInt(value, 10);
  return isNaN(n) ? fallback : n;
}

function listOf(value) {
  return Object.prototype.toString.call(value) === '[object Array]' ? value : [];
}

function truncate(value, max) {
  var s = text(value);
  var count = 0;
  for (var i = 0; i < s.length; i++) {
    count++;
    if (count > max) return s.slice(0, i);
  }
  return s;
}

function escapePath(value) {
  try { return encodeURIComponent(trim(value)); } catch (e) { return trim(value); }
}

function queryString(params) {
  var keys = [];
  for (var key in params) {
    if (Object.prototype.hasOwnProperty.call(params, key) && params[key] !== undefined && params[key] !== null && params[key] !== '') {
      keys.push(encodeURIComponent(key) + '=' + encodeURIComponent(String(params[key])));
    }
  }
  return keys.length ? keys.join('&') : '';
}

function numberFrom(value, fallback) {
  if (value === null || value === undefined || value === '') return fallback;
  var n = parseFloat(value);
  return isNaN(n) ? fallback : n;
}

// ---------------------------------------------------------------- 请求与签名

function baseURL() {
  var manifest = host.manifest();
  var base = manifest && (manifest.base || manifest.baseUrl);
  return trim(base) || ('https://' + SITE_HOST);
}

function nonceHex() {
  return host.hexEncode(host.randomBytes(16));
}

function sign(method, pathWithQuery, ts, nonce) {
  var payload = method + '\n' + pathWithQuery + '\n' + ts + '\n' + nonce;
  return host.hexEncode(host.hmacSha256(host.utf8Encode(SIGN_KEY), host.utf8Encode(payload)));
}

// 从 set-cookie 头里抽 cookie 对（name=value），累积到已保存的 cookie jar。
// 引擎把多个 Set-Cookie 头以数组传入（登录/游客回执会先发若干条清除指令、
// 最后一条才是真会话）：逐条吸收、同名后者覆盖前者，最终 jar 里留下真会话；
// 空值对（Max-Age=0 的清除指令）跳过不吸收，避免把会话覆盖成空导致 401。
function absorbCookie(headerValue) {
  if (!headerValue) return;
  var entries = Object.prototype.toString.call(headerValue) === '[object Array]'
    ? headerValue
    : [headerValue];
  for (var i = 0; i < entries.length; i++) {
    var pair = trim(entries[i]).split(';')[0];
    if (pair.indexOf('=') < 0) continue;
    var name = pair.slice(0, pair.indexOf('=')).trim();
    var value = pair.slice(pair.indexOf('=') + 1).trim();
    if (name === '' || value === '') continue;
    var jar = loadCookie();
    jar[name] = pair;
    saveCookie(jar);
  }
}

function cookieHeader() {
  var jar = loadCookie();
  var parts = [];
  for (var name in jar) {
    if (Object.prototype.hasOwnProperty.call(jar, name)) parts.push(jar[name]);
  }
  return parts.join('; ');
}

// P2 会话骨架：cookie jar 落盘读写走公共库 scStateLoad/scStateSave（行为同构）。
function loadCookie() {
  return scStateLoad(COOKIE_STATE);
}

function saveCookie(jar) {
  scStateSave(COOKIE_STATE, jar);
}

// ---------------------------------------------------------------- 会话管理

// 会话模式落盘（dp.session）：account=登录会话（配额更高）、anon=游客会话。
// 账号凭据落盘（dp.acct）仅存本机模块状态，不进备份明文、不上报。
function sessionState() {
  return scStateLoad(SESSION_STATE);
}

function saveSessionState(state) {
  scStateSave(SESSION_STATE, state || {});
}

function loadAccount() {
  return scStateLoad(ACCOUNT_STATE);
}

function saveAccount(acct) {
  scStateSave(ACCOUNT_STATE, acct || {});
}

// 清掉会话与 cookie（保留账号凭据），下次按凭据重建：有凭据走登录，没有走游客。
function resetSession() {
  saveCookie({});
  saveSessionState({});
  quotaCache = { at: 0, data: null };
  sessionReady = false;
  loginTried = false;
}

// 账号密码登录：成功后会话 cookie 进 jar、凭据落盘。服务端 200 带 error 或
// 非 2xx 都算失败，由调用方决定回落策略。
function loginWithAccount(account, password) {
  var ack = apiPost('/v1/users/password/login', { account: account, password: password }, false);
  if (ack && ack.error) {
    var reason = ack.error.code || ack.error.message || '未知错误';
    throw new Error('真果·鉴：登录失败（' + truncate(reason, 120) + '）');
  }
  saveAccount({ account: account, password: password });
  saveSessionState({ mode: 'account', account: account });
  quotaCache = { at: 0, data: null };
  sessionReady = true;
  return true;
}

// 确保可用会话：落盘会话仍在（cookie jar 非空）直接复用；存有凭据先试登录
//（配额更高），失败回落游客；都没有则注册匿名游客会话。惰性一次，
// 失败不固化（下次重试）。会话过期由兑票重试兜底（见 redeemTicket）。
function ensureSession() {
  if (sessionReady) return true;
  var mode = text(sessionState().mode);
  if ((mode === 'account' || mode === 'anon') && cookieHeader() !== '') {
    sessionReady = true;
    return true;
  }
  if (!loginTried) {
    loginTried = true;
    var acct = loadAccount();
    var user = trim(acct.account);
    var pass = trim(acct.password);
    if (user !== '' && pass !== '') {
      try {
        loginWithAccount(user, pass);
        return true;
      } catch (e) { /* 登录失败回落游客 */ }
    }
  }
  try {
    var aid = host.hexEncode(host.randomBytes(8));
    apiPost('/v1/users/anonymous', { anonymous_id: 'web_' + aid }, false);
    saveSessionState({ mode: 'anon', account: '' });
    sessionReady = true;
    return true;
  } catch (e) {
    return false;
  }
}

// request(method, path, params, body, withCookie) -> { status, body, headers }
// 统一构造签名头、UA、Origin/Referer；带 cookie 时附加匿名会话。
function request(method, path, params, body, withCookie) {
  var full = path;
  var query = params ? queryString(params) : '';
  if (query !== '') full += '?' + query;
  var ts = String(Date.now());
  var nonce = nonceHex();
  var sig = sign(method.toUpperCase(), full, ts, nonce);
  var headers = {
    'x-ai-movie-timestamp': ts,
    'x-ai-movie-nonce': nonce,
    'x-ai-movie-signature': sig,
    'x-ai-movie-site-host': SITE_HOST,
    'Accept': 'application/json',
    'User-Agent': UA,
    'Origin': baseURL(),
    'Referer': baseURL() + '/'
  };
  if (body !== undefined && body !== null) headers['Content-Type'] = 'application/json';
  if (withCookie) {
    var cookie = cookieHeader();
    if (cookie !== '') headers['Cookie'] = cookie;
  }
  var options = {
    method: method.toUpperCase(),
    url: baseURL() + full,
    headers: headers,
    timeoutMs: 15000,
    limit: 8 << 20,
    anyStatus: true,
    followRedirects: true
  };
  if (body !== undefined && body !== null) {
    options.body = typeof body === 'string' ? body : JSON.stringify(body);
  }
  // 站点偶发 5xx internal_error（2026-12 真机详情页出现过，复测同接口已
  // 自愈）：GET 幂等，5xx 时立即重打一次再判定，吸收瞬时抖动；POST 与
  // 4xx 不重试（4xx 是确定性失败，重打只会重复报错）。
  var attempts = method.toUpperCase() === 'GET' ? 2 : 1;
  var response = null;
  var status = 0;
  for (var attempt = 0; attempt < attempts; attempt++) {
    response = host.fetchText(options);
    if (!response) throw new Error('真果·鉴：请求无响应');
    var responseHeaders = response.headers || {};
    var setCookie = responseHeaders['set-cookie'] || responseHeaders['Set-Cookie'];
    if (setCookie) {
      // 登录会话保护：已登录（mode=account）时，公开页匿名请求回执的
      // Set-Cookie 会把账号会话覆盖成游客会话，导致 /v1/users/me/* 401。
      // 登录接口本身必须吸收会话；带 cookie 的请求仍吸收会话轮换。
      if (withCookie || path === '/v1/users/password/login' || text(sessionState().mode) !== 'account') {
        absorbCookie(setCookie);
      }
    }
    status = parseInt(response.status, 10) || 0;
    if (status < 500 || status >= 600) break;
  }
  if (status < 200 || status >= 300) {
    throw new Error('真果·鉴：HTTP ' + status + ' ' + truncate(response.body, 200));
  }
  var parsed = null;
  try { parsed = JSON.parse(host.preserveIntegers ? host.preserveIntegers(response.body) : response.body); }
  catch (e) { throw new Error('真果·鉴：响应不是合法 JSON'); }
  return parsed;
}

function apiGet(path, params, withCookie) {
  return request('GET', path, params, null, withCookie);
}

function apiPost(path, body, withCookie) {
  return request('POST', path, null, body, withCookie);
}

// ---------------------------------------------------------------- 字段映射

function kindLabel(kind) {
  switch (text(kind)) {
    case 'short_drama': return '短剧';
    case 'series': return '电视剧';
    case 'movie': return '电影';
    case 'anime': return '动画';
    case 'variety': return '综艺';
    default: return '影视';
  }
}

function contentKind(kind) {
  switch (text(kind).toLowerCase()) {
    case 'short_drama': return 'short';
    case 'series':
    case 'movie':
    case 'anime':
    case 'variety': return 'long';
    default: return '';
  }
}

function releaseStatus(status, completed, progress) {
  switch (text(status).toLowerCase()) {
    case 'completed':
    case 'finished':
    case 'over':
    case 'ended': return 'finished';
    case 'ongoing':
    case 'serializing':
    case 'updating':
    case 'airing': return 'ongoing';
  }
  if (completed) return 'finished';
  var mark = text(progress);
  if (mark.indexOf('全') >= 0 && mark.indexOf('集') >= 0) return 'finished';
  if (mark.indexOf('更新至') >= 0 || mark.indexOf('连载') >= 0) return 'ongoing';
  return 'unknown';
}

// 从「更新至N集 / 全N集 / 第N集」文案抽集数。
function calendarEpisode(mark) {
  var m = text(mark).match(/(\d+)\s*集/);
  return m ? parseInt(m[1], 10) : 0;
}

function scoreText(value) {
  if (typeof value === 'number') {
    if (value > 0 && value <= 10) return value.toFixed(1);
    if (value > 0 && value <= 100) return String(Math.round(value));
  }
  var s = text(value);
  return s !== '' ? s : '';
}

function heatText(value) {
  var n = numberFrom(value, 0);
  if (n <= 0) return '';
  if (n >= 1e8) return (n / 1e8).toFixed(1) + '亿热度';
  if (n >= 1e4) return (n / 1e4).toFixed(1) + '万热度';
  return String(Math.floor(n)) + '热度';
}

function isExtraEpisode(episode) {
  var row = episode || {};
  var track = text(row.episode_track).toLowerCase();
  if (track === 'main') return false;
  if (track === 'extras') return true;
  var key = text(row.key).toLowerCase();
  return key.indexOf('special-') === 0 || key.indexOf('part-') === 0 || text(row.title).indexOf('彩蛋') >= 0;
}

function extraCount(episodes) {
  var count = 0;
  for (var i = 0; i < episodes.length; i++) if (isExtraEpisode(episodes[i])) count++;
  return count;
}

function trimExtras(total, episodes) {
  var extra = extraCount(episodes);
  if (extra <= 0 || episodes.length < total || total <= extra) return total;
  var trimmed = total - extra;
  var main = episodes.length - extra;
  if (trimmed < main) trimmed = main;
  if (trimmed > total) trimmed = total;
  return trimmed;
}

// 短剧批次：key=range-0001-0020 / title=第1-20集 → 批次覆盖的最大集号。
function batchTotal(episodes) {
  var best = 0;
  for (var i = 0; i < episodes.length; i++) {
    var ep = episodes[i] || {};
    var source = text(ep.key) + ' ' + text(ep.title);
    var m = source.match(/(\d{1,5})\s*[-~至]\s*(\d{1,5})/);
    if (m) {
      var hi = parseInt(m[2], 10);
      if (hi > best) best = hi;
    }
  }
  return best;
}

function episodeNumber(value, fallback) {
  var n = numberFrom(value, 0);
  if (n > 0) return Math.floor(n);
  var m = text(value).match(/(\d{1,5})/);
  return m ? parseInt(m[1], 10) : fallback;
}

// 卡片集数：playback_groups[].episode_count 是权威，remarks 文案交叉校验。
// 短剧批次（episode_count >= 文案*2）信 episode_count；附加内容撑大则信文案。
function cardEpisodes(kind, groupEpisodes, remark) {
  var label = calendarEpisode(remark);
  if (label <= 0) return groupEpisodes;
  if (groupEpisodes <= 0 || label > groupEpisodes) return label;
  if (label === groupEpisodes) return groupEpisodes;
  if (text(kind).toLowerCase() === 'short_drama' && groupEpisodes >= label * 2) return groupEpisodes;
  return label;
}

function episodeCountFromCard(card) {
  var groups = listOf(card.playback_groups);
  var groupEpisodes = 0;
  for (var i = 0; i < groups.length; i++) {
    var e = numberFrom(groups[i] && groups[i].episode_count, 0);
    if (e > groupEpisodes) groupEpisodes = e;
  }
  return cardEpisodes(card.content_kind, groupEpisodes, card.remarks);
}

function buildTags(genres, area, year, remark, score) {
  var tags = [];
  var seen = {};
  function add(raw) {
    var s = trim(raw);
    if (s === '' || seen[s] || s.length > 48 || tags.length >= 16) return;
    seen[s] = true;
    tags.push(s);
  }
  var items = listOf(genres);
  for (var i = 0; i < items.length; i++) add(items[i]);
  if (trim(area) !== '') add(area);
  var y = numberFrom(year, 0);
  if (y > 0) add(String(Math.floor(y)) + '年');
  if (trim(remark) !== '') add(remark);
  if (trim(score) !== '') add('评分 ' + score);
  if (tags.length === 0) add('短剧');
  return tags;
}

function cardToDrama(card) {
  var row = card || {};
  var title = truncate(row.title || row.normalized_title, 256);
  if (title === '') return null;
  var id = trim(row.id);
  var score = scoreText(row.score);
  var cover = trim(row.poster_url);
  var episodes = episodeCountFromCard(row);
  return {
    id: host.dramaId(id),
    source: host.source,
    sourceId: id,
    title: title,
    name: title,
    cover: cover,
    coverUrl: cover,
    image: cover,
    pic: cover,
    poster: cover,
    tags: buildTags(row.genres, row.area, row.year, row.remarks, score),
    actors: listOf(row.actors),
    score: score,
    heat: heatText(row.heat_value),
    remark: text(row.remarks),
    episodeCount: episodes,
    totalEpisode: episodes,
    channelName: CHANNEL,
    category: kindLabel(row.content_kind),
    contentKind: contentKind(row.content_kind),
    releaseStatus: releaseStatus('', false, row.remarks),
    area: trim(row.area),
    year: numberFrom(row.year, 0) > 0 ? String(Math.floor(numberFrom(row.year, 0))) : ''
  };
}

function dramasFromResp(resp) {
  var rows = listOf(resp && resp.cards);
  var items = [];
  for (var i = 0; i < rows.length; i++) {
    var drama = cardToDrama(rows[i]);
    if (drama) items.push(drama);
  }
  return items;
}

// ---------------------------------------------------------------- 线路解析

function isDirectLine(line) {
  var row = line || {};
  var url = trim(row.url);
  if (url === '' || url.indexOf('resolve://') === 0) return false;
  if (row.url_kind === 'm3u8' || row.url_kind === 'mp4') return true;
  if (row.url_kind === 'page') return false;
  var lower = url.toLowerCase();
  if (lower.indexOf('.m3u8') >= 0 || lower.indexOf('.mp4') >= 0) return true;
  return lower.indexOf('http://') === 0 || lower.indexOf('https://') === 0;
}

function lineScore(line) {
  var row = line || {};
  var score = 0;
  if (row.official) score += 30000;
  if (row.selected) score += 5000;
  score += numberFrom(row.preference_weight, 0);
  if (row.url_kind === 'm3u8') score += 100;
  if (row.url_kind === 'mp4') score += 90;
  if (row.default_priority) score += 50;
  return score;
}

function lineLabel(line) {
  var row = line || {};
  var label = trim(row.label);
  if (label === '') label = trim(row.provider_name);
  if (label === '') label = trim(row.play_from);
  if (label === '') label = lineHostLabel(row.url);
  return label;
}

// 站点没给线路名时用媒体地址域名兜底（去掉 www./m. 前缀）：
// 比「线路 N」更能看出线路归属，避免面板整列无名。
function lineHostLabel(url) {
  var m = text(url).match(/^https?:\/\/([^\/?#]+)/i);
  if (!m) return '';
  return m[1].toLowerCase().replace(/^(www|m|mobile)\./, '');
}

function lineQuality(label) {
  var s = text(label);
  // 4K/2K：K 后缀画质先行识别（4K=2160、2K=1440）。「4K-官方X」这类
  // label 不带 P，漏识别会让 4K 线画质分归零——排序垫底、热切换
  // 与面板画质档全错位（真机反馈「4K 线没显示」的成因之一）。
  var kMatch = s.match(/(\d{1,2})\s*[kK]/);
  if (kMatch) {
    var kValue = parseInt(kMatch[1], 10);
    if (kValue === 4) return 2160;
    if (kValue === 2) return 1440;
  }
  for (var i = 0; i < s.length; i++) {
    if (s.charAt(i) !== 'p' && s.charAt(i) !== 'P') continue;
    var j = i - 1;
    var start = i;
    while (j >= 0 && s.charAt(j) >= '0' && s.charAt(j) <= '9') { start = j; j--; }
    var digits = s.slice(start, i);
    if (digits.length >= 3 && digits.length <= 4) {
      var value = parseInt(digits, 10);
      if (value >= 144 && value <= 4320) return value;
    }
  }
  return 0;
}

function lineToMedia(line) {
  var label = lineLabel(line);
  return {
    url: trim(line.url),
    // 官方线不带 Referer：官方直链分布在不同 CDN，实测 onewsvod 系
    // （高清-官方B）的防盗链只认无来源请求，带 dongpiandi.ai 来源直接
    // 403「denied by Referer ACL」；bytetos/byteimg/volc 系带不带都放行
    // （2026-12-04 实测）。三方线保持带来源不动。
    referer: line.official ? '' : baseURL() + '/',
    label: label,
    quality: lineQuality(label),
    official: !!line.official
  };
}

// 会话过期哨兵：兑票遇 playback_user_session_required 时返回，
// redeemTicket 据此重建会话再试一次（学 Python 脚本 _resolve_line 的做法）。
var SESSION_EXPIRED = { session: true };

// 从响应 error 字段提取错误码（兼容字符串与 {code}/{message} 对象两种形态）。
function errorText(err) {
  if (!err) return '';
  if (typeof err === 'string') return trim(err);
  return text(err.code) || text(err.message) || '';
}

// 兑换单条 resolve:// 票据线（单次尝试）。失败返回 null（不连累同剧其它集）；
// 会话过期返回 SESSION_EXPIRED 交由 redeemTicket 重建会话重试。
function redeemTicketAttempt(line) {
  var url = trim(line.url);
  if (url.indexOf('resolve://') !== 0) return null;
  var ticket = url.slice('resolve://'.length);
  if (ticket === '') return null;
  if (!ensureSession()) return null;
  try {
    var ack = apiPost('/v1/playback/resolve-line?view=full', { ticket: ticket }, true);
    if (errorText(ack && ack.error) === 'playback_user_session_required') return SESSION_EXPIRED;
    var redeemed = ack && ack.line;
    if (!redeemed) return null;
    var mediaUrl = trim(redeemed.url);
    if (mediaUrl === '' || mediaUrl.indexOf('resolve://') === 0) return null;
    var out = {};
    for (var key in redeemed) if (Object.prototype.hasOwnProperty.call(redeemed, key)) out[key] = redeemed[key];
    out.id = line.id;
    out.resolved = true;
    out.official = true;
    if (trim(out.label) === '') out.label = trim(line.label) || '官方线路';
    out.selected = line.selected;
    out.preference_weight = line.preference_weight;
    return out;
  } catch (e) {
    // 非 2xx 时 request() 把响应体带进报错文案，一并识别过期码。
    if (text(e && e.message).indexOf('playback_user_session_required') >= 0) return SESSION_EXPIRED;
    return null;
  }
}

// 兑换单条 resolve:// 票据线。失败返回 null（不连累同剧其它集）；
// 会话过期（playback_user_session_required）时清掉旧会话重建
//（有凭据走登录，没有走游客）再试一次——此前会话一旦过期，
// 兑票静默失败直到重启 App 才能恢复。
function redeemTicket(line) {
  var out = redeemTicketAttempt(line);
  if (out !== SESSION_EXPIRED) return out;
  resetSession();
  if (!ensureSession()) return null;
  out = redeemTicketAttempt(line);
  return out === SESSION_EXPIRED ? null : out;
}

// 面板兑票顺序：4K 线最优先（用户定调「带 4K 的优先兑」），其次站点勾选线
//（面板保留站点推荐的那条），其余按画质降序、再按站点权重。只影响兑票先后，
// 不改变线路展示排序——展示序由 lineScore 与 App 侧的官方组画质排序共同决定。
function ticketRedeemOrder(a, b) {
  var qa = lineQuality(lineLabel(a)), qb = lineQuality(lineLabel(b));
  var fa = qa >= 2160, fb = qb >= 2160;
  if (fa !== fb) return fa ? -1 : 1;
  var sa = !!((a || {}).selected), sb = !!((b || {}).selected);
  if (sa !== sb) return sa ? -1 : 1;
  if (qa !== qb) return qb - qa;
  return lineScore(b) - lineScore(a);
}

// resolveLinesSet(episodeToken, full) -> { lines, tickets, redeemed, complete, ticketLines }
// mode='start'：起播快速路径——未登录时有直链零兑票、没直链至多兑 1 张票
// 先播起来；登录会话（mode='account'）改为按面板口径兑 1 张官方票，默认
// 地址落在官方线（2026-12-03 真机反馈「切第二集又变三方线」，云机实测
// 单张兑票约 0.1~0.3s，可接受）；
// mode='full'：线路面板——按分值顺序兑票（官方票排最前优先兑现），
// 兑满 ROUTE_LIMIT 条即停。没兑到的票据挂在 pending 上，面板下次打开
// 时补兑（官方源因此能在缓存有效期内恢复，而不是等 20 分钟过期）。
function resolveLinesSet(episodeToken, mode) {
  // 线路列表按登录态下发（站点 12-04 起游客只给 1080P 专享线，登录才含
  // 4K 专享线）——resolve 必须带会话 cookie，否则登录用户的 4K 线永远
  // 拿不到（真机反馈「4K 源不出来」的根因）。ensureSession 失败不阻塞，
  // cookieHeader 为空时退化为匿名请求。
  ensureSession();
  var resp = apiGet('/v1/playback/resolve/' + escapePath(episodeToken), null, true);
  var options = listOf(resp && resp.line_options);
  var lines = [];
  var tickets = [];
  for (var i = 0; i < options.length; i++) {
    var line = options[i] || {};
    if (!line.resolved || trim(line.url) === '') {
      if (trim(line.url).indexOf('resolve://') === 0) tickets.push(line);
      continue;
    }
    if (!isDirectLine(line)) continue;
    line.official = false;
    lines.push(line);
  }
  // 面板模式（full）兑票按画质优先：站点权重把 4K 票排末位（如 992/999），
  // 预算只有 ROUTE_LIMIT 条时 4K 永远兑不到——线路面板与画质档就少了 4K
  //（真机反馈「4K 不出来」的根因）。勾选线仍最优先，保证面板里有站点
  // 推荐的那条；未登录的起播模式维持权重序，默认地址不变。
  // 登录用户起播也优先官方线：有凭据时先确保会话，确认处于登录会话再按
  // 面板口径（勾选线优先→画质降序→权重降序）兑 1 张官方票——官方线在
  // lineScore 里有 30000 加权，兑到即排首位，默认地址自然落在官方线。
  // 无凭据（从未登录）不建会话不兑票，保持零请求快速路径，切集照旧快；
  // 会话建立失败也回落快速路径，不连累起播。
  var startOfficial = false;
  if (mode === 'start' && trim((loadAccount() || {}).account) !== '') {
    startOfficial = ensureSession() && text(sessionState().mode) === 'account';
  }
  if (mode === 'full' || startOfficial) tickets.sort(ticketRedeemOrder);
  else tickets.sort(function (a, b) { return lineScore(b) - lineScore(a); });
  var budget = mode === 'start' ? ((lines.length > 0 && !startOfficial) ? 0 : 1) : ROUTE_LIMIT;
  var redeemed = 0;
  var pending = [];
  var failures = 0;
  for (var k = 0; k < tickets.length; k++) {
    // 预算按「兑到几条」计：兑失败不占名额，继续试下一条（4K 没额度时
    // 落到 1080P 官方票/直链），别让一次失败把本集卡死——「没额度后
    // 4K 兑不了、视频切不回来」的根因。连败 3 次视为会话或额度整体
    // 不可用，余票挂 pending，不再挨个打站点。
    if (redeemed >= budget) break;
    if (failures >= REDEEM_FAILURE_CAP) { pending.push(tickets[k]); continue; }
    var done = redeemTicket(tickets[k]);
    if (done) { lines.push(done); redeemed++; failures = 0; }
    else { pending.push(tickets[k]); failures++; }
  }
  lines.sort(function (a, b) { return lineScore(b) - lineScore(a); });
  return {
    lines: lines,
    redeemed: redeemed,
    pending: pending,
    complete: pending.length === 0
  };
}

function cacheLines(episodeID, set) {
  if (!episodeID) return;
  lineCache[episodeID] = { set: set, at: Date.now() };
  try { host.saveState(LINE_STATE_PREFIX + episodeID, JSON.stringify(set)); } catch (e) { /* 忽略 */ }
}

function cachedLines(episodeID) {
  var hit = lineCache[episodeID];
  if (hit && Date.now() - hit.at < LINE_TTL_MS) return hit.set;
  try {
    var raw = host.loadState(LINE_STATE_PREFIX + episodeID);
    if (!raw) return null;
    var parsed = JSON.parse(raw);
    var storedAt = parsed._at || 0;
    if (Date.now() - storedAt >= LINE_TTL_MS) return null;
    lineCache[episodeID] = { set: parsed.set || parsed, at: storedAt };
    return parsed.set || parsed;
  } catch (e) { return null; }
}

// ---------------------------------------------------------------- 对外接口

var CATEGORIES = [
  { id: '', name: '全部' },
  { id: 'short_drama', name: '短剧' },
  { id: 'series', name: '电视剧' },
  { id: 'movie', name: '电影' },
  { id: 'anime', name: '动画' },
  { id: 'variety', name: '综艺' }
];

function categories() {
  return CATEGORIES;
}

function catalogPage(pageNumber, category, query) {
  var page = pageNumber > 0 ? pageNumber : 1;
  if (page > 100) return { items: [], hasMore: false };
  var params = { page: String(page), limit: String(PAGE_SIZE) };
  var kind = trim(category);
  var keyword = trim(query);
  if (kind !== '') params.kind = kind;
  else if (keyword !== '') params.q = keyword;
  var resp = apiGet('/v1/browse/catalog', params, false);
  var items = dramasFromResp(resp);
  var pagination = resp && resp.pagination ? resp.pagination : {};
  return { items: items, hasMore: !!pagination.has_more };
}

function detail(sourceID) {
  var id = trim(sourceID);
  if (id === '' || id.length > 256) throw new Error('真果·鉴剧集标识无效');
  var data = apiGet('/v1/catalog/' + escapePath(id), null, false);
  if (!data || trim(data.title) === '') throw new Error('真果·鉴返回的详情不完整');
  // 社区跳过预设随详情下发，缓存供播放期 skipPreset 读取（剧级常量）。
  var preset = data.playback_skip_settings_preset;
  if (preset && (numberFrom(preset.intro_end_seconds, 0) > 0 || numberFrom(preset.outro_from_end_seconds, 0) > 0)) {
  	try { host.cacheSet('dp.skip.' + id, JSON.stringify(preset), 86400000); } catch (e) { /* 忽略 */ }
  }

  var episodes = [];
  var seenEpisode = {};
  var rawEpisodes = listOf(data.episodes);
  for (var i = 0; i < rawEpisodes.length; i++) {
    var ep = rawEpisodes[i] || {};
    if (trim(ep.token) === '' || trim(ep.id) === '' || seenEpisode[ep.id]) continue;
    seenEpisode[ep.id] = true;
    episodes.push(ep);
  }

  var epCount = numberFrom(data.available_episode_count, 0);
  if (epCount <= 0) epCount = numberFrom(data.current_episode_count, 0);
  if (epCount <= 0) epCount = numberFrom(data.episode_count, 0);
  if (epCount <= 0) epCount = episodes.length - extraCount(episodes);
  var total = numberFrom(data.total_episode_count, 0);
  if (total <= 0) total = epCount;
  var batch = batchTotal(episodes);
  if (batch > total) total = batch;
  total = trimExtras(total, episodes);
  var status = releaseStatus(data.update_status, !!data.is_completed, data.episode_progress_text);
  var shown = batch > 0 ? total : (status === 'ongoing' && epCount > 0 ? epCount : total);

  var cover = trim(data.poster_url);
  var drama = {
    id: host.dramaId(id),
    source: host.source,
    sourceId: id,
    title: truncate(data.title, 256),
    name: truncate(data.title, 256),
    desc: truncate(data.description, 12000),
    intro: truncate(data.description, 12000),
    cover: cover,
    coverUrl: cover,
    image: cover,
    pic: cover,
    poster: cover,
    remark: text(data.episode_progress_text),
    tags: buildTags(data.genres, data.area, data.year, data.remarks, ''),
    actors: listOf(data.actors),
    channelName: CHANNEL,
    category: kindLabel(data.content_kind),
    contentKind: contentKind(data.content_kind),
    episodeCount: shown,
    totalEpisode: shown,
    releaseStatus: status
  };

  var chapters = [];
  for (var c = 0; c < episodes.length; c++) {
    var episode = episodes[c];
    var num = episodeNumber(episode.number, c + 1);
    var title = trim(episode.title) || ('第' + num + '集');
    var chapter = {
      id: host.chapterId(id, String(episode.id)),
      source: host.source,
      title: title,
      currentEpisode: num,
      videoUrl: '',
      pageUrl: baseURL() + '/player/' + escapePath(id),
      referer: baseURL() + '/',
      episodeId: trim(episode.id),
      token: trim(episode.token)
    };
    // 首集按面板口径解析（官方线优先，至多兑 ROUTE_LIMIT 张票），
    // 保证详情默认地址落在官方线；全量兑票改由线路面板按需补齐。
    if (c === 0 && trim(episode.token) !== '') {
      try {
        var set = resolveLinesSet(episode.token, 'full');
        if (set.lines.length > 0) {
          chapter.videoUrl = set.lines[0].url;
          cacheLines(trim(episode.id), set);
        }
      } catch (e) { /* 首集解析失败不影响详情返回 */ }
    }
    chapters.push(chapter);
  }
  chapters.sort(function (a, b) { return a.currentEpisode - b.currentEpisode; });
  if (chapters.length === 0) throw new Error('真果·鉴未返回可播放分集');
  return { drama: drama, chapters: chapters };
}

function search(pageNumber, query) {
  var keyword = trim(query);
  if (keyword === '') return { items: [], hasMore: false };
  var resp = apiGet('/v1/browse/catalog', { page: '1', limit: String(PAGE_SIZE), q: keyword }, false);
  var items = dramasFromResp(resp);
  var lower = keyword.toLowerCase();
  var matched = [];
  for (var i = 0; i < items.length; i++) {
    if (text(items[i].title).toLowerCase().indexOf(lower) >= 0) matched.push(items[i]);
  }
  return { items: matched.length > 0 ? matched : items, hasMore: false };
}

// 搜索联想：返回联想词字符串数组（对齐通用 moduleSuggester 的 []string 契约）。
// 带直达播放的完整建议（variantId/directPlayable）仍由 Go 的 suggest action 提供。
function suggestions(query) {
  var keyword = trim(query);
  if (keyword === '') return [];
  var resp = apiGet('/v1/suggest', { q: keyword, limit: '8' }, false);
  var rows = listOf(resp && resp.suggestions);
  var out = [];
  var seen = {};
  for (var i = 0; i < rows.length; i++) {
    var label = trim((rows[i] || {}).label);
    if (label === '' || label.length > 96 || seen[label]) continue;
    seen[label] = true;
    out.push(label);
    if (out.length >= 8) break;
  }
  return out;
}

function findEpisodeToken(detailID, episodeID) {
  var data = apiGet('/v1/catalog/' + escapePath(detailID), null, false);
  var rows = listOf(data && data.episodes);
  for (var i = 0; i < rows.length; i++) {
    var ep = rows[i] || {};
    if (trim(ep.id) === episodeID && trim(ep.token) !== '') return trim(ep.token);
  }
  return '';
}

function resolveMedia(task) {
  var input = task || {};
  var chapter = input.chapter || {};
  var dramaID = trim(input.dramaId);
  var separator = dramaID.indexOf(':');
  var detailID = separator >= 0 ? dramaID.slice(separator + 1) : dramaID;
  var chapterID = trim(chapter.id);
  var colon = chapterID.lastIndexOf(':');
  var episodeID = colon >= 0 ? chapterID.slice(colon + 1) : trim(chapter.episodeId);

  // 优先用 chapter 里已带的直链（详情首集解析产物）。
  var address = trim(chapter.videoUrl);
  if (address !== '' && address.indexOf('http') === 0) {
    return host.prepareWebMedia({ url: address, referer: baseURL() + '/' }, CHANNEL);
  }

  // 缓存命中：线路表直接复用（零网络）。
  if (episodeID !== '') {
    var cached = cachedLines(episodeID);
    if (cached && cached.lines && cached.lines.length > 0) {
      return mediaFromLines(cached.lines.slice(0, ROUTE_LIMIT));
    }
  }

  // 全链：详情反查 token → 快速起播（至多兑 1 张票，有直链零兑票）。
  // 未兑完的票据留给线路面板补兑，起播不再串行兑光全部票据——
  // 那是「换集要转半天圈」的主要成因。
  var token = trim(chapter.token) || (detailID && episodeID ? findEpisodeToken(detailID, episodeID) : '');
  if (token === '') throw new Error('真果·鉴未找到当前分集的播放票据');
  var set = resolveLinesSet(token, 'start');
  if (set.lines.length === 0) throw new Error('真果·鉴：本集官方线路兑换失败（可能额度不足），请稍后重试或切换其他线路');
  if (episodeID !== '') cacheLines(episodeID, set);
  return mediaFromLines(set.lines.slice(0, ROUTE_LIMIT));
}

function mediaFromLines(lines) {
  var primary = lineToMedia(lines[0]);
  // official 随首线下发：官方线通常排第一，漏传会让起播线路表的官方
  // 分组缺席（面板把官方线当三方线平铺）。
  var prepared = host.prepareWebMedia({ url: primary.url, referer: primary.referer, label: primary.label, quality: primary.quality, official: primary.official }, CHANNEL);
  var variants = [];
  for (var i = 1; i < lines.length; i++) {
    var next = lineToMedia(lines[i]);
    if (next.url === primary.url) continue;
    variants.push({ url: next.url, referer: next.referer, label: next.label, quality: next.quality, official: next.official });
  }
  if (variants.length > 0) prepared.variants = variants;
  return prepared;
}

// 跳过片头片尾预设：resolve 阶段调用，返回整数秒（消费侧 +0.5 进位）。
function skipPreset(task) {
  var input = task || {};
  var detailID = stripDramaID(input.dramaId);
  if (detailID === '') return { introSec: 0, outroSec: 0 };
  var raw = host.cacheGet('dp.skip.' + detailID);
  if (!raw) {
    // 缓存未命中：拉一次详情补缓存（调试/冷启动路径）。
    try {
      var data = apiGet('/v1/catalog/' + escapePath(detailID), null, false);
      var preset = data && data.playback_skip_settings_preset;
      if (preset) {
        raw = JSON.stringify(preset);
        host.cacheSet('dp.skip.' + detailID, raw, 86400000);
      }
    } catch (e) { return { introSec: 0, outroSec: 0 }; }
  }
  if (!raw) return { introSec: 0, outroSec: 0 };
  try {
    var parsed = JSON.parse(raw);
    // 返回原始秒（可含小数），Go 侧统一做 +0.5 进位，避免双重进位。
    return {
      introSec: numberFrom(parsed.intro_end_seconds, 0),
      outroSec: numberFrom(parsed.outro_from_end_seconds, 0)
    };
  } catch (e) { return { introSec: 0, outroSec: 0 }; }
}

// ---------------------------------------------------------------- 首页板块 / 追剧周表

// /v1/feed/home 的板块按 priority 降序，剧卡走 cardToDrama。
// 12-04 实测：站点资源中心快照在两套组成间跳动（8 板块 / 3 板块交替出现，
// generated_at 每次重新生成），同一秒内两次请求可能拿到不同快照——
// 首页标签用一份快照、点板块又现拉另一份，就会出现「板块不存在」。
// homeSection 找不到板块时强制重拉一次再找，仍找不到才报错。
var FEED_HOME_CACHE_KEY = 'dp.feedhome';
// 30 分钟：旧值 5 分钟会让几乎每次冷启动都重拉 /v1/feed/home（宿主缓存
// 虽落盘但很快过期），首页板块「晚一步弹出」。放宽后冷启动多数直接命中
// 快照；Dart 侧另有 7 天板块种子兜底先渲染。
var FEED_HOME_CACHE_TTL = 30 * 60 * 1000;

function feedHome(force) {
  if (force !== true) {
    var cached = scCacheGetJson(FEED_HOME_CACHE_KEY);
    if (cached !== null && cached && typeof cached === 'object') return cached;
  }
  var resp = apiGet('/v1/feed/home', {}, false);
  if (resp && typeof resp === 'object') scCacheSetJson(FEED_HOME_CACHE_KEY, resp, FEED_HOME_CACHE_TTL);
  return resp;
}

function homeFeed(force) {
  var resp = feedHome(force === true);
  var sections = listOf(resp && resp.sections);
  var out = [];
  for (var i = 0; i < sections.length; i++) {
    var section = sections[i] || {};
    var cards = listOf(section.cards);
    var items = [];
    for (var j = 0; j < cards.length; j++) {
      var drama = cardToDrama(cards[j]);
      if (drama) items.push(drama);
    }
    if (items.length === 0) continue;
    var browse = section.browse || {};
    var params = browse.params || {};
    var hasMore = false;
    for (var key in params) { if (Object.prototype.hasOwnProperty.call(params, key)) { hasMore = true; break; } }
    if (trim(browse.path) !== '') hasMore = true;
    out.push({
      id: trim(section.id),
      title: trim(section.title),
      subtitle: trim(section.subtitle),
      type: trim(section.type),
      role: trim(section.role),
      priority: numberFrom(section.priority, 0),
      count: items.length,
      moreLabel: trim(browse.label),
      hasMore: hasMore,
      items: items
    });
  }
  out.sort(function (a, b) { return b.priority - a.priority; });
  if (out.length === 0) throw new Error('没有可用的板块');
  var expiresAt = 0;
  if (resp && resp.expires_at) {
    var parsed = Date.parse(resp.expires_at);
    if (!isNaN(parsed)) expiresAt = parsed;
  }
  return { items: out, expiresAt: expiresAt };
}

function homeSection(sectionID, pageNumber) {
  var page = pageNumber > 0 ? pageNumber : 1;
  // 先取主页找 browse 描述，再按 path/params 翻页。
  // 用与 homeFeed 相同的缓存快照；找不到板块时强制重拉一次再找
  //（站点快照跳动时，首页标签来自旧快照、板块查找现拉新快照会错位）。
  var home = feedHome(false);
  var sections = listOf(home && home.sections);
  var target = null;
  for (var i = 0; i < sections.length; i++) {
    if (trim((sections[i] || {}).id) === trim(sectionID)) { target = sections[i]; break; }
  }
  if (!target) {
    home = feedHome(true);
    sections = listOf(home && home.sections);
    for (var k = 0; k < sections.length; k++) {
      if (trim((sections[k] || {}).id) === trim(sectionID)) { target = sections[k]; break; }
    }
  }
  if (!target) throw new Error('板块不存在');
  var browse = target.browse || {};
  var params = {};
  var source = browse.params || {};
  for (var key in source) {
    if (!Object.prototype.hasOwnProperty.call(source, key)) continue;
    var value = source[key];
    if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') params[key] = value;
  }
  params.page = page;
  if (params.limit === undefined) params.limit = PAGE_SIZE;
  var path = trim(browse.path) || '/v1/browse/catalog';
  var resp = apiGet(path, params, false);
  var cards = listOf(resp && resp.cards);
  var items = [];
  for (var j = 0; j < cards.length; j++) {
    var drama = cardToDrama(cards[j]);
    if (drama) items.push(drama);
  }
  var pagination = resp && resp.pagination ? resp.pagination : {};
  return { items: items, hasMore: !!pagination.has_more, page: page };
}

function calendarEpisodeLabel(raw) {
  var s = text(raw);
  var m = s.match(/第\s*(\d{1,4})\s*[集期]/);
  if (m) return parseInt(m[1], 10);
  m = s.match(/(?:全|更新至)\s*(\d{1,4})\s*集/);
  return m ? parseInt(m[1], 10) : 0;
}

var WEEK_LABELS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

function homeCalendar(force) {
  var resp = apiGet('/v1/watch-calendar', {}, false);
  var days = listOf(resp && resp.days);
  var out = [];
  for (var i = 0; i < days.length; i++) {
    var day = days[i] || {};
    var groups = day.groups || {};
    var items = [];
    var seen = {};
    for (var gkey in groups) {
      if (!Object.prototype.hasOwnProperty.call(groups, gkey)) continue;
      var group = groups[gkey] || {};
      var preview = listOf(group.preview);
      for (var j = 0; j < preview.length; j++) {
        var row = preview[j] || {};
        var id = trim(row.id) || trim(row.variant_id);
        if (id === '' || trim(row.title) === '' || seen[id]) continue;
        seen[id] = true;
        var drama = cardToDrama({ id: id, title: row.title, content_kind: row.content_kind,
          poster_url: row.poster_url, year: row.year, heat_value: row.heat_score,
          remarks: row.latest_episode_label });
        if (!drama) continue;
        var eps = calendarEpisodeLabel(row.latest_episode_label);
        if (eps > 0) { drama.episodeCount = eps; drama.totalEpisode = eps; }
        if (trim(row.season_label) !== '') drama.tags.push(row.season_label);
        if (row.forecast && trim(row.forecast.label) !== '') drama.tags.push(trim(row.forecast.label));
        items.push(drama);
      }
    }
    if (items.length === 0) continue;
    var label = trim(day.label);
    if (label === '' && trim(day.date) !== '') {
      var d = new Date(trim(day.date));
      if (!isNaN(d.getTime())) label = WEEK_LABELS[d.getDay()];
    }
    out.push({ date: trim(day.date), label: label, items: items });
  }
  out.sort(function (a, b) { return a.date < b.date ? -1 : (a.date > b.date ? 1 : 0); });
  if (out.length === 0) throw new Error('本周还没有可追的更新');
  return { days: out };
}

// 线路面板：按播放任务反查 token，全量解析线路（含官方票据兑换）。
function routes(task) {
  var input = task || {};
  var chapter = input.chapter || {};
  var dramaID = trim(input.dramaId);
  var separator = dramaID.indexOf(':');
  var detailID = separator >= 0 ? dramaID.slice(separator + 1) : dramaID;
  var chapterID = trim(chapter.id);
  var colon = chapterID.lastIndexOf(':');
  var episodeID = colon >= 0 ? chapterID.slice(colon + 1) : trim(chapter.episodeId);

  var cached = episodeID !== '' ? cachedLines(episodeID) : null;
  if (cached && cached.lines && cached.lines.length > 0) {
    // 起播快速路径留下的未兑票据在这里补兑：官方源在缓存有效期内就能
    // 恢复，不用等 20 分钟过期。1 分钟节流防连点反复打站点。
    if (cached.pending && cached.pending.length > 0 && Date.now() - (cached.retriedAt || 0) > 60000) {
      cached.retriedAt = Date.now();
      redeemPending(cached);
      cacheLines(episodeID, cached);
    }
    return linesToMedia(cached.lines.slice(0, ROUTE_LIMIT));
  }
  var token = trim(chapter.token) || (detailID && episodeID ? findEpisodeToken(detailID, episodeID) : '');
  if (token === '') return [];
  var set = resolveLinesSet(token, 'full');
  if (set.lines.length === 0) return [];
  if (episodeID !== '') cacheLines(episodeID, set);
  return linesToMedia(set.lines.slice(0, ROUTE_LIMIT));
}

// 补兑遗留票据：官方线分值最高，补满 ROUTE_LIMIT 条官方线即停；
// 仍失败的票据留在 pending，下次面板打开再试。补兑顺序同样按画质优先
//（ticketRedeemOrder）——起播快速路径留下的 pending 若按权重序补兑，
// 4K 票照样排末位轮不到。
function redeemPending(set) {
  var officials = 0;
  for (var i = 0; i < set.lines.length; i++) {
    if (set.lines[i].official) officials++;
  }
  set.pending.sort(ticketRedeemOrder);
  var failed = [];
  var failures = 0;
  while (set.pending.length > 0 && officials < ROUTE_LIMIT && failures < REDEEM_FAILURE_CAP) {
    var ticket = set.pending.shift();
    var done = redeemTicket(ticket);
    if (done) { set.lines.push(done); officials++; failures = 0; }
    else { failed.push(ticket); failures++; }
  }
  set.pending = failed.concat(set.pending);
  set.lines.sort(function (a, b) { return lineScore(b) - lineScore(a); });
  set.complete = set.pending.length === 0;
}

function linesToMedia(lines) {
  var out = [];
  for (var i = 0; i < lines.length; i++) out.push(lineToMedia(lines[i]));
  return out;
}

// 带直达播放目标的搜索建议（对齐 Go nativeSuggestion 契约）。
function suggestDirect(query) {
  var keyword = trim(query);
  if (keyword === '') return [];
  var resp = apiGet('/v1/suggest', { q: keyword, limit: '8' }, false);
  var rows = listOf(resp && resp.suggestions);
  var out = [];
  var seen = {};
  for (var i = 0; i < rows.length; i++) {
    var row = rows[i] || {};
    var label = trim(row.label);
    if (label === '' || label.length > 96 || seen[label]) continue;
    seen[label] = true;
    var target = row.target || {};
    var prompt = trim(row.prompt) || trim(row.action && row.action.prompt);
    var variantID = trim(target.variant_id);
    out.push({
      label: label,
      subtitle: trim(row.subtitle),
      intent: trim(row.intent),
      variantId: variantID,
      directPlayable: !!target.direct_playable && variantID !== '',
      prompt: prompt
    });
    if (out.length >= 8) break;
  }
  return out;
}

// ---------------------------------------------------------------- 弹幕（时评）

var DANMAKU_WINDOW_MS = 30000;
var DANMAKU_MAX_MS = 24 * 3600 * 1000;
var DANMAKU_CACHE_PREFIX = 'dp.danmaku.';
// 单次 danmaku() 调用最多续翻页数：首窗速度优先（1 页即回），全量靠后续
// 播放窗口逐次补齐；DANMAKU_MAX_PAGES 是缓存生命周期内累计翻页安全上限
// （正常剧 25 页内拉完，防异常回执游标永远续下去）。
var DANMAKU_PAGES_PER_CALL = 4;
var DANMAKU_MAX_PAGES = 50;

function stripDramaID(id) {
  var value = trim(id);
  var pos = value.indexOf(':');
  return pos >= 0 ? value.slice(pos + 1) : value;
}

// chapter.ID 形如 source:dramaID:episodeID，取最后一段作 episodeID。
function stripChapterID(id) {
  var value = trim(id);
  var pos = value.lastIndexOf(':');
  return pos >= 0 ? value.slice(pos + 1) : value;
}

// 弹幕身份：series = dramaID 裸 ID，video = chapter.ID 的末段（分集 ID）。
function danmakuIds(task) {
  var input = task || {};
  var chapter = input.chapter || {};
  var series = stripDramaID(input.dramaId);
  var video = stripChapterID(chapter.id);
  if (series === '' || video === '' || series.length > 256 || video.length > 256) return null;
  return { series: series, video: video };
}

function cleanDanmakuText(raw) {
  var s = text(raw);
  var out = '';
  for (var i = 0; i < s.length; i++) {
    var code = s.charCodeAt(i);
    if (code < 32 || code === 0x2028 || code === 0x2029) out += ' ';
    else out += s.charAt(i);
  }
  out = trim(out.replace(/\s+/g, ' '));
  var chars = [];
  for (var j = 0; j < out.length; j++) chars.push(out.charAt(j));
  return chars.length > 180 ? chars.slice(0, 180).join('') + '…' : out;
}

function positionMS(raw) {
  var seconds = numberFrom(raw, -1);
  if (seconds < 0 || seconds > 7 * 24 * 3600) return -1;
  return Math.floor(seconds * 1000);
}

// 渐进翻页拉全量时评，过滤出当前集的弹幕；已拉条目与游标一并缓存 10 分钟。
// 单次调用最多翻 DANMAKU_PAGES_PER_CALL 页保首窗速度，后续每次 danmaku()
// 窗口从缓存游标续翻，直到 has_more 为止——弹幕量随播放时长逐渐补齐到全量。
function fetchComments(series, video) {
  var cacheKey = DANMAKU_CACHE_PREFIX + series + '\u0000' + video;
  var state = null;
  var cached = host.cacheGet(cacheKey);
  if (cached) {
    try {
      var parsed = JSON.parse(cached);
      // 旧版缓存是纯数组：视为失效，按全新拉取重建。
      if (parsed && typeof parsed === 'object' && parsed.items) state = parsed;
    } catch (e) { /* 忽略坏缓存 */ }
  }
  if (!state) state = { items: [], cursor: '', complete: false, pages: 0 };
  if (state.complete) return state.items;

  var seen = {};
  for (var s = 0; s < state.items.length; s++) seen[state.items[s].id] = true;

  for (var page = 0; page < DANMAKU_PAGES_PER_CALL; page++) {
    // limit 100：首窗弹幕从最多 4 页串行降到 1 页，弹幕出得更快；
    // 服务端按回显 limit 生效，翻页循环对 has_more 兜底不受影响。
    var params = { variant_id: series, limit: '100', include_folded: 'true' };
    if (state.cursor !== '') params.cursor = state.cursor;
    // 时评（弹幕）与线路同按登录态下发：不带会话 cookie 时游客只看到
    // 普通剧评（无 playback_context），登录用户的时评弹幕全被漏掉——
    // 真机反馈「弹幕少」的根因。带会话后匿名退化为游客口径，无副作用。
    var resp = apiGet('/v1/comments', params, true);
    var rows = listOf(resp && resp.results);
    for (var i = 0; i < rows.length; i++) {
      var row = rows[i] || {};
      // 折叠条目（status='folded'）官方 App 同样计入弹幕：2026-12-04 实测
      // 服务端无论是否带 include_folded 都回传折叠条（约占总数三分之一），
      // 此前只收 visible 把它们全丢了，是「弹幕少」的另一根因。
      if ((row.status !== 'visible' && row.status !== 'folded') ||
          trim(row.id) === '' || seen[row.id]) continue;
      var playback = row.metadata && row.metadata.playback_context;
      if (!playback || trim(playback.episode_id) !== video) continue;
      var ms = positionMS(playback.position_seconds);
      if (ms < 0) continue;
      var clean = cleanDanmakuText(row.content);
      if (clean === '') continue;
      seen[row.id] = true;
      state.items.push({ id: row.id, text: clean, timeMs: ms });
    }
    state.pages++;
    var next = typeof resp.next_cursor === 'string' ? resp.next_cursor : '';
    if (!resp.has_more || next === '' || next === state.cursor) {
      state.complete = true;
      break;
    }
    state.cursor = next;
    if (state.pages >= DANMAKU_MAX_PAGES) {
      state.complete = true;
      break;
    }
  }

  state.items.sort(function (a, b) { return a.timeMs - b.timeMs; });
  try { host.cacheSet(cacheKey, JSON.stringify(state), 600000); } catch (e) { /* 忽略 */ }
  return state.items;
}

function danmaku(series, video, startMS, durationMS) {
  var start = numberFrom(startMS, -1);
  var duration = numberFrom(durationMS, 0);
  if (trim(series) === '' || trim(video) === '' || series.length > 256 || video.length > 256) {
    throw new Error('弹幕请求参数无效');
  }
  if (start < 0 || duration <= start || duration > DANMAKU_MAX_MS) {
    throw new Error('弹幕时间范围无效');
  }
  var items = fetchComments(series, video);
  var next = start + DANMAKU_WINDOW_MS;
  var pageItems = [];
  var truncated = false;
  for (var i = 0; i < items.length; i++) {
    var ms = items[i].timeMs;
    if (ms < start || ms >= duration) continue;
    if (pageItems.length === 90) { truncated = true; break; }
    pageItems.push(items[i]);
  }
  if (truncated) {
    if (pageItems.length > 0) {
      var edge = pageItems[pageItems.length - 1].timeMs + DANMAKU_WINDOW_MS;
      if (edge > next) next = edge;
    }
  } else {
    for (var k = 0; k < items.length; k++) {
      var e = items[k].timeMs + DANMAKU_WINDOW_MS;
      if (e > next) next = e;
    }
  }
  if (next > duration) next = duration;
  if (next <= start) next = start + 1;
  pageItems.sort(function (a, b) { return a.timeMs - b.timeMs; });
  return { episodeId: video, items: pageItems, startMs: start, nextMs: next, total: items.length };
}

// ---------------------------------------------------------------- 账号（登录）

// account(command, payload)：站源账号能力（对齐核心 app_source_account.go 契约，
// command ∈ info/login/logout/captcha/favorites/history）。登录走
// POST /v1/users/password/login（body {account, password}，无验证码、不需要滑块），
// 成功后会话 cookie 进 jar、凭据只落本机模块状态（dp.acct），不进备份明文、不上报。
// 额度查询（GET /v1/users/me/quota?view=summary）：登录与游客会话都可查，
// 返回 used/reserved/limit/remaining_tokens 与 reset_at。仅在已有会话时查——
// 没有会话不为查额度专门建会话；60 秒内存缓存兜住模块卡片反复拉取；
// 失败静默省略，不阻塞账号快照。
var quotaCache = { at: 0, data: null };
function quotaSummary() {
  if (cookieHeader() === '') return null;
  var now = Date.now();
  if (now - quotaCache.at < 60000 && quotaCache.at > 0) return quotaCache.data;
  try {
    var resp = apiGet('/v1/users/me/quota', { view: 'summary' }, true);
    if (!resp || typeof resp !== 'object') return null;
    var limit = numberFrom(resp.limit_tokens, -1);
    var remaining = numberFrom(resp.remaining_tokens, -1);
    if (limit < 0 || remaining < 0) return null;
    quotaCache = {
      at: now,
      data: {
        limit: limit,
        remaining: remaining,
        used: numberFrom(resp.used_tokens, 0),
        reserved: numberFrom(resp.reserved_tokens, 0),
        resetAt: text(resp.reset_at),
        guest: resp.authenticated === false
      }
    };
    return quotaCache.data;
  } catch (e) { return null; }
}

// 进度回写（POST /v1/users/me/library/sync）：把真果鉴里的观看进度上报到
// 懂片帝云端观看历史——官方 App/网页端可见，换设备可续播。站点是 op 队列
// 协议：body {ops:[{op_id,type:'history_upsert',payload:{...}}]}，回执
// {accepted_op_ids:[...]}，服务端按 op_id 去重。payload 字段对齐站点前端
// _R 序列化（2026-12 前端包核对）：variant_id/title/poster_url/content_kind/
// episode_number/episode_label/position_seconds/duration_seconds/progress/
// watched_at。仅在已有会话时上报——没有会话不专门建会话（与额度查询同口径）；
// 会话失效且凭据在落盘时重登一次再试；失败抛错由 App 静默吞掉，不打扰播放。
function progressReport(input) {
  if (cookieHeader() === '') return { skipped: true };
  var id = text(input.id || input.variantId);
  var episode = numberFrom(input.episode, 0);
  var durationMs = numberFrom(input.durationMs, 0);
  var positionMs = numberFrom(input.positionMs, 0);
  if (id === '' || episode < 1 || durationMs <= 0 || positionMs < 0) {
    throw new Error('真果·鉴：进度回写参数无效');
  }
  var posSec = Math.round(positionMs / 1000);
  var durSec = Math.round(durationMs / 1000);
  // watched_at 兼容毫秒时间戳与 ISO 字符串两种入参，解析不出按当前时间。
  var watchedIso = '';
  var watchedRaw = text(input.updatedAt);
  if (watchedRaw !== '') {
    var watchedTs = numberFrom(watchedRaw, 0);
    if (watchedTs > 0) {
      watchedIso = new Date(watchedTs).toISOString();
    } else if (Number.isFinite(Date.parse(watchedRaw))) {
      watchedIso = new Date(watchedRaw).toISOString();
    }
  }
  if (watchedIso === '') watchedIso = new Date(Date.now()).toISOString();
  // op_id 确定性生成（FNV-1a，对齐站点前端算法）：同一分钟内同一位置的
  // 重试只算一条（服务端去重）；换分钟或换位置生成新 id，不影响正常上报。
  var opSeed = id + ':' + episode + ':' + posSec + ':' + Math.floor(Date.now() / 60000);
  var hash = 2166136261;
  for (var i = 0; i < opSeed.length; i++) {
    hash ^= opSeed.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  var op = {
    op_id: 'zj' + (hash >>> 0).toString(36),
    type: 'history_upsert',
    payload: {
      variant_id: id,
      title: text(input.title),
      poster_url: text(input.cover),
      content_kind: 'series',
      episode_number: episode,
      episode_label: '第 ' + episode + ' 集',
      position_seconds: posSec,
      duration_seconds: durSec,
      progress: durSec > 0 ? Math.min(100, Math.round((posSec / durSec) * 100)) : 0,
      watched_at: watchedIso
    }
  };
  var send = function () {
    return apiPost('/v1/users/me/library/sync', { ops: [op] }, true);
  };
  var resp;
  try {
    resp = send();
  } catch (err) {
    if (String((err && err.message) || '').indexOf('HTTP 401') === -1) throw err;
    var acct = loadAccount();
    if (trim(acct.account) === '' || trim(acct.password) === '') throw err;
    resetSession();
    try {
      loginWithAccount(trim(acct.account), trim(acct.password));
    } catch (reloginErr) {
      throw new Error('真果·鉴：登录已过期且自动重登失败，请重新登录');
    }
    resp = send();
  }
  var accepted = resp && typeof resp === 'object' &&
    Object.prototype.toString.call(resp.accepted_op_ids) === '[object Array]'
    ? resp.accepted_op_ids.length
    : 0;
  return { ok: true, accepted: accepted };
}

function account(command, payload) {
  var action = trim(command).toLowerCase();
  // 兼容旧版 App 的 info 调用漏传 command（0.2.119 及更早）：空动作按查
  // 状态处理，避免「未知账号动作」把登录入口整个堵死。新版 App 已补传。
  if (action === '') action = 'info';
  var input = payload || {};
  if (action === 'info') {
    var state = sessionState();
    var loggedIn = text(state.mode) === 'account' && cookieHeader() !== '';
    return {
      loggedIn: loggedIn,
      guest: text(state.mode) === 'anon',
      name: loggedIn ? text(state.account) : '',
      hint: loggedIn ? '' : '登录后官方线路配额更高；没有账号也可以直接用游客会话观看。',
      // 注册入口：站点注册是网页弹窗（账号+密码+SVG 图形验证码），App 内
      // 暂不做验证码渲染，先引导到浏览器注册；App 侧检测到合法链接即显示
      // 「没有账号？在浏览器中注册」。
      registerUrl: 'http://lb-hfqy176b-sv0gon4amyj5dpr8.clb.jb-tencentclb.com/wx/rt37cn/pAcgA1',
      captcha: '',
      // 云端追剧/观看历史：登录后 App 账号菜单出现「云端追剧/观看历史」入口，
      // 数据动作走本文件 account('favorites'/'history')。
      // 进度回写（progressSync）：App 播放时把观看进度透传给本动作，
      // 上报到懂片帝云端观看历史（官方 App/网页端可见、换设备可续播）。
      features: ['cloudShelf', 'progressSync'],
      // 播放额度（登录/游客会话都可查）：App 账号菜单展示剩余量与重置时间；
      // 没有会话或查询失败时缺省，App 按无额度数据处理。
      quota: quotaSummary(),
      fields: [
        { key: 'account', label: '账号', type: 'text', required: true },
        { key: 'password', label: '密码', type: 'password', required: true }
      ]
    };
  }
  if (action === 'login') {
    var user = trim(input.account || input.identifier);
    var pass = text(input.password);
    if (user === '' || pass === '') throw new Error('真果·鉴：请填写账号和密码');
    loginWithAccount(user, pass);
    return account('info');
  }
  if (action === 'logout') {
    saveAccount({});
    resetSession();
    return account('info');
  }
  if (action === 'captcha') {
    throw new Error('真果·鉴：本站源登录无需验证码');
  }
  // 动作名在入口统一转小写，这里按小写比较（App 侧传 progressUpdate）。
  if (action === 'progressupdate') return progressReport(input);
  // 账号数据动作：追剧书架（favorites）/观看历史（history）。站点接口为
  // GET /v1/users/me/favorites、GET /v1/users/me/history，需登录会话
  //（游客会话打过去是 401 User session is required，实测确认）。回执解析成
  // App 云端追剧页约定的 {items:[...]}；站点真实字段名待真机回验校正，
  // 先按常见命名兼容映射。
  if (action === 'favorites' || action === 'history') {
    var shelfState = sessionState();
    if (!(text(shelfState.mode) === 'account' && cookieHeader() !== '')) {
      // 会话 cookie 丢失但凭据还在落盘：按凭据重登一次再继续，不直接拒绝。
      var shelfAcct0 = loadAccount();
      if (text(shelfState.mode) === 'account' && trim(shelfAcct0.account) !== '' && trim(shelfAcct0.password) !== '') {
        resetSession();
        try {
          loginWithAccount(trim(shelfAcct0.account), trim(shelfAcct0.password));
        } catch (relogin0Err) {
          throw new Error('真果·鉴：登录已过期且自动重登失败，请重新登录');
        }
      } else {
        throw new Error('真果·鉴：追剧书架和观看历史需要先登录账号');
      }
    }
    var shelfPath = action === 'history' ? '/v1/users/me/history' : '/v1/users/me/favorites';
    var shelfResp;
    try {
      shelfResp = apiGet(shelfPath, {}, true);
    } catch (shelfErr) {
      // 会话失效（401 User session is required）：服务端会话过期，或 jar 被
      // 游客会话覆盖。清态按落盘凭据重登一次再试；无凭据或重试仍失败则
      // 明确引导重新登录，不把原始 401 直接抛给界面。
      var shelfAcct = loadAccount();
      if (String(shelfErr && shelfErr.message || '').indexOf('HTTP 401') === -1 ||
          trim(shelfAcct.account) === '' || trim(shelfAcct.password) === '') {
        throw new Error('真果·鉴：登录已过期，请在账号菜单重新登录');
      }
      resetSession();
      try {
        loginWithAccount(trim(shelfAcct.account), trim(shelfAcct.password));
      } catch (reloginErr) {
        throw new Error('真果·鉴：登录已过期且自动重登失败，请重新登录');
      }
      shelfResp = apiGet(shelfPath, {}, true);
    }
    return { items: dpShelfItems(shelfResp) };
  }
  throw new Error('真果·鉴：未知账号动作 ' + action);
}

// 把站点收藏/历史回执解析成 App 云端追剧页的 items 条目：
// {id,title,cover,episodes,updatedAt,episode,positionMs}。字段按站点真实
// 回执收敛（2026-12 真机 + 站点前端包核对）：收藏与历史条目均为
// variant_id/title/poster_url/updated_at（ISO 字符串），历史另有
// episode_number/episode_label 与 position_seconds/duration_seconds（秒）；
// 卡片兜底字段在 row.card 下（card.title/card.poster_url）。updatedAt 按
// App 契约返回毫秒（红果模块同口径）；换算不出 2020 年以后的值一律置 0，
// 界面不外显 1970 日期。数组直出或包在 items/list/records/data 下均可。
function dpShelfItems(data) {
  var list = null;
  if (Object.prototype.toString.call(data) === '[object Array]') {
    list = data;
  } else if (data && typeof data === 'object') {
    var cand = data.items || data.list || data.records ||
      (data.data && (data.data.items || data.data.list || data.data.records));
    if (Object.prototype.toString.call(cand) === '[object Array]') list = cand;
  }
  if (!list) return [];
  var out = [];
  for (var i = 0; i < list.length; i++) {
    var row = list[i];
    if (!row || typeof row !== 'object') continue;
    var card = row.card && typeof row.card === 'object' ? row.card : {};
    var id = text(row.variant_id || row.variantId || row.id);
    if (id === '') continue;
    out.push({
      id: id,
      title: text(row.title || card.title),
      cover: text(row.poster_url || card.poster_url || row.cover || row.cover_url),
      episodes: numberFrom(row.episodes || row.total_episodes || row.episode_count, 0),
      updatedAt: dpEpochMillis(row.updated_at || row.watched_at),
      // 看到第几集：episode_number 为数字；episode_label 形如「第 3 集」，
      // 数字取不到时从文案里抽数字兜底。
      episode: numberFrom(row.episode_number, 0) ||
        numberFrom((text(row.episode_label).match(/\d+/) || [])[0], 0),
      // 上次看到的位置：站点回执秒，App 契约毫秒，一键续播直接带进播放器。
      positionMs: Math.floor(numberFrom(row.position_seconds, 0) * 1000)
    });
  }
  return out;
}

// ISO 字符串或数值时间统一转 epoch 毫秒（App 端 fromMillisecondsSinceEpoch
// 按毫秒解析，此前误返秒导致 2026 年的记录外显成 1970-01-22）；解析不出
// 或早于 2020-01-01（疑似时长等非时间戳字段）回 0，界面按 0 处理不外显日期。
function dpEpochMillis(value) {
  if (value === null || value === undefined || value === '') return 0;
  var s = text(value);
  // 纯数值按时间戳（毫秒/秒自适应）；带分隔符的字符串按 ISO 时间解析。
  if (/^\+?[\d.]+(e\d+)?$/i.test(s)) {
    var n = parseFloat(s);
    if (isNaN(n) || !isFinite(n)) return 0;
    if (n > 1e12) return Math.floor(n);         // 毫秒时间戳
    if (n > 1e9) return Math.floor(n * 1000);   // 秒时间戳
    return 0;
  }
  var t = Date.parse(s);
  if (isNaN(t) || t < 1577836800000) return 0;
  return t;
}

// ---------------------------------------------------------------- 演员页直达

// dongpiandi 平台没有演员端点（/v1/actors 等全 404，q= 不匹配演员名，
// actor= 参数被忽略）：演员名本身就是 person id，作品靠扫目录过滤。
// 目录约 1000 条 / 50 页，全量扫约 30s，远超单次模块调用 20s 上限——
// 改渐进扫描：每次调用续扫一小批页，页结果落共享缓存（全演员共用，
// 首个演员慢、后续秒开），返回累计命中与 complete 标志；App 端自动
// 续扫直到扫完。
var PERSON_PAGE_TTL = 6 * 60 * 60 * 1000; // 页缓存 6h（与扫描进度同寿命）
var PERSON_SCAN_TTL = 6 * 60 * 60 * 1000;
var PERSON_FIRST_BATCH = 2;               // 首次调用少扫几页，先让界面出结果
var PERSON_BATCH = 6;                     // 后续每轮页数（约 3-4s）
var PERSON_SCAN_CAP = 100;                // 扫描页数上限（目录扩容兜底）

function personPage(pageNumber) {
  // cached-or-create：页结果全演员共享，命中零网络。
  var key = 'dp.person.page.' + pageNumber;
  var cached = scCacheGetJson(key);
  if (cached !== null) return cached;
  var resp = apiGet('/v1/browse/catalog', { page: String(pageNumber), limit: String(PAGE_SIZE) }, false);
  var cards = [];
  var rows = listOf(resp && resp.cards);
  for (var i = 0; i < rows.length; i++) {
    var card = rows[i] || {};
    var cardID = trim(card.id);
    if (cardID === '') continue;
    cards.push({ id: cardID, actors: listOf(card.actors), drama: cardToDrama(card) });
  }
  var total = numberFrom(resp && resp.pagination && resp.pagination.total, 0);
  var entry = { cards: cards, total: total };
  scCacheSetJson(key, entry, PERSON_PAGE_TTL);
  return entry;
}

function person(id) {
  var name = trim(id);
  if (name === '' || name.length > 64) throw new Error('演员标识无效');
  // 扫描进度：next = 下一个待抓页；total 来自目录分页（站点扩容时重置）。
  var state = scCacheGetJson('dp.person.scan');
  var fresh = !state || !(state.next > 0) || !(state.total > 0);
  if (fresh) state = { next: 1, total: 0 };
  if (state.total <= 0) {
    // 首页探总量：顺带把第 1 页收进本轮命中。
    var first = personPage(1);
    var total = first.total > 0 ? Math.ceil(first.total / PAGE_SIZE) : 1;
    state = { next: 2, total: total > PERSON_SCAN_CAP ? PERSON_SCAN_CAP : total };
  }
  var works = [];
  var seen = {};
  function harvest(entry) {
    var rows = entry && entry.cards ? entry.cards : [];
    for (var i = 0; i < rows.length; i++) {
      var row = rows[i];
      if (row.drama && listOf(row.actors).indexOf(name) >= 0 && !seen[row.id]) {
        seen[row.id] = true;
        works.push(row.drama);
      }
    }
  }
  // 先收割已缓存页（1..next-1）：换演员不重扫，命中零网络。
  for (var p = 1; p < state.next; p++) {
    var cached = scCacheGetJson('dp.person.page.' + p);
    if (cached) harvest(cached);
  }
  // 再续扫新页：首批少扫几页让界面先出结果，之后每轮 PERSON_BATCH 页。
  var budget = fresh ? PERSON_FIRST_BATCH : PERSON_BATCH;
  for (var q = 0; q < budget && state.next <= state.total; q++) {
    harvest(personPage(state.next));
    state.next++;
  }
  scCacheSetJson('dp.person.scan', state, PERSON_SCAN_TTL);
  return {
    person: { id: name, name: name },
    works: works,
    complete: state.next > state.total,
    scanned: state.next - 1,
    total: state.total
  };
}

// ---------------------------------------------------------------- 相关推荐

// 相关推荐（App 详情页「相关推荐」横条）：核心层 ModuleRecommendations
// 契约 —— genre 传剧标识（App 侧带 source 前缀，剥出裸 ID），游标不续页
//（站点一次给全量，hasMore 恒 false）。站点相似推荐是按剧（work）不是按
// 题材：先由剧 ID 取详情拿 work_id（aw_ 前缀），再 POST
// /v1/recommendations/similar（method=content_tags 相似影片；co_watch 是
// 「观众也看过」，依赖观看历史，游客多为空，不取）。任何失败返回空页，
// 由 App 侧降级到候选链，不在推荐位报错。
function recommendations(genre, cursor, seen) {
  var page = { dramas: [], cursor: null, hasMore: false };
  var id = stripDramaID(text(genre));
  if (id === '' || id.length > 256) return page;
  try {
    var workId = id;
    if (id.indexOf('aw_') !== 0) {
      var data = apiGet('/v1/catalog/' + escapePath(id), null, false);
      workId = trim(data && data.work_id) || id;
    }
    // excludeWorkIds：核心层 seen 透传（当前恒空，留协议位）。
    var exclude = [];
    var seenList = listOf(seen);
    for (var i = 0; i < seenList.length && exclude.length < 30; i++) {
      var item = trim(seenList[i]);
      if (item !== '') exclude.push(item);
    }
    var resp = apiPost('/v1/recommendations/similar', {
      workId: workId,
      method: 'content_tags',
      limit: 30,
      excludeWorkIds: exclude
    }, false);
    var rows = listOf(resp && resp.items);
    var dramas = [];
    var dedupe = {};
    for (var j = 0; j < rows.length; j++) {
      var row = rows[j] || {};
      var drama = cardToDrama({
        id: row.variantId,
        title: row.title,
        poster_url: row.posterUrl,
        content_kind: row.contentKind
      });
      if (drama && !dedupe[drama.id] && drama.id !== id) {
        dedupe[drama.id] = true;
        dramas.push(drama);
      }
    }
    page.dramas = dramas;
    return page;
  } catch (e) {
    return page;
  }
}

module.exports = {
  categories: categories,
  catalogPage: catalogPage,
  detail: detail,
  search: search,
  suggestions: suggestions,
  suggestDirect: suggestDirect,
  resolveMedia: resolveMedia,
  routes: routes,
  homeFeed: homeFeed,
  homeSection: homeSection,
  homeCalendar: homeCalendar,
  skipPreset: skipPreset,
  danmakuIds: danmakuIds,
  danmaku: danmaku,
  account: account,
  person: person
};

// === session-core.begin v1 ===
// 会话骨架公共库 v1 —— 由 tools/apply_session_core.cjs 注入各模块 main.js 的
// 「=== session-core.begin/end ===」标记之间；一处修复，全模块同步（--check 校验）。
// 只收三套会话状态机（cloudfront/黄豆/真果·鉴）中行为完全同构的部分：
//   1. scJsonParse：安全 JSON 解析，失败返回 fallback 不抛错；
//   2. scCacheGetJson / scCacheSetJson / scCachedJson / scCachedText：
//      cached-or-create 状态缓存——读缓存→校验→（无效则）创建→写缓存。
//      走宿主 cacheGet/cacheSet（进程内，TTL 毫秒，0=不过期，重启即失）；
//      沿用各模块现状不升级到落盘。写缓存失败静默（缓存坏不该弄死刚建好的状态）。
//   3. scStateLoad / scStateSave：模块级持久化状态（宿主 loadState/saveState，
//      落盘、重启保留），供 cookie jar 等无 TTL 状态用；读写失败都回落空对象。
// 签名、加密、候选轮换、错误文案等站点差异留在各模块，不进骨架。
// host 为自由变量，调用期从全局解析（与各模块现状一致）。

function scJsonParse(raw, fallback) {
  try { return JSON.parse(raw); } catch (e) { return fallback; }
}

// 读进程内缓存并解析为 JSON；缺失/损坏返回 null。
function scCacheGetJson(key) {
  var cached = host.cacheGet(key);
  if (typeof cached !== 'string' || cached === '') return null;
  return scJsonParse(cached, null);
}

// 写进程内缓存（对象自动序列化）；失败静默——缓存坏不该弄死刚建好的状态。
function scCacheSetJson(key, val, ttl) {
  try { host.cacheSet(key, JSON.stringify(val), ttl); } catch (e) { /* 忽略 */ }
}

// cached-or-create（对象版）：缓存命中且 isValid 通过则返回缓存值，
// 否则 create() 现建并写缓存后返回。create 抛错原样上抛（与各模块现状一致）。
function scCachedJson(key, ttl, isValid, create) {
  var cached = scCacheGetJson(key);
  if (cached !== null && isValid(cached)) return cached;
  var made = create();
  scCacheSetJson(key, made, ttl);
  return made;
}

// cached-or-create（字符串版）：供 deviceId 这类非 JSON 状态用。
function scCachedText(key, ttl, isValid, create) {
  var cached = host.cacheGet(key);
  if (typeof cached === 'string' && isValid(cached)) return cached;
  var made = create();
  try { host.cacheSet(key, made, ttl); } catch (e) { /* 忽略 */ }
  return made;
}

// 读持久化状态（落盘）；缺失/损坏/宿主不支持返回空对象。
function scStateLoad(key) {
  try {
    var raw = host.loadState(key);
    if (typeof raw !== 'string' || raw === '') return {};
    return scJsonParse(raw, null) || {};
  } catch (e) { return {}; }
}

// 写持久化状态（落盘）；失败静默。
function scStateSave(key, obj) {
  try { host.saveState(key, JSON.stringify(obj)); } catch (e) { /* 忽略 */ }
}
// === session-core.end ===
