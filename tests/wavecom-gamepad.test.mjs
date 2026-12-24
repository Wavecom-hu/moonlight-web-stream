import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { stripTypeScriptTypes } from "node:module"
import test from "node:test"
import { compileFunction } from "node:vm"

// The W3C standard layout starts with the bottom, right, left and top buttons.
test("face buttons keep their position", () => {
    const source = readFileSync(new URL("../web/stream/gamepad.ts", import.meta.url), "utf8")
    const list = source.match(/STANDARD_BUTTONS[^=]*= \[([\s\S]*?)\n\]/)[1]
    const names = [...list.matchAll(/^\s*"(\w+)"/gm)].map(match => match[1])
    assert.deepEqual(names.slice(0, 6), ["a", "b", "x", "y", "lb", "rb"])
})

function slice(file, start, end) {
    const source = readFileSync(new URL(`../web/${file}.ts`, import.meta.url), "utf8")
    const from = source.indexOf(start)
    return source.slice(from, end && source.indexOf(end, from))
}

const loadControls = compileFunction(stripTypeScriptTypes(slice("wavecom/controls", "function createControls")) +
    "\nreturn createControls(() => {})", ["document", "window", "navigator", "MediaStream", "HTMLMediaElement",
    "watchPlaybackTime", "license", "WAVECOM_SOURCE_URL"])
const interaction = slice("stream/audio/audio_element", "onUserInteraction()", "mount(")
const loadAudio = compileFunction("return " + stripTypeScriptTypes(`({ audioElement, ${interaction} })`), ["audioElement"])
const update = slice("stream", "    onGamepadUpdate() {", "// Fullscreen")
const loadViewer = compileFunction("return " + stripTypeScriptTypes(`({${update}})`), ["window", "controls"])

function player(t, allowed) {
    const noop = () => {}
    const button = { hidden: true }
    const element = { classList: { add: noop }, setAttribute: noop, addEventListener: noop, querySelector: () => ({}), close: noop }
    const audio = Object.assign(new EventTarget(), {
        muted: true, paused: true, volume: 1, readyState: 4,
        play: t.mock.fn(async () => {
            if (!allowed) throw new DOMException("", "NotAllowedError")
            audio.paused = false
            audio.dispatchEvent(new Event("playing"))
        }),
    })
    const elements = { "audio.audio-stream": audio, "#wc-confirm": { close: noop } }
    const doc = {
        body: { classList: { toggle: noop } }, addEventListener: noop, createElement: () => element,
        getElementById: id => id === "wc-audio" ? button : element, querySelectorAll: () => [],
        querySelector: selector => selector in elements ? elements[selector] : element,
    }
    const win = { addEventListener: noop, setTimeout: noop, clearTimeout: noop, requestAnimationFrame: noop }
    const pad = {}
    const getGamepads = t.mock.fn(() => [null, pad])
    const controls = loadControls(doc, win, { getGamepads }, class {}, { HAVE_FUTURE_DATA: 3 }, noop)
    const viewer = loadViewer(win, controls)
    viewer.stream = { getInput: () => ({ onGamepadUpdate: noop }) }
    const audioPlayer = loadAudio(audio)
    const enableAudio = t.mock.fn(() => audioPlayer.onUserInteraction())
    controls.connected({ focusGame: noop, enableAudio })
    function frame(first, second = false) {
        pad.buttons = [{ pressed: first }, { pressed: second }]
        viewer.onGamepadUpdate()
    }
    return { elements, audio, button, getGamepads, controls, enableAudio, frame }
}

test("Kapcsolódáskor azonnal elindul a hang, rejtett hanggombnál nincs kontrolleres próba", t => {
    const { audio, button, frame, enableAudio, getGamepads } = player(t, true)
    assert.equal(audio.play.mock.callCount(), 1)
    assert.equal(audio.muted, false)
    assert.equal(button.hidden, true)
    frame(true)
    assert.equal(getGamepads.mock.callCount(), 0)
    assert.equal(enableAudio.mock.callCount(), 1)
})

test("Elutasítás után látszik a hanggomb, új lenyomásonként egy próba jár", async t => {
    const { audio, button, frame, controls } = player(t, false)
    assert.equal(audio.play.mock.callCount(), 1)
    await Promise.resolve()
    audio.dispatchEvent(new Event("volumechange"))
    assert.equal(button.hidden, false)
    frame(true)
    frame(true)
    assert.equal(audio.play.mock.callCount(), 2)
    frame(false)
    frame(true)
    assert.equal(audio.play.mock.callCount(), 3)
    frame(true, true)
    frame(true, true)
    assert.equal(audio.play.mock.callCount(), 4)
    button.hidden = true
    frame(true)
    button.hidden = false
    frame(true)
    assert.equal(audio.play.mock.callCount(), 4)
    controls.ended("")
    assert.equal(button.hidden, true)
    frame(false, true)
    assert.equal(audio.play.mock.callCount(), 4)
})

test("Új kapcsolódáskor csak az aktuális hangforrás számít, a párbeszédablak megtartja a fókuszt", t => {
    const { elements, audio, button, controls } = player(t, false)
    const context = Object.assign(new EventTarget(), { state: "suspended" })
    elements["audio.audio-stream"] = null
    elements["#wc-confirm"].open = true
    const enableAudio = t.mock.fn()
    controls.connected({ focusGame: assert.fail, enableAudio }, context)
    assert.equal(enableAudio.mock.callCount(), 1)
    assert.equal(button.hidden, false)
    context.state = "running"
    context.dispatchEvent(new Event("statechange"))
    assert.equal(button.hidden, true)
    audio.dispatchEvent(new Event("pause"))
    assert.equal(button.hidden, true)
})
