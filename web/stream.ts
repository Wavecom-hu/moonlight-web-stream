// Wavecom Play, 2026-12-21, GPL-3.0-or-later
import { Api, apiAuthenticate, apiGetRole } from "./api"
import { DetailedRole, StreamKeys } from "./api_bindings"
import { Component } from "./component/index"
import { SelectComponent } from "./component/input"
import { FormModal } from "./component/modal/form"
import { getModalBackground, showMessage, showModal } from "./component/modal/index"
import { showNotification } from "./component/notification"
import { globalDefaultSettings, Settings } from "./component/settings_menu"
import { getSidebarRoot, setSidebar, setSidebarExtended, setSidebarStyle, Sidebar } from "./component/sidebar/index"
import { getTranslations } from "./i18n"
import { requestKeyboardLock } from "./iframe"
import "./polyfill/index"
import { KeyboardModeChangeEvent, likelyHasNativeOnScreenKeyboard, ScreenKeyboard, ScreenKeyboardListener, TextEvent } from "./keyboard"
import { InfoEvent, Stream, StreamCapabilities } from "./stream/index"
import { defaultStreamInputConfig, MouseMode, ScreenKeyboardSetVisibleEvent, StreamInputConfig } from "./stream/input"
import { emptyKeyModifiers } from "./stream/keyboard"
import type { Pipe } from "./stream/pipeline"
import "./styles/index"
import playerStyle from "./wavecom/player.css"
import { createControls } from "./wavecom/controls"
import { isExpiry, type ExitReason } from "./wavecom/exit"
import { LogLevel, uniffiInitAsync, Logger as UniffiLogger, setLogger as uniffiSetLogger } from "./uniffi/entry"
import { NativeScreenKeyboard } from "./keyboard/native_keyboard"
import { SimulatedKeyboard } from "./keyboard/simulated_keyboard"
import { buildUrl } from "./config_"

playerStyle.use()
const I = getTranslations("hu")
const controls = createControls(stopPropagationOn)

function notifyExit(reason: ExitReason) {
    if (window.parent !== window) {
        window.parent.postMessage({ type: "player_exit", reason }, location.origin)
    }
}

async function startApp() {
    // A kapu azonosítja a játékost. Nincs jelszókérés vagy helyi beállítás.
    const api: Api = { host_url: buildUrl("/api"), user: null, role: null, bearer: null }
    const queryParams = new URLSearchParams(location.search)
    const [, authenticated] = await Promise.all([uniffiInitAsync(), apiAuthenticate(api)])
    if (!authenticated) throw new Error()
    const bootstrapRole = await apiGetRole(api, { id: null })

    const rootElement = document.getElementById("root");
    if (rootElement == null) {
        controls.ended(I.stream.rootNotFound)
        return notifyExit("fatal")
    }

    // Get Host and App via Query
    const hostIdStr = queryParams.get("hostId")
    const appIdStr = queryParams.get("appId")
    if (!hostIdStr || !appIdStr || !/^\d+$/.test(hostIdStr) || !/^\d+$/.test(appIdStr)) {
        controls.ended(I.stream.missingHostOrApp)
        return notifyExit("fatal")
    }
    const hostId = Number.parseInt(hostIdStr)
    const appId = Number.parseInt(appIdStr)

    // event propagation on overlays
    const sidebarRoot = getSidebarRoot()
    if (sidebarRoot) {
        stopPropagationOn(sidebarRoot)
    }

    const modalBackground = getModalBackground()
    if (modalBackground) {
        stopPropagationOn(modalBackground)
    }

    // A kötés nyers diagnosztikája kapcsolati adatot tartalmazhat.
    const logger: UniffiLogger = { log() {} }
    uniffiSetLogger(logger, LogLevel.Error)

    // Start and Mount App
    const app = new ViewerApp(api, hostId, appId, bootstrapRole.role)
    app.mount(rootElement);

    (window as any)["app"] = app
}

// Prevent starting transition
window.requestAnimationFrame(() => {
    // Note: elements is a live array
    const elements = document.getElementsByClassName("prevent-start-transition")
    while (elements.length > 0) {
        elements.item(0)?.classList.remove("prevent-start-transition")
    }
})

startApp().catch(() => {
    controls.ended("Nem sikerült kapcsolódni. Indítsd újra a játékot az ügyfélkapuból.")
    notifyExit("fatal")
})

