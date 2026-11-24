/*
 * Name -> Vector Field
 * Adds a "Name Vector Field" item to the CalcPlot3D main menu. You type a name
 * and it builds F = <0, N(x,y), 0>, where N is 1 inside the letters and 0
 * outside, so the arrows spell the name.
 *
 * Letters are drawn with strokes, each one a step-function band:
 *   bars:      (1+sgn(x-a))*(1+sgn(b-x))*(1+sgn(y-c))*(1+sgn(d-y))
 *   diagonals: (1+sgn(w-abs(x-p*y-q)))*(...y range...)
 *   curves:    (1+sgn(w-abs(sqrt(((x-h)/rx)^2+((y-k)/ry)^2)-1)))*(...clip...)
 * and N = sgn(sum of strokes), so places where strokes overlap still get a
 * single, normal-length arrow.
 */
(function () {
    "use strict";

    // ---------- Stroke font ----------
    // Font units: letters run from y=-0.75 to y=0.75, strokes are 0.25 thick.
    // R = bar (outer corners), L = diagonal (centerline),
    // E = elliptical arc (center, radii, optional clips like "x>0.5").
    var T = 0.25, HW = T / 2;
    function R(x0, y0, x1, y1) { return { t: "R", x0: x0, y0: y0, x1: x1, y1: y1 }; }
    function L(xa, ya, xb, yb) { return { t: "L", xa: xa, ya: ya, xb: xb, yb: yb }; }
    function E(cx, cy, rx, ry, clips) { return { t: "E", cx: cx, cy: cy, rx: rx, ry: ry, clips: clips || [] }; }
    var STEM = R(0, -0.75, 0.25, 0.75);

    var FONT = {
        A: [1, [L(0.125, -0.75, 0.5, 0.75), L(0.875, -0.75, 0.5, 0.75), R(0.25, -0.3, 0.75, -0.05)]],
        B: [1, [STEM, R(0.25, 0.5, 0.6, 0.75), R(0.25, -0.125, 0.6, 0.125), R(0.25, -0.75, 0.6, -0.5),
                E(0.6, 0.3125, 0.275, 0.3125, ["x>0.6"]), E(0.6, -0.3125, 0.275, 0.3125, ["x>0.6"])]],
        C: [1, [E(0.5, 0, 0.375, 0.625, ["x<0.5"]), E(0.5, 0, 0.375, 0.625, ["x>0.5", "y>0.3"]),
                E(0.5, 0, 0.375, 0.625, ["x>0.5", "y<-0.3"])]],
        D: [1, [STEM, R(0.25, 0.5, 0.4, 0.75), R(0.25, -0.75, 0.4, -0.5), E(0.4, 0, 0.475, 0.625, ["x>0.4"])]],
        E: [1, [STEM, R(0.25, 0.5, 1, 0.75), R(0.25, -0.125, 0.8, 0.125), R(0.25, -0.75, 1, -0.5)]],
        F: [0.95, [STEM, R(0.25, 0.5, 0.95, 0.75), R(0.25, -0.125, 0.8, 0.125)]],
        G: [1, [E(0.5, 0, 0.375, 0.625, ["x<0.5"]), E(0.5, 0, 0.375, 0.625, ["x>0.5", "y>0.3"]),
                E(0.5, 0, 0.375, 0.625, ["x>0.5", "y<0"]), R(0.5, -0.125, 1, 0.125)]],
        H: [1, [STEM, R(0.75, -0.75, 1, 0.75), R(0.25, -0.125, 0.75, 0.125)]],
        I: [0.25, [STEM]],
        J: [0.85, [R(0.6, -0.3, 0.85, 0.75), E(0.425, -0.3, 0.3, 0.325, ["y<-0.3"])]],
        K: [1, [STEM, L(0.3, 0, 0.875, 0.75), L(0.3, 0, 0.875, -0.75)]],
        L: [1, [STEM, R(0.25, -0.75, 1, -0.5)]],
        M: [1.2, [STEM, R(0.95, -0.75, 1.2, 0.75), L(0.15, 0.75, 0.6, -0.15), L(1.05, 0.75, 0.6, -0.15)]],
        N: [1, [STEM, R(0.75, -0.75, 1, 0.75), L(0.15, 0.75, 0.85, -0.75)]],
        O: [1, [E(0.5, 0, 0.375, 0.625)]],
        P: [0.95, [STEM, R(0.25, 0.5, 0.55, 0.75), R(0.25, -0.125, 0.55, 0.125),
                   E(0.55, 0.3125, 0.275, 0.3125, ["x>0.55"])]],
        Q: [1, [E(0.5, 0, 0.375, 0.625), L(0.6, -0.35, 0.95, -0.75)]],
        R: [1, [STEM, R(0.25, 0.5, 0.55, 0.75), R(0.25, -0.125, 0.55, 0.125),
                E(0.55, 0.3125, 0.275, 0.3125, ["x>0.55"]), L(0.5, -0.05, 0.875, -0.75)]],
        S: [0.95, [E(0.475, 0.3125, 0.35, 0.3125, ["x<0.475"]), E(0.475, 0.3125, 0.35, 0.3125, ["x>0.475", "y>0.45"]),
                   E(0.475, -0.3125, 0.35, 0.3125, ["x>0.475"]), E(0.475, -0.3125, 0.35, 0.3125, ["x<0.475", "y<-0.45"])]],
        T: [1, [R(0, 0.5, 1, 0.75), R(0.375, -0.75, 0.625, 0.5)]],
        U: [1, [R(0, -0.3, 0.25, 0.75), R(0.75, -0.3, 1, 0.75), E(0.5, -0.3, 0.375, 0.325, ["y<-0.3"])]],
        V: [1, [L(0.125, 0.75, 0.5, -0.75), L(0.875, 0.75, 0.5, -0.75)]],
        W: [1.4, [L(0.125, 0.75, 0.4, -0.75), L(0.7, 0.35, 0.4, -0.75), L(0.7, 0.35, 1, -0.75), L(1.275, 0.75, 1, -0.75)]],
        X: [1, [L(0.125, 0.75, 0.875, -0.75), L(0.875, 0.75, 0.125, -0.75)]],
        Y: [1, [L(0.125, 0.75, 0.5, 0), L(0.875, 0.75, 0.5, 0), R(0.375, -0.75, 0.625, 0)]],
        Z: [1, [R(0, 0.5, 1, 0.75), R(0, -0.75, 1, -0.5), L(0.8, 0.5, 0.2, -0.5)]],
        0: [1, [E(0.5, 0, 0.375, 0.625), L(0.7, 0.4, 0.3, -0.4)]],
        1: [0.6, [R(0.35, -0.75, 0.6, 0.75), L(0.475, 0.7, 0.1, 0.35)]],
        2: [1, [E(0.5, 0.3, 0.375, 0.325, ["y>0.1"]), L(0.82, 0.1, 0.15, -0.55), R(0, -0.75, 1, -0.5)]],
        3: [0.95, [E(0.45, 0.3125, 0.375, 0.3125, ["x>0.3"]), E(0.45, -0.3125, 0.375, 0.3125, ["x>0.3"])]],
        4: [1, [R(0.6, -0.75, 0.85, 0.75), R(0, -0.375, 1, -0.125), L(0.725, 0.75, 0.125, -0.25)]],
        5: [1, [R(0, 0.5, 0.95, 0.75), R(0, -0.1, 0.25, 0.75), R(0.25, -0.1, 0.45, 0.15),
                E(0.45, -0.3, 0.425, 0.325, ["x>0.45"]), R(0, -0.75, 0.45, -0.5)]],
        6: [1, [E(0.5, -0.3, 0.375, 0.325), R(0, -0.3, 0.25, 0.35), E(0.5, 0.35, 0.375, 0.275, ["y>0.35"])]],
        7: [1, [R(0, 0.5, 1, 0.75), L(0.85, 0.5, 0.35, -0.75)]],
        8: [1, [E(0.5, 0.3375, 0.325, 0.2875), E(0.5, -0.3, 0.375, 0.325)]],
        9: [1, [E(0.5, 0.3, 0.375, 0.325), R(0.75, -0.35, 1, 0.3), E(0.5, -0.35, 0.375, 0.275, ["y<-0.35"])]],
        "!": [0.25, [R(0, -0.25, 0.25, 0.75), R(0, -0.75, 0.25, -0.5)]],
        ".": [0.25, [R(0, -0.75, 0.25, -0.5)]],
        "-": [0.6, [R(0, -0.125, 0.6, 0.125)]],
        "'": [0.25, [R(0, 0.35, 0.25, 0.75)]],
        " ": [0.5, []]
    };

    var GAP = 0.2, MAX_CHARS = 14, WIN = 2;
    var ONE_LINE_MAX = 7.2;  // font units; longer names wrap onto two lines
    var MAX_COLS = 81;       // arrowheads are a fixed pixel size, so cap the density

    function cleanName(raw) {
        return String(raw || "").toUpperCase().split("").filter(function (ch) {
            return Object.prototype.hasOwnProperty.call(FONT, ch);
        }).join("").replace(/\s+/g, " ").trim().slice(0, MAX_CHARS);
    }

    function num(v) {
        var s = (Math.round(v * 10000) / 10000).toString();
        return s === "-0" ? "0" : s;
    }
    // "x-a" with the sign folded in, e.g. x+1.2 instead of x-(-1.2)
    function minus(name, v) { return v < 0 ? name + "+" + num(-v) : v === 0 ? name : name + "-" + num(v); }
    function step(expr) { return "(1+sgn(" + expr + "))"; }  // 2 if expr>0, 0 if expr<0
    // "a-p*b" with the sign folded in
    function lin(a, p, b) {
        p = Math.round(p * 10000) / 10000;
        return p === 0 ? a : a + (p > 0 ? "-" : "+") + num(Math.abs(p)) + "*" + b;
    }
    function between(name, lo, hi) { return step(minus(name, lo)) + "*" + step(num(hi) + "-" + name); }

    // Turn one stroke (font units) into an expression in graph x,y.
    // Graph coords: x = ox + k*u, y = oy + k*v.
    function strokeExpr(S, ox, oy, k) {
        var X = function (u) { return ox + k * u; }, Y = function (v) { return oy + k * v; };
        if (S.t === "R") {
            return between("x", X(S.x0), X(S.x1)) + "*" + between("y", Y(S.y0), Y(S.y1));
        }
        if (S.t === "L") {
            var xa = X(S.xa), ya = Y(S.ya), xb = X(S.xb), yb = Y(S.yb);
            var dx = xb - xa, dy = yb - ya, w, p, q;
            if (Math.abs(dy) >= Math.abs(dx)) {          // steep: x = p*y + q, clip by y
                p = dx / dy; q = xa - p * ya; w = HW * k * Math.sqrt(1 + p * p);
                return step(num(w) + "-abs(" + minus(lin("x", p, "y"), q) + ")") +
                       "*" + between("y", Math.min(ya, yb), Math.max(ya, yb));
            }
            p = dy / dx; q = ya - p * xa; w = HW * k * Math.sqrt(1 + p * p);   // shallow: y = p*x + q
            return step(num(w) + "-abs(" + minus(lin("y", p, "x"), q) + ")") +
                   "*" + between("x", Math.min(xa, xb), Math.max(xa, xb));
        }
        // Elliptical arc
        var cx = X(S.cx), cy = Y(S.cy), rx = k * S.rx, ry = k * S.ry;
        var tol = HW * k / Math.sqrt(rx * ry);
        var e = step(num(tol) + "-abs(sqrt(((" + minus("x", cx) + ")/" + num(rx) + ")^2+((" +
                     minus("y", cy) + ")/" + num(ry) + ")^2)-1)");
        S.clips.forEach(function (c) {
            var v = c.charAt(0), gt = c.charAt(1) === ">", val = parseFloat(c.slice(2));
            var g = v === "x" ? X(val) : Y(val);
            e += "*" + step(gt ? minus(v, g) : num(g) + "-" + v);
        });
        return e;
    }

    function lineWidth(str) {
        var w = 0;
        for (var i = 0; i < str.length; i++) w += FONT[str.charAt(i)][0] + (i ? GAP : 0);
        return w;
    }

    // One line if it fits comfortably, otherwise two lines split at the space
    // (or letter) that makes the lines most even.
    function layout(name) {
        if (lineWidth(name) <= ONE_LINE_MAX || name.length < 2) return [name];
        var best = null, hasSpace = name.indexOf(" ") > 0;
        for (var i = 1; i < name.length; i++) {
            if (hasSpace && name.charAt(i) !== " ") continue;
            var a = name.slice(0, i).trim(), b = name.slice(i).trim();
            if (!a || !b) continue;
            var w = Math.max(lineWidth(a), lineWidth(b));
            if (!best || w < best.w) best = { w: w, lines: [a, b] };
        }
        return best ? best.lines : [name];
    }

    function build(name) {
        name = cleanName(name);
        if (!name) return null;
        var lines = layout(name), i;
        var widest = Math.max.apply(null, lines.map(lineWidth));
        var tall = lines.length === 1 ? 1.5 : 3.5;      // two lines: 1.5 + gap 0.5 + 1.5

        // Scale so the text fits in x from -1.9 to 1.9 (like the original LUKE).
        var kFit = Math.min(3.8 / widest, 3.6 / tall);

        // Rows: two arrows per stroke thickness, with letter edges halfway
        // between rows so every horizontal bar gets exactly two rows.
        var m = Math.ceil((2 * WIN / (0.125 * kFit) - 1) / 2);
        var hy = 2 * WIN / (2 * m + 1), k = 8 * hy;    // stroke (0.25k) = 2 rows
        var ny = 2 * m + 2;
        // Columns: about three arrows across a vertical stroke.
        var nx = Math.min(MAX_COLS, Math.round(2 * WIN / (T * k / 3)) + 1);

        var terms = [];
        lines.forEach(function (line, li) {
            var oy = lines.length === 1 ? 0 : (li === 0 ? k : -k);
            var ox = -k * lineWidth(line) / 2;
            for (i = 0; i < line.length; i++) {
                var g = FONT[line.charAt(i)];
                g[1].forEach(function (S) { terms.push(strokeExpr(S, ox, oy, k)); });
                ox += k * (g[0] + GAP);
            }
        });
        if (!terms.length) return null;

        return { n: "sgn(" + terms.join("+") + ")", nx: nx, ny: ny, scale: 14, lines: lines };
    }

    function buildURL(name) {
        var f = build(name);
        if (!f) return null;
        var vf = [
            "type=vectorfield", "vectorfield=vf", "vfname=F",
            "m=0", "n=" + encodeURIComponent(f.n), "p=0",
            "visible=true", "view=0", "scale=" + num(f.scale),
            "nx=" + f.nx, "ny=" + f.ny, "nz=1", "mode=0", "twod=true",
            "constcol=false", "color=rgb(0,0,255)", "norm=false", "desystem=false",
            "objectmode=0", "keepobjects=false", "activetrace=false"
        ].join(";");
        var win = [
            "type=window", "hsrmode=0", "nomidpts=true", "anaglyph=-1",
            "center=0,0,10,1", "focus=0,0,0,1", "up=0,2,0,1",
            "transparent=false", "alpha=140", "twoviews=false",
            "showbox=true", "showaxes=true", "showticks=true", "perspective=false",
            "autospin=false",
            "xmin=-" + WIN, "xmax=" + WIN, "ymin=-" + WIN, "ymax=" + WIN, "zmin=-2", "zmax=2",
            "xscale=1", "yscale=1", "zscale=1",
            "zcmin=-4", "zcmax=4", "xscalefactor=1", "yscalefactor=1", "zscalefactor=1"
        ].join(";");
        return "?" + vf + "&" + win;
    }

    // ---------- UI ----------
    function css() {
        var st = document.createElement("style");
        st.textContent =
            "#nameVFdialog{position:fixed;inset:0;z-index:100000;display:flex;align-items:center;justify-content:center;background:rgba(0,0,0,.35)}" +
            "#nameVFdialog[hidden]{display:none}" +
            "#nameVFdialog .box{background:#fff;border:2px solid #2a7f4f;border-radius:8px;padding:18px 20px;width:min(360px,calc(100vw - 32px));font-family:Georgia,'Times New Roman',serif;box-shadow:0 8px 30px rgba(0,0,0,.25)}" +
            "#nameVFdialog h3{margin:0 0 10px;font-size:20px}" +
            "#nameVFdialog p{margin:0 0 12px;font-size:14px;color:#333}" +
            "#nameVFdialog input{width:100%;box-sizing:border-box;font-size:18px;padding:6px 8px;border:1px solid #888;border-radius:4px;text-transform:uppercase}" +
            "#nameVFdialog .row{display:flex;gap:8px;justify-content:flex-end;margin-top:14px}" +
            "#nameVFdialog button{font-size:15px;padding:6px 14px;border-radius:4px;border:1px solid #888;background:#eee;cursor:pointer}" +
            "#nameVFdialog button.go{background:#2a7f4f;color:#fff;border-color:#2a7f4f}" +
            "#nameVFdialog .err{color:#b00;font-size:13px;min-height:1em;margin-top:6px}";
        document.head.appendChild(st);
    }

    function dialog() {
        var d = document.createElement("div");
        d.id = "nameVFdialog";
        d.hidden = true;
        d.innerHTML =
            '<div class="box" role="dialog" aria-modal="true" aria-labelledby="nameVFtitle">' +
            '<h3 id="nameVFtitle">Name Vector Field</h3>' +
            '<p>Type a name. It becomes a vector field F = &lt;0, N(x,y), 0&gt; whose arrows spell it out.</p>' +
            '<input id="nameVFinput" type="text" maxlength="' + MAX_CHARS + '" autocomplete="off" spellcheck="false" placeholder="LUKE">' +
            '<div class="err" id="nameVFerr"></div>' +
            '<div class="row"><button type="button" id="nameVFcancel">Cancel</button>' +
            '<button type="button" class="go" id="nameVFgo">Graph it</button></div></div>';
        document.body.appendChild(d);

        var input = d.querySelector("#nameVFinput"), err = d.querySelector("#nameVFerr");
        function close() { d.hidden = true; }
        function go() {
            var name = cleanName(input.value);
            if (!name) { err.textContent = "Use letters A-Z, digits, or ! . - '"; return; }
            location.search = buildURL(name);
        }
        d.querySelector("#nameVFcancel").addEventListener("click", close);
        d.querySelector("#nameVFgo").addEventListener("click", go);
        d.addEventListener("click", function (e) { if (e.target === d) close(); });
        input.addEventListener("keydown", function (e) {
            if (e.key === "Enter") go();
            if (e.key === "Escape") close();
            e.stopPropagation(); // keep CalcPlot3D's keyboard shortcuts out of the way
        });
        return {
            open: function () { err.textContent = ""; d.hidden = false; input.focus(); input.select(); }
        };
    }

    function closeMainMenu() {
        // CalcPlot3D closes its menus (and releases their focus trap) on Escape.
        $("#mainmenux").trigger($.Event("keydown", { key: "Escape" }));
    }

    function addMenuItem(dlg) {
        var menu = document.getElementById("mainmenu");
        if (!menu || document.getElementById("nameVFitem")) return !!menu;
        var li = document.createElement("li");
        li.className = "dropdown";
        li.innerHTML = '<button type="button" id="nameVFitem" class="dropbtn" role="menuitem">Name Vector Field</button>';
        menu.appendChild(li);
        li.querySelector("button").addEventListener("click", function () {
            // Let CalcPlot3D's own menu handlers finish first, then close it.
            setTimeout(function () {
                closeMainMenu();
                setTimeout(dlg.open, 50); // after the menu hands focus back
            }, 0);
        });
        return true;
    }

    window.NameVectorField = { build: build, buildURL: buildURL, clean: cleanName };

    window.addEventListener("load", function () {
        css();
        var dlg = dialog();
        // CalcPlot3D fills the menu after load; add ours once it's there.
        var tries = 0;
        (function wait() {
            if (document.getElementById("fileitem") || tries++ > 50) addMenuItem(dlg);
            else setTimeout(wait, 100);
        })();
    });
})();
