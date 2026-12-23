// Wavecom Play, 2026-12-21, GPL-3.0-or-later
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { stripTypeScriptTypes } from "node:module"
import test from "node:test"
import { setImmediate } from "node:timers/promises"
import { compileFunction } from "node:vm"
import { hu, playbackText } from "../web/locales/hu.ts"
import { exitReason, isExpiry } from "../web/wavecom/exit.ts"
import { playbackView, receivePlayback, remaining, watchPlaybackTime } from "../web/wavecom/time.ts"

test("A bontás előtti RTC állapot csak az általános hibát pontosítja", () => {
    assert.equal(exitReason("fatal", "failed"), "rtc_failed")
    assert.equal(exitReason("fatal", "closed"), "rtc_closed")
    assert.equal(exitReason("fatal", "disconnected"), "fatal")
    for (const reason of ["user", "unload", "stream_ended", "stream_error", "ice_failed", "expired"]) {
        assert.equal(exitReason(reason, "closed"), reason)
    }
})

test("Lejáratot csak az azonos eredetű szülő pontos üzenete jelez", () => {
    const origin = "https://player.example"
    const win = { parent: {}, location: { origin } }
    const event = { source: win.parent, origin, data: { type: "playback_expired" } }
    assert.ok(isExpiry(win, event))
    for (const change of [{ source: {} }, { origin: "null" }, { data: { ...event.data, extra: true } }, { data: { type: "player_exit" } }]) {
        assert.equal(isExpiry(win, { ...event, ...change }), false)
    }
    win.parent = win
    assert.equal(isExpiry(win, { ...event, source: win }), false)
})

const time = { type: "playback_time", until: 1_800_000_000_000, seq: 1, remainingMs: 600_000 }
const schedule = { type: "save_schedule", until: time.until, thresholds: [10, 2] }
const notice = { type: "save_notice", until: time.until, thresholds: [10] }
const sample = receivePlayback(undefined, time, 0)
const scheduled = receivePlayback(sample, schedule, 0)
const warning = receivePlayback(scheduled, notice, 0)

test("Csak a pontos saját mezőket tartalmazó üzenet érvényes", () => {
    for (const [before, message] of [[undefined, time], [sample, schedule], [scheduled, notice]]) {
        for (const data of [null, 1, JSON.stringify(message), Object.assign([], message),
            { ...message, type: "unknown" }, { ...message, extra: true },
            Object.defineProperty({ ...message }, "extra", { value: true })]) {
            assert.equal(receivePlayback(before, data, 0), before)
        }
        for (const key of Object.keys(message)) {
            const missing = { ...message }
            delete missing[key]
            assert.equal(receivePlayback(before, missing, 0), before)
            const inherited = Object.assign(Object.create({ [key]: message[key] }), missing, { extra: 1 })
            assert.equal(receivePlayback(before, inherited, 0), before)
        }
    }
})

test("A sorszám és a lejárat pozitív, a maradék nemnegatív biztonságos egész", () => {
    for (const field of ["seq", "until", "remainingMs"]) {
        const invalid = [-1, 0.1, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1, "1", true, null]
        if (field !== "remainingMs") invalid.push(0)
        for (const value of invalid) {
            assert.equal(receivePlayback(undefined, { ...time, [field]: value }, 0), undefined)
        }
    }
    const max = Number.MAX_SAFE_INTEGER
    const zero = receivePlayback(undefined, { ...time, seq: max, until: max, remainingMs: 0 }, 0)
    assert.equal(remaining(zero, 10), 0)
})

test("A sorszám ugorhat, visszalépni vagy ismételni más lejárattal sem lehet", () => {
    const fresh = receivePlayback(sample, { ...time, seq: 9 }, 200)
    assert.equal(fresh.seq, 9)
    for (const seq of [1, 8, 9]) {
        assert.equal(receivePlayback(fresh, { ...time, seq, until: time.until + 1 }, 300), fresh)
    }
})