class ViewerApp implements Component {
    private api: Api

    private sidebar: ViewerSidebar

    private div = document.createElement("div")

    private ended = false
    private expired = false
    private screenKeyboard: ScreenKeyboard

    private localTouchCursorDiv = document.createElement("div")
    private stream: Stream

    private inputConfig: StreamInputConfig = defaultStreamInputConfig()
    private previousMouseMode: MouseMode

    private fullscreenOnNextInteractionArmed: boolean = false
    private pendingAutoFullscreenTouchGesture: boolean = false
    private fullscreenMouseButton: number | null = null
    private readonly gameMouseButtons = new Set<number>()

    private toggleFullscreenWithKeybind: boolean = false

    private hasShownFullscreenEscapeWarning = false

    constructor(api: Api, hostId: number, appId: number, bootstrapRole: DetailedRole) {
        this.api = api

        const settings: Settings = {
            ...globalDefaultSettings(),
            language: "hu",
            dataTransport: "webrtc",
            microphone: false,
            enterFullscreenOnStreamStart: true,
        }
        Object.assign(this.inputConfig, {
            mouseMode: settings.mouseMode,
            mouseScrollMode: settings.mouseScrollMode,
            touchMode: settings.touchMode,
            localCursorSensitivity: settings.localCursorSensitivity,
            controllerConfig: settings.controllerConfig
        })

        // Configure sidebar
        this.sidebar = new ViewerSidebar(this)
        setSidebar(this.sidebar)

        this.localTouchCursorDiv.hidden = true
        this.localTouchCursorDiv.classList.add("local-touch-cursor")

        this.div.appendChild(this.localTouchCursorDiv)

        // Configure Screen Keyboard
        if (likelyHasNativeOnScreenKeyboard()) {
            this.screenKeyboard = new NativeScreenKeyboard(I)
        } else {
            this.screenKeyboard = new SimulatedKeyboard()
        }

        this.screenKeyboard.addListener(this.sidebar)
        stopPropagationOn(this.screenKeyboard.getElement())

        // Configure stream
        this.previousMouseMode = this.inputConfig.mouseMode

        const browserWidth = Math.max(document.documentElement.clientWidth || 0, window.innerWidth || 0)
        const browserHeight = Math.max(document.documentElement.clientHeight || 0, window.innerHeight || 0)

        this.fullscreenOnNextInteractionArmed = settings.enterFullscreenOnStreamStart
        this.toggleFullscreenWithKeybind = settings.toggleFullscreenWithKeybind

        this.stream = new Stream(this.api, hostId, appId, settings, [browserWidth, browserHeight], bootstrapRole.permissions)
        this.startStream(settings)
        window.addEventListener("message", event => {
            if (!isExpiry(window, event) || this.expired) return
            this.expired = true
            const message = "A foglalás véget ért."
            if (this.ended) controls.ended(message)
            else void this.exit("expired", message)
        })

        window.addEventListener("blur", () => {
            this.stream.getInput().raiseAllKeys()
        })
        document.addEventListener("visibilitychange", () => {
            if (document.visibilityState !== "visible") {
                this.stream.getInput().raiseAllKeys()
            }
        })

        // When the page gets destroyed
        window.addEventListener("beforeunload", async () => {
            // Stop the current stream
            controls.stopTime()
            await this.stream.stop("unload")
        })

        document.addEventListener("pointerlockchange", this.onPointerLockChange.bind(this))
        document.addEventListener("fullscreenchange", this.onFullscreenChange.bind(this))

        window.addEventListener("gamepadconnected", this.onGamepadConnect.bind(this))
        window.addEventListener("gamepaddisconnected", this.onGamepadDisconnect.bind(this))
        // Connect all gamepads
        for (const gamepad of navigator.getGamepads?.() ?? []) {
            if (gamepad != null) {
                this.onGamepadAdd(gamepad)
            }
        }
    }
    private addListeners(element: GlobalEventHandlers) {
        element.addEventListener("keydown", this.onKeyDown.bind(this), { passive: false })
        element.addEventListener("keyup", this.onKeyUp.bind(this), { passive: false })
        element.addEventListener("paste", this.onPaste.bind(this))

        element.addEventListener("mousedown", this.onMouseButtonDown.bind(this), { passive: false })
        element.addEventListener("mousemove", this.onMouseMove.bind(this), { passive: false })
        element.addEventListener("wheel", this.onMouseWheel.bind(this), { passive: false })
        element.addEventListener("contextmenu", this.onContextMenu.bind(this), { passive: false })

        element.addEventListener("touchstart", this.onTouchStart.bind(this), { passive: false })
        element.addEventListener("touchend", this.onTouchEnd.bind(this), { passive: false })
        element.addEventListener("touchcancel", this.onTouchCancel.bind(this), { passive: false })
        element.addEventListener("touchmove", this.onTouchMove.bind(this), { passive: false })
    }

