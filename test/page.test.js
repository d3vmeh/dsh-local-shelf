import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

/** Loads lib/client.js with a React of a few lines: enough to render the page, read it and click in it. */
function page(models, more = {}) {
  let spec, section, dirty = true
  const hooks = new Map(), effects = [], calls = []
  let path = '', slot = 0
  const hook = (make) => { const id = `${path}#${slot++}`; if (!hooks.has(id)) hooks.set(id, make()); return hooks.get(id) }
  const React = {
    createElement: (type, props, ...children) => ({ type, props: props ?? {}, children: children.flat(9).filter((c) => c !== null && c !== undefined && c !== false) }),
    useState: (first) => { const cell = hook(() => ({ value: first })); return [cell.value, (next) => { cell.value = typeof next === 'function' ? next(cell.value) : next; dirty = true }] },
    useRef: (first) => hook(() => ({ current: first })),
    useCallback: (fn) => hook(() => ({ fn })).fn,
    useEffect: (fn, deps) => { const cell = hook(() => ({})); if (!deps || !cell.deps || deps.some((d, i) => d !== cell.deps[i])) effects.push(() => { cell.end?.(); cell.end = fn() }); cell.deps = deps },
  }
  const state = { server: { ok: true, busy: false, known: true, base: 'http://l' }, engine: { state: 'installed' }, system: { memoryGB: 128, freeGB: 500 }, models, ...more }
  const fetch = async (url, init) => { if (init) calls.push(JSON.parse(init.body)); return { ok: true, json: async () => state } }
  const timers = []
  const source = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')
  new Function('window', 'fetch', 'document', 'setInterval', 'clearInterval', source)({ __ModuleLoader__: { load: (m) => { spec = m } } }, fetch, { createElement: () => ({ dataset: {} }), head: { append() {} } }, (f) => timers.push(f), () => {})
  spec.factory((name) => (name === 'react' ? React : { Button: 'button', Tag: 'tag' })).apply({ effect: (f) => f(), slots: { inject: (_, f) => f(), register: (_, component) => { section = component } } })
  let tree
  const expand = (node, at) => {
    if (typeof node !== 'object') return node
    if (typeof node.type !== 'function') return { ...node, children: node.children.map((c, i) => expand(c, `${at}/${c?.props?.key ?? i}`)) }
    const [was, n] = [path, slot]; path = at; slot = 0
    const out = node.type({ ...node.props, children: node.children }); path = was; slot = n
    return out ? expand(out, `${at}>`) : ''
  }
  const render = () => { for (let i = 0; dirty && i < 20; i++) { dirty = false; tree = expand(React.createElement(section), 'root'); for (const run of effects.splice(0)) run() } return tree }
  const all = (node = render()) => (typeof node === 'object' ? [node, ...node.children.flatMap((c) => all(c))] : [])
  const text = (node = render()) => (typeof node === 'object' ? node.children.map((c) => text(c)).join('') : String(node))
  const buttons = () => all().filter((n) => n.type === 'button')
  return {
    calls, models, text, labels: () => buttons().map((b) => text(b)),
    settle: async () => { render(); for (const poll of timers) poll(); await new Promise((r) => setTimeout(r, 5)); render() },
    /** Clicks the nth button of that card at the given time (ms), as the browser does. */
    click(label, timeStamp) { const b = buttons().find((x) => text(x) === label); assert.ok(b, `no button "${label}" in ${this.labels()}`); assert.ok(!b.props.disabled); b.props.onClick({ timeStamp }); render() },
  }
}
const card = (more = {}) => ({ key: 'qwen4-35b', name: 'Qwen4 35B', summary: '', downloadGB: 40.3, memoryGB: 48, tokensPerSecond: 127, contextWindow: 262144, downloaded: false, loaded: false, inPicker: false, problem: null, job: null, step: null, ...more })
const open = async (...a) => { const p = page(...a); await p.settle(); return p }

