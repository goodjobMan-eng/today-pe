// 구글 시트(Apps Script)의 수업 데이터를 받아 사이트가 읽을 정적 파일로 나눠 저장한다.
//   data/meta.json            : 버전(만든 시각)·건수
//   data/list-{ko,en,ja}.json : 목록 첫 화면용 (언어별 제목·활동 방법 앞부분·준비물 + 분류)
//   data/rules-{ko,en,ja}.json: 활동 방법 전체 (검색할 때만 받음. 상세 화면은 detail 묶음에 든 전체 문장을 씀)
//   data/detail/NN.json       : 상세 화면용 (유의점·팁·근거 등), 수업 id로 64묶음
//   data/social.json          : 추천·저장 수와 활동별 후기 요약(개수·평균) — 목록 카드·인기순용
//   data/reviews/NN.json      : 후기 본문, 활동 id로 64묶음 (상세 화면을 열 때만 받음). 활동당 최신 200개
//   data/video-status.json    : 영상 점검 기록(유튜브 oEmbed). 두 번 연속 안 나오면 목록에서 뺀다
//   a/{id}.html                : 활동별 공유 미리보기 페이지(카톡용). 검색엔진에는 안 나오게 함(noindex) —
//                                검색 손님은 원래 영상(제작자)으로 가야 하므로
//   channelUrl                 : 영상 점검 때 받은 유튜브 채널 주소. 사이트에서 채널 이름을 누르면 채널로 이동
// 사용: node scripts/build-data.mjs [Apps Script 주소]   (주소를 안 주면 GAS_URL 환경변수 → 기본 주소)
//   CHECK_VIDEOS=0 이면 영상 점검을 건너뜀, CHECK_PER_RUN 으로 한 번에 점검할 개수 지정(기본 1000)
import { mkdir, writeFile, readFile, rm, readdir } from "node:fs/promises";

const GAS_URL = process.argv[2] || process.env.GAS_URL ||
  "https://script.google.com/macros/s/AKfycbwH8ParKOTqjbi1RuDj6LX-RYWRD6aH_9_WZ7nkxICsg_6XYrhJzAKm0t1Uid4XyFq3FA/exec";
const OUT = new URL("../data/", import.meta.url);
const ROOT = new URL("../", import.meta.url);
const SITE_URL = (process.env.SITE_URL || "https://today-pe.com/").replace(/\/?$/, "/");
const CHECK_VIDEOS = process.env.CHECK_VIDEOS !== "0";
const CHECK_PER_RUN = Number(process.env.CHECK_PER_RUN || 1000);
const BUCKETS = 64;
const LANGS = ["ko", "en", "ja"];
const COMMON = ["id", "country", "curriculumArea", "playType", "place", "groupSize", "slotKey", "gradeGroup",
  "equipment", "videoId", "youtubeUrl", "defaultDur", "channel", "channelUrl", "title_ko", "equip_ko",
  // 새 분류(2026-10): 시트에는 JSON 배열 문자열, 목록 파일에는 쉼표로 이어 붙인 값
  "playModes", "sportTypes", "lessonStages", "requiredEquipment", "optionalEquipment", "mediaNeeds",
  // 2022 개정 교육과정 영역(운동·스포츠·표현)
  "curriculum2022"];
const CUR2022 = ["운동", "스포츠", "표현"];
// 목록 카드에 보이는 활동 방법 앞부분 길이(글자). 카드는 2~3줄만 보여 준다
const RULES_SNIPPET = { ko: 64, ja: 64, en: 130 };
const TAX = ["playModes", "sportTypes", "lessonStages", "requiredEquipment", "optionalEquipment", "mediaNeeds"];

// 시트 칸 값(JSON 배열 문자열 또는 쉼표 문자열)을 배열로
export function parseList(v) {
  if (Array.isArray(v)) return v.map(x => String(x).trim()).filter(Boolean);
  const s = String(v === undefined || v === null ? "" : v).trim();
  if (!s) return [];
  if (s[0] === "[") { try { const a = JSON.parse(s); if (Array.isArray(a)) return a.map(x => String(x).trim()).filter(Boolean); } catch (e) {} }
  return s.split(",").map(x => x.trim()).filter(Boolean);
}
const DETAIL = ["caution_ko", "caution_en", "caution_ja", "tip_ko", "tip_en", "tip_ja", "source", "videoTitle",
  "evidence", "confidence", "ai_ko", "ai_en", "ai_ja", "transcriptVerified"];

export function bucketOf(id) {
  let h = 5381;
  for (const ch of String(id)) h = ((h * 33) ^ ch.codePointAt(0)) >>> 0;
  return h % BUCKETS;
}

function headersOf(tbl) {
  // 시트 머리글이 비어 있으면 updatedAt 뒤 두 칸을 channel, transcriptVerified로 본다(납품 32열 양식)
  const h = tbl.h.map(x => String(x || "").trim());
  const u = h.indexOf("updatedAt");
  if (u >= 0 && !h.includes("channel")) {
    if (!h[u + 1]) h[u + 1] = "channel";
    if (!h[u + 2] && !h.includes("transcriptVerified")) h[u + 2] = "transcriptVerified";
  }
  return h;
}