    private startStream(settings: Settings) {
        setSidebarStyle({
            edge: settings.sidebarEdge,
        })

        // Optionally keep the sidebar toggle invisible until hovered/focused
        document.getElementById("sidebar-button")
            ?.classList.toggle("sidebar-button-unobtrusive", settings.hideSidebarButton)

        // Add app info listener
        this.stream.addInfoListener(this.onInfo.bind(this))

        // Start animation frame loop
        this.onTouchUpdate()
        this.onGamepadUpdate()

        this.stream.getInput().addScreenKeyboardVisibleEvent(this.onScreenKeyboardSetVisible.bind(this))

        this.stream.mount(this.div)
    }

    private onInfo(event: InfoEvent) {
        if (this.ended) return
        const data = event.detail

        if (data.type === "connectionComplete") {
            this.sidebar.onCapabilitiesChange(data.capabilities)
            this.addListeners(document)
            this.addListeners(document.getElementById("input") as HTMLDivElement)
            // A játékban lenyomott gomb felengedését a sáv eseménykezelője előtt figyeljük.
            document.addEventListener("mouseup", this.onMouseButtonUp.bind(this), { capture: true })
            this.stream.getStats().setEnabled(true)
            let context: AudioContext | undefined
            for (let pipe: Pipe | null = this.stream.getAudioPlayer(); pipe; pipe = pipe.getBase()) {
                if ("getAudioContext" in pipe && typeof pipe.getAudioContext === "function") {
                    context = pipe.getAudioContext()
                    break
                }
            }
            controls.connected({
                focusGame: () => this.focusInput(),
                releaseKeys: () => {
                    this.stream.getInput().raiseAllKeys()
                    if (this.screenKeyboard.isVisible()) this.screenKeyboard.setVisible(false)
                },
                enableAudio: () => this.stream.getAudioPlayer()?.onUserInteraction(),
                toggleFullscreen: () => {
                    this.fullscreenOnNextInteractionArmed = false
                    if (this.isFullscreen()) void this.exitFullscreen()
                    else void this.requestFullscreen()
                },
                exit: () => this.exit(),
            }, context)
            if (!navigator.getGamepads) {
                showNotification("A böngésződ nem támogatja a kontrollert.", "warn")
            }
        } else if (data.type === "rtc_failed") {
            void this.exit("rtc_failed", I.stream.serverMessage(""))
        } else if (data.type === "streamEnded") {
            void this.exit(data.graceful ? "stream_ended" : "stream_error", data.graceful ? undefined : I.stream.serverMessage(""))
        } else if (data.type === "addDebugLine" &&
            (data.additional?.type === "fatal" || data.additional?.type === "fatalDescription")) {
            void this.exit("fatal", I.stream.serverMessage(""))
        }
    }

    async exit(reason: ExitReason = "user", message = "A lejátszás véget ért. Bezárhatod az ablakot.") {
        if (this.ended) return
        this.ended = true
        this.fullscreenOnNextInteractionArmed = false
        controls.ended(message)
        if (this.isFullscreen()) void this.exitFullscreen()
        try {
            await this.stream.stop(reason)
        } catch {
            if (!this.expired) controls.ended("A bontás nem sikerült. Zárd be a lejátszó ablakát.")
        } finally {
            notifyExit(reason)
        }
    }

    private focusInput() {
        if (this.stream.getInput().getCurrentPredictedTouchAction() != "screenKeyboard" && !this.screenKeyboard.isVisible()) {
            const inputElement = document.getElementById("input") as HTMLDivElement
            inputElement.focus()
        }
    }

