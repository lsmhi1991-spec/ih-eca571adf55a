// IRON HEART 화면. 계산은 전부 engine.js(IH) 가 한다.
const KEY = 'ironheart.v1';
const DEMO_SPEED = 60;
const $ = id => document.getElementById(id);
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

const S = Object.assign(
  { tab: 'home', courseId: 'seoul-2026-11', division: 'mo', targetSec: 4800, paceSec: 270, plan: null, session: null, history: [], view: null, profile: { maxHr: null, lthr: null } },
  JSON.parse(localStorage.getItem(KEY) || '{}')
);
if (!S.plan) S.plan = IH.buildPlan(S);
S.history = S.history.filter(h => Number.isFinite(h.id));
let warned = false;
function save() {
  try { localStorage.setItem(KEY, JSON.stringify(S)); }
  catch { if (!warned) { warned = true; alert('기기 저장 공간이 부족해 기록을 저장하지 못했습니다. 레이스는 계속되며, 끝난 뒤 CSV 로 내보내세요.'); } }
}

const elapsed = () => ((Date.now() - S.session.startMs) / 1000) * S.session.speed;
const lthrOf = () => S.profile.lthr || (S.profile.maxHr ? Math.round(S.profile.maxHr * 0.9) : null);
const GUIDE = { push: '▲ PUSH · 더 밀기', hold: '● HOLD · 유지', ease: '▼ EASE · 낮추기' };

// ---------- 심박계 (블루투스 표준 Heart Rate 서비스: 가슴 스트랩, 심박 방송을 켠 워치) ----------
const hrDev = { dev: null, ch: null, buf: [], at: 0, name: null, msg: '', busy: false };
function onHr(e) {
  const v = e.target.value;
  if (v.byteLength < 2) return;
  const flags = v.getUint8(0), wide = flags & 1;
  if (wide && v.byteLength < 3) return;
  if ((flags & 4) && !(flags & 2)) return; // 접촉 감지 지원 기기가 "피부 접촉 없음"을 알린 값은 버린다
  const bpm = wide ? v.getUint16(1, true) : v.getUint8(1);
  if (bpm < 30 || bpm > 240) return; // 센서가 튄 값
  if (Date.now() - hrDev.at > 5000) hrDev.buf = []; // 공백 뒤에는 옛 값과 섞지 않는다
  hrDev.buf = [...hrDev.buf.slice(-4), bpm]; hrDev.at = Date.now();
}
async function hrListen() {
  hrDev.ch?.removeEventListener('characteristicvaluechanged', onHr);
  const ch = await (await (await hrDev.dev.gatt.connect()).getPrimaryService('heart_rate')).getCharacteristic('heart_rate_measurement');
  ch.addEventListener('characteristicvaluechanged', onHr);
  await ch.startNotifications();
  hrDev.ch = ch;
}
function onHrLost() {
  hrDev.buf = []; hrDev.at = 0;
  hrDev.msg = '심박계 연결 끊김 — 다시 연결 중';
  hrListen().then(() => { hrDev.msg = ''; }).catch(() => { hrDev.msg = '심박계 연결 끊김 — 심박계 버튼으로 다시 연결'; });
}
function hrDrop() { // 기기는 항상 하나만
  hrDev.ch?.removeEventListener('characteristicvaluechanged', onHr);
  hrDev.dev?.removeEventListener('gattserverdisconnected', onHrLost);
  hrDev.dev?.gatt?.disconnect();
  Object.assign(hrDev, { dev: null, ch: null, buf: [], at: 0, name: null });
}
async function connectHr() {
  if (!navigator.bluetooth) { hrDev.msg = '이 브라우저는 심박계 연결을 지원하지 않습니다 (안드로이드·PC 크롬 필요)'; return render(); }
  if (hrDev.busy) return;
  hrDev.busy = true;
  try {
    const dev = await navigator.bluetooth.requestDevice({ filters: [{ services: ['heart_rate'] }] });
    hrDrop();
    hrDev.dev = dev;
    dev.addEventListener('gattserverdisconnected', onHrLost);
    await hrListen();
    hrDev.name = dev.name || '심박계'; hrDev.msg = '';
  } catch (e) {
    if (e.name !== 'NotFoundError') { hrDrop(); hrDev.msg = '심박계 연결 실패: ' + e.message; } // NotFoundError = 사용자가 선택 창을 닫음
  }
  hrDev.busy = false;
  render();
}
const hrLive = () => hrDev.buf.length > 0 && Date.now() - hrDev.at < 5000;
// 데모는 항상 가상 심박(실측과 섞지 않는다). 실전은 최근 5개 평균, 5초 넘게 값이 없으면 끊긴 것으로 본다.
function hrNow(el, l) {
  if (S.session.speed > 1)
    return lthrOf() ? Math.min(S.profile.maxHr, Math.round(lthrOf() - 14 + l.idx * 1.6 + Math.max(0, l.segElapsed / l.seg.target - 0.6) * 22 + 3 * Math.sin(el / 40))) : null;
  return hrLive() ? Math.round(IH.sum(hrDev.buf) / hrDev.buf.length) : null;
}

// ---------- 설치·초대 코드 ----------
let installEvt = null, unlocked = false;
window.addEventListener('beforeinstallprompt', e => { e.preventDefault(); installEvt = e; if (unlocked && S.tab === 'home' && !S.session) render(); });
const installHint = () => installEvt ? '<button class="ghost" data-act="install">홈 화면에 앱 설치</button>'
  : /iPhone|iPad/.test(navigator.userAgent) && !navigator.standalone ? '<p class="mute small" style="margin-top:10px">아이폰: 사파리 아래쪽 공유 버튼 → "홈 화면에 추가"를 누르면 앱처럼 설치됩니다.</p>' : '';