const gas = (q) => GAS_URL + (GAS_URL.includes("?") ? "&" : "?") + q + "&t=" + Date.now();
async function getJson(url) {
  for (let i = 0; i < 3; i++) {
    try {
      const r = await fetch(url, { redirect: "follow", signal: AbortSignal.timeout(120000) });
      if (r.ok) return await r.json();
    } catch (e) {}
    await new Promise(res => setTimeout(res, 3000 * (i + 1)));
  }
  throw new Error("시트에서 받지 못했습니다: " + url.split("?")[1]);
}
const toObjs = tbl => { const h = headersOf(tbl); return tbl.r.map(r => Object.fromEntries(h.map((k, i) => [k, r[i]]).filter(([k]) => k))); };

// 수업 탭(수업, 수업2, 수업3…)을 탭마다 2,000줄씩 나눠 받는다. Apps Script가 예전 버전이면 한 번에 받는다.
async function fetchActivities() {
  const tabs = await getJson(gas("action=actTabs")).catch(() => null);
  if (tabs && tabs.ok && Array.isArray(tabs.tabs)) {
    const all = [];
    for (const t of tabs.tabs) {
      for (let off = 0; off < t.rows; off += 2000) {
        const page = await getJson(gas(`action=acts&tab=${encodeURIComponent(t.name)}&offset=${off}&limit=2000`));
        if (!page.ok) throw new Error(page.error || "탭 읽기 실패");
        all.push(...toObjs(page));
      }
      console.log(`탭 「${t.name}」 ${t.rows}줄`);
    }
    return { rows: all, at: new Date().toISOString().slice(0, 16).replace("T", " ") };
  }
  const data = await getJson(gas("action=data"));
  if (!data || !data.ok || !data.activities) throw new Error("시트 응답이 올바르지 않습니다: " + JSON.stringify(data).slice(0, 200));
  return { rows: toObjs(data.activities), at: data.at || "" };
}