    onUserInteraction() {
        if (this.ended) return
        this.focusInput()

        this.stream.getVideoRenderer()?.onUserInteraction()

        const micListener = this.stream.getMicrophoneListener()
        if (micListener && "onUserInteraction" in micListener && typeof micListener.onUserInteraction == "function") {
            micListener.onUserInteraction()
        }
    }

    // -- Auto Fullscreen
    private consumeAutoFullscreenInteraction(): boolean {
        if (!this.fullscreenOnNextInteractionArmed || this.isFullscreen()) {
            return false
        }

        this.fullscreenOnNextInteractionArmed = false
        void this.requestFullscreen()
        return true
    }
    private beginAutoFullscreenTouchGesture(): boolean {
        if (!this.fullscreenOnNextInteractionArmed || this.isFullscreen()) {
            return false
        }

        this.pendingAutoFullscreenTouchGesture = true
        return true
    }
    private consumeAutoFullscreenTouchGesture(): boolean {
        if (!this.pendingAutoFullscreenTouchGesture) {
            return false
        }

        this.pendingAutoFullscreenTouchGesture = false
        return this.consumeAutoFullscreenInteraction()
    }

    private onScreenKeyboardSetVisible(event: ScreenKeyboardSetVisibleEvent) {
        const screenKeyboard = this.screenKeyboard

        const newShown = event.detail.visible
        screenKeyboard.setVisible(newShown)
    }

    // Input
    getInputConfig(): StreamInputConfig {
        return this.inputConfig
    }
    setInputConfig(config: StreamInputConfig) {
        Object.assign(this.inputConfig, config)

        this.stream.getInput().setConfig(this.inputConfig)
        this.renderLocalTouchCursor()
    }

    // Keyboard
    onKeyDown(event: KeyboardEvent) {
        if (this.ended) return
        this.onUserInteraction()

        if (event.shiftKey && event.ctrlKey && event.code == "KeyV") {
            // We are likely pasting -> don't send keys
        } else if (event.code == "F11") {
            // Allow manual fullscreen
        } else {
            event.preventDefault()
            this.stream.getInput().onKeyDown(event)
        }

        event.stopPropagation()
    }

    private isTogglingFullscreenWithKeybind: "waitForCtrl" | "makingFullscreen" | "none" = "none"
    onKeyUp(event: KeyboardEvent) {
        if (this.ended) return
        this.onUserInteraction()

        event.preventDefault()
        this.stream.getInput().onKeyUp(event)
        event.stopPropagation()

        if (this.toggleFullscreenWithKeybind && this.isTogglingFullscreenWithKeybind == "none" && event.ctrlKey && event.shiftKey && event.code == "KeyI") {
            this.isTogglingFullscreenWithKeybind = "waitForCtrl"
        }
        if (this.isTogglingFullscreenWithKeybind == "waitForCtrl" && (event.code == "ControlRight" || event.code == "ControlLeft")) {
            this.isTogglingFullscreenWithKeybind = "makingFullscreen";

            (async () => {
                if (this.isFullscreen()) {
                    await this.exitPointerLock()
                    await this.exitFullscreen()
                } else {
                    await this.requestFullscreen()
                    await this.requestPointerLock()
                }

                this.isTogglingFullscreenWithKeybind = "none"
            })()
        }
    }

    onPaste(event: ClipboardEvent) {
        this.onUserInteraction()

        this.stream.getInput().onPaste(event)

        event.stopPropagation()
    }

    // Mouse
    onMouseButtonDown(event: MouseEvent) {
        if (this.consumeAutoFullscreenInteraction()) {
            this.onUserInteraction()
            this.fullscreenMouseButton = event.button
            event.preventDefault()
            event.stopPropagation()
            return
        }

        this.onUserInteraction()

        event.preventDefault()
        this.gameMouseButtons.add(event.button)
        this.stream.getInput().onMouseDown(event, this.getStreamRect())

        event.stopPropagation()
    }
    onMouseButtonUp(event: MouseEvent) {
        if (this.fullscreenMouseButton === event.button) {
            this.fullscreenMouseButton = null
            event.preventDefault()
            event.stopPropagation()
            return
        }

        if (!this.gameMouseButtons.delete(event.button)) return

        this.onUserInteraction()
        event.preventDefault()
        this.stream.getInput().onMouseUp(event)
        event.stopPropagation()
    }
    onMouseMove(event: MouseEvent) {
        if (this.fullscreenMouseButton !== null) {
            event.preventDefault()
            event.stopPropagation()
            return
        }

        event.preventDefault()
        this.stream.getInput().onMouseMove(event, this.getStreamRect())

        event.stopPropagation()
    }
    onMouseWheel(event: WheelEvent) {
        event.preventDefault()
        this.stream.getInput().onMouseWheel(event)

        event.stopPropagation()
    }
    onContextMenu(event: MouseEvent) {
        event.preventDefault()

        event.stopPropagation()
    }

