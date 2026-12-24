/**
 * 오늘 체육 뭐 하지? — 구글 시트 DB (Apps Script 웹 앱)
 *
 * 탭 구성 (없으면 자동 생성, 기존 탭은 건드리지 않음)
 *   수업        : 사이트에 보이는 모든 수업. status 칸을 "숨김"으로 바꾸면 사이트에서 사라짐
 *   후기        : 선생님 후기. 등록 즉시 공개. deleted 칸이 Y면 숨김(관리자 삭제)
 *   추천        : 수업별 추천 수
 *   저장        : 수업별 저장 수
 *   반응기록    : 기기별 추천·저장 기록 (한 기기당 수업마다 추천 1번, 저장 1번. 취소하면 줄이 지워짐)
 *   새수업제안  : 새 수업 제안 (관리자 승인 후 수업 탭으로 이동)
 *   수정제안    : 기존 수업 설명 수정 제안 (관리자 승인 후 수업 탭에 반영)
 *
 * 관리자 비밀번호는 이 스크립트 안(스크립트 속성)에만 저장되고 사이트 소스에는 없습니다.
 */

const SHEET_ID = '1luIzrAEw2EQBuaMZv_5LvrvnMVsfEn6dZxUR7zPsQZI';
const DEFAULT_ADMIN_PIN = 'CHANGE_ME'; // 공개 저장소용 자리표시자. 실제 비밀번호는 Apps Script 편집기에서만 넣으세요
const TZ = 'Asia/Seoul';
const LANGS = ['ko', 'en', 'ja'];

const TABS = {
  activities: {
    name: '수업',
    headers: ['id', 'status', 'country', 'curriculumArea', 'playType', 'place', 'groupSize', 'slotKey', 'gradeGroup',
      'equipment', 'videoId', 'youtubeUrl', 'defaultDur',
      'title_ko', 'rules_ko', 'caution_ko', 'tip_ko', 'equip_ko',
      'title_en', 'rules_en', 'caution_en', 'tip_en', 'equip_en',
      'title_ja', 'rules_ja', 'caution_ja', 'tip_ja', 'equip_ja',
      'createdAt', 'updatedAt',
      'source', 'channel', 'videoTitle', 'evidence', 'confidence', 'ai_ko', 'ai_en', 'ai_ja',
      // 새 분류(2026-10). 값은 JSON 배열 문자열. taxonomyReview는 관리자 검토용 메모(사이트에 안 나감)
      'playModes', 'sportTypes', 'lessonStages', 'requiredEquipment', 'optionalEquipment', 'mediaNeeds', 'taxonomyReview',
      // 2022 개정 교육과정 영역(운동·스포츠·표현). 옛 curriculumArea(2015)는 기록용으로 남김
      'curriculum2022']
  },
  reviews: {
    name: '후기',
    headers: ['reviewId', 'activityId', 'activityTitle', 'createdAt', 'teacher', 'grade', 'fitScore', 'rating', 'duration',
      'sessionType', 'lang', 'caution_ko', 'caution_en', 'caution_ja', 'tip_ko', 'tip_en', 'tip_ja', 'deleted', 'deviceId']
  },
  likes: {
    name: '추천',
    headers: ['activityId', 'count', 'updatedAt']
  },
  saves: {
    name: '저장',
    headers: ['activityId', 'count', 'updatedAt']
  },
  reactions: {
    name: '반응기록',
    headers: ['deviceId', 'activityId', 'kind', 'createdAt']
  },
  proposals: {
    name: '새수업제안',
    headers: ['proposalId', 'status', 'createdAt', 'title', 'lang', 'country', 'curriculumArea', 'playType', 'place',
      'groupSize', 'equipment', 'equipmentDetail', 'youtubeUrl', 'rules', 'duration', 'caution', 'resultActivityId',
      'playModes', 'sportTypes', 'lessonStages', 'requiredEquipment', 'optionalEquipment', 'mediaNeeds', 'curriculum2022']
  },
  reports: {
    name: '신고',
    headers: ['reportId', 'createdAt', 'kind', 'targetId', 'activityId', 'deviceId', 'reason', 'status']
  },
  edits: {
    name: '수정제안',
    headers: ['editId', 'status', 'createdAt', 'activityId', 'activityTitle', 'lang', 'proposer', 'reason',
      'title', 'rules', 'caution', 'tip', 'equip']
  }
};

const EDIT_FIELDS = ['title', 'rules', 'caution', 'tip', 'equip'];
const DEFAULT_TIP = {
  ko: '학급 인원과 공간에 맞춰 규칙을 조절해 보세요.',
  en: 'Adjust court size and number of balls for your class size.',
  ja: 'クラスの人数と場所に合わせてルールを調整してみてください。'
};

/* ----------------------------- 진입점 ----------------------------- */

function doGet(e) {
  try {
    const action = (e && e.parameter && e.parameter.action) || 'data';
    if (action === 'data') return json_(publicData_());
    if (action === 'social') return json_(socialData_()); // 추천·저장·후기만 (수업 내용은 사이트의 data/*.json)
    if (action === 'videoReports') return json_(videoReports_()); // 데이터 발행 때 먼저 확인할 영상
    if (action === 'actTabs') return json_(actTabs_());             // 데이터 발행용: 수업 탭 목록과 줄 수
    if (action === 'acts') return json_(actsPage_(e.parameter));    // 데이터 발행용: 탭 하나를 나눠 받기
    if (action === 'reviewsPage') return json_(reviewsPage_(e.parameter)); // 데이터 발행용: 후기를 나눠 받기 (src=main 또는 연도)
    if (action === 'reviewSources') return json_(reviewSources_());       // 데이터 발행용: 지금 파일 + 연도별 보관 파일 목록
    if (action === 'counts') { const visit = logVisit_(e.parameter); return json_({ ok: true, at: now_(), likes: countMap_('likes'), saves: countMap_('saves'), visit: visit }); }
    if (action === 'visitStats') return json_(visitStats_(e.parameter));   // 날짜별 방문 기기 수
    if (action === 'retention') return json_(retentionStats_(e.parameter)); // 첫 방문일별 재방문율 (3·7·14일 안에 다시 온 비율)
    if (action === 'reactionMonths') return json_(reactionMonths_());       // 데이터 발행용: 월별 추천·저장 수 (기기 번호 없음)
    if (action === 'recent') return json_(recentReviews_(e.parameter)); // 사이트용: 마지막 발행 이후 새 후기만
    return json_({ ok: false, error: 'unknown action' });
  } catch (err) {
    return json_({ ok: false, error: String(err) });
  }
}

function doPost(e) {
  try {
    const body = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    const a = body.action;

    // 누구나 가능
    if (a === 'addReview') return json_(withLock_(() => addReview_(body)));
    if (a === 'like') return json_(withLock_(() => like_(body.activityId)));
    if (a === 'react') return json_(withLock_(() => react_(body)));
    if (a === 'proposeActivity') return json_(withLock_(() => proposeActivity_(body.activity || {})));
    if (a === 'proposeEdit') return json_(withLock_(() => proposeEdit_(body.edit || {})));
    if (a === 'report') return json_(withLock_(() => report_(body)));
    if (a === 'checkPin') return json_({ ok: checkPin_(body.pin) });

    // 관리자만 가능
    if (!checkPin_(body.pin)) return json_({ ok: false, error: 'auth' });
    if (a === 'adminData') return json_(adminData_());
    if (a === 'deleteReview') return json_(withLock_(() => deleteReview_(body.reviewId)));
    if (a === 'resolveReport') return json_(withLock_(() => resolveReports_(body.targetId, body.kind)));
    if (a === 'approveProposal') return json_(withLock_(() => approveProposal_(body.proposalId)));
    if (a === 'rejectProposal') return json_(withLock_(() => setStatus_('proposals', 'proposalId', body.proposalId, '반려')));
    if (a === 'approveEdit') return json_(withLock_(() => approveEdit_(body.editId)));
    if (a === 'rejectEdit') return json_(withLock_(() => setStatus_('edits', 'editId', body.editId, '반려')));
    if (a === 'changePin') return json_(changePin_(body.newPin));
    if (a === 'archiveYear') return json_(withLock_(() => archiveYear_(Number(body.year))));
    if (a === 'archives') return json_({ ok: true, archives: getArchives_() });
    if (a === 'seedActivities') return json_(withLock_(() => seedActivities_(body.rows || [], !!body.force)));
    if (a === 'importActivities') return json_(withLock_(() => importActivities_(body.items || [])));
    if (a === 'applyTaxonomy') return json_(withLock_(() => applyTaxonomyMigration_(body.url || TAXONOMY_URL, !!body.overwrite)));

    return json_({ ok: false, error: 'unknown action' });
  } catch (err) {
    return json_({ ok: false, error: String(err) });
  }
}

/* ----------------------------- 공개 데이터 ----------------------------- */

/* ---------- 수업 탭 여러 개: 「수업」(1~5000), 「수업2」(5001~10000), 「수업3」… ----------
   이름이 '수업' 또는 '수업' + 숫자인 탭을 모두 수업 데이터로 읽는다. 새 수업(승인·등록)은 마지막 탭에 붙는다. */
const ACT_TAB_RE = /^수업(\d*)$/;