// 공개 주소용 임시 잠금. 코드는 브라우저에서만 확인하므로 강한 보안이 아니다 — 계정 기능이 생기면 서버 로그인으로 바꾼다.
const GATE = 'cce7b633151c3ee8ee70a6696350cedc14b1100c030fcb6f92e3aa48a110f037';
async function unlock() {
  if (/^(localhost|127.0.0.1)$/.test(location.hostname) || localStorage.getItem('ih.gate') === GATE) return;
  $('nav').hidden = true;
  await new Promise(ok => {
    $('app').innerHTML = `<div class="card" style="margin-top:28vh"><div class="brand">IRON HEART</div><p style="margin:10px 0">로그인하세요.</p>
      <form id="gf"><input id="gu" type="text" autocapitalize="none" autocomplete="username" aria-label="아이디" placeholder="아이디" style="width:100%;font-size:20px;padding:12px;margin-bottom:8px;border-radius:12px;border:1px solid var(--line);background:var(--card2);color:var(--text)"><input id="gc" type="password" autocomplete="current-password" aria-label="비밀번호" placeholder="비밀번호" style="width:100%;font-size:20px;padding:12px;margin-bottom:8px;border-radius:12px;border:1px solid var(--line);background:var(--card2);color:var(--text)">
      <p id="ge" class="behind small" role="alert"></p><button class="cta">입장</button></form></div>`;
    $('gf').onsubmit = async ev => {
      ev.preventDefault();
      const v = $('gu').value.trim().toLowerCase() + ':' + $('gc').value;
      // http 주소에서는 crypto.subtle 이 없어 약한 해시로 대신 비교한다(어차피 6자리 코드 수준의 잠금)
      const h = crypto.subtle ? [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(v)))].map(b => b.toString(16).padStart(2, '0')).join('')
        : (() => { let x = 2166136261; for (const ch of v) x = Math.imul(x ^ ch.charCodeAt(0), 16777619) >>> 0; return x.toString(16); })();
      if (h === GATE || (!crypto.subtle && h === 'a74017fb')) { localStorage.setItem('ih.gate', GATE); ok(); } else $('ge').textContent = '아이디나 비밀번호가 맞지 않습니다.';
    };
  });
}

const zoneTapLabel = i => (i === 7 ? 'FINISH' : '록스존 OUT');

// ---------- 공통 조각 ----------
// 서울(KINTEX) 코스 맵: 공식 코스 맵(2026-11-13~15)의 배치·비율을 따라 직접 그린 그림. 좌표는 원본 맵 기준.
// 점 위치는 실측이 아니라 "구간 경과/목표" 비율로 추정한 값.
const MAP_TILES = [[150, 348, 30, 92, 'SKIERG'], [190, 338, 110, 102, 'SLED PUSH'], [310, 338, 108, 102, 'SLED PULL'], [438, 325, 44, 115, 'BURPEE BROAD JUMP'],
  [482, 362, 43, 78, 'ROWING'], [525, 372, 35, 68, 'FARMERS'], [560, 362, 55, 78, 'LUNGES'], [640, 362, 50, 78, 'WALL BALL']];