    // Touch
    onTouchStart(event: TouchEvent) {
        if (this.beginAutoFullscreenTouchGesture()) {
            event.preventDefault()
            event.stopPropagation()
            return
        }

        this.onUserInteraction()

        event.preventDefault()
        this.stream.getInput().onTouchStart(event, this.getStreamRect())

        event.stopPropagation()
    }
    onTouchEnd(event: TouchEvent) {
        if (this.consumeAutoFullscreenTouchGesture()) {
            this.onUserInteraction()
            event.preventDefault()
            event.stopPropagation()
            return
        }

        this.onUserInteraction()

        event.preventDefault()
        this.stream.getInput().onTouchEnd(event, this.getStreamRect())

        event.stopPropagation()
    }
    onTouchCancel(event: TouchEvent) {
        if (this.pendingAutoFullscreenTouchGesture) {
            this.pendingAutoFullscreenTouchGesture = false
            event.preventDefault()
            event.stopPropagation()
            return
        }

        this.pendingAutoFullscreenTouchGesture = false

        this.onUserInteraction()

        event?.preventDefault()
        this.stream.getInput().onTouchCancel(event, this.getStreamRect())

        event.stopPropagation()
    }
    onTouchUpdate() {
        if (this.ended) return
        window.requestAnimationFrame(this.onTouchUpdate.bind(this))

        this.stream.getInput().onTouchUpdate(this.getStreamRect())
        this.updateVideoOffset()
        this.renderLocalTouchCursor()
    }
    onTouchMove(event: TouchEvent) {
        if (this.pendingAutoFullscreenTouchGesture) {
            event.preventDefault()
            event.stopPropagation()
            return
        }

        event.preventDefault()
        this.stream.getInput().onTouchMove(event, this.getStreamRect())

        event.stopPropagation()
    }

    // Gamepad
    onGamepadConnect(event: GamepadEvent) {
        this.onGamepadAdd(event.gamepad)
    }
    onGamepadAdd(gamepad: Gamepad) {
        this.stream.getInput().onGamepadConnect(gamepad)
    }
    onGamepadDisconnect(event: GamepadEvent) {
        this.stream.getInput().onGamepadDisconnect(event)
    }
    onGamepadUpdate() {
        if (this.ended) return
        window.requestAnimationFrame(this.onGamepadUpdate.bind(this))

        this.stream.getInput().onGamepadUpdate()
        controls.gamepadInput()
    }

    // Fullscreen
    async requestFullscreen() {
        this.fullscreenOnNextInteractionArmed = false
        if (this.isFullscreen()) return
        try {
            await document.body.requestFullscreen({ navigationUI: "hide" })
        } catch {
            showNotification(I.stream.fullscreenUnsupported, "warn")
        }
    }
    async exitFullscreen() {
        try {
            await document.exitFullscreen()
        } catch {
            showNotification("A teljes képernyő bezárásához használd az Esc billentyűt.", "warn")
        }
    }
    isFullscreen(): boolean {
        return !!document.fullscreenElement
    }
    private onFullscreenChange() {
        this.fullscreenOnNextInteractionArmed = false
        if (this.isFullscreen()) {
            if (!this.hasShownFullscreenEscapeWarning) {
                showNotification(I.stream.fullscreenEscapeHint, "info")
                this.hasShownFullscreenEscapeWarning = true
            }
            void requestKeyboardLock().catch(() => {})
            const orientation = screen.orientation
            if (orientation && "lock" in orientation && typeof orientation.lock === "function") {
                void orientation.lock("landscape").catch(() => {})
            }
        }
        this.checkFullyImmersed()
    }

