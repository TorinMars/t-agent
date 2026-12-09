# Android app: the floating ball

> Part of the T-Agent design document. The index of all parts is [DESIGN.md](../../DESIGN.md).

## Floating ball

Why (the user, 2026-12-09): one thumb should reach Recents, the notification shade, scrolling and the terminal's mouse anywhere on the phone, after the "fv floating ball" apps. A ball floats over every app; a double tap switches its form.

- **Code.** Pure rules in `apps/android/app/src/main/java/local/tagent/android/core/FloatBall.kt` (tested by `FloatBallTest.kt`): the forms (`BallForm`, `BallForms`), the gestures on the ball (`BallTouch`, a state machine over the touch events and a clock), the wheel (`WheelModel`, `Detents`), the lane of an injected swipe (`SwipeLane`, `laneX`), the home and the place above the keyboard (`BallHome`, `BallPlace`), the scripts for the page (`BallScript`) and the settings (`FloatBallSettings`). The service `FloatBallService.kt` (the overlay, the touches, the global actions, the injected swipes, haptics), the view `BallView.kt`, the link to the page `FloatBallHub.kt`. The page side is in `scripts/h5-shell/MouseBall.jsx` and `mouse-ball-model.mjs` ("The page side" below).
- **Its own accessibility service.** "T-Agent floating ball" (`.FloatBallService`, `res/xml/float_ball_service.xml`), apart from "Skip splash ads" so a person can have one without the other, exported only with `BIND_ACCESSIBILITY_SERVICE`. Its description says plainly what it does: it draws the ball, opens Recents and the shade, scrolls the app in front with a swipe gesture, moves the terminal's mouse in T-Agent, reads which windows are shown (never what is in them) and sends nothing anywhere. Configuration: the events `typeWindowsChanged|typeWindowStateChanged`, `flagRetrieveInteractiveWindows` (the window list: the keyboard's top, the app in front), `canRetrieveWindowContent` (needed by Android for the window list; the service never reads a node), `canPerformGestures`. No key filtering, no touch exploration, no screenshots.
- **The overlay.** A `TYPE_ACCESSIBILITY_OVERLAY` window (no `SYSTEM_ALERT_WINDOW`, no "display over other apps" switch), 72 dp square around the 56 dp ball, `NOT_FOCUSABLE | NOT_TOUCH_MODAL | LAYOUT_IN_SCREEN | LAYOUT_NO_LIMITS`, so only the ball takes touches and the keyboard never loses its focus to it. It is added when the service connects and the "Show the ball" switch is on, and removed when the switch goes off, the screen is locked (`KeyguardManager.isKeyguardLocked`), the service is turned off (`onUnbind`, `onDestroy`) or the system interrupts it.

### The forms

A double tap (two taps within 250 ms) switches Normal → Wheel → Mouse → Normal (`BallForms.next`). Mouse exists only while the T-Agent app is in front and shows a terminal ("The bridge" below); elsewhere the cycle skips it, and when the terminal goes while the ball is a mouse it falls back to Normal (`BallForms.settle`). Each form shows its icon (vector drawables on the 24 grid with a 1.5 stroke, round caps: `ic_ball_normal` two chevrons and a dot, `ic_ball_mouse` a mouse with its button line; the wheel is drawn by `BallView` with ribs that roll as it turns, `ic_ball_wheel` is its still picture), and its content description names it for TalkBack.