test("Azonos lejáratnál a már csökkentett maradék a felső határ", () => {
    const next = receivePlayback(sample, { ...time, seq: 2, remainingMs: 700_000 }, 1500.5)
    assert.equal(remaining(next, 2000.75), 597_999.25)
    const shorter = receivePlayback(next, { ...time, seq: 3, remainingMs: 100 }, 3000)
    assert.equal(remaining(shorter, 3050), 50)
    const expired = receivePlayback(shorter, { ...time, seq: 4 }, 4000)
    assert.equal(remaining(expired, 5000), 0)
})

test("Ütemezés nélkül is van idő, helyi küszöbátlépés nem jelez", () => {
    assert.deepEqual(playbackView(undefined, 0), { remainingMs: null, saving: false })
    for (const state of [sample, scheduled]) {
        assert.deepEqual(playbackView(state, 510_000), { remainingMs: 90_000, saving: false })
    }
})

test("Csak a mintához illő ütemezés után érkezhet hozzá tartozó jelzés", () => {
    assert.equal(receivePlayback(undefined, schedule, 0), undefined)
    assert.equal(receivePlayback(sample, notice, 0), sample)
    assert.equal(receivePlayback(sample, { ...schedule, until: 1 }, 0), sample)
    assert.equal(receivePlayback(scheduled, { ...notice, until: 1 }, 0), scheduled)
    for (const thresholds of [[], [9], [10, 5, 2]]) {
        assert.equal(receivePlayback(scheduled, { ...notice, thresholds }, 0), scheduled)
    }
})

test("A küszöbök tömör, szigorúan csökkenő perclistát alkotnak 1 és 525600 között", () => {
    for (const thresholds of [null, "10", {}, [0], [-1], [1.5], [NaN], [Infinity], [525601],
        ["10"], [2, 10], [10, 10], [10, , 2], Object.assign([10], { extra: 1 })]) {
        for (const message of [schedule, notice]) {
            assert.equal(receivePlayback(scheduled, { ...message, thresholds }, 0), scheduled)
        }
    }
    const bounds = receivePlayback(sample, { ...schedule, thresholds: [525600, 1] }, 0)
    assert.deepEqual([...bounds.schedule], [525600, 1])
})

test("Az üres ütemezés elrejti és kikapcsolja a jelzést", () => {
    const off = receivePlayback(warning, { ...schedule, thresholds: [] }, 1)
    assert.equal(playbackView(off, 2).saving, false)
    assert.equal(receivePlayback(off, notice, 3), off)
})

test("A 12 másodpercet sem új minta, sem ismételt jelzés nem indítja újra", () => {
    const next = receivePlayback(warning, { ...time, seq: 2 }, 5000)
    assert.equal(receivePlayback(next, notice, 8000), next)
    assert.equal(playbackView(next, 11_999).saving, true)
    assert.equal(playbackView(next, 12_000).saving, false)
    assert.equal(receivePlayback(next, notice, 13_000), next)
})

test("Az összevont utolsó jelzés a ténylegesen hátralévő idővel marad látható", () => {
    const combined = receivePlayback(scheduled, { ...notice, thresholds: [10, 2] }, 490_000)
    assert.deepEqual(playbackView(combined, 550_000), { remainingMs: 50_000, saving: true })
    assert.deepEqual(playbackView(combined, 600_000), { remainingMs: 0, saving: false })
})

test("Egyetlen beállított küszöb is utolsónak számít", () => {
    const one = receivePlayback(sample, { ...schedule, thresholds: [10] }, 0)
    assert.equal(playbackView(receivePlayback(one, notice, 0), 30_000).saving, true)
})

test("Ütemezésváltáskor csak a még látható, továbbra is beállított jelzés marad meg", () => {
    const onlyTen = { ...schedule, thresholds: [10] }
    const pinned = receivePlayback(warning, onlyTen, 5000)
    assert.equal(playbackView(pinned, 15_000).saving, true)
    const changed = receivePlayback(pinned, schedule, 15_000)
    assert.equal(playbackView(changed, 15_000).saving, false)
    const expired = receivePlayback(warning, onlyTen, 15_000)
    assert.equal(playbackView(expired, 15_000).saving, false)
    const removed = receivePlayback(warning, { ...schedule, thresholds: [5, 2] }, 5000)
    assert.equal(playbackView(removed, 5000).saving, false)
})