const MAP_LOOP = 'M684 483H708a14 14 0 0 0 14-14V262a14 14 0 0 0-14-14H150a14 14 0 0 0-14 14V469a14 14 0 0 0 14 14Z'; // OUT 아치에서 출발, 진행 방향(반시계)
function mapSvg(idx, frac, c) {
  const run = idx !== null && idx % 2 === 0, si = idx === null ? -1 : idx >> 1;
  const laps = run ? c.runsM[si] / c.lapM : 0;
  const cap = idx === null ? `KINTEX 코스 맵 · 1랩 ${c.lapM}m · 반시계 방향`
    : run ? `랩 ${(laps * frac).toFixed(1)} / ${laps.toFixed(2)} · IN 아치 2번째에서 진입 (위치 추정)`
    : `STATION ${String(si + 1).padStart(2, '0')} · ${IH.STATIONS[si].name}`;
  const Z = '#262A1F', LN = '#3A3F30', MU = '#8E9484';
  const tiles = MAP_TILES.map(([x, y, w, h, n], i) => {
    const on = !run && si === i, done = idx !== null && idx > i * 2 + 1, ink = on ? '#0B0C0A' : done ? '#D6FF3F' : '#C9CDBE';
    return `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="${on ? '#D6FF3F' : '#33382A'}" stroke="#0B0C0A" stroke-width="2"/>
      <text x="${x + 4}" y="${y + 14}" font-size="12" font-weight="800" fill="${ink}">0${i + 1}</text>
      <text transform="translate(${x + w / 2 + 5} ${y + h - 6}) rotate(-90)" font-size="${n.length > 12 ? 8.3 : h < 75 ? 9.5 : 12}" font-weight="700" fill="${ink}">${n}</text>`;
  }).join('');
  const arch = (x, t) => `<rect x="${x}" y="448" width="22" height="42" fill="#E8F06A"/><text transform="translate(${x + 15} 484) rotate(-90)" font-size="12" font-weight="900" fill="#0B0C0A">${t} »</text>`;
  const box = (x, y, w, h) => `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="#0B0C0A" stroke="${LN}"/>`;
  const ar = (x, y, r) => `<path d="M-16 0H16M6-7L16 0L6 7" transform="translate(${x} ${y}) rotate(${r})" fill="none" stroke="${run ? '#D6FF3F' : MU}" stroke-width="1.6"/>`;
  const [tx, ty, tw, th] = MAP_TILES[Math.max(0, si)];
  return `<svg class="track" viewBox="58 102 686 428" role="img" aria-label="서울 코스 맵. ${cap}">
    <defs><pattern id="hat" width="8" height="8" patternUnits="userSpaceOnUse" patternTransform="rotate(-45)"><line x1="0" y1="0" x2="0" y2="8" stroke="${MU}" stroke-width="1.2"/></pattern></defs>
    <rect x="65" y="108" width="672" height="389" fill="#0B0C0A" stroke="${LN}"/>
    <path d="M65 165H737M65 183H737M152 108V122M222 108V122" stroke="${LN}" fill="none"/>
    <path d="M208 165v-14a12 12 0 0 1 24 0v14M520 165v-14a12 12 0 0 1 24 0v14" stroke="${MU}" fill="none"/>
    <text x="240" y="150" font-size="9" fill="${MU}">ENTRANCE ↓</text><text x="552" y="150" font-size="9" fill="${MU}">EXIT ↑</text>
    <path d="M65 183H150V232H737V470H737V497H65Z" fill="${Z}"/>
    <rect x="150" y="265" width="558" height="175" fill="#0B0C0A"/>
    <path d="M108 232V465M122 240V465" stroke="${LN}"/>
    <text transform="translate(92 440) rotate(-90)" font-size="9" fill="${MU}">WARM-UP ZONE · RELAY WAITING</text><text transform="translate(118 440) rotate(-90)" font-size="8" fill="${MU}">RELAY TRANSITION ZONE</text>
    <rect x="415" y="213" width="80" height="70" fill="url(#hat)" opacity=".55"/>
    ${box(215, 265, 40, 20)}${box(255, 265, 33, 20)}${box(288, 265, 34, 20)}${box(322, 265, 35, 20)}${box(357, 265, 51, 20)}
    ${box(502, 265, 88, 80)}${box(532, 322, 28, 23)}${box(560, 265, 30, 80)}<text x="531" y="300" text-anchor="middle" font-size="9" fill="${MU}">EXPO</text>
    <path d="M152 282a14 14 0 0 1 14-14H212V312H152Z" fill="#E8F06A"/><text transform="translate(186 308) rotate(-90)" font-size="8" font-weight="800" fill="#0B0C0A">STAGE</text>
    <rect x="620" y="280" width="85" height="80" fill="${Z}"/><text x="662" y="296" text-anchor="middle" font-size="9" fill="${MU}">RECOVERY</text>
    <rect x="622" y="362" width="18" height="78" fill="${Z}"/><rect x="690" y="362" width="15" height="78" fill="${Z}"/>
    <rect x="655" y="320" width="14" height="42" fill="#E8F06A"/><text transform="translate(666 359) rotate(-90)" font-size="9" font-weight="900" fill="#0B0C0A">FINISH</text>
    <text x="440" y="459" text-anchor="middle" font-size="10" fill="${MU}" letter-spacing="4">ROXZONE</text>
    ${tiles}
    <path id="trk" d="${MAP_LOOP}" fill="none" stroke="${run ? '#D6FF3F' : MU}" stroke-width="1.5" stroke-dasharray="5 7" ${run ? `data-pos="${IH.lapPos(laps, frac, c.map.inAt)}"` : ''}/>
    ${ar(285, 248, 180)}${ar(520, 248, 180)}${ar(136, 290, 90)}${ar(410, 483, 0)}${ar(722, 420, -90)}
    <text x="610" y="244" text-anchor="middle" font-size="9" fill="${MU}">RUN COURSE</text><text x="330" y="493" text-anchor="middle" font-size="9" fill="${MU}">RUN COURSE</text>
    ${arch(198, 'IN')}${arch(673, 'OUT')}
    <rect x="65" y="465" width="57" height="32" fill="#E8F06A"/><text x="93" y="486" text-anchor="middle" font-size="11" font-weight="900" fill="#0B0C0A">START</text>
    <text x="401" y="522" text-anchor="middle" font-size="19" font-weight="800" fill="#F3F5EC">${cap}</text>
    <circle r="15" fill="#D6FF3F" opacity=".28" cx="${run ? 684 : idx === null ? 136 : tx + tw / 2}" cy="${run ? 483 : idx === null ? 440 : ty + th / 2}" id="halo"/>
    <circle id="dot" r="8" fill="#F3F5EC" stroke="#0B0C0A" stroke-width="3" cx="${run ? 684 : idx === null ? 136 : tx + tw / 2}" cy="${run ? 483 : idx === null ? 440 : ty + th / 2}"/></svg>`;
}
function trackSvg(idx, frac) {
  const c = IH.COURSES[S.plan.courseId];
  if (c.map) return mapSvg(idx, frac, c);
  // 위치는 실측이 아니라 "구간 경과/목표" 비율로 그린 추정값
  const tiles = IH.STATIONS.map((s, i) => {
    const x = 52 + (i % 4) * 56, y = 52 + Math.floor(i / 4) * 52;
    const on = idx !== null && idx % 2 === 1 && (idx - 1) / 2 === i;
    const done = idx !== null && idx > i * 2 + 1;
    return `<rect x="${x}" y="${y}" width="48" height="44" rx="8" fill="${on ? '#D6FF3F' : '#1C1F16'}" stroke="#2A2E22"/>
      <text x="${x + 24}" y="${y + 27}" text-anchor="middle" font-size="13" font-weight="800" fill="${on ? '#0B0C0A' : done ? '#D6FF3F' : '#8E9484'}">S${i + 1}</text>`;
  }).join('');
  const p = idx === null ? 0 : Math.min(100, ((idx + frac) / 16) * 100);
  const d = 'M60 14H260a46 46 0 0 1 46 46v80a46 46 0 0 1-46 46H60a46 46 0 0 1-46-46V60a46 46 0 0 1 46-46Z';
  return `<svg class="track" viewBox="0 0 320 200" role="img" aria-label="가상 코스 진행도 ${Math.round(p)}%">
    <path d="${d}" fill="none" stroke="#2A2E22" stroke-width="16"/>
    <path id="trk" d="${d}" fill="none" stroke="#D6FF3F" stroke-width="5" stroke-linecap="round" pathLength="100" stroke-dasharray="${p} 100" data-pos="${p / 100}"/>
    ${tiles}<circle id="dot" r="8" fill="#F3F5EC" stroke="#0B0C0A" stroke-width="3" cx="60" cy="14"/></svg>`;
}
function placeDot() {
  const t = $('trk'), dot = $('dot');
  if (!t || !dot || !t.dataset.pos) return;
  const pt = t.getPointAtLength(t.getTotalLength() * t.dataset.pos);
  for (const e of [dot, $('halo')]) if (e) { e.setAttribute('cx', pt.x); e.setAttribute('cy', pt.y); }
}

function weightLine(i) {
  const d = IH.DIVISIONS[S.division];
  return [null, `${d.push}kg`, `${d.pull}kg`, null, null, `${d.farm}kg`, `${d.bag}kg`, `${d.ball}kg · ${d.height}`][i];
}