function activityTabs_() {
  const list = ss_().getSheets()
    .map(sh => ({ sh: sh, m: sh.getName().trim().match(ACT_TAB_RE) }))
    .filter(x => x.m)
    .map(x => ({ sh: x.sh, n: x.m[1] ? Number(x.m[1]) : 1 }))
    .sort((a, b) => a.n - b.n)
    .map(x => x.sh);
  if (!list.length) list.push(getTab_('activities'));
  return list;
}

// 머리글이 비어 있으면 updatedAt 뒤 두 칸을 channel, transcriptVerified로 본다(납품 32열 양식)
function actHeaders_(sh) {
  const lastCol = Math.max(sh.getLastColumn(), 1);
  const h = sh.getRange(1, 1, 1, lastCol).getValues()[0].map(x => String(x).trim());
  const u = h.indexOf('updatedAt');
  if (u >= 0 && h.indexOf('channel') < 0) {
    if (u + 1 < h.length && !h[u + 1]) h[u + 1] = 'channel';
    if (u + 2 < h.length && !h[u + 2] && h.indexOf('transcriptVerified') < 0) h[u + 2] = 'transcriptVerified';
  }
  return h;
}

// 모든 수업 탭을 하나로 합쳐 읽는다. where[i] = { sh, row(시트 줄 번호), h(그 탭의 머리글) }
function readAllActs_() {
  const headers = [];
  const parts = activityTabs_().map(sh => {
    const h = actHeaders_(sh);
    h.forEach(x => { if (x && headers.indexOf(x) < 0) headers.push(x); });
    const lastRow = sh.getLastRow();
    const values = lastRow > 1 ? sh.getRange(2, 1, lastRow - 1, h.length).getValues() : [];
    return { sh: sh, h: h, values: values };
  });
  const col = {};
  headers.forEach((x, i) => { col[x] = i; });
  const rows = [], where = [];
  parts.forEach(p => {
    p.values.forEach((v, i) => {
      const r = headers.map(() => '');
      p.h.forEach((x, j) => { if (x) r[col[x]] = cellOut_(v[j]); });
      rows.push(r);
      where.push({ sh: p.sh, row: i + 2, h: p.h });
    });
  });
  return { headers: headers, col: col, rows: rows, where: where };
}

// 시트의 마지막 n줄만 읽는다(후기처럼 아래로 계속 쌓이는 탭용)
function readLastRows_(key, n) {
  const sh = getTab_(key);
  const lastRow = sh.getLastRow(), lastCol = Math.max(sh.getLastColumn(), 1);
  const headers = sh.getRange(1, 1, 1, lastCol).getValues()[0].map(String);
  const col = {};
  headers.forEach((h, i) => { if (h) col[h] = i; });
  const start = Math.max(2, lastRow - n + 1);
  const rows = lastRow >= 2 ? sh.getRange(start, 1, lastRow - start + 1, lastCol).getValues().map(r => r.map(cellOut_)) : [];
  return { sheet: sh, headers: headers, col: col, rows: rows, start: start };
}

function visibleReview_(t, r, hidden) {
  return String(r[t.col.reviewId] || '').trim() && String(r[t.col.deleted] || '').trim().toUpperCase() !== 'Y' && !hidden[String(r[t.col.reviewId])];
}

// 데이터 발행용: 공개 후기를 2,000줄씩 (기기 번호 제외)
function reviewsPage_(p) {
  const srcName = String((p && p.src) || 'main');
  let sh = getTab_('reviews');
  if (srcName !== 'main') {
    const a = getArchives_().find(x => String(x.year) === srcName);
    sh = a ? archiveSheet_(a, 'reviews') : null;
    if (!sh) return { ok: false, error: '보관 파일을 찾을 수 없습니다: ' + srcName };
  }
  const lastRow = sh.getLastRow(), lastCol = Math.max(sh.getLastColumn(), 1);
  const headers = sh.getRange(1, 1, 1, lastCol).getValues()[0].map(String);
  const col = {};
  headers.forEach((h, i) => { if (h) col[h] = i; });
  const total = Math.max(lastRow - 1, 0);
  const offset = Math.max(0, Number(p && p.offset) || 0);
  const limit = Math.min(3000, Math.max(1, Number(p && p.limit) || 2000));
  const n = Math.max(0, Math.min(limit, total - offset));
  const t = { col: col };
  const hidden = hiddenReviewIds_();
  const rows = n > 0 ? sh.getRange(2 + offset, 1, n, lastCol).getValues().map(r => r.map(cellOut_)).filter(r => visibleReview_(t, r, hidden)) : [];
  return Object.assign({ ok: true, total: total, offset: offset }, publicTable_(headers, rows, ['deviceId']));
}

// 사이트용: since(마지막 발행 시각) 이후에 쓴 후기만. 최근 500줄만 보므로 후기가 아무리 많아도 가볍다
function recentReviews_(p) {
  const since = String((p && p.since) || '').trim();
  const t = readLastRows_('reviews', 500);
  const hidden = hiddenReviewIds_();
  const rows = t.rows.filter(r => visibleReview_(t, r, hidden) && (!since || String(r[t.col.createdAt] || '') >= since));
  return { ok: true, at: now_(), hidden: Object.keys(hidden), reviews: publicTable_(t.headers, rows, ['deviceId']) };
}

function appendAct_(obj) {
  const tabs = activityTabs_();
  const sh = tabs[tabs.length - 1];
  ensureTaxonomyColumns_(sh);
  const h = actHeaders_(sh);
  sh.appendRow(h.map(x => safeCell_(!x || obj[x] === undefined || obj[x] === null ? '' : obj[x])));
}

function actTabs_() {
  return { ok: true, tabs: activityTabs_().map(sh => ({ name: sh.getName(), rows: Math.max(sh.getLastRow() - 1, 0) })) };
}

function actsPage_(p) {
  const name = String((p && p.tab) || '').trim();
  const sh = activityTabs_().find(x => x.getName() === name);
  if (!sh) return { ok: false, error: '탭을 찾을 수 없습니다: ' + name };
  const total = Math.max(sh.getLastRow() - 1, 0);
  const offset = Math.max(0, Number(p.offset) || 0);
  const limit = Math.min(3000, Math.max(1, Number(p.limit) || 2000));
  const n = Math.max(0, Math.min(limit, total - offset));
  const h = actHeaders_(sh);
  const r = n > 0 ? sh.getRange(2 + offset, 1, n, h.length).getValues().map(row => row.map(cellOut_)) : [];
  return { ok: true, tab: name, total: total, offset: offset, h: h, r: r };
}

function publicData_() {
  const acts = readAllActs_();
  const actRows = acts.rows.filter(r => String(r[acts.col.id] || '').trim() && String(r[acts.col.status] || '').trim() !== '숨김');

  const revs = readTab_('reviews');
  const hidden = hiddenReviewIds_();
  const revRows = revs.rows.filter(r => filled_(revs, r, 'reviewId') && String(r[revs.col.deleted] || '').trim().toUpperCase() !== 'Y' && !hidden[String(r[revs.col.reviewId])]);

  return {
    ok: true,
    at: now_(),
    activities: { h: acts.headers, r: actRows },
    reviews: publicTable_(revs.headers, revRows, ['deviceId']),
    likes: countMap_('likes'),
    saves: countMap_('saves')
  };
}

// 사이트가 매번 받는 가벼운 데이터: 수업 내용은 빼고 추천·저장 수와 후기만
function socialData_() {
  const revs = readTab_('reviews');
  const hidden = hiddenReviewIds_();
  const revRows = revs.rows.filter(r => filled_(revs, r, 'reviewId') && String(r[revs.col.deleted] || '').trim().toUpperCase() !== 'Y' && !hidden[String(r[revs.col.reviewId])]);
  return {
    ok: true,
    at: now_(),
    reviews: publicTable_(revs.headers, revRows, ['deviceId']),
    likes: countMap_('likes'),
    saves: countMap_('saves')
  };
}

/* ----------------------------- 후기 ----------------------------- */

