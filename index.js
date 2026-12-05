import { execFile } from 'node:child_process'
import { mkdir, readFile, readdir, rename, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { promisify } from 'node:util'

export const name = 'dsh-plugin-release-console'
export const inject = ['webServer', 'connection']

const runFile = promisify(execFile)
const route = '/dsh-plugin-release-console/api'
const ownerOverride = process.env.DSH_PLUGIN_RELEASE_OWNER?.trim() || ''
const emailOverride = process.env.DSH_PLUGIN_RELEASE_EMAIL?.trim() || ''
const root = resolve(process.env.DSH_PLUGIN_ROOT?.trim() || join(homedir(), 'Documents', 'deepseek-harness', 'plugins'))
const stateDir = resolve(process.env.DSH_PLUGIN_RELEASE_CONSOLE_DIR?.trim() || join(homedir(), '.dsh', 'plugin-release-console'))
const stateFile = join(stateDir, 'state.json')
let stateWrite = Promise.resolve()
const releaseTypes = new Set(['feat', 'fix', 'perf', 'refactor'])
const deferredTypes = new Set(['chore', 'docs', 'test', 'style', 'build', 'ci'])

function fail(code, detail) {
  const error = new Error(detail || code)
  error.code = code
  throw error
}

async function command(cwd, file, args, options = {}) {
  const { trim = true, ...execOptions } = options
  try {
    const result = await runFile(file, args, { cwd, encoding: 'utf8', maxBuffer: 4 * 1024 * 1024, ...execOptions })
    return trim ? result.stdout.trim() : result.stdout
  } catch (error) {
    error.detail = String(error.stderr || error.stdout || error.message).trim().slice(0, 1200)
    throw error
  }
}

async function optional(cwd, file, args) {
  try { return await command(cwd, file, args) } catch { return '' }
}

function parseRemote(remote) {
  const match = /github\.com[/:]([^/]+)\/([^/]+?)(?:\.git)?$/.exec(remote)
  return match ? { owner: match[1], repo: match[2] } : null
}

async function resolveOwner() {
  if (ownerOverride) return ownerOverride
  const login = await optional(root, 'gh', ['auth', 'status', '--json', 'hosts', '--jq', '.hosts."github.com"[] | select(.active == true) | .login'])
  return /^[a-zA-Z0-9-]{1,39}$/.test(login) ? login : ''
}

function validNoreply(email, expectedOwner) {
  if (!email || !expectedOwner) return false
  if (emailOverride) return email.toLowerCase() === emailOverride.toLowerCase()
  const escaped = expectedOwner.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return new RegExp(`^(?:\\d+\\+)?${escaped}@users\\.noreply\\.github\\.com$`, 'i').test(email)
}

async function gitIdentity(cwd, expectedOwner) {
  const localName = await optional(cwd, 'git', ['config', '--local', '--get', 'user.name'])
  const localEmail = await optional(cwd, 'git', ['config', '--local', '--get', 'user.email'])
  const effectiveName = await optional(cwd, 'git', ['config', '--get', 'user.name'])
  const effectiveEmail = await optional(cwd, 'git', ['config', '--get', 'user.email'])
  const status = !expectedOwner ? 'unknown' : !localName || !localEmail ? 'missing-local'
    : localName.toLowerCase() !== expectedOwner.toLowerCase() || !validNoreply(localEmail, expectedOwner) ? 'mismatch' : 'ok'
  return {
    status, localName, localEmail, effectiveName, effectiveEmail, expectedOwner,
    expectedEmail: emailOverride || `${expectedOwner || '<owner>'}@users.noreply.github.com`,
  }
}

function semver(value) {
  const match = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(value || '')
  return match ? match.slice(1).map(Number) : null
}

function commitType(subject) {
  return /^([a-z]+)(?:\([^)]*\))?!?:/.exec(subject)?.[1] || 'other'
}

function revisionOf(parts) {
  return Buffer.from(parts.join('\0')).toString('base64url')
}

