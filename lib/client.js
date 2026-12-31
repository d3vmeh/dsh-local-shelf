/** dsh-local-shelf, browser half: the "Local models" page, in the sidebar and in Settings. */
window.__ModuleLoader__.load({
  id: 'dsh-local-shelf',
  factory: (require) => {
    const React = require('react')
    const primitives = require('@deepseek-ai/dsh-client-ui-primitives/client')
    const { Button, Input, SegmentedControl, Switch, Tag } = primitives
    const Glyph = primitives.IconCubeOutlineRegular || primitives.IconDatabaseOutlineRegular // dsh 0.3 has no cube
    const h = React.createElement
    const { useState, useEffect, useRef, useCallback } = React

    const css = `
.msh { display: flex; flex-direction: column; gap: 24px; max-width: 720px; color: var(--dsw-alias-label-primary); }
/* In the main area: the width, insets and heading of dsh's own Plugins and Automation tasks pages. Settings brings its own. */
.msh-page { box-sizing: border-box; width: 100%; height: 100%; min-height: 0; overflow: auto; scrollbar-gutter: stable; background: var(--dsw-alias-bg-base); --dsh-scrollbar-width: 9px; --dsh-scrollbar-thumb-border: 2px; }
.msh-page > .msh { box-sizing: border-box; max-width: calc(960px + 2 * clamp(24px, 4vw, 48px)); margin: 0 auto; padding: 28px clamp(24px, 4vw, 48px) 48px; }
[data-platform='darwin'] .msh-page > .msh { padding-top: calc(28px + var(--dsh-frame-top-clearance, 0px)); }
.msh h1 { margin: 0 0 4px; font-size: 20px; line-height: 28px; font-weight: 500; }
.msh h2 { margin: 0; font-size: 16px; line-height: 24px; font-weight: 500; }
.msh p { margin: 0; }
.msh-lead { font-size: 14px; line-height: 22px; color: var(--dsw-alias-label-tertiary); text-wrap: pretty; }
.msh-list { display: flex; flex-direction: column; gap: 12px; margin: 0; padding: 0; list-style: none; }
.msh-card { display: flex; flex-direction: column; gap: 14px; padding: 16px; border: 0.5px solid var(--dsw-alias-settings-card-stroke); border-radius: var(--dsw-radius-xl); background: var(--dsw-alias-settings-card-fill); }
.msh-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 16px; }
.msh-name { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 8px; font-size: 14px; line-height: 22px; font-weight: 500; }
.msh-acts { display: flex; flex: none; gap: 8px; }
.msh-facts { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 12px; margin: 0; padding-top: 14px; border-top: 0.5px solid var(--dsw-alias-border-l2); }
.msh-facts dt { font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-tertiary); }
.msh-facts dd { margin: 0; font-size: 13px; line-height: 20px; font-variant-numeric: tabular-nums; }
.msh-bar { height: 4px; border-radius: 2px; overflow: hidden; background: var(--dsw-alias-interactive-bg-active); }
.msh-bar > i { display: block; height: 100%; border-radius: 2px; background: var(--dsw-alias-state-business-primary); transform-origin: left; transition: transform .6s linear; }
.msh-prog { display: flex; flex-direction: column; gap: 8px; }
.msh-note { display: flex; justify-content: space-between; gap: 12px; font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-tertiary); font-variant-numeric: tabular-nums; }
.msh-warn { font-size: 13px; line-height: 20px; color: var(--dsw-alias-state-warn-label); }
.msh-err { font-size: 13px; line-height: 20px; color: var(--dsw-alias-state-error-primary); overflow-wrap: anywhere; }
.msh-box { display: flex; flex-direction: column; gap: 10px; padding: 16px; border-radius: var(--dsw-radius-xl); background: var(--dsw-alias-bg-module-platform); font-size: 13px; line-height: 20px; }
.msh-pre { white-space: pre-line; overflow-wrap: anywhere; }
.msh code { font-family: ui-monospace, 'SF Mono', Menlo, monospace; font-size: 12px; }

.msh-facts a { color: inherit; }
.msh-size { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px 16px; font-size: 13px; line-height: 20px; }
.msh-add { display: flex; flex-direction: column; align-items: stretch; gap: 14px; }
.msh-add > .msh-head { align-items: center; }
.msh-add[hidden] { display: none; }
.msh-ask { display: flex; gap: 8px; }
.msh-ask > :first-child { flex: 1; min-width: 0; }
.msh-found { display: flex; flex-direction: column; gap: 6px; }
.msh-rows { display: flex; flex-direction: column; max-height: 360px; overflow-y: auto; margin: 0; padding: 0; list-style: none; border: 0.5px solid var(--dsw-alias-settings-card-stroke); border-radius: var(--dsw-radius-xl); background: var(--dsw-alias-settings-card-fill); }
.msh-rows > li { display: flex; align-items: center; justify-content: space-between; gap: 16px; padding: 10px 16px; font-size: 13px; line-height: 20px; }
.msh-rows > li + li { border-top: 0.5px solid var(--dsw-alias-border-l2); }
.msh-rows > li > div { min-width: 0; overflow-wrap: anywhere; }
.msh-switch { display: flex; align-items: center; justify-content: space-between; gap: 16px; font-size: 13px; line-height: 20px; }
.msh-rows b { font-weight: 500; margin-right: 8px; }
.msh-foot { font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-tertiary); text-wrap: pretty; }
.msh-foot a, .msh-box a { color: inherit; }
@media (max-width: 767px) { .msh-page > .msh { padding-inline: 20px; } .msh-head { flex-direction: column; } .msh-facts { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
@media (prefers-reduced-motion: reduce) { .msh-bar > i { transition: none; } }`

    const gb = (n) => (n >= 100 ? Math.round(n) : Math.round(n * 10) / 10) + ' GB'
    const time = (s) => (s < 90 ? 'about a minute' : s < 5400 ? Math.round(s / 60) + ' min' : Math.floor(s / 3600) + ' h ' + Math.round((s % 3600) / 60) + ' min')

    async function call(path, body) {
      const res = await fetch('/local-shelf/' + path, body && { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data.error || 'The request failed (' + res.status + ')')
      return data
    }

    const k = (n) => `${Math.round(n / 1024)}K`
    /** A context size of the user's own, which can be a round decimal number too. */
    const size = (n) => { const unit = n % 1000 ? 1024 : 1000, t = n / unit; return t < unit ? Math.round(t) + 'K' : Math.round(t / unit * 10) / 10 + 'M' }
    const short = (max) => max && max < 65536 ? `It takes at most ${k(max)} of context. The instructions dsh sends with every message fill a good part of that.` : null
    const NO_TOOLS = "This model doesn't seem to support tools, so it can chat but not read files or run commands."

    /** Download speed over the last samples of one job. */
    function useRate(done, running) {
      const samples = useRef([])
      useEffect(() => { if (!running) samples.current = [] }, [running])
      if (running && done > 0) {
        const s = samples.current, now = Date.now()
        if (!s.length || s.at(-1).done !== done) s.push({ t: now, done })
        while (s.length > 2 && now - s[0].t > 20000) s.shift()
        if (s.length > 1 && s.at(-1).t - s[0].t > 2000) return (s.at(-1).done - s[0].done) / ((s.at(-1).t - s[0].t) / 1000)
      }
      return 0
    }

    function Progress({ label, job }) {
      const rate = useRate(job ? job.done : 0, Boolean(job && job.running))
      const known = job && job.total > 0
      const left = known && rate > 0 ? (job.total - job.done) / rate : 0
      const share = known ? job.done / job.total : 0
      return h('div', { className: 'msh-prog' },
        h('div', { className: 'msh-bar', role: 'progressbar', 'aria-label': label, 'aria-valuemin': 0, 'aria-valuemax': 100, ...(known ? { 'aria-valuenow': Math.round(share * 100) } : {}) }, h('i', { style: { transform: `scaleX(${share})` } })),
        h('div', { className: 'msh-note' },
          h('span', null, label + (known ? ` ${gb(job.done / 1e9)} of ${gb(job.total / 1e9)}` : '')),
          h('span', null, rate > 0 ? `${Math.round(rate / 1e6)} MB/s` + (left ? `, ${time(left)} left` : '') : '')))
    }

    function Card({ m, s, act, busy, error, place }) {
      const [confirm, setConfirm] = useState(null) // 'remove', 'cancel' or 'drop': all delete files, so all ask first
      // Buttons change places when they are pressed: Remove becomes "Delete 40 GB", Install becomes Cancel. The second half
      // of a double-click would press the new one, so for a moment after each click the card takes no other.
      const last = useRef(-Infinity)
      const click = (fn) => (e) => { if (e.timeStamp - last.current < 600) return; last.current = e.timeStamp; fn() }
      const job = m.job, engine = m.added ? s.llama : s.engine, engineJob = engine && engine.job
      const held = job && job.status === 'paused', running = job && job.running && !held, failed = job && job.status === 'error'
      const engineHeld = m.step === 'engine' && engineJob && engineJob.status === 'paused'
      const paused = m.step === 'paused' || held || engineHeld
      const stoppable = !m.downloaded && !m.removing && Boolean(m.step || running || held)
      // The card can change under an open question (another window, the download ending): then the question no longer applies.
      useEffect(() => { if ((confirm === 'remove' && (!m.downloaded || m.removing)) || (confirm === 'cancel' && !stoppable) || (confirm === 'drop' && (m.downloaded || stoppable))) setConfirm(null) })
      const off = !s.server.ok || Boolean(s.server.busy) || Boolean(s.server.tooOld)
      const button = (label, action, variant = 'outline', extra) => h(Button, { size: 'sm', variant, disabled: busy, onClick: click(() => act(action, m.key)), ...extra }, label)
      const ask = (label, what, key) => h(Button, { key, size: 'sm', variant: 'ghost', disabled: busy, onClick: click(() => setConfirm(what)) }, label)
      const sure = (keep, label, action) => [h(Button, { key: 'k', size: 'sm', variant: 'ghost', onClick: click(() => setConfirm(null)) }, keep), button(label, action, 'outline', { key: 'd', onClick: click(() => { setConfirm(null); act(action, m.key) }) })]
      // While only the engine is being set up there is nothing of the model to delete, so Cancel needs no question.
      const cancel = m.step === 'engine' ? button('Cancel', 'unqueue', 'ghost', { key: 'c' }) : ask('Cancel', 'cancel', 'c')
      let buttons
      if (m.removing) buttons = null
      else if (m.already) buttons = m.filesGone ? button('Take out of the picker', 'forget') : null
      else if (confirm === 'remove') buttons = sure('Keep', `Delete ${gb(m.downloadGB)}`, 'remove')
      else if (confirm === 'drop') buttons = sure('Keep it', job && job.done > 0 ? `Delete ${gb(job.done / 1e9)}` : 'Delete what is there', 'drop')
      else if (confirm === 'cancel') buttons = sure('Keep it', job && job.done > 0 ? `Stop and delete ${gb(job.done / 1e9)}` : 'Stop and delete it', 'cancel')
      else if (m.downloaded) buttons = [
        // A newer copy is being pulled over it (started in Lemonade's own app). Stopping that deletes nothing of the model.
        (running || held) && button('Stop the update', 'cancel', 'outline', { key: 'c' }),
        m.loaded && !m.freeing && button('Free memory', 'unload', 'outline', { key: 'u' }),
        !m.own && !m.inPicker && button('Add to picker', 'add', 'primary', { key: 'a' }),
        m.blocked && m.inPicker && button('Take out of the picker', 'forget', 'outline', { key: 'f' }),
        !m.own && ask('Remove', 'remove', 'r')]
      else if (m.own) buttons = [cancel]
      else if (paused) buttons = [button('Resume', 'install', 'primary', { key: 'i' }), cancel]
      else if (running) buttons = [button('Pause', 'pause', 'outline', { key: 'p' }), cancel]
      else if (m.step) buttons = [cancel]
      else if (m.added && m.added.hidden) buttons = null
      else buttons = [
        m.added ? ((m.added.returns || (job && job.done > 0)) && !m.blocked ? h(Button, { key: 'l', size: 'sm', variant: 'ghost', disabled: busy || off, onClick: click(() => setConfirm('drop')) }, 'Take off the list') : button('Take off the list', 'drop', 'ghost', { key: 'l', disabled: busy || off })) : m.filesGone && button('Take out of the picker', 'forget', 'outline', { key: 'f' }),
        button(failed || m.stopped ? 'Try again' : 'Install', 'install', 'primary', { key: 'i', disabled: busy || off || Boolean(m.problem), 'aria-label': `Install ${m.name}` })]
      const note = (text) => h('p', { className: 'msh-note' }, text)
      return h('li', { className: 'msh-card' },
        h('div', { className: 'msh-head' },
          h('div', { className: 'msh-name' }, m.name,
            m.already ? h(Tag, { tone: 'neutral' }, 'In your model picker') : m.loaded ? h(Tag, { tone: 'success' }, 'In memory') : m.downloaded && m.inPicker ? h(Tag, { tone: 'neutral' }, 'Ready') : m.downloaded ? h(Tag, { tone: 'neutral' }, 'Downloaded') : null,
            m.added ? h(Tag, { tone: 'quiet' }, 'Added by you, not tested') : null),
          buttons && h('div', { className: 'msh-acts' }, buttons)),
        m.removing ? null
          : m.downloaded ? (running ? h(Progress, { label: 'Updating', job }) : held ? h(Progress, { label: 'Update paused at', job }) : null)
          : running ? h(Progress, { label: 'Downloading', job })
          : held ? h(Progress, { label: 'Paused at', job })
          : m.step === 'engine' ? h(Progress, { label: engineHeld ? 'The engine download is paused at' : 'Setting up the engine first', job: engineJob })
          : m.step === 'paused' ? note('Paused.')
          : m.step === 'model' ? note('Starting the download.') : null,
        h('dl', { className: 'msh-facts' },
          ...(m.outside ? [['Context', [m.contextWindow ? size(m.contextWindow) : '', m.vision ? 'images' : ''].filter(Boolean).join(', ') || 'not known']] : [m.added ? ['From', h('a', { href: `https://huggingface.co/${m.added.repo}`, target: '_blank', rel: 'noreferrer' }, m.added.repo.split('/')[0])] : ['Speed', `${m.tokensPerSecond} tokens/s`], ['Download', gb(m.downloadGB)], ['Memory', (m.added ? 'about ' : '') + gb(m.memoryGB)], ['Context', `${Math.round(m.contextWindow / 1024)}K` + (m.vision ? ', images' : '')]]).map(([k, v]) => h('div', { key: k }, h('dt', null, k), h('dd', null, v)))),
        m.added && m.added.sizes.length > 1 && !m.removing ? h('div', { className: 'msh-size' }, h('span', null, 'Context size'),
          h(SegmentedControl, { id: `msh-size-${place}-${m.key}`, label: `Context size of ${m.name}`, value: String(m.contextWindow), disabled: busy || off, options: m.added.sizes.map(({ n, fits }) => ({ value: String(n), label: k(n), disabled: !fits, ...(fits ? {} : { title: 'Needs more memory than this computer has' }) })), onChange: (n) => act('context', m.key, Number(n)) })) : null,
        m.added && m.added.reload && !m.removing ? note('It is in memory with another context size. The new one applies the next time it loads; Free memory makes that the next message.') : null,
        m.added && m.added.hidden ? note('Another version of this model is only half downloaded. Until that has finished or been cancelled, Lemonade does not show this one.') : null,
        m.added && m.added.tools === false ? note(NO_TOOLS) : null,
        m.added && short(m.contextWindow) ? note(short(m.contextWindow)) : null,
        confirm === 'remove' && s.system && s.system.unseen ? h('p', { className: 'msh-warn' }, "Lemonade's model folder can't be read from here. If another program keeps files of this model in it, they are deleted too.") : null,
        m.removing ? note('Lemonade is deleting the files. A reply that is still running ends first.') : null,
        m.freeing && !m.removing ? note('Lemonade frees the memory when the running reply has ended.') : null,
        m.removeError ? h('p', { className: 'msh-err', role: 'alert' }, 'The files could not be deleted: ' + m.removeError) : null,
        m.filesGone ? h('p', { className: 'msh-warn' }, m.added && !m.added.returns ? 'It is still in the model picker, but its files are gone.' : 'It is still in the model picker, but its files are gone. A message to it would make Lemonade download it again.') : null,
        m.elsewhere && s.server.ok && !m.step && !m.removing ? h('p', { className: 'msh-warn msh-pre' }, m.downloaded ? `The model picker still has it at ${m.elsewhere}. Add to picker points it here.` : `The model picker has it at ${m.elsewhere}. Installing it here changes that. You can also take it out on the Models page.`) : null,
        m.problem ? h('p', { className: 'msh-warn' }, m.problem) : null,
        m.stopped ? h('p', { className: 'msh-err', role: 'alert' }, m.stopped) : null,
        failed ? h('p', { className: 'msh-err', role: 'alert' }, 'The download stopped: ' + (job.error || 'unknown reason') + '. What is already here is kept.') : null,
        error ? h('p', { className: 'msh-err', role: 'alert' }, error) : null)
    }

    /** The versions of the model a link leads to, the recommended one first, then by size. */
    function Versions({ found, take, busy }) {
      const first = (v) => (v.recommended ? 0 : v.name === found.wanted ? 1 : 2)
      return h('ul', { className: 'msh-rows' }, [...found.versions].sort((a, b) => first(a) - first(b) || a.downloadGB - b.downloadGB).map((v) => h('li', { key: v.name },
        h('div', null, h('b', null, v.name), v.recommended ? h(Tag, { tone: 'success' }, 'Recommended') : v.name === found.wanted ? h(Tag, { tone: 'neutral' }, 'From your link') : null,
          h('p', { className: 'msh-foot' }, `${gb(v.downloadGB)} download, about ${gb(v.memoryGB)} memory with ${k(v.context)} context`),
          v.problem ? h('p', { className: 'msh-warn' }, v.problem) : null),
        v.there ? h('span', { className: 'msh-foot' }, 'On this page') : h(Button, { size: 'sm', variant: v.recommended ? 'primary' : 'outline', disabled: busy || Boolean(v.problem), onClick: () => take(found.repo, v.name), 'aria-label': `Install ${v.name}` }, 'Install'))))
    }

    /** One group of popular models. Fetched when it is first shown; the server keeps it for a day. */
    function Popular({ kind, label, off, busy, choose, here }) {
      const [list, setList] = useState(null)
      const [error, setError] = useState(null)
      const [tries, setTries] = useState(0)
      useEffect(() => {
        if (off) return
        let shown = true
        setError(null)
        call('popular', { kind }).then((d) => { if (shown) setList(d) }, (e) => { if (shown) setError(e.message) })
        return () => { shown = false }
      }, [kind, off, tries])
      const day = (at) => new Date(at).toLocaleDateString('en-US', { month: 'long', day: 'numeric' })
      return h('div', { className: 'msh-found' },
        h('p', { className: 'msh-foot' }, label),
        !list && !error && !off ? h('p', { className: 'msh-note' }, 'Looking for models that fit this computer…') : null,
        error ? h('p', { className: 'msh-err', role: 'alert' }, error) : null,
        error && !list ? h('div', null, h(Button, { size: 'sm', variant: 'outline', onClick: () => setTries(tries + 1) }, 'Try again')) : null,
        list && list.stale ? h('p', { className: 'msh-note' }, `This list is from ${day(list.at)}. ${list.stale}`) : null,
        list && list.partial ? h('p', { className: 'msh-note' }, 'Hugging Face did not answer every question just now, so this list has gaps.') : null,
        list && !list.models.length && !list.partial ? h('p', { className: 'msh-note' }, 'None of them fits this computer.') : null,
        list && list.models.length ? h('ul', { className: 'msh-rows' }, list.models.map((m) => h('li', { key: m.repo },
          h('div', null, h('b', null, m.repo.split('/')[1].replace(/[-_.]GGUF$/i, '')), kind === 'uncensored' ? h(Tag, { tone: 'warning' }, 'Uncensored') : null, here.has(m.repo.toLowerCase()) ? h(Tag, { tone: 'neutral' }, 'On this page') : null,
            h('p', { className: 'msh-foot' }, `${m.repo.split('/')[0]}, ${m.downloads.toLocaleString('en-US')} downloads, about ${Math.max(1, Math.round(m.memoryGB))} GB memory`)),
          h(Button, { size: 'sm', variant: 'outline', disabled: busy || off, onClick: () => choose(m.repo), 'aria-label': `Show the versions of ${m.repo}` }, 'Versions')))) : null)
    }

    function AddByLink({ off, take, here }) {
      const [open, setOpen] = useState(false)
      const [link, setLink] = useState('')
      const [found, setFound] = useState(null)
      const [error, setError] = useState(null)
      const [busy, setBusy] = useState(false)
      const [uncensored, setUncensored] = useState(false)
      const [installing, setInstalling] = useState(false)
      const field = useRef(null)
      const choose = (repo) => { if (field.current && field.current.focus) field.current.focus(); look(repo) } // the button pressed is about to be hidden
      const turn = useRef(0) // an answer that comes after the field was changed is dropped
      const look = async (text) => {
        const mine = ++turn.current
        setBusy(true); setError(null); setFound(null); setLink(text)
        try { const answer = await call('lookup', { link: text }); if (mine === turn.current) setFound(answer) } catch (e) { if (mine === turn.current) setError(e.message) } finally { if (mine === turn.current) setBusy(false) }
      }
      const install = async (repo, version) => {
        const mine = ++turn.current // what the user types or looks up meanwhile stays
        setBusy(true); setInstalling(true); setError(null)
        try { await take(repo, version); if (mine === turn.current) { setFound(null); setLink('') } } catch (e) { if (mine === turn.current) setError(e.message) } finally { setInstalling(false); if (mine === turn.current) setBusy(false) }
      }
      return h('div', { className: 'msh-add' },
        open ? h('div', { className: 'msh-head' }, h('h2', null, 'Add from Hugging Face'), h(Button, { size: 'sm', variant: 'ghost', onClick: () => setOpen(false) }, 'Close'))
          : h('div', null, h(Button, { size: 'sm', variant: 'outline', onClick: () => setOpen(true) }, 'Add from Hugging Face')),
        open ? h('p', { className: 'msh-lead' }, "Paste the link of a model or choose one below. It is installed like the ones above, but I haven't tested it.") : null,
        open ? h('form', { className: 'msh-ask', onSubmit: (e) => { e.preventDefault(); if (link.trim() && !busy && !off) look(link) } },
          h(Input, { ref: field, value: link, placeholder: 'huggingface.co/owner/name', 'aria-label': 'Hugging Face link', spellCheck: false, autoComplete: 'off', onChange: (e) => { turn.current++; setBusy(false); setLink(e.target.value); setFound(null); setError(null) } }),
          h(Button, { type: 'submit', variant: 'outline', disabled: busy || off || !link.trim() }, busy && !found ? 'Looking…' : 'Look up')) : null,
        open && error ? h('p', { className: 'msh-err', role: 'alert' }, error) : null,
        open && found && found.others ? h('div', { className: 'msh-found' },
          h('p', { className: 'msh-foot' }, `${found.repo} has no files Lemonade can run. These are GGUF versions of it, made by others:`),
          h('ul', { className: 'msh-rows' }, found.others.map((o) => h('li', { key: o.repo }, h('div', null, h('b', null, o.repo), h('p', { className: 'msh-foot' }, `${o.downloads.toLocaleString('en-US')} downloads`)), h(Button, { size: 'sm', variant: 'outline', disabled: busy, onClick: () => look(o.repo), 'aria-label': `Look up ${o.repo}` }, 'Choose'))))) : null,
        open && found && found.versions ? h('div', { className: 'msh-found' },
          h('p', { className: 'msh-foot' }, found.repo + (found.vision ? ', takes images.' : '.')),
          found.tools !== false ? null : h('p', { className: 'msh-warn' }, NO_TOOLS),
          short(found.maxContext) ? h('p', { className: 'msh-warn' }, short(found.maxContext)) : null,
          found.versions.some((v) => !v.problem) ? null : h('p', { className: 'msh-warn' }, 'None of the versions fits this computer.'),
          h(Versions, { found, take: install, busy: busy || off })) : null,
        // The lists give way to what was chosen from them, and stay loaded behind it.
        open && (found || (busy && link)) ? h('div', null, h(Button, { size: 'sm', variant: 'ghost', disabled: installing, onClick: () => { turn.current++; setBusy(false); setFound(null); setLink(''); setError(null) } }, 'Back to the popular models')) : null,
        open ? h('div', { key: 'popular', className: 'msh-add', hidden: Boolean(found || (busy && link)) },
          h(Popular, { key: 'normal', kind: 'normal', label: 'Popular on Hugging Face in the last 30 days. Only models that fit this computer are shown.', off, busy, choose, here }),
          h('div', { className: 'msh-switch' }, h('span', null, 'Show uncensored versions'), h(Switch, { checked: uncensored, label: 'Show uncensored versions', onChange: setUncensored })),
          uncensored ? h(Popular, { key: 'uncensored', kind: 'uncensored', label: 'Changed by others so that they refuse less. That can also make a model worse.', off, busy, choose, here }) : null) : null)
    }

    /** The whole page. `place` is where it stands: with Settings open over the main area it is there twice. */
    function Shelf({ place }) {
      const [s, setS] = useState(null)
      const [failure, setFailure] = useState(null)
      const [busy, setBusy] = useState({})
      const [errors, setErrors] = useState({})
      const acting = useRef(0) // actions under way; a poll that comes back meanwhile is older than their answer
      const load = useCallback(() => call('state').then((d) => { if (!acting.current) { setS(d); setFailure(null) } }, (e) => setFailure(e.message)), [])
      const active = s && s.server.ok && (s.server.busy || s.models.some((m) => (m.job && m.job.running) || m.step === 'engine' || m.step === 'model' || m.removing || m.freeing))
      useEffect(() => { load(); const t = setInterval(load, active ? 1500 : 5000); return () => clearInterval(t) }, [load, active])
      const act = useCallback(async (action, key, value) => {
        acting.current++; setBusy((b) => ({ ...b, [key]: true })); setErrors((e) => ({ ...e, [key]: null }))
        try { setS(await call('act', { action, key, value })) } catch (e) { setErrors((x) => ({ ...x, [key]: e.message })) } finally { acting.current--; setBusy((b) => ({ ...b, [key]: false })) }
      }, [])
      const take = useCallback(async (repo, version) => {
        acting.current++
        try { setS(await call('act', { action: 'take', repo, version })) } finally { acting.current-- }
      }, [])
      // Trouble with the Halogen engine matters only when a card here still needs it.
      const engines = s ? [s.models.some((m) => !m.added && !m.already) ? s.engine : null, s.llama] : []
      return h('section', { className: 'msh', 'aria-label': 'Local models' },
        h('div', null, h(place === 'main' ? 'h1' : 'h2', null, 'Local models'), h('p', { className: 'msh-lead' }, 'These run on this computer: free, private, and offline once downloaded. Install one and it appears in the model picker.')),
        failure ? h('p', { className: 'msh-err', role: 'alert' }, failure) : null,
        s && !s.server.ok && s.server.needsKey ? h('div', { className: 'msh-box' },
          h('p', null, 'Lemonade at ', h('code', null, s.server.base), ' asks for an API key, and dsh has none or a different one.'),
          h('p', null, 'Start dsh with ', h('code', null, 'LEMONADE_API_KEY'), ' set to the key Lemonade was given. The models you already added use it too.')) : null,
        s && !s.server.ok && !s.server.needsKey ? h('div', { className: 'msh-box' },
          h('p', null, 'Lemonade, the program that downloads and runs the models, is not answering at ', h('code', null, s.server.base), '. Start it, and this page picks it up within a few seconds.'),
          h('p', null, 'Installed but stopped: ', h('code', null, 'sudo systemctl start lemond'), '. Not installed yet: ', h('a', { href: 'https://lemonade-server.ai', target: '_blank', rel: 'noreferrer' }, 'lemonade-server.ai'), ' has packages for Ubuntu, Debian, Fedora and Arch.')) : null,
        s && s.server.ok && s.server.busy ? h('div', { className: 'msh-box' }, h('p', null, 'Lemonade is busy: it waits for a running reply to end before it lets go of a model. ' + (s.server.known ? 'Until then the cards show what was known a moment ago.' : 'What is installed shows here once it answers again.'))) : null,
        s && s.server.ok && s.server.tooOld ? h('div', { className: 'msh-box' }, h('p', null, `${s.server.version ? 'Lemonade ' + String(s.server.version).split('~')[0] : 'This Lemonade'} is too old for this page. Update it to ${s.server.oldest} or later.`)) : null,
        s ? engines.map((e, i) => e && e.state === 'action_required' ? h('div', { key: 'a' + i, className: 'msh-box' },
          h('p', null, 'The engine cannot be set up yet. Lemonade says:'),
          e.message ? h('p', { className: 'msh-pre' }, e.message) : null,
          e.action ? h('p', { className: 'msh-pre' }, e.action) : null) : null) : null,
        s ? engines.map((e, i) => e && e.job && e.job.status === 'error' ? h('p', { key: 'e' + i, className: 'msh-err', role: 'alert' }, 'The engine could not be set up: ' + (e.job.error || 'unknown reason')) : null) : null,
        s ? h('ul', { className: 'msh-list' }, s.models.map((m) => h(Card, { key: m.key, place, m, s, act, busy: Boolean(busy[m.key]), error: errors[m.key] }))) : failure ? null : h('p', { className: 'msh-lead' }, 'Looking at this computer…'),
        s && !s.server.tooOld ? h(AddByLink, { off: !s.server.ok || Boolean(s.server.busy), take, here: new Set(s.models.filter((m) => m.added).map((m) => m.added.repo.toLowerCase())) }) : null,
        s && s.system ? h('p', { className: 'msh-foot' },
          `This computer: ${s.system.gpu || 'no supported GPU'}, ${Math.round(s.system.memoryGB)} GB memory, ${Math.round(s.system.freeGB)} GB free disk. `,
          'One model is in memory at a time. The first message after a switch waits while the model loads, up to a few minutes for Flash-Next. The speeds were measured on a Ryzen AI Max+ 395 with 128 GB. ',
          'The two tested models use the Halogen engine, which is free but not open source', s.engine.license ? [' (', h('a', { key: 'l', href: s.engine.license, target: '_blank', rel: 'noreferrer' }, 'licence'), ')'] : null, '.') : null)
    }

    const Section = () => h(Shelf, { place: 'settings' })
    const Page = () => h('div', { className: 'msh-page' }, h(Shelf, { place: 'main' }))
    const Icon = ({ size }) => h(Glyph, { size })

    return {
      name: 'dsh-local-shelf',
      inject: ['slots'],
      apply(ctx) {
        ctx.effect(() => {
          const style = document.createElement('style')
          style.dataset.localShelf = ''
          style.textContent = css
          document.head.append(style)
          return () => style.remove()
        }, 'local-shelf: stylesheet')
        ctx.slots.inject('settings.section', () => ctx.slots.register({ name: 'settings.section', id: 'local-shelf', order: 12, label: () => 'Local models', inject: () => ({}) }, Section))
        // The entry selects the page of the same name, so the page comes first. Order: Plugins has 0, Automation tasks 10.
        ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: 'local-shelf', inject: () => ({}) }, Page))
        ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({ name: 'sidebar.panellist', id: 'local-shelf', order: 5, label: () => 'Local models' }, Icon))
      },
    }
  },
})
