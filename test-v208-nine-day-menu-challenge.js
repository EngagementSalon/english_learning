// ====== 测试 v208：艳中/标帜菜单九天挑战 ======
// 契约：Day1 前测20 → Day2-8 七天练习（每日30）→ Day9 后测20，共250题。
// 两个菜单营次均为 chPlan:'v4' + chDayPools；旧 v1/v2/v3 营次行为不变。
const fs = require('fs')
const path = require('path')
const vm = require('vm')

let failed = 0
function ok(name, cond, detail) {
  if (cond) console.log('  ✓', name)
  else { console.log('  ✗', name, '—', detail == null ? '' : detail); failed++ }
}
const src = f => fs.readFileSync(path.join(__dirname, f), 'utf8')
const roundYan = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '_yen-round.json'), 'utf8'))
const roundSig = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '_wsh-round.json'), 'utf8'))
const roundIrd = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '_ird-round.json'), 'utf8'))

const elements = {}
function mkEl() {
  return {
    innerHTML: '', style: {}, dataset: {}, textContent: '', className: '', title: '', placeholder: '', value: '',
    addEventListener() {}, removeEventListener() {}, querySelector() { return null }, querySelectorAll() { return [] },
    classList: { toggle() {}, add() {}, remove() {} }, appendChild() {}, remove() {},
  }
}
const getEl = id => elements[id] || (elements[id] = mkEl())
const sandbox = {
  localStorage: {
    store: {},
    getItem(k) { return this.store[k] || null },
    setItem(k, v) { this.store[k] = String(v) },
    removeItem(k) { delete this.store[k] },
  },
  console,
  window: { addEventListener() {}, scrollTo() {}, speechSynthesis: { cancel() {}, speak() {} }, SpeechSynthesisUtterance: function () {} },
  document: {
    getElementById: getEl, querySelector: () => null, querySelectorAll: () => [], createElement: () => mkEl(),
    body: { appendChild() {} }, title: '', addEventListener() {},
  },
  alert() {}, confirm() { return true }, prompt() { return null },
  setTimeout, clearTimeout, setInterval: () => 0, clearInterval,
  Date, JSON, Math, String, Number, Array, Object, Boolean,
  AntiCheat: { start() {}, stop() {} },
}
sandbox.globalThis = sandbox
vm.createContext(sandbox)
const run = code => vm.runInContext(code, sandbox)
for (const f of ['i18n.js', 'bank-data.js', 'store.js', 'challenge.js', 'cloud-store.js']) vm.runInContext(src(f), sandbox)
const Store = run('Store')
Store.getSession = () => ({ role: 'admin', username: 'v208-tester', name: 'v208-tester' })
Store.getUser = () => ({ username: 'v208-tester', name: 'v208-tester' })
Store.isAdmin = () => true

function feed(rec, dept) {
  run(`practiceDept = ${JSON.stringify(dept || rec.depts[0])}`)
  run(`CloudSync._chRounds = ${JSON.stringify([rec])}`)
  run(`CloudSync._chRoundCurId = ${JSON.stringify(rec.id)}`)
  run(`CloudSync._chRoundCurName = ${JSON.stringify(rec.name)}`)
  run(`CloudSync._chOpen = true; CloudSync._chOpenAt = 0; CloudSync._chExamOpen = true; CloudSync._chNoRound = false`)
}

function validateBatch(name, rec, wantCount) {
  console.log('\n1️⃣  ' + name + '题库结构')
  const qs = JSON.parse(run(`JSON.stringify(Store.getQuestions().filter(q => q.id >= ${rec.idStart} && q.id <= ${rec.idEnd}))`))
  ok(name + '题量与营次元数据一致', qs.length === wantCount && rec.questionCount === wantCount, `${qs.length}/${rec.questionCount}`)
  ok(name + '题号连续唯一', qs.every((q, i) => q.id === rec.idStart + i) && new Set(qs.map(q => q.id)).size === qs.length)
  ok(name + '部门与挑战栏目正确', qs.every(q => q.dept === rec.depts[0] && Number(q.category_id) === 12))
  const typeSeq = ['single', 'listen', 'voicematch', 'judge']
  ok(name + '每项严格四题型', qs.every((q, i) => q.type === typeSeq[i % 4]))
  ok(name + '选项数与去重合法', qs.every(q => q.options.length === (q.type === 'judge' ? 2 : 4) && new Set(q.options).size === q.options.length))
  ok(name + '答案均合法', qs.every(q => Array.isArray(q.answer) && q.answer.length && q.answer.every(a => Number.isInteger(a) && a >= 0 && a < q.options.length)))
  ok(name + '均有解析与英中内容', qs.every(q => q.question && q.explanation))
  const ids = new Set(qs.map(q => String(q.id)))
  ok(name + '日池覆盖 Day2-8 且不含首尾考试日', Object.keys(rec.chDayPools).sort().join(',') === '2,3,4,5,6,7,8', Object.keys(rec.chDayPools).join(','))
  ok(name + '每个练习日题池至少30题', Object.values(rec.chDayPools).every(p => p.length >= 30), JSON.stringify(Object.fromEntries(Object.entries(rec.chDayPools).map(([d, p]) => [d, p.length]))))
  ok(name + '日池题号全部存在', Object.values(rec.chDayPools).every(p => p.every(id => ids.has(String(id)))))
  return qs
}