async function statusFiles(cwd) {
  const output = await command(cwd, 'git', ['status', '--porcelain=v1', '-z', '--untracked-files=all'], { trim: false })
  if (!output) return []
  const entries = output.split('\0').filter(Boolean)
  const files = []
  for (let index = 0; index < entries.length; index += 1) {
    const entry = entries[index]
    const code = entry.slice(0, 2)
    let path = entry.slice(3)
    if (code[0] === 'R' || code[0] === 'C') path = entries[++index] || path
    files.push({ path, code, staged: code[0] !== ' ' && code[0] !== '?' })
  }
  return files
}

async function auditRepository(cwd, packageJson, targetOwner, { includeRelease = false } = {}) {
  const remote = await optional(cwd, 'git', ['remote', 'get-url', 'origin'])
  const parsedRemote = parseRemote(remote)
  if (remote && !parsedRemote) return null
  if (parsedRemote && targetOwner && parsedRemote.owner.toLowerCase() !== targetOwner.toLowerCase()) return null
  const identity = await gitIdentity(cwd, parsedRemote?.owner || targetOwner)
  const branch = await optional(cwd, 'git', ['branch', '--show-current']) || '(detached)'
  const head = await command(cwd, 'git', ['rev-parse', 'HEAD'])
  const files = await statusFiles(cwd)
  const tag = (await optional(cwd, 'git', ['tag', '--merged', 'HEAD', '--sort=-v:refname'])).split('\n').find(item => semver(item)) || ''
  const tagSha = tag ? await optional(cwd, 'git', ['rev-list', '-n', '1', tag]) : ''
  const subjects = tag ? (await optional(cwd, 'git', ['log', '--format=%s', `${tag}..HEAD`])).split('\n').filter(Boolean) : []
  const releaseDiff = tag ? await optional(cwd, 'git', ['diff', '--stat', `${tag}..HEAD`]) : ''
  const types = subjects.map(commitType)
  let ahead = null
  let behind = null
  if (await optional(cwd, 'git', ['rev-parse', '--abbrev-ref', '@{u}'])) {
    const counts = (await optional(cwd, 'git', ['rev-list', '--left-right', '--count', '@{u}...HEAD'])).split(/\s+/).map(Number)
    behind = Number.isFinite(counts[0]) ? counts[0] : null
    ahead = Number.isFinite(counts[1]) ? counts[1] : null
  }
  let release = null
  if (parsedRemote && includeRelease) {
    try { release = JSON.parse(await command(cwd, 'gh', ['release', 'view', '--json', 'tagName,isDraft,isPrerelease,assets,url'])) } catch { /* optional */ }
  }
  const assetName = parsedRemote ? `${parsedRemote.repo}.tgz` : null
  const blockers = []
  if (!parsedRemote) blockers.push('尚未配置 GitHub origin')
  if (identity.status === 'unknown') blockers.push('无法确定 GitHub owner，不能验证 Git 身份')
  if (identity.status === 'missing-local') blockers.push(`未设置仓库级 Git 身份（当前生效：${identity.effectiveName || '未设置'} <${identity.effectiveEmail || '未设置'}>）`)
  if (identity.status === 'mismatch') blockers.push(`仓库级 Git 身份不匹配（当前：${identity.localName} <${identity.localEmail}>；预期 owner：${identity.expectedOwner}）`)
  if (!tag) blockers.push('尚无版本 tag')
  if (tag && tag.replace(/^v/, '') !== packageJson.version) blockers.push('package.json 与最新 tag 版本不一致')
  if (behind > 0) blockers.push(`落后远端 ${behind} 个提交`)
  if (ahead > 0 && behind > 0) blockers.push('分支已与远端分叉')
  if (release && !release.assets?.some(asset => asset.name === assetName)) blockers.push('Latest Release 缺少固定名安装包')
  const suggestion = blockers.length ? 'blocked' : types.some(type => releaseTypes.has(type)) ? 'release'
    : subjects.length && types.every(type => deferredTypes.has(type)) ? 'defer' : 'none'
  return {
    name: packageJson.name, version: packageJson.version, branch, head, remote,
    repo: parsedRemote ? `${parsedRemote.owner}/${parsedRemote.repo}` : null, files, dirty: files.length,
    tag, tagSha, sinceTag: subjects, releaseDiff, types, ahead, behind, release, identity, blockers, suggestion,
    revision: revisionOf([head, JSON.stringify(files), String(ahead), String(behind), tag, packageJson.version]),
  }
}