async function main() {
  const got = await fetchActivities();
  const data = { at: got.at };
  const seen = new Set();
  // imports/hidden.json 의 id 는 시트와 상관없이 사이트에서 뺀다
  const hiddenIds = new Set(((await readJson(new URL("../imports/hidden.json", import.meta.url), {})).ids || []).map(String));
  const rows = got.rows
    .filter(o => String(o.id || "").trim() && String(o.status || "").trim() !== "숨김")
    .filter(o => !hiddenIds.has(String(o.id).trim()))
    .filter(o => { const id = String(o.id).trim(); if (seen.has(id)) { console.log("id 중복으로 뒤의 것 제외: " + id); return false; } seen.add(id); return true; });
  // imports/playmode_add.json: 시트를 고치지 않고 놀이 방식(playModes)을 더한다. 예: {"ids": {"pe-00123": ["기본기 훈련"]}}
  const pmAdd = (await readJson(new URL("../imports/playmode_add.json", import.meta.url), {})).ids || {};
  rows.forEach(o => {
    const add = pmAdd[String(o.id).trim()];
    if (!add || !add.length) return;
    let cur = [];
    const raw = String(o.playModes || "").trim();
    try { cur = raw.startsWith("[") ? JSON.parse(raw) : raw.split(",").map(x => x.trim()).filter(Boolean); } catch (e) { cur = []; }
    add.forEach(v => { if (!cur.includes(v)) cur.push(v); });
    o.playModes = JSON.stringify(cur);
  });
  // imports/playmode_remove.json: 놀이 방식에서 뺀다. 예: {"ids": {"pe-00123": ["기본기 훈련"]}}
  // 2026-12-01 교수님 결정: 기본기 훈련은 게임이나 도구(콘·링·후프 등)를 써서 연습하는 것 위주로
  const pmRm = (await readJson(new URL("../imports/playmode_remove.json", import.meta.url), {})).ids || {};
  rows.forEach(o => {
    const rm = pmRm[String(o.id).trim()];
    if (!rm || !rm.length) return;
    let cur = [];
    const raw = String(o.playModes || "").trim();
    try { cur = raw.startsWith("[") ? JSON.parse(raw) : raw.split(",").map(x => x.trim()).filter(Boolean); } catch (e) { cur = []; }
    o.playModes = JSON.stringify(cur.filter(v => !rm.includes(v)));
  });
  // imports/text_fix.json: 시트를 고치지 않고 영상과 다르게 적힌 글을 바로잡는다. 예: {"ids": {"pe-00123": {"rules_ko": "..."}}}
  const textFix = (await readJson(new URL("../imports/text_fix.json", import.meta.url), {})).ids || {};
  rows.forEach(o => Object.assign(o, textFix[String(o.id).trim()] || {}));
  // 시트가 '-'로 시작하는 영상 ID를 수식으로 읽어 #NAME? 이 되는 경우: youtubeUrl에서 ID를 다시 꺼낸다
  rows.forEach(o => {
    if (/^[A-Za-z0-9_-]{11}$/.test(String(o.videoId || "").trim())) return;
    const m = /[?&]v=([A-Za-z0-9_-]{11})/.exec(String(o.youtubeUrl || "")) || /youtu\.be\/([A-Za-z0-9_-]{11})/.exec(String(o.youtubeUrl || ""));
    if (m) o.videoId = m[1];
  });
  if (rows.length < 10) throw new Error("수업이 " + rows.length + "건뿐이라 발행을 멈춥니다(시트 확인 필요).");

  // ---- 영상 점검: 신고된 영상 → 처음 보는 영상 → 오래전에 본 영상 순으로 일부씩 확인 ----
  const status = await readJson(new URL("video-status.json", OUT), {});
  if (CHECK_VIDEOS) {
    const reported = await fetchReported();
    const vids = [...new Set(rows.map(o => String(o.videoId || "").trim()).filter(v => /^[A-Za-z0-9_-]{11}$/.test(v)))];
    const order = vids.sort((a, b) => rank(b) - rank(a) || String((status[a] || {}).t || "").localeCompare(String((status[b] || {}).t || "")));
    function rank(v) { return (reported[v] ? 2 : 0) + (status[v] ? 0 : 1); }
    const todo = order.slice(0, CHECK_PER_RUN);
    const today = new Date().toISOString().slice(0, 10);
    let done = 0, bad = 0;
    await pool(todo, 8, async v => {
      const got = await checkVideo(v);
      const s = typeof got === "object" ? got.s : got;
      if (s === "err") return;
      const prev = status[v] || {};
      const u = (typeof got === "object" && got.u) || prev.u;
      status[v] = s === "ok" ? Object.assign({ s, c: 0, t: today }, u ? { u } : {}) : Object.assign({ s, c: (prev.s === s ? (prev.c || 0) : 0) + 1, t: today }, u ? { u } : {});
      done++; if (s !== "ok") bad++;
    });
    console.log(`영상 점검 ${done}개 (안 나옴 ${bad}개)`);
    const lines = Object.keys(status).sort().map(k => JSON.stringify(k) + ":" + JSON.stringify(status[k]));
    await mkdir(OUT, { recursive: true });
    await writeFile(new URL("video-status.json", OUT), "{\n" + lines.join(",\n") + "\n}\n");
  }
  const isHidden = v => { const s = status[String(v || "").trim()]; return !!(s && s.s !== "ok" && (s.c || 0) >= 2); };
  const hidden = rows.filter(o => isHidden(o.videoId)).map(o => ({ id: String(o.id), videoId: o.videoId, s: status[String(o.videoId).trim()].s }));
  if (hidden.length) console.log(`영상이 안 나와 숨긴 수업 ${hidden.length}건`);
  const visible = rows.filter(o => !isHidden(o.videoId));
  visible.forEach(o => { const st = status[String(o.videoId || "").trim()]; if (st && st.u) o.channelUrl = st.u; });

  const val = v => (v === null || v === undefined) ? "" : (typeof v === "string" ? v.trim() : v);

  // 새 분류: 시트 칸이 비어 있으면 저장소의 분류 파일(data/taxonomy-migration.json)로 채운다(시트 값이 우선)
  const mig = (await readJson(new URL("taxonomy-migration.json", OUT), { items: {} })).items || {};
  let fromSheet = 0, fromMig = 0;
  for (const o of visible) {
    const id = String(o.id).trim();
    const sheetHas = TAX.some(f => parseList(o[f]).length);
    const m = !sheetHas && mig[id];
    for (const f of TAX) o[f] = (m ? parseList(m[f]) : parseList(o[f])).join(",");
    if (sheetHas) fromSheet++; else if (m) fromMig++;
    // 교육과정 영역(2022): 시트 값이 맞으면 그대로, 비었으면 분류 파일 값
    const c = String(o.curriculum2022 || "").trim();
    o.curriculum2022 = CUR2022.includes(c) ? c : (mig[id] && CUR2022.includes(mig[id].curriculum2022) ? mig[id].curriculum2022 : "");
  }
  console.log(`새 분류: 시트 ${fromSheet}건, 분류 파일 ${fromMig}건, 없음 ${visible.length - fromSheet - fromMig}건`);
  await rm(new URL("detail/", OUT), { recursive: true, force: true });
  await mkdir(new URL("detail/", OUT), { recursive: true });

  // 목록 파일은 첫 화면용으로 가볍게: 활동 방법은 카드에 보이는 앞부분만, 영상 주소는 영상 ID로 대신(사이트가 다시 만듦).
  // 활동 방법 전체는 rules-{언어}.json 에 따로 두고, 검색·상세 화면을 열 때만 받는다
  for (const L of LANGS) {
    const cols = [...new Set([...COMMON, "title_" + L, "rules_" + L, "equip_" + L])];
    const ri = cols.indexOf("rules_" + L), ui = cols.indexOf("youtubeUrl"), vi = cols.indexOf("videoId");
    const cut = RULES_SNIPPET[L] || 120;
    const full = {};
    const r = visible.map(o => {
      const row = cols.map(c => val(o[c]));
      const t = String(row[ri] || "");
      if (t.length > cut) { full[String(o.id).trim()] = t; row[ri] = t.slice(0, cut).trimEnd() + "…"; }
      if (/^[A-Za-z0-9_-]{11}$/.test(String(row[vi] || ""))) row[ui] = "";
      return row;
    });
    await writeFile(new URL(`list-${L}.json`, OUT), JSON.stringify({ h: cols, r }));
    await writeFile(new URL(`rules-${L}.json`, OUT), JSON.stringify(full));
  }

  const buckets = Array.from({ length: BUCKETS }, () => ({}));
  for (const o of visible) {
    const d = {};
    for (const c of DETAIL) { const v = val(o[c]); if (v !== "") d[c] = v; }
    // 활동 방법이 목록에서 잘렸으면 전체를 상세 묶음에도 넣는다(상세 화면은 이 묶음만 받으면 됨)
    for (const L of LANGS) { const t = String(val(o["rules_" + L]) || ""); if (t.length > (RULES_SNIPPET[L] || 120)) d["rules_" + L] = t; }
    buckets[bucketOf(o.id)][String(o.id).trim()] = d;
  }
  for (let i = 0; i < BUCKETS; i++) {
    await writeFile(new URL(`detail/${String(i).padStart(2, "0")}.json`, OUT), JSON.stringify(buckets[i]));
  }

  await writeSharePages(visible, val);
  const social = await buildSocial(new Set(visible.map(o => String(o.id).trim())), visible);

  // 내용이 그대로면 버전을 바꾸지 않는다(불필요한 커밋·캐시 무효화 방지). 목록과 후기는 버전을 따로 둔다
  const sig = "r3:" + JSON.stringify(visible).length + ":" + visible.length + ":" + simpleHash(JSON.stringify(visible));
  let prev = null;
  try { prev = JSON.parse(await readFile(new URL("meta.json", OUT), "utf8")); } catch (e) {}
  const listSame = prev && prev.sig === sig;
  const socialSame = !social ? true : (prev && prev.ssig === social.sig);
  if (listSame && socialSame) { console.log(`수업 ${visible.length}건, 변경 없음 (버전 ${prev.v})`); return; }
  const stamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\..*/, "");
  const meta = {
    v: listSame ? prev.v : stamp, n: visible.length, rules: true, at: listSame ? prev.at : (data.at || ""), buckets: BUCKETS, sig, hidden,
    social: !!(social || (prev && prev.social)),
    sv: social ? (socialSame && prev ? prev.sv : stamp) : (prev && prev.sv) || "",
    sAt: social ? (socialSame && prev ? prev.sAt : social.since) : (prev && prev.sAt) || "",
    ssig: social ? social.sig : (prev && prev.ssig) || ""
  };
  await writeFile(new URL("meta.json", OUT), JSON.stringify(meta));
  console.log(`수업 ${visible.length}건, 목록 버전 ${meta.v}, 후기 버전 ${meta.sv || "-"}`);
}

