import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

/** Loads lib/client.js with a React of a few lines: enough to render the page, read it and click in it. */
function page(models, more = {}, answers = {}, place = 'settings.section', icons = { IconCubeOutlineRegular: 'cube', IconDatabaseOutlineRegular: 'database' }) {
  let spec, dirty = true
  const slots = {}
  let waited
  const hooks = new Map(), effects = [], calls = [], asked = []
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
  const fetch = async (url, init) => {
    if (init && !url.endsWith('/popular')) calls.push(JSON.parse(init.body)); else if (init) asked.push(JSON.parse(init.body).kind)
    if (url.endsWith('/popular')) { const a = await (answers.popular ?? {})[JSON.parse(init.body).kind]; if (a) return { ok: true, json: async () => a }; return { ok: false, status: 409, json: async () => ({ error: 'Hugging Face is not answering' }) } }
    if (url.endsWith('/lookup')) { const a = await answers[JSON.parse(init.body).link]; return a ? { ok: true, json: async () => a } : { ok: false, status: 409, json: async () => ({ error: 'no such model' }) } }
    return { ok: true, json: async () => state }
  }
  const timers = []
  const source = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')
  new Function('window', 'fetch', 'document', 'setInterval', 'clearInterval', source)({ __ModuleLoader__: { load: (m) => { spec = m } } }, fetch, { createElement: () => ({ dataset: {} }), head: { append() {} } }, (f) => timers.push(f), () => {})
  spec.factory((name) => (name === 'react' ? React : { Button: 'button', Tag: 'tag', Input: 'input', SegmentedControl: 'sizes', Switch: 'switch', ...icons })).apply({ effect: (f) => f(), slots: { inject: (name, f) => { waited = name; f() }, register: (at, component) => { assert.equal(at.name, waited); slots[at.name] = { ...at, component } } } })
  let tree
  const expand = (node, at) => {
    if (typeof node !== 'object') return node
    if (typeof node.type !== 'function') return { ...node, children: node.children.map((c, i) => expand(c, `${at}/${c?.props?.key ?? i}`)) }
    const [was, n] = [path, slot]; path = at; slot = 0
    const out = node.type({ ...node.props, children: node.children }); path = was; slot = n
    return out ? expand(out, `${at}>`) : ''
  }
  const render = () => { for (let i = 0; dirty && i < 20; i++) { dirty = false; tree = expand(React.createElement(slots[place].component), 'root'); for (const run of effects.splice(0)) run() } return tree }
  const all = (node = render()) => (typeof node === 'object' ? [node, ...node.children.flatMap((c) => all(c))] : [])
  const text = (node = render()) => (typeof node === 'object' ? node.children.map((c) => text(c)).join('') : String(node))
  const buttons = () => all().filter((n) => n.type === 'button')
  return {
    slots, calls, asked, models, text, all, labels: () => buttons().map((b) => text(b)).filter((l) => l !== 'Add from Hugging Face'), // of the cards
    settle: async () => { render(); for (const poll of timers) poll(); await new Promise((r) => setTimeout(r, 5)); render() },
    /** Clicks the nth button of that card at the given time (ms), as the browser does. */
    click(label, timeStamp) { const b = buttons().find((x) => text(x) === label); assert.ok(b, `no button "${label}" in ${this.labels()}`); assert.ok(!b.props.disabled); b.props.onClick({ timeStamp }); render() },
  }
}
const card = (more = {}) => ({ key: 'qwen4-35b', name: 'Qwen4 35B', downloadGB: 40.3, memoryGB: 48, tokensPerSecond: 127, contextWindow: 262144, downloaded: false, loaded: false, inPicker: false, problem: null, job: null, step: null, ...more })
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

const added = (more = {}) => card({ key: 'q-1', name: 'Qwen3.5-2B Q8_0', contextWindow: 131072, downloaded: true, inPicker: true, added: { repo: 'unsloth/Qwen3.5-2B-GGUF', tools: true, sizes: [{ n: 65536, fits: true }, { n: 131072, fits: true }, { n: 262144, fits: false }], reload: false }, ...more })
const version = (name, downloadGB, more = {}) => ({ name, downloadGB, memoryGB: downloadGB + 2, context: 131072, problem: null, recommended: false, there: false, ...more })
const type = (p, value) => { p.all().find((n) => n.type === 'input').props.onChange({ target: { value } }) }
const submit = async (p) => { p.all().find((n) => n.type === 'form').props.onSubmit({ preventDefault() {} }); await p.settle() }