    // Pointer Lock
    async requestPointerLock(errorIfNotFound: boolean = false) {
        this.previousMouseMode = this.inputConfig.mouseMode

        const inputElement = document.getElementById("input") as HTMLDivElement

        if (inputElement && "requestPointerLock" in inputElement && typeof inputElement.requestPointerLock == "function") {
            this.focusInput()

            this.inputConfig.mouseMode = "relative"
            this.setInputConfig(this.inputConfig)

            setSidebarExtended(false)

            const onLockError = () => {
                document.removeEventListener("pointerlockerror", onLockError)

                // Fallback: try to request pointer lock without options
                inputElement.requestPointerLock()
            }

            document.addEventListener("pointerlockerror", onLockError, { once: true })

            try {
                let promise = inputElement.requestPointerLock({
                    unadjustedMovement: true
                })

                if (promise) {
                    await promise
                } else {
                    inputElement.requestPointerLock()
                }
            } catch (error) {
                // Some platforms do not support unadjusted movement. If you
                // would like PointerLock anyway, request again.
                if (error instanceof Error && error.name == "NotSupportedError") {
                    inputElement.requestPointerLock()
                } else {
                    throw error
                }
            } finally {
                document.removeEventListener("pointerlockerror", onLockError)
            }

        } else if (errorIfNotFound) {
            await showMessage(I.stream.pointerLockUnsupported)
        }
    }
    async exitPointerLock() {
        if ("exitPointerLock" in document && typeof document.exitPointerLock == "function") {
            document.exitPointerLock()
        }
    }
    private onPointerLockChange() {
        this.checkFullyImmersed()

        if (!document.pointerLockElement) {
            this.inputConfig.mouseMode = this.previousMouseMode
            this.setInputConfig(this.inputConfig)
        }
    }

    // -- Fully immersed Fullscreen -> Fullscreen API + Pointer Lock
    private checkFullyImmersed() {
        if ("pointerLockElement" in document && document.pointerLockElement &&
            "fullscreenElement" in document && document.fullscreenElement) {
            // We're fully immersed -> remove sidebar
            setSidebar(null)
        } else {
            setSidebar(this.sidebar)
        }
    }

    private renderLocalTouchCursor() {
        const localCursorState = this.stream.getInput().getLocalCursorState()
        if (!localCursorState?.visible) {
            this.localTouchCursorDiv.hidden = true
            return
        }

        const rect = this.getStreamRect()
        if (rect.width <= 0 || rect.height <= 0) {
            this.localTouchCursorDiv.hidden = true
            return
        }

        this.localTouchCursorDiv.hidden = false
        this.localTouchCursorDiv.style.left = `${rect.left + localCursorState.x * rect.width}px`
        this.localTouchCursorDiv.style.top = `${rect.top + localCursorState.y * rect.height}px`
    }

    // -- On Screen Keyboard + Local Touch Viewport
    private streamVideoTopOffsetPx = -100000
    private keyboardHeight = 0

    onScreenKeyboardModeChange(event: KeyboardModeChangeEvent) {
        this.keyboardHeight = event.detail.keyboardHeight

        this.updateVideoOffset()
    }

    private updateVideoOffset() {
        const viewport = this.screenKeyboard.getVisibleViewport()

        if (!viewport) {
            return
        }

        // get video offset
        const visibleTop = viewport.top
        const visibleBottom = visibleTop + viewport.height - this.keyboardHeight
        const streamRect = this.getStreamRect()
        const cursor = this.stream.getInput().getLocalCursorState()

        let offset = this.getVideoCenterOffset(visibleTop, visibleBottom)
        if (cursor.visible) {
            offset = this.getVideoOffsetWithCursor(cursor.y, streamRect.height, offset, visibleTop, visibleBottom)
        }

        this.setVideoPositionAndSize(offset, viewport.height)
    }

    private getVideoCenterOffset(visibleTop: number, visibleBottom: number): number {
        const visibleHeight = visibleBottom - visibleTop
        const visibleMiddle = visibleTop + visibleHeight / 2

        return visibleMiddle
    }
    private getVideoOffsetWithCursor(
        cursorY: number,
        streamHeight: number,
        streamMiddle: number,
        visibleTop: number,
        visibleBottom: number,
    ): number {
        const safeMargin = Math.min(100, streamHeight * 0.2)
        const scaledCursorY = cursorY * streamHeight

        const streamHeightHalf = streamHeight / 2
        const streamTop = streamMiddle - streamHeightHalf
        const absoluteCursorY = streamTop + scaledCursorY

        if (absoluteCursorY < visibleTop + safeMargin) {
            const targetY = visibleTop + safeMargin

            return streamMiddle + (targetY - absoluteCursorY)
        }

        if (absoluteCursorY > visibleBottom - safeMargin) {
            const targetY = visibleBottom - safeMargin

            return streamMiddle + (targetY - absoluteCursorY)
        }

        return streamMiddle
    }

