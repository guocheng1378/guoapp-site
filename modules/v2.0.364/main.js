// 果鉴直播 — guoapp JS 模块
//
// 频道清单自维护（channels.json，与模块同仓库），EPG 节目单复用上游
// zhao-zg/zhibo 的 epg.json（频道 id 沿用其命名，键名天然对齐，每天更新）。
// 播放走 detail + resolveMedia（mediaType: "live"），variants 进播放器
// 备用线路池，播不动自动切换。
//
// 频道范围：CCTV 全 18 路（含 5+、4K）+ 15 个主要卫视，共 33 路，
// 每频道至少 2 条线路（上游实测线路在前，epg.pw 公开源补充在后）。

// 频道清单内嵌（33 路央卫视，每频道 2-4 条实测线路）。更新频道需发模块新版本；
// 播放器备用线路自动切换，清单无需频繁变更。
const EMBEDDED_CHANNELS = [{"id":"live_9283474d","name":"CGTN","section":"央卫视","logo":"https://gcore.jsdelivr.net/gh/zhao-zg/zhibo@main/logos/live_9283474d.png","lines":[{"url":"http://english-livetx.cgtn.com/hls/yypdyyctzb_hd.m3u8"},{"url":"https://0472.org/hls/cgtn.m3u8"}]},{"id":"live_cc4eab08","name":"东方卫视","section":"央卫视","group":"卫视频道","logo":"https://ghfast.top/https://raw.githubusercontent.com/CCSH/IPTV/refs/heads/main/logo/东方卫视.png","lines":[{"url":"http://ottrrs.hl.chinamobile.com/PLTV/88888888/224/3221226345/index.m3u8"},{"url":"https://stream1.freetv.fun/0f6f120d2808c7b4ee2e6b189c5cb00232d1694008d9f4438744bd32a3a1ead2.m3u8"},{"url":"https://stream1.freetv.fun/f46dc4f2d00b02ac6fa95f72948cd951fa1d855920cab31e2bf7815953198730.m3u8"},{"url":"https://stream1.freetv.fun/261a184cf001b57705eca5d12886ec0180c59d7d7d339eb0ec54d6666ada9926.m3u8"}]},{"id":"live_8271c8f8","name":"北京卫视","section":"央卫视","group":"卫视频道","logo":"https://ghfast.top/https://raw.githubusercontent.com/CCSH/IPTV/refs/heads/main/logo/北京卫视.png","lines":[{"url":"http://ottrrs.hl.chinamobile.com/PLTV/88888888/224/3221226450/index.m3u8"},{"url":"https://stream1.freetv.fun/81a83aae5e098095fc514c5ab802f00c5a651b3846694b4ad69e3fb649ed270a.m3u8"},{"url":"https://stream1.freetv.fun/ca3e90ee1455c67b3bb0a5300a32f180a3f2c75395d9f2b0979794181f3972c9.m3u8"},{"url":"https://stream1.freetv.fun/5a20fa5ec6a4bf5ba25f3efd6f4521e86065d5cb07ac8cb90b1c4edac73a3265.m3u8"}]},{"id":"live_9dea564a","name":"四川卫视","section":"央卫视","group":"卫视频道","logo":"https://ghfast.top/https://raw.githubusercontent.com/CCSH/IPTV/refs/heads/main/logo/四川卫视.png","lines":[{"url":"https://live.264788.xyz/channel/sichuanweishi4k?streamid=401bf692a1a8b91298f26077d53316d6&livekey=01WgOR41rriMmMkzNsd0UoaxJRwetZdxIvtVk"},{"url":"http://60.187.246.34:85/tsfile/live/0123_1.m3u8?key=txiptv&playlive=1&authid=0"},{"url":"http://63.141.230.178:82/gslb/zbdq5.m3u8?id=scwshd"}]},{"id":"live_66f06b86","name":"天津卫视","section":"央卫视","group":"卫视频道","logo":"https://ghfast.top/https://raw.githubusercontent.com/CCSH/IPTV/refs/heads/main/logo/天津卫视.png","lines":[{"url":"http://ottrrs.hl.chinamobile.com/PLTV/88888888/224/3221226459/index.m3u8"},{"url":"http://60.187.246.34:85/tsfile/live/0135_1.m3u8?key=txiptv&playlive=1&authid=0"}]},{"id":"live_377ec276","name":"安徽卫视","section":"央卫视","group":"卫视频道","logo":"https://ghfast.top/https://raw.githubusercontent.com/CCSH/IPTV/refs/heads/main/logo/安徽卫视.png","lines":[{"url":"http://ottrrs.hl.chinamobile.com/PLTV/88888888/224/3221226391/index.m3u8"},{"url":"https://stream1.freetv.fun/5b4822a5ec2db203657ad69a37c8ee684490003ec64dfd80eb0c8074110f60e2.m3u8"},{"url":"https://stream1.freetv.fun/11f342d32e4e1c40fbf1f999c0a163173d8a90d72f2241d66a228145a705c659.m3u8"},{"url":"https://stream1.freetv.fun/e80e89f8b94c7c24a9ed46bef200944d9a5f034983bba9537577e42cde51b962.m3u8"}]},{"id":"live_c98a1f5b","name":"山东卫视","section":"央卫视","group":"卫视频道","logo":"https://ghfast.top/https://raw.githubusercontent.com/CCSH/IPTV/refs/heads/main/logo/山东卫视.png","lines":[{"url":"http://221.226.51.220:50081/newlive/live/hls/34/live.m3u8"},{"url":"http://61.136.172.236:9901/tsfile/live/0131_1.m3u8"},{"url":"http://63.141.230.178:82/gslb/zbdq5.m3u8?id=sdwshd"}]},{"id":"live_6d80cead","name":"广东卫视","section":"央卫视","group":"卫视频道","logo":"https://ghfast.top/https://raw.githubusercontent.com/CCSH/IPTV/refs/heads/main/logo/广东卫视.png","lines":[{"url":"https://txmov2.a.kwimgs.com/upic/2023/01/26/09/BMjAyMzAxMjYwOTE3NDVfNzM5MzQzNzIyXzk0NjI1OTUwNTA3XzBfMw==_b_B81ddda927d33445d544befd008e60109.mp4"},{"url":"https://h5cdn3.kylintv.tv/live/gdtvhd_iphone.m3u8"}]},{"id":"live_54c0df11","name":"江苏卫视","section":"央卫视","group":"卫视频道","logo":"https://ghfast.top/https://raw.githubusercontent.com/CCSH/IPTV/refs/heads/main/logo/江苏卫视.png","lines":[{"url":"http://ottrrs.hl.chinamobile.com/PLTV/88888888/224/3221226310/index.m3u8"},{"url":"https://stream1.freetv.fun/f1b9c03bc28584fffeb40229e136d1fd81ca13091647867411de131eb3f8962a.m3u8"},{"url":"https://stream1.freetv.fun/f031547519ee92cffa0324bc0e1ff99871ed33fe5202ae2fd9faf2fb0120aa9c.m3u8"}]},{"id":"live_fb526637","name":"河南卫视","section":"央卫视","group":"卫视频道","logo":"https://ghfast.top/https://raw.githubusercontent.com/CCSH/IPTV/refs/heads/main/logo/河南卫视.png","lines":[{"url":"http://61.143.43.2:9901/tsfile/live/0139_1.m3u8?key=txiptv&playlive=1&authid=0"},{"url":"http://61.136.172.236:9901/tsfile/live/0139_1.m3u8?key=txiptv&playlive=1&authid=0"}]},{"id":"live_5216d43d","name":"浙江卫视","section":"央卫视","group":"卫视频道","logo":"https://ghfast.top/https://raw.githubusercontent.com/CCSH/IPTV/refs/heads/main/logo/浙江卫视.png","lines":[{"url":"http://ali-xwl.cztv.com/live/channel011080Plxw.m3u8"},{"url":"http://204.12.221.218:8181/3m1080p/zjws.m3u8"},{"url":"http://sagrad.org:8181/3m1080p/zjws.m3u8"}]},{"id":"live_05133672","name":"深圳卫视","section":"央卫视","group":"卫视频道","logo":"https://ghfast.top/https://raw.githubusercontent.com/CCSH/IPTV/refs/heads/main/logo/深圳卫视.png","lines":[{"url":"http://221.226.51.220:50081/newlive/live/hls/37/live.m3u8"},{"url":"http://204.12.221.218:8181/3m1080p/szws.m3u8"},{"url":"http://63.141.230.178:82/gslb/zbdq5.m3u8?id=szwshd"}]},{"id":"live_bdad2979","name":"湖北卫视","section":"央卫视","group":"卫视频道","logo":"https://ghfast.top/https://raw.githubusercontent.com/CCSH/IPTV/refs/heads/main/logo/湖北卫视.png","lines":[{"url":"http://61.136.172.236:9901/tsfile/live/0132_1.m3u8"},{"url":"http://38.75.136.137:98/gslb/dsdqpub/hbwshd.m3u8?auth=testpub"},{"url":"http://58.57.40.22:9901/tsfile/live/1038_1.m3u8"}]},{"id":"live_710729e7","name":"湖南卫视","section":"央卫视","group":"卫视频道","logo":"https://ghfast.top/https://raw.githubusercontent.com/CCSH/IPTV/refs/heads/main/logo/湖南卫视.png","lines":[{"url":"https://txmov2.a.kwimgs.com/bs3/video-hls/5199687338554291078_hlsb.m3u8"},{"url":"http://satellitepull.cnr.cn/live/wx32hunws/playlist.m3u8"}]},{"id":"live_e860618d","name":"重庆卫视","section":"央卫视","group":"卫视频道","logo":"https://ghfast.top/https://raw.githubusercontent.com/CCSH/IPTV/refs/heads/main/logo/重庆卫视.png","lines":[{"url":"http://61.136.172.236:9901/tsfile/live/0142_1.m3u8"},{"url":"http://63.141.230.178:82/gslb/zbdq5.m3u8?id=cqwshd"},{"url":"http://58.57.40.22:9901/tsfile/live/0142_1.m3u8"}]},{"id":"live_865a5ed3","name":"CCTV1","section":"央卫视","group":"央视频道","logo":"https://ghfast.top/https://raw.githubusercontent.com/CCSH/IPTV/refs/heads/main/logo/CCTV1.png","lines":[{"url":"http://58.54.146.106:85/tsfile/live/0001_1.m3u8?key=txiptv&playlive=1&authid=0"},{"url":"http://38.75.136.137:82/live2/cctvxw.m3u8?bt=2&id=cctv1hd&usign=iAC6PpvqWaMuHJ-udIHnjw"},{"url":"http://38.75.136.137:98/gslb/dsdqbv/cctv1hd.m3u8?auth=test20251009"}]},{"id":"live_eb870611","name":"CCTV10","section":"央卫视","group":"央视频道","logo":"https://ghfast.top/https://raw.githubusercontent.com/CCSH/IPTV/refs/heads/main/logo/CCTV10.png","lines":[{"url":"http://ottrrs.hl.chinamobile.com/PLTV/88888888/224/3221225730/index.m3u8"},{"url":"https://stream1.freetv.fun/702a248005dd0225d8ed1dfb970e3a9bf4c3c41c0369865e4844b6130b4ff0d0.m3u8"},{"url":"https://stream1.freetv.fun/33ea22757cba1b0db1f39c0b43548c021c847049eb781d27e3c96ce7edf818c9.m3u8"}]},{"id":"live_9c803687","name":"CCTV11","section":"央卫视","group":"央视频道","logo":"https://ghfast.top/https://raw.githubusercontent.com/CCSH/IPTV/refs/heads/main/logo/CCTV11.png","lines":[{"url":"http://58.54.146.106:85/tsfile/live/0011_1.m3u8?key=txiptv&playlive=1&authid=0"},{"url":"http://38.75.136.137:98/gslb/dsdqca/qhwshd.m3u8?auth=test20251009"},{"url":"http://38.75.136.137:98/gslb/dsdqbv/cctv11hd.m3u8?auth=test20251009"}]},{"id":"live_0589673d","name":"CCTV12","section":"央卫视","group":"央视频道","logo":"https://ghfast.top/https://raw.githubusercontent.com/CCSH/IPTV/refs/heads/main/logo/CCTV12.png","lines":[{"url":"http://74.91.26.218:82/live/cctv12hd.m3u8"},{"url":"http://38.75.136.137:98/gslb/dsdqca/xzwshd.m3u8?auth=test20251009"},{"url":"http://38.75.136.137:98/gslb/dsdqbv/cctv12hd.m3u8?auth=test20251009"}]},{"id":"live_728e57ab","name":"CCTV13","section":"央卫视","group":"央视频道","logo":"https://ghfast.top/https://raw.githubusercontent.com/CCSH/IPTV/refs/heads/main/logo/CCTV13.png","lines":[{"url":"https://10.fast.hidns.vip/163189/cctv13/"},{"url":"http://38.75.136.137:82/live2/sxy.m3u8?id=cctv13&usign=iAC6PpvqWaMuHJ-udIHnjw"},{"url":"http://38.75.136.137:98/gslb/dsdqca/ybwshd.m3u8?auth=test20251009"}]},{"id":"live_eceac208","name":"CCTV14","section":"央卫视","group":"央视频道","logo":"https://ghfast.top/https://raw.githubusercontent.com/CCSH/IPTV/refs/heads/main/logo/CCTV14.png","lines":[{"url":"http://ottrrs.hl.chinamobile.com/PLTV/88888888/224/3221225732/index.m3u8"},{"url":"https://stream1.freetv.fun/6cef7d3d168de641b9fa97248d8218d2a9c07e92b96af6a0d921878fe93582a8.m3u8"},{"url":"https://stream1.freetv.fun/83461ebfd58cb4e8f2b1f8582cec3c09dfaf945443cc97f13750342a92d55b41.m3u8"},{"url":"https://stream1.freetv.fun/810e8e594bbd7f110f164ca1f3297900a5be91468d81db0d55494d7a6f79eb19.m3u8"}]},{"id":"live_9bedf29e","name":"CCTV15","section":"央卫视","group":"央视频道","logo":"https://ghfast.top/https://raw.githubusercontent.com/CCSH/IPTV/refs/heads/main/logo/CCTV15.png","lines":[{"url":"http://58.54.146.106:85/tsfile/live/0015_1.m3u8?key=txiptv&playlive=1&authid=0"},{"url":"http://38.75.136.137:98/gslb/dsdqca/chcymdyhd.m3u8?auth=test20251009"},{"url":"http://38.75.136.137:98/gslb/dsdqbv/cctv15hd.m3u8?auth=test20251009"}]},{"id":"live_02e4a324","name":"CCTV16","section":"央卫视","group":"央视频道","logo":"https://ghfast.top/https://raw.githubusercontent.com/CCSH/IPTV/refs/heads/main/logo/CCTV16.png","lines":[{"url":"http://ottrrs.hl.chinamobile.com/PLTV/88888888/224/3221226100/index.m3u8"},{"url":"https://stream1.freetv.fun/dc455aa85ec9ad8bfc603bb74d352f026ad3f2b30bcacc0a5c1d6cb5e4dd9763.m3u8"},{"url":"https://stream1.freetv.fun/c51293ed5353c05ee288e7463ff3574ed2f5d916a9355fc683ef4d3ac497a748.m3u8"}]},{"id":"live_75e393b2","name":"CCTV17","section":"央卫视","group":"央视频道","logo":"https://ghfast.top/https://raw.githubusercontent.com/CCSH/IPTV/refs/heads/main/logo/CCTV17.png","lines":[{"url":"https://live.264788.xyz/channel/cctv17?streamid=f9c36f1e95b5b35eac89cc89583e7c0a&livekey=01WgOR41rriMmMkzNsd0UoaxJRwetZdxIvtVk"},{"url":"http://38.75.136.137:98/gslb/dsdqca/fhzwhd.m3u8?auth=test20251009"},{"url":"http://38.75.136.137:98/gslb/dsdqbv/cctv17hd.m3u8?auth=test20251009"}]},{"id":"live_1f530f69","name":"CCTV2","section":"央卫视","group":"央视频道","logo":"https://ghfast.top/https://raw.githubusercontent.com/CCSH/IPTV/refs/heads/main/logo/CCTV2.png","lines":[{"url":"http://58.54.146.106:85/tsfile/live/0002_1.m3u8?key=txiptv&playlive=1&authid=0"},{"url":"http://38.75.136.137:82/live2/sxy.m3u8?id=cctv2&usign=iAC6PpvqWaMuHJ-udIHnjw"},{"url":"http://38.75.136.137:82/live2/cctvxw.m3u8?bt=2&id=cctv2hd&usign=iAC6PpvqWaMuHJ-udIHnjw"}]},{"id":"live_68543fff","name":"CCTV3","section":"央卫视","group":"央视频道","logo":"https://ghfast.top/https://raw.githubusercontent.com/CCSH/IPTV/refs/heads/main/logo/CCTV3.png","lines":[{"url":"http://74.91.26.218:82/live/cctv3hd.m3u8"},{"url":"http://38.75.136.137:98/gslb/dsdqpub/cctv3hd.m3u8?auth=testpub"},{"url":"http://204.12.221.218:8181/3m1080p/cctv3.m3u8"}]},{"id":"live_f630aa5c","name":"CCTV4","section":"央卫视","group":"央视频道","logo":"https://ghfast.top/https://raw.githubusercontent.com/CCSH/IPTV/refs/heads/main/logo/CCTV4.png","lines":[{"url":"http://58.54.146.106:85/tsfile/live/0004_1.m3u8?key=txiptv&playlive=1&authid=0"},{"url":"http://38.75.136.137:98/gslb/dsdqca/hljwshd.m3u8?auth=test20251009"},{"url":"http://38.75.136.137:98/gslb/dsdqca/ynwshd.m3u8?auth=test20251009"}]},{"id":"live_81379aca","name":"CCTV5","section":"央卫视","group":"央视频道","logo":"https://ghfast.top/https://raw.githubusercontent.com/CCSH/IPTV/refs/heads/main/logo/CCTV5.png","lines":[{"url":"http://58.54.146.106:85/tsfile/live/0005_1.m3u8?key=txiptv&playlive=1&authid=0"},{"url":"http://38.75.136.137:98/gslb/dsdqca/xjwshd.m3u8?auth=test20251009"},{"url":"http://38.75.136.137:98/gslb/dsdqbv/cctv5hd.m3u8?auth=test20251009"}]},{"id":"live_058e0af9","name":"CCTV5+","section":"央卫视","group":"央视频道","logo":"https://ghfast.top/https://raw.githubusercontent.com/CCSH/IPTV/refs/heads/main/logo/CCTV5+.png","lines":[{"url":"http://173.208.212.130:8181/720p/cctv5p.m3u8"},{"url":"http://ottrrs.hl.chinamobile.com/PLTV/88888888/224/3221225603/index.m3u8"}]},{"id":"live_183ecb70","name":"CCTV6","section":"央卫视","group":"央视频道","logo":"https://ghfast.top/https://raw.githubusercontent.com/CCSH/IPTV/refs/heads/main/logo/CCTV6.png","lines":[{"url":"http://58.54.146.106:85/tsfile/live/0006_1.m3u8?key=txiptv&playlive=1&authid=0"},{"url":"http://38.75.136.137:98/gslb/dsdqbv/cctv6hd.m3u8?auth=test20251009"},{"url":"http://173.208.212.130:8181/720p/cctv6.m3u8"}]},{"id":"live_6f39fbe6","name":"CCTV7","section":"央卫视","group":"央视频道","logo":"https://ghfast.top/https://raw.githubusercontent.com/CCSH/IPTV/refs/heads/main/logo/CCTV7.png","lines":[{"url":"http://58.54.146.106:85/tsfile/live/0007_1.m3u8?key=txiptv&playlive=1&authid=0"},{"url":"http://38.75.136.137:98/gslb/dsdqca/cctv7hd.m3u8?auth=test20251009"},{"url":"http://38.75.136.137:98/gslb/dsdqbv/cctv7hd.m3u8?auth=test20251009"}]},{"id":"live_ff86e677","name":"CCTV8","section":"央卫视","group":"央视频道","logo":"https://ghfast.top/https://raw.githubusercontent.com/CCSH/IPTV/refs/heads/main/logo/CCTV8.png","lines":[{"url":"http://58.54.146.106:85/tsfile/live/0008_1.m3u8?key=txiptv&playlive=1&authid=0"},{"url":"http://38.75.136.137:82/live2/sxy.m3u8?id=cctv8&usign=iAC6PpvqWaMuHJ-udIHnjw"},{"url":"http://38.75.136.137:98/gslb/dsdqpub/cctv8k.m3u8?auth=testpub"}]},{"id":"live_8881d6e1","name":"CCTV9","section":"央卫视","group":"央视频道","logo":"https://ghfast.top/https://raw.githubusercontent.com/CCSH/IPTV/refs/heads/main/logo/CCTV9.png","lines":[{"url":"http://74.91.26.218:82/live/cctv9hd.m3u8"},{"url":"http://38.75.136.137:82/live2/cctvxw.m3u8?bt=2&id=cctv9hd&usign=iAC6PpvqWaMuHJ-udIHnjw"},{"url":"http://38.75.136.137:98/gslb/dsdqca/nmgwshd.m3u8?auth=test20251009"}]}];

