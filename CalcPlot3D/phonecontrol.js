/*
 * Phone Control
 * Adds a phone button to the CalcPlot3D toolbar. Clicking it shows a QR code;
 * scanning it opens CalcPlot3D/phone/ on a phone, which streams the phone's
 * orientation here through a small WebSocket relay.
 *
 * The phone's screen IS the xy-plane: graph x points to the phone's right,
 * graph y to the top of the phone, graph z straight out of the screen. Hold
 * the phone flat and z points up; hold it facing you and you look down the
 * z-axis at the xy-plane.
 *
 * The phone sends its orientation as a quaternion (phone axes -> earth axes:
 * east, north, up). To know where "you" are, we assume you face the computer
 * when you connect or tap Recenter, and take your facing direction from the
 * way the phone points then.
 */
(function () {
    "use strict";

    var RELAY_URL = "wss://calcplot3d-relay.seqback2schoolnight.workers.dev/ws";
    var QRCODE_URL = "../qrcode/qrcode.js";
    var SMOOTH = 0.45; // fraction of the way to the latest phone pose per frame

    var ws = null, room = null, phoneHere = false, retryMs = 1000, retryTimer = 0;
    var target = null, current = null;   // latest and smoothed phone quaternions [w,x,y,z]
    var base = null;                     // { focus, dist, upLen, b, u }: camera size + your viewpoint in earth axes
    var rebase = true, raf = 0, zoomLog = 0;  // zoomLog: zoom still to apply, as ln(factor)
    var ui = {};

    // ---------- Small math helpers ----------
    function qmul(a, b) {
        return [a[0] * b[0] - a[1] * b[1] - a[2] * b[2] - a[3] * b[3],
                a[0] * b[1] + a[1] * b[0] + a[2] * b[3] - a[3] * b[2],
                a[0] * b[2] - a[1] * b[3] + a[2] * b[0] + a[3] * b[1],
                a[0] * b[3] + a[1] * b[2] - a[2] * b[1] + a[3] * b[0]];
    }
    function qnorm(q) {
        var n = Math.hypot(q[0], q[1], q[2], q[3]) || 1;
        return [q[0] / n, q[1] / n, q[2] / n, q[3] / n];
    }
    function qlerp(a, b, t) { // normalized lerp along the short way
        var d = a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3], s = d < 0 ? -1 : 1;
        return qnorm([a[0] + (s * b[0] - a[0]) * t, a[1] + (s * b[1] - a[1]) * t,
                      a[2] + (s * b[2] - a[2]) * t, a[3] + (s * b[3] - a[3]) * t]);
    }
    function qmat(q) { // row-major 3x3
        var w = q[0], x = q[1], y = q[2], z = q[3];
        return [1 - 2 * (y * y + z * z), 2 * (x * y - w * z), 2 * (x * z + w * y),
                2 * (x * y + w * z), 1 - 2 * (x * x + z * z), 2 * (y * z - w * x),
                2 * (x * z - w * y), 2 * (y * z + w * x), 1 - 2 * (x * x + y * y)];
    }
    function sub(a, b) { return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]; }
    function cross(a, b) { return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]; }
    function len(a) { return Math.hypot(a[0], a[1], a[2]); }
    function scale(a, s) { return [a[0] * s, a[1] * s, a[2] * s]; }
    function unit(a) { return scale(a, 1 / (len(a) || 1)); }

    // ---------- Camera ----------
    function plot() { return window.app && window.app.Y ? window.app.Y : null; }

    // Keep the camera's distance and focus, and work out which way you face:
    // the horizontal direction the phone points away from you (its back when
    // held up, its top when lying flat). b = toward you, u = up, in earth axes.
    function captureBase(q) {
        var Y = plot();
        if (!Y) return null;
        var R = qmat(q), f = Y.focus.slice(0, 3), back = sub(Y.center.slice(0, 3), f);
        var col = function (i) { return [R[i], R[3 + i], R[6 + i]]; };
        var fwd = sub(col(1), col(2));                 // phone top minus phone front
        fwd[2] = 0;
        if (len(fwd) < 0.2) { fwd = col(1); fwd[2] = 0; }
        if (len(fwd) < 0.2) fwd = [0, 1, 0];
        fwd = unit(fwd);
        return { focus: f, dist: len(back) || 10, upLen: len(Y.up.slice(0, 3)) || 2,
                 b: scale(fwd, -1), u: [0, 0, 1] };
    }

    function applyPose(q) {
        var Y = plot();
        if (!Y || !base) return false;
        if (Y.X) { setStatus("Switch to 3D mode to steer with your phone"); return false; }
        // Graph axes = phone axes, so a direction in earth axes becomes graph
        // coordinates through R^T. The camera sits toward you, with your up.
        var R = qmat(q), B = base, f = B.focus;
        var toGraph = function (v) {
            return [R[0] * v[0] + R[3] * v[1] + R[6] * v[2],
                    R[1] * v[0] + R[4] * v[1] + R[7] * v[2],
                    R[2] * v[0] + R[5] * v[1] + R[8] * v[2]];
        };
        var dir = toGraph(B.b), upv = toGraph(B.u);
        Y.center = [f[0] + B.dist * dir[0], f[1] + B.dist * dir[1], f[2] + B.dist * dir[2], 1];
        Y.up = scale(upv, B.upLen).concat(1);
        return true;
    }

    // Zoom from the phone's zoom bar arrives as multiplicative steps; we ease
    // them in (in log space) so it glides instead of stepping.
    function applyZoom() {
        var Y = plot();
        if (!Y || typeof Y.zoom !== "number" || !zoomLog) return false;
        var step = Math.abs(zoomLog) < 1e-3 ? zoomLog : zoomLog * 0.5;
        zoomLog -= step;
        var minZoom = 0.001;
        try { minZoom = 0.05 / (Math.max(Y.domain.$v(), Y.domain.wv(), Y.domain.Mv()) / 4); } catch (e) {}
        Y.zoom = Math.min(1000, Math.max(minZoom, Y.zoom * Math.exp(step)));
        return true;
    }

    function frame() {
        raf = 0;
        var redraw = applyZoom();
        if (target) {
            if (rebase || !base || !current) {
                current = target.slice();
                base = captureBase(current);
                rebase = false;
                if (applyPose(current)) redraw = true;
            } else {
                var next = qlerp(current, target, SMOOTH);
                var moved = 1 - Math.abs(qdot(next, current));
                current = next;
                if (moved > 1e-10 && applyPose(current)) redraw = true;
            }
        }
        if (redraw) { var Y = plot(); Y.clear(); Y.tt(); }
        // keep easing toward the phone
        if (zoomLog || (target && current && 1 - Math.abs(qdot(current, target)) > 1e-10)) schedule();
    }
    function qdot(a, b) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3]; }
    function schedule() { if (!raf) raf = requestAnimationFrame(frame); }

    // ---------- Networking ----------
    function loadScript(src, ready) {
        if (ready()) return Promise.resolve();
        return new Promise(function (res, rej) {
            var s = document.createElement("script");
            s.src = src; s.onload = res; s.onerror = function () { rej(new Error("Could not load " + src)); };
            document.head.appendChild(s);
        });
    }

    function randomId() {
        var a = "abcdefghjkmnpqrstuvwxyz23456789", s = "", buf = new Uint32Array(10);
        crypto.getRandomValues(buf);
        for (var i = 0; i < buf.length; i++) s += a.charAt(buf[i] % a.length);
        return "cp3d-" + s;
    }

    function phoneURL() {
        var dir = location.pathname.replace(/[^/]*$/, "");
        return location.origin + dir + "phone/?id=" + encodeURIComponent(room);
    }

    // The computer and phone both connect to a tiny relay (Cloudflare Worker,
    // source in _tools/calcplot3d-relay) that passes messages between them.
    function startRelay() {
        if (ws && ws.readyState <= 1) return;
        clearTimeout(retryTimer);
        if (!room) room = randomId();
        if (!phoneHere) setStatus("Getting a link ready…");
        var s = new WebSocket(RELAY_URL + "?room=" + room + "&role=desk");
        ws = s;
        s.onopen = function () {
            retryMs = 1000;
            drawQR();
            if (!phoneHere) setStatus("Scan the code with your phone's camera");
        };
        s.onmessage = function (ev) {
            var m;
            try { m = JSON.parse(ev.data); } catch (e) { return; }
            if (!m || typeof m !== "object") return;
            if (m.t === "peer") {
                setPhone(!!m.here);
            } else if (m.t === "q" && Array.isArray(m.q) && m.q.length === 4 && m.q.every(isFinite)) {
                if (!phoneHere) setPhone(true);
                target = qnorm(m.q.map(Number));
                schedule();
            } else if (m.t === "zoom" && isFinite(m.f) && m.f > 0) {
                zoomLog = Math.max(-3, Math.min(3, zoomLog + Math.log(Math.min(4, Math.max(0.25, +m.f)))));
                schedule();
            } else if (m.t === "rebase") {
                rebase = true; schedule();
            }
        };
        s.onclose = function () {
            if (ws !== s) return;
            ws = null;
            setPhone(false);
            setStatus("Reconnecting…");
            retryTimer = setTimeout(startRelay, retryMs);
            retryMs = Math.min(retryMs * 2, 15000);
        };
    }

    function send(m) { if (ws && ws.readyState === 1) ws.send(JSON.stringify(m)); }

    function setPhone(on) {
        if (on === phoneHere) return;
        phoneHere = on;
        target = null; current = null; base = null; rebase = true;
        if (on) {
            var Y = plot();
            if (Y && Y.pO) Y.pO(); // stop auto-spin so it doesn't fight the phone
            setTimeout(closeDialog, 900);
        }
        setConnected(on);
    }

    function disconnect() {
        send({ t: "bye" }); // the phone hangs up when it gets this
        setPhone(false);
    }

    // ---------- UI ----------
    var PHONE_SVG =
        '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" focusable="false">' +
        '<rect x="6.5" y="2" width="11" height="20" rx="2.2" fill="none" stroke="currentColor" stroke-width="1.8"/>' +
        '<line x1="10.5" y1="18.6" x2="13.5" y2="18.6" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>';

    function css() {
        var st = document.createElement("style");
        st.textContent =
            "#phoneButton{position:relative;color:#222;padding:0;display:inline-flex;align-items:center;justify-content:center}" +
            "#phoneButton.on{color:#fff;background:#2a7f4f;border-color:#1f5f3b}" +
            "#phoneButton.on::after{content:'';position:absolute;top:2px;right:2px;width:7px;height:7px;border-radius:50%;background:#7CFC9A;box-shadow:0 0 0 1px #1f5f3b}" +
            "#phoneDialog{position:fixed;inset:0;z-index:100000;display:flex;align-items:center;justify-content:center;background:rgba(0,0,0,.35)}" +
            "#phoneDialog[hidden]{display:none}" +
            "#phoneDialog .box{background:#fff;border:2px solid #2a7f4f;border-radius:8px;padding:18px 20px;width:min(340px,calc(100vw - 32px));font-family:Georgia,'Times New Roman',serif;box-shadow:0 8px 30px rgba(0,0,0,.25);text-align:center;user-select:text;-webkit-user-select:text}" +
            "#phoneDialog h3{margin:0 0 6px;font-size:20px}" +
            "#phoneDialog p{margin:0 0 10px;font-size:14px;color:#333;line-height:1.4}" +
            "#phoneQR{width:220px;height:220px;margin:6px auto 8px;display:flex;align-items:center;justify-content:center;background:#f4f4f4;border-radius:6px}" +
            "#phoneQR svg{width:220px;height:220px;display:block}" +
            "#phoneQR.connected{background:#e8f5ec;color:#2a7f4f;font-size:56px}" +
            "#phoneLink{display:block;font-size:11px;color:#555;word-break:break-all;margin-bottom:8px}" +
            "#phoneStatus{font-size:14px;min-height:1.4em;color:#2a7f4f;font-weight:bold}" +
            "#phoneWarn{font-size:12px;color:#b00;margin-top:6px}" +
            "#phoneDialog .row{display:flex;gap:8px;justify-content:center;margin-top:12px}" +
            "#phoneDialog button{font-size:15px;padding:6px 14px;border-radius:4px;border:1px solid #888;background:#eee;cursor:pointer}" +
            "#phoneDialog button.go{background:#2a7f4f;color:#fff;border-color:#2a7f4f}";
        document.head.appendChild(st);
    }

    function build() {
        var bar = document.getElementById("toolButtonBar");
        if (!bar || document.getElementById("phoneButton")) return;
        var btn = document.createElement("button");
        btn.type = "button";
        btn.id = "phoneButton";
        btn.className = "toolbutton mobilebutton";
        btn.title = "Steer the graph with your phone";
        btn.setAttribute("aria-label", "Steer the graph with your phone");
        btn.innerHTML = PHONE_SVG;
        bar.appendChild(btn);
        btn.addEventListener("click", openDialog);
        ui.button = btn;

        var d = document.createElement("div");
        d.id = "phoneDialog";
        d.hidden = true;
        d.innerHTML =
            '<div class="box" role="dialog" aria-modal="true" aria-labelledby="phoneTitle">' +
            '<h3 id="phoneTitle">Steer with your phone</h3>' +
            '<p>Scan this with your phone, tap <b>Start</b>, then turn your phone to turn the graph.</p>' +
            '<div id="phoneQR"></div>' +
            '<a id="phoneLink" target="_blank" rel="noopener"></a>' +
            '<div id="phoneStatus" role="status" aria-live="polite"></div>' +
            '<div id="phoneWarn" hidden></div>' +
            '<div class="row"><button type="button" id="phoneDisconnect" hidden>Disconnect</button>' +
            '<button type="button" class="go" id="phoneClose">Close</button></div></div>';
        document.body.appendChild(d);
        ui.dialog = d;
        ui.qr = d.querySelector("#phoneQR");
        ui.link = d.querySelector("#phoneLink");
        ui.status = d.querySelector("#phoneStatus");
        ui.warn = d.querySelector("#phoneWarn");
        ui.disc = d.querySelector("#phoneDisconnect");
        d.querySelector("#phoneClose").addEventListener("click", closeDialog);
        ui.disc.addEventListener("click", disconnect);
        d.addEventListener("click", function (e) { if (e.target === d) closeDialog(); });
        d.addEventListener("keydown", function (e) {
            if (e.key === "Escape") closeDialog();
            e.stopPropagation(); // keep CalcPlot3D's keyboard shortcuts out of the way
        });

        if (/^(localhost|127\.|0\.0\.0\.0|\[::1\])/.test(location.hostname) || location.protocol !== "https:") {
            ui.warn.hidden = false;
            ui.warn.textContent = "Heads up: your phone needs to open this over https on the real site " +
                "(e.g. lukepopler.me), not localhost.";
        }
    }

    function drawQR() {
        var url = phoneURL();
        ui.link.href = url;
        ui.link.textContent = url;
        if (phoneHere) return;
        loadScript(QRCODE_URL, function () { return typeof qrcode === "function"; }).then(function () {
            var qr = qrcode(0, "M");
            qr.addData(url);
            qr.make();
            ui.qr.className = "";
            ui.qr.innerHTML = qr.createSvgTag({ cellSize: 4, margin: 2, scalable: true });
        }).catch(function () { ui.qr.textContent = "Couldn't draw the QR code. Open the link below on your phone."; });
    }

    function openDialog() {
        ui.dialog.hidden = false;
        ui.dialog.querySelector("#phoneClose").focus();
        if (phoneHere) { showConnected(); return; }
        ui.qr.className = "";
        if (!ws || ws.readyState !== 1) ui.qr.textContent = "…";
        else drawQR();
        startRelay();
    }
    function closeDialog() { ui.dialog.hidden = true; }

    function showConnected() {
        ui.qr.className = "connected";
        ui.qr.innerHTML = "&#10003;";
        setStatus("Phone connected. Turn it to turn the graph.");
        ui.disc.hidden = false;
    }

    function setConnected(on) {
        ui.button.classList.toggle("on", on);
        ui.button.title = on ? "Phone connected (click for options)" : "Steer the graph with your phone";
        if (on) {
            showConnected();
            var msg = document.getElementById("message");
            if (msg) msg.textContent = "Phone connected — turn it to turn the graph";
        } else {
            ui.disc.hidden = true;
            if (ws && ws.readyState === 1) { drawQR(); setStatus("Phone disconnected. Scan again to reconnect."); }
        }
    }

    function setStatus(s) { if (ui.status) ui.status.textContent = s; }

    window.PhoneControl = {
        // For testing without a phone: feed a quaternion as if the phone sent it.
        feed: function (q) { target = qnorm(q); schedule(); },
        rebase: function () { rebase = true; }
    };

    window.addEventListener("load", function () {
        css();
        var tries = 0;
        (function wait() {
            if (document.getElementById("toolButtonBar") || tries++ > 50) build();
            else setTimeout(wait, 100);
        })();
    });
})();