// ---------- HOME ----------
function home() {
  const c = IH.COURSES[S.courseId];
  const last = S.history[0];
  return `<div class="row"><span class="brand">IRON HEART</span><span class="eyebrow">Hybrid race engineer</span></div>
  <div class="card" style="padding:20px 16px">
    <div class="eyebrow">${c.date ? `${c.name} · ${c.date}` : c.name} · ${IH.DIVISIONS[S.division].name}</div>
    <h1 style="font-size:34px;line-height:1.02;margin:8px 0 14px">Know every<br>second.</h1>
    <div class="row"><div><div class="eyebrow">Target finish</div><div class="big lime">${IH.fmt(IH.planTotal(S.plan))}</div></div>
      <div style="text-align:right"><div class="eyebrow">Run pace</div><div class="big" style="font-size:30px">${IH.fmtPace(S.plan.paceSec)}</div></div></div>
    ${trackSvg(null, 0)}
    <button class="cta" data-act="start">훈련 레이스 시작</button>
    <button class="ghost" data-act="demo">데모로 먼저 보기 · ${DEMO_SPEED}배속</button>
    ${installHint()}
  </div>
  ${last ? `<button class="card" style="width:100%;text-align:left" data-act="open" data-id="${last.id}">
    <div class="row"><span class="eyebrow">Last race</span>${last.demo ? '<span class="badge demo">DEMO</span>' : ''}</div>
    <div class="row" style="margin-top:6px"><b class="big" style="font-size:30px">${IH.fmt(last.total)}</b>${deltaTag(last.total - IH.planTotal(last.plan))}</div></button>` : ''}
  <div class="card small">
    <div class="eyebrow" style="margin-bottom:6px">대회 당일 · 룰북 26/27</div>
    <p>휴대폰·헤드폰은 <b>금지 품목</b>입니다(10.2). 스마트워치는 허용 품목 목록(10.1)에 없어 <b>운영 측 확인이 필요</b>합니다.</p>
    <p class="mute" style="margin-top:6px">그래서 실시간 화면은 훈련용입니다. 대회 날은 PLAN 의 구간 목표를 외워 가고, 끝난 뒤 기록을 분석하세요. 런 바퀴를 빼먹으면 바퀴당 3~7분 페널티입니다(12.1).</p>
  </div>`;
}
function deltaTag(d) {
  const r = Math.round(d);
  return `<b class="${r > 0 ? 'behind' : 'ahead'}">${IH.fmtDelta(r)} ${r > 0 ? '뒤처짐' : r < 0 ? '앞섬' : '목표 일치'}</b>`;
}

// ---------- PLAN ----------
function plan() {
  const c = IH.COURSES[S.courseId], p = S.plan;
  const run = IH.sum(p.run), stn = IH.sum(p.stn), rox = IH.sum(p.rox), tot = run + stn + rox;
  const chips = (obj, cur, act) => Object.entries(obj).map(([k, v]) =>
    `<button class="chip" aria-pressed="${k === cur}" data-act="${act}" data-id="${k}">${esc(v.name)}</button>`).join('');
  const rows = IH.STATIONS.map((s, i) => `
    <div class="split"><div><b>RUN ${String(i + 1).padStart(2, '0')}</b> <span class="mute small">${c.runsM[i]}m${c.lapM ? ` · ${(c.runsM[i] / c.lapM).toFixed(2)}랩` : ''}</span></div><b>${IH.fmt(p.run[i])}</b><span></span></div>
    <div class="split"><div><b class="lime">${s.name}</b> <span class="mute small">${s.ko} ${s.spec}${weightLine(i) ? ' · ' + weightLine(i) : ''}</span>
      <div class="mute small">+ 록스존 ${IH.fmt(p.rox[i])}</div></div>
      <b>${IH.fmt(p.stn[i])}</b>
      <span><button class="step" data-act="stn" data-id="${i}" data-d="-5" aria-label="${s.ko} 5초 줄이기">−</button>
      <button class="step" data-act="stn" data-id="${i}" data-d="5" aria-label="${s.ko} 5초 늘리기">+</button></span></div>`).join('');
  return `<h2 style="font-size:26px">Race plan</h2>
  <div class="card"><div class="eyebrow">Course</div><div class="chips">${chips(IH.COURSES, S.courseId, 'course')}</div>
    <p class="mute small" style="margin-top:8px">${esc(c.source)}</p>
    ${c.lapM ? `<p class="small" style="margin-top:6px">1랩 ${c.lapM}m · 랩 목표 <b class="lime">${IH.fmt((c.lapM * p.paceSec) / 1000)}</b><br><span class="mute">${esc(c.lapRule)}</span></p>` : ''}
    <div class="eyebrow" style="margin-top:14px">Division</div><div class="chips">${chips(IH.DIVISIONS, S.division, 'division')}</div></div>
  <div class="card">
    <div class="row"><label class="eyebrow" for="tg">목표 완주</label><b class="lime" id="tgv" style="font-size:20px">${IH.fmt(S.targetSec)}</b></div>
    <input id="tg" type="range" min="3000" max="9000" step="60" value="${S.targetSec}">
    <div class="row"><label class="eyebrow" for="pc">런 페이스 /km</label><b id="pcv" style="font-size:20px">${IH.fmtPace(S.paceSec)}</b></div>
    <input id="pc" type="range" min="200" max="480" step="5" value="${S.paceSec}">
    <p id="perr" class="behind small" role="alert"></p>
    <p class="mute small">슬라이더를 움직이면 스테이션 시간이 기본 비율로 다시 배분됩니다.</p></div>
  <div class="card"><div class="eyebrow">Heart rate guide</div>
    <div class="row" style="margin-top:8px"><label for="mx">최대 심박 <span class="mute small">bpm</span></label><input id="mx" type="number" inputmode="numeric" min="120" max="230" value="${S.profile.maxHr || ''}"></div>
    <div class="row" style="margin-top:8px"><label for="lt">역치 심박 LTHR <span class="mute small">bpm</span></label><input id="lt" type="number" inputmode="numeric" min="100" max="220" value="${S.profile.lthr || ''}" placeholder="${S.profile.maxHr ? Math.round(S.profile.maxHr * 0.9) + ' 추정' : ''}"></div>
    <p id="herr" class="behind small" role="alert"></p>
    <p class="mute small" style="margin-top:8px">입력하면 레이스 중 <b>PUSH · HOLD · EASE</b> 신호가 켜집니다. 역치를 비우면 최대×0.9 로 추정합니다. 레이스에서 더 높은 심박이 기록되면 최대 심박은 자동으로 올라갑니다. 경험 규칙이며 의료 판단이 아닙니다.</p></div>
  <div class="card">
    <div class="row"><span class="eyebrow">합계</span><b class="big lime" style="font-size:32px">${IH.fmt(tot)}</b></div>
    <div class="stack" aria-hidden="true"><i style="width:${(run / tot) * 100}%;background:#F3F5EC"></i><i style="width:${(stn / tot) * 100}%;background:#D6FF3F"></i><i style="width:${(rox / tot) * 100}%;background:#8E9484"></i></div>
    <div class="legend"><span style="--c:#F3F5EC">런 ${IH.fmt(run)}</span><span style="--c:#D6FF3F">스테이션 ${IH.fmt(stn)}</span><span style="--c:#8E9484">록스존 ${IH.fmt(rox)}</span></div>
    <div style="margin-top:12px">${rows}</div></div>`;
}