const UA = "Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36";
const TIMEOUT_MS = 8000;
const PAGE_SIZE = 60;
// 1 条首选 + 3 条备用，正好用满播放器的 3 次自动重试。
const MAX_ROUTES = 4;

// EPG 复用上游 zhao-zg/zhibo 的节目单（每天更新，频道 id 对齐）。
const EPG_URLS = [
  "https://raw.githubusercontent.com/zhao-zg/zhibo/main/epg.json",
  "https://cdn.jsdelivr.net/gh/zhao-zg/zhibo@main/epg.json",
  "https://fastly.jsdelivr.net/gh/zhao-zg/zhibo@main/epg.json",
  "https://testingcf.jsdelivr.net/gh/zhao-zg/zhibo@main/epg.json",
];
const EPG_TIMEOUT_MS = 20000;
const EPG_RETRY_MS = 60000;
const EPG_TTL_MS = 900000;
let epgMap = null;
let epgAt = 0;

const WSRV_HOSTS = [
  "raw.githubusercontent.com",
  "gcore.jsdelivr.net",
  "cdn.jsdelivr.net",
  "fastly.jsdelivr.net",
  "testingcf.jsdelivr.net",
  "gitee.com",
  "ghproxy.net",
  "ghfast.top",
];

const SECTION_ORDER = ["央卫视"];
const SECTION_IDS = { "央卫视": "ys" };
const SECTION_NAMES = { ys: "央卫视" };