// 추천·저장 수와 후기를 받아 요약 파일과 후기 묶음 파일을 만든다. Apps Script가 예전 버전이면 건너뜀(null)
async function buildSocial(ids, rows = []) {
  const counts = await getJson(gas("action=counts")).catch(() => null);
  if (!counts || !counts.ok) { console.log("후기 요약: Apps Script 새 버전 배포 전이라 건너뜀"); return null; }
  // 발행 시작 시각(한국 시간, 시트의 createdAt과 같은 형식). 사이트는 이 시각 이후 후기만 시트에서 따로 받는다
  const kst = new Date(Date.now() + 9 * 3600 * 1000 - 5 * 60 * 1000).toISOString().slice(0, 16).replace("T", " ");
  // 지금 파일 + 연도별 보관 파일(2026, 2027…)의 후기를 모두 모은다
  const srcs = await getJson(gas("action=reviewSources")).catch(() => null);
  const sources = srcs && srcs.ok ? srcs.sources : [{ src: "main", rows: null }];
  const all = [];
  for (const src of sources) {
    let total = src.rows === null ? 1 : src.rows;
    for (let off = 0; off < total; off += 2000) {
      const page = await getJson(gas(`action=reviewsPage&src=${encodeURIComponent(src.src)}&offset=${off}&limit=2000`));
      if (!page.ok) throw new Error(page.error || "후기 읽기 실패");
      total = page.total;
      all.push(...page.r.map(r => Object.fromEntries(page.h.map((k, i) => [k, r[i]]))));
    }
  }
  const H = ["reviewId", "activityId", "teacher", "grade", "fitScore", "rating", "duration", "sessionType",
    "caution_ko", "caution_en", "caution_ja", "tip_ko", "tip_en", "tip_ja", "createdAt"];
  const stats = {}, byAct = {};
  for (const r of all) {
    const a = String(r.activityId || "").trim();
    if (!ids.has(a)) continue;
    const st = stats[a] || (stats[a] = [0, 0, 0, 0, 0, 0, 0]); // 개수, 평점합, 적합도합, 시간합, 1~2·3~4·5~6학년
    st[0]++; st[1] += Number(r.rating) || 5; st[2] += Number(r.fitScore) || 5; st[3] += Number(r.duration) || 25;
    const gi = ["1~2학년", "3~4학년", "5~6학년"].indexOf(String(r.grade));
    if (gi >= 0) st[4 + gi]++;
    (byAct[a] = byAct[a] || []).push(H.map(k => r[k] === undefined || r[k] === null ? "" : r[k]));
  }
  const keep = id => ids.has(id);
  const likes = Object.fromEntries(Object.entries(counts.likes || {}).filter(([k, v]) => keep(k) && Number(v) > 0).map(([k, v]) => [k, Number(v)]));
  const saves = Object.fromEntries(Object.entries(counts.saves || {}).filter(([k, v]) => keep(k) && Number(v) > 0).map(([k, v]) => [k, Number(v)]));
  const monthly = await buildMonthly(all, ids);
  const { popular, seasonal } = await buildPopular(likes, saves, all, ids, rows);
  const sj = monthly ? { likes, saves, stats, monthly } : { likes, saves, stats };
  sj.popular = popular;
  if (seasonal) sj.seasonal = seasonal;
  const socialJson = JSON.stringify(sj);
  await writeFile(new URL("social.json", OUT), socialJson);

  await rm(new URL("reviews/", OUT), { recursive: true, force: true });
  await mkdir(new URL("reviews/", OUT), { recursive: true });
  const buckets = Array.from({ length: BUCKETS }, () => ({}));
  for (const [a, list] of Object.entries(byAct)) buckets[bucketOf(a)][a] = list.slice(-200);
  let bsig = "";
  for (let i = 0; i < BUCKETS; i++) {
    const txt = JSON.stringify({ h: H, acts: buckets[i] });
    bsig += simpleHash(txt);
    await writeFile(new URL(`reviews/${String(i).padStart(2, "0")}.json`, OUT), txt);
  }
  console.log(`후기 ${all.length}개, 추천 ${Object.keys(likes).length}·저장 ${Object.keys(saves).length}개 활동`);
  return { sig: simpleHash(socialJson + bsig), since: kst };
}