function meaningfulReview_(s) {
  const t = String(s || '').replace(/[\s.,!?~…·'"()\[\]\-_/\\:;^*+=#@%&|<>]+/g, '');
  if (!t || /^(없음|없어요|없습니다|무|해당\s*없음|none|n\/a|na|no|nothing|特になし|なし|ok|굿|good)$/i.test(t)) return false;
  const full = (t.match(/[가-힣ぁ-んァ-ヶ一-龥]/g) || []).length;
  const latin = (t.match(/[A-Za-z]/g) || []).length;
  return full + latin / 2 >= 5;
}

function addReview_(b) {
  const r = b.review || {};
  const activityId = clean_(b.activityId, 40);
  if (!activityId) return { ok: false, error: '수업 정보가 없습니다.' };
  let caution = clean_(r.caution, 1000);
  let tip = clean_(r.upgradeTip, 1000);
  // 자음만·한두 글자·'없음' 같은 내용은 비운 것으로 본다 (사이트 화면과 같은 기준)
  if (!meaningfulReview_(caution)) caution = '';
  if (!meaningfulReview_(tip)) tip = '';
  if (!caution && !tip) return { ok: false, error: '유의사항이나 팁을 한 문장(5글자 이상)으로 적어 주세요.' };
  const lang = LANGS.indexOf(r.lang) >= 0 ? r.lang : 'ko';
  const deviceId = /^[A-Za-z0-9-]{8,64}$/.test(String(b.deviceId || '')) ? String(b.deviceId) : '';

  // 같은 기기에서 하루(24시간)에 쓸 수 있는 후기는 5개까지 (후기가 많아져도 빠르게: 최근 2,000줄만 확인)
  if (deviceId) {
    const since = Utilities.formatDate(new Date(Date.now() - 24 * 3600 * 1000), TZ, 'yyyy-MM-dd HH:mm');
    const t = readLastRows_('reviews', 2000);
    const recent = t.rows.filter(x => String(x[t.col.deviceId] || '') === deviceId && String(x[t.col.createdAt] || '') >= since).length;
    if (recent >= REVIEW_DAILY_LIMIT) return { ok: false, error: '후기는 하루에 ' + REVIEW_DAILY_LIMIT + '개까지 쓸 수 있습니다. 내일 다시 써 주세요.' };
  }

  const row = {
    reviewId: 'rv-' + new Date().getTime() + '-' + Math.floor(Math.random() * 1000),
    activityId: activityId,
    activityTitle: clean_(b.title, 200),
    createdAt: now_(),
    teacher: clean_(r.teacher, 40) || '익명',
    grade: clean_(r.grade, 20),
    fitScore: clampNum_(r.fitScore, 1, 5, 5),
    rating: clampNum_(r.rating, 1, 5, 5),
    duration: clampNum_(r.duration, 5, 80, 25),
    sessionType: clean_(r.sessionType, 20),
    lang: lang,
    deleted: '',
    deviceId: deviceId
  };
  const c3 = translateAll_(caution, lang);
  const t3 = translateAll_(tip, lang);
  LANGS.forEach(l => { row['caution_' + l] = c3[l]; row['tip_' + l] = t3[l]; });

  appendObj_('reviews', row);
  const pub = Object.assign({}, row);
  delete pub.deviceId;
  return { ok: true, review: pub };
}

function deleteReview_(reviewId) {
  // 지금 파일과 연도별 보관 파일에서 후기 번호로 찾아 '삭제' 표시
  const sheets = [getTab_('reviews')].concat(getArchives_().map(a => archiveSheet_(a, 'reviews')).filter(Boolean));
  for (const sh of sheets) {
    if (sh.getLastRow() < 2) continue;
    const h = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0].map(String);
    const cId = h.indexOf('reviewId') + 1, cDel = h.indexOf('deleted') + 1;
    if (cId < 1 || cDel < 1) continue;
    const hit = sh.getRange(2, cId, sh.getLastRow() - 1, 1).createTextFinder(String(reviewId)).matchEntireCell(true).findNext();
    if (hit) { sh.getRange(hit.getRow(), cDel).setValue('Y'); return { ok: true }; }
  }
  return { ok: false, error: '후기를 찾을 수 없습니다.' };
}

/* ----------------------------- 연도별 보관 (후기·추천 기록) -----------------------------
   후기와 추천·저장 기록은 계속 쌓이므로, 지난 연도 것은 따로 구글 시트 파일(예: 「2026 후기·추천 기록 - 오늘 체육 뭐 하지」)로 옮긴다.
   수업 데이터와 추천·저장 수(합계)는 지금 파일에 그대로 둔다. 보관한 후기도 사이트에는 그대로 보인다. */
const ARCHIVE_PROP = 'REVIEW_ARCHIVES';

function getArchives_() {
  try { return JSON.parse(PropertiesService.getScriptProperties().getProperty(ARCHIVE_PROP) || '[]'); } catch (e) { return []; }
}

function archiveSheet_(a, key) {
  try { return SpreadsheetApp.openById(a.id).getSheetByName(TABS[key].name); } catch (e) { return null; }
}

function archiveYear_(year) {
  const thisYear = Number(Utilities.formatDate(new Date(), TZ, 'yyyy'));
  if (!year || year >= thisYear) return { ok: false, error: '지난 연도만 보관할 수 있습니다. (올해: ' + thisYear + ')' };
  const archives = getArchives_();
  let entry = archives.find(a => Number(a.year) === year);
  let file;
  if (entry) file = SpreadsheetApp.openById(entry.id);
  else {
    file = SpreadsheetApp.create(year + ' 후기·추천 기록 - 오늘 체육 뭐 하지');
    entry = { year: year, id: file.getId(), name: file.getName() };
  }
  const moved = {};
  ['reviews', 'reactions'].forEach(key => {
    const src = getTab_(key);
    const lastRow = src.getLastRow(), lastCol = Math.max(src.getLastColumn(), 1);
    const headers = src.getRange(1, 1, 1, lastCol).getValues()[0].map(String);
    const cAt = headers.indexOf('createdAt');
    let dst = file.getSheetByName(TABS[key].name);
    if (!dst) {
      dst = file.insertSheet(TABS[key].name);
      dst.getRange(1, 1, 1, headers.length).setValues([headers]);
      dst.setFrozenRows(1);
    }
    if (lastRow < 2 || cAt < 0) { moved[key] = 0; return; }
    // 기록은 시간순으로 아래에 쌓이므로, 위에서부터 그 연도 이하인 줄을 한 덩어리로 옮긴다
    const values = src.getRange(2, 1, lastRow - 1, lastCol).getValues();
    let n = 0;
    while (n < values.length && String(cellOut_(values[n][cAt])).slice(0, 4) !== '' && Number(String(cellOut_(values[n][cAt])).slice(0, 4)) <= year) n++;
    if (n > 0) {
      dst.getRange(dst.getLastRow() + 1, 1, n, lastCol).setValues(values.slice(0, n));
      src.deleteRows(2, n);
    }
    moved[key] = n;
  });
  // 기본 시트 1이 남아 있으면 지운다
  const blank = file.getSheetByName('Sheet1') || file.getSheetByName('시트1');
  if (blank && file.getSheets().length > 1) file.deleteSheet(blank);
  if (!archives.find(a => Number(a.year) === year)) archives.push(entry);
  archives.sort((a, b) => a.year - b.year);
  PropertiesService.getScriptProperties().setProperty(ARCHIVE_PROP, JSON.stringify(archives));
  return { ok: true, year: year, url: file.getUrl(), reviews: moved.reviews, reactions: moved.reactions };
}

function reviewSources_() {
  const out = [{ src: 'main', rows: Math.max(getTab_('reviews').getLastRow() - 1, 0) }];
  getArchives_().forEach(a => {
    const sh = archiveSheet_(a, 'reviews');
    if (sh) out.push({ src: String(a.year), rows: Math.max(sh.getLastRow() - 1, 0) });
  });
  return { ok: true, sources: out };
}

/* ----------------------------- 신고 (후기·영상) ----------------------------- */

const REVIEW_DAILY_LIMIT = 5;
const REVIEW_HIDE_REPORTS = 3; // 서로 다른 기기 3곳에서 신고하면 관리자가 보기 전까지 숨김

function report_(b) {
  const kind = String(b.kind || '');
  if (['review', 'video', 'takedown'].indexOf(kind) < 0) return { ok: false, error: 'bad request' };
  const targetId = clean_(b.targetId, 200);
  const deviceId = String(b.deviceId || '').trim();
  if (!targetId || !/^[A-Za-z0-9-]{8,64}$/.test(deviceId)) return { ok: false, error: 'bad request' };
  const t = readTab_('reports');
  const dup = t.rows.some(r => String(r[t.col.kind]) === kind && String(r[t.col.targetId]) === targetId && String(r[t.col.deviceId]) === deviceId);
  if (dup) return { ok: true, already: true };
  appendObj_('reports', {
    reportId: 'rp-' + new Date().getTime() + '-' + Math.floor(Math.random() * 1000),
    createdAt: now_(),
    kind: kind,
    targetId: targetId,
    activityId: clean_(b.activityId, 40),
    deviceId: deviceId,
    reason: clean_(b.reason, 300),
    status: '대기'
  });
  return { ok: true };
}

// 공개 응답에서 기기 번호처럼 밖에 보이면 안 되는 칸을 뺀다
function publicTable_(headers, rows, drop) {
  const keep = headers.map((h, i) => drop.indexOf(h) < 0 ? i : -1).filter(i => i >= 0);
  return { h: keep.map(i => headers[i]), r: rows.map(r => keep.map(i => r[i])) };
}

function openReports_() {
  const t = readTab_('reports');
  return t.rows.filter(r => filled_(t, r, 'reportId') && String(r[t.col.status] || '').trim() === '대기').map(r => rowToObj_(t, r));
}

function hiddenReviewIds_() {
  const devices = {};
  openReports_().filter(o => o.kind === 'review').forEach(o => {
    (devices[o.targetId] = devices[o.targetId] || {})[o.deviceId] = true;
  });
  const out = {};
  Object.keys(devices).forEach(id => { if (Object.keys(devices[id]).length >= REVIEW_HIDE_REPORTS) out[id] = true; });
  return out;
}

function videoReports_() {
  const map = {};
  openReports_().filter(o => o.kind === 'video').forEach(o => { map[o.targetId] = (map[o.targetId] || 0) + 1; });
  return { ok: true, videos: map };
}

// 관리자가 신고를 처리(후기 삭제 또는 문제없음)하면 그 대상의 신고를 모두 '처리'로 바꾼다
function resolveReports_(targetId, kind) {
  const t = readTab_('reports');
  let n = 0;
  t.rows.forEach((r, i) => {
    if (String(r[t.col.targetId]) === String(targetId) && (!kind || String(r[t.col.kind]) === kind) && String(r[t.col.status]) === '대기') {
      t.sheet.getRange(i + 2, t.col.status + 1).setValue('처리');
      n++;
    }
  });
  return { ok: true, resolved: n };
}

/* ----------------------------- 추천 (이전 버전 사이트용, 기기 기록 없음) ----------------------------- */

function like_(activityId) {
  activityId = clean_(activityId, 40);
  if (!activityId) return { ok: false };
  const t = readTab_('likes');
  const idx = t.rows.findIndex(r => String(r[t.col.activityId]) === activityId);
  let count;
  if (idx < 0) {
    count = 1;
    appendObj_('likes', { activityId: activityId, count: 1, updatedAt: now_() });
  } else {
    count = (Number(t.rows[idx][t.col.count]) || 0) + 1;
    t.sheet.getRange(idx + 2, t.col.count + 1).setValue(count);
    t.sheet.getRange(idx + 2, t.col.updatedAt + 1).setValue(now_());
  }
  return { ok: true, count: count };
}

/* ----------------------------- 추천·저장 (기기당 1번, 취소 가능) ----------------------------- */

const REACT_TABS = { like: 'likes', save: 'saves' };

/**
 * body: { kind: 'like'|'save', activityId, deviceId, on: true|false, legacy?: true }
 * 같은 기기가 같은 수업에 두 번 눌러도 한 번만 셉니다. 취소하면 기록을 지우고 1 줄입니다.
 * legacy: 기기 기록이 생기기 전(이전 버전)에 누른 추천을 취소할 때만 씁니다.
 */
function react_(b) {
  const kind = String(b.kind || '');
  const countKey = REACT_TABS[kind];
  const activityId = clean_(b.activityId, 40);
  const deviceId = String(b.deviceId || '').trim();
  if (!countKey || !activityId || !/^[A-Za-z0-9-]{8,64}$/.test(deviceId)) return { ok: false, error: 'bad request' };
  const on = b.on === true;

  // 기록이 많아져도 빠르게: 기기 번호 칸에서 그 기기의 줄만 찾아 확인한다
  const sh = getTab_('reactions');
  const hdr = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0].map(String);
  const cDev = hdr.indexOf('deviceId') + 1, cAct = hdr.indexOf('activityId') + 1, cKind = hdr.indexOf('kind') + 1;
  let rowNum = -1;
  if (sh.getLastRow() > 1) {
    const hits = sh.getRange(2, cDev, sh.getLastRow() - 1, 1).createTextFinder(deviceId).matchEntireCell(true).findAll();
    for (const h of hits) {
      const r = h.getRow();
      if (String(sh.getRange(r, cAct).getValue()) === activityId && String(sh.getRange(r, cKind).getValue()) === kind) { rowNum = r; break; }
    }
  }

  if (on) {
    if (rowNum > 0) return { ok: true, on: true, count: getCount_(countKey, activityId) };
    appendObj_('reactions', { deviceId: deviceId, activityId: activityId, kind: kind, createdAt: now_() });
    return { ok: true, on: true, count: addCount_(countKey, activityId, 1) };
  }

  if (rowNum < 0 && !on) {
    // 지난 연도에 누른 추천·저장이면 보관 파일에서 지운다
    for (const a of getArchives_()) {
      const ash = archiveSheet_(a, 'reactions');
      if (!ash || ash.getLastRow() < 2) continue;
      const ah = ash.getRange(1, 1, 1, ash.getLastColumn()).getValues()[0].map(String);
      const hits = ash.getRange(2, ah.indexOf('deviceId') + 1, ash.getLastRow() - 1, 1).createTextFinder(deviceId).matchEntireCell(true).findAll();
      const hit = hits.find(h => String(ash.getRange(h.getRow(), ah.indexOf('activityId') + 1).getValue()) === activityId &&
        String(ash.getRange(h.getRow(), ah.indexOf('kind') + 1).getValue()) === kind);
      if (hit) { ash.deleteRow(hit.getRow()); return { ok: true, on: false, count: addCount_(countKey, activityId, -1) }; }
    }
  }

  if (rowNum > 0) {
    sh.deleteRow(rowNum);
    return { ok: true, on: false, count: addCount_(countKey, activityId, -1) };
  }
  if (kind === 'like' && b.legacy === true) {
    return { ok: true, on: false, count: addCount_(countKey, activityId, -1) };
  }
  return { ok: true, on: false, count: getCount_(countKey, activityId) };
}