// ---------- RACE ----------
function raceIdle() {
  return `<h2 style="font-size:26px">Race</h2>
  <div class="card"><p>탭은 구간마다 두 번뿐입니다.</p>
    <p class="note small"><b>록스존 IN</b> — 런을 끝내고 IN 아치를 지날 때<br><b>록스존 OUT</b> — 스테이션을 끝내고 OUT 아치를 나갈 때</p>
    <p class="mute small" style="margin-top:10px">공식 계측 매트가 아치에 있어서, 같은 지점에서 누르면 공식 기록과 같은 기준으로 비교됩니다.</p>
    <p class="mute small" style="margin-top:8px"><b>워치로 누르기(시험 기능)</b> — 레이스를 시작하면 워치의 음악 조작 화면(애플워치 ‘지금 재생 중’, 갤럭시 워치 ‘미디어 컨트롤러’, 가민 ‘음악 조작’)이나 이어폰 버튼에서 ▶ 또는 ▶▶ 가 탭, ◀◀ 가 되돌리기입니다. 음악 앱을 같이 켜면 동작하지 않습니다.</p>
    <button class="cta" data-act="start">훈련 레이스 시작</button>
    <button class="ghost" data-act="demo">데모 · ${DEMO_SPEED}배속</button></div>
  ${!navigator.bluetooth ? `<div class="card"><div class="eyebrow">Heart rate</div><p class="mute small" style="margin-top:6px">이 휴대폰 브라우저는 심박계를 연결할 수 없습니다. 심박은 워치 화면으로 보고, 앱은 기록과 페이스 차이(DELTA)로 쓰세요.</p></div>` : `<div class="card"><div class="eyebrow">Heart rate</div>
    <p style="margin-top:6px">${hrLive() ? `<b class="lime">♥ ${esc(hrDev.name)} 연결됨</b>` : '심박계 미연결'}</p>
    ${hrDev.msg ? `<p class="behind small">${esc(hrDev.msg)}</p>` : ''}
    <p class="mute small" style="margin-top:6px">블루투스 가슴 스트랩이나 '심박 방송'을 켠 워치를 연결합니다. ${lthrOf() ? '' : 'PLAN 에서 최대 심박을 먼저 입력하세요.'}</p>
    <button class="ghost" data-act="hr">심박계 연결</button></div>`}`;
}
function liveShell() {
  return `<div class="live">
    <div class="row"><b id="lSector" style="font-size:19px;font-style:italic;font-weight:900"></b><span><span class="eyebrow">Race time </span><b id="lClock" style="font-size:19px"></b></span></div>
    <div class="eyebrow" style="margin-top:10px">Delta to target${S.session.speed > 1 ? ' · DEMO' : ''}</div>
    <div class="delta" id="lDelta">00:00</div>
    <div class="state" id="lState"></div>
    <div class="guide off" id="lGuide"></div>
    <div class="row small" style="margin-top:12px"><span id="lSegInfo" class="mute"></span><b id="lSegTime"></b></div>
    <div class="bar" id="lBar"><i id="lFill"></i></div>
    <div class="small mute" id="lHint"></div>
    <div class="kpis"><div class="kpi"><span class="eyebrow">Projected</span><b id="lProj" class="lime"></b></div>
      <div class="kpi"><span class="eyebrow">Next</span><b id="lNext"></b></div></div>
    <div id="lTrack"></div>
    <button class="tap" id="lTap" data-act="tap"></button>
    <div class="mini"><button data-act="undo" id="lUndo">되돌리기</button>${navigator.bluetooth ? '<button data-act="hr">심박계</button>' : ''}<button data-act="abort">중단</button></div>
  </div>`;
}
let lastIdx = -1, lastGuide = null, lastSample = -1e9;
function tick() {
  if (!S.session || !$('lDelta')) return;
  const el = elapsed(), l = IH.live(S.plan, S.session.splits, el), c = IH.COURSES[S.plan.courseId];
  const d = Math.sign(l.delta) * Math.round(Math.abs(l.delta)), seg = l.seg;
  const rt = `${IH.fmtDelta(d)} · ${seg.label}`; // 워치 '지금 재생 중' 제목으로 DELTA 가 보인다
  if (remoteAudio && rt !== remoteTitle && window.MediaMetadata) { remoteTitle = rt; navigator.mediaSession.metadata = new MediaMetadata({ title: rt, artist: '▶ 탭 · ◀◀ 되돌리기', album: 'IRON HEART' }); }
  $('lClock').textContent = IH.fmt(el);
  $('lDelta').textContent = IH.fmtDelta(d);
  $('lDelta').className = 'delta ' + (d > 0 ? 'behind' : d < 0 ? 'ahead' : '');
  $('lState').textContent = d > 0 ? `▲ BEHIND · ${Math.abs(d)}초 뒤처짐` : d < 0 ? `▼ AHEAD · ${Math.abs(d)}초 앞섬` : '● ON TARGET · 목표 유지';
  $('lState').className = 'state ' + (d > 0 ? 'behind' : d < 0 ? 'ahead' : 'lime');
  const left = seg.target - l.segElapsed, over = left < 0;
  $('lSegTime').textContent = `${IH.fmt(l.segElapsed)} / ${IH.fmt(seg.target)}`;
  $('lFill').style.width = Math.min(100, (l.segElapsed / seg.target) * 100) + '%';
  $('lBar').className = 'bar' + (over ? ' over' : '');
  $('lHint').textContent = over ? `구간 목표 ${IH.fmt(-left)} 초과 — DELTA 에 반영 중` : `구간 목표까지 ${IH.fmt(left)} · DELTA 는 직전 탭 기준 확정값`;
  $('lProj').textContent = IH.fmt(l.projected);
  const hr = hrNow(el, l), g = IH.guide({ hr, lthr: lthrOf(), maxHr: S.profile.maxHr, idx: l.idx, delta: l.delta }), G = $('lGuide');
  if (g) {
    G.className = 'guide ' + g.state;
    G.innerHTML = `<b>${GUIDE[g.state]}</b><span>♥ ${hr}${S.session.speed > 1 ? ' 가상' : ''}<br>${g.msg}</span>`;
    if (g.state === 'ease' && lastGuide !== 'ease') navigator.vibrate?.([200, 100, 200]);
  } else {
    G.className = 'guide off';
    G.textContent = hrDev.msg || (!navigator.bluetooth ? '심박은 워치로 확인 — 앱은 DELTA 표시 중' : lthrOf() ? '심박계 미연결 — DELTA 만 표시 중' : 'PLAN 에서 최대 심박을 입력하면 PUSH·HOLD·EASE 가이드가 켜집니다');
  }
  lastGuide = g ? g.state : null;
  if (hr && el - lastSample >= 5) { S.session.hr.push([Math.round(el), hr]); lastSample = el; if (S.session.hr.length % 12 === 0) save(); } // 약 1분마다 저장
  if (l.idx !== lastIdx) { // 구간이 바뀔 때만 다시 그리는 부분
    lastIdx = l.idx;
    const i = seg.i, st = IH.STATIONS[i];
    $('lSector').textContent = seg.type === 'run' ? `RUN ${String(i + 1).padStart(2, '0')} / 08` : `STATION ${String(i + 1).padStart(2, '0')} · ${st.name}`;
    $('lSegInfo').textContent = seg.type === 'run'
      ? `${c.runsM[i]}m · 목표 ${IH.fmtPace(S.plan.paceSec)}/km${c.lapM ? ` · 랩 ${IH.fmt((c.lapM * S.plan.paceSec) / 1000)}` : ''}`
      : `${st.ko} ${st.spec}${weightLine(i) ? ' · ' + weightLine(i) : ''}`;
    $('lNext').textContent = l.next ? l.next.label : 'FINISH';
    $('lTap').innerHTML = seg.type === 'run' ? `록스존 IN<small>RUN ${i + 1} 끝 · IN 아치 통과</small>` : `${zoneTapLabel(i)}<small>${st.ko} 끝${i === 7 ? '' : ' · OUT 아치 통과'}</small>`;
    $('lUndo').disabled = l.idx === 0;
  }
  $('lTrack').innerHTML = trackSvg(l.idx, Math.min(1, l.segElapsed / seg.target));
  placeDot();
}