// 이달의 인기 수업: 달마다(어느 해든 같은 달끼리) 후기 3점 · 저장 2점 · 추천 1점으로 점수를 매겨 위에서 60개.
// 후기는 쓴 날짜, 추천·저장은 누른 날짜 기준. Apps Script가 예전 버전이면 후기만으로 센다
export const MONTH_W = { review: 3, save: 2, like: 1 };
export const MONTH_TOP = 60;
export function monthlyScores(reviews, reactMonths, ids) {
  const sc = {};
  const add = (mm, id, pts) => {
    if (!(mm >= 1 && mm <= 12) || !ids.has(id) || !pts) return;
    const m = sc[mm] || (sc[mm] = {});
    m[id] = (m[id] || 0) + pts;
  };
  for (const r of reviews) add(Number(String(r.createdAt || "").slice(5, 7)), String(r.activityId || "").trim(), MONTH_W.review);
  for (const [mm, byId] of Object.entries(reactMonths || {})) {
    for (const [id, v] of Object.entries(byId || {})) {
      add(Number(mm), String(id).trim(), (Number(v && v[0]) || 0) * MONTH_W.like + (Number(v && v[1]) || 0) * MONTH_W.save);
    }
  }
  const out = {};
  for (const [mm, byId] of Object.entries(sc)) {
    out[mm] = Object.fromEntries(Object.entries(byId).sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).slice(0, MONTH_TOP));
  }
  return out;
}

async function buildMonthly(reviews, ids) {
  const rm = await getJson(gas("action=reactionMonths")).catch(() => null);
  const months = rm && rm.ok ? rm.months : {};
  if (!rm || !rm.ok) console.log("월별 추천·저장: Apps Script 새 버전 배포 전이라 후기만으로 셈");
  const out = monthlyScores(reviews, months, ids);
  console.log("이달의 인기: " + Object.entries(out).map(([m, o]) => `${m}월 ${Object.keys(o).length}개`).join(", "));
  return out;
}

// ---------- 일간·주간·월간 인기 순위 + 작년 이맘때(1년 뒤 자동) ----------
// 추천·저장은 시트에 누적 숫자만 있어서, 발행할 때마다 그날의 누적 숫자를 data/history/날짜.json 에 남기고
// "지금 숫자 - N일 전 숫자"로 기간 안에 늘어난 만큼을 센다(취소로 줄어든 건 0). 후기는 쓴 날짜로 바로 센다.
// 점수: 후기 3 · 저장 2 · 추천 1 (이달의 인기와 같음). 날짜 파일은 45일 지나면 지우되, 매달 1일 것은 남긴다(작년 이맘때 계산용).
export const POP_TOP = 20;
function kstDate(offsetDays = 0) { return new Date(Date.now() + 9 * 3600e3 + offsetDays * 86400e3).toISOString().slice(0, 10); }
function shiftDate(d, days) { const t = new Date(d + "T00:00:00Z"); t.setUTCDate(t.getUTCDate() + days); return t.toISOString().slice(0, 10); }
// 기간 안에 늘어난 반응: { sc: {id: 점수}, n: 반응 건수(추천+저장+후기) }
export function windowScores(cur, base, reviews, fromDate, ids) {
  const sc = {};
  let n = 0;
  const add = (id, k, w) => { if (k > 0 && ids.has(id)) { sc[id] = (sc[id] || 0) + k * w; n += k; } };
  for (const [k, w] of [["l", MONTH_W.like], ["s", MONTH_W.save]]) {
    for (const [id, v] of Object.entries(cur[k] || {})) add(id, Math.max(0, v - ((base && base[k] && base[k][id]) || 0)), w);
  }
  for (const r of reviews) { const d = String(r.createdAt || "").slice(0, 10); if (d >= fromDate) add(String(r.activityId || "").trim(), 1, MONTH_W.review); }
  return { sc, n };
}
export function popularScores(cur, base, reviews, fromDate, ids) {
  const { sc } = windowScores(cur, base, reviews, fromDate, ids);
  return Object.entries(sc).sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).slice(0, POP_TOP);
}