/* ----------------------------- 월별 추천·저장 (이달의 인기 수업) -----------------------------
   반응기록(지금 파일 + 연도별 보관 파일)에서 '누른 달'만 세어 돌려준다. 어느 해든 같은 달끼리 합친다.
   취소한 추천·저장은 기록이 지워지므로 세지 않는다. 기기 번호는 내보내지 않는다.
   결과: { months: { "11": { "pe-xxx": [추천 수, 저장 수] } } } */
function reactionMonths_() {
  const sheets = [getTab_('reactions')].concat(getArchives_().map(a => archiveSheet_(a, 'reactions')).filter(Boolean));
  const months = {};
  sheets.forEach(sh => {
    const lastRow = sh.getLastRow(), lastCol = sh.getLastColumn();
    if (lastRow < 2 || lastCol < 1) return;
    const h = sh.getRange(1, 1, 1, lastCol).getValues()[0].map(String);
    const cAct = h.indexOf('activityId'), cKind = h.indexOf('kind'), cAt = h.indexOf('createdAt');
    if (cAct < 0 || cKind < 0 || cAt < 0) return;
    sh.getRange(2, 1, lastRow - 1, lastCol).getValues().forEach(r => {
      const id = String(r[cAct] || '').trim();
      const k = String(r[cKind] || '');
      const mm = Number(String(cellOut_(r[cAt]) || '').slice(5, 7));
      if (!id || !(mm >= 1 && mm <= 12) || (k !== 'like' && k !== 'save')) return;
      const m = months[mm] || (months[mm] = {});
      const v = m[id] || (m[id] = [0, 0]);
      v[k === 'like' ? 0 : 1]++;
    });
  });
  return { ok: true, months: months };
}

function countMap_(key) {
  const t = readTab_(key);
  const map = {};
  t.rows.filter(r => filled_(t, r, 'activityId')).forEach(r => { map[r[t.col.activityId]] = Number(r[t.col.count]) || 0; });
  return map;
}

function getCount_(key, activityId) {
  const t = readTab_(key);
  const row = t.rows.find(r => String(r[t.col.activityId]) === activityId);
  return row ? (Number(row[t.col.count]) || 0) : 0;
}

function addCount_(key, activityId, delta) {
  const t = readTab_(key);
  const idx = t.rows.findIndex(r => String(r[t.col.activityId]) === activityId);
  if (idx < 0) {
    const count = Math.max(0, delta);
    appendObj_(key, { activityId: activityId, count: count, updatedAt: now_() });
    return count;
  }
  const count = Math.max(0, (Number(t.rows[idx][t.col.count]) || 0) + delta);
  t.sheet.getRange(idx + 2, t.col.count + 1).setValue(count);
  t.sheet.getRange(idx + 2, t.col.updatedAt + 1).setValue(now_());
  return count;
}

/* ----------------------------- 새 수업 제안 ----------------------------- */

function proposeActivity_(p) {
  const title = clean_(p.title, 200);
  const rules = clean_(p.rules, 3000);
  if (!title || !rules) return { ok: false, error: '활동명과 활동 내용을 입력해 주세요.' };
  const row = {
    proposalId: 'pr-' + new Date().getTime(),
    status: '대기',
    createdAt: now_(),
    title: title,
    lang: LANGS.indexOf(p.lang) >= 0 ? p.lang : 'ko',
    country: clean_(p.country, 20) || '한국',
    curriculumArea: clean_(p.curriculumArea, 20),
    curriculum2022: ALLOWED.curriculum2022.indexOf(String(p.curriculum2022 || p.curriculumArea || '')) >= 0 ? String(p.curriculum2022 || p.curriculumArea) : '',
    playType: clean_(p.playType, 40),
    place: listStr_(p.place),
    groupSize: clean_(p.groupSize, 40),
    equipment: listStr_(p.equipment),
    equipmentDetail: clean_(p.equipmentDetail, 300),
    youtubeUrl: clean_(p.youtubeUrl, 300),
    rules: rules,
    duration: clampNum_(p.duration, 5, 80, 25),
    caution: clean_(p.caution, 1000),
    resultActivityId: '',
    playModes: jsonList_(p.playModes, 'playModes'),
    sportTypes: jsonList_(p.sportTypes, 'sportTypes'),
    lessonStages: jsonList_(p.lessonStages, 'lessonStages'),
    requiredEquipment: jsonList_(p.requiredEquipment, 'equipment'),
    optionalEquipment: jsonList_(p.optionalEquipment, 'equipment'),
    mediaNeeds: jsonList_(p.mediaNeeds, 'mediaNeeds')
  };
  appendObj_('proposals', row);
  return { ok: true };
}

