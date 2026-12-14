// ====== Cloud Sync（跨终端数据收集）======
// 使用 textdb.dev 免费云存储：所有终端共享同一份数据文档
// 文档结构：{ v: 1, base: { <username>: 聚合统计 }, events: [最近事件] }
// 事件格式（紧凑键名）：{ id, u:用户名, n:姓名, ty:类型, ts:时间戳, d:数据 }
// 事件类型：register / login / duration / practice / exam / placement / delete / rename / role / dept
//   / perq / chy / chyfix / chreset / chlevel（v166：七天挑战能力等级 L1–L4）
// 平台级配置（如品牌 Logo）存于文档顶层字段 logo / logoAt，不随事件折叠
// 说明：密码不进入云端，仍保存在各终端本地（账号只能在注册它的设备上登录）

const CLOUD_SYNC_URL = 'https://textdb.dev/api/data/eq-quiz-sync-8bbbde30cfb569c6'

// ====== v88 七天挑战「营次（Round）」=====
// 背景：v77-v87 的挑战是单期制——平台级 chOpen/chExamOpen 一把开关，学员进度只有一份存档
//   （localStorage eq_challenge_v2）。管理员再开一期会覆盖上一期数据，所以每期都得改代码发版。
// v88 起支持多期营次：管理员在后台自助新建营次（可设起止时间 → 到点自动开放、到期自动关闭），
//   每期有独立的存档键、题序种子与云端开关，历史期次数据完整保留、互不干扰。
// 云端 doc 结构（向下兼容，旧字段保留用于「上线时的当期」迁移）：
//   chRounds: [{ id, name, open, examOpen, examStartAt, examEndAt, startAt, endAt, at }]
//     id      营次 ID（'r1'、'r2'… 递增；上线迁移动作为 'r1'）
//     name    营次名称（如「第一期」）
//     open    手动开关（自动排期未命中时的兜底；startAt/endAt 均缺省时完全由它决定，与 v87 行为一致）
//     startAt 自动开放时间（毫秒时间戳，0 = 不限）→ 到点自动算作开放
//     endAt   自动关闭时间（毫秒时间戳，0 = 不限）→ 到期自动算作结束
//     examOpen/examStartAt/examEndAt  第 7 天期末考试的同款三件套（缺省 = 跟随手动值）
//   chRoundLevels: { <营次>: { chResets, chResetModes } }  按营次隔离的管理员重置标记
//   chRoundCur: 'r1'  当前营次 id（学员端只读写这一期；管理员可切换查看其它期）
// 自动排期口径（两侧同源：本文件 roundOpenState/roundExamState，看板 renderDashRoundBlock 同逻辑副本）：
//   任一时刻先看时间窗——未到 startAt → 未开始；已过 endAt → 已结束；
//   在窗口内（或无时间限制）→ 以手动开关 open 为准。
const ROUND_LEVEL_FIELDS = ['chOpen', 'chOpenAt', 'chExamOpen', 'chExamAt', 'chResets', 'chResetModes']

// ====== v95：管理员上传题库的云端同步（doc.upq + doc.upqAt）======
// 管理员在「批量导入 / 手动新增」写入的题只存在本机 localStorage（eq_uploaded），
// 学员端永远看不到 —— v95 起整库随同步文档走：
//   推送（管理员设备）：setUploadedBank(本地全量) → 读-改-写 doc.upq（压缩格式）+ upqAt 时间戳
//   吸收（所有设备）：_getDoc 每次拉取后 Store.absorbCloudUploaded(unpack(doc.upq), upqAt)
// 压缩格式（省容量：同步文档 1MB 上限）：{i:id, d:dept, c:category_id, t:type, f:difficulty,
//   q:question, o:options, a:answer, e:explanation}
function _upqPack(list) {
  return (Array.isArray(list) ? list : []).filter(q => q && q.id != null).map(q => ({
    i: String(q.id),
    d: q.dept || 'all',
    c: Number(q.category_id) || 1,
    t: q.type || 'single',
    f: Number(q.difficulty) || 1,
    q: String(q.question || ''),
    o: _optCompact(q.options),
    a: Array.isArray(q.answer) ? q.answer : [],
    e: String(q.explanation || '')
  }))
}

// ====== v107：选项数组去空槽（trailing 空串）======
// 成因：管理端「批量导入」的每行有 6 个选项单元格，只填前 3 个 → 后 3 个是空串。
// 渲染时 q.options.map 会为每个空串画一个「有边框、能点、但没字」的空白选项（学员反馈
// 「有几道题选项有空选项」）。这里统一把尾部空槽裁掉，三个写入路径（导入落库 / 本地库 / 云端压缩）
// 都过一遍，历史数据在读取与压缩时也会自动被修正。
//   1. 选择题型（single/judge/multiple/pronounce/listen/voicematch）：裁掉空槽，
//      同时把 answer 里指向被裁槽位的下标（理论上不存在，做保护）一并剔除，避免判分错位。
//   2. 填空/翻译（fill/translate）：options 只有 [参考答案] 一项，语义上不能为空 → 原样返回。
function _optCompact(options, answer, type) {
  const arr = Array.isArray(options) ? options.slice() : []
  const t = String(type || '')
  if (t === 'fill' || t === 'translate') return arr
  let end = arr.length
  while (end > 0 && String(arr[end - 1] == null ? '' : arr[end - 1]).trim() === '') end--
  const out = arr.slice(0, end)
  // 中间的空槽（非尾部）无法安全裁掉（会让 answer 下标整体前移），保留原样
  if (Array.isArray(answer) && out.length < arr.length) {
    return out
  }
  return out
}
// 按题去空槽（含 answer 下标修正）——
function _qOptCompact(q) {
  if (!q || typeof q !== 'object') return q
  const t = String(q.type || '')
  if (t === 'fill' || t === 'translate') return q
  const arr = Array.isArray(q.options) ? q.options : []
  let end = arr.length
  while (end > 0 && String(arr[end - 1] == null ? '' : arr[end - 1]).trim() === '') end--
  if (end === arr.length) return q
  const out = Object.assign({}, q, { options: arr.slice(0, end) })
  return out
}
// 整库去空槽：返回 { list, fixed }（fixed = 被修正的题数）
function _bankOptCompact(list) {
  const arr = Array.isArray(list) ? list : []
  let fixed = 0
  const out = arr.map(q => {
    const nq = _qOptCompact(q)
    if (nq !== q) fixed++
    return nq
  })
  return { list: out, fixed }
}
function _upqUnpack(arr) {
  return (Array.isArray(arr) ? arr : []).filter(x => x && x.i != null).map(x => ({
    id: String(x.i),
    dept: x.d || 'all',
    category_id: Number(x.c) || 1,
    type: x.t || 'single',
    difficulty: Number(x.f) || 1,
    question: String(x.q || ''),
    // v107：解包时也去一次空槽 → 云端还没清洗的旧数据，各端拉下来就是干净的
    options: _optCompact(x.o || [], x.a || [], x.t || 'single'),
    answer: Array.isArray(x.a) ? x.a : [],
    explanation: String(x.e || '')
  }))
}

// 归一化营次数组（脏数据兜底；无营次时返回空数组，由读取路径兜底成「默认期」）
function _roundsNorm(doc) {
  const arr = Array.isArray(doc && doc.chRounds) ? doc.chRounds : []
  const out = []
  arr.forEach((r, i) => {
    if (!r || typeof r !== 'object') return
    const id = String(r.id || '').trim()
    if (!id) return
    const rec = {
      id,
      name: String(r.name || ('第 ' + (i + 1) + ' 期')),
      // v89：适用部门（空数组 = 全部部门；元素为分部门 slug 如 'dining/bar'）
      depts: Array.isArray(r.depts) ? r.depts.filter(x => typeof x === 'string' && x) : [],
      open: r.open === true,
      examOpen: r.examOpen === true,
      examStartAt: Number(r.examStartAt) || 0,
      examEndAt: Number(r.examEndAt) || 0,
      startAt: Number(r.startAt) || 0,
      endAt: Number(r.endAt) || 0,
      at: Number(r.at) || 0,
    }
    // v188：天结构标记（'v2' = Day1/Day7 只考试、Day2-6 每天 30 题练习，总 190 题）。
    //   ★ 只在原记录明确是 'v2' 时才保留 —— 存量营次不带该字段 = 旧结构（Day1/Day7 两天各两环节，总 210）。
    //     绝不能无条件补默认值，否则存量营次会被判成新结构，学员进度与看板打卡口径全错。
    // v196：'v3' = 21 天挑战（Day1/Day21 考试 30 题、Day2-20 每天 30 题练习，总 630 题）。
    if (r.chPlan === 'v2') rec.chPlan = 'v2'
    if (r.chPlan === 'v3') rec.chPlan = 'v3'
    // v208：'v4' = 9 天挑战（Day1 前测 / Day2-8 练习 / Day9 后测）。
    if (r.chPlan === 'v4') rec.chPlan = 'v4'
    // v208：营次可带「按天题池」。只有显式配置时才保留；存量营次不带 = 原抽题逻辑。
    //   用于艳中菜单挑战：Day2–6 只练当天主题，Day1/Day7 仍从整套菜单抽前/后测。
    if (r.chDayPools && typeof r.chDayPools === 'object' && !Array.isArray(r.chDayPools)) {
      const pools = {}
      Object.keys(r.chDayPools).forEach(k => {
        // v4 只有 Day2-8 是练习日；首尾考试日不设主题池，脏配置直接剔除。
        if (rec.chPlan === 'v4' && ['2', '3', '4', '5', '6', '7', '8'].indexOf(String(k)) < 0) return
        const ids = r.chDayPools[k]
        if (!Array.isArray(ids)) return
        const clean = ids.map(x => String(x == null ? '' : x).trim()).filter(Boolean)
        if (clean.length) pools[String(k)] = clean
      })
      if (Object.keys(pools).length) rec.chDayPools = pools
    }
    ;['menuVersion', 'itemCount', 'dishCount', 'sideCount', 'questionCount', 'idStart', 'idEnd'].forEach(k => {
      if (r[k] !== undefined && r[k] !== null && r[k] !== '') rec[k] = r[k]
    })
    // ★★ v152 关键：seq **只在原记录确实带正整数 seq 时才加上**。
    //   绝不能无条件写 `seq: 0` —— _roundSeqOf 是靠「seq 字段缺失」来识别
    //   「存量期、改按同组数组顺序现算」的。一旦给存量期补上 0，
    //   现算兜底全部失效，所有部门组的期号都会塌成「第 1 期」。
    //   读取侧若需要 0 语义，自行用 `Number(r.seq) || 0` 处理即可。
    if (Number(r.seq) > 0) rec.seq = Math.floor(Number(r.seq))
    out.push(rec)
  })
  return out
}
// v152：取某营次的「本部门组期号」。有显式 seq 用它；存量数据（无 seq）按数组顺序现算兜底
//   —— 现算只依赖「同组营次的相对先后」，不依赖营次名称，故历史数据也能得到稳定答案。
function _roundSeqOf(arr, id) {
  const list = arr || []
  const rec = list.find(r => r.id === String(id || ''))
  if (!rec) return 0
  if (Number(rec.seq) > 0) return Math.floor(Number(rec.seq))
  const key = _roundDeptGroupKey(rec)
  let n = 0
  for (const r of list) {
    if (_roundDeptGroupKey(r) !== key) continue
    n++
    if (r.id === rec.id) return n
  }
  return 0
}
// 当前营次：doc.chRoundCur 命中则用它，否则取最后一个（最新一期）。
function _roundCurrent(doc) {
  const arr = _roundsNorm(doc)
  if (!arr.length) return null
  const cur = String((doc && doc.chRoundCur) || '')
  return arr.find(r => r.id === cur) || arr[arr.length - 1]
}
// 「上线时的当期」（v87 及更早的单期制数据）：没建过任何营次时，平台级字段就是全部状态。
function _roundLegacy(doc) {
  return {
    id: 'r1', name: '第一期',
    depts: [],
    open: (doc && doc.chOpen) === true,
    examOpen: (doc && doc.chExamOpen) === true,
    examStartAt: 0, examEndAt: 0,
    startAt: 0, endAt: 0,
    at: Number(doc && doc.chOpenAt) || 0,
  }
}
// 学员端/管理端渲染共用的已见营次 id 列表（localStorage；旧版单期进度视同 'r1'）
function _roundsSeenIds() {
  try {
    const raw = JSON.parse(localStorage.getItem('eq_ch_rounds_seen') || '[]')
    let ids = Array.isArray(raw) ? raw.filter(x => typeof x === 'string' && x) : []
    if (localStorage.getItem('eq_challenge_v2') && ids.indexOf('r1') < 0) ids = ['r1'].concat(ids)
    return ids
  } catch (e) { return [] }
}

// 某营次的重置标记与模式（v88：按营次隔离存于 doc.chRoundLevels[营次]；
// 老数据（v87 及更早）在 doc 顶层 —— 顶层即上线时的当期，只有 'r1'/'第一期' 会回落到它）。
function _roundLevels(doc, id) {
  const box = (doc && doc.chRoundLevels && typeof doc.chRoundLevels === 'object') ? doc.chRoundLevels : {}
  const lv = (box && typeof box[id] === 'object' && box[id]) || {}
  const legacy = (id === 'r1' || id === '第一期')
  const resets = (lv.chResets && typeof lv.chResets === 'object') ? lv.chResets
    : (legacy && doc && doc.chResets && typeof doc.chResets === 'object' ? doc.chResets : {})
  const modes = (lv.chResetModes && typeof lv.chResetModes === 'object') ? lv.chResetModes
    : (legacy && doc && doc.chResetModes && typeof doc.chResetModes === 'object' ? doc.chResetModes : {})
  return { chResets: resets, chResetModes: modes }
}