test('a double-click on Remove only opens the question', async () => {
  const p = await open([card({ downloaded: true, inPicker: true })])
  p.click('Remove', 1000); p.click('Delete 40.3 GB', 1180); await p.settle()
  assert.deepEqual(p.calls, []); assert.deepEqual(p.labels(), ['Keep', 'Delete 40.3 GB'])
  p.click('Delete 40.3 GB', 1500); await p.settle() // a third quick click
  assert.deepEqual(p.calls, [])
  p.click('Delete 40.3 GB', 2000); await p.settle()
  assert.deepEqual(p.calls, [{ action: 'remove', key: 'qwen4-35b' }])
})

test('a double-click on Cancel only opens the question', async () => {
  const p = await open([card({ step: 'model', job: { status: 'downloading', running: true, done: 3e9, total: 40.3e9 } })])
  p.click('Cancel', 1000); p.click('Stop and delete 3 GB', 1300); await p.settle()
  assert.deepEqual(p.calls, [])
  p.click('Stop and delete 3 GB', 1700); await p.settle()
  assert.deepEqual(p.calls, [{ action: 'cancel', key: 'qwen4-35b' }])
})

test('the wait starts again each time the question is opened', async () => {
  const p = await open([card({ downloaded: true, inPicker: true })])
  p.click('Remove', 1000); p.click('Keep', 2000); assert.deepEqual(p.labels(), ['Remove'])
  p.click('Remove', 5000); p.click('Delete 40.3 GB', 5200); await p.settle(); assert.deepEqual(p.calls, [])
})

test('the question closes with the answer', async () => {
  const p = await open([card({ downloaded: true, inPicker: true })])
  p.click('Remove', 1000); p.click('Delete 40.3 GB', 2000); await p.settle()
  assert.deepEqual(p.labels(), ['Remove'])
})

test('the second half of a double-click never presses the button that has come up meanwhile', async () => {
  // Install becomes Cancel, Pause becomes Resume, Keep gives way to Free memory
  const install = await open([card()])
  install.click('Install', 1000); install.models[0].step = 'engine'; await install.settle(); install.click('Cancel', 1400); await install.settle()
  assert.deepEqual(install.calls.map((c) => c.action), ['install'])
  const pause = await open([card({ step: 'model', job: { status: 'downloading', running: true, done: 3e9, total: 40.3e9 } })])
  pause.click('Pause', 1000); Object.assign(pause.models[0], { step: 'paused', job: null }); await pause.settle(); pause.click('Resume', 1400); await pause.settle()
  assert.deepEqual(pause.calls.map((c) => c.action), ['pause'])
  pause.click('Resume', 1700); await pause.settle()
  assert.deepEqual(pause.calls.map((c) => c.action), ['pause', 'install'])
  const keep = await open([card({ downloaded: true, inPicker: true, loaded: true })])
  keep.click('Remove', 1000); keep.click('Keep', 2000); keep.click('Free memory', 2300); await keep.settle()
  assert.deepEqual(keep.calls, [])
})

test('a click on one card does not hold up the other', async () => {
  const p = await open([card({ downloaded: true, inPicker: true }), card({ key: 'flash-next' })])
  p.click('Remove', 1000); p.click('Install', 1100); await p.settle()
  assert.deepEqual(p.calls, [{ action: 'install', key: 'flash-next' }])
})

test('the first click counts however early it comes', async () => {
  const p = await open([card()]); p.click('Install', 5); await p.settle(); assert.equal(p.calls.length, 1)
})

test('a card whose picker entry points elsewhere says so and offers to change it', async () => {
  const p = await open([card({ downloaded: true, inPicker: false, elsewhere: 'http://old:13305/v1' })])
  assert.deepEqual(p.labels(), ['Add to picker', 'Remove'])
  assert.match(p.text(), /The model picker still has it at http:\/\/old:13305\/v1\. Add to picker points it here\./)
  const gone = await open([card({ elsewhere: 'http://old:13305/v1' })])
  assert.match(gone.text(), /The model picker has it at http:\/\/old:13305\/v1\. Installing it here changes that\. You can also take it out on the Models page\./)
  for (const [m, more] of [[{ step: 'model' }], [{}, { server: { ok: false, base: 'http://l' } }]]) assert.doesNotMatch((await open([card({ elsewhere: 'http://old:13305/v1', ...m })], more)).text(), /has it at/)
})
