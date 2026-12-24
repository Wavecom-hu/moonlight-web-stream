// Wavecom Play, 2026-12-21, GPL-3.0-or-later
import license from "../../LICENSE"
import { playbackText } from "../locales/hu"
import { watchPlaybackTime } from "./time"

declare const WAVECOM_SOURCE_URL: string

type PlayerActions = {
    focusGame(): void
    releaseKeys(): void
    enableAudio(): void
    toggleFullscreen(): void
    exit(): void
}

export function createControls(stopPropagationOn: (element: HTMLElement) => void) {
    const status = document.getElementById("wc-status")!
    const bar = document.getElementById("wc-bar")!
    const toggle = document.getElementById("wc-toggle")!
    const actions = document.getElementById("wc-actions")!
    const audioButton = document.getElementById("wc-audio")!
    const time = document.getElementById("wc-time")!
    const save = document.getElementById("wc-save")!
    const left = document.createElement("span")
    left.setAttribute("aria-live", "off")
    const fullscreen = document.getElementById("wc-fullscreen")!
    const about = document.querySelector<HTMLDialogElement>("#wc-about")!
    const confirm = document.querySelector<HTMLDialogElement>("#wc-confirm")!
    let player: PlayerActions | undefined
    let timer: number | undefined
    const padPressed: boolean[][] = []
    let audioEvents: AbortController | undefined
    let stopTime: (() => void) | undefined

    for (const element of document.querySelectorAll<HTMLElement>(".wc")) {
        stopPropagationOn(element)
        element.addEventListener("paste", event => event.stopPropagation())
        element.addEventListener("focusin", () => player?.releaseKeys())
    }

    about.querySelector("pre")!.textContent = license
    about.querySelector("a")!.href = WAVECOM_SOURCE_URL
    document.getElementById("wc-address")!.textContent = WAVECOM_SOURCE_URL
    for (const button of document.querySelectorAll(".wc-source")) {
        button.addEventListener("click", () => about.showModal())
    }
    document.getElementById("wc-close")!.onclick = () => about.close()
    document.getElementById("wc-exit")!.onclick = () => confirm.showModal()
    document.getElementById("wc-continue")!.onclick = () => confirm.close()
    document.getElementById("wc-leave")!.onclick = () => {
        confirm.close()
        player?.exit()
    }

    function hideGameCursor() {
        document.body.classList.toggle("wc-cursor-hidden", !!player)
    }
    function hide(restoreFocus = true) {
        window.clearTimeout(timer)
        actions.hidden = bar.hidden = true
        hideGameCursor()
        toggle.setAttribute("aria-expanded", "false")
        if (restoreFocus) player?.focusGame()
    }
    function reveal(showCursor = false) {
        if (!player || about.open || confirm.open) return
        bar.hidden = false
        if (showCursor) document.body.classList.remove("wc-cursor-hidden")
        window.clearTimeout(timer)
        timer = window.setTimeout(() => {
            if (!bar.contains(document.activeElement) && !about.open && !confirm.open) {
                hide(false)
            }
        }, 3000)
    }
    function toggleBar() {
        if (!actions.hidden) return hide()
        reveal()
        actions.hidden = false
        toggle.setAttribute("aria-expanded", "true")
        fullscreen.focus()
    }
    toggle.onclick = toggleBar
    bar.addEventListener("focusout", () => {
        if (!bar.hidden) reveal()
    })
    window.addEventListener("pointermove", event => {
        if (event.pointerType === "mouse" && !document.pointerLockElement) reveal(true)
    }, true)
    document.addEventListener("pointerlockchange", () => {
        if (document.pointerLockElement) hideGameCursor()
    })
    window.addEventListener("touchstart", () => reveal(), { capture: true, passive: true })
    confirm.onclose = () => hide()
    about.onclose = () => hide()
    fullscreen.onclick = () => {
        player?.toggleFullscreen()
        hide()
    }
    document.addEventListener("fullscreenchange", () => {
        fullscreen.textContent = document.fullscreenElement ? "Vissza ablakba" : "Teljes képernyő"
    })

    // A böngésző a teljes képernyő kérésekor felhasználhatja a gesztust.
    // A hangot előtte, a vezérlőkön és a játékterületen is próbáljuk indítani.
    function enableAudio() {
        if (!audioButton.hidden) player?.enableAudio()
    }
    for (const event of ["mousedown", "touchend", "keydown", "click"]) {
        window.addEventListener(event, e => {
            // A hanggomb az egér felengedése előtt ne tűnjön el.
            if (e.target !== audioButton || event === "click" || event === "keydown") enableAudio()
        }, true)
    }

    // A fókusz már a helyben lenyomott billentyű felengedése előtt visszatérhet a játékra.
    const localKeys = new Set<string>()
    window.addEventListener("keydown", event => {
        const dialog = about.open ? about : confirm.open ? confirm : null
        const back = event.key === "BrowserBack" || event.key === "GoBack" ||
            event.keyCode === 10009 || event.keyCode === 461
        const shortcut = event.key === "F2" || back ||
            (event.key === "Escape" && (dialog || bar.contains(document.activeElement)))
        const local = event.target instanceof Element && event.target.closest(".wc")
        const key = event.code || event.key
        if (!local && localKeys.has(key)) {
            event.preventDefault()
            event.stopPropagation()
            return
        }
        if (local || shortcut) localKeys.add(key)
        if (shortcut) {
            event.preventDefault()
            event.stopPropagation()
            if (event.repeat) return
            if (dialog) dialog.close()
            else if (player) toggleBar()
        } else if (local && (event.key === "ArrowRight" || event.key === "ArrowLeft")) {
            const buttons = Array.from(local.querySelectorAll<HTMLElement>("button, a, summary"))
                .filter(button => button.getClientRects().length > 0)
            const index = buttons.indexOf(document.activeElement as HTMLElement)
            const step = event.key === "ArrowRight" ? 1 : -1
            buttons[(index + step + buttons.length) % buttons.length]?.focus()
            event.preventDefault()
        }
    }, true)
    window.addEventListener("keyup", event => {
        if (localKeys.delete(event.code || event.key)) event.stopPropagation()
    }, true)
    window.addEventListener("blur", () => localKeys.clear())

    return {
        connected(callbacks: PlayerActions, context?: AudioContext) {
            player = callbacks
            hideGameCursor()
            status.hidden = true
            stopTime ??= watchPlaybackTime(({ remainingMs, saving }) => {
                const label = playbackText.time(remainingMs)
                if (time.textContent !== label) time.textContent = label
                if (saving && remainingMs !== null) {
                    const text = playbackText.left(remainingMs)
                    if (left.textContent !== text) left.textContent = text
                    if (!save.firstChild) save.append(playbackText.save, " ", left)
                } else if (save.firstChild) {
                    save.replaceChildren()
                }
            })
            audioEvents?.abort()
            audioEvents = new AbortController()
            const { signal } = audioEvents
            const audio = document.querySelector<HTMLAudioElement>("audio.audio-stream")
            const track = audio?.srcObject instanceof MediaStream ? audio.srcObject.getAudioTracks()[0] : undefined
            const update = () => {
                const playing = audio ? !audio.paused && !audio.muted && !audio.ended &&
                    audio.volume > 0 && !audio.error && audio.readyState >= HTMLMediaElement.HAVE_FUTURE_DATA &&
                    (!track || (track.enabled && !track.muted && track.readyState === "live")) : !!context
                audioButton.hidden = !player || (playing && (!context || context.state === "running"))
                if (audioButton.hidden && document.activeElement === audioButton) player?.focusGame()
            }
            for (const event of ["playing", "pause", "ended", "volumechange", "emptied", "error", "waiting"]) {
                audio?.addEventListener(event, update, { signal })
            }
            for (const event of ["mute", "unmute", "ended"]) track?.addEventListener(event, update, { signal })
            context?.addEventListener("statechange", update, { signal })
            update()
            // Visszacsatlakozás után a böngésző új gesztus nélkül is engedheti a hangot.
            // Ha elutasítja, a gomb látszik, és a következő gesztus újra próbálkozik.
            enableAudio()
            if (!about.open && !confirm.open) {
                player.focusGame()
                reveal()
            }
        },
        // A kontroller nem küld DOM-eseményt. Csak az új lenyomásokat figyeljük.
        gamepadInput() {
            if (audioButton.hidden || !navigator.getGamepads) return
            const pads = navigator.getGamepads()
            padPressed.length = pads.length
            let pressed = false
            for (let i = 0; i < pads.length; i++) {
                const buttons = pads[i]?.buttons
                const previous = padPressed[i] ??= []
                previous.length = buttons?.length ?? 0
                if (!buttons) continue
                for (let j = 0; j < buttons.length; j++) {
                    if (buttons[j].pressed && !previous[j]) pressed = true
                    previous[j] = buttons[j].pressed
                }
            }
            if (pressed) enableAudio()
        },
        stopTime: () => stopTime?.(),
        ended(message: string) {
            audioEvents?.abort()
            stopTime?.()
            player = undefined
            confirm.close()
            hide()
            audioButton.hidden = true
            document.getElementById("wc-message")!.textContent = message
            status.classList.add("wc-ended")
            status.hidden = false
        },
    }
}