let wake = null;
const keepAwake = async () => { try { wake = await navigator.wakeLock?.request('screen'); } catch { /* 미지원 브라우저는 화면 꺼짐을 막지 못한다 */ } };
document.addEventListener('visibilitychange', () => { if (S.session && document.visibilityState === 'visible') { keepAwake(); remoteOn(); } });

// ---------- 워치 리모컨 (시험 기능) ----------
// 무음 음원을 재생해 두면 애플워치 '지금 재생 중'·이어폰 버튼 입력이 이 페이지로 들어온다: 재생/일시정지/다음 = 탭, 이전 = 되돌리기.
// 잠금 화면·워치에서 실제로 받는지는 OS 가 정한다 — 화면 탭이 항상 기본 수단.
let remoteAudio = null, remoteTitle = '', remoteUndoAt = 0;
function remoteOn() { try { remoteStart(); } catch { /* 리모컨은 덤이다 — 실패해도 레이스 시작·탭을 막지 않는다 */ } }
// 새로고침 뒤에는 재생이 꺼져 있다: 레이스 중 화면 아무 곳이나 건드리면(기록 없이) 리모컨이 다시 켜진다
document.addEventListener('click', () => { if (S.session) remoteOn(); }, true);
function remoteStart() {
  if (!navigator.mediaSession) return;
  if (!remoteAudio) {
    const n = 8000 * 30, b = new Uint8Array(44 + n).fill(128, 44), v = new DataView(b.buffer); // 30초 무음 WAV — 안드로이드 크롬은 5초 미만이면 워치·알림에 띄우지 않는다
    [[0, 0x52494646], [8, 0x57415645], [12, 0x666d7420], [36, 0x64617461]].forEach(([o, x]) => v.setUint32(o, x));
    [[4, 36 + n], [16, 16], [24, 8000], [28, 8000], [40, n]].forEach(([o, x]) => v.setUint32(o, x, true));
    [[20, 1], [22, 1], [32, 1], [34, 8]].forEach(([o, x]) => v.setUint16(o, x, true));
    remoteAudio = new Audio(URL.createObjectURL(new Blob([b], { type: 'audio/wav' })));
    remoteAudio.loop = true;
    // 아이폰은 재생 전에 등록한 버튼을 버린다는 보고가 있어, 실제로 재생이 시작될 때마다 다시 등록한다
    remoteAudio.addEventListener('playing', () => {
      const on = (a, f) => { try { navigator.mediaSession.setActionHandler(a, f); } catch { /* 이 버튼을 모르는 브라우저 */ } };
      for (const a of ['play', 'pause', 'nexttrack']) on(a, () => { if (S.session) tap(); });
      on('previoustrack', () => { // 한 번 눌렀는데 신호가 두 번 와도 한 구간만 되돌린다
        if (S.session?.splits.length && Date.now() - remoteUndoAt > 1000) { remoteUndoAt = Date.now(); S.session.splits.pop(); S.session.lastTap = 0; save(); tick(); }
        remoteOn();
      });
      navigator.mediaSession.playbackState = 'playing'; remoteTitle = '';
    });
  }
  remoteAudio.play().catch(() => {}); // 재생은 사용자 동작(시작·탭) 안에서만 허용된다
  navigator.mediaSession.playbackState = 'playing'; // 일시정지로 남으면 아이폰이 수십 초 뒤 버튼을 거둬 간다
}
function remoteOff() { remoteAudio?.pause(); remoteTitle = ''; }