test("Későn érkező korábbi küszöb sem rövidíti meg az utolsó jelzést", () => {
    const last = receivePlayback(scheduled, { ...notice, thresholds: [2] }, 500_000)
    const late = receivePlayback(last, notice, 501_000)
    assert.equal(playbackView(late, 530_000).saving, true)
})

test("Új jelzés után a még látható korábbi küszöb ütemezésváltáskor is megmarad", () => {
    const both = receivePlayback(warning, { ...notice, thresholds: [2] }, 2000)
    assert.deepEqual([...both.notice.keys()], [10, 2])
    const onlyTen = receivePlayback(both, { ...schedule, thresholds: [10] }, 3000)
    assert.equal(playbackView(onlyTen, 60_000).saving, true)
    const later = receivePlayback(warning, { ...notice, thresholds: [2] }, 20_000)
    assert.deepEqual([...later.notice.keys()], [2])
})

test("Új jelzés nem indítja újra a korábbi küszöb 12 másodpercét", () => {
    const wide = receivePlayback(sample, { ...schedule, thresholds: [10, 5, 2] }, 0)
    const ten = receivePlayback(wide, notice, 0)
    const five = receivePlayback(ten, { ...notice, thresholds: [5] }, 11_000)
    const removed = receivePlayback(five, schedule, 11_500)
    assert.equal(playbackView(removed, 11_999).saving, true)
    assert.equal(playbackView(removed, 12_000).saving, false)
    assert.equal(playbackView(five, 22_999).saving, true)
})

test("Hosszabbítás és visszavonás után is új ütemezés kell, ugyanaz a küszöb újra jelezhet", () => {
    const longer = receivePlayback(warning, { ...time, seq: 2, until: time.until + 100, remainingMs: 700_000 }, 100)
    assert.deepEqual(playbackView(longer, 100), { remainingMs: 700_000, saving: false })
    assert.equal(receivePlayback(longer, { ...notice, until: longer.until }, 100), longer)
    const original = receivePlayback(longer, { ...time, seq: 3 }, 200)
    assert.equal(receivePlayback(original, notice, 200), original)
    const again = receivePlayback(receivePlayback(original, schedule, 200), notice, 201)
    assert.equal(playbackView(again, 202).saving, true)
})

test("A magyar időszöveg két perc alatt másodpercet is mutat", () => {
    for (const [ms, label] of [[null, "Idő frissítése…"], [2_520_000, "Hátralévő idő: 42 perc"],
        [2_460_001, "Hátralévő idő: 42 perc"], [120_000, "Hátralévő idő: 2 perc"],
        [119_000, "Hátralévő idő: 1 perc 59 másodperc"], [60_000, "Hátralévő idő: 1 perc 0 másodperc"],
        [59_000, "Hátralévő idő: 59 másodperc"], [1, "Hátralévő idő: 1 másodperc"],
        [0, "Hátralévő idő: 0 másodperc"]]) {
        assert.equal(playbackText.time(ms), label)
    }
    assert.equal(`${playbackText.save} ${playbackText.left(600_000)}`, "Mentsd el a játékot! Még 10 perc van hátra.")
    assert.equal(playbackText.left(75_000), "Még 1 perc 15 másodperc van hátra.")
    assert.equal(playbackText.left(4_001), "Még 5 másodperc van hátra.")
})

function frame(t) {
    const origin = "https://example.org"
    const parent = { postMessage: t.mock.fn() }
    const win = Object.assign(new EventTarget(), {
        parent,
        setInterval: t.mock.fn(() => 42),
        clearInterval: t.mock.fn(),
    })
    const doc = new EventTarget()
    Object.assign(globalThis, { window: win, document: doc, location: { origin } })
    t.after(() => {
        delete globalThis.window
        delete globalThis.document
        delete globalThis.location
    })
    function send(data, source = parent, from = origin) {
        win.dispatchEvent(Object.assign(new Event("message"), { data, source, origin: from }))
    }
    return { win, doc, parent, origin, send }
}

// A böngészős importok és a generált kötések nélkül futtatjuk a valódi indítási és kilépési ágakat.
const streamSource = readFileSync(new URL("../web/stream.ts", import.meta.url), "utf8")
const loadViewer = compileFunction(stripTypeScriptTypes(
    streamSource.slice(streamSource.indexOf("function notifyExit"), streamSource.indexOf("class ViewerSidebar"))
) + "\nreturn ViewerApp", ["controls", "I", "buildUrl", "uniffiInitAsync", "apiAuthenticate", "apiGetRole"])