// ====== v159：营次侧信道「离线兜底」（修「七天挑战进度被从头开始」的假象）======
// 病根（2026-10-12 排查 Cloud/艳中）：_getDoc() 拉取失败**直接 throw**，而 _chRounds / _chRoundCurId
//   等侧信道**只在成功路径赋值、不做任何持久化**。页面一刷新内存即清空；此时若云端不可达
//   （textdb.dev 托管在境外、长期被墙，实测 443/80 全超时），侧信道就一直是空的 →
//   challenge.js 的 chRoundRecForDept() / chRoundListForView() 因 CloudSync._chRounds 为 undefined
//   双双返空 → chCurrentRound() 回落 '第一期' → chStorageKey() 指向**第一期存档键** →
//   处在非第一期营次的学员（艳中 r2 / 送餐 ird）读到第一期（多半是空的）
//   → **表现为「七天挑战进度被从头开始了」**。
//   ⚠️ 这是**假象**：真进度仍在 eq_challenge_v2_<期> 键里，云端恢复后自动回来。
//      标帜(r1)学员因存档键本就是第一期键 → 毫无异常，所以此前只在艳中暴露。
// 修法：用「上次成功拉取的完整 doc」（成功路径本就在写 eq_cloud_cache）在本机**按当前部门重算**营次侧信道。
//   三条红线：
//     ① 必须用当前登录部门 depSlug 重算 —— 同一台设备上不同部门学员解析出的营次不同；
//     ② **幂等**：仅当 _chRounds 为空（首屏 / 上次拉取失败）时填充；在线成功路径随后**原样覆盖**
//        → 在线行为零变化（v88 契约不动）；
//     ③ 赋值与 _getDoc() 成功路径**逐字同口径**（排期 / 开关 / 重置台账全部按本机时间重算），
//        以后改动成功路径时必须同步改这里。
//   注：刻意**不与成功路径抽公共函数** —— 成功路径是 v88 以来的主链路，保持它零改动优先于去重。
function _chSideHydrateFromCache(obj) {
  try {
    if (!obj) return false
    if (Array.isArray(obj._chRounds) && obj._chRounds.length) return false   // ② 幂等：已有侧信道 → 不碰
    const raw = localStorage.getItem('eq_cloud_cache')
    if (!raw) return false
    const doc = JSON.parse(raw)
    if (!doc || typeof doc !== 'object' || !Array.isArray(doc.events)) return false
    const rounds = _roundsNorm(doc)
    if (!rounds.length) return false
    // ① 按当前登录部门重算（管理员/未登录 → ''，与 _getDoc 同口径：指针必命中）
    const depSlug = (typeof obj._deptSlug === 'string') ? obj._deptSlug : ''
    const cur = _roundCurrentForDept(doc, depSlug)
    const curId = cur ? cur.id : ''
    obj._chRounds = rounds
    obj._chHasRounds = true
    obj._chNoRound = !cur
    obj._chRoundCurId = curId
    obj._chRoundCurName = cur ? cur.name : ''
    obj._chRoundCurDepts = (cur && Array.isArray(cur.depts)) ? cur.depts : []
    obj._chRoundSeen = _roundsSeenIds()
    // v201：营次数据落地即刷新顶栏挑战导航命名（21 天营次不等学员点进挑战页才改名）
    if (typeof refreshChallengeNavLabel === 'function') { try { refreshChallengeNavLabel() } catch (e) {} }
    const effOpen = cur ? roundOpenState(cur, Date.now()) : { state: 'closed', on: false, locked: true, everOpen: false }
    const effExam = cur ? roundExamState(cur, Date.now(), effOpen) : { on: false, locked: true, everOpen: false }
    obj._chExamOpen = effExam.on
    obj._chOpen = effOpen.on
    obj._chOpenAt = cur ? (cur.at || 0) : 0
    obj._chOpenLocked = effOpen.locked
    obj._chStartAt = cur ? cur.startAt : 0
    obj._chEndAt = cur ? cur.endAt : 0
    const lv = _roundLevels(doc, curId)
    obj._chResets = lv.chResets
    obj._chResetModes = lv.chResetModes
    obj._chSideOffline = true    // 诊断标记：本次侧信道来自离线兜底（在线成功路径不会置它）
    return true
  } catch (e) { return false }
}

// ---- v88 自动排期结算（学员端与看板共用同一口径，看板 renderDashRoundBlock 内联同逻辑）----
// 时间窗（本地时区）三态：
//   endAt>0 且 now>=endAt                    → 'ended'    已结束（无视手动开关）
//   startAt>0 且 now<startAt                 → 'upcoming' 未开始
//   其余（窗口内 / 无时间限制）               → 以手动开关 open 为准
// 返回 { state, on, locked, everOpen }：
//   state     给 UI 选文案（未开始 / 进行中 / 已结束）
//   on        有效开放态（学员端门禁 chOpenLocked 用的就是它）
//   everOpen  是否「曾开放过」——决定锁定文案是「未开放」还是「已结束」
function roundOpenState(r, now) {
  const t = Number(now) || Date.now()
  const startAt = Number(r && r.startAt) || 0
  const endAt = Number(r && r.endAt) || 0
  const manual = !!(r && r.open)
  if (endAt > 0 && t >= endAt) return { state: 'ended', on: false, locked: true, everOpen: true }
  if (startAt > 0 && t < startAt) return { state: 'upcoming', on: false, locked: true, everOpen: false }
  return { state: manual ? 'open' : 'closed', on: manual, locked: !manual, everOpen: manual || !!(Number(r && r.at) > 0) }
}
// 期末考试开关：单独一道开关（v76 语义不变）——营次是否开放由 chOpenLocked 另行拦截，
// 这里不再叠加营次门禁，否则「挑战开着但考试开关开着」的 v87 存量数据会被误判为锁定。
// 有营次且填了考试时间窗时，时间窗仍然生效。
function roundExamState(r, now, openState) {
  const t = Number(now) || Date.now()
  const s = Number(r && r.examStartAt) || 0
  const e = Number(r && r.examEndAt) || 0
  if (e > 0 && t >= e) return { on: false, locked: true, everOpen: true }
  if (s > 0 && t < s) return { on: false, locked: true, everOpen: false }
  return { on: !!(r && r.examOpen), locked: !(r && r.examOpen), everOpen: !!(r && r.examOpen) }
}
// 营次「记录键」归一：chy 记录里的 rd 与 chreset 事件的 d.round 必须同口径才能对上。
//   'r1' / '' / 缺省 → ''（第一期：v87 及更早的 chy 记录本就没有 rd 字段，重置事件也走 '' 分支）
//   其余营次 → 原样（营次 id 或旧版营次名称）
// ⚠️ v102 关键约束：本函数**只做「第一期」归一，绝不能依赖营次名称**。
//   历史事故：v88 首次实现时「记录键 = 营次名称」，而 v90 把第一期从「第一期」改名成
//   「标帜餐厅七天挑战第一期」→ 所有存量记录的 rd="第一期" 与看板 wantSlug="标帜餐厅七天挑战第一期"
//   对不上，学员考完的成绩在看板全部丢失（呈现为「成绩没同步过来」）。
//   **营次名称是可变的显示字段，永远不能作为数据键**。
function _roundSlugKey(id) {
  const s = String(id == null ? '' : id).trim()
  if (!s) return ''
  if (s === 'r1' || s === '第一期') return ''   // '第一期' 是 chRoundSlug('r1') 的产物，与 r1 同键
  return s
}
// 营次 id 生成：'rN' 递增（N 取已有序号最大值 +1，避免删除后重号）
// ⚠️ id 是**全局**序号、且是数据键（记录 rd / 重置标记 / 存档键全靠它），**绝不按部门分组**——
//   分组会让「同部门第 N 期」的 id 依赖创建顺序，改名/换部门后 id 语义漂移、历史数据失联。
//   用户可见的「第几期」由 seq 字段承担（见下），id 只管唯一。
function _roundNextId(arr) {
  let mx = 0
  ;(arr || []).forEach(r => {
    const m = /^r(\d+)$/.exec(String((r && r.id) || ''))
    if (m) mx = Math.max(mx, Number(m[1]))
  })
  return 'r' + (mx + 1)
}
// ---- v152：营次「按部门独立编号」----
// 背景（用户 2026-10-09 指出）：原实现 _roundDefaultName 按**全数组长度 +1** 命名，导致
//   「标帜第一期(r1) / 艳中第一期(r2) / 标帜第二期(r3)」这种跨部门交错、期号无意义的局面；
//   某个部门想拿到「自己的第二期」得等全局排到很后面。现改为**按部门分组计数**。
// ★ 存储设计：把期号**显式存进字段 `seq`**，不在渲染时现算。理由：
//   ① `depts` 事后可被 setChallengeRound 改 → 现算会让「同部门第几期」随编辑漂移；
//   ② 显式字段可在迁移时一次性回填，且不依赖营次名称（名称是可变显示字段，见 _roundSlugKey）。
// 部门组键：depts 为空（全部部门适用）→ '__all__'；否则取**排序后拼接**（多部门共用的期互相计号）。
const ROUND_DEPT_ALL_KEY = '__all__'
function _roundDeptGroupKey(r) {
  const list = (r && Array.isArray(r.depts)) ? r.depts.filter(x => typeof x === 'string' && x).slice().sort() : []
  return list.length ? list.join('+') : ROUND_DEPT_ALL_KEY
}
// 计算某部门组的下一个期号。
// ★ 关键：同组里**存量数据没有 seq**（归一为 0）→ 不能只读 seq 字段，否则会把它们当空气、
//   算出「第 1 期」而把新期编到已有的第 2 期头上。这里对每个同组项都用 _roundSeqOf 口径
//   （显式 seq 优先，缺省按数组顺序现算），取组内最大值 + 1。
function _roundNextSeq(arr, depts) {
  const key = _roundDeptGroupKey({ depts: depts })
  let mx = 0
  ;(arr || []).forEach(r => {
    if (_roundDeptGroupKey(r) !== key) return
    const n = Number(r && r.seq) > 0 ? Math.floor(Number(r.seq)) : _roundSeqOf(arr, r.id)
    if (isFinite(n) && n > mx) mx = n
  })
  return mx + 1
}
// 部门组的中文前缀（用于默认名）。分部门 slug → 中文名由调用方注入的取名函数承担；
// 这里只做「大部门 / 全部」的兜底，避免 cloud-store 依赖 i18n。
function _roundDeptPrefix(depts, labelOf) {
  const list = (Array.isArray(depts) ? depts : []).filter(x => typeof x === 'string' && x)
  if (!list.length) return ''
  if (typeof labelOf === 'function') {
    const names = list.map(k => labelOf(k)).filter(Boolean)
    if (names.length) return names.join('、')
  }
  return list.join('、')
}
// 新营次默认名称：v152 起**按部门组编号**（显示用，可被管理员覆盖）。
// labelOf 可选：把 slug 转中文（如 'dining/ird' → '客房送餐部'）。缺省则用 slug 原文。
// 命名风格对齐线上存量营次（形如「标帜餐厅七天挑战第二期」，期号不加空格）。
function _roundDefaultName(arr, depts, labelOf) {
  const seq = _roundNextSeq(arr, depts)
  const prefix = _roundDeptPrefix(depts, labelOf)
  return prefix ? (prefix + '七天挑战第' + seq + '期') : ('第 ' + seq + ' 期')
}
// ---- v89 营次 × 部门 ----
// 营次适用部门匹配：r.depts 为空 → 全部部门适用（兼容 v88 存量营次）；
// 否则要求学员分部门 slug 精确命中，或其大部门命中（营次设 'dining' 时饮食部四分队都适用）。
function roundDeptMatch(r, deptSlug) {
  const list = Array.isArray(r && r.depts) ? r.depts.filter(x => x) : []
  if (!list.length) return true                 // 未限定部门 → 全部适用
  const k = String(deptSlug || '')
  if (!k) return true                           // 未登录/管理员/其他部门 → 不因部门被挡住
  if (list.indexOf(k) >= 0) return true
  const major = k.split('/')[0]
  if (list.indexOf(major) >= 0) return true     // 营次设的是大部门
  // 营次设了某个分部门、学员是同一大部门其他分部门 → 不匹配
  return false
}
// 学员端「我这一期」解析（v89）：
//   ① 优先尊重管理员的当前指针 chRoundCur —— 只要它部门匹配，就用它（v88 语义不变；
//      管理员切到哪一期，学员端就跟随哪一期，含「已切换但未到开放时间」的 upcoming 态）。
//   ② 当前指针不适用本部门（例如它是给别的分部门开的）时，退而取「本部门适用且已开放」的最新一期。
//   ③ 都不满足 → 取本部门适用的最新一期（哪怕未开放，学员端会显示对应锁定文案）。
//   ④ 本部门压根没有适用营次 → 返回 null（学员端显示「本部门暂无开营」，不再回落到别部门的期）。
// deptSlug 为空（管理员/未登录/其他部门）→ ① 永远命中，行为与 v88 完全一致。
function _roundCurrentForDept(doc, deptSlug) {
  const arr = _roundsNorm(doc)
  if (!arr.length) return _roundLegacy(doc)
  const cur = _roundCurrent(doc)
  if (cur && roundDeptMatch(cur, deptSlug)) return cur          // ①
  for (let i = arr.length - 1; i >= 0; i--) {                    // ②
    if (roundDeptMatch(arr[i], deptSlug) && roundOpenState(arr[i], Date.now()).on) return arr[i]
  }
  for (let i = arr.length - 1; i >= 0; i--) {                    // ③
    if (roundDeptMatch(arr[i], deptSlug)) return arr[i]
  }
  // ④ 无任何本部门适用营次。
  //   未登录/管理员（deptSlug 空）不可能走到这里（① 必命中），故回落 cur 仅为防御性兜底。
  //   有明确分部门却无适用期 → 返回 null，_getDoc 据此清空营次侧信道，学员端显示「暂无开营」。
  return String(deptSlug || '') ? null : cur
}
const CLOUD_EVENTS_MAX = 1500            // 云端保留的最近事件数（更早的折叠进 base 聚合）
const CLOUD_DURATION_CHUNK = 5 * 60      // 登录时长按 5 分钟分块上报（秒）
const CLOUD_PUSH_INTERVAL = 5 * 60 * 1000 // 定期推送间隔（毫秒）
const CLOUD_TIMEOUT = 8000               // fetch 超时（ms），避免永久挂起

// ====== v108：上报失败退避重试阶梯（bug5「确保以后不会再有成绩进不来」）======
// 背景：pushPending 每批只有 3 次「立刻重试」，三次都不成才把事件留在 eq_pending 里
//   等下一个 5 分钟周期。学员交卷后直接关页面（或手机切走被回收）→ 那次成绩要等
//   下次打开站点才补传，管理员这边就是「做完题不同步」。
// 现在：只要队列非空就按阶梯持续重试（5s → 15s → 60s → 5min → 之后固定 5min），
//   直到云端回执确认写入成功为止；期间页面切到后台/断网都不影响，恢复后自动续上。
//   阶梯只影响「失败后隔多久再试」，不影响正常的 2s/3s 快速推送。
const CLOUD_RETRY_LADDER = [5000, 15000, 60000, 300000]

// 带超时的 fetch：超时后 reject，不卡死
function _cloudFetch(url, options, ms) {
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), ms || CLOUD_TIMEOUT)
  return fetch(url, Object.assign({ signal: ctrl.signal }, options))
    .finally(() => clearTimeout(timer))
}

