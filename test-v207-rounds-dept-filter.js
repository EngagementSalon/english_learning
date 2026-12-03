// ====== 测试：营次面板「分部门筛选」（v207）======
// 用户需求：「这里帮我加一个分部门看挑战吧 现在挑战过多」—— 营次管理面板
//   列表加部门筛选条（与挑战统计筛选条 v89/v202 同风格同口径）。
// 口径：'all' = 全部；'rizhao' = 日照大类（rizhao/canyin + rizhao/fangwu）；
//   分部门 slug 精确匹配；大部门 key（rooms）匹配自身 + 下属分部门；
//   legacy 全部门营次（depts 空）任何筛选下都显示。
const fs = require('fs')
const path = require('path')
const vm = require('vm')

let testFailed = false
function assert(name, cond, msg) {
  if (cond) { console.log('  ✓', name) }
  else { console.log('  ✗', name, '—', msg || ''); testFailed = true }
}

const elements = {}
function mkEl() {
  return {
    innerHTML: '', style: {}, dataset: {},
    textContent: '', className: '', title: '', placeholder: '', value: '',
    addEventListener() {}, removeEventListener() {},
    querySelector() { return null }, querySelectorAll() { return [] },
    classList: { toggle() {}, add() {}, remove() {} },
    appendChild() {}, remove() {},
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
    getElementById: getEl,
    querySelector: () => null,
    querySelectorAll: () => [],
    createElement: () => mkEl(),
    body: { appendChild() {} },
    title: '',
    addEventListener() {},
  },
  alert() {}, confirm() { return true }, prompt() { return null },
  setTimeout, clearTimeout, setInterval: () => 0, clearInterval,
  Date, JSON, Math, String, Number, Array, Object, Boolean,
}
sandbox.globalThis = sandbox
vm.createContext(sandbox)

vm.runInContext(fs.readFileSync(path.join(__dirname, 'i18n.js'), 'utf-8'), sandbox)
vm.runInContext(fs.readFileSync(path.join(__dirname, 'bank-data.js'), 'utf-8'), sandbox)
vm.runInContext(fs.readFileSync(path.join(__dirname, 'store.js'), 'utf-8'), sandbox)
vm.runInContext(fs.readFileSync(path.join(__dirname, 'challenge.js'), 'utf-8'), sandbox)
vm.runInContext(fs.readFileSync(path.join(__dirname, 'cloud-store.js'), 'utf-8'), sandbox)
vm.runInContext(fs.readFileSync(path.join(__dirname, 'app.js'), 'utf-8'), sandbox)

const run = code => vm.runInContext(code, sandbox)

// 营次夹具：与线上真实营次结构一致（7 部门营次 + 1 个 legacy 全部门营次）
const FIXTURE = [
  { id: 'r1', name: '标帜餐厅七天挑战·第一期', depts: ['dining/sig'], open: false, examOpen: false },
  { id: 'r2', name: '艳中餐厅七天挑战·第二期', depts: ['dining/yan'], open: true, examOpen: true, seq: 2 },
  { id: 'r8', name: '日照-餐饮21天挑战·第一期', depts: ['rizhao/canyin'], open: false, examOpen: true, chPlan: 'v3', seq: 1 },
  { id: 'r9', name: '日照-房务21天挑战·第一期', depts: ['rizhao/fangwu'], open: true, examOpen: true, chPlan: 'v3', seq: 1 },
  { id: 'r10', name: '客房造型七天挑战·第一期', depts: ['rooms/styling'], open: true, examOpen: false, chPlan: 'v2', seq: 1 },
  { id: 'r11', name: '礼宾部七天挑战·第一期', depts: ['rooms/concierge'], open: false, examOpen: false, chPlan: 'v2', seq: 1 },
  { id: 'r12', name: '日照-餐饮21天挑战·第二期', depts: ['rizhao/canyin'], open: true, examOpen: true, chPlan: 'v3', seq: 2 },
  { id: 'rl', name: '全部门营次（legacy）', depts: [], open: true, examOpen: false },
]
run(`CloudSync._chRounds = ${JSON.stringify(FIXTURE)}`)
run(`CloudSync._chRoundCurId = 'r2'`)

// 行计数：每行恰有一个「删除」按钮 dashDelRound(this)
const rowCount = h => (String(h).match(/dashDelRound\(this\)/g) || []).length