async function readState() {
  try {
    const value = JSON.parse(await readFile(stateFile, 'utf8'))
    return value && typeof value.bindings === 'object' && value.bindings ? { bindings: value.bindings } : { bindings: {} }
  } catch (error) {
    if (error.code === 'ENOENT') return { bindings: {} }
    throw error
  }
}

function writeState(value) {
  const task = stateWrite.catch(() => undefined).then(async () => {
    await mkdir(stateDir, { recursive: true })
    const temp = `${stateFile}.${process.pid}.tmp`
    await writeFile(temp, `${JSON.stringify(value, null, 2)}\n`, 'utf8')
    await rename(temp, stateFile)
  })
  stateWrite = task
  return task
}

async function listRepositories(targetOwner) {
  const state = await readState()
  const entries = await readdir(root, { withFileTypes: true })
  const values = await Promise.all(entries.filter(entry => entry.isDirectory()).map(async entry => {
    const cwd = join(root, entry.name)
    try {
      const packageJson = JSON.parse(await readFile(join(cwd, 'package.json'), 'utf8'))
      if (!packageJson?.dsh?.bundle || !packageJson.name || !packageJson.version) return null
      await command(cwd, 'git', ['rev-parse', '--show-toplevel'])
      return await auditRepository(cwd, packageJson, targetOwner)
    } catch { return null }
  }))
  return values.filter(Boolean).map(value => ({ ...value, sessionId: state.bindings[value.name] || null }))
    .sort((a, b) => a.name.localeCompare(b.name))
}

async function repository(name, options) {
  if (!/^dsh-[a-z0-9-]+$/.test(name)) fail('invalid-repository')
  const cwd = resolve(root, name)
  if (dirname(cwd) !== root) fail('invalid-repository')
  const packageJson = JSON.parse(await readFile(join(cwd, 'package.json'), 'utf8'))
  const value = await auditRepository(cwd, packageJson, await resolveOwner(), options)
  if (!value || value.name !== name) fail('invalid-repository')
  return { cwd, packageJson, value }
}

async function details(name) {
  const { cwd, value } = await repository(name, { includeRelease: true })
  const state = await readState()
  const diff = value.files.length ? await optional(cwd, 'git', ['diff', '--stat', 'HEAD', '--', ...value.files.map(item => item.path)]) : ''
  const patches = {}
  for (const file of value.files.slice(0, 30)) patches[file.path] = (await optional(cwd, 'git', ['diff', '--', file.path])).slice(0, 80_000)
  return { ...value, sessionId: state.bindings[name] || null, diff, patches }
}

async function bindSession(name, sessionId) {
  await repository(name)
  if (typeof sessionId !== 'string' || !/^[a-zA-Z0-9_-]{8,200}$/.test(sessionId)) fail('invalid-session')
  const state = await readState()
  const next = { bindings: { ...state.bindings, [name]: sessionId } }
  await writeState(next)
  return { name, sessionId }
}

function send(res, status, value) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
  res.end(JSON.stringify(value))
}

async function body(req) {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > 256 * 1024) fail('body-too-large')
    chunks.push(chunk)
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')) } catch { fail('invalid-json') }
}

export function apply(ctx) {
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact', path: route,
    async handler(req, res) {
      const admission = ctx.connection.admit(req)
      if (admission.peer?.principal.kind !== 'owner' || req.headers['x-dsh-plugin-release-console'] !== '1') {
        send(res, 403, { error: 'forbidden' }); return
      }
      try {
        if (req.method === 'GET') {
          const owner = await resolveOwner()
          send(res, 200, { root: basename(root), owner: owner || null, repositories: await listRepositories(owner) })
          return
        }
        if (req.method !== 'POST') { send(res, 405, { error: 'method-not-allowed' }); return }
        const input = await body(req)
        if (input.action === 'details') { send(res, 200, await details(input.name)); return }
        if (input.action === 'bind-session') { send(res, 200, await bindSession(input.name, input.sessionId)); return }
        send(res, 400, { error: 'invalid-action' })
      } catch (error) {
        if (!res.destroyed) send(res, 400, { error: error.code || 'failed', detail: error.detail || error.message })
      }
    },
  }), 'plugin release console: authenticated API')
}
