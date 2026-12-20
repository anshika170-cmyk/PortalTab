# PortalTab — Cross-Window Physics Handoff

A two-window physics sandbox built with **Vanilla HTML, CSS, and JavaScript**. It uses Canvas, `requestAnimationFrame`, the BroadcastChannel API, and browser window geometry APIs. No framework or physics engine is used.

## Run locally

1. Keep `index.html`, `style.css`, and `script.js` in the same folder.
2. Start a local static server from this folder. For example, with Python:
   ```bash
   python -m http.server 5500
   ```
3. Open `http://localhost:5500` in two separate browser windows (not just two tabs).
4. Place the windows side-by-side so their content edges touch. Keep some vertical overlap.
5. Wait up to one heartbeat interval for discovery. A blue glowing edge indicates an active portal.
6. Drag the ball and release to flick it. Use **Reset / Spawn Ball** if you want to create a fresh ball in the current window.

> Browser window placement and screen coordinates are controlled by the operating system. The browser may include small gaps or restrict precise placement; the app allows a 34 px edge tolerance.

## Implementation notes

### Window discovery and heartbeat

Each window creates a unique ID with `crypto.randomUUID()` and opens the shared channel `portaltab-sync`. Every 400 ms, and immediately on resize, it broadcasts a `heartbeat` containing its ID and viewport bounds. Peers older than 1,500 ms are removed. A `goodbye` message is also sent on `beforeunload` for fast cleanup; the timeout is the fallback when a window crashes or closes without that event.

`getWindowBounds()` uses `screenX` and `screenY` and adds the browser-chrome vertical offset (`outerHeight - innerHeight`) to estimate the content viewport's screen-space origin.

### Physics

The animation loop uses `requestAnimationFrame`. `dt` is computed from consecutive frame timestamps and capped at 40 ms to avoid large jumps after a stalled frame. Position changes are velocity multiplied by `dt`, so motion is not tied to a fixed frame rate. The ball bounces off all viewport edges unless a connected portal is active.

### README questions

**Question 01 — What exact values are sent over BroadcastChannel when the ball crosses over? How is vertical alignment adjusted?**

The `handoff` message contains:
- `type`: `"handoff"`
- `from`: sender window ID
- `to`: destination window ID
- `handoffId`: unique transfer ID from `crypto.randomUUID()`
- `ball`: `x`, `y`, `vx`, and `vy` in the destination viewport's coordinate system.

In `transferBall(side)`, the source first converts its local ball center to desktop coordinates:

```js
const screenX = mine.x + ball.x;
const screenY = mine.y + ball.y;
```

Then it converts those screen coordinates into the destination viewport:

```js
const outgoing = {
  x: screenX - peer.x,
  y: screenY - peer.y,
  vx: ball.vx,
  vy: ball.vy
};
```

That `y` subtraction is the vertical alignment adjustment. If Window B is lower than Window A, `peer.y` is larger, so the ball's destination-local `y` is correspondingly smaller. The ball retains the same desktop-screen vertical position and its velocity is unchanged.

**Question 02 — What happens on the exact frame the ball hits the portal edge? How are duplicate handoffs prevented?**

Inside `updatePhysics(dt)`, the ball is moved by `vx * dt` and `vy * dt`. After movement, the code checks whether its radius has reached the left or right edge. If that edge is connected, `transferBall()` is called.

`transferBall()` calculates the destination position and creates a unique `handoffId`. Crucially, it sets the sender's `ball` to `null` **before** posting the message. Therefore, the sender no longer simulates or draws that ball and cannot send another handoff on the next animation frame. The receiver accepts only messages addressed to its own ID, tracks received IDs in `receivedHandoffs`, and only accepts a transfer when it does not already own a ball. This provides one active owner during normal handoff.



## Notes / limitations

- This edition supports two windows and horizontal handoff (left/right).
- Window bounds are estimates because browser chrome and OS window decorations vary by browser and platform.
- Startup uses a short ID-based election so two windows opened together normally spawn only one initial ball. Heartbeats also advertise whether a window currently owns the ball; the reset button avoids spawning when a peer reports ownership. As with any small peer-to-peer demo, simultaneous button clicks in both windows can still race because BroadcastChannel does not provide a transactional lock.
- The receiver's duplicate-ID set is intentionally kept for the lifetime of the page. For a long-running production app, it could be bounded with an expiry strategy.

![alt text](image.png)