function approveProposal_(proposalId) {
  const t = readTab_('proposals');
  const idx = t.rows.findIndex(r => String(r[t.col.proposalId]) === String(proposalId));
  if (idx < 0) return { ok: false, error: '제안을 찾을 수 없습니다.' };
  const p = rowToObj_(t, t.rows[idx]);
  if (p.status !== '대기') return { ok: false, error: '이미 처리된 제안입니다.' };

  const lang = LANGS.indexOf(p.lang) >= 0 ? p.lang : 'ko';
  const dur = Number(p.duration) || 25;
  // id = 'pe-u' + 제안 시각 → 사이트 「최신순」이 제안이 들어온 순서를 따름
  const pm = String(p.proposalId).match(/^pr-(\d+)$/);
  const id = 'pe-u' + (pm ? pm[1] : new Date().getTime());
  const act = {
    id: id,
    status: '게시',
    country: p.country || '한국',
    curriculumArea: p.curriculumArea,
    curriculum2022: p.curriculum2022 || '',
    playType: p.playType,
    place: p.place,
    groupSize: p.groupSize,
    slotKey: dur <= 16 ? '도입·자투리' : (dur <= 28 ? '반차시' : '1차시'),
    gradeGroup: '1~2학년,3~4학년,5~6학년',
    equipment: p.equipment,
    videoId: youtubeId_(p.youtubeUrl),
    youtubeUrl: p.youtubeUrl,
    defaultDur: dur,
    playModes: p.playModes || '[]',
    sportTypes: p.sportTypes || '[]',
    lessonStages: p.lessonStages || '["본활동"]',
    requiredEquipment: p.requiredEquipment || '[]',
    optionalEquipment: p.optionalEquipment || '[]',
    mediaNeeds: p.mediaNeeds || '[]',
    source: '교사 제안',
    createdAt: now_(),
    updatedAt: now_()
  };
  const fields = { title: p.title, rules: p.rules, caution: p.caution, equip: p.equipmentDetail };
  Object.keys(fields).forEach(f => {
    const tr = translateAll_(fields[f], lang);
    LANGS.forEach(l => { act[f + '_' + l] = tr[l]; });
  });
  LANGS.forEach(l => { act['tip_' + l] = DEFAULT_TIP[l]; });

  appendAct_(act);
  t.sheet.getRange(idx + 2, t.col.status + 1).setValue('승인');
  t.sheet.getRange(idx + 2, t.col.resultActivityId + 1).setValue(id);
  return { ok: true, activityId: id };
}

/* ----------------------------- 수정 제안 ----------------------------- */

function proposeEdit_(p) {
  const activityId = clean_(p.activityId, 40);
  if (!activityId) return { ok: false, error: '수업 정보가 없습니다.' };
  const row = {
    editId: 'ed-' + new Date().getTime(),
    status: '대기',
    createdAt: now_(),
    activityId: activityId,
    activityTitle: clean_(p.activityTitle, 200),
    lang: LANGS.indexOf(p.lang) >= 0 ? p.lang : 'ko',
    proposer: clean_(p.proposer, 40) || '익명',
    reason: clean_(p.reason, 500)
  };
  let changed = 0;
  EDIT_FIELDS.forEach(f => {
    row[f] = clean_(p[f], 3000);
    if (row[f]) changed++;
  });
  if (!changed) return { ok: false, error: '바꿀 내용이 없습니다.' };
  appendObj_('edits', row);
  return { ok: true };
}

function approveEdit_(editId) {
  const et = readTab_('edits');
  const eIdx = et.rows.findIndex(r => String(r[et.col.editId]) === String(editId));
  if (eIdx < 0) return { ok: false, error: '수정 제안을 찾을 수 없습니다.' };
  const ed = rowToObj_(et, et.rows[eIdx]);
  if (ed.status !== '대기') return { ok: false, error: '이미 처리된 제안입니다.' };

  const at = readAllActs_();
  const aIdx = at.rows.findIndex(r => String(r[at.col.id]) === String(ed.activityId));
  if (aIdx < 0) return { ok: false, error: '수업 탭에서 해당 수업을 찾을 수 없습니다. 먼저 기본 수업을 시트에 올려 주세요.' };

  // 그 수업이 들어 있는 탭의 줄을 그대로 읽어 고친다(탭마다 칸 순서가 달라도 머리글 이름으로 찾음)
  const w = at.where[aIdx];
  const tcol = {};
  w.h.forEach((x, i) => { if (x) tcol[x] = i; });
  const lang = LANGS.indexOf(ed.lang) >= 0 ? ed.lang : 'ko';
  const row = w.sh.getRange(w.row, 1, 1, w.h.length).getValues()[0];
  EDIT_FIELDS.forEach(f => {
    const val = String(ed[f] || '').trim();
    if (!val || tcol[f + '_' + lang] === undefined) return;
    if (String(row[tcol[f + '_' + lang]] || '') === val) return; // 바뀐 칸만 반영
    const tr = translateAll_(val, lang);
    LANGS.forEach(l => { if (tcol[f + '_' + l] !== undefined) row[tcol[f + '_' + l]] = safeCell_(tr[l]); });
  });
  if (tcol.updatedAt !== undefined) row[tcol.updatedAt] = now_();
  w.sh.getRange(w.row, 1, 1, row.length).setValues([row.map(safeCell_)]);
  et.sheet.getRange(eIdx + 2, et.col.status + 1).setValue('승인');
  return { ok: true };
}

/* ----------------------------- AI 수집 자료 일괄 등록 ----------------------------- */

const ALLOWED = {
  curriculumArea: ['건강', '도전', '경쟁', '표현', '안전·인성'],
  curriculum2022: ['운동', '스포츠', '표현'],
  playType: ['준비운동·코디네이션', '팀빌딩·협동형', '술래잡기·태그형', '피구·투척형', '축구·발구기형', '농구·핸드볼형',
    '럭비·보물탈환형', '네트·라켓형', '필드·티볼·야구형', '플라잉디스크·하키형', '줄넘기·리듬스텝형',
    '육상·릴레이·순발력형', '표적·컬링·보치아형', '전래·전통놀이형'],
  place: ['교실', '강당', '운동장', '수영장'],
  playModes: ['술래잡기·태그', '피하기·맞히기', '표적 맞히기', '진지·보물탈환', '릴레이', '협동 미션'],
  sportTypes: ['육상', '축구·풋살', '농구·넷볼·핸드볼', '배구·족구', '야구·티볼·발야구', '라켓 운동', '하키·플로어볼',
    '플라잉디스크', '럭비·미식축구', '킨볼·대형공 운동', '체조·기구운동', '수영·물놀이', '춤·신체표현', '체력·기본 움직임',
    '줄넘기', '스태킹·저글링', '전통놀이·씨름', '표적 운동'],
  lessonStages: ['도입·준비운동', '본활동', '정리운동'],
  mediaNeeds: ['화면', '음향'],
  groupSize: ['소규모·짝·모둠 (2~10명)', '학급 전체 (15~30명)', '대집단·합동 (30명+)'],
  grades: ['1~2학년', '3~4학년', '5~6학년'],
  equipment: ['없음(맨손)', '폼볼/피구공', '축구/농구/배구공', '럭비공/태그벨트', '큰공(짐볼/킨볼)', '풍선/탱탱볼/비치볼',
    '콩주머니(빈백)/보치아', '플라잉디스크(원반)', '줄넘기/긴줄/고무줄', '라켓/스틱(플로어볼/패드민턴)', '훌라후프',
    '접시콘/라바콘', '원마커(스팟)', '펀스틱(스펀지봉)', '미트/스태킹컵(종이컵)', '스카프/꼬리끈', '스텝래더(사다리)/허들',
    '파라슈트(낙하산)/타프', '팀조끼', '스쿠터보드/매트', '의자/책상',
    '네트/골대', '수건/양말공/신문지', '바구니/상자', '뜀틀/철봉/평균대', '볼링핀/표적', '탁구공/테니스공(작은 공)'],
  country: ['한국', '일본', '미국', '캐나다', '호주', '영국', '독일', '스페인', '프랑스', '글로벌', '미확인'],
  confidence: ['높음', '중간', '낮음']
};

/**
 * 하네스(argon-harness.txt) 형식의 항목 배열을 받아
 * 1) 형식·허용값 검사 2) 시트 안 중복 검사 3) 유튜브에 영상이 실제로 있는지 확인
 * 을 모두 통과한 것만 번역해서 '수업' 탭에 추가한다.
 */