    private setVideoPositionAndSize(offset: number, height: number) {
        if (Math.abs(offset - this.streamVideoTopOffsetPx) < 1) {
            return
        }

        this.streamVideoTopOffsetPx = offset

        document.documentElement.style.setProperty(
            "--stream-video-middle",
            `${offset}px`,
        )
        document.documentElement.style.setProperty(
            "--stream-video-height",
            `${height}px`,
        )
    }

    getScreenKeyboard(): ScreenKeyboard {
        return this.screenKeyboard
    }

    mount(parent: HTMLElement): void {
        parent.appendChild(this.div)
        parent.appendChild(this.screenKeyboard.getElement())
    }
    unmount(parent: HTMLElement): void {
        parent.removeChild(this.div)
        parent.removeChild(this.screenKeyboard.getElement())
    }

    getStreamRect(): DOMRect {
        // The bounding rect of the videoElement or canvasElement can be bigger than the actual video
        // -> We need to correct for this when sending positions, else positions are wrong
        return this.stream.getVideoRenderer()?.getStreamRect() ?? new DOMRect()
    }
    getStream(): Stream | null {
        return this.stream
    }
}

class ViewerSidebar implements Component, Sidebar, ScreenKeyboardListener {
    private app: ViewerApp

    private div = document.createElement("div")

    private buttonDiv = document.createElement("div")

    private sendKeycodeButton = document.createElement("button")

    private keyboardButton = document.createElement("button")

    private lockMouseButton = document.createElement("button")
    private fullscreenButton = document.createElement("button")

    private statsButton = document.createElement("button")
    private exitStreamButton = document.createElement("button")

    private mouseMode: SelectComponent
    private touchMode: SelectComponent

    constructor(app: ViewerApp) {
        this.app = app

        // -- Configure divs
        this.div.classList.add("sidebar-stream")

        this.buttonDiv.classList.add("sidebar-stream-buttons")
        this.div.appendChild(this.buttonDiv)

        // Send keycode
        this.sendKeycodeButton.innerText = I.stream.sendKeycode
        this.sendKeycodeButton.addEventListener("click", async () => {
            const key = await showModal(new SendKeycodeModal())

            if (key == null) {
                return
            }

            this.app.getStream()?.getInput().sendKey(true, key, emptyKeyModifiers())
            this.app.getStream()?.getInput().sendKey(false, key, emptyKeyModifiers())
        })
        this.buttonDiv.appendChild(this.sendKeycodeButton)

        // Pointer Lock
        this.lockMouseButton.innerText = I.stream.lockMouse
        this.lockMouseButton.addEventListener("click", async () => {
            await this.app.requestPointerLock(true)
        })
        this.buttonDiv.appendChild(this.lockMouseButton)

        // Screen Keyboard Buttons
        this.keyboardButton.innerText = I.stream.keyboard
        this.keyboardButton.addEventListener("click", async () => {
            setSidebarExtended(false)
            this.app.getScreenKeyboard().setVisible(true)
        })
        this.buttonDiv.appendChild(this.keyboardButton)

        // Fullscreen
        this.fullscreenButton.innerText = I.stream.fullscreen
        this.fullscreenButton.addEventListener("click", async () => {
            if (this.app.isFullscreen()) {
                await this.app.exitFullscreen()
            } else {
                await this.app.requestFullscreen()
            }
        })
        this.buttonDiv.appendChild(this.fullscreenButton)

        // Stats
        this.statsButton.innerText = I.stream.stats
        this.statsButton.addEventListener("click", () => {
            const stats = this.app.getStream()?.getStats()
            if (stats) {
                stats.toggle()
            }
        })
        this.buttonDiv.appendChild(this.statsButton)

        // Close stream
        this.exitStreamButton.innerText = I.stream.exit
        this.exitStreamButton.addEventListener("click", () => this.app.exit())
        this.buttonDiv.appendChild(this.exitStreamButton)

        // Select Mouse Mode
        this.mouseMode = new SelectComponent("mouseMode", [
            { value: "relative", name: I.stream.relative },
            { value: "follow", name: I.stream.follow },
            { value: "localCursor", name: I.stream.localCursor },
            { value: "pointAndDrag", name: I.stream.pointAndDrag }
        ], {
            displayName: I.stream.mouseMode,
            preSelectedOption: this.app.getInputConfig().mouseMode
        })
        this.mouseMode.addChangeListener(this.onMouseModeChange.bind(this))
        this.mouseMode.mount(this.div)

        // Select Touch Mode
        this.touchMode = new SelectComponent("touchMode", [
            { value: "touch", name: I.stream.touch },
            { value: "mouseRelative", name: I.stream.relative },
            { value: "localCursor", name: I.stream.localCursor },
            { value: "pointAndDrag", name: I.stream.pointAndDrag }
        ], {
            displayName: I.stream.touchMode,
            preSelectedOption: this.app.getInputConfig().touchMode
        })
        this.touchMode.addChangeListener(this.onTouchModeChange.bind(this))
        this.touchMode.mount(this.div)
    }