// ---------- 반응이 부족할 때: 오늘 미술 뭐하지의 「이맘때 추천」과 같은 방식 ----------
// A 작년 같은 달 반응 · B 이 기간 반응 · C 이맘때 어울림(행사·계절). 기록이 충분한 만큼만 섞는다.
//  · 오늘/이번 주/이번 달: 기간 반응이 RANK_B_MIN 건 이상이면 B 만, 1건 이상이면 B 0.6 · C 0.4, 없으면 C 만
//  · 이맘때: 작년 같은 달 반응 30건 이상이면 A 0.6 · B 0.25 · C 0.15 (B 부족하면 A 0.7 · C 0.3), 아니면 B 0.6 · C 0.4, 그것도 부족하면 C 만
// C 점수: 이번 달 행사 3 · 다음 달 행사 2 · 이번 달 계절 1.5 · 다음 달 계절 1 (가장 높은 것 하나)
// 행사 = 제목·놀이방식·종목에 그달 어울리는 말, 계절 = 그달 날씨에 맞는 장소(겨울·장마는 실내, 봄·가을은 운동장)
export const RANK_B_MIN = { day: 5, week: 10, month: 20 };
export const SEASONAL_A_MIN = 30, SEASONAL_B_MIN = 10;
const IN = /교실|강당/, OUTD = /운동장/;
export const PE_SEASON = {
  1: [/눈싸움|눈사람|겨울|윷|팽이|제기|투호|전통/, IN],
  2: [/설날|윷|팽이|제기|투호|전통|겨울|눈싸움/, IN],
  3: [/친해|아이스|새 ?학기|첫 ?만남|이름|협동 미션|팀빌딩/, /체력·기본 움직임|준비운동/],
  4: [/줄넘기|달리기|육상|봄/, OUTD],
  5: [/운동회|이어달리기|릴레이|줄다리기|박 ?터뜨리기|큰 ?공 굴리기|단체/, OUTD],
  6: [/수영|물놀이|물총|생존/, OUTD],
  7: [/수영|물놀이|물총|생존|여름/, IN],
  8: [/수영|물놀이|물총|여름/, IN],
  9: [/친해|아이스|협동 미션|팀빌딩|추석|강강술래|씨름/, OUTD],
  10: [/운동회|이어달리기|릴레이|줄다리기|할로윈|핼러윈|가을/, OUTD],
  11: [/킨볼|플로어볼|피클볼|플라잉디스크|뉴스포츠|피구|츄크볼/, IN],
  12: [/크리스마스|산타|눈싸움|눈사람|겨울|연말|루돌프/, IN],
};
function seasonText(o) { return [o.title_ko, o.title, o.playModes, o.sportTypes, o.playType].map(v => Array.isArray(v) ? v.join(",") : String(v || "")).join(" "); }
export function peSeasonScore(o, month) {
  const t = seasonText(o), place = String(o.place || "");
  let best = 0, why = "";
  for (const [m, ew, sw] of [[month, 3, 1.5], [month % 12 + 1, 2, 1]]) {
    const [ev, se] = PE_SEASON[m];
    if (ev.test(t) && ew > best) { best = ew; why = "e" + m; }
    else if ((se === IN || se === OUTD ? se.test(place) : se.test(t)) && sw > best) { best = sw; why = "s" + m; }
  }
  return [best, why];
}
function hash32(str) { let h = 2166136261; for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); } return h >>> 0; }
// 결과: [[id, 실제 반응 점수, 이맘때 이유("e11"·"s11"·"")], ...] 와 방식(mode)
export function blendRank({ A = {}, B = {}, w, rows, month, allPop = {}, seed }) {
  const C = {};
  if (w.c) for (const o of rows) { const [sc, why] = peSeasonScore(o, month); if (sc) C[String(o.id).trim()] = [sc, why]; }
  const mx = m => Math.max(0, ...Object.values(m));
  const ma = mx(A), mb = mx(B), mc = Math.max(0, ...Object.values(C).map(v => v[0]));
  const cand = new Set([...Object.keys(A), ...Object.keys(B), ...Object.keys(C)]);
  const out = [];
  for (const id of cand) {
    const pa = w.a && ma ? (A[id] || 0) / ma : 0, pb = w.b && mb ? (B[id] || 0) / mb : 0, pc = w.c && mc && C[id] ? C[id][0] / mc : 0;
    const score = w.a * pa + w.b * pb + w.c * pc;
    if (score <= 0) continue;
    out.push([id, score, (B[id] || 0) + (A[id] || 0), pc ? C[id][1] : "", allPop[id] || 0, hash32(seed + id)]);
  }
  // 동점이면: 전체 추천·저장·후기 많은 순 → 기간마다 바뀌는 섞기(같은 기간에는 늘 같은 순서)
  out.sort((x, y) => y[1] - x[1] || y[4] - x[4] || x[5] - y[5]);
  return out.slice(0, POP_TOP).map(x => [x[0], x[2], x[3]]);
}
function modeOf(w) { return (w.a ? "A" : "") + (w.b ? "B" : "") + (w.c ? "C" : ""); }