function importActivities_(items) {
  if (!Array.isArray(items) || !items.length) return { ok: false, error: '등록할 항목이 없습니다.' };
  if (items.length > 15) return { ok: false, error: '한 번에 15개까지만 등록할 수 있습니다. (번역 시간 때문)' };

  const at = readAllActs_();
  const usedVideos = {};
  at.rows.forEach(r => { const v = String(r[at.col.videoId] || ''); if (v) usedVideos[v] = true; });

  const results = [];
  const toAdd = [];
  items.forEach((it, i) => {
    const vid = String((it && it.videoId) || '').trim();
    const res = { index: i, videoId: vid, title: clean_(it && it.title_ko, 200) };
    const problems = validateImportItem_(it);
    if (!problems.length && usedVideos[vid]) problems.push('이미 등록된 영상');
    if (!problems.length) {
      const yt = youtubeLookup_(vid);
      if (!yt) problems.push('유튜브에 없는 영상');
      else { res.channel = yt.author_name; res.videoTitle = yt.title; }
    }
    if (problems.length) { res.ok = false; res.problems = problems; results.push(res); return; }
    usedVideos[vid] = true;
    res.ok = true;
    results.push(res);
    toAdd.push({ it: it, yt: { channel: res.channel, title: res.videoTitle } });
  });

  toAdd.forEach((x, n) => {
    const it = x.it;
    const act = {
      id: 'pe-' + it.videoId,
      status: '게시',
      country: it.country,
      curriculumArea: it.curriculumArea || '',
      curriculum2022: ALLOWED.curriculum2022.indexOf(it.curriculum2022) >= 0 ? it.curriculum2022 : '',
      playType: it.playType,
      place: it.place.join(','),
      groupSize: it.groupSize,
      slotKey: '',
      gradeGroup: it.grades.join(','),
      equipment: it.equipment.join(','),
      playModes: jsonList_(it.playModes, 'playModes'),
      sportTypes: jsonList_(it.sportTypes, 'sportTypes'),
      lessonStages: jsonList_(it.lessonStages, 'lessonStages'),
      requiredEquipment: jsonList_(it.requiredEquipment, 'equipment'),
      optionalEquipment: jsonList_(it.optionalEquipment, 'equipment'),
      mediaNeeds: jsonList_(it.mediaNeeds, 'mediaNeeds'),
      videoId: it.videoId,
      youtubeUrl: 'https://www.youtube.com/watch?v=' + it.videoId,
      defaultDur: '',
      source: 'AI 수집',
      channel: x.yt.channel,          // 유튜브에서 직접 확인한 값
      videoTitle: x.yt.title,         // 유튜브에서 직접 확인한 값
      evidence: (it.quotes || []).map(q => clean_(q, 300)).join('\n'),
      confidence: it.confidence,
      createdAt: now_(),
      updatedAt: now_()
    };
    const fields = { title: it.title_ko, rules: it.rules_ko, caution: it.caution_ko, tip: it.tip_ko, equip: it.equipment_ko };
    Object.keys(fields).forEach(f => {
      const tr = translateAll_(clean_(fields[f], 3000), 'ko');
      LANGS.forEach(l => { act[f + '_' + l] = tr[l]; });
    });
    const ideas = (it.aiIdeas || []).map(s => clean_(s, 300)).filter(Boolean).join('\n');
    const trIdeas = translateAll_(ideas, 'ko');
    LANGS.forEach(l => { act['ai_' + l] = trIdeas[l]; });
    appendAct_(act);
  });

  return { ok: true, added: toAdd.length, rejected: results.filter(r => !r.ok).length, results: results };
}

function validateImportItem_(it) {
  const p = [];
  if (!it || typeof it !== 'object') return ['항목 형식이 아님'];
  if (!/^[A-Za-z0-9_-]{11}$/.test(String(it.videoId || ''))) p.push('videoId 형식 오류');
  ['title_ko', 'rules_ko', 'channel', 'videoTitle'].forEach(k => { if (!String(it[k] || '').trim()) p.push(k + ' 비어 있음'); });
  if (!Array.isArray(it.quotes) || it.quotes.filter(q => String(q || '').trim()).length < 2) p.push('자막 근거(quotes) 2개 미만');
  // 교육과정 영역: 2022(운동·스포츠·표현) 또는 옛 2015 값 중 하나는 있어야 함
  if (ALLOWED.curriculum2022.indexOf(it.curriculum2022) < 0 && ALLOWED.curriculumArea.indexOf(it.curriculumArea) < 0) p.push('curriculum2022 허용값 아님: ' + it.curriculum2022);
  ['groupSize', 'country', 'confidence'].forEach(k => {
    if (ALLOWED[k].indexOf(it[k]) < 0) p.push(k + ' 허용값 아님: ' + it[k]);
  });
  // 새 분류가 있으면 그걸 쓰고(playType 없어도 됨), 없으면 옛 playType이 있어야 한다
  const hasNew = Array.isArray(it.lessonStages) && it.lessonStages.length > 0;
  if (!hasNew && ALLOWED.playType.indexOf(it.playType) < 0) p.push('lessonStages 또는 playType 필요');
  if ((!Array.isArray(it.equipment) || !it.equipment.length) && Array.isArray(it.requiredEquipment) && it.requiredEquipment.length) {
    it.equipment = it.requiredEquipment.concat(it.optionalEquipment || []);
  }
  [['playModes', 'playModes'], ['sportTypes', 'sportTypes'], ['lessonStages', 'lessonStages'],
   ['requiredEquipment', 'equipment'], ['optionalEquipment', 'equipment'], ['mediaNeeds', 'mediaNeeds']].forEach(([k, a]) => {
    if (it[k] === undefined) return;
    if (!Array.isArray(it[k])) { p.push(k + '는 배열이어야 함'); return; }
    it[k].forEach(v => { if (ALLOWED[a].indexOf(v) < 0) p.push(k + ' 허용값 아님: ' + v); });
  });
  ['place', 'grades', 'equipment'].forEach(k => {
    if (!Array.isArray(it[k]) || !it[k].length) p.push(k + ' 비어 있음');
    else it[k].forEach(v => { if (ALLOWED[k].indexOf(v) < 0) p.push(k + ' 허용값 아님: ' + v); });
  });
  return p;
}

function youtubeLookup_(videoId) {
  try {
    const res = UrlFetchApp.fetch('https://www.youtube.com/oembed?format=json&url=' +
      encodeURIComponent('https://www.youtube.com/watch?v=' + videoId), { muteHttpExceptions: true });
    if (res.getResponseCode() !== 200) return null;
    return JSON.parse(res.getContentText());
  } catch (e) {
    return null;
  }
}

/* ----------------------------- 관리자 ----------------------------- */

function adminData_() {
  const p = readTab_('proposals');
  const e = readTab_('edits');
  return {
    ok: true,
    proposals: p.rows.map(r => rowToObj_(p, r)).filter(o => o.status === '대기'),
    edits: e.rows.map(r => rowToObj_(e, r)).filter(o => o.status === '대기'),
    reports: openReports_().map(o => { delete o.deviceId; return o; })
  };
}

function setStatus_(key, idField, idVal, status) {
  const t = readTab_(key);
  const idx = t.rows.findIndex(r => String(r[t.col[idField]]) === String(idVal));
  if (idx < 0) return { ok: false, error: '항목을 찾을 수 없습니다.' };
  t.sheet.getRange(idx + 2, t.col.status + 1).setValue(status);
  return { ok: true };
}

function checkPin_(pin) {
  if (!pin) return false;
  const saved = PropertiesService.getScriptProperties().getProperty('ADMIN_PIN') || DEFAULT_ADMIN_PIN;
  return String(pin) === saved;
}

function changePin_(newPin) {
  newPin = String(newPin || '').trim();
  if (newPin.length < 4) return { ok: false, error: '4글자 이상으로 입력해 주세요.' };
  PropertiesService.getScriptProperties().setProperty('ADMIN_PIN', newPin);
  return { ok: true };
}

function seedActivities_(rows, force) {
  const t = readTab_('activities');
  const existing = t.rows.filter(r => filled_(t, r, 'id')).length;
  if (existing > 0 && !force) {
    return { ok: false, error: '수업 탭에 이미 ' + existing + '건이 있습니다.', existing: existing };
  }
  if (t.rows.length > 0) t.sheet.getRange(2, 1, t.rows.length, t.headers.length).clearContent();
  if (!rows.length) return { ok: true, count: 0 };
  const stamp = now_();
  const values = rows.map(o => t.headers.map(h => {
    if (h === 'status') return o.status || '게시';
    if (h === 'createdAt' || h === 'updatedAt') return o[h] || stamp;
    return safeCell_(o[h] === undefined || o[h] === null ? '' : o[h]);
  }));
  t.sheet.getRange(2, 1, values.length, t.headers.length).setValues(values);
  return { ok: true, count: values.length };
}

/* ----------------------------- 시트 도우미 ----------------------------- */

function ss_() {
  return SpreadsheetApp.openById(SHEET_ID);
}

function getTab_(key) {
  const def = TABS[key];
  const ss = ss_();
  let sh = ss.getSheetByName(def.name);
  if (!sh) {
    sh = ss.insertSheet(def.name);
    sh.getRange(1, 1, 1, def.headers.length).setValues([def.headers]);
    sh.setFrozenRows(1);
    return sh;
  }
  // 빠진 머리글이 있으면 오른쪽에 추가 (기존 칸 순서는 유지)
  const lastCol = Math.max(sh.getLastColumn(), 1);
  const cur = sh.getRange(1, 1, 1, lastCol).getValues()[0].map(String);
  if (cur.every(h => !h)) {
    sh.getRange(1, 1, 1, def.headers.length).setValues([def.headers]);
    sh.setFrozenRows(1);
  } else {
    const missing = def.headers.filter(h => cur.indexOf(h) < 0);
    if (missing.length) sh.getRange(1, cur.length + 1, 1, missing.length).setValues([missing]);
  }
  return sh;
}

