import { io } from 'socket.io-client';

let socket = null;

export function getSocket() {
  if (!socket) {
    socket = io({
      autoConnect: true,
      // Polling first: some hosts (Cloudflare/nginx in front of the app) reject the
      // WebSocket upgrade, so start on HTTP long-polling and upgrade when allowed.
      transports: ['polling', 'websocket'],
      tryAllTransports: true,
      reconnectionDelay: 800,
      reconnectionDelayMax: 5000,
      timeout: 12000,
    });
  }
  return socket;
}
