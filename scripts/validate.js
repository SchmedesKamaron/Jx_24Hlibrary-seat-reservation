#!/usr/bin/env node
/**
 * 工程静态自检：不依赖微信开发者工具，可在本地或 GitHub Actions 中运行。
 * 用法：node scripts/validate.js
 * 检查：JSON 严格性、页面四件套完整性、tabBar 图标存在、组件引用存在、云函数结构。
 */
const fs = require('fs')
const path = require('path')

const root = path.resolve(__dirname, '..')
const mp = path.join(root, 'miniprogram')
const failures = []
const notes = []

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')) }
  catch (e) { failures.push('JSON 解析失败: ' + path.relative(root, file) + ' -> ' + e.message); return null }
}
function exists(file) { return fs.existsSync(file) }

// 1. 根配置
const appJson = readJson(path.join(mp, 'app.json'))
const projectConfig = readJson(path.join(root, 'project.config.json'))
if (!appJson || !projectConfig) {
  console.error(failures.join('\n')); process.exit(1)
}
if (appJson.lazyCodeLoading !== 'requiredComponents') failures.push('app.json 缺少 lazyCodeLoading: requiredComponents')
if (projectConfig.miniprogramRoot !== 'miniprogram/') failures.push('project.config.json 的 miniprogramRoot 应为 miniprogram/')
if (projectConfig.cloudfunctionRoot !== 'cloudfunctions/') failures.push('project.config.json 缺少 cloudfunctionRoot')

// 2. 页面四件套
const pages = appJson.pages || []
if (!pages.length) failures.push('app.json.pages 不能为空')
for (const p of pages) {
  for (const ext of ['js', 'wxml', 'json', 'wxss']) {
    const f = path.join(mp, p + '.' + ext)
    if (!exists(f)) failures.push('缺少页面文件: ' + p + '.' + ext)
  }
  const pageJson = readJson(path.join(mp, p + '.json'))
  if (!pageJson) continue
  for (const key of Object.keys(pageJson.usingComponents || {})) {
    const rel = pageJson.usingComponents[key]
    if (!rel.startsWith('/') && !rel.startsWith('plugin://')) {
      const target = path.resolve(path.dirname(path.join(mp, p + '.json')), rel)
      if (!exists(target + '.wxml') || !exists(target + '.js')) {
        failures.push(p + '.json 引用的组件不存在: ' + rel)
      }
    }
  }
}
notes.push('页面 ' + pages.length + ' 个')

// 3. tabBar
const list = (appJson.tabBar && appJson.tabBar.list) || []
for (const item of list) {
  if (pages.indexOf(item.pagePath) < 0) failures.push('tabBar.pagePath 未在 pages 声明: ' + item.pagePath)
  for (const key of ['iconPath', 'selectedIconPath']) {
    if (item[key] && !exists(path.join(mp, item[key]))) failures.push('tabBar 图标不存在: ' + item[key])
  }
}
notes.push('tabBar 项 ' + list.length + ' 个')

// 4. 云函数
const cfRoot = path.join(root, 'cloudfunctions')
const fns = fs.existsSync(cfRoot) ? fs.readdirSync(cfRoot).filter((n) => fs.statSync(path.join(cfRoot, n)).isDirectory()) : []
for (const name of fns) {
  const index = path.join(cfRoot, name, 'index.js')
  const pkg = path.join(cfRoot, name, 'package.json')
  if (!exists(index)) failures.push('云函数缺少 index.js: ' + name)
  if (!exists(pkg)) failures.push('云函数缺少 package.json: ' + name)
  else {
    const p = readJson(pkg)
    if (!p || !p.dependencies || !p.dependencies['wx-server-sdk']) failures.push('云函数依赖缺少 wx-server-sdk: ' + name)
  }
  const src = exists(index) ? fs.readFileSync(index, 'utf8') : ''
  if (src.indexOf('exports.main') < 0) failures.push('云函数未导出 main: ' + name)
  if (src.indexOf('cloud.DYNAMIC_CURRENT_ENV') < 0) failures.push('云函数未使用 DYNAMIC_CURRENT_ENV: ' + name)
}
notes.push('云函数 ' + fns.length + ' 个')

// 5. 必需交付物
const required = ['README.md', 'LICENSE', '.gitignore', 'CHANGELOG.md', 'CONTRIBUTING.md',
  'docs/01-需求背景.md', 'docs/03-数据库设计.md', 'docs/05-部署指南.md',
  '.github/workflows/ci.yml', '.github/ISSUE_TEMPLATE/bug_report.md']
for (const f of required) {
  if (!exists(path.join(root, f))) failures.push('缺少交付物: ' + f)
}

console.log('[validate] ' + notes.join(' | '))
if (failures.length) {
  console.error('\n[validate] 发现 ' + failures.length + ' 个问题：')
  failures.forEach((f) => console.error('  ✗ ' + f))
  process.exit(1)
}
console.log('[validate] 全部检查通过 ✓')