function start(speed) {
  if (S.session) return; // 진행 중인 레이스를 덮어쓰지 않는다
  S.session = { startMs: Date.now(), splits: [], speed, lastTap: 0, hr: [] };
  S.tab = 'race'; lastIdx = -1; save(); keepAwake(); remoteOn(); render();
}
function tap() {
  remoteOn(); // 새로고침 뒤에도 첫 탭에서 리모컨이 다시 켜진다
  const now = Date.now();
  if (now - S.session.lastTap < 1000) return; // 땀 묻은 손의 이중 탭 방지
  S.session.lastTap = now;
  S.session.splits.push(Math.max(Math.round(elapsed() * 10) / 10, S.session.splits.at(-1) || 0));
  navigator.vibrate?.(60);
  if (S.session.splits.length === 16) return finish();
  save(); tick();
}
function finish() {
  const s = S.session;
  const entry = { id: s.startMs, plan: JSON.parse(JSON.stringify(S.plan)), division: S.division, splits: s.splits, total: s.splits[15], demo: s.speed > 1, hr: s.hr };
  const peak = Math.max(0, ...s.hr.map(x => x[1]));
  if (!entry.demo && S.profile.maxHr && peak > S.profile.maxHr) S.profile.maxHr = peak; // 실측으로 개인 최대 심박 갱신
  S.history.unshift(entry); S.session = null; remoteOff(); S.tab = 'data'; S.view = entry.id;
  wake?.release?.(); save(); render();
}

// ---------- DATA ----------
function isPB(e) {
  if (e.demo) return false;
  const same = S.history.filter(h => !h.demo && h.plan.courseId === e.plan.courseId);
  return same.length > 1 && same.every(h => h.total >= e.total);
}
function dataList() {
  if (!S.history.length) return `<h2 style="font-size:26px">Data</h2><div class="card mute">아직 기록이 없습니다. HOME 에서 데모를 먼저 돌려 보세요.</div>`;
  return `<h2 style="font-size:26px">Data</h2>` + S.history.map(e => `
    <button class="card" style="width:100%;text-align:left" data-act="open" data-id="${e.id}">
      <div class="row"><span class="eyebrow">${new Date(e.id).toLocaleDateString('ko-KR')} · ${IH.COURSES[e.plan.courseId].name}</span>
        ${e.demo ? '<span class="badge demo">DEMO</span>' : isPB(e) ? '<span class="badge">PB</span>' : ''}</div>
      <div class="row" style="margin-top:6px"><b class="big" style="font-size:28px">${IH.fmt(e.total)}</b>${deltaTag(e.total - IH.planTotal(e.plan))}</div></button>`).join('');
}
function analysis(e) {
  const a = IH.analyze(e.plan, e.splits);
  const max = Math.max(10, ...a.rows.map(r => Math.abs(r.delta)));
  const bars = a.rows.map(r => {
    const w = (Math.abs(r.delta) / max) * 50, late = r.delta > 0;
    return `<div class="dbar"><span class="${r.type === 'zone' ? 'lime' : ''}">${r.label}</span>
      <span class="t"><i style="${late ? 'left:50%' : `right:50%`};width:${w}%;background:${late ? 'var(--behind)' : 'var(--ahead)'}"></i></span>
      <span class="v ${late ? 'behind' : 'ahead'}">${IH.fmtDelta(r.delta)}</span></div>`;
  }).join('');
  const lo = Math.min(...a.pace, e.plan.paceSec) - 5, hi = Math.max(...a.pace, e.plan.paceSec) + 5;
  const y = v => 10 + ((v - lo) / (hi - lo)) * 80, x = i => 14 + i * 41.7;
  const chart = `<svg viewBox="0 0 320 120" style="width:100%" role="img" aria-label="런 구간별 페이스. 아래로 갈수록 느림">
    <line x1="10" x2="310" y1="${y(e.plan.paceSec)}" y2="${y(e.plan.paceSec)}" stroke="#8E9484" stroke-dasharray="4 4"/>
    <polyline fill="none" stroke="#D6FF3F" stroke-width="3" stroke-linejoin="round" points="${a.pace.map((v, i) => `${x(i)},${y(v)}`).join(' ')}"/>
    ${a.pace.map((v, i) => `<circle cx="${x(i)}" cy="${y(v)}" r="4" fill="#D6FF3F"/><text x="${x(i)}" y="114" text-anchor="middle" font-size="10" fill="#8E9484">R${i + 1}</text>`).join('')}</svg>`;
  const fade = Math.round(a.fade);
  return `<button class="mute small" data-act="back">← 기록 목록</button>
  <div class="card" style="padding:20px 16px">
    <div class="row"><span class="eyebrow">Race complete · ${IH.COURSES[e.plan.courseId].name}</span>${e.demo ? '<span class="badge demo">DEMO</span>' : isPB(e) ? '<span class="badge">NEW PERSONAL BEST</span>' : ''}</div>
    <div class="big" style="font-size:56px;margin:8px 0 4px">${IH.fmt(a.total)}</div>
    <div>목표 ${IH.fmt(a.target)} 대비 ${deltaTag(a.delta)}</div>
    <div class="kpis"><div class="kpi"><span class="eyebrow">Run total</span><b>${IH.fmt(a.runTotal)}</b></div>
      <div class="kpi"><span class="eyebrow">Station + Roxzone</span><b>${IH.fmt(a.zoneTotal)}</b></div></div></div>
  <div class="card"><div class="eyebrow">Where you lost time</div><h2 style="font-size:20px;margin:4px 0 10px">구간별 목표 대비</h2>${bars}
    <p class="mute small" style="margin-top:8px">왼쪽 초록 = 목표보다 빠름 · 오른쪽 빨강 = 목표보다 느림. 스테이션 구간은 록스존 이동을 포함합니다(IN→OUT 아치).</p></div>
  <div class="card"><div class="eyebrow">Run pace</div><h2 style="font-size:20px;margin:4px 0 6px">런 페이스 흐름</h2>${chart}
    <p class="small">${a.pace.map(v => IH.fmtPace(v)).join(' · ')}</p>
    <p class="mute small">점선 = 목표 ${IH.fmtPace(e.plan.paceSec)}/km. 페이스는 탭 시각과 코스 거리로 계산한 값입니다.</p></div>
  ${hrCard(e, a)}
  <div class="card"><div class="eyebrow">How to get faster</div>
    <p class="note">가장 강했던 구간: <b class="ahead">${a.best.label} ${IH.fmtDelta(a.best.delta)}</b></p>
    <p class="note">가장 많이 잃은 구간: <b class="${a.worst.delta > 0 ? 'behind' : ''}">${a.worst.label} ${IH.fmtDelta(a.worst.delta)}</b></p>
    <p class="note">후반 4개 런이 전반보다 km당 <b>${Math.abs(fade)}초 ${fade > 0 ? '느렸습니다' : '빨랐습니다'}</b>${fade > 8 ? ' — 초반 페이스를 낮추는 전략을 검토해 볼 만합니다(가설).' : '.'}</p>
    ${a.losses.length ? `<p class="note">손실 상위 ${a.losses.length}개 구간(${a.losses.map(r => r.label).join(', ')})을 목표대로만 하면 <b class="lime">${IH.fmt(a.total - a.recoverable)}</b> — 개선 시나리오이며 보장값이 아닙니다.</p>` : '<p class="note">모든 구간이 목표 이내였습니다. 목표를 더 공격적으로 잡아도 됩니다.</p>'}
  </div>
  <button class="ghost" data-act="csv" data-id="${e.id}">CSV 내보내기</button>
  <button class="ghost behind" data-act="del" data-id="${e.id}">이 기록 삭제</button>`;
}

