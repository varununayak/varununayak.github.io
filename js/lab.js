(() => {
  /* ==========================================================================
     Robotics Lab: Subtle Interactive Demos
     1. Autonomous Oval PID Tuner (kinematic bicycle model + live CTE scope)
     2. 2-Link IK Robot Arm Cursor Follower (toggleable desktop overlay)
     ========================================================================== */

  const ACCENT = '#0095eb';
  const INK = '#1f2933';
  const BORDER = '#dce2e9';

  function clamp(v, lo, hi) {
    return Math.max(lo, Math.min(hi, v));
  }

  function wrapAngle(a) {
    while (a > Math.PI) a -= Math.PI * 2;
    while (a < -Math.PI) a += Math.PI * 2;
    return a;
  }

  // Analytical 2-link planar IK solver (returns elbow & end-effector coords)
  function solve2LinkIK(bx, by, tx, ty, L1, L2, elbowSign = 1) {
    const dx = tx - bx;
    const dy = ty - by;
    const rawDist = Math.hypot(dx, dy) || 0.0001;
    const maxReach = L1 + L2 - 0.5;
    const minReach = Math.abs(L1 - L2) + 0.5;
    const dist = clamp(rawDist, minReach, maxReach);

    const baseAngle = Math.atan2(dy, dx);
    const cosA = clamp((L1 * L1 + dist * dist - L2 * L2) / (2 * L1 * dist), -1, 1);
    const angleA = Math.acos(cosA);
    const theta1 = baseAngle + elbowSign * angleA;

    const ex = bx + L1 * Math.cos(theta1);
    const ey = by + L1 * Math.sin(theta1);
    const ux = dx / rawDist;
    const uy = dy / rawDist;
    const fx = bx + ux * dist;
    const fy = by + uy * dist;
    const wristAngle = Math.atan2(fy - ey, fx - ex);

    return { ex, ey, fx, fy, wristAngle };
  }

  function setupHiDPI(canvas, logicalW, logicalH) {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = logicalW * dpr;
    canvas.height = logicalH * dpr;
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return ctx;
  }

  /* --------------------------------------------------------------------------
     1. Live PID Controller Track Toy (Autonomous VW GTI)
     -------------------------------------------------------------------------- */
  function createPidTrackGame(canvas, ui) {
    const W = 640;
    const H = 370;
    const ctx = setupHiDPI(canvas, W, H);

    const CX = 320;
    const CY = 185;
    const STRAIGHT_HALF = 138;
    const TURN_R = 114;
    const TRACK_HALF_W = 34;

    const WHEELBASE = 24;
    const SPEED = 175;
    const MAX_STEER = 0.68;

    let kp = 0.022;
    let ki = 0.002;
    let kd = 0.015;

    let car = null;
    let trail = [];
    let cteHistory = [];
    let integral = 0;
    let prevCte = 0;
    let prevSteer = 0;
    let jerkPenalty = 0;
    let lapStart = 0;
    let bestLap = null;
    let prevX = 0;
    let rafId = null;
    let running = false;

    function resetCar() {
      car = {
        x: CX - 40,
        y: CY - TURN_R + 12,
        theta: 0.04,
        steer: 0,
      };
      trail = [];
      cteHistory = [];
      integral = 0;
      prevCte = 0;
      prevSteer = 0;
      jerkPenalty = 0;
      lapStart = performance.now();
      prevX = car.x;
    }

    function nudgeCar() {
      if (!car) return;
      // Push laterally away from centerline to test disturbance rejection
      car.y += car.y < CY ? 18 : -18;
      car.theta += 0.22;
    }

    function setGains(p, i, d) {
      kp = p;
      ki = i;
      kd = d;
      ui.kp.value = String(p);
      ui.ki.value = String(i);
      ui.kd.value = String(d);
      ui.kpVal.textContent = p.toFixed(3);
      ui.kiVal.textContent = i.toFixed(3);
      ui.kdVal.textContent = d.toFixed(3);
    }

    // Closest point on clockwise rounded oval centerline
    function trackProjection(px, py) {
      const rx = px - CX;
      const ry = py - CY;

      let cx, cy, tx, ty;
      if (rx >= -STRAIGHT_HALF && rx <= STRAIGHT_HALF) {
        if (ry <= 0) {
          cx = CX + rx;
          cy = CY - TURN_R;
          tx = 1;
          ty = 0;
        } else {
          cx = CX + rx;
          cy = CY + TURN_R;
          tx = -1;
          ty = 0;
        }
      } else if (rx > STRAIGHT_HALF) {
        const dx = rx - STRAIGHT_HALF;
        const dy = ry;
        const d = Math.hypot(dx, dy) || 0.0001;
        cx = CX + STRAIGHT_HALF + (dx / d) * TURN_R;
        cy = CY + (dy / d) * TURN_R;
        tx = -dy / d;
        ty = dx / d;
      } else {
        const dx = rx + STRAIGHT_HALF;
        const dy = ry;
        const d = Math.hypot(dx, dy) || 0.0001;
        cx = CX - STRAIGHT_HALF + (dx / d) * TURN_R;
        cy = CY + (dy / d) * TURN_R;
        tx = -dy / d;
        ty = dx / d;
      }

      // Right-hand normal for clockwise motion (screen coords: +y down)
      const nrx = -ty;
      const nry = tx;
      const errX = px - cx;
      const errY = py - cy;
      // Positive CTE means car is to the left of centerline -> steer right (+delta)
      const cte = -(errX * nrx + errY * nry);
      const trackTheta = Math.atan2(ty, tx);
      return { cx, cy, cte, trackTheta };
    }

    function step() {
      const dt = 1 / 60;
      const proj = trackProjection(car.x, car.y);
      const cte = proj.cte;
      const dCte = (cte - prevCte) / dt;
      integral = clamp(integral + cte * dt, -80, 80);

      // Gentle feedforward curvature bias + pure PID cross-track feedback
      const headingErr = wrapAngle(proj.trackTheta - car.theta);
      const steerCmd = clamp(
        kp * cte + ki * integral + kd * dCte + 0.25 * headingErr,
        -MAX_STEER,
        MAX_STEER
      );

      // Realistic steering actuator lag (makes excessive Kp genuinely oscillate!)
      car.steer += (steerCmd - car.steer) * Math.min(1, dt * 9.5);

      car.theta = wrapAngle(car.theta + (SPEED / WHEELBASE) * Math.tan(car.steer) * dt);
      car.x += SPEED * Math.cos(car.theta) * dt;
      car.y += SPEED * Math.sin(car.theta) * dt;

      // Soft guardrail if user deliberately blows up the controller
      if (Math.abs(cte) > TRACK_HALF_W + 24) {
        const pushBack = Math.sign(cte) * (TRACK_HALF_W + 24 - Math.abs(cte));
        const nx = -Math.sin(proj.trackTheta);
        const ny = Math.cos(proj.trackTheta);
        car.x += nx * pushBack;
        car.y += ny * pushBack;
        integral *= 0.4;
      }

      // Lap detection across top straight start/finish line (x = CX, y < CY)
      if (car.y < CY && prevX < CX && car.x >= CX) {
        const now = performance.now();
        const lapSec = (now - lapStart) / 1000;
        if (lapSec > 2.5) {
          if (bestLap === null || lapSec < bestLap) {
            bestLap = lapSec;
          }
          ui.lap.textContent = `${lapSec.toFixed(2)}s`;
          ui.bestLap.textContent = `${bestLap.toFixed(2)}s`;
        }
        lapStart = now;
      }
      prevX = car.x;

      // Passenger comfort score penalizes rapid steering jerk & large lateral error
      const steerRate = Math.abs(car.steer - prevSteer) / dt;
      const instantDiscomfort = steerRate * 14 + Math.max(0, Math.abs(cte) - 6) * 2.2;
      jerkPenalty = jerkPenalty * 0.94 + instantDiscomfort * 0.06;
      const comfort = Math.round(clamp(100 - jerkPenalty, 0, 100));
      ui.comfort.textContent = `${comfort}%`;
      ui.cte.textContent = `${cte >= 0 ? '+' : ''}${cte.toFixed(1)}px`;

      prevCte = cte;
      prevSteer = car.steer;

      trail.push({ x: car.x, y: car.y });
      if (trail.length > 150) trail.shift();

      cteHistory.push(cte);
      if (cteHistory.length > 120) cteHistory.shift();
    }

    function traceOvalPath(radiusOffset) {
      const r = TURN_R + radiusOffset;
      ctx.beginPath();
      ctx.moveTo(CX - STRAIGHT_HALF, CY - r);
      ctx.lineTo(CX + STRAIGHT_HALF, CY - r);
      ctx.arc(CX + STRAIGHT_HALF, CY, r, -Math.PI / 2, Math.PI / 2);
      ctx.lineTo(CX - STRAIGHT_HALF, CY + r);
      ctx.arc(CX - STRAIGHT_HALF, CY, r, Math.PI / 2, -Math.PI / 2);
      ctx.closePath();
    }

    function draw() {
      ctx.clearRect(0, 0, W, H);

      // Track asphalt (light neutral surface)
      traceOvalPath(TRACK_HALF_W);
      ctx.fillStyle = '#edf1f5';
      ctx.fill();
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = BORDER;
      ctx.stroke();

      // Inner infield cutout
      traceOvalPath(-TRACK_HALF_W);
      ctx.fillStyle = '#fafbfc';
      ctx.fill();
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = BORDER;
      ctx.stroke();

      // Centerline reference
      traceOvalPath(0);
      ctx.setLineDash([7, 7]);
      ctx.lineWidth = 1.25;
      ctx.strokeStyle = '#c5cfd9';
      ctx.stroke();
      ctx.setLineDash([]);

      // Start / Finish line
      ctx.beginPath();
      ctx.moveTo(CX, CY - TURN_R - TRACK_HALF_W);
      ctx.lineTo(CX, CY - TURN_R + TRACK_HALF_W);
      ctx.lineWidth = 2;
      ctx.strokeStyle = 'rgba(52, 73, 94, 0.35)';
      ctx.stroke();

      // Infield live Cross-Track Error oscilloscope
      const scopeW = 220;
      const scopeH = 66;
      const sx = CX - scopeW / 2;
      const sy = CY - scopeH / 2 + 4;

      ctx.fillStyle = '#ffffff';
      ctx.strokeStyle = BORDER;
      ctx.lineWidth = 1;
      ctx.fillRect(sx, sy, scopeW, scopeH);
      ctx.strokeRect(sx, sy, scopeW, scopeH);

      // Zero error line
      ctx.beginPath();
      ctx.moveTo(sx, sy + scopeH / 2);
      ctx.lineTo(sx + scopeW, sy + scopeH / 2);
      ctx.strokeStyle = '#e6eaef';
      ctx.stroke();

      ctx.fillStyle = '#8b95a1';
      ctx.font = '500 9.5px "Roboto Mono", monospace';
      ctx.textAlign = 'left';
      ctx.fillText('CROSS-TRACK ERROR', sx + 8, sy - 6);

      if (cteHistory.length > 1) {
        ctx.beginPath();
        for (let i = 0; i < cteHistory.length; i++) {
          const px = sx + (i / 119) * scopeW;
          const py = sy + scopeH / 2 - clamp(cteHistory[i], -32, 32) * (scopeH / 68);
          if (i === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
        ctx.strokeStyle = ACCENT;
        ctx.lineWidth = 1.75;
        ctx.stroke();
      }

      // Car path trail
      if (trail.length > 1) {
        for (let i = 1; i < trail.length; i++) {
          ctx.beginPath();
          ctx.moveTo(trail[i - 1].x, trail[i - 1].y);
          ctx.lineTo(trail[i].x, trail[i].y);
          ctx.strokeStyle = `rgba(0, 149, 235, ${(i / trail.length) * 0.55})`;
          ctx.lineWidth = 2.2;
          ctx.stroke();
        }
      }

      // Top-down Golf GTI chassis
      ctx.save();
      ctx.translate(car.x, car.y);
      ctx.rotate(car.theta);

      // Front steerable wheels
      for (const wy of [-8, 8]) {
        ctx.save();
        ctx.translate(7, wy);
        ctx.rotate(car.steer);
        ctx.fillStyle = INK;
        ctx.fillRect(-3.5, -1.6, 7, 3.2);
        ctx.restore();
      }

      // Rear wheels
      ctx.fillStyle = INK;
      ctx.fillRect(-10.5, -9.6, 7, 3.2);
      ctx.fillRect(-10.5, 6.4, 7, 3.2);

      // Car body
      ctx.fillStyle = ACCENT;
      ctx.beginPath();
      ctx.roundRect(-13, -7.5, 26, 15, 4);
      ctx.fill();
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = '#ffffff';
      ctx.stroke();

      // Windshield
      ctx.fillStyle = 'rgba(255, 255, 255, 0.78)';
      ctx.beginPath();
      ctx.roundRect(1, -5.2, 6.5, 10.4, 2);
      ctx.fill();

      ctx.restore();
    }

    function loop() {
      if (!running) return;
      step();
      draw();
      rafId = requestAnimationFrame(loop);
    }

    ui.kp.addEventListener('input', () => setGains(Number(ui.kp.value), ki, kd));
    ui.ki.addEventListener('input', () => setGains(kp, Number(ui.ki.value), kd));
    ui.kd.addEventListener('input', () => setGains(kp, ki, Number(ui.kd.value)));

    setGains(kp, ki, kd);
    resetCar();

    return {
      start() {
        if (running) return;
        running = true;
        lapStart = performance.now();
        loop();
      },
      stop() {
        running = false;
        if (rafId) cancelAnimationFrame(rafId);
      },
      reset: resetCar,
      nudge: nudgeCar,
      preset(name) {
        if (name === 'tuned') setGains(0.022, 0.002, 0.015);
        else if (name === 'oscillate') setGains(0.068, 0.008, 0.001);
        else if (name === 'sluggish') setGains(0.004, 0.0, 0.002);
        nudgeCar();
      },
    };
  }

  /* --------------------------------------------------------------------------
     3. 2-Link Inverse Kinematics Robot Arm Cursor Follower
     -------------------------------------------------------------------------- */
  function createIKCursorArm(onStateChange) {
    let active = false;
    let canvas = null;
    let ctx = null;
    let dismissPill = null;
    let rafId = null;

    let mouse = { x: window.innerWidth * 0.68, y: window.innerHeight * 0.62 };
    let smooth = { x: mouse.x, y: mouse.y };
    let pinching = false;
    let pinchAmount = 0;
    let ripples = [];

    function isMobileOrTouch() {
      return (
        window.innerWidth <= 768 ||
        (window.matchMedia && window.matchMedia('(hover: none), (pointer: coarse)').matches)
      );
    }

    function resize() {
      if (!canvas) return;
      if (isMobileOrTouch()) {
        disable();
        return;
      }
      ctx = setupHiDPI(canvas, window.innerWidth, window.innerHeight);
    }

    function onMove(evt) {
      mouse.x = evt.clientX;
      mouse.y = evt.clientY;
    }

    function onDown(evt) {
      pinching = true;
      mouse.x = evt.clientX;
      mouse.y = evt.clientY;
      ripples.push({ x: smooth.x, y: smooth.y, r: 4, alpha: 0.55 });
    }

    function onUp() {
      pinching = false;
    }

    function draw() {
      if (!active || !ctx) return;
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      ctx.clearRect(0, 0, vw, vh);

      smooth.x += (mouse.x - smooth.x) * 0.14;
      smooth.y += (mouse.y - smooth.y) * 0.14;
      pinchAmount += ((pinching ? 1 : 0) - pinchAmount) * 0.25;

      const base = { x: vw - 44, y: vh + 6 };
      const diag = Math.hypot(vw, vh);
      const L1 = clamp(diag * 0.30, 260, 520);
      const L2 = L1 * 0.94;
      const ik = solve2LinkIK(base.x, base.y, smooth.x, smooth.y, L1, L2, -1);

      // Base mount semicircle
      ctx.beginPath();
      ctx.arc(base.x, base.y, 18, Math.PI, 0);
      ctx.fillStyle = 'rgba(247, 248, 250, 0.92)';
      ctx.fill();
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = 'rgba(52, 73, 94, 0.32)';
      ctx.stroke();

      // Robotic links (subtle architectural wireframe)
      ctx.lineCap = 'round';
      ctx.lineWidth = 8;
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.72)';
      ctx.beginPath();
      ctx.moveTo(base.x, base.y);
      ctx.lineTo(ik.ex, ik.ey);
      ctx.lineTo(ik.fx, ik.fy);
      ctx.stroke();

      ctx.lineWidth = 3;
      ctx.strokeStyle = 'rgba(52, 73, 94, 0.34)';
      ctx.beginPath();
      ctx.moveTo(base.x, base.y);
      ctx.lineTo(ik.ex, ik.ey);
      ctx.lineTo(ik.fx, ik.fy);
      ctx.stroke();

      // Elbow joint hub
      ctx.beginPath();
      ctx.arc(ik.ex, ik.ey, 6.5, 0, Math.PI * 2);
      ctx.fillStyle = '#ffffff';
      ctx.fill();
      ctx.lineWidth = 2;
      ctx.strokeStyle = 'rgba(52, 73, 94, 0.45)';
      ctx.stroke();

      ctx.beginPath();
      ctx.arc(ik.ex, ik.ey, 2.2, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(52, 73, 94, 0.45)';
      ctx.fill();

      // Parallel-jaw end-effector gripper
      ctx.save();
      ctx.translate(ik.fx, ik.fy);
      ctx.rotate(ik.wristAngle);

      const jawSpread = 7.5 - pinchAmount * 4.5;
      ctx.strokeStyle = 'rgba(0, 149, 235, 0.85)';
      ctx.lineWidth = 2.2;
      ctx.lineCap = 'round';

      // Wrist crossbar
      ctx.beginPath();
      ctx.moveTo(0, -jawSpread);
      ctx.lineTo(0, jawSpread);
      ctx.stroke();

      // Two fingers
      ctx.beginPath();
      ctx.moveTo(0, -jawSpread);
      ctx.lineTo(11, -jawSpread * 0.78);
      ctx.moveTo(0, jawSpread);
      ctx.lineTo(11, jawSpread * 0.78);
      ctx.stroke();

      // Wrist hub
      ctx.beginPath();
      ctx.arc(0, 0, 4.5, 0, Math.PI * 2);
      ctx.fillStyle = '#ffffff';
      ctx.fill();
      ctx.lineWidth = 2;
      ctx.strokeStyle = ACCENT;
      ctx.stroke();

      ctx.restore();

      // Click pinch ripples
      for (let i = ripples.length - 1; i >= 0; i--) {
        const rp = ripples[i];
        rp.r += 1.5;
        rp.alpha -= 0.025;
        if (rp.alpha <= 0) {
          ripples.splice(i, 1);
          continue;
        }
        ctx.beginPath();
        ctx.arc(rp.x, rp.y, rp.r, 0, Math.PI * 2);
        ctx.strokeStyle = `rgba(0, 149, 235, ${rp.alpha})`;
        ctx.lineWidth = 1.5;
        ctx.stroke();
      }

      rafId = requestAnimationFrame(draw);
    }

    function enable() {
      if (active || isMobileOrTouch()) return;
      active = true;
      canvas = document.createElement('canvas');
      canvas.className = 'ik-canvas';
      canvas.setAttribute('aria-hidden', 'true');
      document.body.appendChild(canvas);

      dismissPill = document.createElement('button');
      dismissPill.type = 'button';
      dismissPill.className = 'ik-dismiss-pill';
      dismissPill.textContent = 'IK Arm: On · Turn off';
      dismissPill.addEventListener('click', disable);
      document.body.appendChild(dismissPill);

      resize();
      window.addEventListener('resize', resize);
      window.addEventListener('pointermove', onMove, { passive: true });
      window.addEventListener('pointerdown', onDown, { passive: true });
      window.addEventListener('pointerup', onUp, { passive: true });

      onStateChange(true);
      draw();
    }

    function disable() {
      if (!active) return;
      active = false;
      if (rafId) cancelAnimationFrame(rafId);
      window.removeEventListener('resize', resize);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerdown', onDown);
      window.removeEventListener('pointerup', onUp);
      if (canvas) canvas.remove();
      if (dismissPill) dismissPill.remove();
      canvas = null;
      ctx = null;
      dismissPill = null;
      onStateChange(false);
    }

    return {
      isActive: () => active,
      toggle() {
        if (active) disable();
        else enable();
      },
      enable,
      disable,
    };
  }

  /* --------------------------------------------------------------------------
     Modal Wiring
     -------------------------------------------------------------------------- */
  const backdrop = document.getElementById('lab-backdrop');
  if (!backdrop) return;

  const closeBtn = document.getElementById('lab-close');
  const tabs = Array.from(backdrop.querySelectorAll('.lab-tab'));
  const panels = Array.from(backdrop.querySelectorAll('.lab-panel'));
  const ikToggleBtn = document.getElementById('ik-toggle-btn');

  let pidGame = null;

  const ikArm = createIKCursorArm((isOn) => {
    if (!ikToggleBtn) return;
    ikToggleBtn.textContent = isOn ? 'Turn Off' : 'Enable IK Arm';
    ikToggleBtn.classList.toggle('lab-btn-accent', !isOn);
  });

  function ensureInitialized(tabName) {
    if (tabName === 'pid' && !pidGame) {
      pidGame = createPidTrackGame(document.getElementById('pid-canvas'), {
        kp: document.getElementById('pid-kp'),
        ki: document.getElementById('pid-ki'),
        kd: document.getElementById('pid-kd'),
        kpVal: document.getElementById('pid-kp-val'),
        kiVal: document.getElementById('pid-ki-val'),
        kdVal: document.getElementById('pid-kd-val'),
        lap: document.getElementById('pid-lap'),
        bestLap: document.getElementById('pid-best-lap'),
        comfort: document.getElementById('pid-comfort'),
        cte: document.getElementById('pid-cte'),
      });
      document.getElementById('pid-nudge').addEventListener('click', () => pidGame.nudge());
      document.getElementById('pid-reset').addEventListener('click', () => pidGame.reset());
      backdrop.querySelectorAll('[data-pid-preset]').forEach((btn) => {
        btn.addEventListener('click', () => pidGame.preset(btn.dataset.pidPreset));
      });
    }
  }

  function switchTab(tabName) {
    tabs.forEach((t) => {
      const isMatch = t.dataset.labTab === tabName;
      t.classList.toggle('active', isMatch);
      t.setAttribute('aria-selected', String(isMatch));
    });
    panels.forEach((p) => {
      p.classList.toggle('active', p.dataset.labPanel === tabName);
    });

    if (pidGame) pidGame.stop();

    ensureInitialized(tabName);
    if (backdrop.classList.contains('is-open') && tabName === 'pid' && pidGame) {
      pidGame.start();
    }
  }

  function openLab(tabName = 'pid') {
    backdrop.classList.add('is-open');
    backdrop.setAttribute('aria-hidden', 'false');
    document.body.style.overflow = 'hidden';
    switchTab(tabName);
  }

  function closeLab() {
    backdrop.classList.remove('is-open');
    backdrop.setAttribute('aria-hidden', 'true');
    document.body.style.overflow = '';
    if (pidGame) pidGame.stop();
  }

  tabs.forEach((tab) => {
    tab.addEventListener('click', () => switchTab(tab.dataset.labTab));
  });

  if (ikToggleBtn) {
    ikToggleBtn.addEventListener('click', () => {
      const wasActive = ikArm.isActive();
      ikArm.toggle();
      if (!wasActive) {
        // Close modal so the user can immediately play with the arm over the page
        closeLab();
      }
    });
  }

  document.querySelectorAll('[data-open-lab]').forEach((trigger) => {
    trigger.addEventListener('click', () => {
      openLab(trigger.dataset.openLab || 'pid');
    });
  });

  if (closeBtn) closeBtn.addEventListener('click', closeLab);
  backdrop.addEventListener('click', (evt) => {
    if (evt.target === backdrop) closeLab();
  });
  document.addEventListener('keydown', (evt) => {
    if (evt.key === 'Escape' && backdrop.classList.contains('is-open')) {
      closeLab();
    }
  });
})();