const CloudSync = {
  status: 'offline',    // 'offline' | 'syncing' | 'online'
  _pushing: false,
  _timer: null,
  _pushTimer: null,
  _retryTimer: null,    // v108：退避重试定时器
  _retryStep: 0,        // v108：当前退避阶梯下标（成功即归零）
  _listeners: [],
  _durAcc: 0,           // 未上报的登录时长累计（毫秒）
  _user: null,          // 当前登录用户 { u, n }
  // v89：当前登录学员的分部门 slug（'dining/bar' 等）。由 app.js 在登录/切部门时写入，
  // _getDoc 据此为学员挑选「本部门适用的那一期」营次；为空（管理员/未登录/其他部门）时行为与 v88 一致。
  _deptSlug: '',

  init() {
    this._migrateLegacy()
    // 定期推送未上报事件
    this._timer = setInterval(() => this.pushPending(), CLOUD_PUSH_INTERVAL)
    // 启动后尽快推送一次（含迁移的历史数据）
    this._schedulePush(2000)
    // 页面关闭 / 切到后台：把累计时长落盘进待上报队列（下次打开自动补传）
    window.addEventListener('beforeunload', () => this.flushDuration(30000))
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') {
        this.flushDuration(30000)
        this.pushPending()
      } else {
        // v108：回到前台 = 网络多半已恢复 → 立刻重试（清掉长退避，不让成绩多等）
        if (this._queue().length) this._reschedulePush(300)
      }
    })
    // v108：网络恢复事件 → 立刻重推
    window.addEventListener('online', () => {
      if (this._queue().length) this._reschedulePush(300)
    })
    // v108：启动时若队列有残留 → 加快首推（2s 已排程，这里只保证阶梯归零）
    this._clearRetry()
    this._lastSyncState = this.syncState()
  },

  onStatus(cb) { this._listeners.push(cb) },
  _setStatus(s) {
    if (this.status === s) return
    this.status = s
    this._listeners.forEach(cb => { try { cb(s) } catch (e) { /* ignore */ } })
  },

  // ---------- 当前登录用户（时长归属） ----------
  setUser(u, n) { this._user = { u, n } },
  // v89：设置当前学员分部门 slug（'dining/bar'）。登录/切部门/退出时由 app.js 调用；
  // 传空字符串即「不按部门挑营次」（管理员/未登录/其他部门）。
  setDeptSlug(s) {
    this._deptSlug = String(s || '')
    // v159：部门一确定就兜底一次 —— 首屏渲染挑战入口可能早于任何云端拉取（CloudSync 构造后
    //   Store.syncDeptSlug() 先跑），此时侧信道为空会让入口/存档键回落第一期。
    if (typeof _chSideHydrateFromCache === 'function') _chSideHydrateFromCache(this)
  },

  // ---------- 待上报队列（localStorage 持久化，断网不丢） ----------
  _queue() {
    try { return JSON.parse(localStorage.getItem('eq_pending') || '[]') } catch (e) { return [] }
  },
  _saveQueue(q) { localStorage.setItem('eq_pending', JSON.stringify(q)) },

  enqueue(ev) {
    if (!ev || !ev.u) return
    if (!ev.id) ev.id = 'ev_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 8)
    if (!ev.ts) ev.ts = Date.now()
    const q = this._queue()
    q.push(ev)
    if (q.length > 800) q.splice(0, q.length - 800)
    this._saveQueue(q)
    // v108：成绩类事件入队当即登记底账（不等推送）——学员交卷后立刻关页面也不丢底账
    this._ledgerMarkPending([ev])
    this._schedulePush(3000)
    // v108：入队即刷新同步状态（交卷后结果页立刻显示「同步中」，无需等推送完成）
    this._notifySyncState()
  },
  _schedulePush(delay) {
    if (this._pushTimer) clearTimeout(this._pushTimer)
    this._pushTimer = setTimeout(() => { this._pushTimer = null; this.pushPending() }, delay)
  },
  // v108：任何一次「入队/切前台/周期心跳」都顺手清掉旧阶梯——
  //   外部触发意味着「有新数据要送」，应当立刻试，而不是继续等上一次的长退避。
  _reschedulePush(delay) {
    this._clearRetry()
    this._schedulePush(delay)
  },

  // ---------- 登录时长分块累计 ----------
  addDuration(ms, u, n) {
    if (u) this._user = { u, n }
    this._durAcc += ms
    if (this._durAcc >= CLOUD_DURATION_CHUNK * 1000) this.flushDuration(0)
  },
  flushDuration(minMs) {
    if (this._durAcc >= (minMs || 0) && this._user && this._user.u) {
      this.enqueue({ u: this._user.u, n: this._user.n, ty: 'duration', d: { sec: Math.round(this._durAcc / 1000) } })
      this._durAcc = 0
    }
  },
  // ---------- 云端读写 ----------
  async _getDoc() {
    // v159：进门先用「上次成功拉取的 doc」把营次侧信道兜底填上。
    //   必须在最前面 —— 本函数失败是 throw，拉不到时侧信道会一直空着，
    //   challenge.js 随即回落 '第一期'，非第一期学员就会读到第一期空档（进度假清零）。
    //   幂等（侧信道非空即跳过）；在线成功路径随后原样覆盖，行为不变。
    if (typeof _chSideHydrateFromCache === 'function') _chSideHydrateFromCache(this)
    const r = await _cloudFetch(CLOUD_SYNC_URL, { cache: 'no-store' })
    if (!r.ok) throw new Error('cloud GET ' + r.status)
    const txt = await r.text()
    const doc = JSON.parse(txt)
    if (!doc || typeof doc !== 'object' || !Array.isArray(doc.events)) throw new Error('bad cloud doc')
    // v95：管理员上传题库吸收（doc.upq）。所有拉取路径都经此处 → 学员端/其他管理设备
    // 都能拿到最新上传题；幂等由 Store.absorbCloudUploaded 内部的 upqAt 判断保证。
    if (doc.upq && typeof Store !== 'undefined' && typeof Store.absorbCloudUploaded === 'function') {
      try { Store.absorbCloudUploaded(_upqUnpack(doc.upq), doc.upqAt) } catch (e) { /* 吸收失败不阻断拉取 */ }
    }
    // v88 侧信道：七天挑战「营次」。所有拉取路径（周期探测 / fetchSyncSummary / getDashboardData /
    // 开关写后校验）都经此处，学员端/管理端读 CloudSync._chRounds / _chRoundCurId 即得最新状态。
    const rounds = _roundsNorm(doc)
    // v89：学员端按「自己的分部门」挑营次（各分部门可同时进行不同期次）；
    // 管理端/未登录/其他部门 → deptSlug 为空 → _roundCurrentForDept 行为与 v88 完全一致。
    const depSlug = (typeof this._deptSlug === 'string') ? this._deptSlug : ''
    const cur = _roundCurrentForDept(doc, depSlug)
    this._chRounds = rounds
    this._chHasRounds = rounds.length > 0
    // v89：本部门无任何适用营次 → cur 为 null。此时清空全部营次侧信道 = 「本部门暂无开营」，
    // 学员端挑战入口显示未开放（chOpenLocked 为 true），且不携带别部门的期次信息。
    this._chNoRound = !cur
    const curId = cur ? cur.id : ''
    const curName = cur ? cur.name : ''
    const curDepts = cur && Array.isArray(cur.depts) ? cur.depts : []
    const curAt = cur ? (cur.at || 0) : 0
    const curStartAt = cur ? cur.startAt : 0
    const curEndAt = cur ? cur.endAt : 0
    this._chRoundCurId = curId
    this._chRoundCurName = curName
    this._chRoundCurDepts = curDepts
    this._chRoundSeen = _roundsSeenIds()
    // v88：以下平台级侧信道统一取自「当前营次」——v76/v77/v83 的读取方（challenge.js 门禁、
    // 挑战重置检测、看板徽章）无需改动即自动跟随营次；自动排期在此结算为有效值。
    const effOpen = cur ? roundOpenState(cur, Date.now()) : { state: 'closed', on: false, locked: true, everOpen: false }
    const effExam = cur ? roundExamState(cur, Date.now(), effOpen) : { on: false, locked: true, everOpen: false }
    // v76 侧信道：七天挑战期末考试开关（默认缺省=关闭）
    this._chExamOpen = effExam.on
    // v77 侧信道：七天挑战整体开关（默认缺省=关闭）+ 最近一次开放时间。
    // 关闭时保留 chOpenAt → 学员端据「曾开放过」区分「未开放 / 已结束」两种锁定文案。
    this._chOpen = effOpen.on
    this._chOpenAt = curAt
    this._chOpenLocked = effOpen.locked
    this._chStartAt = curStartAt
    this._chEndAt = curEndAt
    // v83 侧信道：七天挑战重置标记（按营次存于 doc.chRoundLevels[营次]；无营次容器时回落到 doc 顶层，
    // 即 v87 的布局 —— 顶层字段永远是「第一期」的家）。
    // 管理员重置后，该学员端读到比本地已处理标记更新的值 → 按模式处理本地记录：
    //   chResetModes[用户名] === 'exam'（v84 起唯一模式）→ 只清两场水平测试成绩，练习进度保留
    //   无模式记录（v83 旧数据）→ 兼容为整表清空（回到 Day1）
    // 注意：这里不做营次开放判定 —— 重置标记终须到达学员端，才能保证其本地存档同步清理；
    //   挑战是否可进入另由 _chOpenLocked 拦截，两者互不干扰。
    const lv = _roundLevels(doc, curId)
    this._chResets = lv.chResets
    this._chResetModes = lv.chResetModes
    try { localStorage.setItem('eq_cloud_cache', txt) } catch (e) { /* ignore */ }
    // v201：营次数据落地即刷新顶栏挑战导航命名（21 天营次不等学员点进挑战页才改名）
    if (typeof refreshChallengeNavLabel === 'function') { try { refreshChallengeNavLabel() } catch (e) {} }
    return doc
  },
  async _putDoc(doc) {
    const body = JSON.stringify(doc)
    const r = await _cloudFetch(CLOUD_SYNC_URL, { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body })
    if (!r.ok) throw new Error('cloud PUT ' + r.status)
    try { localStorage.setItem('eq_cloud_cache', body) } catch (e) { /* ignore */ }
  },

  // 推送待上报事件到云端（读-合并-写，写后校验，最多重试 2 次）
  // v108：批次内失败不再「就此收手」——只要推送完队列仍有残留（或整批失败），
  //   就按 CLOUD_RETRY_LADDER 阶梯安排下一轮，直到云端回执确认写入成功。
  //   阶梯只在**失败**时前进，成功后归零；页面隐藏/断网期间定时器可能被节流，
  //   但 visibilitychange 与 5 分钟周期心跳都会重新触发推送，不会永久停摆。
  async pushPending(silent) {
    if (this._pushing) return
    const q0 = this._queue()
    if (!q0.length) {
      // 空队列也顺手探测一次云端可达性（静默）
      try { await this._getDoc(); this._setStatus('online') } catch (e) { this._setStatus('offline') }
      this._clearRetry()
      return
    }
    this._pushing = true
    this._setStatus('syncing')
    // v108：把本次队列的「成绩类事件」里抽出来登记为底账的对应记录（上报成功前一直可见）
    this._ledgerMarkPending(q0)
    let allDone = false
    try {
      let remaining = q0.slice()
      for (let attempt = 0; attempt < 3 && remaining.length; attempt++) {
        const pushStart = Date.now()
        const doc = await this._getDoc()
        const exist = new Set(doc.events.map(e => e.id))
        const fresh = remaining.filter(e => !exist.has(e.id))
        if (fresh.length) {
          doc.events.push(...fresh)
          // 事件过多时把旧事件折叠进 base 聚合（计数不丢失）
          if (doc.events.length > CLOUD_EVENTS_MAX) {
            const cut = doc.events.length - Math.floor(CLOUD_EVENTS_MAX / 2)
            doc.base = doc.base || {}
            doc.events.slice(0, cut).forEach(ev => this._apply(doc.base, ev))
            doc.events = doc.events.slice(cut)
            doc.trimmedAt = Date.now()
          }
          await this._putDoc(doc)
          // 写后校验：抽查最新事件是否还在（被并发覆盖则重试；
          // 若刚发生过折叠 trimmedAt 会更新，说明数据已进聚合，视为成功）
          const check = await this._getDoc()
          const probe = fresh[fresh.length - 1].id
          const ok = check.events.some(e => e.id === probe)
            || (check.trimmedAt && check.trimmedAt >= pushStart - 10000)
          if (!ok) continue
        }
        const pushed = new Set(fresh.map(e => e.id))
        remaining = this._queue().filter(e => !pushed.has(e.id))
        break
      }
      this._saveQueue(remaining)
      allDone = remaining.length === 0
      this._setStatus('online')
    } catch (e) {
      this._setStatus('offline')
    } finally {
      this._pushing = false
    }
    // v108：成功后归零阶梯并落盘底账状态；仍有残留 → 按阶梯排下一轮
    if (allDone) {
      this._clearRetry()
      this._ledgerMarkSynced(this._queue())
    } else if (!silent) {
      this._scheduleRetry()
    }
    this._notifySyncState()
  },

  // ---------- v108：退避重试 ----------
  _clearRetry() {
    this._retryStep = 0
    if (this._retryTimer) { clearTimeout(this._retryTimer); this._retryTimer = null }
  },
  _scheduleRetry() {
    if (this._retryTimer) return                 // 已有排程 → 不重复叠加
    const step = Math.min(this._retryStep, CLOUD_RETRY_LADDER.length - 1)
    const delay = CLOUD_RETRY_LADDER[step]
    this._retryStep = step + 1
    this._retryTimer = setTimeout(() => {
      this._retryTimer = null
      this.pushPending().catch(() => null)
    }, delay)
  },

  // ---------- v108：同步状态（学员交卷后可见「已同步 / 同步中 / 待同步」） ----------
  // syncState 口径：
  //   'synced'   队列已空且最近一次推送成功
  //   'pending'  队列仍有未上报事件（含刚交卷、断网、云端不可达）
  //   'error'    队列非空且最近一次连接失败
  // 队列长度直接算出来（localStorage 持久化）→ 刷新页面后状态依旧如实。
  syncState() {
    let n = 0
    try { n = this._queue().length } catch (e) { n = 0 }
    if (n > 0) return this.status === 'offline' ? 'error' : 'pending'
    return this.status === 'offline' ? 'error' : 'synced'
  },
  _syncStateListeners: [],
  onSyncState(cb) { this._syncStateListeners.push(cb) },
  _lastSyncState: '',
  _notifySyncState() {
    const s = this.syncState()
    if (s === this._lastSyncState) return
    this._lastSyncState = s
    this._syncStateListeners.forEach(cb => { try { cb(s) } catch (e) { /* ignore */ } })
  },

  // ---------- v108：成绩底账（本机不可删）----------
  // 用途（bug5 的第三道保险）：成绩上报失败/被云端意外覆盖时，管理员在「核对成绩」里
  //   以本机底账为准把它补回来 —— 学员这台设备只要交过卷，成绩就不会真的丢。
  // 存储：localStorage.eq_score_ledger = [{ id, u, n, ty, ts, d, sent }]
  //   id  与云端事件 id 对应（同一份成绩共用一份幂等 id → 云端已有则不重复补录）
  //   sent 仅作提示（界面显示「已上报」），核对时**以云端为准**判断是否真的缺失。
  // 底账为追加式，上限 LEDGER_MAX 条，超出丢弃最旧的「已上报」条目（未上报的永不丢）。
  _ledger() {
    try { return JSON.parse(localStorage.getItem('eq_score_ledger') || '[]') } catch (e) { return [] }
  },
  _saveLedger(list) {
    try { localStorage.setItem('eq_score_ledger', JSON.stringify(list)) } catch (e) { /* 配额满则放弃 */ }
  },
  // 是否为「成绩类」事件（决定是否进底账）：七天挑战阶段成绩 + 在线考试成绩 + 定级
  _ledgerWorthy(ev) { return !!(ev && (ev.ty === 'chy' || ev.ty === 'exam' || ev.ty === 'placement')) },
  getScoreLedger() { return this._ledger() },
  clearScoreLedger() { this._saveLedger([]) },
  _ledgerMarkPending(events) {
    try {
      const list = this._ledger()
      const have = new Set(list.map(x => x.id))
      let added = 0
      ;(events || []).forEach(ev => {
        if (!this._ledgerWorthy(ev)) return
        if (!ev.id || have.has(ev.id)) return
        list.push({ id: ev.id, u: ev.u || '', n: ev.n || '', ty: ev.ty, ts: ev.ts || Date.now(), d: ev.d || {}, sent: false })
        have.add(ev.id)
        added++
      })
      if (added) this._saveLedger(this._trimLedger(list))
    } catch (e) { /* ignore */ }
  },
  // 上报成功后回填 sent 标记（按 id 精确匹配；队列里已无该 id 即视为已进云端）
  _ledgerMarkSynced(remaining) {
    try {
      const keep = new Set((remaining || []).map(e => e.id))
      const list = this._ledger()
      let changed = false
      list.forEach(x => {
        if (!x.sent && !keep.has(x.id)) { x.sent = true; x.at = Date.now(); changed = true }
      })
      if (changed) this._saveLedger(list)
    } catch (e) { /* ignore */ }
  },
  _trimLedger(list) {
    const LEDGER_MAX = 600
    if (list.length <= LEDGER_MAX) return list
    const pend = list.filter(x => !x.sent)
    const sent = list.filter(x => x.sent)
    const room = Math.max(0, LEDGER_MAX - pend.length)
    return pend.concat(sent.slice(sent.length - room)).slice(-LEDGER_MAX)
  },
  // 成绩底账差异核对：与云端「base + events + 本机待上报队列」聚合结果比对，
  //   找出云端确实缺少的挑战阶段成绩（按 学员 + 营次 + day + si + kind 判重）。
  // 返回 { missing: [{ u, n, rd, day, si, kind, correct, total, usedSec, ts }], checked }
  async reconcileScores() {
    let doc
    try { doc = await this._getDoc() } catch (e) { return { ok: false, reason: 'network' } }
    const seen = {}
    const key = (u, rd, day, si, kind) => [String(u), _roundSlugKey(rd), Number(day) || 0, Number(si) || 0, String(kind || '')].join('|')
    // 云端 base 里的 chy 记录
    Object.keys(doc.base || {}).forEach(u => {
      const rec = doc.base[u]
      if (!rec || u.charAt(0) === '_') return
      ;(Array.isArray(rec.chy) ? rec.chy : []).forEach(x => {
        if (x) seen[key(u, x.rd, x.day, x.si, x.kind)] = true
      })
    })
    // 云端事件流里的 chy 记录
    ;(doc.events || []).forEach(ev => {
      if (ev && ev.ty === 'chy') {
        const d = ev.d || {}
        seen[key(ev.u, d.rd, d.day, d.si, d.kind)] = true
      }
    })
    // 本机队里的 chy 记录（还没推上去的也算「已知」，不必重复补）
    ;(this._queue ? this._queue() : []).forEach(ev => {
      if (ev && ev.ty === 'chy') {
        const d = ev.d || {}
        seen[key(ev.u, d.rd, d.day, d.si, d.kind)] = true
      }
    })
    const ledger = this._ledger()
    const missing = []
    const dk = {}
    ledger.forEach(x => {
      if (x.ty !== 'chy') return
      const d = x.d || {}
      const k = key(x.u, d.rd, d.day, d.si, d.kind)
      if (seen[k] || dk[k]) return
      dk[k] = true
      missing.push({
        u: x.u, n: x.n || x.u, rd: _roundSlugKey(d.rd),
        day: Number(d.day) || 0, si: Number(d.si) || 0, kind: String(d.kind || 'practice'),
        correct: Number(d.correct) || 0, total: Number(d.total) || 0, usedSec: Number(d.usedSec) || 0, ts: x.ts,
      })
    })
    return { ok: true, missing, checked: ledger.filter(x => x.ty === 'chy').length }
  },
  // 把核对出来的缺失成绩补进待上报队列并立刻推送（幂等：同一条底账只补一次，
  // 复用底账的 id + '_rec' 后缀，即使重复点击也不会在云端产生多条成绩）
  async reconcilePushScores(missing) {
    const list = Array.isArray(missing) ? missing : []
    if (!list.length) return { ok: this.syncState() !== 'error', pushed: 0 }
    list.forEach(m => {
      this.enqueue({
        id: 'rec_' + m.u + '_' + m.rd + '_' + m.day + '_' + m.si + '_' + m.kind,
        u: m.u, n: m.n || m.u, ty: 'chy',
        d: { day: m.day, si: m.si, kind: m.kind, correct: m.correct, total: m.total, usedSec: m.usedSec, rd: m.rd, recovered: true },
      })
    })
    await this.pushPending()
    return { ok: this.syncState() !== 'error', pushed: list.length, pending: this._queue().length }
  },

  // v212：学员主动同步。先清空本机待上报队列，再拿“本机挑战进度”与云端 base+events 对账；
  // 只补云端缺失的阶段，已有成绩（含管理员补录/重置存根）一律不覆盖。
  // rows 由 challenge.js 从当前登录学员、当前营次的真实 done 阶段生成，不能传其他学员的数据。
  async syncChallengeScores(rows) {
    const list = (Array.isArray(rows) ? rows : []).filter(x => x && x.u && Number(x.day) > 0)
    await this.pushPending()
    if (this.syncState() === 'error') return { ok: false, reason: 'network', checked: list.length, pushed: 0 }
    // 自动推送可能正在进行：此时不抢着补同阶段的第二条事件，让学员稍后再点一次。
    if (this._queue().length) return { ok: false, reason: 'pending', checked: list.length, pushed: 0 }
    let doc
    try { doc = await this._getDoc() } catch (e) { return { ok: false, reason: 'network', checked: list.length, pushed: 0 } }
    const me = this._user && this._user.u ? String(this._user.u) : ''
    const key = (u, rd, day, si, kind) => [String(u), _roundSlugKey(rd), Number(day) || 0, Number(si) || 0, String(kind || 'practice')].join('|')
    const seen = new Set()
    const add = (u, rd, day, si, kind) => { if (!me || String(u) === me) seen.add(key(u, rd, day, si, kind)) }
    Object.keys(doc.base || {}).forEach(u => {
      const rec = doc.base[u]
      if (!rec || u.charAt(0) === '_') return
      ;(Array.isArray(rec.chy) ? rec.chy : []).forEach(x => { if (x) add(u, x.rd, x.day, x.si, x.kind) })
    })
    ;(doc.events || []).forEach(ev => {
      if (ev && ev.ty === 'chy') { const d = ev.d || {}; add(ev.u, d.rd, d.day, d.si, d.kind) }
    })
    const candidates = me ? list.filter(x => String(x.u) === me) : list
    const missing = [], dk = new Set()
    candidates.forEach(x => {
      const k = key(x.u, x.rd, x.day, x.si, x.kind)
      if (seen.has(k) || dk.has(k)) return
      dk.add(k)
      missing.push({
        u: String(x.u), n: x.n || String(x.u), rd: x.rd || '', day: Number(x.day) || 0,
        si: Number(x.si) || 0, kind: String(x.kind || 'practice'), correct: Number(x.correct) || 0,
        total: Number(x.total) || 0, usedSec: Number(x.usedSec) || 0, ts: Number(x.at) || Date.now(),
      })
    })
    if (!missing.length) return { ok: true, checked: candidates.length, pushed: 0, remaining: 0 }
    const pushed = await this.reconcilePushScores(missing)
    let remaining = pushed.pending || 0
    if (pushed.ok) {
      try {
        const check = await this._getDoc()
        const after = new Set()
        const addAfter = (u, rd, day, si, kind) => { if (!me || String(u) === me) after.add(key(u, rd, day, si, kind)) }
        Object.keys(check.base || {}).forEach(u => {
          const rec = check.base[u]
          if (!rec || u.charAt(0) === '_') return
          ;(Array.isArray(rec.chy) ? rec.chy : []).forEach(x => { if (x) addAfter(u, x.rd, x.day, x.si, x.kind) })
        })
        ;(check.events || []).forEach(ev => {
          if (ev && ev.ty === 'chy') { const d = ev.d || {}; addAfter(ev.u, d.rd, d.day, d.si, d.kind) }
        })
        remaining = missing.filter(x => !after.has(key(x.u, x.rd, x.day, x.si, x.kind))).length
      } catch (e) { remaining = missing.length }
    }
    return { ok: pushed.ok && remaining === 0, ...(pushed.ok ? {} : { reason: 'network' }), checked: candidates.length, pushed: missing.length, remaining }
  },

  // ---------- 平台品牌 Logo（全平台同步）----------
  // 说明：Logo 存于云文档顶层字段 logo（小尺寸 dataURL，上传前已压缩至 ~100KB 内）。
  // 采用 读-改-写 + 写后校验重试 循环：若与其他设备的并发写互相覆盖，未生效的一方会自动重试；
  // 普通事件推送同样基于「读最新文档再合并」，不会把 logo 字段冲掉。
  // 写入成功后启动守护定时复查：即使随后被其它设备的「读旧文档写回」覆盖，也会在数十秒内自动修复。
  // dataUrl 为空字符串 → 删除云端 Logo（恢复默认）。
  _logoGuardTimer: null,
  _logoGuardDelay: 5000,   // 守护首次延迟（ms）；测试可改小
  // ---------- v95：管理员上传题库推送（doc.upq） ----------
  // 本地全量上传库 → 云端。读-改-写 + 写后校验重试（同 setCloudLogo 模式）；
  // 合并语义：本地为权威（正在编辑的设备），但保留远端独有的题（其他管理设备上传的），
  // 避免两台管理设备互相清掉对方的题。成功返回 { ok:true }；网络失败返回 { ok:false }。
  async setUploadedBank(localList) {
    const local = Array.isArray(localList) ? localList : []
    let saved = false
    for (let attempt = 0; attempt < 4 && !saved; attempt++) {
      try {
        const doc = await this._getDoc()
        const remote = _upqUnpack(doc.upq)
        const have = new Set(local.map(q => String(q.id)))
        const merged = local.concat(remote.filter(q => !have.has(String(q.id))))
        doc.upq = _upqPack(merged)
        doc.upqAt = Date.now()
        await this._putDoc(doc)
        const check = await this._getDoc()
        if (check && Number(check.upqAt) === doc.upqAt) saved = true
      } catch (e) { /* 网络波动 → 重试 */ }
    }
    return saved ? { ok: true } : { ok: false, reason: 'network' }
  },

  async setCloudLogo(dataUrl) {
    const val = String(dataUrl || '')
    let saved = false
    for (let attempt = 0; attempt < 4 && !saved; attempt++) {
      try {
        const doc = await this._getDoc()
        if (val) {
          doc.logo = val
          doc.logoAt = Date.now()
        } else {
          delete doc.logo
          delete doc.logoAt
        }
        await this._putDoc(doc)
        const check = await this._getDoc()
        if (String(check.logo || '') === val) saved = true
      } catch (e) { /* 网络波动等 → 重试 */ }
    }
    if (saved && val) this._scheduleLogoGuard(val)
    return saved ? { ok: true } : { ok: false, reason: 'network' }
  },

  // 平台 Logo 守护：上传后数次复查云端，若被并发设备覆盖（读旧文档写回）则自动重写修复
  _scheduleLogoGuard(val) {
    if (this._logoGuardTimer) clearTimeout(this._logoGuardTimer)
    let tries = 0
    const heal = async () => {
      tries++
      try {
        const doc = await this._getDoc()
        if (String(doc.logo || '') !== val) {
          doc.logo = val
          doc.logoAt = Date.now()
          await this._putDoc(doc)
        }
      } catch (e) { /* 网络波动 → 下次再试 */ }
      if (tries < 3) this._logoGuardTimer = setTimeout(heal, Math.max(1000, this._logoGuardDelay))
    }
    this._logoGuardTimer = setTimeout(heal, Math.max(50, this._logoGuardDelay))
  },

  // ---------- 七天挑战期末考试开关（v76；v88 起按营次） ----------
  // 说明：开关存于当前营次的 examOpen 字段（缺省 = 关闭）；v88 前存于 doc 顶层 chExamOpen，
  // 由 _roundLegacy 兜底为「第一期」读取，故旧数据行为不变。
  // 管理员开启后，学员端才可进入第 7 天期末考试（Day1 摸底测试不受影响）。
  // 读-改-写 + 写后校验重试；成功后立即同步本地侧信道，无需等待下次拉取。
  // open 可传布尔值，或 { open, startAt, endAt } 对象（排期设置，见 setChallengeRound）。
  // v107：spec.roundId 指定目标营次 —— 管理员看板现在按期逐个渲染开关，必须能精确落到某一期，
  //   否则「开第 2 期考试」会把指针那一期（第 1 期）改掉，看起来就是「一开都开/开错期」。
  //   不传 roundId 时保持旧行为（改指针当前期），向后兼容。
  async setChallengeExamOpen(open) {
    const spec = (open && typeof open === 'object') ? open : { open: open }
    const val = spec.open === true
    const setAt = Number(spec.startAt) || 0
    const setEnd = Number(spec.endAt) || 0
    const hasSchedule = ('startAt' in spec) || ('endAt' in spec)
    const wantRound = String(spec.roundId == null ? '' : spec.roundId)
    let saved = false
    let wantId = ''      // v101：写后校验按营次记录读回（v88 起开关存在营次里，读顶层会永远失配）
    for (let attempt = 0; attempt < 4 && !saved; attempt++) {
      try {
        const doc = await this._getDoc()
        const arr = _roundsNorm(doc)
        // v107：优先按指定 roundId 定位；未指定时按指针当前期（旧行为）
        const cur = wantRound
          ? (arr.find(r => r.id === wantRound) || null)
          : _roundCurrent(doc)
        if (wantRound && !cur) return { ok: false, reason: 'noround' }
        if (cur) {
          const rec = arr.find(r => r.id === cur.id)
          if (!rec) throw new Error('round missing')
          rec.examOpen = val
          if (hasSchedule) { rec.examStartAt = setAt; rec.examEndAt = setEnd }
          rec.at = rec.at || Date.now()
          doc.chRounds = arr
          wantId = cur.id
        } else {
          // 兼容路径（尚无营次）：维持 v87 的顶层字段写法
          doc.chExamOpen = val
          doc.chExamAt = Date.now()
          wantId = ''
        }
        await this._putDoc(doc)
        const check = await this._getDoc()
        // v101 修复：有营次时校验营次记录的 examOpen（原代码恒定读顶层 chExamOpen → 永远 false → 恒报「失败」）
        if (wantId) {
          const chk = _roundsNorm(check).find(r => r.id === wantId)
          if (chk && chk.examOpen === val) saved = true
        } else if (check.chExamOpen === val) saved = true
      } catch (e) { /* 网络波动等 → 重试 */ }
    }
    if (saved) {
      // v107：只更新被改动的那个营次；侧信道 _chExamOpen 仅当改的正是「本端登录部门当前期」时才动，
      //   否则会把别的期次的开关错当成自己部门的开关（学员端就读错了）。
      if (this._chRounds && this._chRounds.length) {
        const rec = this._chRounds.find(r => r.id === (wantId || this._chRoundCurId))
        if (rec) {
          rec.examOpen = val
          if (hasSchedule) { rec.examStartAt = setAt; rec.examEndAt = setEnd }
        }
      }
      if (!wantId || wantId === this._chRoundCurId) this._chExamOpen = val
    }
    return saved ? { ok: true } : { ok: false, reason: 'network' }
  },

  // ---------- 七天挑战开放开关（v77；v88 起按营次） ----------
  // 说明：开关存于当前营次的 open 字段（缺省 = 关闭）；v88 前存于 doc 顶层 chOpen，
  // 由 _roundLegacy 兜底为「第一期」读取，故旧数据行为不变。
  // 开放时写 at=now；关闭时保留 at（学员端据此显示「已结束」而非「未开放」）。
  // open 可传布尔值，或 { open, startAt, endAt } 对象（排期设置：到点自动开放、到期自动关闭）。
  // v107：spec.roundId 指定目标营次（同 setChallengeExamOpen），不传则改指针当前期。
  // 读-改-写 + 写后校验重试；成功后立即同步本地侧信道，无需等待下次拉取。
  async setChallengeOpen(open) {
    const spec = (open && typeof open === 'object') ? open : { open: open }
    const val = spec.open === true
    const setAt = Number(spec.startAt) || 0
    const setEnd = Number(spec.endAt) || 0
    const hasSchedule = ('startAt' in spec) || ('endAt' in spec)
    const wantRound = String(spec.roundId == null ? '' : spec.roundId)
    let saved = false
    let wantId = ''      // v101：写后校验按营次记录读回（同 setChallengeExamOpen 的失配问题）
    for (let attempt = 0; attempt < 4 && !saved; attempt++) {
      try {
        const doc = await this._getDoc()
        const arr = _roundsNorm(doc)
        // v107：优先按指定 roundId 定位；未指定时按指针当前期（旧行为）
        const cur = wantRound
          ? (arr.find(r => r.id === wantRound) || null)
          : _roundCurrent(doc)
        if (wantRound && !cur) return { ok: false, reason: 'noround' }
        if (cur) {
          const rec = arr.find(r => r.id === cur.id)
          if (!rec) throw new Error('round missing')
          rec.open = val
          if (hasSchedule) { rec.startAt = setAt; rec.endAt = setEnd }
          if (val) rec.at = Date.now()
          doc.chRounds = arr
          wantId = cur.id
        } else {
          doc.chOpen = val
          if (val) doc.chOpenAt = Date.now()
          wantId = ''
        }
        await this._putDoc(doc)
        const check = await this._getDoc()
        // v101 修复：有营次时校验营次记录的 open（原读顶层 chOpen → 恒失配 → 恒报「失败」）
        if (wantId) {
          const chk = _roundsNorm(check).find(r => r.id === wantId)
          if (chk && chk.open === val) saved = true
        } else if (check.chOpen === val) saved = true
      } catch (e) { /* 网络波动等 → 重试 */ }
    }
    if (saved) {
      // v107：只更新被改动的那个营次；侧信道 _chOpen/_chOpenAt 仅当改的正是本端当前期时才动
      const rec = (this._chRounds || []).find(r => r.id === (wantId || this._chRoundCurId))
      if (rec) {
        rec.open = val
        if (hasSchedule) { rec.startAt = setAt; rec.endAt = setEnd }
        if (val) rec.at = Date.now()
      }
      if (!wantId || wantId === this._chRoundCurId) {
        this._chOpen = val
        if (rec && val) this._chOpenAt = rec.at
        else if (val) this._chOpenAt = Date.now()
      }
    }
    return saved ? { ok: true } : { ok: false, reason: 'network' }
  },

  // ---------- 营次管理（v88） ----------
  // 所有写操作统一走 _roundWrite：读-改-写 + 写后校验重试 4 次。
  // mutator(doc, rounds) 直接改 rounds 数组（及任意 doc 字段），返回 false 表示校验失败条件。
  async _roundWrite(mutator, verify) {
    let saved = false
    let detail = null
    for (let attempt = 0; attempt < 4 && !saved; attempt++) {
      try {
        const doc = await this._getDoc()
        const rounds = _roundsNorm(doc)
        const r = mutator(doc, rounds)
        if (r === false) return { ok: false, reason: 'invalid' }
        detail = r || null
        doc.chRounds = rounds
        await this._putDoc(doc)
        const check = await this._getDoc()
        if (typeof verify === 'function' ? verify(check) : true) saved = true
      } catch (e) { /* 网络波动等 → 重试 */ }
    }
    if (!saved) return { ok: false, reason: 'network' }
    return { ok: true, doc: detail }
  },
  _roundSeenAdd(id) {
    try {
      const ids = _roundsSeenIds()
      if (id && ids.indexOf(id) < 0) { ids.push(id); localStorage.setItem('eq_ch_rounds_seen', JSON.stringify(ids)) }
    } catch (e) { /* ignore */ }
    this._chRoundSeen = _roundsSeenIds()
  },
  // 新建营次。opts = { name, open, examOpen, startAt, endAt, examStartAt, examEndAt, depts, makeCurrent }
  // 新营次默认「未开放」（除非显式 open:true）——避免误点把全班推进新一期。
  // v152：① 期号 seq 按**部门组**编号（同一批 depts 自成一列期号）；
  //       ② makeCurrent === false 时**不切换当前营次**（解决「只想建期却顺手把全平台当前期切走」）。
  async addChallengeRound(opts) {
    const o = opts || {}
    let newId = ''
    const res = await this._roundWrite((doc, rounds) => {
      // 首次建营次时，先把 v87 之前的单期状态迁成「第一期」，历史数据不丢
      if (!rounds.length) {
        const legacy = _roundLegacy(doc)
        rounds.push(legacy)
        if (!doc.chRoundCur) doc.chRoundCur = legacy.id
      }
      newId = _roundNextId(rounds)
      const startAt = Number(o.startAt) || 0
      const endAt = Number(o.endAt) || 0
      const manual = o.open === true
      const depts = Array.isArray(o.depts) ? o.depts.filter(x => typeof x === 'string' && x) : []
      rounds.push({
        id: newId,
        name: String(o.name || '').trim() || _roundDefaultName(rounds, depts, o.labelOf),
        depts,
        // v152：按部门组的期号（显式存，避免 depts 事后被改导致期号漂移）
        seq: _roundNextSeq(rounds, depts),
        open: manual,
        examOpen: o.examOpen === true,
        examStartAt: Number(o.examStartAt) || 0,
        examEndAt: Number(o.examEndAt) || 0,
        startAt, endAt,
        // v188：新建营次一律用「考试独占一天」的新天结构（Day1 前测 / Day2-6 刷题 / Day7 期末考）。
        //   用户口径：「从以后的营次生效」—— 存量营次不补写此字段，继续按旧结构解释。
        // v196：支持显式指定 chPlan（'v3' = 21 天挑战；'' = 旧结构；不传缺省 'v2'）。
        ...(o.chPlan === 'v4' ? { chPlan: 'v4' }
          : o.chPlan === 'v3' ? { chPlan: 'v3' }
          : o.chPlan === '' ? {}
          : { chPlan: 'v2' }),
        at: manual ? Date.now() : 0,
      })
      // ★★ v152 关键：存量营次**原样保留，绝不补写 seq**。
      //   上面 push 的新期带 seq；存量期在本数组里已是 _roundsNorm 的产物 ——
      //   而 _roundsNorm 只对「原本就有正整数 seq」的记录保留该字段，
      //   存量期（从未有 seq）不会被补成 0。二者配合才能让 _roundSeqOf 的
      //   「缺 seq → 按同组数组顺序现算」兜底继续生效。
      //   若任一处给存量期写上 seq: 0，新期期号会全部塌成「第 1 期」。
      // v152：makeCurrent 缺省仍为 true（保持 v88 契约）；显式传 false 则只建不切
      if (o.makeCurrent !== false) doc.chRoundCur = newId
      return { id: newId }
    }, check => {
      const arr = _roundsNorm(check)
      return arr.some(r => r.id === newId)
    })
    if (res.ok) this._roundSeenAdd(newId)
    return res.ok ? { ok: true, id: newId } : res
  },
  // 更新某营次字段。patch = { name, open, examOpen, startAt, endAt, examStartAt, examEndAt, chPlan }
  // 注意：这里 open/examOpen 一律按布尔值写入（不带 startAt/endAt 的排期修改请用 setChallengeOpen）。
  // v196/v208：chPlan 仅接受 'v2'/'v3'/'v4' 显式写入（缺省字段不动，绝不把存量营次改写成任何结构）。
  async setChallengeRound(id, patch) {
    const rid = String(id || '')
    if (!rid) return { ok: false, reason: 'noround' }
    const p = patch || {}
    let applied = false
    const res = await this._roundWrite((doc, rounds) => {
      const rec = rounds.find(r => r.id === rid)
      if (!rec) return false
      if ('name' in p) rec.name = String(p.name || '').trim() || rec.name
      if ('depts' in p) rec.depts = Array.isArray(p.depts) ? p.depts.filter(x => typeof x === 'string' && x) : []
      if ('open' in p) { rec.open = p.open === true; if (rec.open) rec.at = Date.now() }
      if ('examOpen' in p) rec.examOpen = p.examOpen === true
      if ('startAt' in p) rec.startAt = Number(p.startAt) || 0
      if ('endAt' in p) rec.endAt = Number(p.endAt) || 0
      if ('examStartAt' in p) rec.examStartAt = Number(p.examStartAt) || 0
      if ('examEndAt' in p) rec.examEndAt = Number(p.examEndAt) || 0
      if ('chPlan' in p && (p.chPlan === 'v2' || p.chPlan === 'v3' || p.chPlan === 'v4')) rec.chPlan = p.chPlan
      applied = true
      return { id: rid }
    }, check => {
      if (!applied) return true
      const arr = _roundsNorm(check)
      return arr.some(r => r.id === rid)
    })
    return applied ? (res.ok ? { ok: true, id: rid } : res) : { ok: false, reason: 'noround' }
  },
  // 切换当前营次（chRoundCur）——学员端只读写这一期。
  async setChallengeRoundCurrent(id) {
    const rid = String(id || '')
    if (!rid) return { ok: false, reason: 'noround' }
    let existed = false
    const res = await this._roundWrite((doc, rounds) => {
      if (!rounds.some(r => r.id === rid)) return false
      existed = true
      doc.chRoundCur = rid
      return { id: rid }
    }, check => String(check.chRoundCur || '') === rid)
    if (!existed) return { ok: false, reason: 'noround' }
    if (res.ok) this._roundSeenAdd(rid)
    return res.ok ? { ok: true, id: rid } : res
  },
  // v152：公开「某营次在**本部门组**内的期号」——后台新建提示（dashRoundDefaultNameHint）
  //   必须与此口径一致，否则存量期（无 seq）会被当成 0 → 提示恒为「第 1 期」。
  //   list 传 _chRounds 或任意 { id, depts, seq } 数组；缺省用当前已拉取的营次。
  roundSeqOf(id, list) {
    const arr = Array.isArray(list) ? list : (Array.isArray(this._chRounds) ? this._chRounds : [])
    return _roundSeqOf(arr, id)
  },
  // v152：给定一批部门，算「下一个期号」（同组已有最大期号 + 1）。后台提示复用。
  roundNextSeq(depts, list) {
    const arr = Array.isArray(list) ? list : (Array.isArray(this._chRounds) ? this._chRounds : [])
    return _roundNextSeq(arr, depts)
  },
  // v152：按部门组生成默认营次名（与写入路径同一个函数，保证提示与落库完全一致）
  roundDefaultName(depts, labelOf, list) {
    const arr = Array.isArray(list) ? list : (Array.isArray(this._chRounds) ? this._chRounds : [])
    return _roundDefaultName(arr, depts, labelOf)
  },
  // 删除营次。顺带清掉该营次的考试重置标记（doc.chRoundLevels[营次]）。
  // 不清理学员浏览器里该期的本地存档（换机器不可控），但当前营次被删时会回落到最新一期。
  async deleteChallengeRound(id) {
    const rid = String(id || '')
    if (!rid) return { ok: false, reason: 'noround' }
    let existed = false
    const res = await this._roundWrite((doc, rounds) => {
      const i = rounds.findIndex(r => r.id === rid)
      if (i < 0) return false
      existed = true
      rounds.splice(i, 1)
      if (doc.chRoundLevels && typeof doc.chRoundLevels === 'object') delete doc.chRoundLevels[rid]
      if (String(doc.chRoundCur || '') === rid) doc.chRoundCur = rounds.length ? rounds[rounds.length - 1].id : ''
      return { id: rid }
    }, check => !_roundsNorm(check).some(r => r.id === rid))
    return existed ? (res.ok ? { ok: true, id: rid } : res) : { ok: false, reason: 'noround' }
  },

  // ---------- 重置某学员的七天挑战考试成绩（管理员触发，v83 引入 / v84 收窄口径 / v88 按营次） ----------
  // v84 起只重置「考试」：Day1 摸底 + Day7 期末考试（kind==='test' 的水平测试）成绩清零、可重新参加考试；
  // 练习进度（Day1-7 巩固练习）、每日打卡、挑战错题、练习部分积分全部保留。
  // v88：重置标记按营次隔离（doc.chRoundLevels[当前营次]），重置只作用于当前营次，不影响其他期。
  // 两件事一起做，缺一不可：
  //   ① doc.chRoundLevels[当前营次].chResets[<用户名>] = 时间戳 + chResetModes[<用户名>] = 'exam'
  //      （当前营次为 'r1' 且尚无该容器时，兼容写回 doc 顶层 chResets/chResetModes —— v87 布局）
  //      → 该学员端读到更新标记后只删本地测试阶段记录（练习阶段记录是解锁权威，必须同步处理）
  //   ② 推送 chreset 事件（d.mode='exam' + d.round=当前营次）→ 云端聚合表过滤掉该学员该营次
  //      chy 中 kind==='test' 的记录，看板等所有读取路径都是 base + events 重放，于是自然生效；
  //      事件按时间顺序重放，重置之后重新考试提交的 chy 会正常累计（不会误删新成绩）。
  // 不清：题库级全局聚合 __q、普通练习明细 perQ、挑战错题 chQ（非考试成绩数据）。
  // ⚠️ v103 修复（成绩跨营次被误删）：
  //   v88/v99 的实现把「重置哪个营次」绑到**全局指针 chRoundCur** 上，而学员的考试记录
  //   是按**学员自己所属营次**写入的（rd = 学员营次 id）。两个营次并存时（r1 标帜 / r2 艳中）
  //   指针只指向一个，于是给另一营次的学员点重置时：
  //     重置目标 = r1，学员记录 rd = r2 → inRound 判否 → 走 else 整表清空分支
  //     → 该学员**该营次的全部 chy 记录（含刚考完的 Day7 期末成绩）被 filter 掉，且不可恢复**。
  //   修复：重置按**学员实际拥有记录的营次集合**逐条落刀，不读全局指针。
  //     ① 该学员 chy 里出现过的每个 rd（归一后）各写一份重置标记 + 各推一条 chreset 事件；
  //     ② 学员一条记录都没有（全新学员）时，退化为「当前指针营次」，保证「先重置再考」语义不变。
  //   配套：_apply 的 chreset 分支加 rd 爆炸半径守卫（见该处注释），双保险。
  async setChallengeReset(username, name) {
    const u = String(username || '')
    if (!u) return { ok: false, reason: 'nouser' }
    const at = Date.now()
    let targets = []
    let saved = false
    for (let attempt = 0; attempt < 4 && !saved; attempt++) {
      try {
        const doc = await this._getDoc()
        // ① 从云端全量（base + events）重放该学员的 chy，收集他实际拥有的营次集合
        const own = {}
        const collect = arr => {
          (Array.isArray(arr) ? arr : []).forEach(x => {
            if (x && x.kind === 'test') own[_roundSlugKey(x.rd)] = true
          })
        }
        const brec = (doc.base && doc.base[u]) || null
        if (brec) collect(brec.chy)
        ;(doc.events || []).forEach(ev => {
          if (ev && ev.ty === 'chy' && ev.u === u) collect([(ev.d || {})])
        })
        let keys = Object.keys(own)
        // ② 全新学员（无任何记录）→ 回落到当前指针营次（保持「先重置、后考试」的原有语义）
        if (!keys.length) {
          const cur = _roundCurrent(doc)
          keys = [_roundSlugKey(cur ? cur.id : '')]
        }
        targets = keys
        doc.chRoundLevels = (doc.chRoundLevels && typeof doc.chRoundLevels === 'object') ? doc.chRoundLevels : {}
        keys.forEach(k => {
          if (k === '') {
            // 第一期（记录键 ''）永远写顶层 + r1 容器 —— 兼容 v87 及更早只认顶层字段的学员端
            doc.chResets = doc.chResets || {}
            doc.chResets[u] = at
            doc.chResetModes = doc.chResetModes || {}
            doc.chResetModes[u] = 'exam'
            const r1box = doc.chRoundLevels.r1 || (doc.chRoundLevels.r1 = {})
            r1box.chResets = r1box.chResets || {}
            r1box.chResets[u] = at
            r1box.chResetModes = r1box.chResetModes || {}
            r1box.chResetModes[u] = 'exam'
          } else {
            const box = doc.chRoundLevels[k] || (doc.chRoundLevels[k] = {})
            box.chResets = box.chResets || {}
            box.chResets[u] = at
            box.chResetModes = box.chResetModes || {}
            box.chResetModes[u] = 'exam'
          }
        })
        await this._putDoc(doc)
        // 写后校验：每个目标营次的重置标记都必须落地（任一失败 → 整轮重试）
        const check = await this._getDoc()
        saved = keys.every(k => {
          if (k === '') return Number((check.chResets || {})[u]) === at && (check.chResetModes || {})[u] === 'exam'
          const box = (check.chRoundLevels && check.chRoundLevels[k]) || {}
          return Number((box.chResets || {})[u]) === at && (box.chResetModes || {})[u] === 'exam'
        })
      } catch (e) { /* 网络波动等 → 重试 */ }
    }
    if (!saved) return { ok: false, reason: 'network' }
    // 聚合表清考试成绩：每个目标营次各推一条 chreset（事件进队列；推送失败也不影响，
    // 队列留待下次周期推送）
    targets.forEach(k => {
      this.enqueue({ u, n: name || u, ty: 'chreset', ts: at, d: { mode: 'exam', round: k } })
    })
    try { await this.pushPending() } catch (e) { /* 保留在队列 */ }
    return { ok: true, at, rounds: targets, round: targets[0] || '' }
  },

  // ---------- 管理员手动补录某学员的挑战考试成绩（v105 引入） ----------
  // 背景（2026-09-22 事故，见 v104）：营次在学员页面打开之后才创建时，学员端内存缓存不刷新
  // → chOpenLocked() 恒 true → 开始考试被总闸拦下 → **云端零 chy 上报**，但学员界面上
  //   进度与历史成绩照常渲染（走本机 localStorage），学员以为自己考完了、管理员查不到。
  //   让学员重考是首选；但当学员已经离场 / 不便重考时，需要一条管理员补录通道。
  //
  // 口径与 setChallengeReset 刻意同源（v103 的教训：凡按营次操作数据，目标营次必须
  // **从被操作数据本身推导**，绝不读全局指针）：
  //   ① 从云端 base + events 重放该学员的 chy，收集他**实际拥有记录的营次集合**；
  //   ② 每个营次各推一条/多条 chy 事件（事件是唯一写入口，看板等所有读取路径都是
  //      base + events 重放 → 自然生效，无需另写聚合代码）；
  //   ③ 全新学员（无任何记录）退化为「当前指针营次」，保证「先补录、后查看」语义可用。
  // 刻意不写 base：并发写 base 会被其它设备的旧快照覆盖；只走事件队列最稳。
  //
  // opts: { day, si, kind, correct, total, usedSec, round, overwrite }
  //   day/si 缺省 → day=7, si=1（Day7 期末考试，本功能的主用途）
  //   correct/total 缺省 → 按 CH_MANUAL_TOTAL 定额（Day7 20 题）
  //   overwrite=true → 推 chyfix 覆写该营次该阶段**最近一条** test 记录（用于「录错了再改」）
  // 写入的记录带 manual:true，看板会打「手动录入」标记，便于事后区分人工数据。
  async setChallengeManualScore(usernames, opts) {
    const list = (Array.isArray(usernames) ? usernames : [usernames])
      .map(x => String(x || '').trim()).filter(Boolean)
    if (!list.length) return { ok: false, reason: 'nouser' }
    const o = opts || {}
    const day = Number(o.day) || 7
    const si = o.si != null ? Number(o.si) : (day === 7 ? 1 : 0)
    const kind = String(o.kind || 'test')
    const total = Number(o.total) || 20
    let correct = Number(o.correct)
    if (!isFinite(correct)) correct = total
    correct = Math.max(0, Math.min(total, Math.round(correct)))
    const usedSec = Math.max(0, Math.round(Number(o.usedSec) || 0))
    const at = Date.now()
    // ① 解析每名学员实际归属的营次集合（v103 口径：从数据本身推导，不读全局指针）
    let assigned, names
    try {
      const doc = await this._getDoc()
      assigned = {}
      names = {}
      list.forEach(u => {
        const own = {}
        const rec = (doc.base && doc.base[u]) || null
        names[u] = (rec && rec.name) || u
        ;(Array.isArray(rec && rec.chy) ? rec.chy : []).forEach(x => { if (x) own[_roundSlugKey(x.rd)] = true })
        ;(doc.events || []).forEach(ev => {
          if (ev && ev.ty === 'chy' && ev.u === u) own[_roundSlugKey((ev.d || {}).rd)] = true
        })
        let keys = Object.keys(own)
        // 全新学员（无任何记录）→ 回落当前指针营次，保证「先补录、后查看」可用
        if (!keys.length) {
          const cur = _roundCurrent(doc)
          keys = [_roundSlugKey(cur ? cur.id : '')]
        }
        assigned[u] = keys
      })
    } catch (e) {
      return { ok: false, reason: 'network' }
    }
    const rounds = Array.from(new Set([].concat.apply([], list.map(u => assigned[u]))))
    // ② 逐学员逐营次入队（事件是唯一写入口；看板等读取路径均为 base + events 重放，故自然生效）
    //    不写 base：并发写 base 会被其它设备的旧快照覆盖，只走事件队列最稳。
    let n = 0
    list.forEach(u => {
      assigned[u].forEach(k => {
        const ts = at + (n++)
        if (o.overwrite) {
          // chyfix：覆写该营次该阶段最近一条 test 记录（「录错了再改」）
          this.enqueue({ u, n: names[u], ty: 'chyfix', ts, d: { day, si, rd: k, correct, total, usedSec, manual: true } })
        } else {
          this.enqueue({ u, n: names[u], ty: 'chy', ts, d: { day, si, kind, correct, total, usedSec, rd: k, manual: true } })
        }
      })
    })
    try { await this.pushPending() } catch (e) { /* 保留在队列，下次周期推送 */ }
    return { ok: true, at, users: list, rounds, day, si, correct, total, usedSec, count: list.length, overwrite: !!o.overwrite }
  },

  // ---------- 聚合 ----------
  // 把一条事件应用到用户聚合表 map（可直接用于云端 base 或本地聚合）
  _apply(map, ev) {
    if (!ev || !ev.u) return
    if (ev.ty === 'delete') { delete map[ev.u]; return }
    // 用户名迁移：把旧用户名的聚合记录搬到新用户名下（同名已存在则合并计数）
    if (ev.ty === 'rename') {
      const nu = ev.d && ev.d.nu
      if (!nu || nu === ev.u) return
      const r = map[ev.u]
      if (r) {
        const tgt = map[nu]
        if (tgt) {
          // 新旧用户名都有记录：合并（计数相加、取非空字段）
          tgt.loginCount = (tgt.loginCount || 0) + (r.loginCount || 0)
          tgt.loginSec = (tgt.loginSec || 0) + (r.loginSec || 0)
          tgt.practiceCount = (tgt.practiceCount || 0) + (r.practiceCount || 0)
          tgt.practiceCorrect = (tgt.practiceCorrect || 0) + (r.practiceCorrect || 0)
          tgt.practiceTotal = (tgt.practiceTotal || 0) + (r.practiceTotal || 0)
          tgt.examCount = (tgt.examCount || 0) + (r.examCount || 0)
          tgt.examScoreSum = (tgt.examScoreSum || 0) + (r.examScoreSum || 0)
          tgt.examBest = Math.max(tgt.examBest || 0, r.examBest || 0)
          tgt.examPassCount = (tgt.examPassCount || 0) + (r.examPassCount || 0)
          tgt.createdAt = Math.min(tgt.createdAt || ev.ts, r.createdAt || ev.ts)
          tgt.lastActive = Math.max(tgt.lastActive || 0, r.lastActive || 0)
          // v137：合并时**保留账号（tgt）的身份优先** —— 名字/部门/角色都取 tgt，
          //   只有 tgt 缺省时才继承源账号；角色绝不因合并被提升（源是管理员也不能把目标变管理员）。
          //   旧写法 `if (ev.n) tgt.name = ev.n` 会让**源账号的名字覆盖保留账号**，
          //   在两个账号名字不完全一致时（中间空格/大小写/别名）会让看板显示错人。
          if (!tgt.name && ev.n) tgt.name = ev.n
          if (!tgt.dept && r.dept) tgt.dept = r.dept
          // 定级：按「整体三元组」继承，不逐字段取，避免 level 来自 A、perLevel 来自 B 导致的错配
          if (!tgt.placementLevel && r.placementLevel) {
            tgt.placementLevel = r.placementLevel
            if (r.placementPerLevel) tgt.placementPerLevel = r.placementPerLevel
            if (r.placementScore != null) tgt.placementScore = r.placementScore
            if (r.placementTotal != null) tgt.placementTotal = r.placementTotal
          }
          // 挑战重置标记：取较晚的一次（决定看板「已重置/未重置」的口径）
          {
            const rt = Number(r.chResetAt) || 0, tt = Number(tgt.chResetAt) || 0
            if (rt > tt) { tgt.chResetAt = r.chResetAt; tgt.chResetMode = r.chResetMode }
            else if (!tgt.chResetMode && r.chResetMode) tgt.chResetMode = r.chResetMode
          }
          // v166：挑战等级（chLevel）取两者较高值 —— 合并的语义是「把源的学习成果并进来」，
          //   等级低的那个若覆盖高的，等于合并后降级（学员视角是倒退）。取 max 与 examBest 同思路。
          {
            const tl = Number(tgt.chLevel) || 0, rl = Number(r.chLevel) || 0
            if (rl > tl) tgt.chLevel = rl
          }
          // 合并每道题答题明细
          if (r.perQ) {
            tgt.perQ = tgt.perQ || {}
            Object.keys(r.perQ).forEach(qid => {
              const a = r.perQ[qid], b = tgt.perQ[qid]
              tgt.perQ[qid] = {
                correct: (b ? b.correct : 0) + a.correct,
                total: (b ? b.total : 0) + a.total
              }
            })
          }
          // 合并七天挑战错题明细
          if (r.chQ) {
            tgt.chQ = tgt.chQ || {}
            Object.keys(r.chQ).forEach(qid => {
              const a = r.chQ[qid], b = tgt.chQ[qid]
              tgt.chQ[qid] = {
                correct: (b ? b.correct : 0) + a.correct,
                total: (b ? b.total : 0) + a.total
              }
            })
          }
          // 合并七天挑战阶段完成记录
          if (r.chy && r.chy.length) tgt.chy = (tgt.chy || []).concat(r.chy)
        } else {
          map[nu] = Object.assign({}, r, { username: nu })
        }
        delete map[ev.u]
      }
      return
    }
    const r = map[ev.u] || (map[ev.u] = {
      username: ev.u, name: '', dept: '', role: 'student', createdAt: 0,
      loginCount: 0, loginSec: 0,
      practiceCount: 0, practiceCorrect: 0, practiceTotal: 0,
      examCount: 0, examScoreSum: 0, examBest: 0, examPassCount: 0,
      placementLevel: 0, lastActive: 0,
      perQ: {}   // 每道题答题明细：perQ[qid] = { correct, total }
    })
    if (ev.n) r.name = ev.n
    if (ev.ts > (r.lastActive || 0)) r.lastActive = ev.ts
    const d = ev.d || {}
    switch (ev.ty) {
      case 'register':
        if (d.name) r.name = d.name
        if (d.dept) r.dept = d.dept
        if (d.role) r.role = d.role
        if (!r.createdAt) r.createdAt = ev.ts
        if (d.level && !r.placementLevel) r.placementLevel = d.level
        // —— 密码哈希凭据（不可逆）同步到云端 map，供其他设备离线校验登录 ——
        if (d.ph) r.ph = d.ph
        if (d.salt) r.salt = d.salt
        break
      case 'role':
        // 管理员权限变更（设为管理员 / 取消管理员）
        if (d.role) r.role = d.role
        break
      case 'dept':
        // 管理员调整学员所属部门（空串 = 清除部门）
        if (d.dept !== undefined) r.dept = String(d.dept || '')
        break
      case 'perq':
        // 单题答题对错上报。v75 瘦身（200 人规模容量优化）：
        //   全局每题正确率聚合 map.__q[qid] = [correct, total]（跨学员合并、随 base 折叠保留，
        //   正确率看板数据源）；个人明细只记错题：普通作答答错 → r.perQ[qid] = {correct:0, total:错次}，
        //   答对不再逐题记录（整体正确率由 __q 支撑，个人体积降为 O(错题数)）；
        //   七天挑战错答（d.ch）→ r.chQ[qid]（不变，不进全局正确率）
        if (d.qid != null) {
          const qid = String(d.qid)
          if (d.ch) {
            const t2 = (r.chQ = r.chQ || {})
            const rec2 = t2[qid] || (t2[qid] = { correct: 0, total: 0 })
            rec2.total += 1
            if (d.correct) rec2.correct += 1
          } else {
            const q = (map.__q = map.__q || {})
            const agg = q[qid] || (q[qid] = [0, 0])
            agg[1] += 1
            if (d.correct) agg[0] += 1
            if (!d.correct) {
              // 兜底：base 里的老用户记录可能没有 perQ 字段（早期版本折叠产物），必须先补空表
              const t3 = (r.perQ = r.perQ || {})
              const rec3 = t3[qid] || (t3[qid] = { correct: 0, total: 0 })
              rec3.total += 1
            }
          }
        }
        break
      case 'chy':
        // v71 七天挑战阶段完成上报：保留每次完成记录（练习重练多条；水平测试仅一条）
        // v73：usedSec = 阶段净用时秒（积分榜用；旧事件无此字段按 0，不影响积分）
        // v88：rd = 营次 id（缺省 '' = 第一期/单期制旧数据）
        // v105：manual=true = 管理员手动补录（营次在页面打开后才创建导致学员云端零上报时的救济通道）。
        //   记录照常参与统计与积分，但看板会打「手动录入」标记，便于事后区分人工数据。
        r.chy = r.chy || []
        r.chy.push({
          day: Number(d.day) || 0, si: Number(d.si) || 0, kind: String(d.kind || 'practice'),
          correct: Number(d.correct) || 0, total: Number(d.total) || 0,
          usedSec: Number(d.usedSec) || 0, at: ev.ts, rd: _roundSlugKey(d.rd),
          ...(d.manual ? { manual: true } : {}),
          // v166：顺手带一份「写完这一刻的能力等级」快照（历史轨迹，便于事后回溯等级变化）。
          //   ★ 仅仅是快照：看板/回放的权威来源是 r.chLevel（下方 chlevel 事件），
          //   绝不从 chy 里反推当前等级 —— chy 是每个阶段一条，重练会产生多条不同 lv。
          ...((Number.isInteger(Number(d.lv)) && Number(d.lv) >= 1 && Number(d.lv) <= 4) ? { lv: Number(d.lv) } : {}),
        })
        break
      case 'chlevel':
        // v166：七天挑战「能力等级」上云（L1–L4）。
        //   为什么单开事件类型而不复用 chy：等级是「当前状态」而非「一次事件」，只在练习完成时
        //   才会变（chLevelApply），但换设备回放、管理员重置后重评都需要能独立落一条，
        //   复用 chy 会被迫伪造一个阶段完成记录（污染进度/打卡/积分统计）。
        //   ★ 幂等语义 = 「最后写入者胜」：r.chLevel 是单个数字，重放同一事件结果相同。
        //   ★ 与 placementLevel **完全分离**：placementLevel 由水平测试驱动，且会被看板旧例程
        //     recalcCloudPlacementLevels() 用水平测数据改写（只降不升）。挑战等级写进去会被静默改掉，
        //     所以必须独立字段。（2026-10-15 实测：该例程会改写 16 名存量学员的等级。）
        {
          // v175：清除语义 —— d.clear === true → 删除 chLevel（回放幂等：delete 重复执行结果相同）。
          //   背景：v166 迁移把 20 人的旧水平测定级（placementLevel）平移成了 chLevel，其中 15 人
          //   在七天挑战里云端记录为 0 条 —— 等级没有任何挑战数据支撑，看板显示会误导管理员
          //   （2026-10-15 实撞：胡佳欣「零练习记录却显示 L4」）。拍板清掉这 15 人的迁移等级，
          //   改显「未评定」，等真实挑战数据按 v165/v174 口径重新评定。
          //   ★ 必须走事件而不是外部直改 base：客户端每 5 分钟 pushPending() 全量回写 base，
          //     只改 base 会被其他设备的旧视图覆盖回去 —— 清除必须能被**重放**。
          //   ★ 放在 lv 守卫**之前**：守卫是 fail-closed 的（lv 不在 1~4 直接忽略），
          //     若放后面清除语义永远走不到。
          if (d && d.clear === true) { delete r.chLevel; break }
          const lv = Number(d.lv)
          // ★ 必须整数值：Math.round 后再比 —— 只写 `>=1 && <=4` 会放过 1.5/2.7 这类
          //   （编程/serialize 事故产生的脏值），看板会显示成「L1.5」这种不存在的等级。
          if (Number.isInteger(lv) && lv >= 1 && lv <= 4) r.chLevel = lv
        }
        break
      case 'chread':
        // v205：每日跟读打卡留痕（免费方案：学员自评星级 1–3，无音频上云）。
        //   · 每次打卡一条记录（与 chy 同款「追加」语义：同 events 序列重放结果确定一致）。
        //   · 仅留痕统计用（天数/星级/营次），不参与打卡圆环 / 积分 / 进度分母 ——
        //     跟读是每日附加环节，本地 challengeState.read 才是状态权威。
        //   · stars 脏值（非 1~3）原样入库无意义 → 统一钳到 0（管理端如展示可按 >0 过滤）。
        r.chRead = r.chRead || []
        r.chRead.push({
          day: Number(d.day) || 0, stars: (Number(d.stars) >= 1 && Number(d.stars) <= 3) ? Number(d.stars) : 0,
          at: ev.ts, rd: _roundSlugKey(d.rd),
        })
        break
      case 'chyfix':
        // v105：管理员修正已录入的挑战成绩（补录录错后改数）。按 (day, si, rd) 定位该营次该阶段
        // **最近一条** kind==='test' 的记录并覆写 correct/total/usedSec。
        // v108：允许命中「已重置存根」（cleared），且覆写时**清除 cleared** ——
        //   手动覆盖补录的语义就是「以管理员录入为准」：学员被重置过、或成绩在早先事故中未同步时，
        //   补录必须真正计入完成情况与积分（看板 s7 与积分口径都跳过 cleared 记录，
        //   保留 cleared 会让补录永远不作数）。学员端 challenge.js chAbsorbCloudProgress 同口径。
        // 幂等：重复应用同一条 chyfix 结果相同（都是覆写同一目标）。只动 test，绝不碰 practice。
        // 找不到任何 test 记录 → 静默忽略，不凭空造记录（全新学员请用非覆盖补录，走 chy 事件）。
        {
          const rd = _roundSlugKey(d.round != null ? d.round : d.rd)
          const dayN = Number(d.day) || 0, siN = Number(d.si) || 0
          const list = Array.isArray(r.chy) ? r.chy : []
          let hit = -1
          for (let i = list.length - 1; i >= 0; i--) {
            const x = list[i]
            if (!x || x.kind !== 'test') continue
            if ((Number(x.day) || 0) !== dayN || (Number(x.si) || 0) !== siN) continue
            if (_roundSlugKey(x.rd) !== rd) continue
            hit = i; break
          }
          if (hit >= 0) {
            const x = list[hit]
            list[hit] = {
              day: x.day, si: x.si, kind: 'test',
              correct: Number(d.correct) || 0, total: Number(d.total) || 0,
              usedSec: Number(d.usedSec) || 0, at: x.at, rd: _roundSlugKey(x.rd),
              manual: true,
            }
            r.chy = list
          }
        }
        break
      case 'chreset':
        // 管理员重置该学员的挑战记录：v84 起默认只清「考试成绩」——把 chy 中的水平测试记录
        //（kind==='test'：Day1 摸底 / Day7 期末）降级为「已重置存根」：保留 day/si/kind/at 供进度与每日打卡统计，
        // 清零 correct/total/usedSec（看板两列成绩显示「—」，积分不再计入该场考试；重考后写入的新记录正常计分）。
        // d.mode 缺省 / 'all'（v83 旧事件）→ 兼容为整表清空（chy 与挑战错题 chQ）。
        // v88：d.round = 营次 id；只作用于该营次的 chy 记录（'' = 第一期/单期制旧数据，与 x.rd 缺省对齐）。
        // 题库级全局聚合 __q 与普通练习明细 perQ 不受影响（非挑战数据）。
        const rids = _roundSlugKey(d.round)
        const inRound = x => _roundSlugKey(x && x.rd) === rids
        if (d.mode === 'exam') {
          // 只降级「重置之前」的测试记录（x.at <= ev.ts）→ 事件重放幂等，重考产生的新成绩不会被重复清除
          r.chy = (r.chy || []).map(x => (x && x.kind === 'test' && !x.cleared && inRound(x) && (x.at || 0) <= ev.ts)
            ? { day: x.day, si: x.si, kind: 'test', correct: 0, total: 0, usedSec: 0, at: x.at, rd: _roundSlugKey(x.rd), cleared: true }
            : x)
        } else {
          // v83 旧口径（整表清空）：该营次的挑战阶段记录；挑战错题 chQ 未按营次存储，
          // 仅在「第一期/单期制」（rd=''）时一并清空，避免清一期误伤另一期的错题排行。
          // ⚠️ v103 爆炸半径守卫：v88/v99 的 setChallengeReset 曾按「全局指针营次」落刀，
          //   而学员记录按「自己的营次」写入 → 两营次并存时 inRound 全判否，filter 结果是
          //   **整表清空**（学员刚考完的 Day7 成绩被永久删除，已验证线上真实发生）。
          //   'all' 模式现在只允许清「重置标记所声明的营次」；一条都没清到 + 记录里存在
          //   别的营次 → 判定为口径错位，拒绝执行，宁可不清也不误删。
          const kept = (r.chy || []).filter(x => !inRound(x))
          const wouldWipeAll = (r.chy || []).length > 0 && kept.length === 0
          const hasOtherRound = (r.chy || []).some(x => x && !inRound(x))
          if (wouldWipeAll && hasOtherRound) break   // 口径错位 → 不动数据
          r.chy = kept
          if (rids === '') r.chQ = {}
        }
        r.chResetAt = ev.ts
        r.chResetMode = d.mode === 'exam' ? 'exam' : 'all'
        // v166：挑战等级（chLevel）是「从练习阶段记录推导出来的状态」——
        //   'all' 重置把练习记录整表清空 → 推导依据没了 → 云端等级必须一并清掉，
        //   否则学员本机回到 L1、看板却仍显示旧 Lx（静默不一致）。
        //   'exam' 重置只清两场水平测试，练习进度保留 → 等级依据仍在，**刻意不动 chLevel**。
        //   幂等：重复重放同一条 chreset（'all'）结果相同（delete 一个不存在的键是无害的）。
        if (d.mode !== 'exam') delete r.chLevel
        break
      case 'perqfix':
        // v38 看字选音发音修复：无效错答从每题统计的分母中剔除（correct 不变——错答本就未计入）
        if (d.qid != null) {
          const qidF = String(d.qid)
          // v75：全局聚合分母同步剔除（不低于已答对数）
          if (map.__q && map.__q[qidF]) {
            map.__q[qidF][1] = Math.max(map.__q[qidF][0], map.__q[qidF][1] - (d.wrongFix || 1))
          }
          // 个人错题明细：错次回退（答对者无条目，自然跳过）；清零即移除条目（v75 省体积）
          const recF = r.perQ && r.perQ[qidF]
          if (recF) {
            recF.total = Math.max(recF.correct || 0, recF.total - (d.wrongFix || 1))
            if (recF.total <= 0) delete r.perQ[qidF]
          }
        }
        break
      case 'examfix':
        // v38 考试分数修正：无效看字选音错题补回后重算（examCount 不变；best 只升不降）
        {
          const oldS = Number(d.scoreOld) || 0
          const newS = Number(d.scoreNew) || 0
          if (newS !== oldS) r.examScoreSum = (r.examScoreSum || 0) + (newS - oldS)
          if ((r.examBest || 0) < newS) r.examBest = newS
          if (!d.passedOld && d.passedNew) r.examPassCount = (r.examPassCount || 0) + 1
        }
        break
      case 'login': r.loginCount++; break
      case 'duration': r.loginSec += Math.round(d.sec || 0); break
      case 'practice':
        r.practiceCount++
        r.practiceCorrect += d.correct || 0
        r.practiceTotal += d.total || 0
        break
      case 'exam':
        r.examCount++
        r.examScoreSum += d.score || 0
        r.examBest = Math.max(r.examBest || 0, d.score || 0)
        if (d.passed) r.examPassCount++
        break
      case 'placement':
        if (d.level != null) r.placementLevel = d.level
        if (d.perLevel) r.placementPerLevel = d.perLevel
        if (d.score != null) r.placementScore = d.score
        if (d.total != null) r.placementTotal = d.total
        // 清空标记：清除 perLevel/score/total
        if (d.level === 0) {
          delete r.placementPerLevel
          delete r.placementScore
          delete r.placementTotal
        }
        break
    }
  },

  // ---------- v137：账号合并的「不灭标记」吸收 ----------
  // 为什么需要它：合并 = 一条 rename 事件（把源账号聚合并入保留账号）。但**事件会被折叠进 base**
  //   （pushPending 中 doc.events 超限时 slice 掉旧事件），折叠后事件流里再没有那条 rename；
  //   而源账号**那台设备**此刻可能还留着旧会话与未上报队列（心跳/刷题），它下一次推送会以
  //   源用户名写事件 → 重放时凭空长出一条「幽灵账号」，看板上刚合并掉的重复账号又出现了。
  // 解法：合并时把映射写进 doc.merges（顶层字段，不随事件折叠消失），读取聚合表时对
  //   **仍然残留的源记录**再吸收一次。三重好处：
  //     ① 折叠前后都生效（不依赖事件是否还在流里）；
  //     ② 幂等 —— 吸收完 map[源] 即被 delete，再跑一次找不到源记录、直接返回，绝不重复计数；
  //     ③ 零成本 —— 正常情况（源已不存在）一次 key 判断就过。
  _absorbMerges(map, doc) {
    const mg = (doc && doc.merges) || null
    if (!mg) return
    Object.keys(mg).forEach(src => {
      const to = String((mg[src] && mg[src].to) || '')
      if (!to || to === src) return
      if (!map[src]) return                     // 源已不存在 → 无需处理（幂等关键）
      // 复用 rename 的合并语义，保证与「事件流合并」完全同一套口径（计数/明细/挑战记录）
      this._apply(map, { u: src, n: '', ty: 'rename', ts: Date.now(), d: { nu: to } })
    })
  },

  // 记录一条合并映射（顶层字段 doc.merges，读-改-写 + 写后校验重试，与 setCloudLogo 同套路）
  // 调用时机：管理员执行合并时。它是合并的**权威凭据** —— 即使 rename 事件被折叠/丢失，吸收仍然成立。
  async _recordMerge(src, to) {
    const s = String(src || ''), t = String(to || '')
    if (!s || !t || s === t) return { ok: false, reason: 'bad-args' }
    let saved = false
    for (let attempt = 0; attempt < 4 && !saved; attempt++) {
      try {
        const doc = await this._getDoc()
        doc.merges = doc.merges || {}
        doc.merges[s] = { to: t, at: Date.now() }
        await this._putDoc(doc)
        const check = await this._getDoc()
        const c = (check && check.merges && check.merges[s]) || null
        if (c && String(c.to) === t) saved = true
      } catch (e) { /* 网络波动 → 重试 */ }
    }
    return saved ? { ok: true } : { ok: false, reason: 'network' }
  },

  // ---------- v137：账号合并（管理员专用）—— 云端归一入口 ----------
  // 语义：把「被合并账号 source」的全部学习数据并入「保留账号 target」，source 随后从名单消失。
  //   等价于一次 rename（_apply 里目标已存在 → 合并计数），但额外做两件事：
  //     ① 先写 doc.merges 不灭标记 → 源账号设备的迟到事件也会被吸收，不会长出幽灵账号；
  //     ② 回读校验（事件在流里，或已折叠进 base 且 base 中源消失、目标存在）。
  // 幂等：合并是「移动 + 相加」；源记录一旦被 delete，重放同一条 rename 找不到源 → 直接返回，
  //   所以重复执行/事件重复投递都**不会**把计数翻倍。已合并过的源再合并 → 自然空操作。
  // 注意：调用方（UI）负责权限、自选校验与本机侧吸收；本方法只碰云端。
  //
  // ⚠️⚠️ 刻意**不迁移**「挑战重置标记」（doc.chResets / doc.chRoundLevels[*].chResets 与
  //   chResetModes 里以源用户名为键的条目）。它们不是学习数据，而是**发给那台设备的指令**：
  //   cloud-store 每 5 分钟把 _roundLevels().chResets 挂到侧信道 `CloudSync._chResets`，
  //   学员端 challenge.js 的 chCheckRemoteReset() 读到「比自己本地水位更新的时间戳」就会
  //   **清掉本机两场水平测试记录**（Day1 摸底 / Day7 期末）。
  //   若把源账号的重置标记搬到保留账号名下：保留账号的学员一打开挑战页，**本人成绩就会被误清空**
  //   —— 一次合并变成一次数据事故。留在已删除的源用户名下则永远不会被任何设备读到，无害。
  //   （看板里那条「已重置」元数据另走聚合字段 r.chResetAt/r.chResetMode，那部分**已**合并。）
  async mergeAccounts(sourceUsername, targetUsername) {
    const src = String(sourceUsername || '').trim()
    const tgt = String(targetUsername || '').trim()
    if (!src || !tgt) return { ok: false, reason: 'bad-args' }
    if (src === tgt) return { ok: false, reason: 'same-user' }
    const evId = 'merge_' + src + '__' + tgt
    // ① 不灭标记（权威凭据）
    const marker = await this._recordMerge(src, tgt)
    // ② rename 事件（固定 id：重复执行不会在队列里堆多条；推送端也按 id 去重）
    const q = this._queue()
    if (!q.some(e => e && e.id === evId)) {
      this.enqueue({ id: evId, u: src, n: '', ty: 'rename', d: { nu: tgt, merge: true } })
    }
    try { await this.pushPending() } catch (e) { /* 保留在队列，下次周期推送 */ }
    // ③ 回读校验
    let verified = false, inStream = false, markerOk = false, baseClean = false
    try {
      const doc = await this._getDoc()
      inStream = (doc.events || []).some(e => e && e.id === evId)
      markerOk = !!(doc.merges && doc.merges[src] && String(doc.merges[src].to) === tgt)
      baseClean = !!(doc.base && doc.base[tgt]) && !(doc.base && doc.base[src])
      verified = markerOk && (inStream || baseClean)
    } catch (e) { /* 读不到 → 判定未验证成功，由调用方提示重试/下次周期完成 */ }
    return { ok: verified, verified, marker: marker.ok, inStream, markerOk, baseClean }
  },

  // ---------- 拉取云端 events 并应用到本地 users 表（跨设备角色/改名/删除同步） ----------
  // 调用方应负责把 CloudSync 暴露的字段名（username）映射回本地的账号表主键（id）
  // 返回结构：{ ok, doc, base, appliedUsers, appliedRole, appliedRename, appliedDelete, appliedRegister }
  async fetchSyncSummary() {
    let doc
    try {
      doc = await this._getDoc()
    } catch (e) {
      try {
        const cached = localStorage.getItem('eq_cloud_cache')
        if (cached) {
          doc = JSON.parse(cached)
          if (!doc || !Array.isArray(doc.events)) doc = null
        }
      } catch (e2) {}
      if (!doc) return { ok: false, reason: 'offline' }
    }
    // 重新构建包含 base + events 的聚合表（与看板同样的合并方式）
    const map = {}
    Object.keys(doc.base || {}).forEach(u => {
      // v75：__q 等内部聚合键不是用户，原样放入（不加 username，避免混进看板名单）
      if (u.charAt(0) === '_') { map[u] = doc.base[u]; return }
      map[u] = Object.assign({}, doc.base[u], { username: u })
    })
    const events = (doc.events || []).concat(this._queue())
    events.forEach(ev => this._apply(map, ev))
    this._absorbMerges(map, doc)   // v137：吸收合并后仍残留的源账号（幽灵）
    return { ok: true, doc, map }
  },

  // 管理员看板数据：云端 base + 云端事件 + 本机未上报事件
  // 云端不可达时回退本地缓存
  async getDashboardData() {
    let doc
    try {
      doc = await this._getDoc()
    } catch (e) {
      // 超时/网络错误：尝试本地缓存
      try {
        const cached = localStorage.getItem('eq_cloud_cache')
        if (cached) {
          doc = JSON.parse(cached)
          if (!doc || !Array.isArray(doc.events)) doc = null
        }
      } catch (e2) {}
      if (!doc) return null  // 无缓存 → 调用方走本地统计
    }
    const map = {}
    Object.keys(doc.base || {}).forEach(u => {
      // v75：__q 等内部聚合键不是用户，原样放入（不加 username，避免混进看板名单）
      if (u.charAt(0) === '_') { map[u] = doc.base[u]; return }
      map[u] = Object.assign({}, doc.base[u], { username: u })
    })
    const events = (doc.events || []).concat(this._queue())
    events.forEach(ev => this._apply(map, ev))
    this._absorbMerges(map, doc)   // v137：吸收合并后仍残留的源账号（幽灵）
    // v75：缓存全局每题聚合与云端文档体积（正确率看板/存储用量指示条用；
    // 挂在实例上而不改返回结构——学员端挑战页也复用本方法取数组）
    this._lastQStats = map.__q || {}
    // v189：把本次重放用的事件流挂到实例上 —— 「学员档案」画定级走势要读 chlevel 事件历史，
    //   而等级只有「当前值」（r.chLevel）没有时间轴，不重放事件就无法还原变化过程。
    //   ★ 只是引用，不做深拷贝、不改返回结构；同一批事件已被 _apply 消费，读取方必须**只读**。
    this._lastEvents = events
    try { this._lastDocBytes = JSON.stringify(doc).length } catch (e) { /* ignore */ }
    return Object.keys(map).map(u => map[u]).filter(r => r.username)
  },

  // ---------- 旧版本本地数据迁移（每台终端仅一次） ----------
  _migrateLegacy() {
    if (localStorage.getItem('eq_cloud_migrated')) return
    try {
      const users = JSON.parse(localStorage.getItem('eq_users') || '[]')
      const acts = JSON.parse(localStorage.getItem('eq_activity') || '[]')
      const q = this._queue()
      // 注册信息
      users.forEach(u => {
        if (!u || !u.username) return
        q.push({
          id: 'mig_u_' + u.username,
          u: u.username, n: u.name || u.username, ty: 'register',
          ts: u.createdAt || Date.now(),
          d: { name: u.name, dept: u.dept, role: u.role, level: u.level || 0 }
        })
      })
      // 历史活动
      acts.forEach((a, i) => {
        if (!a || !a.username) return
        if (a.type === 'heartbeat') {
          q.push({
            id: 'mig_h_' + a.userId + '_' + a.timestamp,
            u: a.username, n: a.name || '', ty: 'duration',
            ts: a.timestamp, d: { sec: Math.round((a.data && a.data.duration || 0) / 1000) }
          })
        } else if (['login', 'practice', 'exam', 'placement'].includes(a.type)) {
          q.push({
            id: 'mig_a_' + a.userId + '_' + a.type + '_' + a.timestamp + '_' + i,
            u: a.username, n: a.name || '', ty: a.type,
            ts: a.timestamp, d: a.data || {}
          })
        }
      })
      this._saveQueue(q)
    } catch (e) { /* ignore */ }
    localStorage.setItem('eq_cloud_migrated', '1')
  },

  // ---------- 云端定级重算（管理员设备触发，一次性） ----------
  // 拉取云端文档，对每个有定级记录的学员用新逻辑重算等级
  // 有 perLevel → 精确重算（逐级递进 60%）；无 perLevel → 用 score 启发式上限
  async recalcCloudPlacementLevels() {
    const FLAG = 'eq_cloud_recalc_v2'
    if (localStorage.getItem(FLAG)) return { done: false, reason: 'already' }
    const THRESHOLD = 0.6
    try {
      const doc = await this._getDoc()
      // 构建聚合 map（base + events）
      const map = {}
      Object.keys(doc.base || {}).forEach(u => { map[u] = Object.assign({}, doc.base[u]) })
      ;(doc.events || []).forEach(ev => this._apply(map, ev))
      this._absorbMerges(map, doc)   // v137：口径与看板一致（合并残留的源账号不计入）

      // 从原始事件流中找每个用户最新的 placement 事件（可能含 score/perLevel）
      const latestEv = {}
      ;(doc.events || []).forEach(ev => {
        if (ev.ty === 'placement' && ev.u) {
          if (!latestEv[ev.u] || ev.ts > latestEv[ev.u].ts) latestEv[ev.u] = ev
        }
      })

      const corrections = []
      Object.keys(map).forEach(u => {
        const r = map[u]
        if (!r || !r.placementLevel || r.placementLevel <= 1) return // 无定级或已 L1

        let newLevel = null

        // ① 优先用 perLevel 精确重算
        const perLevel = r.placementPerLevel || (latestEv[u] && latestEv[u].d && latestEv[u].d.perLevel)
        if (perLevel) {
          newLevel = 1
          for (let l = 1; l <= 4; l++) {
            const s = perLevel[l]
            const acc = s && s.total > 0 ? s.correct / s.total : 0
            if (acc >= THRESHOLD) { newLevel = l } else { break }
          }
        }

        // ② 无 perLevel → 用 score 启发式上限：
        //    每级需 ≥60% 才通过（6 题需对 4 题），逐级递进需 4N 题正确
        //    maxLevel = floor(score / needed_per_level)，不低于 1
        if (newLevel === null) {
          const ev = latestEv[u]
          const score = (ev && ev.d && ev.d.score != null) ? ev.d.score : r.placementScore
          const total = (ev && ev.d && ev.d.total) ? ev.d.total : r.placementTotal
          if (score != null && total) {
            const perLvl = total / 4                              // 每级题数（通常 6）
            const needed = Math.ceil(perLvl * THRESHOLD)          // 每级需对几题（通常 4）
            const maxLevel = Math.max(1, Math.min(4, Math.floor(score / needed)))
            newLevel = Math.min(r.placementLevel, maxLevel)       // 只降不升
          }
        }

        if (newLevel !== null && newLevel < r.placementLevel) {
          corrections.push({ u, n: r.name || u, oldLevel: r.placementLevel, newLevel })
        }
      })

      if (!corrections.length) {
        localStorage.setItem(FLAG, '1')
        return { done: true, changed: 0 }
      }

      // 推送修正事件（幂等 ID）
      corrections.forEach(c => {
        this.enqueue({
          id: 'recalc_v2_' + c.u,
          u: c.u, n: c.n, ty: 'placement',
          d: { level: c.newLevel, corrected: true }
        })
      })
      await this.pushPending()
      localStorage.setItem(FLAG, '1')
      return { done: true, changed: corrections.length, corrections }
    } catch (e) {
      // 网络错误 → 不设 flag，下次重试
      return { done: false, reason: 'network' }
    }
  },

  // ---------- 云端清空所有定级（管理员触发） ----------
  // 为每个有定级记录的学员推送 level:0 事件，使所有终端同步清空
  async clearCloudPlacements() {
    try {
      const doc = await this._getDoc()
      // 构建聚合 map，找出所有有定级的用户
      const map = {}
      Object.keys(doc.base || {}).forEach(u => { map[u] = Object.assign({}, doc.base[u]) })
      ;(doc.events || []).forEach(ev => this._apply(map, ev))
      this._absorbMerges(map, doc)   // v137：不把已合并掉的源账号当成待清空对象

      const targets = []
      Object.keys(map).forEach(u => {
        const r = map[u]
        if (!r || !r.username) return
        if (r.role === 'admin') return
        if (r.placementLevel && r.placementLevel > 0) {
          targets.push({ u: r.username, n: r.name || r.username })
        }
      })

      if (!targets.length) return { done: true, cleared: 0 }

      // 为每个用户推送 level:0 的 placement 事件（幂等 ID）
      targets.forEach(t => {
        this.enqueue({
          id: 'clear_placement_' + t.u,
          u: t.u, n: t.n, ty: 'placement',
          d: { level: 0, cleared: true }
        })
      })
      await this.pushPending()

      // 重置 recalc flag，以便后续重新定级时可正常重算
      localStorage.removeItem('eq_cloud_recalc_v2')

      return { done: true, cleared: targets.length }
    } catch (e) {
      return { done: false, reason: 'network' }
    }
  }
}

CloudSync.init()