function readTab_(key) {
  const sh = getTab_(key);
  const lastRow = sh.getLastRow();
  const lastCol = sh.getLastColumn();
  const values = lastRow > 0 ? sh.getRange(1, 1, lastRow, lastCol).getValues() : [[]];
  const headers = values[0].map(String);
  const col = {};
  headers.forEach((h, i) => { if (h) col[h] = i; });
  // rows[i] 는 시트의 (i + 2)번째 줄. 빈 줄도 위치 유지를 위해 그대로 둠
  const rows = values.slice(1).map(r => r.map(cellOut_));
  return { sheet: sh, headers: headers, col: col, rows: rows };
}

function appendObj_(key, obj) {
  const sh = getTab_(key);
  const headers = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0].map(String);
  sh.appendRow(headers.map(h => safeCell_(obj[h] === undefined || obj[h] === null ? '' : obj[h])));
}

function filled_(t, row, idField) {
  return String(row[t.col[idField]] || '').trim() !== '';
}

function rowToObj_(t, row) {
  const o = {};
  t.headers.forEach((h, i) => { if (h) o[h] = row[i]; });
  return o;
}

// 시트에 '2026-10-17 18:02' 같은 글자를 넣으면 시트가 자기 시간대로 날짜로 바꿔 저장한다.
// 그래서 읽을 때도 시트의 시간대로 풀어야 쓴 그대로 돌아온다(서울로 풀면 시트 시간대 차이만큼 밀림).
let SHEET_TZ_ = null;
function sheetTz_() {
  if (!SHEET_TZ_) { try { SHEET_TZ_ = ss_().getSpreadsheetTimeZone() || TZ; } catch (e) { SHEET_TZ_ = TZ; } }
  return SHEET_TZ_;
}
function cellOut_(v) {
  if (v instanceof Date) return Utilities.formatDate(v, sheetTz_(), 'yyyy-MM-dd HH:mm');
  return v;
}

function safeCell_(v) {
  if (typeof v === 'string' && /^[=+\-@]/.test(v)) return "'" + v;
  return v;
}

