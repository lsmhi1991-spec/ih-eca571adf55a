// IRON HEART 계산 엔진 — 순수 함수만. 화면·시계·저장소에 의존하지 않는다 (node test.js 로 검증).
const IH = (() => {
  // w = 스테이션 기본 시간 배분 비율(예시값). 사용자가 PLAN 에서 직접 고친다.
  const STATIONS = [
    { id: 'ski', name: 'SKI ERG', ko: '스키에르그', spec: '1,000m', w: 4 },
    { id: 'push', name: 'SLED PUSH', ko: '슬레드 푸시', spec: '50m', w: 4 },
    { id: 'pull', name: 'SLED PULL', ko: '슬레드 풀', spec: '50m', w: 5 },
    { id: 'bbj', name: 'BURPEES', ko: '버피 브로드 점프', spec: '80m', w: 5 },
    { id: 'row', name: 'ROW', ko: '로잉', spec: '1,000m', w: 4 },
    { id: 'farm', name: 'FARMERS', ko: '파머스 캐리', spec: '200m', w: 2 },
    { id: 'lunge', name: 'LUNGES', ko: '샌드백 런지', spec: '100m', w: 6 },
    { id: 'wall', name: 'WALL BALLS', ko: '월볼', spec: '100회', w: 8 },
  ];

  // 출처: HYROX 싱글 룰북 26/27 (한국어판) 스테이션별 중량 표
  const DIVISIONS = {
    wo: { name: '여성 오픈', push: 102, pull: 78, farm: '2×16', bag: 10, ball: 4, height: '2.70m' },
    wp: { name: '여성 프로', push: 152, pull: 103, farm: '2×24', bag: 20, ball: 6, height: '2.70m' },
    mo: { name: '남성 오픈', push: 152, pull: 103, farm: '2×24', bag: 20, ball: 6, height: '3.00m' },
    mp: { name: '남성 프로', push: 202, pull: 153, farm: '2×32', bag: 30, ball: 9, height: '3.00m' },
  };

  const COURSES = {
    'seoul-2026-11': {
      name: 'SEOUL', date: '2026-11-13', lapM: 560, map: { inAt: 0.7 }, // inAt = OUT 아치에서 진행 방향으로 IN 아치까지의 랩 비율
      runsM: [591, 952, 952, 952, 952, 952, 952, 952], roxM: 1449,
      lapRule: 'RUN 1–8 · IN 아치가 두 번째로 보일 때 진입',
      source: 'ROXLAPPER 계산값 · 공식 아님 · 현장 확인 필요',
    },
    standard: {
      name: 'STANDARD', date: null, lapM: null,
      runsM: [1000, 1000, 1000, 1000, 1000, 1000, 1000, 1000], roxM: null,
      lapRule: null, source: '표준 가상 코스 · 런 1km×8 · 록스존 6분 가정',
    },
  };

  const sum = a => a.reduce((x, y) => x + y, 0);

  // 정수 초로 비율 배분. 합이 total 과 정확히 일치하도록 나머지는 소수부가 큰 순서로 1초씩.
  function distribute(total, weights) {
    const ws = sum(weights);
    const raw = weights.map(w => (total * w) / ws);
    const out = raw.map(Math.floor);
    let rest = total - sum(out);
    raw.map((r, i) => [r - out[i], i]).sort((a, b) => b[0] - a[0])
      .slice(0, rest).forEach(([, i]) => out[i]++);
    return out;
  }

  function buildPlan({ courseId, targetSec, paceSec }) {
    const c = COURSES[courseId];
    const run = c.runsM.map(m => Math.round((m * paceSec) / 1000));
    const roxSec = c.roxM ? Math.round((c.roxM * paceSec) / 1000) : 360;
    const stnTotal = targetSec - sum(run) - roxSec;
    // 스테이션 평균 1분 미만이면 현실적인 목표가 아니다
    if (stnTotal < 8 * 60) return { error: '이 페이스로는 목표 기록 안에 스테이션 시간이 남지 않습니다. 목표를 늦추거나 페이스를 올리세요.' };
    return {
      courseId, paceSec, run,
      stn: distribute(stnTotal, STATIONS.map(s => s.w)),
      rox: distribute(roxSec, [1, 1, 1, 1, 1, 1, 1, 1]),
    };
  }

  // 16구간: RUN i (OUT 아치→IN 아치) / ZONE i (IN 아치→OUT 아치 = 록스존 이동 + 스테이션).
  // 공식 계측 매트가 록스존 IN/OUT 아치에 있으므로 탭 지점을 아치에 맞췄다.
  function segments(plan) {
    const segs = [];
    let cum = 0;
    for (let i = 0; i < 8; i++) {
      cum += plan.run[i];
      segs.push({ type: 'run', i, label: `RUN ${String(i + 1).padStart(2, '0')}`, target: plan.run[i], cum });
      const z = plan.stn[i] + plan.rox[i];
      cum += z;
      segs.push({ type: 'zone', i, label: STATIONS[i].name, target: z, cum });
    }
    return segs;
  }

  const planTotal = plan => sum(plan.run) + sum(plan.stn) + sum(plan.rox);

  // splits = 완료한 경계마다의 누적 경과 초. elapsed = 지금까지 경과 초.
  // DELTA 는 "같은 진행 지점"에서 실제 누적 − 목표 누적. 구간 도중에는 거리를 잴 수 없으므로
  // 확정 DELTA 에 "현재 구간 목표를 넘긴 만큼"만 더한다(실제로는 이보다 더 늦을 수 없다는 하한).
  function live(plan, splits, elapsed) {
    const segs = segments(plan);
    const idx = splits.length;
    const total = segs[15].cum;
    const lastSplit = idx ? splits[idx - 1] : 0;
    const confirmed = idx ? lastSplit - segs[idx - 1].cum : 0;
    if (idx >= 16) return { done: true, idx, confirmed, delta: confirmed, projected: lastSplit };
    const segElapsed = Math.max(0, elapsed - lastSplit);
    const over = Math.max(0, segElapsed - segs[idx].target);
    const delta = confirmed + over;
    return { done: false, idx, seg: segs[idx], next: segs[idx + 1] || null, segElapsed, confirmed, delta, projected: total + delta };
  }

  function analyze(plan, splits) {
    const course = COURSES[plan.courseId];
    const segs = segments(plan);
    const rows = segs.map((s, k) => {
      const actual = splits[k] - (k ? splits[k - 1] : 0);
      return { ...s, actual, delta: actual - s.target };
    });
    const runs = rows.filter(r => r.type === 'run');
    const zones = rows.filter(r => r.type === 'zone');
    const pace = runs.map(r => (r.actual * 1000) / course.runsM[r.i]); // 초/km
    const avg = a => sum(a) / a.length;
    const byDelta = [...rows].sort((a, b) => b.delta - a.delta);
    const losses = byDelta.filter(r => r.delta > 0).slice(0, 3);
    return {
      rows, pace,
      total: splits[15], target: segs[15].cum, delta: splits[15] - segs[15].cum,
      runTotal: sum(runs.map(r => r.actual)), zoneTotal: sum(zones.map(r => r.actual)),
      best: byDelta[15], worst: byDelta[0],
      fade: avg(pace.slice(4)) - avg(pace.slice(0, 4)), // 후반 4런 − 전반 4런 평균 페이스(초/km)
      losses, recoverable: sum(losses.map(r => r.delta)),
    };
  }

  // 심박 가이드 — 경험 규칙이며 의료 판단이 아니다. 기준은 개인 역치 심박(LTHR)과 최대 심박.
  // 상한은 레이스가 진행될수록 올라간다: 첫 구간 LTHR+30% → 마지막 구간 최대 심박.
  // shortcut: 고정 규칙, 누적 기록이 쌓이면 "심박별 지속 가능 시간" 개인 모델로 교체.
  function guide({ hr, lthr, maxHr, idx, delta }) {
    if (!hr || !lthr || !maxHr || lthr >= maxHr) return null;
    const ceiling = Math.round(lthr + (maxHr - lthr) * (0.3 + (0.7 * idx) / 15));
    const floor = Math.round(lthr * 0.93);
    if (hr > ceiling) return { state: 'ease', floor, ceiling, msg: `이 구간 상한 ${ceiling} 초과` };
    if (hr < floor) return { state: 'push', floor, ceiling, msg: delta > 5 ? `여유 있음 · 뒤처지는 중` : `여유 있음 · 적정 ${floor}–${ceiling}` };
    return { state: 'hold', floor, ceiling, msg: `적정 ${floor}–${ceiling}` };
  }

  // samples = [[경과초, bpm], ...] → 16구간별 평균 심박(표본 없으면 null)
  function hrBySeg(splits, samples) {
    return splits.map((end, k) => {
      const start = k ? splits[k - 1] : 0;
      const v = samples.filter(([t]) => t > start && t <= end).map(([, b]) => b);
      return v.length ? Math.round(sum(v) / v.length) : null;
    });
  }

  const pad = n => String(Math.floor(n)).padStart(2, '0');
  function fmt(sec) {
    sec = Math.max(0, Math.round(sec));
    const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
    return h ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
  }
  function fmtDelta(sec) {
    const r = Math.sign(sec) * Math.round(Math.abs(sec)); // ±0.5초를 같은 쪽으로 반올림
    return (r < 0 ? '−' : r > 0 ? '+' : '') + fmt(Math.abs(r));
  }
  const fmtPace = sec => `${Math.floor(Math.round(sec) / 60)}'${pad(Math.round(sec) % 60)}"`;

  function toCsv(plan, splits, samples = []) {
    const a = analyze(plan, splits);
    const hr = hrBySeg(splits, samples);
    const lines = ['segment,type,target_sec,actual_sec,delta_sec,cum_target_sec,cum_actual_sec,avg_hr'];
    a.rows.forEach((r, k) => lines.push([r.label, r.type, r.target, r.actual.toFixed(1), r.delta.toFixed(1), r.cum, splits[k].toFixed(1), hr[k] ?? ''].join(',')));
    return lines.join('\n');
  }

  // 런 구간은 항상 IN 아치에서 끝난다. 남은 랩 수만큼 IN 에서 거꾸로 간 지점이 현재 위치(0~1, OUT 아치 기준).
  const lapPos = (laps, frac, inAt) => (((inAt - laps * (1 - frac)) % 1) + 1) % 1;

  return { lapPos, STATIONS, DIVISIONS, COURSES, distribute, buildPlan, segments, planTotal, live, analyze, guide, hrBySeg, fmt, fmtDelta, fmtPace, toCsv, sum };
})();
if (typeof module !== 'undefined') module.exports = IH;