// 卫视按知名度排，不认识的落到 900 再按名称，免得每次打开顺序都变。
const SATELLITE_ORDER = [
  "湖南", "浙江", "江苏", "东方", "北京", "广东", "深圳", "安徽", "山东", "湖北",
  "天津", "重庆", "四川", "河南", "河北", "福建", "江西", "辽宁", "黑龙江", "吉林",
  "山西", "陕西", "甘肃", "青海", "宁夏", "新疆", "云南", "贵州", "广西", "海南",
  "西藏", "内蒙古", "厦门", "苏州", "无锡", "南京", "杭州", "武汉", "成都", "西安",
];

let channels = null;
let byId = null;
let ordered = null;

function s(value) {
  if (value === null || value === undefined) return "";
  return String(value);
}

function txt(value, max) {
  const text = s(value).replace(/\s+/g, " ").trim();
  return text.length > max ? text.slice(0, max) : text;
}

function num(value) {
  const parsed = parseInt(s(value), 10);
  return isNaN(parsed) ? 0 : parsed;
}

function norm(value) {
  return s(value)
    .toLowerCase()
    .replace(/[\s\u3000,，。.、!！?？:：;；'"“”‘’()（）\[\]【】《》<>\/\\|+&%$#@~`^*_\-]+/g, "");
}

// 去重键与 norm 的差别：保留 + 号——否则 CCTV-5 和 CCTV-5+ 撞键，
// 5+ 频道会被当成重复条目跳过（上游同款问题，这里修掉）。
function dedupeKey(value) {
  return s(value)
    .toLowerCase()
    .replace(/[\s\u3000,，。.、!！?？:：;；'"“”‘’()（）\[\]【】《》<>\/\\|&%$#@~`^*_\-]+/g, "")
    .replace(/^cctv(?!\d)/, "");
}

function get(url, timeoutMs) {
  const resp = host.fetch({
    method: "GET",
    url: url,
    headers: { "User-Agent": UA, "Accept": "application/json, */*" },
    timeoutMs: timeoutMs || TIMEOUT_MS,
  });
  if (resp.status < 200 || resp.status >= 300) throw new Error("HTTP " + resp.status);
  return s(resp.body);
}

// 频道名统一成标准写法：CCTV1 / cctv-01 / CCTV 1 高清 都收敛成 CCTV-1。
function cleanName(raw) {
  const name = txt(raw, 60);
  const cctv = /^cctv[\s\-_]*(\d{1,2})\s*(k|\+|plus|高清|超清|hd)?$/i.exec(name);
  if (cctv) {
    const tail = s(cctv[2]).toUpperCase();
    if (tail === "K") return "CCTV-" + parseInt(cctv[1], 10) + "K";
    if (tail === "+" || tail === "PLUS") return "CCTV-" + parseInt(cctv[1], 10) + "+";
    return "CCTV-" + parseInt(cctv[1], 10);
  }
  return name.replace(/^CCTV\s*-\s*/i, "CCTV-").replace(/\s*-\s*/g, "-");
}

// 清单内嵌，只做一次校验与去重。
function load() {
  if (channels) return channels;
  {
    const rows = EMBEDDED_CHANNELS;
    if (!Array.isArray(rows) || !rows.length) throw new Error("清单为空");
    const list = [];
    const ids = Object.create(null);
    const names = Object.create(null);
    for (const row of rows) {
      const id = txt(row && row.id, 40);
      const name = cleanName(row && row.name);
      const lines = row && row.lines;
      if (!id || !name || !Array.isArray(lines) || !lines.length) continue;
      const urls = [];
      for (const line of lines) {
        const url = s(line && line.url).trim();
        if (!/^https?:\/\//i.test(url)) continue;
        if (urls.indexOf(url) >= 0) continue;
        urls.push(url);
      }
      if (!urls.length) continue;
      const dedupe = dedupeKey(name);
      if (ids[id] || (dedupe && names[dedupe])) continue;
      ids[id] = true;
      if (dedupe) names[dedupe] = true;
      list.push({
        id: id,
        name: name,
        section: txt(row.section, 12),
        group: txt(row.group, 24),
        logo: /^https?:\/\//i.test(s(row.logo))
          ? (/^[\x20-\x7E]+$/.test(s(row.logo)) ? s(row.logo) : encodeURI(s(row.logo)))
          : "",
        urls: urls.slice(0, MAX_ROUTES),
        ms: num(row.ms),
      });
    }
    if (!list.length) throw new Error("清单没有可用频道");
    byId = Object.create(null);
    for (const entry of list) byId[entry.id] = entry;
    channels = list;
    return channels;
  }
}

function sectionOf(entry) {
  if (SECTION_IDS[entry.section]) return entry.section;
  return "央卫视";
}

// 分区内排序：[央视/卫视/其他, 细分位, 名称]。
function rankOf(entry) {
  const name = entry.name;
  const cctv = /^(CCTV|CGTN)-?(\d{1,2})?(K|\+)?$/.exec(name);
  if (cctv) {
    const suffix = s(cctv[3]);
    const order = num(cctv[2]) * 10 + (suffix === "+" ? 1 : suffix === "K" ? 2 : 0);
    return [name.toUpperCase().indexOf("CGTN") === 0 ? 1 : 0, order, name];
  }
  if (/卫视/.test(name)) {
    for (let i = 0; i < SATELLITE_ORDER.length; i += 1) {
      if (name.indexOf(SATELLITE_ORDER[i]) >= 0) return [2, i, name];
    }
    return [2, 900, name];
  }
  return [3, 0, name];
}

function compareInSection(a, b) {
  const left = rankOf(a);
  const right = rankOf(b);
  if (left[0] !== right[0]) return left[0] - right[0];
  if (left[1] !== right[1]) return left[1] - right[1];
  if (a.group !== b.group) return a.group < b.group ? -1 : 1;
  return a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
}

function sortedChannels() {
  if (ordered) return ordered;
  const buckets = Object.create(null);
  for (const name of SECTION_ORDER) buckets[name] = [];
  for (const entry of load()) buckets[sectionOf(entry)].push(entry);
  const out = [];
  for (const name of SECTION_ORDER) {
    buckets[name].sort(compareInSection);
    for (const entry of buckets[name]) out.push(entry);
  }
  ordered = out;
  return ordered;
}

// 台标多为 2:1 横屏，用 wsrv.nl contain 进 2:3 画布避免裁切。
function coverOf(logo) {
  const url = s(logo).trim();
  if (!/^https?:\/\//i.test(url)) return "";
  const host = (/^https?:\/\/([^\/:]+)/i.exec(url) || [])[1] || "";
  if (WSRV_HOSTS.indexOf(host.toLowerCase()) < 0) return url;
  return (
    "https://wsrv.nl/?url=" +
    encodeURIComponent(url) +
    "&w=400&h=600&fit=contain&bg=0D0D0D"
  );
}

function dramaOf(entry) {
  const section = sectionOf(entry);
  const routes = entry.urls.length;
  const drama = {
    id: host.dramaId(entry.id),
    source: host.source,
    sourceId: entry.id,
    title: entry.name,
    name: entry.name,
    remark: routes > 1 ? "直播 · " + routes + " 线路" : "直播",
    typeName: section,
    categoryName: section,
    episodes: 1,
  };
  if (entry.logo) drama.cover = coverOf(entry.logo);
  const bits = [section];
  if (entry.group && entry.group !== section) bits.push(entry.group);
  drama.desc = entry.name + " · " + bits.join(" / ") + " 直播间";
  if (routes > 1) drama.desc += "（" + routes + " 条线路，播放失败会自动切换）";
  drama.intro = drama.desc;
  return drama;
}

// ---------- 直播能力（api 3）----------

function liveCategories() {
  return categories();
}

function liveChannelOf(entry) {
  const channel = {
    id: entry.id,
    dramaId: host.dramaId(entry.id),
    name: entry.name,
    group: entry.group || sectionOf(entry),
    lines: entry.urls.length,
    epg: true,
  };
  if (entry.logo) channel.logo = coverOf(entry.logo);
  return channel;
}

function liveChannels(category) {
  const wanted = SECTION_NAMES[txt(category, 12)] || "";
  const out = [];
  for (const entry of sortedChannels()) {
    if (wanted && sectionOf(entry) !== wanted) continue;
    out.push(liveChannelOf(entry));
  }
  return out;
}

// raw/CDN 会缓存 5~10 分钟，按 10 分钟分桶加参数，换桶后一定回源。
function epgUrl(url) {
  const bucket = Math.floor(Date.now() / 600000);
  return url + (url.indexOf("?") < 0 ? "?" : "&") + "t=" + bucket;
}

// 文件里没有任何节目覆盖当前时间，说明拿到的是过期的旧节目单。
function epgCoversNow(rows, now) {
  for (const key in rows) {
    const list = rows[key];
    if (!Array.isArray(list)) continue;
    for (const row of list) {
      if (!Array.isArray(row) || row.length < 2) continue;
      const start = num(row[0]);
      const minutes = num(row[1]);
      if (start > 0 && minutes > 0 && start <= now && now < start + minutes * 60000) {
        return true;
      }
    }
  }
  return false;
}

function loadEpg() {
  const loaded = epgMap && Object.keys(epgMap).length > 0;
  const ttl = loaded ? EPG_TTL_MS : EPG_RETRY_MS;
  if (epgAt && Date.now() - epgAt < ttl) return epgMap || {};
  epgAt = Date.now();
  const now = Date.now();
  for (const url of EPG_URLS) {
    try {
      const body = get(epgUrl(url), EPG_TIMEOUT_MS).replace(/^\uFEFF/, "").trim();
      if (body.charAt(0) !== "{") throw new Error("非 JSON");
      const data = JSON.parse(body);
      const rows = data && data.channels;
      if (!rows || typeof rows !== "object") throw new Error("没有 channels");
      if (!epgCoversNow(rows, now)) throw new Error("节目单已过期");
      epgMap = rows;
      return epgMap;
    } catch (error) {
      // 换下一个镜像；都失败就继续用上一次的节目单。
    }
  }
  if (!epgMap) epgMap = {};
  return epgMap;
}

// epg.json 里一条节目是 [开始毫秒, 分钟数, 标题, 简介?]。
function programOf(row) {
  if (!Array.isArray(row) || row.length < 3) return null;
  const start = num(row[0]);
  const minutes = num(row[1]);
  const title = txt(row[2], 80);
  if (start <= 0 || minutes <= 0 || !title) return null;
  return {
    start: start,
    end: start + minutes * 60000,
    title: title,
    description: txt(row[3], 80),
  };
}

function liveNow(ids) {
  const map = loadEpg();
  const list = Array.isArray(ids) ? ids : [];
  const now = Date.now();
  const out = {};
  for (const id of list) {
    const rows = map[s(id)];
    if (!Array.isArray(rows) || !rows.length) continue;
    let current = null;
    let next = null;
    for (const row of rows) {
      const program = programOf(row);
      if (!program) continue;
      if (program.start <= now && now < program.end) {
        current = program;
      } else if (program.start > now && (!next || program.start < next.start)) {
        next = program;
      }
    }
    if (current || next) out[id] = { now: current, next: next };
  }
  return out;
}

function livePrograms(ids, from, to) {
  const map = loadEpg();
  const list = Array.isArray(ids) ? ids : [];
  const begin = num(from);
  const end = num(to);
  const out = {};
  for (const id of list) {
    const rows = map[s(id)];
    if (!Array.isArray(rows) || !rows.length) continue;
    const items = [];
    for (const row of rows) {
      const program = programOf(row);
      if (!program) continue;
      if (begin && program.end <= begin) continue;
      if (end && program.start >= end) continue;
      items.push(program);
    }
    if (items.length) out[id] = items;
  }
  return out;
}

// ---------- 分类 / 目录 ----------

function categories() {
  const seen = Object.create(null);
  for (const entry of load()) seen[sectionOf(entry)] = true;
  const out = [];
  for (const name of SECTION_ORDER) {
    if (!seen[name]) continue;
    out.push({ id: SECTION_IDS[name], name: name });
  }
  return out;
}

function validCategory(category) {
  const value = txt(category, 12);
  if (!value) return true;
  return !!SECTION_NAMES[value];
}

function catalogPage(page, category) {
  const index = Math.max(1, Math.min(200, num(page) || 1));
  const wanted = txt(category, 12) ? SECTION_NAMES[txt(category, 12)] : "";
  const rows = [];
  for (const entry of sortedChannels()) {
    if (wanted && sectionOf(entry) !== wanted) continue;
    rows.push(entry);
  }
  const start = (index - 1) * PAGE_SIZE;
  const slice = rows.slice(start, start + PAGE_SIZE);
  return {
    items: slice.map(dramaOf),
    hasMore: start + PAGE_SIZE < rows.length,
  };
}

function search(page, query) {
  const keyword = txt(query, 120);
  if (!keyword) return { items: [], hasMore: false };
  const index = Math.max(1, Math.min(50, num(page) || 1));
  const needle = norm(keyword);
  const hits = [];
  for (const entry of sortedChannels()) {
    if (norm(entry.name).indexOf(needle) >= 0) hits.push(entry);
  }
  const start = (index - 1) * PAGE_SIZE;
  return {
    items: hits.slice(start, start + PAGE_SIZE).map(dramaOf),
    hasMore: start + PAGE_SIZE < hits.length,
  };
}

// ---------- 详情 / 播放 ----------

function detail(sourceId) {
  const id = txt(sourceId, 40);
  const entry = load() && byId[id];
  if (!entry) throw new Error("该频道已从清单中移除，请刷新后重试");
  const section = sectionOf(entry);
  const chapter = {
    id: host.chapterId(id, "L0E0"),
    source: host.source,
    title: entry.urls.length > 1 ? "直播 · " + entry.urls.length + " 条线路" : "直播",
    videoUrl: entry.urls[0],
    currentEpisode: 1,
    mediaType: "live",
  };
  return { drama: dramaOf(entry), chapters: [chapter] };
}

// 播放器会依次尝试 variants：首选播不动就自动换下一条。
function resolveMedia(task) {
  const chapter = (task && task.chapter) || {};
  const urls = [];
  const primary = s(chapter.videoUrl).trim();
  let entry = null;
  const parts = s(chapter.id).split(":");
  if (parts.length >= 2) {
    const id = txt(parts[1], 40);
    if (id) entry = load() && byId[id];
  }
  if (entry) {
    for (const url of entry.urls) {
      if (/^https?:\/\//i.test(url) && urls.indexOf(url) < 0) urls.push(url);
    }
  }
  if (/^https?:\/\//i.test(primary) && urls.indexOf(primary) < 0) urls.unshift(primary);
  if (!urls.length) throw new Error("直播地址缺失，请刷新频道后重试");
  // 不传 referer：直播 CDN 普遍不做防盗链，带上站外 Referer 反而可能触发反爬。
  const media = { url: urls[0] };
  const variants = [];
  for (let i = 1; i < urls.length && i < MAX_ROUTES; i += 1) variants.push({ url: urls[i] });
  if (variants.length) media.variants = variants;
  return media;
}

module.exports = {
  categories,
  validCategory,
  catalogPage,
  search,
  detail,
  resolveMedia,
  liveCategories,
  liveChannels,
  liveNow,
  livePrograms,
};