function hrCard(e, a) {
  if (!e.hr || !e.hr.length) return '';
  const by = IH.hrBySeg(e.splits, e.hr), all = e.hr.map(x => x[1]);
  const lthr = S.profile.lthr || (S.profile.maxHr ? Math.round(S.profile.maxHr * 0.9) : null);
  const hot = a.rows.filter((r, k) => { const g = IH.guide({ hr: by[k], lthr, maxHr: S.profile.maxHr, idx: k, delta: 0 }); return g && g.state === 'ease'; });
  return `<div class="card"><div class="eyebrow">Heart rate${e.demo ? ' · 가상 심박' : ''}</div>
    <div class="kpis"><div class="kpi"><span class="eyebrow">Average</span><b>${Math.round(IH.sum(all) / all.length)}</b></div>
      <div class="kpi"><span class="eyebrow">Max</span><b>${Math.max(...all)}</b></div></div>
    <p class="small" style="margin-top:10px">${a.rows.map((r, k) => `${r.label} <b>${by[k] ?? '–'}</b>`).join(' · ')}</p>
    <p class="note">${hot.length ? `구간 상한을 넘긴 곳: <b style="color:#FF8A1F">${hot.map(r => r.label).join(', ')}</b> — 이 구간에서 오버페이스였을 가능성이 있습니다(가설).` : '평균 심박이 구간 상한을 넘긴 곳은 없습니다.'}</p></div>`;
}

// ---------- 렌더·이벤트 ----------
function render() {
  const live = S.tab === 'race' && S.session;
  $('nav').hidden = !!live;
  $('nav').innerHTML = ['home', 'plan', 'race', 'data'].map(t => `<button data-act="tab" data-id="${t}" ${S.tab === t ? 'aria-current="page"' : ''}>${t.toUpperCase()}</button>`).join('');
  const entry = S.view && S.history.find(h => h.id === S.view);
  $('app').innerHTML = live ? liveShell() : S.tab === 'home' ? home() : S.tab === 'plan' ? plan() : S.tab === 'race' ? raceIdle() : entry ? analysis(entry) : dataList();
  if (live) { lastIdx = -1; S.session.hr ||= []; lastSample = S.session.hr.at(-1)?.[0] ?? -1e9; tick(); } else placeDot();
  window.scrollTo(0, 0);
}
function replan() {
  const p = IH.buildPlan(S);
  if (p.error) { $('perr').textContent = p.error; return false; }
  S.plan = p; save(); return true;
}
document.addEventListener('click', ev => {
  const b = ev.target.closest('[data-act]');
  if (!b) return;
  const { act, id } = b.dataset;
  if (act === 'tab') { S.tab = id; S.view = null; }
  else if (act === 'start') return start(1);
  else if (act === 'demo') return start(DEMO_SPEED);
  else if (act === 'tap') return tap();
  else if (act === 'hr') return connectHr();
  else if (act === 'install') { installEvt.prompt(); installEvt = null; }
  else if (act === 'undo') { S.session.splits.pop(); S.session.lastTap = 0; save(); return tick(); }
  else if (act === 'abort') { if (!confirm('레이스를 중단할까요? 이번 기록은 저장되지 않습니다.')) return; S.session = null; remoteOff(); wake?.release?.(); }
  else if (act === 'course') { const prev = S.courseId; S.courseId = id; if (!replan()) { S.courseId = prev; return; } }
  else if (act === 'division') S.division = id;
  else if (act === 'stn') { const v = S.plan.stn[id] + +b.dataset.d; if (v < 30) return; S.plan.stn[id] = v; S.targetSec = IH.planTotal(S.plan); }
  else if (act === 'open') { S.tab = 'data'; S.view = +id; }
  else if (act === 'back') S.view = null;
  else if (act === 'del') { if (!confirm('이 기록을 삭제할까요? 되돌릴 수 없습니다.')) return; S.history = S.history.filter(h => h.id !== +id); S.view = null; }
  else if (act === 'csv') {
    const e = S.history.find(h => h.id === +id);
    const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(new Blob([IH.toCsv(e.plan, e.splits, e.hr || [])], { type: 'text/csv' })), download: `ironheart-${new Date(e.id).toISOString().slice(0, 10)}.csv` });
    a.click(); return;
  }
  save(); render();
});
document.addEventListener('input', ev => {
  if (ev.target.id !== 'tg' && ev.target.id !== 'pc') return;
  const prev = { targetSec: S.targetSec, paceSec: S.paceSec };
  if (ev.target.id === 'tg') S.targetSec = +$('tg').value; else S.paceSec = +$('pc').value;
  $('tgv').textContent = IH.fmt(S.targetSec); $('pcv').textContent = IH.fmtPace(S.paceSec);
  $('perr').textContent = '';
  if (!replan()) Object.assign(S, prev); // 화면 숫자는 보여 주되 저장된 계획은 유지
});
document.addEventListener('change', ev => {
  const id = ev.target.id;
  if (id === 'mx' || id === 'lt') {
    const mx = +$('mx').value || null, lt = +$('lt').value || null;
    if ((mx && (!Number.isInteger(mx) || mx < 120 || mx > 230)) || (lt && (!Number.isInteger(lt) || lt < 100 || lt > 220 || !mx || lt >= mx))) {
      $('herr').textContent = '정수로 입력하세요. 최대 120–230, 역치 100–220 이고 역치는 최대보다 낮아야 합니다(역치만 입력할 수 없습니다).'; return;
    }
    S.profile = { maxHr: mx, lthr: lt }; save(); return render();
  }
  if (id === 'tg' || id === 'pc') render();
});

unlock().then(() => { unlocked = true; setInterval(tick, 250); render(); });