async function buildPopular(likes, saves, reviews, ids, rows = []) {
  const HIST = new URL("history/", OUT);
  await mkdir(HIST, { recursive: true });
  const today = kstDate();
  const month = Number(today.slice(5, 7));
  const cur = { l: likes, s: saves };
  await writeFile(new URL(`${today}.json`, HIST), JSON.stringify(cur));
  let files = (await readdir(HIST)).filter(f => /^\d{4}-\d{2}-\d{2}\.json$/.test(f)).map(f => f.slice(0, 10)).sort();
  const cutoff = shiftDate(today, -45);
  for (const d of files) if (d < cutoff && !d.endsWith("-01")) await rm(new URL(`${d}.json`, HIST), { force: true });
  files = files.filter(d => d >= cutoff || d.endsWith("-01"));
  const snap = async d => d ? readJson(new URL(`${d}.json`, HIST), null) : null;
  // N일 전 그날 끝 무렵의 숫자: 그 날짜 이하 가운데 가장 늦은 파일. 없으면 오늘 전 가장 이른 파일(기록이 짧을 때)
  const baseFor = days => {
    const target = shiftDate(today, -days);
    const le = files.filter(d => d <= target);
    if (le.length) return le[le.length - 1];
    const before = files.filter(d => d < today);
    return before.length ? before[0] : null;
  };
  const rowsOk = rows.filter(o => ids.has(String(o.id).trim()));
  const allPop = {};
  for (const [m, wt] of [[likes, 1], [saves, 2]]) for (const [i, n] of Object.entries(m)) allPop[i] = (allPop[i] || 0) + wt * n;
  for (const r of reviews) { const i = String(r.activityId || "").trim(); if (ids.has(i)) allPop[i] = (allPop[i] || 0) + 3; }
  const weekStart = shiftDate(today, -((new Date(today + "T00:00:00Z").getUTCDay() + 6) % 7));
  const seeds = { day: today, week: weekStart, month: today.slice(0, 7) };
  const popular = { at: today };
  const wins = {};
  for (const [k, days] of [["day", 1], ["week", 7], ["month", 30]]) {
    const bd = baseFor(days);
    const from = shiftDate(today, -(days - 1));
    // 비교할 지난 기록이 아직 없으면(첫날) 추천·저장은 세지 않고 후기만 센다
    const win = windowScores(cur, bd ? await snap(bd) : cur, reviews, from, ids);
    wins[k] = win;
    const w = win.n >= RANK_B_MIN[k] ? { a: 0, b: 1, c: 0 } : win.n > 0 ? { a: 0, b: 0.6, c: 0.4 } : { a: 0, b: 0, c: 1 };
    popular[k] = blendRank({ B: win.sc, w, rows: rowsOk, month, allPop, seed: seeds[k] + k });
    popular[k + "Mode"] = modeOf(w);
    popular[k + "N"] = win.n;
    popular[k + "Since"] = bd ? (bd < shiftDate(today, -days) ? shiftDate(today, -(days - 1)) : shiftDate(bd, 1)) : today;
  }
  popular.minB = RANK_B_MIN;
  // 이맘때: A 작년 이번 달 1일 → 다음 달 1일 사이에 늘어난 추천·저장 + 그달 후기, B 최근 30일, C 이맘때 어울림
  const y = Number(today.slice(0, 4)) - 1;
  const a = `${y}-${String(month).padStart(2, "0")}-01`;
  const b = month === 12 ? `${y + 1}-01-01` : `${y}-${String(month + 1).padStart(2, "0")}-01`;
  let A = { sc: {}, n: 0 };
  if (files.includes(a) && files.includes(b)) {
    const revs = reviews.filter(r => String(r.createdAt || "").slice(0, 7) === a.slice(0, 7));
    A = windowScores(await snap(b), await snap(a), revs, "0000", ids);
  }
  const useA = A.n >= SEASONAL_A_MIN, useB = wins.month.n >= SEASONAL_B_MIN;
  let w = useA ? { a: 0.6, b: 0.25, c: 0.15 } : useB ? { a: 0, b: 0.6, c: 0.4 } : { a: 0, b: 0, c: 1 };
  if (useA && !useB) w = { a: 0.7, b: 0, c: 0.3 };
  const seasonal = {
    year: y, month, mode: modeOf(w), weights: w, countA: A.n, countB: wins.month.n, minA: SEASONAL_A_MIN, minB: SEASONAL_B_MIN,
    months: [month, month % 12 + 1],
    top: blendRank({ A: A.sc, B: wins.month.sc, w, rows: rowsOk, month, allPop, seed: "season" + today.slice(0, 7) }),
  };
  console.log(`인기 순위: 오늘 ${popular.day.length}(${popular.dayMode}, 반응 ${wins.day.n}) · 이번 주 ${popular.week.length}(${popular.weekMode}, ${wins.week.n}) · 이번 달 ${popular.month.length}(${popular.monthMode}, ${wins.month.n}) · 이맘때 ${seasonal.top.length}(${seasonal.mode}, 작년 ${A.n})`);
  return { popular, seasonal };
}

