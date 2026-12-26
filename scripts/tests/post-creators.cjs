// Render both menu variants with the real category list, without fetching product data.
const assert = require('node:assert/strict')
const path = require('node:path')
const fs = require('node:fs')
const ts = require('typescript')
const React = require('react')
const { renderToStaticMarkup } = require('react-dom/server')

let pathname
const mocks = {
  'next/navigation': { usePathname: () => pathname, useRouter: () => ({}) },
  'next/link': ({ href, children, ...props }) => React.createElement('a', { href, 'aria-current': props['aria-current'] }, children),
  '@/lib/supabase/client': { createClient: () => ({}) },
  '@/actions/corporate': {},
  '@/components/ui/sheet': new Proxy({}, { get: () => ({ children }) => children }),
}
function load(file) {
  const { outputText } = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
  })
  const exports = {}
  const resolve = id => {
    if (id.startsWith('.')) id = path.join(path.dirname(file), id).replace(/^src\//, '@/')
    if (id in mocks) return mocks[id]
    if (!id.startsWith('@/')) return require(id)
    const base = id.replace('@/', 'src/')
    if (base.endsWith('.json')) return JSON.parse(fs.readFileSync(base, 'utf8'))
    return mocks[id] = load(fs.existsSync(base + '.ts') ? base + '.ts' : base + '.tsx')
  }
  new Function('exports', 'require', outputText)(exports, resolve)
  return exports
}

const { AdminSidebar } = load('src/components/admin/sidebar.tsx')
const { postCreatorGroups, postCreatorHome, postCreatorTitle } = mocks['@/lib/post-creators']
const paths = postCreatorGroups.flatMap(group => group.items.map(item => item.href))
assert.equal(new Set(paths).size, 8)
assert.ok(paths.includes('/admin/singles'))
assert.ok(paths.includes(postCreatorHome))
const sidebar = (storeMode = false) => renderToStaticMarkup(React.createElement(AdminSidebar, { profile: { role: 'staff' }, storeMode }))
for (pathname of paths) {
  const menu = sidebar()
  assert.equal(menu.split(postCreatorTitle).length - 1, 2) // desktop + mobile
  assert.equal(menu.match(/aria-current="page"/g)?.length, 2)
  assert.equal(menu.match(/href="\/admin\/(marketing|singles)/g)?.length, 2)
  const Page = load('src/app/(admin)' + pathname + '/page.tsx').default
  const html = renderToStaticMarkup(React.createElement(Page))
  assert.equal(html.match(/<h1\b/g)?.length, 1)
  assert.ok(html.includes(postCreatorTitle))
  const nav = html.split('</header>')[0]
  assert.equal(nav.match(/aria-current="page"/g)?.length, 1)
  assert.ok(nav.includes('href="' + pathname + '" aria-current="page"'))
  assert.ok(nav.includes('value="' + pathname + '" selected=""'))
  for (const path of paths) {
    assert.ok(nav.includes('href="' + path + '"'))
    assert.ok(nav.includes('value="' + path + '"'))
  }
}
pathname = '/admin/products'
assert.ok(!sidebar(true).includes(postCreatorTitle))
assert.ok(!sidebar().includes('href="' + postCreatorHome + '" aria-current'))
console.log('PASS: one creator per sidebar, all 8 pages, desktop links and mobile selection, store mode')