function viewer(t, stop = async () => true) {
    window.requestAnimationFrame = () => {}
    // Csak az indítási próbák engedik tovább a hitelesítést.
    const auth = Promise.withResolvers()
    const ended = t.mock.fn()
    const ViewerApp = loadViewer({ ended }, hu, path => path, () => {}, () => auth.promise, () => ({}))
    const app = Object.create(ViewerApp.prototype)
    app.stream = { stop: t.mock.fn(stop) }
    return { app, ended, auth }
}

test("Sikertelen hitelesítés, hiányzó gyökérelem vagy indítási adat esetén az ok fatal", async t => {
    const { doc, parent, origin } = frame(t)
    for (const [authenticated, root, message] of [
        [false, null, "Nem sikerült kapcsolódni. Indítsd újra a játékot az ügyfélkapuból."],
        [true, null, hu.stream.rootNotFound],
        [true, {}, hu.stream.missingHostOrApp],
    ]) {
        doc.getElementById = () => root
        const { auth, ended } = viewer(t)
        auth.resolve(authenticated)
        await setImmediate()
        assert.deepEqual(ended.mock.calls[0].arguments, [message])
        assert.deepEqual(parent.postMessage.mock.calls.map(call => call.arguments), [[{ type: "player_exit", reason: "fatal" }, origin]])
        parent.postMessage.mock.resetCalls()
    }
})

test("A player_exit pontosan a típust és az okot küldi a saját eredetre", async t => {
    const { parent, origin } = frame(t)
    for (const reason of ["user", "unload", "stream_ended", "stream_error", "fatal", "rtc_failed", "rtc_closed", "ice_failed", "expired"]) {
        const { app } = viewer(t)
        await app.exit(reason)
        assert.deepEqual(parent.postMessage.mock.calls.map(call => call.arguments), [[{ type: "player_exit", reason }, origin]])
        parent.postMessage.mock.resetCalls()
    }
})

test("Csak a már kapcsolódott WebRTC sikertelen állapota kérhet visszacsatlakozást", async t => {
    const { parent, origin } = frame(t)
    const transport = readFileSync(new URL("../web/stream/transport/webrtc.ts", import.meta.url), "utf8")
    const stream = readFileSync(new URL("../web/stream/index.ts", import.meta.url), "utf8")
    const stateChange = transport.slice(transport.indexOf("private wasConnected"), transport.indexOf("// -- Trickle Ice"))
    const start = stream.slice(stream.indexOf("async startConnection()"), stream.indexOf("private transport:"))
    const Peer = compileFunction(`${stripTypeScriptTypes(`class Peer { ${stateChange} }`)}\nreturn Peer`, ["exitReason"])(exitReason)
    const Session = compileFunction(`${stripTypeScriptTypes(`class Session { ${start} }`)}\nreturn Session`)()
    for (const [connected, state, reason] of [[false, "failed", "fatal"], [true, "closed", "fatal"], [true, "failed", "rtc_failed"]]) {
        const { app } = viewer(t)
        const peer = new Peer()
        peer.peer = { connectionState: "connected" }
        peer.generateConnectData = async () => ({})
        if (connected) peer.onStateChange()
        const session = new Session()
        session.settings = { dataTransport: "webrtc" }
        session.eventTarget = new EventTarget()
        session.eventTarget.addEventListener("stream-info", event => app.onInfo(event))
        session.debugLog = (_, additional) => app.onInfo({ detail: { type: "addDebugLine", additional } })
        session.tryWebRTCTransport = () => new Promise(resolve => {
            peer.onclose = resolve
            peer.peer.connectionState = state
            peer.onStateChange()
        })
        await session.startConnection()
        await setImmediate()
        assert.deepEqual(app.stream.stop.mock.calls[0].arguments, [reason])
        assert.deepEqual(parent.postMessage.mock.calls.map(call => call.arguments), [[{ type: "player_exit", reason }, origin]])
        parent.postMessage.mock.resetCalls()
    }
})