test('the link field is closed at first and nothing is looked up before the button', async () => {
  const found = { repo: 'o/m', tools: true, vision: false, maxContext: 262144, wanted: 'F16', versions: [version('Q8_0', 2), version('F16', 4), version('Q4_K_M', 1.3, { recommended: true }), version('Q2', 0.8, { problem: 'Needs 9 GB' })] }
  const p = await open([card()], {}, { 'o/m': found })
  assert.ok(!p.all().some((n) => n.type === 'input')); p.click('Add from Hugging Face', 1000)
  type(p, 'o/m'); await p.settle(); assert.deepEqual(p.calls, [])
  await submit(p); assert.deepEqual(p.calls, [{ link: 'o/m' }])
  assert.deepEqual(p.all().filter((n) => n.type === 'b').map((n) => p.text(n)), ['Q4_K_M', 'F16', 'Q2', 'Q8_0'])
  assert.match(p.text(), /Q4_K_MRecommended/); assert.match(p.text(), /F16From your link/)
  const install = p.all().filter((n) => n.type === 'button' && /^Install (Q|F)/.test(n.props['aria-label'] ?? '') && !/Qwen/.test(n.props['aria-label']))
  assert.deepEqual(install.map((b) => b.props.disabled), [false, false, true, false])
  install[0].props.onClick({ timeStamp: 1 }); await p.settle()
  assert.deepEqual(p.calls[1], { action: 'take', repo: 'o/m', version: 'Q4_K_M' }); assert.ok(!p.all().some((n) => n.type === 'b'))
})
test('an answer that comes after the field was changed is dropped', async () => {
  let give; const p = await open([card()], {}, { 'a/slow': new Promise((r) => { give = r }) })
  p.click('Add from Hugging Face', 1000); type(p, 'a/slow'); await submit(p); type(p, 'b/other'); give({ repo: 'a/slow', versions: [version('Q8_0', 2)] }); await p.settle()
  assert.ok(!p.all().some((n) => n.type === 'b'))
})
test('an original repo offers others, and choosing one looks it up', async () => {
  const p = await open([card()], {}, { 'Qwen/Q': { repo: 'Qwen/Q', others: [{ repo: 'unsloth/Q-GGUF', downloads: 1682728 }] }, 'unsloth/Q-GGUF': { repo: 'unsloth/Q-GGUF', tools: false, maxContext: 32768, versions: [version('Q8_0', 2)] } })
  p.click('Add from Hugging Face', 1000); type(p, 'Qwen/Q'); await submit(p)
  assert.match(p.text(), /1,682,728 downloads/); p.click('Choose', 2000); await p.settle()
  assert.deepEqual(p.calls.at(-1), { link: 'unsloth/Q-GGUF' }); assert.match(p.text(), /doesn't seem to support tools/); assert.match(p.text(), /at most 32K/)
})
test('a failed look-up shows why', async () => {
  const p = await open([card()]); p.click('Add from Hugging Face', 1000); type(p, 'x/y'); await submit(p); assert.match(p.text(), /no such model/)
})
test('an added card says so and lets the context size be changed', async () => {
  const p = await open([added()]); assert.match(p.text(), /Added by you, not tested/); assert.match(p.text(), /about 48 GB/); assert.ok(!/tokens\/s/.test(p.text(p.all().find((n) => n.type === 'li'))))
  const sizes = p.all().find((n) => n.type === 'sizes'); assert.equal(sizes.props.value, '131072'); assert.deepEqual(sizes.props.options.map((o) => [o.label, o.disabled]), [['64K', false], ['128K', false], ['256K', true]])
  sizes.props.onChange('65536'); await p.settle(); assert.deepEqual(p.calls, [{ action: 'context', key: 'q-1', value: 65536 }])
})
test('an added model that is not on disk can be taken off the list, a tested one cannot', async () => {
  assert.deepEqual((await open([added({ downloaded: false, inPicker: false })])).labels(), ['Take off the list', 'Install'])
  assert.deepEqual((await open([card()])).labels(), ['Install'])
})
test('after a refused Remove the model can leave the picker; a folder nobody can read is mentioned in the question', async () => {
  assert.ok((await open([added({ blocked: true })])).labels().includes('Take out of the picker'))
  const p = await open([added()], { system: { memoryGB: 128, freeGB: 500, unseen: true } }); assert.ok(!/can't be read/.test(p.text())); p.click('Remove', 1000); assert.match(p.text(), /can't be read from here/)
})
test('Take off the list asks first when it deletes something', async () => {
  const failed = { status: 'error', running: false, done: 9e9, total: 20e9, error: 'reset' }
  const p = await open([added({ downloaded: false, inPicker: false, job: failed })])
  p.click('Take off the list', 1000); await p.settle(); assert.deepEqual(p.calls, []); assert.deepEqual(p.labels(), ['Keep it', 'Delete 9 GB'])
  p.click('Delete 9 GB', 2000); await p.settle(); assert.deepEqual(p.calls, [{ action: 'drop', key: 'q-1' }])
  const q = await open([added({ downloaded: false, inPicker: false, job: failed, blocked: true })]); q.click('Take off the list', 1000); await q.settle(); assert.equal(q.calls.length, 1) // only the card
})
test('what is typed during an install stays, and unknown tools are no warning', async () => {
  const found = { repo: 'o/m', tools: null, vision: false, maxContext: null, wanted: null, versions: [version('Q8_0', 2)] }
  const p = await open([card()], {}, { 'o/m': found }); p.click('Add from Hugging Face', 1000); type(p, 'o/m'); await submit(p); assert.ok(!/support tools/.test(p.text()))
  p.all().find((n) => n.props?.['aria-label'] === 'Install Q8_0').props.onClick({ timeStamp: 1 }); type(p, 'x/next'); await p.settle()
  assert.equal(p.all().find((n) => n.type === 'input').props.value, 'x/next')
})
test('the card survives when the job goes away under an open question, and asks also without a job', async () => {
  const p = await open([added({ downloaded: false, inPicker: false, job: { status: 'error', running: false, done: 9e9, total: 20e9 } })]); p.click('Take off the list', 1000); p.models[0].job = null; await p.settle(); assert.deepEqual(p.labels(), ['Keep it', 'Delete what is there'])
  const a = added({ downloaded: false, inPicker: false }); a.added.returns = true; const q = await open([a]); q.click('Take off the list', 1000); await q.settle(); assert.deepEqual(q.calls, [])
})
test('a model hidden by another download says so and has no buttons', async () => {
  const a = added({ downloaded: false }); a.added.hidden = true; const p = await open([a]); assert.deepEqual(p.labels(), []); assert.match(p.text(), /only half downloaded/)
})

const popular = (more = {}) => ({ kind: 'normal', at: Date.now(), stale: null, models: [{ repo: 'unsloth/Inkling-2-Mini-GGUF', downloads: 9014330, memoryGB: 21.4, there: false }, { repo: 'unsloth/Q-GGUF', downloads: 5, memoryGB: 4, there: true }], ...more })
test('the popular models are fetched when the section opens, the uncensored ones only with the switch', async () => {
  const p = await open([card(), added({ key: 'q-2', name: 'mine', added: { repo: 'unsloth/q-gguf', tools: true, sizes: [], reload: false } })], {}, { popular: { normal: popular(), uncensored: popular({ kind: 'uncensored', models: [{ repo: 'huihui-ai/Huihui-X-abliterated-GGUF', downloads: 7, memoryGB: 9, there: false }] }) } })
  assert.deepEqual(p.asked, []); p.click('Add from Hugging Face', 1000); await p.settle(); assert.deepEqual(p.asked, ['normal'])
  assert.match(p.text(), /Inkling-2-Miniunsloth, 9,014,330 downloads, about 21 GB memory/); assert.match(p.text(), /Q.*On this page/); assert.ok(!/Huihui/.test(p.text()))
  p.all().find((n) => n.type === 'switch').props.onChange(true); await p.settle(); assert.deepEqual(p.asked, ['normal', 'uncensored']); assert.match(p.text(), /Huihui-X-abliteratedUncensored/)
  p.all().find((n) => n.type === 'switch').props.onChange(false); await p.settle(); assert.ok(!/Huihui/.test(p.text()))
})
test('a popular model leads to its versions and back, without asking again', async () => {
  const p = await open([card()], {}, { popular: { normal: popular() }, 'unsloth/Inkling-2-Mini-GGUF': { repo: 'unsloth/Inkling-2-Mini-GGUF', tools: true, versions: [version('UD-Q4_K_XL', 16, { recommended: true })] } })
  p.click('Add from Hugging Face', 1000); await p.settle(); p.click('Versions', 2000); await p.settle()
  assert.deepEqual(p.calls, [{ link: 'unsloth/Inkling-2-Mini-GGUF' }]); assert.match(p.text(), /UD-Q4_K_XLRecommended/); assert.ok(p.all().some((n) => n.props?.hidden === true))
  p.click('Back to the popular models', 3000); await p.settle(); assert.ok(!p.all().some((n) => n.props?.hidden === true)); assert.deepEqual(p.asked, ['normal'])
})
test('without an answer the section says so, offers another try, and the field still works', async () => {
  const p = await open([card()], {}, { popular: {}, 'o/m': { repo: 'o/m', tools: true, versions: [version('Q8_0', 2)] } }); p.click('Add from Hugging Face', 1000); await p.settle()
  assert.match(p.text(), /not answering/); p.click('Try again', 2000); await p.settle(); assert.equal(p.asked.length, 2)
  type(p, 'o/m'); await submit(p); assert.match(p.text(), /Q8_0/)
})
test('an old list says from when it is', async () => {
  const p = await open([card()], {}, { popular: { normal: popular({ at: Date.UTC(2026, 11, 20, 12), stale: 'Hugging Face is not answering.' }) } }); p.click('Add from Hugging Face', 1000); await p.settle()
  assert.match(p.text(), /This list is from December 20\. Hugging Face is not answering/); assert.match(p.text(), /Inkling/)
})
test('a list with gaps says so and does not claim that nothing fits', async () => {
  const p = await open([card()], {}, { popular: { normal: popular({ models: [], partial: true }) } }); p.click('Add from Hugging Face', 1000); await p.settle(); assert.match(p.text(), /has gaps/); assert.ok(!/None of them/.test(p.text()))
})
test('Back leaves a look-up behind, and is off during an install', async () => {
  let give; const p = await open([card()], {}, { popular: { normal: popular() }, 'unsloth/Inkling-2-Mini-GGUF': new Promise((r) => { give = r }) })
  p.click('Add from Hugging Face', 1000); await p.settle(); p.click('Versions', 2000); await p.settle(); p.click('Back to the popular models', 3000); give({ repo: 'unsloth/Inkling-2-Mini-GGUF', tools: true, versions: [version('Q8_0', 2)] }); await p.settle(); assert.ok(!/Q8_0/.test(p.text()))
  p.click('Versions', 4000); await p.settle(); p.all().find((n) => n.props?.['aria-label'] === 'Install Q8_0').props.onClick({ timeStamp: 5000 })
  assert.equal(p.all().find((n) => n.type === 'button' && p.text(n) === 'Back to the popular models').props.disabled, true); await p.settle()
})

test('the page is in Settings and has an entry in the sidebar, directly under Plugins', async () => {
  const { slots } = await open([card()])
  assert.deepEqual(Object.keys(slots).sort(), ['main', 'settings.section', 'sidebar.panellist'])
  const side = slots['sidebar.panellist']; assert.equal(side.id, slots.main.key); assert.equal(side.label(), 'Local models'); assert.ok(side.order > 0 && side.order < 10) // Plugins has 0, Automation tasks 10
  assert.equal(side.component({ size: 18 }).props.size, 18); assert.equal(side.component({ size: 18 }).type, 'cube')
  assert.equal((await open([], {}, {}, 'main', { IconDatabaseOutlineRegular: 'database' })).slots['sidebar.panellist'].component({ size: 16 }).type, 'database') // dsh 0.3 has no cube
})
test('the page behind the sidebar entry is the same page, with a heading of its own', async () => {
  const p = await open([card({ downloaded: true, inPicker: true }), added()], {}, {}, 'main'); assert.ok(p.all().some((n) => n.type === 'h1' && p.text(n) === 'Local models')); assert.ok(p.all().some((n) => n.props?.className === 'msh-page'))
  p.click('Remove', 1000); p.click('Delete 40.3 GB', 2000); await p.settle(); assert.deepEqual(p.calls, [{ action: 'remove', key: 'qwen4-35b' }])
  const s = await open([added()]); assert.ok(s.all().some((n) => n.type === 'h2' && s.text(n) === 'Local models')); assert.ok(!s.all().some((n) => n.type === 'h1'))
})
test('Settings can be open over the page: no id is there twice', async () => {
  const id = async (place) => (await open([added()], {}, {}, place)).all().find((n) => n.type === 'sizes').props.id
  assert.notEqual(await id('main'), await id('settings.section'))
})
test('a model that is set up outside the page has a tag and no buttons', async () => {
  const p = await open([card({ already: true }), card({ key: 'b', already: true, downloaded: true, inPicker: true, loaded: true })])
  assert.deepEqual(p.labels(), []); assert.equal(p.text().split('In your model picker').length, 3); assert.doesNotMatch(p.text(), /Ready|In memory|Downloaded/)
})
test('trouble with an engine that no card here needs is not shown', async () => {
  const engine = { state: 'action_required', message: 'Halogen needs Podman', job: { status: 'error', error: 'no room' } }
  const own = card({ key: 'b', already: true })
  assert.doesNotMatch((await open([card({ already: true }), own], { engine })).text(), /Podman|could not be set up|cannot be set up/)
  assert.match((await open([card(), own], { engine })).text(), /Podman.*could not be set up: no room/)
  assert.match((await open([card({ already: true }), added()], { engine, llama: { ...engine, message: 'llama needs Vulkan' } })).text(), /^(?!.*Podman).*Vulkan/s)
})
test('an unfinished download of a model set up outside the page offers only to end it', async () => {
  const own = (more) => open([card({ own: true, already: false, ...more })])
  const job = (status, running) => ({ status, running, done: 1e9, total: 40e9, error: 'network' })
  for (const more of [{ step: 'model', job: job('downloading', true) }, { step: 'paused', job: job('paused', false) }, { step: 'paused', job: job('error', false) }, { step: 'paused' }]) {
    const p = await own(more); assert.deepEqual(p.labels(), ['Cancel']); p.click('Cancel', 1000); p.click(more.job ? 'Stop and delete 1 GB' : 'Stop and delete it', 2000); await p.settle(); assert.deepEqual(p.calls, [{ action: 'cancel', key: 'qwen4-35b' }])
  }
  assert.deepEqual((await own({ downloaded: true, job: job('paused', false) })).labels(), ['Stop the update'])
  const gone = await own({ already: true, inPicker: true, filesGone: true }); assert.deepEqual(gone.labels(), ['Take out of the picker']); assert.match(gone.text(), /its files are gone/)
})
test('the card of a model of the user shows its context and images, and nothing to press', async () => {
  const own = (contextWindow, vision) => card({ key: 'nano/m', name: 'Nano', outside: true, own: true, already: true, inPicker: true, contextWindow, vision, downloadGB: undefined, memoryGB: undefined, tokensPerSecond: undefined })
  for (const [n, vision, said] of [[524288, true, '512K, images'], [262144, false, '256K'], [1000000, false, '1M'], [1048576, false, '1M'], [200000, true, '200K, images'], [1500000, false, '1.5M'], [null, true, 'images'], [null, false, 'not known']]) {
    const p = await open([own(n, vision)]); assert.deepEqual(p.labels(), []); assert.match(p.text(), new RegExp(`Nano ?In your model pickerContext${said}(?=Add from)`)); assert.doesNotMatch(p.text(), /undefined|NaN/)
  }
})
test('a tested model with a round context of the user shows it as such', async () => {
  for (const [more, said] of [[{ own: true, already: true, contextWindow: 1000000 }, '1M'], [{ own: true, already: true, contextWindow: 524288, vision: true }, '512K, images'], [{}, '256K']]) assert.match((await open([card(more)])).text(), new RegExp(`Memory48 GBContext${said}(?=Add from)`))
})
