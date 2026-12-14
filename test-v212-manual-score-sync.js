// v212：学员端常驻“同步我的成绩”
// 重点：队列为空但云端缺成绩时，从本机真实挑战进度补齐；重复点击幂等；已有成绩不覆盖。
const fs = require('fs')
const path = require('path')
const vm = require('vm')
let PASS = 0, FAIL = 0
function ok(cond, name, extra) {
  if (cond) { PASS++; console.log('  ✓ ' + name) }
  else { FAIL++; console.log('  ✗ ' + name + (extra ? ' — ' + extra : '')) }
}
const read = f => fs.readFileSync(path.join(__dirname, f), 'utf8')
function extractFn(src, name) {
  const re = new RegExp('(^|\\n)(async )?function ' + name + '\\s*\\(')
  const m = re.exec(src)
  if (!m) throw new Error('fn not found: ' + name)
  const start = m.index + m[1].length
  let i = src.indexOf('{', start), depth = 0
  for (; i < src.length; i++) {
    if (src[i] === '{') depth++
    else if (src[i] === '}') { depth--; if (!depth) return src.slice(start, i + 1) }
  }
  throw new Error('unbalanced fn: ' + name)
}
function makeCloud() {
  const sb = {
    console, JSON, Object, Array, String, Number, Math, Date, Promise, Set, Map,
    AbortController, setTimeout, clearTimeout, setInterval: () => 0, clearInterval,
    document: { addEventListener() {}, visibilityState: 'visible', getElementById() { return null } },
    addEventListener() {}, removeEventListener() {},
    localStorage: { store: {}, getItem(k) { return this.store[k] == null ? null : this.store[k] }, setItem(k, v) { this.store[k] = String(v) }, removeItem(k) { delete this.store[k] } },
  }
  sb.window = sb
  sb.globalThis = sb
  sb.navigator = { onLine: true }
  vm.createContext(sb)
  vm.runInContext(read('cloud-store.js') + '\n;window.__CS = CloudSync', sb)
  sb.CloudSync = sb.__CS
  sb.__doc = { v: 1, base: {}, events: [], chRoundCur: 'r14', chRounds: [{ id: 'r14', depts: ['dining/yan'], open: true }] }
  sb.__failPut = false
  vm.runInContext('CloudSync._getDoc = async function(){ if (globalThis.__failGet) throw new Error("offline"); return JSON.parse(JSON.stringify(globalThis.__doc)) }; CloudSync._putDoc = async function(d){ if (globalThis.__failPut) throw new Error("PUT 502"); globalThis.__doc = JSON.parse(JSON.stringify(d)); return true }', sb)
  return sb
}
const rows = [
  { u: 'u1', n: '张三', rd: 'r14', day: 2, si: 0, kind: 'practice', correct: 30, total: 30, usedSec: 120, at: 100 },
  { u: 'u1', n: '张三', rd: 'r14', day: 9, si: 0, kind: 'test', correct: 18, total: 20, usedSec: 200, at: 200 },
]
;(async () => {
  const csSrc = read('cloud-store.js'), chSrc = read('challenge.js'), appSrc = read('app.js'), i18nSrc = read('i18n.js')

  console.log('=== 一、空队列 + 云端缺成绩 → 主动补齐 ===')
  {
    const sb = makeCloud()
    vm.runInContext('CloudSync.setUser("u1", "张三")', sb)
    const r = await vm.runInContext('CloudSync.syncChallengeScores(globalThis.__rows)', Object.assign(sb, { __rows: rows }))
    ok(r && r.ok === true && r.pushed === 2 && r.remaining === 0, '补齐 2 个阶段并写后校验通过', JSON.stringify(r))
    ok(sb.__doc.events.length === 2, '云端新增 2 条 chy 事件')
    ok(sb.__doc.events.every(e => e.d.rd === 'r14' && e.d.recovered === true), '营次与恢复标记正确')
    ok(sb.__doc.events.some(e => e.id === 'rec_u1_r14_9_0_test'), '使用稳定幂等事件 id')
    const before = sb.__doc.events.length
    const r2 = await vm.runInContext('CloudSync.syncChallengeScores(globalThis.__rows)', sb)
    ok(r2.ok === true && r2.pushed === 0 && sb.__doc.events.length === before, '重复点击不产生重复成绩')
  }

  console.log('=== 二、已有成绩不被覆盖 ===')
  {
    const sb = makeCloud()
    sb.__doc.base.u1 = { username: 'u1', name: '张三', chy: [{ day: 2, si: 0, kind: 'practice', correct: 12, total: 30, usedSec: 99, at: 50, rd: 'r14', manual: true }] }
    vm.runInContext('CloudSync.setUser("u1", "张三")', sb)
    const r = await vm.runInContext('CloudSync.syncChallengeScores(globalThis.__rows)', Object.assign(sb, { __rows: rows }))
    ok(r.ok === true && r.pushed === 1, '只补缺失的 Day9，不动已有 Day2')
    ok(sb.__doc.base.u1.chy[0].correct === 12 && sb.__doc.base.u1.chy[0].manual === true, '管理员补录成绩原样保留')
    ok(sb.__doc.events.length === 1 && sb.__doc.events[0].d.day === 9, '没有覆盖事件写入')
  }

  console.log('=== 三、先清队列，再对账（不重复补同一阶段）===')
  {
    const sb = makeCloud()
    vm.runInContext('CloudSync.setUser("u1", "张三")', sb)
    vm.runInContext('CloudSync.enqueue({ id:"pending_1", u:"u1", n:"张三", ty:"chy", d:{ day:2, si:0, kind:"practice", correct:30, total:30, usedSec:120, rd:"r14" } })', sb)
    const r = await vm.runInContext('CloudSync.syncChallengeScores(globalThis.__rows)', Object.assign(sb, { __rows: [rows[0]] }))
    ok(r.ok === true && r.pushed === 0, '队列里已有的阶段不再额外补齐')
    ok(sb.__doc.events.length === 1 && sb.__doc.events[0].id === 'pending_1', '原队列事件成功推送')
    ok(vm.runInContext('CloudSync._queue().length', sb) === 0, '推送后队列清空')
  }

  console.log('=== 四、失败保留队列 / 当前用户隔离 ===')
  {
    const sb = makeCloud()
    vm.runInContext('CloudSync.setUser("u1", "张三")', sb)
    sb.__failPut = true
    const r = await vm.runInContext('CloudSync.syncChallengeScores(globalThis.__rows)', Object.assign(sb, { __rows: rows }))
    ok(r && r.ok === false && r.reason === 'network', '云端写失败返回失败而非假成功')
    ok(vm.runInContext('CloudSync._queue().length', sb) === 2, '失败后 2 条成绩仍留在本机队列')
    vm.runInContext('CloudSync._clearRetry()', sb)
  }
  {
    const sb = makeCloud()
    vm.runInContext('CloudSync.setUser("u1", "张三")', sb)
    const mixed = rows.concat([{ u: 'u2', n: '李四', rd: 'r14', day: 3, si: 0, kind: 'practice', correct: 10, total: 30 }])
    const r = await vm.runInContext('CloudSync.syncChallengeScores(globalThis.__rows)', Object.assign(sb, { __rows: mixed }))
    ok(r.ok === true && r.checked === 2 && sb.__doc.events.length === 2, '只同步当前登录学员，拒绝夹带其他学员')
    ok(sb.__doc.events.every(e => e.u === 'u1'), '云端事件全部属于当前学员')
  }

  console.log('=== 五、本机进度采集：真实完成才上传 ===')
  {
    const sb = { console, Date, Math, Number, String, JSON }
    vm.createContext(sb)
    vm.runInContext(`var challengeState = { days: {
      2:{stages:{0:{done:true,correct:30,total:30,usedSec:120,at:100}}},
      3:{stages:{0:{done:true,correct:9,total:30,usedSec:90,at:200}}},
      4:{stages:{0:{done:true,correct:10,total:20,usedSec:80,at:300,cleared:true}}},
      5:{stages:{0:{done:true,correct:10,total:20,usedSec:80,at:400,restored:true}}},
      6:{stages:{0:{done:true,correct:10,total:20,usedSec:80,at:500,manual:true}}},
      7:{stages:{0:{done:false,correct:10,total:20}}}
    } }; var Store={getSession:function(){return {username:"u1",name:"张三"}}};
    function chCurrentRound(){return "r14"}; function chDays(){return [{day:2,stages:[{kind:"practice"}]},{day:3,stages:[{kind:"practice"}]},{day:4,stages:[{kind:"test"}]},{day:5,stages:[{kind:"test"}]},{day:6,stages:[{kind:"test"}]},{day:7,stages:[{kind:"practice"}]}]};
    function chStageRec(day,si){return challengeState.days[day].stages[si]};`, sb)
    vm.runInContext(extractFn(chSrc, 'chCollectLocalStageScores'), sb)
    const got = JSON.parse(vm.runInContext('JSON.stringify(chCollectLocalStageScores())', sb))
    ok(got.length === 2, '只采集 2 条真实完成阶段，跳过未完成/重置/云端恢复/人工补录')
    ok(got[0].usedSec === 120 && got[0].rd === 'r14' && got[0].kind === 'practice', '阶段用时、营次、题型完整')
  }

  console.log('=== 六、UI 接线与双语文案 ===')
  {
    const render = extractFn(chSrc, 'renderChallenge')
    ok(render.includes('${chSyncCardHtml()}'), '挑战页真实渲染常驻同步卡')
    ok(chSrc.includes("syncBadgeHtml('syncBadgeChMain', { always: true, buttonKey: 'syncMyScores'"), '主页面按钮常驻且文案正确')
    ok(appSrc.includes("onclick=\"retrySyncNow(this)\""), '按钮接手现有同步入口')
    ok(appSrc.includes("typeof syncMyChallengeScores === 'function'"), '结果页重试也升级为核对补齐')
    ok(chSrc.includes('CloudSync.syncChallengeScores(chCollectLocalStageScores())'), '本机进度接入云端对账')
    ok(chSrc.includes('usedSec: stageUsedSec'), '新完成阶段持久化用时供补同步使用')
    const keys = ['syncMyScores','syncCheckDone','syncRecoveredDone','syncRetryFailed','chSyncTitle','chSyncSafeTag','chSyncHint','chSyncBadgeHint']
    keys.forEach(k => ok((i18nSrc.match(new RegExp('\\b' + k + ':', 'g')) || []).length === 2, k + ' 中英成对'))
    const html = read('index.html')
    const vers = (html.match(/\?v=(\d+)/g) || []).map(x => Number(x.slice(3)))
    ok(vers.length === 13 && vers.every(v => v === 212), '13 处资源版本统一为 v212')
  }

  console.log(`\nPASS ${PASS} / FAIL ${FAIL}`)
  process.exit(FAIL ? 1 : 0)
})().catch(e => { console.log('CRASH', e && e.stack); process.exit(1) })
