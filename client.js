window.__ModuleLoader__.load({
  id: 'dsh-plugin-release-console',
  factory(require) {
    const React = require('react')
    const { createPortal } = require('react-dom')
    const h = React.createElement
    const { useEffect, useMemo, useState, useSyncExternalStore } = React
    const tab = 'dsh-plugin-release-console'
    const route = '/dsh-plugin-release-console/api'
    let host = null
    let modelScope = null
    const listeners = new Set()

    function setHost(node) {
      const next = node?.parentElement || null
      if (next === host) return
      host = next
      for (const listener of listeners) listener()
    }
    function subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener) }
    function Seat() { return h('div', { ref: setHost, hidden: true }) }
    function Content() {
      const target = useSyncExternalStore(subscribe, () => host)
      return target && createPortal(h('div', { className: 'dsh-prc-host' }, h(Panel)), target)
    }

    async function api(input) {
      const init = { headers: { 'x-dsh-plugin-release-console': '1' } }
      if (input) { init.method = 'POST'; init.headers['content-type'] = 'application/json'; init.body = JSON.stringify(input) }
      const response = await fetch(new URL(route, document.baseURI).href, init)
      const value = await response.json()
      if (!response.ok) { const error = new Error(value.detail || value.error); error.code = value.error; throw error }
      return value
    }

    function advice(repo) {
      if (repo.blockers.length) return { text: '需处理', tone: 'error' }
      if (repo.suggestion === 'release') return { text: '建议发版', tone: 'warning' }
      if (repo.suggestion === 'defer') return { text: '可合并到下版', tone: 'muted' }
      return { text: '无动作', tone: 'success' }
    }

    function adviceReason(repo) {
      if (repo.blockers.length) return `需要先处理：${repo.blockers.join('；')}。`
      if (repo.suggestion === 'release') return '上次发布后的提交包含功能、修复、性能或重构改动，建议单独发布一个新版本。'
      if (repo.suggestion === 'defer') return '上次发布后的提交全部属于维护、文档、测试或构建类改动，暂不影响功能；建议和下一次功能更新一起发布，避免频繁打扰已安装用户。'
      return '上次发布后没有新提交，目前不需要发布新版本。'
    }

    async function analysisSession(repo) {
      if (!modelScope) throw new Error('DSH 会话服务尚未就绪，请稍后重试。')
      let sessionId = repo.sessionId
      if (sessionId && !modelScope.sessions.list.getSnapshot().ids.includes(sessionId)) {
        await modelScope.sessions.refresh()
        if (!modelScope.sessions.list.getSnapshot().ids.includes(sessionId)) sessionId = null
      }
      if (sessionId && modelScope.workspaces.list.getSnapshot().archivedSessionIds.includes(sessionId)) sessionId = null
      if (sessionId) return { sessionId, created: false }
      const workspace = await modelScope.workspaces.initializeDefault()
      sessionId = await modelScope.sessions.create({ workspaceId: workspace.workspaceId })
      await api({ action: 'bind-session', name: repo.name, sessionId })
      return { sessionId, created: true }
    }

    async function analyzeInDsh(repo) {
      const { sessionId, created } = await analysisSession(repo)
      if (!created && repo.suggestion === 'none') {
        modelScope.uiWorkspace.openSession(sessionId)
        return
      }
      const commits = repo.sinceTag.length ? repo.sinceTag.map((subject, index) => `${index + 1}. ${subject}`).join('\n') : '无'
      const worktree = repo.files?.length ? repo.files.map(file => `${file.code} ${file.path}`).join('\n') : '干净'
      const identity = repo.identity || {}
      const prompt = [
        `你是 DSH 插件 ${repo.name} 的长期维护会话。插件仓库位于本机插件根目录下的 ${repo.name}。`,
        `当前 Git 远端：${repo.remote || '未配置'}。`,
        `仓库级 Git 身份：${identity.localName && identity.localEmail ? `${identity.localName} <${identity.localEmail}>` : '未设置'}；当前实际生效：${identity.effectiveName || '未设置'} <${identity.effectiveEmail || '未设置'}>；校验状态：${identity.status || 'unknown'}。`,
        `先分析从 ${repo.tag || '首次发布'} 到当前 HEAD 的未发布改动，并说明下一步建议。`,
        '只依据下面的提交标题和文件统计，不要猜测未提供的代码细节。',
        '请用中文简洁输出三段：改了什么、是否值得现在发版、建议及理由。',
        '此后用户会在本会话继续要求检查、提交、推送或发版；届时请重新读取仓库实际状态，遵守仓库 AGENTS.md 与 DSH 插件发布规范，并在需要授权的动作前确认。提交前必须确认仓库级 Git 身份与 GitHub owner 及其 noreply 邮箱匹配，不能继承公司全局身份。',
        repo.remote ? '仓库已有远端，操作前仍需核对 owner、分支、身份和待推送内容。' : '仓库尚无远端；如果用户要求推送或发版，先询问是创建新的 GitHub 仓库还是绑定已有仓库，再按 dsh-plugin-open-source-publish 规范处理。',
        '本条消息只做分析，不要自动提交、推送、打 tag 或创建 Release。',
        '', '未发布提交标题：', commits, '', '未发布提交的文件统计：', repo.releaseDiff || '无',
        '', '当前工作区：', worktree, '', '当前工作区文件统计：', repo.diff || '无',
        '', `当前规则建议：${advice(repo).text}。${adviceReason(repo)}`,
      ].join('\n')
      const result = await modelScope.sessions.using(sessionId, { source: 'dsh-plugin-release-console' }, async reference => {
        const session = await reference.ready
        return session.session.prompt([{ type: 'text', text: prompt }], 'queue')
      })
      if (!result.ok) throw new Error('DSH 未能发送分析请求。')
      modelScope.uiWorkspace.openSession(sessionId)
    }

    function Panel() {
      const [state, setState] = useState({ repositories: [] })
      const [selected, setSelected] = useState(null)
      const [details, setDetails] = useState(null)
      const [filter, setFilter] = useState('all')
      const [loading, setLoading] = useState(true)
      const [analysisBusy, setAnalysisBusy] = useState(false)
      const [notice, setNotice] = useState(null)

      async function refresh(keepName) {
        setLoading(true); setNotice(null)
        try {
          const value = await api()
          setState(value)
          const name = keepName || selected?.name
          setSelected(value.repositories.find(item => item.name === name) || value.repositories[0] || null)
        } catch (error) { setNotice({ tone: 'error', text: error.message }) }
        finally { setLoading(false) }
      }
      useEffect(() => { refresh() }, [])
      useEffect(() => {
        if (!selected) { setDetails(null); return }
        let active = true
        setDetails(null)
        api({ action: 'details', name: selected.name }).then(value => { if (active) setDetails(value) })
          .catch(error => { if (active) setNotice({ tone: 'error', text: error.message }) })
        return () => { active = false }
      }, [selected?.name, selected?.revision])

      const counts = useMemo(() => ({
        all: state.repositories.length,
        dirty: state.repositories.filter(item => item.dirty).length,
        ahead: state.repositories.filter(item => item.ahead > 0).length,
        release: state.repositories.filter(item => item.suggestion === 'release').length,
        blocked: state.repositories.filter(item => item.blockers.length).length,
      }), [state.repositories])
      const visible = state.repositories.filter(item => filter === 'all' ||
        (filter === 'dirty' && item.dirty) || (filter === 'ahead' && item.ahead > 0) ||
        (filter === 'release' && item.suggestion === 'release') || (filter === 'blocked' && item.blockers.length))

      async function performAnalysis(repo) {
        setAnalysisBusy(true); setNotice(null)
        try { await analyzeInDsh(repo) }
        catch (error) { setNotice({ tone: 'error', text: error.message }) }
        finally { setAnalysisBusy(false) }
      }

      return h(React.Fragment, null,
        h('header', { className: 'dsh-prc-head' },
          h('div', null, h('h2', null, '插件发布台'), h('p', null, '本地插件的提交与发版状态')),
          h('button', { className: 'dsh-prc-button', disabled: loading || analysisBusy, onClick: () => refresh() }, loading ? '扫描中…' : '刷新状态')),
        h('div', { className: 'dsh-prc-summary' },
          h(Metric, { value: counts.all, label: '个插件' }), h(Metric, { value: counts.dirty, label: '有未提交改动', tone: counts.dirty ? 'warning' : '' }),
          h(Metric, { value: state.repositories.filter(item => item.sinceTag.length).length, label: '有未发布提交' }),
          h(Metric, { value: counts.release, label: '建议立即发版', tone: counts.release ? 'warning' : 'success' }),
          h('span', { className: 'dsh-prc-root' }, state.owner ? `GitHub owner · ${state.owner}` : 'GitHub owner · 未确认')),
        notice && h('div', { className: `dsh-prc-notice dsh-prc-${notice.tone}` }, notice.text),
        h('div', { className: 'dsh-prc-workspace' },
          h('nav', { className: 'dsh-prc-filters', 'aria-label': '插件状态筛选' },
            [['all', '全部'], ['dirty', '有改动'], ['ahead', '待推送'], ['release', '待发版'], ['blocked', '异常']].map(([key, text]) =>
              h('button', { key, className: filter === key ? 'active' : '', onClick: () => setFilter(key) }, h('span', null, text), h('b', null, counts[key])))),
          h('section', { className: 'dsh-prc-list' },
            h('div', { className: 'dsh-prc-columns' }, h('span', null, '插件'), h('span', null, '工作区'), h('span', null, '未发布变更'), h('span', null, '远端'), h('span', null, '建议')),
            visible.length ? visible.map(repo => h(RepositoryRow, { key: repo.name, repo, active: selected?.name === repo.name, onClick: () => setSelected(repo) }))
              : h('div', { className: 'dsh-prc-empty' }, loading ? '正在扫描插件…' : '当前筛选下没有插件')),
          h('aside', { className: 'dsh-prc-detail' }, selected ? h(Detail, { repo: details || selected, loading: !details, analysisBusy,
            onAnalyze: () => performAnalysis(details || selected) }) : h('div', { className: 'dsh-prc-empty' }, '没有可显示的插件'))))
    }

    function Metric({ value, label, tone = '' }) { return h('div', { className: `dsh-prc-metric ${tone}` }, h('b', null, value), h('span', null, label)) }
    function RepositoryRow({ repo, active, onClick }) {
      const state = advice(repo)
      return h('button', { className: `dsh-prc-row ${active ? 'active' : ''}`, onClick },
        h('span', null, h('strong', null, repo.name), h('small', null, `v${repo.version} · ${repo.branch}`)),
        h('span', { className: repo.dirty ? 'warning' : 'muted' }, repo.dirty ? `未提交 ${repo.dirty}` : '干净'),
        h('span', null, repo.sinceTag.length ? `发布后 ${repo.sinceTag.length} 次提交` : '无新提交'),
        h('span', { className: repo.remote ? repo.ahead || repo.behind ? 'warning' : 'success' : 'warning' }, repo.remote ? repo.ahead == null ? '无上游' : repo.ahead || repo.behind ? `↑${repo.ahead} ↓${repo.behind}` : '已同步' : '未配置'),
        h('span', { className: state.tone }, state.text))
    }

    function Detail({ repo, loading, analysisBusy, onAnalyze }) {
      const stages = [['工作区', !repo.dirty], ['提交', !repo.dirty], ['远端', repo.ahead === 0 && repo.behind === 0], ['Tag', Boolean(repo.tag)], ['Release', Boolean(repo.release)]]
      return h(React.Fragment, null,
        h('div', { className: 'dsh-prc-detail-head' }, h('div', null, h('h3', null, repo.name), h('p', null, `v${repo.version} · ${repo.branch}`))),
        h('div', { className: 'dsh-prc-flow' }, stages.map(([text, done], index) => h(React.Fragment, { key: text }, index > 0 && h('i', null), h('span', { className: done ? 'done' : '' }, h('b', null, done ? '✓' : ''), text)))),
        repo.blockers?.length ? h('div', { className: 'dsh-prc-card blockers' }, h('strong', null, '阻塞'), repo.blockers.map(item => h('p', { key: item }, item))) : null,
        h('div', { className: 'dsh-prc-card' },
          h('div', null, h('span', null, '工作区'), h('b', { className: repo.dirty ? 'warning' : 'success' }, repo.dirty ? `${repo.dirty} 个改动` : '干净')),
          h('div', null, h('span', null, '最新 tag'), h('b', null, repo.tag || '无')),
          h('div', null, h('span', null, '上次发布后的提交'), h('b', null, `${repo.sinceTag?.length || 0} 次`)),
          h('div', null, h('span', null, '远端'), h('b', null, repo.remote ? repo.ahead == null ? '未设置上游' : `领先 ${repo.ahead} / 落后 ${repo.behind}` : '未配置 GitHub origin')),
          h('div', null, h('span', null, 'Git 身份'), h('b', { className: repo.identity?.status === 'ok' ? 'success' : 'warning' },
            repo.identity?.status === 'ok' ? `${repo.identity.localName} <${repo.identity.localEmail}>` : repo.identity?.status === 'missing-local' ? '未设置仓库级身份' : repo.identity?.status === 'mismatch' ? '仓库级身份不匹配' : 'owner 未确认')),
          h('div', null, h('span', null, 'DSH 会话'), h('b', null, repo.sessionId ? '已绑定' : '未绑定'))),
        h('div', { className: 'dsh-prc-card explanation' }, h('strong', null, '改动与建议'),
          repo.sinceTag?.length ? repo.sinceTag.slice(0, 4).map(subject => h('p', { key: subject }, subject)) : h('p', null, '上次发布后没有新提交。'),
          h('p', { className: 'reason' }, adviceReason(repo))),
        repo.files?.length ? h('div', { className: 'dsh-prc-card files' }, h('strong', null, `改动文件（${repo.files.length}）`), repo.files.slice(0, 8).map(file => h('p', { key: file.path }, h('code', null, file.code), file.path))) : null,
        h('div', { className: 'dsh-prc-actions' },
          h('button', { className: 'analyze primary', disabled: loading || analysisBusy, onClick: onAnalyze },
            analysisBusy ? '正在打开 DSH 会话…' : repo.sessionId ? '继续绑定的 DSH 会话' : '创建 DSH 维护会话')))
    }

    const css = `
      .dsh-prc-host{display:flex;flex-direction:column;box-sizing:border-box;height:100%;min-height:0;background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);font-family:var(--dsw-font-family)}
      .dsh-prc-host button,.dsh-prc-host input{font:inherit}.dsh-prc-head{height:76px;flex:0 0 auto;display:flex;align-items:center;justify-content:space-between;padding:0 24px;border-bottom:1px solid var(--dsw-alias-border-l1)}.dsh-prc-head h2{margin:0 0 4px;font-size:20px}.dsh-prc-head p,.dsh-prc-detail-head p{margin:0;color:var(--dsw-alias-label-tertiary);font-size:12px}
      .dsh-prc-button,.dsh-prc-actions button{height:32px;padding:0 12px;border:1px solid var(--dsw-alias-border-l2);border-radius:7px;background:transparent;color:var(--dsw-alias-label-secondary);cursor:pointer}.dsh-prc-button:hover,.dsh-prc-actions button:hover{background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary)}.dsh-prc-host button:disabled{opacity:.45;cursor:not-allowed}
      .dsh-prc-summary{height:52px;flex:0 0 auto;display:flex;align-items:center;gap:24px;padding:0 24px;border-bottom:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-1)}.dsh-prc-metric{display:flex;align-items:baseline;gap:7px}.dsh-prc-metric b{font-size:17px}.dsh-prc-metric span{color:var(--dsw-alias-label-secondary);font-size:12px}.dsh-prc-metric.warning b,.dsh-prc-host .warning{color:var(--dsw-alias-state-warn-primary)}.dsh-prc-metric.success b,.dsh-prc-host .success{color:var(--dsw-alias-state-success-primary)}.dsh-prc-host .error{color:var(--dsw-alias-state-error-primary)}.dsh-prc-host .muted{color:var(--dsw-alias-label-tertiary)}.dsh-prc-root{margin-left:auto;color:var(--dsw-alias-label-tertiary);font-size:11px}.dsh-prc-notice{flex:0 0 auto;padding:8px 24px;border-bottom:1px solid var(--dsw-alias-border-l1);font-size:12px}.dsh-prc-error{color:var(--dsw-alias-state-error-primary)}.dsh-prc-success{color:var(--dsw-alias-state-success-primary)}
      .dsh-prc-workspace{flex:1 1 auto;min-height:0;display:grid;grid-template-columns:120px minmax(0,1fr) 320px}.dsh-prc-filters{padding:12px 8px;border-right:1px solid var(--dsw-alias-border-l1)}.dsh-prc-filters button{display:flex;align-items:center;justify-content:space-between;width:100%;height:36px;padding:0 10px;border:0;border-radius:7px;background:transparent;color:var(--dsw-alias-label-secondary);cursor:pointer}.dsh-prc-filters button:hover{background:var(--dsw-alias-bg-layer-1)}.dsh-prc-filters button.active{background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary)}.dsh-prc-filters b{color:var(--dsw-alias-label-tertiary);font-size:11px}
      .dsh-prc-list{min-width:0;overflow:auto;border-right:1px solid var(--dsw-alias-border-l1)}.dsh-prc-columns,.dsh-prc-row{display:grid;grid-template-columns:minmax(150px,1.25fr) 70px 130px 70px 84px;gap:8px;align-items:center;padding:0 12px}.dsh-prc-columns{position:sticky;top:0;z-index:1;height:40px;background:var(--dsw-alias-bg-layer-1);border-bottom:1px solid var(--dsw-alias-border-l1);color:var(--dsw-alias-label-tertiary);font-size:11px}.dsh-prc-row{width:100%;min-height:62px;border:0;border-bottom:1px solid var(--dsw-alias-border-l1);background:transparent;color:var(--dsw-alias-label-secondary);text-align:left;cursor:pointer}.dsh-prc-row:hover{background:var(--dsw-alias-bg-layer-1)}.dsh-prc-row.active{box-shadow:inset 3px 0 var(--dsw-alias-button-primary-fill);background:var(--dsw-alias-bg-layer-2)}.dsh-prc-row strong{display:block;color:var(--dsw-alias-label-primary);font-size:12.5px}.dsh-prc-row small{display:block;margin-top:4px;color:var(--dsw-alias-label-tertiary);font-family:var(--dsw-font-mono);font-size:10.5px}
      .dsh-prc-detail{min-width:0;overflow:auto;padding:16px;background:var(--dsw-alias-bg-layer-1)}.dsh-prc-detail-head{padding-bottom:12px;border-bottom:1px solid var(--dsw-alias-border-l1)}.dsh-prc-detail-head h3{margin:0 0 4px;font-size:15px}.dsh-prc-flow{display:flex;align-items:flex-start;margin:16px 0}.dsh-prc-flow>span{width:42px;text-align:center;color:var(--dsw-alias-label-tertiary);font-size:9.5px}.dsh-prc-flow span b{display:grid;place-items:center;width:19px;height:19px;margin:0 auto 5px;border:1px solid var(--dsw-alias-border-l2);border-radius:50%}.dsh-prc-flow span.done b{border-color:var(--dsw-alias-state-success-primary);background:var(--dsw-alias-state-success-primary);color:var(--dsw-alias-bg-base)}.dsh-prc-flow>i{flex:1;height:1px;margin-top:9px;background:var(--dsw-alias-border-l2)}
      .dsh-prc-card{margin:10px 0;border:1px solid var(--dsw-alias-border-l1);border-radius:8px;background:var(--dsw-alias-bg-base);overflow:hidden}.dsh-prc-card>div{display:flex;justify-content:space-between;gap:10px;padding:9px 10px;border-bottom:1px solid var(--dsw-alias-border-l1);font-size:11.5px}.dsh-prc-card>div:last-child{border-bottom:0}.dsh-prc-card span{color:var(--dsw-alias-label-secondary)}.dsh-prc-card b{font-weight:500}.dsh-prc-card.files>strong,.dsh-prc-card.blockers>strong,.dsh-prc-card.explanation>strong{display:block;padding:9px 10px;border-bottom:1px solid var(--dsw-alias-border-l1);font-size:11.5px}.dsh-prc-card p{display:flex;gap:8px;margin:0;padding:8px 10px;border-bottom:1px solid var(--dsw-alias-border-l1);color:var(--dsw-alias-label-secondary);font-size:11px;word-break:break-all}.dsh-prc-card p:last-child{border-bottom:0}.dsh-prc-card p.reason{display:block;line-height:1.5;color:var(--dsw-alias-label-primary)}.dsh-prc-card code{color:var(--dsw-alias-label-tertiary)}.dsh-prc-card.blockers{border-color:var(--dsw-alias-state-error-primary)}.dsh-prc-card.blockers>strong{color:var(--dsw-alias-state-error-primary)}
      .dsh-prc-actions{display:grid;grid-template-columns:1fr;gap:8px;margin-top:12px}.dsh-prc-actions button.primary{border-color:transparent;background:var(--dsw-alias-button-primary-fill);color:var(--dsw-alias-label-on-color)}.dsh-prc-actions button.primary:hover{background:var(--dsw-alias-button-primary-hover);color:var(--dsw-alias-label-on-color)}.dsh-prc-empty{padding:40px 16px;text-align:center;color:var(--dsw-alias-label-tertiary);font-size:12px}
      [data-slot="main"]:has(> .dsh-prc-host)>[data-slot="main.conversation"]{display:none!important}@media(max-width:1050px){.dsh-prc-workspace{grid-template-columns:120px 1fr}.dsh-prc-detail{display:none}.dsh-prc-columns,.dsh-prc-row{grid-template-columns:minmax(180px,1fr) 90px 120px 90px}.dsh-prc-columns>:last-child,.dsh-prc-row>:last-child{display:none}}
    `

    return { inject: ['slots'], apply(ctx) {
      ctx.inject(['sessions', 'workspaces', 'uiWorkspace'], scope => scope.effect(() => {
        modelScope = scope
        return () => { if (modelScope === scope) modelScope = null }
      }, 'plugin release console: DSH analysis session'))
      ctx.effect(() => { const style = document.createElement('style'); style.textContent = css; document.head.appendChild(style); return () => style.remove() }, 'plugin release console: styles')
      ctx.slots.inject('shell.overlay', () => ctx.slots.register({ name: 'shell.overlay', id: tab }, Content))
      ctx.slots.inject('main', () => {
        const panel = ctx.slots.register({ key: tab, name: 'main' }, Seat)
        const entry = ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({ name: 'sidebar.panellist', id: tab, order: 13, label: '插件发布台' },
          ({ size = 16 }) => h('span', { 'aria-hidden': true, style: { fontSize: size, lineHeight: 1 } }, '◇')))
        return () => { entry(); panel() }
      })
    } }
  },
})
