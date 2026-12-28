'use strict';

const { attach } = require('../src/hub');

function fakeSocket() {
  const handlers = {};
  return {
    OPEN: 1,
    readyState: 1,
    sent: [],
    on(event, callback) { handlers[event] = callback; },
    send(raw) { this.sent.push(JSON.parse(raw)); },
    close() {
      if (this.readyState === 3) return;
      this.readyState = 3;
      handlers.close?.();
    },
    emit(frame) {
      handlers.message?.(Buffer.from(JSON.stringify(frame)));
    },
    frames() { return this.sent.splice(0); },
  };
}

function connect() {
  const socket = fakeSocket();
  attach(socket, { onChange() {}, startedAt: Date.now() });
  return socket;
}

let seq = 0;
function freshRoom() {
  seq += 1;
  return `t-${process.pid}-${Date.now()}-${seq}`;
}

module.exports = { fakeSocket, connect, freshRoom };