- **Normal.** Swipe up on the ball: Recents (`GLOBAL_ACTION_RECENTS`); swipe down: the notification shade (`GLOBAL_ACTION_NOTIFICATIONS`). A swipe is a drag of at least 32 dp, mostly vertical, told at the lift; the ball follows the finger meanwhile and glides home (220 ms) afterwards. A single tap does nothing (a choice: no action was asked for it, and a tap that waits 250 ms for a double tap would feel slow as a button).
- **Wheel.** The ball looks like a mouse wheel. A drag up or down on it scrolls: the finger's travel times 3 (`WheelModel.GAIN`) is the scroll, up shows later content as a finger flick on the screen would (the wheel turns with the finger). A detent tick (a light vibration) every 20 dp of scroll (`Detents`). A flick (at least 900 dp/s after the gain, capped at 9000) keeps scrolling with an exponential damping (time constant 325 ms, stopping below 30 dp/s; `WheelModel.step` is exact for any frame length), with ticks, driven by Choreographer frames. A touch on the ball stops the fling. The ball stays in place.
  - In the T-Agent terminal the page scrolls at once with each frame (the scroll message, "The bridge").
  - In any other app the scroll is an injected swipe (`dispatchGesture`). Android cancels an injected gesture as soon as a real finger touches the screen (the platform's `MotionEventInjector`), and the finger is on the ball, so the swipe cannot run while dragging: the distance is kept and played when the finger lifts, followed by the fling, as one gesture of 40 ms segments chained with `StrokeDescription.continueStroke` (each segment one stretch of the fling), ending with an 80 ms hold before the lift so the app adds no fling of its own. The swipe runs on a vertical lane (`SwipeLane`) in the middle of the app's window, 1.5 ball sizes aside when the ball is in the way, between 20% and 80% of the window's height; a longer scroll is cut into several swipes, and a lane shorter than 96 dp does nothing.
- **Mouse** (only in a T-Agent terminal). The terminal becomes a trackpad: a cursor (the page's mouse ball cursor) sits in the middle of the visible cells, and a one-finger drag anywhere on the terminal moves it by the finger's movement, 1:1 when slow and up to 2.5 times when fast (`padDelta`). The left hand is on the ball: a tap is a click (after the 250 ms wait for a double tap) with a click vibration; holding the ball still for 300 ms is the button held (a click, the ball filled with the primary colour) until the ball is let go, and the right hand's drag meanwhile selects. No right click. In this form holding the ball is the button, so moving the ball takes another form (a choice).

### Place

- **Home.** The ball has a fixed home: by default on the right edge at 62% of the screen's height (`BallHome.DEFAULT`), kept as fractions of the usable area (the screen minus the system bars and the cutout), so it survives rotation and size changes. Any gesture that moves the ball (a swipe, a mouse drag) glides it back home at the lift (220 ms).
- **Move mode.** A long press (500 ms still) in the Normal or the Wheel form picks the ball up (a heavy click; the ball grows to 1.1 times with a primary ring); it follows the finger, and where the finger lifts is the new home (clamped to the area). A cancelled touch keeps the old home.
- **Never over the keyboard.** When the window list shows an input method window, a ball whose bottom would be below the keyboard's top minus 16 dp moves above it (`BallPlace.aboveKeyboard`), and returns home when the keyboard closes. Window changes are read 80 ms after the last event.
- **Kept per device.** SharedPreferences `tagent_floatball`: `tagent.floatball.show` (the switch) and `tagent.floatball.home` (`x,y` fractions). Per device on purpose: a place for a thumb on this screen, like the page's `h5-mouse-handle`, and a switch about this phone's overlay; neither is about the person's work, so neither is synced (the rule in AGENTS.md "One experience on every device and engine").

### Look

`BallView`: a 56 dp round MD2 surface (#2D2D2D, the dark theme's surface at elevation 6 with its overlay, a 1 dp white 20% edge, an elevation 6 dp shadow on an oval outline), the icon of its form at 24 dp in white 87%; 85% opaque at rest, fully opaque while touched. The button down: filled with the primary colour (#90CAF9) and the icon in its "on" colour. Move mode: 1.1 times larger with a 2 dp primary ring. The Wheel form's ribs roll with the scroll.

### Haptics

Vibrator predefined effects (Android 10 and later; a short one-shot vibration of 8 to 40 ms before): the wheel's detent `EFFECT_TICK` (at most one per 30 ms), the Mouse form's click, its button down and up and a Normal-form swipe `EFFECT_CLICK`, a form change `EFFECT_DOUBLE_CLICK`, move mode `EFFECT_HEAVY_CLICK`.

### The bridge

The ball and the page talk only in a few fixed words and numbers.

- **Page → app.** The listener `tagentBall` (`WebViewCompat.addWebMessageListener`, the engine's origin and the main frame only, `UrlPolicy.pageMessage`): `terminal` when a terminal is shown, `none` when not. Any other body is dropped. A new page load counts as `none`.
- **Whether Mouse is available.** `FloatBallHub.mouseAvailable`: the main activity is resumed, shows the page (not Connect, Not reachable or the lock cover), is not signing in, and the page said `terminal`. `MainActivity.syncBall` sets it on each of those changes.
- **App → page.** `FloatBallHub` runs scripts made only by `BallScript`: `window.TAMouse&&window.TAMouse.receive({"type":"state","on":true,"form":"mouse"})`, `{"type":"button","action":"down"|"up"|"click"}`, `{"type":"scroll","dp":12.5}` (the number checked finite, clamped to ±5000, two decimals). Nothing the page or another app sends ever reaches a script. `WebPage.runBallScript` runs it only while the web view's address has the server's origin. The page checks each message again (`ballMessage` in `mouse-ball-model.mjs`) and drops anything else.
- **The service's walls.** `FloatBallService` has no network, no web view, no engine, no cookies, no clipboard, never starts an activity and never reads a window's nodes or takes a screenshot (`test/android-app.test.js` checks the words). It reaches the page only through `FloatBallHub`.

### Settings

App settings has a section "Floating ball", after "Skip splash ads and pop-ups": the intro, the state of the accessibility service with "Open settings" (Android's Accessibility settings), on Android 13 and later while it is off the same hint about "Allow restricted settings" as for skipping ads, the switch "Show the ball" (hides the ball without turning the service off), and how each form works (three rows with their icons). The state is read again when the screen comes back.

### The page side

In `MouseBall.jsx` (the mouse handle's chunk), only when `window.tagentBall` exists (the Android app):

- `reportBall` posts `terminal` / `none` on each placement of the handle (unchanged values are not sent again).
- `window.TAMouse = { receive, state }` is set while a terminal is shown. `receive` takes the three messages above; `state()` returns `{ on, form, pad, cursor }` (for tests).
- The handle is hidden while the ball is on, and while the answer is not known yet (1.5 s at most after the first report, so it does not flash), and `tagentGesture` gets `none`. With the ball off it is as always. Browsers, computers and the iPhone app have no `tagentBall`: nothing changes there.
- **Trackpad** (`data-state="pad"` on the overlay, the cursor without the ball and the dashed line). The terminal's touches are taken on the window in the capture phase (`padTouch`), so the terminal neither scrolls, selects, double-taps nor opens the copy view; trusted pointer, mouse and click events on the terminal are swallowed, synthetic ones pass. One finger moves the cursor (`padDelta`); a second finger is ignored. The cursor stays inside the visible cells (`padClamp`).
- **The button.** The same code as the mouse ball's press: page mode selects from the press point to the cursor (xterm's selection, the auto-scroll at the edges), program mode sends SGR reports (press, motions while held, release; a click is press + release at the cursor's cell), decided at the press by the program's mouse mode and the More menu's switch. The copy of a page selection needs a user activation, which a message from the app is not: it waits for the trackpad finger's lift (`touchend`), or happens at once when no finger is down; a refused write shows the copy bar as always.
- **The wheel.** `scroll` turns the dp into whole terminal lines with the fraction carried (`carryLines`, the carry dropped when the wheel turns): `term.scrollLines` in the normal buffer, wheel events (arrows, or SGR wheel reports with mouse mode) in the alternate buffer, as the handle's scroll does.

### Edge cases

- **Rotation and size changes:** the area is measured again and the ball goes home (fractions). **The keyboard:** above it (Place). **The app in the background:** Mouse is not available, a mouse ball turns Normal. **The service turned off by the system** (or by the person): the overlay goes with it; turned on again, the ball comes back at its home. **The lock screen:** hidden. **Secure windows** (`FLAG_SECURE`, password fields): the overlay is still drawn (Android allows accessibility overlays), injected swipes may be refused by the app, and the service never reads them. **Multi-display:** only the default display; windows of other displays are ignored.

### Limits

What a phone must still prove (none of this has run on a device; T01 has no phone or emulator):

- The overlay shows, takes only its own touches, stays above other apps and the keyboard, and goes on the lock screen; rotation and the window insets of a real phone (cutouts, gesture navigation).
- Recents and the shade open from a swipe on the ball, on stock Android and on Chinese ROMs (MIUI, ColorOS, EMUI, OriginOS).
- The injected wheel swipe scrolls real apps (lists, web views, a feed) by about the distance asked, and the fling feels right; whether apps add their own fling despite the final hold; the lane avoids the ball.
- The window list gives the keyboard's top on real input methods (Gboard, Sogou, iFlytek), and `canRetrieveWindowContent` does not make Android warn more than needed.
- The Mouse form in the T-Agent terminal: the trackpad's feel and acceleration, the click's 250 ms wait, the hold of 300 ms with the right hand dragging (two hands on different windows: the overlay and the web view), the copy at the lift of the trackpad finger, program mode in Claude Code.
- The haptics on phones without the predefined effects, the double-tap time, the 32 dp swipe.
- Android 13 and later: the restricted-settings path for a second service of an app installed outside a store.