;(async () => {
  console.log('\n🧪 v208 菜单九天挑战')
  validateBatch('艳中', roundYan, 848)
  validateBatch('标帜', roundSig, 2680)
  const irdQs = validateBatch('客房送餐', roundIrd, 1532)
  ok('客房送餐原236道词汇题保留', Store.getQuestions().filter(q => q.dept === 'dining/ird' && q.id >= 8700 && q.id <= 8935).length === 236)
  ok('客房送餐菜单383项（跨品类同名英文去重后377项）', irdQs.length / 4 === 383 && new Set(irdQs.filter((q, i) => i % 4 === 0).map(q => q.question)).size === 377)

  console.log('\n2️⃣  九天结构与旧营次兼容')
  const days = JSON.parse(run('JSON.stringify(CHALLENGE_DAYS_V4)'))
  ok('v4 共9天', days.length === 9)
  ok('Day1 前测20 / Day9 后测20', days[0].stages.length === 1 && days[0].stages[0].kind === 'test' && days[0].stages[0].count === 20 && days[8].stages[0].kind === 'test' && days[8].stages[0].count === 20)
  ok('Day2-8 每天练习30题', days.slice(1, 8).every(d => d.stages.length === 1 && d.stages[0].kind === 'practice' && d.stages[0].count === 30))
  ok('v4 总题量250', run('CHALLENGE_TOTAL_V4') === 250)
  const sum = p => p[0] + p[1] + p[2]
  const avg = p => (p[0] + 2 * p[1] + 3 * p[2]) / sum(p)
  for (const key of ['CHALLENGE_DIFF_PLAN_V4', 'CHALLENGE_DIFF_PLAN_HARD_V4']) {
    const plan = JSON.parse(run(`JSON.stringify(${key})`))
    const avgs = plan.slice(1, 8).map(avg)
    ok(key + '九天索引/首尾空行/七天足量', plan.length === 9 && sum(plan[0]) === 0 && sum(plan[8]) === 0 && plan.slice(1, 8).every(p => sum(p) === 30))
    ok(key + '七天难度严格递增', avgs.every((v, i) => i === 0 || v > avgs[i - 1]), JSON.stringify(avgs.map(x => x.toFixed(2))))
  }
  feed({ ...roundYan, id: 'r-yan-v4' }, 'dining/yan')
  ok('chPlanIsV4 命中', run('chPlanIsV4()') === true)
  ok('chDays=9 / chTotal=250', run('chDays().length') === 9 && run('chTotal()') === 250)
  ok('最后练习日8 / 最后考试日9', run('chLastPracticeDay()') === 8 && run('chLastTestDay()') === 9)
  ok('阶段元数据9个且练习切片连续', run(`challengeStageMeta().length === 9 && JSON.stringify(challengeStageMeta().filter(m => m.kind === 'practice').map(m => m.start)) === '[0,30,60,90,120,150,180]'`))
  ok('Day1/Day9 题池回落全期题库', run('chRoundDayQuestions(1).length') === run('chRoundBankQuestions().length') && run('chRoundDayQuestions(9).length') === run('chRoundBankQuestions().length'))
  const yanPool = JSON.parse(run('JSON.stringify(challengePool())'))
  const yanMeta = JSON.parse(run('JSON.stringify(challengeStageMeta().filter(m => m.kind === \'practice\'))'))
  ok('艳中按天抽题总数210', yanPool.length === 210, String(yanPool.length))
  ok('艳中每天30题且绝不跨日池', yanMeta.every(m => {
    const allowed = new Set(roundYan.chDayPools[String(m.day)].map(String))
    const part = yanPool.slice(m.start, m.start + m.count)
    return part.length === 30 && part.every(q => allowed.has(String(q.id)))
  }))

  feed({ ...roundSig, id: 'r-sig-v4' }, 'dining/sig')
  const sigPool = JSON.parse(run('JSON.stringify(challengePool())'))
  const sigMeta = JSON.parse(run('JSON.stringify(challengeStageMeta().filter(m => m.kind === \'practice\'))'))
  ok('标帜按天抽题总数210', sigPool.length === 210, String(sigPool.length))
  ok('标帜每天30题且绝不跨日池', sigMeta.every(m => {
    const allowed = new Set(roundSig.chDayPools[String(m.day)].map(String))
    const part = sigPool.slice(m.start, m.start + m.count)
    return part.length === 30 && part.every(q => allowed.has(String(q.id)))
  }))

  feed({ ...roundIrd, id: 'r7' }, 'dining/ird')
  const irdPool = JSON.parse(run('JSON.stringify(challengePool())'))
  const irdMeta = JSON.parse(run(`JSON.stringify(challengeStageMeta().filter(m => m.kind === 'practice'))`))
  ok('客房送餐按天抽题总数210', irdPool.length === 210, String(irdPool.length))
  ok('客房送餐每天30题且绝不跨日池', irdMeta.every(m => {
    const allowed = new Set(roundIrd.chDayPools[String(m.day)].map(String))
    const part = irdPool.slice(m.start, m.start + m.count)
    return part.length === 30 && part.every(q => allowed.has(String(q.id)))
  }))
  ok('客房送餐前后测使用全期1768题', run('chRoundBankQuestions().length') === 1768 && run('chRoundDayQuestions(1).length') === 1768 && run('chRoundDayQuestions(9).length') === 1768)

  console.log('\n3️⃣  旧营次零影响')
  feed({ id: 'r-old-v2', name: 'old-v2', depts: ['dining/yan'], chPlan: 'v2', open: true, examOpen: true }, 'dining/yan')
  ok('旧 v2 仍为7天/190题/150练习', run('chDays().length') === 7 && run('chTotal()') === 190 && run('challengePool().length') === 150)
  ok('旧 v2 最后练习日6 / 考试日7', run('chLastPracticeDay()') === 6 && run('chLastTestDay()') === 7)
  feed({ id: 'r-old-v3', name: 'old-v3', depts: ['rizhao/canyin'], chPlan: 'v3', open: true, examOpen: true }, 'rizhao/canyin')
  ok('旧 v3 仍为21天/630题/570练习', run('chDays().length') === 21 && run('chTotal()') === 630 && run('challengePool().length') === 570)
  ok('日照餐饮二期题池5980且含米饭四题', run('chRoundBankQuestions().length') === 5980 && run('[14676,14677,14678,14679].every(id => chRoundBankQuestions().some(q => q.id === id))'))
  feed({ id: 'r-old-legacy', name: 'old-legacy', depts: ['dining/yan'], open: true, examOpen: true }, 'dining/yan')
  ok('旧经典版仍为7天/210题/170练习', run('chDays().length') === 7 && run('chTotal()') === 210 && run('challengePool().length') === 170)

  console.log('\n4️⃣  云端归一化与后台接线')
  const normed = JSON.parse(run(`JSON.stringify(_roundsNorm({chRounds:[${JSON.stringify({ ...roundSig, id: 'r-sig', chDayPools: { 2: [12000, ' 12001 ', '', null], 9: [12002], bad: 'x' }, itemCount: 670 })}]}))`))
  ok('_roundsNorm 保留 v4', normed[0].chPlan === 'v4')
  ok('_roundsNorm 清洗日池并保留 itemCount', normed[0].chDayPools['2'].join(',') === '12000,12001' && !normed[0].chDayPools['9'] && !normed[0].chDayPools.bad && normed[0].itemCount === 670, JSON.stringify(normed[0]))
  const app = src('app.js'), cs = src('cloud-store.js'), ch = src('challenge.js'), i18n = src('i18n.js')
  ok('后台新建/编辑均提供 v4', (app.match(/value="v4"/g) || []).length >= 2)
  ok('新建营次接受 v4，不再降级成 v2', /o\.chPlan === 'v4'[\s\S]{0,120}o\.chPlan === 'v3'/.test(cs))
  ok('编辑营次接受 v4', /p\.chPlan === 'v2' \|\| p\.chPlan === 'v3' \|\| p\.chPlan === 'v4'/.test(cs))
  ok('看板天数与补录支持9天', /rec && rec\.chPlan === 'v4'\) return 9/.test(app) && /dashChDayCount\(\) === 9/.test(app) && /dashChManualDay9/.test(i18n))
  ok('v4 对外仍叫七天挑战（标题/导航/报告）', /chTitleDept9/.test(ch) && /navChallengeCh9/.test(ch) && /chReportTitle9/.test(ch) && /chIntro9/.test(i18n) && i18n.includes("chTitle9: '七天英文挑战'") && i18n.includes("navChallengeCh9: '🏅 七天挑战'") && i18n.includes("chReportTitle9: '七天进步报告'"))
  ok('中英九天词条成对', ['chTitle9', 'chTitleDept9', 'chIntro9', 'chReportTitle9', 'dashRoundPlanV4Tag', 'dashRoundPlanV4Title', 'dashRoundPlanV4', 'dashChManualDay9', 'chLevelSrc9'].every(k => (i18n.match(new RegExp('\\b' + k + ':', 'g')) || []).length === 2))
  ok('九天等级不并线下课', ch.includes("chPlanIsV4())) return capped"))

  if (failed) {
    console.log(`\n❌ v208 专项测试失败 ${failed} 项`)
    process.exitCode = 1
  } else {
    console.log('\n✅ v208 专项测试全部通过')
    process.exit(0)
  }
})().catch(e => { console.error(e); process.exit(1) })