;(async () => {
  console.log('\n🧪 营次面板分部门筛选（v207）')

  console.log('\n1️⃣  dashRoundInDeptFilter 纯函数口径')
  run(`const __r = (depts) => ({ depts })`)
  assert("filter 'all' → 恒真",
    run(`dashRoundInDeptFilter(__r(['dining/sig']), 'all') && dashRoundInDeptFilter(__r([]), 'all') && dashRoundInDeptFilter(undefined, 'all')`))
  assert('分部门 slug 精确匹配：sig 命中 sig',
    run(`dashRoundInDeptFilter(__r(['dining/sig']), 'dining/sig')`))
  assert('分部门 slug 精确匹配：sig 不命中 yan',
    run(`!dashRoundInDeptFilter(__r(['dining/sig']), 'dining/yan')`))
  assert('大部门 rizhao：canyin 命中',
    run(`dashRoundInDeptFilter(__r(['rizhao/canyin']), 'rizhao')`))
  assert('大部门 rizhao：fangwu 命中',
    run(`dashRoundInDeptFilter(__r(['rizhao/fangwu']), 'rizhao')`))
  assert('大部门 rizhao：dining/sig 不命中',
    run(`!dashRoundInDeptFilter(__r(['dining/sig']), 'rizhao')`))
  assert('大部门 rooms：自身 slug rooms 命中',
    run(`dashRoundInDeptFilter(__r(['rooms']), 'rooms')`))
  assert('大部门 rooms：styling 命中',
    run(`dashRoundInDeptFilter(__r(['rooms/styling']), 'rooms')`))
  assert('legacy 空 depts：任何筛选下都显示',
    run(`dashRoundInDeptFilter(__r([]), 'rizhao') && dashRoundInDeptFilter(__r([]), 'rooms') && dashRoundInDeptFilter(__r([]), 'dining/sig')`))
  assert('多部门营次：命中任一即显示',
    run(`dashRoundInDeptFilter(__r(['dining/sig', 'dining/yan']), 'dining/yan')`))

  console.log('\n2️⃣  筛选条选项（与挑战统计 v202 同源）')
  const opts = run('dashRoundDeptBarOptions()')
  assert('选项含 全部/日照大类/日照两分部',
    JSON.stringify(['all', 'rizhao', 'rizhao/canyin', 'rizhao/fangwu'].map(k => opts.indexOf(k) >= 0)) === '[true,true,true,true]',
    JSON.stringify(opts))
  assert('选项含饮食部四分队与房务部（rizhao/* 不重复出现）',
    opts.filter(k => String(k).indexOf('rizhao/') === 0).length === 2 &&
    ['dining/sig', 'dining/yan', 'dining/bar', 'dining/ird', 'rooms'].every(k => opts.indexOf(k) >= 0),
    JSON.stringify(opts))
  assert("选项不含第二个 'all'",
    opts.filter(k => k === 'all').length === 1, JSON.stringify(opts))

  console.log('\n3️⃣  默认面板（filter = all）：8 行全显 + 筛选条渲染')
  const hAll = run('dashRoundsPanelHtml()')
  assert('all 下 8 个营次全部显示', rowCount(hAll) === 8, String(rowCount(hAll)))
  assert('筛选条存在（dashRoundDeptFilterSet 接线）', hAll.includes("dashRoundDeptFilterSet('all')"), '缺筛选条')
  assert("「全部部门」按钮文案来自 roundDeptAll", hAll.includes(run(`t('roundDeptAll')`)))

  console.log('\n4️⃣  日照大类筛选：r8/r9/r12 + legacy = 4 行')
  run(`dashRoundDeptFilter = 'rizhao'`)
  const hRz = run('dashRoundsPanelHtml()')
  assert('日照大类下 4 行（两分部 + 第二期 + legacy）', rowCount(hRz) === 4, String(rowCount(hRz)))
  assert('含日照餐饮一期', hRz.includes('日照-餐饮21天挑战·第一期'))
  assert('含日照房务一期', hRz.includes('日照-房务21天挑战·第一期'))
  assert('含日照餐饮二期', hRz.includes('日照-餐饮21天挑战·第二期'))
  assert('不含标帜一期', !hRz.includes('标帜餐厅七天挑战·第一期'))
  assert('不含客房造型一期', !hRz.includes('客房造型七天挑战·第一期'))
  assert('日照按钮为选中态（btn-primary 分支接线）',
    hRz.includes(`dashRoundDeptFilterSet('rizhao')`) && run(`dashRoundDeptFilter`) === 'rizhao')

  console.log('\n5️⃣  分部门 slug 筛选：sig = r1 + legacy = 2 行')
  run(`dashRoundDeptFilter = 'dining/sig'`)
  const hSig = run('dashRoundsPanelHtml()')
  assert('sig 下 2 行（标帜一期 + legacy）', rowCount(hSig) === 2, String(rowCount(hSig)))
  assert('含标帜一期', hSig.includes('标帜餐厅七天挑战·第一期'))
  assert('不含艳中二期', !hSig.includes('艳中餐厅七天挑战·第二期'))

  console.log('\n6️⃣  大部门 rooms 筛选：r10/r11 + legacy = 3 行')
  run(`dashRoundDeptFilter = 'rooms'`)
  const hRooms = run('dashRoundsPanelHtml()')
  assert('rooms 下 3 行（造型 + 礼宾 + legacy）', rowCount(hRooms) === 3, String(rowCount(hRooms)))
  assert('含礼宾一期', hRooms.includes('礼宾部七天挑战·第一期'))

  console.log('\n7️⃣  筛选后为空 → 专用空态文案（listAll 非空时）')
  // 换成无 legacy 的夹具，再选一个无营次的部门（dining/bar）
  run(`CloudSync._chRounds = ${JSON.stringify(FIXTURE.filter(r => r.id !== 'rl'))}`)
  run(`dashRoundDeptFilter = 'dining/bar'`)
  const hEmpty = run('dashRoundsPanelHtml()')
  assert('0 行', rowCount(hEmpty) === 0, String(rowCount(hEmpty)))
  assert('显示「该部门暂无营次」空态', hEmpty.includes(run(`t('dashRoundFilterEmpty')`)), '缺空态文案')
  assert('筛选条仍在（可切回全部）', hEmpty.includes("dashRoundDeptFilterSet('all')"))

  console.log('\n8️⃣  营次列表整体为空 → 不渲染筛选条，回落原空态')
  run(`CloudSync._chRounds = []`)
  run(`dashRoundDeptFilter = 'all'`)
  const hNone = run('dashRoundsPanelHtml()')
  assert('原空态文案（dashRoundEmpty）', hNone.includes(run(`t('dashRoundEmpty')`)))
  assert('无筛选条', !hNone.includes('dashRoundDeptFilterSet('), '不应出现筛选条')

  console.log('\n9️⃣  dashRoundDeptFilterSet 真实点击链路：改状态 + 只重绘营次面板')
  run(`CloudSync._chRounds = ${JSON.stringify(FIXTURE)}`)
  const panelEl = getEl('dashRoundsPanel')
  panelEl.innerHTML = ''
  run(`dashRoundDeptFilterSet('rizhao')`)
  assert('状态已切换', run(`dashRoundDeptFilter`) === 'rizhao')
  assert('面板 innerHTML 已重绘', rowCount(panelEl.innerHTML) === 4, String(rowCount(panelEl.innerHTML)))
  assert('重绘结果与直接渲染一致（含日照餐饮一期）', panelEl.innerHTML.includes('日照-餐饮21天挑战·第一期'))
  run(`dashRoundDeptFilterSet('')`)   // 空值 → 回落 'all'
  assert("空值回落 'all'", run(`dashRoundDeptFilter`) === 'all')

  console.log('\n🔟 i18n：dashRoundFilterEmpty 中英成对（行锚点切 zh/en 块）')
  const i18nSrc = fs.readFileSync(path.join(__dirname, 'i18n.js'), 'utf-8')
  const enAnchor = i18nSrc.match(/^  en: \{$/m)
  assert('i18n en 块行锚点存在', !!enAnchor)
  if (enAnchor) {
    const zhPart = i18nSrc.slice(0, enAnchor.index)
    const enPart = i18nSrc.slice(enAnchor.index)
    assert('zh 块含 dashRoundFilterEmpty', zhPart.includes('dashRoundFilterEmpty'))
    assert('en 块含 dashRoundFilterEmpty', enPart.includes('dashRoundFilterEmpty'))
  }

  console.log('\n1️⃣1️⃣ 源码契约：面板重绘目标仍是 #dashRoundsPanel')
  const appSrc = fs.readFileSync(path.join(__dirname, 'app.js'), 'utf-8')
  const setFn = appSrc.match(/function dashRoundDeptFilterSet[\s\S]*?\n\}/)
  assert('setter 存在且刷新 #dashRoundsPanel',
    !!setFn && setFn[0].includes("getElementById('dashRoundsPanel')") && setFn[0].includes('dashRoundsPanelHtml()'))
  assert('面板 HTML 用筛选后的 list 渲染（listAll.filter）',
    appSrc.includes('listAll.filter(r => dashRoundInDeptFilter(r, dashRoundDeptFilter))'))
  assert('dashRoundsPanelHtml 未引入 stages 数组改动（只读营次）', !appSrc.includes('stages.push({ read'))

  console.log('\n' + (testFailed ? '❌ 有断言失败' : '✅ 全部通过'))
  process.exit(testFailed ? 1 : 0)
})().catch(e => { console.error('FATAL', e); process.exit(1) })
