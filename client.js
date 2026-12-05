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
    const errorLabels = {
      'state-changed': '仓库状态已经变化，请刷新后重试。', 'invalid-identity': '仓库级 GitHub 身份不符合要求。',
      'behind-remote': '当前分支落后远端，不能提交。', 'push-failed': '提交已创建，但推送失败。',
      'plugin-check-failed': '插件自查未通过。', 'dirty-worktree': '发版前工作区必须干净。',
      'remote-not-synced': '发版前必须与远端完全同步。', 'confirmation-required': '请输入正确的发版确认文字。',
      'no-unreleased-changes': '最新 tag 之后没有可发布的提交。',
      'release-create-failed': 'tag 已推送，但创建 Release 失败。', 'release-unconfirmed': 'Release 已创建，但回读校验未通过。',
    }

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

    async function analyzeInDsh(repo) {
      if (!modelScope) throw new Error('DSH 会话服务尚未就绪，请稍后重试。')
      const workspace = await modelScope.workspaces.initializeDefault()
      const sessionId = await modelScope.sessions.create({ workspaceId: workspace.workspaceId })
      const commits = repo.sinceTag.length ? repo.sinceTag.map((subject, index) => `${index + 1}. ${subject}`).join('\n') : '无'
      const prompt = [
        `分析 DSH 插件 ${repo.name} 从 ${repo.tag || '首次发布'} 到当前 HEAD 的未发布改动。`,
        '只依据下面的提交标题和文件统计，不要猜测未提供的代码细节。',
        '请用中文简洁输出三段：改了什么、是否值得现在发版、建议及理由。',
        '', '提交标题：', commits, '', '文件变更统计：', repo.releaseDiff || '未读取到文件变更统计',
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
      const [busy, setBusy] = useState(false)
      const [analysisBusy, setAnalysisBusy] = useState(false)
      const [notice, setNotice] = useState(null)
      const [commitOpen, setCommitOpen] = useState(false)
      const [releaseOpen, setReleaseOpen] = useState(false)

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

      async function perform(input, success) {
        setBusy(true); setNotice(null)
        try { await api(input); setCommitOpen(false); setReleaseOpen(false); setNotice({ tone: 'success', text: success }); await refresh(input.name) }
        catch (error) { setNotice({ tone: 'error', text: errorLabels[error.code] || error.message }) }
        finally { setBusy(false) }
      }

      async function performAnalysis(repo) {
        setAnalysisBusy(true); setNotice(null)
        try { await analyzeInDsh(repo) }
        catch (error) { setNotice({ tone: 'error', text: error.message }) }
        finally { setAnalysisBusy(false) }
      }

      return h(React.Fragment, null,
        h('header', { className: 'dsh-prc-head' },
          h('div', null, h('h2', null, '插件发布台'), h('p', null, '本地插件的提交与发版状态')),
          h('button', { className: 'dsh-prc-button', disabled: loading || busy, onClick: () => refresh() }, loading ? '扫描中…' : '刷新状态')),
        h('div', { className: 'dsh-prc-summary' },
          h(Metric, { value: counts.all, label: '个插件' }), h(Metric, { value: counts.dirty, label: '有未提交改动', tone: counts.dirty ? 'warning' : '' }),
          h(Metric, { value: state.repositories.filter(item => item.sinceTag.length).length, label: '有未发布提交' }),
          h(Metric, { value: counts.release, label: '建议立即发版', tone: counts.release ? 'warning' : 'success' }),
          h('span', { className: 'dsh-prc-root' }, state.owner ? `GitHub owner · ${state.owner}` : '')),
        notice && h('div', { className: `dsh-prc-notice dsh-prc-${notice.tone}` }, notice.text),
        h('div', { className: 'dsh-prc-workspace' },
          h('nav', { className: 'dsh-prc-filters', 'aria-label': '插件状态筛选' },
            [['all', '全部'], ['dirty', '有改动'], ['ahead', '待推送'], ['release', '待发版'], ['blocked', '异常']].map(([key, text]) =>
              h('button', { key, className: filter === key ? 'active' : '', onClick: () => setFilter(key) }, h('span', null, text), h('b', null, counts[key])))),
          h('section', { className: 'dsh-prc-list' },
            h('div', { className: 'dsh-prc-columns' }, h('span', null, '插件'), h('span', null, '工作区'), h('span', null, '未发布变更'), h('span', null, '远端'), h('span', null, '建议')),
            visible.length ? visible.map(repo => h(RepositoryRow, { key: repo.name, repo, active: selected?.name === repo.name, onClick: () => setSelected(repo) }))
              : h('div', { className: 'dsh-prc-empty' }, loading ? '正在扫描插件…' : '当前筛选下没有插件')),
          h('aside', { className: 'dsh-prc-detail' }, selected ? h(Detail, { repo: details || selected, loading: !details, busy, analysisBusy,
            onAnalyze: () => performAnalysis(details || selected), onCommit: () => setCommitOpen(true), onRelease: () => setReleaseOpen(true) }) : h('div', { className: 'dsh-prc-empty' }, '没有可显示的插件'))),
        commitOpen && details && h(CommitDialog, { repo: details, busy, onClose: () => setCommitOpen(false), onSubmit: input => perform(input, '提交并推送完成') }),
        releaseOpen && details && h(ReleaseDialog, { repo: details, busy, onClose: () => setReleaseOpen(false), onSubmit: input => perform(input, '版本已发布并完成回读校验') }))
    }

    function Metric({ value, label, tone = '' }) { return h('div', { className: `dsh-prc-metric ${tone}` }, h('b', null, value), h('span', null, label)) }
    function RepositoryRow({ repo, active, onClick }) {
      const state = advice(repo)
      return h('button', { className: `dsh-prc-row ${active ? 'active' : ''}`, onClick },
        h('span', null, h('strong', null, repo.name), h('small', null, `v${repo.version} · ${repo.branch}`)),
        h('span', { className: repo.dirty ? 'warning' : 'muted' }, repo.dirty ? `未提交 ${repo.dirty}` : '干净'),
        h('span', null, repo.sinceTag.length ? `发布后 ${repo.sinceTag.length} 次提交` : '无新提交'),
        h('span', { className: repo.ahead || repo.behind ? 'warning' : 'success' }, repo.ahead == null ? '无上游' : repo.ahead || repo.behind ? `↑${repo.ahead} ↓${repo.behind}` : '已同步'),
        h('span', { className: state.tone }, state.text))
    }

    function Detail({ repo, loading, busy, analysisBusy, onAnalyze, onCommit, onRelease }) {
      const stages = [['工作区', !repo.dirty], ['提交', !repo.dirty], ['远端', repo.ahead === 0 && repo.behind === 0], ['Tag', Boolean(repo.tag)], ['Release', Boolean(repo.release)]]
      return h(React.Fragment, null,
        h('div', { className: 'dsh-prc-detail-head' }, h('div', null, h('h3', null, repo.name), h('p', null, `v${repo.version} · ${repo.branch}`))),
        h('div', { className: 'dsh-prc-flow' }, stages.map(([text, done], index) => h(React.Fragment, { key: text }, index > 0 && h('i', null), h('span', { className: done ? 'done' : '' }, h('b', null, done ? '✓' : ''), text)))),
        repo.blockers?.length ? h('div', { className: 'dsh-prc-card blockers' }, h('strong', null, '阻塞'), repo.blockers.map(item => h('p', { key: item }, item))) : null,
        h('div', { className: 'dsh-prc-card' },
          h('div', null, h('span', null, '工作区'), h('b', { className: repo.dirty ? 'warning' : 'success' }, repo.dirty ? `${repo.dirty} 个改动` : '干净')),
          h('div', null, h('span', null, '最新 tag'), h('b', null, repo.tag || '无')),
          h('div', null, h('span', null, '上次发布后的提交'), h('b', null, `${repo.sinceTag?.length || 0} 次`)),
          h('div', null, h('span', null, '远端'), h('b', null, repo.ahead == null ? '未设置上游' : `领先 ${repo.ahead} / 落后 ${repo.behind}`))),
        h('div', { className: 'dsh-prc-card explanation' }, h('strong', null, '改动与建议'),
          repo.sinceTag?.length ? repo.sinceTag.slice(0, 4).map(subject => h('p', { key: subject }, subject)) : h('p', null, '上次发布后没有新提交。'),
          h('p', { className: 'reason' }, adviceReason(repo))),
        repo.files?.length ? h('div', { className: 'dsh-prc-card files' }, h('strong', null, `改动文件（${repo.files.length}）`), repo.files.slice(0, 8).map(file => h('p', { key: file.path }, h('code', null, file.code), file.path))) : null,
        h('div', { className: 'dsh-prc-actions' },
          h('button', { className: 'analyze', disabled: busy || loading || analysisBusy || !repo.sinceTag?.length, onClick: onAnalyze }, analysisBusy ? '正在创建分析会话…' : '在 DSH 会话中分析'),
          h('button', { className: 'primary', disabled: busy || loading || !repo.dirty, onClick: onCommit }, '提交并推送'),
          h('button', { disabled: busy || loading || repo.dirty || repo.ahead !== 0 || repo.behind !== 0 || !repo.sinceTag?.length, onClick: onRelease }, '准备发版')))
    }

    function Dialog({ title, children, busy, onClose }) {
      useEffect(() => { const close = event => { if (event.key === 'Escape' && !busy) onClose() }; addEventListener('keydown', close); return () => removeEventListener('keydown', close) }, [busy, onClose])
      return h('div', { className: 'dsh-prc-modal', role: 'presentation', onMouseDown: event => { if (event.target === event.currentTarget && !busy) onClose() } },
        h('div', { className: 'dsh-prc-dialog', role: 'dialog', 'aria-modal': true, 'aria-label': title }, h('h3', null, title), children))
    }

    function CommitDialog({ repo, busy, onClose, onSubmit }) {
      const [files, setFiles] = useState(() => repo.files.map(file => file.path))
      const [message, setMessage] = useState('')
      const valid = /^(feat|fix|perf|refactor|docs|test|build|ci|chore|style)(\([^)]+\))?!?: .{3,100}$/.test(message.trim())
      return h(Dialog, { title: '提交并推送', busy, onClose },
        h('p', { className: 'dsh-prc-hint' }, '只会暂存勾选文件；提交前重新校验状态、身份、自查与 staged diff。'),
        h('div', { className: 'dsh-prc-file-picker' }, repo.files.map(file => h('label', { key: file.path },
          h('input', { type: 'checkbox', checked: files.includes(file.path), onChange: event => setFiles(value => event.target.checked ? [...value, file.path] : value.filter(item => item !== file.path)) }),
          h('code', null, file.code), h('span', null, file.path)))),
        h('label', { className: 'dsh-prc-field' }, h('span', null, '提交信息'), h('input', { value: message, onChange: event => setMessage(event.target.value), placeholder: 'feat: add release console' })),
        h('div', { className: 'dsh-prc-dialog-actions' }, h('button', { disabled: busy, onClick: onClose }, '取消'),
          h('button', { className: 'primary', disabled: busy || !files.length || !valid, onClick: () => onSubmit({ action: 'commit-push', name: repo.name, revision: repo.revision, files, message }) }, busy ? '执行中…' : '确认提交并推送')))
    }

    function ReleaseDialog({ repo, busy, onClose, onSubmit }) {
      const [version, setVersion] = useState(repo.nextVersion)
      const [confirmation, setConfirmation] = useState('')
      const phrase = `发布 ${version}`
      return h(Dialog, { title: '准备发版', busy, onClose },
        h('p', { className: 'dsh-prc-hint' }, '发版将依次提交版本、推送、创建 tag、打包固定名资产、创建 Release 并回读。任一步失败都会停止。'),
        h('ol', { className: 'dsh-prc-release-steps' }, h('li', null, '插件自查、身份与远端校验'), h('li', null, '提交 package.json 版本并推送'), h('li', null, '创建并推送新 tag'), h('li', null, '创建含固定名 .tgz 的 GitHub Release'), h('li', null, '回读 tag、Release 与资产')),
        h('label', { className: 'dsh-prc-field' }, h('span', null, '版本'), h('input', { value: version, onChange: event => setVersion(event.target.value) })),
        h('label', { className: 'dsh-prc-field' }, h('span', null, `输入“${phrase}”确认`), h('input', { value: confirmation, onChange: event => setConfirmation(event.target.value) })),
        h('div', { className: 'dsh-prc-dialog-actions' }, h('button', { disabled: busy, onClick: onClose }, '取消'),
          h('button', { className: 'primary danger', disabled: busy || version !== repo.nextVersion || confirmation !== phrase, onClick: () => onSubmit({ action: 'release', name: repo.name, revision: repo.revision, version, confirmation }) }, busy ? '发布中…' : '确认发版')))
    }

    const css = `
      .dsh-prc-host{display:flex;flex-direction:column;box-sizing:border-box;height:100%;min-height:0;background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);font-family:var(--dsw-font-family)}
      .dsh-prc-host button,.dsh-prc-host input{font:inherit}.dsh-prc-head{height:76px;flex:0 0 auto;display:flex;align-items:center;justify-content:space-between;padding:0 24px;border-bottom:1px solid var(--dsw-alias-border-l1)}.dsh-prc-head h2{margin:0 0 4px;font-size:20px}.dsh-prc-head p,.dsh-prc-detail-head p{margin:0;color:var(--dsw-alias-label-tertiary);font-size:12px}
      .dsh-prc-button,.dsh-prc-actions button,.dsh-prc-dialog button{height:32px;padding:0 12px;border:1px solid var(--dsw-alias-border-l2);border-radius:7px;background:transparent;color:var(--dsw-alias-label-secondary);cursor:pointer}.dsh-prc-button:hover,.dsh-prc-actions button:hover,.dsh-prc-dialog button:hover{background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary)}.dsh-prc-host button:disabled{opacity:.45;cursor:not-allowed}
      .dsh-prc-summary{height:52px;flex:0 0 auto;display:flex;align-items:center;gap:24px;padding:0 24px;border-bottom:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-1)}.dsh-prc-metric{display:flex;align-items:baseline;gap:7px}.dsh-prc-metric b{font-size:17px}.dsh-prc-metric span{color:var(--dsw-alias-label-secondary);font-size:12px}.dsh-prc-metric.warning b,.dsh-prc-host .warning{color:var(--dsw-alias-state-warn-primary)}.dsh-prc-metric.success b,.dsh-prc-host .success{color:var(--dsw-alias-state-success-primary)}.dsh-prc-host .error{color:var(--dsw-alias-state-error-primary)}.dsh-prc-host .muted{color:var(--dsw-alias-label-tertiary)}.dsh-prc-root{margin-left:auto;color:var(--dsw-alias-label-tertiary);font-size:11px}.dsh-prc-notice{flex:0 0 auto;padding:8px 24px;border-bottom:1px solid var(--dsw-alias-border-l1);font-size:12px}.dsh-prc-error{color:var(--dsw-alias-state-error-primary)}.dsh-prc-success{color:var(--dsw-alias-state-success-primary)}
      .dsh-prc-workspace{flex:1 1 auto;min-height:0;display:grid;grid-template-columns:120px minmax(0,1fr) 320px}.dsh-prc-filters{padding:12px 8px;border-right:1px solid var(--dsw-alias-border-l1)}.dsh-prc-filters button{display:flex;align-items:center;justify-content:space-between;width:100%;height:36px;padding:0 10px;border:0;border-radius:7px;background:transparent;color:var(--dsw-alias-label-secondary);cursor:pointer}.dsh-prc-filters button:hover{background:var(--dsw-alias-bg-layer-1)}.dsh-prc-filters button.active{background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary)}.dsh-prc-filters b{color:var(--dsw-alias-label-tertiary);font-size:11px}
      .dsh-prc-list{min-width:0;overflow:auto;border-right:1px solid var(--dsw-alias-border-l1)}.dsh-prc-columns,.dsh-prc-row{display:grid;grid-template-columns:minmax(150px,1.25fr) 70px 130px 70px 84px;gap:8px;align-items:center;padding:0 12px}.dsh-prc-columns{position:sticky;top:0;z-index:1;height:40px;background:var(--dsw-alias-bg-layer-1);border-bottom:1px solid var(--dsw-alias-border-l1);color:var(--dsw-alias-label-tertiary);font-size:11px}.dsh-prc-row{width:100%;min-height:62px;border:0;border-bottom:1px solid var(--dsw-alias-border-l1);background:transparent;color:var(--dsw-alias-label-secondary);text-align:left;cursor:pointer}.dsh-prc-row:hover{background:var(--dsw-alias-bg-layer-1)}.dsh-prc-row.active{box-shadow:inset 3px 0 var(--dsw-alias-button-primary-fill);background:var(--dsw-alias-bg-layer-2)}.dsh-prc-row strong{display:block;color:var(--dsw-alias-label-primary);font-size:12.5px}.dsh-prc-row small{display:block;margin-top:4px;color:var(--dsw-alias-label-tertiary);font-family:var(--dsw-font-mono);font-size:10.5px}
      .dsh-prc-detail{min-width:0;overflow:auto;padding:16px;background:var(--dsw-alias-bg-layer-1)}.dsh-prc-detail-head{padding-bottom:12px;border-bottom:1px solid var(--dsw-alias-border-l1)}.dsh-prc-detail-head h3{margin:0 0 4px;font-size:15px}.dsh-prc-flow{display:flex;align-items:flex-start;margin:16px 0}.dsh-prc-flow>span{width:42px;text-align:center;color:var(--dsw-alias-label-tertiary);font-size:9.5px}.dsh-prc-flow span b{display:grid;place-items:center;width:19px;height:19px;margin:0 auto 5px;border:1px solid var(--dsw-alias-border-l2);border-radius:50%}.dsh-prc-flow span.done b{border-color:var(--dsw-alias-state-success-primary);background:var(--dsw-alias-state-success-primary);color:var(--dsw-alias-bg-base)}.dsh-prc-flow>i{flex:1;height:1px;margin-top:9px;background:var(--dsw-alias-border-l2)}
      .dsh-prc-card{margin:10px 0;border:1px solid var(--dsw-alias-border-l1);border-radius:8px;background:var(--dsw-alias-bg-base);overflow:hidden}.dsh-prc-card>div{display:flex;justify-content:space-between;gap:10px;padding:9px 10px;border-bottom:1px solid var(--dsw-alias-border-l1);font-size:11.5px}.dsh-prc-card>div:last-child{border-bottom:0}.dsh-prc-card span{color:var(--dsw-alias-label-secondary)}.dsh-prc-card b{font-weight:500}.dsh-prc-card.files>strong,.dsh-prc-card.blockers>strong,.dsh-prc-card.explanation>strong{display:block;padding:9px 10px;border-bottom:1px solid var(--dsw-alias-border-l1);font-size:11.5px}.dsh-prc-card p{display:flex;gap:8px;margin:0;padding:8px 10px;border-bottom:1px solid var(--dsw-alias-border-l1);color:var(--dsw-alias-label-secondary);font-size:11px;word-break:break-all}.dsh-prc-card p:last-child{border-bottom:0}.dsh-prc-card p.reason{display:block;line-height:1.5;color:var(--dsw-alias-label-primary)}.dsh-prc-card code{color:var(--dsw-alias-label-tertiary)}.dsh-prc-card.blockers{border-color:var(--dsw-alias-state-error-primary)}.dsh-prc-card.blockers>strong{color:var(--dsw-alias-state-error-primary)}
      .dsh-prc-actions{display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-top:12px}.dsh-prc-actions button.analyze{grid-column:1/-1}.dsh-prc-actions button.primary,.dsh-prc-dialog button.primary{border-color:transparent;background:var(--dsw-alias-button-primary-fill);color:var(--dsw-alias-label-on-color)}.dsh-prc-actions button.primary:hover,.dsh-prc-dialog button.primary:hover{background:var(--dsw-alias-button-primary-hover);color:var(--dsw-alias-label-on-color)}.dsh-prc-empty{padding:40px 16px;text-align:center;color:var(--dsw-alias-label-tertiary);font-size:12px}
      .dsh-prc-modal{position:fixed;inset:0;z-index:1000;display:grid;place-items:center;background:var(--dsw-alias-bg-mask-2)}.dsh-prc-dialog{width:min(560px,calc(100vw - 40px));max-height:min(680px,calc(100vh - 40px));overflow:auto;padding:18px;border:1px solid var(--dsw-alias-border-l2);border-radius:10px;background:var(--dsw-alias-bg-layer-1);box-shadow:var(--dsw-shadow-lv2)}.dsh-prc-dialog h3{margin:0 0 8px;font-size:16px}.dsh-prc-hint{margin:0 0 14px;color:var(--dsw-alias-label-secondary);font-size:12px;line-height:1.55}.dsh-prc-file-picker{max-height:240px;overflow:auto;border:1px solid var(--dsw-alias-border-l1);border-radius:7px}.dsh-prc-file-picker label{display:flex;align-items:center;gap:8px;padding:8px 10px;border-bottom:1px solid var(--dsw-alias-border-l1);font-size:11.5px}.dsh-prc-file-picker label:last-child{border-bottom:0}.dsh-prc-file-picker input{accent-color:var(--dsw-alias-button-primary-fill)}.dsh-prc-field{display:flex;flex-direction:column;gap:6px;margin-top:13px;color:var(--dsw-alias-label-secondary);font-size:11.5px}.dsh-prc-field input{height:34px;padding:0 9px;border:1px solid var(--dsw-alias-border-l2);border-radius:7px;background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);outline:none}.dsh-prc-field input:focus{border-color:var(--dsw-alias-border-l3)}.dsh-prc-dialog-actions{display:flex;justify-content:flex-end;gap:8px;margin-top:16px}.dsh-prc-release-steps{padding-left:24px;color:var(--dsw-alias-label-secondary);font-size:12px;line-height:1.8}.dsh-prc-dialog button.danger{background:var(--dsw-alias-state-error-primary)}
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
