import { execFile } from 'node:child_process'
import { mkdtemp, readFile, readdir, rename, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { promisify } from 'node:util'

export const name = 'dsh-plugin-release-console'
export const inject = ['webServer', 'connection']

const runFile = promisify(execFile)
const route = '/dsh-plugin-release-console/api'
const owner = process.env.DSH_PLUGIN_RELEASE_OWNER?.trim() || '16bh'
const root = resolve(process.env.DSH_PLUGIN_ROOT?.trim() || join(homedir(), 'Documents', 'deepseek-harness', 'plugins'))
const writeQueues = new Map()
const releaseTypes = new Set(['feat', 'fix', 'perf', 'refactor'])
const deferredTypes = new Set(['chore', 'docs', 'test', 'style', 'build', 'ci'])

function fail(code, detail) {
  const error = new Error(detail || code)
  error.code = code
  throw error
}

async function command(cwd, file, args, options = {}) {
  try {
    const result = await runFile(file, args, { cwd, encoding: 'utf8', maxBuffer: 4 * 1024 * 1024, ...options })
    return result.stdout.trim()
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

function semver(value) {
  const match = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(value || '')
  return match ? match.slice(1).map(Number) : null
}

function nextPatch(version) {
  const parsed = semver(version)
  if (!parsed) fail('invalid-version')
  return `${parsed[0]}.${parsed[1]}.${parsed[2] + 1}`
}

function commitType(subject) {
  return /^([a-z]+)(?:\([^)]*\))?!?:/.exec(subject)?.[1] || 'other'
}

function revisionOf(parts) {
  return Buffer.from(parts.join('\0')).toString('base64url')
}

async function statusFiles(cwd) {
  const output = await command(cwd, 'git', ['status', '--porcelain=v1', '-z', '--untracked-files=all'])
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

async function auditRepository(cwd, packageJson) {
  const remote = await optional(cwd, 'git', ['remote', 'get-url', 'origin'])
  const parsedRemote = parseRemote(remote)
  if (!parsedRemote || parsedRemote.owner.toLowerCase() !== owner.toLowerCase()) return null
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
  try { release = JSON.parse(await command(cwd, 'gh', ['release', 'view', '--json', 'tagName,isDraft,isPrerelease,assets,url'])) } catch { /* optional */ }
  const assetName = `${parsedRemote.repo}.tgz`
  const blockers = []
  if (!tag) blockers.push('尚无版本 tag')
  if (tag && tag.replace(/^v/, '') !== packageJson.version) blockers.push('package.json 与最新 tag 版本不一致')
  if (behind > 0) blockers.push(`落后远端 ${behind} 个提交`)
  if (ahead > 0 && behind > 0) blockers.push('分支已与远端分叉')
  if (release && !release.assets?.some(asset => asset.name === assetName)) blockers.push('Latest Release 缺少固定名安装包')
  const suggestion = blockers.length ? 'blocked' : types.some(type => releaseTypes.has(type)) ? 'release'
    : subjects.length && types.every(type => deferredTypes.has(type)) ? 'defer' : 'none'
  return {
    name: packageJson.name, version: packageJson.version, branch, head, remote,
    repo: `${parsedRemote.owner}/${parsedRemote.repo}`, files, dirty: files.length,
    tag, tagSha, sinceTag: subjects, releaseDiff, types, ahead, behind, release, blockers, suggestion,
    nextVersion: nextPatch(packageJson.version),
    revision: revisionOf([head, JSON.stringify(files), String(ahead), String(behind), tag, packageJson.version]),
  }
}

async function listRepositories() {
  const entries = await readdir(root, { withFileTypes: true })
  const values = await Promise.all(entries.filter(entry => entry.isDirectory()).map(async entry => {
    const cwd = join(root, entry.name)
    try {
      const packageJson = JSON.parse(await readFile(join(cwd, 'package.json'), 'utf8'))
      if (!packageJson?.dsh?.bundle || !packageJson.name || !packageJson.version) return null
      await command(cwd, 'git', ['rev-parse', '--show-toplevel'])
      return await auditRepository(cwd, packageJson)
    } catch { return null }
  }))
  return values.filter(Boolean).sort((a, b) => a.name.localeCompare(b.name))
}

async function repository(name) {
  if (!/^dsh-[a-z0-9-]+$/.test(name)) fail('invalid-repository')
  const cwd = resolve(root, name)
  if (dirname(cwd) !== root) fail('invalid-repository')
  const packageJson = JSON.parse(await readFile(join(cwd, 'package.json'), 'utf8'))
  const value = await auditRepository(cwd, packageJson)
  if (!value || value.name !== name) fail('invalid-repository')
  return { cwd, packageJson, value }
}

function validateRevision(value, expected) {
  if (!expected || value.revision !== expected) fail('state-changed')
}

function validateFiles(files, available) {
  if (!Array.isArray(files) || !files.length || files.length > 100) fail('invalid-files')
  const allowed = new Set(available.map(item => item.path))
  for (const file of files) if (typeof file !== 'string' || !allowed.has(file) || file.includes('\0')) fail('invalid-files')
  return [...new Set(files)]
}

async function details(name) {
  const { cwd, value } = await repository(name)
  const diff = value.files.length ? await optional(cwd, 'git', ['diff', '--stat', 'HEAD', '--', ...value.files.map(item => item.path)]) : ''
  const patches = {}
  for (const file of value.files.slice(0, 30)) patches[file.path] = (await optional(cwd, 'git', ['diff', '--', file.path])).slice(0, 80_000)
  return { ...value, diff, patches }
}

function queue(name, task) {
  const previous = writeQueues.get(name) || Promise.resolve()
  const current = previous.catch(() => undefined).then(task)
  writeQueues.set(name, current)
  const cleanup = () => { if (writeQueues.get(name) === current) writeQueues.delete(name) }
  current.then(cleanup, cleanup)
  return current
}

async function checkIdentity(cwd, repo) {
  const remote = parseRemote(await command(cwd, 'git', ['remote', 'get-url', 'origin']))
  if (!remote || `${remote.owner}/${remote.repo}` !== repo) fail('remote-changed')
  const user = await optional(cwd, 'git', ['config', '--local', 'user.name'])
  const email = await optional(cwd, 'git', ['config', '--local', 'user.email'])
  if (user !== owner || email !== `13450647+${owner}@users.noreply.github.com`) fail('invalid-identity')
}

async function pluginCheck(cwd) {
  const script = join(homedir(), '.cc-switch', 'skills', 'dsh-plugin-dev', 'scripts', 'check-plugin.mjs')
  const output = await command(cwd, 'node', [script, cwd])
  if (!output.includes(`PASS ${cwd}`)) fail('plugin-check-failed', output)
  return output
}

async function commitAndPush(input) {
  return queue(input.name, async () => {
    const { cwd, value } = await repository(input.name)
    validateRevision(value, input.revision)
    if (value.branch === '(detached)') fail('detached-head')
    if (value.behind > 0) fail('behind-remote')
    const files = validateFiles(input.files, value.files)
    if (typeof input.message !== 'string' || !/^(feat|fix|perf|refactor|docs|test|build|ci|chore|style)(\([^)]+\))?!?: .{3,100}$/.test(input.message.trim())) fail('invalid-message')
    await checkIdentity(cwd, value.repo)
    await pluginCheck(cwd)
    await command(cwd, 'git', ['add', '--', ...files])
    await command(cwd, 'git', ['diff', '--cached', '--check'])
    const staged = await optional(cwd, 'git', ['diff', '--cached', '--stat'])
    if (!staged) fail('nothing-staged')
    await command(cwd, 'git', ['commit', '-m', input.message.trim()])
    try { await command(cwd, 'git', ['push']) } catch (error) { fail('push-failed', error.detail) }
    const refreshed = await auditRepository(cwd, JSON.parse(await readFile(join(cwd, 'package.json'), 'utf8')))
    if (refreshed.ahead !== 0 || refreshed.behind !== 0) fail('push-unconfirmed')
    return { repository: refreshed, staged }
  })
}

async function releaseRepository(input) {
  return queue(input.name, async () => {
    let { cwd, packageJson, value } = await repository(input.name)
    validateRevision(value, input.revision)
    if (value.dirty) fail('dirty-worktree')
    if (value.ahead !== 0 || value.behind !== 0) fail('remote-not-synced')
    if (!value.sinceTag.length) fail('no-unreleased-changes')
    if (input.confirmation !== `发布 ${input.version}`) fail('confirmation-required')
    if (input.version !== value.nextVersion || !semver(input.version)) fail('invalid-version')
    await checkIdentity(cwd, value.repo)
    await pluginCheck(cwd)
    const tag = `v${input.version}`
    if (await optional(cwd, 'git', ['rev-parse', tag])) fail('tag-exists')
    packageJson = { ...packageJson, version: input.version }
    await writeFile(join(cwd, 'package.json'), `${JSON.stringify(packageJson, null, 2)}\n`, 'utf8')
    await command(cwd, 'git', ['add', '--', 'package.json'])
    await command(cwd, 'git', ['diff', '--cached', '--check'])
    await command(cwd, 'git', ['commit', '-m', `chore(release): ${input.version}`])
    try { await command(cwd, 'git', ['push']) } catch (error) { fail('release-push-failed', error.detail) }
    await command(cwd, 'git', ['tag', '-a', tag, '-m', tag])
    try { await command(cwd, 'git', ['push', 'origin', tag]) } catch (error) { fail('tag-push-failed', error.detail) }
    const packDir = await mkdtemp(join(tmpdir(), `${input.name}-release-`))
    const packed = await command(cwd, 'npm', ['pack', '--pack-destination', packDir])
    const asset = join(packDir, `${input.name}.tgz`)
    await rename(join(packDir, packed.split('\n').at(-1)), asset)
    const notes = [`Release ${tag}.`, '', 'Install:', '```bash', `dsh plugin add https://github.com/${value.repo}/releases/latest/download/${input.name}.tgz`, '', `dsh plugin add github:${value.repo}#${tag}`, '```'].join('\n')
    const notesFile = join(packDir, 'notes.md')
    await writeFile(notesFile, notes, 'utf8')
    try { await command(cwd, 'gh', ['release', 'create', tag, '--repo', value.repo, '--title', tag, '--notes-file', notesFile, asset]) }
    catch (error) { fail('release-create-failed', error.detail) }
    const release = JSON.parse(await command(cwd, 'gh', ['release', 'view', tag, '--repo', value.repo, '--json', 'tagName,isDraft,isPrerelease,assets,url']))
    if (release.tagName !== tag || release.isDraft || release.isPrerelease || !release.assets?.some(item => item.name === `${input.name}.tgz`)) fail('release-unconfirmed')
    value = await auditRepository(cwd, packageJson)
    return { repository: value, release }
  })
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
        if (req.method === 'GET') { send(res, 200, { root: basename(root), owner, repositories: await listRepositories() }); return }
        if (req.method !== 'POST') { send(res, 405, { error: 'method-not-allowed' }); return }
        const input = await body(req)
        if (input.action === 'details') { send(res, 200, await details(input.name)); return }
        if (input.action === 'commit-push') { send(res, 200, await commitAndPush(input)); return }
        if (input.action === 'release') { send(res, 200, await releaseRepository(input)); return }
        send(res, 400, { error: 'invalid-action' })
      } catch (error) {
        if (!res.destroyed) send(res, 400, { error: error.code || 'failed', detail: error.detail || error.message })
      }
    },
  }), 'plugin release console: authenticated API')
}
