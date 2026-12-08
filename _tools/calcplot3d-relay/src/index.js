// CalcPlot3D phone relay.
// The computer ("desk") and the phone open a WebSocket to /ws?room=<id>&role=desk|phone.
// Each room is one Durable Object that forwards messages from one side to the other,
// so it works on any network (no peer-to-peer / NAT trouble).
import { DurableObject } from "cloudflare:workers";

const ROOM_RE = /^cp3d-[a-z0-9]{6,24}$/;
const ALLOWED_ORIGINS = [/^https:\/\/(www\.)?lukepopler\.me$/, /^https:\/\/[a-z0-9-]+\.vercel\.app$/,
                         /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/];

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (url.pathname !== "/ws") return new Response("CalcPlot3D relay", { status: 200 });
    if (req.headers.get("Upgrade") !== "websocket") return new Response("Expected WebSocket", { status: 426 });
    const origin = req.headers.get("Origin") || "";
    if (!ALLOWED_ORIGINS.some(r => r.test(origin))) return new Response("Forbidden", { status: 403 });
    const room = url.searchParams.get("room") || "", role = url.searchParams.get("role");
    if (!ROOM_RE.test(room) || (role !== "desk" && role !== "phone")) return new Response("Bad request", { status: 400 });
    return env.ROOMS.get(env.ROOMS.idFromName(room)).fetch(req);
  }
};

export class Room extends DurableObject {
  async fetch(req) {
    const role = new URL(req.url).searchParams.get("role");
    // One socket per role: a new phone (or desk) replaces the old one.
    for (const old of this.ctx.getWebSockets(role)) old.close(4000, "replaced");
    const pair = new WebSocketPair();
    this.ctx.acceptWebSocket(pair[1], [role]);
    queueMicrotask(() => this.announce());
    return new Response(null, { status: 101, webSocket: pair[0] });
  }

  other(role) { return role === "desk" ? "phone" : "desk"; }
  roleOf(ws) { return this.ctx.getTags(ws)[0]; }

  // Tell each side whether the other side is here.
  announce() {
    const live = ws => ws.readyState === 1;
    const desk = this.ctx.getWebSockets("desk").filter(live), phone = this.ctx.getWebSockets("phone").filter(live);
    for (const ws of desk) safeSend(ws, JSON.stringify({ t: "peer", here: phone.length > 0 }));
    for (const ws of phone) safeSend(ws, JSON.stringify({ t: "peer", here: desk.length > 0 }));
  }

  webSocketMessage(ws, msg) {
    if (typeof msg !== "string" || msg.length > 512) return;
    for (const dst of this.ctx.getWebSockets(this.other(this.roleOf(ws)))) safeSend(dst, msg);
  }

  webSocketClose(ws) { try { ws.close(); } catch (e) {} this.announce(); }
  webSocketError(ws) { this.announce(); }
}

function safeSend(ws, s) { try { ws.send(s); } catch (e) {} }