async function readJson(url, def) {
  try { return JSON.parse(await readFile(url, "utf8")); } catch (e) { return def; }
}

async function fetchReported() {
  try {
    const r = await fetch(GAS_URL + (GAS_URL.includes("?") ? "&" : "?") + "action=videoReports&t=" + Date.now(), { redirect: "follow" });
    const j = await r.json();
    return (j && j.ok && j.videos) || {};
  } catch (e) { return {}; }
}

// 유튜브 공식 oEmbed: 200 = 재생 가능, 401/403 = 퍼가기 막힘, 400/404 = 삭제·비공개
async function checkVideo(v) {
  const url = "https://www.youtube.com/oembed?format=json&url=" + encodeURIComponent("https://www.youtube.com/watch?v=" + v);
  for (let i = 0; i < 2; i++) {
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(10000) });
      if (r.status === 200) {
        try { const j = await r.json(); if (j && /^https:\/\/www\.youtube\.com\//.test(j.author_url || "")) return { s: "ok", u: j.author_url }; } catch (e) {}
        return "ok";
      }
      if (r.status === 401 || r.status === 403) return "noembed";
      if (r.status === 400 || r.status === 404) return "gone";
    } catch (e) {}
    await new Promise(res => setTimeout(res, 1500));
  }
  return "err";
}

async function pool(items, n, fn) {
  let i = 0;
  await Promise.all(Array.from({ length: n }, async () => { while (i < items.length) { const k = i++; await fn(items[k]); } }));
}

const esc = s => String(s || "").replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const short = (s, n) => { const t = String(s || "").replace(/\s+/g, " ").trim(); return t.length > n ? t.slice(0, n - 1) + "…" : t; };

// 활동마다 작은 공유 페이지: 카톡·문자에 붙이면 제목·설명·영상 썸네일이 미리보기로 뜨고, 열면 사이트의 그 활동으로 이동
async function writeSharePages(list, val) {
  const dir = new URL("a/", ROOT);
  await rm(dir, { recursive: true, force: true });
  await mkdir(dir, { recursive: true });
  const urls = [];
  for (const o of list) {
    const id = String(o.id).trim();
    if (!/^[A-Za-z0-9_-]{1,40}$/.test(id)) continue;
    const title = val(o.title_ko) || val(o.title_en) || id;
    const desc = short([val(o.rules_ko), val(o.equip_ko) && "준비물: " + val(o.equip_ko)].filter(Boolean).join(" "), 160);
    const page = SITE_URL + "a/" + id + ".html";
    const vid = String(o.videoId || "").trim();
    const html = `<!DOCTYPE html>
<html lang="ko"><head>
<meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)} | 오늘 체육 뭐 하지?</title>
<meta name="description" content="${esc(desc)}">
<meta name="robots" content="noindex, follow">
<meta property="og:type" content="article"><meta property="og:site_name" content="오늘 체육 뭐 하지?">
<meta property="og:title" content="${esc(title)}"><meta property="og:description" content="${esc(desc)}">
<meta property="og:url" content="${esc(page)}">${vid ? `
<meta property="og:image" content="https://i.ytimg.com/vi/${esc(vid)}/hqdefault.jpg">` : ""}
<meta name="twitter:card" content="summary_large_image">
<script>location.replace("../?id=${encodeURIComponent(id)}" + location.hash);</script>
<style>body{font-family:system-ui,sans-serif;max-width:640px;margin:40px auto;padding:0 16px;line-height:1.6;color:#111827}a{color:#2563eb}</style>
</head><body>
<h1>${esc(title)}</h1>
<p>${esc(short(val(o.rules_ko), 600))}</p>
<p><a href="../?id=${encodeURIComponent(id)}">「오늘 체육 뭐 하지?」에서 수업 보기</a>${vid ? ` · <a href="https://www.youtube.com/watch?v=${esc(vid)}">원본 영상(${esc(val(o.channel) || "YouTube")})</a>` : ""}</p>
</body></html>
`;
    await writeFile(new URL(id + ".html", dir), html);
    urls.push(page);
  }
  // 사이트맵에는 첫 화면만 넣는다(활동별 페이지는 공유용이라 검색 노출 안 함)
  const sm = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
<url><loc>${esc(SITE_URL)}</loc></url>
</urlset>
`;
  await writeFile(new URL("sitemap.xml", ROOT), sm);
  await writeFile(new URL("robots.txt", ROOT), `User-agent: *\nAllow: /\nSitemap: ${SITE_URL}sitemap.xml\n`);
}

function simpleHash(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0; }
  return h.toString(36);
}

if (!process.env.NO_MAIN) main().catch(e => { console.error(e.message || e); process.exit(1); });
