export function isProfilingEnabled(env = process.env) {
  const value = String(env.EXSECAI_PROFILE || '').trim().toLowerCase();
  return value === '1' || value === 'true' || value === 'yes' || value === 'on';
}

export function formatMemoryMb(bytes) {
  return Math.round((Number(bytes || 0) / 1024 / 1024) * 10) / 10;
}

export function snapshotProcessMetrics() {
  const memory = process.memoryUsage();
  const cpu = process.cpuUsage();
  return {
    pid: process.pid,
    uptimeSec: Math.round(process.uptime() * 10) / 10,
    memory: {
      rssMb: formatMemoryMb(memory.rss),
      heapTotalMb: formatMemoryMb(memory.heapTotal),
      heapUsedMb: formatMemoryMb(memory.heapUsed),
      externalMb: formatMemoryMb(memory.external),
      arrayBuffersMb: formatMemoryMb(memory.arrayBuffers),
    },
    cpu: {
      userMs: Math.round((cpu.user || 0) / 1000),
      systemMs: Math.round((cpu.system || 0) / 1000),
    },
  };
}

export function diffProcessMetrics(before, after) {
  if (!before || !after) return null;
  return {
    rssMb: Math.round(((after.memory?.rssMb || 0) - (before.memory?.rssMb || 0)) * 10) / 10,
    heapUsedMb: Math.round(((after.memory?.heapUsedMb || 0) - (before.memory?.heapUsedMb || 0)) * 10) / 10,
    externalMb: Math.round(((after.memory?.externalMb || 0) - (before.memory?.externalMb || 0)) * 10) / 10,
    cpuUserMs: (after.cpu?.userMs || 0) - (before.cpu?.userMs || 0),
    cpuSystemMs: (after.cpu?.systemMs || 0) - (before.cpu?.systemMs || 0),
  };
}

export function createProfileLogger(scope, options = {}) {
  const enabled = options.enabled ?? isProfilingEnabled();
  const sink = options.sink || ((line) => console.log(line));

  function emit(event, data = {}) {
    if (!enabled) return;
    const payload = {
      ts: new Date().toISOString(),
      event,
      ...data,
    };
    sink(`[Profile][${scope}] ${JSON.stringify(payload)}`);
  }

  return {
    enabled,
    event: emit,
    snapshot(event, data = {}) {
      emit(event, { ...data, process: snapshotProcessMetrics() });
    },
    span(event, startedAt, data = {}) {
      const durationMs = Math.max(0, Date.now() - startedAt);
      emit(event, { durationMs, ...data, process: snapshotProcessMetrics() });
    },
  };
}