    onCapabilitiesChange(capabilities: StreamCapabilities) {
        this.touchMode.setOptionEnabled("touch", capabilities.touch)
    }

    // -- Keyboard
    onText(event: TextEvent) {
        this.app.getStream()?.getInput().sendText(event.detail.text)
    }
    onKeyDown(event: KeyboardEvent) {
        this.app.getStream()?.getInput().onKeyDown(event)
    }
    onKeyUp(event: KeyboardEvent) {
        this.app.getStream()?.getInput().onKeyUp(event)
    }
    onKeyboardModeChange(event: KeyboardModeChangeEvent): void {
        this.app.onScreenKeyboardModeChange(event)
    }

    // -- Mouse Mode
    private onMouseModeChange() {
        const config = this.app.getInputConfig()
        config.mouseMode = this.mouseMode.getValue() as any
        this.app.setInputConfig(config)
    }

    // -- Touch Mode
    private onTouchModeChange() {
        const config = this.app.getInputConfig()
        config.touchMode = this.touchMode.getValue() as any
        this.app.setInputConfig(config)
    }

    extended(): void {

    }
    unextend(): void {

    }

    mount(parent: HTMLElement): void {
        parent.appendChild(this.div)
    }
    unmount(parent: HTMLElement): void {
        parent.removeChild(this.div)
    }
}

class SendKeycodeModal extends FormModal<number> {

    private dropdownSearch: SelectComponent

    constructor() {
        super()

        const keyList = []
        for (const keyNameRaw in StreamKeys) {
            const keyName = keyNameRaw as keyof typeof StreamKeys
            const keyValue = StreamKeys[keyName]

            const PREFIX = "VK_"

            let name = String(keyName)
            if (name.startsWith(PREFIX)) {
                name = name.slice(PREFIX.length)
            }

            keyList.push({
                value: keyValue.toString(),
                name
            })
        }

        this.dropdownSearch = new SelectComponent("winKeycode", keyList, {
            hasSearch: true,
            displayName: I.stream.selectKeycode
        })
    }

    mountForm(form: HTMLFormElement): void {
        this.dropdownSearch.mount(form)
    }


    reset(): void {
        this.dropdownSearch.reset()
    }

    submit(): number | null {
        const keyString = this.dropdownSearch.getValue()
        if (keyString == null) {
            return null
        }

        return parseInt(keyString)
    }
}

// Stop propagation so the stream doesn't get it
export function stopPropagationOn(element: HTMLElement) {
    element.addEventListener("keydown", onStopPropagation)
    element.addEventListener("keyup", onStopPropagation)
    element.addEventListener("keypress", onStopPropagation)
    element.addEventListener("click", onStopPropagation)
    element.addEventListener("mousedown", onStopPropagation)
    element.addEventListener("mouseup", onStopPropagation)
    element.addEventListener("mousemove", onStopPropagation)
    element.addEventListener("wheel", onStopPropagation)
    element.addEventListener("contextmenu", onStopPropagation)
    element.addEventListener("touchstart", onStopPropagation)
    element.addEventListener("touchmove", onStopPropagation)
    element.addEventListener("touchend", onStopPropagation)
    element.addEventListener("touchcancel", onStopPropagation)
}
function onStopPropagation(event: Event) {
    event.stopPropagation()
}