test("Az adatfolyam vége és a kapcsolathiba eltérő okot és szöveget kap", async t => {
    const { parent, origin } = frame(t)
    for (const [detail, reason] of [
        [{ type: "streamEnded", graceful: true }, "stream_ended"],
        [{ type: "streamEnded", graceful: false }, "stream_error"],
        [{ type: "addDebugLine", additional: { type: "fatal" } }, "fatal"],
        [{ type: "addDebugLine", additional: { type: "fatalDescription" } }, "fatal"],
    ]) {
        const { app, ended } = viewer(t)
        app.onInfo({ detail })
        await setImmediate()
        assert.deepEqual(parent.postMessage.mock.calls[0].arguments, [{ type: "player_exit", reason }, origin])
        assert.match(ended.mock.calls[0].arguments[0], reason === "stream_ended" ? /A lejátszás véget ért/ : /Megszakadt a kapcsolat/)
        parent.postMessage.mock.resetCalls()
    }
})

test("Sikertelen bontás után is csak egyszer, az első okkal jelez", async t => {
    const { parent, origin } = frame(t)
    const stop = Promise.withResolvers()
    const { app } = viewer(t, () => stop.promise)
    const exiting = app.exit("stream_error")
    await app.exit()
    assert.equal(parent.postMessage.mock.callCount(), 0)
    stop.reject(new Error())
    await exiting
    await app.exit("fatal")
    assert.equal(app.stream.stop.mock.callCount(), 1)
    assert.deepEqual(parent.postMessage.mock.calls.map(call => call.arguments), [[{ type: "player_exit", reason: "stream_error" }, origin]])
})

test("Önálló lapon nincs player_exit", async t => {
    const { win } = frame(t)
    win.parent = win
    win.postMessage = assert.fail
    await viewer(t).app.exit()
})

test("A fogadó már működik az egyszeri player_ready elküldésekor", t => {
    const { parent, origin, send } = frame(t)
    parent.postMessage.mock.mockImplementation(() => send(time))
    let view
    const stop = watchPlaybackTime(next => { view = next })
    assert.ok(view.remainingMs > 0)
    send(schedule)
    send(notice)
    assert.equal(view.saving, true)
    assert.equal(parent.postMessage.mock.callCount(), 1)
    assert.deepEqual(parent.postMessage.mock.calls[0].arguments, [{ type: "player_ready" }, origin])
    stop()
})

test("Az ablak és az eredet külön is egyezzen", t => {
    const { send, parent } = frame(t)
    let view
    const stop = watchPlaybackTime(next => { view = next })
    send(time, {})
    send(time, null)
    send(time, parent, "https://example.org:8443")
    assert.equal(view.remainingMs, null)
    send(time)
    send(schedule)
    send(notice, {})
    send(notice, parent, "null")
    assert.equal(view.saving, false)
    send(notice)
    assert.equal(view.saving, true)
    stop()
})

test("Visszatéréskor azonnal újraszámol, bontáskor megszűnik a figyelés és az időzítés", t => {
    const { win, doc, send } = frame(t)
    let now = 100
    t.mock.method(performance, "now", () => now)
    const views = []
    const stop = watchPlaybackTime(view => views.push(view))
    send(time)
    send(schedule)
    send(notice)
    now += 90_000
    doc.dispatchEvent(new Event("visibilitychange"))
    assert.deepEqual(views.at(-1), { remainingMs: 510_000, saving: false })
    send({ ...notice, thresholds: [2] })
    assert.equal(views.at(-1).saving, true)
    stop()
    assert.deepEqual(views.at(-1), { remainingMs: null, saving: false })
    assert.deepEqual(win.clearInterval.mock.calls[0].arguments, [42])
    const count = views.length
    send(time)
    doc.dispatchEvent(new Event("visibilitychange"))
    assert.equal(views.length, count)
})

test("Önálló lapon nem indul figyelés vagy időzítés", t => {
    const { win } = frame(t)
    for (const parent of [win, null]) {
        win.parent = parent
        assert.equal(watchPlaybackTime(assert.fail), undefined)
    }
    assert.equal(win.setInterval.mock.callCount(), 0)
})