function withLock_(fn) {
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try { return fn(); } finally { lock.releaseLock(); }
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

function now_() {
  return Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd HH:mm');
}

function clean_(v, max) {
  if (v === undefined || v === null) return '';
  return String(v).trim().slice(0, max || 500);
}

function clampNum_(v, min, max, def) {
  const n = Number(v);
  if (!isFinite(n)) return def;
  return Math.min(max, Math.max(min, Math.round(n)));
}

function listStr_(v) {
  if (Array.isArray(v)) return v.map(x => clean_(x, 60)).filter(Boolean).join(',');
  return clean_(v, 300);
}

function youtubeId_(url) {
  const m = String(url || '').match(/(?:v=|youtu\.be\/|embed\/|shorts\/)([A-Za-z0-9_-]{11})/);
  return m ? m[1] : '';
}

function translateAll_(text, src) {
  const out = {};
  LANGS.forEach(l => {
    if (!text) { out[l] = ''; return; }
    if (l === src) { out[l] = text; return; }
    try { out[l] = LanguageApp.translate(text, src, l); } catch (e) { out[l] = text; }
  });
  return out;
}

/** 편집기에서 한 번 실행하면 권한 승인과 탭 생성이 끝납니다. */
function setup() {
  Object.keys(TABS).forEach(getTab_);
  LanguageApp.translate('안녕하세요', 'ko', 'en');
  UrlFetchApp.fetch('https://www.youtube.com/oembed?format=json&url=https://www.youtube.com/watch?v=IpcjL_xvkQY');
}


/* ----------------------------- 새 분류(2026-10) ----------------------------- */
/*  playModes(놀이 방식) · sportTypes(종목·운동) · lessonStages(수업 단계) · requiredEquipment(필수 준비물)
    · optionalEquipment(선택 준비물) · mediaNeeds(화면·음향) — 모두 JSON 배열 문자열로 저장. 해당 없으면 [].
    taxonomyReview: 분류가 애매한 수업의 검토 메모(관리자용, 사이트에는 안 나감) */
const TAX_FIELDS = ['playModes', 'sportTypes', 'lessonStages', 'requiredEquipment', 'optionalEquipment', 'mediaNeeds', 'taxonomyReview', 'curriculum2022'];
const TAXONOMY_URL = 'https://goodjobman-eng.github.io/today-pe/data/taxonomy-migration.json';

// 배열(또는 JSON 배열 문자열·쉼표 문자열)을 허용값만 남긴 JSON 배열 문자열로
function jsonList_(v, allowedKey) {
  let arr = [];
  if (Array.isArray(v)) arr = v;
  else if (v !== undefined && v !== null && String(v).trim()) {
    const t = String(v).trim();
    try { const j = JSON.parse(t); if (Array.isArray(j)) arr = j; } catch (e) { arr = t.split(','); }
  }
  const allow = ALLOWED[allowedKey] || null;
  const out = [];
  arr.map(x => String(x).trim()).filter(Boolean).forEach(x => { if ((!allow || allow.indexOf(x) >= 0) && out.indexOf(x) < 0) out.push(x); });
  return JSON.stringify(out);
}

// 수업 탭 오른쪽 끝에 새 분류 칸이 없으면 머리글을 붙인다(기존 칸은 건드리지 않음)
function ensureTaxonomyColumns_(sh) {
  const h = actHeaders_(sh);
  let last = h.length;
  while (last > 0 && !h[last - 1]) last--;
  const missing = TAX_FIELDS.filter(f => h.indexOf(f) < 0);
  if (missing.length) sh.getRange(1, last + 1, 1, missing.length).setValues([missing]);
  return missing.length;
}

/**
 * 기존 수업에 새 분류를 채운다. url의 JSON: { "pe-00001": { playModes:[...], ..., review:"" }, ... }
 * 기본은 '비어 있는 칸만' 채움(overwrite=true면 덮어씀). 시트에서 직접 고친 값은 지키기 위해서.
 */
function applyTaxonomyMigration_(url, overwrite) {
  const res = UrlFetchApp.fetch(url, { muteHttpExceptions: true });
  if (res.getResponseCode() !== 200) return { ok: false, error: '분류 파일을 받지 못했습니다: ' + res.getResponseCode() };
  const data = JSON.parse(res.getContentText());
  const map = data.items || data;
  let filled = 0, seen = 0;
  activityTabs_().forEach(sh => {
    ensureTaxonomyColumns_(sh);
    const h = actHeaders_(sh);
    const idCol = h.indexOf('id');
    const lastRow = sh.getLastRow();
    if (idCol < 0 || lastRow < 2) return;
    const ids = sh.getRange(2, idCol + 1, lastRow - 1, 1).getValues().map(r => String(r[0]).trim());
    TAX_FIELDS.forEach(f => {
      const c = h.indexOf(f);
      const rng = sh.getRange(2, c + 1, lastRow - 1, 1);
      const cur = rng.getValues();
      let changed = false;
      ids.forEach((id, i) => {
        const it = map[id];
        if (!it) return;
        if (f === 'curriculum2022' && !it.curriculum2022) return;
        const v = f === 'taxonomyReview' ? String(it.review || '') : f === 'curriculum2022' ? String(it.curriculum2022) : JSON.stringify(it[f] || []);
        if (overwrite || String(cur[i][0]).trim() === '') { if (String(cur[i][0]) !== v) { cur[i][0] = v; changed = true; if (f === 'lessonStages') filled++; } }
      });
      if (changed) rng.setValues(cur);
    });
    seen += ids.filter(id => map[id]).length;
  });
  return { ok: true, matched: seen, filled: filled };
}

// Apps Script 편집기에서 한 번 실행: 기존 수업에 새 분류 채우기(빈 칸만)
function runTaxonomyMigration() {
  const r = applyTaxonomyMigration_(TAXONOMY_URL, false);
  Logger.log(JSON.stringify(r));
  return r;
}

/* ------------------- 납품 자동 반영 (GitHub imports/ → 시트) -------------------
   Claude가 저장소 imports/ 폴더에 납품분(JSON)을 올리면, 매시간 이 함수가 받아 마지막 수업 탭에 붙인다.
   - 이미 시트에 있는 id·영상은 건너뛴다(같은 파일을 두 번 받아도 중복 없음).
   - '-'로 시작하는 영상 ID가 #NAME? 이 되지 않게 글자로 넣는다. 이미 #NAME? 이 된 줄은 youtubeUrl로 고친다.
   처음 한 번만: 편집기에서 setupAutoImport 를 실행(권한 허용) → 매시간 자동 실행. */
const IMPORT_BASE = 'https://raw.githubusercontent.com/goodjobMan-eng/today-pe/main/imports/';
const IMPORT_PROP = 'IMPORTED_FILES';

function setupAutoImport() {
  ScriptApp.getProjectTriggers().filter(t => t.getHandlerFunction() === 'autoImport').forEach(t => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('autoImport').timeBased().everyHours(1).nearMinute(5).create();
  return autoImport();
}

function autoImport() {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(30000)) return 'busy';
  try {
    const log = [];
    log.push('영상ID 복구 ' + repairVideoIds_() + '줄');
    const res = UrlFetchApp.fetch(IMPORT_BASE + 'index.json?t=' + Date.now(), { muteHttpExceptions: true });
    if (res.getResponseCode() !== 200) { log.push('목록 없음 ' + res.getResponseCode()); return log.join(' / '); }
    const files = JSON.parse(res.getContentText()) || [];
    const props = PropertiesService.getScriptProperties();
    const done = JSON.parse(props.getProperty(IMPORT_PROP) || '[]');
    files.filter(f => done.indexOf(f) < 0).forEach(f => {
      const r = UrlFetchApp.fetch(IMPORT_BASE + encodeURIComponent(f) + '?t=' + Date.now(), { muteHttpExceptions: true });
      if (r.getResponseCode() !== 200) { log.push(f + ' 받기 실패 ' + r.getResponseCode()); return; }
      const n = appendDelivery_(JSON.parse(r.getContentText()));
      done.push(f);
      props.setProperty(IMPORT_PROP, JSON.stringify(done));
      log.push(f + ' ' + n + '줄 추가');
    });
    console.log(log.join(' / '));
    return log.join(' / ');
  } finally { lock.releaseLock(); }
}

function appendDelivery_(data) {
  const at = readAllActs_();
  const haveId = {}, haveVid = {};
  at.rows.forEach(r => {
    haveId[String(r[at.col.id] || '').trim()] = 1;
    const v = String(r[at.col.videoId] || '').trim(); if (v) haveVid[v] = 1;
    const m = /[?&]v=([A-Za-z0-9_-]{11})/.exec(String(r[at.col.youtubeUrl] || '')); if (m) haveVid[m[1]] = 1;
  });
  const tabs = activityTabs_();
  const sh = tabs[tabs.length - 1];
  ensureTaxonomyColumns_(sh);
  const h = actHeaders_(sh);
  const src = {}; (data.h || []).forEach((x, i) => { src[x] = i; });
  const out = [];
  (data.r || []).forEach(row => {
    const id = String(row[src.id] || '').trim(), vid = String(row[src.videoId] || '').trim();
    if (!id || haveId[id] || (vid && haveVid[vid])) return;
    haveId[id] = 1; if (vid) haveVid[vid] = 1;
    out.push(h.map(x => (x && src[x] !== undefined && row[src[x]] !== null) ? row[src[x]] : ''));
  });
  if (!out.length) return 0;
  const start = sh.getLastRow() + 1;
  const vc = h.indexOf('videoId');
  if (vc >= 0) sh.getRange(start, vc + 1, out.length, 1).setNumberFormat('@');   // 영상 ID는 글자로
  sh.getRange(start, 1, out.length, h.length).setValues(out.map(r => r.map((v, j) => j === vc ? String(v) : safeCell_(v))));
  return out.length;
}

// 시트에서 #NAME? 등으로 깨진 videoId를 youtubeUrl의 ID로 되돌린다
function repairVideoIds_() {
  let fixed = 0;
  activityTabs_().forEach(sh => {
    const h = actHeaders_(sh), vc = h.indexOf('videoId'), uc = h.indexOf('youtubeUrl');
    const last = sh.getLastRow();
    if (vc < 0 || uc < 0 || last < 2) return;
    const vids = sh.getRange(2, vc + 1, last - 1, 1).getDisplayValues();
    const urls = sh.getRange(2, uc + 1, last - 1, 1).getDisplayValues();
    vids.forEach((v, i) => {
      if (/^[A-Za-z0-9_-]{11}$/.test(String(v[0]).trim())) return;
      const m = /[?&]v=([A-Za-z0-9_-]{11})/.exec(String(urls[i][0]));
      if (!m) return;
      const cell = sh.getRange(i + 2, vc + 1);
      cell.setNumberFormat('@'); cell.setValue(m[1]);
      fixed++;
    });
  });
  return fixed;
}

/* ------------------- 방문 기록 (서버 확장 판단용) -------------------
   사이트가 기기마다 하루 한 번 counts 요청에 visit(기기 번호)을 붙여 보낸다 → 「방문」 탭에 한 줄.
   기기 번호는 브라우저가 만든 임의 문자열이라 개인을 알 수 없다. 이름·IP 등은 기록하지 않는다. */
const VISIT_TAB = '방문';

function logVisit_(p) {
  try {
    const dev = String((p && p.visit) || '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 40);
    if (!dev) return false;
    const ss = ss_();
    let sh = ss.getSheetByName(VISIT_TAB);
    if (!sh) {
      sh = ss.insertSheet(VISIT_TAB);
      sh.getRange(1, 1, 1, 5).setValues([['날짜', '시각', '기기', '언어', '첫방문']]);
      sh.setFrozenRows(1);
    }
    const now = new Date();
    sh.appendRow(["'" + Utilities.formatDate(now, TZ, 'yyyy-MM-dd'), Utilities.formatDate(now, TZ, 'HH:mm'), dev,
      String(p.lang || '').replace(/[^a-z]/g, '').slice(0, 5), p.first === '1' ? 'Y' : '']);
    return true;
  } catch (err) { return false; }
}

// 최근 n일(기본 60일) 날짜별: 방문 기기 수, 그중 첫 방문 수
function visitStats_(p) {
  const days = Math.min(400, Math.max(1, Number(p && p.days) || 60));
  const sh = ss_().getSheetByName(VISIT_TAB);
  if (!sh || sh.getLastRow() < 2) return { ok: true, days: [] };
  const v = sh.getRange(2, 1, sh.getLastRow() - 1, 5).getDisplayValues();
  const since = Utilities.formatDate(new Date(Date.now() - days * 86400000), TZ, 'yyyy-MM-dd');
  const by = {};
  v.forEach(r => {
    const d = String(r[0]).trim();
    if (!d || d < since) return;
    const o = by[d] || (by[d] = { devices: {}, first: 0 });
    o.devices[r[2]] = 1;
    if (r[4] === 'Y') o.first++;
  });
  return { ok: true, days: Object.keys(by).sort().map(d => ({ date: d, visitors: Object.keys(by[d].devices).length, first: by[d].first })) };
}

/* 첫 방문일별 재방문율
   「방문」 탭에는 기기 번호가 날짜마다 한 줄씩 쌓여 있다. 기기가 처음 나타난 날을 그 기기의 첫 방문일로 보고,
   같은 날 처음 온 기기(코호트)가 이후 3일·7일·14일 안에 다시 왔는지 센다. 사이트(index.html)는 고치지 않아도 된다.
   - 아직 기간이 안 지난 코호트의 해당 칸은 null (예: 오늘 첫 방문한 기기의 7일 재방문)
   - 기록 첫날(맨 앞 날짜)의 '신규'는 그 전부터 오던 기기가 섞여 있어 base:true 로 표시
   호출: ?action=retention&days=30 (days = 최근 며칠의 코호트를 볼지, 기본 30) */
function retentionFrom_(rows, days, todayStr) {
  const dayNum = s => { const m = String(s).match(/^(\d{4})-(\d{2})-(\d{2})/); return m ? Math.round(Date.UTC(+m[1], +m[2] - 1, +m[3]) / 86400000) : null; };
  const devDays = {};            // 기기 -> { 날짜번호: 1 }
  let firstLogDay = null;
  rows.forEach(r => {
    const d = dayNum(r[0]), dev = String(r[2] || '').trim();
    if (d === null || !dev) return;
    (devDays[dev] || (devDays[dev] = {}))[d] = 1;
    if (firstLogDay === null || d < firstLogDay) firstLogDay = d;
  });
  const today = dayNum(todayStr);
  const fmt = n => { const x = new Date(n * 86400000); return x.getUTCFullYear() + '-' + ('0' + (x.getUTCMonth() + 1)).slice(-2) + '-' + ('0' + x.getUTCDate()).slice(-2); };
  const since = today - days + 1;
  const WIN = [3, 7, 14];
  const co = {};                 // 첫 방문일 -> { n, back:{3,7,14}, again }
  Object.keys(devDays).forEach(dev => {
    const ds = Object.keys(devDays[dev]).map(Number).sort((a, b) => a - b);
    const f = ds[0];
    if (f < since) return;
    const c = co[f] || (co[f] = { n: 0, back: { 3: 0, 7: 0, 14: 0 }, again: 0 });
    c.n++;
    WIN.forEach(w => { if (ds.some(x => x > f && x <= f + w)) c.back[w]++; });
    if (ds.length >= 3) c.again++;   // 첫 방문 뒤로 이틀 이상 더 온 기기
  });
  return Object.keys(co).map(Number).sort((a, b) => a - b).map(f => {
    const c = co[f], o = { date: fmt(f), newDevices: c.n, base: f === firstLogDay };
    WIN.forEach(w => {
      const ready = today >= f + w;   // 그 기간이 다 지난 코호트만 비율 계산
      o['back' + w] = ready ? c.back[w] : null;
      o['rate' + w] = ready && c.n ? Math.round(c.back[w] * 1000 / c.n) / 10 : null;
    });
    o.visitedAgainTwice = today >= f + 14 ? c.again : null;
    return o;
  });
}

function retentionStats_(p) {
  const days = Math.min(120, Math.max(1, Number(p && p.days) || 30));
  const sh = ss_().getSheetByName(VISIT_TAB);
  if (!sh || sh.getLastRow() < 2) return { ok: true, cohorts: [] };
  const v = sh.getRange(2, 1, sh.getLastRow() - 1, 5).getDisplayValues();
  const todayStr = Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd');
  return { ok: true, today: todayStr, cohorts: retentionFrom_(v, days, todayStr) };
}
