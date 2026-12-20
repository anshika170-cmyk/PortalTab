(() => {
  "use strict";

  const channel = new BroadcastChannel("portaltab-sync");
  const canvas = document.getElementById("world");
  const ctx = canvas.getContext("2d");
  const windowId = crypto.randomUUID();
  const HEARTBEAT_MS = 400;
  const PEER_TIMEOUT_MS = 1500;
  const EDGE_TOLERANCE = 34;
  const BALL_RADIUS = 13;
  const MAX_FLICK_SPEED = 1250;

  const peers = new Map();
  const receivedHandoffs = new Set();
  let peer = null;
  let portal = { left: false, right: false };
  let active = true;
  let ball = null;
  let dragging = false;
  let dragStart = null;
  let pointerNow = null;
  let lastFrame = performance.now();
  let lastBoundsBroadcast = 0;
  let animationId = 0;

  const $ = (id) => document.getElementById(id);
  $("windowId").textContent = windowId.slice(0, 8);

  function resizeCanvas() {
    const dpr = Math.max(1, window.devicePixelRatio || 1);
    canvas.width = Math.round(innerWidth * dpr);
    canvas.height = Math.round(innerHeight * dpr);
    canvas.style.width = `${innerWidth}px`;
    canvas.style.height = `${innerHeight}px`;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  // Convert viewport coordinates to the content area's desktop-screen coordinates.
  function getWindowBounds(id = windowId) {
    const chromeOffsetY = Math.max(0, window.outerHeight - window.innerHeight);
    return {
      id,
      x: window.screenX,
      y: window.screenY + chromeOffsetY,
      width: window.innerWidth,
      height: window.innerHeight,
      hasBall: Boolean(ball),
      timestamp: Date.now()
    };
  }

  function broadcastBounds() {
    channel.postMessage({ type: "heartbeat", bounds: getWindowBounds() });
  }

  function detectPortal() {
    portal = { left: false, right: false };
    peer = null;
    const mine = getWindowBounds();

    for (const candidate of peers.values()) {
      const verticalOverlap = Math.min(mine.y + mine.height, candidate.y + candidate.height) -
                              Math.max(mine.y, candidate.y);
      if (verticalOverlap <= 0) continue;
      const alignedY = Math.abs(mine.y - candidate.y) < Math.max(mine.height, candidate.height);
      if (!alignedY) continue;

      const rightGap = candidate.x - (mine.x + mine.width);
      const leftGap = mine.x - (candidate.x + candidate.width);
      if (Math.abs(rightGap) <= EDGE_TOLERANCE) {
        portal.right = true; peer = candidate; break;
      }
      if (Math.abs(leftGap) <= EDGE_TOLERANCE) {
        portal.left = true; peer = candidate; break;
      }
    }

    document.body.classList.toggle("portal-left", portal.left);
    document.body.classList.toggle("portal-right", portal.right);
    $("portalStatus").textContent = portal.right ? "Active · Right" : portal.left ? "Active · Left" : "Solid walls";
    $("peerStatus").textContent = peers.size ? "Connected" : "Waiting for peer";
    $("statusDot").classList.toggle("online", peers.size > 0);
  }

  function updatePeerHud() {
    $("ownerStatus").textContent = ball ? "This window" : "Peer / inactive";
  }

  function spawnBall(x = innerWidth * 0.52, y = innerHeight * 0.52, vx = 360, vy = -170) {
    ball = { x, y, vx, vy, radius: BALL_RADIUS };
    active = true;
    updatePeerHud();
  }

  function handleMessage(message) {
    if (!message || message.from === windowId) return;

    if (message.type === "heartbeat" && message.bounds) {
      peers.set(message.bounds.id, message.bounds);
      detectPortal();
      return;
    }

    if (message.type === "handoff" && message.to === windowId && message.ball) {
      if (receivedHandoffs.has(message.handoffId)) return;
      receivedHandoffs.add(message.handoffId);
      // The sender has already relinquished ownership. Accept only while this tab has no ball.
      if (ball) {
        channel.postMessage({ type: "handoff-rejected", from: windowId, to: message.from, handoffId: message.handoffId });
        return;
      }
      ball = {
        x: message.ball.x,
        y: message.ball.y,
        vx: message.ball.vx,
        vy: message.ball.vy,
        radius: BALL_RADIUS
      };
      active = true;
      updatePeerHud();
      return;
    }

    if (message.type === "handoff-rejected" && message.to === windowId) {
      // Fail safe: if the receiver cannot accept, restore the ball just inside this edge.
      if (!ball && message.handoffId === pendingHandoffId) {
        ball = pendingFallbackBall;
        active = true;
        updatePeerHud();
      }
    }
  }

  let pendingHandoffId = null;
  let pendingFallbackBall = null;
  channel.addEventListener("message", (event) => handleMessage(event.data));

  function transferBall(side) {
    if (!ball || !peer || !portal[side]) return false;

    // Convert the ball center into desktop coordinates, then into the peer's viewport.
    const mine = getWindowBounds();
    const screenX = mine.x + ball.x;
    const screenY = mine.y + ball.y;
    const outgoing = {
      x: screenX - peer.x,
      y: screenY - peer.y,
      vx: ball.vx,
      vy: ball.vy
    };

    const handoffId = crypto.randomUUID();
    pendingHandoffId = handoffId;
    pendingFallbackBall = { ...ball, x: side === "right" ? innerWidth - BALL_RADIUS - 1 : BALL_RADIUS + 1 };
    // Critical duplicate prevention: relinquish local ownership BEFORE broadcasting.
    ball = null;
    active = false;
    updatePeerHud();

    channel.postMessage({
      type: "handoff",
      from: windowId,
      to: peer.id,
      handoffId,
      ball: outgoing
    });
    return true;
  }

  function updatePhysics(dt) {
    if (!ball || dragging) return;
    ball.x += ball.vx * dt;
    ball.y += ball.vy * dt;

    // Mild air resistance, independent of frame rate.
    const damping = Math.pow(0.999, dt * 60);
    ball.vx *= damping;
    ball.vy *= damping;

    if (ball.y - BALL_RADIUS < 0) {
      ball.y = BALL_RADIUS; ball.vy = Math.abs(ball.vy);
    } else if (ball.y + BALL_RADIUS > innerHeight) {
      ball.y = innerHeight - BALL_RADIUS; ball.vy = -Math.abs(ball.vy);
    }

    if (ball.x - BALL_RADIUS <= 0) {
      if (portal.left && transferBall("left")) return;
      ball.x = BALL_RADIUS; ball.vx = Math.abs(ball.vx);
    } else if (ball.x + BALL_RADIUS >= innerWidth) {
      if (portal.right && transferBall("right")) return;
      ball.x = innerWidth - BALL_RADIUS; ball.vx = -Math.abs(ball.vx);
    }
  }

  function draw() {
    ctx.clearRect(0, 0, innerWidth, innerHeight);
    // Subtle center grid.
    ctx.save();
    ctx.strokeStyle = "rgba(135, 169, 211, .045)";
    ctx.lineWidth = 1;
    const step = 42;
    for (let x = 0; x < innerWidth; x += step) {
      ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, innerHeight); ctx.stroke();
    }
    for (let y = 0; y < innerHeight; y += step) {
      ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(innerWidth, y); ctx.stroke();
    }
    ctx.restore();

    if (portal.left) drawPortalEdge("left");
    if (portal.right) drawPortalEdge("right");

    if (ball) {
      const glow = ctx.createRadialGradient(ball.x, ball.y, 2, ball.x, ball.y, 34);
      glow.addColorStop(0, "rgba(83, 190, 255, .35)");
      glow.addColorStop(1, "rgba(83, 190, 255, 0)");
      ctx.fillStyle = glow;
      ctx.beginPath(); ctx.arc(ball.x, ball.y, 34, 0, Math.PI * 2); ctx.fill();

      ctx.shadowColor = "#56c5ff"; ctx.shadowBlur = 19;
      const gradient = ctx.createRadialGradient(ball.x - 4, ball.y - 5, 1, ball.x, ball.y, BALL_RADIUS);
      gradient.addColorStop(0, "#ffffff"); gradient.addColorStop(.25, "#9be4ff"); gradient.addColorStop(1, "#2584d5");
      ctx.fillStyle = gradient;
      ctx.beginPath(); ctx.arc(ball.x, ball.y, BALL_RADIUS, 0, Math.PI * 2); ctx.fill();
      ctx.shadowBlur = 0;
      if (dragging && pointerNow) {
        ctx.strokeStyle = "rgba(130, 218, 255, .75)";
        ctx.lineWidth = 2;
        ctx.beginPath(); ctx.moveTo(ball.x, ball.y); ctx.lineTo(pointerNow.x, pointerNow.y); ctx.stroke();
      }
    }
  }

  function drawPortalEdge(side) {
    const x = side === "left" ? 2 : innerWidth - 2;
    const gradient = ctx.createLinearGradient(side === "left" ? 0 : innerWidth - 20, 0, side === "left" ? 20 : innerWidth, 0);
    gradient.addColorStop(0, "rgba(50, 190, 255, 0)");
    gradient.addColorStop(.5, "rgba(50, 190, 255, .20)");
    gradient.addColorStop(1, "rgba(50, 190, 255, 0)");
    ctx.fillStyle = gradient;
    ctx.fillRect(side === "left" ? 0 : innerWidth - 20, 0, 20, innerHeight);
    ctx.save();
    ctx.shadowColor = "#46caff"; ctx.shadowBlur = 16;
    ctx.strokeStyle = "rgba(95, 213, 255, .9)"; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, innerHeight); ctx.stroke();
    ctx.restore();
  }

  function frame(now) {
    const dt = Math.min((now - lastFrame) / 1000, 0.04);
    lastFrame = now;
    updatePhysics(dt);
    draw();

    if (now - lastBoundsBroadcast > HEARTBEAT_MS) {
      broadcastBounds();
      lastBoundsBroadcast = now;
    }

    const cutoff = Date.now() - PEER_TIMEOUT_MS;
    for (const [id, bounds] of peers) {
      if (bounds.timestamp < cutoff) peers.delete(id);
    }
    detectPortal();
    animationId = requestAnimationFrame(frame);
  }

  function pointerPosition(event) {
    const rect = canvas.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  }

  canvas.addEventListener("pointerdown", (event) => {
    if (!ball) return;
    const p = pointerPosition(event);
    if (Math.hypot(p.x - ball.x, p.y - ball.y) <= BALL_RADIUS + 10) {
      dragging = true;
      pointerNow = p;
      dragStart = { x: ball.x, y: ball.y, time: performance.now() };
      ball.vx = 0; ball.vy = 0;
      canvas.setPointerCapture(event.pointerId);
    }
  });

  canvas.addEventListener("pointermove", (event) => {
    if (!dragging || !ball) return;
    pointerNow = pointerPosition(event);
    ball.x = pointerNow.x;
    ball.y = pointerNow.y;
  });

  canvas.addEventListener("pointerup", (event) => {
    if (!dragging || !ball) return;
    const p = pointerPosition(event);
    const elapsed = Math.max((performance.now() - dragStart.time) / 1000, 0.05);
    // Flick direction is opposite the drag vector; speed is capped for stability.
    let vx = (dragStart.x - p.x) / elapsed;
    let vy = (dragStart.y - p.y) / elapsed;
    const speed = Math.hypot(vx, vy);
    if (speed > MAX_FLICK_SPEED) { vx *= MAX_FLICK_SPEED / speed; vy *= MAX_FLICK_SPEED / speed; }
    ball.vx = vx; ball.vy = vy;
    dragging = false; dragStart = null; pointerNow = null;
  });

  $("spawnButton").addEventListener("click", () => {
    // Avoid intentionally creating a second ball when the peer reports ownership.
    const peerOwnsBall = [...peers.values()].some((item) => item.hasBall);
    if (!ball && peerOwnsBall) {
      $("ownerStatus").textContent = "Peer owns ball";
      return;
    }
    spawnBall(innerWidth * 0.5, innerHeight * 0.5, 360, -170);
  });

  window.addEventListener("resize", () => {
    resizeCanvas();
    broadcastBounds();
    detectPortal();
    if (ball) {
      ball.x = Math.min(Math.max(ball.x, BALL_RADIUS), innerWidth - BALL_RADIUS);
      ball.y = Math.min(Math.max(ball.y, BALL_RADIUS), innerHeight - BALL_RADIUS);
    }
  });

  window.addEventListener("beforeunload", () => {
    channel.postMessage({ type: "goodbye", from: windowId });
    cancelAnimationFrame(animationId);
    channel.close();
  });

  channel.addEventListener("message", (event) => {
    const msg = event.data;
    if (msg?.type === "goodbye" && msg.from) {
      peers.delete(msg.from);
      detectPortal();
    }
  });

  resizeCanvas();
  // Startup election: after peers have had time to announce themselves,
  // only the lowest-ID tab spawns when nobody reports an existing ball.
  broadcastBounds();
  window.setTimeout(() => {
    const peerOwnsBall = [...peers.values()].some((item) => item.hasBall);
    const lowerIdPeerExists = [...peers.keys()].some((id) => id < windowId);
    if (!peerOwnsBall && !lowerIdPeerExists && !ball) {
      spawnBall();
    }
  }, 900);
  animationId = requestAnimationFrame(frame);
})();
